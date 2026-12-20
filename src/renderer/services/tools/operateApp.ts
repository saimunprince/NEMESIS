import { again, alreadySet, blockedBy, find, line, look, notices, press, screenTitle, setValue, type Control } from '../appControl';
import { brief, fail, ok, type ToolSpec } from './types';

/** How many controls one answer lists; the rest are reached with "filter". */
const MAX_LISTED = 70;
/** The user's Approve (40 s in main) plus the action itself, inside the engine's 90 s wait. */
const APPROVAL_WAIT_MS = 70_000;
/** The page redraws after a press; read the result once it has. */
const SETTLE_MS = 450;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const BLOCKED: Record<string, string> = {
  locked: 'Jarvis is locked. Nothing can be pressed until the user unlocks it.',
  setup: 'The sign-in or first-setup screen is open. Only the user can go through it.',
};

function listing(filter: string): string {
  const screen = look();
  const want = filter.toLowerCase();
  const all = want ? screen.controls.filter((c) => `${c.label} ${c.group} ${c.kind}`.toLowerCase().includes(want)) : screen.controls;
  const shown = all.slice(0, MAX_LISTED);
  const head = `On screen now: ${screen.title}. ${all.length} control${all.length === 1 ? '' : 's'}${want ? ` matching "${filter}"` : ''}${all.length > shown.length ? `, the first ${shown.length} listed (narrow it with "filter")` : ''}.`;
  if (!shown.length) return `${head} ${want ? 'Nothing matches; look again without the filter.' : 'Nothing here can be pressed.'}`;
  return `${head}\n${shown.map(line).join('\n')}`;
}

function notFound(found: Extract<ReturnType<typeof find>, { ok: false }>, what: string) {
  if (found.why === 'gone') return fail('That number is no longer on screen (the screen changed). Call it with action "look" again and use a number from the new list.', 'Control gone');
  if (found.why === 'many') return fail(`More than one control matches ${what}. Use the number of the one you mean:\n${found.choices.map(line).join('\n')}`, 'More than one match');
  return fail(`Nothing on this screen matches ${what}. It may be on another screen: open that with show_screen, then "look". Do not tell the user it was done.`, 'Control not found');
}

/** The answer after an action: what the control shows now, what the app said, and whether the screen changed. */
async function report(control: Control, before: string, did: string) {
  await wait(SETTLE_MS);
  const now = again(control);
  const said = notices();
  const title = screenTitle();
  const lines = [did];
  if (now) lines.push(`It now shows: ${line(now)}`);
  else lines.push('That control is no longer on screen.');
  if (title !== before) lines.push(`The screen is now: ${title}. Call "look" before the next step.`);
  if (said.length) lines.push(`The app says: ${said.join(' / ')}`);
  return { now, text: lines.join('\n') };
}

/**
 * `operate_app` → the page's own controls (services/appControl.ts). Jarvis working its own
 * interface: it reads what is on screen and presses or changes it like the user would.
 */
export const operateApp: ToolSpec = {
  name: 'operate_app',
  description:
    'Work this app\'s own interface yourself: any button, switch, choice, list, field or tab that is on screen. Use it when the user asks you to change a setting or press something in Jarvis ' +
    '("turn on the wake word", "switch to the red theme", "open the Voice settings and set the speed to fast") and no other tool of yours does that job directly. ' +
    'Steps: open the right screen with show_screen, then action "look" to read the controls (each has a number, its current value and the heading it is under), then "press" or "set" one by "ref" (that number) or by "label". ' +
    '"set" takes "value": on / off for a switch, the choice text for a list, the text for a field, a number for a slider. After a press the screen may change: look again before the next step. ' +
    'Controls marked "needs the user\'s Approve" act only after they press Approve on screen; password, key and PIN fields are theirs alone to fill. ' +
    'The answer says what the control shows afterwards: report that, never that it worked when it says otherwise. Only do what the user asked for.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['look', 'press', 'set'], description: 'look = list the controls on screen; press = click one; set = change its value.' },
      ref: { type: 'integer', minimum: 1, description: 'The control\'s number from the last "look".' },
      label: { type: 'string', maxLength: 120, description: 'Or its label as shown on screen (when you have no number).' },
      group: { type: 'string', maxLength: 80, description: 'With "label": the heading it is under, when two controls share a label.' },
      value: { type: 'string', maxLength: 2000, description: 'For "set": on / off, a choice, text or a number.' },
      filter: { type: 'string', maxLength: 60, description: 'For "look": only controls whose label or heading has this text.' },
    },
    required: ['action'],
  },
  timeoutMs: APPROVAL_WAIT_MS,
  async run(args, { ipc }) {
    const action = String(args.action);
    const blocked = blockedBy();
    if (blocked) return fail(BLOCKED[blocked], 'Interface not available');

    if (action === 'look') {
      const text = listing(typeof args.filter === 'string' ? args.filter : '');
      return ok(text, `Looked at ${brief(screenTitle(), 50)}`);
    }

    const hasRef = typeof args.ref === 'number';
    const label = typeof args.label === 'string' ? args.label : '';
    if (!hasRef && !label) return fail('Say which control: "ref" (its number from "look") or "label".', 'No control named');
    const found = find({ ref: hasRef ? (args.ref as number) : undefined, label, group: typeof args.group === 'string' ? args.group : undefined });
    if (!found.ok) return notFound(found, hasRef ? `number ${args.ref}` : `"${label}"`);
    const control = found.control;
    const name = `"${control.label}"${control.group ? ` (under "${control.group}")` : ''}`;

    if (control.guard === 'never') return fail(`${name} is a password, key or PIN field. Only the user types those; ask them to fill it in themselves.`, 'Only the user can fill this');
    if (control.disabled) return fail(`${name} is disabled right now, so it cannot be changed. Tell the user; do not say it was done.`, 'Control is disabled');
    if (action === 'set' && args.value === undefined && control.kind !== 'choice' && control.kind !== 'tab') return fail('"set" needs a "value".', 'No value');

    const value = action === 'set' ? String(args.value ?? '') : '';
    const before = screenTitle();
    if (action === 'set' && alreadySet(control, value)) return ok(`${name} already shows ${control.state}. Nothing needed changing.`, `${brief(control.label, 50)}: already set`);

    if (control.guard === 'ask') {
      const res = await ipc.invoke('app-control:ask', { action: action === 'set' ? 'set' : 'press', label: control.label, where: [before, before.endsWith(control.group) ? '' : control.group].filter(Boolean).join(' → '), value: brief(value, 120) });
      if (!res || res.ok !== true || res.approved !== true) {
        return fail(`The user did not approve ${action === 'set' ? 'changing' : 'pressing'} ${name}, so nothing was changed. Tell them so and do not try again unless they ask.`, 'Not approved');
      }
    }

    // The screen may have changed while the question was open.
    const fresh = again(control);
    if (!fresh || fresh.label !== control.label || (control.guard === 'ask' && screenTitle() !== before)) {
      return fail('The screen changed before it could be done, so nothing was changed. Look again.', 'Screen changed');
    }

    if (action === 'press') {
      const done = press(fresh);
      if (!done.ok) return fail(`${name} could not be pressed.`, 'Not pressed');
      const { text } = await report(fresh, before, `Pressed ${name}.`);
      return ok(text, `Pressed ${brief(control.label, 50)}`);
    }

    const done = setValue(fresh, value);
    if (!done.ok) {
      const why = done.why === 'bad_value' ? `That value does not fit ${name}. ${done.hint ?? ''}` : done.why === 'not_settable' ? `${name} has no value to set. ${done.hint ?? ''}` : `${name} cannot be changed right now.`;
      return fail(why.trim(), 'Not changed');
    }
    if (!done.changed) return ok(`${name} already shows ${fresh.state || 'that'}. Nothing needed changing.`, `${brief(control.label, 50)}: already set`);
    const { now, text } = await report(fresh, before, `Changed ${name}.`);
    // A switch or a list that still shows the old value did not take the change.
    if (now && (fresh.kind === 'switch' || fresh.kind === 'list') && now.state === fresh.state) {
      return fail(`${name} still shows ${now.state}: the app did not take the change.${text.includes('The app says') ? ` ${text.slice(text.indexOf('The app says'))}` : ''} Tell the user it did not work.`, 'Did not change');
    }
    return ok(text, `Set ${brief(control.label, 50)}`);
  },
};
