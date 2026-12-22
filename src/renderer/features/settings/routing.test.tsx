// Plan I10 on the Settings page: the strong brain (one of the saved spare brains) and
// "meeting summaries on the local brain first". Both are off by default and save on their own.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient, type IpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { en } from '../../i18n/en';
import { RoutingGroup } from './RoutingGroup';
import { brainLabel } from './logic';
import { useVoiceConfig } from './useVoiceConfig';

afterEach(cleanup);

const BASE = { ok: true, mode: 'custom', provider: 'gemini', models: {}, ready: true, missing: [], fallback: ['anthropic', 'ollama'], strongBrain: '', summaryLocal: false };

function settingsBridge(start: Record<string, unknown> = {}, refuse = false) {
  let config: Record<string, unknown> = { ...BASE, ...start };
  const fake = fakeBridge({
    'voice-beta:get-config': () => config,
    'voice-beta:save-config': (patch: unknown) => {
      if (refuse) return { ok: false, code: 'bad_strong_brain' };
      config = { ...config, ...(patch as Record<string, unknown>) };
      return config;
    },
  });
  return { ...fake, ipc: createIpcClient(fake.bridge), current: () => config };
}

function Routing({ ipc }: { ipc: IpcClient }) {
  const voice = useVoiceConfig(ipc);
  return <RoutingGroup voice={voice} conversationLive={false} />;
}

const trigger = () => document.getElementById('nx-brain-strong') as HTMLButtonElement;

describe('the strong brain (plan I10)', () => {
  it('is none by default and offers only the saved spare brains', async () => {
    const { ipc, invoke } = settingsBridge();
    render(<Routing ipc={ipc} />);
    await waitFor(() => expect(trigger().textContent).toBe(en['route.strong.none']));
    await userEvent.click(trigger());
    const options = within(screen.getByRole('listbox')).getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual([en['route.strong.none'], brainLabel('anthropic'), brainLabel('ollama')]);
    expect(invoke).not.toHaveBeenCalledWith('voice-beta:save-config', expect.anything());
  });

  it('choosing one saves only `strongBrain`, and "None" turns it off again', async () => {
    const { ipc, invoke, current } = settingsBridge();
    render(<Routing ipc={ipc} />);
    await waitFor(() => expect(trigger().disabled).toBe(false));
    await userEvent.click(trigger());
    await userEvent.click(screen.getByRole('option', { name: brainLabel('anthropic') }));
    await waitFor(() => expect(current().strongBrain).toBe('anthropic'));
    expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { strongBrain: 'anthropic' });
    await waitFor(() => expect(trigger().textContent).toBe(brainLabel('anthropic')));
    await userEvent.click(trigger());
    await userEvent.click(screen.getByRole('option', { name: en['route.strong.none'] }));
    await waitFor(() => expect(current().strongBrain).toBe(''));
    expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { strongBrain: '' });
  });

  it('with no spare brain saved it cannot be chosen, and says what to do first', async () => {
    const { ipc } = settingsBridge({ fallback: [] });
    render(<Routing ipc={ipc} />);
    expect(await screen.findByText(en['route.strong.noSpares'])).toBeTruthy();
    expect(trigger().disabled).toBe(true);
  });

  it('a saved strong brain that is no longer a spare is shown as none', async () => {
    const { ipc } = settingsBridge({ strongBrain: 'openrouter' });
    render(<Routing ipc={ipc} />);
    await waitFor(() => expect(trigger().disabled).toBe(false));
    expect(trigger().textContent).toBe(en['route.strong.none']);
  });

  it('a refused save is shown, and the choice does not pretend to have changed', async () => {
    const { ipc } = settingsBridge({}, true);
    render(<Routing ipc={ipc} />);
    await waitFor(() => expect(trigger().disabled).toBe(false));
    await userEvent.click(trigger());
    await userEvent.click(screen.getByRole('option', { name: brainLabel('ollama') }));
    await waitFor(() => expect(document.querySelector('.nx-set-status[data-kind="error"]')).not.toBeNull());
    expect(trigger().textContent).toBe(en['route.strong.none']);
  });
});

describe('meeting summaries on the local brain (plan I10)', () => {
  it('is off by default and the switch saves only `summaryLocal`', async () => {
    const { ipc, invoke, current } = settingsBridge();
    render(<Routing ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: en['route.summary.label'] })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { summaryLocal: true });
    expect(current().summaryLocal).toBe(true);
  });
});
