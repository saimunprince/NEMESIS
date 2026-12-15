/**
 * What the AI core shows, derived from real state only. No I/O and no timers here: the chat
 * machine (state/chatMachine.ts) holds what the engine, the call and the user reported; this
 * file turns that, plus the open approval questions and the running background tasks, into
 *
 *   coreStateOf()    one state for the core visual (the most important thing happening)
 *   subsystemsOf()   every subsystem on its own, because several things happen at once
 *                    (Jarvis can speak while a background task runs and a question waits)
 *
 * Nothing is inferred from wording or guessed: "memory" and "vision" come from the name of the
 * tool that is running right now, "completed" from a tool that reported success in the turn
 * that just ended.
 */
import type { ChatState, Message } from './chatMachine';

/** 'offline' is standby: nothing is wrong, the line to the voice engine opens at the first message. It is shown as "Standby". */
export type CoreState =
  | 'offline'
  | 'starting'
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'memory'
  | 'vision'
  | 'tool'
  | 'speaking'
  | 'approval'
  | 'completed'
  | 'error';

export const CORE_STATES: readonly CoreState[] = ['offline', 'starting', 'idle', 'listening', 'transcribing', 'thinking', 'memory', 'vision', 'tool', 'speaking', 'approval', 'completed', 'error'];

/** How long the "completed" pulse stays before the core returns to rest. */
export const COMPLETED_MS = 1800;

export type ToolKind = 'memory' | 'vision' | 'tool';

const MEMORY_TOOLS = /^(recall|remember|forget|follow_up|past_research|memory_(recall|remember|forget))$/;
/** Tools that look at the screen or a page: the app's screenshot tool, the brain's screen tools, the browser's page reads. */
const VISION_TOOLS = /^(take_screenshot|screenshot|zoom|browse_(read|screenshot))$/;

/** Which subsystem a running tool belongs to, from its name. Unknown names are plain tools. */
export function toolKind(name: string | undefined): ToolKind {
  const short = String(name || '').replace(/^mcp__.+?__/, '');
  if (MEMORY_TOOLS.test(short)) return 'memory';
  // Every screen-control step (click, type, key...) also hands the brain a fresh picture of the screen.
  if (VISION_TOOLS.test(short) || /^mcp__computer__/.test(name ?? '')) return 'vision';
  return 'tool';
}

/**
 * Jarvis is working on the screen right now: a turn is running and its latest step was a screen
 * tool. The engine's own test (agent.py `on_screen`): there a line from the user steers that work
 * instead of being run as a quick command, typed or spoken (plan D7).
 */
export function onScreenWork(chat: Pick<ChatState, 'turn' | 'steps'>): boolean {
  return chat.turn !== 'idle' && chat.steps[chat.steps.length - 1]?.screen === true;
}

/** The tools running right now, oldest first. */
export function liveTools(messages: readonly Message[]): Message[] {
  return messages.filter((m) => m.role === 'tool' && m.live);
}

export interface CoreInputs {
  chat: ChatState;
  /** Open "may I do this?" questions (voice-beta:approve). */
  approvals: number;
  /** Until when the completed pulse shows (0 = none), and the clock to compare it with. */
  completedUntil?: number;
  now?: number;
}

/**
 * The one state the core shows. Order = what the user most needs to know:
 * a failure, then a question waiting for them, then what Jarvis is doing with voice and tools.
 */
export function coreStateOf({ chat, approvals, completedUntil = 0, now = 0 }: CoreInputs): CoreState {
  if (chat.connection === 'error' || chat.engine === 'error') return 'error';
  if (approvals > 0) return 'approval';
  if (chat.connection === 'starting' || chat.connection === 'connecting' || chat.engine === 'starting') return 'starting';
  if (chat.connection === 'offline') return chat.turn === 'waiting' ? 'starting' : 'offline';
  if (chat.botSpeaking) return 'speaking';
  if (chat.voice === 'on' && (chat.userSpeaking || chat.holding)) return 'transcribing';
  const tools = liveTools(chat.messages);
  if (tools.length) {
    const kinds = tools.map((m) => toolKind(m.tool));
    // Looking at the screen is the one the user must always see.
    if (kinds.includes('vision')) return 'vision';
    if (kinds.every((k) => k === 'memory')) return 'memory';
    return 'tool';
  }
  if (chat.turn !== 'idle') return 'thinking';
  if (completedUntil > now) return 'completed';
  if (chat.voice === 'on') return 'listening';
  return 'idle';
}

/**
 * Did a turn just end with verified work? True when the turn went from running to idle and a
 * tool of that turn finished without failing. A plain spoken or written answer does not pulse,
 * and neither does a turn the user stopped or one that ended in an error.
 */
export function turnCompleted(before: ChatState, after: ChatState): boolean {
  if (before.turn === 'idle' || after.turn !== 'idle') return false;
  if (after.connection === 'error') return false;
  let lastUser = -1;
  after.messages.forEach((m, i) => {
    if (m.role === 'user') lastUser = i;
  });
  const turn = after.messages.slice(lastUser + 1);
  if (turn.some((m) => m.role === 'error' || m.stopped)) return false;
  return turn.some((m) => m.role === 'tool' && !m.live && !m.failed);
}

export interface Subsystems {
  /** The microphone: not in the call, in the call and open, or the user is speaking now. */
  mic: 'off' | 'open' | 'hearing';
  /** Jarvis's voice is playing. */
  speaking: boolean;
  /** A model request is in flight (the turn is not idle). */
  brain: 'idle' | 'thinking';
  /** The running tools' own lines, as the engine labelled them. */
  tools: string[];
  memory: boolean;
  /** A tool is reading the screen or a page right now. */
  vision: boolean;
  /** Background jobs the brain reports for this conversation. */
  background: number;
  approvals: number;
  /** The voice engine process. */
  engine: ChatState['engine'];
  /** The call to the engine. */
  line: ChatState['connection'];
}

export function subsystemsOf(chat: ChatState, approvals: number): Subsystems {
  const tools = liveTools(chat.messages);
  const kinds = tools.map((m) => toolKind(m.tool));
  return {
    mic: chat.voice !== 'on' ? 'off' : chat.userSpeaking || chat.holding ? 'hearing' : 'open',
    speaking: chat.botSpeaking,
    brain: chat.turn === 'idle' ? 'idle' : 'thinking',
    tools: tools.map((m) => m.text).filter(Boolean),
    memory: kinds.includes('memory'),
    vision: kinds.includes('vision'),
    background: Math.max(0, chat.background.count),
    approvals: Math.max(0, approvals),
    engine: chat.engine,
    line: chat.connection,
  };
}
