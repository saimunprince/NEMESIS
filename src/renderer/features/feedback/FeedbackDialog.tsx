import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { MAX_MESSAGE, MAX_VOICE_SECONDS, readSender, submitFeedback, type FeedbackFetch, type FeedbackResult, type Sender, type VoiceReason } from '../../services/feedback';
import { readOwnerConfig } from '../../services/ownerConfig';
import { Dialog } from '../../components/Dialog';
import { Icon } from '../../components/Icon';
import { ft, type FbKey } from './strings';
import { browserMedia, clock, useVoiceNote, type VoiceMedia, type VoiceProblem } from './useVoiceNote';
import '../../styles/feedback.css';

export interface FeedbackDialogProps {
  ipc: IpcClient;
  onClose: () => void;
  /** Tests replace the request that carries the feedback. */
  fetchImpl?: FeedbackFetch;
  /** Tests replace the microphone and the recorder. */
  media?: VoiceMedia | null;
}

const PROBLEMS: Record<Exclude<VoiceProblem, ''>, FbKey> = {
  unsupported: 'fb.voiceUnsupported',
  blocked: 'fb.voiceBlocked',
  'no-mic': 'fb.voiceNoMic',
  busy: 'fb.voiceBusy',
  failed: 'fb.voiceFailed',
  short: 'fb.voiceShort',
};

type View = { kind: 'form' } | { kind: 'sending' } | { kind: 'done'; voice: 'none' | 'stored' | 'dropped'; reason?: VoiceReason } | { kind: 'error'; text: string };

/** What the done screen says about a voice note that was not kept, by the server's reason. */
function droppedText(reason: VoiceReason | undefined): string {
  if (reason === 'bucket_missing') return ft('fb.sentNoVoiceBucket');
  if (reason === 'signed_out') return ft('fb.sentNoVoiceSignedOut');
  if (reason === 'upload_failed' || reason === 'voice_refused') return ft('fb.sentNoVoiceFailed');
  return ft('fb.sentNoVoice');
}

function failureText(result: Extract<FeedbackResult, { ok: false }>): string {
  if (result.reason === 'network') return ft('fb.failedNetwork');
  if (result.reason === 'voice_unreadable') return ft('fb.failedVoice');
  return result.reason ? ft('fb.failedWhy', { reason: result.reason }) : ft('fb.failed');
}

/**
 * Feedback to the makers: stars, a few words, and a voice note where this copy can keep one.
 * What is shown is what happened: nothing is sent before Send, and "sent" appears only after the
 * app's own route answered that it stored it.
 */
export function FeedbackDialog({ ipc, onClose, fetchImpl, media }: FeedbackDialogProps) {
  const [sender, setSender] = useState<Sender | null>(null);
  const [voiceOk, setVoiceOk] = useState(false);
  const [rating, setRating] = useState(0);
  const [message, setMessage] = useState('');
  const [typing, setTyping] = useState(false);
  const [view, setView] = useState<View>({ kind: 'form' });
  const [playing, setPlaying] = useState(false);
  const player = useRef<HTMLAudioElement>(null);
  const live = useRef(true);
  // `media` left out = the browser's own; null = none (the hook then says voice is not available).
  const voice = useVoiceNote(MAX_VOICE_SECONDS, media === undefined ? browserMedia() : media);

  useEffect(() => {
    live.current = true;
    void Promise.all([readSender(ipc), readOwnerConfig(ipc)]).then(([who, owner]) => {
      if (!live.current) return;
      setSender(who);
      setVoiceOk(owner.feedbackVoice);
    });
    return () => {
      live.current = false;
    };
  }, [ipc]);

  const sending = view.kind === 'sending';
  const recording = voice.phase === 'recording' || voice.phase === 'starting';
  const noDestination = sender?.destination === false;
  const canSend = Boolean(sender) && !noDestination && rating > 0 && !recording && (view.kind === 'form' || view.kind === 'error');
  const who = sender ? [sender.name, sender.email].filter(Boolean).join(' · ') : '';
  const showText = typing || !voiceOk;

  const send = async () => {
    if (!canSend || !sender) return;
    player.current?.pause();
    setView({ kind: 'sending' });
    const result = await submitFeedback(
      { rating, message, name: sender.name, email: sender.email, appVersion: sender.appVersion, voice: voiceOk ? voice.clip : null },
      fetchImpl ?? ((url, init) => window.fetch(url, init)),
    );
    if (!live.current) return;
    setView(result.ok ? { kind: 'done', voice: result.voice, reason: result.voiceReason } : { kind: 'error', text: failureText(result) });
  };

  const togglePlay = () => {
    const el = player.current;
    if (!el) return;
    if (!el.paused) {
      el.pause();
      return;
    }
    void el.play()?.catch?.(() => setPlaying(false));
  };

  if (view.kind === 'done') {
    return (
      <Dialog titleId="nx-fb-title" title={ft('fb.title')} kicker={ft('fb.kicker')} className="nx-fb" onClose={onClose}>
        <p className="nx-fb-done" role="status" data-voice={view.voice} data-reason={view.reason}>
          <Icon name={view.voice === 'dropped' ? 'alert' : 'check'} size={18} />
          <span>{view.voice === 'dropped' ? droppedText(view.reason) : ft(view.voice === 'stored' ? 'fb.sentVoice' : 'fb.sent')}</span>
        </p>
        <div className="nx-dlg-foot">
          <span />
          <button type="button" className="nx-btn nx-btn-primary" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog titleId="nx-fb-title" title={ft('fb.title')} kicker={ft('fb.kicker')} className="nx-fb" locked={sending} onClose={onClose}>
      {!sender && (
        <p className="nx-dlg-note" role="status">
          <span className="nx-spinner" aria-hidden="true" /> {ft('fb.checking')}
        </p>
      )}
      {noDestination && (
        <div className="nx-dlg-empty" role="status">
          <strong>{ft('fb.notSetUp')}</strong>
          {ft('fb.notSetUpHint')}
        </div>
      )}

      {voiceOk ? (
        <section className="nx-fb-voice" data-phase={voice.phase}>
          {recording ? (
            <>
              <p className="nx-fb-timer" role="timer" aria-live="off">
                {clock(voice.seconds)} / {clock(MAX_VOICE_SECONDS)}
              </p>
              <div className="nx-fb-rec">
                <button type="button" className="nx-icon-btn" aria-label={ft('fb.voiceDiscard')} title={ft('fb.voiceDiscard')} onClick={voice.cancel}>
                  <Icon name="close" size={16} />
                </button>
                <span className="nx-fb-meter" aria-hidden="true">
                  <span style={{ width: `${(voice.seconds / MAX_VOICE_SECONDS) * 100}%` }} />
                </span>
                <button type="button" className="nx-fb-stop" aria-label={ft('fb.voiceStop')} title={ft('fb.voiceStop')} disabled={voice.phase !== 'recording'} onClick={voice.stop}>
                  <Icon name="stop" size={18} />
                </button>
              </div>
              <p className="nx-dlg-note">{voice.phase === 'starting' ? ft('fb.voiceStarting') : ft('fb.voiceStopHint')}</p>
            </>
          ) : voice.clip ? (
            <div className="nx-fb-clip">
              {voice.clip.url && (
                <button type="button" className="nx-fb-play" aria-label={ft(playing ? 'fb.voicePause' : 'fb.voicePlay')} title={ft(playing ? 'fb.voicePause' : 'fb.voicePlay')} disabled={sending} onClick={togglePlay}>
                  {playing ? <span className="nx-fb-pause" aria-hidden="true" /> : <span className="nx-fb-tri" aria-hidden="true" />}
                </button>
              )}
              <span className="nx-fb-clip-name">{ft('fb.voiceNote', { time: clock(voice.clip.seconds) })}</span>
              <button type="button" className="nx-btn nx-btn-small" disabled={sending} onClick={() => void voice.start()}>
                <Icon name="refresh" size={14} />
                {ft('fb.voiceRedo')}
              </button>
              <button type="button" className="nx-icon-btn" aria-label={ft('fb.voiceDelete')} title={ft('fb.voiceDelete')} disabled={sending} onClick={voice.remove}>
                <Icon name="trash" size={16} />
              </button>
              {voice.clip.url && (
                <audio ref={player} src={voice.clip.url} preload="auto" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
              )}
            </div>
          ) : (
            <>
              <button type="button" className="nx-fb-mic" aria-label={ft('fb.voiceStart')} title={ft('fb.voiceStart')} disabled={sending || noDestination} onClick={() => void voice.start()}>
                <Icon name="mic" size={26} />
              </button>
              <p className="nx-fb-tap">{ft('fb.voiceTap')}</p>
              <p className="nx-dlg-note">{ft('fb.voiceLimit')}</p>
            </>
          )}
          {voice.problem && (
            <p className="nx-fb-problem" role="alert">
              {ft(PROBLEMS[voice.problem])}
            </p>
          )}
          <p className="nx-fb-micline" data-on={voice.micOn ? 'true' : undefined} role="status">
            <span className="nx-fb-dot" aria-hidden="true" />
            {voice.micOn ? ft('fb.micOn') : ft('fb.micIdle')}
          </p>
        </section>
      ) : (
        sender && !noDestination && <p className="nx-dlg-note nx-fb-novoice">{ft('fb.voiceOff')}</p>
      )}

      {showText ? (
        <div className="nx-fb-text">
          <div className="nx-fb-text-head">
            <label htmlFor="nx-fb-message">
              {ft(voiceOk && voice.clip ? 'fb.addWritten' : 'fb.messageLabel')} <span className="nx-dlg-note">{t('common.optional')}</span>
            </label>
            <span className="nx-dlg-note" aria-hidden="true">
              {message.length}/{MAX_MESSAGE}
            </span>
          </div>
          <textarea
            id="nx-fb-message"
            className="nx-input nx-fb-area"
            rows={4}
            value={message}
            maxLength={MAX_MESSAGE}
            disabled={sending || noDestination}
            placeholder={ft('fb.placeholder')}
            onChange={(e) => setMessage(e.target.value.slice(0, MAX_MESSAGE))}
          />
        </div>
      ) : (
        <button type="button" className="nx-btn nx-btn-ghost nx-fb-type" disabled={sending || noDestination} onClick={() => setTyping(true)}>
          <Icon name="edit" size={14} />
          {ft(voice.clip ? 'fb.addWritten' : 'fb.typeInstead')}
        </button>
      )}

      <fieldset className="nx-stars nx-fb-stars" disabled={sending || noDestination}>
        <legend className="nx-micro">{ft('fb.rate')}</legend>
        <div className="nx-fb-stars-line">
          <div className="nx-stars-row">
            {[1, 2, 3, 4, 5].map((n) => (
              <label key={n} className="nx-star" data-on={n <= rating ? 'true' : undefined}>
                <input type="radio" name="nx-fb-rating" value={n} checked={rating === n} onChange={() => setRating(n)} aria-label={t(n === 1 ? 'feedback.star' : 'feedback.stars', { n })} />
                <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
                  <path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 17.1 6.6 20l1.1-6.1L3.2 9.6l6.1-.8z" />
                </svg>
              </label>
            ))}
          </div>
          <span className="nx-dlg-note" aria-live="polite">
            {rating ? ft('fb.rated', { n: rating }) : message.trim() || voice.clip ? ft('fb.tapStarToSend') : ft('fb.tapStar')}
          </span>
        </div>
      </fieldset>

      {view.kind === 'error' && (
        <p className="nx-dlg-alert" role="alert">
          <Icon name="alert" size={16} />
          <span>{view.text}</span>
        </p>
      )}

      <div className="nx-dlg-foot">
        <p className="nx-dlg-note nx-fb-who">{sender ? (who ? ft('fb.sendingAs', { name: who }) : ft('fb.noName')) : ''}</p>
        <button type="button" className="nx-btn nx-btn-primary" disabled={!canSend} title={recording ? ft('fb.stopFirst') : rating ? undefined : ft('fb.tapStarToSend')} onClick={() => void send()}>
          {sending ? (
            <>
              <span className="nx-spinner" aria-hidden="true" /> {ft('fb.sending')}
            </>
          ) : (
            <>
              <Icon name="send" size={15} />
              {view.kind === 'error' ? ft('fb.retry') : voiceOk && voice.clip ? ft('fb.sendVoice') : ft('fb.send')}
            </>
          )}
        </button>
      </div>
      <p className="nx-dlg-note nx-fb-privacy">{ft('fb.privacy')}</p>
    </Dialog>
  );
}
