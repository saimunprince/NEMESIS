/**
 * One conversation with Jarvis Voice (the engine in jarvis-voice/), typed or spoken.
 *
 *   1. `voice-beta:start` (main process) starts the engine if needed, hands it the settings and
 *      persona, and returns the engine's loopback address + a one-time token.
 *   2. A Pipecat client connects to the engine's SmallWebRTC endpoint (`/api/offer`, token header).
 *      The data channel carries typed messages (`sendText`) and the engine's events back.
 *   3. Voice = the microphone track swapped into that same connection; the bot's voice comes back as
 *      a remote audio track played by a hidden <audio> element.
 *   4. `voice-beta:hangup` ends it.
 *
 * Everything that changes what the user sees goes through `dispatch` (state/chatMachine.ts).
 * The WebRTC client is created by an injectable factory so tests run without a browser stack.
 */
import { followSpeaker } from './audioDevices';
import { PipecatClient, type PipecatClientOptions, type RTVIEventCallbacks } from '@pipecat-ai/client-js';
import { SmallWebRTCTransport } from '@pipecat-ai/small-webrtc-transport';
import type { ChatAction } from '../state/chatMachine';
import type { AgentPayload, HistoryTurn } from '../types/ipc';
import { asEngineMessage, type ActivityStopped, type EngineMessage } from '../types/engine';
import type { IpcClient } from './ipc';
import { createEngineClient, type EngineClient, type FetchLike } from './engine';
import { MicManager } from './micManager';
import { currentCharacter, speakerName } from './persona';
import { speakingAs } from './recast';
import { describeEngineError, describeEngineState, describeStartFailure, describeConnectError, describeMicError } from './errors';
import { createToolRegistry, type ToolRegistry } from './tools/registry';
import { toolLabel } from './tools/labels';
import { t } from '../i18n';
import { showVoiceNote } from './voiceNote';
import { isScreenTool, stepTarget } from '../state/turnSteps';
import { argsLine, shorten } from './consoleLog';
import { attachInterpreter, reportInterpreter, type InterpreterProblem } from './interpreter';
import { readLane } from './lane';
import { interpText } from '../features/assist/strings';
import { asMadeFile } from './docFiles';
import { docsText } from '../features/docs/strings';
import { imagesText } from '../features/images/strings';
import { IMAGE_TOOLS, imageEnded, imagesIdle, imageStarted } from './imageActivity';
import { recordSpeed } from './speedLog';

/** The slice of PipecatClient this session uses (and tests fake). */
export interface RtcClient {
  connect(params: unknown): Promise<unknown>;
  disconnect(): Promise<void>;
  sendText(text: string, options?: { run_immediately?: boolean; audio_response?: boolean }): Promise<unknown>;
  enableMic(enable: boolean): void;
}

export type RtcCallbacks = Partial<RTVIEventCallbacks>;

export type ClientFactory = (callbacks: RtcCallbacks, mic: MicManager) => RtcClient;

export interface SessionOptions {
  ipc: IpcClient;
  dispatch: (action: ChatAction) => void;
  /** Turns of the current chat to hand to a new engine session. */
  history: () => HistoryTurn[];
  createClient?: ClientFactory;
  fetchImpl?: FetchLike;
  newId?: () => string;
  now?: () => number;
  /** Speak replies to typed messages too. */
  speakReplies?: () => boolean;
  /** Where the bot's voice plays (tests pass nothing). */
  audioElement?: () => HTMLAudioElement | null;
  /** The app tools the brain may call (default: every tool in services/tools). */
  tools?: ToolRegistry;
  /** The open chat's id, named when a conversation starts (a chat switch hangs up first). */
  chatId?: () => string;
}

let counter = 0;
const defaultId = () => {
  counter += 1;
  return `${Date.now().toString(36)}-${counter}`;
};

/** The real client: Pipecat over SmallWebRTC, with our own microphone manager (no daily-js). */
export const pipecatClientFactory: ClientFactory = (callbacks, mic) => {
  const transport = new SmallWebRTCTransport({ mediaManager: mic as never });
  // Voice is switched on after the call is up: swap the mic track into the negotiated audio sender.
  mic.onTrack = async (track) => {
    const sender = (transport as unknown as { getAudioTransceiver?: () => RTCRtpTransceiver | undefined }).getAudioTransceiver?.()?.sender;
    if (sender) await sender.replaceTrack(track);
  };
  const options: PipecatClientOptions = { transport, enableMic: false, enableCam: false, callbacks };
  return new PipecatClient(options) as unknown as RtcClient;
};

/** The engine names app tools as MCP tools ("mcp__jarvis__remember"); the app knows them as "remember". */
export function shortToolName(name: unknown): string {
  return typeof name === 'string' ? name.replace(/^mcp__.+?__/, '') : '';
}

/**
 * What the voice loop has done so far, for the live diagnostics panel (features/status/VoiceDiagnostics.tsx).
 * Plain counters the callbacks already passing through here bump; reading them changes no timing.
 * Idea from adewaskar/jarvis (MIT, (c) 2026 Aditya Dewaskar), src/ui/Diagnostics.tsx: both halves of
 * a voice loop fail silently, so the panel says outright whether Jarvis hears you and makes sound.
 */
export interface VoiceDiagnostics {
  engine: string;
  online: boolean;
  micOpen: boolean;
  micLevel: number;
  /** Last time the microphone carried sound above a whisper (ms epoch), 0 = never. */
  micSoundAt: number;
  speechStarts: number;
  heard: number;
  lastHeard: string;
  lastHeardAt: number;
  interimAt: number;
  botTrack: boolean;
  botStarts: number;
  botLevel: number;
  /** Last time the bot's audio carried sound (it reached the page's player), 0 = never. */
  botSoundAt: number;
  replies: number;
  disconnects: number;
  errors: number;
  lastError: string;
  lastErrorAt: number;
  since: number;
}

/** What the engine is told for a tool call of a turn the user stopped before the call started. */
const STOPPED_TOOL_TEXT = 'Stopped by the user before this ran. Nothing was done.';
/** A Stop that arrived before the engine began the turn is sent again after these waits. */
const STOP_AGAIN_MS = [300, 1000];
/** How long a new turn's tool waits for a stopped turn's tools to come back (main: turn-stops.js PAGE_STOP_MAX_MS). */
const STOPPED_TOOLS_WAIT_MS = 20_000;

const MIC_SOUND = 0.04;
const BOT_SOUND = 0.03;

/** No words from either side for this long: the microphone closes. Noise alone does not count as words. */
export const MIC_QUIET_MS = 5 * 60_000;

/** To the app log, packaged builds too (main.js passes on a page's warnings only). */
const logMic = (text: string) => console.warn(`[Voice] microphone ${text}`);

export class VoiceSession {
  private readonly opts: Required<Omit<SessionOptions, 'audioElement' | 'fetchImpl' | 'tools' | 'chatId'>> & Pick<SessionOptions, 'audioElement' | 'fetchImpl' | 'chatId'>;
  private readonly tools: ToolRegistry;
  private client: RtcClient | null = null;
  private mic: MicManager | null = null;
  private engine: EngineClient | null = null;
  private connecting: Promise<boolean> | null = null;
  private online = false;
  private replyId: string | null = null;
  private voiceOn = false;
  private voiceStarting = false;
  /** The start under way, so a phone call made meanwhile can wait for it. */
  private starting: Promise<void> | null = null;
  /** Bumped by stopVoice(), so a start still connecting does not open the microphone afterwards. */
  private voiceStops = 0;
  /** voiceStops when the start under way began: another number now means that start was called off. */
  private startStops = 0;
  private stops = 0;
  /** The conversation's brain is the agent brain: the one whose running work the engine can end on Stop. */
  private agentBrain = false;
  /** Stop was pressed and no new turn has begun: a tool call that arrives now belongs to the stopped turn. */
  private turnStopped = false;
  /** A line was handed to the engine and nothing has come back for it yet (a Stop now may be too early for the engine). */
  private awaitingFirst = false;
  /** The typed line that was handed over last, while nothing has come back for it: a Stop names it to the engine. */
  private pendingLine: string | null = null;
  /** The app tools this page is running for the conversation, and those of a turn the user stopped. */
  private readonly runningTools = new Set<Promise<unknown>>();
  private readonly stoppedTools = new Set<Promise<unknown>>();
  /** Every tool that was running when a Stop was pressed: its real result is shown when it comes, however late. */
  private readonly cutTools = new WeakSet<Promise<unknown>>();
  /** Over when the stopped tools came back and main was told (or the wait ran out). A new turn's tool waits for it. */
  private settling: Promise<void> | null = null;
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  /** Stop's short mute of the bot's voice, ended by a timer. */
  private unmuteTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Stop was pressed and no new turn has begun: speech the engine starts now belongs to the stopped turn
   * (sentences it had written before the stop). It is not played and not shown as speaking. In the live
   * check of round 4 it came 2.5 s after Stop, when the short mute was over, and ran for 5 to 18 s.
   */
  private speechCut = false;
  /** The engine says the bot's voice is going (whether or not it is shown or heard). */
  private botTalking = false;
  private disposed = false;
  private unsubscribe: (() => void) | null = null;
  /** Bumped on every hang-up so late callbacks of an old call are ignored. */
  private generation = 0;
  /** Live interpreter mode is on in the engine (services/interpreter.ts mirrors it for the page). */
  private interpreterOn = false;
  private unsubscribeLock: (() => void) | null = null;
  private diag = VoiceSession.freshDiag('');

  /** Counters for one call (kept: the engine state, which is not the call's). */
  private static freshDiag(engine: string) {
    return { engine, speechStarts: 0, heard: 0, lastHeard: '', lastHeardAt: 0, interimAt: 0, botTrack: false, botStarts: 0, replies: 0, disconnects: 0, errors: 0, lastError: '', lastErrorAt: 0, micSoundAt: 0, botSoundAt: 0, since: 0 };
  }

  constructor(options: SessionOptions) {
    this.opts = {
      createClient: pipecatClientFactory,
      newId: defaultId,
      now: () => Date.now(),
      speakReplies: () => true,
      // An option given as `undefined` keeps the default.
      ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)),
    } as VoiceSession['opts'];
    this.tools = options.tools ?? createToolRegistry({ ipc: options.ipc, fetchImpl: options.fetchImpl, now: this.opts.now });
  }

  get isOnline(): boolean {
    return this.online;
  }

  /** Follow the engine's state and read the listen mode. */
  async init(): Promise<void> {
    const { ipc, dispatch } = this.opts;
    this.disposed = false;
    this.unsubscribe?.();
    this.unsubscribe = ipc.on('voice-beta:state', (payload) => {
      if (this.disposed) return;
      this.diag.engine = String(payload.state || '');
      if (payload.error) this.noteError(payload.error?.message || payload.error?.code || 'engine error');
      dispatch({ type: 'engine', state: payload.state, error: describeEngineState(payload.error) });
      if ((payload.state === 'stopped' || payload.state === 'error') && this.online) this.dropCall();
    });
    // The live interpreter keeps the microphone open: it stops the moment the app locks.
    this.unsubscribeLock?.();
    this.unsubscribeLock = ipc.on('facelock:event', (event) => {
      if (!this.disposed && this.interpreterOn && event?.status?.locked === true) void this.setInterpreter(false);
    });
    attachInterpreter(this);
    const status = await ipc.invoke('voice-beta:status');
    if (status.ok) {
      this.diag.engine = String(status.state || '');
      dispatch({ type: 'engine', state: status.state, error: describeEngineState(status.error) });
    }
    await this.readListenMode();
  }

  /**
   * Live interpreter (Bangla <-> English) on or off. On needs: the app unlocked, the Jarvis Voice
   * lane, an open microphone (opened here if it is off, so the mic flag shows the whole time) and
   * an engine brain that can translate. The lock is checked again after every wait.
   */
  async setInterpreter(on: boolean): Promise<{ ok: boolean; on: boolean; problem?: InterpreterProblem }> {
    if (!on) {
      const engine = this.engine;
      const was = this.interpreterOn;
      this.markInterpreter(false);
      if (engine && was) await engine.interpreter(false);
      return { ok: true, on: false };
    }
    if (this.disposed) return { ok: false, on: false, problem: 'offline' };
    if (readLane() === 'classic') return { ok: false, on: false, problem: 'classic' };
    if (await this.appLocked()) return { ok: false, on: false, problem: 'locked' };
    // A microphone opened only for the interpreter is closed again when it does not come on.
    const opened = !this.voiceOn;
    const fail = (problem: InterpreterProblem) => {
      if (opened && this.voiceOn) this.stopVoice();
      return { ok: false, on: false, problem };
    };
    if (opened) await this.startVoice(undefined, true, 'interpreter');
    if (!this.voiceOn || !this.engine) return fail(this.online ? 'mic' : 'offline');
    if (await this.appLocked()) return fail('locked');
    const engine = this.engine;
    const generation = this.generation;
    const answer = await engine.interpreter(true);
    if (generation !== this.generation || this.disposed) return fail('offline');
    if (!answer || answer.ok !== true || answer.on !== true) {
      const code = String(answer?.code || '');
      return fail(code === 'ptt' || code === 'no_translator' ? code : code === 'no_session' ? 'offline' : 'failed');
    }
    // Locked while the engine was switching: switched straight back off.
    if (await this.appLocked()) {
      await engine.interpreter(false);
      return fail('locked');
    }
    this.markInterpreter(true);
    return { ok: true, on: true };
  }

  private markInterpreter(on: boolean): void {
    if (this.interpreterOn === on) return;
    this.interpreterOn = on;
    this.opts.dispatch({ type: 'interpreter', on });
    reportInterpreter(on);
  }

  private async appLocked(): Promise<boolean> {
    const status = await this.opts.ipc.invoke('facelock:status');
    return Boolean(status && typeof status === 'object' && (status as { locked?: unknown }).locked === true);
  }

  /** Push-to-talk or open mic: read when the page starts and again for every new conversation. */
  private async readListenMode(): Promise<void> {
    const ptt = await this.opts.ipc.invoke('ptt:get-state');
    if (ptt && typeof ptt === 'object' && 'mode' in ptt && (ptt.mode === 'ptt' || ptt.mode === 'conversation')) this.opts.dispatch({ type: 'listen-mode', mode: ptt.mode });
  }

  /** A typed message: shown at once, sent when the line is up. */
  async send(text: string): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    this.wordsNow();
    const history = this.opts.history();
    this.opts.dispatch({ type: 'user-typed', id: this.opts.newId(), text: clean, at: this.opts.now() });
    this.turnStopped = false;
    this.endSpeechCut();
    this.replyId = null;
    const stopsBefore = this.stops;
    if (!(await this.ensureConnected({ history, greet: false }))) return;
    this.opts.dispatch({ type: 'queue-flushed' });
    // Stop was pressed while the line was coming up: the message is not sent to work unseen.
    if (stopsBefore !== this.stops) return;
    await this.deliver(clean);
  }

  /**
   * Awareness: Jarvis speaks first. The line is brought up if it is down (without the microphone,
   * as for a typed message) and the cue goes to the brain, which says it in its own words.
   * False when the line did not come up or the brain was busy; nothing is shown as a user message.
   */
  async cue(text: string): Promise<boolean> {
    const clean = text.trim();
    if (!clean || this.disposed) return false;
    if (!(await this.ensureConnected({ history: this.opts.history(), greet: false }))) return false;
    const stopsBefore = this.stops;
    const answer = await this.engine?.cue(clean);
    const delivered = Boolean(answer && answer.ok === true && answer.delivered === true);
    // A new turn: the reply is shown, even after a Stop that a plain brain never closes with turn-idle.
    if (delivered && stopsBefore === this.stops) {
      this.turnStopped = false;
      this.endSpeechCut();
      this.opts.dispatch({ type: 'cue' });
    }
    return delivered;
  }

  /** The microphone is on the call. */
  get isVoiceOn(): boolean {
    return this.voiceOn;
  }

  /**
   * Voice on: connect if needed, then ask for the microphone and put it on the call.
   * `source`: a microphone from elsewhere (the phone's, in a Jarvis Remote call) in place of this PC's.
   * `greet`: false when a line follows at once (a wake word with a command), so Jarvis only answers it.
   * `by`: what opened it, for the app log.
   */
  async startVoice(source?: MediaStream, greet = true, by = source ? 'phone' : 'button'): Promise<void> {
    // A phone call while the voice is on (or opening): the phone's microphone takes over from this PC's.
    if (source && this.voiceStarting) await this.starting;
    if (source && this.voiceOn && this.mic) {
      this.clearQuiet();
      logMic(`handed over (${by})`);
      return this.mic.adopt(source);
    }
    // On again while a start that was called off is still winding down: wait for it, then start.
    if (this.voiceStarting && this.startStops !== this.voiceStops) {
      const stops = this.voiceStops;
      this.opts.dispatch({ type: 'voice', state: 'starting' });
      await this.starting;
      if (stops !== this.voiceStops) return;
    }
    if (this.voiceOn || this.voiceStarting || this.disposed) return;
    const run = this.openVoice(source, greet, by);
    this.starting = run;
    try {
      await run;
    } finally {
      if (this.starting === run) this.starting = null;
    }
  }

  private async openVoice(source: MediaStream | undefined, greet: boolean, by: string): Promise<void> {
    this.voiceStarting = true;
    const { dispatch } = this.opts;
    dispatch({ type: 'voice', state: 'starting' });
    const fresh = !this.online;
    const stopsBefore = this.startStops = this.voiceStops;
    // Voice off was asked for while this start was under way: the microphone stays shut.
    const stopped = () => stopsBefore !== this.voiceStops;
    if (!(await this.ensureConnected({ history: this.opts.history(), greet: greet && fresh && this.opts.history().length === 0 })) || stopped()) {
      this.voiceStarting = false;
      dispatch({ type: 'voice', state: 'off' });
      return;
    }
    // The call can end while the microphone is still opening; this microphone is then let go, not kept.
    const mic = this.mic;
    const generation = this.generation;
    try {
      if (source) await mic!.adopt(source);
      else await mic!.acquire();
      if (generation !== this.generation || stopped()) {
        mic?.release();
        dispatch({ type: 'voice', state: 'off' });
        return;
      }
      this.client!.enableMic(true);
      this.voiceOn = true;
      // A new call: its own counters (the audio track of an earlier one stays known).
      this.diag = { ...VoiceSession.freshDiag(this.diag.engine), botTrack: this.diag.botTrack, since: this.opts.now() };
      logMic(`on (${by})`);
      // The phone decides itself how long its call lasts.
      if (!source) this.startQuiet();
      dispatch({ type: 'voice', state: 'on' });
    } catch (err) {
      mic?.release();
      dispatch({ type: 'voice', state: 'off' });
      if (generation !== this.generation || stopped()) return;
      const problem = describeMicError(err);
      this.noteError(problem.detail ? `${problem.title} — ${problem.detail}` : problem.title);
      dispatch({ type: 'error', id: this.opts.newId(), text: problem.title, detail: problem.detail, at: this.opts.now() });
    } finally {
      this.voiceStarting = false;
    }
  }

  /** Voice off: the microphone leaves the call; typed chat goes on. */
  stopVoice(why = 'switched off'): void {
    this.voiceStops += 1;
    this.clearQuiet();
    if (this.voiceOn) logMic(`off (${why})`);
    if (!this.voiceOn && !this.mic && !this.voiceStarting) return;
    // No microphone, no interpreter: switched off with it.
    if (this.interpreterOn) {
      const engine = this.engine;
      this.markInterpreter(false);
      void engine?.interpreter(false);
    }
    this.voiceOn = false;
    try {
      this.client?.enableMic(false);
    } catch {
      /* call already gone */
    }
    this.mic?.release();
    this.opts.dispatch({ type: 'voice', state: 'off' });
  }

  private clearQuiet(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = null;
  }

  private startQuiet(): void {
    this.clearQuiet();
    this.quietTimer = setTimeout(() => {
      this.stopVoice('5 minutes without words');
      this.opts.dispatch({ type: 'notice', id: this.opts.newId(), text: t('chat.micQuiet'), at: this.opts.now() });
    }, MIC_QUIET_MS);
  }

  /** Somebody said or typed something: an open microphone's quiet time starts again. */
  private wordsNow(): void {
    if (this.quietTimer) this.startQuiet();
  }

  /** Push-to-talk: the user holds / lets go of the talk button. */
  async talk(holding: boolean): Promise<void> {
    if (!this.voiceOn || !this.engine) return;
    this.wordsNow();
    this.opts.dispatch({ type: 'holding', on: holding });
    await this.engine.turn(holding ? 'start' : 'end');
  }

  /**
   * Stop: drop the rest of this reply, stop the brain's work, silence the voice.
   *
   * The chat says "stopping" at once and "stopped" (`stop-settled`) only when the engine has answered.
   * The questions the app asks for the tools this page runs are answered no in main (`stopPageTools`),
   * and a tool call of the stopped turn that has not started does not start (`runTool`).
   */
  async stop(): Promise<void> {
    this.stops += 1;
    const mine = this.stops;
    const unanswered = this.awaitingFirst;
    // The typed line nothing has come back for: the engine keeps exactly that line from starting, whether it
    // waits there, is being handed to the brain, or has not arrived yet (engine agent_service `stop_lines`).
    const pending = unanswered ? this.pendingLine ?? undefined : undefined;
    // An answer was on its way or being written when Stop was pressed.
    const answering = unanswered || this.replyId !== null;
    this.turnStopped = true;
    this.speechCut = true;
    this.opts.dispatch({ type: 'stop' });
    const audio = this.opts.audioElement?.();
    if (audio) {
      audio.muted = true;
      // A second Stop restarts the wait; a Jarvis Remote call keeps this PC quiet (data-quiet) after it.
      // The mute lasts longer than the wait while the stopped turn is still being spoken (`muteStoppedSpeech`).
      if (this.unmuteTimer) clearTimeout(this.unmuteTimer);
      this.unmuteTimer = setTimeout(() => {
        this.unmuteTimer = null;
        this.muteStoppedSpeech();
      }, 1200);
    }
    this.stopPageTools();
    const engine = this.engine;
    if (!engine) {
      this.opts.dispatch({ type: 'stop-settled' });
      return;
    }
    const current = () => mine === this.stops && this.turnStopped && !this.disposed && this.engine === engine;
    let answer = await engine.interrupt(pending);
    // The line was handed over and the engine had shown nothing of it yet: the stop can arrive before the
    // engine has begun the turn. A typed line is named to the engine, which then refuses it whenever it
    // arrives, and answers "stopped" at once. For a line the engine cannot match (a spoken one, or a brain
    // that is not the agent brain) the stop is sent again a few times, until the engine says it stopped the
    // work, as long as no new turn began and Stop was not pressed again.
    if (unanswered) {
      for (const wait of STOP_AGAIN_MS) {
        if (answer === null || answer.stopped === true || !current()) break;
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (!current()) break;
        answer = await engine.interrupt(pending);
      }
    }
    if (this.disposed) return;
    // null = the request never reached the engine: the work may still be running, so say so.
    if (answer === null) {
      this.opts.dispatch({ type: 'error', id: this.opts.newId(), text: t('error.stopFailed'), at: this.opts.now() });
      return;
    }
    if (mine !== this.stops) return;
    // Only the agent brain's work is ended by the engine. Another brain's request cannot be cut off from
    // here: it goes on to the end of its answer, and the chat says so rather than "stopped" alone.
    if (!this.agentBrain && answering && answer.stopped !== true && this.turnStopped) {
      this.opts.dispatch({ type: 'notice', id: this.opts.newId(), text: t('chat.stopNotAborted'), at: this.opts.now() });
    }
    this.opts.dispatch({ type: 'stop-settled' });
  }

  /**
   * The bot's player after a Stop: muted for the short wait, and for as long as speech of the stopped turn
   * is going; otherwise as a Jarvis Remote call left it (data-quiet). Only called while, or when, a Stop's
   * cut is in force: the player is not touched at any other time.
   */
  private muteStoppedSpeech(): void {
    const audio = this.opts.audioElement?.();
    if (!audio) return;
    audio.muted = this.unmuteTimer !== null || (this.speechCut && this.botTalking) || audio.dataset.quiet === '1';
  }

  /** A new turn has begun: what is spoken from now on is its own, heard and shown. */
  private endSpeechCut(): void {
    if (!this.speechCut) return;
    this.speechCut = false;
    this.muteStoppedSpeech();
  }

  /**
   * The app tools this page was running when Stop was pressed belong to the stopped turn. Main answers
   * the questions it asked for them with no and asks no new one for a page (`voice-beta:turn-stop` stop),
   * until they came back (settled). They are never cut off in the middle: a write under way finishes.
   */
  private stopPageTools(): void {
    for (const job of this.runningTools) {
      this.stoppedTools.add(job);
      this.cutTools.add(job);
    }
    if (!this.stoppedTools.size) return;
    const { ipc } = this.opts;
    void ipc.invoke('voice-beta:turn-stop', { phase: 'stop' });
    if (this.settling) return;
    const back = (async () => {
      while (this.stoppedTools.size) await Promise.allSettled([...this.stoppedTools]);
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STOPPED_TOOLS_WAIT_MS);
    });
    const mine: Promise<void> = Promise.race([back, late])
      .then(async () => {
        if (timer) clearTimeout(timer);
        // A tool that is still out after the wait is no longer held against the next turn (main's own limit is the same).
        this.stoppedTools.clear();
        await ipc.invoke('voice-beta:turn-stop', { phase: 'settled' });
      })
      .catch(() => {})
      .finally(() => {
        if (this.settling === mine) this.settling = null;
      });
    this.settling = mine;
  }

  /** End the conversation (the engine keeps running for a while, warm). */
  async hangup(): Promise<void> {
    this.dropCall();
    this.opts.dispatch({ type: 'disconnected' });
    await this.opts.ipc.invoke('voice-beta:hangup');
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unsubscribeLock?.();
    this.unsubscribeLock = null;
    attachInterpreter(null);
    if (this.online || this.client) {
      this.dropCall();
      void this.opts.ipc.invoke('voice-beta:hangup');
    }
  }

  /** Microphone and bot voice levels (0–1) for the core visual; read every animation frame. */
  levels(): { mic: number; bot: number } {
    let bot = 0;
    if (this.botAnalyser && this.botData) {
      this.botAnalyser.getByteTimeDomainData(this.botData);
      let peak = 0;
      for (const v of this.botData) peak = Math.max(peak, Math.abs(v - 128));
      bot = peak / 128;
    }
    const mic = this.voiceOn ? this.mic?.level ?? 0 : 0;
    const at = this.opts.now();
    if (mic > MIC_SOUND) this.diag.micSoundAt = at;
    if (bot > BOT_SOUND) this.diag.botSoundAt = at;
    return { mic, bot };
  }

  /** A snapshot for the live diagnostics panel (polled while it is open). */
  diagnostics(): VoiceDiagnostics {
    const { mic, bot } = this.levels();
    return { ...this.diag, online: this.online, micOpen: this.voiceOn && Boolean(this.mic), micLevel: mic, botLevel: bot };
  }

  private noteError(text: string): void {
    this.diag.errors += 1;
    this.diag.lastError = String(text).slice(0, 200);
    this.diag.lastErrorAt = this.opts.now();
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private botContext: AudioContext | null = null;
  private botAnalyser: AnalyserNode | null = null;
  private botData: Uint8Array<ArrayBuffer> | null = null;

  /** Listen to the bot's voice for the visual only (the <audio> element plays it). */
  private watchBot(stream: MediaStream): void {
    this.stopBotWatch();
    if (typeof AudioContext === 'undefined') return;
    try {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(stream).connect(analyser);
      this.botContext = context;
      this.botAnalyser = analyser;
      this.botData = new Uint8Array(analyser.fftSize);
    } catch {
      /* decoration only */
    }
  }

  private stopBotWatch(): void {
    this.botContext?.close().catch(() => {});
    this.botContext = null;
    this.botAnalyser = null;
    this.botData = null;
  }

  private dropCall(): void {
    this.generation += 1;
    this.markInterpreter(false);
    imagesIdle();
    this.online = false;
    this.clearQuiet();
    if (this.voiceOn) logMic('off (the call ended)');
    this.voiceOn = false;
    this.replyId = null;
    this.turnStopped = false;
    this.speechCut = false;
    this.botTalking = false;
    this.awaitingFirst = false;
    this.pendingLine = null;
    const client = this.client;
    this.client = null;
    this.engine = null;
    this.mic?.release();
    this.mic = null;
    this.connecting = null;
    if (client) client.disconnect().catch(() => {});
    this.stopBotWatch();
    const audio = this.opts.audioElement?.();
    if (audio) audio.srcObject = null;
  }

  private async deliver(text: string): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.sendText(text, { run_immediately: true, audio_response: this.voiceOn || this.opts.speakReplies() });
      this.awaitingFirst = true;
      this.pendingLine = text;
    } catch (err) {
      this.opts.dispatch({ type: 'error', id: this.opts.newId(), text: t('error.sendFailed'), detail: err instanceof Error ? err.message : String(err), at: this.opts.now() });
    }
  }

  private ensureConnected(agent: { history: HistoryTurn[]; greet: boolean }): Promise<boolean> {
    if (this.online && this.client) return Promise.resolve(true);
    if (!this.connecting) {
      const mine: Promise<boolean> = this.connect(agent).finally(() => {
        if (this.connecting === mine) this.connecting = null;
      });
      this.connecting = mine;
    }
    return this.connecting;
  }

  private async connect({ history, greet }: { history: HistoryTurn[]; greet: boolean }): Promise<boolean> {
    const { ipc, dispatch } = this.opts;
    const generation = ++this.generation;
    dispatch({ type: 'connect-start' });
    await this.readListenMode();
    const tools = this.tools.definitions();
    const chat = this.opts.chatId?.() ?? '';
    const agent: AgentPayload = { greet, ...(history.length ? { history } : null), ...(tools.length ? { tools } : null), ...(chat ? { chat } : null) };
    // The character chosen on the Character page; read for every new conversation.
    const character = await currentCharacter(ipc);
    if (generation !== this.generation || this.disposed) return false;
    const started = await ipc.invoke('voice-beta:start', { character, agent, startedAt: this.opts.now() });
    if (generation !== this.generation || this.disposed) return false;
    if (!started.ok) {
      const problem = describeStartFailure(started);
      dispatch({ type: 'connect-failed', title: problem.title, detail: problem.detail });
      return false;
    }
    this.agentBrain = started.agent === true;
    dispatch({ type: 'connect-webrtc', agent: this.agentBrain });
    // Plan F8: memory or awareness too long for one conversation was shortened; say so once.
    if (started.trimmed?.length) dispatch({ type: 'notice', id: this.opts.newId(), text: t('chat.trimmed'), at: this.opts.now() });
    const endpoint = { url: started.url, token: started.token };
    this.engine = createEngineClient(endpoint, this.opts.fetchImpl);
    const mic = new MicManager();
    this.mic = mic;
    try {
      const client = this.opts.createClient(this.callbacks(generation), mic);
      this.client = client;
      await client.connect({
        webrtcRequestParams: {
          endpoint: `${endpoint.url}/api/offer`,
          headers: new Headers({ 'x-jarvis-voice-token': endpoint.token }),
          timeout: 20_000,
        },
      });
    } catch (err) {
      if (generation !== this.generation) return false;
      const problem = await describeConnectError(err);
      this.dropCall();
      dispatch({ type: 'connect-failed', title: problem.title, detail: problem.detail });
      return false;
    }
    if (generation !== this.generation || this.disposed) return false;
    this.online = true;
    dispatch({ type: 'connected' });
    return true;
  }

  private callbacks(generation: number): RtcCallbacks {
    const live = () => generation === this.generation && !this.disposed;
    const { dispatch } = this.opts;
    const id = () => this.opts.newId();
    const now = () => this.opts.now();
    return {
      onDisconnected: () => {
        // A call that never came up is reported by connect() itself, with the reason.
        if (!live() || !this.online) return;
        this.diag.disconnects += 1;
        this.dropCall();
        dispatch({ type: 'disconnected' });
      },
      onBotLlmStarted: () => {
        if (!live()) return;
        // A reply that starts once the stopped turn is over (the engine's "idle") is a new one: a reminder,
        // a finished job. One that was on its way when Stop was pressed is still the stopped turn's.
        if (!this.turnStopped) this.endSpeechCut();
        this.awaitingFirst = false;
        this.pendingLine = null;
        this.replyId = id();
        this.diag.replies += 1;
        dispatch({ type: 'reply-start', id: this.replyId, at: now(), by: speakingAs() ?? speakerName() });
      },
      // The reply as the LLM streams it (RTVI 2.2 `llm-raw-text`; the engine turns it on in pipeline.py).
      onLlmRawText: (data) => {
        if (!live()) return;
        const text = (data as { text?: unknown })?.text;
        if (typeof text !== 'string') return;
        if (!this.replyId) this.replyId = id();
        dispatch({ type: 'reply-text', id: this.replyId, text, at: now() });
      },
      onBotLlmStopped: () => {
        if (!live()) return;
        this.replyId = null;
        dispatch({ type: 'reply-end' });
      },
      onBotOutput: (data) => {
        if (!live()) return;
        const text = (data as { text?: unknown })?.text;
        if (typeof text !== 'string') return;
        this.wordsNow();
        dispatch({ type: 'bot-output', id: id(), text, at: now() });
      },
      // What the user said (RTVI 2.2 `user-input`). Only speech: typed text is already in the chat,
      // and a backchannel ("mhm" while Jarvis talks) is not a turn.
      onUserInput: (data) => {
        if (!live()) return;
        const { text, final, input_type: kind } = (data ?? {}) as { text?: unknown; final?: unknown; input_type?: unknown };
        if (typeof text !== 'string' || kind !== 'transcription') return;
        if (text.trim()) this.wordsNow();
        if (final === true) {
          this.diag.heard += 1;
          this.diag.lastHeard = text.slice(0, 120);
          this.diag.lastHeardAt = now();
          // A spoken line starts a new turn (not while interpreting: the line goes to the translator).
          if (!this.interpreterOn) {
            this.turnStopped = false;
            this.endSpeechCut();
            this.awaitingFirst = true;
            this.pendingLine = null; // a spoken line: the engine heard it itself, there is nothing to name
          }
          dispatch({ type: 'user-transcript', id: id(), text, at: now() });
        } else {
          this.diag.interimAt = now();
          dispatch({ type: 'user-interim', text });
        }
      },
      onUserStartedSpeaking: () => {
        if (!live()) return;
        this.diag.speechStarts += 1;
        dispatch({ type: 'user-speaking', on: true });
      },
      onUserStoppedSpeaking: () => live() && dispatch({ type: 'user-speaking', on: false }),
      onBotStartedSpeaking: () => {
        if (!live()) return;
        this.diag.botStarts += 1;
        this.botTalking = true;
        if (this.speechCut) {
          // The stopped turn, still being spoken by the engine: muted here, and not a fresh "speaking".
          this.muteStoppedSpeech();
          return;
        }
        dispatch({ type: 'bot-speaking', on: true });
      },
      onBotStoppedSpeaking: () => {
        if (!live()) return;
        this.botTalking = false;
        if (this.speechCut) this.muteStoppedSpeech();
        this.wordsNow();
        dispatch({ type: 'bot-speaking', on: false });
      },
      onTrackStarted: (track, participant) => {
        if (!live() || track.kind !== 'audio' || participant?.local) return;
        const audio = this.opts.audioElement?.();
        if (!audio) return;
        const stream = new MediaStream([track]);
        this.diag.botTrack = true;
        audio.srcObject = stream;
        followSpeaker(audio);
        audio.play().catch(() => {});
        this.watchBot(stream);
      },
      onServerMessage: (data) => {
        if (!live()) return;
        const message = asEngineMessage(data);
        if (message) this.onEngineMessage(message);
      },
      onError: (message) => {
        // The engine's own `jarvis-error` carries the useful description; the generic RTVI error is
        // shown only when it ends the conversation.
        const data = (message as { data?: { message?: string; error?: string; fatal?: boolean } })?.data;
        if (!live()) return;
        if (data?.message || data?.error) this.noteError(String(data?.message || data?.error));
        if (data?.fatal !== true) return;
        dispatch({ type: 'error', id: id(), text: t('error.engine'), detail: data?.message || data?.error || undefined, fatal: true, at: now() });
        this.dropCall();
      },
    };
  }

  /** The brain asked this app to run one of its tools: run it, answer the engine, show the result. */
  private async runTool(callId: string, name: string, args: unknown): Promise<void> {
    const engine = this.engine;
    const generation = this.generation;
    if (typeof callId !== 'string' || !callId) return;
    const toolName = typeof name === 'string' ? name : '';
    // A new turn's tool waits until the stopped turn's tools came back, so main can tell this turn's
    // question from theirs (a Stop must never answer the new turn's question).
    while (!this.turnStopped && this.settling) await this.settling;
    // The user stopped this turn: a call that has not started does not start, and its line in the chat says so.
    if (this.turnStopped) {
      if (engine) await engine.toolResult(callId, false, STOPPED_TOOL_TEXT);
      if (generation !== this.generation || this.disposed || toolName === 'quick_command') return;
      this.opts.dispatch({ type: 'tool-summary', id: `app-tool-${callId}`, tool: toolName, label: toolLabel(toolName), ok: false, summary: t('chat.toolNotStartedDetail'), at: this.opts.now(), stopped: 'not-started' });
      return;
    }
    const job = this.tools.run(toolName, args);
    this.runningTools.add(job);
    let result: Awaited<typeof job>;
    try {
      result = await job;
    } finally {
      this.runningTools.delete(job);
      this.stoppedTools.delete(job);
    }
    // Stop was pressed while it ran. It was not cut in half: it ran to its end, and the chat shows what it
    // really did, also though the turn was stopped.
    const afterStop = this.cutTools.has(job);
    // The call may have ended meanwhile; the engine then no longer waits for this answer.
    if (engine) await engine.toolResult(callId, result.ok, result.text, result.image, result.checked);
    if (generation !== this.generation || this.disposed) return;
    // The engine asks quick_command about every short line; "not a quick command" is no event for the chat.
    if (toolName === 'quick_command' && !result.ok) return;
    // What it was sent, shortened and masked, for the side panel's Console.
    const sent = argsLine(toolName, args);
    this.opts.dispatch({
      type: 'tool-summary',
      id: `app-tool-${callId}`,
      tool: toolName,
      label: toolLabel(toolName),
      ok: result.ok,
      summary: result.summary || (result.ok ? t('chat.toolDone') : t('chat.toolFailed')),
      at: this.opts.now(),
      ...(result.ok && result.memories?.length ? { memories: result.memories } : null),
      ...(!result.ok && result.text ? { reason: result.text.slice(0, 1500) } : null),
      ...(sent ? { args: sent } : null),
      ...(afterStop ? { stopped: 'after' as const } : null),
    });
  }

  /**
   * The engine's report of a Stop (agent.py `stop_turn`): which runs were going on and what the stop does to
   * each, which background jobs go on, and whether the stop was confirmed. What goes on is said, never hidden.
   */
  private onStopReport(message: ActivityStopped): void {
    const { dispatch } = this.opts;
    const running: { id: string; cut: 'ended' | 'handed' }[] = [];
    for (const row of Array.isArray(message.running) ? message.running.slice(0, 80) : []) {
      const item = row as { id?: unknown; cut?: unknown } | null;
      if (item && typeof item.id === 'string' && (item.cut === 'ended' || item.cut === 'handed')) running.push({ id: `tool-${item.id}`, cut: item.cut });
    }
    if (running.length) dispatch({ type: 'stop-report', running });
    const jobs = (Array.isArray(message.jobs) ? message.jobs : []).filter((job): job is string => typeof job === 'string' && Boolean(job.trim())).map((job) => shorten(job, 80));
    if (jobs.length) dispatch({ type: 'notice', id: this.opts.newId(), text: t('chat.stopJobsRunning', { jobs: jobs.slice(0, 5).join('; ') }), at: this.opts.now() });
    if (message.confirmed === false) dispatch({ type: 'error', id: this.opts.newId(), text: t('chat.stopUnconfirmed'), at: this.opts.now() });
  }

  private onEngineMessage(message: EngineMessage): void {
    const { dispatch } = this.opts;
    const now = this.opts.now();
    // The engine has shown something of the turn; its "idle" says the turn (a stopped one too) is over.
    this.awaitingFirst = false;
    this.pendingLine = null;
    if (message.type === 'jarvis-activity' && message.state === 'idle') this.turnStopped = false;
    switch (message.type) {
      case 'jarvis-activity':
        // A picture request is on its way to Google while make_image / edit_image runs (the privacy strip's flag).
        if (message.state === 'working' && IMAGE_TOOLS.has(shortToolName(message.tool))) imageStarted(String(message.id));
        else if (message.state === 'step_done') imageEnded(String(message.id));
        else if (message.state === 'idle') imagesIdle();
        if (message.state === 'working') dispatch({ type: 'tool-start', id: `tool-${message.id}`, label: message.label || message.tool || t('chat.toolWorking'), tool: shortToolName(message.tool) || undefined, target: stepTarget(shortToolName(message.tool), message.args), args: argsLine(shortToolName(message.tool), message.args) || undefined, at: now, ...(isScreenTool(message.tool) ? { screen: true } : null) });
        else if (message.state === 'step_done') dispatch({ type: 'tool-done', id: `tool-${message.id}`, ok: message.ok !== false, ms: typeof message.ms === 'number' ? message.ms : undefined, ...(message.output ? { result: shorten(message.output, 160) } : null), ...(message.cut === 'ended' || message.cut === 'handed' ? { cut: message.cut } : null) });
        else if (message.state === 'stopped') this.onStopReport(message);
        else if (message.state === 'idle') dispatch({ type: 'turn-idle' });
        else if (message.state === 'background') dispatch({ type: 'background', count: Number(message.count) || 0, label: String(message.label || '') });
        break;
      case 'jarvis-thinking':
        dispatch({ type: 'thinking', text: String(message.text || '') });
        break;
      case 'jarvis-floor':
        dispatch({ type: 'floor-quiet' });
        break;
      case 'jarvis-error': {
        const problem = describeEngineError(message);
        this.noteError(problem.detail ? `${problem.title} — ${problem.detail}` : problem.title);
        dispatch({ type: 'error', id: this.opts.newId(), text: problem.title, detail: problem.detail, fatal: message.fatal === true, at: now });
        if (message.fatal) this.dropCall();
        break;
      }
      case 'jarvis-speed':
        recordSpeed(message);
        break;
      case 'jarvis-idle':
        dispatch({ type: 'notice', id: this.opts.newId(), text: t('chat.idleClosed'), at: now });
        break;
      case 'jarvis-unheard':
        dispatch({ type: 'notice', id: this.opts.newId(), text: t('chat.unheard'), at: now });
        break;
      case 'jarvis-voice':
        // A status line under the chat box, once per session; not a message in the conversation.
        showVoiceNote(t('chat.voiceFallback'));
        break;
      case 'jarvis-tool-call':
        void this.runTool(message.id, message.name, message.args);
        break;
      case 'jarvis-document': {
        const file = asMadeFile(message);
        const label = file && file.kind === 'png'
          ? imagesText(file.action === 'made' ? 'images.made' : 'images.copied')
          : file && docsText(file.action === 'made' ? 'docs.made' : file.action === 'edited' ? 'docs.edited' : 'docs.copied');
        if (file && label) dispatch({ type: 'file-made', id: this.opts.newId(), file, label, at: now });
        break;
      }
      case 'jarvis-interpreter':
        if (message.state === 'on') this.markInterpreter(true);
        else if (message.state === 'off') {
          const was = this.interpreterOn;
          this.markInterpreter(false);
          // Switched off from the engine's side (a spoken "stop translating", Stop, the lock): say so.
          if (was && message.why && message.why !== 'user') dispatch({ type: 'notice', id: this.opts.newId(), text: interpText('interp.ended'), at: now });
        } else if (message.state === 'line' && typeof message.text === 'string' && message.text.trim()) {
          this.wordsNow();
          dispatch({ type: 'interpreter-line', id: this.opts.newId(), text: message.text, to: message.to === 'bn' ? 'bn' : 'en', at: now });
        } else if (message.state === 'failed') {
          dispatch({ type: 'error', id: this.opts.newId(), text: interpText(message.code === 'behind' ? 'interp.behind' : 'interp.failedLine'), detail: typeof message.heard === 'string' ? message.heard.slice(0, 200) : undefined, at: now });
        }
        break;
      default:
        break;
    }
  }
}
