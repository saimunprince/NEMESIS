import { describe, expect, it } from 'vitest';
import { chatReducer, initialChatState, type ChatAction, type ChatState, type Message } from './chatMachine';
import { loadChats, saveChats, upsertChat } from './chats';
import { turnProblems } from '../services/problemWatch';

const run = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(chatReducer, from);
const online = run([{ type: 'connect-start' }, { type: 'connect-webrtc', agent: true }, { type: 'connected' }]);
const tools = (s: ChatState) => s.messages.filter((m) => m.role === 'tool');
const state = (m: Message) => (m.live ? 'running' : m.failed ? 'failed' : 'done');

const attempt = (id: string, at: number, ok: boolean, ms = 100): ChatAction[] => [
  { type: 'tool-start', id, label: 'Running a command', tool: 'Bash', at },
  { type: 'tool-done', id, ok, ms },
];

/**
 * R3-AI-7: every run of a tool is its own row. A failed run used to be taken over by the next run of
 * the same tool in the turn (its row got the new id and lost `failed`), so the failure disappeared.
 *
 * The engine never reports a call its gate handed back ("say something first"): only a call that
 * passed the gate becomes a `working` event (jarvis-voice agent_gate.py `_tool_running`; pinned by
 * tests/test_cov2_agent_tools.py "the refused call is not a step"). So every `tool-start` with a new
 * id is a real run, and a handed-back call that then runs is one event and one row.
 */
describe('every run of a tool keeps its own row', () => {
  it('a failed run and the retry that worked are two rows: failed, then done', () => {
    const s = run([{ type: 'user-typed', id: 'u', text: 'build it', at: 1 }, ...attempt('tool-a', 2, false, 40), ...attempt('tool-b', 5, true, 90)], online);
    expect(tools(s).map((m) => [m.id, state(m), m.at, m.ms])).toEqual([['tool-a', 'failed', 2, 40], ['tool-b', 'done', 5, 90]]);
    expect(s.steps.map((x) => [x.id, x.ok, x.at, x.ms])).toEqual([['tool-a', false, 2, 40], ['tool-b', true, 5, 90]]);
  });

  it('two failed runs and a third that worked are three rows, in order, each with its own time', () => {
    const s = run([{ type: 'user-typed', id: 'u', text: 'build it', at: 1 }, ...attempt('tool-a', 2, false), ...attempt('tool-b', 3, false), ...attempt('tool-c', 4, true)], online);
    expect(tools(s).map((m) => [m.id, state(m), m.at])).toEqual([['tool-a', 'failed', 2], ['tool-b', 'failed', 3], ['tool-c', 'done', 4]]);
    expect(new Set(s.messages.map((m) => m.id)).size).toBe(s.messages.length);
    expect(s.steps.map((x) => x.ok)).toEqual([false, false, true]);
  });

  it('a call the engine handed back and then ran is one row (the handed-back call is never reported)', () => {
    // What the engine sends for "handed back once, then run": one `working` and one `step_done`.
    const s = run([{ type: 'user-typed', id: 'u', text: 'remember teal', at: 1 }, { type: 'tool-start', id: 'tool-b', label: 'Saving to memory', tool: 'remember', at: 3 }, { type: 'tool-done', id: 'tool-b', ok: true }], online);
    expect(tools(s).map((m) => [m.id, state(m)])).toEqual([['tool-b', 'done']]);
    expect(s.steps).toHaveLength(1);
  });

  it('a run that worked is not taken over by a later run that failed', () => {
    const s = run([{ type: 'user-typed', id: 'u', text: 'x', at: 1 }, ...attempt('tool-a', 2, true), ...attempt('tool-b', 3, false)], online);
    expect(tools(s).map((m) => [m.id, state(m)])).toEqual([['tool-a', 'done'], ['tool-b', 'failed']]);
  });

  it('two runs of one tool side by side each get their own result', () => {
    const s = run([
      { type: 'user-typed', id: 'u', text: 'x', at: 1 },
      { type: 'tool-start', id: 'tool-a', label: 'Reading a file', tool: 'Read', at: 2 },
      { type: 'tool-start', id: 'tool-b', label: 'Reading a file', tool: 'Read', at: 2 },
      { type: 'tool-done', id: 'tool-a', ok: false },
      { type: 'tool-done', id: 'tool-b', ok: true },
    ], online);
    expect(tools(s).map((m) => [m.id, state(m)])).toEqual([['tool-a', 'failed'], ['tool-b', 'done']]);
  });

  it('the same id reported twice while it runs is one row (the gate can announce a call twice)', () => {
    const s = run([
      { type: 'user-typed', id: 'u', text: 'x', at: 1 },
      { type: 'tool-start', id: 'tool-a', label: 'Reading a file', tool: 'Read', at: 2 },
      { type: 'tool-start', id: 'tool-a', label: 'Reading a file', tool: 'Read', at: 3 },
      { type: 'tool-done', id: 'tool-a', ok: true },
    ], online);
    expect(tools(s).map((m) => [m.id, state(m), m.at])).toEqual([['tool-a', 'done', 2]]);
    expect(s.steps).toHaveLength(1);
  });

  it('an id used again after its run finished is a new run: the finished row keeps its result and no ids collide', () => {
    // The engine's fallback key for a call without an id is "<tool>-<running count>", which can repeat.
    const s = run([{ type: 'user-typed', id: 'u', text: 'x', at: 1 }, ...attempt('tool-Read-0', 2, false, 10), ...attempt('tool-Read-0', 6, true, 20)], online);
    expect(tools(s).map((m) => [state(m), m.at, m.ms])).toEqual([['failed', 2, 10], ['done', 6, 20]]);
    expect(new Set(s.messages.map((m) => m.id)).size).toBe(s.messages.length);
    expect(s.steps.map((x) => [x.ok, x.at])).toEqual([[false, 2], [true, 6]]);
    expect(new Set(s.steps.map((x) => x.id)).size).toBe(2);
    expect(s.messages.at(-1)?.id).toBe('tool-Read-0');
  });

  it('an app tool result goes under the run it belongs to, and the failed run before it stays', () => {
    let s = run([{ type: 'user-typed', id: 'u', text: 'remember teal', at: 1 }, ...attempt('tool-a', 2, false)], online);
    s = run([{ type: 'tool-start', id: 'tool-b', label: 'Saving to memory', tool: 'Bash', at: 3 }], s);
    s = chatReducer(s, { type: 'tool-summary', id: 'app-1', tool: 'Bash', label: 'Saving to memory', ok: true, summary: 'Saved: teal', at: 4 });
    s = chatReducer(s, { type: 'tool-done', id: 'tool-b', ok: true });
    expect(tools(s).map((m) => [m.id, state(m), m.detail])).toEqual([['tool-a', 'failed', undefined], ['tool-b', 'done', 'Saved: teal']]);
  });

  it('Status, Problems hears of every failed run, once each', () => {
    const s = run([{ type: 'user-typed', id: 'u', text: 'build it', at: 1 }, ...attempt('tool-a', 2, false), ...attempt('tool-b', 3, false), ...attempt('tool-c', 4, true), { type: 'turn-idle' }], online);
    const seen = new Set<string>();
    const reports = turnProblems(s.messages, seen).filter((r) => r.source === 'tool');
    expect(reports).toHaveLength(2);
    expect(turnProblems(s.messages, seen)).toEqual([]);
  });

  it('a chat saved and read back shows the same runs: ids, order, times and outcomes', () => {
    const s = run([{ type: 'user-typed', id: 'u', text: 'build it', at: 1 }, ...attempt('tool-a', 2, false, 40), ...attempt('tool-b', 5, true, 90), { type: 'turn-idle' }], online);
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    saveChats(upsertChat([], 'c1', s.messages, 10), storage);
    const back = run([{ type: 'load', messages: loadChats(storage)[0].messages }], online);
    expect(tools(back)).toEqual(tools(s));
    expect(tools(back).map((m) => [m.id, state(m), m.at, m.ms])).toEqual([['tool-a', 'failed', 2, 40], ['tool-b', 'done', 5, 90]]);
  });
});
