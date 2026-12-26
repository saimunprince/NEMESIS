import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SafeModeBanner } from './SafeModeBanner';
import type { IpcClient } from '../../services/ipc';

function fakeIpc(on: boolean) {
  const invoke = vi.fn(async (ch: string) => (ch === 'safe-mode:status' ? { ok: true, on, crashes: 3 } : { ok: true }));
  return { ipc: { invoke } as unknown as IpcClient, invoke };
}

describe('safe mode notice', () => {
  it('stays hidden when the app is not in safe mode', async () => {
    const { ipc, invoke } = fakeIpc(false);
    const { container } = render(<SafeModeBanner ipc={ipc} onOpenStatus={() => {}} />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('safe-mode:status'));
    expect(container.querySelector('.nx-safe-mode')).toBeNull();
  });

  it('says why and offers the self-check and a normal start', async () => {
    const { ipc, invoke } = fakeIpc(true);
    const open = vi.fn();
    render(<SafeModeBanner ipc={ipc} onOpenStatus={open} />);
    expect((await screen.findByRole('alert')).textContent).toContain('stopped 3 times');
    fireEvent.click(screen.getByText('Run self-check'));
    expect(open).toHaveBeenCalled();
    fireEvent.click(screen.getByText('Start normally'));
    expect(invoke).toHaveBeenCalledWith('safe-mode:leave');
  });

  it('a refused normal start frees the button again', async () => {
    const invoke = vi.fn(async (ch: string) => (ch === 'safe-mode:status' ? { ok: true, on: true, crashes: 3 } : { ok: false, code: 'ipc_failed' }));
    render(<SafeModeBanner ipc={{ invoke } as unknown as IpcClient} onOpenStatus={() => {}} />);
    const button = await screen.findByText('Start normally');
    fireEvent.click(button);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('safe-mode:leave'));
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  });
});
