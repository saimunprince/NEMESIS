import { useEffect, useId, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { MemoryEvent, MemoryEvidence, MemoryStatusOn } from '../../types/ipc';
import { ConfirmButton, PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { Group, LoadError, Loading, SaveStatus, Segmented, Toggle, useSaveState } from '../settings/ui';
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

export function MemoryPage({ ipc, onClose }: { ipc: IpcClient; onClose: () => void }) {
  const mem = useMemory(ipc);
  const [selected, setSelected] = useState<number | null>(null);
  const status = mem.state.kind === 'ready' ? mem.state.status : null;

  return (
    <PageShell id="nx-memory" title="Memory" icon="memory" onClose={onClose}>
      {mem.state.kind === 'loading' && (
        <div className="nx-page-pad">
          <Loading what="memory" />
        </div>
      )}
      {mem.state.kind === 'error' && (
        <div className="nx-page-pad">
          <LoadError text={mem.state.text} onRetry={() => void mem.refresh()} />
        </div>
      )}
      {mem.state.kind === 'off' && (
        <div className="nx-page-pad">
          <p className="nx-set-empty">Memory is not running in this app{mem.state.reason ? ` (${mem.state.reason.replace(/_/g, ' ')})` : ''}. Conversations still work; nothing is remembered between them.</p>
        </div>
      )}
      {status && (
        <div className="nx-page-body nx-mem">
          <aside className="nx-mem-side" aria-label="Memory controls">
            <OverviewCard ipc={ipc} status={status} onChanged={() => void mem.refresh()} />
            <AddCard ipc={ipc} paused={status.paused} onAdded={() => void mem.refresh()} />
            <EmbeddingsCard ipc={ipc} status={status} onChanged={() => void mem.loadStatus()} />
            <TransferCard ipc={ipc} onImported={() => void mem.refresh()} />
          </aside>
          <section className="nx-mem-main" aria-label="Memories">
            <SearchBar busy={mem.searching} active={mem.search?.query ?? ''} onSearch={(q) => void mem.runSearch(q, status.paused)} />
            {!mem.search && (
              <Segmented<Filter>
                label="Show"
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
                {mem.items.length} found for “{mem.search.query}”
                {mem.search.semantic ? ' · by words and meaning' : mem.search.local ? ' · memory is paused, so only exact words' : ' · by words'}
              </p>
            )}
            {mem.listError && <p className="nx-set-hint" data-kind="error" role="alert">{mem.listError}</p>}
            <MemoryList items={mem.items} selected={selected} onSelect={setSelected} empty={mem.search ? 'Nothing found. Try other words.' : emptyText(mem.filter)} />
          </section>
          <section className="nx-mem-detail" aria-label="Memory details">
            {selected == null ? (
              <p className="nx-set-empty">Pick a memory to see where it came from, edit it, or forget it.</p>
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
  if (filter === 'pinned') return 'Nothing is set to always remember. Open a memory and pin it.';
  if (filter === 'maybe') return 'No guesses waiting: everything here is something you said.';
  if (filter === 'replaced') return 'No memory has been replaced by a newer one yet.';
  return 'No memories yet. Tell Jarvis “remember that…”, or add one on the left.';
}

function OverviewCard({ ipc, status, onChanged }: { ipc: IpcClient; status: MemoryStatusOn; onChanged: () => void }) {
  const save = useSaveState();
  const setPaused = async (paused: boolean) => {
    save.saving();
    const res = await ipc.invoke('memory:set-paused', { paused });
    const err = errorOf(res);
    if (err) save.failed(err);
    else save.saved(paused ? 'Paused: nothing new is saved or recalled.' : 'Memory is on again.');
    onChanged();
  };
  const s = status.stats;
  return (
    <Group title="Overview">
      <dl className="nx-mem-stats">
        <div>
          <dt>Memories</dt>
          <dd>{s.memories}</dd>
        </div>
        <div>
          <dt>Maybe</dt>
          <dd>{s.candidates}</dd>
        </div>
        <div>
          <dt>Pinned</dt>
          <dd>
            {status.pinned.count}
            <small>/{status.pinned.max}</small>
          </dd>
        </div>
        <div>
          <dt>Conversations</dt>
          <dd>{s.sessions}</dd>
        </div>
      </dl>
      <Toggle label="Pause memory" checked={status.paused} disabled={save.busy} onChange={(on) => void setPaused(on)} hint="While paused, Jarvis neither saves nor recalls anything." />
      <SaveStatus state={save.state} />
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
    if (!text.trim()) return save.failed('Write something first.');
    save.saving();
    const res = await ipc.invoke('memory:remember', { text: text.trim(), source: 'user', pin });
    const r = res as { ok?: boolean; message?: string; reason?: string };
    if (r && r.ok === true) {
      save.saved(r.message || 'Saved to memory.');
      setText('');
      setPin(false);
      onAdded();
    } else save.failed(r?.message || errorOf(res, 'Not saved.'));
  };
  return (
    <Group title="Add a memory">
      <form className="nx-set-form nx-mem-add" onSubmit={(e) => void submit(e)}>
        <label className="nx-set-label" htmlFor={inputId}>
          Something Jarvis should know
        </label>
        <textarea id={inputId} className="nx-input nx-textarea" rows={3} value={text} maxLength={1200} disabled={paused} onChange={(e) => setText(e.target.value)} placeholder="e.g. My sister's name is Rina" />
        <label className="nx-check">
          <input type="checkbox" checked={pin} disabled={paused} onChange={(e) => setPin(e.target.checked)} />
          <span>Always remember (pin)</span>
        </label>
        <div className="nx-set-actions">
          <button type="submit" className="nx-btn nx-btn-primary nx-btn-small" disabled={paused || save.busy}>
            <Icon name="plus" size={14} /> Remember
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
      save.saved(res.reason === 'paused' ? 'Memory is paused, so nothing was indexed.' : res.reason === 'off' ? 'Meaning search is off.' : `Indexed ${res.indexed} more.`);
    } else save.failed(errorOf(res, 'Could not start indexing.'));
    onChanged();
  };
  const saveModel = async (ev: React.FormEvent) => {
    ev.preventDefault();
    save.saving();
    const res = await ipc.invoke('memory:embed-model', { model: model.trim() });
    const err = errorOf(res);
    if (err) save.failed(err);
    else save.saved(`Model set: ${(res as { model?: string }).model || model.trim()}. Indexing starts in the background.`);
    onChanged();
  };
  const pct = embeddingPercent(e);
  return (
    <Group title="Meaning search" hint="Finds memories by meaning, not just exact words, using an embedding model on your Ollama server (Settings → AI brain).">
      <p className="nx-mem-embed" data-state={e?.state}>
        {embeddingLine(e)}
      </p>
      {e?.enabled && (
        <div className="nx-meter" role="progressbar" aria-label="Memories indexed" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <span style={{ width: `${pct}%` }} />
        </div>
      )}
      {e?.lastError && <p className="nx-set-hint" data-kind="error">{e.lastError}</p>}
      <form className="nx-set-inline" onSubmit={(ev) => void saveModel(ev)}>
        <label className="nx-visually-hidden" htmlFor={modelId}>
          Embedding model
        </label>
        <input id={modelId} className="nx-input" value={model} onChange={(ev) => setModel(ev.target.value)} placeholder="Embedding model" spellCheck={false} />
        <button type="submit" className="nx-btn nx-btn-small" disabled={save.busy || model.trim() === (e?.model ?? '')}>
          Use
        </button>
      </form>
      <button type="button" className="nx-btn nx-btn-small" onClick={() => void reindex()} disabled={save.busy || !e?.enabled}>
        <Icon name="refresh" size={14} /> Index now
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
    if (res && res.ok === true) save.saved(`Exported to ${res.file}`);
    else if ((res as { reason?: string }).reason === 'cancelled') save.reset();
    else save.failed(errorOf(res, 'Export failed.'));
  };
  const doImport = async () => {
    save.saving();
    const res = await ipc.invoke('memory:import');
    if (res && res.ok === true) {
      save.saved(`Imported: ${res.added ?? 0} new, ${res.skipped ?? 0} already there.`);
      onImported();
    } else if ((res as { reason?: string }).reason === 'cancelled') save.reset();
    else save.failed(errorOf(res, 'Import failed.'));
  };
  return (
    <Group title="Your file" hint="Export saves every memory to a JSON file you keep. Import adds a file back; nothing already here is removed.">
      <div className="nx-set-actions">
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void doExport()} disabled={save.busy}>
          Export…
        </button>
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void doImport()} disabled={save.busy}>
          Import…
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
        Search memories
      </label>
      <Icon name="search" size={16} className="nx-mem-search-icon" />
      <input id={id} className="nx-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search memories (words or meaning)" />
      <button type="submit" className="nx-btn nx-btn-small" disabled={busy}>
        {busy ? 'Searching…' : 'Search'}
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
          Clear
        </button>
      )}
    </form>
  );
}

function SourceBadge({ m }: { m: MemoryView }) {
  return (
    <span className="nx-badge" data-tone={m.source === 'user_said' ? 'good' : isMaybe(m) ? 'warn' : 'plain'} title={SOURCE_HINTS[m.source]}>
      {isMaybe(m) && m.source !== 'inferred' ? `${SOURCE_LABELS[m.source]} (maybe)` : SOURCE_LABELS[m.source]}
    </span>
  );
}

function MemoryList({ items, selected, onSelect, empty }: { items: MemoryView[]; selected: number | null; onSelect: (id: number) => void; empty: string }) {
  if (!items.length) return <p className="nx-set-empty">{empty}</p>;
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
                  Replaced
                </span>
              )}
              <span className="nx-mem-when">{confidenceText(m.confidence)} sure</span>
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
    } else setError(errorOf(res, 'Could not open this memory.'));
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (error) return <LoadError text={error} onRetry={() => void load()} />;
  if (!detail) return <Loading what="memory" />;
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
    if (await done(await ipc.invoke('memory:pin', { id, pinned: !m.pinned }), m.pinned ? 'No longer always remembered.' : 'Jarvis will always remember this.')) void load();
  };
  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return act.failed('Write something first.');
    act.saving();
    if (await done(await ipc.invoke('memory:update', { id, patch: { text: draft.trim() } }), 'Saved. Edited memories count as something you said.')) {
      setEditing(false);
      void load();
    }
  };
  const forget = async (hard: boolean) => {
    act.saving();
    if (await done(await ipc.invoke('memory:forget', { id, hard }), hard ? 'Erased.' : 'Forgotten.')) onGone();
  };

  return (
    <article className="nx-mem-card" aria-labelledby={`${editId}-h`}>
      <h3 id={`${editId}-h`} className="nx-micro">
        {typeLabel(m.type)} · #{m.id}
      </h3>
      {editing ? (
        <form className="nx-set-form nx-mem-edit" onSubmit={(e) => void saveEdit(e)}>
          <label className="nx-set-label" htmlFor={editId}>
            Memory text
          </label>
          <textarea id={editId} className="nx-input nx-textarea" rows={4} value={draft} maxLength={1200} onChange={(e) => setDraft(e.target.value)} />
          <div className="nx-set-actions">
            <button type="submit" className="nx-btn nx-btn-primary nx-btn-small" disabled={act.busy}>
              Save
            </button>
            <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" onClick={() => setEditing(false)}>
              Cancel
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
            Always remembered
          </span>
        )}
        {marks.replaced && (
          <span className="nx-badge" data-tone="bad">
            Replaced by a newer memory
          </span>
        )}
        {marks.contradicted && (
          <span className="nx-badge" data-tone="warn">
            Contradicted
          </span>
        )}
      </div>

      <dl className="nx-mem-facts">
        <div>
          <dt>Where it came from</dt>
          <dd>{SOURCE_HINTS[m.source]}</dd>
        </div>
        <div>
          <dt>How sure</dt>
          <dd>{confidenceText(m.confidence)}</dd>
        </div>
        <div>
          <dt>Saved</dt>
          <dd>{dateText(m.createdAt, true)}</dd>
        </div>
        <div>
          <dt>Last changed</dt>
          <dd>{dateText(m.updatedAt, true)}</dd>
        </div>
      </dl>

      {detail.evidence.some((ev) => ev.quote || ev.turn_text) && (
        <div className="nx-mem-evidence">
          <h4 className="nx-micro">What was said</h4>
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
              className="nx-btn nx-btn-small"
              disabled={paused || act.busy}
              onClick={() => {
                setDraft(m.text);
                setEditing(true);
              }}
            >
              <Icon name="edit" size={14} /> Edit
            </button>
          )}
          {m.status === 'active' && (
            <button type="button" className="nx-btn nx-btn-small" onClick={() => void pin()} disabled={paused || act.busy} aria-pressed={m.pinned}>
              <Icon name="pin" size={14} /> {m.pinned ? 'Unpin' : 'Pin'}
            </button>
          )}
          <ConfirmButton label={<><Icon name="trash" size={14} /> Forget</>} question="Forget this?" yes="Forget" disabled={act.busy} onConfirm={() => void forget(false)} />
          <ConfirmButton label="Erase completely" question="Erase it and its quote for good?" yes="Erase" disabled={act.busy} onConfirm={() => void forget(true)} />
        </div>
      )}
      <SaveStatus state={act.state} />

      {detail.history.length > 0 && (
        <div className="nx-mem-history">
          <h4 className="nx-micro">History</h4>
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
