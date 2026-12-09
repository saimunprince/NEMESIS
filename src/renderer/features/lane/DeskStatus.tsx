import { useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { DeskJob, DeskReady } from '../../services/workDesk';
import { useDesk } from './useDesk';
import { deskError, lx } from './strings';

/** The work desk in one line: the running job, why it cannot run, or that it is ready. '' = nothing known yet. */
export function deskLine(jobs: readonly DeskJob[], ready: DeskReady): string {
  const job = jobs[0];
  if (job) return job.stopping ? lx('lane.deskStopping') : job.progress ? lx('lane.deskRunning', { label: job.progress }) : lx('lane.deskRunningPlain');
  if (ready.state === 'checking') return lx('lane.deskChecking');
  if (ready.state === 'blocked') return lx('lane.deskNotReady', { reason: deskError(ready.code) });
  if (ready.state === 'ready') return lx('lane.deskReady');
  return '';
}

/** The desk's state with a Stop button while a job runs. */
export function DeskStatus({ ipc }: { ipc?: IpcClient }) {
  const { desk, jobs, ready } = useDesk(ipc);
  const [stopping, setStopping] = useState(false);
  const line = deskLine(jobs, ready);
  if (!line) return null;
  const stop = async () => {
    setStopping(true);
    await desk.stop();
    setStopping(false);
  };
  return (
    <p className="nx-lane-status" role="status" data-state={jobs.length ? 'running' : ready.state}>
      <span>{line}</span>
      {jobs.length > 0 && (
        <button type="button" className="nx-btn nx-btn-small nx-btn-danger" disabled={stopping || jobs[0].stopping === true} onClick={() => void stop()}>
          {lx('lane.deskStop')}
        </button>
      )}
    </p>
  );
}
