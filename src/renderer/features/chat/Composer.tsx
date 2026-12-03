import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import { Icon } from '../../components/Icon';
import type { ChatState } from '../../state/chatMachine';

interface Props {
  state: ChatState;
  onSend: (text: string) => void;
  onStop: () => void;
}

const MAX_HEIGHT = 168;

/** The text box: Enter sends, Shift + Enter breaks the line, Escape stops a running reply. */
export function Composer({ state, onSend, onStop }: Props) {
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const busy = state.turn !== 'idle' || state.botSpeaking;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [text]);

  const submit = () => {
    if (!text.trim()) return;
    onSend(text);
    setText('');
    box.current?.focus();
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
      <div className="nx-field">
        <label htmlFor="nx-input" className="nx-visually-hidden">
          {t('composer.label')}
        </label>
        <textarea
          id="nx-input"
          ref={box}
          rows={1}
          value={text}
          placeholder={t('composer.placeholder')}
          aria-describedby="nx-input-hint"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          autoFocus
        />
        <span id="nx-input-hint" className="nx-visually-hidden">
          {t('composer.hint')}
        </span>
      </div>
      {busy && (
        <button type="button" className="nx-icon-btn nx-stop-btn" onClick={onStop} aria-label={t('composer.stop')} title={t('composer.stopHint')}>
          <Icon name="stop" size={16} />
        </button>
      )}
      <button type="submit" className="nx-send-btn" disabled={!text.trim()} aria-label={t('composer.send')} title={t('composer.send')}>
        <Icon name="send" size={18} />
      </button>
    </form>
  );
}
