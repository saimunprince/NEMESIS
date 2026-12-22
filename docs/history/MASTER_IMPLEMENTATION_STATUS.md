# Master Implementation Status

Resumable plan for the "Master autonomous engineering" brief (received 2 December 2026). At the start of any session: read this file, check `git status` and the worktrees under `.claude/worktrees/`, then continue from **Next task**.

Status labels: NOT_STARTED · IN_PROGRESS · IMPLEMENTED · TESTED · VERIFIED · BLOCKED · NOT_VERIFIED.
IMPLEMENTED ≠ TESTED ≠ VERIFIED.

## Current state (the one place for test counts)

This section is the source of truth for test counts and overall state. Other documents point here and do not repeat the numbers. When you re-run the suites, replace the table and the date; do not add a second table.

Measured 19 December 2026 on Windows 11, in the worktree `people-fixes` (commit `edb84bb` plus the uncommitted People review fixes, T-041 in `IMPLEMENTATION_STATUS.md`), by the integration run of that work. The 14 December table (commit `8bb3eb7`) is in the last paragraph of this section.

| Suite | Command | Result |
|---|---|---|
| Node unit tests | `node --test "tests/node/*.test.js"` (`pnpm test`) | 1675 tests: 1664 pass, 0 fail, 11 skipped |
| Python voice engine | from `jarvis-voice/`: `python -m unittest discover -s tests -t .` (`pnpm test:py`; the run used `node tools/run-py-tests.js voice`) | 3069 tests: OK, 34 skipped (one run). Coverage, measured 14 Dec: 81% of lines (`node tools/dev-tools.js py-coverage voice`; `agent.py` 72%, the audio modules `ears.py`, `clip_ears.py`, `tts_gemini.py` and `pipeline.py` 24-55%) |
| Computer sidecar | from `jarvis-computer/`: `python -m unittest discover -s tests` (`pnpm test:computer`) | 616 tests: OK, 1 skipped |
| Interface | `pnpm ui:test --maxWorkers=2` | 1640 tests pass, 146 files; `npx tsc -p src/renderer/tsconfig.json` exit 0 |
| IPC contract | `node tools/check-ipc.js` | allowlist 298, handled 298, owed 0, unreachable 0 |

**The IPC row is out of date** (DOC01, 19 Dec 2026). `node tools/check-ipc.js` at `edb84bb` (head of `main`, 19 Dec): allowlist 296, handled 296, owed 0, unreachable 0. The other rows were not re-run for this note. How 367 became 266 and then 296, and where the function of every removed channel lives now, is in the section "IPC count: 367 to 266 to 296 (DOC01)" below. The remediation wave's uncommitted working tree adds channels of its own (305 when this note was written: `devices:*` for trusted devices, `local-only:get` / `local-only:set`); that number changes until the wave is merged and re-counted. **Open:** `docs/IPC_CHANNELS.md`, the per-channel register with the validation rating, still stops at the 249 channels of 14 Dec; the 47 added since `c82827e` have no row and no rating (a dated note says so there since 19 Dec).

Checked in the running app on 14 Dec (test profile, development build, never the packaged app): every page and every Settings section opens with no broken text, overflow or page error; a typed question is answered (7.0 s with the engine up); a conversation reaches the memory store and a digest keeps a fact from it. Not checked by anyone yet: gesture control with a real hand and camera, voice in and out, Face Lock with a camera, the phone, a clean-machine install, Linux and macOS after these changes.

The earlier tables are replaced by this one: 14 Dec 2026, commit `8bb3eb7`: Node 1125 (1119 pass, 6 skipped), engine 2102 (19 skipped), sidecar 605, interface 1098 (111 files), allowlist 367 (before the later 14 Dec removal of 118 channels); 8 Dec 2026, commit `fc48a45`: Node 683, engine 920, sidecar 118, interface 336, allowlist 295. The classic interface and its tests were removed on 14 Dec.

Notes on this run:
- The Python engine suite was run with `JARVIS_OLLAMA_URL` pointed at a closed local port so that no test calls a real Ollama machine on the network. Without it, one test may reach the owner's server.
- Since 8 Dec 2026 (later the same day) the variable is no longer needed: the live Ollama tests run only when it is set. Work on the "Master Engineering Upgrade" brief is tracked in `docs/history/IMPLEMENTATION_STATUS.md` with its plan in `docs/history/IMPROVEMENT_ROADMAP.md`.
- These are unit-test results (TESTED). Nothing in this table was checked in the running app.
- The "Checks:" lines further down are the results recorded at the end of each round. They are history and are not updated.

Work since the last round table (commits `10c1e4f` to `fc48a45`, 7-8 Dec 2026), state as given in the commit messages:

| Item | Commit(s) | State |
|---|---|---|
| An unreachable Ollama server or a brain that fails to start ends the turn with a plain error and a Retry card; later lines start a brain again | 10c1e4f, f644631 | TESTED |
| Honest replies: a claim of saving / sending / opening with no matching tool call is replaced by an honest line | 795f567 | TESTED |
| Lean mode (small Ollama models): memory saves, forget, reply language, echo guard, typed tool calls never spoken | 7d3e100, 4f631c0, 28637de, fe839fb, 5dba119, c7d3127, e6bbee7 | TESTED; 7d3e100 reports a direct model probe (0/4 to 4/4) |
| Local brain: the user's turn comes first, background jobs wait or stop | fc48a45 | TESTED |
| Classic UI round 11 (Face Lock screen, interrupted replies show their words) and the no-answer card in Jarvis Voice | 2c0cb56, 20f3def | TESTED (unit tests on the app-drawn pieces: `jv-round11-facelock`, `jv-turn-card`, `jv-stale-stream`); the screens were not re-checked in the app for this update |
| Voice benchmark full run on TTS-made audio | add3f95 | done, see `docs/VOICE_BENCHMARK.md`; the owner's own recordings are still not run |

Open questions that could not be settled from the code or the documents are in `docs/history/OPEN_QUESTIONS.md`.

## IPC count: 367 to 266 to 296 (DOC01, 19 Dec 2026)

Remediation item DOC01. The table above said 367 (measured at `8bb3eb7`, 14 Dec); the audit snapshot `cb252b0` (15 Dec) had 266; `edb84bb` (19 Dec) has 296. Every count below was computed from the commit itself (preload and `electron/**/*.js` read with `git cat-file`, the same patterns as `tools/check-ipc.js` at `edb84bb`), not from the working tree. "Allowlist" is the set of names in `electron/preload.js`; "handled" is the set of channels with a handler in `electron/`.

| Commit (date) | Allowlist | Handled | Unreachable | What changed |
|---|---:|---:|---:|---|
| `acd6f94` (9 Dec) | 382 | 382 | 0 | consolidation baseline |
| `5db8d80` (9 Dec) | 369 | 382 | 13 | SA-01: 13 high-risk channels taken off the allowlist; their handlers stayed (the 13 "unreachable") |
| `6d56822` (14 Dec) | 369 | 382 | 13 | classic interface removed: `ui:get` / `ui:set` gone, `app-control:ask` and `platform:capabilities` added |
| `bf2a054` (14 Dec) | 369 | 369 | 0 | the 13 unreachable handlers deleted: `system-exec-command`, `system-cancel-command`, `system-fs-op`, `http-fetch`, `kill-process`, `keyboard-press`, `keyboard-type`, `desktop-mouse-click`, `desktop-mouse-drag`, `desktop-mouse-move`, `desktop-mouse-toggle`, `desktop-scroll`, `desktop-open-application` |
| `8bb3eb7` (14 Dec) | 367 | 367 | 0 | `memory:llm-ready` and `memory:llm-reply` removed (`5f7020c`: the memory digest got its own model in main, so the page no longer relays it). **The 367 of the table above** |
| `c82827e` (14 Dec) | 249 | 249 | 0 | 118 channels that only the classic page called removed, each checked for a caller in `src/renderer`, `phone/`, main, the engine and the tools (commit message); with them three handler files (computer, onboarding, tutorial) and the write / delete / open modes of `fs-policy.js` |
| `cb252b0` (15 Dec) | 266 | 266 | 0 | 17 added by plan items of 15 Dec: `quick:run`, `doctor:run`, `safe-mode:status`, `safe-mode:leave`, `memory:conversations`, `memory:set-digest-cap`, `memory:review-drafts`, `memory:review-approve`, `memory:review-dismiss`, `memory:set-review`, `assistant-name:get`, `assistant-name:set`, `reminders:kept`, `reminders:forget`, `user-blocked:get`, `user-blocked:set`, `skills-undo`. **The 266 of the audit** |
| `edb84bb` (19 Dec) | 296 | 296 | 0 | 30 added: 27 `identity:*` (People, 16 Dec), `heard:summary`, `tool-stats:summary`, `notify:learned-quiet` (ports from zoya, 18 Dec). None removed |

So 367 to 266 is 118 removed (the classic page's channels) plus 17 added; 266 to 296 is 30 added.

**Was a feature lost?** The 118 channels of `c82827e`, grouped by what they did (descriptions from `docs/IPC_CHANNELS.md` at `8bb3eb7`) and where that function is now. "Now" was found by reading the code at `edb84bb`; nothing here was run in the app for this note.

| Group (count) | Channels | Where the function is now |
|---|---|---|
| Stubs with no function in this build (17) | `auth-start-callback-server`, `auth-stop-callback-server`, `check-for-updates`, `download-update`, `install-update`, `get-auto-update-enabled`, `save-auto-update-enabled`, `jarvis-cloud-device-key-get`, `-save`, `-clear`, `mcp-list`, `mcp-add`, `mcp-remove`, `mcp-test`, `found-us:config`, `polar-checkout`, `subscription-portal` | nothing to keep: each answered "not available". Automatic updates stay shelved. Real MCP support arrived separately (user-added connectors, `connectors:*`, 9 Dec) |
| Classic onboarding and its events to the owner's server (6) | `onboarding:step`, `onboarding:machine-scan`, `found-us:save`, `report-character`, `save-lead`, `license-passed` | removed on purpose: the interface's own first-run setup (`src/renderer/features/onboarding`) asks name, character and memory and sends none of these events. No machine scan |
| Local account and licence helpers (5) | `auth-save`, `auth-delete`, `get-stored-user`, `access-get-envelope`, `auth-logout-device` | the account is `cloud-account:*` with `auth-get-profile` / `auth-get-stored`; the licence state is `access-check` (same envelope); freeing this PC's licence slot now happens inside `cloud-account:sign-out` (`billing.releaseDevice()` in `electron/main.js`) |
| Owner settings for classic screens (2) | `plan-menu`, `support-contact` | the plan list is replaced by the payment settings in `app-config:get` (billing panel). Support contact stays shelved |
| The classic page's JSON files (21) | `load-`/`save-history`, `clear-history`, `load-`/`save-history-settings`, `load-`/`save-notes`, `load-`/`save-tasks`, `load-`/`save-memories`, `load-`/`save-imported-folders`, `get-`/`save-custom-models`, `get-`/`save-sub-agent-config`, `load-`/`save-contacts`, `load-`/`save-dashboard-settings` | chats: `load-chats` / `save-chats` (past chats can be renamed, exported and deleted); notes and to-dos: the local Notes / To-do store (HTTP on 127.0.0.1, not IPC); memories: `memory:*`; imported folders: `docindex:*` (My documents); models and agents: the AI brain settings (`voice-beta:get-config` / `save-config`). **Not carried over:** the contacts list (it served the classic WhatsApp feature, removed in `bf2a054`) and the classic dashboard layout |
| Classic voice-lane switches (6) | `get-`/`save-prefer-direct-gemini`, `get-`/`save-voice-assistant-mode`, `get-`/`save-voice-provider` | removed with the in-page Gemini voice (14 Dec); voice settings are in `voice-beta:get-config` / `save-config` |
| Keys and model list of the in-page voice (6) | `register-vertex-token`, `get-`/`save-gemini-token-backup`, `save-groq-token`, `save-openai-token`, `get-openrouter-models` | the spare Gemini key and the Groq key are saved through `voice-beta:save-config` (Settings > AI keys); Gemini and OpenRouter keys through `save-gemini-token` / `save-openrouter-token`. The Vertex token went with the in-page voice. **Not carried over:** the live list of every OpenRouter model; the brain choice uses the engine's model catalogue (`model_catalog.py`) |
| Memory calls of the in-page voice (14) | `memory:append-turns`, `memory:session-ended`, `memory:sessions`, `memory:session-turns`, `memory:context`, `memory:recall-pack`, `memory:recall-finish`, `memory:recall-usage`, `memory:due`, `memory:intention-add`, `memory:character-event`, `memory:character-events`, `memory:set-busy`, `memory:set-digest` | conversations reach the memory store in main (`createChatFeed` in `electron/main.js`, `5f7020c`); the engine recalls and remembers through main; the page has `memory:recall`, `memory:remember`, `memory:intentions`, `memory:intention-resolve`, `memory:conversations`, `memory:set-paused`, `memory:set-digest-cap`. Memory jobs wait during a conversation inside main (plan F1) |
| File-memory tools of the classic brain (5) | `file-memory:agent`, `file-memory:card`, `file-memory:grep`, `file-memory:status`, `file-memory:tool` | the engine brain works on its memory folder itself; the Memory page keeps `file-memory:list`, `read`, `save`, `delete`, `open-folder` |
| Photo memory and voice-session extras (6) | `visual-memory:status`, `visual-memory:update`, `voice-beta:forget-session`, `voice-beta:leave`, `voice-beta:visual-warm`, `voice-beta:work-close` | the Memory page saves, lists and forgets photos (`visual-memory:save`, `photos`, `forget`). **Not carried over:** editing a saved photo's words (`visual-memory:update`) and deleting one engine session transcript (`voice-beta:forget-session`; the services still have it, `electron/services/voice-beta/files.js`). Leave, warm-up and desk-close were classic page steps |
| Desktop and system information (5) | `desktop-get-active-window`, `desktop-get-screen-size`, `desktop-list-windows`, `get-detailed-system-info`, `get-processes` | gauges: `system:metrics`; windows and screen: the engine's own tools and the awareness service (`awareness:*`); a process list for the page: not carried over |
| Folders and persona files (8) | `get-documents-path`, `get-jarvis-data-path`, `get-notes-path`, `initialize-vault`, `open-vault-folder`, `pick-folder`, `read-bootstrap-files`, `write-bootstrap-file` | main makes its own folders; `file-memory:open-folder` opens the memory folder; My documents has its own folder picker (`docindex:add-folder`); the persona files are read by main and the engine (`electron/main/bootstrap/jarvis-bootstrap.js`). Editing them from the page is not carried over |
| Files, web, media, windows (8) | `read-file-content`, `search-files-content`, `save-image`, `system-open`, `web-search`, `fetch-dashboard-data`, `play-youtube-video`, `window-control` | files: `pick-and-read-files`, `docindex:search`, `docs:*`; links: `open-external-link`; web search: `voice-beta:web-search`; news and weather: `world-feed:get`, `weather:get`; YouTube: `media:play`; window: `minimize-window`, `close-window` (the new top bar has no maximise or full-screen button) |
| Computer-use sidecar driven by the page (5) | `computer:configure`, `computer:result`, `computer:run`, `computer:status`, `computer:stop` | **No route left (corrected 19 Dec 2026 after the independent check; this row first said main starts the sidecar through `voice-beta/screen.js`, which is wrong).** At `edb84bb` nothing calls `ComputerManager.runTask()` (searched `electron/`, `src/`, `jarvis-voice/`, `tools/`): main creates the sidecar, shows its status (smoke status `computer`), and stops it on screen lock and sign-out, but nothing starts a task. `voice-beta/screen.js` only relays the busy state (`onComputerEvent`, which has no caller either) and its own comment says it does not touch `computer-manager.js`. At `8bb3eb7` the only caller was `computer:run` from the classic page; the new interface never called it. Screen control in the New lane is the engine brain's own tools (`screen.py`, Windows only; off on Linux, PY-06), so on Linux, by code reading, no computer-control path is reachable at `edb84bb`. The desktop-agent wave (another branch) works in this area |
| Start-up and tutorial (4) | `startup:get-launch`, `startup:used`, `tutorial-video:info`, `tutorial-video:open-external` | `startup:get-state` / `startup:set-enabled`; the interface's tour and Explore page. No tutorial video in the new interface |

**Result:** apart from the computer-use sidecar's tasks (below), every function of the removed channels is either in the new interface by another route, or was a stub, or belonged to the removed classic page and was dropped with it. Five small functions were not carried over and no record shows the owner chose to drop them: the contacts list, the classic dashboard layout, the full OpenRouter model list, editing a saved photo's words, and deleting one engine session transcript (plus a process list and editing the persona files from the page). They are listed for the owner; none is a security function. **One larger function has no route left** (found by the independent check of 19 Dec): tasks for the Agent S3 computer-use sidecar (`jarvis-computer`) could only be started by `computer:run`, and nothing replaced it, so the sidecar is created but never runs a task; on Windows the engine brain's own screen tools cover screen control, on Linux nothing does (row "Computer-use sidecar" above). **Not verified:** no one has checked in the running app that each "now" route behaves as the old channel did; that needs a test-profile walk through Memory, My documents, Settings > AI keys and AI brain, past chats and the work desk.

## Standing constraints (from the owner and the codebase)

1. **No commit / push / publish without the owner's approval.** Work is committed locally after each round; pushing to GitHub waits for his go-ahead.
2. **One renderer (since 14 Dec 2026).** Every window is a page of the React + Vite interface in `src/renderer`. The classic UI (the prebuilt, obfuscated bundle `dist/assets/index-*.js`, the app-drawn screens in `preload.js` and `dist/jv-polish.*`, `tools/patch-bundle.js`) and the `ui:get` / `ui:set` switch were removed in `6d56822` and its follow-ups (see "IPC count" above). Items before round 8 were planned for the classic UI only; where one still matters it was rebuilt in the new interface. *(Before 14 Dec this item read "Two renderers"; corrected 19 Dec, remediation DOC01.)*
3. **No code from the four reference repositories** (CC BY-NC or no licence). Ideas only.
4. **Confirmations:** the owner decided (3 Nov 2026) that clear commands run without asking; the hard-deny list stays. The brief asks for risk-based approval → built as a setting. **Open decision for the owner:** default ON or OFF for irreversible actions (currently planned OFF).
5. Shelved by the owner, do not start: community channel, auto-update, support contact, Jarvis Cloud. *(Payment / billing and feedback were un-shelved by the owner on 8 Dec 2026 for the new interface and are in the product: lifetime licence with manual payment, `electron/services/billing.js`, `src/renderer/features/billing`. Corrected 19 Dec, remediation DOC02.)*
6. Hardware features (microphone, camera, Face Lock, gestures, real phones) are never marked VERIFIED without a real device test.

## Wave A — in progress now (10 packages, one agent each, separate worktrees)

| Pkg | What | Brief phase | Status |
|---|---|---|---|
| W1 | Ollama/local brain + cross-provider fallback | 5 | TESTED (19 + 6 tests, incl. real CLI against fake 429/unreachable servers); integrated; VERIFIED live against the owner's Ollama (model list in the running app; a full agent turn on hunter-fast answered in 2.9 s). Settings: app-drawn "AI brain" card in the profile menu (round 7) |
| W2 | Notification centre, quiet hours, hardware monitor | 10 | TESTED (21 unit tests); integrated; app boots, IPC answers; alerts NOT_VERIFIED live |
| W3 | Deep research with code-verified citations, guarded fetch | 8 | TESTED (27 tests incl. real page fetch); integrated; live model run NOT_VERIFIED |
| W4 | Background tasks with checkpoint/resume, Markdown agents | 2, 3 | TESTED (29 tests); integrated; engine boots with it; live SDK task NOT_VERIFIED |
| W5 | Undo for the brain's file changes | 1, 6 | TESTED (23 tests + hook run); integrated; live session NOT_VERIFIED |
| W6 | Reminders fire without a voice session (cron watcher) | 10 | TESTED (17 tests); integrated; real reminder NOT_VERIFIED |
| W7 | Capability self-awareness | 9 | TESTED (12 tests); integrated |
| W8 | First automated test suites (Node + Python) | 13 | TESTED: `pnpm test` 128 pass · `pnpm run test:py` 205 pass. Fixed a real bug: secret-path rule missed forward-slash paths (`~/.ssh/id_rsa`) |
| W9 | Optional approval for irreversible actions | 1 | TESTED (25 + 6 tests); integrated; switch visible in the profile menu (Off); banner NOT_VERIFIED live |
| W10 | Clipboard quick actions (opt-in) | 6, 12 | TESTED (19 tests); integrated; switch visible (Off); panel NOT_VERIFIED live |

Integration (2 Dec 2026): all nine merged into the main tree by patch, conflicts in `electron/main.js`, `electron/preload.js`, `agent.py`, `pipeline.py` resolved by hand (both sides kept; the two preload blocks verified byte-identical to their worktrees). Checks after merge (incl. W1): Node 134/134, Python 224/224, `check-ipc` 280/280 handled, smoke boot clean (engine ready, new IPC answers). One regression found in the smoke screenshot and fixed: the Your World to-do card overlapped visible loading boxes.

Open decision for the owner: reading `.env` through a shell command (`Get-Content .env`) is still allowed; only the Read tool is blocked.

**Integration steps when they report:** review each diff → copy into the main tree one package at a time (shared files `main.js`, `preload.js`, `agent.py`, `config.py` merged by hand) → `node --test tests/node/` + Python tests + `pnpm ipc:check` + smoke boot after each → update this table.

## Wave B — progress log (2 Dec 2026)

Audits written: `docs/ARCHITECTURE_MAP.md`, `docs/SECURITY_REVIEW_ELECTRON.md` (31 findings), `docs/SECURITY_REVIEW_ENGINE.md` (24 findings).

Fixed by me, tested, verified in the running app:
- **Electron E-01 (Critical)** navigation guard bypass `http://127.0.0.1:port@evil.com` → exact-origin check (`electron/services/url-guard.js`) + `will-redirect` guard. 4 tests; live: the navigation is blocked and the window stays on the app; microphone permission still works.
- **Electron E-02 (Critical)** no sender check on IPC → every `ipcMain.handle`/`ipcMain.on` registration is wrapped once in `main.js`: served only to the top frame of the app's own origin. Live: all normal IPC works, nothing refused.
- **Electron E-19/E-20** static server and `jarvis-media://` prefix check served the sibling `dist-src/` → `electron/services/path-guard.js`. 5 tests; live: `/%2e%2e/dist-src/...` → 403, normal page → 200.
- **Engine E-12 / map issue 4** background-task WebFetch judged names without DNS → resolves and requires every address public. 5 tests.

Done by 5 agents (disjoint files), all TESTED:
- S1 safety.py: one command normaliser (escapes, concatenation, env/HOME expansion, \?\ and admin-share paths, 8.3 names, ADS); all 93 verified bypass strings from the review now denied; secrets (.env, app key files, browser logins, .ssh, credential stores, env dumps) blocked for file tools and shell alike; core/system/app folders protected by "inside" checks; E-14 additions on the hard-deny list; 50 everyday commands asserted still allowed.
- S2 engine: engine token removed from the environment before any child starts; `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` verified against the real CLI (tool shells no longer see provider keys or the token); untrusted-content rule in all brain prompts + wrapped search/clipboard results; loguru diagnose off and key fields hidden from reprs; signed undo records (trade-off: undo history resets when the engine restarts); 2 MB body cap; fetch deadline + NAT64/6to4; research delimiter nonce; soul memory_dir pinned.
- S3 computer sidecar: planner code is never eval'd; an AST allow-list dispatches only the 13 real agent actions with type-checked literal arguments.
- S4 system IPC: path policy (UNC/device/ADS/8.3/traversal), write roots = user folders, secret files never readable, safe `system-open`, public-https-only `http-fetch` with redirect re-checks and caps, literal file search, process-kill policy. Note: Visual Hub can no longer read files outside the user profile unless the folder is imported.
- S5: no cmd.exe string in "open app"; key store fail-closed (no plaintext writes, no overwrite on unreadable file); feedback bridge checks Host/Origin; one log redactor (`log-redact.js`, wired in main.js); WhatsApp text no longer logged; local-data matcher linear + prototype keys stripped.

Verification after all of Wave B (2 Dec 2026): Node 193/193 · Python 271/271 · computer sidecar 17/17 · IPC 280/280 · smoke boot clean · a real work task through the engine on the owner's Ollama (`hunter-fast`) completed after the hardening (answer text not inspected).

Second round (2 Dec 2026, 7 agents + lead):
- **E-03 CSP** (lead): `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, no remote scripts, no eval. `'unsafe-inline'` stays because Visual Hub pages are model-written HTML in a sandboxed srcdoc iframe that inherits the policy. VERIFIED in the running app: eval and `new Function` blocked, remote script blocked, `<object>` blocked, WebAssembly compiles, a srcdoc page's inline script runs, no violations from the app's own content.
- **Bridge regression found and fixed** (lead): the S5 Host/Origin check refused the page's own `interview`/feedback calls (the jarvis.local redirect drops Referer). Main now adds a per-launch `X-Jarvis-Bridge` token only to requests made inside the app. VERIFIED: the feedback POST reaches the bridge.
- **E-08** `system-exec-command` checked in main by `electron/services/command-policy.js` (port of safety.py: normaliser + hard-deny + secret reads + core-folder deletes + persistence). Everyday commands run without a dialog. TESTED (186 cases).
- **E-18** native confirm dialog before `skills-save` (skipped when nothing changed). TESTED; dialog NOT_VERIFIED live.
- **E-25** phone page binds only the private LAN address and stops on sign-out and quit. TESTED incl. a real bind.
- **B6** `electron/services/supervisor.js`: voice engine restarts with backoff after an unexpected exit (gives up after 5 crashes in 2 min, never after a user stop or a config error); computer sidecar gets a crash-loop limit. `sidecars:status` IPC. TESTED (fake engine); live crash NOT_VERIFIED.
- **B7** `security.log` (`electron/services/security-log.js`, redacted, rotated): refused IPC, blocked navigation, engine tool denials (`jarvis_voice/audit.py`) and approvals. `security:recent` IPC. TESTED.
- **B8/D1/D2/D4** memory: schema v2 with backup before migrating, refusal of a newer file, provenance (`source`, confidence; guesses shown as "(maybe)"), near-duplicate and contradiction handling (nothing deleted), versioned export/import (`memory:import`). TESTED (27, plus a real better-sqlite3 run under Electron's Node).
- **D5** provider health (circuit breaker), usage log (`Jarvis Data/usage/usage-YYYY-MM.jsonl`, no prompt text) and `route()` by task type. Wired into agent.py for both lanes. VERIFIED: a real work turn on the owner's Ollama was recorded. `route()` itself has no caller yet.
- **Wave C (C1–C6)**: task lifecycle with an enforced transition table, plan/steps/evidence, priority, deadline, pause/resume, needs-input + answer, no blind re-run of irreversible steps after a crash, 4 new specialised agents with enforced tool lists, round/tool/time/concurrency caps, no recursive delegation. `/tasks/command` in the engine, `voice-beta:tasks` IPC, app-drawn **Task panel** (pill bottom-left). VERIFIED in the running app with tasks on disk: list, panel, cancel round trip, bad command refused. A real SDK task run NOT_VERIFIED.
- Fixed on the way: Python tests wrote usage lines into the real `Documents/Jarvis Data` (tests now use a temp data folder; the leaked lines were removed).

Verification after round 2: Node 279/279 · Python 344/344 · computer 17/17 · IPC 284/284 · smoke boot clean · real work turn on Ollama completed and logged. One smoke run got `engine_unreachable` on the first work call right after the engine became ready; the next run did not. Not reproduced yet.

Still open: E-10 tokens to renderer (Classic lane needs the Gemini key), E-09/E-28 Electron upgrade + fuses (needs a full regression pass), taint gate (owner decision), Wave E–G.

## Round 3 (2 Dec 2026): Waves E, F, G

- **E1 screen control** (`jarvis-computer/action_safety.py`, runner.py): an action is skipped if the screen changed since it was planned (re-plan; stop after 3); stop after 3 actions that changed nothing; stop is checked between every low-level input (typed text in chunks, drags in segments) and held keys/buttons are released. TESTED (35 new, real `_loop` with fakes); live NOT_VERIFIED.
- **E2 browser automation, E3 offline voice**: BLOCKED (need new dependencies / model downloads; owner decision).
- **E4 research**: links and local files (Documents/Desktop/Downloads, secret rules from safety.py) as sources, cited comparison tables with reference checks, history + `past_research` tool (wired in agent.py). PDF: pypdf 7.2.0 added to the engine runtime (owner approved); text extraction checked on a real PDF. TESTED; live NOT_VERIFIED.
- **D5 routing**: background tasks pick their brain with `route()`, keep the user's brain first (Ollama as fallback), fail over on quota/unreachable, record usage and health. TESTED; live NOT_VERIFIED.
- **F1 skill manifest**: version / permissions / requires parsed and validated; the save dialog names new permissions. Engine-side per-skill enforcement not built (SDK does not say which skill is active). TESTED.
- **F2 phone**: device list + Remove (`phone:devices`, `phone:revoke`), phone signs itself out after 30 days or a rejected token, "Working on" task card fed by a Supabase broadcast. `supabase/push-devices.sql` applied (2 Dec 2026, "Success"); phone page redeployed to jarvis-phone-da0.pages.dev (live app.js matches the repo). TESTED; live NOT_VERIFIED.
- **F3 Jarvis status panel** (profile menu): AI providers, usage (engine `/usage`), background processes, quiet hours, phones, recent notifications, security log. VERIFIED in the running app (screenshots; a blocked navigation shows in the log).
- **Engine start-up race fixed**: the engine socket now listens before "ready" (the first request could fail with "fetch failed").
- **G**: `docs/TESTING_STRATEGY.md`, `docs/history/PRODUCTION_READINESS.md`, `docs/CHANGELOG.md`. Installer built and the packaged app smoke-tested.

Verification after round 3: Node 314/314 · Python 389/389 (1 skipped) · computer 52/52 · IPC 288/288 · dev smoke clean · packaged smoke clean · real work turn on Ollama completed.

## Round 4 (2 Dec 2026): platform

- Electron 45.6.0 + fuses (E-09/E-28), better-sqlite3 13. VERIFIED (dev + packaged smoke, fuse wire read back, real Ollama turn).
- Key store on async `safeStorage` with a start-up cache and background writes. VERIFIED (3 files loaded async, a saved key survives a restart, no deprecation warnings).
- Skill permissions enforced in the engine (`jarvis_voice/skill_perms.py`). TESTED (16); live NOT_VERIFIED.
- E-10 reduced (Groq/OpenAI key channels removed).

Checks: Node 319/319 · Python 405/405 (1 skipped) · computer 52/52 · IPC 286/286.

## Round 5 (2 Dec 2026): the last open items

- **Visual Hub reads local drives** (owner decision): local fixed + removable drives (D:, E:, USB) readable; network/CD refused; system folders, any AppData, secrets still refused; writes unchanged. TESTED (15) + checked on this PC (D:\ readable, not writable; C:\Windows refused).
- **Taint gate** (owner decision, only when "Ask before irreversible actions" is ON): after the brain reads a web page, screen, clipboard, a downloaded file, messages or task results in a turn, a shell command, a write outside Jarvis Data, starting a background task or scheduling needs approval. TESTED (22).
- **E2 browser automation** without new dependencies: `electron/services/web-agent.js` (hidden window, own session, public sites only, DNS/redirect/sub-request checks, no password/payment typing, no downloads) + `browse_*` tools in the engine (`browser.py`), page text wrapped as untrusted, counted as taint, "web" for skill permissions. VERIFIED in Electron 45 by a script: example.com opened, read, link clicked, screenshot; 127.0.0.1, LAN and file:// refused and logged. Brain-driven browsing NOT_VERIFIED.
- **E3 offline voice** (owner approved the downloads): sherpa-onnx 1.13.8 (1.x keeps the espeak frontend), Whisper base int8 ears, Piper English + Mimic3 Bangla voices in `voice-runtime/models/offline` (282 MB, hashes in `tools/fetch-offline-models.js`). Setting "Voice without internet: Cloud / Auto / Offline" in the profile menu (default Cloud). TESTED incl. real synthesis → recognition round trips; a live voice session with the microphone NOT_VERIFIED. Bangla listening is weak (Whisper base writes Bangla in Latin letters).

Checks: Node 354/354 · Python 470/470 (1 skipped) · computer 52/52 · IPC 286/286 · smoke clean · real Ollama work turn completed.

## Next-generation roadmap — Milestone A "Trustworthy Foundation" (started 3 Dec 2026)

States: NOT_STARTED · IN_PROGRESS · TESTED · VERIFIED · BLOCKED · NOT_VERIFIED · DEFERRED.

| ID | Task | State | Evidence / limits |
|---|---|---|---|
| A0.1 | Source provenance audit | VERIFIED (audit done) | `docs/SOURCE_PROVENANCE.md`: hash/similarity against the reference tree at `e64eab8`; 9 files UNKNOWN |
| A0.2 | Licensing | BLOCKED (owner + legal) | `docs/LICENSING_AND_ATTRIBUTION.md`, `docs/THIRD_PARTY_NOTICES.md` (489 packages). No LICENSE chosen. Risks: ported vendor material, bundled `claude.exe`, Piper lessac voice (research-only data), espeak-ng GPL data, GPL codecs in PyAV, SpeechRecognition's FLAC + default Google key, GigaSpeech wake model, Bangla voice licence unknown |
| A0.3 | Architecture baseline | VERIFIED (docs vs code) | `ARCHITECTURE_MAP.md` (rewritten), `SYSTEM_BOUNDARIES.md`, `DATA_FLOW.md`, `THREAT_MODEL.md`, `IPC_CHANNELS.md` (at the time: 289 channels, validation yes 192 / partial 75 / no 22; current totals are in that file) |
| A0.4 | Doc conflict (DECISIONS vs external audit) | VERIFIED | `DECISIONS.md` 0005 |
| A4.1 | Renderer source architecture | TESTED (was IN_PROGRESS; updated 19 Dec 2026, DOC01) | own React + Vite UI in `src/renderer`, rounds 1-5 (see round 8+ below). Since 14 Dec 2026 (`6d56822`) it is the only interface; the classic bundle no longer ships |
| A4.2 | Runtime portability | TESTED | hardcoded Python path removed (`tools/run-py-tests.js`, `pnpm test:py`, `test:computer`, `test:all`); clean-machine install NOT_VERIFIED |
| A4.3 | CI | NOT_VERIFIED | `.github/workflows/ci.yml` (Node tests, IPC contract, new UI typecheck / tests / build, Python tests, Linux job, gitleaks) + `.gitleaks.toml`. `main` is pushed; a CI run result was not checked for this update |
| A5 | Security review reconciliation | IN_PROGRESS | found by reading code against the reviews and fixed: `phone:revoke` never received its id; `safety.py` allowed scheduled-task/service creation that `command-policy.js` denied; `security.log` now records sign-in/out and key saves. Closed since (3-4 Dec): `setByokProvider` wired, E-26, 0 channels without validation, engine token kept in main (5fba613). Open: top residual risk = prompt injection reaching the shell while approval/taint gate are OFF by default |

Release blockers (commercial or open source): (1) repo is public with vendor material at HEAD and in pushed history; (2) no independent UI source; (3) most of `electron/services`, `electron/main`, preload and 27 of 50 engine modules are reference code; (4) vendor media (videos, sounds, avatars, narration script); (5) no project licence, no notices shipped. *(Out of date. (2) is closed: the classic bundle is gone and the interface is built from `src/renderer`. The current list, re-measured at `edb84bb` on 19 Dec 2026, is in `docs/LICENSING_AND_ATTRIBUTION.md`, section "Update, 19 Dec 2026: release blockers at edb84bb (remediation S06)", and `docs/SOURCE_PROVENANCE.md` section 0.8. The owner's decision of 19 Dec: the project stays private, no release.)*

Checks after this batch: Node 466/466 · Python 543/543 (2 skipped) · computer 91/91 · IPC 289/289.

## Round 7 (3 Dec 2026): last feature gaps

- **AI brain card** (profile menu): main brain incl. Ollama (server URL, Check lists its models, model choice) and an ordered "if it fails, try next" list; keys never shown. The profile menu now scrolls. VERIFIED live against the owner's Ollama (4 models listed; save/restore).
- **Skill editor permissions** (jv-polish.js): version, permissions with plain descriptions, platforms, min app version, warnings; own "Save permissions" button (goes through the existing save confirmation). VERIFIED live.
- **Reminders while Jarvis is closed** (gap #28): Windows scheduled tasks under `\Jarvis\` launch `Jarvis.exe --reminder=<id>` (only the id on the command line); only the installed app registers them. VERIFIED with a real scheduled task on this PC; full packaged path NOT_VERIFIED.
- **Live model lists** (gap #27): `model_catalog.py` — a retired model is swapped for the newest stable model of the same family and tier, never another provider; event `model_resolved` reaches the app. TESTED.
- **Accessibility tree first** (gap #18): `jarvis-computer/uia.py` — the planner gets the front window's UI Automation elements and can `click_element` / `type_into` / `select_element` by index (re-checked before acting, password fields refused); pixels stay the fallback. VERIFIED on Notepad.
- **Offline wake word** (gap #16, owner approved the 17.6 MB model): sherpa-onnx keyword spotter for "Hey Jarvis" / "OK Jarvis" / "Jarvis" (+ the character's name when 5+ letters), online path kept as fallback. TESTED on synthetic speech (45/45, no false triggers in the sweep; ~3% of one core); real microphone NOT_VERIFIED; offline mode does not capture the command after the wake word.

Checks: Node 466/466 · Python 543/543 (2 skipped) · computer 91/91 · IPC 289/289.

## Rounds 8+ (3-4 Dec 2026): new UI, platform follow-ups, benchmarks, Linux

Labels: TESTED = unit tests pass · VERIFIED = seen working in the app (smoke run, owner's own use, or a live run named in the commit) · NOT_VERIFIED = needs a live check. Evidence is the commit message or the named doc.

| Item | Commit(s) | State | Evidence / limits |
|---|---|---|---|
| New UI with own source (`src/renderer`, React + Vite), rounds 1-5 | 4c6f068, 8b3c445, 9493db9, 7810ebe, 6731edc | TESTED | Vitest + typecheck (`pnpm ui:test`); switch `ui:get` / `ui:set`, classic stays default. Screens checked in smoke screenshots while built; not the default yet, so no daily use. Face Lock PIN and first-run setup NOT_VERIFIED on a clean profile |
| Classic UI rounds 7-10 (home screen, chat markdown, Copy / Retry, Bangla strings, animations pause when covered) | 3db15d7, bbcbe7b, 663f220, 3ffe47e, e191de4 | VERIFIED (smoke screenshots) | Round 10 measured GPU 83-97% -> 3-31% with Settings open. Round 9 is marked "part" in its commit |
| Security: E-26 (`.env` / env keys dev only), argument checks on every channel, Agent S3 BYOK configure | 50e081b | TESTED; BYOK configure VERIFIED in a smoke run | IPC_CHANNELS.md: 0 unchecked |
| No writes into `~/.claude` / `~/.claude.json` (engine and renderer command gate) | b65fbc8, 3037d35 | TESTED | |
| Engine quick tools without hand-back, retry once if a save never ran; Classic desk saves to app memory | acbdd3b, 440eaff | TESTED | live NOT_VERIFIED |
| Electron 45 follow-ups: async clipboard (`clipboard-compat.js`), navigation guards read the new event object, guard test against removed APIs | c2a1736, 896ad08 | TESTED | clipboard HTML / picture paste in the app NOT_VERIFIED |
| Skill developer kit (`tools/skill-dev`, 3 examples, `SKILLS_DEVELOPER_GUIDE.md`) and permission `none` | d800ed0, 060ace2 | TESTED | permission map kept in sync with the engine by a test. Installing a kit-made skill into the running app and using it in a conversation NOT_VERIFIED |
| Memory 2.0 (schema v4: fact validity, link roles, entities; `memory:entities` / `memory:entity`) + memory benchmark | 99cb19c | TESTED | benchmark is a unit test on a fixed fixture (`tests/node/memory-bench.test.js`). Migration v3 -> v4 on the owner's real memory file NOT_VERIFIED |
| Lean mode for small-context Ollama (+ fallback brains, Classic desk, tool results cut to fit) | 2421e86, 99e595c, 2802f4d | TESTED; VERIFIED per commit (8k `hunter-fast` answers, 15.5k -> 3.8k tokens) | follow-up savings (17.1k -> 4.5k, 9.1k -> 4.1k) are prompt measurements; a live turn on a fallback brain NOT_VERIFIED |
| Screen-control benchmark + `type_into` focus check | bcc10f3 | TESTED (bookkeeping tests); 6 of 7 scenarios run live once | `docs/history/COMPUTER_BENCHMARK.md`: `calc_moved` NOT RUN, 3-run pass not done, estop 2/6 PASS before the focus fix. The focus check in `uia.py` has not been re-run live |
| Voice benchmark (Bangla / English / Banglish, Whisper base vs small) | 345756a, 8dbdf6b, add3f95 | full run on TTS-made audio (7 Dec 2026) | the owner's own recordings not run yet. See `docs/VOICE_BENCHMARK.md` |
| Offline Whisper keeps Bengali letters (byte-level token join) | 7b57211 | TESTED | did not change Bangla scores on the TTS subset (neither model wrote Bengali script there); real Bangla speech NOT_VERIFIED |
| Engine token stays in main (placeholder in the page, header added by main) | 5fba613 | TESTED | closes ARCHITECTURE_MAP discrepancy #10; a live voice session after this change NOT_VERIFIED here |
| Diagnostics export (Settings, `diagnostics:export`, redacted) | 5fba613, e191de4 | TESTED | |
| Linux support (runtimes, Bash brain, policies, portal screenshots, `.desktop` apps, playerctl, autostart, wake-word mic, CI job) | 4aaea35, c1099ba | VERIFIED on the owner's Linux PC (Ubuntu 26.04, GNOME on Wayland; README) | Not on Linux yet: mouse / keyboard outside XWayland, Face Lock, push-to-talk, wallpaper, computer HUD, reminders while closed, installer (CHANGELOG) |

Checks (4 Dec 2026, history; current counts are in "Current state" at the top): Node 643/645 (2 skipped) · Python 713/724 (11 skipped, mostly Linux-only) · computer 118/118 · new UI 233/233 · IPC 294/294.

## Round 6 (2 Dec 2026, evening)

- **D3 memory meaning search**: schema v3 (`memory_vectors`), background indexer through the user's Ollama (`/api/embed`, default `nomic-embed-text`), hybrid ranking (meaning-only hits stay "weak"; proactive recall never fires on meaning alone), falls back to word search within ~700 ms when Ollama is down. TESTED (19). The owner's Ollama has no embedding model yet: `ollama pull nomic-embed-text` turns it on.
- **Small gaps closed**: taint gate also covers `steer_task`, screen typing and key presses; browser clicks/Enter on buy / pay / order / sign-up / send / transfer (English + Bangla) always ask, whatever the setting; harmless app tools (media, panels, notifications) allowed while a declared skill runs. TESTED.
- **E-10**: keys stay in main (placeholders + header swap; one bundle rule for Gemini Live). VERIFIED live with the real Gemini key.
- **E-28**: electron-builder 26 `electronFuses` with embedded ASAR integrity on (replaces `tools/after-pack.js`).
- **Whisper small** (owner approved, 640 MB on disk after trimming): "Offline listening model: Base · fast / Small · accurate" in the profile menu, default Base. On TTS-made Bangla test audio small returned nothing and base returned Latin letters, so the better choice for real Bangla speech is NOT_VERIFIED — owner to try with his own voice.

Checks: Node 388/388 · Python 495/495 (1 skipped) · computer 52/52 · IPC 288/288 · dev smoke clean · real Ollama work turn completed.

## Wave B — foundation and security (brief phases 0, 1, 13)

| # | Task | Notes | Status |
|---|---|---|---|
| B1 | `docs/MASTER_SYSTEM_AUDIT.md`, `ARCHITECTURE_MAP.md`, `SECURITY_REVIEW.md` | full audit of main/preload/IPC/Python runtimes/DB/key storage/packaging | DONE: `ARCHITECTURE_MAP.md`, `SECURITY_REVIEW_ELECTRON.md` (31 findings), `SECURITY_REVIEW_ENGINE.md` (24) | TESTED |
| B2 | IPC input validation sweep | every handler in `electron/main.js` + `electron/main/ipc/*`: type/length/path checks; tests per channel group | DONE: hardened handlers + 10 remaining files via `electron/main/ipc/validate.js` (types, caps, enums, paths, URLs, proto keys) | TESTED |
| B3 | Path-traversal and command-injection tests | `system-fs-op`, `read-file-content`, `system-exec-command`, skills, file-memory | DONE: path/command tests in command-policy, fs-policy, path-guard, safety.py (93 bypass strings) | TESTED |
| B4 | Key storage fail-closed check | confirm `key-store.js` refuses plain text when DPAPI is unavailable; test | DONE: fail-closed + no-clobber + async safeStorage (key-store tests) | VERIFIED |
| B5 | Structured log + secret scrubbing | one logger, correlation id per task/turn, test that keys never reach logs | DONE: one line format (`electron/services/log.js`), cid per voice turn / work task / background task (`jarvis_voice/logcid.py`), redaction tests in both runtimes | TESTED |
| B6 | Sidecar supervision | voice / computer / wake runtimes: health, restart with backoff, status surfaced | DONE: `supervisor.js` (voice engine restart with backoff, computer crash-loop limit) | TESTED |
| B7 | Security audit trail | append-only `security.log` (denied tools, approvals, sign-ins) | DONE: `security.log` + status panel Security tab | VERIFIED |
| B8 | DB migrations check | memory SQLite schema versions, backup/restore test | DONE: memory schema migrations with backup, newer-file refusal (v1→v3 at the time; the schema is v4 since `99cb19c`) | VERIFIED (dev + packaged) |

## Wave C — task engine and agents (phases 2, 3) — TESTED, panel VERIFIED (see round 2 above)

Builds on W4. C1 task lifecycle states + plan/steps/evidence in the store · C2 pause/resume/priority/deadline · C3 no-blind-repeat rule for irreversible steps on recovery (step marked "started" is verified, not re-run) · C4 specialised agent definitions (research, coding-read-only, planning, memory, security-review) with per-agent tool allowlists · C5 guards: round/tool/delegation caps, no recursive delegation · C6 app-drawn Task panel (list, status, stop, steer). Status: DONE (see rounds 2–3).

## Wave D — memory and model router (phases 4, 5)

D1 provenance + confidence on memories (guesses never stored as facts) · D2 duplicate / contradiction check on write · D3 optional embeddings through local Ollama (hybrid with FTS5) · D4 export/import + restore test · D5 provider health, latency and usage log; routing by task type; usage panel. Status: DONE (D1, D2, D4, D5 round 2; D3 round 6).

## Wave E — automation, voice, research extras (phases 6, 7, 8)

E1 stale-screenshot and state-verify checks in screen control; emergency stop test · E2 browser automation (needs a new dependency — decide then) · E3 offline STT/TTS fallback and offline wake word (large; needs model downloads) · E4 research: PDF/doc sources, comparison tables, history. Hardware items stay NOT_VERIFIED until tested on devices. Status: DONE (E1/E4 round 3, E2/E3 round 5); hardware NOT_VERIFIED.

## Wave F — skills, phone, desktop experience (phases 9, 11, 12)

F1 skill manifest: version, permissions, compatibility · F2 phone: device list + revoke, session expiry, task status on the phone · F3 app-drawn panels: tasks, notifications/quiet hours, security & permissions, diagnostics. Status: DONE (rounds 3–5).

## Wave G — release gates (phase 19)

Tests green · `pnpm dist` builds · installer smoke start · migrations/backup · permission tests · task recovery · model fallback · no secrets in logs → write `docs/TESTING_STRATEGY.md`, `PRODUCTION_READINESS.md`, `CHANGELOG.md` with real evidence; anything unproven is BLOCKED or NOT_VERIFIED.

## Honest scope note

The brief describes many months of work for a team. The order above delivers the most reliable value first; each wave is usable on its own. Feature count is never traded for reliability.

## Next task

All planned waves are done. Open work, in order:
1. Owner to try on real hardware: a voice session (cloud and offline, Bangla with his own voice via `tools/voice-bench` record mode), the browse tools in a conversation, the taint banner with Approval on, Visual Hub reading a file from D:.
2. Screen-control benchmark: run `calc_moved`, then the 3-run pass, with the new `type_into` focus check (`docs/history/COMPUTER_BENCHMARK.md`).
3. ~~New UI: finish the screens still only in the classic UI, then decide when it becomes the default.~~ Done 14 Dec 2026: the new interface is the only one. Five small functions of the classic page were not carried over; the owner decides whether any comes back (list under "IPC count" above).
4. Licensing: the project stays private (owner's decision, 19 Dec). The release blockers are listed in `docs/LICENSING_AND_ATTRIBUTION.md`, section "Update, 19 Dec 2026: release blockers at edb84bb (remediation S06)"; nothing there needs doing unless a release is planned, but it must be cleared first if one ever is.
5. Remediation wave of 19 Dec 2026 (`docs/REMEDIATION_PLAN.md`): status per item in `docs/history/IMPLEMENTATION_STATUS.md`.
