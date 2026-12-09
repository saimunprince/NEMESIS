import type { ChatAction } from '../../state/chatMachine';
import type { IpcClient } from '../../services/ipc';
import { onRoutineEvent, type RoutineEvent } from '../../services/routines';
import { routineError, rx } from './strings';

/** A routine's result → the chat message it becomes (Markdown). */
export function routineMessage(e: Extract<RoutineEvent, { type: 'result' }>): string {
  const failed = e.status === 'error' || e.status === 'skipped';
  const head = failed ? rx('routines.chatFailed', { name: e.name }) : e.kind === 'watch' ? rx('routines.chatChanged', { name: e.name }) : rx('routines.chatResult', { name: e.name });
  const body = failed ? (e.error === 'daily_limit' ? routineError('daily_limit') : e.text || routineError(e.error)) : e.text;
  return [`**${head}**`, body, e.note ? `_${e.note}_` : ''].filter(Boolean).join('\n\n');
}

/**
 * Put routine results into the conversation (only routines whose delivery includes the chat:
 * main sends the event only for those). Returns the way to stop.
 */
export function attachRoutineChat({ ipc, dispatch, newId, now = () => Date.now() }: { ipc: IpcClient; dispatch: (a: ChatAction) => void; newId: () => string; now?: () => number }): () => void {
  return onRoutineEvent(ipc, (e) => {
    if (e.type !== 'result') return;
    dispatch({ type: 'desk-report', id: newId(), text: routineMessage(e), at: now() });
  });
}
