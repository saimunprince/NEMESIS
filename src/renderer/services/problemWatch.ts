/**
 * The page's part of Status → Problems (electron/services/problems.js).
 *
 * When a turn settles, its new messages are read once:
 *   - an error shown in the chat            → failed (conversation)
 *   - a tool line that did not work         → failed (tool), with what the user asked
 *   - a reply that says it could not do it  → unmet, with what the user asked and the reply
 * and the page's own uncaught errors (window error / unhandled rejection) → error (page).
 *
 * Only problems are sent, never the conversation as such. "Asked" is the user's own line of that
 * turn, kept on this PC, so a coding agent can see what Jarvis could not do; the main process masks
 * keys and the user folder name before it is written.
 */
import type { IpcClient } from './ipc';
import type { Message } from '../state/chatMachine';

type Report = { kind: 'error' | 'failed' | 'unmet' | 'warning'; source: 'page' | 'tool' | 'conversation' | 'work'; title: string; detail?: string; ask?: string; where?: string };

/** A reply that says it could not do what was asked: English, Bangla and Banglish. */
const COULD_NOT = new RegExp(
  [
    "\\bi (?:can(?:no|')t|could(?:n't| not)|am (?:not able|unable)|'m (?:not able|unable)|was(?:n't| not) able|don't have (?:access|a way|the ability)|do not have (?:access|a way|the ability))\\b",
    '\\b(?:unable to|not able to|failed to|did not work|didn\'t work|is not available|not available right now|quota|rate limit|limit (?:has been )?(?:exceeded|reached))\\b',
    'পারছি না|পারব না|পারবো না|পারি না|পারিনি|পারলাম না|সম্ভব না|সম্ভব নয়|ব্যর্থ|কোটা|লিমিট|কাজ করছে না|কাজ করেনি|অ্যাক্সেস নেই',
    '\\b(?:parchi na|parbo na|pari na|parini|parlam na|sombhob na|kaj korche na|kaj koreni)\\b',
  ].join('|'),
  'i',
);

export function saysCouldNot(text: string): boolean {
  return COULD_NOT.test(String(text || ''));
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * The problems in messages not read before (`seen` is updated). Messages older than `since`
 * (a chat opened from history) are only marked as read.
 */
export function turnProblems(messages: readonly Message[], seen: Set<string>, since = 0): Report[] {
  const out: Report[] = [];
  let ask = '';
  let lastReply: Message | null = null;
  let turnFailed = false;
  const fresh: Message[] = [];
  for (const m of messages) {
    if (m.role === 'user') ask = m.text;
    if (seen.has(m.id)) continue;
    if (m.live) continue;
    seen.add(m.id);
    if (m.at < since) continue;
    fresh.push(m);
    if (m.role === 'error') {
      out.push({ kind: 'failed', source: 'conversation', title: m.text, detail: m.detail, ask: clip(ask, 400) });
    } else if (m.role === 'tool' && m.failed) {
      turnFailed = true;
      out.push({ kind: 'failed', source: 'tool', title: `${m.tool || 'tool'}: ${m.text}`, detail: [m.detail, m.reason].filter(Boolean).join('\n'), ask: clip(ask, 400), where: m.tool ? `tool ${m.tool}` : '' });
    } else if (m.role === 'assistant' && m.text.trim() && !m.interp) {
      lastReply = m;
    }
  }
  if (lastReply && saysCouldNot(lastReply.text)) {
    out.push({
      kind: 'unmet',
      source: 'conversation',
      title: turnFailed ? 'Jarvis could not do what was asked (a step failed)' : 'Jarvis said it could not do what was asked',
      detail: clip(lastReply.text, 1500),
      ask: clip(ask, 400),
      where: `reply of ${lastReply.by || 'Jarvis'}`,
    });
  }
  return fresh.length ? out : [];
}

export function sendProblems(ipc: IpcClient, reports: readonly Report[]): void {
  for (const r of reports) {
    if (!r.title.trim()) continue;
    void ipc.invoke('problems:add', r).catch(() => undefined);
  }
}

let hooked = false;
/** The page's own uncaught errors. Once per window. */
export function watchPageErrors(ipc: IpcClient): void {
  if (hooked || typeof window === 'undefined') return;
  hooked = true;
  window.addEventListener('error', (e) => {
    const where = e.filename ? `${e.filename.replace(/^.*\/(?=[^/]+$)/, '')}:${e.lineno}` : '';
    sendProblems(ipc, [{ kind: 'error', source: 'page', title: String(e.message || 'Script error'), detail: e.error instanceof Error ? e.error.stack || '' : '', where }]);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = e.reason instanceof Error ? e.reason : null;
    sendProblems(ipc, [{ kind: 'error', source: 'page', title: `Unhandled promise rejection: ${reason ? reason.message : String(e.reason)}`, detail: reason?.stack || '' }]);
  });
}
