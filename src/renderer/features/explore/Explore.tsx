import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { language, t } from '../../i18n';
import type { MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { CharacterPayload } from '../../types/ipc';
import { currentCharacter } from '../../services/persona';
import { reducedMotion } from '../../services/motion';
import { cardPlace, spotBox } from '../tour/Tour';
import { CHAPTERS, EXPLORE_STEPS, chapterStart, clipUrl, readingMs, voiceFor, type ExploreStep } from './script';
import { createClipPlayer, type ClipPlayer } from './narrator';
import { useFocusRescue } from '../../components/focusTrap';
import '../../styles/explore.css';

/** The tour's strings are added to the tables by their keeper; until then the key is not in the type. */
export const tx = (key: string, vars?: Record<string, string | number>) => t(key as MessageKey, vars);

type Box = { top: number; left: number; width: number; height: number };

const PAD = 8;
const CARD_W = 340;
/** A breath between a spoken line and the next stop. */
const GAP_MS = 900;

export interface ExploreProps {
  ipc: IpcClient;
  onClose: () => void;
  /** A voice conversation is open: the tour stays silent so it does not talk over it. */
  conversationLive?: boolean;
  steps?: readonly ExploreStep[];
  /** Move on by itself after each stop. Off by default when the user asked for less motion. */
  autoPlay?: boolean;
  /** Tests hand in a stand-in. */
  player?: ClipPlayer;
}

/**
 * Explore: a tour of the whole interface in six chapters, told by the chosen character. Each stop
 * rings a real control. It moves on by itself (Pause holds it), and Back, Next, the chapter
 * buttons, the arrow keys and Escape all work at any time.
 */
export function Explore({ ipc, onClose, conversationLive = false, steps = EXPLORE_STEPS, autoPlay, player }: ExploreProps) {
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(() => !(autoPlay ?? !reducedMotion()));
  const [who, setWho] = useState<CharacterPayload | null>(null);
  const [sound, setSound] = useState(true);
  const [failed, setFailed] = useState(false);
  const [box, setBox] = useState<Box | null>(null);
  const [cardHeight, setCardHeight] = useState(240);
  const shell = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const clips = useMemo(() => player ?? createClipPlayer(), [player]);
  // Where a held line belongs, and which stop's line has already been said.
  const heldAt = useRef(-1);
  const saidAt = useRef(-1);

  const step = steps[at];
  const last = at === steps.length - 1;
  const chapterNo = CHAPTERS.indexOf(step.chapter) + 1;
  const name = who?.name.trim() ?? '';
  const title = step.id === 'intro' ? (name ? tx('explore.s.intro.t', { name }) : tx('explore.s.intro.tNoName')) : tx(`explore.s.${step.id}.t`);
  const body = tx(`explore.s.${step.id}.b`);

  // Who is telling the tour: the character chosen for conversations.
  useEffect(() => {
    let live = true;
    void currentCharacter(ipc).then((c) => live && setWho(c));
    return () => {
      live = false;
    };
  }, [ipc]);

  const reason = failed ? 'failed' : voiceFor(who?.id ?? null, language(), conversationLive);
  const speak = reason === 'ok' && sound && Boolean(step.clip);

  // One stop: say its line (or leave time to read it), then move on.
  useEffect(() => {
    if (!who || paused) return undefined;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const after = (ms: number) => {
      timer = setTimeout(() => {
        if (live && at < steps.length - 1) setAt(at + 1);
      }, ms);
    };
    const onEnd = () => {
      saidAt.current = at;
      if (live) after(GAP_MS);
    };
    const onFail = () => {
      if (live) setFailed(true);
    };
    if (!speak) {
      clips.stop();
      after(readingMs(`${title} ${body}`));
    } else if (saidAt.current === at) after(GAP_MS);
    else if (!(heldAt.current === at && clips.resume(onEnd, onFail))) clips.play(clipUrl(who.id, step.clip!), onEnd, onFail);
    heldAt.current = -1;
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [at, paused, speak, who, clips, steps.length, step.clip, title, body]);

  useEffect(() => () => clips.stop(), [clips]);

  const go = (to: number) => {
    const next = Math.min(steps.length - 1, Math.max(0, to));
    if (next === at) return;
    clips.stop();
    saidAt.current = -1;
    setAt(next);
  };
  const togglePause = () => {
    if (!paused) {
      clips.pause();
      heldAt.current = at;
    }
    setPaused(!paused);
  };

  // Ring the control this stop is about; no such control on screen = the card sits in the middle.
  useLayoutEffect(() => {
    const measure = () => {
      const el = step.target ? document.querySelector(step.target) : null;
      const r = el?.getBoundingClientRect();
      setBox(r && r.width > 0 && r.height > 0 ? { top: r.top, left: r.left, width: r.width, height: r.height } : null);
      if (card.current) setCardHeight(card.current.offsetHeight || 240);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [step, reason]);

  // Back on the first stop is turned off and Pause goes away on the last: if it held the focus,
  // the focus goes to the tour itself instead of falling out of it.
  useFocusRescue(shell);

  // Focus comes into the card, and goes back where it was when the tour ends.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    nextButton.current?.focus();
    return () => before?.focus?.();
  }, []);

  const keys = useRef({ go, onClose, at });
  keys.current = { go, onClose, at };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      // Keys on a question from Jarvis are its own (Escape there answers Deny); only Tab is shared.
      if (e.key !== 'Tab' && e.target instanceof Element && e.target.closest('.nx-approve-stack')) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        keys.current.onClose();
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        keys.current.go(keys.current.at + (e.key === 'ArrowRight' ? 1 : -1));
        return;
      }
      if (e.key !== 'Tab') return;
      // Tab stays in the card. A question from Jarvis that arrives during the tour stays reachable.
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
    <div className="nx-explore" role="dialog" aria-modal="true" aria-labelledby="nx-explore-title" aria-describedby="nx-explore-body" ref={shell} tabIndex={-1}>
      {box ? (
        <div className="nx-explore-spot" style={spotBox(box, { width: window.innerWidth, height: window.innerHeight }, PAD)} aria-hidden="true" />
      ) : (
        <div className="nx-explore-dim" aria-hidden="true" />
      )}
      <div className="nx-explore-card" ref={card} style={{ top: place.top, left: place.left, width: CARD_W }}>
        <div className="nx-explore-head">
          <span className="nx-explore-who" data-speaking={speak && !paused ? 'true' : undefined}>
            <span className="nx-explore-dot" aria-hidden="true" />
            {name || tx('explore.label')}
          </span>
          <nav className="nx-explore-chapters" aria-label={tx('explore.chapters')}>
            {CHAPTERS.map((id, i) => {
              const label = tx('explore.chapterN', { n: i + 1, name: tx(`explore.ch.${id}`) });
              return (
                <button key={id} type="button" className="nx-explore-chapter" aria-label={label} title={label} aria-current={id === step.chapter ? 'step' : undefined} onClick={() => go(chapterStart(steps, id))}>
                  {i + 1}
                </button>
              );
            })}
          </nav>
        </div>
        <p className="nx-micro nx-explore-count">
          {tx('explore.chapterN', { n: chapterNo, name: tx(`explore.ch.${step.chapter}`) })} · {t('tour.count', { n: at + 1, total: steps.length })}
        </p>
        <div aria-live="polite">
          <h2 id="nx-explore-title" className="nx-explore-title">
            {title}
          </h2>
          <p id="nx-explore-body" className="nx-explore-body">
            {body}
          </p>
        </div>
        <p className="nx-explore-voice">
          {reason === 'ok' ? (
            <button
              type="button"
              className="nx-explore-sound"
              aria-pressed={sound}
              onClick={() => {
                if (sound) clips.stop();
                setSound(!sound);
              }}
            >
              {sound ? tx('explore.voiceOn') : tx('explore.voiceOff')}
            </button>
          ) : (
            who && <span>{tx(`explore.textOnly.${reason}`)}</span>
          )}
        </p>
        <div className="nx-explore-actions">
          <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" onClick={onClose}>
            {tx('explore.skip')}
          </button>
          <span className="nx-explore-gap" />
          <button type="button" className="nx-btn nx-btn-small" onClick={() => go(at - 1)} disabled={at === 0}>
            {t('tour.back')}
          </button>
          {!last && (
            <button type="button" className="nx-btn nx-btn-small" aria-pressed={paused} onClick={togglePause}>
              {paused ? tx('explore.play') : tx('explore.pause')}
            </button>
          )}
          <button type="button" className="nx-btn nx-btn-primary nx-btn-small" ref={nextButton} onClick={() => (last ? onClose() : go(at + 1))}>
            {last ? t('tour.done') : t('tour.next')}
          </button>
        </div>
      </div>
    </div>
  );
}
