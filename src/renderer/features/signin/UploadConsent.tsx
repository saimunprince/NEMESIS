import { useEffect, useState } from 'react';
import { assistantName, t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { Dialog } from '../../components/Dialog';

type Ask = { id: string; notes: number; tasks: number };

/**
 * Owner rule, approval before data upload: before the notes and to-dos made on this PC go up to the
 * signed-in account, ask once. Main counts a Yes only after a real click or key
 * (electron/main/ipc/upload-consent-handlers.js). Closing the window is no answer: nothing is sent.
 */
export function UploadConsent({ ipc }: { ipc: IpcClient }) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // The Yes was saved but the copy itself failed (offline): say so; main tries again by itself.
  const [later, setLater] = useState(false);

  useEffect(() => {
    let live = true;
    void ipc.invoke('cloud-account:upload-ask').then((r) => {
      if (live && r && r.ok === true && r.ask === true) setAsk({ id: r.id, notes: r.notes, tasks: r.tasks });
    });
    return () => { live = false; };
  }, [ipc]);

  if (!ask) return null;

  const answer = async (yes: boolean) => {
    setBusy(true);
    setProblem('');
    const r = await ipc.invoke('cloud-account:upload-answer', { id: ask.id, yes });
    setBusy(false);
    if (r && r.ok === true) { setAsk(null); return; }
    const code = r && 'code' in r ? r.code : '';
    if (code === 'no_gesture') setProblem(t('upload.noGesture'));
    else if (code === 'upload_failed') setLater(true);
    else setProblem(t('upload.failed'));
  };

  return (
    <Dialog titleId="nx-upload-consent" title={t('upload.title')} locked={busy} onClose={() => setAsk(null)}>
      <p>{t('upload.body', { notes: ask.notes, tasks: ask.tasks, name: assistantName() })}</p>
      {problem && <p className="nx-set-hint" data-kind="error" role="alert">{problem}</p>}
      {later && <p className="nx-set-hint" data-kind="error" role="alert">{t('upload.later')}</p>}
      <div className="nx-dlg-foot">
        {later ? (
          <button type="button" className="nx-btn nx-btn-primary" onClick={() => setAsk(null)}>{t('common.close')}</button>
        ) : (
          <>
            <button type="button" className="nx-btn nx-btn-primary" disabled={busy} onClick={() => void answer(true)}>{t('upload.yes')}</button>
            <button type="button" className="nx-btn" disabled={busy} onClick={() => void answer(false)}>{t('upload.no')}</button>
          </>
        )}
      </div>
    </Dialog>
  );
}
