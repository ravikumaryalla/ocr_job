'use strict';

const sharp = require('sharp');

// Turning a multi-colour captcha into a binary mask.
//
// The obvious approach - grayscale() then threshold() - is what the old
// pipeline did, and it is exactly wrong for these captchas. Luma is a weighted
// average, so a saturated colour can land anywhere on the scale: bright green
// (0,255,0) is luma 150, orange (255,140,0) is 160, olive (200,200,0) is 190.
// Thresholding at 128 turns all three white and deletes the digit outright.
//
// Instead measure each pixel's L-infinity distance from the *background*
// colour. Every saturated hue is far from white in at least one channel, so
// green, orange and olive all score ~255 exactly like black does. Measuring
// against the estimated background rather than hardcoded white is also what
// keeps the legacy grey-background samples (bg 242,242,242) working.

const DEFAULT_THRESHOLD = 90;
const OTSU_FLOOR = 60;
const OTSU_CEIL = 160;

async function loadPixels(buffer) {
  const { data, info } = await sharp(buffer, { failOn: 'none' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

/**
 * Per-channel median of the 1px border ring. The frame of a captcha is always
 * background, and a median shrugs off the odd noise dot or line end that
 * happens to touch the edge.
 */
function estimateBackground(data, width, height, channels) {
  const samples = [[], [], []];
  let opaque = 0;
  let total = 0;

  const take = (x, y) => {
    const o = (y * width + x) * channels;
    total += 1;
    if (channels === 4 && data[o + 3] < 128) return;
    opaque += 1;
    samples[0].push(data[o]);
    samples[1].push(data[o + 1]);
    samples[2].push(data[o + 2]);
  };

  for (let x = 0; x < width; x += 1) {
    take(x, 0);
    if (height > 1) take(x, height - 1);
  }
  for (let y = 1; y < height - 1; y += 1) {
    take(0, y);
    if (width > 1) take(width - 1, y);
  }

  // A mostly-transparent border tells us nothing; assume white paper.
  if (total === 0 || opaque < total * 0.25) return [255, 255, 255];

  return samples.map((channel) => {
    channel.sort((a, b) => a - b);
    return channel[channel.length >> 1];
  });
}

/**
 * ink = max(|R-bgR|, |G-bgG|, |B-bgB|), scaled by alpha so a translucent
 * pixel counts as partly background.
 */
function inkValues(data, width, height, channels, bg) {
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const o = i * channels;
    const dr = Math.abs(data[o] - bg[0]);
    const dg = Math.abs(data[o + 1] - bg[1]);
    const db = Math.abs(data[o + 2] - bg[2]);
    let v = dr > dg ? dr : dg;
    if (db > v) v = db;
    if (channels === 4) v = (v * data[o + 3]) / 255;
    ink[i] = v;
  }
  return ink;
}

/**
 * Otsu over the ink histogram, ignoring near-zero values. A plain Otsu is
 * useless here: ~90% of a captcha is pure background, so the between-class
 * variance peaks at a threshold that just separates "paper" from "not paper".
 * Restricting to actual ink and clamping keeps it in a sane band.
 */
function otsuThreshold(ink, floor = OTSU_FLOOR, ceil = OTSU_CEIL) {
  const hist = new Float64Array(256);
  let count = 0;
  for (let i = 0; i < ink.length; i += 1) {
    const v = ink[i];
    if (v < 16) continue;
    hist[v] += 1;
    count += 1;
  }
  if (count === 0) return floor;

  let sum = 0;
  for (let t = 0; t < 256; t += 1) sum += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let best = floor;
  let bestVar = -1;

  for (let t = 0; t < 256; t += 1) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = count - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > bestVar) {
      bestVar = between;
      best = t;
    }
  }

  return Math.min(ceil, Math.max(floor, best));
}

function thresholdInk(ink, threshold) {
  const mask = new Uint8Array(ink.length);
  for (let i = 0; i < ink.length; i += 1) mask[i] = ink[i] >= threshold ? 1 : 0;
  return mask;
}

/**
 * Decodes the image once and returns everything the variants need, so a
 * multi-variant solve pays the decode + ink cost a single time.
 */
async function buildInkField(buffer) {
  const { data, width, height, channels } = await loadPixels(buffer);
  const bg = estimateBackground(data, width, height, channels);
  const ink = inkValues(data, width, height, channels, bg);
  return { ink, width, height, bg, otsu: otsuThreshold(ink) };
}

module.exports = {
  buildInkField,
  estimateBackground,
  inkValues,
  otsuThreshold,
  thresholdInk,
  loadPixels,
  DEFAULT_THRESHOLD,
};
