import { useEffect, useRef } from 'react';
import type { Presence } from '../state/chatMachine';
import { MOTION_EVENT, motionPreference } from '../services/motion';

/**
 * The centrepiece: a reactor drawn on a canvas, alive in every state.
 *
 *   ready / offline   slow breathing, particles drifting in orbit
 *   listening/hearing the inner rings and particles follow the microphone level
 *   thinking/working  the arc rings spin up and counter-rotate, the tick ring sweeps
 *   speaking          rings of light ripple outward with the voice, ticks ride the level
 *   connecting        a dashed ring chases itself
 *   error             the whole core turns red and slows down
 *
 * Reduced motion: one still frame per state, no animation loop.
 *
 * Frame rate follows need (frameInterval): the slow states (ready, offline, error) and a
 * window that is not in front do not need every display frame, and drawing them all kept the
 * GPU busy while nothing was happening.
 */
interface Props {
  presence: Presence;
  /** Microphone and bot voice levels, 0–1, read every frame. */
  levels?: () => { mic: number; bot: number };
  label: string;
}

type Mode = { spin: number; breathe: number; energy: number; hue: [number, number, number]; dim: number };

const CYAN: [number, number, number] = [34, 211, 238];
const ICE: [number, number, number] = [125, 211, 252];
const RED: [number, number, number] = [248, 113, 113];

function modeOf(p: Presence): Mode {
  switch (p) {
    case 'thinking':
    case 'working':
      return { spin: 3.2, breathe: 0.6, energy: 0.75, hue: CYAN, dim: 1 };
    case 'speaking':
      return { spin: 1.2, breathe: 0.4, energy: 0.9, hue: CYAN, dim: 1 };
    case 'listening':
    case 'hearing':
      return { spin: 0.8, breathe: 1, energy: 0.6, hue: ICE, dim: 1 };
    case 'connecting':
      return { spin: 2, breathe: 0.8, energy: 0.45, hue: ICE, dim: 0.85 };
    case 'error':
      return { spin: 0.25, breathe: 0.5, energy: 0.35, hue: RED, dim: 0.9 };
    case 'offline':
      return { spin: 0.35, breathe: 1, energy: 0.28, hue: ICE, dim: 0.7 };
    default:
      return { spin: 0.5, breathe: 1, energy: 0.4, hue: CYAN, dim: 0.9 };
  }
}

interface Particle {
  r: number;
  a: number;
  speed: number;
  size: number;
  twinkle: number;
}

function makeParticles(n: number): Particle[] {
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

const CALM: readonly Presence[] = ['ready', 'offline', 'error'];
/** Frames per second for the calm states, for a window that is not in front (calm / active). */
export const CALM_FPS = 30;
export const UNFOCUSED_CALM_FPS = 12;
export const UNFOCUSED_ACTIVE_FPS = 30;

/** The least time between two drawn frames, in ms. 0 = draw every display frame. */
export function frameInterval(presence: Presence, focused: boolean): number {
  const calm = CALM.includes(presence);
  if (!focused) return 1000 / (calm ? UNFOCUSED_CALM_FPS : UNFOCUSED_ACTIVE_FPS);
  return calm ? 1000 / CALM_FPS : 0;
}

const rgba = ([r, g, b]: [number, number, number], a: number) => `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

export function Core({ presence, levels, label }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const presenceRef = useRef(presence);
  presenceRef.current = presence;
  const levelsRef = useRef(levels);
  levelsRef.current = levels;

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    const particles = makeParticles(110);
    const ripples: { born: number }[] = [];
    let lastRipple = 0;
    let size = 0;
    let frame = 0;
    let angle = 0;
    let last = performance.now();
    // Smoothed values, so changes of state glide instead of jumping.
    let spin = 0.5;
    let energy = 0.4;
    let mic = 0;
    let bot = 0;
    let hue: [number, number, number] = [...CYAN];
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const isReduced = () => Boolean(reduced?.matches) || motionPreference();

    const resize = () => {
      const box = el.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      size = Math.max(10, Math.min(box.width, box.height));
      el.width = Math.round(box.width * dpr);
      el.height = Math.round(box.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (now: number, still: boolean) => {
      const dt = still ? 0 : Math.min(0.1, (now - last) / 1000);
      last = now;
      const target = modeOf(presenceRef.current);
      const k = still ? 1 : Math.min(1, dt * 3);
      spin += (target.spin - spin) * k;
      energy += (target.energy - energy) * k;
      hue = hue.map((c, i) => c + (target.hue[i] - c) * k) as [number, number, number];
      const lv = levelsRef.current?.() ?? { mic: 0, bot: 0 };
      mic += (Math.min(1, lv.mic * 2.2) - mic) * (still ? 1 : Math.min(1, dt * 12));
      bot += (Math.min(1, lv.bot * 2.2) - bot) * (still ? 1 : Math.min(1, dt * 14));
      angle += dt * spin;
      const t = still ? 1.3 : now / 1000;
      const p = presenceRef.current;
      const speaking = p === 'speaking';
      const listening = p === 'listening' || p === 'hearing';
      const voice = speaking ? Math.max(bot, 0.25 + 0.15 * Math.sin(t * 9)) : listening ? mic : 0;
      const breath = 0.5 + 0.5 * Math.sin(t * 1.4 * target.breathe);

      const box = el.getBoundingClientRect();
      const cx = box.width / 2;
      const cy = box.height / 2;
      const R = size * 0.46;
      ctx.clearRect(0, 0, box.width, box.height);
      ctx.globalCompositeOperation = 'lighter';

      // 1. Glow behind everything.
      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.15);
      glow.addColorStop(0, rgba(hue, (0.32 + energy * 0.25 + voice * 0.25) * target.dim));
      glow.addColorStop(0.35, rgba(hue, 0.1 + energy * 0.08));
      glow.addColorStop(1, rgba(hue, 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 1.15, 0, Math.PI * 2);
      ctx.fill();

      // 2. Tick ring: a slow sweep; ticks lengthen with the voice.
      const ticks = 120;
      for (let i = 0; i < ticks; i++) {
        const a = (i / ticks) * Math.PI * 2 + angle * 0.15;
        const major = i % 10 === 0;
        const wave = voice * (0.5 + 0.5 * Math.sin(i * 0.7 + t * 8)) * R * 0.08;
        const r1 = R * 0.94;
        const r2 = r1 - (major ? R * 0.06 : R * 0.025) - wave;
        const sweep = 0.5 + 0.5 * Math.cos(a - angle * 1.6);
        ctx.strokeStyle = rgba(hue, (0.18 + sweep * 0.45 * energy + (major ? 0.15 : 0)) * target.dim);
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
      for (const ring of rings) {
        const rr = R * ring.r * (1 + voice * 0.04 + (listening ? mic * 0.05 : 0));
        const span = (Math.PI * 2) / ring.segs;
        ctx.lineWidth = ring.w;
        ctx.strokeStyle = rgba(hue, (ring.alpha * (0.55 + energy * 0.6)) * target.dim);
        ctx.shadowColor = rgba(hue, 0.8);
        ctx.shadowBlur = 8;
        for (let s = 0; s < ring.segs; s++) {
          const start = s * span + angle * ring.dir;
          ctx.beginPath();
          ctx.arc(cx, cy, rr, start, start + span - ring.gap);
          ctx.stroke();
        }
      }
      ctx.shadowBlur = 0;

      // Connecting: a short dashed arc chasing round the outside.
      if (p === 'connecting') {
        ctx.setLineDash([4, 6]);
        ctx.lineWidth = 2;
        ctx.strokeStyle = rgba(hue, 0.8);
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.88, t * 3, t * 3 + Math.PI * 0.8);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 4. Ripples while speaking.
      if (speaking && !still && now - lastRipple > 420 - bot * 220) {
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

      // 5. Particles in orbit; listening pulls them in, speaking pushes them out.
      for (const pt of particles) {
        if (!still) pt.a += pt.speed * dt * (0.6 + spin * 0.5);
        const pull = listening ? -mic * 0.12 : speaking ? voice * 0.08 : 0;
        const r = R * (pt.r + pull + 0.015 * Math.sin(t * 1.3 + pt.twinkle));
        const x = cx + Math.cos(pt.a) * r;
        const y = cy + Math.sin(pt.a) * r;
        const tw = 0.45 + 0.55 * Math.sin(t * 2 + pt.twinkle);
        ctx.fillStyle = rgba([186, 230, 253], (0.25 + tw * 0.55) * target.dim);
        ctx.beginPath();
        ctx.arc(x, y, pt.size * (0.8 + energy * 0.4), 0, Math.PI * 2);
        ctx.fill();
      }

      // 6. The heart: a bright disc that breathes and swells with the voice.
      const heart = R * (0.17 + breath * 0.025 * target.breathe + voice * 0.06 + (listening ? mic * 0.05 : 0));
      const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, heart * 2.2);
      core.addColorStop(0, rgba([240, 253, 255], 0.95 * target.dim));
      core.addColorStop(0.25, rgba(hue, 0.85 * target.dim));
      core.addColorStop(0.55, rgba(hue, 0.25));
      core.addColorStop(1, rgba(hue, 0));
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(cx, cy, heart * 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = rgba(hue, 0.7 * target.dim);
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
      if (now - last >= frameInterval(presenceRef.current, document.hasFocus()) - 2) draw(now, false);
      frame = requestAnimationFrame(loop);
    };
    let stillTimer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      cancelAnimationFrame(frame);
      if (stillTimer) clearInterval(stillTimer);
      stillTimer = null;
      if (isReduced()) {
        // No animation: redraw a still frame when the state changes.
        let shown = '';
        const paint = () => {
          if (shown === presenceRef.current) return;
          shown = presenceRef.current;
          draw(performance.now(), true);
        };
        paint();
        stillTimer = setInterval(paint, 250);
      } else {
        last = performance.now();
        frame = requestAnimationFrame(loop);
      }
    };
    start();
    reduced?.addEventListener?.('change', start);
    window.addEventListener(MOTION_EVENT, start);
    return () => {
      window.removeEventListener(MOTION_EVENT, start);
      cancelAnimationFrame(frame);
      if (stillTimer) clearInterval(stillTimer);
      observer?.disconnect();
      reduced?.removeEventListener?.('change', start);
    };
  }, []);

  return <canvas ref={canvas} className="nx-core-canvas" role="img" aria-label={label} />;
}
