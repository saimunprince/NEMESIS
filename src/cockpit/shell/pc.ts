// Working on this PC for the owner: files and folders, sound and media, the clipboard, open windows, programs and power, other programs' notices. Each is off until the owner
// allows it in its own window, and this side refuses while it is off. Nothing here deletes, moves, renames or sends anything,
// and a backend can't reach it: only the owner's own presses do.
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Fronts } from './cosmic';
import { Landed } from './landed';
import { end } from './live';
import { Ear, type Told } from './others';
import { power, programs, start } from './programs';
import { look, stopWalks } from './walk';
import * as wpc from './winpc';

export type Right = 'files' | 'media' | 'clipboard' | 'windows' | 'programs' | 'others';
export const Rights: Right[] = ['files', 'media', 'clipboard', 'windows', 'programs', 'others'];
export interface Host {
  dir: string; folder(name: string): string; open(p: string): Promise<string>; reveal(p: string): void; small(file: string): string; /** Windows: where a shortcut leads, and a file's picture. */ target?(lnk: string): string; icon?(file: string): Promise<string>; told(n: Told): void; /** COSMIC: its own list of the windows. */ desk?(): Fronts | null;
  clip: { text(): Promise<string>; set(t: string): Promise<void>; secret(): Promise<boolean> };
  ask(cmd: 'media' | 'volume' | 'mute' | 'key' | 'windows' | 'front', arg?: number): Promise<any>; stop(): void;
}
/** Files that would run something: they are shown in their folder instead of opened. */
const Runs = /\.(exe|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|msi|msp|scr|pif|cpl|hta|lnk|url|reg|jar|appref-ms|application|gadget|msc|inf|sh|run|appimage|desktop|py|pyw|deb|rpm|chm|scf|settingcontent-ms|iso|img|vhd|vhdx|xll|ade|adp|diagcab|appinstaller|msix|appx|library-ms|search-ms|website)$/i;
/** The name as Windows will read it: it drops closing dots and spaces ("x.exe." is x.exe) and a stream name after a colon. */
export const named = (p: string) => path.basename(p).replace(/:.*$/s, '').replace(/[. ]+$/, '');
const run = (cmd: string, args: string[], wait = 4000) => new Promise<string | null>(res => execFile(cmd, args, { timeout: wait, maxBuffer: 8e6, windowsHide: true }, (e, out) => res(e ? null : String(out))));
/** What `du` prints, by the name of each thing directly in `dir`. */
export const sizes = (out: string, dir: string) => { const by: Record<string, number> = {}, top = dir.endsWith('/') ? dir : dir + '/'; for (const l of out.split('\0')) { const m = /^(\d+)\t(.+)$/s.exec(l); if (m && m[2].startsWith(top) && m[2].length > top.length) by[m[2].slice(top.length)] = Number(m[1]); } return by; };
/** What `find` prints, newest first or biggest first. */
export const found = (out: string, by: 'time' | 'size' = 'time') => out.split('\0').flatMap(l => { const m = /^(\w)\t(\d+)\t([\d.]+)\t(.+)$/s.exec(l); return m ? [{ name: path.basename(m[4]), dir: m[1] === 'd', size: Number(m[2]), time: Number(m[3]) * 1000, path: m[4] }] : []; }).sort((a, b) => b[by] - a[by]).slice(0, 200);
/** Where the sound can go and which programs make some, from what `pactl -f json` prints. An output is called by its socket ("Headphones"), or by its own name when two share that. */
export function mixer(sinks: string, inputs: string, now: string) {
  const read = (s: string): any[] => { try { const l = JSON.parse(s); return Array.isArray(l) ? l : []; } catch { return []; } }, vol = (v: any) => { const l = Object.values(v ?? {}).map((c: any) => parseInt(c?.value_percent) || 0); return l.length ? Math.max(...l) / 100 : 0; };
  const outs = read(sinks).filter(s => typeof s?.name === 'string').map(s => ({ id: s.name as string, long: String(s.description ?? s.name), name: String(s.ports?.find((p: any) => p.name === s.active_port)?.description ?? s.description ?? s.name), on: s.name === now }));
  return { outs: outs.slice(0, 8).map(({ long, ...o }) => ({ ...o, name: outs.filter(x => x.name === o.name).length > 1 ? long : o.name })), apps: read(inputs).filter(a => Number.isInteger(a?.index)).slice(0, 20).map(a => ({ id: a.index as number, name: String(a.properties?.['application.name'] ?? a.properties?.['media.name'] ?? '?').slice(0, 80), what: String(a.properties?.['media.name'] ?? '').slice(0, 120), volume: vol(a.volume), muted: a.mute === true })) };
}
/** The player to show, from `playerctl -a`: the one that plays, otherwise the first. Without this playerctl turns to any that is open, a silent browser too. */
export const playing = (out: string) => { const l = out.split('\n').filter(Boolean).map(x => x.split('\t')); return l.find(x => x[0] === 'Playing') ?? l.find(x => x[0] === 'Paused') ?? l[0] ?? []; };
/** Why a look failed: the program for it is not installed. Otherwise null. */
const lacks = async (cmd: string) => await run('which', [cmd]) === null ? { missing: cmd } : null;

export class Pc {
  private on = new Set<Right>(); private clips: string[] = []; private timer: NodeJS.Timeout | null = null; private last = ''; private player = '';
  constructor(private h: Host, private platform = process.platform) { try { for (const r of JSON.parse(fs.readFileSync(this.file, 'utf8'))) if (Rights.includes(r)) this.on.add(r); } catch { /* nothing is allowed yet */ } this.ear = new Ear(n => h.told(n)); this.landed = new Landed(n => h.told(n)); this.watch(); if (this.on.has('others')) this.ear.start(); this.wait(); }
  private ear: Ear; private landed: Landed;
  /** Downloads are watched while Files is allowed. A PC without such a folder answers with the home folder: that one is not. */
  private wait() { this.landed.stop(); if (this.on.has('files')) try { const d = this.h.folder('downloads'); if (d !== this.h.folder('home')) this.landed.start(d); } catch { /* no such folder */ } }
  /** the cockpit closes: what still runs for it goes too. */
  stop() { this.ear.stop(); this.landed.stop(); stopWalks(); }
  private get file() { return path.join(this.h.dir, 'access.json'); }
  allowed(r: Right) { return this.on.has(r); }
  allow(r: Right, on: boolean) {
    if (!Rights.includes(r)) return false; if (on) this.on.add(r); else this.on.delete(r); try { fs.mkdirSync(this.h.dir, { recursive: true }); fs.writeFileSync(this.file, JSON.stringify([...this.on])); } catch (e) { console.warn('access', e); }
    if (r === 'others') { if (on) this.ear.start(); else this.ear.stop(); } if (r === 'files') this.wait(); if (r === 'clipboard') this.watch(); if (!on && (r === 'media' || r === 'windows') && !this.on.has('media') && !this.on.has('windows')) this.h.stop(); return this.on.has(r);
  }
  /** One request from the page. { off: true } while it isn't allowed, null when it can't be done. */
  async do(r: Right, what: string, arg: unknown): Promise<unknown> {
    if (!Rights.includes(r)) return null; if (!this.on.has(r)) return { off: true };
    try { switch (r) { case 'files': return await this.files(what, String(arg ?? '')); case 'media': return await this.media(what, arg); case 'clipboard': return await this.clipboard(what, Number(arg)); case 'windows': return await this.windows(what, String(arg ?? ''));
      case 'others': return { on: this.ear.on };
      case 'programs': if (this.platform === 'win32') { if (what === 'list') { const items = await wpc.programs(this.h.target ?? (() => ''), this.h.icon ?? (async () => '')); return items && { items }; } return what === 'start' ? await wpc.start(String(arg)) : what === 'power' ? await wpc.power(String(arg)) : what === 'end' ? await end(String(arg)) : null; }
        return what === 'list' ? { items: await programs(arg === 'bn' ? 'bn' : 'en', this.h.small) } : what === 'start' ? await start(String(arg)) : what === 'power' ? await power(String(arg)) : what === 'end' ? await end(String(arg)) : null; } } catch (e) { return { error: String((e as Error)?.message ?? e).slice(0, 200) }; }
  }

  private async files(what: string, at: string) {
    if (what === 'places') {
      const l: { name: string; path: string }[] = []; for (const n of ['home', 'desktop', 'documents', 'downloads', 'pictures']) try { l.push({ name: n, path: this.h.folder(n) }); } catch { /* not on this PC */ }
      if (this.platform === 'win32') for (const d of 'CDEFGH') try { fs.accessSync(d + ':\\'); l.push({ name: d + ':', path: d + ':\\' }); } catch { /* no such drive */ } else l.push({ name: '/', path: '/' }); return l.slice(0, 11);
    }
    if (what === 'find') {   // Linux: names with every one of these words in them, anywhere in the home folder except what is hidden. After ten seconds it is what was found so far. A single * asks for the biggest files, the hidden ones too.
      const big = at === '*', words = big ? [] : at.replace(/[\0/]/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 6).map(w => `*${w.replace(/[*?[\]\\]/g, '\\$&')}*`); if (!big && !words.length) return null;
      if (this.platform === 'win32') { const r = await look({ what: big ? 'big' : 'find', at: this.h.folder('home'), words: at.trim().split(/\s+/).slice(0, 6), wait: big ? 60_000 : 10_000 }); return r?.items ? { items: r.items } : null; }
      const out = await new Promise<string>(res => execFile('nice', ['-n', '10', 'find', this.h.folder('home'), '-xdev', '-mindepth', '1', ...(big ? ['-type', 'f', '-size', '+50M'] : ['(', '-name', '.*', '-o', '-name', 'node_modules', ')', '-prune', '-o', ...words.flatMap(w => ['-iname', w])]), '-printf', '%y\t%s\t%T@\t%p\\0'], { timeout: big ? 60_000 : 10_000, maxBuffer: 4e6 }, (_e, o) => res(String(o)))); return { items: found(out, big ? 'size' : 'time') };
    }
    if (!path.isAbsolute(at) || at.includes('\0') || /^[\\/]{2}/.test(at)) return null;   // no network addresses: they could send the owner's sign-in away
    const p = path.normalize(at);
    if (what === 'list') {
      const up = path.dirname(p), all = await fs.promises.readdir(p, { withFileTypes: true }), l = all.filter(e => !e.name.startsWith('.') && !e.name.startsWith('$') && !/^(desktop\.ini|thumbs\.db|ntuser\..*)$/i.test(e.name)).map(e => ({ name: e.name, dir: e.isDirectory() }));
      l.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true })); const some = l.slice(0, 500);
      const items = await Promise.all(some.map(async e => { let size = -1, time = 0; try { const s = await fs.promises.stat(path.join(p, e.name)); size = s.size; time = s.mtimeMs; if (s.isDirectory()) e.dir = true; } catch { /* no reading */ } return { ...e, path: path.join(p, e.name), size, time }; }));
      return { path: p, up: up === p ? '' : up, count: l.length, items };
    }
    // Linux: what each thing in the folder takes, folders with all that is in them. Its own disk only, at the lowest priority; what may not be read is left out.
    if (what === 'sizes') { if (this.platform === 'win32') { const r = await look({ what: 'sizes', at: p, wait: 90_000 }); return r?.sizes ? { sizes: r.sizes } : null; } const out = await run('sh', ['-c', 'nice -n 19 du -x -0 -a -B1 --max-depth=1 -- "$1" 2>/dev/null; true', 'sh', p], 90_000); return out ? { sizes: sizes(out, p) } : null; }
    if (what === 'open') { const s = await fs.promises.stat(p); if (s.isDirectory()) return { error: await this.h.open(p) }; if (Runs.test(named(p)) || this.platform !== 'win32' && s.mode & 0o111) { this.h.reveal(p); return { shown: true }; } return { error: await this.h.open(p) }; }
    if (what === 'show') { await fs.promises.stat(p); this.h.reveal(p); return { shown: true }; } return null;
  }

  private async media(what: string, arg: unknown) {
    const n = Number(arg), which = this.player ? ['-p', this.player] : [];
    const keys: Record<string, number> = { next: 0xb0, prev: 0xb1, play: 0xb3 };
    if (this.platform === 'win32') { if (what === 'now') return this.h.ask('media'); if (what === 'volume') return this.h.ask('volume', Math.min(100, Math.max(0, Math.round(n) || 0))); if (what === 'mute') return this.h.ask('mute', n ? 1 : 0); return keys[what] ? this.h.ask('key', keys[what]) : null; }
    if (what === 'now') {
      const [sinks, inputs, def, v, m, p] = await Promise.all([run('pactl', ['-f', 'json', 'list', 'sinks']), run('pactl', ['-f', 'json', 'list', 'sink-inputs']), run('pactl', ['get-default-sink']), run('pactl', ['get-sink-volume', '@DEFAULT_SINK@']), run('pactl', ['get-sink-mute', '@DEFAULT_SINK@']), run('playerctl', ['-a', 'metadata', '--format', '{{status}}\t{{title}}\t{{artist}}\t{{position}}\t{{mpris:length}}\t{{playerInstance}}'])]); if (v === null && p === null) return lacks('playerctl');
      const [state = '', title = '', artist = '', at = '', long = '', name = ''] = playing(p ?? ''); this.player = name; return { state, title, artist, app: name.replace(/^org\.mpris\.MediaPlayer2\./, '').split('.')[0], volume: Number(/(\d+)%/.exec(v ?? '')?.[1] ?? 0) / 100, muted: /yes/.test(m ?? ''), at: (Number(at) || 0) / 1e6, long: (Number(long) || 0) / 1e6, ...mixer(sinks ?? '', inputs ?? '', (def ?? '').trim()) };
    }
    if (what === 'volume') return run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', `${Math.min(100, Math.max(0, Math.round(n) || 0))}%`]).then(x => ({ ok: x !== null })); if (what === 'mute') return run('pactl', ['set-sink-mute', '@DEFAULT_SINK@', n ? '1' : '0']).then(x => ({ ok: x !== null }));
    if (what === 'out') return /^[\w][\w.\-:]*$/.test(String(arg)) ? run('pactl', ['set-default-sink', String(arg)]).then(x => ({ ok: x !== null })) : null;
    const one = /^(\d{1,9}):(\d{1,3})$/.exec(String(arg)); if (one && what === 'app') return run('pactl', ['set-sink-input-volume', one[1], `${Math.min(100, Number(one[2]))}%`]).then(x => ({ ok: x !== null })); if (one && what === 'hush') return run('pactl', ['set-sink-input-mute', one[1], one[2] === '1' ? '1' : '0']).then(x => ({ ok: x !== null }));
    if (what === 'seek') return Number.isFinite(n) && n >= 0 ? run('playerctl', [...which, 'position', n.toFixed(1)]).then(x => ({ ok: x !== null })) : null;
    const cmd = ({ next: 'next', prev: 'previous', play: 'play-pause' } as Record<string, string>)[what]; return cmd ? run('playerctl', [...which, cmd]).then(x => ({ ok: x !== null })) : null;
  }

  // The clipboard's last texts, in memory only: gone when the cockpit closes or this is turned off. What a password manager marks as secret is left out.
  private watch() { if (this.timer) clearInterval(this.timer); this.timer = null; if (!this.on.has('clipboard')) { this.clips = []; this.last = ''; return; } void this.look(); this.timer = setInterval(() => void this.look(), 1200); this.timer.unref?.(); }
  async look() { try { const t = await this.h.clip.text(); if (!t || t === this.last || t.length > 200_000 || await this.h.clip.secret() || !this.on.has('clipboard')) return; this.last = t; if (t.trim()) this.clips = [t, ...this.clips.filter(x => x !== t)].slice(0, 30); } catch { /* in use by another program */ } }
  private async clipboard(what: string, i: number) {
    if (what === 'list') return { items: this.clips.map(t => ({ text: t.slice(0, 240), size: t.length })) }; if (what === 'clear') { this.clips = []; return { ok: true }; }
    if (what === 'copy') { const t = this.clips[i]; if (t == null) return null; this.last = t; await this.h.clip.set(t); this.clips = [t, ...this.clips.filter(x => x !== t)]; return { ok: true }; } return null;
  }

  private async windows(what: string, id: string) {
    if (this.platform === 'win32') { if (what === 'list') return this.h.ask('windows', process.pid); return what === 'front' && /^\d{1,15}$/.test(id) ? this.h.ask('front', Number(id)) : null; }
    const desk = this.h.desk?.(), all = desk?.all(); if (all) return what === 'list' ? { list: all.map(w => ({ ...w, app: /^chrome-/.test(w.app) ? 'chrome' : w.app.split('.').pop() })) } : what === 'front' ? { ok: desk!.show(Number(id)) } : null;   // wmctrl sees no Wayland windows
    if (what === 'list') { const o = await run('wmctrl', ['-lx']); return o === null ? await lacks('wmctrl') : { part: process.env.XDG_SESSION_TYPE === 'wayland', list: o.split('\n').map(l => /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\S+)\s+\S+\s+(.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m && m[2] !== '-1').map(m => ({ id: String(parseInt(m[1], 16)), title: m[4], app: m[3].split('.').pop(), small: false, front: false })) }; }
    return what === 'front' && /^\d{1,15}$/.test(id) ? run('wmctrl', ['-ia', '0x' + Number(id).toString(16)]).then(x => ({ ok: x !== null })) : null;
  }
}
