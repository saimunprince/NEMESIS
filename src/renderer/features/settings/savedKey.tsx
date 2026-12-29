import { useCallback, useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { KeyName } from '../../types/ipc';
import { tx } from './logic';
import { sk } from './savedKeyStrings';
import { reasonText } from '../people/logic';
import { pt } from '../people/strings';
import { ProveHere } from '../people/PeopleSection';
import '../../styles/saved-key.css';

/**
 * "Show saved key" (owner decision, 9 Dec 2026): the saved key of one row, on screen for a short
 * moment, only after a click and a confirm.
 *
 * Main hands a saved key to the page only here: 'keys:show-saved' (electron/main/ipc/
 * key-reveal-handlers.js) answers `{ ok: true, key }` for `{ slot, confirmed: true }`, and refuses
 * while Jarvis is locked or signed out. 'keys:copy-saved' puts the key on the clipboard from main
 * (the page does not pass it back) and main empties the clipboard 30 s later if it still holds it.
 * Both write a `key_viewed` entry (no key) to the security log.
 *
 * A key-proxy stand-in (electron/services/key-proxy.js, security review E-10) is never shown as
 * a key.
 */
export const SHOW_SAVED_CHANNEL = 'keys:show-saved';
export const COPY_SAVED_CHANNEL = 'keys:copy-saved';
export const SAVED_KEY_CHANNELS: Partial<Record<KeyName, string>> = {
  gemini: SHOW_SAVED_CHANNEL,
  geminiBackup: SHOW_SAVED_CHANNEL,
  anthropic: SHOW_SAVED_CHANNEL,
  groq: SHOW_SAVED_CHANNEL,
  openrouter: SHOW_SAVED_CHANNEL,
};

/** How long a shown key stays on screen. */
export const REVEAL_MS = 20_000;

/** How long an answer waits for the window to have the focus again after main's own dialog closed. */
export const FOCUS_WAIT_MS = 1500;

/** True once this window has the focus (now, or within FOCUS_WAIT_MS); a key is never put on an unfocused window. */
function focused(): Promise<boolean> {
  if (document.hasFocus()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (yes: boolean) => {
      clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
      resolve(yes);
    };
    const onFocus = () => done(true);
    const timer = setTimeout(() => done(false), FOCUS_WAIT_MS);
    window.addEventListener('focus', onFocus);
  });
}

/** The key-proxy stand-ins: never shown as a key. */
const STAND_IN = /jarvis[\s_-]*key[\s_-]*proxy|jarvis00keyproxy/i;

/** The key out of the channel's answer; '' when it gave none (or a stand-in). */
export function keyFromReply(reply: unknown): string {
  if (!reply || typeof reply !== 'object') return '';
  const r = reply as { ok?: unknown; key?: unknown };
  if (r.ok !== true || typeof r.key !== 'string') return '';
  const key = r.key.trim();
  return !key || key.length > 500 || /\s/.test(key) || STAND_IN.test(key) ? '' : key;
}

const codeOf = (reply: unknown): string => (reply && typeof reply === 'object' && typeof (reply as { code?: unknown }).code === 'string' ? (reply as { code: string }).code : '');

/**
 * People's rules refused (electron/services/identity/ipc-gate.js, only while they are enforced):
 * `prove_first` (a proof would open it) leads to the proof form; `not_allowed` (this person may
 * not, proven or not) and `store_fault` (the rules could not be asked) are only said. A channel
 * the preload itself blocked also answers `not_allowed`: that one is a plain failure, not a rule.
 */
type Gate = 'prove' | 'say' | '';
function gateOf(reply: unknown): { gate: Gate; code: string } {
  const code = codeOf(reply);
  const message = reply && typeof reply === 'object' && typeof (reply as { message?: unknown }).message === 'string' ? (reply as { message: string }).message : '';
  if (code === 'prove_first' || code === 'pin_needed') return { gate: 'prove', code };
  if (code === 'store_fault' || (code === 'not_allowed' && !/allowlist|No handler/i.test(message))) return { gate: 'say', code };
  return { gate: '', code };
}

export interface SavedKeyReveal {
  /** The key while it is on screen, else null. It lives nowhere else in the page. */
  key: string | null;
  busy: boolean;
  /** The confirm step is open (nothing has been asked for yet). */
  confirming: boolean;
  /** Why nothing is shown, or what Copy did ('' when there is nothing to say). */
  note: string;
  /** People's rules want a proof first: the proof form is shown under the row. */
  proving: boolean;
  /** The proof form closed: proven (`true`) or cancelled. */
  proofDone: (proved: boolean) => void;
  ipc: IpcClient;
  /** Opens the confirm step. */
  ask: () => void;
  /** Confirmed: fetches the key and shows it. */
  show: () => Promise<void>;
  copy: () => Promise<void>;
  hide: () => void;
}

const call = (ipc: IpcClient, channel: string, arg?: unknown): Promise<unknown> => (ipc.invoke as unknown as (c: string, a?: unknown) => Promise<unknown>)(channel, arg);

/**
 * Fetches the key only when `show` is called after the confirm. It is dropped again after
 * 20 seconds, on Hide, when the window loses focus or is hidden, when Jarvis locks, and when the
 * row goes away. Nothing is fetched while Jarvis is locked (asked here first; main refuses too).
 */
export function useSavedKey(ipc: IpcClient, name: KeyName, channel: string | undefined): SavedKeyReveal {
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState('');
  const [proving, setProving] = useState(false);
  // Every show and hide takes a new number: an answer that comes back for an old one is dropped.
  const turn = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  // SEC-09: main asks in its own dialog before it answers. That dialog takes the focus from this
  // window, so a blur while a request is out does not drop it; the answer is shown only once the
  // window has the focus again (see focused()).
  const asking = useRef(0);

  const hide = useCallback(() => {
    turn.current += 1;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!alive.current) return;
    setKey(null);
    setBusy(false);
    setConfirming(false);
  }, []);

  const ask = useCallback(() => {
    if (!channel) return;
    setNote('');
    setConfirming(true);
  }, [channel]);

  const isLocked = useCallback(async () => {
    try {
      const lock = (await call(ipc, 'facelock:status')) as { locked?: unknown } | null;
      return lock?.locked === true;
    } catch {
      return false; // main checks again and refuses while locked
    }
  }, [ipc]);

  const show = useCallback(async () => {
    if (!channel) return;
    const mine = ++turn.current;
    setConfirming(false);
    setNote('');
    setBusy(true);
    let found = '';
    let code = '';
    let gate: Gate = '';
    const locked = await isLocked();
    if (!locked && mine === turn.current) {
      asking.current += 1;
      try {
        const reply = await call(ipc, channel, { slot: name, confirmed: true });
        found = keyFromReply(reply);
        ({ code, gate } = gateOf(reply));
      } catch {
        found = '';
      } finally {
        asking.current -= 1;
      }
    }
    let away = false;
    if (found && alive.current && mine === turn.current && !(await focused())) {
      found = '';
      away = true;
    }
    if (!alive.current || mine !== turn.current) return; // hidden, locked or gone meanwhile
    setBusy(false);
    if (locked || code === 'locked') return setNote(tx('keys.saved.locked'));
    if (gate) {
      setProving(gate === 'prove');
      return setNote(reasonText(code));
    }
    if (code === 'not_confirmed' || away) return; // No in main's own dialog, or the window is not in front: nothing to say
    if (!found) return setNote(code === 'not_set' ? sk('keys.saved.notSet') : tx('keys.saved.failed'));
    setKey(found);
    timer.current = setTimeout(hide, REVEAL_MS);
  }, [ipc, name, channel, hide, isLocked]);

  const copy = useCallback(async () => {
    const mine = turn.current;
    setNote('');
    let reply: unknown = null;
    if (!(await isLocked())) {
      asking.current += 1;
      try {
        reply = await call(ipc, COPY_SAVED_CHANNEL, { slot: name, confirmed: true });
      } catch {
        reply = null;
      } finally {
        asking.current -= 1;
      }
    } else reply = { ok: false, code: 'locked' };
    if (!alive.current) return;
    const ok = Boolean(reply && typeof reply === 'object' && (reply as { ok?: unknown }).ok === true);
    if (codeOf(reply) === 'locked') {
      hide();
      return setNote(tx('keys.saved.locked'));
    }
    const { gate, code } = gateOf(reply);
    if (gate) {
      setProving(gate === 'prove');
      return setNote(reasonText(code));
    }
    if (codeOf(reply) === 'not_confirmed') return; // No in main's own dialog
    if (mine !== turn.current && !ok) return;
    setNote(ok ? sk('keys.saved.copied') : sk('keys.saved.copyFailed'));
  }, [ipc, name, hide, isLocked]);

  useEffect(() => {
    alive.current = true;
    const onHidden = () => {
      if (document.visibilityState === 'hidden') hide();
    };
    const onBlur = () => {
      if (asking.current === 0) hide();
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onHidden);
    const off = ipc.on('facelock:event', (event) => {
      if (event?.type === 'locked' || event?.status?.locked === true) hide();
    });
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onHidden);
      off();
      hide();
      alive.current = false;
    };
  }, [ipc, hide]);

  const proofDone = useCallback((proved: boolean) => {
    setProving(false);
    setNote(proved ? pt('people.provedTryAgain') : '');
  }, []);

  return { key, busy, confirming, note, ask, show, copy, hide, proving, proofDone, ipc };
}

/** The button, the confirm step, and the key itself while it is shown. Draws nothing for a row without a saved key. */
export function SavedKey({ reveal, label, available }: { reveal: SavedKeyReveal; label: string; available: boolean }) {
  if (!available) return null;
  const shown = reveal.key !== null;
  return (
    <>
      <button
        type="button"
        className="nx-btn nx-btn-small nx-btn-ghost"
        onClick={() => (shown || reveal.confirming ? reveal.hide() : reveal.ask())}
        disabled={reveal.busy}
        aria-pressed={shown}
        aria-expanded={reveal.confirming}
        aria-label={shown ? tx('keys.saved.hideFor', { name: label }) : sk('keys.saved.showAria', { name: label })}
      >
        {tx(shown ? 'keys.saved.hide' : 'keys.saved.show')}
      </button>
      {reveal.confirming && (
        <div className="nx-key-confirm" role="alertdialog" aria-label={sk('keys.saved.showAria', { name: label })} data-saved-confirm>
          <p className="nx-set-hint">{sk('keys.saved.confirm', { name: label })}</p>
          <button type="button" className="nx-btn nx-btn-small nx-btn-primary" onClick={() => void reveal.show()}>
            {sk('keys.saved.confirmYes')}
          </button>
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={reveal.hide}>
            {sk('keys.saved.cancel')}
          </button>
        </div>
      )}
      {shown && (
        <>
          <output className="nx-key-saved" data-saved-key aria-label={tx('keys.saved.label', { name: label })}>
            {reveal.key}
          </output>
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => void reveal.copy()} aria-label={sk('keys.saved.copyFor', { name: label })}>
            {sk('keys.saved.copy')}
          </button>
        </>
      )}
      {reveal.note && (
        <span className="nx-set-hint" role="status">
          {reveal.note}
        </span>
      )}
      {reveal.proving && <ProveHere ipc={reveal.ipc} onClose={reveal.proofDone} />}
    </>
  );
}
