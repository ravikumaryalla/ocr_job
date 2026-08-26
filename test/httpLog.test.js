'use strict';

process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert');

const config = require('../src/lib/config');
const { formatOutcome } = require('../src/lib/httpLog');

// The log line is the whole contract here: it must name the code we answered
// with, and it must never leak the request body into stdout.

const line = (method, url, status, body, ms = 163) =>
  formatOutcome({ method, originalUrl: url }, { statusCode: status }, body, ms);

test('a successful /ocr logs the code and the numbers behind it', () => {
  const out = line('POST', '/ocr', 200, {
    text: '334797',
    confidence: 93,
    agreement: 0.75,
    usedVariants: 4,
    perChar: [{ char: '3', confidence: 96, alternatives: [{ char: '8', confidence: 12 }] }],
  });

  assert.match(out, /POST \/ocr/);
  assert.match(out, /200/);
  assert.match(out, /334797/);
  assert.match(out, /conf 93/);
  assert.match(out, /agree 0\.75/);
  assert.match(out, new RegExp(`4/${config.variants} variants`));
  assert.match(out, /163ms/);
  // perChar is for the caller, not the log.
  assert.doesNotMatch(out, /alternatives|perChar/);
});

test('an unreadable captcha logs the failure code', () => {
  const out = line('POST', '/ocr', 422, {
    error: {
      code: 'NO_TEXT_FOUND',
      message: 'no characters could be read from the image',
      variants: [{ name: 'a', ok: false, boxes: 4 }],
    },
  });

  assert.match(out, /422/);
  assert.match(out, /NO_TEXT_FOUND/);
  assert.match(out, /no characters could be read/);
  assert.doesNotMatch(out, /boxes/);
});

test('a rejected request logs its error code', () => {
  const out = line('POST', '/ocr', 400, {
    error: { code: 'IMAGE_REQUIRED', message: '"image" must be a non-empty base64 string or data URI' },
  });

  assert.match(out, /400/);
  assert.match(out, /IMAGE_REQUIRED/);
});

test('a long error message is clipped', () => {
  const out = line('POST', '/ocr', 500, {
    error: { code: 'INTERNAL_ERROR', message: 'x'.repeat(400) },
  });

  assert.ok(out.length < 140, `line was ${out.length} chars`);
  assert.match(out, /…/);
});

test('a batch logs every slot, with ERR where one failed', () => {
  const out = line('POST', '/ocr/batch', 200, {
    results: [
      { index: 0, text: '334797', confidence: 93 },
      { index: 1, text: '105746', confidence: 88 },
      { index: 2, error: { code: 'INVALID_BASE64', message: 'nope' } },
    ],
    ms: 310,
  });

  assert.match(out, /334797, 105746, ERR/);
  assert.match(out, /2\/3 ok/);
});

test('/health and unknown routes log something useful', () => {
  assert.match(line('GET', '/health', 200, { status: 'ok', workerReady: true }), /workerReady=true/);
  assert.match(
    line('GET', '/nope', 404, { error: { code: 'NOT_FOUND', message: 'no route for GET /nope' } }),
    /404 {2}NOT_FOUND/
  );
});

test('no response field can drag base64 into the log', () => {
  const base64 = 'iVBORw0KGgoAAAANSUhEUg' + 'A'.repeat(500);
  const out = line('POST', '/ocr', 200, {
    text: '334797',
    confidence: 93,
    debug: { variants: [{ name: 'a', cleaned: base64, crops: [base64, base64] }] },
    variants: [{ name: 'a', ok: true, text: '334797' }],
  });

  assert.doesNotMatch(out, /[A-Za-z0-9+/]{40,}/);
});

test('a response that never called res.json still logs', () => {
  const out = line('GET', '/health', 204, null, 0);
  assert.match(out, /GET {2}\/health/);
  assert.match(out, /204/);
  assert.match(out, /0ms/);
});
