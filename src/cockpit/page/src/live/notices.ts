// The inbox: what happened while the owner was looking elsewhere. Kept on this computer. Quiet hours hold back the sound and the
// line at the top, never the notice itself.
const Key = 'cockpit.notices', KeyQuiet = 'cockpit.quiet', Most = 200;
export interface Notice { id: string; title: string; text: string; from: 'core' | 'local' | /** another program on this computer: never written down */ 'other'; tone: 'normal' | 'good' | 'warn'; at: number; read: boolean; /** What a press opens (local) or that the core wants to hear of it. */ act: string; /** The core's own buttons under it. */ acts?: { id: string; label: string }[] }
const word = (v: unknown, max: number) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, max);

export class Notices {
  list: Notice[] = []; Changed: (() => void) | null = null; private q = { until: 0, nights: false };
  constructor() {
    try { const l = JSON.parse(localStorage.getItem(Key) ?? '[]'); if (Array.isArray(l)) this.list = l.filter(n => n && typeof n.id === 'string' && typeof n.title === 'string' && typeof n.at === 'number').slice(0, Most); } catch { /* none */ }
    try { const q = JSON.parse(localStorage.getItem(KeyQuiet) ?? 'null'); if (q) this.q = { until: Number(q.until) || 0, nights: q.nights === true }; } catch { /* never quiet */ }
  }
  private save() { try { localStorage.setItem(Key, JSON.stringify(this.list.filter(n => n.from !== 'other'))); localStorage.setItem(KeyQuiet, JSON.stringify(this.q)); } catch (e) { console.warn('notices', e); } this.Changed?.(); }
  /** Newest first. The same id from the same side replaces the older one. Null when there is nothing to say. */
  add(n: { id?: unknown; title?: unknown; text?: unknown; tone?: unknown; act?: string; acts?: unknown }, from: Notice['from'], now = Date.now()): Notice | null {
    const title = word(n.title, 200), text = word(n.text, 400); if (!title && !text) return null;
    const x: Notice = { id: `${from}.` + (word(n.id, 60).replace(/[^\w.\-@]/g, '_') || now.toString(36) + Math.random().toString(36).slice(2, 6)), title: title || text, text: title ? text : '', from, tone: n.tone === 'warn' || n.tone === 'good' ? n.tone : 'normal', at: now, read: false, act: n.act ?? '' };
    const acts = from === 'core' && Array.isArray(n.acts) ? n.acts.slice(0, 3).map((a: any) => ({ id: word(a?.id, 60).replace(/[^\w.\-@]/g, '_'), label: word(a?.label, 24) })).filter(a => a.id && a.label) : []; if (acts.length) x.acts = acts;
    this.list = [x, ...this.list.filter(o => o.id !== x.id)].slice(0, Most); this.save(); return x;
  }
  get unread() { return this.list.reduce((s, n) => s + (n.read ? 0 : 1), 0); }
  read(id?: string) { let any = false; for (const n of this.list) if (!n.read && (id == null || n.id === id)) { n.read = true; any = true; } if (any) this.save(); }
  /** Answered: its buttons are used up. */
  settle(id: string) { const n = this.list.find(x => x.id === id); if (n) { delete n.acts; n.read = true; this.save(); } }
  clear() { this.list = []; this.save(); }
  // ---- quiet ----
  get nights() { return this.q.nights; }
  get hourOn() { return this.q.until > Date.now(); }
  hour() { this.q.until = this.hourOn ? 0 : Date.now() + 3600_000; this.save(); }
  night() { this.q.nights = !this.q.nights; this.save(); }
  /** Until when it is quiet now, or 0. */
  quiet(now = Date.now()): number {
    const d = new Date(now), h = d.getHours(); let end = this.q.until > now ? this.q.until : 0;
    if (this.q.nights && (h >= 22 || h < 7)) { const e = new Date(now); if (h >= 22) e.setDate(e.getDate() + 1); e.setHours(7, 0, 0, 0); end = Math.max(end, e.getTime()); } return end;
  }
}
