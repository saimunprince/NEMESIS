import { useCallback, useEffect, useState } from 'react';
import { t, language } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { deleteFollowUp, listFollowUps, setFollowUps, useProactive, type FollowUpItem } from '../../services/proactive';
import { Group, Loading, Toggle } from '../settings/ui';
import { pt } from './strings';
import '../../styles/proactive.css';

const when = (ms: number) => new Intl.DateTimeFormat(language() === 'bn' ? 'bn-BD' : undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
/** "2026-12-10T15:00" (local) → a readable time; unreadable → as it is. */
const eventTime = (text: string, fallback: number | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(text);
  if (m) return when(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])).getTime());
  return fallback ? when(fallback) : text;
};

/**
 * Settings → Voice, under the reminders: the switch for automatic follow-ups ("how did it go?"),
 * and every open follow-up (picked up from a conversation, or asked for by name) with Delete.
 */
export function FollowUpsGroup({ ipc }: { ipc: IpcClient }) {
  const state = useProactive(ipc);
  const [items, setItems] = useState<FollowUpItem[] | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<number | 'toggle' | null>(null);
  const [actionError, setActionError] = useState('');

  const load = useCallback(async () => {
    setError(false);
    const got = await listFollowUps(ipc);
    if (got.ok) setItems(got.items);
    else setError(true);
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (on: boolean) => {
    setBusy('toggle');
    setActionError('');
    const res = await setFollowUps(ipc, on);
    setBusy(null);
    if (!res.ok) setActionError(res.code === 'locked' ? pt('pro.quiet.locked') : pt('pro.fu.saveFailed'));
  };

  const remove = async (id: number) => {
    setBusy(id);
    setActionError('');
    const res = await deleteFollowUp(ipc, id);
    setBusy(null);
    if (!res.ok) {
      setActionError(pt('pro.fu.deleteFailed'));
      return;
    }
    setItems((list) => (list ? list.filter((x) => x.id !== id) : list));
  };

  const enabled = state ? state.followUps.enabled : true;
  return (
    <Group title={pt('pro.fu.title')} hint={pt('pro.fu.hint')}>
      <Toggle label={pt('pro.fu.toggle')} checked={enabled} disabled={!state || busy === 'toggle'} onChange={(on) => void toggle(on)} hint={enabled ? undefined : pt('pro.fu.off')} />
      {!items && !error && <Loading what={pt('pro.fu.what')} />}
      {error && <p className="nx-set-empty nx-pro-failed">{pt('pro.fu.failed')}</p>}
      {items && items.length === 0 && <p className="nx-set-empty">{pt('pro.fu.none')}</p>}
      {items && items.length > 0 && (
        <ul className="nx-remind-list nx-pro-list">
          {items.map((x) => (
            <li key={x.id} className="nx-remind nx-pro-item" data-cue={x.cue}>
              <span className="nx-remind-text">{x.what}</span>
              <span className="nx-micro nx-pro-when">
                {x.cue === 'event' ? pt('pro.fu.event', { time: eventTime(x.eventAt, x.dueTs) }) : x.dueTs ? pt('pro.fu.due', { time: when(x.dueTs) }) : pt('pro.fu.undated')}
                {x.asked && <span className="nx-pro-tag">{pt('pro.fu.asked')}</span>}
              </span>
              <button type="button" className="nx-btn nx-btn-small nx-pro-action" disabled={busy === x.id} onClick={() => void remove(x.id)} title={pt('pro.fu.deleteHint')} aria-label={`${pt('pro.fu.deleteHint')}: ${x.what}`}>
                {pt('pro.fu.delete')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {actionError && (
        <p className="nx-pro-error" role="alert">
          {actionError}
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
