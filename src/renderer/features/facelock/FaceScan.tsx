import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { faultKind, type CameraError, type CameraUse, type SavedCamera } from '../../services/camera';
import { createFaceEngine, type FaceEngine } from '../../services/face/engine';
import type { FaceFrame } from '../../services/face/geometry';
import type { PrintFn } from './scan';
import { ft, type FaceKey } from './faceStrings';
import '../../styles/face.css';

export type ScanProblem = CameraError | 'no_mesh' | 'models';

const PROBLEM_TEXT: Record<ScanProblem, FaceKey> = {
  denied: 'face.camDenied',
  missing: 'face.camMissing',
  busy: 'face.camBusy',
  virtual: 'face.camVirtual',
  black: 'face.camFailed',
  no_frame: 'face.camFailed',
  failed: 'face.camFailed',
  no_mesh: 'face.noMesh',
  models: 'face.modelsFailed',
};

export function problemText(problem: ScanProblem): string {
  return ft(PROBLEM_TEXT[problem]);
}

interface Props {
  why: CameraUse;
  saved: SavedCamera | null;
  /** The camera is wanted. False turns it off at once. */
  active: boolean;
  /** Every camera reading, about 30 times a second while the camera is on. */
  onFrame: (frame: FaceFrame, now: number, print: PrintFn) => void;
  /** The camera or the models cannot be used (`null` = fine again). */
  onProblem?: (problem: ScanProblem | null) => void;
  /** Words over the picture: what to do now. */
  children?: ReactNode;
  /** Tests only. */
  engine?: () => FaceEngine;
}

/**
 * The live camera view for a face scan. It says "Camera on" for exactly as long as the camera is
 * on, turns the camera off when it is not wanted, when the window is hidden and when it leaves the
 * page, and shows the picture only on this screen: no frame is stored or sent from here.
 */
export function FaceScan({ why, saved, active, onFrame, onProblem, children, engine: makeEngine = createFaceEngine }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const engine = useRef<FaceEngine | null>(null);
  const [models, setModels] = useState<'loading' | 'ready' | 'no_mesh' | 'models'>('loading');
  const [camera, setCamera] = useState<{ on: boolean; label: string; error: CameraError | null }>({ on: false, label: '', error: null });
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  const [round, setRound] = useState(0);
  const frameRef = useRef(onFrame);
  frameRef.current = onFrame;
  const problemRef = useRef(onProblem);
  problemRef.current = onProblem;

  // The models: loaded once for this screen, released with it.
  useEffect(() => {
    const e = makeEngine();
    engine.current = e;
    let alive = true;
    e.load().then(
      () => alive && setModels('ready'),
      (err: unknown) => alive && setModels(err instanceof Error && err.message === 'no_mesh' ? 'no_mesh' : 'models'),
    );
    return () => {
      alive = false;
      engine.current = null;
      e.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onVisible = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // The camera: on only while wanted, visible and able to read a face.
  const wanted = active && visible && models === 'ready';
  useEffect(() => {
    const e = engine.current;
    const el = video.current;
    if (!e || !el || !wanted) return undefined;
    let alive = true;
    e.start(el, why, saved).then(
      ({ label }) => alive && setCamera({ on: true, label, error: null }),
      (err: unknown) => alive && setCamera({ on: false, label: '', error: faultKind(err) }),
    );
    return () => {
      alive = false;
      e.stop();
      setCamera((c) => (c.on ? { on: false, label: '', error: null } : c));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, why, saved?.id, round]);

  // The frame loop.
  useEffect(() => {
    if (!camera.on) return undefined;
    let stopped = false;
    let handle = 0;
    const raf = typeof requestAnimationFrame === 'function';
    const tick = () => {
      if (stopped) return;
      const e = engine.current;
      if (e?.cameraOn) {
        const now = performance.now();
        frameRef.current(e.read(now), now, (lm) => e.print(lm));
      }
      handle = raf ? requestAnimationFrame(tick) : window.setTimeout(tick, 33);
    };
    tick();
    return () => {
      stopped = true;
      if (raf) cancelAnimationFrame(handle);
      else clearTimeout(handle);
    };
  }, [camera.on]);

  const problem: ScanProblem | null = models === 'no_mesh' || models === 'models' ? models : camera.error;
  useEffect(() => {
    problemRef.current?.(problem);
  }, [problem]);

  return (
    <div className="nx-face-scan">
      <div className="nx-face-view" data-on={camera.on ? 'true' : undefined}>
        {/* Mirrored like a mirror, so moving left looks like moving left. */}
        <video ref={video} className="nx-face-video" muted playsInline aria-hidden="true" />
        {camera.on && children && <div className="nx-face-over">{children}</div>}
        {!camera.on && !problem && <p className="nx-face-wait">{models === 'loading' ? ft('face.loading') : active ? ft('face.starting') : ft('face.camIdle')}</p>}
      </div>
      <p className="nx-face-cam" role="status" data-on={camera.on ? 'true' : undefined}>
        <span className="nx-face-cam-dot" aria-hidden="true" />
        {camera.on ? (camera.label ? ft('face.camOnNamed', { name: camera.label }) : ft('face.camOn')) : ft('face.camOff')}
      </p>
      {problem && (
        <div className="nx-face-problem">
          <p role="alert">{problemText(problem)}</p>
          {problem !== 'no_mesh' && problem !== 'models' && (
            <button type="button" className="nx-btn nx-btn-small" onClick={() => { setCamera({ on: false, label: '', error: null }); setRound((n) => n + 1); }}>
              {ft('face.retryCamera')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
