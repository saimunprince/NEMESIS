// The chat window: replies that stream in word by word, past chats, and files dropped in. The backend answers (PROTOCOL.md, "Chat");
// without one, only what this PC can do by itself is answered, and everything else says it was not sent.
import type { Backend } from '../backend';
import { settingsStore } from '../settings';
import { choose } from '../live/editor';
import { CX } from './strings';
import { IX } from '../interact/strings';
import { BX } from '../bridge/strings';
import { getName } from '../i18n';
import { Inside } from '../inside';
import { block, split } from './markdown';
import { type Card, type Chat, type Message, Store } from './store';
import { chatStyle } from './style';

export interface ChatHost {
  /** The core keeps past conversations of its own and will list them. */
  kept(): boolean;
  backend: Backend; online(): boolean;
  /** Where a fresh window stands, in CSS pixels. */
  place(): { x: number; y: number; w: number; h: number };
  /** What this PC answers by itself, or null. */
  local(text: string): Promise<string | null>;
  /** What the cockpit answers itself beside a core: its own books, clock and windows. */
  own(text: string): string | null;
  /** The eye thinks while a reply is on its way. */
  busy(on: boolean): void;
  changed(): void; toast(text: string, tone?: 'info' | 'good' | 'warn'): void; sound(name: string): void; still(): boolean;
}
interface Attached { name: string; type: string; size: number; path?: string; text?: string; data?: string }
const Icons = { chats: 'M4 6h16M4 12h16M4 18h10', fresh: 'M12 5v14M5 12h14', close: 'M6 6l12 12M18 6L6 18', attach: 'M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L10 17a1.6 1.6 0 0 1-2.3-2.3l7.3-7.3', send: 'M12 19V5M6 11l6-6 6 6', stop: 'M7 7h10v10H7z' };
const el = <K extends keyof HTMLElementTagNameMap>(t: K, cls = '', text = '') => { const e = document.createElement(t); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
function icon(name: keyof typeof Icons, label: string, press: () => void, cls = '') { return iconButton(Icons[name], label, press, cls); }
export function iconButton(d: string, label: string, press: () => void, cls = '') {
  const b = el('button', 'cx-ic ' + cls), s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); s.setAttribute('viewBox', '0 0 24 24'); p.setAttribute('d', d); s.append(p); b.append(s); b.type = 'button'; b.dataset.tip = label; b.setAttribute('aria-label', label); b.addEventListener('click', press); return b;
}
const id = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const bytes = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
const MaxReply = 400_000, MaxText = 512_000, MaxPicture = 5_000_000, MaxAll = 9_000_000, RectKey = 'cockpit.chat.rect';

const cardsOf = (v: unknown): Card[] => (Array.isArray(v) ? v.slice(0, 12) : []).map((c: any) => ({ id: String(c?.id ?? '').slice(0, 80), title: String(c?.title ?? '').slice(0, 160), note: String(c?.note ?? '').slice(0, 200), img: typeof c?.img === 'string' && c.img.length < 400000 && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(c.img) ? c.img : '', acts: (Array.isArray(c?.acts) ? c.acts.slice(0, 3) : []).map((a: any) => ({ id: String(a?.id ?? '').slice(0, 80), label: String(a?.label ?? '').slice(0, 40) })) }));
export class ChatWindow {
  private root: HTMLDivElement | null = null; private list!: HTMLDivElement; private box!: HTMLTextAreaElement; private files!: HTMLDivElement; private side!: HTMLDivElement; private empty!: HTMLDivElement; private over!: HTMLDivElement; private name!: HTMLElement; private latest!: HTMLButtonElement; private go!: HTMLDivElement;
  private chat: Chat = this.blank(); private past: Chat[] = []; private loaded: Promise<void> | null = null; private held: Attached[] = []; private draft = ''; private stick = true; private raf = 0; private dirty = new Set<string>(); private rows = new Map<string, { m: Message; el: HTMLDivElement; text: HTMLDivElement; foot: HTMLDivElement; src: string[] }>();
  /** Replies on their way: the reply's id, and the chat it belongs to (which may not be the one on screen). */
  private running = new Map<string, { chat: Chat; m: Message }>(); private saveTimer = 0;
  constructor(private host: ChatHost) {
    const b = host.backend; b.on('chat.delta', d => this.got(d, m => { if (typeof d.text === 'string' && m.text.length < MaxReply) { m.text += d.text; m.state = 'streaming'; m.step = ''; } })); b.on('chat.step', d => this.got(d, m => { m.step = String(d.text ?? '').slice(0, 200); }));
    b.on('chat.cards', d => { const c = cardsOf(d?.cards); if (!c.length) return; const key = String(d?.id ?? ''), m = this.running.get(key)?.m ?? this.chat.messages.find(x => x.id === key); if (m) { m.cards = c; this.soon(m.id); if (!this.running.has(key) && !this.chat.far) void Store.put(this.chat); } });
    b.on('chat.done', d => this.finish(d, d?.error ? 'failed' : d?.stopped ? 'stopped' : 'done', typeof d?.text === 'string' ? d.text : null, typeof d?.error === 'string' ? d.error.slice(0, 300) : ''));
    b.onStatus(on => { if (!on) for (const k of [...this.running.keys()]) this.finish({ id: k }, 'failed', null, ''); this.note(); });
  }
  get Open() { return !!this.root; }
  /** The window's place in CSS pixels, or null while it is closed. */
  /** Asked every frame: no measuring of the page for it. */
  get Shown() { return this.root != null; }
  get Rect() { return this.root?.getBoundingClientRect() ?? null; }
  private blank(): Chat { return { id: id(), title: '', used: Date.now(), messages: [] }; }

  toggle() { if (this.root) this.close(); else this.open(); }
  open() {
    if (this.root) { this.focus(); return; } chatStyle(); void this.load(); const r = this.root = el('div', 'ix-glass ix-edge ix-chat'); r.setAttribute('role', 'dialog'); r.setAttribute('aria-label', CX.title); this.build(); this.stand(); document.body.append(r); this.grow(); this.draw(true); this.focus(); this.host.changed();
  }
  close() { const r = this.root; if (!r) return; this.draft = this.box.value; this.root = null; this.rows.clear(); r.classList.add('cx-out'); setTimeout(() => r.remove(), this.host.still() ? 0 : 160); window.cockpit?.focus(false); this.host.changed(); }
  focus() { window.cockpit?.setClickThrough(false); window.cockpit?.focus(true); this.box.focus(); setTimeout(() => this.root && this.box.focus(), 40); }
  /** The words changed language, or the screen its size. */
  restyle() { if (!this.root) return; this.draft = this.box.value; this.root.replaceChildren(); this.rows.clear(); this.build(); this.stand(); this.draw(true); }

  private build() {
    const r = this.root!, head = el('div', 'cx-head'); this.name = el('i'); head.append(icon('chats', CX.chats, () => void this.aside()), el('b', '', CX.title), this.name, icon('fresh', CX.fresh, () => this.fresh()), icon('close', CX.close, () => this.close()));
    const body = el('div', 'cx-body'); this.list = el('div', 'cx-list'); this.list.setAttribute('role', 'log'); this.list.setAttribute('aria-live', 'off'); this.list.tabIndex = 0; this.empty = el('div', 'cx-empty'); this.side = el('div', 'cx-side'); this.side.hidden = true; this.latest = el('button', 'cx-latest', CX.latest + ' ↓'); this.latest.hidden = true;
    this.latest.addEventListener('click', () => { this.stick = true; this.down(); }); this.list.addEventListener('scroll', () => { if (this.glide) return; this.stick = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 40; this.latest.hidden = this.stick; }, { passive: true }); this.list.addEventListener('pointerdown', () => { this.side.hidden = true; }); body.append(this.list, this.empty, this.latest, this.side);
    const write = el('div', 'cx-write'), line = el('div', 'cx-line'), pick = el('input'); pick.type = 'file'; pick.multiple = true; pick.hidden = true; pick.addEventListener('change', () => { void this.add([...pick.files ?? []]); pick.value = ''; }); this.files = el('div', 'cx-files'); this.box = el('textarea'); this.box.rows = 1; this.box.placeholder = CX.placeholder; this.box.setAttribute('aria-label', CX.placeholder); this.box.value = this.draft; this.box.maxLength = 100_000; this.go = el('div');
    this.box.addEventListener('input', () => this.grow()); this.box.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); void this.send(); } }); this.box.addEventListener('paste', ev => { const f = [...ev.clipboardData?.files ?? []]; if (f.length) { ev.preventDefault(); void this.add(f); } });
    line.append(icon('attach', CX.attach, () => choose(pick)), this.box, this.go, pick); write.append(this.files, line); this.over = el('div', 'cx-over', CX.drop); this.over.hidden = true; const grip = el('div', 'cx-grip'); r.append(el('div', 'cx-frame'), head, body, write, this.over, grip);
    r.addEventListener('pointerdown', () => { window.cockpit?.focus(true); }); r.onkeydown = ev => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); if (!this.side.hidden) this.side.hidden = true; else this.close(); } };
    const drag = (on: HTMLElement, move: (dx: number, dy: number, from: DOMRect) => void) => on.addEventListener('pointerdown', ev => { if (ev.button !== 0 || (ev.target as HTMLElement).closest('button')) return; const from = r.getBoundingClientRect(), x = ev.clientX, y = ev.clientY; r.style.animation = 'none'; on.setPointerCapture(ev.pointerId); const mv = (e: PointerEvent) => move(e.clientX - x, e.clientY - y, from), up = () => { on.removeEventListener('pointermove', mv); on.removeEventListener('pointerup', up); on.removeEventListener('pointercancel', up); this.keep(); }; on.addEventListener('pointermove', mv); on.addEventListener('pointerup', up); on.addEventListener('pointercancel', up); });
    drag(head, (dx, dy, f) => this.at(f.left + dx, f.top + dy, f.width, f.height)); drag(grip, (dx, dy, f) => { this.at(f.left, f.top, f.width + dx, f.height + dy); this.down(); }); this.chips(); this.button(); this.grow(); this.note();
  }
  // ---- where it stands ----
  private at(x: number, y: number, w: number, h: number) { const s = this.root!.style; w = Math.min(innerWidth - 16, Math.max(300, w)); h = Math.min(innerHeight - 16, Math.max(260, h)); s.width = `${Math.round(w)}px`; s.height = `${Math.round(h)}px`; s.left = `${Math.round(Math.min(innerWidth - 90, Math.max(90 - w, x)))}px`; s.top = `${Math.round(Math.min(innerHeight - 60, Math.max(4, y)))}px`; }
  /** Moved or sized by hand: it opens there next time. */
  Kept = false;
  private keep() { const r = this.Rect; if (!r) return; this.Kept = true; try { localStorage.setItem(RectKey, JSON.stringify([r.left, r.top, r.width, r.height, innerWidth, innerHeight])); } catch { /* not kept */ } this.host.changed(); }
  stand() { if (!this.root) return; let k: number[] | null = null; try { k = JSON.parse(localStorage.getItem(RectKey) ?? 'null'); } catch { /* the usual place */ } this.Kept = Array.isArray(k) && k.length === 6 && k.every(Number.isFinite) && k[4] === innerWidth && k[5] === innerHeight; if (this.Kept) this.at(k![0], k![1], k![2], k![3]); else { const p = this.host.place(); this.at(p.x, p.y, p.w, p.h); } }
  reset() { try { localStorage.removeItem(RectKey); } catch { /* none */ } this.stand(); }

  // ---- drawing ----
  private draw(all = false) {
    if (!this.root) return; if (all) { this.list.replaceChildren(); this.rows.clear(); for (const m of this.chat.messages) this.row(m, false); this.stick = true; }
    this.name.textContent = this.chat.title; this.note(); this.button(); this.down(all);
  }
  private note() { if (!this.root) return; const none = !this.chat.messages.length; this.empty.hidden = !none; if (none) { const p = el('div', '', this.host.online() ? CX.emptyNote : CX.offlineNote); this.empty.replaceChildren(el('b', '', CX.empty), p, this.tries()); } }
  /** Something to press in an empty chat. Without a backend: what this PC does by itself. With one: a question put in the box, sent only by the user. */
  private tries() {
    const box = el('div', 'cx-try'), add = (label: string, press: () => void) => { const b = el('button', '', label); b.type = 'button'; b.addEventListener('click', press); box.append(b); }, write = (t: string) => { this.box.value = t; this.grow(); this.focus(); this.box.setSelectionRange(t.length, t.length); };
    if (this.host.online()) for (const q of CX.asks) add(q, () => write(q)); else { for (const id of ['network', 'apps', 'device']) add(CX.show(IX.live.names[id]), () => void this.send('open ' + IX.live.names[id])); add(CX.addTask, () => write('add ')); for (const q of CX.says) add(q.replace(/: $/, ''), () => write(q)); } return box;
  }
  private row(m: Message, fresh = true) {
    const e = el('div', `cx-m cx-${m.role}${fresh ? ' cx-new' : ''}`); if (m.files?.length) for (const f of m.files) { const c = el('span', 'cx-file'); c.append(el('span', '', f.name), el('small', '', bytes(f.size))); e.append(c); } const text = el('div', 'cx-t'), foot = el('div', 'cx-foot'); if (m.text || m.role === 'cockpit') e.append(text); e.append(foot); this.list.append(e); this.rows.set(m.id, { m, el: e, text, foot, src: [] }); this.paint(m.id);
  }
  private paint(key: string) {
    const r = this.rows.get(key); if (!r) return; const m = r.m, on = m.state === 'waiting' || m.state === 'streaming'; if (m.role === 'owner') r.text.textContent = m.text;
    else { const next = split(m.text); let i = 0; while (i < next.length && r.src[i] === next[i]) i++; while (r.text.children.length > i) r.text.lastElementChild!.remove(); for (; i < next.length; i++) r.text.append(block(next[i], (u, t) => this.link(u, t), () => CX.copy, () => CX.copied)); r.src = next; }
    this.cards(r.el, r.foot, m); r.el.classList.toggle('cx-live', m.state === 'streaming'); r.foot.replaceChildren(); const bad = m.state === 'failed' ? (m.step || CX.failed) : m.state === 'stopped' ? CX.stopped : m.state === 'unsent' ? CX.unsent : ''; if (on && (m.step || m.state === 'waiting')) r.foot.append(el('span', 'cx-step', m.step || CX.thinking)); if (bad) r.foot.append(el('span', m.state === 'stopped' ? '' : 'cx-warn', bad));
    if ((m.state === 'unsent' || m.state === 'failed') && this.chat.messages.at(-1) === m) { const b = el('button', '', CX.retry); b.addEventListener('click', () => this.again()); r.foot.append(b); }
    if (!on && m.text) { const b = el('button', 'cx-copy', CX.copy); b.addEventListener('click', () => void navigator.clipboard.writeText(m.text).then(() => { b.textContent = CX.copied; setTimeout(() => b.textContent = CX.copy, 1400); }, () => {})); r.foot.append(b); }
  }
  private cards(e: HTMLElement, foot: HTMLElement, m: Message) {
    const src = JSON.stringify(m.cards ?? []); let box = e.querySelector<HTMLElement>('.cx-cards'); if (src === '[]') { box?.remove(); return; } if (box?.dataset.n === String(src.length)) return; box?.remove(); box = el('div', 'cx-cards'); box.dataset.n = String(src.length);
    for (const c of m.cards!) { const k = el('div', 'cx-card'); if (c.img) { const i = el('img'); i.src = c.img; i.alt = c.title; k.append(i); } const t = el('div'); t.append(el('b', '', c.title)); if (c.note) t.append(el('small', '', c.note)); k.append(t); for (const a of c.acts) { const b = el('button', '', a.label); b.addEventListener('click', () => { if (!this.host.online()) { this.host.toast(CX.unsent, 'warn'); return; } void this.host.backend.send('chat.card', { id: m.id, card: c.id, act: a.id }).catch(x => this.host.toast(String(x?.message ?? x).slice(0, 160), 'warn')); }); k.append(b); } box.append(k); }
    e.insertBefore(box, foot);
  }
  /** However fast words arrive, the page changes once a frame. */
  private soon(key: string) { this.dirty.add(key); if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; if (this.root) { for (const k of this.dirty) this.paint(k); this.down(); } this.dirty.clear(); }); }
  private glide = 0;
  /** To the newest words, gliding there. Whoever scrolls up meanwhile is left where they went. */
  private down(jump = false) {
    if (!this.root || !this.stick) return; const l = this.list; this.latest.hidden = true; if (jump || this.host.still()) { cancelAnimationFrame(this.glide); this.glide = 0; l.scrollTop = l.scrollHeight; return; } if (this.glide) return;
    let at = l.scrollTop, was = performance.now(); const step = (now: number) => {
      if (l !== this.list || !this.root) { this.glide = 0; return; } const to = l.scrollHeight - l.clientHeight; if (l.scrollTop < Math.min(at, to) - 3) { this.glide = 0; this.stick = false; this.latest.hidden = false; return; }
      at += (to - at) * (1 - Math.exp(-(now - was) / 70)); was = now; if (to - at < 1) { l.scrollTop = to; this.glide = 0; return; } l.scrollTop = at; this.glide = requestAnimationFrame(step);
    }; this.glide = requestAnimationFrame(step);
  }
  private grow() { const b = this.box; b.style.height = 'auto'; b.style.height = `${b.scrollHeight}px`; this.down(); }
  private get mine() { return [...this.running.values()].find(r => r.chat === this.chat) ?? null; }
  private button() { if (!this.root) return; const r = this.mine; this.go.replaceChildren(r ? icon('stop', CX.stop, () => this.stop()) : icon('send', CX.send, () => void this.send(), 'cx-send')); }
  /** With its visible text: main asks first when the text names another site or the address carries data. */
  private link(url: string, text: string) { if (window.cockpit?.openLink) window.cockpit.openLink(url, text); else window.open(url, '_blank', 'noopener,noreferrer'); }

  // ---- files ----
  /** Whether a drag is over the window; the App shows the same over the eye. */
  dragging(on: boolean) { if (this.root) this.over.hidden = !on; }
  async add(list: File[]) {
    for (const f of list) {
      if (this.held.length >= 10) { this.host.toast(CX.tooMany, 'warn'); break; } let path = ''; try { path = window.cockpit?.filePath?.(f) ?? ''; } catch { /* a pasted picture has none */ }
      const a: Attached = { name: f.name || 'picture.png', type: f.type, size: f.size, ...(path ? { path } : {}) }; const room = MaxAll - this.held.reduce((s, h) => s + (h.text?.length ?? 0) + (h.data?.length ?? 0), 0);
      const wordy = /^text\/|json|xml|javascript|typescript|yaml|csv/.test(f.type) || /\.(txt|md|csv|tsv|json|ya?ml|toml|ini|log|xml|html?|css|[cm]?[jt]sx?|py|php|java|kt|c|h|cpp|cs|go|rs|rb|sh|ps1|sql|srt)$/i.test(f.name);
      try {
        if (wordy && f.size <= Math.min(MaxText, room)) a.text = await f.text();
        else if (/^image\/(png|jpeg|webp|gif)$/.test(f.type) && f.size <= Math.min(MaxPicture, room * .74)) a.data = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.onerror = () => no(r.error); r.readAsDataURL(f); });
        else if (!path) { this.host.toast(CX.tooBig(a.name), 'warn'); continue; }   // with a path, a core on this PC can open the file itself
      } catch { this.host.toast(CX.tooBig(a.name), 'warn'); continue; }
      this.held.push(a);
    }
    this.chips();
  }
  private chips() { if (!this.root) return; this.files.replaceChildren(...this.held.map(h => { const c = el('span', 'cx-file'), x = el('button', '', '×'); x.setAttribute('aria-label', CX.remove(h.name)); x.addEventListener('click', () => { this.held = this.held.filter(o => o !== h); this.chips(); this.box.focus(); }); c.append(el('span', '', h.name), el('small', '', bytes(h.size)), x); return c; })); }

  // ---- talking ----
  private sent = new Map<string, Attached[]>();
  /** Sends what is written, or `text` from elsewhere (the type line, a notice). */
  async send(text = this.box?.value ?? '') {
    text = text.trim(); if (!text && !this.held.length || this.mine) return; await this.load(); const c = this.chat, m: Message = { id: id(), role: 'owner', text, at: Date.now(), state: 'done', ...(this.held.length ? { files: this.held.map(h => ({ name: h.name, size: h.size })) } : {}) };
    if (this.held.length) this.sent.set(m.id, this.held); this.held = []; this.draft = ''; if (this.root) { this.box.value = ''; this.grow(); this.chips(); } if (!c.title) c.title = (text || m.files![0].name).replace(/\s+/g, ' ').slice(0, 60); c.messages.push(m); if (this.root) { this.row(m); this.name.textContent = c.title; } this.stick = true; this.host.sound('tick'); this.ask(m);
  }
  private async ask(m: Message) {
    const c = this.chat, files = this.sent.get(m.id) ?? [];
    if (!this.host.online()) {
      const said = files.length ? null : await this.host.local(m.text); if (said == null) m.state = 'unsent'; else { m.state = 'done'; const a: Message = { id: 'r-' + m.id, role: 'cockpit', text: said, at: Date.now(), state: 'done' }; c.messages.push(a); if (this.root) this.row(a); } this.soon(m.id); this.note(); this.save(c); return;
    }
    const own = Inside && !files.length ? this.host.own(m.text) : null;   // the cockpit's own books and windows; everything else is the core's
    if (own) { m.state = 'done'; const a: Message = { id: 'r-' + m.id, role: 'cockpit', text: own, at: Date.now(), state: 'done' }; c.messages.push(a); if (this.root) this.row(a); this.soon(m.id); this.note(); this.save(c); return; }
    m.state = 'done'; this.paint(m.id); const a: Message = { id: 'r-' + m.id, role: 'cockpit', text: '', at: Date.now(), state: 'waiting' }; const before = c.messages.slice(0, c.messages.indexOf(m)).filter(x => x.text && x.state !== 'unsent').slice(-40); let n = 0; const history = before.reverse().filter(x => (n += x.text.length) < 60_000).reverse().map(x => ({ role: x.role, text: x.text }));
    c.messages.push(a); this.running.set(a.id, { chat: c, m: a }); if (this.root) this.row(a); this.note(); this.button(); this.down(); this.host.busy(true); this.save(c);
    this.host.backend.send('chat.send', { chat: c.id, id: a.id, text: m.text, files, history }).catch(e => { if (this.running.has(a.id)) { console.warn('chat', e); const said = String(e?.message ?? ''); this.finish({ id: a.id }, 'failed', null, /timed out|isn't running|core stopped/.test(said) ? '' : said.slice(0, 300)); } });
  }
  private again() { const l = this.chat.messages; if (this.mine) return; if (l.at(-1)?.role === 'cockpit') { const gone = l.pop()!; this.rows.get(gone.id)?.el.remove(); this.rows.delete(gone.id); } const m = l.at(-1); if (m?.role === 'owner') this.ask(m); }
  private stop() { const r = this.mine; if (!r) return; void this.host.backend.send('chat.stop', { chat: r.chat.id, id: r.m.id }).catch(() => {}); this.finish({ id: r.m.id }, 'stopped', null, ''); }
  private got(d: any, f: (m: Message) => void) { const r = this.running.get(String(d?.id)); if (!r) return; f(r.m); this.soon(r.m.id); }
  private finish(d: any, state: Message['state'], text: string | null, why: string) {
    const r = this.running.get(String(d?.id)); if (!r) return; this.running.delete(r.m.id); if (text != null) r.m.text = text.slice(0, MaxReply); r.m.state = state; r.m.step = why; this.soon(r.m.id); this.button(); if (!this.running.size) this.host.busy(false); this.save(r.chat);
    if (state === 'done') { if (!this.root || r.chat !== this.chat) this.host.toast(CX.ready(r.m.text.replace(/[#*`\s]+/g, ' ').trim().slice(0, 90)), 'good'); this.host.sound('done'); } else if (state === 'failed') this.host.sound('warning');
  }

  // ---- past chats ----
  private get keeps() { return settingsStore.get('chat.keep', 'true') !== 'false'; }
  private load() { return this.loaded ??= Store.all().then(l => { this.past = l; for (const c of l) for (const m of c.messages) if (m.state === 'waiting' || m.state === 'streaming') m.state = 'failed'; }); }
  private save(c: Chat) { c.used = Date.now(); this.past = [c, ...this.past.filter(x => x.id !== c.id)]; if (!this.keeps || c.far) return; clearTimeout(this.saveTimer); this.saveTimer = window.setTimeout(() => void Store.put(c), 0); }
  private fresh() { this.side.hidden = true; if (this.chat.messages.length) { this.chat = this.blank(); this.draw(true); } this.box.focus(); }
  /** Conversations the core keeps, by name; the words are fetched when one is opened. */
  private far: { id: string; title: string; used: number }[] = [];
  private async fetch(c: { id: string; title: string; used: number }) {
    try {
      const r = await this.host.backend.send('chat.open', { chat: c.id }), roles = { owner: 'owner', user: 'owner', cockpit: 'cockpit', assistant: 'cockpit' } as Record<string, Message['role']>;
      const messages: Message[] = (Array.isArray(r?.messages) ? r.messages.slice(-400) : []).filter((m: any) => roles[m?.role] && typeof m.text === 'string').map((m: any, i: number) => ({ id: `${c.id}.${String(m.id ?? i).slice(0, 80)}`, role: roles[m.role], text: m.text.slice(0, MaxReply), at: Number(m.at) || c.used, state: 'done' as const }));
      this.chat = { id: c.id, title: c.title, used: c.used, messages, far: true }; this.side.hidden = true; this.draw(true); this.box?.focus();
    } catch (e: any) { this.host.toast(String(e?.message ?? '').slice(0, 160) || BX.notLoaded, 'warn'); }
  }
  private async aside() {
    if (!this.side.hidden) { this.side.hidden = true; return; } await this.load(); if (!this.root) return; const find = el('input'), list = el('div', 'cx-past'), keep = el('label'), tick = el('input'); find.type = 'search'; find.placeholder = CX.search; find.setAttribute('aria-label', CX.search); tick.type = 'checkbox'; tick.checked = this.keeps; tick.addEventListener('change', () => settingsStore.set('chat.keep', String(tick.checked))); keep.append(tick, CX.keep);
    const fill = () => {
      const q = find.value.trim().toLowerCase(), l = this.past.filter(c => !q || c.title.toLowerCase().includes(q) || c.messages.some(m => m.text.toLowerCase().includes(q))).slice(0, 200), out: HTMLElement[] = []; let group = '';
      for (const c of l) { const g = new Date(c.used).toDateString() === new Date().toDateString() ? CX.today : CX.earlier; if (g !== group) out.push(el('h6', '', group = g)); const row = el('div', 'cx-row' + (c === this.chat ? ' cx-on' : '')), b = el('button', '', c.title || CX.untitled), x = el('button', 'cx-del', '×'); b.addEventListener('click', () => { this.chat = c; this.side.hidden = true; this.draw(true); this.box.focus(); }); x.setAttribute('aria-label', CX.del); x.title = CX.del;
        x.addEventListener('click', () => { if (!x.classList.contains('cx-sure')) { x.classList.add('cx-sure'); x.textContent = CX.sure; setTimeout(() => { x.classList.remove('cx-sure'); x.textContent = '×'; }, 2600); return; } for (const [k, r] of this.running) if (r.chat === c) { void this.host.backend.send('chat.stop', { chat: c.id, id: k }).catch(() => {}); this.running.delete(k); } if (!this.running.size) this.host.busy(false); this.past = this.past.filter(o => o !== c); clearTimeout(this.saveTimer); void Store.remove(c.id); if (c === this.chat) { this.chat = this.blank(); this.draw(true); } fill(); }); row.append(b, x); out.push(row); }
      const theirs = this.far.filter(c => (!q || c.title.toLowerCase().includes(q)) && !this.past.some(p => p.id === c.id && p.messages.length)).slice(0, 200); if (theirs.length) out.push(el('h6', '', BX.far(getName())));
      for (const c of theirs) { const row = el('div', 'cx-row' + (c.id === this.chat.id ? ' cx-on' : '')), b = el('button', '', c.title || CX.untitled); b.addEventListener('click', () => void this.fetch(c)); row.append(b); out.push(row); }
      list.replaceChildren(...(out.length ? out : [el('h6', '', CX.none)]));
    }; find.addEventListener('input', fill); fill(); if (this.host.kept()) void this.host.backend.send('chat.list').then(r => { this.far = (Array.isArray(r?.items) ? r.items.slice(0, 500) : []).map((x: any) => ({ id: String(x?.id ?? '').slice(0, 80), title: String(x?.title ?? '').slice(0, 80), used: Number(x?.at) || 0 })).filter((x: { id: string }) => x.id); if (list.isConnected) fill(); }, () => { /* only the ones kept here */ }); else this.far = []; this.side.replaceChildren(find, list, keep); this.side.hidden = false; find.focus();
  }
}
