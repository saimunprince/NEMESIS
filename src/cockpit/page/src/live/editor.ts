// One box for typing, laid over a form's field in a live window for as long as the field is being written.
import type { Field } from './spec';
export interface EditSpot { x: number; y: number; w: number; h: number; size: number }
let now: { el: HTMLInputElement | HTMLTextAreaElement; end: (keep: boolean) => void } | null = null;
export const editing = () => !!now;
/** Opens the system's file dialog of a file field; the overlay leaves the screen to it. */
export function choose(el: HTMLInputElement) {
  if (!navigator.userActivation.isActive) return;   // without a press the browser opens nothing, and nothing would bring the overlay back
  const back = () => { window.cockpit?.aside(false); el.removeEventListener('change', back); el.removeEventListener('cancel', back); };
  el.addEventListener('change', back); el.addEventListener('cancel', back); el.click(); window.cockpit?.aside(true);
}
/** Writes a file where the person chooses. True: written. False: it could not be. Null: they changed their mind. */
export async function saveFile(name: string, type: string, end: string, what: () => string | Promise<Blob>): Promise<boolean | null> {
  const pick = (window as unknown as { showSaveFilePicker(o: object): Promise<FileSystemFileHandle> }).showSaveFilePicker;
  try {
    const chosen = pick({ suggestedName: name, types: [{ accept: { [type]: [end] } }] }); window.cockpit?.aside(true);
    const w = await (await chosen.finally(() => window.cockpit?.aside(false))).createWritable(); await w.write(await what()); await w.close(); return true;
  } catch (e) { return (e as Error).name === 'AbortError' ? null : false; }
}
/** One file from this PC, chosen in the system's own dialog; it goes with the form as { name, type, size, data }. */
export function pickFile(accept: string, done: (v: string) => void, tooBig: () => void) {
  const el = document.createElement('input'); el.type = 'file'; if (/^[\w./*,\- ]{1,80}$/.test(accept)) el.accept = accept; window.cockpit?.setClickThrough(false); window.cockpit?.focus(true); const over = () => window.cockpit?.focus(false);
  el.onchange = () => { over(); const f = el.files?.[0]; if (!f) return; if (f.size > 8e6) { tooBig(); return; } const r = new FileReader(); r.onload = () => done(JSON.stringify({ name: f.name, type: f.type, size: f.size, data: String(r.result).replace(/^data:[^,]*,/, '') })); r.readAsDataURL(f); }; el.oncancel = over; choose(el);
}
/** Ends the writing that is going on; what was typed is kept. */
export function endEdit(keep = true) { now?.end(keep); }
export function edit(f: Field, value: string, at: EditSpot, done: (value: string) => void, next: (back: boolean) => void, typed?: (value: string) => void) {
  endEdit(); const long = f.kind === 'long', el = document.createElement(long ? 'textarea' : 'input'); el.className = 'ix-edit'; el.value = value; el.setAttribute('aria-label', f.label); el.placeholder = f.hint; el.spellcheck = false;
  if (el instanceof HTMLInputElement) { el.type = f.kind === 'date' ? 'date' : f.kind === 'time' ? 'time' : 'text'; if (f.kind === 'number') el.inputMode = 'decimal'; } el.maxLength = f.max;
  Object.assign(el.style, { left: `${at.x}px`, top: `${at.y}px`, width: `${at.w}px`, height: `${at.h}px`, fontSize: `${at.size}px` });
  let over = false; const end = (keep: boolean) => { if (over) return; over = true; if (now?.el === el) now = null; if (keep) done(el.value); el.remove(); if (!now) window.cockpit?.focus(false); };
  el.addEventListener('keydown', (ev: Event) => { const k = ev as KeyboardEvent; ev.stopPropagation(); if (k.isComposing) return; if (k.key === 'Escape') { ev.preventDefault(); end(false); } else if (k.key === 'Tab') { ev.preventDefault(); end(true); next(k.shiftKey); } else if (k.key === 'Enter' && (!long || k.ctrlKey)) { ev.preventDefault(); end(true); } });
  if (typed) el.addEventListener('input', () => typed(el.value));
  el.addEventListener('blur', () => setTimeout(() => end(true), 0));
  document.body.append(el); now = { el, end }; window.cockpit?.setClickThrough(false); window.cockpit?.focus(true); el.focus(); if (el instanceof HTMLInputElement && el.type === 'text') el.select();
  if (f.kind === 'date' || f.kind === 'time') try { (el as HTMLInputElement).showPicker(); } catch { /* typed instead */ }
}
