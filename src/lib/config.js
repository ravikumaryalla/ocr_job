'use strict';

require('dotenv').config({ quiet: true });

const config = {
  port: Number(process.env.PORT) || 3000,
  maxImageBytes: (Number(process.env.MAX_IMAGE_MB) || 5) * 1024 * 1024,
  whitelist: process.env.OCR_WHITELIST || '0123456789',
  // A solve fans out into roughly variants x expectedLength recognize()
  // calls, so the pool matters much more than it did for one-shot OCR.
  workers: Math.max(1, Number(process.env.OCR_WORKERS) || 4),
  batchLimit: Number(process.env.OCR_BATCH_LIMIT) || 10,
  variants: Math.max(1, Number(process.env.OCR_VARIANTS) || 4),
  expectedLength: Math.max(1, Number(process.env.OCR_EXPECTED_LENGTH) || 6),
  httpLog: process.env.HTTP_LOG !== '0',
};

module.exports = config;
