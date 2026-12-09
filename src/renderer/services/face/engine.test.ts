import { afterEach, describe, expect, it, vi } from 'vitest';

// The real face library is never loaded in tests: `lazyFaceMesh` must reach this stand-in.
const loader = vi.hoisted(() => ({ createFaceMesh: vi.fn() }));
vi.mock('./meshLoader', () => loader);

import { cameraUses, resetCameraForTests } from '../camera';
import { fakeCamera } from '../../test/cameraFakes';
import { createFaceEngine, readStillFaces, type OrtLoader } from './engine';
import { enableFaceMesh, faceMeshAvailable, loadFaceMesh, setFaceMeshLoader, type FaceMesh } from './mesh';

const fakeMesh = () => ({ detect: vi.fn(() => []), close: vi.fn() }) satisfies FaceMesh;

/** A stand-in print model: loads at once and answers nothing. */
const fakeOrt = (): OrtLoader => async () =>
  ({
    env: { wasm: { wasmPaths: null, numThreads: 0, proxy: true } },
    InferenceSession: { create: async () => ({ inputNames: ['in'], outputNames: ['out'], run: async () => ({}), release: async () => {} }) },
    Tensor: class {},
  }) as never;
const brokenOrt: OrtLoader = async () => {
  throw new Error('no runtime');
};

let cam: ReturnType<typeof fakeCamera> | null = null;
afterEach(() => {
  setFaceMeshLoader(null);
  loader.createFaceMesh.mockReset();
  cam?.restore();
  cam = null;
  resetCameraForTests();
});

describe('switching face reading on', () => {
  it('is off until the app switches it on, and switching it on loads nothing', async () => {
    expect(faceMeshAvailable()).toBe(false);
    await expect(loadFaceMesh({ mode: 'video', maxFaces: 1 })).rejects.toThrow('face mesh unavailable');
    enableFaceMesh();
    expect(faceMeshAvailable()).toBe(true);
    expect(loader.createFaceMesh).not.toHaveBeenCalled();
  });

  it('the library is fetched when a scan first needs it', async () => {
    const mesh = fakeMesh();
    loader.createFaceMesh.mockResolvedValue(mesh);
    enableFaceMesh();
    expect(await loadFaceMesh({ mode: 'image', maxFaces: 4 })).toBe(mesh);
    expect(loader.createFaceMesh).toHaveBeenCalledWith({ mode: 'image', maxFaces: 4 });
  });
});

describe('face engine: loading', () => {
  it('no face reader on this page → "no_mesh"', async () => {
    await expect(createFaceEngine(fakeOrt()).load()).rejects.toThrow('no_mesh');
    await expect(readStillFaces(Object.assign(document.createElement('canvas'), { width: 8, height: 8 }), fakeOrt())).rejects.toThrow('no_mesh');
  });

  it('a face library that fails to load → "models", never an unhandled error', async () => {
    loader.createFaceMesh.mockRejectedValue(new Error('wasm blocked'));
    enableFaceMesh();
    await expect(createFaceEngine(fakeOrt()).load()).rejects.toThrow('models');
  });

  it('a print model that fails to load → "models", and the mesh is let go', async () => {
    const mesh = fakeMesh();
    setFaceMeshLoader(async () => mesh);
    await expect(createFaceEngine(brokenOrt).load()).rejects.toThrow('models');
    expect(mesh.close).toHaveBeenCalledTimes(1);
  });

  it('closed while still loading: everything loaded is let go', async () => {
    const mesh = fakeMesh();
    let ready: (m: FaceMesh) => void = () => {};
    setFaceMeshLoader(() => new Promise<FaceMesh>((resolve) => (ready = resolve)));
    const engine = createFaceEngine(fakeOrt());
    const loading = engine.load();
    engine.dispose();
    ready(mesh);
    await loading;
    expect(mesh.close).toHaveBeenCalledTimes(1);
  });
});

describe('face engine: the camera never stays on unwanted', () => {
  /** A camera whose "opening" finishes only when the test says so. */
  function slowCamera() {
    cam = fakeCamera();
    const quick = cam.getUserMedia.getMockImplementation()!;
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    cam.getUserMedia.mockImplementation(async (c) => {
      await gate;
      return quick(c);
    });
    return { cam, open };
  }

  it('start, then stop: tracks stopped and the "camera in use" record cleared', async () => {
    cam = fakeCamera();
    setFaceMeshLoader(async () => fakeMesh());
    const engine = createFaceEngine(fakeOrt());
    await engine.load();
    await engine.start(document.createElement('video'), 'facelock', null);
    expect(engine.cameraOn).toBe(true);
    expect(cameraUses()).toEqual(['facelock']);
    engine.stop();
    expect(engine.cameraOn).toBe(false);
    expect(cam.stopped).toEqual(['video']);
    expect(cameraUses()).toEqual([]);
  });

  it('stopped while the camera was still opening (window hidden): it is turned off the moment it opens', async () => {
    const slow = slowCamera();
    setFaceMeshLoader(async () => fakeMesh());
    const engine = createFaceEngine(fakeOrt());
    await engine.load();
    const starting = engine.start(document.createElement('video'), 'facelock', null);
    await vi.waitFor(() => expect(slow.cam.getUserMedia).toHaveBeenCalledTimes(1));
    engine.stop();
    slow.open();
    await expect(starting).rejects.toMatchObject({ kind: 'failed' });
    expect(engine.cameraOn).toBe(false);
    expect(slow.cam.stopped).toEqual(['video']);
    expect(cameraUses()).toEqual([]);
  });

  it('disposed while the camera was still opening (unlocked, page left): same', async () => {
    const slow = slowCamera();
    setFaceMeshLoader(async () => fakeMesh());
    const engine = createFaceEngine(fakeOrt());
    await engine.load();
    const starting = engine.start(document.createElement('video'), 'facelock', null);
    await vi.waitFor(() => expect(slow.cam.getUserMedia).toHaveBeenCalledTimes(1));
    engine.dispose();
    slow.open();
    await expect(starting).rejects.toMatchObject({ kind: 'failed' });
    expect(slow.cam.stopped).toEqual(['video']);
    expect(cameraUses()).toEqual([]);
  });

  it('no camera on this PC: a plain fault, nothing left on', async () => {
    setFaceMeshLoader(async () => fakeMesh());
    const engine = createFaceEngine(fakeOrt());
    await engine.load();
    await expect(engine.start(document.createElement('video'), 'facelock', null)).rejects.toMatchObject({ kind: 'missing' });
    expect(engine.cameraOn).toBe(false);
    expect(cameraUses()).toEqual([]);
  });
});
