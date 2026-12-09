import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { connectMail, disconnectMail, mailStatus, onMailEvent, setMailClient, type MailProvider, type MailStatus } from '../../services/mailCalendar';
import { LoadError, Loading, SaveStatus, Section, useSaveState } from '../settings/ui';
import { mailError, mx, type MailKey } from './strings';
import { MailExtras } from './MailExtras';
import { IcsCalendars } from './IcsCalendars';
import '../../styles/mail-calendar.css';

/**
 * Settings → Mail & calendar: per provider, the state of the connection (Not connected / Connected
 * as … / the error), the user's own OAuth client, and Connect / Disconnect. Everything shown is the
 * main process's real state (electron/services/mail-calendar); the secret is never sent back here.
 */
export function MailSection({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<MailStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await mailStatus(ipc);
    if (res.ok) {
      setState(res);
      setLoadError(null);
    } else setLoadError(mailError(res));
  }, [ipc]);

  useEffect(() => {
    void load();
    // A sign-in that finishes (or waits) in the browser shows here at once.
    return onMailEvent(ipc, (e) => {
      if (e.type === 'changed') void load();
    });
  }, [ipc, load]);

  return (
    <Section id="nx-set-mail" title={mx('mail.title')} intro={mx('mail.intro')}>
      {!state && !loadError && <Loading what={mx('mail.title')} />}
      {loadError && !state && <LoadError text={loadError} onRetry={() => void load()} />}
      {state && !state.secure && (
        <p className="nx-set-hint nx-mail-warn" role="note">
          {mx('mail.insecure')}
        </p>
      )}
      {state?.locked && <p className="nx-set-empty">{mx('mail.locked')}</p>}
      {state && !state.locked && state.providers.map((p) => <ProviderCard key={p.id} ipc={ipc} provider={p} onStatus={setState} />)}
      {state && !state.locked && <IcsCalendars ipc={ipc} onChange={() => void load()} />}
      {state && !state.locked && (state.providers.some((p) => p.connected) || (state.icsCalendars ?? 0) > 0) && <MailExtras ipc={ipc} />}
    </Section>
  );
}

const STEPS: Record<MailProvider['id'], MailKey[]> = {
  google: ['mail.google.step1', 'mail.google.step2', 'mail.google.step3', 'mail.google.step4'],
  microsoft: ['mail.ms.step1', 'mail.ms.step2', 'mail.ms.step3', 'mail.ms.step4'],
};

function statusLine(p: MailProvider): { text: string; tone: 'good' | 'bad' | 'wait' | 'off' } {
  if (p.connecting) return { text: mx('mail.waiting'), tone: 'wait' };
  if (p.connected) return { text: p.address ? mx('mail.connectedAs', { address: p.address }) : mx('mail.connected'), tone: 'good' };
  if (p.error) return { text: mx('mail.error', { text: p.error }), tone: 'bad' };
  return { text: mx('mail.notConnected'), tone: 'off' };
}

function ProviderCard({ ipc, provider: p, onStatus }: { ipc: IpcClient; provider: MailProvider; onStatus: (s: MailStatus) => void }) {
  const [clientId, setClientId] = useState(p.clientId);
  const [secret, setSecret] = useState('');
  const act = useSaveState();
  const ids = `nx-mail-${p.id}`;

  // Saved elsewhere (another window, a reset): follow the stored value while the field is untouched.
  useEffect(() => {
    setClientId(p.clientId);
  }, [p.clientId]);

  const after = (res: MailStatus | { ok: false; code: string; message?: string }, note: string) => {
    if (res.ok) {
      onStatus(res);
      act.saved(note);
    } else act.failed(mailError(res));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    act.saving();
    const res = await setMailClient(ipc, p.id, clientId.trim(), p.needsSecret && secret.trim() ? secret.trim() : undefined);
    if (res.ok) setSecret('');
    after(res, mx('mail.saved'));
  };

  const connect = async () => {
    act.reset();
    after(await connectMail(ipc, p.id), mx('mail.connectedNote'));
  };

  const disconnect = async () => {
    act.saving();
    const res = await disconnectMail(ipc, p.id);
    const note = res.ok && res.revoked === true ? mx('mail.revokedNote') : res.ok && res.revoked === false ? mx('mail.revokeFailedNote') : mx('mail.disconnectedNote');
    after(res, note);
  };

  const line = statusLine(p);
  const ready = Boolean(p.clientId) && (!p.needsSecret || p.hasSecret);
  const edited = clientId.trim() !== p.clientId || Boolean(secret.trim());

  return (
    <div className="nx-set-group nx-mail-card" data-provider={p.id}>
      <h4 className="nx-micro nx-set-group-title">{mx(p.id === 'google' ? 'mail.google' : 'mail.microsoft')}</h4>
      <p className="nx-set-current nx-mail-status" data-tone={line.tone} role="status" aria-live="polite">
        <span className="nx-micro">{mx('mail.status')}</span> <span className="nx-mail-dot" aria-hidden="true" /> {line.text}
      </p>

      <form className="nx-set-form" onSubmit={(e) => void save(e)} noValidate>
        <label className="nx-set-label" htmlFor={`${ids}-id`}>
          {mx('mail.clientId')}
        </label>
        <input id={`${ids}-id`} className="nx-input" type="text" spellCheck={false} autoComplete="off" value={clientId} onChange={(e) => setClientId(e.target.value)} disabled={p.connecting} />
        {p.needsSecret && (
          <>
            <label className="nx-set-label" htmlFor={`${ids}-secret`}>
              {mx('mail.clientSecret')}
            </label>
            <input
              id={`${ids}-secret`}
              className="nx-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={secret}
              placeholder={p.hasSecret ? mx('mail.secretSaved') : ''}
              onChange={(e) => setSecret(e.target.value)}
              disabled={p.connecting}
            />
          </>
        )}
        <div className="nx-set-actions">
          <button type="submit" className="nx-btn" disabled={act.busy || p.connecting || !edited}>
            {mx('mail.save')}
          </button>
          {!p.connected && !p.connecting && (
            <button type="button" className="nx-btn nx-btn-primary" onClick={() => void connect()} disabled={act.busy || !ready || edited}>
              {mx('mail.connect')}
            </button>
          )}
          {p.connecting && (
            <button type="button" className="nx-btn" onClick={() => void disconnect()}>
              {mx('mail.cancel')}
            </button>
          )}
          {p.connected && (
            <button type="button" className="nx-btn" onClick={() => void disconnect()} disabled={act.busy}>
              {mx('mail.disconnect')}
            </button>
          )}
        </div>
      </form>
      <SaveStatus state={act.state} />
      <p className="nx-set-hint">{mx(p.revokes ? 'mail.disconnectHintGoogle' : 'mail.disconnectHintMs')}</p>

      <details className="nx-mail-how" open={!p.clientId}>
        <summary>{mx('mail.how')}</summary>
        <ol className="nx-mail-steps">
          {STEPS[p.id].map((k) => (
            <li key={k}>{mx(k)}</li>
          ))}
        </ol>
        {p.redirectUri ? (
          <p className="nx-set-hint">
            {mx('mail.ms.redirect')} <code className="nx-mail-code">{p.redirectUri}</code>
          </p>
        ) : (
          <p className="nx-set-hint">{mx('mail.google.redirect')}</p>
        )}
        <p className="nx-set-hint">{mx('mail.scopes', { list: mx(p.id === 'google' ? 'mail.scopes.google' : 'mail.scopes.microsoft') })}</p>
      </details>
    </div>
  );
}
