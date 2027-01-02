// Ported from App.cs, Acts.cs, Typing.cs and the App part of Hud.cs: the main loop, where things live, what
// happens when something is pressed, said or reported by the core, the type bar and the captions.
// One requestAnimationFrame loop draws everything; nothing is redrawn while nothing moves, so the last picture simply stays.
import { setCoreColour } from './theme/theme';
import { Inside } from './inside';
import { NX } from './features/strings';
import { answer } from './interact/calc';
import { effect, type Effect, wave } from './interact/effect';
import { eyeHue } from './theme/css';
import { Engine, Fx } from './engine/engine';
import { Words, Role, Type, Pad, loadFonts } from './engine/words';
import { Cue, Mo, Spring, Tone } from './engine/motion';
import { RING } from './cockpit/orb';
import { type V2, type V4, al, lerp4, mul, rotY, rotZ, scale, scale1, translation } from './engine/math';
import * as Forge from './engine/forge';
import { Oculus, State } from './cockpit/oculus';
import { Cockpit, Dock, VitalsPanel, CoresPanel, DrivesPanel, VoicePanel, LinksPanel } from './cockpit/hud';
import { Readings, type ReadingsSample } from './cockpit/readings';
import { machine, serve } from './features/machine';
import { Panel } from './panels/panel';
import { makePanel, hasKind, type KindContext } from './panels/registry';
import './panels/kinds';
import { demoResearch } from './panels/kinds/demo-research';
import { mark as dayMark } from './panels/kinds/scene';
import { LivePanel } from './panels/kinds/live';
import { WorldPanel } from './cockpit/world';
import type { Review } from './panels/kinds/review';
import type { Today } from './panels/kinds/today';
import { cleanWindow, cleanId, type Field } from './live/spec';
import { edit, editing, endEdit, pickFile } from './live/editor';
import { sketch } from './features/sketch';
import { Hub, fileSize, taskWhen, live as ask } from './live/hub';
import { noteNet } from './live/flow';
import { ChatWindow } from './chat/window';
import { CX } from './chat/strings';
import { powerOf } from './live/programs';
import { isAlarm, toTask, Tasks, type Task, sameDay } from './live/tasks';
import { todayFollowsTasks } from './live/today-follow';
import { Notices, type Notice } from './live/notices';
import { LX } from './live/strings';
import { Layouts, type Look } from './live/layouts';
import { demoKnowledge } from './panels/kinds/demo-knowledge';
import { demoGuide } from './panels/kinds/demo-guide';
import { demoSteps, DemoStepsRun, taskSeconds } from './panels/kinds/demo-steps';
import { demoAnswer } from './panels/kinds/demo-answer';
import { demoApproval } from './panels/kinds/demo-approval';
import { answerFromScene } from './panels/kinds/answer';
import { approvalFromAsk, actOnApproval, type Approval } from './panels/kinds/approval';
import type { Instrument } from './panels/kinds/instrument';
import type { GuidePanel } from './panels/kinds/guide';
import type { Scene } from './panels/kinds/scene';
import { WsBackend, type Backend } from './backend';
import type { Screens } from './backend/types';
import { S } from './strings';
import * as Sound from './sound';
import { PerfMeter } from './engine/perf';
import { Levels, Quality, levelOf } from './engine/quality';
import { Orb } from './interact/orb';
import { Timer, TimerPanel } from './panels/kinds/timer';
import { Pal, stepTheme } from './theme/theme';
import { wish, asked } from './interact/intent';
import { Bridge, coreState } from './bridge';
import { BX } from './bridge/strings';
import { PagePanel } from './panels/kinds/page';
import { actLook, litLook, lessMotion, holoCentre, Keys } from './prefs';
import { settingsStore } from './settings/store';
import * as A11y from './a11y';
import { setName } from './i18n';
import { Interact, IX, layoutFor, columnX, columnRoom, innerEdges, stackDial, type Layout, type Guide } from './interact';
import * as Live from './sound/live';

const LeftSide = ['vitals', 'cores', 'voice'], RightSide = ['today', 'drives', 'links', 'world'];
/** Windows that can be pinned to the desktop: the cockpit's own. */
const CanPin = ['vitals', 'cores', 'drives', 'voice', 'links', 'world', 'today', 'timer'];
/** The windows that only list what can be opened. */
const Lists = ['live:pages', 'live:nemesis'];
const Fixed = (id: string) => id === 'dock' || LeftSide.includes(id) || RightSide.includes(id);
const BarW = 640, BarPad = 24, BarLines = 4;
type Mark = { X: number; Y: number; W: number; H: number; L: string | null };

/** The wire uses camelCase (System.Text.Json web defaults); the ported Scene types use the C# names. */
function pascal(v: any): any {
  if (Array.isArray(v)) return v.map(pascal);
  if (v && typeof v === 'object' && !(v instanceof Date)) { const o: any = {}; for (const [k, x] of Object.entries(v)) o[k === 'type' ? k : k[0].toUpperCase() + k.slice(1)] = pascal(x); return o; }
  return v;
}

export interface AppOptions { quietStart?: boolean; rest?: boolean; mute?: boolean; openSettings?: (section?: string) => void }

export class App {
  // ---- the stage ----
  private e!: Engine; private t!: Words; private eye!: Oculus; private pit!: Cockpit; ctx!: KindContext;
  private w = 1920; private h = 1080; /** Where the taskbar begins. */ private areaBottom = 1080; private k = 1; private dpr = 1;
  private panels: Panel[] = []; private kept = new Map<string, V2 & { /** how wide the screen was then */ w?: number }>(); /** where the moved cards of the side columns stand now */ private docked = new Map<string, V2>();
  private still = false; private hidden = false; private mic = false; private wakeOn = false; private online = false; private greeted = false; private levelDemo = false; private preview = false;
  private _now = 0; private speakTill = 0; private exitAt = 0; private askBy = 0; private stepsRun: DemoStepsRun | null = null;
  private heard = ''; private said = ''; private step = ''; private capAge = 0; private capTill = 0; private levelTo = 0; private histT = 0;
  private cap = new Spring(0, 9, 1); private micDot = new Spring(0, 9, 1);
  private waiting: any = null;
  // ---- the cockpit ----
  private read = new Readings(); private hud = false; private links: [string, string][] = []; private hudSince = 0;
  // ---- typing ----
  private typing = false; private typed = ''; private typedAt = 0; private bar = new Spring(0, 13, 1); private told = -2; private typeKey = 'Ctrl+Alt+Space';
  private past: string[] = []; private hist = 0; private typer: HTMLTextAreaElement;
  // ---- the pointer and the frame round what the cockpit works on ----
  private gaze: V2 | null = null; private cursor: V2 | null = null; private cursorTo: V2 | null = null; private cursorFrom: V2 = { x: 0, y: 0 }; private cursorT = 0; private press = -1; private markAge = 0; private mark: Mark | null = null;
  private held = false; private rested = false; private heldAt = 0; private leaveAt = 0; private wheelAge = 0; private wheel = 0; private markKind = 'box'; private guiding = false;
  // ---- the mouse ----
  private mouse: V2 = { x: -1, y: -1 }; private grabbed: string | null = null; private through = true; private overId: string | null = null;
  // ---- the loop ----
  private last = 0; private slept = true; private nextWake = 0; private frames: number[] = [];
  /** The frame-time meter (Ctrl+Alt+F or ?fps); window.cockpitPerf hands its numbers to the benchmark. */
  readonly perf = new PerfMeter();
  /** Always the screen's own full resolution. (?autores lets a slow computer trade sharpness for frames.) */
  private quality = new Quality(); private cw = 1920; private ch = 1080;
  /** The loop only asks for frames while something moves; asleep it waits on a timer, hidden it waits for nothing. */
  private raf = 0; private timer = 0; private paused = false; private lastTs = -1;
  /** How much it draws and how often, in use and at rest (nobody works, speaks or touches it): the "Visual quality" setting. Drawing every
   *  display frame at rest kept a small PC's processor nearly half busy for nothing. ?fullrate turns the saving off. */
  private level = Levels.cinematic;
  private Level() { const q = levelOf(settingsStore.get('n.iface.quality')); this.level = Levels[q]; this.e.Bloom = this.level.bloom; this.eye.Orb.Quality = q; }
  /** On battery, or nobody has touched it for two minutes: the living lines rest and the rate halves. */
  private get Saving() { return !this.fullRate && (this.read.Battery >= 0 && !this.read.Charging || performance.now() - this.inputAt > 120_000); }
  private calm = false; private quiet = false; private least = 0; private halved = false; private fullRate = false; private inputAt = 0;
  // ---- how it feels to use (src/interact): palette, tooltips, keyboard focus, snapping, toasts, and the layout for this screen ----
  private ix!: Interact; private L: Layout = layoutFor(1920, 1080); private dragRaw: V2 = { x: 0, y: 0 }; private guide: Guide | null = null;

  constructor(private canvas: HTMLCanvasElement, private backend: Backend, private opt: AppOptions = {}) {
    this.typer = document.getElementById('typer') as HTMLTextAreaElement;
  }

  // ---- the resting eye: it can be pressed, dragged to any edge, and asked for its menu ----
  private orb!: Orb; private orbAt: { x: number; y: number } | null = null; private orbOver = false; private orbHeld: { x: number; y: number; moved: boolean } | null = null; private glanceTimer = 0;
  /** The window opened from Controls in the cockpit: when it closes, Controls comes back. */
  private fromControls = ''; private pins = new Set<string>(); private orbNear = false; private timerOf = new Timer();

  async start() {
    // The shaders compile while the fonts load; neither holds the page.
    const engine = new Engine(this.canvas); await Promise.all([loadFonts(), engine.ready()]);
    this.e = engine; this.t = new Words(this.e);
    this.ctx = { E: this.e, T: this.t, lit: (id: string) => this.Lit(id), sounds: () => Sound.cueNames(), windows: () => this.Windows, narrow: () => this.L.mode !== 'normal' };
    this.still = lessMotion(); if (this.opt.mute) Sound.setMuted(true);
    const ty = Number(settingsStore.get('ui.type', Inside ? '3' : '0')); if (Inside ? ty >= 0 && ty <= 3 : ty === 1 || ty === 2) this.t.Type = ty as Type;
    this.eye = new Oculus(this.e); this.eye.Still = this.still; this.eye.Holo = holoCentre(); this.Level(); settingsStore.subscribe(k => { if (k === 'n.iface.quality') { this.Level(); this.wake(); } }); settingsStore.subscribe(() => { const on = holoCentre(); if (on !== this.eye.Holo) { this.eye.Holo = on; this.wake(); } }); this.eye.Reached = s => this.Reached(s); this.pit = new Cockpit(this.e, this.t); this.pit.Dim = settingsStore.get('ui.visor', 'true') !== 'false';
    this.ix = new Interact({
      panels: () => this.panels, k: () => this.k, act: (f, id) => { const r = this.Act(f, id); this.wake(); return r; }, openSettings: s => this.opt.openSettings?.(s), protocols: () => this.hub.future?.protocols ?? [], records: () => [...(this.hub.programs ?? []).map(p => ({ id: 'program:' + p.id, group: Hub.Name('programs'), title: p.name, words: `open ${p.words}`, run: () => void this.hub.launch(p.id) })), ...(this.hub.future?.records ?? []), ...this.tasks.list.filter(t => !t.done).map(t => ({ id: 'task:' + t.id, group: NX.f.w_tasks, title: t.title, words: '', run: () => { this.Act('palette', 'open.live:tasks'); this.wake(); } }))], sounds: () => Sound.cueNames(),
      windows: () => this.Windows, lit: id => this.Lit(id),
      offers: () => ({ pages: this.bridge.pages, actions: this.bridge.actions, modes: this.bridge.voice.modes }), typeKey: () => this.typeKey, wake: () => this.wake(), can: q => !this.online && !!(machine(q) || toTask(q) || powerOf(q)), hear: q => this.Request(q), ring: () => { if (!this.still) this.eye.Orb.Pulse = true; this.wake(); }, deepName: () => this.e.Original ? S.dock.deepFocus : S.dock.deepLook,
      modal: open => { if (open) { window.cockpit?.setClickThrough(false); this.through = false; window.cockpit?.focus(true); } else { window.cockpit?.focus(false); } },
    });
    this.hub = new Hub({ offers: () => this.offers,
      settings: page => this.opt.openSettings?.(page),
      alert: (title, text, act) => { this.notices.add({ title, text, tone: 'warn', act }, 'local'); if (this.notices.quiet()) return; Sound.play('warning', .8); this.ix.toast(`${title}: ${text}`.slice(0, 180), 'warn', 9); if (window.cockpit && document.hidden) window.cockpit.show?.(); this.wake(); },
      open: s => { this.OpenLive(s, 'local'); }, patch: (id, d) => this.PatchLive(id, d), isOpen: id => { const p = this.Of('live:' + id); return !!p && p.Leaving < 0; }, asleep: () => this.paused || this.hidden,
      readings: () => this.getReadings(), tasks: this.tasks, addTask: () => this.TypeLine('task'), notices: this.notices, layouts: this.layouts, look: () => this.Look, use: l => this.UseLook(l), act: id => { this.Act('layouts', id); }, lit: id => this.Lit(id), toast: (t, tone, acts) => this.ix.toast(t, tone, Math.max(acts ? 7 : 4, t.length / 14), acts),
      link: () => { const b = this.backend; return !(b instanceof WsBackend) ? 'none' : this.online ? 'online' : b.refused ? 'refused' : 'waiting'; },
      asks: () => this.asks.map(a => ({ id: a.Key, title: a.Ask })), askAgain: id => { const i = this.asks.findIndex(a => a.Key === id); if (i > 0) this.asks.unshift(...this.asks.splice(i, 1)); this.NextAsk(true); },
      everything: () => this.bridge.spec(this.everything), tab: t => { this.everything = t; }, page: id => this.OpenPage(id), run: id => { this.bridge.run(id); }, mode: id => { this.bridge.mode(id); },
      noticeAct: (id, act) => { const n = this.notices.list.find(x => x.id === id); if (n) this.NoticeAct(n, act); },
      noticed: id => { const n = this.notices.list.find(x => x.id === id); if (!n) return; this.notices.read(id); if (n.from === 'core') { if (this.online) void this.Send('notice.act', { id: n.id.slice(5) }); } else if (n.act.startsWith('file:')) this.hub.openFile(n.act.slice(5)); else if (n.act) this.Act('notice', n.act); },
    });
    this.chat = new ChatWindow({
      kept: () => this.bridge.chats && this.online,
      backend: this.backend, online: () => this.online, still: () => this.still, toast: (t, tone) => this.ix.toast(t, tone ?? 'info', 5), sound: n => Sound.play(n, .6), local: t => this.Local(t), own: t => this.hub.future?.said(t, false, true) || null, changed: () => { this.Arrange(); this.Home(); this.wake(); }, place: () => this.ChatPlace(),
      busy: on => { const e = this.eye; if (on) { if (e.State === State.Ambient) { e.Set(State.Thinking); this.chatThinks = true; } } else if (this.chatThinks) { this.chatThinks = false; if (e.State === State.Thinking && !e.Deep) e.Set(State.Ambient); } this.Home(); this.wake(); },
    });
    this.drops();
    window.cockpit?.onTold?.(n => this.Told(n)); this.notices.Changed = () => { this.hub.refresh('notices'); this.wake(); };
    this.tasks.Changed = () => { this.hub.refresh('tasks'); const day = this.Of('today') as Today | null; if (todayFollowsTasks({ open: (day?.Leaving ?? 0) < 0, own: day?.Own === true, live: this.live, online: this.online })) this.OpenToday(); this.wake(); };
    this.orb = new Orb({
      at: () => ({ x: this.eye.X.V * this.k, y: this.eye.Y.V * this.k, r: this.eye.R.V * this.k }), act: id => { this.Act('orb', id); this.wake(); }, lit: id => this.Lit(id), still: () => this.still,
      glance: async () => { const x = await this.getReadings(); return x && { cpu: x.cpu, ram: x.ram }; }, timer: () => this.timerOf.On ? Timer.text(this.timerOf.Left) : null,
    });
    try { for (const id of JSON.parse(localStorage.getItem('cockpit.pins') ?? '[]')) if (CanPin.includes(id) || typeof id === 'string' && id.startsWith('live:') && Hub.Ids.includes(id.slice(5))) this.pins.add(id); const o = JSON.parse(localStorage.getItem('cockpit.orb') ?? 'null'); if (o && Number.isFinite(o.x) && Number.isFinite(o.y)) this.orbAt = o; } catch { /* the usual places */ }
    await this.measure(); this.watchPixels(); addEventListener('resize', () => void this.Settle()); window.cockpit?.onScreen?.(s => this.Screen(s)); void window.cockpit?.followScreen?.().then(s => this.Screen(s));
    this.Home(true); this.Load(); this.input(); this.typingInput();
    this.backend.onStatus(on => { if (on) { void this.Hello(); return; } if (this.online) this.ix.toast(IX.toast.offline, 'warn'); this.online = false; this.home = null; this.tasks.far(null); this.bridge.gone(); this.eye.Core = null; { const g = this.Of('page') as PagePanel | null; if (g) { g.Say = BX.offline; g.Bad = false; this.pageTold = this.pageAt = ''; } for (const a of [...this.asks]) this.Settled(a.Key, 'gone'); this.offers = []; for (const p of this.panels) if (p instanceof LivePanel && p.Owner === 'core') p.Stale = true; this.mic = false; this.eye.Set(State.Ambient); this.held = false; this.eye.Relax(); this.Home(); } this.wake(); });
    this.backend.on('*', ((n: string, d: any) => { this.Event(n, d ?? {}); this.wake(); }) as any);
    this.backend.connect();
    window.cockpit?.onSeat?.(at => { const p = this.Of('page') as PagePanel | null; if (p && p.Leaving < 0) { p.Seat = { x: at.x / this.k, y: at.y / this.k }; this.Arrange(); this.wake(); } });
    window.cockpit?.onHotkey(what => { this.Act('keys', what); this.wake(); });
    void window.cockpit?.typeKey().then(k => { this.typeKey = k; });
    this.senses();
    if (this.opt.quietStart) { this.greeted = true; this.eye.Boot(null); this.eye.Skip(); } else this.Boot();
    (window as any).cockpitAct = (cmd: string) => { const r = cmd === 'report' ? this.Report() : this.Act('command', cmd); this.wake(); return r; };
    const q = new URLSearchParams(location.search); this.quality.locked = !q.has('autores'); this.fullRate = q.has('fullrate');
    // GPU times steer the quality steps; the queries cost a few microseconds a frame.
    this.perf.onTiming = on => { this.e.Timing = on; }; this.perf.timing(!this.quality.locked); if (q.has('fps')) this.perf.toggle(true); (window as any).cockpitPerf = this.perf;
    document.addEventListener('visibilitychange', () => this.visibility());
    // hidden, no frames run: the timer still has to ring, and bring the overlay back
    window.setInterval(() => { const up = this.paused ? this.timerOf.rang() : 0; if (up) this.TimeUp(up); this.Remind(); this.AsksDue(); }, 1000);
    this.last = performance.now() / 1000; this.kick(); this.Glances();
  }

  private Settle() { return this.measure().then(() => { this.Fit(); this.Flow(); this.Arrange(); this.Home(); this.Regrow(); this.chat.stand(); this.Rects(); }); }
  /** Going over to another monitor: out of sight there, measured anew (its taskbar may stand elsewhere), and back in sight here. */
  private screens = { screens: 1, follow: false }; private busyTold = false;
  private Screen(s: Screens) {
    this.screens = s; const b = document.body.style; b.transition = this.still ? 'none' : `opacity ${s.what === 'leave' ? 140 : 240}ms ease-out`;
    if (s.what === 'leave') b.opacity = '0'; else if (s.what === 'arrive') void this.Settle().finally(() => { b.opacity = '1'; this.wake(); }); this.wake();
  }
  /** While anything of it is in use it stays on its monitor. */
  private TellBusy() {
    const on = this.hud || this.typing || !!this.grabbed || !!this.orbHeld || this.ix.palette.isOpen || this.chat.Shown || sketch.isOpen || this.panels.some(p => p.Leaving < 0 && !p.Pinned);
    if (on !== this.busyTold) { this.busyTold = on; window.cockpit?.busy?.(on); }
  }

  /** The stage is 1920 x 1080 design pixels scaled to the window, like the cockpit's 1080-line design units. */
  private async measure() {
    const cw = innerWidth, ch = innerHeight; this.cw = cw; this.ch = ch; this.dpr = devicePixelRatio || 1; this.L = layoutFor(cw, ch); this.k = (this.L.k || 1) * this.zoom; this.ix?.scale(this.k); this.t.setScale(this.k * this.dpr);
    this.w = cw / this.k; this.h = ch / this.k;
    let wb = ch; try { const wa = await window.cockpit?.workArea(); if (wa) wb = Math.min(ch, wa.y + wa.height); } catch { /* the whole window */ }
    this.areaBottom = wb / this.k;
    this.pixels(); this.wake();
  }
  /** The canvas's exact size in device pixels (125 %, 150 % scaling round differently from width x ratio), so it is never resampled. */
  private devPx: [number, number] | null = null;
  private watchPixels() {
    try {
      new ResizeObserver(es => { const b = es[es.length - 1]?.devicePixelContentBoxSize?.[0]; if (!b) return; const px: [number, number] = [Math.round(b.inlineSize), Math.round(b.blockSize)]; if (this.devPx && px[0] === this.devPx[0] && px[1] === this.devPx[1]) return; this.devPx = px; void this.measure(); }).observe(this.canvas, { box: 'device-pixel-content-box' });
    } catch { /* older engines: width x ratio */ }
  }

  // ---- looks and reach (src/prefs.ts): main.ts calls these when the owner's choices change ----
  private zoom = 1;
  /** Wakes the sleeping loop, for example when the colours start a cross-fade. */
  /** Another colour was chosen: it runs out from the orb over the cockpit. */
  Recoloured() { if (this.hud && !this.hidden && !this.still) { wave(this.eye.X.V * this.k, this.eye.Y.V * this.k); this.eye.Orb.Pulse = true; } }
  Poke() { this.wake(); }
  /** Lays every open window out again: the language or the words' sizes changed. */
  Restyle() {
    if (!this.e) return; for (const p of [...this.panels]) p.Build(); this.hub.restyle(); this.chat.restyle(); if ((this.Of('today') as Today | null)?.Own && this.Of('today')!.Leaving < 0) this.OpenToday();
    // sample windows are opened again in the new language (real contents come from the core and stay as they are)
    if (!(this.live && this.online)) for (const p of [...this.panels]) if (p.Demo && p.Leaving < 0 && ['knowledge', 'research', 'answer', 'approval', 'guide'].includes(p.Kind)) this.Demo(p.Kind);
    this.Flow(); this.Rects(); this.Home(); this.wake();
  }
  /** Less motion: movement becomes fades and the eye holds still. */
  SetStill(on: boolean) { if (!this.eye) { this.still = on; return; } this.still = on; this.eye.Still = this.pit.Still = on; Sound.setStill(on); for (const x of this.panels) x.Still = on; if (on) this.pit.Into.Jump(this.pit.Into.To); this.wake(); }
  /** Text size: the whole stage is drawn larger (1, 1.15, 1.3), so words grow with the windows that hold them and nothing is cut. */
  SetZoom(z: number) { z = Math.min(1.3, Math.max(1, z)); if (z === this.zoom) return; this.zoom = z; if (this.e) void this.measure().then(() => { this.Flow(); this.Home(); for (const p of this.panels) if (p.Leaving < 0 && (p.Id === 'dock' || !(this.hud && Fixed(p.Id)))) { const a = this.Slot(p); p.X.To = a.x; p.Y.To = a.y; } this.Regrow(); this.wake(); }); }

  /** Fits the parts that change with the screen's shape: the dock's size, the chips, where the toast line stands. */
  private Fit() {
    const d = this.Of('dock') as Dock | null; if (d) { if (d.Compact !== this.L.compactDock) { d.Compact = this.L.compactDock; d.Build(); } const a = this.Slot(d); d.X.Jump(a.x); d.Y.Jump(a.y); }
    const v = this.Of('vitals') as VitalsPanel | null; if (v && v.Tall !== (this.L.mode === 'normal')) { v.Tall = this.L.mode === 'normal'; v.Build(); }
    const g = this.Of('world') as WorldPanel | null; if (g && g.Small !== this.LowWorld(g.Col || 440)) { g.Small = !g.Small; g.Build(); }
    const c = this.Of('review'); if (c && c.Leaving < 0) { c.Build(); const a = this.Slot(c); c.X.To = a.x; c.Y.To = a.y; }   // Controls is narrower on small screens, also when it was already open
    this.pit.Narrow = this.w < 1300; const fl = this.bridge.flags.list.length > 0, y0 = this.hud ? (this.pit.Narrow ? 176 : 132) : 24; this.ix.toastAt(this.hud ? y0 - 48 : y0 + (fl ? 34 : 0)); this.Flags();
  }
  /** The signs under the clock; under the page where its frame reaches up to the clock. */
  private Flags() { this.bridge.flags.place(this.hud ? this.PageOpen && window.cockpit?.onSeat ? this.Bottom - 278 : this.pit.Narrow ? 176 : 132 : 10, this.hud ? 560 : 900); }
  // ---- positions the owner chose, kept between runs ----
  private Load() { try { const s = localStorage.getItem('cockpit.spatial'); if (s) for (const [k, v] of Object.entries(JSON.parse(s) as Record<string, [number, number, number?]>)) this.kept.set(k, { x: v[0], y: v[1], w: v[2] }); } catch (e) { console.warn('positions', e); } }
  private Save() { try { const o: Record<string, number[]> = {}; for (const [k, v] of this.kept) o[k] = v.w ? [v.x, v.y, v.w] : [v.x, v.y]; localStorage.setItem('cockpit.spatial', JSON.stringify(o)); } catch (e) { console.warn('positions', e); } }

  private async Hello() {
    try {
      const r = await this.backend.send('hello', { role: 'shell', token: App.Token(), pid: 0, first: false, windows: [] }); this.online = true; if (typeof r?.name === 'string') setName(r.name); this.classic = r?.classic === true; this.bridge.hello(r); this.Gate(r?.gate); { const g = this.Of('page') as PagePanel | null; if (g && g.Leaving < 0) this.OpenPage(g.Page, g.Title); } if (this.backend instanceof WsBackend) this.backend.refused = false; this.ix.toast(IX.toast.online, 'good'); this.wake();
      for (const p of this.panels) if (p instanceof LivePanel && p.Owner === 'core' && p.Leaving < 0) void this.Send('window.want', { window: p.Spec.id });
      const set = await this.backend.send('settings').catch(() => ({}));
      if (r?.mute === true) Sound.setMuted(true); this.wakeOn = App.Flag(set, 'voice.wake'); this.e.Original = r?.eye === 'original';
      if (r?.deepLook === true && !this.held) { this.held = true; this.heldAt = this._now - 60; this.eye.Deepen(null); this.Home(); }
      this.told = -2; this.TellPanels(); void this.Links(); console.info(`core connected, wake word ${this.wakeOn ? 'on' : 'off'}`);
    } catch (e) { console.warn('hello', e); const b = this.backend; if (b instanceof WsBackend && /wrong token/.test(String(e))) { if (!b.refused) this.ix.toast(IX.toast.refused, 'warn', 8); b.refused = true; } }
  }
  /** The word a local core asks for before it answers (localStorage "cockpit.backend.token"), so no other program can pose as the cockpit. */
  private static Token() { if (window.cockpit?.link) return window.cockpit.link.token; try { return localStorage.getItem('cockpit.backend.token') ?? ''; } catch { return ''; } }
  private static Flag(s: any, key: string) {
    const t = (v: unknown) => ['true', '1', 'on'].includes(String(v).toLowerCase());
    if (Array.isArray(s)) { for (const x of s) if (x?.key === key) return t(x.value); return false; }
    if (s && typeof s === 'object') return key in s && t(s[key]); return false;
  }
  private Send(m: string, a?: unknown) { return this.backend.send(m, a).catch(e => console.warn(m, e)); }

  // ---- real readings: Electron's preload, or the dev server's /__readings, or nothing (never invented) ----
  private async getReadings(): Promise<ReadingsSample | null> {
    if (window.cockpit) return window.cockpit.readings();
    try { const r = await fetch('./__readings'); if (r.ok && (r.headers.get('content-type') ?? '').includes('json')) return await r.json(); } catch { /* no readings in a plain browser */ }
    return null;
  }
  /** A stick or a disk was put in or taken out since the last look. */
  private Drove(now: ReadingsSample['drives']) {
    const was = this.read.Drives; if (!was.length || !now.length || was === now) return; const id = (d: { Letter: string; Path?: string }) => d.Path ?? d.Letter;
    for (const d of now) if (!was.some(o => id(o) === id(d))) { Sound.play('done', .6); this.ix.toast(`${LX.driveIn}: ${d.Letter}, ${LX.free(Readings.Size(d.Total - d.Used))}`, 'good', 9, [[LX.here, () => this.hub.go('files', d.Path ?? `${d.Letter}:\\`)]]); }
    for (const d of was) if (!now.some(o => id(o) === id(d))) { Sound.play('tick', .6); this.ix.toast(`${LX.driveOut}: ${d.Letter}`, 'info', 5); }
  }
  private fast = -9e9;
  private senses() {
    const fill = (x: ReadingsSample) => { const r = this.read; r.Cpu = x.cpu; r.Ram = x.ram; r.Gpu = x.gpu; r.Heat = x.heat; if (x.cores.length && performance.now() - this.fast > 1500) r.Cores = x.cores; this.Drove(x.drives); r.Drives = x.drives; r.Down = x.down; r.Up = x.up; noteNet(x.down, x.up, x.cpu, x.ram); r.Battery = x.battery; r.Charging = x.charging; r.Beat++; Live.setLoad(x); };
    // The cockpit's readings every .9 s (Hud.cs), the System instrument every 1.35 s (Acts.cs).
    const hud = async () => { const pinned = !this.hud && this.panels.some(p => p.Pinned && p.Leaving < 0); try { if ((this.hud || pinned) && !this.hidden && !document.hidden) { const x = await this.getReadings(); if (x) { fill(x); this.wake(); } } } catch (e) { console.warn('senses', e); } setTimeout(hud, pinned ? 2000 : 900); };
    const sys = async () => { try { const p = this.Of('system') as Instrument | null; if (p && p.Leaving < 0) { const x = await this.getReadings(); if (x) { p.Feed(x); this.wake(); } } } catch (e) { console.warn('senses', e); } setTimeout(sys, 1350); };
    // The core chart moves with the processor itself: three looks a second, only while it stands in the cockpit.
    const cores = async () => { const p = this.Of('cores'); let seen = false; if (this.hud && p && p.Leaving < 0 && !this.hidden && !document.hidden && !this.still) { const x = await ask('cores'); if (Array.isArray(x) && x.length) { this.fast = performance.now(); this.read.Cores = x; seen = true; this.wake(); } } setTimeout(cores, seen ? 320 : 900); };
    setTimeout(hud, 450); setTimeout(cores, 900); setTimeout(sys, 1350); this.backdrop();
  }
  /** The glass grows denser over a bright or busy desktop (App.cs Senses with Sense.cs Backdrop). Electron only, and rarely:
   *  every 2.4 s while something stands on screen, read in the main process. In a browser the glass keeps its default. */
  private backdrop() {
    const see = window.cockpit?.backdrop; if (!see) return; const k = () => this.k, Lu = (l: number) => Mo.Sat((l - .18) / .55);
    const look = async () => {
      try {
        const ps = this.hidden ? [] : this.panels.filter(p => p.Leaving < 0 && p.Age >= 0);
        if (ps.length > 0) {
          const r: [number, number, number, number][] = ps.map(p => [p.X.V * k(), p.Y.V * k(), p.W * k(), p.H * k()]); if (this.hud) r.push([60 * k(), 60 * k(), (this.w - 120) * k(), (this.workBottom - 120) * k()]);
          const l = await see(r); if (l && l.length === r.length) { ps.forEach((p, i) => { p.Luma = Lu(l[i]); }); if (this.hud && !this.pit.Dim) this.pit.Luma = Lu(l[ps.length]); this.wake(); }
        }
      } catch (e) { console.warn('backdrop', e); }
      setTimeout(look, 2400);
    };
    setTimeout(look, 1200);
  }

  // ---- the loop ----
  private wake() { this.nextWake = 0; this.least = Math.min(this.least, this.level.busy); this.kick(); }
  /** Asks for a frame now, unless one is already coming or the window is hidden. */
  private kick() { if (this.raf === 0 && !this.paused && this.e) { if (this.timer) { clearTimeout(this.timer); this.timer = 0; } this.raf = requestAnimationFrame(this.frame); } }
  /** After a frame: the next one at once while things move, otherwise a timer until the next planned look. */
  private schedule(t: number) {
    if (this.paused || this.raf !== 0) return;
    // Between two pictures at rest it sleeps too: asked for and let go, every display frame (100 a second on some screens) costs the whole browser work.
    const ms = (this.slept ? this.nextWake - t : this.least - (t - this.last)) * 1000; if (!this.slept && ms >= 24) this.halved = true;
    if (ms < 24) this.raf = requestAnimationFrame(this.frame); else this.timer = window.setTimeout(() => { this.timer = 0; this.kick(); }, ms - (this.slept ? 12 : 4));
  }
  /** A hidden window draws nothing and asks for nothing; back in view it carries on from where it was. */
  private visibility() {
    const hide = document.visibilityState === 'hidden'; if (hide === this.paused) return; this.paused = hide;
    if (hide) { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; if (this.timer) clearTimeout(this.timer); this.timer = 0; this.perf.mode = 'hidden'; }
    else { this.last = performance.now() / 1000; this.wake(); }
  }
  /** The drawing buffer: the window's device pixels times the quality step. */
  private pixels() {
    const q = this.quality.scale; const [pw, ph] = this.devPx ?? [Math.round(this.cw * this.dpr), Math.round(this.ch * this.dpr)];
    // The orb alone needs a small square of the screen, not 65 MB for all of it. The page places it unscaled (object-fit), so
    // shortcut: only where a page pixel is a device pixel, use a moved canvas when a scaled screen needs it too.
    const eye = this.eye, r = Math.max(150, (eye?.R.V ?? 0) * 5) * this.k, x = Math.round((eye?.X.V ?? 0) * this.k - r), y = Math.round((eye?.Y.V ?? 0) * this.k - r), side = Math.round(r * 2), cut = this.tight && q === 1 && pw === this.cw && ph === this.ch;
    this.canvas.style.objectFit = cut ? 'none' : ''; this.canvas.style.objectPosition = cut ? `${x}px ${y}px` : '';
    this.e.resize(this.w, this.h, Math.max(1, Math.round(pw * q)), Math.max(1, Math.round(ph * q)), cut ? [x, y, side, side] : undefined); this.perf.scale = q;
  }
  /** Only the small orb has been there for a few seconds. */
  private tight = false; private lone = 0;
  private Tighten(t: number) {
    if (!this.calm || this.hud || this.panels.length > 0 || this.cap.V > .01 || this.bar.V > .01 || t * 1000 - this.inputAt < 1500) this.lone = t; const on = t - this.lone > 4;
    if (on !== this.tight) { this.tight = on; this.pixels(); }
  }
  private frame = (ts: number) => {
    this.raf = 0; const t = ts / 1000;
    if (ts === this.lastTs) { this.schedule(t); return; } this.lastTs = ts;   // never two pictures for one display frame
    if (this.slept && t < this.nextWake) { this.schedule(t); return; }
    // Display frames are let go until the least time has gone by (.025: one at 60 Hz, two at 100 Hz), and the next one is drawn with the time of all.
    if (t - this.last < this.least) { this.halved = true; this.raf = requestAnimationFrame(this.frame); return; }
    this.perf.begin(); const joined = !this.slept, halved = this.halved; this.halved = false;
    const gap = Math.max(0, t - this.last); this.last = t; if (!this.slept && this.frames.length < 60000) this.frames.push(gap * 1000);
    const dt = this.slept ? .010 : Math.min(gap, .05); this._now += this.slept ? gap : dt;
    const moving = this.Step(dt);
    if (this.hidden) { this.e.Begin(); this.e.End(); this.slept = true; this.nextWake = t + 3600; this.perf.mode = 'asleep'; this.perf.end(gap * 1000, joined, this.e.Draws); this.schedule(t); return; }
    this.Tighten(t); this.Picture(); this.e.End(); this.TellPage(); this.TellBusy();
    if (!moving) { this.slept = true; this.nextWake = t + (this.askBy > 0 || this.panels.some(p => p.Until < Number.MAX_VALUE) || this.capTill > 0 ? .25 : this.timerOf.Running ? Math.min(1, this.timerOf.Left % 1000 / 1000 + .02) : this.hud ? 1 : 5); } else this.slept = false;
    this.perf.end(gap * 1000, joined, this.e.Draws, halved); if (this.e.Timing) this.perf.gpu(this.e.GpuScene, this.e.GpuPost);
    if (this.quality.frame(gap * 1000, joined && !halved, this.e.Timing ? this.e.GpuScene + this.e.GpuPost : 0, ts)) { this.pixels(); this.perf.changes++; }
    const rest = this.quiet && performance.now() - this.inputAt > 1500, l = this.level;
    this.least = !moving || this.fullRate ? 0 : !rest ? l.busy : this.Saving ? l.saving : l.rest;
    this.perf.mode = this.slept ? 'asleep' : this.least > 0 || halved ? 'half' : 'full';
    this.schedule(t);
  };

  private Step(dt: number): boolean {
    const e = this.e, eye = this.eye; e.Time = this._now % 1000; const eyeM = eye.Step(dt); eyeHue(e.Crimson < .5 ? '' : e.Original ? 'gold' : 'red'); let m = false;
    if (eye.State === State.Listening || eye.State === State.Speaking) {
      const n = this._now;
      if (this.levelDemo) this.levelTo = Math.max(0, .42 + .40 * Math.sin(n * 9.1) * Math.sin(n * 2.3 + 1) + .22 * Math.sin(n * 23)) * (Math.sin(n * 1.7) > -.75 ? 1 : .05); else this.levelTo *= Math.exp(-dt * 5);
      eye.Level += (this.levelTo - eye.Level) * Math.min(1, dt * 22); this.histT += dt; while (this.histT > .022) { this.histT -= .022; e.Levels.copyWithin(1, 0, 95); e.Levels[0] = eye.Level; } m = true;
    } else if (eye.Level > 0) { eye.Level = 0; e.Levels.fill(0); }
    for (let i = this.panels.length - 1; i >= 0; i--) {
      const p = this.panels[i]; p.Origin.x = eye.X.V; p.Origin.y = eye.Y.V; m = p.Step(dt) || m; if (this.called.has(p.Id) && (p.Hover || eye.State !== State.Ambient || p.Pinned)) p.Until = p.Pinned ? Number.MAX_VALUE : Math.max(p.Until, this._now + 12); if (this._now > p.Until && !p.Hover && !p.Held && !p.Kept && p.Leaving < 0) { p.Dismiss(); m = true; }
      if (p.Gone) { this.called.delete(p.Id); if (p instanceof WorldPanel) p.Free();
        this.panels.splice(i, 1); if (this.online && p instanceof LivePanel && p.Owner === 'core' && !this.Of(p.Id)) void this.Send('window.shut', { window: p.Spec.id }); if (this.hud && !Fixed(p.Id) && !this.Of(p.Id)) { if (p.Id === 'review' && this.aside.length) this.Aside(); else if (this.fromControls && p.Id !== 'review' && !this.Reading) { this.fromControls = ''; this.OpenReview(); } }
        this.Arrange(); this.Rects(); this.Home(); m = true;
      }
    }
    this.bar.Step(dt); m = m || !this.bar.Still; this.StepHud(dt); m = m || !this.pit.Into.Still;
    { const h = this.e.Hand, m = this.mouse, on = m.x >= 0 && this.hud; if (on && h.k < .02) { h.x = m.x; h.y = m.y; } const f = this.still ? 1 : 1 - Math.exp(-dt * 14); if (on) { h.x += (m.x - h.x) * f; h.y += (m.y - h.y) * f; } h.k += ((on ? 1 : 0) - h.k) * (this.still ? 1 : 1 - Math.exp(-dt * 6)); }   // the light in the owner's hand
    if (this.gaze == null && (eye.Hud || eye.State !== State.Ambient || eye.Deep && !eye.Parked) && this.mouse.x >= 0) eye.Look((this.mouse.x - eye.X.V) / 620, (this.mouse.y - eye.Y.V) / 420);
    this.cap.Step(dt); this.micDot.To = this.mic ? 1 : 0; this.micDot.Step(dt); this.capAge += dt; m = m || !this.cap.Still || !this.micDot.Still || this.cap.To > 0 && this.capAge < 1.2;
    if (this.capTill > 0 && this._now > this.capTill) { this.capTill = 0; this.cap.To = 0; this.Home(); m = true; }
    if (this.speakTill > 0 && this._now > this.speakTill) { this.speakTill = 0; this.levelDemo = false; eye.Set(State.Ambient); this.cap.To = 0; this.Home(); m = true; }
    if (this.askBy > 0 && (this.online || this._now > this.askBy)) { this.askBy = 0; m = true; if (this.online) this.Demo('today'); else { this.said = S.coreDidntStart; this.step = ''; this.cap.To = 1; this.capAge = 0; this.capTill = this._now + 10; Sound.play('warning'); this.Home(); } }
    if (this.exitAt > 0) { m = true; if (this._now > this.exitAt) { this.exitAt = Number.MAX_VALUE; window.cockpit?.quit(); } }
    const up = this.timerOf.rang(); if (up) { this.TimeUp(up); m = true; }
    m = stepTheme(dt) || m;
    this.LiveSound();
    const task = this.StepTask(dt); this.quiet = !task && eye.Idling; this.calm = eyeM && !m && this.quiet && this.pit.Alive.V < .02;
    return task || m || eyeM;
  }

  // ---- the living sound bed (src/sound/live): follows the eye's state, the voice level and whether a task runs ----
  private LiveSound() {
    const eye = this.eye, st = eye.State;
    Live.setState(this.hidden || eye.Booting || this.exitAt > 0 ? 'off' : this.Resting || eye.Parked ? 'rest' : eye.Deep ? 'deep'
      : st === State.Speaking ? 'speaking' : st === State.Listening ? 'listening' : st === State.Thinking ? 'thinking' : this.hud ? 'ambient' : 'off');
    const busy = st === State.Thinking && (this.stepsRun != null || (this.Of('steps') as { State?: string } | null)?.State === 'working'); Live.setBusy(busy); eye.Jobs = Math.max(busy ? 1 : 0, this.bridge.jobs); eye.Memories = this.bridge.memories; eye.Asking = this.asks.length > 0; if (this.bridge.pulse) { this.bridge.pulse = false; eye.Orb.Pulse = true; }
    Live.setLevel(eye.Level);
  }

  private Picture() {
    const e = this.e, eye = this.eye; eye.Prepare(); e.Begin(); this.pit.Bare = eye.Holo; this.pit.Render(); const [gx, gy] = eye.Gaze; if (!eye.Holo) this.pit.Dial(eye.X.V, eye.Y.V, eye.R.V, gx, gy, eye.Turn);
    this.Ring(); for (const p of this.panels) p.Draw(); eye.Draw(); this.TimerRing(); this.Badge(); this.HomeLine(); this.Captions(); this.Bar(); this.Pointer(); this.Guides();
    if (this.preview && eye.State !== State.Ambient) {
      const b = this.t.Set(S.preview, Role.Label, 14, 200, 1); const r = eye.R.V, py = this.hud ? eye.Y.V + Cockpit.Size(r) * (eye.Holo ? 272 : 238) - 13 : eye.Y.V - r * (eye.Deep ? 1.42 : 1.75) - 22; e.Layer();
      e.Quad(Fx.Glass, eye.X.V - b.W / 2 - 12, py - 4, b.W + 24, b.H + 8, Tone.Ice, [1, 0, .88, 8], [b.W + 24, b.H + 8, 1, 0]); e.Quad(Fx.Text, eye.X.V - b.W / 2 - Pad, py - Pad, b.TexW, b.TexH, Tone.Amber, [1, .4, 0, 0], [b.TexW, b.TexH, 0, 0], undefined, b.tex, -1);
    }
    if (this.micDot.V > .01) {
      const r = eye.R.V, x = eye.X.V + r * 1.3 + 8, y = eye.Y.V + (r < 40 ? 0 : r * 1.05); e.Layer();
      e.Quad(Fx.Disc, x - 10, y - 10, 20, 20, al(Tone.Black, .9 * this.micDot.V), [7.5, 0, 0, 0], [20, 0, 0, 0]); e.Quad(Fx.Disc, x - 7, y - 7, 14, 14, al(eye.State === State.Ambient ? Tone.Ice : this.Accent, this.micDot.V), [4, 0, 0, 0], [14, 0, 0, 0]);
    }
  }
  // ---- the chat window (src/chat): real page elements over the picture, so words can be selected and any keyboard works ----
  private chat!: ChatWindow; private chatThinks = false;
  private ChatPlace() {
    const k = this.k, w = Math.min(this.w - 40, this.hud && this.Readers.length ? 440 : 520); if (this.hud && this.L.mode === 'stack') { const z = this.Zone, W = Math.min(w, z.r - z.l); return { x: (z.r - W) * k, y: z.top * k, w: W * k, h: (z.end - z.top) * k }; }
    if (this.hud) { const [l, r] = this.Inner, W = Math.min(w, r - l - 10); return { x: (r - 10 - W) * k, y: this.HudTop * k, w: W * k, h: Math.max(340, (this.Readers.length ? this.Bottom - (this.PageOpen ? 250 : 350) : this.Bottom - 150) - this.HudTop) * k }; }
    const h = Math.min(this.Bottom - 150, 640); return { x: (this.w - w - 54) * k, y: (this.Bottom - h - 130) * k, w: w * k, h: h * k };
  }
  /** The chat's left edge while it stands beside the dial, so the dial makes room. */
  private get ChatLeft(): number | null { if (!this.hud || !this.chat?.Open || this.chat.Kept) return null; return this.ChatPlace().x / this.k; }
  /** What this PC can answer without a backend: a new task, or opening one of the windows. */
  /** A question or an order about this computer itself; null when the sentence is about something else, or a core is there to hear it. */
  private Pc(text: string) { const m = this.online ? null : machine(text); return m && serve(m, { readings: () => this.getReadings(), live: ask, pc: async (w, a) => await window.cockpit?.pc?.('media', w, a) ?? null, open: (id, part) => { if (id === 'files' && part) this.hub.findFile(part); else if (part) this.hub.whoIs(part === 'doors' ? 'doors' : 'who'); else this.hub.open(id); } }).catch(e => { console.warn('pc', e); return { text: LX.failed, ok: false }; }); }
  /** Programs and power, heard here for as long as no core is there to hear it. */
  private Ordered(text: string) { return this.online ? null : this.hub.ordered(text); }
  private async Local(text: string): Promise<string | null> {
    const pc = this.Pc(text); if (pc) return (await pc).text;
    const power = powerOf(text) && this.Ordered(text); if (power) return power;
    const ran = this.hub.future?.said(text, false); if (ran) return ran; const sum = answer(text); if (sum) return sum;
    const t = toTask(text); if (t) { const a = this.tasks.add(t); return a ? IX.live.added(a.title, taskWhen(a)) : null; }
    const o = text.match(/^(?:open|show|kholo|খোলো|দেখাও)\s+(.+)$/i); if (!o) return this.Ordered(text); const q = o[1].trim().toLowerCase(); const all: [string, string][] = [...Hub.Ids.map(id => ['live:' + id, Hub.Name(id)] as [string, string]), ...['today', 'timer', 'vitals', 'cores', 'drives', 'world', 'review'].map(id => [id, IX.open[id]] as [string, string])];
    const hit = all.find(([id, n]) => n.toLowerCase() === q || id.replace('live:', '') === q) ?? all.find(([, n]) => n.toLowerCase().includes(q)); if (!hit) return this.Ordered(text); this.Act('chat', 'open.' + hit[0]); return CX.opened(hit[1]);
  }
  /** Files dropped on the chat, the eye or the cockpit go into the next message. Dropped anywhere else nothing happens; the page never leaves for a file. */
  private drops() {
    const has = (ev: DragEvent) => !!ev.dataTransfer && [...ev.dataTransfer.types].includes('Files'); let out = 0; const done = () => { clearTimeout(out); this.chat.dragging(false); };
    addEventListener('dragover', ev => { ev.preventDefault(); if (!has(ev)) return; const on = this.hud || this.OverOrb(ev.clientX / this.k, ev.clientY / this.k) || !!(ev.target as HTMLElement).closest?.('.ix-chat'); ev.dataTransfer!.dropEffect = on ? 'copy' : 'none'; if (on && !this.chat.Open) this.chat.open(); this.chat.dragging(on); clearTimeout(out); out = window.setTimeout(done, 400); });
    addEventListener('drop', ev => { ev.preventDefault(); done(); if (!has(ev)) return; if (!this.chat.Open) this.chat.open(); void this.chat.add([...ev.dataTransfer!.files]); });
  }

  // ---- live windows: drawn from data, whoever sends it (src/live) ----
  // ---- notices and questions (src/live/notices.ts) ----
  private notices = new Notices(); private asks: ReturnType<typeof approvalFromAsk>[] = [];
  /** Something the core wants known: kept in the inbox, and said at the top of the screen unless it is quiet. */
  private Notice(d: any) {
    const n = this.notices.add(d ?? {}, 'core'); if (!n || this.notices.quiet() || this.hidden) return; Sound.play('tick', .8); this.ix.toast((n.text ? `${n.title}: ${n.text}` : n.title).slice(0, 180), n.tone === 'normal' ? 'info' : n.tone, n.acts?.length ? 12 : 6, n.acts?.map(a => [a.label, () => this.NoticeAct(n, a.id)] as [string, () => void]));
  }
  /** Another program's notice. The desktop shows it itself, so it is only said here while the cockpit covers the desktop. */
  private Told(d: { id: string; app: string; title: string; text: string; file?: string; size?: number }) {
    if (d.file) { const file = d.file, text = `${LX.landed}, ${fileSize(d.size ?? 0)}`; this.notices.add({ id: d.id, title: d.title, text, tone: 'good', act: 'file:' + file }, 'other'); if (this.notices.quiet() || this.hidden) return; Sound.play('done', .6); this.ix.toast(`${text}: ${d.title}`.slice(0, 180), 'good', 10, [[LX.openFile, () => this.hub.openFile(file)], [LX.here, () => this.hub.go('files', file.replace(/[\\/][^\\/]*$/, ''))]]); this.wake(); return; }
    const n = this.notices.add({ id: d.id, title: d.title || d.app, text: [d.title && d.app, d.text].filter(Boolean).join('  ·  ') }, 'other'); if (!n || this.notices.quiet() || !this.hud) return; Sound.play('tick', .7); this.ix.toast(`${d.app ? d.app + ': ' : ''}${[d.title, d.text].filter(Boolean).join('. ')}`.slice(0, 180), 'info', 6); this.wake();
  }
  /** One of a notice's own buttons, in the line at the top or in the inbox. */
  private NoticeAct(n: Notice, act: string) { if (!this.online) { this.ix.toast(IX.toast.offline, 'warn'); return; } this.notices.settle(n.id); void this.backend.send('notice.act', { id: n.id.slice(5), act }).catch(e => this.ix.toast(String(e?.message ?? e).slice(0, 160), 'warn', 5)); }
  /** One more question. They wait in line, the first on screen; the same id asked again replaces the older words. */
  private Ask(a: ReturnType<typeof approvalFromAsk>) { const i = this.asks.findIndex(x => x.Key === a.Key); if (i >= 0) this.asks[i] = a; else if (this.asks.length < 50) this.asks.push(a); else { void this.Send('decline', { id: a.Key, by: 'full' }); return; } this.NextAsk(true); }
  private NextAsk(open: boolean) {
    const p = this.Of('approval') as Approval | null, up = !!p && p.Leaving < 0; if (p?.Demo && up) { if (!this.asks.length) return; }
    if (!this.asks.length) { if (up) { p!.Dismiss(); this.Rects(); } } else if (open || up) this.OpenKind('approval', { ...this.asks[0], At: 1, Count: this.asks.length }); this.hub.refresh('notices'); this.wake();
  }
  /** Answered here, answered elsewhere, or out of time: it leaves the line and is written down. */
  private Settled(key: string, how: 'approved' | 'declined' | 'expired' | 'gone') {
    const i = this.asks.findIndex(a => a.Key === key); if (i < 0) return; const [a] = this.asks.splice(i, 1); const n = this.notices.add({ id: 'ask.' + a.Key, title: a.Ask, text: LX[how], tone: how === 'approved' ? 'good' : how === 'expired' ? 'warn' : 'normal' }, 'local'); if (n && how !== 'expired') this.notices.read(n.id); this.NextAsk(false);
  }
  /** A core may want the Yes given in its own window ({ confirm: true }): then the question stays open until it says how it ended. */
  private async Approve(key: string, a: unknown) {
    const r = await this.Send('approve', a); if (r?.confirm === true) { this.ix.toast([r.title, r.text].filter(x => typeof x === 'string' && x).join(': ').slice(0, 180) || LX.confirm, 'info', 8); return; }
    this.Settled(key, r ? 'approved' : 'gone'); if (this.asks.length) this.NextAsk(true);
  }
  /** No answer in time counts as no. */
  private AsksDue() { const now = Date.now(); for (const a of [...this.asks]) if (a.Ends && a.Ends <= now) { void this.Send('decline', { id: a.Key, by: 'timeout' }); this.Settled(a.Key, 'expired'); } const p = this.Of('approval') as Approval | null; if (p && p.Leaving < 0 && p.Ends) this.wake(); }
  /** How much is new, beside the resting eye. */
  private Badge() {
    const n = this.notices.unread + this.asks.length; if (!n || !this.AtRest) return; const { X, Y, R } = this.eye, x = X.V + R.V * .92, y = Y.V - R.V * .92, c = this.asks.length ? Tone.Amber : this.Accent; this.e.Layer(); this.e.Quad(Fx.Disc, x - 14, y - 14, 28, 28, c, [10, 0, 0, 0], [28, 0, 0, 0]);
    const b = this.t.Set(LX.count(n), Role.Numeral, n > 99 ? 9 : 12, 40, 1); this.e.Quad(Fx.Text, x - b.W / 2 - Pad, y - b.H / 2 - Pad, b.TexW, b.TexH, Tone.Black, [1, .2, 0, 0], [b.TexW, b.TexH, 0, 0], undefined, b.tex, -2);
  }
  /** The core is locked or nobody is signed in: nothing of the owner's is shown and nothing opens until it says so (PROTOCOL.md, gate). */
  private gate: { state: 'locked' | 'signin'; text: string } | null = null;
  /** The core has an interface of its own to go back to. */
  private classic = false;
  /** The core's own settings: one of its pages, in the place kept free for them. */
  CoreSettings(section?: string) { this.OpenPage('settings', '', section ?? ''); this.wake(); }
  /** One of this computer's own windows, asked for from the settings page. */
  OpenWindow(id: string) { this.Act('settings', 'open.live:' + id); this.wake(); }
  get InCockpit() { return this.hud; }
  private Gate(d: any) {
    const state = d?.state === 'locked' || d?.state === 'signin' ? d.state as 'locked' | 'signin' : null; if (!state) { if (!this.gate) return; this.gate = null; this.Of('live:gate')?.Dismiss(); if (this.opt.quietStart || !this.opt.rest) this.Hud(true); this.NextAsk(true); this.wake(); return; }
    this.gate = { state, text: typeof d.text === 'string' ? d.text.slice(0, 200) : '' }; if (this.typing) this.CloseLine(); this.chat.close(); this.ix.palette.close(); this.CloseAll(true, true); this.Hud(false); for (const p of this.panels) if (p.Leaving < 0) p.Dismiss(); this.heard = this.said = this.step = ''; this.cap.To = 0; this.eye.Set(State.Ambient); this.ShowGate();
  }
  private ShowGate() { const g = this.gate; if (!g) return; const w = LX.gate[g.state]; this.OpenLive({ id: 'gate', title: w[0], size: 's', blocks: [{ type: 'text', key: 'say', text: this.online ? g.text || w[1] : LX.gateOff }, { type: 'buttons', key: 'do', items: this.online ? [{ id: 'open', label: w[2], on: true }] : [] }] }, 'local'); this.wake(); }
  // ---- what a core brings along: pages, actions, flags, one look, voice (src/bridge) ----
  private bridge = new Bridge({ online: () => this.online, send: (m, a) => this.backend.send(m, a), toast: (t, tone) => this.ix?.toast(t, tone, 5), changed: () => this.Offered() });
  private everything = 'pages'; private flagged = false;
  private Offered() {
    if (!this.e) return; const has = this.bridge.pages.length + this.bridge.actions.length > 0; if (Dock.Pages !== has) { Dock.Pages = has; const d = this.Of('dock'); if (d) { d.Build(); const a = this.Slot(d); d.X.Jump(a.x); d.Y.Jump(a.y); } }
    if (this.hub?.isOpen('pages')) this.hub.open('pages'); const fl = this.bridge.flags.list.length > 0; if (fl !== this.flagged) { this.flagged = fl; this.Fit(); this.Arrange(); this.Home(); } this.wake();
  }
  /** Opens one of the core's full pages: a place is kept free in the middle and the app's own window stands in it. */
  private OpenPage(id: string, title = '', section = '') {
    if (!this.online) { Sound.play('warning'); this.ix.toast(IX.toast.offline, 'warn'); return; } const t = title || this.bridge.pages.find(p => p.id === id)?.title || id, was = this.Of('page') as PagePanel | null;
    // the page is what was asked for: the lists it was picked from go, and windows the owner had put in its place stand beside it
    for (const p of this.panels) if (p.Leaving < 0 && p.Kind === 'live') { if (Lists.includes(p.Id) && !p.Pinned) p.Dismiss(); else p.Kept = false; }
    this.kept.delete(this.Key('page'));   // it always opens in the free middle, at the size of this screen
    if (was && was.Leaving < 0 && was.Page !== id && this.pageTold) { void this.Send('page.close', { id: was.Page }); this.pageAt = ''; }
    if (was && was.Leaving < 0) { was.Page = id; was.Title = t; was.Say = ''; was.Bad = false; was.Build(); } else this.OpenKind('page', { Page: id, Title: t, Size: this.PageRoom() }); this.pageTold = id; this.pageAt = '';
    void this.backend.send('page.open', { id, ...(section ? { section } : {}), look: this.bridge.Look }).then(r => { const p = this.Of('page') as PagePanel | null; if (p && p.Page === id) { if (typeof r?.title === 'string') p.Title = r.title.slice(0, 60); p.Say = BX.stands; this.wake(); } }, e => { const p = this.Of('page') as PagePanel | null; if (p && p.Page === id) { p.Bad = true; p.Say = String(e?.message ?? '').slice(0, 160) || BX.failed; this.pageTold = ''; this.wake(); } });
  }
  /** The page the core has open for us, and the place it was last told. */
  private pageTold = ''; private pageAt = ''; private pageLook = ''; private coreTimer = 0;
  private PageRoom() { if (!this.hud) return { w: Math.min(1180, this.w - 160), h: Math.min(780, this.Bottom - 190) }; const [l, r] = this.Edges; return { w: Math.max(PagePanel.Least, r - l - 18), h: Math.max(320, this.Bottom - 386) }; }
  /** Tells the core where its page stands, whenever that changes, and to hide it while something of the cockpit's lies over the place.
   *  The page is asked for as soon as the frame has seated (its knock has died away), not when the glass has finished lighting: that wait was felt as a lag at every opening. */
  private TellPage() {
    if (!this.pageTold) return; const p = this.Of('page') as PagePanel | null; if (!p || p.Leaving >= 0 || !this.online) { const id = this.pageTold; this.pageTold = ''; this.pageAt = ''; if (this.online) void this.Send('page.close', { id }); return; }
    p.Under = this.panels.some(o => o.Kind === 'approval' && o.Leaving < 0 && o.X.To < p.X.To + p.W && p.X.To < o.X.To + o.W && o.Y.To < p.Y.To + p.H && p.Y.To < o.Y.To + o.H);
    { const c = Inside ? this.bridge.Look.colour ?? '' : ''; if (c !== this.pageLook) { this.pageLook = c; if (c) void this.Send('page.look', { id: p.Page, colour: c }); } }
    if (p.Bad) return; const h = p.Hole, k = this.k, x = p.X.V + h.x, y = p.Y.V + h.y, still = p.Age > Cue.Lock + .14 && p.X.Still && p.Y.Still && !p.Held; const c = this.chat.Rect, over = (a: number, b: number, w: number, hh: number) => a < x + h.w && x < a + w && b < y + h.h && y < b + hh;
    const covered = !still || this.hidden || !!this.gate || this.typing && over(this.BarAt[0], this.BarAt[1], BarW, this.BarH) || this.ix.palette.isOpen || !!document.querySelector('.settings-overlay:not(:has(.out))') || !!c && over(c.left / k, c.top / k, c.width / k, c.height / k) || this.panels.some(o => o !== p && o.Leaving < 0 && !Fixed(o.Id) && over(o.X.To, o.Y.To, o.W, o.H));
    const r = covered ? null : { x: Math.round(x * k), y: Math.round(y * k), width: Math.round(h.w * k), height: Math.round(h.h * k) }, at = JSON.stringify(r) + (r ? `${screenX},${screenY}` : ''); if (at === this.pageAt) return; this.pageAt = at; void this.Send('page.place', { id: p.Page, rect: r, ...(r ? { screen: { x: screenX + r.x, y: screenY + r.y } } : {}) });
  }
  private hub!: Hub; private tasks = new Tasks();
  /** Windows the core says it can open: they join the command palette. */
  private offers: { id: string; title: string }[] = [];
  private OpenLive(spec: unknown, owner: 'core' | 'local') {
    const s = cleanWindow(spec); if (!s || this.hidden) return; if (owner === 'core' && Hub.Ids.includes(s.id)) s.id = 'core.' + s.id;   // a core can't take over this PC's own windows
    if (Lists.includes('live:' + s.id)) for (const p of this.panels) if (Lists.includes(p.Id) && p.Id !== 'live:' + s.id && !p.Pinned && p.Leaving < 0) p.Dismiss();   // one list at a time
    const was = this.Of('live:' + s.id); if ((!was || was.Leaving >= 0) && this.panels.filter(p => p.Kind === 'live' && p.Leaving < 0).length >= 12) return;
    this.OpenKind('live', { Spec: s, Owner: owner, Woke: () => this.wake(), Edit: this.EditField, Out: (what: string, v: string) => { if (what === 'copy') void navigator.clipboard?.writeText(v).then(() => this.ix.toast(LX.copiedText, 'good'), () => this.ix.toast(LX.failed, 'warn')); else if (window.cockpit?.openLink) window.cockpit.openLink(v); else window.open(v, '_blank', 'noopener,noreferrer'); }, Pick: (f: Field, done: (v: string) => void) => pickFile(f.accept === 'image' ? 'image/*' : f.accept, done, () => this.ix.toast(LX.tooBig, 'warn', 5)), Sought: (p: LivePanel, q: string) => { if (p.Owner === 'local' && p.Spec.id === 'files') this.hub.findFile(q); }, Changed: (p: LivePanel, block: string, field: string, values: Record<string, unknown>) => { if (p.Owner === 'local') this.hub.press(p.Spec.id, block, 'change', values); else if (this.online && !p.Stale) { clearTimeout(this.changeTimer); this.changeTimer = window.setTimeout(() => void this.Send('window.act', { window: p.Spec.id, block, item: 'change', field, values }), 160); } }, Room: this.hud ? Math.max(260, this.Bottom - 146 - 136) : this.Bottom - 120 });
    const due = this.expected.get('live:' + s.id); if (due != null) { this.expected.delete('live:' + s.id); if (this._now < due) this.Call(this.Of('live:' + s.id)); }
  }
  /** A field of a form is pressed: the typing box stands exactly over it. */
  private EditField = (p: LivePanel, f: Field, value: string, at: { x: number; y: number; w: number; h: number }, done: (v: string) => void, next: (back: boolean) => void, typed?: (v: string) => void) => {
    const k = this.k; edit(f, value, { x: (p.X.To + at.x) * k, y: (p.Y.To + at.y) * k, w: at.w * k, h: at.h * k, size: 15.5 * k }, v => { const h = p.H; done(v); this.Refit(p, h); this.wake(); }, next, typed);
  };
  private PatchLive(id: string, d: unknown, owner: 'core' | 'local' = 'local') {
    if (owner === 'core' && Hub.Ids.includes(id)) id = 'core.' + id; const p = this.Of('live:' + id); if (!(p instanceof LivePanel) || p.Leaving >= 0 || p.Owner !== owner) return;
    const h = p.H; p.Patch(d); this.Refit(p, h); this.wake();
  }
  /** A window became taller or shorter: it keeps a good place. */
  private changeTimer = 0;
  private Refit(p: Panel, h: number) {
    if (p.H !== h && this.Readers.length > 1) this.Arrange(); else if (p.H !== h && !p.Held && !p.Kept) { const a = this.Slot(p); if (this.hud) p.Y.To = a.y; else if (p.Y.To + p.H > this.Bottom - 12) p.Y.To = Math.max(12, this.Bottom - 24 - p.H); }
  }
  /** Opens one of the core's windows. It is there at once and says that it waits; without an answer it says so and offers to try again. */
  private Want(id: string) {
    const at = Hub.Ids.includes(id) ? 'core.' + id : id, title = this.offers.find(o => o.id === id)?.title ?? id, p = this.Of('live:' + at); if (!(p instanceof LivePanel) || p.Leaving >= 0) this.OpenLive({ id, title, busy: LX.loading, blocks: [] }, 'core'); else this.PatchLive(id, { busy: LX.loading, error: '' }, 'core');
    const waits = () => { const q = this.Of('live:' + at); return q instanceof LivePanel && q.Leaving < 0 && q.Spec.busy === LX.loading; }, no = (why: string) => { if (waits()) this.PatchLive(id, { busy: '', error: why }, 'core'); };
    void this.backend.send('window.want', { window: id }).then(() => setTimeout(() => no(LX.noReply), 8000), e => no(String(e?.message ?? e).slice(0, 200) || LX.noReply));
  }
  /** Today from the owner's own tasks, for as long as no core plans the day. */
  // ---- windows that come when they are named, and go when nobody needs them ----
  /** Called by a sentence: they leave by themselves after a while, unless the owner uses, moves or pins them. */
  private called = new Set<string>(); private expected = new Map<string, number>();
  private Call(p: Panel | null | undefined) { if (!p || p.Pinned || p.Kept) return; this.called.add(p.Id); p.Until = this._now + 25; }
  /** Opens or closes the window a sentence asks for. True when that was all it asked. */
  private Summon(text: string, typed = false): boolean {
    const pc = this.Pc(text); if (pc) { void pc.then(r => this.ix.toast(r.text, r.ok ? 'good' : 'warn', Math.max(5, r.text.length / 12))); return true; }
    if (powerOf(text)) { const s = this.Ordered(text); if (s) { this.ix.toast(s, 'good', 5); return true; } }
    if (this.hub.future?.said(text, true, typed)) return true; const sum = answer(text); if (sum) { this.ix.toast(sum, 'good', 9); return true; }
    const core = (id: string) => this.online ? this.offers.find(o => o.id.replace(/^jarvis-/, '') === id && !Hub.Ids.includes(o.id))?.id ?? null : null, own = ['timer', 'chat', 'today'], w = wish(text, id => this.hub.has(id) || own.includes(id) || core(id) != null || this.hub.has('n-' + id)); if (!w) { const s = this.Ordered(text); if (s) this.ix.toast(s, 'good', 5); return !!s || this.PageWish(text); } if (!this.hub.has(w.id) && !own.includes(w.id) && core(w.id) == null) w.id = 'n-' + w.id;
    if (w.id.startsWith('n-') && this.PageWish(text)) return w.only;   // Jarvis's own page of that name comes before the cockpit's stand-in for it
    const far = this.hub.has(w.id) || own.includes(w.id) ? null : core(w.id), at = far ? 'live:' + far : own.includes(w.id) ? w.id : 'live:' + w.id, was = this.Of(at), up = !!was && was.Leaving < 0;
    if (w.what === 'close') { if (w.id === 'chat') { if (!this.chat.Open) return false; this.chat.toggle(); return w.only; } if (!up) return false; this.Act(at, 'close'); return w.only; }
    if (up) { if (this.called.has(at)) this.Call(was); return w.only; }
    if (w.id === 'chat') { this.chat.open(); return w.only; } if (far) { this.expected.set(at, this._now + 8); void this.Send('window.want', { window: far }); return w.only; }
    if (w.id === 'today') this.OpenToday(); else if (w.id === 'timer') this.Act('call', 'show.timer'); else this.hub.open(w.id); this.Call(this.Of(at)); this.wake(); return w.only;
  }
  /** "Open notes": one of the core's pages, by its title or its other names. */
  private PageWish(text: string): boolean { const o = asked(text), p = o && this.online ? this.bridge.named(text) : null; if (!p) return false; if (o!.what === 'close') { const g = this.Of('page') as PagePanel | null; if (!g || g.Leaving >= 0 || g.Page !== p.id) return false; g.Dismiss(); this.Rects(); } else this.OpenPage(p.id); return o!.only; }
  private OpenToday() {
    const now = Date.now(), l = this.tasks.today(now).slice(0, 4), timed = l.filter(t => t.at != null && sameDay(t.at, now)); let line = null;
    if (timed.length) {
      const hour = (t: number, up: boolean) => { const d = new Date(t); if (up && (d.getMinutes() || d.getSeconds())) d.setHours(d.getHours() + 1); d.setMinutes(0, 0, 0); return d.getTime(); };
      const d0 = new Date(now).setHours(0, 0, 0, 0), from = Math.max(d0, hour(Math.min(now, timed[0].at!), false)), to = Math.min(d0 + 86400_000, Math.max(from + 4 * 3600_000, hour(Math.max(...timed.map(t => Math.min(d0 + 86400_000, t.until ?? t.at!))), true) + 3600_000));
      line = { From: new Date(from), To: new Date(to), Marks: timed.map(t => dayMark(new Date(t.at!), t.until ? new Date(t.until) : null, t.title, t.at! < now ? 'warn' : 'normal')) };
    }
    this.OpenKind('today', { Own: true, Done: this.tasks.list.filter(t => t.done).map(t => t.id), Ids: l.map(t => t.id), Items: l.map(t => ({ Title: t.title, When: taskWhen(t, now) || null, Note: null, Tone: t.at != null && t.at < now ? 'warn' : 'normal' })), Line_: line });
  }
  private AddTask(text: string) {
    const t = this.tasks.add(text); if (!t) { Sound.play('warning'); this.ix.toast(IX.live.notAdded, 'warn'); return; }
    Sound.play('done', .7); this.ix.toast(IX.live.added(t.title, taskWhen(t)), 'good', 4);
  }
  /** Says so when a task's time has come, also while the overlay is hidden. */
  private Remind() {
    const l = this.tasks.due(); if (!l.length) return; const bell = l.find(t => isAlarm(t) && Date.now() - t.at! < 600_000); for (const t of l) this.notices.add({ id: 'task.' + t.id, title: t.title, text: LX.reminder, tone: 'warn', act: 'open.live:tasks' }, 'local'); if (bell) this.Alarm(bell); else if (!this.notices.quiet()) Sound.play('done'); if (!bell) this.ix.toast(IX.live.due(l.map(t => t.title).join(' · ').slice(0, 160)), 'warn', 9);
    if (window.cockpit && document.hidden) window.cockpit.show?.(); this.wake();
  }
  /** Rings until it is stopped, five minutes at most, a little louder each time; the notice stays in the inbox. */
  private Alarm(t: Task) {
    const from = Date.now(), at = t.at, text = `${t.title}, ${S.clock(new Date(from))}`; clearInterval(this.alarm); const stop = () => { clearInterval(this.alarm); this.ix.hush(); };
    const ring = () => {
      const s = (Date.now() - from) / 1000; if (s > 300 || !this.tasks.list.some(x => x.id === t.id && !x.done && x.at === at)) { stop(); return; } Sound.play('done', Math.min(1, .5 + s / 40));
      if (!this.ix.shown.startsWith(text)) this.ix.toast(text, 'warn', 300 - s, [[IX.live.alarmOff, () => { stop(); this.tasks.toggle(t.id); }], [IX.live.snooze, () => { stop(); this.tasks.toggle(t.id); this.tasks.put(t.title, Date.now() + 300_000); }]]); else if (!this.still) this.eye.Orb.Pulse = true; this.wake();
    }; ring(); this.alarm = window.setInterval(ring, 2200);
  }
  private alarm = 0;
  /** What is left of the timer, round the resting eye. */
  private TimerRing() {
    const t = this.timerOf; if (!t.On || !this.AtRest) return; const { X, Y, R } = this.eye, r = R.V * 1.32, q = (r + 20) * 2, c = t.Paused ? al(Tone.Mist, .6) : t.Part < .1 ? Tone.Amber : Tone.Good; this.e.Layer();
    this.e.Quad(Fx.Arc, X.V - q / 2, Y.V - q / 2, q, q, al(c, .22), [r, 3, 0, 1], [q, 0, 0, 0]); this.e.Quad(Fx.Arc, X.V - q / 2, Y.V - q / 2, q, q, c, [r, 3.4, 0, Math.max(.004, t.Part)], [q, .5, 0, 0], undefined, null, -2);
  }
  private TimeUp(minutes: number) {
    this.hub.future?.focused(minutes);
    this.notices.add({ id: 'timer', title: IX.timer.done, text: LX.timer, act: 'open.timer' }, 'local');
    Sound.play('done'); setTimeout(() => Sound.play('done'), 1100); this.ix.toast(IX.timer.done, 'warn', 6); this.Widget('timer'); const p = this.Of('timer') as TimerPanel | null; if (p) p.Done = true;
    if (window.cockpit && document.hidden) window.cockpit.show?.(); this.wake();
  }
  private get Accent(): V4 { return lerp4(Tone.Cyan, Tone.Crimson, this.e.Crimson); }
  /** While a window is dragged and has snapped, a faint line shows what it lined up with. */
  private Guides() {
    const g = this.guide; if (!g || !this.grabbed) return; const p = this.Of(this.grabbed); if (!p) return; const c = al(this.Accent, .55); this.e.Layer();
    if (g.x != null) this.LineQ(g.x, 0, this.workBottom, 14, Math.PI / 2, c, [1, .35, 7, 0], [this.workBottom, 14, 1.2, 0], -50);
    if (g.y != null) this.LineQ(0, g.y, this.w, 14, 0, c, [1, .35, 7, 0], [this.w, 14, 1.2, 0], -50);
  }
  private LineQ(x: number, y: number, len: number, th: number, angle: number, c: V4, a: V4, b: V4, z: number) { this.e.Put(Fx.Line, this.e.Shape('line', Forge.lineQuad), mul(scale(len, th, 1), rotZ(angle), translation(x, y, z)), c, a, b); }

  /** The core's own home screen (src/bridge, `home`): its words are shown here as it says them. */
  private home: { state: string; eye: string; note: string; you: string; say: string; working: string[]; lane: string; gauges: { label: string; value: string; none: boolean; fill: number; left: boolean }[] } | null = null;
  private spin = 0; private ringAt = 0; private gaugesIn = 0;
  /** What stands round Jarvis's orb on its home screen (features/home/Hud.tsx, gauges.ts, styles/app.css .nx-hud), in the same proportions: the light behind it, the thin ring, the
   *  ticks that turn, and a reading on each arc. Drawn before the windows, so one that stands there covers it; the words give way when a window needs their place. */
  private Ring() {
    const h = this.home, eye = this.eye, e = this.e, dt = Math.min(.1, Math.max(0, this._now - this.ringAt)); this.ringAt = this._now; if (!h || !eye.Holo || !this.hud || eye.R.V < 58) return;
    const k = Mo.Sat((this.pit.Into.V - .6) / .4) * Mo.Sat((eye.R.V - 58) / 14); if (k < .02) return; const work = eye.Core === 'thinking' || eye.Core === 'tool' || eye.State === State.Thinking;
    const x = eye.X.V, y = eye.Y.V, r = eye.R.V * RING, u = r / 200, c = this.Accent, q = (r + 30 * u) * 2; if (!this.still) this.spin = (this.spin + dt / (work ? 14 : 60)) % 1; e.Layer();
    const arc = (rr: number, th: number, from: number, sweep: number, col: V4, glow = 0, ticks = 0) => e.Quad(Fx.Arc, x - q / 2, y - q / 2, q, q, al(col, k), [rr, th, from, sweep], [q, glow, 0, 0], [ticks, this.spin, 0, 0], null, -1);
    e.Quad(Fx.Glow, x - r * 3, y - r * 3, r * 6, r * 6, al(c, .09 * k), [.1, 0, 0, 0]);
    arc(r - 9 * u, 1, 0, 1, al(c, .28)); arc(r + 10 * u, 5 * u, 0, 1, al(c, .5), 0, 120);
    const wide = r + 165 * u, clear = h.gauges.length > 0 && u > .8 && !this.panels.some(p => p.Leaving < 0 && p.Id !== 'dock' && p.X.To < x + wide && p.X.To + p.W > x - wide && p.Y.To < y + r && p.Y.To + p.H > y - r) && (this.ChatLeft ?? 1e9) > x + wide;
    this.gaugesIn = this.still ? +clear : this.gaugesIn + ((clear ? 1 : 0) - this.gaugesIn) * Math.min(1, dt * 7); const g = this.gaugesIn;
    for (const left of [true, false]) { const l = h.gauges.filter(z => z.left === left), total = l.length * 22 + (l.length - 1) * 4; l.forEach((v, i) => {
      const a0 = (left ? 180 : 0) - total / 2 + i * 26, f = v.fill > .005 ? Math.max(.02, v.fill) * 22 : 0, turn = (d: number) => (d / 360 + 1.25) % 1, mid = (a0 + 11) * Math.PI / 180, dir = left ? -1 : 1;
      arc(r, 3 * u, turn(a0), 22 / 360, al(c, .14)); if (f) arc(r, 3 * u, turn(left ? a0 + 22 - f : a0), f / 360, c, .45); if (g < .02) return;
      const at = (d: number): [number, number] => [x + Math.cos(mid) * d, y + Math.sin(mid) * d], [lx, ly] = at(r + 4 * u), [tx, ty] = at(r + 26 * u), line = al(c, .3 * k * g), tw = 200;
      this.LineQ(lx, ly, 22 * u, 10, mid, line, [1, 0, 0, 0], [22 * u, 10, 1, 0], -1); this.LineQ(left ? tx - 16 * u : tx, ty, 16 * u, 10, 0, line, [1, 0, 0, 0], [16 * u, 10, 1, 0], -1);
      const say = (t: string, role: Role, size: number, top: number, col: V4) => { const b = this.t.Set(t, role, size * u, tw, 1), px = tx + dir * 21 * u; e.Quad(Fx.Text, (left ? px - b.W : px) - Pad, ty + top * u - Pad, b.TexW, b.TexH, al(col, k * g), [1, .3, 0, 0], [b.TexW, b.TexH, 0, 0], undefined, b.tex, -2); };
      say(v.label, Role.Wide, 9, -15, al(c, .75)); say(v.value, Role.Figure, 14, 0, v.none ? Tone.Faint : Tone.Ice);
    }); }
    eye.Orb.Agents({ X: x, Y: y }).forEach((p, i) => { const t = h.working[i]; if (!t || p.on < .3) return; const b = this.t.Set(t, Role.Figure, 10.5 * u, 260, 1), w = b.W + 14, hh = b.H + 4; e.Quad(Fx.Glass, p.x + 10, p.y - hh / 2, w, hh, al(Tone.Ice, k * p.on), [1, 0, .7, 5], [w, hh, 1, 0], undefined, null, -3); e.Quad(Fx.Text, p.x + 17 - Pad, p.y - hh / 2 + 2 - Pad, b.TexW, b.TexH, al(c, k * p.on), [1, 0, 0, 0], [b.TexW, b.TexH, 0, 0], undefined, b.tex, -4); });
  }
  /** Under the orb, as on the home screen (.nx-readout): the small line, the state, its bar, your last words and Jarvis's, and what it is doing. */
  private HomeLine() {
    const h = this.home, eye = this.eye, e = this.e; if (!h || !this.hud || !this.online || eye.R.V < 58) return; const k = (1 - Mo.Sat(this.cap.V * 1.6)) * (1 - Mo.Sat(this.bar.V * 1.6)) * Mo.Sat((this.pit.Into.V - .6) / .4) * Mo.Sat((eye.R.V - 58) / 14); if (k < .02) return;
    const u = Mo.Sat(.62 + (eye.R.V - 77) / 118) * 1.05, x = eye.X.V, w = Math.min(700, eye.R.V * 5.6), c = this.Accent; let y = eye.Y.V + eye.R.V * RING + 26 * u; e.Layer(); const low = (this.Of('dock')?.Y.To ?? this.Bottom) - 8;
    const Row = (t: string, role: Role, size: number, col: V4, lines = 1) => { if (!t) return; const b = this.t.Set(t, role, size * u, w, lines, true); e.Quad(Fx.Text, x - w / 2 - Pad, y - Pad, b.TexW, b.TexH, al(col, k), [1, .6, 0, 0], [b.TexW, b.TexH, 0, 0], undefined, b.tex, -2); y += b.H; };
    Row(h.eye, Role.Wide, 9.5, al(c, .7)); y += 4 * u; Row(h.state, Role.Wide, 28, c); y += 7 * u;
    const bw = 280 * u, core = eye.Core ?? (eye.State === State.Thinking ? 'thinking' : ''), bar = (from: number, len: number, a: number, glow: number) => { if (len > 1) this.LineQ(x - bw / 2 + from, y, len, 14, 0, al(c, a * k), [1, glow, 0, 0], [len, 14, 2, 0], -2); }; bar(0, bw, .14, 0);
    if (['thinking', 'tool', 'memory', 'vision', 'starting'].includes(core)) { const t = this.still ? .5 : this._now / 1.5 % 1, s = t * t * (3 - 2 * t), a = (-1.1 + s * 4.2) * .34 * bw; bar(Math.max(0, a), Math.min(bw, a + .34 * bw) - Math.max(0, a), 1, .5); }
    else if (core === 'completed' || core === 'error' || core === 'approval' && (this.still || this._now % 1.1 < .55)) bar(0, bw, 1, .5);
    y += 9 * u; Row(h.you, Role.Figure, 12, Tone.Mist);
    const room = Math.floor((low - y - 20 * u) / (19 * 1.38 * u)); if (h.say && room > 0) { y += 2 * u; Row(h.say, Role.Body, 19, Tone.Ice, Math.min(3, room)); } y += 3 * u; if (y + 14 * u < low) Row(h.note, Role.Figure, 11.5, Tone.Faint);
  }
  /** What is being said, either side of the eye: yours on the left, the cockpit's on the right, each on its own strip of glass. */
  private Captions() {
    const e = this.e, eye = this.eye; A11y.caption(this.cap.To > 0 ? this.heard : '', this.cap.To > 0 ? this.said || this.step : ''); if (this.cap.V < .01) return; const r = eye.R.V * 1.9; let y = eye.Y.V;
    const cut = (s: string, n: number, k: number) => s.length > n ? '…' + s.slice(s.indexOf(' ', s.length - k) + 1) : s;
    if (this.hud) {   // in the cockpit both lines stand under the dial
      let cy = eye.Y.V + Cockpit.Size(eye.R.V) * 262 + 26 + (this.bar.V > .01 ? (this.BarH + 12) * Mo.Out(this.bar.V) : 0);
      const Under = (s: string, c: V4, role: Role, size: number) => {
        if (s.length === 0) return; s = cut(s, 260, 256); const b = this.t.Set(s, role, size, 600, 4, true); const w = (b.Lines > 1 ? 600 : this.t.Set(s, role, size, 600, 4).W) + 52, h = b.H + 20, x = eye.X.V - w / 2; e.Layer();
        e.Quad(Fx.Glass, x, cy, w, h, al(Tone.Ice, this.cap.V), [Mo.Out(this.cap.V), 2, .90, 14], [w, h, 1, 1 - this.cap.V]);
        e.Quad(Fx.Text, eye.X.V - 300 - Pad, cy + 10 - Pad, b.TexW, b.TexH, al(c, this.cap.V), [Mo.Sat(this.capAge / .4 + .3), .5, 0, .4], [b.TexW, b.TexH, 0, 0], undefined, b.tex, -2); cy += h + 8;
      };
      Under(this.heard, Tone.Mist, Role.Body, 17); Under(this.said.length > 0 ? this.said : this.step, Tone.Ice, Role.Title, 19); return;
    }
    let rise = 0;
    const Side = (s: string, left: boolean, c: V4, role: Role, size: number) => {
      if (s.length === 0) return; s = cut(s, 190, 186);
      const b = this.t.Set(s, role, size, 390, 5); const w = (b.Lines > 1 ? 390 : b.W) + 44, h = b.H + 26; let x = left ? eye.X.V - r - w : eye.X.V + r; const q = Mo.Out(this.cap.V);
      // with a window already standing on the left, both lines go to the right, one above the other
      if (left && this.panels.some(p => p.Leaving < 0 && p.X.V + p.W > x - 8 && p.X.V < x + w && p.Y.V + p.H > y - h / 2 && p.Y.V < y + h / 2)) { left = false; x = eye.X.V + r; rise = h + 8; y -= this.said.length > 0 || this.step.length > 0 ? h / 2 + 4 : 0; } else if (rise > 0) y = eye.Y.V + h / 2 + 4;
      e.Layer(); e.Quad(Fx.Glass, x, y - h / 2, w, h, al(Tone.Ice, this.cap.V), [q, left ? 1 : 0, .88, 16], [w, h, .85, 1 - this.cap.V]);
      this.LineQ(left ? x + w + 5 : x - 5, y - h / 2, h, 17, Math.PI / 2, al(this.Accent, this.cap.V), [q, .4, 0, 0], [h, 17, 2.4, 0], -3);
      e.Quad(Fx.Text, x + 22 - Pad, y - h / 2 + 13 - Pad, b.TexW, b.TexH, al(c, this.cap.V), [left ? 1 : Mo.Sat(this.capAge / .5), .5, 0, left ? 0 : .6], [b.TexW, b.TexH, 0, 0], undefined, b.tex, -2);
    };
    Side(this.heard, true, Tone.Mist, Role.Body, 17); Side(this.said.length > 0 ? this.said : this.step, false, Tone.Ice, Role.Title, 18);
  }

  // ---- where things live ----
  /** Open, the cockpit has the whole screen; with only the orb there it stays off the taskbar. */
  private get workBottom() { return this.hud ? this.h : this.areaBottom; }
  private get Bottom() { return this.workBottom - 12; }
  private get Rest(): [number, number, number] {
    const r = this.orbOver || this.orbHeld ? 32 : 25, o = this.orbAt; if (!o) return [this.w - 62, this.Bottom - 42, r];
    return [Math.min(this.w - 50, Math.max(50, o.x * this.w)), Math.min(this.Bottom - 42, Math.max(50, o.y * this.workBottom)), r];
  }
  /** The eye is small, at rest, and there to be touched. */
  private get AtRest() { return !this.hud && !this.typing && !this.eye.Booting && this.exitAt <= 0 && !this.hidden && this.eye.State === State.Ambient && this.capTill <= 0 && this.eye.R.V < 46; }
  private OverOrb(x: number, y: number) { return this.AtRest && Math.hypot(x - this.eye.X.V, y - this.eye.Y.V) < 48; }
  private SetOrbOver(on: boolean) { if (on === this.orbOver) return; this.orbOver = on; this.canvas.style.cursor = on ? 'pointer' : 'default'; this.orb.hover(on && !this.orbHeld); if (!this.orbHeld) this.Home(); this.wake(); }
  /** Let go: the eye glides to the nearest edge and stays there from now on. */
  private DropOrb() {
    const w = this.w, h = this.Bottom, x = this.eye.X.V, y = this.eye.Y.V, d = [x, w - x, y, h - y], at = d.indexOf(Math.min(...d));
    const nx = at === 0 ? 62 : at === 1 ? w - 62 : x, ny = at === 2 ? 62 : at === 3 ? h - 42 : y; this.orbAt = { x: nx / w, y: ny / this.workBottom };
    try { localStorage.setItem('cockpit.orb', JSON.stringify(this.orbAt)); } catch { /* not kept */ } Sound.play('tick', .6); this.Home(); this.wake();
  }
  /** Now and then the resting eye looks somewhere by itself. A second of motion, then still again. */
  private Glances() {
    clearTimeout(this.glanceTimer); this.glanceTimer = window.setTimeout(() => {
      if (this.AtRest && !this.still && !this.paused && !this.orbOver && !this.orb.Open) {
        const a = Math.random() * Math.PI * 2; this.eye.Look(Math.cos(a) * .9, Math.sin(a) * .7); this.wake();
        setTimeout(() => { if (this.AtRest && !this.orbOver) { this.eye.Look(0, 0); this.wake(); } }, 700 + Math.random() * 700);
      }
      this.Glances();
    }, 6000 + Math.random() * 8000);
  }

  // ---- pins: the cockpit's windows that stay on the desktop ----
  private Pin(p: Panel) {
    if (!p.Pinnable) return; p.Pinned = !p.Pinned; if (p.Pinned) this.pins.add(p.Id); else this.pins.delete(p.Id); this.SavePins(); Sound.play('tick', .7); this.ix.toast(p.Pinned ? IX.toast.pinned : IX.toast.unpinned, 'good');
    if (!p.Pinned && !this.hud) { p.Dismiss(); this.Rects(); }
  }
  private SavePins() { try { localStorage.setItem('cockpit.pins', JSON.stringify([...this.pins])); } catch { /* not kept */ } }
  /** The pinned windows move between their cockpit place and their desktop place. */
  private MovePins() {
    for (const p of this.panels) if (p.Pinned && p.Leaving < 0) { p.Kept = this.kept.has(this.Key(p.Id)); if (!this.hud) { p.Yaw = p.Pitch = 0; } if (!this.hud || p.Kept) { const a = this.Slot(p); p.X.To = a.x; p.Y.To = a.y; if (this.still) { p.X.Jump(a.x); p.Y.Jump(a.y); } } }
  }
  private ShowPins() { for (const id of CanPin) if (this.pins.has(id) && !(this.Of(id)?.Leaving! < 0)) { if (id === 'today') this.Demo('today'); else this.Widget(id); } for (const id of this.pins) if (id.startsWith('live:') && this.hub.has(id.slice(5)) && !(this.Of(id)?.Leaving! < 0)) this.hub.open(id.slice(5)); }
  private get Front(): [number, number, number] { return this.eye.Changing ? [this.w / 2, this.Bottom - 330, 205] : this.eye.Deep ? [this.w / 2, this.Bottom - 190, 112] : [this.w / 2, this.Bottom - 118, 72]; }
  private Home(jump = false) {
    const eye = this.eye; if (eye.Booting || this.orbHeld?.moved) return; const big = this.hud || this.typing || eye.State !== State.Ambient || eye.Deep && !this.Resting || this.capTill > 0;
    if (big && this.orbOver) { this.orbOver = false; this.orb.hover(false); this.canvas.style.cursor = 'default'; }
    const [x, y, r] = this.hud ? this.HudFront : big ? this.Front : this.Rest; if (!big) { this.gaze = null; eye.Look(0, 0); }
    if (jump) { eye.X.Jump(x); eye.Y.Jump(y); eye.R.Jump(r); } else { eye.X.To = x; eye.Y.To = y; eye.R.To = r; }
    if (this.hud) return; const look = big ? [...this.panels].reverse().find(p => p.Leaving < 0 && p.Kind !== 'review') ?? null : null;
    eye.Look(look == null ? 0 : (look.X.To + look.W / 2 - x) / 700, look == null ? 0 : (look.Y.To + look.H / 2 - y) / 700);
  }
  /** A kept place belongs to the edge it was nearer to: on a wider or narrower screen it moves with that edge. */
  private KeptX(p: Panel, k: V2 & { w?: number }) { return k.w && k.x + p.W / 2 > k.w / 2 ? k.x + this.w - k.w : k.x; }
  /** The side column a card at x belongs to, or none when it stands free in the middle. */
  private ColumnOf(p: Panel, x: number, always = false): { key: string; x: number } | null {
    let best: { key: string; x: number } | null = null, far = always ? Infinity : p.W * .75; for (const right of [false, true]) for (let c = 0; c < this.L.cols; c++) { const cx = columnX(this.L, this.w, right, c, p.W), d = Math.abs(cx - x); if (d < far) { far = d; best = { key: `${right}${c}`, x: cx }; } } return best;
  }
  /** Every card in a column is as wide as the column, so both its edges are one straight line. */
  private Suit(p: Panel, key: string | boolean) { const w = String(key).startsWith('true') ? 440 : 360; if (p.W !== w) { p.Col = w; p.Build(); } }
  /** How far down a column may reach: the dock is never covered. */
  private ColumnEnd(x: number, W: number) { const d = this.Of('dock'), a = d && this.Slot(d); return a && x < a.x + d.W + 12 && x + W > a.x - 12 ? a.y - 10 : this.Bottom - 12; }
  /** The cards the owner has moved stand in the side columns too, in the order they were put, evenly apart and clear of the crown's signs. */
  private Columns() {
    this.docked.clear(); if (!this.hud || this.L.mode === 'stack') return; const cols = new Map<string, { p: Panel; x: number; y: number }[]>(), top = this.L.top, gap = this.L.gap;
    for (const p of this.panels) { const k = p.Leaving < 0 && Fixed(p.Id) && p.Id !== 'dock' ? this.kept.get(this.Key(p.Id)) : undefined; if (!k) continue; const c = this.ColumnOf(p, this.KeptX(p, k), !k.w); if (c) { this.Suit(p, c.key); c.x = columnX(this.L, this.w, c.key.startsWith('true'), Number(c.key.slice(c.key.startsWith('true') ? 4 : 5)), p.W); if (!cols.has(c.key)) cols.set(c.key, []); cols.get(c.key)!.push({ p, x: c.x, y: k.y }); } }
    const spill: Panel[] = [], ends = new Map<string, number>();
    for (const [key, l] of cols) { l.sort((a, b) => a.y - b.y); let y = top; for (const { p, x } of l) { if (y + p.H > this.ColumnEnd(x, p.W)) { spill.push(p); continue; } this.docked.set(p.Id, { x, y }); y += p.H + gap; } ends.set(key, y); }
    for (const p of spill) for (const right of [true, false]) { if (this.docked.has(p.Id)) break; this.Suit(p, right); const key = `${right}0`, x = columnX(this.L, this.w, right, 0, p.W), y = ends.get(key) ?? top; if (this.docked.has(p.Id) || y + p.H > this.ColumnEnd(x, p.W)) continue; this.docked.set(p.Id, { x, y }); ends.set(key, y + p.H + gap); }
    for (const p of spill) if (!this.docked.has(p.Id) && !p.Held) { p.Dismiss(); this.crowded.set(p.Id, { mode: this.L.mode, area: this.w * this.h }); }   // no room in either column: away until there is, as in Flow
    for (const p of this.panels) { const d = this.docked.get(p.Id); if (d && !p.Held && p.Leaving < 0 && !p.Away) { p.X.To = d.x; p.Y.To = d.y; p.Right = d.x + p.W / 2 > this.w / 2; if (this.still || p.Age <= 0) { p.X.Jump(d.x); p.Y.Jump(d.y); } } }
  }
  /** Let go over a side column: the card takes its place in the order there, and the others move up or down for it. */
  private DropIn(p: Panel): V2 | null {
    if (!this.hud || !Fixed(p.Id) || this.L.mode === 'stack') return null; const c = this.ColumnOf(p, p.X.V); if (!c) return null; const mid = p.Y.V + p.H / 2;
    const l = this.panels.filter(q => q !== p && q.Leaving < 0 && !q.Away && Fixed(q.Id) && q.Id !== 'dock' && this.ColumnOf(q, q.X.To)?.key === c.key).sort((a, b) => a.Y.To - b.Y.To), at = l.filter(q => q.Y.To + q.H / 2 < mid).length; this.Suit(p, c.key); c.x = columnX(this.L, this.w, c.key.startsWith('true'), Number(c.key.slice(c.key.startsWith('true') ? 4 : 5)), p.W); l.splice(at, 0, p);
    if (l.reduce((s, q) => s + q.H + this.L.gap, this.L.top - this.L.gap) > this.ColumnEnd(c.x, p.W)) return null; let y = this.L.top, mine: V2 = { x: c.x, y };
    for (const q of l) { const x = c.x; this.kept.set(this.Key(q.Id), { x, y, w: this.w }); q.Kept = true; if (q === p) mine = { x, y }; y += q.H + this.L.gap; } return mine;
  }
  private Slot(p: Panel): V2 {
    const w = this.w, Bottom = this.Bottom; if (p.Id === 'live:gate') return { x: (w - p.W) / 2, y: Bottom * .42 - p.H / 2 }; const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    if (p.Id === 'dock') return { x: (w - p.W) / 2, y: Bottom - p.H - 40 }; const k = this.kept.get(this.Key(p.Id)); if (k) { const d = this.hud && this.docked.get(p.Id); if (d) return d; const x = clamp(this.KeptX(p, k), 12, w - p.W - 12); const y = this.AboveDock(p, x, clamp(k.y, 12, Math.max(12, Bottom - p.H))); return { x, y }; }
    if (this.hud && Fixed(p.Id)) return { x: columnX(this.L, w, RightSide.includes(p.Id), 0, p.W), y: this.L.mode === 'stack' ? stackDial(w, this.h).below : this.L.top };
    if (this.hud && this.L.mode === 'stack') return { x: (w - p.W) / 2, y: clamp(stackDial(w, this.h).below, 12, Math.max(12, Bottom - 110 - p.H)) };
    if (this.hud) { const [le, re] = this.Edges; return { x: Math.max(le - 4, re - 14 - p.W), y: clamp(Bottom * .455 - p.H / 2, this.HudTop, Math.max(this.HudTop, Bottom - 146 - p.H)) }; }
    const l = 54, rr = w - p.W - 54, b = Bottom - 24 - p.H, mid = (w - p.W) / 2; const V = (x: number, y: number) => ({ x, y });
    let ws: V2[];
    switch (p.Kind) {
      case 'page': ws = [V(mid, 74)]; break;
      case 'today': ws = [V(l, 84), V(rr, 84)]; break;
      case 'guide': ws = [V(mid, Math.max(54, (Bottom - ((p as GuidePanel).Most || p.H)) / 2 + 10))]; break;
      case 'knowledge': ws = [V(rr, 92), V(l, 92)]; break;
      case 'answer': case 'approval': ws = [V(rr, 110), V(l, 110), V(mid, 90)]; break;
      case 'steps': ws = [V(l, b), V(rr, b), V(l, 96)]; break;
      case 'system': ws = [V(mid, 56), V(rr, 64), V(l, 64)]; break;
      case 'research': ws = [V(mid, 84), V(l, b), V(rr, b)]; break;
      default: ws = Fixed(p.Id) ? [V(rr, 84), V(rr, 84 + p.H + 24)] : [V(l, b), V(rr, b), V(l, 90)];
    }
    const Free = (a: V2) => a.y >= 8 && this.panels.every(o => o === p || o.Leaving >= 0 || a.x + p.W + 10 < o.X.To || o.X.To + o.W + 10 < a.x || a.y + p.H + 6 < o.Y.To || o.Y.To + o.H + 6 < a.y);
    for (const a of ws) if (Free(a)) return a;
    for (let y = 70; y + p.H < Bottom; y += 40) for (const x of [l, rr, mid]) if (Free(V(x, y))) return V(x, y);
    return ws[0];
  }
  /** Opens a window, or refreshes the one with the same id in place. `seconds` > 0 closes it by itself after that long. */
  Open(p: Panel, seconds = 0): Panel { if (this.gate && p.Id !== 'live:gate') return p;   // locked: made, never shown

    if (this.hud && Fixed(p.Id)) seconds = 0; else if (this.hud) {
      const before = this.Reading, side = this.Side && p.Kind !== 'guide'; if (before && before.Id !== p.Id && (before.Id === 'review' || before.Id === this.fromControls)) this.fromControls = p.Id;
      for (const o of this.panels) if (o.Leaving < 0 && !Fixed(o.Id) && o.Id !== p.Id && !(o.Pinned && o.Kept)) if (!side || o.Id === 'review' || p.Id === 'review') { if (side && o.Id.startsWith('live:') && !this.aside.includes(o.Id)) this.aside.push(o.Id); o.Dismiss(); }
      if (p.Id !== 'review' && this.aside.length) { this.aside = this.aside.filter(id => id !== p.Id); setTimeout(() => this.Aside(), 0); }
    }   // one thing to read at a time
    p.Still = this.still; p.Pinnable = CanPin.includes(p.Id) || p instanceof LivePanel && p.Owner === 'local'; p.Pinned = p.Pinnable && this.pins.has(p.Id); p.Build();
    const gone = this.Of(p.Id); if (gone && gone.Leaving >= 0) this.panels.splice(this.panels.indexOf(gone), 1);          // one on its way out has given up its place
    const old = this.Of(p.Id); if (old instanceof LivePanel && p instanceof LivePanel) p.Keep(old);
    if (old) {   // the same window with new contents: it stays where it is and only the words change
      this.panels.splice(this.panels.indexOf(old), 1); p.X.Jump(old.X.V); p.Y.Jump(old.Y.V); p.X.To = old.X.To; p.Y.To = old.Y.To; p.Right = old.Right; p.Hover = old.Hover; p.Kept = old.Kept; p.Held = old.Held; p.Pressed = old.Pressed; p.Mouse = old.Mouse; p.Build(); p.Yaw = old.Yaw; p.Age = Cue.Glass; p.Take(old);
    } else {
      const a = this.Slot(p); p.Kept = this.hud && !Fixed(p.Id) && this.kept.has(this.Key(p.Id)) && !(p.Kind === 'live' && this.PageOpen) || p.Kept; p.X.Jump(a.x); p.Y.Jump(a.y); p.Right = p.Framed ? a.x + p.W / 2 > this.w / 2 : false; p.Build(); p.Yaw = 0; p.Age = 0; Live.setPan((a.x + p.W / 2) / this.w * 2 - 1); p.Wait = this.still || this.wave < 0 ? 0 : this.wave++ * .06; p.Clock = this.still || p.Wait > 0 ? null : Sound.playClock('panel', this.eye.Booting ? .6 : .85);
    }
    p.Speak = p.Id !== 'dock'; p.Origin = { x: this.eye.X.V, y: this.eye.Y.V }; p.Acted = (id, b) => { this.Act(id, b); }; p.Until = seconds > 0 ? this._now + seconds : Number.MAX_VALUE; this.panels.push(p); this.Rects(); this.Flow(); this.Arrange(p); this.Home(); this.wake(); return p;
  }
  /** Builds a window of a registered kind (see PANELS.md) and opens it. */
  OpenKind(kind: string, props: Record<string, unknown> = {}, seconds = 0): Panel | null { const p = makePanel(kind, this.ctx, props); return p ? this.Open(p, seconds) : null; }
  Of(id: string) { return this.panels.find(p => p.Id === id) ?? null; }
  /** Shows a short line about something that just happened (src/interact toast). */
  Toast(text: string, tone: 'info' | 'good' | 'warn' = 'info') { this.ix?.toast(text, tone); }
  private Rects() { this.TellPanels(); }
  private CloseAll(review = true, pinned = false) { sketch.close();
    let any = false; for (const p of this.panels) if (p.Leaving < 0 && (review || p.Kind !== 'review') && (pinned || !p.Pinned) && !(this.hud && Fixed(p.Id))) { if (p.Kind === 'guide') this.Unguide(); p.Dismiss(); any = true; }
    if (any) Sound.play('dismiss'); this.mark = null; this.cursor = this.cursorTo = null; this.stepsRun?.stop(); this.stepsRun = null; this.Rects();
  }

  // ---- touch: only the cockpit's own windows take the mouse; the rest of the screen belongs to your apps ----
  private input() {
    const c = this.canvas;
    const at = (ev: PointerEvent): V2 => ({ x: ev.clientX / this.k, y: ev.clientY / this.k });
    const hit = (x: number, y: number) => { for (let i = this.panels.length - 1; i >= 0; i--) { const p = this.panels[i]; if (p.Leaving < 0 && p.Age >= 0 && x >= p.X.V && y >= p.Y.V && x <= p.X.V + p.W && y <= p.Y.V + p.H) return p; } return null; };
    const overBar = (x: number, y: number) => { if (this.bar.V < .5) return false; const [bx, by] = this.BarAt; return x >= bx && x <= bx + BarW && y >= by && y <= by + this.BarH; };
    const setThrough = (on: boolean) => { if (on !== this.through) { this.through = on; window.cockpit?.setClickThrough(on); } };
    addEventListener('pointermove', ev => {
      const m = at(ev); this.mouse = m; this.inputAt = performance.now();
      if (this.twist) { const p = this.Of(this.twist); if (p) { p.Mouse = p.SeenAt(m.x, m.y); p.Twist(ev.movementX / this.k, ev.movementY / this.k); } this.wake(); return; }
      if (this.grabbed) { endEdit(); const p = this.Of(this.grabbed); if (p?.Pressed?.startsWith('go.') && Math.hypot(ev.clientX - this.pressAt.x, ev.clientY - this.pressAt.y) > 6) { p.Pressed = null; this.Hold(p); } if (p) this.Drag(p, ev.movementX / this.k, ev.movementY / this.k, ev.altKey); this.wake(); return; }
      const dom = document.elementFromPoint(ev.clientX, ev.clientY), page = !!dom && dom !== c && dom !== document.body && dom !== document.documentElement, over = !page && this.OverOrb(m.x, m.y), p = over || page ? null : hit(m.x, m.y); const id = p ? p.Id : null; this.ix.hover(p, p ? p.SeenAt(m.x, m.y) : null);
      if (id !== this.overId) { const o = this.overId ? this.Of(this.overId) : null; if (o) { o.Hover = false; o.Mouse = { x: -1, y: -1 }; } this.overId = id; }
      if (p) { p.Hover = true; p.Mouse = p.SeenAt(m.x, m.y); }
      if (this.orbHeld) {
        const o = this.orbHeld; if (!o.moved && Math.hypot(ev.clientX - o.x, ev.clientY - o.y) > 5) { o.moved = true; this.orb.hover(false); this.orb.close(); c.style.cursor = 'grabbing'; }
        if (o.moved) { this.eye.X.Jump(Math.min(this.w - 30, Math.max(30, m.x))); this.eye.Y.Jump(Math.min(this.Bottom - 20, Math.max(30, m.y))); } this.wake(); return;
      }
      this.SetOrbOver(over);
      // the resting eye follows a pointer that comes near
      if (!this.still && this.AtRest && this.gaze == null) { const dx = m.x - this.eye.X.V, dy = m.y - this.eye.Y.V, near = Math.hypot(dx, dy) < 460; if (near) { this.eye.Look(dx / 260, dy / 260); this.wake(); } else if (this.orbNear) { this.eye.Look(0, 0); this.wake(); } this.orbNear = near; }
      setThrough(!p && !over && !overBar(m.x, m.y) && (!dom || dom === c || dom === document.body || dom === document.documentElement));
      if (p || this.eye.Hud || this.eye.State !== State.Ambient) this.wake();
    });
    if (window.cockpit?.touch) setInterval(() => this.Touchable(), 100);
    document.addEventListener('pointerleave', () => { this.SetOrbOver(false); this.ix.hover(null, null); this.mouse = { x: -1, y: -1 }; const o = this.overId ? this.Of(this.overId) : null; if (o) o.Hover = false; this.overId = null; });
    // what is being typed is kept before the press counts: Save sends the last field too
    addEventListener('pointerdown', ev => { if (editing() && !(ev.target as HTMLElement).closest?.('.ix-edit')) endEdit(); }, true); addEventListener('resize', () => endEdit());
    addEventListener('pointerdown', ev => { if (this.orb.Open && !(ev.target as HTMLElement).closest?.('.ix-orb') && !this.OverOrb(ev.clientX / this.k, ev.clientY / this.k)) this.orb.close(); }, true);
    addEventListener('blur', () => this.orb.close());
    c.addEventListener('pointerdown', ev => {
      { const m = at(ev); if (this.OverOrb(m.x, m.y)) { ev.preventDefault(); void Sound.unlock(); if (ev.button === 2) { Sound.play('tick', .7); this.Act('orb', 'orb.menu'); } else if (ev.button === 0) { this.orbHeld = { x: ev.clientX, y: ev.clientY, moved: false }; c.setPointerCapture(ev.pointerId); } return; } }
      if (ev.button !== 0) return; void Sound.unlock(); this.ix.hideTip(); this.ix.endKeyboard(); const m = at(ev); Live.setPan(m.x / this.w * 2 - 1); const p = hit(m.x, m.y); if (!p) return; ev.preventDefault();
      p.Mouse = p.SeenAt(m.x, m.y); p.Pressed = App.HitTouch(p, p.Mouse.x, p.Mouse.y); if (p.Id === 'dock' && p.Pressed === 'talk') this.bridge.talk(true);
      if ((p.Pressed == null || p.Slides(p.Pressed)) && p.Grab(p.Mouse.x, p.Mouse.y)) { p.Pressed = null; this.twist = p.Id; c.setPointerCapture(ev.pointerId); c.style.cursor = 'grabbing'; this.wake(); return; }
      this.pressAt = { x: ev.clientX, y: ev.clientY }; if (p.Pressed == null && p.Id !== 'dock') this.Hold(p);
      this.grabbed = p.Id; c.setPointerCapture(ev.pointerId); this.wake();
    });
    c.addEventListener('pointerup', ev => {
      if (this.orbHeld) { const o = this.orbHeld; this.orbHeld = null; try { c.releasePointerCapture(ev.pointerId); } catch { /* gone */ } c.style.cursor = 'default'; if (o.moved) this.DropOrb(); else { this.orb.close(); Sound.play('cursor'); this.Act('orb', 'hud'); } this.wake(); return; }
      if (this.twist) { this.twist = null; c.style.cursor = 'default'; try { c.releasePointerCapture(ev.pointerId); } catch { /* gone */ } return; }
      if (!this.grabbed) return; const id = this.grabbed; this.grabbed = null; c.style.cursor = 'default'; try { c.releasePointerCapture(ev.pointerId); } catch { /* gone */ }
      const p = this.Of(id); if (!p) return; const m = at(ev), l = p.SeenAt(m.x, m.y); this.Up(p, l.x, l.y, Math.hypot(ev.clientX - this.pressAt.x, ev.clientY - this.pressAt.y) < 6); this.wake();
    });
    c.addEventListener('pointercancel', () => this.bridge.talk(false)); c.addEventListener('lostpointercapture', () => this.bridge.talk(false));
    addEventListener('contextmenu', ev => ev.preventDefault());
    // The same keys as the cockpit's hotkeys, for a browser tab (Electron registers them system-wide).
    addEventListener('keydown', ev => {
      void Sound.unlock(); this.inputAt = performance.now();
      if (ev.defaultPrevented) return;   // the type line has used it, and is no longer the active element by now: its Escape must not close a window too
      const a = document.activeElement as HTMLElement | null; if (a === this.typer || a?.closest?.('.settings-overlay, .ix-palette, .ix-chat, input, textarea, select')) return;
      if (ev.key === 'Escape' && this.eye.Booting) { this.eye.Skip(); this.wake(); return; }
      if (ev.ctrlKey && ev.altKey && ev.key.toLowerCase() === 'k' && !window.cockpit) { ev.preventDefault(); this.ix.palette.toggle(); return; }
      if (!this.eye.Booting && this.ix.key(ev)) return;
      if (!(ev.ctrlKey && ev.altKey)) return;
      const k = ev.key.toLowerCase(); if (k === 'f') { ev.preventDefault(); this.perf.toggle(); return; }
      const what = k === 'v' ? 'talk' : k === 'x' ? 'clear.all' : k === 'p' ? 'review' : k === 'y' ? 'approve' : k === 'n' ? 'decline' : k === 'h' ? 'hud' : k === ' ' || k === 'i' ? 'type' : null;
      if (what && !window.cockpit) { ev.preventDefault(); this.Act('keys', what); this.wake(); }
    });
  }
  private touchSrc = '';
  /** Linux: the page can't see a mouse that passes through, so it tells the shell beforehand where it takes it: the same places as in pointermove above. */
  private Touchable() {
    const k = this.k, l: [number, number, number, number][] = [];
    for (const p of this.panels) if (p.Leaving < 0 && p.Age >= 0) l.push([p.X.V * k, p.Y.V * k, p.W * k, p.H * k]);
    if (this.AtRest) l.push([(this.eye.X.V - 48) * k, (this.eye.Y.V - 48) * k, 96 * k, 96 * k]);
    if (this.bar.V >= .5) { const [x, y] = this.BarAt; l.push([x * k, y * k, BarW * k, this.BarH * k]); }
    const walk = (e: Element) => { for (const c of e.children) { if (c === this.canvas) continue; const s = getComputedStyle(c); if (s.display === 'none') continue; if (s.pointerEvents === 'none' || s.visibility === 'hidden') { walk(c); continue; } const r = c.getBoundingClientRect(); if (r.width && r.height) l.push([r.x, r.y, r.width, r.height]); else walk(c); } };
    walk(document.body); const d = devicePixelRatio, out = l.map(r => r.map(v => Math.round(v * d)) as typeof r), src = JSON.stringify(out);
    if (src !== this.touchSrc) { this.touchSrc = src; window.cockpit!.touch!(out); setTimeout(() => this.wake(), 80); }   // under Wayland it only counts from the next frame on
  }
  /** The window whose hologram the mouse is turning. */
  private twist: string | null = null;
  private pressAt = { x: 0, y: 0 };
  /** The window is in the hand now. */
  private Hold(p: Panel) { p.Held = true; this.dragRaw = { x: p.X.V, y: p.Y.V }; this.panels.splice(this.panels.indexOf(p), 1); this.panels.push(p); Sound.play('cursor', .5); this.canvas.style.cursor = 'move'; }
  /** The button at a place, or one within a few pixels: a card turns to the front under the mouse, and its buttons move a little with it. */
  private static HitTouch(p: Panel, x: number, y: number) { for (const o of [0, 8]) for (let i = p.Touches.length - 1; i >= 0; i--) { const t = p.Touches[i]; if (x >= t.X - o && y >= t.Y - o && x <= t.X + t.W + o && y <= t.Y + t.H + o) return t.Id; } return null; }
  private Drag(p: Panel, dx: number, dy: number, free = false) {
    if (!p.Held) return; const r = this.dragRaw; r.x = Math.min(this.w - p.W * .5, Math.max(-p.W * .5, r.x + dx)); r.y = Math.min(this.h - 60, Math.max(0, r.y + dy)); p.Kept = true;
    if (free) { this.guide = null; p.X.Jump(r.x); p.Y.Jump(r.y); return; }   // Alt held: no snapping
    const L = this.L, cols: number[] = []; for (const right of [false, true]) for (let c = 0; c < L.cols; c++) cols.push(columnX(L, this.w, right, c, p.W));
    const s = Interact.snap(p, r.x, r.y, this.panels, this.w, this.Bottom, cols, L.mode === 'stack' ? stackDial(this.w, this.h).below : L.top, L.gap);
    this.guide = s.guide.x != null || s.guide.y != null ? s.guide : null; p.X.Jump(s.x); p.Y.Jump(s.y);
  }
  /** A window never comes to rest on the dock: its buttons stay in reach. */
  private AboveDock(p: Panel, x: number, y: number): number {
    const d = this.hud ? this.Of('dock') : null; if (!d || p.Id === 'dock') return y; const a = this.Slot(d); return x < a.x + d.W + 12 && x + p.W > a.x - 12 && y + p.H > a.y - 8 ? Math.max(12, a.y - 10 - p.H) : y;
  }
  /** Where a cockpit window may stand without covering another one: the place asked for, or the nearest free one beside, above or below. */
  private Clear(p: Panel, x: number, y: number): V2 {
    const o = this.panels.filter(q => q !== p && q.Leaving < 0 && q.Id !== 'dock' && Fixed(q.Id) && !q.Held).map(q => ({ x: q.X.To, y: q.Y.To, w: q.W, h: q.H })), g = 14, top = 12, low = this.Bottom - p.H, [le, re] = this.Inner;
    const hits = (a: number, b: number) => o.some(q => a < q.x + q.w - 6 && q.x < a + p.W - 6 && b < q.y + q.h - 6 && q.y < b + p.H - 6); if (!hits(x, y)) return { x, y };
    const xs = [x, ...o.flatMap(q => [q.x + q.w + g, q.x - p.W - g])], ys = [y, ...o.flatMap(q => [q.y + q.h + g, q.y - p.H - g])]; let best: V2 | null = null, far = Infinity;
    for (const a of xs) for (const b of ys) { if (a < 12 || a + p.W > this.w - 12 || b < top || b > low || hits(a, b) || this.AboveDock(p, a, b) !== b) continue; const d = Math.hypot(a - x, b - y) + (a < re && a + p.W > le && Math.abs(a - x) > 60 ? 4000 : 0); if (d < far) { far = d; best = { x: a, y: b }; } }
    return best && far < 4000 ? best : { x, y };   // never into the middle: there the others make room instead (Tidy)
  }
  /** Saved places that have come to overlap (another screen, larger words, a taller window): the windows slide up or down just enough to be read. */
  private Tidy() {
    if (!this.hud) return; const dock = this.Of('dock'), g = 12, l = this.panels.filter(p => p.Leaving < 0 && p.Id !== 'dock' && Fixed(p.Id) && !p.Held).map(p => ({ p, y: p.Y.To })).sort((a, b) => a.y - b.y);
    const side = (a: Panel, b: Panel) => a.X.To < b.X.To + b.W - 6 && b.X.To < a.X.To + a.W - 6; if (!l.some((a, i) => l.some((b, j) => j > i && side(a.p, b.p) && b.y < a.y + a.p.H - 6))) return;
    for (let i = 0; i < l.length; i++) for (let j = 0; j < i; j++) if (side(l[i].p, l[j].p)) l[i].y = Math.max(l[i].y, l[j].y + l[j].p.H + g);
    for (let i = l.length - 1; i >= 0; i--) { const { p } = l[i]; let low = this.Bottom - 4; if (dock && p.X.To < dock.X.To + dock.W + 12 && p.X.To + p.W > dock.X.To - 12) low = dock.Y.To - 10; for (let j = i + 1; j < l.length; j++) if (side(p, l[j].p)) low = Math.min(low, l[j].y - g); l[i].y = Math.min(l[i].y, low - p.H); }
    if (l.some(x => x.y < 12)) return; for (const { p, y } of l) { p.Y.To = y; if (this.still) p.Y.Jump(y); }
  }
  /** `same`: let go where it was pressed. The card may have turned to the front in between, and its button with it. */
  private Up(p: Panel, x: number, y: number, same = false) {
    const was = p.Pressed; p.Pressed = null; if (this.bridge.Holding) { this.bridge.talk(false); return; }   // hold to talk: letting go is the whole press
    if (p.Held) { p.Held = false; this.guide = null; if (p.Kept) { p.Yaw = 0; const k = this.Key(p.Id), was = this.kept.get(k), docks = this.DropIn(p), at = docks ?? (this.hud && Fixed(p.Id) ? this.Clear(p, p.X.V, this.AboveDock(p, p.X.V, p.Y.V)) : { x: p.X.V, y: this.AboveDock(p, p.X.V, p.Y.V) }); p.X.To = at.x; p.Y.To = at.y; if (this.still) { p.X.Jump(at.x); p.Y.Jump(at.y); } this.kept.set(k, { ...at, w: this.w }); if (this.hud && Fixed(p.Id)) this.Flow(); this.Tidy(); this.Save(); if (!was || Math.hypot(was.x - p.X.V, was.y - p.Y.V) > 2) this.ix.toast(IX.toast.saved); } this.Arrange(); this.Home(); this.Rects(); return; }
    if (was != null && (same || was === App.HitTouch(p, x, y))) { Sound.play('cursor'); this.Act(p.Id, was); }
  }

  /** Forgets every position the owner chose (in this screen layout) and lets the windows go back to their own places. */
  private ResetLayout() {
    const m = this.L.mode === 'normal' ? '' : this.L.mode + ':'; for (const k of [...this.kept.keys()]) { const bare = k.startsWith('hud:') ? k.slice(4) : k; if (m ? bare.startsWith(m) : !/^(compact|wide|ultra|stack):/.test(bare)) this.kept.delete(k); }
    this.chat.reset(); this.Save(); for (const p of this.panels) p.Kept = false; this.Flow(); this.Arrange();
    for (const p of this.panels) if (p.Leaving < 0 && p.Id !== 'dock' && !(this.hud && Fixed(p.Id))) { const a = this.Slot(p); p.X.To = a.x; p.Y.To = a.y; if (this.still) { p.X.Jump(a.x); p.Y.Jump(a.y); } }
    Sound.play('tick', .6); this.ix.toast(IX.toast.reset); this.Rects(); this.Home();
  }
  private Report() {
    const f = [...this.frames].sort((a, b) => a - b); this.frames = []; const at = `${this.through ? 'clicks pass' : 'takes clicks'} eye@${this.eye.X.V.toFixed(0)},${this.eye.Y.V.toFixed(0)},r${this.eye.R.V.toFixed(0)}->${this.eye.X.To.toFixed(0)},${this.eye.Y.To.toFixed(0)} ` + this.panels.map(p => `${p.Id}@${p.X.V.toFixed(0)},${p.Y.V.toFixed(0)},${p.W.toFixed(0)}x${p.H.toFixed(0)}`).join(' ');
    return f.length < 5 ? `frames ${f.length}; ${at}` : `frames ${f.length}; median ${f[f.length >> 1].toFixed(2)} ms; p95 ${f[Math.floor(f.length * .95)].toFixed(2)}; p99 ${f[Math.floor(f.length * .99)].toFixed(2)}; max ${f[f.length - 1].toFixed(2)}; over 12 ms ${f.filter(x => x > 12).length}; ${at}`;
  }

  // ======================================================================== the cockpit (Hud.cs)
  private Key(id: string) { const m = this.L.mode === 'normal' ? '' : this.L.mode + ':'; return this.hud && Fixed(id) ? 'hud:' + m + id : m + id; }
  /** Counts the windows that arrive with the cockpit, each a little after the last; -1: not now. */
  private wave = -1;
  private Hud(on: boolean) {
    if (on && this.gate) { this.ShowGate(); return; }
    if (this.hud === on) return; this.hud = on; window.cockpit?.front?.(on); this.fromControls = ''; this.aside = []; this.crowded.clear(); this.hudSince = this._now; this.eye.Hud = on; this.pit.Into.To = on ? 1 : 0; this.pit.Still = this.still; if (this.still) this.pit.Into.Jump(on ? 1 : 0);
    this.orbOver = false; this.orb.hover(false); this.orb.close(); this.canvas.style.cursor = 'default';
    if (on) { for (const p of this.panels) if (p.Kind !== 'approval' && !p.Pinned) p.Dismiss(); this.MovePins(); Sound.play('activate', .8); this.wave = 0; const dock = new Dock(this.e, this.t, id => this.Lit(id), () => this.notices.unread + this.asks.length); dock.Compact = this.L.compactDock; this.Open(dock); this.Fit(); for (const id of ['vitals', 'drives', 'cores', 'links', 'voice', 'world']) this.Widget(id); if (this.live && !this.online) this.askBy = this._now + 25; else this.Demo('today'); this.wave = -1; void this.getReadings().then(x => { if (x) { const r = this.read; r.Cpu = x.cpu; r.Ram = x.ram; r.Gpu = x.gpu; r.Heat = x.heat; if (x.cores.length && performance.now() - this.fast > 1500) r.Cores = x.cores; r.Drives = x.drives; r.Down = x.down; r.Up = x.up; noteNet(x.down, x.up, x.cpu, x.ram); r.Battery = x.battery; r.Charging = x.charging; r.Beat++; for (const id of ['cores', 'drives']) this.Of(id)?.Build(); this.Flow(); this.wake(); } }); }
    else { for (const p of this.panels) if (p.Leaving < 0 && !p.Pinned && p.Kind !== 'approval') p.Dismiss(); this.MovePins(); Sound.play('dismiss'); this.ix.endKeyboard(); this.Fit(); }
    this.Rects(); this.Home(); this.chat.stand();
  }
  private get live() { return this.backend.kind !== 'demo'; }
  /** Whether a control is lit: the dock and the Controls panel both ask (Acts.cs OpenReview, Hud.cs Lit). */
  Lit(id: string): boolean {
    switch (id) {
      case 'screen.follow': return this.screens.follow; case 'screens': return this.screens.screens > 1; case 'hold': return this.bridge.voice.on === 'ptt'; case 'hold.can': return this.bridge.voice.modes.length > 1;
      case 'classic.can': return this.classic && this.online; case 'deep': return this.eye.Deep; case 'type': return this.typing; case 'talk': return this.mic || this.eye.State === State.Listening && !this.preview;
      case 'review': { const r = this.Of('review'); return !!r && r.Leaving < 0 || !!document.querySelector('.settings-overlay'); } case 'hud': return false;
      case 'timer.on': return this.timerOf.On; case 'timer.run': return this.timerOf.Running;
      case 'wake': return this.wakeOn; case 'still': return this.still; case 'mute': return Sound.isMuted(); case 'dim': return this.pit.Dim;
      case 'listen': return this.eye.State === State.Listening; case 'speak': return this.eye.State === State.Speaking; case 'work': return this.eye.State === State.Thinking && !this.eye.Deep;
    }
    if (id === 'show.chat') return this.chat.Open; if (id === 'online') return this.online; if (id === 'homes') return !this.hud || this.Homes;
    if (id.startsWith('type.')) return this.t.Type === Number(id[5]);
    const look = litLook(id); if (look != null) return look;
    if (id === 'side') return settingsStore.get('ui.side', 'true') !== 'false';
    if (id.startsWith('show.')) { const p = this.Of(id.slice(5).replace(/^core:/, 'live:')); return !!p && p.Leaving < 0; }
    return false;
  }
  /** Whether any of the cockpit's own windows is open. */
  private get Homes() { return this.panels.some(p => p.Leaving < 0 && p.Id !== 'dock' && Fixed(p.Id)); }
  private Widget(id: string): boolean {
    let p: Panel | null = null;
    switch (id) {
      case 'vitals': { const v = new VitalsPanel(this.e, this.t, this.read); v.Tall = this.L.mode === 'normal'; p = v; break; } case 'timer': { const c = new TimerPanel(this.e, this.t); c.Clock_ = this.timerOf; p = c; break; } case 'cores': p = new CoresPanel(this.e, this.t, this.read); break; case 'drives': p = new DrivesPanel(this.e, this.t, this.read); break;
      case 'world': { const g = new WorldPanel(this.e, this.t); g.Small = this.LowWorld(g.Col || 440); p = g; break; }
      case 'voice': { const v = new VoicePanel(this.e, this.t); v.Lit = id => this.Lit(id); p = v; break; } case 'links': { const l = new LinksPanel(this.e, this.t); l.Items = this.links; l.Online = this.online; l.Lit = id => this.Lit(id); p = l; break; }
    }
    if (!p) return false; this.Open(p); if (id === 'links') void this.Links(); return true;
  }
  private linksTimer = 0;
  /** What is connected; asked again every ten seconds while the window is up. */
  private async Links() {
    clearTimeout(this.linksTimer); if (!this.online) return; this.linksTimer = window.setTimeout(() => { const p = this.Of('links'); if (p && p.Leaving < 0) void this.Links(); }, 10_000);
    try {
      const s = await this.backend.send('status'); if (!Array.isArray(s?.connectors)) return; const l: [string, string][] = s.connectors.map((x: any) => [String(x.id ?? ''), String(x.state ?? '')]);
      if (JSON.stringify(l) === JSON.stringify(this.links)) return; this.links = l; const p = this.Of('links') as LinksPanel | null; if (p && p.Leaving < 0 && p.Items.length !== l.length) { p.Items = l; p.Build(); this.Flow(); } else if (p) p.Items = l; this.wake();
    } catch (e) { console.warn('links', e); }
  }
  /** Windows that had to go for lack of room, and the screen they didn't fit: they come back when it changes shape or grows. */
  private crowded = new Map<string, { mode: string; area: number }>(); private regrowTimer = 0;
  private Regrow() {
    clearTimeout(this.regrowTimer);
    this.regrowTimer = window.setTimeout(() => {
      if (!this.hud) return;
      for (const [id, was] of [...this.crowded]) {
        const p = this.Of(id); if (p && p.Leaving < 0) { this.crowded.delete(id); continue; }
        if (was.mode === this.L.mode && this.w * this.h <= was.area + 1) continue;
        this.crowded.delete(id); if (id === 'today') { if (!this.live) this.Demo('today'); } else this.Widget(id);
      }
      this.wake();
    }, 350);
  }
  /** Stacks the windows at each side of the cockpit. Any the owner has moved stays where it was put, and the others make room for it. */
  private Flow() {
    if (!this.hud) return; this.Columns(); const L = this.L, gap = L.gap, Bottom = this.Bottom, top = L.mode === 'stack' ? stackDial(this.w, this.h).below : L.top, room = columnRoom(L); const dk = this.Of('dock'); const limit = L.mode === 'stack' && dk ? Bottom - dk.H - 52 : Bottom - 30;   // in stack mode the columns end above the dock
    const taken = this.panels.filter(p => p.Leaving < 0 && Fixed(p.Id) && p.Id !== 'dock' && (p.Kept || this.kept.has(this.Key(p.Id)))).map(p => { const a = p.Held ? { x: p.X.V, y: p.Y.V } : this.Slot(p); return { X: a.x, Y: a.y, W: p.W, H: p.H }; });
    const Free = (p: Panel, x: number): number | null => {
      let y = top; for (let n = 0; n <= taken.length; n++) { if (y + p.H > (dk && dk.Leaving < 0 && x < dk.X.To + dk.W && dk.X.To < x + p.W ? Math.min(limit, dk.Y.To - 4) : limit)) return null; const hit = taken.findIndex(t => x < t.X + t.W + 8 && t.X < x + p.W + 8 && y < t.Y + t.H + gap - 1 && t.Y < y + p.H + gap - 1); if (hit < 0) return y; y = taken[hit].Y + taken[hit].H + gap; }
      return null;
    };
    const used = new Map<string, number>();
    for (const [side, home] of [[LeftSide, false], [RightSide, true]] as [string[], boolean][]) for (const id of side) {
      const p = this.Of(id); if (!p || p.Leaving >= 0 || p.Kept || this.kept.has(this.Key(id))) continue;
      let right = home, col = 0, at: number | null = null;
      for (const r of [home, !home]) { if (L.mode !== 'stack') this.Suit(p, r); for (let c = 0; c < L.cols && at == null; c++) { if ((used.get(`${r}${c}`) ?? 0) >= room) continue; at = Free(p, columnX(L, this.w, r, c, p.W)); if (at != null) { right = r; col = c; } } if (at != null) break; }
      if (at == null) { p.Dismiss(); this.crowded.set(id, { mode: L.mode, area: this.w * this.h }); continue; }                // better one window fewer than two on top of each other
      used.set(`${right}${col}`, (used.get(`${right}${col}`) ?? 0) + 1);
      if (L.band) at = Math.max(at, Math.min(Bottom * .455 - p.H / 2, Bottom - 160 - p.H));   // 32:9: a band level with the dial
      const fresh = p.Age <= 0; p.X.To = columnX(L, this.w, right, col, p.W); p.Y.To = at; if (fresh || this.still) { p.X.Jump(p.X.To); p.Y.Jump(at); } p.Right = right; taken.push({ X: p.X.To, Y: at, W: p.W, H: p.H });
    }
    // what is being read needs the place: these slide out to their own side, and back when it closes
    for (const p of this.panels) if (p.Leaving < 0 && Fixed(p.Id) && p.Id !== 'dock' && !p.Held) {
      const kept = p.Kept || this.kept.has(this.Key(p.Id)), at = kept ? this.Slot(p) : { x: p.X.To, y: p.Y.To }, right = kept ? at.x + p.W / 2 > this.w / 2 : p.X.To + p.W / 2 > this.w / 2, off = this.fold === 2 || this.fold === 1 && right;
      if (off) { p.Away = true; p.X.To = right ? this.w + 60 : -p.W - 60; } else if (p.Away) { p.Away = false; if (kept) { p.X.To = at.x; p.Y.To = at.y; } } if (this.still) p.X.Jump(p.X.To);
    }
    this.Tidy(); this.Rects();
  }
  /** The room between the columns, and between the cards the owner has moved further in, as long as enough of it is left to read in. */
  private get Edges(): [number, number] { return this.Beside(...this.Sides); }
  private get Sides(): [number, number] {
    const [le, re] = this.Inner; if (this.L.mode === 'stack' || this.fold) return [le, re]; let l = le, r = re; const mid = this.w / 2;
    for (const p of this.panels) if (p.Leaving < 0 && Fixed(p.Id) && p.Id !== 'dock' && this.kept.has(this.Key(p.Id)) && !p.Held) { const x = this.Slot(p).x; if (x > mid) r = Math.min(r, x - 8); else if (x + p.W < mid) l = Math.max(l, x + p.W + 8); }
    return r - l >= 760 ? [l, r] : [le, re];
  }
  /** Windows in the middle that the owner put somewhere themselves. */
  private get Floats(): Panel[] { return this.hud && this.L.mode !== 'stack' ? this.panels.filter(p => p.Leaving < 0 && !Fixed(p.Id) && p.Id !== 'review' && p.Kept && !p.Held) : []; }
  /** The wider side of such a window, when a window or the dial still fits there, so nothing lands on top of it. A full page takes all of the room. */
  private Beside(l: number, r: number): [number, number] {
    if (!this.PageOpen) for (const p of this.Floats) { const x = p.X.To, e = x + p.W; if (e <= l || x >= r) continue; const left = x - 8 - l, right = r - e - 8; if (Math.max(left, right) < 458) continue; if (left > right) r = x - 8; else l = e + 8; }
    return [l, r];
  }
  /** How far the cards have stepped aside for what is being read: not at all, the right column, or all of them (narrow screens). */
  private fold: 0 | 1 | 2 = 0;
  private get Inner(): [number, number] { const [l, r] = innerEdges(this.L, this.w); return [l, this.fold ? this.w - 40 : r]; }
  private Fold() {
    const n = this.Readers, chat = !!this.chat?.Open && !this.chat.Kept; let f: 0 | 1 | 2 = 0;
    if (this.hud && this.L.mode === 'stack') f = n.length || chat ? 2 : 0; else if (this.hud && n.length && chat && this.Side) { const [l, r] = this.Beside(...innerEdges(this.L, this.w)); f = r - l - 18 < 440 + 14 + Math.max(...n.map(p => p.Kind === 'page' ? 640 : p.W)) ? 1 : 0; }
    if (f !== this.fold) { this.fold = f; this.Flow(); this.Home(); }
  }
  /** On a narrow screen: where windows and the chat stand, and where the dial goes meanwhile. */
  private get Zone() { const d = stackDial(this.w, this.h), short = this.h < 1200, dk = this.Of('dock'), end = this.Bottom - (dk ? dk.H + 56 : 60); return short ? { l: 188, r: this.w - 46, top: 172, end, dial: [100, (172 + end) / 2, 34] as [number, number, number] } : { l: 46, r: this.w - 46, top: d.below - 30, end, dial: [d.x, d.y, d.r] as [number, number, number] }; }
  /** The window being read while the cockpit is open; the eye moves aside for it. */
  private get Reading(): Panel | null { return this.hud ? [...this.panels].reverse().find(p => p.Leaving < 0 && !Fixed(p.Id)) ?? null : null; }
  // ---- several windows side by side in the middle of the cockpit; the dial makes room under them ----
  private layouts = new Layouts();
  /** Live windows that step back while Controls is open. */
  private aside: string[] = [];
  private get Side() { return settingsStore.get('ui.side', 'true') !== 'false'; }
  private get Windows(): [string, string][] { return [...Hub.Ids.map(id => ['live:' + id, Hub.Name(id)] as [string, string]).filter(([id]) => id !== 'live:pages' || Dock.Pages), ...this.offers.map(o => ['core:' + o.id, o.title] as [string, string])]; }
  private get Readers(): Panel[] { return this.hud ? this.panels.filter(p => p.Leaving < 0 && !Fixed(p.Id) && p.Id !== 'review' && !p.Kept) : []; }
  /** Where the windows in the middle begin: under the crown, and under the status flags when there are any. */
  private get HudTop() { return 136 + (this.bridge.flags.list.length ? 30 : 0); }
  private get PageOpen() { return this.Readers.some(p => p.Kind === 'page'); }
  private get Tiled() { const n = this.Readers.length; if (this.PageOpen) return true; return this.L.mode === 'stack' ? n > 0 : this.Side && (n > 1 || n > 0 && !!this.chat?.Open && !this.chat.Kept); }
  private Aside() { const l = this.aside; this.aside = []; if (!this.hud) return; for (const id of l) if (!(this.Of(id)?.Leaving! < 0)) { const n = id.slice(5); if (this.hub.has(n)) this.hub.open(n); else if (this.online) void this.Send('window.want', { window: n }); } }
  private arranging = false;
  /** Rows of windows, as many beside each other as fit. The lists in them get shorter first; if that isn't enough the oldest window goes. */
  private Arrange(fresh: Panel | null = null) {
    if (this.arranging) return; this.arranging = true;
    try {
      this.Fold(); this.Flags(); if (!this.hud) return;
      for (const p of this.Floats) { const room = Math.max(260, this.Bottom - 282); if (p instanceof LivePanel && p.Room !== room) { p.Room = room; p.Build(); } const a = this.Slot(p); p.Y.To = a.y; if (this.still) p.Y.Jump(a.y); }   // it may have grown since it was put there: never over the dock
      const stack = this.L.mode === 'stack', z = this.Zone;
      const [le, re] = this.Edges, left = stack ? z.l : le + 4, right = Math.min(stack ? z.r : re - 14, this.Tiled ? (this.ChatLeft ?? 1e9) - 14 : 1e9), wide = right - left, top = stack ? z.top + (this.bridge.flags.list.length ? 30 : 0) : this.HudTop, gap = 14; let l = this.Readers; const full = Math.max(260, this.Bottom - 282);
      if (!this.Tiled) { for (const p of l) { if (p instanceof LivePanel && p.Room !== full) { p.Room = full; p.Build(); } if (!p.Held) { const a = this.Slot(p); p.X.To = a.x; p.Y.To = a.y; if (this.still || p === fresh && p.Age <= 0) { p.X.Jump(a.x); p.Y.Jump(a.y); } } } return; }
      const page = l.find((p): p is PagePanel => p instanceof PagePanel);
      // The system stands the app's window in the middle of the screen: the frame goes round it, and what is opened beside it stands over it (TellPage hides the window meanwhile).
      if (page && !stack && window.cockpit?.onSeat) {
        const h = page.Hole, s = page.Seat, mid = this.w / 2, [a, b] = this.Sides, W = Math.max(PagePanel.Least, 2 * Math.min(mid - a - 4, b - 14 - mid)), at = { x: s ? s.x - h.x : mid - W / 2, y: s ? s.y - h.y : top }; page.Fit(W, this.Bottom - 290 - at.y);
        if (!page.Held) { page.X.Jump(at.x); page.Y.Jump(at.y); } l = l.filter(p => p !== page); if (!l.length) return;
      }
      const high = stack ? z.end - top : this.Bottom - (page ? 250 : 350) - top;
      if (page && l.includes(page)) { const rest = l.filter(p => p !== page).reduce((s, p) => s + p.W + gap, 0); page.Fit(wide - rest >= PagePanel.Least ? wide - rest : wide, high);
        // A question that finds no room beside the page stands over it; the page waits underneath (TellPage hides the app's window) and comes back.
        if (rest && wide - rest < PagePanel.Least && l.some(p => p.Kind === 'approval')) { l = l.filter(p => p !== page); if (!page.Held) { page.X.To = left; page.Y.To = top; if (this.still) { page.X.Jump(left); page.Y.Jump(top); } } } } let rows: Panel[][] = [];
      const pack = () => { rows = []; let x = 1e9; for (const p of l) { if (x + p.W > wide + 1) { rows.push([]); x = 0; } rows[rows.length - 1].push(p); x += p.W + gap; } return rows.reduce((s, r) => s + Math.max(...r.map(p => p.H)), 0) + gap * (rows.length - 1); };
      const room = (v: number) => { for (const p of l) if (p instanceof LivePanel && p.Room !== v) { p.Room = v; p.Build(); } };
      for (;;) { const cut = () => l.length > 1 && l.some(p => p instanceof LivePanel && p.Cut); let v = high; room(v); while (pack() > high && !cut() && v > 180) room(v -= 10); if (l.length < 2 || pack() <= high && !cut()) break; const old = l.find(p => p !== fresh && !p.Pinned) ?? l.find(p => p !== fresh); if (!old) break; old.Dismiss(); l = l.filter(p => p !== old); }
      let y = top + Math.max(0, (high - pack()) / 2); for (const r of rows) { const h = Math.max(...r.map(p => p.H)); let x = left + Math.max(0, (wide - r.reduce((s, p) => s + p.W + gap, -gap)) / 2); for (const p of r) { const py = y + (h - p.H) / 2; if (!p.Held) { p.X.To = x; p.Y.To = py; if (p === fresh && p.Age <= 0 || this.still) { p.X.Jump(x); p.Y.Jump(py); } } x += p.W + gap; } y += h + gap; }
    } finally { this.arranging = false; this.Aback(); this.chat?.stand(); }
  }
  /** A card the owner moved in steps outward while a window needs its place, and goes back to where they put it afterwards. */
  private Aback() {
    if (!this.hud || this.L.mode === 'stack') return; const mid = this.w / 2, open = this.Readers;
    for (const p of this.panels) if (p.Leaving < 0 && !p.Away && Fixed(p.Id) && p.Id !== 'dock' && this.kept.has(this.Key(p.Id)) && !p.Held) {
      const a = this.Slot(p); let x = a.x; for (const q of open) if (q.X.To < x + p.W && x < q.X.To + q.W && q.Y.To < p.Y.To + p.H && p.Y.To < q.Y.To + q.H) x = a.x + p.W / 2 > mid ? Math.max(x, q.X.To + q.W + 8) : Math.min(x, q.X.To - p.W - 8);
      x = Math.max(Math.min(a.x, 8), Math.min(Math.max(a.x, this.w - p.W - 8), x)); if (p.X.To !== x) { p.X.To = x; if (this.still) p.X.Jump(x); }
    }
  }
  /** What is open, pinned and moved now, and putting that back. */
  private get Look(): Look { const kept: Record<string, number[]> = {}; for (const [k, v] of this.kept) kept[k] = v.w ? [v.x, v.y, v.w] : [v.x, v.y]; return { open: this.panels.filter(p => p.Leaving < 0 && !['dock', 'review', 'approval', 'live:layouts'].includes(p.Id) && (Fixed(p.Id) || p instanceof LivePanel)).map(p => p instanceof LivePanel && p.Owner === 'core' ? 'core:' + p.Spec.id : p.Id), pins: [...this.pins], kept }; }
  private UseLook(l: Look) {
    this.Hud(true); this.kept.clear(); for (const [k, v] of Object.entries(l.kept)) if (Array.isArray(v) && (v.length === 2 || v.length === 3) && v.every(Number.isFinite)) this.kept.set(k, { x: v[0], y: v[1], w: v[2] }); this.Save(); this.pins = new Set(l.pins.filter(x => typeof x === 'string')); this.SavePins(); this.crowded.clear(); this.aside = []; this.fromControls = '';
    const want = l.open.filter(x => typeof x === 'string'), idOf = (w: string) => w.replace(/^core:/, 'live:'), ids = want.map(idOf);
    for (const p of this.panels) if (p.Leaving < 0 && !['dock', 'approval'].includes(p.Id)) { if (!ids.includes(p.Id)) p.Dismiss(); else { p.Pinned = p.Pinnable && this.pins.has(p.Id); p.Kept = this.kept.has(this.Key(p.Id)); if (p.Kept) { const a = this.Slot(p); p.X.To = a.x; p.Y.To = a.y; } } }
    for (const w of want) if (!(this.Of(idOf(w))?.Leaving! < 0)) this.Demo(w); this.Flow(); this.Arrange(); this.Home(); Sound.play('activate', .6); this.wake();
  }
  private get HudFront(): [number, number, number] {
    if (this.L.mode === 'stack') { const d = stackDial(this.w, this.h); if (this.fold) return this.Zone.dial; return [d.x, d.y, this.eye.Changing ? 160 : this.eye.Deep ? 132 : d.r]; }
    const [l, r] = this.Edges, y = this.Bottom * .455; if (this.PageOpen) return [(l + r) / 2, this.Bottom - 188, 30]; if (this.Tiled) return [(l + r) / 2, this.Bottom - 240, 44]; const fl = this.Floats, apart = this.Sides.join() !== [l, r].join(), p = [...this.panels].reverse().find(o => o.Leaving < 0 && !Fixed(o.Id) && !(apart && fl.includes(o))) ?? null, edge = Math.min(p ? p.X.To : 1e9, this.ChatLeft ?? 1e9); const small = this.L.mode === 'compact';
    if (edge < 1e9) { const room = edge - 20 - l; if (room > 200) return [l + room / 2, y, Math.min(this.eye.Deep ? 118 : 104, room / 2 / 2.45)];
      // No room beside it: small, in the strip between the window and the dock, so it covers none of the window's buttons.
      const d = this.Of('dock'), low = p && d ? p.Y.To + p.H : 0, strip = low ? d!.Y.To - low : 0; return strip >= 36 ? [(l + r) / 2, low + strip / 2, Math.min(44, strip / 2 - 4)] : [(l + r) / 2, this.Bottom - 240, 44]; }
    const cy = this.eye.Deep ? this.Bottom * .475 : y; let rr = this.eye.Changing ? (small ? 160 : 190) : this.eye.Deep ? (small ? 150 : 178) : small ? 104 : 122;
    if (this.zoom > 1) rr = Math.min(rr, Math.max(60, (cy - 132) / 292 * 120));   // larger text: the dial stays clear of the crown
    if (apart) return [(l + r) / 2, cy, Math.min(rr, (r - l) / 4.9)];
    return [small ? (l + r) / 2 : this.w / 2, cy, rr];
  }
  private StepHud(dt: number) {
    const eye = this.eye, pit = this.pit;
    // On battery, left alone for half a minute, the cockpit stops moving and only its readings change, so it costs next to nothing to leave open.
    if (this.hud && (eye.State !== State.Ambient || eye.Deep && !this.held || this.panels.some(p => p.Hover || p.Held))) this.hudSince = this._now; eye.Hud = this.hud && (!this.Saving || this._now - this.hudSince < 30);
    pit.Alive.To = eye.Hud && !this.still ? 1 : 0; pit.Alive.Step(dt); if (pit.Alive.V > .01) pit.Flowing(dt);
    pit.Into.Step(dt); pit.B = this.workBottom; pit.Online = this.online; pit.Mic = this.mic; pit.R = this.read; pit.VoiceState = this.wakeOn ? S.sayWake : S.micClosed; pit.SettleDense(dt);
    const [lx, ly] = eye.Gaze; pit.Lean = this.still ? { x: 0, y: 0 } : { x: lx / .36, y: ly / .30 }; if (pit.Dim) pit.Luma = 0;
    for (const p of this.panels) { const k = p.Id === 'dock' ? [-5, -3] : Fixed(p.Id) ? [-7, -5] : [-12, -7]; p.Drift = this.hud ? { x: pit.Lean.x * k[0], y: pit.Lean.y * k[1] } : { x: 0, y: 0 }; }
    // Every window turns toward the viewer from where it stands, so one the owner moves stays part of the same curve.
    if (this.hud) for (const p of this.panels) if (p.Id !== 'dock' && Fixed(p.Id)) { p.Yaw = Math.min(.32, Math.max(-.32, (p.X.V + p.W / 2 - this.w / 2) / this.w * .80)); p.Pitch = (p.Y.V + p.H / 2 - this.Bottom * .47) / this.Bottom * .42; }
    const v = this.Of('voice') as VoicePanel | null;
    if (v) {
      v.Open_ = this.mic; v.Active = eye.State === State.Listening || eye.State === State.Speaking;
      v.State_ = eye.State === State.Listening ? S.voice.listening : eye.State === State.Thinking ? S.voice.thinking : eye.State === State.Speaking ? S.voice.speaking : this.online ? S.voice.ready : S.coreNotRunning;
      v.Busy = eye.State === State.Thinking; v.Online = this.online; v.Preview = this.preview; v.Desk = this.home?.lane === 'classic'; if (this.home?.state && !v.Active) v.State_ = this.home.state; v.Note = !this.online ? S.voiceNoteOff : v.Desk ? this.home!.note || S.deskNote : this.heard ? S.lastSaid(this.heard.slice(0, 140)) : this.wakeOn ? S.voiceNoteWake : S.voiceNoteKeys(this.typeKey);
    }
    const acc = this.Of('links') as LinksPanel | null; if (acc) acc.Online = this.online; const wd = this.Of('world') as WorldPanel | null; if (wd) wd.Page = this.online && this.bridge.pages.some(p => p.id === 'world');
    // The orb turns at rest too, so pictures keep coming and the cores need not ask for them.
    const turning = this.hud && !this.still && (eye.Hud || eye.Holo); for (const id of ['cores', 'vitals', 'drives']) { const p = this.Of(id) as any; if (p) p.Turning = turning; }
  }

  // ======================================================================== what happens (Acts.cs)
  /** The very first start: a short welcome, once. It stays under "Welcome" in the commands. */
  private First() { try { if (this.opt.quietStart || localStorage.getItem('cockpit.seen')) return; const known = Object.keys(localStorage).some(k => /^(cockpit\.(spatial|pins|backend|layouts)|ui\.)/.test(k)); localStorage.setItem('cockpit.seen', '1'); if (!known && !this.gate) setTimeout(() => { if (!this.gate) this.hub.open('welcome'); }, 1400); } catch { /* no storage: no welcome */ } }
  private Boot() { this.CloseAll(true, true); this.Hud(false); this.hidden = false; this.greeted = false; const eye = this.eye; eye.X.Jump(this.w / 2); eye.Y.Jump(this.h * .45); eye.R.Jump(168); eye.Look(0, 0); eye.Boot(this.still ? null : Sound.playClock('startup')); }
  private Reached(what: string) {
    if (what === 'travel') { const [x, y, r] = this.Rest; this.eye.X.To = x; this.eye.Y.To = y; this.eye.R.To = r; if (!this.greeted) { this.greeted = true; if (this.live && !this.online) this.askBy = this._now + 25; else if (this.opt.rest && !window.cockpit) this.Demo('today'); } }
    if (what === 'set') this.Home();
    if (what === 'ready') { this.Home(); if (this.waiting) { const s = this.waiting; this.waiting = null; this.ShowScene(s); } if (!this.opt.rest) this.Hud(true); else this.ShowPins(); this.First(); }
  }
  /** The Controls window (Kinds.cs Review). Without that kind, Controls opens the settings page. */
  private OpenReview() { if (hasKind('review')) this.OpenKind('review'); else this.opt.openSettings?.(); }
  /** The explainer is going away, so its talk stops too. */
  private Unguide() { if (this.guiding) { this.guiding = false; this.cursor = this.cursorTo = null; this.leaveAt = 0; } if (this.online) void this.Send('guide', { closed: true }); }

  /** Every button, key and command ends here. `from` is the panel id (or "keys", "command", "voice"). Returns "ok" or why not. */
  Act(from: string, id: string): string {
    if (this.gate && !/^(exit|quit|hide|mute|screen\.next|close|close\..*)$/.test(id)) { if (from === 'live:gate' && id === 'b:do:open') { Sound.play('tick', .6); void this.Send('gate.open', { state: this.gate.state }); } else this.ShowGate(); return this.gate.state; }
    this.hudSince = this._now; const eye = this.eye;
    const dismiss = (p: Panel | null) => { if (p && p.Leaving < 0) { p.Dismiss(); Sound.play('dismiss'); this.Rects(); return true; } return false; };
    if (id !== 'close' && this.called.delete(from)) { const p = this.Of(from); if (p) p.Until = Number.MAX_VALUE; }   // the owner is using it, so it stays
    if (from.startsWith('live:') && id.startsWith('b:')) {
      const p = this.Of(from) as LivePanel | null, h = p?.H ?? 0, r = p?.Press(id) ?? null; Sound.play('tick', .6); if (p) this.Refit(p, h); if (!p || !r) { this.wake(); return 'ok'; }
      if (r.block === '!') { if (this.online) this.Want(p.Spec.id.replace(/^core\./, '')); else this.ix.toast(IX.toast.offline, 'warn'); return 'ok'; } const quiet = p.Spec.blocks.some(b => b.key === r.block && (b.type === 'tabs' || b.type === 'calendar'));   // a core may ignore these
      if (p.Owner === 'local') { if (r.values) p.Sent(r.block); this.hub.press(p.Spec.id, r.block, r.item, r.values, r.act, r.on); } else if (this.online && !p.Stale) void this.backend.send('window.act', { window: p.Spec.id, ...r }).then(() => { if (r.values) { p.Sent(r.block); this.ix.toast(LX.sent, 'good'); this.wake(); } }, e => { console.warn('window.act', e); if (quiet) return; this.ix.toast(String(e?.message ?? e).slice(0, 160), 'warn', 5); }); else { Sound.play('warning'); this.ix.toast(IX.toast.offline, 'warn'); } this.wake(); return 'ok';
    }
    const mins = /^timer\.(\d{1,3})$/.exec(id); if (mins && Number(mins[1]) >= 1) { this.timerOf.start(Number(mins[1])); Sound.play('activate', .8); const p = this.Of('timer') as TimerPanel | null; if (p) p.Done = false; this.wake(); return 'ok'; }
    switch (id) {
      case 'task.add': this.TypeLine('task'); break;
      case 'chat': case 'show.chat': case 'open.chat': if (id === 'open.chat') this.chat.open(); else this.chat.toggle(); Sound.play('cursor', .6); break;
      case 'close': { const p = this.Of(from); if (p) { if (p.Kind === 'guide') this.Unguide(); p.Dismiss(); if (p.Pinned && !this.hud) { this.pins.delete(p.Id); this.SavePins(); } Sound.play('dismiss'); this.Rects(); } break; }
      case 'timer.pause': this.timerOf.pause(); Sound.play('tick', .7); break;
      case 'timer.more': this.timerOf.more(5); Sound.play('tick', .7); break;
      case 'timer.stop': this.timerOf.stop(); Sound.play('dismiss'); break;
      case 'pin': { const p = this.Of(from); if (p) this.Pin(p); break; }
      case 'orb.menu': if (this.AtRest) this.orb.toggle(); break;
      case 'hide': if (window.cockpit?.hide) { this.ix.toast(IX.hidden); setTimeout(() => window.cockpit?.hide?.(), 1500); } else this.CloseAll(); break;
      case 'close.last': { const q = [...this.panels].reverse().find(x => x.Leaving < 0 && x.Kind !== 'review' && !(this.hud && Fixed(x.Id))); if (q) { if (q.Kind === 'guide') this.Unguide(); q.Dismiss(); Sound.play('dismiss'); this.Rects(); } break; }
      case 'clear':
        // from Controls in the cockpit: every window round the dial goes, and the same button brings them back
        if (from === 'review' && this.hud) {
          if (this.Homes) { for (const p of this.panels) if (p.Leaving < 0 && p.Id !== 'dock' && p.Id !== 'review') p.Dismiss(); Sound.play('dismiss'); this.Rects(); }
          else for (const w of ['vitals', 'drives', 'cores', 'links', 'voice', 'today', 'world']) this.Demo(w);
        } else this.CloseAll(false);
        break;
      case 'close.top': if (this.chat.Open) { this.chat.close(); break; } { const q = [...this.panels].reverse().find(x => x.Leaving < 0 && x.Id !== 'dock' && !(this.hud && Fixed(x.Id))); if (q) { if (q.Kind === 'guide') this.Unguide(); q.Dismiss(); Sound.play('dismiss'); this.Rects(); } break; }
      case 'palette': this.ix.palette.toggle(); break;
      case 'layout.reset': this.ResetLayout(); break;
      case 'side': settingsStore.set('ui.side', String(!this.Lit('side'))); if (!this.Side) for (const p of this.Readers.slice(0, -1)) p.Dismiss(); this.Arrange(); this.Home(); break;
      case 'screen.follow': void window.cockpit?.followScreen?.(!this.screens.follow).then(s => { this.Screen(s); this.ix.toast(s.follow ? LX.follows : LX.stays, 'good'); }); break;
      case 'hold': this.bridge.mode(this.Lit('hold') ? 'conversation' : 'ptt'); break;
      case 'screen.next': void (window.cockpit?.nextScreen?.() ?? Promise.resolve(1)).then(n => { if (n < 2) this.ix.toast(LX.oneScreen); }); break;
      case 'copy.said': { const t = this.said || this.step || this.heard; if (!t) { this.ix.toast(IX.toast.nothingToCopy); break; } void navigator.clipboard?.writeText(t).then(() => this.ix.toast(IX.toast.copied, 'good'), () => this.ix.toast(IX.toast.nothingToCopy, 'warn')); break; }
      case 'clear.all': if (this.hud) { this.CloseAll(); this.Hud(false); } else this.CloseAll(); break;
      case 'hud': this.Hud(!this.hud); break;
      case 'classic': if (!this.Lit('classic.can')) { this.ix.toast(IX.toast.needsCore, 'warn', 4); return S.coreNotConnected; } void this.backend.send('ui.classic').catch(e => this.ix.toast(String(e?.message ?? e).slice(0, 160), 'warn', 5)); break;
      case 'hud.on': this.Hud(true); break; case 'hud.off': this.Hud(false); break;
      case 'dim': this.pit.Dim = !this.pit.Dim; settingsStore.set('ui.visor', String(this.pit.Dim)); break;
      case 'review': { const c = this.Of('review'); if (c && c.Leaving < 0) { c.Dismiss(); this.Rects(); } else this.OpenReview(); break; }
      case 'settings': this.opt.openSettings?.(); break;
      case 'boot': this.Boot(); break;
      case 'lane': if (this.online) void this.Send('todo', { what: 'lane' }); break;
      case 'talk': if (this.home?.lane === 'classic') { this.ix.toast(S.deskNote, 'warn', 6, [[S.toVoice, () => this.Act('voice', 'lane')]]); break; } if (this.online) void this.Send('listen'); else { Sound.play('warning'); this.ix.toast(IX.toast.needsCore, 'warn', 4); return S.coreNotConnected; } break;
      case 'type': this.TypeLine(); break;
      case 'stop': this.CloseAll(false); if (this.online) void this.Send('stop'); else Sound.play('warning'); break;
      case 'listen': this.Demonstrated(State.Listening, S.demoHeard, ''); if (eye.State === State.Listening) Sound.play('listen'); break;
      case 'speak': this.Demonstrated(State.Speaking, S.demoHeard, S.demoSaid); break;
      case 'work':
        this.preview = true; this.levelDemo = false; this.speakTill = 0; this.cap.To = 0;
        if (eye.Deep) { eye.Relax(); Sound.play('relax'); eye.Set(State.Thinking); } else if (eye.State === State.Thinking) eye.Set(State.Ambient); else { eye.Set(State.Thinking); Sound.play('activate'); } this.Home(); break;
      case 'eye.original': case 'eye.deepLook': this.e.Original = id === 'eye.original'; break;
      case 'deep':
        if (this.online) { void this.Send('deepLook', { on: !this.held }); break; }
        this.preview = true; this.levelDemo = false; this.speakTill = 0; this.cap.To = 0;
        if (eye.Deep) { eye.Relax(); Sound.play('relax'); eye.Set(State.Ambient); } else { eye.Set(State.Thinking); eye.Deepen(this.still ? null : Sound.playClock('advanced')); } this.Home(); break;
      case 'approve': case 'decline': { const p = this.Of('approval') as Approval | null; if (!p || p.Leaving >= 0) break; const key = p.Key, real = !p.Demo; actOnApproval(p, id, (m, a) => !real ? null : m === 'approve' ? this.Approve(key, a) : this.Send(m, a)); this.Rects(); if (real && !(id === 'approve')) { this.Settled(key, 'declined'); if (this.asks.length) this.NextAsk(true); } break; }
      case 'wake': if (!this.online) { Sound.play('warning'); this.ix.toast(IX.toast.needsCore, 'warn', 4); return S.coreNotConnected; } { const on = this.wakeOn = !this.wakeOn; void this.backend.send('settings.set', { key: 'voice.wake', value: on ? 'true' : 'false' }).catch(e => { if (this.wakeOn === on) this.wakeOn = !on; this.ix.toast(String(e?.message ?? e).slice(0, 160), 'warn', 5); this.wake(); }); } break;
      case 'fx.scan': case 'fx.pulse': case 'fx.glitch': case 'fx.shake': case 'fx.flash': effect(id.slice(3) as Effect); break;
      case 'still': this.SetStill(!this.still); settingsStore.set(Keys.still, String(this.still)); break;
      case 'mute': { const on = !Sound.isMuted(); Sound.setMuted(on); settingsStore.set('mute', String(on)); if (!on) Sound.play('tick'); break; }
      case 'exit':
        if (this.exitAt > 0) break; this.CloseAll(true, true); this.Hud(false); eye.Relax(); eye.Set(State.Ambient); if (!this.still) Sound.play('shutdown');
        eye.X.To = this.w / 2; eye.Y.To = this.Bottom - 118; eye.R.To = 1; this.exitAt = this._now + (this.still || Sound.isMuted() ? .4 : 1.9); break;
      default: {
        const gp = this.Of('guide') as GuidePanel | null;
        if (from === 'guide' && gp && (id.startsWith('tab.') || id.startsWith('card.'))) {
          const n = parseInt(id.slice(id.indexOf('.') + 1)); const [ta, ca] = id[0] === 't' ? [n, -1] : [gp.Tab, n]; gp.Go(ta, ca); this.Rects(); Sound.play('tick', .6); if (this.online) void this.Send('guide', { tab: ta, card: Math.max(0, ca) });
        }
        else if (id.startsWith('type.') && id.length === 6) { this.t.Type = Math.min(Inside ? 3 : 2, Math.max(0, Number(id[5]))) as Type; settingsStore.set('ui.type', id[5]); for (const x of [...this.panels]) x.Build(); this.Rects(); this.Flow(); }
        else if (id.startsWith('task.done.')) { Sound.play('done', .6); this.tasks.toggle(id.slice(10)); }
        else if (id.startsWith('sound.')) Sound.play(id.slice(6));
        else if (id.startsWith('show.')) { if (!dismiss(this.Of(id.slice(5).replace(/^core:/, 'live:')))) this.Wanted(id.slice(5)); }
        else if (id.startsWith('page:')) this.OpenPage(id.slice(5));
        else if (id.startsWith('do:')) { if (!this.bridge.run(id.slice(3))) return S.coreNotConnected; }
        else if (id.startsWith('voice:')) { if (!this.bridge.mode(id.slice(6))) return S.coreNotConnected; }
        else if (id.startsWith('say ')) this.Request(id.slice(4).trim());
        else if (id.startsWith('typing ')) { if (!this.typing) this.TypeLine(); this.typed = id.slice(7); this.typedAt = this.typed.length; this.typer.value = this.typed; }
        else if (id.startsWith('pose ')) { const at = parseFloat(id.slice(5)); this.preview = true; eye.Set(State.Thinking); if (!eye.Deep) eye.Deepen(() => at); else eye.DeepClock = () => at; this.Home(); } // holds the change at one moment, for tests
        else if (id.startsWith('point ')) { const g = id.slice(6).split(' ').map(Number); this.leaveAt = 0; this.cursor = { x: g[0], y: g[1] }; this.cursorTo = null; this.wheel = Math.trunc(g[2] || 0); this.wheelAge = 0; }
        else if (id.startsWith('gaze ')) { const g = id.slice(5).split(' ').map(Number); this.gaze = { x: g[0], y: g[1] }; eye.Look(g[0], g[1]); }
        else if (id.startsWith('luma ')) { const v = parseFloat(id.slice(5)); this.pit.Luma = v; for (const x of this.panels) x.Luma = v; }
        else if (id.startsWith('ctl.')) { (this.Of('review') as Review | null)?.Go(id.slice(4)); Sound.play('tick', .6); }
        else if (id.startsWith('go.')) {
          const [to, what = ''] = id.slice(3).split(/:(.*)/s); if (to === 'apps') this.hub.go('apps', what); else if (to === 'device' || to === 'network') this.hub.open(to);
          else if (to === 'world') this.OpenPage('world');
          else if (to === 'account') { const pg = this.bridge.pages.find(p => [p.id, p.title, ...p.words.split(',')].some(w => w.trim().toLowerCase() === what.toLowerCase())) ?? this.bridge.pages.find(p => p.id === 'settings'); if (pg) this.OpenPage(pg.id); else this.hub.open('link'); }
          else if (to === 'drive') { const d = this.read.Drives.find(d => d.Letter === what); if (d) this.hub.go('files', d.Path ?? d.Letter + ':\\'); }
        }
        else if (id.startsWith('open.')) { const w = id.slice(5); const x = this.Of(w); if (!x || x.Leaving >= 0) { if (w === 'review') this.OpenReview(); else this.Wanted(w); } }
        else if (id.startsWith('shut.')) dismiss(this.Of(id.slice(5)));
        else if (actLook(id)) { /* accent, language, text size, contrast: kept in the settings store, applied by main.ts */ }
        else if (id.startsWith('event ')) { const sp = id.indexOf(' ', 6); const n = sp < 0 ? id.slice(6) : id.slice(6, sp); let d: any = {}; try { d = sp < 0 ? {} : JSON.parse(id.slice(sp + 1)); } catch { /* empty */ } this.Event(n, d); } // plays a core event, for tests
        else return 'unknown: ' + id;
      }
    }
    this.wake(); return 'ok';
  }

  private Demonstrated(s: State, heard: string, said: string) {
    const eye = this.eye; if (eye.State === s && this.speakTill > 0) { this.speakTill = this._now - 1; return; } if (eye.Deep) eye.Relax();
    this.levelDemo = this.preview = true; eye.Set(s); this.heard = heard; this.said = said; this.step = ''; this.capAge = 0; this.cap.To = 1; this.capTill = 0; this.speakTill = this._now + 7; this.Home();
  }

  /** Sample contents, always marked as such on screen. System is the exception: its values are live. */
  /** Asked for by the owner: when a card finds no room, the least needed ones on its side give theirs (they return when the screen grows). */
  /** The World card is lower where the dock reaches under its column. */
  private LowWorld(w: number) { const d = this.Of('dock'); return this.L.mode !== 'normal' || (this.w + (d && d.Leaving < 0 ? d.W : 952)) / 2 > this.w - w - 54; }
  private Wanted(what: string) {
    this.Demo(what); if (!this.hud || !Fixed(what)) return;
    for (const o of [...(LeftSide.includes(what) ? LeftSide : RightSide)].reverse()) { if (!this.crowded.has(what)) return; const p = this.Of(o); if (o === what || !p || p.Leaving >= 0 || p.Kept && !this.docked.has(o) || p.Pinned) continue; p.Dismiss(); this.crowded.set(o, { mode: this.L.mode, area: this.w * this.h }); this.crowded.delete(what); this.Demo(what); }
  }
  private Demo(what: string) {
    if (what.startsWith('live:') && this.hub.has(what.slice(5))) { Sound.play('activate', .5); this.hub.open(what.slice(5)); return; }
    if (what.startsWith('core:')) { if (this.online) this.Want(what.slice(5)); return; }
    if (this.Widget(what)) return;
    switch (what) {
      case 'today':
        this.OpenToday(); break;
      case 'knowledge':
        this.OpenKind('knowledge', demoKnowledge()); break;
      case 'guide': if (this.hud) this.Hud(false); this.OpenKind('guide', { ...demoGuide(), Room: this.Bottom - 70 }); break;
      case 'answer': this.OpenKind('answer', demoAnswer()); break;
      case 'approval': this.OpenKind('approval', demoApproval()); break;
      case 'system': { const p = this.OpenKind('system') as Instrument | null; if (p) void this.getReadings().then(x => { if (x) { p.Feed(x); this.wake(); } }); break; }
      case 'research': Sound.play('research', .8); this.OpenKind('research', demoResearch()); break;
      case 'review': this.OpenReview(); break;
      case 'steps':
        if (this.OpenKind('steps', demoSteps())) { this.stepsRun = new DemoStepsRun(this._now, s => Sound.play(s)); Sound.play('task', .7); this.Demonstrate(0); } break;
    }
  }

  private StepTask(dt: number): boolean {
    let m = false; const eye = this.eye;
    if (this.stepsRun) {
      m = true; const s = this.Of('steps') as any; const before = s?.At ?? 0;
      if (!this.stepsRun.tick(this._now, s)) { this.stepsRun = null; this.mark = null; this.cursor = this.cursorTo = null; }
      else if (s.At !== before) this.Demonstrate(s.At);
    }
    if (this.cursorTo) { this.cursorT += dt; const q = Mo.Ease(this.cursorT / .7); const f = this.cursorFrom, to = this.cursorTo; this.cursor = { x: f.x + (to.x - f.x) * q, y: f.y + (to.y - f.y) * q - 28 * Math.sin(q * Math.PI) }; m = true; if (this.cursorT >= .7) this.cursorTo = null; }
    if (this.cursor || this.mark || this.leaveAt > 0) { m = true; this.wheelAge += dt; if (this.leaveAt > 0 && this._now > this.leaveAt) { this.leaveAt = 0; this.mark = null; this.cursor = this.cursorTo = null; this.wheel = 0; } }
    if (this.held) { if (eye.State !== State.Ambient || eye.Changing) this.heldAt = this._now; const was = eye.Parked; eye.Parked = this._now - this.heldAt > 20; const rest = this.Resting; if (rest !== this.rested) { this.rested = rest; this.Home(); m = true; } m = m || was !== eye.Parked || !rest; } else eye.Parked = this.rested = false;
    if (this.press >= 0) { m = true; if ((this.press += dt) > .5) this.press = -1; }
    if (this.mark) { this.markAge += dt; m = m || this.markAge < .6; }
    return m;
  }

  /** Points at a window-sized area, so the frame and pointer can be judged. Nothing is clicked. (the cockpit used the real window in front.) */
  private Demonstrate(i: number) {
    const x = 400, y = 200, w = Math.min(this.w - 10, 1400) - x, hh = Math.min(this.Bottom - 4, 800) - y;
    const a: Mark[] = [{ X: x, Y: y, W: w, H: hh, L: S.marks.window }, { X: x + w * .30, Y: y + 8, W: w * .36, H: 34, L: S.marks.address }, { X: x + w * .34, Y: y + hh * .30, W: w * .30, H: hh * .26, L: S.marks.channel }, { X: x + w * .40, Y: y + hh * .42, W: w * .20, H: hh * .18, L: S.marks.newest }]; const t = a[Math.min(i, 3)];
    this.mark = t; this.markAge = 0; this.cursorFrom = this.cursor ?? { x: this.eye.X.V, y: this.eye.Y.V }; this.cursorTo = { x: t.X + t.W * .5, y: t.Y + t.H * .55 }; this.cursorT = 0;
  }
  /** With deep focus left on and nothing going on, the eye goes back to its small place, still red. */
  private get Resting() { return this.held && this.eye.State === State.Ambient && !this.eye.Changing && this._now - this.heldAt > 5; }
  /** The owner's clip and the change are one thing: the rings unlock on the first word, the wheel turns through it and locks on 'Deep focus'. */
  private static Cued(t: number) { const k: [number, number][] = [[0, 0], [.55, Cue.Unlock], [.75, Cue.DeepCage[0]], [.93, Cue.DeepCage[1]], [1.10, Cue.DeepCage[2]], [1.22, Cue.Spin], [2.12, Cue.Peak], [2.97, Cue.DeepEnd]]; for (let i = 1; i < k.length; i++) if (t < k[i][0]) return k[i - 1][1] + (t - k[i - 1][0]) / (k[i][0] - k[i - 1][0]) * (k[i][1] - k[i - 1][1]); return Cue.DeepEnd + t - 2.97; }
  private async DeepFocus(on: boolean, clip: string | null, gain: number) {
    this.preview = this.levelDemo = false; this.speakTill = 0; this.heldAt = this._now; this.hudSince = this._now; const eye = this.eye;
    if (!on) { this.held = false; if (eye.Deep) { eye.Relax(); Sound.play('relax'); } this.Home(); return; }
    this.held = true; this.cap.To = 0; this.said = this.step = ''; if (eye.Deep) eye.Relax();
    let own = false; if (clip) try { own = await Sound.loadClip('owner.mangekyo', clip); } catch (e) { console.warn('clip', e); }
    let t: () => number; if (own) { Sound.stop(); const c = Sound.playClock('owner.mangekyo', Math.min(2, gain / Math.max(.05, Sound.getVolume()))); t = () => App.Cued(c()); } else t = Sound.playClock('advanced');
    eye.Deepen(this.still ? null : t); this.Home(); this.wake();
  }

  // ---- the cockpit's own pointer, so it is never confused with yours, and the frame around whatever it is working on ----
  private Pointer() {
    const e = this.e; e.Layer(); const away = this.leaveAt > 0 ? Mo.Sat((this.leaveAt - this._now) / .35) : 1;
    const L = (ax: number, ay: number, bx: number, by: number, c: V4, th = 2.4, glow = .35) => { const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy); this.LineQ(ax, ay, len, 18, Math.atan2(dy, dx), c, [1, glow, 0, 0], [len, 18, th, 0], 0); };
    const k = this.mark;
    if (k) {
      const q = Mo.Out(this.markAge / .45); const o = (1 - q) * 40, x = k.X - o, y = k.Y - o, w = k.W + 2 * o, h = k.H + 2 * o, arm = Math.min(34, Math.min(w, h) * .3); let c = al(Tone.Cyan, q * away);
      for (const [px, py, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) { L(px, py, px + arm * sx, py, c); L(px, py, px, py + arm * sy, c); }
      if (this.markKind === 'look') { const u = this.markAge / .8; if (u < 1) { const sy = k.Y + k.H * Mo.Ease(u); c = al(Tone.Cyan, .8 * Math.sin(u * Math.PI)); L(k.X, sy, k.X + k.W, sy, c); } } // one pass down the window, as it is read
      if (k.L && k.L.length > 0 && away > .3) {
        const b = this.t.Set(k.L, Role.Label, 15, 420, 1); const by = y > 44 ? y - 36 : y + h + 60 < this.Bottom ? y + h + 10 : y + 12, bx = x + 6;
        e.Quad(Fx.Glass, bx, by, b.W + 26, 28, al(Tone.Ice, q), [q, 0, .78, 9], [b.W + 26, 28, 1, 0]); e.Quad(Fx.Text, bx + 12 - Pad, by + 4 - Pad, b.TexW, b.TexH, al(Tone.Ice, q), [1, .4, 0, 0], [b.TexW, b.TexH, 0, 0], undefined, b.tex, -1);
      }
    }
    const p = this.cursor; if (!p) return; e.Layer(); const red = this.eye.Red; const hue = lerp4(Tone.Cyan, Tone.Crimson, red); const beat = .5 + .5 * Math.sin((this._now % 100) * 5.2);
    e.Quad(Fx.Disc, p.x - 58, p.y - 58, 116, 116, al(Tone.Black, .34 * away), [34, 1, 0, 0], [116, 0, 0, 0]); // reads on a white page as well as a dark one
    e.Quad(Fx.Glow, p.x - 62, p.y - 62, 124, 124, al(hue, (.42 + .16 * beat) * away));
    e.Quad(Fx.Arc, p.x - 60, p.y - 60, 120, 120, al(hue, .85 * away), [24 + 2 * beat, 2.2, (this._now % 100) * .22, .62], [120, .8, 0, 0]);
    if (this.press >= 0) { const u = this.press / .5; e.Quad(Fx.Arc, p.x - 90, p.y - 90, 180, 180, al(hue, (1 - u) * away), [10 + 66 * Mo.Out(u), 4, 0, 1], [180, 1, 0, 0]); }
    if (this.wheel !== 0 && this.wheelAge < 1.1) for (let i = 0; i < 3; i++) {
      const u = (this.wheelAge * 1.9 + i / 3) % 1; const y = p.y + this.wheel * (34 + 46 * u), o = Math.sin(u * Math.PI) * away * Mo.Sat((1.1 - this.wheelAge) / .25);
      const Leg = (dx: number) => L(p.x, y + this.wheel * 9, p.x + dx, y, al(hue, o), 3, .5); Leg(-15); Leg(15);
    }
    e.Put(Fx.Metal, e.Shape('dart', Forge.dart), mul(scale1((this.press >= 0 && this.press < .12 ? .88 : 1) * 1.35 * Math.max(.01, away)), rotY(.28), translation(p.x, p.y, -20)), lerp4(Pal.Dart, [1, .22, .20, 1], red), [1, 1.1, .25, 0]);
    if (away > .5) {
      const b = this.t.Set(S.pointerName, Role.Label, 13, 120, 1); const x = Math.min(p.x + 30, this.w - b.W - 34), y = p.y + 40 < this.Bottom ? p.y + 34 : p.y - 58;
      e.Quad(Fx.Glass, x, y, b.W + 20, 23, Tone.Ice, [1, 0, .86, 7], [b.W + 20, 23, 1, 0]); e.Quad(Fx.Text, x + 10 - Pad, y + 3 - Pad, b.TexW, b.TexH, Tone.Ice, [1, .4, 0, 0], [b.TexW, b.TexH, 0, 0], undefined, b.tex, -1);
    }
  }

  // ---- what the core reports (Acts.cs Event) ----
  private Event(n: string, d: any) {
    if (n === 'gate') { this.Gate(d); return; } if (this.gate && !['quit', 'volume', 'windows', 'hide', 'approval.close', 'pages', 'actions', 'flags', 'look', 'voice', 'orb'].includes(n)) return;
    if (this.bridge.event(n, d)) return;
    if (n !== 'sound' && n !== 'volume') this.hudSince = this._now; const eye = this.eye; const str = (k: string): string | null => typeof d?.[k] === 'string' ? d[k] : null; const num = (k: string): number | null => typeof d?.[k] === 'number' ? d[k] : null;
    switch (n) {
      case 'scene': if (d?.scene) this.ShowScene(d.scene); break;
      case 'window.open': this.OpenLive(d?.window ?? d, 'core'); break;
      case 'window.patch': this.PatchLive(cleanId(d?.id), d, 'core'); break;
      case 'window.close': { const p = this.Of('live:' + cleanId(d?.id)); if (p instanceof LivePanel && p.Owner === 'core') { p.Dismiss(); this.Rects(); } break; }
      case 'windows': this.offers = (Array.isArray(d?.items) ? d.items.slice(0, 60) : []).map((x: any) => ({ id: cleanId(x?.id), title: String(x?.title ?? x?.id ?? '').slice(0, 60) })).filter((x: { id: string }) => x.id); break;
      case 'home': {
        const l = (v: unknown) => Array.isArray(v) ? v : [], t = (v: unknown, n: number) => typeof v === 'string' ? v.slice(0, n) : ''; this.home = { state: t(d?.state, 60), eye: t(d?.eye, 60), note: t(d?.note, 240), you: t(d?.you, 300), say: t(d?.say, 600), working: l(d?.working).map((v: unknown) => t(v, 60)), lane: t(d?.lane, 10), gauges: l(d?.gauges).slice(0, 10).map((g: any) => ({ label: t(g?.label, 40), value: t(g?.value, 40), none: g?.none === true, fill: Number(g?.fill) || 0, left: g?.left === true })) };
        if (d?.quality) settingsStore.set('n.iface.quality', levelOf(d.quality)); if (typeof d?.colour === 'string') setCoreColour(d.colour); this.tasks.far(l(d?.todos), (what, a) => { this.backend.send('todo', { what, ...a }).catch(e => this.ix.toast(String(e?.message ?? e).slice(0, 160), 'warn', 5)); });
        this.bridge.event('flags', { items: l(d?.flags).filter((f: any) => f?.on === true).map((f: any, i: number) => ({ id: 'f' + i, label: f.label, note: f.note, icon: '', tone: f.tone })) }); break;
      }
      case 'page.show': { const id = str('id'); if (id) this.OpenPage(cleanId(id), (str('title') ?? '').slice(0, 60), (str('section') ?? '').slice(0, 60)); break; }
      case 'page.title': { const p = this.Of('page') as PagePanel | null; if (p && p.Page === str('id')) p.Title = (str('title') ?? p.Title).slice(0, 60); break; }
      case 'page.hide': { const p = this.Of('page') as PagePanel | null; if (p && p.Leaving < 0 && (!str('id') || p.Page === str('id'))) { this.pageTold = this.pageAt = ''; p.Dismiss(); this.Rects(); } break; }
      case 'clear': this.CloseAll(false); break;
      case 'notice': this.Notice(d); break;
      case 'approval.close': { const how = str('how'); this.Settled(str('id') ?? '', how === 'approved' || how === 'declined' || how === 'expired' ? how : 'gone'); break; }
      case 'panels': this.Act('voice', str('op') ?? ''); break;
      case 'core':
        this.preview = false;
        switch (str('state')) {
          case 'open': this.step = str('step') ?? ''; this.levelDemo = false; eye.Set(State.Thinking); break;
          case 'deep': this.step = str('step') ?? ''; this.levelDemo = false; eye.Set(State.Thinking); if (!eye.Deep) eye.Deepen(this.still ? null : Sound.playClock('advanced')); break;
          case 'close': case 'cut': this.step = ''; if (eye.Deep && !this.held) { eye.Relax(); Sound.play('relax'); } if (eye.State === State.Thinking) eye.Set(State.Ambient); break;
        }
        if (this.step.length > 0) { this.said = ''; this.capAge = 0; this.cap.To = 1; this.capTill = 0; } else if (this.said.length === 0) this.cap.To = 0; this.Home(); break;
      case 'task': this.TaskNow(str('title') ?? '', Array.isArray(d?.items) ? d.items.map((x: unknown) => String(x ?? '')) : [], Math.trunc(num('at') ?? 0), str('state') ?? 'working'); break;
      case 'sound': { const s = this.hidden ? null : Sound.mapCoreSound(str('name')); if (s) Sound.play(s); break; }
      case 'volume': Sound.setVolume(num('interface') ?? Sound.getVolume()); if (typeof d?.mute === 'boolean') Sound.setMuted(d.mute); break;
      case 'mood': {
        this.levelDemo = this.preview = false; this.speakTill = 0; const m = (str('mood') ?? '').toLowerCase(), core = coreState(m); const st = m === 'listening' || m === 'transcribing' ? State.Listening : ['thinking', 'memory', 'vision', 'tool', 'starting'].includes(m) ? State.Thinking : m === 'speaking' ? State.Speaking : State.Ambient; eye.Set(st); eye.Core = core; clearTimeout(this.coreTimer); if (core === 'completed') this.coreTimer = window.setTimeout(() => { if (eye.Core === 'completed') { eye.Core = null; this.wake(); } }, 1800);
        if (st === State.Ambient) { if (this.cap.To > 0) this.capTill = this._now + 2.5; } else { this.capTill = 0; if (st === State.Listening) { this.heard = this.said = this.step = ''; this.cap.To = 0; } } this.Home(); break;
      }
      case 'level': this.levelTo = Mo.Sat((num('v') ?? 0) * 1.4); break;
      case 'mic': this.mic = d?.open === true; break;
      case 'caption': {
        const t = str('text') ?? ''; const more = d?.more === true; if (str('who') === 'owner') { this.heard = more ? this.heard + t : t; this.said = ''; if (!more) this.Summon(t); } else { this.said = more ? this.said + t : t; this.step = ''; if (!more) this.capAge = 0; }
        this.cap.To = 1; this.capTill = this._now + 9; this.Home(); break;
      }
      case 'hide': this.hidden = d?.on === true; if (this.hidden) { if (this.typing) this.CloseLine(); this.CloseAll(); Sound.stop(); } break;
      case 'eye': this.e.Original = str('kind') === 'original'; break;
      case 'deepLook': void this.DeepFocus(d?.on === true, str('clip'), num('gain') ?? .9); break;
      case 'pointer.scroll': this.leaveAt = 0; this.wheel = d?.down === true ? 1 : -1; this.wheelAge = 0; break;
      case 'pointer.move': if (this.hud) this.Hud(false); this.leaveAt = 0; this.cursorFrom = this.cursor ?? { x: eye.X.V, y: eye.Y.V }; this.cursorTo = { x: num('x') ?? 0, y: num('y') ?? 0 }; this.cursorT = 0; break;
      case 'pointer.press': this.press = 0; break;
      case 'pointer.mark': if (this.hud) this.Hud(false); this.leaveAt = 0; this.markKind = str('kind') ?? 'box'; this.mark = { X: num('x') ?? 0, Y: num('y') ?? 0, W: num('w') ?? 0, H: num('h') ?? 0, L: str('label') }; this.markAge = 0; break;
      case 'pointer.clear': if (d?.now === true) { this.leaveAt = 0; this.mark = null; this.cursor = this.cursorTo = null; } else if (this.cursor || this.mark) this.leaveAt = this._now + (this.cursor ? 1.8 : Math.max(.35, 1.0 - this.markAge)); break; // it lingers a moment, so the owner sees where it worked
      case 'guide.at': { const gp = this.Of('guide') as GuidePanel | null; if (gp && gp.Leaving < 0) { gp.Talking = true; const t0 = gp.Tab; gp.Go(Math.trunc(num('tab') ?? 0), Math.trunc(num('card') ?? -1)); if (gp.Tab !== t0) { Sound.play('tick', .6); this.Rects(); } this.Lead(); } break; }
      case 'guide.rest': { const g2 = this.Of('guide') as GuidePanel | null; if (g2) g2.Talking = false; if (this.guiding) { this.guiding = false; this.cursorTo = null; this.leaveAt = this._now + .9; } break; }
      case 'settings.open': this.opt.openSettings?.(str('section') ?? undefined); break;
      case 'quit': window.cockpit?.quit(); break;
    }
  }
  /** Takes the pointer to what is being talked about. It moves over the cockpit's own window only, and never touches the owner's mouse. */
  private Lead() { const p = this.Of('guide') as GuidePanel | null; if (!p || p.Leaving >= 0) return; const [ax, ay] = p.Spot(); this.guiding = true; this.mark = null; this.leaveAt = 0; this.cursorFrom = this.cursor ?? { x: this.eye.X.V, y: this.eye.Y.V }; this.cursorTo = { x: p.X.To + ax, y: p.Y.To + ay }; this.cursorT = 0; }

  /** Turns what the core wants shown into the kind of window that suits it (Acts.cs Show). */
  private ShowScene(raw: any) {
    if (this.hidden) return; if (this.eye.Booting && !this.greeted) { this.waiting = raw; return; }
    const s = pascal(raw) as Scene; s.Parts = Array.isArray(s.Parts) ? s.Parts : []; s.Seconds = Math.min(600, Math.max(2, Number(s.Seconds ?? 12))); s.Source = s.Source ?? null;
    const parts = s.Parts as any[]; const of = (t: string) => parts.filter(p => p?.type === t); const one = (t: string) => of(t)[0] ?? null;
    const head = one('headline'); const notes = of('notice'); const body = notes.map(x => String(x.Text ?? '')).join('\n'); const keep = Math.max(s.Seconds, 14);
    const ask = one('ask'); if (ask) { this.Ask(approvalFromAsk(ask, body)); return; }
    const gd = one('guide');
    if (gd) {
      if (this.hud) this.Hud(false); const old = this.Of('guide') as GuidePanel | null; const same = !!old && old.Leaving < 0 && old.G.Title === gd.Title;
      if (!same) for (const x of this.panels) if (x.Leaving < 0 && (x.Kind === 'knowledge' || x.Kind === 'answer' || x.Kind === 'guide')) x.Dismiss();
      const G = { Title: gd.Title ?? '', Line: gd.Line ?? null, Pictures: gd.Pictures ?? [], Tabs: (gd.Tabs ?? []).map((t: any) => ({ Name: t.Name ?? '', Cards: t.Cards ?? [] })), Tab: gd.Tab ?? 0, Card: gd.Card ?? -1 };
      const was = same ? old!.Y.To : 0; const gp = this.OpenKind('guide', { G, Tab: same ? old!.Tab : G.Tab, Card: same ? old!.Card : G.Card, Talking: same && old!.Talking, Source: s.Source, Room: this.Bottom - 70 }) as GuidePanel | null;
      if (gp && same) gp.Y.To = Math.max(54, Math.min(was, this.Bottom - 24 - (gp.Most || gp.H))); if (gp?.Talking) this.Lead(); return;
    }
    const pic = one('portrait');
    if (pic || s.Mode === 'knowledge' && head) { this.OpenKind('knowledge', { Title: pic?.Name ?? head.Text, Line_: pic?.Line ?? head?.Sub ?? '', Image: pic?.Image ?? null, Credit: pic?.Credit ?? null, Facts: one('facts')?.Items ?? [], Body: body, Source: s.Source }, keep + 10); return; }
    const a = one('agenda');
    if (a) { const tl = one('timeline'); this.OpenKind('today', { Items: (a.Items ?? []).map((i: any) => ({ Title: i.Title ?? '', When: i.When ?? null, Note: i.Note ?? null, Tone: i.Tone ?? 'normal' })), Heading: a.Heading ?? '', Line_: tl ? { From: tl.From, To: tl.To, Marks: (tl.Marks ?? []).map((m: any) => ({ At: m.At, Until: m.Until ?? null, Label: m.Label ?? '', Tone: m.Tone ?? 'normal' })) } : null }, s.Mode === 'mission' ? 0 : keep); return; }
    const r = answerFromScene(s); if (!r) return;
    if ('caption' in r) { this.said = r.caption; this.step = ''; this.capAge = 0; this.cap.To = 1; this.capTill = this._now + r.captionSeconds; this.Home(); return; }
    this.OpenKind('answer', r.props, r.seconds);
  }

  // ======================================================================== typing (Typing.cs)
  /** Where the strip stands: under the dial in the cockpit, above the eye otherwise. */
  private get BarAt(): [number, number] { if (this.hud) { const [x, y, r] = this.HudFront, under = y + Cockpit.Size(r) * 262 + 26, d = this.Of('dock'), last = d ? d.Y.To - this.BarH - 14 : under; return this.Reading || this.ChatLeft != null || under > last ? [this.w / 2 - BarW / 2, last] : [x - BarW / 2, under]; } const [, fy, fr] = this.Front; return [this.w / 2 - BarW / 2, fy - fr * 1.9 - 78]; }
  private get BarH() { return 34 + (this.typed.length === 0 ? 28 : this.t.Set(this.typed, Role.Title, 20, BarW - 2 * BarPad, BarLines).H); }

  /** What the line being typed is for: a request, or a new task. */
  private lineFor: '' | 'task' = '';
  private TypeLine(what: '' | 'task' = '') {
    if (this.typing) { this.CloseLine(); return; } if (this.hidden) return;
    if (this.online) void this.Send('warm'); // the model is on a slow disk: start loading it while the owner is still typing
    this.lineFor = what; this.typing = true; this.typed = ''; this.typedAt = 0; this.bar.To = 1; if (this.still) this.bar.Jump(1);
    if (this.capTill > 0 || this.eye.State === State.Ambient) { this.cap.To = 0; this.heard = this.said = this.step = ''; this.capTill = 0; }
    Sound.play('cursor', .7); this.Home(); this.OpenLine();
  }
  private TypeDone() { this.typing = false; this.bar.To = 0; if (this.still) this.bar.Jump(0); this.Home(); this.wake(); }

  /** Sends a request exactly as if it had been said, and shows it as yours. */
  private Request(text: string) {
    const task = this.online ? null : toTask(text); if (task) { this.AddTask(task); return; }
    if (this.Summon(text, true)) { Sound.play('activate', .5); return; }
    this.heard = text; this.said = this.online ? '' : S.coreNotRunningCantDo; this.step = ''; this.cap.To = 1; this.capAge = 0; this.capTill = this._now + (this.online ? 30 : 8); this.preview = false; this.Home(); if (!this.online) { this.hub.future?.scan.wrong('unmet', text); Sound.play('warning'); return; }
    this.backend.send('ask', { text, via: 'typed' }).catch(e => { console.warn('ask', e); this.said = S.didntReach; this.capTill = this._now + 8; this.cap.To = 1; this.Home(); this.wake(); });
  }

  private Bar() {
    const e = this.e; if (this.bar.V < .01) return; const [x, y] = this.BarAt; const q = Mo.Out(this.bar.V), h = this.BarH, tx = x + BarPad, ty = y + 16; e.Layer();
    e.Quad(Fx.Glass, x, y, BarW, h, al(Tone.Ice, this.bar.V), [q, 2, .94, 14], [BarW, h, 1, 1 - this.bar.V]);
    this.LineQ(x + BarW * (1 - q) / 2, y + h, BarW * q, 18, 0, al(this.Accent, this.bar.V), [1, .45, 0, 0], [BarW, 18, 2.4, 0], -3);
    const b = this.typed.length === 0 ? this.t.Set(this.lineFor === 'task' ? IX.live.addHint : S.typeHint, Role.Body, 17, BarW - 2 * BarPad, 1) : this.t.Set(this.typed, Role.Title, 20, BarW - 2 * BarPad, BarLines);
    e.Quad(Fx.Text, tx - Pad, ty - Pad, b.TexW, b.TexH, al(this.typed.length === 0 ? Tone.Faint : Tone.Ice, this.bar.V), [1, .45, 0, 0], [b.TexW, b.TexH, 0, 0], undefined, b.tex, -2);
    // The caret doesn't blink: a blinking one would redraw the screen all the time.
    const c = this.typed.length === 0 ? { X: -3, Y: 0 } : this.t.Caret(this.typed, this.typedAt, Role.Title, 20, BarW - 2 * BarPad);
    if (c.Y < h - 40) this.LineQ(tx + c.X + 1, ty + c.Y + 1, 24, 12, Math.PI / 2, al(this.Accent, this.bar.V), [1, .6, 0, 0], [24, 12, 2, 0], -4);
  }

  /** Tells the core how many of the cockpit's own windows could be closed, so "close that window" reaches your app when there are none. */
  private TellPanels() { const n = this.panels.filter(p => p.Leaving < 0 && p.Kind !== 'review' && p.Id !== 'dock' && !(this.hud && Fixed(p.Id))).length; if (n === this.told || !this.online) return; this.told = n; void this.Send('panels', { n }); }

  /** Real work, step by step, as the core reports it. */
  private TaskNow(title: string, items: string[], at: number, state: string) {
    if (this.hidden || items.length === 0) return; this.stepsRun?.stop(); this.stepsRun = null; this.mark = null; const over = state !== 'working'; const o = this.Of('steps') as any;
    const same = o && o.Leaving < 0 && !o.Demo && o.Title === title && o.Items?.length === items.length && o.Items.every((x: string, i: number) => x === items[i]);
    if (same) { if (at > o.At && !over) Sound.play('tick'); o.At = at; o.State = state; o.Until = over ? this._now + taskSeconds(state) : Number.MAX_VALUE; }
    else this.OpenKind('steps', { Title: title, Items: items, At: at, State: state }, taskSeconds(state));
  }

  // ---- the text box that holds the keyboard while you type. Nothing typed is written to disk. ----
  private typingInput() {
    const tb = this.typer;
    const changed = () => { let v = tb.value.replace(/[\u0000-\u001f\u007f]/g, ''); if (v.length > 1000) v = v.slice(0, 1000); if (v !== tb.value) tb.value = v; this.typed = v; this.typedAt = tb.selectionStart ?? v.length; this.wake(); };
    tb.addEventListener('input', changed); tb.addEventListener('select', changed); tb.addEventListener('keyup', changed); tb.addEventListener('click', changed);
    tb.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') { ev.preventDefault(); this.CloseLine(); }
      else if (ev.key === 'Enter') { ev.preventDefault(); const t = tb.value.trim(); this.CloseLine(); if (t.length > 0) { this.past = this.past.filter(x => x !== t); this.past.push(t); if (this.past.length > 30) this.past.shift(); if (this.lineFor === 'task') this.AddTask(t); else this.Request(t); } }
      else if (ev.key === 'ArrowUp' && this.hist > 0) { ev.preventDefault(); tb.value = this.past[--this.hist]; tb.selectionStart = tb.selectionEnd = tb.value.length; changed(); }
      else if (ev.key === 'ArrowDown' && this.hist < this.past.length) { ev.preventDefault(); tb.value = ++this.hist === this.past.length ? '' : this.past[this.hist]; tb.selectionStart = tb.selectionEnd = tb.value.length; changed(); }
    });
    tb.addEventListener('blur', () => { if (this.typing) this.CloseLine(false); });
  }
  private OpenLine() {
    const tb = this.typer; const [x, y] = this.BarAt; tb.style.left = `${x * this.k}px`; tb.style.top = `${y * this.k}px`; tb.style.width = `${BarW * this.k}px`; tb.style.height = `${64 * this.k}px`;
    tb.value = ''; this.hist = this.past.length; window.cockpit?.setClickThrough(false); this.through = false; window.cockpit?.focus(true); tb.focus(); setTimeout(() => tb.focus(), 30);
  }
  private CloseLine(giveBack = true) {
    const tb = this.typer; this.typing = false; tb.value = ''; tb.style.left = '-2000px'; if (document.activeElement === tb) tb.blur(); if (giveBack) window.cockpit?.focus(false); this.TypeDone();
  }
}
