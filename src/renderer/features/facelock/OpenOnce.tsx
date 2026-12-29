import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { IpcClient } from '../../services/ipc';
import { LockScreen } from './LockScreen';
import { useFaceLock } from './useFaceLock';

/**
 * The app starts locked when Face Lock is on, and behind the lock the main process answers only the
 * lock screen's own channels (electron/services/held-channels.js). So nothing of the shell is mounted
 * until the app was open once: none of it asks for chats, memory or settings while locked and then
 * stays empty. Until then only the lock screen is drawn.
 *
 * A lock that closes later (Windows locked, the PC slept) leaves the shell where it is: it hides
 * itself and shows the lock screen (App.tsx, Shell), and what was on screen is there again after.
 */
export function OpenOnce({ ipc, children }: { ipc: IpcClient; children: ReactNode }) {
  const lock = useFaceLock(ipc);
  const unlocked = lock.status !== null && !lock.status.locked;
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (unlocked) setOpened(true);
  }, [unlocked]);
  if (opened || unlocked) return <>{children}</>;
  // `null` while the first read is out: a moment, and never the shell.
  return lock.status?.locked ? <LockScreen ipc={ipc} status={lock.status} onStatus={lock.apply} /> : null;
}
