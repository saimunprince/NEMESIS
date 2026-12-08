import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../components/Icon';
import { Core } from '../../components/Core';
import type { ChatState } from '../../state/chatMachine';
import type { CoreState, Subsystems } from '../../state/coreState';
import type { Jarvis } from '../../hooks/useJarvis';
import type { Brain, Loadable } from '../../hooks/useDashboard';
import type { IpcClient } from '../../services/ipc';
import type { TaskSummary } from '../../types/ipc';
import { SystemAwareness } from '../command/SystemAwareness';
import { IntelligenceAwareness } from '../command/IntelligenceAwareness';
import { Waveform } from '../command/Waveform';
import { ActionTrail } from '../command/ActionTrail';
import { isControlStep } from '../../state/turnSteps';

/** What the core is doing, in one line under its state: the running tool, the brain's thought, or a hint. */
export function activityLine(state: ChatState, core: CoreState, sub: Subsystems, wakeHeard: boolean): string {
  // The conversation shows the full problem with its way out; the stage only points at it.
  if (core === 'error') return t('stage.hintError');
  if (core === 'approval') return t('stage.hintApproval');
  const tool = sub.tools[sub.tools.length - 1];
  if (tool) return tool;
  if (state.thought) return state.thought;
  if (state.background.count > 0) {
    return state.background.count === 1 ? t('chat.background', { label: state.background.label }) : t('chat.backgroundMany', { count: state.background.count });
  }
  if (wakeHeard) return t('stage.wakeHeard');
  if (core === 'offline') return t('stage.hintOffline');
  if (core === 'idle') return t('stage.hintReady');
  if (core === 'listening') return state.listenMode === 'ptt' ? t('stage.hintPtt') : t('stage.hintListening');
  if (core === 'thinking') return t('stage.hintThinking');
  if (core === 'starting') return t('stage.hintStarting');
  return '';
}

interface Props {
  jarvis: Jarvis;
  ipc: IpcClient;
  core: CoreState;
  sub: Subsystems;
  brain: Loadable<Brain>;
  tasks: Loadable<TaskSummary[]>;
  wakeWord: boolean | null;
  wakeHeard: boolean;
}

/**
 * The command centre: the core in the middle, this PC on the left wing, the intelligence on the
 * right wing, and the command layer (voice controls, stop, the live audio) underneath.
 */
export function Stage({ jarvis, ipc, core, sub, brain, tasks, wakeWord, wakeHeard }: Props) {
  const { state } = jarvis;
  const voiceOn = state.voice === 'on';
  const lineOpen = state.connection === 'online' || state.connection === 'connecting' || state.connection === 'starting';
  const voiceLabel = state.voice === 'starting' ? t('voice.starting') : voiceOn ? t('voice.stop') : t('voice.start');
  const activity = activityLine(state, core, sub, wakeHeard);
  const busy = state.turn !== 'idle' || state.botSpeaking;
  const audioLive = voiceOn || state.botSpeaking;
  // While a turn works the screen or the browser, the right wing shows its steps instead.
  const controlling = state.turn !== 'idle' && state.steps.some((step) => isControlStep(step.tool));

  return (
    <section className="nx-stage" aria-labelledby="nx-stage-state" data-core={core}>
      <div className="nx-stage-deck">
        <SystemAwareness ipc={ipc} />
        <div className="nx-stage-core">
          <Core state={core} levels={jarvis.levels} label={t(`core.${core}` as MessageKey)} />
        </div>
        {controlling ? <ActionTrail steps={state.steps} /> : <IntelligenceAwareness sub={sub} brain={brain} tasks={tasks} wakeWord={wakeWord} />}
      </div>

      <div className="nx-stage-caption">
        <h2 id="nx-stage-state" className="nx-stage-state" aria-live="polite">
          {t(`core.${core}` as MessageKey)}
        </h2>
        <p className="nx-stage-activity">{activity || ' '}</p>
      </div>

      <div className="nx-command-layer">
        <Waveform levels={jarvis.levels} active={audioLive} label={audioLive ? t('stage.waveLabel') : t('stage.waveOff')} />
        {state.hearing && (
          <p className="nx-transcript" aria-label={t('stage.hearing')}>
            {state.hearing}
          </p>
        )}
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
          {busy && (
            <button type="button" className="nx-btn nx-stop-btn" onClick={jarvis.stop} title={t('stage.stopHint')}>
              <span className="nx-stop-mark" aria-hidden="true" />
              <span>{t('stage.stop')}</span>
            </button>
          )}
          {lineOpen && (
            <button type="button" className="nx-btn nx-btn-ghost" onClick={jarvis.hangup} title={t('voice.hangupHint')}>
              <Icon name="hangup" size={16} />
              <span>{t('voice.hangup')}</span>
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
