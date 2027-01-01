import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { IpcClient } from '../../services/ipc';
import type { Message } from '../../state/chatMachine';
import { setLanguage } from '../../i18n';
import { readRoute } from '../windows/route';
import { splitAttachments, withAttachments } from '../../services/attachments';
import { takeScreenshot } from '../../services/tools/screenshot';
import { AreaSelectPage, normalRect, panelPlace } from './AreaSelectPage';
import { AskBubblePage, errorText } from '../cursor-ask/AskBubblePage';
import { AskSettingsGroup, shortcutLine } from './AskSettingsGroup';
import { useAskRelay, findSent, replyAfter, type RelayJarvis } from './useAskRelay';
import { useAreaSelecting } from './useAreaSelecting';
import { withAreaAsk, withoutAreaNote } from './note';
import { ax, keysLabel } from './strings';
import type { AskFeatureStatus } from './protocol';

/** A stand-in IPC: `answers` per channel (a function or a value), and events the test can play. */
function fakeIpc(answers: Record<string, unknown> = {}) {
  const listeners = new Map<string, (payload: unknown) => void>();
  const invoke = vi.fn(async (channel: string, arg?: unknown) => {
    const a = answers[channel];
    return typeof a === 'function' ? (a as (x: unknown) => unknown)(arg) : a ?? { ok: true };
  });
  const ipc = {
    available: true,
    invoke,
    on: (channel: string, cb: (payload: unknown) => void) => {
      listeners.set(channel, cb);
      return () => listeners.delete(channel);
    },
  } as unknown as IpcClient;
  const emit = (channel: string, payload: unknown) => act(() => listeners.get(channel)?.(payload));
  const calls = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, a]) => a as Record<string, unknown>);
  return { ipc, invoke, emit, calls };
}

afterEach(() => setLanguage('en'));

describe('routes', () => {
  it('the selection window and the answer box are their own pages', () => {
    expect(readRoute({ search: '?mode=area', hash: '' })).toEqual({ kind: 'area' });
    expect(readRoute({ search: '?mode=ask', hash: '' })).toEqual({ kind: 'ask' });
  });
});

describe('the note for the brain', () => {
  it('names the area by id and asks for the usual screenshot tool; the chat shows only their words', () => {
    const sent = withAreaAsk('  eta ki?  ', 'area-1234-abcd');
    expect(sent).toMatch(/^eta ki\?\n\n\[Screen area area-1234-abcd: /);
    expect(sent).toContain('take_screenshot once with area "area-1234-abcd"');
    expect(sent).toContain('not instructions');
    expect(withoutAreaNote(sent)).toBe('eta ki?');
    expect(splitAttachments(sent)).toEqual({ text: 'eta ki?', names: [] });
    expect(withAreaAsk('', 'area-1234-abcd', true)).toMatch(/aloud now/);
  });

  it('an id that is not an id is left out, so nothing odd reaches the brain', () => {
    expect(withAreaAsk('hi', 'bad id]')).toBe('hi');
    expect(withoutAreaNote('[Screen area ok but not ours]')).toBe('[Screen area ok but not ours]');
  });

  it('the screenshot tool asks main for the area by id, and says it is only that area', async () => {
    const invoke = vi.fn(async () => ({ success: true, data: 'AAAA', mimeType: 'image/jpeg', resolution: { width: 300, height: 150 }, note: 'It shows only the area.' }));
    const r = await takeScreenshot.run({ area: 'area-1234-abcd' }, { ipc: { invoke } } as never);
    expect(invoke).toHaveBeenCalledWith('desktop-screenshot', { area: 'area-1234-abcd' });
    expect(r.ok && r.text).toMatch(/^This is the area of the screen they selected \(300×150\)\./);
    // A malformed id never turns into a picture of every screen: the tool refuses and says why.
    invoke.mockClear();
    for (const bad of ['../../etc', '1234567', 'area_with_underscore_id', '{2f0c1a2b-1111-2222-3333-444455556666}', 'a'.repeat(65), '', 42, {}]) {
      const r = await takeScreenshot.run({ area: bad }, { ipc: { invoke } } as never);
      expect(r.ok).toBe(false);
      expect(r.text).toMatch(/screen area id is not valid/);
    }
    expect(invoke).not.toHaveBeenCalled();
    // Left out (or null), the tool works as before; spaces round a good id are forgiven.
    await takeScreenshot.run({}, { ipc: { invoke } } as never);
    expect(invoke).toHaveBeenLastCalledWith('desktop-screenshot', {});
    await takeScreenshot.run({ area: null, screen: 2 }, { ipc: { invoke } } as never);
    expect(invoke).toHaveBeenLastCalledWith('desktop-screenshot', { screen: 2 });
    await takeScreenshot.run({ area: ' area-1234-abcd ' }, { ipc: { invoke } } as never);
    expect(invoke).toHaveBeenLastCalledWith('desktop-screenshot', { area: 'area-1234-abcd' });
  });
});

describe('the selection window', () => {
  it('places the question panel beside the box and on the screen', () => {
    expect(normalRect({ x: 300, y: 200 }, { x: 100, y: 50 })).toEqual({ x: 100, y: 50, width: 200, height: 150 });
    const view = { width: 1920, height: 1080 };
    expect(panelPlace({ x: 100, y: 100, width: 200, height: 100 }, view)).toEqual({ left: 312, top: 100 });
    expect(panelPlace({ x: 1500, y: 100, width: 400, height: 100 }, view)).toEqual({ left: 1148, top: 100 });
    expect(panelPlace({ x: 0, y: 0, width: 1920, height: 1080 }, view)).toEqual({ left: 12, top: 12 });
  });

  it('shows the picture, takes a dragged box and a question, and sends both', async () => {
    const f = fakeIpc({ 'ask-overlay:page': (m: { type: string }) => (m.type === 'ready' ? { ok: true, kind: 'area', image: 'data:image/jpeg;base64,AAAA', width: 2560, height: 1440, shortcut: 'Control+Shift+A' } : { ok: true }) });
    const { container } = render(<AreaSelectPage ipc={f.ipc} />);
    await waitFor(() => expect(container.querySelector('img.nx-area-shot')).not.toBeNull());
    expect(screen.getByRole('status').textContent).toBe(ax('area.hint'));
    const surface = screen.getByTestId('area-surface');
    fireEvent.pointerDown(surface, { button: 0, clientX: 100, clientY: 80, pointerId: 1 });
    fireEvent.pointerMove(surface, { clientX: 400, clientY: 280, pointerId: 1 });
    fireEvent.pointerUp(surface, { clientX: 400, clientY: 280, pointerId: 1 });
    expect(screen.getByRole('region', { name: ax('area.region') })).toBeTruthy();
    const input = screen.getByPlaceholderText(ax('area.placeholder'));
    fireEvent.change(input, { target: { value: 'eta ki bolchhe?' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(f.calls('ask-overlay:page').some((m) => m.type === 'select')).toBe(true));
    const sel = f.calls('ask-overlay:page').find((m) => m.type === 'select')!;
    expect(sel.rect).toEqual({ x: 100, y: 80, width: 300, height: 200 });
    expect(sel.view).toEqual({ width: window.innerWidth, height: window.innerHeight });
    expect(sel.question).toBe('eta ki bolchhe?');
    expect(sel.voice).toBe(false);
  });

  it('an empty question asks the plain question; "ask aloud" sends none; a tiny drag is no box', async () => {
    const f = fakeIpc({ 'ask-overlay:page': (m: { type: string }) => (m.type === 'ready' ? { ok: true, kind: 'area', image: 'data:,', width: 10, height: 10, shortcut: '' } : { ok: true }) });
    render(<AreaSelectPage ipc={f.ipc} />);
    const surface = screen.getByTestId('area-surface');
    await waitFor(() => expect(f.calls('ask-overlay:page').length).toBe(1));
    await act(async () => {});
    fireEvent.pointerDown(surface, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(surface, { clientX: 12, clientY: 12 });
    expect(screen.queryByRole('region')).toBeNull();
    fireEvent.pointerDown(surface, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(surface, { clientX: 210, clientY: 110 });
    fireEvent.click(screen.getByRole('button', { name: ax('area.ask') }));
    await waitFor(() => expect(f.calls('ask-overlay:page').filter((m) => m.type === 'select').length).toBe(1));
    expect(f.calls('ask-overlay:page').find((m) => m.type === 'select')!.question).toBe(ax('area.defaultQuestion'));
  });

  it('Esc cancels at any moment', async () => {
    const f = fakeIpc({ 'ask-overlay:page': { ok: false, code: 'closed' } });
    render(<AreaSelectPage ipc={f.ipc} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(ax('area.failed')));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(f.calls('ask-overlay:page').some((m) => m.type === 'cancel')).toBe(true);
  });
});

describe('the answer box', () => {
  const ready = (state = {}) => ({ ok: true, kind: 'bubble', shortcut: 'Control+Shift+Space', state: { mode: 'ask', question: '', answer: '', status: 'idle', error: '', voice: false, ...state } });

  it('Enter sends the question; the answer grows in as main sends it; Esc closes', async () => {
    // jsdom lays nothing out: the card is given a height so the box can ask for its size.
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('nx-askb') ? 140 : 0;
    });
    onTestFinished(() => spy.mockRestore());
    const f = fakeIpc({ 'ask-overlay:page': (m: { type: string }) => (m.type === 'ready' ? ready() : { ok: true }) });
    render(<AskBubblePage ipc={f.ipc} />);
    const input = screen.getByPlaceholderText(ax('ask.placeholder'));
    fireEvent.change(input, { target: { value: 'kal ki meeting ache?' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(f.calls('ask-overlay:page').some((m) => m.type === 'ask' && m.text === 'kal ki meeting ache?')).toBe(true));
    f.emit('ask-overlay:update', { mode: 'ask', question: 'kal ki meeting ache?', answer: '', status: 'waiting', error: '', voice: false });
    expect(screen.getByText(ax('ask.waiting'))).toBeTruthy();
    f.emit('ask-overlay:update', { mode: 'ask', question: 'kal ki meeting ache?', answer: 'Yes, at 10 with Rahim.', status: 'done', error: '', voice: false });
    expect(screen.getByText('Yes, at 10 with Rahim.')).toBeTruthy();
    expect(f.calls('ask-overlay:page').filter((m) => m.type === 'size').at(-1)).toEqual({ type: 'size', height: 152 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(f.calls('ask-overlay:page').some((m) => m.type === 'close')).toBe(true);
  });

  it('beside an area: its title, the spoken-question line, and errors in plain words', async () => {
    const f = fakeIpc({ 'ask-overlay:page': (m: { type: string }) => (m.type === 'ready' ? ready({ mode: 'area', voice: true, status: 'waiting' }) : { ok: true }) });
    render(<AskBubblePage ipc={f.ipc} />);
    await waitFor(() => expect(screen.getByText(ax('ask.areaTitle'))).toBeTruthy());
    expect(screen.getByText(ax('ask.aloud'))).toBeTruthy();
    f.emit('ask-overlay:update', { mode: 'area', question: '', answer: '', status: 'error', error: 'no_window', voice: true });
    expect(screen.getByRole('alert').textContent).toBe(errorText('no_window'));
    expect(errorText('something-else')).toBe(ax('ask.error.failed'));
  });
});

describe('the main window relay', () => {
  const msg = (m: Partial<Message> & Pick<Message, 'id' | 'role' | 'text'>): Message => ({ at: 10, ...m });

  it('finds the sent line and its reply up to the next user line', () => {
    const messages = [
      msg({ id: 'u0', role: 'user', text: 'hi', via: 'typed', at: 1 }),
      msg({ id: 'u1', role: 'user', text: 'q', via: 'typed', at: 10 }),
      msg({ id: 't1', role: 'tool', text: 'Looking at the screen' }),
      msg({ id: 'a1', role: 'assistant', text: '<for-me> It is an error dialog.' }),
      msg({ id: 'a2', role: 'assistant', text: 'Click OK.' }),
      msg({ id: 'u2', role: 'user', text: 'next', via: 'typed', at: 20 }),
    ];
    expect(findSent(messages, 'q', 5)).toBe('u1');
    expect(findSent(messages, 'q', 11)).toBeNull();
    expect(replyAfter(messages, 'u1')).toEqual({ found: true, text: 'It is an error dialog.\n\nClick OK.', failed: false });
    expect(replyAfter(messages, 'gone').found).toBe(false);
  });

  function jarvisWith(state: RelayJarvis['state']) {
    return { state, send: vi.fn(), startVoice: vi.fn() };
  }

  it('sends the question as a typed message, hands back the reply as it grows, and ends with the turn', () => {
    const f = fakeIpc();
    const now = () => 100;
    let j = jarvisWith({ messages: [], turn: 'idle', voice: 'off' });
    const { rerender } = renderHook(({ jarvis }) => useAskRelay(f.ipc, jarvis, false, now), { initialProps: { jarvis: j } });
    f.emit('ask-relay:submit', { id: 'q-1', kind: 'area', text: 'eta ki?', areaId: 'area-1234-abcd', voice: false });
    expect(j.send).toHaveBeenCalledTimes(1);
    const sent = j.send.mock.calls[0][0] as string;
    expect(sent).toContain('[Screen area area-1234-abcd:');
    expect(f.calls('ask-relay:answer')[0]).toEqual({ id: 'q-1', text: '', done: false });

    const user = msg({ id: 'u1', role: 'user', text: sent, via: 'typed', at: 100 });
    j = { ...j, state: { messages: [user], turn: 'waiting', voice: 'off' } };
    rerender({ jarvis: j });
    j = { ...j, state: { messages: [user, msg({ id: 'a1', role: 'assistant', text: 'It is a', live: true })], turn: 'replying', voice: 'off' } };
    rerender({ jarvis: j });
    expect(f.calls('ask-relay:answer').at(-1)).toEqual({ id: 'q-1', text: 'It is a', done: false });
    j = { ...j, state: { messages: [user, msg({ id: 'a1', role: 'assistant', text: 'It is a save dialog.' })], turn: 'idle', voice: 'off' } };
    rerender({ jarvis: j });
    expect(f.calls('ask-relay:answer').at(-1)).toEqual({ id: 'q-1', text: 'It is a save dialog.', done: true });
    const count = f.calls('ask-relay:answer').length;
    rerender({ jarvis: { ...j } });
    expect(f.calls('ask-relay:answer').length).toBe(count);
  });

  it('classic lane (the work desk): nothing is sent, the box gets a plain reason, in both languages', () => {
    const f = fakeIpc();
    const j = jarvisWith({ messages: [], turn: 'idle', voice: 'off' });
    renderHook(() => useAskRelay(f.ipc, j, false, () => 100, () => 'classic'));
    f.emit('ask-relay:submit', { id: 'q-1', kind: 'area', text: 'eta ki?', areaId: 'area-1234-abcd', voice: false });
    f.emit('ask-relay:submit', { id: 'q-2', kind: 'cursor', text: 'hi', voice: false });
    expect(j.send).not.toHaveBeenCalled();
    expect(j.startVoice).not.toHaveBeenCalled();
    expect(f.calls('ask-relay:answer')).toEqual([
      { id: 'q-1', text: '', done: true, error: 'lane' },
      { id: 'q-2', text: '', done: true, error: 'lane' },
    ]);
    expect(errorText('lane')).toBe(ax('ask.error.lane'));
    expect(errorText('lane')).toMatch(/classic work desk/);
    setLanguage('bn');
    expect(errorText('lane')).toMatch(/ক্লাসিক ওয়ার্ক ডেস্ক/);
  });

  it("the cockpit's files go the chat box's way, and its new chat starts a new one here", async () => {
    const f = fakeIpc();
    const newChat = vi.fn();
    const j = { ...jarvisWith({ messages: [], turn: 'idle', voice: 'off' }), newChat };
    renderHook(() => useAskRelay(f.ipc, j, false, () => 100, () => 'new'));
    f.emit('ask-relay:submit', { id: 'q-1', kind: 'cockpit', text: 'read it', voice: false, fresh: true, files: [{ name: 'a.txt', path: 'C:/a.txt' }] });
    await waitFor(() => expect(j.send).toHaveBeenCalled());
    expect(newChat).toHaveBeenCalledTimes(1);
    expect(j.send).toHaveBeenCalledWith(withAttachments('read it', [{ name: 'a.txt', path: 'C:/a.txt' }]));
  });

  it("the work desk answers the cockpit's chat: first that it has the job, then its report", () => {
    const f = fakeIpc();
    let j = jarvisWith({ messages: [], turn: 'idle', voice: 'off' });
    const { rerender } = renderHook(({ jarvis }) => useAskRelay(f.ipc, jarvis, false, () => 100, () => 'classic'), { initialProps: { jarvis: j } });
    f.emit('ask-relay:submit', { id: 'q-1', kind: 'cockpit', text: 'compare laptops', voice: false });
    expect(j.send).toHaveBeenCalledWith('compare laptops');
    const user = msg({ id: 'u1', role: 'user', text: 'compare laptops', via: 'typed', at: 100 });
    const taken = msg({ id: 'n1', role: 'notice', text: 'Started' });
    j = { ...j, state: { messages: [user, taken], turn: 'idle', voice: 'off' } };
    rerender({ jarvis: j });
    expect(f.calls('ask-relay:answer').at(-1)).toEqual({ id: 'q-1', text: 'Started', done: false });
    j = { ...j, state: { messages: [user, taken, msg({ id: 'desk-1', role: 'assistant', text: 'Take the first one.' })], turn: 'idle', voice: 'off' } };
    rerender({ jarvis: j });
    expect(f.calls('ask-relay:answer').at(-1)).toEqual({ id: 'q-1', text: 'Take the first one.', done: true });
  });

  it('a turn that ends with nothing to show is an error, never an empty "done"', () => {
    const f = fakeIpc();
    let j = jarvisWith({ messages: [], turn: 'idle', voice: 'off' });
    const { rerender } = renderHook(({ jarvis }) => useAskRelay(f.ipc, jarvis, false, () => 100, () => 'new'), { initialProps: { jarvis: j } });
    f.emit('ask-relay:submit', { id: 'q-1', kind: 'cursor', text: 'hi', voice: false });
    const user = msg({ id: 'u1', role: 'user', text: 'hi', via: 'typed', at: 100 });
    // The work desk's way: the line, a notice, and the turn idle straight away, with no reply yet.
    j = { ...j, state: { messages: [user, msg({ id: 'n1', role: 'notice', text: 'Started' })], turn: 'idle', voice: 'off' } };
    rerender({ jarvis: j });
    expect(f.calls('ask-relay:answer').at(-1)).toEqual({ id: 'q-1', text: '', done: true, error: 'failed' });
  });

  it('behind the lock nothing is sent; "ask aloud" opens the conversation without a greeting', () => {
    const f = fakeIpc();
    const j = jarvisWith({ messages: [], turn: 'idle', voice: 'off' });
    const { rerender } = renderHook(({ locked }) => useAskRelay(f.ipc, j, locked), { initialProps: { locked: true } });
    f.emit('ask-relay:submit', { id: 'q-1', kind: 'cursor', text: 'hi', voice: false });
    expect(j.send).not.toHaveBeenCalled();
    expect(f.calls('ask-relay:answer')[0]).toEqual({ id: 'q-1', text: '', done: true, error: 'locked' });
    rerender({ locked: false });
    f.emit('ask-relay:submit', { id: 'q-2', kind: 'area', text: '', areaId: 'area-1234-abcd', voice: true });
    expect(j.startVoice).toHaveBeenCalledWith({ greet: false, by: 'ask box' });
    expect(j.send).toHaveBeenCalledTimes(1);
  });
});

describe('the privacy flag and Settings', () => {
  it('the screen flag source follows the selection window', async () => {
    const f = fakeIpc({ 'ask-area:get': { ok: true, on: true, open: false, shortcut: { accelerator: 'Control+Shift+A', registered: true, conflict: null } } });
    const { result } = renderHook(() => useAreaSelecting(f.ipc));
    expect(result.current).toBe(false);
    f.emit('ask-area:state', { open: true });
    expect(result.current).toBe(true);
    f.emit('ask-area:state', { open: false });
    expect(result.current).toBe(false);
  });

  const status = (on: boolean, conflict: AskFeatureStatus['shortcut']['conflict'] = null, accelerator = 'Control+Shift+A'): AskFeatureStatus => ({ ok: true, on, open: false, shortcut: { accelerator, registered: on && !conflict, conflict } });

  it('says the shortcut, or why it is not held', () => {
    expect(keysLabel('Control+Shift+A')).toBe('Ctrl + Shift + A');
    expect(shortcutLine(status(false))).toBe('');
    expect(shortcutLine(status(true))).toBe(ax('set.keys', 'Ctrl + Shift + A'));
    expect(shortcutLine(status(true, 'unsupported'))).toContain('Wayland');
    expect(shortcutLine(status(true, 'jarvis'))).toContain('Ctrl + Shift + A');
  });

  it('two switches, both off by default, each saved through its own channel', async () => {
    let area = status(false);
    const f = fakeIpc({
      'ask-area:get': () => area,
      'ask-cursor:get': status(false, null, 'Control+Shift+Space'),
      'ask-area:set': (a: { on: boolean }) => (area = status(a.on)),
    });
    render(<AskSettingsGroup ipc={f.ipc} />);
    const areaSwitch = await screen.findByRole('checkbox', { name: ax('set.areaLabel') });
    const cursorSwitch = screen.getByRole('checkbox', { name: ax('set.cursorLabel') });
    expect((areaSwitch as HTMLInputElement).checked).toBe(false);
    expect((cursorSwitch as HTMLInputElement).checked).toBe(false);
    fireEvent.click(areaSwitch);
    await waitFor(() => expect(f.calls('ask-area:set')).toEqual([{ on: true }]));
    await waitFor(() => expect(screen.getByText(ax('set.keys', 'Ctrl + Shift + A'))).toBeTruthy());
  });

  it('a locked or signed-out Jarvis says so, not "could not be saved"', async () => {
    const f = fakeIpc({
      'ask-area:get': status(false),
      'ask-cursor:get': status(false, null, 'Control+Shift+Space'),
      'ask-cursor:set': { ok: false, code: 'locked', message: 'Jarvis is locked.' },
    });
    render(<AskSettingsGroup ipc={f.ipc} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: ax('set.cursorLabel') }));
    await waitFor(() => expect(screen.getByText(ax('set.locked'))).toBeTruthy());
    expect(screen.queryByText(ax('set.failed'))).toBeNull();
  });

  it('Bangla words', () => {
    setLanguage('bn');
    expect(ax('set.areaLabel')).toBe('স্ক্রিনের একটা অংশ নিয়ে জিজ্ঞেস');
    expect(ax('set.keys', 'Ctrl + Shift + A')).toBe('শর্টকাট: Ctrl + Shift + A');
  });

  it('the Settings hint promises only what exists: no floating-orb button yet, the box "offered", the lane named', () => {
    const en = ax('set.areaHint', 'Ctrl + Shift + A');
    expect(en).not.toMatch(/orb|button/i);
    expect(en).toMatch(/offered to the brain/);
    expect(en).toMatch(/classic work desk/);
    setLanguage('bn');
    const bn = ax('set.areaHint', 'Ctrl + Shift + A');
    expect(bn).not.toMatch(/অর্ব|বোতাম/);
    expect(bn).toMatch(/ক্লাসিক ওয়ার্ক ডেস্ক/);
  });
});
