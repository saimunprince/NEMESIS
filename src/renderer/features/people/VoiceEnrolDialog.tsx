import { useEffect, useId, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { IdentityVoiceReply } from '../../types/ipc';
import { language, t } from '../../i18n';
import { Dialog } from '../../components/Dialog';
import { pcm16Base64 } from '../../services/meetingCapture';
import { useMicUses } from '../../services/micUse';
import { MAX_SECS, MIN_SECS, SAMPLE_RATE, micProblemOf, recordVoiceSample, type MicProblem, type VoiceRecorder, type VoiceTake } from '../../services/voiceSample';
import { reasonText, replyText } from './logic';
import { pt } from './strings';
import { voicePlan, type VoiceStep } from './voicePhrases';
import '../../styles/face.css';
import '../../styles/people.css';

/**
 * The numbers of electron/services/identity/service.js (VOICE_SAMPLES_MIN, VOICE_SAMPLES_MAX).
 * An answer's own `needed` wins over the first; the count shown is always the one it gave.
 */
export const VOICE_MIN = 4;
export const VOICE_MAX = 10;

type Step = 'ready' | 'record' | 'ended' | 'done';
type Phase = 'idle' | 'starting' | 'recording' | 'sending' | 'finishing';
type Reply = Partial<IdentityVoiceReply> | null | undefined;

/** Refusals another recording cannot get past: the window says why and offers only Close. */
const ENDS = new Set(['prove_first', 'no_model', 'disabled', 'unsupported', 'consent_needed', 'not_found', 'forbidden', 'unavailable']);

/**
 * When the voice engine last said its speaker model is missing, in this run of the app: the next
 * window says so before its first recording. A recording that gets a print forgets it. How long it
 * is believed is a first value, not measured.
 */
const NO_MODEL_BELIEVED_MS = 10 * 60_000;
let noModelAt = 0;
/** Tests only. */
export function resetVoiceEnrolMemoryForTests(): void {
  noModelAt = 0;
}

function micText(problem: MicProblem): string {
  if (problem === 'blocked') return `${t('error.micDenied')} ${t('error.micDeniedDetail')}`;
  if (problem === 'no-mic') return t('error.micMissing');
  if (problem === 'busy') return t('error.micBusy');
  if (problem === 'unsupported') return pt('people.voiceNoMic');
  return t('error.mic');
}

/** A refusal in this window's words: "did not sound like one person" is about a voice here, not a scan. */
function refusalText(reply: Reply, from: 'sample' | 'finish'): string {
  if (reply?.reason === 'incoherent') return pt(from === 'sample' ? 'people.voiceOther' : 'people.voiceMixed');
  if (reply?.reason === 'more_samples' && typeof reply.samples === 'number' && typeof reply.needed === 'number' && reply.needed > reply.samples) {
    return pt('people.voiceMore', { n: reply.needed - reply.samples });
  }
  return replyText(reply);
}

interface Props {
  ipc: IpcClient;
  profileId: string;
  name: string;
  /** The language this person is spoken to in ('' = the app's): its sentences come first. */
  speaks?: string;
  /** Voice samples are already saved: finishing replaces them. */
  replaces: boolean;
  /** A conversation with Jarvis is open: its microphone may hear what is read here too. */
  live?: boolean;
  /** The main process refused for want of a proof: the page leads the user to "Prove it is you". */
  onNeedProof: () => void;
  onSaved: () => void;
  onClose: () => void;
  /** Tests only. */
  record?: typeof recordVoiceSample;
  random?: () => number;
}

/**
 * One person's voice: a few short recordings, each made only between a press of Record and a press
 * of Stop (or the longest sample), read from sentences in Bangla and English picked at random.
 *
 * Consent was recorded before this opens. Each recording goes to the main process as 16 kHz mono
 * 16-bit sound and is dropped here as soon as it is sent; what comes back is the engine's sound
 * check and how many recordings are waiting, never a print. Nothing is saved before Finish, and
 * leaving this window first tells the main process to drop what is waiting.
 */
export function VoiceEnrolDialog({ ipc, profileId, name, speaks = '', replaces, live = false, onNeedProof, onSaved, onClose, record = recordVoiceSample, random }: Props) {
  const ids = useId();
  const [step, setStep] = useState<Step>('ready');
  const [phase, setPhase] = useState<Phase>('idle');
  const [samples, setSamples] = useState(0);
  const [needed, setNeeded] = useState(VOICE_MIN);
  const [at, setAt] = useState(0);
  const [secs, setSecs] = useState(0);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [ended, setEnded] = useState({ text: '', proof: false });
  const [saved, setSaved] = useState(0);
  // Read once, when the window opens: the engine said "no speaker model" a short while ago.
  const [noModel] = useState(() => noModelAt > 0 && Date.now() - noModelAt < NO_MODEL_BELIEVED_MS);
  const plan = useRef<VoiceStep[] | null>(null);
  if (!plan.current) plan.current = voicePlan((speaks || language()) === 'bn' ? 'bn' : 'en', random);
  const recorder = useRef<VoiceRecorder | null>(null);
  /** Goes up whenever a recording is started or thrown away: an answer for an older one is ignored. */
  const run = useRef(0);
  const alive = useRef(true);
  /** Prints may be waiting in the main process: true from Start until they are saved. */
  const waiting = useRef(false);
  const count = useRef(0);
  // The microphone line follows the same record the privacy strip reads, not this window's own idea of it.
  const micOn = useMicUses().includes('voice-enrol');

  const tally = (n: number) => {
    count.current = n;
    setSamples(n);
  };

  // Leaving for any reason: the microphone closes, the recording in progress is thrown away, and
  // the main process is told to drop the prints that were waiting.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      run.current += 1;
      recorder.current?.cancel();
      recorder.current = null;
      if (waiting.current) void ipc.invoke('identity:voice-cancel', { profileId });
      waiting.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A voice conversation opened while recording here: its microphone hears the reading too and a
  // voice it does not know ends the proof. The recording in progress is thrown away at once.
  useEffect(() => {
    if (!live) return;
    run.current += 1;
    const made = recorder.current;
    recorder.current = null;
    made?.cancel();
    // A microphone still being asked for is let go when it arrives (the run number moved on).
    setPhase((p) => (p === 'starting' || p === 'recording' ? 'idle' : p));
  }, [live]);

  useEffect(() => {
    if (phase !== 'recording') return undefined;
    const timer = setInterval(() => setSecs(recorder.current?.seconds() ?? 0), 200);
    return () => clearInterval(timer);
  }, [phase]);

  const start = () => {
    // Refused here, before anything is recorded: a voice conversation is on.
    if (live) return;
    waiting.current = true;
    // Prints left waiting by a window that never got to say so (a reload) are not carried into this one.
    void ipc.invoke('identity:voice-cancel', { profileId });
    setStep('record');
  };

  /** What the main process said about a recording or about Finish. */
  const refused = (reply: Reply, from: 'sample' | 'finish') => {
    if (typeof reply?.samples === 'number') tally(reply.samples);
    if (typeof reply?.needed === 'number' && reply.needed > 0) setNeeded(reply.needed);
    const reason = String(reply?.reason || '');
    if (reason === 'no_samples') tally(0);
    if (reason === 'no_model') noModelAt = Date.now();
    const text = refusalText(reply, from);
    if (ENDS.has(reason)) {
      if (reason === 'prove_first') onNeedProof();
      setEnded({ text, proof: reason === 'prove_first' });
      setStep('ended');
      return;
    }
    setNote({ bad: true, text });
  };

  /** One finished recording: checked for length here, sent, and not kept. */
  const use = async (take: VoiceTake) => {
    recorder.current = null;
    if (!alive.current) return void take.samples.fill(0);
    if (take.seconds < MIN_SECS) {
      const nothing = take.samples.length === 0;
      take.samples.fill(0);
      setPhase('idle');
      setNote({ bad: true, text: nothing ? pt('people.voiceSilent') : pt('people.voiceShort', { n: MIN_SECS }) });
      return;
    }
    setPhase('sending');
    const reply: Reply = await ipc.invoke('identity:voice-sample', { profileId, pcm: pcm16Base64(take.samples), sampleRate: SAMPLE_RATE });
    // Sent: used or refused, the sound does not stay in this window.
    take.samples.fill(0);
    // The window went away while the engine was working: the print this recording left waiting is dropped as well.
    if (!alive.current) return void ipc.invoke('identity:voice-cancel', { profileId });
    setPhase('idle');
    if (reply?.ok !== true) return refused(reply, 'sample');
    noModelAt = 0;
    const before = count.current;
    const now = typeof reply.samples === 'number' ? reply.samples : before + 1;
    const need = typeof reply.needed === 'number' && reply.needed > 0 ? reply.needed : needed;
    tally(now);
    setNeeded(need);
    setAt((n) => n + 1);
    setNote({ bad: false, text: now <= before ? pt('people.voiceExpired') : now >= VOICE_MAX ? reasonText('enough_samples') : now >= need ? pt('people.voiceAddedEnough') : pt('people.voiceAdded') });
  };

  /** Record was pressed: only now is the microphone opened. */
  const begin = async () => {
    if (phase !== 'idle' || count.current >= VOICE_MAX || live) return;
    const mine = ++run.current;
    setNote(null);
    setSecs(0);
    setPhase('starting');
    let made: VoiceRecorder;
    try {
      made = await record({
        onAuto: (take) => {
          if (mine === run.current) void use(take);
          else take.samples.fill(0);
        },
      });
    } catch (err) {
      if (mine !== run.current || !alive.current) return;
      setPhase('idle');
      setNote({ bad: true, text: micText(micProblemOf(err)) });
      return;
    }
    // Closed while the system was still asking about the microphone: it is let go at once.
    if (mine !== run.current || !alive.current) return made.cancel();
    recorder.current = made;
    setPhase('recording');
  };

  const stop = () => {
    const made = recorder.current;
    if (!made) return;
    recorder.current = null;
    void use(made.stop());
  };

  const finish = async () => {
    if (phase !== 'idle') return;
    setNote(null);
    setPhase('finishing');
    const reply: Reply = await ipc.invoke('identity:voice-finish', { profileId });
    if (!alive.current) return;
    setPhase('idle');
    if (reply?.ok !== true) return refused(reply, 'finish');
    waiting.current = false;
    setSaved(reply.profile?.voiceSamples ?? count.current);
    onSaved();
    setStep('done');
  };

  /** Drop what is waiting and begin at the first recording again. */
  const restart = () => {
    if (phase !== 'idle') return;
    void ipc.invoke('identity:voice-cancel', { profileId });
    tally(0);
    setNote({ bad: false, text: pt('people.voiceRestarted') });
  };

  const current = plan.current[at % plan.current.length];
  const recording = phase === 'recording';
  const busy = phase === 'sending' || phase === 'finishing';
  const full = samples >= VOICE_MAX;
  const enough = samples >= needed;
  const working = phase === 'sending' ? pt('people.voiceChecking') : phase === 'finishing' ? pt('people.scanSaving') : '';

  return (
    <Dialog titleId={`${ids}-title`} title={pt('people.voiceTitle', { name })} kicker={pt('people.title')} className="nx-face-dlg" locked={busy} onClose={onClose}>
      {step === 'ready' && (
        <div className="nx-face-body">
          <p className="nx-set-intro">{pt('people.voiceLead', { name })}</p>
          <ul className="nx-face-facts">
            <li>{pt('people.voiceFactMic', { max: MAX_SECS })}</li>
            <li>{pt('people.voiceFactWhat', { min: VOICE_MIN, max: VOICE_MAX })}</li>
            <li>{pt('people.fact.voice')}</li>
            <li>{pt('people.voiceFactEngine')}</li>
            <li>{pt('people.fact.where')}</li>
            <li>{pt('people.fact.notProof')}</li>
            <li>{pt('people.voiceFactWait')}</li>
            {replaces && <li>{pt('people.voiceFactReplace')}</li>}
          </ul>
          {noModel && (
            <p className="nx-face-say" role="alert" data-tone="bad">
              {pt('people.voiceNoModelKnown')}
            </p>
          )}
          {live && (
            <p className="nx-face-say" role="alert" data-tone="bad">
              {reasonText('conversation_live')}
            </p>
          )}
          <div className="nx-set-actions">
            <button type="button" className="nx-btn nx-btn-ghost" onClick={onClose}>
              {pt('people.notNow')}
            </button>
            <button type="button" className="nx-btn nx-btn-primary" disabled={live} onClick={start}>
              {pt('people.voiceStart')}
            </button>
          </div>
        </div>
      )}
      {step === 'record' && (
        <div className="nx-face-body">
          <p className="nx-set-current" role="status">
            {enough ? pt('people.voiceCountEnough', { n: samples, max: VOICE_MAX }) : pt('people.voiceCount', { n: samples, min: needed, max: VOICE_MAX })}
          </p>
          <div className="nx-face-scan">
            {full ? null : current.kind === 'free' ? (
              <p className="nx-voice-phrase">{pt('people.voiceFree')}</p>
            ) : (
              <>
                <p className="nx-set-hint">{pt('people.voiceRead')}</p>
                <p className="nx-voice-phrase" lang={current.lang}>
                  {current.text}
                </p>
              </>
            )}
            {/* Lit for exactly as long as the microphone is held (the same record the privacy strip reads). */}
            <p className="nx-face-cam" role="status" data-on={micOn ? 'true' : undefined}>
              <span className="nx-face-cam-dot" aria-hidden="true" />
              {micOn ? (recording ? pt('people.voiceMicOn') : pt('people.voiceMicAsking')) : pt('people.voiceMicOff')}
              {recording && <span aria-hidden="true">{pt('people.voiceSecs', { secs: Math.floor(secs), max: MAX_SECS })}</span>}
            </p>
          </div>
          <p className="nx-face-say" role={note?.bad && !working ? 'alert' : 'status'} data-tone={note?.bad && !working ? 'bad' : undefined}>
            {working || note?.text || ''}
          </p>
          {live && (
            <p className="nx-face-foot" role="alert">
              {reasonText('conversation_live')}
            </p>
          )}
          <div className="nx-set-actions">
            <button type="button" className={`nx-btn${recording ? ' nx-btn-danger' : enough ? '' : ' nx-btn-primary'}`} disabled={busy || (full && !recording) || (live && !recording)} onClick={recording ? stop : () => void begin()}>
              {recording ? pt('people.voiceStop') : pt('people.voiceRecord')}
            </button>
            <button type="button" className="nx-btn" disabled={phase !== 'idle' || full} onClick={() => setAt((n) => n + 1)}>
              {pt('people.voiceSkip')}
            </button>
            <button type="button" className={`nx-btn${enough && !recording ? ' nx-btn-primary' : ''}`} disabled={phase !== 'idle' || !enough} onClick={() => void finish()}>
              {pt('people.voiceFinish')}
            </button>
          </div>
          <div className="nx-set-actions">
            {samples > 0 && (
              <button type="button" className="nx-btn nx-btn-ghost" disabled={phase !== 'idle'} onClick={restart}>
                {pt('people.voiceRestart')}
              </button>
            )}
            <button type="button" className="nx-btn nx-btn-ghost" disabled={busy} onClick={onClose}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}
      {step === 'ended' && (
        <div className="nx-face-body">
          <p className="nx-face-say" role="alert">
            {ended.text}
          </p>
          {/* The proof is gone and a conversation is open: its microphone hearing the reading is one way a proof ends. */}
          {live && ended.proof && (
            <p className="nx-face-foot" role="note">
              {pt('people.voiceLive')}
            </p>
          )}
          <div className="nx-set-actions">
            <button type="button" className="nx-btn nx-btn-primary" onClick={onClose}>
              {t('common.close')}
            </button>
          </div>
        </div>
      )}
      {step === 'done' && (
        <div className="nx-face-body">
          <p className="nx-face-say" role="status">
            {pt('people.voiceDone', { n: saved })}
          </p>
          <div className="nx-set-actions">
            <button type="button" className="nx-btn nx-btn-primary" onClick={onClose}>
              {t('common.close')}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
