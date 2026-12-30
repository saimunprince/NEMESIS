import { splitAttachments } from '../../services/attachments';
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { t, dateFormat } from '../../i18n';
import { cx, type CxKey } from './strings';
import { Icon } from '../../components/Icon';
import type { MemoryRef, Message } from '../../state/chatMachine';
import { MemoriesChip, memoriesByReply } from '../assist/MemoriesChip';
import { ax } from '../assist/strings';
import { replyMarkdown, replyText } from './replyText';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';
import { copyText } from '../../services/copyText';
import { Markdown } from '../windows/markdown';
import { FileCard } from '../docs/FileCard';
import '../../styles/chat-extras.css';

// Words come from features/chat/strings.ts until the shared tables carry these keys.
const s = (key: string, vars?: Record<string, string | number>) => cx(key as CxKey, vars);

const timeFmt = dateFormat({ hour: 'numeric', minute: '2-digit' });

type Cut = NonNullable<Message['cut']>;
/** A tool row that Stop touched: the row's state for the styles, its mark and its words. */
const CUT_STATE: Record<Cut, 'stopped' | 'open'> = { ended: 'stopped', 'not-started': 'stopped', asked: 'open', handed: 'open', unknown: 'open' };
const CUT_ICON: Record<Cut, 'stop' | 'clock' | 'alert'> = { ended: 'stop', 'not-started': 'stop', asked: 'clock', handed: 'alert', unknown: 'alert' };
const CUT_TEXT = { ended: 'chat.toolStopped', 'not-started': 'chat.toolNotStarted', asked: 'chat.toolStopAsked', handed: 'chat.toolHanded', unknown: 'chat.toolNoResult' } as const;
function MsgTime({ at }: { at: number }) {
  if (!Number.isFinite(at) || at <= 0) return null;
  const d = new Date(at);
  return (
    <time className="nx-msg-time" dateTime={d.toISOString()}>
      {timeFmt.format(d)}
    </time>
  );
}

/** Copies `text` through the app and says so for a moment ("Copied", or that it did not work). `label` names what is copied, for screen readers and the tooltip. */
export function CopyButton({ ipc, text, label, className = 'nx-msg-act' }: { ipc: IpcClient; text: string; label?: string; className?: string }) {
  const [state, setState] = useState<'' | 'yes' | 'no'>('');
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    const ok = await copyText(ipc, text);
    setState(ok ? 'yes' : 'no');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState(''), 1800);
  };
  return (
    <button type="button" className={className} onClick={() => void copy()} data-state={state || undefined} title={label} aria-label={state ? undefined : label}>
      {state === 'yes' ? s('copy.done') : state === 'no' ? s('copy.failed') : s('copy.copy')}
    </button>
  );
}

/** What the row needs besides its message. All of it keeps its identity between redraws, so `memo` holds. */
interface RowTools {
  ipc: IpcClient;
  openLink: (url: string, text: string) => void;
  codeCopy: (code: string) => React.ReactNode;
}

// Memoised: the chat state keeps the identity of messages that did not change, so a new token redraws one row, not all.
const Row = memo(function Row({ message, tools, onRetry, retryBusy, memories }: { message: Message; tools: RowTools; onRetry?: () => void; retryBusy?: boolean; memories?: MemoryRef[] }) {
  const retry = onRetry && (
    <button type="button" className="nx-msg-act" onClick={onRetry} disabled={retryBusy} title={retryBusy ? s('chat.retryWait') : s('chat.retryHint')}>
      {s('chat.retry')}
    </button>
  );
  switch (message.role) {
    case 'user':
      return (
        <li className="nx-msg nx-msg-user">
          <span className="nx-micro nx-msg-who">
            {t('chat.you')}
            {message.interp === 'heard' ? (
              <span className="nx-msg-flag"> · {ax('interp.heard')}</span>
            ) : (
              message.via === 'voice' && <span className="nx-msg-flag"> · {t('chat.spoken')}</span>
            )}
            <MsgTime at={message.at} />
          </span>
          <p className="nx-msg-text">{splitAttachments(message.text).text}</p>
          {splitAttachments(message.text).names.length > 0 && (
            <ul className="nx-attach-list nx-msg-files">
              {splitAttachments(message.text).names.map((name, i) => (
                <li key={`${name}-${i}`} className="nx-attach-chip" title={name}>
                  <span>{name}</span>
                </li>
              ))}
            </ul>
          )}
        </li>
      );
    case 'assistant': {
      const shown = replyText(message.text);
      if (message.interp === 'bn' || message.interp === 'en') {
        // A live interpreter line: plain text (never Markdown), in the language it was spoken in.
        return (
          <li className="nx-msg nx-msg-bot nx-msg-interp">
            <span className="nx-micro nx-msg-who">
              {ax('interp.label')}
              <span className="nx-msg-flag"> · {ax(message.interp === 'bn' ? 'interp.toBn' : 'interp.toEn')}</span>
              <MsgTime at={message.at} />
            </span>
            <p className="nx-msg-text" lang={message.interp}>
              {message.text}
            </p>
            <div className="nx-msg-acts">
              <CopyButton ipc={tools.ipc} text={message.text} label={s('chat.copyReply')} />
            </div>
          </li>
        );
      }
      // A turn in which Jarvis only used a tool and said nothing leaves an empty reply: no bare "JARVIS 5:45 PM" line for it.
      if (!message.live && !shown && !message.stopped && !(memories && memories.length > 0)) return null;
      return (
        <li className="nx-msg nx-msg-bot" aria-busy={message.live ? 'true' : undefined}>
          <span className="nx-micro nx-msg-who">
            {message.by || t('chat.jarvis')}
            {message.stopped && <span className="nx-msg-flag"> · {t(message.stopping ? 'chat.stopping' : 'chat.stopped')}</span>}
            <MsgTime at={message.at} />
          </span>
          {/* Markdown is built as React elements only (no HTML from the reply); links leave through the app. */}
          <div className="nx-msg-text nx-msg-md">
            <Markdown source={replyMarkdown(message.text)} onLink={tools.openLink} breaks codeAction={tools.codeCopy} />
            {message.live && <span className="nx-caret" aria-hidden="true" />}
          </div>
          {!message.live && shown && (
            <div className="nx-msg-acts">
              <CopyButton ipc={tools.ipc} text={shown} label={s('chat.copyReply')} />
              {retry}
            </div>
          )}
          {!message.live && memories && memories.length > 0 && <MemoriesChip memories={memories} />}
        </li>
      );
    }
    case 'tool': {
      // What Stop did to this run is said as it is: stopped, handed to the app (which finishes it), not
      // started, or no answer yet. Never "did not finish" for something that may still be going on.
      const cut = message.live ? undefined : message.cut;
      const state = message.live ? 'running' : cut ? CUT_STATE[cut] : message.failed ? 'failed' : 'done';
      const stateText = message.live ? t('chat.toolRunning') : cut ? t(CUT_TEXT[cut]) : message.failed ? t('chat.toolFailed') : message.afterStop ? t('chat.toolAfterStop') : t('chat.toolDone');
      const row = (
        <li className="nx-tool" data-state={state} data-cut={cut}>
          <span className="nx-tool-mark" aria-hidden="true">
            {message.live ? <span className="nx-spinner" /> : <Icon name={cut ? CUT_ICON[cut] : message.failed ? 'close' : 'check'} size={13} />}
          </span>
          <span className="nx-tool-text">
            <span className="nx-tool-label">{message.text}</span>
            {message.detail && <span className="nx-tool-detail">{message.detail}</span>}
          </span>
          <span className="nx-micro nx-tool-state">{stateText}</span>
        </li>
      );
      if (!message.file) return row;
      // A Word / Excel / PowerPoint file this tool made: its card right under the tool's line.
      return (
        <>
          {row}
          <li className="nx-doc-row">
            <FileCard file={message.file} ipc={tools.ipc} />
          </li>
        </>
      );
    }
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
          {retry}
        </li>
      );
    default:
      return null;
  }
});

/** `memoriesByReply`, keeping each reply's list the same object while it does not change (rows are memoised). */
function useMemoriesByReply(messages: Message[]): Map<string, MemoryRef[]> {
  const kept = useRef(new Map<string, { sig: string; list: MemoryRef[] }>());
  return useMemo(() => {
    const next = new Map<string, MemoryRef[]>();
    const keep = new Map<string, { sig: string; list: MemoryRef[] }>();
    for (const [id, list] of memoriesByReply(messages)) {
      const sig = list.map((m) => m.id).join(',');
      const before = kept.current.get(id);
      const entry = before && before.sig === sig ? before : { sig, list };
      keep.set(id, entry);
      next.set(id, entry.list);
    }
    kept.current = keep;
    return next;
  }, [messages]);
}

/**
 * The conversation, oldest first. Follows new text unless the user has scrolled up to read (then
 * "Jump to latest" shows). `retryId`: the row that gets "Retry" (the last reply or error of the
 * chat); `onRetry` sends the last message again.
 */
/**
 * A long conversation shows its newest `SHOWN_ROWS` rows; "Show earlier" adds that many more each
 * time. Every row is still in the chat and its saved history: this only keeps an hour-long meeting
 * (interpreter: two rows a sentence) from re-rendering thousands of rows on each streamed word.
 */
export const SHOWN_ROWS = 200;

export function MessageList({ messages, children, retryId, onRetry, retryBusy }: { messages: Message[]; children?: React.ReactNode; retryId?: string | null; onRetry?: () => void; retryBusy?: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  // True while the user has scrolled up: new text no longer pulls the view down, and "Jump to latest" shows.
  const [away, setAway] = useState(false);
  const deps = useContext(SessionDepsContext);
  const ipc = deps.ipc ?? sharedIpc();
  const tools = useRef<RowTools | null>(null);
  if (!tools.current || tools.current.ipc !== ipc) {
    tools.current = {
      ipc,
      // Only https links reach here (windows/markdown.tsx); they open in the user's browser.
      // With its visible text: main asks first when the text names another site or the address carries data.
      openLink: (url, text) => void ipc.invoke('open-external-link', { url, text }),
      codeCopy: (code) => <CopyButton ipc={ipc} text={code} label={s('chat.copyCode')} className="nx-msg-act nx-md-code-copy" />,
    };
  }
  const retryRef = useRef(onRetry);
  retryRef.current = onRetry;
  const retry = useCallback(() => retryRef.current?.(), []);
  // Which saved memories each reply used (the `recall` results just before it).
  const used = useMemoriesByReply(messages);
  // How many of the newest rows show. A new chat (another first row) starts again at SHOWN_ROWS.
  const first = messages[0]?.id ?? '';
  const [shown, setShown] = useState({ first, count: SHOWN_ROWS });
  const limit = shown.first === first ? shown.count : SHOWN_ROWS;
  const hidden = Math.max(0, messages.length - limit);
  const visible = hidden ? messages.slice(hidden) : messages;
  // "Show earlier" keeps the row being read where it was (the new rows go above it).
  const keepFromBottom = useRef<number | null>(null);
  const showEarlier = () => {
    const el = scroller.current;
    keepFromBottom.current = el ? el.scrollHeight - el.scrollTop : null;
    setShown({ first, count: limit + SHOWN_ROWS });
  };

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onScroll = () => {
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      setAway(!pinned.current);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && keepFromBottom.current !== null) {
      el.scrollTop = el.scrollHeight - keepFromBottom.current;
      keepFromBottom.current = null;
    } else if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages, limit]);

  const jump = () => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    pinned.current = true;
    setAway(false);
  };

  return (
    <div ref={scroller} className="nx-scroll" tabIndex={0} aria-label={t('chat.label')}>
      {hidden > 0 && (
        <button type="button" className="nx-jump nx-earlier" onClick={showEarlier}>
          {s('chat.earlier', { count: Math.min(hidden, SHOWN_ROWS) })}
        </button>
      )}
      <ol className="nx-log" role="log" aria-live="polite" aria-relevant="additions text">
        {visible.map((m) => (
          <Row key={m.id} message={m} tools={tools.current!} onRetry={onRetry && m.id === retryId ? retry : undefined} retryBusy={m.id === retryId ? retryBusy : undefined} memories={used.get(m.id)} />
        ))}
      </ol>
      {children}
      {away && messages.length > 0 && (
        <button type="button" className="nx-jump" onClick={jump}>
          {s('chat.jump')}
        </button>
      )}
    </div>
  );
}
