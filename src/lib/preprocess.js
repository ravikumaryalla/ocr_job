'use strict';

const sharp = require('sharp');

// Captchas are small and noisy: upscaling before thresholding buys far more
// accuracy than fiddling with the threshold value itself.
const DEFAULTS = {
  scale: 3,
  maxWidth: 2000,
  median: 1,
  threshold: 128,
  normalize: true,
};

/**
 * Returns a cleaned-up PNG buffer ready for Tesseract.
 * Falls back to the original bytes if sharp cannot read the image, so a weird
 * but decodable format still gets a shot at OCR.
 */
async function preprocess(buffer, options = {}) {
  const opts = { ...DEFAULTS, ...options };

  try {
    const image = sharp(buffer, { failOn: 'none' });
    const meta = await image.metadata();

    const targetWidth = Math.min(Math.round((meta.width || 300) * opts.scale), opts.maxWidth);

    let pipeline = image.grayscale();
    if (opts.normalize) pipeline = pipeline.normalize();
    pipeline = pipeline.resize({ width: targetWidth, kernel: 'lanczos3' });
    if (opts.median > 0) pipeline = pipeline.median(opts.median);
    if (opts.threshold > 0) pipeline = pipeline.threshold(opts.threshold);

    return await pipeline.png().toBuffer();
  } catch (err) {
    return buffer;
  }
}

module.exports = { preprocess, DEFAULTS };
