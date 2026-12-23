# Platform Architecture

The target design for running JARVIS natively on Windows, Linux and macOS: one Universal Platform API, one resolver, one adapter per operating environment.

> **Status: partly built.** Steps 1 to 3 of the migration (section 7.2) exist since 13 Dec 2026: `electron/platform/` is the live Node platform layer (resolver, contract, capabilities, probes, OS adapters). The Python half (`jarvis_platform/`) and the later steps are still proposed. Anything else in this file exists in the code only where it is marked **Exists**; on 10 December 2026, when the design was written, neither folder existed. The design merges the adapter contracts proposed by the three audits recorded in [CROSS_PLATFORM_AUDIT.md](CROSS_PLATFORM_AUDIT.md); finding IDs such as `EL-06` or `PY-01` point there.

This file covers the platform layer only. The processes, the request path and the repository layout are in [ARCHITECTURE.md](ARCHITECTURE.md) and [ARCHITECTURE_MAP.md](ARCHITECTURE_MAP.md); the security boundaries with the operating system are in [SYSTEM_BOUNDARIES.md](SYSTEM_BOUNDARIES.md) §7 to §9. They are not repeated here.

## 1. The owner's rule

Set by the owner on 10 December 2026 for the implementation phase:

> A chain of `if (process.platform === 'win32') … else if ('linux') … else if ('darwin')` is platform detection, not cross-platform architecture. Never report such work as cross-platform support.

What follows from it:

1. Shared code calls a typed platform contract. It does not check the OS. One resolver picks the adapter.
2. Each OS adapter is its own module with a real native implementation. A branch that returns "not supported" is not an implementation.
3. Capability detection checks the real backend (portal present, AT-SPI running, keyring unlocked, PipeWire up), not the OS name.
4. All adapters pass the same contract tests. Results are structured and verified; no fake success.
5. A guard test fails when `process.platform`, `os.platform()`, `sys.platform` or `platform.system()` appears outside the platform layer, with a short reviewed allowlist.
6. An OS is "supported" only after a real run on that OS.

How each point is enforced is in section 8.

## 2. Where the code is today (exists today)

The repository already has platform pieces. They are real, and the design below reuses them. What they are not is a layer: callers still branch on the OS.

| Fact | Evidence |
|---|---|
| OS checks are spread across the main process | `process.platform` or `os.platform()` appears on 54 lines in 30 files under `electron/` (grep, 10 December 2026) |
| OS checks are spread across the Python code | `sys.platform`, `platform.system()` or `os.name` appears in 22 non-test Python files under `jarvis-voice/`, `jarvis-computer/` and `wake_word_bg.py` (same grep) |
| The renderer has none, and also no capability information | zero platform branches in `src/renderer`; `electron/preload.js` exposes no platform value (UI-01) |
| A "platform utilities" module exists and prescribes the branching pattern (retired in `7852d20`; kept here as the audit found it) | `electron/services/platform-utils.js`: its header calls itself the "single source of truth for OS detection" and shows `if (isWindows) { … } else if (isMac) { … }` as the way to use it. Only three files import it. This is the pattern the owner's rule replaces |
| Several services already take the platform as an injected parameter | `launch-at-login.js`, `notification-reader.js`, `os-reminders.js`, `gesture-motor.js`, `facelock-manager.js` (CI-05). These are the closest thing to adapters today |
| Linux helpers exist as separate modules | `electron/services/linux-desktop.js`, `electron/services/process-tree.js`, `jarvis-computer/linux_windows.py`, `jarvis-computer/portal_screenshot.py` |
| The engine has one switch module | `jarvis-voice/jarvis_voice/hostos.py` (`IS_WINDOWS`, `IS_MAC`, `IS_LINUX`, `SHELL_TOOL`, prompt rewrites); other engine files still check `os.name` themselves (`config.py:608`, `hands.py:287`, and the screen HUD's `jarvis-computer/esc_guard.py`) |
| Results are not uniform | some services return `{ ok, error }`, some throw, some return `supported: false`, and some report success without acting: pyautogui on Wayland (PY-01; removed with the sidecar on 22 Dec 2026), robotjs on macOS without the Accessibility grant (EL-06), `open -a` in lean mode (PY-20), `desktopCapturer` on macOS without Screen Recording (EL-11) |

## 3. Layering (proposed)

```
 UI                      src/renderer (React)                         reads capabilities, never the OS
   │  IPC (preload allowlist)
 Brain                   jarvis-voice/jarvis_voice (agent, tools)     decides what to do
   │
 Planner                 the brain's own tool loop (Claude Agent SDK); turns a goal into steps
   │                     electron tool handlers in electron/main/ipc
 Permission gateway      electron/services/command-policy.js, engine-policy.js, fs-policy.js;
   │                     jarvis_voice/safety.py, tasks/guard.py, action_checks.py;
   │                     the approval setting                         allow / ask / deny, before any OS call
 Platform API            electron/platform (Node)  ·  jarvis_platform (Python)
   │                     one typed contract, the same names on both sides
 Capability resolver     probes the real backends once at start and on change;
   │                     picks one adapter; answers "can this run, and if not, why and what fixes it"
 OS adapter              windows · linux-x11 · linux-wayland-portal · linux-wayland-wlroots · macos
   │                     one module per capability per environment
 Native API              Win32 / UIA / PowerShell helpers · X11, portals, AT-SPI, PipeWire, logind ·
   │                     Quartz, AX, CoreAudio, TCC
 Result verification     did the action take effect? The answer travels back up in the result
```

Rules of the layering:

- **Only the resolver reads the OS.** Everything above the Platform API is OS-neutral. Everything below the resolver is OS-specific and lives in an adapter folder.
- **The permission gateway sits above the Platform API and exists today.** Policy decisions (deny lists, file roots, approvals) do not move into adapters. The gateway does need a per-dialect input: `review_shell(cmd, dialect)` with `powershell` or `bash` (PY-07, PY-09), and per-OS root lists, supplied by the adapter's `paths`.
- **Five environments, not three operating systems.** Linux splits by what the session can really do: X11; Wayland with full portals (GNOME, KDE); Wayland on wlroots-style compositors (Hyprland, Sway). The split is decided by probing, not by reading a desktop name (section 6).
- **Two processes, one contract.** The Electron main process and the Python engines both touch the OS. Each gets its own implementation of the same contract (section 7). Where both could do a job, one owns it: section 5 names the owner.
- **Verification is part of the call**, not a later test. An adapter that cannot confirm an effect says so (`verificationStatus: "unverified"`); it never reports `verified` on trust.

## 4. The contract (proposed)

### 4.1 Structured result

Every Platform API call returns this object and never throws across the API boundary. Inside the Python package a backend may raise a typed `PlatformError(code, message)`; the API wrapper turns it into the same object.

| Field | Type | Meaning |
|---|---|---|
| `success` | boolean | the action was carried out |
| `platform` | string | the environment that served the call: `windows`, `linux-x11`, `linux-wayland-portal`, `linux-wayland-wlroots`, `macos` |
| `capability` | string | the capability id, for example `input.pointer` or `capture.screen` |
| `executionMethod` | string | the backend that did the work, for example `sendinput`, `xtest`, `portal.RemoteDesktop`, `ydotool`, `cgevent` |
| `result` | any or null | the payload (image, window list, path, handle) |
| `verificationStatus` | string | `verified`, `unverified`, `failed` or `not-applicable` (pure queries) |
| `errorCode` | string or null | one of the standard codes below; null on success |
| `errorMessage` | string or null | plain text for the user or the brain, with the fix when there is one ("install `python-gobject`") |
| `recoverable` | boolean | true when a retry, a permission grant or an install can make the same call succeed |

`success: true` with `verificationStatus: "failed"` is not allowed. A call whose effect was checked and not seen returns `success: false` with `VERIFICATION_FAILED`.

### 4.2 Standard error codes

| Code | When | Recoverable |
|---|---|---|
| `UNSUPPORTED_CAPABILITY` | the environment has no way to do this at all (for example reading other apps' notifications on macOS) | no |
| `PERMISSION_DENIED` | the OS or the user refused (TCC on macOS, a portal consent answered "no", a missing group right) | yes, after a grant |
| `DEPENDENCY_MISSING` | a package, daemon or helper is absent (`python-gobject`, a portal backend, `playerctl`, `wl-clipboard`) | yes, after an install |
| `APPLICATION_NOT_FOUND` | the named app or window does not exist | no |
| `TIMED_OUT` | the backend did not answer in time | yes |
| `PLATFORM_RESTRICTION` | the capability exists but this session forbids this form of it (always-on-top on Wayland, clipboard read without focus, input into a secure field) | no |
| `SESSION_EXPIRED` | a portal session or restore token is no longer valid | yes, after a new consent |
| `DEVICE_UNAVAILABLE` | no microphone, camera, display or X display | yes, when the device appears |
| `USER_CANCELLED` | the user closed a consent dialog or pressed stop | yes |
| `VERIFICATION_FAILED` | the call ran but its effect was not observed | yes |

`UNSUPPORTED_CAPABILITY` is an honest answer, not an implementation. An environment whose adapter answers it for a capability is listed as "Unsupported by platform" or "Pending" in [PLATFORM_COMPATIBILITY_MATRIX.md](PLATFORM_COMPATIBILITY_MATRIX.md), never as supported.

This replaces three conventions proposed separately by the audits: `{ ok: false, code: 'unsupported', hint }` (Electron audit), `raise Unsupported(reason)` (Python audit) and "one of the eight matrix statuses plus `reason` and `fix`" (packaging audit). The matrix status of a feature is derived from the capability resolver's answer; it is not a second vocabulary.

### 4.3 Functions

"Owner" is the process that implements the function. "Exists" in an environment column means working code is in the repository today (file named); everything else is proposed, and none of it has been run outside Windows.

**Capabilities, identity and paths**

| Function | Owner | Windows today | Linux X11 | Linux Wayland | macOS |
|---|---|---|---|---|---|
| `describe()` → `{ os, arch, sessionType, desktop, packaged, packageKind }` | main | `process.platform`, `process.arch` (`main.js:1660`) | `XDG_SESSION_TYPE`, `XDG_CURRENT_DESKTOP` | plus `WAYLAND_DISPLAY`; `packageKind` from `APPIMAGE` or the install path | `darwin`, arm64 / x64 |
| `capabilities()`, `feature(id)` | both | scattered `supported` flags (`facelock-manager.js:63`, `push-to-talk.js:192, 296`, `desktop-presence.js:411`, `launch-at-login.js:75`, `notification-reader.js:189`) | one shape, from probes | adds portal probes | adds permission probes |
| `dependency(name)` → `{ present, version, hint }` | both | none | `which`; D-Bus introspection; `python3 -c "import gi"` | same | Homebrew paths (`computer-runtime.js:96-97` already looks there) |
| `permission(kind)`, `requestPermission(kind)` for `microphone`, `camera`, `screen`, `accessibility`, `automation`, `input-monitoring` | main | not applicable | not applicable | portal consent state is not queryable: `not-determined` | `systemPreferences.getMediaAccessStatus`, `askForMediaAccess`, `isTrustedAccessibilityClient`; from Python `AXIsProcessTrusted`, `CGPreflightScreenCaptureAccess` |
| `secrets.status()` → `{ available, backend, protected }` | main | `key-store.js` over `safeStorage` (DPAPI). **Exists** | `safeStorage.getSelectedStorageBackend()`; `--password-store=gnome-libsecret` when a Secret Service exists | same | Keychain |
| `strings()` → `osName`, `fileManager`, `trash`, `settingsPathMic`, `modKey` | main | "Windows", "Explorer", "Recycle Bin", "Ctrl" (fixed in the string files today) | "Linux", "Files", "Trash", "Ctrl" | same | "macOS", "Finder", "Trash", "⌘" |
| `paths.*` (userData, memory, faces, documents, logs, temp), `knownFolder(name)`, `profileDir()`, `stateDir()` | both | scattered: `main.js:88-116`, `main/shared/paths.js`, `jarvis-bootstrap.js`, `file-memory/service.js:43`; `config._known_folder`, `safety.py:1133`, `undo.py:72` | one module, one lower-case root; `user-dirs.dirs`; `$XDG_CONFIG_HOME/jarvis`, `$XDG_STATE_HOME/jarvis` | same | `~/Library/Application Support/Jarvis`; `~/<Name>` |
| `identity.appId()`, `windowIcon()`, `windowChrome()` | main | AppUserModelID, `icon.ico`, hidden bar + overlay on the right (`main.js:100, 103, 381, 399`). **Exists** | one desktop-file id (form undecided, see section 9), `icon.png`; controls side decided by the desktop | same | bundle id, `.icns`, `hiddenInset` |
| `openInFileManager(path)`, `trash(path)` | main | `shell.showItemInFolder`, `shell.trashItem`. **Exists** | same Electron calls (need `xdg-utils`, a trash-capable desktop or `gio`) | same | same |

**Session, shortcuts, windows and apps**

| Function | Owner | Windows today | Linux X11 | Linux Wayland | macOS |
|---|---|---|---|---|---|
| `session.onLock / onUnlock / isLocked` | main | `powerMonitor` `lock-screen` / `unlock-screen`. **Exists** | logind `Lock` / `Unlock` / `LockedHint`, `org.freedesktop.ScreenSaver` | same | `powerMonitor`. **Exists** |
| `session.idleSeconds()` | main | `powerMonitor.getSystemIdleTime()`. **Exists** | same | same (to verify) or `ext-idle-notify` | same |
| `session.busySignals()` → foreground, mic users, display inhibited | engine | `floor.py:211-327`. **Exists** | X11 foreground + PipeWire + ScreenSaver inhibitors | compositor IPC + PipeWire + inhibitors | `NSWorkspace` + `pmset -g assertions` + CoreAudio |
| `hotkey.register(accel, { hold })` → `down` / `up` | main | `push-to-talk.js` (RegisterHotKey helper), `globalShortcut`. **Exists** | `globalShortcut` | GlobalShortcuts portal; compositor binding + a CLI argument as fallback | `globalShortcut` |
| `hotkey.watchStopKey(cb)` (computer use) | HUD | `esc_guard.py` (`WH_KEYBOARD_LL`). **Exists** | XRecord / XInput2 | GlobalShortcuts portal with a non-Esc shortcut | `CGEventTap` |
| `windows.active()`, `list()`, `watch(cb)` | main | PowerShell + `user32.dll` (`desktop-manager.js:600-655`, `awareness-focus-watch.js`). **Exists** | `_NET_ACTIVE_WINDOW` / `_NET_CLIENT_LIST`; AT-SPI fallback (`linux-desktop.js` + `linux_windows.py`, **exists**) | `swaymsg`, `hyprctl`, KWin D-Bus; AT-SPI (**exists**) | `osascript` System Events (`electron/platform/adapters/macos/windows.js`, **exists**, never run on a Mac); `CGWindowListCopyWindowInfo` |
| `windows.activate(window)` | engine | `windows_tools.py` (focus a window by id) | EWMH `_NET_ACTIVE_WINDOW` message | compositor IPC where it exists | `NSRunningApplication.activate` |
| `windows.privateRects()` | engine | `jarvis_voice/desktop.py: private_windows`. **Exists** | from the window list | where geometry is known; otherwise block the task | from the window list |
| `apps.open(name)`, `apps.openUrl(url)` | both | `resolveWindowsLaunch` + `shell.openPath`; `lean.py:874-918`. **Exists** | `.desktop` lookup (`linux-desktop.js:68-215`, `lean.py:921-1043`, **exist**, duplicated), `xdg-open` | same | `open` (`electron/platform/apps.js`, **exists**; `platform-utils.js` retired in `7852d20`; must read the exit code, PY-20) |
| `uiTree.tree(window)`, `act(element, action)`, `isPassword(element)` | engine | `jarvis_voice/uia.py:379-585`. **Exists** | AT-SPI2 | AT-SPI2 (actions, no coordinates) | AXUIElement (pyobjc) |

**Screen, input, clipboard and audio**

| Function | Owner | Windows today | Linux X11 | Linux Wayland | macOS |
|---|---|---|---|---|---|
| `screens.list()` | both | `desktop_layout.read_screens`, `jarvis_voice/desktop.py:200-215`. **Exists** | RandR via python-xlib | ScreenCast stream `position` / `size`; `wlr-randr`, `hyprctl monitors -j` | `CGGetActiveDisplayList`, `CGDisplayBounds` |
| `capture.screen({ display, region })` | both | `desktopCapturer` (`screen-shots.js`); the engine hands' screenshot (`hands.py`). **Exists** | `PIL.ImageGrab.grab(xdisplay)` or `mss`; portal Screenshot (**exists**) | ScreenCast + PipeWire frame with a restore token; Screenshot portal fallback (`portal_screenshot.py`, **exists**) | `desktopCapturer` after a Screen Recording check; `CGDisplayCreateImage` / ScreenCaptureKit |
| `input.pointer()` | engine | `GetCursorPos` (`hands.py:421`). **Exists** | `XQueryPointer` | not available in general; track own moves; `hyprctl cursorpos` | `CGEventGetLocation` |
| `input.move / click / drag / scroll` | both | `SendInput` (`hands.py`), `@jitsi/robotjs`. **Exists** | XTEST, robotjs with scale correction (**exists** apart from the scale fix) | RemoteDesktop portal `NotifyPointer*` (GNOME, KDE); `zwlr_virtual_pointer_v1` or `ydotool` (wlroots) | `CGEventPost` (pyautogui, robotjs) after an Accessibility check |
| `input.key(combo)`, `input.typeText(text)` | both | `SendInput` with `KEYEVENTF_UNICODE`. **Exists** | XTEST; clipboard paste for non-ASCII | `NotifyKeyboardKeysym`; `zwp_virtual_keyboard_v1` (`wtype`) | `CGEventKeyboardSetUnicodeString` |
| `clipboard.get()`, `set(text)` | both | `clipboard-compat.js`. **Exists** | `xclip` / `xsel` | `wl-copy` / `wl-paste`; read only while focused | `pbcopy` / `pbpaste` |
| `audio.captureSystem()` | main | `getDisplayMedia` with `audio: 'loopback'`. **Exists** | sink monitor (`parec` / `pw-record`, or `getUserMedia` on the monitor device) | same | ScreenCaptureKit helper, `desktopCapturer` audio on 14.2+, or BlackHole (route undecided) |
| `audio.openMic(rate, device)` (wake word) | wake process | PyAudio (`wake_word_bg.py:486-506`). **Exists** | sounddevice or the `pw-record` pipe (pipe **exists**) | same | sounddevice (CoreAudio) |
| `audio.micUsage.watch(cb)` → app name or null | main | Core Audio sessions (`desktop-presence-native.js`, focus watcher). **Exists** | `pactl -f json list source-outputs` | same | CoreAudio helper (app name not available without one) |

**Shell, processes, Python and packaging**

| Function | Owner | Windows today | Linux X11 | Linux Wayland | macOS |
|---|---|---|---|---|---|
| `shell.run(cmd, { cwd, timeout })`, `shell.kill` | main | `shell-runner.js` (PowerShell, cmd fallback, `taskkill`). **Exists** | `bash -lc`, exit-based result, process-group kill (a plain `exec` under `/bin/sh` **exists**, `system-handlers.js:290-310`) | same | `zsh -lc` / `bash -lc` |
| `shell.tool()`, `shell.promptVars()` | engine | `hostos.py`. **Exists** | **exists** | **exists** | **exists** |
| `shell.review(cmd, dialect)` | gateway | `safety.review_powershell`, `command-policy.js`. **Exists** | same functions; Bash normaliser to add (PY-07) | same | same |
| `process.killTree(pid, { sync })` | main | `taskkill /T /F`. **Exists** | `process-tree.js`. **Exists** | same | same |
| `process.parentAlive(ref)` | engine, wake | `OpenProcess` + `WaitForSingleObject` (`server.py:118-146`, `wake_word_bg.py:59-85`). **Exists** | `os.kill(pid, 0)` (**exists**) or `pidfd_open` | same | `os.kill(pid, 0)` |
| `python.launch(runtimeName)` → `{ python, args, env, mode, problem }` | main | `python-runtime.js` `venvLaunch` (venv redirector, or base interpreter + `__PYVENV_LAUNCHER__`). **Exists** | base interpreter + the runtime's site-packages, no write into the install folder | same | same, signed binaries |
| `python.resourcesRoot()`, `pythonHome()`, `writableRuntimeDir(name)` | main | `process.resourcesPath`; `python-runtime/python`. **Exists** | read-only when `APPIMAGE` is set or the folder is not writable; `python/bin`; `userData/runtimes/<name>` | same | `Contents/Resources`, always read-only |
| `python.stageForPackage()` (build time) | tools | `tools/prepare-dist.js` (robocopy, `python.exe`). **Exists** | `fs.cpSync` keeping symlinks, checks `bin/python3`, sets modes | same | same, then signs every Mach-O |
| `nativeModules.probe()`, `loadRobot()`, `loadSqlite()` | main | `tools/native-probe.js` at install time; lazy `require` in three places; `memory/db.js:48-62`. **Exists** | probe at start; robotjs marked unusable when `DISPLAY` is empty, before any call (NAT-01) | same | plus the Accessibility permission |
| `mcp.spawnEnv()` | main | `mcp/stdio.js` `PASS_ENV` + PATHEXT + cmd shim. **Exists** | login-shell PATH + display and D-Bus variables | same | login-shell PATH |

**Desktop integration**

| Function | Owner | Windows today | Linux X11 | Linux Wayland | macOS |
|---|---|---|---|---|---|
| `autostart.get / set(on)` | main | `launch-at-login.js` (HKCU Run). **Exists** | XDG autostart file. **Exists** | same | `app.setLoginItemSettings` |
| `reminders.schedule / cancel` (app closed) | main | `os-reminders.js` (`schtasks`). **Exists** | `systemd-run --user` timers | same | launchd agent |
| `notifications.readMissed()` | main | `notification-reader.js` (`wpndatabase.db`). **Exists** | D-Bus monitor (live only) | same | no public API: `UNSUPPORTED_CAPABILITY` |
| `media.control(action)` | main | PowerShell SMTC (`media-browser.js`). **Exists** | `playerctl`. **Exists** | same | AppleScript per player, or unsupported |
| `tray.create(menu)` | main | none today | Electron `Tray` (StatusNotifierItem) | same | Electron `Tray` |
| `overlay.capabilities()` → `{ place, onTop, hoverForward }` | main | `desktop-presence.js` (all true). **Exists** | place and onTop true; hover by cursor poll or `setShape` | all false: use the tray, or run the app on XWayland | all true |
| `wallpaper.attach(win) / detach()` | main | `desktop-presence-native.js` (WorkerW). **Exists** | `type: 'desktop'` window (optional) | unsupported | native window needed |
| `screenState.watch(cb)` → `{ fullscreen, covered }` | main | `desktop-presence-native.js` (`SHQueryUserNotificationState`). **Exists** | `_NET_WM_STATE_FULLSCREEN` of the active window | compositor IPC (Sway, Hyprland) or unsupported | `CGWindowListCopyWindowInfo` helper or unsupported |

### 4.4 Result verification per capability (proposed)

| Capability | How the adapter confirms the effect | Exists today |
|---|---|---|
| `input.*` | a screen frame before and after; pointer position read back where the environment allows it | the engine's stale-screen check and no-change stop (`jarvis_voice/action_checks.py`) cover the loop, not the single call |
| `input.typeText` into an element | the element's text read back through the UI tree | partly, on Windows UIA: the element is re-resolved before acting (`jarvis_voice/uia.py`, `action_checks.py`) |
| `apps.open` | the process or a window of the app appears within a timeout | Linux looks the app up before starting it; macOS lean mode reports success blindly (PY-20) |
| `capture.screen` | the image is non-empty, has the expected size, and is not "wallpaper only" where a permission is missing | no (EL-11) |
| `hotkey.register` | the boolean `globalShortcut.register` returns; a portal bind response | no: the false case is silent (EL-04, UI-07) |
| `secrets` | the selected backend is read and a value is read back after a write | read-back verified on Windows only; backend never read (section 2.1 of the audit) |
| `autostart.set` | the entry is read back | yes (`launch-at-login.js` state parsing) |
| `shell.run` | the exit code | yes |
| `audio.captureSystem` | the track is live and carries non-silent frames | no (UI-08) |

## 5. Which process owns what (proposed)

| Concern | Owner | Why |
|---|---|---|
| Windows, tray, overlay, global shortcuts, secrets, autostart, permissions, capability service, Python launch | Electron main (`electron/platform`) | they are Electron or app-lifetime concerns |
| Screen frames, pointer and keyboard for computer use, the UI tree, the stop key | Python (`jarvis_platform`), used by the engine's screen tools | the planner loop lives there; the engine (`hands.py`) holds the Windows code (the sidecar's second copy was removed on 22 Dec 2026, PY-06) |
| Desktop tools asked by voice, Gesture Control, WhatsApp typing (robotjs today) | Electron main today; proposed to call the engine's input backend instead of keeping a second input stack | two stacks (robotjs in main, the engine's `SendInput` in Python; pyautogui left with the sidecar on 22 Dec 2026) share one Wayland limit (EL-06, NAT-01, PY-01). This move is an open decision |
| Portal sessions (ScreenCast + RemoteDesktop) | one holder only | one consent and one restore token; the holder is an open decision (section 9) |
| Shell dialect, prompt wording, known folders for the brain | Python (`jarvis_platform`, from `hostos.py`) | they shape what the model is told |

The capability answer is computed once in main and passed to the engines at start (environment or the existing start-up message), so the Python side does not have to repeat probes that need Electron.

## 6. Capability detection (proposed)

The resolver asks the machine, not the OS name. `describe()` records the OS only so that the right probe set runs and the right adapter folder loads.

| Capability | Probe | Not this |
|---|---|---|
| Session type | `XDG_SESSION_TYPE`, `WAYLAND_DISPLAY`, `DISPLAY`, then a live check that the display answers | assuming Wayland from the distribution |
| Portal interfaces | D-Bus introspection of `org.freedesktop.portal.Desktop` on the session bus: is `Screenshot`, `ScreenCast`, `RemoteDesktop`, `GlobalShortcuts` present, and which version | "GNOME has portals", "Hyprland has none" |
| Input injection | RemoteDesktop interface present; else `zwlr_virtual_pointer_v1` available or `ydotoold` reachable with access to `/dev/uinput`; else X display reachable for XTEST | "Linux uses xdotool" |
| Accessibility tree | the AT-SPI bus is running (`org.a11y.Bus`), `gi` and the `Atspi` typelib import on a system Python found with `which` | a hard-coded `/usr/bin/python3` (today: `linux-desktop.js:18`, `portal_screenshot.py:28`) |
| Secret store | `safeStorage.getSelectedStorageBackend()`: `gnome_libsecret`, `kwallet*` are protected; `basic_text` and `unknown` are not; plus whether `org.freedesktop.secrets` is owned on the bus | `safeStorage.isEncryptionAvailable()` alone (what `key-store.js` asks today; whether that is enough is the open question in the audit, section 2.1) |
| Audio | PipeWire or PulseAudio answers (`pactl info`, `pw-cli info`); a `*.monitor` source exists; one of `pw-record` / `parecord` / `arecord` is on PATH | "Arch has PipeWire" |
| Window list | compositor socket present (`SWAYSOCK`, `HYPRLAND_INSTANCE_SIGNATURE`), KWin on D-Bus, EWMH root properties on X11, else AT-SPI | `XDG_CURRENT_DESKTOP` string matching alone |
| Lock state | logind session object reachable; `LockedHint` readable | waiting for a `powerMonitor` event that never fires on Linux (EL-08) |
| Tray | a StatusNotifierWatcher is registered on the bus | assuming every desktop shows tray icons |
| macOS permissions | `getMediaAccessStatus('microphone' | 'camera' | 'screen')`, `isTrustedAccessibilityClient(false)`; from Python `AXIsProcessTrusted`, `CGPreflightScreenCaptureAccess` | calling the API and treating an empty result as success |
| Tools | `which` for `playerctl`, `tesseract`, `wl-copy`, `xclip`, `wtype`, `ydotool`; `tessdata` folder exists | failing inside the feature |
| Native modules | the module loads; for robotjs also "an X display is reachable" before any call (NAT-01) | loading at first use |

Rules:

- A probe result carries a reason and a fix (`DEPENDENCY_MISSING`, "install `xdg-desktop-portal-hyprland`"). The UI shows that text; it does not invent its own.
- Probes run at start and again on the events that change them: session bus name changes, a permission change on macOS, a display change, resume from sleep.
- The answer for a feature maps to exactly one matrix status. "Verified" is never produced by a probe; it is recorded by a person after a real run.
- Probes are pure functions over an injected `{ platform, env, which, dbusNames, safeStorage, systemPreferences }`, so every OS and session combination is testable on any machine.

## 7. Folder layout for this repository (proposed)

No parallel system: existing modules become adapters or move behind the resolver. The repository is not reorganised beyond this (see "Target layout against the repository" in [ARCHITECTURE.md](ARCHITECTURE.md)). Windows behaviour does not change: the Windows adapter wraps today's code as it is, which keeps the one rule worth keeping from the header of `platform-utils.js`.

```
electron/platform/                     Node half (main process). Exists (steps 1 to 3).
  index.js                             the resolver: the only file that reads process.platform
  contract.js                          capability ids, result builders ok() / fail(), error codes
  capabilities.js                      the capability service; answers the platform:capabilities IPC channel
  probes/                              session.js, portal.js, keyring.js, atspi.js, audio.js, tools.js, permissions.js
  adapters/
    windows/                           wraps today's Windows code, unchanged
    posix/                             shared by Linux and macOS: process-tree, shell, login-shell PATH
    linux/                             apps, autostart, media, session (logind), secrets switch, system-python
    linux-x11/                         windows (EWMH), overlay hit test, input scale
    linux-wayland-portal/              shortcuts, capture, input through portals (GNOME, KDE)
    linux-wayland-wlroots/             windows (swaymsg, hyprctl), input (virtual pointer, ydotool)
    macos/                             permissions (TCC), windows (osascript), autostart, launchd reminders
    fake/                              the fake adapter the contract tests and callers' unit tests use

jarvis-platform/jarvis_platform/       Python half (engine, screen HUD, wake word). Proposed.
  __init__.py                          the resolver: the only file that reads sys.platform / os.name
  contract.py                          the same capability ids and error codes, loaded from the shared JSON
  capabilities.py
  backends/                            windows.py, x11.py, wayland_portal.py, wayland_wlroots.py, macos.py, fake.py
  helpers/                             scripts that must run on the system Python (PyGObject)

shared/platform-contract.json          capability ids, error codes, result fields: one source for both halves. Proposed.

tests/platform/                        contract tests (Node) and the guard test. Proposed.
jarvis-platform/tests/                 contract tests (Python) and the Python guard test. Proposed.
```

`jarvis-platform/` would have to be added to `extraResources` in `electron-builder.yml` and to the import path of the three runtimes; that file is owned by other work and is not changed by this document.

### 7.1 What becomes what

| Existed when this was written (10 Dec 2026) | Becomes | What moves |
|---|---|---|
| `electron/services/platform-utils.js` (retired in `7852d20`; flags `isWindows` / `isMac` / `isLinux`, Chromium path lookup, user-agent string, `macOpenApplication`, `macGetActiveWindow`, `macListWindows`) | split and retired as a branching helper | the flags stay private to `electron/platform/index.js`; the three `mac*` functions go to `adapters/macos/` (`apps`, `windows`); the Chromium path lookup goes to `paths`. Its three importers call the Platform API instead |
| `electron/services/linux-desktop.js` | three Linux adapter modules | `desktopDirs`, `parseDesktopEntry`, `execToArgv`, `readEntries`, `matchEntry`, `findDesktopApp`, `openApplication`, `ALIASES` → `adapters/linux/apps.js`; `listWindows`, `pickActive` → the AT-SPI provider of `windows`; `screenshotPng` → the Screenshot-portal provider of `capture`; `helperScript`, `runHelper`, `SYSTEM_PYTHON` → `adapters/linux/system-python.js`, with the interpreter found by lookup instead of the fixed `/usr/bin/python3` |
| `electron/services/process-tree.js` (`parsePs`, `descendants`, `killTreePosix`) | `adapters/posix/process.js` | as is; add process groups to close the fork race (EL-28). The Windows `taskkill` calls in `computer-runtime.js`, `shell-runner.js` and `mcp/stdio.js` gather in `adapters/windows/process.js` |
| `electron/services/python-runtime.js` (`findPythonRuntimeRoot`, `pythonHomeDir`, `relocateVenv`, `relocateVenvStatus`, `venvLaunch`, `pythonSpawnEnv`) | `python.launch` | the Windows plan (venv redirector, `__PYVENV_LAUNCHER__` fallback) becomes the Windows adapter unchanged; a POSIX plan is added that starts the bundled interpreter with the runtime's site-packages and never writes into the install folder (EL-02, PY-03, PKG-03) |
| `electron/services/key-store.js` | stays the store; `secrets.status()` is added in front | the store keeps its fail-closed rule; the adapter supplies the backend reading and, on Linux, the `password-store` switch |
| `electron/services/launch-at-login.js` | `autostart` | the Windows and Linux branches become two adapters; macOS is added (PKG-08) |
| `electron/services/shell-runner.js`, `runPosixCommand` in `electron/main/ipc/system-handlers.js` | `shell.run` | Windows runner as is; POSIX runner rewritten to match it (EL-15) |
| `electron/services/push-to-talk.js` (PowerShell + C# helper), `desktop-presence-native.js`, `awareness-focus-watch.js`, `os-reminders.js`, `notification-reader.js`, the SMTC script in `media-browser.js`, inline PowerShell in `desktop-manager.js` and `fs-policy.js` | `adapters/windows/` modules for `hotkey`, `wallpaper`, `screenState`, `micUsage`, `windows`, `reminders`, `notifications`, `media`, drive list | moved as they are; the callers (`desktop-presence.js`, `awareness-manager.js`, `desktop-manager.js`) keep the OS-neutral logic and lose their branches |
| `@jitsi/robotjs` loaded in `desktop-manager.js`, `gesture-control.js`, `whatsapp-handlers.js` | one loader behind `input` | one guarded loader (`nativeModules.loadRobot`), used only by the adapters that can really deliver input |
| `jarvis-voice/jarvis_voice/hostos.py` (`IS_WINDOWS`, `IS_MAC`, `IS_LINUX`, `SHELL_TOOL`, `os_label`, `shell_tools`, `localize`) | the seed of `jarvis_platform` | the three flags become the resolver's private detection; `SHELL_TOOL`, `shell_tools`, `os_label` → `shell.tool()` and `describe()`; `localize` → `shell.promptVars()` with placeholders in the prompt files (PY-28). `hostos.py` stays as a thin import shim until its four importers (`agent.py`, `config.py`, `pipeline.py`, `work.py`) are moved |
| `jarvis-computer/linux_windows.py` | `jarvis_platform/helpers/`, the AT-SPI provider of `windows` | the script stays a standalone file because it runs on the system Python; later also the AT-SPI node source for `uiTree` (PY-19) |
| `jarvis-computer/portal_screenshot.py` | `jarvis_platform/helpers/`, the Screenshot-portal fallback of `capture.screen` | stays standalone for the same reason; the primary Wayland path becomes one ScreenCast session (PY-02) |
| `jarvis-computer/desktop_layout.py` | split | pure maths (`Screen`, `order`, `screen_at`, `layout_key`) stays shared; the Win32 reader (`read_screens`) → `backends/windows.py` as `screens.list` |
| `jarvis_voice/hands.py`, `desktop.py`, `uia.py`; `jarvis-computer/esc_guard.py`; Windows half of `floor.py` | `backends/windows.py` for `input`, `screens`, `uiTree`, `hotkey.watchStopKey`, `session.busySignals` | moved; the gates `os.name == "nt"` (`config.py:608`, `hands.py:287`, `esc_guard.py:175`) are replaced by `capabilities()` |
| `.desktop` lookup in `jarvis_voice/lean.py:921-1043` | `apps.open` in `jarvis_platform` | one copy (the sidecar's `open` override, PY-10, was removed with the sidecar on 22 Dec 2026) |
| `jarvis-computer/overlay_hud.py` | not an adapter | the HUD is proposed as an Electron window on every OS (PY-14, UI-12) |
| `tools/setup-runtimes.js`, `tools/prepare-dist.js` | build-time side of `python.*` | three-way package checks (PY-04, CI-06); cross-platform staging (PKG-02) |

### 7.2 Order of migration (proposed)

**Steps 1 to 3 exist since 13 Dec 2026.** What was built, and where it differs from the plan above:

- The contract is `electron/platform/platform-contract.json`, not `shared/`: only `electron/**` is packaged (`electron-builder.yml`). The Python half will read the same file.
- `electron/platform/contract.js`: `ok()`, `fail()`, `problems()` and `act()`. `act()` runs an action and its effect check: an effect that is not seen becomes `VERIFICATION_FAILED`, and a check that cannot tell leaves the result `unverified`.
- `electron/platform/index.js` (the resolver): `describe()` gives `os`, `sessionType`, `desktop`, `packageKind` and the environment id. It reads only `process.platform` and environment variables. Portal interfaces are not probed yet.
- `electron/platform/probes/`: `which()` (PATH lookup without starting anything) and `secretsStatus()` (`basic_text` and `unknown` are not protected).
- `electron/platform/capabilities.js`: ten capabilities so far (`secrets`, `faceLock`, `session.lock`, `input.desktop`, `capture.screen`, `tray`, `reminders.closed`, `computer.hud`, `notifications.readMissed`, and since "Identity 5" (`bd76e98`) `auth.osPrompt`). Each answer names the code it rests on, and is never "Verified".
- `auth.osPrompt` (the system's own "is it you" prompt, used by People to prove the Owner; `electron/platform/os-auth.js` with `adapters/windows/os-auth.js` and `adapters/macos/os-auth.js`): Windows, Windows Hello through `UserConsentVerifier`, started with Windows PowerShell: implemented, not verified by hand (the prompt has never been shown). macOS, Touch ID through Electron `systemPreferences`: implemented, never run on a Mac; People itself cannot be switched on on macOS yet, because it shares Face Lock's support rule, which answers "Pending" there. Linux: not offered, because the prompt a Linux desktop has (polkit) proves an administrator, not the person signed in to the session. The row is in [PLATFORM_COMPATIBILITY_MATRIX.md](PLATFORM_COMPATIBILITY_MATRIX.md).
- `electron/platform/adapters/fake/`: the fake adapter with a transport that can swallow the action.
- The `platform:capabilities` IPC channel (`electron/main/ipc/platform-handlers.js`, preload, `types/ipc.ts`). The page does not read it yet (UI-01 is still open).
- Tests: `tests/node/platform-contract.test.js`, `platform-handlers.test.js` and `platform-guard.test.js` (in `tests/node/`, so the existing `pnpm test` runs them).
- Step 4 has started (13 Dec 2026): `paths.js` (`pathKey`) replaces five "is this Windows" path comparisons; Face Lock's support check, the computer-use HUD gate and the notification reader gate ask the layer (`supports.js`, capability rules) instead of the OS name. Guard allowlist: 40 to 32 Node files. Behaviour on Windows is unchanged (same suites pass).
- macOS desktop integration and packaging (23 Dec 2026, [MACOS_SUPPORT.md](MACOS_SUPPORT.md) section 7 steps 8 and 9; never run on a Mac): one small resolver per concern, each answering from the resolver's description: `window-chrome.js` (frame and the side of the window buttons), `tray.js` (tray or menu-bar icon), `login-item.js` with `adapters/macos/login-item.js` (Start at sign-in; Windows and Linux keep their code in `launch-at-login.js`), `reminders.js` with `adapters/macos/launchd-reminders.js` (closed-app reminders), `system-sound.js` (meeting notes' system sound route), `python-dirs.js` (where the bundled Python may write), `engine-support.js` (the voice engine's macOS 14 floor). main.js's OS checks went from 8 lines to 5. The page has one platform helper too, `src/renderer/i18n/system.ts`, fed by the main process through `app-config:sync` (`os`, `windowControls`).


1. `shared/platform-contract.json`, the result builders, the fake adapter and the contract tests. No behaviour changes.
2. The capability service and the `platform:capabilities` channel; the renderer reads it (UI-01). Still no behaviour change on Windows.
3. The guard test with today's files as its starting allowlist (section 8.2).
4. Move one capability at a time behind the API, Windows adapter first (a wrap, not a rewrite), then the Linux adapter: `process`, `python.launch`, `secrets`, `apps`, `windows`, `capture`, `input`, `hotkey`, `session`, then the rest. Each move shrinks the allowlist.
5. macOS adapters after a first real macOS run exists (see [MACOS_SUPPORT.md](MACOS_SUPPORT.md)).

## 8. How the rule is enforced (proposed)

### 8.1 Contract tests shared by all adapters

- One test suite per capability, written against the contract, not against an adapter. It runs once per adapter: the fake, and each real adapter with its native layer replaced by a recorded or fake transport (fake D-Bus object, fake child process, fake `globalShortcut`, fake `systemPreferences`, fake `safeStorage` through the existing `_setSafeStorageForTest`).
- Every adapter must pass the same cases: the result has every field; `errorCode` is one of the ten; `success: true` never comes with `verificationStatus: "failed"`; an adapter that did not act never returns `success: true` (the "no fake success" case, driven by a transport that swallows the action); `DEPENDENCY_MISSING` and `PERMISSION_DENIED` carry a fix in `errorMessage`; `UNSUPPORTED_CAPABILITY` is returned only for capabilities the capability table lists as unsupported for that environment.
- A capability may not be listed as supported for an environment unless its adapter module exists and has a non-trivial implementation; a test fails if an adapter function body only returns `UNSUPPORTED_CAPABILITY` while the table claims support.
- The same cases exist on the Python side against the same `platform-contract.json`.
- These tests prove the contract. They do not prove the OS: that needs the native integration layer in [CROSS_PLATFORM_TESTING.md](CROSS_PLATFORM_TESTING.md).

### 8.2 The guard test

- Node: a test that scans `electron/`, `src/renderer/` and `tools/` for `process.platform`, `os.platform()`, `os.type()` and `navigator.platform` and fails on any hit outside `electron/platform/`.
- Python: a test that scans `jarvis-voice/`, `jarvis-computer/` and `wake_word_bg.py` for `sys.platform`, `platform.system()` and `os.name` and fails on any hit outside `jarvis_platform/`.
- A reviewed allowlist file names each exception with a one-line reason. On the day the test is added the allowlist holds today's call sites (30 files under `electron/`, 22 Python files), and it may only shrink: adding an entry needs a review, and the test also fails when an allowlisted file no longer contains a check, so stale entries are removed.
- Precedent in the repo: `tests/node/electron45-api-guard.test.js` guards against removed Electron APIs the same way.
- **Exists since 13 Dec 2026:** `tools/platform-guard.js` (the scan; `node tools/platform-guard.js` prints the counts) and `tests/node/platform-guard.test.js` with `tests/node/platform-guard-allowlist.json`. Each listed file holds a line count. A new file, or a higher count, fails. A lower count also fails until the list is lowered, so the list cannot go stale. The scan also counts the indirect reads: importing `platform-utils.js`, and `hostos.IS_*` in Python. On the first day it held 40 Node files (66 lines) and 22 Python files (40 lines). The plan's figures of 30 and 22 were counted before the Linux work of 13 Dec.
- Test files and the platform layer itself are outside the scan. Build scripts under `tools/` are scanned, because "not Windows means Linux" in `tools/setup-runtimes.js` is exactly the defect in PY-04 and CI-06.

### 8.3 The word "supported"

- The compatibility matrix is the only place a support claim is made, and its "Verified" status needs a recorded real run: date, commit, distribution, desktop, session type, who ran it (see the matrix's rules).
- A pull request that adds adapter code may move a cell to "Implemented but not manually verified", never further.

## 9. Open decisions

| # | Decision | Options | Needed from |
|---|---|---|---|
| 1 | The Linux desktop identity string | `com.jarvis.desktop.desktop` (EL-04) or `jarvis.desktop` (PKG-07) | a real GNOME and KDE Wayland run of the GlobalShortcuts portal |
| 2 | Behaviour when the secret store is `basic_text` | refuse (today's rule), or a deliberate opt-in to weak storage, or a passphrase-derived fallback | the owner; first the real Linux run that settles what happens today |
| 3 | One input stack or two | keep robotjs in main and the engine's input in Python, or route main's input through the Python backend | implementation phase |
| 4 | Who holds the portal session | main (Electron's `getDisplayMedia` with a stored token) or the engine's Linux screen helper (D-Bus client) | a real run on GNOME and KDE |
| 5 | Intel Mac support | a separate pin set, or "Apple Silicon, macOS 14+" only (PY-05) | the owner |
| 6 | Overlay on Wayland | tray only, or run the app under XWayland, or a layer-shell helper | the owner, after a real run |
| 7 | D-Bus access from Node | `dbus-next` (pure JS), `gdbus` as a child process, or the system-Python helper pattern already used | implementation phase |
