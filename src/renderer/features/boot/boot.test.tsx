import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { BootSequence } from './BootSequence';
import { BOOT_FADE_MS, BOOT_LIMIT_MS, BOOT_MIN_MS, bootEnabled, bootRows, bootSettled, setBootEnabled, type BootInput } from './logic';
import type { IpcClient } from '../../services/ipc';

const all: BootInput = { brain: { status: 'ready', name: 'Ollama · small' }, todos: 'ready', tasks: 'ready', pc: { cores: 8 }, wakeWord: true, engine: 'stopped' };
const stateOf = (input: BootInput, id: string) => bootRows(input).find((r) => r.id === id)?.state;

describe('start-up rows', () => {
  it('each row follows its own answer', () => {
    expect(bootRows(all).map((r) => r.state)).toEqual(['ready', 'ready', 'ready', 'ready', 'ready', 'ready', 'standby']);
    expect(stateOf({ ...all, brain: { status: 'loading' } }, 'model')).toBe('pending');
    expect(stateOf({ ...all, brain: { status: 'unavailable' } }, 'model')).toBe('unavailable');
    expect(stateOf({ ...all, pc: undefined }, 'pc')).toBe('pending');
    expect(stateOf({ ...all, pc: null }, 'pc')).toBe('unavailable');
    expect(stateOf({ ...all, wakeWord: null }, 'wake')).toBe('pending');
    expect(stateOf({ ...all, wakeWord: false }, 'wake')).toBe('off');
    expect(stateOf({ ...all, engine: 'error' }, 'engine')).toBe('unavailable');
    expect(stateOf({ ...all, engine: 'ready' }, 'engine')).toBe('ready');
  });

  it('is settled only when nothing but the engine is still out', () => {
    expect(bootSettled(bootRows(all))).toBe(true);
    expect(bootSettled(bootRows({ ...all, engine: 'starting' }))).toBe(true);
    expect(bootSettled(bootRows({ ...all, tasks: 'loading' }))).toBe(false);
  });

  it('remembers being switched off', () => {
    setBootEnabled(true);
    expect(bootEnabled()).toBe(true);
    setBootEnabled(false);
    expect(bootEnabled()).toBe(false);
    setBootEnabled(true);
    expect(bootEnabled()).toBe(true);
  });
});

describe('start-up sequence', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const ipcWith = (answer: unknown): IpcClient => ({ invoke: vi.fn(() => (answer === 'never' ? new Promise(() => {}) : Promise.resolve(answer))), on: () => () => {} }) as unknown as IpcClient;
  const props = { brain: all.brain, todos: all.todos, tasks: all.tasks, wakeWord: all.wakeWord, engine: all.engine };

  it('shows the real answers and closes once all are in and it was readable', async () => {
    const onDone = vi.fn();
    render(<BootSequence ipc={ipcWith({ ok: true, cpu: { cores: 16, percent: 3 } })} onDone={onDone} {...props} />);
    await act(async () => {});
    expect(screen.getByText('16 cores')).toBeTruthy();
    expect(screen.getByText('Ollama · small')).toBeTruthy();
    expect(screen.getByText('Asleep until needed')).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(BOOT_MIN_MS + 10));
    expect(onDone).toHaveBeenCalled();
  });

  it('waits for a slow answer, then opens the app anyway at the limit', async () => {
    const onDone = vi.fn();
    render(<BootSequence ipc={ipcWith('never')} onDone={onDone} {...props} />);
    await act(async () => {});
    act(() => void vi.advanceTimersByTime(BOOT_MIN_MS + 500));
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByText('Checking')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(BOOT_LIMIT_MS));
    expect(onDone).toHaveBeenCalled();
  });

  it('a failed machine sample says so; a key skips', async () => {
    const onDone = vi.fn();
    render(<BootSequence ipc={ipcWith({ ok: false, code: 'x' })} onDone={onDone} {...props} />);
    await act(async () => {});
    expect(screen.getByText('No answer')).toBeTruthy();
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })));
    expect(onDone).toHaveBeenCalledTimes(1);
  });
  it('lights one mark per check, ends once, and leaves after its fade', async () => {
    const onDone = vi.fn();
    const onGone = vi.fn();
    const { container } = render(<BootSequence ipc={ipcWith({ ok: true, cpu: { cores: 4, percent: 1 } })} onDone={onDone} onGone={onGone} {...props} />);
    await act(async () => {});
    const marks = [...container.querySelectorAll('.nx-boot-dots i')].map((el) => el.getAttribute('data-state'));
    expect(marks).toEqual(['ready', 'ready', 'ready', 'ready', 'ready', 'ready', 'standby']);
    expect(screen.getByText('7 of 7 answered')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(BOOT_MIN_MS + 10));
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.nx-boot')?.getAttribute('data-leaving')).toBe('true');
    expect(onGone).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(BOOT_FADE_MS + 10));
    expect(onGone).toHaveBeenCalledTimes(1);
  });
});
