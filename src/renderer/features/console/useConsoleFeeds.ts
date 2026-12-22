import { useEffect } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { ConsoleStore } from '../../services/consoleLog';
import { readAsk } from '../approval/logic';

/** How often Status → Problems is read while the Console is on screen. */
export const PROBLEM_POLL_MS = 4000;

/**
 * The Console's feeds that are not conversation actions:
 *   - the approval questions the engine asks (`voice-beta:approve`, the same events the approval
 *     banner answers) and their closing;
 *   - the Problems main records (`problems:list`, read every few seconds while the Console is on
 *     screen, and once when it opens; entries recorded meanwhile still show, at their own time).
 * Both are existing channels: no IPC of its own.
 */
export function useConsoleFeeds(ipc: IpcClient, store: ConsoleStore, active: boolean): void {
  useEffect(() => {
    const offAsk = ipc.on('voice-beta:approve', (raw) => {
      const ask = readAsk(raw, Date.now());
      if (ask) store.recordApproval(ask.summary);
    });
    const offClosed = ipc.on('voice-beta:approve-closed', () => store.recordApprovalClosed());
    return () => {
      offAsk();
      offClosed();
    };
  }, [ipc, store]);

  useEffect(() => {
    if (!active || !ipc.available) return;
    let stopped = false;
    let since = store.since;
    const read = async () => {
      const asked = Date.now();
      const res = await ipc.invoke('problems:list', { since });
      if (stopped || !res || res.ok !== true) return;
      for (const item of res.items) store.recordProblem(item);
      // A little overlap: an entry counted again in between still shows (the store drops repeats).
      since = Math.max(store.since, asked - PROBLEM_POLL_MS);
    };
    void read();
    const timer = setInterval(() => void read(), PROBLEM_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [ipc, store, active]);
}
