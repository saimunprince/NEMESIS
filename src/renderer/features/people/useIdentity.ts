import { useCallback, useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { IdentityStatusRaw } from '../../types/ipc';
import { createIdentityWatch, createSampler, useWatchSettings, type IdentityWatch, type Sampler } from '../../services/identityWatch';
import { readIdentity, type IdentityStatus } from './logic';

/**
 * The People status, kept current: read once, then from every `identity:event` (state, changed)
 * and from the status that comes back with an answer. `null` while the first read is out.
 * Nothing here is made up: what is shown is what the main process last said.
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

  return { status, refresh, apply };
}

/**
 * Runs "who is here" (services/identityWatch.ts) for as long as the app shell is up. It looks only
 * while People is on, face and voice recognition is on, the user's own camera switch is on and
 * Jarvis is not locked; when any of them goes off the main process is told the camera is off.
 */
export function useIdentityWatch(ipc: IpcClient, status: IdentityStatus | null, locked: boolean, /** Tests only. */ sampler?: Sampler): void {
  const settings = useWatchSettings();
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
  useEffect(() => {
    watch.current?.update({ enabled, biometrics, camera: settings.camera, locked, everySec: settings.everySec });
  }, [enabled, biometrics, settings.camera, settings.everySec, locked]);
}
