'use strict';

const { createWorker, PSM } = require('tesseract.js');
const config = require('./config');

// A Tesseract worker handles one recognize() at a time, so we keep a small
// round-robin pool of pre-warmed workers and queue work onto the least busy one.
// Creating a worker per request costs 1-2s; reusing them keeps us under ~500ms.
const pool = [];
let ready = false;
let initPromise = null;

function makeSlot(worker) {
  return { worker, whitelist: null, queue: Promise.resolve(), depth: 0 };
}

async function init() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    for (let i = 0; i < config.workers; i += 1) {
      const worker = await createWorker('eng');
      await worker.setParameters({
        tessedit_char_whitelist: config.whitelist,
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
      });
      const slot = makeSlot(worker);
      slot.whitelist = config.whitelist;
      pool.push(slot);
    }
    ready = true;
  })();

  return initPromise;
}

function isReady() {
  return ready;
}

function pickSlot() {
  return pool.reduce((best, slot) => (slot.depth < best.depth ? slot : best), pool[0]);
}

/**
 * Runs OCR on an already-preprocessed image buffer.
 * `whitelist` overrides the characters Tesseract may emit for this call.
 */
async function recognize(buffer, whitelist = config.whitelist) {
  if (!ready) await init();

  const slot = pickSlot();
  slot.depth += 1;

  const run = slot.queue.then(async () => {
    if (slot.whitelist !== whitelist) {
      await slot.worker.setParameters({ tessedit_char_whitelist: whitelist });
      slot.whitelist = whitelist;
    }
    const { data } = await slot.worker.recognize(buffer);
    return { text: data.text || '', confidence: data.confidence };
  });

  // Keep the chain alive even when a job rejects, so the slot stays usable.
  slot.queue = run.then(
    () => undefined,
    () => undefined
  ).finally(() => {
    slot.depth -= 1;
  });

  return run;
}

async function terminate() {
  ready = false;
  initPromise = null;
  const slots = pool.splice(0, pool.length);
  await Promise.all(slots.map((slot) => slot.worker.terminate().catch(() => undefined)));
}

module.exports = { init, isReady, recognize, terminate };
