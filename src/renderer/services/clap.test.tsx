import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { ClapDetector, clapEnabled, setClapEnabled } from './clap';
import { useDoubleClap } from '../hooks/useDoubleClap';

/** Play levels sampled every 10 ms: [level, how many slices]. Answers the times it fired. */
function play(parts: [number, number][], detector = new ClapDetector(), from = 0): number[] {
  const fired: number[] = [];
  let at = from;
  for (const [level, slices] of parts) {
    for (let i = 0; i < slices; i += 1) {
      if (detector.feed(level, at)) fired.push(at);
      at += 10;
    }
  }
  return fired;
}

const clap: [number, number][] = [[0.9, 3], [0.05, 1]];
const quiet = (ms: number): [number, number] => [0.03, ms / 10];

afterEach(() => window.localStorage.clear());

describe('double clap detector', () => {
  it('fires on two short sharp sounds a moment apart', () => {
    expect(play([quiet(300), ...clap, quiet(250), ...clap, quiet(800)]).length).toBe(1);
  });

  it('does not fire on one clap, on claps too far apart, or too close together', () => {
    expect(play([quiet(300), ...clap, quiet(1500)])).toEqual([]);
    expect(play([quiet(300), ...clap, quiet(900), ...clap, quiet(900)])).toEqual([]);
    expect(play([quiet(300), ...clap, quiet(40), ...clap, quiet(900)])).toEqual([]);
  });

  it('does not fire on speech or music (loud for long)', () => {
    expect(play([quiet(300), [0.8, 60], quiet(200), [0.8, 60], quiet(300)])).toEqual([]);
    expect(play([quiet(100), [0.7, 40], [0.3, 10], [0.9, 3], [0.3, 10], [0.9, 3], [0.3, 20]])).toEqual([]);
  });

  it('rests after firing, so one double clap starts one conversation', () => {
    const fired = play([quiet(300), ...clap, quiet(250), ...clap, quiet(800), ...clap, quiet(250), ...clap, quiet(800)]);
    expect(fired.length).toBe(1);
  });

  it('does not fire on typing: more than two sharp sounds in a row, nor on the last two keys after them', () => {
    const key: [number, number][] = [[0.6, 2], [0.05, 1]];
    const keys = (n: number, gap: number) => Array.from({ length: n }, () => [...key, quiet(gap)]).flat();
    expect(play([quiet(300), ...keys(12, 180), quiet(900), ...keys(2, 300), quiet(2000)])).toEqual([]);
    expect(play([quiet(300), ...keys(3, 400), quiet(1500)])).toEqual([]);
  });
});

describe('double clap listening', () => {
  it('is off by default and remembers the choice', () => {
    expect(clapEnabled()).toBe(false);
    setClapEnabled(true);
    expect(clapEnabled()).toBe(true);
    setClapEnabled(false);
    expect(clapEnabled()).toBe(false);
  });

  it('opens the microphone only while switched on and idle, and lets go of it otherwise', async () => {
    const stop = vi.fn();
    let heard: (() => void) | null = null;
    const listen = vi.fn(async (onClap: () => void) => {
      heard = onClap;
      return { stop };
    });
    const onClap = vi.fn();
    const hook = renderHook(({ idle }) => useDoubleClap(idle, onClap, listen), { initialProps: { idle: true } });
    expect(hook.result.current).toBe('off');
    expect(listen).not.toHaveBeenCalled();
    act(() => setClapEnabled(true));
    await waitFor(() => expect(hook.result.current).toBe('listening'));
    act(() => heard?.());
    expect(onClap).toHaveBeenCalledTimes(1);
    hook.rerender({ idle: false });
    await waitFor(() => expect(hook.result.current).toBe('off'));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('reports a microphone that cannot be opened', async () => {
    setClapEnabled(true);
    const listen = vi.fn(async () => {
      throw Object.assign(new Error('no'), { name: 'NotAllowedError' });
    });
    const hook = renderHook(() => useDoubleClap(true, () => {}, listen));
    await waitFor(() => expect(hook.result.current).toBe('error'));
  });
});
