import { describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ActionTrail, TRAIL_ROWS } from './ActionTrail';
import { bindRefusal, isPartly, type ScreenRefusal } from './screenRefusals';
import type { TurnStep } from '../../state/turnSteps';
import type { IpcClient } from '../../services/ipc';

/** A stand-in for the app's IPC: only `on`, and a way to send an event as main would. */
function fakeIpc() {
  const listeners = new Map<string, Array<(payload: unknown) => void>>();
  const client = {
    available: true,
    invoke: async () => ({ ok: false, code: 'none', message: '' }),
    on: (channel: string, cb: (payload: unknown) => void) => {
      listeners.set(channel, [...(listeners.get(channel) ?? []), cb]);
      return () => listeners.set(channel, (listeners.get(channel) ?? []).filter((x) => x !== cb));
    },
  } as unknown as IpcClient;
  const emit = (channel: string, payload: unknown) => (listeners.get(channel) ?? []).forEach((cb) => cb(payload));
  return { client, emit };
}

const refusal = (extra: Partial<ScreenRefusal> = {}): ScreenRefusal => ({ phase: 'check', step: 3, tool: 'left_click', check: 'fresh', ok: false, reason: 'the screen changed since your last look', at: 1, ...extra });

const step = (n: number, extra: Partial<TurnStep> = {}): TurnStep => ({ id: `s${n}`, tool: 'left_click', label: `Clicking ${n}`, target: `button ${n}`, live: false, ok: true, ...extra });

describe('action trail', () => {
  it('lists the newest steps with their real numbers, targets and endings', () => {
    const steps = [...Array.from({ length: 8 }, (_, i) => step(i + 1, { ms: 1500 })), step(9, { ok: false }), step(10, { live: true, ok: undefined })];
    render(<ActionTrail steps={steps} />);
    expect(screen.getByText('10 steps this turn')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(TRAIL_ROWS);
    expect(screen.queryByText('Clicking 3')).toBeNull();
    expect(screen.getByText('Clicking 4')).toBeTruthy();
    expect(screen.getByText('button 10')).toBeTruthy();
    expect(screen.getAllByText('1.5 s').length).toBe(5);
    expect(screen.getByText('Failed')).toBeTruthy();
    expect(screen.getByText('Now')).toBeTruthy();
  });

  it('shows a refusal the engine reported on the step it refused, with the reason', () => {
    const { client, emit } = fakeIpc();
    const steps = [step(1, { screen: true }), step(2, { screen: true, tool: 'type', label: 'Typing', target: '' }), step(3, { screen: true, live: true, ok: undefined })];
    const { rerender } = render(<ActionTrail steps={steps} ipc={client} />);
    act(() => emit('voice-beta:screen', refusal()));
    // Still running: the row says "Now" until the engine closes the step.
    expect(screen.getByText('Now')).toBeTruthy();
    rerender(<ActionTrail steps={[steps[0], steps[1], { ...steps[2], live: false, ok: false }]} ipc={client} />);
    expect(screen.getByText('Not done')).toBeTruthy();
    expect(screen.getByText('the screen changed since your last look')).toBeTruthy();
    expect(screen.queryByText('Failed')).toBeNull();
  });

  it('a type call stopped part way says "Partly done", never "Not done"', () => {
    const { client, emit } = fakeIpc();
    const steps = [step(1, { screen: true, tool: 'type', label: 'Typing', target: '', ok: false })];
    render(<ActionTrail steps={steps} ipc={client} />);
    act(() => emit('voice-beta:screen', refusal({ tool: 'type', check: 'password', reason: 'the focused box is a password box', part: 1 })));
    expect(screen.getByText('Partly done')).toBeTruthy();
    expect(screen.queryByText('Not done')).toBeNull();
    expect(screen.getByText('the focused box is a password box')).toBeTruthy();
  });

  it('a refusal with no matching screen step is not shown anywhere', () => {
    const { client, emit } = fakeIpc();
    render(<ActionTrail steps={[step(1)]} ipc={client} />);
    act(() => emit('voice-beta:screen', refusal()));
    expect(screen.queryByText('Not done')).toBeNull();
  });
});

describe('binding a refusal to its step', () => {
  it('takes the newest screen step of the same tool, and never an after-input check', () => {
    const steps = [step(1, { screen: true }), step(2, { screen: true }), step(3, { screen: true, tool: 'type' }), step(4, { tool: 'left_click' })];
    expect(bindRefusal(steps, refusal())).toBe('s2');
    expect(bindRefusal(steps, refusal({ tool: 'type', check: 'focus' }))).toBe('s3');
    expect(bindRefusal(steps, refusal({ tool: 'key' }))).toBeNull();
    expect(bindRefusal(steps, refusal({ check: 'effect' }))).toBeNull();
    expect(bindRefusal(steps, refusal({ check: 'stuck' }))).toBeNull();
    expect(bindRefusal([], refusal())).toBeNull();
  });

  it('reads "part" only as a whole number from 1', () => {
    expect(isPartly(refusal({ part: 1 }))).toBe(true);
    expect(isPartly(refusal({ part: 3 }))).toBe(true);
    expect(isPartly(refusal())).toBe(false);
    expect(isPartly(refusal({ part: 0 }))).toBe(false);
    expect(isPartly(refusal({ part: 1.5 }))).toBe(false);
    expect(isPartly(null)).toBe(false);
  });
});
