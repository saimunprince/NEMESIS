import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { AccountState } from '../../types/ipc';
import { errorText } from './logic';
import { LoadError, Loading, SaveStatus, Section, useSaveState } from './ui';

const isAccount = (v: unknown): v is AccountState => Boolean(v && typeof v === 'object' && typeof (v as AccountState).signedIn === 'boolean');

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
      act.saved(r.needsConfirmation ? 'Check your email to confirm the account, then sign in.' : done);
    } else act.failed(errorText(result));
  };

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      act.failed('Enter your email address.');
      return;
    }
    if (password.length < 6) {
      act.failed('The password needs at least 6 characters.');
      return;
    }
    act.saving();
    const result = await ipc.invoke('cloud-account:sign-in', { email: email.trim(), password });
    setPassword('');
    after(result, 'Signed in. Jarvis reloads to use your account…');
  };

  const signInGoogle = async () => {
    setGoogle(true);
    act.reset();
    const result = await ipc.invoke('cloud-account:google');
    setGoogle(false);
    after(result, 'Signed in with Google. Jarvis reloads to use your account…');
  };

  const signOut = async () => {
    act.saving();
    after(await ipc.invoke('cloud-account:sign-out'), 'Signed out. Jarvis reloads…');
  };

  return (
    <Section id="nx-set-account" title="Account" intro="With an account your notes and to-dos sync and your phone can reach this PC. Without one everything stays on this PC.">
      {!account && !loadError && <Loading what="the account" />}
      {loadError && !account && <LoadError text={loadError} onRetry={() => void load()} />}
      {account && !account.configured && <p className="nx-set-empty">Accounts are not set up in this build. Everything stays on this PC.</p>}
      {account && account.configured && account.signedIn && (
        <div className="nx-set-group">
          <p className="nx-set-current">
            <span className="nx-micro">Signed in</span> {account.email || 'Your account'}
          </p>
          <div className="nx-set-actions">
            <button type="button" className="nx-btn" onClick={() => void signOut()} disabled={act.busy}>
              Sign out
            </button>
          </div>
        </div>
      )}
      {account && account.configured && !account.signedIn && (
        <div className="nx-set-group">
          <p className="nx-set-current">
            <span className="nx-micro">Not signed in</span>
          </p>
          <form className="nx-set-form" onSubmit={(e) => void signIn(e)} noValidate>
            <label className="nx-set-label" htmlFor="nx-acc-email">
              Email
            </label>
            <input id="nx-acc-email" className="nx-input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
            <label className="nx-set-label" htmlFor="nx-acc-password">
              Password
            </label>
            <input id="nx-acc-password" className="nx-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <div className="nx-set-actions">
              <button type="submit" className="nx-btn nx-btn-primary" disabled={act.busy || google}>
                Sign in
              </button>
              <button type="button" className="nx-btn" onClick={() => void signInGoogle()} disabled={act.busy || google}>
                {google ? 'Waiting for Google in your browser…' : 'Continue with Google'}
              </button>
            </div>
          </form>
        </div>
      )}
      <SaveStatus state={act.state} />
    </Section>
  );
}
