import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryFiles } from './MemoryFiles';
import type { IpcClient } from '../../services/ipc';

const note = { path: 'a.md', name: 'a', description: '', type: 'user', size: 10 };

function ipcWith(answers: Record<string, unknown>) {
  const invoke = vi.fn(async (ch: string) => answers[ch] ?? { ok: true });
  return { ipc: { invoke } as unknown as IpcClient, invoke };
}

describe('memory files', () => {
  it('a failed list is an error with a retry, not "not available"', async () => {
    const { ipc } = ipcWith({ 'file-memory:list': { ok: false, reason: 'error', text: 'boom' } });
    render(<MemoryFiles ipc={ipc} />);
    expect(await screen.findByText('The memory files could not be listed.')).toBeTruthy();
  });

  it('switched off still says so', async () => {
    const { ipc } = ipcWith({ 'file-memory:list': { ok: false, enabled: false, reason: 'disabled' } });
    render(<MemoryFiles ipc={ipc} />);
    expect(await screen.findByText('File memory is switched off.')).toBeTruthy();
  });

  it('a text too long to save says so', async () => {
    const { ipc } = ipcWith({
      'file-memory:list': { ok: true, notes: [note] },
      'file-memory:read': { ok: true, text: 'hello' },
      'file-memory:save': { ok: false, reason: 'too_long' },
    });
    render(<MemoryFiles ipc={ipc} />);
    fireEvent.click(await screen.findByText('a'));
    const box = (await screen.findByLabelText('File text')) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe('hello'));
    expect(box.maxLength).toBe(65536);
    fireEvent.change(box, { target: { value: 'hello there' } });
    fireEvent.click(screen.getByText('Save'));
    expect(await screen.findByText(/too long/i)).toBeTruthy();
  });
});
