'use strict';
/**
 * Who Jarvis is dealing with right now (docs/MULTI_USER_IDENTITY_PLAN.md 3.1, 3.2).
 *
 * Evidence comes in, a state comes out. Nothing here reads a camera or a microphone, and nothing
 * here knows a name: it holds profile ids and the verdicts of match.js.
 *
 *   face     says who is PRESENT   (`observeFace`, from the page's camera reading)
 *   voice    says who is SPEAKING  (`observeVoice`, from the engine, one per stretch of speech)
 *   proof    says who is PROVEN    (`prove`, after a PIN or the system's own prompt)
 *   session  a proof that ran out by time: the person stays recognised, never proven, for a while
 *
 * Rules:
 *   - A face never names the speaker. For something TYPED, the person at the screen is: a live
 *     proof, then the one face there, then the session. For something SPOKEN, while speaker prints
 *     are in use only the stretches of speech count (`judgeTurn`); while they are not, the active
 *     person does: a live proof, then the session (plan 3.2).
 *   - A face and a voice that point at different people give `ambiguous`, not a pick.
 *   - Evidence goes stale: an old face or voice is no evidence.
 *   - A voice never ends a proof: a proof counts for a spoken request only when the request is the
 *     proven person's (`judgeTurn`). A look that shows faces ends the proof and the session when
 *     the proven person is not among the recognised faces (when that person has face samples;
 *     else only one single recognised other person ends it). A look that shows nobody ends nothing.
 *   - A proof ends on a timer (then the session starts) and on `reset` (lock, sleep, sign-out),
 *     `unprove` and `forget`; all of these but the timer end the session too.
 *
 * Every time here is read from one clock that never goes back (`now`, wrapped below): a wall clock
 * moved back would make old evidence young again and lengthen a proof.
 *
 * For each person's own memory (memory-scope.js) it also says: when the state will change by
 * itself (`deadlines`), what it will be then (`snapshot(channel, at)`), who is in the picture
 * (`faces`), who was heard in the last minutes (`heard`), and it calls back after every piece of
 * evidence (`subscribe`).
 */

/**
 * First values, not measured ones. `faceFreshMs` is set by the service from the camera watch's
 * period (service.js `_applyWatch`).
 */
const DEFAULT_TIMES = Object.freeze({
  faceFreshMs: 45_000,
  voiceFreshMs: 30_000,
  proofMs: 5 * 60_000,
  // D4: after a proof runs out by time the person stays recognised (never proven) this long at most.
  sessionMs: 4 * 60 * 60_000,
});

/** How long, and how many, stretches of speech `heard` remembers. In memory only. */
const HEARD_KEEP_MS = 10 * 60_000;
const HEARD_MAX = 200;
/** Each stretch's verdict by its number, for judging the request behind it. First values. */
const STRETCH_KEEP_MS = 5 * 60_000;
const STRETCH_MAX = 256;
/** A request made of more stretches than this is nobody's: no real turn is that long. First value. */
const TURN_MAX_STRETCHES = 64;
/** A `reset` for these reasons also forgets who was heard: the account or the feature itself changed. */
const HEARD_DROPPED_ON = new Set(['account', 'disabled', 'biometrics_off']);
const VERDICTS = ['recognized', 'ambiguous', 'candidate'];

/** A clock that never goes back: the largest value it has given so far. */
function forwardOnly(clock) {
  let last = -Infinity;
  return () => {
    const value = Number(clock());
    if (Number.isFinite(value) && value > last) last = value;
    return last === -Infinity ? 0 : last;
  };
}

const isSeq = (value) => Number.isInteger(value) && value >= 0;

/**
 * @param {object} [o]
 * @param {() => number} [o.now]               the clock; kept forward-only here
 * @param {object} [o.times]                   DEFAULT_TIMES overrides
 * @param {(voiceView: object, typedView: object) => void} [o.onChange]  the state as the page sees it changed
 * @param {(profileId: string) => boolean} [o.hasFace]  this person has usable face samples (the D3 face rule)
 * @param {boolean} [o.printsInUse]            speaker prints are in use (D1) or not (D2, plan 3.2)
 */
function createFusion({ now = Date.now, times = {}, onChange = null, hasFace = () => false, printsInUse = true } = {}) {
  const clock = forwardOnly(now);
  const t = { ...DEFAULT_TIMES, ...times };
  let face = null;    // { at, faces: [{ verdict, profileId }] }
  let voice = null;   // { at, seq, verdict, profileId, printed, mixed }
  let proof = null;   // { profileId, method, until }
  let session = null; // { profileId, until }
  let prints = printsInUse !== false;
  let last = '';
  let lastProofEnd = '';
  const heardLog = [];          // { at, verdict, profileId }, oldest first
  const stretches = new Map();  // seq -> { at, verdict, profileId, printed, mixed, run }, oldest first
  let maxSeq = -1;
  let run = 0;
  const listeners = new Set();

  /** Tells the subscribers that evidence or the proof changed. */
  function tell(kind, detail = '') {
    for (const fn of listeners) { try { fn(kind, detail); } catch { /* a listener must not break the state */ } }
  }

  /** A proof that ran out by time becomes the session; a session that ran out goes. */
  function settle(at) {
    if (proof && proof.until <= at) {
      session = { profileId: proof.profileId, until: proof.until + t.sessionMs };
      proof = null;
      lastProofEnd = 'time';
    }
    if (session && session.until <= at) session = null;
  }

  function currentProof() {
    settle(clock());
    return proof;
  }

  /** Ends the proof and the session. True when there was either. */
  function endProof(reason) {
    settle(clock());
    const had = Boolean(proof || session);
    if (proof) lastProofEnd = reason;
    proof = null;
    session = null;
    return had;
  }

  /** The proof and the session as they stand at `when`; a look ahead changes nothing. */
  function activeAt(when, ahead) {
    if (!ahead) { settle(when); return { proven: proof, sess: session }; }
    let proven = proof;
    let sess = session;
    if (proven && proven.until <= when) { sess = { profileId: proven.profileId, until: proven.until + t.sessionMs }; proven = null; }
    if (sess && sess.until <= when) sess = null;
    return { proven, sess };
  }

  /** What one stretch says: a person only when printed, not mixed and recognised. */
  function stretchSays(s) {
    if (!s) return { verdict: 'unknown', profileId: null };
    if (s.mixed) return { verdict: 'ambiguous', profileId: null };
    if (!s.printed) return { verdict: 'unknown', profileId: null };
    return { verdict: s.verdict, profileId: s.verdict === 'recognized' || s.verdict === 'candidate' ? s.profileId : null };
  }

  /**
   * @param {'voice'|'typed'} channel how the request arrived
   * @param {number|null} [at] a time from now on: the state as it will be then if nothing new is
   *   seen or heard. Left out: now. A past time cannot be asked, only the newest evidence is kept.
   */
  function snapshot(channel = 'voice', at = null) {
    const nowT = clock();
    const when = at == null ? nowT : Math.max(Number(at) || 0, nowT);
    const { proven, sess } = activeAt(when, at != null);
    const liveFace = face && when - face.at <= t.faceFreshMs ? face : null;
    const liveVoice = voice && when - voice.at <= t.voiceFreshMs ? voice : null;

    const faces = liveFace ? liveFace.faces : [];
    const present = [...new Set(faces.filter((f) => f.verdict === 'recognized').map((f) => f.profileId))];
    const unknownFaces = faces.filter((f) => f.verdict !== 'recognized').length;
    const soleFace = faces.length === 1 && faces[0].verdict === 'recognized' ? faces[0].profileId : null;

    let state = 'unknown';
    let profileId = null;
    let conflict = false;
    let basis = 'none';

    if (channel === 'typed') {
      // The person at the keyboard: a proof first, then the one face at the screen, then the session.
      if (proven) { state = 'recognized'; profileId = proven.profileId; basis = 'proof'; }
      else if (soleFace) { state = 'recognized'; profileId = soleFace; basis = 'face'; }
      else if (sess) { state = 'recognized'; profileId = sess.profileId; basis = 'session'; }
      else if (faces.length === 1 && faces[0].verdict === 'candidate') { state = 'candidate'; profileId = faces[0].profileId; basis = 'face'; }
      else if (faces.length > 1 || (faces.length === 1 && faces[0].verdict === 'ambiguous')) { state = 'ambiguous'; basis = 'face'; }
    } else if (prints) {
      // Speaker prints in use: the last stretch of speech says who is speaking, and nothing else does.
      if (liveVoice) {
        basis = 'voice';
        const said = stretchSays(liveVoice);
        if (said.verdict === 'recognized') {
          // One face at the screen, and it is somebody else: do not pick.
          if (soleFace && soleFace !== said.profileId) { state = 'ambiguous'; conflict = true; }
          else { state = 'recognized'; profileId = said.profileId; }
        } else if (said.verdict === 'candidate') { state = 'candidate'; profileId = said.profileId; }
        else if (said.verdict === 'ambiguous') { state = 'ambiguous'; }
      }
    } else if (proven) {
      // No speaker prints (plan 3.2): speech is the active person's, a proof first, then the session.
      state = 'recognized'; profileId = proven.profileId; basis = 'proof';
    } else if (sess) {
      state = 'recognized'; profileId = sess.profileId; basis = 'session';
    }

    let authenticated = false;
    if (state === 'recognized' && basis !== 'session' && proven && proven.profileId === profileId) { state = 'authenticated'; authenticated = true; }

    return {
      state,
      profileId,
      authenticated,
      proofUntil: authenticated ? proven.until : 0,
      proofMethod: authenticated ? proven.method : '',
      sessionUntil: basis === 'session' && sess ? sess.until : 0,
      conflict,
      basis,
      channel,
      speaker: liveVoice ? (() => { const said = stretchSays(liveVoice); return { verdict: said.verdict, profileId: said.verdict === 'recognized' ? said.profileId : null }; })() : null,
      present,
      faceCount: faces.length,
      unknownFaces,
      camera: Boolean(liveFace),
      microphone: Boolean(liveVoice),
    };
  }

  /** Calls `onChange` when the state, as either side sees it, is not what it was last time. */
  function changed() {
    if (!onChange) return;
    const view = snapshot('voice');
    const typed = snapshot('typed');
    const key = JSON.stringify([
      view.state, view.profileId, view.authenticated, view.conflict, view.basis, view.present, view.faceCount, view.unknownFaces, view.speaker,
      typed.state, typed.profileId, typed.authenticated, typed.basis,
    ]);
    if (key === last) return;
    last = key;
    try { onChange(view, typed); } catch { /* a listener must not break the state */ }
  }

  /** Whether a look that shows faces ends the proof or the session of `profileId` (D3). */
  function lookEnds(profileId, list) {
    if (!list.length) return false;
    if (list.some((f) => f.verdict === 'recognized' && f.profileId === profileId)) return false;
    let canBeSeen = false;
    try { canBeSeen = hasFace(profileId) === true; } catch { canBeSeen = false; }
    if (canBeSeen) return true;
    return list.length === 1 && list[0].verdict === 'recognized' && list[0].profileId !== profileId;
  }

  /** `faces`: one match.js verdict per face in the picture; an empty list means nobody is seen. */
  function observeFace(faces) {
    const list = (Array.isArray(faces) ? faces : []).slice(0, 8).map((f) => ({
      verdict: VERDICTS.includes(f && f.verdict) ? f.verdict : 'unknown',
      profileId: f && typeof f.profileId === 'string' ? f.profileId : null,
    }));
    face = { at: clock(), faces: list };
    settle(face.at);
    if (proof && lookEnds(proof.profileId, list)) endProof('other_face');
    if (session && lookEnds(session.profileId, list)) session = null;
    changed();
    tell('face');
    return snapshot('voice');
  }

  /** The camera was switched off: what it saw is no evidence any more. */
  function clearFaces() {
    if (!face) return;
    face = null;
    changed();
    tell('face');
  }

  /**
   * One finished stretch of speech:
   *   { seq?, verdict, profileId, printed?, mixed?, overJarvis? }
   * `printed` false: no print (too short, too quiet): it names nobody. `mixed`: the end does not
   * sound like the rest. `overJarvis`: heard while Jarvis talked; it names somebody only when it is
   * clearly an enrolled person. Each of these replaces the earlier speaker: none keeps them.
   */
  function observeVoice(result) {
    const printed = !(result && result.printed === false);
    const mixed = Boolean(result && result.mixed === true);
    let verdict = VERDICTS.includes(result && result.verdict) ? result.verdict : 'unknown';
    if (!printed) verdict = 'unknown';
    if (result && result.overJarvis === true && verdict !== 'recognized') verdict = 'unknown';
    const profileId = (verdict === 'recognized' || verdict === 'candidate') && result && typeof result.profileId === 'string' ? result.profileId : null;
    const at = clock();
    const seq = result && isSeq(result.seq) ? result.seq : null;
    voice = { at, seq, verdict, profileId, printed, mixed };
    if (seq != null) {
      pruneStretches(at);
      // Within one engine run each number is reported once, but not always in order: speaker.py
      // reports a stretch at once, unprinted, when its print queue is full, ahead of earlier ones
      // still waiting. So a lower number is not a restart. A number already held arriving again
      // is: the engine started over, and the earlier run's evidence is never used (D1). The
      // explicit signal is `newRun` (service.voiceEngineStarted, called when the engine is spawned).
      if (stretches.has(seq)) newRun();
      maxSeq = Math.max(maxSeq, seq);
      stretches.set(seq, { at, verdict, profileId, printed, mixed, run });
      pruneStretches(at);
    }
    // Who was heard, for "was somebody else here in the last minutes". A verdict and an id, never a
    // print. A stretch with no print, or an unclear one over Jarvis's voice (maybe Jarvis itself),
    // says nothing about who else is here.
    if (printed && !(result && result.overJarvis === true && verdict === 'unknown')) {
      const said = stretchSays(voice);
      heardLog.push({ at, verdict: said.verdict, profileId: said.verdict === 'recognized' || said.verdict === 'candidate' ? said.profileId : null });
      while (heardLog.length > HEARD_MAX || (heardLog.length && at - heardLog[0].at > HEARD_KEEP_MS)) heardLog.shift();
    }
    changed();
    tell('voice');
    return snapshot('voice');
  }

  /**
   * Drops the stretches older than STRETCH_KEEP_MS, and the oldest beyond STRETCH_MAX. Arrival
   * order is age order (each is stamped when it arrives), so the oldest come first in the Map.
   * Run before every use, not only when speech comes in: a stretch from long ago is never evidence.
   */
  function pruneStretches(at) {
    for (const [key, s] of stretches) {
      if (stretches.size > STRETCH_MAX || at - s.at > STRETCH_KEEP_MS) stretches.delete(key);
      else break;
    }
  }

  /** The engine started again (or is about to): stretch numbers start over. */
  function newRun() {
    stretches.clear();
    maxSeq = -1;
    run += 1;
  }

  /**
   * D1: whose is the request made of the stretches [first, last]? A person's only when EVERY one of
   * them was printed, not mixed and recognised as that one person. `missing` lists the numbers not
   * heard yet; while any is missing the answer is nobody's.
   * @returns {{ profileId: string|null, reason: string, missing: number[], run: number }}
   */
  function judgeTurn(first, last) {
    const nobody = (reason, missing = []) => ({ profileId: null, reason, missing, run });
    if (!isSeq(first) || !isSeq(last) || last < first) return nobody('no_stretches');
    if (last - first + 1 > TURN_MAX_STRETCHES) return nobody('too_long');
    // One older than STRETCH_KEEP_MS is gone: missing, as one never heard (never the earlier run's).
    pruneStretches(clock());
    const missing = [];
    let who = null;
    let unclear = false;
    for (let seq = first; seq <= last; seq += 1) {
      const s = stretches.get(seq);
      if (!s || s.run !== run) { missing.push(seq); continue; }
      if (!s.printed || s.mixed || s.verdict !== 'recognized' || !s.profileId) { unclear = true; continue; }
      if (who === null) who = s.profileId;
      else if (who !== s.profileId) unclear = true;
    }
    if (missing.length) return nobody('not_heard', missing);
    if (unclear || !who) return nobody('unclear');
    return { profileId: who, reason: '', missing: [], run };
  }

  function prove(profileId, method) {
    proof = { profileId: String(profileId), method: String(method || 'pin'), until: clock() + t.proofMs };
    // A new proof stands in for any session: the session was the end of an earlier proof.
    session = null;
    changed();
    tell('proof');
    return snapshot('voice');
  }

  function unprove(reason = 'ended') {
    const had = endProof(reason);
    changed();
    if (had) tell('proof_end', reason);
    return had;
  }

  /** Lock, sleep, sign-out, biometrics switched off: all evidence, any proof and the session are dropped. */
  function reset(reason = 'reset') {
    face = null; voice = null;
    stretches.clear();
    endProof(reason);
    // After a lock or a sleep the room is the same room: who was heard just before still counts
    // for "somebody else may be here". Another account, or the feature switched off, starts clean.
    if (HEARD_DROPPED_ON.has(reason)) heardLog.length = 0;
    changed();
    tell('reset', reason);
  }

  /**
   * A profile was removed or disabled: it can no longer be the answer, and its proof and session
   * end (D4). `modality` 'face' or 'voice': only that kind of evidence of it is dropped (the
   * person took back their consent or removed their samples); a proof made with a PIN or the
   * system's prompt did not come from that evidence and stays, as does the session.
   */
  function forget(profileId, { modality = '' } = {}) {
    const faceToo = modality !== 'voice';
    const voiceToo = modality !== 'face';
    if (faceToo && face) face.faces = face.faces.map((f) => (f.profileId === profileId ? { verdict: 'unknown', profileId: null } : f));
    if (voiceToo) {
      if (voice && voice.profileId === profileId) voice = null;
      for (const s of stretches.values()) { if (s.profileId === profileId) { s.verdict = 'unknown'; s.profileId = null; } }
    }
    settle(clock());
    if (!modality && ((proof && proof.profileId === profileId) || (session && session.profileId === profileId))) {
      if (proof) lastProofEnd = 'profile_removed';
      proof = null; session = null;
    }
    // What they said stays "somebody spoke", without their id.
    if (voiceToo) for (const h of heardLog) { if (h.profileId === profileId) { h.verdict = 'unknown'; h.profileId = null; } }
    changed();
    tell('forget', profileId);
  }

  /** The times, from now on, at which the state changes with nothing new seen or heard. Oldest first. */
  function deadlines() {
    const at = clock();
    settle(at);
    pruneStretches(at);
    const out = [];
    if (face && at - face.at <= t.faceFreshMs) out.push(face.at + t.faceFreshMs + 1);
    if (voice && at - voice.at <= t.voiceFreshMs) out.push(voice.at + t.voiceFreshMs + 1);
    if (proof && proof.until > at) { out.push(proof.until); out.push(proof.until + t.sessionMs); }
    if (session && session.until > at) out.push(session.until);
    return out.sort((a, b) => a - b);
  }

  /** The faces in the picture, one verdict each, as they count at `at` (now, or a time from now on). */
  function faces(at = null) {
    const when = at == null ? clock() : Math.max(Number(at) || 0, clock());
    if (!face || when - face.at > t.faceFreshMs) return [];
    return face.faces.map((f) => ({ verdict: f.verdict, profileId: f.verdict === 'recognized' || f.verdict === 'candidate' ? f.profileId : null }));
  }

  /** The stretches of speech of the last `sinceMs`, oldest first: `{ at, verdict, profileId }`. */
  function heard(sinceMs) {
    const from = clock() - Math.max(0, Number(sinceMs) || 0);
    return heardLog.filter((h) => h.at >= from).map((h) => ({ at: h.at, verdict: h.verdict, profileId: h.profileId }));
  }

  /** `fn(kind, detail)` after every piece of evidence and every change of proof. Returns the way to stop. */
  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  /** D1 (prints in use) or D2 (not): how speech is judged. */
  function setPrintsInUse(on) {
    if (prints === (on === true)) return;
    prints = on === true;
    changed();
    tell('prints');
  }

  /**
   * Changes how long a look counts (the camera watch's period). Only `faceFreshMs`, within 1 s and
   * 10 min. Subscribers are told: the time the face goes stale moved (the service's deadline timer,
   * memory-scope's timeline).
   */
  function setTimes(next = {}) {
    const ms = Number(next.faceFreshMs);
    if (!Number.isFinite(ms) || ms < 1000 || ms > 600_000 || ms === t.faceFreshMs) return;
    t.faceFreshMs = ms;
    changed();
    tell('times');
  }

  return {
    snapshot, observeFace, observeVoice, clearFaces, prove, unprove, reset, forget, judgeTurn, newRun,
    lastProofEnd: () => lastProofEnd, times: t, deadlines, faces, heard, subscribe, setPrintsInUse, setTimes,
    /** Looks again at the state: for a timer, when time alone may have changed it. */
    check: () => changed(),
    printsInUse: () => prints,
    latestSeq: () => maxSeq,
    run: () => run,
    /** How many stretches are kept now (bounded by STRETCH_MAX). */
    stretchCount: () => stretches.size,
    now: clock,
  };
}

module.exports = { createFusion, DEFAULT_TIMES, STRETCH_MAX, STRETCH_KEEP_MS, TURN_MAX_STRETCHES };
