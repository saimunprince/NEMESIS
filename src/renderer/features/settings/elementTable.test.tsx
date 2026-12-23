// Numbered controls (FREEFALL_AUDIT.md F11), on the page: the switch (Settings > Interface, beside the pointer preview).
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setAssistantName } from '../../i18n/name';
import { ElementTableGroup } from './ElementTableGroup';
import { ELEMENT_TABLE_BN, ELEMENT_TABLE_EN } from './elementTableStrings';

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

describe('Numbered controls (element table)', () => {
  it('is off by default (also when main says nothing) and the switch saves only `elementTable`', async () => {
    const { ipc, invoke } = bridge();
    render(<ElementTableGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: ELEMENT_TABLE_EN.label })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await userEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { elementTable: true }));
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(await screen.findByText(ELEMENT_TABLE_EN.saved)).toBeTruthy();
  });

  it('shows the saved state and turns off', async () => {
    const { ipc, invoke } = bridge({ elementTable: true });
    render(<ElementTableGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: ELEMENT_TABLE_EN.label })) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await userEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { elementTable: false }));
    await waitFor(() => expect(toggle.checked).toBe(false));
  });

  it('goes back and says so when the save fails', async () => {
    const { ipc } = bridge({ elementTable: false }, () => ({ ok: false, code: 'bad_elementTable' }));
    render(<ElementTableGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: ELEMENT_TABLE_EN.label })) as HTMLInputElement;
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(false));
    expect(await screen.findByText(ELEMENT_TABLE_EN.failed)).toBeTruthy();
  });

  it('is hidden when main cannot answer', async () => {
    const fake = fakeBridge({ 'voice-beta:get-config': () => ({ ok: false, code: 'x' }) });
    const { container } = render(<ElementTableGroup ipc={createIpcClient(fake.bridge)} />);
    await waitFor(() => expect(fake.invoke).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('names the assistant by its chosen name, never a fixed one, in English and Bangla', async () => {
    setAssistantName('Nova');
    const { ipc } = bridge();
    render(<ElementTableGroup ipc={ipc} />);
    expect(await screen.findByText(/so Nova can click one by its number/)).toBeTruthy();
    for (const key of Object.keys(ELEMENT_TABLE_EN) as (keyof typeof ELEMENT_TABLE_EN)[]) {
      expect(ELEMENT_TABLE_EN[key]).not.toMatch(/Jarvis/);
      expect(ELEMENT_TABLE_BN[key]).not.toMatch(/Jarvis|জার্ভিস/);
      expect(ELEMENT_TABLE_BN[key].length).toBeGreaterThan(0);
    }
    expect(ELEMENT_TABLE_BN.hint).toContain('{name}');
  });
});
