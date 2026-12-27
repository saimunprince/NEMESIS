import type { IpcClient } from '../../../services/ipc';
import { useSystemDrives } from '../../../services/systemReadings';
import { language } from '../../../i18n';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { ck, size } from '../strings';
import type { Slot } from './slot';

/** Above this used share a drive needs attention (amber). */
export const NEARLY_FULL = 0.93;
const MOST = 8;

/** Storage (plan row U40): up to eight glass columns filled to the used share, amber when nearly full. */
export function StoragePanel({ ipc, ...slot }: Slot & { ipc: IpcClient }) {
  const { drives, error } = useSystemDrives(ipc);
  const title = ck('storageTitle');
  const shown = (drives ?? []).filter((d) => d.totalBytes > 0).slice(0, MOST);
  const free = shown.reduce((sum, d) => sum + d.freeBytes, 0);
  return (
    <Panel title={title} note={shown.length ? ck('free', { size: size(free) }) : undefined} closeLabel={ck('close', { title })} lang={language()} {...slot}>
      {!shown.length ? (
        <p {...arrive(0.14, 'ck-empty')}>{error ? ck('coreSilent') : drives ? ck('noDrives') : ck('noReading')}</p>
      ) : (
        <ul className="ck-drives">
          {shown.map((d, i) => {
            const used = 1 - d.freeBytes / d.totalBytes;
            const full = used > NEARLY_FULL;
            return (
              <li key={d.mount} data-tone={full ? 'amber' : undefined} {...arrive(0.14 + i * 0.05, 'ck-drive')}>
                <div className="ck-drive-tube" role="meter" aria-label={d.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)}>
                  <i style={{ height: `${Math.max(2, used * 100)}%` }} />
                </div>
                <span className="ck-drive-name">{d.name}</span>
                <span className="ck-drive-free">{size(d.freeBytes)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
