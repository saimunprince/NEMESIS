import { beforeEach, describe, expect, it, vi } from 'vitest';

// The real library (and its WASM) is never loaded in tests: this stands in for it.
const lib = vi.hoisted(() => ({
  forVisionTasks: vi.fn(async (base: string) => ({ base })),
  createFromOptions: vi.fn(),
}));
vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { forVisionTasks: lib.forVisionTasks },
  FaceLandmarker: { createFromOptions: lib.createFromOptions },
}));

import { createFaceMesh } from './meshLoader';
import { MESH_MODEL_URL, MESH_WASM_URL } from './mesh';

const point = { x: 0.5, y: 0.5, z: 0 };
function fakeLandmarker(result: unknown = { faceLandmarks: [] }) {
  return { detect: vi.fn(() => result), detectForVideo: vi.fn(() => result), close: vi.fn() };
}

beforeEach(() => {
  lib.forVisionTasks.mockClear();
  lib.createFromOptions.mockReset();
});

describe('face mesh loader', () => {
  it('camera mode: files from this PC only, graphics card first, blink scores read per face', async () => {
    const lm = fakeLandmarker({
      faceLandmarks: [[point, point]],
      faceBlendshapes: [{ categories: [{ categoryName: 'eyeBlinkLeft', score: 0.8 }, { categoryName: 'eyeBlinkRight', score: 0.1 }, { categoryName: 'jawOpen', score: 0.5 }] }],
    });
    lib.createFromOptions.mockResolvedValue(lm);
    const mesh = await createFaceMesh({ mode: 'video', maxFaces: 1 });
    expect(lib.forVisionTasks).toHaveBeenCalledWith(MESH_WASM_URL);
    expect(MESH_WASM_URL.startsWith('/')).toBe(true);
    expect(MESH_MODEL_URL.startsWith('/')).toBe(true);
    expect(lib.createFromOptions).toHaveBeenCalledTimes(1);
    expect(lib.createFromOptions.mock.calls[0][1]).toEqual({ baseOptions: { modelAssetPath: MESH_MODEL_URL, delegate: 'GPU' }, runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true });

    const video = document.createElement('video');
    expect(mesh.detect(video, 42)).toEqual([{ landmarks: [point, point], blinkLeft: 0.8, blinkRight: 0.1 }]);
    expect(lm.detectForVideo).toHaveBeenCalledWith(video, 42);
    expect(lm.detect).not.toHaveBeenCalled();
    mesh.close();
    expect(lm.close).toHaveBeenCalledTimes(1);
  });

  it('camera mode: falls back to the processor when the graphics card cannot be used', async () => {
    const lm = fakeLandmarker();
    lib.createFromOptions.mockRejectedValueOnce(new Error('no webgl')).mockResolvedValueOnce(lm);
    const mesh = await createFaceMesh({ mode: 'video', maxFaces: 1 });
    expect(lib.createFromOptions.mock.calls.map((c) => c[1].baseOptions.delegate)).toEqual(['GPU', 'CPU']);
    expect(mesh.detect(document.createElement('video'), 1)).toEqual([]);
  });

  it('photo mode: processor, several faces, no blink scores (they read as eyes open)', async () => {
    const lm = fakeLandmarker({ faceLandmarks: [[point], [point]] });
    lib.createFromOptions.mockResolvedValue(lm);
    const mesh = await createFaceMesh({ mode: 'image', maxFaces: 4 });
    expect(lib.createFromOptions.mock.calls[0][1]).toEqual({ baseOptions: { modelAssetPath: MESH_MODEL_URL, delegate: 'CPU' }, runningMode: 'IMAGE', numFaces: 4, outputFaceBlendshapes: false });
    const image = document.createElement('img');
    expect(mesh.detect(image, 0)).toEqual([
      { landmarks: [point], blinkLeft: 0, blinkRight: 0 },
      { landmarks: [point], blinkLeft: 0, blinkRight: 0 },
    ]);
    expect(lm.detect).toHaveBeenCalledWith(image);
  });

  it('a library that cannot start rejects (the caller shows the message and keeps the PIN)', async () => {
    lib.createFromOptions.mockRejectedValue(new Error('wasm blocked'));
    await expect(createFaceMesh({ mode: 'video', maxFaces: 1 })).rejects.toThrow('wasm blocked');
    await expect(createFaceMesh({ mode: 'image', maxFaces: 4 })).rejects.toThrow('wasm blocked');
  });
});
