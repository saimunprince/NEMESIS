import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { Reminder } from '../../types/ipc';
import { Group, LoadError, Loading } from './ui';

/** The reminders the engine has set (read only: they are made and removed by talking to Jarvis). */
export function RemindersGroup({ ipc }: { ipc: IpcClient }) {
  const [items, setItems] = useState<Reminder[] | null>(null);
  const [error, setError] = useState(false);
  const [removeFailed, setRemoveFailed] = useState(false);

  const load = useCallback(async () => {
    setError(false);
    const [result, kept] = await Promise.all([ipc.invoke('voice-beta:reminders'), ipc.invoke('reminders:kept').catch(() => null)]);
    if (result && result.ok === true && Array.isArray(result.items)) {
      // Plan R5: the app's own (past the harness's 7 days) take the place of the harness's copy.
      const own = kept && kept.ok === true && Array.isArray(kept.items) ? kept.items : [];
      const ownIds = new Set(own.map((r) => r.id));
      setItems([...result.items.filter((r) => !ownIds.has(r.id)), ...own].filter((r) => r && typeof r.id === 'string' && typeof r.prompt === 'string'));
    } else setError(true);
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (id: string) => {
    setRemoveFailed(false);
    const result = await ipc.invoke('reminders:forget', id).catch(() => null);
    if (result && result.ok === true) void load();
    else setRemoveFailed(true);
  };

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
              {r.kept && (
                <span className="nx-micro" data-kept>
                  {t('remind.kept')}{' '}
                  <button type="button" className="nx-btn nx-btn-small" onClick={() => void remove(r.id)}>
                    {t('remind.remove')}
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {removeFailed && <p className="nx-set-hint" role="alert">{t('remind.removeFailed')}</p>}
      <div className="nx-row-buttons">
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void load()}>
          {t('common.refresh')}
        </button>
      </div>
    </Group>
  );
}
