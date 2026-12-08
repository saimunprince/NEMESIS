import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PresenceOverlay } from './PresenceOverlay';
import { snapshotOf } from './usePresenceHost';
import { readRoute } from '../windows/route';
import type { IpcClient } from '../../services/ipc';
import type { Jarvis } from '../../hooks/useJarvis';
import type { PresenceState } from './protocol';

const STATE: PresenceState = { prefs: { enabled: true, size: 'm', wallpaper: false, show: 'always', hideInCalls: true }, supported: { overlay: true, wallpaper: true }, overlay: true, wallpaper: { status: 'off', error: null } };

/** A bridge that records what the page sends and lets the test play the main process. */
function bridge() {
  const sent: [string, unknown][] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  const invoke = vi.fn(async (_channel: string, patch: { enabled?: boolean; wallpaper?: boolean }) => ({ ...STATE, prefs: { ...STATE.prefs, ...patch } }));
  window.electronAPI = { invoke: invoke as never, send: (channel, payload) => void sent.push([channel, payload]), on: () => () => {} };
  const ipc = {
    available: true,
    invoke,
    on: (channel: string, cb: (payload: unknown) => void) => {
      listeners.set(channel, cb);
      return () => listeners.delete(channel);
    },
  } as unknown as IpcClient;
  const emit = (channel: string, payload: unknown) => act(() => listeners.get(channel)?.(payload));
  return { sent, ipc, emit, invoke };
}

afterEach(() => {
  delete window.electronAPI;
});

describe('the floating window', () => {
  it('is its own page', () => {
    expect(readRoute({ search: '?mode=presence&size=m', hash: '' })).toEqual({ kind: 'presence' });
  });

  it('says it is ready, shows the state it is sent, and sends the microphone command', () => {
    const { sent, ipc, emit } = bridge();
    render(<PresenceOverlay ipc={ipc} />);
    expect(sent).toContainEqual(['presence:overlay-ready', undefined]);
    expect(screen.getByRole('status').textContent).toBe('Standby');
    emit('presence:snapshot', { core: 'thinking', voice: 'off', working: true });
    expect(screen.getByRole('status').textContent).toBe('Thinking');
    fireEvent.click(screen.getByRole('button', { name: 'Start voice' }));
    expect(sent).toContainEqual(['presence:command', { type: 'toggle' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(sent).toContainEqual(['presence:command', { type: 'stop-work' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Open Jarvis' }));
    expect(sent).toContainEqual(['presence:open-main', undefined]);
  });

  it('tells the main process when the pointer is on the notch', () => {
    const { sent, ipc } = bridge();
    render(<PresenceOverlay ipc={ipc} />);
    fireEvent.mouseMove(screen.getByRole('status'));
    expect(sent).toContainEqual(['presence:hit', true]);
    fireEvent.mouseMove(document.body);
    expect(sent).toContainEqual(['presence:hit', false]);
  });

  it('the menu changes how Jarvis listens, the wallpaper and floating itself', async () => {
    const { sent, ipc, emit, invoke } = bridge();
    render(<PresenceOverlay ipc={ipc} />);
    emit('presence:state', STATE);
    fireEvent.mouseMove(screen.getByRole('status'));
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Push-to-talk' }));
    expect(sent).toContainEqual(['presence:command', { type: 'listen', mode: 'ptt' }]);
    await act(async () => void fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /Living wallpaper/ })));
    expect(invoke).toHaveBeenCalledWith('presence:set-prefs', { wallpaper: true });
    await act(async () => void fireEvent.click(screen.getByRole('menuitem', { name: /Turn off floating/ })));
    expect(invoke).toHaveBeenCalledWith('presence:set-prefs', { enabled: false });
  });

  it('push-to-talk holds the microphone instead of toggling it', () => {
    const { sent, ipc, emit } = bridge();
    render(<PresenceOverlay ipc={ipc} />);
    emit('presence:snapshot', { core: 'listening', voice: 'on', listenMode: 'ptt', phase: 'live' });
    const mic = screen.getByRole('button', { name: 'Hold to talk' });
    fireEvent.pointerDown(mic);
    fireEvent.pointerUp(mic);
    fireEvent.click(mic);
    const types = sent.filter(([c]) => c === 'presence:command').map(([, p]) => (p as { type: string; state?: string }).type + ((p as { state?: string }).state ? `:${(p as { state?: string }).state}` : ''));
    expect(types).toEqual(['ptt:down', 'ptt:up']);
  });
});

describe('what the main window tells the floating window', () => {
  const jarvis = (state: object) => ({ state: { voice: 'off', connection: 'offline', turn: 'idle', listenMode: 'conversation', holding: false, ...state } }) as unknown as Pick<Jarvis, 'state'>;

  it('is the real state, nothing more', () => {
    expect(snapshotOf(jarvis({}), 'offline', '', 0)).toEqual({ phase: 'idle', working: false, asking: false, core: 'offline', voice: 'off', listenMode: 'conversation', holding: false, line: '' });
    expect(snapshotOf(jarvis({ voice: 'on', turn: 'waiting' }), 'thinking', 'Working', 1)).toMatchObject({ phase: 'live', working: true, asking: true, core: 'thinking', line: 'Working' });
    expect(snapshotOf(jarvis({ voice: 'starting' }), 'starting', '', 0).phase).toBe('connecting');
  });
});
