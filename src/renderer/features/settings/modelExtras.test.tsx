// Roamies ideas plan R9 / R10 / R11 / R16 on the page: Lite mode (and its suggestion), "can see images"
// and a typed model ID for the local server, the retired-model switch, and token use on Home.
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient, type IpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { en } from '../../i18n/en';
import { bn } from '../../i18n/bn';
import { CustomModelId, LiteModeGroup, LocalVisionControl, ModelUseGroups, suggestLite } from './ModelExtras';
import { useVoiceConfig } from './useVoiceConfig';
import { compactCount, hudGauges, tokenText } from '../home/gauges';
import { useTokenUse } from '../home/useTokenUse';

afterEach(cleanup);

const BASE = { ok: true, mode: 'custom', provider: 'ollama', models: { ollama: 'qwen3:4b' }, ready: true, missing: [], lite: false, liteSuggestB: 8, localVision: { ollama: 'unset' }, replaceRetired: false, tokensOnHome: false };

function settingsBridge(start: Record<string, unknown> = {}) {
  let config: Record<string, unknown> = { ...BASE, ...start };
  const fake = fakeBridge({
    'voice-beta:get-config': () => config,
    'voice-beta:save-config': (patch: unknown) => {
      config = { ...config, ...(patch as Record<string, unknown>) };
      return config;
    },
  });
  return { ...fake, ipc: createIpcClient(fake.bridge), current: () => config };
}

function Lite({ ipc, suggestion }: { ipc: IpcClient; suggestion: number | null }) {
  const voice = useVoiceConfig(ipc);
  return <LiteModeGroup voice={voice} conversationLive={false} suggestion={suggestion} model="qwen3:4b" />;
}

function Vision({ ipc }: { ipc: IpcClient }) {
  const voice = useVoiceConfig(ipc);
  return <LocalVisionControl voice={voice} conversationLive={false} />;
}

function Use({ ipc }: { ipc: IpcClient }) {
  const voice = useVoiceConfig(ipc);
  return <ModelUseGroups ipc={ipc} voice={voice} conversationLive={false} />;
}

describe('Lite mode (R9)', () => {
  it('is suggested only for a small local model whose size is known, below the threshold, while off', () => {
    const sizes = { 'qwen3:4b': 4, 'big:70b': 70 };
    expect(suggestLite({ main: 'ollama', model: 'qwen3:4b', sizes, threshold: 8 })).toBe(4);
    expect(suggestLite({ main: 'ollama', model: 'big:70b', sizes, threshold: 8 })).toBeNull();
    expect(suggestLite({ main: 'ollama', model: 'unknown:latest', sizes, threshold: 8 })).toBeNull();
    expect(suggestLite({ main: 'ollama', model: 'qwen3:4b', sizes, threshold: 8, lite: true })).toBeNull();
    expect(suggestLite({ main: 'anthropic', model: 'qwen3:4b', sizes, threshold: 8 })).toBeNull();
    expect(suggestLite({ main: 'ollama', model: 'qwen3:4b', sizes, threshold: 3 })).toBeNull();
  });

  it('is off by default and the switch saves only `lite`', async () => {
    const { ipc, invoke, current } = settingsBridge();
    render(<Lite ipc={ipc} suggestion={null} />);
    const toggle = await screen.findByRole('checkbox', { name: en['rmx.lite.label'] });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText(en['rmx.lite.turnOn'])).toBeNull();
    await userEvent.click(toggle);
    await waitFor(() => expect((toggle as HTMLInputElement).checked).toBe(true));
    expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { lite: true });
    expect(current().lite).toBe(true);
  });

  it('the suggestion turns it on only when the user presses the button', async () => {
    const { ipc, invoke } = settingsBridge();
    render(<Lite ipc={ipc} suggestion={4} />);
    const button = await screen.findByRole('button', { name: en['rmx.lite.turnOn'] });
    expect(screen.getByText(/qwen3:4b is a small model \(4 billion parameters\)/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('voice-beta:save-config', expect.anything());
    await userEvent.click(button);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { lite: true }));
  });

  it('the threshold refuses a bad number and saves a good one', async () => {
    const { ipc, invoke } = settingsBridge();
    render(<Lite ipc={ipc} suggestion={null} />);
    const box = await screen.findByLabelText(en['rmx.lite.size']);
    await userEvent.clear(box);
    await userEvent.type(box, '500');
    await userEvent.click(screen.getByRole('button', { name: en['rmx.lite.sizeSave'] }));
    expect(await screen.findByText(en['rmx.lite.sizeBad'])).toBeTruthy();
    await userEvent.clear(box);
    await userEvent.type(box, '12');
    await userEvent.click(screen.getByRole('button', { name: en['rmx.lite.sizeSave'] }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { liteSuggestB: 12 }));
  });
});

describe('local server (R10)', () => {
  it('"can see images" starts not set and saves the choice', async () => {
    const { ipc, invoke } = settingsBridge();
    render(<Vision ipc={ipc} />);
    const unset = await screen.findByRole('radio', { name: en['rmx.vision.unset'] });
    expect((unset as HTMLInputElement).checked).toBe(true);
    await userEvent.click(screen.getByRole('radio', { name: en['rmx.vision.no'] }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { localVision: { ollama: 'no' } }));
    expect(await screen.findByText(/I can't look with this model/)).toBeTruthy();
  });

  it('a typed model ID is checked before it is used', async () => {
    const used: string[] = [];
    render(<CustomModelId onUse={(id) => used.push(id)} />);
    const box = screen.getByLabelText(en['rmx.custom.label']);
    await userEvent.type(box, 'has spaces');
    await userEvent.click(screen.getByRole('button', { name: en['rmx.custom.use'] }));
    expect(screen.getByRole('alert').textContent).toBe(en['rmx.custom.bad']);
    expect(used).toEqual([]);
    await userEvent.clear(box);
    await userEvent.type(box, 'my-own/model:7b-q4{Enter}');
    expect(used).toEqual(['my-own/model:7b-q4']);
  });
});

describe('retired model and token use switches (R11, R16)', () => {
  it('both are off by default and save on their own', async () => {
    const { ipc, invoke } = settingsBridge();
    render(<Use ipc={ipc} />);
    const retired = await screen.findByRole('checkbox', { name: en['rmx.retired.label'] });
    const tokens = screen.getByRole('checkbox', { name: en['rmx.tokens.label'] });
    await waitFor(() => expect((retired as HTMLInputElement).disabled).toBe(false));
    expect((retired as HTMLInputElement).checked).toBe(false);
    expect((tokens as HTMLInputElement).checked).toBe(false);
    await userEvent.click(retired);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { replaceRetired: true }));
    await userEvent.click(tokens);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { tokensOnHome: true }));
  });

  it('a replaced model is shown and the settings are read again', async () => {
    const { ipc, emit, invoke } = settingsBridge({ replaceRetired: true });
    render(<Use ipc={ipc} />);
    await screen.findByRole('checkbox', { name: en['rmx.retired.label'] });
    const reads = invoke.mock.calls.filter(([c]) => c === 'voice-beta:get-config').length;
    act(() => emit('voice-beta:model-replaced', { provider: 'anthropic', from: 'claude-haiku-4-5', to: 'claude-haiku-5-5' }));
    expect(await screen.findByText('claude-haiku-4-5 was retired: claude-haiku-5-5 is used now.')).toBeTruthy();
    await waitFor(() => expect(invoke.mock.calls.filter(([c]) => c === 'voice-beta:get-config').length).toBeGreaterThan(reads));
  });
});

describe('token use on Home (R16)', () => {
  const period = (tokens: number, cost: number | null, calls = 2, known = calls) => ({ calls, tokens, inputTokens: tokens, outputTokens: 0, costUsd: cost, costKnownCalls: known });

  it('writes counts short and shows a cost only when every call had one', () => {
    expect(compactCount(950)).toBe('950');
    expect(compactCount(12_400)).toBe('12.4k');
    expect(compactCount(340_000)).toBe('340k');
    expect(compactCount(3_200_000)).toBe('3.2M');
    expect(tokenText(period(12_400, 0.04))).toBe('12.4k · $0.04');
    expect(tokenText(period(500, 0.004))).toBe('500 · $0.004');
    expect(tokenText(period(12_400, null))).toBe('12.4k');
    expect(tokenText(period(12_400, 0.04, 3, 2))).toBe('12.4k');
  });

  it('adds two readings round the orb only when there is token use to show', () => {
    const words = { live: (n: number) => `${n}`, ready: () => 'Idle', turns: (n: number) => `${n}`, free: (v: string) => v };
    const label = (key: string) => key;
    const without = hudGauges({ metrics: null, memories: null, toolsLive: 0, toolsReady: 0, turns: 0 }, label, words);
    expect(without.right.map((g) => g.key)).toEqual(['app', 'memories', 'tools', 'context']);
    const withTokens = hudGauges({ metrics: null, memories: null, toolsLive: 0, toolsReady: 0, turns: 0, tokens: { today: period(1500, 0.01), month: period(40_000, null) } }, label, words);
    expect(withTokens.right.slice(4)).toEqual([
      { key: 'tokensToday', value: '1.5k · $0.01', fill: null },
      { key: 'tokensMonth', value: '40k', fill: null },
    ]);
  });

  it('the hook shows nothing while main says hidden, and the periods when shown', async () => {
    const hidden = fakeBridge({ 'voice-beta:token-use': { ok: true, show: false, reason: 'off' } });
    // One client per hook: a new client on every render would read again on every render.
    const hiddenIpc = createIpcClient(hidden.bridge);
    const off = renderHook(() => useTokenUse(hiddenIpc));
    await waitFor(() => expect(hidden.invoke).toHaveBeenCalledWith('voice-beta:token-use'));
    expect(off.result.current).toBeNull();
    const today = period(10, 0.001, 1);
    const shown = fakeBridge({ 'voice-beta:token-use': { ok: true, show: true, provider: 'anthropic', today, month: today } });
    const shownIpc = createIpcClient(shown.bridge);
    const on = renderHook(() => useTokenUse(shownIpc));
    await waitFor(() => expect(on.result.current).toEqual({ today, month: today }));
  });

  it('the hook does not read while Home is covered', async () => {
    const fake = fakeBridge({ 'voice-beta:token-use': { ok: true, show: false, reason: 'off' } });
    const ipc = createIpcClient(fake.bridge);
    renderHook(() => useTokenUse(ipc, false));
    await new Promise((r) => setTimeout(r, 10));
    expect(fake.invoke).not.toHaveBeenCalledWith('voice-beta:token-use');
  });
});

describe('strings', () => {
  it('every new string is in English and Bangla', () => {
    const keys = Object.keys(en).filter((k) => k.startsWith('rmx.') || k.startsWith('hud.tokens'));
    expect(keys.length).toBe(30);
    for (const key of keys) expect((bn as Record<string, string>)[key]?.length ?? 0).toBeGreaterThan(0);
  });
});
