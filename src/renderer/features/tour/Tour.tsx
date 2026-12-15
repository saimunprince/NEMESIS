import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import type { MessageKey } from '../../i18n';

export interface TourStep {
  /** What to point at; none (or not on screen) = a card in the middle. */
  target?: string;
  title: MessageKey;
  body: MessageKey;
}

/** The places a new user needs: each is a real control on the home screen. */
export const TOUR_STEPS: readonly TourStep[] = [
  { target: '#nx-stage-state', title: 'tour.state', body: 'tour.stateBody' },
  { target: '.nx-omni', title: 'tour.bar', body: 'tour.barBody' },
  { target: '.nx-rb-mic', title: 'tour.mic', body: 'tour.micBody' },
  { target: '.nx-privacy', title: 'tour.privacy', body: 'tour.privacyBody' },
  { target: '.nx-topnav', title: 'tour.pages', body: 'tour.pagesBody' },
  { target: '[data-tour="launcher"]', title: 'tour.launcher', body: 'tour.launcherBody' },
  { target: '[data-tour="settings"]', title: 'tour.settings', body: 'tour.settingsBody' },
];

type Box = { top: number; left: number; width: number; height: number };

const PAD = 8;
const CARD_W = 340;

/** The ring round a control: a little larger than it, and never past the window's edge (where it would be cut off). */
export function spotBox(box: Box, view: { width: number; height: number }, pad = PAD): Box {
  const edge = 2;
  const left = Math.max(edge, box.left - pad);
  const top = Math.max(edge, box.top - pad);
  const right = Math.min(view.width - edge, box.left + box.width + pad);
  const bottom = Math.min(view.height - edge, box.top + box.height + pad);
  return { top, left, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/** Where the card goes: under the target when there is room, else above it, kept on screen. */
export function cardPlace(box: Box | null, view: { width: number; height: number }, cardHeight: number): { top: number; left: number } {
  if (!box) return { top: Math.max(16, (view.height - cardHeight) / 2), left: Math.max(16, (view.width - CARD_W) / 2) };
  const below = box.top + box.height + PAD + 12;
  const top = below + cardHeight <= view.height - 12 ? below : Math.max(12, box.top - PAD - 12 - cardHeight);
  const left = Math.min(Math.max(12, box.left + box.width / 2 - CARD_W / 2), Math.max(12, view.width - CARD_W - 12));
  return { top, left };
}

/** A short guided tour: one real control at a time, with a line about it. Escape or Skip ends it. */
export function Tour({ steps = TOUR_STEPS, onClose }: { steps?: readonly TourStep[]; onClose: () => void }) {
  const [at, setAt] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [cardHeight, setCardHeight] = useState(180);
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const step = steps[at];
  const last = at === steps.length - 1;

  useLayoutEffect(() => {
    const measure = () => {
      const el = step.target ? document.querySelector(step.target) : null;
      const r = el?.getBoundingClientRect();
      setBox(r && r.width > 0 && r.height > 0 ? { top: r.top, left: r.left, width: r.width, height: r.height } : null);
      if (card.current) setCardHeight(card.current.offsetHeight || 180);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [step]);

  useEffect(() => {
    next.current?.focus();
  }, [at]);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const shell = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Keys on a question from Jarvis are its own (Escape there answers Deny); only Tab is shared.
      if (e.key !== 'Tab' && e.target instanceof Element && e.target.closest('.nx-approve-stack')) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      // A question from Jarvis that arrives during the tour stays reachable by keyboard.
      const stops = [...(shell.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? []), ...document.querySelectorAll<HTMLElement>('.nx-approve-stack button:not(:disabled)')];
      if (!stops.length) return;
      const here = stops.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      stops[(here + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const place = cardPlace(box, { width: window.innerWidth, height: window.innerHeight }, cardHeight);

  return (
    <div
      className="nx-tour"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nx-tour-title"
      aria-describedby="nx-tour-body"
      ref={shell}
    >
      {box ? (
        <div className="nx-tour-spot" style={spotBox(box, { width: window.innerWidth, height: window.innerHeight })} aria-hidden="true" />
      ) : (
        <div className="nx-tour-dim" aria-hidden="true" />
      )}
      <div className="nx-tour-card" ref={card} style={{ top: place.top, left: place.left, width: CARD_W }}>
        <p className="nx-micro nx-tour-count">{t('tour.count', { n: at + 1, total: steps.length })}</p>
        <h2 id="nx-tour-title" className="nx-tour-title">
          {t(step.title)}
        </h2>
        <p id="nx-tour-body" className="nx-tour-body">
          {t(step.body)}
        </p>
        <div className="nx-tour-actions">
          <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" onClick={onClose}>
            {t('tour.skip')}
          </button>
          <span className="nx-tour-gap" />
          {at > 0 && (
            <button type="button" className="nx-btn nx-btn-small" onClick={() => setAt(at - 1)}>
              {t('tour.back')}
            </button>
          )}
          <button type="button" className="nx-btn nx-btn-primary nx-btn-small" ref={next} onClick={() => (last ? onClose() : setAt(at + 1))}>
            {last ? t('tour.done') : t('tour.next')}
          </button>
        </div>
      </div>
    </div>
  );
}
