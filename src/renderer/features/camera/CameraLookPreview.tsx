import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { dismissLook, useLookView } from '../../services/cameraLook';
import { lk, type LookKey } from './strings';
import '../../styles/camera-look.css';

/**
 * On screen for as long as a "look at this" photo is being taken: the live camera (so the user
 * sees what will be sent), then a flash and the photo itself with "sent only to your assistant,
 * not saved", or why no photo was taken. The camera is already off while the photo shows.
 * Mounted once next to the privacy strip; it renders nothing while idle.
 */
export function CameraLookPreview() {
  const view = useLookView();
  const video = useRef<HTMLVideoElement>(null);
  const stream = view.phase === 'live' ? view.stream : null;

  useEffect(() => {
    const el = video.current;
    if (!el || !stream) return;
    el.srcObject = stream;
    void el.play?.()?.catch?.(() => {
      /* the photo is taken from the stream itself, the preview is only for the user */
    });
    return () => {
      el.srcObject = null;
    };
  }, [stream]);

  if (view.phase === 'idle' || typeof document === 'undefined') return null;
  const live = view.phase === 'live';
  return createPortal(
    <div className="nx-look" data-phase={view.phase} role="status" aria-live="polite">
      <div className="nx-look-head">
        <span className="nx-look-dot" aria-hidden="true" data-on={live ? 'true' : undefined} />
        <span>{live ? lk('look.live') : view.phase === 'taken' ? lk('look.taken') : lk('look.failed')}</span>
        {!live && (
          <button type="button" className="nx-look-close" onClick={dismissLook}>
            {lk('look.close')}
          </button>
        )}
      </div>
      {live && <video ref={video} className="nx-look-media" muted playsInline aria-hidden="true" />}
      {view.phase === 'taken' && (
        <>
          <img className="nx-look-media" src={view.dataUrl} alt="" />
          <span className="nx-look-flash" aria-hidden="true" />
          <p className="nx-look-note">{lk('look.sentNote')}</p>
        </>
      )}
      {view.phase === 'failed' && <p className="nx-look-note">{lk(`look.err.${view.reason}` as LookKey)}</p>}
    </div>,
    document.body,
  );
}
