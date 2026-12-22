# Cross-Platform Audit

The record of the read-only audit of 10 December 2026: what in JARVIS is bound to Windows, what already works elsewhere, and what has to change for Linux (Arch first) and macOS.

Related documents: [PLATFORM_ARCHITECTURE.md](PLATFORM_ARCHITECTURE.md) (the target design), [PLATFORM_COMPATIBILITY_MATRIX.md](PLATFORM_COMPATIBILITY_MATRIX.md) (status per feature and desktop), [LINUX_SUPPORT.md](LINUX_SUPPORT.md), [MACOS_SUPPORT.md](MACOS_SUPPORT.md), [CROSS_PLATFORM_TESTING.md](CROSS_PLATFORM_TESTING.md).

## How to read this file

- **Three audits, one file.** The Electron main process (findings `EL-01` to `EL-28`), the Python side (`PY-01` to `PY-28`) and packaging, native modules, CI, renderer and docs (`PKG`, `NAT`, `CI`, `UI`, `DOC`). The IDs are the audits' own and are kept. Gaps in the numbering (`PKG-13`, `UI-03` to `UI-05`) are gaps in the source reports, not lost findings.
- **Audited commit:** `07cc44b` plus the working tree of 10 December 2026. Versions: Electron 45.6.0, electron-builder 26.18.0, Node 24 / 26, Python 3.11.
- **Nothing was run on Linux or macOS.** The audits were done on a Windows 11 machine. Every statement about Linux or macOS is from reading the code, the installed packages and official documentation. "Not verified on Linux/macOS" and "predicted from source" mean exactly that. Two things were run, both on Windows: PyPI file-list queries for wheel tags, and `safety._views()` on Bash-style commands (PY-07).
- **The development machine.** The audits describe it as "Windows with no WSL". Since then WSL 3.0.5 was installed (10 December 2026), but it is not usable yet: it needs a restart and CPU virtualization switched on in the firmware. No audit result came from WSL.
- **No product code was changed** by the audits or by this document.
- **Fields.** Each finding has: file and lines, existing behaviour, affected OS, severity, root cause, proposed solution, required dependencies, testing needed, verification status. Where a source report did not give a field, it says "Not stated in the audit" instead of a guess.
- **Severity.** Blocker = the app will not start or the core feature is dead on that OS (several are conditional: only on a packaged build, or only on a session without a keyring). High, Medium and Low follow the reports.

## 1. Summary

### 1.1 Counts by severity

| Severity | Electron main (EL) | Python (PY) | Packaging, native, CI, UI, docs | Total |
|---|---|---|---|---|
| Blocker | 2 | 4 | 5 | **11** |
| High | 6 | 8 | 7 | **21** |
| Medium | 10 | 10 | 16 | **36** |
| Low | 10 | 6 | 9 | **25** |
| Total | 28 | 28 | 37 | **93** |

| Severity | IDs |
|---|---|
| Blocker | EL-01, EL-02, PY-01, PY-03, PY-04, PY-05, PKG-01, PKG-02, PKG-03, PKG-04, CI-06 |
| High | EL-03 to EL-08, PY-02, PY-06, PY-07, PY-10, PY-13, PY-17, PY-19, PY-26, PKG-05, PKG-06, NAT-01, NAT-05, CI-01, UI-01, UI-07 |
| Medium | EL-09 to EL-18, PY-08, PY-09, PY-11, PY-12, PY-14, PY-15, PY-16, PY-18, PY-22, PY-27, PKG-07, PKG-08, PKG-09, PKG-11, PKG-12, PKG-14, NAT-04, NAT-07, CI-02, CI-03, CI-05, UI-02, UI-06, UI-08, UI-12, DOC-02 |
| Low | EL-19 to EL-28, PY-20, PY-21, PY-23, PY-24, PY-25, PY-28, PKG-10, NAT-02, NAT-03, NAT-06, CI-04, UI-09, UI-10, UI-11, DOC-01 |

The 93 findings are not 93 separate problems. Several describe the same defect from two or three sides; section 1.3 lists them.

### 1.2 What stops JARVIS on Arch Linux today, in order

Everything in this list is **predicted from source. Nothing was run on Arch.** The order is the order a person meets the problems: first a run from the source tree, then daily use, then a packaged build.

A run from the source tree is not expected to be blocked: every pinned wheel exists for Linux x64, and `uv` brings its own CPython 3.11, so Arch's newer system Python does not matter (Python audit, section 1). The existing Linux port (commit `4aaea35`) was run from source on Ubuntu 26.04 GNOME Wayland only.

1. **`pnpm install` can fail on a machine without `libxtst`.** The `postinstall` native probe loads robotjs, which links `libX11` and `libXtst`; without them it prints FAILED and exits 1 (packaging audit, table 2.2).
2. **Keys and the sign-in may not be stored safely, or at all, on a session with no keyring** (bare Hyprland, Sway, i3). The two audits read this differently; see section 2.1. Sign-in is required before the app opens, so this is met first. EL-01, NAT-07.
3. **Mouse and keyboard control does not reach native Wayland windows**, the sidecar still counts each step as done, and with no X display at all the main process may crash. PY-01, EL-06, NAT-01.
4. **Screenshots, the window list and Awareness need system packages nobody declares**: `/usr/bin/python3` with PyGObject (`python-gobject`), a portal backend with the Screenshot interface, `at-spi2-core`. Without them every computer task fails on Wayland and Awareness runs without window names. PY-02, EL-09, EL-11, PY-27, PKG-14.
5. **The emergency stop shortcut may not register on Wayland**, silently. The app declares no portal identity; `xdg-desktop-portal-wlr` (Sway) has no GlobalShortcuts interface. EL-04, UI-07, PKG-07.
6. **Screen control is built for Ubuntu GNOME on X11 and for Windows.** Agent S3's `open` presses Super and types; `switch_applications` runs `wmctrl`; the accessibility tree is UI Automation only; the voice brain's own screen tools are off unless Windows. PY-10, PY-19, PY-06.
7. **Two safety guards are thinner than on Windows.** The shell rules do not normalise Bash syntax (`d=/etc; rm -rf $d` is not resolved), and private windows are not blacked out of screenshots. PY-07, PY-13, EL-12.
8. **The floating overlay cannot be clicked on Linux and cannot be placed or kept on top on Wayland; there is no tray icon; push-to-talk is Windows only.** With "Start at sign-in" on, the overlay is the only face of the app. EL-03, EL-05, UI-06.
9. **The app does not see lock, calls or the PC's sound.** Lock and unlock events never fire on Linux, "mic in a call" is never detected, and meeting notes record the microphone only. EL-08, EL-10, PY-18, EL-07, UI-08.
10. **Missing system tools fail quietly**: `wl-clipboard` or `xclip` for non-ASCII typing (Bangla included), `scrot` or `gnome-screenshot` for the X11 screenshot fallback, a wrong `TESSDATA_PREFIX`. PY-11, PY-12, PY-16.
11. **No Linux package can be built, and a built one could not start its engines.** `pnpm dist` is `electron-builder --win nsis`; `tools/prepare-dist.js` needs `python.exe` and `robocopy`; the venvs do not relocate on POSIX; the bundled runtimes and `node_modules` on the dev machine are Windows binaries; the icon set is too small. PKG-01, PKG-02, PKG-03 / EL-02 / PY-03, PKG-04, NAT-05, PKG-05.
12. **The UI cannot tell the user any of this.** The renderer gets no platform or capability information, and about 120 English strings name Windows things. UI-01.

### 1.3 The same defect reported by more than one audit

| Defect | Findings | Note |
|---|---|---|
| Bundled Python venvs do not relocate on POSIX | EL-02, PY-03, PKG-03 | Same cause. The proposed fixes agree in substance: start the bundled interpreter directly, never write into the install folder |
| No Linux or macOS package target | EL-02 (second half), PKG-01 | |
| `pnpm engines:setup` fails on macOS (`import Xlib`) | PY-04, CI-06 | |
| Key storage on Linux without a keyring | EL-01, NAT-07 | The audits disagree; see 2.1 |
| Mouse and keyboard on Wayland | EL-06 (robotjs), NAT-01 (robotjs crash), PY-01 (pyautogui) | Two input stacks (Node and Python) share the limit |
| Global stop shortcut on Wayland | EL-04, UI-07, PKG-07 | |
| Meeting notes system audio | EL-07, UI-08 | |
| Features that switch off silently (HUD, closed-app reminders, push-to-talk) | EL-05, EL-21, EL-26, PY-14, UI-12 | |
| AT-SPI window helper limits | EL-09, PY-27 | |
| Mic-in-call and busy signals | EL-10, PY-18 | Electron and engine each have their own Windows-only reader |
| Private windows in screenshots | EL-12, PY-13 | Two capture paths, both unguarded on Linux |
| Start at sign-in on macOS | EL-22, PKG-08 | |
| Computer runtime package list kept twice, unpinned | PY-24, PY-04, CI-06 | Also `BL-04` in `docs/history/PRODUCTION_READINESS.md` |
| `screenshot-desktop` fallback needs X11 tools | PKG-09, NAT-04, PY-12 (pyscreeze twin) | |
| Stale `better-sqlite3` comment in `memory/db.js` | EL-18, NAT-03 | |
| System dependencies undeclared | PKG-14 and most Linux findings | |

## 2. Where the reports disagree

### 2.1 Key storage on a Linux session with no keyring (Not verified: needs a real Linux run)

Both audits read the same file, `electron/services/key-store.js`. The file asks `safeStorage.isEncryptionAvailable()` (line 83) and the async twin `isAsyncEncryptionAvailable()` in `init`; it never calls `safeStorage.getSelectedStorageBackend()` (checked again on 10 December 2026: no such call exists under `electron/`).

| | Reading A (Electron audit, EL-01) | Reading B (packaging audit, NAT-07) |
|---|---|---|
| Claim | `key-store.js` fails closed. With no keyring, `safeStorage` reports encryption unavailable, so every object with a secret field is refused with `secure_storage_unavailable`. No key, token or session can be saved; the sign-in screen returns on every launch | Electron's `safeStorage` does not report "unavailable". It falls back to the `basic_text` backend, which encrypts with a hard-coded password. The availability check passes, the key store writes, and the secrets are in effect unprotected. The repo's fail-closed rule (`docs/SYSTEM_BOUNDARIES.md` §7) is slipped past |
| Rests on | The Electron `safeStorage` documentation of the availability check, plus the code's own rule 2 ("fail closed", `key-store.js` 16-21). EL-01's root cause also quotes the backend list (`basic_text`, `gnome_libsecret`, `kwallet`, `kwallet5`, `kwallet6`) and that `basic_text` is chosen "when the desktop environment is not recognised" | The Electron `safeStorage` documentation of `getSelectedStorageBackend()`: without a secret store a hard-coded password is used and items "will be unprotected", detectable only through `getSelectedStorageBackend() === 'basic_text'` |
| Result for the user | Nothing can be saved (Blocker) | Everything is saved, weakly protected (Medium, a silent security gap) |
| Severity given | Blocker | Medium |

Which reading is true depends on what `isEncryptionAvailable()` and `isAsyncEncryptionAvailable()` return in Electron 45.6 on a session whose backend is `basic_text`. Nobody ran that. **Status: Not verified: needs a real Linux run.** This document does not pick one.

The test that settles it (see [CROSS_PLATFORM_TESTING.md](CROSS_PLATFORM_TESTING.md)): on Arch with Hyprland or Sway and no `gnome-keyring` or KWallet running, start the app and record `safeStorage.getSelectedStorageBackend()`, `isEncryptionAvailable()`, `await isAsyncEncryptionAvailable()`, and whether saving an API key succeeds. Repeat with `gnome-keyring` running, then on GNOME and on KDE.

Both audits propose the same fix whichever reading holds: read the selected backend at start, treat `basic_text` (and `unknown`) as "no encryption", tell the user once what to install, and keep fail-closed as the default. They also agree that plain storage must never be switched on silently.

### 2.2 Other differences

| # | Topic | Report A | Report B | How it is recorded |
|---|---|---|---|---|
| 1 | Linux desktop identity | EL-04: set `desktopName` to the reverse-DNS form `com.jarvis.desktop.desktop` and rename the installed `.desktop` file to match, because the GlobalShortcuts portal wants a reverse-DNS ID | PKG-07: use `jarvis` / `jarvis.desktop` everywhere, and notes that `com.jarvis.desktop` already ends in `.desktop`, which gives the awkward `com.jarvis.desktop.desktop` | Open decision. Both agree there must be exactly one identity. Which form GNOME's and KDE's portals accept needs a real run |
| 2 | Severity of "no input on Wayland" | PY-01: Blocker | EL-06 and NAT-01: High | Both kept. The Python sidecar is the computer-use core, robotjs serves the desktop tools and gestures |
| 3 | robotjs with no X display | EL-06: a load failure returns a clear error | NAT-01: the load succeeds, the first call dereferences a NULL display and the main process is predicted to crash | Both kept. NAT-01 read the C source; "The crash is predicted, not observed" |
| 4 | Wheel availability | PKG-04: "Linux / macOS wheel availability not verified" | PY-05 and the Python audit's wheel table: checked against PyPI on 10 December 2026 for Linux x64, macOS arm64 and macOS x64 | The Python audit's result is used for those three targets. Linux arm64 was not checked by either audit and stays open |
| 5 | Meeting notes, macOS system audio | EL-07: Electron's docs do not promise it through this handler; plan a ScreenCaptureKit helper or a virtual device (BlackHole) | UI-08, PKG-12: `desktopCapturer` audio on macOS 14.2+ with `NSAudioCaptureUsageDescription` (Electron 39+) | Both kept as candidate routes. Not verified on macOS |
| 6 | Meeting notes, Linux system audio | EL-07: a helper process (`pw-record` or `parec` on the sink monitor) | UI-08: `getUserMedia` on the `*.monitor` device, no helper | Alternatives, not a conflict |
| 7 | Push-to-talk on Wayland | EL-05: a small D-Bus helper for real hold and release | UI-12: press-to-toggle fallback where the portal gives no release event | Alternatives |
| 8 | RemoteDesktop portal on Hyprland | NAT-01: "check Hyprland's portal" | PY-01: `xdg-desktop-portal-hyprland` lists Screenshot, ScreenCast, GlobalShortcuts, InputCapture and no RemoteDesktop (read from that project's repository) | PY-01's reading is used. Not verified on a machine |
| 9 | Line numbers | PY-04: `jarvis-computer/requirements.txt:22` (pyobjc). PY-05: `cryptography` at `:48`, `onnxruntime` at `:85`. PKG-14: `SYSTEM_PYTHON` at `linux-desktop.js:17` | CI-06: `:23`. PKG-04: `onnxruntime` at line 86. EL-09: `:18` | Checked in the files on 10 December 2026: pyobjc is line 23, `cryptography` 49, `loudness` 78, `onnxruntime` 86, `SYSTEM_PYTHON` 18. The findings below use the checked numbers |
| 10 | The dev machine | All three reports: "Windows with no WSL" | State on 10 December 2026: WSL 3.0.5 installed, not usable until a restart and firmware virtualization | Recorded in "How to read this file" |
| 11 | Windows cells of the draft matrix | Packaging audit, section 6: most Windows cells "Verified", with the instruction to confirm each against the repo's status docs | The status docs record a real run for only some features | Corrected in [PLATFORM_COMPATIBILITY_MATRIX.md](PLATFORM_COMPATIBILITY_MATRIX.md) |

## 3. Findings: Electron main process (EL)

Scope: `electron/main.js`, `electron/preload.js`, `electron/main/ipc/*`, `electron/services/**` (about 170 files). Files were found by a full-tree search for platform branches, child-process calls, Windows tokens and third-party `require`s; pure-logic files with no hit were not read line by line. A first round of Linux work is already in the tree (`linux-desktop.js`, `process-tree.js`, Linux branches in `desktop-manager.js`, `awareness-manager.js`, `media-browser.js`, `launch-at-login.js`, `command-policy.js`).

Two facts from this audit that are not findings but matter to the design: there is **no `Tray`** anywhere in `electron/`, and there is **no "focus another app's window" handler** in the main process. No `.exe`, `.dll`, `.node`, `.bat`, `.cmd` or `.ps1` file is tracked in git: all Windows native code is PowerShell text with embedded C#, held in JS template strings and written to the profile folder at run time.

### EL-01 (Blocker) Key store fails closed when Linux has no keyring; no plaintext fallback

- **File and lines:** `electron/services/key-store.js` 16-21 (rule), 78-85, 96-116 (`init`), 173-175, 221-232 (`writeObject`), 254-257 (`writeKeys`). Callers: `electron/main.js` 260, 283, 1677-1681; `services/cloud-account.js` 49-59; `voice-beta-manager.js` 857; `mcp/connectors.js` 164, 388; `home-assistant.js` 419-422; `mail-calendar/index.js` 165, 308, 350; `mail-calendar/ics-sources.js` 115; `chrome-control.js` 205, 557; `facelock-manager.js` 235.
- **Existing behaviour:** by design there is no plaintext fallback. When `safeStorage` reports encryption unavailable, any object with a secret-looking field is refused with `secure_storage_unavailable`. An old plain file is still read. Objects with no secret are written plain. Start-up logs `encryption OFF` (`main.js` 1680) and nothing tells the user why.
- **Affected OS:** Linux X11 and Wayland on any session without gnome-keyring (libsecret) or KWallet, the default on a minimal Arch + Hyprland / Sway / i3 install. GNOME and KDE sessions are expected to work. macOS (Keychain) and Windows are fine.
- **Severity:** Blocker on a keyring-less desktop. The cloud session is not saved (`cloud-account.js` 54-59 warns and carries on in memory), so the sign-in screen returns on every launch; no API key, mail token or connector secret can be stored.
- **Root cause:** Electron docs: on Linux the backend is one of `basic_text`, `gnome_libsecret`, `kwallet`, `kwallet5`, `kwallet6`; `basic_text` is chosen "when the desktop environment is not recognised" and then items "will be unprotected". Chromium picks the backend from the desktop name, so a tiling window manager with gnome-keyring running can still land on `basic_text`.
- **Proposed solution:** (a) in `main.js` before `ready`, when `XDG_CURRENT_DESKTOP` is not GNOME or KDE and `org.freedesktop.secrets` is owned on the session bus, add `app.commandLine.appendSwitch('password-store', 'gnome-libsecret')`; (b) after `ready`, read `safeStorage.getSelectedStorageBackend()` and, when it is `basic_text` or encryption is unavailable, show one clear first-run message instead of failing per field; (c) keep fail-closed as the default. A passphrase-derived fallback (scrypt + AES-256-GCM) is possible but is a security trade-off for the owner to decide; never call `safeStorage.setUsePlainTextEncryption(true)` silently. Also: the sync API (`isEncryptionAvailable`, `encryptString`, `decryptString`) is deprecated in Electron 45 and "will be removed in Electron 46"; `encryptionAvailable()` before `init` (78-85), `syncDecrypt` (87-90) and the sync branch of `writeObject` (225-227) still use it.
- **Required dependencies:** `gnome-keyring` + `libsecret`, or `kwallet` + `kwallet-pam`, on Arch. Nothing new in npm.
- **Testing needed:** contract tests with the existing `_setSafeStorageForTest` fake for "backend basic_text" and "unavailable" (run on Windows). Real test on Arch: GNOME, KDE, Hyprland with and without gnome-keyring.
- **Verification status:** code read; backend behaviour from Electron docs. Not verified on Linux/macOS. **Contradicted by NAT-07; see section 2.1.**

### EL-02 (Blocker) No Linux/macOS package target; bundled venvs are not relocatable on POSIX

- **File and lines:** `electron/services/python-runtime.js` 39-44, 102-148 (comment at 117, `base` only set on Windows at 132, refusal at 142); `electron/main.js` 86, 776-788; `electron-builder.yml` 54-60 (only `win:` / `nsis:`); `tools/setup-runtimes.js` 49-51, 64-83.
- **Existing behaviour:** in development the venvs work on Linux and macOS (`venv/bin/python`, `python-runtime/python` symlinked to the uv CPython). In a packaged app the venv's `bin/python` is a symlink to an absolute path on the build machine. `fs.existsSync(venvPython)` follows the link, returns false, and `venvLaunch` returns `python: null`. Rewriting `pyvenv.cfg` `home` (70-91) does not repair a symlink. The direct-interpreter fallback exists only on Windows. Separately, `electron-builder.yml` cannot produce an AppImage, pacman package or dmg.
- **Affected OS:** Linux X11, Linux Wayland, macOS (packaged builds only).
- **Severity:** Blocker for any packaged non-Windows build: voice engine, computer sidecar and wake word would all report "missing". A dev run is not affected.
- **Root cause:** Windows venvs use a redirector exe plus `pyvenv.cfg`; POSIX venvs use symlinks.
- **Proposed solution:** on POSIX never trust the symlink. Either (a) launch `<python-runtime>/python/bin/python3` directly with `VIRTUAL_ENV` unset and `PYTHONPATH` (or a `sitecustomize` / `-X` path) pointing at `venv/lib/python3.11/site-packages`, the idea the wake runtime already uses with `--extra-site` (`main.js` 759-788); or (b) at first run recreate `venv/bin/python*` as relative symlinks (fails in a read-only AppImage mount, so (a) is the safer default); or (c) build with `uv venv --relocatable`. Add `linux:` (AppImage + pacman) and `mac:` (dmg, hardened runtime, entitlements) targets. On macOS every `.so` / `.dylib` in the runtimes must be signed for notarization.
- **Required dependencies:** python-build-standalone via uv (already used); electron-builder Linux and mac targets.
- **Testing needed:** unit test for `venvLaunch` with a fake fs where `venv/bin/python` is a dangling link (run on Windows with injected `fs`); real AppImage on Arch; real dmg on macOS.
- **Verification status:** code read. Not verified on Linux/macOS. The symlink claim is standard `venv` / uv behaviour and was not run.

### EL-03 (High) Floating overlay: not clickable on Linux, not placeable on Wayland; no tray

- **File and lines:** `electron/services/desktop-presence.js` 562-599 (window options), 598-599 and 716-731 (`setIgnoreMouseEvents(true, { forward: true })`), 344, 686-705 (`_overlayPosition`), 536-550 (bring-forward); `electron/main.js` 1803-1805; `launch-at-login.js` 70-72.
- **Existing behaviour:** the overlay is a transparent, frameless, `alwaysOnTop`, `focusable: false`, `skipTaskbar` window at the top centre of the work area. It is click-through until the page sees the pointer over the character (needs forwarded mouse moves) and asks main to make it interactive.
- **Affected OS:** Linux X11 (click-through forever), Linux Wayland (also wrong position and not on top). macOS works.
- **Severity:** High. With "Start at sign-in" on, `quiet.launch` hides the main window (`main.js` 393, 1682) and the overlay is the only way in. A second launch still reveals the window (`main.js` 1627-1631), so the app is not lost, but it looks dead.
- **Root cause:** Electron docs: `forward` is macOS and Windows only. `setAlwaysOnTop` and `setPosition`: "Not supported on Wayland (Linux)"; `getPosition` returns `[0, 0]`. `win.focusable` and `setSkipTaskbar` are Windows / macOS.
- **Proposed solution:** X11: replace hover forwarding with a main-process poll of `screen.getCursorScreenPoint()` against the character's rectangle, or use `win.setShape()`. Wayland: a normal app cannot pin itself; either run the app under XWayland (`--ozone-platform=x11`, a per-process switch) or skip the overlay and provide a `Tray` (StatusNotifierItem) with Show / Talk / Quit. A tray is worth adding on all three systems. A true Wayland notch needs `wlr-layer-shell`, which Electron does not expose.
- **Required dependencies:** none in npm. GNOME needs the AppIndicator extension for a tray icon to show.
- **Testing needed:** unit test for the cursor-poll hit test (Windows); real X11 and Wayland sessions.
- **Verification status:** code read; API limits from Electron docs. Not verified on Linux/macOS. Whether `screen.getCursorScreenPoint()` is reliable on Wayland is not verified.

### EL-04 (High) Emergency-stop global shortcuts may silently fail on Wayland

- **File and lines:** `electron/services/computer-manager.js` 78, 1012-1022 (no log when `register` returns false); `electron/services/gesture-control.js` 27, 336-345; `electron/main.js` 107; `package.json` (no `desktopName` field).
- **Existing behaviour:** `globalShortcut.register('Control+Alt+Escape')` is the hard stop while the agent drives the mouse; `CommandOrControl+Alt+G` stops Gesture Control.
- **Affected OS:** Linux Wayland. X11 and macOS register normally.
- **Severity:** High (safety control for computer use).
- **Root cause:** Electron docs: on Wayland the module binds through `org.freedesktop.portal.GlobalShortcuts`; the app "must have a valid portal identity" (`desktopName` in `package.json`, a reverse-DNS ID matching the installed `.desktop` file); with an unresolvable ID "GNOME 50.0/50.1 denies every bind, silently". GNOME shows a consent dialog on first bind. wlroots portals (Sway) do not implement GlobalShortcuts; Hyprland's portal does (not verified). The app's desktop name is `jarvis.desktop`, not reverse-DNS, while `APP_ID` is `com.jarvis.desktop` (`main.js` 77).
- **Proposed solution:** set `desktopName` to `com.jarvis.desktop.desktop` and install the `.desktop` file under that name (update `tools/install-linux-desktop.js`, `launch-at-login.js` and `StartupWMClass`); treat `register() === false` as a visible warning and refuse to start screen work without another stop control; for compositors with no portal, document a compositor binding that runs `jarvis --stop-computer`, handled by `second-instance` (`main.js` 1627). PKG-07 proposes a different identity string; see section 2.2.
- **Required dependencies:** `xdg-desktop-portal` plus the desktop's backend.
- **Testing needed:** unit test that a false `register` result surfaces in status (Windows, fake `globalShortcut`). Real GNOME, KDE, Hyprland, Sway.
- **Verification status:** code read; portal rules from Electron docs. Not verified on Linux/macOS.

### EL-05 (High) Push-to-talk global shortcut is Windows only

- **File and lines:** `electron/services/push-to-talk.js` 24, 46-190 (PowerShell + C# `RegisterHotKey`), 192, 296, 339, 368-372.
- **Existing behaviour:** off Windows `supported.shortcut` is false and the helper never starts: an honest stub, not a crash. Push-to-talk still works from the on-screen microphone, which sits on the overlay of EL-03.
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** High (voice-first app).
- **Root cause:** hold and release are derived from Windows hotkey auto-repeat (`push-to-talk-gesture.js`).
- **Proposed solution:** an adapter with `start(shortcut)`, `stop()` and `down` / `up` events. X11 and macOS: Electron `globalShortcut` gives key-down with auto-repeat, which the existing `PttGesture` can use (whether X11 auto-repeat fires repeated callbacks is not verified). Wayland: the GlobalShortcuts portal has real `Activated` / `Deactivated` signals but Electron's wrapper exposes only "pressed"; a small D-Bus helper (`dbus-next`, or the system-Python pattern of `linux-desktop.js`) would give true hold and release. Avoid evdev / uiohook key hooks: they need the `input` group and look like a keylogger.
- **Required dependencies:** none for X11 and macOS; optionally `dbus-next` (pure JS) for Wayland.
- **Testing needed:** `PttGesture` timing tests already run on Windows; add adapter contract tests with a fake emitter. Real keyboards on each OS.
- **Verification status:** code read. Not verified on Linux/macOS.

### EL-06 (High) Mouse and keyboard control through robotjs does not work on Wayland

- **File and lines:** `electron/services/desktop-manager.js` 27-38, 415-560; `electron/main/ipc/whatsapp-handlers.js` 9, 55-117; `electron/services/gesture-control.js` 36, 120-141; `gesture-motor.js` 61-62.
- **Existing behaviour:** `@jitsi/robotjs` is lazy-loaded; a load failure returns a clear error. On Linux it uses XTest.
- **Affected OS:** Linux Wayland (events reach only XWayland windows, or nothing). Linux X11 works if the native binary loads. macOS works after the Accessibility grant; without it the calls succeed and nothing happens (fake success).
- **Severity:** High on Wayland.
- **Root cause:** XTest belongs to the X server (stated in NAT-01 and PY-01; EL-06 gives no separate root-cause line).
- **Proposed solution:** an input adapter (`move`, `click`, `drag`, `scroll`, `keyTap`, `typeText`). Wayland: the RemoteDesktop portal (`NotifyPointerMotionAbsolute`, `NotifyKeyboardKeysym`) with a persisted restore token, or `ydotool` (uinput; needs the daemon and group rights) as fallback. X11: keep robotjs. macOS: keep robotjs and gate on `systemPreferences.isTrustedAccessibilityClient(true)`.
- **Required dependencies:** `xdg-desktop-portal` (+ backend) or `ydotool`; `libxtst` for robotjs on X11.
- **Testing needed:** contract tests with a fake adapter (Windows); real sessions for delivery.
- **Verification status:** code read. Not verified on Linux/macOS. Whether `@jitsi/robotjs` ships a Linux prebuild for Electron 45 was not checked by this audit (the packaging audit found N-API prebuilds for linux x64 and arm64: NAT-02).

### EL-07 (High) Meeting notes: system sound capture is Windows only

- **File and lines:** `electron/services/meeting-notes.js` 8-11, 356-368; `electron/main.js` 715-719.
- **Existing behaviour:** the handler answers `{ video: sources[0], audio: 'loopback' }`.
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** High for this feature (the other side of the call is not recorded).
- **Root cause:** Electron docs: "Specifying a loopback device will capture system audio, and is currently only supported on Windows." On Wayland `desktopCapturer.getSources` also opens the PipeWire picker.
- **Proposed solution:** Linux: capture the default sink's monitor in the Python engine or a helper (`pw-record --target <sink>` or `parec -d @DEFAULT_MONITOR@`), piping 16 kHz PCM into the same `meetingTranscribe` path; no screen share needed. macOS: ScreenCaptureKit system audio (macOS 13+) through a small helper, or a virtual device (BlackHole), with the limit stated in the UI. Until then the page should say "microphone only on this system".
- **Required dependencies:** `pipewire` + `pipewire-pulse` (default on current Arch).
- **Testing needed:** the piece and arming logic is testable on Windows; audio capture needs real machines.
- **Verification status:** code read; platform limit from Electron docs. What Electron 45 does with `audio: 'loopback'` on Linux or macOS (error or silent track) is not verified.

### EL-08 (High) Screen lock and unlock are not detected on Linux

- **File and lines:** `electron/services/awareness-manager.js` 168-175, 583-586; `electron/services/desktop-presence.js` 376-383; `electron/services/context-reminders.js` 347-354; `electron/services/facelock-manager.js` 176-180; `electron/main.js` 1376.
- **Existing behaviour:** all of these listen for `powerMonitor` `lock-screen` / `unlock-screen` (and `on-ac` / `on-battery` for the wallpaper).
- **Affected OS:** Linux X11 and Wayland. macOS works.
- **Severity:** High (privacy: Awareness believes the user is present and keeps trying to picture the screen; reminders tied to "back at the PC" misfire).
- **Root cause:** Electron docs: `lock-screen`, `unlock-screen`, `on-ac`, `on-battery` are macOS and Windows. `suspend` / `resume` carry no tag.
- **Proposed solution:** a session adapter. Linux: subscribe to logind `org.freedesktop.login1.Session` `Lock` / `Unlock` and the `LockedHint` property, plus `org.freedesktop.ScreenSaver.ActiveChanged`, over D-Bus (`dbus-next`, or `gdbus monitor` as a child). Battery: `powerMonitor.isOnBatteryPower()` polling or UPower.
- **Required dependencies:** `dbus-next` (pure JS) or `gdbus` from glib2 (always present).
- **Testing needed:** contract test with a fake signal source (Windows); real lock on GNOME, KDE, swaylock / hyprlock (the last two only set `LockedHint` when started through `loginctl lock-session`).
- **Verification status:** code read; tags from Electron docs. `getSystemIdleTime()` on Wayland is not verified.

### EL-09 (Medium) Window awareness on Linux needs system PyGObject and the accessibility bus

- **File and lines:** `electron/services/linux-desktop.js` 18, 29-45, 56-65; `awareness-manager.js` 363-410; `desktop-manager.js` 587-598, 670-680; `jarvis-computer/linux_windows.py` 1-30.
- **Existing behaviour:** a real implementation. It runs `/usr/bin/python3 -I linux_windows.py` and reads AT-SPI. If Python or the script is missing the watcher returns silently (`awareness-manager.js` 367) and Awareness runs with no window names.
- **Affected OS:** Linux X11 and Wayland.
- **Severity:** Medium.
- **Root cause:** apps without an accessibility tree are invisible (Chromium / Electron apps unless accessibility is on, GPU terminals such as kitty, alacritty and foot, games); coordinates on Wayland are window-relative; `SYSTEM_PYTHON` is hard-coded.
- **Proposed solution:** keep AT-SPI as the generic path and add per-environment providers behind one `windows` adapter: X11 `_NET_ACTIVE_WINDOW` / `_NET_CLIENT_LIST` (`xprop`, `wmctrl` or python-xlib), Sway `swaymsg -t get_tree`, Hyprland `hyprctl activewindow -j` / `clients -j`, KDE KWin scripting over D-Bus, GNOME a small Shell extension or AT-SPI. Show "window names unavailable: install python-gobject and at-spi2-core" in diagnostics.
- **Required dependencies (Arch):** `python-gobject`, `at-spi2-core`, optionally `wmctrl` / `xorg-xprop`.
- **Testing needed:** parsers for `swaymsg` / `hyprctl` JSON are testable on Windows with fixtures; real sessions for the rest.
- **Verification status:** code read. Not verified on Linux.

### EL-10 (Medium) "Mic in a call" is only detected on Windows

- **File and lines:** `electron/services/awareness-manager.js` 85, 489-497, 528-530; `desktop-presence-native.js` 28-36 (Core Audio sessions); `desktop-presence.js` 233-236; `meeting-notes.js` 6-8.
- **Existing behaviour:** `_setMic` only gets data from the Windows watcher. Elsewhere `micInCall()` is always null: no meeting-notes offer, and the overlay never hides in calls.
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** Medium (silent degrade).
- **Root cause:** the only source is the Windows Core Audio session reader.
- **Proposed solution:** Linux: `pactl -f json list source-outputs` (works on PipeWire through pipewire-pulse) or `pw-dump`, filter out own PIDs, map `application.process.binary`. macOS: CoreAudio `kAudioDevicePropertyDeviceIsRunningSomewhere` tells "some app uses the mic" but not which; a small Swift helper is needed for the app name (not verified).
- **Required dependencies:** `libpulse` (`pactl`) on Linux.
- **Testing needed:** JSON parser tests on Windows with fixtures; real call apps on Linux and macOS.
- **Verification status:** code read. Not verified on Linux/macOS.

### EL-11 (Medium) Screen capture differs per OS and has silent failure modes

- **File and lines:** `electron/services/desktop-manager.js` 284-412; `awareness-manager.js` 583-600; `linux-desktop.js` 47-53; `screen-shots.js` 152-185.
- **Existing behaviour:** Windows and macOS use `desktopCapturer`. Linux uses the Screenshot portal helper, then falls back to `screenshot-desktop` (needs `scrot` or ImageMagick; X11 only), then `desktopCapturer` (PipeWire dialog on Wayland). On Linux `screen: N` / `displayId` are ignored by the portal path: the picture is always every screen.
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** Medium.
- **Root cause:** the portal may ask for consent or play a shutter effect per call depending on the backend (not verified); the helper needs `python-gobject`; on macOS without the Screen Recording grant `desktopCapturer` returns the wallpaper with no windows, which the code treats as success.
- **Proposed solution:** for repeated captures on Wayland use the ScreenCast portal once with `persist_mode` and a restore token and grab frames from PipeWire (Electron's `getDisplayMedia` with a stored token is the practical route); crop per display from the full image for `screen: N`; on macOS check `systemPreferences.getMediaAccessStatus('screen')` first and return a clear "permission needed" result.
- **Required dependencies:** `xdg-desktop-portal` + backend (`-gnome`, `-kde`, `-wlr`, `-hyprland`), `python-gobject`.
- **Testing needed:** crop maths and status mapping on Windows; portal behaviour on real desktops.
- **Verification status:** code read. Not verified on Linux/macOS.

### EL-12 (Medium) The private-window refusal is skipped on Linux screenshots

- **File and lines:** `electron/services/desktop-manager.js` 299-302 (`if (!isLinux) { privacyRefusal(...) }`); compare `awareness-manager.js` 579-580, which checks `_focus.private` before the Linux branch.
- **Existing behaviour:** the `desktop-screenshot` tool on Windows and macOS refuses when a private window (password manager and similar) is in front. On Linux that check does not run for this handler.
- **Affected OS:** Linux X11 and Wayland.
- **Severity:** Medium (privacy regression on one path).
- **Root cause:** `privacyRefusal` uses `desktopCapturer` window sources, which the Linux branch avoids.
- **Proposed solution:** on Linux feed the check from the focus the Awareness watcher already holds, or from `linuxDesktop.pickActive(listWindows())`, with the same private-title rules.
- **Required dependencies:** none.
- **Testing needed:** unit test with a fake focus (Windows).
- **Verification status:** partly fixed 13 Dec 2026: the handler now refuses on Linux when the window in front (from the Awareness watcher) is private; unit test `tests/node/screens-linux-portal.test.js` passes on Windows with the platform set to `linux`. Still open: a private window that is not in front, and the case where Awareness is off. Not verified on a real Linux desktop.

### EL-13 (Medium) macOS privacy permissions are never requested or checked

- **File and lines:** `electron/main.js` 709-713 (Chromium-level permission handlers only); no use of `systemPreferences` anywhere in `electron/`; `platform-utils.js` 192-259 (`osascript` needs Accessibility + Automation); `awareness-manager.js` 478-483 (gives up after 3 failures, silently); `electron-builder.yml` (no `mac:` block, so no usage strings or entitlements).
- **Existing behaviour:** no TCC permission is requested or checked.
- **Affected OS:** macOS.
- **Severity:** Medium today (no mac build exists), High once one is made: a packaged app without `NSMicrophoneUsageDescription` / `NSCameraUsageDescription` is terminated by the system on first microphone or camera use.
- **Root cause:** macOS was never a target; only Chromium-level permission handlers exist.
- **Proposed solution:** a permissions adapter: `systemPreferences.askForMediaAccess('microphone' | 'camera')`, `getMediaAccessStatus('screen')`, `isTrustedAccessibilityClient(true)`; `mac.extendInfo` usage strings (microphone, camera, AppleEvents) and hardened-runtime entitlements (`com.apple.security.device.audio-input`, `device.camera`, `automation.apple-events`). Show the state in Settings.
- **Required dependencies:** none.
- **Testing needed:** adapter contract with a fake `systemPreferences` (Windows); real macOS for TCC.
- **Verification status:** code read. Not verified on macOS.

### EL-14 (Medium) Face Lock is Windows only

- **File and lines:** `electron/services/facelock-manager.js` 61-68 (`platform === 'win32' && encryptionAvailable()`), 176-180; `electron/main/ipc/facelock-handlers.js`.
- **Existing behaviour:** honest stub; `isSupported()` is false on Linux and macOS, so the feature cannot be enabled. The camera itself is opened by the page (`getUserMedia`), which is cross-platform.
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** Medium (a headline feature is missing; nothing breaks).
- **Root cause:** a deliberate guard, because face numbers must be stored encrypted and auto-lock depends on `lock-screen`.
- **Proposed solution:** allow it where `safeStorage` has a real backend (`getSelectedStorageBackend()` not `basic_text`; Keychain on macOS) and the session adapter of EL-08 supplies lock events.
- **Required dependencies:** Not stated in the audit (follows EL-01 and EL-08).
- **Testing needed:** the manager already takes `platform` and `store` as injectable; add cases on Windows.
- **Verification status:** code read.

### EL-15 (Medium) `os_exec` on Linux/macOS: plain `/bin/sh`, and the model is taught PowerShell

- **File and lines:** `electron/main/ipc/system-handlers.js` 246, 266-287 (Windows), 290-310 (`runPosixCommand`, `child_process.exec`); `electron/services/shell-runner.js` 1-31 (the tool description and cookbook tell the model to write PowerShell); `command-policy.js` 773-795.
- **Existing behaviour:** a real POSIX path: `exec(command)` under `/bin/sh` with a timeout, tree kill through `process-tree.js`, and a POSIX rule set. The result is delivered when pipes close, so a GUI app started without `&` holds the call until timeout (the Windows runner fixed exactly this).
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** Medium.
- **Root cause:** tool text is Windows-worded; `exec` uses `sh`, not the user's `bash` / `zsh`; no exit-based completion.
- **Proposed solution:** a `shell` adapter mirroring `createWindowsShellRun` for POSIX: `spawn('/bin/bash', ['-lc', cmd])` (fall back to `sh`), resolve on `exit` with a short grace, kill by process group (`detached: true` + `process.kill(-pid)`), and pass the OS name into the tool description.
- **Required dependencies:** Not stated in the audit.
- **Testing needed:** runner logic and policy are testable on Windows with fakes; real shells for the rest.
- **Verification status:** code read; not verified on Linux/macOS.

### EL-16 (Medium) MCP stdio connectors: thin PATH, missing desktop variables, child tree not killed

- **File and lines:** `electron/services/mcp/stdio.js` 26-31 (`PASS_ENV`), 47-63, 82-92 (`killTree`).
- **Existing behaviour:** launch is cross-platform (the cmd.exe shim is only for `.cmd` / `.bat`). On POSIX `killTree` sends SIGTERM / SIGKILL to the top process only.
- **Affected OS:** macOS mostly (a Finder-launched app gets PATH `/usr/bin:/bin:/usr/sbin:/sbin`, so `npx`, `uvx`, Homebrew and nvm tools are "not found"); Linux launchers behave the same for nvm / asdf installs. Servers that open a window or talk to D-Bus fail on Linux because `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`, `DBUS_SESSION_BUS_ADDRESS`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME` are not passed. `npx` leaves its node child running after disconnect.
- **Severity:** Medium.
- **Root cause:** the environment allowlist and the kill were written for Windows.
- **Proposed solution:** resolve the login-shell PATH once (`$SHELL -ilc 'printf %s "$PATH"'`, with a timeout) and use it for lookup and for the child; add the variables above to `PASS_ENV` on Linux; on POSIX use `killTreePosix(child.pid)` from `process-tree.js`.
- **Required dependencies:** none.
- **Testing needed:** `resolveCommand`, `baseEnv` and `killTree` take injected inputs and are testable on Windows.
- **Verification status:** code read; not verified on Linux/macOS.

### EL-17 (Medium) Gesture Control pointer mapping ignores display scale off Windows

- **File and lines:** `electron/services/gesture-control.js` 135-136 (`toPhysical` is identity unless `win32`), 141, 364-366.
- **Existing behaviour:** pointer coordinates are converted from DIP to screen pixels only on Windows.
- **Affected OS:** Linux X11 with a scale factor other than 1 (pointer lands in the wrong place); Linux Wayland (does not work, EL-06). macOS uses one unit and is fine.
- **Severity:** Medium.
- **Root cause:** `screen.dipToScreenPoint` is used only on Windows.
- **Proposed solution:** multiply by `display.scaleFactor` of the matching display on Linux X11, inside the input adapter of EL-06.
- **Required dependencies:** none.
- **Testing needed:** pure maths, testable on Windows.
- **Verification status:** code read; not verified on Linux.

### EL-18 (Medium) Native modules must be rebuilt per OS and architecture

- **File and lines:** `electron/services/memory/db.js` 33-62 (`better-sqlite3`; the comment says "12.x, not 13" while `package.json` pins 13.2.0); `desktop-manager.js` 27-50 (`@jitsi/robotjs`, `screenshot-desktop`); `notification-reader.js` 71 (`node:sqlite`, built in).
- **Existing behaviour:** all three are lazy-loaded with graceful failure (memory turns off, mouse control reports "not available").
- **Affected OS:** Linux, macOS (x64 and arm64).
- **Severity:** Medium (packaging).
- **Root cause:** prebuilt binaries are per platform and ABI.
- **Proposed solution:** run `@electron/rebuild` (already a devDependency) in each OS build job; consider moving `memory/db.js` to built-in `node:sqlite` to drop one native module; make sure `asarUnpack` covers the `.node` files. The packaging audit (NAT-02, NAT-03) found both modules are N-API with prebuilds for every target, so a rebuild may not be needed.
- **Required dependencies:** none new.
- **Testing needed:** `tools/check-native.js` / `native-probe.js` exist; run them on each OS.
- **Verification status:** code read; not verified on Linux/macOS.

### EL-19 (Low) Living wallpaper and full-screen / covered detection are Windows only

- **File and lines:** `desktop-presence-native.js` 646-648; `desktop-presence.js` 194, 411-413, 428.
- **Existing behaviour:** honest stub (`wallpaper: 'unsupported'`). On Linux and macOS the overlay does not hide over full-screen apps.
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** Low.
- **Root cause:** the implementation is a WorkerW attach and `SHQueryUserNotificationState` through PowerShell + C#.
- **Proposed solution:** X11 could use a `type: 'desktop'` window; Wayland needs layer-shell (not in Electron); macOS needs a native desktop-level window. The audit suggests leaving it Windows only for now.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** Not verified.

### EL-20 (Low) Notification reader is Windows only

- **File and lines:** `notification-reader.js` 64-67, 190-195.
- **Existing behaviour:** honest stub (`not_windows`).
- **Affected OS:** Linux, macOS.
- **Severity:** Low.
- **Root cause:** it reads the Windows notification database (`wpndatabase.db`).
- **Proposed solution:** Linux: watch `org.freedesktop.Notifications.Notify` with `dbus-monitor` / `BecomeMonitor` (live only, no history). macOS has no public API.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** Not verified.

### EL-21 (Low) Reminders while the app is closed are Windows only

- **File and lines:** `os-reminders.js` 165-167, 193-205; `main.js` 1559-1571.
- **Existing behaviour:** registered through `schtasks.exe` on packaged Windows only. In-app reminders work everywhere.
- **Affected OS:** Linux, macOS.
- **Severity:** Low.
- **Root cause:** Task Scheduler is the only backend.
- **Proposed solution:** Linux: `systemd-run --user --on-calendar=... <app> --jarvis-reminder=<id>`; macOS: a launchd agent.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** Not verified.

### EL-22 (Low) Start at sign-in: macOS is switched off; Linux entry details

- **File and lines:** `launch-at-login.js` 70-72, 75-81.
- **Existing behaviour:** `supported()` excludes `darwin`, though Electron's `setLoginItemSettings` supports macOS. On Linux the entry has `Icon=jarvis`, which assumes an installed icon.
- **Affected OS:** macOS; Linux on bare window managers.
- **Severity:** Low.
- **Root cause:** macOS branch never written; XDG autostart is ignored by bare window managers unless `dex` or systemd's xdg-autostart generator is used. The file name must change with EL-04's identity.
- **Proposed solution:** add the macOS branch (see PKG-08); document `dex` or the systemd generator for bare window managers.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** Not verified.

### EL-23 (Low) Two config folders on case-sensitive file systems

- **File and lines:** `main.js` 90, 96 (`appData/jarvis`), 1272, 1282; `file-memory/service.js` 43-45 and `visual-memory/faces.js` 55-57 (`appData/Jarvis/...`); related `jarvis-bootstrap.js` 8-10, `paths.js` 10.
- **Existing behaviour:** on Windows and default macOS these are one folder; on Linux they are `~/.config/jarvis` and `~/.config/Jarvis`. It works, but backup, uninstall and "open data folder" see only one. `app.getPath('documents')` follows `xdg-user-dirs` on Linux. `system-handlers.js` 95-104 already accepts both slash styles. No path built by backslash concatenation was found outside the Windows-only modules.
- **Affected OS:** Linux (and macOS on a case-sensitive volume).
- **Severity:** Low.
- **Root cause:** two spellings of the root, written on a case-insensitive file system.
- **Proposed solution:** a single `paths` module that owns every root.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** code read.

### EL-24 (Low) Clipboard on Wayland

- **File and lines:** `clipboard-compat.js`, `clipboard-actions.js`.
- **Existing behaviour:** the async W3C clipboard API of Electron 45 on every OS.
- **Affected OS:** Linux Wayland. X11 and macOS are fine.
- **Severity:** Low.
- **Root cause:** Wayland lets a client read the clipboard only while it has focus, so background clipboard actions see stale or empty data.
- **Proposed solution / dependencies / testing:** Not stated in the audit.
- **Verification status:** Not verified.

### EL-25 (Low) Bring-to-front and window chrome on Wayland

- **File and lines:** `desktop-presence.js` 536-550; `main.js` `revealMain`, 381, 399-400; `window-state.js` 117-200.
- **Existing behaviour:** a brief `setAlwaysOnTop` + `focus` + `moveTop` to bring a window forward; `titleBarStyle: 'hidden'` + `titleBarOverlay` on Linux; saved positions are restored.
- **Affected OS:** Linux Wayland.
- **Severity:** Low.
- **Root cause:** Electron docs: `setAlwaysOnTop` and `moveTop` are not supported on Wayland and `focus` may only flash the icon. Wayland ignores restored positions (harmless).
- **Proposed solution / dependencies / testing:** Not stated in the audit.
- **Verification status:** behaviour under Wayland client-side decorations is not verified.

### EL-26 (Low) Computer-use HUD and cursor restore are Windows only

- **File and lines:** `computer-overlay.js` 213-219 (logs once and continues); `computer-runtime.js` 147-164.
- **Existing behaviour:** no HUD on Linux or macOS; the task is still stoppable from the window (and the shortcut, subject to EL-04).
- **Affected OS:** Linux, macOS.
- **Severity:** Low.
- **Root cause:** the HUD is a Python layered Win32 window; cursor restore uses `SystemParametersInfoW`.
- **Proposed solution:** Not stated in EL-26; PY-14 and UI-12 propose drawing the HUD in an Electron window.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** code read.

### EL-27 (Low) Smaller gaps with honest fallbacks

- **File and lines:** `media-browser.js` 168-170, 307; `fs-policy.js` 269; `context-reminders.js` 71-100; `hardware-monitor.js`; `main.js` 1503-1505, 1540.
- **Existing behaviour:** media keys return `unsupported` on macOS; Linux needs `playerctl` and says so. "Read from local drives" is Windows only, so `/run/media/<user>` and `/mnt` are not readable by Visual Hub. Context reminders match app names with `.exe` stripped; AT-SPI app names on Linux ("Google Chrome") may not match the short keys. Temperature needs `lm_sensors` on Linux. Desktop notifications need a notification daemon (mako, dunst) on bare window managers; `Notification.isSupported()` is checked.
- **Affected OS:** Linux, macOS.
- **Severity:** Low.
- **Root cause / proposed solution / testing:** Not stated in the audit beyond the above.
- **Required dependencies:** `playerctl`, `lm_sensors`, a notification daemon.
- **Verification status:** all not verified.

### EL-28 (Low) Works unchanged (recorded so nobody re-audits it)

- **File and lines:** `main.js` 151-159, 1627-1631 (single-instance lock), 118-143 (logging); `chrome-control.js` 51, 485; `mail-calendar/oauth.js` 90-93; `voice-beta-manager.js` 1262-1271, 3053-3065; `computer-manager.js` 610-615, 881-885; `process-tree.js`; `linux-desktop.js` 181-195.
- **Existing behaviour:** single-instance lock; file logging and rotation; Chrome control, Home Assistant and mail / calendar OAuth (plain HTTP on 127.0.0.1 plus `shell.openExternal`); engine and sidecar spawn and tree kill; app launching on Linux by `.desktop` entry without a shell; command policy with POSIX rules.
- **Affected OS:** none expected.
- **Severity:** Low (information). One real gap: `process-tree.js` 43-46 reads `ps` once and SIGKILLs; a child that forks between the read and the kill can escape, which process groups would close (see EL-15).
- **Root cause / proposed solution:** process groups for the race; nothing else.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** expected to work; not verified on Linux/macOS.

## 4. Findings: the Python side (PY)

Scope: `jarvis-voice/` (engine), `jarvis-computer/` (computer-use sidecar), `wake_word_bg.py`, `tools/setup-runtimes.js`, `tools/run-py-tests.js`.

The Python side is not Windows-only. Commit `4aaea35` ported much of it. The engine opens no audio device: microphone capture, playback, device choice and echo cancellation happen in the Electron renderer (Chromium WebRTC) and arrive over `SmallWebRTCTransport`. On Linux and macOS the brain gets the `Bash` tool, and every `Bash` call is reviewed by `safety.review_powershell(..., bash=True)`: a command is reviewed, never passed unchecked. The CI file has a mandatory `ubuntu-latest` job for the voice tests; its results could not be read (`gh` is not installed on the audit machine).

### PY-01 (Blocker) Mouse and keyboard do not reach native Wayland windows, and the step still counts as done

- **File and lines:** `jarvis-computer/runner.py:135` (`import pyautogui`), `:740-751`; all input goes through `self._gui` = pyautogui.
- **Existing behaviour:** pyautogui on Linux injects through python-xlib (XTEST). On a Wayland session that reaches XWayland windows only. pyautogui raises nothing, so the loop records the action as run. The no-progress rule (3 actions with no visible effect) stops the task eventually. `pyautogui.position()` (`runner.py:938, 1104`) reads the XWayland pointer, which goes stale over Wayland windows, so "the user moved the mouse" detection is unreliable too. `README.md` line 37 already states the limit.
- **Affected OS:** Linux Wayland. X11 works. macOS works through Quartz once Accessibility is granted.
- **Severity:** Blocker (computer control is dead on Wayland sessions).
- **Root cause:** Wayland has no client-side input injection; XTEST belongs to the X server.
- **Proposed solution:** an input adapter with three backends. GNOME and KDE: `org.freedesktop.portal.RemoteDesktop` (version 2: `CreateSession`, `SelectDevices` with `persist_mode` and `restore_token`, `Start`, `NotifyPointerMotionAbsolute`, `NotifyPointerButton`, `NotifyPointerAxis`, `NotifyKeyboardKeysym`); absolute motion is relative to a ScreenCast stream node, so the same session must also select a ScreenCast source. Hyprland, Sway and other wlroots compositors: their portal backends do not implement RemoteDesktop, so use `zwlr_virtual_pointer_v1` and `zwp_virtual_keyboard_v1` (through `wlrctl` / `wtype`, or `pywayland`), or `ydotool` (uinput; needs `ydotoold` and access to `/dev/uinput`). X11: keep pyautogui.
- **Required dependencies:** a D-Bus client (`dbus-fast` has Linux wheels; or the system-Python + PyGObject helper pattern already used for screenshots); `wtype` / `wlrctl` or `ydotool` on wlroots.
- **Testing needed:** contract tests with a fake backend on Windows; real runs on GNOME Wayland, KDE Wayland, Hyprland, Sway and one X11 session.
- **Verification status:** Not verified on Linux/macOS. Portal interface details checked in the official docs; backend support checked in the two backends' own repositories. The Arch Wiki page could not be fetched.

### PY-02 (High) Wayland screenshots depend on system Python + PyGObject and on the Screenshot portal, once or twice per step

- **File and lines:** `jarvis-computer/portal_screenshot.py:28` (`SYSTEM_PYTHON = "/usr/bin/python3"`), `:34-41`, `:62-66`, `:75-108`; `runner.py:142-157`.
- **Existing behaviour:** each grab starts `/usr/bin/python3 -I portal_screenshot.py`, calls `org.freedesktop.portal.Screenshot.Screenshot` with `interactive=false`, reads the PNG the portal wrote to the Pictures folder and deletes it. If PyGObject or the portal is missing on Wayland, `_linux_grab` raises and the task fails; on X11 it falls back to `pyautogui.screenshot()`. The freshness check (`runner.py:986-993`) takes a second grab before each input action.
- **Affected OS:** Linux Wayland mainly; Linux X11 for the fallback (PY-12).
- **Severity:** High.
- **Root cause:** Arch does not install `python-gobject` by default; the helper path is hard-coded; a one-shot Screenshot call per frame is slow (a new process each time) and GNOME shows its flash for it. Whether GNOME or KDE ask the user each time or once is not verified.
- **Proposed solution:** one long-lived ScreenCast session (`persist_mode=2` + `restore_token`) feeding frames from PipeWire, shared with the RemoteDesktop session of PY-01: one consent, no flash, no process per frame. Keep the Screenshot portal as fallback. Find the system Python with `shutil.which("python3")` and report a plain "install python-gobject" message.
- **Required dependencies:** `xdg-desktop-portal` plus a backend (`-gnome`, `-kde`, `-hyprland`, `-wlr`), PipeWire, `python-gobject`; GStreamer `pipewiresrc` or a PipeWire binding for frames.
- **Testing needed:** unit-test the helper's JSON contract on Windows with a fake child process; real sessions for the rest.
- **Verification status:** Not verified on Linux/macOS. Screenshot interface (version 3, `interactive`, `handle_token`, `uri` result) checked in the portal docs.

### PY-03 (Blocker) The venvs are not relocatable off Windows

- **File and lines:** `tools/setup-runtimes.js:54-57` (`uv venv --python 3.11`), `:67-83`; `electron/services/python-runtime.js:124-147` (the `__PYVENV_LAUNCHER__` fallback is Windows-only: `:141`).
- **Existing behaviour:** dev tree: works; `voice-runtime/venv/bin/python` is a symlink to uv's managed CPython and `python-runtime/python` links to the same prefix. Packaged: both links point at absolute paths on the build machine. Rewriting `home` in `pyvenv.cfg` does not repair a dangling `bin/python`. If the install folder is read-only (AppImage, `/opt`, a signed `.app`), `relocateVenvStatus` returns `readonly` and `venvLaunch` returns "no Python" on every OS but Windows.
- **Affected OS:** Linux X11, Linux Wayland, macOS, packaged builds only.
- **Severity:** Blocker for any installer; no effect on running from source.
- **Root cause:** venvs are host-bound by design; only Windows got the workaround.
- **Proposed solution:** copy the standalone CPython into `python-runtime/python` (`fs.cpSync` with `dereference: true`) instead of linking it; start engines as `python-runtime/python/bin/python3` with `PYTHONPATH` or a `.pth` pointing at the venv's `lib/python3.11/site-packages`, or install packages with `uv pip install --target`. Do not depend on writing `pyvenv.cfg` inside the app.
- **Required dependencies:** none new. Needs the electron-builder change.
- **Testing needed:** on Windows, a Node test that the launch spec for a fake POSIX layout never depends on a symlink target outside the app; real AppImage and `.app` run.
- **Verification status:** Not verified on Linux/macOS (read from code; CPython's behaviour with a stale `home` was not run). Same defect as EL-02 and PKG-03.

### PY-04 (Blocker, macOS) `pnpm engines:setup` cannot finish on macOS

- **File and lines:** `tools/setup-runtimes.js:98-110`.
- **Existing behaviour:** off Windows the self-check runs `import gui_agents, pyscreeze, Xlib, openai, anthropic`. `Xlib` is a pyautogui dependency on Linux only (`pyautogui-0.9.54` metadata: `python3-Xlib; platform_system == "Linux"`), so on macOS the import fails, the script exits 1, `runtime.json` is not written and the wake-word step never runs.
- **Affected OS:** macOS.
- **Severity:** Blocker (macOS).
- **Root cause:** "not Windows" is treated as "Linux". The package list is hard-coded in the script and has drifted from `jarvis-computer/requirements.txt` (line 23, `pyobjc; platform_system == "Darwin"`, is never installed).
- **Proposed solution:** a three-way check (`win32`: `pyautogui, pywinauto`; `linux`: `pyscreeze, Xlib`; `darwin`: `pyscreeze, Quartz`), and install from `requirements.txt` so the markers apply.
- **Required dependencies:** `pyobjc-core`, `pyobjc-framework-Quartz` (wheels exist for macOS arm64 and x64, Python 3.11).
- **Testing needed:** a Node unit test over the check string per platform (Windows); real `engines:setup` on a Mac.
- **Verification status:** Not verified on Linux/macOS. Same defect as CI-06.

### PY-05 (Blocker, macOS Intel) Three pinned packages have no Intel Mac wheel

- **File and lines:** `jarvis-voice/requirements.txt` line 49 (`cryptography==50.0.2`), 78 (`loudness==0.2.0`), 86 (`onnxruntime==1.24.4`).
- **Existing behaviour:** PyPI's file lists for these exact versions have a macOS arm64 wheel only. `onnxruntime` has no sdist, so `uv pip install -r requirements.txt` fails outright on macOS x64. `cryptography` would need a Rust toolchain and `loudness` a C++ build. The arm64 `onnxruntime` wheel is tagged `macosx_14_0`, so Apple Silicon needs macOS 14 or newer.
- **Affected OS:** macOS x64 (Blocker there); macOS arm64 below version 14.
- **Severity:** Blocker (macOS Intel only).
- **Root cause:** upstream dropped Intel Mac wheels.
- **Proposed solution:** decide whether Intel Macs are supported. If yes, a separate pin set for `sys_platform == "darwin" and platform_machine == "x86_64"` with the last versions that ship x86_64 wheels, tested against pipecat 1.12. If no, say "Apple Silicon, macOS 14+" in the docs and make setup fail with that sentence.
- **Required dependencies:** none.
- **Testing needed:** `uv pip compile --python-platform x86_64-apple-darwin` and `aarch64-apple-darwin` can run on Windows as a resolution check.
- **Verification status:** wheel lists verified against PyPI on 10 December 2026. Install not run on a Mac.

### PY-06 (High) The voice brain's own screen tools exist on Windows only

- **File and lines:** `jarvis-voice/jarvis_voice/config.py:605-608`; `hands.py:216-270, 287`; `desktop.py:165-270`; `uia.py:379-585`.
- **Existing behaviour:** `uses_screen` is false unless `os.name == "nt"`, so the `mcp__computer__*` tools are not offered and the prompt section is left out (`config.py:1428, 1526, 1641`; `pipeline.py:413`). It degrades cleanly: the brain is never told it has hands. The README lists this as "not available".
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** High (a headline feature is absent, with no crash).
- **Root cause:** `hands.py` is `SendInput` + PIL `ImageGrab` + Win32 monitor maths.
- **Proposed solution:** split `hands.py` into the platform adapter and share its backends with the sidecar (PY-01, PY-02). Change the gate to "a backend is available".
- **Required dependencies:** as PY-01 / PY-02; macOS: `pyobjc-framework-Quartz`.
- **Testing needed:** `tests/test_screens.py` and `test_eyes.py` already use fakes; extend to a fake POSIX backend on Windows.
- **Verification status:** Not verified on Linux/macOS.

### PY-07 (High) The shell safety rules do not normalise Bash syntax

- **File and lines:** `jarvis-voice/jarvis_voice/safety.py:597-622` (`_views`), `:474` (`_BASH_VAR`), `:487` (`_ASSIGNED`).
- **Existing behaviour:** a Bash command is reviewed against the POSIX deny list, but the deobfuscation is PowerShell-shaped. Run on Windows with `safety._views(cmd, True).norm`:

  | Command | Normalised text | Problem |
  |---|---|---|
  | `d=/etc; rm -rf $d` | unchanged | `_ASSIGNED` only knows `$x = '...'`; the target is never resolved |
  | `X=$(echo /etc); rm -rf $X` | unchanged | command substitution not followed |
  | `export T=~/Documents && rm -rf $T` | `~` expanded, `$t` not | same |
  | `rm -rf ${HOME:-/x}/Documents` | `"<home>:-/x"}/documents` | `${VAR:-default}` is mangled into a non-path |
  | `r\m -rf /` | unchanged | backslash escape not removed, so `_DELETE` does not match `rm` |
  | `$'\x72\x6d' -rf /home` | unchanged | ANSI-C quoting not decoded |

  The PowerShell twin (`$p = 'C:\Users\me'; Remove-Item $p`) is caught by design (`:612-615`). Backtick removal (`:600`) also eats Bash command-substitution backticks.
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** High (the "last wall" against prompt injection is thinner under Bash than under PowerShell).
- **Root cause:** `_views` was written for PowerShell; only `$NAME` environment expansion was added for Bash.
- **Proposed solution:** a Bash branch in `_views`: tokenise with `shlex` (posix mode) per statement; substitute `NAME=value` and `export NAME=value`; resolve `${VAR}`, `${VAR:-x}`, `${VAR:=x}`; strip backslash escapes outside single quotes; decode `$'...'`; treat a delete or write whose target still contains `$(`, a backtick or an unresolved `$VAR` as "redo: write the full path" (the pattern `review_memory_delete` already uses). Skip backtick removal when `bash` is true.
- **Required dependencies:** none (stdlib).
- **Testing needed:** all of it runs on Windows: the normaliser is pure string work, and `tests/test_safety_posix.py` can grow table tests that patch `IS_WINDOWS` / `IS_LINUX`.
- **Verification status:** normalisation gaps verified on Windows. The final allow / deny verdict on Linux is not verified.

### PY-08 (Medium) The Jarvis data-folder rule finds the folder through `%APPDATA%`

- **File and lines:** `jarvis-voice/jarvis_voice/safety.py:1113-1145`, `:1165-1180`; `:74` and `:185`.
- **Existing behaviour:** `jarvis_data_roots()` adds `%APPDATA%\Jarvis` and `%APPDATA%\axe`, then the parent of `JARVIS_VOICE_AGENT_HOME` when its last part is `voice-beta-agent`. Electron always sets that variable (`voice-beta-manager.js:356`), so on Linux the profile (`~/.config/jarvis`) is protected by the second route and the file-name list works anywhere. Not covered off Windows: the engine run without that variable (tests, a dev run); a legacy or second profile folder; `${XDG_CONFIG_HOME:-$HOME/.config}/jarvis/settings.json`, which the normaliser mangles (PY-07).
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** Medium.
- **Root cause:** the rule was written from the Windows path.
- **Proposed solution:** have Electron pass the profile path explicitly (`JARVIS_PROFILE_DIR` = `app.getPath('userData')`) and add fixed fallbacks per OS: `$XDG_CONFIG_HOME/jarvis` or `~/.config/jarvis` (Linux), `~/Library/Application Support/Jarvis` (macOS), in both name cases.
- **Required dependencies:** none.
- **Testing needed:** table tests on Windows with patched environment and `IS_WINDOWS`.
- **Verification status:** read from code. Not verified on Linux/macOS.

### PY-09 (Medium) Text typed on the screen is reviewed as PowerShell on every OS

- **File and lines:** `jarvis-voice/jarvis_voice/safety.py:1552-1558`.
- **Existing behaviour:** typed text gets the deny list but not the Bash-only parts: `$SECRET_NAME` environment reads (`:1091-1092`) and `$VAR` path expansion (`:610-611`) are skipped unless the text contains `bash` / `sh` / `zsh`.
- **Affected OS:** Linux, macOS, once screen typing exists there (PY-06); the sidecar does not use this path.
- **Severity:** Medium.
- **Root cause:** written when the only terminal was PowerShell.
- **Proposed solution:** `bash=not IS_WINDOWS`, or review both ways and deny if either denies.
- **Required dependencies:** none.
- **Testing needed:** unit test on Windows.
- **Verification status:** read from code.

### PY-10 (High) Agent S3's Linux `open` and `switch_applications` assume Ubuntu GNOME on X11

- **File and lines:** dependency `gui_agents/s3/agents/grounding.py:30-46, 378-410` (gui-agents 0.3.2), reached from `jarvis-computer/runner.py:718-737`; allow-listed in `action_guard.py:131-132`.
- **Existing behaviour:** on `platform == "linux"`, `open` presses the Super key, types the name and presses Enter; `switch_applications` runs `wmctrl -lx` / `wmctrl -ia`. Super opens a launcher on GNOME and KDE only. `wmctrl` is not installed by default on Arch and lists only XWayland windows on Wayland.
- **Affected OS:** Linux X11 (tiling window managers), Linux Wayland (all).
- **Severity:** High.
- **Root cause:** Agent S was built for the OSWorld Ubuntu image.
- **Proposed solution:** override both actions in `uia.make_aci_class`: `open` through the `.desktop` lookup already in `jarvis_voice/lean.py:921-1043` (move it to a shared module); `switch_applications` through the window adapter (X11: EWMH via python-xlib; GNOME / KDE Wayland: no general activation API, so fall back to the launcher).
- **Required dependencies:** none new for `open`.
- **Testing needed:** `tests/test_lean_open_linux.py` style fakes run on Windows.
- **Verification status:** read from the installed package. Not verified on Linux/macOS.

### PY-11 (Medium) Non-ASCII typing needs a clipboard tool that Arch may not have

- **File and lines:** `jarvis-computer/requirements.txt:11-17`; `runner.py:1199`; `uia.py:834`; pyperclip `__init__.py:523-545`.
- **Existing behaviour:** pyperclip uses `wl-copy` / `wl-paste` when `WAYLAND_DISPLAY` is set and both exist, else `xclip` / `xsel` under `DISPLAY`, else it raises. Agent S's `type` for Unicode text (Bangla included) then fails. Its own fallback is generated `sudo apt-get install xclip xsel` code (`grounding.py:432-434`), which the AST allow-list should refuse.
- **Affected OS:** Linux X11 (needs `xclip` or `xsel`), Linux Wayland (needs `wl-clipboard`). macOS uses `pbcopy`, always present.
- **Severity:** Medium.
- **Root cause:** an undeclared system tool.
- **Proposed solution:** check at sidecar start and report the missing package by name; list `wl-clipboard` and `xclip` as dependencies of the future Arch package.
- **Required dependencies:** `wl-clipboard`, `xclip` or `xsel`.
- **Testing needed:** fake `shutil.which` on Windows.
- **Verification status:** read from the installed pyperclip. Not verified on Linux/macOS.

### PY-12 (Medium) The X11 screenshot fallback needs `scrot` or `gnome-screenshot`

- **File and lines:** `jarvis-computer/runner.py:153-157`; pyscreeze `__init__.py:596-623`.
- **Existing behaviour:** when the portal helper fails on X11, `pyautogui.screenshot()` runs pyscreeze, which uses Pillow's `ImageGrab` only if `gnome-screenshot` exists, else `scrot`, else raises. A bare i3 or XFCE session on Arch with neither tool has no screenshots.
- **Affected OS:** Linux X11.
- **Severity:** Medium.
- **Root cause:** pyscreeze's tool lookup.
- **Proposed solution:** call `PIL.ImageGrab.grab(xdisplay=...)` directly (Pillow's Linux wheel carries XCB) or use `mss` (pure Python, one wheel for all OSes).
- **Required dependencies:** none (Pillow is already there) or `mss`.
- **Testing needed:** Not stated in the audit.
- **Verification status:** read from the installed pyscreeze. Not verified on Linux.

### PY-13 (High) Private windows are not blacked out of screenshots off Windows

- **File and lines:** `jarvis-computer/desktop_layout.py:245-248` (`private_windows()` returns `[]` when not Windows), `:272-287`; `runner.py:744-751`.
- **Existing behaviour:** on Windows, private-browsing and password-manager windows are painted black before the picture goes to the planner model. On Linux and macOS the full picture is sent.
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** High (a privacy guard silently missing).
- **Root cause:** the window list is Win32 only.
- **Proposed solution:** feed `desktop_layout.blank()` from the window adapter: X11 EWMH (`_NET_CLIENT_LIST`, geometry); macOS `CGWindowListCopyWindowInfo`; Wayland has no global window geometry (AT-SPI extents are not screen positions there), so refuse to start a task while a private window is focused, or capture per window through ScreenCast.
- **Required dependencies:** python-xlib (already installed on Linux), pyobjc Quartz.
- **Testing needed:** `tests/test_desktop_layout.py` already tests `blank()` and `is_private()` with plain rectangles.
- **Verification status:** read from code.

### PY-14 (Medium) No Esc-to-stop and no HUD off Windows

- **File and lines:** `jarvis-computer/esc_guard.py:173-176`; `overlay_hud.py:105-107`; `jarvis_overlay.py:296-340`; `electron/services/computer-runtime.js:148`.
- **Existing behaviour:** `EscGuard.arm()` returns False, the HUD process is never started, the cursor is not swapped. Stopping works from the app window and by throwing the pointer into a corner (pyautogui's default four corners of the X screen, which with two monitors may be unreachable). `overlay_hud.py` calls `ctypes.WinDLL` at import, unguarded, so importing it off Windows crashes; it is not started there today.
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** Medium.
- **Root cause:** `WH_KEYBOARD_LL` hook and layered Win32 windows.
- **Proposed solution:** Esc: X11 `XRecord` / XInput2 raw events (synthetic events carry a flag); Wayland `org.freedesktop.portal.GlobalShortcuts` (GNOME, KDE, Hyprland) with a non-Esc shortcut, since injected and real keys cannot be told apart there; macOS `CGEventTap` (injected events carry a source PID). HUD: draw it in an Electron window instead of Win32.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** read from code.

### PY-15 (Medium) Coordinates on scaled or multi-monitor desktops are unproven off Windows

- **File and lines:** `jarvis-computer/runner.py:676-687`, `:942-964`, `:817-827`.
- **Existing behaviour:** off Windows the desktop size is `pyautogui.size()` and the origin is `(0, 0)`; the screenshot is resized to a size derived from that. This holds when the picture covers exactly the same area with the same aspect ratio. Unknown cases: Wayland fractional scaling, monitors of mixed scale, macOS Retina (points against pixels), macOS secondary displays (pyautogui covers the main display only).
- **Affected OS:** Linux Wayland, macOS; Linux X11 with mixed DPI.
- **Severity:** Medium.
- **Root cause:** `read_screens()` is real on Windows only.
- **Proposed solution:** make `read_screens()` real on each OS (X11 RandR; the ScreenCast stream's `position` / `size` / `logical_size`; macOS `CGGetActiveDisplayList` + `CGDisplayBounds`), then reuse the existing origin and scale maths.
- **Required dependencies:** Not stated in the audit.
- **Testing needed:** the pure maths in `desktop_layout.py` is already unit-tested; add fixture layouts. Real hardware for the rest.
- **Verification status:** Not verified on Linux/macOS.

### PY-16 (Medium) `TESSDATA_PREFIX` is set to the executable's folder

- **File and lines:** `jarvis-computer/runner.py:262-268`; path picked in `electron/services/computer-runtime.js:95-99`.
- **Existing behaviour:** `os.environ.setdefault("TESSDATA_PREFIX", dirname(TESSERACT) + "/tessdata")`. With `/usr/bin/tesseract` that is `/usr/bin/tessdata`, which does not exist (Arch: `/usr/share/tessdata`; Homebrew: `/opt/homebrew/share/tessdata`). Tesseract then cannot load `eng.traineddata` and Agent S's text-span actions fail. A user-set variable wins because of `setdefault`.
- **Affected OS:** Linux, macOS.
- **Severity:** Medium.
- **Root cause:** the Windows layout (data next to the exe) assumed everywhere.
- **Proposed solution:** set it only on Windows, or only when that folder exists.
- **Required dependencies:** `tesseract`, `tesseract-data-eng` on Arch (PKG-14).
- **Testing needed:** unit test on Windows with a temp folder.
- **Verification status:** read from code. Not verified on Linux/macOS.

### PY-17 (High on macOS, Low on Linux) Wake word: no microphone path on macOS without a compiler; default device only

- **File and lines:** `wake_word_bg.py:420-436`, `:448-520`; `tools/setup-runtimes.js:113-131`.
- **Existing behaviour:** PyAudio (PortAudio) is the first choice. PyPI has Windows wheels and an sdist only, so off Windows it compiles against PortAudio headers (Arch: `portaudio`; macOS: `brew install portaudio`). Linux has a fallback that pipes raw audio from `pw-record`, `parecord` or `arecord`. macOS has none: without PyAudio the wake word reports "pyaudio is not available". The system default input is always used; there is no device choice. On macOS the microphone permission prompt belongs to the app that started the Python process.
- **Affected OS:** macOS (High); Linux works (default device only).
- **Severity:** High (macOS), Low (Linux). Counted as High in the totals.
- **Root cause:** PyAudio has no prebuilt wheel off Windows, and the pipe fallback is Linux only.
- **Proposed solution:** replace PyAudio with `sounddevice`: its macOS (arm64 and x64) and Windows wheels bundle PortAudio; on Linux it loads the system `libportaudio` and the pipe fallback stays. Add `--device` and pass the device chosen in the app.
- **Required dependencies:** `sounddevice` (checked on PyPI: macOS arm64, macOS x64, Windows, and a pure wheel for Linux).
- **Testing needed:** `tests/test_wake_kws.py` already fakes the microphone; real microphones per OS.
- **Verification status:** Not verified on Linux/macOS.

### PY-18 (Medium) "Is the user busy" signals are empty off Windows

- **File and lines:** `jarvis-voice/jarvis_voice/floor.py:211-327` (Windows), `:328-331` (else: empty `Signals`).
- **Existing behaviour:** foreground app and title, apps using the microphone (registry `CapabilityAccessManager`) and "a video or call keeps the display awake" (`CallNtPowerInformation`) are read on Windows only. Elsewhere Jarvis cannot tell that the user is in a call. It degrades with no error.
- **Affected OS:** Linux, macOS.
- **Severity:** Medium.
- **Root cause:** Win32-only readers.
- **Proposed solution:** Linux: foreground from the AT-SPI helper; microphone use from PipeWire (`pw-dump`: `Stream/Input/Audio` nodes) or `pactl list source-outputs`; display inhibit from `org.freedesktop.ScreenSaver` / `org.gnome.SessionManager` inhibitors. macOS: `NSWorkspace.frontmostApplication`, `pmset -g assertions`, CoreAudio `kAudioDevicePropertyDeviceIsRunningSomewhere`.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** read from code.

### PY-19 (High) The accessibility tree is UI Automation only

- **File and lines:** `jarvis-computer/uia.py:201-342` (pywinauto, `ctypes.windll` at `:325`); `jarvis-voice/jarvis_voice/uia.py:379-585`.
- **Existing behaviour:** off Windows `foreground_root()` raises inside its `try` and returns None, so every snapshot is "no foreground window". The planner gets no element list, `click_element` / `type_into` / `select_element` are never usable, and the "refuse password fields" rule has nothing to check.
- **Affected OS:** Linux, macOS.
- **Severity:** High (accuracy and one safety rule), with no crash.
- **Root cause:** only a UIA node class exists.
- **Proposed solution:** the `UiaNode` wrapper is already an interface (name, role, rectangle, patterns). Add an AT-SPI2 node for Linux (`gi.repository.Atspi` through the system-Python helper pattern, or `dbus-fast` straight to the a11y bus) and an AX node for macOS (`ApplicationServices.AXUIElement*` via pyobjc). Password fields: AT-SPI role `password text`; macOS subrole `AXSecureTextField`. On Wayland AT-SPI gives no screen coordinates, so use element actions (`do_action`, `set_text_contents`) instead of clicking at a point.
- **Required dependencies:** Linux: `at-spi2-core`, `python-gobject` (system); macOS: `pyobjc-framework-ApplicationServices`, Accessibility permission.
- **Testing needed:** `tests/test_uia.py` (531 lines) runs on fake nodes and can cover new node classes on Windows.
- **Verification status:** read from code.

### PY-20 (Low) Lean `open` on macOS always says "Opened"

- **File and lines:** `jarvis-voice/jarvis_voice/lean.py:1034-1036`.
- **Existing behaviour:** `open -a <name>` is started detached with output discarded and the tool returns success at once; a missing app is reported as opened. Linux looks the app up first and is honest. The tool description's example is "Notepad" (`:870`).
- **Affected OS:** macOS.
- **Severity:** Low.
- **Root cause:** the result of `open -a` is never read (fake success).
- **Proposed solution:** run `open -a` with `subprocess.run(..., timeout=5)` and check the exit code.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** read from code.

### PY-21 (Low) User folders are assumed to be `~/Desktop`, `~/Documents`, `~/Downloads`

- **File and lines:** `jarvis-voice/jarvis_voice/config.py:1260-1263, 1327-1328`; `documents.py:97`; `research.py:90-91`; `tasks/store.py:62-69`.
- **Existing behaviour:** off Windows `_known_folder` returns the English fallback. On a localised or customised Linux desktop (`xdg-user-dirs`: `~/Dokumente`, or Desktop disabled) the brain is told wrong paths and `Jarvis Data` creates a new `~/Documents`.
- **Affected OS:** Linux. macOS folder names are fixed on disk.
- **Severity:** Low.
- **Root cause:** only `SHGetKnownFolderPath` is real.
- **Proposed solution:** read `${XDG_CONFIG_HOME:-~/.config}/user-dirs.dirs` (plain `KEY="$HOME/..."` lines), fall back to the current values.
- **Required dependencies / testing needed:** Not stated in the finding (the parser is listed as testable on Windows).
- **Verification status:** read from code.

### PY-22 (Medium) "Long command" detection and `sudo`

- **File and lines:** `jarvis-voice/jarvis_voice/safety.py:1365-1376`.
- **Existing behaviour:** the list that sends long commands to the background knows winget, choco, scoop, pip, npm, git clone, robocopy and similar. It has no `pacman`, `yay`, `paru`, `apt`, `dnf`, `brew`, `flatpak`, `rsync`, `cp -r`, `make`. Those run in the foreground and the voice is silent meanwhile. The Bash tool has no terminal, so `sudo` cannot ask for a password; the prompt does not say so.
- **Affected OS:** Linux, macOS.
- **Severity:** Medium.
- **Root cause:** a Windows-only tool list.
- **Proposed solution:** add the POSIX package managers and copy tools; add one line to the POSIX prompt (`hostos._REWRITES_POSIX`) about `sudo` and `pkexec`.
- **Required dependencies:** none.
- **Testing needed:** unit tests on Windows.
- **Verification status:** read from code.

### PY-23 (Low) Undo and "save without overwriting" details

- **File and lines:** `jarvis-voice/jarvis_voice/undo.py:64-73, 128-175`; `documents.py:565-571`.
- **Existing behaviour:** (a) undo snapshots work for simple `rm`, `mv`, `cp` with absolute paths; `rm -r` and relative paths are not snapshotted, the same as `-Recurse` on Windows. (b) Without `JARVIS_VOICE_AGENT_HOME` the undo store falls back to `~/Jarvis/undo`, a visible folder in the home directory. (c) `_claim` uses `os.link`, which fails on file systems without hard links (exFAT or FAT USB drives, some network mounts), so saving a new Word / Excel / PowerPoint file there fails.
- **Affected OS:** Linux, macOS.
- **Severity:** Low.
- **Root cause:** POSIX details not covered by the port.
- **Proposed solution:** (b) `$XDG_STATE_HOME/jarvis/undo` or `~/Library/Application Support/Jarvis/undo`; (c) on `OSError` fall back to `os.open(final, O_CREAT | O_EXCL)` and copy.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** read from code.

### PY-24 (Low) The computer runtime is unpinned and defined in two places

- **File and lines:** `tools/setup-runtimes.js:98-106` against `jarvis-computer/requirements.txt:6-22`.
- **Existing behaviour:** version ranges, written twice. The Windows venv has pillow 13.0.0, openai 2.54.0, httpx 0.29.0; a Linux build next month can get others.
- **Affected OS:** all.
- **Severity:** Low.
- **Root cause:** two hand-kept lists (also `BL-04` in `docs/history/PRODUCTION_READINESS.md`).
- **Proposed solution:** one compiled lock per platform (`uv pip compile --python-platform linux|macos|windows`), installed with `--no-deps` like the voice runtime.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** verified from the installed dist-info and both files.

### PY-25 (Low) The engine's parent watch treats "not allowed to signal" as "parent gone"

- **File and lines:** `jarvis-voice/server.py:142-146`.
- **Existing behaviour:** `os.kill(pid, 0)` raising `PermissionError` returns False and the engine exits. `wake_word_bg.py:80-83` handles the same case correctly. This only bites when the parent runs as another user.
- **Affected OS:** Linux, macOS.
- **Severity:** Low.
- **Root cause:** a missing exception branch.
- **Proposed solution:** copy the `PermissionError` branch.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** read from code.

### PY-26 (High) Tests: what Linux and macOS would skip, fail or never run

- **File and lines:** `jarvis-voice/tests/`, `jarvis-computer/tests/`, `.github/workflows/ci.yml:91-93`.
- **Existing behaviour:**
  - Skipped off Windows by decorator: `tests/test_safety.py:82, 91, 249, 271`.
  - Run only on POSIX: `tests/test_safety_posix.py:71` (whole class) and `:107`; `tests/test_hostos.py:49`; `tests/test_lean_open_linux.py:59, 64, 77`. On macOS the three Linux-launcher tests and `test_safety_posix.py:107` skip, so macOS has almost no platform test of its own.
  - Unguarded tests written in Windows terms (they should pass anywhere, but only a run can prove it): `tests/test_sa_fixes.py:73-126, 276-279` (newer than the Linux port), `tests/test_approval.py:57-92`, `tests/test_undo.py`, the rest of `tests/test_safety.py`, `tests/test_lean.py:333`, `tests/test_capabilities.py:100`.
  - Computer tests: `test_runner_e1.py:21` and `test_desktop_layout.py:84` import `runner`, which imports pyautogui, which needs a display on Linux. CI wraps them in `xvfb-run` with `continue-on-error: true`, so a red result is hidden. `test_pointer_hud.py:51` and `test_desktop_layout.py:158` skip off Windows. `test_action_guard.py:294` sets `aci.platform = "windows"`, so the Linux `open` / `switch_applications` paths (PY-10) are never tested.
  - Never imported by any test: `linux_windows.py`, `portal_screenshot.py`.
  - macOS: no CI job.
- **Affected OS:** Linux, macOS.
- **Severity:** High (the safety rules for Bash and macOS have thin or no coverage, and the Linux computer suite cannot fail CI).
- **Root cause:** tests gated by the real OS instead of an injected one.
- **Proposed solution:** make the POSIX safety tests table-driven with `IS_WINDOWS` / `IS_LINUX` patched so they also run on Windows; add a macOS CI job for the voice tests; remove `continue-on-error` once the xvfb run is green.
- **Required dependencies:** none.
- **Testing needed:** this finding is about testing.
- **Verification status:** read from code and CI config. No CI results were available.

### PY-27 (Medium) The AT-SPI window helper has desktop preconditions

- **File and lines:** `jarvis-computer/linux_windows.py:24-58`; used by `electron/services/linux-desktop.js:57` and `awareness-manager.js:359-367`.
- **Existing behaviour:** needs system Python with PyGObject and the Atspi typelib (`at-spi2-core`), and the accessibility bus. Qt, Electron and Chromium apps expose nothing unless accessibility is switched on for them. On Wayland `get_extents(SCREEN)` is not a real screen position. `SHELL_APPS` names GNOME and Plasma shells only.
- **Affected OS:** Linux.
- **Severity:** Medium (it fails with a JSON error, not a crash).
- **Root cause:** AT-SPI is the only window source.
- **Proposed solution:** prefer compositor-native sources where they exist (`hyprctl -j activewindow` / `clients`, `swaymsg -t get_tree`, KWin scripting over D-Bus, X11 `_NET_ACTIVE_WINDOW`), keep AT-SPI as the general fallback.
- **Required dependencies:** `python-gobject`, `at-spi2-core`.
- **Testing needed:** Not stated in PY-27 (EL-09 lists parser fixtures).
- **Verification status:** read from code. Not verified on Linux.

### PY-28 (Low) Prompt localisation is five literal string replacements

- **File and lines:** `jarvis-voice/jarvis_voice/hostos.py:53-74`; sources `agent_prompt.md:3-5`, `work_prompt.md:3-7`, `config.py:1398`, `agent.py:1698`.
- **Existing behaviour:** off Windows `localize()` replaces five exact sentences. If someone rewords a prompt file, `str.replace` silently does nothing and the Linux brain is told to use PowerShell. `tests/test_hostos.py:50` guards this but is skipped on Windows, where the prompts are edited. No other Windows-only wording was found in `prompt.md`, `lean_prompt.md`, `agents/*.md`, the character files or `settings.toml` comments that reach the model.
- **Affected OS:** Linux, macOS.
- **Severity:** Low.
- **Root cause:** rewriting by literal match instead of placeholders.
- **Proposed solution:** placeholders in the prompt files (`{shell}`, `{os}`, `{open_hint}`) filled on every OS, and let the test call `localize(text, windows=False)` so it runs on Windows too.
- **Required dependencies:** none.
- **Testing needed:** the test above, on Windows.
- **Verification status:** read from code.

### Reference: wheel availability for Python 3.11 (from the Python audit)

Method: installed `*.dist-info/WHEEL` tags on the audit machine, then PyPI's file list for the exact pinned version, queried 10 December 2026. Linux arm64 was not checked.

| Package group | Linux x64 | macOS arm64 | macOS x64 |
|---|---|---|---|
| Voice runtime, compiled packages (aiohttp, av, cffi, claude-agent-sdk, grpcio, lxml, numpy, pillow, pydantic-core, sherpa-onnx, soundfile, soxr and the rest) | all present (lowest glibc tag 2.17 to 2.28) | all present | all present except the three below |
| `cryptography` 50.0.2 | yes | yes | **no** (sdist needs Rust) |
| `loudness` 0.2.0 | yes | yes | **no** (numpy fallback exists if import fails, but the install step fails first unless built) |
| `onnxruntime` 1.24.4 | yes (glibc 2.27+) | yes (macOS 14+) | **no, and no sdist** |
| Voice runtime, pure-Python packages | install everywhere | install everywhere | install everywhere |
| Computer runtime (`gui-agents` 0.3.2, pyautogui 0.9.54 and its helpers) | pure or sdist-only pure builds; pulls `python3-Xlib` | pulls `pyobjc-core` + `pyobjc-framework-Quartz` (wheels) | same |
| Wake runtime: PyAudio 0.2.14 | sdist only (compiles against PortAudio) | sdist only | sdist only |

Windows-only by marker: `pywin32`, `pywinauto`, `comtypes`. `claude-agent-sdk` 0.2.178 carries the Claude CLI binary per OS; it has no musl wheel.

## 5. Findings: packaging, native modules, CI, renderer, docs

Scope: `package.json`, `electron-builder.yml`, `build/`, `tools/`, `node_modules` as installed, `.github/workflows/ci.yml`, `src/renderer`, `docs/`. "Blocker" here means a packaged build cannot be produced or cannot start its engines on that OS; running from source on Linux is not blocked by anything in this area.

### PKG-01 (Blocker, packaging) Only a Windows build command and target exist

- **File and lines:** `package.json:20`, `electron-builder.yml:54-68`.
- **Existing behaviour:** the only build command and the only target are Windows NSIS x64.
- **Affected OS:** Linux X11, Linux Wayland, macOS.
- **Severity:** Blocker (packaging).
- **Root cause:** no `linux` / `mac` configuration and a hard-coded `--win nsis`.
- **Proposed solution:** per-OS scripts (`dist:win`, `dist:linux`, `dist:mac`) that run `electron-builder --linux AppImage deb rpm pacman` and `--mac dmg` on their own OS. electron-builder 26.18 has all of these targets. Do not cross-build (PKG-04).
- **Required dependencies:** on the Linux builder `rpm` (for rpm) and `libarchive` / `bsdtar` (for pacman); `fpm` is fetched by electron-builder; on macOS Xcode command-line tools and a Developer ID for signing.
- **Testing needed:** build each target in CI, install in a clean container or VM, start, run the smoke probe.
- **Verification status:** not built anywhere.

### PKG-02 (Blocker, packaging) `tools/prepare-dist.js` is Windows-only

- **File and lines:** `tools/prepare-dist.js:17-25`.
- **Existing behaviour:** checks for `python.exe`, mirrors with `robocopy`, checks the staged `python.exe`. It exits 1 on Linux.
- **Affected OS:** Linux, macOS.
- **Severity:** Blocker (packaging).
- **Root cause:** Windows file names and a Windows copy tool.
- **Proposed solution:** `fs.cpSync(src, dest, { recursive: true, dereference: true, filter })` on all OS (robocopy may stay on Windows for speed); check `python.exe` on Windows and `bin/python3` elsewhere, the test `tools/setup-runtimes.js:70` already uses. Keep symlinks inside the Python tree intact on POSIX (`verbatimSymlinks`), since python-build-standalone has `bin/python3 → python3.11`.
- **Required dependencies:** none.
- **Testing needed:** unit test with a fake tree on Windows; real run on Linux and macOS.
- **Verification status:** by code reading.

### PKG-03 (Blocker, packaged Linux and macOS) The Python launch needs a writable install folder

- **File and lines:** `electron/services/python-runtime.js:70-91, 123-148`.
- **Existing behaviour:** every start compares `pyvenv.cfg`'s `home` with the bundled interpreter folder and rewrites the file when it differs. When the write fails, Windows starts the base interpreter with `__PYVENV_LAUNCHER__`; on other systems `base` is null (`:132`) and the function returns a "pyvenv.cfg is stale and the install folder is read-only" problem (`:142`).
- **Affected OS:** any packaged Linux build (AppImage: read-only squashfs mounted at a fresh `/tmp/.mount_*` path each start, so `home` is always stale; deb / rpm / pacman: root-owned `/opt/Jarvis`), and macOS (writing inside a signed `.app` breaks its signature; `/Applications` may be read-only for the user).
- **Severity:** Blocker.
- **Root cause:** the write-or-fallback logic has a fallback on Windows only. Second cause, not verified on Linux: a `uv venv` on POSIX has `venv/bin/python` as a symlink to the interpreter's absolute path on the build machine, and its console scripts carry absolute shebangs.
- **Proposed solution:** never write into the install folder and never depend on a venv's absolute paths. Start the bundled interpreter itself (`<resources>/python-runtime/python/bin/python3`) and give it the packages through either (a) `uv pip install --target <runtime>/site-packages` passed in `PYTHONPATH`, with `-s` and `PYTHONNOUSERSITE=1`; or (b) a tiny venv created on first run under `app.getPath('userData')/runtimes/<name>` holding only `pyvenv.cfg`, a `bin/python` link and a `.pth` file pointing at the read-only bundled site-packages. Option (a) has fewer moving parts; `.pth`-dependent packages need checking.
- **Required dependencies:** none new. python-build-standalone is relocatable by design.
- **Testing needed:** contract test of the launch plan with a fake filesystem on Windows; real test: AppImage on Arch, deb on Ubuntu, dmg on macOS, with the install folder read-only.
- **Verification status:** by code reading. Not verified on Linux/macOS. Same defect as EL-02 and PY-03.

### PKG-04 (Blocker, packaging) The bundled runtimes are Windows binaries

- **File and lines:** `electron-builder.yml:31-53`; built content under `voice-runtime/`, `computer-runtime/`, `wake-runtime/`, `python-runtime/`.
- **Existing behaviour:** `extraResources` copies whatever the build machine has. On the dev machine that is Windows: pywin32 and `win32comext` in two venvs, `.pyd` files in more than 40 packages, PyAudio's Windows wheel, and `claude_agent_sdk/_bundled/claude.exe`.
- **Affected OS:** Linux, macOS.
- **Severity:** Blocker (packaging).
- **Root cause:** Python wheels and the bundled Claude Code binary are per OS and per CPU.
- **Proposed solution:** build the runtimes on the target OS and CPU in CI with the existing `tools/setup-runtimes.js`, then package on the same runner. The matrix needs linux x64, linux arm64, macOS arm64, macOS x64, windows x64. The same goes for `node_modules`. The install uses `--no-deps` (`tools/setup-runtimes.js:90`), so one missing wheel fails the whole runtime.
- **Required dependencies:** runners for each target.
- **Testing needed:** a real build per target.
- **Verification status:** Windows content confirmed by listing the venvs. The packaging audit left wheel availability "not verified"; the Python audit then checked Linux x64, macOS arm64 and macOS x64 against PyPI (table above, PY-05). Linux arm64 is still unchecked. The docs say the build passed on Ubuntu x64 on 3 December; the pins have moved since.

### PKG-05 (High) Icons are too small for macOS and Linux packages

- **File and lines:** `build/` (`icon.ico`, `icon.png` at 256×256, `logo-source.webp`).
- **Existing behaviour:** no `.icns`, no 512 or 1024 px PNG, no `build/icons/` size set.
- **Affected OS:** macOS (needs `.icns` or a PNG of at least 512×512; 1024×1024 is the usual source), Linux (256 alone gives a blurry icon in launchers that ask for 512).
- **Severity:** High.
- **Root cause:** only Windows assets were made.
- **Proposed solution:** have `tools/make-logo.py` also write `build/icon.icns` (or a 1024 PNG that electron-builder converts) and `build/icons/{16,24,32,48,64,128,256,512}` PNGs from `logo-source.webp`.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** file sizes read; conversion not run.

### PKG-06 (High) ASAR integrity fuse on Linux is untested

- **File and lines:** `electron-builder.yml:14-21`.
- **Existing behaviour:** `enableEmbeddedAsarIntegrityValidation: true` and `onlyLoadAppFromAsar: true`.
- **Affected OS:** Linux.
- **Severity:** High (needs a test before any Linux release).
- **Root cause:** Electron documents ASAR integrity for macOS (hash in `Info.plist`) and Windows (hash in an exe resource) only; electron-builder embeds the hash for those two only (`app-builder-lib/out/electron/ElectronFramework.js:51-56`). What a Linux Electron 45 binary does with the fuse flipped and no embedded hash is unknown. Expected: the fuse is ignored, so there is no integrity check on Linux. That expectation is not verified.
- **Proposed solution:** set the fuse per platform if the test shows a problem; record in `docs/SYSTEM_BOUNDARIES.md` §9 that Linux has no asar integrity check.
- **Required dependencies:** none.
- **Testing needed:** build an AppImage with the current fuses and start it; then change one byte of `app.asar` and start again.
- **Verification status:** Not verified on Linux.

### PKG-07 (Medium) Three Linux identities

- **File and lines:** `electron/main.js:77, 100, 107`, `tools/install-linux-desktop.js:25-41`, `electron-builder.yml:1`.
- **Existing behaviour:** app id `com.jarvis.desktop`, desktop file `jarvis.desktop`, `StartupWMClass=jarvis`.
- **Affected OS:** Linux (Wayland most).
- **Severity:** Medium.
- **Root cause:** on Wayland the compositor matches a window to its launcher entry by app id = desktop file base name. The GlobalShortcuts portal needs "a valid portal identity"; with an unresolvable id GNOME 50.0 / 50.1 denies every bind silently. Notifications and the screenshot portal consent are keyed the same way. A packaged build's desktop file name comes from electron-builder (`linux.executableName`) and has to equal what `app.setDesktopName()` says.
- **Proposed solution:** one id for Linux, used everywhere: `linux.executableName: jarvis`, `linux.desktop.entry.StartupWMClass: jarvis`, `app.setDesktopName('jarvis.desktop')`, and the same name in the autostart entry. Keep the Windows AppUserModelID unchanged. EL-04 proposes a different string; see section 2.2.
- **Required dependencies:** none.
- **Testing needed:** on GNOME and KDE Wayland check that the dock shows the Jarvis icon, a notification shows the Jarvis name, and a global shortcut binds.
- **Verification status:** by code reading. Not verified on Linux.

### PKG-08 (Medium) Start at sign-in is off on macOS

- **File and lines:** `electron/services/launch-at-login.js:75-77`.
- **Existing behaviour:** `supported()` is true for `win32` and `linux` only. On macOS the Startup section shows "Starting with the system is not supported here" (`src/renderer/features/settings/StartupSection.tsx:40`).
- **Affected OS:** macOS.
- **Severity:** Medium.
- **Root cause:** no `darwin` branch.
- **Proposed solution:** `app.setLoginItemSettings` / `getLoginItemSettings` work on macOS 13+; add a `darwin` branch (the status fields differ: `status` instead of `executableWillLaunchAtLogin`).
- **Required dependencies:** none.
- **Testing needed:** an injected-`app` test on Windows (the class already accepts `platform`); a real Mac.
- **Verification status:** by code reading.

### PKG-09 (Medium) `screenshot-desktop` fallback needs external tools

- **File and lines:** `electron-builder.yml:9`, `electron/services/desktop-manager.js:307-335`.
- **Existing behaviour:** unpacked from the asar for its Windows helper. On Linux it is the fallback after the portal and needs `xrandr` plus ImageMagick `import` or `scrot`; on macOS it runs `screencapture`.
- **Affected OS:** Linux (extra packages, X11 only), macOS (Screen Recording permission, asked for the app that runs `screencapture`).
- **Severity:** Medium.
- **Root cause:** the module shells out to X11 tools.
- **Proposed solution:** keep it as the X11 fallback and declare `imagemagick` or `scrot` as optional dependencies; on macOS prefer `desktopCapturer` so the permission is asked for Jarvis itself.
- **Required dependencies:** `xorg-xrandr`, `imagemagick` or `scrot`.
- **Testing needed:** Not stated in the audit.
- **Verification status:** by code reading.

### PKG-10 (Low) Unused and Windows-flavoured dependencies

- **File and lines:** `package.json:27-34, 38, 41`, `pnpm-workspace.yaml`.
- **Existing behaviour:** `pnpm.onlyBuiltDependencies` names `bytenode` (not installed, not in the lockfile) and `electron-winstaller`; `electron-updater` and `open` are production dependencies with no `require` in `electron/`.
- **Affected OS:** none functionally; install weight on every OS.
- **Severity:** Low.
- **Root cause:** leftovers.
- **Proposed solution:** remove when `package.json` is next edited by its owner.
- **Required dependencies / testing needed:** none.
- **Verification status:** grep of `electron/`, `tools/`, `tests/node/`.

### PKG-11 (Medium) Line endings and file modes

- **File and lines:** repository settings (no `.gitattributes`).
- **Existing behaviour:** `core.autocrlf=true` on the dev machine; 275 tracked files are LF in the index and CRLF in the working tree; no file is tracked with mode 100755.
- **Affected OS:** Linux and macOS packages if they are ever built from a Windows checkout: a `PKGBUILD`, a `.desktop` file, a shell wrapper or a Python file with a shebang would carry CRLF.
- **Severity:** Medium.
- **Root cause:** Windows-only history.
- **Proposed solution:** add `.gitattributes` (`* text=auto`, `*.sh *.desktop PKGBUILD *.py eol=lf`); build Linux and macOS packages only on those systems; set executable bits in the package step (`chmod 755` on the Python interpreters, the Claude CLI binary and any wrapper). Linux permission points: `chrome-sandbox` must be root-owned with mode 4755 in deb / rpm / pacman installs; an AppImage relies on unprivileged user namespaces, which Ubuntu 24.04+ restricts with AppArmor. Arch allows them by default.
- **Required dependencies:** none.
- **Testing needed:** Not stated in the audit.
- **Verification status:** git state read; packaging behaviour not verified.

### PKG-12 (Medium, Blocker for a macOS release) macOS packaging requirements are absent

- **File and lines:** nothing in the repo yet (`electron-builder.yml` has no `mac:` block).
- **Existing behaviour:** none.
- **Affected OS:** macOS.
- **Severity:** Medium (becomes Blocker for a macOS release).
- **Root cause:** macOS was never a target.
- **Proposed solution:** `mac.extendInfo`: `NSMicrophoneUsageDescription`, `NSCameraUsageDescription`, `NSAudioCaptureUsageDescription` (Electron 39+ requires it for `desktopCapturer`; without it the audio track is created already ended and no error reaches JavaScript), `NSAppleEventsUsageDescription`. Hardened runtime entitlements: `com.apple.security.cs.allow-jit`, `device.audio-input`, `device.camera`, `automation.apple-events`, and either sign every Mach-O under `Resources/` (the Python interpreter, every `.so` / `.dylib`, the Claude CLI binary) or add `cs.disable-library-validation`. Notarization rejects unsigned binaries inside the bundle. macOS 13 Ventura is the minimum (Electron 44 removed macOS 12). Unsigned builds: the Keychain re-prompts on every update.
- **Required dependencies:** an Apple Developer ID.
- **Testing needed:** a real Mac.
- **Verification status:** from Electron docs; nothing built.

### PKG-14 (Medium) Linux system dependencies are declared nowhere

- **File and lines:** `electron/services/linux-desktop.js:18, 29-46`; `tools/setup-runtimes.js:123-125`; `electron/services/media-browser.js:169, 307`; `computer-runtime.js:95-99`.
- **Existing behaviour:** required at run time by code: `/usr/bin/python3` with PyGObject; an `xdg-desktop-portal` backend with the Screenshot interface; `at-spi2-core` with accessibility switched on; `libx11`, `libxtst` (robotjs); a secret service for safeStorage; one of `pw-record` / `parecord` / `arecord` for the wake word. Optional: `playerctl`, `tesseract`, `imagemagick` or `scrot`, `portaudio`.
- **Affected OS:** Linux.
- **Severity:** Medium.
- **Root cause:** no package exists to declare them, and the app does not probe for them.
- **Proposed solution:** put these in `deb.depends` / `rpm.depends` / `pacman.depends` and `optdepends`, and have the app probe each one at start and report it through the capability service instead of failing inside a feature.
- **Required dependencies (Arch names):** `python-gobject`, `xdg-desktop-portal` plus `xdg-desktop-portal-gnome` / `-kde` / `-hyprland` / `-wlr`, `at-spi2-core`, `libx11`, `libxtst`, `libsecret`, `gnome-keyring` or `kwallet`, `pipewire-pulse` or `pipewire`, `playerctl`, `tesseract`, `tesseract-data-eng`.
- **Testing needed:** Not stated in the audit.
- **Verification status:** by code reading.

### NAT-01 (High) robotjs is X11-only and is predicted to crash the main process with no X display

- **File and lines:** `node_modules/@jitsi/robotjs/src/xdisplay.c` (`XGetMainDisplay`); callers `electron/services/desktop-manager.js:29-39, 418-563`, `electron/services/gesture-control.js:34-37, 133-140`, `electron/main/ipc/whatsapp-handlers.js:8-10`.
- **Existing behaviour:** robotjs is loaded lazily and used for every click, key and scroll. On Linux its only backend is X11 / XTest (`binding.gyp`: `-lX11 -lXtst`).
- **Affected OS:** Linux Wayland (KDE, GNOME: only XWayland windows react), Hyprland and Sway with XWayland disabled or `DISPLAY` unset.
- **Severity:** High.
- **Root cause:** `XGetMainDisplay()` prints "Could not open main display" and returns NULL when no X server answers; no `display == NULL` check was found in `src/*.c`, so the next Xlib call receives NULL. That is a segmentation fault in the Electron main process, not a JavaScript error. No caller checks `DISPLAY` or the session type first.
- **Proposed solution:** an input adapter. Linux: refuse early with a clear reason when `DISPLAY` is empty; on X11 keep robotjs; on Wayland use the RemoteDesktop portal (GNOME, KDE) and, where the portal lacks it, `ydotool` or `wtype`. macOS: robotjs works through CGEvent and needs Accessibility (`systemPreferences.isTrustedAccessibilityClient`).
- **Required dependencies:** `libxtst`; `xdg-desktop-portal` with RemoteDesktop; optional `ydotool` / `wtype`.
- **Testing needed:** fake adapter contract tests on Windows; real tests on X11, GNOME Wayland, KDE Wayland, Hyprland, Sway, with XWayland on and off.
- **Verification status:** source read. The crash is predicted, not observed. Not verified on Linux.

### NAT-02 (Low, information) robotjs prebuilds

- **File and lines:** `node_modules/@jitsi/robotjs/prebuilds/`.
- **Existing behaviour:** prebuilt N-API binaries exist for linux x64, linux arm64 and macOS (one fat file with two slices). No rebuild is needed for Electron 45. Linux needs glibc 2.14+ (x64) or 2.17+ (arm64); there is no musl build.
- **Affected OS:** none.
- **Severity:** Low (information).
- **Root cause / proposed solution / required dependencies / testing needed:** not applicable.
- **Verification status:** files read; never loaded on Linux or macOS.

### NAT-03 (Low) better-sqlite3 prebuilds and a stale comment

- **File and lines:** `node_modules/better-sqlite3/prebuilds/`, `electron/services/memory/db.js:33-37, 48-62`.
- **Existing behaviour:** N-API prebuilds exist for linux x64 / arm64 (plus musl), darwin x64 / arm64, win32 x64 / arm64. The Linux ones need glibc 2.34+ (Arch, Ubuntu 22.04+, Fedora 35+, Debian 12+, RHEL 9+; not Debian 11 or RHEL 8). If the binary does not load, memory is disabled and the app continues.
- **Affected OS:** old Linux distributions.
- **Severity:** Low.
- **Root cause:** the comment at `db.js:35-37` says 13.x crashes on load in Electron 34 and "do not raise the version without an Electron upgrade"; the pin is now 13.2.0 on Electron 45, and `tools/check-native.js:3-5` says it loads. The comment is stale.
- **Proposed solution:** correct the comment.
- **Required dependencies / testing needed:** none.
- **Verification status:** symbol versions read from the file.

### NAT-04 (Medium) `screenshot-desktop` on Linux

- **File and lines:** `node_modules/screenshot-desktop/lib/linux/index.js:126, 184, 198`.
- **Existing behaviour:** shells out to `xrandr` and ImageMagick `import` or `scrot`; used only as a fallback after the portal.
- **Affected OS:** Linux.
- **Severity:** Medium.
- **Root cause / proposed solution / required dependencies / testing needed:** covered by PKG-09.
- **Verification status:** by code reading.

### NAT-05 (High, packaging) `node_modules` holds only the installing OS's platform packages

- **File and lines:** `node_modules` as installed on the dev machine.
- **Existing behaviour:** optional platform packages are resolved for the installing OS only (`@napi-rs/canvas-win32-x64-msvc`, `@rolldown/binding-win32-x64-msvc`, `lightningcss-win32-x64-msvc`, `@typescript/typescript-win32-x64`).
- **Affected OS:** any attempt to package or even type-check for Linux or macOS from this tree.
- **Severity:** High (packaging).
- **Root cause:** pnpm installs optional dependencies per platform.
- **Proposed solution:** `pnpm install --frozen-lockfile` on each target OS in CI (the lockfile already lists every platform build). Do not use `pnpm.supportedArchitectures` to pull all platforms into one tree for shipping.
- **Required dependencies:** CI runners per OS.
- **Testing needed:** Not stated in the audit.
- **Verification status:** listed from `node_modules/.pnpm`.

### NAT-06 (Low) `systeminformation`, `open`

- **File and lines:** `electron/main/ipc/system-handlers.js:11-17`, `electron/main.js:1072-1073, 1522, 1685` (`systeminformation`); no `require('open')` in `electron/`.
- **Existing behaviour:** pure JS; fields degrade to empty on Linux without `dmidecode` (root) or `lm_sensors`; `open` is unused.
- **Affected OS:** Linux.
- **Severity:** Low.
- **Root cause / proposed solution / required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** by code reading.

### NAT-07 (Medium) safeStorage may fall back to an unprotected backend, and the key store never asks which backend is in use

- **File and lines:** `electron/services/key-store.js:36-41, 71, 83, 97-98`, `electron/services/facelock-manager.js:63-65`.
- **Existing behaviour:** keys are stored through Electron safeStorage with a marker named `jarvis-dpapi-v1` (`key-store.js:34`). The async API (Electron 45) is used. Nothing calls `safeStorage.getSelectedStorageBackend()`.
- **Affected OS:** Linux sessions without a running secret service (typical on a minimal Hyprland or Sway setup).
- **Severity:** Medium.
- **Root cause:** Electron's docs: without a secret store safeStorage uses a hard-coded password and "items … will be unprotected"; this is detectable only through `getSelectedStorageBackend() === 'basic_text'`. The repo's own rule is "fail-closed when unavailable" (`docs/SYSTEM_BOUNDARIES.md` §7), which `basic_text` slips past. Face Lock is refused on every non-Windows OS by a platform check although its store is safeStorage; that is a product decision to revisit, not a technical limit, except for the "lock when the OS locks" trigger.
- **Proposed solution:** at start on Linux read the backend; treat `basic_text` and `unknown` as "no encryption" and tell the user what to install (`gnome-keyring` or `kwallet`), with a deliberate opt-in if they accept plain storage. macOS: expect one Keychain prompt per unsigned build.
- **Required dependencies:** `gnome-keyring` or `kwallet`.
- **Testing needed:** real Linux sessions with and without a secret service.
- **Verification status:** from Electron docs and code reading. Not verified on Linux. **Contradicts EL-01; see section 2.1.**

### CI-01 (High) CI covers Windows fully, Ubuntu partly, nothing else

- **File and lines:** `.github/workflows/ci.yml`.
- **Existing behaviour:** Windows gets the full set; Ubuntu gets Node tests, IPC and Python; nothing runs on macOS or Arch; nothing is packaged; nothing starts Electron.
- **Affected OS:** Linux, macOS.
- **Severity:** High.
- **Root cause:** the workflow grew with the Windows product.
- **Proposed solution:** the matrix in [CROSS_PLATFORM_TESTING.md](CROSS_PLATFORM_TESTING.md), section 4.
- **Required dependencies:** GitHub runners; the owner's Apple Developer ID as repository secrets for signing.
- **Testing needed:** the workflow itself.
- **Verification status:** workflow read; no run results were checked.

### CI-02 (Medium) The Linux job installs no system packages

- **File and lines:** `.github/workflows/ci.yml:76-94`.
- **Existing behaviour:** it relies on the runner image having `xvfb`. PortAudio headers are absent, so PyAudio is skipped (handled, `tools/setup-runtimes.js:126-131`). The computer tests are `continue-on-error` with the comment "not yet proven on a hosted runner".
- **Affected OS:** Linux.
- **Severity:** Medium.
- **Root cause / proposed solution / required dependencies / testing needed:** Not stated in the finding; the fix is part of CI-01.
- **Verification status:** workflow read.

### CI-03 (Medium) No recorded green Linux run at the current commit

- **File and lines:** `docs/history/MASTER_IMPLEMENTATION_STATUS.md:151`.
- **Existing behaviour:** the CI row is `NOT_VERIFIED`: "a CI run result was not checked for this update". "The suites run on Linux" is a claim from 3-4 December, not a fact about `07cc44b`.
- **Affected OS:** Linux.
- **Severity:** Medium.
- **Root cause:** CI results were never read back into the docs.
- **Proposed solution:** read and record a CI run for the current commit.
- **Required dependencies / testing needed:** access to the CI results.
- **Verification status:** doc read.

### CI-04 (Low) Different test globs per OS

- **File and lines:** `.github/workflows/ci.yml:36, 84`.
- **Existing behaviour:** Windows runs `node --test tests/node/`, Linux runs `node --test "tests/node/*.test.js"`. The syntax check (`ci.yml:31-35`) runs on Windows only.
- **Affected OS:** Linux.
- **Severity:** Low.
- **Root cause:** two hand-written jobs.
- **Proposed solution:** use one form everywhere.
- **Required dependencies / testing needed:** none.
- **Verification status:** workflow read.

### CI-05 (Medium) Which tests are proven to run off Windows

- **File and lines:** `tests/node/`, `src/renderer` tests, the Python suites.
- **Existing behaviour:** likely to run unchanged on Linux and macOS: `tools/check-ipc.js` (pure text scan); `pnpm ui:test` (no OS calls in `src/renderer`); `tsc` and `pnpm ui:build` (need the platform build of TypeScript 7 / rolldown / lightningcss, which the lockfile has); most of `tests/node` (122 files, written with explicit gates; services that take `platform` as a parameter are tested with injected values on any OS). Not proven: test files with Windows literals not gated by name (`desktop-open-app.test.js`, `os-reminders.test.js`, `notification-reader.test.js`, `diagnostics.test.js`, `ipc-channel-checks.test.js`, `mcp-connectors.test.js`); `memory-temporal-entities.test.js:242-243` (depends on glibc 2.34+); the Python voice suite on macOS (never run; 33 test files contain Windows literals); the Python computer suite (pyautogui opens the display on import: needs Xvfb on Linux and a logged-in session on macOS runners). No test exercises a `darwin` branch on a real Mac.
- **Affected OS:** Linux, macOS.
- **Severity:** Medium.
- **Root cause:** the suites were written on and for Windows.
- **Proposed solution:** a real Linux run for each unproven file; see PY-26.
- **Required dependencies:** none.
- **Testing needed:** this finding is about testing.
- **Verification status:** by reading the tests.

### CI-06 (Blocker, macOS only) The computer runtime self-check imports `Xlib` on macOS

- **File and lines:** `tools/setup-runtimes.js:101-110`.
- **Existing behaviour:** off Windows the self-check runs `import gui_agents, pyscreeze, Xlib, openai, anthropic`.
- **Affected OS:** macOS. pyautogui installs `python3-Xlib` on Linux only and pyobjc on macOS, so `import Xlib` fails and `pnpm engines:setup` exits non-zero. `jarvis-computer/requirements.txt:23` lists `pyobjc; platform_system == "Darwin"`, but the setup script does not read that file.
- **Severity:** Blocker (macOS only).
- **Root cause:** two-way branch (Windows / everything else).
- **Proposed solution:** three-way branch: Windows `pyautogui, pywinauto`; Linux `pyscreeze, Xlib`; macOS `pyscreeze, Quartz` with `pyobjc-framework-Quartz` installed.
- **Required dependencies:** `pyobjc-framework-Quartz`.
- **Testing needed:** real `engines:setup` on a Mac.
- **Verification status:** by reading pyautogui's dependency markers from memory and the script; not verified on macOS. The Python audit read the same markers from the installed `pyautogui-0.9.54` metadata (PY-04).

### UI-01 (High) The renderer has no platform or capability information

- **File and lines:** `electron/preload.js` (no platform value), `src/renderer/i18n/en.ts`, `src/renderer/i18n/bn.ts`, feature `strings.ts` files.
- **Existing behaviour:** the page does not know which OS it runs on (zero platform branches in `src/renderer`). Capability arrives piecemeal: `facelock` status `supported` (`features/facelock/logic.ts:13, 33`), startup `supported` (`features/settings/StartupSection.tsx:9, 40`), push-to-talk `supported.shortcut` (`features/settings/VoiceSection.tsx:167, 178`), presence `supported.{overlay,wallpaper}` (`features/presence/protocol.ts:31`), notification reader `not_windows` (`services/notifReader.ts:12`). Everything else is assumed to work. About 120 lines in `en.ts` and the feature string files name Windows things; 302 more say "PC". Bengali strings mirror them.
- **Affected OS:** Linux, macOS.
- **Severity:** High.
- **Root cause:** a single-OS product with no capability channel.
- **Proposed solution:** one `platform:capabilities` channel answered by main and a `usePlatform()` hook; strings take the OS name and the file-manager / trash / settings names as parameters.
- **Required dependencies:** none.
- **Testing needed:** all of it on Windows with a fake capability object in Vitest.
- **Verification status:** grep of `src/renderer`, tests excluded.

### UI-02 (Medium) Start-up switch wording

- **File and lines:** `src/renderer/i18n/en.ts:659-666`, `en-screens.ts:22`, `features/settings/StartupSection.tsx:11, 40`.
- **Existing behaviour:** on Linux the switch works (autostart entry) but reads "Start Jarvis with Windows", and the blocked state says "Task Manager → Startup apps". On macOS it shows "Starting with the system is not supported here" (true today, PKG-08).
- **Affected OS:** Linux, macOS.
- **Severity:** Medium.
- **Root cause:** fixed Windows wording.
- **Proposed solution:** per-OS strings through UI-01.
- **Required dependencies / testing needed:** as UI-01.
- **Verification status:** strings read.

### UI-06 (Medium) The floating overlay is reported as supported everywhere

- **File and lines:** `electron/services/desktop-presence.js:411`, `src/renderer/features/presence/DesktopMenu.tsx:59`, `PresenceOverlay.tsx:148`, `en.ts:882, 1100`.
- **Existing behaviour:** the wallpaper item hides itself when `supported.wallpaper` is false (honest). The overlay is reported as `overlay: true` on every OS, but Electron documents always-on-top as "Not supported on Wayland (Linux)". On Wayland the "floating" bar may sit behind other windows while the menu says it floats. Wording says "taskbar".
- **Affected OS:** Linux Wayland.
- **Severity:** Medium.
- **Root cause:** the flag is not derived from the session.
- **Proposed solution:** capability `floatingOverlay: 'full' | 'no-always-on-top' | 'none'`; on wlroots compositors a layer-shell surface would be the real fix (Electron has no layer-shell API; that needs a helper).
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** from docs. Not verified on Linux.

### UI-07 (High) Gesture control has no `supported` flag and its stop key may not bind

- **File and lines:** `src/renderer/features/visual/GestureSwitch.tsx:21`, `features/visual/gesture.ts:34`, `en.ts:971-977, 1229`, `electron/services/gesture-control.js:28, 34-37, 133-140`.
- **Existing behaviour:** it drives the pointer with robotjs (X11 only, NAT-01) and its stop key `Ctrl + Alt + G` is an Electron global shortcut. On Wayland that goes through the GlobalShortcuts portal: GNOME shows a consent dialog on first bind, KDE binds silently, a compositor without that portal interface (Sway with `xdg-desktop-portal-wlr`) cannot bind at all.
- **Affected OS:** Linux Wayland; macOS needs Accessibility and Camera permission.
- **Severity:** High. A safety stop key that silently fails to register is the worst case.
- **Root cause:** no capability check, and the boolean `globalShortcut.register` returns is not used.
- **Proposed solution:** a capability with a reason; refuse to start gesture control when the stop shortcut did not register.
- **Required dependencies / testing needed:** Not stated in the audit (EL-04 lists both).
- **Verification status:** from Electron `global-shortcut` docs and code. Not verified.

### UI-08 (Medium) Meeting notes record the microphone only, without telling the user

- **File and lines:** `electron/services/meeting-notes.js:356-369`, `src/renderer/services/meetingCapture.ts:126-133`, `features/meeting/strings.ts`.
- **Existing behaviour:** "the others" are captured through `getDisplayMedia` with `audio: 'loopback'`, Windows only in Electron. On Linux and macOS the page's `catch` sets the stream to null and the meeting is recorded from the microphone only, silently. On Wayland `desktopCapturer.getSources` also opens the PipeWire share dialog first, for a capture that then yields no sound.
- **Affected OS:** Linux, macOS.
- **Severity:** Medium.
- **Root cause:** Electron's loopback limit, and a silent `catch`.
- **Proposed solution:** Linux: record the default sink's monitor source through `getUserMedia` (PipeWire / PulseAudio expose `*.monitor` devices) with no screen request; macOS 14.2+: `desktopCapturer` audio with `NSAudioCaptureUsageDescription`; show "your voice only" when neither is available.
- **Required dependencies / testing needed:** Not stated in the audit (EL-07 lists both).
- **Verification status:** from docs and code. Not verified.

### UI-09 (Low) Shortcut labels

- **File and lines:** `src/renderer/app/App.tsx:278`, `features/visual/HubTools.tsx:98`, `en.ts:847, 1076, 1207, 1352-1354`.
- **Existing behaviour:** the launcher accepts Ctrl or Cmd + K, but every label says "Ctrl + K". Hub zoom checks `ctrlKey` only (fine: macOS pinch arrives as a ctrl-wheel event). Push-to-talk key names are Windows keyboard names.
- **Affected OS:** macOS mostly.
- **Severity:** Low.
- **Root cause / proposed solution:** per-OS strings through UI-01 (`modKey`).
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** code read.

### UI-10 (Low) Window-button reserve

- **File and lines:** `src/renderer/styles/app.css:35, 138`, `electron/main.js:381, 399-400`.
- **Existing behaviour:** the top bar reserves a fixed 146 px on the right for the window buttons. On Linux, since Electron 43 the overlay follows the desktop's own button layout, so the buttons can be on the left or a different width. On macOS the app keeps the system title bar and the in-page bar keeps an empty 146 px gap.
- **Affected OS:** Linux, macOS.
- **Severity:** Low.
- **Root cause:** a fixed reserve measured on Windows.
- **Proposed solution:** use the Window Controls Overlay CSS variables `env(titlebar-area-x)` / `env(titlebar-area-width)`; on macOS use `titleBarStyle: 'hiddenInset'` and pad on the left.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** Not verified on Linux/macOS.

### UI-11 (Low) Wording that names Windows things

- **File and lines:** `en.ts:334` ("Open the skills folder in Explorer"), `:343, 376` ("Recycle Bin"), `:565`, `:108`; `features/feedback/strings.ts:32`; `features/facelock/faceStrings.ts:20`; `services/tools/camera.ts:7`; `features/docs/strings.ts:24`; `features/connectors/strings.ts:26, 54`; `en-screens.ts:44`; `services/tools/notification.ts:6`.
- **Existing behaviour:** strings name Explorer, the Recycle Bin, Windows Settings, `.exe` and `cmd.exe`. The tool description "Show a Windows notification" goes to the model, so the assistant will say it aloud.
- **Affected OS:** Linux, macOS.
- **Severity:** Low.
- **Root cause / proposed solution:** per-OS strings through UI-01.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** strings read.

### UI-12 (Medium) Three features switch themselves off with only a console line

- **File and lines:** `electron/services/computer-overlay.js:214-219`, `electron/main.js:1559-1572`, `electron/services/push-to-talk.js:192, 296`.
- **Existing behaviour:** the on-screen HUD during computer control, reminders that fire while Jarvis is closed, and the push-to-talk shortcut (whose controls are hidden with no reason given) are off outside Windows. The renderer shows nothing for the first two.
- **Affected OS:** Linux, macOS.
- **Severity:** Medium.
- **Root cause:** Windows-only implementations with no capability reported to the UI.
- **Proposed solution:** closed-app reminders through a `systemd --user` timer on Linux and `launchd` (`~/Library/LaunchAgents`) on macOS; push-to-talk through `globalShortcut` (X11, portal on Wayland) with a press-to-toggle fallback where the portal gives no release event; HUD as an Electron window.
- **Required dependencies / testing needed:** Not stated in the audit.
- **Verification status:** code read.

### Controls that would be non-functional or misleading on Linux or macOS today (from the packaging audit)

| Control (where) | Linux | macOS | How the UI shows it today |
|---|---|---|---|
| Settings → Startup switch | works (installed build), Windows wording | off | Linux: wrong words. macOS: "not supported here" |
| Settings → Voice → push-to-talk shortcut and key choice | off | off | hidden, no reason given |
| Settings → Face Lock, enrol dialog, lock button | off | off | "Face Lock needs Windows…" (honest) |
| Settings → Notifications → "Windows notifications" group, "What did I miss?" | off | off | "This works on Windows only." (honest) |
| Desktop menu → Living wallpaper | off | off | hidden |
| Desktop menu → floating bar | X11 expected to work; Wayland not always on top | not checked | shown as working |
| Visual Hub / Settings → Gesture control switch | X11 only; Wayland partial, stop key may not bind | needs Accessibility + Camera permission | shown as working |
| Meeting notes → Start (others' audio) | microphone only | microphone only until plist + permission exist | shown as working |
| Computer control → on-screen HUD and its stop button | absent | absent | nothing shown |
| Reminders that fire while Jarvis is closed | absent | absent | nothing shown |
| Skills → "Open the skills folder in Explorer", delete "to the Recycle Bin" | works through the file manager / trash, Windows wording | same | wrong words |
| Mouse / keyboard actions asked by voice | X11 only | needs Accessibility permission | failure only appears as a tool error |
| Window buttons (top-right reserve) | may be on the other side | system title bar plus a gap | layout only |
| Connectors → local command hints (`.exe`, `.cmd`) | works with POSIX commands, Windows wording | same | wrong words |

Note: the Electron audit (EL-03) reads the floating bar on X11 as "click-through forever", which is stricter than "X11 expected to work" in this table. Neither was run.

### DOC-01 (Low) The six cross-platform documents did not exist

- **File and lines:** `docs/`.
- **Existing behaviour:** none of the six files existed on 10 December 2026. Existing text to build on: `README.md:15-39`, `docs/CHANGELOG.md:72-92`, `docs/history/PLAN.md:39-45` (Linux); `docs/ARCHITECTURE.md`, `docs/ARCHITECTURE_MAP.md`, the header of `electron/services/platform-utils.js:1-16` (architecture); `docs/SYSTEM_BOUNDARIES.md` §7, §8, §9 (OS boundary; the right home for PKG-06 and NAT-07); `docs/TESTING_STRATEGY.md:14-26, 42` (testing). `docs/history/PARITY.md` is not about platforms and must not be extended for OS parity.
- **Affected OS:** none.
- **Severity:** Low.
- **Root cause:** cross-platform work was not yet planned as a whole.
- **Proposed solution:** this document set. Follow-up edits the audit advises, **not done here** because those files belong to other work: cut the README "Linux" section down to a pointer plus the three commands; replace the README table with a link to the matrix; add Linux / macOS rows to `SYSTEM_BOUNDARIES.md` §7 to §9; add a "Platform adapters" row and link to `ARCHITECTURE.md`; link from `history/PRODUCTION_READINESS.md` and `TESTING_STRATEGY.md`.
- **Required dependencies / testing needed:** none.
- **Verification status:** checked by name and by a tree search.

### DOC-02 (Medium) "VERIFIED on the owner's Linux PC" is out of date

- **File and lines:** `docs/history/MASTER_IMPLEMENTATION_STATUS.md:189`, `README.md:17`.
- **Existing behaviour:** the docs call the Linux work verified as of commits `4aaea35` / `c1099ba` (3-4 December). Several UI rounds and the consolidation commits came after. The claim covers one distribution, one desktop and one session type.
- **Affected OS:** Linux.
- **Severity:** Medium.
- **Root cause:** a status line that was not re-dated.
- **Proposed solution:** the matrix restarts every non-Windows cell at "Implemented but not manually verified" and records the date, commit, distro, desktop and session type with each manual check. Done in [PLATFORM_COMPATIBILITY_MATRIX.md](PLATFORM_COMPATIBILITY_MATRIX.md).
- **Required dependencies / testing needed:** a real Linux run at the current commit.
- **Verification status:** docs read.

## 6. What can be done where

| Where | What |
|---|---|
| The Windows dev machine | Every contract test with fakes; the Bash normaliser and all safety tables; parsers from recorded fixtures (`pactl -f json`, `swaymsg`, `hyprctl`, logind payloads, `.desktop`, `user-dirs.dirs`); launch planning for a fake POSIX tree; the capability service and the renderer side; `uv pip compile --python-platform` resolution checks; CI workflow edits |
| WSL on the dev machine, once it is usable | WSLg has its own compositor, so it can check install, start-up, the engines, the test suites and native builds. It cannot show KDE, GNOME, Hyprland or Sway behaviour |
| A real Linux machine (Arch first) | Everything marked "Not verified on Linux" |
| A real Mac (Apple Silicon; Intel if it is to be supported) | Everything: no macOS run has ever happened |

The full lists are in [CROSS_PLATFORM_TESTING.md](CROSS_PLATFORM_TESTING.md).
