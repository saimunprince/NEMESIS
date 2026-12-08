import { useEffect, useMemo, useRef, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { BOOT_LIMIT_MS, BOOT_MIN_MS, bootRows, bootSettled, type BootInput, type BootState } from './logic';

const STATE: Record<BootState, MessageKey> = { pending: 'boot.pending', ready: 'boot.ready', standby: 'boot.standby', off: 'boot.off', unavailable: 'boot.unavailable' };

interface Props extends Omit<BootInput, 'pc'> {
  ipc: IpcClient;
  onDone: () => void;
  /** The share of checks that have answered, 0-1, each time it changes. */
  onProgress?: (fraction: number) => void;
}

/**
 * Shown over the home while the page's first questions are out. The picture is the orb itself:
 * its points lie scattered and gather as the answers arrive (the caller passes the share on to
 * the orb). Here: one thin bar as full as that share, any check that got no answer by name, and
 * the full list for screen readers. Any key or a click skips it.
 */
export function BootSequence({ ipc, onDone, onProgress, ...input }: Props) {
  const [pc, setPc] = useState<BootInput['pc']>(undefined);
  const [late, setLate] = useState(false);
  const [held, setHeld] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;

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

  return (
    <div className="nx-boot" role="status" aria-label={t('boot.title')} onClick={() => done.current()}>
      <div className="nx-boot-card">
        <div className="nx-boot-bar" aria-hidden="true">
          <i style={{ width: `${(answered / rows.length) * 100}%` }} />
        </div>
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
