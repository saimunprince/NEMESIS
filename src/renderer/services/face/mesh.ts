import type { Landmark } from './geometry';

/**
 * The face mesh: the part that finds a face in a picture and returns its 478 points and how open
 * each eye is. Everything else in face reading (services/face/engine.ts) sits on top of it.
 *
 * NOT AVAILABLE IN THIS INTERFACE YET. The classic interface gets the mesh from the MediaPipe
 * "Tasks Vision" library (FilesetResolver + FaceLandmarker), which is compiled into the classic
 * page's own script. This interface has the files that library runs (the model at
 * /facelock/face_landmarker.task and the WASM at /mediapipe/wasm) but not the library itself, and
 * the project rule is no new dependencies without the owner's say.
 *
 * So no loader is installed, `faceMeshAvailable()` is false, and every screen that needs a face
 * scan says so instead of offering a button that cannot work. When the library is added, one call
 * to `setFaceMeshLoader` (in main.tsx) switches all of it on; nothing else has to change.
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

/** True once something can really find a face. False in this build. */
export function faceMeshAvailable(): boolean {
  return loader !== null;
}

/** Install (or with `null` remove) the code that builds a face mesh. Also what tests use. */
export function setFaceMeshLoader(next: MeshLoader | null): void {
  loader = next;
}

export async function loadFaceMesh(options: MeshOptions): Promise<FaceMesh> {
  if (!loader) throw new Error('face mesh unavailable');
  return loader(options);
}
