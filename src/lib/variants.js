'use strict';

const { PSM } = require('tesseract.js');

// The preprocessing variants the ensemble votes over. Diversity is the whole
// point: each one fails on a different kind of captcha, so where one drops a
// glyph another usually holds it.
//
// PSM 8 (SINGLE_WORD), not PSM 10 (SINGLE_CHAR). That is the opposite of the
// usual advice for single glyphs, and it was measured: on a labeled glyph set
// PSM 10 scored 64% against PSM 8's 95%, almost entirely because PSM 10
// returns nothing at all on perfectly legible crops. PSM 13 (RAW_LINE) ties
// PSM 8 but runs ~3x slower, so it is the tie-break reader rather than the
// default.
const ALL = [
  { name: 'rec90', threshold: 90, mode: 'reconstruct', psm: PSM.SINGLE_WORD },
  { name: 'recOtsu', threshold: 'otsu', mode: 'reconstruct', psm: PSM.SINGLE_WORD },
  { name: 'open90', threshold: 90, mode: 'open', psm: PSM.SINGLE_WORD },
  { name: 'rec60', threshold: 60, mode: 'reconstruct', psm: PSM.SINGLE_WORD },
  { name: 'rec120', threshold: 120, mode: 'reconstruct', psm: PSM.SINGLE_WORD },
  { name: 'raw90', threshold: 90, mode: 'raw', psm: PSM.SINGLE_WORD },
];

/** The first `count` variants, ordered most to least reliable. */
function select(count) {
  const n = Math.max(1, Math.min(ALL.length, count || ALL.length));
  return ALL.slice(0, n);
}

module.exports = { ALL, select };
