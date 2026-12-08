import { afterEach, describe, expect, it } from 'vitest';
import { CAMERA_KEYS, cameraKind, cameraPhoto, cameraUses, cleanCameraLabel, faultKind, listCameras, openCamera, pickCameras, readSavedCamera, resetCameraForTests, saveCamera, type CameraDevice } from './camera';
import { fakeCamera, noWait } from '../test/cameraFakes';

let cam: ReturnType<typeof fakeCamera> | null = null;
afterEach(() => {
  cam?.restore();
  cam = null;
  resetCameraForTests();
});

const real: CameraDevice = { id: 'a', label: 'HD Webcam', kind: 'real' };
const phone: CameraDevice = { id: 'b', label: 'Iriun Webcam', kind: 'virtual' };

describe('camera choice', () => {
  it('tells virtual and infrared cameras from a webcam, and tidies names', () => {
    expect(cameraKind('OBS Virtual Camera')).toBe('virtual');
    expect(cameraKind('Integrated IR Camera')).toBe('infrared');
    expect(cameraKind('HD Webcam')).toBe('real');
    expect(cleanCameraLabel('HD Webcam (04f2:b6d9)')).toBe('HD Webcam');
  });

  it('automatic uses real webcams only; a chosen camera is the only one tried', () => {
    expect(pickCameras([phone, real], null)).toEqual([real]);
    expect(pickCameras([phone], null)).toEqual([]);
    expect(pickCameras([phone, real], { id: 'b', label: '' })).toEqual([phone]);
    expect(pickCameras([phone, real], { id: 'gone', label: 'Iriun Webcam' })).toEqual([phone]);
  });

  it('keeps the choice under the classic keys', () => {
    expect(readSavedCamera(CAMERA_KEYS.awareness)).toBeNull();
    saveCamera(CAMERA_KEYS.awareness, { id: 'a', label: 'HD Webcam' });
    expect(JSON.parse(localStorage.getItem('jarvis_awareness_camera_device')!)).toEqual({ id: 'a', label: 'HD Webcam' });
    expect(readSavedCamera(CAMERA_KEYS.awareness)).toEqual({ id: 'a', label: 'HD Webcam' });
    saveCamera(CAMERA_KEYS.awareness, null);
    expect(localStorage.getItem('jarvis_awareness_camera_device')).toBeNull();
    expect(CAMERA_KEYS.faceLock).toBe('jarvis_face_lock_camera_device');
  });

  it('lists cameras without turning one on', async () => {
    cam = fakeCamera({ devices: [{ deviceId: 'a', label: 'HD Webcam (04f2:b6d9)' }, { deviceId: 'b', label: 'Iriun Webcam' }] });
    expect(await listCameras()).toEqual([real, phone]);
    expect(cam.getUserMedia).not.toHaveBeenCalled();
  });
});

describe('camera in use', () => {
  it('the use is on record from before the camera opens until it is released', async () => {
    cam = fakeCamera();
    const pending = openCamera('test', true);
    expect(cameraUses()).toEqual(['test']);
    const open = await pending;
    expect(cameraUses()).toEqual(['test']);
    open.release();
    open.release();
    expect(cameraUses()).toEqual([]);
    expect(cam.stopped).toEqual(['video']);
  });

  it('a refused camera leaves no use behind and says why', async () => {
    cam = fakeCamera({ fail: 'NotAllowedError' });
    const err = await openCamera('awareness', true).catch((e: unknown) => e);
    expect(faultKind(err)).toBe('denied');
    expect(cameraUses()).toEqual([]);
  });
});

describe('one picture', () => {
  it('opens the chosen camera, returns a JPEG and turns the camera off', async () => {
    cam = fakeCamera();
    const photo = await cameraPhoto({ why: 'test', saved: { id: 'cam-1', label: '' }, wait: noWait });
    expect(photo).toEqual({ ok: true, dataUrl: 'data:image/jpeg;base64,RkFLRQ==', label: 'HD Webcam' });
    expect(cam.opened[0]).toMatchObject({ audio: false, video: { deviceId: { exact: 'cam-1' } } });
    expect(cam.stopped).toEqual(['video']);
    expect(cameraUses()).toEqual([]);
  });

  it('a black picture is not passed on', async () => {
    cam = fakeCamera({ black: true });
    expect(await cameraPhoto({ why: 'test', wait: noWait })).toMatchObject({ ok: false, error: 'black' });
    expect(cam.stopped.length).toBe(1);
  });

  it('automatic never opens a virtual camera', async () => {
    cam = fakeCamera({ devices: [{ deviceId: 'b', label: 'OBS Virtual Camera' }] });
    expect(await cameraPhoto({ why: 'awareness', wait: noWait })).toMatchObject({ ok: false, error: 'virtual' });
    expect(cam.getUserMedia).not.toHaveBeenCalled();
  });

  it('a blocked camera is reported as blocked', async () => {
    cam = fakeCamera({ fail: 'NotAllowedError' });
    expect(await cameraPhoto({ why: 'test', wait: noWait })).toMatchObject({ ok: false, error: 'denied' });
  });
});
