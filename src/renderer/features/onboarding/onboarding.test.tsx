import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge, fakeRtc } from '../../test/fakes';
import { App } from '../../app/App';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { language, setLanguage } from '../../i18n';
import { Onboarding } from './Onboarding';
import { AFTER_KEY, SEEN_KEY, brainState, canContinue, cleanName, finishOnboarding, flowReducer, initialState, micLevel, needsOnboarding, saveSetupOutcome, takeSetupOutcome } from './logic';

const CONFIG = { ok: true, mode: 'custom', provider: 'gemini', models: {}, ready: true, missing: [], characterId: null };

describe('onboarding logic', () => {
  afterEach(() => setLanguage('en'));

  it('is needed until the shared flag says it is done', () => {
    localStorage.removeItem(SEEN_KEY);
    expect(needsOnboarding(localStorage)).toBe(true);
    localStorage.setItem(SEEN_KEY, 'true');
    expect(needsOnboarding(localStorage)).toBe(false);
    expect(needsOnboarding(null)).toBe(true);
  });

  it('moves step by step; the name step needs a name', () => {
    let s = initialState();
    expect(canContinue(s)).toBe(false);
    expect(flowReducer(s, { type: 'next' }).step).toBe('name');
    s = flowReducer(s, { type: 'set', patch: { name: '  Rahim  ' } });
    s = flowReducer(s, { type: 'next' });
    expect(s.step).toBe('language');
    s = flowReducer(s, { type: 'back' });
    expect(s.step).toBe('name');
    expect(cleanName('  a   b ')).toBe('a b');
  });

  it('reads the brain state', () => {
    expect(brainState(CONFIG as never)).toEqual({ kind: 'ready', provider: 'gemini', local: false });
    expect(brainState({ ...CONFIG, ready: false, missing: ['gemini'] } as never)).toEqual({ kind: 'missing', missing: ['gemini'] });
    expect(brainState({ ok: false })).toEqual({ kind: 'unknown' });
  });

  it('mic level: silence is 0, loud is high', () => {
    expect(micLevel(new Uint8Array(64).fill(128))).toBe(0);
    expect(micLevel(Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 200 : 56)))).toBeGreaterThan(0.5);
  });

  it('finish saves name, character, memory, sets the flag, and changes the language last', async () => {
    localStorage.removeItem(SEEN_KEY);
    const ipc = fakeBridge({
      'load-user-profile': { name: '', location: 'Dhaka', bio: 'x' },
      'save-user-profile': { success: true },
      'voice-beta:save-config': CONFIG,
      'memory:set-paused': { ok: true, paused: true },
      'language:set': { success: true, mode: 'bn', changed: true },
    });
    const res = await finishOnboarding(createIpcClient(ipc.bridge), { name: 'Rahim', language: 'bn', character: 'female_soulmate', memoryOn: false }, localStorage, 'auto');
    expect(res).toEqual({ ok: true, failed: [], reloading: true });
    expect(ipc.invoke).toHaveBeenCalledWith('save-user-profile', { location: 'Dhaka', name: 'Rahim', bio: 'x' });
    expect(ipc.invoke).toHaveBeenCalledWith('voice-beta:save-config', { characterId: 'female_soulmate' });
    expect(ipc.invoke).toHaveBeenCalledWith('memory:set-paused', { paused: true });
    const channels = ipc.invoke.mock.calls.map((c) => c[0]);
    expect(channels[channels.length - 1]).toBe('language:set');
    expect(localStorage.getItem(SEEN_KEY)).toBe('true');
    expect(localStorage.getItem('jarvis_onboarding_name')).toBe('Rahim');
  });

  it('setup run again with another character active leaves that character alone', async () => {
    const ipc = fakeBridge({ 'load-user-profile': { name: 'R' }, 'save-user-profile': { success: true }, 'voice-beta:save-config': CONFIG, 'memory:set-paused': { ok: true } });
    const res = await finishOnboarding(createIpcClient(ipc.bridge), { name: 'R', language: 'en', character: 'male_jarvis', keepCharacter: true, memoryOn: true }, localStorage, 'en');
    expect(res).toEqual({ ok: true, failed: [], reloading: false });
    expect(ipc.invoke).not.toHaveBeenCalledWith('voice-beta:save-config', expect.anything());
  });

  it('the character step pre-selects nothing when another character is active, and says it stays', async () => {
    const ipc = fakeBridge({
      'language:get': { mode: 'en' }, 'load-user-profile': { name: 'Rahim' }, 'memory:status': { ok: true, enabled: true, paused: false },
      'voice-beta:get-config': { ...CONFIG, characterId: 'male_mentor' },
    });
    render(<Onboarding ipc={createIpcClient(ipc.bridge)} rerun onDone={() => {}} onOpenSettings={() => {}} />);
    await waitFor(() => expect((screen.getByLabelText('Your name') as HTMLInputElement).value).toBe('Rahim'));
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    const radios = await screen.findAllByRole('radio');
    expect(radios.some((r) => (r as HTMLInputElement).checked)).toBe(false);
    expect(screen.getByText('You already use another character. It stays as it is unless you pick one here.')).toBeTruthy();
  });

  it('finish reports failed parts, keeps the language when it did not change', async () => {
    const ipc = fakeBridge({ 'load-user-profile': null, 'save-user-profile': { success: false }, 'voice-beta:save-config': { ok: false }, 'memory:set-paused': { ok: true } });
    const res = await finishOnboarding(createIpcClient(ipc.bridge), { name: 'R', language: 'en', character: 'male_jarvis', memoryOn: true }, localStorage, 'en');
    expect(res.failed).toEqual(['profile', 'character']);
    expect(ipc.invoke).not.toHaveBeenCalledWith('language:set', expect.anything());
  });
});

describe('onboarding: memory that could not be read, and the outcome carried over a reload', () => {
  afterEach(() => setLanguage('en'));

  it('finish sends nothing to memory when its status was unknown (a paused memory stays paused)', async () => {
    const ipc = fakeBridge({ 'load-user-profile': { name: 'R' }, 'save-user-profile': { success: true }, 'voice-beta:save-config': CONFIG, 'memory:set-paused': { ok: true } });
    const res = await finishOnboarding(createIpcClient(ipc.bridge), { name: 'R', language: 'en', character: 'male_jarvis', memoryOn: true, memoryUnknown: true }, localStorage, 'en');
    expect(res).toEqual({ ok: true, failed: [], reloading: false });
    expect(ipc.invoke).not.toHaveBeenCalledWith('memory:set-paused', expect.anything());
  });

  it('the screen: memory:status that fails means Finish does not touch the pause', async () => {
    const user = userEvent.setup();
    const ipc = fakeBridge({
      'language:get': { mode: 'en' }, 'load-user-profile': { name: 'Rahim' }, 'voice-beta:get-config': CONFIG,
      'memory:status': { ok: false, code: 'not_ready' },
      'save-user-profile': { success: true }, 'voice-beta:save-config': CONFIG, 'memory:set-paused': { ok: true, paused: false },
    });
    const onDone = vi.fn();
    render(<Onboarding ipc={createIpcClient(ipc.bridge)} rerun onDone={onDone} onOpenSettings={vi.fn()} />);
    await waitFor(() => expect((screen.getByLabelText('Your name') as HTMLInputElement).value).toBe('Rahim'));
    for (let i = 0; i < 7; i++) await user.click(document.querySelector('.nx-onb button[type="submit"]')!);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(ipc.invoke).toHaveBeenCalledWith('save-user-profile', expect.anything());
    expect(ipc.invoke).not.toHaveBeenCalledWith('memory:set-paused', expect.anything());
  });

  it('the outcome is written once and read once; junk is ignored', () => {
    saveSetupOutcome(sessionStorage, { failed: ['profile', 'memory'], first: true });
    expect(takeSetupOutcome(sessionStorage)).toEqual({ failed: ['profile', 'memory'], first: true });
    expect(takeSetupOutcome(sessionStorage)).toBeNull();
    sessionStorage.setItem(AFTER_KEY, '{"failed":["profile","<b>x</b>"],"first":"yes"}');
    expect(takeSetupOutcome(sessionStorage)).toEqual({ failed: ['profile'], first: false });
    sessionStorage.setItem(AFTER_KEY, 'not json');
    expect(takeSetupOutcome(sessionStorage)).toBeNull();
    expect(takeSetupOutcome(null)).toBeNull();
  });

  it('D7: Finish with a new language and a failed part keeps the outcome for after the reload', async () => {
    const user = userEvent.setup();
    const ipc = fakeBridge({
      'language:get': { mode: 'en' }, 'load-user-profile': { name: 'Rahim' }, 'voice-beta:get-config': CONFIG,
      'memory:status': { ok: true, enabled: true, paused: false },
      'save-user-profile': { success: false }, 'voice-beta:save-config': CONFIG, 'memory:set-paused': { ok: true, paused: false },
      'language:set': { success: true, mode: 'bn', changed: true },
    });
    const onDone = vi.fn();
    render(<Onboarding ipc={createIpcClient(ipc.bridge)} rerun={false} onDone={onDone} onOpenSettings={vi.fn()} />);
    await waitFor(() => expect((screen.getByLabelText('Your name') as HTMLInputElement).value).toBe('Rahim'));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(await screen.findByRole('radio', { name: /বাংলা/ }));
    for (let i = 0; i < 6; i++) await user.click(document.querySelector('.nx-onb button[type="submit"]')!);
    await waitFor(() => expect(ipc.invoke).toHaveBeenCalledWith('language:set', { mode: 'bn' }));
    await waitFor(() => expect(sessionStorage.getItem(AFTER_KEY)).not.toBeNull());
    expect(takeSetupOutcome(sessionStorage)).toEqual({ failed: ['profile'], first: true });
    expect(onDone).not.toHaveBeenCalled();
  });

  const app = (ipc: ReturnType<typeof fakeBridge>) =>
    render(
      <SessionDepsContext.Provider value={{ ipc: createIpcClient(ipc.bridge), createClient: fakeRtc().factory, fetchImpl: vi.fn(async () => new Response('[]')) }}>
        <App />
      </SessionDepsContext.Provider>,
    );

  it('D7: after the reload the app says which parts were not saved, then starts the first-run tour', async () => {
    const user = userEvent.setup();
    saveSetupOutcome(sessionStorage, { failed: ['profile', 'character'], first: true });
    app(fakeBridge({}));
    const note = await screen.findByText('Some of it was not saved: your name, the character. You can set it in Settings.');
    expect(document.getElementById('nx-tour-title')).toBeNull();
    expect(sessionStorage.getItem(AFTER_KEY)).toBeNull();
    await user.click(note.closest('[role="alert"]')!.querySelector('button')!);
    expect(screen.queryByText(/Some of it was not saved/)).toBeNull();
    await waitFor(() => expect(document.getElementById('nx-tour-title')).not.toBeNull());
  });

  it('D7: nothing failed: the tour starts straight after the reload; a re-run from Settings starts no tour', async () => {
    saveSetupOutcome(sessionStorage, { failed: [], first: true });
    const first = app(fakeBridge({}));
    await waitFor(() => expect(document.getElementById('nx-tour-title')).not.toBeNull());
    expect(screen.queryByText(/Some of it was not saved/)).toBeNull();
    first.unmount();
    saveSetupOutcome(sessionStorage, { failed: ['memory'], first: false });
    app(fakeBridge({}));
    const note = await screen.findByText('Some of it was not saved: memory. You can set it in Settings.');
    await userEvent.click(note.closest('[role="alert"]')!.querySelector('button')!);
    expect(document.getElementById('nx-tour-title')).toBeNull();
  });
});

describe('onboarding screen', () => {
  afterEach(() => setLanguage('en'));

  const answers = {
    'language:get': { mode: 'en' },
    'load-user-profile': {},
    'voice-beta:get-config': CONFIG,
    'memory:status': { ok: true, enabled: true, ready: true, paused: false },
    'save-user-profile': { success: true },
    'voice-beta:save-config': CONFIG,
    'memory:set-paused': { ok: true, paused: false },
  };

  it('walks from name to done and saves', async () => {
    localStorage.removeItem(SEEN_KEY);
    const user = userEvent.setup();
    const ipc = fakeBridge(answers);
    const onDone = vi.fn();
    render(<Onboarding ipc={createIpcClient(ipc.bridge)} rerun={false} onDone={onDone} onOpenSettings={vi.fn()} />);
    const next = () => screen.getByRole('button', { name: /Continue|Start using Jarvis/ });
    expect((next() as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText('Your name'), 'Rahim');
    await user.click(next());
    await screen.findByRole('heading', { name: 'Which language?' });
    await user.click(next());
    await screen.findByRole('heading', { name: 'Who should answer you?' });
    await user.click(next());
    await screen.findByRole('heading', { name: 'Should Jarvis remember?' });
    await user.click(next());
    await screen.findByText('Ready: gemini.');
    await user.click(next());
    await screen.findByRole('heading', { name: 'Check your microphone' });
    await user.click(next());
    await screen.findByRole('heading', { name: 'All set, Rahim' });
    await user.click(next());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(localStorage.getItem(SEEN_KEY)).toBe('true');
    expect(ipc.invoke).not.toHaveBeenCalledWith('language:set', expect.anything());
  });

  it('picking Bangla previews the setup in Bangla; Close on a re-run puts English back and saves nothing', async () => {
    const user = userEvent.setup();
    const ipc = fakeBridge({ ...answers, 'load-user-profile': { name: 'Rahim' } });
    const onDone = vi.fn();
    render(<Onboarding ipc={createIpcClient(ipc.bridge)} rerun onDone={onDone} onOpenSettings={vi.fn()} />);
    await waitFor(() => expect((screen.getByLabelText('Your name') as HTMLInputElement).value).toBe('Rahim'));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(await screen.findByRole('radio', { name: /বাংলা/ }));
    expect(language()).toBe('bn');
    expect(screen.getByRole('heading', { name: 'কোন ভাষা?' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'বন্ধ' }));
    expect(language()).toBe('en');
    expect(onDone).toHaveBeenCalled();
    expect(ipc.invoke).not.toHaveBeenCalledWith('save-user-profile', expect.anything());
    expect(localStorage.getItem(SEEN_KEY)).toBe('true'); // set by the test setup; a re-run never clears it
  });

  it('the app shows setup on first run only', async () => {
    localStorage.removeItem(SEEN_KEY);
    const ipc = fakeBridge(answers);
    render(
      <SessionDepsContext.Provider value={{ ipc: createIpcClient(ipc.bridge), createClient: fakeRtc().factory, fetchImpl: vi.fn(async () => new Response('[]')) }}>
        <App />
      </SessionDepsContext.Provider>,
    );
    expect(await screen.findByRole('heading', { name: 'What should I call you?' })).toBeTruthy();
  });

  it('skip marks setup as seen', async () => {
    localStorage.removeItem(SEEN_KEY);
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<Onboarding ipc={createIpcClient(fakeBridge(answers).bridge)} rerun={false} onDone={onDone} onOpenSettings={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Skip setup' }));
    expect(localStorage.getItem(SEEN_KEY)).toBe('true');
    expect(onDone).toHaveBeenCalled();
  });
});
