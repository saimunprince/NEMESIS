import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PrivacyDataGroup, LegalLinks, UsageSharingToggle } from './PrivacyDataGroup';
import { MemoryRecoveryBanner } from '../memory/MemoryRecoveryBanner';
import type { IpcClient } from '../../services/ipc';

const INFO = {
  ok: true,
  token: 'erase-all-my-data',
  lastErase: null,
  targets: [
    { kind: 'dir', path: 'C:\\Users\\me\\Documents\\Jarvis Data' },
    { kind: 'contents', path: 'C:\\Users\\me\\AppData\\Roaming\\jarvis' },
  ],
};

function fakeIpc(answers: Record<string, unknown>) {
  const invoke = vi.fn(async (ch: string) => answers[ch]);
  return { ipc: { invoke } as unknown as IpcClient, invoke };
}

describe('Settings > Account: your data', () => {
  it('opens the bundled privacy policy and terms', async () => {
    const { ipc, invoke } = fakeIpc({ 'legal:open': { ok: true } });
    const { container } = render(<LegalLinks ipc={ipc} />);
    fireEvent.click(container.querySelector('[data-legal="privacy"]')!);
    fireEvent.click(container.querySelector('[data-legal="eula"]')!);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('legal:open', { doc: 'eula' }));
    expect(invoke).toHaveBeenCalledWith('legal:open', { doc: 'privacy' });
  });

  it('usage statistics: shows the saved state (off), turns on through usage-sharing:set', async () => {
    const { ipc, invoke } = fakeIpc({ 'usage-sharing:get': { ok: true, on: false, chosen: false }, 'usage-sharing:set': { ok: true, on: true, chosen: true } });
    render(<UsageSharingToggle ipc={ipc} />);
    const box = (await screen.findByRole('checkbox', { name: /Share anonymous usage statistics/ })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('usage-sharing:set', { on: true }));
    await waitFor(() => expect(box.checked).toBe(true));
  });

  it('usage statistics: no switch when the app did not say where it stands', async () => {
    const { ipc, invoke } = fakeIpc({ 'usage-sharing:get': { ok: false, code: 'no_access' } });
    render(<UsageSharingToggle ipc={ipc} />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('usage-sharing:get'));
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('a document that cannot be opened says so', async () => {
    const { ipc } = fakeIpc({ 'legal:open': { ok: false, code: 'missing' } });
    const { container } = render(<LegalLinks ipc={ipc} />);
    fireEvent.click(container.querySelector('[data-legal="terms"]')!);
    expect(await screen.findByText('The document could not be opened.')).toBeTruthy();
  });

  it('delete asks twice in the page: the button, then the typed word; only then main is asked', async () => {
    const { ipc, invoke } = fakeIpc({ 'data:erase-info': INFO, 'data:erase-all': { ok: true } });
    const { container } = render(<PrivacyDataGroup ipc={ipc} />);
    const start = await waitFor(() => {
      const b = container.querySelector('[data-erase-start]') as HTMLButtonElement;
      expect(b.disabled).toBe(false);
      return b;
    });
    fireEvent.click(start);
    expect(screen.getByText(/Jarvis Data/)).toBeTruthy();
    expect(screen.getByText(/Not deleted here/)).toBeTruthy();
    const confirm = container.querySelector('[data-erase-confirm]') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'delet' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'delete' } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('data:erase-all', { confirm: 'erase-all-my-data' }));
    expect(await screen.findByText(/restarts in a moment/)).toBeTruthy();
  });

  it('a refusal (locked, guest, cancelled in the last window) is shown and nothing more happens', async () => {
    for (const [code, text] of [['locked', /Unlock/], ['prove_first', /Only the owner/], ['canceled', /Nothing was deleted/]] as const) {
      const { ipc } = fakeIpc({ 'data:erase-info': INFO, 'data:erase-all': { ok: false, code } });
      const { container, unmount } = render(<PrivacyDataGroup ipc={ipc} />);
      await waitFor(() => expect((container.querySelector('[data-erase-start]') as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(container.querySelector('[data-erase-start]')!);
      fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });
      fireEvent.click(container.querySelector('[data-erase-confirm]')!);
      expect(await screen.findByText(text)).toBeTruthy();
      unmount();
    }
  });
});

describe('damaged memory notice (PS-03)', () => {
  it('says which backup was put back and where the damaged file is; OK hides it', async () => {
    window.localStorage.removeItem('nx.memRecoverySeen');
    const recovery = { at: 5, cause: 'corrupt', movedTo: 'C:\\m\\memory.db.damaged-1', restoredFrom: 'memory-20261210-100000.db', restoredAt: Date.UTC(2026, 11, 10, 10) };
    const { ipc } = fakeIpc({ 'memory:status': { ok: true, enabled: true, ready: true, recovery } });
    const { container } = render(<MemoryRecoveryBanner ipc={ipc} />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/backup from/);
    expect(alert.textContent).toContain('memory.db.damaged-1');
    fireEvent.click(screen.getByText('OK'));
    expect(container.querySelector('.nx-mem-recovered')).toBeNull();
    // Once per repair.
    const again = render(<MemoryRecoveryBanner ipc={ipc} />);
    await new Promise((r) => setTimeout(r, 10));
    expect(again.container.querySelector('.nx-mem-recovered')).toBeNull();
  });

  it('no usable backup: says memory started empty; no repair: nothing shown', async () => {
    window.localStorage.removeItem('nx.memRecoverySeen');
    const empty = fakeIpc({ 'memory:status': { ok: true, enabled: true, ready: true, recovery: { at: 9, cause: 'open_failed', movedTo: 'x', restoredFrom: null, restoredAt: null } } });
    render(<MemoryRecoveryBanner ipc={empty.ipc} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/started again, empty/);
    const fine = fakeIpc({ 'memory:status': { ok: true, enabled: true, ready: true } });
    const { container } = render(<MemoryRecoveryBanner ipc={fine.ipc} />);
    await waitFor(() => expect(fine.invoke).toHaveBeenCalled());
    expect(container.querySelector('.nx-mem-recovered')).toBeNull();
  });
});
