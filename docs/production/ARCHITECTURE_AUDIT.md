# Architecture audit (production readiness, mission 2)

Written 24 Dec 2026 on branch `production-readiness-final`, from `main` at `a94bafd`. Read-only: no source file was changed.
Companion document: [BASELINE_AUDIT.md](BASELINE_AUDIT.md) (repo state, claim check, test counts, release blockers).

**How to read this.** Every row cites the code that shows it. "Works" means a code path plus a test shows it,
not that it was seen on real hardware. No microphone, camera, packaged build or real profile was used. Paths are
relative to the repository root; `jv/` means `jarvis-voice/jarvis_voice/`. Line numbers are as of `a94bafd`.

Status words: **Works** (code path and tests), **Partial** (part built or only some platforms), **Broken** (a defect
found by reading), **Missing** (not built), **Improve** (works, but should change before release).

---

## 0. The ten most important findings

| # | Finding | Subsystem | Evidence | Severity (first view) |
|---|---|---|---|---|
| A1 | The sign-in gate lets the user in when the account status cannot be read. The owner's rule (9 Dec) is no Jarvis screen until signed in | Renderer | `src/renderer/features/signin/logic.ts:43-50` (`return failed ? 'open' : 'loading'`), also `:47` (not configured + Local-only = open) | High (policy conflict, needs owner call) |
| A2 | `AXE_SMOKE=1` with `AXE_SMOKE_APP_CONFIG` overrides the server's app config (payment values) in an **installed** build: this check has no `!app.isPackaged`, unlike `main.js:97` | Electron | `electron/services/app-config.js:48-51` | Medium |
| A3 | No auto-update and no Windows code signing. `publish: null`; the release-key list is empty, so any future update is refused | Packaging | `electron-builder.yml:27`, `:97-100` (no signing); `electron/services/update-signature.js:39` | Release blocker (owner: certificate) |
| A4 | The emergency stop sends one POST to the engine with no retry, does not stop Chrome control, and has a dead `sidecar` target | Computer control | `electron/services/emergency-stop.js:17,35-36`; `electron/services/voice-beta/screen.js:84-104`; `electron/main.js:1524-1546` | Medium (safety) |
| A5 | The upload question (SA-04) covers shell commands and screen typing only; uploads by connectors, browser forms or app tools rely on those tools' own gates. Detection is a regex list | AI engine | `jv/agent.py:1809-1812`; `jv/safety.py:2355-2414` | Medium (safety design) |
| A6 | "Delete all my data" misses the old `axe` folder after a failed move, the Linux portal token, a `JARVIS_DATA_DIR` folder and the keychain entry | Data | `electron/services/data-wipe.js:43-55`; `main/bootstrap/legacy-profile.js:66-78`; `jv/linux_screen_helper.py:122-124`; `electron/services/usage-log.js:27-30` | Medium (privacy promise) |
| A7 | The home screen (orb, Stage, chat drawer, TopBar, Onboarding) has only the whole-window error boundary: one throw there blanks the app | Renderer | `src/renderer/main.tsx:48`; boundaries only at `app/App.tsx:559,584,599` | Medium |
| A8 | The wake-word process is stopped with `child.kill()` only; a venv `python.exe` is a launcher, so the real interpreter can be left running. The engine itself uses a tree kill | Electron | `electron/main.js:868-873` vs `electron/services/computer-runtime.js:6,43-62` | Medium |
| A9 | `uncaughtException` / `unhandledRejection` in main only log; the process keeps running in an unknown state | Electron | `electron/main.js:222-223` | Low-medium |
| A10 | The memory database's second-drive backup mirror is built but never switched on: `main.js` does not pass `mirrorRoot` | Data | `electron/services/memory/service.js:155,561`; no `mirrorRoot` in `electron/main.js` (memory set-up ~`:1588-1593`) | Low |

Also worth knowing: the security basics are strong (sandbox and isolation on every window, sender check on every IPC
handler, IPC allowlist equal to handlers, fuses on, encrypted keys with no plain-text fallback, engine token per launch).
The weak spots are policy edges and recovery paths, not the walls.

---

## 1. Electron main process

Sizes: `electron/` about 43.6k lines; `electron/main.js` 2,756 lines; `electron/preload.js` 490; `main/ipc/` 41 files,
5,277 lines; biggest services `desktop-presence.js` 1,326, `voice-beta-manager.js` 1,074, `routines.js` 979,
`desktop-presence-native.js` 813, `command-policy.js` 792, `chrome-control.js` 771, `key-store.js` 608.

### 1.1 Main, startup and shutdown

| Item | Status | Evidence | Note |
|---|---|---|---|
| Profile selection | Works | `main.js:94` (`AXE_PROFILE` only when not packaged), `userData` pinned at `:110` | |
| Smoke flags | Works | `main.js:97` (`SMOKE = !app.isPackaged && AXE_SMOKE==='1'`) | but see A2 for `app-config.js` |
| Single-instance lock | Works / Improve | lock `main.js:229`; on failure a 1.5 s busy-wait blocks the thread (`:231-232`) before `app.exit(0)` | use a timer, not a spin |
| Start order | Works | crash records and safe mode `:2595-2599` → update guard `:2602` → session → IPC registration `:2618-2624` → services → static server on 127.0.0.1 `:670-701` → window → tray | |
| Failed start | Works | error box and `app.exit(1)` `:2730-2735` | |
| Shutdown | Works | `before-quit` → `shutdownServices()`, 39 steps each capped at 2.5 s (`:2409-2456`), clean-exit mark (`:2738-2752`) | |
| Timers | Partial | memory ticks `.unref()` `:2396,2398`; `learnedWake.timer` (`:2270`) is never cleared, `stopWakeWord` clears only `wake.timer` (`:869`) | |
| Crash handling | Partial | `uncaughtException` logs only (`:222-223`, A9); `render-process-gone` writes a record and offers Reload/Quit (`:574-582`); unresponsive guard `:514`; `child-process-gone` record `:2611-2614`; crash loop → safe mode `:2598` | |

### 1.2 Preload and IPC

| Item | Status | Evidence | Note |
|---|---|---|---|
| Bridge surface | Works | `preload.js:473-490`: frozen `jarvisConfig`, `electronAPI {invoke, send, on}` | |
| Channel allowlist | Works | 437 channels `preload.js:24-462`; unknown channels refused `:465-484`. `node tools/check-ipc.js` (run 24 Dec): `allowlist 437 · handled 437 · owed 0 · unreachable 0` | `docs/IPC_CHANNELS.md:27` still says 422: stale |
| `on()` listeners | Improve | not allowlisted (`preload.js:485`), a documented choice (`:20`) | low risk with sandbox + sender check, but allowlisting is cheap |
| Sender check | Works | every `ipcMain.handle/on` wrapped once (`main.js:45-82`): top frame only, not `about:`, `isAppUrl`; refusals logged; People gate `:66-71` | `tests/node/cleanroom-sa-frame-guard.test.js` |
| Input validation | Partial | hand-written per handler; helpers `electron/main/ipc/validate.js` (237 lines), `channel-checks.js` (213); `checked()` uses `validate.guard` (`main.js:1014-1030`) | no schema layer |
| Thin validation | Improve | `electron/main/ipc/memory-handlers.js:91-117`: 26 handlers pass raw payloads (`memory:remember`, `memory:update` patch, `set-digest-cap`) | DB-only; export/import use native dialogs |
| Risky handlers | Works | `open-external-link` https/mailto only (`main.js:1035-1044`); `legal:open` fixed list; token saves through `checked` (`:1133-1134`) | |
| Channels with no caller | Low | `close-window` (`main.js:1045`) has no renderer caller; 124 allowlisted channels are never invoked by a literal string in `src/renderer` (some by variable) | candidate list for a caller audit |

### 1.3 Windows and web security

| Item | Status | Evidence |
|---|---|---|
| Main/info windows | Works | `baseWebPreferences` `main.js:443-453`: `contextIsolation`, `sandbox:true`, no `nodeIntegration`, no `webviewTag`, `devTools: IS_DEV` |
| Side windows | Works | `electron/services/app-window-prefs.js:32-44` forces safe settings (answer cards, area select, cursor ask, presence, gesture HUD); test `app-window-prefs.test.js` |
| Duplication | Improve | `main.js` keeps its own copy of the same preferences instead of `appWebPreferences` |
| Browser windows | Works | own session partition, `guards.pagePreferences` (`electron/services/browser/guards.js:522-527`) |
| Navigation | Works | global `web-contents-created` (`main.js:810`) → `nav-guard.js:33-53` (window open denied, navigate/redirect/frame/webview blocked) |
| CSP | Partial | `main.js:711-734`, local pages only; `script-src 'unsafe-inline'` (Visual Hub srcdoc), `connect-src *`, `frame-src https: http:` |
| Permissions | Works / Partial | 6 permissions for own pages only (`main.js:796-800`); display media only through meeting notes (`:802-807`) with the gesture check off by default (`JARVIS_MEETING_REQUIRE_GESTURE`, QA-SEC-10) |
| App menu | Works | `electron/services/app-menu.js` (no DevTools/Reload in installed builds), applied `main.js:2583`; F12 / Ctrl+Shift+I blocked `:590`; test `app-menu.test.js` |

### 1.4 Child processes

| Process | Start | Restart | Stop on quit |
|---|---|---|---|
| Voice engine (Python) | `voice-beta-manager.js:598` (hidden window, cwd = userData) | `supervisor.js:24-33`: backoff 1→30 s, gives up after 5 crashes in 2 min; Problems entry (`voice-beta-manager.js:186-189`); test `supervisor.test.js` 22 | supervisor disposed + sync tree kill (`voice-beta-manager.js:1003-1012`) |
| Tree kill helper | `computer-runtime.js:43-62` (`taskkill /T /F`; POSIX `process-tree.js`) | | |
| Wake word | `main.js:901` | backoff `min(60 s, 2 s·2^n)` (`:942-967`) | **`child.kill()` only** (`:872`, A8) |
| Screen HUD overlay | `computer-overlay.js:564` | none | `overlay.destroy()` (`main.js:2438`) |
| PowerShell presence | `desktop-presence-native.js:680` | none | `presence.shutdown()`; services-b spec notes a PowerShell leak on its 20 s timeout (memory note, to re-check after the rewrite) |
| PTT, MCP stdio, teach, awareness | `push-to-talk.js:487`, `mcp/stdio.js:136`, … | | shutdown steps `main.js:2425-2450` |

29 files under `electron/` import `child_process`.

### 1.5 Platform layer

| Item | Status | Evidence |
|---|---|---|
| Resolver and adapters | Works | `electron/platform/index.js`; adapters windows, linux (3), macos (5), posix (1), fake (tests only, left out of the package `electron-builder.yml:39`) |
| Capabilities | Works | `electron/platform/capabilities.js` (286 lines), `platform:capabilities` (`main/ipc/platform-handlers.js:31`); tests `platform-contract.test.js`, `platform-handlers.test.js` |
| OS-check guard | Works | `tests/node/platform-guard.test.js` (allowlist may only shrink; 22 node files, 32 lines) |
| macOS | Partial | configured, never built or run (`electron-builder.yml:140`; `capabilities.js:264`) |

### 1.6 Secure storage

| Item | Status | Evidence |
|---|---|---|
| Key encryption | Works | Electron `safeStorage`, envelope `{enc:"jarvis-dpapi-v1"}` (`key-store.js:6-9,98,171`); files in userData (`main/shared/paths.js:12-15`) |
| No plain-text fallback | Works | save refused when encryption is unavailable (`key-store.js:214-224`); Linux `basic_text` refused (`:33-47,226-236`) |
| Keys never in the page | Works | placeholders; main swaps the real key per provider host (`main.js:737-794`) |
| Atomic key files | Works | temp+rename `key-store.js:466-469`, `.bak` kept |
| Tests | | `key-store*.test.js` (5 files), `key-proxy.test.js`, `key-reveal.test.js` |

### 1.7 Packaging

| Item | Status | Evidence |
|---|---|---|
| asar and fuses | Works | `electron-builder.yml:11-26` (runAsNode off, asar integrity, only-load-from-asar, no NODE_OPTIONS / inspect) |
| Shipped runtimes | Works | `extraResources` `:43-96` with GPL and model filters |
| Package check | Works | `tools/check-package.js` (346 lines) refuses dev tools, tests, extra venv packages, missing notices, a bundled Claude CLI (`:317`) |
| Uninstall cleanup | Works (code) | `build/installer.nsh` `customUnInstall` (reminder tasks, Run values), wired `electron-builder.yml:192`; test `installer-uninstall.test.js`; never run on a real uninstall |
| Windows signing | Missing | no signing config in `win:` (`electron-builder.yml:97-100`) |
| Auto-update | Missing | `publish: null`; no `autoUpdater`; `update-signature.js:39` `RELEASE_KEYS = []` |
| Stale build config | Improve | `pnpm-workspace.yaml` `allowBuilds` names `@google/genai`, `bytenode`, `protobufjs`, none of which is in `package.json` or `pnpm-lock.yaml` |

---

## 2. Renderer (React)

Sizes: 201 `.tsx` + 281 `.ts` non-test files under `src/renderer`; biggest `i18n/en.ts` 3,311, `i18n/bn.ts` 3,276,
`types/ipc.ts` 2,031, `features/home/orbScene.ts` 1,129, `people/PeopleSection.tsx` 1,113, `self/SelfPage.tsx` 1,006.

| Area | Status | Evidence | Note |
|---|---|---|---|
| Entry and windows | Works | `main.tsx` picks the window by route (area, ask, card, gesture, wallpaper, presence, info, main); main = `<ErrorBoundary scope="window"><App/></ErrorBoundary>` (`main.tsx:48`) | |
| Shell | Works | `app/App.tsx` (630 lines): `AccountGate` → `Shell` (`:117-122`) | |
| State | Works | no router or state library; `useReducer(chatReducer)` (`hooks/useJarvis.ts:76`), small stores via `useSyncExternalStore`, one context (`useJarvis.ts:27`) | simple and testable |
| IPC client | Works | `services/ipc.ts`: `invoke` never throws, failures are `{ok:false, code}`; all 313 literal channels it calls are on the preload allowlist | |
| Chat persistence | Works / Improve | `chats:upsert` (`services/chatPersist.ts:40`); past chats delete/rename rewrite the whole file (`features/history/pastChats.ts:65-73,95-104`), which can race a live upsert (lost update, from code, not reproduced) | move delete/rename into main's chat store |
| Settings | Works | `voice-beta:get-config` / `save-config` (`features/settings/useVoiceConfig.ts:13,26`) plus localStorage in 27 files | |
| Navigation | Works | own page state (`App.tsx:127-134,262`); 9 pages lazy (`:81-89`, Suspense `:585`); map lazy | |
| Sign-in gate | **Improve (A1)** | `features/signin/logic.ts:43-50` opens on a failed read; test `signin.test.tsx` pins this behaviour | owner rule says login required |
| Face Lock gate | Improve | failed status read = "off" (`features/facelock/useFaceLock.ts:16-17`); window blank while first read is out (`App.tsx:458-459`) | fail-open by design ("never lock by mistake"); owner should confirm |
| Error boundaries | Partial (A7) | window `main.tsx:48`; Settings `App.tsx:559`; each lazy page `:584`; past chat `:599`. None for Stage/orb, drawer, TopBar, Onboarding, Launcher, Tour, banners | |
| Accessibility | Works | 348 `aria-label`, 368 `role=`, 32 `aria-live`; drawer tablist and `inert` (`App.tsx:503-540`); skip link `:462`; focus trap in 8 components; reduced motion (`services/motion.ts`; orb slows, never stops, `Core.tsx:365-368`) | no automated a11y scanner (axe) in tests |
| i18n | Works / Partial | `t()` (`i18n/index.ts:120`); missing Bangla key in the main tables is a compile error; feature-local tables (e.g. `people/strings.ts`) fall back to English | UI-05 (English lines in Bangla) open |
| Orb loop | Works | rAF, skips when `document.hidden` (`orbScene.ts:794-797`), eases to rest only when covered and calm (`Core.tsx:98-101`), `dispose` frees GPU (`orbScene.ts:1097-1110`) | matches the owner's always-moving rule |
| Code splitting | Works | three.js via `import('./orbFactory')` (`OrbLayer.tsx:108`), maplibre via lazy map, mediapipe via `trackerLoader`/`meshLoader` | |
| Bundle | Improve | `vite.config.mts`: `chunkSizeWarningLimit: 900`, no `manualChunks`; last measured start script 2,987.74 kB (FINAL_QA_REPORT PS-06) | memory goal 350 MB still missed (PS-06) |
| Leaks | Works / Low | IPC listeners return their unsubscribe; one window listener per media element never removed (`services/audioDevices.ts:87`, grows one per call) | |
| Dead code | Works | no TODO/FIXME; `features/awareness/fakeIpc.ts` used only by tests | unimported-module scan incomplete |
| Tests | Works | 204 test files, about 2,113 cases; vitest + jsdom + Testing Library; run result in BASELINE_AUDIT section 9 | |

---

## 3. AI engine (Python, `jarvis-voice`)

Size: about 62.8k lines; biggest `identity_gate.py` 2,751, `safety.py` 2,637, `screen.py` 1,992, `agent.py` 1,937,
`config.py` 1,912, `lean.py` 1,686, `gemini_relay.py` 1,604, `server.py` 1,231. Electron side: `voice-beta-manager.js`
1,074 + `voice-beta/` 16 files, 4,311 lines.

| Area | Status | Evidence | Note |
|---|---|---|---|
| Runtime | Works | FastAPI/uvicorn bound to 127.0.0.1, port from env or 0 (`server.py:1213-1231`); launched by `voice-beta-manager.js:598` with the venv Python (`electron/services/voice-runtime.js:39-57`); `PYTHONHOME`/`PYTHONPATH` removed (`voice-beta/shared.js:356-392`) | |
| Transport and auth | Works | JSON lines on stdout to main (`voice-beta-manager.js:616-656`); main → engine loopback HTTP with a 32-byte token per launch (`:550`), `hmac.compare_digest` (`server.py:256`), Host check against DNS rebinding (`:237`); page gets the token on 6 routes only (`engine-auth.js:20-28`) | strong |
| Orphan guard | Works | exits when the parent PID is gone (`server.py:123-135`) | |
| Liveness | Partial | `GET /beta/health` (`server.py:361`), start timeout 5 min; no periodic ping, so a hung (alive, silent) engine is not restarted | |
| Agent loop | Works | Claude Code CLI via `claude_agent_sdk` (`agent.py:1-16`, `agent_sdk.py`); `max_turns` 40 (`agent_config.py:44`); every tool call through `PreToolUse` `on_failure="block"` (`agent.py:496`) and `can_use_tool` (`:523`); watchdogs 90/120/5/8 s (`:72-83`) | CLI is fetched on the user's yes, not shipped |
| Providers | Works | agent lane: Anthropic, OpenRouter (Anthropic-shaped), Gemini through the loopback relay with opaque tickets (`agent_config.py:265-327`), Ollama, Jarvis Cloud (`:353`); talk-only lane adds Groq (`pipeline.py:403-437`) | |
| Fallback | Works | `brain_ladder.py` (quota rest 5 min, 5xx 30 s, no failover on auth errors); `_fall_back` only before speech or tools (`agent.py:1293`); circuit breaker 3 fails / 60 s (`provider_health.py`) | tests `test_provider_health`, `test_gemini_relay*`, `test_ollama_provider` |
| Model switch | Partial (by design) | new config applies at next Connect (`config.py:1285`) | |
| Safety chain | Works | `_review` order (`agent.py:1690-1735`): Local-only → notes → quiet → skill/persona → locked skills → `safety.review_tool` (hard deny from `command_rules.json`) → tool permission (`:1762`) → `_approval` (`:1794`). Approvals are a 90 s banner; no answer = no (`approval.py:41,99-130`) | about 140 safety tests |
| SA-04 upload question | Works / Improve (A5) | `sending = safety.sends_off_pc(...)` sets the question with no Full trust check (`agent.py:1809-1812`); in a tainted turn it is reworded, still asked (`:1814-1822`); tests `test_release_gates.py` `UploadAlwaysAsks` | shell and screen typing only (`safety.py:2402-2414`) |
| Taint gate | Works | `taint.py` (591 lines), download folders from main (`taint.py:168-177`, `electron/services/download-folders.js:12`) | |
| Context | Works | relies on CLI auto-compact with a model-size guess (`agent_compact.py:14-26,114-120`); `PreCompact` (`agent.py:501`); `/beta/compact` | |
| Memory | Works | engine uses the Electron memory DB through stdout round-trips (`app_memory.py:1-13`, 15 s timeout) | one store, good |
| "Ways that worked" | Partial | `procedures.py:30-36` off by default; "The app has no line for it yet" (`:35`) | QA-INV-04 still open |
| Workflows | Partial | `[agent] workflows` flag `False` (`config.py:244`), no setting in `electron/` or `src/` | HS-07 still open |
| Conversation persistence | Works | CLI session JSONL under `JARVIS_VOICE_AGENT_HOME`, resume with fresh-start fallback (`agent.py:267,326-400`) | |
| Voice | Works | Gemini Live STT (`pipeline.py`, `ears.py`), Gemini/Google TTS (`tts_gemini.py`); offline sherpa-onnx Whisper + Piper/mimic3 (`offline_voice.py:1-24`) | Piper Lessac may not be sold (LIC-05) |
| Local-only | Works | one switch, LAN Ollama + offline speech only, socket audit hook (`local_only.py:1-25`); wake word follows it (`electron/services/wake-local-only.js`) | |
| Wake word | Works | `wake_word_bg.py` (799 lines), offline KWS, parent-PID guard | real microphone not tested |
| Engine crash | Works | supervisor restart (see 1.4); `_engineGone` fails open work and declines pending approvals (`voice-beta-manager.js:748-764`) | |
| Bad `settings.toml` | **Broken (minor)** | unknown keys raise `ConfigError` (`config.py:695-728`), but a TOML syntax error (`TOMLDecodeError`) is not wrapped, so `/beta/config` answers "the JSON could not be read" (`server.py:394-399`) | file ships with the app |
| Code smells | Improve | redundant clause `agent.py:1299`; `agent.py` re-exports 5 sibling modules for test patching (`:57-65`); `providers.py` duplicates per-provider SDK calls | |

---

## 4. Computer interaction

| Component | Status | Evidence | Note |
|---|---|---|---|
| Screenshot (app channel) | Works | `electron/services/desktop-manager.js:150-208`: Face Lock → OS permission → private windows → portal / `screenshot-desktop` / `desktopCapturer`; 1280 px, JPEG 50 | tests `screens-shots.test.js`, `screens-linux-portal.test.js` |
| Screenshot (engine) | Works (Win, Linux) | `jv/hands.py:10`, `jv/screen.py`, `jv/linux_screen_helper.py`; private windows blacked out (`jv/desktop.py:224,315`) | |
| Mouse and keyboard | Works (Win, Wayland portal, X11 with xdotool) / Missing (macOS, wlroots) | `jv/hands.py:294-370` (SendInput), `jv/linux_hands.py`; `electron/platform/capabilities.js:172-180` | |
| robotjs | Works | gestures and quick actions only (`gesture-control.js:168`, `quick-actions.js:117`); Wayland swap `wayland-robot.js:189-199` | |
| Old computer sidecar | Removed | no `computer-manager`/`runner.py` left; `computer-runtime` venv now only runs the HUD (`computer-runtime.js:35`, `computer-overlay.js:546`) | QA-INV-14 owner question is now moot |
| Screen control default | Works | off unless a saved `claude` / old `uitars` (`electron/services/voice-beta/config.js:225-229`); switch `ScreenControlGroup.tsx`; tests `screen-control-default.test.js` | |
| App/window detection | Works | `awareness-focus-watch.js:24`, `jv/desktop.py`, `jv/uia.py`, `jv/linux_windows.py` | |
| Jarvis Browser | Works | `electron/services/browser/controller.js`, `automation.js:185` (stopAll) | `jarvis-browser.test.js` |
| Chrome extension | Works, off by default | `electron/services/chrome-control.js:1-40` (loopback, pairing code, per-site allowlist) | not an emergency-stop target (A4) |
| `agent-browser` | Missing | no match in `electron/`, `jarvis-voice/`, `package.json` | the nova project uses it; Jarvis does not |
| macOS permissions | Partial | `electron/platform/permissions.js`; never run on a Mac | |
| Wayland portal | Works (code) | `jarvis-computer/portal_screenshot.py`, `portal_shortcut.py` | not hand-tested at this commit |
| Checks around actions | Works / Improve | `jv/action_checks.py` (fingerprint, focus, password boxes, re-find); `jv/screen.py:1539-1600` (settle, new picture, stop after `max_no_change`) | `unchanged_claims = false` (`jarvis-voice/settings.toml:195`): "done" not held back when nothing changed |
| Emergency stop | Works with gaps (A4) | Ctrl+Alt+Esc `emergency-stop.js:35`, targets `:36`, 8 s cap `:44`; engine `POST /beta/stop-all` (`server.py:673-686`) → `stop_all.py` latches hands (`hands.py:271-291`); spoken stop `live_eye.py:717` | shortcut registered only while hands are on; no physical-Esc stop on Wayland (`capabilities.js:188-189`); `input_watch = false` (`settings.toml:163`) |

---

## 5. Data

| Component | Status | Evidence | Note |
|---|---|---|---|
| Memory DB open | Works | `electron/services/memory/db.js:18` (WAL, foreign keys, busy timeout), `:80-102`; newer schema refused (`schema.js:200`) | comment `db.js:21-22` says "keep on 12.x", but `better-sqlite3` is 13.2.0 (`package.json`) |
| Migrations v1→v4 | Works (tests) | `schema.js:160-221` (one transaction per step), copy first with `VACUUM INTO .bak-v<N>` (`db.js:67-77`); `memory-migrations.test.js` | never run on a real long-used file; all memory tests use a `node:sqlite` stand-in (`tests/node/_memory-sqlite-shim.js`), not better-sqlite3 inside Electron |
| Health check and repair | Works | `quick_check` (`db.js:110-116`); damaged file set aside, newest good backup restored (`db.js:212-237`, `service.js:277-310`); banner `MemoryRecoveryBanner.tsx` | repair ignores the `.bak-v<N>` copies |
| Memory backups | Works / Partial | online backup `db.js:185-198`, thinning 7/4/12 (`config.js:144-150`), "Back up now" (`service.js:1340-1350`); update guard copies data before a new version runs (`update-guard.js:28`) | mirror never on (A10) |
| Workspaces DB | Works / Improve | `workspaces/store.js:75`; an unhealthy file is reported but still opened (`recovery.js:28`) | |
| Chats | Works | `chat-store.js`: 500 chats / 5 MB, archive JSONL, temp+rename with retry, sync flush on quit (`:137-170,318-326`), unreadable file kept aside (`:218-223`) | falls back to in-place write if rename fails; typed PINs not masked (HS-11) |
| Skills, notes, routines, lessons, problems, blocked list, photos, faces | Works | temp+rename in `skills/library.js:90-117`, `notes-folder.js:232`, `routines.js:479`, `lessons-store.js:33`, `problems.js:188`, `user-blocked.js:52-122` (also `.bak`), `file-memory/store.js:90-94`, `visual-memory/faces.js:207-209` (sealed) | `problems.js:28` keeps 400 chars of each request (QA-INV-16) |
| Non-atomic writes | Improve | `window-state.js:106`, `browser/settings.js:75`, `app-config.js:68`, `identity/memory-scope.js:782`, `data-wipe.js:65` | low stakes, but a crash can truncate them |
| Settings | Works | `voice_beta.json` encrypted through the key store (`voice-beta-manager.js:98`, `voice-beta/config.js:501`); engine defaults in `jarvis-voice/settings.toml` | |
| Keys | Works | see 1.6; memory DB is plain SQLite with secrets stripped before writing (`db.js:6-7`), not encrypted | |
| Delete all my data | Works with gaps (A6) | `data-wipe.js:43-55,110-131`, runs at next start before any service opens a file (`main.js:113-125`); leftovers listed in `erase-result.json`; test `data-wipe.test.js` | misses listed in A6; online account data by design |
| Profiles | Works | `AXE_PROFILE` dev only (`main.js:93-94`); old `axe` profile moved with per-file size check (`main/bootstrap/legacy-profile.js`) | a failed copy leaves `axe` forever |

---

## 6. What should improve first (architecture only)

In order of risk to a customer, not of effort. Security and legal items are in BASELINE_AUDIT section 11.

1. Decide and fix the sign-in gate's fail-open (A1) and the installed-build smoke override (A2).
2. Emergency stop: retry the engine stop, add Chrome control as a target, remove the dead `sidecar` target (A4).
3. Close the "Delete all my data" gaps (A6) so the privacy policy's promise holds.
4. Error boundaries around Stage, drawer and TopBar (A7).
5. Tree-kill the wake word (A8); handle `uncaughtException` with a crash record and restart offer (A9).
6. Periodic engine health ping; wrap `TOMLDecodeError`.
7. Move past-chat delete/rename into main's chat store (lost-update race).
8. Turn on or remove the backup mirror (A10); temp+rename for the five plain writers.
9. Run the memory tests once against the real better-sqlite3 13 inside Electron.
10. Housekeeping: `pnpm-workspace.yaml` `allowBuilds`, `docs/IPC_CHANNELS.md` count, stale comments (`db.js:21-22`, `preload.js:10`), duplicated web preferences, `agent.py:1299`.
