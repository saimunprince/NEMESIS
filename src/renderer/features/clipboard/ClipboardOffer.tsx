import { useCallback, useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../components/Icon';
import { dismissKind, isSilenced } from '../../services/proactive';

/**
 * Clipboard quick actions (opt-in, Settings → Safety): when main offers newly copied text, a small
 * card at the bottom right offers Summarise / Translate / Explain / Fix writing. The text stays in
 * memory only and goes to the user's AI only on a click. Untouched, the card goes away by itself.
 * Closing an untouched offer with × counts as "not now" (nudge learning, kind 'clipboard'): after three
 * in a week the offers stay away for 14 days (Settings → Notifications → Allow again).
 */
export const AUTO_HIDE_MS = 12_000;
const ACTIONS: readonly { id: string; label: MessageKey }[] = [
  { id: 'summarise', label: 'clip.summarise' },
  { id: 'translate', label: 'clip.translate' },
  { id: 'explain', label: 'clip.explain' },
  { id: 'fix', label: 'clip.fix' },
];

type View =
  | { kind: 'closed' }
  | { kind: 'offer'; text: string }
  | { kind: 'working'; text: string; action: string }
  | { kind: 'answer'; text: string; action: string; answer: string; direction?: string; copied?: 'yes' | 'no' }
  | { kind: 'error'; text: string; action: string; message: string };

export function ClipboardOffer({ ipc }: { ipc: IpcClient }) {
  const [view, setView] = useState<View>({ kind: 'closed' });
  const viewRef = useRef(view);
  viewRef.current = view;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ticket = useRef(0);
  const card = useRef<HTMLDivElement>(null);
  const out = useRef<HTMLDivElement>(null);
  /** The focus was in the card when its buttons were replaced (an action pressed by keyboard). */
  const keep = useRef(false);

  const stopTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const close = useCallback(() => {
    ticket.current += 1;
    stopTimer();
    setView({ kind: 'closed' });
  }, []);

  /** The offer's own clock: (re)started when it appears and when the pointer or focus leaves it. */
  const startTimer = useCallback(() => {
    stopTimer();
    const mine = ticket.current;
    timer.current = setTimeout(() => {
      if (ticket.current === mine) close();
    }, AUTO_HIDE_MS);
  }, [close]);

  useEffect(
    () =>
      ipc.on('clipboard-actions:offer', (payload) => {
        const text = typeof payload.text === 'string' ? payload.text : '';
        if (!text) return;
        // A running action or an answer on screen is not replaced by a new copy.
        const now = viewRef.current.kind;
        if (now === 'working' || now === 'answer' || now === 'error') return;
        if (now === 'offer' && !timer.current) return; // touched: the user is looking at it
        if (isSilenced('clipboard')) return; // turned down three times this week
        ticket.current += 1;
        setView({ kind: 'offer', text });
        startTimer();
      }),
    [ipc, startTimer],
  );

  useEffect(() => () => stopTimer(), []);

  const run = async (action: string, text: string) => {
    keep.current = Boolean(card.current?.contains(document.activeElement));
    stopTimer();
    ticket.current += 1;
    const mine = ticket.current;
    setView({ kind: 'working', text, action });
    const res = await ipc.invoke('clipboard-actions:run', { action, text });
    if (ticket.current !== mine) return;
    if (res && res.ok && res.text) setView({ kind: 'answer', text, action, answer: res.text, direction: res.direction });
    else setView({ kind: 'error', text, action, message: res?.message || t('clip.failed') });
  };

  const copy = async () => {
    const v = viewRef.current;
    if (v.kind !== 'answer') return;
    const res = await ipc.invoke('clipboard-actions:copy', { text: v.answer });
    const ok = Boolean(res && (res.success === true || res.ok === true));
    setView({ ...v, copied: ok ? 'yes' : 'no' });
  };

  // The button pressed goes away (Working…, then the answer): the focus stays in the card, and the
  // answer takes it, so a screen reader reads it out and Escape still closes the card. An offer
  // that comes by itself never takes the focus.
  useEffect(() => {
    if (!keep.current) return;
    const active = document.activeElement;
    if (view.kind === 'answer') out.current?.focus();
    else if (!active || active === document.body) card.current?.focus();
    if (view.kind !== 'working') keep.current = false;
  }, [view.kind]);

  // Only an untouched offer goes away by itself; an answer stays until closed.
  const resume = () => {
    if (viewRef.current.kind === 'offer') startTimer();
  };

  if (view.kind === 'closed') return null;
  const label = (id: string) => t(ACTIONS.find((a) => a.id === id)?.label ?? 'clip.title');
  const title =
    view.kind === 'offer'
      ? t('clip.title')
      : view.kind === 'answer' && view.action === 'translate' && view.direction
        ? `${label(view.action)} · ${view.direction === 'bn-en' ? t('clip.bnToEn') : t('clip.enToBn')}`
        : label(view.action);

  return (
    <div
      className="nx-clip"
      ref={card}
      tabIndex={-1}
      role="dialog"
      aria-label={t('clip.label')}
      onMouseEnter={stopTimer}
      onFocus={stopTimer}
      onMouseLeave={(e) => {
        if (!e.currentTarget.contains(document.activeElement)) resume();
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) resume();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') close();
      }}
    >
      <div className="nx-clip-head">
        <h2 className="nx-micro nx-clip-title">{title}</h2>
        <button
          type="button"
          className="nx-icon-btn nx-icon-btn-small"
          onClick={() => {
            if (viewRef.current.kind === 'offer') void dismissKind(ipc, 'clipboard').catch(() => undefined);
            close();
          }}
          aria-label={t('common.close')}
          title={t('common.close')}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      {view.kind === 'offer' && (
        <>
          <p className="nx-clip-peek">{view.text.length > 160 ? `${view.text.slice(0, 160)}…` : view.text}</p>
          <div className="nx-clip-row">
            {ACTIONS.map((a) => (
              <button key={a.id} type="button" className="nx-btn nx-btn-small" onClick={() => void run(a.id, view.text)}>
                {t(a.label)}
              </button>
            ))}
          </div>
        </>
      )}
      {view.kind === 'working' && (
        <p className="nx-clip-wait" role="status">
          <span className="nx-spinner" aria-hidden="true" /> {t('clip.working')}
        </p>
      )}
      {view.kind === 'answer' && (
        <>
          <div className="nx-clip-out" ref={out} tabIndex={-1}>
            {view.answer}
          </div>
          <div className="nx-clip-row">
            <button type="button" className="nx-btn nx-btn-small nx-btn-primary" onClick={() => void copy()}>
              {view.copied === 'yes' ? t('clip.copied') : view.copied === 'no' ? t('clip.copyFailed') : t('clip.copy')}
            </button>
            <button type="button" className="nx-btn nx-btn-small" onClick={close}>
              {t('common.close')}
            </button>
          </div>
        </>
      )}
      {view.kind === 'error' && (
        <>
          <p className="nx-clip-err" role="alert">
            {view.message}
          </p>
          <div className="nx-clip-row">
            <button type="button" className="nx-btn nx-btn-small nx-btn-primary" onClick={() => void run(view.action, view.text)}>
              {t('common.tryAgain')}
            </button>
            <button type="button" className="nx-btn nx-btn-small" onClick={close}>
              {t('common.close')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
