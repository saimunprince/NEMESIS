# Jarvis — build status

> Historical, kept for reference. This is the build status of 1 December 2026. The "Test harness" table is still in use. Electron is now 45.6.0, the phone remote exists, and the current state is in `docs/history/MASTER_IMPLEMENTATION_STATUS.md`.

## Done

| Area | State |
|---|---|
| Main process | `electron/main.js` satisfies the full preload allowlist (`node tools/check-ipc.js` → 0 owed) |
| Runtimes | `node tools/setup-runtimes.js` builds `python-runtime`, `voice-runtime`, `computer-runtime`, `wake-runtime` with uv (Python 3.11) |
| Local mode | local account and bring-your-own-keys access; keys encrypted with the OS key store |
| Product rules | no billing/subscription, no vendor/team/people information; enforced by `tools/patch-bundle.js` (bundle) and the hider at the end of `electron/preload.js` |
| Onboarding | name → character → persona → about you → memory → app; contact capture, survey, sign-in and payment steps removed |
| Notes and To-dos | `electron/services/local-data.js` — a local store on 127.0.0.1 that answers the renderer's table calls; data in `<profile>/local-data.json` |
| Network | requests to the placeholder domain `jarvis.local` are cancelled in the main process |
| Packaging | `pnpm dist` → `release/Jarvis-Setup-<version>.exe` (NSIS, per-user, engines and runtimes under `resources/`) |

## Verified through the test harness

Onboarding end to end, guided tour, every main panel and Settings tab, Classic chat (Gemini Live), New voice engine start, a PC task (file created), Notes/To-do create and list.

## Test harness

Environment variables for `electron .`:

| Variable | Effect |
|---|---|
| `AXE_SMOKE=1` | probe services, save `logs/smoke.png`, quit after `AXE_SMOKE_MS` |
| `AXE_PROFILE=<name>` | separate profile folder under `%APPDATA%` |
| `AXE_SMOKE_SKIP_ONBOARDING=1`, `AXE_SMOKE_SEED='{json}'` | seed localStorage (`jarvis_voice_lane`: `standard` or `beta`) |
| `AXE_SMOKE_STEPS=<file>` | JSON list of `{ at, js, shot }` — run JS in the page and save `logs/step-<shot>.png` |
| `AXE_SMOKE_CHAT`, `AXE_SMOKE_CHAT_AT` | type a message into the chat box |
| `AXE_SMOKE_TASK`, `AXE_SMOKE_VOICE=1` | run a PC task / warm the voice engine |
| `AXE_SMOKE_AWARENESS=1` | let Awareness start as the profile's setting says; without it a smoke run does not start Awareness, so it makes no model calls of its own (`electron/services/smoke-gates.js`) |

Set the variables with `export` first (or `cross-env`, as `pnpm smoke` does). Started as `env VAR=... electron.exe .` from Git Bash, Electron exited at once (seen 15 Dec 2026).

The first HUD shows the guided tour: click Skip in a step before typing.

After `pnpm install`, Electron's installer may leave `node_modules/.pnpm/electron@34.5.8/node_modules/electron/dist` with only `locales/`. Extract the cached `electron-v34.5.8-win32-x64.zip` there and write `electron.exe` (no newline) into `path.txt`.

## Linux

Runs from the source tree on Ubuntu 26.04 (Wayland): see README "Linux" and the changelog entry of 3 December 2026. The profile folder is `~/.config/jarvis` (`AXE_PROFILE` works the same). Electron's binary arrives through `pnpm install` on Linux; the manual extract step above is for Windows.

## Open

- Linux: mouse / keyboard control through the remote-desktop portal (Wayland), a Linux installer (AppImage or deb: `tools/prepare-dist.js` and `electron-builder.yml` are Windows only), and the features listed as "Not on Linux yet" in the changelog.
- Real domain and update feed (placeholder `jarvis.local`; auto-update is stubbed).
- Code signing certificate (the installer is unsigned).
- Hands-on checks that need a person at the PC: microphone conversation, floating character, gesture control, Face Lock enrolment.
- Phone remote is hidden: it needs a hosted backend.
