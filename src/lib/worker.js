'use strict';

const { createWorker, PSM } = require('tesseract.js');
const config = require('./config');

// A Tesseract worker handles one recognize() at a time, so we keep a small
// round-robin pool of pre-warmed workers and queue work onto the least busy
// one. Creating a worker per request costs 1-2s; reusing them keeps us fast.
//
// A solve fans out into ~30 recognize() calls (a few preprocessing variants x
// six glyphs each), so pool throughput matters much more here than it did
// when one image meant one call. OCR_WORKERS=4 is a sensible default on any
// modern box.
const pool = [];
let ready = false;
let initPromise = null;

function makeSlot(worker) {
  return { worker, whitelist: null, psm: null, queue: Promise.resolve(), depth: 0 };
}

async function init() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    for (let i = 0; i < config.workers; i += 1) {
      const worker = await createWorker('eng');
      pool.push(makeSlot(worker));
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
 * Flattens Tesseract's block tree down to the symbols we care about. Present
 * only when the recognize call asks for `blocks` output - v6 returns text
 * alone by default - so callers must cope with an empty list.
 */
function extractSymbols(data) {
  const out = [];
  for (const block of data.blocks || []) {
    for (const paragraph of block.paragraphs || []) {
      for (const line of paragraph.lines || []) {
        for (const word of line.words || []) {
          for (const symbol of word.symbols || []) {
            out.push({
              text: symbol.text,
              confidence: symbol.confidence,
              choices: (symbol.choices || []).map((c) => ({
                text: c.text,
                confidence: c.confidence,
              })),
            });
          }
        }
      }
    }
  }
  return out;
}

/**
 * Runs OCR on an already-preprocessed image buffer.
 * @param {Buffer} buffer
 * @param {{whitelist?: string, psm?: number}} opts
 */
async function recognize(buffer, opts = {}) {
  if (!ready) await init();

  const whitelist = opts.whitelist || config.whitelist;
  const psm = opts.psm === undefined ? PSM.SINGLE_LINE : opts.psm;

  const slot = pickSlot();
  slot.depth += 1;

  const run = slot.queue.then(async () => {
    if (slot.whitelist !== whitelist || slot.psm !== psm) {
      await slot.worker.setParameters({
        tessedit_char_whitelist: whitelist,
        tessedit_pageseg_mode: String(psm),
      });
      slot.whitelist = whitelist;
      slot.psm = psm;
    }

    const { data } = await slot.worker.recognize(buffer, {}, { text: true, blocks: true });
    return {
      text: data.text || '',
      confidence: data.confidence,
      symbols: extractSymbols(data),
    };
  });

  // Keep the chain alive even when a job rejects, so the slot stays usable.
  slot.queue = run
    .then(
      () => undefined,
      () => undefined
    )
    .finally(() => {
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

module.exports = { init, isReady, recognize, terminate, PSM };
