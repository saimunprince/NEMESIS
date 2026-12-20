/**
 * Jarvis operating its own interface: what is on screen right now (buttons, switches, choices,
 * fields, lists, tabs) and pressing or changing one of them, the way the user's own hand would.
 *
 *   look()  → the controls of the top-most screen, each with a number
 *   act()   → press one, or set its value; the answer is what the control shows afterwards
 *
 * It works on the page itself, so a new button or setting needs no code here.
 *
 * Three kinds of control:
 *   open   acted on at once
 *   ask    acted on only after the user presses Approve (deleting, signing out, paying, safety,
 *          keys, accounts, anything that lets Jarvis see or hear more)
 *   never  never touched: password / key / PIN fields, and everything inside the approval banner,
 *          the lock screen, sign-in and first setup (those are the user's own answers)
 */

import { listHandle } from './listControl';

export type ControlKind = 'button' | 'switch' | 'choice' | 'field' | 'list' | 'slider' | 'tab' | 'link';
export type Guard = 'open' | 'ask' | 'never';

export interface Control {
  ref: number;
  kind: ControlKind;
  label: string;
  /** The heading it sits under ("Wake word", "Theme"). */
  group: string;
  /** What it shows now: "on", "off", "selected", a value. Empty for a plain button. */
  state: string;
  /** For a list: the choices. */
  options?: string[];
  disabled: boolean;
  guard: Guard;
  el: HTMLElement;
}

export interface Screen {
  /** "Settings → Voice", "Notes", "Main screen". */
  title: string;
  controls: Control[];
}

/** The user's own answers: never listed, never touched. */
const NEVER_ZONES = '.nx-approve, .nx-lock, .nx-lock-face, .nx-signin, .nx-signin-wait, .nx-onb, [data-self-control="off"]';
/** The chat box: Jarvis typing to itself would only make a loop. */
const SKIP_ZONES = '.nx-composer';
const CANDIDATES =
  'button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="menuitem"], [role="option"]';
const MODALS = '[role="dialog"][aria-modal="true"], [role="alertdialog"]';

/** Settings sections where every change waits for the user's Approve. */
const ASK_SECTIONS = new Set(['keys', 'memory', 'safety', 'facelock', 'people', 'account', 'billing', 'phone', 'connectors', 'mail', 'home', 'devices', 'teach', 'startup', 'brain']);
/**
 * Pages where a change gives Jarvis more power or rewrites who it is: a skill's permissions (run
 * commands, read files) and skills from the internet, its own personality prompt, routines that
 * run on their own, and its memory (approving its own drafts, un-pausing it, rewriting a memory file). Opening them and reading is free; every change there waits for the user.
 */
const ASK_PAGES = new Set(['nx-skills', 'nx-character', 'nx-routines', 'nx-memory']);

const DANGER = /\b(delete|remove|erase|clear|reset|sign ?out|log ?out|disconnect|forget|wipe|revoke|uninstall|unpair|unlink|pay|buy|subscribe|upgrade|purchase|cancel plan|send)\b/i;
const DANGER_BN = /(মুছ|মোছ|সরা(?:ও|ন)|রিসেট|সাইন ?আউট|লগ ?আউট|বিচ্ছিন্ন|ভুলে যা|কিনু?ন|আপগ্রেড|পাঠা)/u;
/** Things that let Jarvis see, hear or read more of the user's life. */
const PRIVATE = /\b(camera|screen|record|recording|notifications?|clipboard|location|face|watch|listen|listening|microphone|wake|meeting|browser|chrome|remote|phone)\b/i;
const PRIVATE_BN = /(ক্যামেরা|স্ক্রিন|রেকর্ড|নোটিফিকেশন|ক্লিপবোর্ড|লোকেশন|মুখ|মাইক|মিটিং|ব্রাউজার|ফোন)/u;
const SECRET = /\b(api ?key|key|token|secret|password|passcode|pin)\b/i;

const clean = (text: unknown, max = 80): string => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const textOf = (el: Element | null | undefined, max = 80): string => (el ? clean(el.textContent, max) : '');

function shown(el: HTMLElement): boolean {
  if (el.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
  // A switch or a segment hides its own <input> and draws the label instead.
  const box = el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio') ? (el.closest('label') as HTMLElement | null) ?? el : el;
  const check = (box as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility;
  if (typeof check === 'function') return check.call(box);
  return true;
}

/** A label's words without the control it wraps (a list's choices are not part of its name). */
function withoutControls(label: Element): string {
  const copy = label.cloneNode(true) as Element;
  for (const inner of copy.querySelectorAll('select, textarea, input, button, [role="listbox"]')) inner.remove();
  return clean(copy.textContent);
}

function byIds(el: Element, attr: string): string {
  const ids = (el.getAttribute(attr) ?? '').split(/\s+/).filter(Boolean);
  return clean(ids.map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '').join(' '));
}

function labelOf(el: HTMLElement): string {
  const aria = clean(el.getAttribute('aria-label'));
  if (aria) return aria;
  const labelled = byIds(el, 'aria-labelledby');
  if (labelled) return labelled;
  // The app's own drop-down is a button that shows its value: its name is its label, as for a field.
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement || listHandle(el)) {
    const own = (el as HTMLInputElement).labels?.[0] ?? el.closest('label');
    const text = own ? withoutControls(own) : '';
    if (text) return text;
    return clean(el.getAttribute('placeholder')) || clean(el.getAttribute('title')) || clean(el.getAttribute('name'));
  }
  return textOf(el) || clean(el.getAttribute('title'));
}

function groupOf(el: HTMLElement): string {
  const fieldset = el.closest('fieldset');
  const legend = fieldset ? textOf(fieldset.querySelector('legend'), 60) : '';
  if (legend) return legend;
  const group = el.closest('.nx-set-group');
  const groupTitle = group ? textOf(group.querySelector('.nx-set-group-title'), 60) : '';
  if (groupTitle) return groupTitle;
  const named = el.closest('[role="group"][aria-label], [role="radiogroup"][aria-label], nav[aria-label], [role="tablist"][aria-label]');
  if (named) return clean(named.getAttribute('aria-label'), 60);
  const section = el.closest('section[aria-labelledby]');
  return section ? byIds(section, 'aria-labelledby') : '';
}

function kindOf(el: HTMLElement): ControlKind | null {
  const role = el.getAttribute('role');
  if (el instanceof HTMLInputElement) {
    const type = el.type;
    if (type === 'hidden' || type === 'file') return null;
    if (type === 'checkbox') return 'switch';
    if (type === 'radio') return 'choice';
    if (type === 'range') return 'slider';
    if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
    return 'field';
  }
  if (el instanceof HTMLTextAreaElement) return 'field';
  if (el instanceof HTMLSelectElement || listHandle(el)) return 'list';
  if (role === 'switch' || role === 'checkbox') return 'switch';
  if (role === 'radio' || role === 'option') return 'choice';
  if (role === 'tab' || el.hasAttribute('aria-current') || el.classList.contains('nx-settings-tab') || el.classList.contains('nx-topnav-item')) return 'tab';
  if (el instanceof HTMLAnchorElement) return 'link';
  return 'button';
}

const isSecret = (el: HTMLElement, label: string) =>
  el instanceof HTMLInputElement && (el.type === 'password' || (kindOf(el) === 'field' && SECRET.test(label)));

function stateOf(el: HTMLElement, kind: ControlKind, label: string): { state: string; options?: string[] } {
  const flag = (name: string) => el.getAttribute(name);
  if (kind === 'switch') {
    const on = el instanceof HTMLInputElement ? el.checked : flag('aria-checked') === 'true';
    return { state: on ? 'on' : 'off' };
  }
  if (kind === 'choice') {
    const on = el instanceof HTMLInputElement ? el.checked : flag('aria-checked') === 'true' || flag('aria-selected') === 'true';
    return { state: on ? 'selected' : 'not selected' };
  }
  if (kind === 'tab') {
    const on = flag('aria-selected') === 'true' || (el.hasAttribute('aria-current') && flag('aria-current') !== 'false');
    return { state: on ? 'open' : '' };
  }
  if (kind === 'list' && el instanceof HTMLSelectElement) {
    const options = [...el.options].map((o) => clean(o.textContent, 40)).filter(Boolean);
    return { state: clean(el.selectedOptions[0]?.textContent, 40), options: options.slice(0, 20) };
  }
  const list = kind === 'list' ? listHandle(el) : undefined;
  if (list) {
    const choices = list.choices();
    const options = choices.map((o) => clean(o.label, 40)).filter(Boolean);
    return { state: clean(choices.find((o) => o.value === list.value())?.label, 40), options: options.slice(0, 20) };
  }
  if (kind === 'slider' && el instanceof HTMLInputElement) return { state: `${el.value} (from ${el.min || '0'} to ${el.max || '100'})` };
  if (kind === 'field' && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
    if (isSecret(el, label)) return { state: el.value ? 'filled (hidden)' : 'empty' };
    return { state: el.value ? `"${clean(el.value, 60)}"` : 'empty' };
  }
  if (flag('aria-pressed')) return { state: flag('aria-pressed') === 'true' ? 'on' : 'off' };
  if (flag('aria-expanded')) return { state: flag('aria-expanded') === 'true' ? 'expanded' : 'collapsed' };
  return { state: '' };
}

/**
 * The Settings section a control sits in ("safety"), or '' outside Settings and for the section list
 * itself. A dialog opened from a section is drawn outside Settings (components/Dialog.tsx puts it at
 * the end of the app), so a control in a dialog while Settings is open counts as that section's: a
 * window opened from an "ask first" section asks first too.
 */
function settingsSection(el: HTMLElement): string {
  const settings = el.closest('.nx-settings');
  if (settings) {
    if (el.closest('.nx-settings-nav')) return '';
    return settings.querySelector('.nx-settings-tab[aria-current="page"]')?.getAttribute('data-section') ?? '';
  }
  if (!el.closest('.nx-dlg')) return '';
  for (const tab of el.ownerDocument.querySelectorAll<HTMLElement>('.nx-settings .nx-settings-tab[aria-current="page"]')) {
    const open = tab.closest<HTMLElement>('.nx-settings');
    if (open && shown(open)) return tab.getAttribute('data-section') ?? '';
  }
  return '';
}

function guardOf(el: HTMLElement, kind: ControlKind, label: string, group: string): Guard {
  if (isSecret(el, label)) return 'never';
  if (kind === 'tab') return 'open';
  if (ASK_SECTIONS.has(settingsSection(el))) return 'ask';
  if (ASK_PAGES.has(el.closest('[data-page]')?.getAttribute('data-page') ?? '') && !/^(close|back|cancel)$/i.test(label)) return 'ask';
  if (/danger/.test(el.className)) return 'ask';
  const words = `${label} ${group}`;
  if (DANGER.test(label) || DANGER_BN.test(label)) return 'ask';
  if (kind !== 'button' && kind !== 'link' && (PRIVATE.test(words) || PRIVATE_BN.test(words))) return 'ask';
  return 'open';
}

function describe(el: HTMLElement, ref: number): Control | null {
  const kind = kindOf(el);
  if (!kind) return null;
  const label = labelOf(el);
  if (!label) return null;
  const group = groupOf(el);
  const disabled = (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true' || Boolean(el.closest('fieldset[disabled]'));
  return { ref, kind, label, group: group === label ? '' : group, ...stateOf(el, kind, label), disabled, guard: guardOf(el, kind, label, group), el };
}

/** The top-most screen: the last open dialog, or the whole app when none is open. */
function rootOf(doc: Document): HTMLElement {
  const open = [...doc.querySelectorAll<HTMLElement>(MODALS)].filter((d) => !d.closest(NEVER_ZONES) && !d.matches(NEVER_ZONES) && shown(d));
  return open[open.length - 1] ?? doc.body;
}

function titleOf(root: HTMLElement): string {
  if (root === root.ownerDocument.body) return 'Main screen';
  const title = byIds(root, 'aria-labelledby') || clean(root.getAttribute('aria-label')) || 'A dialog';
  const tab = textOf(root.querySelector('.nx-settings-tab[aria-current="page"] .nx-settings-tab-label') ?? root.querySelector('.nx-settings-tab[aria-current="page"]'), 40);
  return tab && !title.includes(tab) ? `${title} → ${tab}` : title;
}

let refs = new Map<number, HTMLElement>();
let nextRef = 1;

/** Is one of the user's own questions (approval, lock, sign-in, setup) covering the app? */
export function blockedBy(doc: Document = document): string {
  for (const zone of doc.querySelectorAll<HTMLElement>('.nx-lock, .nx-signin, .nx-onb')) if (shown(zone)) return zone.classList.contains('nx-lock') ? 'locked' : 'setup';
  return '';
}

export function look(doc: Document = document): Screen {
  const root = rootOf(doc);
  refs = new Map();
  const controls: Control[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(CANDIDATES)) {
    if (el.closest(NEVER_ZONES) || el.closest(SKIP_ZONES) || !shown(el)) continue;
    // A switch drawn as <label><input/></label>: the input is the control, not anything around it.
    if (!(el instanceof HTMLInputElement) && el.querySelector('input, select, textarea')) continue;
    const control = describe(el, nextRef);
    if (!control) continue;
    refs.set(nextRef, el);
    nextRef += 1;
    controls.push(control);
  }
  return { title: titleOf(root), controls };
}

/** One line per control, as the brain reads it. */
export function line(c: Control): string {
  const parts = [`[${c.ref}] ${c.kind} "${c.label}"`];
  if (c.state) parts.push(`= ${c.state}`);
  if (c.options?.length) parts.push(`(choices: ${c.options.join(' | ')})`);
  if (c.group) parts.push(`· under "${c.group}"`);
  if (c.disabled) parts.push('· disabled');
  if (c.guard === 'ask') parts.push('· needs the user\'s Approve');
  if (c.guard === 'never') parts.push('· only the user can fill this');
  return parts.join(' ');
}

const norm = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export type Found = { ok: true; control: Control } | { ok: false; why: 'none' | 'many' | 'gone'; choices: Control[] };

/** A control by its number from the last look, or by its label (and, when given, the heading it is under). */
export function find(target: { ref?: number; label?: string; group?: string }, doc: Document = document): Found {
  if (typeof target.ref === 'number') {
    const el = refs.get(target.ref);
    if (!el || !el.isConnected || el.closest(NEVER_ZONES) || !rootOf(doc).contains(el)) return { ok: false, why: 'gone', choices: [] };
    const control = describe(el, target.ref);
    return control ? { ok: true, control } : { ok: false, why: 'gone', choices: [] };
  }
  const want = norm(target.label ?? '');
  if (!want) return { ok: false, why: 'none', choices: [] };
  const under = norm(target.group ?? '');
  const all = look(doc).controls.filter((c) => !under || norm(c.group).includes(under));
  const exact = all.filter((c) => norm(c.label) === want);
  const loose = exact.length ? exact : all.filter((c) => norm(c.label).includes(want) || norm(`${c.group} ${c.label}`).includes(want));
  if (loose.length === 1) return { ok: true, control: loose[0] };
  return { ok: false, why: loose.length ? 'many' : 'none', choices: loose.slice(0, 8) };
}

function typeInto(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  // The page's own framework watches the element's value: set it the way typing does, then say so.
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

const YES = /^(on|true|yes|1|enable|enabled|checked|selected)$/i;
const NO = /^(off|false|no|0|disable|disabled|unchecked)$/i;

/** Does the control already show what "set" asks for? (Then there is nothing to do, and nothing to ask.) */
export function alreadySet(control: Control, raw: string): boolean {
  const value = String(raw ?? '').trim();
  if (control.kind === 'switch' || (control.kind === 'button' && (control.state === 'on' || control.state === 'off'))) {
    return (YES.test(value) && control.state === 'on') || (NO.test(value) && control.state === 'off');
  }
  if (control.kind === 'choice' || control.kind === 'tab') return control.state === 'selected' || control.state === 'open';
  if (control.kind === 'list') return norm(control.state) === norm(value) && value !== '';
  return false;
}

export type Done = { ok: true; changed: boolean } | { ok: false; why: 'disabled' | 'bad_value' | 'not_settable'; hint?: string };

export function press(control: Control): Done {
  if (control.disabled) return { ok: false, why: 'disabled' };
  control.el.scrollIntoView?.({ block: 'nearest' });
  control.el.focus?.();
  control.el.click();
  return { ok: true, changed: true };
}

export function setValue(control: Control, raw: string): Done {
  if (control.disabled) return { ok: false, why: 'disabled' };
  const el = control.el;
  const value = String(raw ?? '').trim();
  if (control.kind === 'switch' || (control.kind === 'button' && (control.state === 'on' || control.state === 'off'))) {
    const want = YES.test(value) ? 'on' : NO.test(value) ? 'off' : '';
    if (!want) return { ok: false, why: 'bad_value', hint: 'Use "on" or "off".' };
    if (control.state === want) return { ok: true, changed: false };
    return press(control);
  }
  if (control.kind === 'choice' || control.kind === 'tab') {
    if (control.state === 'selected' || control.state === 'open') return { ok: true, changed: false };
    return press(control);
  }
  if (control.kind === 'list' && el instanceof HTMLSelectElement) {
    const want = norm(value);
    const option = [...el.options].find((o) => norm(o.textContent ?? '') === want || norm(o.value) === want) ?? [...el.options].find((o) => want && norm(o.textContent ?? '').includes(want));
    if (!option || option.disabled) return { ok: false, why: 'bad_value', hint: `Choices: ${(control.options ?? []).join(' | ')}` };
    if (el.value === option.value) return { ok: true, changed: false };
    typeInto(el, option.value);
    return { ok: true, changed: true };
  }
  const list = control.kind === 'list' ? listHandle(el) : undefined;
  if (list) {
    const want = norm(value);
    const choices = list.choices();
    const option = choices.find((o) => norm(o.label) === want || norm(o.value) === want) ?? choices.find((o) => want && norm(o.label).includes(want));
    if (!option || option.disabled) return { ok: false, why: 'bad_value', hint: `Choices: ${(control.options ?? []).join(' | ')}` };
    if (list.value() === option.value) return { ok: true, changed: false };
    return list.choose(option.value) ? { ok: true, changed: true } : { ok: false, why: 'bad_value' };
  }
  if (control.kind === 'slider' && el instanceof HTMLInputElement) {
    const n = Number(value);
    if (!Number.isFinite(n)) return { ok: false, why: 'bad_value', hint: 'Give a number.' };
    const min = el.min === '' ? 0 : Number(el.min);
    const max = el.max === '' ? 100 : Number(el.max);
    if (n < min || n > max) return { ok: false, why: 'bad_value', hint: `Between ${min} and ${max}.` };
    typeInto(el, String(n));
    return { ok: true, changed: true };
  }
  if (control.kind === 'field' && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
    if (el.readOnly) return { ok: false, why: 'disabled' };
    el.focus?.();
    typeInto(el, value);
    return { ok: true, changed: true };
  }
  return { ok: false, why: 'not_settable', hint: 'This one can only be pressed.' };
}

/** What the app itself is saying right now ("Saved", an error line). */
export function notices(doc: Document = document): string[] {
  const out: string[] = [];
  for (const el of rootOf(doc).querySelectorAll<HTMLElement>('[role="alert"], [role="status"]')) {
    if (el.closest(NEVER_ZONES) || !shown(el)) continue;
    const text = textOf(el, 160);
    if (text && !out.includes(text)) out.push(text);
  }
  return out.slice(0, 4);
}

/** The same control as it is now (after a press), or null when it left the screen. */
export function again(control: Control, doc: Document = document): Control | null {
  if (!control.el.isConnected || !rootOf(doc).contains(control.el)) return null;
  return describe(control.el, control.ref);
}

export const screenTitle = (doc: Document = document): string => titleOf(rootOf(doc));
