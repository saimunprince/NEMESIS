import { dateFormat } from '../../i18n';
import { useCallback, useEffect, useId, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { ConfirmButton } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { SaveStatus, useSaveState } from '../settings/ui';
import { CAMERA_KEYS, cameraPhoto, readSavedCamera, type CameraError } from '../../services/camera';
import { faceMeshAvailable } from '../../services/face/mesh';
import { readStillFaces, type StillFace } from '../../services/face/engine';
import { ft, type FaceKey } from '../facelock/faceStrings';
import '../../styles/face.css';

/**
 * "Remember my face" in Memory → Photos.
 *
 * The main process (electron/services/visual-memory/faces.js) keeps one face: the user's own.
 * It stores a list of numbers made from one webcam photo (encrypted with the system's secret store;
 * not saved at all where there is none) and that photo, in the app's Faces folder on this PC. This card shows what is kept, lets the user rename it, and
 * forgets it through the service's own "forget" (after a confirmation). Teaching the face needs
 * this interface to read a face (services/face/mesh.ts); where it cannot, the card says so.
 */

export interface FaceSelf {
  id: string;
  name: string;
  templates: number;
  photo: boolean;
  createdAt: number;
}

type Loose = (channel: string, args?: unknown) => Promise<Record<string, unknown> | null | undefined>;
export const looseInvoke = (ipc: IpcClient): Loose => ipc.invoke as unknown as Loose;

type State = { kind: 'loading' } | { kind: 'off' } | { kind: 'error' } | { kind: 'ready'; self: FaceSelf | null };

const dayFmt = dateFormat({ day: 'numeric', month: 'short', year: 'numeric' });

function readSelf(raw: unknown): FaceSelf | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  return { id: String(r.id || 'self'), name: String(r.name || ''), templates: Number(r.templates) || 0, photo: r.photo === true, createdAt: Number(r.createdAt) || 0 };
}

const CAMERA_TEXT: Record<CameraError, FaceKey> = {
  denied: 'face.camDenied',
  missing: 'face.camMissing',
  busy: 'face.camBusy',
  virtual: 'face.camVirtual',
  black: 'face.camBlack',
  no_frame: 'face.camFailed',
  failed: 'face.camFailed',
};
export const cameraErrorText = (error: CameraError): string => ft(CAMERA_TEXT[error]);

export function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image decode failed'));
    img.src = dataUrl;
  });
}

export type StillReader = (dataUrl: string) => Promise<StillFace[]>;
/** The faces in a picture, as face prints. The picture stays in this window. */
export const readFacesIn: StillReader = async (dataUrl) => readStillFaces(await loadImage(dataUrl));

const enrolProblem = (reason: string): string =>
  reason === 'signed_out' ? ft('pface.signedOut') : reason === 'bad_photo' ? ft('pface.badPhoto') : reason === 'full' ? ft('pface.full') : reason === 'not_protected' ? ft('pface.notProtected') : ft('pface.saveFailed');

interface Props {
  ipc: IpcClient;
  /** A face was taught: the album has a new picture too. */
  onAlbumChanged?: () => void;
  /** Tests only. */
  takePhoto?: typeof cameraPhoto;
  readFaces?: StillReader;
}

export function MemoryFace({ ipc, onAlbumChanged, takePhoto = cameraPhoto, readFaces = readFacesIn }: Props) {
  const ids = useId();
  const invoke = looseInvoke(ipc);
  const canScan = faceMeshAvailable();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [photo, setPhoto] = useState('');
  const [name, setName] = useState('');
  const [step, setStep] = useState<'idle' | 'consent' | 'taking' | 'review' | 'reading'>('idle');
  const [shot, setShot] = useState('');
  const act = useSaveState();

  const load = useCallback(async () => {
    const res = await looseInvoke(ipc)('visual-memory:face-status');
    if (res && res.ok === true) {
      const self = readSelf(res.self);
      setState({ kind: 'ready', self });
      setName(self?.name ?? '');
    } else if (res && typeof res.reason === 'string' && res.reason !== 'signed_out') setState({ kind: 'error' });
    // Signed out, or no such service behind this page: there is nothing to show.
    else setState({ kind: 'off' });
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const self = state.kind === 'ready' ? state.self : null;
  useEffect(() => {
    let alive = true;
    setPhoto('');
    if (!self?.photo) return undefined;
    void looseInvoke(ipc)('visual-memory:face-photo', { side: 240 }).then((res) => {
      if (alive && res && res.ok === true && typeof res.dataUrl === 'string') setPhoto(res.dataUrl);
    });
    return () => {
      alive = false;
    };
  }, [ipc, self?.photo, self?.createdAt]);

  const rename = async (e: React.FormEvent) => {
    e.preventDefault();
    act.saving();
    const res = await invoke('visual-memory:face-rename', { name: name.trim() });
    if (res && res.ok === true) {
      act.saved(ft('pface.renamed'));
      void load();
    } else act.failed(ft('pface.renameFailed'));
  };

  const forget = async () => {
    act.saving();
    const res = await invoke('visual-memory:face-forget');
    if (res && res.ok === true) {
      act.saved(ft('pface.forgotten'));
      void load();
    } else act.failed(ft('pface.forgetFailed'));
  };

  const close = () => {
    setShot('');
    setStep('idle');
  };

  const take = async () => {
    act.reset();
    setShot('');
    setStep('taking');
    // The same camera choice as "Camera" under Awareness; a large picture, because it is also kept as the face photo.
    const res = await takePhoto({ why: 'face-memory', saved: readSavedCamera(CAMERA_KEYS.awareness), maxWidth: 1920, jpeg: 0.92 });
    if (!res.ok) {
      act.failed(cameraErrorText(res.error));
      return setStep('consent');
    }
    setShot(res.dataUrl);
    setStep('review');
  };

  const use = async () => {
    const picture = shot;
    setStep('reading');
    let faces: StillFace[];
    try {
      faces = await readFaces(picture);
    } catch {
      act.failed(ft('face.modelsFailed'));
      return setStep('review');
    }
    const problem = faces.length === 0 ? ft('pface.noFace') : faces.length > 1 ? ft('pface.manyFaces') : !faces[0].clear ? ft('pface.unclear') : '';
    if (problem) {
      act.failed(problem);
      return setStep('review');
    }
    const res = await invoke('visual-memory:face-enroll', { templates: [faces[0].embedding], name: name.trim(), photo: picture });
    if (res && res.ok === true) {
      close();
      act.saved(ft('pface.learned'));
      void load();
      onAlbumChanged?.();
    } else {
      act.failed(enrolProblem(String(res?.reason || '')));
      setStep('review');
    }
  };

  if (state.kind === 'loading' || state.kind === 'off') return null;

  return (
    <section className="nx-set-group nx-pface" aria-labelledby={`${ids}-title`}>
      <h4 id={`${ids}-title`} className="nx-micro nx-set-group-title">
        {ft('pface.title')}
      </h4>
      {state.kind === 'error' && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {ft('pface.statusFailed')}
        </p>
      )}
      {state.kind === 'ready' && self && (
        <div className="nx-pface-known">
          <span className="nx-pface-photo">{photo ? <img src={photo} alt={ft('pface.photoAlt')} /> : <Icon name="visual" size={22} />}</span>
          <div className="nx-pface-main">
            <p className="nx-set-current">
              <span className="nx-micro">{ft('pface.state')}</span> {self.name ? ft('pface.knownAs', { name: self.name }) : ft('pface.known')}
            </p>
            <p className="nx-set-hint">{self.createdAt ? ft('pface.since', { date: dayFmt.format(new Date(self.createdAt)) }) : ''}</p>
            <form className="nx-pface-rename" onSubmit={(e) => void rename(e)}>
              <label className="nx-visually-hidden" htmlFor={`${ids}-name`}>
                {ft('pface.name')}
              </label>
              <input id={`${ids}-name`} className="nx-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={ft('pface.namePh')} />
              <button type="submit" className="nx-btn nx-btn-small" disabled={act.busy || name.trim() === self.name}>
                {ft('pface.rename')}
              </button>
            </form>
            <div className="nx-set-actions">
              {canScan && step === 'idle' && (
                <button type="button" className="nx-btn nx-btn-small" onClick={() => { act.reset(); setStep('consent'); }}>
                  {ft('pface.retake')}
                </button>
              )}
              <ConfirmButton label={ft('pface.forget')} question={ft('pface.forgetQ')} yes={ft('pface.forget')} onConfirm={() => void forget()} disabled={act.busy} />
            </div>
          </div>
        </div>
      )}
      {state.kind === 'ready' && !self && step === 'idle' && (
        <>
          <p className="nx-set-hint">{canScan ? ft('pface.unknown') : ft('pface.unknownNoScan')}</p>
          {canScan && (
            <div className="nx-set-actions">
              <button type="button" className="nx-btn" onClick={() => { act.reset(); setStep('consent'); }}>
                {ft('pface.learn')}
              </button>
            </div>
          )}
        </>
      )}
      {state.kind === 'ready' && step !== 'idle' && (
        <div className="nx-pface-learn">
          {(step === 'consent' || step === 'taking') && (
            <>
              <ul className="nx-face-facts">
                <li>{ft('pface.factCamera')}</li>
                <li>{ft('pface.factKept')}</li>
                <li>{ft('pface.factAlbum')}</li>
                <li>{ft('pface.factRemove')}</li>
              </ul>
              {!self && (
                <label className="nx-field" htmlFor={`${ids}-new`}>
                  <span className="nx-set-label">{ft('pface.name')}</span>
                  <input id={`${ids}-new`} className="nx-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={ft('pface.namePh')} />
                </label>
              )}
              <div className="nx-set-actions">
                <button type="button" className="nx-btn nx-btn-ghost" disabled={step === 'taking'} onClick={close}>
                  {ft('enrol.notNow')}
                </button>
                <button type="button" className="nx-btn nx-btn-primary" disabled={step === 'taking'} onClick={() => void take()}>
                  {step === 'taking' ? ft('pface.taking') : ft('pface.take')}
                </button>
              </div>
            </>
          )}
          {(step === 'review' || step === 'reading') && (
            <>
              <img className="nx-pface-shot" src={shot} alt={ft('pface.shotAlt')} />
              <p className="nx-set-hint">{ft('pface.reviewHint')}</p>
              <div className="nx-set-actions">
                <button type="button" className="nx-btn nx-btn-ghost" disabled={step === 'reading'} onClick={close}>
                  {ft('pface.discard')}
                </button>
                <button type="button" className="nx-btn" disabled={step === 'reading'} onClick={() => void take()}>
                  {ft('pface.again')}
                </button>
                <button type="button" className="nx-btn nx-btn-primary" disabled={step === 'reading'} onClick={() => void use()}>
                  {step === 'reading' ? ft('pface.reading') : ft('pface.use')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
      <SaveStatus state={act.state} />
    </section>
  );
}

export interface WhoResult {
  enrolled: boolean;
  known: string[];
  unknown: number;
  unclear: number;
  faces: number;
}

/** The main process's answer to "who is in these faces" → what the page shows. */
export function readWho(raw: Record<string, unknown> | null | undefined): WhoResult | null {
  if (!raw || raw.ok !== true) return null;
  const known = (Array.isArray(raw.known) ? raw.known : []).map((k) => String((k as { name?: unknown })?.name || '').trim());
  return { enrolled: raw.enrolled === true, known, unknown: Math.max(0, Number(raw.unknown) || 0), unclear: Math.max(0, Number(raw.unclear) || 0), faces: Math.max(0, Number(raw.faces) || 0) };
}

export function whoText(who: WhoResult): string {
  if (!who.enrolled) return ft('pface.whoNoFace');
  if (who.faces === 0) return ft('pface.whoNone');
  const parts: string[] = [];
  for (const name of who.known) parts.push(name ? ft('pface.whoYouNamed', { name }) : ft('pface.whoYou'));
  if (who.unknown > 0) parts.push(who.unknown === 1 ? ft('pface.whoStranger') : ft('pface.whoStrangers', { n: who.unknown }));
  if (who.unclear > 0) parts.push(who.unclear === 1 ? ft('pface.whoUnclear') : ft('pface.whoUnclears', { n: who.unclear }));
  return parts.join(' ');
}

/**
 * "Who is in this picture?" for one opened picture memory: the faces are read in this window, the
 * face prints go to the main process, and it answers with who it knows. Nothing is saved.
 * Drawn only where this interface can read a face.
 */
export function WhoIsThis({ ipc, dataUrl, readFaces = readFacesIn }: { ipc: IpcClient; dataUrl: string; readFaces?: StillReader }) {
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setText('');
    setFailed(false);
  }, [dataUrl]);
  if (!faceMeshAvailable() || !dataUrl) return null;

  const ask = async () => {
    setBusy(true);
    setText('');
    setFailed(false);
    try {
      const faces = await readFaces(dataUrl);
      const who = readWho(await looseInvoke(ipc)('visual-memory:face-identify', { frames: [faces] }));
      if (who) setText(whoText(who));
      else setFailed(true);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };

  return (
    <div className="nx-pface-who">
      <button type="button" className="nx-btn nx-btn-small" disabled={busy} onClick={() => void ask()}>
        {busy ? ft('pface.whoBusy') : ft('pface.who')}
      </button>
      {text && (
        <p className="nx-set-hint" role="status">
          {text}
        </p>
      )}
      {failed && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {ft('pface.whoFailed')}
        </p>
      )}
    </div>
  );
}
