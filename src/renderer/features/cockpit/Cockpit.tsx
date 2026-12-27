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
import { activityLine, lastError, stageCore, turnWords } from '../stage/Stage';
import { saveHomeStyle } from '../../services/homeStyle';
import { DOCK_H, Dock, PANEL_TITLE, dockWidth, type DockAction } from './Dock';
import { HudDial, HudFrame, dialScale } from './HudFrame';
import { FOLD_BELOW, PANEL_HEIGHT, PANEL_IDS, PANEL_WIDTH, ROOM, SIDE_GAP, layoutPanels, panelTurn, readOpenPanels, saveOpenPanels, togglePanel, type PanelId, type Placed } from './panelHost';
import { ck, type CockpitKey } from './strings';
import { AccountsPanel, accountsHeight, useAccounts } from './panels/AccountsPanel';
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
const DIAL_S = dialScale(DIAL_R);
/** Under the dial: where the type bar and the words of the turn start. */
const UNDER_DIAL = CENTRE.y + DIAL_S * 262 + 26;
const DOCK_TOP = STAGE.h - DOCK_H - 40;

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
export function fitStage(w: number, h: number): { scale: number; x: number; y: number; frame: { lift: number; distance: number } } {
  const scale = Math.max(0.01, Math.min(w / STAGE.w, h / STAGE.h));
  const x = (w - STAGE.w * scale) / 2;
  const y = (h - STAGE.h * scale) / 2;
  const shellPx = DIAL_R * scale;
  // orbFraming moves the camera back in a short box; undo that, the cockpit sets the size itself.
  const back = h < 720 ? 1.3 : h < 860 ? 1.16 : 1;
  const liftPx = h / 2 - (y + CENTRE.y * scale);
  return { scale, x, y, frame: { lift: Math.round(liftPx) / Math.max(1, h), distance: Math.round((distanceFor(shellPx / (Math.max(1, h) / 2)) / back) * 100) / 100 } };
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
}

export function Cockpit({ jarvis, ipc, core, sub, wakeHeard, metrics, metricsError = '', memories, hub, hubOpen, onHubClose, onCommand, onDetails, drawerOpen, assemble = 1, covered = false }: Props) {
  const { state } = jarvis;
  const client = useMemo(() => ipc ?? sharedIpc(), [ipc]);
  const section = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const orb = useRef<Orb | null>(null);
  const [box, setBox] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [now, setNow] = useState(() => new Date());
  const [centre, setCentre] = useState(CENTRE);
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
  const lineOpen = state.connection === 'online' || state.connection === 'connecting' || state.connection === 'starting';
  const busy = state.turn !== 'idle' || state.botSpeaking;
  const { you, say } = turnWords(state);
  const activity = activityLine(state, core, sub, wakeHeard);
  const deskNote = deskLine(jobs, ready);
  const urgent = core === 'error' || core === 'approval' || Boolean(lastError(state));
  const quiet = (core === 'offline' || core === 'idle') && !wakeHeard && state.background.count === 0;
  const laneNote = urgent ? '' : jobs.length ? deskNote : classic && quiet ? deskNote || lx('lane.stageNote') : '';
  const second = stepLine(say, laneNote, activity, core, urgent);
  // ITACHI has no bar at rest: it opens for typing. Here it also stands whenever one of its controls is needed
  // (Stop, hang up, hold-to-talk), so nothing the classic home can do is out of reach.
  const barOpen = typing || busy || voiceOn || state.voice === 'starting' || lineOpen || jobs.length > 0;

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

  const fit = useMemo(() => fitStage(box.w, box.h), [box.w, box.h]);
  const folded = fit.scale < FOLD_BELOW;

  // The dial follows where the orb really is.
  useEffect(() => {
    if (covered) return;
    const read = () => {
      const info = orb.current?.screenInfo();
      if (!info || !info.r) return;
      const x = (info.x - fit.x) / fit.scale;
      const y = (info.y - fit.y) / fit.scale;
      setCentre((c) => (Math.abs(c.x - x) < 0.5 && Math.abs(c.y - y) < 0.5 ? c : { x, y }));
    };
    const timer = setInterval(read, 400);
    return () => clearInterval(timer);
  }, [fit.scale, fit.x, fit.y, covered]);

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

  const count = accounts.list?.length ?? 0;
  const heights = useMemo(() => ({ ...PANEL_HEIGHT, accounts: accountsHeight(count) }), [count]);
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
    { id: 'close', label: ck('dockClose'), on: false, onPress: () => void saveHomeStyle('classic') },
  ];
  const engine = engineChip(state.connection);
  const time = dateFormat({ hour: 'numeric', minute: '2-digit' }).format(now);
  const date = dateFormat({ weekday: 'long', day: 'numeric', month: 'long' }).format(now);
  const stateWord = t(`core.${shown}` as MessageKey);
  const lang = language();
  const dockW = dockWidth(PANEL_IDS.length + actions.length);
  // In the window's own pixels: under the dial, down to the dock.
  const under = { top: Math.round(fit.y + UNDER_DIAL * fit.scale), bottom: Math.round(box.h - (fit.y + DOCK_TOP * fit.scale) + 6), left: Math.round(fit.x + centre.x * fit.scale) };

  const panel = (p: Placed) => {
    const s = slot(p.id, p.side, p.y, p.height, () => toggle(p.id));
    switch (p.id) {
      case 'system':
        return <SystemPanel key={p.id} ipc={client} {...s} />;
      case 'cores':
        return <CoresPanel key={p.id} ipc={client} {...s} />;
      case 'storage':
        return <StoragePanel key={p.id} ipc={client} {...s} />;
      case 'accounts':
        return <AccountsPanel key={p.id} ipc={client} accounts={accounts} {...s} />;
      default:
        return <VoicePanel key={p.id} stateId="nx-stage-state" state={stateWord} micOpen={sub.mic !== 'off'} live={voiceOn || state.botSpeaking} level={level} hint={classic ? lx('lane.micOff') : ck('voiceHint')} {...s} />;
    }
  };

  return (
    <section ref={section} className="nx-home ck-home" aria-label={assistantName()} data-core={shown} data-hub={hubOpen ? 'true' : undefined} data-drawer={drawerOpen ? 'true' : undefined} data-folded={folded ? 'true' : undefined} style={{ '--ck-scale': fit.scale } as CSSProperties}>
      <OrbLayer state={shown} levels={jarvis.levels} agents={toolsLive} memories={memories ?? 0} label={stateWord} frame={fit.frame} onOrb={(o) => (orb.current = o)} assemble={assemble} covered={covered} pictures={pictures} />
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
          {!hubOpen && <HudDial cx={centre.x} cy={centre.y} s={DIAL_S} now={now} />}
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
        {you && !barOpen && (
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
