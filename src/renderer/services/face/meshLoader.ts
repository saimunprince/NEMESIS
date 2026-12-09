import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { MESH_MODEL_URL, MESH_WASM_URL, type FaceMesh, type MeshFace, type MeshOptions } from './mesh';

/**
 * The real face mesh: MediaPipe "Tasks Vision" (FilesetResolver + FaceLandmarker), the same
 * library and the same version (0.10.35) the classic interface carries. Its WASM and the model
 * are the files the app already ships (/mediapipe/wasm, /facelock/face_landmarker.task): nothing
 * is fetched from the network.
 *
 * This file is its own chunk. It is loaded (see `lazyFaceMesh` in mesh.ts) only when a face scan
 * first needs it, so the main script does not carry the library.
 */

type Delegate = 'GPU' | 'CPU';

async function landmarker(options: MeshOptions, delegate: Delegate): Promise<FaceLandmarker> {
  const files = await FilesetResolver.forVisionTasks(MESH_WASM_URL);
  return FaceLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: MESH_MODEL_URL, delegate },
    runningMode: options.mode === 'video' ? 'VIDEO' : 'IMAGE',
    numFaces: options.maxFaces,
    // The eye-open scores (blink = proof of a live person) are only needed on a running camera.
    outputFaceBlendshapes: options.mode === 'video',
  });
}

export async function createFaceMesh(options: MeshOptions): Promise<FaceMesh> {
  const video = options.mode === 'video';
  let lm: FaceLandmarker;
  if (video) {
    // Like the classic interface: the graphics card first, the processor when that fails.
    try {
      lm = await landmarker(options, 'GPU');
    } catch {
      lm = await landmarker(options, 'CPU');
    }
  } else lm = await landmarker(options, 'CPU');

  return {
    detect(source, timeMs) {
      const result = video ? lm.detectForVideo(source, timeMs) : lm.detect(source);
      return (result.faceLandmarks || []).map((landmarks, i): MeshFace => {
        const scores = result.faceBlendshapes?.[i]?.categories || [];
        const score = (name: string) => scores.find((c) => c.categoryName === name)?.score ?? 0;
        return { landmarks, blinkLeft: score('eyeBlinkLeft'), blinkRight: score('eyeBlinkRight') };
      });
    },
    close() {
      lm.close();
    },
  };
}
