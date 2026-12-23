import { useCallback, useEffect, useRef, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { WorldFeed, WorldFeedItem, WorldSource } from '../../types/ipc';
import { PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { BRIEF_SYSTEM, briefPrompt, briefStep, loadBrief, saveBrief, sourceLabel, type Brief, type BriefRun } from '../../services/world/brief';
import { brainErrorText } from '../../services/brainErrors';
import { WeatherCard } from './WeatherCard';
import { feedView, profileIsEmpty, rateLimited, relativeTime, type FeedView } from './logic';
import { awarenessEnabled, useAwarenessView, type AwarenessPhase } from '../../services/awareness';
import { carriedBrief, carryBrief, dropCarriedBrief, takeCarriedBrief } from './briefKeeper';
import { askLine } from './ask';
import { autoDue, loadPicks, savePicks, type PicksCount } from './picks';
import '../../styles/visual-tools.css';

/** New strings are added to the tables by their keeper; until then the key is not in the type. */
const tx = (key: string) => t(key as MessageKey);

let runCounter = 0;
const newRunId = () => `world-${Date.now().toString(36)}-${(++runCounter).toString(36)}`;

/**
 * Your world: today's personal brief (written on request by the user's own brain, from their
 * memory and a few web searches) and the day's headlines (world-feed, refreshed by the main
 * process). Every link opens in the system browser. With Awareness on, the brief is written once
 * a day without asking (features/world/picks.ts). `onAsk` puts a question about a headline or a
 * pick in the chat box; without it there are no Ask buttons.
 */
export function WorldPage({ ipc, onClose, onTalk, onAsk }: { ipc: IpcClient; onClose: () => void; onTalk: () => void; onAsk?: (text: string) => void }) {
  return (
    <PageShell id="nx-world" title={t('world.title')} icon="globe" onClose={onClose}>
      <div className="nx-page-body nx-world">
        <BriefColumn ipc={ipc} onTalk={onTalk} onAsk={onAsk} />
        <HeadlinesColumn ipc={ipc} onAsk={onAsk} />
      </div>
    </PageShell>
  );
}

// ── the personal brief ─────────────────────────────────────────────────────

/** Awareness is switched on but not watching right now (locked, on a call, out of quota, …): no picks by themselves. */
const AWARENESS_HELD: readonly AwarenessPhase[] = ['locked', 'call', 'unavailable', 'needs', 'resting', 'capped'];

function BriefColumn({ ipc, onTalk, onAsk }: { ipc: IpcClient; onTalk: () => void; onAsk?: (text: string) => void }) {
  const [run, setRun] = useState<BriefRun>(() => {
    // A brief still being written when the page last closed comes back with its steps (briefKeeper.ts).
    const carried = carriedBrief(ipc);
    if (carried) return carried;
    const kept = loadBrief(new Date());
    return kept ? { phase: 'done', brief: kept.brief, at: kept.at, memory: kept.memory } : { phase: 'idle' };
  });
  const [profileEmpty, setProfileEmpty] = useState<boolean | null>(null);
  const runRef = useRef(run);
  runRef.current = run;
  /** The run this page still wants (null once stopped, or when the page closes). */
  const wanted = useRef<string | null>(null);
  /** One run at a time: set from the click until the run has a state, so a double click starts one. */
  const starting = useRef(false);
  // The saved switch, and what Awareness is doing right now (the top bar keeps that current).
  const awarenessPhase = useAwarenessView().phase;
  const awarenessOn = awarenessEnabled();
  const awarenessHeld = awarenessOn && AWARENESS_HELD.includes(awarenessPhase);
  const awareness = awarenessOn && !awarenessHeld;
  // Today's count of runs (picks.ts): automatic tries are capped, runs by hand are not.
  const bump = (change: (c: PicksCount) => PicksCount) => {
    savePicks(change(loadPicks(new Date())));
  };

  useEffect(() => {
    void ipc.invoke('memory:status').then((s) => setProfileEmpty(profileIsEmpty(s)));
  }, [ipc]);

  // The page follows a carried run itself from now on (its newest steps, if more came meanwhile).
  useEffect(() => {
    const taken = takeCarriedBrief(ipc);
    if (!taken) return;
    wanted.current = taken.run;
    runRef.current = taken;
    setRun((r) => (r.phase === 'running' && r.run === taken.run ? taken : r));
  }, [ipc]);

  useEffect(
    () =>
      ipc.on('voice-beta:world', (event) => {
        const next = briefStep(runRef.current, event, Date.now());
        if (next === runRef.current) return;
        if (next.phase === 'done') saveBrief(next.brief, next.at, next.memory);
        if (next.phase === 'failed') bump((c) => ({ ...c, failedAt: Date.now() }));
        setRun(next);
      }),
    [ipc],
  );

  // Closing the page mid-brief does not throw the brief away: it is written on, kept as today's
  // brief, and shown when the page opens again (briefKeeper.ts). Stop still stops it.
  useEffect(
    () => () => {
      const now = runRef.current;
      if (now.phase === 'running' && wanted.current === now.run) carryBrief(ipc, now);
    },
    [ipc],
  );

  const start = async (by: 'auto' | 'manual' = 'manual') => {
    // One at a time: no second run while one is starting or running (double clicks, repeats).
    if (starting.current || runRef.current.phase === 'running') return;
    starting.current = true;
    const id = newRunId();
    wanted.current = id;
    const running: BriefRun = { phase: 'running', run: id, steps: [], memory: null, startedAt: Date.now() };
    runRef.current = running;
    setRun(running);
    // invoke never throws (services/ipc.ts), so the flag always comes down.
    const res = await ipc.invoke('voice-beta:world-run', { run: id, system: BRIEF_SYSTEM, prompt: briefPrompt(new Date()) });
    starting.current = false;
    // Stopped while it was still starting: that stop came before main knew the run, so say it again.
    if (res.ok && wanted.current !== id) void ipc.invoke('voice-beta:world-stop', { run: id });
    // Stopped before main started it (UI-03): neither a try nor a failure, so today's automatic brief is still due.
    if (!res.ok && res.code === 'stopped') return;
    // A run that started is counted; one that could not start is only remembered as a failure.
    bump((c) => (res.ok ? { ...c, [by]: c[by] + 1, failedAt: undefined } : { ...c, failedAt: Date.now() }));
    if (!res.ok) {
      dropCarriedBrief(id);
      setRun((r) => (r.phase === 'running' && r.run === id ? { phase: 'failed', error: brainErrorText(res.code, res.message), at: Date.now() } : r));
    } else if (typeof res.memory === 'boolean') {
      setRun((r) => (r.phase === 'running' && r.run === id ? { ...r, memory: r.memory ?? res.memory ?? null } : r));
    }
  };

  const stop = async () => {
    if (run.phase !== 'running') return;
    const id = run.run;
    if (wanted.current === id) wanted.current = null;
    setRun({ phase: 'stopped', at: Date.now() });
    await ipc.invoke('voice-beta:world-stop', { run: id });
  };

  // Daily picks: with Awareness on, today's brief is written once without asking.
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    if (profileEmpty === null) return;
    const now = new Date();
    const due = autoDue({ awareness, hasBrief: runRef.current.phase !== 'idle', knowsUser: profileEmpty === false, visible: typeof document === 'undefined' || !document.hidden, count: loadPicks(now), now: now.getTime() });
    if (due) void startRef.current('auto');
  }, [awareness, profileEmpty]);

  const memoryMissing = profileEmpty === true || (run.phase === 'done' && run.memory === false);

  return (
    <section className="nx-world-brief" aria-labelledby="nx-world-brief-title" aria-busy={run.phase === 'running'}>
      <header className="nx-world-head">
        <h3 id="nx-world-brief-title" className="nx-set-section-title">
          {t('world.brief')}
        </h3>
        {run.phase === 'running' ? (
          <button type="button" className="nx-btn nx-btn-small nx-btn-danger" onClick={() => void stop()}>
            <Icon name="stop" size={13} /> {t('composer.stop')}
          </button>
        ) : (
          <button type="button" className="nx-btn nx-btn-small nx-btn-primary" onClick={() => void start()}>
            <Icon name={run.phase === 'done' ? 'refresh' : 'spark'} size={13} /> {run.phase === 'done' ? tx('world.fresh') : t('world.write')}
          </button>
        )}
      </header>

      <p className="nx-set-hint nx-world-daily" data-on={awareness ? 'true' : undefined}>
        {awareness ? tx('world.dailyOn') : awarenessHeld ? tx('world.dailyHeld') : tx('world.dailyOff')}
      </p>

      {memoryMissing && (
        <div className="nx-world-hint" role="note">
          <Icon name="person" size={16} />
          <div>
            <p>
              <strong>{t('world.tellTitle')}</strong> {t('world.tellBody')}
            </p>
            <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={onTalk}>
              <Icon name="chat" size={13} /> {t('world.talk')}
            </button>
          </div>
        </div>
      )}

      {run.phase === 'idle' && <p className="nx-set-empty">{t('world.idle')}</p>}

      {run.phase === 'running' && (
        <div className="nx-world-progress" role="status" aria-live="polite">
          <p className="nx-set-loading">
            <span className="nx-spinner" aria-hidden="true" /> {t('world.writing')}
          </p>
          {run.steps.length > 0 && (
            <ol className="nx-world-steps">
              {run.steps.map((s, i) => (
                <li key={`${i}-${s}`}>{s}</li>
              ))}
            </ol>
          )}
        </div>
      )}

      {run.phase === 'failed' && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {t('world.failed')} {run.error}
        </p>
      )}
      {run.phase === 'stopped' && <p className="nx-set-empty">{t('world.stopped')}</p>}
      {run.phase === 'done' && <BriefView ipc={ipc} brief={run.brief} at={run.at} onAsk={onAsk} />}
    </section>
  );
}

function BriefView({ ipc, brief, at, onAsk }: { ipc: IpcClient; brief: Brief; at: number; onAsk?: (text: string) => void }) {
  const [linkError, setLinkError] = useState('');
  const open = async (s: WorldSource) => {
    setLinkError('');
    const res = await ipc.invoke('open-external-link', s.uri);
    if (!res || res.ok === false || res.success === false) setLinkError(t('world.linkError'));
  };
  return (
    <div className="nx-world-briefbody">
      <p className="nx-micro nx-world-when">{t('world.written', { when: relativeTime(at, Date.now()) })}</p>
      {brief.greeting && <p className="nx-world-greeting">{brief.greeting}</p>}
      {linkError && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {linkError}
        </p>
      )}
      {brief.items.length > 0 ? (
        <ol className="nx-world-items">
          {brief.items.map((item, i) => (
            <li key={`${i}-${item.title}`} className="nx-world-item">
              <div className="nx-world-item-head">
                <h4>{item.title}</h4>
                {onAsk && <AskButton title={item.title} onAsk={onAsk} />}
              </div>
              {item.summary && <p>{item.summary}</p>}
              {item.why && <p className="nx-world-why">{item.why}</p>}
              {item.sources.length > 0 && (
                <ul className="nx-world-sources" aria-label={t('world.sources')}>
                  {item.sources.map((s) => (
                    <li key={s.uri}>
                      <button type="button" className="nx-chip" onClick={() => void open(s)} title={s.uri}>
                        {sourceLabel(s)}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className="nx-world-plain">{brief.plain}</p>
      )}
      {brief.sources.length > 0 && (
        <details className="nx-world-all">
          <summary className="nx-micro">{t('world.allSources', { count: brief.sources.length })}</summary>
          <ul className="nx-world-sources">
            {brief.sources.map((s) => (
              <li key={s.uri}>
                <button type="button" className="nx-chip" onClick={() => void open(s)} title={s.uri}>
                  {sourceLabel(s)}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** "Ask": puts a question about this headline or pick in the chat box. Nothing is sent. */
function AskButton({ title, onAsk }: { title: string; onAsk: (text: string) => void }) {
  return (
    <button type="button" className="nx-btn nx-btn-small nx-btn-ghost nx-world-ask" aria-label={`${tx('world.askAbout')}: ${title}`} title={tx('world.askHint')} onClick={() => onAsk(askLine(title))}>
      <Icon name="chat" size={12} /> {tx('world.ask')}
    </button>
  );
}

// ── the headlines ──────────────────────────────────────────────────────────

function HeadlinesColumn({ ipc, onAsk }: { ipc: IpcClient; onAsk?: (text: string) => void }) {
  const [view, setView] = useState<FeedView>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [linkError, setLinkError] = useState('');

  const load = useCallback(
    async (force = false) => {
      setBusy(true);
      const res = await ipc.invoke('world-feed:get', { force });
      setView((current) => feedView(res, current));
      setBusy(false);
    },
    [ipc],
  );

  useEffect(() => {
    void load();
    return ipc.on('world-feed:updated', (payload) => setView((current) => feedView(payload, current)));
  }, [ipc, load]);

  const open = async (item: WorldFeedItem) => {
    setLinkError('');
    const res = await ipc.invoke('world-feed:open', item.url);
    if (!res || res.ok === false) setLinkError(t('world.headlineError'));
  };

  const feed: WorldFeed | null = view.kind === 'ready' ? view.feed : null;

  return (
    <section className="nx-world-feed" aria-labelledby="nx-world-feed-title" aria-busy={busy}>
      <WeatherCard ipc={ipc} />
      <header className="nx-world-head">
        <h3 id="nx-world-feed-title" className="nx-set-section-title">
          {t('world.headlines')}
        </h3>
        <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => void load(true)} disabled={busy}>
          <Icon name="refresh" size={13} /> {busy ? t('world.refreshing') : t('world.refresh')}
        </button>
      </header>
      {view.kind === 'loading' && (
        <p className="nx-set-loading" role="status">
          <span className="nx-spinner" aria-hidden="true" /> {t('world.loading')}
        </p>
      )}
      {view.kind === 'error' && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {view.text}
        </p>
      )}
      {feed && (
        <>
          <p className="nx-micro nx-world-when">
            {feed.fetchedAt ? t('world.updated', { when: relativeTime(feed.fetchedAt, Date.now()) }) : t('world.notUpdated')}
            {feed.refreshing ? ` · ${t('world.refreshingLower')}` : ''}
            {feed.stale && !feed.refreshing ? ` · ${t('world.stale')}` : ''}
          </p>
          {linkError && (
            <p className="nx-set-hint" data-kind="error" role="alert">
              {linkError}
            </p>
          )}
          {/* GDELT's 429 in plain words: the list on screen is the last one, main tries again after its backoff. */}
          {rateLimited(feed.error) && feed.items.length > 0 && <p className="nx-set-hint nx-world-slow" role="status">{t('world.rateLimited')}</p>}
          {!feed.items.length ? (
            feed.refreshing ? (
              <p className="nx-set-loading" role="status">
                <span className="nx-spinner" aria-hidden="true" /> {t('world.fetching')}
              </p>
            ) : (
              <p className="nx-set-empty">{rateLimited(feed.error) ? t('world.rateLimitedEmpty') : feed.error ? t('world.feedErrorNow') : t('world.noHeadlines')}</p>
            )
          ) : (
            <ul className="nx-world-headlines">
              {feed.items.map((item) => (
                <li key={item.id} className="nx-world-hl-row">
                  <button type="button" className="nx-world-headline" onClick={() => void open(item)} title={tx('world.opensStory')}>
                    {item.image ? <img src={item.image} alt="" width={78} height={54} /> : <span className="nx-world-noimg" aria-hidden="true" />}
                    <span className="nx-world-hl-text">
                      <span className="nx-world-hl-title">{item.title}</span>
                      <span className="nx-micro nx-world-hl-meta">
                        {item.source}
                        {item.publishedAt ? ` · ${relativeTime(item.publishedAt, Date.now())}` : ''}
                      </span>
                    </span>
                  </button>
                  {onAsk && <AskButton title={item.title} onAsk={onAsk} />}
                </li>
              ))}
            </ul>
          )}
          {feed.attribution && <p className="nx-micro nx-world-credit">{t('world.via', { source: feed.attribution })}</p>}
        </>
      )}
    </section>
  );
}
