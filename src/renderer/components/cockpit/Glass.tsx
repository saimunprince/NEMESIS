// Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License, Copyright (c) 2026 the ITACHI project.
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

/** How much of a corner is cut, px. */
export const CHAMFER = 26;
/** Sheets taller than this lose all four corners; smaller ones only the corner farthest from the rail. */
export const TALL = 60;

/**
 * The outline of a sheet of `w` by `h`: all four corners cut on a tall sheet, one on a small one
 * (the bottom corner on the side away from `side`). Inset by `inset` px so a stroke stays inside.
 */
export function glassPoints(w: number, h: number, chamfer: number = CHAMFER, side: 'left' | 'right' = 'left', inset = 0): [number, number][] {
  const c = Math.max(0, Math.min(chamfer, w / 2, h / 2));
  const x0 = inset;
  const y0 = inset;
  const x1 = w - inset;
  const y1 = h - inset;
  if (h > TALL) {
    return [[x0 + c, y0], [x1 - c, y0], [x1, y0 + c], [x1, y1 - c], [x1 - c, y1], [x0 + c, y1], [x0, y1 - c], [x0, y0 + c]];
  }
  return side === 'left'
    ? [[x0, y0], [x1, y0], [x1, y1 - c], [x1 - c, y1], [x0, y1]]
    : [[x0, y0], [x1, y0], [x1, y1], [x0 + c, y1], [x0, y1 - c]];
}

const path = (points: [number, number][]): string => points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

interface Props {
  /** The side the sheet grows from; its single cut corner (small sheets) is on the other side. */
  side?: 'left' | 'right';
  chamfer?: number;
  /** Under the pointer: a thicker sheet. */
  focus?: boolean;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

/**
 * One sheet of holographic glass (plan row U5): cut 45 degree corners, lit from above, light
 * gathering in its edge and brighter near the corners, a faint grid of points. The edge is a soft
 * light, never a drawn box. Everything inside is ordinary DOM, so text stays sharp and readable by
 * a screen reader.
 */
export function Glass({ side = 'left', chamfer = CHAMFER, focus = false, className, style, children }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // offsetWidth, not the bounding box: the sheet may be turned in 3D, its own size is what counts.
    const read = () => setSize((s) => (s.w === el.offsetWidth && s.h === el.offsetHeight ? s : { w: el.offsetWidth, h: el.offsetHeight }));
    read();
    if (typeof ResizeObserver !== 'function') return;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const { w, h } = size;
  const tall = h > TALL;
  const outline = path(glassPoints(w, h, chamfer, side, 0.5));
  const c = Math.min(chamfer, w / 2, h / 2);
  // The light is strongest round the cut corners and on two short runs of the top and bottom edge.
  const arm = Math.min(20, c * 0.8);
  const hot: string[] = tall
    ? [
        `M${c + arm},0.6 L${c},0.6 L0.6,${c} L0.6,${c + arm}`,
        `M${w - c - arm},0.6 L${w - c},0.6 L${w - 0.6},${c} L${w - 0.6},${c + arm}`,
        `M${w - 0.6},${h - c - arm} L${w - 0.6},${h - c} L${w - c},${h - 0.6} L${w - c - arm},${h - 0.6}`,
        `M0.6,${h - c - arm} L0.6,${h - c} L${c},${h - 0.6} L${c + arm},${h - 0.6}`,
        `M${w * 0.21},0.6 L${w * 0.39},0.6`,
        `M${w * 0.67},${h - 0.6} L${w * 0.81},${h - 0.6}`,
      ]
    : [];

  return (
    <div ref={box} className={className ? `ck-glass ${className}` : 'ck-glass'} style={style} data-focus={focus ? 'true' : undefined}>
      <div className="ck-glass-sheet" aria-hidden="true">
        {w > 0 && h > 0 && (
          <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
            <defs>
              <linearGradient id={`${id}f`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" className="ck-glass-top" />
                <stop offset="1" className="ck-glass-bottom" />
              </linearGradient>
              <linearGradient id={`${id}l`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" className="ck-glass-light" stopOpacity="0.1" />
                <stop offset="0.45" className="ck-glass-light" stopOpacity="0" />
              </linearGradient>
              <linearGradient id={`${id}d`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#fff" stopOpacity="1" />
                <stop offset="1" stopColor="#fff" stopOpacity="0.25" />
              </linearGradient>
              <pattern id={`${id}p`} width="9" height="9" patternUnits="userSpaceOnUse">
                <rect width="1.1" height="1.1" className="ck-glass-dot" />
              </pattern>
              <mask id={`${id}m`}>
                <rect width={w} height={h} fill={`url(#${id}d)`} />
              </mask>
              <clipPath id={`${id}c`}>
                <polygon points={outline} />
              </clipPath>
              <filter id={`${id}b`} x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="9" />
              </filter>
              <filter id={`${id}n`} x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="2.5" />
              </filter>
            </defs>
            <polygon points={outline} fill={`url(#${id}f)`} />
            <g clipPath={`url(#${id}c)`}>
              {tall && <rect width={w} height={h} fill={`url(#${id}p)`} mask={`url(#${id}m)`} />}
              <rect width={w} height={h} fill={`url(#${id}l)`} />
              <polygon points={outline} className="ck-glass-glow" filter={`url(#${id}b)`} />
              <polygon points={outline} className="ck-glass-glow" data-near="true" filter={`url(#${id}n)`} />
            </g>
            <polygon points={outline} className="ck-glass-edge" />
            {hot.map((d) => (
              <path key={d} d={d} className="ck-glass-hot" />
            ))}
          </svg>
        )}
      </div>
      {children}
    </div>
  );
}
