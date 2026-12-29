import { useCallback, useEffect, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { AccountState } from '../../types/ipc';
import { errorText } from './logic';
import { announceProfileChange } from '../profile/logic';
import { kst } from './keyStoreStrings';
import { LoadError, Loading, SaveStatus, Section, useSaveState } from './ui';
import { PrivacyDataGroup } from './PrivacyDataGroup';

const isAccount = (v: unknown): v is AccountState => Boolean(v && typeof v === 'object' && typeof (v as AccountState).signedIn === 'boolean');

/** Remediation S02: signed in, but the session could not be written (main's `sessionSaved: false`). */
export function sessionNotSavedText(account: Pick<AccountState, 'signedIn' | 'sessionSaved' | 'sessionCode'> | null): string {
  if (!account || !account.signedIn || account.sessionSaved !== false) return '';
  const keyring = account.sessionCode === 'secure_storage_unprotected' || account.sessionCode === 'secure_storage_unavailable';
  return kst(keyring ? 'sessionNotSavedKeyring' : 'sessionNotSaved');
}

/** The Jarvis account (electron/services/cloud-account.js): notes and to-dos sync, the phone finds this PC. */
export function AccountSection({ ipc }: { ipc: IpcClient }) {
  const [account, setAccount] = useState<AccountState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [google, setGoogle] = useState(false);
  const act = useSaveState();

  const load = useCallback(async () => {
    setLoadError(null);
    const result = await ipc.invoke('cloud-account:status');
    if (isAccount(result)) setAccount(result);
    else setLoadError(errorText(result));
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  // A change of account reloads the window (main process), so success needs no further update here.
  const after = (result: unknown, done: string) => {
    const r = (result ?? {}) as { ok?: boolean; needsConfirmation?: boolean };
    if (r.ok) {
      if (isAccount(result)) setAccount(result);
      // The profile panel's header and picture follow the account at once.
      announceProfileChange();
      act.saved(r.needsConfirmation ? t('account.confirmEmail') : done);
    } else act.failed(errorText(result));
  };

  // Sign in, or create the account, with the email and password typed here.
  const withEmail = async (create: boolean) => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      act.failed(t('account.enterEmail'));
      return;
    }
    if (password.length < 6) {
      act.failed(t('account.shortPassword'));
      return;
    }
    act.saving();
    // 'cloud-account:sign-up' takes and answers the same shape as sign-in (cast until it is in types/ipc.ts).
    const channel = (create ? 'cloud-account:sign-up' : 'cloud-account:sign-in') as 'cloud-account:sign-in';
    const result = await ipc.invoke(channel, { email: email.trim(), password });
    setPassword('');
    after(result, create ? t('account.createdNote' as MessageKey) : t('account.signedInNote'));
  };

  const signIn = (e: React.FormEvent) => {
    e.preventDefault();
    void withEmail(false);
  };

  const signInGoogle = async () => {
    setGoogle(true);
    act.reset();
    const result = await ipc.invoke('cloud-account:google');
    setGoogle(false);
    // Cancelled from here (the button below): nothing failed, so nothing is reported.
    if ((result as { code?: unknown } | null)?.code === 'cancelled') return;
    after(result, t('account.googleNote'));
  };

  const signOut = async () => {
    act.saving();
    after(await ipc.invoke('cloud-account:sign-out'), t('account.signedOutNote'));
  };

  return (
    <Section id="nx-set-account" title={t('account.title')} intro={t('account.intro')}>
      {!account && !loadError && <Loading what={t('load.account')} />}
      {loadError && !account && <LoadError text={loadError} onRetry={() => void load()} />}
      {account && !account.configured && <p className="nx-set-empty">{t('account.notSetUp')}</p>}
      {account && account.configured && account.signedIn && (
        <div className="nx-set-group">
          <p className="nx-set-current">
            <span className="nx-micro">{t('account.signedIn')}</span> {account.email || t('account.yours')}
          </p>
          {sessionNotSavedText(account) && (
            <p className="nx-set-hint" data-kind="error" role="alert" data-session-not-saved="">
              {sessionNotSavedText(account)}
            </p>
          )}
          <div className="nx-set-actions">
            <button type="button" className="nx-btn" onClick={() => void signOut()} disabled={act.busy}>
              {t('account.signOut')}
            </button>
          </div>
          <SaveStatus state={act.state} />
        </div>
      )}
      {account && account.configured && !account.signedIn && (
        <div className="nx-set-group">
          <p className="nx-set-current">
            <span className="nx-micro">{t('account.notSignedIn')}</span>
          </p>
          <form className="nx-set-form" onSubmit={signIn} noValidate>
            <label className="nx-set-label" htmlFor="nx-acc-email">
              {t('account.email')}
            </label>
            <input id="nx-acc-email" className="nx-input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
            <label className="nx-set-label" htmlFor="nx-acc-password">
              {t('account.password')}
            </label>
            <input id="nx-acc-password" className="nx-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <div className="nx-set-actions">
              <button type="submit" className="nx-btn nx-btn-primary" disabled={act.busy}>
                {t('account.signIn')}
              </button>
              <button type="button" className="nx-btn" onClick={() => void withEmail(true)} disabled={act.busy || google}>
                {t('account.create' as MessageKey)}
              </button>
              <button type="button" className="nx-btn" onClick={() => void signInGoogle()} disabled={act.busy || google}>
                {google ? t('account.googleWaiting') : t('account.google')}
              </button>
              {google && (
                <button type="button" className="nx-btn nx-btn-ghost" onClick={() => void ipc.invoke('cloud-account:google-cancel')}>
                  {t('common.cancel')}
                </button>
              )}
            </div>
          </form>
          <SaveStatus state={act.state} />
        </div>
      )}
      {!(account && account.configured) && <SaveStatus state={act.state} />}
      <PrivacyDataGroup ipc={ipc} />
    </Section>
  );
}
