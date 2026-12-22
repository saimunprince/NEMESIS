import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { IpcClient } from '../../services/ipc';
import {
  clearSelfRecords,
  decideSelfProposal,
  getSelfState,
  readSelfPart,
  readSelfRecords,
  takeSelfSnapshot,
  type SelfPart,
  type SelfPartData,
  type SelfProposalDecision,
  type SelfRecordKind,
} from '../../services/selfAwareness';
import { ConfirmButton, PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { ViewSwitch } from '../../components/ViewSwitch';
import { ago, clock, type Tone } from '../status/logic';
import { sp, type PageKey } from './pageStrings';
import '../../styles/polish-design-pages2.css';
import '../../styles/mydocs.css';
import '../../styles/self.css';

/**
 * The Self page (docs/SELF_AWARENESS_PLAN.md SW-12), beside Status. It shows what
 * electron/services/self reads and keeps: identity, system, capabilities, memory, behaviour,
 * work, decision records, reflections, proposals and the last snapshot.
 *
 * Nothing on it pretends. Every value comes from an IPC answer; a value that was not read is
 * shown as "Not measured" or with the reason it was not read, and an empty list says "Nothing
 * recorded". No number is filled in here.
 *
 * The page only reads, with three exceptions that are a person's own press: Accept / Dismiss on a
 * proposal (the record's state changes, nothing else), "Take a snapshot now", and "Clear records".
 * It is shown only while the switch is on and, with People on, to the Owner or an Admin; the main
 * process checks both again on every call.
 */

type Tab = 'overview' | 'abilities' | 'memory' | 'work' | 'thinking' | 'improve';
const TABS: readonly { id: Tab; label: PageKey }[] = [
  { id: 'overview', label: 'tabOverview' },
  { id: 'abilities', label: 'tabAbilities' },
  { id: 'memory', label: 'tabMemory' },
  { id: 'work', label: 'tabWork' },
  { id: 'thinking', label: 'tabThinking' },
  { id: 'improve', label: 'tabImprove' },
];

type Gate = 'loading' | 'ready' | 'off' | 'locked' | 'not_allowed' | 'failed';
type Rec = Record<string, unknown>;
type Load = { kind: 'loading' } | { kind: 'fail'; code: string } | { kind: 'ready'; data: SelfPartData };

const LIST_MAX = 12;

// ── reading values without inventing any ──

const rec = (v: unknown): Rec | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null);
const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter((x): x is Rec => Boolean(rec(x))) : []);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
/** A part inside an answer that was read. */
const okPart = (v: unknown): Rec | null => {
  const r = rec(v);
  return r && r.ok === true ? r : null;
};

const REASONS: Record<string, PageKey> = {
  off: 'rOff',
  not_allowed: 'rNotAllowed',
  not_measured: 'rNotMeasured',
  error: 'rError',
  timeout: 'rTimeout',
  local_only: 'rLocalOnly',
  locked: 'rLocked',
  no_database: 'rNoDatabase',
  memory_off: 'rMemoryOff',
};

/** Why something was not read, in words. An unknown reason is shown as it came. */
export function reasonText(reason: unknown): string {
  const key = typeof reason === 'string' ? REASONS[reason] : undefined;
  return sp('why', { why: key ? sp(key) : sp('rOther', { reason: typeof reason === 'string' && reason ? reason : 'error' }) });
}

/** A number as text, or "Not measured". Never a zero for a missing value. */
const shown = (v: unknown, unit = ''): string => {
  const n = num(v);
  return n === null ? sp('notMeasured') : `${n}${unit}`;
};
const text = (v: unknown): string => str(v) ?? sp('notMeasured');
const plain = (v: string) => v.replace(/[_.]+/g, ' ');

function bytes(v: unknown): string | null {
  const n = num(v);
  if (n === null) return null;
  const gb = n / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`;
}

// ── small pieces (the Status page's own look) ──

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

function Empty({ children, reason }: { children: ReactNode; reason?: string }) {
  return (
    <p className="nx-status-empty" data-reason={reason}>
      {children}
    </p>
  );
}

function Loading() {
  return (
    <p className="nx-status-empty" role="status">
      <span className="nx-spinner" aria-hidden="true" /> {sp('loading')}
    </p>
  );
}

function Row({ name, children, id }: { name: ReactNode; children: ReactNode; id?: string }) {
  return (
    <li className="nx-status-row" data-row={id}>
      <span className="nx-status-name">{name}</span>
      <span className="nx-status-meta">{children}</span>
    </li>
  );
}

/** A part that was not read: the reason, never an empty table. */
function NotRead({ data }: { data: unknown }) {
  const reason = rec(data)?.reason;
  return <Empty reason={typeof reason === 'string' ? reason : 'error'}>{reasonText(reason)}</Empty>;
}

function More({ total }: { total: number }) {
  return total > LIST_MAX ? <p className="nx-status-foot">{sp('more', { n: total - LIST_MAX })}</p> : null;
}

/** A section's body for one load: loading, the reason it failed, or the content. */
function Loaded({ load, children }: { load: Load; children: (data: SelfPartData) => ReactNode }) {
  if (load.kind === 'loading') return <Loading />;
  if (load.kind === 'fail') return <Empty reason={load.code}>{reasonText(load.code === 'failed' ? 'error' : load.code)}</Empty>;
  if (load.data.ok !== true && !Object.values(load.data).some((v) => rec(v)?.ok === true)) return <NotRead data={load.data} />;
  return <>{children(load.data)}</>;
}

// ── loading ──

function usePart(ipc: IpcClient, part: SelfPart, round: number): Load {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  useEffect(() => {
    let live = true;
    setLoad({ kind: 'loading' });
    void readSelfPart(ipc, part)
      .then((res) => live && setLoad(res.ok ? { kind: 'ready', data: res.data } : { kind: 'fail', code: res.code }))
      .catch(() => live && setLoad({ kind: 'fail', code: 'failed' }));
    return () => {
      live = false;
    };
  }, [ipc, part, round]);
  return load;
}

/** The kept records of one kind. Read again when the main process says that kind changed. */
function useRecords(ipc: IpcClient, kind: SelfRecordKind, round: number): { load: Load; reload: () => void } {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    void readSelfRecords(ipc, kind)
      .then((res) => live && setLoad(res.ok ? { kind: 'ready', data: res.data } : { kind: 'fail', code: res.code }))
      .catch(() => live && setLoad({ kind: 'fail', code: 'failed' }));
    return () => {
      live = false;
    };
  }, [ipc, kind, round, tick]);
  useEffect(() => ipc.on('self:event', (event) => event?.type === 'changed' && event.what === kind && setTick((n) => n + 1)), [ipc, kind]);
  return { load, reload: () => setTick((n) => n + 1) };
}

// ── the page ──

export function SelfPage({ ipc, onClose }: { ipc: IpcClient; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('overview');
  const [round, setRound] = useState(0);
  const [gate, setGate] = useState<Gate>('loading');

  const check = useCallback(async () => {
    setGate('loading');
    try {
      const res = await getSelfState(ipc);
      if (res.ok) setGate(res.enabled ? 'ready' : 'off');
      else setGate(res.code === 'locked' ? 'locked' : res.code === 'not_allowed' || res.code === 'prove_first' ? 'not_allowed' : 'failed');
    } catch {
      setGate('failed');
    }
  }, [ipc]);

  useEffect(() => {
    void check();
  }, [check, round]);

  return (
    <PageShell
      id="nx-self"
      title={sp('title')}
      icon="chip"
      onClose={onClose}
      actions={
        <button type="button" className="nx-btn nx-btn-ghost" onClick={() => setRound((n) => n + 1)}>
          <Icon name="refresh" size={15} />
          {sp('refresh')}
        </button>
      }
    >
      <div className="nx-page-body nx-status nx-self" data-state={gate}>
        {gate === 'loading' && <Loading />}
        {gate === 'off' && <Empty reason="off">{sp('stateOff')}</Empty>}
        {gate === 'locked' && <Empty reason="locked">{sp('stateLocked')}</Empty>}
        {gate === 'not_allowed' && <Empty reason="not_allowed">{sp('stateNotAllowed')}</Empty>}
        {gate === 'failed' && (
          <div className="nx-set-loaderror" role="alert">
            <p>{sp('stateFailed')}</p>
            <button type="button" className="nx-btn nx-btn-small" onClick={() => void check()}>
              {sp('retry')}
            </button>
          </div>
        )}
        {gate === 'ready' && (
          <>
            <p className="nx-status-line">{sp('intro')}</p>
            <ViewSwitch
              className="nx-status-tabs"
              label={sp('sections')}
              idBase="nx-self-tab"
              controls="nx-self-panel"
              value={tab}
              choices={TABS.map((x) => ({ value: x.id, label: sp(x.label) }))}
              onChange={setTab}
            />
            <div id="nx-self-panel" role="tabpanel" aria-labelledby={`nx-self-tab-${tab}`} className="nx-status-panel">
              {tab === 'overview' && <OverviewTab ipc={ipc} round={round} />}
              {tab === 'abilities' && <AbilitiesTab ipc={ipc} round={round} />}
              {tab === 'memory' && <MemoryTab ipc={ipc} round={round} />}
              {tab === 'work' && <WorkTab ipc={ipc} round={round} />}
              {tab === 'thinking' && <ThinkingTab ipc={ipc} round={round} />}
              {tab === 'improve' && <ImproveTab ipc={ipc} round={round} />}
            </div>
          </>
        )}
      </div>
    </PageShell>
  );
}

type TabProps = { ipc: IpcClient; round: number };

// ── Overview: identity and system ──

const ENGINE: Record<string, { label: PageKey; tone: Tone }> = {
  running: { label: 'engRunning', tone: 'good' },
  stopped: { label: 'engStopped', tone: 'dim' },
  restarting: { label: 'engRestarting', tone: 'warn' },
  backoff: { label: 'engBackoff', tone: 'warn' },
  failed: { label: 'engFailed', tone: 'bad' },
};

function EngineBadge({ state }: { state: unknown }) {
  const known = typeof state === 'string' ? ENGINE[state] : undefined;
  return known ? <Badge tone={known.tone}>{sp(known.label)}</Badge> : <Badge tone="dim">{sp('notMeasured')}</Badge>;
}

function OverviewTab({ ipc, round }: TabProps) {
  const identity = usePart(ipc, 'identity', round);
  const environment = usePart(ipc, 'environment', round);
  return (
    <div className="nx-status-tab">
      <Heading>{sp('identity')}</Heading>
      <Loaded load={identity}>{(data) => <IdentityRows data={data} />}</Loaded>
      <Heading>{sp('health')}</Heading>
      <Loaded load={environment}>{(data) => <EnvironmentRows data={data} />}</Loaded>
    </div>
  );
}

function IdentityRows({ data }: { data: SelfPartData }) {
  const configured = okPart(data.configured) ?? rec(data.configured);
  const actual = okPart(data.actual) ?? rec(data.actual);
  const persona = rec(data.persona);
  const purpose = rec(configured?.purpose);
  const character = rec(configured?.character);
  const brain = rec(actual?.brain);
  const os = rec(actual?.os);
  const engines = list(actual?.engines);
  const localOnly = configured?.localOnly;
  const rules = configured?.rulesMode;
  return (
    <>
      <ul className="nx-status-list" data-section="identity">
        <Row id="name" name={sp('name')}>
          {text(configured?.assistantName)}
        </Row>
        <Row id="purpose" name={sp('purpose')}>
          {purpose && str(purpose.text) ? `${purpose.text} (${sp('purposeBasis')})` : sp('notMeasured')}
        </Row>
        <Row id="character" name={sp('character')}>
          {!character ? sp('notMeasured') : character.chosen === false ? sp('characterNone') : `${str(character.name) ?? str(character.id) ?? sp('notMeasured')} (${sp('characterRole')})`}
        </Row>
        <Row id="model" name={sp('model')}>
          {!brain
            ? sp('notMeasured')
            : `${text(brain.provider)} · ${text(brain.model)} (${brain.basis === 'engine' ? sp('basisEngine') : brain.basis === 'config' ? sp('basisConfig') : sp('notMeasured')}${str(brain.configuredModel) ? `; ${sp('configuredModel', { model: String(brain.configuredModel) })}` : ''})`}
        </Row>
        <Row id="version" name={sp('appVersion')}>
          {text(actual?.appVersion)}
        </Row>
        <Row id="os" name={sp('system')}>
          {os ? [str(os.name), str(os.release), str(os.arch)].filter(Boolean).join(' · ') || sp('notMeasured') : sp('notMeasured')}
        </Row>
        <Row id="language" name={sp('language')}>
          {text(configured?.language)}
        </Row>
        <Row id="localOnly" name={sp('localOnly')}>
          {typeof localOnly === 'boolean' ? sp(localOnly ? 'yes' : 'no') : sp('notMeasured')}
        </Row>
        <Row id="rules" name={sp('rulesMode')}>
          {rules === 'enforce' ? sp('rulesEnforce') : rules === 'log' ? sp('rulesLog') : sp('notMeasured')}
        </Row>
        <Row id="engines" name={sp('engines')}>
          {engines.length === 0
            ? sp('notMeasured')
            : engines.map((e, i) => (
                <span key={i} className="nx-self-chip">
                  {text(e.name)} <EngineBadge state={e.state} />
                </span>
              ))}
        </Row>
      </ul>
      {persona && persona.ok !== true && <p className="nx-status-foot">{`${sp('character')}: ${reasonText(persona.reason)}`}</p>}
    </>
  );
}

const HEALTH: Record<string, { label: PageKey; tone: Tone }> = {
  ok: { label: 'hOk', tone: 'good' },
  attention: { label: 'hAttention', tone: 'warn' },
  problem: { label: 'hProblem', tone: 'bad' },
  partial: { label: 'hPartial', tone: 'info' },
  unknown: { label: 'hUnknown', tone: 'dim' },
};
const SERVICE: Record<string, { label: PageKey; tone: Tone }> = {
  connected: { label: 'svcConnected', tone: 'good' },
  not_connected: { label: 'svcNotConnected', tone: 'dim' },
  failing: { label: 'svcFailing', tone: 'bad' },
  configured: { label: 'svcConfigured', tone: 'info' },
};

function EnvironmentRows({ data }: { data: SelfPartData }) {
  const system = okPart(data.system);
  const cpu = rec(system?.cpu);
  const memory = rec(system?.memory);
  const disk = rec(system?.disk);
  const internet = rec(data.internet);
  const database = rec(data.database);
  const engines = rec(data.engines);
  const services = rec(data.services);
  const summary = rec(data.summary);
  const state = typeof summary?.state === 'string' ? HEALTH[summary.state] : undefined;
  const unread = list(summary?.unread);
  const used = bytes(memory?.usedBytes);
  const total = bytes(memory?.totalBytes);
  const free = bytes(disk?.freeBytes);
  const diskTotal = bytes(disk?.totalBytes);
  const notReadOr = (part: Rec | null, value: () => ReactNode) => (part && part.ok === true ? value() : reasonText(part?.reason ?? 'not_measured'));
  return (
    <>
      <ul className="nx-status-list" data-section="environment">
        <Row id="health" name={sp('healthState')}>
          {state ? <Badge tone={state.tone}>{sp(state.label)}</Badge> : sp('notMeasured')}
        </Row>
        <Row id="cpu" name={sp('cpu')}>
          {system ? shown(cpu?.percent, ' %') : reasonText(rec(data.system)?.reason ?? 'not_measured')}
        </Row>
        <Row id="ram" name={sp('ram')}>
          {used && total ? sp('ofTotal', { used, total }) : sp('notMeasured')}
        </Row>
        <Row id="disk" name={sp('disk')}>
          {free && diskTotal ? sp('ofTotal', { used: free, total: diskTotal }) : sp('notMeasured')}
        </Row>
        <Row id="online" name={sp('online')}>
          {typeof system?.online === 'boolean' ? sp(system.online ? 'onlineYes' : 'onlineNo') : sp('notMeasured')}
        </Row>
        <Row id="internet" name={sp('internet')}>
          {notReadOr(internet, () => (typeof internet?.reachable === 'boolean' ? sp(internet.reachable ? 'internetYes' : 'internetNo') : sp('notMeasured')))}
        </Row>
        <Row id="database" name={sp('database')}>
          {/* "closed" only when the part says so: a part that was read without that field is not measured. */}
          {notReadOr(database, () => (database?.enabled === false ? sp('dbDisabled') : database?.open === true ? sp('dbOpen') : database?.open === false ? sp('dbClosed') : sp('notMeasured')))}
        </Row>
        <Row id="engines" name={sp('engines')}>
          {notReadOr(engines, () =>
            list(engines?.items).length === 0
              ? sp('nothing')
              : list(engines?.items).map((e, i) => (
                  <span key={i} className="nx-self-chip">
                    {text(e.name)} <EngineBadge state={e.state} />
                  </span>
                )),
          )}
        </Row>
        <Row id="services" name={sp('services')}>
          {notReadOr(services, () =>
            list(services?.items).length === 0
              ? sp('nothing')
              : list(services?.items).map((s, i) => {
                  const known = typeof s.state === 'string' ? SERVICE[s.state] : undefined;
                  return (
                    <span key={i} className="nx-self-chip">
                      {text(s.id)} {known ? <Badge tone={known.tone}>{sp(known.label)}</Badge> : <Badge tone="dim">{sp('notMeasured')}</Badge>}
                    </span>
                  );
                }),
          )}
        </Row>
      </ul>
      {unread.length > 0 && (
        <p className="nx-status-foot" data-unread>
          {`${sp('notRead')}: ${unread.map((u) => `${plain(String(u.part))} (${plain(String(u.reason))})`).join(', ')}`}
        </p>
      )}
      {num(data.at) !== null && <p className="nx-status-foot">{sp('readAt', { when: ago(data.at) })}</p>}
    </>
  );
}

// ── Abilities ──

function AbilitiesTab({ ipc, round }: TabProps) {
  const load = usePart(ipc, 'capabilities', round);
  return (
    <div className="nx-status-tab">
      <Heading>{sp('capabilities')}</Heading>
      <Loaded load={load}>
        {(data) => {
          const items = list(data.items);
          const counts = rec(data.counts);
          const off = items.filter((it) => it.available === false);
          const unknown = items.filter((it) => it.available !== true && it.available !== false);
          const on = items.filter((it) => it.available === true);
          const label = (it: Rec) => str(it.label) ?? plain(String(it.id ?? ''));
          const missed = Object.entries(rec(data.sources) ?? {})
            .filter(([, v]) => rec(v)?.ok === false && rec(v)?.reason !== 'off')
            .map(([name]) => name);
          return (
            <>
              <p className="nx-status-line" data-counts>
                {counts ? sp('capCounts', { available: shown(counts.available), unavailable: shown(counts.unavailable), unknown: shown(counts.unknown) }) : sp('notMeasured')}
              </p>
              <Heading>{sp('capUnavailable')}</Heading>
              {off.length === 0 ? (
                <Empty>{sp('nothing')}</Empty>
              ) : (
                <ul className="nx-status-list" data-section="unavailable">
                  {off.slice(0, LIST_MAX).map((it, i) => (
                    <Row key={i} name={label(it)}>
                      {plain(String(it.reason ?? 'other'))}
                      {str(it.alternative) ? ` · ${sp('capInstead', { text: String(it.alternative) })}` : ''}
                    </Row>
                  ))}
                </ul>
              )}
              <More total={off.length} />
              {unknown.length > 0 && (
                <>
                  <Heading>{sp('capUnknown')}</Heading>
                  <ul className="nx-status-list" data-section="unknown">
                    {unknown.slice(0, LIST_MAX).map((it, i) => (
                      <Row key={i} name={label(it)}>
                        {plain(String(it.reason ?? 'not_measured'))}
                      </Row>
                    ))}
                  </ul>
                  <More total={unknown.length} />
                </>
              )}
              <Heading>{sp('capAvailable')}</Heading>
              {on.length === 0 ? (
                <Empty>{sp('nothing')}</Empty>
              ) : (
                <ul className="nx-status-list" data-section="available">
                  {on.slice(0, LIST_MAX).map((it, i) => (
                    <Row key={i} name={label(it)}>
                      {plain(String(it.group ?? ''))}
                    </Row>
                  ))}
                </ul>
              )}
              <More total={on.length} />
              {missed.length > 0 && <p className="nx-status-foot">{sp('capSources', { list: missed.join(', ') })}</p>}
            </>
          );
        }}
      </Loaded>
    </div>
  );
}

// ── Memory ──

function MemoryTab({ ipc, round }: TabProps) {
  const load = usePart(ipc, 'memory', round);
  return (
    <div className="nx-status-tab">
      <Heading>{sp('memory')}</Heading>
      <Loaded load={load}>
        {(data) => {
          const part = (name: string) => rec(data[name]);
          const cell = (name: string, value: (p: Rec) => ReactNode) => {
            const p = part(name);
            return p && p.ok === true ? value(p) : reasonText(p?.reason ?? 'not_measured');
          };
          const stale = part('stale');
          return (
            <>
              <ul className="nx-status-list" data-section="memory">
                <Row id="state" name={sp('memState')}>
                  {cell('memory', (p) => (p.state === 'paused' ? sp('memPaused') : p.state === 'on' ? sp('memOn') : sp('notMeasured')))}
                </Row>
                <Row id="live" name={sp('memLive')}>
                  {cell('counts', (p) => shown(rec(p.totals)?.live))}
                </Row>
                <Row id="bySource" name={sp('memBySource')}>
                  {cell('counts', (p) => {
                    const by = Object.entries(rec(p.bySource) ?? {}).filter(([, n]) => num(n) !== null);
                    return by.length ? by.map(([k, n]) => `${plain(k)} ${n}`).join(' · ') : sp('notMeasured');
                  })}
                </Row>
                <Row id="pinned" name={sp('memPinned')}>
                  {cell('pinned', (p) => shown(p.count))}
                </Row>
                <Row id="low" name={sp('memLow')}>
                  {cell('lowConfidence', (p) => shown(p.count))}
                </Row>
                <Row id="stale" name={num(stale?.days) !== null ? sp('memStale', { days: String(stale?.days) }) : sp('memStale', { days: '…' })}>
                  {cell('stale', (p) => shown(p.count))}
                </Row>
                <Row id="conflicts" name={sp('memConflicts')}>
                  {cell('conflicts', (p) => `${shown(p.count)}${p.truncated === true ? '+' : ''}`)}
                </Row>
              </ul>
              <p className="nx-status-foot">{sp('memHint')}</p>
            </>
          );
        }}
      </Loaded>
    </div>
  );
}

// ── Work: goals and today's numbers ──

const WORK_STATES: readonly [string, PageKey][] = [
  ['active', 'wActive'],
  ['pending', 'wPending'],
  ['blocked', 'wBlocked'],
  ['done', 'wDone'],
  ['finished_unverified', 'wFinishedUnverified'],
  ['failed', 'wFailed'],
  ['cancelled', 'wCancelled'],
];

function WorkTab({ ipc, round }: TabProps) {
  const goals = usePart(ipc, 'goals', round);
  const behaviour = usePart(ipc, 'behaviour', round);
  return (
    <div className="nx-status-tab">
      <Heading>{sp('work')}</Heading>
      <Loaded load={goals}>
        {(data) => {
          const totals = rec(data.totals);
          const open = list(data.items).filter((it) => it.state === 'blocked' || it.state === 'active' || it.state === 'pending');
          const unread = Array.isArray(data.unread) ? data.unread.filter((x): x is string => typeof x === 'string') : [];
          const ownership = rec(data.ownership);
          return (
            <>
              <ul className="nx-status-list" data-section="work">
                {WORK_STATES.map(([state, label]) => (
                  <Row key={state} id={state} name={sp(label)}>
                    {totals ? shown(totals[state]) : sp('notMeasured')}
                  </Row>
                ))}
              </ul>
              <Heading>{sp('workItems')}</Heading>
              {open.length === 0 ? (
                <Empty>{sp('nothing')}</Empty>
              ) : (
                <ul className="nx-status-list" data-section="work-items">
                  {open.slice(0, LIST_MAX).map((it, i) => {
                    const label = WORK_STATES.find(([s]) => s === it.state)?.[1];
                    return (
                      <Row key={i} name={text(it.title)}>
                        <Badge tone={it.state === 'blocked' ? 'warn' : 'info'}>{label ? sp(label) : sp('notMeasured')}</Badge>
                        {str(it.waitsOn) ? ` ${sp('workWaits', { what: String(it.waitsOn) })}` : ''}
                        {str(it.nextStep) ? ` ${sp('workNext', { what: String(it.nextStep) })}` : ''}
                      </Row>
                    );
                  })}
                </ul>
              )}
              <More total={open.length} />
              {unread.length > 0 && <p className="nx-status-foot" data-unread>{sp('workUnread', { list: unread.map(plain).join(', ') })}</p>}
              {ownership?.checked === false && ownership.reason === 'not_measured' && <p className="nx-status-foot">{sp('workDeviceWide')}</p>}
            </>
          );
        }}
      </Loaded>
      <Heading>{sp('behaviour')}</Heading>
      <Loaded load={behaviour}>
        {(data) => {
          const today = rec(data.today);
          const patterns = rec(data.patterns);
          const lessons = rec(data.lessons);
          const rows = list(today?.rows);
          const found = list(patterns?.patterns);
          const latest = rec(lessons?.latest);
          return (
            <>
              {today?.ok !== true ? (
                <NotRead data={today} />
              ) : rows.length === 0 ? (
                <Empty>{sp('nothing')}</Empty>
              ) : (
                <>
                  <p className="nx-status-line">{sp('behaviourDay', { day: text(today.day) })}</p>
                  <ul className="nx-status-list" data-section="today">
                    {rows.map((r, i) => (
                      <Row key={i} id={String(r.measure)} name={plain(String(r.measure ?? ''))}>
                        {num(r.value) !== null ? String(r.value) : `${sp('notMeasured')}${str(r.reason) && r.reason !== 'not_measured' ? ` (${plain(String(r.reason))})` : ''}`}
                      </Row>
                    ))}
                  </ul>
                </>
              )}
              <Heading>{sp('patterns')}</Heading>
              {patterns?.ok !== true ? (
                <NotRead data={patterns} />
              ) : found.length === 0 ? (
                <Empty>{num(patterns.windowDays) !== null ? sp('patternsNone', { days: String(patterns.windowDays) }) : sp('nothing')}</Empty>
              ) : (
                <ul className="nx-status-list" data-section="patterns">
                  {found.slice(0, LIST_MAX).map((p, i) => (
                    <li key={i} className="nx-status-row">
                      <span className="nx-status-name">
                        {p.rule === 'tool_failing'
                          ? sp('patTool', { tool: text(p.subject), errors: shown(p.errors), calls: shown(p.calls) })
                          : p.rule === 'lesson_repeated'
                            ? sp('patLesson', { tool: text(p.tool), kind: plain(text(p.kind)), count: shown(p.count) })
                            : p.rule === 'suggestion_silenced'
                              ? sp('patSilenced', { kind: plain(text(p.subject)) })
                              : plain(`${String(p.rule ?? '')} ${String(p.subject ?? '')}`)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <Heading>{sp('lessons')}</Heading>
              {lessons?.ok !== true ? (
                <NotRead data={lessons} />
              ) : num(lessons.kept) === 0 ? (
                <Empty>{sp('nothing')}</Empty>
              ) : (
                <p className="nx-status-line" data-lessons>
                  {shown(lessons.kept)}
                  {latest ? ` · ${sp('lessonLatest', { tool: text(latest.tool), kind: plain(text(latest.kind)), times: shown(latest.times) })}` : ''}
                </p>
              )}
            </>
          );
        }}
      </Loaded>
    </div>
  );
}

// ── Thinking: decision records and reflections ──

const DECISION_KIND: Record<string, PageKey> = { task_start: 'kTaskStart', workflow_start: 'kWorkflowStart', risky_step: 'kRiskyStep', fallback_choice: 'kFallbackChoice' };
const RESULT: Record<string, PageKey> = { seen: 'resSeen', receipt: 'resReceipt', asked: 'resAsked', failed: 'resFailed', stopped: 'resStopped', not_run: 'resNotRun' };
const CONFIDENCE: Record<string, { label: PageKey; tone: Tone }> = { low: { label: 'cLow', tone: 'warn' }, medium: { label: 'cMedium', tone: 'info' }, high: { label: 'cHigh', tone: 'good' } };
const ACHIEVED: Record<string, { label: PageKey; tone: Tone }> = {
  all: { label: 'aAll', tone: 'good' },
  some: { label: 'aSome', tone: 'warn' },
  none: { label: 'aNone', tone: 'bad' },
  unknown: { label: 'aUnknown', tone: 'dim' },
};

/**
 * One recorded mistake or thing to remember: the names, classes and numbers the record holds
 * (reflection.js writes kind, tool, class, step, detail, times), nothing added and nothing dropped.
 */
function factLine(fact: Rec): string {
  const words = ['kind', 'tool', 'class', 'step', 'detail', 'reason']
    .map((key) => fact[key])
    .filter((v) => typeof v === 'string' || typeof v === 'number')
    .map((v) => plain(String(v)));
  // How many times it happened in the one turn or task.
  const times = ['times', 'count'].map((key) => num(fact[key])).find((n) => n !== null);
  return [...words, ...(times === undefined ? [] : [sp('times', { count: times })])].join(' · ');
}

function ReflectionRow({ row }: { row: Rec }) {
  const achieved = typeof row.achieved === 'string' ? ACHIEVED[row.achieved] : undefined;
  const mistakes = list(row.mistakes);
  return (
    <li className="nx-status-row" data-reflection={String(row.id ?? '')}>
      <span className="nx-status-name">
        {str(row.objective) ?? (String(row.taskId ?? '').startsWith('turn-') ? sp('turn') : sp('notMeasured'))}
        {achieved && (
          <>
            {' '}
            <Badge tone={achieved.tone}>{`${sp('achieved')}: ${sp(achieved.label)}`}</Badge>
          </>
        )}
      </span>
      <span className="nx-status-meta">
        {str(row.outcome) ?? sp('notMeasured')}
        {mistakes.length > 0 && ` ${mistakes.slice(0, 4).map(factLine).join('; ')}`}
        {num(row.ts) !== null && ` · ${clock(row.ts)}`}
      </span>
    </li>
  );
}

function ThinkingTab({ ipc, round }: TabProps) {
  const decisions = useRecords(ipc, 'decisions', round);
  const reflections = useRecords(ipc, 'reflections', round);
  return (
    <div className="nx-status-tab">
      <Heading>{sp('decisions')}</Heading>
      <p className="nx-status-line">{sp('decisionsIntro')}</p>
      <Loaded load={decisions.load}>
        {(data) => {
          const recent = list(data.recent);
          const by = rec(data.byConfidence) ?? {};
          const unknowns = rec(data.openUnknowns);
          if (num(data.total) === 0) return <Empty>{sp('nothing')}</Empty>;
          return (
            <>
              <ul className="nx-status-list" data-section="decisions-summary">
                <Row id="total" name={sp('decisions')}>
                  {sp('decisionsTotal', { n: shown(data.total), days: shown(data.days) })}
                </Row>
                <Row id="confidence" name={sp('byConfidence')}>
                  {Object.keys(CONFIDENCE)
                    .filter((k) => num(by[k]) !== null)
                    .map((k) => `${sp(CONFIDENCE[k].label)} ${by[k]}`)
                    .join(' · ') || sp('notMeasured')}
                </Row>
                <Row id="unknowns" name={sp('openUnknowns')}>
                  {shown(unknowns?.records)}
                </Row>
              </ul>
              <ul className="nx-status-list" data-section="decisions">
                {recent.map((d, i) => {
                  const confidence = typeof d.confidence === 'string' ? CONFIDENCE[d.confidence] : undefined;
                  const kind = typeof d.kind === 'string' ? DECISION_KIND[d.kind] : undefined;
                  const result = typeof d.result === 'string' ? RESULT[d.result] : undefined;
                  return (
                    <li key={i} className="nx-status-row" data-decision={String(d.id ?? '')}>
                      <span className="nx-status-name">
                        {kind ? sp(kind) : plain(String(d.kind ?? ''))}
                        {confidence && (
                          <>
                            {' '}
                            <Badge tone={confidence.tone}>{`${sp('byConfidence')}: ${sp(confidence.label)}`}</Badge>
                          </>
                        )}
                      </span>
                      <span className="nx-status-meta">
                        {str(d.objective) ?? sp('notMeasured')}
                        {` · ${d.result == null ? sp('resNone') : result ? sp(result) : plain(String(d.result))}`}
                        {num(d.ts) !== null && ` · ${clock(d.ts)}`}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {data.partial === true && <p className="nx-status-foot">{sp('partial', { n: shown(data.counted) })}</p>}
            </>
          );
        }}
      </Loaded>
      <Heading>{sp('reflections')}</Heading>
      <p className="nx-status-line">{sp('reflectionsIntro')}</p>
      <Loaded load={reflections.load}>
        {(data) => {
          const recent = list(data.recent);
          const mistake = rec(data.lastMistake);
          return (
            <>
              <Heading>{sp('lastMistake')}</Heading>
              {mistake ? (
                <ul className="nx-status-list" data-section="last-mistake">
                  <ReflectionRow row={mistake} />
                </ul>
              ) : str(data.lastMistakeReason) ? (
                <Empty reason={String(data.lastMistakeReason)}>{reasonText(data.lastMistakeReason)}</Empty>
              ) : (
                <Empty>{sp('lastMistakeNone')}</Empty>
              )}
              {num(data.total) === 0 ? (
                <Empty>{sp('nothing')}</Empty>
              ) : (
                <>
                  <p className="nx-status-line">{sp('reflectionsTotal', { n: shown(data.total), days: shown(data.days), m: shown(data.withMistakes) })}</p>
                  <ul className="nx-status-list" data-section="reflections">
                    {recent.map((r, i) => (
                      <ReflectionRow key={i} row={r} />
                    ))}
                  </ul>
                  {data.partial === true && <p className="nx-status-foot">{sp('partial', { n: shown(data.counted) })}</p>}
                </>
              )}
            </>
          );
        }}
      </Loaded>
    </div>
  );
}

// ── Improvement: proposals, the snapshot, the kept records ──

const PLACE: Record<string, PageKey> = { tools: 'placeTools', memory: 'placeMemory', connections: 'placeConnections', brain: 'placeBrain', settings: 'placeSettings', none: 'placeNone' };
const PROPOSAL_STATE: Record<string, { label: PageKey; tone: Tone }> = {
  open: { label: 'pOpen', tone: 'info' },
  accepted: { label: 'pAccepted', tone: 'good' },
  dismissed: { label: 'pDismissed', tone: 'dim' },
};

type Note = { tone: 'ok' | 'error'; text: string } | null;

function NoteLine({ note }: { note: Note }) {
  if (!note) return null;
  return (
    <p className="nx-status-foot" role={note.tone === 'error' ? 'alert' : 'status'} data-note={note.tone}>
      {note.text}
    </p>
  );
}

const refusal = (code: string, fallback: PageKey): string => (code === 'not_allowed' || code === 'prove_first' ? sp('notAllowed') : code === 'locked' ? sp('locked') : sp(fallback));

function ImproveTab({ ipc, round }: TabProps) {
  const proposals = useRecords(ipc, 'proposals', round);
  const snapshot = useRecords(ipc, 'snapshot', round);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const [snapNote, setSnapNote] = useState<Note>(null);
  const [clearNote, setClearNote] = useState<Note>(null);

  const decide = async (id: number, decision: SelfProposalDecision, place: string) => {
    setBusy(true);
    setNote(null);
    try {
      const res = await decideSelfProposal(ipc, id, decision);
      if (res.ok) setNote({ tone: 'ok', text: res.state === 'accepted' ? sp('acceptedNote', { place }) : sp('dismissedNote') });
      else setNote({ tone: 'error', text: res.code === 'already_decided' ? sp('alreadyDecided') : refusal(res.code, 'decideFailed') });
    } catch {
      setNote({ tone: 'error', text: sp('decideFailed') });
    }
    setBusy(false);
    proposals.reload();
  };

  const takeNow = async () => {
    setBusy(true);
    setSnapNote(null);
    try {
      const res = await takeSelfSnapshot(ipc);
      if (res.ok) setSnapNote({ tone: 'ok', text: res.stored.ok ? sp('snapKept') : res.stored.reason === 'too_soon' ? sp('snapTooSoon') : sp('snapNotKept') });
      else setSnapNote({ tone: 'error', text: res.code === 'stopped' ? sp('snapStopped') : refusal(res.code, 'snapFailed') });
    } catch {
      setSnapNote({ tone: 'error', text: sp('snapFailed') });
    }
    setBusy(false);
    snapshot.reload();
    proposals.reload();
  };

  const clear = async () => {
    setBusy(true);
    setClearNote(null);
    try {
      const res = await clearSelfRecords(ipc, 'all');
      // The number comes from the delete itself.
      if (res.ok) setClearNote({ tone: 'ok', text: res.total > 0 ? sp('cleared', { count: res.total }) : sp('clearedNone') });
      else setClearNote({ tone: 'error', text: refusal(res.code, 'clearFailed') });
    } catch {
      setClearNote({ tone: 'error', text: sp('clearFailed') });
    }
    setBusy(false);
    proposals.reload();
    snapshot.reload();
  };

  return (
    <div className="nx-status-tab">
      <Heading>{sp('proposals')}</Heading>
      <p className="nx-status-line">{sp('proposalsIntro')}</p>
      <Loaded load={proposals.load}>
        {(data) => {
          const items = list(data.items);
          if (items.length === 0) return <Empty>{sp('nothing')}</Empty>;
          return (
            <ul className="nx-status-list" data-section="proposals">
              {items.map((p) => {
                const id = num(p.id);
                const state = typeof p.state === 'string' ? PROPOSAL_STATE[p.state] : undefined;
                const place = sp(PLACE[typeof p.place === 'string' ? p.place : 'none'] ?? 'placeNone');
                return (
                  <li key={String(p.id)} className="nx-status-row nx-self-proposal" data-proposal={String(p.id ?? '')} data-state={String(p.state ?? '')}>
                    <span className="nx-status-name">
                      {text(p.title)} {state ? <Badge tone={state.tone}>{sp(state.label)}</Badge> : <Badge tone="dim">{plain(String(p.state ?? ''))}</Badge>}
                    </span>
                    <span className="nx-status-meta">
                      {text(p.seen)} {str(p.suggestion) ?? ''} {sp('whereToAct', { place })}
                      {num(p.ts) !== null && ` · ${sp('seenOn', { when: clock(p.ts) })}`}
                    </span>
                    {/* The title says what was seen then. Whether it is still so is said here, never assumed. */}
                    <span className="nx-status-meta" data-recheck={p.stillFound === true ? 'found' : p.stillFound === false ? 'gone' : 'none'}>
                      {p.stillFound === true && num(p.checkedAt) !== null
                        ? `${sp('stillFound', { when: clock(p.checkedAt) })}${str(p.seenNow) ? ` ${sp('seenNow', { seen: str(p.seenNow) ?? '' })}` : ''}`
                        : p.stillFound === false && num(p.checkedAt) !== null
                          ? sp('noLongerFound', { when: clock(p.checkedAt) })
                          : sp('notRechecked')}
                    </span>
                    {id !== null && (p.state === 'open' || p.state === 'accepted') && (
                      <span className="nx-mydocs-actions">
                        {p.state === 'open' && (
                          <button type="button" className="nx-btn nx-btn-small" disabled={busy} onClick={() => void decide(id, 'accepted', place)}>
                            {sp('accept')}
                          </button>
                        )}
                        <button type="button" className="nx-btn nx-btn-small" disabled={busy} onClick={() => void decide(id, 'dismissed', place)}>
                          {sp('dismiss')}
                        </button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          );
        }}
      </Loaded>
      <NoteLine note={note} />

      <Heading>{sp('snapshot')}</Heading>
      <p className="nx-status-line">{sp('snapshotIntro')}</p>
      <Loaded load={snapshot.load}>
        {(data) => {
          if (data.recorded !== true) return <Empty>{sp('snapNone')}</Empty>;
          const unread = list(data.unread);
          return (
            <ul className="nx-status-list" data-section="snapshot">
              <Row id="last" name={sp('snapLast')}>
                {num(data.ts) !== null ? `${clock(data.ts)} (${ago(data.ts)})` : sp('notMeasured')}
                {str(data.cause) ? ` · ${sp('snapCause', { cause: plain(String(data.cause)) })}` : ''}
              </Row>
              {unread.length > 0 && (
                <Row id="unread" name={sp('notRead')}>
                  {sp('snapUnread', { list: unread.map((u) => `${plain(String(u.part))} (${plain(String(u.reason))})`).join(', ') })}
                </Row>
              )}
            </ul>
          );
        }}
      </Loaded>
      <div className="nx-mydocs-actions">
        <button type="button" className="nx-btn nx-btn-small" disabled={busy} onClick={() => void takeNow()}>
          {sp('snapNow')}
        </button>
      </div>
      <NoteLine note={snapNote} />

      <Heading>{sp('records')}</Heading>
      <p className="nx-status-line">{sp('clearHint')}</p>
      <div className="nx-mydocs-actions">
        <ConfirmButton label={sp('clear')} question={sp('clearAsk')} yes={sp('clearYes')} onConfirm={() => void clear()} disabled={busy} />
      </div>
      <NoteLine note={clearNote} />
    </div>
  );
}
