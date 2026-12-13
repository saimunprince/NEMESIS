/** Linux: the PC's sound comes from a named input when the display capture gives none. */
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_SOURCE_LABEL, openMeetingCapture, type CaptureMedia } from './meetingCapture';

function fake({ devices, displayFails = true }: { devices?: Array<Partial<MediaDeviceInfo>>; displayFails?: boolean }) {
  const track = () => ({ stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), onended: null });
  const stream = () => ({ getTracks: () => [track()], getAudioTracks: () => [track()], getVideoTracks: () => [] });
  class Ctx {
    destination = {};
    audioWorklet = { addModule: () => Promise.reject(new Error('no worklet in tests')) };
    createGain() { return { gain: { value: 1 }, connect: () => {} }; }
    createMediaStreamSource() { return { connect: () => {} }; }
    createScriptProcessor() { return { onaudioprocess: null, connect: () => {} }; }
    close() { return Promise.resolve(); }
  }
  const media: CaptureMedia = {
    getUserMedia: vi.fn(async () => stream() as never),
    getDisplayMedia: vi.fn(async () => { if (displayFails) throw new Error('refused'); return stream() as never; }),
    AudioContext: Ctx as never,
    ...(devices ? { enumerateDevices: vi.fn(async () => devices as MediaDeviceInfo[]) } : {}),
  };
  return media;
}

describe('meeting capture on Linux', () => {
  it('opens the named system source, with the microphone filters off', async () => {
    const media = fake({ devices: [{ kind: 'audioinput', label: 'Built-in mic', deviceId: 'a' }, { kind: 'audioinput', label: SYSTEM_SOURCE_LABEL, deviceId: 'sys' }] });
    const capture = await openMeetingCapture({ onPiece: () => {}, media });
    expect(capture.system).toBe(true);
    const second = (media.getUserMedia as ReturnType<typeof vi.fn>).mock.calls[1][0];
    expect(second.audio).toMatchObject({ deviceId: { exact: 'sys' }, echoCancellation: false, noiseSuppression: false });
    capture.stop();
  });

  it('is microphone only when the source never appears', async () => {
    const media = fake({ devices: [{ kind: 'audioinput', label: 'Built-in mic', deviceId: 'a' }] });
    const capture = await openMeetingCapture({ onPiece: () => {}, media });
    expect(capture.system).toBe(false);
    expect(media.getUserMedia).toHaveBeenCalledTimes(1);
    capture.stop();
  }, 10000);

  it('does not look for it where the list is not offered (Windows, macOS)', async () => {
    const media = fake({});
    const capture = await openMeetingCapture({ onPiece: () => {}, media });
    expect(capture.system).toBe(false);
    capture.stop();
  });
});
