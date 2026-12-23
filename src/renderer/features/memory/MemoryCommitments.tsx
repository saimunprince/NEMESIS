import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { Commitment, IdentityEvent } from '../../types/ipc';
import { ConfirmButton } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { Group, LoadError, SaveStatus, Toggle, useSaveState } from '../settings/ui';
import { allowKind, dismissKind, useProactive } from '../../services/proactive';
import { dateText, errorOf } from './logic';

/**
 * Plan R3 (an idea seen in Roamies, README only): what the user said they would do. The memory
 * digest notices it in a chat ("kal dentist-ke phone korbo"); this card lists it with when it is due
 * and where it came from, with Done, Change time and Forget (for good). The reminder, once when due,
 * is sent by the main process (services/memory/commitments.js). Off until the user turns it on.
 *
 * The list comes from the memory of whoever is at the screen (the memory scope), so one person never
 * sees another's commitments here.
 */

/** The nudge-learning kind of the reminder (commitments.js KIND). */
export const COMMITMENT_KIND = 'commitment';

/** A sentence for a refusal from commitments:* (switch off, lock, the memory scope's own sentence). */
export function commitmentError(res: unknown, fallback?: string): string {
  const r = (res && typeof res === 'object' ? res : {}) as { ok?: boolean; code?: string; reason?: string; message?: string };
  if (r.ok !== false) return '';
  if (r.code === 'off') return t('commit.off');
  if (r.code === 'locked') return t('commit.locked');
  if (r.reason === 'bad_time') return t('commit.badTime');
  // The row is not there (done elsewhere, or the list was read from someone else's memory).
  if (r.reason === 'not_found') return t('commit.gone');
  // The memory scope says in one sentence why this person's memory is not used right now.
  if (r.reason && r.message && !r.code) return r.message;
  return errorOf(res, fallback);
}

/** "2026-12-20T09:00" for a datetime-local input, in this PC's time. */
export function localInputValue(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** A datetime-local value back to ms in this PC's time; null when it is not one. */
export function fromLocalInput(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const ms = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** When it is due, in words. */
export function dueLine(c: Pick<Commitment, 'dueTs'>, now = Date.now()): string {
  if (c.dueTs == null) return t('commit.noTime');
  const when = dateText(c.dueTs, true);
  return c.dueTs <= now ? t('commit.overdue', { when }) : t('commit.dueAt', { when });
}

/** Where it came from: which chat, which day. */
export function originLine(c: Pick<Commitment, 'from'>): string {
  const day = c.from.day ? dateText(c.from.day) : '';
  if (c.from.chat && day) return t('commit.fromChat', { chat: c.from.chat, day });
  if (day) return t('commit.fromDay', { day });
  return '';
}

/**
 * Whose memory the list was read from, as far as the page can tell: the "one memory each" switch,
 * the person at the screen and who else is there. A change means the list on screen may be someone
 * else's: it is taken away at once and read again. '' when the event says nothing about it.
 */
export function whoKey(event: IdentityEvent | null | undefined): string {
  const status = event?.status;
  if (!status) return '';
  const st = status.state;
  const present = Array.isArray(st?.present) ? [...st.present].sort().join(',') : '';
  return [status.enabled ? 1 : 0, status.personMemory ? 1 : 0, st?.profileId ?? '', st?.state ?? '', present].join('|');
}

export function byLabel(by: string): string {
  if (by === 'digest') return t('commit.byDigest');
  if (by === 'voice') return t('commit.byVoice');
  return t('commit.byUser');
}

export function MemoryCommitments({ ipc }: { ipc: IpcClient }) {
  // null: the switch was not read (no answer): nothing is shown rather than a switch that pretends.
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const save = useSaveState();

  useEffect(() => {
    let live = true;
    void ipc.invoke('commitments:state').then((res) => {
      if (live && res && res.ok === true) setEnabled(res.settings.enabled === true);
    });
    return () => {
      live = false;
    };
  }, [ipc]);

  const toggle = async (on: boolean) => {
    save.saving();
    const res = await ipc.invoke('commitments:set', { enabled: on });
    if (res && res.ok === true) {
      setEnabled(res.settings.enabled === true);
      save.saved(res.settings.enabled ? t('commit.on') : t('commit.off'));
    } else save.failed(commitmentError(res, t('common.notSavedPlain')));
  };

  if (enabled === null) return null;
  return (
    <Group title={t('commit.title')} hint={t('commit.hint')} fold>
      <Toggle label={t('commit.toggle')} checked={enabled} disabled={save.busy} onChange={(on) => void toggle(on)} hint={t('commit.toggleHint')} fold />
      <SaveStatus state={save.state} />
      {enabled && <CommitmentList ipc={ipc} />}
    </Group>
  );
}

function CommitmentList({ ipc }: { ipc: IpcClient }) {
  const [items, setItems] = useState<Commitment[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<{ id: number; uid: string; value: string } | null>(null);
  const who = useRef<string>('');
  const act = useSaveState();
  const timeId = useId();
  const proactive = useProactive(ipc);
  const silence = (proactive?.silenced ?? []).find((s) => s.kind === COMMITMENT_KIND && s.until > Date.now()) ?? null;

  // Only the newest read is shown: an older answer (maybe the last person's list) is dropped.
  const reads = useRef(0);
  const load = useCallback(async () => {
    const mine = ++reads.current;
    const res = await ipc.invoke('commitments:list', {});
    if (mine !== reads.current) return;
    if (res && res.ok === true && 'items' in res) {
      setItems(res.items);
      setError('');
    } else {
      setItems(null);
      setError(commitmentError(res, t('commit.loadError')));
    }
  }, [ipc]);

  useEffect(() => {
    void load();
    // A chat noticed a new one, or another window changed one: read again.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = ipc.on('memory:event', () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load(), 400);
    });
    // Someone else sat down (or the "one memory each" switch moved): the list on screen may be the
    // last person's. It goes at once, and the list of whoever is there now is read. The buttons also
    // name each row by its own key, so a click on a list read before is refused, never acted on.
    const offWho = ipc.on('identity:event', (event) => {
      const key = whoKey(event);
      const moved = key !== '' && key !== who.current;
      if (key) who.current = key;
      if (!moved && event?.type !== 'changed') return;
      if (moved) {
        setItems(null);
        setEditing(null);
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load(), moved ? 0 : 400);
    });
    return () => {
      off();
      offWho();
      if (timer) clearTimeout(timer);
    };
  }, [ipc, load]);

  const after = async (res: unknown, note: string) => {
    const err = commitmentError(res);
    if (err) {
      act.failed(err);
      // A row that is not there any more: the list on screen is old, so it is read again.
      if ((res as { reason?: string } | null)?.reason === 'not_found') {
        setEditing(null);
        await load();
      }
      return false;
    }
    act.saved(note);
    await load();
    return true;
  };

  const done = async (c: Commitment) => {
    act.saving();
    await after(await ipc.invoke('commitments:done', { id: c.id, uid: c.uid }), t('commit.doneNote'));
  };
  const forget = async (c: Commitment) => {
    act.saving();
    await after(await ipc.invoke('commitments:forget', { id: c.id, uid: c.uid }), t('commit.forgotten'));
  };
  const saveTime = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const dueTs = fromLocalInput(editing.value);
    if (dueTs == null || dueTs <= Date.now()) return act.failed(t('commit.badTime'));
    act.saving();
    if (await after(await ipc.invoke('commitments:time', { id: editing.id, uid: editing.uid, dueTs }), t('commit.timeNote'))) setEditing(null);
  };
  const notHelpful = async () => {
    act.saving();
    const res = await dismissKind(ipc, COMMITMENT_KIND);
    if (res.ok) act.saved(t('commit.notHelpfulNote'));
    else act.failed(commitmentError(res, t('common.notSavedPlain')));
  };
  const allow = async () => {
    act.saving();
    const res = await allowKind(ipc, COMMITMENT_KIND);
    if (res.ok) act.saved(t('commit.allowed'));
    else act.failed(commitmentError(res, t('common.notSavedPlain')));
  };

  if (error) return <LoadError text={error} onRetry={() => void load()} />;
  if (!items) return null;
  return (
    <div className="nx-mem-commitments">
      {silence && (
        <div className="nx-set-actions">
          <p className="nx-set-hint">{t('commit.silenced', { when: dateText(silence.until, true) })}</p>
          <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" disabled={act.busy} onClick={() => void allow()}>
            {t('commit.allow')}
          </button>
        </div>
      )}
      {items.length === 0 ? (
        <p className="nx-set-empty">{t('commit.empty')}</p>
      ) : (
        <ul className="nx-mem-drafts" aria-label={t('commit.title')}>
          {items.map((c) => {
            const origin = originLine(c);
            return (
              <li key={c.uid || c.id} className="nx-mem-draft" data-due={c.due ? 'true' : undefined}>
                <p className="nx-mem-fulltext">{c.what}</p>
                <p className="nx-set-hint">
                  {dueLine(c)}
                  {origin ? ` · ${origin}` : ''}
                </p>
                <div className="nx-mem-marks">
                  <span className="nx-badge" data-tone="plain">
                    {byLabel(c.by)}
                  </span>
                  {c.nudged && (
                    <span className="nx-badge" data-tone="accent">
                      {t('commit.nudged')}
                    </span>
                  )}
                </div>
                {c.quote && <p className="nx-set-hint">{t('commit.said', { quote: c.quote })}</p>}
                {editing?.id === c.id && (
                  <form className="nx-set-inline" onSubmit={(e) => void saveTime(e)}>
                    <label className="nx-visually-hidden" htmlFor={`${timeId}-${c.id}`}>
                      {t('commit.newTime')}
                    </label>
                    <input
                      id={`${timeId}-${c.id}`}
                      className="nx-input"
                      type="datetime-local"
                      value={editing.value}
                      onChange={(e) => setEditing({ id: c.id, uid: c.uid, value: e.target.value })}
                    />
                    <button type="submit" className="nx-btn nx-btn-primary nx-btn-small" disabled={act.busy}>
                      {t('commit.saveTime')}
                    </button>
                    <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" disabled={act.busy} onClick={() => setEditing(null)}>
                      {t('common.cancel')}
                    </button>
                  </form>
                )}
                <div className="nx-set-actions">
                  <button type="button" className="nx-btn nx-btn-primary nx-btn-small" disabled={act.busy} onClick={() => void done(c)}>
                    <Icon name="check" size={14} /> {t('commit.done')}
                  </button>
                  {editing?.id !== c.id && (
                    <button
                      type="button"
                      className="nx-btn nx-btn-small"
                      disabled={act.busy}
                      onClick={() => setEditing({ id: c.id, uid: c.uid, value: localInputValue(c.dueTs != null && c.dueTs > Date.now() ? c.dueTs : Date.now() + 60 * 60_000) })}
                    >
                      {t('commit.changeTime')}
                    </button>
                  )}
                  {c.nudged && c.by === 'digest' && !silence && (
                    <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" disabled={act.busy} onClick={() => void notHelpful()}>
                      {t('commit.notHelpful')}
                    </button>
                  )}
                  <ConfirmButton label={t('commit.forget')} question={t('commit.forgetQ')} yes={t('commit.forget')} disabled={act.busy} onConfirm={() => void forget(c)} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <SaveStatus state={act.state} />
    </div>
  );
}
