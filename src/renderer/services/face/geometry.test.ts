import { describe, expect, it } from 'vitest';
import { Blink, CROP_TEMPLATE, NO_FACE, alike, applySimilarity, faceQuality, meanPrint, similarity, unit, type FaceFrame } from './geometry';

const frame = (over: Partial<FaceFrame> = {}): FaceFrame => ({ present: true, landmarks: [], box: { cx: 0.5, cy: 0.5, w: 0.3, h: 0.4 }, pose: { yaw: 0, pitch: 6, roll: 0 }, eyeL: 0.9, eyeR: 0.9, span: 0.15, luma: 120, ...over });

describe('face geometry', () => {
  it('lays five face points exactly over the crop template (turned, scaled and shifted)', () => {
    // The template turned by 20 degrees, scaled 3x and moved: the fit must undo exactly that.
    const c = Math.cos(0.35);
    const s = Math.sin(0.35);
    const from = CROP_TEMPLATE.map(([x, y]) => [3 * (c * x - s * y) + 200, 3 * (s * x + c * y) + 90] as [number, number]);
    const fit = similarity(from, CROP_TEMPLATE);
    from.forEach((p, i) => {
      const [x, y] = applySimilarity(fit, p);
      expect(x).toBeCloseTo(CROP_TEMPLATE[i][0], 4);
      expect(y).toBeCloseTo(CROP_TEMPLATE[i][1], 4);
    });
  });

  it('face prints: length 1, alike = 1 for the same, mean stays length 1', () => {
    const a = unit([3, 4, 0]);
    expect(alike(a, a)).toBeCloseTo(1, 6);
    expect(alike(a, unit([-4, 3, 0]))).toBeCloseTo(0, 6);
    expect(alike(meanPrint([a, a]), a)).toBeCloseTo(1, 6);
  });

  it('says what is wrong with how the face sits', () => {
    expect(faceQuality(NO_FACE)).toBe('none');
    expect(faceQuality(frame())).toBe('');
    expect(faceQuality(frame({ span: 0.05 }))).toBe('closer');
    expect(faceQuality(frame({ span: 0.4 }))).toBe('back');
    expect(faceQuality(frame({ box: { cx: 0.8, cy: 0.5, w: 0.3, h: 0.4 } }))).toBe('centre');
    expect(faceQuality(frame({ pose: { yaw: 30, pitch: 6, roll: 0 } }))).toBe('straight');
    expect(faceQuality(frame({ luma: 20 }))).toBe('dark');
    expect(faceQuality(frame({ luma: 250 }))).toBe('bright');
  });
});

describe('blink', () => {
  const pose = { yaw: 0, pitch: 6, roll: 0 };
  function run(closedMs: number, turn = 0): number {
    const blink = new Blink();
    let t = 0;
    for (let i = 0; i < 10; i += 1) blink.update(0.9, 0.9, (t += 33), pose);
    const end = t + closedMs;
    while (t < end) blink.update(0.1, 0.1, (t += 20), pose);
    for (let i = 0; i < 4; i += 1) blink.update(0.9, 0.9, (t += 33), { ...pose, yaw: turn });
    return blink.count;
  }

  it('counts a natural blink', () => {
    expect(run(160)).toBe(1);
  });

  it('eyes shut for too long is not a blink', () => {
    expect(run(1500)).toBe(0);
  });

  it('a head that moved while the eyes were shut does not count (a swapped photo)', () => {
    expect(run(160, 20)).toBe(0);
  });

  it('nothing counts before the eyes have been seen open', () => {
    const blink = new Blink();
    for (let i = 0; i < 4; i += 1) blink.update(0.1, 0.1, i * 33, pose);
    expect(blink.isOpen(0.9, 0.9)).toBe(false);
    expect(blink.count).toBe(0);
  });
});
