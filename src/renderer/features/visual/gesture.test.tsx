import { describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t, type MessageKey } from '../../i18n';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { VisualHub } from '../../services/visual/hub';
import { PrivacyStrip } from '../command/PrivacyStrip';
import { VisualHubView } from './VisualHub';
import { cameraInUse } from './gesture';

const tx = (key: string) => t(key as MessageKey);
const state = (phase: string, error = '') => ({ phase, prefs: { reach: 'medium', naturalScroll: true }, error, delegate: '' });

function setup(answers: Record<string, unknown>) {
  const fake = fakeBridge(answers);
  const ipc = createIpcClient(fake.bridge);
  render(<VisualHubView hub={new VisualHub({ ipc, newId: () => 'run-1' })} ipc={ipc} />);
  return fake;
}

describe('the Gesture switch on the Visual Hub', () => {
  it('shows the real state: off, starting, on, and off again from outside', async () => {
    const user = userEvent.setup();
    const fake = setup({ 'gesture:get-state': state('off'), 'gesture:start': state('starting'), 'gesture:stop': state('off') });
    const toggle = (await screen.findByRole('switch')) as HTMLInputElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.checked).toBe(false);
    expect(screen.getByText(t('gesture.off'))).toBeTruthy();

    await user.click(toggle);
    expect(fake.invoke).toHaveBeenCalledWith('gesture:start');
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(screen.getByText(t('gesture.starting'))).toBeTruthy();

    act(() => fake.emit('gesture:state', state('running')));
    expect(screen.getByText(tx('gesture.onCamera'))).toBeTruthy();

    // Ctrl + Alt + G, a lock or a camera fault: the main process says so and the switch follows.
    act(() => fake.emit('gesture:state', state('off', 'Gesture control stopped unexpectedly. Start it again.')));
    expect(toggle.checked).toBe(false);
    expect(screen.getByRole('alert').textContent).toBe('Gesture control stopped unexpectedly. Start it again.');

    await user.click(toggle);
    act(() => fake.emit('gesture:state', state('running')));
    await user.click(toggle);
    expect(fake.invoke).toHaveBeenCalledWith('gesture:stop');
    await waitFor(() => expect(toggle.checked).toBe(false));
  });

  it('is disabled and says so when gesture control does not answer', async () => {
    setup({});
    expect(await screen.findByText(tx('gesture.unavailable'))).toBeTruthy();
    expect((screen.getByRole('switch') as HTMLInputElement).disabled).toBe(true);
  });

  it('says when a start got no answer', async () => {
    const user = userEvent.setup();
    setup({ 'gesture:get-state': state('off') });
    const toggle = (await screen.findByRole('switch')) as HTMLInputElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    await user.click(toggle);
    expect((await screen.findByRole('alert')).textContent).toBe(t('gesture.failed'));
    expect(toggle.checked).toBe(false);
  });
});

describe('the camera flag', () => {
  const sub = { mic: 'off', vision: false, tools: [] } as never;

  it('counts the camera as in use from starting until off', () => {
    expect(cameraInUse(null)).toBe(false);
    expect(cameraInUse(state('off') as never)).toBe(false);
    expect(cameraInUse(state('starting') as never)).toBe(true);
    expect(cameraInUse(state('running') as never)).toBe(true);
  });

  it('is on the privacy strip only while gesture control holds the camera', () => {
    const { rerender } = render(<PrivacyStrip sub={sub} place="local" onMute={() => {}} />);
    expect(screen.queryByText(tx('privacy.camGesture'))).toBeNull();
    rerender(<PrivacyStrip sub={sub} place="local" onMute={() => {}} camera />);
    expect(screen.getByText(tx('privacy.camGesture'))).toBeTruthy();
  });
});
