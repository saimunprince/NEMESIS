import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { UploadConsent } from './UploadConsent';
import type { IpcClient } from '../../services/ipc';

afterEach(cleanup);

function ipcWith(ask: unknown, answer: unknown = { ok: true, answer: 'yes', sent: { notes: 2 } }) {
  const invoke = vi.fn(async (ch: string) => (ch === 'cloud-account:upload-ask' ? ask : answer));
  return { ipc: { invoke } as unknown as IpcClient, invoke };
}

describe('copy local notes to the account: asked once, nothing sent without Yes', () => {
  it('nothing to ask: shows nothing', async () => {
    const { ipc, invoke } = ipcWith({ ok: true, ask: false });
    const { container } = render(<UploadConsent ipc={ipc} />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('cloud-account:upload-ask'));
    expect(container.textContent).toBe('');
  });

  it('asks with the counts and the assistant name; Copy sends yes', async () => {
    const { ipc, invoke } = ipcWith({ ok: true, ask: true, id: 'upload-1', notes: 2, tasks: 3 });
    render(<UploadConsent ipc={ipc} />);
    expect(await screen.findByText('Copy your notes and to-dos to your account?')).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain('2 notes and 3 to-dos');
    expect(screen.getByRole('dialog').textContent).toContain('Jarvis');
    fireEvent.click(screen.getByText('Copy to my account'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('cloud-account:upload-answer', { id: 'upload-1', yes: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Keep on this PC sends no', async () => {
    const { ipc, invoke } = ipcWith({ ok: true, ask: true, id: 'upload-2', notes: 1, tasks: 0 }, { ok: true, answer: 'no' });
    render(<UploadConsent ipc={ipc} />);
    fireEvent.click(await screen.findByText('Keep on this PC only'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('cloud-account:upload-answer', { id: 'upload-2', yes: false }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('closing it is no answer: nothing is sent', async () => {
    const { ipc, invoke } = ipcWith({ ok: true, ask: true, id: 'upload-3', notes: 1, tasks: 1 });
    render(<UploadConsent ipc={ipc} />);
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByLabelText('Close'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('cloud-account:upload-answer', expect.anything());
  });

  it('a Yes main refuses (no real click) stays open and says why', async () => {
    const { ipc } = ipcWith({ ok: true, ask: true, id: 'upload-4', notes: 1, tasks: 1 }, { ok: false, code: 'no_gesture' });
    render(<UploadConsent ipc={ipc} />);
    fireEvent.click(await screen.findByText('Copy to my account'));
    expect(await screen.findByText('Click the button to answer.')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('a Yes whose copy failed (offline) says so instead of closing as if it worked', async () => {
    const { ipc } = ipcWith({ ok: true, ask: true, id: 'upload-5', notes: 1, tasks: 1 }, { ok: false, code: 'upload_failed', answer: 'yes' });
    render(<UploadConsent ipc={ipc} />);
    fireEvent.click(await screen.findByText('Copy to my account'));
    expect((await screen.findByRole('alert')).textContent).toContain('could not be made just now');
    expect(screen.getByRole('dialog')).toBeTruthy();
    // The answer is already saved: the two answer buttons are gone, only Close is left.
    expect(screen.queryByText('Copy to my account')).toBeNull();
    fireEvent.click(screen.getByText('Close'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
