import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { t } from '../../i18n';

/**
 * Shown only in safe mode (electron/main.js, plan R4): the app crashed again and again, so optional
 * background services were kept off. Says so plainly and offers to start normally.
 */
export function SafeModeBanner({ ipc, onOpenStatus }: { ipc: IpcClient; onOpenStatus: () => void }) {
  const [crashes, setCrashes] = useState<number | null>(null);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    let live = true;
    ipc.invoke('safe-mode:status').then((r) => { if (live && r.ok && r.on) setCrashes(r.crashes); }).catch(() => {});
    return () => { live = false; };
  }, [ipc]);
  if (crashes === null) return null;
  return (
    <div className="nx-safe-mode" role="alert">
      <p className="nx-safe-mode-text">
        <strong>{t('safe.title')}</strong> {t('safe.text', { n: crashes })}
      </p>
      <div className="nx-safe-mode-actions">
        <button type="button" className="nx-btn nx-btn-ghost" onClick={onOpenStatus}>{t('safe.check')}</button>
        <button
          type="button"
          className="nx-btn"
          disabled={leaving}
          onClick={() => {
            setLeaving(true);
            // invoke never throws: a refusal comes back as ok:false, and the button is freed again.
            void ipc.invoke('safe-mode:leave').then((r) => { if (!r?.ok) setLeaving(false); }, () => setLeaving(false));
          }}
        >
          {t('safe.leave')}
        </button>
      </div>
    </div>
  );
}
