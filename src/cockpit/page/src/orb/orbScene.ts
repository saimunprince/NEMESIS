/**
 * Jarvis's own orb: this is its scene (Jarvis, src/renderer/features/home/orbScene.ts), line for line where the picture is
 * made: the same geometry, seed, materials, bloom, palettes and movement. After the "Ultron" orb by Sagar Tamang (MIT).
 * Only what stands round it is different, because here it is one part of the cockpit's picture and not a page of its own:
 *   it draws with the cockpit's graphics context into a texture (no canvas, no second context, no black backdrop);
 *   the cockpit's frame loop calls frame(), so both are always in the same picture;
 *   its colours are asked for every frame, so they follow the theme (in the default theme they are Jarvis's own);
 *   the mouse does not turn it, and the shelf of pictures is left out: nothing here feeds it.
 * To take over a change made in Jarvis, change it here in the same place.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
export type Quality = 'cinematic' | 'balanced' | 'lightweight';
export type CoreState = 'offline' | 'starting' | 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'completed' | 'memory' | 'tool' | 'vision' | 'approval' | 'error';
/** Reduced motion: everything slows to this part of its pace, with smaller swings, and nothing stops. */
const GENTLE_PACE = 0.3;
const GENTLE_SWING = 0.4;

export const MEMORY_NODES = 40;
export const AGENT_SLOTS = 6;

interface OrbBudget {
  dpr: number;
  bloom: boolean;
  /** Points of the start-up swarm that gathers into the orb. */
  swarm: number;
  text: number;
  debris: number;
  dust: number;
  panels: number;
}

export const ORB_BUDGETS: Record<Quality, OrbBudget> = {
  cinematic: { dpr: 1.5, bloom: true, text: 900, debris: 220, dust: 1800, panels: 30, swarm: 9000 },
  balanced: { dpr: 1.5, bloom: true, text: 420, debris: 120, dust: 900, panels: 18, swarm: 5000 },
  lightweight: { dpr: 1, bloom: false, text: 140, debris: 50, dust: 350, panels: 8, swarm: 2000 },
};

/**
 * The small orb's budget (OrbOptions.compact): the glow is on and the picture is sharp, because a
 * box of 148 px is a few ten thousand pixels; the layers that are only specks at that size
 * (glyphs, grid panels, dust, debris, the start-up swarm) are not made at all.
 */
export const COMPACT_BUDGET: OrbBudget = { dpr: 2, bloom: true, text: 0, debris: 0, dust: 0, panels: 0, swarm: 0 };

/**
 * The staging of the small orb, set by eye in the floating window's 148 px box (smoke screenshots
 * at 100, 150 and 200 % screen scaling, 16 Dec 2026). Bold and clean: what does not read at that
 * size is left out, what is left is brighter.
 */
const SMALL = {
  // Everything named "level" below is multiplied by the energy the real audio level gives the
  // orb (0 with no sound, 0.6 at its loudest): no level, nothing added.
  /** The glow at rest, the swing of a breath, what the level adds, and the least brightness that glows. */
  glow: 0.72,
  glowBreath: 0.1,
  glowLevel: 0.15,
  glowFrom: 0.2,
  /** The blurs kept, finest first: in so small a picture the two widest cover all of it and only haze it. */
  glowReach: [1, 1, 1, 0, 0],
  /** Lines further from the eye are dimmer: full strength at the near side of the shell, about a tenth at the far side. */
  fogNear: 3.2,
  fogFar: 8.2,
  /** Its lines are half a page pixel wide, so they are drawn this much brighter. */
  gain: 1.3,
  /** Lines in each bright band and in the equator (the home has 6 or 14, and four more in the equator). */
  band: 9,
  /** The hot core: its size and strength at rest, what a breath adds, what the level adds. */
  core: { size: 0.8, breath: 0.45, level: 0.6 },
  coreGlow: { rest: 0.45, breath: 0.3, level: 0.25 },
  /** A breath every 4 to 5 seconds at rest, quicker in a quicker state (radians a second). */
  breathPace: 0.9,
  breathByState: 0.5,
  /** How much the level swells the spiral core and the shell. */
  innerSwell: 0.4,
  shellSwell: 0.05,
  /** The body's strength, and what the level adds to it. */
  body: 0.5,
  bodyLevel: 0.3,
  /** Half the width of the scan rings (the home's are 0.01: a third of a pixel here) and their strength. */
  scan: 0.028,
  scanGlow: 0.5,
  /** The pulse ring's inner edge (the home's is 0.98) and its strength as it leaves. */
  pulseInner: 0.9,
  pulseGlow: 1,
} as const;

/** The camera's field of view (degrees, top to bottom) and its height above the orb's centre. */
const FOV = 55;
const CAMERA_Y = 0.4;
/** The outer shell's radius, and the radius of the arcs just outside it. */
const SHELL = 2.0;
const ARCS = 2.12;
/** Where the limb lies in the picture of the small orb's body, as a part of that picture's radius. */
const BODY_LIMB = 0.8;

/**
 * How large a sphere of `radius` around the orb's centre is drawn, as a part of half the
 * container's height (1 = it touches the top and the bottom), with the camera at `distance`.
 */
export function orbExtent(distance: number, radius: number = SHELL): number {
  const d = Math.hypot(CAMERA_Y, distance);
  if (d <= radius) return Infinity;
  return Math.tan(Math.asin(radius / d)) / Math.tan((FOV * Math.PI) / 360);
}
export const ORB_SHELLS = { shell: SHELL, arcs: ARCS } as const;
/** The camera every orb is seen from: its field of view (degrees) and height. The aura (auraScene.ts) frames itself the same way. */
export const ORB_CAMERA = { fov: FOV, y: CAMERA_Y } as const;

/** Five colour tiers per state: bright line, mid line, dim line, faint line, nucleus. */
export const PALETTES: Record<CoreState, readonly [number, number, number, number, number]> = {
  // "offline" is standby: the line to the voice engine opens at the first message. The idle cyan, calmer.
  offline: [0x00b4d8, 0x007ca8, 0x044a66, 0x032c3c, 0x7fdcf5],
  starting: [0x5fd4f5, 0x2aa8d8, 0x125a78, 0x0a3346, 0xbfeeff],
  idle: [0x00d9ff, 0x0094c8, 0x045a7c, 0x033548, 0x8ceaff],
  // Cyan weighs heavily in the glow: the listening shades stay under white so the orb keeps its lines.
  listening: [0x4fdcff, 0x14aee0, 0x0a6890, 0x053c54, 0xb8f0ff],
  transcribing: [0x7ae6ff, 0x26c2f4, 0x0d7aa6, 0x064562, 0xd8f8ff],
  thinking: [0x3aa8ff, 0x0088ff, 0x0a4c9a, 0x062a5a, 0x9fe2ff],
  speaking: [0x33e4ff, 0x00b8f0, 0x05688c, 0x033a50, 0xc8f6ff],
  completed: [0x39ffb6, 0x16c98a, 0x0a6e50, 0x053d2c, 0xb8ffe4],
  memory: [0x5cffd0, 0x00c8c8, 0x06706e, 0x033f40, 0xc8fff0],
  tool: [0x4fb4ff, 0x0088ff, 0x0a52b0, 0x062c66, 0xd0ecff],
  vision: [0x7aa8ff, 0x3a6cff, 0x1a3aa8, 0x0c1f60, 0xdce6ff],
  approval: [0xffb347, 0xd88420, 0x7a4a10, 0x452808, 0xffe0b0],
  error: [0xff3b5c, 0xc8203e, 0x701426, 0x3e0a15, 0xff9aac],
};

export const MOTION: Record<CoreState, number> = {
  offline: 0.55,
  starting: 1.6,
  idle: 1,
  listening: 1.3,
  transcribing: 1.6,
  thinking: 3.2,
  speaking: 1.8,
  completed: 1.4,
  error: 0.35,
  memory: 2.2,
  tool: 2.8,
  vision: 2,
  approval: 0.5,
};

export interface Orb {
  setState(state: CoreState): void;
  setAgents(count: number): void;
  setMemories(count: number): void;
  emitPulse(): void;
  /** How far the orb is put together, 0-1. It moves towards the value at its own pace; `now` jumps there. */
  setAssemble(value: number, now?: boolean): void;
  /** The side of its square picture, in device pixels. */
  setSize(px: number): void;
  /** Where the satellites of the running tools are: -1 to 1 across the picture from its middle, and how far each is there. */
  agentPoints(): { x: number; y: number; on: number }[];
  /** Draws the next picture and returns it. */
  frame(now: number): THREE.Texture;
  /** Gives back the graphics memory. */
  dispose(): void;
}

export interface OrbOptions {
  quality: Quality;
  /** The live audio level for the nucleus, 0-1, read every frame. */
  level?: () => number;
  reducedMotion?: () => boolean;
  /** Where the orb starts between scattered (0) and whole (1, the default). */
  assemble?: number;
  /** How far the camera stands. */
  distance: number;
  /** How much more than the orb's own frame is seen around it (1 = none): the dust drifts out there. */
  wide?: number;
  /** The colour of a tier in a state, as light (linear); read every frame. */
  colour: (state: CoreState, tier: number) => ArrayLike<number>;
  /** The staging for a small round box (Jarvis's floating window), see SMALL. */
  compact?: boolean;
}

const GLYPHS = ['0x00D9FF', '01101001', '0x7F', '10110010', '0xA5E1', '00101101', '0x3C', '11010011', '0xFFEE', '01011010', '0x1B', '10001110', '0xC0DE', '0110', '1001', '0x00'];
/** Height of one glyph's row in the glyph texture, px (its width is 256). */
const GLYPH_ROW = 32;

/**
 * The shader parts glyphMaterial changes in three's basic material, and what each becomes. The
 * vertex is placed as three's sprite shader places a sprite's (size attenuated, no rotation,
 * centred): the instance's centre in view space, the quad's corner added in view space times the
 * instance's world scale. `aGlyph` picks the glyph's row of the texture.
 */
export const GLYPH_SHADER_PATCH: readonly (readonly [string, string])[] = [
  ['#include <common>', '#include <common>\nattribute float aGlyph;'],
  ['#include <uv_vertex>', `#include <uv_vertex>\n\tvMapUv.y = ( vMapUv.y + aGlyph ) / ${GLYPHS.length}.0;`],
  [
    '#include <project_vertex>',
    [
      'mat4 glyphModel = modelMatrix * instanceMatrix;',
      'vec4 mvPosition = modelViewMatrix * instanceMatrix[ 3 ];',
      'mvPosition.xy += position.xy * vec2( length( glyphModel[ 0 ].xyz ), length( glyphModel[ 1 ].xyz ) );',
      'gl_Position = projectionMatrix * mvPosition;',
    ].join('\n'),
  ],
];

/** Applies GLYPH_SHADER_PATCH to a vertex shader; null if three's shader no longer has one of the parts (a three upgrade). */
export function patchGlyphShader(vertexShader: string): string | null {
  let src = vertexShader;
  for (const [from, to] of GLYPH_SHADER_PATCH) {
    if (!src.includes(from)) return null;
    src = src.replace(from, to);
  }
  return src;
}

/**
 * One material for every glyph of the orb: all the strings in one texture, a row each, drawn as
 * instances of one quad that turn to the camera (for an InstancedMesh with an `aGlyph` row per
 * instance). Its fragment is three's basic material, which with a map and no light gives what the
 * sprite material gave: the texture times the colour, at the material's opacity.
 */
function glyphMaterial(color: number, write: (x: CanvasRenderingContext2D, text: string, top: number) => void): THREE.MeshBasicMaterial {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = GLYPH_ROW * GLYPHS.length;
  const x = c.getContext('2d');
  if (x) GLYPHS.forEach((text, i) => write(x, text, i * GLYPH_ROW));
  const tex = new THREE.CanvasTexture(c);
  tex.minFilter = THREE.LinearFilter;
  const m = new THREE.MeshBasicMaterial({ map: tex, color, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false });
  m.onBeforeCompile = (shader) => {
    const patched = patchGlyphShader(shader.vertexShader);
    if (patched) shader.vertexShader = patched;
    else {
      // Unpatched, every quad would show the whole texture and lie flat: draw no glyphs rather than wrong ones.
      console.warn('[orb] the glyph shader no longer fits this three.js; glyphs are not drawn');
      m.visible = false;
    }
  };
  return m;
}

export function createOrb(renderer: THREE.WebGLRenderer, size: number, options: OrbOptions): Orb {
  const compact = options.compact === true;
  const q = compact ? COMPACT_BUDGET : ORB_BUDGETS[options.quality];
  const light = options.quality === 'lightweight';
  const w = size;
  let h = size;
  const scene = new THREE.Scene();
  const wide = options.wide ?? 1;
  const camera = new THREE.PerspectiveCamera((Math.atan(Math.tan((FOV * Math.PI) / 360) * wide) * 360) / Math.PI, 1, 0.1, 500);
  camera.position.set(0, CAMERA_Y, options.distance);
  camera.lookAt(0, 0, 0);

  let bloom: UnrealBloomPass | null = null;
  const composer = new EffectComposer(renderer);
  composer.renderToScreen = false;
  composer.setPixelRatio(1);
  composer.setSize(w, w);
  composer.addPass(new RenderPass(scene, camera));
  if (q.bloom) {
    bloom = compact ? new UnrealBloomPass(new THREE.Vector2(w, h), SMALL.glow, 0, SMALL.glowFrom) : new UnrealBloomPass(new THREE.Vector2(w, h), 1.5, 0.45, 0.18);
    // Blurred light needs no alpha: half the bytes give the same picture. Not the first one: the glow is put together there, and its alpha is its strength.
    for (const t of [bloom.renderTargetBright, ...bloom.renderTargetsHorizontal.slice(1), ...bloom.renderTargetsVertical]) Object.assign(t.texture, { format: THREE.RGBFormat, internalFormat: 'R11F_G11F_B10F' });
    // The small orb keeps its glow close to its lines (see SMALL.glowReach).
    if (compact) SMALL.glowReach.forEach((x, i) => bloom?.bloomTintColors[i].setScalar(x));
    composer.addPass(bloom);
  }
  // A slight colour fringe towards the edges and a cool grade.
  composer.addPass(
    new ShaderPass({
      uniforms: { tDiffuse: { value: null }, uAb: { value: 0.0025 } },
      vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader:
        'uniform sampler2D tDiffuse;uniform float uAb;varying vec2 vUv;void main(){vec2 d=vUv-.5;float o=uAb*length(d);vec4 r=texture2D(tDiffuse,vUv+d*o);vec4 g=texture2D(tDiffuse,vUv);vec4 b=texture2D(tDiffuse,vUv-d*o*.5);vec3 c=vec3(r.r*.9,g.g,b.b*1.08);c=mix(c,c*vec3(.75,1.0,1.12),.25);gl_FragColor=vec4(c,1.0);}',
    }),
  );

  // Lines further from the eye are dimmer in the small orb, so it reads as a globe and not as flat rings.
  if (compact) scene.fog = new THREE.Fog(0x000000, SMALL.fogNear, SMALL.fogFar);

  // Every material belongs to a colour tier, so a state change recolours the whole orb.
  type Tinted = THREE.Material & { color: THREE.Color; opacity: number };
  const tiers: Tinted[][] = [[], [], [], [], []];
  const start = PALETTES.idle;
  const mat = (tier: number, opacity: number) => {
    const m = new THREE.LineBasicMaterial({ color: start[tier], transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false });
    tiers[tier].push(m);
    return m;
  };
  const meshMat = (tier: number, opacity: number) => {
    const m = new THREE.MeshBasicMaterial({ color: start[tier], transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false });
    tiers[tier].push(m);
    return m;
  };
  const sph = (r: number, lat: number, lon: number) => new THREE.Vector3(r * Math.cos(lat) * Math.cos(lon), r * Math.sin(lat), r * Math.cos(lat) * Math.sin(lon));
  const lineOf = (pts: THREE.Vector3[], m: THREE.Material) => new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), m);
  const latRing = (r: number, lat: number, segs = 120) => Array.from({ length: segs + 1 }, (_, i) => sph(r, lat, (i / segs) * Math.PI * 2));
  const meridian = (r: number, lon: number, segs = 120) => Array.from({ length: segs + 1 }, (_, i) => sph(r, (i / segs) * Math.PI - Math.PI / 2, lon));
  // A fixed seed: the orb is the same on every start.
  let seed = 20240917;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  const root = new THREE.Group();
  scene.add(root);
  const R1 = SHELL;
  const R2 = ARCS;
  const R3 = 0.9;
  // The small orb's lines are half a screen pixel wide (it is drawn twice as sharp): they are drawn brighter.
  const bold = (opacity: number) => (compact ? Math.min(1, opacity * SMALL.gain) : opacity);

  // All lines of a group in one draw call per colour tier, each as strong as it was made (its opacity goes into the vertices).
  // One call per line was about half of a frame's main-thread time. Call it before the group turns.
  const fuse = (group: THREE.Group) => {
    const by = new Map<number, { at: number[]; tone: number[]; old: Set<Tinted> }>();
    const v = new THREE.Vector3();
    group.updateMatrixWorld(true);
    group.traverse((o) => {
      if (!(o instanceof THREE.Line)) return;
      const m = o.material as Tinted;
      const tier = tiers.findIndex((t) => t.includes(m));
      const b = by.get(tier) ?? { at: [], tone: [], old: new Set<Tinted>() };
      by.set(tier, b);
      b.old.add(m);
      const p = o.geometry.attributes.position;
      for (let i = 0; i + 1 < p.count; i += o instanceof THREE.LineSegments ? 2 : 1) {
        for (const j of [i, i + 1]) {
          v.fromBufferAttribute(p, j).applyMatrix4(o.matrixWorld);
          b.at.push(v.x, v.y, v.z);
          b.tone.push(1, 1, 1, m.opacity);
        }
      }
    });
    group.clear();
    for (const [tier, b] of by) {
      tiers[tier] = tiers[tier].filter((m) => !b.old.has(m));
      const m = mat(tier, 1);
      m.vertexColors = true;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.at, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(b.tone, 4));
      group.add(new THREE.LineSegments(g, m));
    }
  };

  // Layer 1: the outer shell: latitude rings, meridians, four bright bands and an equator.
  const outer = new THREE.Group();
  for (let i = -15; i <= 15; i++) {
    const major = i % 3 === 0;
    // The faint lines between the main ones are too fine to be seen in the small orb.
    if (compact && !major) continue;
    outer.add(lineOf(latRing(R1, ((i / 15) * Math.PI) / 2 * 0.95), mat(major ? 1 : 3, major ? bold(0.45) : 0.12)));
  }
  for (let i = 0; i < 24; i++) {
    const major = i % 6 === 0;
    if (compact && !major) continue;
    outer.add(lineOf(meridian(R1, (i / 24) * Math.PI * 2), mat(major ? 1 : 3, major ? bold(0.55) : 0.1)));
  }
  const bandN = compact ? SMALL.band : light ? 6 : 14;
  for (let k = 0; k < 4; k++) {
    for (let j = 0; j < bandN; j++) {
      const t = (j / (bandN - 1)) * 2 - 1;
      outer.add(lineOf(meridian(R1, (k / 4) * Math.PI * 2 + t * 0.12, 160), mat(Math.abs(t) < 0.3 ? 0 : 1, bold(0.8 * (1 - Math.abs(t) * 0.7)))));
    }
  }
  // (The small orb's equator is seen flat on, right across the nucleus: it gets no more lines than a band.)
  const beltN = compact ? bandN : bandN + 4;
  for (let j = 0; j < beltN; j++) {
    const t = (j / (beltN - 1)) * 2 - 1;
    outer.add(lineOf(latRing(R1, t * 0.17, 160), mat(Math.abs(t) < 0.3 ? 0 : 1, bold(0.75 * (1 - Math.abs(t) * 0.65)))));
  }
  // The small hexagons on the shell are single pixels in the small orb.
  for (let i = 0; i < (compact ? 0 : 15); i++) {
    const hex = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.CircleGeometry(0.03 + rnd() * 0.02, 6)), mat(1, 0.5));
    hex.position.copy(sph(R1 + 0.02, (rnd() - 0.5) * Math.PI, rnd() * Math.PI * 2));
    hex.lookAt(0, 0, 0);
    outer.add(hex);
  }
  fuse(outer);
  root.add(outer);

  // Layer 2: grid panels on the shell, which flicker.
  const panels = new THREE.Group();
  for (let n = 0; n < q.panels; n++) {
    const g = new THREE.Group();
    const lat0 = (rnd() - 0.5) * Math.PI * 0.8;
    const lon0 = rnd() * Math.PI * 2;
    const sz = 0.15 + rnd() * 0.25;
    const d = 3 + Math.floor(rnd() * 3);
    const m = mat(2, 0.28);
    for (let i = 0; i <= d; i++) {
      g.add(lineOf(Array.from({ length: d * 4 + 1 }, (_, j) => sph(R1 + 0.01, lat0 - sz / 2 + (i / d) * sz, lon0 - sz / 2 + (j / (d * 4)) * sz)), m));
      g.add(lineOf(Array.from({ length: d * 4 + 1 }, (_, j) => sph(R1 + 0.01, lat0 - sz / 2 + (j / (d * 4)) * sz, lon0 - sz / 2 + (i / d) * sz)), m));
    }
    panels.add(g);
  }
  // Where each panel's points lie once they are all one: its flicker is their opacity.
  let from = 0;
  const patches = panels.children.map((g) => {
    const n = g.children.reduce((sum, l) => sum + ((l as THREE.Line).geometry.attributes.position.count - 1) * 2, 0);
    from += n;
    return { from: from - n, n, on: true };
  });
  fuse(panels);
  root.add(panels);

  // Layer 3: partial arcs just outside the shell.
  const shell2 = new THREE.Group();
  for (let i = 0; i < 16; i++) {
    const lat = (rnd() - 0.5) * Math.PI * 0.85;
    const s = rnd() * Math.PI * 2;
    const len = 0.3 + rnd() * 1.2;
    shell2.add(lineOf(Array.from({ length: 61 }, (_, j) => sph(R2, lat, s + (j / 60) * len)), mat(1, bold(0.2 + rnd() * 0.3))));
  }
  for (let i = 0; i < 12; i++) {
    const lon = rnd() * Math.PI * 2;
    const s = (rnd() - 0.5) * Math.PI * 0.8;
    const len = 0.3 + rnd() * 0.8;
    shell2.add(lineOf(Array.from({ length: 41 }, (_, j) => sph(R2, s + (j / 40) * len, lon)), mat(2, bold(0.15 + rnd() * 0.2))));
  }
  fuse(shell2);
  root.add(shell2);

  // Layer 4: the inner spiral core.
  const inner = new THREE.Group();
  for (let s = 0; s < 8; s++) {
    const turns = 3 + rnd() * 2;
    const ph = (s / 8) * Math.PI * 2;
    inner.add(
      lineOf(
        Array.from({ length: 301 }, (_, i) => {
          const t = i / 300;
          return sph(R3, t * Math.PI - Math.PI / 2, t * turns * Math.PI * 2 + ph);
        }),
        mat(0, bold(0.3 + rnd() * 0.2)),
      ),
    );
  }
  for (let i = -6; i <= 6; i++) inner.add(lineOf(latRing(R3, ((i / 6) * Math.PI) / 2 * 0.9, 80), mat(2, 0.2)));
  for (let i = 0; i < 12; i++) inner.add(lineOf(meridian(R3, (i / 12) * Math.PI * 2, 80), mat(2, 0.15)));
  fuse(inner);
  root.add(inner);

  // Layer 5: the nucleus.
  const icoMat = mat(4, 0.9);
  const ico = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(0.25, 1)), icoMat);
  const coreMat = meshMat(4, 0.15);
  const glowMat = meshMat(1, 0.04);
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 16), coreMat);
  const glow = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 16), glowMat);
  root.add(ico, core, glow);

  // Glyphs: the groups turn, not each glyph. Each glyph faces the camera as a sprite does.
  // They are drawn in one instanced draw per group, from one texture with a row per string
  // (glyphMaterial): as separate sprites they were 900 of the about 1,400 draw calls of a cinematic
  // frame, and a frame's main-thread time follows the number of calls (measured 19 Dec 2026, see
  // docs/PERFORMANCE_BASELINE.md). Same quad, size, place, texture, colour and blending as the
  // sprites. localStorage 'jarvis-next:orb-sprite-glyphs' = '1' draws them as sprites again, to compare.
  const spriteGlyphs = false;
  const writeGlyph = (x: CanvasRenderingContext2D, text: string, top: number) => {
    x.font = "bold 15px 'JetBrains Mono', Consolas, monospace";
    x.fillStyle = '#fff';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText(text, 128, top + GLYPH_ROW / 2);
  };
  const texMats: (THREE.SpriteMaterial | THREE.MeshBasicMaterial)[] = spriteGlyphs
    ? GLYPHS.map((text) => {
        const c = document.createElement('canvas');
        c.width = 256;
        c.height = GLYPH_ROW;
        const x = c.getContext('2d');
        if (x) writeGlyph(x, text, 0);
        const tex = new THREE.CanvasTexture(c);
        tex.minFilter = THREE.LinearFilter;
        return new THREE.SpriteMaterial({ map: tex, color: start[0], transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false });
      })
    : [glyphMaterial(start[0], writeGlyph)];
  texMats.forEach((m) => tiers[0].push(m));
  const glyphPlace = new THREE.Object3D();
  const textGroup = (n: number, size: () => number, radius: () => number) => {
    const g = new THREE.Group();
    // (The random numbers are drawn in the same order on both paths: the same glyphs in the same places.)
    const rows = new Float32Array(n);
    const mesh = !spriteGlyphs && n > 0 ? new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), texMats[0], n) : null;
    for (let i = 0; i < n; i++) {
      const pick = Math.floor(rnd() * GLYPHS.length);
      const sz = size();
      const phi = Math.acos(2 * rnd() - 1);
      const th = rnd() * Math.PI * 2;
      const r = radius();
      const s = mesh ? glyphPlace : new THREE.Sprite(texMats[pick] as THREE.SpriteMaterial);
      s.scale.set(sz * 5, sz * 0.7, 1);
      s.position.set(r * Math.sin(phi) * Math.cos(th), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(th));
      if (mesh) {
        glyphPlace.updateMatrix();
        mesh.setMatrixAt(i, glyphPlace.matrix);
        // The texture's rows run top to bottom, its v coordinate bottom to top.
        rows[i] = GLYPHS.length - 1 - pick;
      } else g.add(s);
    }
    if (mesh) {
      mesh.geometry.setAttribute('aGlyph', new THREE.InstancedBufferAttribute(rows, 1));
      // The shader turns each quad to the camera, so the mesh's own bounds do not hold: never culled.
      mesh.frustumCulled = false;
      g.add(mesh);
    }
    return g;
  };
  const tOuter = textGroup(Math.round(q.text * 0.7), () => 0.04 + rnd() * 0.04, () => R1 + 0.03 + rnd() * 0.08);
  const tInner = textGroup(Math.round(q.text * 0.08), () => 0.03 + rnd() * 0.03, () => R3 + 0.02);
  const tAmb = textGroup(Math.round(q.text * 0.22), () => 0.03, () => R3 + 0.2 + rnd() * (R1 - R3 - 0.3));
  root.add(tOuter, tInner, tAmb);

  // Debris: instanced, one draw call.
  const debris = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.018, 0), meshMat(1, 0.75), q.debris);
  const orbits = Array.from({ length: q.debris }, () => ({
    r: 1.2 + rnd() * 4,
    sp: (0.08 + rnd() * 0.6) * (rnd() > 0.5 ? 1 : -1),
    tx: (rnd() - 0.5) * Math.PI * 0.9,
    tz: (rnd() - 0.5) * Math.PI * 0.5,
    ph: rnd() * Math.PI * 2,
    s: 0.4 + rnd() * 1.4,
  }));
  root.add(debris);
  const dummy = new THREE.Object3D();

  // Dust.
  const dp = new Float32Array(q.dust * 3);
  for (let i = 0; i < q.dust; i++) {
    const rr = 0.5 + Math.pow(rnd(), 0.6) * 7;
    const th = rnd() * Math.PI * 2;
    const ph = Math.acos(2 * rnd() - 1);
    dp[i * 3] = rr * Math.sin(ph) * Math.cos(th);
    dp[i * 3 + 1] = rr * Math.cos(ph);
    dp[i * 3 + 2] = rr * Math.sin(ph) * Math.sin(th);
  }
  const dotC = document.createElement('canvas');
  dotC.width = dotC.height = 64;
  const dx = dotC.getContext('2d');
  if (dx) {
    const gr = dx.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.25, 'rgba(255,255,255,.5)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    dx.fillStyle = gr;
    dx.fillRect(0, 0, 64, 64);
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.Float32BufferAttribute(dp, 3));
  const dustMat = new THREE.PointsMaterial({ map: new THREE.CanvasTexture(dotC), size: 0.04 * (h / wide / renderer.getSize(new THREE.Vector2()).y), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, color: start[0] });
  tiers[0].push(dustMat);
  const dust = new THREE.Points(dustGeo, dustMat);
  root.add(dust);
  // The small orb has neither dust nor debris: nothing of them is drawn.
  if (compact) dust.visible = debris.visible = false;

  // The small orb's hot core: a soft ball of light at the centre, in the nucleus colour. It breathes
  // slowly at rest and swells with the real level (see the frame below).
  let ember: { sprite: THREE.Sprite; material: THREE.SpriteMaterial } | null = null;
  // ...and its body: a faint ball of light, brightest at the limb as a glass sphere is, so the
  // shell reads as a globe and not as loose rings.
  let body: { sprite: THREE.Sprite; material: THREE.SpriteMaterial; map: THREE.CanvasTexture } | null = null;
  if (compact) {
    const material = new THREE.SpriteMaterial({ map: dustMat.map, color: start[4], transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    tiers[4].push(material);
    const sprite = new THREE.Sprite(material);
    root.add(sprite);
    ember = { sprite, material };

    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const x = c.getContext('2d');
    if (x) {
      const gr = x.createRadialGradient(64, 64, 0, 64, 64, 64);
      gr.addColorStop(0, 'rgba(255,255,255,0.1)');
      gr.addColorStop(0.5, 'rgba(255,255,255,0.14)');
      gr.addColorStop(BODY_LIMB - 0.02, 'rgba(255,255,255,0.6)');
      gr.addColorStop(BODY_LIMB + 0.05, 'rgba(255,255,255,0.2)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = gr;
      x.fillRect(0, 0, 128, 128);
    }
    const map = new THREE.CanvasTexture(c);
    const bodyMat = new THREE.SpriteMaterial({ map, color: start[1], transparent: true, opacity: SMALL.body, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    tiers[1].push(bodyMat);
    const bodySprite = new THREE.Sprite(bodyMat);
    root.add(bodySprite);
    body = { sprite: bodySprite, material: bodyMat, map };
  }

  // Scan rings travelling up and down the shells.
  const ring = (r: number, th: number) => {
    const material = meshMat(0, 0);
    material.side = THREE.DoubleSide;
    const m = new THREE.Mesh(new THREE.RingGeometry(r - th, r + th, 120), material);
    m.rotation.x = Math.PI / 2;
    root.add(m);
    return { mesh: m, material };
  };
  // (Thicker in the small orb, where a hundredth of the radius is a third of a pixel.)
  const scan1 = ring(R1, compact ? SMALL.scan : 0.01);
  const scan2 = ring(R1 * 0.7, compact ? SMALL.scan * 0.8 : 0.008);

  // Pulse rings: sent outward by the caller on real activity.
  const pulses = Array.from({ length: 4 }, () => {
    const material = meshMat(0, 0);
    material.side = THREE.DoubleSide;
    // (A wider band in the small orb, at full strength whatever its depth: the ring has to be seen at a glance.)
    if (compact) material.fog = false;
    const mesh = new THREE.Mesh(new THREE.RingGeometry(compact ? SMALL.pulseInner : 0.98, 1, 96), material);
    scene.add(mesh);
    return { mesh, material, age: 1 };
  });
  let pulseIdx = 0;

  // Satellites: one per tool call in flight, joined to the nucleus by a beam.
  const agentGroup = new THREE.Group();
  root.add(agentGroup);
  const wp = new THREE.Vector3();
  const agents = Array.from({ length: AGENT_SLOTS }, (_, i) => {
    const satMat = mat(4, 0);
    const sat = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.OctahedronGeometry(0.09, 0)), satMat);
    const beamMat = mat(0, 0);
    const beam = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), beamMat);
    const haloMat = meshMat(0, 0);
    haloMat.side = THREE.DoubleSide;
    const halo = new THREE.Mesh(new THREE.RingGeometry(0.13, 0.145, 32), haloMat);
    agentGroup.add(sat, beam, halo);
    return { sat, satMat, beam, beamMat, halo, haloMat, on: 0, target: 0, ph: (i / AGENT_SLOTS) * Math.PI * 2, tilt: ((i % 3) - 1) * 0.5 };
  });

  // Memory constellation: one node per stored memory on a shell around the orb.
  const memGroup = new THREE.Group();
  root.add(memGroup);
  const memNodes = Array.from({ length: MEMORY_NODES }, (_, i) => {
    const y = 1 - ((i + 0.5) / MEMORY_NODES) * 2;
    const rr = Math.sqrt(1 - y * y);
    const th = i * 2.399963;
    const material = meshMat(4, 0);
    const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.035, 0), material);
    mesh.position.set(Math.cos(th) * rr * 2.5, y * 2.5 * 0.8, Math.sin(th) * rr * 2.5);
    memGroup.add(mesh);
    return { mesh, material, on: 0, target: 0 };
  });

  // The start-up swarm: points that lie scattered across the window and gather onto the orb's own
  // lines (shell rings, meridians, bright bands, spiral core, nucleus). The lines fade in over them.
  const SW = q.swarm;
  const swTarget = new Float32Array(SW * 3);
  const swStart = new Float32Array(SW * 3);
  const swDelay = new Float32Array(SW);
  for (let i = 0; i < SW; i++) {
    const pick = rnd();
    let p: THREE.Vector3;
    if (pick < 0.26) p = sph(R1, ((Math.round(rnd() * 30 - 15) / 15) * Math.PI) / 2 * 0.95, rnd() * Math.PI * 2);
    else if (pick < 0.46) p = sph(R1, rnd() * Math.PI - Math.PI / 2, (Math.floor(rnd() * 24) / 24) * Math.PI * 2);
    else if (pick < 0.66) p = sph(R1, rnd() * Math.PI - Math.PI / 2, (Math.floor(rnd() * 4) / 4) * Math.PI * 2 + (rnd() - 0.5) * 0.24);
    else if (pick < 0.78) p = sph(R1, (rnd() - 0.5) * 0.34, rnd() * Math.PI * 2);
    else if (pick < 0.94) {
      const t = rnd();
      p = sph(R3, t * Math.PI - Math.PI / 2, t * 4 * Math.PI * 2 + (Math.floor(rnd() * 8) / 8) * Math.PI * 2);
    } else p = sph(0.08 + rnd() * 0.18, rnd() * Math.PI - Math.PI / 2, rnd() * Math.PI * 2);
    swTarget.set([p.x, p.y, p.z], i * 3);
    swStart.set([(rnd() - 0.5) * 30, (rnd() - 0.5) * 17, -9 + rnd() * 12], i * 3);
    swDelay[i] = rnd();
  }
  const swarmGeo = new THREE.BufferGeometry();
  swarmGeo.setAttribute('position', new THREE.Float32BufferAttribute(swTarget, 3));
  swarmGeo.setAttribute('aStart', new THREE.Float32BufferAttribute(swStart, 3));
  swarmGeo.setAttribute('aDelay', new THREE.Float32BufferAttribute(swDelay, 1));
  const swarmMat = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 1 }, uOpacity: { value: 0 }, uColor: { value: new THREE.Color(start[0]) }, uPx: { value: h / wide }, uTime: { value: 0 } },
    vertexShader:
      'attribute vec3 aStart;attribute float aDelay;uniform float uT;uniform float uPx;uniform float uTime;varying float vK;varying float vD;' +
      // Each point leaves in its own moment and eases in and out of its flight (no sudden start or stop).
      'void main(){float k=clamp((uT-aDelay*0.5)/0.5,0.0,1.0);k=k*k*k*(k*(k*6.0-15.0)+10.0);vK=k;vD=aDelay;' +
      // Scattered points drift a little; on the way in each one swings round the orb's axis.
      'vec3 s=aStart+vec3(sin(uTime*0.4+aDelay*40.0),cos(uTime*0.33+aDelay*27.0),0.0)*0.25;' +
      'float a=(1.0-k)*(2.2+aDelay*2.0);float c=cos(a);float n=sin(a);vec3 p=mix(s,position,k);p=vec3(p.x*c-p.z*n,p.y,p.x*n+p.z*c);' +
      'vec4 mv=modelViewMatrix*vec4(p,1.0);gl_PointSize=(0.03+0.03*(1.0-k))*uPx/-mv.z;gl_Position=projectionMatrix*mv;}',
    fragmentShader:
      'uniform vec3 uColor;uniform float uOpacity;uniform float uTime;varying float vK;varying float vD;' +
      // In flight a point glints; once it has landed it holds still.
      'void main(){float d=length(gl_PointCoord-0.5);float a=smoothstep(0.5,0.05,d);float g=mix(0.72+0.28*sin(uTime*5.0+vD*90.0),1.0,vK);gl_FragColor=vec4(uColor,a*uOpacity*(0.4+0.6*vK)*g);}',
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const swarm = new THREE.Points(swarmGeo, swarmMat);
  swarm.frustumCulled = false;
  swarm.visible = false;
  root.add(swarm);
  // The orb's fixed lines and glyphs, with the opacity each was made with.
  const built: { m: THREE.Material; base: number }[] = [];
  for (const group of [outer, panels, shell2, inner]) {
    group.traverse((o) => {
      const m = (o as THREE.Line).material as THREE.Material | undefined;
      if (m && !built.some((x) => x.m === m)) built.push({ m, base: m.opacity });
    });
  }
  texMats.forEach((m) => built.push({ m, base: m.opacity }));
  let asm = Math.max(0, Math.min(1, options.assemble ?? 1));
  let asmTarget = asm;
  let asmShown = -1;
  let asmVel = 0;
  // A short brightening when the orb closes.
  let ignite = 0;
  const smooth = (a: number, b: number, x: number) => {
    const k = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return k * k * (3 - 2 * k);
  };

  const cur = start.map((c) => new THREE.Color(c));
  const tgt = start.map((c) => new THREE.Color(c));
  let speed = 1;
  let targetSpeed = 1;
  let energy = 0;
  // The small orb's own phases: its breath and the place of its two scan rings.
  let breath = 0;
  let scanA = 0;
  let scanB = 0;
  let flicker = 0;
  let last = performance.now();
  let state: CoreState = 'idle';
  // The scene's own clock.
  let clock = performance.now() / 1000;

  const frame = (now: number) => {
    const real = Math.min(1.5, (now - last) / 1000);
    last = now;
    // Reduced motion (plan R17): the scene's clock runs at GENTLE_PACE, so every motion slows
    // together and none stops (owner's rule: the orb keeps moving while it can be seen).
    const still = options.reducedMotion?.() ?? false;
    const step = Math.min(0.05, real);
    const dt = still ? step * GENTLE_PACE : step;
    clock += dt;
    const t = clock;
    // What follows the real state (colour, pace, the level, a ring on its way) keeps real time in
    // the small orb: it draws once a second while its card is closed, and has to be current, not
    // a second behind, the moment the card opens. Its motion still moves in small steps (dt).
    // Reduced motion slows the motion only, not how quickly the orb shows a new state or level.
    const follow = compact ? real : step;
    const k = Math.min(1, follow * 2.5);
    speed += (targetSpeed - speed) * k;
    // The nucleus follows the real audio level and falls back on its own.
    // It rises smoothly and is capped, so a loud room swells the nucleus without washing the orb out.
    const heard = Math.min(0.6, (options.level?.() ?? 0) * 1.3);
    // Rises quickly and settles softly, both on an easing curve: no step, no snap.
    energy += (heard - energy) * Math.min(1, follow * (heard > energy ? 6 : 2.5));
    for (let i = 0; i < 5; i++) {
      const c = options.colour(state, i);
      tgt[i].setRGB(c[0], c[1], c[2]);
      cur[i].lerp(tgt[i], k);
      for (const m of tiers[i]) m.color.copy(cur[i]);
    }
    // Putting the orb together: the swarm gathers, then the lines come up over it.
    // It follows its goal like a damped spring: the goal moves in steps, the orb never does.
    if (asm !== asmTarget) {
      const om = 2 / 0.42;
      const x = om * dt;
      const ex = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
      const gap = asm - asmTarget;
      const tmp = (asmVel + om * gap) * dt;
      asmVel = (asmVel - om * tmp) * ex;
      asm = asmTarget + (gap + tmp) * ex;
      if (Math.abs(asmTarget - asm) < 0.0008) {
        asm = asmTarget;
        asmVel = 0;
      }
    }
    const whole = smooth(0.55, 1, asm);
    if (ignite > 0) ignite = Math.max(0, ignite - dt * 0.9);
    if (asm !== asmShown) {
      // The moment it closes: one ring outward and a brief glow.
      if (asmShown >= 0 && asmShown < 0.94 && asm >= 0.94) {
        pulses[pulseIdx++ % pulses.length].age = 0;
        ignite = 1;
      }
      asmShown = asm;
      // It draws in slightly as it gathers and settles a touch past its size before resting.
      root.scale.setScalar(0.9 + 0.1 * smooth(0.2, 1, asm) + 0.022 * Math.sin(Math.PI * smooth(0.78, 1, asm)));
      for (const x of built) x.m.opacity = x.base * whole;
      swarm.visible = asm < 1;
      swarmMat.uniforms.uT.value = asm;
      // Dimmer as the points crowd onto the same lines, so the gathered orb does not burn white.
      swarmMat.uniforms.uOpacity.value = 0.9 * (1 - 0.78 * smooth(0.2, 0.75, asm)) * (1 - smooth(0.84, 1, asm));
      const live = whole > 0.5;
      scan1.mesh.visible = scan2.mesh.visible = live;
      // Nothing feeds satellites or memory nodes to the small orb: they are not drawn there.
      agentGroup.visible = memGroup.visible = live && !compact;
    }
    if (swarm.visible) {
      swarmMat.uniforms.uTime.value = t;
      swarmMat.uniforms.uColor.value.copy(cur[0]);
      swarm.rotation.copy(outer.rotation);
    }
    const v = speed * dt * 60;
    // The bright bands stay face-on, a cross over the core (owner, 23 Dec 2026): they sway a little instead
    // of turning, so they never slide into ellipses. Everything else keeps turning: the orb is always moving.
    outer.rotation.y = Math.sin(t * 0.1) * 0.06;
    outer.rotation.x = Math.sin(t * 0.08) * 0.05;
    panels.rotation.y += 0.0018 * v;
    shell2.rotation.y -= 0.001 * v;
    shell2.rotation.z = Math.sin(t * 0.12) * 0.03;
    inner.rotation.y -= 0.005 * v;
    inner.rotation.z += 0.002 * v;
    inner.rotation.x = Math.cos(t * 0.1) * 0.08;
    ico.rotation.x += 0.008 * v;
    ico.rotation.y += 0.012 * v;
    tOuter.rotation.y += 0.0008 * v;
    tInner.rotation.y -= 0.002 * v;
    tAmb.rotation.y += 0.001 * v;
    dust.rotation.y += 0.0002 * v;

    const surge = Math.pow(Math.max(0, Math.sin(t * 0.4)), 5) * 0.6 + energy + ignite * ignite * 0.2;
    core.scale.setScalar(1 + surge + Math.sin(t * 5) * 0.04 * speed * (still ? GENTLE_SWING : 1));
    coreMat.opacity = Math.min(0.7, 0.1 + surge * 0.3) * whole;
    glow.scale.setScalar(1 + surge * 0.8);
    glowMat.opacity = Math.min(0.25, 0.04 + surge * 0.1) * whole;
    ico.scale.setScalar(1 + surge * 0.5);
    icoMat.opacity = Math.min(1, 0.55 + surge * 0.4) * whole;
    if (ember) {
      // The hot core breathes by itself, at the pace of the state, and swells with the real level;
      // the spiral core and (a little) the shell swell with the level too. No level, no swell.
      breath += dt * (SMALL.breathPace + SMALL.breathByState * speed);
      const b = 0.5 + 0.5 * Math.sin(breath);
      ember.sprite.scale.setScalar(SMALL.core.size + SMALL.core.breath * b + energy * SMALL.core.level);
      ember.material.opacity = Math.min(1, SMALL.coreGlow.rest + SMALL.coreGlow.breath * b + energy * SMALL.coreGlow.level);
      inner.scale.setScalar(1 + energy * SMALL.innerSwell);
      outer.scale.setScalar(1 + energy * SMALL.shellSwell);
    }
    if (body) {
      // The limb where the camera sees it: from close by a sphere looks larger than its radius.
      const d = camera.position.length();
      const limb = (R1 * outer.scale.x) / Math.sqrt(Math.max(0.05, 1 - (R1 * R1) / (d * d)));
      body.sprite.scale.setScalar((2 * limb) / BODY_LIMB);
      body.material.opacity = Math.min(1, SMALL.body * (1 + energy * SMALL.bodyLevel));
    }

    for (let i = 0; i < orbits.length; i++) {
      const o = orbits[i];
      const a = t * o.sp * (0.6 + speed * 0.4) + o.ph;
      dummy.position.set(o.r * Math.cos(a) * Math.cos(o.tx), o.r * Math.sin(o.tx) * Math.sin(a * 0.8) + Math.sin(a * 0.3 + o.tz) * 0.2, o.r * Math.sin(a) * Math.cos(o.tz));
      dummy.rotation.set(t * 0.9 + i, t * 0.6, 0);
      dummy.scale.setScalar(o.s);
      dummy.updateMatrix();
      debris.setMatrixAt(i, dummy.matrix);
    }
    debris.instanceMatrix.needsUpdate = true;

    // The home's scan rings follow the clock times the pace of the state. The small orb's are
    // bolder, so their place is carried forward step by step: a change of pace cannot make them jump.
    if (compact) {
      scanA += dt * 0.4 * speed;
      scanB += dt * 0.6 * speed;
    }
    const y1 = Math.sin(compact ? scanA : t * 0.4 * speed) * R1;
    const s1 = Math.sqrt(Math.max(0, R1 * R1 - y1 * y1)) / R1;
    scan1.mesh.position.y = y1;
    scan1.mesh.scale.set(s1, s1, 1);
    scan1.material.opacity = (compact ? SMALL.scanGlow : 0.22) * s1 * Math.min(1.5, speed);
    const y2 = Math.sin(compact ? scanB + 2 : t * 0.6 * speed + 2) * R3;
    const s2 = Math.sqrt(Math.max(0, R3 * R3 - y2 * y2)) / R3;
    scan2.mesh.position.y = y2;
    scan2.mesh.scale.set(s2, s2, 1);
    scan2.material.opacity = (compact ? SMALL.scanGlow * 0.7 : 0.16) * s2;

    for (const p of pulses) {
      p.mesh.visible = p.age < 1;
      if (p.age >= 1) {
        continue;
      }
      // (In the small orb a ring sent while its card was closed is over in real time, not waiting
      // to play when the card opens.)
      p.age += follow * 0.6;
      p.mesh.scale.setScalar(0.4 + p.age * 2.6);
      p.material.opacity = (1 - p.age) * (compact ? SMALL.pulseGlow : 0.45);
      p.mesh.quaternion.copy(camera.quaternion);
    }

    for (const a of agents) {
      a.on += (a.target - a.on) * Math.min(1, dt * 4);
      a.sat.visible = a.beam.visible = a.halo.visible = a.on > 0.004;
      if (!a.sat.visible) continue;
      const ang = t * 0.9 + a.ph;
      const r = 2.75;
      a.sat.position.set(Math.cos(ang) * r, Math.sin(ang * 0.7) * 0.6 + a.tilt, Math.sin(ang) * r);
      a.sat.rotation.x += dt * 2;
      a.sat.rotation.y += dt * 1.4;
      a.satMat.opacity = a.on * 0.95;
      a.sat.scale.setScalar(0.4 + a.on * 0.6);
      const pos = a.beam.geometry.attributes.position as THREE.BufferAttribute;
      pos.setXYZ(1, a.sat.position.x, a.sat.position.y, a.sat.position.z);
      pos.needsUpdate = true;
      a.beamMat.opacity = a.on * (0.35 + 0.25 * Math.sin(t * 9 + a.ph));
      a.halo.position.copy(a.sat.position);
      a.halo.quaternion.copy(camera.quaternion);
      a.haloMat.opacity = a.on * 0.6;
      a.halo.scale.setScalar(1 + 0.25 * Math.sin(t * 4 + a.ph));
    }

    memGroup.rotation.y -= 0.0012 * v;
    memGroup.rotation.x = Math.sin(t * 0.05) * 0.1;
    for (const x of memNodes) {
      x.on += (x.target - x.on) * Math.min(1, dt * 3);
      x.mesh.visible = x.on > 0.004;
      if (!x.mesh.visible) continue;
      x.material.opacity = x.on * 0.45;
      x.mesh.scale.setScalar(0.6 + x.on * 0.4);
      x.mesh.rotation.y += dt;
    }

    flicker += dt;
    if (flicker > 0.1) {
      flicker = 0;
      const tone = (panels.children[0] as THREE.Line | undefined)?.geometry.attributes.color;
      for (const p of patches) {
        if (rnd() <= 0.95 || !tone) continue;
        p.on = !p.on;
        for (let i = p.from; i < p.from + p.n; i++) tone.setW(i, p.on ? 0.28 : 0);
        tone.needsUpdate = true;
      }
    }
    // (The small orb's glow breathes with its core and rises with the level.)
    if (bloom) bloom.strength = compact ? SMALL.glow + SMALL.glowBreath * 0.5 * Math.sin(breath) + energy * SMALL.glowLevel : 1.1 + Math.sin(t * 0.8) * 0.15 + energy * 0.35 + ignite * ignite * 0.18;
    composer.render();
    return composer.readBuffer.texture;
  };

  return {
    frame,
    setSize(px) {
      if (px === h) return;
      dustMat.size *= px / h;
      h = px;
      composer.setSize(px, px);
      swarmMat.uniforms.uPx.value = px / wide;
    },
    agentPoints() {
      return agents.map((a) => {
        a.sat.getWorldPosition(wp).project(camera);
        return { x: wp.x, y: -wp.y, on: a.on };
      });
    },
    setState(next) {
      state = next;
      targetSpeed = MOTION[next] ?? 1;
    },
    setAgents(count) {
      agents.forEach((a, i) => (a.target = i < count ? 1 : 0));
    },
    setMemories(count) {
      memNodes.forEach((x, i) => (x.target = i < count ? 1 : 0));
    },
    emitPulse() {
      pulses[pulseIdx++ % pulses.length].age = 0;
    },
    setAssemble(value, now) {
      asmTarget = Math.max(0, Math.min(1, value));
      if (now) {
        asm = asmTarget;
        asmVel = 0;
      }
    },
    dispose() {
      scene.traverse((x) => {
        const { geometry, material } = x as THREE.Mesh;
        geometry?.dispose();
        for (const m of [material ?? []].flat()) {
          (m as THREE.MeshBasicMaterial).map?.dispose();
          m.dispose();
        }
        if (x instanceof THREE.InstancedMesh) x.dispose();
      });
      for (const p of composer.passes) p.dispose();
      composer.dispose();
    },
  };
}
