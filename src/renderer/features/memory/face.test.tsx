import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setFaceMeshLoader } from '../../services/face/mesh';
import { MemoryFace, WhoIsThis, readWho, whoText } from './MemoryFace';

// Made-up numbers and a made-up data URL: no real face or photo is used anywhere here.
const PRINT = Array.from({ length: 128 }, (_, i) => Math.sin(i + 1));
const SHOT = 'data:image/jpeg;base64,RkFLRQ==';
const SELF = { id: 'self', name: 'Rafi', relation: 'self', templates: 1, photo: true, createdAt: Date.UTC(2026, 10, 23), updatedAt: 0 };
const meshOn = () => setFaceMeshLoader(async () => ({ detect: () => [], close() {} }));

afterEach(() => setFaceMeshLoader(null));

describe('your face in Memory > Photos', () => {
  it('shows what is known, renames through the service, and forgets only after a confirmation', async () => {
    const user = userEvent.setup();
    let self: typeof SELF | null = SELF;
    const ipc = fakeBridge({
      'visual-memory:face-status': () => ({ ok: true, self }),
      'visual-memory:face-photo': { ok: true, dataUrl: SHOT },
      'visual-memory:face-rename': (args: unknown) => {
        self = { ...SELF, name: (args as { name: string }).name };
        return { ok: true };
      },
      'visual-memory:face-forget': () => {
        self = null;
        return { ok: true };
      },
    });
    render(<MemoryFace ipc={createIpcClient(ipc.bridge)} />);
    await screen.findByText('Jarvis knows your face as Rafi');
    await screen.findByAltText('The photo your face was learned from');

    const box = screen.getByLabelText('Your name for Jarvis');
    await user.clear(box);
    await user.type(box, 'Rafiq');
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    await screen.findByText('Jarvis knows your face as Rafiq');
    expect(ipc.invoke).toHaveBeenCalledWith('visual-memory:face-rename', { name: 'Rafiq' });

    await user.click(screen.getByRole('button', { name: 'Forget my face' }));
    // One click is only a question: nothing has been deleted yet.
    expect(ipc.invoke).not.toHaveBeenCalledWith('visual-memory:face-forget');
    expect(screen.getByText(/Delete the face numbers and the face photo from this PC\?/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Forget my face' }));
    await screen.findByText(/Forgotten\./);
    expect(ipc.invoke.mock.calls.filter((c) => c[0] === 'visual-memory:face-forget')).toHaveLength(1);
    await screen.findByText(/Jarvis does not know your face/);
  });

  it('without a face reader: says so, and offers no camera button', async () => {
    const ipc = fakeBridge({ 'visual-memory:face-status': { ok: true, self: null } });
    render(<MemoryFace ipc={createIpcClient(ipc.bridge)} />);
    await screen.findByText(/needs the face reader, which is not available right now/);
    expect(screen.queryByRole('button', { name: 'Remember my face' })).toBeNull();
  });

  it('signed out or no service: the card is not drawn', async () => {
    const ipc = fakeBridge({ 'visual-memory:face-status': { ok: false, reason: 'signed_out', self: null } });
    const { container } = render(<MemoryFace ipc={createIpcClient(ipc.bridge)} />);
    await waitFor(() => expect(ipc.invoke).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('remember my face: consent first, then one photo to review, and only "Use this photo" sends anything', async () => {
    meshOn();
    const user = userEvent.setup();
    const takePhoto = vi.fn(async () => ({ ok: true as const, dataUrl: SHOT, label: 'Test Cam' }));
    const readFaces = vi.fn(async () => [{ embedding: PRINT, clear: true }]);
    const onAlbumChanged = vi.fn();
    let self: typeof SELF | null = null;
    const ipc = fakeBridge({
      'visual-memory:face-status': () => ({ ok: true, self }),
      'visual-memory:face-enroll': () => {
        self = SELF;
        return { ok: true, album: true };
      },
    });
    render(<MemoryFace ipc={createIpcClient(ipc.bridge)} takePhoto={takePhoto as never} readFaces={readFaces} onAlbumChanged={onAlbumChanged} />);
    await user.click(await screen.findByRole('button', { name: 'Remember my face' }));
    expect(screen.getByText(/saved as plain files \(not encrypted\) in the Jarvis Faces folder on this PC/)).toBeTruthy();
    expect(screen.getByText(/also added to your picture memories/)).toBeTruthy();
    expect(takePhoto).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText('Your name for Jarvis'), 'Rafi');
    await user.click(screen.getByRole('button', { name: 'Turn on the camera and take a photo' }));
    expect(takePhoto).toHaveBeenCalledWith(expect.objectContaining({ why: 'face-memory' }));
    await screen.findByAltText('The photo just taken');
    expect(readFaces).not.toHaveBeenCalled();
    expect(ipc.invoke).not.toHaveBeenCalledWith('visual-memory:face-enroll', expect.anything());

    await user.click(screen.getByRole('button', { name: 'Use this photo' }));
    await screen.findByText(/Jarvis knows your face, and the photo is in your picture memories/);
    expect(ipc.invoke).toHaveBeenCalledWith('visual-memory:face-enroll', { templates: [PRINT], name: 'Rafi', photo: SHOT });
    expect(onAlbumChanged).toHaveBeenCalled();
  });

  it('a photo with two faces, or none, is not kept', async () => {
    meshOn();
    const user = userEvent.setup();
    const faces = [[{ embedding: PRINT, clear: true }, { embedding: PRINT, clear: true }], []];
    const readFaces = vi.fn(async () => faces.shift() ?? []);
    const ipc = fakeBridge({ 'visual-memory:face-status': { ok: true, self: null } });
    render(<MemoryFace ipc={createIpcClient(ipc.bridge)} takePhoto={(async () => ({ ok: true, dataUrl: SHOT, label: '' })) as never} readFaces={readFaces} />);
    await user.click(await screen.findByRole('button', { name: 'Remember my face' }));
    await user.click(screen.getByRole('button', { name: 'Turn on the camera and take a photo' }));
    await user.click(await screen.findByRole('button', { name: 'Use this photo' }));
    await screen.findByText(/more than one face/);
    await user.click(screen.getByRole('button', { name: 'Use this photo' }));
    await screen.findByText(/No face was found in that photo/);
    expect(ipc.invoke).not.toHaveBeenCalledWith('visual-memory:face-enroll', expect.anything());
  });

  it('a camera that cannot be used is explained', async () => {
    meshOn();
    const user = userEvent.setup();
    const ipc = fakeBridge({ 'visual-memory:face-status': { ok: true, self: null } });
    render(<MemoryFace ipc={createIpcClient(ipc.bridge)} takePhoto={(async () => ({ ok: false, error: 'busy', label: '' })) as never} />);
    await user.click(await screen.findByRole('button', { name: 'Remember my face' }));
    await user.click(screen.getByRole('button', { name: 'Turn on the camera and take a photo' }));
    await screen.findByText(/in use by another app/);
  });
});

describe('who is in this picture', () => {
  it('reads the service answer into plain words', () => {
    expect(readWho({ ok: false })).toBeNull();
    expect(whoText(readWho({ ok: true, enrolled: false, known: [], unknown: 0, unclear: 0, faces: 0 })!)).toBe('Jarvis does not know any face yet.');
    expect(whoText(readWho({ ok: true, enrolled: true, known: [], unknown: 0, unclear: 0, faces: 0 })!)).toBe('No face was found in this picture.');
    expect(whoText(readWho({ ok: true, enrolled: true, known: [{ name: 'Rafi', relation: 'self' }], unknown: 2, unclear: 1, faces: 4 })!)).toBe('Rafi is in this picture. 2 people Jarvis does not know. One face is too unclear to tell.');
  });

  it('is not offered without a face reader', () => {
    const { container } = render(<WhoIsThis ipc={createIpcClient(fakeBridge({}).bridge)} dataUrl={SHOT} />);
    expect(container.textContent).toBe('');
  });

  it('sends the face prints of the open picture and shows who is known', async () => {
    meshOn();
    const user = userEvent.setup();
    const ipc = fakeBridge({ 'visual-memory:face-identify': { ok: true, enrolled: true, known: [{ id: 'self', name: '', relation: 'self', score: 0.7 }], unknown: 1, unclear: 0, faces: 2 } });
    render(<WhoIsThis ipc={createIpcClient(ipc.bridge)} dataUrl={SHOT} readFaces={async () => [{ embedding: PRINT, clear: true }, { embedding: PRINT, clear: true }]} />);
    await user.click(screen.getByRole('button', { name: 'Who is in this picture?' }));
    await screen.findByText('You are in this picture. One person Jarvis does not know.');
    expect(ipc.invoke).toHaveBeenCalledWith('visual-memory:face-identify', { frames: [[{ embedding: PRINT, clear: true }, { embedding: PRINT, clear: true }]] });
  });
});
