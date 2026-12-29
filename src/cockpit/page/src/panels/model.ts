// Holograms inside a window: a PC, a network and a globe, built from the numbers the window was given and nothing else.
// The owner turns them with the mouse. Sizes are the window's own pixels.
import { Fx, type Engine } from '../engine/engine';
import { type Mat4, type V3, type V4, al, lerp4, mul, rotX, rotY, scale, scale1, transform, translation, TAU } from '../engine/math';
import { Mo, Tone } from '../engine/motion';
import * as Forge from '../engine/forge';
import { type Verts } from '../engine/forge';
import { project } from '../live/map';

export interface Part { id: string; label: string; value: string; kind: 'chip' | 'sticks' | 'disk' | 'card' | 'node' | 'world'; share: number; cells: number[]; tone: string }
/** What the window lends: its pen. */
export interface Pen {
  E: Engine; q: number; accent: V4; ink: V4; tint(t: string, or: V4): V4; ease(key: string, to: number): number;
  line(x0: number, y0: number, x1: number, y1: number, th: number, c: V4, glow: number, z: number): void;
  dot(x: number, y: number, r: number, c: V4, glow: number, z: number): void;
  word(s: string, x: number, y: number, w: number, big: boolean, c: V4, align: 'left' | 'center' | 'right'): void;
}
/** How the owner has turned it. */
export interface Turn { yaw: number; pitch: number; k: number }

/** Lines of latitude and longitude as points: one draw for the whole globe. */
function lattice(): Verts {
  const o: Verts = []; let n = 0; const put = (la: number, lo: number, size: number) => { const c = Math.cos(la); for (const [u, v] of [[0, 0], [1, 0], [0, 1], [0, 1], [1, 0], [1, 1]]) o.push(Math.sin(lo) * c, -Math.sin(la), -Math.cos(lo) * c, (n * .7548) % 1, 2, size, u, v); n++; };
  for (let a = -75; a <= 75; a += 15) { const la = a * Math.PI / 180, m = Math.round(150 * Math.cos(la)); for (let i = 0; i < m; i++) put(la, i / m * TAU, a === 0 ? 1 : .62); }
  for (let b = 0; b < 360; b += 30) for (let i = 1; i < 60; i++) put((i / 60 - .5) * Math.PI, b * Math.PI / 180, .62);
  return o;
}
const Ball = (P: Pen, m: Mat4, r: number, x: number, y: number, a: number, size: number) => {
  P.E.Quad(Fx.Disc, x - r - 2, y - r - 2, r * 2 + 4, r * 2 + 4, al(lerp4(Tone.Black, P.accent, .13), .7 * a), [r, .6, 0, 0], [r * 2 + 4, 0, 0, 0], undefined, null, 1);
  P.E.Put(Fx.Points, P.E.Shape('globe', lattice), mul(scale1(r), m), al(P.accent, a), [0, 0, 0, 0], [1, 0, size, 0], [0, 0, 0, 0]);
};
const Box = (P: Pen, at: Mat4, x: number, y: number, z: number, w: number, h: number, d: number, fill: number, c: V4, a: number) => {
  const E = P.E, box = E.Shape('holo.box', Forge.cube), keep = E.World; E.World = mul(translation(x, y, z), at, keep);
  if (fill > .004) E.Put(Fx.Solid, box, scale(w * .86, h * fill, d * .86), al(c, a), [fill, h * fill, 0, 1]);
  E.Put(Fx.Holo, box, scale(w, h, d), al(P.ink, .6 * a), [0, .05, 0, 0]); E.World = keep;
};

/** The PC: processor with a column for every thread, memory, graphics and drives, each filled as far as it is really in use. */
export function machine(P: Pen, parts: Part[], x: number, y: number, w: number, h: number, t: Turn) {
  const E = P.E, s = Math.min(w / 392, h / 236) * t.k, cx = x + w / 2, cy = y + h * .70, at = mul(scale1(s), rotY(t.yaw), rotX(t.pitch), translation(cx, cy, 0)), q = Mo.Out(P.q); const keep = E.World;
  E.World = mul(at, keep); E.Put(Fx.Holo, E.Shape('holo.floor', Forge.floor), scale(300, 1, 190), al(P.accent, .75 * q), [1, 14, 9, 0]); E.World = keep;
  const tags: { p: Part; at: V3; up: number; dx?: number }[] = [], disks = parts.filter(p => p.kind === 'disk').slice(0, 5), warm = (p: Part) => p.tone === 'warn' ? Tone.Amber : P.accent;
  for (const p of parts) {
    const v = P.ease('m/' + p.id, Mo.Sat(p.share));
    if (p.kind === 'chip') {
      Box(P, at, 0, 0, -12, 92, 6, 92, 0, P.accent, q); const n = Math.max(1, p.cells.length), side = Math.ceil(Math.sqrt(n)), g = 80 / side;
      // far to near, so the glass of the front ones lies over what is behind
      const l = p.cells.map((c, i) => ({ c, i, X: (i % side - (side - 1) / 2) * g, Z: (Math.floor(i / side) - (Math.ceil(n / side) - 1) / 2) * g - 12 })); const sn = Math.sin(t.yaw), cs = Math.cos(t.yaw); l.sort((a, b) => (b.Z * cs - b.X * sn) - (a.Z * cs - a.X * sn));
      const box = E.Shape('holo.box', Forge.cube); for (const { c, i, X, Z } of l) { const u = P.ease(`m/${p.id}/${i}`, Mo.Sat(c)), hh = (4 + 46 * u) * q; E.World = mul(translation(X, -6, Z), at, keep); E.Put(Fx.Solid, box, scale(g * .74, hh, g * .74), al(P.accent, q), [Math.max(.12, u), hh, 0, 0]); } E.World = keep;
      tags.push({ p, at: { x: 0, y: -58, z: -12 }, up: 34 });
    } else if (p.kind === 'sticks') { for (let i = 0; i < 4; i++) Box(P, at, 74 + i * 13, 0, -14, 5, 52, 84, v * q, warm(p), q); tags.push({ p, at: { x: 94, y: -54, z: -14 }, up: 18 }); }
    else if (p.kind === 'card') { Box(P, at, 0, 0, 66, 128, 24, 16, v * q, warm(p), q); tags.push({ p, at: { x: -30, y: 2, z: 74 }, up: -20 }); }
    else if (p.kind === 'disk') { const i = disks.indexOf(p); if (i < 0) continue; const n = disks.length, z = n === 1 ? -14 : -62 + i * Math.min(48, 104 / (n - 1)); Box(P, at, -104, 0, z, 62, 34, Math.min(34, 96 / n), v * q, warm(p), q); tags.push({ p, at: { x: -136, y: -34, z }, up: 40 + (n - 1 - i) * 14, dx: n > 1 ? 26 - 52 * i / (n - 1) : 0 }); }
  }
  const put: [number, number][] = [], stems = tags.filter(g => !g.dx).map(g => transform(g.at, at));
  for (const g of tags) {
    const a = transform(g.at, at); let ly = a.y - g.up * Math.min(1.2, s); const near = Math.min(x + w - 46, Math.max(x + 40, a.x + (g.dx ?? 0))), cross = g.dx ? stems.find(o => o.x > near && o.x - near < 40 && o.y > ly - 34) : null, lx = cross ? Math.max(x + 40, cross.x - 40) : near; for (let n = 0; n < 16 && put.some(o => Math.abs(o[0] - lx) < 84 && Math.abs(o[1] - ly) < 35); n++) ly -= 9; if (ly < y + 52) { ly = y + 52; for (let n = 0; n < 30 && put.some(o => Math.abs(o[0] - lx) < 84 && Math.abs(o[1] - ly) < 35); n++) ly += 9; } ly = Math.min(y + h - 4, ly); put.push([lx, ly]);
    P.line(a.x, a.y, lx, ly + (g.up > 0 ? 2 : -26), 1, al(P.ink, .55 * q), .1, -118); P.dot(a.x, a.y, 1.8, al(Tone.Ice, q), .4, -118);
    P.word(g.p.label, lx - 60, ly - 31, 120, false, Tone.Mist, 'center'); P.word(g.p.value, lx - 60, ly - 17, 120, true, g.p.tone === 'warn' ? Tone.Amber : Tone.Ice, 'center');
  }
}

/** The network: this PC, what carries it, and the world beyond. Lights run along the line as fast as data really does. */
export function network(P: Pen, parts: Part[], flow: { in: number; out: number }, clock: { in: number; out: number }, x: number, y: number, w: number, h: number, t: Turn) {
  const E = P.E, l = parts.slice(0, 5), n = l.length, s = Math.min(w / 392, h / 186) * t.k, cx = x + w / 2, cy = y + h * .385, at = mul(scale1(s), rotY(t.yaw), rotX(t.pitch), translation(cx, cy, 0)), q = Mo.Out(P.q), keep = E.World; if (!n) return;
  E.World = mul(translation(0, 36, 0), at, keep); E.Put(Fx.Holo, E.Shape('holo.floor', Forge.floor), scale(360, 1, 120), al(P.accent, .5 * q), [1, 18, 6, 0]); E.World = keep;
  const X = (i: number) => n === 1 ? 0 : -142 + 284 * i / (n - 1), half = (p: Part) => p.kind === 'world' ? 50 : 32, s2 = s;
  // every station stands on a lit ring that lies on the floor
  const ring = (i: number, r: number, c: V4) => { E.World = mul(rotX(Math.PI / 2), translation(X(i), 35, 0), at, keep); const arc = (rr: number, th: number, st: number, sw: number, a: number, gl: number) => { const z = (rr + th + 14) * 2; E.Quad(Fx.Arc, -z / 2, -z / 2, z, z, al(c, a * q), [rr, th, st, sw], [z, gl, 0, 0], [0, 0, 0, 0], null, 0); }; arc(r, 1.4, 0, 1, .55, .5); arc(r + 7, 2.6, (clock.in * (i % 2 ? -.12 : .12)) % 1, .22, .9, .6); arc(r + 7, 2.6, (clock.in * (i % 2 ? -.12 : .12) + .5) % 1, .22, .9, .6); E.World = keep; };
  for (let i = 0; i + 1 < n; i++) {
    const a = X(i) + half(l[i]), b = X(i + 1) - half(l[i + 1]), bow = (u: number, k: number): V3 => ({ x: a + (b - a) * u, y: -Math.sin(u * Math.PI) * 11 * k, z: Math.sin(u * Math.PI) * 24 * k });
    for (const k of [1, -1]) {
      const c = k === 1 ? P.accent : Tone.Good, f = k === 1 ? flow.in : flow.out; let o = transform(bow(0, k), at); for (let j = 1; j <= 14; j++) { const v = transform(bow(j / 14, k), at); P.line(o.x, o.y, v.x, v.y, 1.5, al(c, (.40 + .45 * f) * q), .25 + .5 * f, -3); o = v; }
      // each light is a piece of the traffic and draws a short tail behind it
      const m = f > .004 ? 1 + Math.round(4 * f) : 0; for (let j = 0; j < m; j++) { const u = (j / m + (k === 1 ? clock.in : clock.out)) % 1; for (let g = 0; g < 4; g++) { const w0 = u - g * .035; if (w0 <= 0) break; const v = transform(bow(k === 1 ? 1 - w0 : w0, k), at), e = Math.min(1, Math.sin(w0 * Math.PI) * 3) * (1 - g * .24); P.dot(v.x, v.y, (1.5 + .9 * f) * (1 - g * .19), al(g ? c : Tone.Ice, e * q), g ? .12 : .5, v.z - 4); } }
    }
  }
  l.forEach((p, i) => {
    const v = transform({ x: X(i), y: 0, z: 0 }, at), c = P.tint(p.tone, P.ink);
    ring(i, p.kind === 'world' ? 40 : 30, i === 0 ? P.accent : c);
    if (p.kind === 'world') { Ball(P, mul(rotY(clock.in * .4 + t.yaw), rotX(t.pitch * .7), translation(v.x, v.y - 14 * s2, v.z)), 46 * s, v.x, v.y - 14 * s2, q, .66); }
    else if (i === 0) {   // a screen on its foot: the light in it stands as high as the processor is busy
      Box(P, at, X(i), 34, 0, 26, 3, 16, .9 * q, P.accent, q); Box(P, at, X(i), 31, 0, 4, 12, 4, .9 * q, P.accent, q); Box(P, at, X(i), 20, 0, 58, 38, 5, P.ease('n/0', Mo.Sat(p.share)) * q, P.accent, q);
    } else {   // what carries it: a flat box with two aerials and a light for each direction
      Box(P, at, X(i), 30, 0, 50, 11, 34, .55 * q, P.accent, q); for (const a of [-18, 18]) { const f = transform({ x: X(i) + a, y: 19, z: 12 }, at), g = transform({ x: X(i) + a * 1.25, y: -10, z: 12 }, at); P.line(f.x, f.y, g.x, g.y, 2, al(P.ink, .8 * q), .3, -6); P.dot(g.x, g.y, 2.2, al(Tone.Ice, q), .7, -8); }
      const led = (dx: number, on: number, k: V4) => { const g = transform({ x: X(i) + dx, y: 24, z: -18 }, at); P.dot(g.x, g.y, 2, al(k, (.35 + .65 * Mo.Sat(on * 1.6)) * q), .3 + on, -40); }; led(-8, flow.in, P.accent); led(2, flow.out, Tone.Good); led(12, 1, c);
    }
    const lx = Math.min(x + w - 124, Math.max(x - 14, v.x - 64)); P.word(p.label, lx, y + h - 34, 128, false, Tone.Mist, 'center'); P.word(p.value, lx, y + h - 18, 128, true, P.tint(p.tone, Tone.Ice), 'center');
  });
}

/** Places on a globe. Returns where each one that faces the owner stands, for pressing. */
export function globe(P: Pen, points: { id: string; label: string; lat: number; lon: number; tone: string }[], lines: { at: [number, number][]; tone: string }[], x: number, y: number, w: number, h: number, t: Turn, mouse: { x: number; y: number }): { id: string; x: number; y: number }[] {
  const r = Math.min(w, h) * .43 * t.k, cx = x + w / 2, cy = y + h / 2, m = mul(rotY(t.yaw), rotX(t.pitch), translation(cx, cy, 0)), q = Mo.Out(P.q), out: { id: string; x: number; y: number }[] = [];
  const on = (la: number, lo: number, k = 1): V3 => { const a = la * Math.PI / 180, b = lo * Math.PI / 180, c = Math.cos(a) * r * k; return transform({ x: Math.sin(b) * c, y: -Math.sin(a) * r * k, z: -Math.cos(b) * c }, m); };
  Ball(P, m, r, cx, cy, q, 1.25); let left = 260;
  for (const l of lines) { const step = Math.max(1, Math.floor(l.at.length / 90)), c = P.tint(l.tone, P.ink); for (let i = step; i < l.at.length && left-- > 0; i += step) { const a = on(...l.at[i - step], 1.01), b = on(...l.at[i], 1.01), f = Mo.Sat(.5 - (a.z + b.z) / r * .8); if (f > .03) P.line(a.x, a.y, b.x, b.y, 2, al(c, f * q), .3, Math.min(a.z, b.z)); } }
  const taken: [number, number][] = [];
  for (const p of points) {
    const v = on(p.lat, p.lon, 1.0), far = v.z > r * .12, c = P.tint(p.tone, P.ink); if (far) { P.dot(v.x, v.y, 1.6, al(c, .25 * q), 0, v.z); continue; }
    const top = on(p.lat, p.lon, 1.16); P.line(v.x, v.y, top.x, top.y, 1.3, al(c, .9 * q), .35, -r - 4); const hot = Math.hypot(mouse.x - top.x, mouse.y - top.y) < 13; P.dot(top.x, top.y, hot ? 5 : 3.4, al(c, q), .6, -r - 6); out.push({ id: p.id, x: top.x, y: top.y });
    if (!p.label || !hot && taken.some(o => Math.abs(o[0] - top.x) < 90 && Math.abs(o[1] - top.y) < 17)) continue; taken.push([top.x, top.y]); const side = top.x > cx + r * .5 && top.x + 130 > x + w; P.word(p.label, side ? top.x - 138 : top.x + 10, top.y - 9, 128, false, hot ? Tone.Ice : Tone.Mist, side ? 'right' : 'left');
  }
  return out;
}
/** The turn that brings these places to the front. */
export function facing(points: { lat: number; lon: number }[], lines: { at: [number, number][] }[]): Turn {
  const l = [...points.map(p => [p.lat, p.lon]), ...lines.flatMap(o => o.at)]; if (!l.length) return { yaw: 0, pitch: .3, k: 1 }; let X = 0, Y = 0, Z = 0; for (const [a, b] of l) { const la = a * Math.PI / 180, lo = b * Math.PI / 180; X += Math.cos(la) * Math.sin(lo); Y += Math.sin(la); Z += Math.cos(la) * Math.cos(lo); }
  const lon = Math.atan2(X, Z), lat = Math.atan2(Y, Math.hypot(X, Z)); return { yaw: lon, pitch: Math.max(-1.1, Math.min(1.1, lat)), k: 1 };
}
/** Far apart enough that a flat map would lie about it. */
export const wide = (points: { lat: number; lon: number }[]) => points.some((a, i) => points.slice(i + 1).some(b => { const p = project(a.lat, a.lon), q = project(b.lat, b.lon); return Math.hypot(p[0] - q[0], p[1] - q[1]) > .12; }));
