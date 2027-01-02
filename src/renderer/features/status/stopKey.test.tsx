import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { StatusPage } from './StatusPage';
import { STOP_KEY_REFRESH_MS, stopKeyView } from './logic';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setLanguage } from '../../i18n';
import { bangla } from '../../i18n/bangla';
import type { EmergencyStopStatus } from '../../types/ipc';

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

/** The shape electron/services/emergency-stop.js `status()` returns. */
const stop = (shortcut: Partial<EmergencyStopStatus['shortcut']>, lastStop: EmergencyStopStatus['lastStop'] = null): EmergencyStopStatus => ({
  shortcut: { accelerator: 'Control+Alt+Escape', wanted: false, registered: false, conflict: false, message: '', holders: [], ...shortcut },
  lastStop,
});

describe('the emergency stop key on the Status page (plan I9)', () => {
  afterEach(() => setLanguage('en'));

  it('registered: says so, with who holds it', () => {
    const view = stopKeyView(stop({ wanted: true, registered: true, holders: ['engine-screen', 'teach'] }));
    expect(view).toMatchObject({ state: 'registered', tone: 'good', label: 'Registered', detail: 'Ctrl+Alt+Esc stops everything.', heldFor: 'Held for: screen control, teach by showing', last: '', failed: 0 });
  });

  it('taken: the app wants the key and the system refused it', () => {
    const view = stopKeyView(stop({ wanted: true, registered: false, conflict: true, message: 'raw main-process text', holders: ['teach'] }));
    expect(view).toMatchObject({ state: 'taken', tone: 'bad', label: 'Not registered', heldFor: 'Held for: teach by showing' });
    expect(view?.detail).toContain('another program may have these keys');
    expect(view?.detail).toContain('The Stop buttons and Esc on the screen panel still stop everything.');
    // The page's own words, not the main process's English line.
    expect(JSON.stringify(view)).not.toContain('raw main-process text');
  });

  it('idle: nothing needs the key, so it is not held and that is not an error', () => {
    const view = stopKeyView(stop({}));
    expect(view).toMatchObject({ state: 'idle', tone: 'dim', label: 'Not held', heldFor: '' });
    expect(view?.detail).toBe('Ctrl+Alt+Esc is held only while screen control is on. Nothing needs it now.');
  });

  it('the last stop: when, and how many parts did not confirm', () => {
    const now = 1_800_000_000_000;
    const view = stopKeyView(stop({ wanted: true, registered: true }, { at: now - 5 * 60_000, reason: 'shortcut', failed: ['engine', 'tasks'] }), now);
    expect(view).toMatchObject({ last: 'Last emergency stop 5 min ago', failed: 2 });
  });

  it('the last stop is not called a use of the key: any emergency stop sets it', () => {
    const now = 1_800_000_000_000;
    for (const reason of ['floating', 'voice', 'overlay', 'app', 'shortcut']) {
      const last = stopKeyView(stop({}, { at: now - 60_000, reason, failed: [] }), now)?.last ?? '';
      expect(last).toBe('Last emergency stop 1 min ago');
      expect(last).not.toMatch(/used/i);
    }
    setLanguage('bn');
    expect(stopKeyView(stop({}, { at: now - 60_000, reason: 'floating', failed: [] }), now)?.last).toContain(bangla['stopKey.last'].replace('{when}', '').trim());
  });

  it('no status, or a broken one: nothing is guessed', () => {
    expect(stopKeyView(null)).toBeNull();
    expect(stopKeyView(undefined)).toBeNull();
    expect(stopKeyView({} as EmergencyStopStatus)).toBeNull();
    // An unknown holder is left out, not printed.
    expect(stopKeyView(stop({ wanted: true, registered: true, holders: ['<b>x</b>'] }))?.heldFor).toBe('');
  });

  const page = async (emergencyStop: EmergencyStopStatus | null | undefined) => {
    const answers = { 'sidecars:status': { ok: true, sidecars: [{ name: 'voice-engine', state: 'running', restarts: 0 }], ...(emergencyStop === undefined ? {} : { emergencyStop }) } };
    render(<StatusPage ipc={createIpcClient(fakeBridge(answers).bridge)} onClose={() => {}} />);
    await settle();
    return document.querySelector('[data-stop-key]');
  };

  it('is drawn in the computer control section from sidecars:status', async () => {
    const row = await page(stop({ wanted: true, registered: true, holders: ['engine-screen'] }));
    expect(row?.getAttribute('data-stop-key')).toBe('registered');
    expect(row?.textContent).toContain('Emergency stop key');
    expect(row?.textContent).toContain('Registered');
    expect(row?.textContent).toContain('Ctrl+Alt+Esc stops everything. · Held for: screen control');
    expect(screen.getByRole('heading', { name: 'Computer control' })).toBeTruthy();
  });

  it('shows a refused key as a problem', async () => {
    const row = await page(stop({ wanted: true, registered: false, conflict: true }, { at: Date.now() - 1000, reason: 'app', failed: ['engine'] }));
    expect(row?.getAttribute('data-stop-key')).toBe('taken');
    expect(row?.querySelector('.nx-badge')?.getAttribute('data-tone')).toBe('bad');
    expect(row?.textContent).toContain('Parts that did not confirm the stop: 1');
  });

  it('says "Not available" when the main process sent no stop status', async () => {
    expect(await page(null)).toBeNull();
    expect(document.body.textContent).toContain('Not available.');
  });

  /** A page whose sidecars:status answer can change while it is open. */
  const livePage = (first: EmergencyStopStatus) => {
    let current = first;
    const fake = fakeBridge({ 'sidecars:status': () => ({ ok: true, sidecars: [], emergencyStop: current }) });
    render(<StatusPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} />);
    const reads = () => fake.invoke.mock.calls.filter(([channel]) => channel === 'sidecars:status').length;
    return { fake, reads, set: (next: EmergencyStopStatus) => (current = next), row: () => document.querySelector('[data-stop-key]') };
  };

  it('is read again on an emergency stop, so the row does not go stale', async () => {
    const live = livePage(stop({}));
    await settle();
    expect(live.row()?.getAttribute('data-stop-key')).toBe('idle');
    expect(live.row()?.textContent).toContain('Read at ');
    live.set(stop({ wanted: true, registered: false, conflict: true }, { at: Date.now(), reason: 'voice', failed: [] }));
    act(() => live.fake.emit('emergency-stop:event', { phase: 'stopped', reason: 'voice', at: Date.now() }));
    await settle();
    expect(live.row()?.getAttribute('data-stop-key')).toBe('taken');
    expect(live.row()?.textContent).toContain('Last emergency stop');
  });

  it('is read again on a short interval while the page is open, and not after it closes', async () => {
    vi.useFakeTimers();
    try {
      const live = livePage(stop({}));
      await act(() => vi.advanceTimersByTimeAsync(10));
      expect(live.row()?.getAttribute('data-stop-key')).toBe('idle');
      expect(live.reads()).toBe(1);
      // Screen control starts: the key is now held and registered. No event tells the page.
      live.set(stop({ wanted: true, registered: true, holders: ['engine-screen'] }));
      await act(() => vi.advanceTimersByTimeAsync(STOP_KEY_REFRESH_MS + 10));
      expect(live.reads()).toBe(2);
      expect(live.row()?.getAttribute('data-stop-key')).toBe('registered');
      cleanup();
      await vi.advanceTimersByTimeAsync(STOP_KEY_REFRESH_MS * 3);
      expect(live.reads()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is in Bangla in a Bangla interface', async () => {
    setLanguage('bn');
    const row = await page(stop({ wanted: true, registered: true }));
    expect(row?.textContent).toContain(bangla['stopKey.name']);
    expect(row?.textContent).toContain(bangla['stopKey.ready']);
  });
});
