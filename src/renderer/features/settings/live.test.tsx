// Freefall audit F16, on the page: Live mode's switch, consent screen, cost estimate, Start / Stop and status line.
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setLanguage } from '../../i18n';
import { LiveGroup } from './LiveGroup';
import { LIVE_BN, LIVE_EN } from './liveStrings';

afterEach(() => {
  cleanup();
  setLanguage('en');
});

const ESTIMATE = { estimate: true, currency: 'USD', model: 'gemini-3.8-live', low: 0.53, high: 1.88, asOf: '', frameGapSecs: 2 };
const BASE = { ok: true, mode: 'custom', provider: 'gemini', models: {}, ready: true, missing: [], liveMode: false, liveConsent: 0, liveEstimate: ESTIMATE };

function bridge(start: Record<string, unknown> = {}, liveAnswer: (args: { on: boolean }) => unknown = (a) => ({ ok: true, on: a.on })) {
  let config: Record<string, unknown> = { ...BASE, ...start };
  const fake = fakeBridge({
    'voice-beta:get-config': () => config,
    'voice-beta:save-config': (patch: unknown) => {
      config = { ...config, ...(patch as Record<string, unknown>) };
      return config;
    },
    'voice-beta:live': (args: unknown) => liveAnswer(args as { on: boolean }),
  });
  return { ...fake, ipc: createIpcClient(fake.bridge) };
}

const toggleOf = async () => (await screen.findByRole('checkbox', { name: LIVE_EN.label })) as HTMLInputElement;

describe('Live mode (freefall F16)', () => {
  it('is off by default and shows the per-hour estimate before it is offered', async () => {
    const { ipc } = bridge();
    render(<LiveGroup ipc={ipc} />);
    expect((await toggleOf()).checked).toBe(false);
    expect(screen.getByText(/about \$0\.53 to \$1\.88 per hour/)).toBeTruthy();
    expect(screen.getByText(/not been checked against Google's price page/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: LIVE_EN.start })).toBeNull();
  });

  it('is not offered at all without an estimate', async () => {
    const { ipc, invoke } = bridge({ liveEstimate: null });
    const { container } = render(<LiveGroup ipc={ipc} />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:get-config'));
    expect(container.textContent).toBe('');
  });

  it('asks for consent the first time; Cancel saves nothing', async () => {
    const { ipc, invoke } = bridge();
    render(<LiveGroup ipc={ipc} />);
    await userEvent.click(await toggleOf());
    const dialog = await screen.findByRole('dialog', { name: LIVE_EN.consentTitle });
    expect(within(dialog).getByText(/one picture every 2 seconds/)).toBeTruthy();
    expect(within(dialog).getByText(/Google \(Gemini Live API\)/)).toBeTruthy();
    expect(within(dialog).getByText(/about \$0\.53 to \$1\.88 per hour/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: LIVE_EN.cancel }));
    expect(invoke).not.toHaveBeenCalledWith('voice-beta:save-config', expect.anything());
    expect((await toggleOf()).checked).toBe(false);
  });

  it('Agree saves the consent with the switch, then Start and Stop go to main', async () => {
    const { ipc, invoke, emit } = bridge();
    render(<LiveGroup ipc={ipc} />);
    await userEvent.click(await toggleOf());
    await userEvent.click(await screen.findByRole('button', { name: LIVE_EN.agree }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { liveMode: true, liveConsent: 1 }));
    await userEvent.click(await screen.findByRole('button', { name: LIVE_EN.start }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:live', { on: true }));
    expect(await screen.findByText(/Live is on/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: LIVE_EN.stop }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:live', { on: false }));
    act(() => emit('voice-beta:live-state', { on: true, at: 1 }));
    expect(await screen.findByText(/Live is on/)).toBeTruthy();
    act(() => emit('voice-beta:live-state', { on: false, reason: 'stopped', at: 2 }));
    expect(await screen.findByText(LIVE_EN.off)).toBeTruthy();
  });

  it('with consent already given, the switch does not ask again', async () => {
    const { ipc, invoke } = bridge({ liveConsent: 1 });
    render(<LiveGroup ipc={ipc} />);
    await userEvent.click(await toggleOf());
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { liveMode: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says why Live could not start', async () => {
    const { ipc } = bridge({ liveMode: true, liveConsent: 1 }, () => ({ ok: false, on: false, code: 'local_only' }));
    render(<LiveGroup ipc={ipc} />);
    await userEvent.click(await screen.findByRole('button', { name: LIVE_EN.start }));
    expect(await screen.findByText(LIVE_EN['code.local_only'])).toBeTruthy();
  });

  it('shows Live as on when Settings opens while it runs (review finding 4)', async () => {
    const { ipc } = bridge({ liveMode: true, liveConsent: 1, liveRunning: true });
    render(<LiveGroup ipc={ipc} />);
    expect(await screen.findByRole('button', { name: LIVE_EN.stop })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(LIVE_EN.on);
  });

  it('says why a character without the screen cannot use Live', async () => {
    const { ipc } = bridge({ liveMode: true, liveConsent: 1 }, () => ({ ok: false, on: false, code: 'character' }));
    render(<LiveGroup ipc={ipc} />);
    await userEvent.click(await screen.findByRole('button', { name: LIVE_EN.start }));
    expect(await screen.findByText(LIVE_EN['code.character'])).toBeTruthy();
  });

  it('the consent and cost lines promise no more than the code does (review finding 8)', async () => {
    expect(LIVE_EN.consentWhat).not.toMatch(/cannot be blacked out is not sent/);
    expect(LIVE_EN.consentWhat).toMatch(/cannot be read is not blacked out/);
    expect(LIVE_EN.consentCost).toMatch(/much higher/);
    expect(LIVE_EN.cost).toMatch(/much higher/);
  });

  it('has every string in Bangla too', async () => {
    expect(Object.keys(LIVE_BN).sort()).toEqual(Object.keys(LIVE_EN).sort());
    setLanguage('bn');
    const { ipc } = bridge();
    render(<LiveGroup ipc={ipc} />);
    expect(await screen.findByRole('checkbox', { name: LIVE_BN.label })).toBeTruthy();
  });
});
