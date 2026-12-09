import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { deleteContextReminder, listContextReminders, type ContextReminder } from '../../services/contextReminders';
import { Group, Loading } from '../settings/ui';
import { ax } from './strings';
import '../../styles/assist.css';

function whenOf(r: ContextReminder): string {
  if (r.kind === 'app') return ax('cr.app', { app: r.app || '' });
  if (r.kind === 'call_end') return ax('cr.callEnd');
  return ax('cr.back');
}

/**
 * Settings → Voice, under the time reminders: the reminders that wait for a situation, what each
 * waits for, and Delete. App and call reminders say plainly when they cannot fire because
 * Awareness is off (it is never switched on from here).
 */
export function ContextRemindersGroup({ ipc }: { ipc: IpcClient }) {
  const [items, setItems] = useState<ContextReminder[] | null>(null);
  const [awareness, setAwareness] = useState(true);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState('');

  const load = useCallback(async () => {
    setError(false);
    const got = await listContextReminders(ipc);
    if (got.ok) {
      setItems(got.items);
      setAwareness(got.awareness);
    } else setError(true);
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (id: string) => {
    setBusy(id);
    setDeleteError('');
    const got = await deleteContextReminder(ipc, id);
    setBusy(null);
    if (!got.ok) {
      setDeleteError(ax('cr.deleteFailed'));
      return;
    }
    setItems((list) => (list ? list.filter((r) => r.id !== id) : list));
  };

  return (
    <Group title={ax('cr.title')} hint={ax('cr.hint')}>
      {!items && !error && <Loading what={ax('cr.what')} />}
      {/* A quiet note, not a second alert: the Refresh button below retries, and the section's own
          load error (when the whole app is unreachable) stays the one thing that asks for attention. */}
      {error && <p className="nx-set-empty nx-ctxr-failed">{ax('cr.failed')}</p>}
      {items && items.length === 0 && <p className="nx-set-empty">{ax('cr.none')}</p>}
      {items && items.length > 0 && (
        <ul className="nx-remind-list nx-ctxr-list">
          {items.map((r) => (
            <li key={r.id} className="nx-remind nx-ctxr" data-kind={r.kind}>
              <span className="nx-remind-text">{r.text}</span>
              <span className="nx-micro nx-ctxr-when">{whenOf(r)}</span>
              {r.kind !== 'back' && !awareness && <span className="nx-ctxr-note">{ax('cr.needsAwareness')}</span>}
              <button type="button" className="nx-btn nx-btn-small nx-ctxr-del" disabled={busy === r.id} onClick={() => void remove(r.id)} title={ax('cr.deleteHint')} aria-label={`${ax('cr.deleteHint')}: ${r.text}`}>
                {ax('cr.delete')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {deleteError && (
        <p className="nx-ctxr-error" role="alert">
          {deleteError}
        </p>
      )}
      <div className="nx-row-buttons">
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void load()}>
          {t('common.refresh')}
        </button>
      </div>
    </Group>
  );
}
