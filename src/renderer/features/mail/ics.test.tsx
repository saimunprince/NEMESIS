import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { IcsList, IcsSource, MailStatus } from '../../services/mailCalendar';
import { IcsCalendars } from './IcsCalendars';
import { MailSection } from './MailSection';
import { ICS_BN, ICS_EN, icsError } from './icsStrings';
import { createToolRegistry } from '../../services/tools/registry';
import { calendarNotes, eventLine } from '../../services/tools/mail';

const source = (extra: Partial<IcsSource> = {}): IcsSource => ({ id: 'c0123456789', name: 'Work', kind: 'url', where: 'calendar.google.com', fetchedAt: new Date(2026, 11, 9, 9, 30).getTime(), events: 12, error: '', stale: false, ...extra });
const list = (sources: IcsSource[] = []): IcsList => ({ ok: true, sources, refreshMin: 15, max: 10 });

describe('ics strings', () => {
  it('every English line has a Bangla one, written in Bangla script', () => {
    for (const key of Object.keys(ICS_EN) as (keyof typeof ICS_EN)[]) {
      expect(ICS_BN[key], key).toBeTruthy();
      expect(/[ঀ-৿]/.test(ICS_BN[key]), key).toBe(true);
    }
    expect(icsError({ code: 'locked' })).toMatch(/Unlock Jarvis/);
    expect(icsError({ code: 'gone', message: 'From main' })).toBe('From main');
    expect(icsError({ code: 'no_bridge' })).toMatch(/not available/);
  });
});

describe('Settings → Mail & calendar → Calendar links (.ics)', () => {
  it('empty: says so, explains in one place what it does, and the link field hides what is typed', async () => {
    const fake = fakeBridge({ 'mail-calendar:ics-list': list() });
    render(<IcsCalendars ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText('No calendar links or files yet.')).toBeTruthy();
    expect(screen.getByText(/works like a password: it is kept encrypted on this PC/)).toBeTruthy();
    expect(screen.getByText(/at most every 15 minutes/)).toBeTruthy();
    expect((screen.getByLabelText('Private calendar link') as HTMLInputElement).type).toBe('password');
    expect((screen.getByRole('button', { name: 'Add link' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('adds a link (the link goes to main; only the site name comes back), then removes it', async () => {
    const user = userEvent.setup();
    let current = list();
    let changes = 0;
    const fake = fakeBridge({
      'mail-calendar:ics-list': () => current,
      'mail-calendar:ics-add': () => {
        current = list([source()]);
        return { ...current, added: 'c0123456789' };
      },
      'mail-calendar:ics-remove': () => {
        current = list();
        return current;
      },
    });
    render(<IcsCalendars ipc={createIpcClient(fake.bridge)} onChange={() => (changes += 1)} />);
    await screen.findByText('No calendar links or files yet.');
    await user.type(screen.getByLabelText('Name (optional)'), 'Work');
    await user.type(screen.getByLabelText('Private calendar link'), 'webcal://calendar.google.com/secret/basic.ics');
    await user.click(screen.getByRole('button', { name: 'Add link' }));
    expect(fake.invoke).toHaveBeenCalledWith('mail-calendar:ics-add', { url: 'webcal://calendar.google.com/secret/basic.ics', name: 'Work' });
    expect(await screen.findByText('Calendar added.')).toBeTruthy();
    expect(screen.getByText('calendar.google.com')).toBeTruthy();
    expect(screen.getByText(/12 events in the file/)).toBeTruthy();
    expect((screen.getByLabelText('Private calendar link') as HTMLInputElement).value).toBe('');
    expect(changes).toBe(1);
    await user.click(screen.getByRole('button', { name: 'Remove Work' }));
    expect(fake.invoke).toHaveBeenCalledWith('mail-calendar:ics-remove', { id: 'c0123456789' });
    expect(await screen.findByText('Calendar removed.')).toBeTruthy();
  });

  it('a refused link shows main’s plain reason; a cancelled file dialog says nothing', async () => {
    const user = userEvent.setup();
    const fake = fakeBridge({
      'mail-calendar:ics-list': list(),
      'mail-calendar:ics-add': { ok: false, code: 'http_refused', message: 'Only https links are used (an http link could be read or changed on the way).' },
      'mail-calendar:ics-add-file': { ok: false, code: 'cancelled', message: 'No file was picked.' },
    });
    render(<IcsCalendars ipc={createIpcClient(fake.bridge)} />);
    await screen.findByText('No calendar links or files yet.');
    await user.type(screen.getByLabelText('Private calendar link'), 'http://example.com/a.ics');
    await user.click(screen.getByRole('button', { name: 'Add link' }));
    expect(await screen.findByText(/Only https links are used/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Add an .ics file…' }));
    expect(fake.invoke).toHaveBeenCalledWith('mail-calendar:ics-add-file', {});
    await waitFor(() => expect(screen.queryByText(/Only https links/)).toBeNull());
    expect(screen.queryByText('No file was picked.')).toBeNull();
  });

  it('shows a failed and a stale calendar honestly; Refresh reads one again', async () => {
    const user = userEvent.setup();
    const fake = fakeBridge({
      'mail-calendar:ics-list': list([
        source({ id: 'c0000000001', name: 'Team', stale: true, error: 'The calendar link no longer works.' }),
        source({ id: 'c0000000002', name: 'Family', kind: 'file', where: 'family.ics', fetchedAt: 0, events: null, error: 'The calendar file could not be read.' }),
      ]),
      'mail-calendar:ics-refresh': list([source({ id: 'c0000000001', name: 'Team' })]),
    });
    render(<IcsCalendars ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText(/The last read did not work: The calendar link no longer works\. The copy read .* is still used\./)).toBeTruthy();
    expect(screen.getByText('Could not be read: The calendar file could not be read.')).toBeTruthy();
    expect(screen.getByText('family.ics')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Read Team again now' }));
    expect(fake.invoke).toHaveBeenCalledWith('mail-calendar:ics-refresh', { id: 'c0000000001' });
    expect(await screen.findByText('Read again.')).toBeTruthy();
  });

  it('locked: nothing is listed', async () => {
    const fake = fakeBridge({ 'mail-calendar:ics-list': { ok: false, code: 'locked' } });
    render(<IcsCalendars ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText(/Unlock Jarvis to see or change the calendar links/)).toBeTruthy();
    expect(screen.queryByLabelText('Private calendar link')).toBeNull();
  });

  it('the Mail & calendar page shows the group, and working hours once a link exists (no account needed)', async () => {
    const status: MailStatus = { ok: true, locked: false, secure: true, busy: { mail: false, calendar: false }, providers: [], icsCalendars: 1 };
    const fake = fakeBridge({
      'mail-calendar:status': status,
      'mail-calendar:ics-list': list([source()]),
      'mail-calendar:watch': { ok: true, connected: [], vip: { enabled: false, senders: [], intervalMin: 15, lastCheck: 0, held: 'not_connected' }, work: { start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5] }, followUps: [], snoozes: [], now: Date.now() },
    });
    render(<MailSection ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText('Calendar links (.ics)')).toBeTruthy();
    expect(await screen.findByText('Working hours')).toBeTruthy();
  });
});

describe('calendar tools with .ics calendars', () => {
  const now = () => new Date(2026, 11, 9, 8, 0).getTime();
  const registry = (answers: Record<string, unknown>) => {
    const fake = fakeBridge(answers);
    return { fake, reg: createToolRegistry({ ipc: createIpcClient(fake.bridge), now }) };
  };

  it('read_calendar names the .ics calendar, its problems and what could not be read exactly', async () => {
    const { reg } = registry({
      'mail-calendar:calendar': {
        ok: true,
        connected: ['ics'],
        errors: [{ provider: 'ics', calendar: 'Team', code: 'stale', message: 'The calendar link no longer works. The copy read earlier is used.' }],
        notes: [{ provider: 'ics', calendar: 'Work', notes: ['zone'] }],
        events: [{ id: 'c1:x', provider: 'ics', calendar: 'Work', title: 'Standup', start: new Date(2026, 11, 9, 9, 0).getTime(), end: new Date(2026, 11, 9, 9, 15).getTime(), allDay: false, location: '', organizer: '' }],
      },
    });
    const res = await reg.run('read_calendar', {});
    expect(res.ok).toBe(true);
    expect(res.text).toMatch(/09:00–09:15: Standup \[\.ics: Work\]/);
    expect(res.text).toMatch(/"Team" \(\.ics\) could not be read: The calendar link no longer works/);
    expect(res.text).toMatch(/"Work" \(\.ics\): a time zone in it is unknown/);
  });

  it('meeting_prep with only an .ics calendar does not search a mailbox that is not there', async () => {
    const { fake, reg } = registry({
      'mail-calendar:calendar': {
        ok: true, connected: ['ics'], errors: [], notes: [],
        events: [{ id: 'c1:y', provider: 'ics', calendar: 'Work', title: 'Review', start: new Date(2026, 11, 9, 11, 0).getTime(), end: new Date(2026, 11, 9, 12, 0).getTime(), allDay: false, location: '', organizer: 'Rahim', attendees: [{ name: 'Rahim', email: 'rahim@example.com', self: false, response: 'accepted' }] }],
      },
      'mail-calendar:status': { ok: true, locked: false, secure: true, busy: { mail: false, calendar: false }, providers: [], icsCalendars: 1 },
    });
    const res = await reg.run('meeting_prep', {});
    expect(res.ok).toBe(true);
    expect(res.text).toMatch(/no mail account is connected/);
    expect(fake.invoke).not.toHaveBeenCalledWith('mail-calendar:search', expect.anything());
  });

  it('eventLine / calendarNotes', () => {
    expect(eventLine({ id: '1', provider: 'ics', title: 'X', start: new Date(2026, 0, 1, 9).getTime(), end: new Date(2026, 0, 1, 10).getTime(), allDay: false, location: '', organizer: '' })).toMatch(/\[\.ics: calendar\]$/);
    expect(calendarNotes([])).toBe('');
    expect(calendarNotes([{ provider: 'ics', calendar: 'A', notes: ['rule', 'odd'] }])).toMatch(/only the first time of that event/);
  });
});
