import { addContextReminder, deleteContextReminder, listContextReminders, type ContextKind, type ContextReminder } from '../contextReminders';
import { brief, fail, ok, type ToolSpec } from './types';

const WHEN: Record<ContextKind, (r: { app?: string }) => string> = {
  app: (r) => `when the user opens ${r.app || 'the app'}`,
  back: () => 'when the user is back at the PC',
  call_end: () => 'when the user\'s call ends',
};

const NEEDS_AWARENESS =
  'It waits for Awareness: Jarvis sees which app is in front, or that a call ended, only while Awareness is on, and Awareness is off now. ' +
  'Tell the user so; do not switch Awareness on yourself.';

const REFUSED: Record<string, string> = {
  locked: 'Jarvis is locked, so the reminder was not saved.',
  too_many: 'There are already 50 of these reminders; one must be deleted first.',
  no_app: 'Say which app ("app") the reminder waits for.',
  no_text: 'Say what to remind the user of ("text").',
  bad_kind: '"trigger" must be app, back or call_end.',
  not_found: 'No reminder has that id. Use list to find it.',
};

/** The same, for the chat line under the tool (said to the user). */
const SAID: Record<ContextKind, (r: { app?: string }) => string> = {
  app: (r) => `when you open ${r.app || 'the app'}`,
  back: () => 'when you are back at the PC',
  call_end: () => 'when your call ends',
};

const line = (r: ContextReminder) => `- [${r.id}] ${WHEN[r.kind](r)}: ${r.text}`;

/** `context_reminder` → context-reminders:* (main process; fires as a notification, once). */
export const contextReminder: ToolSpec = {
  name: 'context_reminder',
  description:
    'Reminders that wait for a situation instead of a time: trigger "app" = when the user opens an app ("remind me to send the invoice when I open Excel"), ' +
    '"back" = when they are back at the PC after being away or locking it, "call_end" = when their call ends. ' +
    'action "add" makes one (shown once as a notification, only while Jarvis runs), "list" shows them, "delete" removes one by id. ' +
    'For a reminder at a time use the time reminders instead.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['add', 'list', 'delete'], description: 'What to do.' },
      trigger: { type: 'string', enum: ['app', 'back', 'call_end'], description: 'What the reminder waits for (add).' },
      app: { type: 'string', description: 'The app\'s name as the user said it, e.g. "Excel" (trigger app).', maxLength: 60 },
      text: { type: 'string', description: 'What to remind them of, as a short sentence in the user\'s words (add).', maxLength: 300 },
      id: { type: 'string', description: 'The reminder id (delete). Use list to find it.', maxLength: 40 },
    },
    required: ['action'],
  },
  async run(args, { ipc }) {
    const action = String(args.action);
    if (action === 'list') {
      const got = await listContextReminders(ipc);
      if (!got.ok) return fail('These reminders could not be read.', 'Reminders could not be read');
      if (!got.items.length) return ok('No reminders wait for a situation.', 'No situation reminders');
      const note = !got.awareness && got.items.some((r) => r.kind !== 'back') ? `\n${NEEDS_AWARENESS}` : '';
      return ok(`${got.items.length} reminder(s) waiting for a situation:\n${got.items.map(line).join('\n')}${note}`, `${got.items.length} situation reminder${got.items.length === 1 ? '' : 's'}`);
    }
    if (action === 'delete') {
      const id = String(args.id || '');
      if (!/^ctx-[a-f0-9]{6,32}$/.test(id)) return fail('A valid reminder "id" is required. Use list to find it.');
      const got = await deleteContextReminder(ipc, id);
      if (!got.ok) return fail(REFUSED[got.code] || 'The reminder was not deleted.', 'Reminder not deleted');
      return ok('Reminder deleted.', 'Reminder deleted');
    }
    const kind = String(args.trigger || '') as ContextKind;
    if (!['app', 'back', 'call_end'].includes(kind)) return fail(REFUSED.bad_kind);
    const got = await addContextReminder(ipc, { kind, text: String(args.text || ''), ...(kind === 'app' ? { app: String(args.app || '') } : null) });
    if (!got.ok) return fail(REFUSED[got.code] || 'The reminder was not saved.', 'Reminder not saved');
    const waits = kind !== 'back' && !got.awareness ? ` ${NEEDS_AWARENESS}` : '';
    return ok(`Reminder saved: ${WHEN[kind](got.item)}, "${got.item.text}". It works only while Jarvis is running.${waits}`, `Reminder ${SAID[kind](got.item)}: ${brief(got.item.text, 50)}`);
  },
};
