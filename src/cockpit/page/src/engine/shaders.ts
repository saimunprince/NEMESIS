// Fx.hlsl ported to GLSL ES 3.00, effect for effect, number for number.
// Colours are premultiplied. Units are pixels: x right, y down, z away from the viewer. z = 0 lands exactly on the pixel grid.
// HLSL "row_major" matrices with mul(v, M) are uploaded as-is, which GLSL reads as the transpose, so M^T * v gives the same result.

/** How many pieces with the same effect, shape and texture go to the graphics card in one call. WebGL2 promises room for 256 vectors. */
export const BATCH = 24;
export const VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec3 aP; layout(location = 1) in vec3 aN; layout(location = 2) in vec2 aT;
uniform mat4 uVp; uniform vec4 uP[${8 * BATCH}];     // for each instance: colour, a, b, c, then the world matrix
out vec3 vW; out vec3 vN; out vec2 vT; flat out vec4 vCol, vA, vB, vC;
void main() { int i = gl_InstanceID * 8; vCol = uP[i]; vA = uP[i + 1]; vB = uP[i + 2]; vC = uP[i + 3]; mat4 uWorld = mat4(uP[i + 4], uP[i + 5], uP[i + 6], uP[i + 7]); vec4 w = uWorld * vec4(aP, 1.0); gl_Position = uVp * w; vW = w.xyz; vN = mat3(uWorld) * aN; vT = aT; }
`;

const PRE = /* glsl */ `#version 300 es
precision highp float;
uniform vec4 uScr; uniform vec4 uMood;          // scr: w, h, time, scale   mood: advanced, sweep, original eye, eye distance
flat in vec4 vCol, vA, vB, vC;                   // colour, a, b, c of this instance
#define uCol vCol
#define uA vA
#define uB vB
#define uC vC
uniform float uHist[96];                         // the last 96 real sound levels, newest first
uniform sampler2D uTex;
uniform mat3 uTh; uniform mat3 uThI; uniform vec4 uThX;  // the theme: the cockpit blue -> the chosen accent, its inverse, x: high contrast
in vec3 vW; in vec3 vN; in vec2 vT;
out vec4 oc;
const float PI = 3.14159265, TAU = 6.2831853;
vec3 thc(vec3 c) { return max(uTh * c, 0.); }      // one of the cockpit's blues, in the chosen accent (identity for the cockpit blue)
#define ICE thc(vec3(.93, .97, 1.))
#define CYAN thc(vec3(.14, .58, 1.))
#define NAVY thc(vec3(.006, .045, .115))
const vec3 CRIM = vec3(1., .13, .15), GOLD = vec3(1., .64, .15);
float sat(float x) { return clamp(x, 0., 1.); }
vec3 sat3(vec3 x) { return clamp(x, 0., 1.); }
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y); }
float ease(float t) { t = sat(t); return t * t * (3. - 2. * t); }
vec3 accent() { return mix(CYAN, uMood.z > .5 ? GOLD : CRIM, uMood.x); }
`;

/** What a polished surface sees: a dark studio with two softboxes. */
const ENV = /* glsl */ `vec3 env(vec3 r) {
  float up = -r.y * .5 + .5; vec3 e = mix(vec3(.015, .020, .026), vec3(.11, .135, .155), up * up);
  float key = smoothstep(.78, .93, dot(r, normalize(vec3(-.52, -.70, -.49)))); e += key * vec3(.95, 1.0, 1.04) * 1.25;
  float rim = smoothstep(.10, 0., abs(r.x - .62)) * smoothstep(-.7, .1, -r.y); e += rim * accent() * .38;
  float run = smoothstep(.16, 0., abs(r.x * .8 + r.y * .6 - uMood.y)); e += run * vec3(1) * .9;
  return e;
}
`;

const METAL = /* glsl */ `
// ---- Machined titanium under two studio softboxes ----
${ENV}void main() {
  vec3 n = normalize(vN), v = normalize(vW - vec3(uScr.x * .5, uScr.y * .5, -uMood.w)); if (dot(n, v) > 0.) n = -n;
  float grain = (noise(vec2(vT.x * 3., vT.y * 240.)) - .5) * .06 * uA.w; vec3 r = reflect(v, normalize(n + vec3(grain, grain * .5, 0)));
  float f = .42 + .58 * pow(1. - sat(-dot(n, v)), 4.); vec3 k = uCol.rgb * (.30 + .5 * sat(dot(n, normalize(vec3(-.4, -.75, -.5))))) + env(r) * f * uA.y;
  if (uB.x > 0.) {
    vec2 q = vW.xy; float worn = noise(q * vec2(.9, .9)) * .5 + noise(q * .055) * .8 + noise(q * vec2(.012, .31)) * .5; float f2 = pow(1. - sat(-dot(n, v)), 2.); float side = sign(q.x - uScr.x * .5);
    float cold = pow(sat(dot(r, normalize(vec3(-.15 * side, -.80, -.58)))), 5.), warm = pow(sat(dot(r, normalize(vec3(.25 * side, .74, -.62)))), 7.), blue = pow(sat(dot(r, normalize(vec3(-.80 * side, .05, -.60)))), 4.);
    k = uCol.rgb * (.35 + .5 * worn) + (thc(vec3(.17, .22, .29)) * cold + mix(vec3(.21, .150, .105), vec3(.24, .09, .07), uMood.x) * warm + accent() * .24 * blue) * (.35 + .75 * worn) + accent() * .05 * f2;
    vec2 sx = abs(fract(q / vec2(157, 211) + .13) - .5); k *= 1. - .55 * smoothstep(.0045, .002, min(sx.x, sx.y * .74));
  }
  k += accent() * uA.z; float a = uA.x * uCol.a; oc = vec4(k * a, a);
}`;

const GLASS = /* glsl */ `
// ---- Holographic glass ----
// a: reveal, growth direction (0 left, 1 right, 2 down, 3 up), density, chamfer     b: w, h, thinning toward the far edge, front light     c: fill, outline
void main() {
  vec2 s = uB.xy, p = vT * s; float u = uA.y < .5 ? vT.x : uA.y < 1.5 ? 1. - vT.x : uA.y < 2.5 ? vT.y : 1. - vT.y; float len = uA.y < 1.5 ? s.x : s.y;
  vec2 q = abs(p - s * .5) - s * .5; float d = max(q.x, q.y); vec2 far_ = uA.y < .5 ? vec2(s.x, s.y) : uA.y < 1.5 ? vec2(0, s.y) : uA.y < 2.5 ? vec2(s.x, s.y) : vec2(s.x, 0);
  float cut = (uA.w - (abs(p.x - far_.x) + abs(p.y - far_.y))) * .7071; d = max(d, cut);
  if (s.y > 60.) { vec2 m = s * .5 - abs(p - s * .5); d = max(max(q.x, q.y), (uA.w - (m.x + m.y)) * .7071); }
  bool neo = uThX.y > .5; if (neo) { float R = min(s.y > 60. ? uA.w * .85 : uA.w + 2., min(s.x, s.y) * .5); vec2 k = q + R; d = length(max(k, 0.)) + min(max(k.x, k.y), 0.) - R; }   // 2077: a slab with round corners
  if (uA.z < .03 && d < -48.) discard;   // the thin sheet behind a window shows only at its edge; its middle lies under the window
  float w = max(fwidth(d), .7), in_ = smoothstep(w * .5, -w * .5, d); float front = (uA.x * 1.02 - u) * len; in_ *= smoothstep(0., 1.2, front);
  float thin = mix(1., mix(uB.z, 1., sat((uA.z - .70) / .2) * .8), ease((u - .35) / .65)); float dens = uA.z * thin; vec2 g = p / s;
  vec3 tint = (s.y > 60. ? mix(thc(vec3(.0015, .026, .058)), vec3(.052, .003, .008), uMood.x) : mix(thc(vec3(.004, .058, .135)), vec3(.120, .008, .018), uMood.x)) * mix(1.30, .80, g.y);
  dens = mix(dens, max(dens, .965), uThX.x * step(.3, uA.z));   // high contrast: the glass behind words is nearly solid
  vec4 o = vec4(tint * dens, dens); vec3 li = mix(accent(), ICE, .45);
  if (d > -200.) o.rgb += accent() * (exp(min(d, 0.) / 9.) * .13 + exp(min(d, 0.) / 46.) * .075) * sat(len / 120.);
  o = mix(o, neo ? vec4(accent() * mix(.80, .34, g.y), .90) : vec4(accent() * .62, .94), uC.x);
  if (neo) {
    // Light goes slowly round the slab and is caught where the edge faces it; the rim splits it a little, as thick glass does.
    vec2 nn = normalize((p - s * .5) / (s * .5) + 1e-4); float an = uScr.z * .16 + s.x * .01, face = dot(nn, vec2(cos(an), sin(an))), lit = pow(sat(face), 5.) + .55 * pow(sat(-face), 9.), top = sat(-nn.y); vec2 hd = vW.xy - uThX.zw; float hand = exp(-dot(hd, hd) / 36000.) * sat((uThX.y - .6) * 2.5); lit += hand * .85;
    vec3 split = .5 + .5 * cos(TAU * (vec3(0., .33, .67) + d * .11 + dot(g, vec2(.55, .35)) + uScr.z * .012)); bool big = s.y > 60.;
    float rim = smoothstep(w * 1.1, 0., abs(d + .8)), gain = uC.y > 0. ? uC.y * .75 : big ? .22 + .22 * top : .34;
    if (d > -34.) { o.rgb += mix(accent(), split, .55) * exp(min(d, 0.) / 7.) * (big ? .05 + .30 * lit : .05 + .10 * lit); o.rgb += ICE * smoothstep(w * 1.4, 0., abs(d + 6.)) * (big ? .05 + .20 * lit : 0.); }
    vec3 rc = mix(li, split * 1.25, .28 * float(big)); o.rgb = mix(o.rgb, rc * (1. + 1.7 * lit), rim * sat(gain + .75 * lit)); o.a = sat(o.a + rim * (gain + lit) * .8);
    if (big) {
      o.rgb += accent() * exp(-g.y * 3.2) * .045 * dens; vec2 c3 = fract(p / 14.) - .5; float wave = smoothstep(.16, 0., abs(fract(g.x * .35 + g.y * .5 - uScr.z * .022) - .5)); o.rgb += li * smoothstep(.10, .03, length(c3)) * (.012 + .085 * wave + .22 * hand) * dens; o.rgb += accent() * hand * .035 * dens;   // a fine field of points; a slow swell of light passes through it
      float glare = smoothstep(.07, 0., abs(g.x * .9 + g.y * .28 - .20)) + .5 * smoothstep(.025, 0., abs(g.x * .9 + g.y * .28 - .31)); o.rgb += li * glare * .022 * (1. - g.y);
    }
    o.rgb += accent() * (smoothstep(34., 0., front) * .45 + smoothstep(2.5, 0., front) * 1.6) * uB.w * step(0., front); oc = o * in_ * uCol.a; return;
  }
  if (d > -4. - w * 2.) {   // the outline, only where it can be: most of a window is its middle
  vec2 cn = s * .5 - abs(p - s * .5); float hot = s.y > 60. ? smoothstep(64., 20., cn.x + cn.y) + smoothstep(3., 0., p.y) * smoothstep(6., 0., abs(p.x - s.x * .30) - s.x * .09) * .8 + smoothstep(3., 0., s.y - p.y) * smoothstep(6., 0., abs(p.x - s.x * .74) - s.x * .07) * .8 : 0.;
  float edge = smoothstep(w * 1.2, 0., abs(d + .9)) * (uC.y > 0. ? uC.y : s.y > 60. ? .46 + .54 * sat(hot) : .72 * mix(1., .62, g.y)); li *= 1. + .9 * sat(hot); o.rgb = mix(o.rgb, li, edge); o.a = sat(o.a + edge * .8); }
  if (uB.y > 100.) { vec2 c2 = abs(fract(p / 9.) - .5); o.rgb += li * smoothstep(.40, .50, min(c2.x, c2.y)) * .030 * mix(1., .25, g.y); o.rgb += accent() * exp(-g.y * 6.) * .050; }
  float sheen = smoothstep(.30, 0., abs(g.x * .75 + g.y * .5 - .34 - uMood.y * .05)) * .035; o.rgb += li * sheen * thin;
  o.rgb += accent() * (smoothstep(34., 0., front) * .45 + smoothstep(2.5, 0., front) * 1.6) * uB.w * step(0., front);
  oc = o * in_ * uCol.a;
}`;

const TEXT = /* glsl */ `
// ---- Words ---- a: reveal, shadow, split, hot front     b: w, h in pixels
void main() {
  vec2 t = vT; float f = uA.x * 1.35 - t.x; float on = sat(f / .22); float lag = (1. - on) * (1. - on);
  if (uA.z > 0.) { float band = floor(t.y * 14.); float k = (hash(vec2(band, floor(uScr.z * 24.))) - .5) * uA.z; t.x += k * .10; }
  vec4 x = texture(uTex, t + vec2(0, lag * .10), -.6); if (uA.z > 0.) { x.r = texture(uTex, t + vec2(.006 * uA.z, 0)).r; x.b = texture(uTex, t - vec2(.006 * uA.z, 0)).b; }
  float sh = max(textureLod(uTex, t, 3.2).a, textureLod(uTex, t, 4.2).a * .9) * uA.y;
  vec3 b0 = uThI * uCol.rgb; vec3 hue = mix(uCol.rgb, vec3(1, .86, .84), uMood.x * sat((b0.b - b0.g) * 12.));
  vec4 o = x * vec4(hue, 1); o.rgb += x.a * accent() * smoothstep(.16, 0., abs(f - .06)) * uA.w * 1.6;
  sh = sat(sh * (1.1 + uThX.x)); o = o + vec4(NAVY * sh, sh) * (1. - o.a); oc = o * on * uCol.a;
}`;

const IMAGE = /* glsl */ `
// ---- Pictures: slices slide together, then the picture is whole ---- a: reveal, feather bottom, dim, slices    b: w, h, chamfer
void main() {
  vec2 t = vT, s = uB.xy; float n = uA.w, k = floor(t.y * n); float on = ease((uA.x * 1.6 - k / n * .6)); float side = mod(k, 2.) * 2. - 1.;
  t.x += side * pow(1. - on, 3.) * .35; float in_ = step(0., t.x) * step(t.x, 1.) * on;
  vec2 p = vT * s; vec2 q = abs(p - s * .5) - s * .5; float d = max(q.x, q.y); d = max(d, (uB.z - (p.x + p.y)) * .7071); in_ *= smoothstep(.8, -.8, d);
  vec4 px = texture(uTex, t); vec3 x = px.rgb; float g = dot(x, vec3(.30, .59, .11)); x = mix(x, g * thc(vec3(.74, .96, 1.22)), .42); x = x * uA.z;
  float a = in_ * smoothstep(0., uA.y, 1. - vT.y) * uCol.a; float seam = smoothstep(1.2, 0., abs(fract(t.y * n) - .5 - .5) * s.y / n) * (1. - on);
  oc = vec4(x + accent() * seam, max(px.a, seam)) * a;   // what is clear in the picture stays clear
}`;

const LINE = /* glsl */ `
// line  a: draw 0..1, glow, dash, taper    b: w, h
void main() {
  vec2 s = uB.xy, p = vT * s; float y = abs(p.y - s.y * .5), th = uB.z * .5; float w = max(fwidth(p.y), .6);
  float l = smoothstep(th + w * .5, th - w * .5, y) * step(vT.x, uA.x); if (uA.z > 0.) l *= step(fract(p.x / uA.z), .5); l *= mix(1., 1. - vT.x, uA.w);
  float g = exp(-y * y / (s.y * s.y * .045)) * uA.y * step(vT.x, uA.x) * mix(1., 1. - vT.x, uA.w); float a = l * uCol.a; oc = vec4(uCol.rgb * (a + g * uCol.a), sat(a + g * .25 * uCol.a));
}`;

const ARC = /* glsl */ `
// arc   a: radius, width, start, sweep (turns)    b: size, glow, tail, round    c: ticks, how far they have turned (turns)
void main() {
  vec2 p = (vT - .5) * uB.x; float r = length(p), th = atan(p.x, -p.y) / TAU; float k = fract(th - uA.z); if (uA.w < 0.) k = fract(-(th - uA.z)); float sw = abs(uA.w);
  float w = max(fwidth(r), .6), ring = smoothstep(uA.y * .5 + w * .5, uA.y * .5 - w * .5, abs(r - uA.x)); float edge = w / (TAU * max(r, 1.));
  float on = sw >= 1. ? 1. : smoothstep(sw + edge, sw - edge, k) * smoothstep(0., edge, k + edge * .5);
  if (uC.x > 0.) { float q = abs(fract((th - uC.y) * uC.x) - .5) / uC.x * TAU * r; on *= smoothstep(.5 + w, .5 - w * .2, (.5 / uC.x * TAU * r) - q); }
  on *= mix(1., sat(k / max(sw, .001)), uB.z); float past = sw >= 1. ? 0. : max(0., min(k - sw, 1. - k)) * TAU * r; float fall = uA.y * 1.1 + 2.5;
  float dr = r - uA.x;
  float g = exp(-(dr * dr + past * past) / (fall * fall)) * uB.y * (sw >= 1. ? on : mix(1., sat(k > sw + (1. - sw) * .5 ? 0. : k / max(sw, .001)), uB.z)) * ease((abs(dr) < fall * 3.) ? 1. : 0.);
  float a = ring * on * uCol.a; oc = vec4(uCol.rgb * (a + g * uCol.a), sat(a + g * .22 * uCol.a));
}`;

const POINTS = /* glsl */ `
void main() { vec2 p = vT * 2. - 1.; float r = dot(p, p); float g = exp(-r * 7.) * sat(1. - r); vec3 c = mix(uCol.rgb, mix(ICE, vec3(1., .80, .74), uMood.x), sat(vN.x * .75 + (vN.y > 2. ? .3 : 0.))); float k = g * vN.x * 1.7 * uCol.a; oc = vec4(c * k, k * .5); }`;

const ORB = /* glsl */ `
// Jarvis's orb: its finished picture (src/orb), laid over ours as light.   a.x: from where, in half sides, it fades towards its edge
// a.y: 0 lets each channel overflow by itself, as on Jarvis's screen (its cyan); 1 keeps the hue, for the other accents and the red.
// Its glow is already in it: PS_BRIGHT takes its light out again before our own bloom.
void main() {
  vec2 p = vT * 2. - 1.; vec3 c = texture(uTex, vec2(vT.x, 1. - vT.y)).rgb; c = mix(min(c, 1.), mix(min(c, 1.), c / max(1., max(c.r, max(c.g, c.b))), .5), uA.y) * smoothstep(1., uA.x, length(p)) * uCol.a; float m = max(c.r, max(c.g, c.b)); oc = vec4(c, m * .6);
}`;

const EARTH = /* glsl */ `
// ---- The Earth by day and by night (src/cockpit/earth.ts) ---- a: reveal, the sun's latitude and longitude (radians), sparkle's clock    b: w, h, top latitude, bottom latitude (degrees)
// c: height of one half of the texture and where the other begins, 0..1. City lights and the sun on the sea go past 1: the bloom takes them up.
void main() {
  vec2 t = vT; float f = uA.x * 1.35 - t.x, on = sat(f / .22); vec3 d = texture(uTex, vec2(t.x, t.y * uC.x), -.7).rgb; vec4 m = texture(uTex, vec2(t.x, uC.y + t.y * uC.x), -.7);
  float la = mix(uB.z, uB.w, t.y) * PI / 180., lo = (t.x * 2. - 1.) * PI, h = sin(la) * sin(uA.y) + cos(la) * cos(uA.y) * cos(lo - uA.z), day = smoothstep(-.12, .20, h), sea = m.g;
  vec3 c = d * day * (.48 + .86 * sqrt(max(h, 0.))); c += d * vec3(1.1, .56, .26) * exp(-h * h / .010) * .42;
  float wave = noise(vec2(t.x * 420., t.y * 170. + uA.w)) * .6 + noise(vec2(t.x * 160. - uA.w * .7, t.y * 90.)) * .4; c += vec3(1., .93, .78) * sea * day * (pow(max(h, 0.), 110.) * (.06 + .9 * wave * wave) + pow(max(h, 0.), 12.) * .05);
  c += vec3(.10, .20, .38) * day * (.05 + .10 * pow(1. - max(h, 0.), 3.));
  float dark = 1. - smoothstep(-.10, .06, h); c += (d * vec3(.10, .15, .26) + vec3(.002, .006, .016)) * (1. - day); c += vec3(1., .66, .30) * (m.r * .85 + m.r * m.r * 3.2) * dark;
  vec2 q = min(vT, 1. - vT) * uB.xy; float e = smoothstep(0., 7., min(q.x, q.y)); c += accent() * smoothstep(.16, 0., abs(f - .06)) * .9; oc = vec4(c, .96) * on * e * uCol.a;
}`;

const GLOW = /* glsl */ `
void main() { vec2 p = vT * 2. - 1.; float r = dot(p, p); float g = exp(-r * 5.) * sat(1. - r); oc = vec4(uCol.rgb * g * uCol.a, g * uCol.a * uA.x); }`;

const DISC = /* glsl */ `
void main() { vec2 p = (vT - .5) * uB.x; float r = length(p); float w = max(fwidth(r), .6); float m = smoothstep(uA.x + w * .5, uA.x - w * .5, r) * uCol.a; m *= mix(1., smoothstep(uA.x, uA.x * .2, r), uA.y); oc = vec4(uCol.rgb * m, m); }`;

const IRIS = /* glsl */ `
void main() { vec2 p = vT * 2. - 1.; float r = length(p); float a = smoothstep(.05, 0., abs(r - .8)) * uCol.a; oc = vec4(uCol.rgb * a, a); }`;

const SHADE = /* glsl */ `
// The dark rim the cockpit's light sits on. a.x: which edge of the screen (0 top, 1 bottom, 2 left, 3 right)
void main() { float u = uA.x < .5 ? vT.y : uA.x < 1.5 ? 1. - vT.y : uA.x < 2.5 ? vT.x : 1. - vT.x; float k = 1. - u; k = k * k * (3. - 2. * k) * uCol.a; oc = vec4(uCol.rgb * k, k); }`;

const VISOR = /* glsl */ `
// The world outside the visor: clear enough to work through in the middle, dark toward the rim. a: centre, rim
void main() { vec2 p = (vT * 2. - 1.) * vec2(1, .96); float d = length(p); float k = mix(uA.x, uA.y, smoothstep(.22, 1.12, d)) * uCol.a; vec3 t = uCol.rgb * (1. - .6 * smoothstep(.3, 1.1, d)); oc = vec4(t * k, k); }`;

const METER = /* glsl */ `
// A reading in cells of light. a: value, cells, presence     b: w, h
void main() {
  float x = vT.x * uA.y, f = abs(fract(x) - .5), w = max(fwidth(x), .001); float cell = smoothstep(.39 + w * .5, .39 - w * .5, f) * smoothstep(.5, .5 - 2. / uB.y, abs(vT.y - .5)); float lit = step(floor(x) + .5, uA.x * uA.y); float tip = exp(-abs(vT.x - uA.x) * 16.) * lit;
  vec3 k = mix(uCol.rgb * .55, mix(uCol.rgb, ICE, .35 + .5 * tip) * (1. + tip * .5), lit); float a = cell * mix(.30, 1., lit) * uA.z * uCol.a; oc = vec4(k * a, a);
}`;

const HOLO = /* glsl */ `
// Holograms: faces of thin light with bright edges.  a: 0 box / 1 floor grid / -1 clear glass, fill or columns, rows
${ENV}
void main() {
  if (uA.x < -.5) { vec3 n = normalize(vN), v = normalize(vW - vec3(uScr.x * .5, uScr.y * .5, -uMood.w)); if (dot(n, v) > 0.) n = -n; float f = pow(1. - sat(-dot(n, v)), 2.6); vec3 k = mix(uCol.rgb, ICE, .55) * f * .50 + env(reflect(v, n)) * (.10 + .55 * f); float a = sat(.05 + f * .42) * uCol.a; oc = vec4(k * uCol.a, a); return; }
  vec2 fw = max(fwidth(vT), 1e-4);
  if (uA.x > .5) { vec2 g = vT * uA.yz, gw = max(fwidth(g), 1e-4); vec2 d = abs(fract(g - .5) - .5) / gw; float l = sat(1.2 - min(d.x, d.y)); vec2 c = abs(vT - .5) * 2.; float fade = 1. - .6 * ease(max(c.x, c.y)); float a = (l * .60 + .07) * fade * uCol.a; oc = vec4(mix(uCol.rgb, ICE, .15) * a, a); return; }
  vec2 d = min(vT, 1. - vT) / fw; float e = sat(1.5 - min(d.x, d.y)); vec3 n = normalize(vN); float up = sat(-n.y), lit = .55 + .45 * abs(n.z) + .5 * up; float rise = mix(.35, 1., vT.y); if (up > .5) rise = 1.15;
  float scan = .86 + .14 * step(.5, fract(gl_FragCoord.y * .25)); float f = uA.y * rise * scan * (up > .5 ? 1.12 : mix(.62, 1., abs(n.z))); float a = sat(f + e * .50) * uCol.a; vec3 k = uCol.rgb * f * lit + mix(uCol.rgb, ICE, .35) * e * .52; oc = vec4(k * uCol.a, a);
}`;

const SOLID = /* glsl */ `
// Solid blocks of lit glass, with real depth: light from above, shade between neighbours, polished edges, and heat that climbs with the height.
// a: load 0..1, height in pixels, distance 0 near..1 far, 1 = its own colour instead of heat    b: the neighbour's height in front, at the side; mirrored
${ENV}
void main() {
  vec3 n = normalize(vN), v = normalize(vW - vec3(uScr.x * .5, uScr.y * .5, -uMood.w)); if (dot(n, v) > 0.) n = -n; bool top = -n.y > .62 && uB.z < .5; float y = top ? 1. : sat(vT.y), t = y * uA.x;
  vec3 c = mix(thc(vec3(.02, .13, .40)), thc(vec3(.04, .40, 1.)), smoothstep(0., .5, t)); c = mix(c, thc(vec3(.16, .72, 1.)), smoothstep(.42, .78, t)); c = mix(c, thc(vec3(.40, .84, 1.)), smoothstep(.78, 1., t)); 
  if (uMood.x > .001) { bool gold = uMood.z > .5; vec3 h = gold ? mix(vec3(.30, .12, .01), vec3(1., .50, .06), smoothstep(0., .5, t)) : mix(vec3(.30, .012, .02), vec3(1., .07, .09), smoothstep(0., .5, t));   // red with deep focus, gold with the original eye
    h = mix(h, gold ? vec3(1., .72, .26) : vec3(1., .26, .22), smoothstep(.42, .78, t)); h = mix(h, gold ? vec3(1., .90, .62) : vec3(1., .62, .54), smoothstep(.78, 1., t)); c = mix(c, h, uMood.x); }
  c = mix(c, uCol.rgb * mix(.35, 1., y), uA.w);
  // The edges are ground round: the surface turns there, so they catch the light instead of being drawn as lines.
  vec2 ex = dFdx(vT), ey = dFdy(vT); vec3 px3 = dFdx(vW), py3 = dFdy(vW); float dt = ex.x * ey.y - ex.y * ey.x; vec2 fw = max(fwidth(vT), 1e-4), e2 = min(vT, 1. - vT) / fw; float flat_ = step(1e-9, abs(dt)); vec3 n0 = n;
  if (flat_ > .5) { vec3 T = normalize((px3 * ey.y - py3 * ex.y) * sign(dt) + 1e-6), B = normalize((py3 * ex.x - px3 * ey.x) * sign(dt) + 1e-6); vec2 m = vec2(.17, top ? .17 : clamp(5. / max(uA.y, 1.), .02, .3));
    float l = smoothstep(m.x, 0., vT.x), r = smoothstep(m.x, 0., 1. - vT.x), d = top ? smoothstep(m.y, 0., vT.y) : 0., u = smoothstep(m.y, 0., 1. - vT.y); n = normalize(n + (T * (r - l) + B * (u - d)) * .85); }
  float px = y * uA.y, near = abs(n0.z) > abs(n0.x) ? uB.x : uB.y, shade = top ? 1. : mix(.16, 1., smoothstep(near - 6., near + 24., px)) * mix(.42, 1., smoothstep(0., 30., px));      // what stands beside it keeps the light away
  vec3 L = normalize(vec3(-.45, -.80, -.40)), H = normalize(L - v); float key = sat(dot(n, L)), fres = pow(1. - sat(-dot(n, v)), 4.), grey = dot(c, vec3(.30, .55, .15));
  vec3 body = mix(c, vec3(grey), mix(mix(.36, .22, t), .10, uA.w));                                                                                                                              // smoked glass: the colour is in it, not painted on it
  vec3 k = body * (.13 + .52 * key + .10 * sat(-n.z)) * shade; float lamp = top ? (.26 + .40 * t + .22 * uA.w) * (1.15 - .75 * smoothstep(.05, .5, length(vT - .5))) : exp(-(1. - y) * max(uA.y, 1.) / (7. + 16. * t)) * (.34 + .46 * t + .20 * uA.w); k += mix(vec3(grey), c, mix(.78 + .22 * t, 1., uA.w)) * lamp * mix(.6, 1., shade);      // a lamp under the cap; its light soaks a little way down
  k += pow(sat(dot(n, H)), 46.) * mix(vec3(.85, .93, 1.), vec3(1., .93, .86), uMood.x) * (top ? .34 : .55) * shade; k += env(reflect(v, n)) * (.07 + .72 * fres) * (top ? 1. : shade);
  if (flat_ > .5) { float e = sat(1.4 - min(e2.x, e2.y)); k += mix(c, vec3(1.), .25) * e * (top ? .20 : .07 * shade); } k *= .965 + .07 * fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453);
  k = mix(k, mix(NAVY, vec3(.09, .008, .012), uMood.x) * .9, uA.z * .62); float a = uCol.a; if (uB.z > .5) a *= pow(1. - y, 3.) * .42; oc = vec4(k * a, a);
}`;

const FLARE = /* glsl */ `
// A streak of light across the eye. a: core thickness 0..1, skew
void main() { vec2 p = vT * 2. - 1.; p.y += p.x * p.x * uA.y; float x = abs(p.x), th = uA.x * pow(sat(1. - x), 1.6) + .001; float g = exp(-p.y * p.y / (th * th)) * sat(1. - x), h = exp(-p.y * p.y / (th * th * .05)) * sat(1. - x * 1.15); vec3 k = uCol.rgb * g * .55 + mix(uCol.rgb, vec3(1), .7) * h; oc = vec4(k * uCol.a, sat(g * .5 + h) * uCol.a); }`;

const VOICE = /* glsl */ `
// The voice: every bar is a moment of real sound, newest at the bottom, rising up both sides as it ages.
// a: inner radius, reach, owner(1)/the cockpit(0), presence    b.x: size
void main() {
  vec2 p = (vT - .5) * uB.x; float r = length(p), th = atan(p.x, p.y); float N = 96.; float s = (th / TAU + .5) * N * 2. / 2.; float id = floor(s), fr = abs(fract(s) - .5); float age = abs(id + .5 - N * .5);
  int n = int(min(95., age * 1.9)); float lv = uHist[n]; float len = 1.5 + lv * uA.y; float w = max(fwidth(r), .6);
  float arc = TAU * r / N; float bar = smoothstep(1.25 + w * .5, 1.25 - w * .5, fr * arc) * smoothstep(uA.x - w, uA.x, r) * smoothstep(uA.x + len + w, uA.x + len, r); float fade = 1. - age / (N * .5);
  vec3 k = mix(ICE, accent(), .25 + .6 * uA.z); float a = bar * (.20 + .80 * fade) * uA.w; oc = vec4(k * a * (1. + lv * .7), a);
}`;

const FLOW = /* glsl */ `
// Traffic both ways: what comes in stands above the middle line, what goes out hangs below it. One draw for both curves.
// a: presence, how far the newest value has slid in (0..1), the middle line's place (0..1), the first value there is    b: w, h, 1 when both rise from a floor of their own (two shares)    c: the outgoing colour
float at(int i, int o) { return uHist[clamp(i, 0, 47) + o]; }
float curve(float x, int o) { float f = floor(x), t = x - f; int i = int(f); float a = at(i - 1, o), b = at(i, o), c = at(i + 1, o), d = at(i + 2, o);
  float m0 = (b - a) * (c - b) > 0. ? (c - a) * .5 : 0., m1 = (c - b) * (d - c) > 0. ? (d - b) * .5 : 0.; float t2 = t * t, t3 = t2 * t;
  return max(0., (2. * t3 - 3. * t2 + 1.) * b + (t3 - 2. * t2 + t) * m0 + (3. * t2 - 2. * t3) * c + (t3 - t2) * m1); }
void main() {
  vec2 s = uB.xy, p = vT * s; float mid = s.y * uA.z; bool up = p.y < mid; int o = up ? 0 : 48; bool own = !up && uB.z > .5; float reach = (up ? mid : s.y - mid) - (own ? 16. : 7.);
  float st = 46. / s.x, x = 47. - (1. - uA.y) - (1. - vT.x) * 46., v = curve(x, o); float slope = (curve(x + st, o) - curve(x - st, o)) * .5 * reach;
  float y = own ? s.y - 7. - p.y : abs(p.y - mid), top = v * reach, w = max(fwidth(p.y), .6), d = (y - top) / sqrt(1. + slope * slope);
  vec3 k = up ? uCol.rgb : uC.rgb; float old = .30 + .70 * smoothstep(0., .55, vT.x), edge = smoothstep(0., .05, vT.x) * smoothstep(uA.w, uA.w + 1., x + .5);
  float line = smoothstep(1. + w * .5, 1. - w * .5, abs(d)), far_ = max(abs(d), abs(y - top) * .3), glow = exp(-far_ * far_ / 24.) * .40;
  float in_ = step(0., y) * smoothstep(w * .5, -w * .5, y - top), body = in_ * (.05 + .42 * pow(sat(y / max(top, 1.)), 1.6)) * (.72 + .28 * step(.5, fract(p.x / 4.)));
  float a = sat(line + body * .8) * old * edge * uA.x * uCol.a; vec3 c = mix(k, ICE, line * .45); oc = vec4(c * a + k * glow * old * edge * uA.x * uCol.a, sat(a + glow * .3 * old * edge * uA.x * uCol.a));
}`;

/** In the same order as the Fx enum. */
export const FX_SOURCES: Record<string, string> = {
  Metal: METAL, Glass: GLASS, Text: TEXT, Image: IMAGE, Line: LINE, Arc: ARC, Glow: GLOW, Disc: DISC, Iris: IRIS, Flare: FLARE, Voice: VOICE, Shade: SHADE, Meter: METER, Holo: HOLO, Visor: VISOR, Solid: SOLID, Points: POINTS, Orb: ORB, Flow: FLOW, Earth: EARTH,
};
/** The globe's points: each vertex knows its point's place on the unit ball and one corner of its quad, which is laid flat to the viewer. */
export const VS_POINTS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec3 aP; layout(location = 1) in vec3 aN; layout(location = 2) in vec2 aT;
uniform mat4 uVp; uniform vec4 uP[8];
out vec3 vW; out vec3 vN; out vec2 vT; flat out vec4 vCol, vA, vB, vC;
// a: time, loudness, work, running angle    b: built, disc, size, voice    c: 1 its own voice, flash, centre x, y
void main() {
  vec4 a = uP[1], b = uP[2], c = uP[3]; vCol = uP[0]; vA = a; vB = b; vC = c; float seed = aN.x, kind = aN.y; vec3 p = aP; float t = a.x;
  float wind = a.w * a.z * (kind > .5 ? .0 : .6 + .5 * floor((p.y + 1.) * 4.) * (mod(floor((p.y + 1.) * 4.), 2.) * 2. - 1.) * .35); float cs = cos(wind), sn = sin(wind); p.xz = mat2(cs, sn, -sn, cs) * p.xz;
  float soft = sin(p.y * 5. + t * .9 + seed * 2.) * sin(p.x * 4. - t * .7) * .035; float pole = acos(clamp(c.x > .5 ? p.y : p.x, -1., 1.));
  float wave = a.y * (.16 * sin(pole * 9. - t * 11.) + .22 * fract(seed * 13.7) * fract(seed * 5.1)); float rad = (kind > .5 ? 1.13 : 1.) + soft + wave + c.y * .25 * seed;
  p *= kind > 1.5 ? 1. : rad;
  float dr = .62 + 1.02 * pow(fract(seed * 3.77), .8), ang = floor(seed * 3.) * 2.0944 + dr * 3.1 + (fract(seed * 17.3) - .5) * 1.5 - t * .55 / (dr + .4); vec3 disc = vec3(cos(ang) * dr, (fract(seed * 9.1) - .5) * .07, sin(ang) * dr); p = mix(p, disc, kind > .5 ? b.y * .85 : b.y);
  float on = clamp(b.x * 1.9 - seed * .8, 0., 1.); on = 1. - pow(1. - on, 3.); p *= mix(3.4 + seed * 2., 1., on);
  mat4 uWorld = mat4(uP[4], uP[5], uP[6], uP[7]); vec4 w = uWorld * vec4(p, 1.0); float R = length(uWorld[0].xyz) + .001; float back = clamp(w.z / R * .5 + .5, 0., 1.);
  float size = aN.z * b.z * mix(1.25, .75, back) * (1. + a.y * .5); w.xy += (aT - .5) * size * 3.;
  gl_Position = uVp * w; vW = w.xyz; vN = vec3(mix(1., .16, smoothstep(.15, .9, back)) * on * (kind > .5 ? .62 * (1. - b.y) : (.55 + .45 * sin(t * (.6 + seed) + seed * 40.)) * (1. + b.y * .5)) * (kind > 1.5 ? .8 : 1.), aN.z, kind); vT = aT;
}
`;
export const fragment = (body: string) => PRE + body;

// ---- Lens: bloom and the final write. Full-screen triangles in GL's own orientation. ----
export const VS_FULL = /* glsl */ `#version 300 es
out vec2 vT;
void main() { vec2 t = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.); vT = t; gl_Position = vec4(t * 2. - 1., 0, 1); }
`;
const POST = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform sampler2D uTex2; uniform vec4 uA; uniform vec4 uB; uniform vec4 uScr;
in vec2 vT; out vec4 oc;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
`;
/** a: the orb's middle and half side (design pixels) and its fade; half side 0 when there is none. b: the part of the stage drawn: x, y, w, h. Its texture is uTex2. */
export const PS_BRIGHT = POST + `void main() { vec4 x = texture(uTex, vT); if (uA.z > 0.) { vec2 p = (uB.xy + vec2(vT.x, 1. - vT.y) * uB.zw - uA.xy) / uA.z; float r = length(p); if (r < 1.) x.rgb = max(x.rgb - min(texture(uTex2, vec2(.5 + p.x * .5, .5 - p.y * .5)).rgb, 1.) * smoothstep(1., uA.w, r) * 1.15, 0.); } float m = max(x.r, max(x.g, x.b)); oc = vec4(x.rgb * clamp((m - .72) / .5, 0., 1.), 0); }`;
export const PS_DOWN = POST + `void main() { vec2 d = uB.xy; vec4 s = texture(uTex, vT) * 4.; s += texture(uTex, vT + d * vec2(-1, -1)) + texture(uTex, vT + d * vec2(1, -1)) + texture(uTex, vT + d * vec2(-1, 1)) + texture(uTex, vT + d); oc = s / 8.; }`;
export const PS_UP = POST + `void main() { vec2 d = uB.xy * .75; oc = (texture(uTex, vT + d * vec2(-1, -1)) + texture(uTex, vT + d * vec2(1, -1)) + texture(uTex, vT + d * vec2(-1, 1)) + texture(uTex, vT + d)) * .25 * uA.x; }`;
// HDR to screen: light above the knee is pressed together by its brightest channel, so a strong amber stays amber instead of
// clipping to white. White itself comes out whiter than before (.97), and blinding light still pales, as a camera's would.
export const PS_FINAL = POST + `vec3 tone(vec3 c) {
  float p = max(c.r, max(c.g, c.b)); if (p <= .82) return c;
  vec3 each = min(c, .82) + .18 * (1. - exp(-max(c - .82, 0.) / .10));                       // channel by channel: hot light pales
  vec3 hue = c * ((.82 + .18 * (1. - exp(-(p - .82) / .10))) / p);                          // by brightness: the colour is kept
  return mix(hue, each, .35 + .45 * smoothstep(2., 6., p));
}
void main() {
  vec4 x = texelFetch(uTex, ivec2(gl_FragCoord.xy), 0); vec3 g = texture(uTex2, vT).rgb; x.rgb += g * uA.x; x.rgb = tone(x.rgb);
  float dither = (hash(gl_FragCoord.xy + fract(uScr.z)) - .5) / 255.; x.rgb += dither * step(.004, x.a); x.a = clamp(x.a, 0., 1.); oc = x;
}`;
