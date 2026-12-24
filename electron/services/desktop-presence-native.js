'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// Windows only. Runs one long-lived PowerShell process hosting a small compiled C# helper that
// does what Electron cannot: parent the living-wallpaper window behind the desktop icons, and
// report (only on a change) whether a full-screen app runs, whether the desktop is covered on
// every screen, and whether some other program is capturing from a microphone.

const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');

const READY_TIMEOUT_MS = 20000;
const REPLY_TIMEOUT_MS = 6000;
const KILL_AFTER_QUIT_MS = 800;
const RESTART_STEP_MS = 3000;
const MAX_RESTARTS = 3;
const LONG_RUN_MS = 10 * 60 * 1000;
const STDERR_KEEP = 2000;
const MIC_RULES_MAX = 32;

// The helper. It sits in a JS template string, so it must hold no backslash, no backtick and no
// dollar-brace: C# builds the JSON quote and the path separator from char codes 34 and 92.
const PRESENCE_HELPER_PS1 = `param([int]$ParentPid = 0)
$ErrorActionPreference = 'Stop'
$helperCode = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// Core Audio, read only: which capture endpoints have live sessions, and whose they are.
// Only the vtable slots that are called are named; the rest keep their place as fillers.
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
[InterfaceType(1), ComImport]
interface IJpEndpoints { [PreserveSig] int EnumAudioEndpoints(int direction, int wanted, out IJpEndpointList found); }

[Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E")]
[InterfaceType(1), ComImport]
interface IJpEndpointList { [PreserveSig] int GetCount(out int total); [PreserveSig] int Item(int nth, out IJpEndpoint one); }

[Guid("D666063F-1587-4E43-81F1-B948E807363F")]
[InterfaceType(1), ComImport]
interface IJpEndpoint { [PreserveSig] int Activate(ref Guid want, int where, IntPtr extra, [MarshalAs(UnmanagedType.IUnknown)] out object got); }

[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F")]
[InterfaceType(1), ComImport]
interface IJpSessions { [PreserveSig] int FillerA(); [PreserveSig] int FillerB(); [PreserveSig] int GetSessionEnumerator(out IJpSessionList found); }

[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8")]
[InterfaceType(1), ComImport]
interface IJpSessionList { [PreserveSig] int GetCount(out int total); [PreserveSig] int GetSession(int nth, out IJpSession one); }

[Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D")]
[InterfaceType(1), ComImport]
interface IJpSession {
  [PreserveSig] int GetState(out int phase);
  [PreserveSig] int F1(); [PreserveSig] int F2(); [PreserveSig] int F3(); [PreserveSig] int F4(); [PreserveSig] int F5();
  [PreserveSig] int F6(); [PreserveSig] int F7(); [PreserveSig] int F8(); [PreserveSig] int F9(); [PreserveSig] int F10();
  [PreserveSig] int GetProcessId(out uint owner);
}

public static class JarvisPresenceHelper
{
  [StructLayout(LayoutKind.Sequential)] public struct Box { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct Spot { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MonitorData { public int Size; public Box Whole; public Box Work; public int Flags; }

  delegate bool WindowVisitor(IntPtr hwnd, IntPtr data);
  delegate bool MonitorVisitor(IntPtr monitor, IntPtr dc, ref Box area, IntPtr data);

  const string U32 = "user32.dll";
  const string K32 = "kernel32.dll";
  const CharSet Wide = CharSet.Unicode;

  // window lookup
  [DllImport(U32, CharSet = Wide)] extern static IntPtr FindWindow(string klass, string caption);
  [DllImport(U32, CharSet = Wide)] extern static IntPtr FindWindowEx(IntPtr within, IntPtr behind, string klass, string caption);
  [DllImport(U32, CharSet = Wide)] extern static int GetClassName(IntPtr w, StringBuilder into, int room);
  [DllImport(U32)] extern static bool EnumWindows(WindowVisitor each, IntPtr tag);
  [DllImport(U32)] extern static IntPtr GetAncestor(IntPtr w, uint which);
  [DllImport(U32)] extern static bool IsWindow(IntPtr w);
  [DllImport(U32)] extern static bool IsWindowVisible(IntPtr w);
  [DllImport(U32)] extern static bool IsIconic(IntPtr w);
  // window shape and family
  [DllImport(U32, EntryPoint = "GetWindowLongPtrW")] extern static IntPtr ReadLong(IntPtr w, int slot);
  [DllImport(U32, EntryPoint = "SetWindowLongPtrW")] extern static IntPtr WriteLong(IntPtr w, int slot, IntPtr bits);
  [DllImport(U32)] extern static IntPtr SetParent(IntPtr kid, IntPtr adopter);
  [DllImport(U32)] extern static bool SetWindowPos(IntPtr w, IntPtr order, int px, int py, int cx, int cy, uint how);
  [DllImport(U32)] extern static bool GetClientRect(IntPtr w, out Box inner);
  [DllImport(U32)] extern static bool GetWindowRect(IntPtr w, out Box outer);
  [DllImport(U32)] extern static bool ClientToScreen(IntPtr w, ref Spot at);
  [DllImport(U32)] extern static bool ScreenToClient(IntPtr w, ref Spot at);
  [DllImport(U32)] extern static bool SetLayeredWindowAttributes(IntPtr w, uint tint, byte opacity, uint how);
  [DllImport(U32)] extern static bool RedrawWindow(IntPtr w, IntPtr part, IntPtr shape, uint how);
  [DllImport(U32)] extern static IntPtr SendMessageTimeout(IntPtr w, uint code, IntPtr lo, IntPtr hi, uint how, uint wait, out IntPtr answer);
  // screens
  [DllImport(U32)] extern static bool EnumDisplayMonitors(IntPtr surface, IntPtr limit, MonitorVisitor each, IntPtr tag);
  [DllImport(U32)] extern static bool GetMonitorInfo(IntPtr screenHandle, ref MonitorData facts);
  [DllImport(U32)] extern static int GetSystemMetrics(int metric);
  [DllImport(U32)] extern static IntPtr SetThreadDpiAwarenessContext(IntPtr mode);
  [DllImport("shell32.dll")] extern static int SHQueryUserNotificationState(out int mood);
  [DllImport("dwmapi.dll")] extern static int DwmGetWindowAttribute(IntPtr w, int what, out int flag, int bytes);
  // processes
  [DllImport(K32)] extern static IntPtr OpenProcess(uint rights, bool pass, uint who);
  [DllImport(K32, CharSet = Wide)] extern static bool QueryFullProcessImageName(IntPtr proc, int style, StringBuilder into, ref int room);
  [DllImport(K32)] extern static bool CloseHandle(IntPtr any);

  const uint KEEP_PLACE = 0x0001 | 0x0002 | 0x0010;
  const uint MOVE_ONLY = 0x0004 | 0x0010;
  const int StyleSlot = -16;
  const int ExStyleSlot = -20;
  const uint SpawnWorker = 0x052C;
  const long FrameBits = 0x80000000L | 0x00C00000L | 0x00040000L;
  const long ChildBit = 0x40000000L;
  const long LayeredBit = 0x80000L;
  const long NoRedirectBit = 0x00200000L;
  const long IgnoredExBits = 0x80L | 0x20L | 0x08000000L;
  static readonly char Quote = (char)34;
  static readonly char Slash = (char)92;
  static readonly string[] ShellClasses = new string[] { "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd" };

  static readonly object Gate = new object();
  static readonly Queue<string> Inbox = new Queue<string>();
  static readonly AutoResetEvent Wake = new AutoResetEvent(false);
  static volatile bool InputDone;
  static TextWriter Output;
  static List<string> MicRules = new List<string>();
  static Dictionary<uint, string> ImageCache = new Dictionary<uint, string>();
  static int MicChecks;
  static IJpEndpoints Endpoints;
  static IntPtr WallpaperParent = IntPtr.Zero;
  static uint OwnPid;

  public static void Run(int parentPid)
  {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
    OwnPid = (uint)Process.GetCurrentProcess().Id;
    StreamWriter writer = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
    writer.AutoFlush = true;
    Output = writer;
    Thread reader = new Thread(ReadCommands);
    reader.IsBackground = true;
    reader.Start();
    Emit(Json("ev", "ready"));

    bool full = false, covered = false, mic = false;
    int rounds = 0;
    while (true)
    {
      bool forced = false;
      while (true)
      {
        string line = null;
        lock (Gate) { if (Inbox.Count > 0) line = Inbox.Dequeue(); }
        if (line == null) break;
        int verdict = Obey(line);
        if (verdict < 0) return;
        if (verdict > 0) forced = true;
      }
      if (InputDone) { lock (Gate) { if (Inbox.Count == 0) return; } continue; }
      rounds++;
      if (parentPid > 0 && rounds % 5 == 0 && !StillRunning(parentPid)) return;

      bool nowFull = SafeFullScreen();
      bool nowCovered = nowFull || SafeCovered();
      bool nowMic = SafeMic();
      if (forced || nowFull != full || nowCovered != covered || nowMic != mic)
      {
        full = nowFull; covered = nowCovered; mic = nowMic;
        Emit(Json("ev", "screen", "fullscreen", full, "covered", covered, "mic", mic));
      }
      Wake.WaitOne(1000);
    }
  }

  static void ReadCommands()
  {
    try
    {
      StreamReader input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
      string line;
      while ((line = input.ReadLine()) != null)
      {
        line = line.Trim();
        if (line.Length == 0) continue;
        lock (Gate) { Inbox.Enqueue(line); }
        Wake.Set();
      }
    }
    catch (Exception) { }
    InputDone = true;
    Wake.Set();
  }

  // 1 = send a status line now, 0 = nothing more, -1 = leave.
  static int Obey(string line)
  {
    string[] parts = line.Split(new char[] { ' ' }, 3);
    string verb = parts[0];
    string id = parts.Length > 1 ? parts[1] : "";
    string arg = parts.Length > 2 ? parts[2] : "";
    try
    {
      switch (verb)
      {
        case "attach": Emit(Attach(id, arg)); return 0;
        case "place": Emit(Place(id, arg)); return 0;
        case "refresh": Repaint(); Emit(Json("ev", "refresh", "id", id, "ok", true)); return 0;
        case "probe": return 1;
        case "mic-ignore": SetRules(line.Length > 10 ? line.Substring(10) : ""); return 1;
        case "quit": return -1;
        default: return 0;
      }
    }
    catch (Exception e)
    {
      Emit(Json("ev", "error", "message", e.Message));
      return 0;
    }
  }

  static void SetRules(string text)
  {
    List<string> rules = new List<string>();
    foreach (string piece in text.Split('|'))
    {
      string rule = piece.Trim().ToLowerInvariant();
      if (rule.Length > 0) rules.Add(rule);
    }
    MicRules = rules;
  }

  static bool StillRunning(int pid)
  {
    try { using (Process p = Process.GetProcessById(pid)) { return !p.HasExited; } }
    catch (ArgumentException) { return false; }
    catch (Exception) { return true; }
  }

  static bool SafeFullScreen()
  {
    try { int state; if (SHQueryUserNotificationState(out state) != 0) return false; return state == 2 || state == 3 || state == 4; }
    catch (Exception) { return false; }
  }

  static bool SafeCovered() { try { return EveryScreenCovered(); } catch (Exception) { return false; } }
  static bool SafeMic() { try { return SomeoneRecording(); } catch (Exception) { return false; } }

  static long AreaOf(Box b) { return Math.Max(0L, (long)(b.Right - b.Left)) * Math.Max(0L, (long)(b.Bottom - b.Top)); }

  static long Shared(Box a, Box b)
  {
    long w = Math.Min(a.Right, b.Right) - Math.Max(a.Left, b.Left);
    long h = Math.Min(a.Bottom, b.Bottom) - Math.Max(a.Top, b.Top);
    return (w > 0 && h > 0) ? w * h : 0;
  }

  static string ClassOf(IntPtr hwnd)
  {
    StringBuilder sb = new StringBuilder(256);
    GetClassName(hwnd, sb, sb.Capacity);
    return sb.ToString();
  }

  static bool Blocks(IntPtr hwnd)
  {
    if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return false;
    int cloaked;
    if (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return false;
    if ((ReadLong(hwnd, ExStyleSlot).ToInt64() & IgnoredExBits) != 0) return false;
    string cls = ClassOf(hwnd);
    foreach (string shell in ShellClasses) if (cls == shell) return false;
    return true;
  }

  static bool EveryScreenCovered()
  {
    List<Box> areas = new List<Box>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr m, IntPtr dc, ref Box b, IntPtr d)
    {
      MonitorData info = new MonitorData();
      info.Size = Marshal.SizeOf(typeof(MonitorData));
      if (GetMonitorInfo(m, ref info)) areas.Add(info.Work);
      return true;
    }, IntPtr.Zero);
    if (areas.Count == 0) return false;
    bool[] hidden = new bool[areas.Count];
    int open = areas.Count;
    EnumWindows(delegate (IntPtr hwnd, IntPtr d)
    {
      if (!Blocks(hwnd)) return true;
      Box rect;
      if (!GetWindowRect(hwnd, out rect)) return true;
      for (int i = 0; i < areas.Count; i++)
      {
        if (hidden[i]) continue;
        if (Shared(rect, areas[i]) * 10 >= AreaOf(areas[i]) * 9) { hidden[i] = true; open--; }
      }
      return open > 0;
    }, IntPtr.Zero);
    return open == 0;
  }

  static string ImageOf(uint pid)
  {
    string known;
    if (ImageCache.TryGetValue(pid, out known)) return known;
    string found = null;
    IntPtr handle = OpenProcess(0x1000, false, pid);
    if (handle != IntPtr.Zero)
    {
      try
      {
        StringBuilder sb = new StringBuilder(1024);
        int size = sb.Capacity;
        if (QueryFullProcessImageName(handle, 0, sb, ref size))
          found = sb.ToString().ToLowerInvariant().Replace(Slash, '#').Replace('/', '#');
      }
      finally { CloseHandle(handle); }
    }
    ImageCache[pid] = found;
    return found;
  }

  static bool Ignored(string image)
  {
    foreach (string rule in MicRules)
    {
      if (rule.StartsWith("*", StringComparison.Ordinal)) { if (image.EndsWith(rule.Substring(1), StringComparison.Ordinal)) return true; }
      else if (image.StartsWith(rule, StringComparison.Ordinal)) return true;
    }
    return false;
  }

  static void Drop(object com) { if (com != null) { try { Marshal.ReleaseComObject(com); } catch (Exception) { } } }

  static bool SomeoneRecording()
  {
    MicChecks++;
    if (MicChecks % 60 == 0 || ImageCache.Count > 256) ImageCache.Clear();
    if (Endpoints == null)
      Endpoints = (IJpEndpoints)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));
    IJpEndpointList list;
    if (Endpoints.EnumAudioEndpoints(1, 1, out list) != 0 || list == null) return false;
    try
    {
      int count;
      list.GetCount(out count);
      for (int i = 0; i < count; i++)
      {
        IJpEndpoint device;
        if (list.Item(i, out device) != 0 || device == null) continue;
        try { if (EndpointInUse(device)) return true; }
        finally { Drop(device); }
      }
    }
    finally { Drop(list); }
    return false;
  }

  static bool EndpointInUse(IJpEndpoint device)
  {
    Guid iid = typeof(IJpSessions).GUID;
    object made;
    if (device.Activate(ref iid, 23, IntPtr.Zero, out made) != 0 || made == null) return false;
    IJpSessions manager = (IJpSessions)made;
    IJpSessionList sessions = null;
    try
    {
      if (manager.GetSessionEnumerator(out sessions) != 0 || sessions == null) return false;
      int count;
      sessions.GetCount(out count);
      for (int i = 0; i < count; i++)
      {
        IJpSession one;
        if (sessions.GetSession(i, out one) != 0 || one == null) continue;
        try
        {
          int state;
          if (one.GetState(out state) != 0 || state != 1) continue;
          uint pid;
          one.GetProcessId(out pid);
          if (pid == 0 || pid == OwnPid) continue;
          string image = ImageOf(pid);
          if (image != null && !Ignored(image)) return true;
        }
        finally { Drop(one); }
      }
    }
    finally { Drop(sessions); Drop(manager); }
    return false;
  }

  static IntPtr HandleFrom(string text)
  {
    ulong value;
    if (!ulong.TryParse((text ?? "").Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out value)) return IntPtr.Zero;
    return new IntPtr((long)value);
  }

  static IntPtr IconsHost()
  {
    IntPtr host = IntPtr.Zero;
    EnumWindows(delegate (IntPtr hwnd, IntPtr d)
    {
      if (FindWindowEx(hwnd, IntPtr.Zero, "SHELLDLL_DefView", null) == IntPtr.Zero) return true;
      host = hwnd;
      return false;
    }, IntPtr.Zero);
    return host;
  }

  static string Attach(string id, string arg)
  {
    try
    {
      IntPtr win = HandleFrom(arg);
      if (win == IntPtr.Zero || !IsWindow(win)) return Json("ev", "attach", "id", id, "ok", false, "error", "no_window");
      IntPtr progman = FindWindow("Progman", null);
      if (progman == IntPtr.Zero) return Json("ev", "attach", "id", id, "ok", false, "error", "no_progman");
      IntPtr unused;
      // Ask Progman to create the wallpaper WorkerW (message 0x052C, wParam 13, lParam 1).
      SendMessageTimeout(progman, SpawnWorker, (IntPtr)13, (IntPtr)1, 0, 1000, out unused);

      long style = ReadLong(win, StyleSlot).ToInt64() & ~FrameBits;
      bool raisedDesktop = (ReadLong(progman, ExStyleSlot).ToInt64() & NoRedirectBit) != 0;
      IntPtr innerWorker = raisedDesktop ? FindWindowEx(progman, IntPtr.Zero, "WorkerW", null) : IntPtr.Zero;
      IntPtr parent;
      string mode;
      if (innerWorker != IntPtr.Zero)
      {
        mode = "raised";
        parent = progman;
        WriteLong(win, StyleSlot, (IntPtr)(style | ChildBit));
        long extra = ReadLong(win, ExStyleSlot).ToInt64();
        if ((extra & LayeredBit) == 0)
        {
          WriteLong(win, ExStyleSlot, (IntPtr)(extra | LayeredBit));
          SetLayeredWindowAttributes(win, 0, 255, 2);
        }
        SetParent(win, parent);
        IntPtr icons = FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
        if (icons != IntPtr.Zero) SetWindowPos(win, icons, 0, 0, 0, 0, KEEP_PLACE);
        SetWindowPos(innerWorker, new IntPtr(1), 0, 0, 0, 0, KEEP_PLACE);
      }
      else
      {
        mode = "classic";
        IntPtr host = IconsHost();
        parent = host != IntPtr.Zero ? FindWindowEx(IntPtr.Zero, host, "WorkerW", null) : IntPtr.Zero;
        if (parent == IntPtr.Zero) parent = progman;
        WriteLong(win, StyleSlot, (IntPtr)style);
        SetParent(win, parent);
      }
      WallpaperParent = parent;
      string inset = Stretch(win, parent);
      bool ok = GetAncestor(win, 1) == parent;
      if (!ok) return Json("ev", "attach", "id", id, "ok", false, "mode", mode, "inset", inset, "parent", parent.ToInt64(), "error", "set_parent_failed");
      return Json("ev", "attach", "id", id, "ok", true, "mode", mode, "inset", inset, "parent", parent.ToInt64());
    }
    catch (Exception e)
    {
      return Json("ev", "attach", "id", id, "ok", false, "error", e.Message);
    }
  }

  // Cover the whole virtual screen inside the parent; grow once by any edge the client misses.
  static string Stretch(IntPtr win, IntPtr parent)
  {
    // SM_XVIRTUALSCREEN .. SM_CYVIRTUALSCREEN are 76 .. 79.
    int[] v = new int[4];
    for (int k = 0; k < 4; k++) v[k] = GetSystemMetrics(76 + k);
    int vx = v[0], vy = v[1], vw = v[2], vh = v[3];
    Spot origin = new Spot();
    origin.X = vx; origin.Y = vy;
    ScreenToClient(parent, ref origin);
    SetWindowPos(win, IntPtr.Zero, origin.X, origin.Y, vw, vh, MOVE_ONLY | 0x0020);
    Box client;
    GetClientRect(win, out client);
    Spot corner = new Spot();
    ClientToScreen(win, ref corner);
    int left = Math.Max(0, corner.X - vx);
    int top = Math.Max(0, corner.Y - vy);
    int right = Math.Max(0, (vx + vw) - (corner.X + client.Right));
    int bottom = Math.Max(0, (vy + vh) - (corner.Y + client.Bottom));
    if (left + top + right + bottom == 0) return "";
    SetWindowPos(win, IntPtr.Zero, origin.X - left, origin.Y - top, vw + left + right, vh + top + bottom, MOVE_ONLY);
    return left + "," + top + "," + right + "," + bottom;
  }

  static string Place(string id, string arg)
  {
    IntPtr win = HandleFrom(arg);
    if (win == IntPtr.Zero || !IsWindow(win)) return Json("ev", "place", "id", id, "ok", false, "error", "no_window");
    Stretch(win, GetAncestor(win, 1));
    return Json("ev", "place", "id", id, "ok", true);
  }

  static void Repaint()
  {
    if (WallpaperParent != IntPtr.Zero && IsWindow(WallpaperParent))
      RedrawWindow(WallpaperParent, IntPtr.Zero, IntPtr.Zero, 0x0001 | 0x0004 | 0x0080 | 0x0100);
  }

  static string Text(string s)
  {
    StringBuilder sb = new StringBuilder();
    sb.Append(Quote);
    foreach (char c in s ?? "")
    {
      if (c == Quote || c == Slash) { sb.Append(Slash); sb.Append(c); }
      else if (c < ' ') sb.Append(' ');
      else sb.Append(c);
    }
    sb.Append(Quote);
    return sb.ToString();
  }

  static string Json(params object[] pairs)
  {
    StringBuilder sb = new StringBuilder("{");
    for (int i = 0; i + 1 < pairs.Length; i += 2)
    {
      if (i > 0) sb.Append(',');
      sb.Append(Text((string)pairs[i])).Append(':');
      object v = pairs[i + 1];
      if (v is bool) sb.Append((bool)v ? "true" : "false");
      else if (v is int || v is long) sb.Append(Convert.ToString(v, CultureInfo.InvariantCulture));
      else sb.Append(Text(Convert.ToString(v, CultureInfo.InvariantCulture)));
    }
    return sb.Append('}').ToString();
  }

  static void Emit(string line) { lock (Gate) { Output.WriteLine(line); } }
}
'@
Add-Type -Language CSharp -TypeDefinition $helperCode
[JarvisPresenceHelper]::Run($ParentPid)
`;

/** Electron's native window handle (a little-endian byte buffer) as decimal text for the helper. */
function hwndToString(handle) {
  if (!Buffer.isBuffer(handle)) return String(handle || '0');
  const size = handle.length;
  if (size < 4) return '0';
  return size < 8 ? handle.readUInt32LE(0).toString() : handle.readBigUInt64LE(0).toString();
}

/** Mic-ignore rules as the helper wants them: one line, `|` separated, lower case, capped. */
function tidyRules(input) {
  const kept = [];
  for (const raw of Array.isArray(input) ? input : []) {
    if (kept.length === MIC_RULES_MAX) break;
    const one = (raw === null || raw === undefined ? '' : String(raw)).replace(/[|\r\n]/g, '').trim().toLowerCase();
    if (one !== '') kept.push(one);
  }
  return kept;
}

const lastLines = (text, count) => String(text).split(/\r?\n/).map((s) => s.trim()).filter((s) => s !== '').slice(-count);
const refusal = (error) => (error === undefined ? { ok: false } : { ok: false, error });
const calm = () => ({ fullscreen: false, covered: false, mic: false });
const later = (fn, ms) => { const t = setTimeout(fn, ms); if (typeof t.unref === 'function') t.unref(); return t; };

class PresenceNative extends EventEmitter {
  /** Whether the helper can run here. A static read at call time, so tests can replace it. */
  static supported() {
    return process.platform === 'win32';
  }

  constructor({ dir } = {}) {
    super();
    Object.assign(this, {
      users: new Set(),
      pending: new Map(),
      screen: calm(),
      micIgnore: [],
      nextId: 1,
      restarts: 0,
      startedAt: 0,
      child: null,
      readyPromise: null,
      dir,
    });
    this._boot = null; // { ok, fail } of the start that is waiting for "ready"
    this._errText = '';
  }

  /** A user (for example 'overlay' or 'wallpaper') needs the helper. Resolves true once it is ready. */
  acquire(who) {
    if (!PresenceNative.supported()) return Promise.resolve(false);
    this.users.add(String(who));
    return this._start().then(() => true, () => false);
  }

  /** That user is done; the last one out stops the helper. */
  release(who) {
    this.users.delete(String(who));
    if (!this.users.size) this.stop();
  }

  attach(hwndBuffer) {
    if (!PresenceNative.supported()) return Promise.resolve(refusal('unsupported'));
    return this._start().then(
      () => this._request('attach', hwndToString(hwndBuffer)),
      (err) => refusal((err && err.message) || 'helper_down'),
    );
  }

  place(hwndBuffer) {
    return this.child ? this._request('place', hwndToString(hwndBuffer)) : Promise.resolve(refusal());
  }

  refresh() {
    return this.child ? this._request('refresh') : Promise.resolve(refusal());
  }

  /** Ask for a status line now, changed or not. */
  probe() {
    this._write('probe');
  }

  setMicIgnore(list) {
    this.micIgnore = tidyRules(list);
    this._write(this._micLine());
  }

  stop() {
    const proc = this.child;
    const boot = this._boot;
    this.child = null;
    this.readyPromise = null;
    this._boot = null;
    this.screen = calm();
    this._answerAll('stopped');
    if (boot) boot.fail(new Error('presence helper stopped'));
    if (!proc) return;
    try { proc.stdin.write('quit\n'); } catch { /* it may be gone already */ }
    later(() => { try { proc.kill(); } catch { /* gone */ } }, KILL_AFTER_QUIT_MS);
  }

  // ---- the helper process ---------------------------------------------------------------------

  _micLine() {
    return 'mic-ignore ' + this.micIgnore.join('|');
  }

  _start() {
    if (this.readyPromise) return this.readyPromise;
    let boot = null;
    const started = new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(boot.deadline);
        if (this._boot === boot) this._boot = null;
        fn(value);
      };
      boot = { ok: () => finish(resolve, true), fail: (err) => finish(reject, err), deadline: null };
    });
    this.readyPromise = started;
    this._boot = boot;
    // A start that failed is forgotten, so the next acquire tries again.
    started.catch(() => { if (this.readyPromise === started) this.readyPromise = null; });

    let proc;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const scriptPath = path.join(this.dir, 'presence-helper.ps1');
      fs.writeFileSync(scriptPath, PRESENCE_HELPER_PS1, 'utf8');
      const argv = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath];
      argv.push('-ParentPid', String(process.pid));
      proc = childProcess.spawn('powershell.exe', argv, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      boot.fail(err);
      return started;
    }
    this.child = proc;
    this._errText = '';
    this._listen(proc, boot);
    boot.deadline = later(() => {
      boot.fail(new Error('presence helper did not start'));
      if (this.child === proc) { try { proc.kill(); } catch { /* gone */ } }
    }, READY_TIMEOUT_MS);
    return started;
  }

  _listen(proc, boot) {
    let partial = '';
    const out = proc.stdout;
    if (out) {
      if (typeof out.setEncoding === 'function') out.setEncoding('utf8');
      out.on('data', (piece) => {
        const parts = (partial + piece).split('\n');
        partial = parts.pop();
        parts.forEach((line) => this._heard(proc, line, boot));
      });
    }
    if (proc.stderr) {
      proc.stderr.on('data', (piece) => { this._errText = (this._errText + piece).slice(-STDERR_KEEP); });
    }
    if (proc.stdin && typeof proc.stdin.on === 'function') proc.stdin.on('error', () => {});
    proc.on('error', () => {});
    proc.on('exit', (code) => this._ended(proc, code, boot));
  }

  _heard(proc, line, boot) {
    if (proc !== this.child) return;
    const text = String(line).replace(/^\uFEFF/, '').trim();
    if (text[0] !== '{') return;
    let note = null;
    try { note = JSON.parse(text); } catch { return; }
    if (!note || typeof note !== 'object') return;
    switch (note.ev) {
      case 'ready':
        this.startedAt = Date.now();
        boot.ok();
        if (this.micIgnore.length > 0) this._write(this._micLine());
        return;
      case 'screen':
        this.screen = { fullscreen: !!note.fullscreen, covered: !!note.covered, mic: !!note.mic };
        this.emit('screen', { ...this.screen });
        return;
      case 'error':
        console.warn('[Presence] helper:', note.message);
        return;
      default: {
        const entry = typeof note.id === 'string' ? this.pending.get(note.id) : undefined;
        if (!entry) return;
        this.pending.delete(note.id);
        clearTimeout(entry.timer);
        entry.resolve(note);
      }
    }
  }

  _ended(proc, code, boot) {
    if (proc !== this.child) return;
    this.child = null;
    this.readyPromise = null;
    this.screen = calm();
    this._answerAll('helper_exit');
    const errLines = lastLines(this._errText, 3);
    if (errLines.length) console.warn('[Presence] helper stderr: ' + errLines.join(' | '));
    boot.fail(new Error('presence helper exited (' + code + ')'));
    this.emit('exit', code);
    if (this.users.size) this._planRestart();
  }

  _planRestart() {
    const ranLong = this.startedAt > 0 && Date.now() - this.startedAt > LONG_RUN_MS;
    if (ranLong) this.restarts = 0;
    if (this.restarts >= MAX_RESTARTS) {
      console.warn('[Presence] helper keeps stopping — not starting it again.');
      this.stop();
      return;
    }
    this.restarts++;
    later(() => {
      if (this.users.size && !this.child) this._start().catch(() => {});
    }, this.restarts * RESTART_STEP_MS);
  }

  /** Send `<cmd> <id> [arg]` and wait for the line carrying that id. */
  _request(cmd, arg) {
    const id = 'r' + this.nextId++;
    const line = [cmd, id].concat(arg === undefined || arg === null || arg === '' ? [] : [arg]).join(' ');
    return new Promise((resolve) => {
      const entry = {
        resolve,
        timer: later(() => {
          if (this.pending.get(id) !== entry) return;
          this.pending.delete(id);
          resolve(refusal('timeout'));
        }, REPLY_TIMEOUT_MS),
      };
      this.pending.set(id, entry);
      if (this._write(line)) return;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      resolve(refusal('helper_down'));
    });
  }

  _write(line) {
    const pipe = this.child && this.child.stdin;
    if (!pipe || pipe.writable === false) return false;
    try {
      pipe.write(line + '\n');
    } catch {
      return false;
    }
    return true;
  }

  _answerAll(error) {
    const all = Array.from(this.pending.values());
    this.pending.clear();
    all.forEach((entry) => {
      clearTimeout(entry.timer);
      entry.resolve(refusal(error));
    });
  }
}

module.exports = { PresenceNative, PRESENCE_HELPER_PS1, hwndToString };
