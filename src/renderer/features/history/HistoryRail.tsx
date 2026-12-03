import { t } from '../../i18n';
import type { Chat } from '../../state/chats';
import type { Message } from '../../state/chatMachine';
import { titleOf } from '../../state/chats';
import type { PastChat } from './pastChats';

interface Props {
  chats: Chat[];
  activeChatId: string;
  currentMessages: Message[];
  onOpen: (id: string) => void;
  /** Earlier chats from the app's chat file: null while loading, a string when it failed. */
  past?: PastChat[] | string | null;
  onOpenPast?: (chat: PastChat) => void;
  /** Why this session's chats could not be saved to the chat file ('' = fine). */
  saveError?: string;
}

const count = (n: number) => (n === 1 ? t('history.oneMessage') : t('history.messages', { count: n }));

const dayFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

/** The chats of this app session, newest first (the open one is marked), then earlier saved chats. */
export function HistoryRail({ chats, activeChatId, currentMessages, onOpen, past, onOpenPast, saveError }: Props) {
  const listed = chats.some((c) => c.id === activeChatId);
  const currentTitle = titleOf(currentMessages);
  const showPast = past !== undefined;
  return (
    <>
      {!chats.length && !currentTitle ? (
        <p className="nx-panel-empty">{showPast ? t('history.sessionEmpty') : t('history.empty')}</p>
      ) : (
        <ul className="nx-rail-list" aria-label={t('history.title')}>
          {!listed && currentTitle && (
            <li>
              <button type="button" className="nx-rail-item" aria-current="true">
                <span className="nx-rail-item-title">{currentTitle}</span>
                <span className="nx-micro nx-rail-item-meta">{t('history.current')}</span>
              </button>
            </li>
          )}
          {chats.map((chat) => {
            const current = chat.id === activeChatId;
            return (
              <li key={chat.id}>
                <button type="button" className="nx-rail-item" aria-current={current ? 'true' : undefined} onClick={() => onOpen(chat.id)}>
                  <span className="nx-rail-item-title">{chat.title || t('history.untitled')}</span>
                  <span className="nx-micro nx-rail-item-meta">
                    {current ? t('history.current') : count(chat.messages.filter((m) => m.role === 'user' || m.role === 'assistant').length)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {saveError && (
        <p className="nx-panel-empty" data-kind="error" role="alert">
          {saveError}
        </p>
      )}
      {showPast && (
        <>
          <h3 className="nx-micro nx-rail-sub">{t('history.earlier')}</h3>
          {past === null && <p className="nx-panel-empty">…</p>}
          {typeof past === 'string' && <p className="nx-panel-empty">{past}</p>}
          {Array.isArray(past) && !past.length && <p className="nx-panel-empty">{t('history.earlierEmpty')}</p>}
          {Array.isArray(past) && past.length > 0 && (
            <ul className="nx-rail-list nx-rail-past" aria-label={t('history.earlier')}>
              {past.map((chat) => (
                <li key={chat.id}>
                  <button type="button" className="nx-rail-item" onClick={() => onOpenPast?.(chat)}>
                    <span className="nx-rail-item-title">{chat.title}</span>
                    <span className="nx-micro nx-rail-item-meta">
                      {chat.at ? `${dayFmt.format(new Date(chat.at))} · ` : ''}
                      {count(chat.messages.length)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
