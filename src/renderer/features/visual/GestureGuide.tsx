import { t, type MessageKey } from '../../i18n';
import '../../styles/visual-tools.css';

/** The guide's strings are added to the tables by their keeper; until then the key is not in the type. */
const tx = (key: string) => t(key as MessageKey);

// ── the hand drawings (this app's own: a palm and five straight fingers) ───

type FingerName = 'thumb' | 'index' | 'middle' | 'ring' | 'pinky';
type Pt = readonly [number, number];
const BASE: Record<FingerName, Pt> = { thumb: [16, 35], index: [18, 27], middle: [23, 25.5], ring: [28, 26.5], pinky: [32.5, 29] };
const UP: Record<FingerName, Pt> = { thumb: [6, 26], index: [15.5, 10], middle: [23, 7], ring: [30, 9.5], pinky: [37, 15] };
const FOLDED: Record<FingerName, Pt> = { thumb: [12, 31], index: [17.5, 23], middle: [23, 21.5], ring: [28.5, 22.5], pinky: [33.5, 25.5] };
const FINGERS: readonly FingerName[] = ['thumb', 'index', 'middle', 'ring', 'pinky'];

interface Pose {
  /** Fingers held out; the others are folded. */
  up: readonly FingerName[];
  /** Two fingers whose tips meet. */
  pinch?: readonly [FingerName, FingerName];
  /** Extra marks: arrows, a ring. */
  mark?: 'hold' | 'move' | 'updown' | 'wheel';
}

const PINCH_AT: Pt = [9.5, 19.5];

function HandDrawing({ pose }: { pose: Pose }) {
  const tip = (f: FingerName): Pt => (pose.pinch?.includes(f) ? PINCH_AT : pose.up.includes(f) ? UP[f] : FOLDED[f]);
  return (
    <svg className="nx-gg-hand" viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 30 Q16 26 20 26 L30 26 Q34 27 34 31 L33 38 Q32 43 27 43 L22 43 Q17 43 16 38 Z" />
      {FINGERS.map((f) => (
        <line key={f} x1={BASE[f][0]} y1={BASE[f][1]} x2={tip(f)[0]} y2={tip(f)[1]} />
      ))}
      {pose.pinch && <circle cx={PINCH_AT[0]} cy={PINCH_AT[1]} r="2.6" fill="currentColor" stroke="none" />}
      {pose.mark === 'hold' && <path d="M40 30 A17 17 0 0 0 41 20" strokeDasharray="2 3" />}
      {pose.mark === 'move' && <path d="M40 36 h6 M43.5 33.5 l2.5 2.5 l-2.5 2.5 M8 42 h-6 M4.5 39.5 l-2.5 2.5 l2.5 2.5" strokeWidth="1.6" />}
      {pose.mark === 'updown' && <path d="M42 14 v20 M39 17 l3 -3 l3 3 M39 31 l3 3 l3 -3" strokeWidth="1.6" />}
      {pose.mark === 'wheel' && (
        <g strokeWidth="1.6">
          <circle cx="40" cy="12" r="6" />
          <path d="M40 6 v12 M34 12 h12" />
        </g>
      )}
    </svg>
  );
}

const ALL: readonly FingerName[] = FINGERS;
const GESTURES: readonly { id: string; pose: Pose }[] = [
  { id: 'take', pose: { up: ALL, mark: 'hold' } },
  { id: 'move', pose: { up: ALL, mark: 'move' } },
  { id: 'click', pose: { up: ['middle', 'ring', 'pinky'], pinch: ['thumb', 'index'] } },
  { id: 'right', pose: { up: ['index', 'ring', 'pinky'], pinch: ['thumb', 'middle'] } },
  { id: 'scroll', pose: { up: [], mark: 'updown' } },
  { id: 'wheel', pose: { up: ['index', 'middle'], mark: 'wheel' } },
];

/** The command wheel's actions, clockwise from the top (the main process runs them: gesture-control.js). */
export const WHEEL_ACTIONS = ['jarvis', 'taskview', 'forward', 'volume', 'desktop', 'screenshot', 'back', 'playpause'] as const;

/**
 * How gesture control is used: the six hand shapes and what the command wheel offers. It only
 * explains; the switch that starts the camera is beside it, never in here.
 */
export function GestureGuide({ children }: { children?: React.ReactNode }) {
  return (
    <div className="nx-gg" data-testid="gesture-guide">
      <h3 className="nx-micro nx-gg-title">{tx('gguide.title')}</h3>
      {children}
      <ul className="nx-gg-cards">
        {GESTURES.map((g) => (
          <li key={g.id} className="nx-gg-card">
            <HandDrawing pose={g.pose} />
            <span className="nx-gg-text">
              <strong>{tx(`gguide.${g.id}`)}</strong>
              <span>{tx(`gguide.${g.id}How`)}</span>
            </span>
          </li>
        ))}
      </ul>
      <div className="nx-gg-wheel">
        <span className="nx-micro" id="nx-gg-wheel-label">
          {tx('gguide.wheelList')}
        </span>
        <ol aria-labelledby="nx-gg-wheel-label">
          {WHEEL_ACTIONS.map((id) => (
            <li key={id} className="nx-chip nx-gg-pill">
              {tx(`gguide.w.${id}`)}
            </li>
          ))}
        </ol>
      </div>
      <p className="nx-set-hint nx-gg-foot">
        {tx('gguide.letGo')} {t('gesture.safety')}
      </p>
    </div>
  );
}
