'use strict';
// Written from docs/cleanroom/stores.md (clean-room, 24 Dec 2026).
//
// Prepares a picture for memory with the nativeImage object the caller hands in: turned upright,
// no side longer than 1600 px, stored as JPEG at quality 85; also small JPEG data URLs for the
// album. nativeImage ignores the EXIF turn mark, so this file reads the mark and rotates the
// pixels itself. Re-encoding throws away every EXIF field (place, camera, time).

const MiB = 1024 * 1024;
const MAX_INPUT_BYTES = 40 * MiB;
const MEMORY_MAX_SIDE = 1600;
const THUMB_SIDE = 360;
const MEMORY_QUALITY = 85;
const PREVIEW_QUALITY = 78;
const BYTES_PER_PIXEL = 4;

function isJpeg(input) {
  if (!Buffer.isBuffer(input) || input.length <= 3) return false;
  return input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff;
}

// --- EXIF ----------------------------------------------------------------------------------

// Pulls the turn mark out of a TIFF header that sits between `from` and `to` in `bytes`.
function turnFromTiff(bytes, from, to) {
  if (to - from < 8) return 1;
  const order = bytes.toString('latin1', from, from + 2);
  let short;
  let long;
  if (order === 'II') {
    short = (o) => bytes.readUInt16LE(o);
    long = (o) => bytes.readUInt32LE(o);
  } else if (order === 'MM') {
    short = (o) => bytes.readUInt16BE(o);
    long = (o) => bytes.readUInt32BE(o);
  } else {
    return 1;
  }
  if (short(from + 2) !== 42) return 1;
  const dir = from + long(from + 4);
  if (dir + 2 > to) return 1;
  const count = short(dir);
  for (let k = 0, at = dir + 2; k < count; k += 1, at += 12) {
    if (at + 12 > to) return 1;
    if (short(at) !== 0x0112) continue;
    if (short(at + 2) !== 3) return 1; // the mark is a SHORT
    const mark = short(at + 8);
    return mark >= 1 && mark <= 8 ? mark : 1;
  }
  return 1;
}

function readExifOrientation(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4) return 1;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let at = 2;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return 1;
    const kind = bytes[at + 1];
    if (kind === 0xff) { at += 1; continue; } // fill byte
    if (kind === 0xda || kind === 0xd9) return 1; // pixels or the end: no mark seen
    if (at + 4 > bytes.length) return 1;
    const span = bytes.readUInt16BE(at + 2);
    const next = at + 2 + span;
    if (span < 2 || next > bytes.length) return 1;
    const isExif = kind === 0xe1 && span >= 16 && bytes.toString('latin1', at + 4, at + 10) === 'Exif\0\0';
    if (isExif) return turnFromTiff(bytes, at + 10, next);
    at = next;
  }
  return 1;
}

// --- turning pixels --------------------------------------------------------------------------

// For each mark: given an output column/row and the source size, the source column/row.
const PICK = {
  2: (c, r, sw) => [sw - 1 - c, r],
  3: (c, r, sw, sh) => [sw - 1 - c, sh - 1 - r],
  4: (c, r, sw, sh) => [c, sh - 1 - r],
  5: (c, r) => [r, c],
  6: (c, r, sw, sh) => [r, sh - 1 - c],
  7: (c, r, sw, sh) => [sw - 1 - r, sh - 1 - c],
  8: (c, r, sw) => [sw - 1 - r, c],
};

function orientBitmap(pixels, srcW, srcH, mark) {
  const pick = PICK[mark];
  if (!pick) return { data: pixels, width: srcW, height: srcH };
  const sideways = mark > 4;
  const outW = sideways ? srcH : srcW;
  const outH = sideways ? srcW : srcH;
  const out = Buffer.alloc(outW * outH * BYTES_PER_PIXEL);
  let write = 0;
  for (let r = 0; r < outH; r += 1) {
    for (let c = 0; c < outW; c += 1) {
      const [sc, sr] = pick(c, r, srcW, srcH);
      const read = (sr * srcW + sc) * BYTES_PER_PIXEL;
      pixels.copy(out, write, read, read + BYTES_PER_PIXEL);
      write += BYTES_PER_PIXEL;
    }
  }
  return { data: out, width: outW, height: outH };
}

// --- decode, shrink, turn ----------------------------------------------------------------------

function load(input, native, longest) {
  if (!Buffer.isBuffer(input) || !input.length) return { refused: 'empty' };
  if (input.length > MAX_INPUT_BYTES) return { refused: 'too_big' };
  let img = null;
  try { img = native.createFromBuffer(input); } catch { img = null; }
  if (!img || img.isEmpty()) return { refused: 'unreadable' };
  const first = img.getSize() || {};
  if (!(first.width > 0 && first.height > 0)) return { refused: 'unreadable' };

  // Shrink before turning: fewer pixels to move.
  const ratio = longest / Math.max(first.width, first.height);
  if (ratio < 1) {
    const w = Math.max(1, Math.round(first.width * ratio));
    const h = Math.max(1, Math.round(first.height * ratio));
    img = img.resize({ width: w, height: h, quality: 'best' });
  }

  const mark = isJpeg(input) ? readExifOrientation(input) : 1;
  if (mark !== 1) {
    const { width: w, height: h } = img.getSize();
    const raw = img.toBitmap();
    if (raw && raw.length === w * h * BYTES_PER_PIXEL) {
      const upright = orientBitmap(raw, w, h, mark);
      img = native.createFromBitmap(upright.data, { width: upright.width, height: upright.height });
    }
  }
  const last = img.getSize();
  return { img, width: last.width, height: last.height };
}

function encodeMemoryPhoto(input, { nativeImage, maxSide = MEMORY_MAX_SIDE, quality = MEMORY_QUALITY } = {}) {
  const got = load(input, nativeImage, maxSide);
  if (got.refused) return { ok: false, reason: got.refused };
  const jpeg = got.img.toJPEG(quality);
  return isJpeg(jpeg)
    ? { ok: true, jpeg, width: got.width, height: got.height }
    : { ok: false, reason: 'encode_failed' };
}

function thumbnailDataUrl(input, { nativeImage, side = THUMB_SIDE, quality = PREVIEW_QUALITY } = {}) {
  const got = load(input, nativeImage, side);
  if (got.refused) return { ok: false, reason: got.refused };
  const b64 = Buffer.from(got.img.toJPEG(quality)).toString('base64');
  return { ok: true, dataUrl: 'data:image/jpeg;base64,' + b64, width: got.width, height: got.height };
}

module.exports = {
  encodeMemoryPhoto,
  thumbnailDataUrl,
  readExifOrientation,
  orientBitmap,
  isJpeg,
  MAX_INPUT_BYTES,
  MEMORY_MAX_SIDE,
  MEMORY_QUALITY,
  THUMB_SIDE,
};
