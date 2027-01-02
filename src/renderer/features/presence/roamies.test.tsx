import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { PresenceOverlay } from './PresenceOverlay';
import { DesktopMenu } from './DesktopMenu';
import { lastReplyOf, snapshotOf } from './usePresenceHost';
import { initialReplies, MAX_REPLIES, REPLY_SHOW_MS, repliesReducer, type ReplyAction, type ReplyState } from './replies';
import { english as en, setLanguage } from '../../i18n';
import { bangla } from '../../i18n/bangla';
import type { IpcClient } from '../../services/ipc';
import type { Jarvis } from '../../hooks/useJarvis';
import type { PresenceState } from './protocol';

// Roamies ideas R7 (where the floating window stands) and R12 (replies under the orb, pinned or
// kept), on the floating window's page and in the top bar's desktop menu; R1's switch there.

type Prefs = PresenceState['prefs'];
const BASE: PresenceState = {
  prefs: { enabled: true, size: 'm', wallpaper: false, show: 'always', hideInCalls: true, stayOpen: false, placement: 'top', hideFromCapture: false, showReplies: false, keepReplies: false },
  supported: { overlay: true, wallpaper: true, placements: ['top', 'corner', 'mouse'], captureExclusion: true },
  overlay: true,
  wallpaper: { status: 'off', error: null },
  place: { mode: 'top', anchor: 'top', align: 'center' },
};

function bridge(over: Partial<PresenceState> = {}, prefs: Partial<Prefs> = {}) {
  const sent: [string, unknown][] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  let state: PresenceState = { ...BASE, ...over, prefs: { ...(over.prefs ?? BASE.prefs), ...prefs } };
  const invoke = vi.fn(async (_channel: string, patch?: Partial<Prefs>) => {
    state = { ...state, prefs: { ...state.prefs, ...(patch ?? {}) } };
    return state;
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
  return { sent, ipc, emit, invoke, state: () => state };
}

function floating(over: Partial<PresenceState> = {}, prefs: Partial<Prefs> = {}) {
  const b = bridge(over, prefs);
  render(<PresenceOverlay ipc={b.ipc} />);
  b.emit('presence:state', b.state());
  b.emit('presence:visible', { visible: true });
  return b;
}

const root = () => document.querySelector('.nx-pres') as HTMLElement;
const replies = () => Array.from(document.querySelectorAll('.nx-pres-reply'));
const SNAP = { core: 'idle', voice: 'off' };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete window.electronAPI;
  setLanguage('en');
});

describe('R7: where the floating window stands', () => {
  it('the notch (default) adds nothing to the page, as before', () => {
    floating();
    expect(root().getAttribute('data-place')).toBeNull();
    expect(root().getAttribute('data-anchor')).toBeNull();
    expect(root().getAttribute('data-align')).toBeNull();
  });

  it('lays the card out where the main process says it sits', () => {
    const { emit, state } = floating();
    emit('presence:state', { ...state(), place: { mode: 'corner', anchor: 'bottom', align: 'end' } });
    expect(root().getAttribute('data-place')).toBe('corner');
    expect(root().getAttribute('data-anchor')).toBe('bottom');
    expect(root().getAttribute('data-align')).toBe('end');
    emit('presence:state', { ...state(), place: { mode: 'mouse', anchor: 'top', align: 'start' } });
    expect(root().getAttribute('data-place')).toBe('mouse');
    expect(root().getAttribute('data-anchor')).toBeNull();
    expect(root().getAttribute('data-align')).toBe('start');
  });

  it('the menu switches the place without a restart, offering only the places this system has', async () => {
    const { invoke } = floating({ supported: { ...BASE.supported, placements: ['top', 'corner'] } });
    fireEvent.mouseMove(screen.getByRole('status'));
    fireEvent.click(screen.getByRole('button', { name: en['pres.menu'] }));
    const group = screen.getByRole('group', { name: en['pres.place'] });
    expect(within(group).queryByRole('button', { name: en['pres.placeMouse'] })).toBeNull();
    expect(within(group).getByRole('button', { name: en['pres.placeTop'] }).getAttribute('aria-pressed')).toBe('true');
    await act(async () => fireEvent.click(within(group).getByRole('button', { name: en['pres.placeCorner'] })));
    expect(invoke).toHaveBeenCalledWith('presence:set-prefs', { placement: 'corner' });
    expect(within(group).getByRole('button', { name: en['pres.placeCorner'] }).getAttribute('aria-pressed')).toBe('true');
  });

  it('an older main process without places: no place choice in the menu', () => {
    floating({ supported: { overlay: true, wallpaper: true } });
    fireEvent.mouseMove(screen.getByRole('status'));
    fireEvent.click(screen.getByRole('button', { name: en['pres.menu'] }));
    expect(screen.queryByRole('group', { name: en['pres.place'] })).toBeNull();
  });
});

describe('R12: replies under the orb', () => {
  it('shows only replies that arrive while it is on screen, never the one already there', () => {
    const { emit } = floating({}, { showReplies: true });
    emit('presence:snapshot', { ...SNAP, reply: { id: 'old', text: 'From before' } });
    expect(replies()).toHaveLength(0);
    emit('presence:snapshot', { ...SNAP, reply: { id: 'a1', text: 'It is 4 pm.' } });
    expect(replies()).toHaveLength(1);
    expect(screen.getByText('It is 4 pm.')).toBeTruthy();
    emit('presence:snapshot', { ...SNAP, core: 'listening', reply: { id: 'a1', text: 'It is 4 pm.' } });
    expect(replies()).toHaveLength(1);
  });

  it('a reply goes after its time; a pinned one stays until it is closed', () => {
    vi.useFakeTimers();
    const { emit } = floating({}, { showReplies: true });
    emit('presence:snapshot', SNAP);
    emit('presence:snapshot', { ...SNAP, reply: { id: 'a1', text: 'First' } });
    emit('presence:snapshot', { ...SNAP, reply: { id: 'a2', text: 'Second' } });
    expect(replies()).toHaveLength(2);
    fireEvent.click(within(replies()[1] as HTMLElement).getByRole('button', { name: en['pres.replyPin'] }));
    expect(within(replies()[1] as HTMLElement).getByRole('button', { name: en['pres.replyUnpin'] }).getAttribute('aria-pressed')).toBe('true');
    act(() => vi.advanceTimersByTime(REPLY_SHOW_MS + 1500));
    expect(replies()).toHaveLength(1);
    expect(screen.getByText('Second')).toBeTruthy();
    act(() => vi.advanceTimersByTime(REPLY_SHOW_MS * 10));
    expect(replies()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: en['pres.replyClose'] }));
    expect(replies()).toHaveLength(0);
  });

  it('"Keep replies up": every reply stays, with only a close button', () => {
    vi.useFakeTimers();
    const { emit } = floating({}, { showReplies: true, keepReplies: true });
    emit('presence:snapshot', SNAP);
    emit('presence:snapshot', { ...SNAP, reply: { id: 'a1', text: 'Kept' } });
    act(() => vi.advanceTimersByTime(REPLY_SHOW_MS * 4));
    expect(replies()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: en['pres.replyPin'] })).toBeNull();
    // Away and back: still there.
    emit('presence:visible', { visible: false });
    emit('presence:visible', { visible: true });
    expect(replies()).toHaveLength(1);
  });

  it('pointing at a reply makes it clickable without opening the card over it', () => {
    const { emit, sent } = floating({}, { showReplies: true });
    emit('presence:snapshot', SNAP);
    emit('presence:snapshot', { ...SNAP, reply: { id: 'a1', text: 'Hello' } });
    fireEvent.mouseMove(screen.getByText('Hello'));
    expect(sent).toContainEqual(['presence:hit', true]);
    expect(root().getAttribute('data-open')).toBeNull();
  });

  it('the reply text is shown as text, never as markup', () => {
    const { emit } = floating({}, { showReplies: true });
    emit('presence:snapshot', SNAP);
    emit('presence:snapshot', { ...SNAP, reply: { id: 'a1', text: '<img src=x onerror=alert(1)><b>bold</b>' } });
    expect(document.querySelector('.nx-pres-reply img')).toBeNull();
    expect(screen.getByText('<img src=x onerror=alert(1)><b>bold</b>')).toBeTruthy();
  });

  it('in Bangla', () => {
    setLanguage('bn');
    const { emit } = floating({}, { showReplies: true });
    emit('presence:snapshot', SNAP);
    emit('presence:snapshot', { ...SNAP, reply: { id: 'a1', text: 'ok' } });
    expect(screen.getByRole('button', { name: bangla['pres.replyPin'] })).toBeTruthy();
    expect(screen.getByRole('button', { name: bangla['pres.replyClose'] })).toBeTruthy();
  });
});

describe('R12: the reply rules', () => {
  const run = (actions: ReplyAction[], from: ReplyState = initialReplies) => actions.reduce(repliesReducer, from);
  const primed = run([{ type: 'snapshot', shown: true, at: 0 }]);

  it('at most MAX_REPLIES; a new one closes the oldest unpinned, or the oldest when all are pinned', () => {
    let s = primed;
    for (let i = 1; i <= MAX_REPLIES; i += 1) s = run([{ type: 'snapshot', reply: { id: `a${i}`, text: `${i}` }, shown: true, at: i }], s);
    s = run([{ type: 'pin', id: 'a1', pinned: true }, { type: 'snapshot', reply: { id: 'a4', text: '4' }, shown: true, at: 4 }], s);
    expect(s.list.map((r) => r.id)).toEqual(['a1', 'a3', 'a4']);
    s = run([{ type: 'pin', id: 'a3', pinned: true }, { type: 'pin', id: 'a4', pinned: true }, { type: 'snapshot', reply: { id: 'a5', text: '5' }, shown: true, at: 5 }], s);
    expect(s.list.map((r) => r.id)).toEqual(['a3', 'a4', 'a5']);
  });

  it('a reply that comes while the floating window is away is not shown later', () => {
    const s = run([{ type: 'snapshot', reply: { id: 'a1', text: 'x' }, shown: false, at: 1 }, { type: 'snapshot', reply: { id: 'a1', text: 'x' }, shown: true, at: 2 }], primed);
    expect(s.list).toEqual([]);
  });

  it('going away drops what is not kept; time runs out only for unpinned replies', () => {
    let s = run([{ type: 'snapshot', reply: { id: 'a1', text: 'x' }, shown: true, at: 0 }, { type: 'snapshot', reply: { id: 'a2', text: 'y' }, shown: true, at: 0 }, { type: 'pin', id: 'a2', pinned: true }], primed);
    expect(run([{ type: 'expire', now: REPLY_SHOW_MS - 1, keep: false }], s).list).toHaveLength(2);
    expect(run([{ type: 'expire', now: REPLY_SHOW_MS, keep: false }], s).list.map((r) => r.id)).toEqual(['a2']);
    expect(run([{ type: 'expire', now: REPLY_SHOW_MS * 9, keep: true }], s).list).toHaveLength(2);
    s = run([{ type: 'hidden', keep: false }], s);
    expect(s.list.map((r) => r.id)).toEqual(['a2']);
  });
});

describe('R12: the host sends the last finished reply', () => {
  const msg = (over: object) => ({ id: 'm', role: 'assistant', text: 'Done.', at: 1, ...over });
  it('only a finished answer from the assistant that is the newest message', () => {
    expect(lastReplyOf([msg({})] as never)).toEqual({ id: 'm', text: 'Done.' });
    expect(lastReplyOf([msg({ live: true })] as never)).toBeUndefined();
    expect(lastReplyOf([msg({}), msg({ id: 'u', role: 'user', text: 'next' })] as never)).toBeUndefined();
    expect(lastReplyOf([msg({ text: '   ' })] as never)).toBeUndefined();
    expect(lastReplyOf([])).toBeUndefined();
    expect(lastReplyOf(undefined)).toBeUndefined();
    expect(lastReplyOf([msg({ text: 'y'.repeat(3000) })] as never)?.text).toHaveLength(1200);
  });

  it('the snapshot carries it, and has no reply key when there is none', () => {
    const jarvis = { state: { voice: 'off', connection: 'online', turn: 'idle', listenMode: 'conversation', holding: false, messages: [msg({})] } } as unknown as Pick<Jarvis, 'state'>;
    expect(snapshotOf(jarvis, 'idle', '', 0).reply).toEqual({ id: 'm', text: 'Done.' });
    const none = { state: { ...jarvis.state, messages: [] } } as unknown as Pick<Jarvis, 'state'>;
    expect('reply' in snapshotOf(none, 'idle', '', 0)).toBe(false);
  });
});

describe('the desktop menu: R7 place, R1 pictures, R12 replies', () => {
  function menu(over: Partial<PresenceState> = {}, prefs: Partial<Prefs> = {}) {
    const b = bridge(over, prefs);
    render(<DesktopMenu ipc={b.ipc} />);
    return b;
  }
  const open = async () => {
    await act(async () => fireEvent.click(screen.getByRole('button', { name: en['desk.button'] })));
  };

  it('shows the new choices off, with what they cost', async () => {
    menu();
    await open();
    const pictures = screen.getByRole('checkbox', { name: new RegExp(en['desk.hideCapture']) }) as HTMLInputElement;
    expect(pictures.checked).toBe(false);
    expect(screen.getByText(en['desk.hideCaptureHint'])).toBeTruthy();
    // Nothing on screen may pretend: the effect is not checked by hand yet, and the hint says so.
    expect(en['desk.hideCaptureHint']).toMatch(/Not yet checked by hand/);
    expect(en['desk.hideCaptureHint']).not.toMatch(/looking sign/);
    expect((screen.getByRole('checkbox', { name: new RegExp(en['desk.replies']) }) as HTMLInputElement).checked).toBe(false);
    const keep = screen.getByRole('checkbox', { name: new RegExp(en['desk.keepReplies']) }) as HTMLInputElement;
    expect(keep.checked).toBe(false);
    expect(keep.disabled).toBe(true);
    // The app's own drop-down, never a native one.
    expect(document.querySelector('select')).toBeNull();
    expect(screen.getByRole('combobox', { name: en['desk.place'] }).textContent).toContain(en['desk.placeTop']);
  });

  it('each switch asks the main process and shows its answer', async () => {
    const { invoke } = menu();
    await open();
    await act(async () => fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(en['desk.hideCapture']) })));
    expect(invoke).toHaveBeenCalledWith('presence:set-prefs', { hideFromCapture: true });
    await act(async () => fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(en['desk.replies']) })));
    expect(invoke).toHaveBeenCalledWith('presence:set-prefs', { showReplies: true });
    const keep = screen.getByRole('checkbox', { name: new RegExp(en['desk.keepReplies']) }) as HTMLInputElement;
    expect(keep.disabled).toBe(false);
    await act(async () => fireEvent.click(keep));
    expect(invoke).toHaveBeenCalledWith('presence:set-prefs', { keepReplies: true });
  });

  it('picks a place from the drop-down', async () => {
    const { invoke } = menu();
    await open();
    fireEvent.click(screen.getByRole('combobox', { name: en['desk.place'] }));
    await act(async () => fireEvent.click(screen.getByRole('option', { name: en['desk.placeMouse'] })));
    expect(invoke).toHaveBeenCalledWith('presence:set-prefs', { placement: 'mouse' });
  });

  it('where pictures cannot leave windows out, the switch is off and says so', async () => {
    menu({ supported: { ...BASE.supported, captureExclusion: false } });
    await open();
    const pictures = screen.getByRole('checkbox', { name: new RegExp(en['desk.hideCapture']) }) as HTMLInputElement;
    expect(pictures.disabled).toBe(true);
    expect(screen.getByText(en['desk.hideCaptureNo'])).toBeTruthy();
  });

  it('an older main process without these choices: none are shown', async () => {
    const old = { ...BASE, prefs: { enabled: true, size: 'm', wallpaper: false, show: 'always', hideInCalls: true, stayOpen: false }, supported: { overlay: true, wallpaper: true } };
    menu(old);
    await open();
    expect(screen.queryByText(en['desk.hideCapture'])).toBeNull();
    expect(screen.queryByText(en['desk.replies'])).toBeNull();
  });
});

describe('R2: the orb button for "ask about an area" (integration)', () => {
  const areaLabel = 'Ask about an area of the screen';
  function withArea(on: boolean) {
    const b = bridge();
    b.invoke.mockImplementation(async (channel: string) => {
      if (channel === 'ask-area:get') return { ok: true, on, open: false, shortcut: { accelerator: 'Control+Shift+A', registered: on, conflict: null } } as never;
      if (channel === 'ask-area:open') return (on ? { ok: true } : { ok: false, code: 'off' }) as never;
      return b.state();
    });
    render(<PresenceOverlay ipc={b.ipc} />);
    b.emit('presence:state', b.state());
    b.emit('presence:visible', { visible: true });
    return b;
  }

  it('is shown only while the switch is on, and opens the selection through ask-area:open', async () => {
    const { invoke } = withArea(true);
    await act(async () => fireEvent.mouseMove(screen.getByRole('status')));
    expect(invoke).toHaveBeenCalledWith('ask-area:get');
    const button = await screen.findByRole('button', { name: areaLabel });
    await act(async () => fireEvent.click(button));
    expect(invoke).toHaveBeenCalledWith('ask-area:open');
  });

  it('switch off: no button, and nothing is opened', async () => {
    const { invoke } = withArea(false);
    await act(async () => fireEvent.mouseMove(screen.getByRole('status')));
    expect(invoke).toHaveBeenCalledWith('ask-area:get');
    expect(screen.queryByRole('button', { name: areaLabel })).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('ask-area:open');
  });

  it('a closed card does not ask', () => {
    const { invoke } = withArea(true);
    expect(invoke).not.toHaveBeenCalledWith('ask-area:get');
  });
});
