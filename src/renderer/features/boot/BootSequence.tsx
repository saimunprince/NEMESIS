import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { sfx } from '../../services/sfx';
import { nameLetters, RETICLE_RINGS, ringScale } from './reticle';
import { BOOT_FADE_MS, BOOT_LIMIT_MS, BOOT_MIN_MS, bootRows, bootSettled, type BootInput, type BootState } from './logic';

const STATE: Record<BootState, MessageKey> = { pending: 'boot.pending', ready: 'boot.ready', standby: 'boot.standby', off: 'boot.off', unavailable: 'boot.unavailable' };

interface Props extends Omit<BootInput, 'pc'> {
  ipc: IpcClient;
  onDone: () => void;
  /** After the closing fade: the caller may take the sequence off the page. */
  onGone?: () => void;
  /** The share of checks that have answered, 0-1, each time it changes. */
  onProgress?: (fraction: number) => void;
}

/**
 * Shown over the home while the page's first questions are out. The picture is the orb itself:
 * its points lie scattered and gather as the answers arrive (the caller passes the share on to
 * the orb). Here: one thin bar as full as that share, any check that got no answer by name, and
 * the full list for screen readers. Any key or a click skips it.
 */
export function BootSequence({ ipc, onDone, onGone, onProgress, ...input }: Props) {
  const [pc, setPc] = useState<BootInput['pc']>(undefined);
  const [late, setLate] = useState(false);
  const [held, setHeld] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const finish = useRef(onDone);
  finish.current = onDone;
  const gone = useRef(onGone);
  gone.current = onGone;
  const ended = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const reticle = useRef<SVGSVGElement>(null);
  // The reticle sits round the orb, wherever the home has put it (a panel open at the side moves it).
  useLayoutEffect(() => {
    const place = () => {
      const svg = reticle.current;
      const ring = document.querySelector('.nx-hud-ring');
      const own = box.current?.getBoundingClientRect();
      if (!svg || !own) return;
      const at = ring?.getBoundingClientRect();
      if (!at || at.width < 40) {
        svg.style.removeProperty('left');
        svg.style.removeProperty('top');
        svg.style.removeProperty('width');
        svg.style.removeProperty('height');
        return;
      }
      // The marks (radius 78 of 100) lie on the home's ring.
      const size = `${Math.round((at.width * 100) / 78)}px`;
      svg.style.left = `${Math.round(at.left + at.width / 2 - own.left)}px`;
      svg.style.top = `${Math.round(at.top + at.height / 2 - own.top)}px`;
      svg.style.width = size;
      svg.style.height = size;
    };
    place();
    const again = setInterval(place, 250);
    window.addEventListener('resize', place);
    return () => {
      clearInterval(again);
      window.removeEventListener('resize', place);
    };
  }, []);
  // Ends once: the home comes up at once, the sequence itself fades out and is then taken away.
  const done = useRef(() => {
    if (ended.current) return;
    ended.current = true;
    setLeaving(true);
    // Our own power-up sweep (synthesised, services/sfx.ts); silent when interface sounds are off.
    sfx('boot');
    finish.current();
  });

  useEffect(() => {
    if (!leaving) return;
    const away = setTimeout(() => gone.current?.(), BOOT_FADE_MS);
    return () => clearTimeout(away);
  }, [leaving]);

  useEffect(() => {
    let live = true;
    void ipc.invoke('system:metrics').then((res) => {
      if (live) setPc(res && res.ok === true ? { cores: res.cpu.cores } : null);
    });
    const hold = setTimeout(() => setHeld(true), BOOT_MIN_MS);
    const limit = setTimeout(() => setLate(true), BOOT_LIMIT_MS);
    const skip = () => done.current();
    window.addEventListener('keydown', skip);
    return () => {
      live = false;
      clearTimeout(hold);
      clearTimeout(limit);
      window.removeEventListener('keydown', skip);
    };
  }, [ipc]);

  const rows = useMemo(() => bootRows({ ...input, pc }), [input.brain.status, input.brain.name, input.todos, input.tasks, input.wakeWord, input.engine, pc]); // eslint-disable-line react-hooks/exhaustive-deps
  const settled = bootSettled(rows);

  useEffect(() => {
    if ((settled && held) || late) done.current();
  }, [settled, held, late]);

  const answered = rows.filter((row) => row.state !== 'pending').length;
  const progress = useRef(onProgress);
  progress.current = onProgress;
  useEffect(() => progress.current?.(answered / rows.length), [answered, rows.length]);
  const value = (row: (typeof rows)[number]) => (row.id === 'pc' && row.detail ? t('boot.cores', { n: row.detail }) : row.id === 'model' && row.detail ? row.detail : t(STATE[row.state]));
  const failed = rows.filter((row) => row.state === 'unavailable');
  const share = answered / rows.length;
  const name = nameLetters(t('app.name'), share);

  return (
    <div ref={box} className="nx-boot" role="status" aria-label={t('boot.title')} data-leaving={leaving ? 'true' : undefined} onClick={() => done.current()}>
      {/*
        The reticle round the gathering orb: its rings close in and its marks light as the real
        checks answer (one arc per check, coloured by that check's answer). Decoration only.
      */}
      <svg ref={reticle} className="nx-boot-reticle" viewBox="-100 -100 200 200" aria-hidden="true" data-whole={share >= 1 ? 'true' : undefined}>
        {RETICLE_RINGS.map((ring, i) => (
          <g key={ring.r} className="nx-boot-ring" style={{ transform: `scale(${ringScale(i, share)}) rotate(${ring.turn * (1 - share)}deg)`, opacity: 0.25 + 0.6 * share }}>
            <circle r={ring.r} strokeDasharray={ring.dash} />
          </g>
        ))}
        <g className="nx-boot-marks">
          {rows.map((row, i) => {
            const span = 360 / rows.length;
            return <path key={row.id} data-state={row.state} d={arc(78, i * span - 90 + 4, (i + 1) * span - 90 - 4)} />;
          })}
        </g>
      </svg>
      <div className="nx-boot-card">
        <p className="nx-boot-name" aria-hidden="true">
          {name.map((letter, i) => (
            <span key={i} data-lit={letter.lit ? 'true' : undefined}>
              {letter.char}
            </span>
          ))}
        </p>
        <p className="nx-boot-title" aria-hidden="true">{t('boot.title')}</p>
        {/* One mark per check, lit by that check's own answer. */}
        <div className="nx-boot-dots" aria-hidden="true">
          {rows.map((row) => (
            <i key={row.id} data-state={row.state} title={`${t(row.label)} · ${value(row)}`} />
          ))}
        </div>
        <div className="nx-boot-bar" aria-hidden="true">
          <i style={{ transform: `scaleX(${answered / rows.length})` }} />
        </div>
        <p className="nx-boot-count" aria-hidden="true">{t('boot.count', { n: answered, of: rows.length })}</p>
        {failed.length > 0 && <p className="nx-boot-warn" aria-hidden="true">{failed.map((row) => `${t(row.label)} · ${t(STATE[row.state])}`).join('   ')}</p>}
        <ul className="nx-boot-rows nx-visually-hidden">
          {rows.map((row) => (
            <li key={row.id} data-state={row.state}>
              <span>{t(row.label)}</span> <span>{value(row)}</span>
            </li>
          ))}
        </ul>
        <p className="nx-boot-skip">{t('boot.skip')}</p>
      </div>
    </div>
  );
}

/** An SVG arc on a circle of radius `r` from `a0` to `a1` degrees (0 = right, clockwise). */
function arc(r: number, a0: number, a1: number): string {
  const p = (a: number) => [r * Math.cos((a * Math.PI) / 180), r * Math.sin((a * Math.PI) / 180)].map((n) => n.toFixed(2)).join(' ');
  return `M ${p(a0)} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${p(a1)}`;
}
