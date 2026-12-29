// Looks through folders on Windows (Linux has find and du), in a thread of its own so the picture never waits for a disk.
// It reads names, sizes and dates only, follows no links, and stops at its time limit with what it has.
import * as fs from 'fs';
import * as path from 'path';
import { isMainThread, parentPort, workerData, Worker } from 'worker_threads';

export interface Job { what: 'find' | 'big' | 'sizes'; at: string; words?: string[]; wait: number }
export interface Hit { name: string; dir: boolean; size: number; time: number; path: string }
/** Folders that hold programs' own things, not the owner's. */
const Theirs = /^(\.|\$|AppData$|node_modules$|Application Data$|Local Settings$|System Volume Information$)/i;

export function walk(job: Job): { items?: Hit[]; sizes?: Record<string, number>; part: boolean } {
  const end = Date.now() + job.wait, late = () => Date.now() > end, read = (d: string) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } }, stat = (f: string) => { try { return fs.lstatSync(f); } catch { return null; } };
  if (job.what === 'sizes') {
    const sizes: Record<string, number> = {};
    for (const e of read(job.at)) {
      const p = path.join(job.at, e.name); if (e.isSymbolicLink()) continue; if (!e.isDirectory()) { sizes[e.name] = stat(p)?.size ?? 0; continue; }
      let sum = 0; const todo = [p]; while (todo.length && !late()) { const d = todo.pop()!; for (const x of read(d)) { if (x.isSymbolicLink()) continue; const q = path.join(d, x.name); if (x.isDirectory()) todo.push(q); else sum += stat(q)?.size ?? 0; } } if (todo.length) return { sizes, part: true }; sizes[e.name] = sum;   // one that was not finished is left out rather than told too small
    } return { sizes, part: false };
  }
  const big = job.what === 'big', words = (job.words ?? []).map(w => w.toLowerCase()), by = (a: Hit, b: Hit) => big ? b.size - a.size : b.time - a.time; let items: Hit[] = []; let line = [job.at];
  while (line.length && !late()) {   // level by level: what lies near the top is found first
    const next: string[] = [];
    for (const d of line) { if (late()) break; for (const e of read(d)) {
      if (e.isSymbolicLink() || !big && Theirs.test(e.name)) continue; const p = path.join(d, e.name), dir = e.isDirectory(); if (dir) next.push(p); if (big ? dir : !words.every(w => e.name.toLowerCase().includes(w))) continue;
      const s = stat(p); if (s && (!big || s.size > 50 * 1048576)) { items.push({ name: e.name, dir, size: s.size, time: s.mtimeMs, path: p }); if (items.length > 4000) items = items.sort(by).slice(0, 200); }
    } } line = next;
  }
  return { items: items.sort(by).slice(0, 200), part: line.length > 0 };
}
if (!isMainThread && parentPort && workerData?.walk) parentPort.postMessage(walk(workerData.walk as Job));

const running = new Map<string, Worker>();
/** Does it beside the program. A new search ends the one before it. */
export function look(job: Job): Promise<ReturnType<typeof walk> | null> {
  const kind = job.what === 'sizes' ? 'sizes' : 'find'; void running.get(kind)?.terminate();
  return new Promise(res => { const w = new Worker(__filename, { workerData: { walk: job } }); running.set(kind, w); const over = (v: ReturnType<typeof walk> | null) => { clearTimeout(t); if (running.get(kind) === w) running.delete(kind); res(v); void w.terminate(); }, t = setTimeout(() => over(null), job.wait + 5000); w.on('message', over); w.on('error', e => { console.warn('walk', e.message); over(null); }); w.on('exit', () => over(null)); });
}
export const stopWalks = () => { for (const w of running.values()) void w.terminate(); running.clear(); };
