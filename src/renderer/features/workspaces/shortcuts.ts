/**
 * The workspace keys (active while the focus is in the Visual Hub). Ctrl+Alt keeps clear of the
 * page's own + / − / 0 zoom keys and of text typed into a box.
 */
import type { MessageKey } from '../../i18n';

export type ShortcutId = 'new' | 'close' | 'next' | 'prev' | 'goto' | 'maximize' | 'closePanel' | 'addPanel' | 'moveTabLeft' | 'moveTabRight' | 'panelLeft' | 'panelRight' | 'panelUp' | 'panelDown';

export const SHORTCUTS: readonly { id: ShortcutId; keys: string; label: MessageKey }[] = [
  { id: 'new', keys: 'Ctrl+Alt+T', label: 'ws.key.new' },
  { id: 'close', keys: 'Ctrl+Alt+W', label: 'ws.key.close' },
  { id: 'next', keys: 'Ctrl+Tab', label: 'ws.key.next' },
  { id: 'prev', keys: 'Ctrl+Shift+Tab', label: 'ws.key.prev' },
  { id: 'goto', keys: 'Ctrl+Alt+1…9', label: 'ws.key.goto' },
  { id: 'addPanel', keys: 'Ctrl+Alt+P', label: 'ws.key.addPanel' },
  { id: 'maximize', keys: 'Ctrl+Alt+M', label: 'ws.key.maximize' },
  { id: 'closePanel', keys: 'Ctrl+Alt+X', label: 'ws.key.closePanel' },
  { id: 'panelLeft', keys: 'Ctrl+Alt+←/→/↑/↓', label: 'ws.key.movePanel' },
  { id: 'moveTabLeft', keys: 'Alt+Shift+←/→', label: 'ws.key.moveTab' },
];

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/** The shortcut a key press means, with the workspace number for 'goto' (1-based). */
export function matchShortcut(e: KeyLike): { id: ShortcutId; n?: number } | null {
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && !e.altKey && e.key === 'Tab') return { id: e.shiftKey ? 'prev' : 'next' };
  if (ctrl && e.altKey && !e.shiftKey) {
    const digit = /^Digit([1-9])$/.exec(e.code || '')?.[1] ?? (/^[1-9]$/.test(e.key) ? e.key : '');
    if (digit) return { id: 'goto', n: Number(digit) };
    const k = (e.code && /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : e.key).toUpperCase();
    if (k === 'T') return { id: 'new' };
    if (k === 'W') return { id: 'close' };
    if (k === 'M') return { id: 'maximize' };
    if (k === 'X') return { id: 'closePanel' };
    if (k === 'P') return { id: 'addPanel' };
    const arrow = ({ ArrowLeft: 'panelLeft', ArrowRight: 'panelRight', ArrowUp: 'panelUp', ArrowDown: 'panelDown' } as const)[e.key as 'ArrowLeft'];
    if (arrow) return { id: arrow };
  }
  if (!ctrl && e.altKey && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return { id: e.key === 'ArrowLeft' ? 'moveTabLeft' : 'moveTabRight' };
  return null;
}

/** The side of the whole area a Ctrl+Alt+arrow puts the focused panel on. */
export const PANEL_SIDE = { panelLeft: 'left', panelRight: 'right', panelUp: 'top', panelDown: 'bottom' } as const;

/** `ids` with `id` moved one place left (-1) or right (+1). Same array when it cannot move. */
export function shifted(ids: string[], id: string, by: -1 | 1): string[] {
  const i = ids.indexOf(id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= ids.length) return ids;
  const next = [...ids];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** `ids` with `id` put where `target` is (drag and drop). */
export function movedTo(ids: string[], id: string, target: string): string[] {
  const from = ids.indexOf(id);
  const to = ids.indexOf(target);
  if (from < 0 || to < 0 || from === to) return ids;
  const next = ids.filter((x) => x !== id);
  next.splice(to, 0, id);
  return next;
}
