import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { Routine, RoutineList } from '../../services/routines';
import { manageRoutines, sensorFrom } from '../../services/tools/routines';
import { formOf, scheduleLabel, sensorLabel, stateLine } from './logic';
import { RoutinesPage } from './RoutinesPage';
import { ROUTINES_BN, ROUTINES_EN, routineError } from './strings';

// Sensor routines (docs/ARDUINO_SENSORS_PLAN.md A4): the brain's watch_sensor action and how the page shows them.

const NOW = new Date(2026, 11, 20, 14, 0);

function sensorRoutine(extra: Partial<Routine> = {}): Routine {
  return {
    id: 'r-sens01',
    name: 'Room too hot',
    kind: 'sensor',
    sensor: { sensor: 'temp', op: 'above', value: 30, forMinutes: 10 },
    watching: { phase: 'idle', since: null, value: 27.5, at: NOW.getTime() - 5000, problem: '' },
    schedule: { type: 'sensor' },
    delivery: { desktop: true, chat: true, phone: false },
    paused: false,
    done: false,
    createdAt: NOW.getTime() - 86_400_000,
    nextAt: null,
    lastRunAt: null,
    lastStatus: null,
    lastResult: '',
    lastError: '',
    waiting: null,
    history: [],
    ...extra,
  };
}

const list = (routines: Routine[]): RoutineList => ({ ok: true, routines, settings: { maxRunsPerDay: 12, sensorTriggers: true }, today: { runs: 0, max: 12 }, running: null, locked: false });

describe('watch_sensor (manage_routines)', () => {
  const ctx = (answers: Record<string, unknown>) => {
    const fake = fakeBridge(answers);
    return { fake, ctx: { ipc: createIpcClient(fake.bridge), fetchImpl: vi.fn(), now: () => NOW.getTime() } };
  };

  it('sensorFrom refuses what main would refuse', () => {
    expect(sensorFrom({ sensor: 'temp', condition: 'above', value: 30, for_minutes: 10 })).toEqual({ value: { sensor: 'temp', op: 'above', value: 30, forMinutes: 10 } });
    expect(sensorFrom({ sensor: 'hum', condition: 'outside', value: 40, high: 60, board: 'b0a1b2c3d' })).toEqual({ value: { sensor: 'hum', op: 'outside', value: 40, high: 60, forMinutes: 0, board: 'b0a1b2c3d' } });
    expect(sensorFrom({ sensor: 'temp; rm', condition: 'above', value: 1 })).toMatchObject({ error: expect.any(String) });
    expect(sensorFrom({ sensor: 'temp', condition: 'equals', value: 1 })).toMatchObject({ error: expect.any(String) });
    expect(sensorFrom({ sensor: 'temp', condition: 'above' })).toMatchObject({ error: expect.any(String) });
    expect(sensorFrom({ sensor: 'temp', condition: 'outside', value: 60, high: 40 })).toMatchObject({ error: expect.any(String) });
    expect(sensorFrom({ sensor: 'temp', condition: 'above', value: 30, for_minutes: 2.5 })).toMatchObject({ error: expect.any(String) });
  });

  it('creates a sensor routine as the brain and reports it', async () => {
    const { fake, ctx: c } = ctx({ 'routines:create': { ok: true, routine: sensorRoutine() } });
    const res = await manageRoutines.run({ action: 'watch_sensor', name: 'Room too hot', sensor: 'temp', condition: 'above', value: 30, for_minutes: 10 }, c);
    expect(res.ok).toBe(true);
    expect(res.text).toMatch(/alerts when temp above 30 for 10 min; checked about every 30 s; watching/);
    expect(res.text).toMatch(/never switches anything/);
    expect(fake.invoke).toHaveBeenCalledWith('routines:create', {
      routine: { kind: 'sensor', name: 'Room too hot', sensor: { sensor: 'temp', op: 'above', value: 30, forMinutes: 10 }, schedule: { type: 'sensor' }, delivery: { desktop: true, chat: true, phone: false } },
      source: 'tool',
    });
  });

  it('a bad condition never reaches main, and "switched off" is told plainly', async () => {
    const { fake, ctx: c } = ctx({ 'routines:create': { ok: false, code: 'sensor_off' } });
    expect((await manageRoutines.run({ action: 'watch_sensor', name: 'x', sensor: 'temp', condition: 'sideways', value: 1 }, c)).ok).toBe(false);
    expect(fake.invoke).not.toHaveBeenCalled();
    const res = await manageRoutines.run({ action: 'watch_sensor', name: 'x', sensor: 'temp', condition: 'below', value: 10 }, c);
    expect(res.ok).toBe(false);
    expect(res.text).toMatch(/switched off. Only the user can turn them on/);
    // Review fix: it points at a switch that exists (the Routines page), not at Settings > Devices > Boards.
    expect(res.text).toMatch(/Routines page > Sensor alerts/);
  });
});

describe('the page and its words', () => {
  it('labels for the condition and for what the last check saw', () => {
    expect(sensorLabel({ sensor: 'temp', op: 'above', value: 30, forMinutes: 10 })).toBe('temp above 30 for 10 min');
    expect(sensorLabel({ sensor: 'hum', op: 'outside', value: 40, high: 60, forMinutes: 0 })).toBe('hum outside 40–60');
    expect(sensorLabel({ sensor: 'temp', op: 'below', value: 5, forMinutes: 0 })).toBe('temp below 5');
    expect(scheduleLabel({ type: 'sensor' })).toBe(ROUTINES_EN['routines.sSensor']);
    const now = NOW.getTime();
    expect(stateLine(sensorRoutine(), now)).toBe('Watching · now 27.5');
    expect(stateLine(sensorRoutine({ watching: { phase: 'holding', since: now - 60_000, value: 31, at: now, problem: '' } }), now)).toMatch(/^Past the limit since /);
    expect(stateLine(sensorRoutine({ watching: { phase: 'fired', since: null, value: 33, at: now, problem: '' } }), now)).toBe('Alert sent · waits until the value is back');
    expect(stateLine(sensorRoutine({ watching: { phase: 'idle', since: null, value: null, at: null, problem: 'stale' } }), now)).toBe('No current value (stale)');
    expect(stateLine(sensorRoutine({ watching: undefined }), now)).toBe('Watching · no value yet');
    expect(stateLine(sensorRoutine({ paused: true }), now)).toBe(ROUTINES_EN['routines.paused']);
    expect(routineError('sensor_off')).toBe('Sensor alerts are switched off. Turn them on below, under Sensor alerts.');
    expect(formOf(sensorRoutine()).kind).toBe('prompt');
  });

  it('every new word has a Bangla text and none names the assistant', () => {
    const keys = Object.keys(ROUTINES_EN).filter((k) => /sensor|sSensor|st\.alert|tr\.sensor/i.test(k)) as (keyof typeof ROUTINES_EN)[];
    expect(keys.length).toBeGreaterThanOrEqual(13);
    for (const k of keys) {
      expect(ROUTINES_BN[k], k).toBeTruthy();
      expect(ROUTINES_BN[k]).not.toBe(ROUTINES_EN[k]);
      expect(ROUTINES_EN[k]).not.toMatch(/Jarvis/);
    }
  });

  it('a sensor routine shows its condition and state, and has no Edit button', async () => {
    const fake = fakeBridge({ 'routines:list': list([sensorRoutine()]) });
    render(<RoutinesPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} />);
    expect(await screen.findByText('temp above 30 for 10 min')).toBeTruthy();
    expect(screen.getByText(/Watching · now 27.5/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Edit/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Run now/ })).toBeTruthy();
  });

  it('the Sensor alerts switch: off by default, and it turns sensor routines on and off (review fix)', async () => {
    const off: RoutineList = { ...list([]), settings: { maxRunsPerDay: 12, sensorTriggers: false } };
    const fake = fakeBridge({ 'routines:list': off, 'routines:set-settings': { ok: true, settings: { maxRunsPerDay: 12, sensorTriggers: true } } });
    render(<RoutinesPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} />);
    const sw = (await screen.findByRole('checkbox', { name: ROUTINES_EN['routines.sensorSwitch'] })) as HTMLInputElement;
    expect(sw.checked).toBe(false);
    expect(screen.getByText(ROUTINES_EN['routines.sensorTitle'])).toBeTruthy();
    sw.click();
    await vi.waitFor(() => expect(fake.invoke).toHaveBeenCalledWith('routines:set-settings', { sensorTriggers: true }));
  });

  it('the switch shows main\'s state and is held while locked', async () => {
    const fake = fakeBridge({ 'routines:list': { ...list([]), locked: true } });
    render(<RoutinesPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} />);
    const sw = (await screen.findByRole('checkbox', { name: ROUTINES_EN['routines.sensorSwitch'] })) as HTMLInputElement;
    expect(sw.checked).toBe(true);
    expect(sw.disabled).toBe(true);
  });
});
