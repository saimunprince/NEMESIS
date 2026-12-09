import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { getWebSafety, setWebSafety, type WebSafetySettings } from '../../services/webSafety';
import { Group, LoadError, Loading, SaveStatus, Toggle, useSaveState } from '../settings/ui';
import { wst } from './strings';

/** Settings → Safety: ask before important web actions, hide secrets from page reads (both on by default). */
export function WebSafetyGroup({ ipc }: { ipc: IpcClient }) {
  const save = useSaveState();
  const [settings, setSettings] = useState<WebSafetySettings | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    const s = await getWebSafety(ipc);
    if (s) setSettings(s);
    else setFailed(true);
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const change = async (patch: Partial<WebSafetySettings>) => {
    save.saving();
    const r = await setWebSafety(ipc, patch);
    if (r.ok) {
      setSettings(r.settings);
      save.saved(t('settings.savedNow'));
    } else save.failed(r.message || wst('ws.failed'));
  };

  return (
    <Group title={wst('ws.title')}>
      {!settings && !failed && <Loading />}
      {!settings && failed && <LoadError text={wst('ws.failed')} onRetry={() => void load()} />}
      {settings && (
        <>
          <Toggle
            label={wst('ws.ask')}
            checked={settings.askBeforeImportant}
            onChange={(on) => void change({ askBeforeImportant: on })}
            disabled={save.busy}
            hint={wst('ws.askHint')}
          />
          <Toggle
            label={wst('ws.redact')}
            checked={settings.redactPageText}
            onChange={(on) => void change({ redactPageText: on })}
            disabled={save.busy}
            hint={wst('ws.redactHint')}
          />
          <SaveStatus state={save.state} />
        </>
      )}
    </Group>
  );
}
