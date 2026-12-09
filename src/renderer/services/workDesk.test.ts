import { describe, expect, it } from 'vitest';
import { createIpcClient } from './ipc';
import { fakeBridge } from '../test/fakes';
import { LANE_KEY, readLane, saveLane } from './lane';
import { WorkDesk, deskFor, isDeskJob } from './workDesk';

function setup(answers: Record<string, unknown> = {}) {
  const fake = fakeBridge({
    'voice-beta:work-task': (args: unknown) => ({ ok: true, task: (args as { task: string }).task, joined: false }),
    'voice-beta:work-stop': { ok: true, stopped: true },
    'voice-beta:work-warm': { ok: true, warmed: true },
    'voice-beta:work-idle': { ok: true },
    'voice-beta:work-status': { ok: true, open: false, busy: false, task: '', steps: 0, jobs: [] },
    ...answers,
  });
  const ipc = createIpcClient(fake.bridge);
  const desk = new WorkDesk(ipc);
  const calls = (channel: string) => fake.invoke.mock.calls.filter((c) => c[0] === channel);
  return { ...fake, ipc, desk, calls };
}

describe('the lane setting', () => {
  it('is the value the classic interface keeps: beta = new, standard = classic', () => {
    expect(readLane()).toBe('new');
    expect(saveLane('classic')).toBe(true);
    expect(localStorage.getItem(LANE_KEY)).toBe('standard');
    expect(readLane()).toBe('classic');
    saveLane('new');
    expect(localStorage.getItem(LANE_KEY)).toBe('beta');
    // A value written by the classic page is read as it is.
    localStorage.setItem(LANE_KEY, 'standard');
    expect(readLane()).toBe('classic');
  });
});

describe('the work desk', () => {
  it('hands a job to the engine and lists it as running', async () => {
    const { desk, calls } = setup();
    const res = await desk.start('  Sort my Downloads folder  ', 'Sam');
    expect(res.ok).toBe(true);
    const sent = calls('voice-beta:work-task')[0][1] as Record<string, string>;
    expect(sent).toMatchObject({ desk: desk.deskId, text: 'Sort my Downloads folder', userName: 'Sam', intent: 'task' });
    expect(sent.task).toMatch(/^task-[0-9a-f]+$/);
    const [job] = desk.jobs();
    expect(job).toMatchObject({ id: sent.task, goal: 'Sort my Downloads folder', status: 'running', desk: true });
    expect(isDeskJob(job)).toBe(true);
    expect(desk.readiness()).toEqual({ state: 'ready' });
  });

  it('follows the steps and ends on the report', async () => {
    const { desk, emit } = setup();
    const events: unknown[] = [];
    desk.onEvent((e) => events.push(e));
    const res = await desk.start('Rename the files');
    const task = res.ok ? res.task : '';
    emit('voice-beta:work', { desk: desk.deskId, task, kind: 'step', step: 1, label: 'Listing the folder' });
    emit('voice-beta:work', { desk: desk.deskId, task, kind: 'step', step: 2, label: 'Renaming 4 files' });
    emit('voice-beta:work', { desk: desk.deskId, task, kind: 'step_failed', step: 2, output: 'access denied' });
    expect(desk.jobs()[0].progress).toBe('Renaming 4 files');
    expect(desk.jobs()[0].steps).toEqual([
      { text: 'Listing the folder', status: 'done' },
      { text: 'Renaming 4 files', status: 'failed' },
    ]);
    emit('voice-beta:work', { desk: desk.deskId, task, kind: 'done', origin: 'task', status: 'completed', report: 'Renamed 3 of 4.', steps: 2, jobs: [] });
    expect(desk.jobs()).toEqual([]);
    expect(events[events.length - 1]).toMatchObject({ kind: 'done', status: 'completed', report: 'Renamed 3 of 4.' });
  });

  it('ignores the events of another desk (the classic page has its own)', async () => {
    const { desk, emit } = setup();
    await desk.start('Do it');
    emit('voice-beta:work', { desk: 'classic-abc', task: 'task-1', kind: 'done', status: 'completed', report: 'x' });
    emit('voice-beta:work', { desk: 'classic-abc', task: 'task-2', kind: 'started', origin: 'task' });
    expect(desk.jobs()).toHaveLength(1);
  });

  it('marks the screen while a step names a screen tool', async () => {
    const { desk, emit } = setup();
    const res = await desk.start('Click the button');
    const task = res.ok ? res.task : '';
    emit('voice-beta:work', { desk: desk.deskId, task, kind: 'step', step: 1, label: 'Looking at the screen', tool: 'mcp__computer__click' });
    expect(desk.jobs()[0].screen).toBe(true);
    emit('voice-beta:work', { desk: desk.deskId, task, kind: 'step', step: 2, label: 'Writing a file', tool: 'Write' });
    expect(desk.jobs()[0].screen).toBe(false);
  });

  it('stops through work-stop and shows that it is stopping', async () => {
    const { desk, calls, emit } = setup();
    const res = await desk.start('Long job');
    expect(await desk.stop()).toBe(true);
    expect(calls('voice-beta:work-stop')[0][1]).toEqual({ desk: desk.deskId });
    expect(desk.jobs()[0].stopping).toBe(true);
    emit('voice-beta:work', { desk: desk.deskId, task: res.ok ? res.task : '', kind: 'done', status: 'stopped', report: '', steps: 0 });
    expect(desk.jobs()).toEqual([]);
  });

  it('takes a job off the list when the engine no longer has it', async () => {
    const { desk } = setup({ 'voice-beta:work-stop': { ok: true, stopped: false } });
    await desk.start('Job');
    expect(await desk.stop()).toBe(false);
    expect(desk.jobs()).toEqual([]);
  });

  it('a second message while a job runs is an update of that job', async () => {
    const { desk, calls } = setup();
    await desk.start('First');
    await desk.start('Also zip them');
    expect((calls('voice-beta:work-task')[1][1] as { intent: string }).intent).toBe('update');
  });

  it('starts nothing while Jarvis is locked', async () => {
    const { desk, calls } = setup({ 'facelock:status': { supported: true, enabled: true, locked: true } });
    expect(await desk.start('Delete everything')).toEqual({ ok: false, code: 'locked', message: '' });
    expect(calls('voice-beta:work-task')).toHaveLength(0);
    expect(await desk.warm()).toEqual({ ok: false, code: 'locked' });
    expect(calls('voice-beta:work-warm')).toHaveLength(0);
    expect(desk.jobs()).toEqual([]);
  });

  it('starts when Face Lock is on but unlocked', async () => {
    const { desk, calls } = setup({ 'facelock:status': { supported: true, enabled: true, locked: false } });
    expect((await desk.start('Go')).ok).toBe(true);
    expect(calls('voice-beta:work-task')).toHaveLength(1);
  });

  it('reports why the desk cannot run', async () => {
    const { desk } = setup({ 'voice-beta:work-warm': { ok: true, warmed: false, code: 'brain_not_claude' }, 'voice-beta:work-task': { ok: false, code: 'anthropic_key_missing' } });
    expect(await desk.warm()).toEqual({ ok: true, ready: false, code: 'brain_not_claude' });
    expect(desk.readiness()).toEqual({ state: 'blocked', code: 'brain_not_claude' });
    expect(await desk.start('Go')).toMatchObject({ ok: false, code: 'anthropic_key_missing' });
    expect(desk.readiness()).toEqual({ state: 'blocked', code: 'anthropic_key_missing' });
    expect(desk.jobs()).toEqual([]);
  });

  it('finds a job again after the window was reloaded', async () => {
    const first = setup();
    const res = await first.desk.start('Back up my photos');
    const task = res.ok ? res.task : '';
    // The reloaded page: same session storage, a new desk object.
    const second = setup({ 'voice-beta:work-status': { ok: true, open: true, busy: true, task, steps: 3, jobs: [] } });
    expect(second.desk.deskId).toBe(first.desk.deskId);
    await second.desk.recover();
    expect(second.desk.jobs()[0]).toMatchObject({ id: task, goal: 'Back up my photos', status: 'running' });
  });

  it('is one desk per IPC client', () => {
    const { ipc } = setup();
    expect(deskFor(ipc)).toBe(deskFor(ipc));
  });
});
