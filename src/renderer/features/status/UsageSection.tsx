import { t } from '../../i18n';
import type { UsageTotals } from '../../types/ipc';
import { ago, count, money } from './logic';
import { costNotes, kindRows, lastTurnLine, modelRows, providerUsageRows, type UsageRow } from './usageView';

function Rows({ title, rows, kind }: { title: string; rows: UsageRow[]; kind: string }) {
  if (!rows.length) return null;
  return (
    <>
      <h4 className="nx-micro nx-status-heading">{title}</h4>
      {rows.map((row) => (
        <p key={row.key} className="nx-status-line" data-usage={kind} data-usage-key={row.key}>
          {row.line}
        </p>
      ))}
    </>
  );
}

/**
 * Plan I4: the usage figures of the last 30 days, from the engine's usage log: totals, then per
 * provider, per model and per kind of work. A reported cost and an estimate are shown apart, and the
 * estimate is always marked as one. Plan I10: which brain answered the last turn.
 */
export function UsageSection({ totals }: { totals: UsageTotals }) {
  const estimate = typeof totals.est_cost_usd === 'number' && Number.isFinite(totals.est_cost_usd) ? totals.est_cost_usd : null;
  const cells: (readonly [string, string, string])[] = [
    ['calls', t('status.totalCalls'), count(totals.calls)],
    ['ok', t('status.succeeded'), count(totals.ok)],
    ['in', t('status.tokensIn'), count(totals.input_tokens)],
    ['out', t('status.tokensOut'), count(totals.output_tokens)],
    ['cached', t('status.tokensCached'), count(totals.cache_read_tokens ?? 0)],
    ['cost', t('status.costReported'), money(totals.cost_usd)],
    ...(estimate !== null ? [['estimate', t('status.costEstimated'), t('status.costEstimate', { est: money(estimate) })] as const] : []),
  ];
  const last = lastTurnLine(totals, (ts) => ago(ts));
  return (
    <>
      <dl className="nx-status-totals">
        {cells.map(([id, label, value]) => (
          <div key={id} data-usage-total={id}>
            <dt className="nx-micro">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {costNotes(totals).map((note) => (
        <p key={note} className="nx-status-foot" data-usage="note">
          {note}
        </p>
      ))}
      {last && (
        <p className="nx-status-line" data-usage="last-turn">
          {last}
        </p>
      )}
      <Rows title={t('status.usage.byProvider')} rows={providerUsageRows(totals)} kind="provider" />
      <Rows title={t('status.usage.byModel')} rows={modelRows(totals)} kind="model" />
      <Rows title={t('status.usage.byKind')} rows={kindRows(totals)} kind="kind" />
    </>
  );
}
