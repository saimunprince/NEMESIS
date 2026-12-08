import { vi } from 'vitest';

/**
 * A stand-in webcam for tests: `navigator.mediaDevices` with a list of cameras and a stream whose
 * tracks record that they were stopped, plus a canvas that "draws" a grey (or black) frame.
 * No real camera is touched and no real picture exists anywhere in these tests.
 */
export function fakeCamera(options: { devices?: { deviceId: string; label: string }[]; fail?: string; black?: boolean } = {}) {
  const stopped: string[] = [];
  const opened: MediaStreamConstraints[] = [];
  const devices = options.devices ?? [{ deviceId: 'cam-1', label: 'HD Webcam (04f2:b6d9)' }];
  const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
    opened.push(constraints);
    if (options.fail) throw Object.assign(new Error(options.fail), { name: options.fail });
    const track = { kind: 'video', label: devices[0]?.label ?? '', stop: () => stopped.push('video'), getSettings: () => ({ width: 640, height: 480 }) };
    return { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  });
  const media = {
    getUserMedia,
    enumerateDevices: vi.fn(async () => devices.map((d) => ({ ...d, kind: 'videoinput' }))),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: media });

  // One frame through ImageCapture; the canvas reports a flat grey (or black) picture.
  (window as unknown as { ImageCapture: unknown }).ImageCapture = class {
    grabFrame = async () => ({ width: 640, height: 480, close() {} });
  };
  const level = options.black ? 0 : 128;
  const ctx = {
    drawImage: vi.fn(),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(level) }),
  };
  const proto = window.HTMLCanvasElement.prototype;
  const before = { getContext: proto.getContext, toDataURL: proto.toDataURL };
  proto.getContext = (() => ctx) as never;
  proto.toDataURL = () => 'data:image/jpeg;base64,RkFLRQ==';

  const restore = () => {
    proto.getContext = before.getContext;
    proto.toDataURL = before.toDataURL;
    delete (window as unknown as { ImageCapture?: unknown }).ImageCapture;
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
  };
  return { getUserMedia, media, stopped, opened, restore };
}

export const noWait = async () => {};
