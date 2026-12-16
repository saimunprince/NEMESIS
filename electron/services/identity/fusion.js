'use strict';
/**
 * Who Jarvis is dealing with right now (docs/MULTI_USER_IDENTITY_PLAN.md 3.1).
 *
 * Evidence comes in, a state comes out. Nothing here reads a camera or a microphone, and nothing
 * here knows a name: it holds profile ids and the verdicts of match.js.
 *
 *   face   says who is PRESENT   (`observeFace`, from the page's camera reading)
 *   voice  says who is SPEAKING  (`observeVoice`, from the engine, one per stretch of speech)
 *   proof  says who is PROVEN    (`prove`, after a PIN or the system's own prompt)
 *
 * Rules:
 *   - A face never names the speaker. For something TYPED, the one face at the screen is taken as
 *     the person typing; for something SPOKEN, only a voice counts.
 *   - A face and a voice that point at different people give `ambiguous`, not a pick.
 *   - Evidence goes stale: an old face or voice is no evidence.
 *   - A proof ends on a timer, when another or an unknown person speaks, when a different single
 *     face takes the screen, and on `reset` (lock, sleep, sign-out).
 *
 * For each person's own memory (memory-scope.js) it also says: when the state will change by
 * itself (`deadlines`), what it will be then (`snapshot(channel, at)`), who is in the picture
 * (`faces`), who was heard in the last minutes (`heard`), and it calls back after every piece of
 * evidence (`subscribe`).
 */

const DEFAULT_TIMES = Object.freeze({
  faceFreshMs: 45_000,
  voiceFreshMs: 30_000,
  proofMs: 5 * 60_000,
});

/** How long, and how many, stretches of speech `heard` remembers. In memory only. */
const HEARD_KEEP_MS = 10 * 60_000;
const HEARD_MAX = 200;
/** A `reset` for these reasons also forgets who was heard: the account or the feature itself changed. */
const HEARD_DROPPED_ON = new Set(['account', 'disabled', 'biometrics_off']);

function createFusion({ now = Date.now, times = {}, onChange = null } = {}) {
  const t = { ...DEFAULT_TIMES, ...times };
  let face = null;   // { at, faces: [{ verdict, profileId }] }
  let voice = null;  // { at, verdict, profileId }
  let proof = null;  // { profileId, method, until }
  let last = '';
  const heardLog = []; // { at, verdict, profileId }, oldest first
  const listeners = new Set();

  /** Tells the subscribers that evidence or the proof changed. */
  function tell(kind, detail = '') {
    for (const fn of listeners) { try { fn(kind, detail); } catch { /* a listener must not break the state */ } }
  }

  function currentProof() {
    if (proof && proof.until <= now()) proof = null;
    return proof;
  }

  function endProof(reason) {
    if (!proof) return false;
    proof = null;
    lastProofEnd = reason;
    return true;
  }
  let lastProofEnd = '';

  /**
   * @param {'voice'|'typed'} channel how the request arrived
   * @param {number|null} [at] a time from now on: the state as it will be then if nothing new is
   *   seen or heard. Left out: now. A past time cannot be asked, only the newest evidence is kept.
   */
  function snapshot(channel = 'voice', at = null) {
    const when = at == null ? now() : Math.max(Number(at) || 0, now());
    const fresh = (evidence, maxAge) => Boolean(evidence && when - evidence.at <= maxAge);
    const liveFace = fresh(face, t.faceFreshMs) ? face : null;
    const liveVoice = fresh(voice, t.voiceFreshMs) ? voice : null;
    // Looking ahead leaves the proof as it is; only a look at "now" drops one that ran out.
    const proven = at == null ? currentProof() : (proof && proof.until > when ? proof : null);

    const faces = liveFace ? liveFace.faces : [];
    const present = [...new Set(faces.filter((f) => f.verdict === 'recognized').map((f) => f.profileId))];
    const unknownFaces = faces.filter((f) => f.verdict !== 'recognized').length;
    const soleFace = faces.length === 1 && faces[0].verdict === 'recognized' ? faces[0].profileId : null;

    let state = 'unknown';
    let profileId = null;
    let conflict = false;
    let basis = 'none';

    if (channel === 'typed') {
      // The person at the keyboard: a proof first, then the one face at the screen.
      if (proven) { state = 'recognized'; profileId = proven.profileId; basis = 'proof'; }
      else if (soleFace) { state = 'recognized'; profileId = soleFace; basis = 'face'; }
      else if (faces.length === 1 && faces[0].verdict === 'candidate') { state = 'candidate'; profileId = faces[0].profileId; basis = 'face'; }
      else if (faces.length > 1 || (faces.length === 1 && faces[0].verdict === 'ambiguous')) { state = 'ambiguous'; basis = 'face'; }
    } else if (liveVoice) {
      basis = 'voice';
      if (liveVoice.verdict === 'recognized') {
        // One face at the screen, and it is somebody else: do not pick.
        if (soleFace && soleFace !== liveVoice.profileId) { state = 'ambiguous'; conflict = true; }
        else { state = 'recognized'; profileId = liveVoice.profileId; }
      } else if (liveVoice.verdict === 'candidate') { state = 'candidate'; profileId = liveVoice.profileId; }
      else if (liveVoice.verdict === 'ambiguous') { state = 'ambiguous'; }
    } else if (proven) {
      // No voice evidence (microphone-only without a speaker model, or it is off): a proof stands in.
      state = 'recognized'; profileId = proven.profileId; basis = 'proof';
    }

    let authenticated = false;
    if (state === 'recognized' && proven && proven.profileId === profileId) { state = 'authenticated'; authenticated = true; }

    return {
      state,
      profileId,
      authenticated,
      proofUntil: authenticated ? proven.until : 0,
      proofMethod: authenticated ? proven.method : '',
      conflict,
      basis,
      channel,
      speaker: liveVoice ? { verdict: liveVoice.verdict, profileId: liveVoice.verdict === 'recognized' ? liveVoice.profileId : null } : null,
      present,
      faceCount: faces.length,
      unknownFaces,
      camera: Boolean(liveFace),
      microphone: Boolean(liveVoice),
    };
  }

  function changed() {
    if (!onChange) return;
    const view = snapshot('voice');
    const key = JSON.stringify([view.state, view.profileId, view.authenticated, view.conflict, view.present, view.faceCount, view.unknownFaces, view.speaker]);
    if (key === last) return;
    last = key;
    try { onChange(view); } catch { /* a listener must not break the state */ }
  }

  /** `faces`: one match.js verdict per face in the picture; an empty list means nobody is seen. */
  function observeFace(faces) {
    const list = (Array.isArray(faces) ? faces : []).slice(0, 8).map((f) => ({
      verdict: ['recognized', 'ambiguous', 'candidate'].includes(f && f.verdict) ? f.verdict : 'unknown',
      profileId: f && typeof f.profileId === 'string' ? f.profileId : null,
    }));
    face = { at: now(), faces: list };
    const p = currentProof();
    // A different single person now sits at the screen: the earlier proof is not theirs.
    if (p && list.length === 1 && list[0].verdict === 'recognized' && list[0].profileId !== p.profileId) endProof('other_face');
    changed();
    tell('face');
    return snapshot('voice');
  }

  function observeVoice(result) {
    const verdict = ['recognized', 'ambiguous', 'candidate'].includes(result && result.verdict) ? result.verdict : 'unknown';
    voice = { at: now(), verdict, profileId: result && typeof result.profileId === 'string' ? result.profileId : null };
    const p = currentProof();
    // Someone else, or nobody known, is speaking: the proof does not carry over to them.
    if (p && !(verdict === 'recognized' && voice.profileId === p.profileId)) endProof(verdict === 'recognized' ? 'other_speaker' : 'unknown_speaker');
    // Who was heard, for "was somebody else here in the last minutes". A verdict and an id, never a print.
    heardLog.push({ at: voice.at, verdict, profileId: verdict === 'recognized' || verdict === 'candidate' ? voice.profileId : null });
    while (heardLog.length > HEARD_MAX || (heardLog.length && voice.at - heardLog[0].at > HEARD_KEEP_MS)) heardLog.shift();
    changed();
    tell('voice');
    return snapshot('voice');
  }

  function prove(profileId, method) {
    proof = { profileId: String(profileId), method: String(method || 'pin'), until: now() + t.proofMs };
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

  /** Lock, sleep, sign-out, biometrics switched off: all evidence and any proof are dropped. */
  function reset(reason = 'reset') {
    face = null; voice = null;
    endProof(reason);
    // After a lock or a sleep the room is the same room: who was heard just before still counts
    // for "somebody else may be here". Another account, or the feature switched off, starts clean.
    if (HEARD_DROPPED_ON.has(reason)) heardLog.length = 0;
    changed();
    tell('reset', reason);
  }

  /** A profile was removed or disabled: it can no longer be the answer. */
  function forget(profileId) {
    if (face) face.faces = face.faces.map((f) => (f.profileId === profileId ? { verdict: 'unknown', profileId: null } : f));
    if (voice && voice.profileId === profileId) voice = null;
    if (proof && proof.profileId === profileId) endProof('profile_removed');
    // What they said stays "somebody spoke", without their id.
    for (const h of heardLog) { if (h.profileId === profileId) { h.verdict = 'unknown'; h.profileId = null; } }
    changed();
    tell('forget', profileId);
  }

  /** The times, from now on, at which the state changes with nothing new seen or heard. Oldest first. */
  function deadlines() {
    const at = now();
    const out = [];
    if (face && at - face.at <= t.faceFreshMs) out.push(face.at + t.faceFreshMs + 1);
    if (voice && at - voice.at <= t.voiceFreshMs) out.push(voice.at + t.voiceFreshMs + 1);
    if (proof && proof.until > at) out.push(proof.until);
    return out.sort((a, b) => a - b);
  }

  /** The faces in the picture, one verdict each, as they count at `at` (now, or a time from now on). */
  function faces(at = null) {
    const when = at == null ? now() : Math.max(Number(at) || 0, now());
    if (!face || when - face.at > t.faceFreshMs) return [];
    return face.faces.map((f) => ({ verdict: f.verdict, profileId: f.verdict === 'recognized' || f.verdict === 'candidate' ? f.profileId : null }));
  }

  /** The stretches of speech of the last `sinceMs`, oldest first: `{ at, verdict, profileId }`. */
  function heard(sinceMs) {
    const from = now() - Math.max(0, Number(sinceMs) || 0);
    return heardLog.filter((h) => h.at >= from).map((h) => ({ at: h.at, verdict: h.verdict, profileId: h.profileId }));
  }

  /** `fn(kind, detail)` after every piece of evidence and every change of proof. Returns the way to stop. */
  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  return { snapshot, observeFace, observeVoice, prove, unprove, reset, forget, lastProofEnd: () => lastProofEnd, times: t, deadlines, faces, heard, subscribe };
}

module.exports = { createFusion, DEFAULT_TIMES };
