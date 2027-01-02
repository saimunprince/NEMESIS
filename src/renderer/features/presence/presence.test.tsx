import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { PresenceOverlay } from './PresenceOverlay';
import { snapshotOf, usePresenceHost } from './usePresenceHost';
import { readRoute } from '../windows/route';
import { setLanguage } from '../../i18n';
import { bangla } from '../../i18n/bangla';
import type { IpcClient } from '../../services/ipc';
import type { Jarvis } from '../../hooks/useJarvis';
import type { PresenceState } from './protocol';

type Prefs = PresenceState['prefs'];
const STATE: PresenceState = { prefs: { enabled: true, size: 'm', wallpaper: false, show: 'always', hideInCalls: true, stayOpen: false }, supported: { overlay: true, wallpaper: true }, overlay: true, wallpaper: { status: 'off', error: null } };

/** A bridge that records what the page sends and lets the test play the main process (which keeps the preferences). */
function bridge(saved: Partial<Prefs> = {}) {
  const sent: [string, unknown][] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  let prefs: Prefs = { ...STATE.prefs, ...saved };
  const state = (): PresenceState => ({ ...STATE, prefs });
  const invoke = vi.fn(async (_channel: string, patch: { enabled?: boolean; wallpaper?: boolean; stayOpen?: boolean }) => {
    prefs = { ...prefs, ...patch };
    return state();
  });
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
  return { sent, ipc, emit, invoke, state };
}

/** The floating window as the main process puts it on screen: the preferences, then "visible". */
function onScreen(saved: Partial<Prefs> = {}) {
  const b = bridge(saved);
  render(<PresenceOverlay ipc={b.ipc} />);
  b.emit('presence:state', b.state());
  b.emit('presence:visible', { visible: true });
  return b;
}

const isOpen = () => document.querySelector('.nx-pres')?.getAttribute('data-open') === 'true';
/** The slim tab is part of the notch; the page around it is not. */
const pointAtTab = () => fireEvent.mouseMove(screen.getByRole('status'));
const pointAway = () => fireEvent.mouseMove(document.body);
const hits = (sent: [string, unknown][], value: boolean) => sent.filter(([channel, payload]) => channel === 'presence:hit' && payload === value).length;

afterEach(() => {
  delete window.electronAPI;
  setLanguage('en');
});

describe('the floating window', () => {
  it('is its own page', () => {
    expect(readRoute({ search: '?mode=presence&size=m', hash: '' })).toEqual({ kind: 'presence' });
  });

  it('says it is ready, shows the state it is sent, and sends the microphone command', () => {
    const { sent, emit } = onScreen();
    expect(sent).toContainEqual(['presence:overlay-ready', undefined]);
    expect(screen.getByRole('status').textContent).toBe('Standby');
    emit('presence:snapshot', { core: 'thinking', voice: 'off', working: true });
    expect(screen.getByRole('status').textContent).toBe('Thinking');
    // Work alone does not open the card: its buttons are under the pointer.
    expect(screen.queryByRole('button', { name: 'Start voice' })).toBeNull();
    pointAtTab();
    fireEvent.click(screen.getByRole('button', { name: 'Start voice' }));
    expect(sent).toContainEqual(['presence:command', { type: 'toggle' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(sent).toContainEqual(['presence:command', { type: 'stop-work' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Open Jarvis' }));
    expect(sent).toContainEqual(['presence:open-main', undefined]);
  });

  it('tells the main process when the pointer is on the notch', () => {
    const { sent } = onScreen();
    pointAtTab();
    expect(sent).toContainEqual(['presence:hit', true]);
    pointAway();
    expect(sent).toContainEqual(['presence:hit', false]);
  });

  it('the menu changes how Jarvis listens, the wallpaper and floating itself', async () => {
    const { sent, invoke } = onScreen();
    pointAtTab();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Push-to-talk' }));
    expect(sent).toContainEqual(['presence:command', { type: 'listen', mode: 'ptt' }]);
    await act(async () => void fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /Living wallpaper/ })));
    expect(invoke).toHaveBeenCalledWith('presence:set-prefs', { wallpaper: true });
    await act(async () => void fireEvent.click(screen.getByRole('menuitem', { name: /Turn off floating/ })));
    expect(invoke).toHaveBeenCalledWith('presence:set-prefs', { enabled: false });
  });

  it('push-to-talk holds the microphone instead of toggling it', () => {
    const { sent, emit } = onScreen();
    emit('presence:snapshot', { core: 'listening', voice: 'on', listenMode: 'ptt', phase: 'live' });
    pointAtTab();
    const mic = screen.getByRole('button', { name: 'Hold to talk' });
    fireEvent.pointerDown(mic);
    fireEvent.pointerUp(mic);
    fireEvent.click(mic);
    const types = sent.filter(([c]) => c === 'presence:command').map(([, p]) => (p as { type: string; state?: string }).type + ((p as { state?: string }).state ? `:${(p as { state?: string }).state}` : ''));
    expect(types).toEqual(['ptt:down', 'ptt:up']);
  });
});

describe('the floating window during a voice conversation', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const LIVE = { phase: 'live', core: 'listening', voice: 'on' } as const;
  const OVER = { phase: 'idle', core: 'idle', voice: 'off' } as const;
  const later = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  /** On screen in the middle of a conversation, as after minimising the main window: the snapshot comes first, then "visible". */
  function talking(saved: Partial<Prefs> = {}) {
    const b = bridge(saved);
    render(<PresenceOverlay ipc={b.ipc} />);
    b.emit('presence:state', b.state());
    b.emit('presence:snapshot', LIVE);
    b.emit('presence:visible', { visible: true });
    return b;
  }

  it('is tucked while the microphone is on and the pointer is elsewhere, whatever Jarvis is doing', () => {
    const { emit } = talking();
    expect(isOpen()).toBe(false);
    const doing = [
      [{ core: 'speaking' }, 'Speaking'],
      [{ core: 'transcribing' }, 'Hearing you'],
      [{ core: 'thinking', working: true }, 'Thinking'],
      [{ core: 'tool', working: true }, 'Working'],
    ] as const;
    for (const [more, word] of doing) {
      emit('presence:snapshot', { ...LIVE, ...more });
      expect(isOpen()).toBe(false);
      // The tab keeps saying what is happening.
      expect(screen.getByRole('status').textContent).toBe(word);
    }
    later(120_000);
    expect(isOpen()).toBe(false);
    // What is tucked is out of the way for assistive technology too; the buttons are still in the page.
    expect(screen.queryByRole('button', { name: 'End voice' })).toBeNull();
    expect(screen.getByRole('button', { name: 'End voice', hidden: true })).toBeTruthy();
  });

  it('opens under the pointer and tucks back about a second after the pointer has left', () => {
    const { sent, emit } = talking();
    pointAtTab();
    expect(isOpen()).toBe(true);
    expect(screen.getByRole('button', { name: 'End voice' })).toBeTruthy();
    later(120_000);
    expect(isOpen()).toBe(true);
    pointAway();
    // Clicks pass through again at once; only the card waits.
    expect(hits(sent, false)).toBe(1);
    later(700);
    expect(isOpen()).toBe(true);
    later(600);
    expect(isOpen()).toBe(false);
    emit('presence:snapshot', { ...LIVE, core: 'speaking' });
    expect(isOpen()).toBe(false);
  });

  it('a pointer that crosses the gap to the menu keeps the card and the menu; the menu closes once the pointer has left', () => {
    talking();
    pointAtTab();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    pointAway();
    later(400);
    fireEvent.mouseMove(screen.getByRole('menu'));
    later(30_000);
    expect(isOpen()).toBe(true);
    expect(screen.getByRole('menu')).toBeTruthy();
    pointAway();
    later(1_300);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(isOpen()).toBe(false);
  });

  it('opens by itself for an approval question and stays open until it is answered', () => {
    const { emit } = talking();
    emit('presence:snapshot', { ...LIVE, core: 'approval', asking: true });
    expect(isOpen()).toBe(true);
    later(600_000);
    expect(isOpen()).toBe(true);
    emit('presence:snapshot', LIVE);
    expect(isOpen()).toBe(false);
  });

  it('shows itself for a few seconds when a voice session starts and again when its microphone opens, then tucks', () => {
    const { emit } = onScreen();
    expect(isOpen()).toBe(false);
    emit('presence:snapshot', { phase: 'connecting', core: 'starting', voice: 'starting' });
    expect(isOpen()).toBe(true);
    later(3_000);
    expect(isOpen()).toBe(true);
    // A slow start is not waited out with the card open.
    later(3_000);
    expect(isOpen()).toBe(false);
    emit('presence:snapshot', LIVE);
    expect(isOpen()).toBe(true);
    later(3_000);
    expect(isOpen()).toBe(true);
    later(3_000);
    expect(isOpen()).toBe(false);
    // The rest of the same conversation does not show it again.
    emit('presence:snapshot', { ...LIVE, core: 'speaking' });
    emit('presence:snapshot', { ...LIVE, core: 'thinking', working: true });
    expect(isOpen()).toBe(false);
  });

  it('the short show ends with the voice, and with the window leaving the screen', () => {
    const { emit } = onScreen();
    emit('presence:snapshot', LIVE);
    expect(isOpen()).toBe(true);
    emit('presence:snapshot', OVER);
    expect(isOpen()).toBe(false);
    emit('presence:snapshot', LIVE);
    expect(isOpen()).toBe(true);
    emit('presence:visible', { visible: false });
    emit('presence:visible', { visible: true });
    expect(isOpen()).toBe(false);
    later(60_000);
    expect(isOpen()).toBe(false);
  });

  it('a voice session started with the pointer on the notch has no short show: the pointer decides', () => {
    const { emit } = onScreen();
    // The microphone button in the card itself.
    pointAtTab();
    emit('presence:snapshot', { phase: 'connecting', core: 'starting', voice: 'starting' });
    expect(isOpen()).toBe(true);
    pointAway();
    later(1_300);
    expect(isOpen()).toBe(false);
    // The microphone opens after the person has moved away: the card does not come back, the tab says it.
    emit('presence:snapshot', LIVE);
    expect(isOpen()).toBe(false);
    expect(within(screen.getByRole('status')).getByRole('img', { name: 'Mic live' })).toBeTruthy();
    later(60_000);
    expect(isOpen()).toBe(false);
    // The next session, started from somewhere else, shows itself again.
    emit('presence:snapshot', OVER);
    emit('presence:snapshot', { phase: 'connecting', core: 'starting', voice: 'starting' });
    expect(isOpen()).toBe(true);
    later(6_000);
    expect(isOpen()).toBe(false);
  });

  it('the pointer coming to the card ends the short show: the card tucks a second after it leaves, and does not come back', () => {
    const { emit } = onScreen();
    emit('presence:snapshot', { phase: 'connecting', core: 'starting', voice: 'starting' });
    later(500);
    pointAtTab();
    later(100);
    pointAway();
    later(700);
    expect(isOpen()).toBe(true);
    // Well inside the four seconds the show would have lasted.
    later(600);
    expect(isOpen()).toBe(false);
    emit('presence:snapshot', LIVE);
    expect(isOpen()).toBe(false);
    later(60_000);
    expect(isOpen()).toBe(false);
  });

  it('"Stay open while talking" is a switch in the menu, off at first; on, the card stays open for the conversation as it used to', async () => {
    const { emit, invoke } = talking();
    pointAtTab();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const row = () => screen.getByRole('menuitemcheckbox', { name: /Stay open while talking/ });
    expect(row().getAttribute('aria-checked')).toBe('false');
    // The line under it says what happens without it, so it reads right with the switch on or off.
    expect(within(row()).getByText('Otherwise it opens when you point at it')).toBeTruthy();
    await act(async () => void fireEvent.click(row()));
    expect(invoke).toHaveBeenCalledWith('presence:set-prefs', { stayOpen: true });
    // The switch shows what the main process answered.
    expect(row().getAttribute('aria-checked')).toBe('true');
    pointAway();
    later(120_000);
    expect(isOpen()).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    emit('presence:snapshot', OVER);
    expect(isOpen()).toBe(false);
    emit('presence:snapshot', LIVE);
    later(120_000);
    expect(isOpen()).toBe(true);
    // Off again: it tucks as soon as the pointer has left.
    pointAtTab();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    await act(async () => void fireEvent.click(row()));
    expect(invoke).toHaveBeenLastCalledWith('presence:set-prefs', { stayOpen: false });
    pointAway();
    later(1_300);
    expect(isOpen()).toBe(false);
  });

  it('with the saved preference on: open for the voice, for speech and work, and while connecting', () => {
    const { emit } = talking({ stayOpen: true });
    expect(isOpen()).toBe(true);
    later(120_000);
    expect(isOpen()).toBe(true);
    emit('presence:snapshot', OVER);
    expect(isOpen()).toBe(false);
    for (const busy of [{ core: 'thinking', working: true }, { core: 'speaking' }, { core: 'starting', phase: 'connecting' }] as const) {
      emit('presence:snapshot', { ...OVER, ...busy });
      expect(isOpen()).toBe(true);
      emit('presence:snapshot', OVER);
      expect(isOpen()).toBe(false);
    }
  });

  it('the tab says the microphone is on, with a mark that follows the real level', () => {
    const { emit } = onScreen();
    // The same words as the main window's privacy strip.
    const mark = () => within(screen.getByRole('status')).queryByRole('img', { name: 'Mic live' });
    const level = () => mark()?.style.getPropertyValue('--mic');
    expect(mark()).toBeNull();
    emit('presence:snapshot', { phase: 'connecting', core: 'starting', voice: 'starting' });
    expect(mark()).toBeNull();
    emit('presence:snapshot', LIVE);
    later(60_000);
    // Tucked: the tab alone carries it, with the state word.
    expect(isOpen()).toBe(false);
    expect(mark()).not.toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Listening');
    emit('presence:frame', { ai: 0, mic: 0.25, rms: 0.25, airms: 0 });
    expect(level()).toBe('0.550');
    // Jarvis's own voice is not the microphone.
    emit('presence:frame', { ai: 0.8, mic: 0, rms: 0, airms: 0.8 });
    expect(level()).toBe('0.000');
    emit('presence:frame', { ai: 0, mic: 0.9, rms: 0.9, airms: 0 });
    expect(level()).toBe('1.000');
    for (const more of [{ core: 'speaking' }, { core: 'transcribing' }, { core: 'thinking', working: true }, { core: 'tool', working: true }, { core: 'listening', listenMode: 'ptt' }] as const) {
      emit('presence:snapshot', { ...LIVE, ...more });
      expect(mark()).not.toBeNull();
    }
    // No level is kept from before the window left the screen.
    emit('presence:visible', { visible: false });
    expect(level()).toBe('0.000');
    emit('presence:visible', { visible: true });
    emit('presence:snapshot', OVER);
    expect(mark()).toBeNull();
  });

  it('a window that left the screen has forgotten the pointer: back on screen it is tucked and hears the pointer again', () => {
    const { sent, emit } = talking();
    pointAtTab();
    expect(isOpen()).toBe(true);
    expect(hits(sent, true)).toBe(1);
    // "Open Jarvis": the window goes with the pointer still on it, and the pointer moves while it fades.
    emit('presence:visible', { visible: false });
    pointAtTab();
    emit('presence:visible', { visible: true });
    expect(isOpen()).toBe(false);
    later(60_000);
    expect(isOpen()).toBe(false);
    expect(hits(sent, true)).toBe(1);
    // The next time the pointer comes, the main process is told again (or the notch would not take the click).
    pointAtTab();
    expect(hits(sent, true)).toBe(2);
    expect(isOpen()).toBe(true);
  });

  it('says it in Bangla too', () => {
    setLanguage('bn');
    talking();
    const mark = within(screen.getByRole('status')).getByRole('img', { name: bangla['privacy.micOn'] });
    expect(mark.getAttribute('title')).toBe(bangla['privacy.micOnHint']);
    pointAtTab();
    fireEvent.click(screen.getByRole('button', { name: bangla['pres.menu'] }));
    expect(screen.getByRole('menuitemcheckbox', { name: new RegExp(bangla['pres.stayOpen']) })).toBeTruthy();
    expect(screen.getByText(bangla['pres.stayOpenHint'])).toBeTruthy();
  });
});

describe('what the main window tells the floating window', () => {
  const jarvis = (state: object) => ({ state: { voice: 'off', connection: 'offline', turn: 'idle', listenMode: 'conversation', holding: false, ...state } }) as unknown as Pick<Jarvis, 'state'>;

  it('is the real state, nothing more', () => {
    expect(snapshotOf(jarvis({}), 'offline', '', 0)).toEqual({ phase: 'idle', working: false, asking: false, core: 'offline', voice: 'off', listenMode: 'conversation', holding: false, line: '' });
    expect(snapshotOf(jarvis({ voice: 'on', turn: 'waiting' }), 'thinking', 'Working', 1)).toMatchObject({ phase: 'live', working: true, asking: true, core: 'thinking', line: 'Working' });
    expect(snapshotOf(jarvis({ voice: 'starting' }), 'starting', '', 0).phase).toBe('connecting');
  });

  it.each([['off', 1, 0], ['starting', 0, 1], ['on', 0, 1]] as const)('Talk pressed while the voice is %s', (voice, starts, stops) => {
    const b = bridge();
    const j = { ...jarvis({ voice, messages: [] }), startVoice: vi.fn(), stopVoice: vi.fn() };
    renderHook(() => usePresenceHost(b.ipc, j as unknown as Jarvis, 'idle', '', 0, () => {}));
    b.emit('presence:command', { type: 'toggle' });
    expect([j.startVoice.mock.calls.length, j.stopVoice.mock.calls.length]).toEqual([starts, stops]);
  });
});
