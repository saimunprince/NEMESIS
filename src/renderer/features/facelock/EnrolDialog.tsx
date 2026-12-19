import { useEffect, useId, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { FaceLockReply, FaceLockStatusRaw } from '../../types/ipc';
import { t } from '../../i18n';
import { Dialog } from '../../components/Dialog';
import { CAMERA_KEYS, readSavedCamera } from '../../services/camera';
import type { FaceEngine } from '../../services/face/engine';
import { EnrolScanStep, hintText } from './EnrolScanStep';
import type { EnrolScan } from './scan';
import { attemptsText, cleanPin, newPinProblem, readStatus, replyMessage } from './logic';
import { ft } from './faceStrings';

// Face unlock shows the same hints.
export { hintText };

/** What the face-lock channels that are not typed yet answer. */
type Invoke = (channel: string, args?: unknown) => Promise<FaceLockReply | null | undefined>;

type Step = 'consent' | 'scan' | 'pin' | 'saving' | 'done';

interface Props {
  ipc: IpcClient;
  pinLength: number;
  /** A face is already saved: this replaces it, and the current PIN is asked for before saving. */
  rescan: boolean;
  onStatus: (raw: FaceLockStatusRaw | undefined) => void;
  onClose: () => void;
  /** Tests only. */
  engine?: () => FaceEngine;
  scan?: () => EnrolScan;
}

/**
 * Face Lock set-up and "Re-scan face": say plainly what will happen and what is kept, scan the
 * face with the camera, choose a PIN, save. The face prints live in this window's memory only
 * until they are handed to the main process (or dropped when this closes); the PIN boxes are
 * emptied as soon as they are sent.
 */
export function EnrolDialog({ ipc, pinLength, rescan, onStatus, onClose, engine, scan }: Props) {
  const ids = useId();
  const [step, setStep] = useState<Step>('consent');
  const [current, setCurrent] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const templates = useRef<number[][]>([]);
  const saved = useRef(readSavedCamera(CAMERA_KEYS.faceLock)).current;
  const invoke = ipc.invoke as unknown as Invoke;

  // Leaving this window for any reason drops whatever was scanned and not saved.
  useEffect(
    () => () => {
      templates.current = [];
    },
    [],
  );

  // Jarvis locking closes this window: the scan's camera never stays on behind the lock screen,
  // where the camera flag is not drawn.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(
    () =>
      ipc.on('facelock:event', (event) => {
        if (event?.type === 'locked' || event?.status?.locked === true) close.current();
      }),
    [ipc],
  );

  /** The scan is complete: the camera is off (the scan step is left) before the PIN is asked. */
  const scanned = (prints: number[][]) => {
    templates.current = prints;
    setStep('pin');
  };

  const scanAgain = () => {
    templates.current = [];
    setError('');
    setNote('');
    setStep('scan');
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const wrong = newPinProblem(pin, again, pinLength);
    if (wrong) return setError(wrong);
    if (rescan && current.length !== pinLength) return setError(t('lock.currentPinNeeded', { n: pinLength }));
    const typedCurrent = current;
    const typedPin = pin;
    setCurrent('');
    setPin('');
    setAgain('');
    setError('');
    setNote('');
    setStep('saving');
    let ticket: string | undefined;
    if (rescan) {
      // The current PIN, checked by the main process, gives a pass for this one change.
      const pass = await invoke('facelock:verify-pin', { pin: typedCurrent, purpose: 'manage' });
      onStatus(pass?.status);
      if (!pass || pass.ok !== true || !pass.ticket) {
        setError(replyMessage(pass));
        setNote(pass?.status ? attemptsText(readStatus(pass.status)) : '');
        return setStep('pin');
      }
      ticket = pass.ticket;
    }
    const reply = await invoke('facelock:enroll', { templates: templates.current, pin: typedPin, ...(ticket ? { ticket } : {}) });
    if (!reply || reply.ok !== true) {
      const reason = reply?.reason || '';
      if (reason === 'weak_pin') {
        setError(replyMessage(reply));
        return setStep('pin');
      }
      // Anything else means these face prints were not kept: they are dropped and the scan starts over.
      templates.current = [];
      setError(reason === 'incoherent' ? ft('enrol.incoherent') : reason === 'unsupported' ? t('facelock.unsupported') : reason === 'verify_first' ? ft('enrol.expired') : ft('enrol.saveFailed'));
      return setStep('pin');
    }
    templates.current = [];
    onStatus(reply.status);
    setStep('done');
  };

  const pinField = (id: string, label: string, value: string, set: (v: string) => void, autoFocus = false) => (
    <label className="nx-field" htmlFor={`${ids}-${id}`}>
      <span className="nx-set-label">{label}</span>
      <input id={`${ids}-${id}`} className="nx-input nx-pin-input" type="password" inputMode="numeric" autoComplete="off" maxLength={pinLength} value={value} autoFocus={autoFocus} onChange={(e) => set(cleanPin(e.target.value, pinLength))} />
    </label>
  );

  const lostScan = step === 'pin' && templates.current.length === 0;

  return (
    <Dialog titleId={`${ids}-title`} title={rescan ? ft('enrol.titleRescan') : ft('enrol.title')} kicker={t('facelock.title')} className="nx-face-dlg" locked={step === 'saving'} onClose={onClose}>
      {step === 'consent' && (
        <div className="nx-face-body">
          <p className="nx-set-intro">{ft('enrol.consentLead')}</p>
          <ul className="nx-face-facts">
            <li>{ft('enrol.factCamera')}</li>
            <li>{ft('enrol.factKept')}</li>
            <li>{ft('enrol.factWhere')}</li>
            <li>{ft('enrol.factLimit')}</li>
            <li>{ft('enrol.factRemove')}</li>
            {rescan && <li>{ft('enrol.factReplace')}</li>}
          </ul>
          <div className="nx-set-actions">
            <button type="button" className="nx-btn nx-btn-ghost" onClick={onClose}>
              {ft('enrol.notNow')}
            </button>
            <button type="button" className="nx-btn nx-btn-primary" onClick={() => setStep('scan')}>
              {ft('enrol.start')}
            </button>
          </div>
        </div>
      )}
      {step === 'scan' && <EnrolScanStep why="facelock" saved={saved} onDone={scanned} onCancel={onClose} engine={engine} scan={scan} />}
      {(step === 'pin' || step === 'saving') && (
        <form className="nx-face-body nx-pin-form" onSubmit={(e) => void save(e)}>
          {lostScan ? (
            <>
              <p className="nx-face-say" role="alert">
                {error}
              </p>
              <div className="nx-set-actions">
                <button type="button" className="nx-btn nx-btn-ghost" onClick={onClose}>
                  {t('common.cancel')}
                </button>
                <button type="button" className="nx-btn nx-btn-primary" onClick={scanAgain}>
                  {ft('enrol.scanAgain')}
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="nx-set-intro">{ft('enrol.pinLead', { n: pinLength })}</p>
              {rescan && pinField('current', t('facelock.currentPin'), current, setCurrent, true)}
              {pinField('pin', t('facelock.newPin', { n: pinLength }), pin, setPin, !rescan)}
              {pinField('again', t('facelock.newPinAgain'), again, setAgain)}
              {error && (
                <p className="nx-lock-error" role="alert">
                  {error}
                </p>
              )}
              {note && <p className="nx-set-hint">{note}</p>}
              <div className="nx-set-actions">
                <button type="button" className="nx-btn nx-btn-ghost" disabled={step === 'saving'} onClick={onClose}>
                  {t('common.cancel')}
                </button>
                <button type="submit" className="nx-btn nx-btn-primary" disabled={step === 'saving'}>
                  {step === 'saving' ? ft('enrol.saving') : ft('enrol.save')}
                </button>
              </div>
            </>
          )}
        </form>
      )}
      {step === 'done' && (
        <div className="nx-face-body">
          <p className="nx-face-say" role="status">
            {rescan ? ft('enrol.doneRescan') : ft('enrol.done')}
          </p>
          <div className="nx-set-actions">
            <button type="button" className="nx-btn nx-btn-primary" onClick={onClose}>
              {t('common.close')}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
