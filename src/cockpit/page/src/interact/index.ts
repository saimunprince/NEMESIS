// How the cockpit feels to use: the command palette, tooltips, keyboard focus, soft snapping while a window is dragged, and the
// toast line. The App hands over a small Host; everything here is DOM or a few numbers, so it costs the drawing loop nothing
// while idle (the tooltip and toast animate in CSS, the focus ring is drawn once by the panel that has it).
import { Inside, Samples } from '../inside';
import { SECTIONS } from '../features/settings';
import { tx } from '../features/text';
import { getName } from '../i18n';
import { answer } from './calc';
import { LX } from '../live/strings';
import type { Panel, Touch } from '../panels/panel';
import { Palette, type Command } from './palette';
import type { Offer } from '../bridge';
import { BX } from '../bridge/strings';
import { installStyle } from './style';
import { IX } from './strings';
import { S } from '../strings';
import { settingsStrings } from '../settings';

export { IX } from './strings';
export * from './layout';

export interface Host {
  /** Something was done or needs a look: the orb sends out a ring. */
  ring(): void;
  /** Whether a sentence is one this computer answers by itself, and answering it. */
  can(text: string): boolean; hear(text: string): void;
  panels(): Panel[];
  k(): number;
  act(from: string, id: string): string;
  openSettings(section?: string): void;
  /** The owner's protocols (src/features/future.ts), each to be run. */
  protocols(): { title: string; run: () => void }[];
  /** Notes, goals, people and all else the owner keeps, each opened by itself. */
  records(): { id: string; group: string; title: string; words: string; run: () => void }[];
  /** What the core brings along: its pages, its actions and its ways of talking. */
  offers(): { pages: Offer[]; actions: Offer[]; modes: { id: string; label: string }[] };
  sounds(): string[];
  typeKey(): string;
  wake(): void;
  /** Called when the palette opens or closes, so the window takes the mouse and keyboard while it is open. */
  /** Live windows that can be opened: this PC's own and the ones the core offers. */
  windows(): [string, string][];
  lit(id: string): boolean;
  modal(open: boolean): void;
  deepName(): string;
}

type Focus = { pid: string; tid: string };
export type Guide = { x?: number; y?: number };

const DockKeys: Record<string, string> = { talk: 'Ctrl+Alt+V', review: 'Ctrl+Alt+P', hud: 'Ctrl+Alt+H', approve: 'Ctrl+Alt+Y', decline: 'Ctrl+Alt+N', clear: 'Ctrl+Alt+X' };

/** What else people call these windows, in either language, for the palette. */
const Also: Record<string, string> = {
  network: 'wifi wi-fi internet connection ports নেটওয়ার্ক নেটওয়ার্ক ইন্টারনেট ওয়াইফাই', media: 'volume music song player mixer headphones speakers ভলিউম গান মিউজিক শব্দ', files: 'folders downloads documents explorer ফাইল ফোল্ডার ডাউনলোড', device: 'computer specs memory uptime পিসি কম্পিউটার', apps: 'task manager processes cpu ram চালু অ্যাপ', programs: 'installed apps software launcher lock sleep restart shut down প্রোগ্রাম অ্যাপ সফটওয়্যার', notices: 'notifications inbox messages নোটিশ নোটিফিকেশন', clipboard: 'copied copy paste history কপি পেস্ট', windows: 'switch alt tab উইন্ডো', tasks: 'to-do todo reminders alarm কাজ রিমাইন্ডার', layouts: 'arrange workspace সাজানো',
  clock: 'stopwatch laps world time cities sunset sunrise moon ঘড়ি ঘড়ি স্টপওয়াচ সূর্য চাঁদ', scan: 'health check updates services restart পরীক্ষা আপডেট', notes: 'write memo নোট', calendar: 'month date events ক্যালেন্ডার তারিখ', money: 'expenses spending income budget টাকা খরচ', habits: 'streak অভ্যাস', goals: 'target লক্ষ্য', journal: 'diary mood ডায়েরি ডায়েরি', focus: 'pomodoro ফোকাস', trends: 'history forecast graph', vault: 'backup restore ব্যাকআপ', problems: 'errors log সমস্যা', people: 'contacts birthday মানুষ জন্মদিন', snippets: 'ready text paste', briefing: 'morning summary ব্রিফিং', say: 'help commands what can you do সাহায্য', week: 'review report সপ্তাহ',
};

export class Interact {
  readonly palette: Palette;
  private tip: HTMLDivElement; private tipTimer = 0; private tipKey = ''; private toastEl: HTMLDivElement; private toastTimer = 0;
  private focus: Focus | null = null; private keyboard = false;

  constructor(private host: Host) {
    installStyle();
    this.tip = document.createElement('div'); this.tip.className = 'ix-glass ix-tip'; this.tip.setAttribute('role', 'tooltip'); document.body.appendChild(this.tip);
    this.toastEl = document.createElement('div'); this.toastEl.className = 'ix-glass ix-edge ix-toast'; this.toastEl.setAttribute('role', 'status'); this.toastEl.setAttribute('aria-live', 'polite'); document.body.appendChild(this.toastEl);
    // The first time the browser paints glass text over the canvas it stalls for a few hundred ms (measured: one-time 200-280 ms
    // gaps on the first tooltip). Paint both once, nearly invisible, while the cockpit is still starting, so it never shows later.
    for (const el of [this.tip, this.toastEl]) { el.textContent = 'the cockpit'; el.style.opacity = '.01'; el.style.visibility = 'visible'; el.style.transition = 'none'; }
    setTimeout(() => { for (const el of [this.tip, this.toastEl]) { el.style.opacity = ''; el.style.visibility = ''; el.style.transition = ''; } }, 400);
    this.domTips(); this.palette = new Palette(() => this.commands(), open => { if (open) { this.hideTip(); } this.host.modal(open); this.host.wake(); }, (q, nothing) => { const a = answer(q); return a ? { id: 'sum', title: a, group: IX.palette.copies, run: () => void navigator.clipboard?.writeText(a.split(' = ').pop()!).then(() => this.toast(LX.copiedText, 'good'), () => this.toast(LX.failed, 'warn')) } : nothing || this.host.can(q) ? { id: 'ask', title: q.trim(), group: IX.palette.actions, run: () => this.host.hear(q) } : null; });
  }

  /** The stage scale, for the DOM parts. */
  scale(k: number) { document.documentElement.style.setProperty('--ix-k', String(k)); }
  /** Where the toast line stands, in design pixels from the top. */
  toastAt(y: number) { document.documentElement.style.setProperty('--ix-toast-top', `${y}px`); }

  // ------------------------------------------------------------------ toast
  toast(text: string, tone: 'info' | 'good' | 'warn' = 'info', seconds = 2.2, acts: [string, () => void][] = []) {
    if (tone !== 'info') this.host.ring(); const t = this.toastEl; t.replaceChildren(); const d = document.createElement('span'); d.className = 'ix-dot'; t.append(d, document.createTextNode(text)); t.classList.toggle('ix-acts', acts.length > 0);
    for (const [label, run] of acts) { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', () => { t.classList.remove('ix-on'); run(); }); t.append(b); }
    t.classList.toggle('ix-good', tone === 'good'); t.classList.toggle('ix-warn', tone === 'warn'); t.classList.add('ix-on'); t.style.setProperty('--ix-stay', `${seconds}s`); t.classList.toggle('ix-b', !t.classList.toggle('ix-a'));
    clearTimeout(this.toastTimer); this.toastTimer = window.setTimeout(() => t.classList.remove('ix-on'), seconds * 1000);
  }

  /** What the toast says now; '' when none stands. */
  get shown() { return this.toastEl.classList.contains('ix-on') ? this.toastEl.textContent ?? '' : ''; }
  hush() { this.toastEl.classList.remove('ix-on'); }

  // ------------------------------------------------------------------ tooltips
  /** The DOM parts (the chat's buttons) use the same tooltip: anything with data-tip. */
  private domTips() {
    let at: HTMLElement | null = null; const off = () => { if (at) { at = null; this.hideTip(); } };
    document.addEventListener('pointerover', e => {
      const el = (e.target as Element)?.closest?.('[data-tip]') as HTMLElement | null; if (el === at) return; off(); if (!el || e.pointerType === 'touch') return; at = el; clearTimeout(this.tipTimer);
      this.tipTimer = window.setTimeout(() => {
        if (at !== el || !el.isConnected) return; const r = el.getBoundingClientRect(), t = this.tip, up = r.top > 60; t.replaceChildren(document.createTextNode(el.dataset.tip ?? '')); t.classList.toggle('ix-below', !up);
        const half = t.offsetWidth / 2 + 8; t.style.left = `${Math.min(innerWidth - half, Math.max(half, r.left + r.width / 2))}px`; t.style.top = `${up ? r.top - 8 : r.bottom + 8}px`; t.classList.add('ix-on');
      }, 350);
    });
    document.addEventListener('pointerdown', off, true); addEventListener('blur', off);
  }
  private tipText(p: Panel, id: string): [string, string] | null {
    if (p.Id === 'dock') {
      const keys = id === 'type' ? this.host.typeKey() : DockKeys[id] ?? '';
      const t = id === 'deep' && this.host.deepName() !== S.dock.deepLook ? IX.deepFocus : IX.tip[id];
      return t ? [t, keys === 'Type' ? '' : keys] : null;
    }
    if (id === 'close') return [IX.tip.close, 'Esc'];
    if (id === 'pin') return [IX.tip.pin, ''];
    if (id.startsWith('go.account:')) return [IX.account(id.slice(11)), ''];
    if (id.startsWith('go.drive:')) return [IX.drive(id.slice(9)), ''];
    if (id.startsWith('sound.')) return [IX.tipSound(id.slice(6)), ''];
    if (id.startsWith('card.')) return [IX.tipCard, ''];
    if (id.startsWith('tab.')) return [IX.tipTab, ''];
    const t = IX.tip[id]; return t ? [t, DockKeys[id] ?? ''] : null;
  }
  private showTip(p: Panel, t: Touch) {
    const txt = this.tipText(p, t.Id); if (!txt) { this.hideTip(); return; }
    const k = this.host.k(); const tip = this.tip; tip.replaceChildren(document.createTextNode(txt[0])); if (txt[1]) { const kb = document.createElement('kbd'); kb.textContent = txt[1]; tip.appendChild(kb); }
    const way = t.Id.startsWith('go.'), left = (p.X.V + p.W / 2) * k < innerWidth / 2;   // a row's tip stands beside its card, so it hides no other row
    const below = !way && p.Id !== 'dock' && p.Y.V + t.Y < 70; const x = way ? (left ? (p.X.V + p.W) * k + 12 + tip.offsetWidth / 2 : p.X.V * k - 12 - tip.offsetWidth / 2) : (p.X.V + t.X + t.W / 2) * k, y = way ? (p.Y.V + t.Y + t.H / 2) * k + tip.offsetHeight / 2 : (p.Y.V + t.Y + (below ? t.H + 8 : -8)) * k;
    tip.style.left = `${Math.round(x)}px`; tip.style.top = `${Math.round(y)}px`; tip.classList.toggle('ix-below', below);
    // keep it inside the window
    requestAnimationFrame(() => { const r = tip.getBoundingClientRect(); const over = r.right - innerWidth + 8, under = 8 - r.left; if (over > 0) tip.style.left = `${Math.round(x - over)}px`; else if (under > 0) tip.style.left = `${Math.round(x + under)}px`; });
    tip.classList.add('ix-on');
  }
  hideTip() { clearTimeout(this.tipTimer); this.tipKey = ''; this.tip.classList.remove('ix-on'); }
  /** The pointer is over `p` (or nothing) at `local`, in the panel's own pixels. */
  hover(p: Panel | null, local: { x: number; y: number } | null) {
    if (this.keyboard) this.endKeyboard();
    const t = p && local ? Interact.touchAt(p, local.x, local.y) : null; const key = p && t ? p.Id + '|' + t.Id : '';
    if (key === this.tipKey) return; this.hideTip(); if (!key || !p || !t) return; this.tipKey = key;
    this.tipTimer = window.setTimeout(() => { const pp = this.host.panels().find(x => x.Id === p.Id); const tt = pp?.Touches.find(x => x.Id === t.Id); if (pp && tt && pp.Leaving < 0) this.showTip(pp, tt); }, 480);
  }
  static touchAt(p: Panel, x: number, y: number) { for (let i = p.Touches.length - 1; i >= 0; i--) { const t = p.Touches[i]; if (x >= t.X && y >= t.Y && x <= t.X + t.W && y <= t.Y + t.H) return t; } return null; }

  // ------------------------------------------------------------------ keyboard focus
  private live() { return this.host.panels().filter(p => p.Leaving < 0 && p.Age >= 0 && p.Touches.length > 0); }
  /** Every pressable thing in reading order: the dock first, then the windows from the top one down, each in its own order. */
  private order(): Focus[] {
    const ps = this.live(); const dock = ps.filter(p => p.Id === 'dock'); const rest = ps.filter(p => p.Id !== 'dock').reverse();
    const out: Focus[] = []; for (const p of [...dock, ...rest]) for (const t of p.Touches) out.push({ pid: p.Id, tid: t.Id }); return out;
  }
  private center(f: Focus): { x: number; y: number } | null {
    const p = this.host.panels().find(x => x.Id === f.pid); const t = p?.Touches.find(x => x.Id === f.tid); return p && t ? { x: p.X.V + t.X + t.W / 2, y: p.Y.V + t.Y + t.H / 2 } : null;
  }
  private setFocus(f: Focus | null) {
    this.focus = f; this.keyboard = !!f;
    for (const p of this.host.panels()) p.Focus = f && p.Id === f.pid ? f.tid : null;
    this.hideTip();
    if (f) { const p = this.host.panels().find(x => x.Id === f.pid); const t = p?.Touches.find(x => x.Id === f.tid); if (p && t) { this.tipKey = f.pid + '|' + f.tid; this.tipTimer = window.setTimeout(() => this.showTip(p, t), 260); } }
    this.host.wake();
  }
  endKeyboard() { if (this.focus || this.keyboard) this.setFocus(null); }
  private valid(f: Focus | null): f is Focus { return !!f && this.order().some(x => x.pid === f.pid && x.tid === f.tid); }

  /** Handles a key the cockpit got. Returns true when it was used. */
  key(ev: KeyboardEvent): boolean {
    const k = ev.key;
    if ((k === 'k' || k === 'K') && ev.ctrlKey && !ev.shiftKey && !ev.metaKey) { ev.preventDefault(); this.palette.toggle(); return true; }
    if (ev.ctrlKey || ev.altKey || ev.metaKey) return false;
    if (k === 'Tab') {
      ev.preventDefault(); const all = this.order(); if (!all.length) return true;
      const at = this.valid(this.focus) ? all.findIndex(x => x.pid === this.focus!.pid && x.tid === this.focus!.tid) : -1;
      this.setFocus(all[at < 0 ? (ev.shiftKey ? all.length - 1 : 0) : (at + (ev.shiftKey ? -1 : 1) + all.length) % all.length]); return true;
    }
    if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown') {
      const all = this.order(); if (!all.length) return false; ev.preventDefault();
      if (!this.valid(this.focus)) { this.setFocus(all[0]); return true; }
      const from = this.center(this.focus)!; const dx = k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : 0, dy = k === 'ArrowUp' ? -1 : k === 'ArrowDown' ? 1 : 0;
      let best: Focus | null = null, bs = Infinity;
      for (const f of all) {
        if (f.pid === this.focus.pid && f.tid === this.focus.tid) continue; const c = this.center(f); if (!c) continue;
        const ax = c.x - from.x, ay = c.y - from.y, along = ax * dx + ay * dy, across = Math.abs(ax * dy - ay * dx); if (along <= 2) continue;
        const s = along + across * 2.2 + (f.pid === this.focus.pid ? 0 : 60); if (s < bs) { bs = s; best = f; }
      }
      if (best) this.setFocus(best); return true;
    }
    if ((k === 'Enter' || k === ' ') && this.valid(this.focus)) {
      ev.preventDefault(); const f = this.focus; const p = this.host.panels().find(x => x.Id === f.pid);
      if (p) { p.Pressed = f.tid; setTimeout(() => { if (p.Pressed === f.tid) p.Pressed = null; this.host.wake(); }, 140); }
      this.host.act(f.pid, f.tid);
      // the window may have changed or gone: keep the focus where it is if it still exists, otherwise go back to the dock
      requestAnimationFrame(() => requestAnimationFrame(() => { if (this.keyboard && !this.valid(this.focus)) { const all = this.order(); this.setFocus(all[0] ?? null); this.keyboard = true; } else if (this.focus) this.setFocus(this.focus); }));
      return true;
    }
    if (k === 'Escape') { ev.preventDefault(); this.host.act('keys', 'close.top'); if (this.focus && !this.valid(this.focus)) this.setFocus(null); return true; }
    return false;
  }

  // ------------------------------------------------------------------ the palette's contents
  private commands(): Command[] {
    const P = IX.palette, act = (id: string) => () => { this.host.act('palette', id); this.host.wake(); }; const out: Command[] = [];
    for (const [id, title] of Object.entries(IX.open)) if (!Inside || !Samples.has('open.' + id)) out.push({ id: 'open.' + id, title, group: P.panels, words: id, keys: id === 'review' ? 'Ctrl+Alt+P' : undefined, run: act('open.' + id) });
    for (const [id, title] of this.host.windows()) out.push({ id: 'open.' + id, title, group: P.panels, words: `${id} ${Also[id.replace(/^live:(n-)?/, '')] ?? ''}`, run: act('open.' + id) });
    for (const [id, title0] of Object.entries(IX.act)) {
      if (id === 'exit' && !window.cockpit || Inside && Samples.has(id)) continue; const title = id === 'deep' ? this.host.deepName() : title0;
      out.push({ id, title, group: P.actions, words: id, keys: id === 'type' ? (this.host.typeKey() === 'Type' ? undefined : this.host.typeKey()) : DockKeys[id] ?? (id === 'close.top' ? 'Esc' : undefined), run: act(id) });
    }
    if (Inside) out.push({ id: 'theme.core', title: IX.coreAccent(getName()), group: P.actions, words: 'accent colour theme core রং', run: act('theme.core') }, { id: 'type.3', title: IX.coreType(getName()), group: P.actions, words: 'typeface font core হরফ', run: act('type.3') });
    const has = this.host.offers(); for (const p of has.pages) out.push({ id: 'page:' + p.id, title: p.title, group: BX.pages, words: `${p.group} ${p.words}`, keys: p.keys || undefined, run: act('page:' + p.id) });
    for (const a of has.actions) out.push({ id: 'do:' + a.id, title: a.title, group: a.group || P.actions, words: a.words, keys: a.keys || undefined, run: act('do:' + a.id) });
    for (const m of has.modes) out.push({ id: 'voice:' + m.id, title: BX.mode(m.label), group: BX.voice, words: 'voice ' + m.id, run: act('voice:' + m.id) });
    if (this.host.lit('classic.can')) out.push({ id: 'classic', title: IX.classic, group: P.actions, words: 'classic', run: act('classic') });
    if (!Inside) for (const page of settingsStrings.pages) out.push({ id: 'settings:' + page, title: IX.settingsPage((settingsStrings.pageNames as Record<string, string>)[page] ?? page), group: P.settings, run: () => this.host.openSettings(page) });
    for (const p of this.host.protocols()) out.push({ id: 'protocol:' + p.title, title: p.title, group: P.actions, words: 'protocol run', run: p.run });
    for (const r of this.host.records()) out.push({ ...r, quiet: true });
    for (const s of SECTIONS) out.push({ id: 'settings:n:' + s.id, title: IX.settingsPage(tx(s.label)), group: P.settings, words: `nemesis ${s.id} ${tx(s.note)}`, run: () => this.host.openSettings('n:' + s.id) });
    for (const s of this.host.sounds()) out.push({ id: 'sound.' + s, title: IX.sound(s), group: P.sounds, run: act('sound.' + s) });
    return out;
  }

  // ------------------------------------------------------------------ soft snapping while dragging
  /**
   * Where a dragged window settles: within `pull` design pixels of a column, a screen edge, the middle, or another window's
   * edge (lined up or stacked beside it), it is drawn there. Returns the position and the guide lines to show.
   */
  static snap(p: Panel, x: number, y: number, others: Panel[], w: number, bottom: number, columnsX: number[], top: number, gap: number, pull = 16): { x: number; y: number; guide: Guide } {
    const xs: number[] = [12, w - 12 - p.W, (w - p.W) / 2, ...columnsX], ys: number[] = [12, top, bottom - p.H - 8];
    for (const o of others) {
      if (o === p || o.Leaving >= 0 || o.Id === 'dock') continue; const ox = o.X.To, oy = o.Y.To;
      xs.push(ox, ox + o.W - p.W); if (Math.abs(oy - y) < p.H + o.H) xs.push(ox + o.W + gap, ox - gap - p.W);
      ys.push(oy, oy + o.H - p.H); if (Math.abs(ox - x) < (p.W + o.W) / 2) ys.push(oy + o.H + gap, oy - gap - p.H);
    }
    const near = (v: number, list: number[]) => { let b: number | null = null, d = pull; for (const t of list) { const e = Math.abs(t - v); if (e < d) { d = e; b = t; } } return b; };
    const sx = near(x, xs), sy = near(y, ys); const guide: Guide = {};
    if (sx != null) { x = sx; guide.x = sx; } if (sy != null) { y = sy; guide.y = sy; }
    return { x, y, guide };
  }
}
