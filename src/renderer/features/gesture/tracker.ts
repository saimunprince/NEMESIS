import type { Pt } from './machine';

/**
 * The eye of gesture control: the camera and the hand tracker. Kept behind this small interface so
 * the HUD (GestureHud.tsx) can be tested with a made-up tracker, and so the tracking library is
 * its own chunk, loaded only in the gesture window.
 */
export interface HandTracker {
  /** Where the tracker runs: the graphics card, or the processor when that failed. */
  delegate: 'GPU' | 'CPU';
  /** Width / height of the camera picture. */
  camAspect: number;
  /** Stops the camera and frees the tracker. */
  close(): void;
}

/** One camera frame: the 21 points of the hand in the picture (0–1), or null; and how long it took. */
export type OnHand = (hand: Pt[] | null, inferMs: number) => void;

export type StartTracker = (onHand: OnHand) => Promise<HandTracker>;

/** Why the tracker did not start; the HUD turns it into a sentence for the user. */
export class TrackerError extends Error {
  constructor(public readonly reason: 'camera' | 'tracker') {
    super(reason);
  }
}

/** The model and the WASM are files the app ships (dist/mediapipe): nothing is fetched from the network. */
export const HAND_MODEL_URL = '/mediapipe/hand_landmarker.task';
export const HAND_WASM_URL = '/mediapipe/wasm';

export const startTracker: StartTracker = async (onHand) => (await import('./trackerLoader')).startHandTracker(onHand);
