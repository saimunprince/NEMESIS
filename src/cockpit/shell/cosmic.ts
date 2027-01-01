// the cockpit's keys on the COSMIC desktop. COSMIC hands no keys to an X11 program that isn't in front and has no portal for global
// shortcuts, so the cockpit's keys are added to the owner's own custom shortcuts (Settings, Keyboard). Each one writes a word to a file
// that the cockpit watches: starting the cockpit a second time for every press would take a second or more.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// Ctrl+Alt+Y is left out: any program could write "approve" to the file, and only the owner may say yes.
export const COSMIC_KEYS: [key: string, what: string][] = [['v', 'talk'], ['x', 'clear.all'], ['p', 'review'], ['n', 'decline'], ['h', 'hud'], ['k', 'palette'], ['space', 'type']];
const entry = (key: string, what: string) => `    (\n        modifiers: [\n            Ctrl,\n            Alt,\n        ],\n        key: "${key}",\n        description: Some("Cockpit: ${what}"),\n    ): Spawn("echo ${what} > \\"$XDG_RUNTIME_DIR/cockpit.key\\""),\n`;

/** The shortcuts file with the cockpit's keys added; keys the owner already uses stay theirs. Null when nothing is to be written. */
export function withKeys(text: string): string | null {
  const t = text.trim() || '{\n}'; if (!t.startsWith('{') || !t.endsWith('}')) return null;
  const used = new Set([...t.matchAll(/modifiers:\s*\[([^\]]*)\]\s*,\s*key:\s*"([^"]*)"/g)].filter(m => m[1].split(',').map(s => s.trim()).filter(Boolean).sort().join() === 'Alt,Ctrl').map(m => m[2].toLowerCase()));
  const add = COSMIC_KEYS.filter(([k]) => !used.has(k)); if (!add.length) return null;
  const body = t.slice(0, -1).trimEnd(); return body + (/[{,]$/.test(body) ? '' : ',') + '\n' + add.map(([k, w]) => entry(k, w)).join('') + '}';
}

/** Adds the keys once (the owner may take them out again in COSMIC's settings) and passes on every press. */
export function cosmicKeys(dir: string, press: (what: string) => void) {
  const run = process.env.XDG_RUNTIME_DIR; if (!run || !/COSMIC/i.test(process.env.XDG_CURRENT_DESKTOP ?? '')) return;
  try {
    const listen = (name: string) => { const file = path.join(run, name); fs.writeFileSync(file, '', { mode: 0o600 });
      fs.watch(file, () => { try { const w = fs.readFileSync(file, 'utf8').trim(); if (!w) return; fs.writeFileSync(file, ''); if (COSMIC_KEYS.some(k => k[1] === w)) press(w); } catch { /* the next press */ } }); };
    listen('cockpit.key');
    const own = path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'cosmic/com.system76.CosmicSettings.Shortcuts/v1/custom');
    const old = fs.existsSync(own) ? fs.readFileSync(own, 'utf8') : '';
    // An earlier program may have left these very keys there, writing the same words to a file of its own: they stay as they are, and work here too.
    for (const name of new Set([...old.matchAll(/echo ([\w.]+) > \\"\$XDG_RUNTIME_DIR\/([\w-]+\.key)\\"/g)].filter(m => COSMIC_KEYS.some(k => k[1] === m[1])).map(m => m[2]))) if (name !== 'cockpit.key') listen(name);
    const done = path.join(dir, 'cosmic-keys'); if (fs.existsSync(done)) return; const next = withKeys(old);
    if (next) { fs.mkdirSync(path.dirname(own), { recursive: true }); if (old) fs.writeFileSync(own + '.before-cockpit', old); fs.writeFileSync(own + '.cockpit', next); fs.renameSync(own + '.cockpit', own); }
    fs.writeFileSync(done, '');
  } catch (e) { console.warn('cosmic keys', e); }
}

/** One Wayland message: the object, the request's number, and its arguments (numbers, or a string). */
export function wire(obj: number, op: number, ...args: (number | string)[]): Buffer {
  const body = Buffer.concat(args.map(a => {
    if (typeof a === 'number') { const b = Buffer.alloc(4); b.writeUInt32LE(a); return b; }
    const n = Buffer.byteLength(a) + 1, b = Buffer.alloc(4 + Math.ceil(n / 4) * 4); b.writeUInt32LE(n); b.write(a, 4); return b;
  }));
  const h = Buffer.alloc(8); h.writeUInt32LE(obj); h.writeUInt32LE((8 + body.length) * 65536 + op, 4); return Buffer.concat([h, body]);
}
const words = (b: Buffer, at: number) => b.subarray(at + 4, at + 3 + b.readUInt32LE(at)).toString();
/**
 * COSMIC pays no attention to an X window that asks to be always on top: the next window that is opened or pressed covers it. Its own
 * "sticky" windows do stay above the rest, so that is asked of it here, for the windows with this title (`on` false: no longer). The answer is whether it was found.
 */
export function above(title: string, on = true): Promise<boolean> {
  return new Promise(res => {
    const s = net.connect(path.resolve(process.env.XDG_RUNTIME_DIR ?? '', process.env.WAYLAND_DISPLAY || 'wayland-0'));
    let got: Buffer = Buffer.alloc(0), next = 3, round = 0, mgr = 0, info = 0, list = 0; const found: number[] = []; const has = new Map<string, [number, number]>();
    const end = (ok: boolean) => { clearTimeout(timer); s.destroy(); res(ok); }, timer = setTimeout(() => end(false), 2000);
    const bind = (name: string, v: number) => { const g = has.get(name); if (!g || g[1] < v) return 0; s.write(wire(2, 0, g[0], name, v, next)); return next++; };
    const sync = () => { s.write(wire(1, 0, next)); round = next++; };
    s.on('error', () => end(false)); s.on('connect', () => { s.write(wire(1, 1, 2)); sync(); });
    s.on('data', d => {
      got = Buffer.concat([got, d]);
      while (got.length >= 8) {
        const obj = got.readUInt32LE(0), op = got.readUInt16LE(4), n = got.readUInt16LE(6); if (n < 8) { end(false); return; } if (got.length < n) return; const m = got.subarray(8, n); got = got.subarray(n);
        if (obj === 1 && op === 0) { end(false); return; }   // it refused something
        else if (obj === 2 && op === 0) { const name = words(m, 4); has.set(name, [m.readUInt32LE(0), m.readUInt32LE(m.length - 4)]); }
        else if (list && obj >= 0xff000000 && op === 2 && words(m, 0) === title) found.push(obj);
        else if (obj === round) {
          if (!list) { list = bind('ext_foreign_toplevel_list_v1', 1); info = bind('zcosmic_toplevel_info_v1', 2); mgr = bind('zcosmic_toplevel_manager_v1', 3); if (!list || !info || !mgr) { end(false); return; } sync(); }
          else if (found.length && mgr) { for (const f of found) { s.write(wire(info, 1, next, f)); s.write(wire(mgr, on ? 11 : 12, next++)); } mgr = 0; sync(); }
          else { end(found.length > 0); return; }
        }
      }
    });
  });
}

/** What `fronts` can be asked: bring the cockpit, or another window of this program, to the front (the keyboard with it), hand the front back to the window that had it, list the other windows (null: COSMIC no longer answers), show one of them, or stop. */
export interface Fronts { take(name?: string): void; back(): void; all(): { id: string; title: string; app: string; small: boolean; front: boolean }[] | null; show(id: number): boolean; end(): void }
/**
 * Who is in front on COSMIC. An X program is told nothing about the desktop's own (Wayland) windows, and COSMIC ignores it when it asks for
 * the keyboard by itself: what is typed then goes on to the program behind it. Both go through COSMIC here. `tell` is called when a window
 * of another program comes to the front, except when `back` has put it there.
 */
export function fronts(title: string, tell: () => void): Fronts {
  const s = net.connect(path.resolve(process.env.XDG_RUNTIME_DIR ?? '', process.env.WAYLAND_DISPLAY || 'wayland-0'));
  let got: Buffer = Buffer.alloc(0), next = 4, list = 0, info = 0, mgr = 0, seat = 0, front = 0, last = 0, before = 0, given = 0, wanted = ''; const has = new Map<string, [number, number]>();
  const wins = new Map<number, { app: string; title: string; small: boolean }>(), handle = new Map<number, number>();   // by COSMIC's handle, and that handle by the window's
  const bind = (name: string, v: number) => { const g = has.get(name); if (!g || g[1] < v) return 0; s.write(wire(2, 0, g[0], name, v, next)); return next++; };
  const own = (name = title) => [...wins].find(([, w]) => w.title === name), ours = (h: number) => wins.get(h)?.app === own()?.[1].app;
  const show = (h: number) => { if (mgr && seat && !s.destroyed) s.write(wire(mgr, 2, h, seat)); };
  const take = (name = title) => { const o = own(name); wanted = o ? '' : name; if (o && front !== o[0]) show(o[0]); };   // one just opened may not be known yet
  const settle = () => {
    if (wanted) take(wanted); if (!front || front === last) return; const first = !last; last = front; if (ours(front)) return;
    const back = front === before && Date.now() - given < 1000; before = front; given = 0; if (!first && !back) tell();
  };
  s.on('error', () => s.destroy()); s.on('connect', () => s.write(Buffer.concat([wire(1, 1, 2), wire(1, 0, 3)])));
  s.on('data', d => {
    got = Buffer.concat([got, d]);
    while (got.length >= 8) {
      const obj = got.readUInt32LE(0), op = got.readUInt16LE(4), n = got.readUInt16LE(6); if (n < 8) { s.destroy(); return; } if (got.length < n) return; const m = got.subarray(8, n); got = got.subarray(n);
      if (obj === 1 && op === 0) { s.destroy(); return; }   // it refused something
      if (obj === 2 && op === 0) has.set(words(m, 4), [m.readUInt32LE(0), m.readUInt32LE(m.length - 4)]);
      else if (obj === 3) { seat = bind('wl_seat', 1); mgr = bind('zcosmic_toplevel_manager_v1', 1); info = bind('zcosmic_toplevel_info_v1', 2); list = info && bind('ext_foreign_toplevel_list_v1', 1); if (!list) { s.destroy(); return; } }
      else if (list && obj === list && op === 0) { const w = m.readUInt32LE(0); s.write(wire(info, 1, next, w)); handle.set(w, next); wins.set(next++, { app: '', title: '', small: false }); }
      else if (handle.has(obj)) {
        const h = handle.get(obj)!, w = wins.get(h)!;
        if (op === 2) w.title = words(m, 0); else if (op === 3) w.app = words(m, 0);
        else if (op === 0) { s.write(Buffer.concat([wire(h, 0), wire(obj, 0)])); wins.delete(h); handle.delete(obj); if (front === h) front = 0; if (before === h) before = 0; }
      }
      else if (wins.has(obj) && op === 8) {   // what state it is in; 1: minimised, 2: in front
        let on = false, small = false; for (let i = 4; i + 4 <= m.length; i += 4) { const is = m.readUInt32LE(i); if (is === 2) on = true; else if (is === 1) small = true; } wins.get(obj)!.small = small;
        if (on) front = obj; else if (front === obj) front = 0;
      }
      else if (obj === info && op === 2) settle();   // COSMIC has said all of it
    }
  });
  return { take, back: () => { if (before && ours(last)) { given = Date.now(); show(before); } },
    all: () => s.destroyed ? null : [...wins].filter(([, w]) => w.title && w.title !== title).map(([h, w]) => ({ id: String(h), title: w.title, app: w.app, small: w.small, front: h === front })),
    show: h => { const is = wins.has(h) && !s.destroyed; if (is) show(h); return is; }, end: () => s.destroy() };
}
