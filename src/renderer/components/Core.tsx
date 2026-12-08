import { useEffect, useRef } from 'react';
import type { CoreState } from '../state/coreState';
import { MOTION_EVENT, motionPreference } from '../services/motion';
import { BUDGETS, QUALITY_EVENT, currentQuality, type CoreBudget, type Quality } from '../services/quality';

/**
 * The AI core: a procedural reactor drawn on one canvas. Every layer shows something real.
 *
 *   offline       grey, almost still
 *   starting      a dashed arc chases round the outside while the engine and the line come up
 *   idle          slow breathing, particles drifting in orbit
 *   listening     the inner rings and particles follow the microphone level
 *   transcribing  the same, with the voice ring riding the live level of the user's speech
 *   thinking      the arc rings spin up and counter-rotate, the tick ring sweeps
 *   memory        lines join neighbouring particles: the neural pattern (a memory tool is running)
 *   vision        a scan line sweeps the disc in electric blue (a tool is reading the screen)
 *   tool          fast, tight rotation with segment markers (a tool is running)
 *   speaking      rings of light ripple outward with the level of Jarvis's own voice
 *   approval      amber, held still: a question is waiting for the user
 *   completed     one green pulse, then back to rest
 *   error         red and slow
 *
 * The microphone and voice levels are the real ones (`levels`, read each drawn frame); with no
 * audio they are 0 and nothing pretends otherwise.
 *
 * Cost: `frameInterval` draws only as often as the state needs, the page being hidden stops the
 * loop, and the quality budget (services/quality.ts) bounds particles, glow and links.
 * Reduced motion: one still frame per state, no animation loop.
 */
interface Props {
  state: CoreState;
  /** Microphone and bot voice levels, 0–1, read every frame. */
  levels?: () => { mic: number; bot: number };
  label: string;
}

type Rgb = [number, number, number];
type Mode = { spin: number; breathe: number; energy: number; hue: Rgb; dim: number };

const CYAN: Rgb = [0, 217, 255];
const ICE: Rgb = [140, 234, 255];
const ELECTRIC: Rgb = [0, 136, 255];
const GREEN: Rgb = [57, 255, 182];
const AMBER: Rgb = [255, 179, 71];
const RED: Rgb = [255, 59, 92];
const GREY: Rgb = [114, 150, 168];
const SPARK: Rgb = [213, 245, 255];

export function modeOf(s: CoreState): Mode {
  switch (s) {
    case 'thinking':
      return { spin: 3.2, breathe: 0.6, energy: 0.75, hue: CYAN, dim: 1 };
    case 'tool':
      return { spin: 4.2, breathe: 0.4, energy: 0.85, hue: CYAN, dim: 1 };
    case 'memory':
      return { spin: 1.4, breathe: 0.8, energy: 0.7, hue: ICE, dim: 1 };
    case 'vision':
      return { spin: 1, breathe: 0.5, energy: 0.8, hue: ELECTRIC, dim: 1 };
    case 'speaking':
      return { spin: 1.2, breathe: 0.4, energy: 0.9, hue: CYAN, dim: 1 };
    case 'listening':
    case 'transcribing':
      return { spin: 0.8, breathe: 1, energy: 0.6, hue: ICE, dim: 1 };
    case 'starting':
      return { spin: 2, breathe: 0.8, energy: 0.45, hue: ICE, dim: 0.85 };
    case 'approval':
      return { spin: 0.12, breathe: 1.6, energy: 0.7, hue: AMBER, dim: 1 };
    case 'completed':
      return { spin: 0.6, breathe: 1, energy: 0.8, hue: GREEN, dim: 1 };
    case 'error':
      return { spin: 0.25, breathe: 0.5, energy: 0.35, hue: RED, dim: 0.9 };
    case 'offline':
      return { spin: 0.08, breathe: 0.5, energy: 0.16, hue: GREY, dim: 0.55 };
    default:
      return { spin: 0.5, breathe: 1, energy: 0.4, hue: CYAN, dim: 0.9 };
  }
}

/** States that change slowly: they do not need every display frame. */
const CALM: readonly CoreState[] = ['idle', 'offline', 'error', 'approval'];
export const UNFOCUSED_CALM_FPS = 12;
export const UNFOCUSED_ACTIVE_FPS = 30;

/** The least time between two drawn frames, in ms. 0 = draw every display frame. */
export function frameInterval(state: CoreState, focused: boolean, budget: CoreBudget = BUDGETS.balanced): number {
  const calm = CALM.includes(state);
  const cap = (fps: number, limit: number) => (limit > 0 ? Math.min(fps, limit) : fps);
  if (!focused) return 1000 / (calm ? cap(UNFOCUSED_CALM_FPS, budget.calmFps) : cap(UNFOCUSED_ACTIVE_FPS, budget.activeFps));
  if (calm) return 1000 / budget.calmFps;
  return budget.activeFps > 0 ? 1000 / budget.activeFps : 0;
}

interface Particle {
  r: number;
  a: number;
  speed: number;
  size: number;
  twinkle: number;
}

export function makeParticles(n: number): Particle[] {
  // A fixed seed so the core looks the same on every start.
  let seed = 7;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  return Array.from({ length: n }, () => ({
    r: 0.28 + rand() * 0.7,
    a: rand() * Math.PI * 2,
    speed: (0.04 + rand() * 0.16) * (rand() > 0.5 ? 1 : -1),
    size: 0.6 + rand() * 1.6,
    twinkle: rand() * Math.PI * 2,
  }));
}

const rgba = ([r, g, b]: Rgb, a: number) => `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

export function Core({ state, levels, label }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const levelsRef = useRef(levels);
  levelsRef.current = levels;

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    let quality: Quality = currentQuality();
    let budget = BUDGETS[quality];
    let particles = makeParticles(budget.particles);
    const ripples: { born: number }[] = [];
    const points: { x: number; y: number }[] = [];
    let lastRipple = 0;
    let pulseBorn = 0;
    let shown: CoreState | '' = '';
    let size = 0;
    let frame = 0;
    let angle = 0;
    let last = performance.now();
    // Smoothed values, so changes of state glide instead of jumping.
    let spin = 0.5;
    let energy = 0.4;
    let dim = 0.9;
    let link = 0;
    let scan = 0;
    let mic = 0;
    let bot = 0;
    let hue: Rgb = [...CYAN];
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const isReduced = () => Boolean(reduced?.matches) || motionPreference();

    const resize = () => {
      const box = el.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, quality === 'lightweight' ? 1 : 2);
      size = Math.max(10, Math.min(box.width, box.height));
      el.width = Math.round(box.width * dpr);
      el.height = Math.round(box.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (now: number, still: boolean) => {
      const dt = still ? 0 : Math.min(0.1, (now - last) / 1000);
      last = now;
      const s = stateRef.current;
      if (s !== shown) {
        if (s === 'completed') pulseBorn = now;
        shown = s;
      }
      const target = modeOf(s);
      const k = still ? 1 : Math.min(1, dt * 3);
      spin += (target.spin - spin) * k;
      energy += (target.energy - energy) * k;
      dim += (target.dim - dim) * k;
      link += ((s === 'memory' ? 1 : s === 'thinking' ? 0.25 : 0) - link) * k;
      scan += ((s === 'vision' ? 1 : 0) - scan) * k;
      hue = hue.map((c, i) => c + (target.hue[i] - c) * k) as Rgb;
      const lv = levelsRef.current?.() ?? { mic: 0, bot: 0 };
      mic += (Math.min(1, lv.mic * 2.2) - mic) * (still ? 1 : Math.min(1, dt * 12));
      bot += (Math.min(1, lv.bot * 2.2) - bot) * (still ? 1 : Math.min(1, dt * 14));
      angle += dt * spin;
      const t = still ? 1.3 : now / 1000;
      const speaking = s === 'speaking';
      const listening = s === 'listening' || s === 'transcribing';
      // The voice ring rides the real level only. No level, no movement.
      const voice = speaking ? bot : listening ? mic : 0;
      const breath = 0.5 + 0.5 * Math.sin(t * 1.4 * target.breathe);

      const box = el.getBoundingClientRect();
      const cx = box.width / 2;
      const cy = box.height / 2;
      const R = size * 0.46;
      ctx.clearRect(0, 0, box.width, box.height);
      ctx.globalCompositeOperation = 'lighter';

      // 1. Glow behind everything.
      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.15);
      glow.addColorStop(0, rgba(hue, (0.26 + energy * 0.22 + voice * 0.25) * dim));
      glow.addColorStop(0.35, rgba(hue, (0.08 + energy * 0.07) * dim));
      glow.addColorStop(1, rgba(hue, 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 1.15, 0, Math.PI * 2);
      ctx.fill();

      // 2. Tick ring: a slow sweep; ticks lengthen with the voice.
      const ticks = quality === 'lightweight' ? 60 : 120;
      for (let i = 0; i < ticks; i++) {
        const a = (i / ticks) * Math.PI * 2 + angle * 0.15;
        const major = i % (ticks / 12) === 0;
        const wave = voice * (0.5 + 0.5 * Math.sin(i * 0.7 + t * 8)) * R * 0.08;
        const r1 = R * 0.94;
        const r2 = r1 - (major ? R * 0.06 : R * 0.025) - wave;
        const sweep = 0.5 + 0.5 * Math.cos(a - angle * 1.6);
        ctx.strokeStyle = rgba(hue, (0.16 + sweep * 0.45 * energy + (major ? 0.15 : 0)) * dim);
        ctx.lineWidth = major ? 1.6 : 1;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
        ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
        ctx.stroke();
      }

      // 3. Arc rings with gaps, counter-rotating.
      const rings = [
        { r: 0.8, w: 2, segs: 3, gap: 0.5, dir: 1, alpha: 0.55 },
        { r: 0.68, w: 5, segs: 6, gap: 0.35, dir: -1.4, alpha: 0.35 },
        { r: 0.56, w: 1.5, segs: 2, gap: 0.9, dir: 2.1, alpha: 0.7 },
      ];
      if (budget.glow > 0) {
        ctx.shadowColor = rgba(hue, 0.8);
        ctx.shadowBlur = budget.glow;
      }
      for (const ring of rings) {
        const rr = R * ring.r * (1 + voice * 0.04 + (listening ? mic * 0.05 : 0));
        const span = (Math.PI * 2) / ring.segs;
        ctx.lineWidth = ring.w;
        ctx.strokeStyle = rgba(hue, ring.alpha * (0.55 + energy * 0.6) * dim);
        for (let seg = 0; seg < ring.segs; seg++) {
          const start = seg * span + angle * ring.dir;
          ctx.beginPath();
          ctx.arc(cx, cy, rr, start, start + span - ring.gap);
          ctx.stroke();
        }
      }
      ctx.shadowBlur = 0;

      // Starting: a short dashed arc chasing round the outside.
      if (s === 'starting') {
        ctx.setLineDash([4, 6]);
        ctx.lineWidth = 2;
        ctx.strokeStyle = rgba(hue, 0.8);
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.88, t * 3, t * 3 + Math.PI * 0.8);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Approval: a closed, steady ring. Nothing moves on until the user answers.
      if (s === 'approval') {
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = rgba(AMBER, 0.55 + breath * 0.4);
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.88, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Tool: four markers on the outer ring, turning with the work.
      if (s === 'tool') {
        ctx.fillStyle = rgba(SPARK, 0.85);
        for (let i = 0; i < 4; i++) {
          const a = angle * 0.9 + (i * Math.PI) / 2;
          ctx.beginPath();
          ctx.arc(cx + Math.cos(a) * R * 0.88, cy + Math.sin(a) * R * 0.88, 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 4. Ripples while speaking, spaced by the real voice level.
      if (speaking && !still && bot > 0.04 && now - lastRipple > 420 - bot * 220) {
        ripples.push({ born: now });
        lastRipple = now;
      }
      for (let i = ripples.length - 1; i >= 0; i--) {
        const age = (now - ripples[i].born) / 1600;
        if (age >= 1 || !speaking) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = rgba(hue, (1 - age) * 0.5);
        ctx.beginPath();
        ctx.arc(cx, cy, R * (0.3 + age * 0.75), 0, Math.PI * 2);
        ctx.stroke();
      }

      // Completed: one pulse outward.
      if (s === 'completed' && !still) {
        const age = (now - pulseBorn) / 1100;
        if (age < 1) {
          ctx.lineWidth = 3 * (1 - age) + 0.5;
          ctx.strokeStyle = rgba(GREEN, (1 - age) * 0.8);
          ctx.beginPath();
          ctx.arc(cx, cy, R * (0.25 + age * 0.8), 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // 5. Particles in orbit; listening pulls them in, speaking pushes them out.
      points.length = 0;
      for (const pt of particles) {
        if (!still) pt.a += pt.speed * dt * (0.6 + spin * 0.5);
        const pull = listening ? -mic * 0.12 : speaking ? voice * 0.08 : 0;
        const r = R * (pt.r + pull + 0.015 * Math.sin(t * 1.3 + pt.twinkle));
        const x = cx + Math.cos(pt.a) * r;
        const y = cy + Math.sin(pt.a) * r;
        if (link > 0.02) points.push({ x, y });
        const tw = 0.45 + 0.55 * Math.sin(t * 2 + pt.twinkle);
        ctx.fillStyle = rgba(SPARK, (0.22 + tw * 0.55) * dim);
        ctx.beginPath();
        ctx.arc(x, y, pt.size * (0.8 + energy * 0.4), 0, Math.PI * 2);
        ctx.fill();
      }

      // Neural links: lines between particles that are close to each other (bounded by the budget).
      if (link > 0.02) {
        const reach = R * 0.2;
        let drawn = 0;
        ctx.lineWidth = 0.8;
        for (let i = 0; i < points.length && drawn < budget.links; i++) {
          for (let j = i + 1; j < points.length && drawn < budget.links; j++) {
            const dx = points[i].x - points[j].x;
            const dy = points[i].y - points[j].y;
            const d = Math.hypot(dx, dy);
            if (d > reach) continue;
            ctx.strokeStyle = rgba(hue, (1 - d / reach) * 0.5 * link);
            ctx.beginPath();
            ctx.moveTo(points[i].x, points[i].y);
            ctx.lineTo(points[j].x, points[j].y);
            ctx.stroke();
            drawn++;
          }
        }
      }

      // Vision: a scan line travelling down the disc, clipped to it.
      if (scan > 0.02) {
        const y = cy - R * 0.9 + ((t * 0.55) % 1) * R * 1.8;
        const half = Math.sqrt(Math.max(0, (R * 0.9) ** 2 - (y - cy) ** 2));
        const band = ctx.createLinearGradient(0, y - R * 0.12, 0, y);
        band.addColorStop(0, rgba(ELECTRIC, 0));
        band.addColorStop(1, rgba(ELECTRIC, 0.28 * scan));
        ctx.fillStyle = band;
        ctx.fillRect(cx - half, y - R * 0.12, half * 2, R * 0.12);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = rgba(ICE, 0.9 * scan);
        ctx.beginPath();
        ctx.moveTo(cx - half, y);
        ctx.lineTo(cx + half, y);
        ctx.stroke();
      }

      // 6. The nucleus: a bright disc that breathes and swells with the voice.
      const heart = R * (0.17 + breath * 0.025 * target.breathe + voice * 0.06 + (listening ? mic * 0.05 : 0));
      const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, heart * 2.2);
      core.addColorStop(0, rgba([240, 253, 255], 0.95 * dim));
      core.addColorStop(0.25, rgba(hue, 0.85 * dim));
      core.addColorStop(0.55, rgba(hue, 0.25 * dim));
      core.addColorStop(1, rgba(hue, 0));
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(cx, cy, heart * 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = rgba(hue, 0.7 * dim);
      ctx.beginPath();
      ctx.arc(cx, cy, heart * 1.25, 0, Math.PI * 2);
      ctx.stroke();

      ctx.globalCompositeOperation = 'source-over';
    };

    resize();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { resize(); if (isReduced()) draw(performance.now(), true); }) : null;
    observer?.observe(el);

    const loop = (now: number) => {
      // Skipped frames cost nothing: the canvas is only redrawn when the interval has passed.
      // 2 ms of slack so a 60 Hz display gives a steady 30 instead of alternating 20 / 30.
      if (now - last >= frameInterval(stateRef.current, document.hasFocus(), budget) - 2) draw(now, false);
      frame = requestAnimationFrame(loop);
    };
    let stillTimer: ReturnType<typeof setInterval> | null = null;
    const halt = () => {
      cancelAnimationFrame(frame);
      if (stillTimer) clearInterval(stillTimer);
      stillTimer = null;
    };
    const start = () => {
      halt();
      // A page nobody can see draws nothing at all.
      if (document.visibilityState === 'hidden') return;
      if (isReduced()) {
        // No animation: redraw a still frame when the state changes.
        let painted = '';
        const paint = () => {
          if (painted === stateRef.current) return;
          painted = stateRef.current;
          draw(performance.now(), true);
        };
        paint();
        stillTimer = setInterval(paint, 250);
      } else {
        last = performance.now();
        frame = requestAnimationFrame(loop);
      }
    };
    const requality = () => {
      quality = currentQuality();
      budget = BUDGETS[quality];
      particles = makeParticles(budget.particles);
      resize();
      start();
    };
    start();
    reduced?.addEventListener?.('change', start);
    window.addEventListener(MOTION_EVENT, start);
    window.addEventListener(QUALITY_EVENT, requality);
    document.addEventListener('visibilitychange', start);
    return () => {
      window.removeEventListener(MOTION_EVENT, start);
      window.removeEventListener(QUALITY_EVENT, requality);
      document.removeEventListener('visibilitychange', start);
      halt();
      observer?.disconnect();
      reduced?.removeEventListener?.('change', start);
    };
  }, []);

  return <canvas ref={canvas} className="nx-core-canvas" role="img" aria-label={label} data-core-state={state} />;
}
