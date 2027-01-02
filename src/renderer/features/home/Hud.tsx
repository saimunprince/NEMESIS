import { useEffect, useState } from 'react';
import { localDigits, t } from '../../i18n';
import type { Orb } from './orbScene';
import { hudLayout, type HudGauge } from './gauges';

interface Props {
  /** The live orb (its place on screen moves when the user turns or zooms it), or null. */
  orb: Orb | null;
  gauges: { left: HudGauge[]; right: HudGauge[] };
  /** The lines of the tool calls in flight, shown beside their satellites. */
  tools: string[];
}

export interface Place {
  w: number;
  h: number;
  cx: number;
  cy: number;
  r: number;
  tags: { x: number; y: number; on: number }[];
}

const read = (box: HTMLElement | null, orb: Orb | null): Place => {
  const w = box?.clientWidth || window.innerWidth;
  const h = box?.clientHeight || window.innerHeight;
  if (orb) {
    const s = orb.screenInfo();
    return { w, h, cx: s.x, cy: s.y, r: Math.max(80, s.r * 1.16), tags: orb.agentPoints() };
  }
  // The flat core is drawn in the middle of the same box.
  return { w, h, cx: w / 2, cy: h * 0.42, r: Math.max(80, Math.min(w, h) * 0.3), tags: [] };
};

/** Equal to the half pixel: a resting orb gives the same place every time. */
export function samePlace(a: Place, b: Place): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) < 0.5;
  if (!near(a.w, b.w) || !near(a.h, b.h) || !near(a.cx, b.cx) || !near(a.cy, b.cy) || !near(a.r, b.r)) return false;
  if (a.tags.length !== b.tags.length) return false;
  return a.tags.every((t, i) => near(t.x, b.tags[i].x) && near(t.y, b.tags[i].y) && Math.abs(t.on - b.tags[i].on) < 0.01);
}

/** The gauges curved round the orb, and a label beside each running tool's satellite. */
export function Hud({ orb, gauges, tools }: Props) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [place, setPlace] = useState<Place>(() => read(null, null));

  useEffect(() => {
    const update = () => {
      if (document.visibilityState === 'hidden') return;
      const next = read(box, orb);
      // Same place: no new state, so no re-render (this runs five times a second, also at rest).
      setPlace((prev) => (samePlace(prev, next) ? prev : next));
    };
    update();
    // The ring follows the orb; five times a second is enough for a turn or a zoom.
    const timer = setInterval(update, tools.length ? 80 : 200);
    return () => clearInterval(timer);
  }, [box, orb, tools.length]);

  const { w, h, cx, cy, r } = place;
  const arcs = hudLayout(gauges, cx, cy, r);
  const circ = 2 * Math.PI * (r + 10);

  return (
    <div className="nx-hud" ref={setBox} data-tools={tools.join('\n')}>
      <svg viewBox={`0 0 ${w} ${h}`} role="group" aria-label={t('hud.label')}>
        <circle className="nx-hud-ring" cx={cx} cy={cy} r={r - 9} />
        <g className="nx-hud-spin" style={{ transformOrigin: `${cx}px ${cy}px` }}>
          <circle className="nx-hud-tick" cx={cx} cy={cy} r={r + 10} strokeDasharray={`1 ${(circ / 120 - 1).toFixed(2)}`} />
        </g>
        {arcs.map((a) => (
          <g key={a.gauge.key}>
            <path className="nx-hud-track" d={a.track} />
            {a.value && <path className="nx-hud-value" d={a.value} />}
            <line className="nx-hud-lead" x1={a.lead[0]} y1={a.lead[1]} x2={a.lead[2]} y2={a.lead[3]} />
            <line className="nx-hud-lead" x1={a.shelf[0]} y1={a.shelf[1]} x2={a.shelf[2]} y2={a.shelf[3]} />
            <text className="nx-hud-key" x={a.text.x} y={a.text.y - 5} textAnchor={a.text.anchor}>
              {a.gauge.key}
            </text>
            <text className="nx-hud-val" data-none={a.gauge.value == null ? 'true' : undefined} data-fill={a.gauge.fill == null ? undefined : a.gauge.fill.toFixed(2)} x={a.text.x} y={a.text.y + 13} textAnchor={a.text.anchor}>
              {a.gauge.value != null ? localDigits(a.gauge.value) : t('hud.none')}
            </text>
          </g>
        ))}
      </svg>
      {place.tags.map((p, i) =>
        p.on > 0.3 && tools[i] ? (
          <div key={i} className="nx-hud-tag" style={{ transform: `translate(${p.x + 10}px, ${p.y - 9}px)`, opacity: p.on }}>
            <span>{tools[i]}</span>
          </div>
        ) : null,
      )}
    </div>
  );
}
