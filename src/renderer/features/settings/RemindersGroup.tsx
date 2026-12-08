import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { Reminder } from '../../types/ipc';
import { Group, LoadError, Loading } from './ui';

/** The reminders the engine has set (read only: they are made and removed by talking to Jarvis). */
export function RemindersGroup({ ipc }: { ipc: IpcClient }) {
  const [items, setItems] = useState<Reminder[] | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setError(false);
    const result = await ipc.invoke('voice-beta:reminders');
    if (result && result.ok === true && Array.isArray(result.items)) setItems(result.items.filter((r) => r && typeof r.id === 'string' && typeof r.prompt === 'string'));
    else setError(true);
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Group title={t('remind.title')} hint={t('remind.hint')}>
      {!items && !error && <Loading what={t('remind.what')} />}
      {error && <LoadError text={t('remind.failed')} onRetry={() => void load()} />}
      {items && items.length === 0 && <p className="nx-set-empty">{t('remind.none')}</p>}
      {items && items.length > 0 && (
        <ul className="nx-remind-list">
          {items.map((r) => (
            <li key={r.id} className="nx-remind">
              <span className="nx-remind-text">{r.prompt}</span>
              <span className="nx-micro">
                {r.recurring ? t('remind.repeats') : t('remind.once')} · <code>{r.cron}</code>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="nx-row-buttons">
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void load()}>
          {t('common.refresh')}
        </button>
      </div>
    </Group>
  );
}
