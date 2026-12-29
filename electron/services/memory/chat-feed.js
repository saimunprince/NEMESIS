// Conversations reach the memory store from the chat file's writer.
//
// The interface saves every chat through `save-chats` (main.js). This passes the chats that
// changed on to the store as turns (store.appendTurns), which is what lets the digest read a
// finished conversation later. The classic page did this itself; that page is gone.
//
// Rules:
//   - Only what the user typed or said and what Jarvis answered: no tool output, no screen text.
//   - A chat is passed on when its timestamp changed since the last save. A chat seen for the
//     first time is passed on only if it is recent: the whole history is not re-read at start-up.
//   - Each message carries a stable reference (chat id + message id), so saving the same chat
//     again adds nothing, and an answer that grew while it streamed replaces its shorter self.
//   - The store's own rules still apply: secrets are stripped, and nothing is kept while memory
//     is paused.
//   - A PIN or one-time code typed in answer to a prompt for it is masked first, by the chat file's own
//     rule (services/chat-pin-mask.js): the page hands over the chat as it was typed, and the turns
//     would otherwise keep in the memory store (and its export) what chats.json no longer holds.
//   - People, "each person has their own memory" (services/identity/memory-scope.js): while that
//     is on, a router files each turn under whoever was speaking, or at the screen, WHEN the turn
//     happened; a turn nobody owned is stored nowhere. A spoken turn may have to wait a moment
//     for its speaker; the chat is then tried again here. With no router, or with the switch off,
//     everything below is as it was: one call, to the one store.
// Never throws: saving the chat file must not fail because of memory.

'use strict';

const { maskPinAnswers } = require('../chat-pin-mask');

/** A chat first seen at start-up counts as "now" only when it changed this recently. */
const RECENT_MS = 30 * 60 * 1000;
/** The newest messages of a chat are enough: older ones went in with earlier saves. */
const MAX_TURNS = 40;
const SPEAKERS = new Set(['user', 'assistant']);
/** A chat waiting for a speaker is tried again this many times at most, a little after the wait asked for. */
const MAX_RETRIES = 3;
const RETRY_PAD_MS = 30;

/**
 * @param {{ appendTurns: (input: object) => unknown, now?: () => number,
 *   setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} deps
 * @returns {{ feed: (chats: unknown) => { fed: number, turns: number },
 *   setRouter: (router: { active: () => boolean, fileTurns: (chat: object) => { stores: number, turns: number, waitMs: number } } | null) => void,
 *   waiting: () => number, close: () => void }}
 */
function createChatFeed({ appendTurns, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const seen = new Map();
  /** Each person's own memory; null until main.js hands it in. */
  let router = null;
  /** Chats with a spoken turn still waiting for its speaker: chat id -> timer. */
  const waiting = new Map();

  /** `via`, when given, gets one entry per turn: 'voice' for a spoken one. The turns themselves are as ever. */
  function turnsOf(chat, via = null) {
    const out = [];
    const messages = Array.isArray(chat.messages) ? chat.messages.slice(-MAX_TURNS) : [];
    for (const m of messages) {
      if (!m || typeof m !== 'object' || !SPEAKERS.has(m.role)) continue;
      const text = typeof m.text === 'string' ? m.text.trim() : '';
      const id = typeof m.id === 'string' || typeof m.id === 'number' ? String(m.id) : '';
      if (!text || !id) continue;
      out.push({ speaker: m.role, text, ts: Number(m.timestamp) > 0 ? Number(m.timestamp) : undefined, sourceRef: `${chat.id}:${id}` });
      if (via) via.push(m.source === 'voice' ? 'voice' : 'chat');
    }
    return out;
  }

  /** The reference of the chat's first words (its title comes from them). */
  function firstUserRef(chat) {
    for (const m of Array.isArray(chat.messages) ? chat.messages : []) {
      if (!m || typeof m !== 'object' || m.role !== 'user') continue;
      const text = typeof m.text === 'string' ? m.text.trim() : '';
      const id = typeof m.id === 'string' || typeof m.id === 'number' ? String(m.id) : '';
      if (text && id) return `${chat.id}:${id}`;
    }
    return '';
  }

  const routed = () => { try { return Boolean(router && router.active()); } catch { return false; } };

  function unwait(chatId) {
    const timer = waiting.get(chatId);
    if (timer === undefined) return;
    try { clearTimer(timer); } catch { /* already gone */ }
    waiting.delete(chatId);
  }

  /** Hands one chat's turns to the router; a turn still waiting for its speaker brings the chat back here. */
  function fileRouted(job, tries) {
    unwait(job.sessionId);
    let out = null;
    try { out = router.fileTurns(job); } catch { out = null; }
    if (out && out.waitMs > 0 && tries < MAX_RETRIES) {
      const timer = setTimer(() => {
        waiting.delete(job.sessionId);
        // The switch went off in between: these turns are dropped, never filed by guess.
        if (routed()) fileRouted(job, tries + 1);
      }, out.waitMs + RETRY_PAD_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();
      waiting.set(job.sessionId, timer);
    }
    return out;
  }

  function feed(chats) {
    const result = { fed: 0, turns: 0 };
    if (!Array.isArray(chats)) return result;
    const at = now();
    const perPerson = routed();
    for (const given of chats) {
      try {
        if (!given || typeof given !== 'object' || typeof given.id !== 'string' || !given.id) continue;
        // Before the newest turns are cut out: the prompt may be the message just before them.
        const chat = maskPinAnswers(given);
        const stamp = Number(chat.timestamp) || 0;
        const first = !seen.has(chat.id);
        if (!first && seen.get(chat.id) === stamp) continue;
        seen.set(chat.id, stamp);
        if (first && at - stamp > RECENT_MS) continue;
        const via = perPerson ? [] : null;
        const turns = turnsOf(chat, via);
        if (!turns.some((t) => t.speaker === 'user')) continue;
        if (perPerson) {
          const out = fileRouted({ sessionId: chat.id, title: typeof chat.title === 'string' ? chat.title.slice(0, 200) : undefined, turns, via, firstUserRef: firstUserRef(chat) }, 0);
          if (out && out.turns > 0) { result.fed += 1; result.turns += out.turns; }
          continue;
        }
        appendTurns({ channel: 'voice', sessionId: chat.id, title: typeof chat.title === 'string' ? chat.title.slice(0, 200) : undefined, turns });
        result.fed += 1;
        result.turns += turns.length;
      } catch { /* this chat is skipped; the file is saved all the same */ }
    }
    return result;
  }

  function setRouter(next) {
    router = next && typeof next.active === 'function' && typeof next.fileTurns === 'function' ? next : null;
  }

  /** Quit, or another account: nothing waits any more. */
  function close() {
    for (const chatId of [...waiting.keys()]) unwait(chatId);
  }

  return { feed, setRouter, waiting: () => waiting.size, close };
}

module.exports = { createChatFeed, RECENT_MS, MAX_TURNS };
