/**
 * The cockpit home (ITACHI adoption plan, wave 3): the Jarvis orb inside the dial, the frame, the
 * crown with the clock and two status chips, the standing panels down both sides, the words of
 * the turn under the dial, the dock, and the same command bar the classic home has. It takes the
 * same props as the classic home (`Stage`) and is shown in its place when the user chooses it.
 *
 * Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License,
 * Copyright (c) 2026 the ITACHI project: the arrangement (plan rows U12 to U20, U45).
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
import { Dial } from '../../components/cockpit/Dial';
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
import { Dock, PANEL_TITLE } from './Dock';
import { Frame } from './Frame';
import { FOLD_BELOW, PANEL_WIDTH, layoutPanels, readOpenPanels, saveOpenPanels, togglePanel, type PanelId, type Placed } from './panelHost';
import { ck, type CockpitKey } from './strings';
import { AccountsPanel } from './panels/AccountsPanel';
import { CoresPanel } from './panels/CoresPanel';
import { StepsPanel } from './panels/StepsPanel';
import { StoragePanel } from './panels/StoragePanel';
import { SystemPanel } from './panels/SystemPanel';
import { VoicePanel } from './panels/VoicePanel';

export const STAGE = { w: 1600, h: 900 };
/** Where the centre sits on the stage and how large the dial is, as in ITACHI's cockpit. */
export const CENTRE = { x: 800, y: 366 };
export const DIAL_R = 190;
/** The orb's outer shell, as a part of the dial's radius: it stays inside the turning arcs. */
const ORB_IN_DIAL = 0.6;
const EDGE = 36;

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

/** The stage's scale and offset in a box, and the orb's frame that puts its shell inside the dial. */
export function fitStage(w: number, h: number): { scale: number; x: number; y: number; frame: { lift: number; distance: number } } {
  const scale = Math.max(0.01, Math.min(w / STAGE.w, h / STAGE.h));
  const x = (w - STAGE.w * scale) / 2;
  const y = (h - STAGE.h * scale) / 2;
  const shellPx = ORB_IN_DIAL * DIAL_R * scale;
  // orbFraming moves the camera back in a short box; undo that, the cockpit sets the size itself.
  const back = h < 720 ? 1.3 : h < 860 ? 1.16 : 1;
  const liftPx = h / 2 - (y + CENTRE.y * scale);
  return { scale, x, y, frame: { lift: Math.round(liftPx) / Math.max(1, h), distance: Math.round((distanceFor(shellPx / (Math.max(1, h) / 2)) / back) * 100) / 100 } };
}

const MIC_CHIP: Record<Subsystems['mic'], CockpitKey> = { off: 'chipMicOff', open: 'chipMicOpen', hearing: 'chipHearing' };

/**
 * How many lines of the reply fit under the dial (0 to 3): a caption is never cut through a line.
 * `room` is the height between the dial and the dock, in pixels; the state line and the user's
 * own words come first.
 */
export function sayLines(room: number, hasYou: boolean): number {
  const left = room - 24 - (hasYou ? 34 : 0) - 14;
  return Math.max(0, Math.min(3, Math.floor(left / 21)));
}

/** The right chip: the engine's own state, never a guess. */
export function engineChip(connection: Jarvis['state']['connection']): { key: CockpitKey; tone?: 'good' | 'amber' } {
  if (connection === 'online') return { key: 'chipOnline', tone: 'good' };
  if (connection === 'error') return { key: 'chipError', tone: 'amber' };
  if (connection === 'starting' || connection === 'connecting') return { key: 'chipStarting' };
  return { key: 'chipOffline' };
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
  const foot = useRef<HTMLDivElement>(null);
  const [footHeight, setFootHeight] = useState(140);
  const orb = useRef<Orb | null>(null);
  const [box, setBox] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [now, setNow] = useState(() => new Date());
  const [centre, setCentre] = useState(CENTRE);
  const [open, setOpen] = useState<PanelId[]>(() => readOpenPanels(pageStorage()));

  const { desk, jobs, ready } = useDesk(ipc);
  const pictures = useMadePictures(ipc, state.messages);
  const madeFiles = useMemo(() => state.messages.flatMap((m) => (m.file ? [m.file] : [])), [state.messages]);
  const shown = stageCore(core, jobs.length);
  const toolsLive = Math.max(sub.tools.length, jobs.length);
  const classic = useLane() === 'classic';
  const voiceOn = state.voice === 'on';
  const { you, say } = turnWords(state);
  const activity = activityLine(state, core, sub, wakeHeard);
  const deskNote = deskLine(jobs, ready);
  const urgent = core === 'error' || core === 'approval' || Boolean(lastError(state));
  const quiet = (core === 'offline' || core === 'idle') && !wakeHeard && state.background.count === 0;
  const laneNote = urgent ? '' : jobs.length ? deskNote : classic && quiet ? deskNote || lx('lane.stageNote') : '';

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

  // The dock and the command bar keep their own size; the words of the turn get the room above them.
  useEffect(() => {
    const el = foot.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const read = () => setFootHeight(el.offsetHeight);
    read();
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

  // Parallax (plan row U20): each layer moves a different small amount against the pointer.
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

  const toggle = useCallback((id: PanelId) => {
    setOpen((was) => {
      const next = togglePanel(was, id);
      saveOpenPanels(pageStorage(), next);
      return next;
    });
  }, []);

  const { placed } = useMemo(() => layoutPanels(open, folded), [open, folded]);
  const hasLeft = placed.some((p) => p.side === 'left');
  const hasRight = placed.some((p) => p.side === 'right');
  const slot = (p: Placed) => ({
    place: { x: p.side === 'left' ? EDGE : STAGE.w - EDGE - PANEL_WIDTH, y: p.y, width: PANEL_WIDTH, height: p.height },
    side: p.side,
    yaw: 16,
    origin: centre,
    onClose: () => toggle(p.id),
  });
  // What is being worked on stands in the right column, under what is already there.
  const stepsY = placed.filter((p) => p.side === 'right').reduce((y, p) => Math.max(y, p.y + p.height + 18), 78);
  const steps = sub.tools.slice(-5);
  const stepsHeight = 74 + steps.length * 30;
  const showSteps = steps.length > 0 && !folded && stepsY + stepsHeight <= 800;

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

  const engine = engineChip(state.connection);
  const time = dateFormat({ hour: 'numeric', minute: '2-digit' }).format(now);
  const date = dateFormat({ weekday: 'long', day: 'numeric', month: 'long' }).format(now);
  const stateWord = t(`core.${shown}` as MessageKey);
  // The words sit under the dial and above the dock, whatever the window's shape.
  const wordsTop = Math.round(fit.y + (CENTRE.y + DIAL_R + 56) * fit.scale);
  const lines = sayLines(box.h - (footHeight + 24) - wordsTop, Boolean(you));
  const lang = language();

  const panel = (p: Placed) => {
    const s = slot(p);
    switch (p.id) {
      case 'system':
        return <SystemPanel key={p.id} ipc={client} {...s} />;
      case 'cores':
        return <CoresPanel key={p.id} ipc={client} {...s} />;
      case 'storage':
        return <StoragePanel key={p.id} ipc={client} {...s} />;
      case 'accounts':
        return <AccountsPanel key={p.id} ipc={client} {...s} />;
      default:
        return <VoicePanel key={p.id} state={stateWord} micOpen={sub.mic !== 'off'} live={voiceOn || state.botSpeaking} level={level} {...s} />;
    }
  };

  return (
    <section ref={section} className="nx-home ck-home" aria-labelledby="ck-state" data-core={shown} data-hub={hubOpen ? 'true' : undefined} data-drawer={drawerOpen ? 'true' : undefined} data-folded={folded ? 'true' : undefined}>
      <OrbLayer state={shown} levels={jarvis.levels} agents={toolsLive} memories={memories ?? 0} label={stateWord} frame={fit.frame} onOrb={(o) => (orb.current = o)} assemble={assemble} covered={covered} pictures={pictures} />
      <div className="ck-visor" />
      {hubOpen && (
        <div className="nx-home-hub">
          <WorkspaceHub hub={hub} onClose={onHubClose} ipc={ipc} onExplain={jarvis.cue} metrics={metrics} metricsError={metricsError} madeFiles={madeFiles} messages={jarvis.state.messages} />
        </div>
      )}
      <div ref={stage} className="ck-stage" style={{ transform: `translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})` }}>
        <svg className="ck-par ck-par-frame" width={STAGE.w} height={STAGE.h} viewBox={`0 0 ${STAGE.w} ${STAGE.h}`} aria-hidden="true">
          <Frame w={STAGE.w} h={STAGE.h} centre={centre} reach={DIAL_R + 62} leftEdge={hasLeft && !hubOpen ? EDGE + PANEL_WIDTH : undefined} rightEdge={hasRight && !hubOpen ? STAGE.w - EDGE - PANEL_WIDTH : undefined} />
        </svg>
        {!hubOpen && (
          <svg width={STAGE.w} height={STAGE.h} viewBox={`0 0 ${STAGE.w} ${STAGE.h}`} aria-hidden="true">
            <Dial cx={centre.x} cy={centre.y} r={DIAL_R} now={now} />
          </svg>
        )}
        <div className="ck-crown ck-par ck-par-clock" lang={lang}>
          <div className="ck-crown-name">{assistantName()}</div>
          <Glass className="ck-clock">
            <div className="ck-clock-time">{time}</div>
            <div className="ck-clock-date">{date}</div>
          </Glass>
          <div className="ck-chip ck-chip-left" data-on={sub.mic !== 'off' ? 'true' : undefined} role="status">
            <i aria-hidden="true" />
            {ck(MIC_CHIP[sub.mic])}
          </div>
          <div className="ck-chip ck-chip-right" data-tone={engine.tone} role="status">
            <i aria-hidden="true" />
            {ck(engine.key)}
          </div>
        </div>
        {!hubOpen && !covered && (
          <div className="ck-depth ck-par ck-par-panels">
            {placed.map(panel)}
            {showSteps && (
              <StepsPanel
                status="working"
                steps={steps.map((text) => ({ text, state: 'now' as const }))}
                place={{ x: STAGE.w - EDGE - PANEL_WIDTH, y: stepsY, width: PANEL_WIDTH, height: stepsHeight }}
                side="right"
                yaw={16}
                origin={centre}
              />
            )}
          </div>
        )}
      </div>

      <div className="ck-words" style={{ top: wordsTop, bottom: footHeight + 24 }} lang={lang}>
        <div className="ck-status">
          <h2 id="ck-state" className="ck-state" aria-live="polite">
            {stateWord}
          </h2>
          <p className="ck-activity">
            <span title={laneNote || activity || undefined}>{laneNote || activity || ' '}</span>
            {(core === 'error' || lastError(state)) && !laneNote && (
              <button type="button" className="nx-link-btn" onClick={onDetails}>
                {t('stage.details')}
              </button>
            )}
          </p>
        </div>
        {you && (
          <p className="ck-caption ck-caption-you" title={you}>
            <span className="ck-caption-who">{t('chat.you')}</span>
            {you}
          </p>
        )}
        {say && lines > 0 && (
          <p className="ck-caption ck-caption-say" title={say} style={{ WebkitLineClamp: lines, lineClamp: lines } as CSSProperties}>
            {say}
          </p>
        )}
      </div>
      <div ref={foot} className="ck-foot" lang={lang}>
        <div className="ck-foot-row">
          {!hubOpen && !covered && <Dock open={open} onToggle={toggle} />}
          {!covered && <LaneSwitch />}
        </div>
        <CommandBar jarvis={jarvis} ipc={ipc} covered={covered} classic={classic} desk={desk} jobs={jobs} onSend={send} onTyping={onTyping} />
      </div>
    </section>
  );
}

export { PANEL_TITLE };
