import { useEffect, useId, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { language, loadLanguage, setLanguage, type UiLanguage } from '../../i18n';
import { assistantName } from '../../i18n/name';
import { Icon } from '../../components/Icon';
import { formProblem, resultMessage } from './logic';
import { sx } from './strings';
import '../../styles/signin.css';

export interface SignInScreenProps {
  ipc: IpcClient;
  /** signin = the account form; not-configured = this build has no account server. */
  mode: 'signin' | 'not-configured';
  /** The account service answered ok and signed in: the gate opens the app (main also reloads the window). */
  onSignedIn: () => void;
  /** "Continue on this PC only" (not-configured only). */
  onLocalOnly: () => void;
}

type Busy = null | 'google' | 'signin' | 'create' | 'opening';
type Note = { kind: 'error' | 'info'; text: string } | null;

/**
 * The full-window sign-in screen the new interface opens on while no Jarvis account is signed in.
 * Same card and words as the first-run setup (nx-onb), so the two read as one flow: sign in, then setup.
 */
export function SignInScreen({ ipc, mode, onSignedIn, onLocalOnly }: SignInScreenProps) {
  const ids = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [note, setNote] = useState<Note>(null);
  const [field, setField] = useState<'email' | 'password' | null>(null);
  const [, setLang] = useState<UiLanguage>(language());
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  /** Counts Google attempts: a cancel moves it on, so the cancelled attempt's late answer is not shown. */
  const googleRun = useRef(0);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  // Something went wrong in a field: the cursor goes back to it.
  useEffect(() => {
    if (field === 'email') emailRef.current?.focus();
    else if (field === 'password') passwordRef.current?.focus();
  }, [field, note]);

  const answered = (result: unknown, create: boolean) => {
    if (!live.current) return;
    const r = (result ?? {}) as { ok?: unknown; needsConfirmation?: unknown; signedIn?: unknown };
    if (r.ok === true && r.needsConfirmation === true) {
      setBusy(null);
      setNote({ kind: 'info', text: resultMessage(result, sx('signin.confirm')) });
      return;
    }
    if (r.ok === true) {
      setBusy('opening');
      setNote(null);
      onSignedIn();
      return;
    }
    setBusy(null);
    setNote({ kind: 'error', text: resultMessage(result, sx('signin.failed')) });
    if (!create) setField('password');
  };

  const withEmail = async (create: boolean) => {
    if (busy) return;
    const problem = formProblem(email, password);
    if (problem) {
      setNote({ kind: 'error', text: problem === 'email' ? sx('signin.enterEmail') : sx('signin.shortPassword') });
      setField(problem);
      return;
    }
    setField(null);
    setNote(null);
    setBusy(create ? 'create' : 'signin');
    // sign-up takes and answers the same shape as sign-in.
    const channel = (create ? 'cloud-account:sign-up' : 'cloud-account:sign-in') as 'cloud-account:sign-in';
    const result = await ipc.invoke(channel, { email: email.trim(), password });
    if (live.current) setPassword('');
    answered(result, create);
  };

  const google = async () => {
    if (busy) return;
    setField(null);
    setNote(null);
    setBusy('google');
    const run = ++googleRun.current;
    const result = await ipc.invoke('cloud-account:google');
    // Cancelled meanwhile: the form is in use again, so only a sign-in that still went through is acted on.
    if (run !== googleRun.current && (result as { ok?: unknown } | null)?.ok !== true) return;
    answered(result, true);
  };

  /** D6: stop waiting for the browser. The form is usable at once; main closes its callback server. */
  const cancelGoogle = () => {
    if (busy !== 'google') return;
    googleRun.current += 1;
    setBusy(null);
    setNote({ kind: 'info', text: sx('signin.googleCancelled') });
    void ipc.invoke('cloud-account:google-cancel');
  };

  const pickLanguage = async (next: UiLanguage) => {
    const before = language();
    if (next === before) return;
    // Shown at once; main saves the choice and loads the window again in that language.
    // The language's strings first (Bangla is a file of its own); if they cannot be read the choice is still saved.
    await loadLanguage(next).catch(() => undefined);
    setLanguage(next);
    setLang(next);
    const saved = await ipc.invoke('language:set', { mode: next });
    if (saved && saved.success === true) return;
    // Not saved: the next start would be in the old language, so the screen goes back to it and says so.
    setLanguage(before);
    if (!live.current) return;
    setLang(before);
    setNote({ kind: 'error', text: sx('signin.languageNotSaved') });
  };

  const locked = busy !== null;
  const busyText = busy === 'google' ? sx('signin.googleWaiting') : busy === 'signin' ? sx('signin.busy') : busy === 'create' ? sx('signin.creating') : busy === 'opening' ? sx('signin.opening') : '';

  return (
    <div className="nx-onb nx-signin" role="dialog" aria-modal="true" aria-labelledby={`${ids}-title`} data-view={mode}>
      <div className="nx-backdrop" aria-hidden="true" />
      {/* The same signs as the first-run setup and the home screen (polish-design-home.css). */}
      <div className="nx-onb-brand" aria-hidden="true">
        <span className="nx-onb-orb">
          <i />
          <i />
          <i />
        </span>
        <span className="nx-onb-word">{assistantName().toUpperCase()}</span>
      </div>
      <div className="nx-onb-card nx-signin-card">
        <header className="nx-onb-head nx-signin-head">
          <span className="nx-micro nx-onb-kicker">{sx('signin.kicker')}</span>
          <div className="nx-signin-lang" role="group" aria-label={sx('signin.language')}>
            {(['en', 'bn'] as const).map((l) => (
              <button key={l} type="button" className="nx-btn nx-btn-ghost nx-btn-small" lang={l} aria-pressed={language() === l} onClick={() => void pickLanguage(l)} disabled={locked}>
                {l === 'en' ? 'English' : 'বাংলা'}
              </button>
            ))}
          </div>
        </header>

        {mode === 'not-configured' ? (
          <div className="nx-onb-body nx-signin-body">
            <span className="nx-signin-mark" aria-hidden="true">
              <Icon name="person" size={22} />
            </span>
            <h1 id={`${ids}-title`} className="nx-onb-title">
              {sx('signin.localTitle')}
            </h1>
            <p className="nx-onb-text">{sx('signin.localText')}</p>
            <footer className="nx-onb-foot">
              <button type="button" className="nx-btn nx-btn-primary" onClick={onLocalOnly} autoFocus>
                {sx('signin.localContinue')}
              </button>
            </footer>
          </div>
        ) : (
          <form
            className="nx-onb-body nx-signin-body"
            noValidate
            aria-busy={locked || undefined}
            onSubmit={(e) => {
              e.preventDefault();
              void withEmail(false);
            }}
          >
            <span className="nx-signin-mark" aria-hidden="true">
              <Icon name="person" size={22} />
            </span>
            <h1 id={`${ids}-title`} className="nx-onb-title">
              {sx('signin.title')}
            </h1>
            <p className="nx-onb-text">{sx('signin.text')}</p>

            <button type="button" className="nx-btn nx-signin-google" onClick={() => void google()} disabled={locked}>
              {busy === 'google' ? <span className="nx-spinner" aria-hidden="true" /> : <GoogleMark />}
              {sx('signin.google')}
            </button>

            <div className="nx-signin-or" aria-hidden="true">
              <span>{sx('signin.or')}</span>
            </div>

            <label className="nx-field nx-signin-field" htmlFor={`${ids}-email`}>
              <span className="nx-set-label">{sx('signin.email')}</span>
              <input
                id={`${ids}-email`}
                ref={emailRef}
                className="nx-input nx-onb-input"
                type="email"
                inputMode="email"
                autoComplete="username"
                spellCheck={false}
                value={email}
                aria-invalid={field === 'email' || undefined}
                aria-describedby={note ? `${ids}-note` : undefined}
                onChange={(e) => setEmail(e.target.value)}
                disabled={locked}
                autoFocus
              />
            </label>
            <label className="nx-field nx-signin-field" htmlFor={`${ids}-password`}>
              <span className="nx-set-label">{sx('signin.password')}</span>
              <input
                id={`${ids}-password`}
                ref={passwordRef}
                className="nx-input nx-onb-input"
                type={show ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                aria-invalid={field === 'password' || undefined}
                aria-describedby={note ? `${ids}-note` : undefined}
                onChange={(e) => setPassword(e.target.value)}
                disabled={locked}
              />
            </label>
            <label className="nx-signin-show">
              <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} disabled={locked} />
              <span>{sx('signin.showPassword')}</span>
            </label>

            <div className="nx-signin-status" id={`${ids}-note`}>
              {busy ? (
                <p className="nx-set-status nx-signin-busy" role="status">
                  <span className="nx-spinner" aria-hidden="true" /> {busyText}
                  {busy === 'google' && (
                    <button type="button" className="nx-btn nx-btn-ghost nx-btn-small nx-signin-cancel" onClick={cancelGoogle}>
                      {sx('signin.googleCancel')}
                    </button>
                  )}
                </p>
              ) : note ? (
                <p className="nx-set-status" data-kind={note.kind === 'error' ? 'error' : 'saved'} role={note.kind === 'error' ? 'alert' : 'status'}>
                  {note.text}
                </p>
              ) : null}
            </div>

            <footer className="nx-onb-foot nx-signin-foot">
              <button type="button" className="nx-btn nx-btn-ghost" onClick={() => void withEmail(true)} disabled={locked}>
                {sx('signin.create')}
              </button>
              <button type="submit" className="nx-btn nx-btn-primary" disabled={locked}>
                {sx('signin.submit')}
              </button>
            </footer>
            <p className="nx-set-hint nx-signin-privacy">{sx('signin.privacy')}</p>
          </form>
        )}
      </div>
    </div>
  );
}

/** Google's "G", drawn here in the theme's text colour (no picture fetched). */
function GoogleMark() {
  return (
    <svg className="nx-signin-g" width="16" height="16" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="currentColor" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="currentColor" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="currentColor" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}
