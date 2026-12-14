import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { HAND_MODEL_URL, HAND_WASM_URL, TrackerError, type HandTracker, type OnHand } from './tracker';

/**
 * The real hand tracker: this PC's camera and MediaPipe "Tasks Vision" HandLandmarker (the library
 * the face scan already uses). The picture never leaves this window: only the 21 points of the
 * hand are handed on.
 */

type Delegate = 'GPU' | 'CPU';

async function landmarker(delegate: Delegate): Promise<HandLandmarker> {
  const files = await FilesetResolver.forVisionTasks(HAND_WASM_URL);
  return HandLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate },
    runningMode: 'VIDEO',
    numHands: 1,
  });
}

type FrameVideo = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };

export async function startHandTracker(onHand: OnHand): Promise<HandTracker> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } } });
  } catch {
    throw new TrackerError('camera');
  }
  const stopCamera = () => stream.getTracks().forEach((track) => track.stop());

  const video = document.createElement('video') as FrameVideo;
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  let lm: HandLandmarker;
  let delegate: Delegate = 'GPU';
  try {
    await video.play();
    try {
      lm = await landmarker('GPU');
    } catch {
      delegate = 'CPU';
      lm = await landmarker('CPU');
    }
  } catch (err) {
    stopCamera();
    throw err instanceof TrackerError ? err : new TrackerError('tracker');
  }

  let closed = false;
  let lastTime = -1;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const frame = () => {
    if (closed) return;
    // The same camera frame is never read twice.
    if (video.readyState >= 2 && video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      const began = performance.now();
      try {
        const hand = lm.detectForVideo(video, began).landmarks?.[0];
        onHand(hand && hand.length >= 21 ? hand.map((p) => ({ x: p.x, y: p.y })) : null, performance.now() - began);
      } catch {
        onHand(null, 0);
      }
    }
    next();
  };
  const next = () => {
    if (closed) return;
    if (typeof video.requestVideoFrameCallback === 'function') video.requestVideoFrameCallback(frame);
    else timer = setTimeout(frame, 33);
  };
  next();

  return {
    delegate,
    camAspect: video.videoWidth > 0 && video.videoHeight > 0 ? video.videoWidth / video.videoHeight : 4 / 3,
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      stopCamera();
      video.srcObject = null;
      try {
        lm.close();
      } catch {
        /* already gone */
      }
    },
  };
}
