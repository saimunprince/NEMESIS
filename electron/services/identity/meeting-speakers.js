'use strict';
/**
 * Who said what in meeting notes (docs/MULTI_USER_IDENTITY_PLAN.md 5.5).
 *
 * For a piece written down on this PC, the engine splits the sound into speaker turns and sends
 * the lines with a speaker number, plus one voice print per speaker of that piece
 * (jarvis-voice/jarvis_voice/diarize.py, meeting.py). A speaker number means something inside
 * its own piece only. Here, for one meeting:
 *
 *   link   a print that clearly matches the running average of a speaker already heard is that
 *          speaker; a print unlike everyone heard so far is a new "Speaker N"; anything in
 *          between is "Speaker ?" for that piece and changes nothing. The rule and the lines are
 *          match.js's, the ones live speech uses.
 *   name   a meeting speaker carries a person's name only when the identity service recognises
 *          the average among the enrolled voices: People on, face and voice recognition on, and
 *          that person's own voice consent. It is asked again for every piece, so a consent
 *          taken back in the middle of a meeting stops the name at the next piece.
 *
 * This says nothing about who is talking to Jarvis: the live identity state is never touched.
 *
 * Prints stay in this process's memory. They are never stored, never logged and never part of an
 * answer. The map of a meeting is dropped when the meeting ends, when another meeting starts,
 * at once when People or recognition is switched off or the account changes, and MAX_AGE_MS
 * after its first piece at the latest.
 *
 * Not measured: how often speakers are linked or named wrongly. There is no labelled meeting
 * recording to measure it on. The lines are match.js's first values.
 */
const match = require('./match');

/** The map of a meeting is dropped this long after its first piece at the latest. */
const MAX_AGE_MS = 6 * 60 * 60_000;
/** Speakers held for one meeting; a new voice beyond that is "Speaker ?". */
const MAX_SPEAKERS = 16;
/** What is read from one piece. */
const MAX_PIECE_SPEAKERS = 16;
const MAX_LINES = 400;
const MAX_LINE_CHARS = 4000;
/** A print counts in a speaker's average by the seconds of speech behind it, within these. */
const MIN_WEIGHT = 1;
const MAX_WEIGHT = 30;
/** Ended meetings remembered (ids only), so a late piece of one starts nothing. */
const MAX_GONE = 16;
const UNSURE = 'Speaker ?';
const MEETING_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The service's own resets after which nothing may be kept: the feature or the account is gone. */
const DROPPED_ON = new Set(['account', 'disabled', 'biometrics_off']);

const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * @param {object} o
 * @param {object|(() => object|null)} o.identity   the identity service (service.js), or how to get it
 * @param {() => number} [o.now]
 * @param {number} [o.maxAgeMs]
 */
function createMeetingSpeakers({ identity, now = Date.now, maxAgeMs = MAX_AGE_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  /** The one meeting being followed (a meeting is one at a time): { id, startedAt, speakers, timer }. */
  let current = null;
  const gone = [];

  const service = () => { try { return typeof identity === 'function' ? identity() : identity; } catch { return null; } };

  function forget(id) {
    if (!gone.includes(id)) gone.push(id);
    while (gone.length > MAX_GONE) gone.shift();
  }

  /**
   * While a map is held, the service's resets are listened to (as memory-scope.js does), so that
   * switching People or recognition off drops it at that moment and not at the next piece.
   * Listening only: nothing is ever told to the live state from here.
   */
  let unwatch = null;
  function watch() {
    if (unwatch) return;
    try {
      const fusion = service()?.fusion;
      if (!fusion || typeof fusion.subscribe !== 'function') return;
      unwatch = fusion.subscribe((kind, detail) => { if (kind === 'reset' && DROPPED_ON.has(detail)) drop(); });
    } catch { /* the question asked before every piece still holds */ }
  }

  function drop() {
    if (unwatch) { try { unwatch(); } catch { /* gone with the service */ } unwatch = null; }
    if (!current) return false;
    const m = current;
    current = null;
    try { clearTimer(m.timer); } catch { /* no timer */ }
    // The averages are voice prints: wiped, not only let go.
    for (const speaker of m.speakers) { speaker.sum.fill(0); speaker.unit.fill(0); }
    m.speakers.length = 0;
    forget(m.id);
    return true;
  }

  /** People on and recognition on: the one question the service is asked before anything else. */
  function allowed() {
    try {
      const s = service();
      return Boolean(s && typeof s.nameVoices === 'function' && s.nameVoices({ prints: [] }).ok === true);
    } catch { return false; }
  }

  /** Should the engine be asked to tell the speakers of this meeting's next piece apart? Never throws. */
  function wanted(meeting) {
    try {
      if (!allowed()) { drop(); return false; }
      const id = typeof meeting === 'string' ? meeting : '';
      return MEETING_ID.test(id) && !gone.includes(id);
    } catch { return false; }
  }

  function open(id) {
    if (gone.includes(id)) return null;
    if (current && (current.id !== id || now() - current.startedAt >= maxAgeMs)) drop();
    if (gone.includes(id)) return null;
    if (!current) {
      const m = { id, startedAt: now(), speakers: [], timer: null };
      m.timer = setTimer(() => { if (current === m) drop(); }, maxAgeMs);
      if (m.timer && typeof m.timer.unref === 'function') m.timer.unref();
      current = m;
      watch();
    }
    return current;
  }

  function readLines(raw) {
    const out = [];
    for (const item of Array.isArray(raw) ? raw.slice(0, MAX_LINES) : []) {
      if (!item || typeof item !== 'object') continue;
      const text = clean(item.text, MAX_LINE_CHARS);
      if (!text) continue;
      const speaker = Number.isInteger(item.speaker) && item.speaker >= 0 && item.speaker < MAX_PIECE_SPEAKERS ? item.speaker : null;
      const start = Number.isFinite(item.start) ? Math.max(0, item.start) : 0;
      const end = Number.isFinite(item.end) ? Math.max(start, item.end) : start;
      out.push({ speaker, text, start, end });
    }
    return out;
  }

  function readPrints(raw) {
    const prints = new Map();
    for (const item of Array.isArray(raw) ? raw.slice(0, MAX_PIECE_SPEAKERS) : []) {
      if (!item || typeof item !== 'object' || !Number.isInteger(item.index) || item.index < 0 || item.index >= MAX_PIECE_SPEAKERS || prints.has(item.index)) continue;
      const vector = match.unit(item.print);
      if (!vector) continue;
      const seconds = Number.isFinite(item.seconds) ? item.seconds : 0;
      prints.set(item.index, { vector, weight: Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, seconds)) });
    }
    return prints;
  }

  /** The meeting speaker this print belongs to, a new one, or null when that is not clear. */
  function link(m, print, model, lines) {
    const heard = m.speakers.filter((s) => s.model === model).map((s) => ({ id: String(s.n), templates: [s.unit] }));
    const r = match.identify([print.vector], heard, lines);
    if (r.verdict === 'recognized') {
      const speaker = m.speakers.find((s) => String(s.n) === r.profileId);
      for (let i = 0; i < speaker.sum.length; i += 1) speaker.sum[i] += print.vector[i] * print.weight;
      speaker.unit = match.unit(speaker.sum) || speaker.unit;
      return speaker;
    }
    // Unlike everyone heard so far: a new speaker. Near somebody, or between two: not sure, so nobody.
    const nobody = r.verdict === 'unknown' && (r.reason === 'no_match' || r.reason === 'nobody_enrolled');
    if (!nobody || m.speakers.length >= MAX_SPEAKERS) return null;
    const speaker = { n: m.speakers.length + 1, model, sum: print.vector.map((v) => v * print.weight), unit: print.vector.slice(), numbered: false, known: null };
    m.speakers.push(speaker);
    return speaker;
  }

  /** A name per speaker ('' = none). Asked for every piece: a switch or a consent may have changed since. */
  function namesOf(s, speakers, model) {
    try {
      const answer = s.nameVoices({ prints: speakers.map((sp) => sp.unit), model: { name: model }, known: speakers.map((sp) => sp.known) });
      if (!answer || answer.ok !== true || !Array.isArray(answer.voices)) return speakers.map(() => '');
      return speakers.map((sp, i) => {
        const voice = answer.voices[i];
        const name = voice && voice.verdict === 'recognized' && typeof voice.profileId === 'string' ? clean(voice.name, 60) : '';
        if (name) sp.known = voice.profileId;
        return name;
      });
    } catch { return speakers.map(() => ''); }
  }

  function labelOnce({ meeting, lines: rawLines, speakers: rawSpeakers, model } = {}) {
    const id = String(meeting ?? '');
    if (!MEETING_ID.test(id)) return null;
    if (!allowed()) { drop(); return null; }
    const lines = readLines(rawLines);
    if (!lines.length) return null;
    const m = open(id);
    if (!m) return null;
    const s = service();
    const voiceLines = (s && s.lines && s.lines.voice) || match.DEFAULTS.voice;
    const modelName = clean(model && model.name, 60);
    const prints = readPrints(rawSpeakers);

    // Piece speaker -> meeting speaker, in the order they speak in this piece.
    const who = new Map();
    for (const line of lines) {
      if (line.speaker === null || who.has(line.speaker)) continue;
      const print = prints.get(line.speaker);
      who.set(line.speaker, print ? link(m, print, modelName, voiceLines) : null);
    }
    const used = [...new Set([...who.values()].filter(Boolean))];
    const names = used.length ? namesOf(s, used, modelName) : [];
    const labels = new Map();
    used.forEach((speaker, i) => {
      if (names[i]) labels.set(speaker, speaker.numbered ? `${names[i]} (Speaker ${speaker.n})` : names[i]);
      else { labels.set(speaker, `Speaker ${speaker.n}`); speaker.numbered = true; }
    });

    const out = [];
    for (const line of lines) {
      const speaker = line.speaker === null ? null : who.get(line.speaker);
      const key = speaker ? `s${speaker.n}` : `?${line.speaker}`;
      const last = out[out.length - 1];
      if (last && last.key === key) { last.text = `${last.text} ${line.text}`; last.end = line.end; continue; }
      out.push({ key, label: speaker ? labels.get(speaker) : UNSURE, text: line.text, start: line.start, end: line.end });
    }
    return {
      text: out.map((line) => `${line.label}: ${line.text}`).join('\n'),
      lines: out.map(({ label, text, start, end }) => ({ label, text, start, end })),
      speakers: m.speakers.length,
    };
  }

  /**
   * One piece's lines with a name or "Speaker N" in front of each: { text, lines: [{ label, text,
   * start, end }], speakers } (how many speakers the meeting has so far). null when there is
   * nothing to label or it may not be done: the caller keeps the plain text. Never throws, and
   * never returns a print.
   */
  function label(piece) {
    try { return labelOnce(piece); } catch { return null; }
  }

  /** The meeting is over: its map is dropped, and a late piece of it starts nothing. */
  function end(meeting) {
    const id = String(meeting ?? '');
    if (!MEETING_ID.test(id)) return false;
    const dropped = Boolean(current && current.id === id && drop());
    forget(id);
    return dropped;
  }

  /** Counts only (tests, diagnostics). */
  function held() {
    return { meetings: current ? 1 : 0, speakers: current ? current.speakers.length : 0 };
  }

  return { wanted, label, end, held };
}

module.exports = { createMeetingSpeakers, MAX_AGE_MS, MAX_SPEAKERS, UNSURE };
