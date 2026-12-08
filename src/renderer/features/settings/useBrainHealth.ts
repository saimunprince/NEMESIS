import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { BrainHealth } from '../../types/ipc';
import { latestBrainHealth, onBrainHealth } from '../../services/brainHealth';

/**
 * The engine's provider health: what it answers now (`voice-beta:usage`), then every
 * `voice-beta:brain-health` event after that. null while nothing has reported.
 */
export function useBrainHealth(ipc: IpcClient, active = true): BrainHealth | null {
  const [health, setHealth] = useState<BrainHealth | null>(() => latestBrainHealth()?.health ?? null);

  useEffect(() => {
    if (!active) return undefined;
    let live = true;
    const cached = latestBrainHealth();
    if (cached) setHealth(cached.health);
    void ipc.invoke('voice-beta:usage', { days: 1 }).then((u) => {
      if (live && u && u.ok === true && u.health && typeof u.health === 'object') setHealth(u.health);
    });
    const off = onBrainHealth(() => {
      const next = latestBrainHealth();
      if (live && next) setHealth(next.health);
    });
    return () => {
      live = false;
      off();
    };
  }, [ipc, active]);

  return health;
}
