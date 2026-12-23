// Plain-text screen lane for a local model (FREEFALL_AUDIT.md F17), on the page: the switch (Settings > Interface).
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setAssistantName } from '../../i18n/name';
import { TextLaneGroup } from './TextLaneGroup';
import { TEXT_LANE_BN, TEXT_LANE_EN } from './textLaneStrings';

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

describe('Screen work for a local model (text lane)', () => {
  it('is off by default (also when main says nothing) and the switch saves only `textLane`', async () => {
    const { ipc, invoke } = bridge();
    render(<TextLaneGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: TEXT_LANE_EN.label })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await userEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { textLane: true }));
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(await screen.findByText(TEXT_LANE_EN.saved)).toBeTruthy();
  });

  it('shows the saved state and turns off', async () => {
    const { ipc, invoke } = bridge({ textLane: true });
    render(<TextLaneGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: TEXT_LANE_EN.label })) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await userEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { textLane: false }));
    await waitFor(() => expect(toggle.checked).toBe(false));
  });

  it('goes back and says so when the save fails', async () => {
    const { ipc } = bridge({ textLane: false }, () => ({ ok: false, code: 'bad_textLane' }));
    render(<TextLaneGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: TEXT_LANE_EN.label })) as HTMLInputElement;
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(false));
    expect(await screen.findByText(TEXT_LANE_EN.failed)).toBeTruthy();
  });

  it('is hidden when main cannot answer', async () => {
    const fake = fakeBridge({ 'voice-beta:get-config': () => ({ ok: false, code: 'x' }) });
    const { container } = render(<TextLaneGroup ipc={createIpcClient(fake.bridge)} />);
    await waitFor(() => expect(fake.invoke).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('names the assistant by its chosen name, never a fixed one, in English and Bangla', async () => {
    setAssistantName('Nova');
    const { ipc } = bridge();
    render(<TextLaneGroup ipc={ipc} />);
    expect(await screen.findByText(/Nova can hand a screen job to a plain-text lane/)).toBeTruthy();
    for (const key of Object.keys(TEXT_LANE_EN) as (keyof typeof TEXT_LANE_EN)[]) {
      expect(TEXT_LANE_EN[key]).not.toMatch(/Jarvis/);
      expect(TEXT_LANE_BN[key]).not.toMatch(/Jarvis|জার্ভিস/);
      expect(TEXT_LANE_BN[key].length).toBeGreaterThan(0);
    }
    expect(TEXT_LANE_BN.hint).toContain('{name}');
  });

  it('does not claim the list stays on this PC (the Ollama server can be another machine) and names the cloud rule', () => {
    expect(TEXT_LANE_EN.hint).not.toMatch(/stays on this PC|your own Ollama\./);
    expect(TEXT_LANE_EN.hint).toMatch(/goes only to your Ollama server/);
    expect(TEXT_LANE_EN.hint).toMatch(/another computer/);
    expect(TEXT_LANE_EN.hint).toMatch(/cloud brain/);
    expect(TEXT_LANE_BN.hint).not.toContain('এই পিসিতেই থাকে');
    expect(TEXT_LANE_BN.hint).toContain('Ollama সার্ভারে');
    expect(TEXT_LANE_BN.hint).toContain('ক্লাউড');
  });
});
