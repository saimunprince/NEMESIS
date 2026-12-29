import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IpcClient } from '../../services/ipc';
import { BlockedCommandsGroup, typedPhrases } from './BlockedCommandsGroup';

afterEach(cleanup);

function ipcWith(saved: string[]) {
  const invoke = vi.fn(async (channel: string) => (channel === 'user-blocked:get' ? { ok: true, phrases: [] } : { ok: true, phrases: saved }));
  return { ipc: { available: true, invoke, on: () => () => {} } as unknown as IpcClient, invoke };
}

describe('"Never run" list: a line main drops is not passed off as saved', () => {
  it('counts different phrases only', () => {
    expect(typedPhrases('shutdown\n\n  Shutdown \nformat   c:\n')).toBe(2);
    expect(typedPhrases('')).toBe(0);
  });

  it('says how many lines were left out and keeps the typed text', async () => {
    const long = `Remove-Item ${'x'.repeat(130)}`;
    const { ipc } = ipcWith(['shutdown']);
    render(<BlockedCommandsGroup ipc={ipc} />);
    const box = (await screen.findByLabelText('Never run')) as HTMLTextAreaElement;
    await userEvent.click(box);
    await userEvent.paste(`shutdown\n${long}`);
    await userEvent.click(screen.getByText('Save list'));
    expect((await screen.findByRole('alert')).textContent).toContain('Saved 1 phrases, but 1 lines were left out');
    expect(box.value).toContain(long);
  });

  it('a list saved whole still says Saved (Bangla and repeats included)', async () => {
    const { ipc } = ipcWith(['shutdown', 'ফরম্যাট করো']);
    render(<BlockedCommandsGroup ipc={ipc} />);
    const box = (await screen.findByLabelText('Never run')) as HTMLTextAreaElement;
    await userEvent.click(box);
    await userEvent.paste('shutdown\nSHUTDOWN\n\nফরম্যাট  করো');
    await userEvent.click(screen.getByText('Save list'));
    expect(await screen.findByText('Saved: 2 phrases. Used from the next conversation.')).toBeTruthy();
    expect(box.value).toBe('shutdown\nফরম্যাট করো');
  });
});
