'use strict';

process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');

const { createApp } = require('../src/app');
const worker = require('../src/lib/worker');

const app = createApp();
// Sample sets are laid out as samples/<set>/<label>.png - the filename is the
// ground truth, which is what bench/run.js reads too.
const sample = (set, name) =>
  fs.readFileSync(path.join(__dirname, '..', 'samples', set, name)).toString('base64');

test.after(async () => {
  await worker.terminate();
});

test('GET /health reports status', async () => {
  const res = await request(app).get('/health').expect(200);
  assert.strictEqual(res.body.status, 'ok');
});

test('POST /ocr reads a captcha sent as a data URI', async () => {
  const res = await request(app)
    .post('/ocr')
    .send({ image: `data:image/png;base64,${sample('legacy', '483921.png')}` })
    .expect(200);

  assert.strictEqual(res.body.text, '483921');
  assert.ok(res.body.confidence > 0);
  assert.ok(typeof res.body.ms === 'number');
});

test('POST /ocr accepts bare base64 without the data URI prefix', async () => {
  const res = await request(app)
    .post('/ocr')
    .send({ image: sample('legacy', '105746.png') })
    .expect(200);

  assert.strictEqual(res.body.text, '105746');
});

test('POST /ocr/batch reads several captchas at once', async () => {
  const res = await request(app)
    .post('/ocr/batch')
    .send({ images: [sample('legacy', '483921.png'), sample('legacy', '105746.png')] })
    .expect(200);

  assert.deepStrictEqual(
    res.body.results.map((r) => r.text),
    ['483921', '105746']
  );
});

test('POST /ocr rejects a missing image', async () => {
  const res = await request(app).post('/ocr').send({}).expect(400);
  assert.strictEqual(res.body.error.code, 'IMAGE_REQUIRED');
});

test('POST /ocr rejects garbage base64', async () => {
  const res = await request(app).post('/ocr').send({ image: 'not base64 !!!' }).expect(400);
  assert.strictEqual(res.body.error.code, 'INVALID_BASE64');
});

test('POST /ocr rejects valid base64 that is not an image', async () => {
  const res = await request(app)
    .post('/ocr')
    .send({ image: Buffer.from('hello world, definitely not a png').toString('base64') })
    .expect(400);
  assert.strictEqual(res.body.error.code, 'UNSUPPORTED_MIME');
});

test('POST /ocr rejects an image over the size limit', async () => {
  const config = require('../src/lib/config');
  const oversized = Buffer.alloc(config.maxImageBytes + 1024, 1).toString('base64');
  const res = await request(app).post('/ocr').send({ image: oversized }).expect(400);
  assert.strictEqual(res.body.error.code, 'IMAGE_TOO_LARGE');
});

test('unknown routes return a JSON 404', async () => {
  const res = await request(app).get('/nope').expect(404);
  assert.strictEqual(res.body.error.code, 'NOT_FOUND');
});
