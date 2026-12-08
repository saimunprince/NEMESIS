import { useEffect, useId, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { FaceLockStatusRaw } from '../../types/ipc';
import { t } from '../../i18n';
import { Icon } from '../../components/Icon';
import { attemptsText, cleanPin, replyMessage, type FaceLockStatus } from './logic';
import { faceMeshAvailable } from '../../services/face/mesh';
import type { FaceEngine } from '../../services/face/engine';
import { FaceUnlock } from './FaceUnlock';

/**
 * The lock screen: shown over everything while Face Lock says the app is locked. It opens with the
 * owner's face (when this interface can read a face: see services/face/mesh.ts) or with the PIN,
 * which is always there. The PIN is masked, never shown back, and the box is emptied after every try.
 */
export function LockScreen({ ipc, status, onStatus, engine }: { ipc: IpcClient; status: FaceLockStatus; onStatus: (raw: FaceLockStatusRaw | undefined) => void; /** Tests only. */ engine?: () => FaceEngine }) {
  const canFace = faceMeshAvailable();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [waitMs, setWaitMs] = useState(status.lockoutMs);
  const input = useRef<HTMLInputElement>(null);
  const ids = useId();

  // Count a lockout down here; when it ends, ask main again (it holds the real clock).
  useEffect(() => {
    setWaitMs(status.lockoutMs);
    if (status.lockoutMs <= 0) return;
    const ends = Date.now() + status.lockoutMs;
    const timer = setInterval(() => {
      const left = ends - Date.now();
      setWaitMs(Math.max(0, left));
      if (left <= 0) {
        clearInterval(timer);
        void ipc.invoke('facelock:status').then((raw) => onStatus(raw));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [status.lockoutMs, ipc, onStatus]);

  const waiting = waitMs > 0;
  useEffect(() => {
    if (!waiting) input.current?.focus();
  }, [waiting]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || waiting || pin.length !== status.pinLength) return;
    const typed = pin;
    setPin('');
    setBusy(true);
    setError('');
    const reply = await ipc.invoke('facelock:verify-pin', { pin: typed, purpose: 'unlock' });
    setBusy(false);
    const ok = Boolean(reply && (reply as { ok?: boolean }).ok === true);
    if (!ok) setError(replyMessage(reply as never));
    onStatus((reply as { status?: FaceLockStatusRaw })?.status);
    if (!ok) setTimeout(() => input.current?.focus(), 0);
  };

  const shown = { ...status, lockoutMs: waitMs };
  const note = attemptsText(shown);

  return (
    <div className="nx-lock" role="dialog" aria-modal="true" aria-labelledby={`${ids}-title`}>
      <div className="nx-backdrop" aria-hidden="true" />
      <form className="nx-lock-card" onSubmit={submit}>
        <div className="nx-lock-mark" aria-hidden="true">
          <Icon name="lock" size={26} />
        </div>
        <h1 id={`${ids}-title`} className="nx-lock-title">
          {t('lock.title')}
        </h1>
        {canFace && <FaceUnlock ipc={ipc} waiting={waiting} onStatus={onStatus} engine={engine} />}
        <p className="nx-lock-sub">{t('lock.sub', { n: status.pinLength })}</p>
        <label className="nx-sr-only" htmlFor={`${ids}-pin`}>
          {t('lock.pinLabel')}
        </label>
        <input
          id={`${ids}-pin`}
          ref={input}
          className="nx-input nx-lock-pin"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          maxLength={status.pinLength}
          value={pin}
          disabled={busy || waiting}
          onChange={(e) => setPin(cleanPin(e.target.value, status.pinLength))}
          aria-describedby={`${ids}-note`}
          aria-invalid={error ? true : undefined}
        />
        <div className="nx-lock-dots" aria-hidden="true">
          {Array.from({ length: status.pinLength }, (_, i) => (
            <span key={i} data-on={i < pin.length ? 'true' : undefined} />
          ))}
        </div>
        <button type="submit" className="nx-btn nx-btn-primary nx-btn-wide" disabled={busy || waiting || pin.length !== status.pinLength}>
          {busy ? t('lock.checking') : t('lock.unlock')}
        </button>
        <div id={`${ids}-note`} className="nx-lock-note">
          {error && (
            <p className="nx-lock-error" role="alert">
              {error}
            </p>
          )}
          {note && (
            <p className="nx-lock-attempts" role="status" data-kind={waiting ? 'wait' : undefined}>
              {note}
            </p>
          )}
        </div>
        {!canFace && <p className="nx-lock-foot">{t('lock.pinOnly')}</p>}
      </form>
    </div>
  );
}
