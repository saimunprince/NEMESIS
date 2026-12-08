import { useId, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { FaceLockReply } from '../../types/ipc';
import { t } from '../../i18n';
import { Group, Loading, SaveStatus, Section, useSaveState } from '../settings/ui';
import { cleanPin, newPinProblem, replyMessage } from './logic';
import { useFaceLock } from './useFaceLock';
import { CAMERA_KEYS } from '../../services/camera';
import { faceMeshAvailable } from '../../services/face/mesh';
import type { FaceEngine } from '../../services/face/engine';
import type { EnrolScan } from './scan';
import { CameraSelect } from './CameraSelect';
import { EnrolDialog } from './EnrolDialog';
import { ft } from './faceStrings';

type Mode = 'idle' | 'change' | 'off';

/**
 * Settings → Face Lock: what state it is in, lock now, change the PIN, turn it off. Changing or
 * turning off asks for the current PIN first (main hands out a short-lived ticket for that).
 * Set-up and "Re-scan face" need this interface to read a face (services/face/mesh.ts): when it
 * can, they open the scan window; when it cannot, the page says so and offers no scan button.
 */
export function FaceLockSection({ ipc, engine, scan }: { ipc: IpcClient; /** Tests only. */ engine?: () => FaceEngine; scan?: () => EnrolScan }) {
  const lock = useFaceLock(ipc);
  const canScan = faceMeshAvailable();
  const [enrol, setEnrol] = useState<'new' | 'rescan' | null>(null);
  const [mode, setMode] = useState<Mode>('idle');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const save = useSaveState();
  const ids = useId();
  const status = lock.status;

  const clear = () => {
    setCurrent('');
    setNext('');
    setAgain('');
  };
  const open = (m: Mode) => {
    clear();
    save.reset();
    setMode(m);
  };

  if (!status)
    return (
      <Section id="nx-set-facelock" title={t('facelock.title')}>
        <Loading what={t('facelock.loading')} />
      </Section>
    );

  const len = status.pinLength;
  const fail = (reply: FaceLockReply | null | undefined) => {
    lock.apply(reply?.status);
    save.failed(replyMessage(reply));
  };

  /** Current PIN → a ticket for one change. */
  const ticket = async (): Promise<string | null> => {
    const typed = current;
    setCurrent('');
    const reply = (await ipc.invoke('facelock:verify-pin', { pin: typed, purpose: 'manage' })) as FaceLockReply;
    lock.apply(reply?.status);
    if (!reply || reply.ok !== true || !reply.ticket) {
      fail(reply);
      return null;
    }
    return reply.ticket;
  };

  const changePin = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = newPinProblem(next, again, len);
    if (problem) return save.failed(problem);
    if (current.length !== len) return save.failed(t('lock.currentPinNeeded', { n: len }));
    save.saving();
    const pass = await ticket();
    if (!pass) return;
    const pin = next;
    clear();
    const reply = (await ipc.invoke('facelock:change-pin', { pin, ticket: pass })) as FaceLockReply;
    if (!reply || reply.ok !== true) return fail(reply);
    lock.apply(reply.status);
    setMode('idle');
    save.saved(t('facelock.pinChanged'));
  };

  const turnOff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (current.length !== len) return save.failed(t('lock.currentPinNeeded', { n: len }));
    save.saving();
    const pass = await ticket();
    if (!pass) return;
    const reply = (await ipc.invoke('facelock:disable', { ticket: pass })) as FaceLockReply;
    if (!reply || reply.ok !== true) return fail(reply);
    lock.apply(reply.status);
    setMode('idle');
    save.saved(t('facelock.turnedOff'));
  };

  const lockNow = async () => {
    const reply = (await ipc.invoke('facelock:lock-now')) as FaceLockReply;
    lock.apply(reply?.status);
    if (!reply || reply.ok !== true) save.failed(replyMessage(reply));
  };

  const pinField = (id: string, label: string, value: string, set: (v: string) => void, autoFocus = false) => (
    <label className="nx-field" htmlFor={`${ids}-${id}`}>
      <span className="nx-set-label">{label}</span>
      <input
        id={`${ids}-${id}`}
        className="nx-input nx-pin-input"
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={len}
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => set(cleanPin(e.target.value, len))}
      />
    </label>
  );

  return (
    <Section id="nx-set-facelock" title={t('facelock.title')} intro={t('facelock.intro')}>
      {!status.supported ? (
        <Group>
          <p className="nx-set-hint">{t('facelock.unsupported')}</p>
        </Group>
      ) : !status.enabled ? (
        <Group hint={canScan ? ft('facelock.setupHint') : t('facelock.setupClassic')}>
          <p className="nx-set-current">
            <span className="nx-micro">{t('facelock.state')}</span> {t('facelock.off')}
          </p>
          {canScan && (
            <>
              <CameraSelect storageKey={CAMERA_KEYS.faceLock} label={ft('facelock.camera')} />
              <div className="nx-row-buttons">
                <button type="button" className="nx-btn nx-btn-primary" onClick={() => { save.reset(); setEnrol('new'); }}>
                  {ft('facelock.setUp')}
                </button>
              </div>
            </>
          )}
        </Group>
      ) : (
        <>
          <Group hint={canScan ? ft('facelock.onHint') : t('facelock.pinOnlyHere')}>
            <p className="nx-set-current">
              <span className="nx-micro">{t('facelock.state')}</span> {t('facelock.on', { n: status.templateCount })}
            </p>
            <div className="nx-row-buttons">
              <button type="button" className="nx-btn" onClick={() => void lockNow()}>
                {t('facelock.lockNow')}
              </button>
              <button type="button" className="nx-btn" aria-expanded={mode === 'change'} onClick={() => open(mode === 'change' ? 'idle' : 'change')}>
                {t('facelock.changePin')}
              </button>
              {canScan && (
                <button type="button" className="nx-btn" onClick={() => { open('idle'); setEnrol('rescan'); }}>
                  {ft('facelock.rescan')}
                </button>
              )}
              <button type="button" className="nx-btn nx-btn-danger" aria-expanded={mode === 'off'} onClick={() => open(mode === 'off' ? 'idle' : 'off')}>
                {t('facelock.turnOff')}
              </button>
            </div>
            {canScan && <CameraSelect storageKey={CAMERA_KEYS.faceLock} label={ft('facelock.camera')} />}
          </Group>
          {mode === 'change' && (
            <form className="nx-set-group nx-pin-form" onSubmit={changePin}>
              <h4 className="nx-micro nx-set-group-title">{t('facelock.changePin')}</h4>
              {pinField('current', t('facelock.currentPin'), current, setCurrent, true)}
              {pinField('next', t('facelock.newPin', { n: len }), next, setNext)}
              {pinField('again', t('facelock.newPinAgain'), again, setAgain)}
              <div className="nx-row-buttons">
                <button type="submit" className="nx-btn nx-btn-primary" disabled={save.busy}>
                  {t('facelock.savePin')}
                </button>
                <button type="button" className="nx-btn nx-btn-ghost" onClick={() => open('idle')}>
                  {t('common.cancel')}
                </button>
              </div>
            </form>
          )}
          {mode === 'off' && (
            <form className="nx-set-group nx-pin-form" onSubmit={turnOff}>
              <h4 className="nx-micro nx-set-group-title">{t('facelock.turnOff')}</h4>
              <p className="nx-set-hint">{t('facelock.turnOffHint')}</p>
              {pinField('current', t('facelock.currentPin'), current, setCurrent, true)}
              <div className="nx-row-buttons">
                <button type="submit" className="nx-btn nx-btn-danger" disabled={save.busy}>
                  {t('facelock.turnOffConfirm')}
                </button>
                <button type="button" className="nx-btn nx-btn-ghost" onClick={() => open('idle')}>
                  {t('common.cancel')}
                </button>
              </div>
            </form>
          )}
        </>
      )}
      <SaveStatus state={save.state} />
      {enrol && <EnrolDialog ipc={ipc} pinLength={len} rescan={enrol === 'rescan'} onStatus={lock.apply} onClose={() => setEnrol(null)} engine={engine} scan={scan} />}
    </Section>
  );
}
