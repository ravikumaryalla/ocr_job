'use strict';

// Connected-component labeling (two-pass union-find, 8-connectivity) over a
// binary Uint8Array mask, plus the feature rules that tell a digit apart from
// a noise dot or a strike-through line.

// Starting values, tuned for the ~200x60 eCourts captcha. Everything that can
// be expressed as a fraction of the image dimensions is, so the same numbers
// survive a change of captcha size. `bench/run.js --threshold` sweeps these.
const RULES = {
  // noise dot
  minArea: 12,
  minDotSide: 3,
  // strike line
  lineMaxFill: 0.18,
  lineMinWidthRatio: 0.45,
  lineMinHeightRatio: 0.9,
  lineMaxThickness: 2.5,
  lineMinAspect: 8,
  // digit
  minHeightRatio: 0.3,
  maxHeightRatio: 0.98,
  minWidthRatio: 0.03,
  maxWidthRatio: 0.3,
  minDigitArea: 25,
};

function makeUnionFind() {
  const parent = [0];

  function find(x) {
    let root = x;
    while (parent[root] !== root) root = parent[root];
    let walk = x;
    while (parent[walk] !== root) {
      const next = parent[walk];
      parent[walk] = root;
      walk = next;
    }
    return root;
  }

  return {
    make() {
      parent.push(parent.length);
      return parent.length - 1;
    },
    find,
    union(a, b) {
      const ra = find(a);
      const rb = find(b);
      if (ra === rb) return ra;
      const lo = ra < rb ? ra : rb;
      const hi = ra < rb ? rb : ra;
      parent[hi] = lo;
      return lo;
    },
  };
}

/**
 * Labels the mask and returns the components plus a per-pixel label map.
 * `labels[i]` is 0 for background, otherwise 1 + index into `components`.
 */
function findComponents(mask, width, height) {
  const provisional = new Int32Array(width * height);
  const uf = makeUnionFind();

  // Pass 1: assign provisional labels, unioning with already-visited
  // neighbours (the three pixels above and the one to the left).
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (mask[i] === 0) continue;

      let best = 0;
      for (let dy = -1; dy <= 0; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dy === 0 && dx >= 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width) continue;
          const n = provisional[ny * width + nx];
          if (n === 0) continue;
          best = best === 0 ? n : uf.union(best, n);
        }
      }

      provisional[i] = best === 0 ? uf.make() : best;
    }
  }

  // Pass 2: resolve to roots, compact into a dense component list.
  const rootToIndex = new Map();
  const components = [];
  const labels = new Int32Array(width * height);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (provisional[i] === 0) continue;

      const root = uf.find(provisional[i]);
      let index = rootToIndex.get(root);
      if (index === undefined) {
        index = components.length;
        rootToIndex.set(root, index);
        components.push({ area: 0, x0: x, y0: y, x1: x, y1: y, sumX: 0, sumY: 0 });
      }

      const c = components[index];
      c.area += 1;
      c.sumX += x;
      c.sumY += y;
      if (x < c.x0) c.x0 = x;
      if (x > c.x1) c.x1 = x;
      if (y < c.y0) c.y0 = y;
      if (y > c.y1) c.y1 = y;

      labels[i] = index + 1;
    }
  }

  for (let i = 0; i < components.length; i += 1) {
    const c = components[i];
    c.index = i;
    c.w = c.x1 - c.x0 + 1;
    c.h = c.y1 - c.y0 + 1;
    c.fill = c.area / (c.w * c.h);
    c.thickness = c.area / Math.max(c.w, c.h);
    c.aspect = Math.max(c.w, c.h) / Math.max(1, Math.min(c.w, c.h));
    c.cx = c.sumX / c.area;
    c.cy = c.sumY / c.area;
    delete c.sumX;
    delete c.sumY;
  }

  return { components, labels };
}

function isNoise(c, rules) {
  return c.area < rules.minArea || (c.w <= rules.minDotSide && c.h <= rules.minDotSide);
}

// A strike line is long and hollow: it spans much of the frame but fills very
// little of its own bounding box, and it is only a pixel or two thick.
function isLine(c, width, height, rules) {
  const spans =
    c.w > rules.lineMinWidthRatio * width || c.h > rules.lineMinHeightRatio * height;
  if (c.fill < rules.lineMaxFill && spans) return true;
  return c.thickness <= rules.lineMaxThickness && c.aspect > rules.lineMinAspect;
}

function isDigitShaped(c, width, height, rules) {
  return (
    c.h >= rules.minHeightRatio * height &&
    c.h <= rules.maxHeightRatio * height &&
    c.w >= rules.minWidthRatio * width &&
    c.w <= rules.maxWidthRatio * width &&
    c.area >= rules.minDigitArea
  );
}

/**
 * Splits components into the ones worth reading and the ones to throw away.
 * Order matters: noise and lines are rejected before the digit test, so a
 * dot that happens to sit inside the digit size band is still dropped.
 */
function classifyComponents(components, width, height, overrides = {}) {
  const rules = { ...RULES, ...overrides };
  const digits = [];
  const rejected = [];

  for (const c of components) {
    if (isNoise(c, rules)) {
      rejected.push({ ...c, reason: 'noise' });
    } else if (isLine(c, width, height, rules)) {
      rejected.push({ ...c, reason: 'line' });
    } else if (isDigitShaped(c, width, height, rules)) {
      digits.push(c);
    } else {
      rejected.push({ ...c, reason: 'shape' });
    }
  }

  digits.sort((a, b) => a.cx - b.cx);
  return { digits, rejected, rules };
}

/** Rebuilds a mask containing only the listed components. */
function maskFromComponents(labels, keep, width, height) {
  const wanted = new Set(keep.map((c) => c.index + 1));
  const out = new Uint8Array(width * height);
  for (let i = 0; i < labels.length; i += 1) {
    if (labels[i] !== 0 && wanted.has(labels[i])) out[i] = 1;
  }
  return out;
}

/**
 * How many pixels of each component survive in `seed`. Used for opening by
 * reconstruction: a component with no seed pixels has no stroke thick enough
 * to be a glyph, so it is a noise dot or a strike line and can go. A component
 * that does have a thick core is kept *whole*, straight from the original
 * mask, which is the point - a plain opening would eat the thin parts of a
 * lightly-stroked digit and break it into unrecognisable fragments.
 */
function seedAreas(labels, components, seed) {
  const areas = new Int32Array(components.length);
  for (let i = 0; i < labels.length; i += 1) {
    if (labels[i] !== 0 && seed[i]) areas[labels[i] - 1] += 1;
  }
  return areas;
}

/**
 * Merges components that stack vertically into one glyph - the three bands of
 * a broken 3, the bar and stem of a fragmented 4. Two components join when
 * their x-ranges overlap by at least `minOverlapRatio` of the narrower one.
 * Adjacent digits overlap far less than that, so they stay apart.
 */
function groupByColumn(components, minOverlapRatio = 0.5) {
  const n = components.length;
  if (n === 0) return [];

  const parent = new Int32Array(n).map((_, i) => i);
  const find = (x) => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    while (parent[x] !== r) {
      const next = parent[x];
      parent[x] = r;
      x = next;
    }
    return r;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };

  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const a = components[i];
      const b = components[j];
      const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1;
      if (overlap >= minOverlapRatio * Math.min(a.w, b.w)) union(i, j);
    }
  }

  const groups = new Map();
  for (let i = 0; i < n; i += 1) {
    const root = find(i);
    const c = components[i];
    const g = groups.get(root);
    if (!g) {
      groups.set(root, { x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, area: c.area, parts: [c] });
    } else {
      g.x0 = Math.min(g.x0, c.x0);
      g.y0 = Math.min(g.y0, c.y0);
      g.x1 = Math.max(g.x1, c.x1);
      g.y1 = Math.max(g.y1, c.y1);
      g.area += c.area;
      g.parts.push(c);
    }
  }

  const out = [...groups.values()];
  for (const g of out) {
    g.w = g.x1 - g.x0 + 1;
    g.h = g.y1 - g.y0 + 1;
    g.cx = (g.x0 + g.x1) / 2;
  }
  out.sort((a, b) => a.cx - b.cx);
  return out;
}

module.exports = {
  findComponents,
  classifyComponents,
  maskFromComponents,
  seedAreas,
  groupByColumn,
  RULES,
};
