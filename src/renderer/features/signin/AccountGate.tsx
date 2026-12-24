import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { IpcClient } from '../../services/ipc';
import { PROFILE_EVENT } from '../profile/logic';
import { SignInScreen } from './SignInScreen';
import { accountName, gateView, isStatus, readLocalOnly, saveLocalOnly, worthRetry } from './logic';
import { sx } from './strings';
import '../../styles/signin.css';

/** What the app gets to know about the signed-in account. */
export interface GateAccount {
  /** The account holder's own name (Google gives one), '' when the account has none. */
  name: string;
}

export interface AccountGateProps {
  ipc: IpcClient;
  storage?: Storage | null;
  /** After a sign-in main loads the window again; if that has not happened after this long, the app opens here. */
  reloadWaitMs?: number;
  /** A status read that failed is asked once more after this long. */
  retryMs?: number;
  children: (account: GateAccount) => ReactNode;
}

const safeStorage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The new interface opens only for a signed-in Jarvis account (owner's decision, 2026-12-09).
 *
 * Nothing of the app is mounted until the account is known: no boot sequence, no setup, no voice
 * session, no awareness loop, no clap or wake word. Signing out (profile panel or Settings › Account
 * announce it with PROFILE_EVENT) takes the whole app down at once, which ends the conversation and
 * every listener it had; main then loads the window again on the sign-in screen.
 */
export function AccountGate({ ipc, storage, reloadWaitMs = 2500, retryMs = 600, children }: AccountGateProps) {
  const store = storage === undefined ? safeStorage() : storage;
  const [status, setStatus] = useState<unknown>(undefined);
  const [failed, setFailed] = useState(false);
  const [localOnly, setLocalOnly] = useState(() => readLocalOnly(store));
  const [name, setName] = useState('');
  // Signed in here: the screen stays (saying so) while main loads the window again, so the app does
  // not flash up for a moment before the reload.
  const [opening, setOpening] = useState(false);
  const asked = useRef(0);
  /** Whose name was read last (the account email); null while signed out. */
  const nameOf = useRef<string | null>(null);

  const read = useCallback(async () => {
    const mine = ++asked.current;
    let raw: unknown = await ipc.invoke('cloud-account:status');
    if (!isStatus(raw) && worthRetry(raw)) {
      await wait(retryMs);
      if (mine !== asked.current) return;
      raw = await ipc.invoke('cloud-account:status');
    }
    if (mine !== asked.current) return;
    if (!isStatus(raw)) {
      // The last good answer stays; with none, the app stays shut behind a retry (see gateView).
      console.warn('[Account] status could not be read:', (raw as { code?: string } | null)?.code ?? 'no answer');
      setFailed(true);
      return;
    }
    const who = raw.signedIn ? String((raw as { email?: unknown }).email ?? '') : null;
    if (who !== null && who !== nameOf.current) {
      // For the first-run setup's name field: read before the app opens, so it is there from the start.
      const profile = await ipc.invoke('auth-get-profile');
      if (mine !== asked.current) return;
      setName(accountName(profile));
    } else if (who === null) setName('');
    nameOf.current = who;
    setFailed(false);
    // Read again on every focus: the app below is drawn again only when the answer changed.
    const next = { configured: raw.configured, signedIn: raw.signedIn, smoke: raw.smoke === true };
    setStatus((prev: unknown) => (isStatus(prev) && prev.configured === next.configured && prev.signedIn === next.signedIn && (prev.smoke === true) === next.smoke ? prev : next));
  }, [ipc, retryMs]);

  useEffect(() => {
    void read();
    const again = () => void read();
    const visible = () => {
      if (document.visibilityState === 'visible') void read();
    };
    // A sign-out (or sign-in) anywhere in the app; coming back to the window (a session the
    // server ended while away shows as signed out).
    window.addEventListener(PROFILE_EVENT, again);
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', visible);
    return () => {
      asked.current += 1;
      window.removeEventListener(PROFILE_EVENT, again);
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [read]);

  const view = gateView({ status, failed, localOnly });
  // The app is drawn again only when what it is given changes (not on every status read).
  const rendered = useMemo(() => (view === 'open' ? children({ name }) : null), [view, name, children]);
  const signedInTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (signedInTimer.current) clearTimeout(signedInTimer.current);
    },
    [],
  );

  if (view === 'open' && !opening) return <>{rendered}</>;
  if (view === 'loading') {
    return (
      <div className="nx-signin-wait" role="status" aria-live="polite">
        <div className="nx-backdrop" aria-hidden="true" />
        <span className="nx-signin-wait-line">
          <span className="nx-spinner" aria-hidden="true" />
          {sx('signin.loading')}
        </span>
      </div>
    );
  }
  if (view === 'unavailable') {
    return (
      <div className="nx-onb nx-signin" role="dialog" aria-modal="true" aria-labelledby="nx-signin-unavailable-title" data-view="unavailable">
        <div className="nx-backdrop" aria-hidden="true" />
        <div className="nx-onb-card nx-signin-card">
          <div className="nx-onb-body nx-signin-body">
            <h1 id="nx-signin-unavailable-title" className="nx-onb-title">
              {sx('signin.unavailableTitle')}
            </h1>
            <p className="nx-onb-text" role="alert">
              {sx('signin.unavailableText')}
            </p>
            <footer className="nx-onb-foot">
              <button type="button" className="nx-btn nx-btn-primary" onClick={() => void read()} autoFocus>
                {sx('signin.retry')}
              </button>
            </footer>
          </div>
        </div>
      </div>
    );
  }
  return (
    <SignInScreen
      ipc={ipc}
      mode={view === 'not-configured' ? 'not-configured' : 'signin'}
      onSignedIn={() => {
        // Main reloads the window in a moment; should it not, the app opens here.
        setOpening(true);
        if (signedInTimer.current) clearTimeout(signedInTimer.current);
        signedInTimer.current = setTimeout(() => {
          setOpening(false);
          void read();
        }, reloadWaitMs);
      }}
      onLocalOnly={() => {
        saveLocalOnly(store);
        setLocalOnly(true);
      }}
    />
  );
}
