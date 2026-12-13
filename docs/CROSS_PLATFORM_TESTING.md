# Cross-Platform Testing

How JARVIS is to be tested across Windows, Linux and macOS: the layers, where each can run, the CI matrix, and the real-world benchmark that decides whether an OS may be called supported.

This file adds the cross-platform side only. The existing suites, their commands and what each covers are in [TESTING_STRATEGY.md](TESTING_STRATEGY.md); test counts live in `docs/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state". Neither is repeated here.

> **State, 10 December 2026.** Layer 1 exists and runs on Windows; part of it runs on an Ubuntu CI runner. Layers 2 to 5 for Linux and macOS are **proposed, not yet implemented**. Nothing has been run on Arch or on macOS. No CI run result was read during the audit (finding CI-03), so even the Ubuntu job's current state is unknown. Finding IDs point into [CROSS_PLATFORM_AUDIT.md](CROSS_PLATFORM_AUDIT.md).

## 1. Rules

1. **Never invent a result.** A test that was not run is "Not run". A behaviour read from code is "predicted from source".
2. **A test with a fake proves the contract, not the operating system.** Contract tests can make an adapter correct in shape and honest in its errors. Only a run on the real OS shows that a click lands or a shortcut binds.
3. **An OS is "supported" only after a real run on that OS** (the owner's rule, [PLATFORM_ARCHITECTURE.md](PLATFORM_ARCHITECTURE.md), section 1). The benchmark in section 6 is that run.
4. **Every manual check is recorded** with date, commit, OS, desktop, session type and what was seen ([PLATFORM_COMPATIBILITY_MATRIX.md](PLATFORM_COMPATIBILITY_MATRIX.md), section 5).
5. **Hardware is never marked verified without a device** (microphone, camera, a second monitor), as in `TESTING_STRATEGY.md`, rule 1.
6. **A hidden failure is worse than a red one.** `continue-on-error` steps and OS-gated skips are listed and tracked until they are removed (section 5).

## 2. The five layers

| Layer | What it proves | Needs a real OS | State today |
|---|---|---|---|
| 1. Shared unit tests | OS-neutral logic and policy | no | Exists. Node, new UI, Python voice, Python computer, IPC contract (`TESTING_STRATEGY.md`) |
| 2. Platform contract tests with fakes, plus the guard test | every adapter returns the structured result, uses the standard error codes, never reports success without acting; no OS check outside the platform layer | no | Proposed. A few services are already tested with an injected platform (below) |
| 3. Native integration tests | the adapter really works against the OS: a portal answers, a key lands, a window is listed | yes | Proposed for Linux and macOS. On Windows: the screen-control benchmark (`docs/COMPUTER_BENCHMARK.md`) is the one existing example |
| 4. Packaging and install tests | a package builds, installs on a clean machine, starts, and starts its three Python runtimes from a read-only install | yes | Windows: `pnpm dist` and a packaged smoke run exist; a clean-machine install test is not done. Linux and macOS: nothing can be built (PKG-01) |
| 5. End-to-end on a real desktop | a person can use it: the benchmark task list | yes | Windows: smoke runs with scripted pages (`TESTING_STRATEGY.md`, "Smoke runs"). Elsewhere: nothing |

### Layer 1: shared unit tests (exists)

What matters for cross-platform work is which of these tests depend on the OS they run on.

| Suite | Off Windows | Findings |
|---|---|---|
| IPC contract (`tools/check-ipc.js`) | pure text scan; expected to run unchanged | CI-05 |
| New UI (`pnpm ui:test`), typecheck, build | no OS calls in `src/renderer`; the build needs the platform packages the lockfile already lists | CI-05, NAT-05 |
| Node (`tests/node`, 122 files) | written with explicit gates: Windows-only cases skip elsewhere, POSIX-only cases skip on Windows (`command-policy-posix.test.js`). Six files hold Windows literals without a gate and need a look on a real Linux run: `desktop-open-app`, `os-reminders`, `notification-reader`, `diagnostics`, `ipc-channel-checks`, `mcp-connectors` | CI-05 |
| Python voice | four Windows-only tests skip off Windows; the POSIX safety class, the prompt test and three Linux-launcher tests skip on Windows, where the code is edited. Several unguarded tests are written in Windows terms and should pass anywhere, but only a run can prove it. macOS has almost no platform test of its own | PY-26 |
| Python computer | imports pyautogui, which opens the display on import: needs Xvfb on Linux and a logged-in session on macOS. The Linux `open` and `switch_applications` paths are never tested (`aci.platform` is forced to `windows`) | PY-26, CI-05 |
| Never imported by any test | `jarvis-computer/linux_windows.py`, `jarvis-computer/portal_screenshot.py` | PY-26 |

Proposed change to this layer: make OS-specific logic testable on every OS by injecting the platform instead of reading it, so the POSIX safety tables run on the Windows dev machine and the Windows tables run on Linux CI (PY-26).

### Layer 2: platform contract tests with fakes (proposed)

Defined in [PLATFORM_ARCHITECTURE.md](PLATFORM_ARCHITECTURE.md), section 8. In short:

- One suite per capability, written against the contract, run once per adapter (the fake adapter, and each real adapter with its native transport replaced by a fake D-Bus object, fake child process, fake `globalShortcut`, fake `systemPreferences` or fake `safeStorage`).
- Cases every adapter must pass: all nine result fields present; `errorCode` is one of the ten standard codes; no `success: true` when the transport swallowed the action; `DEPENDENCY_MISSING` and `PERMISSION_DENIED` carry the fix; `UNSUPPORTED_CAPABILITY` only where the capability table says so.
- The guard test: no `process.platform`, `os.platform()`, `sys.platform`, `platform.system()` or `os.name` outside the platform layer, with a reviewed allowlist that may only shrink.

Existing pieces this layer builds on (**exist today**): services that take `platform` as a parameter and are tested with injected values on any OS (`launch-at-login.js`, `notification-reader.js`, `os-reminders.js`, `gesture-motor.js`, `facelock-manager.js`); the `_setSafeStorageForTest` hook in `key-store.js`; pure functions in `linux-desktop.js` and `process-tree.js` that take injected inputs; `tests/node/electron45-api-guard.test.js` as the pattern for a guard test; the fake-node tests in `jarvis-computer/tests/test_uia.py`.

### Layer 3: native integration tests (proposed)

Small scripted checks that run on the real OS and touch the real backend, one per capability and environment. Each prints the structured result, so the output can be pasted into the matrix as evidence. Examples: ask the session bus which portal interfaces exist; take one screenshot and check it is not blank; register a global shortcut and read the boolean; write and read back a secret and print the selected backend; list windows and compare with a window the test opened itself; move the pointer and read it back; lock the session and wait for the event.

These need a logged-in desktop session. Most cannot run on a hosted CI runner.

### Layer 4: packaging and install tests (proposed)

Per target (AppImage, pacman package, deb, rpm, dmg per CPU; NSIS on Windows): build on the target OS and CPU; install on a clean machine or container; start; confirm the voice engine, the computer sidecar and the wake word each start from a read-only install folder (PKG-03); run the smoke probe; uninstall and check what is left behind.

Linux-specific checks: the ASAR integrity fuse (start the AppImage, then change one byte of `app.asar` and start again: PKG-06); the sandbox helper's owner and mode; the desktop entry, icon and window grouping; the declared dependencies against a minimal install (PKG-14).

macOS-specific checks: the signature and notarization of a bundle that contains a Python tree; each permission prompt; the Keychain prompt across an update (PKG-12).

### Layer 5: end-to-end (proposed off Windows)

The benchmark in section 6, by a person at the machine, once per environment column of the matrix.

## 3. What can run where

### On the Windows dev machine

Everything in layers 1 and 2. From the audits' lists:

- The adapter interface, the fake adapter, a capability table per environment, and a fake adapter driving every caller (`desktop-presence`, `awareness-manager`, `push-to-talk`, `computer-manager`, `meeting-notes`).
- The capability service as pure functions over an injected `{ platform, env, which, dbusNames, safeStorage }`; the renderer side (`usePlatform`, per-OS strings, hidden or explained controls) in Vitest with a fake capability object.
- `key-store.js` for "backend is `basic_text`" and "encryption unavailable"; removal of the last sync `safeStorage` calls.
- Python launch planning for a POSIX layout: a dangling `bin/python`, a read-only install folder, an AppImage path, a missing interpreter. A cross-platform `prepare-dist` against a temp tree (the POSIX symlink cases still need a real POSIX run to be trusted).
- The Bash normaliser and every safety table (PY-07, PY-08, PY-09, PY-22), with `IS_WINDOWS` / `IS_LINUX` and the environment patched.
- Parsers from recorded fixtures: `.desktop` entries, `user-dirs.dirs`, `pactl -f json`, `swaymsg -t get_tree`, `hyprctl -j`, logind signal payloads, `ps` output.
- Portal and compositor helpers behind a fake child process or fake D-Bus object: request and response shapes, timeouts, error text.
- Pure maths: overlay hit test, gesture scale conversion, per-display crop of a full screenshot, screen layout and origin with fixture layouts, private-window blanking with rectangles.
- AT-SPI and AX node classes against the existing fake-node tests.
- "Shortcut did not register" surfacing with a fake `globalShortcut`; the "no `DISPLAY`, refuse, never call the module" guard for robotjs with a fake loader; the macOS permission flow against a fake `systemPreferences`; the macOS login-item branch with an injected `app`.
- `tools/setup-runtimes.js` package lists and check strings per platform as a Node unit test; `uv pip compile --python-platform` for Linux x64, macOS arm64 and macOS x64 as a resolution check (PY-04, PY-05, PY-24).
- Prompt placeholders and `localize(..., windows=False)` (PY-28); wake-word microphone selection with fake modules (PY-17).
- One identity test: the desktop file name, `setDesktopName`, `StartupWMClass` and the autostart file name are the same string.
- electron-builder configuration can be written and linted; `electron-builder --dir` for Linux can unpack a tree on Windows, but with Windows `node_modules` and runtimes inside it, so it proves only that the config parses.
- CI workflow edits.

Some module-level constants (`IS_WINDOWS` in `command-policy.js` and `fs-policy.js`) mean a few branches need the platform injected, or a child process with a patched `process.platform`, before they are testable here.

### In WSL on the dev machine

WSL 3.0.5 was installed on 10 December 2026. It is **not usable yet**: it needs a restart and CPU virtualization enabled in the firmware. No result has come from it.

Once it works, it is a real Linux userland with a display (WSLg), so it can check: `pnpm install` including the native probe, `pnpm engines:setup`, start-up, the three engines, the Node and Python suites including the POSIX-only tests, native module loading, and package builds.

WSLg has its own compositor. It **cannot** show KDE, GNOME, Hyprland or Sway behaviour: which portal interfaces exist, consent dialogs, global shortcuts, the overlay and always-on-top, the keyring backend Electron selects, input injection, lock events, tray and notifications. A pass in WSL moves no cell of the matrix to "Verified".

### On hosted CI runners

Layers 1 and 2 on every OS; native module loading; a display-less Electron smoke run under `xvfb-run` on Linux; package builds. This is the cheapest real evidence available before the owner's home PC, and for macOS it is the first evidence of any kind.

Not possible there: real desktops and compositors, audio devices, TCC permission prompts, anything a person must see.

### Needs a real Linux machine (Arch first; GNOME, KDE, Hyprland, Sway; X11 and Wayland)

In the order of value the packaging audit gives, extended with the other two audits:

1. `pnpm install`, `pnpm engines:setup`, `pnpm start` on Arch at the current commit, X11 and Wayland; a first voice session end to end; the offline models load.
2. The `safeStorage` backend with gnome-keyring, with KWallet, and on a bare Hyprland or Sway session with neither: this settles the disagreement between EL-01 and NAT-07 (procedure in section 7).
3. robotjs with and without an X display (NAT-01, predicted crash).
4. Portal interfaces per desktop: Screenshot (consent, flash), ScreenCast (restore tokens), RemoteDesktop (consent, `restore_token` across restarts), GlobalShortcuts (identity, consent, persistence).
5. Input per compositor: portal on GNOME and KDE, virtual pointer or `ydotool` on Hyprland and Sway, XTEST on X11; fractional scaling and two monitors.
6. The overlay on each compositor: transparency, always-on-top, position, input shape or cursor poll; tray icon visibility; window-button side and the 146 px reserve.
7. AT-SPI coverage of real apps (GTK, Qt, Electron, Firefox); clipboard tools; the Tesseract data path; the `wmctrl` replacement.
8. logind lock and unlock with each locker; `getSystemIdleTime()` on Wayland; PipeWire monitor capture for meeting notes; mic-usage detection through `pactl`; the wake word through `pw-record` and through PortAudio, and the microphone released when the app dies.
9. The voice suite including `test_sa_fixes.py`; the computer suite on a real display and under Xvfb; the six ungated Node test files.
10. A package (AppImage or pacman) that starts all three Python runtimes from a read-only location; the ASAR fuse (PKG-06); XDG autostart on each desktop; notifications with and without a daemon; clipboard while unfocused.

### Needs a real Mac (Apple Silicon; Intel if it is to be supported)

Everything: no macOS run has ever happened. `pnpm engines:setup` (predicted to fail at the computer runtime: PY-04, CI-06); wheel installs on both CPUs; the voice session; TCC prompts and denial paths for Microphone, Camera, Screen Recording, Accessibility and Automation, as seen from a Python child of the Electron app; Retina coordinates and a second display; `open -a` and `osascript` with and without Accessibility; the overlay, tray and login item; the system-audio route for meeting notes; the wake word through CoreAudio; a signed and notarized bundle with the Python runtimes inside; Keychain behaviour across a re-signed update. See [MACOS_SUPPORT.md](MACOS_SUPPORT.md).

## 4. CI: today and proposed

### What `.github/workflows/ci.yml` runs today

Triggers: every pull request, and pushes to `main`. Node 24, pnpm 10.

| Job | Runner | Steps |
|---|---|---|
| `node` | `windows-latest` | install with `--ignore-scripts`; syntax check of main, preload, services and tools; `node --test tests/node/`; IPC contract; new UI typecheck, tests and build; `pnpm audit --prod` (reported, `continue-on-error`) |
| `python` | `windows-latest` | `node tools/setup-runtimes.js`; voice engine tests; computer sidecar tests |
| `linux` | `ubuntu-latest` | install with `--ignore-scripts`; `node --test "tests/node/*.test.js"`; IPC contract; `node tools/setup-runtimes.js`; voice engine tests; computer sidecar tests under `xvfb-run -a` with `continue-on-error: true` ("not yet proven on a hosted runner") |
| `secrets` | `ubuntu-latest` | gitleaks |

What it does not do:

- No macOS job. No Arch job. No packaging job on any OS. Nothing starts Electron (CI-01).
- The Linux job has no typecheck, UI tests, UI build or syntax check, and uses a different test glob from Windows (CI-01, CI-04).
- The Linux job installs no system packages; it relies on the runner image for `xvfb` (CI-02).
- A failing Linux computer suite cannot fail the build (PY-26).
- Installs run with `--ignore-scripts`, so the `postinstall` native probe (`tools/check-native.js`) does not run in CI on any OS.
- No CI result was read for the current commit; the status document marks CI as `NOT_VERIFIED` (CI-03).

### Proposed matrix (not implemented)

From finding CI-01. Every job installs with `pnpm install --frozen-lockfile` on its own OS (NAT-05) and builds its own Python runtimes (PKG-04).

| Job | Runner | Steps | Notes |
|---|---|---|---|
| Windows | `windows-latest` | as today; `pnpm dist` on tags | |
| Ubuntu | `ubuntu-latest` | as today plus syntax check, typecheck, UI tests, UI build; the native probe and `pnpm smoke` under `xvfb-run`; contract tests and the guard test; package step (AppImage, deb, rpm) | `rpm` needs `sudo apt-get install rpm`. Remove `continue-on-error` once the Xvfb run is green |
| Arch | `container: archlinux:latest` on an Ubuntu host | `pacman -Syu --noconfirm base-devel git nodejs npm pnpm uv python xorg-server-xvfb libx11 libxtst libarchive tesseract`; the same test steps; the `pacman` target, or `makepkg` on a `PKGBUILD` as a non-root user | `makepkg` refuses to run as root. A container has no desktop: this proves install, suites and package build, not desktop behaviour |
| macOS arm64 | an Apple Silicon runner | install, Node tests, IPC contract, typecheck, UI tests and build, `tools/setup-runtimes.js`, voice tests, contract tests; `dmg` build | check GitHub's current runner labels. Signing and notarization need the owner's Apple Developer ID as repository secrets |
| macOS x64 | an Intel runner | the same | only if Intel is supported (PY-05); the Intel images are being retired on a schedule |
| Secrets | `ubuntu-latest` | gitleaks, as today | |

The first automated proof that the app starts off Windows would be the display-less smoke run on the Ubuntu job.

## 5. Skips and soft failures to remove

| Item | Where | Remove when |
|---|---|---|
| `continue-on-error` on the Linux computer suite | `ci.yml`, job `linux` | the Xvfb run is green on a hosted runner |
| `continue-on-error` on `pnpm audit` | `ci.yml`, job `node` | the baseline is triaged (not a cross-platform item) |
| POSIX safety tests skipped on Windows | `jarvis-voice/tests/test_safety_posix.py`, `test_hostos.py`, `test_lean_open_linux.py` | the platform is injected, so they run everywhere (PY-26) |
| Windows safety tests skipped off Windows | `jarvis-voice/tests/test_safety.py` (four) | same |
| `aci.platform = "windows"` forced in the action-guard test | `jarvis-computer/tests/test_action_guard.py:294` | the Linux and macOS `open` / `switch_applications` overrides exist (PY-10) |
| Helpers with no test at all | `linux_windows.py`, `portal_screenshot.py` | their JSON contract is tested with a fake child process |

## 6. The real-world parity benchmark

The task list is from the owner's plan. A person runs it at the machine, once per environment (each column of the matrix), on a build from the commit being judged. An environment is called supported when every task has a recorded result and none is a silent failure.

### Fields to record for each task

The owner's plan lists the tasks. The audit reports do not define the record, so the fields below are set by this document, taken from the structured result of the platform contract and from the matrix's evidence rule.

| Field | Content |
|---|---|
| Task | number and name from the list below |
| Date and commit | when, and the hash that was run |
| Environment | OS and version; desktop and session type (or "Windows", "macOS"); CPU; how it was run (source, AppImage, pacman package, NSIS, dmg) |
| Backends | what served the task: portal backend and version, keyring, audio server, XWayland on or off; on macOS the permissions granted |
| Steps | what the tester said or did, in the words used (keep Bangla and Banglish lines as spoken) |
| Expected | the outcome on the reference platform (Windows) |
| Observed | what happened, including anything the app said |
| Result | Pass, Fail, Blocked (could not be attempted, with the reason) or Not run |
| Platform result | for each platform call behind the task: `capability`, `executionMethod`, `verificationStatus`, `errorCode`, `errorMessage` (available once the contract exists; until then, the log lines) |
| Honest failure | when it failed: did the app say so, with the right reason and fix? A failure reported as success is recorded as "fake success" and counts as the worst outcome |
| Time | start to visible result, in seconds |
| Evidence | log path, screenshot or recording |
| Findings | audit IDs this confirms or refutes; new issues found |
| Tester | a role ("the owner"), not a name |

### The tasks

"Predicted today" is from the audits for a Linux Wayland session on Arch and for macOS. **It is a prediction from source, not a result.**

| # | Task | What to do | What it exercises | Predicted today off Windows |
|---|---|---|---|---|
| 1 | Launch | Start the app cold from the launcher or the package; sign in; reach the home screen | start-up, single instance, window chrome, key storage, engines starting | Linux: expected from source; key storage unresolved (EL-01, NAT-07). macOS: never run; setup predicted to fail (PY-04) |
| 2 | Wake word | Say the wake word with the app in the background | wake runtime, microphone, device choice | Linux: needs a recorder tool or PyAudio. macOS: needs compiled PyAudio (PY-17) |
| 3 | Voice conversation | Hold a conversation of several turns; interrupt once | WebRTC audio in the renderer, the engine, echo guard | Linux: expected from source. macOS: microphone permission never requested (EL-13) |
| 4 | Bangla and Banglish commands | Give the same command in Bangla, in Banglish and in English | speech recognition, language handling, reply language | not OS-specific by the audits; to be measured |
| 5 | Open browser, file manager, terminal, editor | Ask for each by name | `apps.open` | Linux: `.desktop` lookup. macOS: lean mode reports "Opened" without checking (PY-20). Inside computer control, `open` presses Super and types (PY-10) |
| 6 | Create and save a document | Ask for a Word, Excel or PowerPoint file; open it | document tools, known folders, file policy | user folders assumed English on Linux (PY-21); save fails on file systems without hard links (PY-23) |
| 7 | Search and organise files | Find files by content or name; move or rename a set; undo one change | file tools, shell tool, safety review, undo | Bash safety normalisation gap (PY-07); undo covers simple cases only (PY-23) |
| 8 | Switch applications | Ask to switch to an open app | `windows.list`, `windows.activate` | no "focus another window" action exists in the main process; sidecar uses `wmctrl` on Linux (PY-10) |
| 9 | Read screen | "What am I looking at?" | `capture.screen`, window list, Awareness | Linux: needs `python-gobject`, a portal backend, AT-SPI (PY-02, EL-09). macOS: Screen Recording; wallpaper-only picture treated as success (EL-11) |
| 10 | Capture a window | Ask for a picture of one window or one screen | `capture.screen` with a target | Linux: the chosen screen is ignored, always every screen (EL-11); private-window refusal skipped (EL-12) |
| 11 | System metrics | Ask for CPU, memory, GPU, battery, temperature | system gauges | some fields empty without root tools or `lm_sensors` |
| 12 | Local inference | Run a turn on the local brain (Ollama) and on offline speech | local brain, offline models | offline wheels exist for Linux x64 and Apple Silicon; no Intel Mac `onnxruntime` (PY-05) |
| 13 | Memory recall | Save a fact, restart the app, ask for it | memory database, native module | Linux prebuilt binary needs glibc 2.34+ (NAT-03) |
| 14 | Automation | Run a computer-control task of several steps; run a scheduled routine or reminder | input, capture, UI tree, planner, reminders | Wayland: input reaches XWayland windows only and steps still count as done (PY-01); no accessibility tree (PY-19); closed-app reminders Windows only (EL-21) |
| 15 | Cancel | Stop a running computer-control task with the emergency shortcut, with Esc, from the window and by voice | `hotkey`, stop key, HUD | Wayland: the shortcut may not register, silently (EL-04); no Esc hook or HUD off Windows (PY-14) |
| 16 | Failure recovery | Kill the voice engine; unplug the network; make a tool fail | supervisor, honest errors, retry | not OS-specific by the audits; process-family kill differs (EL-28) |
| 17 | Sleep and wake | Suspend the machine mid-session and resume; lock and unlock | `session`, power events, audio devices returning | Linux: lock and unlock are never seen (EL-08); idle time on Wayland not verified |
| 18 | Revoked permissions | Revoke microphone, screen or accessibility access while the app runs (macOS); deny or revoke a portal consent, stop the keyring (Linux) | `permission`, honest `PERMISSION_DENIED`, `SESSION_EXPIRED` | macOS: no permission is checked (EL-13). Linux: no probe exists (PKG-14) |
| 19 | Clean shutdown | Quit from the window and from the tray or overlay; check for leftover processes and a released microphone | `process.killTree`, parent watch, autostart state | POSIX: a child that forks during the kill can escape (EL-28); connector children left running (EL-16); no tray exists (EL-03) |

Windows is the reference run: do the benchmark there first, at the same commit, so "Expected" is an observation and not a memory.

## 7. First checks that settle open questions

| Question | Check | Settles |
|---|---|---|
| What happens to key storage with no keyring? | On Arch with Hyprland or Sway and no `gnome-keyring` or KWallet running: start the app and record `safeStorage.getSelectedStorageBackend()`, `safeStorage.isEncryptionAvailable()`, `await safeStorage.isAsyncEncryptionAvailable()`, the start-up log line about encryption, and whether saving an API key succeeds and survives a restart. Repeat with `gnome-keyring` running, then on GNOME, then on KDE | EL-01 against NAT-07 (audit section 2.1). Status today: **Not verified: needs a real Linux run** |
| Does robotjs crash the main process with no X display? | On Hyprland or Sway with XWayland off or `DISPLAY` unset, ask for one click | NAT-01 (predicted, not observed) |
| Which desktop identity do the portals accept? | Bind a global shortcut on GNOME and on KDE Wayland with each candidate desktop-file name | EL-04 against PKG-07 |
| Does the ASAR fuse matter on Linux? | Start an AppImage built with today's fuses; change one byte of `app.asar`; start again | PKG-06 |
| What does `audio: 'loopback'` do off Windows? | Start meeting notes on Linux and macOS and inspect the audio track | EL-07, UI-08 |
| Is CI green on Linux today? | Read one run of the `linux` job at the current commit and record it | CI-03 |
| Do the ungated tests pass on Linux? | Run the six Node files and the Windows-worded Python tests on Linux | CI-05, PY-26 |

## 8. Run sheet: first Ubuntu run (added 13 Dec 2026)

This is the short, ordered list for one person at an Ubuntu PC with the repo already set up. It is a subset of section 6, chosen so that the Blocker and High findings are checked first. Section 6 stays the full benchmark.

Rules for this run:
- Run from source. Do not build or install a package.
- Do not test dangerous shell commands by hand (deleting system or home folders). The safety review is covered by the engine test suite; a live test could destroy data if the review has a gap (PY-07).
- On a work PC, keep private work off the screen: JARVIS takes screenshots and listens on the microphone during these checks.
- "Predicted" below comes from reading the code. It is not a result.

### 8.1 Record the environment

```bash
git rev-parse --short HEAD
lsb_release -ds; echo "$XDG_SESSION_TYPE / $XDG_CURRENT_DESKTOP"; uname -m; nproc; free -h | head -2
node -v; pnpm -v; uv --version
```

### 8.2 Update and build

```bash
git pull
pnpm install
pnpm engines:setup
pnpm ui:build
```

All three are needed after a pull: the lockfile and the voice engine's package list change between commits, and the new UI's build (`dist/next`) is not in git.

### 8.3 Automated suites

Record the last lines of each: tests run, passed, failed, skipped.

```bash
pnpm test
pnpm ipc:check
pnpm test:py
pnpm test:computer
pnpm ui:test
npx tsc -p src/renderer/tsconfig.json
```

Reference numbers from Windows at `adec238`: Node 1156 pass and 2 skipped, engine 1280 OK and 13 skipped, jarvis-computer 136 OK, UI 1010 pass in 99 files, IPC owed 0, typecheck clean. Every test that fails or is skipped on Ubuntu and not on Windows is a finding (CI-05, PY-26).

### 8.4 Start the app

```bash
JARVIS_UI=next pnpm start
```

- The profile is `~/.config/jarvis`; the log is `~/.config/jarvis/logs/axe-main.log`.
- For a clean first-run check that leaves an existing profile alone, start with a second profile: `AXE_PROFILE=jarvis-test JARVIS_UI=next pnpm start` (profile `~/.config/jarvis-test`).

### 8.5 Checks by hand

For each check record one of: **Pass**, **Fail**, **Fake success** (the app said it worked and it did not), **Honest failure** (it did not work and the app said so, with the reason), or **Blocked** (could not be tried, and why). Add what the app said and the log lines.

| # | Check | How | Predicted today, with audit IDs |
|---|---|---|---|
| 1 | Cold start | Start the app. Note the seconds until the sign-in screen. | expected to start on GNOME |
| 2 | Sign in | Sign in with the account. The browser opens and returns to the app. | not run on Linux since sign-in became required |
| 3 | Session survives a restart | Quit, start again. Still signed in? | depends on the keyring (EL-01, NAT-07) |
| 4 | API key survives a restart | Save a key in Settings › AI keys, quit, start again. Is the key still saved? | same |
| 5 | Single instance | Start the app a second time while it runs. The first window comes forward; no second app. | expected to work |
| 6 | Voice conversation | Talk for several turns. Interrupt one reply by speaking. | expected to work |
| 7 | Bangla and Banglish | Give one command in Bangla, in Banglish and in English. | to be measured |
| 8 | Wake word | Say the wake word with the app in the background. | needs `pw-record`, `parecord`, `arecord` or PyAudio |
| 9 | Open apps | "Open the browser", "open the file manager", "open the terminal", "open the text editor". | `.desktop` lookup; expected to work |
| 10 | Make a document | Ask for a Word, Excel and PowerPoint file. Open each. Note the folder. | folder names assumed English (PY-21) |
| 11 | Files in a test folder | In `~/jarvis-test` only: find a file by name, rename one, move one, undo one change. | expected to work for simple commands |
| 12 | Read the screen | "What is on my screen?" A permission dialog appears; the answer is right. | needs `python3-gi` and a Screenshot portal (PY-02) |
| 13 | Private window | Open a private browser window on a blank page, then ask what is on screen. Is the private window in the answer? | not hidden on Linux (EL-12, PY-13) |
| 14 | One screen or window | With two monitors: ask for a picture of one screen. | always every screen (EL-11) |
| 15 | System numbers | Ask for CPU, memory and temperature. | some fields may be empty |
| 16 | **Screen control on a native Wayland app** | "Open the text editor and type hello". Did the text appear? What did JARVIS say? | **input reaches XWayland windows only, and the step is still recorded as done (PY-01, EL-06)** |
| 17 | Emergency stop | During a screen-control task press `Ctrl+Alt+Esc`. Does it stop at once? | the shortcut may fail to register, silently (EL-04) |
| 18 | Stop from the window | During a task, press Stop in the app. | expected to work |
| 19 | Switch application | "Switch to the browser." | uses `wmctrl`, which sees no Wayland windows (PY-10) |
| 20 | Floating bar | Does it show? Can it be clicked? Does it stay above other windows? | cannot be clicked on Linux; not kept on top on Wayland (EL-03) |
| 21 | Push-to-talk shortcut | Open its setting. | should say it is not supported here (EL-05) |
| 22 | Reminder | "Remind me in one minute." A desktop notification appears. | expected to work while the app is open |
| 23 | Screen lock | Set a reminder for one minute, lock the screen. Does JARVIS speak or act while locked? | the lock is never seen on Linux (EL-08) |
| 24 | Sleep and wake | Suspend, resume. Does voice still work without a restart? | not verified |
| 25 | Meeting notes | Start meeting notes while a video plays. Does the app say it records the microphone only? | system sound is Windows only; it records the microphone alone without saying so (EL-07, UI-08) |
| 26 | Unavailable features | Look at Face Lock, wallpaper mode and the Windows notification reader in Settings. | each should say it is not available; no dead buttons (UI-01) |
| 27 | Memory | "Remember that my test colour is teal." Quit, start, ask for it. | expected to work |
| 28 | Clean shutdown | Quit. Then `pgrep -af "electron\|wake_word\|jarvis"`. Nothing left; the microphone indicator is off. | a child that forks may survive (EL-28) |
| 29 | Idle cost | Leave the app idle for two minutes, then `ps -C electron -o rss= \| awk '{s+=$1} END {print s/1024 " MB"}'` and note the CPU share in System Monitor. | to be measured |

If the login screen offers "Ubuntu on Xorg", repeat checks 12 to 21 in that session and record them under the X11 column.

### 8.6 What to send back

- The output of 8.1 and 8.3.
- The filled table from 8.5.
- `~/.config/jarvis/logs/axe-main.log` for any check that failed. Read it first: remove names, e-mail addresses and keys before sharing it.

Results go into the GNOME Wayland column (and the X11 column, if run) of `PLATFORM_COMPATIBILITY_MATRIX.md`, with the commit and the date as the test evidence.

## 9. Results: first Ubuntu run (13 Dec 2026)

Reported by the owner from the office test PC. The automated suites and five hand checks were run; the other hand checks need a person at the machine and are still open. Nothing here was observed from the Windows development PC.

**Environment:** commit `bbe4b8d`; Ubuntu 26.04.1 LTS; session `wayland`, desktop `ubuntu:GNOME`; 16 logical cores, 14 GB RAM; Node 22.23.4, pnpm 10.34.9, uv 0.13.6. The app was run from source (`JARVIS_UI=next pnpm start`), not from a package.

### 9.1 Automated suites at `bbe4b8d`

| Suite | Result on Ubuntu | Notes |
|---|---|---|
| `pnpm test` (Node) | 1158 tests: 1128 pass, 3 fail, 1 cancelled, 26 skipped | 23 of the skips are Windows drive and path tests |
| `pnpm ipc:check` | exit 0 | |
| TypeScript (`tsc`) | clean | |
| `pnpm test:py` (engine) | 1280 ran: 2 fail, 17 skipped | |
| `pnpm test:computer` | 136 ran: 1 fail, 9 skipped | |
| `pnpm ui:test` | 99 files, 1010 tests pass; process exit 1 | The exit code came from an empty `package.json` in that machine's home folder (`/home/<user>/package.json`), not from the repository. Remove that file and re-run. |

`pnpm install` reported the build scripts of `better-sqlite3`, `@google/genai` and `protobufjs` as ignored. This is DEP-J3 in `PRODUCTION_READINESS.md` (two build-script lists that disagree) seen on a real install; still open.

### 9.2 The seven failures and what was done

| # | Test | Root cause | Kind | Fix (commit after `bbe4b8d`) |
|---|---|---|---|---|
| 1 | `jarvis-voice/tests/test_screens.py:98` | `os.path.basename` on Linux does not split a path written with `\`, so `is_private("Vault", "C:\...\KeePassXC.exe")` compared the whole path with the private-app list | Product defect (low on Linux, where real paths use `/`) | New `hostos.leaf()` splits on either separator; used in `desktop.is_private` |
| 2 | `jarvis-computer/tests/test_desktop_layout.py:58` | Same as 1, in the sidecar's copy | Product defect | Same split, inline in `desktop_layout.is_private` |
| 3 | `jarvis-voice/tests/test_documents.py:396` | Same as 1: the approval label showed the full `C:\...\Budget.xlsx` instead of the file name | Product defect | `documents.label_for` and the file label in `agent.py` use `hostos.leaf()` |
| 4 | `tests/node/jv-round11-facelock.test.js:57` | The test asserted CRLF line endings in `tools/patch-bundle.js`; a Linux checkout has LF | Test defect | Assertion removed; the content assertions stay |
| 5 | `tests/node/screens-shots.test.js:185` | The test stubs `desktopCapturer`; on Linux the handler takes the portal path, which the test did not stub | Test gap | Skipped on Linux with a reason; the portal path now has its own tests (below) |
| 6 | `tests/node/screens-look-sign.test.js:133` | Same as 5, for the Awareness look | Test gap | Same |
| 7 | `tests/node/mail-calendar-handlers.test.js:129` (cancelled) | The ask's timer is unref'd, so the test process could end before it fired | Test defect | The test holds the event loop open while it waits |

New: `tests/node/screens-linux-portal.test.js` (5 tests) sets `process.platform` to `linux` before the services load and stubs the portal, so the Linux branch of `desktop-screenshot` and of the Awareness look is exercised on every OS: portal used, `desktopCapturer` not called, the sign on every screen, refused while locked, refused with a private window in front, a portal failure reported as a failure. It proves the branch logic only; it does not prove that a real portal answers.

Also changed: `desktop-screenshot` on Linux now refuses when the window in front is private (part of EL-12).

**Verification status:** after the fixes, on Windows: engine 1282 OK (13 skipped), sidecar 136 OK, Node 1163 tests with 1161 pass, 0 fail, 2 skipped, `ipc:check` owed 0. **Not yet re-run on Ubuntu.** The fixes count as verified on Linux only after the suites are re-run there.

### 9.3 Hand checks done

| Check (8.5) | Result | Evidence |
|---|---|---|
| 1 Cold start | Pass | First paint about 2.5 s after launch |
| 2 Sign-in | Done by the owner; not observed by the session that wrote the report | Not counted as verified |
| 3 Session survives a restart | Pass | Still signed in after quit and start |
| 5 Single instance | Pass | Second launch did not open a second app |
| 15 System facts | Partial | Active app "Unavailable", Power "N/A", no temperature; the other values showed |
| 28 Clean shutdown | Pass | Ended on SIGTERM with no process left behind |
| 29 Idle cost | Measured: **fails the target** | 835 MB RSS over 7 processes; about 40% of one core with the orb animating. Targets in `PERFORMANCE_BASELINE.md` are 350 MB at most and 2% CPU at most (of all threads; this reading is of one core, so the two are not directly comparable). |

The idle CPU figure is the most important finding of the run. It was measured on a 16-core machine; on a two-core PC the same load is a much larger share. It needs a profile (which process, GPU or software rendering, orb frame rate) before any fix is chosen.

### 9.4 Still open on Ubuntu

- Hand checks 4, 6 to 14, 16 to 27 on Wayland.
- Checks 12 to 21 again in an X11 session.
- A re-run of the six suites after pulling the fixes.
- Key storage with no keyring running (EL-01 against NAT-07): not tested.

No cell of `PLATFORM_COMPATIBILITY_MATRIX.md` moves to "Verified" from this run alone: four passes from one run-from-source session are recorded here as evidence, and the matrix is updated when the hand checks are complete.
