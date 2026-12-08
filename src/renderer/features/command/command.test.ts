import { describe, expect, it } from 'vitest';
import type { SystemMetrics } from '../../types/ipc';
import { appUsage, batteryGauge, bytes, cpuGauge, diskGauge, memoryGauge, processingPlace, pushLevel } from './logic';

const GB = 1024 ** 3;
const metrics = (patch: Partial<SystemMetrics> = {}): SystemMetrics => ({
  ok: true, at: 1, cpu: { percent: 42.4, cores: 16 }, memory: { totalBytes: 16 * GB, usedBytes: 12 * GB },
  disk: { totalBytes: 500 * GB, freeBytes: 120 * GB }, battery: null, gpu: null, network: { online: true },
  app: { cpuPercent: 1.24, memoryBytes: 540 * 1024 ** 2, processes: 4 }, activeApp: 'Code', ...patch,
});

describe('command centre readouts', () => {
  it('formats what was measured', () => {
    expect(cpuGauge(metrics())).toEqual({ text: '42%', ratio: 0.424, level: 'ok' });
    expect(memoryGauge(metrics())).toEqual({ text: '12.0 / 16.0 GB', ratio: 0.75, level: 'ok' });
    expect(diskGauge(metrics()).text).toBe('120 GB free');
    expect(appUsage(metrics())).toBe('1.2% · 540 MB');
    expect(bytes(1.5 * GB)).toBe('1.5 GB');
  });

  it('says nothing for what was not measured', () => {
    const empty = metrics({ cpu: { percent: null, cores: null }, memory: null, disk: null, app: null });
    for (const g of [cpuGauge(empty), memoryGauge(empty), diskGauge(empty), batteryGauge(empty), cpuGauge(null)]) {
      expect(g).toEqual({ text: null, ratio: null, level: 'none' });
    }
    expect(appUsage(empty)).toBeNull();
  });

  it('raises the level near the limit', () => {
    expect(cpuGauge(metrics({ cpu: { percent: 95, cores: 8 } })).level).toBe('high');
    expect(memoryGauge(metrics({ memory: { totalBytes: 16 * GB, usedBytes: 15 * GB } })).level).toBe('high');
    expect(batteryGauge(metrics({ battery: { percent: 12, charging: false } })).level).toBe('high');
    expect(batteryGauge(metrics({ battery: { percent: 12, charging: true } }))).toMatchObject({ text: '12% ⚡', level: 'ok' });
  });

  it('calls only Ollama local', () => {
    expect(processingPlace('ollama')).toBe('local');
    expect(processingPlace('anthropic')).toBe('cloud');
    expect(processingPlace(undefined)).toBeNull();
  });

  it('keeps a bounded level history', () => {
    let h: number[] = [];
    for (const v of [0.1, 2, -1, Number.NaN, 0.5]) h = pushLevel(h, v, 3);
    expect(h).toEqual([0, 0, 0.5]);
    expect(pushLevel([0.1], 1.5, 3)).toEqual([0.1, 1]);
  });
});
