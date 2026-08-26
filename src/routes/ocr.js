'use strict';

const express = require('express');
const config = require('../lib/config');
const { decodeImage } = require('../lib/decodeImage');
const { solve } = require('../lib/solve');

const router = express.Router();

function resolveWhitelist(value) {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return config.whitelist;
}

// The caller almost always knows how many characters to expect - eCourts
// captchas are always 6 digits - and telling us lets a mis-segmented variant
// be discarded instead of voting nonsense into the result.
function resolveExpectedLength(value) {
  const n = Number(value);
  if (Number.isInteger(n) && n > 0 && n <= 32) return n;
  return config.expectedLength;
}

function readCaptcha(image, body) {
  const { buffer } = decodeImage(image);
  return solve(buffer, {
    whitelist: resolveWhitelist(body && body.whitelist),
    expectedLength: resolveExpectedLength(body && body.expectedLength),
    debug: Boolean(body && body.debug),
  });
}

router.post('/', async (req, res, next) => {
  const startedAt = Date.now();
  try {
    const result = await readCaptcha(req.body && req.body.image, req.body);

    if (result.text === '') {
      // Carry the per-variant detail into the failure. A bare 422 gives the
      // caller nothing to act on, and the two causes need opposite responses:
      // every variant mis-segmenting (boxes != expectedLength) means the
      // expectedLength or the image is wrong, while variants segmenting fine
      // but reading nothing points at the glyphs themselves.
      return res.status(422).json({
        error: {
          code: 'NO_TEXT_FOUND',
          message: 'no characters could be read from the image',
          expectedLength: resolveExpectedLength(req.body && req.body.expectedLength),
          usedVariants: result.usedVariants,
          variants: result.variants,
        },
      });
    }

    return res.json({
      text: result.text,
      confidence: result.confidence,
      perChar: result.perChar,
      agreement: result.agreement,
      usedVariants: result.usedVariants,
      ms: Date.now() - startedAt,
      ...(result.debug ? { debug: result.debug, variants: result.variants } : {}),
    });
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

    const results = await Promise.all(
      images.map(async (image, index) => {
        try {
          const result = await readCaptcha(image, req.body);
          return {
            index,
            text: result.text,
            confidence: result.confidence,
            perChar: result.perChar,
            agreement: result.agreement,
          };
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
