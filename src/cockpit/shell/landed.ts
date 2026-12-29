// Says when a new file has landed in the Downloads folder. It looks at names, sizes and nothing inside; only while the owner allows Files.
import * as fs from 'fs';
import * as path from 'path';
import type { Told } from './others';

/** A browser's half of a file, or one that hides itself. */
const Half = /^\.|\.(crdownload|part|partial|download|opdownload|tmp|temp|aria2|ytdl)$/i;
export class Landed {
  private w: fs.FSWatcher | null = null; private had = new Set<string>(); private wait = new Map<string, NodeJS.Timeout>(); private times: number[] = [];
  /** `quiet`: how long a file must have stopped growing. */
  constructor(private tell: (n: Told) => void, private quiet = 2000) {}
  start(dir: string) {
    if (this.w) return; try {
      this.had = new Set(fs.readdirSync(dir));
      this.w = fs.watch(dir, { persistent: false }, (_e, name) => { if (!name || Half.test(name)) return; if (this.had.has(name)) { if (!fs.existsSync(path.join(dir, name))) this.had.delete(name); return; } clearTimeout(this.wait.get(name)); this.wait.set(name, setTimeout(() => void this.look(dir, name), this.quiet)); });
      this.w.on('error', e => { console.warn('downloads', e.message); this.stop(); });
    } catch (e) { console.warn('downloads', (e as Error).message); }
  }
  /** An empty file only keeps the name for one that is still coming. More than five in a minute is something unpacking, not downloads. */
  private async look(dir: string, name: string) {
    this.wait.delete(name); const file = path.join(dir, name), s = await fs.promises.lstat(file).catch(() => null); if (!this.w || !s?.isFile() || !s.size) return; this.had.add(name);
    const now = Date.now(); this.times = this.times.filter(t => now - t < 60_000); this.times.push(now); if (this.times.length <= 5) this.tell({ id: 'landed.' + now.toString(36) + this.times.length, app: '', title: name, text: '', file, size: s.size });
  }
  stop() { this.w?.close(); this.w = null; for (const t of this.wait.values()) clearTimeout(t); this.wait.clear(); }
}
