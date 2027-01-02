// QA-INV-06 on the page: the Screen control switch (Settings > Interface). Off by default.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { en } from '../../i18n/en';
import { bn } from '../../i18n/bn';
import { setAssistantName } from '../../i18n/name';
import { ScreenControlGroup } from './ScreenControlGroup';

afterEach(() => {
  cleanup();
  setAssistantName('Jarvis');
});

const BASE = { ok: true, mode: 'custom', provider: 'anthropic', models: {}, ready: true, missing: [] };

function bridge(start: Record<string, unknown> = {}, save?: (patch: Record<string, unknown>) => unknown) {
  let config: Record<string, unknown> = { ...BASE, ...start };
  const fake = fakeBridge({
    'voice-beta:get-config': () => config,
    'voice-beta:save-config': (patch: unknown) => {
      if (save) return save(patch as Record<string, unknown>);
      const p = patch as Record<string, unknown>;
      config = { ...config, screen: { aim: p.screen === 'claude' ? 'claude' : 'off', chosen: true } };
      return config;
    },
  });
  return { ...fake, ipc: createIpcClient(fake.bridge) };
}

function label() {
  return en['screenCtl.label'].replace('{name}', 'Jarvis');
}

describe('Screen control switch (QA-INV-06)', () => {
  it('is off by default, says so, and turning it on saves screen: claude', async () => {
    const { ipc, invoke } = bridge({ screen: { aim: 'off', chosen: false } });
    render(<ScreenControlGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: label() })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.getByText(en['screenCtl.off'].replace('{name}', 'Jarvis'))).toBeTruthy();
    await userEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { screen: 'claude' }));
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(await screen.findByText(en['screenCtl.saved'])).toBeTruthy();
  });

  it('is off when main says nothing about the screen', async () => {
    const { ipc } = bridge();
    render(<ScreenControlGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: label() })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
  });

  it('shows a saved choice as on and turning it off saves screen: off', async () => {
    const { ipc, invoke } = bridge({ screen: { aim: 'claude', chosen: true } });
    render(<ScreenControlGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: label() })) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await userEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { screen: 'off' }));
    await waitFor(() => expect(toggle.checked).toBe(false));
  });

  it('switching windows is a switch of its own and leaves screen control off', async () => {
    const { ipc, invoke } = bridge({ screen: { aim: 'off', chosen: false } });
    render(<ScreenControlGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: en['screenCtl.windowsLabel'].replace('{name}', 'Jarvis') })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await userEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { windowSwitch: true }));
    await screen.findByText(en['screenCtl.saved']);
    expect(toggle.checked).toBe(true);
    expect((screen.getByRole('checkbox', { name: label() }) as HTMLInputElement).checked).toBe(false);
  });

  it('goes back and says so when the save fails', async () => {
    const { ipc } = bridge({ screen: { aim: 'off' } }, () => ({ ok: false, code: 'bad_screen' }));
    render(<ScreenControlGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: label() })) as HTMLInputElement;
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(false));
    expect(await screen.findByText(en['screenCtl.failed'])).toBeTruthy();
  });

  it('follows a rename and has Bangla text for every string', async () => {
    setAssistantName('Friday');
    const { ipc } = bridge();
    render(<ScreenControlGroup ipc={ipc} />);
    expect(await screen.findByRole('checkbox', { name: en['screenCtl.label'].replace('{name}', 'Friday') })).toBeTruthy();
    for (const key of ['screenCtl.title', 'screenCtl.label', 'screenCtl.hint', 'screenCtl.off', 'screenCtl.saved', 'screenCtl.failed'] as const) {
      expect(bn[key]).toBeTruthy();
      expect(bn[key]).not.toMatch(/Jarvis/);
      expect(en[key]).not.toMatch(/Jarvis/);
    }
  });
});

// Round 3 (outbound data): with the switch off the assistant can still take one picture of the screen
// when asked to look (take_screenshot), and every picture goes to the AI model in use. The text said
// "does not see your screen", and named no recipient.
describe('Screen control wording says what leaves the PC (round 3)', () => {
  it('does not claim the screen is never seen while the switch is off', () => {
    expect(en['screenCtl.off']).not.toMatch(/does not see/i);
    expect(en['screenCtl.off']).toMatch(/picture of your screen/i);
    expect(en['screenCtl.off']).toMatch(/AI model/);
    expect(bn['screenCtl.off']).not.toMatch(/দেখে না/);
    expect(bn['screenCtl.off']).toMatch(/AI মডেল/);
  });

  it('says where the pictures go, in both languages', () => {
    expect(en['screenCtl.hint']).toMatch(/sent to the AI model you use/);
    expect(en['screenCtl.hint']).toMatch(/Local-only mode/);
    expect(bn['screenCtl.hint']).toMatch(/AI মডেল/);
    expect(en['privacy.screenHint']).toMatch(/AI model/);
    expect(bn['privacy.screenHint']).toMatch(/AI মডেল/);
  });
});

// Production readiness 5A (26 Dec 2026): the switch was shown as if it worked everywhere; where the platform
// layer says the screen hands are not built (macOS, wlroots) or need a missing program, it now says so.
describe('Screen control switch where screen hands do not work', () => {
  const caps = (status: string) => ({ ok: true, os: 'linux', arch: 'x64', sessionType: 'wayland', desktop: '', packageKind: '', environment: 'linux-wayland-wlroots', secretsBackend: '', capabilities: { 'screen.hands': { status, reason: 'x' } } });

  it('says it does not work on this system when the platform layer says Pending or Unsupported', async () => {
    for (const status of ['Pending', 'Unsupported by platform']) {
      const fake = fakeBridge({ 'voice-beta:get-config': { ...BASE, screen: { aim: 'off', chosen: false } }, 'platform:capabilities': caps(status) });
      render(<ScreenControlGroup ipc={createIpcClient(fake.bridge)} />);
      await screen.findByText(en['screenCtl.unavailable']);
      cleanup();
    }
  });

  it('says a program is missing when it needs one, and nothing when it works', async () => {
    const missing = fakeBridge({ 'voice-beta:get-config': { ...BASE, screen: { aim: 'off', chosen: false } }, 'platform:capabilities': caps('Requires dependency') });
    render(<ScreenControlGroup ipc={createIpcClient(missing.bridge)} />);
    await screen.findByText(en['screenCtl.needsProgram']);
    cleanup();
    const works = fakeBridge({ 'voice-beta:get-config': { ...BASE, screen: { aim: 'off', chosen: false } }, 'platform:capabilities': caps('Implemented but not manually verified') });
    render(<ScreenControlGroup ipc={createIpcClient(works.bridge)} />);
    await screen.findByRole('checkbox', { name: label() });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(en['screenCtl.unavailable'])).toBeNull();
    expect(screen.queryByText(en['screenCtl.needsProgram'])).toBeNull();
  });

  it('has the lines in Bangla too', () => {
    expect(bn['screenCtl.unavailable']).toBeTruthy();
    expect(bn['screenCtl.needsProgram']).toBeTruthy();
  });
});
