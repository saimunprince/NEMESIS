# Code cleanup report (DRAFT, candidates only)

Status: draft for the final QA mission. **Nothing was removed or changed.** Every row below is a
candidate with the proof found and a confidence. Deleting anything needs a separate, reviewed change.

- Branch / commit read: worktree `NEMESIS-remediation`, branch `qa`, at `origin/main` `6507845`
  (19 Dec 2026).
- **Not on this branch yet:** desktop-agent wave 2 and the Roamies work (other worktrees). Rows
  marked **RECHECK AFTER MERGE** touch areas those branches work in; decide them only after the merge.
- Confidence: **High** = zero users found by two independent searches and the reason it is unused is
  understood (usually the classic interface removal, `6d56822` / `bf2a054` / `c82827e`, 14 Dec 2026).
  **Medium** = zero static users, but a dynamic use (string built at run time, other process, owner
  intent) cannot be ruled out by reading. **Low** = suspicion only.

## 1. How the search was done

All scripts were run read-only from a scratch folder against the worktree. They are regex based, not
a type checker; misses are possible where names are built at run time.

| Check | Method |
|---|---|
| Unreachable Electron files | `require('./...')` graph from `electron/main.js` + `electron/preload.js`, resolving `.js` / `.json` / `index.js`; then every unreached file's base name searched in `electron/`, `tests/`, `tools/`. No dynamic `require(variable)` was found in the graph. |
| Unreachable renderer files | `import` / `export from` / `import()` graph from `src/renderer/main.tsx`, with and without the test files as extra roots. 412 of 414 non-test files are reached; the two others are a test fake and the Vite alias stub `services/stubs/daily-js.ts` (used through `vite.config.mts`). |
| Unused exports (renderer) | every `export function/const/class/type/interface/enum` name in a non-test file searched as a whole word in every other `.ts`/`.tsx` file, split prod / test. |
| Unused exports (Electron) | every name in `module.exports = {...}` / `exports.x =` searched as a whole word in every other file under `electron/`, `tests/`, `tools/`. |
| IPC invoke/send channels | every name in the preload allowlist (307) searched as a quoted string in non-test `src/renderer` files (excluding `types/ipc.ts`). `node tools/check-ipc.js`: `allowlist 307 · handled 307 · owed 0 · unreachable 0`. |
| IPC main -> page events | every `.send('<channel>'` / `broadcast('<channel>'` in `electron/` checked for a quoted use in non-test `src/renderer` files or the preload. |
| Dependencies | each `dependencies` entry of `package.json` searched as `require('<name>')` / `from '<name>'` in `electron/`, `src/`, `tools/`, then again as a plain string. |
| Stale doc paths | every `electron/…`, `src/…`, `tools/…`, `tests/…`, `jarvis-voice/…`, … path in `docs/*.md` and `README.md` checked for existence (engine tests resolved under `jarvis-voice/` / `jarvis-computer/`). |
| Shipped files | `electron-builder.yml` `files` and `extraResources` filters read against the tracked tree; `tools/check-package.js` read for what it already guards. |

## 2. Possible bugs found during the search (not cleanup; listed so they are not deleted by mistake)

| ID | Finding | Proof | Status label | Confidence |
|---|---|---|---|---|
| BUG-01 | **The global push-to-talk keyboard shortcut reaches nothing in the new interface.** `electron/services/push-to-talk.js` `_emit()` sends `press` / `hold` / `release` / `tap` only as the page event `ptt:event`. No non-test file in `src/renderer` listens for `ptt:event` (searched `ptt:event` and `'ptt:` in `src/renderer`). The classic page listened for it; the listener left with `6d56822` (3 matches of `"ptt:event"` in that commit's deleted lines). The on-screen hold button (`Stage.tsx`) and the floating window (`usePresenceHost.ts`) call `voiceSession.talk()` directly, so those still work. | grep; `git show 6d56822` | Broken (by code reading; needs a hand test on Windows with Settings > Voice > Push-to-talk) | High |
| BUG-02 | `ptt:recording` (pause the key helper while Settings records a new shortcut) has a handler but no sender. The new Settings offers fixed radio choices (`VoiceSection.tsx` `ShortcutChoice`), so nothing records keys any more; the channel is a classic leftover, not a bug, unless free key recording comes back. | allowlist scan; `git show 6d56822` (2 matches) | Unused | High |
| BUG-03 | `emergency-stop:event` is sent to the page (main.js, emergency-stop.js) and typed in `types/ipc.ts`, but no page code listens, so the page shows nothing when Ctrl+Alt+Esc stops work. Planned for wave 2 (`DESKTOP_AGENT_PLAN.md`: "Not built in wave 1: ... the renderer showing `emergency-stop:event`"). | event scan | Missing implementation (renderer side) | High — **RECHECK AFTER MERGE** |
| BUG-04 | `file-memory:changed` and `visual-memory:face-changed` are broadcast but nothing in the page listens (the classic page did). The Memory page and face views do not refresh when the engine writes memory files or the face changes in another window. | event scan; deleted listeners seen in `6d56822` | Partially implemented | Medium |

## 3. Dead or unreachable code candidates

| ID | Candidate | Proof | Confidence | Note |
|---|---|---|---|---|
| DC-01 | **Agent S3 computer sidecar task path**: `ComputerManager.runTask()`, `configure()` and the task / restart machinery in `electron/services/computer-manager.js` (1081 lines), `jarvis-computer/runner.py` (1554), `action_guard.py`, `x11_auth.py`, `wayland_input.py` (only `runner.py` imports the last three), and `computer:event` (sent, no listener). | `runTask(` and `.configure(` have no caller in `electron/` (grep); no `computer:*` channel in the allowlist (removed in `c82827e`); `docs/MASTER_IMPLEMENTATION_STATUS.md` row "Computer-use sidecar driven by the page" says the same. `ComputerManager` is still constructed (main.js 1389) and stopped on lock / sign-out. | High that it is unreachable today | **RECHECK AFTER MERGE.** `DESKTOP_AGENT_PLAN.md` decision 1: the sidecar is retired once its tests are ported (T-026). Do **not** remove the parts still used: `overlay_hud.py`, `esc_guard.py`, `desktop_layout.py`, `jarvis_overlay.py` (via computer-runtime), `linux_windows.py`, `portal_*.py`, `action_safety.py` (mirrored by the engine), `computer-overlay.js`, `computer-runtime.js` (`killProcessTree` is used by the voice manager). `gui-agents` in `jarvis-computer/requirements.txt` is needed only by `runner.py`. |
| DC-02 | In-app browser window: `open-neural-browser` handler and `openNeuralBrowser()` in `electron/main.js` (617-628), `src/renderer/features/windows/BrowserWindowPage.tsx` and its `mode=browser` route. | `open-neural-browser` has no non-test caller in `src/renderer` (allowlist scan; also searched "neural"); `openNeuralBrowser` has one caller, the handler. The engine's `browser` event goes to `web-agent.js`, not to this window. | High | Keep if the owner wants a visible browser window back. |
| DC-03 | `main-window-close` page event (main.js 543). | sent, no listener in `src/renderer` or preload | High | classic leftover |
| DC-04 | Preload extras with no page user: `electronAPI.onUpdateLog`, `onUpdateStatus`, `setZoomFactor`, `getZoomFactor`, `launch.quiet` (`electron/preload.js` 350-374). Nothing in `electron/` sends `update-status` / `update-log`. | whole-word search of each name in non-test `src/renderer`: zero | High | Shrinks the page's API surface (security plus). |
| DC-05 | `memory:entities` / `memory:entity` IPC (memory-handlers.js 75-82) and the service methods behind them. | no page caller; only `tests/node/memory-temporal-entities.test.js` | Medium | Not dead by intent: Memory 2.0 added them (CHANGELOG) and no UI was built. Decide: build the UI or drop the channels. Implemented but unused. |
| DC-06 | `ptt:recording` handler (push-to-talk.js 257) and the `recording` flag it sets. | see BUG-02 | High | |
| DC-07 | `electron/services/platform-utils.js`: `findBundledChromiumExecutable`, `getChromiumCandidateSubpaths` (only used by the former), `getDefaultUserAgent`, `macListWindows`. | each name appears only at its definition and in `module.exports`; zero users in `electron/`, `tests/`, `tools/` | High | The file overlaps the newer `electron/platform/` layer; only `isLinux` and `macGetActiveWindow` have users. |
| DC-08 | `relocateVenv()` (python-runtime.js 95), `getJarvisMemoryDir()` (main/bootstrap/jarvis-bootstrap.js 12). | definition + export only, no caller anywhere | High | `relocateVenvStatus` is the live one. |
| DC-09 | Exports used only by tests, with no production caller: `validate.js` `base64Arg`, `looksCatastrophic`; `command-policy.js` `normalizeCommand`; `linux-desktop.js` `pickActive`; `web-safety.js` `consequenceOf`. | export scan (definition + export only in the file; tests are the only other users) | Medium | Either the production path forgot to use them, or they are dead; read each before deciding. |
| DC-10 | Unused exported constants / test seams with no user at all: `main.js` `LOG_FILE` export, `backends.js` `LINUX_PROBES`, `file-memory/official.js` `CLI_VERSION`, `hardware-monitor.js` `THRESHOLDS`, `mcp/protocol.js` `SUPPORTED_VERSIONS`, `media-finder.js` `EMBED_ORIGINS`, `memory/lexicon.js` `GROUP_COUNT`, `supervisor.js` `SUPERVISOR_DEFAULTS`, `visual-memory/photos.js` `IMAGE_EXT`, `web-search.js` `_forgetAll`, `world-feed.js` `_internals`. | export scan: no user in `electron/`, `tests/`, `tools/` | Medium | Only the `export` is unused; the values are used inside their files. Lowest value; skip unless tidying. |
| DC-11 | `fs-policy.js` write and delete modes. | only `check(…, 'read')` is called (system-handlers.js 190); write/delete reached only by tests (already noted in `ARCHITECTURE_MAP.md` §10.4) | Medium | Keep if a future file tool needs them. |
| DC-12 | `voice-beta/screen.js` `onComputerEvent()` | no caller (grep `onComputerEvent`) | High | Goes with DC-01. **RECHECK AFTER MERGE.** |
| DC-13 | Renderer: `services/identityWatch.ts` `useWatchSettings` (no user at all), `saveWatchSettings` / `watchSettings` / `resetWatchSettingsForTests` and the `localStorage` keys `jarvis_identity_camera`, `jarvis_identity_camera_every` (tests only). The live setting comes from the main process (`features/people/logic.ts` `watch`). | renderer export scan; grep `watchSettings` | High | See also DUP-05. People code is new (remediation wave); confirm with its owner. |
| DC-14 | Renderer exports used by nothing: `features/gesture/machine.ts` type `WheelItem`, `services/awareness.ts` interface `SoulDone`, `services/logs.ts` `resetLogsForTests`. | renderer export scan | High | Trivial. |
| DC-15 | Renderer exports used only by tests (not `reset…ForTests` seams): `profile/logic.ts` `approvedState`, `home/orbScene.ts` `orbExtent`, `face/geometry.ts` `applySimilarity`, `proactive.ts` `proactiveSnapshot`, `speedLog.ts` `clearSpeed`, `state/turnSteps.ts` `isControlStep`, `i18n/index.ts` `setWindowsWords`. | renderer export scan | Low | Many are deliberate test seams; list only. |
| DC-16 | Page-side reads of keys only the classic interface wrote (e.g. `services/awareness.ts` `CLASSIC_DIARY_KEY` `jarvis_soul_diary`; keys "shared with the classic interface" in `theme.ts`, `camera.ts`, `lane.ts`, `persona.ts`, `chatPersist.ts`). | comments in those files; the classic page is gone since `6d56822` | Low | These carry old users' choices across. Keep until the owner says no installed user still has classic data; then the read-only migration paths can go. |

## 4. Unused shipped assets and files

| ID | Candidate | Proof | Size | Confidence |
|---|---|---|---|---|
| AS-01 | `dist/onboarding/voice/*.mp3` (149 files) | No reference in `src/renderer`, `electron/`; only `tools/gen-voice.py` (which writes them) and `tools/voice-lines.en.json`. The new onboarding plays no recordings. | 7.8 MB | High |
| AS-02 | `dist/onboarding/music/onboarding-score.mp3`, `dist/onboarding/memory/*.webp` (5) | no reference to `onboarding/music`, `onboarding/memory`, `.webp` or the file names outside tests | 3.7 MB + 0.3 MB | High |
| AS-03 | 45 of 57 `dist/tour/voice/*.mp3`: all 29 `female_girlfriend-*` and the 16 `male_jarvis-*` clips not named in the tour (`awareness`, `classic`, `engine`, `facelock`, `lanes`, `new`, `photos`, `remote`, `support`, `whatsnew`, `wn-*`, `world`). | `features/explore/script.ts`: `RECORDED = {'male_jarvis'}`, 12 `clip:` names, `clipUrl()` is the only builder (called from `Explore.tsx`) | 2.7 MB | High |
| AS-04 | `videos/*.mp4` (6) + `videos/README.md`, the `jarvis-media://` protocol (`main.js` `registerMediaProtocol`) and the `/videos/` route in `static-server.js` | No page code requests `/videos/`, `jarvis-media:` or `light-female`; the README names `src/components/voice/LightAvatar.tsx` (classic, gone). `tests/node/static-server-range.test.js` tests the route. | 8.2 MB (extraResources) | Medium-High (remove route, protocol and files together; update the test) |
| AS-05 | `dist/facelock/fonts/*.woff2` (6) | no reference to `facelock/fonts` or the font file names in `src/renderer` / `electron/` | 148 KB | High |
| AS-06 | 5 of 9 `dist/onboarding/fonts` files: `barlow-condensed-latin-300/400`, `barlow-latin-600`, `jetbrains-mono-latin-400/500` | `login-result-page.js` is the only user and loads 4 files (Barlow Condensed 500/600, Barlow 400/500) | ~0.1 MB | High |
| AS-07 | `dist/logo.png` | no runtime reference found (phone uses `phone/logo.png`; the top bar uses `logo_withoutbackground.png`; window icons use `icon.ico` / `icon.png`). `tools/make-logo.py` writes it. | small | Low |
| AS-08 | `electron/platform/adapters/fake/index.js` ships in `app.asar` (`files: electron/**`) | not reachable from `main.js` / `preload.js`; used by 20+ tests | small | High that it is test-only; ship-or-not is a packaging choice |

## 5. Dev-only files that ship in the installer

From `electron-builder.yml` (`files`, `extraResources` filters) against the tracked tree:

| ID | What ships | Why | Proof | Confidence |
|---|---|---|---|---|
| SHIP-01 | `resources/jarvis-voice/tests/` (161 files, 7.8 MB) | the `jarvis-voice` filter excludes only `__pycache__`, `requirements-dev.txt`, `.coverage*`, `htmlcov` | `tools/check-package.js` already reports "engine test folders that ship today (left to the packaging stream)" | High |
| SHIP-02 | `resources/jarvis-computer/tests/` (23 files, 1.4 MB) and `jarvis-computer/bench/` (incl. `password_window.py`) | same filter shape | as above; `bench/` is not reported by check-package | High |
| SHIP-03 | `dist/onboarding/voice`, `music`, `memory`, unused tour clips, `facelock/fonts` (section 4) | `files: dist/**` | section 4 | High |
| SHIP-04 | `videos/` | extraResources `from: videos` | AS-04 | Medium-High |
| SHIP-05 | Unused runtime dependencies packed into `app.asar`: `@google/genai`, `axios`, `open`, `electron-updater` | listed under `dependencies` in `package.json` | no `require` / `import` and no plain-string use in `electron/`, `src/`, `tools/`, `tests/`. `update-guard.js` says the app has no auto-update (CA-06). `@google/genai` is also in `pnpm.onlyBuiltDependencies`. | High for `electron-updater`, `axios`, `open`; Medium for `@google/genai` (no JS user found; confirm nothing loads it by a built name before removing). **RECHECK AFTER MERGE** (wave 2 / Roamies could add a user). |
| SHIP-06 | `computer-runtime` venv with `gui-agents` (Agent S3) and its tree | only `runner.py` needs it (DC-01) | requirements read | High that only the sidecar needs it; **RECHECK AFTER MERGE** |

Not shipped (fine): `tools/`, `tests/`, `src/`, `coverage/`, `.venv-dev/` (guarded by `tools/check-package.js`); `examples/`, `reports/`, `research_notes/`, `android/`, `supabase/`, `packaging/`.

## 6. Duplicate implementations of the same job

| ID | Duplicate | Proof | Confidence | Note |
|---|---|---|---|---|
| DUP-01 | UI Automation: `jarvis-voice/jarvis_voice/uia.py` (585 lines) and `jarvis-computer/uia.py` (881) | the engine file says "same idea as the classic computer agent's `jarvis-computer/uia.py`", "same values", "same set" | High | Goes away with DC-01. **RECHECK AFTER MERGE.** |
| DUP-02 | Private-app list: `jarvis-voice/jarvis_voice/desktop.py` and `jarvis-computer/desktop_layout.py` | `desktop.py` header: "tests keep them equal" | High | Kept in step by a test; merge into one source when DC-01 is decided. |
| DUP-03 | Blocked host names: `safe-fetch.js` `isBlockedHostname` and `web-agent.js` `isBlockedHostname` (identical body) | web-agent.js 68: "Same list as safe-fetch.js isBlockedHostname (kept in step by hand; that one is not exported)" | High | Export once from `safe-fetch.js`. Also the Python side (`safe_fetch.py` `is_public`, `tasks/guard.py` `public_url`), already listed in `ARCHITECTURE_MAP.md` §10.7. |
| DUP-04 | Process-tree kill: `computer-runtime.js` `killProcessTree` (+ `process-tree.js`) and `mcp/stdio.js` `killTree` (own `taskkill /T` and SIGTERM/SIGKILL) | read both | Medium | `stdio.js` does not use `process-tree.js`, so its POSIX branch kills only the top process. |
| DUP-05 | Watch interval choices: `services/identityWatch.ts` `WATCH_EVERY_CHOICES` / `WATCH_EVERY_DEFAULT` and `features/people/logic.ts` `WATCH_EVERY` (same `[10, 15, 20]`) | grep | High | Goes with DC-13. |
| DUP-06 | Cron parsing: `electron/services/cron.js` and `jarvis-voice/jarvis_voice/schedules.py` | already in `ARCHITECTURE_MAP.md` §10.7 | High (documented) | Two languages; maybe acceptable. |
| DUP-07 | Command policy: `electron/services/command-policy.js` is a port of `jarvis_voice/safety.py`; its only caller now is `mcp/connectors.js` | `ARCHITECTURE_MAP.md` §10.4; grep | Medium | Keep in step or narrow to the connector case. |
| DUP-08 | Platform layer: `electron/services/platform-utils.js` (OS flags, mac window helpers) beside `electron/platform/*` (capabilities, adapters, probes) | read both | Low | **RECHECK AFTER MERGE** (cross-platform and desktop-agent work). |

## 7. Stale documentation and comments

### 7.1 Doc paths that no longer exist (path check, 57 hits; the main ones)

| Doc | Missing path(s) | Removed in |
|---|---|---|
| `ARCHITECTURE_MAP.md`, `PLAN.md`, `CROSS_PLATFORM_TESTING.md`, `LICENSING_AND_ATTRIBUTION.md`, `MASTER_IMPLEMENTATION_STATUS.md`, `REPOSITORY_AUDIT.md`, `SECURITY_REVIEW_ELECTRON.md` | `tools/patch-bundle.js` (and `tools/lang-rules.js`) | `6d56822` (classic removal) |
| `CROSS_PLATFORM_AUDIT.md`, `PLATFORM_ARCHITECTURE.md`, `REPOSITORY_AUDIT.md`, `SOURCE_PROVENANCE.md` | `electron/services/shell-runner.js`, `electron/main/ipc/whatsapp-handlers.js` | `bf2a054` |
| `SECURITY_AUDIT.md`, `SOURCE_PROVENANCE.md` | `electron/main/ipc/computer-handlers.js`, `onboarding-handlers.js`, `tutorial-handlers.js` | `c82827e` |
| `SECURITY_REVIEW_ELECTRON.md` | `electron/services/process-policy.js`, `tests/node/desktop-open-app.test.js` | `bf2a054` |
| `MASTER_IMPLEMENTATION_STATUS.md` | `tools/after-pack.js` | `90d69d1` |
| `SOURCE_PROVENANCE.md` | `electron/services/memory/llm-relay.js` (`5f7020c`); `telemetry.js` (`21fa17f`); `staged-updater.js`, `macos-updater.js`, `server-clock.js`, `character-report.js`, `account-profile.js`, `onboarding-answers.js`, `found-us-answer.js`, `macos-permissions.js` (`feeea15`). Several other `src/...` paths there are paths in the owner's source repos (provenance), not this repo: not stale. |
| `CROSS_PLATFORM_TESTING.md` | `tests/node/jv-round11-facelock.test.js` | classic removal |
| `PRODUCTION_READINESS.md` | `tests/node/exceljs-xlsx.test.js` | not traced |
| `NEXT_LEVEL_PLAN.md` | `tests/ci/test_prompt_surface.py` | plan (may be a future file) |
| `TESTING_STRATEGY.md` | `src/renderer/services/tools/__snapshots__/surface.test.ts` | not traced |
| `IMPLEMENTATION_STATUS.md` | `tools/quick.ts`, `tools/media.ts`, `tools/registry.test.ts` — probably short forms of `src/renderer/services/tools/…`; check before editing | — |

### 7.2 Statements that the code no longer supports

| Where | Says | Code today | Confidence |
|---|---|---|---|
| `DATA_FLOW.md` line 27 | `history.json` "the file and its handlers remain" | no `history` channel in the allowlist; no `history.json` in `electron/` | High |
| `DATA_FLOW.md` line 128 | `file-memory:tool` "is still handled" | not in the allowlist, no handler | High |
| `ARCHITECTURE_MAP.md` line 51 | main still sends `memory:llm-request` to the page | the string no longer exists in `electron/` or `src/`; `memory/llm-direct.js` makes the call in main (`5f7020c`) | High |
| `DATA_FLOW.md` line 26, `THREAT_MODEL.md` line 122 | no PC peer for phone voice | `src/renderer/services/remote/remoteLink.ts` handles `earbud-offer` / `-ice` / `-hangup` (added `4faa0f5`, 14 Dec) | High |
| `IPC_CHANNELS.md` totals | allowlist 298, 192 rows | `check-ipc.js` today: 307; 94 allowlisted channels have no row (connectors, docindex, mail-calendar, meeting, routines, proactive, home, chrome, devices, …); (the 4 bare names `frame`, `ghost`, `host-config`, `visible` in its tables are `presence:*` sub-names, not stale) | High |
| `IMPLEMENTATION_STATUS.md` lines 149, 174 | "The classic UI (still the default)" | classic UI removed 14 Dec | High (historical entries; add a dated note rather than rewrite) |
| `PERFORMANCE_BASELINE.md` §"Per process, classic UI against the own UI" | classic numbers | historical; mark as such | Low |
| `docs/audit/manifest-acd6f94.csv` | 281 classic-era rows | a snapshot at `acd6f94` | keep as history |

### 7.3 Stale code comments (no behaviour change)

| File | Stale text | Confidence |
|---|---|---|
| `electron/main.js` header (lines 3-15) | "no hosted backend … Supabase … replaced by a local envelope"; "there is no Vite source" | High (also in `ARCHITECTURE_MAP.md` §10.6) |
| `electron/preload.js` lines 16-19 | `npm run ipc:allowlist` and `build-production.js` — neither exists | High (in §10.6 too) |
| `electron/services/desktop-manager.js` header | "Uses @jitsi/robotjs for mouse/keyboard … Gemini API"; the file now only registers `desktop-screenshot` | High |
| `electron/platform/capabilities.js` line 88 | "robotjs (desktop-manager.js)" | High |
| `electron/services/web-search.js` header | "renderer (lib/beta/agent.ts)" | High |
| `electron/services/computer-manager.js` header | "Voice assistant (renderer, IPC se) yahin aata hai" | High (goes with DC-01) |
| `videos/README.md` | classic `LightAvatar.tsx`, `src/lib/bundled-media.ts` | High (goes with AS-04) |
| Renderer comments in present tense about "the classic interface" (about 40: `awareness.ts`, `camera.ts`, `persona.ts`, `theme.ts`, `lane.ts`, `chatPersist.ts`, `face/*.ts`, `facelock/*.tsx`, `explore/script.ts`, …) | describe a page that is gone | Medium (wording only; "Classic lane" = the Gemini Live voice lane is still a feature and is NOT stale) |
| `key-proxy.js`, `jarvis_voice/work.py` docstring | already listed in `ARCHITECTURE_MAP.md` §10.6 | High |

## 8. Dev tooling tied to removed features

| ID | Candidate | Proof | Confidence |
|---|---|---|---|
| TL-01 | `tools/gen-voice.py`, `tools/check-voice.py`, `tools/voice-lines.src.json`, `voice-lines.en.json`, `voice-meta.json`, `voice-checked.json`, `voice-recheck.json`, `voice-recorded.json` | they produce AS-01 / AS-03 recordings; the onboarding part is unused, the tour part is used for 12 clips | Medium (keep the tour part if the tour lines are ever re-recorded) |
| TL-02 | `tools/make-logo.py` writes `dist/logo.png` | AS-07 | Low |

## 9. What was checked and found clean

- `node tools/check-ipc.js`: 307 allowlisted, 307 handled, 0 owed, 0 unreachable.
- Of 307 allowlisted channels, 302 have a non-test caller in `src/renderer`; the other 5 are `memory:entities`, `memory:entity` (DC-05), `open-neural-browser` (DC-02), `ptt:recording` (DC-06) and `app-config:sync` (used by the preload itself: not dead).
- Every Electron file is reached from `main.js` / `preload.js` except `platform/adapters/fake/index.js` (tests) and `platform/linux-packages.js` (used by `tools/linux-diagnostics.js` and packaging tests).
- Every renderer file is reached from `main.tsx` (412 / 414; the 2 others explained in section 1).
- Every `jarvis-voice/jarvis_voice/*.py` module has at least one importer.

## 10. Suggested order (when cleanup is approved)

1. After the wave 2 and Roamies merge: rerun the scans in section 1 (they take seconds) and recheck
   every **RECHECK AFTER MERGE** row.
2. Fix BUG-01 (push-to-talk shortcut) or confirm it by a hand test first; it is a behaviour bug, not cleanup.
3. Low-risk removals, one commit each with tests run: AS-01/02/03/05/06, SHIP-01/02 (builder filters),
   DC-03, DC-04, DC-07, DC-08, DC-14, the unused dependencies in SHIP-05.
4. Needs an owner call: DC-01 + DUP-01 + SHIP-06 (sidecar retirement, T-026), DC-02 (in-app browser),
   DC-05 (entity UI or drop), AS-04 (videos), DC-16 (classic data migration).
5. Docs: section 7 in one docs-only commit.
