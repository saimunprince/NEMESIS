/**
 * The few pieces the settings window is made of (Kit.cs): words, hairlines and one accent. No boxes, no
 * icons, no panels. Sizes are WPF device-independent pixels, which are CSS pixels.
 */
import { S } from './strings';
import { banglaFontUrl } from '../i18n';

// The accent and the quiet greys are CSS variables, so the window follows the cockpit's accent and high contrast (SettingsWindow.paint).
export const SignalHex = '#80DBED';
export const Ground = '#0D0F11', Ice = '#F1F6F9', Mist = 'var(--it-mist, #A9B0B5)', Faint = 'var(--it-faint, #80888E)', Line = '#23282C', Signal = `var(--it-signal, ${SignalHex})`, Amber = '#F5B85C', Good = '#8CD6A8';
const Under = '#4B5359', Thumb = '#3A4147';

/** Says something in the line at the bottom of the window (Kit.Say). */
export let Say: ((s: string) => void) | null = null;
export function setSay(f: ((s: string) => void) | null): void { Say = f; }
export function errorText(e: unknown): string { return e instanceof Error ? e.message : String(e); }

export type El = HTMLElement;
export type Act = () => Promise<void> | void;
export type Setter = (v: string) => Promise<void> | void;

let styled = false;
/** The window's look, once per document. Fonts come from the cockpit's assets folder, served next to the page. */
export function installStyle(): void {
  if (styled) return;
  styled = true;
  const font = banglaFontUrl;
  const css = `
@font-face { font-family: 'Anek'; src: url('${font}') format('truetype'); font-weight: 100 800; font-stretch: 75% 125%; font-display: swap; }
@font-face { font-family: 'Anek Bangla'; src: url('${banglaFontUrl}') format('truetype'); font-weight: 100 800; font-stretch: 75% 125%; font-display: swap; unicode-range: U+0980-09FF, U+200C-200D, U+25CC; }
.it-set { position: relative; box-sizing: border-box; width: 100%; height: 100%; min-width: 0; background: ${Ground}; color: ${Ice};
  font-family: 'Anek', 'Anek Bangla', 'Anek Devanagari', 'Segoe UI', 'Nirmala UI', 'Noto Sans', Ubuntu, sans-serif; font-kerning: normal; zoom: var(--it-zoom, 1);
  -webkit-font-smoothing: antialiased; display: grid; grid-template-columns: 208px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) auto;
  padding: 36px 32px 22px 48px; overflow: hidden; user-select: text; }
.it-set *, .it-set *::before, .it-set *::after { box-sizing: border-box; }
.it-set .it-nav { grid-column: 1; grid-row: 1 / span 2; display: flex; flex-direction: column; align-items: flex-start; flex-wrap: nowrap; min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-width: none; padding-right: 14px; }
.it-set .it-nav > * { flex: none; max-width: 100%; }
.it-set .it-nav > .it-input { position: sticky; top: 0; z-index: 1; width: 100% !important; background: #07112a; padding: 6px 8px; margin-bottom: 2px; font-size: 15px; }
.it-set .it-found { background: color-mix(in srgb, ${Signal} 12%, transparent); }
.it-set .it-scroll { grid-column: 2; grid-row: 1; overflow-y: auto; overflow-x: hidden; min-height: 0; }
@supports not selector(::-webkit-scrollbar) { .it-set .it-scroll, .it-set .it-offer { scrollbar-width: thin; scrollbar-color: ${Thumb} transparent; } }
.it-set .it-scroll::-webkit-scrollbar, .it-set .it-offer::-webkit-scrollbar { width: 10px; }
.it-set .it-scroll::-webkit-scrollbar-button, .it-set .it-offer::-webkit-scrollbar-button { display: none; height: 0; }
.it-set .it-scroll::-webkit-scrollbar-track, .it-set .it-offer::-webkit-scrollbar-track { background: transparent; }
.it-set .it-scroll::-webkit-scrollbar-thumb, .it-set .it-offer::-webkit-scrollbar-thumb { background: ${Thumb}; border: 3.5px solid transparent; background-clip: content-box; border-radius: 5px; }
.it-set .it-scroll::-webkit-scrollbar-thumb:hover, .it-set .it-offer::-webkit-scrollbar-thumb:hover { background: ${Signal}; background-clip: content-box; }
.it-set .it-page { width: clamp(400px, calc(100% - 40px), 860px); display: flex; flex-direction: column; align-items: stretch; }
.it-set .it-say { grid-column: 2; grid-row: 2; margin-top: 12px; min-height: 24px; }
.it-set .it-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.it-set .it-do { appearance: none; background: transparent; border: 0; border-bottom: 1px solid transparent; padding: 3px 2px; margin: 0; cursor: pointer;
  font: inherit; color: inherit; text-align: left; align-self: flex-start; outline: none; }
.it-set .it-do:hover, .it-set .it-do:focus-visible { border-bottom-color: ${Signal}; }
.it-set .it-do:disabled { opacity: .45; cursor: default; }
.it-set .it-pick { display: flex; flex-direction: row; flex-wrap: wrap; justify-content: flex-end; align-items: flex-start; flex: none; }
/* Bangla: vowel signs sit above and below the line, so lines are further apart (inline line heights are 1.42) */
.it-set:lang(bn) .it-text { line-height: 1.58 !important; }
.it-set:lang(bn) .it-input, .it-set:lang(bn) .it-hint { line-height: 1.58; }
.it-set .it-pick > .it-do { margin-left: 18px; }
.it-set .it-side { display: flex; flex-direction: row; justify-content: flex-end; align-items: center; flex: none; }
.it-set .it-side > * + * { margin-left: 20px; }
.it-set .it-row { display: flex; flex-direction: row; align-items: flex-start; border-bottom: 1px solid ${Line}; }
.it-set .it-row > .it-left { flex: 1 1 auto; min-width: 0; margin: 13px 36px 13px 0; display: flex; flex-direction: column; }
.it-set .it-row > .it-right { flex: 0 0 auto; max-width: 62%; margin: 10px 0 10px 0; }
.it-set .it-row > .it-right.it-is-text { margin-top: 13px; }
.it-set .it-field { position: relative; flex: none; align-self: flex-end; }
.it-set .it-input { display: block; width: 100%; background: transparent; color: ${Ice}; caret-color: ${Signal}; border: 0; border-bottom: 1px solid ${Under};
  border-radius: 0; padding: 4px 0; margin: 0; font: inherit; font-size: 16px; line-height: 22.72px; outline: none; text-align: right; }
.it-set .it-input.it-secret, .it-set .it-input.it-left-align { text-align: left; }
.it-set .it-input:focus { border-bottom-color: ${Signal}; }
.it-set .it-hint { position: absolute; top: 0; bottom: 1px; display: flex; align-items: center; margin: 0 2px; pointer-events: none; color: ${Faint}; font-size: 16px; }
.it-set .it-hint.it-r { right: 0; } .it-set .it-hint.it-l { left: 0; }
.it-set .it-offer { max-height: 280px; overflow-y: auto; margin: 8px 0; display: flex; flex-direction: column; align-items: flex-start; }
.it-set .it-inside { margin: 0 0 14px 28px; display: flex; flex-direction: column; }
.it-set .it-acts { display: flex; flex-direction: row; margin-top: 12px; }
.it-set .it-qr { margin-top: 18px; width: 230px; height: 230px; image-rendering: pixelated; }
@media (max-width: 720px) {
  .it-set { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr) auto; padding: 16px; }
  .it-set .it-nav { grid-row: 1; grid-column: 1; flex-direction: row; flex-wrap: wrap; gap: 0 14px; margin-bottom: 8px; max-height: 34vh; }
  .it-set .it-scroll { grid-column: 1; grid-row: 2; }
  .it-set .it-say { grid-column: 1; grid-row: 3; }
  .it-set .it-page { width: 100%; }
}`;
  const st = document.createElement('style');
  st.dataset.cockpit = 'settings';
  st.textContent = css;
  document.head.appendChild(st);
}

/** Text(s, size, ink, weight): wrapping, with the cockpit's line height of 1.42. */
export function Text(s: string, size = 16, ink: string = Ice, weight = 400): El {
  const t = document.createElement('div');
  t.className = 'it-text';
  t.textContent = s;
  t.style.fontSize = size + 'px';
  t.style.lineHeight = size * 1.42 + 'px';
  t.style.color = ink;
  if (weight !== 400) t.style.fontWeight = String(weight);
  return t;
}

export function Stack(...c: El[]): El {
  const s = document.createElement('div');
  s.style.display = 'flex';
  s.style.flexDirection = 'column';
  for (const x of c) s.appendChild(x);
  return s;
}

/** Sets the margin, as the cockpit's Gap(l, t, r, b). */
export function Gap<T extends El>(e: T, l = 0, t = 0, r = 0, b = 0): T {
  e.style.margin = `${t}px ${r}px ${b}px ${l}px`;
  return e;
}

/** A word that does something. It is disabled while its action runs, and any error is said at the bottom. */
export function Do(word: string, act: Act, ink: string = Signal, size = 16): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'it-do';
  b.setAttribute('aria-label', word);
  b.appendChild(Text(word, size, ink));
  b.addEventListener('click', async () => {
    b.disabled = true;
    try { await act(); } catch (e) { Say?.(errorText(e)); } finally { b.disabled = false; }
  });
  return b;
}

/** The word inside a Do or Pick button, to recolour it. */
export function inkOf(b: El, ink: string): void { const t = b.firstElementChild as El | null; if (t) t.style.color = ink; }

/** A choice written out as words; the chosen one is lit. */
export function Pick(name: string, of: readonly (readonly [string, string])[], now: string, set: Setter): El {
  const p = document.createElement('div');
  p.className = 'it-pick';
  p.setAttribute('role', 'radiogroup');
  p.setAttribute('aria-label', name);
  const all: { v: string; b: HTMLButtonElement }[] = [];
  let current = now;
  const choose = async (v: string) => {
    if (v === current) return;
    current = v;
    for (const x of all) { inkOf(x.b, x.v === v ? Signal : Faint); x.b.setAttribute('aria-checked', String(x.v === v)); x.b.tabIndex = x.v === v ? 0 : -1; }
    try { await set(v); } catch (e) { Say?.(errorText(e)); }
  };
  of.forEach(([v, w], i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'it-do';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', `${name}: ${w}`);
    b.setAttribute('aria-checked', String(v === now));
    b.tabIndex = v === now || (!of.some((x) => x[0] === now) && i === 0) ? 0 : -1;
    b.appendChild(Text(w, 16, v === now ? Signal : Faint));
    b.addEventListener('click', () => void choose(v));
    b.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const j = (i + step + all.length) % all.length;
      all[j].b.focus();
      void choose(all[j].v);
    });
    all.push({ v, b });
    p.appendChild(b);
  });
  return p;
}

export function Switch(name: string, on: boolean, set: Setter): El {
  return Pick(name, [['true', S.on], ['false', S.off]], on ? 'true' : 'false', set);
}

/** A line to type on. An empty line doesn't look like something to type in, so it says so. */
export function Field(name: string, now: string, set: Setter, width = 260, secret = false): El {
  const g = document.createElement('div');
  g.className = 'it-field';
  g.style.width = width + 'px';
  const box = Box(name, now, set, width, secret);
  const hint = document.createElement('div');
  hint.className = 'it-hint ' + (secret ? 'it-l' : 'it-r');
  hint.textContent = secret ? S.pasteHere : S.typeHere;
  hint.setAttribute('aria-hidden', 'true');
  const look = () => { hint.style.display = box.value.length === 0 && document.activeElement !== box ? '' : 'none'; };
  box.addEventListener('input', look);
  box.addEventListener('focus', look);
  box.addEventListener('blur', look);
  look();
  g.append(box, hint);
  return g;
}

/** The text box itself: saves when it loses focus or on Enter; a secret is sent on Enter and cleared at once. */
export function Box(name: string, now: string, set: Setter, width: number, secret = false): HTMLInputElement {
  const t = document.createElement('input');
  t.className = 'it-input' + (secret ? ' it-secret' : '');
  t.style.width = width + 'px';
  t.setAttribute('aria-label', name);
  t.spellcheck = false;
  t.autocomplete = 'off';
  if (secret) {
    t.type = 'password';
    t.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter' || t.value.length === 0) return;
      const v = t.value;
      t.value = '';
      t.dispatchEvent(new Event('input'));
      try { await set(v); } catch (x) { Say?.(errorText(x)); }
    });
    return t;
  }
  t.type = 'text';
  t.value = now;
  let was = now;
  const save = async () => {
    const v = t.value.trim();
    if (v === was) return;
    try { await set(v); was = v; Say?.(S.saved); } catch (x) { Say?.(errorText(x)); }
  };
  t.addEventListener('blur', () => void save());
  t.addEventListener('keydown', (e) => { if (e.key === 'Enter') void save(); });
  return t;
}

/** A long list to choose from, with a box to narrow it down. */
export function Offer(at: El, of: readonly (readonly [string, string])[], now: string | null | undefined, set: Setter): void {
  at.replaceChildren();
  const rows = document.createElement('div');
  rows.className = 'it-offer';
  const show = (q: string) => {
    rows.replaceChildren();
    const ql = q.toLowerCase();
    for (const [v, w] of of.filter((x) => x[1].toLowerCase().includes(ql)).slice(0, 200)) rows.appendChild(Do(w, () => set(v), v === now ? Signal : Mist, 15));
    if (!rows.childElementCount) rows.appendChild(Text(S.nothingMatches, 15, Faint));
  };
  if (of.length > 12) {
    const f = Box(S.narrowName, '', () => undefined, 300);
    f.classList.add('it-left-align');
    f.addEventListener('input', () => show(f.value.trim()));
    at.appendChild(Gap(Text(S.narrowHint, 14.5, Mist), 0, 8));
    at.appendChild(f);
  }
  at.appendChild(rows);
  show('');
}

/** Things side by side at the right, 20 apart, centred on one line. */
export function Side(...e: El[]): El {
  const p = document.createElement('div');
  p.className = 'it-side';
  for (const x of e) p.appendChild(x);
  return p;
}

/** One setting: what it is, what it means, and the control, on a shared baseline. */
export function Row(title: string, about: string | null | undefined, right: El | null, tone?: string | null): El {
  const g = document.createElement('div');
  g.className = 'it-row';
  const l = document.createElement('div');
  l.className = 'it-left';
  l.appendChild(Text(title, 17, tone ?? Ice));
  if (about) l.appendChild(Gap(Text(about, 14.5, Mist), 0, 1));
  g.appendChild(l);
  if (right) {
    const r = document.createElement('div');
    r.className = 'it-right' + (right.classList.contains('it-text') ? ' it-is-text' : '');
    r.appendChild(right);
    g.appendChild(r);
  }
  return g;
}

export function Head(s: string): El {
  return Gap(Text(s, 23, Ice, 500), 0, 30, 0, 6);
}
