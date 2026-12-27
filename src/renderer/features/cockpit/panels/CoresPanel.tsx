/**
 * Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License,
 * Copyright (c) 2026 the ITACHI project: the field's measures and view are those of `CoresPanel`
 * in `src/Itachi.Spatial/Hud.cs`.
 */
import type { IpcClient } from '../../../services/ipc';
import { useSystemReadings } from '../../../services/systemReadings';
import { language } from '../../../i18n';
import { motionOn } from '../../../services/motionKit';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { boxFaces, floorGrid, hologram } from '../holo';
import { ck } from '../strings';
import type { Slot } from './slot';

/** ITACHI's measures: the panel, the field's width, the step into the depth, how many moments it keeps. */
export const CORES_W = 360;
export const CORES_H = 306;
const FIELD = 216;
const STEP = 9.6;
export const DEEP = 15;
/** Above this load a bar is amber. */
export const HOT_ABOVE = 90;

export interface Bar {
  key: string;
  front: string;
  side: string;
  top: string;
  /** 0 (oldest sample) to 1 (newest). */
  near: number;
  /** Load 0 to 1. */
  load: number;
  hot: boolean;
}

const viewFor = (sway: number) => hologram(-0.52 + sway, 0.46, [CORES_W / 2 + 2, 200]);

/**
 * The field of bars (plan row U39): across are the cores, height is how hard each works, depth is
 * the last moments (the newest in front). `history` is oldest first. Bars come out back to front.
 */
export function coreBars(history: (number | null)[][], sway = 0): Bar[] {
  const rows = history.slice(-(DEEP + 1));
  const depth = rows.length;
  const n = rows.reduce((m, row) => Math.max(m, row.length), 0);
  if (!depth || !n) return [];
  const view = viewFor(sway);
  const cell = FIELD / Math.max(n, 8);
  const wx = n * cell;
  const wz = DEEP * STEP;
  const bars: Bar[] = [];
  for (let j = 0; j < depth; j += 1) {
    const k = depth - 1 - j; // 0 is the newest
    const z = -wz / 2 + (k + 0.5) * STEP;
    for (let i = 0; i < n; i += 1) {
      const value = rows[j][i];
      if (value == null) continue;
      const load = Math.max(0, Math.min(100, value)) / 100;
      bars.push({
        key: `${j}:${i}`,
        near: depth > 1 ? j / (depth - 1) : 1,
        load,
        hot: value > HOT_ABOVE,
        ...boxFaces(view, (i + 0.5) * cell - wx / 2, z, cell * 0.66, 3 + 132 * load, 5.5),
      });
    }
  }
  return bars;
}

/** The floor the field stands on. */
export function coreFloor(depth: number, cores = 8, sway = 0): string {
  if (depth < 1) return '';
  const cell = FIELD / Math.max(cores, 8);
  return floorGrid(viewFor(sway), cores * cell + 26, DEEP * STEP + 26, cores + 2, DEEP + 1);
}

export function CoresPanel({ ipc, ...slot }: Slot & { ipc: IpcClient }) {
  const { readings, coreHistory, error } = useSystemReadings(ipc);
  const title = ck('coresTitle');
  const cores = readings?.cpu.cores?.length ?? 0;
  // The field turns a little with each new reading (ITACHI turns it all the time; here it moves when the numbers do).
  const sway = motionOn() && readings ? 0.16 * Math.sin(readings.at / 6500) : 0;
  const bars = coreBars(coreHistory, sway);
  return (
    <Panel title={title} note={cores ? ck('threads', { n: cores }) : undefined} closeLabel={ck('close', { title })} lang={language()} {...slot}>
      {!bars.length ? (
        <p {...arrive(0.14, 'ck-empty')}>{error ? ck('coreSilent') : ck('noReading')}</p>
      ) : (
        <>
          <svg {...arrive(0.16, 'ck-cores')} viewBox={`0 0 ${CORES_W} ${CORES_H}`} role="img" aria-label={`${title}: ${ck('threads', { n: cores })}`}>
            <path className="ck-cores-floor" d={coreFloor(coreHistory.length, cores, sway)} />
            {bars.map((b) => (
              <g key={b.key} data-hot={b.hot ? 'true' : undefined} style={{ opacity: (0.25 + 0.75 * b.near).toFixed(2), ['--ck-load' as string]: b.load.toFixed(2) }}>
                <polygon className="ck-bar-side" points={b.side} />
                <polygon className="ck-bar-front" points={b.front} />
                <polygon className="ck-bar-top" points={b.top} />
              </g>
            ))}
          </svg>
          <p {...arrive(0.3, 'ck-hint ck-cores-hint')}>{ck('coresHint')}</p>
        </>
      )}
    </Panel>
  );
}
