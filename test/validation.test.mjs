import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {Application} from '../dist/application.js';
import {createOffer} from '../dist/helpers/create-offer.js';
import {generateOffer} from '../dist/helpers/generate-offer.js';
import {offerToTsv} from '../dist/helpers/offer-to-tsv.js';
import {createOfferSchema, createCommentSchema, createUserSchema, updateOfferSchema} from '../dist/shared/middleware/schemas.js';

const templates = JSON.parse(await readFile(new URL('../mocks/mock-server-data.json', import.meta.url))).offers;
const offer = generateOffer(templates);
const line = offerToTsv(offer);

test('TSV rejects invalid data before persisting users or offers', () => {
  assert.deepEqual(createOffer(line), offer);
  const invalidFields = [
    [0, 'short'], [1, 'short'], [2, 'not-a-date'], [2, '2026-02-30T00:00:00Z'], [3, 'London'], [4, '0'],
    [7, 'https://example.com/only-one-image'], [8, 'yes'], [9, 'no'], [10, '5.1'],
    [11, 'castle'], [12, '0'], [13, '11'], [14, '99'], [15, 'Pool'],
    [16, ' '], [17, 'invalid-email'], [19, '123'], [20, 'admin'], [21, '91'], [22, '181'], [21, ''], [22, '  ']
  ];
  for (const [index, value] of invalidFields) {
    const fields = line.split('\t');
    fields[index] = value;
    assert.throws(() => createOffer(fields.join('\t')), undefined, `field ${index}: ${value}`);
  }
});

test('normalization validates the saved text length and keeps numeric validation strict', () => {
  const {author, isFavorite, commentsCount, ...data} = offer;
  void isFavorite; void commentsCount;
  const body = {...data, postDate:data.postDate.toISOString()};
  const options = {convert:false};
  for (const update of [
    {title:'       abc'}, {description:'                    x'}, {rooms:'2'}, {rooms:0},
    {postDate:'2026-02-30T00:00:00Z'}, {guests:11}, {price:100001}, {rating:1.01}, {images:body.images.slice(0, 5)}
  ]) {
    assert.ok(createOfferSchema.validate({...body, ...update}, options).error, JSON.stringify(update));
  }
  assert.equal(createOfferSchema.validate({...body, price:100.5, images:Array(6).fill(body.images[0])}, options).error, undefined);
  assert.equal(createCommentSchema.validate({text:'Good apartment', rating:4.5}, options).error, undefined);
  assert.ok(createCommentSchema.validate({text:'Good apartment', rating:5.1}, options).error);
  assert.ok(updateOfferSchema.validate({}, options).error);
  assert.ok(createCommentSchema.validate({text:'   a ', rating:5}, options).error);
  assert.ok(createUserSchema.validate({name:' ', email:'test@example.com', password:'secret12', type:'pro'}, options).error);
  const normalized = createOfferSchema.validate({...body, title:'  Long enough title  '}, options);
  assert.equal(normalized.error, undefined);
  assert.equal(normalized.value.title, 'Long enough title');
});

test('startup disconnects MongoDB if the HTTP port is unavailable', async () => {
  const occupied = createServer();
  await new Promise(resolve => occupied.listen(0, resolve));
  const port = occupied.address().port;
  let disconnected = false;
  const application = new Application(
    {info() {}, error() {}},
    {init() {}, get(key) {return {PORT:port, DB_HOST:'127.0.0.1', UPLOAD_DIRECTORY:'uploads'}[key];}},
    {async connect() {}, async disconnect() {disconnected = true;}},
    {router:(_req, _res, next) => next()}, {router:(_req, _res, next) => next()},
    {router:(_req, _res, next) => next()}, {router:(_req, _res, next) => next()}
  );
  try {
    await assert.rejects(application.init(), {code:'EADDRINUSE'});
    assert.equal(disconnected, true);
  } finally {await new Promise(resolve => occupied.close(resolve));}
});
