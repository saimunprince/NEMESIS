import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setFaceMeshLoader } from '../../services/face/mesh';
import type { FaceEngine } from '../../services/face/engine';
import { unit, type FaceFrame } from '../../services/face/geometry';
import { LockScreen } from './LockScreen';
import { FaceLockSection } from './FaceLockSection';
import { readStatus } from './logic';
import type { EnrolScan } from './scan';

const LOCKED = { supported: true, enabled: true, locked: true, templateCount: 9, attemptsLeft: 5, maxAttempts: 5, lockoutMs: 0, pinLength: 6 };
const OFF = { supported: true, enabled: false, locked: false, pinLength: 6 };

// A made-up face print and made-up camera readings: no camera, no model, no real face.
const PRINT = unit(Array.from({ length: 128 }, (_, i) => Math.sin(i + 1)));
const face = (over: Partial<FaceFrame> = {}): FaceFrame => ({ present: true, landmarks: [], box: { cx: 0.5, cy: 0.5, w: 0.3, h: 0.4 }, pose: { yaw: 0, pitch: 6, roll: 0 }, eyeL: 0.9, eyeR: 0.9, span: 0.15, luma: 120, ...over });

/** A stand-in face engine: the camera "opens" at once and every reading comes from `script`. */
function fakeEngine(script: (sinceStartMs: number) => FaceFrame = () => face(), options: { cameraFault?: string; loadFault?: string } = {}) {
  const log = { started: 0, stopped: 0, disposed: 0, on: false };
  let t0 = 0;
  const engine: FaceEngine = {
    load: async () => {
      if (options.loadFault) throw new Error(options.loadFault);
    },
    start: async () => {
      if (options.cameraFault) throw Object.assign(new Error('camera'), { kind: options.cameraFault });
      log.started += 1;
      log.on = true;
      t0 = performance.now();
      return { label: 'Test Cam' };
    },
    stop: () => {
      if (log.on) log.stopped += 1;
      log.on = false;
    },
    get cameraOn() {
      return log.on;
    },
    read: (now) => script(now - t0),
    print: async () => PRINT,
    dispose: () => {
      log.disposed += 1;
      log.on = false;
    },
  };
  return { make: () => engine, log };
}

/** Eyes open, shut for a moment at 0.9 s, open again: one blink. */
const blinkOnce = (ms: number) => (ms > 900 && ms < 1030 ? face({ eyeL: 0.05, eyeR: 0.05 }) : face());

beforeEach(() => setFaceMeshLoader(async () => ({ detect: () => [], close() {} })));
afterEach(() => setFaceMeshLoader(null));

describe('lock screen: face unlock', () => {
  it('shows "Camera on", sends face prints after a blink, and the PIN box stays usable', async () => {
    const eng = fakeEngine(blinkOnce);
    const ipc = fakeBridge({ 'facelock:verify-face': { ok: true, score: 0.8, status: { ...LOCKED, locked: false } } });
    const onStatus = vi.fn();
    render(<LockScreen ipc={createIpcClient(ipc.bridge)} status={readStatus(LOCKED)} onStatus={onStatus} engine={eng.make} />);
    await screen.findByText('Camera on · Test Cam');
    expect((screen.getByLabelText('PIN') as HTMLInputElement).disabled).toBe(false);
    await waitFor(() => expect(ipc.invoke).toHaveBeenCalledWith('facelock:verify-face', expect.objectContaining({ purpose: 'unlock' })), { timeout: 5000 });
    const sent = ipc.invoke.mock.calls.find((c) => c[0] === 'facelock:verify-face')![1] as { embeddings: number[][] };
    expect(sent.embeddings.length).toBeGreaterThanOrEqual(3);
    expect(sent.embeddings.length).toBeLessThanOrEqual(8);
    expect(sent.embeddings[0]).toHaveLength(128);
    await waitFor(() => expect(onStatus).toHaveBeenCalledWith({ ...LOCKED, locked: false }));
  }, 10_000);

  it('a face that is not recognised says so and the PIN still unlocks', async () => {
    const user = userEvent.setup();
    const eng = fakeEngine(blinkOnce);
    const ipc = fakeBridge({
      'facelock:verify-face': { ok: false, reason: 'no_match', status: { ...LOCKED, attemptsLeft: 4 } },
      'facelock:verify-pin': { ok: true, status: { ...LOCKED, locked: false } },
    });
    const onStatus = vi.fn();
    render(<LockScreen ipc={createIpcClient(ipc.bridge)} status={readStatus(LOCKED)} onStatus={onStatus} engine={eng.make} />);
    await screen.findByText('Face not recognised.', undefined, { timeout: 5000 });
    expect(onStatus).toHaveBeenCalledWith({ ...LOCKED, attemptsLeft: 4 });
    await user.type(screen.getByLabelText('PIN'), '482913');
    await user.click(screen.getByRole('button', { name: 'Unlock' }));
    await waitFor(() => expect(ipc.invoke).toHaveBeenCalledWith('facelock:verify-pin', { pin: '482913', purpose: 'unlock' }));
  }, 10_000);

  it('"Turn the camera off" stops the camera at once and says "Camera off"', async () => {
    const user = userEvent.setup();
    const eng = fakeEngine();
    const ipc = fakeBridge({});
    render(<LockScreen ipc={createIpcClient(ipc.bridge)} status={readStatus(LOCKED)} onStatus={vi.fn()} engine={eng.make} />);
    await screen.findByText('Camera on · Test Cam');
    await user.click(screen.getByRole('button', { name: 'Turn the camera off' }));
    expect(eng.log.on).toBe(false);
    expect(screen.getByText('Camera off')).toBeTruthy();
    expect(screen.queryByText(/Camera on/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Unlock with my face' })).toBeTruthy();
  });

  it('a blocked camera is explained and the PIN remains', async () => {
    const eng = fakeEngine(undefined, { cameraFault: 'denied' });
    render(<LockScreen ipc={createIpcClient(fakeBridge({}).bridge)} status={readStatus(LOCKED)} onStatus={vi.fn()} engine={eng.make} />);
    await screen.findByText(/Camera access is blocked/);
    expect(screen.getByText('Camera off')).toBeTruthy();
    expect((screen.getByLabelText('PIN') as HTMLInputElement).disabled).toBe(false);
  });

  it('a face reader that fails to load says so plainly, never starts the camera, and the PIN still unlocks', async () => {
    const user = userEvent.setup();
    for (const loadFault of ['models', 'no_mesh']) {
      const eng = fakeEngine(undefined, { loadFault });
      const ipc = fakeBridge({ 'facelock:verify-pin': { ok: true, status: { ...LOCKED, locked: false } } });
      const onStatus = vi.fn();
      const view = render(<LockScreen ipc={createIpcClient(ipc.bridge)} status={readStatus(LOCKED)} onStatus={onStatus} engine={eng.make} />);
      await screen.findByText(loadFault === 'models' ? 'The face reader could not be loaded.' : /cannot read a face yet/);
      expect(eng.log.started).toBe(0);
      expect(screen.getByText('Camera off')).toBeTruthy();
      await user.type(screen.getByLabelText('PIN'), '482913');
      await user.click(screen.getByRole('button', { name: 'Unlock' }));
      await waitFor(() => expect(onStatus).toHaveBeenCalledWith({ ...LOCKED, locked: false }));
      expect(ipc.invoke).not.toHaveBeenCalledWith('facelock:verify-face', expect.anything());
      view.unmount();
    }
  });

  it('a face reader that never finishes loading does not hold the PIN back', async () => {
    const user = userEvent.setup();
    const eng = fakeEngine();
    eng.make().load = () => new Promise<void>(() => {});
    const ipc = fakeBridge({ 'facelock:verify-pin': { ok: true, status: { ...LOCKED, locked: false } } });
    const onStatus = vi.fn();
    render(<LockScreen ipc={createIpcClient(ipc.bridge)} status={readStatus(LOCKED)} onStatus={onStatus} engine={eng.make} />);
    expect(screen.getByText('Loading the face reader from this PC…')).toBeTruthy();
    await user.type(screen.getByLabelText('PIN'), '482913');
    await user.click(screen.getByRole('button', { name: 'Unlock' }));
    await waitFor(() => expect(onStatus).toHaveBeenCalledWith({ ...LOCKED, locked: false }));
    expect(eng.log.started).toBe(0);
  });

  it('unlocking (the lock screen goes away) and hiding the window both turn the camera off', async () => {
    const eng = fakeEngine();
    const view = render(<LockScreen ipc={createIpcClient(fakeBridge({}).bridge)} status={readStatus(LOCKED)} onStatus={vi.fn()} engine={eng.make} />);
    await screen.findByText('Camera on · Test Cam');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      expect(eng.log.on).toBe(false);
      expect(screen.getByText('Camera off')).toBeTruthy();
      hidden.mockReturnValue(false);
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      await screen.findByText('Camera on · Test Cam');
    } finally {
      hidden.mockRestore();
    }
    view.unmount();
    expect(eng.log.on).toBe(false);
    expect(eng.log.disposed).toBe(1);
  });

  it('a request the main process could not handle is not called "not recognised": it just looks again', async () => {
    const eng = fakeEngine(blinkOnce);
    const ipc = fakeBridge({ 'facelock:verify-face': { ok: false, reason: 'error', status: LOCKED } });
    render(<LockScreen ipc={createIpcClient(ipc.bridge)} status={readStatus(LOCKED)} onStatus={vi.fn()} engine={eng.make} />);
    await waitFor(() => expect(ipc.invoke).toHaveBeenCalledWith('facelock:verify-face', expect.anything()), { timeout: 5000 });
    await screen.findByText(/Look at the camera|Hold still|Blink once/);
    expect(screen.queryByText('Face not recognised.')).toBeNull();
  }, 10_000);

  it('during a lockout the camera is not started', async () => {
    const eng = fakeEngine();
    render(<LockScreen ipc={createIpcClient(fakeBridge({}).bridge)} status={readStatus({ ...LOCKED, attemptsLeft: 0, lockoutMs: 60_000 })} onStatus={vi.fn()} engine={eng.make} />);
    await screen.findByText('Too many wrong tries. Wait 1 minute.');
    expect(eng.log.started).toBe(0);
    expect(screen.queryByRole('button', { name: 'Unlock with my face' })).toBeNull();
  });

  it('where this interface cannot read a face there is no camera at all: PIN only', () => {
    setFaceMeshLoader(null);
    const eng = fakeEngine();
    render(<LockScreen ipc={createIpcClient(fakeBridge({}).bridge)} status={readStatus(LOCKED)} onStatus={vi.fn()} engine={eng.make} />);
    expect(screen.getByText('Face unlock is not in this interface yet. Use your PIN.')).toBeTruthy();
    expect(screen.queryByText(/Camera/)).toBeNull();
    expect(eng.log.started).toBe(0);
  });
});

/** A set-up scan that is complete on its first reading (the real one is tested in scan.test.ts). */
const instantScan = () => {
  const templates = Array.from({ length: 4 }, () => Array.from(PRINT));
  const scan = { phase: 'search', hint: '', mapped: 0, blinked: false, pointing: -1, frame() { scan.phase = 'ready'; }, templates: () => (scan.phase === 'ready' ? templates : []), reset() { scan.phase = 'search'; } };
  return scan as unknown as EnrolScan;
};

describe('face lock set-up', () => {
  it('no scan button where this interface cannot read a face', async () => {
    setFaceMeshLoader(null);
    render(<FaceLockSection ipc={createIpcClient(fakeBridge({ 'facelock:status': OFF }).bridge)} />);
    await screen.findByText(/the face reader is not available right now/);
    expect(screen.queryByRole('button', { name: 'Set up Face Lock' })).toBeNull();
  });

  it('says what is stored and where before the camera turns on; "Not now" never starts it', async () => {
    const user = userEvent.setup();
    const eng = fakeEngine();
    render(<FaceLockSection ipc={createIpcClient(fakeBridge({ 'facelock:status': OFF }).bridge)} engine={eng.make} scan={instantScan} />);
    await user.click(await screen.findByRole('button', { name: 'Set up Face Lock' }));
    expect(screen.getByText(/No photo or video is kept/)).toBeTruthy();
    expect(screen.getByText(/saved in one file on this PC/)).toBeTruthy();
    expect(screen.getByText(/Turn off\. That deletes the face prints and the PIN/)).toBeTruthy();
    expect(eng.log.started).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    expect(eng.log.started).toBe(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('scan, PIN twice, then the face prints and PIN go to the main process once; camera is off by then', async () => {
    const user = userEvent.setup();
    const eng = fakeEngine();
    const ipc = fakeBridge({ 'facelock:status': OFF, 'facelock:enroll': { ok: true, status: { ...LOCKED, locked: false, templateCount: 4 } } });
    render(<FaceLockSection ipc={createIpcClient(ipc.bridge)} engine={eng.make} scan={instantScan} />);
    await user.click(await screen.findByRole('button', { name: 'Set up Face Lock' }));
    await user.click(screen.getByRole('button', { name: 'Turn on the camera and start' }));
    await screen.findByText(/Scan complete; the camera is off/);
    expect(eng.log.on).toBe(false);
    await user.type(screen.getByLabelText('New PIN (6 digits)'), '730185');
    await user.type(screen.getByLabelText('New PIN again'), '730185');
    expect(document.body.textContent).not.toContain('730185');
    await user.click(screen.getByRole('button', { name: 'Save and turn on Face Lock' }));
    await screen.findByText(/Face Lock is on\./);
    const calls = ipc.invoke.mock.calls.filter((c) => c[0] === 'facelock:enroll');
    expect(calls).toHaveLength(1);
    const sent = calls[0][1] as { templates: number[][]; pin: string; ticket?: string };
    expect(sent.pin).toBe('730185');
    expect(sent.templates).toHaveLength(4);
    expect(sent.ticket).toBeUndefined();
    expect(ipc.invoke).not.toHaveBeenCalledWith('facelock:verify-pin', expect.anything());
    // The section now shows it as on.
    await screen.findByText('On · 4 face scans saved');
  });

  it('re-scan asks for the current PIN and saves with the pass it gives', async () => {
    const user = userEvent.setup();
    const eng = fakeEngine();
    const on = { ...LOCKED, locked: false };
    const ipc = fakeBridge({ 'facelock:status': on, 'facelock:verify-pin': { ok: true, ticket: 'tk9', status: on }, 'facelock:enroll': { ok: true, status: on } });
    render(<FaceLockSection ipc={createIpcClient(ipc.bridge)} engine={eng.make} scan={instantScan} />);
    await user.click(await screen.findByRole('button', { name: 'Re-scan face' }));
    expect(screen.getByText(/replaces the saved face prints and the PIN/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Turn on the camera and start' }));
    await user.type(await screen.findByLabelText('Current PIN'), '482913');
    await user.type(screen.getByLabelText('New PIN (6 digits)'), '730185');
    await user.type(screen.getByLabelText('New PIN again'), '730185');
    await user.click(screen.getByRole('button', { name: 'Save and turn on Face Lock' }));
    await screen.findByText('Your new face scan and PIN are saved.');
    expect(ipc.invoke).toHaveBeenCalledWith('facelock:verify-pin', { pin: '482913', purpose: 'manage' });
    expect(ipc.invoke).toHaveBeenCalledWith('facelock:enroll', expect.objectContaining({ pin: '730185', ticket: 'tk9' }));
  });

  it('re-scan with a wrong current PIN saves nothing', async () => {
    const user = userEvent.setup();
    const on = { ...LOCKED, locked: false };
    const ipc = fakeBridge({ 'facelock:status': on, 'facelock:verify-pin': { ok: false, reason: 'wrong_pin', status: { ...on, attemptsLeft: 4 } } });
    render(<FaceLockSection ipc={createIpcClient(ipc.bridge)} engine={fakeEngine().make} scan={instantScan} />);
    await user.click(await screen.findByRole('button', { name: 'Re-scan face' }));
    await user.click(screen.getByRole('button', { name: 'Turn on the camera and start' }));
    await user.type(await screen.findByLabelText('Current PIN'), '111222');
    await user.type(screen.getByLabelText('New PIN (6 digits)'), '730185');
    await user.type(screen.getByLabelText('New PIN again'), '730185');
    await user.click(screen.getByRole('button', { name: 'Save and turn on Face Lock' }));
    await screen.findByText('That PIN is not right.');
    expect(screen.getByText('4 tries left before a wait.')).toBeTruthy();
    expect(ipc.invoke).not.toHaveBeenCalledWith('facelock:enroll', expect.anything());
  });

  it('a save the main process refuses drops the scan and offers to scan again', async () => {
    const user = userEvent.setup();
    const ipc = fakeBridge({ 'facelock:status': OFF, 'facelock:enroll': { ok: false, reason: 'incoherent' } });
    render(<FaceLockSection ipc={createIpcClient(ipc.bridge)} engine={fakeEngine().make} scan={instantScan} />);
    await user.click(await screen.findByRole('button', { name: 'Set up Face Lock' }));
    await user.click(screen.getByRole('button', { name: 'Turn on the camera and start' }));
    await user.type(await screen.findByLabelText('New PIN (6 digits)'), '730185');
    await user.type(screen.getByLabelText('New PIN again'), '730185');
    await user.click(screen.getByRole('button', { name: 'Save and turn on Face Lock' }));
    await screen.findByText(/did not look like one person\. Nothing was saved/);
    expect(screen.getByRole('button', { name: 'Scan again' })).toBeTruthy();
  });

  it('the camera choice is kept under the classic key', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'a', label: 'HD Webcam' }, { kind: 'videoinput', deviceId: 'b', label: 'Iriun Webcam' }] } });
    render(<FaceLockSection ipc={createIpcClient(fakeBridge({ 'facelock:status': OFF }).bridge)} />);
    const select = (await screen.findByLabelText('Camera for Face Lock')) as HTMLSelectElement;
    await screen.findByRole('option', { name: 'Iriun Webcam (virtual)' });
    await user.selectOptions(select, 'b');
    expect(JSON.parse(localStorage.getItem('jarvis_face_lock_camera_device')!)).toEqual({ id: 'b', label: 'Iriun Webcam' });
    await user.selectOptions(select, '');
    expect(localStorage.getItem('jarvis_face_lock_camera_device')).toBeNull();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
  });
});
