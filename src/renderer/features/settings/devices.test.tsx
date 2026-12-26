import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { DeviceList, TrustedDevice } from '../../types/ipc';
import { DevicesGroup, spacedCode } from './DevicesGroup';
import { DEVICES_EN } from './deviceStrings';

// Settings > Jarvis Remote > Linked devices (S03 / S04): the waiting phone and its code, the
// enrolled phones with permission switches and Revoke, the re-link note, and "Stop notifications"
// kept apart. Fakes only.

afterEach(cleanup);

const PHONE: TrustedDevice = { deviceId: 'D'.repeat(22), name: 'Android phone · Chrome', platform: 'web', permissions: ['talk', 'progress'], createdAt: 1, lastSeen: 1, revoked: false, live: false };

function listOf(over: Partial<DeviceList> = {}): DeviceList {
  return { ok: true, devices: [], pending: null, protected: true, readable: true, permissions: ['talk', 'progress', 'send_photo', 'approve', 'settings', 'computer'], ...over };
}

function setup(answers: Record<string, unknown>) {
  const fake = fakeBridge({ 'phone:devices': { ok: true, devices: [] }, ...answers });
  const user = userEvent.setup();
  render(<DevicesGroup ipc={createIpcClient(fake.bridge)} />);
  return { ...fake, user };
}

describe('linked devices', () => {
  it('with none linked: says so, and that phones linked before must link again', async () => {
    setup({ 'devices:list': listOf() });
    expect(await screen.findByText(DEVICES_EN['dev.none'])).toBeTruthy();
    expect(screen.getByText(DEVICES_EN['dev.relink'])).toBeTruthy();
  });

  it('a list that cannot be read says so with a retry, instead of showing nothing', async () => {
    setup({ 'devices:list': { ok: false, code: 'not_ready' }, 'phone:devices': { ok: false, code: 'network' } });
    expect(await screen.findByText(DEVICES_EN['dev.loadFailed'])).toBeTruthy();
    expect(await screen.findByText(DEVICES_EN['dev.notifyFailed'])).toBeTruthy();
  });

  it('without protected storage: says a phone cannot be linked here', async () => {
    setup({ 'devices:list': listOf({ protected: false }) });
    expect(await screen.findByText(DEVICES_EN['dev.unprotected'])).toBeTruthy();
  });

  it('a waiting phone shows its code; "Codes match" confirms it', async () => {
    let current = listOf({ pending: { deviceId: PHONE.deviceId, name: PHONE.name, platform: 'web', code: '038712', expiresAt: 9e15, replaces: false } });
    const s = setup({
      'devices:list': () => current,
      'devices:enrol-confirm': () => {
        current = listOf({ devices: [PHONE] });
        return { ok: true, device: PHONE };
      },
    });
    expect(await screen.findByText('038 712')).toBeTruthy();
    await s.user.click(screen.getByRole('button', { name: DEVICES_EN['dev.pending.yes'] }));
    expect(s.invoke).toHaveBeenCalledWith('devices:enrol-confirm', PHONE.deviceId);
    await waitFor(() => expect(screen.queryByText('038 712')).toBeNull());
    expect(await screen.findByText(PHONE.name)).toBeTruthy();
  });

  it('"Not mine" refuses the waiting phone', async () => {
    const s = setup({
      'devices:list': listOf({ pending: { deviceId: PHONE.deviceId, name: PHONE.name, platform: 'web', code: '111222', expiresAt: 9e15, replaces: false } }),
      'devices:enrol-reject': { ok: true },
    });
    await s.user.click(await screen.findByRole('button', { name: DEVICES_EN['dev.pending.no'] }));
    expect(s.invoke).toHaveBeenCalledWith('devices:enrol-reject', PHONE.deviceId);
  });

  it('a confirm that fails says why (locked)', async () => {
    const s = setup({
      'devices:list': listOf({ pending: { deviceId: PHONE.deviceId, name: PHONE.name, platform: 'web', code: '111222', expiresAt: 9e15, replaces: false } }),
      'devices:enrol-confirm': { ok: false, code: 'locked' },
    });
    await s.user.click(await screen.findByRole('button', { name: DEVICES_EN['dev.pending.yes'] }));
    expect(await screen.findByText(DEVICES_EN['dev.err.locked'])).toBeTruthy();
  });

  it('each permission is a switch; turning one on sends the whole new list', async () => {
    const s = setup({ 'devices:list': listOf({ devices: [PHONE] }), 'devices:set-permissions': { ok: true, device: { ...PHONE, permissions: ['talk', 'progress', 'send_photo'] } } });
    const row = await screen.findByText(PHONE.name);
    const item = row.closest('li')!;
    const talk = within(item).getByRole('checkbox', { name: DEVICES_EN['dev.perm.talk'] }) as HTMLInputElement;
    const photo = within(item).getByRole('checkbox', { name: DEVICES_EN['dev.perm.send_photo'] }) as HTMLInputElement;
    const computer = within(item).getByRole('checkbox', { name: DEVICES_EN['dev.perm.computer'] }) as HTMLInputElement;
    expect(talk.checked).toBe(true);
    expect(photo.checked).toBe(false);
    expect(computer.disabled).toBe(true);
    await s.user.click(photo);
    expect(s.invoke).toHaveBeenCalledWith('devices:set-permissions', { deviceId: PHONE.deviceId, permissions: ['talk', 'progress', 'send_photo'] });
  });

  it('Revoke asks first, then revokes', async () => {
    const s = setup({ 'devices:list': listOf({ devices: [PHONE] }), 'devices:revoke': { ok: true } });
    await s.user.click(await screen.findByRole('button', { name: DEVICES_EN['dev.revoke'] }));
    expect(s.invoke).not.toHaveBeenCalledWith('devices:revoke', expect.anything());
    expect(screen.getByText(/Its call ends now/)).toBeTruthy();
    await s.user.click(screen.getByRole('button', { name: DEVICES_EN['dev.revokeYes'] }));
    expect(s.invoke).toHaveBeenCalledWith('devices:revoke', PHONE.deviceId);
  });

  it('a revoke that could not be saved says it holds for now', async () => {
    const s = setup({ 'devices:list': listOf({ devices: [PHONE] }), 'devices:revoke': { ok: false, code: 'write_failed', revokedForNow: true } });
    await s.user.click(await screen.findByRole('button', { name: DEVICES_EN['dev.revoke'] }));
    await s.user.click(screen.getByRole('button', { name: DEVICES_EN['dev.revokeYes'] }));
    expect(await screen.findByText(DEVICES_EN['dev.err.revoked_for_now'])).toBeTruthy();
  });

  it('a "devices:changed" event loads the list again (a phone asked to link)', async () => {
    let current = listOf();
    const s = setup({ 'devices:list': () => current });
    await screen.findByText(DEVICES_EN['dev.none']);
    current = listOf({ pending: { deviceId: PHONE.deviceId, name: PHONE.name, platform: 'web', code: '424242', expiresAt: 9e15, replaces: false } });
    await act(async () => s.emit('devices:changed', {}));
    expect(await screen.findByText('424 242')).toBeTruthy();
  });

  it('"Stop notifications" is separate: it calls the old notification revoke only', async () => {
    const s = setup({ 'devices:list': listOf({ devices: [PHONE] }), 'phone:devices': { ok: true, devices: [{ id: '0123456789abcdef', name: 'Android phone · Chrome', label: 'Android phone · Chrome · added 2 Dec 2026' }] }, 'phone:revoke': { ok: true } });
    await s.user.click(await screen.findByRole('button', { name: DEVICES_EN['dev.notifyStop'] }));
    expect(s.invoke).toHaveBeenCalledWith('phone:revoke', '0123456789abcdef');
    expect(s.invoke).not.toHaveBeenCalledWith('devices:revoke', expect.anything());
  });
});

describe('the code', () => {
  it('is shown in two groups of three', () => {
    expect(spacedCode('012345')).toBe('012 345');
    expect(spacedCode('x')).toBe('x');
  });
});
