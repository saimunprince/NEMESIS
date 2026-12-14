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
// Never throws: saving the chat file must not fail because of memory.

'use strict';

/** A chat first seen at start-up counts as "now" only when it changed this recently. */
const RECENT_MS = 30 * 60 * 1000;
/** The newest messages of a chat are enough: older ones went in with earlier saves. */
const MAX_TURNS = 40;
const SPEAKERS = new Set(['user', 'assistant']);

/**
 * @param {{ appendTurns: (input: object) => unknown, now?: () => number }} deps
 * @returns {{ feed: (chats: unknown) => { fed: number, turns: number } }}
 */
function createChatFeed({ appendTurns, now = Date.now }) {
  const seen = new Map();

  function turnsOf(chat) {
    const out = [];
    const messages = Array.isArray(chat.messages) ? chat.messages.slice(-MAX_TURNS) : [];
    for (const m of messages) {
      if (!m || typeof m !== 'object' || !SPEAKERS.has(m.role)) continue;
      const text = typeof m.text === 'string' ? m.text.trim() : '';
      const id = typeof m.id === 'string' || typeof m.id === 'number' ? String(m.id) : '';
      if (!text || !id) continue;
      out.push({ speaker: m.role, text, ts: Number(m.timestamp) > 0 ? Number(m.timestamp) : undefined, sourceRef: `${chat.id}:${id}` });
    }
    return out;
  }

  function feed(chats) {
    const result = { fed: 0, turns: 0 };
    if (!Array.isArray(chats)) return result;
    const at = now();
    for (const chat of chats) {
      try {
        if (!chat || typeof chat !== 'object' || typeof chat.id !== 'string' || !chat.id) continue;
        const stamp = Number(chat.timestamp) || 0;
        const first = !seen.has(chat.id);
        if (!first && seen.get(chat.id) === stamp) continue;
        seen.set(chat.id, stamp);
        if (first && at - stamp > RECENT_MS) continue;
        const turns = turnsOf(chat);
        if (!turns.some((t) => t.speaker === 'user')) continue;
        appendTurns({ channel: 'voice', sessionId: chat.id, title: typeof chat.title === 'string' ? chat.title.slice(0, 200) : undefined, turns });
        result.fed += 1;
        result.turns += turns.length;
      } catch { /* this chat is skipped; the file is saved all the same */ }
    }
    return result;
  }

  return { feed };
}

module.exports = { createChatFeed, RECENT_MS, MAX_TURNS };
