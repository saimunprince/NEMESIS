import { lk } from './strings';
import '../../styles/camera-look.css';

/**
 * The camera button by the chat box: sends the typed words (or "What am I showing you?") and asks
 * the assistant to take ONE webcam photo before it answers. The camera itself turns on only when
 * the assistant takes the photo, with the camera flag and the on-screen preview.
 */
export function CameraAskButton({ onAsk, disabled = false }: { onAsk: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="nx-icon-btn nx-look-btn" onClick={onAsk} disabled={disabled} aria-label={lk('look.button')} title={`${lk('look.button')}. ${lk('look.buttonHint')}`}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h1.6l1.5-2h6.8l1.5 2h1.6A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" />
        <circle cx="12" cy="13" r="3.6" />
      </svg>
    </button>
  );
}
