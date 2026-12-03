import { brief, fail, ok, type ToolSpec } from './types';
import { ID_PATTERN, openDataStore, type Rows } from './dataStore';

const LIST_LIMIT = 200;
const SHOW = 20;

function noteLine(row: Record<string, unknown>): string {
  const title = String(row.title || '').trim() || '(untitled)';
  const body = brief(String(row.body || ''), 160);
  return `- [${String(row.id)}] ${title}${row.pinned === true ? ' (pinned)' : ''}${body ? ` — ${body}` : ''}`;
}

function matches(row: Record<string, unknown>, query: string): boolean {
  const q = query.toLowerCase();
  return `${row.title ?? ''}\n${row.body ?? ''}`.toLowerCase().includes(q);
}

/** `manage_notes` → the notes table (the same notes the classic interface shows). */
export const manageNotes: ToolSpec = {
  name: 'manage_notes',
  description:
    'The user\'s own notes — writing they keep and read themselves (a list, a draft, a note). ' +
    'action "list" shows recent notes, "search" finds notes containing words, "add" writes a new note, ' +
    '"update" changes a note by id, "delete" removes a note by id. Use list or search first to find an id.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'search', 'add', 'update', 'delete'], description: 'What to do.' },
      id: { type: 'string', description: 'The note id (update, delete).', maxLength: 64 },
      title: { type: 'string', description: 'Note title (add, update).', maxLength: 200 },
      body: { type: 'string', description: 'Note text (add, update).', maxLength: 20000 },
      query: { type: 'string', description: 'Words to look for (search).', maxLength: 200 },
    },
    required: ['action'],
  },
  async run(args, { ipc, fetchImpl }) {
    const action = String(args.action);
    const id = args.id === undefined ? '' : String(args.id);
    if ((action === 'update' || action === 'delete') && !ID_PATTERN.test(id)) return fail('A valid note "id" is required. Use list or search to find it.');
    if (action === 'add' && !args.title && !args.body) return fail('Give the note a "title" or a "body".');
    if (action === 'search' && !args.query) return fail('"query" is required for search.');
    if (action === 'update' && args.title === undefined && args.body === undefined) return fail('Nothing to change: give a new "title" or "body".');

    const store = await openDataStore(ipc, fetchImpl);
    if ('error' in store) return fail(store.error, 'Notes are not available');

    if (action === 'list' || action === 'search') {
      const got = await store.request('GET', 'notes', `select=id,title,body,pinned,updated_at&order=updated_at.desc&limit=${LIST_LIMIT}`);
      if (!got.ok) return fail(`Notes could not be read: ${got.error}`, 'Notes could not be read');
      const rows: Rows = action === 'search' ? got.rows.filter((r) => matches(r, String(args.query))) : got.rows;
      if (!rows.length) return ok(action === 'search' ? `No notes contain "${String(args.query)}".` : 'There are no notes yet.', action === 'search' ? 'No matching notes' : 'No notes yet');
      const shown = rows.slice(0, SHOW).map(noteLine).join('\n');
      const more = rows.length > SHOW ? `\n(${rows.length - SHOW} more not shown)` : '';
      return ok(`${rows.length} note(s):\n${shown}${more}`, `${rows.length} note${rows.length === 1 ? '' : 's'}`);
    }

    if (action === 'add') {
      const row = { title: String(args.title ?? ''), body: String(args.body ?? ''), ...(store.userId ? { user_id: store.userId } : null) };
      const got = await store.request('POST', 'notes', 'select=id,title', row);
      if (!got.ok) return fail(`The note was not saved: ${got.error}`, 'Note not saved');
      const made = got.rows[0];
      return ok(`Note saved${made?.id ? ` (id ${String(made.id)})` : ''}: "${row.title || brief(row.body, 60)}".`, `Note added: ${brief(row.title || row.body, 60)}`);
    }

    if (action === 'update') {
      const patch: Record<string, unknown> = {};
      if (args.title !== undefined) patch.title = String(args.title);
      if (args.body !== undefined) patch.body = String(args.body);
      const got = await store.request('PATCH', 'notes', `id=eq.${id}&select=id,title`, patch);
      if (!got.ok) return fail(`The note was not changed: ${got.error}`, 'Note not changed');
      if (!got.rows.length) return fail('No note has that id. Use list or search to find it.', 'Note not found');
      return ok(`Note updated: "${String(got.rows[0].title || '')}".`, `Note updated: ${brief(String(got.rows[0].title || ''), 60)}`);
    }

    // delete
    const got = await store.request('DELETE', 'notes', `id=eq.${id}&select=id,title`);
    if (!got.ok) return fail(`The note was not deleted: ${got.error}`, 'Note not deleted');
    if (!got.rows.length) return fail('No note has that id. Use list or search to find it.', 'Note not found');
    return ok(`Note deleted: "${String(got.rows[0].title || '')}".`, `Note deleted: ${brief(String(got.rows[0].title || ''), 60)}`);
  },
};
