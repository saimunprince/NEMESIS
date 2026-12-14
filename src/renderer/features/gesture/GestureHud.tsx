import { useEffect, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { GestureMachine, WHEEL, type Prefs, type Pt, type Snapshot } from './machine';
import { startTracker as realTracker, TrackerError, type HandTracker, type StartTracker } from './tracker';
import '../../styles/gesture-hud.css';

/**
 * The gesture window (`?mode=gesture`): a small see-through square the main process keeps centred
 * on the pointer (electron/services/gesture-control.js). It watches the hand, tells the main
 * process what the hand asks for, and draws a ring so the user can see what it understood.
 * Clicks pass through it; it has nothing to press.
 */

type HudSend = (message: unknown) => void;
const bridgeSend: HudSend = (message) => window.electronAPI?.send?.('gesture:hud', message);

/** Readings for the hand panel in the Visual hub go out at most this often. */
const TELEMETRY_MS = 80;
const IDLE: Snapshot = { mode: 'none', pinch: 0, arming: 0, wheel: -1, action: '', actionAt: 0 };
const same = (a: Snapshot, b: Snapshot) => a.mode === b.mode && a.wheel === b.wheel && a.actionAt === b.actionAt && Math.abs(a.arming - b.arming) < 0.04 && Math.abs(a.pinch - b.pinch) < 0.08;

/** The hand as the user sees it in a mirror: 21 x,y pairs and the box around them. */
export function mirrored(hand: readonly Pt[]): { points: number[]; box: { x: number; y: number; w: number; h: number } } {
  const points: number[] = [];
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const p of hand.slice(0, 21)) {
    const x = Math.min(1, Math.max(0, 1 - p.x));
    const y = Math.min(1, Math.max(0, p.y));
    points.push(x, y);
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { points, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } };
}

export function GestureHud({ ipc, send = bridgeSend, startTracker = realTracker }: { ipc: IpcClient; send?: HudSend; startTracker?: StartTracker }) {
  const [view, setView] = useState<Snapshot>(IDLE);

  useEffect(() => {
    let alive = true;
    let tracker: HandTracker | null = null;
    let machine: GestureMachine | null = null;
    let shown = IDLE;
    let lastTelemetry = 0;
    let frames = 0;
    let fps = 0;
    let fpsAt = performance.now();

    const off = ipc.on('gesture:to-hud', (msg) => {
      if (!machine) return;
      if (msg.t === 'cursor') machine.setCursor(msg.x, msg.y, msg.aspect);
      else if (msg.t === 'prefs') machine.setPrefs(msg.prefs);
      else if (msg.t === 'yield') machine.yield(performance.now());
    });

    const onHand = (hand: Pt[] | null, inferMs: number) => {
      if (!alive || !machine || !tracker) return;
      const now = performance.now();
      const cmds = machine.step(hand, now, tracker.camAspect);
      if (cmds.length) send({ t: 'cmds', list: cmds });
      frames += 1;
      if (now - fpsAt >= 1000) {
        fps = Math.round((frames * 1000) / (now - fpsAt));
        frames = 0;
        fpsAt = now;
      }
      const snap = machine.snapshot(now);
      if (now - lastTelemetry >= TELEMETRY_MS) {
        lastTelemetry = now;
        const seen = hand ? mirrored(hand) : { points: null, box: null };
        send({ t: 'telemetry', data: { mode: snap.mode, points: seen.points, box: seen.box, pinch: snap.pinch, fps, inferMs, action: snap.action, actionAt: snap.actionAt } });
      }
      if (!same(snap, shown)) {
        shown = snap;
        setView(snap);
      }
    };

    void (async () => {
      const init = await ipc.invoke('gesture:hud-init');
      if (!alive) return;
      const prefs: Prefs = init && 'prefs' in init ? init.prefs : { reach: 'medium', naturalScroll: false };
      const hasScreen = Boolean(init && 'cursor' in init);
      machine = new GestureMachine(prefs, init && 'aspect' in init ? init.aspect : 16 / 9, init && 'cursor' in init ? init.cursor : { x: 0.5, y: 0.5 });
      if (!hasScreen) {
        // The main process did not recognise this window: nothing here may move the mouse.
        send({ t: 'error', message: t('ghud.failed') });
        return;
      }
      try {
        const started = await startTracker(onHand);
        if (!alive) {
          started.close();
          return;
        }
        tracker = started;
        send({ t: 'ready', delegate: started.delegate });
      } catch (err) {
        if (alive) send({ t: 'error', message: t(err instanceof TrackerError && err.reason === 'camera' ? 'ghud.noCamera' : 'ghud.failed') });
      }
    })();

    return () => {
      alive = false;
      off();
      tracker?.close();
    };
  }, [ipc, send, startTracker]);

  return <Ring view={view} />;
}

const C = 160;
const WHEEL_R = 104;

/** What the hand is doing, drawn round the pointer. Nothing is drawn while no hand is in control. */
export function Ring({ view }: { view: Snapshot }) {
  const { mode } = view;
  if (mode === 'none') return <div className="nx-ghud" data-mode="none" data-testid="gesture-hud" />;
  const armLen = 2 * Math.PI * 30;
  return (
    <div className="nx-ghud" data-mode={mode} data-testid="gesture-hud">
      <svg viewBox="0 0 320 320" aria-hidden="true">
        {mode === 'arming' && (
          <>
            <circle className="nx-ghud-track" cx={C} cy={C} r={30} />
            <circle className="nx-ghud-arm" cx={C} cy={C} r={30} strokeDasharray={`${armLen * view.arming} ${armLen}`} transform={`rotate(-90 ${C} ${C})`} />
          </>
        )}
        {(mode === 'hover' || mode === 'press' || mode === 'right') && (
          <>
            <circle className="nx-ghud-ring" cx={C} cy={C} r={mode === 'hover' ? 26 - view.pinch * 8 : 13} />
            {mode !== 'hover' && <circle className="nx-ghud-fill" cx={C} cy={C} r={8} />}
          </>
        )}
        {(mode === 'scroll' || mode === 'volume') && (
          <>
            <circle className="nx-ghud-ring" cx={C} cy={C} r={22} />
            <path className="nx-ghud-mark" d={`M ${C - 9} ${C - 36} L ${C} ${C - 46} L ${C + 9} ${C - 36}`} />
            <path className="nx-ghud-mark" d={`M ${C - 9} ${C + 36} L ${C} ${C + 46} L ${C + 9} ${C + 36}`} />
          </>
        )}
        {mode === 'wheel' && (
          <>
            <circle className="nx-ghud-track" cx={C} cy={C} r={58} />
            <circle className="nx-ghud-fill" cx={C} cy={C} r={5} />
            {WHEEL.map((id, i) => {
              const a = (i * Math.PI) / 4;
              const x = C + Math.sin(a) * WHEEL_R;
              const y = C - Math.cos(a) * WHEEL_R;
              return (
                <g key={id} className="nx-ghud-item" data-picked={view.wheel === i ? 'true' : undefined}>
                  <circle cx={C + Math.sin(a) * 58} cy={C - Math.cos(a) * 58} r={view.wheel === i ? 7 : 4} />
                  <text x={x} y={y} textAnchor="middle" dominantBaseline="middle">
                    {t(`gguide.w.${id}` as MessageKey)}
                  </text>
                </g>
              );
            })}
          </>
        )}
        {mode === 'volume' && (
          <text className="nx-ghud-word" x={C} y={C + 72} textAnchor="middle">
            {t('gguide.w.volume' as MessageKey)}
          </text>
        )}
      </svg>
    </div>
  );
}
