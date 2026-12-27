/**
 * Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License,
 * Copyright (c) 2026 the ITACHI project: the columns' measures and view are those of `DrivesPanel`
 * in `src/Itachi.Spatial/Hud.cs`.
 */
import type { IpcClient } from '../../../services/ipc';
import { useSystemDrives } from '../../../services/systemReadings';
import { language } from '../../../i18n';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { boxFaces, floorGrid, hologram } from '../holo';
import { ck, size } from '../strings';
import type { Slot } from './slot';

/** Above this used share a drive needs attention (amber). */
export const NEARLY_FULL = 0.93;
const MOST = 8;
export const STORAGE_W = 440;
export const STORAGE_H = 236;
const TALL = 92;

/** Storage (plan row U40): up to eight glass columns filled to the used share, amber when nearly full. */
export function StoragePanel({ ipc, ...slot }: Slot & { ipc: IpcClient }) {
  const { drives, error } = useSystemDrives(ipc);
  const title = ck('storageTitle');
  const shown = (drives ?? []).filter((d) => d.totalBytes > 0).slice(0, MOST);
  const free = shown.reduce((sum, d) => sum + d.freeBytes, 0);
  const cw = (STORAGE_W - 36) / Math.max(1, shown.length);
  const side = Math.min(27, cw * 0.56);
  return (
    <Panel title={title} note={shown.length ? ck('free', { size: size(free) }) : undefined} closeLabel={ck('close', { title })} lang={language()} {...slot}>
      {!shown.length ? (
        <p {...arrive(0.14, 'ck-empty')}>{error ? ck('coreSilent') : drives ? ck('noDrives') : ck('noReading')}</p>
      ) : (
        <>
          <svg {...arrive(0.14, 'ck-drives-view')} viewBox={`0 0 ${STORAGE_W} ${STORAGE_H}`} aria-hidden="true">
            {shown.map((d, i) => {
              const used = 1 - d.freeBytes / d.totalBytes;
              const view = hologram(-0.42, 0.3, [18 + (i + 0.5) * cw, 164]);
              const shell = boxFaces(view, 0, 0, side, TALL, side);
              const fill = boxFaces(view, 0, 0, side * 0.74, Math.max(1, TALL * used), side * 0.74);
              return (
                <g key={d.mount} data-tone={used > NEARLY_FULL ? 'amber' : undefined}>
                  <path className="ck-drive-floor" d={floorGrid(view, side * 1.7, side * 1.7, 2, 2)} />
                  <polygon className="ck-drive-fill ck-drive-fill-side" points={fill.side} />
                  <polygon className="ck-drive-fill" points={fill.front} />
                  <polygon className="ck-drive-fill ck-drive-fill-top" points={fill.top} />
                  <polygon className="ck-drive-shell" points={shell.side} />
                  <polygon className="ck-drive-shell" points={shell.front} />
                  <polygon className="ck-drive-shell" points={shell.top} />
                </g>
              );
            })}
          </svg>
          <ul className="ck-drives">
            {shown.map((d, i) => {
              const used = 1 - d.freeBytes / d.totalBytes;
              return (
                <li key={d.mount} data-tone={used > NEARLY_FULL ? 'amber' : undefined} {...arrive(0.2 + i * 0.05, 'ck-drive')}>
                  <span className="ck-drive-name" role="meter" aria-label={d.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)}>
                    {d.name.replace(/:$/, '')}
                  </span>
                  <span className="ck-drive-free">{size(d.freeBytes)}</span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Panel>
  );
}
