import { dateFormat } from '../../i18n';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';
import {
  closeMeeting,
  finishMeeting,
  MEETING_START_EVENT,
  meetingStatus,
  onMeetingEvent,
  remindAction,
  revealRecording,
  sendPiece,
  startMeeting,
  stopMeeting,
  type MeetingAction,
  type MeetingResult,
  type MeetingStatus,
  type RemindAnswer,
} from '../../services/meeting';
import { openMeetingCapture, pcm16Base64, RATE, type CaptureMedia, type MeetingCapture } from '../../services/meetingCapture';
import { saveNote } from '../../services/personalData';
import type { FetchLike } from '../../services/engine';
import { useFaceLock } from '../facelock/useFaceLock';
import { meetingError, mt, pieceError, summaryError, type MeetingKey } from './strings';
import '../../styles/meeting.css';

type Phase =
  | { kind: 'idle' }
  | { kind: 'offer'; app: string }
  | { kind: 'prep'; app: string; status: MeetingStatus | null; summary: boolean; keep: boolean; busy: boolean; error: string }
  | { kind: 'recording'; id: string; app: string; startedAt: number; system: boolean; last: string; note: string }
  | { kind: 'stopped'; id: string; by: string }
  | { kind: 'finishing'; id: string; summarizing: boolean }
  | { kind: 'done'; id: string; result: MeetingResult | null; title: string; error: string; notice: string; audioGone: boolean };

/** "mm:ss" / "h:mm:ss". */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

/** Where the speech goes, in words (Settings › Voice speech path). */
export function routeText(route: string): string {
  const key = `meet.route.${route}` as MeetingKey;
  return route && (['google', 'cloud', 'offline', 'auto'] as string[]).includes(route) ? mt(key) : '';
}

export function brainText(brain: string | undefined): string {
  if (!brain) return '';
  const key = `meet.brain.${brain}` as MeetingKey;
  return (['cloud', 'anthropic', 'openrouter', 'gemini', 'ollama'] as string[]).includes(brain) ? mt(key) : brain;
}

const whenFmt = () => dateFormat({ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** The note saved to Notes: summary first, then the transcript and where the speech went. */
export function buildNote(result: MeetingResult, route: string): { title: string; body: string } {
  const when = whenFmt().format(new Date(result.startedAt));
  const title = result.app ? mt('meet.noteTitle', { app: result.app, when }) : mt('meet.noteTitleNoApp', { when });
  const parts: string[] = [];
  if (result.summary) parts.push(result.summary.trim());
  else if (result.summaryCode) parts.push(mt('meet.noSummary', { why: summaryError(result.summaryCode) }));
  parts.push(`## ${mt('meet.noteTranscript')}`, result.transcript.trim(), '---');
  parts.push(mt('meet.noteLength', { minutes: Math.max(1, Math.round(result.seconds / 60)) }));
  const routeWords = routeText(route);
  if (routeWords) parts.push(mt('meet.noteSpeech', { route: routeWords }));
  if (result.audioFile) parts.push(mt('meet.noteAudio', { file: result.audioFile }));
  return { title, body: parts.join('\n\n') };
}

/** An action item's due date ("YYYY-MM-DD" or "YYYY-MM-DD HH:MM", local) in the app's words, or '' if unreadable. */
export function dueText(due: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/.exec(due);
  if (!m) return '';
  const timed = m[4] !== undefined;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), timed ? Number(m[4]) : 0, timed ? Number(m[5]) : 0);
  if (Number.isNaN(d.getTime())) return '';
  const opts: Intl.DateTimeFormatOptions = timed
    ? { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }
    : { weekday: 'short', day: 'numeric', month: 'short' };
  return dateFormat(opts).format(d);
}

type RemindState = { busy: boolean; ok: boolean; text: string };

/** What "Remind me" did, in words. */
export function remindText(answer: RemindAnswer, action: MeetingAction): string {
  if (!answer.ok) return answer.kind === 'memory_off' ? mt('meet.act.memoryOff') : mt('meet.act.failed');
  if (answer.kind === 'duplicate') return mt('meet.act.duplicate');
  if (answer.kind === 'pastDue') return mt('meet.act.addedPast', { due: dueText(action.due) || action.due });
  if (answer.kind === 'due' && answer.dueTs) {
    return mt('meet.act.added', { when: dateFormat({ weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(answer.dueTs)) });
  }
  return mt('meet.act.addedNoTime');
}

type On = (channel: string, callback: (payload: unknown) => void) => () => void;

/** What the recorder (MeetingHost) hands the cards that show it (MeetingNotes). */
interface Meeting {
  phase: Phase;
  setPhase: (phase: Phase) => void;
  locked: boolean;
  reminders: Record<number, RemindState>;
  /** "Not now" on the offer: not offered again during this call. */
  dismiss: (app: string) => void;
  openPrep: (app: string) => Promise<void>;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  finish: (id: string) => Promise<void>;
  retrySave: () => Promise<void>;
  close: (deleteAudio?: boolean) => Promise<void>;
  deleteAudio: () => Promise<void>;
  remind: (index: number, action: MeetingAction) => Promise<void>;
  reveal: (file: string) => void;
}

const MeetingContext = createContext<Meeting | null>(null);

/**
 * Meeting notes (B7). The recorder lives in MeetingHost, mounted once by the app shell, so a
 * recording goes on whichever screen is shown; MeetingNotes (in the privacy strip) only shows it:
 *  - the OFFER when a call app holds the microphone (never starts by itself),
 *  - the start panel (where the speech goes, summary / keep-recording choices, the consent line),
 *  - while recording: a red "Recording meeting" badge with a one-click Stop, and a card with the
 *    reminder that others must be told,
 *  - at the end: the notes saved to Notes.
 * Face Lock (and sign-out, which unmounts the host) stops the recording at once.
 */
export function MeetingHost({ ipc = sharedIpc(), media, fetchImpl, children }: { ipc?: IpcClient; media?: CaptureMedia | null; fetchImpl?: FetchLike; children?: ReactNode }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const capture = useRef<MeetingCapture | null>(null);
  const seq = useRef(0);
  const route = useRef('');
  const offerOn = useRef(true);
  const dismissed = useRef(new Set<string>());
  // The meeting whose notes are being written (a second Stop or Try again does nothing meanwhile).
  const finishing = useRef('');
  const [reminders, setReminders] = useState<Record<number, RemindState>>({});
  const reminding = useRef(new Set<number>());
  const lock = useFaceLock(ipc);
  const locked = lock.status?.locked === true;

  const endCapture = useCallback(() => {
    const c = capture.current;
    capture.current = null;
    c?.stop();
  }, []);

  // The setting "offer to take notes" (read once, and again whenever a call starts).
  const refreshOffer = useCallback(async () => {
    const s = await meetingStatus(ipc);
    if (s.ok) offerOn.current = s.settings.offer;
    return s;
  }, [ipc]);

  // A call app holds the microphone (Awareness tick): offer, once per call.
  useEffect(() => {
    const on = ipc.on as unknown as On;
    return on('awareness:event', (payload) => {
      const e = payload as { type?: string; micInCallBy?: string | null };
      if (e.type !== 'tick') return;
      const app = typeof e.micInCallBy === 'string' ? e.micInCallBy : '';
      if (!app) {
        dismissed.current.clear();
        if (phaseRef.current.kind === 'offer') setPhase({ kind: 'idle' });
        return;
      }
      if (phaseRef.current.kind !== 'idle' || dismissed.current.has(app)) return;
      void refreshOffer().then((s) => {
        if (s.ok && s.settings.offer && !s.session && phaseRef.current.kind === 'idle' && !dismissed.current.has(app)) setPhase({ kind: 'offer', app });
      });
    });
  }, [ipc, refreshOffer]);

  const openPrep = useCallback(
    async (app: string) => {
      setPhase({ kind: 'prep', app, status: null, summary: true, keep: false, busy: true, error: '' });
      const s = await meetingStatus(ipc);
      if (!s.ok) {
        setPhase({ kind: 'prep', app, status: null, summary: true, keep: false, busy: false, error: meetingError(s.code) });
        return;
      }
      setPhase({
        kind: 'prep',
        app,
        status: s,
        summary: s.settings.summary && Boolean(s.brain),
        keep: s.settings.keepAudio,
        busy: false,
        error: s.route ? '' : meetingError(s.code || 'failed'),
      });
    },
    [ipc],
  );

  // "Take meeting notes now" (Settings › Voice) opens the start panel.
  useEffect(() => {
    const open = () => {
      if (phaseRef.current.kind === 'idle' || phaseRef.current.kind === 'offer') void openPrep('');
    };
    window.addEventListener(MEETING_START_EVENT, open);
    return () => window.removeEventListener(MEETING_START_EVENT, open);
  }, [openPrep]);

  const onPiece = useCallback(
    (id: string) => async (samples: Float32Array) => {
      const mine = seq.current;
      seq.current += 1;
      const res = await sendPiece(ipc, { id, seq: mine, audio: pcm16Base64(samples), rate: RATE });
      const p = phaseRef.current;
      if (res.ok) {
        if (res.route) route.current = res.route;
        if (p.kind === 'recording' && p.id === id && res.text) setPhase({ ...p, last: res.text, note: '' });
        return;
      }
      if (res.code === 'locked' || res.code === 'not_recording' || res.code === 'no_meeting' || res.code === 'limit') {
        endCapture();
        return;
      }
      if (p.kind === 'recording' && p.id === id) setPhase({ ...p, note: mt('meet.pieceFailed', { why: pieceError(res.code) }) });
    },
    [ipc, endCapture],
  );

  const start = async () => {
    const p = phaseRef.current;
    if (p.kind !== 'prep' || p.busy) return;
    setPhase({ ...p, busy: true, error: '' });
    const started = await startMeeting(ipc, { app: p.app, keepAudio: p.keep, summary: p.summary });
    if (!started.ok) {
      setPhase({ ...p, busy: false, error: meetingError(started.code) });
      return;
    }
    const id = started.session.id;
    seq.current = 0;
    route.current = started.session.route;
    try {
      capture.current = await openMeetingCapture({
        onPiece: (samples) => void onPiece(id)(samples),
        onEnded: () => void stop(),
        ...(media !== undefined ? { media } : null),
      });
    } catch {
      await stopMeeting(ipc, id);
      await closeMeeting(ipc, id, true);
      setPhase({ ...p, busy: false, error: mt('meet.err.mic') });
      return;
    }
    setPhase({ kind: 'recording', id, app: p.app, startedAt: started.session.startedAt, system: capture.current.system, last: '', note: '' });
  };

  const finish = useCallback(
    async (id: string) => {
      if (finishing.current === id) return;
      finishing.current = id;
      setReminders({});
      reminding.current.clear();
      const busy: Phase = { kind: 'finishing', id, summarizing: false };
      phaseRef.current = busy;
      setPhase(busy);
      try {
        const res = await finishMeeting(ipc, id);
        if (!res.ok) {
          setPhase({ kind: 'done', id, result: null, title: '', error: meetingError(res.code), notice: '', audioGone: false });
          return;
        }
        if (!res.transcript.trim()) {
          setPhase({ kind: 'done', id, result: res, title: '', error: '', notice: mt('meet.empty'), audioGone: false });
          return;
        }
        const note = buildNote(res, route.current);
        const saved = await saveNote(ipc, note, fetchImpl);
        setPhase(
          saved.ok
            ? { kind: 'done', id, result: res, title: note.title, error: '', notice: '', audioGone: false }
            : { kind: 'done', id, result: res, title: '', error: mt('meet.saveFailed', { error: saved.error }), notice: '', audioGone: false },
        );
      } finally {
        finishing.current = '';
      }
    },
    [ipc, fetchImpl],
  );

  async function stop() {
    const p = phaseRef.current;
    if (p.kind !== 'recording') return;
    // At once, before anything is awaited: a second click (badge and card, or the microphone ending) is a no-op.
    const busy: Phase = { kind: 'finishing', id: p.id, summarizing: false };
    phaseRef.current = busy;
    setPhase(busy);
    endCapture();
    await stopMeeting(ipc, p.id);
    // Give the last piece (flushed by the capture) a moment to arrive before the notes are written.
    await finish(p.id);
  }

  const retrySave = async () => {
    const p = phaseRef.current;
    if (p.kind !== 'done' || !p.result) return;
    const note = buildNote(p.result, route.current);
    const saved = await saveNote(ipc, note, fetchImpl);
    setPhase(saved.ok ? { ...p, title: note.title, error: '' } : { ...p, error: mt('meet.saveFailed', { error: saved.error }) });
  };

  const close = async (deleteAudio = false) => {
    const p = phaseRef.current;
    if (p.kind === 'done' || p.kind === 'stopped') await closeMeeting(ipc, p.id, deleteAudio);
    setPhase({ kind: 'idle' });
  };

  const deleteAudio = async () => {
    const p = phaseRef.current;
    if (p.kind !== 'done') return;
    const res = await closeMeeting(ipc, p.id, true);
    if (res.ok) setPhase({ ...p, audioGone: true, notice: mt('meet.audioDeleted') });
  };

  // "Remind me" on one action item: only from this click, once per item, through the app's follow-ups.
  const remind = async (index: number, action: MeetingAction) => {
    if (reminding.current.has(index)) return;
    reminding.current.add(index);
    setReminders((r) => ({ ...r, [index]: { busy: true, ok: false, text: '' } }));
    const answer = await remindAction(ipc, action);
    if (!answer.ok) reminding.current.delete(index); // may be tried again
    setReminders((r) => ({ ...r, [index]: { busy: false, ok: answer.ok, text: remindText(answer, action) } }));
  };

  // Main stopped it (Face Lock / signed out / too long): the capture stops too.
  useEffect(
    () =>
      onMeetingEvent(ipc, (e) => {
        const p = phaseRef.current;
        if (e.type === 'stopped' && e.by !== 'user' && p.kind === 'recording' && e.session?.id === p.id) {
          endCapture();
          setPhase({ kind: 'stopped', id: p.id, by: e.by || '' });
        }
        if (e.type === 'summarizing' && p.kind === 'finishing') setPhase({ ...p, summarizing: true });
      }),
    [ipc, endCapture],
  );

  // Face Lock: stop at once (main stops its side too).
  useEffect(() => {
    if (!locked) return;
    const p = phaseRef.current;
    if (p.kind === 'recording') {
      endCapture();
      void stopMeeting(ipc, p.id);
      setPhase({ kind: 'stopped', id: p.id, by: 'locked' });
    } else if (p.kind === 'offer' || p.kind === 'prep') {
      setPhase({ kind: 'idle' });
    }
  }, [locked, ipc, endCapture]);

  // Unmounted (signed out, window closing): nothing keeps recording.
  useEffect(
    () => () => {
      const p = phaseRef.current;
      if (capture.current) {
        capture.current.stop();
        capture.current = null;
      }
      if (p.kind === 'recording') void stopMeeting(ipc, p.id);
    },
    [ipc],
  );

  const dismiss = (app: string) => {
    dismissed.current.add(app);
    setPhase({ kind: 'idle' });
  };
  const reveal = (file: string) => void revealRecording(ipc, file);

  return <MeetingContext.Provider value={{ phase, setPhase, locked, reminders, dismiss, openPrep, start, stop, finish, retrySave, close, deleteAudio, remind, reveal }}>{children}</MeetingContext.Provider>;
}

/** The meeting badge and card. Nothing is drawn (and nothing records) without a MeetingHost above it. */
export function MeetingNotes() {
  const meeting = useContext(MeetingContext);
  return meeting ? <MeetingCards meeting={meeting} /> : null;
}

function MeetingCards({ meeting }: { meeting: Meeting }) {
  const { phase, setPhase, locked, reminders, dismiss, openPrep, start, stop, finish, retrySave, close, deleteAudio, remind, reveal } = meeting;
  const [now, setNow] = useState(() => Date.now());
  // The card changes under the keyboard (Take notes, Start, Stop): the focus goes to the new card
  // instead of falling out of the app, if it was on the card or the badge.
  const cardRef = useRef<HTMLDivElement>(null);
  const hadFocus = useRef(false);
  const follow = {
    onFocus: () => {
      hadFocus.current = true;
    },
    onBlur: (e: React.FocusEvent) => {
      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) hadFocus.current = false;
    },
  };
  useEffect(() => {
    const active = document.activeElement;
    if (!hadFocus.current || (active && active !== document.body)) return;
    if (cardRef.current) cardRef.current.focus();
    else hadFocus.current = false;
  }, [phase.kind]);
  /** Escape on a card that only asks or tells (never one that would throw notes away). */
  const escapeTo = (leave: () => void) => (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    leave();
  };

  // The badge's clock.
  useEffect(() => {
    if (phase.kind !== 'recording') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [phase.kind]);

  if (locked) return null;

  const badge =
    phase.kind === 'recording' ? (
      <span className="nx-meet-badge" role="status" title={mt('meet.badgeHint')} {...follow}>
        {/* The clock ticks every second: not read out each time. */}
        <span className="nx-flag nx-meet-flag" data-on="true" data-tone="live" aria-live="off">
          <span className="nx-flag-dot" aria-hidden="true" />
          {mt('meet.badge', { time: clock(now - phase.startedAt) })}
        </span>
        <button type="button" className="nx-flag-btn" onClick={() => void stop()}>
          {mt('meet.stop')}
        </button>
      </span>
    ) : null;

  let card: ReactElement | null = null;
  if (phase.kind === 'offer') {
    card = (
      <div
        className="nx-meet-card"
        role="dialog"
        aria-label={mt('meet.prepTitle')}
        ref={cardRef}
        tabIndex={-1}
        {...follow}
        onKeyDown={escapeTo(() => dismiss(phase.app))}
      >
        <p className="nx-meet-text">{phase.app ? mt('meet.offer', { app: phase.app }) : mt('meet.offerNoApp')}</p>
        <div className="nx-meet-row">
          <button type="button" className="nx-btn nx-btn-primary nx-btn-small" onClick={() => void openPrep(phase.app)}>
            {mt('meet.offerTake')}
          </button>
          <button type="button" className="nx-btn nx-btn-small" onClick={() => dismiss(phase.app)}>
            {mt('meet.offerLater')}
          </button>
        </div>
      </div>
    );
  } else if (phase.kind === 'prep') {
    const s = phase.status;
    const routeWords = s ? routeText(s.route) : '';
    const brain = s ? brainText(s.brain) : '';
    card = (
      <div className="nx-meet-card" role="dialog" aria-label={mt('meet.prepTitle')} ref={cardRef} tabIndex={-1} {...follow} onKeyDown={escapeTo(() => setPhase({ kind: 'idle' }))}>
        <h3 className="nx-meet-title">{mt('meet.prepTitle')}</h3>
        <p className="nx-meet-text">{mt('meet.prepWhat')}</p>
        {routeWords && <p className="nx-meet-text">{mt('meet.prepRoute', { route: routeWords })}</p>}
        {s && <p className="nx-meet-text">{brain ? mt('meet.prepBrain', { brain }) : mt('meet.prepNoBrain')}</p>}
        <label className="nx-meet-check">
          <input
            type="checkbox"
            checked={phase.summary}
            disabled={!brain || phase.busy}
            onChange={(e) => setPhase({ ...phase, summary: e.target.checked })}
          />
          {mt('meet.prepSummary')}
        </label>
        <label className="nx-meet-check">
          <input type="checkbox" checked={phase.keep} disabled={phase.busy} onChange={(e) => setPhase({ ...phase, keep: e.target.checked })} />
          {mt('meet.prepKeep')}
        </label>
        {!phase.keep && <p className="nx-meet-dim">{mt('meet.prepKeepOff')}</p>}
        <p className="nx-meet-consent">{mt('meet.consent')}</p>
        {phase.error && <p className="nx-meet-err" role="alert">{phase.error}</p>}
        <div className="nx-meet-row">
          <button type="button" className="nx-btn nx-btn-danger nx-btn-small" disabled={phase.busy || !s || !s.route} onClick={() => void start()}>
            {phase.busy && s ? mt('meet.starting') : mt('meet.start')}
          </button>
          <button type="button" className="nx-btn nx-btn-small" onClick={() => setPhase({ kind: 'idle' })}>
            {mt('meet.cancel')}
          </button>
        </div>
      </div>
    );
  } else if (phase.kind === 'recording') {
    card = (
      <div className="nx-meet-card nx-meet-live" role="region" aria-label={mt('meet.prepTitle')} ref={cardRef} tabIndex={-1} {...follow}>
        <p className="nx-meet-rec" aria-live="off">
          <span className="nx-flag-dot" aria-hidden="true" /> {mt('meet.badge', { time: clock(now - phase.startedAt) })}
        </p>
        <p className="nx-meet-consent">{mt('meet.remind')}</p>
        {!phase.system && <p className="nx-meet-warn">{mt('meet.micOnly')}</p>}
        <p className="nx-meet-dim">{phase.last ? mt('meet.lastLine') : mt('meet.waiting')}</p>
        {phase.last && <p className="nx-meet-peek">{phase.last}</p>}
        {phase.note && <p className="nx-meet-warn">{phase.note}</p>}
        <div className="nx-meet-row">
          <button type="button" className="nx-btn nx-btn-danger nx-btn-small" onClick={() => void stop()}>
            {mt('meet.stop')}
          </button>
        </div>
      </div>
    );
  } else if (phase.kind === 'stopped') {
    card = (
      <div className="nx-meet-card" role="dialog" aria-label={mt('meet.prepTitle')} ref={cardRef} tabIndex={-1} {...follow}>
        <p className="nx-meet-text">{phase.by === 'locked' ? mt('meet.stoppedLocked') : mt('meet.stoppedOther')}</p>
        <div className="nx-meet-row">
          <button type="button" className="nx-btn nx-btn-primary nx-btn-small" onClick={() => void finish(phase.id)}>
            {mt('meet.retry')}
          </button>
          <button type="button" className="nx-btn nx-btn-small" onClick={() => void close()}>
            {mt('meet.discard')}
          </button>
        </div>
      </div>
    );
  } else if (phase.kind === 'finishing') {
    card = (
      <div className="nx-meet-card" role="status" ref={cardRef} tabIndex={-1} {...follow}>
        <p className="nx-meet-text">{phase.summarizing ? mt('meet.summarizing') : mt('meet.finishing')}</p>
      </div>
    );
  } else if (phase.kind === 'done') {
    const audio = phase.result?.audioFile && !phase.audioGone ? phase.result.audioFile : null;
    const actions = Array.isArray(phase.result?.actions) ? phase.result.actions : [];
    card = (
      <div className="nx-meet-card" role="dialog" aria-label={mt('meet.prepTitle')} ref={cardRef} tabIndex={-1} {...follow} onKeyDown={phase.error && !phase.title ? undefined : escapeTo(() => void close())}>
        {phase.title && <p className="nx-meet-text">{mt('meet.saved', { title: phase.title })}</p>}
        {phase.notice && <p className="nx-meet-text">{phase.notice}</p>}
        {phase.error && <p className="nx-meet-err" role="alert">{phase.error}</p>}
        {actions.length > 0 && (
          <section className="nx-meet-actions" aria-label={mt('meet.act.title')}>
            <h3 className="nx-meet-title">{mt('meet.act.title')}</h3>
            <ul className="nx-meet-list">
              {actions.map((action, i) => {
                const r = reminders[i];
                const due = dueText(action.due);
                const meta = [action.owner ? mt('meet.act.owner', { owner: action.owner }) : '', due ? mt('meet.act.due', { due }) : ''].filter(Boolean).join(' · ');
                return (
                  <li key={i} className="nx-meet-item">
                    <span className="nx-meet-task">{action.task}</span>
                    <button
                      type="button"
                      className="nx-btn nx-btn-small"
                      aria-label={mt('meet.act.remindLabel', { task: action.task })}
                      disabled={r?.busy || r?.ok}
                      onClick={() => void remind(i, action)}
                    >
                      {r?.busy ? mt('meet.act.adding') : mt('meet.act.remind')}
                    </button>
                    {meta && <span className="nx-meet-dim">{meta}</span>}
                    {r?.text && (
                      <span className={r.ok ? 'nx-meet-dim' : 'nx-meet-err'} role="status">
                        {r.text}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="nx-meet-dim">{mt('meet.act.hint')}</p>
          </section>
        )}
        <div className="nx-meet-row">
          {phase.title && (
            <button
              type="button"
              className="nx-btn nx-btn-primary nx-btn-small"
              onClick={() => {
                window.dispatchEvent(new CustomEvent('jarvis-next:open-page', { detail: 'notes' }));
                void close();
              }}
            >
              {mt('meet.openNotes')}
            </button>
          )}
          {phase.error && phase.result && (
            <button type="button" className="nx-btn nx-btn-primary nx-btn-small" onClick={() => void retrySave()}>
              {mt('meet.retry')}
            </button>
          )}
          {audio && (
            <>
              <button type="button" className="nx-btn nx-btn-small" onClick={() => reveal(audio)}>
                {mt('meet.showAudio')}
              </button>
              <button type="button" className="nx-btn nx-btn-small" onClick={() => void deleteAudio()}>
                {mt('meet.deleteAudio')}
              </button>
            </>
          )}
          <button type="button" className="nx-btn nx-btn-small" onClick={() => void close()}>
            {phase.error && !phase.title ? mt('meet.discard') : mt('meet.close')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      {badge}
      {card}
    </>
  );
}
