'use strict';

const config = require('./lib/config');
const { createApp } = require('./app');
const worker = require('./lib/worker');

async function main() {
  console.log(`warming ${config.workers} tesseract worker(s)...`);
  await worker.init();

  const server = createApp().listen(config.port, () => {
    console.log(`ocr-job listening on http://localhost:${config.port} (whitelist: "${config.whitelist}")`);
  });

  const shutdown = async (signal) => {
    console.log(`${signal} received, shutting down`);
    server.close();
    await worker.terminate();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('failed to start ocr-job:', err);
  process.exit(1);
});
