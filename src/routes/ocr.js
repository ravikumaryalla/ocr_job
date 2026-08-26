'use strict';

const express = require('express');
const config = require('../lib/config');
const { decodeImage } = require('../lib/decodeImage');
const { preprocess } = require('../lib/preprocess');
const worker = require('../lib/worker');

const router = express.Router();

function resolveWhitelist(value) {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return config.whitelist;
}

// Tesseract happily emits stray spaces/newlines and the odd character outside
// the whitelist; strip both so the caller gets exactly the captcha string.
function cleanText(raw, whitelist) {
  const allowed = new Set(whitelist.split(''));
  return raw
    .split('')
    .filter((ch) => allowed.has(ch))
    .join('');
}

async function readCaptcha(image, whitelist) {
  const { buffer } = decodeImage(image);
  const processed = await preprocess(buffer);
  const { text, confidence } = await worker.recognize(processed, whitelist);
  return { text: cleanText(text, whitelist), confidence };
}

router.post('/', async (req, res, next) => {
  const startedAt = Date.now();
  try {
    const whitelist = resolveWhitelist(req.body && req.body.whitelist);
    const { text, confidence } = await readCaptcha(req.body && req.body.image, whitelist);

    if (text === '') {
      return res.status(422).json({
        error: { code: 'NO_TEXT_FOUND', message: 'no characters could be read from the image' },
      });
    }

    return res.json({ text, confidence, ms: Date.now() - startedAt });
  } catch (err) {
    return next(err);
  }
});

router.post('/batch', async (req, res, next) => {
  const startedAt = Date.now();
  try {
    const images = req.body && req.body.images;
    if (!Array.isArray(images) || images.length === 0) {
      return res.status(400).json({
        error: { code: 'IMAGES_REQUIRED', message: '"images" must be a non-empty array' },
      });
    }
    if (images.length > config.batchLimit) {
      return res.status(400).json({
        error: { code: 'BATCH_TOO_LARGE', message: `at most ${config.batchLimit} images per request` },
      });
    }

    const whitelist = resolveWhitelist(req.body.whitelist);
    const results = await Promise.all(
      images.map(async (image, index) => {
        try {
          const { text, confidence } = await readCaptcha(image, whitelist);
          return { index, text, confidence };
        } catch (err) {
          return {
            index,
            error: { code: err.code || 'OCR_FAILED', message: err.message },
          };
        }
      })
    );

    return res.json({ results, ms: Date.now() - startedAt });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
