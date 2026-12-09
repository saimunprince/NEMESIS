import { useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { FaceLockReply, FaceLockStatusRaw } from '../../types/ipc';
import { CAMERA_KEYS, readSavedCamera } from '../../services/camera';
import type { FaceEngine } from '../../services/face/engine';
import type { FaceFrame, Hint } from '../../services/face/geometry';
import { FaceScan } from './FaceScan';
import { UnlockScan, type PrintFn, type UnlockPhase } from './scan';
import { hintText } from './EnrolDialog';
import { ft } from './faceStrings';

/** After "not recognised": how long the message stays before the next try starts. */
export const RETRY_MS = 2600;

type Invoke = (channel: string, args?: unknown) => Promise<FaceLockReply | null | undefined>;

interface Props {
  ipc: IpcClient;
  /** A lockout is counting down: no camera, no tries. */
  waiting: boolean;
  onStatus: (raw: FaceLockStatusRaw | undefined) => void;
  /** Tests only. */
  engine?: () => FaceEngine;
}

/**
 * Face unlock on the lock screen. The camera reads the face as points, one blink proves a live
 * person, and three or four face prints (numbers) go to the main process, which decides. A wrong
 * face counts as a failed try there, exactly like a wrong PIN. The PIN box below stays usable the
 * whole time, and "Turn the camera off" stops the camera at once.
 */
export function FaceUnlock({ ipc, waiting, onStatus, engine }: Props) {
  const [on, setOn] = useState(true);
  const [phase, setPhase] = useState<UnlockPhase>('search');
  const [hint, setHint] = useState<Hint>('none');
  const [refused, setRefused] = useState(false);
  const timer = useRef(0);
  const alive = useRef(true);
  const saved = useRef(readSavedCamera(CAMERA_KEYS.faceLock)).current;
  const scan = useRef<UnlockScan | null>(null);

  const send = async (probes: number[][]) => {
    setPhase('sent');
    const reply = await (ipc.invoke as unknown as Invoke)('facelock:verify-face', { embeddings: probes, purpose: 'unlock' });
    if (!alive.current) return;
    onStatus(reply?.status);
    if (reply?.ok === true || reply?.reason === 'not_enabled') return;
    const reason = reply?.reason || '';
    // A refused or broken request is not a try: just look again.
    if (!reply || reason === 'unavailable' || reason === 'bad_input' || reason === 'forbidden' || reason === 'lockout' || reason === 'error') {
      scan.current?.reset();
      return;
    }
    setRefused(true);
    timer.current = window.setTimeout(() => {
      setRefused(false);
      scan.current?.reset();
    }, RETRY_MS);
  };
  const sendRef = useRef(send);
  sendRef.current = send;
  if (!scan.current) scan.current = new UnlockScan((probes) => void sendRef.current(probes));

  useEffect(
    () => () => {
      alive.current = false;
      clearTimeout(timer.current);
      scan.current?.reset();
    },
    [],
  );

  const onFrame = (frame: FaceFrame, now: number, print: PrintFn) => {
    const s = scan.current!;
    s.frame(frame, now, print);
    setPhase((p) => (p === s.phase ? p : s.phase));
    setHint((h) => (h === s.hint ? h : s.hint));
  };

  const active = on && !waiting;
  const line = refused
    ? ft('unlock.refused')
    : phase === 'sent'
      ? ft('unlock.checking')
      : phase === 'capture'
        ? ft('unlock.reading')
        : phase === 'liveness'
          ? ft('unlock.blink')
          : phase === 'acquire'
            ? ft('unlock.hold')
            : ft('unlock.search');

  return (
    <div className="nx-lock-face">
      {active ? (
        <>
          <FaceScan why="facelock" saved={saved} active onFrame={onFrame} engine={engine} />
          <p className="nx-face-say" role="status" data-tone={refused ? 'bad' : undefined}>
            {line}
            {!refused && phase !== 'sent' && phase !== 'search' && hintText(hint) && <em> {hintText(hint)}</em>}
          </p>
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => setOn(false)}>
            {ft('unlock.cameraOff')}
          </button>
        </>
      ) : (
        <>
          <p className="nx-face-cam" role="status">
            <span className="nx-face-cam-dot" aria-hidden="true" />
            {ft('face.camOff')}
          </p>
          {!waiting && (
            <button type="button" className="nx-btn nx-btn-small" onClick={() => { scan.current?.reset(); setPhase('search'); setOn(true); }}>
              {ft('unlock.useFace')}
            </button>
          )}
        </>
      )}
      <p className="nx-face-foot">{ft('face.onDevice')}</p>
    </div>
  );
}
