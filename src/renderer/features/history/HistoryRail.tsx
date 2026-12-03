import { t } from '../../i18n';
import type { Chat } from '../../state/chats';
import type { Message } from '../../state/chatMachine';
import { titleOf } from '../../state/chats';

interface Props {
  chats: Chat[];
  activeChatId: string;
  currentMessages: Message[];
  onOpen: (id: string) => void;
}

/** The chats of this app session, newest first; the open one is marked. */
export function HistoryRail({ chats, activeChatId, currentMessages, onOpen }: Props) {
  const listed = chats.some((c) => c.id === activeChatId);
  const currentTitle = titleOf(currentMessages);
  if (!chats.length && !currentTitle) return <p className="nx-panel-empty">{t('history.empty')}</p>;
  return (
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
                {current ? t('history.current') : t('history.messages', { count: chat.messages.filter((m) => m.role === 'user' || m.role === 'assistant').length })}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
