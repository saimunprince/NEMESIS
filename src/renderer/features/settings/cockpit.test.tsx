// Settings → Interface → Cockpit link: off by default, and the page never gets the address or its code.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { CockpitGroup, InterfaceStyleGroup } from './CockpitGroup';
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

  it('offers the cockpit as the interface, off at first, and not when it is not built in', async () => {
    let now = { ok: true, on: false, available: true, showing: false, error: '' };
    const { bridge, invoke } = fakeBridge({ 'cockpit-ui:get': () => now, 'cockpit-ui:set': (a: unknown) => (now = { ...now, on: (a as { on: boolean }).on }) });
    const first = render(<InterfaceStyleGroup ipc={createIpcClient(bridge)} />);
    const toggle = (await screen.findByRole('checkbox')) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await userEvent.click(toggle);
    expect(invoke).toHaveBeenCalledWith('cockpit-ui:set', { on: true });
    await waitFor(() => expect(toggle.checked).toBe(true));
    first.unmount();
    now = { ...now, on: false, available: false };
    render(<InterfaceStyleGroup ipc={createIpcClient(bridge)} />);
    expect(((await screen.findByRole('checkbox')) as HTMLInputElement).disabled).toBe(true);
    expect(document.body.textContent).toContain(COCKPIT_EN.notBuilt);
  });

  it('Linux on Wayland: chosen, it says a restart is needed and offers Restart now; turned off, both go', async () => {
    let now = { ok: true, on: false, available: true, showing: false, error: '', reason: 'wayland', needsRestart: false, cosmic: false };
    const { bridge, invoke } = fakeBridge({
      'cockpit-ui:get': () => now,
      'cockpit-ui:set': (a: unknown) => { const on = (a as { on: boolean }).on; now = { ...now, on, needsRestart: on }; return { ...now, restart: on }; },
      'cockpit-ui:restart': () => ({ ok: true }),
    });
    render(<InterfaceStyleGroup ipc={createIpcClient(bridge)} />);
    const toggle = (await screen.findByRole('checkbox')) as HTMLInputElement;
    expect(toggle.disabled).toBe(false);
    expect(screen.queryByRole('button', { name: COCKPIT_EN.restartNow })).toBeNull();
    expect(document.body.textContent).not.toContain(COCKPIT_EN.restartNeeded);
    expect(document.body.textContent).not.toContain(COCKPIT_EN.notBuilt);
    expect(document.body.textContent).not.toContain(COCKPIT_EN.cosmicKeys);
    await userEvent.click(toggle);
    await screen.findByText(COCKPIT_EN.restartNeeded);
    expect(toggle.checked).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith('cockpit-ui:restart');
    await userEvent.click(screen.getByRole('button', { name: COCKPIT_EN.restartNow }));
    expect(invoke).toHaveBeenCalledWith('cockpit-ui:restart');
    await userEvent.click(toggle);
    await waitFor(() => expect(screen.queryByRole('button', { name: COCKPIT_EN.restartNow })).toBeNull());
    expect(document.body.textContent).not.toContain(COCKPIT_EN.restartNeeded);
  });

  it('COSMIC: says before the choice that its keys are added to COSMIC\'s custom shortcuts; a restart that is refused says so', async () => {
    const now = { ok: true, on: true, available: true, showing: false, error: '', reason: 'wayland', needsRestart: true, cosmic: true };
    const { bridge } = fakeBridge({ 'cockpit-ui:get': () => now, 'cockpit-ui:restart': () => ({ ok: false, code: 'not_needed' }) });
    render(<InterfaceStyleGroup ipc={createIpcClient(bridge)} />);
    await screen.findByText(COCKPIT_EN.cosmicKeys);
    expect(COCKPIT_EN.cosmicKeys).toMatch(/Ctrl\+Alt keys to COSMIC’s custom shortcuts/);
    await userEvent.click(await screen.findByRole('button', { name: COCKPIT_EN.restartNow }));
    await screen.findByText(COCKPIT_EN.failed);
  });

  it('the new lines name no assistant: the customer may have renamed it', () => {
    for (const all of [COCKPIT_EN, COCKPIT_BN]) for (const k of ['restartNeeded', 'restartNow', 'cosmicKeys'] as const) expect(all[k]).not.toMatch(/jarvis/i);
  });

  it('has every line in Bangla', () => {
    expect(Object.keys(COCKPIT_BN)).toEqual(Object.keys(COCKPIT_EN));
  });
});
