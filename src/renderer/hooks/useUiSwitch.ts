import { useCallback, useState } from 'react';
import { ipc as sharedIpc, type IpcClient } from '../services/ipc';
import type { UiChoice } from '../types/ipc';

/** `ui:set` (electron/main.js): saves the choice and reloads the main window with that interface. */
export function useUiSwitch(client?: IpcClient) {
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const switchTo = useCallback(
    async (ui: UiChoice) => {
      setSwitching(true);
      setError(null);
      const result = await (client ?? sharedIpc()).invoke('ui:set', { ui });
      if (!result.ok) {
        setSwitching(false);
        setError(result.message || result.code || 'unknown');
      }
      // On success the main process reloads the window; nothing more to do here.
    },
    [client],
  );

  return { switching, error, switchTo };
}
