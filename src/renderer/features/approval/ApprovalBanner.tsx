import { useCallback, useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { t } from '../../i18n';
import { Icon } from '../../components/Icon';
import { tabFromApprovals } from '../../components/focusTrap';
import { addAsk, dropAsk, expired, readAsk, secondsLeft, type OpenAsk } from './logic';
import '../../styles/mail-calendar.css';
import { useBrowserOverlay } from '../../services/browser/overlay';

/**
 * The engine's questions before an irreversible action, one card each at the top of the window.
 * Approve or Deny; when the time runs out the answer is Deny. A question answered elsewhere (or
 * dropped by the engine) closes here too.
 *
 * Keyboard and screen reader: each card is an alert dialog that takes the focus (on Deny) when it
 * comes, so it is read out at once. Escape answers Deny. When the last card goes, the focus goes
 * back to what had it before the first one came (or to the next card), and Tab from the cards
 * goes back into the page open under them.
 */
const realNow = () => Date.now();

export function ApprovalBanner({ ipc, now = realNow, onCount }: { ipc: IpcClient; now?: () => number; onCount?: (open: number) => void }) {
  const [asks, setAsks] = useState<OpenAsk[]>([]);
  // The approval question must never sit under the browser page (a native view).
  useBrowserOverlay(asks.length > 0, 'approval');
  const [, tick] = useState(0);
  const answered = useRef(new Set<string>());
  const stack = useRef<HTMLDivElement>(null);
  /** What had the focus before the first open card took it. */
  const opener = useRef<Element | null>(null);

  const answer = useCallback(
    (id: string, approved: boolean) => {
      if (answered.current.has(id)) return;
      answered.current.add(id);
      setAsks((list) => dropAsk(list, id));
      void ipc.invoke('voice-beta:approve-answer', { id, approved });
    },
    [ipc],
  );

  useEffect(() => {
    const offAsk = ipc.on('voice-beta:approve', (raw) => {
      const ask = readAsk(raw, now());
      if (!ask) return;
      if (!opener.current && !stack.current) opener.current = document.activeElement;
      answered.current.delete(ask.id);
      setAsks((list) => addAsk(list, ask));
    });
    const offClosed = ipc.on('voice-beta:approve-closed', (info) => {
      const id = typeof info.id === 'string' ? info.id : null;
      setAsks((list) => dropAsk(list, id));
    });
    return () => {
      offAsk();
      offClosed();
    };
  }, [ipc, now]);

  // One clock for all cards: redraw the seconds, and deny whatever ran out.
  useEffect(() => {
    if (!asks.length) return;
    const timer = setInterval(() => {
      for (const ask of expired(asks, now())) answer(ask.id, false);
      tick((n) => n + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [asks, answer, now]);

  // A card answered or closed under the focus: the focus goes to the next card, or, after the
  // last one, back to where it was; never left on nothing (where Escape and Tab reach nothing).
  useEffect(() => {
    const active = document.activeElement;
    const lost = !active || active === document.body;
    if (asks.length) {
      if (lost) stack.current?.querySelector<HTMLElement>('button')?.focus();
      return;
    }
    const back = opener.current as HTMLElement | null;
    opener.current = null;
    if (lost && back && back !== document.body && back.isConnected) back.focus();
  }, [asks]);

  // The core and the command centre show that a question is waiting.
  useEffect(() => {
    onCount?.(asks.length);
  }, [asks.length, onCount]);

  if (!asks.length) return null;
  return (
    <div className="nx-approve-stack" ref={stack} onKeyDown={(e) => tabFromApprovals(e, stack.current)}>
      {asks.map((ask) => (
        <ApprovalCard key={ask.id} ask={ask} left={secondsLeft(ask, now())} onAnswer={(ok) => answer(ask.id, ok)} />
      ))}
    </div>
  );
}

function ApprovalCard({ ask, left, onAnswer }: { ask: OpenAsk; left: number; onAnswer: (approved: boolean) => void }) {
  const deny = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    deny.current?.focus();
  }, []);
  const titleId = `nx-approve-${ask.id}`;
  return (
    <div
      className="nx-approve"
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={`${titleId}-text`}
      onKeyDown={(e) => {
        // Escape is the safe answer, the same as letting the time run out.
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        onAnswer(false);
      }}
    >
      <div className="nx-approve-head">
        <Icon name="alert" size={16} />
        <h2 id={titleId} className="nx-micro nx-approve-title">
          {t('approve.title')}
        </h2>
        <span className="nx-approve-left">
          {/* A name on a plain span is not read by every screen reader: the words are, when it is reached. */}
          <span aria-hidden="true">{t('approve.left', { n: left })}</span>
          <span className="nx-visually-hidden">{t('approve.leftLabel', { n: left })}</span>
        </span>
      </div>
      <p id={`${titleId}-text`} className="nx-approve-text">
        {ask.summary}
      </p>
      {ask.detail && (
        <pre className="nx-approve-detail" tabIndex={0}>
          {ask.detail}
        </pre>
      )}
      <p className="nx-approve-hint">{t('approve.hint')}</p>
      <div className="nx-approve-actions">
        <button type="button" ref={deny} className="nx-btn" onClick={() => onAnswer(false)}>
          {t('approve.deny')}
        </button>
        <button type="button" className="nx-btn nx-btn-warn" onClick={() => onAnswer(true)}>
          {t('approve.approve')}
        </button>
      </div>
    </div>
  );
}
