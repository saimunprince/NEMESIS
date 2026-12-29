// What other programs announce on this desktop (Linux: their notices on the session bus), heard as they are sent and only while the
// owner allows it. Nothing is written down here, and nothing is answered or closed: the desktop shows its own as always.
import { type ChildProcess, spawn } from 'child_process';

export interface Told { id: string; app: string; title: string; text: string; /** A file that has come into Downloads (electron/landed.ts). */ file?: string; size?: number }
const plain = (s: unknown) => (typeof s === 'string' ? s : '').replace(/<[^>]*>/g, '').replace(/&(lt|gt|quot|apos|#39|amp);/g, (_, e: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", amp: '&' })[e]!).replace(/\s+/g, ' ').trim();
/** One line of `busctl monitor --json=short` as a notice; null for anything else, for volume bars and the like, and for the cockpit's own. */
export function notice(line: string): Told | null {
  let m: any; try { m = JSON.parse(line); } catch { return null; } const d = m?.payload?.data; if (m?.type !== 'method_call' || m.member !== 'Notify' || !Array.isArray(d)) return null;
  const [app, old, , title, text, , hints] = d, h = hints ?? {}; if (/^cockpit$/i.test(app) || h.transient?.data === true || h['x-canonical-private-synchronous'] || h.value) return null;
  const t = { app: plain(app).slice(0, 60), title: plain(title).slice(0, 200), text: plain(text).slice(0, 400) }; return t.title || t.text ? { ...t, id: Number(old) > 0 ? `${t.app}.${old}` : '' } : null;
}
export class Ear {
  private p: ChildProcess | null = null; private rest = ''; private last = ''; private lastAt = 0; private n = 0; private minute = 0;
  constructor(private tell: (n: Told) => void) {}
  get on() { return !!this.p; }
  start() {
    if (this.p || process.platform !== 'linux') return; const p = this.p = spawn('busctl', ['--user', 'monitor', '--json=short', '--match', "type='method_call',interface='org.freedesktop.Notifications',member='Notify'"], { stdio: ['ignore', 'pipe', 'ignore'] });
    p.on('error', e => { console.warn('notices', e.message); if (this.p === p) this.p = null; }); p.on('exit', () => { if (this.p === p) this.p = null; });
    p.stdout!.setEncoding('utf8').on('data', (s: string) => { const l = (this.rest + s).split('\n'); this.rest = l.pop()!; if (this.rest.length > 4e6) this.rest = ''; for (const x of l) this.heard(notice(x)); });
  }
  /** The same one sent twice counts once, and a program that never stops is not listened to for the rest of that minute. */
  private heard(n: Told | null) {
    if (!n) return; const now = Date.now(), key = n.title + '\n' + n.text; if (key === this.last && now - this.lastAt < 3000) return; this.last = key; this.lastAt = now;
    const m = Math.floor(now / 60_000); if (m !== this.minute) { this.minute = m; this.n = 0; } if (++this.n <= 30) this.tell(n);
  }
  stop() { const p = this.p; this.p = null; this.rest = ''; p?.kill(); }
}
