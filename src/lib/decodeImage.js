'use strict';

const config = require('./config');

const DATA_URI = /^data:image\/(png|jpe?g|gif|bmp|webp);base64,/i;
const BASE64_ONLY = /^[A-Za-z0-9+/]+={0,2}$/;

// Magic bytes for the formats sharp can read for us.
const SIGNATURES = [
  { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { mime: 'image/gif', bytes: [0x47, 0x49, 0x46, 0x38] },
  { mime: 'image/bmp', bytes: [0x42, 0x4d] },
];

function startsWith(buffer, bytes) {
  if (buffer.length < bytes.length) return false;
  return bytes.every((b, i) => buffer[i] === b);
}

function sniffMime(buffer) {
  const hit = SIGNATURES.find((sig) => startsWith(buffer, sig.bytes));
  if (hit) return hit.mime;
  // WEBP: "RIFF"...."WEBP"
  if (buffer.length > 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

class BadImageError extends Error {
  constructor(code, message) {
    super(message);
    this.status = 400;
    this.code = code;
  }
}

/**
 * Accepts either a full data URI or a bare base64 string and returns the raw
 * image bytes. Throws BadImageError (status 400) on anything unusable.
 */
function decodeImage(input) {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new BadImageError('IMAGE_REQUIRED', '"image" must be a non-empty base64 string or data URI');
  }

  const trimmed = input.trim();
  const payload = trimmed.replace(DATA_URI, '').replace(/\s/g, '');

  if (trimmed.startsWith('data:') && !DATA_URI.test(trimmed)) {
    throw new BadImageError('UNSUPPORTED_MIME', 'data URI must be an image of type png, jpeg, gif, bmp or webp');
  }
  if (!BASE64_ONLY.test(payload)) {
    throw new BadImageError('INVALID_BASE64', 'image payload is not valid base64');
  }

  // Cheap size check before allocating the buffer: 4 base64 chars -> 3 bytes.
  const approxBytes = Math.floor((payload.length * 3) / 4);
  if (approxBytes > config.maxImageBytes) {
    throw new BadImageError('IMAGE_TOO_LARGE', `image exceeds the ${config.maxImageBytes} byte limit`);
  }

  const buffer = Buffer.from(payload, 'base64');
  if (buffer.length === 0) {
    throw new BadImageError('INVALID_BASE64', 'image payload decoded to zero bytes');
  }
  if (buffer.length > config.maxImageBytes) {
    throw new BadImageError('IMAGE_TOO_LARGE', `image exceeds the ${config.maxImageBytes} byte limit`);
  }

  const mime = sniffMime(buffer);
  if (!mime) {
    throw new BadImageError('UNSUPPORTED_MIME', 'decoded bytes are not a png, jpeg, gif, bmp or webp image');
  }

  return { buffer, mime };
}

module.exports = { decodeImage, BadImageError };
