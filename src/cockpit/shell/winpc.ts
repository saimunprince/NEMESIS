// Windows' side of what electron/programs.ts and electron/live.ts do on Linux: the programs of the Start menu, the power, asking one to
// close, who is connected, what listens, and how the PC is. Fixed commands only; what the page sends is looked up in our own lists first.
import { execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Program } from './programs';

const Sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), PS = path.join(Sys, 'WindowsPowerShell\\v1.0\\powershell.exe');
const run = (cmd: string, args: string[], timeout: number) => new Promise<string | null>(res => execFile(cmd, args, { timeout, maxBuffer: 8e6, windowsHide: true }, (e, out) => res(e ? null : String(out))));
const shell = async (script: string, wait: number): Promise<any> => { const o = await run(PS, ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=New-Object Text.UTF8Encoding $false; ${script}`], wait); try { return o === null ? null : JSON.parse(o); } catch { return null; } };

/** Not programs: papers, web pages and removers that sit in the Start menu too. */
const NotOne = (name: string, id: string) => /^https?:/i.test(id) || /\.(txt|url|html?|chm|pdf|rtf|md|hlp)$/i.test(id) || /(^|\\)unins\w*\.exe$/i.test(id) || /^(uninstall|remove)\b|\buninstall(er)?$/i.test(name);
let known = new Set<string>();
/** Every shortcut of the Start menu, by its name: where it leads says what runs and whose picture it has. */
function links() {
  const by = new Map<string, string>(), walk = (d: string, deep: number) => { let l: fs.Dirent[] = []; try { l = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of l) { if (e.isDirectory()) { if (deep < 5) walk(path.join(d, e.name), deep + 1); } else if (/\.lnk$/i.test(e.name)) { const n = e.name.slice(0, -4).toLowerCase(); if (!by.has(n)) by.set(n, path.join(d, e.name)); } } };
  for (const r of [process.env.APPDATA, process.env.ProgramData]) if (r) walk(path.join(r, 'Microsoft\\Windows\\Start Menu\\Programs'), 0); return by;
}
/** `target`: where a shortcut leads. `icon`: a file's picture as a small data address. */
export async function programs(target: (lnk: string) => string, icon: (file: string) => Promise<string>): Promise<Program[] | null> {
  const l = await shell('ConvertTo-Json @(Get-StartApps | ForEach-Object { ,@([string]$_.Name,[string]$_.AppID) }) -Compress -Depth 3', 20_000); if (!Array.isArray(l)) return null; const at = links();
  const list = l.filter((x: any) => Array.isArray(x) && x[0] && x[1] && !NotOne(x[0], x[1])).map((x: any) => ({ name: String(x[0]).slice(0, 80), id: String(x[1]) })); known = new Set(list.map(x => x.id));
  const out = await Promise.all(list.map(async ({ name, id }): Promise<Program> => { const lnk = at.get(name.toLowerCase()), exe = lnk ? target(lnk) : ''; return { id, name, words: name, about: '', run: /\.exe$/i.test(exe) ? path.win32.basename(exe) : /([^\\]+\.exe)$/i.exec(id)?.[1] ?? '', icon: lnk ? await icon(/\.exe$/i.test(exe) ? exe : lnk).catch(() => '') : '' }; }));
  return out.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 400);
}
/** Explorer starts it, as the Start menu would: it is not the cockpit's child and stays when the cockpit closes. Its exit code says nothing. */
export const start = (id: string) => !known.has(id) ? Promise.resolve(null) : new Promise<{ ok: boolean }>(res => { const p = spawn(path.join(Sys, '..', 'explorer.exe'), ['shell:AppsFolder\\' + id], { detached: true, stdio: 'ignore', cwd: os.homedir() }); p.on('error', () => res({ ok: false })); p.on('spawn', () => res({ ok: true })); p.unref(); });

/** Restart and off give the open programs their usual chance to save: no /f here. */
export const Power: Record<string, [string, string[]]> = {
  lock: [path.join(Sys, 'rundll32.exe'), ['user32.dll,LockWorkStation']], restart: [path.join(Sys, 'shutdown.exe'), ['/r', '/t', '0']], off: [path.join(Sys, 'shutdown.exe'), ['/s', '/t', '0']],
  sleep: [PS, ['-NoProfile', '-NonInteractive', '-Command', "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.Application]::SetSuspendState('Suspend',$false,$false)"]],
};
export const power = async (what: string) => Object.hasOwn(Power, what) ? { ok: await run(...Power[what], 20_000) !== null } : null;

/** Windows' own, and shells with whatever runs in them: never offered to be closed. */
const Keep = /^(explorer|dwm|csrss|winlogon|services|lsass|svchost|sihost|ctfmon|taskmgr|taskhostw|system|systemsettings|applicationframehost|textinputhost|shellexperiencehost|startmenuexperiencehost|searchhost|searchapp|lockapp|widgets|runtimebroker|securityhealth\w*|cmd|powershell|pwsh|windowsterminal|openconsole|conhost|wsl\w*|bash|mintty|cockpit)$/i;
const own = path.basename(process.execPath).replace(/\.exe$/i, '').toLowerCase();
let open = new Map<string, number[]>(), openAt = 0, asking: Promise<void> | null = null;
/** The programs of this account that have a window, with their processes. Not looked for more than every fifteen seconds. */
export async function windowed(fresh = false): Promise<Map<string, number[]>> {
  if (fresh || Date.now() - openAt > 15_000) await (asking ??= (async () => {
    const me = process.pid, l = await shell(`$s=(Get-Process -Id ${me}).SessionId; ConvertTo-Json @(Get-Process | Where-Object { $_.SessionId -eq $s -and $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object { ,@([string]$_.ProcessName,[int]$_.Id) }) -Compress -Depth 3`, 9000), m = new Map<string, number[]>();
    if (Array.isArray(l)) for (const [name, id] of l) if (typeof name === 'string' && Number.isInteger(id) && id !== me && name.toLowerCase() !== own && !Keep.test(name)) m.set(name, [...(m.get(name) ?? []), id]); open = m; openAt = Date.now();
  })().finally(() => { asking = null; })); return open;
}
/** Asks its windows to close, as their own cross does: it may still ask to save, or stay. Never by force. */
export async function end(name: string): Promise<{ ok: boolean } | null> {
  if (Keep.test(name)) return null; const ids = (await windowed(true)).get(name); if (!ids?.length) return { ok: false };
  return { ok: await run(path.join(Sys, 'taskkill.exe'), ids.flatMap(i => ['/PID', String(i)]), 8000) !== null };
}

const names = async () => { const m = new Map<number, string>(), o = await run(path.join(Sys, 'tasklist.exe'), ['/FO', 'CSV', '/NH'], 8000); for (const l of (o ?? '').split('\n')) { const x = /^"([^"]+)","(\d+)"/.exec(l); if (x) m.set(Number(x[2]), x[1].replace(/\.exe$/i, '')); } return m; };
/** The lines of `netstat -ano` for TCP. Its words for a state are in the PC's language, so what listens is known by having nobody at the other end. */
export function lines(out: string) { return out.split('\n').flatMap(l => { const m = /^\s*TCP\s+(\S+):(\d+)\s+(\S+):(\d+)\s+(?:(\S+)\s+)?(\d+)\s*$/.exec(l); return m ? [{ here: m[1], port: Number(m[2]), to: m[3].replace(/^\[|\]$|%.*$/g, ''), far: Number(m[4]), state: m[5] ?? '', pid: Number(m[6]) }] : []; }); }
const table = async () => { const [o, n] = await Promise.all([run(path.join(Sys, 'netstat.exe'), ['-ano', '-p', 'TCP'], 9000), names()]); if (o === null) return null; const six = await run(path.join(Sys, 'netstat.exe'), ['-ano', '-p', 'TCPv6'], 9000); return { l: lines(o + '\n' + (six ?? '')), n }; };
export function talkers(l: ReturnType<typeof lines>, n: Map<number, string>) {
  const by = new Map<string, { name: string; n: number; to: string[] }>();
  for (const x of l) { const to = x.to.replace(/^::ffff:/, ''); if (!x.far || !x.pid || /WAIT|SYN|CLOS|LAST/i.test(x.state) || /^127\.|^::1$/.test(to)) continue; const name = n.get(x.pid) ?? '', g = by.get(name) ?? { name, n: 0, to: [] }; g.n++; if (!g.to.includes(to)) g.to.push(to); by.set(name, g); }
  return { apps: [...by.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).slice(0, 60) };
}
export function doors(l: ReturnType<typeof lines>, n: Map<number, string>) {
  const by = new Map<number, { port: number; name: string; wide: boolean }>();
  for (const x of l) { if (x.far) continue; const name = x.pid === 4 ? '' : n.get(x.pid) ?? '', g = by.get(x.port) ?? { port: x.port, name: '', wide: false }; g.name ||= name; g.wide ||= !/^(127\.|\[::1\]|\[::ffff:127\.)/.test(x.here); by.set(x.port, g); }
  return { doors: [...by.values()].sort((a, b) => Number(b.wide) - Number(a.wide) || a.port - b.port).slice(0, 200) };
}
export const talk = async () => { const t = await table(); return t && talkers(t.l, t.n); };
export const listening = async () => { const t = await table(); return t && doors(t.l, t.n); };

/** Updates Windows already knows of (it is not made to look online), services that should run and stopped with a fault, and whether a restart waits. */
export async function health() {
  const [up, bad] = await Promise.all([
    shell("$s=(New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher(); $s.Online=$false; ConvertTo-Json ([int]$s.Search('IsInstalled=0 and IsHidden=0').Updates.Count)", 25_000),
    shell("$r=Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired'; $f=@(Get-CimInstance Win32_Service -Filter \"StartMode='Auto' AND State='Stopped' AND ExitCode<>0 AND ExitCode<>1077\" | ForEach-Object { [string]$_.DisplayName }); ConvertTo-Json @{r=$r;f=$f} -Compress", 15_000)]);
  return up === null && bad === null ? null : { updates: Number.isInteger(up) ? up as number : null, failed: Array.isArray(bad?.f) ? (bad.f as unknown[]).map(String).slice(0, 20) : null, restart: bad?.r === true };
}
