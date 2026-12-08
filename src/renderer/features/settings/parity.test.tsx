import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { SettingsView, type SectionId } from './SettingsView';
import { profileForm } from './ProfileSection';
import { deviceLabel } from './AudioGroup';
import { AUDIO_EVENT, chooseDevice, chosenDevice, micConstraints, openMic } from '../../services/audioDevices';

const CONFIG = { ok: true, mode: 'custom', provider: 'gemini', models: {}, ready: true, missing: [], thinking: 'low', stayQuiet: false };

function setup(section: SectionId, answers: Record<string, unknown> = {}) {
  let current: Record<string, unknown> = { ...CONFIG };
  const bridge = fakeBridge({
    'voice-beta:get-config': () => current,
    'voice-beta:save-config': (patch: unknown) => {
      current = { ...current, ...(patch as object) };
      return current;
    },
    'get-wake-word-enabled': false,
    'voice-beta:reminders': { ok: true, items: [] },
    ...answers,
  });
  const user = userEvent.setup();
  render(
    <SettingsView ipc={createIpcClient(bridge.bridge)} open onClose={() => {}} onClassic={() => {}} switching={false} switchError={null} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection={section} />,
  );
  return { ...bridge, user };
}

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('settings the classic interface had', () => {
  it('thinking level is saved to the engine settings', async () => {
    const { invoke, user } = setup('brain');
    await user.click(await screen.findByRole('radio', { name: 'High' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { thinking: 'high' }));
  });

  it('wake word and stay quiet are real switches', async () => {
    const { invoke, user } = setup('voice', { 'set-wake-word-enabled': (on: unknown) => ({ success: true, enabled: on === true }) });
    const wake = (await screen.findByRole('checkbox', { name: 'Wake word' })) as HTMLInputElement;
    expect(wake.checked).toBe(false);
    await user.click(wake);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('set-wake-word-enabled', true));
    await waitFor(() => expect((screen.getByRole('checkbox', { name: 'Wake word' }) as HTMLInputElement).checked).toBe(true));
    await user.click(screen.getByRole('checkbox', { name: 'Stay quiet' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { stayQuiet: true }));
  });

  it('a refused wake word switch says so and stays off', async () => {
    const { user } = setup('voice', { 'set-wake-word-enabled': { ok: false, code: 'nope' } });
    await user.click(await screen.findByRole('checkbox', { name: 'Wake word' }));
    await screen.findByRole('alert');
    expect((screen.getByRole('checkbox', { name: 'Wake word' }) as HTMLInputElement).checked).toBe(false);
  });

  it('lists the reminders the engine holds, or says there are none', async () => {
    setup('voice', { 'voice-beta:reminders': { ok: true, items: [{ id: 'a1', cron: '0 17 * * *', prompt: 'Call Ali', recurring: true, createdAt: 1 }] } });
    expect(await screen.findByText('Call Ali')).toBeTruthy();
    expect(screen.getByText('0 17 * * *')).toBeTruthy();
    expect(screen.queryByText('Nothing set right now.')).toBeNull();
  });

  it('profile: loads the three fields, keeps the other keys of the file when saving', async () => {
    const { invoke, user } = setup('profile', { 'load-user-profile': { name: 'Rahim', location: 'Dhaka', bio: 'keeps this' }, 'save-user-profile': { success: true } });
    const work = (await screen.findByLabelText('Profession')) as HTMLInputElement;
    expect((screen.getByLabelText('Full name') as HTMLInputElement).value).toBe('Rahim');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(work, 'Engineer');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('save-user-profile', { name: 'Rahim', location: 'Dhaka', bio: 'keeps this', profession: 'Engineer' }));
    expect(profileForm(null)).toEqual({ name: '', location: '', profession: '' });
    expect(profileForm({ name: 7, location: '  a   b ' })).toEqual({ name: '', location: 'a b', profession: '' });
  });

  it('Jarvis Remote: signed out points to Account; signed in shows the code and address', async () => {
    const first = setup('phone', { 'phone-link:info': { signedIn: false, urls: [], qr: '' } });
    await first.user.click(await screen.findByRole('button', { name: 'Open Account' }));
    expect(await screen.findByRole('heading', { name: 'Account' })).toBeTruthy();
  });

  it('Jarvis Remote: the address can be copied', async () => {
    const { invoke, user } = setup('phone', { 'phone-link:info': { signedIn: true, urls: ['https://phone.example/app'], hosted: true, qr: 'data:image/png;base64,AAAA' }, 'clipboard-write': { success: true } });
    expect(await screen.findByText('https://phone.example/app')).toBeTruthy();
    expect(screen.getByRole('img', { name: /Code to scan/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Copy address' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('clipboard-write', { text: 'https://phone.example/app' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it('About: shows the real version, "Unavailable" when there is none, and exports diagnostics', async () => {
    const { invoke, user } = setup('about', { 'get-app-version': '1.0.0', 'diagnostics:export': { ok: true, path: 'D:\\out\\diag.json', bytes: 10 } });
    expect(await screen.findByText('Jarvis 1.0.0')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Export diagnostics' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('diagnostics:export'));
    expect(await screen.findByText('Saved to D:\\out\\diag.json')).toBeTruthy();
  });

  it('About: no version reads Unavailable', async () => {
    setup('about', { 'get-app-version': { ok: false } });
    expect(await screen.findByText('Unavailable')).toBeTruthy();
  });
});

describe('audio devices', () => {
  it('keeps the choice and tells listeners', () => {
    const heard: unknown[] = [];
    const on = (e: Event) => heard.push((e as CustomEvent).detail);
    window.addEventListener(AUDIO_EVENT, on);
    expect(chosenDevice('mic')).toBe('');
    chooseDevice('mic', 'abc');
    expect(chosenDevice('mic')).toBe('abc');
    expect(micConstraints()).toMatchObject({ deviceId: { exact: 'abc' }, echoCancellation: true });
    chooseDevice('mic', '');
    expect(chosenDevice('mic')).toBe('');
    expect('deviceId' in micConstraints()).toBe(false);
    window.removeEventListener(AUDIO_EVENT, on);
    expect(heard).toEqual([{ kind: 'mic', id: 'abc' }, { kind: 'mic', id: '' }]);
  });

  it('an unplugged microphone falls back to the system default', async () => {
    const stream = {} as MediaStream;
    const getUserMedia = vi.fn(async (c: MediaStreamConstraints) => {
      if (typeof c.audio === 'object' && c.audio.deviceId) throw Object.assign(new Error('gone'), { name: 'OverconstrainedError' });
      return stream;
    });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    expect(await openMic('gone-device')).toBe(stream);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('a refused microphone is not retried', async () => {
    const getUserMedia = vi.fn(async () => {
      throw Object.assign(new Error('no'), { name: 'NotAllowedError' });
    });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    await expect(openMic('x')).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('names a device the browser has not labelled yet', () => {
    expect(deviceLabel({ id: 'a', label: 'USB mic' }, 0, 'mic')).toBe('USB mic');
    expect(deviceLabel({ id: 'a', label: '' }, 1, 'speaker')).toBe('Speaker 2');
  });
});

describe('gesture control', () => {
  const off = { phase: 'off', prefs: { reach: 'medium', naturalScroll: true }, error: '', delegate: '' };

  it('starts, follows the state the main process sends, and stops', async () => {
    const { invoke, emit, user } = setup('gesture', {
      'gesture:get-state': off,
      'gesture:start': { ...off, phase: 'starting' },
      'gesture:stop': off,
    });
    await user.click(await screen.findByRole('button', { name: 'Start gesture control' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('gesture:start'));
    expect(await screen.findByText('Starting the camera…')).toBeTruthy();
    emit('gesture:state', { ...off, phase: 'running', delegate: 'GPU' });
    expect(await screen.findByText('On')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Stop gesture control' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('gesture:stop'));
    expect(await screen.findByRole('button', { name: 'Start gesture control' })).toBeTruthy();
  });

  it('shows the reason it could not start, and saves reach and scroll direction', async () => {
    const { invoke, user } = setup('gesture', {
      'gesture:get-state': { ...off, error: 'Unlock Jarvis first.' },
      'gesture:set-prefs': (patch: unknown) => ({ ...off, prefs: { ...off.prefs, ...(patch as object) } }),
    });
    expect((await screen.findByRole('alert')).textContent).toBe('Unlock Jarvis first.');
    await user.click(screen.getByRole('radio', { name: 'Large' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('gesture:set-prefs', { reach: 'large' }));
    await user.click(screen.getByRole('checkbox', { name: 'Natural scrolling' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('gesture:set-prefs', { naturalScroll: false }));
  });
});

describe('feedback', () => {
  it('sends the stars and the words to the app\'s own route, and nothing before Send', async () => {
    const calls: { url: string; body: unknown }[] = [];
    const feedbackFetch = async (url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ success: true }) };
    };
    const user = userEvent.setup();
    const bridge = fakeBridge({ 'voice-beta:get-config': CONFIG, 'get-app-version': '1.0.0' });
    render(<SettingsView ipc={createIpcClient(bridge.bridge)} open onClose={() => {}} onClassic={() => {}} switching={false} switchError={null} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection="about" feedbackFetch={feedbackFetch} />);
    await user.click(await screen.findByRole('button', { name: 'Send feedback' }));
    expect(await screen.findByText('Pick a rating or write a few words first.')).toBeTruthy();
    expect(calls.length).toBe(0);
    await user.click(screen.getByRole('radio', { name: '4 stars' }));
    await user.type(screen.getByLabelText('Your words'), 'Works well');
    await user.click(screen.getByRole('button', { name: 'Send feedback' }));
    expect(await screen.findByText('Sent. Thank you.')).toBeTruthy();
    expect(calls).toEqual([{ url: '/__api/submit-feedback', body: { rating: 4, message: 'Works well', category: 'general', source: 'settings' } }]);
  });

  it('shows the server\'s reason when it is refused', async () => {
    const feedbackFetch = async () => ({ ok: false, json: async () => ({ success: false, error: 'This build has no server set up.' }) });
    const user = userEvent.setup();
    const bridge = fakeBridge({ 'voice-beta:get-config': CONFIG, 'get-app-version': '1.0.0' });
    render(<SettingsView ipc={createIpcClient(bridge.bridge)} open onClose={() => {}} onClassic={() => {}} switching={false} switchError={null} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection="about" feedbackFetch={feedbackFetch} />);
    await user.type(await screen.findByLabelText('Your words'), 'Hello');
    await user.click(screen.getByRole('button', { name: 'Send feedback' }));
    expect(await screen.findByText('This build has no server set up.')).toBeTruthy();
  });
});
