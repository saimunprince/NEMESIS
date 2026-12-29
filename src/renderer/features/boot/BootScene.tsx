import { useEffect, useRef } from 'react';
import { t } from '../../i18n';
import './boot.css';

/** The home starts to appear behind the rings here, and the scene is gone at the end. */
export const REVEAL_MS = 1250;
export const END_MS = 1900;

const TICKS = Array.from({ length: 72 }, (_, i) => i * 5);

/**
 * The opening: rings and a scale draw themselves where the orb will stand, the name lights up, and
 * the rings open outwards as the home comes in. Any key or click skips it; that press still reaches
 * the app, as the scene never takes the pointer or the focus.
 */
export function BootScene({ onReveal, onEnd }: { onReveal: () => void; onEnd: () => void }) {
  const calls = useRef({ onReveal, onEnd });
  calls.current = { onReveal, onEnd };

  useEffect(() => {
    let shown = false;
    const show = () => {
      if (!shown) calls.current.onReveal();
      shown = true;
    };
    const skip = () => {
      show();
      calls.current.onEnd();
    };
    const timers = [setTimeout(show, REVEAL_MS), setTimeout(skip, END_MS)];
    window.addEventListener('pointerdown', skip, true);
    window.addEventListener('keydown', skip, true);
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener('pointerdown', skip, true);
      window.removeEventListener('keydown', skip, true);
    };
  }, []);

  return (
    <div className="nx-boot" aria-hidden="true">
      <svg viewBox="-200 -200 400 400">
        <g className="nx-boot-ticks">
          {TICKS.map((deg) => (
            <line key={deg} x1="0" x2="0" y1="-176" y2={deg % 30 ? -168 : -160} transform={`rotate(${deg})`} />
          ))}
        </g>
        <circle className="nx-boot-ring" r="148" pathLength="1" />
        <circle className="nx-boot-ring" data-n="2" r="118" pathLength="1" />
        <circle className="nx-boot-ring" data-n="3" r="78" pathLength="1" />
        <circle className="nx-boot-core" r="7" />
      </svg>
      <span className="nx-boot-name">{t('app.brand')}</span>
    </div>
  );
}
