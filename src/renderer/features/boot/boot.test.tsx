import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BootScene, END_MS, REVEAL_MS } from './BootScene';
import { bootEnabled, setBootEnabled } from './logic';

describe('opening fade', () => {
  it('remembers being switched off', () => {
    setBootEnabled(true);
    expect(bootEnabled()).toBe(true);
    setBootEnabled(false);
    expect(bootEnabled()).toBe(false);
    setBootEnabled(true);
    expect(bootEnabled()).toBe(true);
  });
});

describe('opening scene', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('shows the home part way, then goes away by itself', () => {
    const reveal = vi.fn();
    const end = vi.fn();
    render(<BootScene onReveal={reveal} onEnd={end} />);
    act(() => { vi.advanceTimersByTime(REVEAL_MS); });
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(end).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(END_MS - REVEAL_MS); });
    expect(end).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  it('any key skips it at once', () => {
    const reveal = vi.fn();
    const end = vi.fn();
    render(<BootScene onReveal={reveal} onEnd={end} />);
    fireEvent.keyDown(window, { key: 'a' });
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
  });
});
