/**
 * The conversation as a pure state machine: every event from the engine, the WebRTC client and the
 * user is an action; the reducer is the only place state changes. No I/O here, so every transition
 * is unit-tested (state/chatMachine.test.ts).
 *
 *   connection   offline → starting (voice-beta:start) → connecting (WebRTC) → online
 *                any → error (with a message) · any → offline (hang up / engine closed it)
 *   turn         idle → waiting (sent, nothing back yet) → replying (text streaming) → idle
 *                Agent brains run several replies and tools in one turn; the turn ends on the
 *                engine's "idle" activity. Plain brains end it when the reply stops.
 *   voice        off → starting (mic permission) → on · on → off
 *   botSpeaking / userSpeaking   live flags while voice is on
 */
import { t } from '../i18n';
import type { EngineState } from '../types/ipc';
import { containsReply, displayText, sameReply } from './displayText';
import { closeSteps, endStep, retiredId, startStep, type TurnStep } from './turnSteps';
import type { MadeFile } from '../services/docFiles';

export type Role = 'user' | 'assistant' | 'tool' | 'notice' | 'error';

export interface Message {
  id: string;
  role: Role;
  text: string;
  /** user: typed or spoken. */
  via?: 'typed' | 'voice';
  /** assistant: still streaming · tool: still running. */
  live?: boolean;
  /** tool: finished without success. */
  failed?: boolean;
  /** tool: how long this run took, in ms (it started at `at`). */
  ms?: number;
  /**
   * tool: what Stop did to this run, said as it is (never "did not finish" for something that goes on):
   * 'asked' = it was running when Stop was pressed and its end is not known yet · 'ended' = the stop ended
   * it · 'handed' = it had been handed to the app, which finishes what it began · 'unknown' = no answer
   * came back for it · 'not-started' = it was stopped before it began, nothing was done.
   */
  cut?: ToolCut;
  /** tool: it ran to its end after Stop was pressed; the row shows its real result. */
  afterStop?: boolean;
  /** Why a tool failed, as the tool told the brain (for Status → Problems; not shown in the chat). */
  reason?: string;
  /** assistant: the user stopped it. */
  stopped?: boolean;
  /** assistant: Stop was pressed and the engine has not answered the stop yet (shown as "stopping"). */
  stopping?: boolean;
  /** assistant: the character who said it (its name then). Every character sees who said what. */
  by?: string;
  /** notice / error: a longer technical line under the message · tool: the result in one line. */
  detail?: string;
  /** tool: the app tool's name (memory, notes…), so its result can find its line. */
  tool?: string;
  /** tool (`recall`): the saved memories its result handed to the brain (the "Used N memories" chip). */
  memories?: MemoryRef[];
  /**
   * Live interpreter: 'heard' = a line someone said (user), 'bn' / 'en' = its translation and the
   * language it was spoken in (assistant). Never handed to a new session as history.
   */
  interp?: 'heard' | 'bn' | 'en';
  /** tool: a Word / Excel / PowerPoint file it made or changed (shown as a file card). */
  file?: MadeFile;
  at: number;
}

export type ToolCut = 'asked' | 'ended' | 'handed' | 'unknown' | 'not-started';

/** One saved memory a reply used: its id in the memory store and its text. */
export interface MemoryRef {
  id: number;
  text: string;
}

export type Connection = 'offline' | 'starting' | 'connecting' | 'online' | 'error';
export type Turn = 'idle' | 'waiting' | 'replying';
export type Voice = 'off' | 'starting' | 'on';

export interface ChatState {
  connection: Connection;
  engine: EngineState | 'unknown';
  engineError: string | null;
  turn: Turn;
  voice: Voice;
  /** Push-to-talk: the user is holding the talk button. */
  holding: boolean;
  listenMode: 'conversation' | 'ptt';
  botSpeaking: boolean;
  userSpeaking: boolean;
  /** Agent brain: a turn ends on the engine's idle activity, not when one reply stops. */
  agent: boolean;
  /** The brain's latest visible thought, shown next to the "thinking" state. */
  thought: string;
  /** Every tool call of the running turn, in order (state/turnSteps.ts). Emptied by the next user message. */
  steps: TurnStep[];
  /** What the engine has heard so far of the sentence being spoken (not final yet). */
  hearing: string;
  /** Background jobs the brain is running (jarvis-activity background). */
  background: { count: number; label: string };
  messages: Message[];
  /** Typed messages waiting for the connection. */
  queue: string[];
  /** Id of the assistant message text is streaming into, if any. */
  streamingId: string | null;
  /** Replies of a turn the user stopped are dropped until the next turn starts. */
  muted: boolean;
  /** Stop was pressed and the engine has not answered it yet: the chat says "stopping", not "stopped". */
  stopping: boolean;
  /** Banner-level problem (connection or engine). */
  problem: { title: string; detail?: string } | null;
  /** Live interpreter mode is on: what is heard is translated, not answered. */
  interpreter: boolean;
}

export const initialChatState: ChatState = {
  connection: 'offline',
  engine: 'unknown',
  engineError: null,
  turn: 'idle',
  voice: 'off',
  holding: false,
  listenMode: 'conversation',
  botSpeaking: false,
  userSpeaking: false,
  agent: false,
  thought: '',
  steps: [],
  hearing: '',
  background: { count: 0, label: '' },
  messages: [],
  queue: [],
  streamingId: null,
  muted: false,
  stopping: false,
  problem: null,
  interpreter: false,
};

export type ChatAction =
  | { type: 'engine'; state: EngineState; error?: string | null }
  | { type: 'listen-mode'; mode: 'conversation' | 'ptt' }
  | { type: 'connect-start' }
  | { type: 'connect-webrtc'; agent: boolean }
  | { type: 'connected' }
  | { type: 'connect-failed'; title: string; detail?: string }
  | { type: 'disconnected'; reason?: string }
  | { type: 'user-typed'; id: string; text: string; at: number }
  | { type: 'queue-flushed' }
  | { type: 'reply-start'; id: string; at: number; by?: string }
  | { type: 'reply-text'; id: string; text: string; at: number }
  | { type: 'reply-end' }
  | { type: 'bot-output'; id: string; text: string; at: number }
  /** `args`: the command or arguments sent, shortened and masked (services/consoleLog.ts `argsLine`), for the Console only. */
  | { type: 'tool-start'; id: string; label: string; at: number; tool?: string; target?: string; screen?: boolean; args?: string }
  /** `result`: the engine's short output or failure reason, for the Console only. */
  /** `cut`: the run was cut off by Stop: the stop ended it, or it had been handed on (engine `stop_reach`). */
  | { type: 'tool-done'; id: string; ok: boolean; ms?: number; result?: string; cut?: 'ended' | 'handed' }
  /** The engine's report of a Stop: the runs that were going on, each with what the stop does to it. */
  | { type: 'stop-report'; running: { id: string; cut: 'ended' | 'handed' }[] }
  | { type: 'user-interim'; text: string }
  /** An app tool this page ran finished: its one-line result goes under the tool's line. */
  /**
   * `stopped`: 'after' = the tool was running when Stop was pressed and has now finished (its real result is
   * shown, also in a stopped turn) · 'not-started' = its call came after Stop and was not run.
   */
  | { type: 'tool-summary'; id: string; tool: string; label: string; ok: boolean; summary: string; at: number; memories?: MemoryRef[]; reason?: string; args?: string; stopped?: 'after' | 'not-started' }
  | { type: 'turn-idle' }
  | { type: 'floor-quiet' }
  | { type: 'thinking'; text: string }
  | { type: 'background'; count: number; label: string }
  | { type: 'user-transcript'; id: string; text: string; at: number }
  | { type: 'user-speaking'; on: boolean }
  | { type: 'bot-speaking'; on: boolean }
  | { type: 'voice'; state: Voice }
  | { type: 'holding'; on: boolean }
  | { type: 'stop' }
  /** The engine answered the stop (or there was no engine to ask): "stopping" becomes "stopped". */
  | { type: 'stop-settled' }
  /** The engine took an awareness cue: Jarvis speaks first, and that reply is shown even after a Stop. */
  | { type: 'cue' }
  | { type: 'notice'; id: string; text: string; detail?: string; at: number }
  /** A line answered here without the AI (a quick command): the line and its answer, nothing sent anywhere. */
  | { type: 'local-turn'; id: string; text: string; reply: string; at: number }
  /** The classic work desk's report on a background job: a reply of its own, whatever the turn is doing. */
  | { type: 'desk-report'; id: string; text: string; at: number; stopped?: boolean }
  | { type: 'error'; id: string; text: string; detail?: string; fatal?: boolean; at: number }
  | { type: 'dismiss-problem' }
  | { type: 'load'; messages: Message[] }
  /** Live interpreter switched on / off (engine `jarvis-interpreter` on / off, or the call ended). */
  | { type: 'interpreter'; on: boolean }
  /** One translated line: shown as Jarvis's line, marked with the language it was spoken in. */
  | { type: 'interpreter-line'; id: string; text: string; to: 'bn' | 'en'; at: number }
  /** The engine made or changed a document (jarvis-document): its card goes on that tool's line. */
  | { type: 'file-made'; id: string; file: MadeFile; label: string; at: number }
  | { type: 'clear' };

/** The engine's document tools (jarvis_voice/documents.py): their line carries the file card. */
// + the picture tools (jarvis_voice/images.py, B6): their line carries the picture card.
const DOC_TOOLS = new Set(['make_word', 'make_spreadsheet', 'make_slides', 'add_to_document', 'make_image', 'edit_image']);

function patchMessage(messages: Message[], id: string, patch: Partial<Message>): Message[] {
  let found = false;
  const next = messages.map((m) => {
    if (m.id !== id) return m;
    found = true;
    return { ...m, ...patch };
  });
  return found ? next : messages;
}

/**
 * Close whatever is still streaming or running (turn over, stopped, or the line dropped).
 * `over`: the turn itself has ended, so a tool step still waiting for its result never got one. It closes
 * as failed, never as done (a new reply starting mid-turn passes false: the step's result may still come).
 */
function settle(messages: Message[], stopped = false, over = false, byStop = false): Message[] {
  return messages.map((m) => {
    if (!m.live) return m;
    if (m.role === 'assistant') return { ...m, live: false, ...(stopped ? { stopped: true } : null) };
    // Stop was pressed while this tool ran: whether it ended is not known yet, so it is not called failed.
    // Its own end follows (`tool-done` with `cut`, or its real result).
    if (m.role === 'tool' && byStop) return { ...m, live: false, cut: 'asked' };
    if (m.role === 'tool') return { ...m, live: false, ...(stopped || over ? { failed: true } : null) };
    return { ...m, live: false };
  });
}

/** A tool row without what an earlier Stop said about it (its real result is known now). */
function uncut(m: Message): Message {
  if (m.cut === undefined) return m;
  const next = { ...m };
  delete next.cut;
  return next;
}

/** Index of the first message of the current turn (just after the latest user message). */
function turnStart(messages: Message[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === 'user') return i + 1;
  return 0;
}

/** Did an assistant message of this turn (other than `exceptId`) already say this? */
function saidThisTurn(messages: Message[], text: string, exceptId?: string): boolean {
  for (let i = turnStart(messages); i < messages.length; i += 1) {
    const m = messages[i];
    if (m.role === 'assistant' && m.id !== exceptId && sameReply(m.text, text)) return true;
  }
  return false;
}

function endTurn(state: ChatState, stopped = false, byStop = false): ChatState {
  return { ...state, turn: 'idle', streamingId: null, thought: '', steps: closeSteps(state.steps), messages: settle(state.messages, stopped, true, byStop) };
}

/** "Stopping" is over: the state and its messages no longer say so. */
function unstop(state: ChatState): ChatState {
  if (!state.stopping && !state.messages.some((m) => m.stopping || m.cut === 'asked')) return state;
  return { ...state, stopping: false, messages: state.messages.map(withoutStopping) };
}

function withoutStopping(m: Message): Message {
  // A tool whose end never came back by the time the stop was answered: said as that, not as stopped.
  // Its end still changes the row when it arrives later.
  if (m.cut === 'asked') return { ...m, cut: 'unknown' };
  if (!m.stopping) return m;
  const next = { ...m };
  delete next.stopping;
  return next;
}

/** What ends "stopping" besides the engine's answer: the turn's end, a new turn, a failure, a lost line. */
const ENDS_STOPPING: ReadonlySet<ChatAction['type']> = new Set(['turn-idle', 'user-typed', 'user-transcript', 'error', 'disconnected', 'connect-failed', 'cue', 'clear', 'load']);

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  const next = reduce(state, action);
  if (next === state || !next.stopping) return next;
  return ENDS_STOPPING.has(action.type) || (action.type === 'engine' && next.connection !== state.connection) ? unstop(next) : next;
}

function reduce(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'engine': {
      const next = { ...state, engine: action.state, engineError: action.state === 'error' ? action.error || null : null };
      // The engine process went away under a live conversation: the line is gone too.
      if ((action.state === 'stopped' || action.state === 'error') && (state.connection === 'online' || state.connection === 'connecting')) {
        // A reply or step cut off by it is marked so (never left looking complete), and an error says what happened.
        const failed = action.state === 'error';
        return { ...endTurn(next, true), connection: failed ? 'error' : 'offline', voice: 'off', botSpeaking: false, userSpeaking: false, holding: false, ...(failed ? { problem: { title: t('error.engine'), detail: action.error || undefined } } : null) };
      }
      // Seen with no conversation under way too: say what went wrong, with a way to dismiss it.
      if (action.state === 'error' && state.engine !== 'error') return { ...next, problem: { title: t('error.engine'), detail: action.error || undefined } };
      return next;
    }

    case 'listen-mode':
      return { ...state, listenMode: action.mode };

    case 'connect-start':
      return { ...state, connection: 'starting', problem: null };

    case 'connect-webrtc':
      return { ...state, connection: 'connecting', agent: action.agent };

    case 'connected':
      return { ...state, connection: 'online', problem: null };

    case 'connect-failed':
      return {
        ...endTurn(state),
        connection: 'error',
        voice: 'off',
        holding: false,
        queue: [],
        problem: { title: action.title, detail: action.detail },
        interpreter: false,
      };

    case 'disconnected':
      return {
        ...endTurn(state),
        connection: state.connection === 'error' ? 'error' : 'offline',
        voice: 'off',
        holding: false,
        botSpeaking: false,
        userSpeaking: false,
        queue: [],
        interpreter: false,
      };

    case 'user-typed': {
      const text = action.text.trim();
      if (!text) return state;
      const message: Message = { id: action.id, role: 'user', text, via: 'typed', at: action.at };
      // A new message while the last reply still runs replaces it (the engine interrupts it too).
      const base = state.turn === 'idle' ? state : endTurn(state, true);
      return {
        ...base,
        steps: [],
        messages: [...base.messages, message],
        turn: 'waiting',
        muted: false,
        queue: state.connection === 'online' ? state.queue : [...state.queue, text],
      };
    }

    case 'queue-flushed':
      return { ...state, queue: [] };

    case 'reply-start': {
      if (state.muted) return state;
      // Agent brains open several replies per turn; each gets its own bubble.
      const message: Message = { id: action.id, role: 'assistant', text: '', live: true, at: action.at, ...(action.by ? { by: action.by } : null) };
      return { ...state, turn: 'replying', streamingId: action.id, messages: [...settle(state.messages.filter((m) => !(m.role === 'assistant' && m.live && !m.text))), message] };
    }

    case 'reply-text': {
      if (state.muted || !action.text) return state;
      if (!state.streamingId) {
        // Text without a start (some brains skip it): open a bubble now.
        const message: Message = { id: action.id, role: 'assistant', text: action.text, live: true, at: action.at };
        return { ...state, turn: 'replying', streamingId: action.id, messages: [...state.messages, message] };
      }
      const id = state.streamingId;
      return { ...state, turn: 'replying', messages: state.messages.map((m) => (m.id === id ? { ...m, text: m.text + action.text } : m)) };
    }

    case 'reply-end': {
      const id = state.streamingId;
      // An empty bubble (the brain opened a reply and said nothing) is dropped.
      // A repeat of a line already said this turn (brains often say the line they spoke before a
      // tool call once more after it) is dropped too.
      const messages = id
        ? state.messages.flatMap((m) => (m.id !== id ? [m] : displayText(m.text) && !saidThisTurn(state.messages, m.text, id) ? [{ ...m, live: false }] : []))
        : state.messages;
      const next = { ...state, streamingId: null, messages };
      // A plain brain's turn is over when its reply ends; an agent's continues until "idle".
      if (state.agent && !state.muted) return { ...next, turn: 'waiting' };
      return endTurn(next);
    }

    case 'bot-output': {
      // Fallback for engines that send only the aggregated output: used when no text streamed in.
      // While interpreting, the spoken translations come back this way too: they are shown as
      // interpreter lines instead (interpreter-line).
      if (state.muted || state.interpreter || !action.text.trim()) return state;
      const last = state.messages[state.messages.length - 1];
      if (last && last.role === 'assistant' && (last.live || last.text)) return state;
      // The aggregated copy of a line that already streamed in (it can arrive after a tool line, or
      // after a notice such as the voice switching: then it is one sentence of a longer reply).
      if (saidThisTurn(state.messages, action.text)) return state;
      for (let i = turnStart(state.messages); i < state.messages.length; i += 1) {
        const m = state.messages[i];
        if (m.role === 'assistant' && containsReply(m.text, action.text)) return state;
      }
      const message: Message = { id: action.id, role: 'assistant', text: action.text, at: action.at };
      return { ...state, messages: [...state.messages, message] };
    }

    case 'tool-start': {
      if (state.muted) return state;
      const turn = state.turn === 'idle' ? 'waiting' : state.turn;
      const step = action.tool ? { id: action.id, tool: action.tool, label: action.label, target: action.target || '', at: action.at, ...(action.screen ? { screen: true } : null) } : null;
      const index = state.messages.findIndex((m) => m.id === action.id);
      const known = state.steps.find((s) => s.id === action.id);
      // The same call announced again while it runs: still one row.
      if (index >= 0 && (known ? known.live : state.messages[index].live)) {
        return { ...state, steps: step ? startStep(state.steps, step) : state.steps, turn, messages: patchMessage(state.messages, action.id, { text: action.label, live: true }) };
      }
      // Every run is a row of its own (R3-AI-7): a run that failed is never taken over by the next run of
      // the same tool. The engine reports only calls that passed its gate, so a call it handed back first
      // ("say something first") and then ran arrives here once. An id that comes again after its run
      // finished is a new run: the finished row keeps its result under an id of its own.
      const message: Message = { id: action.id, role: 'tool', text: action.label, live: true, at: action.at, ...(action.tool ? { tool: action.tool } : null) };
      const before = index >= 0 ? state.messages.map((m, i) => (i === index ? { ...m, id: retiredId(state.messages.map((x) => x.id), action.id) } : m)) : state.messages;
      return { ...state, steps: step ? startStep(state.steps, step) : state.steps, turn, messages: [...before, message] };
    }

    case 'tool-done': {
      const ms = typeof action.ms === 'number' && action.ms >= 0 ? { ms: action.ms } : null;
      // Cut off by Stop: the row says what the stop did to it ("stopped", or "handed to the app"), not "did not finish".
      const cut = !action.ok && (action.cut === 'ended' || action.cut === 'handed') ? action.cut : null;
      return {
        ...state,
        steps: endStep(state.steps, action.id, action.ok, action.ms),
        messages: state.messages.map((m) => {
          if (m.id !== action.id) return m;
          // Its real result is already on the row (the page ran it to its end, or never started it): that stands.
          if (cut && (m.afterStop || m.cut === 'not-started')) return ms ? { ...m, ...ms } : m;
          return cut ? { ...m, live: false, failed: false, cut, ...ms } : { ...uncut(m), live: false, failed: !action.ok, ...ms };
        }),
      };
    }

    case 'stop-report': {
      // A run that had been handed to the app is known not to be ended by the stop; one the stop ends says so
      // when its own end arrives.
      const handed = new Set(action.running.filter((r) => r.cut === 'handed').map((r) => r.id));
      if (!handed.size || !state.messages.some((m) => handed.has(m.id) && (m.cut === 'asked' || m.cut === 'unknown'))) return state;
      return { ...state, messages: state.messages.map((m) => (handed.has(m.id) && (m.cut === 'asked' || m.cut === 'unknown') ? { ...m, cut: 'handed' } : m)) };
    }

    case 'tool-summary': {
      // A stopped turn shows nothing new, except the truth about a tool the stop touched: one that was running
      // and has finished (its real result), and one that was not started.
      if (state.muted && !action.stopped) return state;
      const memories = action.ok && action.memories && action.memories.length ? action.memories : null;
      // The engine's own activity line for this tool (latest one without a result yet).
      let index = -1;
      for (let i = state.messages.length - 1; i >= 0; i -= 1) {
        const m = state.messages[i];
        if (m.role === 'tool' && m.tool === action.tool && !m.detail) {
          index = i;
          break;
        }
      }
      // What the stop did to it: never started, or ran to its end after the stop (then the result is the real one).
      const stop: Partial<Message> | null = action.stopped === 'not-started' ? { cut: 'not-started' } : action.stopped === 'after' ? { afterStop: true } : null;
      const result: Partial<Message> = stop?.cut ? { failed: false } : action.ok ? { failed: false } : { failed: true, ...(action.reason ? { reason: action.reason } : null) };
      if (index >= 0) {
        const messages = state.messages.slice();
        const row = stop ? uncut(messages[index]) : messages[index];
        messages[index] = { ...row, detail: action.summary, ...(stop ? { live: false, ...result, ...stop } : action.ok ? null : result), ...(memories ? { memories } : null) };
        return { ...state, messages };
      }
      const message: Message = { id: action.id, role: 'tool', tool: action.tool, text: action.label, detail: action.summary, live: false, ...(stop ? { ...result, ...stop } : action.ok ? null : result), ...(memories ? { memories } : null), at: action.at };
      return { ...state, messages: [...state.messages, message] };
    }

    case 'turn-idle':
      return { ...endTurn(state), muted: false };

    case 'floor-quiet':
      // The brain chose not to answer (it heard someone else): the turn is over, nothing to show.
      return endTurn(state);

    case 'thinking':
      return state.turn === 'idle' ? state : { ...state, thought: action.text.slice(0, 280) };

    case 'background':
      return { ...state, background: { count: Math.max(0, action.count), label: action.label } };

    case 'user-transcript': {
      const text = action.text.trim();
      if (!text) return state;
      const message: Message = { id: action.id, role: 'user', text, via: 'voice', at: action.at };
      // Interpreting: the line goes to the translator, not the brain — no turn starts.
      if (state.interpreter) return { ...state, hearing: '', messages: [...state.messages, { ...message, interp: 'heard' }] };
      const base = state.turn === 'idle' ? state : endTurn(state, true);
      return { ...base, steps: [], hearing: '', messages: [...base.messages, message], turn: 'waiting', muted: false };
    }

    case 'user-interim':
      return state.voice === 'on' ? { ...state, hearing: action.text.replace(/\s+/g, ' ').trim().slice(0, 240) } : state;

    case 'user-speaking':
      return { ...state, userSpeaking: action.on };

    case 'bot-speaking':
      return { ...state, botSpeaking: action.on };

    case 'voice':
      // The interpreter needs the microphone: it ends when the microphone does.
      return { ...state, voice: action.state, ...(action.state === 'off' ? { userSpeaking: false, holding: false, hearing: '', interpreter: false } : null) };

    case 'holding':
      return { ...state, holding: action.on };

    case 'stop': {
      if (state.turn === 'idle' && !state.botSpeaking) return state;
      // Shown as "stopping" until the engine has answered the stop (`stop-settled`): the work may still
      // be running until then, and when the stop never reaches the engine an error line says so.
      const ended = endTurn(state, true, true);
      const cut = new Set(state.messages.filter((m) => m.live && m.role === 'assistant').map((m) => m.id));
      // The turn was stopped while no reply was being written (it waited for an answer to a question, or a
      // tool ran): its last finished line ("Give me a second.") carries the mark, so the turn does not read
      // as an ordinary, finished answer. A turn that is over, with only its voice still going, is not marked.
      if (!cut.size && state.turn !== 'idle') {
        for (let i = ended.messages.length - 1; i >= turnStart(ended.messages); i -= 1) {
          if (ended.messages[i].role !== 'assistant') continue;
          cut.add(ended.messages[i].id);
          break;
        }
        if (cut.size) return { ...ended, muted: true, botSpeaking: false, stopping: true, messages: ended.messages.map((m) => (cut.has(m.id) ? { ...m, stopped: true, stopping: true } : m)) };
      }
      return { ...ended, muted: true, botSpeaking: false, stopping: true, messages: cut.size ? ended.messages.map((m) => (cut.has(m.id) ? { ...m, stopping: true } : m)) : ended.messages };
    }

    case 'stop-settled':
      return unstop(state);

    case 'cue':
      return state.muted ? { ...state, muted: false } : state;

    case 'local-turn': {
      if (!action.text.trim() || !action.reply.trim()) return state;
      const asked: Message = { id: `${action.id}-q`, role: 'user', text: action.text.trim(), via: 'typed', at: action.at };
      const answered: Message = { id: `${action.id}-a`, role: 'assistant', text: action.reply, at: action.at };
      return { ...state, messages: [...state.messages, asked, answered] };
    }

    case 'notice':
      return { ...state, messages: [...state.messages, { id: action.id, role: 'notice', text: action.text, detail: action.detail, at: action.at }] };

    case 'desk-report': {
      if (!action.text.trim() || state.messages.some((m) => m.id === action.id)) return state;
      const message: Message = { id: action.id, role: 'assistant', text: action.text, at: action.at, ...(action.stopped ? { stopped: true } : null) };
      // A reply still streaming keeps the last place, so its text goes on landing in its own bubble.
      const live = state.streamingId ? state.messages.findIndex((m) => m.id === state.streamingId) : -1;
      const messages = live >= 0 ? [...state.messages.slice(0, live), message, ...state.messages.slice(live)] : [...state.messages, message];
      return { ...state, messages };
    }

    case 'error': {
      const message: Message = { id: action.id, role: 'error', text: action.text, detail: action.detail, at: action.at };
      const settled = settle(state.messages, false, true);
      const last = settled[settled.length - 1];
      // The same problem twice in a row (one per spoken sentence, say) is one line with the latest detail.
      const messages = last && last.role === 'error' && last.text === action.text ? [...settled.slice(0, -1), { ...last, detail: action.detail ?? last.detail }] : [...settled, message];
      const next = { ...endTurn(state), messages };
      return action.fatal ? { ...next, connection: 'error', voice: 'off', holding: false, botSpeaking: false, userSpeaking: false, hearing: '', problem: { title: action.text, detail: action.detail } } : next;
    }

    case 'dismiss-problem':
      return { ...state, problem: null, connection: state.connection === 'error' ? 'offline' : state.connection };

    case 'load':
      return { ...state, stopping: false, messages: action.messages.map((m) => ({ ...withoutStopping(m), live: false })), turn: 'idle', streamingId: null, muted: false, thought: '', steps: [], queue: [], hearing: '' };

    case 'interpreter':
      return state.interpreter === action.on ? state : { ...state, interpreter: action.on };

    case 'interpreter-line': {
      const text = action.text.trim();
      if (!text || state.messages.some((m) => m.id === action.id)) return state;
      return { ...state, messages: [...state.messages, { id: action.id, role: 'assistant', text, interp: action.to, at: action.at }] };
    }

    case 'file-made': {
      // Shown even after Stop: the file exists. One card per file and turn.
      const from = turnStart(state.messages);
      if (state.messages.slice(from).some((m) => m.file && m.file.path === action.file.path && m.file.action === action.file.action)) return state;
      for (let i = state.messages.length - 1; i >= from; i -= 1) {
        const m = state.messages[i];
        if (m.role === 'tool' && m.tool && DOC_TOOLS.has(m.tool) && !m.file) {
          const messages = state.messages.slice();
          messages[i] = { ...m, file: action.file };
          return { ...state, messages };
        }
      }
      const message: Message = { id: action.id, role: 'tool', text: action.label, live: false, file: action.file, at: action.at };
      return { ...state, messages: [...state.messages, message] };
    }

    case 'clear':
      return { ...state, messages: [], turn: 'idle', streamingId: null, muted: false, thought: '', queue: [] };

    default:
      return state;
  }
}

/** One word for what Jarvis is doing right now (the presence indicator). */
export type Presence = 'offline' | 'connecting' | 'ready' | 'listening' | 'hearing' | 'thinking' | 'working' | 'speaking' | 'error';

export function presenceOf(state: ChatState): Presence {
  if (state.connection === 'error') return 'error';
  if (state.connection === 'starting' || state.connection === 'connecting') return 'connecting';
  if (state.connection === 'offline') return state.turn === 'waiting' ? 'connecting' : 'offline';
  if (state.botSpeaking) return 'speaking';
  if (state.voice === 'on' && (state.userSpeaking || state.holding)) return 'hearing';
  if (state.turn === 'waiting') return state.messages.some((m) => m.role === 'tool' && m.live) ? 'working' : 'thinking';
  if (state.turn === 'replying') return 'thinking';
  if (state.voice === 'on') return 'listening';
  return 'ready';
}

/** The turns worth handing to a new session as history (the engine keeps at most the last 40). */
export function historyOf(messages: Message[], speaker = ''): { role: 'user' | 'assistant'; text: string }[] {
  const now = speaker.trim().toLowerCase();
  return messages
    // Interpreter lines were never the brain's conversation: they are not handed back to it.
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.interp && m.text.trim())
    // The characters share one conversation: a line another character said is marked with its name,
    // so the one in use knows who said it (and does not take it for its own words). It brings them up
    // only now and then (memory/context.js RULES, recast.ts greetCue).
    .map((m) => ({
      role: m.role as 'user' | 'assistant',
      text: m.role === 'assistant' && m.by && now && m.by.trim().toLowerCase() !== now ? `[${m.by} said:] ${m.text}` : m.text,
    }))
    .slice(-40);
}
