import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { StartupState } from '../../types/ipc';
import { errorText, tx } from './logic';
import '../../styles/settings-extra.css';
import { Group, LoadError, Loading, SaveStatus, Section, Toggle, useSaveState } from './ui';
import { CommandLineGroup } from './CommandLineGroup';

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
    if (result && result.ok) save.saved(result.state?.dev ? t('startup.savedDev') : t('common.saved'));
    else save.failed(errorText(result));
  };

  return (
    <Section id="nx-set-startup" title={t('startup.title')} intro={t('startup.intro')}>
      {!state && !loadError && <Loading />}
      {loadError && !state && <LoadError text={loadError} onRetry={() => void load()} />}
      {state && !state.supported && <p className="nx-set-empty">{t('startup.unsupported')}</p>}
      {state && state.supported && (
        <Group>
          <Toggle
            label={t('startup.label')}
            checked={state.enabled}
            onChange={(on) => void set(on)}
            disabled={save.busy}
            hint={t('startup.hint')}
          />
          {state.blockedBySystem && <p className="nx-set-hint" data-kind="error">{t('startup.blocked')}</p>}
          {state.error === 'read' && <p className="nx-set-hint" data-kind="error">{t('startup.readError')}</p>}
          <SaveStatus state={save.state} />
          <ul className="nx-set-notes" aria-label={tx('startup.notes')}>
            <li>{tx('startup.note1')}</li>
            <li>{tx('startup.note2')}</li>
            <li>{tx('startup.note3')}</li>
          </ul>
        </Group>
      )}
      <CommandLineGroup ipc={ipc} />
    </Section>
  );
}
