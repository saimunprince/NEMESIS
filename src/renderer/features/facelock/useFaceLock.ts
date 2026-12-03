import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { FaceLockStatusRaw } from '../../types/ipc';
import { readStatus, type FaceLockStatus } from './logic';

/**
 * The Face Lock status, kept current: read once, then from every `facelock:event` (locked,
 * unlocked, changed) and from the status that comes back with each answer.
 * `null` while the first read is out.
 */
export function useFaceLock(ipc: IpcClient) {
  const [status, setStatus] = useState<FaceLockStatus | null>(null);

  const refresh = useCallback(async () => {
    const raw = await ipc.invoke('facelock:status');
    // A failed read (no bridge, refused) is "off": the page must never lock itself by mistake.
    setStatus(readStatus(raw && (raw as { ok?: boolean }).ok === false ? null : raw));
  }, [ipc]);

  const apply = useCallback((raw: FaceLockStatusRaw | undefined) => {
    if (raw && typeof raw === 'object') setStatus(readStatus(raw));
  }, []);

  useEffect(() => {
    void refresh();
    return ipc.on('facelock:event', (event) => apply(event.status));
  }, [ipc, refresh, apply]);

  return { status, refresh, apply };
}
