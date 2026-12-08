import { t } from '../../i18n';
import { Icon } from '../../components/Icon';
import type { Jarvis } from '../../hooks/useJarvis';
import { Composer } from './Composer';
import { MessageList } from './MessageList';
import { retryTarget } from './retry';

const SUGGESTIONS = ['chat.suggest1', 'chat.suggest2', 'chat.suggest3', 'chat.suggest4'] as const;

/** The conversation column: header, problem banner, messages (or suggestions), composer. */
/** `onCommand` gets each typed line first; true = it was an interface command and is done. `dock={false}` leaves the text box out (the home screen has it in its own bar). */
export function ChatPanel({ jarvis, onCommand, dock = true, onSettings }: { jarvis: Jarvis; onCommand?: (text: string) => boolean; dock?: boolean; onSettings?: () => void }) {
  const { state } = jarvis;
  const empty = state.messages.length === 0;
  const again = retryTarget(state.messages);
  // Jarvis still answering: Retry would cut that answer short, so it waits.
  const busy = state.turn !== 'idle' || state.botSpeaking;
  return (
    <main id="nx-main" className="nx-chat nx-glass" aria-labelledby="nx-chat-title">
      <header className="nx-chat-head">
        <h2 id="nx-chat-title" className="nx-micro nx-panel-title">
          <Icon name="chat" size={14} />
          {t('chat.title')}
        </h2>
        <button type="button" className="nx-btn nx-btn-small" onClick={jarvis.newChat} disabled={empty}>
          <Icon name="plus" size={14} />
          {t('history.new')}
        </button>
      </header>

      {state.problem && (
        <div className="nx-problem" role="alert">
          <Icon name="alert" size={18} />
          <div className="nx-problem-text">
            <strong>{state.problem.title}</strong>
            {state.problem.detail && <span>{state.problem.detail}</span>}
          </div>
          {onSettings && (
            <button type="button" className="nx-btn nx-btn-small nx-btn-primary" onClick={onSettings}>
              {t('header.settings')}
            </button>
          )}
          <button type="button" className="nx-btn nx-btn-small" onClick={jarvis.dismissProblem}>
            {t('problem.dismiss')}
          </button>
        </div>
      )}

      <MessageList messages={state.messages} retryId={again?.rowId ?? null} onRetry={again ? () => jarvis.send(again.text) : undefined} retryBusy={busy}>
        {empty && (
          <div className="nx-empty">
            <h3 className="nx-empty-title">{t('chat.emptyTitle')}</h3>
            <p className="nx-empty-body">{t('chat.emptyBody')}</p>
{dock && (
              <>
              <p className="nx-micro nx-suggest-label">{t('chat.suggestLabel')}</p>
              <div className="nx-suggest">
                {SUGGESTIONS.map((key) => (
                  <button key={key} type="button" className="nx-chip" onClick={() => jarvis.send(t(key))}>
                    <Icon name="spark" size={13} />
                    {t(key)}
                  </button>
                ))}
              </div>
              </>
            )}
          </div>
        )}
      </MessageList>

      {dock && (
        <div className="nx-dock">
          <Composer state={state} onSend={(text) => {
            if (!onCommand?.(text)) jarvis.send(text);
          }} onStop={jarvis.stop} />
        </div>
      )}
      {/* The bot's voice (remote WebRTC track). */}
      <audio ref={jarvis.audioRef} autoPlay hidden />
    </main>
  );
}
