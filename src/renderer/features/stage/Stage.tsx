import { splitAttachments } from '../../services/attachments';
import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../components/Icon';
import type { ChatState } from '../../state/chatMachine';
import type { CoreState, Subsystems } from '../../state/coreState';
import type { Jarvis } from '../../hooks/useJarvis';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Waveform } from '../command/Waveform';
import { OrbLayer } from '../home/OrbLayer';
import { useMadePictures } from '../home/useMadePictures';
import { Hud } from '../home/Hud';
import { hudGauges } from '../home/gauges';
import { useTokenUse } from '../home/useTokenUse';
import type { Orb } from '../home/orbScene';
import { Composer } from '../chat/Composer';
import type { SystemMetrics } from '../../types/ipc';
import { WorkspaceHub } from '../workspaces/WorkspaceHub';
import type { VisualHub } from '../../services/visual/hub';
import { useLane } from '../../services/lane';
import { LaneSwitch } from '../lane/LaneSwitch';
import { deskLine } from '../lane/DeskStatus';
import { useDesk } from '../lane/useDesk';
import { lx } from '../lane/strings';
import { InterpreterButton } from '../assist/InterpreterButton';
import '../../styles/polish-design-home.css';

/**
 * The suggestions keep to one row (as wide as the command bar): a chip that would start a second
 * row is left out, so the row never stacks up between the words and the bar. Measured again
 * whenever the row changes size (window, drawer, language).
 */
function useOneRow() {
  const watch = useRef<ResizeObserver | null>(null);
  return useCallback((box: HTMLDivElement | null) => {
    watch.current?.disconnect();
    watch.current = null;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const fit = () => {
      const chips = Array.from(box.children) as HTMLElement[];
      for (const chip of chips) chip.hidden = false;
      const top = chips[0]?.offsetTop ?? 0;
      for (const chip of chips) if (chip.offsetTop > top + 2) chip.hidden = true;
    };
    fit();
    watch.current = new ResizeObserver(fit);
    watch.current.observe(box);
  }, []);
}

/** The title of the problem the last turn ended with, when nothing has happened since. */
export function lastError(state: ChatState): string | null {
  const last = state.messages[state.messages.length - 1];
  return last && last.role === 'error' && state.turn === 'idle' ? last.text : null;
}

/** What the core is doing, in one line under its state: the running tool, the brain's thought, or a hint. */
export function activityLine(state: ChatState, core: CoreState, sub: Subsystems, wakeHeard: boolean): string {
  // The conversation shows the full problem with its way out; the stage only points at it.
  if (core === 'error') return t('stage.hintError');
  if (core === 'approval') return t('stage.hintApproval');
  const lastProblem = lastError(state);
  if (lastProblem) return lastProblem;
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

const SUGGESTIONS = ['chat.suggest1', 'chat.suggest2', 'chat.suggest3', 'chat.suggest4'] as const;
/** The newest part of a long reply: the readout shows three lines, and the end is what is being said. */
const SAY_CHARS = 280;

interface Props {
  jarvis: Jarvis;
  /** For attaching files to a typed message. */
  ipc?: import('../../services/ipc').IpcClient;
  core: CoreState;
  sub: Subsystems;
  wakeHeard: boolean;
  /** This PC's numbers (system:metrics), or null before the first answer. */
  metrics: SystemMetrics | null;
  /** Set when the last reading failed (the Monitoring panel says so instead of waiting). */
  metricsError?: string;
  /** Stored memories, or null when memory is off or not read yet. */
  memories: number | null;
  hub: VisualHub;
  /** The Visual Hub is shown over the orb. */
  hubOpen: boolean;
  onHubClose: () => void;
  /** Gets each typed line first; true = it was an interface command and is done. */
  onCommand?: (text: string) => boolean;
  /** Opens the conversation (where a problem is explained in full). */
  onDetails: () => void;
  /** The drawer is open: the home keeps clear of it. */
  drawerOpen: boolean;
  /** How far the orb is put together, 0-1 (start-up). */
  assemble?: number;
  /** A page or Settings covers the home. */
  covered?: boolean;
}

/** A sent message as it is shown: its words, then the names of its files. */
export function shownText(text: string): string {
  const parts = splitAttachments(text);
  return parts.names.length ? [parts.text, `[${parts.names.join(', ')}]`].filter(Boolean).join(' ') : text;
}

/** The words of the running or last turn: what the user said, and the newest reply. */
export function turnWords(state: ChatState): { you: string; say: string } {
  let at = -1;
  state.messages.forEach((m, i) => {
    if (m.role === 'user') at = i;
  });
  const you = state.hearing || (at >= 0 ? shownText(state.messages[at].text) : '');
  let say = '';
  for (let i = state.messages.length - 1; i > at; i -= 1) {
    const m = state.messages[i];
    if (m.role === 'assistant' && m.text) {
      say = m.text;
      break;
    }
  }
  // A voice direction the model wrote for the speech engine ("[composed]") is not part of the words.
  say = say.replace(/\[[a-z][a-z ,'-]{0,30}\]\s*/gi, '').trim();
  if (say.length <= SAY_CHARS) return { you, say };
  // The end of a long reply, from the start of a word.
  const tail = say.slice(-SAY_CHARS);
  const space = tail.indexOf(' ');
  return { you, say: `…${space >= 0 && space < 40 ? tail.slice(space + 1) : tail}` };
}

/**
 * A job of the work desk is work in progress: a home that would say "Standby" or "Ready" says
 * "Working" for as long as one runs. Anything the conversation itself is doing keeps its own state.
 */
export function stageCore(core: CoreState, deskJobs: number): CoreState {
  return deskJobs > 0 && (core === 'offline' || core === 'idle' || core === 'completed') ? 'tool' : core;
}

/**
 * The home screen: the orb fills it, this PC's and Jarvis's readings curve round the orb, the
 * state and the words of the turn sit under it, and one bar at the bottom takes speech and typing.
 */
export function Stage({ jarvis, ipc, core, sub, wakeHeard, metrics, metricsError = '', memories, hub, hubOpen, onHubClose, onCommand, onDetails, drawerOpen, assemble = 1, covered = false }: Props) {
  const { state } = jarvis;
  const [orb, setOrb] = useState<Orb | null>(null);
  const voiceOn = state.voice === 'on';
  const lineOpen = state.connection === 'online' || state.connection === 'connecting' || state.connection === 'starting';
  const voiceLabel = state.voice === 'starting' ? t('voice.starting') : voiceOn ? t('voice.stop') : t('voice.start');
  const activity = activityLine(state, core, sub, wakeHeard);
  const busy = state.turn !== 'idle' || state.botSpeaking;
  const audioLive = voiceOn || state.botSpeaking;
  const { you, say } = turnWords(state);
  const turns = useMemo(() => state.messages.filter((m) => m.role === 'user').length, [state.messages]);
  const { desk, jobs, ready } = useDesk(ipc);
  // The pictures Jarvis made in this chat circle the orb (orbitShelf.ts).
  const pictures = useMadePictures(ipc, state.messages);
  // Files Jarvis made this session, for a workspace's files panel.
  const madeFiles = useMemo(() => state.messages.flatMap((m) => (m.file ? [m.file] : [])), [state.messages]);
  const shown = stageCore(core, jobs.length);
  const toolsLive = Math.max(sub.tools.length, jobs.length);
  // Roamies plan R16: token use (only when the setting is on and the brain is not local); read again after each turn.
  const tokens = useTokenUse(ipc, !hubOpen && !covered, turns);
  const gauges = useMemo(
    () =>
      hudGauges(
        { metrics, memories, toolsLive, toolsReady: 0, turns, tokens },
        (key) => t(`hud.${key}` as MessageKey),
        { live: (n) => t('hud.toolsLive', { n }), ready: () => t('hud.toolsIdle'), turns: (n) => (n === 1 ? t('hud.turn') : t('hud.turns', { n })), free: (v) => t('hud.free', { v }) },
      ),
    [metrics, memories, toolsLive, turns, tokens],
  );
  // The classic lane: typed jobs go to the background work desk; it takes no speech.
  const lane = useLane();
  const classic = lane === 'classic';
  const deskNote = deskLine(jobs, ready);
  // In the classic lane a quiet home says what the lane does here (and what the desk is doing).
  // A problem or a question waiting for the user always keeps the line.
  const urgent = core === 'error' || core === 'approval' || Boolean(lastError(state));
  const quiet = (core === 'offline' || core === 'idle') && !wakeHeard && state.background.count === 0;
  const laneNote = urgent ? '' : jobs.length ? deskNote : classic && quiet ? deskNote || lx('lane.stageNote') : '';
  const eye = voiceOn ? t('hud.eyeMic') : state.turn !== 'idle' ? t('hud.eyeOpen') : classic ? lx('lane.eyeClassic') : t('hud.eyeStandby');
  const micLabel = classic ? lx('lane.micOff') : voiceLabel;
  const send = (text: string) => {
    if (!onCommand?.(text)) jarvis.send(text);
  };
  // The first typed letters start the engine, so it is up by the time the line is sent (a cold
  // engine takes about 20 seconds). Once per stay in a lane.
  const warmed = useRef(false);
  useEffect(() => {
    warmed.current = false;
  }, [classic]);
  const onTyping = () => {
    if (warmed.current) return;
    if (classic) {
      warmed.current = true;
      void desk.warm();
    } else if (state.connection === 'offline') {
      // Jarvis Voice: only the engine process starts (no conversation, no microphone); it stops again
      // by itself if nothing is sent.
      warmed.current = true;
      void ipc?.invoke('voice-beta:start', {}).catch(() => undefined);
    }
  };
  const oneRow = useOneRow();

  return (
    <section className="nx-home" aria-labelledby="nx-stage-state" data-core={shown} data-hub={hubOpen ? 'true' : undefined} data-drawer={drawerOpen ? 'true' : undefined}>
      <OrbLayer state={shown} levels={jarvis.levels} agents={toolsLive} memories={memories ?? 0} label={t(`core.${shown}` as MessageKey)} onOrb={setOrb} assemble={assemble} covered={covered} pictures={pictures} />
      <div className="nx-fx nx-fx-tint" aria-hidden="true" />
      <div className="nx-fx nx-fx-vig" aria-hidden="true" />
      {!hubOpen && !covered && <Hud orb={orb} gauges={gauges} tools={sub.tools} />}
      {hubOpen && (
        <div className="nx-home-hub">
          <WorkspaceHub hub={hub} onClose={onHubClose} ipc={ipc} onExplain={jarvis.cue} metrics={metrics} metricsError={metricsError} madeFiles={madeFiles} messages={jarvis.state.messages} />
        </div>
      )}

      <div className="nx-readout">
        <p className="nx-eye">{eye}</p>
        <h2 id="nx-stage-state" className="nx-stage-state" aria-live="polite">
          {t(`core.${shown}` as MessageKey)}
        </h2>
        <div className="nx-pbar" aria-hidden="true">
          <i />
        </div>
        <p className="nx-you" data-you={t('chat.you')} title={you || undefined}>{you}</p>
        <p className="nx-say" title={say || undefined}>{say}</p>
        <p className="nx-stage-activity">
          {/* The line may be cut short; its link never is, and the whole line is its tooltip. */}
          <span className="nx-stage-activity-text" title={laneNote || activity || undefined}>{laneNote || activity || ' '}</span>
          {(core === 'error' || lastError(state)) && !laneNote && (
            <button type="button" className="nx-link-btn" onClick={onDetails}>
              {t('stage.details')}
            </button>
          )}
        </p>
        {state.messages.length === 0 && !hubOpen && (
          <div className="nx-sugg" ref={oneRow}>
            {SUGGESTIONS.map((key) => (
              <button key={key} type="button" onClick={() => jarvis.send(t(key))}>
                {t(key)}
              </button>
            ))}
          </div>
        )}
      </div>

      <Waveform levels={jarvis.levels} active={audioLive} label={audioLive ? t('stage.waveLabel') : t('stage.waveOff')} />
      {!covered && <LaneSwitch />}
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
    </section>
  );
}
