import { useEffect, useRef, useState } from 'react';
import { onRecastDone } from '../../services/recast';
import { Core, REST_AFTER_BUILD_MS, frameInterval, orbShouldRest } from '../../components/Core';
import type { CoreState } from '../../state/coreState';
import { MOTION_EVENT, reducedMotion } from '../../services/motion';
import { BUDGETS, QUALITY_EVENT, currentQuality } from '../../services/quality';
import { THEME_EVENT } from '../../services/theme';
import { useOrbLookKey } from '../../hooks/useOrbLook';
import type { Orb, OrbFrame } from './orbScene';

interface Props {
  state: CoreState;
  /** Microphone and bot voice levels, 0-1. */
  levels?: () => { mic: number; bot: number };
  /** Tool calls in flight. */
  agents: number;
  /** Stored memories (the orb shows up to 40). */
  memories: number;
  label: string;
  /** A page or Settings is over the home: nothing of the orb can be seen. */
  covered?: boolean;
  /** The live orb, or null while it loads or when this PC cannot draw it. */
  /** How far the orb is put together, 0-1 (see Orb.setAssemble). 1 when left out. */
  assemble?: number;
  /** Pictures circling the orb (data: URIs; orbitShelf.ts). None when left out. */
  pictures?: readonly string[];
  /** Where the orb stands in its box (Orb's `frame`). The home screen's own framing when left out. */
  frame?: OrbFrame;
  /** A colour whose hue the calm states take (the cockpit's accent). The theme's own when left out. */
  tint?: number;
  onOrb?: (orb: Orb | null) => void;
}

export const canWebGl = (): boolean => {
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
};

/**
 * The orb behind the home screen. The 3D scene is loaded on its own (it is the heavy part of the
 * page); a PC without WebGL gets the flat canvas core instead, driven by the same state.
 */
const NO_PICTURES: readonly string[] = [];
// A little smaller and higher than the scene's own framing: the state, the hint and the suggestions fit under the ring.
const HOME_FRAME = { lift: 0.115, distance: 8.75 };

export function OrbLayer({ state, levels, agents, memories, label, onOrb, assemble = 1, covered = false, pictures = NO_PICTURES, frame = HOME_FRAME, tint }: Props) {
  const picturesRef = useRef(pictures);
  picturesRef.current = pictures;
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  const assembleRef = useRef(assemble);
  assembleRef.current = assemble;
  const first = useRef(true);
  const box = useRef<HTMLDivElement>(null);
  const orb = useRef<Orb | null>(null);
  const [flat, setFlat] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  const levelsRef = useRef(levels);
  levelsRef.current = levels;
  const feed = useRef({ agents, memories });
  feed.current = { agents, memories };
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const onOrbRef = useRef(onOrb);
  onOrbRef.current = onOrb;
  const builtAt = useRef(0);
  // The look follows the character (services/orbLook.ts): a new look is a new orb.
  const lookKey = useOrbLookKey();
  // The look alone, without the theme's accent: only a new character (or orb choice) gathers anew.
  const look = lookKey.split('|')[0];
  const shownLook = useRef(look);

  // Rest: a calm orb nobody is looking at does not draw (see orbShouldRest). Asked again on every
  // change that could wake it: focus, the state, a page covering the home, and the end of the build grace.
  const cssTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const applyRest = () => {
    const o = orb.current;
    if (!o) return;
    const rest = orbShouldRest({ state: stateRef.current, covered: coveredRef.current, sinceBuildMs: performance.now() - builtAt.current });
    // The orb eases to a standstill by itself (never a sudden freeze) and eases back in on a wake.
    o.setRest(rest);
    clearTimeout(cssTimer.current);
    if (!rest) {
      document.documentElement.dataset.orbRest = 'false';
      return;
    }
    // The home's CSS loops (the HUD tick ring) pause only once the orb has come to its standstill.
    const pauseWhenStill = () => {
      if (orb.current !== o) return;
      if (o.asleep()) document.documentElement.dataset.orbRest = 'true';
      else cssTimer.current = setTimeout(pauseWhenStill, 500);
    };
    cssTimer.current = setTimeout(pauseWhenStill, 500);
  };
  const applyRestRef = useRef(applyRest);
  applyRestRef.current = applyRest;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!canWebGl()) {
      setFlat(true);
      return;
    }
    let gone = false;
    let restTimer: ReturnType<typeof setTimeout> | undefined;
    const build = async () => {
      clearTimeout(restTimer);
      try {
        const { makeOrb } = await import('./orbFactory');
        if (gone) return;
        orb.current?.dispose();
        const quality = currentQuality();
        // A new character's orb gathers from scattered points, as the first one of the page does;
        // a new theme, quality or motion setting rebuilds it whole.
        const newLook = shownLook.current !== look;
        shownLook.current = look;
        // The orb for the character in use, in the theme now shown.
        const made = makeOrb(el, {
          frame: frameRef.current,
          tint,
          quality,
          // The nucleus follows whoever is talking: Jarvis's voice, else the microphone.
          level: () => {
            const lv = levelsRef.current?.();
            if (!lv) return 0;
            const s = stateRef.current;
            return s === 'speaking' ? lv.bot : s === 'listening' || s === 'transcribing' ? lv.mic : 0;
          },
          // Under a page that hides it the orb draws once a second, enough to be current when the page closes.
          minInterval: () => (coveredRef.current ? 1000 : frameInterval(stateRef.current, document.hasFocus(), BUDGETS[quality])),
          reducedMotion,
          // The first orb of the page and a new look gather from scattered points; any other rebuild is whole.
          assemble: !reducedMotion() && ((first.current && assembleRef.current < 1) || newLook) ? 0 : 1,
        });
        first.current = false;
        made.setAssemble(assembleRef.current);
        made.setState(stateRef.current);
        made.setAgents(feed.current.agents);
        made.setMemories(feed.current.memories);
        made.setOrbit(picturesRef.current);
        orb.current = made;
        builtAt.current = performance.now();
        onOrbRef.current?.(made);
        restTimer = setTimeout(() => applyRestRef.current(), REST_AFTER_BUILD_MS + 50);
      } catch (err) {
        console.warn('[orb] the 3D scene could not start; using the flat core', err);
        orb.current = null;
        onOrbRef.current?.(null);
        if (!gone) setFlat(true);
      }
    };
    void build();
    const rebuild = () => void build();
    window.addEventListener(QUALITY_EVENT, rebuild);
    window.addEventListener(MOTION_EVENT, rebuild);
    window.addEventListener(THEME_EVENT, rebuild);
    return () => {
      gone = true;
      clearTimeout(restTimer);
      clearTimeout(cssTimer.current);
      delete document.documentElement.dataset.orbRest;
      window.removeEventListener(QUALITY_EVENT, rebuild);
      window.removeEventListener(MOTION_EVENT, rebuild);
      window.removeEventListener(THEME_EVENT, rebuild);
      orb.current?.dispose();
      orb.current = null;
      onOrbRef.current?.(null);
    };
  }, [lookKey, tint]);

  // A new place in the box moves the camera; the orb is not made again.
  useEffect(() => {
    const o = orb.current;
    if (!o) return;
    o.setFrame({ lift: frame.lift, distance: frame.distance, shift: frame.shift });
    // A resting orb does not draw by itself: show it in its new place.
    if (o.asleep()) o.draw();
  }, [frame.lift, frame.distance, frame.shift]);

  useEffect(() => applyRestRef.current(), [state, covered]);
  useEffect(() => orb.current?.setOrbit(pictures), [pictures]);

  useEffect(() => {
    orb.current?.setState(state);
    // One ring outward when a turn's work is done.
    if (state === 'completed') orb.current?.emitPulse();
  }, [state]);
  useEffect(() => orb.current?.setAssemble(assemble), [assemble]);
  // A character switch (services/recast.ts): one ring as the new character's orb opens out.
  useEffect(
    () =>
      onRecastDone(() => {
        setTimeout(() => orb.current?.emitPulse(), 350);
      }),
    [],
  );
  useEffect(() => orb.current?.setAgents(agents), [agents]);
  useEffect(() => orb.current?.setMemories(memories), [memories]);

  // Rings while Jarvis speaks, spaced by the real level of the voice. No sound, no ring.
  useEffect(() => {
    if (state !== 'speaking') return;
    const timer = setInterval(() => {
      if ((levelsRef.current?.().bot ?? 0) > 0.04) orb.current?.emitPulse();
    }, 480);
    return () => clearInterval(timer);
  }, [state]);

  return (
    <div className="nx-orb" ref={box} data-flat={flat ? 'true' : undefined} role="img" aria-label={label} data-core-state={state}>
      {flat && <Core state={state} levels={levels} label={label} />}
    </div>
  );
}
