import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { Routine, RoutineList } from '../../services/routines';
import { lastRunLine, stateLine } from './logic';
import { ROUTINES_BN, ROUTINES_EN } from './strings';
import { RoutinesPage } from './RoutinesPage';

// Plan R15: last run (when, result, how it ran), Pause / Resume and Run now on each routine.
// Idea seen in Roamies (README only), no code taken.

const NOW = new Date(2026, 11, 9, 9, 30).getTime();

function routine(extra: Partial<Routine> = {}): Routine {
  return {
    id: 'r-abc123', name: 'Morning', kind: 'prompt', prompt: 'Weather in Dhaka',
    schedule: { type: 'daily', time: '08:00' }, delivery: { desktop: true, chat: true, phone: false },
    paused: false, done: false, createdAt: NOW - 86_400_000,
    nextAt: new Date(2026, 11, 10, 8, 0).getTime(),
    lastRunAt: new Date(2026, 11, 9, 8, 0).getTime(), lastStatus: 'ok', lastTrigger: 'manual',
    lastResult: 'Sunny.', lastError: '', waiting: null, history: [],
    ...extra,
  };
}

describe('routine controls (R15)', () => {
  it('the new words exist in English and Bangla', () => {
    expect(ROUTINES_BN['routines.resting']).toBeTruthy();
    expect(Object.keys(ROUTINES_BN).sort()).toEqual(Object.keys(ROUTINES_EN).sort());
  });

  it('last run line: when, result and how it ran', () => {
    // The time is in the system's own format (08:00 or 08:00 AM).
    expect(lastRunLine(routine(), NOW)).toMatch(/^Last run 08:00( AM)? · Done · run now$/);
    expect(lastRunLine(routine({ lastTrigger: 'schedule', lastStatus: 'error' }), NOW)).toMatch(/^Last run 08:00( AM)? · Failed · on schedule$/);
    // An older main process sends no trigger: the line is still right.
    expect(lastRunLine(routine({ lastTrigger: undefined }), NOW)).toMatch(/^Last run 08:00( AM)? · Done$/);
    expect(lastRunLine(routine({ lastRunAt: null, lastStatus: null }), NOW)).toBe('Not run yet');
  });

  it('state line says a routine is resting after failures instead of only "Next"', () => {
    const until = new Date(2026, 11, 9, 10, 30).getTime();
    expect(stateLine(routine({ backoff: { until, failures: 3 } }), NOW)).toMatch(/^Resting after 3 failed runs in a row, until 10:30( AM)? · Next: /);
    expect(stateLine(routine({ backoff: { until: NOW - 1, failures: 3 } }), NOW)).toMatch(/^Next: /);
    expect(stateLine(routine({ paused: true, backoff: { until, failures: 3 } }), NOW)).toBe('Paused');
  });

  it('the page shows the last run line and its buttons call main', async () => {
    const data: RoutineList = { ok: true, routines: [routine()], settings: { maxRunsPerDay: 12 }, today: { runs: 1, max: 12 }, running: null, locked: false };
    const bridge = fakeBridge({
      'routines:list': data,
      'routines:run-now': { ok: true, started: true },
      'routines:update': { ok: true, routine: routine({ paused: true }) },
    });
    const user = userEvent.setup();
    render(<RoutinesPage ipc={createIpcClient(bridge.bridge)} onClose={() => {}} />);
    const row = (await screen.findByText('Morning')).closest('li')!;
    expect(within(row).getByText(/Last run .* · Done · run now/)).toBeTruthy();
    await user.click(within(row).getByRole('button', { name: /Run now/ }));
    await waitFor(() => expect(bridge.invoke).toHaveBeenCalledWith('routines:run-now', { id: 'r-abc123' }));
    await user.click(within(row).getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(bridge.invoke).toHaveBeenCalledWith('routines:update', { id: 'r-abc123', patch: { paused: true }, source: 'page' }));
  });
});
