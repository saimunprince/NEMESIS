'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// Awareness's focus watcher for Windows, kept as the text of one PowerShell script. The script
// compiles a small C# loop a single time (looping in cmdlets cost about 5.5 % of a core) and
// prints a JSON line only when its picture changed: the foreground window and its process, the
// apps holding the microphone right now (how a call is noticed), and whether something keeps the
// display awake (a film, a call, a slideshow).
//
// This is a JavaScript template string, so the text must not contain a backslash, a backtick or
// a dollar-brace. The C# therefore makes its quote and backslash characters from char codes and
// assembles the registry path from separate words.

const FOCUS_WATCH_PS1 = `param([int]$ParentPid = 0, [int]$IntervalMs = 2000)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class JarvisFocusLoop
{
    [DllImport("user32", EntryPoint = "GetForegroundWindow")]
    static extern IntPtr FrontWindow();

    [DllImport("user32", EntryPoint = "GetWindowTextW", CharSet = CharSet.Unicode)]
    static extern int ReadTitle(IntPtr window, StringBuilder into, int capacity);

    [DllImport("user32", EntryPoint = "GetWindowThreadProcessId")]
    static extern uint OwnerOf(IntPtr window, out uint pid);

    [DllImport("powrprof", EntryPoint = "CallNtPowerInformation")]
    static extern uint PowerInfo(int level, IntPtr inBuf, uint inSize, out uint outValue, uint outSize);

    static readonly char DQ = (char)34;
    static readonly char BS = (char)92;
    static readonly System.IO.StreamWriter Out =
        new System.IO.StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));

    // JSON string body: quote and backslash get a backslash, control characters become spaces.
    static string Json(string raw)
    {
        StringBuilder sb = new StringBuilder((raw ?? "").Length + 8);
        foreach (char c in raw ?? "")
        {
            if (c < (char)32) { sb.Append(' '); continue; }
            if (c == DQ || c == BS) sb.Append(BS);
            sb.Append(c);
        }
        return sb.ToString();
    }

    static string Pair(string key, string text) { return DQ + key + DQ + ":" + DQ + Json(text) + DQ; }
    static string Pair(string key, long n) { return DQ + key + DQ + ":" + n; }
    static string Pair(string key, bool b) { return DQ + key + DQ + ":" + (b ? "true" : "false"); }

    // A capability entry is "in use" while its LastUsedTimeStop value is 0.
    static bool Live(Microsoft.Win32.RegistryKey parent, string child)
    {
        try
        {
            using (Microsoft.Win32.RegistryKey k = parent.OpenSubKey(child))
            {
                object stop = k == null ? null : k.GetValue("LastUsedTimeStop");
                return stop != null && Convert.ToInt64(stop) == 0;
            }
        }
        catch { return false; }
    }

    static string MicHolders()
    {
        string sep = BS.ToString();
        string where = "Software" + sep + "Microsoft" + sep + "Windows" + sep + "CurrentVersion" + sep
            + "CapabilityAccessManager" + sep + "ConsentStore" + sep + "microphone";
        System.Collections.Generic.List<string> names = new System.Collections.Generic.List<string>();
        try
        {
            using (Microsoft.Win32.RegistryKey store = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(where))
            {
                if (store == null) return "";
                foreach (string entry in store.GetSubKeyNames())
                {
                    if (entry == "NonPackaged")
                    {
                        using (Microsoft.Win32.RegistryKey desk = store.OpenSubKey(entry))
                        {
                            if (desk == null) continue;
                            foreach (string exe in desk.GetSubKeyNames())
                            {
                                // Desktop apps are keyed by their path with # for separators; keep the file name.
                                if (Live(desk, exe)) names.Add(exe.Substring(exe.LastIndexOf('#') + 1));
                            }
                        }
                    }
                    else if (Live(store, entry))
                    {
                        names.Add(entry); // a packaged app, by its package name
                    }
                }
            }
        }
        catch { return ""; }
        return string.Join("|", names.ToArray());
    }

    // Power information level 16 is the system execution state; bit 2 means a display is required.
    static bool ScreenHeld()
    {
        try
        {
            uint flags;
            return PowerInfo(16, IntPtr.Zero, 0, out flags, 4) == 0 && (flags & 2) != 0;
        }
        catch { return false; }
    }

    static bool StillThere(int pid)
    {
        try
        {
            using (System.Diagnostics.Process p = System.Diagnostics.Process.GetProcessById(pid)) return !p.HasExited;
        }
        catch { return false; }
    }

    static string NameOf(uint pid)
    {
        try
        {
            using (System.Diagnostics.Process p = System.Diagnostics.Process.GetProcessById((int)pid)) return p.ProcessName;
        }
        catch { return ""; }
    }

    public static void Watch(int parent, int everyMs)
    {
        Out.AutoFlush = true;
        string last = "";
        string mic = "";
        bool awake = false;
        for (int n = 0; ; n = (n + 1) % 12)
        {
            // A crashed Electron must not leave this process behind.
            if (parent > 0 && n % 4 == 0 && !StillThere(parent)) return;
            if (n % 3 == 0) { mic = MicHolders(); awake = ScreenHeld(); }

            IntPtr front = FrontWindow();
            uint pid = 0;
            string title = "";
            if (front != IntPtr.Zero)
            {
                StringBuilder buf = new StringBuilder(513);
                ReadTitle(front, buf, buf.Capacity);
                title = buf.ToString();
                OwnerOf(front, out pid);
            }
            string app = pid == 0 ? "" : NameOf(pid);

            string line = "{" + string.Join(",", new string[] {
                Pair("app", app), Pair("title", title), Pair("pid", (long)pid), Pair("mic", mic), Pair("display", awake) }) + "}";
            if (line != last)
            {
                Out.WriteLine(line);
                last = line;
            }
            System.Threading.Thread.Sleep(everyMs);
        }
    }
}
'@

[JarvisFocusLoop]::Watch($ParentPid, $IntervalMs)
`;

module.exports = { FOCUS_WATCH_PS1 };
