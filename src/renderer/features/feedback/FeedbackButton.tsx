import { useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { FeedbackFetch } from '../../services/feedback';
import { FeedbackDialog } from './FeedbackDialog';
import { ft } from './strings';
import type { VoiceMedia } from './useVoiceNote';
import '../../styles/feedback.css';

/**
 * "Feedback" in the top bar, as the classic interface has it at the left. It owns its window: the
 * window is drawn over the app (not inside the bar), and closing it gives the focus back here.
 */
export function FeedbackButton({ ipc, fetchImpl, media }: { ipc: IpcClient; fetchImpl?: FeedbackFetch; media?: VoiceMedia | null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="nx-btn nx-btn-ghost nx-fb-btn" data-tour="feedback" aria-haspopup="dialog" aria-expanded={open} title={ft('fb.button')} onClick={() => setOpen(true)}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="M5 5h14v10H9.5L5 19V5Z M12 8.2l.9 1.9 2 .3-1.5 1.4.4 2-1.8-1-1.8 1 .4-2-1.5-1.4 2-.3z" />
        </svg>
        <span>{ft('fb.button')}</span>
      </button>
      {open && <FeedbackDialog ipc={ipc} fetchImpl={fetchImpl} media={media} onClose={() => setOpen(false)} />}
    </>
  );
}
