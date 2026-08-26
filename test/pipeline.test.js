'use strict';

process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert');

const morph = require('../src/lib/morph');
const { findComponents, groupByColumn, seedAreas, classifyComponents } = require('../src/lib/components');
const { segment, tighten, equalSplit } = require('../src/lib/segment');
const { estimateBackground, inkValues, thresholdInk, otsuThreshold } = require('../src/lib/inkMask');
const { vote } = require('../src/lib/vote');

// Pure-geometry tests over hand-built masks. No Tesseract, so these run in
// milliseconds and pin the parts of the pipeline that are easy to break.

/** Builds a mask from an ASCII picture: '#' is ink, anything else background. */
function maskOf(rows) {
  const height = rows.length;
  const width = rows[0].length;
  const mask = new Uint8Array(width * height);
  rows.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      if (ch === '#') mask[y * width + x] = 1;
    });
  });
  return { mask, width, height };
}

function rgba(pixels) {
  const buf = Buffer.alloc(pixels.length * 4);
  pixels.forEach((p, i) => {
    buf[i * 4] = p[0];
    buf[i * 4 + 1] = p[1];
    buf[i * 4 + 2] = p[2];
    buf[i * 4 + 3] = p.length > 3 ? p[3] : 255;
  });
  return buf;
}

test('ink metric keeps saturated colours that luma thresholding destroys', () => {
  // The exact failure this pipeline exists to fix: on a white background,
  // bright green, orange and olive all have luma above 128, so the old
  // grayscale().threshold(128) turned them white and deleted the digit.
  const colours = [
    [255, 255, 255], // background
    [0, 0, 0], // black
    [0, 255, 0], // bright green   luma ~150
    [255, 140, 0], // orange        luma ~160
    [200, 200, 0], // olive         luma ~190
    [20, 20, 210], // blue
  ];
  const data = rgba(colours);
  const bg = [255, 255, 255];
  const ink = inkValues(data, colours.length, 1, 4, bg);

  assert.strictEqual(ink[0], 0, 'background must be zero ink');
  for (let i = 1; i < colours.length; i += 1) {
    assert.ok(ink[i] >= 200, `colour ${i} scored only ${ink[i]}`);
  }

  const mask = thresholdInk(ink, 90);
  assert.deepStrictEqual([...mask], [0, 1, 1, 1, 1, 1]);
});

test('background is estimated from the border, not assumed white', () => {
  // The legacy samples sit on (242,242,242); measuring distance from an
  // assumed white would rate the whole page as faint ink.
  const width = 4;
  const height = 4;
  const pixels = [];
  for (let i = 0; i < width * height; i += 1) pixels.push([242, 242, 242]);
  pixels[5] = [0, 0, 0];
  pixels[6] = [0, 0, 0];

  const bg = estimateBackground(rgba(pixels), width, height, 4);
  assert.deepStrictEqual(bg, [242, 242, 242]);

  const ink = inkValues(rgba(pixels), width, height, 4, bg);
  assert.strictEqual(ink[0], 0);
  assert.strictEqual(ink[5], 242);
});

test('background falls back to white when the border is transparent', () => {
  const pixels = [];
  for (let i = 0; i < 9; i += 1) pixels.push([10, 10, 10, 0]);
  assert.deepStrictEqual(estimateBackground(rgba(pixels), 3, 3, 4), [255, 255, 255]);
});

test('otsu threshold ignores the background pixels and stays in band', () => {
  const ink = new Uint8Array(1000);
  for (let i = 0; i < 900; i += 1) ink[i] = 0; // page
  for (let i = 900; i < 1000; i += 1) ink[i] = 230; // glyphs
  const t = otsuThreshold(ink);
  assert.ok(t >= 60 && t <= 160, `threshold ${t} left the clamp band`);
});

test('connected components find separate blobs with 8-connectivity', () => {
  const { mask, width, height } = maskOf([
    '##...##',
    '##...##',
    '.......',
    '#......',
    '.#.....',
  ]);
  const { components } = findComponents(mask, width, height);
  assert.strictEqual(components.length, 3);
  // The diagonal pair touches only corner-to-corner, so 8-connectivity must
  // join it into one component rather than two.
  const diagonal = components.find((c) => c.y0 === 3);
  assert.strictEqual(diagonal.area, 2);
});

test('opening removes a hairline but keeps a thick stroke', () => {
  const { mask, width, height } = maskOf([
    '..........',
    '.########.',
    '..........',
    '.####.....',
    '.####.....',
    '.####.....',
  ]);
  const opened = morph.open(mask, width, height, 1);
  const { components } = findComponents(opened, width, height);
  assert.strictEqual(components.length, 1, 'the 1px line should be gone');
  assert.ok(components[0].y0 >= 3, 'the surviving blob should be the thick one');
});

test('line removal deletes a shallow diagonal that run-length scans miss', () => {
  // A line at ~7 degrees: it steps down a row every few pixels, so its
  // horizontal run is short and its diagonal run is ~1. Only an
  // arbitrary-angle scan catches it.
  const width = 60;
  const height = 20;
  const mask = new Uint8Array(width * height);
  for (let x = 0; x < width; x += 1) {
    const y = 4 + Math.round(x * 0.12);
    mask[y * width + x] = 1;
  }
  const after = morph.removeThinLines(mask, width, height);

  // The body of the line must be gone. Its two ends legitimately survive:
  // there is no room for a full-length scan through a pixel near the edge of
  // the frame. Those stubs are short and hairline-thin, so extract.js drops
  // them before they can be mistaken for a glyph.
  let survivors = 0;
  for (let x = 12; x < width - 12; x += 1) {
    if (after[(4 + Math.round(x * 0.12)) * width + x]) survivors += 1;
  }
  assert.strictEqual(survivors, 0, `${survivors} pixels of the line body remain`);
});

test('line removal spares a digit-thickness stroke of the same length', () => {
  const width = 60;
  const height = 20;
  const mask = new Uint8Array(width * height);
  for (let x = 5; x < 45; x += 1) {
    for (let y = 8; y < 13; y += 1) mask[y * width + x] = 1; // 5px thick
  }
  const before = mask.reduce((a, b) => a + b, 0);
  const after = morph.removeThinLines(mask, width, height);
  assert.strictEqual(after.reduce((a, b) => a + b, 0), before);
});

test('seedAreas marks which components survive an erosion', () => {
  const { mask, width, height } = maskOf([
    '.....######',
    '.#...######',
    '.....######',
    '.....######',
  ]);
  const { components, labels } = findComponents(mask, width, height);
  const seed = morph.erode(mask, width, height, 1);
  const areas = seedAreas(labels, components, seed);

  const dot = components.find((c) => c.area === 1);
  const block = components.find((c) => c.area > 10);
  assert.strictEqual(areas[dot.index], 0, 'a single pixel has no thick core');
  assert.ok(areas[block.index] > 0, 'the block should survive erosion');
});

test('groupByColumn reassembles a glyph broken into stacked bands', () => {
  const { mask, width, height } = maskOf([
    '#####.......',
    '#####.......',
    '............',
    '.####.......',
    '.####.......',
    '............',
    '.......#####',
    '.......#####',
  ]);
  const { components } = findComponents(mask, width, height);
  assert.strictEqual(components.length, 3);

  const groups = groupByColumn(components, 0.5);
  assert.strictEqual(groups.length, 2, 'the two stacked bands are one glyph');
  assert.strictEqual(groups[0].parts.length, 2);
  assert.strictEqual(groups[0].y1, 4);
});

test('groupByColumn leaves neighbouring glyphs apart', () => {
  const { mask, width, height } = maskOf([
    '####..####',
    '####..####',
    '####..####',
  ]);
  const { components } = findComponents(mask, width, height);
  assert.strictEqual(groupByColumn(components, 0.5).length, 2);
});

test('classifyComponents separates dots, lines and digits', () => {
  const width = 200;
  const height = 60;
  const mask = new Uint8Array(width * height);
  // A full-width hairline, clear of the digit - a line drawn through a glyph
  // is one connected component with it, which is the case the component rules
  // deliberately cannot handle and morph.removeThinLines exists to cover.
  for (let x = 0; x < width; x += 1) mask[50 * width + x] = 1;
  // a noise dot
  mask[5 * width + 5] = 1;
  mask[5 * width + 6] = 1;
  // a digit-sized block
  for (let x = 100; x < 118; x += 1) {
    for (let y = 10; y < 40; y += 1) mask[y * width + x] = 1;
  }

  const { components } = findComponents(mask, width, height);
  const { digits, rejected } = classifyComponents(components, width, height);
  assert.strictEqual(digits.length, 1);
  assert.ok(rejected.some((r) => r.reason === 'noise'));
  assert.ok(rejected.some((r) => r.reason === 'line'));
});

test('segment returns the boxes untouched when the count already matches', () => {
  const { mask, width, height } = maskOf([
    '##.##.##',
    '##.##.##',
  ]);
  const { components } = findComponents(mask, width, height);
  const { boxes, strategy } = segment(components, mask, width, height, 3);
  assert.strictEqual(strategy, 'components');
  assert.deepStrictEqual(boxes.map((b) => b.x0), [0, 3, 6]);
});

test('segment splits a fused pair down the projection valley', () => {
  // Two blocks joined by a one-pixel bridge: one component, two digits.
  const { mask, width, height } = maskOf([
    '####.####',
    '#########',
    '####.####',
  ]);
  const { components } = findComponents(mask, width, height);
  assert.strictEqual(components.length, 1);

  const { boxes, strategy } = segment(components, mask, width, height, 2);
  assert.strictEqual(strategy, 'split');
  assert.strictEqual(boxes.length, 2);
  assert.ok(boxes[0].x1 < boxes[1].x0, 'the halves must not overlap');
});

test('segment merges surplus boxes down to the expected count', () => {
  const { mask, width, height } = maskOf([
    '#.#.....#',
    '#.#.....#',
  ]);
  const { components } = findComponents(mask, width, height);
  assert.strictEqual(components.length, 3);
  const { boxes, strategy } = segment(components, mask, width, height, 2);
  assert.strictEqual(strategy, 'merged');
  assert.strictEqual(boxes.length, 2);
});

test('equalSplit divides the ink extent, ignoring the empty margins', () => {
  const { mask, width, height } = maskOf([
    '..######..',
    '..######..',
  ]);
  const boxes = equalSplit(mask, width, height, 2);
  assert.strictEqual(boxes.length, 2);
  assert.strictEqual(boxes[0].x0, 2);
  assert.strictEqual(boxes[1].x1, 7);
});

test('tighten shrinks a box to the ink inside it', () => {
  const { mask, width } = maskOf([
    '..........',
    '...####...',
    '..........',
  ]);
  const box = tighten(mask, width, { x0: 0, y0: 0, x1: 9, y1: 2 });
  assert.deepStrictEqual(box, { x0: 3, y0: 1, x1: 6, y1: 1 });
});

test('vote prefers the confident majority', () => {
  const readings = [
    { name: 'a', chars: [{ ch: '4', confidence: 99 }] },
    { name: 'b', chars: [{ ch: '4', confidence: 95 }] },
    { name: 'c', chars: [{ ch: '5', confidence: 60 }] },
  ];
  const result = vote(readings, 1);
  assert.strictEqual(result.text, '4');
  assert.strictEqual(result.perChar[0].alternatives[0].char, '5');
  assert.ok(result.confidence > 60);
});

test('vote confidence tracks the weakest position, not the average', () => {
  // Five certain characters must not hide one coin-flip: the caller submits
  // the whole string, so the weakest position is what governs.
  const strong = { ch: '1', confidence: 99 };
  const readings = [
    { name: 'a', chars: [strong, strong, { ch: '8', confidence: 50 }] },
    { name: 'b', chars: [strong, strong, { ch: '3', confidence: 50 }] },
  ];
  const result = vote(readings, 3);
  assert.ok(result.confidence <= 30, `expected a low score, got ${result.confidence}`);
  assert.strictEqual(result.perChar[0].confidence, 99);
});

test('vote reports zero confidence for a position nobody could read', () => {
  const readings = [{ name: 'a', chars: [{ ch: '7', confidence: 90 }, { ch: '', confidence: 0 }] }];
  const result = vote(readings, 2);
  assert.strictEqual(result.text, '7');
  assert.strictEqual(result.confidence, 0);
});

test('vote on no readings at all is empty rather than a crash', () => {
  const result = vote([], 6);
  assert.strictEqual(result.text, '');
  assert.strictEqual(result.confidence, 0);
  assert.strictEqual(result.agreement, 0);
});
