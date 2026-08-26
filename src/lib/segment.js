'use strict';

// Turning the surviving components into exactly `expectedLength` glyph boxes.
//
// Connected components are right most of the time, but two things go wrong
// often enough to need handling: a glyph can break into pieces (a 4 or a 5
// whose strokes do not quite touch, or a stroke bitten through by the opening
// pass), and two glyphs can fuse (adjacent digits, or a strike line that
// survived and bridges them). So: merge when there are too many, split when
// there are too few, and fall back to a blind equal-width cut if all else
// fails. A wrong-length reading is discarded by the vote anyway, so a bad
// fallback costs nothing but the Tesseract calls.

function toBox(c) {
  return { x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 };
}

function boxWidth(b) {
  return b.x1 - b.x0 + 1;
}

function merge(a, b) {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

/** Horizontal overlap of two boxes, negative when they are disjoint. */
function xOverlap(a, b) {
  return Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
}

function mergeDown(boxes, target) {
  const out = boxes.slice();
  while (out.length > target) {
    let bestIndex = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < out.length - 1; i += 1) {
      // Prefer the pair that overlaps most; among disjoint pairs, the closest.
      const score = xOverlap(out[i], out[i + 1]);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = i;
      }
    }
    out.splice(bestIndex, 2, merge(out[bestIndex], out[bestIndex + 1]));
  }
  return out;
}

/**
 * Finds the best cut column inside a box using the vertical ink projection:
 * the emptiest column in the middle 60% is where two fused glyphs meet.
 */
function bestCut(mask, width, box) {
  const w = boxWidth(box);
  const from = box.x0 + Math.floor(w * 0.2);
  const to = box.x1 - Math.floor(w * 0.2);
  if (to <= from) return box.x0 + (w >> 1);

  let bestX = from;
  let bestCount = Infinity;
  for (let x = from; x <= to; x += 1) {
    let count = 0;
    for (let y = box.y0; y <= box.y1; y += 1) {
      if (mask[y * width + x]) count += 1;
    }
    if (count < bestCount) {
      bestCount = count;
      bestX = x;
    }
  }
  return bestX;
}

/** Shrinks a box to the ink actually inside it; returns null if empty. */
function tighten(mask, width, box) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let y = box.y0; y <= box.y1; y += 1) {
    for (let x = box.x0; x <= box.x1; x += 1) {
      if (!mask[y * width + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < x0 ? null : { x0, y0, x1, y1 };
}

function splitUp(boxes, target, mask, width) {
  let out = boxes.slice();
  let guard = 0;
  while (out.length < target && guard < target * 2) {
    guard += 1;
    let widest = 0;
    for (let i = 1; i < out.length; i += 1) {
      if (boxWidth(out[i]) > boxWidth(out[widest])) widest = i;
    }
    const box = out[widest];
    if (boxWidth(box) < 4) break;

    const cut = bestCut(mask, width, box);
    const left = tighten(mask, width, { ...box, x1: cut });
    const right = tighten(mask, width, { ...box, x0: cut + 1 });
    if (!left || !right) break;

    out.splice(widest, 1, left, right);
    out = out.sort((a, b) => a.x0 - b.x0);
  }
  return out;
}

/** Blind equal-width division of the overall ink extent. */
function equalSplit(mask, width, height, count) {
  const whole = tighten(mask, width, { x0: 0, y0: 0, x1: width - 1, y1: height - 1 });
  if (!whole) return [];

  const step = boxWidth(whole) / count;
  const boxes = [];
  for (let i = 0; i < count; i += 1) {
    const x0 = Math.round(whole.x0 + i * step);
    const x1 = i === count - 1 ? whole.x1 : Math.round(whole.x0 + (i + 1) * step) - 1;
    const box = tighten(mask, width, { x0, y0: whole.y0, x1: Math.max(x0, x1), y1: whole.y1 });
    if (box) boxes.push(box);
  }
  return boxes;
}

/**
 * @returns {{ boxes: Array, strategy: string }} `boxes` has exactly
 * `expectedLength` entries, or fewer when the image has too little ink to
 * divide - callers treat a short result as a failed variant.
 */
function segment(digits, mask, width, height, expectedLength) {
  const boxes = digits.map(toBox);

  if (boxes.length === expectedLength) return { boxes, strategy: 'components' };

  if (boxes.length > expectedLength) {
    return { boxes: mergeDown(boxes, expectedLength), strategy: 'merged' };
  }

  if (boxes.length > 0) {
    const grown = splitUp(boxes, expectedLength, mask, width);
    if (grown.length === expectedLength) return { boxes: grown, strategy: 'split' };
  }

  const equal = equalSplit(mask, width, height, expectedLength);
  return { boxes: equal, strategy: 'equal' };
}

module.exports = { segment, tighten, bestCut, equalSplit, mergeDown, splitUp };
