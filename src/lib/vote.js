'use strict';

// Confidence-weighted vote across the variant readings.
//
// Each variant contributes one character per position, weighted by how sure
// Tesseract was. A position's own confidence is the winner's share of the vote
// multiplied by the mean confidence of the readers who agreed - so a character
// six readers picked at 99 scores far above one that squeaked past 3-2.
//
// The string confidence is the MINIMUM across positions, not the mean. The
// caller submits the whole string and it is right only if every position is
// right, so the weakest character is what actually governs. That is what makes
// the number usable as a "refresh the captcha instead of guessing" threshold;
// a mean would happily hide one coin-flip position behind five certain ones.

function tally(readings, position) {
  const votes = new Map();
  let total = 0;

  for (const reading of readings) {
    const cell = reading.chars[position];
    if (!cell || !cell.ch) continue;

    const weight = Math.max(0, cell.confidence) / 100;
    if (weight <= 0) continue;

    const entry = votes.get(cell.ch) || { weight: 0, confSum: 0, n: 0 };
    entry.weight += weight;
    entry.confSum += cell.confidence;
    entry.n += 1;
    votes.set(cell.ch, entry);
    total += weight;
  }

  return { votes, total };
}

/**
 * @param {Array<{name: string, chars: Array<{ch: string, confidence: number}>}>} readings
 * @returns {{text: string, confidence: number, perChar: Array, agreement: number}}
 */
function vote(readings, expectedLength) {
  const perChar = [];

  for (let i = 0; i < expectedLength; i += 1) {
    const { votes, total } = tally(readings, i);

    if (total === 0) {
      perChar.push({ char: '', confidence: 0, margin: 0, alternatives: [] });
      continue;
    }

    const ranked = [...votes.entries()].sort((a, b) => b[1].weight - a[1].weight);
    const [ch, best] = ranked[0];
    const margin = best.weight / total;
    const meanConf = best.confSum / best.n;

    perChar.push({
      char: ch,
      confidence: Math.round(margin * meanConf),
      margin: Number(margin.toFixed(3)),
      alternatives: ranked.slice(1, 3).map(([alt, entry]) => ({
        char: alt,
        confidence: Math.round((entry.weight / total) * (entry.confSum / entry.n)),
      })),
    });
  }

  const text = perChar.map((c) => c.char).join('');
  const confidence = perChar.length
    ? Math.min(...perChar.map((c) => c.confidence))
    : 0;
  const matching = readings.filter((r) => r.chars.map((c) => c.ch).join('') === text).length;

  return {
    text,
    confidence,
    perChar,
    agreement: readings.length ? Number((matching / readings.length).toFixed(3)) : 0,
  };
}

module.exports = { vote };
