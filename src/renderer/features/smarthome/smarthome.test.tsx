import { describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { HomeStatus, HomeTest } from '../../services/homeAssistant';
import { HomeSection } from './HomeSection';
import { HomeFlag } from './HomeFlag';
import { HOME_BN, HOME_EN, homeError } from './strings';
import { urlKind } from './url';
import { ALL_TOOLS, createToolRegistry } from '../../services/tools/registry';
import { entityLine, HOME_TOOLS } from '../../services/tools/home';

const DOMAINS: HomeStatus['domains'] = {
  light: { risk: 'safe', modes: ['off', 'read', 'control'] },
  switch: { risk: 'safe', modes: ['off', 'read', 'control'] },
  media_player: { risk: 'safe', modes: ['off', 'read', 'control'] },
  fan: { risk: 'safe', modes: ['off', 'read', 'control'] },
  climate: { risk: 'approve', modes: ['off', 'read', 'approve'] },
  lock: { risk: 'approve', modes: ['off', 'read', 'approve'] },
  alarm_control_panel: { risk: 'approve', modes: ['off', 'read', 'approve'] },
  cover: { risk: 'approve', modes: ['off', 'read', 'approve'] },
  scene: { risk: 'approve', modes: ['off', 'read', 'approve'] },
  sensor: { risk: 'read', modes: ['off', 'read'] },
  binary_sensor: { risk: 'read', modes: ['off', 'read'] },
};

function status(extra: Partial<HomeStatus> = {}): HomeStatus {
  return {
    ok: true,
    locked: false,
    secure: true,
    busy: false,
    configured: false,
    url: '',
    hasToken: false,
    urlWarning: false,
    https: false,
    allow: { domains: { light: 'control', switch: 'control', media_player: 'control', fan: 'off', climate: 'read', lock: 'off', alarm_control_panel: 'off', cover: 'off', scene: 'off', sensor: 'off', binary_sensor: 'off' }, areas: [], entities: [] },
    domains: DOMAINS,
    ...extra,
  };
}

const TESTED: HomeTest = {
  ok: true,
  version: '2026.12.1',
  locationName: 'Home',
  total: 9,
  visible: 5,
  areas: ['Bedroom', 'Kitchen'],
  entities: [
    { id: 'light.kitchen', name: 'Kitchen light', domain: 'light', area: 'Kitchen' },
    { id: 'lock.front_door', name: 'Front door', domain: 'lock', area: 'Hall' },
  ],
  more: 0,
};

describe('strings and the address check', () => {
  it('every English line has a Bangla one, written in Bangla script', () => {
    for (const key of Object.keys(HOME_EN) as (keyof typeof HOME_EN)[]) {
      expect(HOME_BN[key], key).toBeTruthy();
      if (key !== 'shome.urlPlaceholder') expect(/[ঀ-৿]/.test(HOME_BN[key]), key).toBe(true);
    }
    expect(homeError({ code: 'unauthorized' })).toMatch(/did not accept the token/);
    expect(homeError({ code: 'odd', message: 'From main' })).toBe('From main');
  });

  it('warns for http across the internet only', () => {
    expect(urlKind('http://192.168.1.20:8123')).toBe('local');
    expect(urlKind('http://homeassistant.local:8123')).toBe('local');
    expect(urlKind('http://ha.example.com:8123')).toBe('plain');
    expect(urlKind('https://ha.example.com')).toBe('https');
    expect(urlKind('ftp://x')).toBe('bad');
    expect(urlKind('')).toBe('empty');
  });
});

describe('Settings → Smart home', () => {
  it('not connected: the steps are shown, Test is off, and a plain-http internet address is warned about', async () => {
    const user = userEvent.setup();
    const fake = fakeBridge({ 'home:status': status() });
    render(<HomeSection ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText('Not connected')).toBeTruthy();
    expect(screen.getByText(/Long-lived access tokens/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Test' }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText('Home Assistant address'), 'http://ha.example.com:8123');
    expect(screen.getByRole('alert').textContent).toMatch(/cross the internet unencrypted/);
    await user.clear(screen.getByLabelText('Home Assistant address'));
    await user.type(screen.getByLabelText('Home Assistant address'), 'http://192.168.1.20:8123');
    expect(screen.queryByText(/cross the internet unencrypted/)).toBeNull();
    expect(screen.getByText(/Plain http on your home network/)).toBeTruthy();
  });

  it('saves the address and token, then Test shows the version and counts and lists areas and devices', async () => {
    const user = userEvent.setup();
    let current = status();
    const fake = fakeBridge({
      'home:status': () => current,
      'home:set-connection': (args: unknown) => {
        const a = args as { url: string; token?: string };
        current = status({ configured: true, url: a.url, hasToken: Boolean(a.token) });
        return current;
      },
      'home:test': TESTED,
      'home:set-allow': (args: unknown) => {
        current = status({ ...current, allow: { ...current.allow, ...(args as object) } });
        return current;
      },
    });
    render(<HomeSection ipc={createIpcClient(fake.bridge)} />);
    await user.type(await screen.findByLabelText('Home Assistant address'), 'http://192.168.1.20:8123');
    await user.type(screen.getByLabelText('Long-lived access token'), 'abc.def.ghi');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.invoke).toHaveBeenCalledWith('home:set-connection', { url: 'http://192.168.1.20:8123', token: 'abc.def.ghi' }));
    expect(await screen.findByText('Saved: http://192.168.1.20:8123')).toBeTruthy();
    expect((screen.getByLabelText('Long-lived access token') as HTMLInputElement).value).toBe('');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText(/Home Assistant 2026.12.1 answered: 9 entities, 5 of them Jarvis may see/)).toBeTruthy();
    expect(screen.getByLabelText('Kitchen')).toBeTruthy();
    // Only devices of allowed kinds are offered (locks are off by default).
    expect(screen.getByText('Kitchen light')).toBeTruthy();
    expect(screen.queryByText('Front door')).toBeNull();
    await user.click(screen.getByLabelText('Kitchen'));
    await waitFor(() => expect(fake.invoke).toHaveBeenCalledWith('home:set-allow', { areas: ['Kitchen'] }));
  });

  it('a lock can be "see" or "approve every time", never plain control', async () => {
    const user = userEvent.setup();
    let current = status({ configured: true, url: 'http://192.168.1.20:8123', hasToken: true });
    const fake = fakeBridge({
      'home:status': () => current,
      'home:set-allow': (args: unknown) => {
        const d = (args as { domains: Record<string, string> }).domains;
        current = status({ ...current, allow: { ...current.allow, domains: { ...current.allow.domains, ...d } as HomeStatus['allow']['domains'] } });
        return current;
      },
    });
    render(<HomeSection ipc={createIpcClient(fake.bridge)} />);
    const lock = (await screen.findByLabelText('Locks')) as HTMLSelectElement;
    expect([...lock.options].map((o) => o.value)).toEqual(['off', 'read', 'approve']);
    await user.selectOptions(lock, 'approve');
    await waitFor(() => expect(fake.invoke).toHaveBeenCalledWith('home:set-allow', { domains: { lock: 'approve' } }));
    expect(await screen.findByText(/wait for your Approve on screen, every time/)).toBeTruthy();
  });

  it('locked: nothing to change is shown', async () => {
    const fake = fakeBridge({ 'home:status': status({ locked: true }) });
    render(<HomeSection ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText('Unlock Jarvis to change these settings.')).toBeTruthy();
    expect(screen.queryByLabelText('Home Assistant address')).toBeNull();
  });
});

describe('privacy strip flag', () => {
  it('shows "Smart home" exactly while main talks to Home Assistant', async () => {
    const fake = fakeBridge({ 'home:status': status() });
    render(<HomeFlag ipc={createIpcClient(fake.bridge)} />);
    await waitFor(() => expect(fake.invoke.mock.calls.some((c) => c[0] === 'home:status')).toBe(true));
    expect(screen.queryByText('Smart home')).toBeNull();
    act(() => fake.emit('home:event', { type: 'busy', busy: true }));
    expect(screen.getByText('Smart home')).toBeTruthy();
    act(() => fake.emit('home:event', { type: 'busy', busy: false }));
    expect(screen.queryByText('Smart home')).toBeNull();
  });
});

describe('home_state / home_action tools', () => {
  it('are offered to the engine', () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(names).toContain('home_state');
    expect(names).toContain('home_action');
    expect(HOME_TOOLS.find((t) => t.name === 'home_action')?.timeoutMs).toBeGreaterThan(60_000);
  });

  it('home_state lists what main allows, with what Jarvis may do', async () => {
    const fake = fakeBridge({
      'home:state': {
        ok: true,
        matched: 1,
        visible: 3,
        areasKnown: true,
        entities: [{ id: 'lock.front_door', name: 'Front door', domain: 'lock', kind: 'lock', area: 'Hall', state: 'locked', info: {}, mode: 'approve' }],
      },
    });
    const reg = createToolRegistry({ ipc: createIpcClient(fake.bridge) });
    const res = await reg.run('home_state', { query: 'front door' });
    expect(res.ok).toBe(true);
    expect(res.text).toContain('Front door (lock.front_door) [Hall]: locked');
    expect(res.text).toContain('Approve on screen');
    expect(fake.invoke).toHaveBeenCalledWith('home:state', { query: 'front door' });
  });

  it('home_action: an unknown action never reaches main; refusals are explained', async () => {
    const fake = fakeBridge({ 'home:action': { ok: false, code: 'declined', message: 'x' } });
    const reg = createToolRegistry({ ipc: createIpcClient(fake.bridge) });
    const bad = await reg.run('home_action', { entity: 'lock.front_door', action: 'reload_core_config' });
    expect(bad.ok).toBe(false);
    expect(fake.invoke.mock.calls.some((c) => c[0] === 'home:action')).toBe(false);
    const res = await reg.run('home_action', { entity: 'lock.front_door', action: 'unlock' });
    expect(res.ok).toBe(false);
    expect(res.text).toMatch(/NOT done/);
  });

  it('home_action: done, with the new state', async () => {
    const fake = fakeBridge({
      'home:action': { ok: true, done: true, approved: false, entity: { id: 'light.kitchen', name: 'Kitchen light', domain: 'light', kind: 'light', area: 'Kitchen', state: 'on', info: { brightness_pct: 60 }, mode: 'control' } },
    });
    const reg = createToolRegistry({ ipc: createIpcClient(fake.bridge) });
    const res = await reg.run('home_action', { entity: 'light.kitchen', action: 'turn_on', value: 60 });
    expect(res.ok).toBe(true);
    expect(res.text).toContain('Kitchen light (light.kitchen) [Kitchen]: on; brightness_pct 60');
    expect(fake.invoke).toHaveBeenCalledWith('home:action', { entity: 'light.kitchen', action: 'turn_on', value: 60 });
  });

  it('a missing channel (older app) is reported as not available', async () => {
    const reg = createToolRegistry({ ipc: createIpcClient(fakeBridge({ 'home:state': { ok: false, code: 'not_allowed', message: 'blocked by preload allowlist' } }).bridge) });
    const res = await reg.run('home_state', {});
    expect(res.text).toMatch(/not available in this version/);
    expect(entityLine({ id: 'sensor.x', name: 'X', domain: 'sensor', kind: 'sensor', area: '', state: '5', info: { unit_of_measurement: '°C' }, mode: 'read' })).toBe('- X (sensor.x): 5; unit_of_measurement °C — see only');
  });
});
