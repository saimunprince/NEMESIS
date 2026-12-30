import { useId, useState } from 'react';
import { t, dateFormat } from '../../i18n';
import { cx, type CxKey } from '../chat/strings';
import type { IpcClient } from '../../services/ipc';
import { ConfirmButton, PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { copyText } from '../../services/copyText';
import { chatAsText, chatFileName, deletePastChat, downloadText, renamePastChat, renamedTitle, type PastChat } from './pastChats';
import '../../styles/chat-extras.css';
import '../../styles/polish-design-pages2.css';

// Words come from features/chat/strings.ts until the shared tables carry these keys.
const s = (key: string, vars?: Record<string, string | number>) => cx(key as CxKey, vars);

const fmt = dateFormat({ day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** One earlier chat, read-only: rename it, copy or export its text, or delete it (asks first). */
export function PastChatView({ ipc, chat, onClose, onDeleted }: { ipc: IpcClient; chat: PastChat; onClose: () => void; onDeleted: () => void }) {
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState(() => renamedTitle(chat.id) ?? chat.title);
  // null = not renaming; a string = the text in the rename box.
  const [draft, setDraft] = useState<string | null>(null);
  const renameId = useId();

  const say = (ok: string, bad = '') => {
    setNote(ok);
    setError(bad);
  };

  const remove = async () => {
    setBusy(true);
    const res = await deletePastChat(ipc, chat.id);
    setBusy(false);
    if (res.ok) onDeleted();
    else say('', res.text);
  };

  const rename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (draft === null) return;
    setBusy(true);
    const res = await renamePastChat(ipc, chat.id, draft);
    setBusy(false);
    if (!res.ok) return say('', res.text);
    setTitle(res.title);
    setDraft(null);
    say(s('pastChat.renamed'));
  };

  const text = () => chatAsText({ ...chat, title }, { you: t('chat.you'), jarvis: t('chat.jarvis') }, (at) => fmt.format(new Date(at)));

  const copy = async () => {
    const ok = await copyText(ipc, text());
    if (ok) say(s('pastChat.copied'));
    else say('', s('copy.failed'));
  };

  const exportIt = () => {
    if (downloadText(chatFileName(title), text())) say(s('pastChat.exportStarted'));
    else say('', s('pastChat.exportError'));
  };

  return (
    <PageShell
      id="nx-pastchat"
      title={title}
      titleHint={title}
      icon="chat"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" onClick={() => setDraft(title)} disabled={busy || draft !== null}>
            <Icon name="edit" size={14} /> {s('pastChat.rename')}
          </button>
          <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" onClick={() => void copy()} title={s('pastChat.copyHint')}>
            <Icon name="copy" size={14} /> {s('pastChat.copy')}
          </button>
          <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" onClick={exportIt} title={s('pastChat.exportHint')}>
            <Icon name="download" size={14} /> {s('pastChat.export')}
          </button>
          <ConfirmButton label={<><Icon name="trash" size={14} /> {t('pastChat.delete')}</>} question={t('pastChat.deleteQ')} yes={t('common.delete')} disabled={busy} onConfirm={() => void remove()} />
        </>
      }
    >
      <div className="nx-page-body nx-pastchat">
        {draft !== null && (
          <form className="nx-pastchat-rename" onSubmit={(e) => void rename(e)}>
            <label className="nx-set-label" htmlFor={renameId}>
              {s('pastChat.renameLabel')}
            </label>
            <input id={renameId} className="nx-input" value={draft} maxLength={120} autoFocus onChange={(e) => setDraft(e.target.value)} />
            <button type="submit" className="nx-btn nx-btn-primary nx-btn-small" disabled={busy || !draft.trim() || draft.trim() === title}>
              {t('common.save')}
            </button>
            <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" onClick={() => setDraft(null)}>
              {t('common.cancel')}
            </button>
          </form>
        )}
        <p className="nx-set-hint">
          {chat.at ? `${t('pastChat.lastMessage', { when: fmt.format(new Date(chat.at)) })} · ` : ''}
          {t('pastChat.countReadOnly', { count: chat.messages.length })}
        </p>
        {note && (
          <p className="nx-set-hint" role="status">
            {note}
          </p>
        )}
        {error && (
          <p className="nx-set-hint" data-kind="error" role="alert">
            {error}
          </p>
        )}
        <ol className="nx-pastchat-list" aria-label={t('pastChat.messages')}>
          {chat.messages.map((m, i) => (
            <li key={i} className="nx-pastchat-msg" data-role={m.role}>
              <span className="nx-micro">
                {m.role === 'user' ? t('chat.you') : t('chat.jarvis')}
                {m.voice ? ` · ${t('chat.spoken')}` : ''}
                {m.stopped ? ` · ${t('chat.stopped')}` : ''}
                {m.at ? ` · ${fmt.format(new Date(m.at))}` : ''}
              </span>
              <p>{m.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </PageShell>
  );
}
