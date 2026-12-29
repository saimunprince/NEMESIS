/**
 * Everything the owner can inspect or change (Program.cs and Setup.cs, `Window_`). It holds nothing
 * itself: each page asks the core for what to show, and every change goes back to the core and into the local store.
 */
import { S, type PageName } from './strings';
import { Core } from './core';
import {
  Amber, Do, Faint, Field, Gap, Good, Head, Ice, Mist, Offer, Pick, Row, Say, Side, Signal, Stack, Switch, Text, Box,
  errorText, inkOf, installStyle, setSay, type El, type Setter, SignalHex,
} from './kit';
import { digits, onLanguage, getLang } from '../i18n';
import { Theme, onThemeChange } from '../theme/theme';
import { preview } from '../sound';
import { choose } from '../live/editor';
import { SECTIONS, type Item, type Section } from '../features/settings';
import { tx } from '../features/text';
import { NX } from '../features/strings';
import { Keys, SIZES, textSize, lessMotion, highContrast } from '../prefs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface WindowOptions {
  /** Called by "Done" on the Start page (the cockpit closes the window). Default: window.close() on settings.html. */
  onClose?: () => void;
  /** Opens one of the cockpit's windows; without it a page says that it is in the cockpit. */
  onWindow?: (id: string) => void;
}

const str = (e: Json, n: string): string | null => (e != null && e[n] != null ? String(e[n]) : null);
const num = (e: Json, n: string): number | null => (e != null && typeof e[n] === 'number' ? e[n] : e != null && e[n] != null && !isNaN(Number(e[n])) ? Number(e[n]) : null);
const cap = (s: string) => (s.length ? s[0].toUpperCase() + s.slice(1) : s);
const n0 = (n: number | null) => (n ?? 0).toLocaleString('en-US', { maximumFractionDigits: 0 });

/** "h:mm tt" today, "d MMM, h:mm tt" otherwise, "never" when there is no time (Window_.When). */
export function when(e: Json, n: string): string {
  const s = str(e, n);
  const t = s ? new Date(s) : null;
  if (!t || isNaN(t.getTime())) return S.never;
  const bn = getLang() === 'bn';
  const time = t.toLocaleTimeString(bn ? 'bn-BD' : 'en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  const today = new Date();
  if (t.toDateString() === today.toDateString()) return time;
  return digits(`${t.getDate()} ${t.toLocaleString(bn ? 'bn-BD' : 'en-GB', { month: 'short' })}, ${time}`);
}

/** Bytes as "1.2 GB" or "340 MB" (Setup.cs Gb). */
export function gb(n: number): string { return digits(n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${(n / 1e6).toFixed(0)} MB`); }

export class SettingsWindow {
  readonly root: El;
  private readonly nav: El;
  private readonly page: El;
  private readonly scroll: El;
  private readonly sayLine: El;
  private at = '';
  private turn = 0;
  private set: Record<string, string> = {};
  private open: string | null = null; // the AI service whose setup is unfolded
  private sure: string | null = null; // a second press confirms
  private timers: number[] = [];
  private readonly pages: [PageName, () => Promise<void> | void][];
  private readonly unhook: (() => void)[] = [];

  constructor(private readonly core: Core, private readonly opts: WindowOptions = {}) {
    installStyle();
    this.pages = [
      ['Start', () => this.Start()], ['You', () => this.You()], ['AI', () => this.Ai()], ['Offline', () => this.Offline()],
      ['Voice', () => this.Voice()], ['Connections', () => this.Connections()], ['Permissions', () => this.Permissions()],
      ['Memory', () => this.Memory()], ['Day', () => this.Day()], ['Behaviour', () => this.Behaviour()], ['Appearance', () => this.Appearance()],
      ['History', () => this.History()], ['Usage', () => this.Usage()], ['About', () => this.About()],
    ];
    this.root = document.createElement('div');
    this.root.className = 'it-set';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', S.title);
    this.nav = document.createElement('nav');
    this.nav.className = 'it-nav';
    this.fillNav();
    this.scroll = document.createElement('div');
    this.scroll.className = 'it-scroll';
    this.page = document.createElement('div');
    this.page.className = 'it-page';
    this.scroll.appendChild(this.page);
    this.sayLine = Text('', 15, Mist);
    this.sayLine.classList.add('it-say');
    this.sayLine.setAttribute('aria-live', 'polite');
    this.root.append(this.nav, this.scroll, this.sayLine);
    setSay((s) => { this.sayLine.textContent = s; });
    // Looks and reach: the window follows the language, the accent, high contrast and the text size, wherever they change.
    this.unhook.push(onLanguage(() => { if (this.at) void this.go(this.at); }), onThemeChange(() => this.paint()), this.core.store.subscribe((k) => { if (k === Keys.size || k === Keys.contrast) this.paint(); }));
    this.paint();
  }

  /** The accent (as the cockpit's), the quiet greys (brighter with high contrast) and the text size, as CSS variables. */
  private paint(): void {
    const r = this.root.style, hc = highContrast();
    r.setProperty('--it-signal', Theme.hex(SignalHex));
    if (hc) { r.setProperty('--it-mist', '#D9DEE1'); r.setProperty('--it-faint', '#BCC3C8'); } else { r.removeProperty('--it-mist'); r.removeProperty('--it-faint'); }
    r.setProperty('--it-zoom', String(textSize() / 100));
  }

  /** The page names, Jarvis's sections under their headings, and the search, in the interface language. */
  private fillNav(): void {
    const top = this.nav.scrollTop, box = Box(NX.search, this.find, () => undefined, 170); box.type = 'search'; box.placeholder = NX.search; box.classList.add('it-left-align');
    box.addEventListener('input', () => { this.find = box.value.trim(); if (this.find) this.Found(); else void this.go(this.at); });
    const adv = this.advanced, add = (id: string, word: string) => { const b = Do(word, () => { this.find = box.value = ''; return this.go(id); }, Faint, 17); b.style.marginBottom = '4px'; b.dataset.page = id; this.nav.appendChild(b); }, head = (s: string) => this.nav.appendChild(Gap(Text(s, 13, Mist, 600), 2, 14, 0, 2));
    this.nav.replaceChildren(box); head(NX.cockpit); for (const [n] of this.pages) add(n, S.pageNames[n]);
    let group = ''; for (const s of SECTIONS) { if (!adv && !s.basic && 'n:' + s.id !== this.at) continue; if (s.group !== group) { group = s.group; head(`${NX.brand}  ·  ${tx(group)}`); } add('n:' + s.id, tx(s.label)); }
    this.nav.scrollTop = top;
  }
  private find = '';
  private get advanced(): boolean { return this.core.store.get('n.advanced', 'true') !== 'false'; }

  private relabel(): void {
    this.root.lang = getLang();
    this.root.setAttribute('aria-label', S.title);
    if (!this.nav.contains(document.activeElement) || document.activeElement?.tagName !== 'INPUT') this.fillNav();
  }

  /** Opens the first page; "AI" when the name isn't a page, as the cockpit does. */
  async start(first?: string): Promise<void> {
    const name = SECTIONS.some((s) => 'n:' + s.id === first) ? first! : this.pages.find((p) => p[0].toLowerCase() === (first ?? '').toLowerCase())?.[0] ?? 'AI';
    try {
      await this.go(name);
    } catch (e) {
      console.error('settings', e);
      this.page.replaceChildren(Gap(Text(S.notRunning, 20), 0, 60));
    }
  }

  dispose(): void {
    this.turn++;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const u of this.unhook) u();
    setSay(null);
    this.root.remove();
  }

  // ------------------------------------------------------------------ the window's own verbs

  async go(name: string): Promise<void> {
    const n = ++this.turn;
    this.at = name;
    this.relabel();
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const b of Array.from(this.nav.children) as El[]) inkOf(b, b.dataset.page === name ? Ice : Faint);
    for (const b of Array.from(this.nav.children) as El[]) b.toggleAttribute('aria-current', b.dataset.page === name);
    const s = await this.call('settings');
    this.set = s && typeof s === 'object' ? { ...s } : {};
    if (n !== this.turn) return;
    this.page.replaceChildren();
    this.sayLine.textContent = '';
    this.scroll.scrollTop = 0;
    const own = SECTIONS.find((x) => 'n:' + x.id === name);
    if (own) this.Nemesis(own); else await this.pages.find((p) => p[0] === name)![1]();
    this.nav.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }

  // ------------------------------------------------------------------ Jarvis's own settings (src/features), kept here until it is linked

  private Nemesis(s: Section, at?: Item): void {
    const store = this.core.store, get = (i: Item) => 'key' in i ? store.get(i.key, i.kind === 'switch' ? String(!!i.def) : i.kind === 'list' ? '[]' : i.def ?? '') : '';
    const every = s.groups.flatMap((g) => g.items), shown = (i: Item) => !i.when || get(every.find((x) => 'key' in x && x.key === i.when![0])!) === i.when[1];
    const again = () => { const y = this.scroll.scrollTop, on = document.activeElement?.getAttribute('aria-label'); this.page.replaceChildren(); this.Nemesis(s); this.scroll.scrollTop = y; if (on) this.page.querySelector<HTMLElement>(`[aria-label="${CSS.escape(on)}"]`)?.focus(); };
    const put = (key: string, v: string) => { store.set(key, v); Say?.(S.saved); };
    this.Put(Text(tx(s.label), 26, Ice, 500), Gap(Text(NX.apart, 14.5, Amber), 0, 2, 0, 6)); if (s.intro) this.Put(Gap(Text(tx(s.intro), 15.5, Mist), 0, 2, 0, 8));
    for (const g of s.groups) {
      if (g.adv && !this.advanced && !(at && g.items.includes(at))) continue; const items = g.items.filter(shown); if (!items.length) continue;
      if (g.title) this.Put(Head(tx(g.title))); if (g.hint) this.Put(Gap(Text(tx(g.hint), 14.5, Mist), 0, 0, 0, 4));
      for (const i of items) {
        const name = tx(i.label), now = get(i); let about = i.hint ? tx(i.hint) : '', right: El | null = null, under: El | null = null;
        if (i.kind === 'switch') right = Switch(name, now === 'true', (v) => { put(i.key, v); if (every.some((x) => x.when?.[0] === i.key)) again(); });
        else if (i.kind === 'choice') { const c = i.of.find((o) => o[0] === now); about = [about, c?.[2] ? tx(c[2]) : ''].filter(Boolean).join('\n'); right = Pick(name, i.of.map((o) => [o[0], tx(o[1])] as const), now, (v) => { put(i.key, v); again(); }); }
        else if (i.kind === 'text') { right = Field(name, now, (v) => { if (v && i.ok && !i.ok.test(v)) throw new Error(NX.bad); store.set(i.key, v); }, 280); if (i.place) right.querySelector('.it-hint')!.textContent = i.place; }
        else if (i.kind === 'act') right = Do(tx(i.word), () => Say?.(NX.needs));
        else if (i.kind === 'page') right = Do(tx(i.word), () => { if (this.opts.onWindow) this.opts.onWindow('n-' + i.id); else Say?.(NX.needs); });
        else if (i.kind === 'list') {
          let l: string[] = []; try { l = (JSON.parse(now) as unknown[]).map(String); } catch { /* none */ }
          const save = (next: string[]) => { put(i.key, JSON.stringify(next)); again(); };
          right = Field(name, '', (v) => { if (!v || l.includes(v)) return; if (l.length >= i.max) throw new Error(NX.many(i.max)); save([...l, v.slice(0, 200)]); }, 280); if (i.place) right.querySelector('.it-hint')!.textContent = i.place;
          under = Gap(Stack(...l.map((x) => Row(x, null, Do(NX.remove(x), () => save(l.filter((y) => y !== x)))))), 28); if (!l.length) { under = null; if (i.none) about = [about, tx(i.none)].filter(Boolean).join('\n'); }
        }
        const row = Row(name, about === name ? '' : about, right); this.Put(row); if (under) this.Put(under);
        if (i === at) { row.scrollIntoView({ block: 'center' }); row.classList.add('it-found'); }
      }
    }
    this.Put(Gap(Row(NX.advanced, null, Switch(NX.advanced, this.advanced, (v) => { store.set('n.advanced', v); this.fillNav(); for (const b of Array.from(this.nav.children) as El[]) if (b.dataset.page === this.at) inkOf(b, Ice); again(); })), 0, 34));
  }

  /** Everything whose words hold what was typed: the cockpit's pages, and Jarvis's sections and single settings. */
  private Found(): void {
    this.turn++; const q = this.find.toLowerCase(), has = (...k: (string | undefined)[]) => k.some((x) => tx(x).toLowerCase().includes(q)); this.page.replaceChildren(); this.scroll.scrollTop = 0; let n = 0;
    const hit = (name: string, about: string, go: () => void | Promise<void>) => { if (n++ < 60) this.Put(Row(name, about, Do(NX.open, go))); };
    for (const [p] of this.pages) if (S.pageNames[p].toLowerCase().includes(q)) hit(S.pageNames[p], NX.cockpit, () => this.go(p));
    for (const s of SECTIONS) {
      const to = async (i?: Item) => { await this.go('n:' + s.id); if (i) { this.page.replaceChildren(); this.Nemesis(s, i); } }; if (has(s.label, s.note)) hit(tx(s.label), `${NX.brand}  ·  ${tx(s.group)}`, () => to());
      for (const g of s.groups) for (const i of g.items) if (has(i.label, i.hint, g.title)) hit(tx(i.label), [tx(s.label), tx(g.title)].filter(Boolean).join('  ›  '), () => to(i));
    }
    if (!n) this.Put(Text(NX.none, 17, Mist));
  }

  get current(): string { return this.at; }

  private call(m: string, a: object = {}): Promise<Json> { return this.core.call(m, a); }

  private keep(key: string): Setter {
    return async (v) => {
      await this.call('settings.set', { key, value: v });
      this.set[key] = v;
      this.core.store.set(key, v);
      Say?.(S.saved);
    };
  }

  /** settings.set without "Saved." (Use() and the like). */
  private async put(key: string, value: string): Promise<void> {
    await this.call('settings.set', { key, value });
    this.core.store.set(key, value);
  }

  private V(k: string, d: string): string { const v = this.set[k]; return v != null && v.length > 0 ? v : d; }
  private On(k: string): boolean { const v = this.V(k, 'false'); return v === 'true' || v === '1' || v === 'on'; }
  private Put(...e: El[]): void { for (const x of e) this.page.appendChild(x); }

  private web(url: string): void { window.open(url, '_blank', 'noopener,noreferrer'); }
  private link(word: string, url: string): El { return Do(word, () => this.web(url)); }

  /** The written guide that came with this copy. */
  private async guide(name: string): Promise<void> {
    try { await this.call('guide', { name }); } catch { Say?.(S.noGuide); }
  }

  private secret(n: string, then?: () => Promise<void>): El {
    return Field(n, '', async (v) => {
      await this.call('secret.set', { name: n, value: v });
      Say?.(S.savedEncrypted);
      if (then) await then();
    }, 260, true);
  }

  private startup(): El {
    return Switch(S.startWithWindows, this.On('startup.login'), async (v) => {
      await this.call('startup.set', { on: v === 'true' });
      this.core.store.set('startup.login', v);
      Say?.(S.saved);
    });
  }

  private close(): void {
    if (this.opts.onClose) this.opts.onClose();
    else window.close();
  }

  // ------------------------------------------------------------------ first steps

  private async Start(): Promise<void> {
    const t = S.start;
    const ai = await this.call('ai');
    const ready = ai.ready === true, voice = str(ai, 'voice') === 'gemini';
    this.Put(Text(t.welcome, 19, Mist));
    this.Put(Head(t.step1));
    if (ready) {
      const chosen = (ai.providers as Json[]).find((p) => p.id === ai.chosen);
      this.Put(Row(t.ready, ai.on === true ? t.thinkWith(chosen?.name ?? '') : t.thinkHere, Do(S.change, () => this.go('AI'))));
    } else {
      this.Put(
        Row(t.quickest[0], t.quickest[1], this.link(t.getFreeKey, 'https://aistudio.google.com/apikey')),
        Row(t.paste[0], t.paste[1], this.secret('gemini', async () => { Say?.(t.checking); await this.use('gemini'); await this.go('Start'); Say?.(t.works); })),
        Row(t.another[0], t.another[1], Do(t.chooseAnother, () => this.go('AI'))),
        Row(t.offline[0], t.offline[1], Do(t.runHere, () => this.go('Offline'))),
      );
    }
    if (ready && !voice) this.Put(Row(t.voice[0], t.voice[1], Do(t.setUpVoice, () => this.go('Voice'))));
    this.Put(Head(t.step2));
    this.youRows(true);
    this.Put(Head(t.step3), ...t.keys.map(([k, w]) => Row(k, null, Text(w, 15, Mist))));
    this.Put(
      Row(t.byName[0], t.byName[1], Switch(t.byName[0], this.On('voice.wake'), this.keep('voice.wake'))),
      Row(S.startWithWindows, null, this.startup()),
    );
    this.Put(Gap(Text(t.later, 15, Mist), 0, 24), Gap(Do(t.done, () => this.close(), Signal, 19), 0, 10, 0, 30));
  }

  private youRows(brief: boolean): void {
    const t = S.you;
    this.Put(
      Row(t.callYou[0], t.callYou[1], Field(t.callYou[0], this.V('address', 'sir'), this.keep('address'), 160)),
      Row(t.whatYouDo[0], t.whatYouDo[1], Field(t.whatYouDo[0], this.V('about', ''), this.keep('about'), 340)),
      Row(t.city[0], t.city[1], Field(t.city[0], this.V('city', ''), this.keep('city'), 200)),
    );
    if (brief) return;
    this.Put(
      Row(t.humour[0], t.humour[1], Switch(t.humour[0], this.V('humour', 'true') === 'true', this.keep('humour'))),
      Row(t.channel[0], t.channel[1], Field(t.channelName, this.V('youtube.favorite', ''), this.keep('youtube.favorite'), 260)),
    );
    this.Put(
      Head(t.files),
      Row(t.folders[0], t.folders[1], Field(t.folders[0], this.V('files.folders', ''), this.keep('files.folders'), 340)),
      Row(t.recordings[0], t.recordings[1], Field(t.recordings[0], this.V('recordings.folders', ''), this.keep('recordings.folders'), 340)),
    );
  }

  private You(): void { this.youRows(false); }

  // ------------------------------------------------------------------ the AI

  /** Checks the key, takes the suggested model if none was chosen, and switches this service on. */
  private async use(id: string): Promise<void> {
    const r = await this.call('ai.models', { id });
    if (this.V('cloud.model.' + id, '').length === 0) {
      const best = str(r, 'suggested');
      if (!best) throw new Error(S.ai.noModel);
      await this.put('cloud.model.' + id, best);
    }
    await this.put('cloud.provider', id);
    await this.put('mind.cloud', 'true');
  }

  private async Ai(): Promise<void> {
    const t = S.ai;
    const ai = await this.call('ai');
    const on = ai.on === true, local = ai.local === true, chosen = str(ai, 'chosen');
    const list = (ai.providers ?? []) as Json[];
    const chosenP = list.find((p) => p.id === chosen);
    const word = ai.ready !== true ? t.nothingYet
      : on && list.some((p) => p.id === chosen && p.ready === true) && (!local || this.V('mind.prefer', 'local') === 'cloud') ? String(chosenP?.name ?? '')
      : local ? t.thisPc : t.nothingYet;
    this.Put(Row(t.nowWith, on && local ? t.both : null, Text(word, 16, ai.ready === true ? Good : Amber)));
    if (local) this.Put(Row(t.askFirst, null, Pick(t.askFirst, [['local', t.thisPc], ['cloud', t.onlineAi]], this.V('mind.prefer', 'local'), this.keep('mind.prefer'))));
    this.Put(Row(t.useOnline[0], t.useOnline[1], Switch(t.useOnline[0], on, async (v) => { await this.keep('mind.cloud')(v); await this.go('AI'); })));
    this.Put(Head(t.service));
    for (const p of list) {
      const id = String(p.id), name = String(p.name), mine = id === chosen, key = p.key === true;
      const open = this.open === id || (this.open == null && mine);
      this.Put(Row(name, str(p, 'cost'), Side(
        Text(mine && on && p.ready === true ? t.inUse : key ? t.keySaved : '', 16, mine && on ? Good : Mist),
        Do(open ? t.close : t.setUp, async () => { this.open = open ? '' : id; await this.go('AI'); }),
      ), mine ? Ice : null));
      if (!open) continue;
      const inside = document.createElement('div');
      inside.className = 'it-inside';
      this.Put(inside);
      const In = (...e: El[]) => { for (const x of e) inside.appendChild(x); };
      if (id === 'custom') In(Row(t.address[0], t.address[1], Field(t.address[0], this.V('cloud.url', ''), this.keep('cloud.url'), 320)));
      const secretName = id === 'gemini' ? 'gemini' : 'ai.' + id;
      const page = str(p, 'keyPage');
      In(Row(id === 'custom' ? t.keyCustom : t.key, key ? t.keyHave : t.keyNone, page
        ? Side(this.secret(secretName, async () => { Say?.(t.checkingKey); await this.use(id); this.open = id; await this.go('AI'); Say?.(t.keyWorksInUse); }), this.link(S.getKey, page))
        : this.secret('ai.' + id, () => this.go('AI'))));
      const models = Stack();
      In(Row(t.model[0], t.model[1], Side(
        Field(t.model[0], str(p, 'model') ?? '', this.keep('cloud.model.' + id), 260),
        Do(t.showModels, async () => {
          Say?.(t.asking);
          const r = await this.call('ai.models', { id });
          Say?.(t.keyWorks);
          Offer(models, ((r.models ?? []) as Json[]).map((m) => [String(m), String(m)] as const), str(p, 'model'), async (v) => {
            await this.keep('cloud.model.' + id)(v);
            this.open = id;
            await this.go('AI');
            Say?.(S.saved);
          });
        }),
      )), models);
      const acts = document.createElement('div');
      acts.className = 'it-acts';
      if (!mine || !on) acts.appendChild(Gap(Do(t.useThis, async () => { Say?.(t.checking); await this.use(id); this.open = id; await this.go('AI'); Say?.(t.isInUse(name)); }), 0, 0, 26));
      acts.appendChild(Gap(Do(t.test, async () => {
        Say?.(t.askingOne);
        const r = await this.call('ai.try', { id });
        Say?.(r.tools === true ? t.tested(String(r.model), ((num(r, 'ms') ?? 0) / 1000).toFixed(1)) : t.noTools(String(r.model)));
      }), 0, 0, 26));
      if (key) acts.appendChild(Do(t.removeKey, async () => { await this.call('secret.set', { name: secretName, value: '' }); this.open = id; await this.go('AI'); Say?.(t.removed); }, Mist));
      In(acts);
    }
    this.Put(
      Head(t.privacy),
      Row(t.private[0], t.private[1], Switch(t.private[0], this.On('cloud.private'), this.keep('cloud.private'))),
      Row(t.perDay[0], t.perDay[1], Field(t.perDay[0], this.V('cloud.day', '200'), this.keep('cloud.day'), 80)),
    );
  }

  // ------------------------------------------------------------------ what runs on this PC

  private async Offline(): Promise<void> {
    const t = S.offline;
    const r = await this.call('parts');
    const gpu = r.gpu && typeof r.gpu === 'object' ? r.gpu : null;
    const card = num(gpu, 'gb') ?? 0;
    this.Put(Text(t.intro, 15, Mist));
    const folderAt = Stack();
    this.Put(
      Row(t.card, card === 0 ? t.noCard : null, Text(card === 0 ? t.none : `${str(gpu, 'name')}, ${card.toFixed(0)} GB`, 16, Mist)),
      // A browser has no folder dialog, so the folder is typed on a line that opens under the row.
      Row(t.folder, t.folderAbout(String(r.folder ?? ''), gb(num(r, 'free') ?? 0)), Do(S.change, () => {
        folderAt.replaceChildren(Gap(Text(t.folderAsk, 14.5, Mist), 0, 8), Gap(Field(t.folder, String(r.folder ?? ''), async (v) => {
          if (!v) return;
          await this.call('parts.folder', { folder: v });
          await this.go('Offline');
        }, 420), 0, 4, 0, 12));
        (folderAt.querySelector('input') as HTMLInputElement | null)?.focus();
      })),
      folderAt,
    );
    if (r.runtime === false) this.Put(Row(t.runtime[0], t.runtime[1], Do(t.runtimeGet, () => this.web('https://aka.ms/vs/17/release/vc_redist.x64.exe'))));
    this.Put(Head(t.pieces));
    const rows = new Map<string, { right: El; note: El; state: string }>();
    for (const p of (r.parts ?? []) as Json[]) {
      const right = Side();
      const note = Text('', 14.5, Mist);
      this.Put(Row(String(p.name), `${str(p, 'what') ?? ''} ${str(p, 'needs') ?? ''}`.trim(), right), note);
      rows.set(String(p.id), { right, note, state: '' });
    }
    const fill = (now: Json) => {
      const busy = now.busy === true;
      for (const p of (now.parts ?? []) as Json[]) {
        const id = String(p.id), row = rows.get(id);
        if (!row) continue;
        const have = p.installed === true, mine = p.busy === true, state = `${have}${mine}${busy}`, total = num(p, 'total') ?? 0;
        row.note.textContent = mine ? t.progress(String(p.doing ?? ''), gb(num(p, 'got') ?? 0), gb(total)) : str(p, 'failed') ?? '';
        row.note.style.color = mine ? Signal : Amber;
        row.note.style.display = row.note.textContent ? '' : 'none';
        if (row.state === state) continue;
        row.state = state;
        row.right.replaceChildren();
        if (mine) row.right.appendChild(Do(t.stop, async () => { await this.call('parts.stop'); }, Mist));
        else if (have) {
          row.right.appendChild(Text(t.installed, 16, Good));
          if (!busy) row.right.appendChild(Do(S.remove, async () => {
            if (this.sure !== id) { this.sure = id; Say?.(t.removeAgain); return; }
            this.sure = null;
            fill(await this.call('parts.remove', { id }));
            Say?.(S.ai.removed);
          }, Mist));
        } else if (!busy) {
          row.right.appendChild(Do(t.download(gb(num(p, 'left') ?? 0)), async () => {
            const need = num(p, 'gpuGb') ?? 0;
            if (card + 0.6 < need && this.sure !== id) { this.sure = id; Say?.(t.tooSmall(need, card)); return; }
            this.sure = null;
            await this.call('parts.get', { id });
            fill(await this.call('parts'));
          }));
        }
      }
    };
    fill(r);
    const turn = this.turn;
    let asking = false;
    const timer = window.setInterval(async () => {
      if (turn !== this.turn || !this.root.isConnected) { clearInterval(timer); return; }
      if (asking) return;
      asking = true;
      try { fill(await this.call('parts')); } catch { clearInterval(timer); } finally { asking = false; }
    }, 700);
    this.timers.push(timer);
    this.Put(
      Head(t.how),
      Row(t.useOffline[0], t.useOffline[1], Switch(t.useOffline[0], this.V('mind.local', 'true') === 'true', this.keep('mind.local'))),
      Row(t.size[0], t.size[1], Pick(t.size[0], [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']], this.V('mind.size', 'large'), this.keep('mind.size'))),
      Row(t.own[0], t.own[1], Field(t.own[0], this.V('mind.path', ''), this.keep('mind.path'), 340)),
    );
    this.Put(
      Row(t.profile[0], t.profile[1], Pick(t.profile[0], [['eco', 'Eco'], ['balanced', 'Balanced'], ['performance', 'Performance']], this.V('profile', 'balanced'), this.keep('profile'))),
      Row(t.release[0], t.release[1], Field(t.release[0], this.V('mind.release', ''), this.keep('mind.release'), 60)),
      Row(t.yieldRender[0], t.yieldRender[1], Switch(t.yieldRender[0], this.On('yield.render'), this.keep('yield.render'))),
    );
  }

  // ------------------------------------------------------------------ voice and sound

  private async Voice(): Promise<void> {
    const t = S.voice;
    const sound = await this.call('audio');
    const ai = await this.call('ai');
    const gemini = str(ai, 'voice') === 'gemini';
    const Of = (n: string): [string, string][] => [['', t.systemChoice], ...((sound?.[n] ?? []) as Json[]).map((d) => [String(d.id), String(d.name)] as [string, string])];
    const device = (title: string, list: string, key: string): El => {
      const at = Stack();
      const all = Of(list), now = this.V(key, '');
      return Stack(Row(title, null, Side(
        Text(all.find((d) => d[0] === now)?.[1] ?? t.unplugged, 16, Mist),
        Do(S.change, () => Offer(at, all, now, async (v) => { await this.keep(key)(v); await this.go('Voice'); Say?.(t.usedNext); })),
      )), at);
    };
    const s = await this.call('status');
    const v = s?.voice;
    if (v && typeof v === 'object') this.Put(Row(t.through, str(v, 'fallback') ?? t.throughAbout, Text(str(v, 'provider') === 'gemini-live' ? t.geminiLive : t.thisPc, 16, Good)));
    if (!gemini) this.Put(Row(t.gemini[0], t.gemini[1], Side(this.secret('gemini', () => this.go('Voice')), this.link(S.getKey, 'https://aistudio.google.com/apikey'))));
    this.Put(
      device(t.mic, 'microphones', 'voice.microphone'),
      device(t.speakers, 'speakers', 'voice.speakers'),
      Row(t.headphones[0], t.headphones[1], Switch(t.headphones[0], this.On('voice.headphones'), this.keep('voice.headphones'))),
    );
    this.Put(
      Row(t.service[0], t.service[1], Pick(t.service[0], [['gemini', 'Gemini first'], ['local', 'Only this PC']], this.V('voice.provider', 'gemini'), this.keep('voice.provider'))),
      Row(t.wake[0], t.wake[1], Switch(t.wake[0], this.On('voice.wake'), this.keep('voice.wake'))),
      Row(t.aloud[0], t.aloud[1], Pick(t.aloud[0], [['false', 'Yes'], ['true', 'No']], this.On('voice.silent') ? 'true' : 'false', this.keep('voice.silent'))),
    );
    this.Put(
      Row(t.english[0], t.english[1], Pick(t.englishName, [['26', 'George'], ['27', 'Lewis'], ['24', 'Daniel'], ['16', 'Michael'], ['21', 'Emma'], ['3', 'Heart']], this.V('voice.local.en', '26'), this.keep('voice.local.en'))),
      Row(t.hindi[0], t.hindi[1], Pick(t.hindiName, [['33', 'Omega'], ['34', 'Psi'], ['31', 'Alpha'], ['32', 'Beta']], this.V('voice.local.hi', '33'), this.keep('voice.local.hi'))),
      Row(t.geminiVoice[0], t.geminiVoice[1], Field(t.geminiVoice[0], this.V('voice.gemini', 'Charon'), this.keep('voice.gemini'), 160)),
    );
    this.Put(
      Row(t.speed[0], t.speed[1], Field(t.speedName, this.V('voice.speed', '1'), this.keep('voice.speed'), 60)),
      Row(t.pause[0], t.pause[1], Field(t.pauseName, this.V('voice.pause', '0.55'), this.keep('voice.pause'), 60)),
      Row(t.followup[0], t.followup[1], Field(t.followup[0], this.V('voice.followup', '8'), this.keep('voice.followup'), 60)),
      Row(t.words[0], t.words[1], Field(t.words[0], this.V('voice.words', ''), this.keep('voice.words'), 340)),
      Row(t.say[0], t.say[1], Field(t.say[0], this.V('voice.say', ''), this.keep('voice.say'), 340)),
      Head(t.sound),
      Row(t.style[0], t.style[1], Pick(t.style[0], t.styles, this.V('sound.style', 'jarvis'), async (v) => { await this.keep('sound.style')(v); void preview(); })),
      Row(t.volVoice[0], t.volVoice[1], Field(t.volVoiceName, this.V('volume.voice', '0.9'), this.keep('volume.voice'), 80)),
      Row(t.volInterface[0], t.volInterface[1], Field(t.volInterfaceName, this.V('volume.interface', '0.7'), this.keep('volume.interface'), 80)),
      Row(t.volStartup[0], t.volStartup[1], Field(t.volStartupName, this.V('volume.startup', '0.8'), this.keep('volume.startup'), 80)),
      Row(t.volAmbient[0], t.volAmbient[1], Field(t.volAmbientName, this.V('volume.ambient', '0.2'), this.keep('volume.ambient'), 80)),
      Row(t.mute[0], t.mute[1], Switch(t.mute[0], this.On('mute'), this.keep('mute'))),
    );
  }

  // ------------------------------------------------------------------ accounts

  private async Connections(): Promise<void> {
    const t = S.connections;
    const list = (await this.call('connectors')) as Json[];
    for (const c of list ?? []) {
      const st = str(c, 'state');
      const [word, ink] = st === 'connected' ? [t.states.connected, Good] : st === 'broken' ? [t.states.broken, Amber] : st === 'waiting' ? [t.states.waiting, Mist]
        : st === 'limited' ? [t.states.limited, Mist] : st === 'unsupported' ? [t.states.unsupported, Faint] : [t.states.other, Faint];
      const does = ((c.abilities ?? []) as Json[]).map((a) => str(a, 'what') ?? '').filter(Boolean).join('; ');
      const about = `${does.length > 0 ? cap(does) + '. ' : ''}${str(c, 'detail') ?? ''}${str(c, 'synced') != null ? t.lastChecked(when(c, 'synced')) : ''}`;
      this.Put(Row(String(c.name), about, Text(word, 16, ink)));
    }
    this.Put(Head(t.google), Text(t.googleAbout, 15, Mist), Gap(Do(S.openGuide, () => this.guide('INTEGRATIONS.md')), 0, 6));
    this.Put(
      Row(t.clientId[0], t.clientId[1], this.secret('google.client')),
      Row(t.clientSecret[0], t.clientSecret[1], this.secret('google.secret')),
      Row(t.drafts[0], t.drafts[1], Switch(t.drafts[0], this.On('google.drafts'), this.keep('google.drafts'))),
      Row(t.sheet[0], t.sheet[1], Switch(t.sheet[0], this.On('sheets.sponsorships'), this.keep('sheets.sponsorships'))),
    );
    this.Put(
      Gap(Do(t.signIn, async () => { Say?.(t.finishInBrowser); await this.call('google.signin'); await this.go('Connections'); }), 0, 14),
      Gap(Do(t.signOut, async () => { await this.call('google.signout'); await this.go('Connections'); }, Mist), 0, 4),
    );
    this.Put(Head(t.github), Row(t.githubToken[0], t.githubToken[1], this.secret('github')));
    const code = Stack();
    this.Put(Head(t.phone), Text(t.phoneAbout, 15, Mist), Row(t.node[0], t.node[1], Field(t.node[0], this.V('phone.url', ''), async (u) => {
      if (u.length === 0) { await this.call('phone.unpair'); await this.go('Connections'); return; }
      const r = await this.call('phone.pair', { url: u });
      this.showPairing(code, r);
    }, 340)), code);
    this.Put(Gap(Do(t.checkAll, async () => { Say?.(t.checking); await this.call('connectors.sync'); await this.go('Connections'); }), 0, 22));
    this.Put(Head(t.others), Row(t.mcp[0], t.mcp[1], Switch(t.mcpName, this.On('mcp'), this.keep('mcp'))));
    const chats = ((await this.call('chats')) ?? []) as Json[];
    const pickFile = document.createElement('input');
    pickFile.type = 'file';
    pickFile.accept = '.zip,.json';
    pickFile.style.display = 'none';
    pickFile.addEventListener('change', async () => {
      const f = pickFile.files?.[0];
      pickFile.value = '';
      if (!f) return;
      try {
        // Electron gives the real path; a plain browser only the name.
        const path = window.cockpit?.filePath?.(f) || f.name;
        const r = await this.call('chats.import', { file: path });
        await this.go('Connections');
        Say?.(t.imported(num(r, 'added') ?? 0, num(r, 'updated') ?? 0));
      } catch (e) { Say?.(errorText(e)); }
    });
    this.Put(
      Head(t.chats),
      Text(chats.length === 0 ? t.noChats : chats.map((c) => `${str(c, 'source')}: ${num(c, 'conversations') ?? 0}`).join('   '), 15, Mist),
      Gap(Do(t.importFile, () => choose(pickFile)), 0, 8),
      pickFile,
    );
  }

  /** The code is the key. It is drawn here, on this screen, and kept nowhere else. */
  private showPairing(at: El, r: Json): void {
    const t = S.connections;
    const copy = (n: string, v: string) => Row(n, v, Do(t.copy, async () => { await navigator.clipboard.writeText(v); Say?.(S.copied); }));
    at.replaceChildren(
      Gap(Text(t.pairing, 15, Mist), 0, 12),
      copy('PC_HASH', String(r.pcHash ?? '')),
      copy('PHONE_HASH', String(r.phoneHash ?? '')),
    );
    const link = String(r.link ?? '');
    const qr = (window as unknown as { cockpitQr?: (text: string) => HTMLCanvasElement | HTMLImageElement | null }).cockpitQr?.(link);
    if (qr) { qr.classList.add('it-qr'); at.appendChild(qr); }
    else at.appendChild(copy('Link', link));
  }

  // ------------------------------------------------------------------ what I may do

  private async Permissions(): Promise<void> {
    const t = S.permissions;
    this.Put(Row(t.autonomy[0], t.autonomy[1], Pick(t.autonomyName, t.levels, this.V('autonomy', 'balanced'), this.keep('autonomy'))));
    const caps = ((await this.call('capabilities')) ?? []) as Json[];
    const grants = ((await this.call('grants')) ?? []) as Json[];
    for (const [risk, head, about] of t.groups) {
      this.Put(Head(head));
      if (about.length > 0) this.Put(Text(about, 15, Mist));
      for (const c of caps.filter((c) => str(c, 'risk') === risk && c.ownerOnly !== true)) {
        const id = String(c.id);
        const g = grants.find((x) => str(x, 'capability') === id && str(x, 'scope') === '*');
        const now = g ? String(g.mode) : 'ask';
        const what = String(c.what);
        const of = risk === 'irreversible' ? t.askNever : t.usual;
        this.Put(Row(cap(what), null, Pick(what, of, now, async (v) => { await this.call('grants.set', { capability: id, mode: v }); Say?.(S.saved); })));
      }
    }
    const narrow = grants.filter((g) => str(g, 'scope') !== '*');
    if (narrow.length > 0) {
      this.Put(Head(t.narrow));
      for (const g of narrow) {
        this.Put(Row(`${str(g, 'capability')}, ${str(g, 'scope')}`, str(g, 'mode'), Do(S.remove, async () => {
          await this.call('grants.set', { capability: str(g, 'capability'), scope: str(g, 'scope'), mode: 'ask' });
          await this.go('Permissions');
        }, Mist)));
      }
    }
  }

  // ------------------------------------------------------------------ what I remember

  private async Memory(): Promise<void> {
    const t = S.memory;
    const found = Stack();
    const find = async (q: string) => {
      const r = ((await this.call('memory', { query: q })) ?? []) as Json[];
      found.replaceChildren();
      if (r.length === 0) found.appendChild(Gap(Text(q.length === 0 ? t.empty : t.none, 17, Mist), 0, 24));
      let last = '';
      for (const f of r) {
        if (str(f, 'entity') !== last) { last = str(f, 'entity') ?? ''; found.appendChild(Head(cap(last))); }
        const id = str(f, 'id');
        const row = document.createElement('div');
        row.style.display = 'flex';
        row.style.alignItems = 'flex-start';
        row.append(
          Field(str(f, 'key') ?? '', str(f, 'value') ?? '', async (v) => { await this.call('memory.correct', { id, value: v }); await find(q); }, 340),
          Gap(Do(S.forget, async () => { await this.call('memory.forget', { id }); await find(q); }, Mist), 18),
        );
        const certainty = str(f, 'certainty') ?? '';
        const src = str(f, 'source');
        found.appendChild(Row(str(f, 'key') ?? '', `${cap(certainty)}. ${src === 'you told me' || src === 'owner' ? t.toldMe : t.from(src ?? '')}, ${when(f, 'updated')}`, row));
      }
    };
    const box = Box(t.search, '', find, 420);
    box.classList.add('it-left-align');
    box.style.alignSelf = 'flex-start';
    this.Put(Text(t.intro, 15, Mist), box, found);
    await find('');
  }

  // ------------------------------------------------------------------ the day

  private Day(): void {
    const t = S.day;
    this.Put(
      Row(t.home[0], t.home[1], Field(t.home[0], this.V('routine.home', '13:00'), this.keep('routine.home'), 90)),
      Row(t.start[0], t.start[1], Field(t.start[0], this.V('routine.start', '15:00'), this.keep('routine.start'), 90)),
      Row(t.end[0], t.end[1], Field(t.end[0], this.V('routine.end', '21:00'), this.keep('routine.end'), 90)),
      Row(t.upload[0], t.upload[1], Field(t.upload[0], this.V('cadence.days', '3'), this.keep('cadence.days'), 60)),
      Row(t.topics[0], t.topics[1], Field(t.topicsName, this.V('creator.topics', ''), this.keep('creator.topics'), 340)),
    );
    this.Put(
      Head(t.discipline),
      Row(t.when[0], t.when[1], Pick(t.discipline, t.levels, this.V('discipline', 'gentle'), this.keep('discipline'))),
      Row(t.apps[0], t.apps[1], Field(t.apps[0], this.V('discipline.apps', ''), this.keep('discipline.apps'), 340)),
    );
  }

  // ------------------------------------------------------------------ behaviour

  private async Behaviour(): Promise<void> {
    const t = S.behaviour;
    this.Put(
      Row(t.sequence[0], t.sequence[1], Pick(t.sequence[0], [['full', t.full], ['off', S.off]], this.V('startup.sequence', 'full'), this.keep('startup.sequence'))),
      Row(t.eye[0], t.eye[1], Pick(t.eye[0], [['deepLook', t.deepLook], ['original', t.original]], this.V('eye', 'deepLook'), this.keep('eye'))),
      Row(t.still[0], t.still[1], Switch(t.still[0], this.On('motion.reduced'), this.keep('motion.reduced'))),
      Row(S.startWithWindows, null, this.startup()),
    );
    const list = ((await this.call('workflows')) ?? []) as Json[];
    this.Put(Head(t.phrases));
    if (list.length === 0) this.Put(Gap(Text(t.none, 17, Mist), 0, 12));
    for (const w of list) {
      const n = String(w.name);
      this.Put(Row(n, ((w.steps ?? []) as Json[]).map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(t.then), Do(S.forget, async () => {
        await this.call('workflows.forget', { name: n });
        await this.go('Behaviour');
      })));
    }
  }

  // ------------------------------------------------------------------ appearance (looks and reach)

  private Appearance(): void {
    const t = S.appearance, st = this.core.store, accent = st.get(Keys.accent, 'blue'), timed = accent === 'time';
    this.Put(
      Row(t.accent[0], t.accent[1], Pick(t.accent[0], t.accents, timed ? '' : accent, async (v) => { await this.keep(Keys.accent)(v); if (timed) await this.go('Appearance'); })),
      Row(t.time[0], t.time[1], Switch(t.time[0], timed, async (v) => { await this.keep(Keys.accent)(v === 'true' ? 'time' : 'blue'); await this.go('Appearance'); })),
      Row(t.language[0], t.language[1], Pick(t.language[0], t.languages, st.get(Keys.lang, 'en'), this.keep(Keys.lang))),
      Row(t.size[0], t.size[1], Pick(t.size[0], SIZES.map((n) => [String(n), digits(`${n}%`)] as [string, string]), String(textSize()), this.keep(Keys.size))),
      Row(t.contrast[0], t.contrast[1], Switch(t.contrast[0], highContrast(), this.keep(Keys.contrast))),
      Row(t.still[0], t.still[1], Switch(t.still[0], lessMotion(), this.keep(Keys.still))),
    );
    this.Put(Gap(Text(t.reader, 15, Mist), 0, 24));
  }

  // ------------------------------------------------------------------ what was done

  private async History(): Promise<void> {
    const t = S.history;
    const s = await this.call('status');
    const intact = s?.historyIntact === true;
    this.Put(Text(intact ? t.intact : t.altered, 15, intact ? Mist : Amber));
    const h = ((await this.call('history', { limit: 80 })) ?? []) as Json[];
    if (h.length === 0) this.Put(Gap(Text(t.empty, 17, Mist), 0, 24));
    // One row per action, its latest step, in the order the actions first appear.
    const groups = new Map<string, Json>();
    for (const e of h) {
      const k = String(e.action);
      const had = groups.get(k);
      if (!had || (num(e, 'seq') ?? 0) > (num(had, 'seq') ?? 0)) groups.set(k, e);
    }
    for (const e of groups.values()) {
      const ph = String(e.phase ?? '');
      const o = str(e, 'objective');
      const origin = String(e.origin ?? '');
      this.Put(Row(o && o.length > 0 ? o : String(e.capability ?? ''), t.askedBy(when(e, 'at'), t.who[origin] ?? origin),
        Text(ph === 'done-unverified' ? t.unconfirmed : cap(ph), 16, ph === 'verified' ? Good : ph === 'denied' || ph === 'failed' || ph === 'stopped' ? Amber : Mist)));
    }
  }

  // ------------------------------------------------------------------ what was used

  private async Usage(): Promise<void> {
    const t = S.usage;
    this.Put(Text(t.intro, 15, Mist));
    const u = ((await this.call('usage')) ?? []) as Json[];
    if (u.length === 0) this.Put(Gap(Text(t.empty, 17, Mist), 0, 24));
    for (const x of u) {
      const unitsIn = num(x, 'unitsIn') ?? 0;
      this.Put(Row(String(x.provider), t.requests(n0(num(x, 'requests'))) + (unitsIn > 0 ? t.units(n0(unitsIn), n0(num(x, 'unitsOut'))) : ''),
        Text(str(x, 'provider') === 'local' ? t.here : t.online, 16, Mist)));
    }
    const s = await this.call('status');
    const lm = s?.localModel ?? {};
    const why = str(lm, 'suspended');
    this.Put(
      Head(t.now),
      Row(t.memory, null, Text(`${(num(s, 'memoryMb') ?? 0).toFixed(0)} MB`, 16, Mist)),
      Row(t.model, why != null ? t.paused(why) : null, Text(lm.running === true ? t.loaded : t.asleep, 16, Mist)),
    );
  }

  // ------------------------------------------------------------------ about

  private About(): void {
    const t = S.about;
    this.Put(
      Row(t.cockpit[0], t.cockpit[1], Text(t.version, 16, Mist)),
      Row(t.data[0], t.data[1], Do(t.openFolder, async () => { await this.call('data.open'); })),
      Row(t.accounts[0], t.accounts[1], Do(S.openGuide, () => this.guide('INTEGRATIONS.md'))),
      Row(t.security[0], t.security[1], Do(S.openGuide, () => this.guide('SECURITY.md'))),
      Row(t.licences[0], t.licences[1], Do(t.openList, () => this.guide('THIRD_PARTY_LICENSES.md'))),
    );
    this.Put(Gap(Text(t.fan, 15, Mist), 0, 24));
  }
}
