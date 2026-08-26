'use strict';

require('dotenv').config({ quiet: true });

const config = {
  port: Number(process.env.PORT) || 3000,
  maxImageBytes: (Number(process.env.MAX_IMAGE_MB) || 5) * 1024 * 1024,
  whitelist: process.env.OCR_WHITELIST || '0123456789',
  workers: Math.max(1, Number(process.env.OCR_WORKERS) || 2),
  batchLimit: Number(process.env.OCR_BATCH_LIMIT) || 10,
};

module.exports = config;
