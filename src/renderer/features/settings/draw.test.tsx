// Free drawing on the screen, on the page: the switch (Settings > Interface, beside "Show me how").
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { en } from '../../i18n/en';
import { bn } from '../../i18n/bn';
import { setAssistantName } from '../../i18n/name';
import { setSystemKind } from '../../i18n/system';
import { DrawGroup } from './DrawGroup';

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
      config = { ...config, ...(patch as Record<string, unknown>) };
      return config;
    },
  });
  return { ...fake, ipc: createIpcClient(fake.bridge) };
}

describe('Drawing on the screen', () => {
  it('is off by default (also when main says nothing) and the switch saves only `drawOnScreen`', async () => {
    const { ipc, invoke } = bridge();
    render(<DrawGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: en['draw.label'] })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await userEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { drawOnScreen: true }));
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(await screen.findByText(en['draw.saved'])).toBeTruthy();
  });

  it('says that turning it off stops drawing at once', async () => {
    const { ipc, invoke } = bridge({ drawOnScreen: true });
    render(<DrawGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: en['draw.label'] })) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await userEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { drawOnScreen: false }));
    expect(await screen.findByText(en['draw.savedOff'])).toBeTruthy();
    expect(screen.queryByText(en['draw.saved'])).toBeNull();
  });

  it('goes back and says so when the save fails', async () => {
    const { ipc } = bridge({ drawOnScreen: true }, () => ({ ok: false, code: 'bad_drawOnScreen' }));
    render(<DrawGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: en['draw.label'] })) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(await screen.findByText(en['draw.failed'])).toBeTruthy();
  });

  it('is hidden when main cannot answer', async () => {
    const fake = fakeBridge({ 'voice-beta:get-config': () => ({ ok: false, code: 'x' }) });
    const { container } = render(<DrawGroup ipc={createIpcClient(fake.bridge)} />);
    await waitFor(() => expect(fake.invoke).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('is not offered on Linux: the overlay there cannot draw', async () => {
    setSystemKind('linux');
    try {
      const { ipc, invoke } = bridge();
      const { container } = render(<DrawGroup ipc={ipc} />);
      await waitFor(() => expect(invoke).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 20));
      expect(container.innerHTML).toBe('');
    } finally {
      setSystemKind('windows');
    }
  });

  it('names the assistant by its chosen name, never a fixed one', async () => {
    setAssistantName('Nova');
    const { ipc } = bridge();
    render(<DrawGroup ipc={ipc} />);
    expect(await screen.findByText(/Nova can draw arrows, circles, boxes/)).toBeTruthy();
    for (const key of ['draw.title', 'draw.label', 'draw.hint', 'draw.saved', 'draw.savedOff', 'draw.failed'] as const) {
      expect(en[key]).not.toMatch(/Jarvis/);
      expect(bn[key]).not.toMatch(/Jarvis|জার্ভিস/);
      expect(bn[key].length).toBeGreaterThan(0);
    }
    expect(bn['draw.hint']).toContain('{name}');
  });
});
