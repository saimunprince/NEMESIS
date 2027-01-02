import { MemoryFiles } from './MemoryFiles';
import { MemoryPhotos } from './MemoryPhotos';
import { MemoryCommitments } from './MemoryCommitments';
import { Blank } from '../../components/Blank';
import { useEffect, useId, useState } from 'react';
import { formatNumber, t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { MemoryEvent, MemoryEvidence, MemoryStatusOn, ReviewDraft } from '../../types/ipc';
import { ConfirmButton, PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { Group, LoadError, Loading, SaveStatus, Toggle, useSaveState } from '../settings/ui';
import { ViewSwitch } from '../../components/ViewSwitch';
import { Select } from '../../components/Select';
import {
  FILTERS,
  SOURCE_HINTS,
  SOURCE_LABELS,
  confidenceText,
  dateText,
  describeEvent,
  embeddingLine,
  embeddingPercent,
  errorOf,
  fromRow,
  isMaybe,
  marksFrom,
  typeLabel,
  type Filter,
  type MemoryView,
} from './logic';
import { useMemory } from './useMemory';
import { MemoryMap } from './MemoryMap';
import { useAlignedBlanks } from '../../hooks/useAlignedBlanks';
import '../../styles/polish-design-pages2.css';
import { onMemoryFocus, takeMemoryFocus } from '../assist/memoryFocus';
import { OPEN_PAGE_EVENT } from '../character/CharacterRow';
import { formFromDraft, requestSkillDraft } from '../skills/skillDraft';
import '../../styles/polish-design-left.css';

export function MemoryPage({ ipc, onClose }: { ipc: IpcClient; onClose: () => void }) {
  const mem = useMemory(ipc);
  const [selected, setSelected] = useState<number | null>(takeMemoryFocus);
  const [view, setView] = useState<'list' | 'map'>('list');
  const [shelf, setShelf] = useState<'facts' | 'files' | 'photos'>('facts');
  // "Open in Memory" from a reply's memories chip (features/assist/MemoriesChip).
  useEffect(() => onMemoryFocus((id) => { setShelf('facts'); setSelected(id); }), []);
  const status = mem.state.kind === 'ready' ? mem.state.status : null;
  useAlignedBlanks('nx-memory');

  return (
    <PageShell
      id="nx-memory"
      title={t('nav.memory')}
      icon="memory"
      onClose={onClose}
      actions={
        <ViewSwitch
          className="nx-mem-shelves"
          label={t('shelf.label')}
          value={shelf}
          choices={(['facts', 'files', 'photos'] as const).map((id) => ({ value: id, label: t(`shelf.${id}`) }))}
          onChange={setShelf}
        />
      }
    >
      {shelf === 'files' && <MemoryFiles ipc={ipc} />}
      {shelf === 'photos' && <MemoryPhotos ipc={ipc} />}
      {shelf === 'facts' && mem.state.kind === 'loading' && (
        <div className="nx-page-pad">
          <Loading what={t('load.memory')} />
        </div>
      )}
      {shelf === 'facts' && mem.state.kind === 'error' && (
        <div className="nx-page-pad">
          <LoadError text={mem.state.text} onRetry={() => void mem.refresh()} />
        </div>
      )}
      {shelf === 'facts' && mem.state.kind === 'off' && (
        <div className="nx-page-pad">
          <p className="nx-set-empty">{t('memory.offPage', { why: mem.state.reason ? ` (${mem.state.reason.replace(/_/g, ' ')})` : '' })}</p>
        </div>
      )}
      {shelf === 'facts' && status && (
        <div className="nx-page-body nx-mem">
          <aside className="nx-mem-side" aria-label={t('memory.controls')}>
            <OverviewCard ipc={ipc} status={status} onChanged={() => void mem.refresh()} />
            <MemoryCommitments ipc={ipc} />
            {(status.review?.drafts ?? 0) > 0 && <DraftsCard ipc={ipc} count={status.review?.drafts ?? 0} paused={status.paused} onChanged={() => void mem.refresh()} />}
            <AddCard ipc={ipc} paused={status.paused} onAdded={() => void mem.refresh()} />
            <EmbeddingsCard ipc={ipc} status={status} onChanged={() => void mem.loadStatus()} />
            <TransferCard ipc={ipc} onImported={() => void mem.refresh()} />
          </aside>
          <section className="nx-mem-main" aria-label={t('memory.memories')}>
            <SearchBar busy={mem.searching} active={mem.search?.query ?? ''} onSearch={(q) => void mem.runSearch(q, status.paused)} />
            {!mem.search && (
              <ViewSwitch<Filter>
                showLabel
                label={t('todos.show')}
                value={mem.filter}
                choices={FILTERS.map((f) => ({ value: f.id, label: f.label }))}
                onChange={(f) => {
                  setSelected(null);
                  mem.changeFilter(f);
                }}
              />
            )}
            {mem.search && (
              <p className="nx-mem-searchnote" role="status">
                {t('memory.found', { count: mem.items.length, query: mem.search.query })}
                {' · '}
                {mem.search.semantic ? t('memory.byMeaning') : mem.search.local ? t('memory.byExact') : t('memory.byWords')}
              </p>
            )}
            {mem.listError && <p className="nx-set-hint" data-kind="error" role="alert">{mem.listError}</p>}
            <ViewSwitch<'list' | 'map'>
              showLabel
              label={t('memory.view')}
              value={view}
              choices={[
                { value: 'list', label: t('memory.viewList') },
                { value: 'map', label: t('memory.viewMap') },
              ]}
              onChange={setView}
            />
            {view === 'map' ? (
              <MemoryMap items={mem.items} selected={selected} onSelect={setSelected} empty={mem.search ? t('memory.nothingFound') : emptyText(mem.filter)} />
            ) : (
              <MemoryList items={mem.items} selected={selected} onSelect={setSelected} empty={mem.search ? t('memory.nothingFound') : emptyText(mem.filter)} />
            )}
          </section>
          <section className="nx-mem-detail" aria-label={t('memory.details')}>
            {selected == null ? (
              <Blank icon="memory">{t('memory.pick')}</Blank>
            ) : (
              <MemoryDetail key={selected} ipc={ipc} id={selected} paused={status.paused} onChanged={() => void mem.refresh()} onGone={() => setSelected(null)} />
            )}
          </section>
        </div>
      )}
    </PageShell>
  );
}

function emptyText(filter: Filter): string {
  if (filter === 'pinned') return t('memory.empty.pinned');
  if (filter === 'maybe') return t('memory.empty.maybe');
  if (filter === 'replaced') return t('memory.empty.replaced');
  return t('memory.empty.current');
}

function OverviewCard({ ipc, status, onChanged }: { ipc: IpcClient; status: MemoryStatusOn; onChanged: () => void }) {
  const save = useSaveState();
  const setPaused = async (paused: boolean) => {
    save.saving();
    const res = await ipc.invoke('memory:set-paused', { paused });
    const err = errorOf(res);
    if (err) save.failed(err);
    else save.saved(paused ? t('memory.pausedNote') : t('memory.onAgain'));
    onChanged();
  };
  // Plan D4: off until the owner turns it on, because it spends model calls.
  const setReview = async (enabled: boolean) => {
    save.saving();
    const res = await ipc.invoke('memory:set-review', { enabled });
    const err = errorOf(res);
    if (err) save.failed(err);
    else save.saved(enabled ? t('memory.review.on') : t('memory.review.off'));
    onChanged();
  };
  // Intelligence plan I1 / I2: both off until the owner turns them on.
  const setOption = async (name: 'stateCard' | 'corrections' | 'backupMirror', enabled: boolean) => {
    save.saving();
    const res = await ipc.invoke('memory:set-option', { name, enabled });
    const err = errorOf(res);
    if (err) save.failed(err);
    else save.saved(t(`memory.${name}.${enabled ? 'on' : 'off'}`));
    onChanged();
  };
  const s = status.stats;
  return (
    <Group title={t('memory.overview')}>
      <dl className="nx-mem-stats">
        <div>
          <dt>{t('memory.memories')}</dt>
          <dd>{formatNumber(s.memories)}</dd>
        </div>
        <div>
          <dt>{t('memory.filter.maybe')}</dt>
          <dd>{formatNumber(s.candidates)}</dd>
        </div>
        <div>
          <dt>{t('memory.pinned')}</dt>
          <dd>
            {formatNumber(status.pinned.count)}
            <small>/{formatNumber(status.pinned.max)}</small>
          </dd>
        </div>
        <div>
          <dt>{t('memory.conversations')}</dt>
          <dd>{formatNumber(s.sessions)}</dd>
        </div>
      </dl>
      <Toggle label={t('memory.pause')} checked={status.paused} disabled={save.busy} onChange={(on) => void setPaused(on)} hint={t('memory.pauseHint')} fold />
      {status.digest && <SpendRow ipc={ipc} digest={status.digest} save={save} onChanged={onChanged} />}
      {status.review && (
        <Toggle label={t('memory.review.label')} checked={status.review.enabled} disabled={save.busy} onChange={(on) => void setReview(on)} hint={t('memory.review.hint')} fold />
      )}
      {status.stateCard && (
        <Toggle label={t('memory.stateCard.label')} checked={status.stateCard.enabled} disabled={save.busy} onChange={(on) => void setOption('stateCard', on)} hint={t('memory.stateCard.hint')} fold />
      )}
      {status.corrections && (
        <Toggle label={t('memory.corrections.label')} checked={status.corrections.enabled} disabled={save.busy} onChange={(on) => void setOption('corrections', on)} hint={t('memory.corrections.hint')} fold />
      )}
      {status.mirror && (
        <Toggle label={t('memory.backupMirror.label')} checked={status.mirror.enabled} disabled={save.busy} onChange={(on) => void setOption('backupMirror', on)} hint={t('memory.backupMirror.hint', { folder: status.mirror.folder ?? '' })} fold />
      )}
      <SaveStatus state={save.state} />
    </Group>
  );
}

const CAP_CHOICES = ['0', '0.25', '0.5', '1', '2', '5'];

/** Plan R6: what memory upkeep cost this month, and the monthly limit. */
function SpendRow({ ipc, digest, save, onChanged }: {
  ipc: IpcClient;
  digest: NonNullable<MemoryStatusOn['digest']>;
  save: ReturnType<typeof useSaveState>;
  onChanged: () => void;
}) {
  const labelId = useId();
  const cap = String(digest.monthlyCapUsd);
  const values = CAP_CHOICES.includes(cap) ? CAP_CHOICES : [...CAP_CHOICES, cap].sort((a, b) => Number(a) - Number(b));
  const options = values.map((v) => ({ value: v, label: v === '0' ? t('memory.spend.off') : `$${Number(v).toFixed(2)}` }));
  const setCap = async (value: string) => {
    save.saving();
    const res = await ipc.invoke('memory:set-digest-cap', { usd: Number(value) });
    const err = errorOf(res);
    if (err) save.failed(err);
    else save.saved(t('memory.spend.saved'));
    onChanged();
  };
  return (
    <div className="nx-mem-spend">
      <div>
        <span id={labelId}>{t('memory.spend.label')}</span>
        <small>{t('memory.spend.used', { spent: `$${digest.spentThisMonthUsd.toFixed(4)}` })}</small>
      </div>
      <Select aria-labelledby={labelId} value={cap} options={options} disabled={save.busy} onChange={(v) => void setCap(v)} />
    </div>
  );
}

/** Plan D4: what the look back after a task suggested. Nothing is kept until the user approves it. */
function DraftsCard({ ipc, count, paused, onChanged }: { ipc: IpcClient; count: number; paused: boolean; onChanged: () => void }) {
  const [items, setItems] = useState<ReviewDraft[] | null>(null);
  const [error, setError] = useState('');
  // The memory draft being edited before Approve (one at a time), and its text.
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const editBase = useId();
  const act = useSaveState();
  const load = async () => {
    const res = await ipc.invoke('memory:review-drafts');
    if (res && res.ok === true) {
      setItems(res.items);
      setError('');
    } else setError(errorOf(res, t('memory.drafts.loadError')));
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);

  const approve = async (d: ReviewDraft) => {
    // Edited: the user's own text is saved instead of the draft's (empty is refused, not replaced by the draft).
    const edited = editing && editing.id === d.id ? editing.text.trim() : null;
    if (edited === '') return act.failed(t('memory.r.empty'));
    act.saving();
    const res = await ipc.invoke('memory:review-approve', edited !== null && d.kind === 'memory' && edited !== d.text ? { id: d.id, text: edited } : { id: d.id });
    const r = res as { ok?: boolean; message?: string };
    if (r && r.ok === true) {
      act.saved(t('memory.drafts.approved'));
      if (edited !== null) setEditing(null);
    } else act.failed(r?.message || errorOf(res, t('common.notSavedPlain')));
    onChanged();
  };
  const dismiss = async (d: ReviewDraft, note = true) => {
    if (note) act.saving();
    const res = await ipc.invoke('memory:review-dismiss', { id: d.id });
    const err = errorOf(res);
    if (err) act.failed(err);
    else if (note) act.saved(t('memory.drafts.dismissed'));
    onChanged();
  };
  // A skill is never saved here: it opens in the Skills editor, whose Save asks as always.
  const openSkill = (d: Extract<ReviewDraft, { kind: 'skill' }>) => {
    requestSkillDraft(formFromDraft(d));
    window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'skills' }));
    void dismiss(d, false);
  };

  return (
    <Group title={t('memory.drafts.title')} hint={t('memory.drafts.hint')} fold>
      {error && <LoadError text={error} onRetry={() => void load()} />}
      {items && (
        <ul className="nx-mem-drafts">
          {items.map((d) => (
            <li key={d.id} className="nx-mem-draft">
              <span className="nx-badge" data-tone="plain">
                {d.kind === 'memory' ? t('memory.drafts.memory') : t('memory.drafts.skill')}
              </span>
              {d.kind === 'memory' && editing?.id === d.id ? (
                <div className="nx-set-form nx-mem-edit">
                  <label className="nx-set-label" htmlFor={`${editBase}-${d.id}`}>
                    {t('memory.drafts.editLabel')}
                  </label>
                  <textarea
                    id={`${editBase}-${d.id}`}
                    className="nx-input nx-textarea"
                    rows={3}
                    value={editing.text}
                    maxLength={1200}
                    onChange={(e) => setEditing({ id: d.id, text: e.target.value })}
                  />
                </div>
              ) : d.kind === 'memory' ? (
                <p className="nx-mem-fulltext">{d.text}</p>
              ) : (
                <p className="nx-mem-fulltext">
                  <strong>{d.name}</strong> · {d.description}
                </p>
              )}
              <p className="nx-set-hint">{t('memory.drafts.quote', { quote: d.quote })}</p>
              {d.outside && (
                <p className="nx-set-hint" data-kind="error">
                  {t('memory.drafts.outside')}
                </p>
              )}
              <div className="nx-set-actions">
                {d.kind === 'memory' ? (
                  <>
                    <button type="button" className="nx-btn nx-btn-primary nx-btn-small" disabled={paused || act.busy} title={paused ? t('why.memoryPaused') : undefined} onClick={() => void approve(d)}>
                      {t('memory.drafts.approve')}
                    </button>
                    {editing?.id === d.id ? (
                      <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" disabled={act.busy} onClick={() => setEditing(null)}>
                        {t('common.cancel')}
                      </button>
                    ) : (
                      <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" disabled={paused || act.busy} title={paused ? t('why.memoryPaused') : undefined} onClick={() => setEditing({ id: d.id, text: d.text })}>
                        {t('common.edit')}
                      </button>
                    )}
                  </>
                ) : (
                  <button type="button" className="nx-btn nx-btn-primary nx-btn-small" disabled={act.busy} onClick={() => openSkill(d)}>
                    {t('memory.drafts.openSkill')}
                  </button>
                )}
                <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" disabled={act.busy} onClick={() => void dismiss(d)}>
                  {t('memory.drafts.dismiss')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <SaveStatus state={act.state} />
    </Group>
  );
}

function AddCard({ ipc, paused, onAdded }: { ipc: IpcClient; paused: boolean; onAdded: () => void }) {
  const [text, setText] = useState('');
  const [pin, setPin] = useState(false);
  const save = useSaveState();
  const inputId = useId();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return save.failed(t('memory.r.empty'));
    save.saving();
    const res = await ipc.invoke('memory:remember', { text: text.trim(), source: 'user', pin });
    const r = res as { ok?: boolean; message?: string; reason?: string };
    if (r && r.ok === true) {
      save.saved(r.message || t('memory.savedTo'));
      setText('');
      setPin(false);
      onAdded();
    } else save.failed(r?.message || errorOf(res, t('common.notSavedPlain')));
  };
  return (
    <Group title={t('memory.add')}>
      <form className="nx-set-form nx-mem-add" onSubmit={(e) => void submit(e)}>
        <label className="nx-set-label" htmlFor={inputId}>
          {t('memory.addLabel')}
        </label>
        <textarea id={inputId} className="nx-input nx-textarea" rows={3} value={text} maxLength={1200} disabled={paused} onChange={(e) => setText(e.target.value)} placeholder={t('memory.addPlaceholder')} />
        <label className="nx-check">
          <input type="checkbox" checked={pin} disabled={paused} onChange={(e) => setPin(e.target.checked)} />
          <span>{t('memory.alwaysPin')}</span>
        </label>
        <div className="nx-set-actions">
          <button type="submit" className="nx-btn nx-btn-primary nx-btn-small" disabled={paused || save.busy} title={paused ? t('why.memoryPaused') : undefined}>
            <Icon name="plus" size={14} /> {t('memory.remember')}
          </button>
        </div>
        <SaveStatus state={save.state} />
      </form>
    </Group>
  );
}

function EmbeddingsCard({ ipc, status, onChanged }: { ipc: IpcClient; status: MemoryStatusOn; onChanged: () => void }) {
  const e = status.embeddings;
  const [model, setModel] = useState(e?.model ?? '');
  const save = useSaveState();
  const modelId = useId();
  useEffect(() => setModel(e?.model ?? ''), [e?.model]);
  const reindex = async () => {
    save.saving();
    const res = await ipc.invoke('memory:embed-reindex');
    if (res && typeof res === 'object' && 'indexed' in res && typeof res.indexed === 'number') {
      save.saved(res.reason === 'paused' ? t('memory.indexPaused') : res.reason === 'off' ? t('memory.indexOff') : t('memory.indexed', { count: res.indexed }));
    } else save.failed(errorOf(res, t('memory.indexError')));
    onChanged();
  };
  const saveModel = async (ev: React.FormEvent) => {
    ev.preventDefault();
    save.saving();
    const res = await ipc.invoke('memory:embed-model', { model: model.trim() });
    const err = errorOf(res);
    if (err) save.failed(err);
    else save.saved(t('memory.modelSet', { model: (res as { model?: string }).model || model.trim() }));
    onChanged();
  };
  const pct = embeddingPercent(e);
  return (
    <Group title={t('memory.meaning')} hint={t('memory.meaningHint')} fold>
      <p className="nx-mem-embed" data-state={e?.state}>
        {embeddingLine(e)}
      </p>
      {e?.enabled && (
        <div className="nx-meter" role="progressbar" aria-label={t('memory.indexedLabel')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <span style={{ width: `${pct}%` }} />
        </div>
      )}
      {e?.lastError && <p className="nx-set-hint" data-kind="error">{e.lastError}</p>}
      <form className="nx-set-inline" onSubmit={(ev) => void saveModel(ev)}>
        <label className="nx-visually-hidden" htmlFor={modelId}>
          {t('memory.embedModel')}
        </label>
        <input id={modelId} className="nx-input" value={model} onChange={(ev) => setModel(ev.target.value)} placeholder={t('memory.embedModel')} spellCheck={false} />
        <button type="submit" className="nx-btn nx-btn-small" disabled={save.busy || model.trim() === (e?.model ?? '')}>
          {t('memory.use')}
        </button>
      </form>
      <button type="button" className="nx-btn nx-btn-small" onClick={() => void reindex()} disabled={save.busy || !e?.enabled}>
        <Icon name="refresh" size={14} /> {t('memory.indexNow')}
      </button>
      <SaveStatus state={save.state} />
    </Group>
  );
}

function TransferCard({ ipc, onImported }: { ipc: IpcClient; onImported: () => void }) {
  const save = useSaveState();
  const doExport = async () => {
    save.saving();
    const res = await ipc.invoke('memory:export');
    if (res && res.ok === true) save.saved(t('memory.exported', { file: res.file }));
    else if ((res as { reason?: string }).reason === 'cancelled') save.reset();
    else save.failed(errorOf(res, t('memory.exportFailed')));
  };
  const doImport = async () => {
    save.saving();
    const res = await ipc.invoke('memory:import');
    if (res && res.ok === true) {
      save.saved(t('memory.imported', { added: res.added ?? 0, skipped: res.skipped ?? 0 }));
      onImported();
    } else if ((res as { reason?: string }).reason === 'cancelled') save.reset();
    else save.failed(errorOf(res, t('memory.importFailed')));
  };
  // A copy of the whole store, made now, beside the ones Jarvis makes by itself.
  const doBackup = async () => {
    save.saving();
    const res = await ipc.invoke('memory:backup');
    if (res && res.ok === true) save.saved(t('memory.backedUp', { file: res.file }));
    else save.failed(errorOf(res, t('memory.backupFailed')));
  };
  return (
    <Group title={t('memory.file')} hint={t('memory.fileHint')} fold>
      <div className="nx-set-actions">
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void doExport()} disabled={save.busy}>
          {t('memory.export')}
        </button>
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void doImport()} disabled={save.busy}>
          {t('memory.import')}
        </button>
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void doBackup()} disabled={save.busy}>
          {t('memory.backupNow')}
        </button>
      </div>
      <SaveStatus state={save.state} />
    </Group>
  );
}

function SearchBar({ busy, active, onSearch }: { busy: boolean; active: string; onSearch: (q: string) => void }) {
  const [q, setQ] = useState(active);
  const id = useId();
  return (
    <form
      className="nx-mem-search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        onSearch(q);
      }}
    >
      <label className="nx-visually-hidden" htmlFor={id}>
        {t('memory.search')}
      </label>
      <Icon name="search" size={16} className="nx-mem-search-icon" />
      <input id={id} className="nx-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('memory.searchPlaceholder')} />
      <button type="submit" className="nx-btn nx-btn-small" disabled={busy}>
        {busy ? t('memory.searching') : t('memory.searchBtn')}
      </button>
      {active && (
        <button
          type="button"
          className="nx-btn nx-btn-ghost nx-btn-small"
          onClick={() => {
            setQ('');
            onSearch('');
          }}
        >
          {t('memory.clear')}
        </button>
      )}
    </form>
  );
}

function SourceBadge({ m }: { m: MemoryView }) {
  return (
    <span className="nx-badge" data-tone={m.source === 'user_said' ? 'good' : isMaybe(m) ? 'warn' : 'plain'} title={SOURCE_HINTS[m.source]}>
      {isMaybe(m) && m.source !== 'inferred' ? t('memory.maybeOf', { label: SOURCE_LABELS[m.source] }) : SOURCE_LABELS[m.source]}
    </span>
  );
}

function MemoryList({ items, selected, onSelect, empty }: { items: MemoryView[]; selected: number | null; onSelect: (id: number) => void; empty: string }) {
  if (!items.length) return <Blank icon="memory">{empty}</Blank>;
  return (
    <ul className="nx-mem-list">
      {items.map((m) => (
        <li key={m.id}>
          <button type="button" className="nx-mem-item" aria-current={selected === m.id ? 'true' : undefined} onClick={() => onSelect(m.id)}>
            <span className="nx-mem-text">
              {m.pinned && <Icon name="pin" size={13} className="nx-mem-pin" />}
              {m.text}
            </span>
            <span className="nx-mem-meta">
              <SourceBadge m={m} />
              <span className="nx-badge" data-tone="plain">
                {typeLabel(m.type)}
              </span>
              {m.status === 'superseded' && (
                <span className="nx-badge" data-tone="bad">
                  {t('memory.filter.replaced')}
                </span>
              )}
              <span className="nx-mem-when">{t('memory.sure', { pct: confidenceText(m.confidence) })}</span>
              {m.createdAt && <span className="nx-mem-when">{dateText(m.createdAt)}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

type Detail = { memory: MemoryView; evidence: MemoryEvidence[]; history: MemoryEvent[] };

function MemoryDetail({ ipc, id, paused, onChanged, onGone }: { ipc: IpcClient; id: number; paused: boolean; onChanged: () => void; onGone: () => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const act = useSaveState();
  const editId = useId();

  const load = async () => {
    const res = await ipc.invoke('memory:detail', { id });
    if (res && res.ok === true) {
      setDetail({ memory: fromRow(res.memory), evidence: res.evidence ?? [], history: res.history ?? [] });
      setError('');
    } else setError(errorOf(res, t('memory.openError')));
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (error) return <LoadError text={error} onRetry={() => void load()} />;
  if (!detail) return <Loading what={t('load.memory')} />;
  const m = detail.memory;
  const marks = marksFrom(detail.history, m);

  const done = async (res: unknown, note: string) => {
    const err = errorOf(res);
    if (err) {
      act.failed(err);
      return false;
    }
    act.saved(note);
    onChanged();
    return true;
  };

  const pin = async () => {
    act.saving();
    if (await done(await ipc.invoke('memory:pin', { id, pinned: !m.pinned }), m.pinned ? t('memory.unpinned') : t('memory.pinnedNote'))) void load();
  };
  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return act.failed(t('memory.r.empty'));
    act.saving();
    if (await done(await ipc.invoke('memory:update', { id, patch: { text: draft.trim() } }), t('memory.editedNote'))) {
      setEditing(false);
      void load();
    }
  };
  const forget = async (hard: boolean) => {
    act.saving();
    if (await done(await ipc.invoke('memory:forget', { id, hard }), hard ? t('memory.erased') : t('memory.forgotten'))) onGone();
  };

  return (
    <article className="nx-mem-card" aria-labelledby={`${editId}-h`}>
      <h3 id={`${editId}-h`} className="nx-micro">
        {typeLabel(m.type)} · #{m.id}
      </h3>
      {editing ? (
        <form className="nx-set-form nx-mem-edit" onSubmit={(e) => void saveEdit(e)}>
          <label className="nx-set-label" htmlFor={editId}>
            {t('memory.text')}
          </label>
          <textarea id={editId} className="nx-input nx-textarea" rows={4} value={draft} maxLength={1200} onChange={(e) => setDraft(e.target.value)} />
          <div className="nx-set-actions">
            <button type="submit" className="nx-btn nx-btn-primary nx-btn-small" disabled={act.busy}>
              {t('common.save')}
            </button>
            <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      ) : (
        <p className="nx-mem-fulltext">{m.text}</p>
      )}

      <div className="nx-mem-marks">
        <SourceBadge m={m} />
        {m.pinned && (
          <span className="nx-badge" data-tone="accent">
            {t('memory.filter.pinned')}
          </span>
        )}
        {marks.replaced && (
          <span className="nx-badge" data-tone="bad">
            {t('memory.ev.supersede')}
          </span>
        )}
        {marks.contradicted && (
          <span className="nx-badge" data-tone="warn">
            {t('memory.contradicted')}
          </span>
        )}
      </div>

      <dl className="nx-mem-facts">
        <div>
          <dt>{t('memory.whereFrom')}</dt>
          <dd>{SOURCE_HINTS[m.source]}</dd>
        </div>
        <div>
          <dt>{t('memory.howSure')}</dt>
          <dd>{confidenceText(m.confidence)}</dd>
        </div>
        <div>
          <dt>{t('memory.savedAt')}</dt>
          <dd>{dateText(m.createdAt, true)}</dd>
        </div>
        <div>
          <dt>{t('memory.lastChanged')}</dt>
          <dd>{dateText(m.updatedAt, true)}</dd>
        </div>
      </dl>

      {detail.evidence.some((ev) => ev.quote || ev.turn_text) && (
        <div className="nx-mem-evidence">
          <h4 className="nx-micro">{t('memory.whatSaid')}</h4>
          {detail.evidence
            .filter((ev) => ev.quote || ev.turn_text)
            .slice(0, 3)
            .map((ev) => (
              <blockquote key={ev.id}>
                “{ev.quote || ev.turn_text}”{ev.turn_ts ? <cite> · {dateText(ev.turn_ts, true)}</cite> : null}
              </blockquote>
            ))}
        </div>
      )}

      {m.status !== 'retracted' && (
        <div className="nx-set-actions nx-mem-actions">
          {!editing && (
            <button
              type="button"
              className="nx-btn nx-btn-small nx-mem-act-short"
              title={t('common.edit')}
              disabled={paused || act.busy}
              onClick={() => {
                setDraft(m.text);
                setEditing(true);
              }}
            >
              <Icon name="edit" size={14} /> <span className="nx-mem-act-label">{t('common.edit')}</span>
            </button>
          )}
          {m.status === 'active' && (
            <button type="button" className="nx-btn nx-btn-small nx-mem-act-short" title={m.pinned ? t('memory.unpin') : t('memory.pin')} onClick={() => void pin()} disabled={paused || act.busy} aria-pressed={m.pinned}>
              <Icon name="pin" size={14} /> <span className="nx-mem-act-label">{m.pinned ? t('memory.unpin') : t('memory.pin')}</span>
            </button>
          )}
          <ConfirmButton label={<><Icon name="trash" size={14} /> {t('memory.forget')}</>} question={t('memory.forgetQ')} yes={t('memory.forget')} disabled={act.busy} onConfirm={() => void forget(false)} />
          <ConfirmButton label={t('memory.eraseAll')} question={t('memory.eraseQ')} yes={t('memory.erase')} disabled={act.busy} onConfirm={() => void forget(true)} />
        </div>
      )}
      <SaveStatus state={act.state} />

      {detail.history.length > 0 && (
        <div className="nx-mem-history">
          <h4 className="nx-micro">{t('memory.history')}</h4>
          <ol>
            {detail.history.map((e) => (
              <li key={e.id} data-op={e.op}>
                <span>{describeEvent(e)}</span>
                <time>{dateText(e.ts, true)}</time>
              </li>
            ))}
          </ol>
        </div>
      )}
    </article>
  );
}
