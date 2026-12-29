import { describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge, fakeRtc } from '../../test/fakes';
import { App } from '../../app/App';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { announceProfileChange } from '../profile/logic';
import { SEEN_KEY } from '../onboarding/logic';
import { AccountGate } from './AccountGate';
import { LOCAL_ONLY_KEY, accountName, formProblem, gateView, resultMessage, worthRetry } from './logic';

const IN = { configured: true, signedIn: true, email: 'asha@example.com', userId: 'u1', phoneUrl: '' };
const OUT = { configured: true, signedIn: false, email: '', userId: '', phoneUrl: '' };
const NOT_SET_UP = { configured: false, signedIn: false, email: '', userId: '', phoneUrl: '' };

function renderApp(answers: Record<string, unknown>) {
  const ipc = fakeBridge(answers);
  render(
    <SessionDepsContext.Provider value={{ ipc: createIpcClient(ipc.bridge), createClient: fakeRtc().factory, fetchImpl: vi.fn(async () => new Response('[]')) }}>
      <App />
    </SessionDepsContext.Provider>,
  );
  return ipc;
}

const signInHeading = () => screen.queryByRole('heading', { name: 'Sign in to Jarvis' });
const settingsButton = () => screen.queryByRole('button', { name: 'Settings' });

describe('sign-in gate logic', () => {
  it('decides the view from the status', () => {
    expect(gateView({ status: undefined, failed: false, localOnly: false })).toBe('loading');
    expect(gateView({ status: OUT, failed: false, localOnly: false })).toBe('signin');
    expect(gateView({ status: IN, failed: false, localOnly: false })).toBe('open');
    expect(gateView({ status: NOT_SET_UP, failed: false, localOnly: false })).toBe('not-configured');
    expect(gateView({ status: NOT_SET_UP, failed: false, localOnly: true })).toBe('open');
    // "Continue on this PC only" counts only while there is no account server.
    expect(gateView({ status: OUT, failed: false, localOnly: true })).toBe('signin');
    // A status that cannot be read keeps the app shut (owner rule: no app screen until signed in); a smoke run goes straight in.
    expect(gateView({ status: { ok: false, code: 'not_allowed' }, failed: true, localOnly: false })).toBe('unavailable');
    expect(gateView({ status: undefined, failed: true, localOnly: true })).toBe('unavailable');
    expect(gateView({ status: { ...OUT, smoke: true }, failed: false, localOnly: false })).toBe('open');
    // The last good answer wins over a later failed read.
    expect(gateView({ status: OUT, failed: true, localOnly: false })).toBe('signin');
  });

  it('asks again only when the handler threw', () => {
    expect(worthRetry({ ok: false, code: 'ipc_failed' })).toBe(true);
    expect(worthRetry({ ok: false, code: 'no_bridge' })).toBe(false);
    expect(worthRetry({ ok: false, code: 'not_allowed' })).toBe(false);
    expect(worthRetry(OUT)).toBe(false);
  });

  it("takes the account's own name only", () => {
    expect(accountName({ email: 'asha@example.com', name: 'Asha  Rahman' })).toBe('Asha Rahman');
    // Main answers the part before the @ when the account has no name, and the PC user when signed out.
    expect(accountName({ email: 'asha@example.com', name: 'asha' })).toBe('');
    expect(accountName({ email: 'local', name: 'pcuser' })).toBe('');
    expect(accountName({ ok: false, code: 'x' })).toBe('');
    expect(accountName(null)).toBe('');
  });

  it('checks the form and words the answer', () => {
    expect(formProblem('nope', 'secret1')).toBe('email');
    expect(formProblem('a@b.co', '123')).toBe('password');
    expect(formProblem(' a@b.co ', '123456')).toBeNull();
    expect(resultMessage({ ok: false, code: 'invalid_credentials', message: 'Wrong email or password.' }, 'fallback')).toBe('Wrong email or password.');
    expect(resultMessage({ ok: false, code: 'ipc_failed', message: "Error invoking remote method 'x'" }, 'fallback')).toBe('fallback');
    expect(resultMessage(undefined, 'fallback')).toBe('fallback');
  });

  it('a failure code from the account service is said in the interface language, not in main\'s English', () => {
    setLanguage('bn');
    try {
      const said = resultMessage({ ok: false, code: 'network', message: 'Could not reach the account server. Check the internet connection.' }, 'fallback');
      expect(said).toBe('অ্যাকাউন্ট সার্ভারে পৌঁছানো গেল না। ইন্টারনেট সংযোগ দেখুন।');
      expect(resultMessage({ ok: false, code: 'google_timeout', message: 'The sign-in window was left open too long. Try again.' }, 'fallback')).not.toMatch(/[A-Za-z]{4}/);
      expect(resultMessage({ ok: true, needsConfirmation: true, code: 'confirm_email', message: 'Almost there: …' }, 'fallback')).toMatch(/নিশ্চিতকরণ/);
      // A code the screen does not know keeps the server's own words.
      expect(resultMessage({ ok: false, code: 'some_new_code', message: 'Server words.' }, 'fallback')).toBe('Server words.');
    } finally { setLanguage('en'); }
  });

  it('every code the account service answers with has English and Bangla words', async () => {
    const { SIGNIN_EN, SIGNIN_BN } = await import('./strings');
    for (const code of ['invalid_credentials', 'email_not_confirmed', 'user_already_exists', 'weak_password', 'over_email_send_rate_limit', 'email_address_invalid', 'signup_disabled', 'network', 'timeout', 'not_configured', 'bad_email', 'short_password', 'incomplete_answer', 'confirm_email', 'google_off', 'google_timeout', 'google_page_failed', 'browser_failed', 'google_no_code', 'google_unfinished']) {
      const key = `signin.err.${code}` as keyof typeof SIGNIN_EN;
      expect(SIGNIN_EN[key], code).toBeTruthy();
      expect(SIGNIN_BN[key], code).toMatch(/[\u0980-\u09FF]/);
    }
  });
});

describe('sign-in gate in the app', () => {
  it('while the status is on its way: a neutral wait, neither the gate nor the home', async () => {
    renderApp({ 'cloud-account:status': () => new Promise(() => {}) });
    expect(screen.getByRole('status').textContent).toContain('Checking your account');
    expect(signInHeading()).toBeNull();
    expect(settingsButton()).toBeNull();
    expect(document.querySelector('.nx-app')).toBeNull();
  });

  it('signed out: only the sign-in screen, the app is not mounted', async () => {
    const ipc = renderApp({ 'cloud-account:status': OUT });
    expect(await screen.findByRole('heading', { name: 'Sign in to Jarvis' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Continue with Google/ })).toBeTruthy();
    expect(screen.getByLabelText('Email')).toBe(document.activeElement);
    expect(settingsButton()).toBeNull();
    expect(document.querySelector('.nx-app')).toBeNull();
    // Nothing of the app ran: no voice engine asked, no chats read.
    expect(ipc.invoke).not.toHaveBeenCalledWith('voice-beta:status');
  });

  it('signed in: straight to the home', async () => {
    renderApp({ 'cloud-account:status': IN });
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeTruthy();
    expect(signInHeading()).toBeNull();
  });

  it('a status that cannot be read keeps the app shut and offers a retry', async () => {
    let answer: unknown = { ok: false, code: 'not_allowed', message: 'blocked' };
    renderApp({ 'cloud-account:status': () => answer });
    expect(await screen.findByRole('heading', { name: 'Your account could not be checked' })).toBeTruthy();
    expect(settingsButton()).toBeNull();
    expect(signInHeading()).toBeNull();
    // Retry asks again; a good answer then opens the app.
    answer = IN;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeTruthy();
  });

  it('a status that cannot be read: the retry screen reads in Bangla too', async () => {
    const en = await import('./strings');
    for (const key of ['signin.unavailableTitle', 'signin.unavailableText', 'signin.retry'] as const) {
      expect(en.SIGNIN_EN[key]).toBeTruthy();
      expect(en.SIGNIN_BN[key]).toBeTruthy();
      expect(en.SIGNIN_EN[key]).not.toMatch(/Jarvis/);
    }
  });

  it('a smoke run (status says smoke) goes straight in', async () => {
    renderApp({ 'cloud-account:status': { ...OUT, smoke: true } });
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeTruthy();
  });

  it('accounts not set up: says so, and "Continue on this PC only" opens the app and is remembered', async () => {
    const user = userEvent.setup();
    renderApp({ 'cloud-account:status': NOT_SET_UP });
    expect(await screen.findByRole('heading', { name: 'Accounts are not set up' })).toBeTruthy();
    expect(screen.queryByLabelText('Email')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Continue on this PC only' }));
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeTruthy();
    expect(localStorage.getItem(LOCAL_ONLY_KEY)).toBe('true');
  });

  it('signing out takes the app down at once and shows the gate', async () => {
    let status: unknown = IN;
    renderApp({ 'cloud-account:status': () => status });
    await screen.findByRole('button', { name: 'Settings' });
    status = OUT;
    // What Settings › Account and the profile panel announce after the sign-out answer.
    act(() => announceProfileChange());
    expect(await screen.findByRole('heading', { name: 'Sign in to Jarvis' })).toBeTruthy();
    expect(settingsButton()).toBeNull();
    expect(document.querySelector('.nx-app')).toBeNull();
  });

  it('after signing in the first-run setup comes next, with the account name filled in', async () => {
    localStorage.removeItem(SEEN_KEY);
    const user = userEvent.setup();
    let status: unknown = OUT;
    const ipc = renderApp({
      'cloud-account:status': () => status,
      'cloud-account:sign-in': () => {
        status = IN;
        return { ok: true, ...IN };
      },
      'auth-get-profile': { email: 'asha@example.com', name: 'Asha Rahman', avatarUrl: null },
      'load-user-profile': { ok: false, code: 'empty' },
    });
    await screen.findByRole('heading', { name: 'Sign in to Jarvis' });
    await user.type(screen.getByLabelText('Email'), 'asha@example.com');
    await user.type(screen.getByLabelText('Password'), 'secret12{Enter}');
    expect(ipc.invoke).toHaveBeenCalledWith('cloud-account:sign-in', { email: 'asha@example.com', password: 'secret12' });
    // Main reloads the window after a sign-in; until then the screen says it is opening.
    expect(await screen.findByText('Signed in. Opening Jarvis…')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'What should I call you?' }, { timeout: 5000 })).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Your name') as HTMLInputElement).value).toBe('Asha Rahman'));
    expect(signInHeading()).toBeNull();
  });
});

describe('sign-in screen', () => {
  const gate = (answers: Record<string, unknown>) => {
    const ipc = fakeBridge({ 'cloud-account:status': OUT, ...answers });
    render(
      <AccountGate ipc={createIpcClient(ipc.bridge)} reloadWaitMs={0}>
        {() => <p>app</p>}
      </AccountGate>,
    );
    return ipc;
  };

  it("shows the account server's own error and puts the cursor back in the password", async () => {
    const user = userEvent.setup();
    gate({ 'cloud-account:sign-in': { ok: false, code: 'invalid_credentials', message: 'Wrong email or password.' } });
    await user.type(await screen.findByLabelText('Email'), 'asha@example.com');
    await user.type(screen.getByLabelText('Password'), 'wrong-one');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Wrong email or password.');
    expect(screen.getByLabelText('Password')).toBe(document.activeElement);
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
    expect(screen.queryByText('app')).toBeNull();
  });

  it('a plain typo is said at once, without asking the server', async () => {
    const user = userEvent.setup();
    const ipc = gate({});
    await user.type(await screen.findByLabelText('Email'), 'not-an-email');
    await user.type(screen.getByLabelText('Password'), 'secret12');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Enter your email address.');
    expect(ipc.invoke).not.toHaveBeenCalledWith('cloud-account:sign-in', expect.anything());
  });

  it('busy while the server answers: every action waits', async () => {
    const user = userEvent.setup();
    gate({ 'cloud-account:sign-in': () => new Promise(() => {}) });
    await user.type(await screen.findByLabelText('Email'), 'asha@example.com');
    await user.type(screen.getByLabelText('Password'), 'secret12');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('status')).textContent).toContain('Signing in…');
    for (const name of ['Sign in', 'Create account', 'Continue with Google']) expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('create account that needs the email confirmed: says so and stays', async () => {
    const user = userEvent.setup();
    const ipc = gate({ 'cloud-account:sign-up': { ok: true, needsConfirmation: true, message: 'Almost there: open the confirmation link we emailed you, then sign in.', ...OUT } });
    await user.type(await screen.findByLabelText('Email'), 'new@example.com');
    await user.type(screen.getByLabelText('Password'), 'secret12');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(ipc.invoke).toHaveBeenCalledWith('cloud-account:sign-up', { email: 'new@example.com', password: 'secret12' });
    expect((await screen.findByRole('status')).textContent).toContain('open the confirmation link');
    expect(screen.queryByText('app')).toBeNull();
  });

  it('Google: waits for the browser (the main process opens it), then opens the app', async () => {
    const user = userEvent.setup();
    let finish: (v: unknown) => void = () => {};
    let status: unknown = OUT;
    gate({ 'cloud-account:status': () => status, 'cloud-account:google': () => new Promise((r) => (finish = r)) });
    await user.click(await screen.findByRole('button', { name: 'Continue with Google' }));
    expect((await screen.findByRole('status')).textContent).toContain('Finish signing in in your browser');
    status = IN;
    await act(async () => finish({ ok: true, ...IN }));
    expect(await screen.findByText('app')).toBeTruthy();
  });

  it('a failed Google sign-in shows the reason and the form again', async () => {
    const user = userEvent.setup();
    gate({ 'cloud-account:google': { ok: false, message: 'Google sign-in is not switched on for this server yet. Use email for now.' } });
    await user.click(await screen.findByRole('button', { name: 'Continue with Google' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Google sign-in is not switched on');
    expect((screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('Google: Cancel while waiting gives the form back at once and tells main; the late answer shows no error', async () => {
    const user = userEvent.setup();
    let finish: (v: unknown) => void = () => {};
    // Main answers the cancel late: the form must not wait for it.
    const ipc = gate({ 'cloud-account:google': () => new Promise((r) => (finish = r)), 'cloud-account:google-cancel': () => new Promise(() => {}) });
    await user.click(await screen.findByRole('button', { name: 'Continue with Google' }));
    expect((screen.getByLabelText('Email') as HTMLInputElement).disabled).toBe(true);
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(ipc.invoke).toHaveBeenCalledWith('cloud-account:google-cancel');
    expect((screen.getByLabelText('Email') as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Google sign-in cancelled.');
    // The user is typing an email when the cancelled sign-in answers: nothing changes on screen.
    await user.type(screen.getByLabelText('Email'), 'asha@example.com');
    await act(async () => finish({ ok: false, code: 'cancelled', message: 'The Google sign-in was cancelled.' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('asha@example.com');
    expect((screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('Google: the Cancel button and its note read in Bangla', async () => {
    const { setLanguage } = await import('../../i18n');
    const user = userEvent.setup();
    setLanguage('bn');
    try {
      gate({ 'cloud-account:google': () => new Promise(() => {}), 'cloud-account:google-cancel': { ok: true, cancelled: true } });
      await user.click(await screen.findByRole('button', { name: 'Google দিয়ে চালিয়ে যান' }));
      await user.click(await screen.findByRole('button', { name: 'বাতিল' }));
      expect(screen.getByRole('status').textContent).toBe('Google সাইন ইন বাতিল করা হয়েছে।');
    } finally {
      setLanguage('en');
    }
  });

  it('language: a choice main could not save goes back to the language before and says so', async () => {
    const { language } = await import('../../i18n');
    const user = userEvent.setup();
    const ipc = gate({ 'language:set': { success: false, error: 'EACCES' } });
    await screen.findByRole('heading', { name: 'Sign in to Jarvis' });
    await user.click(screen.getByRole('button', { name: 'বাংলা' }));
    expect(ipc.invoke).toHaveBeenCalledWith('language:set', { mode: 'bn' });
    expect((await screen.findByRole('alert')).textContent).toBe('The language could not be saved. Try again.');
    expect(language()).toBe('en');
    expect(screen.getByRole('heading', { name: 'Sign in to Jarvis' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'English' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('Bangla: the screen reads in Bangla', async () => {
    const { setLanguage } = await import('../../i18n');
    setLanguage('bn');
    try {
      gate({});
      expect(await screen.findByRole('heading', { name: 'জার্ভিসে সাইন ইন করুন' })).toBeTruthy();
    } finally {
      setLanguage('en');
    }
  });
});
