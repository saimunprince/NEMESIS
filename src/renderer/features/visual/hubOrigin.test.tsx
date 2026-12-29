import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { fakeBridge } from '../../test/fakes';
import { resetIpcForTests } from '../../services/ipc';
import { VisualFrame, resetHubOriginForTests } from './VisualFrame';

// SEC-03 step 3 (electron/services/hub-origin.js): with JARVIS_HUB_ORIGIN=1 the Hub's page comes from an
// address of its own; without it (the default) the frame is the srcdoc one, as before.
const PAGE = '<!DOCTYPE html><html><body><p>Hello</p><script>document.title = "x"</script></body></html>';
const OTHER = '<!DOCTYPE html><html><body><p>Second</p></body></html>';
const ADDRESS = `jarvis-hub://page/${'ab'.repeat(16)}`;

function bridge(answer: unknown) {
  const b = fakeBridge({ 'visual-hub:page': answer });
  (window as unknown as { electronAPI: unknown }).electronAPI = b.bridge;
  resetIpcForTests();
  resetHubOriginForTests();
  return b;
}
const frame = (c: HTMLElement) => c.querySelector('iframe');
const asked = (b: ReturnType<typeof fakeBridge>) => b.invoke.mock.calls.filter((c) => c[0] === 'visual-hub:page').length;

describe('Visual Hub frame: the page from its own origin', () => {
  beforeEach(() => resetHubOriginForTests());
  afterEach(() => {
    cleanup();
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    resetIpcForTests();
  });

  it('switch off (the default): the srcdoc frame at once, and main is asked only once', async () => {
    const b = bridge({ ok: false, code: 'off' });
    const first = render(<VisualFrame raw={PAGE} live={false} title="T" />);
    expect(frame(first.container)?.getAttribute('srcdoc')).toContain('<p>Hello</p>');
    expect(frame(first.container)?.hasAttribute('src')).toBe(false);
    await waitFor(() => expect(asked(b)).toBe(1));
    first.rerender(<VisualFrame raw={OTHER} live={false} title="T" />);
    await waitFor(() => expect(frame(first.container)?.getAttribute('srcdoc')).toContain('<p>Second</p>'));
    expect(asked(b)).toBe(1);
    expect(frame(first.container)?.getAttribute('sandbox')).toBe('allow-scripts');
  });

  it('no bridge at all (not in the app): the srcdoc frame, as before', async () => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    resetIpcForTests();
    const { container } = render(<VisualFrame raw={PAGE} live={false} title="T" />);
    await new Promise((r) => setTimeout(r, 20));
    expect(frame(container)?.getAttribute('srcdoc')).toContain('<p>Hello</p>');
  });

  it('switch on: the same sandbox, the page by its address, and no srcdoc', async () => {
    const b = bridge({ ok: true, url: ADDRESS });
    const { container } = render(<VisualFrame raw={PAGE} live={false} title="T" />);
    await waitFor(() => expect(frame(container)?.getAttribute('src')).toBe(ADDRESS));
    const f = frame(container)!;
    expect(f.hasAttribute('srcdoc')).toBe(false);
    expect(f.getAttribute('sandbox')).toBe('allow-scripts');
    expect(f.getAttribute('referrerpolicy')).toBe('no-referrer');
    // Main got the guarded document: the page's own policy is its first tag.
    const sent = b.invoke.mock.calls.find((c) => c[0] === 'visual-hub:page')![1] as { html: string };
    expect(sent.html.startsWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(sent.html).toContain('<p>Hello</p>');
  });

  it('an address that is not a Hub page is never put in the frame', async () => {
    const b = bridge({ ok: true, url: 'https://example.com/page' });
    const { container } = render(<VisualFrame raw={PAGE} live={false} title="T" />);
    await waitFor(() => expect(asked(b)).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(frame(container)?.hasAttribute('src')).toBe(false);
    expect(container.innerHTML).not.toContain('example.com');
  });
});
