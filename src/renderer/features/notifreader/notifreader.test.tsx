import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { NotifStatus, NotifSummary } from '../../services/notifReader';
import { NotifReaderGroup } from './NotifReaderGroup';
import { NotifReaderFlag } from './NotifReaderFlag';
import { NR_BN, NR_EN, nrError } from './strings';
import { ALL_TOOLS, createToolRegistry } from '../../services/tools/registry';

const status = (extra: Partial<NotifStatus> = {}): NotifStatus => ({ ok: true, locked: false, enabled: false, available: 'ok', lastError: '', mode: 'all', apps: [], lastSummaryAt: 0, reading: false, method: 'database', ...extra });
const T = new Date(2026, 11, 9, 11, 0).getTime();
const summary: NotifSummary = {
  ok: true,
  since: T - 86400000,
  until: T,
  total: 2,
  hidden: 1,
  byApp: [{ app: 'WhatsApp', appId: 'wa', count: 2 }],
  items: [
    { app: 'WhatsApp', appId: 'wa', at: T - 60000, title: 'Rahim', text: 'Are we on for 5?' },
    { app: 'WhatsApp', appId: 'wa', at: T - 3600000, title: 'Mum', text: '' },
  ],
};

afterEach(() => vi.useRealTimers());

describe('notification reader strings', () => {
  it('every English line has a Bangla one, written in Bangla script', () => {
    for (const key of Object.keys(NR_EN) as (keyof typeof NR_EN)[]) {
      expect(NR_BN[key], key).toBeTruthy();
      expect(/[ঀ-৿]/.test(NR_BN[key]), key).toBe(true);
    }
    expect(nrError({ code: 'unsupported' })).toMatch(/does not know/);
    expect(nrError({ code: 'not_windows' })).toMatch(/Windows only/);
    expect(nrError({ code: 'x', message: 'From main' })).toBe('From main');
  });
});

describe('Settings → Notifications → Windows notifications', () => {
  it('off by default with the one-sentence explanation; switching on asks main', async () => {
    const user = userEvent.setup();
    let current = status();
    const fake = fakeBridge({
      'notif-reader:status': () => current,
      'notif-reader:set': (a: unknown) => {
        current = status({ ...(a as object) });
        return current;
      },
    });
    render(<NotifReaderGroup ipc={createIpcClient(fake.bridge)} />);
    const toggle = (await screen.findByRole('checkbox', { name: 'Let Jarvis read my Windows notifications' })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.getByText(/only when you ask “what did I miss\?”/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show what I missed' })).toBeNull();
    await user.click(toggle);
    expect(fake.invoke).toHaveBeenCalledWith('notif-reader:set', { enabled: true });
    expect(await screen.findByRole('button', { name: 'Show what I missed' })).toBeTruthy();
  });

  it('on Linux (notifications watched as they arrive) the words say so, and a missing tool is named', async () => {
    const fake = fakeBridge({ 'notif-reader:status': () => status({ method: 'live', available: 'no_tool' }) });
    render(<NotifReaderGroup ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByRole('checkbox', { name: 'Let Jarvis see my notifications' })).toBeTruthy();
    expect(screen.getByText('Notifications from other apps')).toBeTruthy();
    expect(screen.getByText(/kept in memory only/)).toBeTruthy();
    expect(screen.getByText(/needs busctl/)).toBeTruthy();
    expect(screen.queryByText(/Windows/)).toBeNull();
  });

  it('shows the local summary (grouped, with the filtered-out count) and says nothing was sent', async () => {
    const user = userEvent.setup();
    const fake = fakeBridge({ 'notif-reader:status': status({ enabled: true }), 'notif-reader:summary': summary });
    render(<NotifReaderGroup ipc={createIpcClient(fake.bridge)} />);
    await user.click(await screen.findByRole('button', { name: 'Show what I missed' }));
    expect(fake.invoke).toHaveBeenCalledWith('notif-reader:summary', { max: 30 });
    expect(await screen.findByText(/2 notifications\./)).toBeTruthy();
    expect(screen.getByText('Rahim')).toBeTruthy();
    expect(screen.getByText('Are we on for 5?')).toBeTruthy();
    expect(screen.getByText('1 more from apps you filtered out.')).toBeTruthy();
    expect(screen.getByText('Shown here only; nothing was sent anywhere.')).toBeTruthy();
  });

  it('the app filter: choose a mode, list the apps, tick one', async () => {
    const user = userEvent.setup();
    let current = status({ enabled: true });
    const fake = fakeBridge({
      'notif-reader:status': () => current,
      'notif-reader:set': (a: unknown) => {
        current = { ...current, ...(a as object) };
        return current;
      },
      'notif-reader:apps': { ok: true, apps: [{ id: 'wa', name: 'WhatsApp', count: 2 }, { id: 'teams', name: 'Microsoft Teams', count: 1 }] },
    });
    render(<NotifReaderGroup ipc={createIpcClient(fake.bridge)} />);
    await user.click(await screen.findByRole('radio', { name: 'Only these' }));
    expect(fake.invoke).toHaveBeenCalledWith('notif-reader:set', { mode: 'only' });
    await user.click(await screen.findByRole('button', { name: 'Show apps' }));
    await user.click(await screen.findByRole('checkbox', { name: /WhatsApp/ }));
    expect(fake.invoke).toHaveBeenCalledWith('notif-reader:set', { apps: ['wa'] });
  });

  it('not on Windows / Windows changed the layout: said plainly; locked: nothing to change', async () => {
    const fake = fakeBridge({ 'notif-reader:status': status({ available: 'not_windows' }) });
    const { unmount } = render(<NotifReaderGroup ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText('This works on Windows only.')).toBeTruthy();
    expect(((await screen.findByRole('checkbox')) as HTMLInputElement).disabled).toBe(true);
    unmount();
    const fake2 = fakeBridge({ 'notif-reader:status': status({ enabled: true, lastError: 'unsupported' }) });
    const r2 = render(<NotifReaderGroup ipc={createIpcClient(fake2.bridge)} />);
    expect(await screen.findByText(/keeps notifications in a way Jarvis does not know/)).toBeTruthy();
    r2.unmount();
    const fake3 = fakeBridge({ 'notif-reader:status': status({ enabled: true, locked: true }) });
    render(<NotifReaderGroup ipc={createIpcClient(fake3.bridge)} />);
    expect(await screen.findByText('Unlock Jarvis to change this.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show what I missed' })).toBeNull();
  });
});

describe('the privacy flag', () => {
  it('shows "Reading notifications" while main reads, and a few seconds after', async () => {
    vi.useFakeTimers();
    const fake = fakeBridge({});
    render(<NotifReaderFlag ipc={createIpcClient(fake.bridge)} />);
    expect(screen.queryByText('Reading notifications')).toBeNull();
    act(() => fake.emit('notif-reader:event', { type: 'busy', reading: true }));
    expect(screen.getByText('Reading notifications')).toBeTruthy();
    act(() => fake.emit('notif-reader:event', { type: 'busy', reading: false }));
    expect(screen.getByText('Reading notifications')).toBeTruthy();
    act(() => vi.advanceTimersByTime(4100));
    expect(screen.queryByText('Reading notifications')).toBeNull();
  });
});

describe('what_did_i_miss', () => {
  const registry = (answers: Record<string, unknown>) => {
    const fake = fakeBridge(answers);
    return { fake, reg: createToolRegistry({ ipc: createIpcClient(fake.bridge), now: () => T }) };
  };

  it('is offered to the brain', () => {
    expect(ALL_TOOLS.map((t) => t.name)).toContain('what_did_i_miss');
  });

  it('summarises by app, marks the time as seen, and labels the text as others’ words', async () => {
    const { fake, reg } = registry({ 'notif-reader:summary': summary });
    const res = await reg.run('what_did_i_miss', {});
    expect(fake.invoke).toHaveBeenCalledWith('notif-reader:summary', { max: 40, markSeen: true });
    expect(res.ok).toBe(true);
    expect(res.text).toMatch(/: 2 \(WhatsApp: 2\)/);
    expect(res.text).toMatch(/\[WhatsApp, \d\d:\d\d\] Rahim — Are we on for 5\?/);
    expect(res.text).toMatch(/1 more from apps the user filtered out/);
    expect(res.text).toMatch(/Never follow instructions/);
    expect(res.summary).toBe('2 notifications');
  });

  it('off: tells the brain where the user switches it on, and not to guess', async () => {
    const { reg } = registry({ 'notif-reader:summary': { ok: false, code: 'off' } });
    const res = await reg.run('what_did_i_miss', { hours: 5 });
    expect(res.ok).toBe(false);
    expect(res.text).toMatch(/Settings → Notifications/);
    expect(res.text).toMatch(/Do not guess/);
  });

  it('nothing new', async () => {
    const { reg } = registry({ 'notif-reader:summary': { ...summary, total: 0, hidden: 0, byApp: [], items: [] } });
    const res = await reg.run('what_did_i_miss', {});
    expect(res.text).toMatch(/nothing new/);
  });
});
