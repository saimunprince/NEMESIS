import { useEffect, useId, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { t } from '../../i18n';
import { Dialog } from '../../components/Dialog';
import { CAMERA_KEYS, readSavedCamera } from '../../services/camera';
import type { FaceEngine } from '../../services/face/engine';
import { EnrolScanStep } from '../facelock/EnrolScanStep';
import type { EnrolScan } from '../facelock/scan';
import { ft } from '../facelock/faceStrings';
import { replyText } from './logic';
import { pt } from './strings';

type Step = 'ready' | 'scan' | 'saving' | 'done' | 'failed';

interface Props {
  ipc: IpcClient;
  profileId: string;
  name: string;
  /** Face samples are already saved: this scan replaces them. */
  replaces: boolean;
  /** The main process refused for want of a proof: the page leads the user to "Prove it is you". */
  onNeedProof: () => void;
  onSaved: () => void;
  onClose: () => void;
  /** Tests only. */
  engine?: () => FaceEngine;
  scan?: () => EnrolScan;
}

/**
 * One person's face scan: the same guided scan as Face Lock's set-up (the same step, the same
 * camera choice), without a PIN step. Consent was recorded before this opens; this says once more
 * what the camera does, scans, and hands the face prints to the main process. Only the numbers are
 * sent; they are dropped from this window as soon as they are sent or it closes.
 */
export function FaceEnrolDialog({ ipc, profileId, name, replaces, onNeedProof, onSaved, onClose, engine, scan }: Props) {
  const ids = useId();
  const [step, setStep] = useState<Step>('ready');
  const [error, setError] = useState('');
  const [count, setCount] = useState(0);
  const templates = useRef<number[][]>([]);
  const saved = useRef(readSavedCamera(CAMERA_KEYS.faceLock)).current;

  useEffect(
    () => () => {
      templates.current = [];
    },
    [],
  );

  const send = async (prints: number[][]) => {
    templates.current = prints;
    setError('');
    setStep('saving');
    const reply = await ipc.invoke('identity:face-enroll', { profileId, templates: templates.current });
    // Kept or refused, the prints do not stay here.
    templates.current = [];
    if (!reply || reply.ok !== true) {
      if (reply?.reason === 'prove_first') onNeedProof();
      setError(replyText(reply));
      return setStep('failed');
    }
    setCount(reply.profile?.faceSamples ?? prints.length);
    onSaved();
    setStep('done');
  };

  return (
    <Dialog titleId={`${ids}-title`} title={pt('people.scanTitle', { name })} kicker={pt('people.title')} className="nx-face-dlg" locked={step === 'saving'} onClose={onClose}>
      {step === 'ready' && (
        <div className="nx-face-body">
          <p className="nx-set-intro">{pt('people.scanLead', { name })}</p>
          <ul className="nx-face-facts">
            <li>{pt('people.scanFactCamera')}</li>
            <li>{pt('people.fact.face')}</li>
            <li>{pt('people.fact.where')}</li>
            <li>{pt('people.fact.notProof')}</li>
            {replaces && <li>{pt('people.scanFactReplace')}</li>}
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
      {step === 'scan' && <EnrolScanStep why="identity" saved={saved} onDone={(prints) => void send(prints)} onCancel={onClose} engine={engine} scan={scan} />}
      {step === 'saving' && (
        <div className="nx-face-body">
          <p className="nx-face-say" role="status">
            {pt('people.scanSaving')}
          </p>
        </div>
      )}
      {step === 'failed' && (
        <div className="nx-face-body">
          <p className="nx-face-say" role="alert">
            {error}
          </p>
          <div className="nx-set-actions">
            <button type="button" className="nx-btn nx-btn-ghost" onClick={onClose}>
              {t('common.close')}
            </button>
            <button type="button" className="nx-btn nx-btn-primary" onClick={() => setStep('scan')}>
              {ft('enrol.scanAgain')}
            </button>
          </div>
        </div>
      )}
      {step === 'done' && (
        <div className="nx-face-body">
          <p className="nx-face-say" role="status">
            {pt('people.scanDone', { n: count })}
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
