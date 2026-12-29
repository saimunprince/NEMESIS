import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { normaliseTime, parseLocalDateTime, type Routine, type RoutineList } from '../../services/routines';
import { manageRoutines, scheduleFrom, watchPage } from '../../services/tools/routines';
import { emptyForm, formOf, inputOf, scheduleLabel, stateLine, deliveredLabel } from './logic';
import { briefDue, buildDailyBrief, loadDailyBrief, reminderTimesToday, saveDailyBrief } from './dailyBrief';
import { attachRoutineChat, routineMessage } from './chat';
import { RoutinesPage } from './RoutinesPage';
import { routineError } from './strings';

const NOW = new Date(2026, 11, 9, 9, 30); // Wed 9 Dec 2026, 09:30

function routine(extra: Partial<Routine> = {}): Routine {
  return {
    id: 'r-abc123',
    name: 'Morning',
    kind: 'prompt',
    prompt: 'Weather in Dhaka',
    schedule: { type: 'daily', time: '08:00' },
    delivery: { desktop: true, chat: true, phone: false },
    paused: false,
    done: false,
    createdAt: NOW.getTime() - 86_400_000,
    nextAt: new Date(2026, 11, 10, 8, 0).getTime(),
    lastRunAt: new Date(2026, 11, 9, 8, 0).getTime(),
    lastStatus: 'ok',
    lastResult: 'Sunny, 24°C (met.no).',
    lastError: '',
    waiting: null,
    history: [{ at: new Date(2026, 11, 9, 8, 0).getTime(), slot: null, trigger: 'missed', status: 'ok', text: 'Sunny, 24°C (met.no).', error: '', note: 'Missed at 08:00 while Jarvis was not running; ran once on start.', ms: 4000, delivered: ['desktop', 'chat'] }],
    ...extra,
  };
}

function list(routines: Routine[], extra: Partial<RoutineList> = {}): RoutineList {
  return { ok: true, routines, settings: { maxRunsPerDay: 12 }, today: { runs: 1, max: 12 }, running: null, locked: false, ...extra };
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.useRealTimers());

describe('schedule helpers', () => {
  it('reads loose times and local date-times', () => {
    expect(normaliseTime('8')).toBe('08:00');
    expect(normaliseTime('8:30 pm')).toBe('20:30');
    expect(normaliseTime('12am')).toBe('00:00');
    expect(normaliseTime('25:00')).toBeNull();
    expect(parseLocalDateTime('2026-12-12T14:05')).toBe(new Date(2026, 11, 12, 14, 5).getTime());
    expect(parseLocalDateTime('2026-02-30T10:00')).toBeNull();
  });

  it('turns the form into what main gets, and names the first problem', () => {
    const f = { ...emptyForm(NOW.getTime()), name: 'News', prompt: 'Top tech story' };
    expect(inputOf(f)).toEqual({ value: { kind: 'prompt', name: 'News', prompt: 'Top tech story', schedule: { type: 'daily', time: '08:00' }, delivery: { desktop: true, chat: true, phone: false } } });
    expect(inputOf({ ...f, name: ' ' })).toEqual({ error: 'routines.err.name' });
    expect(inputOf({ ...f, prompt: '' })).toEqual({ error: 'routines.err.prompt' });
    expect(inputOf({ ...f, type: 'hours', every: '0' })).toEqual({ error: 'routines.err.schedule_every' });
    expect(inputOf({ ...f, type: 'weekly', day: '5', time: '09:00' })).toMatchObject({ value: { schedule: { type: 'weekly', day: 5, time: '09:00' } } });
    expect(inputOf({ ...f, kind: 'watch', url: 'ftp://x' })).toEqual({ error: 'routines.err.url' });
    expect(inputOf({ ...f, kind: 'watch', url: 'https://shop.example/item' })).toMatchObject({ value: { kind: 'watch', url: 'https://shop.example/item' } });
    expect(formOf(routine()).name).toBe('Morning');
  });

  it('labels schedules, states and deliveries', () => {
    expect(scheduleLabel({ type: 'daily', time: '08:00' })).toBe('Every day · 08:00');
    expect(scheduleLabel({ type: 'hours', every: 3 })).toBe('Every few hours · 3h');
    expect(stateLine(routine({ paused: true }))).toBe('Paused');
    expect(stateLine(routine({ waiting: 'locked' }))).toMatch(/unlock/);
    expect(stateLine(routine({ running: true }))).toBe('Running…');
    expect(deliveredLabel(['desktop', 'phone:not_set_up', 'odd'])).toBe('desktop, phone (not set up), odd');
    expect(routineError('declined')).toMatch(/did not allow/);
    expect(routineError('weird')).toMatch(/weird/);
  });
});

describe('model tools', () => {
  const ctx = (answers: Record<string, unknown>) => {
    const fake = fakeBridge(answers);
    return { fake, ctx: { ipc: createIpcClient(fake.bridge), fetchImpl: vi.fn(), now: () => NOW.getTime() } };
  };

  it('scheduleFrom refuses what main would refuse', () => {
    expect(scheduleFrom({ schedule: 'daily', time: '7am' }, NOW.getTime())).toEqual({ value: { type: 'daily', time: '07:00' } });
    expect(scheduleFrom({ schedule: 'weekly', time: '09:00', weekday: 'friday' }, NOW.getTime())).toEqual({ value: { type: 'weekly', time: '09:00', day: 5 } });
    expect(scheduleFrom({ schedule: 'once', date_time: '2026-12-01T10:00' }, NOW.getTime())).toEqual({ error: 'That time has already passed.' });
    expect(scheduleFrom({ schedule: 'hours', every_hours: 30 }, NOW.getTime())).toMatchObject({ error: expect.any(String) });
  });

  it('create sends a prompt routine as the brain (source tool) and reports it', async () => {
    const { fake, ctx: c } = ctx({ 'routines:create': () => ({ ok: true, routine: routine({ name: 'News' }) }) });
    const res = await manageRoutines.run({ action: 'create', name: 'News', request: 'Top tech story', schedule: 'daily', time: '08:00', send_to_phone: true }, c);
    expect(res.ok).toBe(true);
    expect(fake.invoke).toHaveBeenCalledWith('routines:create', { routine: { kind: 'prompt', name: 'News', prompt: 'Top tech story', schedule: { type: 'daily', time: '08:00' }, delivery: { desktop: true, chat: true, phone: true } }, source: 'tool' });
  });

  it('a declined phone confirmation is told to the brain', async () => {
    const { ctx: c } = ctx({ 'routines:create': { ok: false, code: 'declined' } });
    const res = await manageRoutines.run({ action: 'create', name: 'N', request: 'x', schedule: 'daily', time: '08:00', send_to_phone: true }, c);
    expect(res.ok).toBe(false);
    expect(res.text).toMatch(/did not allow/);
  });

  it('list, pause by name, run_now, delete', async () => {
    const { fake, ctx: c } = ctx({
      'routines:list': list([routine()]),
      'routines:update': { ok: true, routine: routine({ paused: true }) },
      'routines:run-now': { ok: true },
      'routines:delete': { ok: true },
    });
    expect((await manageRoutines.run({ action: 'list' }, c)).text).toMatch(/\[r-abc123\] Morning: asks: Weather in Dhaka; every day at 08:00/);
    expect((await manageRoutines.run({ action: 'pause', name: 'morning' }, c)).ok).toBe(true);
    expect(fake.invoke).toHaveBeenCalledWith('routines:update', { id: 'r-abc123', patch: { paused: true }, source: 'tool' });
    expect((await manageRoutines.run({ action: 'run_now', id: 'r-abc123' }, c)).ok).toBe(true);
    expect((await manageRoutines.run({ action: 'delete', id: 'r-abc123' }, c)).ok).toBe(true);
    expect((await manageRoutines.run({ action: 'delete', id: 'r-nope99' }, c)).ok).toBe(false);
  });

  it('watch_page creates a watch routine; bad addresses never reach main', async () => {
    const { fake, ctx: c } = ctx({ 'routines:create': { ok: true, routine: routine({ kind: 'watch', url: 'https://shop.example/item', prompt: undefined }) } });
    expect((await watchPage.run({ url: 'file:///c:/x', name: 'x', schedule: 'hours', every_hours: 2 }, c)).ok).toBe(false);
    expect(fake.invoke).not.toHaveBeenCalled();
    const res = await watchPage.run({ url: 'https://shop.example/item', name: 'Price', schedule: 'hours', every_hours: 2 }, c);
    expect(res.ok).toBe(true);
    expect(fake.invoke).toHaveBeenCalledWith('routines:create', expect.objectContaining({ routine: expect.objectContaining({ kind: 'watch', url: 'https://shop.example/item', schedule: { type: 'hours', every: 2 } }), source: 'tool' }));
  });
});

describe('daily brief', () => {
  it('is off by default and due once after the chosen time', () => {
    expect(loadDailyBrief()).toEqual({ on: false, after: '07:00' });
    expect(briefDue(loadDailyBrief(), NOW, null)).toBe(false);
    saveDailyBrief({ on: true, after: '10:00' });
    expect(briefDue(loadDailyBrief(), NOW, null)).toBe(false);
    saveDailyBrief({ on: true, after: '09:00' });
    expect(briefDue(loadDailyBrief(), NOW, null)).toBe(true);
    expect(briefDue(loadDailyBrief(), NOW, '2026-12-9')).toBe(false);
  });

  it('finds the reminders that fire today', () => {
    const made = NOW.getTime() - 3_600_000;
    expect(reminderTimesToday({ id: 'a', cron: '30 14 9 12 *', prompt: 'Bank', recurring: false, createdAt: made }, NOW)).toEqual(['14:30']);
    expect(reminderTimesToday({ id: 'b', cron: '30 14 10 12 *', prompt: 'x', recurring: false, createdAt: made }, NOW)).toEqual([]);
    expect(reminderTimesToday({ id: 'c', cron: '0 9,17 * * 1-5', prompt: 'Stand up', recurring: true, createdAt: made }, NOW)).toEqual(['09:00', '17:00']);
    expect(reminderTimesToday({ id: 'd', cron: '0 9 * * 6', prompt: 'x', recurring: true, createdAt: made }, NOW)).toEqual([]);
    expect(reminderTimesToday({ id: 'e', cron: '*/5 * * * *', prompt: 'x', recurring: true, createdAt: made }, NOW)).toEqual([]);
  });

  it('builds from what the app has and says Unavailable for the rest; nothing invented', async () => {
    const fake = fakeBridge({
      'weather:get': { ok: true, series: [{ t: NOW.getTime() - 600_000, temp: 23.6, rh: 50, wind: 2, dir: 0, cloud: 10, sym: 'clearsky_day', p1: 0, p6: 0 }] },
      'world-feed:get': { ok: false, error: 'offline' },
      'jarvis-cloud-supabase-config': { url: null, anonKey: null },
      'voice-beta:reminders': { ok: true, items: [{ id: 'a', cron: '30 14 9 12 *', prompt: 'Call the bank', recurring: false, createdAt: NOW.getTime() - 60_000 }] },
      'routines:list': list([routine()]),
    });
    const text = await buildDailyBrief({ ipc: createIpcClient(fake.bridge), now: NOW, place: { name: 'Dhaka', lat: 23.8, lon: 90.4 } as never });
    expect(text).toMatch(/Dhaka: 24°C, Clear/);
    expect(text).toMatch(/\*\*Headlines\*\*\nUnavailable/);
    expect(text).toMatch(/\*\*To-dos for today\*\*\nUnavailable/);
    expect(text).toMatch(/14:30 — Call the bank/);
    expect(text).toMatch(/\*\*Morning\*\*: Sunny, 24°C/);
    expect(text).toMatch(/Not written today/);
    expect(fake.invoke).not.toHaveBeenCalledWith('voice-beta:world-run', expect.anything());
  });
});

describe('chat delivery', () => {
  it('a routine result becomes a reply in the chat', () => {
    const fake = fakeBridge();
    const dispatch = vi.fn();
    const off = attachRoutineChat({ ipc: createIpcClient(fake.bridge), dispatch, newId: () => 'm1', now: () => 5 });
    fake.emit('routines:event', { type: 'result', id: 'r-abc123', name: 'Morning', kind: 'prompt', status: 'ok', text: 'Sunny.', error: '', note: '', at: 1 });
    fake.emit('routines:event', { type: 'changed', id: null });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: 'desk-report', id: 'm1', text: '**Routine "Morning"**\n\nSunny.', at: 5 });
    off();
    expect(routineMessage({ type: 'result', id: 'x', name: 'N', kind: 'prompt', status: 'skipped', text: 'Skipped', error: 'daily_limit', note: '', at: 1 })).toMatch(/did not run[\s\S]*limit/);
    expect(routineMessage({ type: 'result', id: 'x', name: 'Price', kind: 'watch', status: 'changed', text: 'Shop changed.', error: '', note: 'ran after unlock', at: 1 })).toMatch(/Page watch "Price"[\s\S]*_ran after unlock_/);
  });
});

describe('the Routines page', () => {
  it('lists routines with next run, last result and history; Run now and Pause call main', async () => {
    const fake = fakeBridge({ 'routines:list': list([routine()]), 'routines:run-now': { ok: true }, 'routines:update': { ok: true, routine: routine() } });
    render(<RoutinesPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} />);
    expect(await screen.findByText('Morning')).toBeTruthy();
    expect(screen.getAllByText('Sunny, 24°C (met.no).').length).toBeGreaterThan(0);
    expect(screen.getByText(/Missed at 08:00/)).toBeTruthy();
    expect(screen.getByText(/1 of 12 brain runs used today/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Run now/ }));
    expect(fake.invoke).toHaveBeenCalledWith('routines:run-now', { id: 'r-abc123' });
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(fake.invoke).toHaveBeenCalledWith('routines:update', { id: 'r-abc123', patch: { paused: true }, source: 'page' });
  });

  it('keeps the keyboard in the delete question: focus on Yes, Cancel and Escape give it back (plan D14)', async () => {
    const onClose = vi.fn();
    const fake = fakeBridge({ 'routines:list': list([routine()]) });
    const user = userEvent.setup();
    render(<RoutinesPage ipc={createIpcClient(fake.bridge)} onClose={onClose} />);
    await screen.findByText('Morning');
    const del = () => screen.getByRole('button', { name: 'Delete' });
    await user.click(del());
    const question = screen.getByRole('group', { name: /Its history goes with it/ });
    expect(question.textContent).toMatch(/Its history goes with it/);
    expect(document.activeElement).toBe(within(question).getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(del());
    await user.click(del());
    await user.keyboard('{Escape}');
    expect(screen.queryByText(/Its history goes with it/)).toBeNull();
    expect(document.activeElement).toBe(del());
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a double click on the delete Yes deletes once (no "that routine is gone" after a good delete)', async () => {
    const fake = fakeBridge({ 'routines:list': list([routine()]), 'routines:delete': { ok: true } });
    render(<RoutinesPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} />);
    await screen.findByText('Morning');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const yes = within(screen.getByRole('group', { name: /Its history goes with it/ })).getByRole('button', { name: 'Delete' });
    fireEvent.click(yes);
    fireEvent.click(yes);
    await waitFor(() => expect(fake.invoke.mock.calls.filter(([ch]) => ch === 'routines:delete').length).toBeGreaterThan(0));
    expect(fake.invoke.mock.calls.filter(([ch]) => ch === 'routines:delete')).toHaveLength(1);
  });

  it('creates a routine from the form (source page, phone off by default)', async () => {
    const created = vi.fn(() => ({ ok: true, routine: routine({ name: 'News' }) }));
    const fake = fakeBridge({ 'routines:list': list([]), 'routines:create': created });
    render(<RoutinesPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: /New routine/ }));
    await userEvent.type(screen.getByLabelText('Name'), 'News');
    await userEvent.type(screen.getByLabelText('What to ask'), 'Top tech story');
    await userEvent.click(screen.getByRole('button', { name: 'Save routine' }));
    await waitFor(() => expect(created).toHaveBeenCalled());
    expect(created).toHaveBeenCalledWith({ routine: { kind: 'prompt', name: 'News', prompt: 'Top tech story', schedule: { type: 'daily', time: '08:00' }, delivery: { desktop: true, chat: true, phone: false } }, source: 'page' });
  });

  it('the morning brief template fills the form and saves the data it reads (plan D1)', async () => {
    const created = vi.fn(() => ({ ok: true, routine: routine({ name: 'Morning brief' }) }));
    const fake = fakeBridge({ 'routines:list': list([]), 'routines:create': created });
    render(<RoutinesPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: /New routine/ }));
    await userEvent.click(screen.getByRole('button', { name: /Fill in a morning brief/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /My inbox from the last 24 hours/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save routine' }));
    await waitFor(() => expect(created).toHaveBeenCalled());
    const sent = (created.mock.calls[0] as unknown[])[0] as { routine: { name: string; include: string[]; schedule: unknown } };
    expect(sent.routine.name).toBe('Morning brief');
    expect(sent.routine.include).toEqual(['calendar', 'reminders']);
    expect(sent.routine.schedule).toEqual({ type: 'daily', time: '07:30' });
  });

  it('a refusal from main is shown in words', async () => {
    const fake = fakeBridge({ 'routines:list': list([routine()]), 'routines:run-now': { ok: false, code: 'daily_limit' } });
    render(<RoutinesPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: /Run now/ }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/limit of brain runs is used up/);
  });

  it('the page refreshes on a routine event, and says when routines are not connected', async () => {
    let answer: unknown = list([]);
    const fake = fakeBridge({ 'routines:list': () => answer });
    render(<RoutinesPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} />);
    expect(await screen.findByText(/No routines yet/)).toBeTruthy();
    answer = list([routine({ name: 'Evening' })]);
    act(() => fake.emit('routines:event', { type: 'changed', id: null }));
    expect(await screen.findByText('Evening')).toBeTruthy();
    const none = fakeBridge({});
    render(<RoutinesPage ipc={createIpcClient(none.bridge)} onClose={() => {}} />);
    expect(await screen.findByText(/Routines could not be loaded/)).toBeTruthy();
  });

  it('the daily brief switch is off by default and saves', async () => {
    const fake = fakeBridge({ 'routines:list': list([]) });
    render(<RoutinesPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} />);
    const sw = (await screen.findByRole('checkbox', { name: /daily brief/ })) as HTMLInputElement;
    expect(sw.checked).toBe(false);
    await userEvent.click(sw);
    expect(loadDailyBrief().on).toBe(true);
  });
});

describe('privacy strip', () => {
  it('shows "Routine running" for exactly as long as a routine runs', async () => {
    const { PrivacyStrip } = await import('../command/PrivacyStrip');
    const { resetIpcForTests } = await import('../../services/ipc');
    let answer: unknown = list([]);
    const fake = fakeBridge({ 'routines:list': () => answer });
    (window as unknown as { electronAPI: unknown }).electronAPI = fake.bridge;
    resetIpcForTests();
    try {
      render(<PrivacyStrip sub={{ mic: 'off', vision: false } as never} place={null} onMute={() => {}} />);
      await waitFor(() => expect(fake.invoke).toHaveBeenCalledWith('routines:list'));
      expect(screen.queryByText('Routine running')).toBeNull();
      act(() => fake.emit('routines:event', { type: 'running', id: 'r-abc123', name: 'Morning', kind: 'prompt', startedAt: 1 }));
      expect((await screen.findByText('Routine running')).closest('[title]')?.getAttribute('title')).toMatch(/Morning.*cannot use the screen/);
      answer = list([]);
      act(() => fake.emit('routines:event', { type: 'changed', id: 'r-abc123' }));
      await waitFor(() => expect(screen.queryByText('Routine running')).toBeNull());
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI;
      resetIpcForTests();
    }
  });
});
