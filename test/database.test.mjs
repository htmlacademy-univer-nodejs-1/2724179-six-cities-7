import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {offerToTsv} from '../dist/helpers/offer-to-tsv.js';
import mongoose, {Types} from 'mongoose';
import {Application} from '../dist/application.js';
import {MongoDatabaseClient} from '../dist/shared/database-client/mongo.database-client.js';
import {AuthService} from '../dist/shared/auth/auth.service.js';
import {DefaultUserService} from '../dist/modules/user/default-user.service.js';
import {DefaultOfferService} from '../dist/modules/offer/default-offer.service.js';
import {DefaultCommentService} from '../dist/modules/comment/default-comment.service.js';
import {UserModel} from '../dist/modules/user/user.entity.js';
import {OfferModel} from '../dist/modules/offer/offer.entity.js';
import {CommentModel} from '../dist/modules/comment/comment.entity.js';
import {UserController} from '../dist/modules/user/user.controller.js';
import {OfferController} from '../dist/modules/offer/offer.controller.js';
import {FavoriteController} from '../dist/modules/favorite/favorite.controller.js';
import {CommentController} from '../dist/modules/comment/comment.controller.js';

test('MongoDB: persistence, list limits, sorting, statistics and cascading deletion', {skip: !process.env.TEST_MONGODB_URI}, async (t) => {
  // Use a new database for each run; never delete the database named in the input URI.
  const uri = new URL(process.env.TEST_MONGODB_URI);
  uri.pathname = `/six_cities_test_${new Types.ObjectId()}`;
  const uploadDirectory = await mkdtemp(join(tmpdir(), 'six-cities-db-'));
  const config = {init() {}, get(key) {return {
    PORT: 0, DB_URI: uri.toString(), UPLOAD_DIRECTORY: uploadDirectory,
    JWT_SECRET: 'test-secret-with-at-least-32-characters'
  }[key];}};
  const logger = {info() {}, error() {}};
  const database = new MongoDatabaseClient(logger);
  const users = new DefaultUserService(UserModel);
  const offers = new DefaultOfferService(OfferModel, CommentModel);
  const comments = new DefaultCommentService(CommentModel, OfferModel);
  const auth = new AuthService(users, config);
  const application = new Application(logger, config, database,
    new OfferController(offers, auth), new UserController(users, auth, config),
    new FavoriteController(offers, auth), new CommentController(comments, offers, auth));
  const listen = application.app.listen.bind(application.app);
  let server;
  t.mock.method(application.app, 'listen', (...args) => {server = listen(...args); return server;});
  try {
    await application.init();
    await Promise.all([UserModel.init(), OfferModel.init(), CommentModel.init()]);
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = (path, options) => fetch(`${base}/api${path}`, options);
    const json = (method, body, token) => ({method, headers: {'content-type': 'application/json', ...(token ? {authorization: `Bearer ${token}`} : {})}, body: JSON.stringify(body)});
    let response = await request('/users/register', json('POST', {name: ' User ', email: 'USER@example.com', password: 'secret12', type: 'pro'}));
    assert.equal(response.status, 201);
    const user = await response.json();
    assert.equal(user.name, 'User');
    assert.equal(user.email, 'user@example.com');
    assert.equal((await fetch(base + user.avatarPath)).status, 200);
    const savedUser = await UserModel.findById(user.id);
    assert.notEqual(savedUser.password, 'secret12');
    response = await request('/users/register', json('POST', {name: 'Duplicate', email: 'user@example.com', password: 'secret12', type: 'regular'}));
    assert.equal(response.status, 409);
    response = await request('/users/login', json('POST', {email: 'USER@example.com', password: 'secret12'}));
    assert.equal(response.status, 200);
    const {token} = await response.json();
    const duplicates = await Promise.all([0, 1].map(() => request('/users/register', json('POST', {
      name:'Concurrent', email:'concurrent@example.com', password:'secret12', type:'regular'
    }))));
    assert.deepEqual(duplicates.map(result => result.status).sort(), [201, 409]);
    assert.equal(await UserModel.countDocuments({email:'concurrent@example.com'}), 1);
    const body = {title:'An apartment', description:'A lovely apartment in Paris', postDate:'2026-01-01T00:00:00.000Z', city:{name:'Paris', location:{latitude:48.85661, longitude:2.351499}}, previewImage:'https://example.com/a', images:Array.from({length:6}, (_, i) => `https://example.com/${i}`), isPremium:true, rating:4.5, type:'apartment', rooms:1, guests:2, price:100, facilities:['Breakfast'], location:{latitude:1, longitude:2}};
    response = await request('/offers', json('POST', body, token));
    assert.equal(response.status, 201);
    const offer = await response.json();
    assert.equal(offer.author.id, user.id);
    assert.equal(offer.author.password, undefined);
    assert.equal(offer.author.sessions, undefined);
    assert.equal(offer.comments, undefined);
    assert.equal((await OfferModel.findById(offer.id)).postDate.toISOString(), body.postDate);
    await OfferModel.insertMany(Array.from({length:65}, (_, i) => ({...body, author:user.id, postDate:new Date(Date.UTC(2026, 0, 2 + i))})));
    response = await request('/offers');
    const list = await response.json();
    assert.equal(list.length, 60);
    assert.ok(list.every((item, i) => i === 0 || list[i-1].postDate >= item.postDate));
    assert.equal(list[0].description, undefined);
    assert.equal(list[0].author, undefined);
    assert.ok(list.every(item => item.isFavorite === false));
    assert.equal((await (await request('/offers?limit=100')).json()).length, 66);
    assert.equal((await (await request('/offers?limit=9007199254740991')).json()).length, 66);
    const premium = await (await request('/cities/Paris/offers/premium')).json();
    assert.equal(premium.length, 3);
    assert.deepEqual(premium.map(item => item.id), list.slice(0, 3).map(item => item.id));
    assert.deepEqual(await (await request('/cities/Hamburg/offers/premium')).json(), []);
    const authorized = {headers:{authorization:`Bearer ${token}`}};
    assert.equal((await request(`/favorites/${offer.id}`, {...authorized, method:'PUT'})).status, 200);
    assert.equal((await (await request(`/offers/${offer.id}`, authorized)).json()).isFavorite, true);
    assert.equal((await (await request('/favorites', authorized)).json()).length, 1);
    await CommentModel.insertMany(Array.from({length:51}, (_, i) => ({text:`Comment number ${i}`, author:user.id, offer:offer.id, rating:4, postDate:new Date(Date.UTC(2026, 0, 1, 0, i))})));
    response = await request(`/offers/${offer.id}/comments`, json('POST', {text:'Latest comment', rating:5}, token));
    assert.equal(response.status, 201);
    const comment = await response.json();
    assert.equal(comment.author.id, user.id);
    const latest = await (await request(`/offers/${offer.id}/comments`)).json();
    assert.equal(latest.length, 50);
    assert.equal(latest[0].id, comment.id);
    assert.ok(latest.every((item, i) => i === 0 || latest[i-1].postDate >= item.postDate));
    const updated = await (await request(`/offers/${offer.id}`)).json();
    assert.equal(updated.commentsCount, 52);
    assert.equal(updated.rating, 4);
    response = await request(`/offers/${offer.id}`, json('PATCH', {rooms:2, price:150}, token));
    assert.equal(response.status, 200);
    assert.equal((await OfferModel.findById(offer.id)).rooms, 2);
    assert.equal((await request(`/offers/${offer.id}`, {...authorized, method:'DELETE'})).status, 204);
    assert.equal(await CommentModel.countDocuments({offer:offer.id}), 0);
    assert.deepEqual(await (await request('/favorites', authorized)).json(), []);
    assert.equal((await request('/users/logout', {...authorized, method:'DELETE'})).status, 204);
    assert.equal((await request('/users/status', authorized)).status, 401);
    const file = join(uploadDirectory, 'import.tsv');
    const importLine = offerToTsv({...body, postDate:new Date(body.postDate), isFavorite:false, commentsCount:0,
      author:{name:'Import', email:'import@example.com', password:'secret12', type:'regular'}});
    await writeFile(file, `${importLine}\n`);
    const exec = promisify(execFile);
    // Test the documented --import <filepath> command with its URI from the environment.
    await exec(process.execPath, ['dist/cli.js', '--import', file], {env:{...process.env,
      DB_URI:uri.toString(), DB_HOST:'127.0.0.1', PORT:'4000', SALT:'test-salt',
      JWT_SECRET:'test-secret-with-at-least-32-characters'}});
    assert.equal(await UserModel.countDocuments({email:'import@example.com'}), 1);
    assert.equal(await OfferModel.countDocuments(), 66);
    const invalidFields = importLine.split('\t');
    invalidFields[0] = 'short';
    invalidFields[17] = 'must-not-exist@example.com';
    await writeFile(file, invalidFields.join('\t') + '\n');
    await assert.rejects(exec(process.execPath, ['dist/cli.js', '--import', file, uri.toString()]), error => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /Строка 1/);
      return true;
    });
    assert.equal(await UserModel.countDocuments({email:'must-not-exist@example.com'}), 0);
    assert.equal(await OfferModel.countDocuments(), 66);
  } finally {
    if (server) {await new Promise(resolve => server.close(resolve));}
    if (mongoose.connection.readyState === 1) {await mongoose.connection.dropDatabase();}
    await database.disconnect();
    await rm(uploadDirectory, {recursive:true, force:true});
  }
});
