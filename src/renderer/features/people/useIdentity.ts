import { useCallback, useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { IdentityStatusRaw } from '../../types/ipc';
import { createIdentityWatch, createSampler, type IdentityWatch, type Sampler } from '../../services/identityWatch';
import { readIdentity, type IdentityStatus } from './logic';

/** The longest wait this page sets for a proof that runs out (the main process says when). */
const LONGEST_WAIT_MS = 24 * 60 * 60_000;
/** Read a moment after the proof's end, so the main process has passed it too (a first value). */
const AFTER_END_MS = 500;

/**
 * The People status, kept current: read once, then from every `identity:event` (state, changed)
 * and from the status that comes back with an answer. `null` while the first read is out.
 * Nothing here is made up: what is shown is what the main process last said. When the main
 * process says when a proof runs out, the status is read again just after that moment, so a proof
 * that ended by time is never shown as standing (the main process also sends an event then).
 */
export function useIdentity(ipc: IpcClient) {
  const [status, setStatus] = useState<IdentityStatus | null>(null);

  const refresh = useCallback(async () => {
    const raw = await ipc.invoke('identity:status');
    // A failed read (no bridge, refused) is "off".
    setStatus(readIdentity(raw && (raw as { ok?: boolean }).ok === false ? null : raw));
  }, [ipc]);

  const apply = useCallback((raw: IdentityStatusRaw | undefined) => {
    if (raw && typeof raw === 'object') setStatus(readIdentity(raw));
  }, []);

  useEffect(() => {
    void refresh();
    return ipc.on('identity:event', (event) => apply(event.status));
  }, [ipc, refresh, apply]);

  const until = status?.state.proofUntil ?? 0;
  useEffect(() => {
    if (!until) return undefined;
    const wait = until - Date.now();
    if (wait > LONGEST_WAIT_MS) return undefined;
    const timer = setTimeout(() => void refresh(), Math.max(0, wait) + AFTER_END_MS);
    return () => clearTimeout(timer);
  }, [until, refresh]);

  return { status, refresh, apply };
}

/**
 * Runs "who is here" (services/identityWatch.ts) for as long as the app shell is up. It looks only
 * while People is on, face and voice recognition is on, the camera switch is on (kept with the People set of this local account
 * by the main process: `status.watch`), someone has agreed to face recognition and has usable face
 * samples (`status.faceReady`: otherwise there is nobody to look for), and Jarvis is not locked.
 * When any of them goes off the main process is told the camera is off.
 */
export function useIdentityWatch(ipc: IpcClient, status: IdentityStatus | null, locked: boolean, /** Tests only. */ sampler?: Sampler): void {
  const watch = useRef<IdentityWatch | null>(null);

  useEffect(() => {
    const made = createIdentityWatch({ ipc, sampler: sampler ?? createSampler() });
    watch.current = made;
    return () => {
      watch.current = null;
      made.dispose();
    };
  }, [ipc, sampler]);

  const enabled = status?.enabled === true;
  const biometrics = status?.biometrics === true;
  const camera = status?.watch.camera === true && status.faceReady;
  const everySec = status?.watch.everySec ?? 20;
  useEffect(() => {
    watch.current?.update({ enabled, biometrics, camera, locked, everySec });
  }, [enabled, biometrics, camera, everySec, locked]);
}
