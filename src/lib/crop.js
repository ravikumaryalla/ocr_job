'use strict';

const sharp = require('sharp');

// Rendering binary masks back into PNGs for Tesseract.
//
// Both constants below were swept against a labeled set rather than guessed,
// and the margin turned out to matter far more than the size: at margin 0.5
// per-character accuracy was 95% at every height tried (80/100/120/140), while
// 0.3 and 0.7 both fell to 88-90%. Too tight and Tesseract has no page context
// to work with; too loose and the glyph reads as noise on a blank field. Given
// height barely moves accuracy, 80 is chosen because it is the fastest.
//
// The upscale is deliberately left antialiased rather than re-thresholded -
// the LSTM engine reads soft edges better than hard ones.

const GLYPH_HEIGHT = 80;
const GLYPH_MARGIN = 0.5;
const LINE_SCALE = 3;

function maskToGray(mask, width, height, box) {
  const w = box.x1 - box.x0 + 1;
  const h = box.y1 - box.y0 + 1;
  const raw = Buffer.alloc(w * h, 255);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (mask[(box.y0 + y) * width + (box.x0 + x)]) raw[y * w + x] = 0;
    }
  }
  return { raw, width: w, height: h };
}

/** One glyph, scaled to a fixed height and centred on a padded square. */
async function cropGlyph(mask, width, height, box, opts = {}) {
  const targetHeight = opts.targetHeight || GLYPH_HEIGHT;
  const marginRatio = opts.margin === undefined ? GLYPH_MARGIN : opts.margin;

  const { raw, width: bw, height: bh } = maskToGray(mask, width, height, box);
  const scale = targetHeight / bh;
  const outW = Math.max(1, Math.round(bw * scale));
  const outH = targetHeight;

  const margin = Math.round(targetHeight * marginRatio);
  const canvas = Math.max(outW, outH) + margin * 2;
  const left = Math.round((canvas - outW) / 2);
  const top = Math.round((canvas - outH) / 2);

  return sharp(raw, { raw: { width: bw, height: bh, channels: 1 } })
    .resize(outW, outH, { kernel: 'lanczos3' })
    .extend({
      left,
      top,
      right: canvas - outW - left,
      bottom: canvas - outH - top,
      background: { r: 255, g: 255, b: 255 },
    })
    .withMetadata({ density: 300 })
    .png()
    .toBuffer();
}

/** The whole cleaned mask as one line, for the PSM 7 cross-check pass. */
async function renderLine(mask, width, height, opts = {}) {
  const scale = opts.scale || LINE_SCALE;
  const pad = opts.pad === undefined ? 20 : opts.pad;
  const { raw } = maskToGray(mask, width, height, { x0: 0, y0: 0, x1: width - 1, y1: height - 1 });

  return sharp(raw, { raw: { width, height, channels: 1 } })
    .resize(Math.round(width * scale), Math.round(height * scale), { kernel: 'lanczos3' })
    .extend({
      left: pad,
      right: pad,
      top: pad,
      bottom: pad,
      background: { r: 255, g: 255, b: 255 },
    })
    .withMetadata({ density: 300 })
    .png()
    .toBuffer();
}

module.exports = { cropGlyph, renderLine, maskToGray, GLYPH_HEIGHT, GLYPH_MARGIN };
