# Architecture

Jarvis is an Electron desktop app for Windows and Linux with a Python voice engine beside it. This file says which process does what, how a spoken turn and a tool call travel through them, where data is kept and what goes into a package. The security gates have their own file, `docs/SECURITY.md`.

Version 1 targets Windows (x64) and Ubuntu-based Linux (x64). macOS, Arch packaging, the Android app, Arduino boards ("Boards") and sensor routines were removed from the tree and are not supported.

## Processes

| Process | Code | Started by | Talks to the others through |
|---|---|---|---|
| Main | `electron/main.js`, `electron/main/`, `electron/services/`, `electron/platform/` | the user | owns every other process |
| Interface | `src/renderer/` (React, built to `dist/next/`) | main, in the main window | IPC through `electron/preload.js` |
| Cockpit | `src/cockpit/` (built to `dist/cockpit/`), `electron/services/cockpit-link/`, `electron/cockpit-preload.js` | main, only when the cockpit is switched on (Settings; off by default) | its own preload; reads through a fixed set of the main handlers |
| Voice engine | `jarvis-voice/server.py`, `jarvis-voice/jarvis_voice/` | main (`electron/services/voice-beta-manager.js`) when a voice session or a task needs it | HTTP and WebSocket on `127.0.0.1`, a per-launch token; JSON lines on stdout |
| Brain | the Claude Code CLI, driven by the engine through the Claude Agent SDK (`jarvis_voice/agent.py`, `agent_sdk.py`) | the engine | in-process tool servers the engine registers |
| Screen helpers | `jarvis-computer/` (the HUD shown during screen work, the real-Esc guard, Linux window, screenshot and shortcut helpers) | main and the engine, as separate short-lived Python processes | arguments and stdout |
| Wake word | `wake_word_bg.py` | main (`electron/main/wake-word.js`) | JSON lines on stdout |
| Phone page | `phone/` (a web page, installable on a phone's home screen) | the phone's browser | the account service and WebRTC to the interface; requests are judged in main (`electron/services/devices/`) |

### Main process

`electron/main.js` (about 1,260 lines) sets the profile folder, the single-instance lock, the windows and the start-up order. The rest of what used to be in it lives in `electron/main/`:

| Module | What it holds |
|---|---|
| `bootstrap/jarvis-bootstrap.js`, `legacy-profile.js`, `wipe-gate.js` | profile and data folder names, moving an older profile, the "delete all my data" gate at start |
| `build-services.js` | creates every service and wires them together |
| `main-handlers.js` | the IPC handlers that need main's own state |
| `ipc/*-handlers.js`, `ipc/index.js` | one file of IPC handlers per feature |
| `ipc/validate.js`, `ipc/channel-checks.js` | argument checks shared by the handlers |
| `session-setup.js` | the page's content security policy, token and key swaps, permission handlers, Local-only refusals |
| `nav-guard.js` | the navigation and pop-up rules for every window |
| `notify-reminders.js`, `status-sources.js`, `wake-word.js`, `shutdown-runner.js` | reminders, the status panel's sources, the wake word listener, shutdown |
| `shared/paths.js` | fixed file names inside the profile folder |

`electron/services/` holds the features (memory, notes, skills, Face Lock, People in `identity/`, the phone link in `devices/` and `phone-server.js`, routines, the Jarvis Browser in `browser/`, connectors in `mcp/`, the safety rule table in `safety/`, and so on). `electron/platform/` is the per-system layer: Windows and Linux adapters behind one contract (`platform-contract.json`, `capabilities.js`). `tools/platform-guard.js` and its test keep direct reads of the operating system outside that layer from growing.

### Preload and IPC

The interface has no Node access. `electron/preload.js` exposes a fixed allowlist of channels; `node tools/check-ipc.js` fails when a channel in the allowlist has no handler or a handler has no allowlist entry (444 channels today). The channels are listed in `docs/IPC_CHANNELS.md`. Every handler is registered through the sender gate (`electron/services/ipc-sender-gate.js`), so a request is served only from the top frame of one of the app's own pages, and only when Face Lock, sign-in and People's rules let that channel through.

The interface never holds a provider key or the engine's token. It sends placeholders; main swaps in the real value on the way out, only for the provider's own host or the engine's own port (`electron/services/key-proxy.js`, `engine-auth.js`).

### Voice engine

`jarvis-voice/server.py` binds `127.0.0.1` on a port chosen at start and refuses any request without the launch's token, a wrong Host header or an oversized body. Inside `jarvis_voice/`:

- speech in and out: `pipeline.py`, `ears.py`, `turns.py`, `tts_gemini.py`, `offline_voice.py`
- the brain: `agent.py` and the `agent_*.py` files, `brain_ladder.py`, `providers.py`, `provider_health.py`, `model_catalog.py`, `gemini_relay.py`
- tools the brain can call: `screen.py`, `hands.py`, `windows_tools.py`, `linux_hands.py`, `apps.py`, `browser.py`, `browser_ui.py`, `chrome.py`, `notes.py`, `documents.py`, `research.py`, `connectors.py`, `tasks/`, `vision/`, and `bridge.py`, which reaches tools that live in the app
- gates in front of those tools: `safety.py` with its parts (`safety_words.py`, `safety_text.py`, `safety_paths.py`, `safety_shell.py`, `safety_tools.py`, `safety_asks.py`), `approval.py`, `taint.py`, `outbound.py`, `url_gate.py`, `key_gate.py`, `identity_gate.py`, `skill_perms.py`, `local_only.py`
- checks on what the brain says it did: `honesty.py`, `verify_done.py`, `action_checks.py`
- the work desk (typed tasks with their own conversation): `work.py`

The Python environments are built by `node tools/setup-runtimes.js` (uv) from the `requirements.lock.txt` files: `voice-runtime/`, `computer-runtime/` and `wake-runtime/`.

## A voice turn

1. The interface captures the microphone and sends audio to the engine over a loopback WebRTC connection; typed chat goes over the same connection's data channel (`src/renderer/services/voiceSession.ts`, engine `pipeline.py`).
2. The engine turns speech into text (`ears.py`; a cloud model when a key is there, the installed offline models otherwise) and decides when the person has finished (`turns.py`).
3. The text, with memory context the app supplies, goes to the brain (`agent.py`). Which model answers is chosen by `brain_ladder.py` from the user's settings and the health of each provider.
4. The reply streams back sentence by sentence. A sentence that claims finished work is held until the turn's record shows a matching tool succeeded (`honesty.py`, `verify_done.py`).
5. The text is spoken (`tts_gemini.py` or `offline_voice.py`) and shown in the chat.

The wake word listener and push-to-talk only start or unmute a session; they do not carry the conversation.

## A tool call

1. The brain asks for a tool. The Agent SDK calls the engine's gate before anything runs (`agent_gate.py`).
2. The gate makes one decision from People's answer when People is on (`identity_gate.py`, answered by main; an allow from People skips none of the engine's own checks), the hard rules (`safety.review_tool`), the rules of a running skill (`skill_perms.py`), the key-press, outbound-data and web-address checks, and the taint gate. The outcome is allow, ask, redo or deny; a failure to decide is never an allow.
3. "Ask" shows a question on the approval banner in the interface (`approval.py`, `electron/services/approval-requests.js`). No answer within the time limit is a no.
4. The tool runs in the engine, or, for a tool that lives in the app (memory, web search, screenshots, notes and similar), the engine sends a `jarvis-tool-call` message over the session's data channel, the app runs it and posts the answer back (`bridge.py`).
5. The result is recorded for the turn, so the reply can only claim what happened, and returned to the brain as data.

Stop and the emergency stop (Ctrl+Alt+Esc, the HUD's stop, the floating window's Stop, a spoken stop) all end in `electron/services/emergency-stop.js` and the engine's `stop_all.py`.

## Where data lives

| What | Where |
|---|---|
| Profile: settings, encrypted keys, chats (`chats.json`), logs, the engine's own folder (`voice-beta-agent/`), backups made before a new version first runs | Windows `%APPDATA%\jarvis`; Linux `~/.config/jarvis` |
| Memory database (`memory.db`, SQLite with full-text search and embeddings) and its own backups | `memory/` inside the profile |
| File memory (notes the memory keeps as files) | Windows `%APPDATA%\Jarvis\Memory`; Linux `~/.config/Jarvis/Memory` |
| Memory backup mirror (second copy of the newest backups; on by default, switch on the Memory page) | `Documents\Jarvis Data\memory-backups` |
| The data folder: the persona file (`SOUL.md`), `MEMORY.md`, skills, the usage log | `Documents\Jarvis Data` |
| Reminders that fire while the app is closed | Windows Task Scheduler folder `\Jarvis`; Linux systemd user timers `jarvis-reminder-*` |
| Provider keys, Face Lock and People prints | encrypted through the system's secure store (Electron safeStorage: DPAPI on Windows, the keyring on Linux) |

A development build can run as a separate profile: `AXE_PROFILE=<name>` gives it its own profile folder, and a smoke run keeps its data folder inside that profile. Account data (sign-in, phone link, synced notes and to-dos, licence) is on the owner's account backend; the SQL for it is in `supabase/`.

## Packaging

`electron-builder.yml` packs `electron/`, `dist/`, `phone/` and `package.json`, and adds as resources the engine (`jarvis-voice/`), the screen helpers (`jarvis-computer/`), `extensions/`, `wake_word_bg.py`, the three Python environments, a staged copy of Python, the licence notices and the legal pages. Nothing from `docs/` is shipped. The speaker model People needs is not in the package.

| Target | Output |
|---|---|
| Windows | NSIS installer, x64: `release/Jarvis-Setup-<version>.exe` (`pnpm dist`) |
| Linux | `tar.gz` and `deb`, x64 (`pnpm dist:linux`, built on Linux) |

Builds are unsigned and nothing is published. There is no update channel: `electron/services/update-signature.js` holds no release key and refuses every update, and Settings, About says updates are not available yet. `pnpm package:check` (`tools/check-package.js`) fails an unpacked build that holds development tools, a package the licence rules leave out, no third-party notices, or no interface or cockpit files.

## Related files

- `docs/SECURITY.md`: the gates and the open findings
- `docs/TESTING.md`: the suites and how to run them
- `docs/KNOWN_LIMITATIONS.md`: what is not verified and what is off
- `docs/ENVIRONMENT.md`: every environment switch
- `docs/IPC_CHANNELS.md`: every IPC channel
