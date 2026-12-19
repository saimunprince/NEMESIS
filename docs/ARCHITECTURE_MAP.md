# Jarvis (NEMESIS) — Architecture Map

For an engineer new to the codebase. Rewritten 3 Dec 2026 from the code on `main` (commit `e64eab8` plus the uncommitted working tree); corrected 4 Dec 2026 for the changes up to `7b57211` (new UI source, memory schema v4, engine token, Linux); corrected 14 Dec 2026 for the removal of the classic interface (`6d56822`) and of 13 main-process handlers only it called (`bf2a054`); corrected 19 Dec 2026 (remediation DOC01) for the 118 channels removed in `c82827e`, see "Update 19 Dec 2026" at the end of section 11. Paths are repo-relative. Line numbers are avoided on purpose; function names are given instead.

Companion documents: [SYSTEM_BOUNDARIES.md](SYSTEM_BOUNDARIES.md) · [DATA_FLOW.md](DATA_FLOW.md) · [THREAT_MODEL.md](THREAT_MODEL.md) · [IPC_CHANNELS.md](IPC_CHANNELS.md).

Three things to know before reading anything else:

1. **One renderer.** The UI has its own source: React + Vite + TypeScript in `src/renderer/`, built to `dist/next/` (not in git). Every window loads `/next/index.html`. The earlier *classic* UI (a prebuilt bundle with no source, patched by `tools/patch-bundle.js`, with extra UI drawn by `electron/preload.js`) was removed on 14 Dec 2026, and the switch between the two (`ui:get` / `ui:set`) with it. `electron/preload.js` is now the IPC allowlist only.
2. **One assistant engine, two lanes.** All model work runs in the Python voice engine (Pipecat + Claude Agent SDK) or in main; the page's own code sends nothing to a model provider. The *New* lane is a typed or spoken conversation with the engine. The *classic lane* is the work desk: a typed job goes through `voice-beta:work-task` to the same engine brain (`work.py`, run mode `classic`). Gemini Live running inside the page (the old Classic voice) was removed with the classic UI. In this document "New lane" means the engine's voice pipeline.
3. **Many source comments are in Roman Urdu / Hindi.** Identifier names are English; this document uses the code's own names.

## 1. Process map

```
                 ┌───────────────────── Electron main (electron/main.js) ─────────────────────┐
                 │ IPC sender gate · session CSP + key proxy · services{} · supervisor · logs │
                 │ HTTP 127.0.0.1:47821 (pages + /__api bridge) · local-data 127.0.0.1:random │
                 └─┬──────────┬──────────────┬──────────────┬──────────────┬──────────────┬───┘
   IPC (allowlist  │          │ spawn, HTTP  │ spawn, NDJSON│ spawn, JSON  │ hidden       │ HTTPS LAN :47899
   + sender gate)  │          │ + token,     │ stdin/stdout │ lines stdout │ BrowserWindow│ Supabase REST
                   ▼          ▼ stdout events▼              ▼              ▼              ▼ + Web Push
 ┌──────────────────────┐ ┌──────────────────────┐ ┌───────────────┐ ┌──────────────┐ ┌───────────┐ ┌──────────────┐
 │ Renderer windows     │ │ Voice engine         │ │ Computer      │ │ Wake word    │ │ Web agent │ │ Phone PWA    │
 │ main, info panels,   │ │ jarvis-voice/        │ │ sidecar       │ │ wake_word_bg │ │ session   │ │ phone/       │
 │ browser, presence,   │ │ server.py (FastAPI)  │ │ jarvis-       │ │ .py          │ │ "jarvis-  │ │ (Cloudflare  │
 │ gesture HUD          │ │ 127.0.0.1:random     │ │ computer/     │ │              │ │ web-agent"│ │ Pages / LAN) │
 │ sandbox + preload    │ │  └ Claude Code CLI   │ │ runner.py     │ │              │ │ no preload│ │              │
 └───┬──────────────────┘ │    child processes   │ │ + HUD, Esc    │ └──────────────┘ └───────────┘ └──────┬───────┘
     │ WebRTC + HTTP      └──────────▲───────────┘ │   guard       │                                       │
     │ (engine URL; main adds token) │             └───────────────┘        Supabase realtime "remote-<uid>"│
     └───────────────────────────────┘                                      WebRTC audio  ◄────────────────┘
     (no wss / https from the page's own code to Gemini or OpenRouter since 14 Dec 2026; main's key-swap hook is still installed)
```

## 2. Component table

Trust levels: **T0** full user privilege, our code · **T1** our code, but driven by model output (treat every decision as attacker-influenced) · **T2** our code in a sandbox, shows model- and web-supplied content · **T3** untrusted content / third party.

| Component | Responsibility | Entry file | Talks to | Trust |
|---|---|---|---|---|
| Electron main | Windows, IPC, session policy, key store, services, child supervision, logs | `electron/main.js` | everything below | T0 |
| Preload | IPC allowlist (`electronAPI`); also exposes the owner's config read once at load (`jarvisConfig`) and the zoom helpers. It draws no UI since 14 Dec 2026 | `electron/preload.js` | main (IPC) | T0 code running beside T2 page |
| Renderer | The whole UI (chat, work desk, Settings, Memory, Skills, Character, Visual Hub, Your World, Notes / To-dos, first-run setup, sign-in, Face Lock, approval banner, panels); WebRTC peer for the engine; runs the brain's app tools (`services/tools/`) | `src/renderer/` → `dist/next/index.html` | main (IPC), voice engine (HTTP + WebRTC on loopback; main adds the token), the notes / to-dos tables (Supabase when signed in, else the local-data server), the page server's `/__api` bridge | T2 |
| Visual Hub page | Model-written HTML shown in a `sandbox="allow-scripts"` srcdoc iframe | generated at run time | nothing (frame navigation blocked by `services/frame-guard.js`) | T3 |
| Voice engine | Speech pipeline, the agent brain, tools, tasks, research, browser tools, offline voice, model catalogue | `jarvis-voice/server.py` | main (HTTP in, stdout events out), model providers, Claude Code CLI children, web (safe_fetch) | T1 |
| Claude Code CLI | The agent loop and built-in tools (PowerShell, Read, Write, Edit, Grep, Glob, WebFetch, Cron*) | bundled with `claude-agent-sdk` in `voice-runtime/venv` | provider API or the engine's Gemini relay; the user's shell and files | T1 |
| Computer sidecar | Agent S3 screen control: screenshot → plan → mouse / keyboard; UI Automation first | `jarvis-computer/runner.py` (+ `uia.py`, `action_guard.py`, `action_safety.py`, `esc_guard.py`, `overlay_hud.py`) | main (NDJSON), OpenRouter (BYOK) or a gateway URL | T1 |
| Wake word | Listens for "Hey Jarvis"; offline keyword spotter, online fallback | `wake_word_bg.py` | main (stdout JSON); Google speech only in online mode | T0 code, hears T3 audio |
| Web agent | Hidden browser the brain drives through `browse_*` tools | `electron/services/web-agent.js` | public web only | T2 (shows T3) |
| Memory Core | SQLite FTS5 + optional embeddings; facts with valid-from / valid-to and entity links (schema v4); secrets redaction; backups | `electron/services/memory/service.js` | user's Ollama (`/api/embed`); `memory:llm-request` to the page for a model call (main still sends it; since 14 Dec 2026 no listener was found in `src/renderer`) | T0 |
| File memory | Markdown notes per account; also the SDK's auto-memory folder | `electron/services/file-memory/service.js` | engine (folder path) | T0 |
| Visual memory / faces | Photo memories; face recognition templates | `electron/services/visual-memory/service.js`, `faces.js` | — | T0 |
| Face Lock | App lock by face or PIN | `electron/services/facelock-manager.js`, `facelock-core.js` | — | T0 |
| Key store / key proxy | Encrypted key files; placeholder keys for the page | `electron/services/key-store.js`, `key-proxy.js` | OS secure storage | T0 |
| Local data | PostgREST-style notes / to-dos server when signed out | `electron/services/local-data.js` | renderer | T0 |
| API bridge | `/__api/submit-feedback`, `interview`, `get-payment-config` on the page server | `electron/services/api-bridge.js` | Supabase | T0 |
| Cloud account, billing, events, app-config | Supabase sign-in, licence, usage events, owner config | `electron/services/cloud-account.js`, `billing.js`, `events.js`, `app-config.js` | Supabase | T0 |
| Phone server / push | LAN HTTPS page for the phone; Web Push; device list; task feed | `electron/services/phone-server.js`, `phone-push.js` | phones on LAN, Supabase, push services | T0 |
| Phone PWA | Remote microphone, to-dos, notes, notifications | `phone/app.js`, `phone/sw.js` | Supabase (auth, realtime, tables), WebRTC to the PC | T2 (other device) |
| Reminders | In-app watcher + Windows scheduled tasks | `electron/services/reminder-watch.js`, `os-reminders.js`, `voice-reminders.js`, `cron.js` | Task Scheduler (`schtasks.exe`) | T0 |
| Notify centre, hardware monitor | One alert path with quiet hours; battery / disk / CPU alerts | `electron/services/notify-center.js`, `hardware-monitor.js` | OS notifications, phone push | T0 |
| Awareness | Focused-app timeline, away / back, optional screenshot | `electron/services/awareness-manager.js` | PowerShell focus watcher (Windows); accessibility-service watcher (Linux) | T0 |
| Desktop read-outs | Screenshots (`desktop-screenshot`). The screen size, active window and window list channels went in `c82827e` (14 Dec 2026); the mouse, keyboard, scroll and open-app channels and `main/ipc/whatsapp-handlers.js` were removed on 14 Dec 2026 too | `electron/services/desktop-manager.js` | robotjs (screen size), `screenshot-desktop` | T1 (model-driven) |
| Presence, gestures, push-to-talk | Floating orb / wallpaper, hand-gesture mouse, global shortcut | `electron/services/desktop-presence.js`, `gesture-control.js`, `push-to-talk.js` | own windows, PowerShell helpers | T0 |
| Policies | Path, command, URL, fetch rules. `command-policy.js` is now used only for the command line of a local MCP connector (`mcp/connectors.js`); `safe-fetch.js` by `page-watch.js`, `mail-calendar/ics-sources.js` and `web-agent.js`. `process-policy.js` was removed on 14 Dec 2026 | `electron/services/fs-policy.js`, `command-policy.js`, `url-guard.js`, `path-guard.js`, `safe-fetch.js`, `frame-guard.js` | — | T0 |
| Logging | Main log, security log, redaction | `electron/services/log.js`, `log-redact.js`, `security-log.js` | disk | T0 |

## 3. Runtimes: start, stop, supervision

| Process | Started by | When | Stopped by | Supervision |
|---|---|---|---|---|
| Electron main | user, login item (`services/launch-at-login.js`), or Task Scheduler (`Jarvis.exe --reminder=<id>`) | — | `before-quit` → `shutdownServices()` (19 steps, each raced against 2.5 s) | single-instance lock; a second launch reveals the window, or just ticks the reminder watch when it carries `--reminder` |
| Renderer (main window) | `createMainWindow()` | after the page server is listening | window close / quit | reload-or-quit dialog on `render-process-gone` and `unresponsive`; page load retried 3 times |
| Info panels, in-app browser | `infoPanelWindow()`, `openNeuralBrowser()` | on IPC | closed with the app or when Face Lock locks (`destroyAuxWindows`) | none |
| Presence overlay / wallpaper, gesture HUD | `DesktopPresence`, `GestureControl` | when the feature is on | their `shutdown()` | none |
| Voice engine | `VoiceBetaManager._spawn()` | lazily: first `voice-beta:start` / `work-warm` / visual / world / soul call | `stop()` after an idle timer (2 min voice, 10 min work), sign-out, quit; the engine also exits when the parent PID dies (`server.py` `_watch_parent`) | `services/supervisor.js`: restart after an unexpected exit with 1 s → 30 s backoff, gives up after 5 crashes in 2 min, never restarts after a requested stop or an engine `fatal` |
| Claude Code CLI | Claude Agent SDK inside the engine | per brain (voice, work desk, task, soul, world, visual, research) | with its brain / the engine | the SDK |
| Computer sidecar | `ComputerManager._spawn()` | first `runTask()` (not at boot: `prewarm: false`). Since `c82827e` removed `computer:run`, nothing calls `runTask()`, so the sidecar never starts (19 Dec 2026, at `edb84bb`) | `shutdown()`; exits when stdin closes | own restart backoff plus a supervisor crash-loop limit |
| Computer HUD | `ComputerOverlay` spawns `jarvis-computer/overlay_hud.py`; which loads the Esc hook (`esc_guard.py`); the glow overlay (`jarvis_overlay.py`) runs inside the sidecar | during screen work | `destroy()` | none |
| Wake word | `startWakeWord()` in `main.js` | 1.5 s after first paint, if `wake_word_settings.json` has `enabled` | `stopWakeWord()` | exponential restart, 2 s → 60 s, no give-up |
| Web agent window | `WebAgent` on the first `browse_*` call | on demand | idle 5 min, 60 actions, engine exit, quit | none needed (in-process) |
| PowerShell helpers | awareness focus watch, presence native, media keys, `fs-policy` drive list (`shell-runner.js` and `system-exec-command` were removed on 14 Dec 2026) | on demand | with their owner | none |
| Phone PWA | the user's phone browser | — | signs itself out after 30 days or a rejected token | — |

Start-up order in `app.whenReady()`: key store init (async decrypt into a cache) → machine id → `setupSession()` (CSP, key proxy, permissions) → `registerMediaProtocol()` → `ensureJarvisDirectories()` → `registerMainHandlers()` → `registerDesktopHandlers()` → `ipcIndex.registerDomainHandlers()` → `buildServices()` → `startStaticServer()` → `createMainWindow()` → `loadMainWindow()`; `afterFirstPaint()` starts memory and the wake word.

## 4. Ports and sockets

| Listener | Address | Port | Auth | Code |
|---|---|---|---|---|
| Page server (+ `/__api/*` bridge) | 127.0.0.1 | 47821 (then +1…+4, then random); other profiles get an offset | pages: none; bridge: Host + Origin check, or the per-launch `X-Jarvis-Bridge` token added by main | `main.js` `startStaticServer`, `services/static-server.js`, `services/api-bridge.js` |
| Voice engine | 127.0.0.1 | random (kernel-chosen; socket handed to uvicorn) | header `x-jarvis-voice-token` (32 random bytes per launch, constant-time compare); `/relay/gemini/*` uses a ticket instead | `jarvis-voice/server.py` |
| Local data (signed out) | 127.0.0.1 | random | per-launch API key, also for WebSocket upgrade | `services/local-data.js` |
| Phone page | private LAN IPv4 only | 47899 / 47909 / 47919 / 47929 | none (static files + public Supabase config); HTTPS with a self-signed certificate | `services/phone-server.js` |
| Google sign-in callback | 127.0.0.1 | random, short-lived | PKCE | `services/cloud-account.js` |
| `jarvis-media://` | in-process protocol | — | path must stay inside `videos/` (`path-guard.js`) | `main.js` `registerMediaProtocol` |
| Engine ↔ main events | child stdout (JSON lines) | — | process ownership | `voice-beta-manager.js` `_spawn` |
| Sidecar ↔ main | child stdin / stdout (NDJSON) | — | process ownership | `computer-manager.js` |
| User's Ollama (not ours) | user-set URL, default port 11434 | — | none | `voice-beta-manager.js` `cleanOllamaUrl`, `memory/embeddings.js` |

## 5. Data stores

`<userData>` = `%APPDATA%\jarvis` on Windows, `~/.config/jarvis` on Linux (or the name in `AXE_PROFILE`). "Encrypted" = Electron `safeStorage` envelope `{enc:"jarvis-dpapi-v1"}` written by `key-store.js`.

| Path | Holds | Encrypted | Owner |
|---|---|---|---|
| `<userData>/secret_key.json`, `openrouter_key.json` | The app's Gemini key (and backup) and OpenRouter key, saved from Settings › AI keys (`save-gemini-token`, `save-openrouter-token`). Read by main for the engine (they win over a copy in `voice_beta.json`), web search, clipboard actions, the model list and the computer sidecar | yes | `main.js` `keys`, `key-store.js` |
| `<userData>/groq_key.json`, `openai_key.json` | Keys of the removed classic UI, left on disk by older installs. Nothing writes them since `save-groq-token` / `save-openai-token` were removed (`c82827e`, 14 Dec 2026), and nothing reads them (`keys.groq` / `keys.openai` in `main.js` have no caller). The Groq key is now saved through `voice-beta:save-config` | yes | `main.js` `keys`, `key-store.js` |
| `<userData>/voice_beta.json` | Engine settings + provider keys (Anthropic, Gemini, Groq, OpenRouter), Ollama URL, fallback list | yes | `voice-beta-manager.js` |
| `<userData>/account.json` | Supabase session (access + refresh token) | yes | `cloud-account.js` |
| `<userData>/auth.json` | Local account (email, flags) | envelope when available; plain allowed (no secret field) | `main.js` |
| `<userData>/face_lock.json` | Face Lock templates + scrypt PIN hash | yes | `facelock-manager.js` |
| `%APPDATA%\Jarvis\Faces\<account>.json` and `-<id>.jpg` | Face-recognition templates and the photo they came from | **no (by design)** | `visual-memory/faces.js` |
| `<userData>/memory/<account>/memory.db` (+ `backups/`, `.bak-v<n>`) | Memory Core: sessions, verbatim turns, memories, evidence, entities, intentions, vectors, entity links and fact validity (schema v4), FTS5 | no (secrets redacted before write by `memory/secrets.js`) | `memory/db.js`, `store.js` |
| `%APPDATA%\Jarvis\Memory\<account>\` (real profile) or `<userData>/Memory` | File memory: Markdown notes, `MEMORY.md`, photo memories | no | `file-memory/service.js` |
| `<userData>/voice-beta-agent/` | The engine SDK's home (`CLAUDE_CONFIG_DIR`): session transcripts under `projects/`, `undo/` snapshots (signed, last 10 changes) | no | engine |
| `<userData>/chats.json`, `history.json`, `memories.json`, `notes.json`, `tasks.json`, `contacts.json`, `user_profile.json`, other small settings JSON | Chats (`chats.json`, written by the page through `save-chats`), legacy data, settings. `history.json` was the classic UI's history; its `load-history` / `save-history` / `clear-history` handlers were removed in `c82827e` (14 Dec 2026), so the file is only left over from older installs | no | `main.js` `jsonPair`, `chat-store.js` |
| `<userData>/local-data.json` (signed out) | Notes and to-dos | no | `local-data.js` |
| `<userData>/phone-cert.json` | Self-signed certificate and private key for the phone page | no | `phone-server.js` |
| `<userData>/awareness/diary.json` | Activity timeline (18 h window) and day ledger | no | `awareness-manager.js` |
| `<userData>/logs/axe-main.log` (+ `.old`), `voice-beta.log`, `security.log` (+ `.1`–`.3`) | Logs (redacted) | no | `main.js`, engine, `security-log.js` |
| `<userData>/notify.json`, `clipboard-actions.json`, `reminder-watch.json`, `os-reminders.json`, `language.json`, `wake_word_settings.json`, `machine-id.json`, `desktop-presence.json`, `gesture-control.json`, `imported_folders.json` | Feature settings and state | no | their services |
| `Documents\Jarvis Data\` | `SOUL.md`, `MEMORY.md`, `USER.md`; `skills/`; `research/<date>-<slug>/`; `tasks/<id>/`; `agents/*.md`; `usage/usage-YYYY-MM.jsonl`; `cache/models.json` | no | bootstrap, skills library, engine |
| `~/.claude/scheduled_tasks.json` | Reminders (written by the SDK's `CronCreate`) — **shared with the user's own Claude Code, if installed** | no | Claude Code CLI; read by `voice-reminders.js` |
| Task Scheduler `\Jarvis\reminder-<id>` | One task per reminder due in 7 days (installed app only) | — | `os-reminders.js` |
| Supabase (`supabase/*.sql`, RLS on every table) | `notes`, `tasks`, `feedback`, `events`, `app_config`, `payment_claims`, `licences`, `licence_devices`, `push_keys` (VAPID pair), `push_subscriptions`; realtime topic `remote-<uid>` | server-side | owner's project |
| Renderer `localStorage` (origin `http://127.0.0.1:47821`) | Profile, chosen character, theme, tour progress | no | `src/renderer` |

## 6. External services

| Service | Used for | Called from | Key |
|---|---|---|---|
| Google Generative Language (Gemini) | Speech-to-text and text-to-speech in the New lane, web search grounding, dashboard, clipboard actions, optional brain through the Gemini relay. (Live voice from inside the page was removed on 14 Dec 2026) | engine, main | user's Gemini key |
| Anthropic | Agent brain (Claude Code CLI), clipboard actions | CLI child, main | user's Anthropic key |
| OpenRouter | Agent brain, Visual Hub, UI-TARS aiming, computer sidecar (BYOK), model list | CLI child, engine, sidecar, main (the page's own code no longer calls it) | user's OpenRouter key |
| Groq | Optional voice brain | engine | user's Groq key |
| Ollama (user's own, local or LAN) | Local brain, fallback, memory embeddings | engine, main | none |
| Supabase (owner's project in `electron/cloud.json`) | Account, notes / to-dos sync, phone signalling, push keys, licence, usage events, feedback | main, renderer, phone | publishable key + user session |
| Web Push services (FCM, Mozilla, Apple) | Phone notifications | `phone-push.js` | VAPID |
| Cloudflare Pages (`phoneUrl`) and esm.sh | Hosts the phone page; the page imports `@supabase/supabase-js` from esm.sh | phone | — |
| Google STUN (`stun.l.google.com`) and an optional TURN URL | Phone ↔ PC WebRTC | phone. The PC peer was in the classic UI; on 14 Dec 2026 no `earbud-*` signalling or phone audio code was found in `src/renderer` or `electron/` (only in `phone/app.js`) | — |
| DuckDuckGo HTML | Key-free search fallback (research, media finder) | engine, main | — |
| MET Norway, GDELT | Weather, news feed | main | — |
| YouTube, Vimeo, Dailymotion, TikTok, Instagram, Facebook embeds | Media playback in the page | renderer iframes | — |
| Google Web Speech (via `speech_recognition`) | Wake word, **online mode only** | `wake_word_bg.py` | none |
| GitHub releases (k2-fsa/sherpa-onnx) | Offline speech model download at build / setup time | `tools/fetch-offline-models.js` | — |

## 7. The voice engine in one screen

| Area | Files (`jarvis-voice/jarvis_voice/`) |
|---|---|
| HTTP surface | `../server.py`: `/beta/*` (config, models, turn, tool-result, approve, mouse, cue, interrupt, compact, hangup, forget), `/work/*`, `/tasks/command`, `/usage`, `/visual/*`, `/world/*`, `/soul/*`, `/browser/result`, `/api/offer` (WebRTC), `/relay/gemini/*` |
| Speech pipeline | `pipeline.py`, `ears.py`, `clip_ears.py`, `turns.py`, `floor.py`, `tts_gemini.py`, `offline_voice.py` (sherpa-onnx Whisper + Piper / Mimic3), `whisper_tokens.py` (joins Whisper tokens as bytes so Bengali letters survive) |
| Brain | `agent.py` (`AgentBrain`, hooks, in-process MCP servers), `lean.py` (small-context Ollama: compact prompt, key tools only), `hostos.py` (OS and shell names for prompts), `agent_service.py`, `config.py`, `brain_ladder.py`, `provider_health.py`, `providers.py`, `model_catalog.py`, `gemini_relay.py`, `cloud.py` |
| Safety | `safety.py` (deny list + normaliser), `approval.py`, `taint.py`, `skill_perms.py`, `undo.py`, `audit.py` |
| Tools | `bridge.py` (app tools run in the renderer), `screen.py` + `hands.py` + `aim.py` (the brain's own mouse / keyboard), `browser.py`, `research.py` + `safe_fetch.py` + `research_sources.py` + `research_history.py`, `tasks/` (`store`, `agents`, `guard`, `runner`, `tools`), `schedules.py`, `capabilities.py` |
| Other brains | `work.py` (the work desk, also called the classic lane), `visual.py`, `world.py`, `soul.py` |
| Ops | `logcid.py`, `usage.py`, `host.py` (stdout events), `errors.py` |

In-process MCP servers registered in `AgentBrain._options()`: `jarvis` (app tools bridge), `computer` (screen), `life`, `phone`, `self`, `undo`, `research`, `browser`, `tasks`. Every tool call passes `_pre_tool_use` (fail-closed hook) and, if the hook could not decide, `_can_use_tool` runs the same review.

Engine → main stdout events: `ready`, `fatal`, `screen`, `work`, `visual`, `world`, `soul`, `run`, `phone`, `approve`, `task`, `browser`, `model_resolved`, `brain_health`, `security`.

## 8. Packaging

| Step | Tool | Notes |
|---|---|---|
| Runtimes | `tools/setup-runtimes.js` (`pnpm engines:setup`) | Needs `uv`; builds `python-runtime/python` (CPython 3.11), `voice-runtime/venv`, `computer-runtime/venv`, `wake-runtime/venv` |
| Offline models | `tools/fetch-offline-models.js` | Downloads from GitHub releases; SHA-256 pinned per extracted file; `--verify` checks only |
| UI build | `pnpm ui:build` (Vite, `src/renderer/vite.config.mts`) | First step of `pnpm dist`; writes `dist/next/`. The bundle patch step (`tools/patch-bundle.js`) was removed on 14 Dec 2026 |
| Stage Python | `tools/prepare-dist.js` | Copies a real CPython into `release/stage/python-runtime` and checks every runtime exists |
| Installer | `electron-builder --win nsis` with `electron-builder.yml` | Electron 45.6.0, asar on; engines and runtimes ship as `extraResources`; per-user NSIS, `deleteAppDataOnUninstall: false` |
| Fuses | `electronFuses` in `electron-builder.yml` | `runAsNode` off, `NODE_OPTIONS` off, inspect arguments off, cookie encryption on, embedded ASAR integrity on, `onlyLoadAppFromAsar` on, no extra `file:` privileges |
| Not present | code signing, auto-update feed (`publish: null`; update IPC returns `no_feed`) | |

Fuses and ASAR integrity cover `app.asar` only. The Python sources and venvs in `resources/` are plain files that the installed app runs; nothing verifies them at start-up.

## 9. Tests

Results of the last run (counts, date, commit) are kept in one place only: `docs/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state". What each suite covers: `docs/TESTING_STRATEGY.md`.

| Suite | Command |
|---|---|
| Node | `pnpm test` (`node --test tests/node/`) |
| Python engine | `pnpm test:py` |
| Computer sidecar | `pnpm test:computer` |
| New UI | `pnpm ui:test` |
| IPC contract | `pnpm ipc:check` |
| Smoke (manual) | `pnpm smoke` (`AXE_SMOKE=1`, `AXE_PROFILE=jarvis-smoke`, `AXE_SMOKE_STEPS`, `AXE_SMOKE_TASK`, `AXE_SMOKE_VOICE`) |

## 10. Known structural issues

1. **One near-dead module**: `services/telemetry.js` is reachable only as the default `recordRun` in `voice-beta-manager.js`, which `main.js` always overrides. (Eight modules with no `require` anywhere were deleted on 8 December 2026: `staged-updater.js`, `macos-updater.js`, `server-clock.js`, `character-report.js`, `account-profile.js`, `onboarding-answers.js`, `found-us-answer.js`, `macos-permissions.js`. `check-for-updates` and `install-update` were `no_feed` stubs until `c82827e` removed them on 14 Dec 2026; nothing sends `update-status` any more, though `preload.js` still lets the page listen for it.)
2. **Very large files** (line counts on 8 Dec 2026): `jarvis_voice/agent.py` 3606 lines, `voice-beta-manager.js` 2712, `preload.js` 2215 (mostly app-drawn UI), `config.py` 1676, `main.js` 1588. Update 14 Dec 2026: `preload.js` is 439 lines (the allowlist only); `agent.py` 3815, `voice-beta-manager.js` 3075, `config.py` 1751, `main.js` 1817.
3. **Two screen-control stacks**: the engine brain's own hands (`screen.py`, MCP server `computer`) and the Agent S3 sidecar (`jarvis-computer`; its `computer:*` IPC went in `c82827e`, and since then nothing starts it, see section 3). A third, lower-level one (`desktop-mouse-*`, `desktop-scroll`, `keyboard-*` IPC through robotjs) served the classic UI's tools and was removed on 14 Dec 2026; of the read-only `desktop-*` channels only `desktop-screenshot` remains. Their safety rules differ (see SYSTEM_BOUNDARIES.md).
4. **Three command / path policies that must stay in step**: `jarvis_voice/safety.py` (engine), `electron/services/command-policy.js` (a port of it, written for `system-exec-command`; since that channel was removed on 14 Dec 2026 its only caller is `mcp/connectors.js`, for a local connector's command line), `electron/services/fs-policy.js` (IPC file access; its write and delete rules have no caller since `system-fs-op` was removed).
5. **Reminders live in `~/.claude/scheduled_tasks.json`**, the same file the user's own Claude Code would use, because the brain's working folder is the user's home.
6. **Stale comments**: the `main.js` header still says "no hosted backend … Supabase … replaced by a local envelope" although `cloud-account.js`, `billing.js`, `events.js` and `phone-push.js` talk to Supabase; the preload header cites `npm run ipc:allowlist` and `build-production.js`, neither of which exists. Since the classic UI was removed (14 Dec 2026) these still describe it: the `key-proxy.js` header and comments ("the prebuilt renderer", `tools/patch-bundle.js`), the `work.py` module docstring and the `llm-relay.js` header (Gemini Live and the page as the model caller), the `desktop-manager.js` header (mouse / keyboard), `src/renderer/services/lane.ts` and `chatPersist.ts` ("the classic interface").
7. **Duplicate logic**: cron parsing in `services/cron.js` and `schedules.py`; public-address rules in `safe-fetch.js`, `safe_fetch.py`, `web-agent.js` and `tasks/guard.py`.

## 11. Discrepancies found

Where a document and the code disagree, the code is described above. The stale statements:

| # | Document says | Code today |
|---|---|---|
| 1 | Old `ARCHITECTURE_MAP.md`: CSP "fully permissive"; static-server prefix bug; phone page on `0.0.0.0`; key store "plain fallback"; allowlist 280; "MCP … update … no hosted backend" | CSP tightened (`main.js` `setupSession`), prefix bug fixed (`path-guard.js`), private-LAN bind only, key store fail-closed, 289 channels, Supabase account in use. This file replaces that one. |
| 2 | `MASTER_IMPLEMENTATION_STATUS.md` B2: "every handler … hardened … via `electron/main/ipc/validate.js`" | `validate.js` is imported by 8 handler files. `memory-handlers.js`, `voice-beta-handlers.js`, `skills-handlers.js`, `system-handlers.js`, `desktop-manager.js` and all of `main.js` do not use it. Some of those validate inside their service or with a policy module; 22 channels validate nothing (see IPC_CHANNELS.md), including the `save-*` JSON writers and `desktop-mouse-*`. |
| 3 | Same doc, B7: `security.log` records "denied tools, approvals, sign-ins" | `sign_in`, `sign_out`, `skill_saved` and `key_saved` are declared in `security-log.js` `KINDS` but nothing ever records them. `key_proxy_refused` is recorded but is not in `KINDS`, so it is stored with `unknownKind: true`. |
| 4 | Same doc, F2: phone "device list + Remove (`phone:devices`, `phone:revoke`)" TESTED | `phone:revoke` in `main.js` reads its argument from the wrong parameter (`handle()` passes `(arg, event)`; the handler is `(_e, id)`), so the service is always called with an empty id. The unit tests cover `phone-push.js`, not the handler. `security:recent` has the same slip (harmless). |
| 5 | `SECURITY_REVIEW_ENGINE.md` "Fixed" E-06: "The taint gate (fix 3) is still open" | `taint.py` exists and is wired in `agent.py` `_review` — but only when "Ask before irreversible actions" is ON, which is OFF by default. The status doc (round 5) has this right. |
| 6 | `SECURITY_REVIEW_ENGINE.md` E-21 fixed "for soul"; residual `world.py` | Still true: `world.py` `_memory_dir` accepts any existing absolute folder from the request body (main pins it, the engine does not). |
| 7 | `SECURITY_REVIEW_ELECTRON.md` E-26 (dotenv + env-key fallback in packaged builds) is not listed as fixed | Still open: `main.js` loads `.env` from the working folder in every build, and `readKeyValue()` falls back to `process.env.GEMINI_API_KEY` etc. when no key file was ever saved (`system-handlers.js` blocks this fallback when packaged; `main.js` does not). |
| 8 | `TESTING_STRATEGY.md`: counts 314 / 389 / 52 / 288; smoke profile `axe-smoke`; computer tests run by a long command | Status doc round 7 has 466 / 543 / 91 / 289; `package.json` now has `test:computer` and `test:all`. Since 8 Dec 2026 the counts live only in the status doc's "Current state" section. |
| 9 | Old `ARCHITECTURE_MAP.md` §1.6: the wake word always runs on `wake-runtime/venv` and `setup-runtimes.js` describes it as "SpeechRecognition + PyAudio" | It runs on the **voice** runtime's Python when the offline keyword model is installed (with the wake runtime's site-packages appended for PyAudio), and on the wake runtime only in online mode (`main.js` `wakePython`). |
| 10 | `SECURITY_REVIEW_ELECTRON.md` "Already done well": "`voice-beta:get-config` returns only key hints … engine … per-launch 32-byte token" | True, but `voice-beta:start` returns that engine token to the renderer (it needs it for WebRTC and `/beta/tool-result`). The page therefore holds a credential for every engine route. Not mentioned in either review. |
| 11 | Status doc rounds 3 and 7: screen control through the Agent S3 sidecar (E1, "accessibility tree first") is TESTED / VERIFIED on Notepad | The sidecar code and its tests exist, but `main.js` never calls `ComputerManager.setByokProvider()`. The page (own-keys mode) sends `computer:configure {mode:"byok"}`, which then fails with "custom API is only available on a Lifetime licence", so by code reading the sidecar cannot be started from the packaged UI. Needs a live check. The engine brain's own screen tools (`screen.py`) are a separate path and are not affected. |
| 12 | `SECURITY_REVIEW_ELECTRON.md` "Fixed E-08": `command-policy.js` is a "port of safety.py"; engine review "Fixed E-08": persistence locations denied | The two lists are not the same. `command-policy.js` has a `scheduled-task` rule (`schtasks /create`, `Register-ScheduledTask`, `sc create`, `New-Service`); `safety.py` has none. Calling `safety.review_tool("PowerShell", …)` with `schtasks /create …` or `Register-ScheduledTask …` returns `allow`. Writing `~/.claude/scheduled_tasks.json` with the Write tool is also allowed (engine review E-15 fix "deny writes to `.claude`" was not made). |

**Resolved since this list was written (3 Dec 2026):** #2 every channel now has argument checks (`channel-checks.js`, IPC_CHANNELS.md: 245 yes / 46 partial / 0 no); #3 sign-in, sign-out and key saves are recorded and `key_proxy_refused` is a known kind; #4 `phone:revoke` / `security:recent` read the right argument; #7 E-26 fixed (`dev-env.js`: `.env` and env-var keys in dev only); #11 `setByokProvider` is wired (configure checked in a smoke run; key stays in main); #12 `safety.py` now denies scheduled-task / service creation like `command-policy.js`. #6 fixed (`world.py` uses `config.confined_memory_dir`) and the `.claude` write rule from #12 / E-15 added to `safety.py` (file tools and shell). Later (3-4 Dec 2026): `command-policy.js` (renderer exec) refuses writes into `~/.claude` too (3037d35); #10 fixed: the page gets a placeholder token and main adds the real `x-jarvis-voice-token` header only to requests for the engine port from the app origin (`services/engine-auth.js`, 5fba613).

**Update 14 Dec 2026:** the classic UI and the channels only it called are gone (`6d56822`, `bf2a054`), so `desktop-mouse-*` in row 2 and `system-exec-command` behind "renderer exec" above no longer exist. `tools/check-ipc.js` reported 369 allowlisted and 369 handled channels at `bf2a054`.

**Update 19 Dec 2026 (remediation DOC01, checked against `edb84bb`):** `c82827e` (14 Dec) removed 118 more channels that only the classic page called; `node tools/check-ipc.js` reports 296 allowlisted and 296 handled at `edb84bb` (249 after `c82827e`, then 47 added: identity, memory review, quick commands, doctor, safe mode and others). How the count moved and where each removed function lives now is in `MASTER_IMPLEMENTATION_STATUS.md`, section "IPC count: 367 to 266 to 296 (DOC01, 19 Dec 2026)". For this map: `save-groq-token`, `save-openai-token`, `load-history`, `save-history`, `clear-history`, `check-for-updates`, `install-update`, `desktop-get-screen-size`, `desktop-get-active-window`, `desktop-list-windows` and all `computer:*` channels are gone (rows in sections 2, 3, 5 and items 1 and 3 of section 10 corrected in place). Row 11 above: `computer:configure` no longer exists, and nothing calls `ComputerManager.runTask()`, so the Agent S3 sidecar is created but never runs a task; screen control in the New lane is the engine brain's own tools (Windows only). The rest of this map was not re-read line by line.
