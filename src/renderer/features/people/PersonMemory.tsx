import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { IdentityProfileRaw, IdentityReply } from '../../types/ipc';
import { t } from '../../i18n';
import { Dialog } from '../../components/Dialog';
import { Toggle } from '../settings/ui';
import { actorKey, granted, memoryKeptText, memoryReplyText, readMemoryInfo, shownName, type IdentityStatus, type MemoryAct, type MemoryInfo } from './logic';
import { pt } from './strings';

/** How a request went, for the one status line at the foot of the People section. */
export interface Says {
  busy: () => void;
  done: (text: string) => void;
  problem: (text: string) => void;
  clear: () => void;
}

type Answer = { ok?: boolean; reason?: string } | null | undefined;
type Counts = { kind: 'reading' } | { kind: 'known'; info: MemoryInfo } | { kind: 'refused'; text: string };

interface Props {
  ipc: IpcClient;
  profile: IdentityProfileRaw;
  status: IdentityStatus;
  /** The section's own way to send a change that needs a proven owner or admin. */
  run: (call: () => Promise<IdentityReply>, done: string) => Promise<IdentityReply | null>;
  says: Says;
  onNeedProof: () => void;
}

/**
 * One person's own memory, on their card: how much is kept (numbers only), pause, "may be used
 * when others are around", export and delete.
 *
 * This page is never given a word of anybody's memory, and it decides nothing: who may see the
 * numbers, pause, export or delete is decided in the main process from the person at the screen
 * (electron/services/identity/memory-scope.js). Every control is offered and the answer is shown.
 * The export file is chosen in a save dialog of the main process; no path is sent from here.
 */
export function PersonMemory({ ipc, profile, status, run, says, onNeedProof }: Props) {
  const ids = useId();
  const id = profile.id ?? '';
  const name = shownName(profile);
  const owner = profile.role === 'owner';
  const agreed = granted(profile, 'memory');
  const who = actorKey(status.state);
  const [counts, setCounts] = useState<Counts>({ kind: 'reading' });
  const [doing, setDoing] = useState<MemoryAct | null>(null);
  const [confirm, setConfirm] = useState(false);
  const alive = useRef(true);
  const asked = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const read = useCallback(async () => {
    const mine = (asked.current += 1);
    const reply = await ipc.invoke('identity:memory-info', { profileId: id });
    // A later question is on its way: its answer is the one to show.
    if (!alive.current || mine !== asked.current) return;
    const info = reply?.ok === true ? readMemoryInfo(reply.info) : null;
    setCounts(info ? { kind: 'known', info } : { kind: 'refused', text: memoryReplyText(reply, 'info', name) });
  }, [ipc, id, name]);

  // Read when the card opens, and again when the person at the screen, the switch or this
  // person's consent changes: each of them changes what the main process answers.
  useEffect(() => {
    void read();
  }, [read, who, status.personMemory, agreed]);

  const refused = (reply: Answer, act: MemoryAct) => {
    // The main process goes by who is at the screen: the PIN form is where they say who they are.
    if (reply?.reason === 'prove_first' || reply?.reason === 'not_yours') onNeedProof();
    says.problem(memoryReplyText(reply, act, name));
  };

  const pause = async (paused: boolean) => {
    if (doing) return;
    setDoing('pause');
    says.busy();
    const reply = await ipc.invoke('identity:memory-pause', { profileId: id, paused });
    if (alive.current) setDoing(null);
    if (reply?.ok === true) says.done(reply.paused === true ? pt('people.mem.paused') : pt('people.mem.resumed'));
    else refused(reply, 'pause');
    // The switch shows what is stored, not what was clicked.
    void read();
  };

  const exportIt = async () => {
    if (doing) return;
    setDoing('export');
    says.clear();
    const reply = await ipc.invoke('identity:memory-export', { profileId: id });
    if (alive.current) setDoing(null);
    if (reply?.ok === true) {
      const file = typeof reply.file === 'string' ? reply.file : '';
      const notes = Number(reply.notes) > 0 ? Math.floor(Number(reply.notes)) : 0;
      says.done(!file ? t('common.saved') : notes > 0 ? pt('people.mem.exportedNotes', { file, n: notes }) : pt('people.mem.exported', { file }));
      return;
    }
    // Choosing no file is the person's own choice, not a fault: it is said, not raised as an error.
    if (reply?.reason === 'cancelled') says.done(memoryReplyText(reply, 'export', name));
    else refused(reply, 'export');
  };

  const remove = async () => {
    setConfirm(false);
    if (doing) return;
    setDoing('delete');
    says.busy();
    const reply = await ipc.invoke('identity:memory-delete', { profileId: id });
    if (alive.current) setDoing(null);
    if (reply?.ok === true) says.done(reply.removed === false ? pt('people.mem.deletedNone') : pt('people.mem.deleted'));
    else refused(reply, 'delete');
    void read();
  };

  // The whole person goes back as they are: the main process takes this choice with the rest of the profile.
  const setOthers = (on: boolean) =>
    void run(
      () =>
        ipc.invoke('identity:profile-save', {
          id,
          name: profile.name ?? '',
          nickname: profile.nickname ?? '',
          relationship: profile.relationship ?? '',
          ...(profile.role && !owner ? { role: profile.role } : {}),
          language: profile.language ?? '',
          style: profile.style ?? '',
          enabled: owner ? true : profile.enabled !== false,
          privateWithOthers: on,
        }),
      on ? pt('people.mem.othersOn') : pt('people.mem.othersOff'),
    );

  return (
    <>
      <h4 className="nx-micro nx-set-group-title">{pt('people.mem.of', { name })}</h4>
      {counts.kind === 'reading' ? (
        <p className="nx-set-hint">{pt('people.mem.reading')}</p>
      ) : counts.kind === 'refused' ? (
        <p className="nx-set-hint" data-kind="error">
          {counts.text}
        </p>
      ) : (
        <>
          <p className="nx-set-current">{memoryKeptText(counts.info)}</p>
          <p className="nx-set-hint">{pt('people.mem.countsOnly')}</p>
        </>
      )}
      {owner && <p className="nx-set-hint">{pt('people.mem.ownerNote')}</p>}
      {!status.personMemory ? <p className="nx-set-hint">{pt('people.mem.switchOffNote')}</p> : !agreed && <p className="nx-set-hint">{pt('people.mem.noConsent', { name })}</p>}

      {/* Where the switch stands is known only from the counts: without them there is no switch to show. */}
      {counts.kind === 'known' && <Toggle label={pt('people.mem.pause')} checked={counts.info.paused} disabled={doing !== null} hint={pt('people.mem.pauseHint', { name })} onChange={(on) => void pause(on)} />}
      <Toggle label={pt('people.mem.others')} checked={profile.privateWithOthers === true} hint={pt('people.mem.othersHint', { name })} onChange={setOthers} />

      <div className="nx-row-buttons">
        <button type="button" className="nx-btn" disabled={doing !== null} onClick={() => void exportIt()}>
          {pt('people.mem.export')}
        </button>
        {/* The owner's memory is the app's own: the main process does not delete it from here. */}
        {!owner && (
          <button type="button" className="nx-btn nx-btn-danger" disabled={doing !== null} onClick={() => setConfirm(true)}>
            {pt('people.mem.delete')}
          </button>
        )}
      </div>
      {doing === 'export' ? (
        <p className="nx-set-hint" role="status">
          {pt('people.mem.exporting')}
        </p>
      ) : (
        <p className="nx-set-hint">{pt('people.mem.exportHint', { name })}</p>
      )}

      {confirm && (
        <Dialog titleId={`${ids}-del`} title={pt('people.mem.deleteTitle', { name })} kicker={pt('people.title')} onClose={() => setConfirm(false)}>
          <div className="nx-face-body">
            <p className="nx-set-intro">{pt('people.mem.deleteBody', { name })}</p>
            <div className="nx-set-actions">
              <button type="button" className="nx-btn nx-btn-ghost" onClick={() => setConfirm(false)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="nx-btn nx-btn-danger" onClick={() => void remove()}>
                {pt('people.mem.deleteConfirm')}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
