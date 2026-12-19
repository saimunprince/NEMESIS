// Settings → Safety → Local-only mode (remediation L01): the switch reads and saves through IPC only.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { LOCAL_ONLY_BN, LOCAL_ONLY_EN, LocalOnlyGroup } from './LocalOnlyGroup';

afterEach(cleanup);

describe('Local-only mode switch', () => {
  it('shows the saved state off, turns on through local-only:set, and says what is blocked', async () => {
    let on = false;
    const { bridge, invoke } = fakeBridge({
      'local-only:get': () => ({ ok: true, on }),
      'local-only:set': (args: unknown) => {
        on = (args as { on: boolean }).on;
        return { ok: true, on };
      },
    });
    render(<LocalOnlyGroup ipc={createIpcClient(bridge)} conversationLive={false} />);
    const toggle = await screen.findByRole('checkbox', { name: new RegExp(LOCAL_ONLY_EN.label) });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(/Sign-in, account sync, update checks/)).toBeTruthy();
    await userEvent.click(toggle);
    await waitFor(() => expect((toggle as HTMLInputElement).checked).toBe(true));
    expect(invoke).toHaveBeenCalledWith('local-only:set', { on: true });
  });

  it('a failed read offers a retry instead of a wrong state', async () => {
    const { bridge } = fakeBridge({ 'local-only:get': { ok: false, code: 'failed' } });
    render(<LocalOnlyGroup ipc={createIpcClient(bridge)} conversationLive={false} />);
    expect(await screen.findByText(LOCAL_ONLY_EN.failed)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('a refused save leaves the switch where it was', async () => {
    const { bridge } = fakeBridge({ 'local-only:get': { ok: true, on: false }, 'local-only:set': { ok: false, code: 'locked' } });
    render(<LocalOnlyGroup ipc={createIpcClient(bridge)} conversationLive={false} />);
    const toggle = await screen.findByRole('checkbox', { name: new RegExp(LOCAL_ONLY_EN.label) });
    await userEvent.click(toggle);
    await waitFor(() => expect((toggle as HTMLInputElement).checked).toBe(false));
  });

  it('has every string in Bangla too', () => {
    expect(Object.keys(LOCAL_ONLY_BN).sort()).toEqual(Object.keys(LOCAL_ONLY_EN).sort());
    for (const text of Object.values(LOCAL_ONLY_BN)) expect(text.length).toBeGreaterThan(0);
  });
});
