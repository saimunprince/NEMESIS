// The Earth as the World card shows it: ground colours, mountains, shallow and deep sea, and the lights of large cities. All of it is
// worked out here from the hand-drawn coasts in land.ts and the lists below: no photo, no download. It is a likeness, not a survey.
// It is made once, in the pauses between pictures, and kept; day, night, dawn and the sun on the sea are the shader's (Fx.Earth).
import { LAKES, LAND, North, Shape, South } from './land';

export const MapW = 1536, MapH = Math.round(MapW * Shape), Gap = 32;
type Line = [width: number, strength: number, ...at: number[]];
/** Mountains: width in degrees, height, then longitude, latitude along the ridge. */
const RIDGES: Line[] = [
  [5, .95, 72,36, 78,33, 84,29.5, 90,28.5, 96,29.5], [9, .62, 79,34, 86,33, 93,33, 99,33], [4, .7, 68,37, 74,40, 80,42, 88,43.5], [4, .5, 86,49, 92,50, 98,51, 106,52], [3, .4, 98,30, 101,26, 103,23],
  [3.4, .6, 44,38, 48,33.5, 52,30, 56,28.5], [3, .5, 51,36, 58,37, 66,35], [2.4, .66, 40,43.5, 44,42.6, 48,41.5], [3, .42, 30,38, 36,38, 42,39.5], [2.2, .72, 6.5,45, 9,46.5, 13,47], [2, .45, 14,44.5, 19,43, 22,41], [2, .4, 20,49, 25,46], [1.8, .45, -1.5,43, 2,42.5], [2.6, .42, 7,60.5, 12,64, 18,68], [2, .3, 59,52, 60,60, 65,67],
  [2.6, .5, -8,31, -2,33.5, 6,35.5], [5, .52, 38,13, 40,9, 37,6], [3, .42, 36,1, 36,-4, 30,-3], [3, .4, 29,-29, 31,-25, 33,-14], [2.4, .32, 16,20, 18,21], [2, .3, 45,18, 43,15],
  [4, .66, -150,63, -140,61, -130,56, -124,51], [5, .6, -118,52, -113,46, -108,41, -106,36], [3, .5, -121,46, -120,39, -117,35], [4, .5, -107,28, -103,23, -98,18], [2.6, .28, -83,35, -78,39.5, -72,44],
  [3.4, .85, -73,7, -77,2, -79,-3, -76,-11, -70,-16], [4.4, .85, -69,-17, -67,-23, -69,-30, -70.5,-36], [2.4, .6, -71,-38, -72.5,-46, -72,-51], [3, .24, -44,-20, -48,-26],
  [2.6, .28, 146,-20, 151,-27, 149,-35], [1.6, .55, 168,-45, 172,-42.5], [2, .5, 136,-3.8, 142,-5.5, 147,-7.5], [1.4, .42, 137,35.5, 140,38.5], [1.6, .4, 100,1, 103,-4], [1.6, .36, 115,3, 117,5], [3, .3, 125,60, 135,64, 145,64], [2.4, .34, 158,54, 160,57],
];
/** Dry ground, rain forest and lasting ice, each as soft strokes like the ridges. */
const DRY: Line[] = [[15, 1, -10,23, 5,24, 18,23, 30,22], [12, .95, 42,24, 50,21, 54,20], [7, .85, 53,32, 61,31], [5, .8, 70,27, 73,26], [8, .8, 58,41, 66,42], [8, .95, 78,38.5, 88,39.5, 104,42, 110,43], [7, .75, 16,-22, 21,-24], [14, .9, 121,-24, 130,-25, 138,-26], [2.4, .95, -70.5,-20, -70,-26], [6, .7, -114,34, -110,30, -104,28], [4, .5, -114,40], [5, .5, -68,-44], [5, .6, 44,7, 47,5], [8, .4, 60,47, 72,47]];
const WET: Line[] = [[7, .6, 80,27, 88,24.5], [5, .6, 82,20, 80,14], [9, .7, 0,48, 12,51, 30,56], [9, .7, -92,33, -82,34], [8, .7, 108,24, 119,27], [6, .6, -52,-22, -54,-28], [15, 1, -70,-4, -62,-5, -54,-4], [10, 1, 13,1, 20,0, 27,0], [8, 1, 102,2, 112,1], [6, 1, 138,-4, 145,-7], [5, .9, 98,17, 106,15], [4, .7, 90,24, 95,26], [6, .8, 113,26, 118,28], [3, .6, 76,12], [6, .75, -80,35, -76,41], [4, .7, -123,46, -128,53], [5, .7, -86,14, -90,17], [6, .5, 10,50, 24,55], [3, .8, -9,6, 0,6], [3, .8, 49,-17], [4, .5, 137,36], [3, .6, 147,-36], [4, .6, -50,-25]];
const ICE: Line[] = [[17, 1, -44,79, -42,72, -45,66], [5, .8, -76,79, -84,81], [3, .7, -73,70], [3, .8, 16,79, 22,79.5], [3, .7, 60,76], [3, .7, 97,79.5], [2, .5, -18,64.6]];
const WATERS: Line[] = [[1.5, 1, -91,47, -87,47.6, -85,46.8], [1.3, 1, -87.3,42, -86.8,45.6], [1.5, 1, -83,45.5, -81.8,43.8], [.8, 1, -83,41.8, -79,42.7], [.8, 1, -79,43.6, -76.5,43.7], [1.8, 1, 33,-1.2], [.6, 1, 104,51.8, 109,55], [.6, 1, 29.4,-4, 30.6,-8], [.6, 1, 34.4,-10, 34.8,-14], [.8, 1, 31.5,61], [1, .9, -98,52, -97.5,50.5], [.9, .9, -121,66], [.8, .9, -115,61.7]];
/** Large cities: longitude, latitude, how much light. */
const LIGHTS = [
  90.4,23.8,8, 91.8,22.4,3, 88.4,22.6,8, 77.2,28.6,10, 72.9,19.1,9, 77.6,13,6, 80.3,13.1,6, 78.5,17.4,6, 72.6,23,5, 75.8,26.9,4, 80.9,26.8,4, 73.9,18.5,4, 85.1,25.6,3, 79.1,21.1,3, 67,24.9,7, 74.3,31.5,7, 73.1,33.6,4, 85.3,27.7,2, 79.9,6.9,3, 69.2,34.5,2,
  139.7,35.7,14, 135.5,34.7,10, 136.9,35.2,7, 130.4,33.6,5, 141.3,43.1,3, 127,37.5,11, 129,35.2,6, 116.4,39.9,11, 117.2,39.1,7, 121.5,31.2,13, 120.2,30.3,7, 118.8,32.1,6, 113.3,23.1,12, 114.1,22.5,11, 104.1,30.6,7, 106.5,29.6,6, 114.3,30.6,6, 108.9,34.3,5, 123.4,41.8,5, 126.6,45.8,4, 120.4,36.1,5, 113,28.2,4, 119.3,26.1,4, 121.5,25,7, 120.3,22.6,4,
  100.5,13.8,8, 106.7,10.8,6, 105.8,21,5, 103.8,1.35,8, 101.7,3.1,7, 106.8,-6.2,10, 112.7,-7.3,5, 107.6,-6.9,4, 121,14.6,8, 96.2,16.9,3, 98.7,3.6,3,
  151.2,-33.9,7, 145,-37.8,7, 153,-27.5,4, 115.9,-32,4, 138.6,-34.9,3, 174.8,-36.9,3,
  55.3,25.2,8, 54.4,24.5,5, 51.5,25.3,5, 50.1,26.4,5, 48,29.4,5, 46.7,24.7,7, 39.2,21.5,5, 51.4,35.7,8, 59.6,36.3,3, 44.4,33.3,5, 34.8,32.1,5, 35.9,32,3, 36.3,33.5,2, 28.98,41,9, 32.9,39.9,5, 27.1,38.4,4, 44.8,41.7,2, 49.9,40.4,3, 69.2,41.3,4, 76.9,43.2,3,
  31.2,30,10, 31,31,6, 30,31.2,5, 32.6,25.7,2, 32.5,15.6,3, 3.4,6.5,6, 7.5,9,2, 8.5,12,2, -.2,5.6,3, -4,5.3,3, -17.4,14.7,2, -7.6,33.6,4, 3.1,36.8,4, 10.2,36.8,3, 13.2,32.9,3, 36.8,-1.3,3, 39.3,-6.8,2, 38.7,9,2, 15.3,-4.3,2, 13.2,-8.8,3, 28,-26.2,8, 31,-29.9,4, 18.4,-33.9,4,
  -.1,51.5,11, -2.2,53.5,7, -1.9,52.5,6, -4.2,55.9,4, -6.3,53.3,3, 2.35,48.9,10, 4.8,45.8,4, 5.4,43.3,4, -.6,44.8,2, 4.4,50.8,8, 4.9,52.4,8, 7,51.4,10, 8.7,50.1,6, 10,53.5,5, 13.4,52.5,7, 11.6,48.1,5, 9.2,45.5,8, 12.5,41.9,6, 14.3,40.9,5, 2.2,41.4,6, -3.7,40.4,8, -9.1,38.7,4, -5.9,37.4,3, 16.4,48.2,5, 14.4,50.1,4, 19,47.5,4, 21,52.2,5, 19,50.3,5, 26.1,44.4,4, 23.7,38,5, 20.5,44.8,3, 23.3,42.7,2, 12.6,55.7,4, 18.1,59.3,4, 10.8,59.9,3, 24.9,60.2,3, 30.3,59.9,7, 37.6,55.8,12, 30.5,50.5,5, 36.2,50,3, 49.1,55.8,3, 50.2,53.2,3, 56,54.7,2, 60.6,56.8,3, 82.9,55,3, 73.4,55,2, 92.9,56,2, 104.3,52.3,1.5, 131.9,43.1,2, 39.7,47.2,3, 44.5,48.7,2,
  -74,40.7,14, -71.1,42.4,7, -75.2,40,8, -77,38.9,8, -84.4,33.8,7, -80.2,25.8,8, -82.5,28,5, -81.4,28.5,4, -80.8,35.2,4, -87.6,41.9,11, -83,42.3,7, -81.7,41.5,5, -80,40.4,4, -84.5,39.1,4, -86.2,39.8,4, -90.2,38.6,5, -93.3,45,5, -94.6,39.1,4, -90.1,30,4, -95.4,29.8,9, -96.8,32.8,9, -98.5,29.4,4, -97.5,35.5,3, -105,39.7,5, -111.9,40.8,3, -112.1,33.4,6, -115.1,36.2,5, -118.2,34.1,13, -117.2,32.7,6, -122.3,37.8,9, -121.5,38.6,4, -122.7,45.5,4, -122.3,47.6,6, -123.1,49.3,4, -114.1,51,3, -113.5,53.5,3, -97.1,49.9,2, -79.4,43.7,8, -73.6,45.5,6, -75.7,45.4,3, -71.2,46.8,2,
  -99.1,19.4,11, -103.3,20.7,5, -100.3,25.7,5, -98.2,19,3, -90.5,14.6,3, -84.1,9.9,2, -82.4,23.1,3, -69.9,18.5,4, -66.1,18.4,4, -74.1,4.7,6, -75.6,6.2,4, -66.9,10.5,4, -78.5,-.2,3, -79.9,-2.2,3, -77,-12,6, -70.7,-33.4,6, -58.4,-34.6,10, -64.2,-31.4,3, -56.2,-34.9,3, -46.6,-23.6,12, -43.2,-22.9,9, -43.9,-19.9,5, -47.9,-15.8,4, -38.5,-13,4, -34.9,-8,4, -38.5,-3.7,3, -51.2,-30,4, -49.3,-25.4,4, -60,-3.1,2, -57.6,-25.3,2,
];

const T = new Float32Array(65536); { let s = 20261229; for (let i = 0; i < 65536; i++) { s = (Math.imul(s, 1664525) + 1013904223) | 0; T[i] = (s >>> 8) / 16777216; } }
const noise = (x: number, y: number) => { const i = Math.floor(x), j = Math.floor(y); let u = x - i, v = y - j; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); const a = (j & 255) << 8, b = (j + 1 & 255) << 8, c = i & 255, d = i + 1 & 255; return (T[a | c] * (1 - u) + T[a | d] * u) * (1 - v) + (T[b | c] * (1 - u) + T[b | d] * u) * v; };
const fbm = (x: number, y: number, n: number) => { let s = 0, a = .5, t = 0; for (let k = 0; k < n; k++) { s += a * noise(x, y); t += a; x = x * 2.03 + 17.3; y = y * 2.03 + 9.1; a *= .5; } return s / t; };
const step = (a: number, b: number, x: number) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
function sheet(w: number, h: number) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c.getContext('2d', { willReadFrequently: true })!; }

/** Soft strokes on a small sheet, one number a point: full in the middle and falling off to nothing at the sides. */
function strokes(l: Line[], w: number, blur: number): Uint8ClampedArray {
  const h = Math.round(w * Shape), g = sheet(w, h), k = w / 360; g.fillStyle = '#000'; g.fillRect(0, 0, w, h); g.lineCap = g.lineJoin = 'round'; g.globalCompositeOperation = 'lighten';
  for (let n = 1; n <= 8; n++) for (const [wide, much, ...p] of l) { g.lineWidth = wide * k * (2.1 - n * .22); g.strokeStyle = `rgb(${255 * much * n / 8},0,0)`; g.beginPath(); g.moveTo((p[0] + 180) * k, (North - p[1]) * k); if (p.length === 2) g.lineTo((p[0] + 180.01) * k, (North - p[1]) * k); for (let i = 2; i < p.length; i += 2) g.lineTo((p[i] + 180) * k, (North - p[i + 1]) * k); g.stroke(); }
  const o = sheet(w, h); o.filter = `blur(${blur * k}px)`; o.drawImage(g.canvas, 0, 0); return o.getImageData(0, 0, w, h).data;
}
/** The land in red on a sheet this wide, its edge `blur` points soft. */
function* land(W: number, blur: number): Generator<void, Uint8ClampedArray> {
  const H = Math.round(W * Shape), g = sheet(W, H), k = W / 360; g.filter = `blur(${blur}px)`; const s = sheet(W, H);
  const ring = (r: number[]) => { const n = r.length / 2, X = (i: number) => (r[(i % n) * 2] + 180) * k, Y = (i: number) => (North - r[(i % n) * 2 + 1]) * k; s.moveTo((X(0) + X(1)) / 2, (Y(0) + Y(1)) / 2); for (let i = 1; i <= n; i++) s.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 1)) / 2, (Y(i) + Y(i + 1)) / 2); s.closePath(); };
  s.fillStyle = '#000'; s.fillRect(0, 0, W, H); s.fillStyle = '#f00'; s.beginPath(); LAND.forEach(ring); s.fill(); s.fillStyle = s.strokeStyle = '#000'; s.beginPath(); LAKES.forEach(ring); s.fill(); s.lineCap = 'round';
  for (const [w, , ...p] of WATERS) { s.lineWidth = w * k; s.beginPath(); s.moveTo((p[0] + 180) * k, (North - p[1]) * k); if (p.length === 2) s.lineTo((p[0] + 180.01) * k, (North - p[1]) * k); for (let i = 2; i < p.length; i += 2) s.lineTo((p[i] + 180) * k, (North - p[i + 1]) * k); s.stroke(); }
  yield; g.drawImage(s.canvas, 0, 0); g.getImageData(0, 0, 1, 1); yield; return g.getImageData(0, 0, W, H).data;
}
function* lights(): Generator<void, Uint8ClampedArray> {
  const g = sheet(MapW, MapH), k = MapW / 360; g.fillStyle = '#000'; g.fillRect(0, 0, MapW, MapH); g.globalCompositeOperation = 'lighter'; let n = 0; const rnd = () => T[n = n + 7 & 65535];
  const dot = (x: number, y: number, r: number, a: number) => { const c = g.createRadialGradient(x, y, 0, x, y, r); c.addColorStop(0, `rgba(255,0,0,${a})`); c.addColorStop(.35, `rgba(255,0,0,${a * .38})`); c.addColorStop(1, 'rgba(255,0,0,0)'); g.fillStyle = c; g.fillRect(x - r, y - r, r * 2, r * 2); };
  for (let i = 0; i < LIGHTS.length; i += 3) { const x = (LIGHTS[i] + 180) * k, y = (North - LIGHTS[i + 1]) * k, m = LIGHTS[i + 2]; dot(x, y, 2 + m * .42, Math.min(1, .45 + m * .06)); for (let j = 0; j < m * 5; j++) { const a = rnd() * 6.283, d = (rnd() + rnd() * rnd()) * (5 + m * 1.5); dot(x + Math.cos(a) * d, y + Math.sin(a) * d * .85, 1.1 + rnd() * .9, .16 + rnd() * .4); } if (i % 12 === 9) { g.getImageData(0, 0, 1, 1); yield; } }
  return g.getImageData(0, 0, MapW, MapH).data;
}

/** The two halves of the picture, one above the other: colours; then city light (r), water (g). Yields often, so it can be made a little at a time. */
function* make(): Generator<void, HTMLCanvasElement> {
  const W = MapW, H = MapH, S = 720, Sh = Math.round(S * Shape), Fw = 384, Fh = Math.round(Fw * Shape), near = yield* land(W, 1.1); yield; const far = yield* land(Fw, 3.75); yield; const lit = yield* lights(); yield;
  const rid = strokes(RIDGES, S, .7); yield; const dry = strokes(DRY, S, 2.4); yield; const wet = strokes(WET, S, 2.4); yield; const ice = strokes(ICE, S, .9); yield;
  const soft = (d: Uint8ClampedArray, x: number, y: number, w = S, h = Sh) => { const u = Math.min(w - 1.01, Math.max(0, x * w / W)), v = Math.min(h - 1.01, Math.max(0, y * h / H)), i = u | 0, j = v | 0, a = u - i, b = v - j, o = (j * w + i) * 4; return ((d[o] * (1 - a) + d[o + 4] * a) * (1 - b) + (d[o + w * 4] * (1 - a) + d[o + w * 4 + 4] * a) * b) / 255; };
  const on = new Float32Array(W * H), high = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {   // a coast that wanders like a real one: the drawn edge is looked up a little beside itself
      const wx = x + (fbm(x * .055, y * .055, 4) - .5) * 13, wy = y + (fbm(x * .055 + 71, y * .055 + 33, 4) - .5) * 13, i = Math.min(W - 1, Math.max(0, wx | 0)), j = Math.min(H - 1, Math.max(0, wy | 0)), l = step(.36, .62, near[(j * W + i) * 4] / 255), o = y * W + x; on[o] = l; if (!l) continue;
      const r = soft(rid, wx + (wx - x) * 1.5, wy + (wy - y) * 1.5); let a = 0; if (r > .02) for (let q = 0, f = .07, s = .55; q < 4; q++, f *= 2.1, s *= .5) { const v = 1 - Math.abs(2 * noise(x * f + q * 31, y * f * 1.2 + q * 17) - 1); a += v * v * s; } high[o] = r * (.38 + .80 * a) + fbm(x * .05 + 5, y * .05, 4) * .16;
    } if (y % 3 === 2) yield;
  }
  const g = sheet(W, H * 2 + Gap), top = g.createImageData(W, H), low = g.createImageData(W, H), A = top.data, B = low.data;
  for (let y = 0; y < H; y++) {
    const lat = North - (y + .5) / H * (North - South), t = Math.abs(lat);
    for (let x = 0; x < W; x++) {
      const o = y * W + x, p = o * 4, l = on[o]; B[p] = lit[p] * (.12 + .88 * l); B[p + 1] = 255 * (1 - l); B[p + 3] = A[p + 3] = 255; let r = 0, G = 0, b = 0;
      if (l < 1) { const n = fbm(x * .02, y * .032, 4), d = .72 + .56 * n, s = soft(far, x, y, Fw, Fh) + (n - .5) * .3, k = step(.10, .72, s) * .72; r = (.014 + .045 * k) * d; G = (.074 + .225 * k) * d; b = (.190 + .235 * k) * d; if (t > 66) { const f = step(68, 80, t) * step(.45, .62, fbm(x * .03, y * .06, 4)) * .55; r += (.62 - r) * f; G += (.72 - G) * f; b += (.80 - b) * f; } }
      if (l > 0) {
        const n = fbm(x * .04, y * .04, 4), m = noise(x * .45, y * .45), wob = (n - .5) * .9, big = (fbm(x * .012 + 40, y * .012, 3) - .5) * 60, D = step(.12, .80, soft(dry, x + big, y + big * .4) + wob * .55), F = step(.08, .85, soft(wet, x - big * .6, y + big * .5) + wob * .6), h = high[o];
        let R = .315 - .235 * F, Q = .345 - .125 * F, U = .165 - .095 * F; const mix = (a: number, c: number, e: number, k: number) => { R += (a - R) * k; Q += (c - Q) * k; U += (e - U) * k; };
        mix(.135, .195, .105, step(46, 56, t + wob * 10) * (1 - D) * .8); mix(.40, .385, .315, step(63, 71, t + wob * 12)); mix(.60 + .16 * n, .455 + .11 * n, .285 + .04 * n, D * .95); mix(.33, .285, .235, step(.32, .80, h) * .62);
        mix(.93, .95, .98, step(-.04, .16, h - (1.02 - t * .0085)) * .92); mix(.90, .94, .98, step(.35, .75, soft(ice, x, y) + wob * .4));
        const dx = high[o + (x < W - 1 ? 1 : 0)] - high[o - (x ? 1 : 0)], dy = high[o + (y < H - 1 ? W : 0)] - high[o - (y ? W : 0)], sh = Math.min(1.6, Math.max(.42, 1 + (dx + dy) * 2.6)) * (.86 + .2 * n + .1 * m); r += (R * sh - r) * l; G += (Q * sh - G) * l; b += (U * sh - b) * l;
      }
      A[p] = r * 255; A[p + 1] = G * 255; A[p + 2] = b * 255;
    } if (y % 3 === 2) yield;
  }
  g.putImageData(top, 0, 0); g.drawImage(g.canvas, 0, H - 1, W, 1, 0, H, W, Gap / 2); yield; g.putImageData(low, 0, H + Gap); g.drawImage(g.canvas, 0, H + Gap, W, 1, 0, H + Gap / 2, W, Gap / 2); return g.canvas;
}
let made: Promise<HTMLCanvasElement> | null = null;
/** The finished picture; the first to ask has it made. No piece of the work holds up a picture for longer than a few milliseconds. */
export function earth(): Promise<HTMLCanvasElement> {
  return made ??= new Promise((res, rej) => {
    const it = make(), wait = (f: () => void) => 'requestIdleCallback' in window ? requestIdleCallback(f, { timeout: 60 }) : setTimeout(f, 8);
    const go = () => { try { const end = performance.now() + 3; do { const r = it.next(); if (r.done) { res(r.value); return; } } while (performance.now() < end); wait(go); } catch (e) { made = null; rej(e); } }; wait(go);
  });
}
