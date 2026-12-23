# macOS Support

The honest state of JARVIS on macOS, what blocks it, the native APIs proposed for each capability, the permissions it will need, and the ordered work.

> **Honest state, 10 December 2026.** JARVIS has never been run on macOS, in any form: not from source, not packaged, not in CI. The code has scattered `darwin` branches written without a Mac to test on. There is no macOS build target, no icon, no usage strings, no entitlements, no signing. Everything below is **predicted from source** and from Apple's and Electron's documentation. Findings such as `PY-04` are in [CROSS_PLATFORM_AUDIT.md](CROSS_PLATFORM_AUDIT.md); per-feature status is in [PLATFORM_COMPATIBILITY_MATRIX.md](PLATFORM_COMPATIBILITY_MATRIX.md).

> **Update, 23 December 2026 (steps 6 and 7 of section 7, worktree branch).** The macOS adapters for the engine's screen hands, the Accessibility tree, the HUD and its Esc watch, the wake-word microphone and the login-shell PATH now exist as code with unit tests on fake pyobjc modules (`jarvis-voice/tests/test_mac_desk.py`, `test_wake_mic.py`, `jarvis-computer/tests/test_mac_hud.py`, `tests/node/posix-login-path.test.js`). **None of it has run on a Mac.** Sections 1, 3, 4 and 7 say what was built and what is left.

Linux on Arch comes first in the owner's plan. macOS work starts after it, except for the items in section 7 that cost nothing to do alongside.

## 1. What exists today

| Area | Where | State |
|---|---|---|
| Open an app, active window | `electron/platform/apps.js` (`open`), `electron/platform/adapters/macos/windows.js` (`macGetActiveWindow`); `platform-utils.js` was retired in `7852d20` | `open` and `osascript` System Events. Never run |
| Awareness focus | `electron/services/awareness-manager.js` | polls `osascript`; stops silently after 3 failures |
| Shell tool for the brain | `jarvis-voice/jarvis_voice/hostos.py` | Bash; prompt says "Mac PC" and `open` |
| Safety rules | `jarvis_voice/safety.py`, `electron/services/command-policy.js` | macOS entries in the POSIX rules (`launchctl load`, `dscl`, `csrutil disable`, `spctl --master-disable`, `security find-…-password`, `MAC_SYSTEM_DIRS`); file deny root is `~/Library` only |
| Process family kill | `electron/services/process-tree.js` | shared with Linux |
| App stays alive with no window | `electron/main.js` 1803-1805 | `darwin` branch |
| Lean-mode `open` | `jarvis_voice/lean.py` 1034-1036 | `open -a`, reports success without checking (PY-20) |
| Chromium path for the browser manager | `platform-utils.js` | `chrome-mac-arm64`, `chrome-mac-x64` candidates |
| The engine's screen hands (pictures, pointer, keys, windows, controls) | `jarvis_voice/mac_desk.py`, picked by the one resolver `jarvis_voice/screen_desks.py` | Quartz (`CGWindowListCreateImage`, `CGEventPost`, `CGWindowListCopyWindowInfo`), AppKit (`NSWorkspace`), Accessibility (`AXUIElement`) through pyobjc 13.1 in the voice runtime (`sys_platform == "darwin"`). PERMISSION_DENIED with the fix when Screen Recording or Accessibility is missing. Off unless `[screen] aim` is switched on, as everywhere. 23 Dec 2026, never run |
| Computer-control HUD and Esc-to-stop | `jarvis-computer/mac_hud.py`, launch `macos-tk` in `electron/platform/hud.js` | linux_hud.py's Tk core on the computer runtime; accessory app, `NSWindowSharingNone`, mouse-transparent pill and ring; Esc through a listen-only Quartz event tap when Input Monitoring is given. 23 Dec 2026, never run |
| Wake-word microphone | `wake_word_bg.py` (`SoundDeviceMic`), `tools/setup-runtimes.js wake` | `sounddevice` 0.5.6 (its macOS wheel carries PortAudio); digital silence reported as `MICROPHONE_SILENT`. 23 Dec 2026, never run |
| Login-shell PATH for connectors and the engine | `electron/platform/shell-env.js`, `adapters/posix/login-path.js` | `$SHELL -ilc` once, 4 s limit, PATH put first (EL-16). 23 Dec 2026, never run |

Features that are honest stubs on macOS (they report "unsupported"): Start at sign-in, Face Lock, push-to-talk shortcut, media control, notification reader, closed-app reminders, living wallpaper.

Tests: no test exercises a `darwin` branch on a real Mac. On macOS the Linux-launcher tests and one POSIX safety test skip, so macOS has almost no platform test of its own (PY-26, CI-05). There is no macOS CI job (CI-01).

## 2. Blockers

In the order they are met.

| # | Blocker | Affects | Findings |
|---|---|---|---|
| 1 | Fixed (22 Dec 2026). `pnpm engines:setup` could not finish: the computer runtime's self-check imported `Xlib`, which pyautogui installs on Linux only. The sidecar and pyautogui are gone; the check is now `import numpy, PIL`, the screen HUD's only packages, the same on every system | both CPUs | PY-04, CI-06 |
| 2 | Three pinned voice-engine packages have no Intel Mac wheel: `cryptography` 50.0.2, `loudness` 0.2.0, `onnxruntime` 1.24.4 (which has no source package either). The voice runtime cannot be installed | Intel only | PY-05 |
| 3 | The `onnxruntime` wheel for Apple Silicon is tagged for macOS 14, so the voice engine needs macOS 14 or newer | Apple Silicon | PY-05 |
| 4 | Code fixed (23 Dec 2026), not run on a Mac: the wake word had no microphone path without compiling PyAudio against PortAudio. `sounddevice`, whose macOS wheels carry PortAudio, is now installed into the wake runtime off Windows and used when PyAudio is missing | both | PY-17 |
| 5 | No permission is requested or checked. A packaged app without the microphone or camera usage strings is terminated by the system on first use. Without Screen Recording a screenshot shows only the wallpaper and the code treats it as success; without Accessibility, mouse and keyboard calls succeed and do nothing | both | EL-13, EL-06, EL-11, PKG-12 |
| 6 | No package can be built: no `mac:` target, `pnpm dist` is `--win nsis`, `tools/prepare-dist.js` needs `python.exe` and `robocopy`, the largest icon is 256 px and there is no `.icns` | both | PKG-01, PKG-02, PKG-05 |
| 7 | A packaged app could not start its engines: the venvs point at the build machine by absolute symlink, the read-only fallback is Windows-only, and writing inside a signed `.app` breaks its signature | both | EL-02, PY-03, PKG-03 |
| 8 | Signing and notarization: every Mach-O inside the bundle (the Python interpreter, every `.so` and `.dylib` in the runtimes, the Claude CLI binary) must be signed, or library validation disabled; notarization rejects unsigned binaries. An Apple Developer ID is needed | both | PKG-12 |
| 9 | The runtimes and `node_modules` must be built on a Mac of the target CPU; they cannot be copied from Windows or between CPUs | both | PKG-04, NAT-05 |

Minimum system: macOS 13 Ventura for the app itself (Electron 44 removed macOS 12); macOS 14 for the voice engine on Apple Silicon.

## 3. Proposed native APIs per capability

From the adapter contracts in the audits, merged in [PLATFORM_ARCHITECTURE.md](PLATFORM_ARCHITECTURE.md), section 4.3. "Today" is what the code does now. **Proposed, not yet implemented**, and nothing in the "Today" column has been run.

| Capability | Today on macOS | Proposed |
|---|---|---|
| Secrets | `safeStorage` (Keychain) | same; expect one Keychain prompt per update of an unsigned build |
| Permissions | none | `systemPreferences.askForMediaAccess('microphone' \| 'camera')`, `getMediaAccessStatus('screen')`, `isTrustedAccessibilityClient(true)`; from Python `AXIsProcessTrusted`, `CGPreflightScreenCaptureAccess` |
| Lock, unlock, idle | `powerMonitor` (expected to work) | same |
| Global shortcuts, push-to-talk | `globalShortcut` for the stop keys; push-to-talk is a stub | `globalShortcut` key-down with auto-repeat for push-to-talk |
| Stop key during computer control | `mac_hud.py` MacEscWatch: a listen-only `CGEventTap` (keys posted by any program, including the hands' own tagged keys, are ignored); needs Input Monitoring, else the pill names Control+Option+Esc (23 Dec 2026, not run) | `CGEventTap` (injected events carry a source PID, so real and synthetic keys can be told apart) |
| Window list and focus | the app: `osascript` System Events; the engine: `CGWindowListCopyWindowInfo` and `NSWorkspace.frontmostApplication` (`mac_desk.py`, 23 Dec 2026, not run) | `CGWindowListCopyWindowInfo`, `NSWorkspace.frontmostApplication`; keep `osascript` as fallback |
| Activate a window | none | `NSRunningApplication.activate` |
| Open an app or URL | `open -a`, `open` | same, with the exit code checked (PY-20) |
| Accessibility tree (act by element, password-field refusal) | `mac_desk.MacFinder`: the `AXUIElement` tree of the focused window of the app in front, password boxes by `AXSecureTextField`, typing into one refused (23 Dec 2026, not run) | `AXUIElement` through `pyobjc-framework-ApplicationServices`; password fields by subrole `AXSecureTextField` |
| Screens | `CGGetActiveDisplayList`, `CGDisplayBounds` in points, pixels per point from the display mode (`mac_desk.py`, 23 Dec 2026, not run) | `CGGetActiveDisplayList`, `CGDisplayBounds` |
| Screen capture | `desktopCapturer` in Electron; the engine: `CGWindowListCreateImage`, fallback `screencapture -x -R`, refused as PERMISSION_DENIED when `CGPreflightScreenCaptureAccess` says no (23 Dec 2026, not run) | `desktopCapturer` after a Screen Recording check (so the permission is asked for Jarvis itself); `CGDisplayCreateImage` or ScreenCaptureKit from Python; `mss` |
| Private-window blackout | the Electron screenshot tool refuses; the engine blacks out each private window by its `CGWindowListCopyWindowInfo` rectangle (23 Dec 2026, not run) | window rectangles from `CGWindowListCopyWindowInfo` |
| Pointer position | `CGEventGetLocation` (`mac_desk.py`, 23 Dec 2026, not run): the user-took-the-mouse halt and the corner stop work | `CGEventGetLocation` |
| Mouse and keyboard | the app: robotjs over Quartz (`CGEventPost`); the engine: `CGEventPost` gated on `AXIsProcessTrusted`, text through `CGEventKeyboardSetUnicodeString` (23 Dec 2026, not run) | same, gated on the Accessibility check; Unicode text through `CGEventKeyboardSetUnicodeString` |
| Clipboard | Electron clipboard | same |
| System audio for meeting notes | not captured: microphone only, silently | undecided between a ScreenCaptureKit helper (macOS 13+), `desktopCapturer` audio on macOS 14.2+ with `NSAudioCaptureUsageDescription`, and a virtual device (BlackHole); the audits disagree on which Electron supports (audit section 2.2) |
| Microphone for the wake word | PyAudio when installed, else `sounddevice` (23 Dec 2026, not run) | `sounddevice`, whose macOS wheels bundle PortAudio |
| Mic-in-call and busy signals | none | CoreAudio `kAudioDevicePropertyDeviceIsRunningSomewhere` (says "in use", not by which app; the app name needs a small Swift helper), `pmset -g assertions`, `NSWorkspace` |
| Shell | the `os_exec` runner was removed on 14 Dec 2026; the brain's shell is the Claude CLI's Bash in the engine | `zsh -lc` or `bash -lc`, exit-based result, process-group kill (EL-15) |
| Connector environment | the login-shell PATH first, for connectors and the engine; display, D-Bus and `TMPDIR` passed; the child family stopped (EL-16, 23 Dec 2026, not run) | resolve the login-shell PATH once (EL-16) |
| Python launch | venv symlink (breaks when packaged) | the bundled interpreter with the runtime's site-packages; nothing written inside the bundle; all binaries signed |
| Start at sign-in | stub | `app.setLoginItemSettings` / `getLoginItemSettings` (macOS 13+; the status fields differ from Windows) |
| Reminders while closed | stub | a `launchd` agent in `~/Library/LaunchAgents` |
| Media control | stub | AppleScript per player, or stay unsupported |
| Read other apps' notifications | stub | none: macOS has no public API. Stays "Unsupported by platform" |
| Tray | none on any OS | Electron `Tray` |
| Floating overlay | expected to work (`forward`, level, all workspaces) | same; check full-screen spaces |
| Living wallpaper, full-screen detection | stub | needs a native desktop-level window; `CGWindowListCopyWindowInfo` helper for full-screen state. The audit suggests leaving the wallpaper Windows-only |
| Window chrome | system title bar plus an empty 146 px gap in the page | `titleBarStyle: 'hiddenInset'`, padding on the left for the traffic lights (UI-10) |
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

**Decision for the owner (PY-05):** support Intel Macs with a separate pin set (the last versions that still ship x86_64 wheels, tested against pipecat 1.12), or state "Apple Silicon, macOS 14 or newer" and make setup fail with that sentence on Intel.

## 6. Other macOS-specific points

- **File policy** has only `~/Library` as a deny root; the Linux list is longer (matrix row "File tools and file policy").
- **Retina and second displays**: points against pixels on Retina and more than one display are unproven on macOS (PY-15). The sidecar's main-display-only pyautogui went with the sidecar (22 Dec 2026).
- **`TESSDATA_PREFIX`**: the sidecar set it to the executable's folder, wrong for Homebrew (PY-16); moot since the sidecar was removed (22 Dec 2026). The engine's OCR runs `tesseract` from PATH and sets nothing.
- **Wording**: 302 strings say "PC"; shortcut labels say "Ctrl + K" although Cmd + K works (UI-01, UI-09).
- **Firewall prompt** for the phone remote's LAN server.
- **Tests on hosted macOS runners**: the computer suite no longer imports pyautogui (removed 22 Dec 2026); its Win32 tests skip off Windows. Not yet run on a hosted macOS runner (CI-05).

## 7. Ordered work list (proposed)

1. **Decide Intel support** (section 5). It changes the size of everything after it.
2. **Cheap fixes that can be made and unit-tested on Windows now**: the three-way package check in `tools/setup-runtimes.js`, installing from `requirements.txt` so the `Darwin` marker applies (PY-04, CI-06); the lean-mode `open -a` exit code (PY-20); the `PermissionError` branch in the engine's parent watch (PY-25); `TESSDATA_PREFIX` only where the folder exists (PY-16); a resolution check with `uv pip compile --python-platform aarch64-apple-darwin` and `x86_64-apple-darwin` (PY-05).
3. **A macOS job in CI** on an Apple Silicon runner: install, Node tests, IPC contract, typecheck, UI tests and build, `tools/setup-runtimes.js`, the voice tests (CI-01, PY-26). This is the first evidence of any kind on macOS and needs no Mac on a desk.
4. **A first real run from source on a Mac**: `pnpm install`, `pnpm engines:setup`, `pnpm start`. Record what happens at each permission prompt, with the fields the matrix asks for.
5. **The permissions adapter and the capability service** for macOS: status, request, the state shown in Settings, and honest `PERMISSION_DENIED` results in place of the three fake-success cases (EL-13, EL-06, EL-11).
6. **Core adapters**: screen capture, input, window list, the wake-word microphone through `sounddevice` (PY-17), the POSIX shell runner and login-shell PATH (EL-15, EL-16). *Code written 23 Dec 2026, not run on a Mac:* the engine's capture, input and window reads in `jarvis_voice/mac_desk.py` (PERMISSION_DENIED instead of a wallpaper picture or dropped input); `sounddevice` in `wake_word_bg.py` and the wake setup; the login-shell PATH in `electron/platform/shell-env.js` for MCP connectors and the engine. EL-15 needs nothing more: its `os_exec` runner was removed on 14 Dec 2026. Not in this step and left to the permissions work (step 5): the Electron side's own screenshot tool, robotjs input and `osascript` window queries (EL-11, EL-06, EL-13).
7. **Screen control**: screen layout and Retina coordinates (PY-15), the AX element tree (PY-19), private windows (PY-13), the stop key (PY-14), the voice brain's screen tools (PY-06). *Code written 23 Dec 2026, not run on a Mac:* points for input and pixels for pictures in `mac_desk.py`; `MacFinder` with password-box refusal; private windows blacked out by rectangle; the HUD (`jarvis-computer/mac_hud.py`) with the Esc watch; the screen tools routed to the Mac desk by `jarvis_voice/screen_desks.py` when pyobjc imports, still off until `[screen] aim` is switched on. Left: a real run on a Mac for every one of them (Retina and a second display, each permission granted and refused and revoked while running, the HUD's capture exclusion on macOS 14 and 15, which process TCC holds responsible).
8. **Desktop integration**: Start at sign-in (PKG-08, EL-22), tray, window chrome (UI-10), per-OS wording (UI-01, UI-09, UI-11), closed-app reminders through launchd (EL-21), meeting-notes system audio once the route is chosen (EL-07, UI-08).
9. **Packaging**: icons (PKG-05), cross-platform `prepare-dist` and the Python launch that never writes into the bundle (PKG-02, PKG-03), the `mac:` target with usage strings and entitlements (PKG-01, PKG-12), signing every binary, notarization, a dmg per CPU.
10. **A packaged run on a clean Mac**, then the benchmark task list, before any cell in the matrix moves to "Verified".

Steps 2 and 3 can run alongside the Linux work. The rest needs a real Mac.
