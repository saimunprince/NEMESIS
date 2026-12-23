import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { MemoryRecovery } from '../../types/ipc';
import { dateFormat, t } from '../../i18n';

const WHEN = dateFormat({ dateStyle: 'medium', timeStyle: 'short' });
const SEEN_KEY = 'nx.memRecoverySeen';

const seenStore = (): Storage | null => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
};

/**
 * PS-03: the memory file was damaged at this start (electron/services/memory/service.js). Says
 * plainly what happened: which backup was put back (or that memory started empty) and where the
 * damaged file was kept. Shown until "OK"; once per repair.
 */
export function MemoryRecoveryBanner({ ipc }: { ipc: IpcClient }) {
  const [rec, setRec] = useState<MemoryRecovery | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.resolve(ipc.invoke('memory:status'))
      .then((s) => {
        const r = s && s.ok === true ? (s as { recovery?: MemoryRecovery }).recovery : undefined;
        if (live && r && seenStore()?.getItem(SEEN_KEY) !== String(r.at)) setRec(r);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [ipc]);
  if (!rec) return null;
  const close = () => {
    try {
      seenStore()?.setItem(SEEN_KEY, String(rec.at));
    } catch {
      // Private mode: shown again next start.
    }
    setRec(null);
  };
  return (
    <div className="nx-safe-mode nx-mem-recovered" role="alert">
      <p className="nx-safe-mode-text">
        <strong>{t('memRecover.title')}</strong>{' '}
        {rec.restoredFrom && rec.restoredAt ? t('memRecover.restored', { when: WHEN.format(rec.restoredAt) }) : t('memRecover.empty')}{' '}
        {t('memRecover.kept', { path: rec.movedTo })}
      </p>
      <div className="nx-safe-mode-actions">
        <button type="button" className="nx-btn" onClick={close}>
          {t('memRecover.ok')}
        </button>
      </div>
    </div>
  );
}
