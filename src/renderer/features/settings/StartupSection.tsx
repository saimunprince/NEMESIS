import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { StartupState } from '../../types/ipc';
import { errorText } from './logic';
import { Group, LoadError, Loading, SaveStatus, Section, Toggle, useSaveState } from './ui';

const isState = (v: unknown): v is StartupState => Boolean(v && typeof v === 'object' && typeof (v as StartupState).supported === 'boolean');

/** Start with Windows (electron/services/launch-at-login.js). */
export function StartupSection({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<StartupState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const save = useSaveState();

  const load = useCallback(async () => {
    setLoadError(null);
    const result = await ipc.invoke('startup:get-state');
    if (isState(result)) setState(result);
    else setLoadError(errorText(result));
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const set = async (on: boolean) => {
    save.saving();
    const result = await ipc.invoke('startup:set-enabled', on);
    if (result && isState(result.state)) setState(result.state);
    if (result && result.ok) save.saved(result.state?.dev ? 'Saved for this development copy (Windows itself is not changed).' : 'Saved.');
    else save.failed(errorText(result));
  };

  return (
    <Section id="nx-set-startup" title="Startup" intro="Whether Jarvis is ready when you sign in to Windows.">
      {!state && !loadError && <Loading />}
      {loadError && !state && <LoadError text={loadError} onRetry={() => void load()} />}
      {state && !state.supported && <p className="nx-set-empty">Starting with the system is not supported here.</p>}
      {state && state.supported && (
        <Group>
          <Toggle
            label="Start Jarvis with Windows"
            checked={state.enabled}
            onChange={(on) => void set(on)}
            disabled={save.busy}
            hint="Jarvis starts quietly in the background when you sign in."
          />
          {state.blockedBySystem && <p className="nx-set-hint" data-kind="error">Windows has switched this off (Task Manager → Startup apps). Switch it on there, or here again.</p>}
          {state.error === 'read' && <p className="nx-set-hint" data-kind="error">Windows did not say whether Jarvis starts with it.</p>}
          <SaveStatus state={save.state} />
        </Group>
      )}
    </Section>
  );
}
