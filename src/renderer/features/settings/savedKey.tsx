import { useCallback, useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { KeyName } from '../../types/ipc';
import { tx } from './logic';

/**
 * "Show saved key": the saved key of one row, on screen for a short moment, only after a click.
 *
 * The app does not hand a saved key to the page today. 'get-gemini-token' and
 * 'get-openrouter-token' answer a fixed stand-in (electron/services/key-proxy.js, security review
 * E-10), and Anthropic and Groq have no read channel at all. A stand-in is not the key, so no row
 * offers this until main gets a channel that answers the real key, and its name is listed here.
 * The channel is called with `{ slot }` and must answer `{ ok: true, key }` or `{ ok: false, code }`.
 */
export const SAVED_KEY_CHANNELS: Partial<Record<KeyName, string>> = {};

/** How long a shown key stays on screen. */
export const REVEAL_MS = 30_000;

/** The stand-ins main gives the page instead of a key: never shown as a key. */
const STAND_IN = /jarvis[\s_-]*key[\s_-]*proxy|jarvis00keyproxy/i;

/** The key out of the channel's answer; '' when it gave none (or a stand-in). */
export function keyFromReply(reply: unknown): string {
  if (!reply || typeof reply !== 'object') return '';
  const r = reply as { ok?: unknown; key?: unknown };
  if (r.ok !== true || typeof r.key !== 'string') return '';
  const key = r.key.trim();
  return !key || key.length > 500 || /\s/.test(key) || STAND_IN.test(key) ? '' : key;
}

export interface SavedKeyReveal {
  /** The key while it is on screen, else null. It lives nowhere else in the page. */
  key: string | null;
  busy: boolean;
  /** Why nothing is shown ('' when there is nothing to say). */
  note: string;
  show: () => Promise<void>;
  hide: () => void;
}

const ask = (ipc: IpcClient, channel: string, arg?: unknown): Promise<unknown> => (ipc.invoke as unknown as (c: string, a?: unknown) => Promise<unknown>)(channel, arg);

/**
 * Fetches the key only when `show` is called. It is dropped again after 30 seconds, on Hide, when
 * the window loses focus or is hidden, when Jarvis locks, and when the row goes away. Nothing is
 * fetched while Jarvis is locked.
 */
export function useSavedKey(ipc: IpcClient, name: KeyName, channel: string | undefined): SavedKeyReveal {
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  // Every show and hide takes a new number: an answer that comes back for an old one is dropped.
  const turn = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  const hide = useCallback(() => {
    turn.current += 1;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!alive.current) return;
    setKey(null);
    setBusy(false);
  }, []);

  const show = useCallback(async () => {
    if (!channel) return;
    const mine = ++turn.current;
    setNote('');
    setBusy(true);
    let found = '';
    let locked = false;
    try {
      const lock = (await ask(ipc, 'facelock:status')) as { locked?: unknown } | null;
      locked = lock?.locked === true;
      if (!locked && mine === turn.current) found = keyFromReply(await ask(ipc, channel, { slot: name }));
    } catch {
      found = '';
    }
    if (!alive.current || mine !== turn.current) return; // hidden, locked or gone meanwhile
    setBusy(false);
    if (locked) return setNote(tx('keys.saved.locked'));
    if (!found) return setNote(tx('keys.saved.failed'));
    setKey(found);
    timer.current = setTimeout(hide, REVEAL_MS);
  }, [ipc, name, channel, hide]);

  useEffect(() => {
    alive.current = true;
    const onHidden = () => {
      if (document.visibilityState === 'hidden') hide();
    };
    window.addEventListener('blur', hide);
    document.addEventListener('visibilitychange', onHidden);
    const off = ipc.on('facelock:event', (event) => {
      if (event?.type === 'locked' || event?.status?.locked === true) hide();
    });
    return () => {
      window.removeEventListener('blur', hide);
      document.removeEventListener('visibilitychange', onHidden);
      off();
      hide();
      alive.current = false;
    };
  }, [ipc, hide]);

  return { key, busy, note, show, hide };
}

/** The button, and the key itself while it is shown. Draws nothing for a row without a read channel. */
export function SavedKey({ reveal, label, available }: { reveal: SavedKeyReveal; label: string; available: boolean }) {
  if (!available) return null;
  const shown = reveal.key !== null;
  return (
    <>
      <button
        type="button"
        className="nx-btn nx-btn-small nx-btn-ghost"
        onClick={() => (shown ? reveal.hide() : void reveal.show())}
        disabled={reveal.busy}
        aria-pressed={shown}
        aria-label={tx(shown ? 'keys.saved.hideFor' : 'keys.saved.showFor', { name: label })}
      >
        {tx(shown ? 'keys.saved.hide' : 'keys.saved.show')}
      </button>
      {shown && (
        <output className="nx-key-saved" data-saved-key aria-label={tx('keys.saved.label', { name: label })}>
          {reveal.key}
        </output>
      )}
      {!shown && reveal.note && (
        <span className="nx-set-hint" role="status">
          {reveal.note}
        </span>
      )}
    </>
  );
}
