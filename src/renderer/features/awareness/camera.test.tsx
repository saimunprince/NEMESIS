import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { awarenessCamera, saveAwarenessCamera } from '../../services/awareness';
import { openCamera, resetCameraForTests } from '../../services/camera';
import { PrivacyStrip } from '../command/PrivacyStrip';
import { fakeCamera } from '../../test/cameraFakes';
import { CameraControl } from './CameraControl';

const SHOT = 'data:image/jpeg;base64,RkFLRQ==';
let cam: ReturnType<typeof fakeCamera> | null = null;
afterEach(() => {
  cam?.restore();
  cam = null;
  resetCameraForTests();
});

describe('awareness camera setting', () => {
  it('is off by default, and stays off here even where the classic interface has it on', () => {
    expect(awarenessCamera()).toBe(false);
    localStorage.setItem('jarvis_awareness_camera', 'true'); // the classic interface's own switch
    expect(awarenessCamera()).toBe(false);
    saveAwarenessCamera(true);
    expect(awarenessCamera()).toBe(true);
    saveAwarenessCamera(false);
    expect(localStorage.getItem('jarvis_awareness_camera')).toBe('false');
    expect(awarenessCamera()).toBe(false);
  });

  it('turning it on asks first and names who receives the picture; "Not now" leaves it off', async () => {
    const user = userEvent.setup();
    render(<CameraControl place="Anthropic" />);
    const toggle = screen.getByRole('switch', { name: 'Camera' }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await user.click(toggle);
    expect(screen.getByText('That picture is sent to Anthropic with the thought, to decide whether to speak.')).toBeTruthy();
    expect(awarenessCamera()).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    expect(awarenessCamera()).toBe(false);
    await user.click(toggle);
    await user.click(screen.getByRole('button', { name: 'Turn the camera on' }));
    expect(awarenessCamera()).toBe(true);
    expect(toggle.checked).toBe(true);
    await user.click(toggle);
    expect(awarenessCamera()).toBe(false);
  });

  it('Test takes one picture, shows it here, and says it is not sent', async () => {
    saveAwarenessCamera(true);
    const user = userEvent.setup();
    const takePhoto = vi.fn(async () => ({ ok: true as const, dataUrl: SHOT, label: 'HD Webcam' }));
    render(<CameraControl place="" takePhoto={takePhoto as never} />);
    expect(screen.getByText(/sent with the thought to the AI brain chosen in Settings/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Test' }));
    await screen.findByAltText('What Jarvis sees');
    expect(screen.getByText(/This is what Jarvis sees \(HD Webcam\)\. This test picture stays on this screen/)).toBeTruthy();
    expect(takePhoto).toHaveBeenCalledWith(expect.objectContaining({ why: 'test' }));
  });

  it('Test explains a camera that cannot be used', async () => {
    saveAwarenessCamera(true);
    const user = userEvent.setup();
    render(<CameraControl place="" takePhoto={(async () => ({ ok: false, error: 'black', label: '' })) as never} />);
    await user.click(screen.getByRole('button', { name: 'Test' }));
    await screen.findByText(/Could not see\. The camera shows only black/);
  });
});

describe('privacy strip', () => {
  const sub = { mic: 'off', vision: false } as never;

  it('shows a camera flag for exactly as long as this page holds the camera', async () => {
    cam = fakeCamera();
    render(<PrivacyStrip sub={sub} place={null} onMute={() => {}} />);
    expect(screen.queryByText(/^Camera:/)).toBeNull();
    const open = await openCamera('awareness', true);
    await screen.findByText('Camera: Awareness');
    open.release();
    await screen.findByText('Mic off');
    expect(screen.queryByText(/^Camera:/)).toBeNull();
  });
});

// ── the camera look inside a thought ────────────────────────────────────────
import { AwarenessBrain, momentPrompt, parseDecision, systemPrompt } from './brain';
import { readThoughts, resetAwarenessForTests } from '../../services/awareness';
import { fakeAwarenessIpc, settle } from './fakeIpc';

describe('awareness camera look', () => {
  const persona = { id: 'c1', name: 'Jarvis', prompt: 'calm' };
  function make(over: Parameters<typeof fakeAwarenessIpc>[0], camera: boolean, photo = vi.fn(async () => ({ ok: true as const, dataUrl: SHOT, label: 'HD Webcam' }))) {
    resetAwarenessForTests();
    const fake = fakeAwarenessIpc(over);
    const brain = new AwarenessBrain({ ipc: fake.ipc, locked: () => false, busy: () => false, cue: vi.fn(async () => true), persona: async () => persona, camera: () => camera, photo: photo as never, wait: async () => {} });
    return { ...fake, brain, photo };
  }
  const thinks = (calls: (c: string) => Record<string, unknown>[]) => calls('voice-beta:soul-think');

  it('the brain is told about the webcam only when Camera is on', () => {
    expect(systemPrompt(persona)).not.toContain('look_camera');
    expect(systemPrompt(persona, { camera: true })).toContain('"look_camera"');
    expect(parseDecision('{"action":"look_camera","note":"are they there?"}').action).toBe('look_camera');
    const snap = { ok: true, running: true, now: 0, idleSeconds: 0, away: false, locked: false, watching: false, onBattery: false, active: null, micInCallBy: null, activeStretchMinutes: 1, appOpenMinutes: 1, digest: [], recentDays: [] } as never;
    expect(momentPrompt(snap, { kind: 'heartbeat' }, { canLook: false, canSpeak: true, looked: false })).not.toContain('webcam');
    expect(momentPrompt(snap, { kind: 'heartbeat' }, { canLook: false, canSpeak: true, looked: false, canCamera: true })).toContain('look_camera');
  });

  it('Camera on: one picture goes with the second thought, and the thought is marked', async () => {
    const { brain, emit, calls, photo } = make({ replies: ['{"action":"look_camera","note":"long session"}', '{"action":"silent","note":"they look fine"}'] }, true);
    await brain.start({ fresh: true });
    emit('awareness:event', { type: 'tick' });
    await settle(12);
    expect(photo).toHaveBeenCalledTimes(1);
    expect(photo).toHaveBeenCalledWith(expect.objectContaining({ why: 'awareness' }));
    const sent = thinks(calls);
    expect(sent).toHaveLength(2);
    expect(sent[0].images).toEqual([]);
    expect(sent[1].images).toEqual([SHOT]);
    expect(readThoughts('c1')[0]).toMatchObject({ camera: true, text: 'they look fine' });
    // The decisions log names the look and where it went, never the picture.
    const logged = JSON.stringify(calls('awareness:log'));
    expect(logged).toContain('looked through the webcam');
    expect(logged).toContain('anthropic');
    expect(logged).not.toContain('RkFLRQ');
    brain.dispose();
  });

  it('Camera off: a brain that asks for the webcam anyway gets no picture', async () => {
    const { brain, emit, calls, photo } = make({ replies: ['{"action":"look_camera","note":"curious"}'] }, false);
    await brain.start({ fresh: true });
    emit('awareness:event', { type: 'tick' });
    await settle(12);
    expect(photo).not.toHaveBeenCalled();
    expect(thinks(calls)).toHaveLength(1);
    expect(String(thinks(calls)[0].system)).not.toContain('look_camera');
    expect(readThoughts('c1')[0]?.camera).toBeUndefined();
    brain.dispose();
  });

  it('a camera that gives no picture ends the thought quietly, with nothing sent', async () => {
    const photo = vi.fn(async () => ({ ok: false as const, error: 'denied' as const, label: '' }));
    const { brain, emit, calls } = make({ replies: ['{"action":"look_camera","note":"curious"}'] }, true, photo as never);
    await brain.start({ fresh: true });
    emit('awareness:event', { type: 'tick' });
    await settle(12);
    expect(photo).toHaveBeenCalledTimes(1);
    expect(thinks(calls)).toHaveLength(1);
    expect(JSON.stringify(calls('awareness:log'))).toContain('could not look through the webcam (denied)');
    brain.dispose();
  });
});
