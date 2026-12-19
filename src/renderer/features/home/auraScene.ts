/**
 * The aura: the orb drawn as a breathing cloud of light, for a character whose look asks for it
 * (services/orbLook.ts: the female characters by default). It is the same Orb as orbScene.ts's,
 * with the same state, level, rest, assembly, pictures and place on screen, drawn another way:
 * thousands of soft points on a sphere, moved by a slow field of noise.
 *   idle        a slow breath, and waves drifting over the surface
 *   listening   the side that faces you sinks in a little, as if she leans in to hear
 *   speaking    ripples run out from the middle of the face with her voice, and thin rings of light
 *               leave the edge on her stressed words; the sphere stays round
 *   listening   the side that faces you leans in, ripples run inward, and rings of light draw in
 *   thinking    the waves wind into bands and turn faster, and a band of light sweeps up and down (hmm…)
 *   at rest     she hums: a slow breath that swells the cloud and its light
 *   put together the cloud gathers in from round itself and settles with a small zoom
 *   a pulse     a band of light runs from pole to pole (a finished turn; her voice)
 * Written for this app: the noise is a plain hashed value noise, the points a soft core and halo.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { CoreState } from '../../state/coreState';
import type { AuraPalettes } from '../../services/orbLook';
import { AGENT_SLOTS, COMPACT_BUDGET, MEMORY_NODES, MOTION, ORB_BUDGETS, ORB_CAMERA, ORB_SHELLS, compactDpr, orbFraming, stepPace, type Orb, type OrbOptions } from './orbScene';
import { createShelf } from './orbitShelf';

export interface AuraOptions extends Omit<OrbOptions, 'palettes'> {
  palettes: AuraPalettes;
}

/** Points in the cloud for each quality, and for the small orb's 148 px box. Few enough that each
 * one reads as a bead of light on a lattice, not as grain. */
export const AURA_POINTS = { cinematic: 4200, balanced: 3200, lightweight: 2000, compact: 1300 } as const;
/** Faint far stars round the cloud for each quality (none in the small box). */
export const AURA_DUST = { cinematic: 700, balanced: 450, lightweight: 200 } as const;

/** The cloud's radius: inside the holo orb's shell, so the glow reaches about where its lines were. */
const RADIUS = 1.78;
/** The pulse bands that can run at once. */
const PULSES = 3;

/** A point's size in scene units for a cloud of `count` points: fewer points, larger, so the surface stays whole. */
export function auraPointSize(count: number, compact = false): number {
  // About three quarters of the size that would close the surface: the lattice shows between the beads.
  const base = 0.027 * Math.sqrt(9000 / Math.max(1, count));
  return compact ? base * 1.25 : base;
}

/** Directions spread evenly over a sphere (a Fibonacci lattice), x y z for each of `count`. */
export function sphereDirections(count: number): Float32Array {
  const out = new Float32Array(count * 3);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - ((i + 0.5) / count) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * golden;
    out[i * 3] = Math.cos(a) * r;
    out[i * 3 + 1] = y;
    out[i * 3 + 2] = Math.sin(a) * r;
  }
  return out;
}

const NOISE = /* glsl */ `
float hash3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float vnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float a = mix(hash3(i), hash3(i + vec3(1.0, 0.0, 0.0)), u.x);
  float b = mix(hash3(i + vec3(0.0, 1.0, 0.0)), hash3(i + vec3(1.0, 1.0, 0.0)), u.x);
  float c = mix(hash3(i + vec3(0.0, 0.0, 1.0)), hash3(i + vec3(1.0, 0.0, 1.0)), u.x);
  float d = mix(hash3(i + vec3(0.0, 1.0, 1.0)), hash3(i + vec3(1.0, 1.0, 1.0)), u.x);
  return mix(mix(a, b, u.y), mix(c, d, u.y), u.z);
}
`;

const CLOUD_VERTEX = /* glsl */ `
attribute vec3 aDir;
attribute vec3 aFrom;
attribute vec2 aSeed;
uniform float uFlow;
uniform float uTime;
uniform float uLevel;
uniform float uBreath;
uniform float uListen;
uniform float uSpeak;
uniform vec3 uVoiceDir;
uniform float uVoiceFocus;
uniform float uThink;
uniform float uAsm;
uniform float uStill;
uniform vec3 uEar;
uniform vec3 uPulse;
uniform float uRadius;
uniform float uSize;
uniform float uPx;
uniform float uGlow;
uniform vec3 uEquator;
uniform vec3 uPole;
uniform vec3 uAccent;
varying vec3 vColor;
varying float vAlpha;
${NOISE}
// Thinking: the surface turns round the axis by an amount that changes with height, so the waves wind into bands.
vec3 wind(vec3 d, float amount) {
  float a = amount * sin(d.y * 3.2 + uFlow * 0.9);
  float c = cos(a);
  float s = sin(a);
  return vec3(c * d.x - s * d.z, d.y, s * d.x + c * d.z);
}
void main() {
  vec3 dir = normalize(wind(aDir, uThink * 0.55));
  float wave = vnoise(dir * 1.7 + vec3(0.0, uFlow * 0.32, uFlow * 0.21)) * 0.65
             + vnoise(dir * 3.6 - vec3(uFlow * 0.45)) * 0.35 - 0.5;
  // At rest she hums: a slow, visible breath, gone while she listens, thinks or speaks.
  float idle = (1.0 - uThink) * (1.0 - uListen) * (1.0 - clamp(uLevel * 3.0, 0.0, 1.0));
  float r = uRadius * (1.0 + (0.02 + 0.025 * idle) * uBreath + uLevel * 0.05) + wave * (0.1 + uLevel * 0.06 + uThink * 0.05);
  // Voice ripples, centred on the side that faces you: outward while she speaks, inward while she
  // listens, stronger with the voice. Small in height, so the sphere stays round; the light does the rest.
  float face = acos(clamp(dot(dir, uEar), -1.0, 1.0));
  float front = smoothstep(2.3, 0.2, face);
  float said = sin(face * 8.0 - uTime * 5.5);
  float heard = sin(face * 8.0 + uTime * 3.4);
  float aSaid = uSpeak * (0.2 + uLevel * 1.3) * front;
  float aHeard = uListen * (0.3 + uLevel * 1.1) * front;
  r += (said * aSaid + heard * aHeard) * 0.022;
  float crest = pow(0.5 + 0.5 * said, 6.0) * aSaid + pow(0.5 + 0.5 * heard, 6.0) * aHeard;

  // Leaning in to listen: the side towards the camera sinks a little.
  float ear = smoothstep(0.35, 1.0, dot(dir, uEar)) * uListen;
  r -= ear * 0.18;


  // A pulse: a band of light from the top pole to the bottom one.
  float lat = acos(clamp(dir.y, -1.0, 1.0)) / 3.14159265;
  float band = 0.0;
  for (int k = 0; k < ${PULSES}; k++) {
    float age = uPulse[k];
    if (age < 1.0) band += exp(-pow((lat - age) * 9.0, 2.0)) * (1.0 - age);
  }
  r += band * 0.05;

  // Putting it together: each point flies in from where it lay scattered, a little after or before the others.
  float k = clamp(uAsm * 1.35 - aSeed.x * 0.35, 0.0, 1.0);
  k = k * k * (3.0 - 2.0 * k);
  vec3 pos = mix(aFrom, dir * r, k);
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;

  // Silk: thin bright threads that wind round the surface and drift with the waves.
  float thread = sin((dir.y * 2.4 + vnoise(dir * 2.2 + vec3(uFlow * 0.5)) * 2.2 + uFlow * 0.55) * 3.14159265);
  float silk = pow(1.0 - abs(thread), 10.0) * (1.0 - uStill * 0.5);

  // Seen edge-on the surface glows: the light gathers at the rim, so the cloud reads as a lit bubble.
  vec3 n = normalize((modelViewMatrix * vec4(dir, 0.0)).xyz);
  float rim = pow(1.0 - abs(n.z), 2.2);

  vec3 colour = mix(uEquator, uPole, smoothstep(0.15, 0.95, abs(dir.y)));
  float lift = clamp(wave * 1.6 + 0.2, 0.0, 1.0);
  // Thinking (hmm…): a soft band of light sweeps slowly up and down the cloud.
  float hmm = uThink * exp(-pow((dir.y - sin(uTime * 1.3) * 0.85) * 4.5, 2.0));
  colour = mix(colour, uAccent, clamp(lift * 0.3 + silk * 0.55 + rim * 0.25 + ear * 0.6 + band * 0.5 + hmm * 0.85 + crest * 0.8, 0.0, 1.0));
  // The voice light: the side of the cloud that faces a slowly wandering point catches a bright,
  // near-white light that flares on each syllable and lets go at once; the rest stays calm.
  float spot = smoothstep(-0.1, 1.0, dot(dir, uVoiceDir));
  spot = spot * spot * uVoiceFocus;
  colour = mix(colour, mix(uAccent, vec3(1.0), 0.55), clamp(spot * 0.75, 0.0, 1.0));
  vColor = colour;

  // The far side is dimmer, so the cloud reads as a sphere and not a disc.
  float centreZ = (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).z;
  float near = clamp((mv.z - centreZ) / uRadius * 0.5 + 0.5, 0.0, 1.0);
  float light = 0.28 + 1.1 * rim + 1.3 * silk;
  vAlpha = uGlow * (0.3 + 0.7 * near) * light * (0.5 + 0.5 * k) * (1.0 + band * 0.7 + ear * 0.6 + hmm * 1.6 + crest * 1.5 + spot * 2.6) * (1.0 + 0.2 * idle * uBreath);

  float size = uSize * (0.85 + 0.3 * aSeed.y) * (1.0 + silk * 0.5 + band * 0.5 + hmm * 0.4 + crest * 0.45 + spot * 0.35 + uLevel * 0.12);
  gl_PointSize = size * uPx / -mv.z;
}
`;

const POINT_FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  // A bead: a bright, clearly edged centre in a thin soft rim.
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  float core = smoothstep(0.62, 0.18, d);
  float halo = (1.0 - d) * (1.0 - d) * 0.35;
  gl_FragColor = vec4(vColor * (core * 1.35 + halo), (core + halo) * vAlpha);
}
`;

// The memory constellation: up to MEMORY_NODES faint points on a wider shell, lit one by one.
const MEMORY_VERTEX = /* glsl */ `
attribute float aIndex;
uniform float uShown;
uniform float uTime;
uniform float uPx;
uniform float uWhole;
varying float vAlpha;
varying vec3 vColor;
uniform vec3 uColour;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float on = clamp(uShown - aIndex, 0.0, 1.0);
  vAlpha = on * uWhole * (0.45 + 0.35 * sin(uTime * 1.3 + aIndex * 2.1));
  vColor = uColour;
  gl_PointSize = 0.07 * uPx / -mv.z;
}
`;

/** Where the ring of ringTexture lies, as a part of the picture's half-width. */
const RING_AT = 0.62;
/** Voice rings in flight at most. */
const VOICE_RINGS = 4;

/** A ring of light, white, at RING_AT of the radius, `width` thick (a part of the radius) and soft on both sides. */
function ringTexture(width: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d');
  if (g) {
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(Math.max(0, RING_AT - width * 1.4), 'rgba(255,255,255,0)');
    grad.addColorStop(RING_AT - width * 0.35, 'rgba(255,255,255,0.55)');
    grad.addColorStop(RING_AT, 'rgba(255,255,255,1)');
    grad.addColorStop(Math.min(1, RING_AT + width * 0.6), 'rgba(255,255,255,0.35)');
    grad.addColorStop(Math.min(1, RING_AT + width * 2.2), 'rgba(255,255,255,0)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** A soft round glow, white, for the sprites (the inner light, the halo, the satellites). */
function glowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d');
  if (g) {
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.25, 'rgba(255,255,255,0.55)');
    grad.addColorStop(0.6, 'rgba(255,255,255,0.12)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const LISTENING: ReadonlySet<CoreState> = new Set(['listening', 'transcribing']);
const THINKING: Partial<Record<CoreState, number>> = { thinking: 1, tool: 0.6, memory: 0.5, vision: 0.6 };

export function createAura(container: HTMLElement, options: AuraOptions): Orb {
  const compact = options.compact === true;
  const q = compact ? COMPACT_BUDGET : ORB_BUDGETS[options.quality];
  const light = options.quality === 'lightweight';
  const count = compact ? AURA_POINTS.compact : AURA_POINTS[options.quality];
  const w = Math.max(1, container.clientWidth);
  const h = Math.max(1, container.clientHeight);
  const palettes = options.palettes;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(ORB_CAMERA.fov, w / h, 0.1, 500);
  const HOME = new THREE.Vector3(0, ORB_CAMERA.y, 7.9);
  camera.position.copy(HOME);
  // No antialiasing: the points are soft already, and with the glow the picture goes through the composer.
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: light ? 'low-power' : 'high-performance' });
  renderer.setSize(w, h);
  renderer.setPixelRatio(
    compact ? compactDpr(options.maxDpr) : Math.min(window.devicePixelRatio || 1, q.dpr, options.maxDpr && options.maxDpr > 0 ? options.maxDpr : q.dpr),
  );
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.9;
  renderer.sortObjects = false;
  container.appendChild(renderer.domElement);

  let composer: EffectComposer | null = null;
  let bloom: UnrealBloomPass | null = null;
  if (q.bloom) {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    bloom = compact ? new UnrealBloomPass(new THREE.Vector2(w, h), 0.6, 0.3, 0.15) : new UnrealBloomPass(new THREE.Vector2(w, h), 0.85, 0.55, 0.12);
    composer.addPass(bloom);
  }

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.05;
  controls.enablePan = false;
  controls.minDistance = 1.2;
  controls.maxDistance = 30;
  controls.zoomSpeed = 1.2;
  if (compact) controls.enableZoom = false;

  const root = new THREE.Group();
  scene.add(root);

  // ── the cloud ──
  const rnd = Math.random;
  const dirs = sphereDirections(count);
  const from = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    // Scattered round the sphere, not across the screen: a loose shell of dust about its own centre,
    // each point a little off its own direction, so the gathering reads as the cloud drawing in on itself.
    const jx = dirs[i * 3] + (rnd() - 0.5) * 0.9;
    const jy = dirs[i * 3 + 1] + (rnd() - 0.5) * 0.9;
    const jz = dirs[i * 3 + 2] + (rnd() - 0.5) * 0.9;
    const far = (RADIUS * (1.3 + 0.9 * Math.pow(rnd(), 0.7))) / (Math.hypot(jx, jy, jz) || 1);
    from[i * 3] = jx * far;
    from[i * 3 + 1] = jy * far;
    from[i * 3 + 2] = jz * far;
    seeds[i * 2] = rnd();
    seeds[i * 2 + 1] = rnd();
  }
  const geometry = new THREE.BufferGeometry();
  // three.js needs a position to size the bounds; the shader places each point itself.
  geometry.setAttribute('position', new THREE.BufferAttribute(dirs, 3));
  geometry.setAttribute('aDir', new THREE.BufferAttribute(dirs, 3));
  geometry.setAttribute('aFrom', new THREE.BufferAttribute(from, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 2));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 12);
  const start = palettes.idle;
  const uniforms = {
    uFlow: { value: 0 },
    uTime: { value: 0 },
    uLevel: { value: 0 },
    uBreath: { value: 0 },
    uListen: { value: 0 },
    uSpeak: { value: 0 },
    uVoiceDir: { value: new THREE.Vector3(0, 0, 1) },
    uVoiceFocus: { value: 0 },
    uThink: { value: 0 },
    uAsm: { value: options.assemble ?? 1 },
    uStill: { value: 0 },
    uEar: { value: new THREE.Vector3(0, 0, 1) },
    uPulse: { value: new THREE.Vector3(1, 1, 1) },
    uRadius: { value: RADIUS },
    uSize: { value: auraPointSize(count, compact) },
    uPx: { value: 1 },
    uGlow: { value: start.glow },
    uEquator: { value: new THREE.Color(start.equator) },
    uPole: { value: new THREE.Color(start.pole) },
    uAccent: { value: new THREE.Color(start.accent) },
  };
  const cloudMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: CLOUD_VERTEX,
    fragmentShader: POINT_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  root.add(new THREE.Points(geometry, cloudMat));

  // ── the light inside, and a faint halo round it ──
  const glow = glowTexture();
  const inner = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: start.pole, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }));
  inner.scale.setScalar(RADIUS * 2.3);
  scene.add(inner);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: start.equator, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false }));
  halo.scale.setScalar(RADIUS * 4.4);
  scene.add(halo);
  // A corona: light gathered just round the edge, so the cloud glows against the dark.
  const coronaMap = ringTexture(0.12);
  const corona = new THREE.Sprite(new THREE.SpriteMaterial({ map: coronaMap, color: start.equator, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false }));
  corona.scale.setScalar((RADIUS * 2.06) / RING_AT);
  scene.add(corona);
  // Voice rings: thin rings of light that leave the edge as she speaks, or draw in as she listens.
  const ringMap = ringTexture(0.03);
  const rings = Array.from({ length: VOICE_RINGS }, () => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: ringMap, color: start.accent, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    sprite.visible = false;
    scene.add(sprite);
    return { sprite, t: 1, out: true, peak: 0 };
  });
  let ringClock = 0;

  // ── far stars: a faint depth behind and round the cloud (not in the small orb) ──
  let dust: THREE.Points | null = null;
  if (!compact) {
    const n = AURA_DUST[options.quality];
    const spots = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const [x, y, z] = [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1];
      const len = Math.hypot(x, y, z) || 1;
      const r = 5 + rnd() * 9;
      spots[i * 3] = (x / len) * r;
      spots[i * 3 + 1] = (y / len) * r * 0.7;
      spots[i * 3 + 2] = (z / len) * r;
    }
    const dustGeometry = new THREE.BufferGeometry();
    dustGeometry.setAttribute('position', new THREE.BufferAttribute(spots, 3));
    dust = new THREE.Points(
      dustGeometry,
      new THREE.PointsMaterial({ size: 0.05, map: glow, color: start.accent, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    scene.add(dust);
  }

  // ── satellites: one per tool call in flight (not in the small orb) ──
  const agentGroup = new THREE.Group();
  root.add(agentGroup);
  const agents = Array.from({ length: compact ? 0 : AGENT_SLOTS }, (_, i) => {
    const material = new THREE.SpriteMaterial({ map: glow, color: start.accent, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    const sprite = new THREE.Sprite(material);
    sprite.scale.setScalar(0.32);
    agentGroup.add(sprite);
    return { sprite, material, on: 0, target: 0, phase: (i / AGENT_SLOTS) * Math.PI * 2, tilt: ((i % 3) - 1) * 0.55 };
  });

  // ── memories: a faint constellation round the cloud (not in the small orb) ──
  const memPositions = new Float32Array(MEMORY_NODES * 3);
  const memIndex = new Float32Array(MEMORY_NODES);
  // Every other direction of a lattice twice as fine, so the nodes do not line up with the cloud's points.
  const memDirs = sphereDirections(MEMORY_NODES * 2);
  for (let i = 0; i < MEMORY_NODES; i++) {
    const d = memDirs.subarray(i * 6, i * 6 + 3);
    const rr = 2.45 + rnd() * 0.35;
    memPositions.set([d[0] * rr, d[1] * rr * 0.7, d[2] * rr], i * 3);
    memIndex[i] = i;
  }
  const memGeometry = new THREE.BufferGeometry();
  memGeometry.setAttribute('position', new THREE.BufferAttribute(memPositions, 3));
  memGeometry.setAttribute('aIndex', new THREE.BufferAttribute(memIndex, 1));
  const memUniforms = { uShown: { value: 0 }, uTime: { value: 0 }, uPx: { value: 1 }, uWhole: { value: 1 }, uColour: { value: new THREE.Color(start.accent) } };
  const memMat = new THREE.ShaderMaterial({
    uniforms: memUniforms,
    vertexShader: MEMORY_VERTEX,
    fragmentShader: POINT_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const memories = new THREE.Points(memGeometry, memMat);
  memories.visible = !compact;
  root.add(memories);
  let memTarget = 0;

  const shelf = compact ? null : createShelf(root);

  // ── motion ──
  const cur = { equator: new THREE.Color(start.equator), pole: new THREE.Color(start.pole), accent: new THREE.Color(start.accent), glow: start.glow };
  const tgt = { equator: new THREE.Color(start.equator), pole: new THREE.Color(start.pole), accent: new THREE.Color(start.accent), glow: start.glow };
  let speed = 1;
  let targetSpeed = 1;
  let listen = 0;
  let listenTarget = 0;
  let speak = 0;
  let speakTarget = 0;
  // The voice light: its level rises with the voice and falls within a syllable, and the point it
  // comes from travels with the voice (quiet barely moves it, a run of loud words carries it round).
  let focus = 0;
  let bearing = 0;
  const voiceDir = new THREE.Vector3();
  const side = new THREE.Vector3();
  const up = new THREE.Vector3();
  let think = 0;
  let thinkTarget = 0;
  let energy = 0;
  let breath = 0;
  let flow = 0;
  const pulses = [1, 1, 1];
  let pulseIdx = 0;
  let asm = options.assemble ?? 1;
  let asmTarget = asm;
  let asmVel = 0;
  let asmShown = -1;
  // The small zoom as the cloud comes whole: 0-1 while it plays, 1 when done.
  let pop = 1;
  let rafId = 0;
  let disposed = false;
  let running = true;
  let last = performance.now();
  let clock = performance.now() / 1000;
  let pace = 1;
  let paceTarget = 1;
  let frames = 0;
  let fpsAt = performance.now();
  const fps = { now: 0 };
  const smooth = (a: number, b: number, x: number) => {
    const k = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return k * k * (3 - 2 * k);
  };
  const pulse = () => {
    pulses[pulseIdx++ % PULSES] = 0;
  };
  const ear = new THREE.Vector3();
  const inverse = new THREE.Quaternion();
  const tmpV = new THREE.Vector3();
  const wp = new THREE.Vector3();
  const toScreen = (v: THREE.Vector3) => {
    tmpV.copy(v).project(camera);
    return { x: ((tmpV.x + 1) / 2) * container.clientWidth, y: ((1 - tmpV.y) / 2) * container.clientHeight };
  };

  const pixelScale = () => {
    const H = renderer.domElement.height;
    return H / (2 * Math.tan((ORB_CAMERA.fov * Math.PI) / 360));
  };
  uniforms.uPx.value = pixelScale();
  memUniforms.uPx.value = uniforms.uPx.value;

  const frame = (now: number) => {
    if (disposed || !running) return;
    rafId = requestAnimationFrame(frame);
    if (document.hidden) return;
    const gap = options.minInterval?.() ?? 0;
    if (gap > 0 && now - last < gap - 2) return;
    const real = Math.min(1.5, (now - last) / 1000);
    last = now;
    pace = stepPace(pace, paceTarget, real);
    const dt = Math.min(0.05, real) * pace;
    clock += dt;
    const still = options.reducedMotion?.() === true;
    // As in orbScene: the small orb follows the real state in real time (it draws rarely while unseen).
    const follow = compact ? real : dt;
    const k = Math.min(1, follow * 2.5);
    speed += (targetSpeed - speed) * k;
    listen += (listenTarget - listen) * Math.min(1, follow * 4);
    speak += (speakTarget - speak) * Math.min(1, follow * 3);
    think += (thinkTarget - think) * Math.min(1, follow * 2);
    const heard = Math.min(0.6, (options.level?.() ?? 0) * 1.3);
    energy = heard > energy ? energy + (heard - energy) * Math.min(1, follow * 3.5) : Math.max(heard, energy - follow * 0.5);
    const voiced = Math.max(speak, listen);
    const flare = (heard / 0.6) * voiced;
    focus = flare > focus ? focus + (flare - focus) * Math.min(1, follow * 25) : Math.max(flare, focus - follow * 6);
    if (!still) bearing += follow * heard * 3.2;
    cur.equator.lerp(tgt.equator, k);
    cur.pole.lerp(tgt.pole, k);
    cur.accent.lerp(tgt.accent, k);
    cur.glow += (tgt.glow - cur.glow) * k;

    // The waves drift at a pace that follows the state; reduced motion keeps them almost still.
    const drift = still ? 0.06 : 0.38 * Math.pow(speed, 0.7);
    flow += dt * drift;
    breath += dt * (still ? 0.3 : 0.9 + 0.25 * speed);
    for (let i = 0; i < PULSES; i++) if (pulses[i] < 1) pulses[i] = Math.min(1, pulses[i] + follow * 0.55);
    if (!still) {
      root.rotation.y += dt * 0.07 * speed;
      root.rotation.x = Math.sin(clock * 0.17) * 0.12;
    }

    if (asm !== asmTarget) {
      const om = 2 / 0.42;
      const x = om * dt;
      const ex = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
      const diff = asm - asmTarget;
      const tmp = (asmVel + om * diff) * dt;
      asmVel = (asmVel - om * tmp) * ex;
      asm = asmTarget + (diff + tmp) * ex;
      if (Math.abs(asmTarget - asm) < 0.0008) {
        asm = asmTarget;
        asmVel = 0;
      }
    }
    if (asm !== asmShown) {
      if (asmShown >= 0 && asmShown < 0.94 && asm >= 0.94) {
        pulse();
        pop = 0;
      }
      asmShown = asm;
    }
    const whole = smooth(0.55, 1, asm);
    // Zoom: it grows into place as it gathers, swells a touch past its size when whole, and settles.
    if (pop < 1) pop = Math.min(1, pop + follow * 1.3);
    root.scale.setScalar((0.86 + 0.14 * smooth(0, 1, asm)) * (1 + (still ? 0 : 0.06 * Math.sin(Math.PI * pop))));

    // Where the camera is, in the cloud's own turn: the side she leans in from.
    inverse.copy(root.quaternion).invert();
    ear.copy(camera.position).sub(controls.target).normalize().applyQuaternion(inverse);
    // The voice light comes from in front, swinging round the face as the voice carries it.
    side.set(1, 0, 0).applyQuaternion(camera.quaternion).applyQuaternion(inverse);
    up.set(0, 1, 0).applyQuaternion(camera.quaternion).applyQuaternion(inverse);
    voiceDir.copy(ear).addScaledVector(side, Math.sin(bearing) * 0.95).addScaledVector(up, Math.sin(bearing * 0.63 + 1.1) * 0.6).normalize();

    uniforms.uFlow.value = flow;
    uniforms.uTime.value = clock;
    uniforms.uLevel.value = energy;
    uniforms.uBreath.value = Math.sin(breath);
    uniforms.uListen.value = listen;
    uniforms.uSpeak.value = still ? 0 : speak;
    uniforms.uVoiceDir.value.copy(voiceDir);
    uniforms.uVoiceFocus.value = still ? 0 : Math.min(1, focus);
    uniforms.uThink.value = still ? 0 : think;
    uniforms.uAsm.value = asm;
    uniforms.uStill.value = still ? 1 : 0;
    uniforms.uEar.value.copy(ear);
    uniforms.uPulse.value.set(pulses[0], pulses[1], pulses[2]);
    uniforms.uGlow.value = cur.glow;
    uniforms.uEquator.value.copy(cur.equator);
    uniforms.uPole.value.copy(cur.pole);
    uniforms.uAccent.value.copy(cur.accent);

    const swell = 1 + 0.025 * Math.sin(breath) + energy * 0.05;
    inner.scale.setScalar(RADIUS * 2.3 * swell);
    // A soft light inside, in the cloud's own colour, never a solid ball.
    inner.material.color.copy(cur.equator).lerp(cur.accent, 0.35);
    inner.material.opacity = (0.16 + 0.04 * Math.sin(breath) + energy * 0.07) * cur.glow * whole;
    halo.material.color.copy(cur.equator);
    halo.material.opacity = (0.11 + energy * 0.05) * cur.glow * whole;
    corona.scale.setScalar(((RADIUS * 2.06) / RING_AT) * (1 + 0.02 * Math.sin(breath) + energy * 0.03));
    corona.material.color.copy(cur.equator).lerp(cur.accent, 0.5);
    corona.material.opacity = (0.11 + 0.025 * Math.sin(breath) + energy * 0.08 + listen * 0.04) * cur.glow * whole;

    // A voice ring leaves on each stressed word while she speaks (more often the louder she is),
    // and one draws in now and then while she hears you.
    ringClock += dt;
    const talking = speak > 0.5 && energy > 0.12;
    const hearing = listen > 0.5 && energy > 0.06;
    if (!still && whole > 0.9 && (talking || hearing) && ringClock > (talking ? 0.85 - energy * 0.35 : 0.95)) {
      const free = rings.find((ring) => ring.t >= 1);
      if (free) {
        free.t = 0;
        free.out = talking;
        free.peak = 0.12 + energy * 0.28;
        ringClock = 0;
      }
    }
    for (const ring of rings) {
      if (ring.t < 1) ring.t = Math.min(1, ring.t + dt / 1.5);
      const e = 1 - Math.pow(1 - ring.t, 3);
      const reach = ring.out ? e : 1 - e;
      ring.sprite.scale.setScalar(((RADIUS * 2.06) / RING_AT) * (1 + 0.42 * reach));
      ring.sprite.material.color.copy(cur.accent);
      ring.sprite.material.opacity = ring.peak * (ring.out ? 1 - ring.t : Math.sin(Math.PI * ring.t)) * cur.glow * whole;
      ring.sprite.visible = ring.t < 1;
    }

    for (const a of agents) {
      a.on += (a.target - a.on) * Math.min(1, dt * 3);
      const ang = a.phase + clock * 0.8;
      a.sprite.position.set(Math.cos(ang) * 2.5, Math.sin(ang) * a.tilt * 1.6, Math.sin(ang) * 2.5);
      a.material.color.copy(cur.accent);
      a.material.opacity = a.on * 0.9 * whole;
      a.sprite.visible = a.on > 0.01;
    }
    agentGroup.visible = whole > 0.5;
    if (dust) {
      if (!still) dust.rotation.y += dt * 0.012;
      const dm = dust.material as THREE.PointsMaterial;
      dm.color.copy(cur.accent);
      dm.opacity = 0.55 * whole;
    }
    memUniforms.uShown.value += (memTarget - memUniforms.uShown.value) * Math.min(1, dt * 2);
    memUniforms.uTime.value = clock;
    memUniforms.uWhole.value = whole;
    memUniforms.uColour.value.copy(cur.accent);
    shelf?.step(dt, still, whole);

    if (bloom) bloom.strength = (compact ? 0.62 : 0.88) + energy * 0.1 + 0.04 * Math.sin(breath);
    controls.update();
    if (composer) composer.render();
    else renderer.render(scene, camera);
    if (paceTarget === 0 && pace === 0) {
      running = false;
      cancelAnimationFrame(rafId);
      return;
    }
    frames++;
    if (now - fpsAt >= 1000) {
      fps.now = Math.round((frames * 1000) / (now - fpsAt));
      frames = 0;
      fpsAt = now;
    }
  };
  rafId = requestAnimationFrame(frame);

  const frameView = (W: number, H: number) => {
    camera.aspect = W / H;
    const view = orbFraming(W, H, options.frame, compact);
    camera.setViewOffset(W, H, 0, view.lift, W, H);
    HOME.z = view.distance;
    camera.updateProjectionMatrix();
  };
  frameView(w, h);
  camera.position.copy(HOME);
  const onResize = () => {
    const W = Math.max(1, container.clientWidth);
    const H = Math.max(1, container.clientHeight);
    frameView(W, H);
    renderer.setSize(W, H);
    composer?.setSize(W, H);
    uniforms.uPx.value = pixelScale();
    memUniforms.uPx.value = uniforms.uPx.value;
  };
  const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
  observer?.observe(container);

  const gl = renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';

  const startAgain = () => {
    running = true;
    last = performance.now();
    rafId = requestAnimationFrame(frame);
  };

  return {
    setState(state) {
      const p = palettes[state] ?? palettes.idle;
      tgt.equator.setHex(p.equator);
      tgt.pole.setHex(p.pole);
      tgt.accent.setHex(p.accent);
      tgt.glow = p.glow;
      targetSpeed = MOTION[state] ?? 1;
      listenTarget = LISTENING.has(state) ? 1 : 0;
      speakTarget = state === 'speaking' ? 1 : 0;
      thinkTarget = THINKING[state] ?? 0;
    },
    setAgents(n) {
      agents.forEach((a, i) => (a.target = i < n ? 1 : 0));
    },
    setMemories(n) {
      memTarget = Math.max(0, Math.min(MEMORY_NODES, n));
    },
    setOrbit(pictures) {
      shelf?.set(pictures);
    },
    screenInfo() {
      // The same circle as the holo orb's shell, so what the home lays out round the orb stays put.
      const c = toScreen(new THREE.Vector3(0, 0, 0));
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(ORB_SHELLS.shell);
      const e = toScreen(right);
      return { x: c.x, y: c.y, r: Math.hypot(e.x - c.x, e.y - c.y) };
    },
    agentPoints() {
      return agents.map((a) => {
        a.sprite.getWorldPosition(wp);
        return { ...toScreen(wp), on: a.on };
      });
    },
    emitPulse() {
      pulse();
    },
    setAssemble(value, now) {
      asmTarget = Math.max(0, Math.min(1, value));
      if (now) {
        asm = asmTarget;
        asmVel = 0;
      }
    },
    reset() {
      camera.position.copy(HOME);
      controls.target.set(0, 0, 0);
      controls.update();
    },
    setRunning(on) {
      if (disposed || on === running) return;
      running = on;
      cancelAnimationFrame(rafId);
      if (on) startAgain();
    },
    setRest(on) {
      if (disposed) return;
      paceTarget = on ? 0 : 1;
      if (!on && !running) startAgain();
    },
    asleep() {
      return !running && paceTarget === 0;
    },
    draw() {
      if (disposed) return;
      if (composer) composer.render();
      else renderer.render(scene, camera);
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      observer?.disconnect();
      controls.dispose();
      shelf?.dispose();
      scene.traverse((o) => {
        const item = o as THREE.Mesh;
        item.geometry?.dispose();
        const m = item.material;
        if (m) (Array.isArray(m) ? m : [m]).forEach((x) => x.dispose());
      });
      glow.dispose();
      coronaMap.dispose();
      ringMap.dispose();
      bloom?.dispose();
      composer?.dispose();
      try {
        renderer.forceContextLoss();
      } catch {
        /* already lost */
      }
      renderer.dispose();
      renderer.domElement.remove();
    },
    fps,
    gpu,
  };
}
