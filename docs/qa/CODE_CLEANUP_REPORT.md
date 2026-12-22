# Code cleanup report (candidates only)

Status: refreshed on 22 Dec 2026 for the final QA mission (phases 1-2). **Nothing was removed or
changed.** Every row is a candidate with its proof and a confidence. Deleting anything needs a separate,
reviewed change with the test suites run.

- Read at: worktree `NEMESIS-qa`, branch `final-qa`, from `main` `123d69d` (22 Dec 2026).
- The first draft (19 Dec) read `6507845`. Every 19 Dec row was re-checked; the "22 Dec" column says
  whether it still stands. The waves that were pending then (desktop agent wave 2, Roamies) are merged,
  so the "RECHECK AFTER MERGE" marks are resolved below.
- Evidence (commands and outputs): `docs/qa/TEST_EVIDENCE/inventory-scans-2026-12-22.md`.
- Confidence: **High** = zero users found by two independent searches and the reason is understood.
  **Medium** = zero static users, but a dynamic use (name built at run time, another process, owner
  intent) cannot be ruled out by reading. **Low** = suspicion only.

## For the owner, in short

- **Safe to remove after one review and a test run** (High): 4 unused runtime packages in `package.json`,
  unused files in `dist/` and two builder filters (about 23 MB of unused recordings, music, fonts and videos,
  and about 6 MB of engine tests that ship in the installer), a handful of functions nobody calls
  (DC-03, DC-04, DC-08, DC-14, DC-17, DC-19, DC-21).
- **Needs your decision first**: retiring the old computer sidecar (DC-01, about 2,700 lines plus a Python
  runtime), the in-app browser window that the new Jarvis Browser replaces (DC-02), the memory entity
  channels (DC-05), the bundled videos (AS-04), old classic-interface data reads (DC-16).
- **Not cleanup, but found during the search**: the push-to-talk key bug (BUG-01) and the wake word that
  ignores Local-only (BUG-06). These are behaviour bugs, listed so nobody deletes the code around them by
  mistake.

## 1. How the search was done

All scans were read-only scripts run from a scratch folder against the worktree. They are regex based,
not a type checker; misses are possible where names are built at run time. The scripts and their full
output are in the evidence file.

| Scan | Method |
|---|---|
| A. IPC callers and events | Every channel in the preload allowlist searched as a quoted string in non-test `src/renderer` files (not `types/ipc.ts`); every `.send(` / `broadcast(` event in `electron/` searched for a listener. Plus `node tools/check-ipc.js`: `allowlist 433 · handled 433 · owed 0 · unreachable 0`. |
| B. Unreachable files | Renderer: `import` / `export from` / `import()` graph from `src/renderer/main.tsx`. Electron: `require()` graph from `electron/main.js` + `electron/preload.js` (directories resolved to `index.js`). |
| C. Unused exports | Electron `module.exports` names and renderer `export` names searched as whole words in every other file, split production / test; then narrowed to names that are not used even inside their own file. |
| D. UI controls | 903 interactive JSX elements (buttons, inputs, selects, switches, menu items, chips) in `src/renderer/**/*.tsx` checked for any `on…=` handler, `href`, `type="submit"` or `disabled`; the 31 flagged were read one by one. |
| E. Dependencies | Each `package.json` dependency searched as `require` / `import` / `from` in `electron/`, `src/`, `tools/`, `tests/`. Python: each pin in `jarvis-voice/requirements.txt` checked with `importlib.metadata` in `voice-runtime/venv` for "who requires it", then the top-level ones grepped for an import in `jarvis_voice/` and `server.py`. `jarvis-computer/requirements.txt` grepped per file. |
| F. Stale doc paths | Every `electron/…`, `src/…`, `tools/…`, `tests/…`, `jarvis-voice/…` path in `docs/*.md` and `README.md` checked for existence. |

## 2. Possible bugs found during the search (not cleanup)

| ID | Finding | Proof | 22 Dec | Confidence |
|---|---|---|---|---|
| BUG-01 | **The global push-to-talk key reaches nothing.** `push-to-talk.js` `_emit()` sends `press` / `hold` / `release` / `tap` only as the page event `ptt:event`; no page code listens. The listener left with the classic page (`6d56822`). The on-screen hold button and the floating window call `voiceSession.talk()` directly and still work. | `electron/services/push-to-talk.js:504-510`; grep `ptt:event` in `src/renderer`: no match, not even in `types/ipc.ts`; the page hears `ptt:state` only (`features/settings/VoiceSection.tsx:88`) | **Still open** | High (by reading; a hand test on Windows confirms) |
| BUG-02 | `ptt:recording` has a handler, no sender (Settings now offers fixed choices). | scan A | Still | High |
| BUG-03 | `emergency-stop:event` had no page listener. | scan A | **Partly fixed**: `features/status/StatusPage.tsx:222` re-reads the stop key row on it; Home still shows nothing | High |
| BUG-04 | `file-memory:changed`, `visual-memory:face-changed` broadcast, no page listener: the Memory page does not refresh when the brain writes memory files. | `electron/main/ipc/file-memory-handlers.js:30`, `visual-memory-handlers.js:85`; scan A | Still | Medium |
| BUG-05 | **New.** Jarvis Browser settings (keep logins, record history, search engine, downloads folder), the downloads list and cancel, tab reorder, page screenshot and the automation status have handlers but no page control. History is recorded by default and can only be cleared, not switched off. | `electron/main/ipc/browser-handlers.js:73-111`; `electron/services/browser/settings.js` `DEFAULTS` (`recordHistory: true`); scan A lists the 7 channels | New | High |
| BUG-06 | **New in this report (was inventory item 15).** With the wake word on and no offline wake model, `wake_word_bg.py` runs `--mode online` and sends microphone audio to Google (`recognize_google`); nothing checks Local-only. | `electron/main.js:858-871`, `wake_word_bg.py:607` | Still open | High |

## 3. Dead or unreachable code

### 3.1 The 19 Dec candidates, re-checked

| ID | Candidate | 22 Dec | Proof today | Confidence | Note |
|---|---|---|---|---|---|
| DC-01 | Agent S3 computer sidecar task path: `ComputerManager.runTask()`, `configure()`, task / restart machinery (`electron/services/computer-manager.js`, 1081 lines), `jarvis-computer/runner.py` (1607), `action_guard.py`, `x11_auth.py`, `wayland_input.py`, the `computer:event` page event | **Still dead** | `runTask(` has no caller in `electron/`; `ComputerManager` built with `prewarm:false` (`electron/main.js:1417`); `computer:event` has no listener (scan A) | High | Owner call. `docs/INTELLIGENCE_UPGRADE_PLAN.md` section 4 also lists it for removal. Keep the parts still used: `overlay_hud.py`, `overlay_marks.py`, `esc_guard.py`, `desktop_layout.py`, `jarvis_overlay.py`, `linux_windows.py` (awareness, `awareness-manager.js:382`), `screen_link.py`, `portal_*.py`, `action_safety.py` (mirrored), `computer-overlay.js`, `computer-runtime.js`. |
| DC-02 | In-app browser window: `open-neural-browser`, `openNeuralBrowser()`, `features/windows/BrowserWindowPage.tsx`, `mode=browser` route | Still dead | no page caller (scan A) | High | The Jarvis Browser panel (workspace hub) now does this job. Owner call, but the case for removal is stronger than on 19 Dec. |
| DC-03 | `main-window-close` page event | Still | `electron/main.js:566`, no listener (scan A) | High | |
| DC-04 | Preload extras `onUpdateLog`, `onUpdateStatus`, `setZoomFactor`, `getZoomFactor`, `launch.quiet` | Still | `electron/preload.js:476-482,496`; no use in `src/renderer` | High | Shrinks the page's API surface. |
| DC-05 | `memory:entities` / `memory:entity` IPC and service methods | Still | no page caller (scan A); tests only | Medium | Decide: build the entity view or drop the channels. |
| DC-06 | `ptt:recording` handler | Still | BUG-02 | High | |
| DC-07 | `platform-utils.js` unused functions | **File deleted** (`7852d20`). But two of its dead functions **moved** with it: see DC-21 | - | - | |
| DC-08 | `relocateVenv()` (`python-runtime.js`), `getJarvisMemoryDir()` (`main/bootstrap/jarvis-bootstrap.js`) | Still | scan C: definition + export only | High | |
| DC-09 | Exports used only by tests (`validate.js` `base64Arg`, `looksCatastrophic`; `command-policy.js` `normalizeCommand`; `linux-desktop.js` `pickActive`; `web-safety.js` `consequenceOf`) | Not re-checked one by one | scan C output lists test-only exports | Medium | Read each before deciding. |
| DC-10 | Unused exported constants (`main.js` `LOG_FILE`, `backends.js` `LINUX_PROBES`, `official.js` `CLI_VERSION`, `mcp/protocol.js` `SUPPORTED_VERSIONS`, `media-finder.js` `EMBED_ORIGINS`, `lexicon.js` `GROUP_COUNT`, `supervisor.js` `SUPERVISOR_DEFAULTS`, `photos.js` `IMAGE_EXT`, `web-search.js` `_forgetAll`, `world-feed.js` `_internals`) | Still (all 10 again in scan C) | scan C | Medium | Only the `export` is unused for most; lowest value. |
| DC-11 | `fs-policy.js` write and delete modes | Not re-checked | - | Medium | |
| DC-12 | `voice-beta/screen.js` `onComputerEvent()` | Goes with DC-01 | - | High | |
| DC-13 | `services/identityWatch.ts` `useWatchSettings` and the local watch keys | Still | scan C: `useWatchSettings` no user at all | High | |
| DC-14 | Renderer exports used by nothing (`WheelItem`, `SoulDone`, `resetLogsForTests`) | Still | scan C | High | Trivial. |
| DC-15 | Renderer exports used only by tests | Not re-checked one by one | scan C | Low | Mostly deliberate test seams. |
| DC-16 | Page reads of keys only the classic interface wrote | Not re-checked | - | Low | Owner call (old users' data). |

### 3.2 New candidates (22 Dec)

| ID | Candidate | Proof | Confidence | Note |
|---|---|---|---|---|
| DC-17 | `electron/services/geo/index.js` (a barrel that re-exports `service`, `provider`, `tile-protocol`) | scan B: not reached from `main.js`; no `require` of it anywhere, tests and tools included (`geo-handlers.js:37` and `main.js:122,2486` require the files directly) | High | |
| DC-18 | `src/renderer/features/geomap/index.ts` (barrel) | scan B: not reached from `main.tsx`; only `geomap.test.tsx` and `panels/wiring.test.tsx` import it | Medium | A test convenience; keep or point the tests at the files. |
| DC-19 | `browserSlot` placeholder in `features/workspaces/panels/PendingPanel.tsx:24` | scan C: exported, no user (the real browser panel registers its own) | High | Check whether a `map` placeholder is still needed for old saved hubs before removing `PendingPanel` itself. |
| DC-20 | 7 Jarvis Browser channels with no page caller: `browser:automation-status`, `browser:download-cancel`, `browser:downloads`, `browser:reorder-tabs`, `browser:screenshot`, `browser:settings-get`, `browser:settings-set` | scan A | High that the page does not call them | **Not dead by intent**: the main side is built, the page side is not (BUG-05). Decide: build the controls, or drop the channels to shrink the surface. |
| DC-21 | `electron/platform/adapters/macos/windows.js` `macListWindows` (lines 63-90); `electron/platform/paths.js` `findBundledChromium` (52) and `chromiumCandidateSubpaths` (37, used only by `findBundledChromium`) | scan C: definition + export only, no user anywhere (the same functions were dead in `platform-utils.js`, DC-07, and moved with the file). Keep `execPromise`: `macGetActiveWindow` uses it (line 44); only its export is unused | High | |
| DC-22 | `electron/services/update-signature.js` (R18 signed updates) | scan B: only `tests/node/update-signature.test.js` requires it | High that it is unused | **Keep**: the gate any future updater must use (`docs/ROAMIES_IDEAS_PLAN.md` R18). Listed only. |
| DC-23 | `electron/main/ipc/skills-handlers.js` `setSkillInstallConfirm` | scan C: no user, not even tests | High | A test seam nobody uses; the native confirm stays the default. |
| DC-24 | `electron/services/safety/index.js` `readMode`; `electron/services/web-agent.js` `WebAgentError` export | scan C: definition + export only | Medium | |
| DC-25 | Renderer exports with no user at all: `services/geo.ts` `geoGeocode`, `services/boards.ts` `BoardsFail`, `services/notesFolder.ts` `DEFAULT_READ_ONLY`, `services/recast.ts` `RECAST_FX_MS`, `services/consoleLog.ts` `resetConsoleForTests` | scan C | High | Trivial. `geoGeocode` has a working main handler (`geo:geocode`); the page uses `geo:search` instead. |

## 4. Unused shipped assets

| ID | Candidate | 22 Dec | Proof | Size | Confidence |
|---|---|---|---|---|---|
| AS-01 | `dist/onboarding/voice/*.mp3` (149 files) | Still | no reference to `onboarding/voice` in `src/renderer` or `electron/` | 7.8 MB | High |
| AS-02 | `dist/onboarding/music/`, `dist/onboarding/memory/` | Still | no reference | 3.7 MB + 0.3 MB | High |
| AS-03 | 45 of 57 `dist/tour/voice/*.mp3` | Still 57 files; `features/explore/script.ts` names 12 clips | read | 2.7 MB | High |
| AS-04 | `videos/*.mp4`, the `jarvis-media://` protocol (`electron/main.js:120,697-698,2485`) and the `/videos/` route (`static-server.js:33-36`) | Still | no page code requests them | 8.2 MB | Medium-High (remove the three together, update `static-server-range.test.js` and `local-only.js:41`) |
| AS-05 | `dist/facelock/fonts/*.woff2` | Still | no reference | 148 KB | High |
| AS-06 | 5 of 9 `dist/onboarding/fonts` files | Not re-checked | - | ~0.1 MB | High (19 Dec) |
| AS-07 | `dist/logo.png` | Not re-checked | - | small | Low |
| AS-08 | `electron/platform/adapters/fake/index.js` ships in `app.asar` | Still: scan B shows it is not reached from `main.js`; tests and tools use it | read | small | High that it is test-only |

## 5. Dev-only files that ship in the installer

| ID | What ships | 22 Dec | Proof | Confidence |
|---|---|---|---|---|
| SHIP-01 | `resources/jarvis-voice/tests/` (218 tracked files) | Still | `electron-builder.yml:37-39` excludes only `__pycache__`, `requirements-dev.txt`, coverage | High |
| SHIP-02 | `resources/jarvis-computer/tests/` and `bench/` (34 tracked files, incl. `bench/password_window.py`) | Still | `electron-builder.yml:40-42` | High |
| SHIP-03 | unused `dist/` assets (section 4) | Still | `files: dist/**` | High |
| SHIP-04 | `videos/` | Still | AS-04 | Medium-High |
| SHIP-05 | Unused runtime packages in `app.asar`: `@google/genai`, `axios`, `open`, `electron-updater` | **Still unused** after both merges | scan E: no `require` / `import` in `electron/`, `src/`, `tools/`, `tests/` (`open` appears only as the English word in UI strings). `@google/genai` is also in `pnpm.onlyBuiltDependencies` (`package.json:46`) | High for all four now (the merges added no user) |
| SHIP-06 | `computer-runtime` venv with `gui-agents` (Agent S3) | Still | only `runner.py` needs it (DC-01) | High |

## 6. Unused dependencies

### 6.1 `package.json`

| Package | Kind | Proof | Confidence |
|---|---|---|---|
| `electron-updater` | dependency | scan E: no use; there is no updater (CA-06; R18 gate has no caller) | High |
| `axios` | dependency | scan E: no use | High |
| `open` | dependency | scan E: no `require('open')` / `import … 'open'`; only the plain word in UI strings | High |
| `@google/genai` | dependency | scan E: no JS use (the engine's Python package of the same name is separate) | High |
| devDependencies flagged by the scan (`@electron/fuses`, `@electron/rebuild`, `@types/*`, `@vitest/coverage-v8`, `cross-env`, `electron-builder`, `jsdom`, `typescript`) | dev | all are used by tools, configs or npm scripts, not by `import` (for example `cross-env` in `"dev"`, `@vitest/coverage-v8` in `"ui:coverage"`, fuses through `electron-builder.yml:16`) | Not candidates |

### 6.2 Python

| File | Package | Proof | Confidence |
|---|---|---|---|
| `jarvis-voice/requirements.txt` | `google-cloud-speech==2.41.0` | scan E: top-level (nothing in the venv requires it); no import in `jarvis_voice/` or `server.py`; Pipecat imports it only in `pipecat/services/google/stt.py`, which the engine never imports (it uses `gemini_live/stt.py`) | Medium (a lazy import elsewhere in Pipecat cannot be ruled out by reading; remove only with the voice suite run) |
| `jarvis-voice/requirements.txt` | `google-cloud-texttospeech` | needed: Pipecat's `services/google/tts.py:57` imports `texttospeech_v1` at module level, and the engine imports that module | **Not a candidate** |
| `jarvis-voice/requirements.txt` | other top-level pins (`aiortc`, `anthropic`, `claude-agent-sdk`, `fastapi`, `google-genai`, `grpcio-status`, `h2`, `httpx`, `openpyxl`, `pypdf`, `python-docx`, `python-pptx`, `sherpa-onnx`, `soxr`, `pipecat-ai`) | each has an import or a documented reason (comments in the file) | Not candidates |
| `jarvis-computer/requirements.txt` | `openai`, `backoff`, `pytesseract`, `gui-agents` (`requirements-nodeps.txt`), and what `gui-agents` pulls (`anthropic`, `tiktoken`) | imported only by `runner.py` (DC-01) | High, **only together with DC-01** |
| `jarvis-computer/requirements.txt` | `pywin32` | used only by `bench/password_window.py` (a manual benchmark) | Medium, together with DC-01 / SHIP-02 |

## 7. Duplicate implementations

| ID | Duplicate | 22 Dec | Proof | Confidence |
|---|---|---|---|---|
| DUP-01 | UI Automation: `jarvis-voice/jarvis_voice/uia.py` (608 lines) and `jarvis-computer/uia.py` (881) | Still | line counts; engine header names the sidecar copy | High; goes with DC-01 |
| DUP-02 | Private-app list in `jarvis_voice/desktop.py` and `jarvis-computer/desktop_layout.py` | Still (kept equal by a test) | - | High |
| DUP-03 | Blocked host names in `safe-fetch.js` and `web-agent.js` | **Fixed**: one copy (`electron/services/safe-fetch.js:107`, `4fba1f0`) | grep | - |
| DUP-04 | Process-tree kill: `computer-runtime.js` `killProcessTree` and `mcp/stdio.js` `killTree` | Still | `electron/services/mcp/stdio.js:82-86` has its own `taskkill /T` | Medium |
| DUP-05 | Watch interval choices `[10, 15, 20]` in `services/identityWatch.ts:36` and `features/people/logic.ts:23` | Still | grep | High; goes with DC-13 |
| DUP-06 | Cron parsing in `cron.js` and `schedules.py` | Still (two languages) | documented | High |
| DUP-07 | `command-policy.js` as a port of `safety.py` | Still | - | Medium |
| DUP-08 | `platform-utils.js` beside `electron/platform/*` | **Fixed** (file retired, `7852d20`) | - | - |
| DUP-09 | **New.** App catalog in two languages: `electron/platform/apps.js` and `jarvis-voice/jarvis_voice/apps.py` ("one app catalog on each side", `7852d20`) | read | High (by design; keep the refusal lists in step by a test) |
| DUP-10 | **New.** "Was this commitment forgotten": `memory/commitments.js:195` `isForgotten` (no caller) and the same query inline in `memory/store.js:1042` with a hard-coded `'i:'` prefix | read; scan C | High; remove `isForgotten` or make the store use it |
| DUP-11 | **New.** AT-SPI window listing three times: `jarvis-computer/linux_windows.py` (awareness), `jarvis-voice/jarvis_voice/linux_windows.py` (window tools) and `jarvis-computer/screen_link.py` (shared screen session, "in linux_windows.py's shape") | read | Low (different jobs; worth one shared reader later) |

## 8. Stale documentation and comments

### 8.1 Doc paths that no longer exist (scan F: 99 hits; the new ones and the main old ones)

| Doc | Missing path | Removed in |
|---|---|---|
| `MACOS_SUPPORT.md`, `PLATFORM_ARCHITECTURE.md`, `CROSS_PLATFORM_AUDIT.md` | `electron/services/platform-utils.js` | **new**: `7852d20` |
| `ARCHITECTURE_MAP.md`, `PLAN.md`, `CROSS_PLATFORM_TESTING.md`, `LICENSING_AND_ATTRIBUTION.md`, `MASTER_IMPLEMENTATION_STATUS.md`, `REPOSITORY_AUDIT.md`, `SECURITY_REVIEW_ELECTRON.md`, `CHANGELOG.md` | `tools/patch-bundle.js`, `tools/lang-rules.js` | `6d56822` (classic removal) |
| `CROSS_PLATFORM_AUDIT.md`, `PLATFORM_ARCHITECTURE.md`, `REPOSITORY_AUDIT.md` | `electron/services/shell-runner.js`, `electron/main/ipc/whatsapp-handlers.js` | `bf2a054` |
| `SECURITY_AUDIT.md`, `SOURCE_PROVENANCE.md` | `electron/main/ipc/computer-handlers.js` | `c82827e` |
| `SECURITY_REVIEW_ELECTRON.md` | `electron/services/process-policy.js`, `tests/node/desktop-open-app.test.js` | `bf2a054` |
| `IMPLEMENTATION_STATUS.md`, `JARVIS_WORKSPACE_AUDIT.md` | `tools/quick.ts`, `tools/registry.ts`, `tools/visual.ts`, … | short forms of `src/renderer/services/tools/…`; not stale, but ambiguous |
| `FREEFALL_AUDIT.md` (10 hits) | `src/freefall/…`, `tests/test_gate_bypasses.py`, … | paths in the freefall repository: **not stale** |
| `SOURCE_PROVENANCE.md` (45 hits) | many | mostly paths in the owner's source repos (provenance), see the 19 Dec notes |

### 8.2 Statements the code no longer supports

| Where | Says | Code today | Confidence |
|---|---|---|---|
| `docs/ARDUINO_SENSORS_PLAN.md` line 3 | "plan only, written 19 Dec 2026. **Nothing is built.**" | Built and merged (`136bd50`): `electron/services/boards/*`, `hardware/arduino/jarvis_board/jarvis_board.ino`, Settings > Devices > Boards | High (**new**) |
| `docs/DESKTOP_AGENT_PLAN.md` wave 1 table | window tools "only where screen control is on (`screen.aim`, off by default)" | `electron/services/voice-beta/config.js:222-224` always returns `'claude'`: screen hands are on whenever the brain can use tools | High (**new**; also inventory section 9 item 40) |
| `electron/main.js` header, `electron/preload.js:16-19`, `desktop-manager.js` header, `platform/capabilities.js:88`, `web-search.js` header, `computer-manager.js` header, `videos/README.md` | as on 19 Dec | not re-checked line by line | High (19 Dec) |
| `DATA_FLOW.md`, `ARCHITECTURE_MAP.md`, `THREAT_MODEL.md`, `IMPLEMENTATION_STATUS.md`, `PERFORMANCE_BASELINE.md` | as on 19 Dec | not re-checked | High (19 Dec) |
| `IPC_CHANNELS.md` totals | 298 (19 Dec note: 307) | 433 today (scan A); the Roamies pass wrote 332 | Medium (re-count the table) |

## 9. What was checked and found clean

- `node tools/check-ipc.js`: 433 allowlisted, 433 handled, 0 owed, 0 unreachable.
- Of 433 allowlisted channels, 421 have a non-test caller in `src/renderer`; the 12 others are DC-02
  (`open-neural-browser`), DC-05 (2), DC-06 (`ptt:recording`), DC-20 (7) and `app-config:sync` (used by the
  preload itself).
- Of 37 events main sends to the page, 4 have no listener: `computer:event` (DC-01), `main-window-close`
  (DC-03), `ptt:event` (BUG-01), `startup:launch` (the preload names it in a comment only; the quiet flag
  is read once at start).
- Every Electron file is reached from `main.js` / `preload.js` except `platform/adapters/fake/index.js`
  (tests, AS-08), `platform/linux-packages.js` (tools and tests), `services/geo/index.js` (DC-17) and
  `services/update-signature.js` (DC-22).
- 455 of 457 renderer files are reached from `main.tsx`; the 2 others are `features/geomap/index.ts`
  (DC-18) and the Vite alias stub `services/stubs/daily-js.ts` (used through `vite.config.mts`).
- 903 interactive elements in the page: 1 with no handler (`HistoryRail.tsx:62`, inventory section 9 item 8).

## 10. Suggested order (when cleanup is approved)

1. Fix the two behaviour bugs first (BUG-01 push-to-talk key, BUG-06 wake word and Local-only); they are
   not cleanup.
2. Low-risk removals, one commit each with the suites run: SHIP-05 (4 packages), AS-01/02/03/05,
   SHIP-01/02 (builder filters), DC-03, DC-04, DC-08, DC-14, DC-17, DC-19, DC-21, DC-23, DC-25, DUP-10.
3. Needs an owner call: DC-01 + DUP-01 + SHIP-06 + the `jarvis-computer` packages (sidecar retirement),
   DC-02 (in-app browser window), DC-05 (entity view or drop), DC-20 / BUG-05 (build the browser settings
   page or drop the channels), AS-04 (videos), DC-16 (classic data), `google-cloud-speech` (6.2).
4. Docs in one docs-only commit: section 8 (start with the Arduino plan header and the screen-control
   default in the desktop agent plan).
