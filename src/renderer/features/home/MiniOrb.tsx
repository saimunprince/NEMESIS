import { useEffect, useRef, useState } from 'react';
import type { CoreState } from '../../state/coreState';
import { Core } from '../../components/Core';
import { reducedMotion } from '../../services/motion';
import { THEME_EVENT, shownLook } from '../../services/theme';
import { useOrbLookKey } from '../../hooks/useOrbLook';
// The 3D scene (and three.js with it) is loaded when the orb is first shown, as the home's is:
// a static import here would pull it into the page's main bundle.
import type { Orb } from './orbScene';

/** Close and centred: the outer shell spans about four fifths of the box, the rest is room for its glow and the ring. */
export const MINI_FRAME = { lift: 0, distance: 5.1 } as const;
/** At most 30 frames a second while the orb can be seen. */
export const MINI_FRAME_MS = 33;
/** While nothing of it can be seen (the card is closed, the window hidden): one frame a second, to stay current. */
export const MINI_UNSEEN_MS = 1000;
/** The part of the box that has to be on screen for the orb to count as seen. */
const MINI_SEEN_PART = 0.02;

/**
 * Whether a ring goes out for a change of state. It does when something begins (the call opens,
 * the user starts to speak, a turn or a tool starts, Jarvis starts to speak, a question, an error,
 * work done). It does not when something merely ends and the orb falls back to rest: that is
 * nothing new to look at.
 */
export function ringOn(before: CoreState, after: CoreState): boolean {
  if (before === after) return false;
  if (after === 'idle' || after === 'offline') return false;
  // The open call after speech or a turn is a return to rest; after standby it is the call opening.
  if (after === 'listening') return before === 'idle' || before === 'offline' || before === 'starting';
  // A tool has finished and the thinking goes on.
  if (after === 'thinking') return !(before === 'tool' || before === 'memory' || before === 'vision');
  return true;
}

/**
 * The home screen's orb in a small box: the floating window shows the same Jarvis as the home
 * (owner, 14 Dec 2026), not a different figure. It is staged for the box (createOrb's `compact`):
 * it fills it, it glows, its nucleus is a hot core that breathes. What moves it is real: the state
 * recolours it and sets its pace, the microphone or Jarvis's own voice swells it, and one ring goes
 * out when a state really begins (ringOn). At most 30 frames a second, and one a second while the
 * card that holds it is closed. Where the 3D scene cannot be made (no WebGL), the sphere of points
 * is drawn instead.
 */
export function MiniOrb({ state, levels, label }: { state: CoreState; levels: () => { mic: number; bot: number }; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const orb = useRef<Orb | null>(null);
  const live = useRef({ state, levels });
  live.current = { state, levels };
  const seen = useRef(true);
  /** The state the orb was last given, to tell a real change from a first showing or a rebuild. */
  const given = useRef<CoreState | null>(null);
  const [flat, setFlat] = useState(false);
  // The orb is built again when the colour theme or Jarvis's accent changes, as the home's is.
  const [look, setLook] = useState(shownLook);
  const lookKey = useOrbLookKey();

  useEffect(() => {
    const sync = () => setLook(shownLook());
    sync();
    window.addEventListener(THEME_EVENT, sync);
    return () => window.removeEventListener(THEME_EVENT, sync);
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!el || flat) return undefined;
    let watcher: IntersectionObserver | null = null;
    let gone = false;
    const build = ({ makeOrb }: typeof import('./orbFactory')) => {
      if (gone) return;
      try {
        orb.current = makeOrb(el, {
          quality: 'lightweight',
          compact: true,
          frame: MINI_FRAME,
          level: () => {
            const lv = live.current.levels();
            const s = live.current.state;
            return s === 'speaking' ? lv.bot : s === 'listening' || s === 'transcribing' ? lv.mic : 0;
          },
          minInterval: () => (document.hidden || !seen.current ? MINI_UNSEEN_MS : MINI_FRAME_MS),
          reducedMotion,
        });
        orb.current.setState(live.current.state);
        given.current = live.current.state;
        // The card that holds the orb folds to nothing when it is closed: the orb is then not on screen.
        // Until the page says so, the orb counts as seen (it is never slowed on a guess).
        if (typeof IntersectionObserver !== 'undefined') {
          watcher = new IntersectionObserver(
            (entries) => {
              const last = entries[entries.length - 1];
              if (last) seen.current = last.intersectionRatio >= MINI_SEEN_PART;
            },
            { threshold: MINI_SEEN_PART },
          );
          watcher.observe(el);
        }
      } catch {
        setFlat(true);
      }
    };
    import('./orbFactory').then(build, () => {
      if (!gone) setFlat(true);
    });
    return () => {
      gone = true;
      watcher?.disconnect();
      seen.current = true;
      orb.current?.dispose();
      orb.current = null;
    };
  }, [flat, look, lookKey]);

  useEffect(() => {
    const o = orb.current;
    if (!o) return;
    o.setState(state);
    // One ring outward when a state really begins: never on a timer, never for the first state shown.
    if (given.current !== null && ringOn(given.current, state)) o.emitPulse();
    given.current = state;
  }, [state]);

  if (flat) return <Core state={state} levels={levels} label={label} />;
  return <div ref={box} className="nx-miniorb" role="img" aria-label={label} />;
}
