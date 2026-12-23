# Code cleanup report

Status: **cleanup done, 22 Dec 2026** (worktree `NEMESIS-clean`, branch `cleanup`, from `main`
`b4e44d5`; not committed when this was written). The owner's order of 22 Dec 2026: production level,
nothing extra, no leftovers of the classic interface, no dead code. That order approved every
removal below, including the rows this report had marked "owner call".

The candidate list was first written on 19 Dec and refreshed on 22 Dec for the final QA mission
(read at `123d69d`; evidence: `docs/qa/TEST_EVIDENCE/inventory-scans-2026-12-22.md`). In the cleanup
every row was checked again against the tree before anything was removed: the quoted name, channel
or path was searched in `electron/`, `src/`, `jarvis-voice/`, `jarvis-computer/`, `tools/`, `tests/`,
`package.json` scripts, `electron-builder.yml` and the Vite config. Tests that only tested removed
code went with it; tests of live code were not weakened. No safety gate or its tests were touched
(approvals, action checks, taint gate SA-02, upload approval SA-04, deny lists and command policy,
password refusal, emergency stop, user-takeover halt, People rules, local-only, device trust, the F4
key gate, `update-signature.js`, honesty guard, `verify_done`).

Outcome words: **Removed** (gone from the tree), **Fixed** (a bug or a wrong comment or document,
fixed before or during the cleanup), **Kept** (still there, with the reason), **Excluded** (stays in
the repository for development, no longer in the installer), **Moved**.

## For the owner, in short

- 256 files were deleted and about 22,000 lines left the tree: the old Agent S3 computer sidecar
  and its tests, the in-app browser window, 11 IPC channels and the page events nobody listened to,
  the classic interface's leftover data writes and comments, four unused packages, about 23 MB of
  unused recordings, music, fonts and videos, and the old screen benchmark.
- The installer no longer carries the engine tests, test caches, requirement files, `*.test.*` files
  or the test-only platform adapter. `tools/check-package.js` now fails a build that ships engine
  tests.
- Repository: the research notes and reports moved under `docs/research/`; eleven old status,
  roadmap and audit files (and the benchmark record) moved to `docs/history/`; `docs/qa/` is the
  current state. README describes only what exists.
- Kept on purpose: `update-signature.js` (the gate a future updater must use), the test-only platform
  adapter (tests use it; it no longer ships), `supabase/` and `examples/` (both live),
  `google-cloud-speech` (Pipecat needs it).

## Results of the suites after the cleanup (22 Dec 2026, Windows 11, this worktree)

| Suite | Command | Result |
|---|---|---|
| Node | `node --test "tests/node/*.test.js"` | tests 2969, pass 2954, fail 2, skipped 13. The 2 failures are the two GNOME wallpaper tests that fail on `main` too |
| Renderer | `npx vitest run --config src/renderer/vite.config.mts` | 190 files, 2149 tests passed (the snapshot's line endings restored afterwards) |
| Type check | `npx tsc -p src/renderer/tsconfig.json` | clean |
| IPC contract | `node tools/check-ipc.js` | allowlist 422 · handled 422 · owed 0 · unreachable 0 (433 before) |
| Engine | `node tools/run-py-tests.js voice` | 4738 tests, failures 1, errors 1, skipped 62: `test_floor_linux` and `test_machine` (Linux PipeWire), both known on `main` |
| Screen helpers | `node tools/run-py-tests.js computer` | 256 tests OK (698 before; the sidecar's own tests left with it) |
| Build | `npx vite build --config src/renderer/vite.config.mts` | exit 0 |

Size of the change against `b4e44d5` when this was written (`git diff HEAD --shortstat`, all areas):
563 files changed, 1,343 insertions, 22,233 deletions.

## 1. Bugs found during the search

| ID | Finding | Outcome |
|---|---|---|
| BUG-01 | The global push-to-talk key reached nothing (`ptt:event` had no listener) | **Fixed** before the cleanup (`791b584`): `src/renderer/hooks/usePttKey.ts` listens; `usePttKey.test.tsx` |
| BUG-02 | `ptt:recording` had a handler and no sender | **Removed** (handler, allowlist, type, register row) |
| BUG-03 | `emergency-stop:event` had no page listener | **Fixed** (the Status page re-reads on it, `StatusPage.tsx:222`) |
| BUG-04 | `file-memory:changed`, `visual-memory:face-changed` were broadcast with no listener | **Removed** (the broadcasts and their wiring) |
| BUG-05 | Jarvis Browser settings, downloads and cancel had no page control | **Fixed** before the cleanup (`791b584`): `features/browser/BrowserSettingsGroup.tsx`. The three channels that still had no caller went (DC-20) |
| BUG-06 | The wake word sent audio to Google with Local-only on | **Fixed** before the cleanup (QA-INV-01, `wake-local-only.js`) |

## 2. Dead or unreachable code

| ID | Candidate | Outcome |
|---|---|---|
| DC-01 | Agent S3 sidecar task path: `computer-manager.js`, `runner.py`, the sidecar's `action_guard.py` and `action_safety.py`, `x11_auth.py`, `wayland_input.py`, `uia.py`, `jarvis_overlay.py`, `screen_link.py`, the `computer:event` event, `tests/node/computer-byok.test.js` and the sidecar's Python tests | **Removed.** `jarvis-computer/` keeps only what the app runs: the screen HUD (`overlay_hud.py`, `overlay_marks.py`, `esc_guard.py`, `desktop_layout.py`) and the Linux helpers (`linux_windows.py`, `portal_screenshot.py`, `portal_shortcut.py`). Screen control is the engine's own hands (`screen.py`, checked by `action_checks.py`), unchanged |
| DC-02 | In-app browser window (`open-neural-browser`, `openNeuralBrowser()`, `BrowserWindowPage.tsx`, the `mode=browser` route) | **Removed**; the Jarvis Browser panel does this job |
| DC-03 | `main-window-close` event | **Removed** |
| DC-04 | Preload extras `onUpdateLog`, `onUpdateStatus`, `setZoomFactor`, `getZoomFactor`, `launch.quiet` | **Removed** (the `ZoomFactor` calls left in main are Electron's own `webContents` methods) |
| DC-05 | `memory:entities` / `memory:entity` channels | **Removed** (channels and their tests); the entity data in the memory store stays |
| DC-06 | `ptt:recording` | **Removed** (BUG-02) |
| DC-07 | `platform-utils.js` | Retired before (`7852d20`); its two dead functions moved, see DC-21 |
| DC-08 | `relocateVenv()`, `getJarvisMemoryDir()` | **Removed** |
| DC-09 | Exports used only by tests: `base64Arg`, `looksCatastrophic`, `pickActive`, `consequenceOf`, `normalizeCommand` | **Removed**, except `normalizeCommand`: **Kept**, `command-policy.js` uses it itself and the command-policy tests check its normal form (a safety rule) |
| DC-10 | Unused exported constants | **Removed** (`LOG_FILE`, `LINUX_PROBES`, `SUPPORTED_VERSIONS`, `EMBED_ORIGINS`, `GROUP_COUNT`, `SUPERVISOR_DEFAULTS`, `IMAGE_EXT`, `_forgetAll`, `_internals`), except `CLI_VERSION` in `file-memory/official.js`: **Kept**, the record of which Claude Code version the copied memory text comes from |
| DC-11 | `fs-policy.js` write and delete modes | Already gone at `b4e44d5` (read rules only since 14 Dec) |
| DC-12 | `voice-beta/screen.js` `onComputerEvent()` | **Removed** with DC-01 |
| DC-13 | `identityWatch.ts` `useWatchSettings` and the local watch keys | **Removed**; DUP-05 with it |
| DC-14 | `WheelItem`, `SoulDone`, `resetLogsForTests` | **Removed** |
| DC-15 | Renderer exports used only by tests | **Kept**: deliberate test seams; not re-read one by one |
| DC-16 | Page reads and writes of keys only the classic interface used | **Removed** (for example the `GEMINI_VOICE_NAME` and `JARVIS_VOICE_CHOICE_MADE` writes in `characterPresets.ts`); comments that said "the same key the classic interface uses" corrected. The live keys (`jarvis_voice_lane`, `jarvis_onboarding_seen`, the chat file) stay |
| DC-17 | `electron/services/geo/index.js` (barrel) | **Removed** |
| DC-18 | `features/geomap/index.ts` (barrel) | **Removed**; the tests import the files directly |
| DC-19 | `browserSlot` placeholder in `PendingPanel.tsx` | **Removed**; the file is now `UnknownPanel.tsx` (a saved panel of an unknown type is shown, never dropped) |
| DC-20 | 7 Jarvis Browser channels with no page caller | **Removed**: `browser:automation-status`, `browser:reorder-tabs`, `browser:screenshot`. **Kept**: `browser:downloads`, `browser:download-cancel`, `browser:settings-get`, `browser:settings-set`, now called by `BrowserSettingsGroup.tsx` (BUG-05) |
| DC-21 | `macListWindows`, `findBundledChromium`, `chromiumCandidateSubpaths` | **Removed** (`execPromise` stays: `macGetActiveWindow` uses it) |
| DC-22 | `electron/services/update-signature.js` | **Kept**: the R18 gate any future updater must use, with its tests |
| DC-23 | `setSkillInstallConfirm` | **Removed** |
| DC-24 | `safety/index.js` `readMode`; the `web-agent.js` `WebAgentError` export | **Removed** |
| DC-25 | `geoGeocode`, `BoardsFail`, `DEFAULT_READ_ONLY`, `RECAST_FX_MS`, `resetConsoleForTests` | **Removed**, and the `geo:geocode` channel no page called |
| DC-26 | **New.** Comments that described removed code as present: the `electron/main.js` header ("no hosted backend", "no Vite source", a link to `docs/PLAN.md`), the `electron/preload.js` header (`npm run ipc:allowlist`, `build-production.js`), the `desktop-manager.js` header (robotjs mouse and keyboard), the `web-search.js` header (the renderer's `lib/beta/agent.ts` as caller), `platform/capabilities.js` (robotjs in `desktop-manager.js`, the sidecar's portal session and X11 tools) | **Fixed** (comments and one diagnostics line only). `computer-manager.js` and `videos/README.md` went with their code |

Events main sent to the page with no listener (19 Dec list): `computer:event`, `main-window-close`,
`startup:launch` **Removed**; `ptt:event` now has its listener (BUG-01).

## 3. Unused shipped assets

| ID | Candidate | Outcome |
|---|---|---|
| AS-01 | `dist/onboarding/voice/*.mp3` (149) | **Removed** |
| AS-02 | `dist/onboarding/music/`, `dist/onboarding/memory/` | **Removed** |
| AS-03 | 45 of 57 `dist/tour/voice/*.mp3` | **Removed**; the 12 clips `features/explore/script.ts` plays stay |
| AS-04 | `videos/*.mp4`, the `jarvis-media://` protocol and the `/videos/` route | **Removed** (all three, and the `extraResources` entry) |
| AS-05 | `dist/facelock/fonts/*.woff2` | **Removed** |
| AS-06 | 5 of 9 `dist/onboarding/fonts` files | **Removed**; the 4 in use stay |
| AS-07 | `dist/logo.png` | **Removed** |
| AS-08 | `electron/platform/adapters/fake/index.js` in `app.asar` | **Excluded**: kept for `tests/node/platform-contract.test.js`, left out of the installer (`files: "!electron/platform/adapters/fake/**"`) |

`dist/` now tracks 26 files (238 before).

## 4. Dev-only files in the installer

Checked by reading electron-builder 26.18.0's own matcher (`app-builder-lib/out/fileMatcher.js` and
`util/filter.js`: minimatch with `dot: true`, patterns relative to each `from`, the last matching
pattern decides) and by running that matcher over the tree. No installer was built.

| ID | What shipped | Outcome |
|---|---|---|
| SHIP-01 | `resources/jarvis-voice/tests/` (218 files) | **Excluded**: `"!tests/**"`, with `"!**/.pytest_cache/**"` and `"!requirements*.txt"`. 152 engine files ship, no test file |
| SHIP-02 | `resources/jarvis-computer/tests/` and `bench/` | **Excluded** (`"!tests/**"`); `bench/` itself was **Removed** with DC-01. 7 helper files ship |
| SHIP-03 | Unused `dist/` assets | **Removed** (section 3) |
| SHIP-04 | `videos/` | **Removed** (AS-04) |
| SHIP-05 | `@google/genai`, `axios`, `open`, `electron-updater` in `app.asar` | **Removed** from `package.json` (and `@google/genai` from `pnpm.onlyBuiltDependencies`); SBOM written again |
| SHIP-06 | `computer-runtime` venv with `gui-agents` | **Removed**: the computer lock holds only `numpy` and `pillow` (the HUD's imports); `tools/setup-runtimes.js computer` syncs the venv to the lock, and `tools/check-package.js` fails a shipped computer venv that holds more |
| SHIP-07 | **New.** `*.test.*` files and `electron/platform/linux-packages.js` (read only by the packaging config, `tools/linux-diagnostics.js` and tests) in `app.asar` | **Excluded** (`files: "!**/*.test.*"`, `"!electron/platform/linux-packages.js"`) |
| SHIP-08 | **New.** `requirements*.txt` and `requirements.lock.txt` beside each engine | **Excluded**: build inputs of `tools/setup-runtimes.js`; nothing in `electron/` or the engines reads them at run time |

`tools/check-package.js` used to only note shipped engine tests; it now fails a build whose
`resources/jarvis-voice` or `resources/jarvis-computer` holds `tests/` or `.pytest_cache/`
(`tests/node/ci-config.test.js`). `tests/node/dev-deps-excluded.test.js` pins the new filters.

## 5. Unused dependencies

| File | Package | Outcome |
|---|---|---|
| `package.json` | `electron-updater`, `axios`, `open`, `@google/genai` | **Removed** (SHIP-05) |
| `package.json` | devDependencies the scan flagged | **Kept**: used by tools, configs and npm scripts |
| `jarvis-voice/requirements.txt` | `google-cloud-speech` | **Kept**: `pipecat/services/google/gemini_live/stt.py:34` imports `services/google/stt.py`, which imports `google.cloud.speech_v2` at module level |
| `jarvis-voice/requirements.txt` | `google-cloud-texttospeech` and the other top-level pins | **Kept** (each has an import or a documented reason) |
| `jarvis-computer/requirements.txt` | `openai`, `backoff`, `pytesseract`, `gui-agents`, `anthropic`, `tiktoken`, `pyautogui`, `pyperclip`, `pywinauto`, PyObjC, `pywin32` | **Removed** with DC-01 (with `requirements-nodeps.txt`) |

## 6. Duplicate implementations

| ID | Duplicate | Outcome |
|---|---|---|
| DUP-01 | UI Automation in the engine and the sidecar | **Removed** (the sidecar copy, DC-01) |
| DUP-02 | Private-app list in `desktop.py` and `desktop_layout.py` | **Removed** from `desktop_layout.py` (only the sidecar used it); the engine's list is the one |
| DUP-03 | Blocked host names | Fixed before (`4fba1f0`) |
| DUP-04 | Process-tree kill in `computer-runtime.js` and `mcp/stdio.js` | **Fixed (23 Dec 2026)**: on Windows `stdio.js` now calls the shared `killProcessTree` (the same `taskkill /T /F`); on Linux and macOS a connector still gets SIGTERM then SIGKILL after 3 s, so nothing changed there (`tests/node/mcp-stdio-kill.test.js`) |
| DUP-05 | Watch interval choices in two files | **Removed** with DC-13 (`people/logic.ts` keeps the one list) |
| DUP-06, DUP-07, DUP-09 | Cron parsing, command policy, app catalog in JavaScript and Python | **Kept** by design (two processes in two languages; tests keep them in step) |
| DUP-08 | `platform-utils.js` | Fixed before (`7852d20`) |
| DUP-10 | `commitments.js` `isForgotten` (no caller) | **Removed** |
| DUP-11 | AT-SPI window listing | Two copies now (`screen_link.py` went with DC-01): `jarvis-computer/linux_windows.py` (Awareness) and `jarvis_voice/linux_windows.py` (window tools). **Kept**: different jobs |

## 7. Repository hygiene

| ID | What | Outcome |
|---|---|---|
| REPO-01 | `research_notes/` (17 files), `reports/` (2): web research for the next-level plan | Not used by code or the build; a record the plan cites. **Moved** to `docs/research/` (`notes/market-and-competitors/`, `notes/vision-name-and-gaps/`, the two reports, an index); the links in `NEXT_LEVEL_PLAN.md` updated |
| REPO-02 | `examples/` (three example skills) | **Kept**: live, `tests/node/skill-dev.test.js` validates them and `SKILLS_DEVELOPER_GUIDE.md` points users at them |
| REPO-03 | `supabase/` (the backend SQL and how to apply it) | **Kept**: the account, licence, push and feedback features need it on the owner's project; README and `ARCHITECTURE.md` cite it |
| REPO-04 | Old status, roadmap and audit files in `docs/` that `docs/qa/` supersedes: `PLAN.md`, `IMPLEMENTATION_ROADMAP.md`, `FEATURE_GAP_ANALYSIS.md`, `IMPROVEMENT_ROADMAP.md`, `PARITY.md`, `OPEN_QUESTIONS.md`, `CUSTOMER_AUDIT.md`, `REPOSITORY_AUDIT.md`, `PRODUCTION_READINESS.md`, `IMPLEMENTATION_STATUS.md`, `MASTER_IMPLEMENTATION_STATUS.md`, and `COMPUTER_BENCHMARK.md` with the benchmark | **Moved** to `docs/history/`, with an index that names the current document per topic. Not deleted: later documents cite their evidence (finding ids, the 2 Dec packaged build). Every link in the repository points at the new place. The smoke-harness table from `PLAN.md` (still in use) moved into `TESTING_STRATEGY.md` |
| REPO-05 | Tracked scratch files (`*.bak`, `*.orig`, `*.log`, `*.tmp`) | None found |
| REPO-06 | `tools/gen-voice.py`, `check-voice.py` and the `tools/voice-*.json` files | **Kept**, trimmed: they record and check the 12 tour clips that still ship. `voice-lines.src.json` **Removed** |

Kept in `docs/`: the plans, `SOURCE_PROVENANCE.md`, licences and notices, `THREAT_MODEL.md`, the
security, platform and architecture documents, the hand-test lists and the QA reports. Dated audit
records (`CROSS_PLATFORM_AUDIT.md`, `SECURITY_REVIEW_*.md`, `FREEFALL_AUDIT.md`, the dated sections of
`SECURITY_AUDIT.md` and `TESTING_STRATEGY.md`) keep the paths of the commit they audited.

## 8. Stale documentation

| Item | Outcome |
|---|---|
| 8.1 `platform-utils.js` in `MACOS_SUPPORT.md`, `PLATFORM_ARCHITECTURE.md` | **Fixed** (`MACOS_SUPPORT.md` names the current files; `PLATFORM_ARCHITECTURE.md` marks it retired in `7852d20`). In `CROSS_PLATFORM_AUDIT.md` it is the audited state: kept |
| 8.1 `tools/patch-bundle.js`, `tools/lang-rules.js` | Every remaining mention says they were removed (14 Dec), or is in `docs/history/` |
| 8.1 `shell-runner.js`, `whatsapp-handlers.js`, `computer-handlers.js`, `process-policy.js`, `desktop-open-app.test.js` | Only in dated audit records and in the migration table of `PLATFORM_ARCHITECTURE.md` (now headed "Existed when this was written"): kept as records |
| 8.1 Short forms (`tools/quick.ts` …), freefall and provenance paths | Not stale (other repositories, or short forms) |
| 8.2 `ARDUINO_SENSORS_PLAN.md` "Nothing is built" | **Fixed**: built as A1-A6 in `136bd50`, off by default |
| 8.2 `DESKTOP_AGENT_PLAN.md` "screen control is on (`screen.aim`, off by default)" | **Fixed**: the app always sends aim `claude` (`voice-beta/config.js` `_aim()`); there is no off switch |
| 8.2 Code headers (`main.js`, `preload.js`, `desktop-manager.js`, `computer-manager.js`, `web-search.js`, `capabilities.js`, `videos/README.md`) | **Fixed** or **Removed** with their code (DC-26) |
| 8.2 `DATA_FLOW.md`, `ARCHITECTURE_MAP.md`, `ARCHITECTURE.md`, `THREAT_MODEL.md`, `SYSTEM_BOUNDARIES.md`, `LINUX_SUPPORT.md`, `JIWA_IDEAS_PLAN.md`, `LICENSING_AND_ATTRIBUTION.md` | **Fixed** where they described the sidecar, the in-app browser window, the classic `file-memory:tool` channel, `videos/` or the update listeners as present; the IPC count updated |
| 8.2 `IPC_CHANNELS.md` totals | **Fixed**: 422 allowlisted (433 before), 193 with a row (all live), 229 without one; the validation counts are marked as of 14 Dec |
| README | **Fixed**: no links to `PARITY.md`, `PLAN.md` or the old trackers; the manual Electron 34 extract step gone; Settings → AI keys; the Linux table follows `platform/capabilities.js` (screen hands through the portal on Wayland, Face Lock with a keyring, the GNOME wallpaper, systemd reminders); the layout lists every top-level folder; test results point at `docs/qa/FINAL_QA_REPORT.md` |

## 9. Not done, and why

- Every row has an outcome. The kept items and their reasons are in the tables above (DC-09
  `normalizeCommand`, DC-10 `CLI_VERSION`, DC-15, the four browser channels of DC-20, DC-22, AS-08,
  DUP-04, DUP-06/07/09/11, `google-cloud-speech`, REPO-02/03/06).
- No installer was built: the filters were checked by reading electron-builder's matcher and running
  it over the tree. The first real `pnpm dist` after this change should be followed by
  `pnpm package:check`.
