// What the cockpit is told of the home screen: the very words that stand there.
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { PrivacyStrip } from '../command/PrivacyStrip';
import { applyQuality, setQualityChoice } from '../../services/quality';
import { readHome, useCockpitHome } from './useCockpitHome';

afterEach(() => { cleanup(); document.body.innerHTML = ''; });

const HOME = `<p class="nx-eye">Work desk</p><h2 class="nx-stage-state">Standby</h2><span class="nx-stage-activity-text">Type a job</span>
  <p class="nx-you" data-you="You">hello</p><p class="nx-say">Good evening.</p>
  <div class="nx-hud" data-tools="Reading a file"></div><svg><text class="nx-hud-key">Memories</text><text class="nx-hud-val" data-fill="0.20" text-anchor="start">8</text><text class="nx-hud-key">Power</text><text class="nx-hud-val" data-none="true" text-anchor="end">N/A</text></svg>`;

describe('the home screen, for the cockpit', () => {
  it('is read as it stands', () => {
    document.body.innerHTML = HOME;
    const h = readHome();
    expect([h.state, h.eye, h.note]).toEqual(['Standby', 'Work desk', 'Type a job']);
    expect(h.gauges).toEqual([{ label: 'Memories', value: '8', none: false, fill: 0.2, left: false }, { label: 'Power', value: 'N/A', none: true, fill: 0, left: true }]);
    expect([h.you, h.say, h.working]).toEqual(['YOU › hello', 'Good evening.', ['Reading a file']]);
  });

  it('finds the privacy strip the app really draws', () => {
    render(<PrivacyStrip sub={{ mic: 'off', vision: false } as never} place="cloud" onMute={() => undefined} />);
    const flags = readHome().flags;
    expect(flags.length).toBeGreaterThanOrEqual(3);
    expect(flags.filter((f) => f.on).map((f) => f.label)).toEqual([screen.getByText(/cloud/i).textContent]);
  });

  it('tells a new visual quality at once', async () => {
    applyQuality();
    const { bridge, invoke } = fakeBridge({ 'cockpit-ui:home': () => ({ ok: true, watch: true }) });
    renderHook(() => useCockpitHome(createIpcClient(bridge), false, () => undefined));
    const last = () => (invoke.mock.calls.filter((c: unknown[]) => c[0] === 'cockpit-ui:home' && c[1]).at(-1)?.[1] as { quality?: string } | undefined)?.quality;
    for (const q of ['cinematic', 'lightweight'] as const) {
      act(() => setQualityChoice(q));
      await waitFor(() => expect(last()).toBe(q));
    }
    act(() => setQualityChoice('auto'));
  });

  it('says nothing while no cockpit is open, and then each change once', async () => {
    document.body.insertAdjacentHTML('beforeend', HOME);
    let open = false;
    const { bridge, invoke, emit } = fakeBridge({ 'cockpit-ui:home': () => ({ ok: true, watch: open }) });
    renderHook(() => useCockpitHome(createIpcClient(bridge), false, () => undefined));
    const told = () => invoke.mock.calls.filter((c: unknown[]) => c[0] === 'cockpit-ui:home' && c[1]);
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(told()).toHaveLength(0);
    open = true;
    expect(document.documentElement.dataset.look).toBeUndefined();
    act(() => emit('cockpit:watch', { on: true }));
    expect(document.documentElement.dataset.look).toBe('cockpit');
    await waitFor(() => expect(told()).toHaveLength(1));
    act(() => { document.querySelector('.nx-stage-state')!.textContent = 'Thinking'; });
    await waitFor(() => expect(told()).toHaveLength(2));
    expect((told()[1][1] as { state: string }).state).toBe('Thinking');
  });
});
