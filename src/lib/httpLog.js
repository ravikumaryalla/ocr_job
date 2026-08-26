'use strict';

const config = require('./config');

const MAX_MESSAGE = 60;

function clip(value, max = MAX_MESSAGE) {
  const flat = String(value).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * What the caller was told, in one phrase. Deliberately narrow: perChar,
 * variants and debug exist for the caller, not for the log, and the request
 * body is never touched at all - it is mostly a megabyte of base64.
 */
function outcome(body) {
  if (!body || typeof body !== 'object') return '';

  if (body.error) {
    return [body.error.code || 'ERROR', clip(body.error.message || '')].filter(Boolean).join('  ');
  }

  // /ocr/batch - one slot per image, so a partial failure is visible.
  if (Array.isArray(body.results)) {
    const codes = body.results.map((r) => (r && r.text ? r.text : 'ERR'));
    const ok = codes.filter((c) => c !== 'ERR').length;
    return `${codes.join(', ')}  ${ok}/${codes.length} ok`;
  }

  // /ocr - the code we handed back, and the numbers the caller decides on.
  if (typeof body.text === 'string') {
    const parts = [body.text || '(empty)'];
    if (typeof body.confidence === 'number') parts.push(`conf ${body.confidence}`);
    if (typeof body.agreement === 'number') parts.push(`agree ${body.agreement}`);
    if (typeof body.usedVariants === 'number') {
      parts.push(`${body.usedVariants}/${config.variants} variants`);
    }
    return parts.join('  ');
  }

  if (typeof body.status === 'string') return `workerReady=${body.workerReady}`;

  return '';
}

/** One line per request: what was asked, what we answered, how long it took. */
function formatOutcome(req, res, body, ms) {
  const route = `${req.method.padEnd(4)} ${req.originalUrl || req.url}`;
  return [
    route.padEnd(16),
    String(res.statusCode).padEnd(3),
    outcome(body).padEnd(46),
    `${Math.round(ms)}ms`,
  ].join('  ');
}

function requestLogger(log = console.log) {
  return (req, res, next) => {
    const startedAt = process.hrtime.bigint();
    let body = null;

    // Every route in the app answers through res.json - the routes, the 404 and
    // the error handler - so wrapping it catches all of them in one place.
    const json = res.json.bind(res);
    res.json = (payload) => {
      body = payload;
      return json(payload);
    };

    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
      log(formatOutcome(req, res, body, ms));
    });

    next();
  };
}

module.exports = { formatOutcome, requestLogger };
