import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t, type MessageKey } from '../../i18n';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { VisualHub } from '../../services/visual/hub';
import { VisualHubView } from './VisualHub';
import { GestureGuide, WHEEL_ACTIONS } from './GestureGuide';
import { TELEMETRY_STALE_MS, readTelemetry } from './HandPanel';

const tx = (key: string) => t(key as MessageKey);
const state = (phase: string) => ({ phase, prefs: { reach: 'medium', naturalScroll: true }, error: '', delegate: 'GPU' });
const POINTS = Array.from({ length: 42 }, (_, i) => (i % 2 ? 0.5 : i / 42));

describe('the gesture guide', () => {
  it('shows the six gestures and the command wheel list in order', () => {
    render(<GestureGuide />);
    const guide = screen.getByTestId('gesture-guide');
    expect(guide.querySelectorAll('.nx-gg-card')).toHaveLength(6);
    expect(guide.querySelectorAll('.nx-gg-card svg')).toHaveLength(6);
    for (const id of ['take', 'move', 'click', 'right', 'scroll', 'wheel']) expect(within(guide).getByText(tx(`gguide.${id}`))).toBeTruthy();
    const pills = [...guide.querySelectorAll('.nx-gg-pill')].map((n) => n.textContent);
    expect(pills).toEqual(WHEEL_ACTIONS.map((id) => tx(`gguide.w.${id}`)));
    expect(pills).toHaveLength(8);
  });

  it('reads only well-formed telemetry', () => {
    expect(readTelemetry(null)).toBeNull();
    expect(readTelemetry({ mode: 'hover', points: [1, 2, 3], pinch: 4, fps: 24.6 })).toEqual({ mode: 'hover', points: null, box: null, pinch: 1, fps: 25 });
    expect(readTelemetry({ mode: 'press', points: POINTS, box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, pinch: 0.5, fps: 30 })?.points).toHaveLength(42);
  });
});

describe('the guide and the live hand on the Visual Hub', () => {
  afterEach(() => vi.useRealTimers());

  function setup(phase: string) {
    const fake = fakeBridge({ 'gesture:get-state': state(phase) });
    const ipc = createIpcClient(fake.bridge);
    render(<VisualHubView hub={new VisualHub({ ipc, newId: () => 'r' })} ipc={ipc} />);
    return fake;
  }

  it('opens from the header; with gesture off there is no hand panel', async () => {
    const fake = setup('off');
    await userEvent.click(screen.getByRole('button', { name: tx('gguide.button') }));
    expect(screen.getByTestId('gesture-guide')).toBeTruthy();
    expect(screen.queryByTestId('hand-panel')).toBeNull();
    // A reading that arrives while it is off is not shown.
    act(() => fake.emit('gesture:telemetry', { mode: 'hover', points: POINTS, pinch: 0.2, fps: 30 }));
    expect(screen.queryByTestId('hand-panel')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: tx('gguide.button') }));
    expect(screen.queryByTestId('gesture-guide')).toBeNull();
  });

  it('draws the hand the tracker reports, and drops it when readings stop', async () => {
    const fake = setup('running');
    await userEvent.click(screen.getByRole('button', { name: tx('gguide.button') }));
    const panel = await screen.findByTestId('hand-panel');
    await waitFor(() => expect(within(panel).getByText(tx('hand.waiting'))).toBeTruthy());
    expect(panel.querySelectorAll('circle')).toHaveLength(0);
    expect(within(panel).getAllByText(tx('hand.unavailable')).length).toBeGreaterThan(0);

    vi.useFakeTimers();
    act(() => fake.emit('gesture:telemetry', { mode: 'press', points: POINTS, box: null, pinch: 0.5, fps: 30 }));
    expect(panel.querySelectorAll('circle')).toHaveLength(21);
    expect(panel.querySelectorAll('line')).toHaveLength(21);
    expect(panel.getAttribute('data-mode')).toBe('press');
    expect(panel.textContent).toContain('30 fps · GPU');
    expect(within(panel).getByRole('meter').getAttribute('aria-valuenow')).toBe('50');

    act(() => fake.emit('gesture:telemetry', { mode: 'none', points: null, pinch: 0, fps: 30 }));
    expect(panel.querySelectorAll('circle')).toHaveLength(0);
    expect(within(panel).getByText(tx('hand.none'))).toBeTruthy();

    act(() => fake.emit('gesture:telemetry', { mode: 'hover', points: POINTS, pinch: 0, fps: 30 }));
    expect(panel.querySelectorAll('circle')).toHaveLength(21);
    act(() => vi.advanceTimersByTime(TELEMETRY_STALE_MS + 10));
    expect(panel.querySelectorAll('circle')).toHaveLength(0);

    // Switched off from outside (Ctrl + Alt + G): the panel goes.
    act(() => fake.emit('gesture:state', state('off')));
    expect(screen.queryByTestId('hand-panel')).toBeNull();
  });
});
