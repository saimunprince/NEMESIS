# Jarvis — Architecture Map

For an engineer joining the project. Everything here was read from the code on branch
`bangla-english-and-fixes` (2 Dec 2026). Paths are repo-relative; `L123` = line number at the time
of writing. Many source comments are in Roman Urdu/Hindi; the names below are the code's own.

## 1. Process map

```
                        ┌──────────────────────── Electron main (electron/main.js) ────────────────────────┐
                        │ services{} built in buildServices L955 · IPC handle() L683 · ipc/index.js domains │
                        │ static server 127.0.0.1:<port> (services/static-server.js + api-bridge /__api/*) │
                        └──┬───────────┬──────────────┬───────────────┬───────────────┬──────────────┬──────┘
          IPC (allowlisted │           │ spawn+stdio  │ spawn+NDJSON  │ spawn+stdout  │ HTTPS :47899 │ Web Push /
          invoke/send, on) │           │ HTTP+token   │ stdin/stdout  │ JSON lines    │ (LAN, self-  │ Supabase REST
                           ▼           ▼              ▼               ▼               │  signed)     ▼
 ┌─────────────────────────────┐ ┌────────────────────────┐ ┌──────────────────┐ ┌───────────────┐  │  ┌──────────────┐
 │ Renderer (BrowserWindow,    │ │ Voice engine (Python)  │ │ Computer sidecar │ │ Wake word     │  │  │ Supabase     │
 │ sandbox, contextIsolation)  │ │ jarvis-voice/server.py │ │ jarvis-computer/ │ │ wake_word_bg  │  │  │ auth, tables,│
 │ preload.js → electronAPI    │ │ FastAPI on 127.0.0.1:0 │ │ runner.py        │ │ .py           │  │  │ realtime     │
 │ dist/index.html             │ │ token header           │ │ (Agent S3)       │ │ (wake-runtime)│  │  └──────▲───────┘
 │  assets/index-*.js (React,  │ │  ├ New lane: Pipecat   │ └──────────────────┘ └───────────────┘  │         │
 │  prebuilt, patched)         │ │  │  + AgentBrain       │                                         │         │
 │  jv-polish.js/.css          │ │  └ Classic lane desk   │                                         ▼         │
 └──┬──────────┬───────────────┘ │    (work.py)           │                              ┌──────────────────┐ │
    │ WebRTC   │ HTTP POST       │  Claude Agent SDK CLI  │                              │ Phone page       │ │
    │ /api/offer /beta/tool-result └───────────▲───────────┘                              │ phone/app.js     │─┘
    └──────────┴──────────(url+token from main)┘                                         │ realtime channel │
    │ wss Gemini Live (Classic lane, direct to Google)                                    │ "remote-<uid>"   │
    └─────────────────────────────────────────────────────────── WebRTC audio ◄──────────►└──────────────────┘
```

### 1.1 Electron main — `electron/main.js` (1301 lines)
A from-scratch rewrite of a bytecode-only original (header comment L1-16). Order of events:

1. Module load: pins `userData` to `%APPDATA%/<AXE_PROFILE|jarvis>` (L47-57, migrates legacy `axe`
   profile), registers the `jarvis-media://` scheme (L62), file logging with key redaction to
   `userData/logs/axe-main.log` (L72-94), single-instance lock (L102-110).
2. `app.whenReady()` **L1170**: machine id → `setupSession()` L521 (CSP, request filters,
   permissions) → `registerMediaProtocol()` L505 → `ensureJarvisDirectories()`
   (`electron/main/bootstrap/jarvis-bootstrap.js`) → `registerMainHandlers()` L693 (incl.
   `registerClipboardActions()` L644) → `registerDesktopHandlers()` → `ipcIndex.registerDomainHandlers()`
   (`electron/main/ipc/index.js`, 14 `*-handlers.js` files) → **`buildServices()` L955** →
   `startStaticServer()` L485 → `createMainWindow()` L303 → `attachWindowToServices()` L1129 →
   `loadMainWindow()`; `afterFirstPaint()` L1137 (memory ensure/tick, `startWakeWord()`) runs 1.5 s after
   `did-finish-load`.
3. `buildServices()` order: chatStore → cloud account (`account.json`) → appConfig → events → billing →
   phonePush → apiBridge → phone server → localData → mediaBrowser → launchAtLogin → ComputerManager +
   ComputerOverlay → AwarenessManager → MemoryService (SQLite) → FileMemoryService → VisualMemoryService →
   FaceLockManager → **VoiceBetaManager** → DesktopPresence → GestureControl → PushToTalk →
   `startReminderWatch()` L1114 → `buildNotifyServices()` L1067 (notify centre + hardware monitor).
   Each sub-service is wired into `electron/main/ipc/index.js` via `set*()` setters.
4. Shutdown: `before-quit` L1286 stops localData/phone, then **`shutdownServices()` L1144** runs 14 steps
   in order (wake → hardwareMonitor → notifyCenter → reminderWatch → voiceBeta → computer → awareness →
   presence → gesture → ptt → overlay → memory → fileMemory → chats), each raced against a 2.5 s timeout.

No hosted backend for licence/auth: `localAccount()`/`accessEnvelope()` (L229-262) fake a local
"lifetime / BYOK" envelope; MCP channels return `MCP_UNAVAILABLE` (L927-931); update channels return
`no_feed` (L948-950).

### 1.2 Preload — `electron/preload.js` (939 lines)
- `INVOKE_CHANNELS` allowlist L24-307 between `@generated-ipc-allowlist` markers (280 channels).
  `invoke`/`send` reject anything else (L330-336); `on()` is not filtered (by design, L21).
- Exposes `window.jarvisConfig` (sync `app-config:sync`, L318-319) and `window.electronAPI` (L321).
- Injected UI blocks (plain DOM, drawn over the bundle):
  L352 product rules (hide billing/vendor controls, cooperates with `patch-bundle.js` markers) ·
  L402 Jarvis account card + language card · L583 Settings → Jarvis Remote (phone link/QR) ·
  L641 "Ask before irreversible actions" banner + switch (W9) · L765 clipboard quick-actions panel (W10).

### 1.3 Renderer
- `dist/index.html` loads `dist/assets/index-jctDx1f9.js` (4.2 MB prebuilt, obfuscated React bundle; no
  source tree exists — main.js L13), plus `icons-`, `markdown-`, `react-` chunks and two workers.
- `tools/patch-bundle.js` (`pnpm bundle:patch`, dry run without `--apply`) applies CODE patches to the
  bundle and STRING rules to both the bundle and the readable copy `dist-src/index-jctDx1f9.deob.js`
  (5.9 MB). Bundle filename is hard-coded (L19-20). Also run by `pnpm dist`.
- `dist/jv-polish.js` / `.css` (index.html L29-31): optional extras (chat ideas, Your World to-dos,
  avatar glow). Removing the `<script>` disables them.
- Served by `electron/services/static-server.js` on `127.0.0.1`, preferred ports from
  `preferredStaticPorts()` L474, fallback 0; `/__api/*` is answered by `services/api-bridge.js`.

### 1.4 Voice engine (Python) — `jarvis-voice/`
- Started lazily (not at boot) by `electron/services/voice-beta-manager.js` (2238 lines) `_spawn()`
  L923, interpreter from `voice-runtime/venv` (`voice-runtime.js`, `python-runtime.js`).
- `engineLaunch()` L247 builds env: `JARVIS_VOICE_TOKEN` (32 random bytes hex, L935),
  `JARVIS_VOICE_PARENT_PID` (engine exits when the app dies), `JARVIS_VOICE_LOG`,
  `JARVIS_VOICE_AGENT_HOME = userData/voice-beta-agent` (the SDK's `CLAUDE_CONFIG_DIR`); strips
  `ANTHROPIC_*`/`CLAUDE_*`, `PYTHONHOME`/`PYTHONPATH`.
- `server.py` (FastAPI) binds `127.0.0.1` on port 0 unless `JARVIS_VOICE_PORT` (L646-650), requires
  header `x-jarvis-voice-token` (L214-215, `hmac.compare_digest`), and announces `{"event":"ready","port":…}` on stdout (L183).
- stdout JSON events handled at voice-beta-manager L991-1023: `ready`, `fatal`, `screen`, `work`,
  `visual`, `world`, `soul`, `run` (telemetry counts), `phone` (push), `approve` (W9).
  Forwarded to the renderer as `voice-beta:{state,work,visual,world,soul,approve,approve-closed}`.
- Routes: `/beta/*` (config, models, forget, hangup, tool-result, approve, mouse, cue, interrupt, compact,
  turn), `/work/{task,stop,close,status}`, `/visual/*`, `/world/*`, `/soul/*`, `/api/offer` (WebRTC).
  Settings arrive in memory via `POST /beta/config`, never on disk.

### 1.5 Computer runtime — Agent S3 sidecar
`electron/services/computer-manager.js` (1034 lines) supervises `jarvis-computer/runner.py` (NDJSON over
stdin/stdout, `_spawn` L548, parse L672), with `computer-runtime/venv` resolved by
`computer-runtime.js`. Resident process, restarts with backoff; events → renderer `computer:event`.
HUD/glow: `computer-overlay.js` + `jarvis-computer/overlay_hud.py`, `esc_guard.py`.

### 1.6 Wake word
`startWakeWord()` main.js L607: `wake-runtime/venv` python runs `wake_word_bg.py [--name X]` when
`userData/wake_word_settings.json` has `enabled`. stdout JSON `WAKE_WORD` → renderer
`wake-word-detected` + window reveal. Exponential restart up to 60 s.

### 1.7 Phone
- `electron/services/phone-server.js`: HTTPS on `0.0.0.0`, ports 47899/47909/47919/47929, self-signed
  cert kept in `userData/phone-cert.json`; serves only a fixed file set from `phone/` plus config
  (Supabase URL + publishable key).
- `phone/app.js`: signs in to Supabase, joins private realtime channel `remote-<user id>`, presence
  keys `desktop`/`phone`, WebRTC call (events `earbud-*`), photo data channel. The PC side of this
  protocol lives in the renderer bundle (`dist-src/...deob.js` ~L52986).
- `electron/services/phone-push.js`: Web Push to `push_subscriptions` (engine `phone` event /
  `message_phone` tool).

## 2. Data stores

**userData** (`%APPDATA%/jarvis`, or the `AXE_PROFILE` name):
| File | Owner |
|---|---|
| `account.json` | `cloud-account.js` (Supabase session, via key-store) |
| `app-config.json` | `app-config.js` cache of Supabase `app_config` |
| `auth.json` | local account (main.js L212, key-store envelope) |
| `secret_key.json`, `groq_key.json`, `openai_key.json`, `openrouter_key.json` | provider keys, DPAPI (`main/shared/paths.js`) |
| `voice_beta.json` | voice engine settings + keys, DPAPI (voice-beta-manager L386) |
| `notify.json` | notify-center (quiet hours, phone/hardware alerts) |
| `clipboard-actions.json` | clipboard quick actions on/off |
| `reminder-watch.json` | reminder-watch state |
| `chats.json` | `chat-store.js` |
| `language.json`, `wake_word_settings.json`, `phone-cert.json` | main.js |
| `memory/memory.db` | SQLite (better-sqlite3), schema `electron/services/memory/schema.js`: `meta, sessions, turns, episodes, memories, memory_evidence, entities, entity_aliases, memory_entities, intentions, character_events, memory_events, access_log, tombstones, jobs` + FTS5 tables |
| `voice-beta-agent/` | engine SDK home (`CLAUDE_CONFIG_DIR`), `undo/` snapshots (undo.py `default_root`) |
| `logs/axe-main.log` | main log (rotated at 3 MB) |
| legacy JSON (`memories.json`, `notes.json`, `tasks.json`, `contacts.json`, …) | paths in `main/shared/paths.js` |

**File memory**: `%APPDATA%/Jarvis/Memory` for the real profile (`file-memory/service.js` `memoryRootFor`
L43), else `userData/Memory`.

**Documents/Jarvis Data** (`jarvis-bootstrap.js`): `SOUL.md`, `MEMORY.md` at the root;
`skills/custom/` (skills-handlers.js); `research/<date>-<slug>/` (research.py); `tasks/<id>/`
(`task.json`, `transcript.jsonl`, `files/`, `result.md` — tasks/store.py); `agents/*.md` user agent
overrides (tasks/agents.py; shipped ones in `jarvis-voice/agents/`).

**Reminders**: harness file `~/.claude/scheduled_tasks.json` (written by the SDK's CronCreate;
read-only in `voice-reminders.js`).

**Supabase** (`supabase/*.sql`, all with RLS): `schema.sql` — `notes`, `tasks` (own rows), `feedback`,
`events` (insert-only, anon allowed), `app_config` (public read), realtime policies for
`remote-<uid>`; `billing.sql` — `payment_claims`, `licences`, `licence_devices`, storage proofs;
`push.sql` — `push_keys`, `push_subscriptions`.

## 3. Voice turn flows

### 3.1 "New" lane (engine brain)
1. Renderer → IPC `voice-beta:start` → `VoiceBetaManager.start()` L2052: spawn/reuse engine,
   `POST /beta/config`, returns `{url, token}` (L2002).
2. Renderer opens WebRTC to `POST /api/offer` directly (audio never passes through main).
3. `pipeline.py`: mic → Google STT (`ears.py`) → turn detection (Silero VAD + Smart Turn, `turns.py`)
   → `agent_service.py` `ClaudeAgentLLMService` → TTS (Gemini Live or `tts_gemini.py`) → speaker.
   `floor.py` handles "quiet"/initiative moments.
4. Brain = `agent.py` `AgentBrain` on the Claude Agent SDK; provider route Anthropic, OpenRouter, Gemini
   (via `gemini_relay.py`, an Anthropic-to-Gemini relay mounted in server.py) or the Cloud gateway.
5. `_options()` **agent.py L1008** registers in-process MCP servers:
   | Server | Tools from | When |
   |---|---|---|
   | `jarvis` (app tools bridge) | `_bridge_tool` L1721 → `bridge.py`: engine sends `jarvis-tool-call` over the RTVI data channel, renderer runs the tool, answers `POST /beta/tool-result` | `config.app_tools` |
   | `screen` | `screen.py` mouse/keyboard | screen control on |
   | `life` | `_name_tool` (persona picks a name) | `life.needs_name` |
   | `phone` | `_phone_tool` → stdout `phone` → phone-push | `config.phone` |
   | `self` | `what_can_you_do` (`capabilities.py`) | `config.capabilities` |
   | `undo` | `undo.py` tools | brain changes files |
   | `research` | `deep_research` (`research.py`) | voice + `research.available()` |
   | `tasks` | `start_task/task_status/stop_task/steer_task` (`tasks/tools.py`) | `config.tasks` |
   Hooks: `PreToolUse` (fail-closed, `on_failure="block"`), `PostToolUse(+Failure)` for undo,
   `PreCompact` for voice. `setting_sources=[]` keeps the user's own Claude Code settings out.

### 3.2 "Classic" lane (Gemini Live in the renderer)
1. Renderer talks to Gemini Live over `wss://generativelanguage.googleapis.com` (main.js L560 injects a
   Vertex bearer when one is set).
2. PC work is a Gemini tool `agent_task` (bundle ~L9439) → IPC `voice-beta:work-task` →
   `workTask()` L1292 → `POST /work/task` → `work.py` `Desk` → `AgentBrain(voice=False)` (L295, no
   session persistence) → steps/report as stdout `work` events → renderer `voice-beta:work` → Gemini
   Live speaks the report. `work.py` also de-duplicates repeated commands.

## 4. Security boundaries
- **Window**: `baseWebPreferences()` L267 — `contextIsolation`, `sandbox`, no node, no webview,
  devtools only in dev. `will-navigate` blocks non-local URLs, `setWindowOpenHandler` denies and opens
  https/mailto outside, `will-attach-webview` prevented (L574-590).
- **IPC allowlist**: preload L24-307; `pnpm ipc:check` runs `tools/check-ipc.js` (not
  `scripts/tools/`) comparing allowlist vs `ipcMain.handle/on`, `handle()`, `jsonPair()`; currently
  `allowlist 280 · handled 280 · owed 0 · unreachable 0`.
- **CSP** (main.js L523-537): applied to local app URLs only, and is fully permissive
  (`default-src *`, `'unsafe-eval'`, `'unsafe-inline'`). It documents the shape, it does not restrict.
- **Permissions**: media/camera/mic/clipboard/notifications only for local pages; `getDisplayMedia` blocked.
  Requests to `jarvis.local` are cancelled except three `/api/*` redirects to the bridge (L548-553).
- **frame-guard** (`services/frame-guard.js`): `will-frame-navigate` blocks opaque-origin (Visual Hub
  srcdoc) frames from navigating; top-window-initiated navigations (app's own player iframes) pass.
- **Static server**: 127.0.0.1 only; traversal check `filePath.startsWith(rootDir)` (static-server.js L40).
- **Engine**: 127.0.0.1, per-launch token; `safety.py` `review_tool` → allow / redo / deny for every
  tool call (`agent.py` `_review`, `_pre_tool_use` L1687, `_can_use_tool` L1715 repeats the decision).
  Long shell commands are forced to background.
- **Approval (W9, off by default)**: `approval.py` asks via stdout `approve` with a random 32-hex id;
  main keeps ids in `approval-requests.js`, banner in preload, answer via `voice-beta:approve-answer`
  → `POST /beta/approve`. Id never enters model context; no answer = declined (90 s).
- **Task agents**: `tasks/guard.py` — read-only tools confined to the task folder, WebFetch to public
  hosts only; `safe_fetch.py` for research (DNS-resolved, every address `is_global`, pinned IP, caps).
- **Keys**: `key-store.js` — `{enc:"jarvis-dpapi-v1"}` via Electron `safeStorage`; plain fallback when
  unavailable; keys never returned to renderer (only "set" + last 4). Main log redacts key patterns.
- **Phone**: Supabase RLS limits realtime topic `remote-<auth.uid()>` to broadcast/presence for its owner
  (schema.sql L150-159); LAN HTTPS server serves a fixed file allowlist only.

## 5. Services added 2 Dec 2026
| Module | Role | Wired at |
|---|---|---|
| `electron/services/notify-center.js` | single alert path: per-key cooldown 30 min, quiet hours (held, max 20), urgent bypass, optional phone; `notify.json` | main.js `buildNotifyServices` L1067; IPC `notify:get/set-settings` |
| `electron/services/hardware-monitor.js` | `systeminformation` poll 60 s: battery, disk, CPU streak, memory, temp → notify | L1090 |
| `electron/services/reminder-watch.js` + `cron.js` | fires due harness reminders as notifications when no voice session is live (grace, 2 h stale cut, first-run baseline); `cron.js` = dependency-free 5-field cron | `startReminderWatch` L1114 |
| `electron/services/clipboard-actions.js` | opt-in, polls 800 ms only while window visible; Summarise/Translate/Explain/Fix with user's key; no clipboard text on disk | `registerClipboardActions` L644, preload L765 |
| `electron/services/approval-requests.js` | id bookkeeping for W9 approvals | voice-beta-manager L73, L377, L1833-1866 |
| `jarvis_voice/capabilities.py` | W7 prompt block + `what_can_you_do` from live config only | `self` server |
| `jarvis_voice/undo.py` | W5 snapshots before Write/Edit/simple PowerShell file ops; hash check on undo | `undo` server + hooks |
| `jarvis_voice/approval.py` | W9 engine side | `_review` |
| `jarvis_voice/research.py`, `safe_fetch.py` | W3 deep research: plan → search → fetch → draft → quote verification, checkpointed | `research` server |
| `jarvis_voice/tasks/` | background tasks: `store`, `agents` (md defs), `guard`, `runner` (concurrency, budgets, resume), `tools` | `tasks` server |

## 6. Tests
- Node: `pnpm test` → `node --test tests/node/` (12 files, e.g. notify-center, cron, reminder-watch,
  clipboard-actions, approval, billing, cloud-account, phone-push, app-config, hardware-monitor).
  Services are factory functions with injected deps, so they run without Electron.
- Python: `pnpm test:py` → `unittest discover -s jarvis-voice/tests -t jarvis-voice` using the absolute
  interpreter `C:\ai-agent\NEMESIS\voice-runtime\venv\Scripts\python.exe` (13 test modules: safety,
  approval, undo, research, safe_fetch, tasks, capabilities, config, floor, gemini_relay, schedules, …).
- IPC contract: `pnpm ipc:check`.
- Smoke harness (`pnpm smoke` = `AXE_SMOKE=1 electron .`; main.js L1192-1281): `AXE_SMOKE_MS` (quit
  timer, default 25 s, writes `logs/smoke.png`), `AXE_SMOKE_VOICE=1` (warm engine),
  `AXE_SMOKE_TASK` (Classic desk task + status), `AXE_SMOKE_STEPS` (JSON `[{at, js, shot, settle}]` →
  `logs/step-*.png`), `AXE_SMOKE_CHAT`/`_AT` (types into Classic chat), `AXE_SMOKE_SKIP_ONBOARDING`
  + `AXE_SMOKE_SEED` (L354). Use `AXE_PROFILE=jarvis-smoke` to run beside the real app.

## 7. Known structural issues (observed)
1. **Dead modules**: no `require` anywhere for `electron/services/staged-updater.js` (1783 lines),
   `macos-updater.js`, `server-clock.js`, `character-report.js`, `account-profile.js`,
   `onboarding-answers.js`, `found-us-answer.js`, `macos-permissions.js` (~2.6k lines total).
2. **Very large files**: `jarvis_voice/agent.py` 2325, `voice-beta-manager.js` 2238 (≈90 methods: engine
   lifecycle, settings, screen, work, visual/world/soul, approvals, telemetry in one class),
   `config.py` 1410, `main.js` 1301 (`registerMainHandlers` alone ~260 lines), renderer only as a 4.2 MB
   obfuscated bundle patched by string rules (`patch-bundle.js` hard-codes the hashed filename).
3. **Stale references to files that do not exist**: preload L16-19 cites `npm run ipc:allowlist` (no such
   script) and `build-production.js`; `patch-bundle.js` L3 cites `tools/rebrand.js`;
   `computer-runtime.js` L7 cites `scripts/setup-computer-runtime.js` (now `tools/setup-runtimes.js`).
4. **Static server prefix check**: `startsWith(rootDir)` without a trailing separator lets
   `/%2e%2e/dist-src/...` resolve to the sibling `dist-src/` (checked with `path.join`); loopback only,
   but the guard is weaker than it reads. Same pattern for `jarvis-media://` (main.js L511).
5. **Two "public URL" checks of different strength**: `tasks/guard.py` `public_url` checks only IP
   literals and name suffixes (no DNS resolution) while `safe_fetch.py` resolves and pins; task agents'
   WebFetch relies on the weaker one.
6. **Duplicated logic**: cron parsing in `cron.js` mirrors `schedules.py` `one_shot_time`; Documents
   folder lookup imported as private `_known_folder` from `config.py` by `research.py` and
   `tasks/store.py` with different env overrides (`JARVIS_RESEARCH_DIR` vs `JARVIS_DATA_DIR`);
   `notifyReminder` (main.js L1104) keeps a second desktop+phone path beside notify-center.
7. **Handlers without UI**: `notify:get-settings`/`notify:set-settings` are allowlisted and handled, but
   nothing in the bundle, preload UI or jv-polish calls them — quiet hours are only editable in `notify.json`.
8. **CSP is permissive** (`*`, `unsafe-eval`), so the sandbox + allowlist are the real renderer boundary.
9. Environment coupling: `test:py` hard-codes an absolute interpreter path; smoke `AXE_SMOKE_TASK`
   hard-codes a user name (main.js L1205).
