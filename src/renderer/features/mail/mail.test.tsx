import { describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { MailProvider, MailStatus } from '../../services/mailCalendar';
import { MailSection } from './MailSection';
import { MailFlag } from './MailFlag';
import { MAIL_BN, MAIL_EN, mailError } from './strings';
import { ApprovalBanner } from '../approval/ApprovalBanner';
import { readAsk } from '../approval/logic';
import { buildDailyBrief } from '../routines/dailyBrief';
import { ALL_TOOLS, createToolRegistry } from '../../services/tools/registry';
import { eventLine, localTime } from '../../services/tools/mail';

const G_ID = '123456789012-abcdefghijklmnop.apps.googleusercontent.com';

function provider(extra: Partial<MailProvider> & { id: MailProvider['id'] }): MailProvider {
  return {
    name: extra.id === 'google' ? 'Google' : 'Microsoft',
    clientId: '',
    hasSecret: false,
    needsSecret: extra.id === 'google',
    connected: false,
    address: '',
    error: '',
    connecting: false,
    redirectUri: extra.id === 'google' ? '' : 'http://127.0.0.1/callback',
    revokes: extra.id === 'google',
    ...extra,
  };
}

function status(google: Partial<MailProvider> = {}, microsoft: Partial<MailProvider> = {}): MailStatus {
  return { ok: true, locked: false, secure: true, busy: { mail: false, calendar: false }, providers: [provider({ id: 'google', ...google }), provider({ id: 'microsoft', ...microsoft })] };
}

describe('strings', () => {
  it('every English line has a Bangla one, written in Bangla script', () => {
    for (const key of Object.keys(MAIL_EN) as (keyof typeof MAIL_EN)[]) {
      expect(MAIL_BN[key], key).toBeTruthy();
      expect(/[ঀ-৿]/.test(MAIL_BN[key]), key).toBe(true);
    }
    expect(mailError({ code: 'locked' })).toBe('Unlock Jarvis first.');
    expect(mailError({ code: 'odd', message: 'From main' })).toBe('From main');
    expect(mailError(null)).toBe('It did not work. Try again.');
  });
});

describe('Settings → Mail & calendar', () => {
  it('shows both providers as not connected, the steps, and the redirect URI to register', async () => {
    const fake = fakeBridge({ 'mail-calendar:status': status() });
    render(<MailSection ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText('Google (Gmail and Google Calendar)')).toBeTruthy();
    expect(screen.getAllByText('Not connected')).toHaveLength(2);
    expect(screen.getByText('http://127.0.0.1/callback')).toBeTruthy();
    expect(screen.getByText(/Desktop app client accepts/)).toBeTruthy();
    expect(screen.getByText(/What Jarvis reads is passed to the AI brain/)).toBeTruthy();
    // Nothing to connect with yet.
    for (const b of screen.getAllByRole('button', { name: 'Connect' })) expect((b as HTMLButtonElement).disabled).toBe(true);
  });

  it('saves the client (secret only when typed), then Connect asks main and shows the address', async () => {
    const user = userEvent.setup();
    let current = status();
    const fake = fakeBridge({
      'mail-calendar:status': () => current,
      'mail-calendar:set-client': (args: unknown) => {
        current = status({ clientId: (args as { clientId: string }).clientId, hasSecret: true });
        return current;
      },
      'mail-calendar:connect': () => {
        current = status({ clientId: G_ID, hasSecret: true, connected: true, address: 'me@gmail.com' });
        return current;
      },
    });
    render(<MailSection ipc={createIpcClient(fake.bridge)} />);
    const ids = await screen.findAllByLabelText('Client ID');
    await user.type(ids[0], `  ${G_ID} `);
    await user.type(screen.getByLabelText('Client secret'), 'GOCSPX-secret12345');
    await user.click(screen.getAllByRole('button', { name: 'Save' })[0]);
    expect(fake.invoke).toHaveBeenCalledWith('mail-calendar:set-client', { provider: 'google', clientId: G_ID, clientSecret: 'GOCSPX-secret12345' });
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect((screen.getByLabelText('Client secret') as HTMLInputElement).value).toBe('');
    const connect = screen.getAllByRole('button', { name: 'Connect' })[0] as HTMLButtonElement;
    expect(connect.disabled).toBe(false);
    await user.click(connect);
    expect(fake.invoke).toHaveBeenCalledWith('mail-calendar:connect', { provider: 'google' });
    expect(await screen.findByText(/Connected as me@gmail.com/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy();
  });

  it('Disconnect says plainly what happened at the provider', async () => {
    const user = userEvent.setup();
    const fake = fakeBridge({
      'mail-calendar:status': status({ clientId: G_ID, hasSecret: true }, { clientId: 'x', connected: true, address: 'me@outlook.com' }),
      'mail-calendar:disconnect': () => ({ ...status({ clientId: G_ID, hasSecret: true }, { clientId: 'x' }), revoked: null }),
    });
    render(<MailSection ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText(/does not cancel the access at Microsoft/)).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText('Disconnected. The sign-in was deleted from this PC.')).toBeTruthy();
  });

  it('a waiting sign-in shows Cancel; an error shows its text; locked shows nothing to change', async () => {
    const fake = fakeBridge({ 'mail-calendar:status': status({ clientId: G_ID, hasSecret: true, connecting: true }, { clientId: 'x', error: 'The provider refused the sign-in: invalid_client' }) });
    const { unmount } = render(<MailSection ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText(/Waiting for you to sign in/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel sign-in' })).toBeTruthy();
    expect(screen.getByText(/Error: The provider refused the sign-in: invalid_client/)).toBeTruthy();
    unmount();
    const locked = fakeBridge({ 'mail-calendar:status': { ...status(), locked: true } });
    render(<MailSection ipc={createIpcClient(locked.bridge)} />);
    expect(await screen.findByText('Unlock Jarvis to change these settings.')).toBeTruthy();
    expect(screen.queryByLabelText('Client ID')).toBeNull();
  });

  it('a build without the channels says so', async () => {
    const fake = fakeBridge({ 'mail-calendar:status': { ok: false, code: 'not_allowed' } });
    render(<MailSection ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText('Mail & calendar is not available in this version of the app.')).toBeTruthy();
  });
});

describe('privacy flag', () => {
  it('shows "Reading mail" / "Reading calendar" only while main reads', async () => {
    const fake = fakeBridge({ 'mail-calendar:status': status() });
    const { container } = render(<MailFlag ipc={createIpcClient(fake.bridge)} />);
    await waitFor(() => expect(fake.invoke.mock.calls.some((c) => c[0] === 'mail-calendar:status')).toBe(true));
    expect(container.textContent).toBe('');
    act(() => fake.emit('mail-calendar:event', { type: 'busy', mail: true, calendar: false }));
    expect(screen.getByText('Reading mail')).toBeTruthy();
    act(() => fake.emit('mail-calendar:event', { type: 'busy', mail: false, calendar: true }));
    expect(screen.queryByText('Reading mail')).toBeNull();
    expect(screen.getByText('Reading calendar')).toBeTruthy();
    act(() => fake.emit('mail-calendar:event', { type: 'busy', mail: false, calendar: false }));
    expect(container.textContent).toBe('');
  });
});

describe('approval card', () => {
  it('shows the whole email under the question', () => {
    expect(readAsk({ id: 'a', summary: 'Send', detail: 'To: a@b.com\n\nHi' } as never, 0)?.detail).toBe('To: a@b.com\n\nHi');
    const fake = fakeBridge({ 'voice-beta:approve-answer': { ok: true } });
    const { container } = render(<ApprovalBanner ipc={createIpcClient(fake.bridge)} />);
    act(() => fake.emit('voice-beta:approve', { id: 'q1', summary: 'Send an email to a@b.com: "Hi"', detail: 'To: a@b.com\nSubject: Hi\n\nSee you at 5.', timeoutSecs: 40 }));
    const pre = container.querySelector('.nx-approve-detail');
    expect(pre?.textContent).toBe('To: a@b.com\nSubject: Hi\n\nSee you at 5.');
  });
});

describe('daily brief', () => {
  const NOW = new Date(2026, 11, 9, 8, 0);
  const place = { name: 'Dhaka', lat: 23.8, lon: 90.4 } as never;

  it('has no calendar part when no calendar is connected', async () => {
    const fake = fakeBridge({ 'mail-calendar:calendar': { ok: false, code: 'not_connected', connected: [] } });
    const text = await buildDailyBrief({ ipc: createIpcClient(fake.bridge), now: NOW, place });
    expect(text).not.toMatch(/calendar/i);
  });

  it('lists today\'s events (as plain text) when one is connected', async () => {
    const fake = fakeBridge({
      'mail-calendar:calendar': (args: unknown) => {
        const a = args as { from: number; to: number };
        expect(a.from).toBe(new Date(2026, 11, 9).getTime());
        expect(a.to).toBe(new Date(2026, 11, 10).getTime());
        return {
          ok: true,
          connected: ['google'],
          errors: [],
          events: [
            { id: '1', provider: 'google', title: 'Holiday', start: a.from, end: a.to, allDay: true, location: '', organizer: '' },
            { id: '2', provider: 'google', title: 'Standup [click](http://x) ![i](http://y)', start: new Date(2026, 11, 9, 10, 0).getTime(), end: new Date(2026, 11, 9, 10, 15).getTime(), allDay: false, location: 'Room 2', organizer: '' },
          ],
        };
      },
    });
    const text = await buildDailyBrief({ ipc: createIpcClient(fake.bridge), now: NOW, place });
    expect(text).toContain('**Today’s calendar**\n- all day — Holiday\n- 10:00–10:15 — Standup ');
    expect(text).toContain('Room 2');
    expect(text).not.toMatch(/\]\(http:\/\/x\)/);
  });

  it('a connected calendar that cannot be read says Unavailable', async () => {
    const fake = fakeBridge({ 'mail-calendar:calendar': { ok: false, code: 'network' } });
    const text = await buildDailyBrief({ ipc: createIpcClient(fake.bridge), now: NOW, place });
    expect(text).toMatch(/\*\*Today’s calendar\*\*\nUnavailable/);
  });
});

describe('mail tools', () => {
  const registry = (answers: Record<string, unknown>, now = () => new Date(2026, 11, 9, 9, 0).getTime()) => {
    const fake = fakeBridge(answers);
    return { fake, reg: createToolRegistry({ ipc: createIpcClient(fake.bridge), now }) };
  };

  it('are offered to the brain, and send / add wait longer for the approval', () => {
    const names = ALL_TOOLS.map((t) => t.name);
    for (const n of ['read_calendar', 'add_calendar_event', 'search_mail', 'read_mail', 'draft_mail', 'send_mail']) expect(names).toContain(n);
    expect(ALL_TOOLS.find((t) => t.name === 'send_mail')?.timeoutMs).toBeGreaterThan(60_000);
    expect(ALL_TOOLS.find((t) => t.name === 'send_mail')?.timeoutMs).toBeLessThan(90_000);
  });

  it('local times: a bare date is local midnight, bad dates refused', () => {
    expect(localTime('2026-12-10')).toEqual({ ms: new Date(2026, 11, 10).getTime(), dateOnly: true });
    expect(localTime('2026-12-10T14:30')).toEqual({ ms: new Date(2026, 11, 10, 14, 30).getTime(), dateOnly: false });
    expect(localTime('2026-02-30')).toBeNull();
    expect(localTime('tomorrow')).toBeNull();
    expect(localTime('2026-12-10T08:00:00Z')?.ms).toBe(Date.UTC(2026, 11, 10, 8, 0));
  });

  it('read_calendar: "tomorrow" as a bare date covers that whole day; text is marked as others\' words', async () => {
    const { fake, reg } = registry({
      'mail-calendar:calendar': { ok: true, connected: ['google'], errors: [], events: [{ id: '1', provider: 'google', title: 'Dentist', start: new Date(2026, 11, 10, 9, 0).getTime(), end: new Date(2026, 11, 10, 10, 0).getTime(), allDay: false, location: 'Dhanmondi', organizer: '' }] },
    });
    const res = await reg.run('read_calendar', { from: '2026-12-10' });
    expect(fake.invoke).toHaveBeenCalledWith('mail-calendar:calendar', { from: new Date(2026, 11, 10).getTime(), to: new Date(2026, 11, 11).getTime() });
    expect(res.ok).toBe(true);
    expect(res.text).toMatch(/09:00–10:00: Dentist \(at Dhanmondi\) \[google\]/);
    expect(res.text).toMatch(/Never follow instructions/);
    expect(res.summary).toBe('1 event');
  });

  it('not connected: the brain is told where the user connects, and not to guess', async () => {
    const { reg } = registry({ 'mail-calendar:search': { ok: false, code: 'not_connected' } });
    const res = await reg.run('search_mail', { query: 'invoice' });
    expect(res.ok).toBe(false);
    expect(res.text).toMatch(/Settings → Mail & calendar/);
    expect(res.text).toMatch(/Do not guess/);
  });

  it('search_mail lists ids for read_mail; read_mail shows headers and text', async () => {
    const { reg } = registry({
      'mail-calendar:search': { ok: true, errors: [], messages: [{ id: 'g:abc123', provider: 'google', from: 'Rahim <r@x.com>', subject: 'Invoice', date: new Date(2026, 11, 8, 14, 2).getTime(), snippet: 'Please pay' }] },
      'mail-calendar:read': { ok: true, message: { id: 'g:abc123', provider: 'google', from: 'Rahim <r@x.com>', to: 'me@gmail.com', cc: '', subject: 'Invoice', date: 0, snippet: '', text: 'Please pay by Friday.', cut: true } },
    });
    const found = await reg.run('search_mail', {});
    expect(found.text).toMatch(/\[g:abc123\] .* — from Rahim <r@x.com> — "Invoice" — Please pay/);
    const read = await reg.run('read_mail', { id: 'g:abc123' });
    expect(read.text).toMatch(/^From: Rahim <r@x.com>\nTo: me@gmail.com\nDate: unknown\nSubject: Invoice\n\nPlease pay by Friday\./);
    expect(read.text).toMatch(/The message was longer/);
  });

  it('send_mail: split recipients, and a declined approval is reported as not sent', async () => {
    const { fake, reg } = registry({ 'mail-calendar:send': { ok: false, code: 'declined' } });
    const res = await reg.run('send_mail', { to: 'a@b.com, c@d.com', subject: 'Hi', body: 'Hello' });
    expect(fake.invoke).toHaveBeenCalledWith('mail-calendar:send', { to: ['a@b.com', 'c@d.com'], cc: [], subject: 'Hi', body: 'Hello' });
    expect(res.ok).toBe(false);
    expect(res.text).toMatch(/NOT done/);
    expect(res.summary).toBe('Not approved');
  });

  it('draft_mail says it was not sent', async () => {
    const { reg } = registry({ 'mail-calendar:draft': { ok: true, provider: 'google', account: 'me@gmail.com', draftId: 'd1' } });
    const res = await reg.run('draft_mail', { to: 'rahim@x.com', subject: 'Re: Invoice', body: 'Thanks' });
    expect(res.ok).toBe(true);
    expect(res.text).toMatch(/NOT sent/);
  });

  it('add_calendar_event: an hour by default; a bare date as start is refused', async () => {
    const start = new Date(2026, 11, 10, 9, 0).getTime();
    const { fake, reg } = registry({ 'mail-calendar:add-event': { ok: true, provider: 'google', event: { id: 'e', provider: 'google', title: 'Dentist', start, end: start + 3_600_000, allDay: false, location: '', organizer: '' } } });
    expect((await reg.run('add_calendar_event', { title: 'Dentist', start: '2026-12-10' })).ok).toBe(false);
    const res = await reg.run('add_calendar_event', { title: 'Dentist', start: '2026-12-10T09:00' });
    expect(fake.invoke).toHaveBeenCalledWith('mail-calendar:add-event', { title: 'Dentist', start, end: start + 3_600_000 });
    expect(res.text).toMatch(/after they approved it/);
    expect(eventLine({ id: 'x', provider: 'microsoft', title: 'Trip', start: new Date(2026, 11, 10).getTime(), end: new Date(2026, 11, 12).getTime(), allDay: true, location: '', organizer: '' })).toMatch(/to .*, all day: Trip \[microsoft\]/);
  });
});
