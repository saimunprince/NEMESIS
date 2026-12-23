import type { IpcClient } from '../../services/ipc';
import { briefStep, saveBrief, type BriefRun } from '../../services/world/brief';
import { loadPicks, savePicks } from './picks';

/**
 * A brief still being written when the World page closes is not thrown away: it is followed here
 * until it ends, today's brief is kept (saveBrief), and a page that opens again takes the run back
 * (its steps so far) instead of starting "Writing your brief…" from the start. A run nobody takes
 * back is stopped after CARRY_MS, so a stuck brain is not left running.
 */
export const CARRY_MS = 10 * 60_000;

type Running = Extract<BriefRun, { phase: 'running' }>;
interface Carried { ipc: IpcClient; run: Running; off: () => void; timer: ReturnType<typeof setTimeout> }
let carried: Carried | null = null;

function drop(): void {
  const c = carried;
  carried = null;
  if (!c) return;
  clearTimeout(c.timer);
  try { c.off(); } catch { /* gone */ }
}

/** Follow `run` after the page closed. */
export function carryBrief(ipc: IpcClient, run: Running): void {
  drop();
  const off = ipc.on('voice-beta:world', (event) => {
    if (!carried || carried.run.run !== run.run) return;
    const next = briefStep(carried.run, event, Date.now());
    if (next === carried.run) return;
    if (next.phase === 'running') { carried.run = next; return; }
    if (next.phase === 'done') saveBrief(next.brief, next.at, next.memory);
    if (next.phase === 'failed') savePicks({ ...loadPicks(new Date()), failedAt: Date.now() });
    drop();
  });
  const timer = setTimeout(() => {
    if (carried?.run.run !== run.run) return;
    drop();
    void ipc.invoke('voice-beta:world-stop', { run: run.run });
  }, CARRY_MS);
  carried = { ipc, run, off, timer };
}

/** The run still being written for this client, without taking it (safe to call from a state initializer). */
export function carriedBrief(ipc: IpcClient): Running | null {
  return carried && carried.ipc === ipc ? carried.run : null;
}

/** The page takes the run back: it follows the run itself from now on. */
export function takeCarriedBrief(ipc: IpcClient): Running | null {
  if (!carried || carried.ipc !== ipc) return null;
  const run = carried.run;
  drop();
  return run;
}

/** The run ended before it could be followed (it failed to start): nothing to follow. */
export function dropCarriedBrief(runId: string): void {
  if (carried?.run.run === runId) drop();
}
