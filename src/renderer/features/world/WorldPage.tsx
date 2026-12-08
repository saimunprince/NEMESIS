import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { WorldFeed, WorldFeedItem, WorldSource } from '../../types/ipc';
import { PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { BRIEF_SYSTEM, briefPrompt, briefStep, loadBrief, saveBrief, sourceLabel, type Brief, type BriefRun } from '../../services/world/brief';
import { brainErrorText } from '../../services/brainErrors';
import { WeatherCard } from './WeatherCard';
import { feedView, profileIsEmpty, relativeTime, type FeedView } from './logic';

let runCounter = 0;
const newRunId = () => `world-${Date.now().toString(36)}-${(++runCounter).toString(36)}`;

/**
 * Your world: today's personal brief (written on request by the user's own brain, from their
 * memory and a few web searches) and the day's headlines (world-feed, refreshed by the main
 * process). Every link opens in the system browser.
 */
export function WorldPage({ ipc, onClose, onTalk }: { ipc: IpcClient; onClose: () => void; onTalk: () => void }) {
  return (
    <PageShell id="nx-world" title={t('world.title')} icon="globe" onClose={onClose}>
      <div className="nx-page-body nx-world">
        <BriefColumn ipc={ipc} onTalk={onTalk} />
        <HeadlinesColumn ipc={ipc} />
      </div>
    </PageShell>
  );
}

// ── the personal brief ─────────────────────────────────────────────────────

function BriefColumn({ ipc, onTalk }: { ipc: IpcClient; onTalk: () => void }) {
  const [run, setRun] = useState<BriefRun>(() => {
    const kept = loadBrief(new Date());
    return kept ? { phase: 'done', brief: kept.brief, at: kept.at, memory: kept.memory } : { phase: 'idle' };
  });
  const [profileEmpty, setProfileEmpty] = useState<boolean | null>(null);
  const runRef = useRef(run);
  runRef.current = run;
  /** The run this page still wants (null once stopped, or when the page closes). */
  const wanted = useRef<string | null>(null);

  useEffect(() => {
    void ipc.invoke('memory:status').then((s) => setProfileEmpty(profileIsEmpty(s)));
  }, [ipc]);

  useEffect(
    () =>
      ipc.on('voice-beta:world', (event) => {
        const next = briefStep(runRef.current, event, Date.now());
        if (next === runRef.current) return;
        if (next.phase === 'done') saveBrief(next.brief, next.at, next.memory);
        setRun(next);
      }),
    [ipc],
  );

  // Closing the page mid-brief stops the run: nobody is left to read it.
  useEffect(
    () => () => {
      const now = runRef.current;
      wanted.current = null;
      if (now.phase === 'running') void ipc.invoke('voice-beta:world-stop', { run: now.run });
    },
    [ipc],
  );

  const start = async () => {
    const id = newRunId();
    wanted.current = id;
    setRun({ phase: 'running', run: id, steps: [], memory: null, startedAt: Date.now() });
    const res = await ipc.invoke('voice-beta:world-run', { run: id, system: BRIEF_SYSTEM, prompt: briefPrompt(new Date()) });
    // Stopped while it was still starting: that stop came before main knew the run, so say it again.
    if (res.ok && wanted.current !== id) void ipc.invoke('voice-beta:world-stop', { run: id });
    if (!res.ok) {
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
            <Icon name="spark" size={13} /> {run.phase === 'done' ? t('world.writeAgain') : t('world.write')}
          </button>
        )}
      </header>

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
      {run.phase === 'done' && <BriefView ipc={ipc} brief={run.brief} at={run.at} />}
    </section>
  );
}

function BriefView({ ipc, brief, at }: { ipc: IpcClient; brief: Brief; at: number }) {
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
              <h4>{item.title}</h4>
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

// ── the headlines ──────────────────────────────────────────────────────────

function HeadlinesColumn({ ipc }: { ipc: IpcClient }) {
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
          {!feed.items.length ? (
            feed.refreshing ? (
              <p className="nx-set-loading" role="status">
                <span className="nx-spinner" aria-hidden="true" /> {t('world.fetching')}
              </p>
            ) : (
              <p className="nx-set-empty">{feed.error ? t('world.feedErrorNow') : t('world.noHeadlines')}</p>
            )
          ) : (
            <ul className="nx-world-headlines">
              {feed.items.map((item) => (
                <li key={item.id}>
                  <button type="button" className="nx-world-headline" onClick={() => void open(item)}>
                    {item.image ? <img src={item.image} alt="" width={78} height={54} /> : <span className="nx-world-noimg" aria-hidden="true" />}
                    <span className="nx-world-hl-text">
                      <span className="nx-world-hl-title">{item.title}</span>
                      <span className="nx-micro nx-world-hl-meta">
                        {item.source}
                        {item.publishedAt ? ` · ${relativeTime(item.publishedAt, Date.now())}` : ''}
                      </span>
                    </span>
                  </button>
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
