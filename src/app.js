'use strict';

const express = require('express');
const cors = require('cors');

const config = require('./lib/config');
const { requestLogger } = require('./lib/httpLog');
const ocrRouter = require('./routes/ocr');
const worker = require('./lib/worker');

function createApp() {
  const app = express();

  app.use(cors());
  // Ahead of express.json: a rejected body (too large, malformed) skips every
  // middleware after the parser, and those are the requests worth seeing.
  if (config.httpLog && process.env.NODE_ENV !== 'test') app.use(requestLogger());
  // Base64 inflates the payload by ~33%, so the JSON limit sits above MAX_IMAGE_MB.
  app.use(express.json({ limit: '10mb' }));

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', workerReady: worker.isReady() });
  });

  app.use('/ocr', ocrRouter);

  app.use((req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: `no route for ${req.method} ${req.path}` } });
  });

  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const status = err.status || (err.type === 'entity.too.large' ? 400 : 500);
    const code = err.code || (status === 400 ? 'BAD_REQUEST' : 'INTERNAL_ERROR');
    if (status >= 500) console.error(err);
    res.status(status).json({
      error: { code, message: status >= 500 ? 'internal error' : err.message },
    });
  });

  return app;
}

module.exports = { createApp };
