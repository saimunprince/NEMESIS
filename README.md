# Jarvis

A voice-first desktop assistant for Windows, with Linux support (see "Linux" below). It talks, remembers, sees your screen when asked, and does real tasks on your PC. It runs on your own API keys. Signing in is optional: an account on the owner's own backend links the phone remote and syncs notes and to-dos (see `docs/PARITY.md`).

## Run

```
pnpm install            # then extract Electron's binary if its dist/ is empty (see docs/PLAN.md)
pnpm engines:setup      # builds the Python runtimes with uv (voice, computer, wake word)
pnpm start
```

On first run the app walks you through name, character and memory. Add a Google Gemini key under Settings → AI Engine; OpenRouter and Anthropic keys are optional.

## Linux

Tested on Ubuntu 26.04 (GNOME on Wayland). The same three commands run it; `pnpm linux:desktop` adds Jarvis to the app launcher with its name and icon (`--remove` takes it away).

```
pnpm install
pnpm engines:setup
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
| Mouse and keyboard control | X11 only: on a Wayland session clicks and typing reach XWayland windows, not native Wayland ones |
| Not available | Face Lock, the push-to-talk global shortcut, the wallpaper mode, the on-screen HUD during computer control, reminders while Jarvis is closed, the brain's own screen hands in the New lane, the installer (`pnpm dist` builds the Windows one only) |

## Build the installer

```
pnpm dist               # release/Jarvis-Setup-<version>.exe
```

## Layout

| Path | What |
|---|---|
| `electron/main.js` | main process: windows, local account, settings, keys, service wiring |
| `electron/services/` | voice engine manager, memory, awareness, face lock, gestures, push-to-talk, local Notes/To-do store |
| `electron/services/linux-desktop.js`, `jarvis-computer/portal_screenshot.py`, `linux_windows.py`, `x11_auth.py` | Linux: apps, windows and screenshots |
| `electron/preload.js` | the IPC allowlist the renderer may call, plus the hider for controls the product does not have |
| `dist/` | classic renderer bundle (patched by `tools/patch-bundle.js`) |
| `src/renderer/` | new UI with its own source (React + Vite), built to `dist/next/`; classic is still the default |
| `jarvis-voice/`, `jarvis-computer/`, `wake_word_bg.py` | Python engines |
| `tools/` | `setup-runtimes.js`, `patch-bundle.js`, `prepare-dist.js`, `check-ipc.js` |

## Test

`pnpm test`, `pnpm test:py` and `pnpm test:computer` run the unit tests (Windows and Linux); `pnpm ui:test` runs the new UI's tests and `pnpm ipc:check` checks that every channel has a handler. `pnpm smoke` boots the app, probes every service and saves a screenshot. Scripted walks use `AXE_SMOKE_STEPS` (see `docs/PLAN.md`).

What each suite covers is in `docs/TESTING_STRATEGY.md`. The results of the last run and the overall state are in `docs/MASTER_IMPLEMENTATION_STATUS.md` (section "Current state"); things not yet settled are in `docs/OPEN_QUESTIONS.md`. The current upgrade plan and its task tracker are `docs/IMPROVEMENT_ROADMAP.md` and `docs/IMPLEMENTATION_STATUS.md`; the audit behind them is `docs/REPOSITORY_AUDIT.md`.

## Product rules

- The product is named Jarvis.
- No billing, subscription, plans or payment anywhere.
- No third-party vendor, team or personal information anywhere.
