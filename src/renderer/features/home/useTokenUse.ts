import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { TokenPeriod } from '../../types/ipc';

/** How often Home reads the usage log again. A first value: the log grows by one line per brain turn. */
export const TOKEN_USE_REFRESH_MS = 60_000;

export interface TokenUse {
  today: TokenPeriod;
  month: TokenPeriod;
}

/**
 * Roamies plan R16: today's and this month's token use for Home (voice-beta:token-use, read from the
 * usage log by the main process). null while the setting is off, for a local brain, or when it
 * cannot be read: Home then shows nothing for it. `refresh` = anything that changes when a turn may
 * have ended (Home passes its turn count).
 */
export function useTokenUse(ipc: IpcClient | undefined, active = true, refresh: unknown = 0): TokenUse | null {
  const [use, setUse] = useState<TokenUse | null>(null);

  useEffect(() => {
    if (!ipc || !active) {
      setUse(null);
      return undefined;
    }
    let live = true;
    const read = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void ipc
        .invoke('voice-beta:token-use')
        .then((result) => {
          if (!live) return;
          setUse(result && result.ok === true && result.show === true ? { today: result.today, month: result.month } : null);
        })
        .catch(() => {
          if (live) setUse(null);
        });
    };
    read();
    const timer = setInterval(read, TOKEN_USE_REFRESH_MS);
    // A setting change or a finished turn: read again when the window comes back to the front.
    const onVisible = () => read();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      clearInterval(timer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ipc, active, refresh]);

  return use;
}
