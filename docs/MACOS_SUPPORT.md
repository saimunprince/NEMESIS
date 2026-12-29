# macOS Support

The honest state of JARVIS on macOS, what blocks it, the native APIs proposed for each capability, the permissions it will need, and the ordered work.

> **Honest state, 10 December 2026.** JARVIS has never been run on macOS, in any form: not from source, not packaged, not in CI. The code has scattered `darwin` branches written without a Mac to test on. There is no macOS build target, no icon, no usage strings, no entitlements, no signing. Everything below is **predicted from source** and from Apple's and Electron's documentation. Findings such as `PY-04` are in [CROSS_PLATFORM_AUDIT.md](CROSS_PLATFORM_AUDIT.md); per-feature status is in [PLATFORM_COMPATIBILITY_MATRIX.md](PLATFORM_COMPATIBILITY_MATRIX.md).

> **Update, 23 December 2026 (work list steps 2, 3 and 5).** Owner default recorded in section 5: Apple Silicon only, macOS 14+ for the voice engine, macOS 13+ for the app. Built and unit-tested on Windows with fakes: the permissions adapter and capability service with a Settings group and honest `PERMISSION_DENIED` gates (section 4), lean `open -a` exit code (PY-20), the parent-watch `PermissionError` branch (PY-25), a wheel resolution check (`tools/mac-resolve-check.js`, PY-05) and a manual-only macOS CI workflow (`.github/workflows/macos.yml`). **Still nothing has run on a Mac**, and the CI workflow has not been started.
> **Update, 23 December 2026 (steps 6 and 7 of section 7, worktree branch).** The macOS adapters for the engine's screen hands, the Accessibility tree, the HUD and its Esc watch, the wake-word microphone and the login-shell PATH now exist as code with unit tests on fake pyobjc modules (`jarvis-voice/tests/test_mac_desk.py`, `test_wake_mic.py`, `jarvis-computer/tests/test_mac_hud.py`, `tests/node/posix-login-path.test.js`). **None of it has run on a Mac.** Sections 1, 3, 4 and 7 say what was built and what is left.

Linux on Arch comes first in the owner's plan. macOS work starts after it, except for the items in section 7 that cost nothing to do alongside.

> **Update, 23 December 2026 (macOS port, steps 8 and 9).** Target: Apple Silicon only, macOS 13+ for the app, macOS 14+ for the voice engine. Desktop integration and packaging code was written and unit-tested on Windows with fakes; **nothing was run, built or signed on a Mac**. What changed is marked "23 Dec" in sections 2, 3, 6 and 7.

## 1. What exists today

| Area | Where | State |
|---|---|---|
| Open an app, active window | `electron/platform/apps.js` (`open`), `electron/platform/adapters/macos/windows.js` (`macGetActiveWindow`); `platform-utils.js` was retired in `7852d20` | `open` and `osascript` System Events. Never run |
| Awareness focus | `electron/services/awareness-manager.js` | polls `osascript`; stops silently after 3 failures |
| Shell tool for the brain | `jarvis-voice/jarvis_voice/hostos.py` | Bash; prompt says "Mac PC" and `open` |
| Safety rules | `jarvis_voice/safety.py`, `electron/services/command-policy.js` | macOS entries in the POSIX rules (`launchctl load`, `dscl`, `csrutil disable`, `spctl --master-disable`, `security find-…-password`, `MAC_SYSTEM_DIRS`); file deny root is `~/Library` only |
| Process family kill | `electron/services/process-tree.js` | shared with Linux |
| App stays alive with no window | `electron/main.js` 1803-1805 | `darwin` branch |
| Lean-mode `open` | `jarvis_voice/lean.py` `_open_posix`, `_run_mac_open` | `open -a` (and `open <url>`) run to the end with a 5 s limit; a non-zero exit or no answer is reported as not opened (PY-20, 23 Dec 2026). Never run |
| Privacy permissions | `electron/platform/permissions.js`, `electron/platform/adapters/macos/permissions.js`, `probes/macos.js`; Settings > Safety > macOS permissions (`src/renderer/features/settings/MacPermissionsGroup.tsx`); IPC `platform:permissions`, `platform:permission-request`, `platform:permission-settings` | read without a prompt, asked for only from the user's press, gates before screenshot, Awareness picture, quick keys and gesture control (section 4). Never run |
| Engine parent watch | `jarvis-voice/server.py` `_parent_alive` | a parent that may not be signalled (another user) counts as alive (PY-25, 23 Dec 2026) |
| CI | `.github/workflows/macos.yml` | Apple Silicon `macos-14` runner, started by hand only (`workflow_dispatch`); never run |
| Wheel check | `tools/mac-resolve-check.js` | `uv pip compile --only-binary :all: --python-platform aarch64-apple-darwin` (and x86_64) per pinned list; run on Windows 23 Dec 2026 (section 5) |
| Chromium path for the browser manager | `platform-utils.js` | `chrome-mac-arm64`, `chrome-mac-x64` candidates |
| The engine's screen hands (pictures, pointer, keys, windows, controls) | `jarvis_voice/mac_desk.py`, picked by the one resolver `jarvis_voice/screen_desks.py` | Quartz (`CGWindowListCreateImage`, `CGEventPost`, `CGWindowListCopyWindowInfo`), AppKit (`NSWorkspace`), Accessibility (`AXUIElement`) through pyobjc 13.1 in the voice runtime (`sys_platform == "darwin"`). PERMISSION_DENIED with the fix when Screen Recording or Accessibility is missing. Off unless `[screen] aim` is switched on, as everywhere. 23 Dec 2026, never run |
| Computer-control HUD and Esc-to-stop | `jarvis-computer/mac_hud.py`, launch `macos-tk` in `electron/platform/hud.js` | linux_hud.py's Tk core on the computer runtime; accessory app, `NSWindowSharingNone`, mouse-transparent pill and ring; Esc through a listen-only Quartz event tap when Input Monitoring is given. 23 Dec 2026, never run |
| Wake-word microphone | `wake_word_bg.py` (`SoundDeviceMic`), `tools/setup-runtimes.js wake` | `sounddevice` 0.5.6 (its macOS wheel carries PortAudio); digital silence reported as `MICROPHONE_SILENT`. 23 Dec 2026, never run |
| Login-shell PATH for connectors and the engine | `electron/platform/shell-env.js`, `adapters/posix/login-path.js` | `$SHELL -ilc` once, 4 s limit, PATH put first (EL-16). 23 Dec 2026, never run |

Features that are honest stubs on macOS (they report "unsupported"): Face Lock, push-to-talk shortcut, media control, notification reader, living wallpaper. Start at sign-in and closed-app reminders have macOS code since 23 Dec (section 3), never run.

Tests: no test exercises a `darwin` branch on a real Mac. On macOS the Linux-launcher tests and one POSIX safety test skip, so macOS has almost no platform test of its own (PY-26, CI-05). There is a macOS CI workflow since 23 Dec 2026, started by hand only and not yet run (CI-01).

## 2. Blockers

In the order they are met.

| # | Blocker | Affects | Findings |
|---|---|---|---|
| 1 | Fixed (22 Dec 2026). `pnpm engines:setup` could not finish: the computer runtime's self-check imported `Xlib`, which pyautogui installs on Linux only. The sidecar and pyautogui are gone; the check is now `import numpy, PIL`, the screen HUD's only packages, the same on every system | both CPUs | PY-04, CI-06 |
| 2 | Decided (23 Dec 2026): Intel is not supported (section 5). Three pinned voice-engine packages have no Intel Mac wheel: `cryptography` 50.0.2, `loudness` 0.2.0, `onnxruntime` 1.24.4 (which has no source package either); `tools/setup-runtimes.js` stops on an Intel Mac with that sentence | Intel only | PY-05 |
| 3 | The `onnxruntime` and `av` wheels for Apple Silicon are tagged for macOS 14, so the voice engine needs macOS 14 or newer (re-checked 23 Dec 2026 with `tools/mac-resolve-check.js`); setup stops below 14 with that sentence | Apple Silicon | PY-05 |
| 4 | Code fixed (23 Dec 2026), not run on a Mac: the wake word had no microphone path without compiling PyAudio against PortAudio. `sounddevice`, whose macOS wheels carry PortAudio, is now installed into the wake runtime off Windows and used when PyAudio is missing | both | PY-17 |
| 5 | Partly addressed in code (23 Dec 2026, not run on a Mac): the permissions are read, can be asked for from Settings, and a screenshot without Screen Recording or a quick key / gesture control without Accessibility answers `PERMISSION_DENIED` instead of a fake success. Still open: a packaged app without the microphone or camera usage strings is terminated by the system on first use (usage strings and entitlements are packaging work, PKG-12) | both | EL-13, EL-06, EL-11, PKG-12 |
| 6 | Code done, never built (23 Dec 2026). `pnpm dist:mac` builds a dmg for Apple Silicon (`tools/build-mac.js`, refuses Intel); `tools/prepare-dist.js` copies the interpreter with `fs.cpSync` (links kept) and checks `bin/python3`, no `python.exe` or `robocopy` off Windows; `build/icon.icns` 16 to 1024 px from the 1254 px source (`tools/make-logo.py --mac`) | both | PKG-01, PKG-02, PKG-05 |
| 7 | Code done, never run (23 Dec 2026). The shipped venvs' `bin/python*` links are left out; a stand-in venv under `~/Library/Application Support/jarvis/runtimes` points at the bundled interpreter and the shipped site-packages; nothing in a `.app` is rewritten (`pyvenv.cfg` is not touched there); every Python the app starts writes `.pyc` to `~/Library/Caches/jarvis/pycache` (the voice engine its own prefix, or none with the shipped bytecode) | both | EL-02, PY-03, PKG-03 |
| 8 | Signing and notarization: every Mach-O inside the bundle (the Python interpreter, every `.so` and `.dylib` in the runtimes, the Claude CLI binary) must be signed, or library validation disabled; notarization rejects unsigned binaries. An Apple Developer ID is needed | both | PKG-12 |
| 9 | The runtimes and `node_modules` must be built on a Mac of the target CPU; they cannot be copied from Windows or between CPUs | both | PKG-04, NAT-05 |

Minimum system: macOS 13 Ventura for the app itself (Electron 44 removed macOS 12; `mac.minimumSystemVersion: "13.0"` since 23 Dec); macOS 14 for the voice engine on Apple Silicon. On macOS 13 the engine is refused with that sentence (`electron/platform/engine-support.js`, read by `voice-runtime.js`), never left to fail on import.

## 3. Proposed native APIs per capability

From the adapter contracts in the audits, merged in [PLATFORM_ARCHITECTURE.md](PLATFORM_ARCHITECTURE.md), section 4.3. "Today" is what the code does now. **Proposed, not yet implemented**, and nothing in the "Today" column has been run.

| Capability | Today on macOS | Proposed |
|---|---|---|
| Secrets | `safeStorage` (Keychain) | same; expect one Keychain prompt per update of an unsigned build |
| Permissions | `permissions.js` + `adapters/macos/permissions.js` (23 Dec 2026): `getMediaAccessStatus`, `isTrustedAccessibilityClient(false)` to read; `askForMediaAccess`, `isTrustedAccessibilityClient(true)` and one `desktopCapturer` screen listing to ask | from Python `AXIsProcessTrusted`, `CGPreflightScreenCaptureAccess` (for the engine's own screen tools, not built) |
| Lock, unlock, idle | `powerMonitor` (expected to work) | same |
| Global shortcuts, push-to-talk | `globalShortcut` for the stop keys; push-to-talk is a stub | `globalShortcut` key-down with auto-repeat for push-to-talk |
| Stop key during computer control | `mac_hud.py` MacEscWatch: a listen-only `CGEventTap` (keys posted by any program, including the hands' own tagged keys, are ignored); needs Input Monitoring, else the pill names Control+Option+Esc (23 Dec 2026, not run) | `CGEventTap` (injected events carry a source PID, so real and synthetic keys can be told apart) |
| Window list and focus | the app: `osascript` System Events; the engine: `CGWindowListCopyWindowInfo` and `NSWorkspace.frontmostApplication` (`mac_desk.py`, 23 Dec 2026, not run) | `CGWindowListCopyWindowInfo`, `NSWorkspace.frontmostApplication`; keep `osascript` as fallback |
| Activate a window | none | `NSRunningApplication.activate` |
| Open an app or URL | `open -a`, `open`; lean mode checks the exit code (PY-20, 23 Dec 2026) | same |
| Accessibility tree (act by element, password-field refusal) | `mac_desk.MacFinder`: the `AXUIElement` tree of the focused window of the app in front, password boxes by `AXSecureTextField`, typing into one refused (23 Dec 2026, not run) | `AXUIElement` through `pyobjc-framework-ApplicationServices`; password fields by subrole `AXSecureTextField` |
| Screens | `CGGetActiveDisplayList`, `CGDisplayBounds` in points, pixels per point from the display mode (`mac_desk.py`, 23 Dec 2026, not run) | `CGGetActiveDisplayList`, `CGDisplayBounds` |
| Screen capture | `desktopCapturer` in Electron; the engine: `CGWindowListCreateImage`, fallback `screencapture -x -R`, refused as PERMISSION_DENIED when `CGPreflightScreenCaptureAccess` says no (23 Dec 2026, not run) | `desktopCapturer` after a Screen Recording check (so the permission is asked for Jarvis itself); `CGDisplayCreateImage` or ScreenCaptureKit from Python; `mss` |
| Private-window blackout | the Electron screenshot tool refuses; the engine blacks out each private window by its `CGWindowListCopyWindowInfo` rectangle (23 Dec 2026, not run) | window rectangles from `CGWindowListCopyWindowInfo` |
| Pointer position | `CGEventGetLocation` (`mac_desk.py`, 23 Dec 2026, not run): the user-took-the-mouse halt and the corner stop work | `CGEventGetLocation` |
| Mouse and keyboard | the app: robotjs over Quartz (`CGEventPost`); the engine: `CGEventPost` gated on `AXIsProcessTrusted`, text through `CGEventKeyboardSetUnicodeString` (23 Dec 2026, not run) | same, gated on the Accessibility check; Unicode text through `CGEventKeyboardSetUnicodeString` |
| Clipboard | Electron clipboard | same |
| System audio for meeting notes | 23 Dec: microphone only, **with the reason shown** on the meeting page; the app no longer asks `desktopCapturer` for sources on macOS (`electron/platform/system-sound.js` route `none`) | Electron 45's own API notes say loopback audio is "currently only supported on Windows" (`electron.d.ts`, `Streams.audio`), which settles audit section 2.2 for this Electron. Left: a ScreenCaptureKit helper (macOS 13+) or a virtual device (BlackHole) the user installs |
| Mic-in-call and busy signals | none | CoreAudio `kAudioDevicePropertyDeviceIsRunningSomewhere` (says "in use", not by which app; the app name needs a small Swift helper), `pmset -g assertions`, `NSWorkspace` |
| Shell | the `os_exec` runner was removed on 14 Dec 2026; the brain's shell is the Claude CLI's Bash in the engine | `zsh -lc` or `bash -lc`, exit-based result, process-group kill (EL-15) |
| Connector environment | the login-shell PATH first, for connectors and the engine; display, D-Bus and `TMPDIR` passed; the child family stopped (EL-16, 23 Dec 2026, not run) | resolve the login-shell PATH once (EL-16) |
| Python launch | venv symlink (breaks when packaged) | the bundled interpreter with the runtime's site-packages; nothing written inside the bundle; all binaries signed |
| Start at sign-in | 23 Dec: `app.setLoginItemSettings` / `getLoginItemSettings` (SMAppService main app) through `electron/platform/adapters/macos/login-item.js`; `requires-approval` is shown with the System Settings > General > Login Items step; `wasOpenedAtLogin` makes it a quiet start | same; to be seen on a Mac, also with an unsigned build |
| Reminders while closed | 23 Dec: one launchd agent per reminder in `~/Library/LaunchAgents` (`com.jarvis.desktop.reminder-<id>.plist`, `StartCalendarInterval`, `launchctl bootstrap` / `bootout` in `gui/<uid>`), user level only (`electron/platform/adapters/macos/launchd-reminders.js`) | same |
| Media control | stub | AppleScript per player, or stay unsupported |
| Read other apps' notifications | stub | none: macOS has no public API. Stays "Unsupported by platform" |
| Tray | 23 Dec: a menu-bar icon with Show / Quit from a template image (`electron/assets/trayTemplate.png`, `@2x`), `electron/platform/tray.js` | same |
| Floating overlay | expected to work (`forward`, level, all workspaces) | same; check full-screen spaces |
| Living wallpaper, full-screen detection | stub | needs a native desktop-level window; `CGWindowListCopyWindowInfo` helper for full-screen state. The audit suggests leaving the wallpaper Windows-only |
| Window chrome | 23 Dec: `titleBarStyle: 'hiddenInset'`, traffic lights at (14, 16) in the 46 px top strip, the page keeps 78 px on the left instead of 146 px on the right (`electron/platform/window-chrome.js`, `html[data-window-controls]`) | same (UI-10) |
| Paths | `~/Library/Application Support/jarvis`, and `…/Jarvis` for memory and faces (the same folder on a case-insensitive volume) | one root from one `paths` module (EL-23) |

## 4. Permissions

macOS asks the user per app, and remembers the answer against the app's signature. A Python child process started by JARVIS is covered by the prompt of the app that started it (PY-17), which is one reason the bundle and its binaries must be signed consistently.

| Permission | Needed for | How to check or ask | Declaration in the bundle | Source |
|---|---|---|---|---|
| Microphone | voice session, wake word, meeting notes | `systemPreferences.getMediaAccessStatus('microphone')`, `askForMediaAccess('microphone')` | `NSMicrophoneUsageDescription`; entitlement `com.apple.security.device.audio-input` | EL-13, PKG-12 |
| Camera | camera tools, gesture control, Face Lock | `getMediaAccessStatus('camera')`, `askForMediaAccess('camera')` | `NSCameraUsageDescription`; entitlement `com.apple.security.device.camera` | EL-13, PKG-12 |
| Screen Recording | screenshots, Awareness pictures, computer control | `getMediaAccessStatus('screen')`; from Python `CGPreflightScreenCaptureAccess`. The audits name a status check only; how and when the system prompt appears is to be seen on a real Mac | none; `NSAudioCaptureUsageDescription` is needed as well when audio is captured with `desktopCapturer` (Electron 39+: without it the audio track is created already ended and no error reaches JavaScript) | EL-11, EL-13, PKG-12 |
| Accessibility | mouse and keyboard injection (robotjs), `osascript` System Events window queries, the proposed AX tree | `systemPreferences.isTrustedAccessibilityClient(true)` (true also opens the prompt); from Python `AXIsProcessTrusted` | none | EL-06, EL-13, PY-19 |
| Input Monitoring | listening for keys globally: the HUD's Esc watch (`mac_hud.py`, a listen-only `CGEventTap`, PY-14) | read without a prompt with `CGPreflightListenEventAccess` (in the HUD process); without it the HUD has no Esc watch and names the global shortcut | none | The audits do not name this permission. Apple's documentation ties listen-only event taps to Input Monitoring; which grant macOS asks for, and for which process (the app, or the computer runtime's Python), must be seen on a machine. **Not verified** |
| Automation (Apple Events) | the `osascript` calls that drive System Events and other apps | the audits name no status call for it; to be seen on a real Mac | `NSAppleEventsUsageDescription`; entitlement `com.apple.security.automation.apple-events` | EL-13, PKG-12 |

Also needed for the hardened runtime: `com.apple.security.cs.allow-jit`, and either a signature on every Mach-O under `Resources/` or `com.apple.security.cs.disable-library-validation` (PKG-12).

What the engine's screen hands and the HUD read (23 Dec 2026, `jarvis_voice/mac_desk.py`, `jarvis-computer/mac_hud.py`): `AXIsProcessTrusted` before every input, `CGPreflightScreenCaptureAccess` before every picture (with other apps' window titles as the fallback sign on a macOS without the reader), `CGPreflightListenEventAccess` before arming the Esc watch. None of the `Request` calls is made: nothing prompts, and TCC is never worked around. Which process macOS holds responsible for a grant (the app bundle, Electron when run from source, or the runtime's Python) is to be seen on a real Mac.

Rules proposed for the app:

- Check before acting, and return `PERMISSION_DENIED` with the fix, never an empty success (the contract in [PLATFORM_ARCHITECTURE.md](PLATFORM_ARCHITECTURE.md), section 4).
- Show every permission's state in Settings.
- Handle a permission revoked while the app runs: the next call reports it; nothing keeps "working" on stale data. This is one of the benchmark tasks in [CROSS_PLATFORM_TESTING.md](CROSS_PLATFORM_TESTING.md).

What exists since 23 December 2026 (work list step 5; unit tests with a fake `systemPreferences` only, `tests/node/platform-permissions.test.js` and `src/renderer/features/settings/macPermissions.test.tsx`; **never run on a Mac**):

| Part | Where | What it does |
|---|---|---|
| Shared API | `electron/platform/permissions.js` | `status()`, `request(id)`, `openSettings(id)`, `gate(id, what)`; contract results; one adapter per system picked from the resolver's description. On Windows and Linux `applies` is false and every gate is open |
| macOS adapter | `electron/platform/adapters/macos/permissions.js` | reads with `getMediaAccessStatus` / `isTrustedAccessibilityClient(false)`; asks with `askForMediaAccess` (microphone, camera), `isTrustedAccessibilityClient(true)` (Accessibility) or one `desktopCapturer.getSources` screen listing (Screen Recording: Electron has no ask call; macOS is expected to prompt on the first listing, to be seen on a Mac); opens `x-apple.systempreferences:com.apple.preference.security?Privacy_<pane>`. Automation and Input Monitoring cannot be read or asked for: Settings offers the System Settings page only |
| Capability | `permissions.os` in `electron/platform/capabilities.js` | macOS: "Requires permission" naming the ones not granted (from the read-only probe, also fed into `platform:capabilities` now), else "Implemented but not manually verified". Windows, Linux: "Unsupported by platform" (no such per-app permission) |
| Settings | Settings > Safety > macOS permissions | each permission's state, Ask and Open System Settings; shown on macOS only; nothing is asked until the user presses Ask |
| Honest failures | `desktop-manager.js` (`desktop-screenshot`), `awareness-manager.js` (`captureScreen`), `quick-actions.js` (keys), `gesture-control.js` (`start`) | without the permission: `PERMISSION_DENIED` / `permission_denied` with where to allow it, instead of the wallpaper or a key press that does nothing (EL-13, EL-11, EL-06). A state that cannot be read lets the call go ahead as before (the gate never invents a denial) |

Not covered yet: the Python engine's own checks (`AXIsProcessTrusted`, `CGPreflightScreenCaptureAccess`), other robotjs or `osascript` callers, and the bundle's usage strings and entitlements (packaging).

## 5. Apple Silicon versus Intel

| | Apple Silicon (arm64) | Intel (x64) |
|---|---|---|
| Electron 45 | official build; macOS 13+ | official build; macOS 13+ |
| Voice runtime wheels | all present on PyPI for the pinned versions (checked 10 December 2026); `onnxruntime` needs macOS 14+ | **`cryptography` 50.0.2, `loudness` 0.2.0 and `onnxruntime` 1.24.4 have no wheel.** `onnxruntime` has no source package, so the install fails outright; `cryptography` would need a Rust toolchain, `loudness` a C++ build |
| Offline speech (`sherpa-onnx` 1.13.8) | wheel | wheel |
| Claude CLI inside `claude-agent-sdk` 0.2.178 | wheel | wheel |
| Computer runtime | pure-Python packages plus `pyobjc-core` and `pyobjc-framework-Quartz` wheels | same |
| Wake runtime | PyAudio from source (needs PortAudio); `sounddevice` wheel proposed | same |
| Native Node modules | `@jitsi/robotjs`: one fat binary with both slices; `better-sqlite3`: prebuilt for both; `@napi-rs/canvas`: in the lockfile for both | same |
| Build machine | an Apple Silicon runner | an Intel runner; GitHub's Intel images are being retired on a schedule. Building the Python runtimes under Rosetta (`arch -x86_64`) is possible but untested |
| Universal build | not practical: the Python runtimes are per CPU | |

The wheel lists were read from PyPI; **no install was run on any Mac.**

**Current choice (owner default, 23 December 2026; PY-05):** Apple Silicon only. The voice engine needs macOS 14 or newer; the app itself macOS 13 or newer. **Intel: not planned unless the owner asks.** `tools/setup-runtimes.js` stops on an Intel Mac, and on Apple Silicon below macOS 14, with that sentence. The other option (a separate Intel pin set with the last versions that still ship x86_64 wheels, tested against pipecat 1.12) stays open if the owner asks for it.

Resolution check, 23 December 2026, on Windows with uv 0.12.19 (`node tools/mac-resolve-check.js`; `uv pip compile --no-deps --only-binary :all: --python-platform <target> --python-version 3.11`, `MACOSX_DEPLOYMENT_TARGET` set; `docopt` 0.6.2 is allowed from source because it is pure Python and ships no wheel):

| Target | Result |
|---|---|
| voice engine, Apple Silicon, macOS 14 | every pin has a wheel |
| voice engine, Apple Silicon, macOS 13 | no wheel: `av` 17.1.0 (uv stops at the first one) |
| voice engine, Intel, macOS 14 | no wheel: `cryptography` 50.0.2 (uv stops at the first one; `loudness` and `onnxruntime` were found missing on 10 and 19 Dec) |
| screen HUD lock, Apple Silicon, macOS 13 | every pin has a wheel |

A wheel for every pin is not an install: nothing was installed or run on a Mac. The manual CI workflow runs the same check on the runner.

## 6. Other macOS-specific points

- **File policy** has only `~/Library` as a deny root; the Linux list is longer (matrix row "File tools and file policy").
- **Retina and second displays**: points against pixels on Retina and more than one display are unproven on macOS (PY-15). The sidecar's main-display-only pyautogui went with the sidecar (22 Dec 2026).
- **`TESSDATA_PREFIX`**: the sidecar set it to the executable's folder, wrong for Homebrew (PY-16); moot since the sidecar was removed (22 Dec 2026). Checked again 23 Dec 2026: no file in the repository sets it; the engine's OCR runs `tesseract` from PATH and leaves the variable to Tesseract. Nothing to fix.
- **Wording**: 302 strings say "PC". Since 23 Dec the page knows the system from the main process (`window.jarvisConfig.os`, `src/renderer/i18n/system.ts`, the page's one platform helper) and macOS has its own lines (`MAC_SYSTEM` in `src/renderer/i18n/otherSystems.ts`, English and Bangla): "⌘ + K" for the launcher and "⌘ + Option + G" for the gesture stop key (both accept Command), "Control + Option + Esc" for the emergency stop (a Control binding), Finder and the Trash, System Settings > Privacy & Security, Login Items, and the meeting page's microphone-only reason. Shortcut labels built from an accelerator use the Mac key names (`keysLabel`). The "PC" lines are not changed (UI-01, UI-09, UI-11).
- **Firewall prompt** for the phone remote's LAN server.
- **Tests on hosted macOS runners**: the computer suite no longer imports pyautogui (removed 22 Dec 2026); its Win32 tests skip off Windows. Not yet run on a hosted macOS runner (CI-05).

## 7. Ordered work list (proposed)

1. **Decide Intel support** (section 5). It changes the size of everything after it. *Done 23 Dec 2026: Apple Silicon only (owner default).*
2. **Cheap fixes that can be made and unit-tested on Windows now**: the three-way package check in `tools/setup-runtimes.js`, installing from `requirements.txt` so the `Darwin` marker applies (PY-04, CI-06); the lean-mode `open -a` exit code (PY-20); the `PermissionError` branch in the engine's parent watch (PY-25); `TESSDATA_PREFIX` only where the folder exists (PY-16); a resolution check with `uv pip compile --python-platform aarch64-apple-darwin` and `x86_64-apple-darwin` (PY-05). *Done 23 Dec 2026, unit-tested on Windows: PY-04 and CI-06 were already fixed on 22 Dec (the sidecar went; the voice runtime installs `requirements.txt` and the HUD runtime its lock, so markers apply); PY-20 and PY-25 fixed; PY-16 moot (nothing sets the variable); the resolution check is `tools/mac-resolve-check.js` (results in section 5).*
3. **A macOS job in CI** on an Apple Silicon runner: install, Node tests, IPC contract, typecheck, UI tests and build, `tools/setup-runtimes.js`, the voice tests (CI-01, PY-26). This is the first evidence of any kind on macOS and needs no Mac on a desk. *Written 23 Dec 2026 as `.github/workflows/macos.yml` (`macos-14`), started by hand only so it costs nothing until the owner runs it; it replaces the macOS job that ran on every push in `ci.yml`. Not yet run.*
4. **A first real run from source on a Mac**: `pnpm install`, `pnpm engines:setup`, `pnpm ui:build`, `pnpm start`. Record what happens at each permission prompt, with the fields the matrix asks for.
5. **The permissions adapter and the capability service** for macOS: status, request, the state shown in Settings, and honest `PERMISSION_DENIED` results in place of the three fake-success cases (EL-13, EL-06, EL-11). *Built 23 Dec 2026 (section 4), tested with fakes only; the prompts themselves need a Mac (step 4).*
6. **Core adapters**: screen capture, input, window list, the wake-word microphone through `sounddevice` (PY-17), the POSIX shell runner and login-shell PATH (EL-15, EL-16). *Code written 23 Dec 2026, not run on a Mac:* the engine's capture, input and window reads in `jarvis_voice/mac_desk.py` (PERMISSION_DENIED instead of a wallpaper picture or dropped input); `sounddevice` in `wake_word_bg.py` and the wake setup; the login-shell PATH in `electron/platform/shell-env.js` for MCP connectors and the engine. EL-15 needs nothing more: its `os_exec` runner was removed on 14 Dec 2026. Not in this step and left to the permissions work (step 5): the Electron side's own screenshot tool, robotjs input and `osascript` window queries (EL-11, EL-06, EL-13).
7. **Screen control**: screen layout and Retina coordinates (PY-15), the AX element tree (PY-19), private windows (PY-13), the stop key (PY-14), the voice brain's screen tools (PY-06). *Code written 23 Dec 2026, not run on a Mac:* points for input and pixels for pictures in `mac_desk.py`; `MacFinder` with password-box refusal; private windows blacked out by rectangle; the HUD (`jarvis-computer/mac_hud.py`) with the Esc watch; the screen tools routed to the Mac desk by `jarvis_voice/screen_desks.py` when pyobjc imports, still off until `[screen] aim` is switched on. Left: a real run on a Mac for every one of them (Retina and a second display, each permission granted and refused and revoked while running, the HUD's capture exclusion on macOS 14 and 15, which process TCC holds responsible).
8. **Desktop integration** (code 23 Dec, never run on a Mac): Start at sign-in (PKG-08, EL-22), menu-bar icon, window chrome (UI-10), per-OS wording through `i18n/system.ts` (UI-01, UI-09, UI-11), closed-app reminders through launchd (EL-21), meeting-notes system audio: route chosen as "microphone only, with the reason", since Electron 45 records system sound on Windows only (EL-07, UI-08). Left: a ScreenCaptureKit helper if the others' voice is wanted on a Mac; the "PC" wording.
9. **Packaging** (code 23 Dec, never built): `build/icon.icns` (PKG-05), `prepare-dist` without Windows tools (PKG-02), the Python launch that never writes into the bundle (PKG-03), the `mac:` target (dmg, arm64, macOS 13) with usage strings (microphone, camera, Apple Events, audio capture, local network), hardened runtime and entitlements (PKG-01, PKG-12), `pnpm dist:mac`. Signing and notarisation read only environment variables (`CSC_LINK` / `CSC_KEY_PASSWORD` or `CSC_NAME`; `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID`, or the API key trio, or `APPLE_KEYCHAIN_PROFILE`); without a certificate `tools/build-mac.js` makes an ad-hoc signed build without hardened runtime or notarisation and prints "UNSIGNED build". Left: whether every Mach-O in the Python runtimes and the Claude CLI binary is signed by electron-builder and passes notarisation, and whether `allow-unsigned-executable-memory` is needed, can only be seen on a Mac with a Developer ID.
10. **A packaged run on a clean Mac**, then the benchmark task list, before any cell in the matrix moves to "Verified".

Steps 2 and 3 can run alongside the Linux work. The rest needs a real Mac.
