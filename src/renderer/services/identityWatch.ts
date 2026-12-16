import { useSyncExternalStore } from 'react';
import type { IpcClient } from './ipc';
import { CAMERA_KEYS, cameraUses, listCameras, openCamera, pickCameras, readSavedCamera, type OpenCamera } from './camera';
import { createPresenceReader, PRESENCE_FACES, type PresenceReader, type SeenFace } from './face/engine';
import { faceMeshAvailable } from './face/mesh';

/**
 * "Who is here": now and then the camera takes a short look, every face in view is turned into
 * face prints, and the prints go to the main process (`identity:observe-faces`), which decides who
 * they are. Nothing else leaves this file: no picture is kept, shown or sent.
 *
 * It runs only when People is on, face and voice recognition is on, and the user switched on
 * "Use the camera to see who is here" (off until they do). It is not a running camera: a look
 * happens when it starts, when the app is unlocked, when the window gets the focus back, and every
 * N seconds while the window is visible. The camera is on for about two seconds per look, under
 * the camera flag "Camera: People", and off in between.
 */

// ── the user's choice (kept in this browser profile, like the other camera choices) ─────────────

const CAMERA_KEY = 'jarvis_identity_camera';
const EVERY_KEY = 'jarvis_identity_camera_every';
/** Seconds between looks the page offers. */
export const WATCH_EVERY_CHOICES = [10, 20, 30, 60] as const;
export const WATCH_EVERY_DEFAULT = 20;

export interface WatchSettings {
  /** "Use the camera to see who is here". */
  camera: boolean;
  everySec: number;
}

function load(): WatchSettings {
  let camera = false;
  let everySec = WATCH_EVERY_DEFAULT;
  try {
    camera = localStorage.getItem(CAMERA_KEY) === '1';
    const n = Number(localStorage.getItem(EVERY_KEY));
    if ((WATCH_EVERY_CHOICES as readonly number[]).includes(n)) everySec = n;
  } catch {
    /* no storage: off */
  }
  return { camera, everySec };
}

let settings: WatchSettings | null = null;
const listeners = new Set<() => void>();

export function watchSettings(): WatchSettings {
  if (!settings) settings = load();
  return settings;
}

export function saveWatchSettings(next: Partial<WatchSettings>): void {
  const merged = { ...watchSettings(), ...next };
  if (!(WATCH_EVERY_CHOICES as readonly number[]).includes(merged.everySec)) merged.everySec = WATCH_EVERY_DEFAULT;
  settings = merged;
  try {
    if (merged.camera) localStorage.setItem(CAMERA_KEY, '1');
    else localStorage.removeItem(CAMERA_KEY);
    localStorage.setItem(EVERY_KEY, String(merged.everySec));
  } catch {
    /* private mode: the choice lasts for this page only */
  }
  listeners.forEach((fn) => fn());
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function useWatchSettings(): WatchSettings {
  return useSyncExternalStore(subscribe, watchSettings, watchSettings);
}

/** Tests only: read the stored choice again. */
export function resetWatchSettingsForTests(): void {
  settings = null;
  listeners.forEach((fn) => fn());
}

// ── one look ────────────────────────────────────────────────────────────────

/** Readings of one face that are too few to send. */
export const MIN_PRINTS = 2;
const MAX_PRINTS = 4;
/** The same face moves less than this (a share of the picture) between two pictures of one look. */
const SAME_FACE = 0.18;

/**
 * The pictures of one look → one list of face prints per face. A face is followed from picture to
 * picture by where it is. A face read only once is left out; when that leaves nothing although
 * somebody was seen, the look is `unclear` (it says neither "nobody" nor who).
 */
export function groupFaces(frames: SeenFace[][]): { faces: number[][][]; unclear: boolean } {
  const groups: { cx: number; cy: number; prints: number[][] }[] = [];
  for (const frame of frames) {
    const taken = new Set<number>();
    for (const face of frame) {
      let best = -1;
      let near = SAME_FACE;
      groups.forEach((g, i) => {
        const d = Math.hypot(g.cx - face.cx, g.cy - face.cy);
        if (!taken.has(i) && d < near) {
          near = d;
          best = i;
        }
      });
      if (best < 0) {
        groups.push({ cx: face.cx, cy: face.cy, prints: [face.print] });
        taken.add(groups.length - 1);
      } else {
        const g = groups[best];
        g.cx = face.cx;
        g.cy = face.cy;
        if (g.prints.length < MAX_PRINTS) g.prints.push(face.print);
        taken.add(best);
      }
    }
  }
  const faces = groups.filter((g) => g.prints.length >= MIN_PRINTS).slice(0, PRESENCE_FACES).map((g) => g.prints);
  return { faces, unclear: faces.length === 0 && groups.length > 0 };
}

/**
 * What one look gave: the faces (an empty list = nobody is there), `unclear` (nothing to say this
 * time), or `null` (the camera or the face reader could not be used).
 */
export type Look = number[][][] | 'unclear' | null;

export interface Sampler {
  sample(): Promise<Look>;
  /** Let the face reader go (the watch stopped). */
  release(): void;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** A camera needs a moment to set its exposure before the first usable picture. */
const WARM_MS = 900;
const LOOK_PICTURES = 3;
const LOOK_GAP_MS = 260;

/** The real look: the chosen camera (the one Face Lock uses), three pictures, camera off again. */
export function createSampler({ makeReader = createPresenceReader, wait = sleep }: { makeReader?: () => PresenceReader; wait?: (ms: number) => Promise<void> } = {}): Sampler {
  let reader: PresenceReader | null = null;
  return {
    async sample() {
      if (!faceMeshAvailable() || typeof document === 'undefined') return null;
      // Something else on this page has the camera (a face scan, a photo): this look waits its turn.
      if (cameraUses().length > 0) return 'unclear';
      if (!reader) {
        const made = makeReader();
        try {
          await made.load();
        } catch {
          made.dispose();
          return null;
        }
        reader = made;
      }
      const mine = reader;
      const devices = await listCameras();
      const candidates = pickCameras(devices, readSavedCamera(CAMERA_KEYS.faceLock));
      if (devices.length > 0 && candidates.length === 0) return null;
      const id = candidates[0]?.id;
      const video = document.createElement('video');
      const canvas = document.createElement('canvas');
      let cam: OpenCamera | null = null;
      try {
        cam = await openCamera('identity', { ...(id ? { deviceId: { exact: id } } : { facingMode: 'user' }), width: { ideal: 640 }, height: { ideal: 480 } });
        video.muted = true;
        video.playsInline = true;
        video.srcObject = cam.stream;
        try {
          await video.play();
        } catch {
          /* the pictures below wait for a size */
        }
        await wait(WARM_MS);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        const frames: SeenFace[][] = [];
        for (let i = 0; i < LOOK_PICTURES; i += 1) {
          if (i) await wait(LOOK_GAP_MS);
          const w = video.videoWidth;
          const h = video.videoHeight;
          if (!w || !h) continue;
          canvas.width = w;
          canvas.height = h;
          ctx.drawImage(video, 0, 0, w, h);
          frames.push(await mine.read(canvas, w, h));
          // The picture is gone as soon as it has been read.
          ctx.clearRect(0, 0, w, h);
        }
        if (!frames.length) return null;
        const { faces, unclear } = groupFaces(frames);
        return unclear ? 'unclear' : faces;
      } catch {
        return null;
      } finally {
        // The camera is off again before anything is sent.
        cam?.release();
        try {
          video.srcObject = null;
        } catch {
          /* element gone */
        }
        canvas.width = 0;
        canvas.height = 0;
      }
    },
    release() {
      reader?.dispose();
      reader = null;
    },
  };
}

// ── the watch ───────────────────────────────────────────────────────────────

export interface WatchInput {
  /** People is on. */
  enabled: boolean;
  /** Face and voice recognition is on. */
  biometrics: boolean;
  /** The user's own switch: "Use the camera to see who is here". */
  camera: boolean;
  /** Jarvis is locked: Face Lock has the camera, and nobody is "here" for Jarvis. */
  locked: boolean;
  everySec: number;
}

export interface IdentityWatch {
  update(input: WatchInput): void;
  dispose(): void;
}

/** Two looks are never closer together than this (focus and the timer may fire together). */
const MIN_GAP_MS = 4000;

export function createIdentityWatch({ ipc, sampler, minGapMs = MIN_GAP_MS, now = () => Date.now() }: { ipc: IpcClient; sampler: Sampler; minGapMs?: number; now?: () => number }): IdentityWatch {
  let active = false;
  let everySec = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let busy = false;
  let lastLook = -Infinity;
  // Goes up every time the watch stops: a look that ends after that is thrown away.
  let turn = 0;

  const hidden = () => typeof document !== 'undefined' && document.hidden;

  const look = async () => {
    if (!active || busy || hidden() || now() - lastLook < minGapMs) return;
    busy = true;
    lastLook = now();
    const mine = turn;
    let seen: Look = null;
    try {
      seen = await sampler.sample();
    } catch {
      seen = null;
    } finally {
      busy = false;
    }
    if (!active || mine !== turn || seen === 'unclear') return;
    // Only numbers go to the main process: one list of face prints per face.
    if (seen === null) void ipc.invoke('identity:camera-off');
    else void ipc.invoke('identity:observe-faces', { faces: seen });
  };

  const onFocus = () => void look();
  const onVisible = () => {
    if (!hidden()) void look();
  };

  const startTimer = () => {
    if (timer) clearInterval(timer);
    timer = setInterval(() => void look(), Math.max(5, everySec) * 1000);
  };

  const stop = () => {
    active = false;
    turn += 1;
    if (timer) clearInterval(timer);
    timer = null;
    if (typeof window !== 'undefined') window.removeEventListener('focus', onFocus);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    sampler.release();
  };

  return {
    update(input) {
      const on = input.enabled && input.biometrics && input.camera && !input.locked;
      if (on && !active) {
        active = true;
        everySec = input.everySec;
        startTimer();
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onVisible);
        // Starting, and coming back from the lock screen: look once now.
        lastLook = -Infinity;
        void look();
      } else if (!on && active) {
        stop();
        // What the camera saw before is no evidence once it is off.
        void ipc.invoke('identity:camera-off');
      } else if (on && input.everySec !== everySec) {
        everySec = input.everySec;
        startTimer();
      }
    },
    dispose() {
      if (active) stop();
    },
  };
}
