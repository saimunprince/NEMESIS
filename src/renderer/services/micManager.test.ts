import { afterEach, describe, expect, it, vi } from 'vitest';

const opening = vi.hoisted(() => ({ resolve: null as ((stream: MediaStream) => void) | null }));
vi.mock('./audioDevices', async (original) => ({
  ...(await original<typeof import('./audioDevices')>()),
  openMic: vi.fn(() => new Promise<MediaStream>((resolve) => (opening.resolve = resolve))),
}));

import { MicManager } from './micManager';

function stream() {
  const track = { kind: 'audio', enabled: false, stop: vi.fn() };
  return { track, stream: { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream };
}

describe('microphone manager', () => {
  afterEach(() => {
    opening.resolve = null;
  });

  it('a microphone let go while it was opening is stopped and never put on the call', async () => {
    const mic = new MicManager();
    mic.onTrack = vi.fn();
    const pending = mic.acquire();
    await vi.waitFor(() => expect(opening.resolve).not.toBeNull());
    mic.release();
    const opened = stream();
    opening.resolve!(opened.stream);
    await pending;
    expect(opened.track.stop).toHaveBeenCalled();
    expect(opened.track.enabled).toBe(false);
    expect(mic.onTrack).not.toHaveBeenCalled();
    expect(mic.isMicEnabled).toBe(false);
  });

  it('otherwise the opened microphone goes on the call', async () => {
    const mic = new MicManager();
    mic.onTrack = vi.fn();
    const pending = mic.acquire();
    await vi.waitFor(() => expect(opening.resolve).not.toBeNull());
    const opened = stream();
    opening.resolve!(opened.stream);
    await pending;
    expect(opened.track.stop).not.toHaveBeenCalled();
    expect(mic.onTrack).toHaveBeenCalledWith(opened.track);
    expect(mic.isMicEnabled).toBe(true);
    mic.release();
  });
});
