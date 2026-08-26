# ocr-job

Small Express service that takes a captcha image as base64 and returns the text it reads,
using [tesseract.js](https://github.com/naptha/tesseract.js) with a [sharp](https://sharp.pixelplumbing.com/)
preprocessing pass. Tuned for **digit-only** captchas out of the box.

## Setup

```bash
npm install
cp .env.example .env   # optional, all values have defaults
npm run dev            # or: npm start
```

The first OCR call downloads `eng.traineddata` (~15 MB) into the repo root; it is gitignored and reused
afterwards. Tesseract workers are warmed at boot, so the first request after startup is already fast.

## API

### `GET /health`

```json
{ "status": "ok", "workerReady": true }
```

### `POST /ocr`

```json
{
  "image": "data:image/png;base64,iVBORw0KGgo...",
  "whitelist": "0123456789"
}
```

- `image` (required) — a data URI or a bare base64 string. png, jpeg, gif, bmp and webp are accepted.
- `whitelist` (optional) — characters Tesseract is allowed to emit. Defaults to `OCR_WHITELIST`
  (`0123456789`). Pass `"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"` for an alphanumeric captcha.

Response:

```json
{ "text": "483921", "confidence": 91.4, "ms": 380 }
```

`text` has whitespace stripped and anything outside the whitelist removed.

### `POST /ocr/batch`

```json
{ "images": ["<base64>", "<base64>"], "whitelist": "0123456789" }
```

Up to `OCR_BATCH_LIMIT` (default 10) images per request. Each entry in `results` carries either
`{ index, text, confidence }` or `{ index, error }`, so one bad image does not fail the batch.

### Errors

| Status | Codes |
| --- | --- |
| 400 | `IMAGE_REQUIRED`, `INVALID_BASE64`, `UNSUPPORTED_MIME`, `IMAGE_TOO_LARGE`, `IMAGES_REQUIRED`, `BATCH_TOO_LARGE` |
| 404 | `NOT_FOUND` |
| 422 | `NO_TEXT_FOUND` — the image decoded fine but no whitelisted characters came back |
| 500 | `INTERNAL_ERROR` |

Shape: `{ "error": { "code": "...", "message": "..." } }`

## Calling it

PowerShell:

```powershell
$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes("samples/captcha1.png"))
Invoke-RestMethod -Method Post http://localhost:3000/ocr -ContentType application/json `
  -Body (@{ image = "data:image/png;base64,$b64" } | ConvertTo-Json)
```

Node:

```js
const res = await fetch('http://localhost:3000/ocr', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ image: buffer.toString('base64') }),
});
const { text } = await res.json();
```

## Configuration

| Env | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `MAX_IMAGE_MB` | `5` | Max decoded image size |
| `OCR_WHITELIST` | `0123456789` | Default allowed characters |
| `OCR_WORKERS` | `2` | Tesseract workers kept warm |
| `OCR_BATCH_LIMIT` | `10` | Max images per `/ocr/batch` call |

## Accuracy

If a particular captcha style reads badly, tune the sharp pipeline in `src/lib/preprocess.js`
(`scale`, `median`, `threshold`) against images in `samples/` before changing anything else — upscaling
before thresholding is what moves the needle most.

## Tests

```bash
npm test
```

Runs the endpoints against the sample captchas in `samples/` (`483921`, `105746`) plus the validation paths.
