import { useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { ConfirmButton, PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { deletePastChat, type PastChat } from './pastChats';

const fmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** One earlier chat, read-only, with a delete that asks first. */
export function PastChatView({ ipc, chat, onClose, onDeleted }: { ipc: IpcClient; chat: PastChat; onClose: () => void; onDeleted: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    const res = await deletePastChat(ipc, chat.id);
    setBusy(false);
    if (res.ok) onDeleted();
    else setError(res.text);
  };
  return (
    <PageShell
      id="nx-pastchat"
      title={chat.title}
      icon="chat"
      onClose={onClose}
      actions={<ConfirmButton label={<><Icon name="trash" size={14} /> {t('pastChat.delete')}</>} question={t('pastChat.deleteQ')} yes={t('common.delete')} disabled={busy} onConfirm={() => void remove()} />}
    >
      <div className="nx-page-body nx-pastchat">
        <p className="nx-set-hint">
          {chat.at ? `${t('pastChat.lastMessage', { when: fmt.format(new Date(chat.at)) })} · ` : ''}
          {t('pastChat.countReadOnly', { count: chat.messages.length })}
        </p>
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
