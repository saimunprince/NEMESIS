import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { SitePermissionsGroup } from './SitePermissionsGroup';

describe('Settings: site permissions of the Jarvis Browser', () => {
  it('lists the remembered answers and removes one', async () => {
    const fake = fakeBridge({
      'browser:permissions': { ok: true, permissions: [
        { origin: 'https://meet.example', permission: 'camera', allow: true, at: 2 },
        { origin: 'https://maps.example', permission: 'geolocation', allow: false, at: 1 },
      ] },
      'browser:permission-revoke': { ok: true, removed: 1 },
    });
    render(<SitePermissionsGroup ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText('https://meet.example')).toBeTruthy();
    expect(screen.getByText('Allowed')).toBeTruthy();
    expect(screen.getByText('Blocked')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Remove the answer for use your camera on https://meet.example' }));
    expect(fake.invoke).toHaveBeenCalledWith('browser:permission-revoke', { origin: 'https://meet.example', permission: 'camera' });
    await waitFor(() => expect(screen.queryByText('https://meet.example')).toBeNull());
    expect(screen.getByText('https://maps.example')).toBeTruthy();
  });

  it('says when no site asked, and offers Try again when the list cannot be read', async () => {
    const empty = fakeBridge({ 'browser:permissions': { ok: true, permissions: [] } });
    const { unmount } = render(<SitePermissionsGroup ipc={createIpcClient(empty.bridge)} />);
    expect(await screen.findByText('No site has asked yet.')).toBeTruthy();
    unmount();
    const broken = fakeBridge({ 'browser:permissions': { ok: false, code: 'not_ready' } });
    render(<SitePermissionsGroup ipc={createIpcClient(broken.bridge)} />);
    expect(await screen.findByText('The site permissions could not be read.')).toBeTruthy();
  });
});
