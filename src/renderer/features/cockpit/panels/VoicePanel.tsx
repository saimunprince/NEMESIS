import { useEffect, useRef, useState } from 'react';
import { language } from '../../../i18n';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { motionOn } from '../../../services/motionKit';
import { ck } from '../strings';
import type { Slot } from './slot';

/** How many moments of sound the bars keep. */
export const VOICE_BARS = 56;
const SAMPLE_MS = 50;

interface Props extends Slot {
  /** The state word, already in the user's language ("Listening", "Thinking"). */
  state: string;
  /** True exactly while the microphone stream is open. */
  micOpen: boolean;
  /** The live level, 0 to 1 (microphone or voice, whichever is sounding). Read only while `live`. */
  level?: () => number;
  /** Something is really sounding: the bars run. Otherwise they rest and nothing is sampled. */
  live: boolean;
  /** The speech engine in use, and why it is not the first choice (when it is not). */
  engine?: string;
  fallback?: string;
  hint?: string;
  /** An id for the state line (the app tour points at it). */
  stateId?: string;
}

/** Voice (plan row U41): microphone ring, mirrored bars of the real level history, state, engine, hint. */
export function VoicePanel({ state, micOpen, level, live, engine, fallback, hint, stateId, ...slot }: Props) {
  const title = ck('voiceTitle');
  const [bars, setBars] = useState<number[]>(() => new Array(VOICE_BARS).fill(0));
  const levelRef = useRef(level);
  levelRef.current = level;

  useEffect(() => {
    if (!live) {
      setBars((b) => (b.some((v) => v > 0) ? new Array(VOICE_BARS).fill(0) : b));
      return;
    }
    const timer = setInterval(() => {
      const v = Math.max(0, Math.min(1, levelRef.current?.() ?? 0));
      setBars((b) => [v, ...b.slice(0, VOICE_BARS - 1)]);
    }, motionOn() ? SAMPLE_MS : SAMPLE_MS * 5);
    return () => clearInterval(timer);
  }, [live]);

  return (
    <Panel title={title} closeLabel={ck('close', { title })} lang={language()} {...slot}>
      <div className="ck-voice">
        <div {...arrive(0.14, 'ck-voice-mic')} data-open={micOpen ? 'true' : undefined} role="img" aria-label={micOpen ? ck('micOpen') : ck('micClosed')}>
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M10 2.5a2.6 2.6 0 0 0-2.6 2.6v4.6a2.6 2.6 0 0 0 5.2 0V5.1A2.6 2.6 0 0 0 10 2.5ZM5 9.5a5 5 0 0 0 10 0M10 14.5v3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </div>
        <div {...arrive(0.2, 'ck-voice-bars')} aria-hidden="true">
          {/* The newest sound is in the middle and runs out to both sides, as in ITACHI. */}
          {bars.map((_, i) => {
            const v = bars[Math.min(VOICE_BARS - 1, Math.abs(i - VOICE_BARS / 2) * 2)];
            return <i key={i} style={{ height: `${4 + v * 96}%` }} />;
          })}
        </div>
      </div>
      <p id={stateId} {...arrive(0.26, 'ck-voice-state')}>
        {state}
      </p>
      {engine && <p {...arrive(0.32, 'ck-hint')}>{ck('engine', { name: engine })}{fallback ? ` (${fallback})` : ''}</p>}
      {hint && <p {...arrive(0.38, 'ck-hint')}>{hint}</p>}
    </Panel>
  );
}
