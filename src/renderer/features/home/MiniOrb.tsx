import { useEffect, useRef, useState } from 'react';
import type { CoreState } from '../../state/coreState';
import { Core } from '../../components/Core';
import { reducedMotion } from '../../services/motion';
import { themedPalettes } from '../../services/theme';
import { PALETTES, createOrb, type Orb } from './orbScene';

/**
 * The home screen's orb in a small box: the floating window shows the same Jarvis as the home
 * (owner, 14 Dec 2026), not a different figure. The lightest drawing budget, at most 30 frames a
 * second. Where the 3D scene cannot be made (no WebGL), the sphere of points is drawn instead.
 */
export function MiniOrb({ state, levels, label }: { state: CoreState; levels: () => { mic: number; bot: number }; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const orb = useRef<Orb | null>(null);
  const live = useRef({ state, levels });
  live.current = { state, levels };
  const [flat, setFlat] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el || flat) return undefined;
    try {
      orb.current = createOrb(el, {
        palettes: themedPalettes(PALETTES),
        quality: 'lightweight',
        maxDpr: 1.5,
        // Close and centred: the box is small.
        frame: { lift: 0, distance: 7.2 },
        level: () => {
          const lv = live.current.levels();
          const s = live.current.state;
          return s === 'speaking' ? lv.bot : s === 'listening' || s === 'transcribing' ? lv.mic : 0;
        },
        minInterval: () => (document.hidden ? 1000 : 33),
        reducedMotion,
      });
      orb.current.setState(live.current.state);
    } catch {
      setFlat(true);
    }
    return () => {
      orb.current?.dispose();
      orb.current = null;
    };
  }, [flat]);

  useEffect(() => {
    orb.current?.setState(state);
  }, [state]);

  if (flat) return <Core state={state} levels={levels} label={label} />;
  return <div ref={box} className="nx-miniorb" role="img" aria-label={label} />;
}
