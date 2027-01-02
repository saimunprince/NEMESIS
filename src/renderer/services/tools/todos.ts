import { brief, fail, ok, type ToolSpec } from './types';
import { ID_PATTERN, openDataStore } from './dataStore';
import { dueFromForm, dueToForm } from '../personalData';

const SHOW = 30;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function todoLine(row: Record<string, unknown>): string {
  // The store keeps UTC; the brain is told the user's own day and time.
  const at = dueToForm(typeof row.due_at === 'string' ? row.due_at : null, row.all_day === true);
  const due = at.date ? ` (due ${`${at.date} ${at.time}`.trim()})` : '';
  return `- [${String(row.id)}] ${String(row.title || '')}${due}${row.status === 'done' ? ' — done' : ''}`;
}

/** A due date the store accepts: a calendar day (all day) or a full date and time. */
export function parseDue(raw: string): { dueAt: string; allDay: boolean } | null {
  const text = raw.trim();
  if (DATE.test(text)) {
    const day = dueFromForm(text, '');
    return day.ok && day.dueAt ? { dueAt: day.dueAt, allDay: true } : null;
  }
  const at = new Date(text);
  return Number.isNaN(at.getTime()) ? null : { dueAt: at.toISOString(), allDay: false };
}

/** `manage_tasks` → the to-do table (the same to-dos as the left panel). */
export const manageTasks: ToolSpec = {
  name: 'manage_tasks',
  description:
    'The user\'s to-do list. action "list" shows open to-dos (or "done" ones with status), "add" creates one ' +
    '(optional due date "YYYY-MM-DD" or ISO date-time), "complete" ticks one off by id, "reopen" opens it again, ' +
    '"delete" removes it. Use list first to find an id.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'add', 'complete', 'reopen', 'delete'], description: 'What to do.' },
      id: { type: 'string', description: 'The to-do id (complete, reopen, delete).', maxLength: 64 },
      title: { type: 'string', description: 'What to do (add) — always in English; translate if the user spoke Bangla or another language.', maxLength: 300 },
      due: { type: 'string', description: 'Optional due date (add): "YYYY-MM-DD" or an ISO date-time.', maxLength: 40 },
      status: { type: 'string', enum: ['open', 'done'], description: 'Which to-dos to list (default open).' },
    },
    required: ['action'],
  },
  async run(args, { ipc, fetchImpl }) {
    const action = String(args.action);
    const id = args.id === undefined ? '' : String(args.id);
    if (['complete', 'reopen', 'delete'].includes(action) && !ID_PATTERN.test(id)) return fail('A valid to-do "id" is required. Use list to find it.');
    if (action === 'add' && !args.title) return fail('"title" is required to add a to-do.');
    const due = action === 'add' && args.due ? parseDue(String(args.due)) : null;
    if (action === 'add' && args.due && !due) return fail(`"${String(args.due)}" is not a date. Use "YYYY-MM-DD" or an ISO date-time.`);

    const store = await openDataStore(ipc, fetchImpl);
    if ('error' in store) return fail(store.error, 'To-dos are not available');

    if (action === 'list') {
      const status = args.status === 'done' ? 'done' : 'open';
      const got = await store.request('GET', 'tasks', `select=id,title,due_at,all_day,status&status=eq.${status}&archived_at=is.null&order=position.asc&limit=100`);
      if (!got.ok) return fail(`To-dos could not be read: ${got.error}`, 'To-dos could not be read');
      if (!got.rows.length) return ok(status === 'open' ? 'No open to-dos.' : 'No finished to-dos.', status === 'open' ? 'No open to-dos' : 'No finished to-dos');
      const more = got.rows.length > SHOW ? `\n(${got.rows.length - SHOW} more not shown)` : '';
      return ok(`${got.rows.length} ${status} to-do(s):\n${got.rows.slice(0, SHOW).map(todoLine).join('\n')}${more}`, `${got.rows.length} ${status} to-do${got.rows.length === 1 ? '' : 's'}`);
    }

    if (action === 'add') {
      const row = {
        title: String(args.title),
        status: 'open',
        ...(due ? { due_at: due.dueAt, all_day: due.allDay } : null),
        ...(store.userId ? { user_id: store.userId } : null),
      };
      const got = await store.request('POST', 'tasks', 'select=id,title', row);
      if (!got.ok) return fail(`The to-do was not added: ${got.error}`, 'To-do not added');
      const made = got.rows[0];
      return ok(`To-do added${made?.id ? ` (id ${String(made.id)})` : ''}: "${row.title}".`, `To-do added: ${brief(row.title, 60)}`);
    }

    if (action === 'complete' || action === 'reopen') {
      const done = action === 'complete';
      const patch = { status: done ? 'done' : 'open', completed_at: done ? new Date().toISOString() : null };
      const got = await store.request('PATCH', 'tasks', `id=eq.${id}&select=id,title`, patch);
      if (!got.ok) return fail(`The to-do was not changed: ${got.error}`, 'To-do not changed');
      if (!got.rows.length) return fail('No to-do has that id. Use list to find it.', 'To-do not found');
      const title = String(got.rows[0].title || '');
      return ok(done ? `Done: "${title}".` : `Open again: "${title}".`, `${done ? 'Done' : 'Reopened'}: ${brief(title, 60)}`);
    }

    const got = await store.request('DELETE', 'tasks', `id=eq.${id}&select=id,title`);
    if (!got.ok) return fail(`The to-do was not deleted: ${got.error}`, 'To-do not deleted');
    if (!got.rows.length) return fail('No to-do has that id. Use list to find it.', 'To-do not found');
    return ok(`To-do deleted: "${String(got.rows[0].title || '')}".`, `To-do deleted: ${brief(String(got.rows[0].title || ''), 60)}`);
  },
};
