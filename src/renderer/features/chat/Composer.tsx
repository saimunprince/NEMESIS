import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import { Icon } from '../../components/Icon';
import type { ChatState } from '../../state/chatMachine';
import type { IpcClient } from '../../services/ipc';
import { useLane } from '../../services/lane';
import { lx } from '../lane/strings';
import { MAX_ATTACHMENTS, pastedPictures, pickAttachments, withAttachments, withCameraAsk, type Attachment } from '../../services/attachments';
import { CameraAskButton } from '../camera/CameraAskButton';
import { useVoiceNote } from '../../services/voiceNote';
import { lk } from '../camera/strings';

interface Props {
  state: ChatState;
  onSend: (text: string) => void;
  onStop: () => void;
  /** With it the box can attach files (button, or a pasted picture). */
  ipc?: IpcClient;
  /** Called while the box holds words (each change): lets the home get ready before the send. */
  onTyping?: () => void;
}

const MAX_HEIGHT = 168;

/** The text box: Enter sends, Shift + Enter breaks the line, Escape stops a running reply. */
export function Composer({ state, onSend, onStop, ipc, onTyping }: Props) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const busy = state.turn !== 'idle' || state.botSpeaking;
  // The box says who gets the message: Jarvis Voice, or the classic lane's work desk.
  const lane = useLane();
  const voiceNote = useVoiceNote();

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [text]);

  const submit = () => {
    // Files still being added would miss this message and ride on the next one.
    if (attaching) return;
    if (!text.trim() && !files.length) return;
    onSend(withAttachments(text, files));
    setText('');
    setFiles([]);
    setAttachError('');
    box.current?.focus();
  };

  // The camera button: the same message, plus "take one photo and look" for the assistant.
  const askWithCamera = () => {
    if (attaching) return;
    onSend(withCameraAsk(withAttachments(text.trim() || lk('look.defaultAsk'), files)));
    setText('');
    setFiles([]);
    setAttachError('');
    box.current?.focus();
  };

  const take = async (job: Promise<{ ok: true; files: Attachment[] } | { ok: false; code: string }>) => {
    setAttaching(true);
    setAttachError('');
    const result = await job;
    setAttaching(false);
    if (result.ok) setFiles((cur) => [...cur, ...result.files].slice(0, MAX_ATTACHMENTS));
    else setAttachError(t('attach.failed'));
    box.current?.focus();
  };

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!ipc) return;
    const pictures = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/')).slice(0, MAX_ATTACHMENTS - files.length);
    if (!pictures.length) return;
    e.preventDefault();
    void take(pastedPictures(ipc, pictures));
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape' && busy) {
      e.preventDefault();
      onStop();
    }
  };

  return (
    <form
      className="nx-composer"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {ipc && (
        <button type="button" className="nx-icon-btn nx-attach-btn" onClick={() => void take(pickAttachments(ipc, MAX_ATTACHMENTS - files.length))} disabled={attaching || files.length >= MAX_ATTACHMENTS} aria-label={t('attach.add')} title={files.length >= MAX_ATTACHMENTS ? t('attach.full', { max: MAX_ATTACHMENTS }) : t('attach.add')}>
          <Icon name="plus" size={16} />
        </button>
      )}
      <div className="nx-field">
        {(files.length > 0 || attachError) && (
          <ul className="nx-attach-list" aria-label={t('attach.list')}>
            {files.map((f, i) => (
              <li key={`${f.path}-${i}`} className="nx-attach-chip">
                <span title={f.name}>{f.name}</span>
                <button type="button" onClick={() => setFiles((cur) => cur.filter((_, at) => at !== i))} aria-label={t('attach.remove', { name: f.name })}>
                  <Icon name="close" size={11} />
                </button>
              </li>
            ))}
            {attachError && (
              <li className="nx-attach-error" role="alert">
                {attachError}
              </li>
            )}
          </ul>
        )}
        <label htmlFor="nx-input" className="nx-visually-hidden">
          {t('composer.label')}
        </label>
        <textarea
          id="nx-input"
          ref={box}
          rows={1}
          value={text}
          placeholder={lane === 'classic' ? lx('lane.placeholderClassic') : lx('lane.placeholderNew')}
          aria-describedby="nx-input-hint"
          onChange={(e) => {
            setText(e.target.value);
            if (e.target.value.trim()) onTyping?.();
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          autoFocus
        />
        <span id="nx-input-hint" className="nx-visually-hidden">
          {t('composer.hint')}
        </span>
        {/* e.g. the expressive voice fell back to the standard one: a status line, once per session. */}
        {voiceNote && (
          <p className="nx-voice-note" role="status">
            {voiceNote}
          </p>
        )}
        {/* Stop was pressed and the engine has not answered yet: said as it is, not as "stopped". */}
        {state.stopping && (
          <p className="nx-voice-note nx-stopping-note" role="status">
            {t('composer.stopping')}
          </p>
        )}
      </div>
      {/* Only the new voice has the camera tool; the classic work desk does not. */}
      {lane !== 'classic' && <CameraAskButton onAsk={askWithCamera} disabled={attaching} />}
      {busy && (
        <button type="button" className="nx-icon-btn nx-stop-btn" onClick={onStop} aria-label={t('composer.stop')} title={t('composer.stopHint')}>
          <Icon name="stop" size={16} />
        </button>
      )}
      <button type="submit" className="nx-send-btn" disabled={!text.trim() && !files.length} aria-label={t('composer.send')} title={!text.trim() && !files.length ? t('why.typeFirst') : t('composer.send')}>
        <Icon name="send" size={18} />
      </button>
    </form>
  );
}
