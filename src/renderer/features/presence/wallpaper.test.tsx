import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { WallpaperPage } from './WallpaperPage';
import { GENTLE_FRAME_MS } from '../../services/motion';
import { LEVEL_GAIN, WALLPAPER_FPS, clockOf, frameGap, msToNextMinute, placeOf, sceneQuality, screensOf } from './wallpaper';
import { readRoute } from '../windows/route';
import type { IpcClient } from '../../services/ipc';
import type { OrbOptions } from '../home/orbScene';

// The 3D scene needs a graphics card: a stand-in records what the page asks of it.
const scene = vi.hoisted(() => ({ made: [] as { options: Record<string, unknown>; orb: Record<string, ReturnType<typeof vi.fn>> }[] }));
vi.mock('../home/orbScene', () => ({
  // The page hands the scene its colours for the theme in use; the stand-in scene has none.
  PALETTES: {},
  createOrb: (_el: HTMLElement, options: Record<string, unknown>) => {
    const orb = { setState: vi.fn(), setRunning: vi.fn(), draw: vi.fn(), reset: vi.fn(), emitPulse: vi.fn(), dispose: vi.fn() };
    scene.made.push({ options, orb });
    return orb;
  },
}));

/** A bridge that records what the page sends and lets the test play the main process. */
function bridge() {
  const sent: [string, unknown][] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  window.electronAPI = { invoke: (async () => ({})) as never, send: (channel, payload) => void sent.push([channel, payload]), on: () => () => {} };
  const ipc = {
    available: true,
    invoke: vi.fn(),
    on: (channel: string, cb: (payload: unknown) => void) => {
      listeners.set(channel, cb);
      return () => listeners.delete(channel);
    },
  } as unknown as IpcClient;
  const emit = (channel: string, payload: unknown) => act(() => listeners.get(channel)?.(payload));
  return { sent, ipc, emit, listeners };
}

const last = () => scene.made[scene.made.length - 1];
const options = () => last().options as unknown as OrbOptions;
const built = () => waitFor(() => expect(scene.made.length).toBeGreaterThan(0));

const realContext = window.HTMLCanvasElement.prototype.getContext;
const graphics = (on: boolean) => {
  window.HTMLCanvasElement.prototype.getContext = (() => (on ? {} : null)) as never;
};

beforeEach(() => {
  scene.made.length = 0;
  graphics(true);
});

afterEach(() => {
  window.HTMLCanvasElement.prototype.getContext = realContext;
  delete window.electronAPI;
});

describe('the living wallpaper', () => {
  it('is its own page', () => {
    expect(readRoute({ search: '?mode=wallpaper', hash: '' })).toEqual({ kind: 'wallpaper' });
  });

  it('says it is ready once, after the scene is up', async () => {
    const { sent, ipc } = bridge();
    render(<WallpaperPage ipc={ipc} />);
    expect(sent).toEqual([]);
    await built();
    await waitFor(() => expect(sent).toContainEqual(['presence:wallpaper-ready', undefined]));
    await new Promise((done) => setTimeout(done, 80));
    expect(sent.filter(([channel]) => channel === 'presence:wallpaper-ready')).toHaveLength(1);
  });

  it('still says it is ready on a PC that cannot draw the scene', async () => {
    graphics(false);
    const { sent, ipc } = bridge();
    render(<WallpaperPage ipc={ipc} />);
    await waitFor(() => expect(sent).toContainEqual(['presence:wallpaper-ready', undefined]));
    expect(scene.made).toHaveLength(0);
  });

  it('shows the clock, and a state only when the main window has sent one', async () => {
    const { ipc, emit } = bridge();
    const { container } = render(<WallpaperPage ipc={ipc} />);
    await built();
    expect(container.querySelector('time')?.getAttribute('datetime')).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(screen.queryByRole('status')).toBeNull();
    emit('presence:snapshot', { phase: 'live', core: 'listening', voice: 'on' });
    expect(screen.getByRole('status').textContent).toBe('Listening');
    expect(last().orb.setState).toHaveBeenLastCalledWith('listening');
    emit('presence:snapshot', { phase: 'live', core: 'thinking', working: true });
    expect(screen.getByRole('status').textContent).toBe('Thinking');
    expect(container.querySelector('.nx-wall')?.getAttribute('data-core')).toBe('thinking');
    // A state this page does not know is not written out.
    emit('presence:snapshot', { phase: 'live', core: 'something-new' });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('stops the scene and the clock while the desktop cannot be seen', async () => {
    // A fixed time of day: in the last seconds of a minute the clock's next tick is under 5 s away,
    // and this test then could not tell it from the page's short timers (it failed about 1 run in 12).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 5, 10, 0, 20));
    onTestFinished(() => void vi.useRealTimers());
    const { ipc, emit } = bridge();
    const { container } = render(<WallpaperPage ipc={ipc} />);
    await built();
    expect(last().orb.setRunning).toHaveBeenLastCalledWith(true);
    const timeouts = vi.spyOn(window, 'setTimeout');
    emit('presence:wallpaper-active', { active: false });
    expect(last().orb.setRunning).toHaveBeenLastCalledWith(false);
    expect(container.querySelector('.nx-wall')?.getAttribute('data-active')).toBe('false');
    // No minute timer is left running.
    expect(timeouts.mock.calls.filter(([, ms]) => Number(ms) > 5000)).toHaveLength(0);
    emit('presence:wallpaper-active', { active: true });
    expect(last().orb.setRunning).toHaveBeenLastCalledWith(true);
    // The clock's effect may run a moment after the scene restarts: wait for it, do not race it.
    await waitFor(() => expect(timeouts.mock.calls.filter(([, ms]) => Number(ms) > 5000)).toHaveLength(1));
    timeouts.mockRestore();
  });

  it('draws less often, and a lighter scene, on battery', async () => {
    // Pin the user's choice: "auto" follows the host's core count, and a 4-core machine gets 'lightweight' on mains.
    localStorage.setItem('jarvis-next:quality', 'balanced');
    onTestFinished(() => localStorage.removeItem('jarvis-next:quality'));
    const { ipc, emit } = bridge();
    render(<WallpaperPage ipc={ipc} />);
    await built();
    expect(options().quality).toBe('balanced');
    const mains = options().minInterval?.() ?? 0;
    expect(mains).toBeCloseTo(1000 / WALLPAPER_FPS.calm);
    const first = last();
    emit('presence:wallpaper-power', { battery: true });
    await waitFor(() => expect(scene.made).toHaveLength(2));
    expect(first.orb.dispose).toHaveBeenCalled();
    expect(options().quality).toBe('lightweight');
    expect(options().maxDpr).toBe(1);
    expect(options().minInterval?.() ?? 0).toBeGreaterThan(mains);
  });

  it('feeds the orb the real audio level of whoever is talking, and silence once it stops coming', async () => {
    const { ipc, emit } = bridge();
    render(<WallpaperPage ipc={ipc} />);
    await built();
    expect(options().level?.()).toBe(0);
    emit('presence:snapshot', { phase: 'live', core: 'speaking' });
    emit('presence:frame', { ai: 0.6, mic: 0.2, rms: 0, airms: 0 });
    expect(options().level?.()).toBeCloseTo(0.6 * LEVEL_GAIN);
    emit('presence:snapshot', { phase: 'live', core: 'listening' });
    expect(options().level?.()).toBeCloseTo(0.2 * LEVEL_GAIN);
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 5000);
    expect(options().level?.()).toBe(0);
    clock.mockRestore();
  });

  it('draws on the primary screen and lights where the floating window stands', async () => {
    const { ipc, emit } = bridge();
    const { container } = render(<WallpaperPage ipc={ipc} />);
    await built();
    emit('presence:wallpaper-layout', {
      width: 3840,
      height: 1080,
      displays: [
        { x: 0, y: 0, width: 0.5, height: 1, primary: false },
        { x: 0.5, y: 0, width: 0.5, height: 1, primary: true },
      ],
    });
    expect((container.querySelector('.nx-wall-stage') as HTMLElement).style.left).toBe('50%');
    // The other screen is not left black: it shows the clock, and gets an orb of its own.
    const side = container.querySelectorAll('.nx-wall-side');
    expect(side).toHaveLength(1);
    expect(side[0].querySelector('.nx-wall-clock')?.textContent).toBe(container.querySelector('.nx-wall-stage .nx-wall-clock')?.textContent);
    await waitFor(() => expect(scene.made.length).toBeGreaterThanOrEqual(2));
    emit('presence:wallpaper-focus', { present: true, x: 0.75, y: 0.1 });
    expect(container.querySelector('.nx-wall-notch')?.getAttribute('data-on')).toBe('true');
    emit('presence:wallpaper-focus', { present: false, x: 0.85, y: 0.42 });
    expect(container.querySelector('.nx-wall-notch')?.getAttribute('data-on')).toBeNull();
  });

  it('lets the scene go when the page closes', async () => {
    const { ipc, listeners } = bridge();
    const { unmount } = render(<WallpaperPage ipc={ipc} />);
    await built();
    unmount();
    expect(last().orb.dispose).toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });
});

describe("the wallpaper's small decisions", () => {
  it('never draws at the full display rate, slower at rest, slower still on battery, and keeps moving gently with reduced motion', () => {
    expect(frameGap('idle', false, false)).toBeCloseTo(1000 / WALLPAPER_FPS.calm);
    expect(frameGap('speaking', false, false)).toBeCloseTo(1000 / WALLPAPER_FPS.busy);
    expect(frameGap('idle', true, false)).toBeGreaterThan(frameGap('idle', false, false));
    expect(frameGap('speaking', true, false)).toBeGreaterThan(frameGap('speaking', false, false));
    // Reduced motion (R17): still drawn (the orb keeps moving), never faster than GENTLE_FRAME_MS.
    expect(frameGap('speaking', false, true)).toBe(Math.max(GENTLE_FRAME_MS, 1000 / WALLPAPER_FPS.busy));
    expect(frameGap('idle', true, true)).toBe(Math.max(GENTLE_FRAME_MS, 1000 / WALLPAPER_FPS.batteryCalm));
    expect(frameGap('speaking', false, true)).toBeLessThan(1000);
    expect(frameGap('speaking', false, false)).toBeGreaterThan(16);
  });

  it('uses the lightest scene on battery and never the heaviest', () => {
    expect(sceneQuality(false, 'cinematic')).toBe('balanced');
    expect(sceneQuality(false, 'lightweight')).toBe('lightweight');
    expect(sceneQuality(true, 'cinematic')).toBe('lightweight');
  });

  it('finds the primary screen, and ignores a layout it cannot read', () => {
    const a = { x: 0, y: 0, width: 0.4, height: 1, primary: false };
    const b = { x: 0.4, y: 0.1, width: 0.6, height: 0.9, primary: true };
    expect(screensOf([a, b])).toEqual({ stage: b, others: [a] });
    expect(screensOf([a])).toEqual({ stage: a, others: [] });
    expect(screensOf([{ x: 0, y: 0, width: 0, height: 1 }, null, 'x'])).toEqual({ stage: null, others: [] });
    expect(screensOf(undefined)).toEqual({ stage: null, others: [] });
    expect(placeOf(b)).toEqual({ left: '40%', top: '10%', width: '60%', height: '90%' });
  });

  it("reads the PC's clock", () => {
    const date = new Date(2026, 11, 8, 9, 5, 20, 500);
    const clock = clockOf(date, 'en');
    expect(clock.time).toMatch(/9.05/);
    expect(clock.time).not.toMatch(/[AP]M/i);
    expect(clock.day).toMatch(/8/);
    expect(clock.iso).toBe(date.toISOString());
    expect(clockOf(date, 'bn').time).toMatch(/[০-৯]/);
    expect(msToNextMinute(date)).toBe(39_540);
  });
});
