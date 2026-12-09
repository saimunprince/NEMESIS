import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createIpcClient } from '../../services/ipc';
import { redact } from '../../services/logs';
import { fakeBridge } from '../../test/fakes';
import { tx } from './logic';
import { keyFromReply, REVEAL_MS, SAVED_KEY_CHANNELS, SavedKey, useSavedKey } from './savedKey';

const SECRET = 'sk-or-v1-THIS-IS-A-FULL-SAVED-KEY-77aa';
// A channel name for these tests only: the app has no such channel yet.
const CHANNEL = 'test:read-saved-key';

function Row({ ipc }: { ipc: ReturnType<typeof createIpcClient> }) {
  const reveal = useSavedKey(ipc, 'openrouter', CHANNEL);
  return <SavedKey reveal={reveal} label="OpenRouter" available />;
}

function setup(answers: Record<string, unknown> = {}) {
  const fake = fakeBridge({ 'facelock:status': { enabled: false, locked: false }, [CHANNEL]: { ok: true, key: SECRET }, ...answers });
  const view = render(<Row ipc={createIpcClient(fake.bridge)} />);
  const reads = () => fake.invoke.mock.calls.filter(([channel]) => channel === CHANNEL);
  const showButton = () => screen.getByRole('button', { name: tx('keys.saved.showFor', { name: 'OpenRouter' }) });
  const click = async (button: HTMLElement) => {
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  const onScreen = () => document.body.innerHTML.includes(SECRET);
  return { ...fake, view, reads, showButton, click, onScreen };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('show saved key', () => {
  it('asks for the key only on the click, with the row it is for', async () => {
    const s = setup();
    expect(s.invoke).not.toHaveBeenCalled();
    expect(s.onScreen()).toBe(false);
    await s.click(s.showButton());
    expect(s.reads()).toEqual([[CHANNEL, { slot: 'openrouter' }]]);
    expect(document.querySelector('[data-saved-key]')?.textContent).toBe(SECRET);
  });

  it('Hide takes it off the screen; showing again asks again (nothing is kept)', async () => {
    const s = setup();
    await s.click(s.showButton());
    await s.click(screen.getByRole('button', { name: tx('keys.saved.hideFor', { name: 'OpenRouter' }) }));
    expect(s.onScreen()).toBe(false);
    await s.click(s.showButton());
    expect(s.reads().length).toBe(2);
  });

  it('hides by itself after 30 seconds', async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.click(s.showButton());
    expect(s.onScreen()).toBe(true);
    act(() => void vi.advanceTimersByTime(REVEAL_MS - 1));
    expect(s.onScreen()).toBe(true);
    act(() => void vi.advanceTimersByTime(1));
    expect(s.onScreen()).toBe(false);
  });

  it('hides when the window loses focus, when it is hidden, and when Jarvis locks', async () => {
    const s = setup();
    await s.click(s.showButton());
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(s.onScreen()).toBe(false);

    await s.click(s.showButton());
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    state.mockRestore();
    expect(s.onScreen()).toBe(false);

    await s.click(s.showButton());
    expect(s.onScreen()).toBe(true);
    act(() => s.emit('facelock:event', { type: 'locked', status: { locked: true } }));
    expect(s.onScreen()).toBe(false);
  });

  it('is gone when the row goes away, and its timer with it', async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.click(s.showButton());
    s.view.unmount();
    expect(s.onScreen()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does nothing while Jarvis is locked: the key is not even asked for', async () => {
    const s = setup({ 'facelock:status': { enabled: true, locked: true } });
    await s.click(s.showButton());
    expect(s.reads().length).toBe(0);
    expect(s.onScreen()).toBe(false);
    expect(screen.getByText(tx('keys.saved.locked'))).toBeTruthy();
  });

  it('an answer that arrives after the window lost focus is dropped', async () => {
    let answer: (value: unknown) => void = () => {};
    const s = setup({ [CHANNEL]: () => new Promise((resolve) => (answer = resolve)) });
    await s.click(s.showButton());
    act(() => void window.dispatchEvent(new Event('blur')));
    await act(async () => {
      answer({ ok: true, key: SECRET });
      await Promise.resolve();
    });
    expect(s.onScreen()).toBe(false);
  });

  it('a refusal, an empty answer or a stand-in key shows no key', async () => {
    for (const reply of [{ ok: false, code: 'no_access' }, null, { ok: true, key: '' }, { ok: true, key: 'AIzaJarvisKeyProxyPrimarySlot0000000000' }, SECRET]) {
      const s = setup({ [CHANNEL]: reply });
      await s.click(s.showButton());
      expect(document.querySelector('[data-saved-key]')).toBeNull();
      expect(screen.getByText(tx('keys.saved.failed'))).toBeTruthy();
      cleanup();
    }
    expect(keyFromReply({ ok: true, key: 'sk-or-v1-0000000000000000000000000000000000000000jarvis00keyproxy00' })).toBe('');
    expect(keyFromReply({ ok: true, key: ` ${SECRET} ` })).toBe(SECRET);
  });

  it('a row without a read channel draws nothing; no row has one today', () => {
    const fake = fakeBridge();
    function Off() {
      const reveal = useSavedKey(createIpcClient(fake.bridge), 'gemini', undefined);
      return <SavedKey reveal={reveal} label="Gemini" available={false} />;
    }
    render(<Off />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(Object.keys(SAVED_KEY_CHANNELS)).toEqual([]);
  });

  it('the log masks a key of every provider shape', () => {
    for (const key of [SECRET, 'AIzaSyD-THIS-IS-A-FULL-SECRET-KEY-9f3k', 'sk-ant-api03-abcdefghijklmnop', 'gsk_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOP']) {
      expect(redact(`saved ${key} here`)).not.toContain(key);
    }
  });
});
