import { splitAttachments } from '../../services/attachments';
import { memo, useEffect, useLayoutEffect, useRef } from 'react';
import { t } from '../../i18n';
import { Icon } from '../../components/Icon';
import type { Message } from '../../state/chatMachine';
import { displayText } from '../../state/displayText';

// Memoised: the chat state keeps the identity of messages that did not change, so a new token redraws one row, not all.
const Row = memo(function Row({ message }: { message: Message }) {
  switch (message.role) {
    case 'user':
      return (
        <li className="nx-msg nx-msg-user">
          <span className="nx-micro nx-msg-who">
            {t('chat.you')}
            {message.via === 'voice' && <span className="nx-msg-flag"> · {t('chat.spoken')}</span>}
          </span>
          <p className="nx-msg-text">{splitAttachments(message.text).text}</p>
          {splitAttachments(message.text).names.length > 0 && (
            <ul className="nx-attach-list nx-msg-files">
              {splitAttachments(message.text).names.map((name, i) => (
                <li key={`${name}-${i}`} className="nx-attach-chip">
                  <span>{name}</span>
                </li>
              ))}
            </ul>
          )}
        </li>
      );
    case 'assistant':
      return (
        <li className="nx-msg nx-msg-bot" aria-busy={message.live ? 'true' : undefined}>
          <span className="nx-micro nx-msg-who">
            {t('chat.jarvis')}
            {message.stopped && <span className="nx-msg-flag"> · {t('chat.stopped')}</span>}
          </span>
          <p className="nx-msg-text">
            {displayText(message.text)}
            {message.live && <span className="nx-caret" aria-hidden="true" />}
          </p>
        </li>
      );
    case 'tool':
      return (
        <li className="nx-tool" data-state={message.live ? 'running' : message.failed ? 'failed' : 'done'}>
          <span className="nx-tool-mark" aria-hidden="true">
            {message.live ? <span className="nx-spinner" /> : <Icon name={message.failed ? 'close' : 'check'} size={13} />}
          </span>
          <span className="nx-tool-text">
            <span className="nx-tool-label">{message.text}</span>
            {message.detail && <span className="nx-tool-detail">{message.detail}</span>}
          </span>
          <span className="nx-micro nx-tool-state">{message.live ? t('chat.toolRunning') : message.failed ? t('chat.toolFailed') : t('chat.toolDone')}</span>
        </li>
      );
    case 'notice':
      return (
        <li className="nx-notice">
          <span>{message.text}</span>
        </li>
      );
    case 'error':
      return (
        <li className="nx-error" role="alert">
          <Icon name="alert" size={16} />
          <span>
            <span className="nx-error-title">{message.text}</span>
            {message.detail && <span className="nx-error-detail">{message.detail}</span>}
          </span>
        </li>
      );
    default:
      return null;
  }
});

/** The conversation, oldest first. Follows new text unless the user has scrolled up to read. */
export function MessageList({ messages, children }: { messages: Message[]; children?: React.ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onScroll = () => {
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  return (
    <div ref={scroller} className="nx-scroll" tabIndex={0} aria-label={t('chat.label')}>
      <ol className="nx-log" role="log" aria-live="polite" aria-relevant="additions text">
        {messages.map((m) => (
          <Row key={m.id} message={m} />
        ))}
      </ol>
      {children}
    </div>
  );
}
