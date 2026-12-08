/**
 * The instrument ring round the orb: four gauges on each side. Every value is a real reading;
 * one that this PC does not give is `null` and is drawn as "N/A" with an empty arc.
 */
import type { SystemMetrics } from '../../types/ipc';
import { bytes } from '../command/logic';

export interface HudGauge {
  key: string;
  /** The words beside the arc, or null when there is no reading. */
  value: string | null;
  /** How full the arc is, 0-1, or null for no arc. */
  fill: number | null;
}

export interface HudInput {
  metrics: SystemMetrics | null;
  /** Stored memories, or null when memory is off or not read yet. */
  memories: number | null;
  /** Tool calls in flight. */
  toolsLive: number;
  /** Tools the brain is offered. */
  toolsReady: number;
  /** User messages in this conversation. */
  turns: number;
}

const clamp = (n: number) => Math.max(0, Math.min(1, n));

export function hudGauges(input: HudInput, label: (key: 'cpu' | 'memory' | 'storage' | 'power' | 'memories' | 'tools' | 'context' | 'app') => string, words: { live: (n: number) => string; ready: (n: number) => string; turns: (n: number) => string; free: (v: string) => string }): { left: HudGauge[]; right: HudGauge[] } {
  const m = input.metrics;
  const cpu = m?.cpu.percent ?? null;
  const mem = m?.memory ?? null;
  const disk = m?.disk ?? null;
  const bat = m?.battery ?? null;
  const app = m?.app ?? null;
  return {
    // Listed bottom to top, as the arcs run on the left side.
    left: [
      { key: label('storage'), value: disk ? words.free(bytes(disk.freeBytes)) : null, fill: disk ? clamp(1 - disk.freeBytes / disk.totalBytes) : null },
      { key: label('memory'), value: mem ? `${bytes(mem.usedBytes)} / ${bytes(mem.totalBytes)}` : null, fill: mem ? clamp(mem.usedBytes / mem.totalBytes) : null },
      { key: label('cpu'), value: cpu == null ? null : `${Math.round(cpu)}%`, fill: cpu == null ? null : clamp(cpu / 100) },
      { key: label('power'), value: bat ? `${bat.percent}%${bat.charging ? ' ⚡' : ''}` : null, fill: bat ? clamp(bat.percent / 100) : null },
    ],
    right: [
      { key: label('app'), value: app ? `${bytes(app.memoryBytes)} · ${app.cpuPercent}%` : null, fill: app && mem ? clamp(app.memoryBytes / mem.totalBytes) : null },
      { key: label('memories'), value: input.memories == null ? null : String(input.memories), fill: input.memories == null ? null : clamp(input.memories / 40) },
      { key: label('tools'), value: input.toolsLive ? words.live(input.toolsLive) : words.ready(input.toolsReady), fill: input.toolsLive ? clamp(input.toolsLive / 3) : 0 },
      { key: label('context'), value: words.turns(input.turns), fill: clamp(input.turns / 20) },
    ],
  };
}

const point = (cx: number, cy: number, r: number, deg: number): [number, number] => [cx + r * Math.cos((deg * Math.PI) / 180), cy + r * Math.sin((deg * Math.PI) / 180)];

export function arcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const [x0, y0] = point(cx, cy, r, a0);
  const [x1, y1] = point(cx, cy, r, a1);
  return `M${x0.toFixed(1)} ${y0.toFixed(1)}A${r.toFixed(1)} ${r.toFixed(1)} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
}

export interface HudArc {
  track: string;
  /** The filled part, or '' when there is nothing to fill. */
  value: string;
  lead: [number, number, number, number];
  shelf: [number, number, number, number];
  text: { x: number; y: number; anchor: 'start' | 'end' };
  gauge: HudGauge;
}

/** Where each gauge is drawn round a circle at (cx, cy) with radius r. Left arcs fill upward from their lower end. */
export function hudLayout(gauges: { left: HudGauge[]; right: HudGauge[] }, cx: number, cy: number, r: number): HudArc[] {
  const span = 22;
  const gap = 4;
  const out: HudArc[] = [];
  const side = (list: HudGauge[], centre: number, dir: 1 | -1) => {
    const total = list.length * span + (list.length - 1) * gap;
    list.forEach((gauge, i) => {
      const a0 = centre - total / 2 + i * (span + gap);
      const a1 = a0 + span;
      const f = gauge.fill != null && gauge.fill > 0.005 ? Math.max(0.02, Math.min(1, gauge.fill)) : 0;
      const mid = (a0 + a1) / 2;
      const [tx, ty] = point(cx, cy, r + 26, mid);
      const [lx, ly] = point(cx, cy, r + 4, mid);
      const off = dir < 0 ? -8 : 8;
      out.push({
        track: arcPath(cx, cy, r, a0, a1),
        value: f ? (dir < 0 ? arcPath(cx, cy, r, a1 - span * f, a1) : arcPath(cx, cy, r, a0, a0 + span * f)) : '',
        lead: [lx, ly, tx, ty],
        shelf: [tx, ty, tx + off * 2, ty],
        text: { x: tx + off * 2.6, y: ty, anchor: dir < 0 ? 'end' : 'start' },
        gauge,
      });
    });
  };
  side(gauges.left, 180, -1);
  side(gauges.right, 0, 1);
  return out;
}
