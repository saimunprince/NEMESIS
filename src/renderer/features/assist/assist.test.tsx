import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { chatReducer, historyOf, initialChatState, type ChatState, type Message } from '../../state/chatMachine';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge, fakeRtc } from '../../test/fakes';
import { memoriesIn, recall } from '../../services/tools/recall';
import { interpreterMode } from '../../services/tools/interpreterMode';
import { contextReminder } from '../../services/tools/contextReminder';
import { attachInterpreter, interpreterState, resetInterpreterForTests, switchInterpreter } from '../../services/interpreter';
import { VoiceSession } from '../../services/voiceSession';
import { MicManager } from '../../services/micManager';
import { MessageList } from '../chat/MessageList';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { MemoriesChip, memoriesByReply } from './MemoriesChip';
import { onMemoryFocus, requestMemoryFocus, takeMemoryFocus } from './memoryFocus';
import { MemoryPage } from '../memory/MemoryPage';
import { InterpreterButton } from './InterpreterButton';
import { InterpreterFlag } from './InterpreterFlag';
import { ContextRemindersGroup } from './ContextRemindersGroup';
import { ASSIST_BN, ASSIST_EN } from './strings';
import type { ChatAction } from '../../state/chatMachine';
import type { ToolContext } from '../../services/tools/types';

afterEach(() => {
  resetInterpreterForTests();
  vi.restoreAllMocks();
});

const run = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(chatReducer, from);
const ctx = (answers: Record<string, unknown>): ToolContext => ({ ipc: createIpcClient(fakeBridge(answers).bridge), fetchImpl: vi.fn(), now: () => 1 });

describe('strings', () => {
  it('Bangla has every key, in Bengali script', () => {
    expect(Object.keys(ASSIST_BN).sort()).toEqual(Object.keys(ASSIST_EN).sort());
    for (const value of Object.values(ASSIST_BN)) expect(value).toMatch(/[ঀ-৿]/);
  });
});

describe('memories used (A10)', () => {
  const items = [
    { kind: 'memory', id: 4, text: 'Sister is called  Nadia' },
    { kind: 'memory', id: 9, text: 'Left out for room' },
    { kind: 'turn', id: 2, text: 'a conversation line' },
  ];
  const text = 'MEMORY SEARCH: FOUND.\n- [you said, 3 Dec] Sister is called Nadia';

  it('counts only saved memories whose line the brain really read', () => {
    expect(memoriesIn(items, text)).toEqual([{ id: 4, text: 'Sister is called Nadia' }]);
    expect(memoriesIn(items, '')).toEqual([]);
    expect(memoriesIn('nope', text)).toEqual([]);
  });

  it('recall hands its memories to the chat, and none when nothing was found', async () => {
    const found = await recall.run({ query: 'sister' }, ctx({ 'memory:recall': { ok: true, status: 'FOUND', items, text } }));
    expect(found.memories).toEqual([{ id: 4, text: 'Sister is called Nadia' }]);
    const none = await recall.run({ query: 'x' }, ctx({ 'memory:recall': { ok: true, status: 'NONE', items: [], text: '' } }));
    expect(none.memories).toBeUndefined();
  });

  it('the reducer keeps them on the tool line; the first reply after it gets them', () => {
    const state = run([
      { type: 'user-transcript', id: 'u1', text: 'what is my sister called', at: 1 },
      { type: 'tool-start', id: 't1', label: 'Searching memory', tool: 'recall', at: 2 },
      { type: 'tool-summary', id: 's1', tool: 'recall', label: 'Searching memory', ok: true, summary: 'Found 1 match', at: 3, memories: [{ id: 4, text: 'Sister is called Nadia' }] },
      { type: 'reply-start', id: 'a1', at: 4 },
      { type: 'reply-text', id: 'a1', text: 'Nadia.', at: 5 },
      { type: 'reply-end' },
      { type: 'reply-start', id: 'a2', at: 6 },
      { type: 'reply-text', id: 'a2', text: 'Anything else?', at: 7 },
      { type: 'reply-end' },
    ]);
    const used = memoriesByReply(state.messages);
    expect(used.get('a1')).toEqual([{ id: 4, text: 'Sister is called Nadia' }]);
    expect(used.has('a2')).toBe(false);
  });

  it('a failed recall or a new user line gives nothing', () => {
    const msgs: Message[] = [
      { id: 't', role: 'tool', tool: 'recall', text: 'x', failed: true, memories: [{ id: 1, text: 'a' }], at: 1 },
      { id: 'a', role: 'assistant', text: 'hi', at: 2 },
      { id: 't2', role: 'tool', tool: 'recall', text: 'x', memories: [{ id: 2, text: 'b' }], at: 3 },
      { id: 'u', role: 'user', text: 'new', at: 4 },
      { id: 'a2', role: 'assistant', text: 'ok', at: 5 },
    ];
    expect(memoriesByReply(msgs).size).toBe(0);
  });

  it('the chat shows "Used 2 memories" under the reply, opens the list, and asks the Memory page for one', async () => {
    const user = userEvent.setup();
    const opened = vi.fn();
    window.addEventListener('jarvis-next:open-page', opened);
    const messages: Message[] = [
      { id: 'u', role: 'user', text: 'tell me', at: 1 },
      { id: 't', role: 'tool', tool: 'recall', text: 'Searching memory', detail: 'Found 2', memories: [{ id: 4, text: 'Sister is Nadia' }, { id: 7, text: 'Lives in Sylhet' }], at: 2 },
      { id: 'a', role: 'assistant', text: 'Your sister Nadia lives in Sylhet.', at: 3 },
      { id: 'b', role: 'assistant', text: 'No memories here.', at: 4 },
    ];
    render(
      <SessionDepsContext.Provider value={{ ipc: createIpcClient(fakeBridge().bridge) }}>
        <MessageList messages={messages} />
      </SessionDepsContext.Provider>,
    );
    const chips = screen.getAllByRole('button', { name: 'Used 2 memories' });
    expect(chips).toHaveLength(1);
    await user.click(chips[0]);
    expect(screen.getByText('Sister is Nadia')).toBeTruthy();
    expect(screen.getByText('Lives in Sylhet')).toBeTruthy();
    await user.click(screen.getAllByRole('button', { name: 'Open in Memory' })[1]);
    expect(takeMemoryFocus()).toBe(7);
    expect(opened).toHaveBeenCalledTimes(1);
    window.removeEventListener('jarvis-next:open-page', opened);
  });

  it('a page already open gets later picks; nothing shows for no memories', () => {
    const pick = vi.fn();
    const off = onMemoryFocus(pick);
    render(<MemoriesChip memories={[{ id: 3, text: 'x' }]} />);
    expect(screen.getByRole('button', { name: 'Used 1 memory' })).toBeTruthy();
    window.dispatchEvent(new CustomEvent('jarvis-next:memory-focus', { detail: 3 }));
    expect(pick).toHaveBeenCalledWith(3);
    off();
    const { container } = render(<MemoriesChip memories={[]} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('interpreter in the chat (A7)', () => {
  it('heard lines start no turn, translations show as interpreter lines, and neither goes back as history', () => {
    const state = run([
      { type: 'interpreter', on: true },
      { type: 'user-transcript', id: 'h1', text: 'How are you?', at: 1 },
      { type: 'bot-output', id: 'b1', text: 'আপনি কেমন আছেন?', at: 2 },
      { type: 'interpreter-line', id: 'l1', text: 'আপনি কেমন আছেন?', to: 'bn', at: 2 },
    ]);
    expect(state.turn).toBe('idle');
    expect(state.messages.map((m) => [m.role, m.interp, m.text])).toEqual([
      ['user', 'heard', 'How are you?'],
      ['assistant', 'bn', 'আপনি কেমন আছেন?'],
    ]);
    expect(historyOf(state.messages)).toEqual([]);
  });

  it('the mode ends with the microphone or the call', () => {
    const on = run([{ type: 'interpreter', on: true }]);
    expect(run([{ type: 'voice', state: 'off' }], on).interpreter).toBe(false);
    expect(run([{ type: 'disconnected' }], on).interpreter).toBe(false);
  });

  it('a translated line shows who said it and the language', () => {
    render(
      <SessionDepsContext.Provider value={{ ipc: createIpcClient(fakeBridge().bridge) }}>
        <MessageList
          messages={[
            { id: 'h', role: 'user', text: 'Hello', via: 'voice', interp: 'heard', at: 1 },
            { id: 'l', role: 'assistant', text: 'হ্যালো', interp: 'bn', at: 2 },
          ]}
        />
      </SessionDepsContext.Provider>,
    );
    expect(screen.getByText('হ্যালো').getAttribute('lang')).toBe('bn');
    expect(screen.getByText(/in Bangla/)).toBeTruthy();
    expect(screen.getByText(/heard/)).toBeTruthy();
  });
});

function session(answers: Record<string, unknown> = {}, engineAnswer: Record<string, unknown> = { ok: true, on: true }) {
  const ipc = fakeBridge({ 'facelock:status': { locked: false }, ...answers });
  const rtc = fakeRtc();
  const actions: ChatAction[] = [];
  const posts: { url: string; body: unknown }[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}'));
    posts.push({ url, body });
    if (url.endsWith('/beta/interpreter')) return new Response(JSON.stringify(body.on ? engineAnswer : { ok: true, on: false }));
    return new Response('{}');
  });
  vi.spyOn(MicManager.prototype, 'acquire').mockResolvedValue(undefined);
  let n = 0;
  const voice = new VoiceSession({ ipc: createIpcClient(ipc.bridge), dispatch: (a) => actions.push(a), history: () => [], createClient: rtc.factory, fetchImpl, newId: () => `i${++n}`, now: () => 1 });
  return { ipc, rtc, actions, posts, voice };
}

describe('interpreter switch (A7)', () => {
  it('switching on opens the microphone first, then the engine; the flag follows', async () => {
    const { voice, posts, actions, rtc } = session();
    await voice.init();
    const result = await switchInterpreter(true);
    expect(result).toEqual({ ok: true, on: true });
    expect(rtc.state.micEnabled).toContain(true);
    expect(posts.find((p) => p.url.endsWith('/beta/interpreter'))?.body).toEqual({ on: true });
    expect(actions).toContainEqual({ type: 'interpreter', on: true });
    expect(interpreterState().on).toBe(true);
    render(<InterpreterFlag />);
    expect(screen.getByText('Interpreter on')).toBeTruthy();
    await act(async () => {
      await switchInterpreter(false);
    });
    expect(interpreterState().on).toBe(false);
    expect(posts.filter((p) => p.url.endsWith('/beta/interpreter')).map((p) => p.body)).toEqual([{ on: true }, { on: false }]);
  });

  it('refuses while locked, and stops when the app locks', async () => {
    const locked = session({ 'facelock:status': { locked: true } });
    await locked.voice.init();
    expect(await switchInterpreter(true)).toEqual({ ok: false, on: false, problem: 'locked' });
    expect(locked.posts.some((p) => p.url.endsWith('/beta/interpreter'))).toBe(false);
    locked.voice.dispose();

    const s = session();
    await s.voice.init();
    await switchInterpreter(true);
    s.ipc.emit('facelock:event', { type: 'locked', status: { locked: true } });
    await waitFor(() => expect(interpreterState().on).toBe(false));
    expect(s.posts.filter((p) => p.url.endsWith('/beta/interpreter')).map((p) => p.body)).toEqual([{ on: true }, { on: false }]);
  });

  it('turning the microphone off ends it; engine messages show lines, failures and a spoken stop', async () => {
    const s = session();
    await s.voice.init();
    await switchInterpreter(true);
    s.rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-interpreter', state: 'line', heard: 'Hello', text: 'হ্যালো', to: 'bn' });
    s.rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-interpreter', state: 'failed', heard: 'mumble', code: 'translate_failed' });
    expect(s.actions).toContainEqual(expect.objectContaining({ type: 'interpreter-line', text: 'হ্যালো', to: 'bn' }));
    expect(s.actions).toContainEqual(expect.objectContaining({ type: 'error', text: 'This line could not be translated.', detail: 'mumble' }));
    s.rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-interpreter', state: 'off', why: 'voice' });
    expect(interpreterState().on).toBe(false);
    expect(s.actions).toContainEqual(expect.objectContaining({ type: 'notice', text: 'Interpreter switched off.' }));
    await switchInterpreter(true);
    s.voice.stopVoice();
    expect(interpreterState().on).toBe(false);
    await waitFor(() => expect(s.posts.filter((p) => p.url.endsWith('/beta/interpreter')).at(-1)?.body).toEqual({ on: false }));
  });

  it('says why the engine refused (push-to-talk, a brain that cannot translate)', async () => {
    const s = session({}, { ok: false, on: false, code: 'ptt' });
    await s.voice.init();
    const user = userEvent.setup();
    render(<InterpreterButton />);
    await user.click(screen.getByRole('button', { name: /Interpreter:/ }));
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'The interpreter needs open-mic listening. Switch push-to-talk off in Settings → Voice.');
    expect(interpreterState().on).toBe(false);
  });

  it('a refusal closes the microphone it opened, and leaves one that was already on', async () => {
    for (const code of ['no_translator', 'ptt', 'oops']) {
      const s = session({}, { ok: false, on: false, code });
      await s.voice.init();
      expect((await switchInterpreter(true)).ok).toBe(false);
      expect(s.voice.isVoiceOn).toBe(false);
      expect(s.rtc.state.micEnabled.at(-1)).toBe(false);
      expect(s.actions.filter((a) => a.type === 'voice').at(-1)).toEqual({ type: 'voice', state: 'off' });
      s.voice.dispose();
    }
    const on = session({}, { ok: false, on: false, code: 'no_translator' });
    await on.voice.init();
    await on.voice.startVoice();
    expect((await switchInterpreter(true)).ok).toBe(false);
    expect(on.voice.isVoiceOn).toBe(true);
  });

  it('with no voice session there is nothing to switch', async () => {
    attachInterpreter(null);
    expect(await switchInterpreter(true)).toEqual({ ok: false, on: false, problem: 'offline' });
  });

  it('the brain tool switches it and reports honestly', async () => {
    const s = session({}, { ok: false, on: false, code: 'no_translator' });
    await s.voice.init();
    const refused = await interpreterMode.run({ on: true }, ctx({}));
    expect(refused.ok).toBe(false);
    expect(refused.text).toMatch(/cannot run the interpreter/);
    const off = await interpreterMode.run({ on: false }, ctx({}));
    expect(off).toMatchObject({ ok: true, summary: 'Interpreter off' });
  });
});

describe('reminders for a situation (A3)', () => {
  it('the tool adds one from speech and says when Awareness is needed', async () => {
    const add = vi.fn(() => ({ ok: true, item: { id: 'ctx-abc123', kind: 'app', app: 'Excel', text: 'send the invoice', createdAt: 1 }, awareness: false }));
    const result = await contextReminder.run({ action: 'add', trigger: 'app', app: 'Excel', text: 'send the invoice' }, ctx({ 'context-reminders:add': add }));
    expect(add).toHaveBeenCalledWith({ kind: 'app', text: 'send the invoice', app: 'Excel' });
    expect(result.ok).toBe(true);
    expect(result.text).toMatch(/when the user opens Excel/);
    expect(result.text).toMatch(/do not switch Awareness on yourself/);
    expect(result.summary).toBe('Reminder when you open Excel: send the invoice');
  });

  it('list and delete', async () => {
    const listed = await contextReminder.run({ action: 'list' }, ctx({ 'context-reminders:list': { ok: true, awareness: true, items: [{ id: 'ctx-aa11bb', kind: 'back', text: 'stretch', createdAt: 1 }] } }));
    expect(listed.text).toContain('[ctx-aa11bb] when the user is back at the PC: stretch');
    const bad = await contextReminder.run({ action: 'delete', id: '../x' }, ctx({}));
    expect(bad.ok).toBe(false);
    const gone = await contextReminder.run({ action: 'delete', id: 'ctx-aa11bb' }, ctx({ 'context-reminders:delete': { ok: true } }));
    expect(gone.ok).toBe(true);
    const locked = await contextReminder.run({ action: 'add', trigger: 'back', text: 'x' }, ctx({ 'context-reminders:add': { ok: false, code: 'locked' } }));
    expect(locked.text).toMatch(/locked/);
  });

  it('Settings lists them with what they wait for, the Awareness note, and Delete', async () => {
    const user = userEvent.setup();
    const remove = vi.fn(() => ({ ok: true }));
    const ipc = createIpcClient(
      fakeBridge({
        'context-reminders:list': {
          ok: true,
          awareness: false,
          items: [
            { id: 'ctx-1a', kind: 'app', app: 'Excel', text: 'Send the invoice', createdAt: 1 },
            { id: 'ctx-2b', kind: 'back', text: 'Stretch', createdAt: 2 },
            { id: 'ctx-3c', kind: 'call_end', text: 'Call Rahim', createdAt: 3 },
          ],
        },
        'context-reminders:delete': remove,
      }).bridge,
    );
    render(<ContextRemindersGroup ipc={ipc} />);
    expect(await screen.findByText('When you open Excel')).toBeTruthy();
    expect(screen.getByText('When you are back at the PC')).toBeTruthy();
    expect(screen.getByText('When your call ends')).toBeTruthy();
    expect(screen.getAllByText(/Waits for Awareness/)).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Delete this reminder: Stretch' }));
    expect(remove).toHaveBeenCalledWith({ id: 'ctx-2b' });
    await waitFor(() => expect(screen.queryByText('Stretch')).toBeNull());
  });

  it('a list that cannot be read says so', async () => {
    render(<ContextRemindersGroup ipc={createIpcClient(fakeBridge({ 'context-reminders:list': { ok: false, code: 'x' } }).bridge)} />);
    expect(await screen.findByText('These reminders could not be read.')).toBeTruthy();
  });
});

describe('Open in Memory lands on the memory (A10)', () => {
  const mem = (id: number, text: string) => ({ id, uid: `m_${id}`, type: 'fact', text_original: text, origin: 'stated', source: 'user_said', confidence: 1, status: 'active', pinned: 0, recorded_at: 1, updated_at: 1, superseded_by: null });
  const rows = [mem(1, 'Prefers tea over coffee'), mem(2, 'Lives in Sylhet')];
  const page = () =>
    render(
      <MemoryPage
        ipc={createIpcClient(
          fakeBridge({
            'memory:status': { ok: true, enabled: true, ready: true, paused: false, stats: { memories: 2, candidates: 0, pinned: 0, sessions: 1, turns: 1, openIntentions: 0 }, pinned: { count: 0, chars: 0, max: 12, maxChars: 1200 } },
            'memory:list': { ok: true, items: rows },
            'memory:detail': ({ id }: { id: number }) => ({ ok: true, memory: rows.find((r) => r.id === id), evidence: [{ id, quote: `quote ${id}`, turn_ts: 1 }], history: [] }),
          }).bridge,
        )}
        onClose={() => {}}
      />,
    );

  it('selects the memory asked for before the page opened, then one asked for while open', async () => {
    requestMemoryFocus(2);
    page();
    expect(await screen.findByText(/quote 2/)).toBeTruthy();
    expect(takeMemoryFocus()).toBeNull();
    act(() => requestMemoryFocus(1));
    expect(await screen.findByText(/quote 1/)).toBeTruthy();
  });
});
