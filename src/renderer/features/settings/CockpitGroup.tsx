import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { CockpitLinkStatus } from '../../types/ipc';
import { Group, Toggle } from './ui';
import { cockpit } from './cockpitStrings';

const REFRESH_MS = 2000;

/**
 * Settings → Interface → Cockpit link (electron/services/cockpit-link). Off by default. The address with its
 * code goes from main straight to the clipboard; this page never holds it.
 */
export function CockpitGroup({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<CockpitLinkStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const take = useCallback((r: unknown): boolean => {
    const s = r as CockpitLinkStatus | null;
    if (!s || s.ok !== true) return false;
    setState(s);
    return true;
  }, []);

  useEffect(() => {
    let alive = true;
    const read = () => void ipc.invoke('cockpit-link:get').then((r) => { if (alive) take(r); }, () => undefined);
    read();
    const timer = setInterval(read, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [ipc, take]);

  if (!state) return null;

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setNote('');
    const said = await work().catch(() => cockpit('failed'));
    setNote(said);
    setBusy(false);
  };
  const refused = (r: unknown) => cockpit((r as { code?: string } | null)?.code === 'locked' ? 'locked' : 'failed');

  return (
    <Group title={cockpit('title')} hint={note || undefined}>
      <Toggle
        label={cockpit('label')}
        checked={state.on}
        disabled={busy}
        hint={cockpit('hint')}
        onChange={(on) => void run(async () => { const r = await ipc.invoke('cockpit-link:set', { on }); return take(r) ? '' : refused(r); })}
      />
      {state.on && (
        <div>
          <p role="status" className="nx-micro">
            {!state.running ? cockpit('notRunning') : state.connected ? cockpit('connected') : cockpit('waiting')}
          </p>
          <button type="button" className="nx-btn nx-btn-small nx-btn-primary" disabled={busy || !state.running} onClick={() => void run(async () => { const r = await ipc.invoke('cockpit-link:copy'); return r && r.ok === true ? cockpit('copied') : refused(r); })}>
            {cockpit('copy')}
          </button>{' '}
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" disabled={busy} onClick={() => void run(async () => { const r = await ipc.invoke('cockpit-link:renew'); return take(r) ? cockpit('renewed') : refused(r); })}>
            {cockpit('renew')}
          </button>
        </div>
      )}
    </Group>
  );
}
