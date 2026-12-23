'use strict';
// Clean-room stage 1 (docs/cleanroom/stores.md, section "visual-memory/photo-codec"): EXIF
// orientation, pixel turning and the encode / thumbnail contract over a fake nativeImage.
const test = require('node:test');
const assert = require('node:assert/strict');

const codec = require('../../electron/services/visual-memory/photo-codec');

const {
  MAX_INPUT_BYTES, MEMORY_MAX_SIDE, MEMORY_QUALITY, THUMB_SIDE,
  readExifOrientation, orientBitmap, encodeMemoryPhoto, thumbnailDataUrl, isJpeg,
} = codec;

/** A JPEG with optional APP0, padding and an EXIF APP1 holding one Orientation entry. */
function jpegWithOrientation(value, { order = 'II', app0 = true, pad = false, type = 3, tag = 0x0112 } = {}) {
  const le = order === 'II';
  const u16 = (n) => { const b = Buffer.alloc(2); if (le) b.writeUInt16LE(n); else b.writeUInt16BE(n); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); if (le) b.writeUInt32LE(n); else b.writeUInt32BE(n); return b; };
  const tiff = Buffer.concat([
    Buffer.from(order, 'latin1'), u16(0x2a), u32(8),
    u16(1), u16(tag), u16(type), u32(1), u16(value), u16(0), u32(0),
  ]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const len = Buffer.alloc(2);
  len.writeUInt16BE(payload.length + 2);
  const parts = [Buffer.from([0xff, 0xd8])];
  if (app0) parts.push(Buffer.from([0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46]));
  if (pad) parts.push(Buffer.from([0xff]));
  parts.push(Buffer.from([0xff, 0xe1]), len, payload, Buffer.from([0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]));
  return Buffer.concat(parts);
}

/** A fake Electron nativeImage that records what it was asked. */
function fakeNative({ width = 40, height = 20, empty = false, throws = false, jpeg = null } = {}) {
  const calls = [];
  const make = (w, h, data) => {
    const bitmap = data || Buffer.alloc(w * h * 4, 7);
    return {
      isEmpty: () => empty,
      getSize: () => ({ width: w, height: h }),
      resize: (opts) => { calls.push(['resize', opts]); return make(opts.width, opts.height); },
      toBitmap: () => bitmap,
      toJPEG: (q) => { calls.push(['toJPEG', q, w, h]); return jpeg || Buffer.from([0xff, 0xd8, 0xff, q, w, h]); },
    };
  };
  return {
    calls,
    createFromBuffer: (buf) => { calls.push(['createFromBuffer', buf.length]); if (throws) throw new Error('bad'); return make(width, height); },
    createFromBitmap: (data, size) => { calls.push(['createFromBitmap', size]); return make(size.width, size.height, data); },
  };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

test('constants', () => {
  assert.equal(MAX_INPUT_BYTES, 40 * 1024 * 1024);
  assert.equal(MEMORY_MAX_SIDE, 1600);
  assert.equal(MEMORY_QUALITY, 85);
  assert.equal(THUMB_SIDE, 360);
});

test('isJpeg: FF D8 FF and more than three bytes', () => {
  assert.equal(isJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), true);
  assert.equal(isJpeg(Buffer.from([0xff, 0xd8, 0xff])), false);
  assert.equal(isJpeg(PNG), false);
  assert.equal(isJpeg('ffd8ff00'), false);
});

test('readExifOrientation: little and big endian, padding and APP0 skipped', () => {
  for (let v = 1; v <= 8; v += 1) {
    assert.equal(readExifOrientation(jpegWithOrientation(v)), v, `II ${v}`);
    assert.equal(readExifOrientation(jpegWithOrientation(v, { order: 'MM', app0: false })), v, `MM ${v}`);
  }
  assert.equal(readExifOrientation(jpegWithOrientation(6, { pad: true })), 6);
});

test('readExifOrientation: anything unusual counts as 1', () => {
  assert.equal(readExifOrientation(jpegWithOrientation(9)), 1, 'out of range');
  assert.equal(readExifOrientation(jpegWithOrientation(0)), 1);
  assert.equal(readExifOrientation(jpegWithOrientation(6, { type: 4 })), 1, 'not a SHORT');
  assert.equal(readExifOrientation(jpegWithOrientation(6, { tag: 0x0110 })), 1, 'no orientation tag');
  assert.equal(readExifOrientation(PNG), 1);
  assert.equal(readExifOrientation(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), 1);
  assert.equal(readExifOrientation(jpegWithOrientation(6).subarray(0, 20)), 1, 'cut short');
  assert.equal(readExifOrientation(Buffer.alloc(0)), 1);
  assert.equal(readExifOrientation(null), 1);
  const bad = jpegWithOrientation(6, { app0: false });
  bad.write('XX', 12, 'latin1');
  assert.equal(readExifOrientation(bad), 1, 'bad byte order mark');
});

test('orientBitmap: every EXIF orientation on a 3×2 picture', () => {
  const W = 3;
  const H = 2;
  const data = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i += 1) data.set([i, 10 + i, 20 + i, 255], i * 4);
  const ids = (out) => { const r = []; for (let i = 0; i < out.data.length; i += 4) r.push(out.data[i]); return r; };
  const expected = {
    1: [3, 2, [0, 1, 2, 3, 4, 5]],
    2: [3, 2, [2, 1, 0, 5, 4, 3]],
    3: [3, 2, [5, 4, 3, 2, 1, 0]],
    4: [3, 2, [3, 4, 5, 0, 1, 2]],
    5: [2, 3, [0, 3, 1, 4, 2, 5]],
    6: [2, 3, [3, 0, 4, 1, 5, 2]],
    7: [2, 3, [5, 2, 4, 1, 3, 0]],
    8: [2, 3, [2, 5, 1, 4, 0, 3]],
  };
  for (const [o, [w, h, order]] of Object.entries(expected)) {
    const out = orientBitmap(data, W, H, Number(o));
    assert.equal(out.width, w, `o${o} width`);
    assert.equal(out.height, h, `o${o} height`);
    assert.deepEqual(ids(out), order, `o${o}`);
  }
  const six = orientBitmap(data, W, H, 6);
  assert.deepEqual([...six.data.subarray(0, 4)], [3, 13, 23, 255], 'all four bytes move together');
  assert.equal(orientBitmap(data, W, H, 1).data, data, 'orientation 1: the same buffer');
  assert.equal(orientBitmap(data, W, H, 0).data, data);
  assert.equal(orientBitmap(data, W, H, 9).data, data);
});

test('encodeMemoryPhoto: refusals by reason', () => {
  const native = fakeNative();
  assert.deepEqual(encodeMemoryPhoto(Buffer.alloc(0), { nativeImage: native }), { ok: false, reason: 'empty' });
  assert.deepEqual(encodeMemoryPhoto('not a buffer', { nativeImage: native }), { ok: false, reason: 'empty' });
  assert.deepEqual(encodeMemoryPhoto(Buffer.alloc(MAX_INPUT_BYTES + 1), { nativeImage: native }), { ok: false, reason: 'too_big' });
  assert.equal(native.calls.length, 0, 'not decoded at all');
  assert.deepEqual(encodeMemoryPhoto(PNG, { nativeImage: fakeNative({ throws: true }) }), { ok: false, reason: 'unreadable' });
  assert.deepEqual(encodeMemoryPhoto(PNG, { nativeImage: fakeNative({ empty: true }) }), { ok: false, reason: 'unreadable' });
  assert.deepEqual(encodeMemoryPhoto(PNG, { nativeImage: fakeNative({ width: 0 }) }), { ok: false, reason: 'unreadable' });
  assert.deepEqual(encodeMemoryPhoto(PNG, { nativeImage: fakeNative({ jpeg: Buffer.from('PNG?') }) }), { ok: false, reason: 'encode_failed' });
});

test('encodeMemoryPhoto: small pictures are not resized; JPEG quality 85', () => {
  const native = fakeNative({ width: 800, height: 600 });
  const res = encodeMemoryPhoto(PNG, { nativeImage: native });
  assert.equal(res.ok, true);
  assert.equal(res.width, 800);
  assert.equal(res.height, 600);
  assert.equal(isJpeg(res.jpeg), true);
  assert.deepEqual(native.calls.filter((c) => c[0] === 'resize'), []);
  assert.deepEqual(native.calls.find((c) => c[0] === 'toJPEG').slice(0, 2), ['toJPEG', 85]);
});

test('encodeMemoryPhoto: the long side is brought to 1600 (or maxSide) first, then the picture is turned upright', () => {
  const native = fakeNative({ width: 4000, height: 3000 });
  const res = encodeMemoryPhoto(jpegWithOrientation(6), { nativeImage: native });
  assert.deepEqual(native.calls.find((c) => c[0] === 'resize'), ['resize', { width: 1600, height: 1200, quality: 'best' }]);
  assert.deepEqual(native.calls.find((c) => c[0] === 'createFromBitmap'), ['createFromBitmap', { width: 1200, height: 1600 }]);
  assert.equal(res.width, 1200);
  assert.equal(res.height, 1600);

  const face = fakeNative({ width: 3000, height: 1 });
  const small = encodeMemoryPhoto(PNG, { nativeImage: face, maxSide: 1024, quality: 60 });
  assert.deepEqual(face.calls.find((c) => c[0] === 'resize')[1], { width: 1024, height: 1, quality: 'best' }, 'never below 1 pixel');
  assert.equal(face.calls.find((c) => c[0] === 'toJPEG')[1], 60);
  assert.equal(small.ok, true);
});

test('encodeMemoryPhoto: the EXIF mark is read only from JPEG input', () => {
  const native = fakeNative({ width: 40, height: 20 });
  const fakePng = Buffer.concat([PNG, jpegWithOrientation(6)]);
  const res = encodeMemoryPhoto(fakePng, { nativeImage: native });
  assert.equal(res.width, 40, 'not turned');
  assert.equal(native.calls.some((c) => c[0] === 'createFromBitmap'), false);
});

test('thumbnailDataUrl: a JPEG data URL at 360 px and quality 78 by default', () => {
  const native = fakeNative({ width: 1000, height: 500 });
  const res = thumbnailDataUrl(PNG, { nativeImage: native });
  assert.equal(res.ok, true);
  assert.equal(res.width, 360);
  assert.equal(res.height, 180);
  assert.ok(res.dataUrl.startsWith('data:image/jpeg;base64,'));
  assert.deepEqual([...Buffer.from(res.dataUrl.split(',')[1], 'base64')].slice(0, 4), [0xff, 0xd8, 0xff, 78]);
  const big = thumbnailDataUrl(PNG, { nativeImage: fakeNative({ width: 4000, height: 2000 }), side: 1600 });
  assert.equal(big.width, 1600);
  assert.deepEqual(thumbnailDataUrl(Buffer.alloc(0), { nativeImage: native }), { ok: false, reason: 'empty' });
});
