import { useState } from 'react';
import { Icon } from '../../components/Icon';
import { awarenessCamera, saveAwarenessCamera } from '../../services/awareness';
import { CAMERA_KEYS, cameraPhoto, readSavedCamera, type CameraPhoto } from '../../services/camera';
import { CameraSelect } from '../facelock/CameraSelect';
import { ft } from '../facelock/faceStrings';
import { cameraErrorText } from '../memory/MemoryFace';
import '../../styles/face.css';

/**
 * Awareness → Camera: may Jarvis look through the webcam when a thought calls for it.
 *
 * Off until the user reads what it does and says yes here. When on, a thought of Awareness may
 * take one picture (features/awareness/brain.ts, action "look_camera"); that picture goes to the
 * same AI brain the thought goes to, named in `place`. "Test" takes one picture and shows it on
 * this screen only.
 */
export function CameraControl({ place, takePhoto = cameraPhoto }: { /** Who receives a thought's picture, as the user knows it ('' = not known yet). */ place: string; /** Tests only. */ takePhoto?: typeof cameraPhoto }) {
  const [on, setOn] = useState(awarenessCamera);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [shot, setShot] = useState<CameraPhoto | null>(null);

  const sent = place ? ft('cam.factSent', { place }) : ft('cam.factSentUnknown');

  const set = (next: boolean) => {
    saveAwarenessCamera(next);
    setOn(next);
    setAsking(false);
    setShot(null);
  };

  const test = async () => {
    setBusy(true);
    setShot(null);
    setShot(await takePhoto({ why: 'test', saved: readSavedCamera(CAMERA_KEYS.awareness) }));
    setBusy(false);
  };

  return (
    <div className="nx-cam">
      <label className="nx-aware-row">
        <Icon name="visual" size={17} />
        <span>
          <strong>{ft('cam.title')}</strong>
          <small>{ft('cam.hint')}</small>
        </span>
        <span className="nx-switch">
          <input type="checkbox" role="switch" aria-label={ft('cam.title')} checked={on} onChange={() => (on ? set(false) : setAsking(true))} />
          <span className="nx-switch-track" aria-hidden="true" />
        </span>
      </label>
      {asking && !on && (
        <div className="nx-cam-ask" role="group" aria-label={ft('cam.askTitle')}>
          <p className="nx-cam-ask-title">{ft('cam.askTitle')}</p>
          <ul className="nx-face-facts">
            <li>{ft('cam.factWhen')}</li>
            <li>{sent}</li>
            <li>{ft('cam.factKept')}</li>
            <li>{ft('cam.factFlag')}</li>
          </ul>
          <div className="nx-aware-foot">
            <button type="button" className="nx-btn nx-btn-ghost" onClick={() => setAsking(false)}>
              {ft('enrol.notNow')}
            </button>
            <button type="button" className="nx-btn nx-btn-primary" onClick={() => set(true)}>
              {ft('cam.askYes')}
            </button>
          </div>
        </div>
      )}
      {on && (
        <div className="nx-cam-more">
          <p className="nx-cam-sent">{sent}</p>
          <div className="nx-cam-pick">
            <CameraSelect storageKey={CAMERA_KEYS.awareness} label={ft('cam.which')} onChange={() => setShot(null)} />
            <button type="button" className="nx-btn nx-btn-small" disabled={busy} onClick={() => void test()}>
              {busy ? ft('cam.testing') : ft('cam.test')}
            </button>
          </div>
          {shot?.ok && (
            <figure className="nx-cam-shot">
              <img src={shot.dataUrl} alt={ft('cam.shotAlt')} />
              <figcaption>{shot.label ? ft('cam.seesNamed', { name: shot.label }) : ft('cam.sees')}</figcaption>
            </figure>
          )}
          {shot && !shot.ok && (
            <p className="nx-set-hint" data-kind="error" role="alert">
              {ft('cam.couldNot', { why: cameraErrorText(shot.error) })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
