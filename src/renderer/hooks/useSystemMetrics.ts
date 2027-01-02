import { useEffect, useState } from 'react';
import type { IpcClient } from '../services/ipc';
import type { SystemMetrics } from '../types/ipc';

export const METRICS_EVERY_MS = 2500;

/**
 * This PC's live numbers from the main process (`system:metrics`), asked every 2.5 s while the
 * page can be seen and not at all while it is hidden. `null` until the first answer; `error`
 * when main refused or failed, so the panel can say so instead of showing old numbers.
 */
export function useSystemMetrics(ipc: IpcClient, everyMs = METRICS_EVERY_MS): { metrics: SystemMetrics | null; error: string } {
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setInterval> | null = null;
    let asking = false;
    const ask = async () => {
      if (asking) return;
      asking = true;
      const res = await ipc.invoke('system:metrics');
      asking = false;
      if (!live) return;
      if (res && res.ok === true) {
        setMetrics(res);
        setError('');
      } else {
        setMetrics(null);
        setError((res && 'code' in res && res.code) || 'unavailable');
      }
    };
    // Minimised while the cockpit shows these readings (features/cockpit/useCockpitHome.ts): they go on.
    const unseen = () => document.visibilityState === 'hidden' && document.documentElement.dataset.look !== 'cockpit';
    const run = () => {
      if (timer) clearInterval(timer);
      timer = null;
      if (!unseen()) void ask();
      timer = setInterval(() => { if (!unseen()) void ask(); }, everyMs);
    };
    run();
    document.addEventListener('visibilitychange', run);
    return () => {
      live = false;
      if (timer) clearInterval(timer);
      document.removeEventListener('visibilitychange', run);
    };
  }, [ipc, everyMs]);

  return { metrics, error };
}
