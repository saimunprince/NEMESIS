# Jarvis

A voice-first desktop assistant for Windows, with Linux support (see "Linux" below). It talks, remembers, sees your screen when asked, and does real tasks on your PC. It runs on your own API keys. Signing in is required when the build has an account server (the owner's own backend): the interface opens only for a signed-in Jarvis account (owner's decision, 9 Dec 2026; `electron/services/signin-gate.js`), and the account links the phone remote and syncs notes and to-dos (backend SQL in `supabase/`). A build without an account server offers "Continue on this PC only".

## Run

```
pnpm install
pnpm engines:setup      # builds the Python runtimes with uv (voice, computer, wake word)
pnpm ui:build           # builds the interface and the cockpit into dist/ (not committed; needed before the first start and after every pull)
pnpm start
```

Needs Node 22 or newer, pnpm 10 (the version is in `package.json`, `packageManager`) and `uv` on PATH. `pnpm dev` is `pnpm ui:build` followed by a start in development mode.

On first run the app walks you through name, character and memory. Add a Google Gemini key under Settings → AI keys; OpenRouter and Anthropic keys are optional.

## Linux

Tested on Ubuntu 26.04 (GNOME on Wayland). The same four commands run it; `pnpm linux:desktop` adds Jarvis to the app launcher with its name and icon (`--remove` takes it away).

```
pnpm install
pnpm engines:setup
pnpm ui:build
pnpm start
pnpm linux:desktop      # optional
```

Needs: Node 22+, `uv`, and a desktop session. Optional system packages: `tesseract-ocr` (screen reading for computer control), `playerctl` (pause / next for music and video), `portaudio19-dev` (lets the wake word use PyAudio; without it the microphone is read through `pw-record` / `parecord` / `arecord`).

What differs from Windows:

| Area | On Linux |
|---|---|
| Brain's shell | Bash instead of PowerShell; the prompts and the safety rules follow (system folders, `sudo`, `mkfs`, `crontab`, autostart files, the keyring) |
| Screenshots | through the desktop portal, so they work on Wayland |
| Open app, window list, focused window | `.desktop` entries and the accessibility service |
| Media keys | `playerctl` |
| Start at sign-in | `~/.config/autostart/jarvis.desktop` (installed build; a dev run only remembers the switch) |
| The brain's screen hands | on Wayland through the RemoteDesktop and ScreenCast portal (the desktop asks once); not on X11 or wlroots desktops |
| Face Lock | needs a keyring (the face numbers are stored through it) |
| Living wallpaper | GNOME only, through a small shell extension |
| Reminders while Jarvis is closed | systemd user timers (installed build) |

Per-feature status on each desktop is in `docs/PLATFORM_COMPATIBILITY_MATRIX.md` and `docs/LINUX_SUPPORT.md`.

## Build and release

Nothing is released automatically. An installer is built on the system it is for, checked, and handed over by hand.

```
pnpm install
pnpm engines:setup      # the Python runtimes the installer bundles (python, voice, computer, wake)
pnpm test:all           # every suite; see "Test"
pnpm dist               # Windows: release/Jarvis-Setup-<version>.exe (NSIS, x64)
pnpm dist:linux         # Linux, built on Linux: release/Jarvis-<version>-linux-x64.tar.gz and release/Jarvis-<version>-linux-amd64.deb
pnpm dist:arch          # Arch Linux package (pacman target), built on Arch; not yet built on Arch
pnpm dist:mac           # macOS: release/Jarvis-<version>-mac-arm64.dmg, Apple Silicon only, built on an Apple Silicon Mac; not yet run on a Mac
pnpm package:check      # checks the unpacked build under release/ (or the folder you name)
```

Every `dist` script first builds the interface and the cockpit (`pnpm ui:build`) and stages a real copy of Python and the licence notices (`tools/prepare-dist.js`, which stops when a runtime is missing). The version comes from `version` in `package.json`; `release/` is not committed. `pnpm package:check` fails a build that holds development tools, a package the licence rules leave out, no third-party notices, or no interface or cockpit files.

CI (`.github/workflows/ci.yml`) runs on pull requests, on pushes to `main`, `cockpit-link` and `production-readiness-*` branches, and by hand (Actions > CI > Run workflow). It runs the tests, builds the Windows installer and an unpacked Linux build and runs the package check on both; it publishes nothing and keeps no installer. `.github/workflows/macos.yml` runs by hand only.

Still done by hand:

- **Signing.** Every build is unsigned; no certificate exists. Windows: electron-builder signs when `CSC_LINK` and `CSC_KEY_PASSWORD` are set in the environment of `pnpm dist`. macOS: the variables are listed in `electron-builder.yml` above `mac:`; without them `pnpm dist:mac` says "UNSIGNED build".
- **Update keys.** There is no updater. `electron/services/update-signature.js` refuses every update until the owner makes a release key and puts its public half in `RELEASE_KEYS`.
- **Install test.** Installing, upgrading and uninstalling on a clean PC of each system (`docs/production/INSTALLATION_FINAL_REPORT.md`).
- **Handing it over.** Copying the file from `release/` to the customer.

What each package was checked on is in `docs/CROSS_PLATFORM_TESTING.md` and `docs/PLATFORM_COMPATIBILITY_MATRIX.md`.

## Uninstall

**Windows.** Settings > Apps > Jarvis > Uninstall. The uninstaller also removes the reminder tasks Jarvis put in Task Scheduler (folder `\Jarvis`, tasks `reminder-*`) and the "start with Windows" entry (`build/installer.nsh`, INS-03). An update does not remove them. Your data stays: `%APPDATA%\jarvis` (settings, encrypted keys, memory, chats) and `Documents\Jarvis Data`. Delete those two folders by hand if you want them gone. Not checked on a real uninstall yet (INS-01).

**Linux.** Removing the `.deb` (`sudo apt remove jarvis`) or the unpacked `.tar.gz` folder cannot reach your home folder, so run these as your own user first, while Jarvis is closed:

```
# reminders that fire while Jarvis is closed (systemd user timers)
systemctl --user stop 'jarvis-reminder-*.timer'
rm -f ~/.config/systemd/user/timers.target.wants/jarvis-reminder-*.timer
rm -f ~/.config/systemd/user/jarvis-reminder-*.timer ~/.config/systemd/user/jarvis-reminder-*.service
systemctl --user daemon-reload
# start at sign-in
rm -f ~/.config/autostart/jarvis.desktop
# living wallpaper extension (GNOME only)
gnome-extensions disable jarvis-wallpaper@nemesis.local; rm -rf ~/.local/share/gnome-shell/extensions/jarvis-wallpaper@nemesis.local
# the app's helper environments
rm -rf ~/.local/state/jarvis/venvs
```

If `XDG_CONFIG_HOME` or `XDG_STATE_HOME` is set, use those folders in place of `~/.config` and `~/.local/state`. Your data stays in `~/.config/jarvis` and `~/.config/Jarvis/Memory`; delete them by hand if you want them gone. `pnpm linux:desktop --remove` takes away the launcher entry of a source checkout.

## Layout

| Path | What |
|---|---|
| `electron/main.js` | main process: windows, local account, settings, keys, service wiring |
| `electron/services/` | voice engine manager, memory, awareness, face lock, gestures, push-to-talk, local Notes/To-do store, licence and manual payment (`billing.js`) |
| `electron/platform/` | the per-OS layer (Windows, Linux, macOS adapters, capability table) |
| `electron/services/linux-desktop.js`, `jarvis-computer/portal_screenshot.py`, `linux_windows.py` | Linux: apps, windows and screenshots |
| `electron/preload.js` | the IPC allowlist the renderer may call |
| `src/renderer/` | the interface, with its own source (React + Vite), built to `dist/next/` |
| `src/cockpit/`, `electron/cockpit-preload.js` | the cockpit (the second interface, off by default): its page and PC side, built to `dist/cockpit/`, and its preload |
| `dist/` | files the interface loads as they are: the face and hand models, tour voice lines, icons; `dist/next/` and `dist/cockpit/` are build output and not committed |
| `jarvis-voice/` | the Python voice engine and the brain's tools |
| `jarvis-computer/` | Python helpers for the screen: the HUD shown during screen work, the real-Esc guard, the Linux window list, screenshot and shortcut portal helpers |
| `wake_word_bg.py` | the wake word listener |
| `phone/`, `android/` | the phone remote page and the Android companion app |
| `extensions/` | the Chrome extension and the GNOME wallpaper extension |
| `supabase/` | SQL the owner runs on the account backend |
| `tools/` | runtime setup, build, IPC check, package check, benchmarks, eval runner, skill developer kit |
| `docs/` | plans, audits, licences and provenance; `docs/qa/` is the current state, `docs/history/` older records |

## Test

`pnpm test`, `pnpm test:py` and `pnpm test:computer` run the unit tests (Windows and Linux); `pnpm ui:test` runs the new UI's tests, `pnpm cockpit:check` type-checks the cockpit (its tests are part of `pnpm test`) and `pnpm ipc:check` checks that every channel has a handler. `pnpm smoke` boots the app, probes every service and saves a screenshot. Scripted walks use `AXE_SMOKE_STEPS` (see `docs/TESTING_STRATEGY.md`, "Smoke harness variables").

`pnpm test:all` runs all of them. What each suite covers is in `docs/TESTING_STRATEGY.md`. The overall state, the totals of the last full run, the open defects and the owner's open decisions are in `docs/qa/FINAL_QA_REPORT.md`.

## Product rules

- The product is named Jarvis.
- Billing is a one-time lifetime licence, paid by hand with one of the payment methods the owner lists in the backend (for example bKash, Nagad, Rocket, Upay or a bank transfer), through the owner's own backend: the user sends the money, uploads the receipt in the app, and the owner approves it in the dashboard (`electron/services/billing.js`, `src/renderer/features/billing`, `supabase/billing.sql`). There is no subscription and no card payment. The app stays free for everyone unless the owner turns on `licence_required` in the backend; a licence covers a set number of PCs (3 unless the owner sets another number), and signing out frees the PC's place.
- The project is private and not released; what would block a release is listed in `docs/LICENSING_AND_ATTRIBUTION.md`, section "Update, 19 Dec 2026: release blockers at edb84bb (remediation S06)".
- No third-party vendor, team or personal information anywhere.
