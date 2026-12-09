import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { WallpaperPage } from './WallpaperPage';
import { placeOf, screensOf } from './wallpaper';
import type { WallpaperDisplay } from './protocol';
import type { IpcClient } from '../../services/ipc';

// The wallpaper is one window over every screen. Main sends each screen's place as a fraction of
// that window (electron/services/desktop-presence.js wallpaperLayout, measured in real pixels);
// these tests take the arrangements a PC can have and check where the page puts things.

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
  primary?: boolean;
}

/** The same maths as main's wallpaperLayout: fractions of the box around every screen. */
function layoutOf(rects: Rect[]): { width: number; height: number; displays: WallpaperDisplay[] } {
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const width = Math.max(...rects.map((r) => r.x + r.width)) - left;
  const height = Math.max(...rects.map((r) => r.y + r.height)) - top;
  return {
    width,
    height,
    displays: rects.map((r) => ({ x: (r.x - left) / width, y: (r.y - top) / height, width: r.width / width, height: r.height / height, primary: r.primary === true })),
  };
}

// Screens in real pixels.
const OWNER_PC: Rect[] = [
  { x: -1920, y: -48, width: 1920, height: 1080 }, // second screen: on the LEFT, 48 px higher
  { x: 0, y: 0, width: 1920, height: 1080, primary: true },
];
const MIXED_SCALE: Rect[] = [
  { x: 0, y: 0, width: 2560, height: 1440, primary: true }, // laptop panel at 150%
  { x: 2560, y: 0, width: 1920, height: 1080 }, // monitor at 100%
];
const PORTRAIT_ABOVE: Rect[] = [
  { x: 0, y: 0, width: 1920, height: 1080, primary: true },
  { x: -1080, y: -1920, width: 1080, height: 1920 },
];
const THREE: Rect[] = [
  { x: -1920, y: 0, width: 1920, height: 1080 },
  { x: 0, y: 0, width: 2560, height: 1440, primary: true },
  { x: 2560, y: 200, width: 1280, height: 1024 },
];

const num = (css: string) => Number(css.replace('%', ''));

/** The CSS box back in real pixels of a window `width` x `height`. */
const pixels = (d: WallpaperDisplay, width: number, height: number) => {
  const p = placeOf(d);
  return { x: (num(p.left) / 100) * width, y: (num(p.top) / 100) * height, width: (num(p.width) / 100) * width, height: (num(p.height) / 100) * height };
};

describe('where the wallpaper page puts each screen', () => {
  it("the owner's PC: the world is on the right half (the primary), the quiet glow on the left screen", () => {
    const { stage, others } = screensOf(layoutOf(OWNER_PC).displays);
    expect(stage && placeOf(stage)).toEqual({ left: '50%', top: '4.26%', width: '50%', height: '95.74%' });
    expect(others.map(placeOf)).toEqual([{ left: '0%', top: '0%', width: '50%', height: '95.74%' }]);
  });

  it('a screen left of or above the primary never gives a negative place', () => {
    for (const rects of [OWNER_PC, PORTRAIT_ABOVE, THREE]) {
      const { stage, others } = screensOf(layoutOf(rects).displays);
      for (const d of [stage!, ...others]) {
        const p = placeOf(d);
        for (const v of [p.left, p.top, p.width, p.height]) expect(num(v)).toBeGreaterThanOrEqual(0);
        expect(num(p.left) + num(p.width)).toBeLessThanOrEqual(100.01);
        expect(num(p.top) + num(p.height)).toBeLessThanOrEqual(100.01);
      }
    }
  });

  it('every arrangement: each CSS box lands on its screen to within a pixel', () => {
    for (const rects of [OWNER_PC, MIXED_SCALE, PORTRAIT_ABOVE, THREE]) {
      const layout = layoutOf(rects);
      const left = Math.min(...rects.map((r) => r.x));
      const top = Math.min(...rects.map((r) => r.y));
      layout.displays.forEach((d, i) => {
        const box = pixels(d, layout.width, layout.height);
        expect(Math.abs(box.x - (rects[i].x - left))).toBeLessThan(1);
        expect(Math.abs(box.y - (rects[i].y - top))).toBeLessThan(1);
        expect(Math.abs(box.width - rects[i].width)).toBeLessThan(1);
        expect(Math.abs(box.height - rects[i].height)).toBeLessThan(1);
      });
    }
  });

  it('screens of different sizes and scale factors: the primary keeps its real share of the window', () => {
    const { stage, others } = screensOf(layoutOf(MIXED_SCALE).displays);
    expect(stage && placeOf(stage)).toEqual({ left: '0%', top: '0%', width: '57.14%', height: '100%' });
    expect(others.map(placeOf)).toEqual([{ left: '57.14%', top: '0%', width: '42.86%', height: '75%' }]);
  });

  it('a portrait screen above-left: the primary is the lower right part of the window', () => {
    const { stage, others } = screensOf(layoutOf(PORTRAIT_ABOVE).displays);
    expect(stage && placeOf(stage)).toEqual({ left: '36%', top: '64%', width: '64%', height: '36%' });
    expect(others.map(placeOf)).toEqual([{ left: '0%', top: '0%', width: '36%', height: '64%' }]);
  });

  it('three screens with the primary in the middle: one stage, two glows', () => {
    const { stage, others } = screensOf(layoutOf(THREE).displays);
    expect(stage?.primary).toBe(true);
    expect(stage && placeOf(stage)).toEqual({ left: '33.33%', top: '0%', width: '44.44%', height: '100%' });
    expect(others).toHaveLength(2);
    expect(placeOf(others[1])).toEqual({ left: '77.78%', top: '13.89%', width: '22.22%', height: '71.11%' });
  });

  it('no screen marked primary (should not happen): the first one is the stage, nothing is lost', () => {
    const displays = layoutOf(OWNER_PC).displays.map((d) => ({ ...d, primary: false }));
    const { stage, others } = screensOf(displays);
    expect(stage).toBe(displays[0]);
    expect(others).toEqual([displays[1]]);
  });
});

// The page itself: a new layout while it runs moves the stage and the glows.
const scene = vi.hoisted(() => ({ made: 0 }));
vi.mock('../home/orbScene', () => ({
  PALETTES: {},
  createOrb: () => {
    scene.made += 1;
    return { setState: vi.fn(), setRunning: vi.fn(), draw: vi.fn(), reset: vi.fn(), emitPulse: vi.fn(), dispose: vi.fn() };
  },
}));

function bridge() {
  const listeners = new Map<string, (payload: unknown) => void>();
  window.electronAPI = { invoke: (async () => ({})) as never, send: () => {}, on: () => () => {} };
  const ipc = {
    available: true,
    invoke: vi.fn(),
    on: (channel: string, cb: (payload: unknown) => void) => {
      listeners.set(channel, cb);
      return () => listeners.delete(channel);
    },
  } as unknown as IpcClient;
  return { ipc, emit: (channel: string, payload: unknown) => act(() => listeners.get(channel)?.(payload)) };
}

const realContext = window.HTMLCanvasElement.prototype.getContext;
beforeEach(() => {
  scene.made = 0;
  window.HTMLCanvasElement.prototype.getContext = (() => ({})) as never;
});
afterEach(() => {
  window.HTMLCanvasElement.prototype.getContext = realContext;
  delete window.electronAPI;
});

describe('the wallpaper page when the screens change while it runs', () => {
  it('lays out again for each new layout: monitor unplugged, then two more plugged in', async () => {
    const { ipc, emit } = bridge();
    const { container } = render(<WallpaperPage ipc={ipc} />);
    await waitFor(() => expect(scene.made).toBeGreaterThan(0));
    const stage = () => (container.querySelector('.nx-wall-stage') as HTMLElement).style;
    const sides = () => [...container.querySelectorAll<HTMLElement>('.nx-wall-side')].map((el) => el.style.left);

    emit('presence:wallpaper-layout', layoutOf(OWNER_PC));
    expect([stage().left, stage().top, stage().width]).toEqual(['50%', '4.26%', '50%']);
    expect(sides()).toEqual(['0%']);

    // The left monitor is unplugged: the primary is the whole window, no glow is left behind.
    emit('presence:wallpaper-layout', layoutOf([OWNER_PC[1]]));
    expect([stage().left, stage().top, stage().width, stage().height]).toEqual(['0%', '0%', '100%', '100%']);
    expect(sides()).toEqual([]);

    // Three screens, primary in the middle.
    emit('presence:wallpaper-layout', layoutOf(THREE));
    expect([stage().left, stage().width]).toEqual(['33.33%', '44.44%']);
    expect(sides()).toEqual(['0%', '77.78%']);

    // The scene is not rebuilt for a layout change (it resizes with its box).
    expect(scene.made).toBe(1);
  });

  it('a layout with no usable screen falls back to the whole window', async () => {
    const { ipc, emit } = bridge();
    const { container } = render(<WallpaperPage ipc={ipc} />);
    await waitFor(() => expect(scene.made).toBeGreaterThan(0));
    emit('presence:wallpaper-layout', layoutOf(OWNER_PC));
    emit('presence:wallpaper-layout', { width: 0, height: 0, displays: [] });
    expect((container.querySelector('.nx-wall-stage') as HTMLElement).style.left).toBe('');
    expect(container.querySelectorAll('.nx-wall-side')).toHaveLength(0);
  });
});
