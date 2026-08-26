# ocr-job

Express microservice that reads captcha images (base64) and returns the recognized text.

Tuned for the **eCourts High Court Services** captcha (`hcservices.ecourts.gov.in`, Securimage
in multi-colour mode): a white strip with six digits, each in a different saturated colour,
scattered noise dots, and two to four thin diagonal lines struck through the glyphs.

## Quick start

```bash
npm install
cp .env.example .env
npm start          # http://localhost:3000
```

The first OCR call downloads `eng.traineddata` (~5 MB) into the repo root; it is gitignored
and reused afterwards. Note that tesseract.js caches relative to the process working
directory, so start the service from the repo root.

## API

### `POST /ocr`

```jsonc
{
  "image": "<base64 or data URI>",
  "expectedLength": 6,        // optional, defaults to OCR_EXPECTED_LENGTH
  "whitelist": "0123456789",  // optional, defaults to OCR_WHITELIST
  "debug": false              // optional, returns the intermediate images
}
```

```jsonc
{
  "text": "334797",
  "confidence": 93,           // 0-100, see "Confidence" below
  "agreement": 0.75,          // fraction of variants that read the exact same string
  "usedVariants": 4,
  "perChar": [
    { "char": "3", "confidence": 96, "margin": 0.97,
      "alternatives": [{ "char": "8", "confidence": 12 }] }
  ],
  "ms": 160
}
```

`422 NO_TEXT_FOUND` when nothing could be read. Errors are always
`{ "error": { "code", "message" } }` — `IMAGE_REQUIRED`, `INVALID_BASE64`, `UNSUPPORTED_MIME`,
`IMAGE_TOO_LARGE`, `IMAGES_REQUIRED`, `BATCH_TOO_LARGE`, `NOT_FOUND`, `NO_TEXT_FOUND`,
`INTERNAL_ERROR`.

### `POST /ocr/batch`

`{ "images": [...], "expectedLength": 6 }` → `{ "results": [{ index, text, confidence, perChar,
agreement } | { index, error }], ms }`. At most `OCR_BATCH_LIMIT` images.

### `GET /health`

`{ "status": "ok", "workerReady": true }`

## How it reads a captcha

1. **Ink extraction** ([inkMask.js](src/lib/inkMask.js)) — the background colour is estimated
   from the border ring, then each pixel is scored by its L∞ distance from it.

   This replaced `grayscale().threshold(128)`, which was the single biggest source of error.
   Luma is a weighted average, so a saturated colour lands anywhere on the scale: bright green
   is luma 150, orange 160, olive 190. Thresholding at 128 turned all three white and **deleted
   those digits outright** — the service was losing whole characters, not misreading them.
   Distance-from-background is hue-blind, so every colour scores alike.

2. **Line removal** ([morph.js](src/lib/morph.js)) — strike lines are found by scanning every
   ink pixel at 5° intervals for a long straight run that is also thin across its own
   direction. Both conditions are needed: the stem of a `1` is a long straight run too, but it
   is 3–6px thick, so it survives. Run lengths along the four lattice directions are *not*
   enough — a line at 7° steps down a row every ~8px and slips through every such test.

3. **Component analysis** ([components.js](src/lib/components.js)) — union-find labeling, then
   noise dots and leftover line stubs are dropped and glyph fragments regrouped by column.

4. **Segmentation** ([segment.js](src/lib/segment.js)) — components become exactly
   `expectedLength` boxes, merging surplus, splitting fused pairs at the projection valley, and
   falling back to an equal-width cut.

5. **Per-glyph recognition** ([crop.js](src/lib/crop.js), [worker.js](src/lib/worker.js)) —
   each glyph is padded and read on its own.

   Two settings here were measured rather than assumed, and both went against the
   conventional advice. **PSM 8 (`SINGLE_WORD`), not PSM 10 (`SINGLE_CHAR`)**: on a labeled
   glyph set PSM 10 scored 64% against PSM 8's 95%, almost entirely because it returns nothing
   at all on perfectly legible crops. And **margin matters far more than size**: at margin 0.5
   accuracy was 95% at every glyph height tried, while 0.3 and 0.7 both fell to 88–90%.

6. **Vote** ([vote.js](src/lib/vote.js)) — several preprocessing variants each read the whole
   image, and the answer is a confidence-weighted vote per position. On the sample set this
   took per-character accuracy from 64% (one variant) to 97.6%.

## Confidence

`confidence` is the **minimum** across character positions, not the mean. The caller submits
the whole string and it is right only if every position is right, so the weakest character is
what governs. A mean would hide one coin-flip position behind five certain ones.

That makes it usable as a "refresh the captcha rather than guess" threshold. Take the actual
number from the calibration table `npm run bench` prints, which reports observed accuracy per
confidence band.

## Benchmarking

Accuracy is measured, not asserted. Sample sets live in `samples/<set>/<label>.png` — the
filename is the ground truth.

```bash
npm run bench                       # every set
npm run bench -- --set ecourts      # one set
npm run bench -- --variants 6       # sweep the ensemble size
npm run bench -- --min-accuracy 98  # non-zero exit below the floor
```

Reports whole-string and per-character accuracy, a digit confusion matrix, p50/p95 latency, and
the confidence calibration table.

### Building the corpus

`samples/ecourts/` is where real labeled captchas go, and it starts empty — seven images cannot
measure accuracy, they can only catch gross failures.

```bash
# 1. harvest (from the highcourt-scraper project, which has Playwright)
node harvest-captchas.js --count 200

# 2. label: type the digits, Enter for next, Esc to skip
npm run label                       # http://localhost:3334
```

The labelling input is pre-filled with the current OCR guess, so most images are one keypress.

`samples/legacy/` holds the original black-on-grey samples, kept as a regression check.
`samples/synthetic/` holds generated approximations of the target style — useful for shaking
out segmentation bugs, but the fonts are not the real ones, so **do not tune against it**.

## Configuration

See [.env.example](.env.example). `OCR_VARIANTS` trades latency for accuracy;
`OCR_WORKERS` should be at least 4 because one solve fans out into roughly
`variants × expectedLength` recognize calls.

## Logging

One line per request on stdout: what was asked, the code we answered with, and how long it
took. Request bodies are never logged — they are mostly a megabyte of base64.

```
GET  /health      200  workerReady=true                                 1ms
POST /ocr         200  483921  conf 97  agree 1  4/4 variants         205ms
POST /ocr/batch   200  483921, 105746  2/2 ok                         324ms
POST /ocr         422  NO_TEXT_FOUND  no characters could be read     412ms
POST /ocr         400  INVALID_BASE64  image payload is not valid base64  1ms
```

`confidence` is on every success line because it is the number the caller thresholds on, so a
run of low-confidence readings is visible without instrumenting the scraper. `HTTP_LOG=0`
silences it.

The logger sits ahead of the JSON body parser, so requests the parser itself rejects — oversized
or malformed bodies, which skip every middleware after it — still get a line.

## Tests

```bash
npm test
```

`test/pipeline.test.js` covers the geometry — ink metric, morphology, components,
segmentation, voting — over hand-built masks, with no Tesseract, so it runs in milliseconds.
`test/ocr.test.js` drives the HTTP API end to end.

## Using it from the scraper

`highcourt-scraper/lib/ocr-client.js` posts to this service and falls back to in-process
Tesseract if it is not running. Set `OCR_MIN_CONFIDENCE` there to make the scraper request a
fresh captcha instead of spending one of its three submit attempts on a doubtful reading.
