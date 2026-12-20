// Roamies plan R4 on the page: the "Show me how" walkthrough switch (Settings > Interface).
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { en } from '../../i18n/en';
import { bn } from '../../i18n/bn';
import { setAssistantName } from '../../i18n/name';
import { WalkthroughGroup } from './WalkthroughGroup';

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

describe('Show me how (R4)', () => {
  it('is off by default (also when main says nothing) and the switch saves only `walkthrough`', async () => {
    const { ipc, invoke } = bridge();
    render(<WalkthroughGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: en['walk.label'] })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await userEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { walkthrough: true }));
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(await screen.findByText(en['walk.saved'])).toBeTruthy();
  });

  it('goes back and says so when the save fails', async () => {
    const { ipc } = bridge({ walkthrough: true }, () => ({ ok: false, code: 'bad_walkthrough' }));
    render(<WalkthroughGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: en['walk.label'] })) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(await screen.findByText(en['walk.failed'])).toBeTruthy();
  });

  it('is hidden when main cannot answer', async () => {
    const fake = fakeBridge({ 'voice-beta:get-config': () => ({ ok: false, code: 'x' }) });
    const { container } = render(<WalkthroughGroup ipc={createIpcClient(fake.bridge)} />);
    await waitFor(() => expect(fake.invoke).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('names the assistant by its chosen name, never a fixed one', async () => {
    setAssistantName('Nova');
    const { ipc } = bridge();
    render(<WalkthroughGroup ipc={ipc} />);
    expect(await screen.findByText(/Nova rings the button or menu/)).toBeTruthy();
    for (const key of ['walk.title', 'walk.label', 'walk.hint', 'walk.saved', 'walk.failed'] as const) {
      expect(en[key]).not.toMatch(/Jarvis/);
      expect(bn[key]).not.toMatch(/Jarvis|জার্ভিস/);
      expect(bn[key].length).toBeGreaterThan(0);
    }
    expect(bn['walk.hint']).toContain('{name}');
  });
});
