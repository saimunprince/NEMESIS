import { Blank } from '../../components/Blank';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { t, dateFormat } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { FetchLike } from '../../services/engine';
import { ConfirmButton, PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { LoadError, Loading, SaveStatus, useSaveState } from '../settings/ui';
import { deleteNote, listNotes, saveNote, type Note } from '../../services/personalData';

type List = { kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'ready'; notes: Note[] };
type Open = null | { kind: 'new' } | { kind: 'note'; id: string };

const dayFmt = dateFormat({ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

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
    setList(res.ok ? { kind: 'ready', notes: res.value } : { kind: 'error', text: t('notes.loadError', { error: res.error }) });
  }, [ipc, fetchImpl]);

  useEffect(() => {
    void load();
  }, [load]);

  const notes = list.kind === 'ready' ? filterNotes(list.notes, query) : [];
  const current = open?.kind === 'note' && list.kind === 'ready' ? list.notes.find((n) => n.id === open.id) ?? null : null;

  return (
    <PageShell
      id="nx-notes"
      title={t('nav.notes')}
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
          <Icon name="plus" size={14} /> {t('notes.new')}
        </button>
      }
    >
      <div className="nx-page-body nx-skills nx-notes">
        <section className="nx-skills-list" aria-label={t('notes.yours')}>
          <label className="nx-visually-hidden" htmlFor="nx-notes-search">
            {t('notes.search')}
          </label>
          <input id="nx-notes-search" className="nx-input" type="search" placeholder={t('notes.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
          {list.kind === 'loading' && <Loading what={t('load.notes')} />}
          {list.kind === 'error' && <LoadError text={list.text} onRetry={() => void load()} />}
          {list.kind === 'ready' && !list.notes.length && <Blank icon="note" compact>{t('notes.empty')}</Blank>}
          {list.kind === 'ready' && list.notes.length > 0 && !notes.length && <Blank icon="search" compact>{t('notes.noMatch', { query: query.trim() })}</Blank>}
          {notes.length > 0 && (
            <ul className="nx-skill-rows">
              {notes.map((n) => (
                <li key={n.id} className="nx-skill-row" aria-current={open?.kind === 'note' && open.id === n.id ? 'true' : undefined}>
                  <button
                    type="button"
                    className="nx-skill-open"
                    title={n.title || undefined}
                    onClick={() => {
                      setNotice('');
                      setOpen({ kind: 'note', id: n.id });
                    }}
                  >
                    <span className="nx-skill-name">
                      {n.pinned && <Icon name="pin" size={12} />} {n.title || t('visual.untitled')}
                    </span>
                    {n.body && <span className="nx-skill-desc">{n.body}</span>}
                    {n.updatedAt && <span className="nx-micro nx-rail-item-meta">{dayFmt.format(new Date(n.updatedAt))}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="nx-skills-editor" aria-label={t('notes.editor')}>
          {notice && (
            <p className="nx-set-status" data-kind="saved" role="status">
              {notice}
            </p>
          )}
          {open === null || (open.kind === 'note' && !current) ? (
            <Blank icon="note">{open ? t('notes.gone') : t('notes.pick')}</Blank>
          ) : (
            <NoteEditor
              key={open.kind === 'new' ? 'new' : open.id}
              ipc={ipc}
              fetchImpl={fetchImpl}
              note={current}
              onSaved={(saved) => {
                // In the list at once (the reload below puts it in its real place), so the editor has it.
                setList((l) => (l.kind === 'ready' ? { kind: 'ready', notes: l.notes.some((n) => n.id === saved.id) ? l.notes.map((n) => (n.id === saved.id ? saved : n)) : [saved, ...l.notes] } : l));
                setOpen({ kind: 'note', id: saved.id });
                setNotice(t('common.saved'));
                void load();
              }}
              onDeleted={() => {
                setOpen(null);
                setNotice(t('notes.deleted'));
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

/** The longest note text the editor takes. */
const NOTE_MAX = 20000;

export function NoteEditor({ ipc, fetchImpl, note, onSaved, onDeleted, onCancel }: { ipc: IpcClient; fetchImpl?: FetchLike; note: Note | null; onSaved: (n: Note) => void; onDeleted: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState(note?.title ?? '');
  const [body, setBody] = useState(note?.body ?? '');
  const save = useSaveState();
  const ids = useId();
  const dirty = title !== (note?.title ?? '') || body !== (note?.body ?? '');
  const saving = useRef(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() && !body.trim()) return save.failed(t('notes.writeFirst'));
    // One save at a time: a second Enter or click before the first answers must not make a second note.
    if (saving.current) return;
    saving.current = true;
    save.saving();
    const res = await saveNote(ipc, { id: note?.id, title, body }, fetchImpl);
    saving.current = false;
    if (res.ok) {
      save.reset();
      onSaved(res.value);
    } else save.failed(t('common.notSaved', { error: res.error }));
  };

  const remove = async () => {
    if (!note) return;
    save.saving();
    const res = await deleteNote(ipc, note.id, fetchImpl);
    if (res.ok) onDeleted();
    else save.failed(t('common.notDeleted', { error: res.error }));
  };

  return (
    <form className="nx-skill-form" onSubmit={(e) => void submit(e)} noValidate>
      <h3 className="nx-set-section-title">{note ? t('notes.edit') : t('notes.new')}</h3>
      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-title`}>
          {t('notes.title')}
        </label>
        <input id={`${ids}-title`} className="nx-input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder={t('notes.titlePlaceholder')} />
      </div>
      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-body`}>
          {t('notes.text')}
        </label>
        <textarea id={`${ids}-body`} className="nx-input nx-textarea nx-note-body" rows={14} value={body} maxLength={NOTE_MAX} onChange={(e) => setBody(e.target.value)} aria-describedby={body.length >= NOTE_MAX ? `${ids}-limit` : undefined} />
        {/* The box stops at the limit without a word (a long paste is cut): say so. */}
        {body.length >= NOTE_MAX && (
          <p id={`${ids}-limit`} className="nx-set-hint" data-kind="error" role="status">
            {t('notes.limit', { max: NOTE_MAX })}
          </p>
        )}
      </div>
      <div className="nx-set-actions nx-skill-actions">
        <button type="submit" className="nx-btn nx-btn-primary" disabled={save.busy || !dirty} title={!dirty ? t('why.noChanges') : undefined}>
          {t('common.save')}
        </button>
        <button type="button" className="nx-btn nx-btn-ghost" onClick={onCancel}>
          {dirty ? t('common.discard') : t('common.close')}
        </button>
        {note && <ConfirmButton label={<><Icon name="trash" size={13} /> {t('common.delete')}</>} question={t('notes.deleteQ')} yes={t('common.delete')} onConfirm={() => void remove()} disabled={save.busy} />}
      </div>
      <SaveStatus state={save.state} />
    </form>
  );
}
