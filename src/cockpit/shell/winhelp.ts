// The small helper on Windows for what Electron can't do: the volume, media keys, what is playing, open windows and bringing one
// to the front. A PowerShell that stays only while one of those windows is open. It takes fixed commands and numbers, never code.
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';

const Script = String.raw`
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IVol { int a(); int b(); int c(); int d(); int SetScalar(float v, ref Guid g); int e(); int GetScalar(out float v); int f(); int g(); int h(); int i(); int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid g); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IDev { int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IEnum { int a(); int GetDefault(int flow, int role, out IDev d); }
[ComImport,Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Enumr {}
public class Pc {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32")] static extern bool EnumWindows(Each f, IntPtr l); [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h); [DllImport("user32")] static extern bool IsWindow(IntPtr h); [DllImport("user32")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n); [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32")] static extern int GetWindowLong(IntPtr h, int i); [DllImport("user32")] static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n); [DllImport("user32")] static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32")] static extern IntPtr GetForegroundWindow(); [DllImport("user32")] static extern void keybd_event(byte k, byte s, uint f, IntPtr x);
  static IVol Vol() { IDev d; ((IEnum)(object)new Enumr()).GetDefault(0, 1, out d); Guid g = typeof(IVol).GUID; object o; d.Activate(ref g, 23, IntPtr.Zero, out o); return (IVol)o; }
  public static float Get() { float v; Vol().GetScalar(out v); return v; } public static bool Muted() { bool m; Vol().GetMute(out m); return m; }
  public static void Set(float v) { Guid g = Guid.Empty; Vol().SetScalar(Math.Max(0f, Math.Min(1f, v)), ref g); } public static void Mute(bool m) { Guid g = Guid.Empty; Vol().SetMute(m, ref g); }
  public static void Key(byte k) { keybd_event(k, 0, 1, IntPtr.Zero); keybd_event(k, 0, 3, IntPtr.Zero); }
  public static List<string[]> List(uint skip) { var l = new List<string[]>(); IntPtr f = GetForegroundWindow(); EnumWindows((h, x) => { if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true; int ex = GetWindowLong(h, -20); if ((ex & 0x80) != 0) return true; int c; if (DwmGetWindowAttribute(h, 14, out c, 4) == 0 && c != 0) return true;
      var s = new StringBuilder(300); GetWindowText(h, s, 300); if (s.Length == 0) return true; uint p; GetWindowThreadProcessId(h, out p); if (p == skip) return true; l.Add(new[] { h.ToInt64().ToString(), s.ToString(), p.ToString(), IsIconic(h) ? "1" : "0", h == f ? "1" : "0" }); return true; }, IntPtr.Zero); return l; }
  public static bool Front(long n) { IntPtr h = new IntPtr(n); if (!IsWindow(h)) return false; if (IsIconic(h)) ShowWindow(h, 9); keybd_event(0x12, 0, 2, IntPtr.Zero); return SetForegroundWindow(h) || GetForegroundWindow() == h; }
}
'@
$mgr=$null; $asTask=$null
try { Add-Type -AssemblyName System.Runtime.WindowsRuntime; $null=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
  $asTask=([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*1' })[0] } catch {}
function Wait-Op($op,$type) { $t=$asTask.MakeGenericMethod($type).Invoke($null,@($op)); if($t.Wait(1500)){$t.Result}else{$null} }
function Get-Playing { $o=@{title='';artist='';state='';app=''}; if(-not $asTask){return $o}; try { if(-not $script:mgr){$script:mgr=Wait-Op ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])}
  $s=$script:mgr.GetCurrentSession(); if($s){ $p=Wait-Op ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]); $o.title=[string]$p.Title; $o.artist=[string]$p.Artist; $o.app=[string]$s.SourceAppUserModelId; $o.state=[string]$s.GetPlaybackInfo().PlaybackStatus } } catch {}; $o }
while(($line=[Console]::In.ReadLine()) -ne $null) {
  $a=$line.Split(' '); $r=$null
  try { switch($a[1]) {
    'media' { $r=Get-Playing; $r.volume=[Pc]::Get(); $r.muted=[Pc]::Muted() }
    'volume' { [Pc]::Set([float]([int]$a[2])/100); $r=@{ok=$true} }
    'mute' { [Pc]::Mute($a[2] -eq '1'); $r=@{ok=$true} }
    'key' { [Pc]::Key([byte][int]$a[2]); $r=@{ok=$true} }
    'windows' { $names=@{}; Get-Process | ForEach-Object { $names[[string]$_.Id]=$_.ProcessName }; $r=@{list=@([Pc]::List([uint32]$a[2]) | ForEach-Object { @{id=$_[0];title=$_[1];app=[string]$names[$_[2]];small=$_[3] -eq '1';front=$_[4] -eq '1'} })} }
    'front' { $r=@{ok=[Pc]::Front([long]$a[2])} }
  } } catch { $r=@{error=[string]$_.Exception.Message} }
  [Console]::Out.WriteLine($a[0]+' '+(ConvertTo-Json $r -Depth 4 -Compress)); [Console]::Out.Flush()
}`;

/** One PowerShell that stays open and answers numbered questions, a line each. It goes away after `rest` ms without questions. */
export function makeHelper(script: string, rest: number) {
  let child: ChildProcessWithoutNullStreams | null = null, n = 0, idle: NodeJS.Timeout | null = null; const waits = new Map<number, (v: any) => void>();
  const drop = () => { for (const w of [...waits.values()]) w(null); waits.clear(); };
  const start = () => {
    const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: 'pipe' }); let buf = '';
    c.stdout.setEncoding('utf8'); c.stdout.on('data', (d: string) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0;) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); const sp = l.indexOf(' '), w = waits.get(Number(l.slice(0, sp))); if (!w) continue; waits.delete(Number(l.slice(0, sp))); try { w(JSON.parse(l.slice(sp + 1))); } catch { w(null); } } });
    c.stderr.on('data', d => console.warn('pc helper', String(d).slice(0, 400))); const gone = () => { if (child === c) { child = null; drop(); } }; c.on('exit', gone); c.on('error', gone); c.stdin.on('error', gone); return c;
  };
  const stop = () => { if (idle) clearTimeout(idle); idle = null; const c = child; child = null; if (c) { c.stdin.end(); setTimeout(() => { if (c.exitCode === null) c.kill(); }, 500); } drop(); };
  /** Null when it doesn't answer. `cmd` is always one of our own fixed words, `arg` a whole number. */
  const ask = (cmd: string, arg = 0): Promise<any> => {
    const a = Math.trunc(Number(arg)); if (!Number.isSafeInteger(a)) return Promise.resolve(null); if (idle) clearTimeout(idle); idle = setTimeout(stop, rest); child ??= start(); const id = ++n;
    return new Promise(res => { const t = setTimeout(() => { if (waits.delete(id)) res(null); }, 9000); waits.set(id, v => { clearTimeout(t); res(v); }); child!.stdin.write(`${id} ${cmd} ${a}\n`); });
  };
  return { ask, stop };
}
const helper = makeHelper(Script, 30000);
export const stopHelper = helper.stop;
/** Asks the helper; null when it doesn't answer. It goes away after half a minute without questions. */
export const ask = (cmd: 'media' | 'volume' | 'mute' | 'key' | 'windows' | 'front', arg = 0): Promise<any> => helper.ask(cmd, arg);
