// What a core brings along besides its data windows (PROTOCOL.md, "Pages", "Actions", "Status flags", "One look", "Voice"):
//   pages     full pages of the app's own, shown in its own window exactly where the cockpit keeps a place free
//   actions   things it can do that need no window; they join the command palette
//   flags     what is on now (microphone, camera, screen, local only), always on screen
//   look      one accent, language and motion for both interfaces, whichever changed it
//   voice     how the owner talks to it: its modes, and hold to talk
// Everything that arrives is cleaned here; nothing is ever drawn as anything but plain words.
import { setCoreColour } from '../theme/theme';
import { FirstAccent } from '../prefs';
import { ICONS } from '../engine/icons';
import { Inside } from '../inside';
import type { CoreState } from '../orb/orbScene';
import { ACCENTS, accentNow, ACCENT_CHOICES, type AccentName } from '../theme/theme';
import { settingsStore } from '../settings/store';
import { Keys, lessMotion } from '../prefs';
import { getLang } from '../i18n';
import { Flags, type Flag } from './flags';
import { effect, isEffect } from '../interact/effect';
import { BX } from './strings';

/** Pages a core often has, each with a sign of its own. */
const PageIcons: Record<string, string> = { visual: 'layout', notes: 'text', todos: 'tick', routines: 'clock', memory: 'memory', skills: 'package', character: 'chat', world: 'cloud', status: 'processor', settings: 'settings' };
export interface Offer { id: string; title: string; group: string; words: string; keys: string; /** A name from ICONS. */ icon?: string }
export interface BridgeHost { online(): boolean; send(method: string, args?: unknown): Promise<any>; toast(text: string, tone: 'info' | 'good' | 'warn'): void; changed(): void }

const text = (v: unknown, max: number) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, max);
const ident = (v: unknown) => (typeof v === 'string' ? v : '').replace(/[^\w.\-@/]/g, '_').slice(0, 80);
function offers(v: unknown, most: number): Offer[] {
  const seen = new Set<string>(); return (Array.isArray(v) ? v.slice(0, most) : []).map((x: any) => ({ id: ident(x?.id), title: text(x?.title, 60), group: text(x?.group, 30), words: text(x?.words, 160), keys: text(x?.keys, 24), ...(typeof x?.icon === 'string' && Object.hasOwn(ICONS, x.icon) ? { icon: x.icon as string } : {}) })).filter(x => x.id && x.title && !seen.has(x.id) && !!seen.add(x.id));
}
const CORE: CoreState[] = ['offline', 'starting', 'idle', 'listening', 'transcribing', 'thinking', 'speaking', 'completed', 'memory', 'tool', 'vision', 'approval', 'error'];
export const coreState = (v: unknown): CoreState | null => CORE.includes(v as CoreState) ? v as CoreState : null;

/** The cockpit's own accent, or the nearest one to a colour of the core's ("#22d3ee"). */
export function accentOf(v: unknown): string | null {
  if (typeof v !== 'string') return null; if ((ACCENT_CHOICES as string[]).includes(v)) return v; const m = /^#([0-9a-f]{6})$/i.exec(v); if (!m) return null;
  const hue = ([r, g, b]: number[]) => { const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b); if (d < .04) return -1; const h = mx === r ? (g - b) / d % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return (h * 60 + 360) % 360; };
  const h = hue([0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255)); if (h < 0) return 'blue'; let best: AccentName = 'blue', far = 1e9;
  for (const [n, c] of Object.entries(ACCENTS) as [AccentName, number[]][]) { const d = Math.abs(hue(c) - h), e = Math.min(d, 360 - d); if (e < far) { far = e; best = n; } } return best;
}

export class Bridge {
  pages: Offer[] = []; actions: Offer[] = []; voice: { modes: { id: string; label: string }[]; on: string; hold: boolean } = { modes: [], on: '', hold: false };
  /** Bodies circling the orb and memory lights in it, as the core counts them. */
  jobs = 0; memories = 0; pulse = false; chats = false; readonly flags: Flags;
  private taking = false; private held = false;
  constructor(private host: BridgeHost) {
    this.flags = new Flags(id => { if (host.online()) void host.send('flag.act', { id }).catch(e => this.sorry(e)); });
    // The owner changed the look here: the core's own interface follows.
    settingsStore.subscribe(key => { if (this.taking || !host.online() || ![Keys.accent, Keys.lang, Keys.still].includes(key as any)) return; void host.send('look.changed', this.Look).catch(() => { /* a core may not care */ }); });
    addEventListener('blur', () => this.talk(false));
  }
  get Look() { const a = settingsStore.get(Keys.accent, FirstAccent), c = ACCENTS[a as AccentName] ?? (Inside ? accentNow() : undefined); return { accent: a, ...(c ? { colour: '#' + c.map(x => Math.round(Math.min(1, x) * 255).toString(16).padStart(2, '0')).join('') } : {}), lang: getLang(), still: lessMotion() }; }
  private sorry(e: any) { this.host.toast(text(String(e?.message ?? e), 160), 'warn'); }

  hello(r: any) { this.chats = r?.chats === true; for (const k of ['pages', 'actions', 'flags', 'look', 'voice', 'orb']) if (r?.[k] != null) this.event(k, k === 'pages' || k === 'actions' || k === 'flags' ? { items: Array.isArray(r[k]) ? r[k] : r[k].items } : r[k]); }
  /** The core went away: nothing of its is on offer, and no flag claims to know what is on. */
  gone() { this.pages = []; this.actions = []; this.voice = { modes: [], on: '', hold: false }; this.jobs = this.memories = 0; this.chats = this.held = false; this.flags.set([]); this.host.changed(); }

  /** True when the event was one of these. */
  event(n: string, d: any): boolean {
    switch (n) {
      case 'pages': this.pages = offers(d?.items, 120); break;
      case 'actions': this.actions = offers(d?.items, 200); break;
      case 'flags': this.flags.set((Array.isArray(d?.items) ? d.items.slice(0, 12) : []).map((x: any): Flag => ({ id: ident(x?.id), label: text(x?.label, 40), note: text(x?.note, 200), icon: text(x?.icon, 12), tone: ['live', 'warn', 'good'].includes(x?.tone) ? x.tone : 'normal', act: text(x?.act, 24) })).filter((x: Flag) => x.id && x.label)); break;
      case 'voice': { const modes = (Array.isArray(d?.modes) ? d.modes.slice(0, 6) : this.voice.modes).map((x: any) => ({ id: ident(x?.id), label: text(x?.label, 40) })).filter((x: { id: string; label: string }) => x.id && x.label); this.voice = { modes, on: ident(d?.on ?? this.voice.on), hold: typeof d?.hold === 'boolean' ? d.hold : this.voice.hold }; if (!this.voice.hold) this.talk(false); break; }
      case 'orb': if (Number.isFinite(d?.jobs)) this.jobs = Math.min(8, Math.max(0, Math.trunc(d.jobs))); if (Number.isFinite(d?.memories)) this.memories = Math.min(400, Math.max(0, Math.trunc(d.memories))); if (d?.pulse === true) this.pulse = true; return true;
      case 'look': {
        this.taking = true; try {
          const a = Inside ? null : accentOf(d?.accent) ?? accentOf(d?.colour); if (Inside && typeof d?.colour === 'string') setCoreColour(d.colour); if (a && a !== settingsStore.get(Keys.accent, FirstAccent)) settingsStore.set(Keys.accent, a);
          if ((d?.lang === 'en' || d?.lang === 'bn') && d.lang !== settingsStore.get(Keys.lang, 'en')) settingsStore.set(Keys.lang, d.lang);
          if (typeof d?.still === 'boolean' && d.still !== lessMotion()) settingsStore.set(Keys.still, String(d.still));
        } finally { this.taking = false; } if (isEffect(d?.effect)) effect(d.effect); return true;
      }
      default: return false;
    }
    this.host.changed(); return true;
  }
  run(id: string) { const a = this.actions.find(x => x.id === id); if (!a || !this.host.online()) return false; void this.host.send('action.run', { id }).then(r => { if (typeof r?.text === 'string') this.host.toast(text(r.text, 160), 'good'); }, e => this.sorry(e)); return true; }
  mode(id: string) { if (!this.voice.modes.some(m => m.id === id) || !this.host.online()) return false; void this.host.send('voice.mode', { id }).then(() => { this.voice.on = id; this.host.changed(); }, e => this.sorry(e)); return true; }
  get Holding() { return this.held; }
  /** Hold to talk: pressed and let go. Letting go is always told, also when the window loses the mouse. */
  talk(down: boolean) { if (down === this.held || down && !(this.voice.hold && this.host.online())) return; this.held = down; if (this.host.online()) void this.host.send('ptt', { down }).catch(e => { if (down) { this.held = false; this.sorry(e); } }); }

  /** The page a short sentence names ("open notes", "notes ta kholo"). Longer sentences and requests for work are the core's. */
  named(s: string): Offer | null {
    const t = ` ${s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim()} `; let best: Offer | null = null, long = 0;
    for (const p of this.pages) for (const w of [p.title, ...p.words.split(',')]) { const k = w.toLowerCase().trim(); if (k.length > long && t.includes(` ${k} `)) { best = p; long = k.length; } } return best;
  }
  /** What the "Everything" window shows. */
  spec(tab: string) {
    // many pages, in groups: a tab for each group instead of one long list
    const groups = [...new Set(this.pages.map(p => p.group))]; if (groups.length > 1 && groups.length < 6 && this.pages.length > 12 && !this.voice.modes.length) {
      const items = [...groups.map((g, i) => ({ id: 'g' + i, label: g || BX.pages })), ...(this.actions.length ? [{ id: 'actions', label: BX.actions }] : [])], on = items.some(i => i.id === tab) ? tab : 'g0';
      return { id: 'pages', title: BX.pages, blocks: [{ type: 'tabs', key: 'tab', items, on }, ...groups.map((g, i) => ({ type: 'list', key: 'pages' + i, tab: 'g' + i, press: true, find: true, rows: 12, items: this.pages.filter(p => p.group === g).map(p => ({ icon: p.icon ?? PageIcons[p.id] ?? 'page', id: p.id, title: p.title, value: p.keys })) })), { type: 'list', key: 'actions', tab: 'actions', press: true, find: true, rows: 12, items: this.actions.map(a => ({ icon: a.icon ?? 'action', id: a.id, title: a.title, note: a.group, value: a.keys })) }] };
    }
    const row = (icon: string) => (x: Offer) => ({ icon: x.icon ?? PageIcons[x.id] ?? icon, id: x.id, title: x.title, note: x.group, value: x.keys }), items = [{ id: 'pages', label: BX.pages }, ...(this.actions.length ? [{ id: 'actions', label: BX.actions }] : []), ...(this.voice.modes.length ? [{ id: 'voice', label: BX.voice }] : [])], on = items.some(i => i.id === tab) ? tab : 'pages';
    return { id: 'pages', title: Inside && items.length === 1 ? BX.pages : BX.all, blocks: [...(items.length > 1 ? [{ type: 'tabs', key: 'tab', items, on }] : []), { type: 'list', key: 'pages', tab: 'pages', items: this.pages.map(row('page')), press: true, find: true, rows: 10, empty: BX.none, icon: 'page' }, { type: 'list', key: 'actions', tab: 'actions', items: this.actions.map(row('action')), press: true, find: true, rows: 9 }, { type: 'buttons', key: 'voice', tab: 'voice', items: this.voice.modes.map(m => ({ ...m, on: m.id === this.voice.on })) }] };
  }
}
