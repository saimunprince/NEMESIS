import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { DoctorCheck, EmergencyStopStatus, HeardSummary, ToolStatsSummary, NotifySettings, PhoneDevice, RecentNotification, SecurityEntry, SidecarStatus, UsageTotals } from '../../types/ipc';
import { t, type MessageKey } from '../../i18n';
import { cx } from '../chat/strings';
import { ConfirmButton, PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { ViewSwitch } from '../../components/ViewSwitch';
import { latestBrainHealth, onBrainHealth } from '../../services/brainHealth';
import { LogsView } from '../logs/LogsView';
import { ProblemsView } from '../problems/ProblemsView';
import { px } from '../problems/strings';
import { ago, clip, clock, kindBadge, newestFirst, providerRows, securityDetails, sidecarName, sidecarState, STOP_KEY_REFRESH_MS, stopKeyView, type Tone } from './logic';
import '../../styles/polish-design-pages2.css';
import { LogCheckLine } from '../websafety/LogCheckLine';
import { DOCTOR_IDS, doctorLine, doctorSummary, doctorTone, groupChecks, mergeChecks, micCheck } from './doctor';
import { speedSummary } from '../../services/speedLog';
import { UsageSection } from './UsageSection';

type Tab = 'brain' | 'problems' | 'doctor' | 'notify' | 'security' | 'logs';
const TABS: readonly { id: Tab; label: () => string }[] = [
  { id: 'brain', label: () => t('status.tab.brain') },
  { id: 'problems', label: () => px('pr.tab') },
  { id: 'doctor', label: () => t('status.tab.doctor') },
  { id: 'notify', label: () => t('status.tab.notify') },
  { id: 'security', label: () => t('status.tab.security') },
  { id: 'logs', label: () => cx('status.tab.logs') },
];

type Load<T> = { kind: 'loading' } | { kind: 'none'; why: string } | { kind: 'ready'; value: T };

/** Jarvis status: AI brain health and usage, background processes, alerts and phones, the security log. */
export function StatusPage({ ipc, onClose, onOpenSettings }: { ipc: IpcClient; onClose: () => void; onOpenSettings?: (section: 'notify') => void }) {
  const [tab, setTab] = useState<Tab>('brain');
  const [round, setRound] = useState(0);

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
        <ViewSwitch
          className="nx-status-tabs"
          label={t('status.sections')}
          idBase="nx-status-tab"
          controls="nx-status-panel"
          value={tab}
          choices={TABS.map((x) => ({ value: x.id, label: x.label() }))}
          onChange={setTab}
        />
        <div id="nx-status-panel" role="tabpanel" aria-labelledby={`nx-status-tab-${tab}`} className="nx-status-panel">
          {tab === 'brain' && <BrainTab key={round} ipc={ipc} />}
          {tab === 'doctor' && <DoctorTab key={round} ipc={ipc} />}
          {tab === 'notify' && <NotifyTab key={round} ipc={ipc} onOpenSettings={onOpenSettings} />}
          {tab === 'security' && <SecurityTab key={round} ipc={ipc} />}
          {/* The log is live (it updates by itself), so Refresh has nothing to reload here. */}
          {tab === 'logs' && <LogsView ipc={ipc} />}
          {tab === 'problems' && <ProblemsView ipc={ipc} />}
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

// ── Voice speed (plan M1) ──

const secs = (ms: number) => (ms / 1000).toFixed(1);

/** How long spoken answers take, from the user falling silent to Jarvis's first sound (services/speedLog.ts). */
function SpeedSection() {
  const s = speedSummary();
  return (
    <>
      <Heading>{t('speed.title')}</Heading>
      {!s ? (
        <Empty>{t('speed.none')}</Empty>
      ) : (
        <div className="nx-speed">
          <p className="nx-status-line">{t('speed.summary', { n: s.turns, median: secs(s.median_ms), p90: secs(s.p90_ms), last: secs(s.last_ms) })}</p>
          <ul className="nx-status-list">
            {s.parts.slice(0, 6).map((p) => (
              <li key={p.key} className="nx-status-row" data-part={p.key}>
                <span className="nx-status-name">{speedPart(p.key)}</span>
                <span className="nx-status-meta">{t('speed.seconds', { s: secs(p.ms) })}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function speedPart(key: string): string {
  const k = `speed.part.${key}` as MessageKey;
  const text = t(k);
  return text === k ? key.replace(/_/g, ' ') : text;
}

// ── Self-check ──

/** Every part of the app, A to Z, in groups (electron/services/doctor.js; the microphone here). Runs only when asked; changes nothing. */
function DoctorTab({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'running' } | { kind: 'done'; at: number; checks: DoctorCheck[] } | { kind: 'none'; why: string }>({ kind: 'idle' });
  const run = useCallback(async () => {
    setState({ kind: 'running' });
    const devices = () => (navigator.mediaDevices?.enumerateDevices ? navigator.mediaDevices.enumerateDevices() : Promise.reject(new Error('none')));
    const [res, mic] = await Promise.all([ipc.invoke('doctor:run').catch(() => null), micCheck(devices)]);
    if (!res || !res.ok) {
      setState({ kind: 'none', why: res && 'error' in res && typeof res.error === 'string' ? res.error : '' });
      return;
    }
    setState({ kind: 'done', at: res.at, checks: mergeChecks(res.checks, mic) });
  }, [ipc]);
  const summary = state.kind === 'done' ? doctorSummary(state.checks) : null;
  return (
    <div className="nx-status-tab nx-doctor">
      <Heading>{t('status.tab.doctor')}</Heading>
      <p className="nx-status-line">{t('doctor.intro', { n: DOCTOR_IDS.length })}</p>
      <div className="nx-doctor-head">
        <button type="button" className="nx-btn" onClick={() => void run()} disabled={state.kind === 'running'}>
          <Icon name="pulse" size={15} />
          {state.kind === 'running' ? t('doctor.running') : t('doctor.run')}
        </button>
        {summary && <Badge tone={summary.tone}>{summary.text}</Badge>}
      </div>
      {state.kind === 'running' && <Loading />}
      {state.kind === 'none' && <Empty>{notAvailable(state.why)}</Empty>}
      {state.kind === 'done' && (
        <>
          {groupChecks(state.checks).map((g) => (
            <section key={g.id} className="nx-doctor-group" data-group={g.id}>
              <h4 className="nx-doctor-group-title">{t(`doctor.group.${g.id}` as MessageKey)}</h4>
              <ul className="nx-status-list">
                {g.checks.map((c) => (
                  <li key={c.id} className="nx-status-row" data-check={c.id} data-status={c.status}>
                    <span className="nx-status-name">{t(`doctor.id.${c.id}` as MessageKey)}</span>
                    <Badge tone={doctorTone(c.status)}>{t(`status.doctor.${c.status}` as MessageKey)}</Badge>
                    <span className="nx-status-meta">{doctorLine(c)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <p className="nx-status-foot">{t('doctor.ran', { when: ago(state.at) })}</p>
        </>
      )}
    </div>
  );
}

// ── AI brain ──

function BrainTab({ ipc }: { ipc: IpcClient }) {
  const [usage, setUsage] = useState<Load<{ totals: UsageTotals | null; health: unknown }>>({ kind: 'loading' });
  const [procs, setProcs] = useState<Load<SidecarStatus[]>>({ kind: 'loading' });
  // The emergency stop key, from the same sidecars:status answer (plan I9).
  const [stopKey, setStopKey] = useState<Load<EmergencyStopStatus | null>>({ kind: 'loading' });
  const [stopKeyReadAt, setStopKeyReadAt] = useState(0);
  const [, redraw] = useState(0);

  useEffect(() => onBrainHealth(() => redraw((n) => n + 1)), []);

  useEffect(() => {
    let live = true;
    const showSidecars = (s: Awaited<ReturnType<typeof readSidecars>>) => {
      if (s && s.ok && Array.isArray(s.sidecars)) setProcs({ kind: 'ready', value: s.sidecars.filter((x) => x && typeof x === 'object') });
      else setProcs({ kind: 'none', why: '' });
      setStopKey(s && s.ok ? { kind: 'ready', value: s.emergencyStop ?? null } : { kind: 'none', why: '' });
      setStopKeyReadAt(Date.now());
    };
    const readSidecars = () => ipc.invoke('sidecars:status');
    void Promise.all([ipc.invoke('voice-beta:usage', { days: 30 }), readSidecars()]).then(([u, s]) => {
      if (!live) return;
      if (u && u.ok) {
        const totals = u.usage && typeof u.usage === 'object' ? u.usage : null;
        setUsage({ kind: 'ready', value: { totals, health: u.health ?? null } });
      } else setUsage({ kind: 'none', why: (u as { code?: string }).code === 'engine_off' ? t('status.engineOff') : '' });
      showSidecars(s);
    });
    // A kill-switch indicator must not go stale while the page is open: the key is taken and
    // released as screen control starts and ends, so the row is read again on every emergency
    // stop and every STOP_KEY_REFRESH_MS, and says when it was read.
    const reread = () => {
      void readSidecars().then((s) => {
        if (live) showSidecars(s);
      });
    };
    const off = ipc.on('emergency-stop:event', reread);
    const timer = setInterval(reread, STOP_KEY_REFRESH_MS);
    return () => {
      live = false;
      off();
      clearInterval(timer);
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
        // Plan I4 / I10: totals, per provider, per model and per kind of work; estimates marked; the last turn's brain.
        <UsageSection totals={totals} />
      )}

      <SpeedSection />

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

      <Heading>{t('status.sidecar.computer')}</Heading>
      <StopKeyRow load={stopKey} readAt={stopKeyReadAt} />

      <ToolsSection ipc={ipc} />
      <UnderstandingSection ipc={ipc} />
    </div>
  );
}

// ── Computer control: is the emergency stop key registered (electron/services/emergency-stop.js) ──

function StopKeyRow({ load, readAt }: { load: Load<EmergencyStopStatus | null>; readAt: number }) {
  if (load.kind === 'loading') return <Loading />;
  const view = load.kind === 'ready' ? stopKeyView(load.value) : null;
  if (!view) return <Empty>{notAvailable()}</Empty>;
  return (
    <ul className="nx-status-list">
      <li className="nx-status-row" data-stop-key={view.state}>
        <span className="nx-status-name">{t('stopKey.name')}</span>
        <Badge tone={view.tone}>{view.label}</Badge>
        <span className="nx-status-meta">{[view.detail, view.heldFor, view.last, readAt ? t('stopKey.readAt', { time: clock(readAt) }) : ''].filter(Boolean).join(' · ')}</span>
        {view.failed > 0 && <span className="nx-status-error">{t('stopKey.lastFailed', { n: view.failed })}</span>}
      </li>
    </ul>
  );
}

// ── Tools: success rate and time per tool (electron/services/tool-stats.js) ──

/** A tool that failed at least this share of at least TOOL_WARN_MIN calls is flagged. */
const TOOL_WARN_RATE = 80;
const TOOL_WARN_MIN = 5;

function ToolsSection({ ipc }: { ipc: IpcClient }) {
  const [stats, setStats] = useState<Load<ToolStatsSummary>>({ kind: 'loading' });
  useEffect(() => {
    let live = true;
    void ipc.invoke('tool-stats:summary', { days: 7 }).then((r) => {
      if (!live) return;
      setStats(r && r.ok === true ? { kind: 'ready', value: r } : { kind: 'none', why: '' });
    });
    return () => {
      live = false;
    };
  }, [ipc]);
  return (
    <>
      <Heading>{t('tools.title')}</Heading>
      {stats.kind === 'loading' ? (
        <Loading />
      ) : stats.kind === 'none' ? (
        <Empty>{notAvailable()}</Empty>
      ) : !stats.value.tools.length ? (
        <Empty>{t('tools.none', { days: stats.value.days })}</Empty>
      ) : (
        <>
          <ul className="nx-status-list" data-tool-stats>
            {stats.value.tools.slice(0, 12).map((x) => (
              <li key={x.name} className="nx-status-row" data-tool={x.name}>
                <span className="nx-status-name">{x.name}</span>
                <Badge tone={x.calls >= TOOL_WARN_MIN && x.okRate < TOOL_WARN_RATE ? 'warn' : x.errors ? 'info' : 'good'}>{`${x.okRate}%`}</Badge>
                <span className="nx-status-meta">
                  {[t('tools.calls', { calls: x.calls, errors: x.errors }), x.avgMs != null ? t('tools.avg', { secs: secs(x.avgMs) }) : ''].filter(Boolean).join(' · ')}
                </span>
              </li>
            ))}
          </ul>
          <p className="nx-status-foot">{t('tools.foot', { days: stats.value.days })}</p>
        </>
      )}
    </>
  );
}

// ── "Did Jarvis understand?" (electron/services/heard.js) ──

function UnderstandingSection({ ipc }: { ipc: IpcClient }) {
  const [heard, setHeard] = useState<Load<HeardSummary>>({ kind: 'loading' });
  useEffect(() => {
    let live = true;
    void ipc.invoke('heard:summary').then((r) => {
      if (!live) return;
      setHeard(r && r.ok === true ? { kind: 'ready', value: r } : { kind: 'none', why: '' });
    });
    return () => {
      live = false;
    };
  }, [ipc]);
  return (
    <>
      <Heading>{t('heard.title')}</Heading>
      {heard.kind === 'loading' ? (
        <Loading />
      ) : heard.kind === 'none' ? (
        <Empty>{notAvailable()}</Empty>
      ) : !heard.value.turns ? (
        <Empty>{t('heard.none', { days: heard.value.days })}</Empty>
      ) : (
        <>
          <ul className="nx-status-list" data-heard>
            {(['voice', 'typed'] as const)
              .filter((src) => heard.value.bySource[src].turns > 0)
              .map((src) => {
                const s = heard.value.bySource[src];
                return (
                  <li key={src} className="nx-status-row">
                    <span className="nx-status-name">{t(src === 'voice' ? 'heard.voice' : 'heard.typed')}</span>
                    <Badge tone={s.rate >= 10 ? 'warn' : s.repeats ? 'info' : 'good'}>{`${s.rate}%`}</Badge>
                    <span className="nx-status-meta">{t('heard.line', { repeats: s.repeats, turns: s.turns, days: heard.value.days })}</span>
                  </li>
                );
              })}
          </ul>
          {heard.value.samples.length > 0 && (
            <ul className="nx-status-list">
              {heard.value.samples.map((x) => (
                <li key={`${x.at}-${x.source}`} className="nx-status-row">
                  <span className="nx-status-meta">{`“${x.text}” · ${ago(x.at)}`}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="nx-status-foot">{t('heard.foot')}</p>
        </>
      )}
    </>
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
