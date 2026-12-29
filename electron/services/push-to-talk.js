'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// "How Jarvis listens" (Settings > AI Engine) is either conversation (the default) or ptt, where
// Jarvis hears only while a shortcut or the floating mic is held down. This module stores that
// choice and, on Windows and Linux, keeps a small helper process alive that owns a system-wide
// shortcut and tells us about it one JSON line at a time. The microphone itself is handled in the
// renderer (src/lib/ptt), never here.
//
//   Windows  PowerShell running a little C# class that calls RegisterHotKey; Windows swallows
//            the key, so nothing is typed into other apps.
//   Linux    jarvis-computer/x11_shortcut.py (an X key grab) or portal_shortcut.py (the
//            GlobalShortcuts portal), on the system Python.
//   macOS    no shortcut at all; the floating mic is held instead.
//
// There is no keyboard hook and no polling, so antivirus finds nothing to complain about. While
// Face Lock is closed only a "release" is passed on to the voice.

const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('./atomic-write');
const { spawn } = require('child_process');
const electron = require('electron');
const { PttGesture } = require('./push-to-talk-gesture');
const keys = require('./push-to-talk-keys');
const { current } = require('../platform');

const LISTEN_MODES = ['conversation', 'ptt'];
const LINUX_HELPERS = { portal: 'portal_shortcut.py', x11: 'x11_shortcut.py' };
const PY = '/usr/bin/python3';
const AS_NODE = { linux: 'linux', macos: 'darwin', windows: 'win32' };
const TIMING = {
  readyWindowsMs: 20 * 1000,
  readyLinuxMs: 130 * 1000, // the desktop may first ask the user about the shortcut
  retryStepMs: 1500,
  killDelayMs: 600,
  retries: 3,
};
const KEEP_STDERR = 1500;
const WIN_HOTKEY_TAKEN = 1409;
const TYPES_A_LETTER = -2;
const GESTURES = ['tap', 'release', 'hold', 'press'];

// The Windows helper. It lives in a JavaScript template string, so it may hold no backslash,
// no backtick and no dollar-brace; C# builds its quote character from a number instead.
const PTT_HELPER_PS1 = `param([int]$ParentPid = 0, [int]$Mods = 0, [int]$Vk = 0, [int]$Scan = 0)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class JarvisHoldKey
{
    [StructLayout(LayoutKind.Sequential)]
    struct WinMsg { public IntPtr target; public uint id; public IntPtr wp; public IntPtr lp; public uint stamp; public int px; public int py; }

    [DllImport("user32.dll", EntryPoint = "RegisterHotKey", SetLastError = true)]
    static extern bool Bind(IntPtr owner, int slot, uint modifierBits, uint virtualKey);

    [DllImport("user32.dll", EntryPoint = "GetMessage")]
    static extern int NextMessage(out WinMsg into, IntPtr owner, uint lowest, uint highest);

    [DllImport("user32.dll", EntryPoint = "SystemParametersInfo")]
    static extern bool ReadSetting(uint what, uint unused, out int result, uint none);

    [DllImport("user32.dll", EntryPoint = "GetKeyboardLayout")]
    static extern IntPtr LayoutOf(uint threadId);

    [DllImport("user32.dll", EntryPoint = "GetKeyboardLayoutList")]
    static extern int Layouts(int room, IntPtr[] into);

    [DllImport("user32.dll", EntryPoint = "MapVirtualKeyEx")]
    static extern uint Translate(uint from, uint how, IntPtr layout);

    [DllImport("user32.dll", EntryPoint = "ToUnicodeEx", CharSet = CharSet.Unicode)]
    static extern int CharFor(uint virtualKey, uint scanCode, byte[] pressed, StringBuilder text, int room, uint options, IntPtr layout);

    static readonly char Q = (char)34;
    static StreamWriter sink;

    static string Pair(string key, string raw) { return Q + key + Q + ":" + raw; }
    static string Text(string value) { return Q + value + Q; }

    static void Emit(params string[] pairs)
    {
        string line = "{" + string.Join(",", pairs) + "}";
        lock (sink) { sink.WriteLine(line); }
    }

    static void OnThread(ThreadStart body)
    {
        Thread worker = new Thread(body);
        worker.IsBackground = true;
        worker.Start();
    }

    // Leave when our stdin closes or says quit.
    static void UntilQuit()
    {
        try
        {
            TextReader reader = new StreamReader(Console.OpenStandardInput());
            for (string got = reader.ReadLine(); got != null; got = reader.ReadLine())
            {
                if (got.Trim() == "quit") break;
            }
        }
        catch { }
        Environment.Exit(0);
    }

    // Leave when the app that started us is gone.
    static void UntilParentGone(int pid)
    {
        for (;;)
        {
            Thread.Sleep(2000);
            bool gone = true;
            try { using (Process owner = Process.GetProcessById(pid)) gone = owner.HasExited; }
            catch { gone = true; }
            if (gone) Environment.Exit(0);
        }
    }

    // The letter or digit this key would type on any installed layout. Option 4 keeps the
    // keyboard state untouched, so asking changes nothing for the user.
    static string LetterOf(uint virtualKey)
    {
        int total = Layouts(0, null);
        if (total < 1) return null;
        IntPtr[] all = new IntPtr[total];
        Layouts(total, all);
        byte[] nothingHeld = new byte[256];
        for (int i = 0; i < all.Length; i++)
        {
            StringBuilder text = new StringBuilder(8);
            uint scanCode = Translate(virtualKey, 0, all[i]);
            int made = CharFor(virtualKey, scanCode, nothingHeld, text, text.Capacity, 4, all[i]);
            if (made > 0 && char.IsLetterOrDigit(text[0])) return text[0].ToString();
        }
        return null;
    }

    public static void Run(int parentPid, int mods, int vk, int scan)
    {
        sink = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
        sink.AutoFlush = true;
        OnThread(UntilQuit);
        if (parentPid > 0) OnThread(delegate { UntilParentGone(parentPid); });

        // Keyboard repeat: delay 0..3 (default 1), speed 0..31 (default 31).
        int got;
        int d = 1;
        int s = 31;
        if (ReadSetting(22, 0, out got, 0) && got >= 0 && got <= 3) d = got;
        if (ReadSetting(10, 0, out got, 0) && got >= 0 && got <= 31) s = got;
        int firstRepeat = 250 * (d + 1);
        int between = (int)Math.Round(1000.0 / (2.5 + s * 27.5 / 31.0));

        // A scan code names the key by where it sits (below Esc, say) on the current layout.
        uint target = (uint)vk;
        if (scan > 0)
        {
            uint fromScan = Translate((uint)scan, 3, LayoutOf(0));
            if (fromScan != 0) target = fromScan;
        }

        if (mods == 0)
        {
            string letter = LetterOf(target);
            if (letter != null)
            {
                Emit(Pair("ev", Text("ready")), Pair("ok", "0"), Pair("error", "-2"), Pair("ch", Text(letter)));
                Environment.Exit(0);
            }
        }

        // Registered without MOD_NOREPEAT on purpose: the repeats show the hold and its end.
        if (!Bind(IntPtr.Zero, 1, (uint)mods, target))
        {
            int why = Marshal.GetLastWin32Error();
            Emit(Pair("ev", Text("ready")), Pair("ok", "0"), Pair("error", why.ToString()));
            Environment.Exit(1);
        }
        Emit(Pair("ev", Text("ready")), Pair("ok", "1"), Pair("error", "0"), Pair("delay", firstRepeat.ToString()), Pair("interval", between.ToString()));

        WinMsg m;
        while (NextMessage(out m, IntPtr.Zero, 0, 0) > 0)
        {
            if (m.id == 786) Emit(Pair("ev", Text("hk")));
        }
    }
}
'@

[JarvisHoldKey]::Run($ParentPid, $Mods, $Vk, $Scan)
`;

function supportedPlatform(platform = AS_NODE[current().os]) {
  return ['linux', 'win32'].includes(platform);
}

// X11 can try the key grab first; Wayland only has the portal.
function linuxBackends(desc = current()) {
  const order = ['portal'];
  if (desc && desc.sessionType === 'x11') order.unshift('x11');
  return order;
}

function helperScriptFor(backend) {
  const file = LINUX_HELPERS[backend] || LINUX_HELPERS.portal;
  const candidates = [
    path.join(__dirname, '..', '..', 'jarvis-computer', file),
    path.join(process.resourcesPath || '', 'jarvis-computer', file),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[1];
}

function linuxHelperCommand(shortcut, { pid = process.pid, backend = 'portal', script = helperScriptFor(backend) } = {}) {
  const args = ['-I', script];
  const trigger = keys.xdgTrigger(shortcut);
  if (trigger) args.push('--trigger', trigger);
  args.push('--parent-pid', String(pid));
  return { command: PY, args };
}

// Every helper uses the same framing: UTF-8 lines ending in LF or CR LF, a BOM at the very
// start dropped, empty and non-JSON lines ignored, a partial line kept for the next chunk.
function protocolReader(deliver) {
  let pending = '';
  let first = true;
  return (chunk) => {
    pending += String(chunk);
    if (first && pending.length) {
      first = false;
      if (pending[0] === '\uFEFF') pending = pending.slice(1);
    }
    let cut = pending.indexOf('\n');
    while (cut !== -1) {
      const text = pending.slice(0, cut).replace(/\r$/, '').trim();
      pending = pending.slice(cut + 1);
      if (text) {
        let parsed = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
        if (parsed && typeof parsed === 'object') deliver(parsed);
      }
      cut = pending.indexOf('\n');
    }
  };
}

function loadChoice(file) {
  const fallback = { mode: 'conversation', custom: null };
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
  if (!saved || typeof saved !== 'object') return fallback;
  const out = { ...fallback };
  if (LISTEN_MODES.includes(saved.mode)) out.mode = saved.mode;
  const stored = saved.shortcut;
  if (!stored) return out;
  // Files of version 1 always held the old default, so that value was never a real choice.
  if (saved.v !== 2 && keys.sameShortcut(stored, keys.LEGACY_DEFAULT_SHORTCUT)) return out;
  const verdict = keys.validateShortcut(stored);
  if (verdict.ok) out.custom = verdict.shortcut;
  return out;
}

function scrubPythonEnv() {
  const env = Object.assign({}, process.env);
  for (const name of ['VIRTUAL_ENV', 'PYTHONPATH', 'PYTHONHOME']) delete env[name];
  return env;
}

function unrefTimer(handle) {
  if (handle && typeof handle.unref === 'function') handle.unref();
  return handle;
}

class PushToTalk {
  constructor({ userDataDir, isLocked } = {}) {
    this._home = userDataDir;
    this._prefsPath = path.join(userDataDir, 'push-to-talk.json');
    this._lockedNow = typeof isLocked === 'function' ? isLocked : () => false;
    const saved = loadChoice(this._prefsPath);
    this._mode = saved.mode;
    this._custom = saved.custom;
    this.defaultBlockedBy = null;
    this.status = { state: 'off', error: null };
    this._win = null;
    this.child = null;
    this.readyTimer = null;
    this._retries = 0;
    this.backendIndex = 0;
    this._ipcWired = false;
    this.gesture = new PttGesture();
    GESTURES.forEach((name) => this.gesture.on(name, () => this._toVoice(name)));
  }

  mode() {
    return this._mode;
  }

  // ── which shortcut ────────────────────────────────────────────────────────

  _defaultShortcut() {
    const pick = this.defaultBlockedBy === null ? keys.DEFAULT_SHORTCUT : keys.FALLBACK_SHORTCUT;
    return keys.validateShortcut(pick).shortcut;
  }

  _active() {
    return this._custom ? this._custom : this._defaultShortcut();
  }

  _persist() {
    const c = this._custom;
    const body = { v: 2, mode: this._mode, shortcut: c ? { code: c.code, mods: c.mods.slice() } : null };
    try {
      fs.mkdirSync(path.dirname(this._prefsPath), { recursive: true });
      require('./set-aside').setAsideUnlessJson(this._prefsPath, { label: 'PTT' });
      writeAtomic(this._prefsPath, JSON.stringify(body, null, 2));
    } catch (problem) {
      console.warn('[PTT] preference was not saved:', problem && problem.message);
    }
  }

  _state() {
    const now = this._active();
    return {
      status: Object.assign({}, this.status),
      supported: { shortcut: supportedPlatform() },
      defaultBlockedBy: this.defaultBlockedBy,
      defaultLabel: this._defaultShortcut().label,
      shortcut: { label: now.label, code: now.code, mods: now.mods.slice() },
      mode: this._mode,
    };
  }

  _broadcast() {
    const snapshot = this._state();
    let all = [];
    try {
      all = electron.BrowserWindow.getAllWindows() || [];
    } catch {
      all = [];
    }
    all.forEach((w) => {
      try {
        if (w && !w.isDestroyed()) w.webContents.send('ptt:state', snapshot);
      } catch {
        /* that window is closing */
      }
    });
  }

  _setStatus(state, error = null) {
    const was = this.status;
    if (was.error === error && was.state === state) return;
    this.status = { state, error };
    this._broadcast();
  }

  registerIpc() {
    if (this._ipcWired) return;
    this._ipcWired = true;
    electron.ipcMain.handle('ptt:get-state', () => this._state());
    electron.ipcMain.handle('ptt:set-prefs', (_event, patch) => this._setPrefs(patch));
  }

  _refuse(code, extra) {
    return Object.assign({ ok: false, code }, extra || {}, { state: this._state() });
  }

  _setPrefs(patch) {
    if (patch === null || typeof patch !== 'object') return this._refuse('bad_request');
    const { mode, shortcut } = patch;
    if (mode !== undefined && !LISTEN_MODES.includes(mode)) return this._refuse('bad_mode');
    let nextCustom = this._custom;
    if (shortcut === 'default') {
      nextCustom = null;
    } else if (shortcut !== undefined) {
      const verdict = keys.validateShortcut(shortcut);
      if (!verdict.ok) return this._refuse(verdict.code, { message: verdict.message });
      nextCustom = verdict.shortcut;
    }
    const before = this._active().label;
    if (mode !== undefined) this._mode = mode;
    this._custom = nextCustom;
    this._persist();
    // A different key needs a fresh helper.
    if (before !== this._active().label) {
      this._retries = 0;
      this._stopHelper();
    }
    this._sync();
    this._broadcast();
    return { ok: true, state: this._state() };
  }

  // ── window and voice ──────────────────────────────────────────────────────

  setWindow(win) {
    const usable = win && !win.isDestroyed() ? win : null;
    this._win = usable;
    if (usable && typeof usable.on === 'function') {
      usable.on('closed', () => {
        if (this._win === usable) this._win = null;
        this._sync();
      });
    }
    this._sync();
  }

  _wanted() {
    return this._mode === 'ptt' && this._win !== null && supportedPlatform();
  }

  _toVoice(type) {
    // A locked app may have a stranger in front of it: only a release goes through.
    if (this._lockedNow() && type !== 'release') return;
    const w = this._win;
    try {
      if (w && !w.isDestroyed()) w.webContents.send('ptt:event', { type, at: Date.now() });
    } catch {
      /* the window is closing */
    }
  }

  shutdown() {
    this._stopHelper();
  }

  _sync() {
    if (!this._wanted()) {
      this._stopHelper();
      return;
    }
    if (this.child === null) this._startHelper();
  }

  // ── the helper process ────────────────────────────────────────────────────

  // What to run on Windows, or null when the script could not be written.
  _windowsLaunch(sc) {
    const file = path.join(this._home, 'ptt', 'ptt-helper.ps1');
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, PTT_HELPER_PS1, 'utf8');
    } catch (problem) {
      console.warn('[PTT] helper was not written:', problem && problem.message);
      return null;
    }
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file];
    args.push('-ParentPid', String(process.pid));
    args.push('-Mods', String(sc.modBits), '-Vk', String(sc.vk), '-Scan', String(sc.scan || 0));
    return { cmd: 'powershell.exe', args, opts: { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] } };
  }

  _linuxLaunch(sc) {
    const order = linuxBackends();
    const backend = order[Math.min(this.backendIndex, order.length - 1)];
    const { command, args } = linuxHelperCommand(sc, { backend });
    return { cmd: command, args, opts: { env: scrubPythonEnv(), stdio: ['pipe', 'pipe', 'pipe'] } };
  }

  _startHelper() {
    if (this.child) return;
    const os = current().os;
    const sc = this._active();
    const plan = os === 'windows' ? this._windowsLaunch(sc) : this._linuxLaunch(sc);
    if (!plan) {
      this._setStatus('error', 'helper');
      return;
    }
    let proc;
    try {
      proc = spawn(plan.cmd, plan.args, plan.opts);
    } catch (problem) {
      console.warn('[PTT] helper did not start:', problem && problem.message);
      this._setStatus('error', 'helper');
      return;
    }
    this.child = proc;
    proc.errTail = '';
    this._setStatus('starting', null);

    const waitMs = os === 'windows' ? TIMING.readyWindowsMs : TIMING.readyLinuxMs;
    this.readyTimer = setTimeout(() => {
      this.readyTimer = null;
      if (this.child !== proc || this.status.state !== 'starting') return;
      console.warn('[PTT] helper did not report ready in time');
      this._setStatus('error', 'helper');
      this._stopHelper(true);
    }, waitMs);

    const feed = protocolReader((message) => {
      if (this.child === proc) this._onHelper(message);
    });
    const { stdout, stderr } = proc;
    if (stdout) {
      if (typeof stdout.setEncoding === 'function') stdout.setEncoding('utf8');
      stdout.on('data', feed);
    }
    if (stderr) {
      if (typeof stderr.setEncoding === 'function') stderr.setEncoding('utf8');
      stderr.on('data', (piece) => {
        proc.errTail = (proc.errTail + String(piece)).slice(-KEEP_STDERR);
      });
    }
    proc.on('error', (problem) => console.warn('[PTT] helper error:', problem && problem.message));
    proc.on('exit', (code) => this._helperGone(proc, code));
  }

  _clearReady() {
    clearTimeout(this.readyTimer);
    this.readyTimer = null;
  }

  _helperGone(proc, code) {
    if (proc !== this.child) return; // an earlier helper finishing late
    this._clearReady();
    this.child = null;
    this.gesture.reset();
    if (proc.onPurpose || this.status.state === 'error') return; // nothing a retry would fix
    const lastLines = String(proc.errTail || '').trim().split(/\r?\n/).slice(-3);
    if (lastLines.join('')) console.warn('[PTT] helper said:', lastLines.join(' | '));
    console.warn(`[PTT] helper stopped (${code})`);
    if (!this._wanted()) return this._setStatus('off', null);
    if (this._retries >= TIMING.retries) return this._setStatus('error', 'helper');
    this._retries += 1;
    this._setStatus('starting', null);
    unrefTimer(setTimeout(() => {
      if (this.child === null && this._wanted()) this._startHelper();
    }, this._retries * TIMING.retryStepMs));
  }

  _stopHelper(keepStatus = false) {
    const proc = this.child;
    this.child = null;
    this._clearReady();
    this.gesture.reset();
    if (proc) {
      proc.onPurpose = true;
      try {
        proc.stdin.write('quit\n');
      } catch {
        /* its stdin is already shut */
      }
      unrefTimer(setTimeout(() => {
        try {
          proc.kill();
        } catch {
          /* it already left */
        }
      }, TIMING.killDelayMs));
    }
    if (keepStatus) return;
    this._setStatus(this._wanted() ? 'starting' : 'off', null);
  }

  _onHelper(msg) {
    switch (msg.ev) {
      case 'hk':
        this.gesture.hotkey();
        return;
      case 'up':
        this.gesture.keyUp();
        return;
      case 'ready':
        break;
      default:
        return;
    }
    clearTimeout(this.readyTimer);
    this.readyTimer = null;
    const reason = typeof msg.why === 'string' ? msg.why.slice(0, 200) : '';
    const code = Number(msg.error);

    if (Number(msg.ok) === 1) {
      this.gesture.setTiming(msg.delay, msg.interval);
      this._retries = 0;
      this._setStatus('ready', null);
    } else if (Number(msg.fallback) === 1 && this.backendIndex < linuxBackends().length - 1) {
      console.warn('[PTT] helper cannot run here, trying the next one:', reason);
      this.backendIndex += 1;
      this._stopHelper(true);
      this._sync();
    } else if (code === TYPES_A_LETTER) {
      this._onLetter(msg.ch);
    } else {
      if (reason) console.warn('[PTT] shortcut was not registered:', reason);
      this._setStatus('error', code === WIN_HOTKEY_TAKEN ? 'taken' : 'register');
    }
  }

  // The default key types a letter on one of the user's layouts. Binding it would block that
  // letter in every app, so this PC moves to the fallback shortcut (Ctrl + Space) instead.
  _onLetter(ch) {
    if (this._custom !== null || this.defaultBlockedBy !== null) {
      this._setStatus('error', 'letter');
      return;
    }
    this.defaultBlockedBy = typeof ch === 'string' && ch.length > 0 ? ch : '?';
    console.warn(`[PTT] the default key types "${this.defaultBlockedBy}" here; using ${this._defaultShortcut().label}`);
    this._retries = 0;
    this._stopHelper();
    this._sync();
    this._broadcast();
  }
}

module.exports = { PushToTalk, PTT_HELPER_PS1, supportedPlatform, linuxHelperCommand, linuxBackends, LINUX_HELPERS };
