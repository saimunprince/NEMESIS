import type { SystemMetrics } from '../../types/ipc';

/**
 * Formatting for the command centre's readouts. A value the PC did not report is `null` here and
 * is shown as "Unavailable": nothing is filled in.
 */
export type Level = 'ok' | 'warn' | 'high' | 'none';

export interface Gauge {
  /** The text beside the bar ("42%", "11.8 / 15.9 GB"), or null = unavailable. */
  text: string | null;
  /** 0–1 for the bar, or null when there is no bar to draw. */
  ratio: number | null;
  level: Level;
}

const NONE: Gauge = { text: null, ratio: null, level: 'none' };

export function levelOf(ratio: number, warn = 0.75, high = 0.9): Level {
  return ratio >= high ? 'high' : ratio >= warn ? 'warn' : 'ok';
}

export function bytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  const gb = n / 1024 ** 3;
  if (gb >= 100) return `${Math.round(gb)} GB`;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.round(n / 1024 ** 2)} MB`;
}

const ratioOf = (part: number, whole: number) => Math.max(0, Math.min(1, part / whole));

export function cpuGauge(m: SystemMetrics | null): Gauge {
  const p = m?.cpu?.percent;
  if (typeof p !== 'number') return NONE;
  return { text: `${Math.round(p)}%`, ratio: ratioOf(p, 100), level: levelOf(p / 100, 0.7, 0.9) };
}

export function memoryGauge(m: SystemMetrics | null): Gauge {
  const mem = m?.memory;
  if (!mem || !(mem.totalBytes > 0)) return NONE;
  const ratio = ratioOf(mem.usedBytes, mem.totalBytes);
  return { text: `${bytes(mem.usedBytes).replace(' GB', '')} / ${bytes(mem.totalBytes)}`, ratio, level: levelOf(ratio, 0.8, 0.92) };
}

export function diskGauge(m: SystemMetrics | null): Gauge {
  const d = m?.disk;
  if (!d || !(d.totalBytes > 0)) return NONE;
  const ratio = ratioOf(d.totalBytes - d.freeBytes, d.totalBytes);
  return { text: `${bytes(d.freeBytes)} free`, ratio, level: levelOf(ratio, 0.85, 0.95) };
}

export function batteryGauge(m: SystemMetrics | null): Gauge {
  const b = m?.battery;
  if (!b) return NONE;
  // A low battery is the bad end, so the level reads the other way round.
  const level: Level = b.charging ? 'ok' : b.percent <= 15 ? 'high' : b.percent <= 30 ? 'warn' : 'ok';
  return { text: `${b.percent}%${b.charging ? ' ⚡' : ''}`, ratio: b.percent / 100, level };
}

/** The Jarvis app's own share: "1.2% · 540 MB". */
export function appUsage(m: SystemMetrics | null): string | null {
  const a = m?.app;
  if (!a) return null;
  return `${a.cpuPercent.toFixed(1)}% · ${bytes(a.memoryBytes)}`;
}

/** Is this brain on this PC or the user's own network, or at a cloud provider? Only Ollama is local. */
export function processingPlace(provider: string | undefined): 'local' | 'cloud' | null {
  if (!provider) return null;
  return provider === 'ollama' ? 'local' : 'cloud';
}

/** A rolling history of audio levels for the waveform: newest last, fixed length. */
export function pushLevel(history: number[], value: number, size: number): number[] {
  const v = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  const next = history.length >= size ? history.slice(history.length - size + 1) : history.slice();
  next.push(v);
  return next;
}
