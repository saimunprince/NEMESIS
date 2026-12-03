import { describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { VisualHub } from '../../services/visual/hub';
import { VisualHubView } from './VisualHub';
import { VisualFrame } from './VisualFrame';

const PAGE = '<!DOCTYPE html><html><head><title>T</title></head><body><script>document.body.dataset.x=1</script>ok</body></html>';

function setup(answers: Record<string, unknown> = {}) {
  const fake = fakeBridge({ 'voice-beta:visual-run': { ok: true, run: 'x' }, 'voice-beta:visual-stop': { ok: true, stopped: true }, ...answers });
  let n = 0;
  const hub = new VisualHub({ ipc: createIpcClient(fake.bridge), newId: () => `run-${++n}` });
  return { fake, hub };
}

describe('the visual frame', () => {
  it('is sandboxed to scripts only, loads the page through srcdoc with its own policy', () => {
    const { container } = render(<VisualFrame raw={PAGE} live={false} title="T" />);
    const frame = container.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('src')).toBeNull();
    const doc = frame.getAttribute('srcdoc')!;
    expect(doc).toContain('http-equiv="Content-Security-Policy"');
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain('<script>document.body.dataset.x=1</script>');
  });

  it('draws nothing until there is some page', () => {
    const { container } = render(<VisualFrame raw="thinking…" live title="T" />);
    expect(container.querySelector('iframe')).toBeNull();
  });
});

describe('the Visual Hub', () => {
  it('shows an honest empty state, then streams a page asked for in the box', async () => {
    const { fake, hub } = setup();
    render(<VisualHubView hub={hub} onClose={() => {}} />);
    expect(screen.getByText('Nothing drawn yet.')).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Describe a page to draw'), 'A timeline of Moon missions');
    await userEvent.click(screen.getByRole('button', { name: /Draw/ }));
    expect(fake.invoke).toHaveBeenCalledWith('voice-beta:visual-run', expect.objectContaining({ prompt: 'Brief:\nA timeline of Moon missions' }));
    expect(screen.getByText('Asking the brain…')).toBeTruthy();
    act(() => fake.emit('voice-beta:visual', { run: 'run-1', kind: 'delta', text: PAGE }));
    expect(screen.getByRole('status').textContent).toMatch(/Drawing/);
    expect(screen.getByRole('button', { name: /Stop/ })).toBeTruthy();
    act(() => fake.emit('voice-beta:visual', { run: 'run-1', kind: 'done', status: 'done' }));
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('srcdoc')).toContain('ok</body>'));
    expect(screen.getByRole('status').textContent).toBe('Ready');
    expect(screen.getByLabelText('Change this page')).toBeTruthy();
    hub.dispose();
  });

  it('shows a refusal plainly and keeps a short history to switch between', async () => {
    const { fake, hub } = setup();
    render(<VisualHubView hub={hub} onClose={() => {}} />);
    await act(async () => {
      await hub.request({ brief: 'first', title: 'First', origin: 'brain' });
    });
    act(() => fake.emit('voice-beta:visual', { run: 'run-1', kind: 'done', status: 'failed', error: 'auth' }));
    expect(screen.getByRole('alert').textContent).toMatch(/refused the key/);
    await act(async () => {
      await hub.request({ brief: 'second', title: 'Second', origin: 'brain' });
    });
    const history = screen.getByRole('navigation', { name: 'Earlier visuals' });
    expect(history.textContent).toContain('First');
    await userEvent.click(screen.getByRole('button', { name: 'First' }));
    expect(screen.getByRole('alert').textContent).toMatch(/refused the key/);
    hub.dispose();
  });
});
