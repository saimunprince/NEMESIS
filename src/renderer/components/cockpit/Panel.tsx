// Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License, Copyright (c) 2026 the ITACHI project.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { PANEL_CUE, SPEED, Spring, ease, easeOut, knock, mix, motionOn, sat, seat } from '../../services/motionKit';
import { Glass } from './Glass';

export interface PanelPlace {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a panel's delivery looks like `age` seconds in (and `leaving` seconds into its exit, or -1). */
export interface PanelPose {
  /** 1 = still at the centre it flies from, 0 = seated. */
  away: number;
  /** How far the glass has run out of the rail, 0 to 1. */
  glass: number;
  /** The ringing of the two hits (rail lock, glass end), -1.5 to 1.5. */
  knock: number;
  /** The rail's length (0.16 to 1) and heat (0 to 1), and how far its heavy bar has seated. */
  rail: number;
  railHot: number;
  bar: number;
  /** The hot leading edge of the growing sheet, 0 to 1. */
  front: number;
  contents: number;
  opacity: number;
  gone: boolean;
}

/** After this many seconds of leaving, the panel is gone (U30). */
export const PANEL_GONE = 0.34;

/**
 * The delivery of plan row U22 and the exit of U30, as numbers: the panel flies from the centre to
 * its place in 0.28 s, knocks, glass grows out of the rail until 0.56 s, the contents follow from
 * 0.48 s (the stylesheet's `ck-arrive`). Leaving: contents fade in 0.16 s, the glass retracts in
 * 0.24 s, the panel drifts back toward the centre and is gone at 0.34 s.
 */
export function panelPose(age: number, leaving = -1): PanelPose {
  const { lock, glass: glassEnd } = PANEL_CUE;
  const out = leaving >= 0;
  let away = 1 - seat(age, lock, lock);
  if (leaving > 0.16) away = ease((leaving - 0.16) / 0.18) * 0.55;
  const glass = easeOut((age - lock) / (glassEnd - lock + 0.12)) * (out ? 1 - ease(leaving / 0.24) : 1);
  const ext = sat((age - 0.06) / (lock - 0.06)) ** 2;
  return {
    away,
    glass,
    knock: knock(age, lock) + 0.5 * knock(age, glassEnd),
    rail: mix(0.16, 1, out ? 1 - 0.8 * ease(leaving / 0.3) : ext),
    railHot: Math.exp(-Math.max(0, age - lock) / 0.18) * (age > lock ? 1 : 0.6),
    bar: seat(age, lock - 0.02, 0.12),
    front: glass > 0 && glass < 0.999 && !out ? sat(1.4 - (age - lock) / 0.5) : 0,
    contents: out ? 1 - ease(leaving / 0.16) : 1,
    opacity: leaving > 0.18 ? 1 - sat((leaving - 0.18) / 0.14) : 1,
    gone: leaving > PANEL_GONE,
  };
}

interface Props {
  title: string;
  /** Where it sits on the stage, in stage pixels. */
  place: PanelPlace;
  /** Which column: a right-hand panel is a true mirror (U24). */
  side?: 'left' | 'right';
  /** How far it is turned toward the centre, in degrees (U16). Hover turns it flat. */
  yaw?: number;
  /** How far it leans over, in radians, from its height on the stage (ITACHI's `Pitch`). Hover levels it. */
  pitch?: number;
  /** The point it flies from, in stage pixels: the centre of the orb. Its own place when left out. */
  origin?: { x: number; y: number };
  /** A short note at the right of the header. */
  note?: string;
  /** The content is not real: the amber tag with this text is shown instead of the note (U25). */
  demo?: string;
  /** No delivery: it is simply there (pictures, reduced motion is handled by itself). */
  still?: boolean;
  lang?: string;
  closeLabel: string;
  onClose?: () => void;
  children?: ReactNode;
}

/**
 * One cockpit panel (plan rows U22 to U27, U30): delivered from the orb, seated on its rail, glass
 * grown out of the rail, contents last; turned toward the centre and flat under the pointer.
 */
export function Panel({ title, place, side = 'left', yaw = 0, pitch = 0, origin, note, demo, still = false, lang, closeLabel, onClose, children }: Props) {
  const outer = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState(false);
  const live = useRef({ born: 0, leaving: -1, hover: false, focus: new Spring(0, SPEED.hover, 0.9), raf: 0, last: 0 });
  const latest = useRef({ place, side, yaw, pitch, origin, still, onClose });
  latest.current = { place, side, yaw, pitch, origin, still, onClose };

  const frame = useRef<(now: number) => void>(() => {});
  frame.current = (now: number) => {
    const s = live.current;
    const { place: p, side: sd, yaw: turn, pitch: lean, origin: from, still: fixed, onClose: done } = latest.current;
    const el = outer.current;
    const inner = body.current;
    s.raf = 0;
    if (!el || !inner) return;
    const moving = motionOn() && !fixed;
    const dt = Math.min(0.1, Math.max(0, (now - s.last) / 1000));
    s.last = now;
    const age = moving ? (now - s.born) / 1000 : 5;
    const leaving = s.leaving < 0 ? -1 : moving ? (now - s.leaving) / 1000 : PANEL_GONE + 0.01;
    const pose = panelPose(age, leaving);
    if (pose.gone) {
      el.style.opacity = '0';
      done?.();
      return;
    }
    s.focus.to = s.hover ? 1 : 0;
    if (moving) s.focus.step(dt);
    else s.focus.jump(s.focus.to);

    const right = sd === 'right';
    const railX = p.x + (right ? p.width : 0);
    const railY = p.y + p.height / 2;
    const dx = from ? (from.x - railX) * pose.away : 0;
    const dy = from ? (from.y - railY) * pose.away : 0;
    // Toward the viewer while it travels (small, turned, near); a hit pushes it back a little.
    const dz = pose.away * 260 - pose.knock * 8;
    const face = (right ? -1 : 1) * turn * (1 - s.focus.value) + pose.knock * 0.69 * (right ? -1 : 1);
    el.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, ${dz.toFixed(2)}px) rotateX(${(lean * (1 - s.focus.value)).toFixed(4)}rad) rotateY(${face.toFixed(3)}deg)`;
    el.style.opacity = pose.opacity.toFixed(3);
    inner.style.transformOrigin = `${right ? '100%' : '0%'} 50%`;
    inner.style.transform =
      pose.away > 0.0005
        ? `rotateZ(${((right ? 1 : -1) * pose.away * 0.9).toFixed(4)}rad) rotateX(${(pose.away * 1.1).toFixed(4)}rad) scale(${mix(1, 0.35, pose.away).toFixed(4)})`
        : '';
    el.style.setProperty('--ck-reveal', pose.glass.toFixed(4));
    el.style.setProperty('--ck-front', pose.front.toFixed(3));
    el.style.setProperty('--ck-rail', pose.rail.toFixed(3));
    el.style.setProperty('--ck-rail-hot', pose.railHot.toFixed(3));
    el.style.setProperty('--ck-bar', pose.bar.toFixed(3));
    el.style.setProperty('--ck-contents', pose.contents.toFixed(3));

    const busy = moving && (age < PANEL_CUE.end + 0.9 || leaving >= 0 || !s.focus.still);
    if (busy) s.raf = requestAnimationFrame((t) => frame.current(t));
  };

  /** Draw now, and keep drawing until nothing moves. */
  const kick = () => {
    const s = live.current;
    if (s.raf) return;
    s.last = performance.now();
    frame.current(s.last);
  };

  useEffect(() => {
    const s = live.current;
    s.born = performance.now();
    s.leaving = -1;
    kick();
    return () => {
      if (s.raf) cancelAnimationFrame(s.raf);
      s.raf = 0;
    };
  }, []);

  // A new place, turn or origin is drawn at once.
  useEffect(kick, [place.x, place.y, place.width, place.height, side, yaw, origin?.x, origin?.y, still]);

  const hover = (on: boolean) => {
    live.current.hover = on;
    setFocus(on);
    kick();
  };

  const close = () => {
    const s = live.current;
    if (s.leaving >= 0) return;
    s.leaving = performance.now();
    kick();
  };

  const at: CSSProperties = { left: place.x, top: place.y, width: place.width, height: place.height };

  return (
    <section
      ref={outer}
      className="ck-panel"
      style={at}
      lang={lang}
      data-side={side}
      data-still={still ? 'true' : undefined}
      data-focus={focus ? 'true' : undefined}
      aria-label={title}
      onPointerEnter={() => hover(true)}
      onPointerLeave={() => hover(false)}
      onFocus={() => hover(true)}
      onBlur={() => hover(false)}
    >
      <div ref={body} className="ck-panel-body">
        <div className="ck-rail" aria-hidden="true" />
        <div className="ck-rail-bar" aria-hidden="true" />
        <Glass side={side} focus={focus} style={{ height: '100%' }}>
          <div className="ck-panel-front" aria-hidden="true" />
          <div className="ck-panel-contents">
            <header className="ck-head">
              <h2 className="ck-title ck-arrive">{title}</h2>
              {demo ? (
                <span className="ck-note ck-arrive" data-demo="true" style={{ '--ck-delay': '0.1s' } as CSSProperties}>
                  {demo}
                </span>
              ) : note ? (
                <span className="ck-note ck-arrive" style={{ '--ck-delay': '0.1s' } as CSSProperties}>
                  {note}
                </span>
              ) : null}
              <span className="ck-head-line ck-arrive" aria-hidden="true" />
            </header>
            {children}
            {onClose && (
              <button type="button" className="ck-close ck-arrive" style={{ '--ck-delay': '0.42s' } as CSSProperties} aria-label={closeLabel} onClick={close}>
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="M1,1 L11,11 M1,11 L11,1" stroke="currentColor" strokeWidth="1.5" fill="none" />
                </svg>
              </button>
            )}
          </div>
        </Glass>
      </div>
    </section>
  );
}

/** Props that make a part of a panel arrive `delay` seconds after the first one (U26). */
export const arrive = (delay: number, className = ''): { className: string; style: CSSProperties } => ({
  className: className ? `${className} ck-arrive` : 'ck-arrive',
  style: { '--ck-delay': `${delay}s` } as CSSProperties,
});
