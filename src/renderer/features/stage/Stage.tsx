import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../components/Icon';
import { Core } from '../../components/Core';
import { presenceOf, type ChatState } from '../../state/chatMachine';
import type { Jarvis } from '../../hooks/useJarvis';
import { providerName, type Brain, type Loadable } from '../../hooks/useDashboard';

type Tone = 'idle' | 'busy' | 'good' | 'bad';

const ENGINE_LABEL: Record<ChatState['engine'], MessageKey> = {
  unknown: 'status.unknown',
  stopped: 'status.stopped',
  starting: 'status.starting',
  ready: 'status.ready',
  error: 'status.error',
};

const LINE_LABEL: Record<ChatState['connection'], MessageKey> = {
  offline: 'status.offline',
  starting: 'status.connecting',
  connecting: 'status.connecting',
  online: 'status.online',
  error: 'status.lineError',
};

const engineTone = (s: ChatState['engine']): Tone => (s === 'ready' ? 'good' : s === 'starting' ? 'busy' : s === 'error' ? 'bad' : 'idle');
const lineTone = (s: ChatState['connection']): Tone => (s === 'online' ? 'good' : s === 'error' ? 'bad' : s === 'offline' ? 'idle' : 'busy');

function Readout({ label, value, tone, title }: { label: string; value: string; tone: Tone; title?: string }) {
  return (
    <div className="nx-readout" data-tone={tone} title={title}>
      <span className="nx-micro">{label}</span>
      <span className="nx-readout-value">
        <span className="nx-readout-dot" aria-hidden="true" />
        {value}
      </span>
    </div>
  );
}

/** What the core is doing, in one line under its name: the running tool, the brain's thought, or a hint. */
function activityLine(state: ChatState): string {
  const tool = [...state.messages].reverse().find((m) => m.role === 'tool' && m.live);
  if (tool) return tool.text;
  if (state.thought) return state.thought;
  if (state.background.count > 0) {
    return state.background.count === 1 ? t('chat.background', { label: state.background.label }) : t('chat.backgroundMany', { count: state.background.count });
  }
  const p = presenceOf(state);
  if (p === 'offline') return t('stage.hintOffline');
  if (p === 'ready') return t('stage.hintReady');
  if (p === 'listening') return state.listenMode === 'ptt' ? t('stage.hintPtt') : t('stage.hintListening');
  if (p === 'thinking') return t('stage.hintThinking');
  if (p === 'connecting') return t('stage.hintConnecting');
  return '';
}

/** The centre: the core, what Jarvis is doing, voice controls and the system readouts. */
export function Stage({ jarvis, brain }: { jarvis: Jarvis; brain: Loadable<Brain> }) {
  const { state } = jarvis;
  const presence = presenceOf(state);
  const voiceOn = state.voice === 'on';
  const lineOpen = state.connection === 'online' || state.connection === 'connecting' || state.connection === 'starting';
  const voiceLabel = state.voice === 'starting' ? t('voice.starting') : voiceOn ? t('voice.stop') : t('voice.start');
  // ":latest" is Ollama's default tag and says nothing; the full name stays in the tooltip.
  const model = brain.status === 'ready' ? brain.value.model.replace(/:latest$/, '') : '';
  const brainValue =
    brain.status === 'ready' ? `${providerName(brain.value.provider)}${model ? ` · ${model}` : ''}` : brain.status === 'loading' ? '…' : t('stage.brainUnknown');
  const brainTitle = brain.status === 'ready' ? `${providerName(brain.value.provider)} ${brain.value.model}`.trim() : undefined;
  const activity = activityLine(state);

  return (
    <section className="nx-stage" aria-labelledby="nx-stage-state" data-presence={presence}>
      <div className="nx-stage-core">
        <Core presence={presence} levels={jarvis.levels} label={t(`presence.${presence}` as MessageKey)} />
      </div>

      <div className="nx-stage-caption">
        <h2 id="nx-stage-state" className="nx-stage-state" aria-live="polite">
          {t(`presence.${presence}` as MessageKey)}
        </h2>
        <p className="nx-stage-activity">{activity || ' '}</p>
      </div>

      <div className="nx-stage-actions">
        <button
          type="button"
          className="nx-voice-main"
          data-on={voiceOn ? 'true' : undefined}
          aria-pressed={voiceOn}
          aria-label={voiceLabel}
          disabled={state.voice === 'starting'}
          onClick={() => (voiceOn ? jarvis.stopVoice() : jarvis.startVoice())}
        >
          <Icon name={voiceOn ? 'mic' : 'micOff'} size={20} />
          <span>{voiceLabel}</span>
        </button>
        {voiceOn && state.listenMode === 'ptt' && (
          <button
            type="button"
            className="nx-talk-btn"
            data-holding={state.holding ? 'true' : undefined}
            aria-pressed={state.holding}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture?.(e.pointerId);
              jarvis.talk(true);
            }}
            onPointerUp={() => jarvis.talk(false)}
            onPointerCancel={() => state.holding && jarvis.talk(false)}
            onKeyDown={(e) => {
              if ((e.key === ' ' || e.key === 'Enter') && !e.repeat && !state.holding) {
                e.preventDefault();
                jarvis.talk(true);
              }
            }}
            onKeyUp={(e) => {
              if (e.key === ' ' || e.key === 'Enter') {
                e.preventDefault();
                jarvis.talk(false);
              }
            }}
          >
            {state.holding ? t('voice.holding') : t('voice.hold')}
          </button>
        )}
        {lineOpen && (
          <button type="button" className="nx-btn nx-btn-ghost" onClick={jarvis.hangup} title={t('voice.hangupHint')}>
            <Icon name="hangup" size={16} />
            <span>{t('voice.hangup')}</span>
          </button>
        )}
      </div>

      <div className="nx-readouts" role="status" aria-label={t('stage.systemLabel')}>
        <Readout label={t('status.engine')} value={t(ENGINE_LABEL[state.engine])} tone={engineTone(state.engine)} title={state.engineError || undefined} />
        <Readout label={t('status.line')} value={t(LINE_LABEL[state.connection])} tone={lineTone(state.connection)} />
        <Readout label={t('stage.brain')} value={brainValue} tone={brain.status === 'ready' ? 'good' : 'idle'} title={brainTitle} />
      </div>
    </section>
  );
}
