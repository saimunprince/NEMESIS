'use strict';
// Ported from the owner's Zoya repo (backend/zoya_heard.py).
/**
 * "Did Jarvis understand?" — how often the user had to say the same thing again.
 *
 * The signal needs no phrase list and no confidence score: when a person says nearly the same thing
 * twice within a few minutes, the first attempt did not land. It is not perfect (someone may want
 * the same thing twice), so this only COUNTS. It changes nothing Jarvis says or does.
 *
 * What changed from Zoya, on purpose:
 *   - Nothing new is stored. Zoya wrote every turn's text into its own table on the voice path.
 *     Here the chat file (chats.json) already holds each user message with its time and whether it
 *     was spoken (`source: 'voice'`), so the count is made from it when asked, in the main process.
 *     No hook on the voice path, nothing to keep in step, nothing more of the user's words on disk.
 *   - Repeats are found inside one chat only: a new chat is a new start.
 *   - Similarity is an edit-distance ratio instead of Python's difflib; the same thresholds.
 *   - Normalising keeps combining marks (\p{M}), so Bangla words are not torn apart.
 *
 * Zoya's thresholds, kept: 1.5 s to 5 min apart, at least 8 characters, 75 % alike, and short
 * "still here" words (ok, hmm, accha, thik ache …) are never a repeat.
 *
 * Pure: no files, no clock of its own. main.js hands in the chats and the time.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DAYS = 7;
const MAX_DAYS = 60;
const MIN_GAP_MS = 1500;
const WINDOW_MS = 5 * 60 * 1000;
const MIN_CHARS = 8;
const SIMILAR_ENOUGH = 0.75;
/** Strings longer than this are compared on their first part only (edit distance is quadratic). */
const MAX_COMPARE = 300;
const MAX_SAMPLES = 5;
const SAMPLE_CHARS = 120;
const BACKCHANNEL = new Set([
  'ok', 'okay', 'hmm', 'hm', 'mm', 'yes', 'no', 'ha', 'hae', 'accha', 'acha', 'thik ache', 'thik',
  'yeah', 'yep', 'right', 'sure', 'noise', 'hello', 'হ্যাঁ', 'না', 'আচ্ছা', 'ঠিক আছে',
]);

/** Lower case, punctuation to spaces, spaces collapsed. No stemming: "amar" and "amader" stay apart. */
function normalise(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isBackchannel(norm) {
  return BACKCHANNEL.has(norm) || [...norm].length < MIN_CHARS;
}

/** 1 for the same string, 0 for nothing alike: 1 - edit distance / longer length. */
function similarity(a, b) {
  const x = [...a].slice(0, MAX_COMPARE);
  const y = [...b].slice(0, MAX_COMPARE);
  if (!x.length || !y.length) return 0;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= y.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}

function clip(s, max) {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * Count the turns the user had to say again.
 * @param {{ chats: unknown, now: number, days?: number }} input
 * @returns {{ ok: true, days: number, turns: number, repeats: number, rate: number,
 *   bySource: Record<'voice' | 'typed', { turns: number, repeats: number, rate: number }>,
 *   samples: { text: string, source: 'voice' | 'typed', similarity: number, at: number }[] }}
 */
function heardSummary({ chats, now, days = DEFAULT_DAYS } = {}) {
  const t = Number(now);
  if (!Number.isFinite(t)) throw new Error('heard: now is required');
  const span = Math.max(1, Math.min(MAX_DAYS, Math.round(Number(days)) || DEFAULT_DAYS));
  const since = t - span * DAY_MS;
  const bySource = { voice: { turns: 0, repeats: 0, rate: 0 }, typed: { turns: 0, repeats: 0, rate: 0 } };
  const samples = [];

  for (const chat of Array.isArray(chats) ? chats : []) {
    const messages = chat && typeof chat === 'object' && Array.isArray(chat.messages) ? chat.messages : [];
    const turns = [];
    for (const m of messages) {
      if (!m || typeof m !== 'object' || m.role !== 'user' || typeof m.text !== 'string') continue;
      const at = Number(m.timestamp);
      if (!Number.isFinite(at) || at <= since || at > t) continue;
      turns.push({ at, text: m.text, norm: normalise(m.text), source: m.source === 'voice' ? 'voice' : 'typed' });
    }
    turns.sort((a, b) => a.at - b.at);
    const last = { voice: null, typed: null };
    for (const turn of turns) {
      if (!turn.norm) continue;
      const s = bySource[turn.source];
      s.turns += 1;
      const prev = last[turn.source];
      last[turn.source] = turn;
      if (!prev || isBackchannel(turn.norm) || isBackchannel(prev.norm)) continue;
      const gap = turn.at - prev.at;
      if (gap < MIN_GAP_MS || gap > WINDOW_MS) continue;
      const sim = similarity(prev.norm, turn.norm);
      if (sim < SIMILAR_ENOUGH) continue;
      s.repeats += 1;
      samples.push({ text: clip(turn.text.replace(/\s+/g, ' ').trim(), SAMPLE_CHARS), source: turn.source, similarity: Math.round(sim * 100) / 100, at: turn.at });
    }
  }

  const rate = (r, n) => (n ? Math.round((1000 * r) / n) / 10 : 0);
  for (const s of Object.values(bySource)) s.rate = rate(s.repeats, s.turns);
  const turns = bySource.voice.turns + bySource.typed.turns;
  const repeats = bySource.voice.repeats + bySource.typed.repeats;
  samples.sort((a, b) => b.at - a.at);
  return { ok: true, days: span, turns, repeats, rate: rate(repeats, turns), bySource, samples: samples.slice(0, MAX_SAMPLES) };
}

module.exports = { heardSummary, normalise, similarity, isBackchannel, DEFAULT_DAYS };
