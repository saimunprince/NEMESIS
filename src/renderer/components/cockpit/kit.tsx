// Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License, Copyright (c) 2026 the ITACHI project.
/**
 * The small drawing kit of the cockpit (plan row U7): lines, arcs, tick bands and a glow, all SVG,
 * to be placed inside one `<svg>`. Angles are in turns (0 = 12 o'clock, clockwise), as on a clock.
 */
import type { CSSProperties } from 'react';

export type Tone = 'accent' | 'ink' | 'ice' | 'faint' | 'amber' | 'good';

const TAU = Math.PI * 2;

/** The point at `turn` on a circle of radius `r` round (cx, cy). */
export function onCircle(cx: number, cy: number, r: number, turn: number): [number, number] {
  const a = turn * TAU;
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
}

const n = (v: number): string => (Math.round(v * 100) / 100).toString();

/** The SVG path of an arc from `start`, `sweep` turns clockwise (negative: anticlockwise). */
export function arcPath(cx: number, cy: number, r: number, start: number, sweep: number): string {
  const s = Math.max(-0.9999, Math.min(0.9999, sweep));
  const [x0, y0] = onCircle(cx, cy, r, start);
  const [x1, y1] = onCircle(cx, cy, r, start + s);
  return `M${n(x0)},${n(y0)} A${n(r)},${n(r)} 0 ${Math.abs(s) > 0.5 ? 1 : 0} ${s >= 0 ? 1 : 0} ${n(x1)},${n(y1)}`;
}

/** `count` radial ticks from radius `r` outward by `length`, as one path. */
export function ticksPath(cx: number, cy: number, r: number, length: number, count: number, skipEvery = 0): string {
  let d = '';
  for (let i = 0; i < count; i += 1) {
    if (skipEvery && i % skipEvery === 0) continue;
    const [x0, y0] = onCircle(cx, cy, r, i / count);
    const [x1, y1] = onCircle(cx, cy, r + length, i / count);
    d += `M${n(x0)},${n(y0)} L${n(x1)},${n(y1)} `;
  }
  return d.trim();
}

interface Stroke {
  width?: number;
  tone?: Tone;
  opacity?: number;
  glow?: boolean;
  style?: CSSProperties;
}

const cls = (base: string, glow?: boolean): string => (glow ? `${base} ck-glowing` : base);

export function Line({ x0, y0, x1, y1, width = 1, tone, opacity, glow, style }: Stroke & { x0: number; y0: number; x1: number; y1: number }) {
  return <line className={cls('ck-line', glow)} x1={x0} y1={y0} x2={x1} y2={y1} strokeWidth={width} data-tone={tone} opacity={opacity} style={style} />;
}

export function Arc({ cx, cy, r, start, sweep, width = 1, tone, opacity, glow, style }: Stroke & { cx: number; cy: number; r: number; start: number; sweep: number }) {
  return <path className={cls('ck-arc', glow)} d={arcPath(cx, cy, r, start, sweep)} strokeWidth={width} data-tone={tone} opacity={opacity} style={style} />;
}

export function Ticks({ cx, cy, r, length, count, skipEvery, width = 1, tone, opacity, glow, style }: Stroke & { cx: number; cy: number; r: number; length: number; count: number; skipEvery?: number }) {
  return <path className={cls('ck-ticks', glow)} d={ticksPath(cx, cy, r, length, count, skipEvery)} strokeWidth={width} data-tone={tone} opacity={opacity} style={style} />;
}

/** Four corner brackets round a box. */
export function Brackets({ x, y, w, h, arm, width = 1.6, tone, opacity, glow }: Stroke & { x: number; y: number; w: number; h: number; arm: number }) {
  const d = [
    `M${x + arm},${y} L${x},${y} L${x},${y + arm}`,
    `M${x + w - arm},${y} L${x + w},${y} L${x + w},${y + arm}`,
    `M${x},${y + h - arm} L${x},${y + h} L${x + arm},${y + h}`,
    `M${x + w},${y + h - arm} L${x + w},${y + h} L${x + w - arm},${y + h}`,
  ].join(' ');
  return <path className={cls('ck-line', glow)} d={d} strokeWidth={width} data-tone={tone} opacity={opacity} />;
}

/** A reading in cells of light: `value` 0 to 1 over `cells` cells. Amber only for what needs attention. */
export function Meter({ value, cells = 34, tone, label }: { value: number; cells?: number; tone?: 'amber'; label?: string }) {
  const lit = Math.round(Math.max(0, Math.min(1, value)) * cells);
  return (
    <div
      className="ck-meter"
      data-tone={tone}
      style={{ '--ck-cells': cells } as CSSProperties}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(Math.max(0, Math.min(1, value)) * 100)}
    >
      {Array.from({ length: cells }, (_, i) => (
        <i key={i} data-on={i < lit ? 'true' : undefined} />
      ))}
    </div>
  );
}
