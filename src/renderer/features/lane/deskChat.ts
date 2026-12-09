import type { ChatAction } from '../../state/chatMachine';
import type { IpcClient } from '../../services/ipc';
import type { DeskEvent, WorkDesk } from '../../services/workDesk';
import { deskError, lx } from './strings';

/**
 * The classic lane in the conversation: a typed line becomes a job on the work desk, and the
 * desk's report comes back as a reply. The job runs in the background, so the turn ends as soon as
 * the desk has taken it; steps show under Background work and on the home screen.
 */
export interface DeskChat {
  send(text: string): Promise<void>;
  /** Start putting the desk's reports into the conversation; returns the way to stop. */
  attach(): () => void;
}

interface Options {
  desk: WorkDesk;
  ipc: IpcClient;
  dispatch: (action: ChatAction) => void;
  newId: () => string;
  now?: () => number;
}

/** The name the user gave in their profile ('' when there is none): the desk's brain addresses them by it. */
async function userName(ipc: IpcClient): Promise<string> {
  const profile = await ipc.invoke('load-user-profile');
  const p = (profile && typeof profile === 'object' ? profile : {}) as { name?: unknown; ok?: unknown };
  return p.ok !== false && typeof p.name === 'string' ? p.name.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
}

export function createDeskChat({ desk, ipc, dispatch, newId, now = () => Date.now() }: Options): DeskChat {
  const notice = (text: string, detail?: string) => dispatch({ type: 'notice', id: newId(), text, ...(detail ? { detail } : null), at: now() });

  const onEvent = (event: DeskEvent) => {
    if (event.kind !== 'done') return;
    const id = `desk-${event.task}`;
    if (event.status === 'completed') {
      dispatch({ type: 'desk-report', id, text: event.report || lx('lane.deskNoReport'), at: now() });
    } else if (event.status === 'stopped') {
      if (event.report) dispatch({ type: 'desk-report', id, text: event.report, at: now(), stopped: true });
      notice(event.steps > 0 ? lx('lane.deskStopped') : lx('lane.deskStoppedEarly'));
    } else {
      // What it managed to write before failing is still worth reading.
      if (event.report) dispatch({ type: 'desk-report', id, text: event.report, at: now() });
      notice(lx('lane.deskFailed'), event.error || undefined);
    }
  };

  return {
    async send(text) {
      const clean = text.trim();
      if (!clean) return;
      dispatch({ type: 'user-typed', id: newId(), text: clean, at: now() });
      // Nothing waits for the voice line here: the job goes straight to the desk.
      dispatch({ type: 'queue-flushed' });
      const name = await userName(ipc);
      const result = await desk.start(clean, name);
      if (!result.ok) {
        dispatch({ type: 'error', id: newId(), text: deskError(result.code), detail: result.message || undefined, at: now() });
        return;
      }
      notice(result.duplicate ? lx('lane.deskDuplicate') : result.joined ? lx('lane.deskJoined') : lx('lane.deskStarted'));
      dispatch({ type: 'turn-idle' });
    },
    attach() {
      return desk.onEvent(onEvent);
    },
  };
}
