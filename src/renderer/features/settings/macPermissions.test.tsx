// Settings → Safety → macOS permissions (electron/platform/permissions.js): the states as macOS
// reports them, Ask and Open System Settings through IPC only, nothing shown off macOS.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { MAC_PERMISSIONS_BN, MAC_PERMISSIONS_EN, MacPermissionsGroup, readOsPermissions } from './MacPermissionsGroup';

afterEach(cleanup);

const perm = (state: string, canAsk = true, canRead = true) => ({ state, label: 'x', neededFor: 'y', fix: 'Allow it.', canRead, canAsk });

describe('macOS permissions group', () => {
  it('shows nothing where the permissions do not apply, or when there is no answer', async () => {
    const { bridge, invoke } = fakeBridge({ 'platform:permissions': { ok: true, applies: false, permissions: {} } });
    const { container } = render(<MacPermissionsGroup ipc={createIpcClient(bridge)} />);
    await waitFor(() => expect(invoke.mock.calls.some((c) => c[0] === 'platform:permissions')).toBe(true));
    expect(container.textContent).toBe('');
    cleanup();
    const none = fakeBridge({});
    const r2 = render(<MacPermissionsGroup ipc={createIpcClient(none.bridge)} />);
    await waitFor(() => expect(none.invoke).toHaveBeenCalled());
    expect(r2.container.textContent).toBe('');
  });

  it('lists each permission with its state; asks only when Ask is pressed, then reads again', async () => {
    let mic = 'not-determined';
    const { bridge, invoke } = fakeBridge({
      'platform:permissions': () => ({
        ok: true,
        applies: true,
        permissions: { microphone: perm(mic), screen: perm('denied'), accessibility: perm('granted'), automation: perm('cannot-check', false, false) },
      }),
      'platform:permission-request': (args: unknown) => {
        expect(args).toEqual({ id: 'microphone' });
        mic = 'granted';
        return { ok: true, id: 'microphone', state: 'granted' };
      },
      'platform:permission-settings': { ok: true, opened: 'x-apple.systempreferences:…' },
    });
    render(<MacPermissionsGroup ipc={createIpcClient(bridge)} />);
    expect(await screen.findByText(MAC_PERMISSIONS_EN.title)).toBeTruthy();
    expect(screen.getByText(MAC_PERMISSIONS_EN['state.not-determined'])).toBeTruthy();
    expect(screen.getByText(MAC_PERMISSIONS_EN['state.denied'])).toBeTruthy();
    expect(screen.getByText(MAC_PERMISSIONS_EN['state.granted'])).toBeTruthy();
    expect(screen.getByText(MAC_PERMISSIONS_EN['state.cannot-check'])).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('platform:permission-request', expect.anything());
    // Ask for microphone and screen; none for automation (macOS gives no way) or the granted one.
    expect(screen.getAllByRole('button', { name: MAC_PERMISSIONS_EN.ask })).toHaveLength(2);
    await userEvent.click(screen.getAllByRole('button', { name: MAC_PERMISSIONS_EN.ask })[0]);
    expect(await screen.findByText('Microphone: allowed.')).toBeTruthy();
    expect(invoke.mock.calls.filter((c) => c[0] === 'platform:permissions').length).toBeGreaterThanOrEqual(2);
    await userEvent.click(screen.getAllByRole('button', { name: MAC_PERMISSIONS_EN.open })[0]);
    expect(invoke).toHaveBeenCalledWith('platform:permission-settings', { id: 'screen' });
  });

  it('a refused ask says it is still not allowed; a permission macOS cannot ask for says so', async () => {
    const { bridge } = fakeBridge({
      'platform:permissions': { ok: true, applies: true, permissions: { screen: perm('denied'), camera: perm('denied') } },
      'platform:permission-request': (args: unknown) =>
        (args as { id: string }).id === 'screen' ? { ok: false, code: 'PERMISSION_DENIED', message: 'no' } : { ok: false, code: 'PLATFORM_RESTRICTION', message: 'no way' },
    });
    render(<MacPermissionsGroup ipc={createIpcClient(bridge)} />);
    const asks = await screen.findAllByRole('button', { name: MAC_PERMISSIONS_EN.ask });
    await userEvent.click(asks[0]);
    expect(await screen.findByText(/Screen Recording is still not allowed/)).toBeTruthy();
    await userEvent.click(screen.getAllByRole('button', { name: MAC_PERMISSIONS_EN.ask })[1]);
    expect(await screen.findByText(/no way to ask for Camera/)).toBeTruthy();
  });

  it('reads only known ids and states', () => {
    const r = readOsPermissions({ ok: true, applies: true, permissions: { screen: { state: 'weird' }, bogus: { state: 'granted' } } });
    expect(r).toEqual({ applies: true, permissions: { screen: { state: 'unknown', label: '', neededFor: '', fix: '', canRead: false, canAsk: false } } });
    expect(readOsPermissions({ ok: false })).toBeNull();
    expect(readOsPermissions(undefined)).toBeNull();
  });

  it('has every string in Bangla too', () => {
    expect(Object.keys(MAC_PERMISSIONS_BN).sort()).toEqual(Object.keys(MAC_PERMISSIONS_EN).sort());
    for (const text of Object.values(MAC_PERMISSIONS_BN)) expect(text.length).toBeGreaterThan(0);
  });
});
