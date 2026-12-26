import { t, type MessageKey } from '../../../i18n';
import { Icon } from '../../../components/Icon';
import type { SystemMetrics } from '../../../types/ipc';
import type { PanelDefinition, PanelProps } from '../registry';

/**
 * The `monitoring` panel: this PC's live numbers (`system:metrics`, polled by the home screen every
 * 2.5 s while it is visible; this panel adds no second poll). A number main could not measure is
 * shown as "not measured", never as zero. Its own state is which rows are shown.
 */
export type MetricKey = 'cpu' | 'memory' | 'disk' | 'battery' | 'network' | 'app';
export interface MonitoringPanelState {
  hidden: MetricKey[];
}

const KEYS: readonly MetricKey[] = ['cpu', 'memory', 'disk', 'battery', 'network', 'app'];
const LABEL: Record<MetricKey, MessageKey> = { cpu: 'ws.mon.cpu', memory: 'ws.mon.memory', disk: 'ws.mon.disk', battery: 'ws.mon.battery', network: 'ws.mon.network', app: 'ws.mon.app' };

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
const mb = (bytes: number) => `${Math.round(bytes / 1024 ** 2)} MB`;
const pct = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/** One row's value: [text, percent for the bar or null]. null = not measured. */
export function metricValue(m: SystemMetrics, key: MetricKey): [string, number | null] | null {
  switch (key) {
    case 'cpu':
      return m.cpu.percent === null ? null : [`${pct(m.cpu.percent)}%${m.cpu.cores ? ` · ${m.cpu.cores} ${t('ws.mon.cores')}` : ''}`, pct(m.cpu.percent)];
    case 'memory':
      return m.memory ? [`${gb(m.memory.usedBytes)} / ${gb(m.memory.totalBytes)}`, pct((m.memory.usedBytes / (m.memory.totalBytes || 1)) * 100)] : null;
    case 'disk':
      return m.disk ? [`${gb(m.disk.freeBytes)} ${t('ws.mon.free')} / ${gb(m.disk.totalBytes)}`, pct(((m.disk.totalBytes - m.disk.freeBytes) / (m.disk.totalBytes || 1)) * 100)] : null;
    case 'battery':
      return m.battery ? [`${pct(m.battery.percent)}%${m.battery.charging ? ` · ${t('ws.mon.charging')}` : ''}`, pct(m.battery.percent)] : null;
    case 'network':
      return m.network ? [m.network.online ? t('ws.mon.online') : t('ws.mon.offline'), null] : null;
    case 'app':
      return m.app ? [`${pct(m.app.cpuPercent)}% · ${mb(m.app.memoryBytes)} · ${m.app.processes} ${t('ws.mon.processes')}`, pct(m.app.cpuPercent)] : null;
  }
}

function MonitoringPanel({ state, save, ctx }: PanelProps<MonitoringPanelState>) {
  const m = ctx.metrics;
  const toggle = (k: MetricKey) => save({ hidden: state.hidden.includes(k) ? state.hidden.filter((x) => x !== k) : [...state.hidden, k] });
  return (
    <div className="nx-ws-mon">
      {!m && ctx.metricsError && (
        <p className="nx-set-hint" role="status">
          {t('ws.mon.failed')}
        </p>
      )}
      {!m && !ctx.metricsError && (
        <p className="nx-set-loading" role="status">
          <span className="nx-spinner" aria-hidden="true" /> {t('ws.mon.waiting')}
        </p>
      )}
      {m && (
        <ul className="nx-ws-list">
          {KEYS.filter((k) => !state.hidden.includes(k)).map((k) => {
            const v = metricValue(m, k);
            return (
              <li key={k} className="nx-ws-metric">
                <span className="nx-micro">{t(LABEL[k])}</span>
                <span className="nx-ws-metricval">{v ? v[0] : t('ws.mon.none')}</span>
                {v && v[1] !== null && (
                  <span className="nx-ws-meter" role="meter" aria-label={t(LABEL[k])} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v[1]}>
                    <i style={{ width: `${v[1]}%` }} />
                  </span>
                )}
              </li>
            );
          })}
          {m.activeApp && (
            <li className="nx-ws-metric">
              <span className="nx-micro">{t('ws.mon.activeApp')}</span>
              <span className="nx-ws-metricval">{m.activeApp}</span>
            </li>
          )}
        </ul>
      )}
      <details className="nx-ws-mon-pick">
        <summary>
          <Icon name="sliders" size={12} /> {t('ws.mon.choose')}
        </summary>
        {KEYS.map((k) => (
          <label key={k} className="nx-check">
            <input type="checkbox" checked={!state.hidden.includes(k)} onChange={() => toggle(k)} />
            <span>{t(LABEL[k])}</span>
          </label>
        ))}
      </details>
    </div>
  );
}

export const monitoringPanel: PanelDefinition<MonitoringPanelState> = {
  type: 'monitoring',
  title: 'ws.panel.monitoring',
  icon: 'pulse',
  component: MonitoringPanel,
  serialize: (s) => ({ hidden: [...s.hidden] }),
  restore: (raw) => {
    const list = raw && typeof raw === 'object' && Array.isArray((raw as { hidden?: unknown }).hidden) ? (raw as { hidden: unknown[] }).hidden : [];
    return { hidden: KEYS.filter((k) => list.includes(k)) };
  },
};
