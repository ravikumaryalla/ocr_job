'use strict';

const { thresholdInk } = require('./inkMask');
const morph = require('./morph');
const {
  findComponents,
  classifyComponents,
  maskFromComponents,
  seedAreas,
  groupByColumn,
  RULES,
} = require('./components');
const { segment } = require('./segment');

// One preprocessing variant, end to end: ink field -> binary mask -> cleaned
// mask -> `expectedLength` glyph boxes.
//
// Three cleaning modes, because no single one wins on every captcha:
//
//   reconstruct  Strip strike lines by run length (morph.removeThinLines),
//                then keep only components that still have pixels after an
//                erosion, which drops the noise dots. Digits are kept WHOLE
//                from the raw mask, so thin strokes are never eaten. Default.
//   open         A plain erode+dilate. Blunter - it fragments lightly-stroked
//                glyphs - but it cuts through anything the line remover misses
//                and groupByColumn reassembles most of the damage.
//   raw          No morphology, just the component rules. Best when the ink is
//                already clean and the strokes are hairline-thin.

// Deliberately looser than components.RULES: these apply to whole grouped
// glyphs, and a fused digit pair should survive to be split rather than be
// thrown away for being too wide.
const GROUP_RULES = {
  minHeightRatio: 0.25,
  maxHeightRatio: 1.0,
  minArea: 25,
  maxWidthRatio: 0.45,
  // A group whose area is a small fraction of the median is debris, not a
  // digit. Relative rather than absolute so it holds at any captcha size.
  outlierAreaRatio: 0.35,
};

// Line removal leaves stubs where a line grazed or crossed a glyph: short
// hairline fragments, 1-3px thick. They matter more than their size suggests,
// because groupByColumn will happily glue one onto a digit and stretch its
// box, which shrinks the glyph when the crop is normalised - or, worse, two
// stubs in the same column form a phantom seventh "digit" and knock the whole
// segmentation out of alignment.
//
// Height alone separates them from real glyph parts (digits 24-30px, stubs
// 3-6px), but `open` mode legitimately produces short fragments of eroded
// strokes, and those are 3.5-5.6 thick against a stub's 2.1-3.0. Requiring
// both short AND thin drops the debris while keeping genuine fragments.
const HAIRLINE_MAX_HEIGHT_RATIO = 0.25;
const HAIRLINE_MAX_THICKNESS = 3.2;

function isHairlineFragment(c, height) {
  return c.h < HAIRLINE_MAX_HEIGHT_RATIO * height && c.thickness < HAIRLINE_MAX_THICKNESS;
}

/**
 * When there are more groups than digits, drop the runts before resorting to
 * merging neighbours. Merging is the wrong move if the surplus is debris - it
 * fuses two real digits into one box and every position after it shifts.
 */
function pruneOutliers(groups, expectedLength) {
  if (groups.length <= expectedLength) return groups;

  const areas = groups.map((g) => g.area).sort((a, b) => a - b);
  const median = areas[areas.length >> 1];
  const floor = median * GROUP_RULES.outlierAreaRatio;

  const strong = groups.filter((g) => g.area >= floor);
  return strong.length >= expectedLength ? strong : groups;
}

function resolveThreshold(field, variant) {
  return variant.threshold === 'otsu' ? field.otsu : variant.threshold;
}

function candidatesFor(variant, raw, width, height) {
  if (variant.mode === 'reconstruct') {
    const delined = morph.removeThinLines(raw, width, height, variant.line);
    const seed = morph.erode(delined, width, height, variant.erode || 1);
    const { components, labels } = findComponents(delined, width, height);
    const areas = seedAreas(labels, components, seed);

    const keep = [];
    const rejected = [];
    for (const c of components) {
      // No line test here on purpose: the run-length pass has already taken
      // the lines out, and a glyph that still carries a line stub would look
      // exactly like a line to the fill-ratio rule, which would delete it.
      if (areas[c.index] > 0 && c.area >= RULES.minArea) keep.push(c);
      else rejected.push({ ...c, reason: areas[c.index] > 0 ? 'noise' : 'thin' });
    }
    return { keep, rejected, labels, mask: delined };
  }

  const mask =
    variant.mode === 'open' ? morph.open(raw, width, height, variant.erode || 1) : raw;
  const { components, labels } = findComponents(mask, width, height);
  const cls = classifyComponents(components, width, height);

  // Take the shape rejects back as candidates: at this stage they are usually
  // fragments of a broken glyph, and groupByColumn is about to reassemble
  // them. Noise and line rejects stay rejected.
  const keep = cls.digits.concat(
    cls.rejected.filter((r) => r.reason === 'shape').map((r) => components[r.index])
  );
  return {
    keep,
    rejected: cls.rejected.filter((r) => r.reason !== 'shape'),
    labels,
    mask,
  };
}

function isGlyphSized(g, width, height) {
  return (
    g.h >= GROUP_RULES.minHeightRatio * height &&
    g.h <= GROUP_RULES.maxHeightRatio * height &&
    g.area >= GROUP_RULES.minArea &&
    g.w <= GROUP_RULES.maxWidthRatio * width
  );
}

/**
 * @param {{ink: Uint8Array, width: number, height: number, otsu: number}} field
 * @param {{name: string, threshold: number|'otsu', mode: string, erode?: number}} variant
 * @returns {{mask: Uint8Array, boxes: Array, strategy: string, glyphs: Array,
 *            rejected: Array, threshold: number}}
 */
function extractGlyphs(field, variant, expectedLength) {
  const { width, height } = field;
  const threshold = resolveThreshold(field, variant);
  const raw = thresholdInk(field.ink, threshold);

  const { keep, rejected, labels } = candidatesFor(variant, raw, width, height);

  const solid = keep.filter((c) => !isHairlineFragment(c, height));
  const groups = groupByColumn(
    solid,
    variant.groupOverlap === undefined ? 0.5 : variant.groupOverlap
  );
  const glyphs = pruneOutliers(
    groups.filter((g) => isGlyphSized(g, width, height)),
    expectedLength
  );

  const parts = glyphs.reduce((acc, g) => acc.concat(g.parts), []);
  const cleaned = maskFromComponents(labels, parts, width, height);

  const { boxes, strategy } = segment(glyphs, cleaned, width, height, expectedLength);

  return {
    mask: cleaned,
    boxes,
    strategy,
    glyphs,
    rejected,
    threshold,
    width,
    height,
  };
}

module.exports = { extractGlyphs, pruneOutliers, isHairlineFragment, GROUP_RULES };
