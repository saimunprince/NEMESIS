import { useId, useState, useSyncExternalStore } from 'react';
import { t, dateFormat } from '../../i18n';
import { cx, type CxKey } from '../chat/strings';
import type { Chat } from '../../state/chats';
import type { Message } from '../../state/chatMachine';
import { titleOf } from '../../state/chats';
import { chatMatches, onRename, renameVersion, renamedTitle, type PastChat } from './pastChats';
import '../../styles/chat-extras.css';

// Words come from features/chat/strings.ts until the shared tables carry these keys.
const s = (key: string, vars?: Record<string, string | number>) => cx(key as CxKey, vars);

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

const dayFmt = dateFormat({ day: 'numeric', month: 'short' });

/** The chats of this app session, newest first (the open one is marked), then earlier saved chats. A search box narrows both lists. */
export function HistoryRail({ chats, activeChatId, currentMessages, onOpen, past, onOpenPast, saveError }: Props) {
  const [query, setQuery] = useState('');
  const searchId = useId();
  // Redraw when a saved chat was renamed on this page.
  useSyncExternalStore(onRename, renameVersion, renameVersion);
  const q = query.trim();
  const listed = chats.some((c) => c.id === activeChatId);
  const currentTitle = titleOf(currentMessages);
  const showPast = past !== undefined;
  const shownChats = q ? chats.filter((c) => chatMatches({ title: c.title, messages: c.messages.filter((m) => m.role === 'user' || m.role === 'assistant') }, q)) : chats;
  const showCurrent = !listed && Boolean(currentTitle) && (!q || chatMatches({ title: currentTitle, messages: currentMessages.filter((m) => m.role === 'user' || m.role === 'assistant') }, q));
  const pastList = Array.isArray(past) ? past.map((c) => ({ ...c, title: renamedTitle(c.id) ?? c.title })) : null;
  const shownPast = pastList && q ? pastList.filter((c) => chatMatches(c, q)) : pastList;
  const anything = chats.length > 0 || Boolean(currentTitle) || (pastList?.length ?? 0) > 0;
  return (
    <>
      {anything && (
        <div className="nx-rail-search">
          <label htmlFor={searchId} className="nx-visually-hidden">
            {s('history.search')}
          </label>
          <input id={searchId} type="search" className="nx-input" value={query} placeholder={s('history.search')} onChange={(e) => setQuery(e.target.value)} />
        </div>
      )}
      {!chats.length && !currentTitle ? (
        <p className="nx-panel-empty">{showPast ? t('history.sessionEmpty') : t('history.empty')}</p>
      ) : !shownChats.length && !showCurrent ? (
        <p className="nx-panel-empty">{s('history.noMatchSession')}</p>
      ) : (
        <ul className="nx-rail-list" aria-label={t('history.title')}>
          {showCurrent && (
            <li>
              <button type="button" className="nx-rail-item" aria-current="true" onClick={() => onOpen(activeChatId)}>
                <span className="nx-rail-item-title" title={currentTitle}>{currentTitle}</span>
                <span className="nx-micro nx-rail-item-meta">{t('history.current')}</span>
              </button>
            </li>
          )}
          {shownChats.map((chat) => {
            const current = chat.id === activeChatId;
            return (
              <li key={chat.id}>
                <button type="button" className="nx-rail-item" aria-current={current ? 'true' : undefined} onClick={() => onOpen(chat.id)}>
                  <span className="nx-rail-item-title" title={chat.title || t('history.untitled')}>{chat.title || t('history.untitled')}</span>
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
          {pastList && !pastList.length && <p className="nx-panel-empty">{t('history.earlierEmpty')}</p>}
          {pastList && pastList.length > 0 && !shownPast!.length && <p className="nx-panel-empty">{s('history.noMatchEarlier')}</p>}
          {shownPast && shownPast.length > 0 && (
            <ul className="nx-rail-list nx-rail-past" aria-label={t('history.earlier')}>
              {shownPast.map((chat) => (
                <li key={chat.id}>
                  <button type="button" className="nx-rail-item" onClick={() => onOpenPast?.(chat)}>
                    <span className="nx-rail-item-title" title={chat.title}>{chat.title}</span>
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
