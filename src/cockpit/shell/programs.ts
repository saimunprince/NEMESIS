// The programs installed here (Linux: the .desktop files every menu is made of), starting one, and the power of the PC.
// Only what is in that list is ever started; no command comes from the page.
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface Program { id: string; name: string; /** Its name in English and what it says it is, for finding it. */ words: string; about: string; icon: string; /** The name of the file it runs. */ run: string }
/** What a .desktop file says, or null when it is not for the menu. `lang`: whose names to prefer; `here`: the desktop's names. */
export function parse(text: string, lang: string, here: string[]): { name: string; words: string; about: string; icon: string; run: string } | null {
  const v: Record<string, string> = {}; let on = false; for (const l of text.split(/\r?\n/)) { if (l.startsWith('[')) { on = l.trim() === '[Desktop Entry]'; continue; } const m = on && /^([\w-]+(?:\[[^\]]+\])?)\s*=\s*(.*)$/.exec(l); if (m) v[m[1]] ??= m[2].trim(); }
  const list = (k: string) => (v[k] ?? '').split(';').filter(Boolean), only = list('OnlyShowIn'), said = (k: string) => v[`${k}[${lang}]`] || v[k] || '';
  if (v.Type !== 'Application' || !v.Name || !v.Exec || v.NoDisplay === 'true' || v.Hidden === 'true' || only.length && !only.some(d => here.includes(d)) || list('NotShowIn').some(d => here.includes(d))) return null;
  return { name: said('Name').slice(0, 80), words: [v.Name, v.GenericName, ...list('Keywords')].filter(Boolean).join(' ').slice(0, 300), about: (said('GenericName') || said('Comment')).slice(0, 120), icon: v.Icon ?? '', run: path.basename(v.Exec.replace(/^env\s+(\S+=\S*\s+)*/, '').split(/\s/)[0].replace(/"/g, '')) };
}
const roots = () => [process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean)];
const Themes = ['hicolor', 'Pop', 'Yaru', 'Adwaita'];
/** Makes a big picture file a small data address. */
type Small = (file: string) => string;
const seen = new Map<string, string>();
async function picture(name: string, dirs: string[], small: Small): Promise<string> { const had = seen.get(name); if (had != null) return had; const got = await look(name, dirs, small); seen.set(name, got); return got; }
async function look(name: string, dirs: string[], small: Small): Promise<string> {
  if (!name) return ''; const at = path.isAbsolute(name) ? [name] : [...dirs.flatMap(d => Themes.flatMap(t => ['48x48', '64x64', 'scalable', '128x128', '32x32', '256x256'].flatMap(s => ['.png', '.svg'].map(x => path.join(d, 'icons', t, s, 'apps', name + x))))), `/usr/share/pixmaps/${name}.png`, `/usr/share/pixmaps/${name}.svg`];
  for (const f of at) { const kind = /\.(png|svg)$/.exec(f)?.[1]; if (kind) try { if ((await fs.promises.stat(f)).size < 60_000) return `data:image/${kind === 'svg' ? 'svg+xml' : 'png'};base64,` + (await fs.promises.readFile(f)).toString('base64'); else if (kind === 'png') return small(f); } catch { /* not in this size */ } }
  return '';
}
let known = new Map<string, string>();
export async function programs(lang: string, small: Small = () => ''): Promise<Program[]> {
  const here = (process.env.XDG_CURRENT_DESKTOP ?? '').split(':'), dirs = roots(), found = new Map<string, string>();
  const walk = async (dir: string, pre: string) => { for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) { if (e.isDirectory()) await walk(path.join(dir, e.name), pre + e.name + '-'); else if (e.name.endsWith('.desktop') && !found.has(pre + e.name)) found.set(pre + e.name, path.join(dir, e.name)); } };
  for (const d of dirs) await walk(path.join(d, 'applications'), '');   // the owner's own come first and stand over the system's
  const out: Program[] = []; for (const [id, file] of found) { const p = parse(await fs.promises.readFile(file, 'utf8').catch(() => ''), lang, here); if (p) out.push({ ...p, id, icon: await picture(p.icon, dirs, small) }); }
  known = found; return out.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 400);
}
/** Runs it on its own: it stays when the cockpit closes, and nothing of the cockpit's surroundings goes with it. */
const go = (cmd: string, args: string[]) => new Promise<{ ok: boolean } | { missing: string }>(res => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ELECTRON|CHROME)_/.test(k))), p = spawn(cmd, args, { detached: true, stdio: 'ignore', env, cwd: os.homedir() });
  p.on('error', () => res({ missing: cmd })); p.on('exit', c => res({ ok: c === 0 })); p.unref(); setTimeout(() => res({ ok: true }), 4000).unref?.();
});
export const start = async (id: string) => { const f = known.get(id); return f ? go('gio', ['launch', f]) : null; };
const Power: Record<string, [string, string[]]> = { lock: ['loginctl', ['lock-session']], sleep: ['systemctl', ['suspend']], restart: ['systemctl', ['reboot']], off: ['systemctl', ['poweroff']] };
export const power = async (what: string) => Object.hasOwn(Power, what) ? go(...Power[what]) : null;
