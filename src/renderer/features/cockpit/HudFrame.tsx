/**
 * Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License,
 * Copyright (c) 2026 the ITACHI project. Every measure here is from `Cockpit.Render`, `Clock` and
 * `Dial` in `src/Itachi.Spatial/Hud.cs`; drawn fresh as SVG. The stage is ITACHI's own: 1920 wide,
 * `b` high (the bottom of the work area).
 */
import { Arc, Line, Ticks } from '../../components/cockpit/kit';

type P = [number, number];

/** The inner and outer contour of the left half of the rim; the right half is its mirror. */
export function rimContours(w: number, b: number): { inner: P[]; outer: P[] } {
  const cx = w / 2;
  return {
    inner: [[cx - 196, 30], [cx - 226, 21], [82, 21], [20, 83], [16, 300], [16, b - 300], [20, b - 134], [122, b - 32], [cx, b - 32]],
    outer: [[cx - 180, -16], [cx - 226, -16], [12, -16], [-18, 14], [-18, 300], [-18, b - 300], [-18, b - 14], [12, b + 16], [cx, b + 16]],
  };
}

const d = (pts: P[]): string => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x},${y}`).join(' ');

/** A lamp: its colour, and a white core. */
function Lamp({ x0, y0, x1, y1, th }: { x0: number; y0: number; x1: number; y1: number; th: number }) {
  return (
    <g className="ck-lamp">
      <line x1={x0} y1={y0} x2={x1} y2={y1} strokeWidth={th * 2.2 + 4} className="ck-lamp-halo" />
      <line x1={x0} y1={y0} x2={x1} y2={y1} strokeWidth={th + 2.4} className="ck-lamp-glow" />
      <line x1={x0} y1={y0} x2={x1} y2={y1} strokeWidth={Math.max(1.4, th * 0.55)} className="ck-lamp-core" />
    </g>
  );
}

/** One half of the frame; `mirror` draws the right-hand half. */
function Half({ w, b, mirror }: { w: number; b: number; mirror: boolean }) {
  const cx = w / 2;
  const { inner, outer } = rimContours(w, b);
  const rim = `${d(outer)} ${d([...inner].reverse()).replace('M', 'L')} Z`;
  // One hairline follows the inside of the frame, 9 in, brighter where it turns.
  const inset = inner.map(([x, y]): P => {
    const dx = cx - x;
    const dy = b * 0.5 - y;
    const len = Math.hypot(dx, dy) || 1;
    return [x + (dx / len) * 9, y + (dy / len) * 9];
  });
  const my = b * 0.455;
  return (
    <g transform={mirror ? `translate(${w} 0) scale(-1 1)` : undefined}>
      <g className="ck-par ck-par-rim">
        <path className="ck-rim" d={rim} />
        <Lamp x0={28} y0={b - 86} x1={86} y1={b - 28} th={5} />
        <Line x0={16} y0={b - 62} x1={60} y1={b - 18} width={2} opacity={0.8} glow />
        <Lamp x0={cx} y0={b - 22} x1={cx - 118} y1={b - 22} th={4} />
        <Lamp x0={210} y0={b - 22} x1={390} y1={b - 22} th={3} />
        <Line x0={404} y0={b - 22} x1={440} y1={b - 22} width={2.4} tone="ink" glow />
        <Line x0={454} y0={b - 22} x1={470} y1={b - 22} width={2.4} tone="ink" glow />
        <Lamp x0={110} y0={16} x1={270} y1={16} th={2.6} />
        <Line x0={284} y0={16} x1={322} y1={16} width={2.4} tone="ink" glow />
        <Lamp x0={7} y0={110} x1={7} y1={170} th={2.4} />
        <Lamp x0={6} y0={460} x1={6} y1={580} th={2.6} />
        {inset.slice(0, -1).map((a, i) => {
          const turn = i === 2 || i === 6;
          const next = inset[i + 1];
          return <Line key={i} x0={a[0]} y0={a[1]} x1={next[0]} y1={next[1]} width={turn ? 3 : 1.2} tone="ink" opacity={turn ? 1 : 0.6} glow={turn} />;
        })}
      </g>
      {/* Fine work in the open space: scales beside the columns and a level line through the dial. */}
      <g className="ck-par ck-par-fine">
        <Line x0={33} y0={250} x1={33} y1={350} width={5} opacity={0.55} style={{ strokeDasharray: '2 6' }} />
        <Line x0={33} y0={b - 470} x1={33} y1={b - 370} width={5} opacity={0.55} style={{ strokeDasharray: '2 6' }} />
        <Line x0={446} y0={my} x1={560} y1={my} width={1} opacity={0.35} />
        <Line x0={446} y0={my - 5} x1={446} y1={my + 5} width={1.6} opacity={0.7} />
        <Line x0={470} y0={172} x1={640} y1={172} width={1} opacity={0.22} />
        <Line x0={640} y0={172} x1={676} y1={208} width={1} opacity={0.22} />
        <Line x0={470} y0={b - 236} x1={640} y1={b - 236} width={1} opacity={0.22} />
        <Line x0={640} y0={b - 236} x1={676} y1={b - 272} width={1} opacity={0.22} />
        <Line x0={470} y0={169} x1={500} y1={169} width={2.4} opacity={0.55} />
        <Line x0={470} y0={b - 233} x1={500} y1={b - 233} width={2.4} opacity={0.55} />
      </g>
    </g>
  );
}

/** The machined frame round the stage and the crown's metal (plan rows U12, U13). Decoration only. */
export function HudFrame({ w, b }: { w: number; b: number }) {
  const cx = w / 2;
  return (
    <g className="ck-frame" aria-hidden="true">
      <Half w={w} b={b} mirror={false} />
      <Half w={w} b={b} mirror />
      <g className="ck-par ck-par-clock-art">
        <path className="ck-crown-plate" d={d([[cx - 214, 0], [cx + 214, 0], [cx + 180, 27], [cx - 180, 27]]) + ' Z'} />
        <Line x0={cx - 168} y0={13.5} x1={cx - 60} y1={13.5} width={2.4} tone="ink" glow />
        <Line x0={cx + 60} y0={13.5} x1={cx + 168} y1={13.5} width={2.4} tone="ink" glow />
        <Line x0={cx - 166} y0={34} x1={cx - 166} y1={108} width={1.6} />
        <Line x0={cx + 166} y0={34} x1={cx + 166} y1={108} width={1.6} />
        <Line x0={cx - 166} y0={108} x1={cx - 152} y1={122} width={1.6} />
        <Line x0={cx + 166} y0={108} x1={cx + 152} y1={122} width={1.6} />
      </g>
    </g>
  );
}

/** ITACHI's scale of the dial for an eye of radius `r`. */
export const dialScale = (r: number): number => Math.min(r / 120, 1.34);

/**
 * The dial round the centre (plan row U15). Its outer scale is the twelve hours and its inner one
 * the sixty minutes, so it tells the real time. All radii are ITACHI's, times `s`.
 */
export function HudDial({ cx, cy, s, now }: { cx: number; cy: number; s: number; now: Date }) {
  const min = (now.getMinutes() + now.getSeconds() / 60) / 60;
  const hr = ((now.getHours() % 12) + min) / 12;
  const at = (turn: number, r: number): P => [cx + Math.sin(turn * Math.PI * 2) * r * s, cy - Math.cos(turn * Math.PI * 2) * r * s];
  const hand = (turn: number, r0: number, r1: number, width: number, key: string) => {
    const [x0, y0] = at(turn, r0);
    const [x1, y1] = at(turn, r1);
    return <Line key={key} x0={x0} y0={y0} x1={x1} y1={y1} width={width} tone="ice" glow />;
  };
  const origin = { transformOrigin: `${cx}px ${cy}px` };
  return (
    <g className="ck-dial" aria-hidden="true">
      <circle className="ck-dial-disc" cx={cx} cy={cy} r={262 * s} />
      <Arc cx={cx} cy={cy} r={238 * s} start={0} sweep={1} width={1.4} tone="ink" opacity={0.85} />
      <Ticks cx={cx} cy={cy} r={226.5 * s} length={9 * s} count={144} width={1.3} tone="ink" opacity={0.8} />
      <Ticks cx={cx} cy={cy} r={225.5 * s} length={11 * s} count={12} tone="ice" opacity={1} width={2} />
      <Arc cx={cx} cy={cy} r={206 * s} start={0} sweep={1} width={1.6} tone="ink" opacity={0.8} />
      <Arc cx={cx} cy={cy} r={206 * s} start={0} sweep={Math.max(0.002, min)} width={3.2} tone="ink" opacity={0.85} glow />
      <Ticks cx={cx} cy={cy} r={195.5 * s} length={5 * s} count={60} tone="ink" opacity={0.7} />
      {hand(hr, 222, 246, 4, 'h')}
      {hand(min, 196, 212, 3, 'm')}
      <g className="ck-dial-turn" style={origin}>
        {[0, 1, 2].map((i) => (
          <Arc key={i} cx={cx} cy={cy} r={176 * s} start={i / 3 + 0.03} sweep={0.17} width={3} tone="ink" opacity={1} glow />
        ))}
      </g>
      <g className="ck-dial-turn ck-dial-turn-back" style={origin}>
        <Arc cx={cx} cy={cy} r={162 * s} start={0} sweep={1} width={1.2} tone="ink" opacity={0.6} />
        <Arc cx={cx} cy={cy} r={162 * s} start={0.05} sweep={0.12} width={4} tone="ink" opacity={0.85} glow />
        <Arc cx={cx} cy={cy} r={162 * s} start={0.55} sweep={0.12} width={4} tone="ink" opacity={0.85} glow />
      </g>
      {/* The eye's own rings, round the orb that stands where the iris does. */}
      <Arc cx={cx} cy={cy} r={120 * s} start={0} sweep={1} width={1.2} tone="ink" opacity={0.55} />
      <g className="ck-dial-turn ck-dial-turn-eye" style={origin}>
        <Arc cx={cx} cy={cy} r={106 * s} start={0.08} sweep={0.2} width={3.4} tone="ink" opacity={1} glow />
        <Arc cx={cx} cy={cy} r={106 * s} start={0.42} sweep={0.14} width={3.4} tone="ink" opacity={1} glow />
        <Arc cx={cx} cy={cy} r={106 * s} start={0.7} sweep={0.2} width={3.4} tone="ink" opacity={1} glow />
      </g>
      <Ticks cx={cx} cy={cy} r={88 * s} length={6 * s} count={72} width={1.3} tone="ice" opacity={0.85} />
      <Arc cx={cx} cy={cy} r={80 * s} start={0} sweep={1} width={1} tone="ink" opacity={0.5} />
      {[0, 0.25, 0.5, 0.75].map((a) => {
        const [x0, y0] = at(a, 246);
        const [x1, y1] = at(a, 286);
        const [dx, dy] = at(a, 292);
        return (
          <g key={a}>
            <Line x0={x0} y0={y0} x1={x1} y1={y1} width={1.4} opacity={0.85} />
            <circle className="ck-dial-dot" cx={dx} cy={dy} r={2.6} />
          </g>
        );
      })}
      {([[1, 1], [-1, 1], [1, -1], [-1, -1]] as const).map(([sx, sy]) => (
        <path key={`${sx}${sy}`} className="ck-dial-bracket" d={`M${cx + sx * 214 * s},${cy + sy * 252 * s} L${cx + sx * 252 * s},${cy + sy * 252 * s} L${cx + sx * 252 * s},${cy + sy * 214 * s}`} />
      ))}
    </g>
  );
}
