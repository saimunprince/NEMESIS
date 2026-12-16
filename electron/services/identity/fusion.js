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
 */

const DEFAULT_TIMES = Object.freeze({
  faceFreshMs: 45_000,
  voiceFreshMs: 30_000,
  proofMs: 5 * 60_000,
});

function createFusion({ now = Date.now, times = {}, onChange = null } = {}) {
  const t = { ...DEFAULT_TIMES, ...times };
  let face = null;   // { at, faces: [{ verdict, profileId }] }
  let voice = null;  // { at, verdict, profileId }
  let proof = null;  // { profileId, method, until }
  let last = '';

  const fresh = (evidence, maxAge) => Boolean(evidence && now() - evidence.at <= maxAge);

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

  /** @param {'voice'|'typed'} channel how the request arrived */
  function snapshot(channel = 'voice') {
    const liveFace = fresh(face, t.faceFreshMs) ? face : null;
    const liveVoice = fresh(voice, t.voiceFreshMs) ? voice : null;
    const proven = currentProof();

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
    return snapshot('voice');
  }

  function observeVoice(result) {
    const verdict = ['recognized', 'ambiguous', 'candidate'].includes(result && result.verdict) ? result.verdict : 'unknown';
    voice = { at: now(), verdict, profileId: result && typeof result.profileId === 'string' ? result.profileId : null };
    const p = currentProof();
    // Someone else, or nobody known, is speaking: the proof does not carry over to them.
    if (p && !(verdict === 'recognized' && voice.profileId === p.profileId)) endProof(verdict === 'recognized' ? 'other_speaker' : 'unknown_speaker');
    changed();
    return snapshot('voice');
  }

  function prove(profileId, method) {
    proof = { profileId: String(profileId), method: String(method || 'pin'), until: now() + t.proofMs };
    changed();
    return snapshot('voice');
  }

  function unprove(reason = 'ended') {
    const had = endProof(reason);
    changed();
    return had;
  }

  /** Lock, sleep, sign-out, biometrics switched off: all evidence and any proof are dropped. */
  function reset(reason = 'reset') {
    face = null; voice = null;
    endProof(reason);
    changed();
  }

  /** A profile was removed or disabled: it can no longer be the answer. */
  function forget(profileId) {
    if (face) face.faces = face.faces.map((f) => (f.profileId === profileId ? { verdict: 'unknown', profileId: null } : f));
    if (voice && voice.profileId === profileId) voice = null;
    if (proof && proof.profileId === profileId) endProof('profile_removed');
    changed();
  }

  return { snapshot, observeFace, observeVoice, prove, unprove, reset, forget, lastProofEnd: () => lastProofEnd, times: t };
}

module.exports = { createFusion, DEFAULT_TIMES };
