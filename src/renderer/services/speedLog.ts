/**
 * Voice speed log (plan M1): how long each spoken answer took, from the moment the user fell
 * silent to Jarvis's first sound, and where that time went. The engine sends one `jarvis-speed`
 * message per answer (jarvis_voice/speed.py); the last ones are kept on this PC only, numbers and
 * part names only, so the Status page can show medians across engine restarts.
 */

const KEY = 'jarvis-next:voice-speed';
const KEEP = 30;

export interface SpeedRow {
  at: number;
  total_ms: number;
  from: string;
  parts: Record<string, number>;
  tools_ms: number;
}

export interface SpeedSummary {
  turns: number;
  median_ms: number;
  p90_ms: number;
  last_ms: number;
  /** Median of each part, largest first. */
  parts: { key: string; ms: number }[];
}

function store(): Storage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export function speedRows(): SpeedRow[] {
  try {
    const list = JSON.parse(store()?.getItem(KEY) || '[]');
    return Array.isArray(list) ? list.filter((r) => r && Number.isFinite(r.total_ms) && r.parts && typeof r.parts === 'object') : [];
  } catch { return []; }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);

export function recordSpeed(message: { total_ms?: unknown; from?: unknown; parts?: unknown; tools_ms?: unknown }, now = Date.now()): void {
  if (!(typeof message.total_ms === 'number' && Number.isFinite(message.total_ms))) return;
  const parts: Record<string, number> = {};
  if (message.parts && typeof message.parts === 'object') {
    for (const [k, v] of Object.entries(message.parts as Record<string, unknown>).slice(0, 30)) {
      if (/^[a-z_]{1,40}$/.test(k)) parts[k] = num(v);
    }
  }
  const row: SpeedRow = { at: now, total_ms: num(message.total_ms), from: String(message.from || '').slice(0, 30), parts, tools_ms: num(message.tools_ms) };
  try { store()?.setItem(KEY, JSON.stringify([...speedRows(), row].slice(-KEEP))); } catch { /* full or blocked: skip */ }
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** Medians over the kept answers; greetings (timed from the connection) are left out. */
export function speedSummary(rows = speedRows()): SpeedSummary | null {
  const turns = rows.filter((r) => r.from !== 'client_connected');
  if (!turns.length) return null;
  const totals = turns.map((r) => r.total_ms);
  const sorted = [...totals].sort((a, b) => a - b);
  const keys = [...new Set(turns.flatMap((r) => Object.keys(r.parts)))];
  const parts = keys
    .map((key) => ({ key, ms: median(turns.map((r) => r.parts[key] || 0)) }))
    .filter((p) => p.ms > 0)
    .sort((a, b) => b.ms - a.ms);
  return {
    turns: turns.length,
    median_ms: median(totals),
    p90_ms: sorted[Math.min(sorted.length - 1, Math.round(0.9 * (sorted.length - 1)))],
    last_ms: totals[totals.length - 1],
    parts,
  };
}

export function clearSpeed(): void {
  try { store()?.removeItem(KEY); } catch { /* ignore */ }
}
