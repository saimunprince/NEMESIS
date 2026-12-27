import type { IpcClient } from '../../../services/ipc';
import { useSystemReadings } from '../../../services/systemReadings';
import { language } from '../../../i18n';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { ck } from '../strings';
import type { Slot } from './slot';

const W = 270;
const H = 150;

/** One bar of the field, as the three faces that can be seen, back to front. */
export interface Bar {
  key: string;
  front: string;
  side: string;
  top: string;
  /** 0 (oldest sample) to 1 (newest). */
  near: number;
}

/**
 * The field of bars (plan row U39): one column per core across, the last samples in depth (newest
 * in front), height is load. A plain oblique drawing, so it is sharp at any size.
 */
export function coreBars(history: (number | null)[][], width = W, height = H): Bar[] {
  const depth = history.length;
  const cores = history.reduce((n, row) => Math.max(n, row.length), 0);
  if (!depth || !cores) return [];
  const dx = 5.2; // how far one step into the depth moves a bar right and up
  const dy = 3.4;
  const floorY = height - 8;
  const span = width - 16 - dx * (depth - 1);
  const pitch = span / cores;
  const bw = Math.max(2, pitch * 0.62);
  const maxH = floorY - dy * (depth - 1) - 14;
  const bars: Bar[] = [];
  const p = (x: number, y: number) => `${x.toFixed(1)},${y.toFixed(1)}`;
  // Oldest (farthest) first, so nearer bars are drawn over them.
  for (let j = 0; j < depth; j += 1) {
    const back = depth - 1 - j;
    for (let i = 0; i < cores; i += 1) {
      const load = history[j][i];
      if (load == null) continue;
      const h = 2 + (Math.max(0, Math.min(100, load)) / 100) * maxH;
      const x = 8 + i * pitch + back * dx;
      const y = floorY - back * dy;
      bars.push({
        key: `${j}:${i}`,
        near: depth > 1 ? j / (depth - 1) : 1,
        front: [p(x, y), p(x + bw, y), p(x + bw, y - h), p(x, y - h)].join(' '),
        side: [p(x + bw, y), p(x + bw + dx * 0.8, y - dy * 0.8), p(x + bw + dx * 0.8, y - h - dy * 0.8), p(x + bw, y - h)].join(' '),
        top: [p(x, y - h), p(x + bw, y - h), p(x + bw + dx * 0.8, y - h - dy * 0.8), p(x + dx * 0.8, y - h - dy * 0.8)].join(' '),
      });
    }
  }
  return bars;
}

export function CoresPanel({ ipc, ...slot }: Slot & { ipc: IpcClient }) {
  const { readings, coreHistory, error } = useSystemReadings(ipc);
  const title = ck('coresTitle');
  const cores = readings?.cpu.cores?.length ?? 0;
  const bars = coreBars(coreHistory);
  return (
    <Panel title={title} note={cores ? ck('threads', { n: cores }) : undefined} closeLabel={ck('close', { title })} lang={language()} {...slot}>
      {!bars.length ? (
        <p {...arrive(0.14, 'ck-empty')}>{error ? ck('coreSilent') : ck('noReading')}</p>
      ) : (
        <>
          <svg {...arrive(0.16, 'ck-cores')} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}: ${ck('threads', { n: cores })}`}>
            <g className="ck-cores-sway">
              {bars.map((b) => (
                <g key={b.key} opacity={0.25 + 0.75 * b.near}>
                  <polygon className="ck-bar-side" points={b.side} />
                  <polygon className="ck-bar-front" points={b.front} />
                  <polygon className="ck-bar-top" points={b.top} />
                </g>
              ))}
            </g>
          </svg>
          <p {...arrive(0.3, 'ck-hint')}>{ck('coresHint')}</p>
        </>
      )}
    </Panel>
  );
}
