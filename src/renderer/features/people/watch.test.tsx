import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge, fakeRtc } from '../../test/fakes';
import { cameraUses, resetCameraForTests } from '../../services/camera';
import { setFaceMeshLoader } from '../../services/face/mesh';
import type { FaceEngine, PresenceReader, SeenFace } from '../../services/face/engine';
import { unit, type FaceFrame } from '../../services/face/geometry';
import { createIdentityWatch, createSampler, groupFaces, resetWatchSettingsForTests, saveWatchSettings, watchEvery, watchSettings, WATCH_EVERY_CHOICES, type Look, type Sampler, type WatchInput } from '../../services/identityWatch';
import { look } from '../../services/appControl';
import type { EnrolScan } from '../facelock/scan';
import { EnrolDialog } from '../facelock/EnrolDialog';
import { SettingsView } from '../settings/SettingsView';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { App } from '../../app/App';
import { FaceEnrolDialog } from './FaceEnrolDialog';

/**
 * The page side of the camera watch and the face scan: no camera, no model, no real face. The
 * camera is a stand-in `navigator.mediaDevices`; the face reader and the scan are made up.
 */

const PRINT = Array.from(unit(Array.from({ length: 128 }, (_, i) => Math.sin(i + 1))));
const ALL: WatchInput = { enabled: true, biometrics: true, camera: true, locked: false, everySec: 20 };
const FACE = [[PRINT, PRINT, PRINT]];
const called = (ipc: { invoke: { mock: { calls: unknown[][] } } }, channel: string) => ipc.invoke.mock.calls.filter((c) => c[0] === channel).map((c) => c[1]);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setFaceMeshLoader(null);
  resetCameraForTests();
  localStorage.clear();
  resetWatchSettingsForTests();
});

// ── a stand-in camera ───────────────────────────────────────────────────────

function fakeCamera() {
  const log = { opened: 0, stopped: 0 };
  const getUserMedia = vi.fn(async () => {
    log.opened += 1;
    const track = { label: 'Test Cam', stop: () => void (log.stopped += 1) };
    return { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, enumerateDevices: async () => [] } });
  return log;
}

/** A face reader whose loading the test finishes, and whose readings the test gives. */
function fakeReader(readings: SeenFace[][] = []) {
  const log = { disposed: 0, reads: 0 };
  let finish: () => void = () => {};
  const reader: PresenceReader = {
    load: () => new Promise<void>((resolve) => (finish = resolve)),
    read: async () => readings[log.reads++] ?? [],
    dispose: () => void (log.disposed += 1),
  };
  return { reader, log, loaded: () => finish() };
}

/** A wait the test ends by hand (the camera's warm-up and the gaps between pictures). */
function handWait() {
  const waits: (() => void)[] = [];
  return { wait: () => new Promise<void>((resolve) => waits.push(resolve)), waits, next: () => waits.shift()?.() };
}

/** The main process's own face matching and fusion (electron/services/identity), as they are. */
interface Verdict { verdict: string; profileId: string | null; reason: string }
interface MainSide {
  createFusion: (o: { hasFace: (id: string) => boolean }) => {
    prove: (id: string, method: string) => void;
    observeFace: (verdicts: Verdict[]) => void;
    snapshot: (channel: 'typed' | 'voice') => { state: string; profileId: string | null; authenticated: boolean; faceCount: number };
  };
  match: { identify: (probes: number[][], people: { id: string; templates: number[][] }[], lines: unknown) => Verdict; DEFAULTS: { face: unknown } };
}
async function mainSide(): Promise<MainSide> {
  // A file: address of the repo's own folder (this file's own address, cut at src/renderer).
  const here = String(import.meta.url);
  const dir = `${here.slice(0, here.lastIndexOf('/src/renderer/'))}/electron/services/identity/`;
  const load = (name: string): Promise<{ default?: unknown } & Record<string, unknown>> => import(/* @vite-ignore */ `${dir}${name}`);
  const [fusion, match] = await Promise.all([load('fusion.js'), load('match.js')]);
  const pick = (m: { default?: unknown } & Record<string, unknown>) => (m.default ?? m) as Record<string, unknown>;
  return { createFusion: pick(fusion).createFusion as MainSide['createFusion'], match: pick(match) as unknown as MainSide['match'] };
}

const settle = () => act(async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
});

describe('a look lets the camera go as soon as it is not wanted (W1)', () => {
  beforeEach(() => {
    setFaceMeshLoader(async () => ({ detect: () => [], close() {} }));
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  });

  it('released while the face reader loads: the camera never turns on and the reader is let go', async () => {
    const cam = fakeCamera();
    const r = fakeReader();
    const sampler = createSampler({ makeReader: () => r.reader });
    const done = sampler.sample();
    await settle();
    sampler.release();
    expect(r.log.disposed).toBe(1);
    r.loaded();
    expect(await done).toBe('unclear');
    expect(cam.opened).toBe(0);
    expect(cameraUses()).toEqual([]);
  });

  it('no longer wanted when the reader has loaded: the camera never turns on', async () => {
    const cam = fakeCamera();
    const r = fakeReader();
    let wanted = true;
    const sampler = createSampler({ makeReader: () => r.reader });
    const done = sampler.sample(() => wanted);
    await settle();
    wanted = false;
    r.loaded();
    expect(await done).toBe('unclear');
    expect(cam.opened).toBe(0);
  });

  it('released while the camera warms up: the camera goes off at once, not at the end of the look', async () => {
    const cam = fakeCamera();
    const r = fakeReader();
    const w = handWait();
    const sampler = createSampler({ makeReader: () => r.reader, wait: w.wait });
    const done = sampler.sample();
    r.loaded();
    await settle();
    expect(cam.opened).toBe(1);
    expect(cameraUses()).toEqual(['identity']);
    expect(w.waits).toHaveLength(1);
    sampler.release();
    // Off now, with the warm-up still waiting.
    expect(cam.stopped).toBe(1);
    expect(cameraUses()).toEqual([]);
    w.next();
    expect(await done).toBe('unclear');
    expect(r.log.reads).toBe(0);
    expect(cam.stopped).toBe(1);
  });

  it('no longer wanted between two pictures: no more pictures are read and the camera goes off', async () => {
    const cam = fakeCamera();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {}, clearRect() {} } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(640);
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(480);
    const face = { cx: 0.5, cy: 0.5, print: PRINT };
    const r = fakeReader([[face], [face], [face]]);
    const w = handWait();
    let wanted = true;
    const sampler = createSampler({ makeReader: () => r.reader, wait: w.wait });
    const done = sampler.sample(() => wanted);
    r.loaded();
    await settle();
    w.next(); // warm-up over: the first picture is read
    await settle();
    expect(r.log.reads).toBe(1);
    wanted = false;
    w.next(); // the gap before the second picture
    expect(await done).toBe('unclear');
    expect(r.log.reads).toBe(1);
    expect(cam.stopped).toBe(1);
    expect(cameraUses()).toEqual([]);
  });

  it('a whole look: three pictures, the camera off before the answer; a face in one picture only is sent with its one print (W9)', async () => {
    const cam = fakeCamera();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {}, clearRect() {} } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(640);
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(480);
    const owner = { cx: 0.3, cy: 0.5, print: PRINT };
    const guest = { cx: 0.8, cy: 0.5, print: PRINT.map((v) => -v) };
    const run = async (readings: SeenFace[][]) => {
      const r = fakeReader(readings);
      const sampler = createSampler({ makeReader: () => r.reader, wait: async () => {} });
      const done = sampler.sample();
      r.loaded();
      return done;
    };
    expect(await run([[owner], [owner], [owner]])).toEqual([[PRINT, PRINT, PRINT]]);
    expect(await run([[owner], [owner, guest], [owner]])).toEqual([[PRINT, PRINT, PRINT], [guest.print]]);
    expect(await run([[], [guest], []])).toBe('unclear');
    expect(await run([[], [], []])).toEqual([]);
    expect(cam.opened).toBe(4);
    expect(cam.stopped).toBe(4);
    expect(cameraUses()).toEqual([]);
  });
});

describe('the watch (W1, W3, the 2 s pace)', () => {
  beforeEach(() => vi.useFakeTimers());

  function watchSetup(lookFn: () => Look | Promise<Look> = () => FACE, opts: { minGapMs?: number } = {}) {
    const ipc = fakeBridge({ 'identity:observe-faces': { ok: true }, 'identity:camera-off': { ok: true } });
    const sampler: Sampler & { looks: number; released: number; wanted: (() => boolean)[] } = {
      looks: 0,
      released: 0,
      wanted: [],
      sample: async (wanted) => {
        sampler.looks += 1;
        sampler.wanted.push(wanted ?? (() => true));
        return lookFn();
      },
      release: () => {
        sampler.released += 1;
      },
    };
    const watch = createIdentityWatch({ ipc: createIpcClient(ipc.bridge), sampler, minGapMs: opts.minGapMs ?? 0 });
    return { ...ipc, sampler, watch };
  }

  it('nobody to recognise by face (faceReady false or 0): no look at all; somebody: it looks (W3)', async () => {
    for (const faceReady of [false, 0] as const) {
      const w = watchSetup();
      w.watch.update({ ...ALL, faceReady });
      await vi.advanceTimersByTimeAsync(65_000);
      expect({ faceReady, looks: w.sampler.looks, calls: w.invoke.mock.calls.length }).toEqual({ faceReady, looks: 0, calls: 0 });
      w.watch.dispose();
    }
    const w = watchSetup();
    w.watch.update({ ...ALL, faceReady: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(w.sampler.looks).toBe(1);
    // The last enrolled face withdrawn: the camera is off for the main process too.
    w.watch.update({ ...ALL, faceReady: false });
    expect(called(w, 'identity:camera-off')).toHaveLength(1);
    expect(w.sampler.released).toBe(1);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(w.sampler.looks).toBe(1);
    w.watch.dispose();
  });

  it('a look under way is told at once that it is not wanted when the watch stops', async () => {
    let finish: (look: Look) => void = () => {};
    const w = watchSetup(() => new Promise<Look>((resolve) => (finish = resolve)));
    w.watch.update(ALL);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.sampler.wanted[0]()).toBe(true);
    w.watch.update({ ...ALL, locked: true });
    expect(w.sampler.wanted[0]()).toBe(false);
    expect(w.sampler.released).toBe(1);
    finish(FACE);
    await vi.advanceTimersByTimeAsync(0);
    expect(called(w, 'identity:observe-faces')).toHaveLength(0);
  });

  it('unlocked while the look of before is still ending: the new look starts as soon as that one ends, not at the next tick', async () => {
    const finishes: ((look: Look) => void)[] = [];
    const w = watchSetup(() => new Promise<Look>((resolve) => finishes.push(resolve)));
    w.watch.update(ALL);
    await vi.advanceTimersByTimeAsync(0);
    w.watch.update({ ...ALL, locked: true });
    w.watch.update(ALL);
    await vi.advanceTimersByTimeAsync(0);
    // Never two looks at once.
    expect(w.sampler.looks).toBe(1);
    finishes[0]('unclear');
    await vi.advanceTimersByTimeAsync(0);
    expect(w.sampler.looks).toBe(2);
    expect(w.sampler.wanted[1]()).toBe(true);
    finishes[1](FACE);
    await vi.advanceTimersByTimeAsync(0);
    expect(called(w, 'identity:observe-faces')).toEqual([{ faces: FACE }]);
    w.watch.dispose();
  });

  it('the app shell going away while it looks tells main the camera is off; a watch that was off says nothing', async () => {
    const w = watchSetup();
    w.watch.update(ALL);
    await vi.advanceTimersByTimeAsync(0);
    expect(called(w, 'identity:observe-faces')).toHaveLength(1);
    w.watch.dispose();
    expect(w.sampler.released).toBe(1);
    expect(called(w, 'identity:camera-off')).toHaveLength(1);
    w.watch.dispose();
    expect(called(w, 'identity:camera-off')).toHaveLength(1);
    const off = watchSetup();
    off.watch.update({ ...ALL, camera: false });
    off.watch.dispose();
    expect(off.invoke).not.toHaveBeenCalled();
  });

  it('sends nothing faster than once every 2 s: a result ready sooner waits, and a newer one replaces it', async () => {
    const w = watchSetup();
    w.watch.update(ALL);
    await vi.advanceTimersByTimeAsync(0);
    expect(called(w, 'identity:observe-faces')).toHaveLength(1);
    // Two more looks within the 2 s (focus): only the newest is sent, at 2 s.
    await vi.advanceTimersByTimeAsync(500);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(500);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(w.sampler.looks).toBe(3);
    expect(called(w, 'identity:observe-faces')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(called(w, 'identity:observe-faces')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(called(w, 'identity:observe-faces')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(called(w, 'identity:observe-faces')).toHaveLength(2);
    // A result waiting when the watch stops is dropped.
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(called(w, 'identity:observe-faces')).toHaveLength(3);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    w.watch.update({ ...ALL, camera: false });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(called(w, 'identity:observe-faces')).toHaveLength(3);
    expect(called(w, 'identity:camera-off')).toHaveLength(1);
  });
});

describe('the look interval (W5)', () => {
  it('offers 10, 15 and 20 s; an older stored 60 or 30 is the default', () => {
    expect([...WATCH_EVERY_CHOICES]).toEqual([10, 15, 20]);
    expect([10, 15, 20, 30, 60, 'x'].map(watchEvery)).toEqual([10, 15, 20, 20, 20, 20]);
    localStorage.setItem('jarvis_identity_camera_every', '60');
    resetWatchSettingsForTests();
    expect(watchSettings().everySec).toBe(20);
    saveWatchSettings({ everySec: 60 });
    expect(watchSettings().everySec).toBe(20);
  });

  it('a face read in only one picture is sent as a face of one print; the look is unclear only when no face was read twice (W9)', () => {
    const p = (n: number) => [n];
    const at = (cx: number, n: number) => ({ cx, cy: 0.5, print: p(n) });
    expect(groupFaces([[at(0.3, 1)], [at(0.3, 2), at(0.8, 9)], [at(0.3, 3)]])).toEqual({ faces: [[[1], [2], [3]], [[9]]], unclear: false });
    expect(groupFaces([[at(0.3, 1)], [at(0.3, 2)], [at(0.3, 3)]])).toEqual({ faces: [[[1], [2], [3]]], unclear: false });
    // Only flickers: neither nobody nor anybody.
    expect(groupFaces([[at(0.3, 1)], [], [at(0.8, 9)]])).toEqual({ faces: [[[1]], [[9]]], unclear: true });
    expect(groupFaces([[], [], []])).toEqual({ faces: [], unclear: false });
    // Cut to PRESENCE_FACES: the faces read twice or more come first.
    const many = groupFaces([[at(0.05, 1), at(0.25, 2), at(0.45, 3), at(0.65, 4)], [at(0.05, 5), at(0.85, 6)], [at(0.05, 7), at(0.85, 8)]]);
    expect(many.faces).toEqual([[[1], [5], [7]], [[6], [8]], [[2]], [[3]]]);
  });

  it('a stranger at the screen ends the proof of someone who left, even with a face flickering at the edge (D3, through main’s own matching)', async () => {
    const { createFusion, match } = await mainSide();
    const owner = Array.from(unit(Array.from({ length: 128 }, (_, i) => Math.sin(i + 1))));
    const stranger = Array.from(unit(Array.from({ length: 128 }, (_, i) => Math.cos(i * 3 + 2))));
    const ghost = Array.from(unit(Array.from({ length: 128 }, (_, i) => Math.sin(i * 7 + 5))));
    const people = [{ id: 'owner', templates: [owner, owner, owner] }];
    const fusion = createFusion({ hasFace: (id: string) => id === 'owner' });
    fusion.prove('owner', 'pin');
    expect(fusion.snapshot('typed').authenticated).toBe(true);
    // The owner walked away; a stranger in all three pictures, something at the edge in one.
    const { faces, unclear } = groupFaces([[{ cx: 0.5, cy: 0.5, print: stranger }], [{ cx: 0.5, cy: 0.5, print: stranger }, { cx: 0.95, cy: 0.1, print: ghost }], [{ cx: 0.5, cy: 0.5, print: stranger }]]);
    expect(unclear).toBe(false);
    const verdicts = faces.map((probes) => match.identify(probes, people, match.DEFAULTS.face));
    // One print never names anybody in main.
    expect(verdicts.map((v: { verdict: string }) => v.verdict)).toEqual(['unknown', 'unknown']);
    expect(verdicts[1].reason).toBe('bad_input');
    fusion.observeFace(verdicts);
    const typed = fusion.snapshot('typed');
    expect({ authenticated: typed.authenticated, profileId: typed.profileId }).toEqual({ authenticated: false, profileId: null });
  });

  it('the owner seen clearly with a flicker beside: the proof stays, and the typed side is not "the one face at the screen" (PAGE-17)', async () => {
    const { createFusion, match } = await mainSide();
    const owner = Array.from(unit(Array.from({ length: 128 }, (_, i) => Math.sin(i + 1))));
    const ghost = Array.from(unit(Array.from({ length: 128 }, (_, i) => Math.sin(i * 7 + 5))));
    const people = [{ id: 'owner', templates: [owner, owner, owner] }];
    const fusion = createFusion({ hasFace: (id: string) => id === 'owner' });
    const { faces } = groupFaces([[{ cx: 0.5, cy: 0.5, print: owner }], [{ cx: 0.5, cy: 0.5, print: owner }, { cx: 0.95, cy: 0.1, print: ghost }], [{ cx: 0.5, cy: 0.5, print: owner }]]);
    fusion.observeFace(faces.map((probes) => match.identify(probes, people, match.DEFAULTS.face)));
    // Without a proof: two faces, so nobody is taken for the person at the keyboard by face.
    expect(fusion.snapshot('typed')).toMatchObject({ state: 'ambiguous', profileId: null, faceCount: 2 });
    fusion.prove('owner', 'pin');
    fusion.observeFace(faces.map((probes) => match.identify(probes, people, match.DEFAULTS.face)));
    expect(fusion.snapshot('typed').authenticated).toBe(true);
  });
});

// ── the face scan ───────────────────────────────────────────────────────────

const frame = (): FaceFrame => ({ present: true, landmarks: [], box: { cx: 0.5, cy: 0.5, w: 0.3, h: 0.4 }, pose: { yaw: 0, pitch: 6, roll: 0 }, eyeL: 0.9, eyeR: 0.9, span: 0.15, luma: 120 });

function fakeEngine() {
  const log = { started: 0, on: false };
  const engine: FaceEngine = {
    load: async () => {},
    start: async () => {
      log.started += 1;
      log.on = true;
      return { label: 'Test Cam' };
    },
    stop: () => void (log.on = false),
    get cameraOn() {
      return log.on;
    },
    read: () => frame(),
    print: async () => Float32Array.from(PRINT),
    dispose: () => void (log.on = false),
  };
  return { make: () => engine, log };
}

/** A scan that never ends by itself: the camera stays on until the dialog goes. */
const endlessScan = () => ({ phase: 'search', hint: '', mapped: 0, blinked: false, pointing: -1, frame() {}, templates: () => [], reset() {} }) as unknown as EnrolScan;
const instantScan = () => {
  const templates = Array.from({ length: 5 }, () => [...PRINT]);
  const scan = { phase: 'search', hint: '', mapped: 0, blinked: false, pointing: -1, frame() { scan.phase = 'ready'; }, templates: () => (scan.phase === 'ready' ? templates : []), reset() { scan.phase = 'search'; } };
  return scan as unknown as EnrolScan;
};

const PROVEN = { supported: true, available: true, enabled: true, hasOwner: true, biometrics: true, state: { state: 'authenticated', authenticated: true, profileId: 'p1', role: 'owner', name: 'Rahim' } };
const NOT_PROVEN = { ...PROVEN, state: { state: 'recognized', authenticated: false, profileId: 'p1', role: 'owner', name: 'Rahim' } };

function scanSetup(answers: Record<string, unknown>, scan: () => EnrolScan = instantScan) {
  const ipc = fakeBridge(answers);
  const eng = fakeEngine();
  const onNeedProof = vi.fn();
  const onClose = vi.fn();
  render(<FaceEnrolDialog ipc={createIpcClient(ipc.bridge)} profileId="p2" name="Mitu" replaces={false} onNeedProof={onNeedProof} onSaved={() => {}} onClose={onClose} engine={eng.make} scan={scan} />);
  return { ...ipc, eng, onNeedProof, onClose, user: userEvent.setup() };
}

describe('a person’s face scan', () => {
  beforeEach(() => setFaceMeshLoader(async () => ({ detect: () => [], close() {} })));

  it('without a live proof it does not start: the camera stays off and the proof form is asked for (W6)', async () => {
    const s = scanSetup({ 'identity:status': NOT_PROVEN });
    await s.user.click(screen.getByRole('button', { name: 'Turn on the camera and start' }));
    await waitFor(() => expect(s.onClose).toHaveBeenCalled());
    expect(s.onNeedProof).toHaveBeenCalledTimes(1);
    expect(s.eng.log.started).toBe(0);
    expect(called(s, 'identity:face-enroll')).toHaveLength(0);
  });

  it('with a live proof it scans; refused for want of a proof afterwards, it offers no second scan that would be refused too (W6)', async () => {
    const s = scanSetup({ 'identity:status': PROVEN, 'identity:face-enroll': { ok: false, reason: 'prove_first' } });
    await s.user.click(screen.getByRole('button', { name: 'Turn on the camera and start' }));
    await screen.findByText(/Prove it is you first/);
    expect(s.eng.log.started).toBe(1);
    expect(s.onNeedProof).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Scan again' })).toBeNull();
  });

  it('another refusal still offers to scan again', async () => {
    const s = scanSetup({ 'identity:status': PROVEN, 'identity:face-enroll': { ok: false, reason: 'already_enrolled' } });
    await s.user.click(screen.getByRole('button', { name: 'Turn on the camera and start' }));
    await screen.findByRole('button', { name: 'Scan again' });
    expect(s.onNeedProof).not.toHaveBeenCalled();
  });

  it('Jarvis locking closes it while the camera is on (W2)', async () => {
    const s = scanSetup({ 'identity:status': PROVEN }, endlessScan);
    await s.user.click(screen.getByRole('button', { name: 'Turn on the camera and start' }));
    await waitFor(() => expect(s.eng.log.on).toBe(true));
    act(() => s.emit('facelock:event', { type: 'locked', status: { locked: true } }));
    expect(s.onClose).toHaveBeenCalledTimes(1);
  });

  it('Face Lock’s own set-up closes when Jarvis locks (W2)', () => {
    const ipc = fakeBridge({});
    const onClose = vi.fn();
    render(<EnrolDialog ipc={createIpcClient(ipc.bridge)} pinLength={6} rescan={false} onStatus={() => {}} onClose={onClose} engine={fakeEngine().make} scan={endlessScan} />);
    act(() => ipc.emit('facelock:event', { type: 'changed', status: { locked: false } }));
    expect(onClose).not.toHaveBeenCalled();
    act(() => ipc.emit('facelock:event', { type: 'locked', status: { locked: true } }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// ── Settings: the lock, and asking for a section again ──────────────────────

describe('Settings', () => {
  it('asked for a section again goes there, also when the user moved to another one since (W7)', async () => {
    const ipc = createIpcClient(fakeBridge({}).bridge);
    const props = { ipc, open: true, onClose: () => {}, speakReplies: false, onSpeakReplies: () => {}, conversationLive: false };
    const view = render(<SettingsView {...props} initialSection="about" sectionAsk={1} />);
    const current = () => document.querySelector('.nx-settings-tab[aria-current="page"]')?.getAttribute('data-section');
    expect(current()).toBe('about');
    await userEvent.setup().click(document.querySelector<HTMLElement>('.nx-settings-tab[data-section="notify"]')!);
    expect(current()).toBe('notify');
    // The same section asked for again (the chip, show_screen) while Settings is open.
    view.rerender(<SettingsView {...props} initialSection="about" sectionAsk={2} />);
    expect(current()).toBe('about');
  });

  function world(answers: Record<string, unknown> = {}) {
    const fake = fakeBridge({ 'facelock:status': { supported: true, enabled: true, locked: false }, 'load-user-profile': { name: 'Sam' }, ...answers });
    const ipc = createIpcClient(fake.bridge);
    const rtc = fakeRtc();
    const wrapper = ({ children }: { children: ReactNode }) => <SessionDepsContext.Provider value={{ ipc, createClient: rtc.factory }}>{children}</SessionDepsContext.Provider>;
    return { ...fake, wrapper };
  }

  it('locking Jarvis closes Settings, with whatever scan was open in it (W2)', async () => {
    const w = world();
    const user = userEvent.setup();
    render(<App />, { wrapper: w.wrapper });
    const open = await screen.findAllByRole('button', { name: 'Settings' });
    await user.click(open[0]);
    await waitFor(() => expect(document.querySelector('.nx-settings-nav')).not.toBeNull());
    act(() => w.emit('facelock:event', { type: 'locked', status: { supported: true, enabled: true, locked: true } }));
    await waitFor(() => expect(document.querySelector('.nx-settings-nav')).toBeNull());
  });
});

// ── Jarvis working the People dialogs (W4) ──────────────────────────────────

describe('a dialog opened from a Settings section', () => {
  const screenWith = (section: string, dialog: string) => {
    document.body.innerHTML = `
      <div class="nx-app">
        <div class="nx-settings" role="dialog" aria-modal="true" aria-labelledby="st">
          <h2 id="st">Settings</h2>
          <nav class="nx-settings-nav" aria-label="Sections">
            <button class="nx-settings-tab" data-section="people" ${section === 'people' ? 'aria-current="page"' : ''}>People</button>
            <button class="nx-settings-tab" data-section="interface" ${section === 'interface' ? 'aria-current="page"' : ''}>Interface</button>
          </nav>
        </div>
        <div class="nx-dlg-layer"><div class="nx-dlg" role="dialog" aria-modal="true" aria-labelledby="dt"><h2 id="dt">Scan a face: Mitu</h2>${dialog}</div></div>
      </div>`;
  };

  it('keeps that section’s rule: from People every button asks first, from an open section it does not', () => {
    screenWith('people', '<button>Not now</button><button>Turn on the camera and start</button>');
    const asked = look(document);
    expect(asked.title).toBe('Scan a face: Mitu');
    expect(asked.controls.map((c) => [c.label, c.guard])).toEqual([['Not now', 'ask'], ['Turn on the camera and start', 'ask']]);
    screenWith('interface', '<button>Not now</button>');
    expect(look(document).controls.map((c) => [c.label, c.guard])).toEqual([['Not now', 'open']]);
  });

  it('a part marked for the person only is not offered at all, and nothing behind the dialog is', () => {
    screenWith('people', '<div data-self-control="off"><button>Not now</button><button>They agree</button></div>');
    const seen = look(document);
    expect(seen.title).toBe('Scan a face: Mitu');
    expect(seen.controls).toEqual([]);
  });

  it('a dialog with no Settings open is judged as before', () => {
    document.body.innerHTML = '<div class="nx-app"><div class="nx-dlg-layer"><div class="nx-dlg" role="dialog" aria-modal="true" aria-label="Notes"><button>Keep</button></div></div></div>';
    expect(look(document).controls.map((c) => [c.label, c.guard])).toEqual([['Keep', 'open']]);
  });
});
