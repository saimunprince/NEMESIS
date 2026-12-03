import { useCallback, useEffect, useId, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { FetchLike } from '../../services/engine';
import { ConfirmButton, PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { LoadError, Loading, SaveStatus, useSaveState } from '../settings/ui';
import { deleteNote, listNotes, saveNote, type Note } from '../../services/personalData';

type List = { kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'ready'; notes: Note[] };
type Open = null | { kind: 'new' } | { kind: 'note'; id: string };

const dayFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Notes matching the search words (title or text). */
export function filterNotes(notes: Note[], query: string): Note[] {
  const q = query.trim().toLowerCase();
  if (!q) return notes;
  return notes.filter((n) => `${n.title}\n${n.body}`.toLowerCase().includes(q));
}

/**
 * Notes: the same notes the brain keeps with manage_notes (local store, or the account's when
 * signed in). Read, write, change and delete them here.
 */
export function NotesPage({ ipc, fetchImpl, onClose }: { ipc: IpcClient; fetchImpl?: FetchLike; onClose: () => void }) {
  const [list, setList] = useState<List>({ kind: 'loading' });
  const [open, setOpen] = useState<Open>(null);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    const res = await listNotes(ipc, fetchImpl);
    setList(res.ok ? { kind: 'ready', notes: res.value } : { kind: 'error', text: `Notes could not be loaded: ${res.error}` });
  }, [ipc, fetchImpl]);

  useEffect(() => {
    void load();
  }, [load]);

  const notes = list.kind === 'ready' ? filterNotes(list.notes, query) : [];
  const current = open?.kind === 'note' && list.kind === 'ready' ? list.notes.find((n) => n.id === open.id) ?? null : null;

  return (
    <PageShell
      id="nx-notes"
      title="Notes"
      icon="note"
      onClose={onClose}
      actions={
        <button
          type="button"
          className="nx-btn nx-btn-primary nx-btn-small"
          onClick={() => {
            setNotice('');
            setOpen({ kind: 'new' });
          }}
        >
          <Icon name="plus" size={14} /> New note
        </button>
      }
    >
      <div className="nx-page-body nx-skills nx-notes">
        <section className="nx-skills-list" aria-label="Your notes">
          <label className="nx-visually-hidden" htmlFor="nx-notes-search">
            Search notes
          </label>
          <input id="nx-notes-search" className="nx-input" type="search" placeholder="Search notes" value={query} onChange={(e) => setQuery(e.target.value)} />
          {list.kind === 'loading' && <Loading what="notes" />}
          {list.kind === 'error' && <LoadError text={list.text} onRetry={() => void load()} />}
          {list.kind === 'ready' && !list.notes.length && <p className="nx-set-empty">No notes yet. Press “New note”, or ask Jarvis to note something down.</p>}
          {list.kind === 'ready' && list.notes.length > 0 && !notes.length && <p className="nx-set-empty">No note contains “{query.trim()}”.</p>}
          {notes.length > 0 && (
            <ul className="nx-skill-rows">
              {notes.map((n) => (
                <li key={n.id} className="nx-skill-row" aria-current={open?.kind === 'note' && open.id === n.id ? 'true' : undefined}>
                  <button
                    type="button"
                    className="nx-skill-open"
                    onClick={() => {
                      setNotice('');
                      setOpen({ kind: 'note', id: n.id });
                    }}
                  >
                    <span className="nx-skill-name">
                      {n.pinned && <Icon name="pin" size={12} />} {n.title || 'Untitled'}
                    </span>
                    {n.body && <span className="nx-skill-desc">{n.body}</span>}
                    {n.updatedAt && <span className="nx-micro nx-rail-item-meta">{dayFmt.format(new Date(n.updatedAt))}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="nx-skills-editor" aria-label="Note editor">
          {notice && (
            <p className="nx-set-status" data-kind="saved" role="status">
              {notice}
            </p>
          )}
          {open === null || (open.kind === 'note' && !current) ? (
            <p className="nx-set-empty">{open ? 'That note is no longer there.' : 'Pick a note to read or change it, or start a new one.'}</p>
          ) : (
            <NoteEditor
              key={open.kind === 'new' ? 'new' : open.id}
              ipc={ipc}
              fetchImpl={fetchImpl}
              note={current}
              onSaved={(saved) => {
                setOpen({ kind: 'note', id: saved.id });
                setNotice('Saved.');
                void load();
              }}
              onDeleted={() => {
                setOpen(null);
                setNotice('Note deleted.');
                void load();
              }}
              onCancel={() => setOpen(null)}
            />
          )}
        </section>
      </div>
    </PageShell>
  );
}

export function NoteEditor({ ipc, fetchImpl, note, onSaved, onDeleted, onCancel }: { ipc: IpcClient; fetchImpl?: FetchLike; note: Note | null; onSaved: (n: Note) => void; onDeleted: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState(note?.title ?? '');
  const [body, setBody] = useState(note?.body ?? '');
  const save = useSaveState();
  const ids = useId();
  const dirty = title !== (note?.title ?? '') || body !== (note?.body ?? '');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() && !body.trim()) return save.failed('Write a title or some text first.');
    save.saving();
    const res = await saveNote(ipc, { id: note?.id, title, body }, fetchImpl);
    if (res.ok) {
      save.reset();
      onSaved(res.value);
    } else save.failed(`Not saved: ${res.error}`);
  };

  const remove = async () => {
    if (!note) return;
    save.saving();
    const res = await deleteNote(ipc, note.id, fetchImpl);
    if (res.ok) onDeleted();
    else save.failed(`Not deleted: ${res.error}`);
  };

  return (
    <form className="nx-skill-form" onSubmit={(e) => void submit(e)} noValidate>
      <h3 className="nx-set-section-title">{note ? 'Edit note' : 'New note'}</h3>
      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-title`}>
          Title
        </label>
        <input id={`${ids}-title`} className="nx-input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="Shopping list" />
      </div>
      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-body`}>
          Text
        </label>
        <textarea id={`${ids}-body`} className="nx-input nx-textarea nx-note-body" rows={14} value={body} maxLength={20000} onChange={(e) => setBody(e.target.value)} />
      </div>
      <div className="nx-set-actions nx-skill-actions">
        <button type="submit" className="nx-btn nx-btn-primary" disabled={save.busy || !dirty}>
          Save
        </button>
        <button type="button" className="nx-btn nx-btn-ghost" onClick={onCancel}>
          {dirty ? 'Discard' : 'Close'}
        </button>
        {note && <ConfirmButton label={<><Icon name="trash" size={13} /> Delete</>} question="Delete this note?" yes="Delete" onConfirm={() => void remove()} disabled={save.busy} />}
      </div>
      <SaveStatus state={save.state} />
    </form>
  );
}
