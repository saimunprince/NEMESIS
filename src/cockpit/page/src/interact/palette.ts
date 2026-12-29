// The command palette (Ctrl+K, or Ctrl+Alt+K anywhere in the desktop app): type a few letters of any panel, action, settings
// page or sound and press Enter. Fuzzy, so "sys st" finds "System status"; the last few used come first.
import { IX } from './strings';
import { BX } from '../bridge/strings';

export interface Command { id: string; title: string; group: string; keys?: string; words?: string; /** Only when something is typed: too many to be listed. */ quiet?: boolean; run: () => void }

const RecentKey = 'cockpit.palette.recent', MaxRecent = 6;

/** Scores `q` against `s` as a subsequence: words starting, runs and early matches score higher. Null when it doesn't match. */
export function fuzzy(q: string, s: string): { score: number; hits: number[] } | null {
  // Several words match in any order ("voice set" finds "Settings: Voice"); as one run they score a little higher.
  const words = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    const whole = fuzzyOne(words.join(''), s); let score = 0; const hits = new Set<number>();
    for (const w of words) { const m = fuzzyOne(w, s); if (!m) return whole; score += m.score; m.hits.forEach(h => hits.add(h)); }
    return whole && whole.score >= score ? whole : { score, hits: [...hits].sort((a, b) => a - b) };
  }
  return fuzzyOne(words[0] ?? '', s);
}
function fuzzyOne(q: string, s: string): { score: number; hits: number[] } | null {
  if (!q) return { score: 0, hits: [] };
  const t = s.toLowerCase(); const hits: number[] = []; let score = 0, j = 0, run = 0;
  for (let i = 0; i < t.length && j < q.length; i++) {
    if (t[i] !== q[j]) { run = 0; continue; }
    const start = i === 0 || /[\s:.,(‘“’-]/.test(t[i - 1]);
    score += 1 + (start ? 6 : 0) + run * 3 - Math.min(i, 30) * .03; run++; hits.push(i); j++;
  }
  if (j < q.length) return null;
  return { score: score - (t.length - q.length) * .01, hits };
}

/** The words that stand behind a title: each one typed has to be there as it is, a short one at the start of a word. Letters picked out of a long text would find anything. */
export function behind(q: string, s: string): number | null {
  const t = s.toLowerCase(); let score = 0; for (const w of q.toLowerCase().trim().split(/\s+/)) {
    let i = t.startsWith(w) ? 0 : t.search(new RegExp(`[\\s:.,(‘“’-]${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)), start = i >= 0; if (!start && w.length > 2) i = t.indexOf(w); if (i < 0) return null;
    score += w.length + (start ? 6 : 0) + 1.5 * w.length * (w.length - 1) - Math.min(i, 30) * .03; } return score;
}
function readRecent(): string[] { try { const v = JSON.parse(localStorage.getItem(RecentKey) ?? '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; } catch { return []; } }
function writeRecent(ids: string[]) { try { localStorage.setItem(RecentKey, JSON.stringify(ids.slice(0, MaxRecent))); } catch { /* private window */ } }

export class Palette {
  private root: HTMLDivElement | null = null; private input!: HTMLInputElement; private list!: HTMLDivElement;
  private bar: HTMLDivElement | null = null; private shown: Command[] = []; private sel = 0; private commands: Command[] = [];
  constructor(private source: () => Command[], private onOpen: (open: boolean) => void, /** What is typed may itself be answered (a sum), or said as it stands when nothing has that name. */ private answer: (q: string, nothing: boolean) => Command | null = () => null) {}

  get isOpen() { return this.root != null; }
  toggle() { if (this.root) this.close(); else this.open(); }

  open() {
    if (this.root) { this.input.focus(); this.input.select(); return; }
    this.commands = this.source();
    const root = document.createElement('div'); root.className = 'ix-palette';
    const box = document.createElement('div'); box.className = 'ix-glass ix-edge ix-pal'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', IX.palette.label);
    const input = document.createElement('input'); input.type = 'text'; input.spellcheck = false; input.autocomplete = 'off'; input.placeholder = IX.palette.placeholder;
    input.setAttribute('role', 'combobox'); input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-controls', 'ix-list');
    const list = document.createElement('div'); list.className = 'ix-list'; list.id = 'ix-list'; list.setAttribute('role', 'listbox');
    const foot = document.createElement('div'); foot.className = 'ix-foot'; foot.textContent = IX.palette.hint;
    box.append(input, list, foot); root.appendChild(box); document.body.appendChild(root);
    this.root = root; this.input = input; this.list = list;
    root.addEventListener('pointerdown', ev => { if (ev.target === root) { ev.preventDefault(); this.close(); } });
    input.addEventListener('input', () => { this.sel = 0; this.render(); });
    input.addEventListener('keydown', ev => this.key(ev));
    list.addEventListener('pointermove', ev => { const el = (ev.target as HTMLElement).closest('.ix-item') as HTMLElement | null; if (el) { const n = Number(el.dataset.n); if (n !== this.sel) { this.sel = n; this.mark(); } } });
    list.addEventListener('click', ev => { const el = (ev.target as HTMLElement).closest('.ix-item') as HTMLElement | null; if (el) this.run(Number(el.dataset.n)); });
    this.bar = null; this.onOpen(true); this.render(); list.classList.add('ix-first'); setTimeout(() => list.classList.remove('ix-first'), 700); list.querySelectorAll<HTMLElement>('.ix-item, .ix-group').forEach((e, i) => { if (i < 16) e.style.animationDelay = `${60 + i * 18}ms`; }); input.focus(); setTimeout(() => input.focus(), 30);
  }

  close() { const r = this.root; if (!r) return; this.root = null; r.classList.add('ix-out'); r.inert = true; setTimeout(() => r.remove(), 170); this.onOpen(false); }

  private key(ev: KeyboardEvent) {
    ev.stopPropagation();
    const n = this.shown.length;
    if (ev.key === 'Escape') { ev.preventDefault(); this.close(); }
    else if (ev.key === 'ArrowDown' || ev.key === 'Tab' && !ev.shiftKey) { ev.preventDefault(); if (n) { this.sel = (this.sel + 1) % n; this.mark(); } }
    else if (ev.key === 'ArrowUp' || ev.key === 'Tab' && ev.shiftKey) { ev.preventDefault(); if (n) { this.sel = (this.sel - 1 + n) % n; this.mark(); } }
    else if (ev.key === 'PageDown') { ev.preventDefault(); if (n) { this.sel = Math.min(n - 1, this.sel + 8); this.mark(); } }
    else if (ev.key === 'PageUp') { ev.preventDefault(); if (n) { this.sel = Math.max(0, this.sel - 8); this.mark(); } }
    else if (ev.key === 'Enter') { ev.preventDefault(); this.run(this.sel); }
    else if ((ev.key === 'k' || ev.key === 'K') && ev.ctrlKey) { ev.preventDefault(); this.close(); }
  }

  private run(i: number) {
    const c = this.shown[i]; if (!c) return;
    writeRecent([c.id, ...readRecent().filter(x => x !== c.id)]);
    this.close(); c.run();
  }

  /** The matches, best first; with nothing typed, the recent ones and then everything by group. */
  private matches(q: string): [string, Command[]][] {
    if (!q.trim()) {
      const by = new Map(this.commands.map(c => [c.id, c])); const rec = readRecent().map(id => by.get(id)).filter((c): c is Command => !!c);
      const out: [string, Command[]][] = []; if (rec.length) out.push([IX.palette.recent, rec]);
      for (const g of new Set([BX.pages, IX.palette.panels, IX.palette.actions, ...this.commands.map(c => c.group).filter(g => g !== IX.palette.settings && g !== IX.palette.sounds), IX.palette.settings, IX.palette.sounds])) { const cs = this.commands.filter(c => c.group === g && !c.quiet && !rec.includes(c)); if (cs.length) out.push([g, cs]); }
      return out;
    }
    const rec = readRecent();
    const scored = this.commands.map(c => {
      const a = fuzzy(q, c.title); const b = c.words ? behind(q, c.words) : null; const s = Math.max(a?.score ?? -1e9, (b ?? -1e9) - 2);
      return { c, s: s + (rec.includes(c.id) ? 2 - rec.indexOf(c.id) * .2 : 0), ok: !!a || b != null };
    }).filter(x => x.ok).sort((x, y) => y.s - x.s);
    const own = this.answer(q, !scored.length), all = [...(own ? [own] : []), ...scored.slice(0, 40).map(x => x.c)]; return all.length ? [['', all]] : [];
  }

  private render() {
    const q = this.input.value; const groups = this.matches(q); this.bar ??= document.createElement('div'); this.bar.className = 'ix-bar'; this.list.replaceChildren(this.bar); this.shown = []; this.bar.hidden = !groups.length;
    if (!groups.length) { const d = document.createElement('div'); d.className = 'ix-none'; d.textContent = IX.palette.empty; this.list.appendChild(d); return; }
    for (const [g, cs] of groups) {
      if (g) { const h = document.createElement('div'); h.className = 'ix-group'; h.textContent = g; this.list.appendChild(h); }
      for (const c of cs) {
        const el = document.createElement('div'); el.className = 'ix-item'; el.setAttribute('role', 'option'); el.dataset.n = String(this.shown.length); el.id = 'ix-o' + this.shown.length;
        const title = document.createElement('span'); const hits = new Set(fuzzy(q, c.title)?.hits ?? []);
        if (hits.size) { for (let i = 0; i < c.title.length; i++) { if (hits.has(i)) { const b = document.createElement('b'); b.textContent = c.title[i]; title.appendChild(b); } else title.appendChild(document.createTextNode(c.title[i])); } }
        else title.textContent = c.title;
        el.appendChild(title);
        if (c.keys) { const k = document.createElement('span'); k.className = 'ix-keys'; k.textContent = c.keys; el.appendChild(k); }
        if (!g) { const kd = document.createElement('span'); kd.className = 'ix-kind'; kd.textContent = c.group; el.appendChild(kd); }
        this.list.appendChild(el); this.shown.push(c);
      }
    }
    this.sel = Math.min(this.sel, this.shown.length - 1); this.mark();
  }

  private mark() {
    const els = this.list.querySelectorAll<HTMLElement>('.ix-item'); els.forEach((e, i) => { const on = i === this.sel; e.classList.toggle('ix-sel', on); e.setAttribute('aria-selected', String(on)); });
    const el = els[this.sel]; if (el && this.bar) { this.bar.style.transform = `translateY(${el.offsetTop}px)`; this.bar.style.height = `${el.offsetHeight}px`; } if (el) { el.scrollIntoView({ block: 'nearest' }); this.input.setAttribute('aria-activedescendant', el.id); }
  }
}
