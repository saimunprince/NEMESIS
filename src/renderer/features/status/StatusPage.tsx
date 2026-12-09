import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { NotifySettings, PhoneDevice, RecentNotification, SecurityEntry, SidecarStatus, UsageTotals } from '../../types/ipc';
import { t } from '../../i18n';
import { cx } from '../chat/strings';
import { ConfirmButton, PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { latestBrainHealth, onBrainHealth } from '../../services/brainHealth';
import { LogsView } from '../logs/LogsView';
import { ago, clip, clock, count, kindBadge, money, newestFirst, providerRows, securityDetails, sidecarName, sidecarState, type Tone } from './logic';
import '../../styles/polish-design-pages2.css';
import { LogCheckLine } from '../websafety/LogCheckLine';

type Tab = 'brain' | 'notify' | 'security' | 'logs';
const TABS: readonly { id: Tab; label: () => string }[] = [
  { id: 'brain', label: () => t('status.tab.brain') },
  { id: 'notify', label: () => t('status.tab.notify') },
  { id: 'security', label: () => t('status.tab.security') },
  { id: 'logs', label: () => cx('status.tab.logs') },
];

type Load<T> = { kind: 'loading' } | { kind: 'none'; why: string } | { kind: 'ready'; value: T };

/** Jarvis status: AI brain health and usage, background processes, alerts and phones, the security log. */
export function StatusPage({ ipc, onClose, onOpenSettings }: { ipc: IpcClient; onClose: () => void; onOpenSettings?: (section: 'notify') => void }) {
  const [tab, setTab] = useState<Tab>('brain');
  const [round, setRound] = useState(0);

  const onTabKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const i = TABS.findIndex((x) => x.id === tab);
    const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length].id;
    setTab(next);
    document.getElementById(`nx-status-tab-${next}`)?.focus();
  };

  return (
    <PageShell
      id="nx-status"
      title={t('nav.status')}
      icon="pulse"
      onClose={onClose}
      actions={
        <button type="button" className="nx-btn nx-btn-ghost" onClick={() => setRound((n) => n + 1)}>
          <Icon name="refresh" size={15} />
          {t('status.refresh')}
        </button>
      }
    >
      <div className="nx-page-body nx-status">
        <div className="nx-tabs" role="tablist" aria-label={t('status.sections')}>
          {TABS.map((x) => (
            <button
              key={x.id}
              id={`nx-status-tab-${x.id}`}
              type="button"
              role="tab"
              className="nx-tab"
              aria-selected={tab === x.id}
              aria-controls="nx-status-panel"
              tabIndex={tab === x.id ? 0 : -1}
              onClick={() => setTab(x.id)}
              onKeyDown={onTabKey}
            >
              {x.label()}
            </button>
          ))}
        </div>
        <div id="nx-status-panel" role="tabpanel" aria-labelledby={`nx-status-tab-${tab}`} className="nx-status-panel">
          {tab === 'brain' && <BrainTab key={round} ipc={ipc} />}
          {tab === 'notify' && <NotifyTab key={round} ipc={ipc} onOpenSettings={onOpenSettings} />}
          {tab === 'security' && <SecurityTab key={round} ipc={ipc} />}
          {/* The log is live (it updates by itself), so Refresh has nothing to reload here. */}
          {tab === 'logs' && <LogsView ipc={ipc} />}
        </div>
      </div>
    </PageShell>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="nx-micro nx-status-heading">{children}</h3>;
}

function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="nx-badge" data-tone={tone}>
      {children}
    </span>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="nx-status-empty">{children}</p>;
}

function Loading() {
  return (
    <p className="nx-status-empty" role="status">
      <span className="nx-spinner" aria-hidden="true" /> {t('panel.loading')}
    </p>
  );
}

function notAvailable(why?: string) {
  return why ? t('status.notAvailableWhy', { why }) : t('status.notAvailable');
}

// ── AI brain ──

function BrainTab({ ipc }: { ipc: IpcClient }) {
  const [usage, setUsage] = useState<Load<{ totals: UsageTotals | null; health: unknown }>>({ kind: 'loading' });
  const [procs, setProcs] = useState<Load<SidecarStatus[]>>({ kind: 'loading' });
  const [, redraw] = useState(0);

  useEffect(() => onBrainHealth(() => redraw((n) => n + 1)), []);

  useEffect(() => {
    let live = true;
    void Promise.all([ipc.invoke('voice-beta:usage', { days: 30 }), ipc.invoke('sidecars:status')]).then(([u, s]) => {
      if (!live) return;
      if (u && u.ok) {
        const totals = u.usage && typeof u.usage === 'object' ? u.usage : null;
        setUsage({ kind: 'ready', value: { totals, health: u.health ?? null } });
      } else setUsage({ kind: 'none', why: (u as { code?: string }).code === 'engine_off' ? t('status.engineOff') : '' });
      if (s && s.ok && Array.isArray(s.sidecars)) setProcs({ kind: 'ready', value: s.sidecars.filter((x) => x && typeof x === 'object') });
      else setProcs({ kind: 'none', why: '' });
    });
    return () => {
      live = false;
    };
  }, [ipc]);

  const cached = latestBrainHealth();
  const engineHealth = usage.kind === 'ready' && usage.value.health && typeof usage.value.health === 'object' ? usage.value.health : null;
  const health = engineHealth ?? cached?.health ?? null;
  const rows = providerRows(health as never);
  const totals = usage.kind === 'ready' ? usage.value.totals : null;

  return (
    <div className="nx-status-tab">
      <Heading>{t('status.providers')}</Heading>
      {usage.kind === 'loading' ? (
        <Loading />
      ) : !rows.length ? (
        <Empty>{health ? t('status.noCalls') : t('status.noHealth')}</Empty>
      ) : (
        <ul className="nx-status-list">
          {rows.map((r) => (
            <li key={r.name} className="nx-status-row" data-provider={r.name}>
              <span className="nx-status-name">{r.name}</span>
              <Badge tone={r.tone}>{r.label}</Badge>
              <span className="nx-status-meta">
                {[
                  t('status.avg', { time: r.latency }),
                  r.calls === 1 ? t('status.oneCall') : t('status.calls', { n: r.calls }),
                  r.fail ? t('status.failed', { n: r.fail }) : '',
                  r.retryIn ? t('status.retryIn', { n: r.retryIn }) : '',
                  r.last ? t('status.last', { when: ago(r.last) }) : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {r.error && <span className="nx-status-error">{t('status.lastError', { error: r.error })}</span>}
            </li>
          ))}
        </ul>
      )}
      {!engineHealth && cached && rows.length > 0 && <p className="nx-status-foot">{t('status.updated', { when: ago(cached.at) })}</p>}

      <Heading>{t('status.usage')}</Heading>
      {usage.kind === 'loading' ? (
        <Loading />
      ) : !totals || totals.calls === undefined || totals.calls === null ? (
        <Empty>{notAvailable(usage.kind === 'none' ? usage.why : '')}</Empty>
      ) : (
        <>
          <dl className="nx-status-totals">
            {(
              [
                [t('status.totalCalls'), count(totals.calls)],
                [t('status.succeeded'), count(totals.ok)],
                [t('status.tokensIn'), count(totals.input_tokens)],
                [t('status.tokensOut'), count(totals.output_tokens)],
                [t('status.cost'), money(totals.cost_usd)],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt className="nx-micro">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {Object.entries(totals.by_provider ?? {})
            .sort((a, b) => (Number(b[1]?.calls) || 0) - (Number(a[1]?.calls) || 0))
            .slice(0, 8)
            .map(([name, b]) => (
              <p key={name} className="nx-status-line">
                {t('status.byProvider', { name: clip(name, 40), calls: count(b?.calls), tin: count(b?.input_tokens), tout: count(b?.output_tokens), cost: money(b?.cost_usd) })}
              </p>
            ))}
        </>
      )}

      <Heading>{t('status.processes')}</Heading>
      {procs.kind === 'loading' ? (
        <Loading />
      ) : procs.kind === 'none' ? (
        <Empty>{notAvailable()}</Empty>
      ) : !procs.value.length ? (
        <Empty>{t('status.noProcesses')}</Empty>
      ) : (
        <ul className="nx-status-list">
          {procs.value.map((p, i) => {
            const state = sidecarState(p.state);
            const restarts = Number(p.restarts) || 0;
            return (
              <li key={`${p.name}-${i}`} className="nx-status-row">
                <span className="nx-status-name">{sidecarName(p.name)}</span>
                <Badge tone={state.tone}>{state.label}</Badge>
                <span className="nx-status-meta">
                  {[restarts === 1 ? t('status.oneRestart') : t('status.restarts', { n: restarts }), p.since ? t('status.since', { when: ago(p.since) }) : ''].filter(Boolean).join(' · ')}
                </span>
                {p.lastError && <span className="nx-status-error">{t('status.lastError', { error: clip(p.lastError, 200) })}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ── Alerts and phones ──

function NotifyTab({ ipc, onOpenSettings }: { ipc: IpcClient; onOpenSettings?: (section: 'notify') => void }) {
  const [settings, setSettings] = useState<Load<NotifySettings>>({ kind: 'loading' });
  const [recent, setRecent] = useState<Load<RecentNotification[]>>({ kind: 'loading' });
  const [phones, setPhones] = useState<Load<PhoneDevice[]>>({ kind: 'loading' });
  const [phoneError, setPhoneError] = useState('');

  const loadPhones = useCallback(async () => {
    const r = await ipc.invoke('phone:devices');
    if (r && r.ok === true && Array.isArray(r.devices)) setPhones({ kind: 'ready', value: r.devices.filter((d) => d && typeof d.id === 'string' && d.id) });
    else {
      const code = (r as { code?: string })?.code;
      setPhones({ kind: 'none', why: code === 'signed_out' ? t('status.phonesSignedOut') : code === 'network' ? t('status.phonesNetwork') : '' });
    }
  }, [ipc]);

  useEffect(() => {
    let live = true;
    void Promise.all([ipc.invoke('notify:get-settings'), ipc.invoke('notify:recent', { limit: 30 })]).then(([s, r]) => {
      if (!live) return;
      const q = s && typeof s === 'object' && 'quietHours' in s ? (s as NotifySettings) : null;
      setSettings(q ? { kind: 'ready', value: q } : { kind: 'none', why: '' });
      setRecent(r && r.ok === true && Array.isArray(r.items) ? { kind: 'ready', value: newestFirst<RecentNotification>(r.items, 30) } : { kind: 'none', why: '' });
    });
    void loadPhones();
    return () => {
      live = false;
    };
  }, [ipc, loadPhones]);

  const remove = async (device: PhoneDevice) => {
    setPhoneError('');
    const r = await ipc.invoke('phone:revoke', device.id);
    if (r && r.ok) {
      setPhones((p) => (p.kind === 'ready' ? { kind: 'ready', value: p.value.filter((d) => d.id !== device.id) } : p));
      return;
    }
    setPhoneError(r?.code === 'signed_out' ? t('status.phonesSignedOut') : t('status.phoneNotRemoved'));
  };

  return (
    <div className="nx-status-tab">
      <Heading>{t('status.quiet')}</Heading>
      {settings.kind === 'loading' ? (
        <Loading />
      ) : settings.kind === 'none' ? (
        <Empty>{notAvailable()}</Empty>
      ) : (
        <div className="nx-status-row nx-status-quiet">
          <Badge tone={settings.value.quietHours.enabled ? 'info' : 'dim'}>{settings.value.quietHours.enabled ? t('status.on') : t('status.off')}</Badge>
          <span className="nx-status-meta">
            {settings.value.quietHours.enabled ? t('status.quietOn', { start: settings.value.quietHours.start, end: settings.value.quietHours.end }) : t('status.quietOff')}
          </span>
          {onOpenSettings && (
            <button type="button" className="nx-btn nx-btn-small" onClick={() => onOpenSettings('notify')}>
              {t('status.change')}
            </button>
          )}
        </div>
      )}

      <Heading>{t('status.phones')}</Heading>
      {phones.kind === 'loading' ? (
        <Loading />
      ) : phones.kind === 'none' ? (
        <Empty>{phones.why || notAvailable()}</Empty>
      ) : !phones.value.length ? (
        <Empty>{t('status.noPhones')}</Empty>
      ) : (
        <ul className="nx-status-list">
          {phones.value.map((d) => {
            const name = clip(d.name || d.label || t('status.phone'), 60);
            return (
              <li key={d.id} className="nx-status-row" data-device={d.id}>
                <span className="nx-status-name">{name}</span>
                <span className="nx-status-meta">
                  {[d.addedAt ? t('status.added', { when: clock(d.addedAt) }) : '', d.lastSeenAt ? t('status.lastSeen', { when: ago(d.lastSeenAt) }) : ''].filter(Boolean).join(' · ')}
                </span>
                <ConfirmButton label={t('status.remove')} question={t('status.removeAsk', { name })} yes={t('status.remove')} onConfirm={() => void remove(d)} />
              </li>
            );
          })}
        </ul>
      )}
      {phoneError && (
        <p className="nx-status-error" role="alert">
          {phoneError}
        </p>
      )}

      <Heading>{t('status.recent')}</Heading>
      {recent.kind === 'loading' ? (
        <Loading />
      ) : recent.kind === 'none' ? (
        <Empty>{notAvailable()}</Empty>
      ) : !recent.value.length ? (
        <Empty>{t('status.noRecent')}</Empty>
      ) : (
        <ul className="nx-status-list">
          {recent.value.map((n, i) => (
            <li key={i} className="nx-status-row nx-status-note">
              <span className="nx-status-name">{clip(n.title, 120)}</span>
              {n.status && <Badge tone={n.status === 'held' ? 'warn' : 'good'}>{n.status === 'held' ? t('status.held') : n.status === 'delivered' ? t('status.shown') : clip(n.status, 20)}</Badge>}
              {n.urgent && <Badge tone="bad">{t('status.urgent')}</Badge>}
              <span className="nx-status-meta">{ago(n.ts)}</span>
              {n.body && <span className="nx-status-body">{clip(n.body, 300)}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Security log ──

function SecurityTab({ ipc }: { ipc: IpcClient }) {
  const [entries, setEntries] = useState<Load<SecurityEntry[]>>({ kind: 'loading' });
  useEffect(() => {
    let live = true;
    void ipc.invoke('security:recent', 50).then((r) => {
      if (!live) return;
      setEntries(r && r.ok === true && Array.isArray(r.entries) ? { kind: 'ready', value: newestFirst<SecurityEntry>(r.entries, 50) } : { kind: 'none', why: '' });
    });
    return () => {
      live = false;
    };
  }, [ipc]);

  return (
    <div className="nx-status-tab">
      <Heading>{t('status.securityLog')}</Heading>
      <LogCheckLine ipc={ipc} />
      {entries.kind === 'loading' ? (
        <Loading />
      ) : entries.kind === 'none' ? (
        <Empty>{notAvailable()}</Empty>
      ) : !entries.value.length ? (
        <Empty>{t('status.nothingYet')}</Empty>
      ) : (
        <ul className="nx-status-list">
          {entries.value.map((e, i) => {
            const kind = kindBadge(e.kind);
            const details = securityDetails(e);
            return (
              <li key={i} className="nx-status-row nx-status-sec">
                <Badge tone={kind.tone}>{kind.label}</Badge>
                <span className="nx-status-meta">{clock(e.ts)}</span>
                {details && <span className="nx-status-body">{details}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
