import type { IpcClient } from '../../../services/ipc';
import { useSystemDrives, useSystemReadings } from '../../../services/systemReadings';
import { language } from '../../../i18n';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { Meter } from '../../../components/cockpit/kit';
import { ck, percent, rate, size } from '../strings';
import { NEARLY_FULL } from './StoragePanel';
import type { Slot } from './slot';

const ICON = {
  cpu: 'M5 5h8v8H5zM7.5 7.5h3v3h-3zM7 2.5V5M11 2.5V5M7 13v2.5M11 13v2.5M2.5 7H5M2.5 11H5M13 7h2.5M13 11h2.5',
  memory: 'M2.5 5.5h13v6h-13zM5 8v1.5M8 8v1.5M11 8v1.5M4.5 11.5V14M9 11.5V14M13.5 11.5V14',
  gpu: 'M2.5 4h13v8h-13zM6.5 15h5M9 12v3',
  drive: 'M2.5 7h13v4.5h-13zM12.5 9.25h.01',
  net: 'M9 2.5v8M5.5 7.5 9 11l3.5-3.5M3 14.5h12',
} as const;

function RowIcon({ d }: { d: string }) {
  return (
    <svg className="ck-row-icon" width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** System status (plan row U38): processor, memory, graphics and the network, each a real reading or "not reported". */
export function SystemPanel({ ipc, ...slot }: Slot & { ipc: IpcClient }) {
  const { readings, error } = useSystemReadings(ipc);
  // The first drive reported is the system's own.
  const { drives } = useSystemDrives(ipc);
  const disk = (drives ?? []).find((d) => d.totalBytes > 0);
  const diskUsed = disk ? 1 - disk.freeBytes / disk.totalBytes : 0;
  const title = ck('systemTitle');
  const memory = readings?.memory && readings.memory.totalBytes > 0 ? (readings.memory.usedBytes / readings.memory.totalBytes) * 100 : null;
  const gpu = readings?.gpu ?? null;
  const rows: { name: string; icon: string; value: number | null; extra?: string }[] = [
    { name: ck('processor'), icon: ICON.cpu, value: readings?.cpu.percent ?? null },
    { name: ck('memory'), icon: ICON.memory, value: memory },
    { name: ck('graphics'), icon: ICON.gpu, value: gpu?.percent ?? null, extra: gpu?.temperatureC != null ? `${Math.round(gpu.temperatureC)}°C` : undefined },
  ];
  const net = readings?.network;
  return (
    <Panel title={title} closeLabel={ck('close', { title })} lang={language()} {...slot}>
      {!readings ? (
        <p {...arrive(0.14, 'ck-empty')}>{error ? ck('coreSilent') : ck('noReading')}</p>
      ) : (
        <div className="ck-rows">
          {rows.map((row, i) => (
            <div key={row.name} {...arrive(0.14 + i * 0.07, 'ck-row')}>
              <div className="ck-row-head">
                <span className="ck-row-name">
                  <RowIcon d={row.icon} />
                  {row.name}
                </span>
                <span className="ck-row-value" data-unknown={row.value === null ? 'true' : undefined}>
                  {row.value === null ? ck('notReported') : percent(row.value)}
                  {row.extra ? `  ${row.extra}` : ''}
                </span>
              </div>
              <Meter value={(row.value ?? 0) / 100} label={row.name} />
            </div>
          ))}
          {disk && (
            <div data-tone={diskUsed > NEARLY_FULL ? 'amber' : undefined} {...arrive(0.14 + rows.length * 0.07, 'ck-row')}>
              <div className="ck-row-head">
                <span className="ck-row-name">
                  <RowIcon d={ICON.drive} />
                  {ck('drive', { name: disk.name.replace(/:$/, '') })}
                </span>
                <span className="ck-row-value">{ck('free', { size: size(disk.freeBytes) })}</span>
              </div>
              <Meter value={diskUsed} tone={diskUsed > NEARLY_FULL ? 'amber' : undefined} label={ck('drive', { name: disk.name })} />
            </div>
          )}
          <div {...arrive(0.14 + (rows.length + 1) * 0.07, 'ck-row-foot')}>
            {net?.online === false ? (
              <span>{ck('offline')}</span>
            ) : (
              <>
                <span>
                  <RowIcon d={ICON.net} />
                  {ck('down', { rate: net?.downBytesPerSec != null ? rate(net.downBytesPerSec) : ck('notReported') })}
                </span>
                <span>{ck('up', { rate: net?.upBytesPerSec != null ? rate(net.upBytesPerSec) : ck('notReported') })}</span>
              </>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}
