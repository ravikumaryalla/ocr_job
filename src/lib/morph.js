'use strict';

// Binary morphology over a flat Uint8Array mask, 1 = ink, 0 = background.
// The structuring element is a 3x3 square (8-connectivity) applied `radius`
// times, which is all the captcha pipeline needs: one opening pass wipes the
// 1-2px strike lines and noise dots while 3px+ digit strokes survive.
//
// Pixels outside the frame count as background, so ink touching the border
// erodes away. Captcha glyphs never reach the frame, so that is the behaviour
// we want.

function copy(mask) {
  return Uint8Array.from(mask);
}

function erode(mask, width, height, radius = 1) {
  if (radius <= 0) return copy(mask);

  let src = mask;
  for (let pass = 0; pass < radius; pass += 1) {
    const out = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = y * width + x;
        if (src[i] === 0) continue;

        let keep = 1;
        for (let dy = -1; dy <= 1 && keep === 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height || src[ny * width + nx] === 0) {
              keep = 0;
              break;
            }
          }
        }
        out[i] = keep;
      }
    }
    src = out;
  }
  return src;
}

function dilate(mask, width, height, radius = 1) {
  if (radius <= 0) return copy(mask);

  let src = mask;
  for (let pass = 0; pass < radius; pass += 1) {
    const out = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (src[y * width + x] === 0) continue;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < width && ny < height) out[ny * width + nx] = 1;
          }
        }
      }
    }
    src = out;
  }
  return src;
}

// Erode then dilate: removes structures thinner than the element without
// permanently shrinking what survives.
function open(mask, width, height, radius = 1) {
  if (radius <= 0) return copy(mask);
  return dilate(erode(mask, width, height, radius), width, height, radius);
}

// Strike-line removal.
//
// Run lengths along the four lattice directions are not enough: a line at 7
// degrees steps down a row every ~8px, so its horizontal run is 8 and its
// diagonal run is 2, and it slips through every test. These captchas draw
// lines at arbitrary angles, so the scan has to be arbitrary-angle too.
//
// For each angle we ask two questions of every ink pixel:
//   straight  is there an unbroken ink run of at least the scan length through
//             it in this direction? (a couple of misses are tolerated, and a
//             sample may land one pixel to either side across the line - a 1px
//             line at 7 degrees drifts off a fixed lattice path otherwise)
//   thin      measuring across that direction, is the ink at most
//             LINE_MAX_THICKNESS pixels deep?
//
// Both must hold. The thinness test is what protects the digits: the stem of
// a 1 is a long straight run and passes the first test, but it is 3-6px thick
// and fails the second. Note it measures the full perpendicular extent rather
// than probing a single offset - a single probe cannot tell a 2px line from a
// 4px stroke, since both are background 3px out from their centre.
//
// Where a line crosses a stroke the ink is locally thick, so those pixels are
// kept and the glyph is left unbroken.

// The scan must be LONGER than any straight run a glyph can contain, or it
// eats digits: the stem of a tall 1 is a straight run, and so is the diagonal
// of a 4. Both are bounded by the glyph, which is bounded by the image height,
// so scale the length to the image - at 0.75 of the height the bar sits well
// above a glyph's longest possible run (its bbox diagonal) while every strike
// line, which spans the full width, clears it easily.
//
// This was measured: a fixed 21px scan clipped the diagonals off 4s, which the
// benchmark surfaced as 4->3 and 4->1 confusions.
const LINE_ANGLE_STEP = 5;
const LINE_LENGTH_RATIO = 0.75;
const LINE_MIN_LENGTH = 21;
const LINE_MAX_THICKNESS = 2;
const LINE_MAX_MISSES = 2;

function scanLengthFor(height) {
  return Math.max(LINE_MIN_LENGTH, Math.round(height * LINE_LENGTH_RATIO));
}

function buildScanners(angleStep = LINE_ANGLE_STEP, length = LINE_MIN_LENGTH) {
  const half = Math.floor(length / 2);
  const scanners = [];

  for (let deg = 0; deg < 180; deg += angleStep) {
    const rad = (deg * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);

    const along = [];
    const seen = new Set();
    for (let k = -half; k <= half; k += 1) {
      const dx = Math.round(k * ux);
      const dy = Math.round(k * uy);
      const key = `${dx},${dy}`;
      if (seen.has(key)) continue;
      seen.add(key);
      along.push([dx, dy]);
    }

    // Rasterising a line at an arbitrary angle does not land on the same
    // lattice points our fixed offsets visit, so a sample is allowed to hit
    // one pixel to either side across the line. Without this slack a 1px line
    // at 7 degrees drifts off the scan path and survives.
    const nudge =
      Math.abs(uy) < Math.abs(ux) ? [0, 1] : [1, 0];

    scanners.push({ along, vx: -uy, vy: ux, nudge });
  }

  return scanners;
}

// Scanners depend only on the scan length, and every image in a run is the
// same size, so building them once per length is worth the map.
const scannerCache = new Map();

function scannersFor(height) {
  const length = scanLengthFor(height);
  let scanners = scannerCache.get(length);
  if (!scanners) {
    scanners = buildScanners(LINE_ANGLE_STEP, length);
    scannerCache.set(length, scanners);
  }
  return scanners;
}

function removeThinLines(mask, width, height, opts = {}) {
  const scanners = opts.scanners || scannersFor(height);
  const maxThickness =
    opts.maxThickness === undefined ? LINE_MAX_THICKNESS : opts.maxThickness;
  const maxMisses = opts.maxMisses === undefined ? LINE_MAX_MISSES : opts.maxMisses;
  const probeLimit = maxThickness + 2;

  const out = Uint8Array.from(mask);

  const inkAt = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return 0;
    return mask[y * width + x];
  };

  // How deep the ink runs across (vx, vy) through this pixel, counting both
  // ways and giving up once it is thicker than we care about.
  const thickness = (x, y, vx, vy) => {
    let depth = 1;
    for (let sign = -1; sign <= 1; sign += 2) {
      for (let d = 1; d <= probeLimit; d += 1) {
        if (inkAt(x + Math.round(vx * d * sign), y + Math.round(vy * d * sign)) === 0) break;
        depth += 1;
        if (depth > maxThickness) return depth;
      }
    }
    return depth;
  };

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (mask[i] === 0) continue;

      for (let s = 0; s < scanners.length; s += 1) {
        const scanner = scanners[s];
        if (thickness(x, y, scanner.vx, scanner.vy) > maxThickness) continue;

        const along = scanner.along;
        const [nx, ny] = scanner.nudge;
        let misses = 0;
        for (let k = 0; k < along.length; k += 1) {
          const ax = x + along[k][0];
          const ay = y + along[k][1];
          const hit =
            inkAt(ax, ay) !== 0 ||
            inkAt(ax + nx, ay + ny) !== 0 ||
            inkAt(ax - nx, ay - ny) !== 0;
          if (!hit) {
            misses += 1;
            if (misses > maxMisses) break;
          }
        }

        if (misses <= maxMisses) {
          out[i] = 0;
          break;
        }
      }
    }
  }

  return out;
}

module.exports = {
  erode,
  dilate,
  open,
  removeThinLines,
  buildScanners,
  scanLengthFor,
  LINE_MAX_THICKNESS,
};
