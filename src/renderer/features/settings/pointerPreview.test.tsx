// Pointer preview (FREEFALL_AUDIT.md F15), on the page: the switch (Settings > Interface, beside "Drawing on the screen").
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { en } from '../../i18n/en';
import { bn } from '../../i18n/bn';
import { setAssistantName } from '../../i18n/name';
import { PointerPreviewGroup } from './PointerPreviewGroup';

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

describe('Show what will be pressed (pointer preview)', () => {
  it('is off by default (also when main says nothing) and the switch saves only `pointerPreview`', async () => {
    const { ipc, invoke } = bridge();
    render(<PointerPreviewGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: en['pointerPreview.label'] })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await userEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { pointerPreview: true }));
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(await screen.findByText(en['pointerPreview.saved'])).toBeTruthy();
  });

  it('says that turning it off stops the preview at once', async () => {
    const { ipc, invoke } = bridge({ pointerPreview: true });
    render(<PointerPreviewGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: en['pointerPreview.label'] })) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await userEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { pointerPreview: false }));
    expect(await screen.findByText(en['pointerPreview.savedOff'])).toBeTruthy();
    expect(screen.queryByText(en['pointerPreview.saved'])).toBeNull();
  });

  it('goes back and says so when the save fails', async () => {
    const { ipc } = bridge({ pointerPreview: true }, () => ({ ok: false, code: 'bad_pointerPreview' }));
    render(<PointerPreviewGroup ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: en['pointerPreview.label'] })) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(await screen.findByText(en['pointerPreview.failed'])).toBeTruthy();
  });

  it('is hidden when main cannot answer', async () => {
    const fake = fakeBridge({ 'voice-beta:get-config': () => ({ ok: false, code: 'x' }) });
    const { container } = render(<PointerPreviewGroup ipc={createIpcClient(fake.bridge)} />);
    await waitFor(() => expect(fake.invoke).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('names the assistant by its chosen name, never a fixed one', async () => {
    setAssistantName('Nova');
    const { ipc } = bridge();
    render(<PointerPreviewGroup ipc={ipc} />);
    expect(await screen.findByText(/While Nova asks you about a click/)).toBeTruthy();
    for (const key of ['pointerPreview.title', 'pointerPreview.label', 'pointerPreview.hint', 'pointerPreview.saved', 'pointerPreview.savedOff', 'pointerPreview.failed'] as const) {
      expect(en[key]).not.toMatch(/Jarvis/);
      expect(bn[key]).not.toMatch(/Jarvis|জার্ভিস/);
      expect(bn[key].length).toBeGreaterThan(0);
    }
    expect(bn['pointerPreview.hint']).toContain('{name}');
  });
});
