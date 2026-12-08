import { describe, expect, it, vi } from 'vitest';
import { unit, type FaceFrame } from '../../services/face/geometry';
import { EnrolScan, UnlockScan, type PrintFn } from './scan';

// Made-up "face prints": 128 numbers. Nothing here comes from a real face.
const person = (seed: number, wobble = 0) => unit(Array.from({ length: 128 }, (_, i) => Math.sin(seed * (i + 1)) + wobble * Math.cos(i)));
const OWNER = person(1);
const printOwner: PrintFn = async () => person(1, 0.05);

const frame = (over: Partial<FaceFrame> = {}): FaceFrame => ({ present: true, landmarks: [], box: { cx: 0.5, cy: 0.5, w: 0.3, h: 0.4 }, pose: { yaw: 0, pitch: 6, roll: 0 }, eyeL: 0.9, eyeR: 0.9, span: 0.15, luma: 120, ...over });
const SHUT = { eyeL: 0.05, eyeR: 0.05 };
const tick = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

/** Feed frames 33 ms apart from `t` for `ms`. Returns the new time. */
async function feed(scan: { frame(f: FaceFrame, now: number, print: PrintFn): void }, t: number, ms: number, f: FaceFrame, print: PrintFn = printOwner): Promise<number> {
  const end = t + ms;
  while (t < end) {
    t += 33;
    scan.frame(f, t, print);
    await tick();
  }
  return t;
}

describe('unlock scan', () => {
  it('face, then one blink, then four face prints are handed over once', async () => {
    const send = vi.fn();
    const scan = new UnlockScan(send);
    let t = await feed(scan, 0, 500, frame());
    expect(scan.phase).toBe('liveness');
    t = await feed(scan, t, 600, frame());
    expect(send).not.toHaveBeenCalled(); // no blink yet: nothing leaves
    t = await feed(scan, t, 130, frame(SHUT));
    t = await feed(scan, t, 1000, frame());
    expect(send).toHaveBeenCalledTimes(1);
    const probes = send.mock.calls[0][0] as number[][];
    expect(probes).toHaveLength(4);
    expect(probes[0]).toHaveLength(128);
    expect(scan.phase).toBe('sent');
    await feed(scan, t, 500, frame());
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('without a blink (a photo held up) nothing is ever sent', async () => {
    const send = vi.fn();
    const scan = new UnlockScan(send);
    await feed(scan, 0, 12_000, frame());
    expect(send).not.toHaveBeenCalled();
    expect(scan.phase).toBe('liveness');
  });

  it('a face that is badly placed is not read, and says why', async () => {
    const send = vi.fn();
    const print = vi.fn(printOwner);
    const scan = new UnlockScan(send);
    await feed(scan, 0, 1500, frame({ span: 0.04 }), print);
    expect(scan.phase).toBe('acquire');
    expect(scan.hint).toBe('closer');
    expect(print).not.toHaveBeenCalled();
  });

  it('losing the face starts over', async () => {
    const scan = new UnlockScan(vi.fn());
    let t = await feed(scan, 0, 500, frame());
    expect(scan.phase).toBe('liveness');
    t = await feed(scan, t, 700, { ...frame(), present: false, box: null, pose: null, landmarks: null });
    expect(scan.phase).toBe('search');
  });
});

describe('set-up scan', () => {
  /** Head pointing at one of the eight directions, 20 degrees out. */
  const towards = (sector: number) => {
    const a = (sector * Math.PI * 2) / 8;
    return frame({ pose: { yaw: 20 * Math.cos(a), pitch: 6 + (20 * Math.sin(a)) / 1.35, roll: 0 } });
  };

  async function toBlink(scan: EnrolScan, print: PrintFn = printOwner): Promise<number> {
    let t = await feed(scan, 0, 1500, frame(), print);
    expect(scan.phase).toBe('angles');
    for (let s = 0; s < 8; s += 1) t = await feed(scan, t, 400, towards(s), print);
    expect(scan.mapped).toBe(8);
    t = await feed(scan, t, 100, frame(), print);
    expect(scan.phase).toBe('blink');
    return t;
  }

  it('front, eight directions, a blink: nine face prints are ready, and reset drops them', async () => {
    const scan = new EnrolScan();
    let t = await toBlink(scan);
    expect(scan.templates()).toEqual([]); // nothing to save before the blink check
    t = await feed(scan, t, 400, frame());
    t = await feed(scan, t, 130, frame(SHUT));
    await feed(scan, t, 900, frame());
    expect(scan.phase).toBe('ready');
    const templates = scan.templates();
    expect(templates).toHaveLength(9);
    expect(templates.every((v) => v.length === 128)).toBe(true);
    scan.reset();
    expect(scan.templates()).toEqual([]);
    expect(scan.phase).toBe('search');
  });

  it('another person stepping in during the turn is not added to the scan', async () => {
    const scan = new EnrolScan();
    let t = await feed(scan, 0, 1500, frame());
    expect(scan.phase).toBe('angles');
    t = await feed(scan, t, 600, towards(0), async () => person(7));
    expect(scan.mapped).toBe(0);
    await feed(scan, t, 400, towards(0));
    expect(scan.mapped).toBe(1);
  });

  it('a scan that does not match itself fails instead of being saved', async () => {
    const scan = new EnrolScan();
    let t = await toBlink(scan);
    t = await feed(scan, t, 400, frame());
    t = await feed(scan, t, 130, frame(SHUT));
    await feed(scan, t, 900, frame(), async () => person(9));
    expect(scan.phase).toBe('failed');
    expect(scan.templates()).toEqual([]);
  });

  it('looking away from the camera does not start the front scan', async () => {
    const scan = new EnrolScan();
    await feed(scan, 0, 1500, frame({ pose: { yaw: 15, pitch: 6, roll: 0 } }));
    expect(scan.phase).toBe('centre');
    expect(scan.hint).toBe('look');
  });
});

void OWNER;
