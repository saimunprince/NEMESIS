import { useEffect, useRef } from 'react';
import type { CoreState } from '../state/coreState';
import { GENTLE_FRAME_MS, GENTLE_PACE, GENTLE_SWING, MOTION_EVENT, reducedMotion } from '../services/motion';
import { BUDGETS, QUALITY_EVENT, currentQuality, type CoreBudget, type Quality } from '../services/quality';
import { THEME_EVENT, shownTheme, themedRgb } from '../services/theme';

/**
 * The AI core: a sphere of points drawn on one canvas, turning slowly. Every change shows
 * something real.
 *
 *   offline       grey, almost still
 *   starting      a band of light climbs the sphere while the engine and the line come up
 *   idle          slow turn, slow breathing
 *   listening     the shell draws in with the microphone level
 *   transcribing  the same, riding the live level of the user's speech
 *   thinking      faster turn, a wave travels over the surface
 *   memory        lines join neighbouring points (a memory tool is running)
 *   vision        a scan line passes down the sphere (a tool is reading the screen)
 *   tool          the fastest turn, with the wave (a tool is running)
 *   speaking      the shell and the heart swell with the level of Jarvis's own voice
 *   approval      amber, held inside a steady ring: a question is waiting for the user
 *   completed     one green pulse, then back to rest
 *   error         red and slow
 *
 * The microphone and voice levels are the real ones (`levels`, read each drawn frame); with no
 * audio they are 0 and nothing pretends otherwise.
 *
 * Cost: `frameInterval` draws only as often as the state needs, the page being hidden stops the
 * loop, and the quality budget (services/quality.ts) bounds points, glow and links.
 * Reduced motion (plan R17): the sphere keeps turning and breathing, as the owner's rule wants,
 * at GENTLE_PACE of its speed, with smaller swings and at most 1000 / GENTLE_FRAME_MS frames a second.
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
export const UNFOCUSED_CALM_FPS = 30;
export const UNFOCUSED_ACTIVE_FPS = 60;

/** Time after the orb is built during which it never rests (it may still be putting itself together). */
export const REST_AFTER_BUILD_MS = 4000;

/**
 * Whether the 3D orb stops drawing: nothing is happening (a calm state) and a page covers the
 * home, so the orb cannot be seen at all. Every drawn frame costs about 1 to 1.5 % of a CPU thread
 * at the cinematic level (measured 13 Dec 2026).
 *
 * Owner's rule (13 Dec 2026): the orb is always in motion while it can be seen. It does not rest
 * because the window lost the focus or the pointer went elsewhere.
 * The rest itself is never sudden: the orb eases to a standstill (Orb.setRest).
 */
export function orbShouldRest({ state, covered, sinceBuildMs }: { state: CoreState; covered: boolean; sinceBuildMs: number }): boolean {
  if (sinceBuildMs < REST_AFTER_BUILD_MS) return false;
  return covered && CALM.includes(state);
}

/** The least time between two drawn frames, in ms. 0 = draw every display frame. */
export function frameInterval(state: CoreState, focused: boolean, budget: CoreBudget = BUDGETS.balanced): number {
  const calm = CALM.includes(state);
  const cap = (fps: number, limit: number) => (limit > 0 ? Math.min(fps, limit) : fps);
  if (!focused) return 1000 / (calm ? cap(UNFOCUSED_CALM_FPS, budget.calmFps) : cap(UNFOCUSED_ACTIVE_FPS, budget.activeFps));
  if (calm) return budget.calmFps > 0 ? 1000 / budget.calmFps : 0;
  return budget.activeFps > 0 ? 1000 / budget.activeFps : 0;
}

/**
 * One drawn frame's time steps, in seconds. `follow` is the real time passed (at most 0.1 s): the
 * glide towards a new state and the microphone and voice levels use it, so they show as fast with
 * reduced motion as without. `motion` is what the turning, breathing and waves advance by: under
 * reduced motion GENTLE_PACE of it.
 */
export function coreSteps(elapsedMs: number, gentle: boolean): { follow: number; motion: number } {
  const follow = Math.min(0.1, Math.max(0, elapsedMs) / 1000);
  return { follow, motion: follow * (gentle ? GENTLE_PACE : 1) };
}

/** frameInterval, held to at least GENTLE_FRAME_MS under reduced motion (the orb still moves). */
export function coreFrameGap(state: CoreState, focused: boolean, budget: CoreBudget = BUDGETS.balanced, gentle = false): number {
  const gap = frameInterval(state, focused, budget);
  return gentle ? Math.max(GENTLE_FRAME_MS, gap) : gap;
}

interface Particle {
  /** Position in the unit ball (the shell sits near radius 1). */
  x: number;
  y: number;
  z: number;
  shell: boolean;
  size: number;
  twinkle: number;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

export function makeParticles(n: number): Particle[] {
  // A fixed seed so the core looks the same on every start.
  let seed = 7;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  return Array.from({ length: n }, (_, i) => {
    // Directions spread evenly over the sphere; about a quarter of the points fill the inside,
    // denser towards the middle, so the sphere has a bright heart.
    const u = 1 - (2 * (i + 0.5)) / n;
    const ring = Math.sqrt(1 - u * u);
    const phi = i * GOLDEN;
    const shell = rand() > 0.26;
    const rad = shell ? 0.95 + rand() * 0.07 : 0.1 + 0.6 * rand() ** 1.7;
    return { x: ring * Math.cos(phi) * rad, y: u * rad, z: ring * Math.sin(phi) * rad, shell, size: 0.7 + rand() * 0.9, twinkle: rand() * Math.PI * 2 };
  });
}

const rgba = ([r, g, b]: Rgb, a: number) => `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
const mix = (a: Rgb, b: Rgb, k: number): Rgb => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const TILT = 0.32;
const TILT_COS = Math.cos(TILT);
const TILT_SIN = Math.sin(TILT);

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
    const points: { x: number; y: number }[] = [];
    let pulseBorn = 0;
    let shown: CoreState | '' = '';
    let size = 0;
    let frame = 0;
    let angle = 0;
    let last = performance.now();
    // The core's own clock: under reduced motion it runs at GENTLE_PACE, so everything slows together.
    let clock = last / 1000;
    // Smoothed values, so changes of state glide instead of jumping.
    let spin = 0.5;
    let energy = 0.4;
    let dim = 0.9;
    let link = 0;
    let scan = 0;
    let stir = 0;
    let mic = 0;
    let bot = 0;
    let hue: Rgb = [...CYAN];
    // The colour theme turns the cyan and blue shades to its own; amber, green and red keep their meaning.
    let theme = shownTheme();
    const tint = (rgb: Rgb, s: CoreState): Rgb => themedRgb(rgb, s === 'vision' || s === 'approval' || s === 'completed' || s === 'error' ? s : 'idle', theme);
    // The system's choice can change while the app runs; reducedMotion() also asks whether to follow it.
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let gentle = reducedMotion();

    const resize = () => {
      const box = el.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, quality === 'lightweight' ? 1 : 2);
      size = Math.max(10, Math.min(box.width, box.height));
      el.width = Math.round(box.width * dpr);
      el.height = Math.round(box.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (now: number) => {
      const swing = gentle ? GENTLE_SWING : 1;
      // Reduced motion slows the movement (dt), never how soon a new state or level shows (step).
      const { follow: step, motion: dt } = coreSteps(now - last, gentle);
      last = now;
      clock += dt;
      const s = stateRef.current;
      if (s !== shown) {
        if (s === 'completed') pulseBorn = now;
        shown = s;
      }
      const target = modeOf(s);
      const k = Math.min(1, step * 3);
      spin += (target.spin - spin) * k;
      energy += (target.energy - energy) * k;
      dim += (target.dim - dim) * k;
      link += ((s === 'memory' ? 1 : 0) - link) * k;
      scan += ((s === 'vision' ? 1 : 0) - scan) * k;
      stir += ((s === 'thinking' || s === 'tool' ? 1 : s === 'memory' ? 0.4 : 0) - stir) * k;
      const targetHue = tint(target.hue, s);
      hue = hue.map((c, i) => c + (targetHue[i] - c) * k) as Rgb;
      const lv = levelsRef.current?.() ?? { mic: 0, bot: 0 };
      mic += (Math.min(1, lv.mic * 2.2) - mic) * Math.min(1, step * 12);
      bot += (Math.min(1, lv.bot * 2.2) - bot) * Math.min(1, step * 14);
      angle += dt * spin * 0.35;
      const t = clock;
      const speaking = s === 'speaking';
      const listening = s === 'listening' || s === 'transcribing';
      // The sphere moves with the real level only. No level, no movement.
      const voice = speaking ? bot : listening ? mic : 0;
      const breath = 0.5 + 0.5 * Math.sin(t * 1.4 * target.breathe);
      const pulse = s === 'completed' ? Math.max(0, 1 - (now - pulseBorn) / 1100) : 0;

      const box = el.getBoundingClientRect();
      const cx = box.width / 2;
      const cy = box.height / 2;
      const R = size * 0.46;
      ctx.clearRect(0, 0, box.width, box.height);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 1;

      // 1. A soft halo, kept low: the points carry the picture.
      if (budget.glow > 0) {
        const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.2);
        halo.addColorStop(0, rgba(hue, (0.07 + energy * 0.05 + voice * 0.08) * dim));
        halo.addColorStop(1, rgba(hue, 0));
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(cx, cy, R * 1.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // 2. The sphere of points: turning, tilted towards the viewer, far side dimmer.
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const scanY = cy - R + ((t * 0.5) % 1) * R * 2;
      const startY = ((t * 0.7) % 1) * 2 - 1;
      const shellColour = rgba(mix(SPARK, hue, 0.5), 1);
      const heartColour = rgba(mix(SPARK, hue, 0.2), 1);
      const scanColour = rgba(tint(ICE, 'idle'), 1);
      points.length = 0;
      let n = 0;
      for (const p of particles) {
        n += 1;
        // Thinking and tools send a wave over the surface; the voice makes the shell swell.
        const wave = p.shell ? stir * 0.035 * swing * Math.sin(p.y * 7 - t * 3.2 + p.twinkle * 0.3) : 0;
        const swell = 1 + wave + pulse * 0.08 + (p.shell ? voice * 0.11 * (0.55 + 0.45 * Math.sin(p.twinkle + t * 9)) - (listening ? mic * 0.04 : 0) : voice * 0.25) + breath * 0.012 * target.breathe;
        const x1 = p.x * cos + p.z * sin;
        const z1 = -p.x * sin + p.z * cos;
        const y2 = p.y * TILT_COS - z1 * TILT_SIN;
        const z2 = p.y * TILT_SIN + z1 * TILT_COS;
        const depth = (z2 + 1) / 2;
        const scale = (0.86 + z2 * 0.14) * swell;
        const px = cx + x1 * R * scale;
        const py = cy + y2 * R * scale;
        const tw = 0.72 + 0.28 * swing * Math.sin(t * 1.7 + p.twinkle);
        let alpha = (p.shell ? 0.14 + depth * 0.7 : 0.3 + depth * 0.5) * tw * dim * (0.7 + energy * 0.45) + pulse * 0.25;
        let colour = p.shell ? shellColour : heartColour;
        if (scan > 0.02 && Math.abs(py - scanY) < R * 0.05) {
          alpha = Math.min(1, alpha + 0.6 * scan);
          colour = scanColour;
        }
        // Starting: a band of light climbs the sphere while the engine and the line come up.
        if (s === 'starting') alpha *= 0.45 + 0.9 * Math.max(0, 1 - Math.abs(p.y - startY) * 3);
        if (alpha < 0.02) continue;
        const d = p.size * (0.7 + depth * 0.8);
        ctx.globalAlpha = Math.min(1, alpha);
        ctx.fillStyle = colour;
        ctx.fillRect(px - d / 2, py - d / 2, d, d);
        if (link > 0.02 && p.shell && z2 > 0.25 && n % 9 === 0) points.push({ x: px, y: py });
      }
      ctx.globalAlpha = 1;

      // Memory: lines join neighbouring points on the near side (bounded by the budget).
      if (link > 0.02) {
        const reach = R * 0.34;
        let drawn = 0;
        ctx.lineWidth = 0.7;
        for (let i = 0; i < points.length && drawn < budget.links; i++) {
          for (let j = i + 1; j < points.length && drawn < budget.links; j++) {
            const dist = Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y);
            if (dist > reach) continue;
            ctx.strokeStyle = rgba(hue, (1 - dist / reach) * 0.45 * link);
            ctx.beginPath();
            ctx.moveTo(points[i].x, points[i].y);
            ctx.lineTo(points[j].x, points[j].y);
            ctx.stroke();
            drawn++;
          }
        }
      }

      // Approval: a closed, steady ring. Nothing moves on until the user answers.
      if (s === 'approval') {
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = rgba(AMBER, 0.45 + breath * 0.35);
        ctx.beginPath();
        ctx.arc(cx, cy, R * 1.08, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 3. The heart: a small bright point that swells with the voice.
      const heart = R * (0.2 + breath * 0.02 * target.breathe + voice * 0.12 + pulse * 0.06);
      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, heart);
      glow.addColorStop(0, rgba([245, 253, 255], (0.75 + voice * 0.25) * dim));
      glow.addColorStop(0.3, rgba(mix(SPARK, hue, 0.45), 0.32 * dim));
      glow.addColorStop(1, rgba(hue, 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, heart, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalCompositeOperation = 'source-over';
    };

    resize();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => resize()) : null;
    observer?.observe(el);

    const loop = (now: number) => {
      // Skipped frames cost nothing: the canvas is only redrawn when the interval has passed.
      // 2 ms of slack so a 60 Hz display gives a steady 30 instead of alternating 20 / 30.
      if (now - last >= coreFrameGap(stateRef.current, document.hasFocus(), budget, gentle) - 2) draw(now);
      frame = requestAnimationFrame(loop);
    };
    const halt = () => {
      cancelAnimationFrame(frame);
    };
    const start = () => {
      halt();
      gentle = reducedMotion();
      // A page nobody can see draws nothing at all. Reduced motion never stops the loop (owner's rule).
      if (document.visibilityState === 'hidden') return;
      last = performance.now();
      frame = requestAnimationFrame(loop);
    };
    const requality = () => {
      quality = currentQuality();
      budget = BUDGETS[quality];
      particles = makeParticles(budget.particles);
      resize();
      start();
    };
    const retheme = () => {
      theme = shownTheme();
      start();
    };
    start();
    reduced?.addEventListener?.('change', start);
    window.addEventListener(THEME_EVENT, retheme);
    window.addEventListener(MOTION_EVENT, start);
    window.addEventListener(QUALITY_EVENT, requality);
    document.addEventListener('visibilitychange', start);
    return () => {
      window.removeEventListener(MOTION_EVENT, start);
      window.removeEventListener(QUALITY_EVENT, requality);
      window.removeEventListener(THEME_EVENT, retheme);
      document.removeEventListener('visibilitychange', start);
      halt();
      observer?.disconnect();
      reduced?.removeEventListener?.('change', start);
    };
  }, []);

  return <canvas ref={canvas} className="nx-core-canvas" role="img" aria-label={label} data-core-state={state} />;
}
