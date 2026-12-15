import { useSyncExternalStore } from 'react';

/**
 * Live interpreter mode (Bangla <-> English), as the rest of the page sees it.
 *
 * The voice session (services/voiceSession.ts) owns the mode: it asks the engine to switch it on
 * or off (`/beta/interpreter`), and it attaches itself here as the controller. Buttons, the privacy
 * strip and the brain's `interpreter_mode` tool read and switch it through this one store, so the
 * "Interpreter on" flag can never disagree with what the engine is doing.
 *
 *   on       the engine confirmed the mode is on
 *   busy     a switch is under way (the microphone may be opening)
 *   problem  why the last switch-on did not happen ('' = none)
 */

export type InterpreterProblem = '' | 'locked' | 'mic' | 'offline' | 'ptt' | 'no_translator' | 'classic' | 'failed';

export interface InterpreterState {
  on: boolean;
  busy: boolean;
  problem: InterpreterProblem;
}

export interface InterpreterController {
  setInterpreter(on: boolean): Promise<{ ok: boolean; on: boolean; problem?: InterpreterProblem }>;
}

let state: InterpreterState = Object.freeze({ on: false, busy: false, problem: '' });
let controller: InterpreterController | null = null;
const listeners = new Set<() => void>();

function set(patch: Partial<InterpreterState>): void {
  const next = { ...state, ...patch };
  if (next.on === state.on && next.busy === state.busy && next.problem === state.problem) return;
  state = Object.freeze(next);
  listeners.forEach((fn) => fn());
}

export function interpreterState(): InterpreterState {
  return state;
}

/** The voice session reports what the engine said (on / off). */
export function reportInterpreter(on: boolean): void {
  set({ on, ...(on ? { problem: '' as const } : null) });
}

/** The voice session that can switch the mode (null when it goes away). */
export function attachInterpreter(next: InterpreterController | null): void {
  controller = next;
  if (!next) set({ on: false, busy: false });
}

/** Switch the mode on or off. Never throws; `problem` says why it did not go on. */
export async function switchInterpreter(on: boolean): Promise<{ ok: boolean; on: boolean; problem?: InterpreterProblem }> {
  if (!controller) {
    if (on) set({ problem: 'offline' });
    return on ? { ok: false, on: false, problem: 'offline' } : { ok: true, on: false };
  }
  if (state.busy) return { ok: false, on: state.on, problem: 'failed' };
  set({ busy: true, problem: '' });
  try {
    const result = await controller.setInterpreter(on);
    set({ busy: false, on: result.on, problem: result.ok ? '' : result.problem || 'failed' });
    return result;
  } catch {
    set({ busy: false, problem: 'failed' });
    return { ok: false, on: state.on, problem: 'failed' };
  }
}

// The engine's own words for "switch the interpreter off" (jarvis-voice interpreter.py `_STOP`), so a
// typed line ends the mode as the same spoken line does (plan D7). Short and explicit: a sentence
// that only mentions translation is not one.
const STOP = new RegExp(
  '^\\s*(?:(?:jarvis|জার্ভিস)[\\s,!.]*)?(?:' +
    '(?:please\\s+)?(?:stop|end|turn\\s+off|switch\\s+off)\\s+(?:the\\s+)?(?:translating|translation|translator|interpreting|interpreter(?:\\s+mode)?)' +
    '|(?:interpreter|translation|translator)(?:\\s+mode)?\\s+(?:off|stop)' +
    '|অনুবাদ\\s*(?:বন্ধ|থামাও|থামান)(?:\\s*(?:করো|করুন|কর))?' +
    '|anubad\\s+(?:bondho|bonddho|thamao)(?:\\s+(?:koro|korun))?' +
    ')[\\s.!।]*$',
  'i',
);

/** The line asks to switch the interpreter off. */
export function wantsInterpreterStop(text: string): boolean {
  return STOP.test(String(text ?? ''));
}

/**
 * A typed line while the interpreter is on: "stop translating" switches it off here, as the spoken
 * line does in the engine (where the brain is not listening). True = it was that line.
 */
export function stopInterpreterIfAsked(text: string): boolean {
  if (!state.on || !wantsInterpreterStop(text)) return false;
  void switchInterpreter(false);
  return true;
}

export function subscribeInterpreter(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useInterpreter(): InterpreterState {
  return useSyncExternalStore(subscribeInterpreter, interpreterState, interpreterState);
}

/** Tests only. */
export function resetInterpreterForTests(): void {
  controller = null;
  state = Object.freeze({ on: false, busy: false, problem: '' });
  listeners.forEach((fn) => fn());
}
