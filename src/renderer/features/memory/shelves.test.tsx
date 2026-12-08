import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { fileSize, MemoryFiles } from './MemoryFiles';
import { MemoryPhotos } from './MemoryPhotos';

describe('memory files', () => {
  const notes = [{ path: 'memories/work.md', name: 'work', description: 'What they do', type: 'user', updatedAt: 1, size: 2048 }];

  it('lists the files, opens one, saves a change and deletes after asking', async () => {
    const user = userEvent.setup();
    const { bridge, invoke } = fakeBridge({
      'file-memory:list': { ok: true, dir: 'D:/m', notes },
      'file-memory:read': { ok: true, text: 'Builds apps.' },
      'file-memory:save': { ok: true },
      'file-memory:delete': { ok: true },
    });
    render(<MemoryFiles ipc={createIpcClient(bridge)} />);
    await user.click(await screen.findByRole('button', { name: /work/ }));
    const box = (await screen.findByLabelText('File text')) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe('Builds apps.'));
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(box, ' In Dhaka.');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('file-memory:save', { path: 'memories/work.md', text: 'Builds apps. In Dhaka.' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(invoke.mock.calls.some(([c]) => c === 'file-memory:delete')).toBe(false);
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('file-memory:delete', { path: 'memories/work.md' }));
  });

  it('says so when file memory is off, and shows the store\'s own reason when a read fails', async () => {
    const off = fakeBridge({ 'file-memory:list': { ok: false, reason: 'disabled', notes: [] } });
    const first = render(<MemoryFiles ipc={createIpcClient(off.bridge)} />);
    expect(await screen.findByText('File memory is switched off.')).toBeTruthy();
    first.unmount();
    const user = userEvent.setup();
    const bad = fakeBridge({ 'file-memory:list': { ok: true, dir: 'D:/m', notes }, 'file-memory:read': { ok: false, text: 'memories/work.md was not found.' } });
    render(<MemoryFiles ipc={createIpcClient(bad.bridge)} />);
    await user.click(await screen.findByRole('button', { name: /work/ }));
    expect((await screen.findByRole('alert')).textContent).toBe('memories/work.md was not found.');
    expect(fileSize(512)).toBe('512 B');
    expect(fileSize(2048)).toBe('2.0 KB');
  });
});

describe('picture memories', () => {
  const photos = [{ path: 'memories/Photos/2026-12-01-eid.md', rel: 'Photos/2026-12-01-eid.md', image: 'Photos/2026-12-01-eid.jpg', title: 'Eid at home', updatedAt: 1, createdAt: Date.UTC(2026, 11, 1), missing: false }];

  it('shows the album, opens a picture with its story, and forgets it after asking', async () => {
    const user = userEvent.setup();
    const { bridge, invoke } = fakeBridge({
      'visual-memory:photos': { ok: true, photos },
      'visual-memory:thumb': { ok: true, dataUrl: 'data:image/jpeg;base64,AAAA' },
      'visual-memory:open': { ok: true, path: 'x', title: 'Eid at home', description: 'Family', body: 'Everyone came.', dataUrl: 'data:image/jpeg;base64,BBBB', missing: false },
      'visual-memory:forget': { ok: true },
    });
    render(<MemoryPhotos ipc={createIpcClient(bridge)} />);
    await user.click(await screen.findByRole('button', { name: /Eid at home/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('visual-memory:thumb', { path: 'Photos/2026-12-01-eid.md', side: 360 }));
    expect(await screen.findByText('Everyone came.')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Eid at home' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Forget this picture' }));
    expect(invoke.mock.calls.some(([c]) => c === 'visual-memory:forget')).toBe(false);
    await user.click(await screen.findByRole('button', { name: 'Forget this picture' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('visual-memory:forget', { path: 'Photos/2026-12-01-eid.md' }));
  });

  it('keeps a chosen picture with its title, and refuses to save with none chosen', async () => {
    const user = userEvent.setup();
    const { bridge, invoke } = fakeBridge({ 'visual-memory:photos': { ok: true, photos: [] }, 'visual-memory:save': { ok: true } });
    render(<MemoryPhotos ipc={createIpcClient(bridge)} />);
    await screen.findByText(/No pictures yet/);
    await user.click(screen.getByRole('button', { name: 'Remember it' }));
    expect(await screen.findByText('Choose a picture first.')).toBeTruthy();
    const file = new File([new Uint8Array([1, 2, 3])], 'eid.png', { type: 'image/png' });
    await user.upload(screen.getByLabelText('Choose a picture (JPG or PNG)'), file);
    await user.type(screen.getByLabelText('Title'), 'Eid');
    await user.click(screen.getByRole('button', { name: 'Remember it' }));
    await waitFor(() => expect(invoke.mock.calls.some(([c]) => c === 'visual-memory:save')).toBe(true));
    const sent = invoke.mock.calls.find(([c]) => c === 'visual-memory:save')![1] as { image: { data: string }; title: string };
    expect(sent.title).toBe('Eid');
    expect(sent.image.data.startsWith('data:image/png;base64,')).toBe(true);
    expect(await screen.findByText(/Kept\./)).toBeTruthy();
  });
});
