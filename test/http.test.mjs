import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Application} from '../dist/application.js';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Types} from 'mongoose';
import {SignJWT} from 'jose';
import {AuthService} from '../dist/shared/auth/auth.service.js';
import {hashPassword} from '../dist/shared/auth/password.js';
import {FavoriteController} from '../dist/modules/favorite/favorite.controller.js';
import {OfferController} from '../dist/modules/offer/offer.controller.js';
import {CommentController} from '../dist/modules/comment/comment.controller.js';
import {UserController} from '../dist/modules/user/user.controller.js';

function userDocument(data) {
  const user = {id: new Types.ObjectId().toString(), avatarPath: '/img/avatar.svg', favorites: [], sessions: [], ...data};
  user.save = async () => user;
  user.toObject = () => ({...user});
  return user;
}

test('validation, comments, anonymous access, CORS and user sessions', async (t) => {
  const users = [];
  const userService = {
    async create(data) { const user = userDocument({...data, password: await hashPassword(data.password)}); users.push(user); return user; },
    async findByEmail(email) { return users.find((user) => user.email === email) ?? null; },
    async findById(id) { return users.find((user) => user.id === id) ?? null; }
  };
  const offers = [];
  const offerService = {
    async create(data) {
      const author = await userService.findById(data.authorId);
      const offer = {id: new Types.ObjectId().toString(), ...data, author: {...author, _id: author.id}};
      offer.toObject = () => ({...offer}); offers.push(offer); return offer;
    },
    async find() { return offers; },
    async findById(id) { return offers.find((offer) => offer.id === id) ?? null; },
    async findPremiumByCity(city) { return offers.filter((offer) => offer.city.name === city && offer.isPremium); },
    async findFavorites(ids) { return offers.filter((offer) => ids.includes(offer.id)); },
    async updateById(id, data) { const offer = await this.findById(id); if (offer) { Object.assign(offer, data); } return offer; },
    async deleteById(id) { const index = offers.findIndex((offer) => offer.id === id); return index < 0 ? null : offers.splice(index, 1)[0]; }
  };
  const auth = new AuthService(userService, {get: () => 'test-secret'});
  const comments = [];
  const commentService = {
    async create(data) {
      const author = await userService.findById(data.userId);
      const item = {id: new Types.ObjectId().toString(), text: data.text, rating: data.rating, postDate: new Date(), author};
      item.populate = async () => item;
      item.toObject = () => ({...item});
      comments.push({...item, offerId: data.offerId});
      return item;
    },
    async findByOfferId(id) { return comments.filter((comment) => comment.offerId === id); }
  };
  const uploadDirectory = await mkdtemp(join(tmpdir(), 'six-cities-'));
  const config = {init() {}, get(key) { return {PORT: 0, DB_HOST: '127.0.0.1', UPLOAD_DIRECTORY: uploadDirectory}[key]; }};
  const application = new Application(
    {info() {}, error() {}}, config, {async connect() {}},
    new OfferController(offerService, auth), new UserController(userService, auth, config),
    new FavoriteController(offerService, auth), new CommentController(commentService, offerService, auth)
  );
  const listen = application.app.listen.bind(application.app);
  let server;
  t.mock.method(application.app, 'listen', (...args) => { server = listen(...args); return server; });
  await application.init();
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (path, options = {}) => fetch(base + path, options);
  const json = (method, body, token) => ({method, headers: {'content-type': 'application/json', ...(token ? {authorization: `Bearer ${token}`} : {})}, body: JSON.stringify(body)});
  try {
    const preflight = await request('/offers', {method: 'OPTIONS', headers: {
      origin: 'http://localhost:5173',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization,content-type'
    }});
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
    assert.match(preflight.headers.get('access-control-allow-methods'), /POST/);
    assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/);
    const denied = await request('/favorites', {headers: {origin: 'http://localhost:5173'}});
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get('access-control-allow-origin'), '*');
    for (const email of ['one@example.com', 'two@example.com']) {
      const form = new FormData();
      for (const [key, value] of Object.entries({name: 'Test', email, password: 'secret12', type: 'regular'})) { form.set(key, value); }
      const response = await request('/users/register', {method: 'POST', body: form});
      assert.equal(response.status, 201); assert.equal((await response.json()).password, undefined);
    }
    const form = new FormData();
    for (const [key, value] of Object.entries({name: 'Avatar', email: 'avatar@example.com', password: 'secret12', type: 'regular'})) { form.set(key, value); }
    const png = await readFile(new URL('../markup/img/no-places.png', import.meta.url));
    form.set('avatar', new Blob([png], {type: 'image/png'}), 'avatar.png');
    let uploadResponse = await request('/users/register', {method: 'POST', body: form});
    assert.equal(uploadResponse.status, 201);
    const avatar = (await uploadResponse.json()).avatarPath;
    assert.match(avatar, /^\/upload\/[A-Za-z0-9_-]+\.png$/);
    uploadResponse = await fetch(`http://127.0.0.1:${server.address().port}${avatar}`);
    assert.deepEqual(Buffer.from(await uploadResponse.arrayBuffer()), png);
    assert.equal(uploadResponse.headers.get('access-control-allow-origin'), '*');
    const invalid = new FormData();
    for (const [key, value] of Object.entries({name: 'Invalid', email: 'invalid@example.com', password: 'secret12', type: 'regular'})) { invalid.set(key, value); }
    invalid.set('avatar', new Blob(['not an image'], {type: 'image/png'}), 'bad.png');
    assert.equal((await request('/users/register', {method: 'POST', body: invalid})).status, 400);
    for (const [mime, bytes] of [['image/png', '89504e470d0a1a0a00000000'], ['image/jpeg', 'ffd8ff000000']]) {
      invalid.set('avatar', new Blob([Buffer.from(bytes, 'hex')], {type: mime}), 'broken-image');
      assert.equal((await request('/users/register', {method: 'POST', body: invalid})).status, 400);
    }
    assert.equal((await readdir(uploadDirectory)).length, 1);
    assert.equal(users.length, 3);
    assert.notEqual(users[0].password, 'secret12');
    let response = await request('/users/login', json('POST', {email: 'one@example.com', password: 'wrong123'})); assert.equal(response.status, 401);
    response = await request('/users/login', json('POST', {email: 'one@example.com', password: 'secret12'})); const token1 = (await response.json()).token;
    response = await request('/users/login', json('POST', {email: 'two@example.com', password: 'secret12'})); const token2 = (await response.json()).token;
    const blockedRegistration = new FormData();
    for (const [key, value] of Object.entries({name: 'Blocked', email: 'blocked@example.com', password: 'secret12', type: 'regular'})) { blockedRegistration.set(key, value); }
    blockedRegistration.set('avatar', new Blob([png], {type: 'image/png'}), 'avatar.png');
    response = await request('/users/register', {method: 'POST', headers: {authorization: `Bearer ${token1}`}, body: blockedRegistration});
    assert.equal(response.status, 403);
    assert.equal(users.length, 3);
    assert.equal((await readdir(uploadDirectory)).length, 1);
    assert.equal((await request('/users/register', {method: 'POST', headers: {authorization: 'Bearer bad-token'}})).status, 401);
    const body = {title:'An apartment', description:'A lovely apartment in Paris', postDate:'2026-01-01T00:00:00.000Z', city:{name:'Paris', location:{latitude:48.85661, longitude:2.351499}}, previewImage:'https://example.com/a', images:Array.from({length: 6}, (_, i) => `https://example.com/${i}`), isPremium:true, rating:4, type:'apartment', rooms:1, guests:2, price:100, facilities:['Breakfast'], location:{latitude:1, longitude:2}};
    for (const [path, method] of [['/offers', 'POST'], ['/offers/not-an-id', 'PATCH'], ['/offers/not-an-id', 'DELETE'], ['/offers/not-an-id/comments', 'POST'], ['/favorites', 'GET'], ['/favorites/not-an-id', 'PUT'], ['/favorites/not-an-id', 'DELETE'], ['/users/status', 'GET'], ['/users/logout', 'DELETE']]) {
      assert.equal((await request(path, {method})).status, 401, `${method} ${path} must require authentication`);
    }
    for (const query of ['0', '-1', '1.5', 'NaN', '9007199254740992', '1e3', '1&limit=2', '1&limit[]=2']) {
      assert.equal((await request(`/offers?limit=${query}`)).status, 400, query);
    }
    assert.equal((await request('/offers?limit[]=1')).status, 400);
    assert.equal(users.length, 3);
    response = await request('/users/status', {headers:{authorization:`Bearer ${token1}`}});
    assert.equal(response.status, 200);
    const profile = await response.json();
    assert.equal(profile.id, users[0].id);
    assert.equal(profile.sessions, undefined);
    assert.equal(profile.password, undefined);
    const sign = (claims, key = 'test-secret', algorithm = 'HS256') => new SignJWT(claims).setProtectedHeader({alg: algorithm}).sign(new TextEncoder().encode(key));
    const claims = {sub: users[0].id, jti: users[0].sessions[0], exp: Math.floor(Date.now() / 1000) + 3600};
    const invalidTokens = ['bad-token', await sign(claims, 'another-secret'), await sign({...claims, exp: 1}), await sign({...claims, jti: 'unknown-session'}), await sign({...claims, sub: new Types.ObjectId().toString()}), await sign({...claims, sub: 'invalid-id'}), await sign({sub: claims.sub, jti: claims.jti}), await sign(claims, 'test-secret', 'HS384')];
    for (const token of invalidTokens) {
      for (const path of ['/users/status', '/offers']) {
        assert.equal((await request(path, {headers:{authorization:`Bearer ${token}`}})).status, 401);
      }
    }
    assert.equal((await request('/users/status', {headers:{authorization:'Basic credentials'}})).status, 401);
    response = await request('/offers', json('POST', {...body, authorId: users[1].id}, token1)); assert.equal(response.status, 400);
    response = await request('/offers', json('POST', {...body, rooms: 0}, token1)); assert.equal(response.status, 400);
    response = await request('/offers', json('POST', body, token1)); assert.equal(response.status, 201); const offer = await response.json(); assert.equal(offer.author.id, users[0].id); assert.equal(offer.author.password, undefined); assert.equal(offer.commentsCount, 0);
    response = await request(`/offers/${offer.id}`, json('PATCH', {title:'Changed title'}, token2)); assert.equal(response.status, 403);
    response = await request(`/offers/${offer.id}`, json('PATCH', {title:'Changed title'}, token1)); assert.equal(response.status, 200);
    response = await request(`/offers/${offer.id}`, json('PATCH', {author:users[1].id}, token1)); assert.equal(response.status, 400);
    response = await request('/offers/not-an-id/comments'); assert.equal(response.status, 400);
    response = await request(`/offers/${offer.id}/comments`, json('POST', {text:'bad', rating:5}, token1)); assert.equal(response.status, 400);
    response = await request(`/offers/${offer.id}/comments`, json('POST', {text:'Great place', rating:5}, token2)); assert.equal(response.status, 201); assert.equal((await response.json()).author.id, users[1].id);
    response = await request(`/offers/${offer.id}/comments`); assert.equal((await response.json()).length, 1);
    response = await request(`/offers/${new Types.ObjectId()}/comments`); assert.equal(response.status, 404);
    response = await request(`/favorites/${offer.id}`, {method:'PUT', headers:{authorization:`Bearer ${token2}`}}); assert.equal(response.status, 200); assert.equal((await response.json()).isFavorite, true);
    response = await request('/favorites', {headers:{authorization:`Bearer ${token1}`}}); assert.deepEqual(await response.json(), []);
    response = await request(`/offers/${offer.id}`, {headers:{authorization:`Bearer ${token2}`}}); assert.equal((await response.json()).isFavorite, true);
    response = await request(`/offers/${offer.id}`); assert.equal((await response.json()).isFavorite, false);
    for (const path of ['/offers', '/cities/Paris/offers/premium']) {
      for (const [token, expected] of [[undefined, false], [token1, false], [token2, true]]) {
        response = await request(path, {headers:token ? {authorization:`Bearer ${token}`} : {}});
        assert.equal(response.status, 200);
        assert.equal((await response.json())[0].isFavorite, expected);
      }
    }
    response = await request('/favorites', {headers:{authorization:`Bearer ${token2}`}});
    assert.equal((await response.json())[0].id, offer.id);
    response = await request(`/offers/${offer.id}`, {method:'DELETE', headers:{authorization:`Bearer ${token2}`}}); assert.equal(response.status, 403);
    response = await request(`/offers/${offer.id}/comments`, json('POST', {text:'Great place', rating:5, userId:users[0].id}, token2)); assert.equal(response.status, 400);
    response = await request(`/favorites/${offer.id}`, {method:'DELETE', headers:{authorization:`Bearer ${token2}`}}); assert.equal(response.status, 204);
    response = await request('/users/login', json('POST', {email: 'two@example.com', password: 'secret12'})); const otherToken = (await response.json()).token;
    response = await request('/users/logout', {method:'DELETE', headers:{authorization:`Bearer ${token2}`}}); assert.equal(response.status, 204);
    response = await request('/users/status', {headers:{authorization:`Bearer ${token2}`}}); assert.equal(response.status, 401);
    response = await request('/users/status', {headers:{authorization:`Bearer ${otherToken}`}}); assert.equal(response.status, 200);
    response = await request('/favorites', {headers:{authorization:`Bearer ${token2}`}}); assert.equal(response.status, 401);
    response = await request(`/offers/${offer.id}`, {method:'DELETE', headers:{authorization:`Bearer ${token1}`}}); assert.equal(response.status, 204);
    response = await request(`/offers/${offer.id}`); assert.equal(response.status, 404);
    response = await request('/users/login', {method:'POST', headers:{'content-type':'application/json'}, body:'{'}); assert.equal(response.status, 400);
    response = await request('/users/login', json('POST', {email:'one@example.com', password:'x'.repeat(110000)}));
    assert.equal(response.status, 413);
    assert.equal((await response.json()).code, 413);
    const jpegForm = new FormData();
    for (const [key, value] of Object.entries({name:'JPEG', email:'jpeg@example.com', password:'secret12', type:'regular'})) { jpegForm.set(key, value); }
    const jpeg = await readFile(new URL('../markup/img/avatar-max.jpg', import.meta.url));
    jpegForm.set('avatar', new Blob([jpeg], {type:'image/jpeg'}), 'avatar.jpg');
    const jpegResponse = await request('/users/register', {method:'POST', body:jpegForm});
    assert.equal(jpegResponse.status, 201);
    const jpegPath = (await jpegResponse.json()).avatarPath;
    assert.deepEqual(Buffer.from(await (await fetch(`http://127.0.0.1:${server.address().port}${jpegPath}`)).arrayBuffer()), jpeg);
  } finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); await rm(uploadDirectory, {recursive: true, force: true}); }
});
