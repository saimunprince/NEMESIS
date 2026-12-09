import type { IpcClient } from '../../services/ipc';
import {
  addThought,
  awarenessCamera,
  awarenessLog,
  awarenessScreenshot,
  awarenessSnapshot,
  awarenessView,
  configureAwareness,
  onAwarenessEvent,
  setAwarenessView,
  soulThink,
  type AwarenessEvent,
  type AwarenessPhase,
  type AwarenessSnapshot,
  type MemoryWrite,
  type SoulResult,
  type ThoughtKind,
} from '../../services/awareness';
import { CAMERA_KEYS, cameraPhoto, readSavedCamera } from '../../services/camera';
import { awarenessGapFactor, isQuietNow, isSilenced, noteNudge, refreshProactive } from '../../services/proactive';

/**
 * The mind of Awareness in this interface.
 *
 * The main process sends a tick every 10 s while Awareness is on. On a tick this decides whether a
 * thought is due (every 20 minutes of presence, or when the user comes back after 10 minutes or
 * more), and if so asks the user's own AI brain what to do with the moment: stay silent, say one
 * short thing, or look first: at the screen, or (only when the user switched Camera on) through
 * the webcam. One look per thought at most.
 *
 * It does nothing while Jarvis is locked, while Windows is locked, while the user is away or on a
 * call, or while a conversation turn is under way. Every decision is written to the app's
 * awareness log and kept as a thought for the Thoughts page.
 *
 * It does not speak (it may still think and note) while the user asked Jarvis to be quiet or inside
 * their quiet hours, and never about a kind of thing ("topic") the user turned down three times in a
 * week (nudge learning, ported from the owner's Zoya repo; "Not helpful" on the Thoughts page or
 * "stop suggesting that" by voice). Turned-down topics also widen the gap between two things said.
 */

export const HEARTBEAT_MS = 20 * 60_000;
/** Coming back counts as a moment after this long away. */
export const BACK_AFTER_MIN = 10;
const BACK_GAP_MS = 2 * 60_000;
const SPEAK_GAP_MS = 30 * 60_000;
export const DAILY_THOUGHTS = 40;
export const DAILY_SPOKEN = 6;
/** After a failed or refused thought. */
export const REST_MS = 10 * 60_000;
const CUE_TRIES = 3;
const CUE_WAIT_MS = 2500;
/** The engine's sign for "this is Jarvis's own impulse, not the user" (jarvis-voice agent_service.py). */
const CUE_MARK = '[JARVIS_AWARENESS]';

const STATE_KEY = 'jarvis-next:awareness-state';

/** Refusals that mean something has to be set up before Awareness can think. */
export function isNeed(code: string): boolean {
  return /_key_missing$/.test(code) || code === 'brain_not_claude' || code === 'no_memory' || code === 'cloud_no_agent' || code === 'no_access';
}

export interface Decision {
  action: 'silent' | 'speak' | 'look_screen' | 'look_camera';
  say: string;
  note: string;
  mood: string;
  /** What kind of thing it would say; 'other' when the brain did not say. */
  topic: Topic;
}

/** The kinds of thing Awareness says, so the user can turn one kind down (nudge kind 'awareness:<topic>'). */
export const TOPICS = ['break', 'health', 'focus', 'work', 'reminder', 'chat', 'other'] as const;
export type Topic = (typeof TOPICS)[number];
const TOPIC_WORDS: Record<Topic, string> = {
  break: 'taking a break',
  health: 'health and rest',
  focus: 'focus and distractions',
  work: 'help with their work',
  reminder: 'things they meant to do',
  chat: 'small talk',
  other: 'other remarks',
};

const one = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The brain's reply → a decision. Anything unreadable is silence. */
export function parseDecision(text: string): Decision {
  let raw: Record<string, unknown> | null = null;
  const body = String(text || '').trim();
  for (const candidate of [body, body.match(/\{[\s\S]*\}/)?.[0] ?? '']) {
    if (!candidate || raw) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') raw = parsed as Record<string, unknown>;
    } catch {
      /* try the next shape */
    }
  }
  if (!raw) return { action: 'silent', say: '', note: '', mood: '', topic: 'other' };
  const say = one(raw.say, 400).replace(/^["“]+|["”]+$/g, '');
  let action: Decision['action'] = raw.action === 'speak' || raw.action === 'look_screen' || raw.action === 'look_camera' ? raw.action : 'silent';
  if (action === 'speak' && !say) action = 'silent';
  const topic: Topic = (TOPICS as readonly string[]).includes(String(raw.topic)) ? (raw.topic as Topic) : 'other';
  return { action, say: action === 'speak' ? say : '', note: one(raw.note, 240), mood: one(raw.mood, 40), topic };
}

export interface Trigger {
  kind: 'heartbeat' | 'back';
  awayMinutes?: number;
}

export interface Persona {
  id: string;
  name: string;
  prompt: string;
  /** What this character looks out for and when it speaks up (Character page); empty = the personality alone. */
  awareness?: string;
}

function clock(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' });
}

export function systemPrompt(persona: Persona, opts: { camera?: boolean } = {}): string {
  return [
    `You are ${persona.name}. This is who you are when you talk with the person at this computer:`,
    persona.prompt,
    ...(persona.awareness?.trim() ? [`What you care about and notice (this decides what moves you to speak):
${persona.awareness.trim()}`] : []),
    'Right now nobody has asked you anything. This is your own quiet awareness of their day: you are present on this computer like someone in the same room.',
    'Decide what to do with this moment. Most moments call for silence. Speak only when a caring, attentive person in the room would: a real reason, at a good time, in one short sentence. Never recite what you see, and never say that you are watching, tracking or monitoring.',
    'You may read your memory notes, and write a note when you learned something about them that is worth keeping.',
    'Answer with one JSON object and nothing else:',
    // The webcam is named only when the user has switched Camera on.
    `{"action": "silent" | "speak" | "look_screen"${opts.camera ? ' | "look_camera"' : ''}, "say": "what is on your mind to say, if speak", "topic": ${TOPICS.map((x) => `"${x}"`).join(' | ')} (the kind of thing you would say), "note": "one line: what you noticed and why you chose this", "mood": "one word for how you feel"}`,
  ].join('\n');
}

export function momentPrompt(snapshot: AwarenessSnapshot, trigger: Trigger, opts: { canLook: boolean; canSpeak: boolean; looked: boolean; canCamera?: boolean; sawCamera?: boolean; quiet?: boolean; silenced?: readonly Topic[] }): string {
  const a = snapshot.active;
  const front = !a ? 'not known' : a.own ? 'Jarvis itself' : a.private ? `${a.app} (a private window: you cannot see it)` : `${a.app}${a.title ? `: ${a.title}` : ''}`;
  return [
    `NOW: ${clock(snapshot.now)}`,
    trigger.kind === 'back' ? `WHAT JUST HAPPENED: they came back to the computer after about ${trigger.awayMinutes ?? 0} minutes away.` : 'WHAT JUST HAPPENED: nothing in particular. Time has passed while they are at the computer.',
    `IN FRONT RIGHT NOW: ${front}`,
    `They have been at it for about ${snapshot.activeStretchMinutes} minutes without a long break.${snapshot.watching ? ' They seem to be watching something.' : ''}${snapshot.onBattery ? ' The computer is on battery.' : ''}`,
    snapshot.digest.length ? `THEIR DAY ON THIS COMPUTER (oldest first):\n${snapshot.digest.join('\n')}` : 'THEIR DAY ON THIS COMPUTER: nothing recorded yet.',
    snapshot.recentDays.length ? `EARLIER DAYS (most recent first):\n${snapshot.recentDays.join('\n')}` : '',
    opts.sawCamera ? 'A picture taken through their webcam just now is attached. You cannot look again: decide now, silent or speak.' : opts.looked ? 'A picture of their screen as it is now is attached. You cannot look again: decide now, silent or speak.' : opts.canLook ? 'You may look at their screen once before deciding (action "look_screen"). Do it only when seeing it would change what you do.' : 'You cannot look at the screen right now: decide, silent or speak.',
    opts.canCamera && !opts.looked && !opts.sawCamera ? 'Instead of the screen you may look at them through their webcam once before deciding (action "look_camera"). One look per moment, screen or webcam. Do it only when seeing them would change what you do.' : '',
    opts.canSpeak
      ? ''
      : opts.quiet
        ? 'RIGHT NOW YOU CANNOT SPEAK ALOUD (they asked you to keep quiet for now). Stay silent; you may still note what is worth remembering.'
        : 'RIGHT NOW YOU CANNOT SPEAK ALOUD (you have said enough for a while). Stay silent; you may still note what is worth remembering.',
    opts.canSpeak && opts.silenced?.length
      ? `They turned these kinds of remarks down lately, so do not speak about them for now: ${opts.silenced.map((x) => TOPIC_WORDS[x]).join(', ')}.`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function cueText(decision: Decision, now: number): string {
  return [
    `${CUE_MARK} This is your own impulse to speak first. The user has not said anything.`,
    `It is ${clock(now)}.`,
    decision.note ? `What you noticed: ${decision.note}` : '',
    decision.mood ? `How you feel: ${decision.mood}` : '',
    `What is on your mind to say: "${decision.say}"`,
    'Say it now in your own words and your usual way of talking with them, in one short sentence (a second only if it is a question). Do not mention this note and do not call any tool for it. Then listen.',
  ]
    .filter(Boolean)
    .join('\n');
}

export interface BrainDeps {
  ipc: IpcClient;
  /** Jarvis's own lock screen is up (or its state is not known yet). */
  locked: () => boolean;
  /** A conversation turn is under way, or someone is speaking. */
  busy: () => boolean;
  /** Hand a line to the conversation for Jarvis to say. True when the engine took it. */
  cue: (text: string) => Promise<boolean>;
  persona: () => Promise<Persona>;
  /** May a thought look through the webcam (the user's Camera switch)? Read fresh for every thought. */
  camera?: () => boolean;
  /** One picture through the webcam. */
  photo?: typeof cameraPhoto;
  /** Asked to be quiet, or inside quiet hours (services/proactive.ts). */
  quiet?: () => boolean;
  /** Is this nudge kind silenced (the user turned it down three times in a week)? */
  silenced?: (kind: string) => boolean;
  /** Read the quiet state and silenced kinds again before a thought. */
  refreshGates?: () => Promise<unknown>;
  /** Awareness's gap between two things said, times this (turned-down remarks wait longer). */
  gapFactor?: () => number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

interface Counters {
  day: string;
  thoughts: number;
  spoken: number;
  lastAt: number;
  spokeAt: number;
}

const dayOf = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

function loadCounters(now: number): Counters {
  const fresh: Counters = { day: dayOf(now), thoughts: 0, spoken: 0, lastAt: 0, spokeAt: 0 };
  try {
    const raw = JSON.parse(localStorage.getItem(STATE_KEY) || 'null') as Partial<Counters> | null;
    if (!raw || typeof raw !== 'object') return fresh;
    const same = raw.day === fresh.day;
    return { day: fresh.day, thoughts: same ? Number(raw.thoughts) || 0 : 0, spoken: same ? Number(raw.spoken) || 0 : 0, lastAt: Number(raw.lastAt) || 0, spokeAt: Number(raw.spokeAt) || 0 };
  } catch {
    return fresh;
  }
}

export class AwarenessBrain {
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<void>;
  private off: (() => void) | null = null;
  private on = false;
  private thinking: AbortController | null = null;
  private osLocked = false;
  private away = false;
  private call = false;
  private back: Trigger | null = null;
  /** A refused or failed thought: what the top bar says until the next try. */
  private hold: { phase: 'needs' | 'resting'; code: string; until: number } | null = null;
  private counters: Counters;

  constructor(private readonly deps: BrainDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.wait = deps.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.counters = loadCounters(this.now());
  }

  /** Switch Awareness on: the main process starts its senses, and ticks start arriving. */
  async start({ fresh = false } = {}): Promise<void> {
    if (this.on) return;
    this.on = true;
    this.hold = null;
    this.back = null;
    this.counters = loadCounters(this.now());
    // Just switched on by hand: the first thought comes with the next tick, so a missing key shows at once.
    if (fresh) this.counters.lastAt = 0;
    setAwarenessView({ enabled: true, running: false, phase: 'starting', code: '', until: 0 });
    const status = await configureAwareness(this.deps.ipc, true);
    if (!this.on) return;
    if (!status || !status.running) {
      setAwarenessView({ running: false, phase: 'unavailable' });
      return;
    }
    this.off = onAwarenessEvent(this.deps.ipc, (event) => this.onEvent(event));
    setAwarenessView({ running: true, phase: this.deps.locked() ? 'locked' : 'on' });
  }

  /** Switch Awareness off: an open thought is dropped, the main process stops its senses. */
  async stop(): Promise<void> {
    const was = this.on;
    this.on = false;
    this.off?.();
    this.off = null;
    this.thinking?.abort();
    this.thinking = null;
    setAwarenessView({ enabled: false, running: false, phase: 'off', code: '', until: 0, mood: '' });
    // Also when it was never on here: the main process drops an old day's notes on this call.
    await configureAwareness(this.deps.ipc, false);
    if (was) awarenessLog(this.deps.ipc, 'info', 'Awareness: switched off.');
  }

  /** The page is going away: stop listening and drop an open thought. The saved choice stays. */
  dispose(): void {
    this.on = false;
    this.off?.();
    this.off = null;
    this.thinking?.abort();
    this.thinking = null;
  }

  /** The lock screen went up or down, or a turn ended: show the truth without waiting for a tick. */
  refresh(): void {
    if (!this.on || !awarenessView().running || this.thinking) return;
    setAwarenessView(this.phaseView());
  }

  /** Something may have been set up since the brain refused: the next tick tries again. */
  retry(): void {
    if (!this.hold || this.thinking) return;
    this.hold = null;
    this.counters.lastAt = 0;
  }

  onEvent(event: AwarenessEvent): void {
    if (!this.on) return;
    if (event.type === 'tick') {
      this.osLocked = event.locked === true;
      this.away = event.away === true;
      this.call = Boolean(event.micInCallBy);
    } else if (event.type === 'back' || event.type === 'unlock' || event.type === 'wake') {
      this.away = false;
      if (event.type === 'unlock') this.osLocked = false;
      const mins = Number(event.awayMinutes) || 0;
      if (mins >= BACK_AFTER_MIN) this.back = { kind: 'back', awayMinutes: mins };
    }
    if (event.type !== 'focus') this.evaluate();
  }

  private phaseView(): { phase: AwarenessPhase; code: string; until: number } {
    const plain = (phase: AwarenessPhase) => ({ phase, code: '', until: 0 });
    if (this.deps.locked() || this.osLocked) return plain('locked');
    if (this.call) return plain('call');
    if (this.away) return plain('away');
    if (this.hold) return { ...this.hold };
    if (this.counters.thoughts >= DAILY_THOUGHTS) return plain('capped');
    return plain('on');
  }

  private evaluate(): void {
    if (!this.on || this.thinking) return;
    const now = this.now();
    if (dayOf(now) !== this.counters.day) this.counters = { ...this.counters, day: dayOf(now), thoughts: 0, spoken: 0 };
    const state = this.phaseView();
    setAwarenessView(state);
    if (state.phase === 'locked' || state.phase === 'call' || state.phase === 'away' || state.phase === 'capped') return;
    if (this.hold && now < this.hold.until) return;
    if (this.deps.busy()) return;
    const since = now - this.counters.lastAt;
    const trigger: Trigger | null = this.back && since >= BACK_GAP_MS ? this.back : since >= HEARTBEAT_MS ? { kind: 'heartbeat' } : null;
    if (!trigger) return;
    this.back = null;
    void this.think(trigger);
  }

  private save(): void {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(this.counters));
    } catch {
      /* not kept */
    }
  }

  private fail(code: string): void {
    const now = this.now();
    // The try is spent either way, so a brain that refuses is not asked again every 10 seconds.
    this.counters.lastAt = now;
    this.save();
    if (code === 'aborted') return;
    const need = isNeed(code);
    this.hold = { phase: need ? 'needs' : 'resting', code, until: now + REST_MS };
    awarenessLog(this.deps.ipc, need ? 'info' : 'warning', need ? `Awareness: staying quiet — the brain is not set up (${code}).` : `Awareness: thought failed (${code}) — pausing ${Math.round(REST_MS / 60_000)} min.`);
  }

  private async think(trigger: Trigger): Promise<void> {
    const { ipc } = this.deps;
    const control = new AbortController();
    this.thinking = control;
    const live = () => this.on && this.thinking === control;
    try {
      const snapshot = await awarenessSnapshot(ipc);
      if (!live()) return;
      if (!snapshot || !snapshot.running) {
        setAwarenessView({ running: false, phase: 'unavailable' });
        return;
      }
      // The tick can be 10 s old: read the gates again from the snapshot.
      if (snapshot.locked || this.deps.locked() || snapshot.micInCallBy || snapshot.away) return;
      // Quiet and turned-down kinds, fresh from the main process (a failed read keeps the last answer).
      try {
        await (this.deps.refreshGates ?? (() => refreshProactive(ipc)))();
      } catch {
        /* the last answer stands */
      }
      if (!live()) return;
      setAwarenessView({ phase: 'thinking', code: '', until: 0 });
      const persona = await this.deps.persona();
      if (!live()) return;
      // The webcam is offered only while the user's Camera switch is on.
      const cameraOn = () => (this.deps.camera ?? awarenessCamera)();
      const canCamera = cameraOn();
      const system = systemPrompt(persona, { camera: canCamera });
      const now = this.now();
      const quiet = this.quiet();
      const silenced = TOPICS.filter((x) => this.silenced(`awareness:${x}`));
      const gap = SPEAK_GAP_MS * this.gapFactor();
      const canSpeak = !quiet && silenced.length < TOPICS.length && this.counters.spoken < DAILY_SPOKEN && now - this.counters.spokeAt >= gap;
      const gates = { quiet, silenced };
      const canLook = Boolean(snapshot.active && !snapshot.active.private && !snapshot.active.own);

      let result: SoulResult = await soulThink(ipc, { system, prompt: momentPrompt(snapshot, trigger, { canLook, canSpeak, looked: false, canCamera, ...gates }), signal: control.signal });
      if (!live()) return;
      if (!result.ok) return this.fail(result.code);
      const writes: MemoryWrite[] = [...result.writes];
      let decision = parseDecision(result.text);
      let looked = false;
      let sawCamera = false;

      if (decision.action === 'look_camera') {
        const firstNote = decision.note;
        const route = result.route;
        decision = { ...decision, action: 'silent' };
        // Asked again here: the switch may have gone off, or the app locked, while the brain was thinking.
        if (canCamera && cameraOn() && !this.deps.locked()) {
          setAwarenessView({ phase: 'camera' });
          const shot = await (this.deps.photo ?? cameraPhoto)({ why: 'awareness', saved: readSavedCamera(CAMERA_KEYS.awareness) });
          if (!live()) return;
          if (shot.ok && cameraOn() && !this.deps.locked()) {
            sawCamera = true;
            // The log says that a look happened and where it went; never the picture.
            awarenessLog(ipc, 'info', 'Awareness: looked through the webcam.', { camera: shot.label, route });
            result = await soulThink(ipc, { system, prompt: momentPrompt(snapshot, trigger, { canLook: false, canSpeak, looked: false, sawCamera: true, ...gates }), images: [shot.dataUrl], signal: control.signal });
            if (!live()) return;
            if (!result.ok) return this.fail(result.code);
            writes.push(...result.writes.filter((w) => !writes.some((x) => x.file === w.file)));
            decision = parseDecision(result.text);
            if (decision.action === 'look_screen' || decision.action === 'look_camera') decision = { ...decision, action: 'silent' };
            if (!decision.note) decision = { ...decision, note: firstNote };
          } else if (!shot.ok) {
            awarenessLog(ipc, 'info', `Awareness: could not look through the webcam (${shot.error}).`);
          }
        }
      }

      if (decision.action === 'look_screen') {
        const firstNote = decision.note;
        decision = { ...decision, action: 'silent' };
        if (canLook && !this.deps.locked()) {
          setAwarenessView({ phase: 'looking' });
          const shot = await awarenessScreenshot(ipc);
          if (!live()) return;
          if (shot.ok && !this.deps.locked()) {
            looked = true;
            awarenessLog(ipc, 'info', 'Awareness: looked at the screen.', { bytes: shot.bytes });
            result = await soulThink(ipc, { system, prompt: momentPrompt(snapshot, trigger, { canLook: false, canSpeak, looked: true, ...gates }), images: [shot.dataUrl], signal: control.signal });
            if (!live()) return;
            if (!result.ok) return this.fail(result.code);
            writes.push(...result.writes.filter((w) => !writes.some((x) => x.file === w.file)));
            decision = parseDecision(result.text);
            if (decision.action === 'look_screen' || decision.action === 'look_camera') decision = { ...decision, action: 'silent' };
            if (!decision.note) decision = { ...decision, note: firstNote };
          } else if (!shot.ok) {
            awarenessLog(ipc, 'info', `Awareness: could not look at the screen (${shot.error}).`);
          }
        }
      }

      this.hold = null;
      this.counters.thoughts += 1;
      this.counters.lastAt = this.now();
      let kind: ThoughtKind = writes.length ? 'kept' : 'quiet';
      let heldFor = '';
      if (decision.action === 'speak') {
        // Asked again now: quiet may have started, or the kind been turned down, while it thought.
        const kindName = `awareness:${decision.topic}`;
        heldFor = this.quiet() ? 'quiet' : this.silenced(kindName) ? 'turned down' : '';
        const delivered = canSpeak && !heldFor && (await this.speak(decision, live));
        if (!live()) return;
        kind = delivered ? 'said' : 'held';
        if (delivered) {
          this.counters.spoken += 1;
          this.counters.spokeAt = this.now();
          noteNudge(kindName, decision.say, this.now());
        }
      }
      this.save();
      addThought(persona.id, { t: this.counters.lastAt, kind, text: decision.note, ...(decision.say ? { say: decision.say, topic: decision.topic } : null), ...(decision.mood ? { mood: decision.mood } : null), ...(looked ? { looked: true } : null), ...(sawCamera ? { camera: true } : null), ...(writes.length ? { files: writes } : null) });
      const line = kind === 'said' ? 'Awareness: speaking up.' : kind === 'held' ? `Awareness: wanted to speak but held back${heldFor ? ` (${heldFor})` : ''}.` : 'Awareness: stayed quiet.';
      awarenessLog(ipc, kind === 'said' ? 'success' : 'info', line, { trigger: trigger.kind, character: persona.name, note: decision.note, looked, camera: sawCamera, route: result.route, memory: writes.map((w) => `${w.action === 'created' ? '+' : '~'}${w.file}`) });
      setAwarenessView({ route: result.route || awarenessView().route, mood: decision.mood });
    } catch (err) {
      if (live()) this.fail(err instanceof Error ? err.message.slice(0, 40) || 'failed' : 'failed');
    } finally {
      if (this.thinking === control) {
        this.thinking = null;
        if (this.on && awarenessView().running) setAwarenessView(this.phaseView());
      }
    }
  }

  private quiet(): boolean {
    try {
      return (this.deps.quiet ?? (() => isQuietNow(this.now())))();
    } catch {
      return false;
    }
  }

  private silenced(kind: string): boolean {
    try {
      return (this.deps.silenced ?? ((k: string) => isSilenced(k, this.now())))(kind);
    } catch {
      return false;
    }
  }

  private gapFactor(): number {
    try {
      const f = (this.deps.gapFactor ?? awarenessGapFactor)();
      return Number.isFinite(f) ? Math.max(0.5, Math.min(3, f)) : 1;
    } catch {
      return 1;
    }
  }

  /** Hand the line to the conversation. The engine can be busy for a moment: a few tries, then let it go. */
  private async speak(decision: Decision, live: () => boolean): Promise<boolean> {
    for (let i = 0; i < CUE_TRIES; i += 1) {
      if (!live() || this.deps.locked() || this.deps.busy()) return false;
      if (await this.deps.cue(cueText(decision, this.now()))) return true;
      if (i < CUE_TRIES - 1) await this.wait(CUE_WAIT_MS);
    }
    return false;
  }
}
