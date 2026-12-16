import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { CoreState } from '../../state/coreState';
import { THEME_EVENT, themedPalettes } from '../../services/theme';
import { MINI_FRAME, MINI_FRAME_MS, MINI_UNSEEN_MS, MiniOrb, ringOn } from './MiniOrb';
import { COMPACT_BUDGET, ORB_BUDGETS, ORB_SHELLS, PALETTES, compactDpr, orbExtent, orbFraming, type OrbOptions } from './orbScene';

// The 3D scene needs a graphics card: a stand-in records what the small orb asks of it. The
// arithmetic of the framing is the real one.
const scene = vi.hoisted(() => ({
  made: [] as { el: HTMLElement; options: Record<string, unknown>; orb: Record<string, ReturnType<typeof vi.fn>> }[],
  broken: false,
}));
vi.mock('./orbScene', async (original) => ({
  ...(await original<typeof import('./orbScene')>()),
  createOrb: (el: HTMLElement, options: Record<string, unknown>) => {
    if (scene.broken) throw new Error('no WebGL');
    const orb = { setState: vi.fn(), emitPulse: vi.fn(), dispose: vi.fn() };
    scene.made.push({ el, options, orb });
    return orb;
  },
}));

/** The page's own "is it on screen" watcher: the test plays the page. */
class Watcher {
  static all: Watcher[] = [];
  watched: Element[] = [];
  closed = false;
  constructor(
    private report: (entries: { intersectionRatio: number }[]) => void,
    public init?: { threshold?: number | number[] },
  ) {
    Watcher.all.push(this);
  }
  observe(el: Element) {
    this.watched.push(el);
  }
  disconnect() {
    this.closed = true;
  }
  /** The part of the box that is on screen now. */
  show(part: number) {
    this.report([{ intersectionRatio: part }]);
  }
}

const last = () => scene.made[scene.made.length - 1];
const options = () => last().options as unknown as OrbOptions;
const hide = (hidden: boolean) => Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
const quiet = () => ({ mic: 0, bot: 0 });
/** The scene is loaded when the orb is first shown: wait until `count` scenes have been made. */
const built = (count = 1) =>
  act(async () => {
    await vi.waitFor(() => expect(scene.made).toHaveLength(count));
  });

beforeEach(() => {
  scene.made.length = 0;
  scene.broken = false;
  Watcher.all.length = 0;
  vi.stubGlobal('IntersectionObserver', Watcher);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (document as unknown as { hidden?: boolean }).hidden;
  delete document.documentElement.dataset.theme;
});

describe('where the camera stands', () => {
  it('keeps the home screen and the wallpaper where they were', () => {
    // No frame: the old defaults.
    expect(orbFraming(1280, 800)).toEqual({ lift: 64, distance: 7.9 });
    // The home screen's frame, and its two steps back in a short window.
    const home = { lift: 0.115, distance: 8.75 };
    expect(orbFraming(1600, 900, home)).toEqual({ lift: Math.round(900 * 0.115), distance: 8.75 });
    expect(orbFraming(1280, 800, home)).toEqual({ lift: 92, distance: 8.75 * 1.16 });
    expect(orbFraming(1280, 700, home)).toEqual({ lift: Math.round(700 * 0.115), distance: 8.75 * 1.3 });
    // A narrow window has its own rule, whatever the frame says.
    expect(orbFraming(600, 900, home)).toEqual({ lift: 117, distance: 9.2 });
    expect(orbFraming(600, 900)).toEqual({ lift: 117, distance: 9.2 });
  });

  it('took the small box for a narrow window before: a third of the size, 19 px too high', () => {
    const before = orbFraming(148, 148, { lift: 0, distance: 7.2 });
    expect(before).toEqual({ lift: 19, distance: 9.2 });
    expect(orbExtent(before.distance) * 148).toBeLessThan(64);
  });

  it('takes the small orb\'s frame as given: centred, and filling the box', () => {
    const view = orbFraming(148, 148, MINI_FRAME, true);
    expect(view).toEqual({ lift: 0, distance: MINI_FRAME.distance });
    // The shell spans about four fifths of the box; the arcs outside it stay inside the box.
    const shell = orbExtent(view.distance, ORB_SHELLS.shell);
    const arcs = orbExtent(view.distance, ORB_SHELLS.arcs);
    expect(shell).toBeGreaterThan(0.78);
    expect(shell).toBeLessThan(0.84);
    expect(arcs).toBeGreaterThan(shell);
    expect(arcs).toBeLessThan(0.9);
    // Nearly twice as wide as it was drawn before.
    expect(shell / orbExtent(9.2)).toBeGreaterThan(1.85);
  });

  it('needs a frame to take: "exact" alone changes nothing', () => {
    expect(orbFraming(148, 148, undefined, true)).toEqual(orbFraming(148, 148));
  });

  it('measures a sphere as the camera sees it', () => {
    // Further away is smaller; a larger sphere is larger; inside the sphere there is no outline.
    expect(orbExtent(9)).toBeLessThan(orbExtent(6));
    expect(orbExtent(6, 2.5)).toBeGreaterThan(orbExtent(6, 2));
    expect(orbExtent(1)).toBe(Infinity);
    // Far away the outline is the plain ratio: radius over distance over tan(27.5 degrees).
    expect(orbExtent(200, 2)).toBeCloseTo(2 / 200 / Math.tan((27.5 * Math.PI) / 180), 4);
  });
});

describe('the small orb\'s budget', () => {
  it('glows and is sharp, and makes none of the speck layers', () => {
    expect(COMPACT_BUDGET).toEqual({ dpr: 2, bloom: true, text: 0, debris: 0, dust: 0, panels: 0, swarm: 0 });
  });

  it('is drawn at twice its size whatever the screen; a cap can only lower that', () => {
    expect(compactDpr()).toBe(2);
    expect(compactDpr(0)).toBe(2);
    expect(compactDpr(3)).toBe(2);
    expect(compactDpr(1.5)).toBe(1.5);
  });

  it('leaves the home screen\'s three budgets as they were', () => {
    expect(ORB_BUDGETS).toEqual({
      cinematic: { dpr: 1.5, bloom: true, text: 900, debris: 220, dust: 1800, panels: 30, swarm: 9000 },
      balanced: { dpr: 1.5, bloom: true, text: 420, debris: 120, dust: 900, panels: 18, swarm: 5000 },
      lightweight: { dpr: 1, bloom: false, text: 140, debris: 50, dust: 350, panels: 8, swarm: 2000 },
    });
  });
});

describe('a ring goes out when something begins, not when it ends', () => {
  it('does for the call opening, a turn, a tool, speech, a question, an error and work done', () => {
    const begins: [CoreState, CoreState][] = [
      ['offline', 'starting'],
      ['starting', 'listening'],
      ['idle', 'listening'],
      ['offline', 'listening'],
      ['listening', 'transcribing'],
      ['transcribing', 'thinking'],
      ['idle', 'thinking'],
      ['thinking', 'tool'],
      ['thinking', 'memory'],
      ['thinking', 'vision'],
      ['thinking', 'speaking'],
      ['tool', 'approval'],
      ['thinking', 'error'],
      ['tool', 'completed'],
    ];
    for (const [before, after] of begins) expect([before, after, ringOn(before, after)]).toEqual([before, after, true]);
  });

  it('does not for a fall back to rest, a tool that ends, or no change at all', () => {
    const ends: [CoreState, CoreState][] = [
      ['speaking', 'listening'],
      ['transcribing', 'listening'],
      ['thinking', 'listening'],
      ['completed', 'listening'],
      ['speaking', 'idle'],
      ['completed', 'idle'],
      ['error', 'idle'],
      ['listening', 'offline'],
      ['tool', 'thinking'],
      ['memory', 'thinking'],
      ['vision', 'thinking'],
      ['thinking', 'thinking'],
      ['speaking', 'speaking'],
    ];
    for (const [before, after] of ends) expect([before, after, ringOn(before, after)]).toEqual([before, after, false]);
  });
});

describe('the floating window\'s orb', () => {
  it('asks for the home\'s orb, staged for the small box', async () => {
    render(<MiniOrb state="idle" levels={quiet} label="Standing by" />);
    await built();
    expect(scene.made).toHaveLength(1);
    expect(last().el).toBe(screen.getByRole('img', { name: 'Standing by' }));
    expect(last().el.className).toBe('nx-miniorb');
    const asked = options();
    expect(asked.compact).toBe(true);
    expect(asked.frame).toEqual(MINI_FRAME);
    expect(asked.palettes).toBe(PALETTES);
    // Twice as sharp as the screen: nothing caps it lower.
    expect(asked.maxDpr).toBeUndefined();
    expect(typeof asked.reducedMotion).toBe('function');
    // The first state is shown without a ring: nothing has begun.
    expect(last().orb.setState).toHaveBeenCalled();
    expect(last().orb.setState.mock.calls.every(([state]) => state === 'idle')).toBe(true);
    expect(last().orb.emitPulse).not.toHaveBeenCalled();
  });

  it('answers the real level of the one who is speaking, and nothing else', async () => {
    const levels = { mic: 0.4, bot: 0.7 };
    const view = render(<MiniOrb state="listening" levels={() => levels} label="x" />);
    await built();
    const level = () => options().level?.();
    expect(level()).toBe(0.4);
    view.rerender(<MiniOrb state="transcribing" levels={() => levels} label="x" />);
    expect(level()).toBe(0.4);
    view.rerender(<MiniOrb state="speaking" levels={() => levels} label="x" />);
    expect(level()).toBe(0.7);
    // No sound is its own, in any other state: a loud room does not move a thinking orb.
    for (const state of ['idle', 'offline', 'starting', 'thinking', 'tool', 'memory', 'vision', 'approval', 'completed', 'error'] as CoreState[]) {
      view.rerender(<MiniOrb state={state} levels={() => levels} label="x" />);
      expect([state, level()]).toEqual([state, 0]);
    }
    // Silence is silence.
    view.rerender(<MiniOrb state="speaking" levels={quiet} label="x" />);
    expect(level()).toBe(0);
    // One scene all along.
    expect(scene.made).toHaveLength(1);
  });

  it('is given every state, and sends a ring only for one that begins', async () => {
    const view = render(<MiniOrb state="idle" levels={quiet} label="x" />);
    await built();
    const { orb } = last();
    const to = (state: CoreState) => view.rerender(<MiniOrb state={state} levels={quiet} label="x" />);
    to('listening');
    expect(orb.setState).toHaveBeenLastCalledWith('listening');
    expect(orb.emitPulse).toHaveBeenCalledTimes(1);
    to('thinking');
    expect(orb.emitPulse).toHaveBeenCalledTimes(2);
    to('tool');
    expect(orb.emitPulse).toHaveBeenCalledTimes(3);
    // The tool is done, the thinking goes on: nothing new.
    to('thinking');
    expect(orb.setState).toHaveBeenLastCalledWith('thinking');
    expect(orb.emitPulse).toHaveBeenCalledTimes(3);
    to('speaking');
    expect(orb.emitPulse).toHaveBeenCalledTimes(4);
    // Back to rest.
    to('listening');
    to('idle');
    expect(orb.setState).toHaveBeenLastCalledWith('idle');
    expect(orb.emitPulse).toHaveBeenCalledTimes(4);
    // The same state again (the label changed): no ring.
    view.rerender(<MiniOrb state="idle" levels={quiet} label="y" />);
    expect(orb.emitPulse).toHaveBeenCalledTimes(4);
    expect(scene.made).toHaveLength(1);
  });

  it('draws at most 30 frames a second, and one a second while it cannot be seen', async () => {
    render(<MiniOrb state="idle" levels={quiet} label="x" />);
    await built();
    const gap = () => options().minInterval?.();
    expect(MINI_FRAME_MS).toBe(33);
    expect(MINI_UNSEEN_MS).toBe(1000);
    // Until the page says otherwise it counts as seen.
    expect(gap()).toBe(MINI_FRAME_MS);
    const watcher = Watcher.all[0];
    expect(watcher.watched).toEqual([last().el]);
    // The card is closed: the box is folded away.
    watcher.show(0);
    expect(gap()).toBe(MINI_UNSEEN_MS);
    // A sliver under the card's edge is not "seen".
    watcher.show(0.01);
    expect(gap()).toBe(MINI_UNSEEN_MS);
    watcher.show(1);
    expect(gap()).toBe(MINI_FRAME_MS);
    // The window itself hidden.
    hide(true);
    expect(gap()).toBe(MINI_UNSEEN_MS);
    hide(false);
    expect(gap()).toBe(MINI_FRAME_MS);
  });

  it('runs without the watcher where the page has none', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<MiniOrb state="idle" levels={quiet} label="x" />);
    await built();
    expect(scene.made).toHaveLength(1);
    expect(options().minInterval?.()).toBe(MINI_FRAME_MS);
  });

  it('lets everything go when it leaves', async () => {
    const view = render(<MiniOrb state="idle" levels={quiet} label="x" />);
    await built();
    const { orb } = last();
    view.unmount();
    expect(orb.dispose).toHaveBeenCalledTimes(1);
    expect(Watcher.all[0].closed).toBe(true);
  });

  it('is built again in the colours of a new theme, without a ring and still seen', async () => {
    const view = render(<MiniOrb state="thinking" levels={quiet} label="x" />);
    await built();
    const first = last();
    Watcher.all[0].show(0);
    act(() => {
      document.documentElement.dataset.theme = 'hacker';
      window.dispatchEvent(new Event(THEME_EVENT));
    });
    await built(2);
    expect(first.orb.dispose).toHaveBeenCalledTimes(1);
    expect(Watcher.all[0].closed).toBe(true);
    expect(options().palettes).toEqual(themedPalettes(PALETTES, 'hacker'));
    expect(options().palettes).not.toEqual(PALETTES);
    expect(last().orb.setState.mock.calls).toEqual([['thinking']]);
    expect(last().orb.emitPulse).not.toHaveBeenCalled();
    // The new scene counts as seen until its own watcher reports.
    expect(options().minInterval?.()).toBe(MINI_FRAME_MS);
    // A change after the rebuild is a change like any other.
    view.rerender(<MiniOrb state="speaking" levels={quiet} label="x" />);
    expect(last().orb.emitPulse).toHaveBeenCalledTimes(1);
    expect(first.orb.emitPulse).not.toHaveBeenCalled();
  });

  it('falls back to the sphere of points where the 3D scene cannot be made', async () => {
    scene.broken = true;
    const view = render(<MiniOrb state="idle" levels={quiet} label="Standing by" />);
    // The scene module loads, the attempt fails, and the page draws the fallback.
    await act(async () => {
      await import('./orbScene');
      await new Promise((done) => setTimeout(done, 0));
    });
    const shown = screen.getByRole('img', { name: 'Standing by' });
    expect(shown.tagName).toBe('CANVAS');
    expect(shown.className).toBe('nx-core-canvas');
    expect(scene.made).toHaveLength(0);
    // It stays the fallback: a change of state does not try the 3D scene again.
    scene.broken = false;
    view.rerender(<MiniOrb state="thinking" levels={quiet} label="Standing by" />);
    expect(scene.made).toHaveLength(0);
    expect(screen.getByRole('img', { name: 'Standing by' }).getAttribute('data-core-state')).toBe('thinking');
  });
});
