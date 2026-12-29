import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createIpcClient } from '../../services/ipc';
import { redact } from '../../services/logs';
import { fakeBridge } from '../../test/fakes';
import { tx } from './logic';
import { COPY_SAVED_CHANNEL, FOCUS_WAIT_MS, keyFromReply, REVEAL_MS, SAVED_KEY_CHANNELS, SavedKey, SHOW_SAVED_CHANNEL, useSavedKey } from './savedKey';
import { sk } from './savedKeyStrings';

const SECRET = 'sk-or-v1-THIS-IS-A-FULL-SAVED-KEY-77aa';
const CHANNEL = SHOW_SAVED_CHANNEL;

function Row({ ipc }: { ipc: ReturnType<typeof createIpcClient> }) {
  const reveal = useSavedKey(ipc, 'openrouter', CHANNEL);
  return <SavedKey reveal={reveal} label="OpenRouter" available />;
}

function setup(answers: Record<string, unknown> = {}) {
  const fake = fakeBridge({ 'facelock:status': { enabled: false, locked: false }, [CHANNEL]: { ok: true, key: SECRET }, [COPY_SAVED_CHANNEL]: { ok: true, clearsInMs: 30000 }, ...answers });
  const view = render(<Row ipc={createIpcClient(fake.bridge)} />);
  const reads = () => fake.invoke.mock.calls.filter(([channel]) => channel === CHANNEL);
  const copies = () => fake.invoke.mock.calls.filter(([channel]) => channel === COPY_SAVED_CHANNEL);
  const showButton = () => screen.getByRole('button', { name: sk('keys.saved.showAria', { name: 'OpenRouter' }) });
  const click = async (button: HTMLElement) => {
    await act(async () => {
      fireEvent.click(button);
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
  };
  /** Show, then confirm. */
  const reveal = async () => {
    await click(showButton());
    await click(screen.getByRole('button', { name: sk('keys.saved.confirmYes') }));
  };
  const onScreen = () => document.body.innerHTML.includes(SECRET);
  return { ...fake, view, reads, copies, showButton, click, reveal, onScreen };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('show saved key', () => {
  it('every key row has the show channel', () => {
    expect(SAVED_KEY_CHANNELS).toEqual({ gemini: CHANNEL, geminiBackup: CHANNEL, anthropic: CHANNEL, groq: CHANNEL, openrouter: CHANNEL });
    expect(REVEAL_MS).toBe(20_000);
  });

  it('Show only opens a confirm; the key is asked for after the confirm, with the row and confirmed: true', async () => {
    const s = setup();
    expect(s.invoke).not.toHaveBeenCalled();
    await s.click(s.showButton());
    expect(s.reads()).toEqual([]);
    expect(screen.getByText(sk('keys.saved.confirm', { name: 'OpenRouter' }))).toBeTruthy();
    await s.click(screen.getByRole('button', { name: sk('keys.saved.confirmYes') }));
    expect(s.reads()).toEqual([[CHANNEL, { slot: 'openrouter', confirmed: true }]]);
    expect(document.querySelector('[data-saved-key]')?.textContent).toBe(SECRET);
    expect(document.querySelector('[data-saved-confirm]')).toBeNull();
  });

  it('Cancel closes the confirm and asks for nothing', async () => {
    const s = setup();
    await s.click(s.showButton());
    await s.click(screen.getByRole('button', { name: sk('keys.saved.cancel') }));
    expect(document.querySelector('[data-saved-confirm]')).toBeNull();
    expect(s.reads()).toEqual([]);
    expect(s.onScreen()).toBe(false);
  });

  it('Hide takes it off the screen; showing again asks again (nothing is kept)', async () => {
    const s = setup();
    await s.reveal();
    await s.click(screen.getByRole('button', { name: tx('keys.saved.hideFor', { name: 'OpenRouter' }) }));
    expect(s.onScreen()).toBe(false);
    await s.reveal();
    expect(s.reads().length).toBe(2);
  });

  it('hides by itself after 20 seconds', async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.reveal();
    expect(s.onScreen()).toBe(true);
    act(() => void vi.advanceTimersByTime(REVEAL_MS - 1));
    expect(s.onScreen()).toBe(true);
    act(() => void vi.advanceTimersByTime(1));
    expect(s.onScreen()).toBe(false);
  });

  it('hides when the window loses focus, when it is hidden, and when Jarvis locks', async () => {
    const s = setup();
    await s.reveal();
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(s.onScreen()).toBe(false);

    await s.reveal();
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    state.mockRestore();
    expect(s.onScreen()).toBe(false);

    await s.reveal();
    expect(s.onScreen()).toBe(true);
    act(() => s.emit('facelock:event', { type: 'locked', status: { locked: true } }));
    expect(s.onScreen()).toBe(false);
  });

  it('a blur while the confirm is open closes it', async () => {
    const s = setup();
    await s.click(s.showButton());
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(document.querySelector('[data-saved-confirm]')).toBeNull();
  });

  it('is gone when the row goes away, and its timer with it', async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.reveal();
    s.view.unmount();
    expect(s.onScreen()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does nothing while Jarvis is locked: the key is not even asked for', async () => {
    const s = setup({ 'facelock:status': { enabled: true, locked: true } });
    await s.reveal();
    expect(s.reads().length).toBe(0);
    expect(s.onScreen()).toBe(false);
    expect(screen.getByText(tx('keys.saved.locked'))).toBeTruthy();
  });

  it('main refusing as locked (signed out or held) says locked', async () => {
    const s = setup({ [CHANNEL]: { ok: false, code: 'locked' } });
    await s.reveal();
    expect(s.onScreen()).toBe(false);
    expect(screen.getByText(tx('keys.saved.locked'))).toBeTruthy();
  });

  it('no key saved says so', async () => {
    const s = setup({ [CHANNEL]: { ok: false, code: 'not_set' } });
    await s.reveal();
    expect(screen.getByText(sk('keys.saved.notSet'))).toBeTruthy();
  });

  it('an answer that arrives while the window is still out of focus is dropped', async () => {
    vi.useFakeTimers();
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    let answer: (value: unknown) => void = () => {};
    const s = setup({ [CHANNEL]: () => new Promise((resolve) => (answer = resolve)) });
    await s.reveal();
    act(() => void window.dispatchEvent(new Event('blur')));
    await act(async () => {
      answer({ ok: true, key: SECRET });
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
    expect(s.onScreen()).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(FOCUS_WAIT_MS);
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
    expect(s.onScreen()).toBe(false);
    expect(s.showButton().hasAttribute('disabled')).toBe(false);
    focus.mockRestore();
  });

  it("SEC-09: main's own dialog takes the focus while it asks; the key is shown once the window has it back", async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    let answer: (value: unknown) => void = () => {};
    const s = setup({ [CHANNEL]: () => new Promise((resolve) => (answer = resolve)) });
    await s.reveal();
    act(() => void window.dispatchEvent(new Event('blur'))); // the native dialog opened
    await act(async () => {
      answer({ ok: true, key: SECRET }); // Yes was pressed there
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
    expect(s.onScreen()).toBe(false); // not before the window is in front again
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
    expect(s.onScreen()).toBe(true);
    focus.mockRestore();
    // A later blur hides it as before.
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(s.onScreen()).toBe(false);
  });

  it("SEC-09: a No in main's own dialog shows no key and no error, for Show and for Copy", async () => {
    const s = setup({ [CHANNEL]: { ok: false, code: 'not_confirmed' } });
    await s.reveal();
    expect(document.querySelector('[data-saved-key]')).toBeNull();
    expect(screen.queryByText(tx('keys.saved.failed'))).toBeNull();
    expect(s.showButton().hasAttribute('disabled')).toBe(false);
    cleanup();
    const c = setup({ [COPY_SAVED_CHANNEL]: { ok: false, code: 'not_confirmed' } });
    await c.reveal();
    await c.click(screen.getByRole('button', { name: sk('keys.saved.copyFor', { name: 'OpenRouter' }) }));
    expect(screen.queryByText(sk('keys.saved.copyFailed'))).toBeNull();
    expect(screen.queryByText(sk('keys.saved.copied'))).toBeNull();
  });

  it('a refusal, an empty answer or a stand-in key shows no key', async () => {
    for (const reply of [{ ok: false, code: 'no_access' }, null, { ok: true, key: '' }, { ok: true, key: 'AIzaJarvisKeyProxyPrimarySlot0000000000' }, SECRET]) {
      const s = setup({ [CHANNEL]: reply });
      await s.reveal();
      expect(document.querySelector('[data-saved-key]')).toBeNull();
      expect(screen.getByText(tx('keys.saved.failed'))).toBeTruthy();
      cleanup();
    }
    expect(keyFromReply({ ok: true, key: 'sk-or-v1-0000000000000000000000000000000000000000jarvis00keyproxy00' })).toBe('');
    expect(keyFromReply({ ok: true, key: ` ${SECRET} ` })).toBe(SECRET);
  });

  it('Copy asks main to copy (the key is not sent back) and says the clipboard is emptied in 30 s', async () => {
    const s = setup();
    expect(screen.queryByRole('button', { name: sk('keys.saved.copyFor', { name: 'OpenRouter' }) })).toBeNull();
    await s.reveal();
    await s.click(screen.getByRole('button', { name: sk('keys.saved.copyFor', { name: 'OpenRouter' }) }));
    expect(s.copies()).toEqual([[COPY_SAVED_CHANNEL, { slot: 'openrouter', confirmed: true }]]);
    expect(JSON.stringify(s.copies())).not.toContain(SECRET);
    expect(screen.getByText(sk('keys.saved.copied'))).toBeTruthy();
  });

  it('Copy refused or locked says so; locked also hides the key', async () => {
    const s = setup({ [COPY_SAVED_CHANNEL]: { ok: false, code: 'failed' } });
    await s.reveal();
    await s.click(screen.getByRole('button', { name: sk('keys.saved.copyFor', { name: 'OpenRouter' }) }));
    expect(screen.getByText(sk('keys.saved.copyFailed'))).toBeTruthy();
    cleanup();
    const l = setup({ [COPY_SAVED_CHANNEL]: { ok: false, code: 'locked' } });
    await l.reveal();
    await l.click(screen.getByRole('button', { name: sk('keys.saved.copyFor', { name: 'OpenRouter' }) }));
    expect(l.onScreen()).toBe(false);
    expect(screen.getByText(tx('keys.saved.locked'))).toBeTruthy();
  });

  it('a row without a saved key draws nothing', () => {
    const fake = fakeBridge();
    function Off() {
      const reveal = useSavedKey(createIpcClient(fake.bridge), 'gemini', CHANNEL);
      return <SavedKey reveal={reveal} label="Gemini" available={false} />;
    }
    render(<Off />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('the log masks a key of every provider shape', () => {
    for (const key of [SECRET, 'AIzaSyD-THIS-IS-A-FULL-SECRET-KEY-9f3k', 'sk-ant-api03-abcdefghijklmnop', 'gsk_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOP']) {
      expect(redact(`saved ${key} here`)).not.toContain(key);
    }
  });
});
