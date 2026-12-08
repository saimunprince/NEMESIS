import { useEffect, useMemo, useRef, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { BOOT_LIMIT_MS, BOOT_MIN_MS, bootRows, bootSettled, type BootInput, type BootState } from './logic';

const STATE: Record<BootState, MessageKey> = { pending: 'boot.pending', ready: 'boot.ready', standby: 'boot.standby', off: 'boot.off', unavailable: 'boot.unavailable' };

interface Props extends Omit<BootInput, 'pc'> {
  ipc: IpcClient;
  onDone: () => void;
}

/**
 * Shown over the shell while the page's first questions are out. Each row turns when its own
 * answer arrives. Any key or a click skips it.
 */
export function BootSequence({ ipc, onDone, ...input }: Props) {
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

  return (
    <div className="nx-boot" role="status" aria-label={t('boot.title')} onClick={() => done.current()}>
      <div className="nx-boot-card">
        <p className="nx-boot-title">{t('boot.title')}</p>
        <ul className="nx-boot-rows">
          {rows.map((row) => (
            <li key={row.id} className="nx-boot-row" data-state={row.state}>
              <span className="nx-boot-dot" aria-hidden="true" />
              <span className="nx-boot-label">{t(row.label)}</span>
              <span className="nx-boot-value">
                {row.id === 'pc' && row.detail ? t('boot.cores', { n: row.detail }) : row.id === 'model' && row.detail ? row.detail : t(STATE[row.state])}
              </span>
            </li>
          ))}
        </ul>
        <p className="nx-boot-skip">{t('boot.skip')}</p>
      </div>
    </div>
  );
}
