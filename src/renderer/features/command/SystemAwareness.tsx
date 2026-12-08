import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { useSystemMetrics } from '../../hooks/useSystemMetrics';
import { appUsage, batteryGauge, cpuGauge, diskGauge, memoryGauge, type Gauge } from './logic';

function Meter({ label, gauge, title }: { label: string; gauge: Gauge; title?: string }) {
  const none = gauge.text === null;
  return (
    <div className="nx-gauge" data-level={gauge.level} title={title}>
      <span className="nx-gauge-label">{label}</span>
      <span className="nx-gauge-value">{none ? t('cmd.unavailable') : gauge.text}</span>
      <span className="nx-gauge-bar" aria-hidden="true">
        {gauge.ratio !== null && <span className="nx-gauge-fill" style={{ width: `${Math.round(gauge.ratio * 100)}%` }} />}
      </span>
    </div>
  );
}

function Line({ label, value, tone, title }: { label: string; value: string | null; tone?: 'good' | 'bad'; title?: string }) {
  return (
    <div className="nx-wing-line" data-tone={tone} title={title}>
      <span className="nx-gauge-label">{label}</span>
      <span className="nx-wing-value" data-none={value === null ? 'true' : undefined}>
        {value ?? t('cmd.unavailable')}
      </span>
    </div>
  );
}

/** Left wing: what this PC is doing, measured by the main process. Unmeasured values say so. */
export function SystemAwareness({ ipc }: { ipc: IpcClient }) {
  const { metrics, error } = useSystemMetrics(ipc);
  const online = metrics?.network ? metrics.network.online : null;
  const gpu = metrics?.gpu ?? null;
  return (
    <aside className="nx-wing nx-wing-left" aria-label={t('cmd.system')}>
      <h3 className="nx-wing-title">{t('cmd.system')}</h3>
      {error && !metrics ? (
        <p className="nx-wing-note" role="status">
          {t('cmd.systemOff')}
        </p>
      ) : (
        <>
          <Meter label={t('cmd.cpu')} gauge={cpuGauge(metrics)} title={metrics?.cpu.cores ? t('cmd.cores', { n: metrics.cpu.cores }) : undefined} />
          <Meter label={t('cmd.ram')} gauge={memoryGauge(metrics)} />
          <Meter label={t('cmd.disk')} gauge={diskGauge(metrics)} title={t('cmd.diskHint')} />
          <Meter label={t('cmd.battery')} gauge={batteryGauge(metrics)} title={metrics && !metrics.battery ? t('cmd.noBattery') : undefined} />
          <Line
            label={t('cmd.gpu')}
            value={gpu ? (gpu.percent != null ? `${gpu.percent}%` : gpu.name || null) : null}
            title={gpu ? (gpu.percent != null ? gpu.name : t('cmd.gpuNoLoad', { name: gpu.name })) : undefined}
          />
          <Line label={t('cmd.network')} value={online === null ? null : online ? t('cmd.online') : t('cmd.offline')} tone={online === false ? 'bad' : online ? 'good' : undefined} />
          <Line label={t('cmd.activeApp')} value={metrics?.activeApp ?? null} />
          <Line label={t('cmd.jarvisUse')} value={appUsage(metrics)} />
        </>
      )}
    </aside>
  );
}
