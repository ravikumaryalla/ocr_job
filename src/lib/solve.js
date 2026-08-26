'use strict';

const { PSM } = require('tesseract.js');
const config = require('./config');
const { buildInkField } = require('./inkMask');
const { extractGlyphs } = require('./extract');
const { cropGlyph, renderLine } = require('./crop');
const { vote } = require('./vote');
const variants = require('./variants');
const worker = require('./worker');

// Decode once, preprocess several ways, read every glyph, vote.

function firstChar(text, allowed) {
  for (const ch of text) {
    if (allowed.has(ch)) return ch;
  }
  return '';
}

function cleanText(raw, allowed) {
  return [...raw].filter((ch) => allowed.has(ch)).join('');
}

async function readVariant(field, variant, expectedLength, whitelist, allowed, wantDebug) {
  const extracted = extractGlyphs(field, variant, expectedLength);

  // A variant that could not find the right number of glyphs has mis-segmented
  // the image; its characters would be offset against everyone else's, so it
  // takes no part in the vote.
  if (extracted.boxes.length !== expectedLength) {
    return { name: variant.name, ok: false, strategy: extracted.strategy, boxes: extracted.boxes.length };
  }

  const crops = await Promise.all(
    extracted.boxes.map((box) => cropGlyph(extracted.mask, field.width, field.height, box))
  );

  const results = await Promise.all(
    crops.map((png) => worker.recognize(png, { whitelist, psm: variant.psm }))
  );

  const chars = results.map((res) => {
    const ch = firstChar(res.text.trim(), allowed);
    const symbol = res.symbols.find((s) => allowed.has(s.text));
    return {
      ch,
      confidence: ch ? (symbol ? symbol.confidence : res.confidence) : 0,
    };
  });

  const reading = {
    name: variant.name,
    ok: true,
    chars,
    strategy: extracted.strategy,
    threshold: extracted.threshold,
    text: chars.map((c) => c.ch).join(''),
  };

  if (wantDebug) {
    reading.crops = crops.map((c) => c.toString('base64'));
    reading.cleaned = (
      await renderLine(extracted.mask, field.width, field.height)
    ).toString('base64');
  }

  return reading;
}

/**
 * Last resort when every variant mis-segments: read the whole strip as one
 * line. Much weaker than per-glyph reading, but it beats returning nothing.
 */
async function readWholeLine(field, expectedLength, whitelist, allowed) {
  const extracted = extractGlyphs(field, variants.ALL[0], expectedLength);
  const png = await renderLine(extracted.mask, field.width, field.height);
  const res = await worker.recognize(png, { whitelist, psm: PSM.SINGLE_LINE });
  const text = cleanText(res.text, allowed);

  return {
    name: 'wholeLine',
    ok: text.length > 0,
    chars: [...text].map((ch) => ({ ch, confidence: res.confidence })),
    strategy: 'wholeLine',
    text,
  };
}

/**
 * @param {Buffer} buffer raw image bytes
 * @param {{expectedLength?: number, whitelist?: string, variantCount?: number,
 *          debug?: boolean}} opts
 */
async function solve(buffer, opts = {}) {
  const whitelist = opts.whitelist || config.whitelist;
  const allowed = new Set(whitelist);
  const expectedLength = opts.expectedLength || config.expectedLength;
  const chosen = variants.select(opts.variantCount || config.variants);

  const field = await buildInkField(buffer);

  const attempts = await Promise.all(
    chosen.map((variant) =>
      readVariant(field, variant, expectedLength, whitelist, allowed, opts.debug)
    )
  );

  let readings = attempts.filter((a) => a.ok);
  let fallback = null;

  if (readings.length === 0) {
    fallback = await readWholeLine(field, expectedLength, whitelist, allowed);
    if (fallback.ok) readings = [fallback];
  }

  const result = vote(readings, expectedLength);
  result.text = cleanText(result.text, allowed);

  result.variants = attempts.map((a) => ({
    name: a.name,
    ok: a.ok,
    text: a.text || '',
    strategy: a.strategy,
    boxes: a.boxes,
  }));
  result.usedVariants = readings.length;
  if (fallback) result.fallback = fallback.strategy;

  if (opts.debug) {
    result.debug = {
      background: field.bg,
      otsu: field.otsu,
      width: field.width,
      height: field.height,
      variants: attempts
        .filter((a) => a.ok)
        .map((a) => ({ name: a.name, cleaned: a.cleaned, crops: a.crops })),
    };
  }

  return result;
}

module.exports = { solve };
