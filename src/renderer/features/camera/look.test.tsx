import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { fakeCamera, noWait } from '../../test/cameraFakes';
import { CAMERA_KEYS, cameraPhoto, cameraUses, openCamera, resetCameraForTests } from '../../services/camera';
import { lookCamera, lookThroughCamera, lookView, resetLookForTests, SHOWN_MS } from '../../services/cameraLook';
import { lookAtCamera } from '../../services/tools/camera';
import { splitAttachments, withAttachments, withCameraAsk } from '../../services/attachments';
import type { ToolContext } from '../../services/tools/types';
import { CameraLookPreview } from './CameraLookPreview';
import { CameraAskButton } from './CameraAskButton';
import { Composer } from '../chat/Composer';
import { initialChatState } from '../../state/chatMachine';
import { saveLane } from '../../services/lane';
import { PrivacyStrip } from '../command/PrivacyStrip';

/** facelock:status answers, in order (the last one repeats). */
function lockIpc(...locked: boolean[]) {
  let at = 0;
  const invoke = vi.fn(async (channel: string) => {
    if (channel !== 'facelock:status') throw new Error(`unexpected ${channel}`);
    const now = locked[Math.min(at, locked.length - 1)];
    at += 1;
    return { supported: true, enabled: true, locked: now };
  });
  return { invoke, ipc: { invoke } as never };
}

const ctx = (ipc: unknown): ToolContext => ({ ipc: ipc as never, fetchImpl: (() => Promise.reject(new Error('no'))) as never, now: () => 0 });

/** cameraPhoto with no real waiting (the warm-up is 900 ms). */
const quickPhoto: typeof cameraPhoto = (options) => cameraPhoto({ ...options, wait: noWait });

let cam: ReturnType<typeof fakeCamera> | null = null;

beforeEach(() => {
  resetLookForTests();
  resetCameraForTests();
  localStorage.clear();
});

afterEach(() => {
  cam?.restore();
  cam = null;
  vi.useRealTimers();
});

describe('one photo through the webcam', () => {
  it('takes one photo, holds the camera flag only meanwhile, and releases the camera before it is sent', async () => {
    cam = fakeCamera();
    const { ipc } = lockIpc(false);
    const flags: string[][] = [];
    const result = await lookThroughCamera(ipc, (options) =>
      quickPhoto({
        ...options,
        onStream: (stream) => {
          flags.push([...cameraUses()]);
          options.onStream?.(stream);
        },
      }),
    );
    expect(result).toMatchObject({ ok: true, data: 'RkFLRQ==', mimeType: 'image/jpeg' });
    expect(flags[0]).toEqual(['look']); // the flag was up while the camera was on
    expect(cameraUses()).toEqual([]); // and down again
    expect(cam.stopped).toEqual(['video']);
    expect(cam.getUserMedia).toHaveBeenCalledTimes(1);
    expect(lookView()).toMatchObject({ phase: 'taken' });
  });

  it('is refused while Jarvis is locked: the camera never turns on', async () => {
    cam = fakeCamera();
    const { ipc } = lockIpc(true);
    expect(await lookThroughCamera(ipc, quickPhoto)).toEqual({ ok: false, error: 'locked' });
    expect(cam.getUserMedia).not.toHaveBeenCalled();
    expect(lookView()).toEqual({ phase: 'failed', reason: 'locked' });
  });

  it('a lock that comes while the photo is taken keeps the photo from going anywhere', async () => {
    cam = fakeCamera();
    const { ipc } = lockIpc(false, true);
    expect(await lookThroughCamera(ipc, quickPhoto)).toEqual({ ok: false, error: 'locked' });
    expect(cam.stopped).toEqual(['video']);
  });

  it('an unreadable lock answer counts as locked', async () => {
    cam = fakeCamera();
    const invoke = vi.fn(async () => ({ ok: false, code: 'NO_HANDLER' }));
    expect(await lookThroughCamera({ invoke } as never, quickPhoto)).toEqual({ ok: false, error: 'locked' });
    expect(cam.getUserMedia).not.toHaveBeenCalled();
  });

  it('two asks at once share one photo', async () => {
    cam = fakeCamera();
    const { ipc } = lockIpc(false);
    const [a, b] = await Promise.all([lookThroughCamera(ipc, quickPhoto), lookThroughCamera(ipc, quickPhoto)]);
    expect(a).toEqual(b);
    expect(cam.getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('uses the Awareness camera, else the Face Lock camera unless it is infrared', () => {
    expect(lookCamera()).toBeNull();
    localStorage.setItem(CAMERA_KEYS.faceLock, JSON.stringify({ id: 'ir', label: 'Windows Hello IR Camera' }));
    expect(lookCamera()).toBeNull();
    localStorage.setItem(CAMERA_KEYS.faceLock, JSON.stringify({ id: 'f', label: 'USB Camera' }));
    expect(lookCamera()).toEqual({ id: 'f', label: 'USB Camera' });
    localStorage.setItem(CAMERA_KEYS.awareness, JSON.stringify({ id: 'a', label: 'HD Webcam' }));
    expect(lookCamera()).toEqual({ id: 'a', label: 'HD Webcam' });
  });
});

describe('look_at_camera (the brain\'s tool)', () => {
  it('gives the brain the photo and says it is not saved', async () => {
    cam = fakeCamera();
    const { ipc } = lockIpc(false);
    // The real cameraPhoto waits 900 ms for the exposure: run the tool on fake timers.
    vi.useFakeTimers();
    const pending = lookAtCamera.run({}, ctx(ipc));
    await vi.runAllTimersAsync();
    const out = await pending;
    expect(out).toMatchObject({ ok: true, image: { data: 'RkFLRQ==', mimeType: 'image/jpeg' }, summary: 'Looked through the camera' });
    expect(out.text).toContain('not saved');
  });

  it('says plainly why no photo came', async () => {
    cam = fakeCamera({ fail: 'NotAllowedError' });
    const { ipc } = lockIpc(false);
    vi.useFakeTimers();
    const pending = lookAtCamera.run({}, ctx(ipc));
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ ok: false, text: expect.stringContaining('permission was refused') });
    expect(cameraUses()).toEqual([]);
  });

  it('takes no arguments and tells the brain to use it only when asked', () => {
    expect(lookAtCamera.parameters).toEqual({ type: 'object', properties: {} });
    expect(lookAtCamera.description).toMatch(/only when they ask/);
  });
});

describe('the preview and the camera button', () => {
  it('shows nothing while idle, the photo with "not saved" after, then hides by itself', async () => {
    vi.useFakeTimers();
    render(<CameraLookPreview />);
    expect(screen.queryByRole('status')).toBeNull();
    cam = fakeCamera();
    const { ipc } = lockIpc(false);
    await act(async () => {
      await lookThroughCamera(ipc, quickPhoto);
    });
    expect(screen.getByRole('status').textContent).toMatch(/Photo taken\. Camera off\..*Not saved\./);
    act(() => {
      vi.advanceTimersByTime(SHOWN_MS + 10);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows why no photo was taken, and Hide closes it', async () => {
    render(<CameraLookPreview />);
    const { ipc } = lockIpc(true);
    await act(async () => {
      await lookThroughCamera(ipc, quickPhoto);
    });
    expect(screen.getByRole('status').textContent).toContain('Jarvis is locked.');
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('the camera button asks for one photo; the chat shows only the user\'s words', () => {
    const onAsk = vi.fn();
    render(<CameraAskButton onAsk={onAsk} />);
    fireEvent.click(screen.getByRole('button', { name: /through the camera/ }));
    expect(onAsk).toHaveBeenCalledTimes(1);
    const sent = withCameraAsk(withAttachments('what is this?', [{ name: 'a.png', path: 'C:\\x\\a.png' }]));
    expect(sent).toContain('Call look_at_camera once now');
    expect(splitAttachments(sent)).toEqual({ text: 'what is this?', names: ['a.png'] });
    expect(splitAttachments(withCameraAsk('hello'))).toEqual({ text: 'hello', names: [] });
  });

  it('by the chat box: sends the typed words (or a default question) with the ask, and is not offered to the classic desk', () => {
    const onSend = vi.fn();
    const view = render(<Composer state={initialChatState} onSend={onSend} onStop={() => {}} />);
    const button = screen.getByRole('button', { name: /through the camera/ });
    fireEvent.click(button);
    expect(splitAttachments(onSend.mock.calls[0][0])).toEqual({ text: 'What am I showing you?', names: [] });
    expect(onSend.mock.calls[0][0]).toContain('look_at_camera');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'read this label' } });
    fireEvent.click(button);
    expect(splitAttachments(onSend.mock.calls[1][0]).text).toBe('read this label');
    view.unmount();
    saveLane('classic');
    render(<Composer state={initialChatState} onSend={onSend} onStop={() => {}} />);
    expect(screen.queryByRole('button', { name: /through the camera/ })).toBeNull();
    saveLane('new');
  });

  it('the privacy strip says "Camera: one photo" while the photo is taken, and carries the preview', async () => {
    cam = fakeCamera();
    const { ipc } = lockIpc(false);
    render(<PrivacyStrip sub={{ mic: 'off', vision: false } as never} place={null} onMute={() => {}} />);
    const seen: (string | null)[] = [];
    await act(async () => {
      await lookThroughCamera(ipc, (options) =>
        quickPhoto({
          ...options,
          onStream: (stream) => {
            options.onStream?.(stream);
            if (stream) seen.push(lookView().phase, cameraUses().join());
          },
        }),
      );
    });
    expect(seen).toEqual(['live', 'look']);
    expect(screen.queryByText('Camera: one photo')).toBeNull(); // the camera is off again
    expect(document.body.querySelector('.nx-look')?.getAttribute('data-phase')).toBe('taken');
  });

  it('the flag reads "Camera: one photo" while the camera is held for it', async () => {
    cam = fakeCamera();
    render(<PrivacyStrip sub={{ mic: 'off', vision: false } as never} place={null} onMute={() => {}} />);
    const open = await act(async () => openCamera('look', true));
    await screen.findByText('Camera: one photo');
    act(() => open.release());
    expect(screen.queryByText('Camera: one photo')).toBeNull();
  });
});
