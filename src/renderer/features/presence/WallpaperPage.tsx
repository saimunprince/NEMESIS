import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import '../../styles/wallpaper.css';
import { english, language, t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { CoreState } from '../../state/coreState';
import { Core } from '../../components/Core';
import { reducedMotion } from '../../services/motion';
import { currentQuality } from '../../services/quality';
import { THEME_EVENT, shownLook } from '../../services/theme';
import { useOrbLookKey } from '../../hooks/useOrbLook';
import { canWebGl } from '../home/OrbLayer';
import type { Orb } from '../home/orbScene';
import { presenceSend, type PresenceSnapshot, type WallpaperEvents } from './protocol';
import { LEVEL_GAIN, LEVEL_STALE_MS, clockOf, frameGap, msToNextMinute, placeOf, sceneDpr, sceneQuality, screensOf, type Screens } from './wallpaper';

/** If the scene has not drawn by now the page says it is ready anyway: the window must be attached. */
const READY_FALLBACK_MS = 2500;
/** Before the main window has said anything the orb rests; no state is written on screen. */
const REST: CoreState = 'offline';

// The wallpaper's own channels are not in the page's event table yet (types/ipc.ts EventMap).
type WallpaperOn = { on<K extends keyof WallpaperEvents>(channel: K, callback: (payload: WallpaperEvents[K]) => void): () => void };

/** The scene's first frame comes one frame gap after it is made; wait that long, then for the paint. */
const FIRST_FRAME_MS = 120;

/** After the next frame is on screen. */
const afterPaint = (run: () => void): void => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(run));
  else setTimeout(run, 50);
};

const isCore = (value: unknown): value is CoreState => typeof value === 'string' && `core.${value}` in english;

/**
 * The living wallpaper: Jarvis's own space behind the desktop icons. One window covers every
 * screen; the orb, the clock and Jarvis's state are drawn on the primary one, to the right, so the
 * icons on the left stay readable. Every other screen gets the same world with a lighter orb of its
 * own (owner, 14 Dec 2026: with two monitors one screen stood black). Everything shown is real: the PC's clock, and the state and
 * audio levels the main window sends. Nothing can be clicked (the window is under the icons).
 *
 * It is drawn only while the desktop can be seen: main says when it is covered, locked or asleep,
 * and then nothing is drawn or scheduled at all.
 */
export function WallpaperPage({ ipc }: { ipc: IpcClient }) {
  const [snap, setSnap] = useState<PresenceSnapshot | null>(null);
  const [active, setActive] = useState(true);
  const [battery, setBattery] = useState(false);
  const [screens, setScreens] = useState<Screens>({ stage: null, others: [] });
  const [notch, setNotch] = useState<{ present: boolean; x: number; y: number } | null>(null);
  const [flat, setFlat] = useState(false);
  const [ready, setReady] = useState(false);
  const [now, setNow] = useState(() => new Date());

  const box = useRef<HTMLDivElement>(null);
  const orb = useRef<Orb | null>(null);
  const levels = useRef({ mic: 0, bot: 0, at: 0 });
  const core: CoreState = snap && isCore(snap.core) ? snap.core : REST;
  const known = Boolean(snap && isCore(snap.core));
  const live = useRef({ core, active, battery });
  live.current = { core, active, battery };
  const saidReady = useRef(false);

  const readLevels = () => {
    const l = levels.current;
    return l.at && performance.now() - l.at < LEVEL_STALE_MS ? { mic: l.mic, bot: l.bot } : { mic: 0, bot: 0 };
  };

  // What main sends. The ready signal goes out once the first frame is drawn (see the scene below).
  useEffect(() => {
    const own = ipc as unknown as WallpaperOn;
    const offs = [
      ipc.on('presence:snapshot', (s) => setSnap(s)),
      ipc.on('presence:frame', (f) => {
        levels.current = { mic: Math.min(1, Number(f.mic) || 0), bot: Math.min(1, Number(f.ai) || 0), at: performance.now() };
      }),
      own.on('presence:wallpaper-active', (a) => setActive(Boolean(a.active))),
      own.on('presence:wallpaper-power', (p) => setBattery(Boolean(p.battery))),
      own.on('presence:wallpaper-layout', (l) => setScreens(screensOf(l.displays))),
      own.on('presence:wallpaper-focus', (f) => {
        if (Number.isFinite(f.x) && Number.isFinite(f.y)) setNotch({ present: Boolean(f.present), x: f.x, y: f.y });
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [ipc]);

  // The window is only put behind the icons once the page says it is ready.
  const sayReady = () => {
    if (saidReady.current) return;
    saidReady.current = true;
    setReady(true);
    presenceSend('presence:wallpaper-ready');
  };
  useEffect(() => {
    const timer = setTimeout(sayReady, READY_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, []);

  // The scene. It is built again when the power source changes (a lighter one on battery).
  const quality = sceneQuality(battery, currentQuality());
  // ...and when the colour theme or Jarvis's accent changes (theme and accent as one value).
  const [theme, setThemeShown] = useState(shownLook);
  // The orb follows the character too (services/orbLook.ts): a new look is a new orb, here and on the side screens.
  const lookKey = useOrbLookKey();
  useEffect(() => {
    const sync = () => setThemeShown(shownLook());
    sync();
    window.addEventListener(THEME_EVENT, sync);
    return () => window.removeEventListener(THEME_EVENT, sync);
  }, []);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!canWebGl()) {
      setFlat(true);
      afterPaint(sayReady);
      return;
    }
    let gone = false;
    let made: Orb | null = null;
    let sizes: ResizeObserver | null = null;
    void (async () => {
      try {
        const { makeOrb } = await import('../home/orbFactory');
        if (gone) return;
        made = makeOrb(el, {
          quality,
          maxDpr: sceneDpr(live.current.battery),
          // The nucleus follows whoever is talking: Jarvis's voice, else the microphone.
          level: () => {
            const lv = readLevels();
            const s = live.current.core;
            return (s === 'speaking' ? lv.bot : s === 'listening' || s === 'transcribing' ? lv.mic : 0) * LEVEL_GAIN;
          },
          minInterval: () => frameGap(live.current.core, live.current.battery, reducedMotion()),
          reducedMotion,
        });
        made.setState(live.current.core);
        made.setRunning(live.current.active);
        orb.current = made;
        setFlat(false);
        // The window starts tiny and is stretched over the screens once attached: put the camera
        // back for the new size, and redraw if the scene is stopped (a resize clears the canvas).
        if (typeof ResizeObserver !== 'undefined') {
          const scene = made;
          sizes = new ResizeObserver(() =>
            requestAnimationFrame(() => {
              if (gone) return;
              scene.reset();
              if (!live.current.active) scene.draw();
            }),
          );
          sizes.observe(el);
        }
      } catch (err) {
        console.warn('[wallpaper] the 3D scene could not start; using the flat core', err);
        if (!gone) setFlat(true);
      }
      if (!gone) setTimeout(() => afterPaint(sayReady), FIRST_FRAME_MS);
    })();
    return () => {
      gone = true;
      sizes?.disconnect();
      made?.dispose();
      if (orb.current === made) orb.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quality, theme, lookKey]);

  useEffect(() => {
    orb.current?.setState(core);
    // One ring outward when a turn's work is done.
    if (core === 'completed') orb.current?.emitPulse();
  }, [core]);

  // Covered, locked or asleep: the scene stops altogether.
  useEffect(() => orb.current?.setRunning(active), [active]);

  // Rings while Jarvis speaks, spaced by the real level of the voice. No sound, no ring.
  useEffect(() => {
    if (core !== 'speaking' || !active) return;
    const timer = setInterval(() => {
      if (readLevels().bot > 0.04) orb.current?.emitPulse();
    }, 480);
    return () => clearInterval(timer);
  }, [core, active]);

  // The clock moves once a minute, and not at all while nobody can see it.
  useEffect(() => {
    if (!active) return;
    let timer = 0;
    const tick = () => {
      const date = new Date();
      setNow(date);
      timer = window.setTimeout(tick, msToNextMinute(date));
    };
    tick();
    return () => clearTimeout(timer);
  }, [active]);

  const clock = useMemo(() => clockOf(now, language()), [now]);
  const state = known ? t(`core.${core}` as MessageKey) : '';
  const label = state || t('pres.wallpaper');
  const glow = notch ? ({ '--wp-fx': `${notch.x * 100}%`, '--wp-fy': `${notch.y * 100}%` } as CSSProperties) : undefined;

  return (
    <div className="nx-wall" data-ready={ready ? 'true' : undefined} data-active={active ? 'true' : 'false'} data-core={core} data-battery={battery ? 'true' : undefined} style={glow}>
      {screens.others.map((d, i) => (
        <div key={i} className="nx-wall-side" style={placeOf(d)} aria-hidden="true">
          <SideWorld core={core} active={active} battery={battery} theme={`${theme}|${lookKey}`} levels={readLevels} />
          <div className="nx-wall-info">
            <time className="nx-wall-clock" dateTime={clock.iso}>
              {clock.time}
              {clock.period && <small>{clock.period}</small>}
            </time>
            <p className="nx-wall-date">{clock.day}</p>
            {known && (
              <p className="nx-wall-state">
                <span className="nx-wall-dot" />
                {state}
              </p>
            )}
          </div>
        </div>
      ))}
      <div className="nx-wall-stage" style={screens.stage ? placeOf(screens.stage) : undefined}>
        <div className="nx-wall-orb" ref={box} data-flat={flat ? 'true' : undefined} role="img" aria-label={label}>
          {flat && active && <Core state={core} levels={readLevels} label={label} />}
        </div>
        <div className="nx-wall-sky" aria-hidden="true" />
        <div className="nx-wall-rings" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <div className="nx-wall-info">
          <time className="nx-wall-clock" dateTime={clock.iso}>
            {clock.time}
            {clock.period && <small>{clock.period}</small>}
          </time>
          <p className="nx-wall-date">{clock.day}</p>
          {known && (
            <p className="nx-wall-state" role="status">
              <span className="nx-wall-dot" aria-hidden="true" />
              {state}
            </p>
          )}
        </div>
      </div>
      <div className="nx-wall-notch" data-on={notch?.present ? 'true' : undefined} aria-hidden="true" />
    </div>
  );
}

/**
 * The orb on a screen that is not the primary one: the same scene at the lightest budget and a
 * lower sharpness, following the same state and voice, stopping when the desktop cannot be seen.
 */
function SideWorld({ core, active, battery, theme, levels }: { core: CoreState; active: boolean; battery: boolean; theme: string; levels: () => { mic: number; bot: number } }) {
  const box = useRef<HTMLDivElement>(null);
  const orb = useRef<Orb | null>(null);
  const live = useRef({ core, active, battery, levels });
  live.current = { core, active, battery, levels };

  useEffect(() => {
    const el = box.current;
    if (!el || !canWebGl()) return undefined;
    let gone = false;
    let made: Orb | null = null;
    void (async () => {
      try {
        const { makeOrb } = await import('../home/orbFactory');
        if (gone) return;
        made = makeOrb(el, {
          quality: 'lightweight',
          maxDpr: 1,
          level: () => {
            const lv = live.current.levels();
            const s = live.current.core;
            return (s === 'speaking' ? lv.bot : s === 'listening' || s === 'transcribing' ? lv.mic : 0) * LEVEL_GAIN;
          },
          minInterval: () => frameGap(live.current.core, true, reducedMotion()),
          reducedMotion,
        });
        made.setState(live.current.core);
        made.setRunning(live.current.active);
        orb.current = made;
      } catch {
        /* no scene on this screen: its glow stays */
      }
    })();
    return () => {
      gone = true;
      made?.dispose();
      if (orb.current === made) orb.current = null;
    };
  }, [theme, battery]);

  useEffect(() => orb.current?.setState(core), [core]);
  useEffect(() => orb.current?.setRunning(active), [active]);

  return <div className="nx-wall-orb" ref={box} />;
}
