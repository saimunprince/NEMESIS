import type { Landmark } from './geometry';

/**
 * The face mesh: the part that finds a face in a picture and returns its 478 points and how open
 * each eye is. Everything else in face reading (services/face/engine.ts) sits on top of it.
 *
 * The mesh itself is the MediaPipe "Tasks Vision" library (FilesetResolver + FaceLandmarker), the
 * one the classic interface uses, in services/face/meshLoader.ts. It runs the files the app
 * already ships: the model at /facelock/face_landmarker.task and the WASM at /mediapipe/wasm.
 *
 * Nothing is installed by default: `faceMeshAvailable()` is false and every screen that needs a
 * face scan says so instead of offering a button that cannot work (this is also how tests run).
 * The app switches it on with one call to `enableFaceMesh()` in main.tsx. The library is still
 * not loaded then: `lazyFaceMesh` fetches it the first time a scan really starts.
 */

export interface MeshFace {
  landmarks: Landmark[];
  /** 0 = eye open, 1 = eye closed (the model's own "eyeBlink" scores). */
  blinkLeft: number;
  blinkRight: number;
}

export type MeshSource = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | ImageBitmap;

export interface FaceMesh {
  /** Faces in this picture, largest first. `timeMs` must only go up (video mode). */
  detect(source: MeshSource, timeMs: number): MeshFace[];
  close(): void;
}

export interface MeshOptions {
  /** `video`: a running camera. `image`: single photos. */
  mode: 'video' | 'image';
  maxFaces: number;
}

export type MeshLoader = (options: MeshOptions) => Promise<FaceMesh>;

/** Where the mesh model and its WASM are served (the same files the classic interface loads). */
export const MESH_MODEL_URL = '/facelock/face_landmarker.task';
export const MESH_WASM_URL = '/mediapipe/wasm';

let loader: MeshLoader | null = null;

/** True once something can really find a face (see `enableFaceMesh`). */
export function faceMeshAvailable(): boolean {
  return loader !== null;
}

/** Install (or with `null` remove) the code that builds a face mesh. Also what tests use. */
export function setFaceMeshLoader(next: MeshLoader | null): void {
  loader = next;
}

/** The real mesh, fetched (its own script file) only when a face scan first needs it. */
export const lazyFaceMesh: MeshLoader = async (options) => (await import('./meshLoader')).createFaceMesh(options);

/** Switch face reading on for this page. Loads nothing by itself. */
export function enableFaceMesh(): void {
  loader = lazyFaceMesh;
}

export async function loadFaceMesh(options: MeshOptions): Promise<FaceMesh> {
  if (!loader) throw new Error('face mesh unavailable');
  return loader(options);
}
