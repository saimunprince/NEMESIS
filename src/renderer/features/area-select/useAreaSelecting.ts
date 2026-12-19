import { useEffect, useState } from 'react';
import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';

/**
 * Plan R2: true while the area selection window is open (electron/services/area-select.js sends
 * `ask-area:state`). The privacy strip lights its screen flag for it: a picture of the screen is
 * on the screen and a part of it may be sent.
 */
export function useAreaSelecting(client?: IpcClient): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const ipc = client ?? sharedIpc();
    let live = true;
    const off = ipc.on('ask-area:state', (s) => {
      if (live) setOpen(s.open === true);
    });
    void ipc.invoke('ask-area:get').then((r) => {
      if (live && r && r.ok && 'open' in r) setOpen(r.open === true);
    });
    return () => {
      live = false;
      off();
    };
  }, [client]);
  return open;
}
