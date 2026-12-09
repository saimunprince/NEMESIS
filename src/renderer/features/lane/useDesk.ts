import { useContext, useSyncExternalStore } from 'react';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';
import { deskFor, type DeskJob, type DeskReady, type WorkDesk } from '../../services/workDesk';

/** The page's work desk with its open jobs and readiness, kept current. */
export function useDesk(client?: IpcClient): { desk: WorkDesk; jobs: DeskJob[]; ready: DeskReady; ipc: IpcClient } {
  const deps = useContext(SessionDepsContext);
  const ipc = client ?? deps.ipc ?? sharedIpc();
  const desk = deskFor(ipc);
  const jobs = useSyncExternalStore(desk.subscribe, desk.jobs);
  const ready = useSyncExternalStore(desk.subscribe, desk.readiness);
  return { desk, jobs, ready, ipc };
}
