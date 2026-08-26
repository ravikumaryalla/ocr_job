'use strict';

process.env.NODE_ENV = process.env.NODE_ENV || 'label';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const { solve } = require('../src/lib/solve');
const worker = require('../src/lib/worker');
const config = require('../src/lib/config');

// Hand-labeling UI for harvested captchas.
//
// Reads from samples/ecourts-unlabeled/ and writes to samples/ecourts/<digits>.png,
// where the filename is the ground truth the benchmark reads back.
//
// The input is pre-filled with the current OCR guess, so labeling is mostly
// pressing Enter - which is the point, because a benchmark is only worth
// having if building it is cheap enough to actually do.

const SAMPLES = path.join(__dirname, '..', 'samples');
const INBOX = path.join(SAMPLES, 'ecourts-unlabeled');
const OUTBOX = path.join(SAMPLES, 'ecourts');
const IMAGE = /\.(png|jpe?g|gif|bmp)$/i;
const PORT = Number(process.env.LABEL_PORT) || 3334;

function pending() {
  if (!fs.existsSync(INBOX)) return [];
  return fs.readdirSync(INBOX).filter((f) => IMAGE.test(f)).sort();
}

/** Keeps duplicate answers apart; bench/run.js strips the __N when reading. */
function destinationFor(label) {
  let candidate = path.join(OUTBOX, `${label}.png`);
  let n = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(OUTBOX, `${label}__${n}.png`);
    n += 1;
  }
  return candidate;
}

const PAGE = `<!doctype html>
<meta charset="utf-8">
<title>captcha labeller</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; margin: 0; display: grid;
         place-items: center; min-height: 100vh; gap: 1rem; }
  #shot { image-rendering: pixelated; width: 600px; max-width: 90vw;
          border: 1px solid #8888; background: #fff; }
  #guess { font-size: 2.5rem; font-family: ui-monospace, monospace; width: 8ch;
           text-align: center; letter-spacing: .1em; }
  #meta { opacity: .7; font-size: .9rem; font-family: ui-monospace, monospace; }
  #done { font-size: 1.2rem; }
  kbd { border: 1px solid #8888; border-radius: 3px; padding: 0 .3em; }
</style>
<img id="shot" alt="captcha">
<input id="guess" autocomplete="off" autofocus>
<div id="meta"></div>
<div id="done"><kbd>Enter</kbd> save &amp; next &middot; <kbd>Esc</kbd> skip</div>
<script>
  let current = null;
  const shot = document.getElementById('shot');
  const guess = document.getElementById('guess');
  const meta = document.getElementById('meta');

  async function load() {
    const res = await fetch('/api/next');
    const data = await res.json();
    if (!data.file) {
      shot.removeAttribute('src');
      meta.textContent = 'inbox empty - ' + data.labelled + ' labelled';
      guess.disabled = true;
      return;
    }
    current = data.file;
    shot.src = 'data:image/png;base64,' + data.image;
    guess.value = data.guess || '';
    guess.disabled = false;
    guess.focus();
    guess.select();
    meta.textContent = data.remaining + ' left  |  guess "' + (data.guess || '-') +
      '" conf ' + data.confidence + '  agree ' + data.agreement;
  }

  async function send(url, body) {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    load();
  }

  guess.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && guess.value.trim()) {
      send('/api/label', { file: current, label: guess.value.trim() });
    } else if (e.key === 'Escape') {
      send('/api/skip', { file: current });
    }
  });

  load();
</script>`;

function createApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  const skipped = new Set();

  app.get('/', (req, res) => res.type('html').send(PAGE));

  app.get('/api/next', async (req, res, next) => {
    try {
      const queue = pending().filter((f) => !skipped.has(f));
      const labelled = fs.existsSync(OUTBOX)
        ? fs.readdirSync(OUTBOX).filter((f) => IMAGE.test(f)).length
        : 0;

      if (queue.length === 0) return res.json({ file: null, labelled });

      const file = queue[0];
      const buffer = fs.readFileSync(path.join(INBOX, file));

      let guess = { text: '', confidence: 0, agreement: 0 };
      try {
        guess = await solve(buffer, { expectedLength: config.expectedLength });
      } catch {
        // A crash on one image should not stop the labelling run.
      }

      return res.json({
        file,
        image: buffer.toString('base64'),
        guess: guess.text,
        confidence: guess.confidence,
        agreement: guess.agreement,
        remaining: queue.length,
        labelled,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/label', (req, res) => {
    const { file, label } = req.body || {};
    if (!file || !label || !/^[0-9A-Za-z]+$/.test(label)) {
      return res.status(400).json({ error: 'file and an alphanumeric label are required' });
    }
    const from = path.join(INBOX, path.basename(file));
    if (!fs.existsSync(from)) return res.status(404).json({ error: 'no such file' });

    fs.mkdirSync(OUTBOX, { recursive: true });
    fs.renameSync(from, destinationFor(label));
    return res.json({ ok: true });
  });

  app.post('/api/skip', (req, res) => {
    const { file } = req.body || {};
    if (file) skipped.add(path.basename(file));
    return res.json({ ok: true });
  });

  return app;
}

async function main() {
  fs.mkdirSync(INBOX, { recursive: true });
  fs.mkdirSync(OUTBOX, { recursive: true });

  console.log('warming tesseract so the first guess is not a stall...');
  await worker.init();

  createApp().listen(PORT, () => {
    console.log(`captcha labeller  ->  http://localhost:${PORT}`);
    console.log(`  inbox  ${INBOX}  (${pending().length} waiting)`);
    console.log(`  outbox ${OUTBOX}`);
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { createApp };
