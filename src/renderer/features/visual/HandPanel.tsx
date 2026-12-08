import { useEffect, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import '../../styles/visual-tools.css';

const tx = (key: string) => t(key as MessageKey);

/**
 * What the hand tracker sees, as the main process passes it on about 12 times a second
 * (`gesture:telemetry`, electron/services/gesture-control.js `sanitizeTelemetry`): 21 hand points
 * as x,y pairs (0–1 of the camera picture), never the picture itself.
 */
export interface HandTelemetry {
  mode: string;
  points: number[] | null;
  box: { x: number; y: number; w: number; h: number } | null;
  pinch: number;
  fps: number;
}

export function readTelemetry(v: unknown): HandTelemetry | null {
  if (!v || typeof v !== 'object') return null;
  const d = v as Partial<HandTelemetry>;
  const points = Array.isArray(d.points) && d.points.length === 42 && d.points.every((n) => typeof n === 'number' && Number.isFinite(n)) ? d.points : null;
  const b = d.box;
  const box = b && [b.x, b.y, b.w, b.h].every((n) => typeof n === 'number' && Number.isFinite(n)) ? b : null;
  return { mode: typeof d.mode === 'string' ? d.mode : 'none', points, box, pinch: typeof d.pinch === 'number' && Number.isFinite(d.pinch) ? Math.min(1, Math.max(0, d.pinch)) : 0, fps: typeof d.fps === 'number' && Number.isFinite(d.fps) ? Math.round(d.fps) : 0 };
}

/** With no reading for this long the last hand is not shown as if it were still there. */
export const TELEMETRY_STALE_MS = 2000;

/** `gesture:telemetry` is not in types/ipc.ts yet (request to its keeper is in the report). */
type TelemetryIpc = { on(channel: 'gesture:telemetry', cb: (payload: unknown) => void): () => void };

/** The newest reading while gesture control is on; null when off, or when readings stop. */
export function useHandTelemetry(ipc: IpcClient, on: boolean): HandTelemetry | null {
  const [reading, setReading] = useState<HandTelemetry | null>(null);
  useEffect(() => {
    if (!on) {
      setReading(null);
      return undefined;
    }
    let stale: ReturnType<typeof setTimeout> | null = null;
    const off = (ipc as unknown as TelemetryIpc).on('gesture:telemetry', (payload) => {
      setReading(readTelemetry(payload));
      if (stale) clearTimeout(stale);
      stale = setTimeout(() => setReading(null), TELEMETRY_STALE_MS);
    });
    return () => {
      off();
      if (stale) clearTimeout(stale);
    };
  }, [ipc, on]);
  return on ? reading : null;
}

/** The joints of a hand in the tracker's numbering: wrist 0, then four points per finger. */
const BONES: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];
const TIPS = new Set([4, 8, 12, 16, 20]);
const W = 400;
const H = 300;
const MODES = new Set(['none', 'arming', 'hover', 'press', 'right', 'scroll', 'wheel', 'volume']);

/**
 * The live hand: shown only while gesture control is on. It draws the points the tracker reports
 * and says so when there is no hand or no reading; it never draws a hand that was not reported.
 */
export function HandPanel({ ipc, on, starting, delegate }: { ipc: IpcClient; on: boolean; starting: boolean; delegate: string }) {
  const reading = useHandTelemetry(ipc, on);
  if (!on) return null;
  const p = reading?.points ?? null;
  const x = (i: number) => (p ? p[i * 2] * W : 0);
  const y = (i: number) => (p ? p[i * 2 + 1] * H : 0);
  const mode = reading && MODES.has(reading.mode) ? reading.mode : 'none';
  return (
    <div className="nx-hand" data-testid="hand-panel" data-mode={mode}>
      <div className="nx-hand-view">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={p ? tx('hand.seen') : tx('hand.none')}>
          {reading?.box && <rect className="nx-hand-box" x={reading.box.x * W} y={reading.box.y * H} width={reading.box.w * W} height={reading.box.h * H} />}
          {p && BONES.map(([a, b]) => <line key={`${a}-${b}`} className="nx-hand-bone" x1={x(a)} y1={y(a)} x2={x(b)} y2={y(b)} />)}
          {p && Array.from({ length: 21 }, (_, i) => <circle key={i} className="nx-hand-joint" data-tip={TIPS.has(i) ? 'true' : undefined} cx={x(i)} cy={y(i)} r={TIPS.has(i) ? 5 : 3.5} />)}
        </svg>
        {!p && <p className="nx-hand-empty">{starting ? t('gesture.starting') : reading ? tx('hand.none') : tx('hand.waiting')}</p>}
      </div>
      <dl className="nx-hand-facts">
        <div>
          <dt>{tx('hand.doing')}</dt>
          <dd>{reading ? tx(`hand.mode.${mode}`) : tx('hand.unavailable')}</dd>
        </div>
        <div>
          <dt>{tx('hand.pinch')}</dt>
          <dd>
            {reading ? (
              <span className="nx-hand-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(reading.pinch * 100)} aria-label={tx('hand.pinchHint')}>
                <i style={{ width: `${Math.round(reading.pinch * 100)}%` }} />
              </span>
            ) : (
              tx('hand.unavailable')
            )}
          </dd>
        </div>
        <div>
          <dt>{tx('hand.speed')}</dt>
          <dd>{reading ? `${reading.fps} fps${delegate ? ` · ${delegate}` : ''}` : tx('hand.unavailable')}</dd>
        </div>
      </dl>
      <p className="nx-set-hint nx-hand-note">{tx('hand.privacy')}</p>
    </div>
  );
}
