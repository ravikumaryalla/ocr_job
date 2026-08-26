'use strict';

process.env.NODE_ENV = process.env.NODE_ENV || 'bench';

const fs = require('node:fs');
const path = require('node:path');

const { solve } = require('../src/lib/solve');
const worker = require('../src/lib/worker');
const config = require('../src/lib/config');

// Accuracy report over the labeled sample sets. The filename is the ground
// truth: samples/<set>/<label>.png.
//
// Usage:
//   npm run bench                       every set
//   npm run bench -- --set ecourts      one set
//   npm run bench -- --variants 6       sweep the ensemble size
//   npm run bench -- --min-accuracy 98  non-zero exit below the floor
//   npm run bench -- --json             machine-readable

const SAMPLES = path.join(__dirname, '..', 'samples');
// The filename is the ground truth. `__N` is the labeller's suffix for a
// repeated answer (two captchas really can read 334797) and is not part of it.
const LABEL = /^([0-9A-Za-z]+?)(?:__\d+)?\.(png|jpe?g|gif|bmp)$/i;

function parseArgs(argv) {
  const args = { set: null, variants: config.variants, json: false, minAccuracy: 0, limit: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    const parts = argv[i].split('=');
    const flag = parts[0];
    const value = () => (parts.length > 1 ? parts[1] : argv[(i += 1)]);
    if (flag === '--set') args.set = value();
    else if (flag === '--variants') args.variants = Number(value());
    else if (flag === '--min-accuracy') args.minAccuracy = Number(value());
    else if (flag === '--limit') args.limit = Number(value());
    else if (flag === '--json') args.json = true;
  }
  return args;
}

function loadSets(only) {
  return fs
    .readdirSync(SAMPLES, { withFileTypes: true })
    .filter((d) => d.isDirectory() && (!only || d.name === only))
    .map((d) => {
      const dir = path.join(SAMPLES, d.name);
      const items = fs
        .readdirSync(dir)
        .map((file) => ({ file, match: LABEL.exec(file) }))
        .filter((entry) => entry.match)
        .map((entry) => ({ file: path.join(dir, entry.file), label: entry.match[1] }));
      return { name: d.name, items };
    })
    .filter((set) => set.items.length > 0);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

const BUCKETS = [
  [90, 101, '90-100'],
  [75, 90, '75-89'],
  [50, 75, '50-74'],
  [0, 50, '0-49'],
];

async function runSet(set, args) {
  const rows = [];
  const items = args.limit ? set.items.slice(0, args.limit) : set.items;

  for (const item of items) {
    const buffer = fs.readFileSync(item.file);
    const startedAt = Date.now();
    let result;
    try {
      result = await solve(buffer, {
        expectedLength: item.label.length,
        variantCount: args.variants,
      });
    } catch (err) {
      result = { text: '', confidence: 0, agreement: 0, usedVariants: 0, error: err.message };
    }
    rows.push({
      label: item.label,
      predicted: result.text,
      correct: result.text === item.label,
      confidence: result.confidence,
      agreement: result.agreement,
      usedVariants: result.usedVariants,
      ms: Date.now() - startedAt,
      error: result.error,
    });
  }

  const exact = rows.filter((r) => r.correct).length;
  let charTotal = 0;
  let charOk = 0;
  const confusion = new Map();

  for (const row of rows) {
    for (let i = 0; i < row.label.length; i += 1) {
      charTotal += 1;
      const actual = row.label[i];
      const got = row.predicted[i] || '-';
      if (actual === got) {
        charOk += 1;
      } else {
        const key = actual + ' -> ' + got;
        confusion.set(key, (confusion.get(key) || 0) + 1);
      }
    }
  }

  const times = rows.map((r) => r.ms).sort((a, b) => a - b);
  const calibration = BUCKETS.map((bucket) => {
    const inBucket = rows.filter((r) => r.confidence >= bucket[0] && r.confidence < bucket[1]);
    const hit = inBucket.filter((r) => r.correct).length;
    return {
      label: bucket[2],
      n: inBucket.length,
      accuracy: inBucket.length ? (100 * hit) / inBucket.length : null,
    };
  });

  return {
    name: set.name,
    rows,
    exact,
    total: rows.length,
    stringAccuracy: rows.length ? (100 * exact) / rows.length : 0,
    charAccuracy: charTotal ? (100 * charOk) / charTotal : 0,
    meanConfidence: rows.length ? rows.reduce((a, r) => a + r.confidence, 0) / rows.length : 0,
    p50: percentile(times, 50),
    p95: percentile(times, 95),
    confusion: [...confusion.entries()].sort((a, b) => b[1] - a[1]),
    calibration,
  };
}

function report(summary) {
  console.log('\n=== ' + summary.name + '  (' + summary.total + ' images) ===');

  const show = summary.rows.length <= 40 ? summary.rows : summary.rows.filter((r) => !r.correct);
  if (show.length !== summary.rows.length) {
    console.log('  (listing misses only)');
  }

  for (const row of show) {
    console.log(
      '  ' +
        row.label +
        '  ->  ' +
        (row.predicted || '(none)').padEnd(8) +
        (row.correct ? ' ok  ' : ' MISS') +
        '  conf ' +
        String(row.confidence).padStart(3) +
        '  agree ' +
        row.agreement.toFixed(2) +
        '  v' +
        row.usedVariants +
        '  ' +
        String(row.ms).padStart(5) +
        'ms' +
        (row.error ? '  ERROR ' + row.error : '')
    );
  }

  console.log(
    '\n  whole-string   ' +
      summary.exact +
      '/' +
      summary.total +
      '  ' +
      summary.stringAccuracy.toFixed(1) +
      '%\n' +
      '  per-character  ' +
      summary.charAccuracy.toFixed(1) +
      '%\n' +
      '  mean conf ' +
      summary.meanConfidence.toFixed(1) +
      '   p50 ' +
      summary.p50 +
      'ms   p95 ' +
      summary.p95 +
      'ms'
  );

  if (summary.confusion.length) {
    console.log('\n  confusion (actual -> predicted):');
    for (const entry of summary.confusion.slice(0, 12)) {
      console.log('    ' + entry[0] + '   x' + entry[1]);
    }
  }

  console.log('\n  calibration (does confidence predict correctness?):');
  for (const bucket of summary.calibration) {
    if (!bucket.n) continue;
    console.log(
      '    conf ' +
        bucket.label.padEnd(7) +
        ' n=' +
        String(bucket.n).padStart(4) +
        '  accuracy ' +
        bucket.accuracy.toFixed(1) +
        '%'
    );
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sets = loadSets(args.set);

  if (sets.length === 0) {
    console.error(
      'no labeled samples found in ' +
        SAMPLES +
        (args.set ? ' for set "' + args.set + '"' : '') +
        '.\nExpected files named <label>.png inside samples/<set>/.'
    );
    process.exit(2);
  }

  console.log('ocr-job bench   variants=' + args.variants + '  workers=' + config.workers);
  await worker.init();

  const summaries = [];
  for (const set of sets) {
    summaries.push(await runSet(set, args));
  }

  await worker.terminate();

  if (args.json) {
    console.log(JSON.stringify(summaries, null, 2));
  } else {
    summaries.forEach(report);
    console.log('\n--- overall ---');
    for (const s of summaries) {
      console.log(
        '  ' +
          s.name.padEnd(18) +
          s.stringAccuracy.toFixed(1).padStart(5) +
          '% strings   ' +
          s.charAccuracy.toFixed(1).padStart(5) +
          '% chars   p95 ' +
          s.p95 +
          'ms'
      );
    }
  }

  if (args.minAccuracy > 0) {
    const worst = Math.min(...summaries.map((s) => s.stringAccuracy));
    if (worst < args.minAccuracy) {
      console.error(
        '\nFAIL: ' + worst.toFixed(1) + '% is below the ' + args.minAccuracy + '% floor'
      );
      process.exit(1);
    }
  }
}

main().catch(async (err) => {
  console.error(err);
  await worker.terminate().catch(() => undefined);
  process.exit(1);
});
