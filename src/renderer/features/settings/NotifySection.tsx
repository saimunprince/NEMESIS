import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { NotifySettings } from '../../types/ipc';
import { errorText } from './logic';
import { Group, LoadError, Loading, SaveStatus, Section, Toggle, useSaveState } from './ui';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const isSettings = (v: unknown): v is NotifySettings =>
  Boolean(v && typeof v === 'object' && (v as NotifySettings).quietHours && typeof (v as NotifySettings).quietHours.enabled === 'boolean');

/** Quiet hours and where alerts go (electron/services/notify-center.js). Applies at once. */
export function NotifySection({ ipc }: { ipc: IpcClient }) {
  const [settings, setSettings] = useState<NotifySettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const save = useSaveState();

  const load = useCallback(async () => {
    setLoadError(null);
    const result = await ipc.invoke('notify:get-settings');
    if (isSettings(result)) {
      setSettings(result);
      setStart(result.quietHours.start);
      setEnd(result.quietHours.end);
    } else setLoadError(errorText(result));
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const apply = async (partial: Record<string, unknown>) => {
    save.saving();
    const result = await ipc.invoke('notify:set-settings', partial as never);
    if (result && result.ok && isSettings(result.settings)) {
      setSettings(result.settings);
      setStart(result.settings.quietHours.start);
      setEnd(result.settings.quietHours.end);
      save.saved('Saved. Works right away.');
    } else save.failed(errorText(result));
  };

  const saveTimes = () => {
    if (!TIME.test(start) || !TIME.test(end)) {
      save.failed('Times are written like 22:00.');
      return;
    }
    void apply({ quietHours: { start, end } });
  };

  return (
    <Section id="nx-set-notify" title="Notifications" intro="When Jarvis may interrupt you, and where its alerts go.">
      {!settings && !loadError && <Loading what="notification settings" />}
      {loadError && !settings && <LoadError text={loadError} onRetry={() => void load()} />}
      {settings && (
        <>
          <Group title="Quiet hours" hint="During quiet hours alerts wait and arrive together when the quiet hours end.">
            <Toggle label="Quiet hours" checked={settings.quietHours.enabled} onChange={(on) => void apply({ quietHours: { enabled: on } })} disabled={save.busy} />
            <div className="nx-set-inline">
              <label className="nx-set-label" htmlFor="nx-quiet-start">
                From
              </label>
              <input id="nx-quiet-start" className="nx-input nx-input-time" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
              <label className="nx-set-label" htmlFor="nx-quiet-end">
                to
              </label>
              <input id="nx-quiet-end" className="nx-input nx-input-time" type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
              <button type="button" className="nx-btn nx-btn-small" onClick={saveTimes} disabled={save.busy || (start === settings.quietHours.start && end === settings.quietHours.end)}>
                Save times
              </button>
            </div>
          </Group>
          <Group title="Alerts">
            <Toggle label="Send alerts to my phone too" checked={settings.phoneAlerts} onChange={(on) => void apply({ phoneAlerts: on })} disabled={save.busy} hint="Needs a signed-in account and a linked phone." />
            <Toggle label="PC health alerts" checked={settings.hardwareAlerts} onChange={(on) => void apply({ hardwareAlerts: on })} disabled={save.busy} hint="Heat, disk space and memory." />
          </Group>
          <SaveStatus state={save.state} />
        </>
      )}
    </Section>
  );
}
