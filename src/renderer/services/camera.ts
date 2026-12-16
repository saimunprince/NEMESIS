import { useSyncExternalStore } from 'react';

/**
 * The webcam, for everything in this interface that uses it (Awareness looks, the camera test,
 * Face Lock, "remember my face", one photo the user asked the assistant to look at, and People:
 * a person's face scan and "who is here").
 *
 * One rule: every stream is opened through `openCamera`, which records who holds the camera until
 * the stream is released. The privacy strip reads that record (`useCameraUses`), so the camera can
 * never be on without the flag being on.
 *
 * Nothing here sends a picture anywhere. Callers decide what happens to a frame.
 */

export type CameraUse = 'awareness' | 'test' | 'facelock' | 'face-memory' | 'look' | 'identity';
export type CameraKind = 'real' | 'virtual' | 'infrared';

export interface CameraDevice {
  id: string;
  label: string;
  kind: CameraKind;
}

/** Why a camera could not be used. */
export type CameraError = 'denied' | 'missing' | 'busy' | 'virtual' | 'black' | 'no_frame' | 'failed';

// The same lists the classic interface uses to tell a phone/virtual camera and an infrared one from a webcam.
const VIRTUAL = /iriun|droidcam|epoccam|ivcam|\bcamo\b|\bobs\b|virtual|snap camera|manycam|xsplit|nvidia broadcast|\bndi\b|splitcam|altercam|e2esoft|vcam|mmhmm|streamlabs|logi capture|chromacam|youcam|webcamoid|animaze|vtube|avatarify|camtwist|screen[- ]?capture/i;
const INFRARED = /\bir\b|infra-?red|windows hello|\bdepth\b/i;

export function cameraKind(label: string): CameraKind {
  return VIRTUAL.test(label) ? 'virtual' : INFRARED.test(label) ? 'infrared' : 'real';
}

/** "HD Webcam (04f2:b6d9)" → "HD Webcam". */
export function cleanCameraLabel(label: string): string {
  return String(label || '').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '').trim();
}

/** A browser error → one of our reasons. */
export function cameraErrorOf(err: unknown): CameraError {
  const name = String((err as { name?: string })?.name || (err as { message?: string })?.message || '');
  if (/NotAllowed|Permission|Security/i.test(name)) return 'denied';
  if (/NotFound|Overconstrained|DevicesNotFound/i.test(name)) return 'missing';
  if (/NotReadable|TrackStart|Abort/i.test(name)) return 'busy';
  return 'failed';
}

// ── who holds the camera ────────────────────────────────────────────────────

let uses: readonly CameraUse[] = [];
const listeners = new Set<() => void>();

function setUses(next: CameraUse[]): void {
  uses = Object.freeze(next);
  listeners.forEach((fn) => fn());
}

/** Everyone holding the camera right now (empty = the camera is off as far as this page goes). */
export function cameraUses(): readonly CameraUse[] {
  return uses;
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function useCameraUses(): readonly CameraUse[] {
  return useSyncExternalStore(subscribe, cameraUses, cameraUses);
}

export interface OpenCamera {
  stream: MediaStream;
  /** The camera's own name, cleaned. */
  label: string;
  /** Stop the camera and clear the flag. Safe to call twice. */
  release(): void;
}

/** Turn the camera on for `why`. Throws a `CameraError` string wrapped in an Error (`.kind`). */
export async function openCamera(why: CameraUse, video: MediaTrackConstraints | true): Promise<OpenCamera> {
  const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!media?.getUserMedia) throw cameraFault('missing');
  // The flag goes up before the camera does, and comes down only after its tracks have stopped.
  setUses([...uses, why]);
  let dropped = false;
  const drop = () => {
    if (dropped) return;
    dropped = true;
    const at = uses.indexOf(why);
    if (at >= 0) setUses(uses.filter((_, i) => i !== at));
  };
  let stream: MediaStream;
  try {
    stream = await media.getUserMedia({ video, audio: false });
  } catch (err) {
    drop();
    throw cameraFault(cameraErrorOf(err));
  }
  const track = stream.getVideoTracks()[0];
  return {
    stream,
    label: cleanCameraLabel(track?.label || ''),
    release() {
      if (dropped) return;
      try {
        stream.getTracks().forEach((t) => t.stop());
      } catch {
        /* already stopped */
      }
      drop();
    },
  };
}

export interface CameraFault extends Error {
  kind: CameraError;
}

export function cameraFault(kind: CameraError): CameraFault {
  const err = new Error(`camera ${kind}`) as CameraFault;
  err.kind = kind;
  return err;
}

export const faultKind = (err: unknown): CameraError => ((err as CameraFault)?.kind ? (err as CameraFault).kind : cameraErrorOf(err));

// ── which camera ────────────────────────────────────────────────────────────

/**
 * The cameras on this PC. Names are only given once the camera permission exists; this never turns
 * a camera on just to read names (a camera without a name is listed as "Camera 1", "Camera 2").
 */
export async function listCameras(): Promise<CameraDevice[]> {
  const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!media?.enumerateDevices) return [];
  let all: MediaDeviceInfo[] = [];
  try {
    all = await media.enumerateDevices();
  } catch {
    return [];
  }
  return all
    .filter((d) => d.kind === 'videoinput')
    .map((d, i) => ({ id: d.deviceId, label: cleanCameraLabel(d.label) || `Camera ${i + 1}`, kind: cameraKind(d.label) }));
}

export interface SavedCamera {
  id: string;
  label: string;
}

/** The camera choices the classic interface keeps, under the same keys, so both share one choice. */
export const CAMERA_KEYS = {
  awareness: 'jarvis_awareness_camera_device',
  faceLock: 'jarvis_face_lock_camera_device',
} as const;

export function readSavedCamera(key: string): SavedCamera | null {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || 'null') as { id?: unknown; label?: unknown } | null;
    return raw && typeof raw.id === 'string' && raw.id ? { id: raw.id, label: String(raw.label || '') } : null;
  } catch {
    return null;
  }
}

/** `null` = automatic. */
export function saveCamera(key: string, device: SavedCamera | null): void {
  try {
    if (device) localStorage.setItem(key, JSON.stringify({ id: device.id, label: device.label }));
    else localStorage.removeItem(key);
  } catch {
    /* private mode: the choice lasts for this page only */
  }
}

/**
 * The cameras to try, in order. A chosen camera is the only one tried (by id, else by name).
 * Automatic means real webcams only: a virtual or infrared camera is used only when chosen.
 */
export function pickCameras(devices: CameraDevice[], saved: SavedCamera | null): CameraDevice[] {
  if (saved) {
    const hit = devices.find((d) => d.id === saved.id) || devices.find((d) => Boolean(saved.label) && d.label === saved.label);
    if (hit) return [hit];
  }
  return devices.filter((d) => d.kind === 'real');
}

// ── one picture ─────────────────────────────────────────────────────────────

export type CameraPhoto = { ok: true; dataUrl: string; label: string } | { ok: false; error: CameraError; label: string };

export interface PhotoOptions {
  why: CameraUse;
  saved?: SavedCamera | null;
  /** Longest side sent on, in pixels. */
  maxWidth?: number;
  jpeg?: number;
  /** The live stream while the camera warms up, for an on-screen preview (null once it is off again). */
  onStream?: (stream: MediaStream | null) => void;
  /** Tests only: no real waiting. */
  wait?: (ms: number) => Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** A camera needs a moment to set its exposure before the first usable frame. */
const WARM_MS = 900;
const RETRY_MS = 700;
const BLACK_BELOW = 8;

function toCanvas(source: CanvasImageSource, width: number, height: number, maxWidth: number): HTMLCanvasElement | null {
  if (!width || !height) return null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const scale = Math.min(1, maxWidth / width);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function grab(stream: MediaStream, maxWidth: number, wait: (ms: number) => Promise<void>): Promise<HTMLCanvasElement | null> {
  const track = stream.getVideoTracks()[0];
  const Capture = (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> } }).ImageCapture;
  if (Capture && track) {
    try {
      const bitmap = await new Capture(track).grabFrame();
      const canvas = toCanvas(bitmap, bitmap.width, bitmap.height, maxWidth);
      bitmap.close?.();
      if (canvas) return canvas;
    } catch {
      /* fall through to the video element */
    }
  }
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  try {
    await video.play();
    await wait(200);
    return toCanvas(video, video.videoWidth, video.videoHeight, maxWidth);
  } catch {
    return null;
  } finally {
    video.srcObject = null;
  }
}

/** A covered lens or a closed shutter gives a frame that is all black. */
function isBlack(canvas: HTMLCanvasElement): boolean {
  const probe = document.createElement('canvas');
  probe.width = 32;
  probe.height = 24;
  const ctx = probe.getContext('2d');
  if (!ctx) return false;
  ctx.drawImage(canvas, 0, 0, probe.width, probe.height);
  const { data } = ctx.getImageData(0, 0, probe.width, probe.height);
  const pixels = Math.floor(data.length / 4);
  if (!pixels) return true;
  let sum = 0;
  for (let i = 0; i < pixels * 4; i += 4) sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  return sum / pixels < BLACK_BELOW;
}

type PhotoOpts = Required<Pick<PhotoOptions, 'why' | 'maxWidth' | 'jpeg' | 'wait'>> & Pick<PhotoOptions, 'onStream'>;

async function photoFrom(device: CameraDevice | null, opts: PhotoOpts): Promise<CameraPhoto> {
  let cam: OpenCamera | null = null;
  let label = device?.label || '';
  // A bigger photo is asked for only when it is sent on bigger.
  const ideal = opts.maxWidth > 640 ? { width: { ideal: 1280 }, height: { ideal: 720 } } : { width: { ideal: 640 }, height: { ideal: 480 } };
  try {
    cam = await openCamera(opts.why, { ...(device?.id ? { deviceId: { exact: device.id } } : {}), ...ideal });
    label = label || cam.label;
    opts.onStream?.(cam.stream);
    await opts.wait(WARM_MS);
    let frame = await grab(cam.stream, opts.maxWidth, opts.wait);
    if (frame && isBlack(frame)) {
      await opts.wait(RETRY_MS);
      frame = (await grab(cam.stream, opts.maxWidth, opts.wait)) || frame;
    }
    if (!frame) return { ok: false, error: 'no_frame', label };
    if (isBlack(frame)) return { ok: false, error: 'black', label };
    return { ok: true, dataUrl: frame.toDataURL('image/jpeg', opts.jpeg), label };
  } catch (err) {
    return { ok: false, error: faultKind(err), label };
  } finally {
    // The camera is off again before the picture goes anywhere.
    cam?.release();
    if (cam) opts.onStream?.(null);
  }
}

/** One JPEG through the webcam: the chosen camera, else the first real webcam that gives a picture. */
export async function cameraPhoto(options: PhotoOptions): Promise<CameraPhoto> {
  const opts: PhotoOpts = { why: options.why, maxWidth: options.maxWidth ?? 640, jpeg: options.jpeg ?? 0.72, wait: options.wait ?? sleep, onStream: options.onStream };
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return { ok: false, error: 'missing', label: '' };
  const devices = await listCameras();
  if (!devices.length) return photoFrom(null, opts);
  const candidates = pickCameras(devices, options.saved ?? null);
  if (!candidates.length) return { ok: false, error: 'virtual', label: '' };
  let last: CameraPhoto = { ok: false, error: 'missing', label: '' };
  for (const device of candidates) {
    last = await photoFrom(device, opts);
    if (last.ok) break;
  }
  return last;
}

/** Tests only. */
export function resetCameraForTests(): void {
  setUses([]);
}
