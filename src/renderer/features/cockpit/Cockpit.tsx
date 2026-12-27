/**
 * The cockpit home (ITACHI adoption plan, wave 3): the Jarvis orb inside the dial, the frame, the
 * crown with the clock and two status chips, the standing panels down both sides, the words of
 * the turn under the dial, the dock, and the same command bar the classic home has. It takes the
 * same props as the classic home (`Stage`) and is shown in its place when the user chooses it.
 *
 * Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License,
 * Copyright (c) 2026 the ITACHI project. The stage, every place and every measure are ITACHI's own
 * (`src/Itachi.Spatial/Hud.cs`, `App.cs`, `Typing.cs`): a 1920 wide stage, the eye at 45.5% of its
 * height with radius 122, columns 54 from the sides, the dock 40 above the bottom, the type bar and
 * the words of the turn 26 under the dial.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { dateFormat, language, t, type MessageKey } from '../../i18n';
import { assistantName } from '../../i18n/name';
import type { CoreState, Subsystems } from '../../state/coreState';
import type { Jarvis } from '../../hooks/useJarvis';
import type { IpcClient } from '../../services/ipc';
import { ipc as sharedIpc } from '../../services/ipc';
import type { SystemMetrics } from '../../types/ipc';
import type { VisualHub } from '../../services/visual/hub';
import { useLane } from '../../services/lane';
import { motionOn } from '../../services/motionKit';
import { Glass } from '../../components/cockpit/Glass';
import { OrbLayer } from '../home/OrbLayer';
import { useMadePictures } from '../home/useMadePictures';
import { orbExtent, type Orb } from '../home/orbScene';
import { WorkspaceHub } from '../workspaces/WorkspaceHub';
import { LaneSwitch } from '../lane/LaneSwitch';
import { deskLine } from '../lane/DeskStatus';
import { useDesk } from '../lane/useDesk';
import { lx } from '../lane/strings';
import { CommandBar } from '../stage/CommandBar';
import { activityLine, lastError, stageCore, turnWords, turnWordsWhole } from '../stage/Stage';
import { saveHomeStyle } from '../../services/homeStyle';
import { DOCK_H, Dock, PANEL_TITLE, SHORT, dockWidth, type DockAction } from './Dock';
import { HudDial, HudFrame, dialScale } from './HudFrame';
import { DOCK_PANELS, FOLD_BELOW, PANEL_HEIGHT, PANEL_IDS, PANEL_WIDTH, ROOM, SIDE_GAP, hudFront, layoutPanels, panelTurn, readOpenPanels, readingPlace, saveOpenPanels, togglePanel, type PanelId, type Placed } from './panelHost';
import { ck, type CockpitKey } from './strings';
import { AccountsPanel, accountsHeight, useAccounts } from './panels/AccountsPanel';
import { AnswerPanel, answerStay } from './panels/AnswerPanel';
import { CONTROLS_W, ControlsPanel, controlsHeight, type ControlGroup } from './panels/ControlsPanel';
import { TodayPanel, todayLayout, useToday } from './panels/TodayPanel';
import { CoresPanel } from './panels/CoresPanel';
import { StepsPanel } from './panels/StepsPanel';
import { StoragePanel } from './panels/StoragePanel';
import { SystemPanel } from './panels/SystemPanel';
import { VoicePanel } from './panels/VoicePanel';

/** ITACHI's stage: 1920 wide; the height is the work area of a 1080 screen. Everything is laid out in these pixels and scaled to the window. */
export const STAGE = { w: 1920, h: 1040 };
/** Where the centre sits (45.5% down) and the radius ITACHI gives its eye there. */
export const CENTRE = { x: STAGE.w / 2, y: STAGE.h * 0.455 };
export const DIAL_R = 122;
/** The Jarvis orb stands where ITACHI's iris does: this part of the eye's radius. The eye's own rings are drawn round it. */
export const ORB_PART = 0.6;
const DOCK_TOP = STAGE.h - DOCK_H - 40;
/** Tone.Cyan of ITACHI's `Motion.cs`: the cockpit's accent, and the hue its orb takes. */
export const COCKPIT_BLUE = 0x2494ff;
/** Deep focus: the gold of `--ck-gold`. */
export const COCKPIT_GOLD = 0xffa326;
/** A reply this long or longer is read in the Answer panel; a shorter one is a caption (ITACHI's `Acts.cs`). */
export const ANSWER_FROM = 110;
export const ANSWER_W = 480;
const REST = { x: CENTRE.x, y: CENTRE.y, r: DIAL_R };
/** Controls: a button per panel and Close all, four across; three for the look. */
const CONTROLS_H = controlsHeight([
  { cols: 4, buttons: { length: PANEL_IDS.length + 1 } },
  { cols: 3, buttons: { length: 3 } },
]);

export type Front = { x: number; y: number; r: number };

/** The Answer panel's height for its text: about 52 letters a line, at most what stands above the type bar. */
export function answerHeight(text: string): number {
  const lines = text.split('\n').reduce((n, part) => n + Math.max(1, Math.ceil(part.length / 52)), 0);
  return Math.min(544, 48 + Math.min(24, lines) * 24 + 8 + 24);
}

/** The camera distance at which the orb's shell is `part` of half the box's height. */
export function distanceFor(part: number): number {
  let near = 2.2;
  let far = 60;
  for (let i = 0; i < 40; i += 1) {
    const mid = (near + far) / 2;
    if (orbExtent(mid) > part) near = mid;
    else far = mid;
  }
  return (near + far) / 2;
}

/** The stage's scale and offset in a box, and the orb's frame that makes its shell the eye's size at the eye's place. */
export function fitStage(w: number, h: number, front: Front = REST): { scale: number; x: number; y: number; frame: { lift: number; distance: number; shift: number } } {
  const scale = Math.max(0.01, Math.min(w / STAGE.w, h / STAGE.h));
  const x = (w - STAGE.w * scale) / 2;
  const y = (h - STAGE.h * scale) / 2;
  const shellPx = ORB_PART * front.r * scale;
  // orbFraming moves the camera back in a short box; undo that, the cockpit sets the size itself.
  const back = h < 720 ? 1.3 : h < 860 ? 1.16 : 1;
  const liftPx = h / 2 - (y + front.y * scale);
  const shiftPx = x + front.x * scale - w / 2;
  return { scale, x, y, frame: { lift: Math.round(liftPx) / Math.max(1, h), distance: Math.round((distanceFor(shellPx / (Math.max(1, h) / 2)) / back) * 100) / 100, shift: Math.round(shiftPx) / Math.max(1, w) } };
}

const MIC_CHIP: Record<Subsystems['mic'], CockpitKey> = { off: 'chipMicOff', open: 'chipMicOpen', hearing: 'chipHearing' };

/** The right tag: whether the core answers, never a guess. Amber when it does not, as in ITACHI. */
export function engineChip(connection: Jarvis['state']['connection']): { key: CockpitKey; tone?: 'amber' } {
  if (connection === 'online') return { key: 'chipOnline' };
  if (connection === 'error') return { key: 'chipError', tone: 'amber' };
  if (connection === 'starting' || connection === 'connecting') return { key: 'chipStarting' };
  return { key: 'chipOffline', tone: 'amber' };
}

/** What stands under the dial as the second line: the reply, or else the step being worked on. Nothing at rest. */
export function stepLine(say: string, note: string, activity: string, core: CoreState, urgent: boolean): string {
  if (say) return say;
  if (note) return note;
  const resting = core === 'idle' || core === 'offline' || core === 'completed';
  return urgent || !resting ? activity : '';
}

const pageStorage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

interface Props {
  jarvis: Jarvis;
  ipc?: IpcClient;
  core: CoreState;
  sub: Subsystems;
  wakeHeard: boolean;
  metrics: SystemMetrics | null;
  metricsError?: string;
  memories: number | null;
  hub: VisualHub;
  hubOpen: boolean;
  onHubClose: () => void;
  onCommand?: (text: string) => boolean;
  onDetails: () => void;
  drawerOpen: boolean;
  assemble?: number;
  covered?: boolean;
  /** For the sample page only: start in deep focus or with Controls open. */
  preview?: { deep?: boolean; controls?: boolean; answer?: boolean };
}

export function Cockpit({ jarvis, ipc, core, sub, wakeHeard, metrics, metricsError = '', memories, hub, hubOpen, onHubClose, onCommand, onDetails, drawerOpen, assemble = 1, covered = false, preview }: Props) {
  const { state } = jarvis;
  const client = useMemo(() => ipc ?? sharedIpc(), [ipc]);
  const section = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const orb = useRef<Orb | null>(null);
  const [box, setBox] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [now, setNow] = useState(() => new Date());
  const [front, setFront] = useState<Front>(REST);
  const [deep, setDeep] = useState(Boolean(preview?.deep));
  const [dim, setDim] = useState(false);
  const [controls, setControls] = useState(Boolean(preview?.controls));
  const [open, setOpen] = useState<PanelId[]>(() => readOpenPanels(pageStorage()));
  const [typing, setTyping] = useState(false);

  const { desk, jobs, ready } = useDesk(ipc);
  const pictures = useMadePictures(ipc, state.messages);
  const madeFiles = useMemo(() => state.messages.flatMap((m) => (m.file ? [m.file] : [])), [state.messages]);
  const accounts = useAccounts(client);
  const shown = stageCore(core, jobs.length);
  const toolsLive = Math.max(sub.tools.length, jobs.length);
  const classic = useLane() === 'classic';
  const voiceOn = state.voice === 'on';
  const busy = state.turn !== 'idle' || state.botSpeaking;
  const { you, say } = turnWords(state);
  const activity = activityLine(state, core, sub, wakeHeard);
  const deskNote = deskLine(jobs, ready);
  const urgent = core === 'error' || core === 'approval' || Boolean(lastError(state));
  const quiet = (core === 'offline' || core === 'idle') && !wakeHeard && state.background.count === 0;
  const laneNote = urgent ? '' : jobs.length ? deskNote : classic && quiet ? deskNote || lx('lane.stageNote') : '';
  // A long reply is read in the Answer panel; one that was closed, or that was there when the cockpit opened, is not shown again.
  const whole = turnWordsWhole(state).say;
  const longSay = whole.length >= ANSWER_FROM ? whole : '';
  const [gone, setGone] = useState(preview?.answer ? '' : longSay);
  const answerOn = Boolean(longSay) && gone !== longSay && !controls;
  // As in ITACHI, the words of a turn stay a short while after it and then leave: nothing stands under the dial at rest.
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (busy) {
      setFresh(true);
      return;
    }
    const timer = setTimeout(() => setFresh(false), Math.max(5, say.length / 14) * 1000);
    return () => clearTimeout(timer);
  }, [busy, say]);
  const second = stepLine(answerOn || !fresh ? '' : say, laneNote, activity, core, urgent);
  // ITACHI has no bar at rest: it opens for typing. Here it also stands while a turn or a desk job runs,
  // so Stop is always in reach.
  const barOpen = typing || busy || jobs.length > 0;

  // The box the cockpit has (the drawer takes part of the window when open).
  useEffect(() => {
    const el = section.current;
    if (!el) return;
    // A box not laid out yet (no size) keeps the window's size.
    const read = () => {
      if (el.clientWidth && el.clientHeight) setBox({ w: el.clientWidth, h: el.clientHeight });
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // The clock: once a second only while the home is in view.
  useEffect(() => {
    if (covered) return;
    setNow(new Date());
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(clock);
  }, [covered]);

  // One thing is read at a time, and the centre moves aside for it (ITACHI's `Reading` and `HudFront`).
  const readH = controls ? CONTROLS_H : answerOn ? answerHeight(longSay) : 0;
  const readW = controls ? CONTROLS_W : ANSWER_W;
  const reading = useMemo(() => (readH ? { ...readingPlace(readW, readH, STAGE.w, STAGE.h), width: readW, height: readH } : null), [readW, readH]);
  const target = useMemo(() => hudFront(reading, deep, STAGE.w, STAGE.h), [reading, deep]);
  useEffect(() => {
    if (!motionOn() || typeof requestAnimationFrame !== 'function') {
      setFront(target);
      return;
    }
    let raf = 0;
    let from: Front | null = null;
    const began = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - began) / 520);
      const e = 1 - (1 - k) ** 3;
      setFront((was) => {
        from ??= was;
        return { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, r: from.r + (target.r - from.r) * e };
      });
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);

  const fit = useMemo(() => fitStage(box.w, box.h, front), [box.w, box.h, front]);
  const folded = fit.scale < FOLD_BELOW;
  const centre = front;
  const dialS = dialScale(front.r);

  // A new long reply closes Controls; it leaves by itself once it has been up long enough after the turn.
  useEffect(() => {
    if (longSay) setControls(false);
  }, [longSay]);
  useEffect(() => {
    if (!answerOn || busy) return;
    const timer = setTimeout(() => setGone(longSay), answerStay(longSay) * 1000);
    return () => clearTimeout(timer);
  }, [answerOn, busy, longSay]);

  // Parallax (plan row U20): each layer moves its own small amount against the pointer (ITACHI's `Lean`).
  useEffect(() => {
    const el = section.current;
    if (!el || !motionOn()) return;
    let raf = 0;
    let px = 0;
    let py = 0;
    const apply = () => {
      raf = 0;
      stage.current?.style.setProperty('--ck-px', px.toFixed(3));
      stage.current?.style.setProperty('--ck-py', py.toFixed(3));
    };
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      px = Math.max(-1, Math.min(1, ((e.clientX - r.left) / Math.max(1, r.width)) * 2 - 1));
      py = Math.max(-1, Math.min(1, ((e.clientY - r.top) / Math.max(1, r.height)) * 2 - 1));
      if (!raf) raf = requestAnimationFrame(apply);
    };
    el.addEventListener('pointermove', onMove);
    return () => {
      el.removeEventListener('pointermove', onMove);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  // Type on the dock opens the bar with the caret in it.
  useEffect(() => {
    if (typing) bar.current?.querySelector<HTMLElement>('textarea, input[type="text"]')?.focus();
  }, [typing]);

  const toggle = useCallback((id: PanelId) => {
    setOpen((was) => {
      const next = togglePanel(was, id);
      saveOpenPanels(pageStorage(), next);
      return next;
    });
  }, []);

  const today = useToday(client, open.includes('today') && !covered);
  const todayH = todayLayout(today.rows ?? []).height;
  const count = accounts.list?.length ?? 0;
  const heights = useMemo(() => ({ ...PANEL_HEIGHT, accounts: accountsHeight(count), today: todayH }), [count, todayH]);
  const { placed } = useMemo(() => layoutPanels(open, folded, ROOM, heights), [open, folded, heights]);
  const slot = (id: PanelId | 'steps', side: 'left' | 'right', y: number, height: number, onClose?: () => void) => {
    const width = id === 'steps' ? PANEL_WIDTH.storage : PANEL_WIDTH[id];
    const x = side === 'left' ? SIDE_GAP : STAGE.w - SIDE_GAP - width;
    const turn = panelTurn(x, y, width, height, STAGE.w, STAGE.h);
    return { place: { x, y, width, height }, side, yaw: (Math.abs(turn.yaw) * 180) / Math.PI, pitch: turn.pitch, origin: centre, onClose };
  };
  // What is being worked on stands in the right column, under what is already there.
  const stepsY = placed.filter((p) => p.side === 'right').reduce((y, p) => Math.max(y, p.y + p.height + ROOM.gap), ROOM.top);
  const steps = sub.tools.slice(-5);
  const stepsHeight = 74 + steps.length * 30;
  const showSteps = steps.length > 0 && !folded && stepsY + stepsHeight <= ROOM.bottom;

  const level = useCallback(() => {
    const lv = jarvis.levels();
    return Math.max(lv.mic, lv.bot);
  }, [jarvis]);
  const send = (text: string) => {
    if (!onCommand?.(text)) jarvis.send(text);
  };
  const warmed = useRef(false);
  useEffect(() => {
    warmed.current = false;
  }, [classic]);
  const onTyping = () => {
    if (warmed.current) return;
    if (classic) {
      warmed.current = true;
      void desk.warm();
    } else if (state.connection === 'offline') {
      warmed.current = true;
      void ipc?.invoke('voice-beta:start', {}).catch(() => undefined);
    }
  };

  const openControls = (on: boolean) => {
    // One thing is read at a time: Controls takes the Answer's place.
    if (on) setGone(longSay);
    setControls(on);
  };
  const showAll = (ids: readonly PanelId[]) =>
    setOpen(() => {
      saveOpenPanels(pageStorage(), ids);
      return [...ids];
    });
  const groups: ControlGroup[] = [
    {
      label: ck('controlsShow'),
      cols: 4,
      buttons: [...PANEL_IDS.map((id) => ({ id, label: ck(SHORT[id]), on: open.includes(id), onPress: () => toggle(id) })), { id: 'none', label: ck('closeAll'), onPress: () => showAll([]) }],
    },
    {
      label: ck('controlsLook'),
      cols: 3,
      buttons: [
        { id: 'deep', label: ck('shortDeep'), on: deep, onPress: () => setDeep((was) => !was) },
        { id: 'dim', label: ck('darkVisor'), on: dim, onPress: () => setDim((was) => !was) },
        { id: 'classic', label: ck('classicHome'), onPress: () => void saveHomeStyle('classic') },
      ],
    },
  ];

  // ITACHI's two keys: Ctrl+Alt+V talks, Ctrl+Alt+Space types. Only while the cockpit is in view.
  const keys = useRef({ talk: () => {}, type: () => {} });
  keys.current = { talk: () => (classic || state.voice === 'starting' ? undefined : voiceOn ? jarvis.stopVoice() : jarvis.startVoice()), type: () => setTyping(true) };
  useEffect(() => {
    if (covered || hubOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.altKey || e.repeat) return;
      if (e.code === 'KeyV') keys.current.talk();
      else if (e.code === 'Space') keys.current.type();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [covered, hubOpen]);

  // Talk does what the bar's microphone does; Type opens the bar; Close leaves the cockpit.
  const actions: DockAction[] = [
    {
      id: 'talk',
      label: classic ? lx('lane.micOff') : state.voice === 'starting' ? t('voice.starting') : voiceOn ? t('voice.stop') : t('voice.start'),
      on: voiceOn,
      off: (classic && !voiceOn) || state.voice === 'starting',
      onPress: () => (voiceOn ? jarvis.stopVoice() : jarvis.startVoice()),
    },
    { id: 'type', label: ck('dockType'), on: typing, onPress: () => setTyping((was) => !was) },
    { id: 'deep', label: ck('dockDeep'), on: deep, onPress: () => setDeep((was) => !was) },
    { id: 'controls', label: ck('dockControls'), on: controls, onPress: () => openControls(!controls) },
    { id: 'close', label: ck('dockClose'), on: false, onPress: () => void saveHomeStyle('classic') },
  ];
  const engine = engineChip(state.connection);
  const time = dateFormat({ hour: 'numeric', minute: '2-digit' }).format(now);
  const date = dateFormat({ weekday: 'long', day: 'numeric', month: 'long' }).format(now);
  const stateWord = t(`core.${shown}` as MessageKey);
  const lang = language();
  const dockW = dockWidth(DOCK_PANELS.length + actions.length);
  // In the window's own pixels: under the dial, down to the dock.
  // Beside something being read they stand in the middle, under whichever ends lower.
  const underY = Math.max(front.y + dialS * 262 + 26, reading ? reading.y + reading.height + 26 : 0);
  const under = { top: Math.round(fit.y + underY * fit.scale), bottom: Math.round(box.h - (fit.y + DOCK_TOP * fit.scale) + 6), left: Math.round(fit.x + (reading ? STAGE.w / 2 : front.x) * fit.scale) };
  const readSlot = () => {
    const r = reading!;
    const turn = panelTurn(r.x, r.y, r.width, r.height, STAGE.w, STAGE.h);
    return { place: { x: r.x, y: r.y, width: r.width, height: r.height }, side: 'right' as const, yaw: (Math.abs(turn.yaw) * 180) / Math.PI, pitch: turn.pitch, origin: centre };
  };

  const panel = (p: Placed) => {
    const s = slot(p.id, p.side, p.y, p.height, () => toggle(p.id));
    switch (p.id) {
      case 'system':
        return <SystemPanel key={p.id} ipc={client} {...s} />;
      case 'cores':
        return <CoresPanel key={p.id} ipc={client} {...s} />;
      case 'storage':
        return <StoragePanel key={p.id} ipc={client} {...s} />;
      case 'today':
        return <TodayPanel key={p.id} data={today} {...s} />;
      case 'accounts':
        return <AccountsPanel key={p.id} ipc={client} accounts={accounts} {...s} />;
      default:
        return <VoicePanel key={p.id} stateId="nx-stage-state" state={stateWord} micOpen={sub.mic !== 'off'} live={voiceOn || state.botSpeaking} level={level} hint={classic ? lx('lane.micOff') : ck('voiceHint')} {...s} />;
    }
  };

  return (
    <section ref={section} className="nx-home ck-home" aria-label={assistantName()} data-core={shown} data-hub={hubOpen ? 'true' : undefined} data-drawer={drawerOpen ? 'true' : undefined} data-dim={dim ? 'true' : undefined} data-folded={folded ? 'true' : undefined} style={{ '--ck-scale': fit.scale, '--nx-deep': deep ? 1 : 0 } as CSSProperties}>
      <OrbLayer state={shown} levels={jarvis.levels} agents={toolsLive} memories={memories ?? 0} label={stateWord} frame={fit.frame} tint={deep ? COCKPIT_GOLD : COCKPIT_BLUE} onOrb={(o) => (orb.current = o)} assemble={assemble} covered={covered} pictures={pictures} />
      <div className="ck-visor" />
      {/* The state for a screen reader, whichever panels are open. */}
      <p className="nx-visually-hidden" aria-live="polite">
        {stateWord}
      </p>
      {hubOpen && (
        <div className="nx-home-hub">
          <WorkspaceHub hub={hub} onClose={onHubClose} ipc={ipc} onExplain={jarvis.cue} metrics={metrics} metricsError={metricsError} madeFiles={madeFiles} messages={jarvis.state.messages} />
        </div>
      )}
      <div ref={stage} className="ck-stage" style={{ width: STAGE.w, height: STAGE.h, transform: `translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})` }}>
        <svg width={STAGE.w} height={STAGE.h} viewBox={`0 0 ${STAGE.w} ${STAGE.h}`} aria-hidden="true">
          <HudFrame w={STAGE.w} b={STAGE.h} />
          {!hubOpen && <HudDial cx={centre.x} cy={centre.y} s={dialS} now={now} />}
        </svg>
        <div className="ck-crown ck-par ck-par-clock" lang={lang}>
          <div className="ck-crown-name">{assistantName()}</div>
          <Glass className="ck-clock" chamfer={22}>
            <div className="ck-clock-time">{time}</div>
            <div className="ck-clock-date">{date}</div>
          </Glass>
        </div>
        {/* U14: small true facts beside the clock. */}
        <div className="ck-chip ck-chip-left ck-par ck-par-clock" data-on={sub.mic !== 'off' ? 'true' : undefined} role="status" lang={lang}>
          <svg width="15" height="15" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M10 2.5a2.6 2.6 0 0 0-2.6 2.6v4.6a2.6 2.6 0 0 0 5.2 0V5.1A2.6 2.6 0 0 0 10 2.5ZM5 9.5a5 5 0 0 0 10 0M10 14.5v3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <span>{ck(MIC_CHIP[sub.mic])}</span>
        </div>
        <div className="ck-chip ck-chip-right ck-par ck-par-clock" data-tone={engine.tone} role="status" lang={lang}>
          <svg width="15" height="15" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M2.5 8a11 11 0 0 1 15 0M5.2 11a7 7 0 0 1 9.6 0M8 14a3 3 0 0 1 4 0M10 16.6h.01" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <span>{ck(engine.key)}</span>
        </div>
        {!hubOpen && !covered && (
          <div className="ck-depth ck-par ck-par-panels">
            {placed.map(panel)}
            {reading && controls && <ControlsPanel groups={groups} onClose={() => setControls(false)} {...readSlot()} />}
            {reading && !controls && answerOn && <AnswerPanel title={ck('answerTitle')} body={longSay} onClose={() => setGone(longSay)} {...readSlot()} />}
            {showSteps && <StepsPanel status="working" steps={steps.map((text) => ({ text, state: 'now' as const }))} {...slot('steps', 'right', stepsY, stepsHeight)} />}
          </div>
        )}
        {!hubOpen && !covered && <Dock open={open} onToggle={toggle} actions={actions} style={{ left: (STAGE.w - dockW) / 2, top: DOCK_TOP }} />}
      </div>

      {/* Under the dial, as in ITACHI: the type bar, then what was heard and what is said, each on its own strip of glass. */}
      <div className="ck-under" style={{ top: under.top, bottom: under.bottom, left: under.left }} lang={lang}>
        {barOpen && (
          <div
            ref={bar}
            className="ck-typebar"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && typing) setTyping(false);
            }}
          >
            {!covered && <LaneSwitch />}
            <CommandBar jarvis={jarvis} ipc={ipc} covered={covered} classic={classic} desk={desk} jobs={jobs} onSend={send} onTyping={onTyping} />
          </div>
        )}
        {/* With the bar open there is room for one strip: the reply or the step. */}
        <div className="ck-captions" data-short={barOpen ? 'true' : undefined}>
        {you && fresh && !barOpen && (
          <p className="ck-caption ck-caption-you" title={you}>
            {you}
          </p>
        )}
        {second && (
          <p className="ck-caption ck-caption-say" title={second}>
            {second}
            {(core === 'error' || lastError(state)) && !laneNote && !say && (
              <button type="button" className="nx-link-btn" onClick={onDetails}>
                {t('stage.details')}
              </button>
            )}
          </p>
        )}
        </div>
      </div>
    </section>
  );
}

export { PANEL_TITLE };
