import type { IpcClient } from '../../../services/ipc';
import { useSystemReadings } from '../../../services/systemReadings';
import { language } from '../../../i18n';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { Meter } from '../../../components/cockpit/kit';
import { ck, percent, rate } from '../strings';
import type { Slot } from './slot';

/** System status (plan row U38): processor, memory, graphics and the network, each a real reading or "not reported". */
export function SystemPanel({ ipc, ...slot }: Slot & { ipc: IpcClient }) {
  const { readings, error } = useSystemReadings(ipc);
  const title = ck('systemTitle');
  const memory = readings?.memory && readings.memory.totalBytes > 0 ? (readings.memory.usedBytes / readings.memory.totalBytes) * 100 : null;
  const gpu = readings?.gpu ?? null;
  const rows: { name: string; value: number | null; extra?: string }[] = [
    { name: ck('processor'), value: readings?.cpu.percent ?? null },
    { name: ck('memory'), value: memory },
    { name: ck('graphics'), value: gpu?.percent ?? null, extra: gpu?.temperatureC != null ? `${Math.round(gpu.temperatureC)}°C` : undefined },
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
                <span className="ck-row-name">{row.name}</span>
                <span className="ck-row-value" data-unknown={row.value === null ? 'true' : undefined}>
                  {row.value === null ? ck('notReported') : percent(row.value)}
                  {row.extra ? `  ${row.extra}` : ''}
                </span>
              </div>
              <Meter value={(row.value ?? 0) / 100} label={row.name} />
            </div>
          ))}
          <div {...arrive(0.14 + rows.length * 0.07, 'ck-row-foot')}>
            {net?.online === false ? (
              <span>{ck('offline')}</span>
            ) : (
              <>
                <span>{ck('down', { rate: net?.downBytesPerSec != null ? rate(net.downBytesPerSec) : ck('notReported') })}</span>
                <span>{ck('up', { rate: net?.upBytesPerSec != null ? rate(net.upBytesPerSec) : ck('notReported') })}</span>
              </>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}
