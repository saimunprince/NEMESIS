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
 * It runs only when People is on, face and voice recognition is on, someone enabled has agreed to
 * face recognition and has a usable face scan (`faceReady`), the user switched on "Use the camera
 * to see who is here" (off until they do), and Jarvis is not locked (features/people/useIdentity.ts
 * reads all of that from the main process's status). It is not a running camera: a look happens
 * when it starts, when the app is unlocked, when the window gets the focus back, and every N
 * seconds while the window is visible. The camera is on for about two seconds per look, under the
 * camera flag "Camera: People", and off in between. A look that is no longer wanted (the switch
 * went off, Jarvis locked, People or recognition went off) stops after whatever it was waiting for
 * and lets the camera go at once.
 */

// ── the choice as this profile kept it ──────────────────────────────────────
//
// The main process now keeps the choice for each account (status `watch`, `identity:set-watch`)
// and the app reads only that (features/people/useIdentity.ts). What an earlier version kept in
// this browser profile is still readable here, but nothing in the app starts a look from it; an
// interval no longer offered falls back to the default.

const CAMERA_KEY = 'jarvis_identity_camera';
const EVERY_KEY = 'jarvis_identity_camera_every';
/**
 * Seconds between looks. The main process forgets a face after 45 s (fusion.js faceFreshMs): even
 * with one unclear look in between, the next look comes before that. First values, not measured.
 */
export const WATCH_EVERY_CHOICES = [10, 15, 20] as const;
export const WATCH_EVERY_DEFAULT = 20;

export interface WatchSettings {
  /** "Use the camera to see who is here". */
  camera: boolean;
  everySec: number;
}

/** An interval no longer offered (30, 60 from before) is the default. */
export const watchEvery = (v: unknown): number => {
  const n = Number(v);
  return (WATCH_EVERY_CHOICES as readonly number[]).includes(n) ? n : WATCH_EVERY_DEFAULT;
};

function load(): WatchSettings {
  let camera = false;
  let everySec = WATCH_EVERY_DEFAULT;
  try {
    camera = localStorage.getItem(CAMERA_KEY) === '1';
    everySec = watchEvery(localStorage.getItem(EVERY_KEY));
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
  merged.everySec = watchEvery(merged.everySec);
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
 * picture by where it is.
 *
 * A face read only once is still sent, as a list with its one print: the main process needs at
 * least MIN_PRINTS prints to name anyone (match.js face `minProbes`), so it counts that face as
 * somebody it does not know. Dropping it could make two people in view look like one known face
 * (the typed side's "the one face at the screen"); dropping the whole look instead would keep a
 * clear stranger's face from ending a proof held by somebody who left (D3). Faces read twice or
 * more come first when the list is cut. The look is `unclear` (it says neither "nobody" nor who)
 * only when faces were seen and none of them was read twice.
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
  const steady = groups.filter((g) => g.prints.length >= MIN_PRINTS);
  const once = groups.filter((g) => g.prints.length < MIN_PRINTS);
  const faces = [...steady, ...once].slice(0, PRESENCE_FACES).map((g) => g.prints);
  return { faces, unclear: groups.length > 0 && steady.length === 0 };
}

/**
 * What one look gave: the faces (an empty list = nobody is there), `unclear` (nothing to say this
 * time), or `null` (the camera or the face reader could not be used).
 */
export type Look = number[][][] | 'unclear' | null;

export interface Sampler {
  /**
   * One look. `wanted` is asked after every wait: once it says no, the look ends there (`unclear`)
   * and the camera, if it was on, is let go at once.
   */
  sample(wanted?: () => boolean): Promise<Look>;
  /** The watch stopped: end a look under way (its camera goes off now) and let the face reader go. */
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
  /** Disposes the reader still loading: a release disposes that one as well. */
  let loading: (() => void) | null = null;
  /** The camera of the look under way: a release turns it off without waiting for the look. */
  let open: OpenCamera | null = null;
  /** Goes up at every release: a look begun before it is not wanted any more. */
  let round = 0;
  return {
    async sample(wanted = () => true) {
      const mine = round;
      const live = () => mine === round && wanted();
      if (!faceMeshAvailable() || typeof document === 'undefined') return null;
      // Something else on this page has the camera (a face scan, a photo): this look waits its turn.
      if (cameraUses().length > 0) return 'unclear';
      if (!reader) {
        const made = makeReader();
        let gone = false;
        const drop = () => {
          if (gone) return;
          gone = true;
          made.dispose();
        };
        loading = drop;
        try {
          await made.load();
        } catch {
          drop();
          return live() ? null : 'unclear';
        } finally {
          if (loading === drop) loading = null;
        }
        // Released while it loaded: the release disposed it; nothing more is done.
        if (mine !== round || gone) {
          drop();
          return 'unclear';
        }
        if (reader) drop();
        else reader = made;
      }
      if (!live()) return 'unclear';
      const mineReader = reader;
      if (!mineReader) return 'unclear';
      const devices = await listCameras();
      if (!live()) return 'unclear';
      const candidates = pickCameras(devices, readSavedCamera(CAMERA_KEYS.faceLock));
      if (devices.length > 0 && candidates.length === 0) return null;
      // Another use may have taken the camera while the reader loaded.
      if (cameraUses().length > 0) return 'unclear';
      const id = candidates[0]?.id;
      const video = document.createElement('video');
      const canvas = document.createElement('canvas');
      let cam: OpenCamera | null = null;
      try {
        cam = await openCamera('identity', { ...(id ? { deviceId: { exact: id } } : { facingMode: 'user' }), width: { ideal: 640 }, height: { ideal: 480 } });
        open = cam;
        if (!live()) return 'unclear';
        video.muted = true;
        video.playsInline = true;
        video.srcObject = cam.stream;
        try {
          await video.play();
        } catch {
          /* the pictures below wait for a size */
        }
        if (!live()) return 'unclear';
        await wait(WARM_MS);
        if (!live()) return 'unclear';
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        const frames: SeenFace[][] = [];
        for (let i = 0; i < LOOK_PICTURES; i += 1) {
          if (i) {
            await wait(LOOK_GAP_MS);
            if (!live()) return 'unclear';
          }
          const w = video.videoWidth;
          const h = video.videoHeight;
          if (!w || !h) continue;
          canvas.width = w;
          canvas.height = h;
          ctx.drawImage(video, 0, 0, w, h);
          const seen = await mineReader.read(canvas, w, h);
          // The picture is gone as soon as it has been read.
          ctx.clearRect(0, 0, w, h);
          if (!live()) return 'unclear';
          frames.push(seen);
        }
        if (!frames.length) return null;
        const { faces, unclear } = groupFaces(frames);
        return unclear ? 'unclear' : faces;
      } catch {
        return live() ? null : 'unclear';
      } finally {
        // The camera is off again before anything is sent.
        cam?.release();
        if (open === cam) open = null;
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
      round += 1;
      open?.release();
      open = null;
      loading?.();
      loading = null;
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
  /**
   * Someone enabled agreed to face recognition and has usable face samples (the status's
   * `faceReady`). With nobody, a look could find no one and is not taken. Not given: not known
   * (an older main process), and the watch behaves as before.
   */
  faceReady?: boolean | number;
}

export interface IdentityWatch {
  update(input: WatchInput): void;
  dispose(): void;
}

/** Two looks are never closer together than this (focus and the timer may fire together). */
const MIN_GAP_MS = 4000;
/**
 * The main process takes one look's result at most this often (it refuses closer ones with
 * `too_often`): a result that is ready sooner waits, and a newer one replaces it. First value.
 */
const MIN_SEND_MS = 2000;

const ready = (v: WatchInput['faceReady']) => v === undefined || v === true || (typeof v === 'number' && v > 0);

export function createIdentityWatch({ ipc, sampler, minGapMs = MIN_GAP_MS, minSendMs = MIN_SEND_MS, now = () => Date.now() }: { ipc: IpcClient; sampler: Sampler; minGapMs?: number; minSendMs?: number; now?: () => number }): IdentityWatch {
  let active = false;
  let everySec = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let busy = false;
  /** The watch started again while a look of before was still ending: look once that one is done. */
  let lookAfter = false;
  let lastLook = -Infinity;
  let lastSent = -Infinity;
  let pending: { turn: number; seen: Exclude<Look, 'unclear'> } | null = null;
  let sendTimer: ReturnType<typeof setTimeout> | null = null;
  // Goes up every time the watch stops: a look that ends after that is thrown away.
  let turn = 0;

  const hidden = () => typeof document !== 'undefined' && document.hidden;

  const flush = () => {
    sendTimer = null;
    const next = pending;
    if (!next) return;
    const due = lastSent + minSendMs - now();
    if (due > 0) {
      sendTimer = setTimeout(flush, due);
      return;
    }
    pending = null;
    if (!active || next.turn !== turn) return;
    lastSent = now();
    // Only numbers go to the main process: one list of face prints per face.
    if (next.seen === null) void ipc.invoke('identity:camera-off');
    else void ipc.invoke('identity:observe-faces', { faces: next.seen });
  };

  const send = (mine: number, seen: Exclude<Look, 'unclear'>) => {
    pending = { turn: mine, seen };
    if (!sendTimer) flush();
  };

  const look = async () => {
    if (!active || hidden() || now() - lastLook < minGapMs) return;
    if (busy) return;
    busy = true;
    lastLook = now();
    const mine = turn;
    let seen: Look = null;
    try {
      seen = await sampler.sample(() => active && mine === turn);
    } catch {
      seen = null;
    } finally {
      busy = false;
    }
    if (lookAfter) {
      lookAfter = false;
      if (active) void look();
    }
    if (!active || mine !== turn || seen === 'unclear') return;
    send(mine, seen);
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
    lookAfter = false;
    pending = null;
    if (sendTimer) clearTimeout(sendTimer);
    sendTimer = null;
    if (timer) clearInterval(timer);
    timer = null;
    if (typeof window !== 'undefined') window.removeEventListener('focus', onFocus);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    // A look under way ends now and its camera goes off.
    sampler.release();
  };

  return {
    update(input) {
      const on = input.enabled && input.biometrics && input.camera && !input.locked && ready(input.faceReady);
      if (on && !active) {
        active = true;
        everySec = input.everySec;
        startTimer();
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onVisible);
        // Starting, and coming back from the lock screen: look once now, or as soon as a look of
        // before has let the camera go.
        lastLook = -Infinity;
        if (busy) lookAfter = true;
        else void look();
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
      if (!active) return;
      stop();
      // The app shell went (a reload, a remount): the camera is off, so what it saw is no evidence.
      void ipc.invoke('identity:camera-off');
    },
  };
}
