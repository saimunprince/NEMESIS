import { TimeField } from '../../components/DateTimeFields';
import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { LearnedQuiet, NotifySettings } from '../../types/ipc';
import { errorText } from './logic';
import { Group, LoadError, Loading, SaveStatus, Section, Toggle, useSaveState } from './ui';
import { QuietGroups } from '../proactive/QuietGroups';
import { refreshProactive } from '../../services/proactive';
import { NotifReaderGroup } from '../notifreader/NotifReaderGroup';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const isSettings = (v: unknown): v is NotifySettings =>
  Boolean(v && typeof v === 'object' && (v as NotifySettings).quietHours && typeof (v as NotifySettings).quietHours.enabled === 'boolean');

/** Quiet hours and where alerts go (electron/services/notify-center.js). Applies at once. */
export function NotifySection({ ipc }: { ipc: IpcClient }) {
  const [settings, setSettings] = useState<NotifySettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [learned, setLearned] = useState<LearnedQuiet | null>(null);
  const save = useSaveState();

  // When the user really sleeps, from their own message times. A suggestion only: nothing changes until they press the button.
  const loadLearned = useCallback(async () => {
    const result = await ipc.invoke('notify:learned-quiet');
    setLearned(result && typeof result === 'object' && 'ok' in result ? (result as LearnedQuiet) : null);
  }, [ipc]);

  useEffect(() => {
    void loadLearned();
  }, [loadLearned]);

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
      // Times being typed stay as typed unless this save was the times themselves.
      if ('quietHours' in partial && partial.quietHours && typeof partial.quietHours === 'object' && 'start' in partial.quietHours) {
        setStart(result.settings.quietHours.start);
        setEnd(result.settings.quietHours.end);
      }
      save.saved(t('settings.savedNow'));
      // Quiet hours changed: "Quiet for a while" says the new truth at once.
      void refreshProactive(ipc);
      if ('quietHours' in partial) void loadLearned();
    } else save.failed(errorText(result));
  };

  const saveTimes = () => {
    if (!TIME.test(start) || !TIME.test(end)) {
      save.failed(t('notify.timeFormat'));
      return;
    }
    void apply({ quietHours: { start, end } });
  };

  return (
    <Section id="nx-set-notify" title={t('notify.title')} intro={t('notify.intro')}>
      {!settings && !loadError && <Loading what={t('load.notify')} />}
      {loadError && !settings && <LoadError text={loadError} onRetry={() => void load()} />}
      {settings && (
        <>
          <Group title={t('notify.quiet')} hint={t('notify.quietHint')}>
            <Toggle label={t('notify.quiet')} checked={settings.quietHours.enabled} onChange={(on) => void apply({ quietHours: { enabled: on } })} disabled={save.busy} />
            <div className="nx-set-inline">
              <label className="nx-set-label" htmlFor="nx-quiet-start">
                {t('notify.from')}
              </label>
              <TimeField id="nx-quiet-start" value={start} onChange={setStart} />
              <label className="nx-set-label" htmlFor="nx-quiet-end">
                {t('notify.to')}
              </label>
              <TimeField id="nx-quiet-end" value={end} onChange={setEnd} />
              <button type="button" className="nx-btn nx-btn-small" onClick={saveTimes} disabled={save.busy || (start === settings.quietHours.start && end === settings.quietHours.end)}>
                {t('notify.saveTimes')}
              </button>
            </div>
            {learned?.ok && !learned.matches && (
              <div className="nx-set-inline" data-learned-quiet>
                <p className="nx-set-hint">{t('notify.learned', { start: learned.start, end: learned.end, nights: String(learned.nights), days: String(learned.days) })}</p>
                <button
                  type="button"
                  className="nx-btn nx-btn-small"
                  onClick={() => {
                    setStart(learned.start);
                    setEnd(learned.end);
                    void apply({ quietHours: { enabled: true, start: learned.start, end: learned.end } });
                  }}
                  disabled={save.busy}
                >
                  {t('notify.useLearned')}
                </button>
              </div>
            )}
            {learned?.ok && learned.matches && <p className="nx-set-hint" data-learned-quiet>{t('notify.learnedMatches', { nights: String(learned.nights) })}</p>}
          </Group>
          <QuietGroups ipc={ipc} />
          <Group title={t('notify.alerts')}>
            <Toggle label={t('notify.phone')} checked={settings.phoneAlerts} onChange={(on) => void apply({ phoneAlerts: on })} disabled={save.busy} hint={t('notify.phoneHint')} />
            <Toggle label={t('notify.health')} checked={settings.hardwareAlerts} onChange={(on) => void apply({ hardwareAlerts: on })} disabled={save.busy} hint={t('notify.healthHint')} />
          </Group>
          <SaveStatus state={save.state} />
        </>
      )}
      {/* "What did I miss?": reading the Windows notification centre (B10), off by default. */}
      <NotifReaderGroup ipc={ipc} />
    </Section>
  );
}
