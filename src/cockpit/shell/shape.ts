// Which parts of the overlay take the mouse, on Linux. Electron can't tell the page about a mouse it lets through there (`forward` is
// Windows and macOS only), so the cockpit would never notice it. Instead the X server is told the exact rectangles: the rest belongs to the
// apps below. Electron's own setShape would cut the drawing too. Spoken straight to the X server (also XWayland): four small messages.
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

export type Box = [number, number, number, number];
const pad = (n: number) => (4 - n % 4) % 4;

/** The display's MIT cookie from the Xauthority file; empty when the server asks for none. */
export function cookie(f: Buffer, display: string): Buffer {
  let at = 0; const part = () => { const n = f.readUInt16BE(at), b = f.subarray(at + 2, at + 2 + n); at += 2 + n; return b; };
  while (at + 2 <= f.length) { at += 2; part(); const no = part().toString(), name = part().toString(), data = part(); if (name === 'MIT-MAGIC-COOKIE-1' && (!no || no === display)) return data; }
  return Buffer.alloc(0);
}
/** ShapeRectangles: Set, kind Input. No rectangles: the whole window lets clicks through. */
export function message(major: number, win: number, boxes: Box[]): Buffer {
  const b = Buffer.alloc(16 + boxes.length * 8); b[0] = major; b[1] = 1; b.writeUInt16LE(b.length / 4, 2); b[5] = 2; b.writeUInt32LE(win, 8);
  const u = (v: number) => Math.min(32767, Math.max(0, Math.round(v)));
  boxes.forEach(([x, y, w, h], i) => { const l = u(x), t = u(y); b.writeInt16LE(l, 16 + i * 8); b.writeInt16LE(t, 18 + i * 8); b.writeUInt16LE(Math.max(0, u(x + w) - l), 20 + i * 8); b.writeUInt16LE(Math.max(0, u(y + h) - t), 22 + i * 8); });
  return b;
}

/** One line to the X server: requests are numbered, and an answer or an error carries the number of its request. */
class Line {
  major = 0; private seq = 0; private got: Buffer = Buffer.alloc(0); private wait = new Map<number, (b: Buffer | null) => void>();
  constructor(private s: net.Socket) {}
  take(d: Buffer) {
    this.got = Buffer.concat([this.got, d]);
    while (this.got.length >= 32) { const n = this.got[0] === 1 ? 32 + this.got.readUInt32LE(4) * 4 : 32; if (this.got.length < n) return; const b = this.got.subarray(0, n), no = b.readUInt16LE(2); this.got = this.got.subarray(n); this.wait.get(no)?.(b[0] === 1 ? b : null); this.wait.delete(no); }
  }
  send(b: Buffer) { this.seq = this.seq + 1 & 0xffff; this.s.write(b); }
  ask(b: Buffer) { return new Promise<Buffer | null>(res => { this.send(b); this.wait.set(this.seq, res); }); }
  end() { for (const f of this.wait.values()) f(null); this.wait.clear(); }
  /** The window and the frames the window manager put around it, up to the root. */
  async chain(win: number) {
    const l = [win]; while (l.length < 6) { const q = Buffer.alloc(8); q[0] = 15; q.writeUInt16LE(2, 2); q.writeUInt32LE(l[l.length - 1], 4); const r = await this.ask(q); if (!r) break; const root = r.readUInt32LE(8), up = r.readUInt32LE(12); if (!up || up === root) break; l.push(up); }
    return l;
  }
}
let line: Promise<Line> | null = null;
function connect() {
  return new Promise<Line>((res, rej) => {
    const no = /^(?:unix)?:(\d+)/.exec(process.env.DISPLAY ?? '')?.[1]; if (!no) { rej(new Error('no local X display')); return; }
    let key = Buffer.alloc(0); try { key = Buffer.from(cookie(fs.readFileSync(process.env.XAUTHORITY || path.join(os.homedir(), '.Xauthority')), no)); } catch { /* none needed */ }
    const s = net.connect(`/tmp/.X11-unix/X${no}`), x = new Line(s), name = Buffer.from(key.length ? 'MIT-MAGIC-COOKIE-1' : ''); let hello: Buffer | null = Buffer.alloc(0);
    s.on('error', rej); s.on('close', () => { line = null; x.end(); rej(new Error('X closed')); }); s.unref();
    s.on('connect', () => { const h = Buffer.alloc(12); h[0] = 0x6c; h.writeUInt16LE(11, 2); h.writeUInt16LE(name.length, 6); h.writeUInt16LE(key.length, 8); s.write(Buffer.concat([h, name, Buffer.alloc(pad(name.length)), key, Buffer.alloc(pad(key.length))])); });
    s.on('data', d => {
      if (!hello) { x.take(d); return; } hello = Buffer.concat([hello, d]); if (hello.length < 8) return;
      if (hello[0] !== 1) { s.destroy(new Error('X refused')); return; } if (hello.length < 8 + hello.readUInt16LE(6) * 4) return; hello = null;
      const q = Buffer.alloc(16); q[0] = 98; q.writeUInt16LE(4, 2); q.writeUInt16LE(5, 4); q.write('SHAPE', 8);
      void x.ask(q).then(r => { if (r?.[8]) { x.major = r[9]; res(x); } else s.destroy(new Error('no SHAPE')); });
    });
  });
}
let turn = 0;
/** Sets the rectangles on the window and on its frames: a frame keeps a full one of its own, and under Wayland (COSMIC) that alone would swallow every click. */
export async function touchable(win: number, boxes: Box[]) {
  const mine = ++turn, x = await (line ??= connect().catch(e => { line = null; throw e; })), l = await x.chain(win);
  if (mine === turn) for (const w of l) x.send(message(x.major, w, boxes));   // a newer answer is already on its way otherwise
}
