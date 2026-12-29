// The computer's readings on Windows, from one small helper that stays open while they are being asked for. The library used before
// started new PowerShell, netsh and cmd programs for every look (over a hundred in eight seconds), which kept the processor busy and
// made the animation stutter. This one asks Windows directly. Read-only: fixed commands, no arguments that reach a command line.
import { makeHelper } from './winhelp';

const Script = String.raw`
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
Add-Type -TypeDefinition @'
using System; using System.IO; using System.Collections.Generic; using System.Diagnostics; using System.Net.NetworkInformation; using System.Net.Sockets; using System.Runtime.InteropServices;
public class Rd {
  [DllImport("ntdll")] static extern int NtQuerySystemInformation(int c, IntPtr b, int n, out int need);
  [StructLayout(LayoutKind.Sequential)] struct Pow { public byte Ac, Flag, Life, Saver; public int Left, Full; } [DllImport("kernel32")] static extern bool GetSystemPowerStatus(out Pow p);
  static bool Real(NetworkInterface n) { return n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback && n.NetworkInterfaceType != NetworkInterfaceType.Tunnel; }
  static bool Out(NetworkInterface n) { foreach (var g in n.GetIPProperties().GatewayAddresses) if (g.Address.ToString() != "0.0.0.0" && g.Address.ToString() != "::") return true; return false; }
  static List<NetworkInterface> Cards() { var all = new List<NetworkInterface>(); var o = new List<NetworkInterface>(); foreach (var n in NetworkInterface.GetAllNetworkInterfaces()) if (Real(n)) { all.Add(n); if (Out(n)) o.Add(n); } return o.Count > 0 ? o : all; }
  public static long[] Net() { long d = 0, u = 0; foreach (var n in Cards()) { var s = n.GetIPStatistics(); d += s.BytesReceived; u += s.BytesSent; } return new long[] { d, u }; }
  public static string[] Card() { foreach (var n in Cards()) { string ip = ""; foreach (var a in n.GetIPProperties().UnicastAddresses) if (a.Address.AddressFamily == AddressFamily.InterNetwork) { ip = a.Address.ToString(); break; } if (ip == "") continue;
      return new string[] { n.Description, n.NetworkInterfaceType == NetworkInterfaceType.Wireless80211 ? "wireless" : "wired", ip, (Math.Max(0, n.Speed) / 1000000).ToString() }; } return null; }
  public static int[] Battery() { Pow p; if (!GetSystemPowerStatus(out p) || (p.Flag & 128) != 0 || p.Flag == 255 || p.Life > 100) return new int[] { -1, 0 }; return new int[] { p.Life, p.Ac == 1 ? 1 : 0 }; }
  static Dictionary<string, long> gpu = new Dictionary<string, long>(); static long gpuAt; static PerformanceCounterCategory cat;
  // the busiest engine of the graphics card since the last look, all programs together, 0..1
  public static double Gpu() { try { if (cat == null) cat = new PerformanceCounterCategory("GPU Engine"); var c = cat.ReadCategory()["Utilization Percentage"]; var now = new Dictionary<string, long>(); var sum = new Dictionary<string, double>(); long at = 0;
      foreach (InstanceData i in c.Values) { string k = i.InstanceName; now[k] = i.RawValue; at = i.Sample.TimeStamp100nSec; long was; if (gpuAt == 0 || !gpu.TryGetValue(k, out was)) continue; int e = k.IndexOf("_luid_"); string eng = e < 0 ? k : k.Substring(e); double v; sum.TryGetValue(eng, out v); sum[eng] = v + Math.Max(0, i.RawValue - was); }
      double most = 0; foreach (var v in sum.Values) most = Math.Max(most, v); double r = gpuAt > 0 && at > gpuAt ? Math.Min(1, most / (at - gpuAt)) : 0; gpu = now; gpuAt = at; return r; } catch { return 0; } }
  public static List<object[]> Drives() { var l = new List<object[]>(); foreach (var d in DriveInfo.GetDrives()) { try { if ((d.DriveType == DriveType.Fixed || d.DriveType == DriveType.Removable) && d.IsReady) l.Add(new object[] { d.Name.Substring(0, 1), d.TotalSize - d.TotalFreeSpace, d.TotalSize }); } catch { } } return l; }
  static Dictionary<long, long> cpu = new Dictionary<long, long>(); static long cpuAt; public static int Count;
  // every program by name: its share of the whole processor since the last look (percent), memory in bytes, how many run
  public static List<object[]> Apps() {
    int size = 1 << 20, need; IntPtr b = Marshal.AllocHGlobal(size); try { while (NtQuerySystemInformation(5, b, size, out need) == unchecked((int)0xC0000004)) { Marshal.FreeHGlobal(b); size = Math.Max(size * 2, need + 65536); b = Marshal.AllocHGlobal(size); }
      var now = new Dictionary<long, long>(); var by = new Dictionary<string, double[]>(); long at = DateTime.UtcNow.Ticks; double span = cpuAt > 0 ? (double)(at - cpuAt) * Environment.ProcessorCount : 0; int count = 0; IntPtr p = b;
      for (;;) { int next = Marshal.ReadInt32(p); long pid = Marshal.ReadInt64(p, 80); if (pid != 0) { count++; long t = Marshal.ReadInt64(p, 40) + Marshal.ReadInt64(p, 48), key = pid ^ Marshal.ReadInt64(p, 32), was; now[key] = t; int len = Marshal.ReadInt16(p, 56) / 2; IntPtr nm = Marshal.ReadIntPtr(p, 64); string name = len > 0 && nm != IntPtr.Zero ? Marshal.PtrToStringUni(nm, len) : "System"; if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) name = name.Substring(0, name.Length - 4);
          double[] g; if (!by.TryGetValue(name, out g)) by[name] = g = new double[3]; if (span > 0 && cpu.TryGetValue(key, out was)) g[0] += Math.Max(0, t - was) / span * 100; g[1] += Marshal.ReadInt64(p, 144); g[2]++; } if (next == 0) break; p = IntPtr.Add(p, next); }
      cpu = now; cpuAt = at; Count = count; var l = new List<object[]>(); foreach (var e in by) l.Add(new object[] { e.Key, e.Value[0], e.Value[1], e.Value[2] }); l.Sort((x, y) => { int c = ((double)y[1]).CompareTo((double)x[1]); return c != 0 ? c : ((double)y[2]).CompareTo((double)x[2]); }); if (l.Count > 80) l.RemoveRange(80, l.Count - 80); return l; } finally { Marshal.FreeHGlobal(b); } }
}
'@
while(($line=[Console]::In.ReadLine()) -ne $null) {
  $a=$line.Split(' '); $r=$null
  try { switch($a[1]) {
    'net' { $r=@{net=[Rd]::Net()} }
    'slow' { $r=@{gpu=[Rd]::Gpu();battery=[Rd]::Battery()} }
    'drives' { $r=@{list=@([Rd]::Drives() | ForEach-Object { ,@($_) })} }
    'card' { $r=@{card=[Rd]::Card()} }
    'apps' { $r=@{list=@([Rd]::Apps() | ForEach-Object { ,@($_) });count=[Rd]::Count} }
  } } catch { $r=@{error=[string]$_.Exception.Message} }
  [Console]::Out.WriteLine($a[0]+' '+(ConvertTo-Json $r -Depth 4 -Compress)); [Console]::Out.Flush()
}`;

const reader = makeHelper(Script, 60000);
export const stopReader = reader.stop;
const get = async (cmd: 'net' | 'slow' | 'drives' | 'card' | 'apps') => { const r = await reader.ask(cmd); if (r?.error) console.warn('pc reader', cmd, r.error); return r && !r.error ? r : null; };

let was: { d: number; u: number; at: number } | null = null;
/** Bytes a second each way since the last look. */
export async function netRate(): Promise<{ down: number; up: number } | null> {
  const r = await get('net'); if (!Array.isArray(r?.net)) return null; const [d, u] = r.net, at = Date.now(), w = was; was = { d, u, at };
  const s = w ? (at - w.at) / 1000 : 0; return w && s > .2 && s < 30 ? { down: Math.max(0, (d - w.d) / s), up: Math.max(0, (u - w.u) / s) } : { down: 0, up: 0 };
}
export async function slow(): Promise<{ gpu: number; battery: number; charging: boolean } | null> { const r = await get('slow'); return r ? { gpu: Number(r.gpu) || 0, battery: r.battery?.[0] ?? -1, charging: r.battery?.[1] === 1 } : null; }
export async function drives(): Promise<{ Letter: string; Used: number; Total: number }[] | null> { const r = await get('drives'); return Array.isArray(r?.list) ? r.list.map((d: any[]) => ({ Letter: String(d[0]), Used: d[1], Total: d[2] })) : null; }
export async function card(): Promise<{ name: string; kind: string; ip: string; speed: number } | null> { const c = (await get('card'))?.card; return Array.isArray(c) ? { name: c[0], kind: c[1], ip: c[2], speed: Number(c[3]) || 0 } : null; }
export async function apps(): Promise<{ count: number; apps: { name: string; cpu: number; mem: number; n: number }[] } | null> { const r = await get('apps'); return Array.isArray(r?.list) ? { count: r.count, apps: r.list.map((x: any[]) => ({ name: String(x[0]), cpu: x[1], mem: x[2], n: x[3] })) } : null; }
