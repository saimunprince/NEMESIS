// Settings → Interface → Cockpit link: off by default, and the page never gets the address or its code.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { CockpitGroup } from './CockpitGroup';
import { COCKPIT_BN, COCKPIT_EN } from './cockpitStrings';

afterEach(cleanup);
const base = { ok: true, on: false, running: false, connected: 0, port: 0, error: '' };

describe('Cockpit link', () => {
  it('starts off, turns on, and copies the link without showing it', async () => {
    let now = { ...base };
    const { bridge, invoke } = fakeBridge({
      'cockpit-link:get': () => now,
      'cockpit-link:set': (a: unknown) => (now = { ...now, on: (a as { on: boolean }).on, running: true, port: 47931 }),
      'cockpit-link:copy': () => ({ ok: true, clearsInMs: 60000 }),
    });
    render(<CockpitGroup ipc={createIpcClient(bridge)} />);
    const toggle = (await screen.findByRole('checkbox')) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.queryByRole('button', { name: COCKPIT_EN.copy })).toBeNull();
    await userEvent.click(toggle);
    await userEvent.click(await screen.findByRole('button', { name: COCKPIT_EN.copy }));
    await screen.findByText(COCKPIT_EN.copied);
    expect(invoke).toHaveBeenCalledWith('cockpit-link:set', { on: true });
    expect(document.body.textContent).not.toMatch(/ws:\/\//);
  });

  it('says so when Jarvis is locked, and stays off', async () => {
    const { bridge } = fakeBridge({ 'cockpit-link:get': () => base, 'cockpit-link:set': () => ({ ok: false, code: 'locked' }) });
    render(<CockpitGroup ipc={createIpcClient(bridge)} />);
    const toggle = (await screen.findByRole('checkbox')) as HTMLInputElement;
    await userEvent.click(toggle);
    await waitFor(() => expect(document.body.textContent).toMatch(/locked/i));
    expect(toggle.checked).toBe(false);
  });

  it('has every line in Bangla', () => {
    expect(Object.keys(COCKPIT_BN)).toEqual(Object.keys(COCKPIT_EN));
  });
});
