// Jarvis's orb in the cockpit's middle. The scene itself is Jarvis's (src/orb/orbScene.ts); here it is given the cockpit's
// graphics context, the state and the voice it shows, the theme's colours, and its place in the picture. Nothing is drawn round it.
import { coreHue } from '../theme/theme';
import * as THREE from 'three';
import { Fx, type Engine } from '../engine/engine';
import { type V4, al, lerp4 } from '../engine/math';
import { Mo, Tone } from '../engine/motion';
import { Theme, themed } from '../theme/theme';
import { createOrb, PALETTES, orbExtent, type CoreState, type Orb, type Quality } from '../orb/orbScene';

export interface OrbLook {
  X: number; Y: number; R: number; /** where R is going, so the picture is made once at its final size */ To: number;
  build: number; booting: boolean; state: CoreState; level: number; jobs: number; memories: number; deep: number; hud: boolean; still: boolean;
}

/** The camera's distance on Jarvis's home screen and in its floating window. */
const HOME = 8.75, FLOAT = 5.1;
/** The shell's radius in parts of the cockpit's own R, and under which R the floating window's orb stands in. */
const FIT = 1.6, FIT_SMALL = 1.25, SMALL = 60;
/** The picture reaches this much further than the orb's frame, for the dust around it. */
const WIDE = 1.5;
/** The ring of readings round the orb, in parts of R: Jarvis's Hud.tsx stands it at 1.16 of the shell. */
export const RING = FIT * 1.16;

const light = (h: number): V4 => { const c = new THREE.Color(h); return [c.r, c.g, c.b, 1]; };
const RAW = Object.fromEntries(Object.entries(PALETTES).map(([k, p]) => [k, p.map(h => light(h))])) as Record<CoreState, V4[]>;
const THEMED = Object.fromEntries(Object.entries(RAW).map(([k, p]) => [k, p.map(c => themed(c))])) as Record<CoreState, V4[]>;
/** In the core's own colour the orb is the core's own orb. */
const HUES = new Proxy(THEMED, { get: (t, k: CoreState) => Theme.choice === 'core' ? RAW[k].map(coreHue) : t[k] });
/** Long reasoning keeps its red (Jarvis's own for "error"), or the original eye's gold, in every theme. */
const RED = PALETTES.error.map(light), GOLD = PALETTES.approval.map(light);

export class JarvisOrb {
  private gl: THREE.WebGLRenderer | null = null; private big: Orb | null = null; private small: Orb | null = null;
  private side = 0; private level = 0; private deep = 0; private still = false; private rang = 0; private booted = false; private tex: WebGLTexture | null = null; private half = 0; private isSmall = false;
  /** Pictures drawn so far (for the checks). */
  Frames = 0; /** one ring now, whatever the voice does */ Pulse = false;
  constructor(private e: Engine) {}
  private quality: Quality = 'cinematic';
  /** How much of it there is. The big one is made again for it; the small one has nothing to leave out. */
  set Quality(q: Quality) { if (q === this.quality) return; this.quality = q; this.big?.dispose(); this.big = null; this.tex = null; }
  private readonly colour = (s: CoreState, i: number) => this.deep > .001 ? lerp4(HUES[s][i], (this.e.Original ? GOLD : RED)[i], this.deep) : HUES[s][i];
  private make(compact: boolean, px: number): Orb {
    if (!this.gl) { this.gl = new THREE.WebGLRenderer({ canvas: this.e.canvas, context: this.e.gl }); this.gl.toneMapping = THREE.ACESFilmicToneMapping; this.gl.toneMappingExposure = .85; this.gl.sortObjects = false; this.gl.autoClear = true; this.gl.setClearColor(0, 1); }
    return createOrb(this.gl, px, { quality: this.quality, compact, distance: compact ? FLOAT : HOME, wide: compact ? 1 : WIDE, level: () => this.level, reducedMotion: () => this.still, colour: this.colour });
  }
  /** Makes this frame's picture of the orb. Called before the cockpit begins its own, with the same graphics context. */
  Render(k: OrbLook) {
    if (k.R < 2 || k.build < .003) { this.tex = null; return; }
    this.level = k.level; this.deep = k.deep; this.still = k.still; const small = this.isSmall = k.R < SMALL, px = this.e.Px;
    if (this.gl) this.gl.resetState();
    let o: Orb;
    if (small) { this.half = k.R * FIT_SMALL / orbExtent(FLOAT); o = this.small ??= this.make(true, 168); }
    else {
      this.half = k.R * FIT / orbExtent(HOME) * WIDE; const want = Math.min(1500, Math.max(200, Math.round(Math.max(k.To, SMALL) * FIT / orbExtent(HOME) * WIDE * 2 * px)));
      if (!this.big) { this.big = this.make(false, want); this.side = want; } else if (Math.abs(want - this.side) > this.side * .02) { this.side = want; this.big.setSize(want); }
      o = this.big; if (k.booting) { if (!this.booted) { this.booted = true; o.setAssemble(0, true); } o.setAssemble(k.build); } else if (this.booted) { this.booted = false; o.setAssemble(1); }
      o.setAgents(k.jobs); o.setMemories(k.memories);
    }
    // Rings leave it while it speaks, spaced by the voice's real level, as on Jarvis's home screen. No sound, no ring.
    const now = performance.now(); if (this.Pulse || k.state === 'speaking' && k.level > .04 && now - this.rang > 480) { this.Pulse = false; this.rang = now; o.emitPulse(); }
    o.setState(k.state); const t = o.frame(performance.now()); this.tex = (this.gl!.properties.get(t) as { __webglTexture: WebGLTexture }).__webglTexture; this.gl!.resetState(); this.Frames++;
  }
  /** The running tools' satellites, in the cockpit's own places. */
  Agents(k: { X: number; Y: number }) { return this.isSmall || !this.big ? [] : this.big.agentPoints().map(p => ({ x: k.X + p.x * this.half, y: k.Y + p.y * this.half, on: p.on })); }
  Draw(k: OrbLook) {
    if (!this.tex) return; const e = this.e, r = k.R, h = this.half; e.Layer();
    // Something for its light to stand against when the desktop behind is white. Over the cockpit's own dark glass it is not needed as much.
    e.Quad(Fx.Disc, k.X - r * 2.3, k.Y - r * 2.3, r * 4.6, r * 4.6, al(lerp4(Tone.Black, [.10, .004, .010, 1], k.deep).map((c, i) => i < 3 ? c * (k.hud ? .25 : 1) : c) as V4, (this.isSmall ? .85 : .80) * Mo.Sat(k.build * 2)), [r * 2.25, 1, 0, 0], [r * 4.6, 0, 0, 0]);
    const fade = this.isSmall ? .86 : .70; e.Quad(Fx.Orb, k.X - h, k.Y - h, h * 2, h * 2, [1, 1, 1, 1], [fade, Theme.shown === 'blue' || Theme.shown === 'core' && Theme.coreRest ? k.deep : 1, 0, 0], undefined, undefined, this.tex);
    const g = e.Glowing; g.tex = this.tex; g.at[0] = k.X; g.at[1] = k.Y; g.at[2] = h; g.at[3] = fade;
  }
}
