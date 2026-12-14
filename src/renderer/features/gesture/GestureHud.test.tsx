import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { t } from '../../i18n';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { readRoute } from '../windows/route';
import { GestureHud, Ring, mirrored } from './GestureHud';
import { ARM_MS, type Pt } from './machine';
import { TrackerError, type OnHand, type StartTracker } from './tracker';

/** An open hand, fingers up, around (cx, cy). */
function openHand(cx = 0.5, cy = 0.5): Pt[] {
  const p: Pt[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy }));
  p[0] = { x: cx, y: cy + 0.07 };
  p[4] = { x: cx - 0.1, y: cy - 0.02 };
  [-0.04, 0, 0.04, 0.08].forEach((dx, f) => {
    const base = 5 + f * 4;
    [0, 0.05, 0.08, 0.11].forEach((up, j) => {
      p[base + j] = { x: cx + dx, y: cy - 0.05 - up };
    });
  });
  return p;
}

const INIT = { prefs: { reach: 'medium', naturalScroll: false }, aspect: 16 / 9, cursor: { x: 0.25, y: 0.75 } };

function setup(init: unknown = INIT, start?: StartTracker) {
  const fake = fakeBridge({ 'gesture:hud-init': init });
  const send = vi.fn();
  const close = vi.fn();
  let feed: OnHand = () => undefined;
  const tracker: StartTracker =
    start ??
    (async (onHand) => {
      feed = onHand;
      return { delegate: 'GPU', camAspect: 4 / 3, close };
    });
  const view = render(<GestureHud ipc={createIpcClient(fake.bridge)} send={send} startTracker={tracker} />);
  const sent = (kind: string) => send.mock.calls.map((c) => c[0] as { t: string; [k: string]: unknown }).filter((m) => m.t === kind);
  return { fake, send, sent, close, view, feed: (hand: Pt[] | null) => act(() => feed(hand, 4)) };
}

describe('the gesture window', () => {
  it('is the page main.js opens with ?mode=gesture', () => {
    expect(readRoute({ search: '?mode=gesture', hash: '' })).toEqual({ kind: 'gesture' });
  });

  it('says it is ready, with where the tracker runs, once the camera and tracker are up', async () => {
    const h = setup();
    await waitFor(() => expect(h.sent('ready')).toEqual([{ t: 'ready', delegate: 'GPU' }]));
    expect(h.fake.invoke).toHaveBeenCalledWith('gesture:hud-init');
    expect(h.sent('error')).toEqual([]);
  });

  it('tells the user in words when the camera cannot be opened', async () => {
    const h = setup(INIT, async () => {
      throw new TrackerError('camera');
    });
    await waitFor(() => expect(h.sent('error')).toEqual([{ t: 'error', message: t('ghud.noCamera') }]));
    expect(h.sent('ready')).toEqual([]);
  });

  it('reports a tracker that will not load, and never claims to be ready', async () => {
    const h = setup(INIT, async () => {
      throw new Error('wasm');
    });
    await waitFor(() => expect(h.sent('error')).toEqual([{ t: 'error', message: t('ghud.failed') }]));
    expect(h.sent('ready')).toEqual([]);
  });

  it('does not open the camera when the main process does not know this window', async () => {
    const start = vi.fn();
    const h = setup(null, start as unknown as StartTracker);
    await waitFor(() => expect(h.sent('error').length).toBe(1));
    expect(start).not.toHaveBeenCalled();
  });

  it('passes on what the hand asks for, and readings without the picture', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const h = setup();
      await waitFor(() => expect(h.sent('ready').length).toBe(1));
      for (let i = 0; i < Math.ceil((ARM_MS + 200) / 33); i += 1) {
        vi.advanceTimersByTime(33);
        h.feed(openHand());
      }
      const cmds = h.sent('cmds').flatMap((m) => m.list as { t: string }[]);
      expect(cmds.map((c) => c.t)).toEqual(['arm', 'engage']);
      expect(screen.getByTestId('gesture-hud').dataset.mode).toBe('hover');

      const reading = h.sent('telemetry').at(-1)?.data as { mode: string; points: number[]; fps: number; inferMs: number };
      expect(reading.mode).toBe('hover');
      expect(reading.points).toHaveLength(42);
      expect(reading.inferMs).toBe(4);
      // At most one reading per 80 ms, however fast the camera is.
      expect(h.sent('telemetry').length).toBeLessThan(Math.ceil((ARM_MS + 200) / 80) + 2);

      // The pointer starts from where the main process said it is.
      for (let i = 1; i <= 6; i += 1) {
        vi.advanceTimersByTime(33);
        h.feed(openHand(0.5 - i * 0.004, 0.5));
      }
      const target = h.sent('cmds').flatMap((m) => m.list as { t: string; x: number; y: number }[]).filter((c) => c.t === 'target').at(-1);
      expect(target && target.x).toBeGreaterThan(0.25);
      expect(target && target.x).toBeLessThan(0.4);
      expect(target && target.y).toBeCloseTo(0.75, 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets go at once when the real mouse moves', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const h = setup();
      await waitFor(() => expect(h.sent('ready').length).toBe(1));
      for (let i = 0; i < Math.ceil((ARM_MS + 200) / 33); i += 1) {
        vi.advanceTimersByTime(33);
        h.feed(openHand());
      }
      act(() => h.fake.emit('gesture:to-hud', { t: 'yield' }));
      vi.advanceTimersByTime(33);
      h.feed(openHand());
      expect(screen.getByTestId('gesture-hud').dataset.mode).toBe('none');
      const cmds = h.sent('cmds').flatMap((m) => m.list as { t: string; on?: boolean }[]);
      expect(cmds.at(-1)).toEqual({ t: 'engage', on: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops the camera when the window goes away', async () => {
    const h = setup();
    await waitFor(() => expect(h.sent('ready').length).toBe(1));
    h.view.unmount();
    expect(h.close).toHaveBeenCalledTimes(1);
  });
});

describe('the ring', () => {
  const snap = { mode: 'none' as const, pinch: 0, arming: 0, wheel: -1, action: '', actionAt: 0 };

  it('draws nothing while no hand is in control', () => {
    const { container } = render(<Ring view={snap} />);
    expect(container.querySelector('svg')).toBeNull();
  });

  it('names the eight wheel actions and marks the one pointed at', () => {
    const { container } = render(<Ring view={{ ...snap, mode: 'wheel', wheel: 5 }} />);
    const items = [...container.querySelectorAll('.nx-ghud-item')];
    expect(items).toHaveLength(8);
    expect(items[0].textContent).toBe(t('gguide.w.jarvis'));
    expect(items.filter((g) => g.getAttribute('data-picked') === 'true').map((g) => g.textContent)).toEqual([t('gguide.w.screenshot')]);
  });
});

describe('the hand for the panel', () => {
  it('is mirrored, like looking into a mirror, with its box', () => {
    const { points, box } = mirrored(openHand(0.3, 0.5));
    expect(points).toHaveLength(42);
    expect(points[0]).toBeCloseTo(0.7);
    expect(points[1]).toBeCloseTo(0.57);
    expect(box.x).toBeGreaterThan(0.55);
    expect(box.x + box.w).toBeLessThanOrEqual(0.81);
  });
});
