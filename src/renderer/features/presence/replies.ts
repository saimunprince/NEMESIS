/**
 * Roamies R12: replies under the floating orb, and which of them stay. A pure reducer, so the
 * rules are tested without a window:
 *
 * - A reply shows only when it arrives while the floating window is on screen. The first snapshot
 *   the page gets only marks the reply already there as seen (it is old news).
 * - An unpinned reply goes after REPLY_SHOW_MS, unless "Keep replies up" is on.
 * - A pinned reply stays until its close button, also while the floating window is away.
 * - At most MAX_REPLIES show. A new one then closes the oldest unpinned one, or the oldest one
 *   when all are pinned (the window has room for no more).
 *
 * The times and the count are first values, not measured with users.
 */
import type { PresenceReply } from './protocol';

export const REPLY_SHOW_MS = 15_000;
export const MAX_REPLIES = 3;

export interface ShownReply {
  id: string;
  text: string;
  pinned: boolean;
  /** When it arrived (ms); an unpinned reply goes REPLY_SHOW_MS after. */
  at: number;
}

export interface ReplyState {
  /** False until the first snapshot: that one only marks what is already there as seen. */
  primed: boolean;
  seen: string | null;
  list: ShownReply[];
}

export type ReplyAction =
  | { type: 'snapshot'; reply?: PresenceReply; shown: boolean; at: number }
  | { type: 'pin'; id: string; pinned: boolean }
  | { type: 'close'; id: string }
  | { type: 'expire'; now: number; keep: boolean }
  /** The floating window left the screen: what is not kept goes. */
  | { type: 'hidden'; keep: boolean };

export const initialReplies: ReplyState = { primed: false, seen: null, list: [] };

/** Kept: pinned, or every reply while "Keep replies up" is on. */
const kept = (r: ShownReply, keep: boolean) => keep || r.pinned;

export function repliesReducer(state: ReplyState, action: ReplyAction): ReplyState {
  switch (action.type) {
    case 'snapshot': {
      const id = action.reply?.id ?? null;
      if (!state.primed) return { ...state, primed: true, seen: id ?? state.seen };
      if (!action.reply || !id || id === state.seen) return state;
      const seen = id;
      if (!action.shown || state.list.some((r) => r.id === id)) return { ...state, seen };
      let list = [...state.list, { id, text: action.reply.text, pinned: false, at: action.at }];
      while (list.length > MAX_REPLIES) {
        // The new reply (last) always shows: the one to go is among the earlier ones.
        const drop = list.slice(0, -1).findIndex((r) => !r.pinned);
        list = list.filter((_, i) => i !== (drop >= 0 ? drop : 0));
      }
      return { ...state, seen, list };
    }
    case 'pin':
      if (!state.list.some((r) => r.id === action.id)) return state;
      return { ...state, list: state.list.map((r) => (r.id === action.id ? { ...r, pinned: action.pinned } : r)) };
    case 'close':
      if (!state.list.some((r) => r.id === action.id)) return state;
      return { ...state, list: state.list.filter((r) => r.id !== action.id) };
    case 'expire': {
      if (action.keep) return state;
      const list = state.list.filter((r) => r.pinned || action.now - r.at < REPLY_SHOW_MS);
      return list.length === state.list.length ? state : { ...state, list };
    }
    case 'hidden': {
      const list = state.list.filter((r) => kept(r, action.keep));
      return list.length === state.list.length ? state : { ...state, list };
    }
    default:
      return state;
  }
}
