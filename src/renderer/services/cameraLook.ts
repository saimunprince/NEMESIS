import { useSyncExternalStore } from 'react';
import type { IpcClient } from './ipc';
import { CAMERA_KEYS, cameraKind, cameraPhoto, readSavedCamera, type CameraError, type SavedCamera } from './camera';
import { readStatus } from '../features/facelock/logic';

/**
 * "Look at this": ONE webcam photo, taken because the user asked (by voice, or the camera button
 * by the chat box), for the assistant they already use.
 *
 *   - Refused while Jarvis is locked, asked again after the photo (it may have locked meanwhile).
 *   - The camera is held only while the photo is taken; the privacy strip's camera flag is up for
 *     exactly that time (services/camera.ts records it), and a preview shows on screen (`useLookView`).
 *   - The photo is kept in memory only: it goes to the brain as the tool's picture and is never
 *     written to disk here.
 *
 * Which camera: the one chosen for Awareness looks, else the one chosen for Face Lock (unless that
 * is an infrared camera, which cannot see colour), else the first real webcam.
 */

export type LookView =
  | { phase: 'idle' }
  | { phase: 'live'; stream: MediaStream }
  | { phase: 'taken'; dataUrl: string }
  | { phase: 'failed'; reason: LookError };

export type LookError = CameraError | 'locked';

export type LookResult = { ok: true; data: string; mimeType: 'image/jpeg'; label: string } | { ok: false; error: LookError };

/** How long the taken photo (with its flash) or the reason it failed stays on screen. */
export const SHOWN_MS = 2600;
/** Longest side of the photo for the brain (screenshots go at 1280). */
export const LOOK_MAX_WIDTH = 1024;

let view: LookView = { phase: 'idle' };
const listeners = new Set<() => void>();
let hideTimer: ReturnType<typeof setTimeout> | null = null;

function setView(next: LookView): void {
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  view = next;
  listeners.forEach((fn) => fn());
  if (next.phase === 'taken' || next.phase === 'failed') {
    hideTimer = setTimeout(() => {
      hideTimer = null;
      setView({ phase: 'idle' });
    }, SHOWN_MS);
  }
}

export function lookView(): LookView {
  return view;
}

/** Hide the photo / reason now (the preview's own Hide button). The camera is already off then. */
export function dismissLook(): void {
  if (view.phase === 'taken' || view.phase === 'failed') setView({ phase: 'idle' });
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function useLookView(): LookView {
  return useSyncExternalStore(subscribe, lookView, lookView);
}

/** The camera to use (see the top of the file). */
export function lookCamera(): SavedCamera | null {
  const look = readSavedCamera(CAMERA_KEYS.awareness);
  if (look) return look;
  const face = readSavedCamera(CAMERA_KEYS.faceLock);
  return face && cameraKind(face.label) !== 'infrared' ? face : null;
}

/** True only when the main process says Jarvis is unlocked; an unreadable answer counts as locked. */
async function unlocked(ipc: IpcClient): Promise<boolean> {
  try {
    const raw = await ipc.invoke('facelock:status');
    if (!raw || typeof raw !== 'object' || (raw as { ok?: unknown }).ok === false) return false;
    return !readStatus(raw).locked;
  } catch {
    return false;
  }
}

let running: Promise<LookResult> | null = null;

/** Take the one photo. A second ask while one is being taken gets the same photo. */
export function lookThroughCamera(ipc: IpcClient, photo: typeof cameraPhoto = cameraPhoto): Promise<LookResult> {
  if (!running) {
    running = take(ipc, photo).finally(() => {
      running = null;
    });
  }
  return running;
}

async function take(ipc: IpcClient, photo: typeof cameraPhoto): Promise<LookResult> {
  if (!(await unlocked(ipc))) {
    setView({ phase: 'failed', reason: 'locked' });
    return { ok: false, error: 'locked' };
  }
  const shot = await photo({
    why: 'look',
    saved: lookCamera(),
    maxWidth: LOOK_MAX_WIDTH,
    jpeg: 0.8,
    onStream: (stream) => {
      if (stream) setView({ phase: 'live', stream });
    },
  });
  if (!shot.ok) {
    setView({ phase: 'failed', reason: shot.error });
    return { ok: false, error: shot.error };
  }
  // Locked while the photo was taken: it goes nowhere.
  if (!(await unlocked(ipc))) {
    setView({ phase: 'failed', reason: 'locked' });
    return { ok: false, error: 'locked' };
  }
  setView({ phase: 'taken', dataUrl: shot.dataUrl });
  const comma = shot.dataUrl.indexOf(',');
  return { ok: true, data: comma >= 0 ? shot.dataUrl.slice(comma + 1) : shot.dataUrl, mimeType: 'image/jpeg', label: shot.label };
}

/** Tests only. */
export function resetLookForTests(): void {
  running = null;
  setView({ phase: 'idle' });
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}
