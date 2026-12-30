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
 * "sticky" windows do stay above the rest, so that is asked of it here, for the windows with this title. The answer is whether it was found.
 */
export function above(title: string): Promise<boolean> {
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
          else if (found.length && mgr) { for (const f of found) { s.write(wire(info, 1, next, f)); s.write(wire(mgr, 11, next++)); } mgr = 0; sync(); }
          else { end(found.length > 0); return; }
        }
      }
    });
  });
}
