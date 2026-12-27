import { t } from '../../i18n';
import { Icon } from '../../components/Icon';
import type { Jarvis } from '../../hooks/useJarvis';
import type { IpcClient } from '../../services/ipc';
import { Composer } from '../chat/Composer';
import { InterpreterButton } from '../assist/InterpreterButton';
import { lx } from '../lane/strings';
import type { useDesk } from '../lane/useDesk';

type Desk = ReturnType<typeof useDesk>;

interface Props {
  jarvis: Jarvis;
  ipc?: IpcClient;
  /** A page or Settings covers the home. */
  covered: boolean;
  /** The classic lane: typed jobs go to the work desk; it takes no speech. */
  classic: boolean;
  desk: Desk['desk'];
  jobs: Desk['jobs'];
  onSend: (text: string) => void;
  onTyping: () => void;
}

/**
 * The one bar that takes speech and typing: microphone, interpreter, hold-to-talk, the text box,
 * hang up and Stop. The classic home and the cockpit both show this same bar, so neither can lose
 * a control the other has.
 */
export function CommandBar({ jarvis, ipc, covered, classic, desk, jobs, onSend: send, onTyping }: Props) {
  const { state } = jarvis;
  const voiceOn = state.voice === 'on';
  const lineOpen = state.connection === 'online' || state.connection === 'connecting' || state.connection === 'starting';
  const voiceLabel = state.voice === 'starting' ? t('voice.starting') : voiceOn ? t('voice.stop') : t('voice.start');
  const busy = state.turn !== 'idle' || state.botSpeaking;
  const micLabel = classic ? lx('lane.micOff') : voiceLabel;
  return (
  <div className="nx-omni">
    <button
      type="button"
      className="nx-rb nx-rb-mic"
      data-on={voiceOn ? 'true' : undefined}
      aria-pressed={voiceOn}
      aria-label={micLabel}
      title={micLabel}
      // Classic lane: the button stays reachable so its title can say why it does nothing.
      aria-disabled={classic && !voiceOn ? true : undefined}
      disabled={state.voice === 'starting'}
      onClick={() => (voiceOn ? jarvis.stopVoice() : classic ? undefined : jarvis.startVoice())}
    >
      <Icon name={voiceOn ? 'mic' : 'micOff'} size={19} />
    </button>
    {!covered && <InterpreterButton disabled={classic} />}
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
        onBlur={() => state.holding && jarvis.talk(false)}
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
    <Composer state={state} onSend={send} onStop={jarvis.stop} ipc={ipc} onTyping={onTyping} />
    {lineOpen && (
      <button type="button" className="nx-rb" onClick={jarvis.hangup} aria-label={t('voice.hangup')} title={t('voice.hangupHint')}>
        <Icon name="hangup" size={18} />
      </button>
    )}
    {jobs.length > 0 && !(busy || voiceOn) && (
      <button type="button" className="nx-rb nx-rb-stop" aria-label={lx('lane.deskStop')} title={lx('lane.deskStop')} disabled={jobs[0].stopping === true} onClick={() => void desk.stop()}>
        <span className="nx-stop-mark" aria-hidden="true" />
      </button>
    )}
    {(busy || voiceOn) && (
      <button
        type="button"
        className="nx-rb nx-rb-stop"
        aria-label={t('stage.stop')}
        title={t('stage.stopHint')}
        onClick={() => {
          jarvis.stop();
          if (voiceOn) jarvis.stopVoice();
          // The one Stop also stops a work-desk job: nothing keeps acting on the PC behind it.
          if (jobs.length) void desk.stop();
        }}
      >
        <span className="nx-stop-mark" aria-hidden="true" />
      </button>
    )}
  </div>
  );
}
