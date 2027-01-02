import { brief, fail, ok, type ObjectSchema, type ToolSpec } from './types';
import type { IpcClient } from '../ipc';
import {
  createRoutine,
  deleteRoutine,
  DAY_NAMES,
  listRoutines,
  normaliseTime,
  parseLocalDateTime,
  runRoutineNow,
  updateRoutine,
  type Delivery,
  type Routine,
  type Schedule,
} from '../routines';

/**
 * `manage_routines` and `watch_page` → routines in the main process (electron/services/routines.js).
 * A routine runs on a schedule while Jarvis is running, unattended: it can read the memory folder
 * and search the web, never the screen. A routine that would send results to the phone is
 * confirmed by the user in a dialog the main process shows; the brain cannot answer it.
 */

const SCHEDULE_PROPS = {
  schedule: { type: 'string', enum: ['once', 'daily', 'weekdays', 'weekly', 'hours'], description: 'once (at date_time), daily / weekdays / weekly (at time), or hours (every every_hours hours).' },
  time: { type: 'string', description: 'Local time "HH:MM" for daily, weekdays and weekly.', maxLength: 8 },
  date_time: { type: 'string', description: 'Local "YYYY-MM-DDTHH:MM" for once.', maxLength: 25 },
  weekday: { type: 'string', enum: DAY_NAMES, description: 'Day for weekly.' },
  every_hours: { type: 'integer', minimum: 1, maximum: 24, description: 'For hours: run every N hours (1 to 24).' },
  after_wake: { type: 'boolean', description: 'For daily / weekdays: run about 15 minutes after the user usually wakes up (learned from when they start talking), and at `time` until that is known. Use when they say "when I wake up" / "ghum theke uthle".' },
  notify_desktop: { type: 'boolean', description: 'Show a desktop notification with the result (default true).' },
  add_to_chat: { type: 'boolean', description: 'Put the result in the chat (default true).' },
  send_to_phone: { type: 'boolean', description: 'Also send the result to the user\'s phone (default false). Only when the user asked for it; the user is asked to confirm.' },
} as const;

/** The schedule asked for, or the reason it cannot be used. */
export function scheduleFrom(args: Record<string, unknown>, now: number): { value: Schedule } | { error: string } {
  const type = String(args.schedule ?? '');
  if (type === 'once') {
    const at = parseLocalDateTime(String(args.date_time ?? ''));
    if (at === null) return { error: 'date_time is needed as "YYYY-MM-DDTHH:MM" for a once routine.' };
    if (at < now) return { error: 'That time has already passed.' };
    return { value: { type: 'once', at } };
  }
  if (type === 'hours') {
    const every = Number(args.every_hours);
    if (!Number.isInteger(every) || every < 1 || every > 24) return { error: 'every_hours must be 1 to 24.' };
    return { value: { type: 'hours', every } };
  }
  if (type === 'daily' || type === 'weekdays' || type === 'weekly') {
    const time = normaliseTime(String(args.time ?? ''));
    if (!time) return { error: 'time is needed as "HH:MM".' };
    if (type === 'weekly') {
      const day = DAY_NAMES.indexOf(String(args.weekday ?? '').toLowerCase() as (typeof DAY_NAMES)[number]);
      if (day < 0) return { error: 'weekday is needed for a weekly routine.' };
      return { value: { type, time, day } };
    }
    return { value: args.after_wake === true ? { type, time, afterWake: true } : { type, time } };
  }
  return { error: 'schedule must be once, daily, weekdays, weekly or hours.' };
}

function deliveryFrom(args: Record<string, unknown>): Delivery {
  return { desktop: args.notify_desktop !== false, chat: args.add_to_chat !== false, phone: args.send_to_phone === true };
}

function scheduleText(s: Schedule): string {
  if (s.type === 'once') return `once at ${new Date(s.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`;
  if (s.type === 'hours') return `every ${s.every} hours`;
  if (s.type === 'weekly') return `every ${DAY_NAMES[s.day]} at ${s.time}`;
  return `${s.type === 'daily' ? 'every day' : 'weekdays'} ${s.afterWake ? `after the user wakes up (${s.time} until that is learned)` : `at ${s.time}`}`;
}

function routineLine(r: Routine): string {
  const what = r.kind === 'watch' ? `watches ${r.url}` : `asks: ${brief(r.prompt ?? '', 80)}`;
  const state = r.paused ? 'paused' : r.done ? 'done' : r.nextAt ? `next ${new Date(r.nextAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}` : 'no next run';
  const last = r.lastRunAt ? `; last: ${r.lastStatus}${r.lastError ? ` (${brief(r.lastError, 80)})` : ''}` : '';
  return `- [${r.id}] ${r.name}: ${what}; ${scheduleText(r.schedule)}; ${state}${r.delivery.phone ? '; to phone' : ''}${last}`;
}

const REFUSALS: Record<string, string> = {
  locked: 'Jarvis is locked; nothing was changed. Tell the user to unlock first.',
  declined: 'The user did not allow sending results to the phone, so the routine was not set up. Offer it without the phone.',
  too_many: 'The user already has 30 routines; one must be deleted first.',
  daily_limit: 'Today\'s limit of routine runs is used up (the user can raise it on the Routines page).',
  busy: 'That routine is already running.',
  not_found: 'No routine with that id.',
  not_allowed: 'Routines are not connected in this version of the app.',
};

const refusal = (code: string) => REFUSALS[code] ?? `It did not work (${code}).`;

async function findRoutine(ipc: IpcClient, args: Record<string, unknown>): Promise<{ routine: Routine } | { error: string }> {
  const res = await listRoutines(ipc);
  if (!res.ok) return { error: refusal(res.code) };
  const id = String(args.id ?? '').trim();
  if (id) {
    const hit = res.routines.find((r) => r.id === id);
    return hit ? { routine: hit } : { error: `No routine with id ${id}. Use action "list".` };
  }
  const name = String(args.name ?? '').trim().toLowerCase();
  if (!name) return { error: 'Give the id (or the exact name) of the routine. Use action "list" to see them.' };
  const hits = res.routines.filter((r) => r.name.toLowerCase() === name);
  if (hits.length === 1) return { routine: hits[0] };
  return { error: hits.length ? 'Several routines have that name; use the id from "list".' : 'No routine has that name. Use action "list".' };
}

export const manageRoutines: ToolSpec = {
  name: 'manage_routines',
  description:
    'Scheduled routines that run by themselves while Jarvis is running on this PC: at a time the user\'s own brain answers `request` ' +
    '(it can read the user\'s memory and search the web; it can NOT use the screen, mouse, keyboard or any program) and the result ' +
    'comes as a desktop notification and a chat message (phone only if asked). action "create" sets one up (name, request, schedule fields), ' +
    '"list" shows them with their last result, "pause" / "resume" / "delete" / "run_now" act on one by id (or exact name). ' +
    'Use watch_page instead to be told when a web page changes. Never create one the user did not ask for.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['create', 'list', 'pause', 'resume', 'delete', 'run_now'] },
      id: { type: 'string', description: 'The routine id from "list".', maxLength: 40 },
      name: { type: 'string', description: 'A short name (create), or the exact name of an existing routine.', maxLength: 80 },
      request: { type: 'string', description: 'For create: what Jarvis should do each time, in the user\'s words.', maxLength: 1000 },
      ...SCHEDULE_PROPS,
    },
    required: ['action'],
  } as ObjectSchema,
  async run(args, { ipc, now }) {
    const action = String(args.action);
    if (action === 'list') {
      const res = await listRoutines(ipc);
      if (!res.ok) return fail(refusal(res.code), 'Routines unavailable');
      if (!res.routines.length) return ok('The user has no routines.', 'No routines');
      return ok(`${res.routines.length} routine(s); ${res.today.runs} of ${res.today.max} brain runs used today:\n${res.routines.map(routineLine).join('\n')}`, `${res.routines.length} routines`);
    }
    if (action === 'create') {
      const name = String(args.name ?? '').trim();
      const request = String(args.request ?? '').trim();
      if (!name || !request) return fail('create needs a name and a request.', 'Missing details');
      const schedule = scheduleFrom(args, now());
      if ('error' in schedule) return fail(schedule.error, 'Bad schedule');
      const res = await createRoutine(ipc, { kind: 'prompt', name, prompt: request, schedule: schedule.value, delivery: deliveryFrom(args) }, 'tool');
      if (!res.ok) return fail(refusal(res.code), res.code === 'declined' ? 'Phone not allowed' : 'Not created');
      return ok(`Routine created: ${routineLine(res.routine)}. It runs only while Jarvis is running on this PC; the user can change it on the Routines page.`, `Routine: ${brief(name, 50)}`);
    }
    const found = await findRoutine(ipc, args);
    if ('error' in found) return fail(found.error, 'Routine not found');
    const r = found.routine;
    if (action === 'pause' || action === 'resume') {
      const res = await updateRoutine(ipc, r.id, { paused: action === 'pause' }, 'tool');
      return res.ok ? ok(`${r.name} is ${action === 'pause' ? 'paused' : 'running on schedule again'}.`, `${action === 'pause' ? 'Paused' : 'Resumed'}: ${brief(r.name, 40)}`) : fail(refusal(res.code), 'Not changed');
    }
    if (action === 'delete') {
      const res = await deleteRoutine(ipc, r.id);
      return res.ok ? ok(`${r.name} was deleted.`, `Deleted: ${brief(r.name, 40)}`) : fail(refusal(res.code), 'Not deleted');
    }
    if (action === 'run_now') {
      const res = await runRoutineNow(ipc, r.id);
      return res.ok ? ok(`${r.name} started; its result arrives as set for that routine.`, `Running: ${brief(r.name, 40)}`) : fail(refusal(res.code), 'Not started');
    }
    return fail(`Unknown action ${action}.`);
  },
};

export const watchPage: ToolSpec = {
  name: 'watch_page',
  description:
    'Watch a public web page and tell the user only when its text changes (a price, an announcement, a results page), with a short ' +
    'summary of what changed. Checked on the schedule (at most once an hour) while Jarvis is running. http/https only; pages that need ' +
    'a sign-in cannot be watched. To stop watching, use manage_routines with action "delete".',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The page address (http or https).', maxLength: 2000 },
      name: { type: 'string', description: 'A short name, e.g. "Laptop price".', maxLength: 80 },
      ...SCHEDULE_PROPS,
    },
    required: ['url', 'name', 'schedule'],
  } as ObjectSchema,
  async run(args, { ipc, now }) {
    const url = String(args.url ?? '').trim();
    if (!/^https?:\/\/[^\s/]+/i.test(url)) return fail('Only a public http or https address can be watched.', 'Bad address');
    const schedule = scheduleFrom(args, now());
    if ('error' in schedule) return fail(schedule.error, 'Bad schedule');
    const res = await createRoutine(ipc, { kind: 'watch', name: String(args.name).trim(), url, schedule: schedule.value, delivery: deliveryFrom(args) }, 'tool');
    if (!res.ok) return fail(res.code === 'url' ? 'That address cannot be watched (public http or https only).' : refusal(res.code), 'Not watching');
    return ok(`Watching: ${routineLine(res.routine)}. The first check saves the page; the user hears only when its text changes.`, `Watching: ${brief(String(args.name), 40)}`);
  },
};
