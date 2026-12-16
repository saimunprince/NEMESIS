import { faultKind, listCameras, openCamera, pickCameras, type CameraError, type CameraUse, type OpenCamera, type SavedCamera } from '../camera';
import { CROP, CROP_TEMPLATE, NO_FACE, MESH_POINTS, PITCH_REST, PRINT_SIZE, eyeSpan, faceBox, fivePoints, headPose, similarity, unit, type FaceFrame, type Landmark } from './geometry';
import { faceMeshAvailable, loadFaceMesh, type FaceMesh, type MeshOptions, type MeshSource } from './mesh';

/**
 * Face reading in the page: camera → face mesh → a 128-number "face print".
 *
 * Only numbers leave this file, and only to the caller. A camera picture is drawn to a small
 * canvas in memory, read by the model, and gone; no picture is stored or sent by anything here.
 * The decision "is this the owner" is never made here either: the prints go to the main process,
 * which holds the stored ones and never hands them back.
 *
 * Models (already shipped with the app, loaded from this PC, nothing from the network):
 *   /facelock/ort.wasm.bundle.min.js + ort-wasm-simd-threaded.wasm   ONNX Runtime
 *   /facelock/sface.onnx                                             the face-print model (SFace)
 */

const ORT_URL = '/facelock/ort.wasm.bundle.min.js';
const ORT_WASM_URL = '/facelock/ort-wasm-simd-threaded.wasm';
const PRINT_MODEL_URL = '/facelock/sface.onnx';

interface OrtTensor {
  data: ArrayLike<number>;
}
interface OrtSession {
  inputNames: string[];
  outputNames: string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor | undefined>>;
  release(): Promise<void>;
}
interface Ort {
  env: { wasm: { wasmPaths: unknown; numThreads: number; proxy: boolean } };
  InferenceSession: { create(url: string, options: unknown): Promise<OrtSession> };
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => unknown;
}

/** The print model's runtime is a plain script file served by the app, not a package. */
export type OrtLoader = () => Promise<Ort>;
const defaultOrt: OrtLoader = async () => {
  // A plain address read at run time: the bundler must leave this import alone.
  const url = String(ORT_URL);
  const mod = (await import(/* @vite-ignore */ url)) as Ort;
  if (!mod?.InferenceSession) throw new Error('ONNX Runtime did not load');
  return mod;
};

/** `no_mesh`: this page has no face reader at all. `models`: it has one, and it did not load. */
export type EngineFault = 'no_mesh' | 'models';

async function openMesh(options: MeshOptions): Promise<FaceMesh> {
  if (!faceMeshAvailable()) throw new Error('no_mesh' satisfies EngineFault);
  try {
    return await loadFaceMesh(options);
  } catch {
    throw new Error('models' satisfies EngineFault);
  }
}

function closeMesh(mesh: FaceMesh | null): void {
  try {
    mesh?.close();
  } catch {
    /* already closed */
  }
}

/** What a face in a still photo gave. `clear` = close, facing the camera and well lit. */
export interface StillFace {
  embedding: number[];
  clear: boolean;
}

export interface FaceEngine {
  /** Load the mesh and the print model. Rejects with an Error whose message is an `EngineFault`. */
  load(): Promise<void>;
  /** Turn the camera on into `video`. Rejects with a camera fault (`faultKind`). */
  start(video: HTMLVideoElement, why: CameraUse, saved: SavedCamera | null): Promise<{ label: string }>;
  stop(): void;
  readonly cameraOn: boolean;
  /** Read the current camera picture. */
  read(now: number): FaceFrame;
  /** The face print of the face at these mesh points in the current camera picture. */
  print(landmarks: Landmark[]): Promise<Float32Array | null>;
  dispose(): void;
}

class Printer {
  private ort: Ort | null = null;
  private session: OrtSession | null = null;
  private readonly crop = document.createElement('canvas');
  private readonly input = new Float32Array(3 * CROP * CROP);

  constructor(private readonly loadOrt: OrtLoader) {
    this.crop.width = CROP;
    this.crop.height = CROP;
  }

  async load(): Promise<void> {
    const ort = await this.loadOrt();
    ort.env.wasm.wasmPaths = { wasm: ORT_WASM_URL };
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    this.session = await ort.InferenceSession.create(PRINT_MODEL_URL, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    this.ort = ort;
  }

  get ready(): boolean {
    return Boolean(this.ort && this.session);
  }

  /** Turn and scale the face so eyes, nose and mouth sit where the model expects, then read it. */
  async print(source: MeshSource, landmarks: Landmark[], width: number, height: number): Promise<Float32Array | null> {
    const { ort, session } = this;
    const ctx = this.crop.getContext('2d', { willReadFrequently: true });
    if (!ort || !session || !ctx) return null;
    const s = similarity(fivePoints(landmarks, width, height), CROP_TEMPLATE);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, CROP, CROP);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.setTransform(s.a, s.b, -s.b, s.a, s.tx, s.ty);
    ctx.drawImage(source, 0, 0, width, height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const { data } = ctx.getImageData(0, 0, CROP, CROP);
    const n = CROP * CROP;
    for (let i = 0, p = 0; i < n; i += 1, p += 4) {
      this.input[i] = data[p];
      this.input[n + i] = data[p + 1];
      this.input[2 * n + i] = data[p + 2];
    }
    // Wipe the crop: the face picture does not stay in memory after it has been read.
    ctx.clearRect(0, 0, CROP, CROP);
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', this.input, [1, 3, CROP, CROP]) });
    this.input.fill(0);
    const vec = out[session.outputNames[0]]?.data;
    return vec && vec.length === PRINT_SIZE ? unit(vec) : null;
  }

  release(): void {
    const s = this.session;
    this.session = null;
    this.ort = null;
    void s?.release().catch(() => {});
  }
}

/** Brightness of the middle of the face, 0..255; -1 when it cannot be measured. */
function faceLuma(probe: HTMLCanvasElement, source: MeshSource, lm: Landmark[], width: number, height: number): number {
  try {
    const box = faceBox(lm);
    const x = Math.max(0, (box.cx - box.w * 0.3) * width);
    const y = Math.max(0, (box.cy - box.h * 0.3) * height);
    const w = Math.min(width - x, box.w * 0.6 * width);
    const h = Math.min(height - y, box.h * 0.6 * height);
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    if (!ctx || w < 4 || h < 4) return -1;
    ctx.drawImage(source, x, y, w, h, 0, 0, 16, 16);
    const { data } = ctx.getImageData(0, 0, 16, 16);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    return sum / 256;
  } catch {
    return -1;
  }
}

function newProbe(): HTMLCanvasElement {
  const probe = document.createElement('canvas');
  probe.width = 16;
  probe.height = 16;
  return probe;
}

/** The live engine: one camera, read frame by frame. */
export function createFaceEngine(loadOrt: OrtLoader = defaultOrt): FaceEngine {
  let mesh: FaceMesh | null = null;
  const printer = new Printer(loadOrt);
  const probe = newProbe();
  let cam: OpenCamera | null = null;
  let video: HTMLVideoElement | null = null;
  let last: FaceFrame = NO_FACE;
  let lastVideoTime = -1;
  let stamp = 0;
  let frames = 0;
  let luma = -1;
  let printing = false;
  let disposed = false;
  // Goes up on every start and every stop: a camera that opens after it changed is not wanted any more.
  let turn = 0;

  const stop = () => {
    turn += 1;
    cam?.release();
    cam = null;
    if (video) {
      try {
        video.srcObject = null;
      } catch {
        /* element gone */
      }
      video = null;
    }
    last = NO_FACE;
  };

  return {
    async load() {
      const opened = await openMesh({ mode: 'video', maxFaces: 1 });
      try {
        await printer.load();
      } catch {
        // Half a face reader is none: the mesh is let go too.
        closeMesh(opened);
        printer.release();
        throw new Error('models' satisfies EngineFault);
      }
      if (disposed) {
        closeMesh(opened);
        printer.release();
        return;
      }
      mesh = opened;
    },

    async start(el, why, saved) {
      stop();
      const mine = turn;
      const unwanted = () => disposed || mine !== turn;
      const devices = await listCameras();
      const candidates = pickCameras(devices, saved);
      if (devices.length > 0 && candidates.length === 0) throw Object.assign(new Error('camera virtual'), { kind: 'virtual' as CameraError });
      const tries: (string | null)[] = candidates.length ? candidates.map((d) => d.id || null) : [null];
      let fault: CameraError = 'missing';
      for (const id of tries) {
        // Stopped (hidden, turned off, unlocked) while the camera was still opening: it must not come on.
        if (unwanted()) break;
        try {
          const opened = await openCamera(why, { ...(id ? { deviceId: { exact: id } } : { facingMode: 'user' }), width: { ideal: 640 }, height: { ideal: 480 } });
          if (unwanted()) {
            opened.release();
            fault = 'failed';
            break;
          }
          cam = opened;
          video = el;
          el.srcObject = opened.stream;
          el.muted = true;
          el.playsInline = true;
          try {
            await el.play();
          } catch {
            /* the frame loop waits for readyState */
          }
          lastVideoTime = -1;
          return { label: opened.label };
        } catch (err) {
          fault = faultKind(err);
        }
      }
      throw Object.assign(new Error(`camera ${fault}`), { kind: fault });
    },

    stop,

    get cameraOn() {
      return cam !== null;
    },

    read(now) {
      if (!mesh || !video || video.readyState < 2 || !video.videoWidth) return last;
      if (video.currentTime === lastVideoTime) return last;
      lastVideoTime = video.currentTime;
      stamp = Math.max(now, stamp + 1);
      let face;
      try {
        face = mesh.detect(video, stamp)[0];
      } catch {
        return last;
      }
      if (!face || face.landmarks.length < MESH_POINTS) {
        luma = -1;
        last = NO_FACE;
        return last;
      }
      const w = video.videoWidth;
      const h = video.videoHeight;
      frames += 1;
      // Brightness changes slowly: measured on one frame in eight.
      if (frames % 8 === 1) luma = faceLuma(probe, video, face.landmarks, w, h);
      last = {
        present: true,
        landmarks: face.landmarks,
        box: faceBox(face.landmarks),
        pose: headPose(face.landmarks, w, h),
        eyeL: 1 - face.blinkLeft,
        eyeR: 1 - face.blinkRight,
        span: eyeSpan(face.landmarks, w, h),
        luma,
      };
      return last;
    },

    async print(landmarks) {
      if (!video || printing || !printer.ready) return null;
      printing = true;
      try {
        return await printer.print(video, landmarks, video.videoWidth, video.videoHeight);
      } catch {
        return null;
      } finally {
        printing = false;
      }
    },

    dispose() {
      disposed = true;
      stop();
      closeMesh(mesh);
      mesh = null;
      printer.release();
    },
  };
}

// The classic interface's limits for calling a face in a photo "clear".
const STILL_MIN_SPAN = 0.035;
const CLEAR_SPAN = 0.06;
const CLEAR_YAW = 25;
const CLEAR_PITCH = 25;
const STILL_FACES = 4;

/**
 * Every face in one still picture (at most four), as face prints. Loads the models, reads, and
 * lets them go again. Rejects with an `EngineFault` message when the models are not there.
 */
export async function readStillFaces(image: HTMLImageElement | HTMLCanvasElement, loadOrt: OrtLoader = defaultOrt): Promise<StillFace[]> {
  const width = (image as HTMLImageElement).naturalWidth || image.width;
  const height = (image as HTMLImageElement).naturalHeight || image.height;
  if (!width || !height) return [];
  const mesh = await openMesh({ mode: 'image', maxFaces: STILL_FACES });
  const printer = new Printer(loadOrt);
  try {
    try {
      await printer.load();
    } catch {
      throw new Error('models' satisfies EngineFault);
    }
    const probe = newProbe();
    const out: StillFace[] = [];
    for (const face of mesh.detect(image, 0).slice(0, STILL_FACES)) {
      const lm = face.landmarks;
      if (!lm || lm.length < MESH_POINTS) continue;
      const span = eyeSpan(lm, width, height);
      if (span < STILL_MIN_SPAN) continue;
      const pose = headPose(lm, width, height);
      const light = faceLuma(probe, image, lm, width, height);
      const vec = await printer.print(image, lm, width, height);
      if (!vec) continue;
      const clear = span >= CLEAR_SPAN && Math.abs(pose.yaw) <= CLEAR_YAW && Math.abs(pose.pitch - PITCH_REST) <= CLEAR_PITCH && (light < 0 || (light >= 40 && light <= 240));
      out.push({ embedding: Array.from(vec), clear });
    }
    return out;
  } finally {
    closeMesh(mesh);
    printer.release();
  }
}

// ── who is here (People) ────────────────────────────────────────────────────

/** How many faces one look at the room reads at most. */
export const PRESENCE_FACES = 4;

/** One face in one picture: where it is (0..1 across and down the picture) and its face print. */
export interface SeenFace {
  cx: number;
  cy: number;
  print: number[];
}

/**
 * Reads every face (at most four) in single pictures, for "who is here" (services/identityWatch.ts).
 * It is separate from the live engine above, which follows ONE face for Face Lock and is not
 * changed by this: this one opens the mesh in picture mode with room for four faces.
 * It opens no camera and keeps no picture: the caller hands it a canvas and gets numbers back.
 */
export interface PresenceReader {
  /** Load the mesh and the print model. Rejects with an Error whose message is an `EngineFault`. */
  load(): Promise<void>;
  read(image: HTMLCanvasElement, width: number, height: number): Promise<SeenFace[]>;
  dispose(): void;
}

export function createPresenceReader(loadOrt: OrtLoader = defaultOrt): PresenceReader {
  let mesh: FaceMesh | null = null;
  const printer = new Printer(loadOrt);
  let disposed = false;
  return {
    async load() {
      const opened = await openMesh({ mode: 'image', maxFaces: PRESENCE_FACES });
      try {
        await printer.load();
      } catch {
        closeMesh(opened);
        printer.release();
        throw new Error('models' satisfies EngineFault);
      }
      if (disposed) {
        closeMesh(opened);
        printer.release();
        return;
      }
      mesh = opened;
    },

    async read(image, width, height) {
      if (!mesh || !printer.ready || !width || !height) return [];
      const out: SeenFace[] = [];
      let faces;
      try {
        faces = mesh.detect(image, 0).slice(0, PRESENCE_FACES);
      } catch {
        return [];
      }
      for (const face of faces) {
        const lm = face.landmarks;
        // A face too small to read is not a face print worth sending.
        if (!lm || lm.length < MESH_POINTS || eyeSpan(lm, width, height) < STILL_MIN_SPAN) continue;
        let vec: Float32Array | null = null;
        try {
          vec = await printer.print(image, lm, width, height);
        } catch {
          vec = null;
        }
        if (!vec) continue;
        const box = faceBox(lm);
        out.push({ cx: box.cx, cy: box.cy, print: Array.from(vec) });
      }
      return out;
    },

    dispose() {
      disposed = true;
      closeMesh(mesh);
      mesh = null;
      printer.release();
    },
  };
}
