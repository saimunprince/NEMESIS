# Production Readiness

Release gates from the master brief (phase 19), with the evidence for each one. Anything not proven is marked BLOCKED or NOT_VERIFIED.

The gate evidence below was recorded on 2 December 2026 unless a row says otherwise; the test row and the notes marked "8 Dec" were updated on 8 December 2026. Test counts are kept in one place only: `docs/history/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state".

| Gate | Status | Evidence |
|---|---|---|
| Unit tests green | TESTED (8 Dec 2026) | all five suites pass (Node, Python engine, computer sidecar, new UI, IPC contract). Counts, date and commit: `docs/history/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state" |
| `pnpm dist` builds | VERIFIED on 2 Dec 2026; not rebuilt for the current code | `release/Jarvis-Setup-1.0.0.exe` built locally (491 MB on 2 Dec); `publish: null`, nothing uploaded. 8 Dec: the file on disk is dated 3 Dec 2026 and is 893 MB, so it was rebuilt once after this row was written; no build has been made from the code after 3 Dec |
| Packaged app starts | VERIFIED on 2 Dec 2026 (that build) | `release/win-unpacked/Jarvis.exe` smoke run: engine ready, memory open on the new schema, status panel and usage answer, screenshot taken |
| Installer on a clean machine | NOT_VERIFIED | not run on a second PC or a fresh Windows user |
| Code signing | BLOCKED | no certificate; Windows SmartScreen will warn on install |
| Electron supported version + fuses (E-09/E-28) | VERIFIED | Electron 45.6.0 (supported). better-sqlite3 13.2.0 (N-API prebuilt, no compiler needed). Fuses on the packed exe: RunAsNode, NODE_OPTIONS and --inspect off, app only from asar, cookie encryption on (checked with `getCurrentFuseWire`; `ELECTRON_RUN_AS_NODE=1` no longer gives a Node shell). Dev and packaged smoke runs clean; a real Ollama turn completed. Key store uses async `safeStorage`; embedded ASAR integrity on (electron-builder 26) |
| Memory migration + backup | VERIFIED for v2 (dev profile); later steps TESTED | schema v2 migration ran on the smoke profile; a backup file is written before migrating; refusal of a newer file tested. 8 Dec: the schema is now v4; the v3 and v4 migrations have unit tests, and v3 to v4 on the owner's real memory file is NOT_VERIFIED |
| Permission / security tests | VERIFIED | navigation bypass blocked, IPC from foreign frames refused, CSP blocks eval and remote script, traversal 403, command deny list (186 cases), brain shell policy (93 bypass cases); blocked navigation appears in the security log |
| Task recovery | TESTED | interrupted tasks are re-queued; irreversible steps become "needs verify" instead of re-running. A real SDK task after a crash is NOT_VERIFIED |
| Model fallback | TESTED + partly VERIFIED | fake 429/unreachable servers switch brains (tests); real work turns on the owner's Ollama recorded in the usage log |
| No secrets in logs | TESTED | one redactor for app logs and the security log; engine token and provider keys scrubbed from tool shells (checked against the real CLI) |
| Phone features | NOT_VERIFIED | device list/revoke and the phone task card need a signed-in phone; migration applied and page redeployed; not yet tried on a phone |
| Hardware (mic, camera, Face Lock, gestures) | NOT_VERIFIED by these changes | not touched beyond permission checks; needs device testing |
| Licences and provenance (added 19 Dec 2026, remediation S06) | BLOCKED | 17 open release blockers at `edb84bb`, listed in `docs/LICENSING_AND_ATTRIBUTION.md`, section "Update, 19 Dec 2026: release blockers at edb84bb (remediation S06)": among them 363 files still derived from the reference repositories (`docs/SOURCE_PROVENANCE.md`, section 0), GPL espeak-ng inside sherpa-onnx, GPL `mouseinfo` / `pymsgbox` under pyautogui, model data terms (LIC-16 to LIC-22), and no licence texts or notices in the installer (`electron-builder.yml` and `tools/prepare-dist.js` have no step for them). The owner decided on 19 Dec that the project stays private with no release, so this gate only matters if that changes |

Since 14 Dec 2026 `pnpm dist` is `ui:build`, `prepare-dist`, `electron-builder`; the `patch-bundle` step of the 9 Dec build below went with the classic interface.

## Before a public release

The project is private and no release is planned (owner's decision, 19 Dec 2026). This list is what would have to happen first if that changes.

1. Rebuild the installer from the current code (the one on disk is from 3 Dec 2026), smoke-test the packaged app, then a clean-machine install test.
2. A code-signing certificate.
3. A voice session on a real microphone on Electron 45 (key store already on the async `safeStorage` API).
4. Test device revoke and the task card on a phone (SQL applied and page redeployed on 2 Dec 2026).
5. Licensing and the release blockers: the current list (19 Dec 2026, commit `edb84bb`) is in `docs/LICENSING_AND_ATTRIBUTION.md`, section "Update, 19 Dec 2026: release blockers at edb84bb (remediation S06)"; the older list under Milestone A in `docs/history/MASTER_IMPLEMENTATION_STATUS.md` is out of date. It includes deciding what to do with the 161 reference media files that ship but no code loads (PROV-09 in `docs/SOURCE_PROVENANCE.md`). (The earlier item "rebuild so the runtime includes pypdf" is done: `release/win-unpacked/resources/voice-runtime` contains pypdf.)

## Consolidation audit, 9 Dec 2026, commit acd6f94

Clean-build baseline (owner's plan, points 3 and 12). Everything below was run in a separate clean checkout (`git worktree add <scratchpad>\baseline-acd6f94 acd6f94`, HEAD `acd6f9493a2b8445d2ea9dcbff9d9d577916744a`), not in the main working tree, so no local edits, caches, models or venvs from the dev tree are involved. Test results and coverage are in `docs/TESTING_STRATEGY.md`, section of the same name.

### Toolchain (measured)

| Tool | Version |
|---|---|
| OS | Windows 11 Pro 10.0.26300 |
| Node | v26.10.0 (CI uses Node 24, `.github/workflows/ci.yml` lines 27, 59, 78) |
| pnpm | 10.33.2 |
| Python (venvs) | CPython 3.11.16, uv-managed (`uv` 0.12.19); system Python 3.12.10 is not used |
| Electron | 45.6.0 |
| electron-builder | 26.18.0 |
| TypeScript / Vite / Vitest | 7.0.2 / 8.4.1 / 5.1.2 |

### Clean install and build (real results)

| Step | Command | Time | Result |
|---|---|---|---|
| Node deps | `pnpm install --frozen-lockfile` | 22 s | exit 0; lockfile accepted unchanged; `check-native` reports better-sqlite3 and @jitsi/robotjs ok. pnpm ignored build scripts of @google/genai, better-sqlite3, protobufjs (see BL-12) |
| Voice venv | `node tools/setup-runtimes.js voice` (pinned `jarvis-voice/requirements.txt`, `--no-deps`) | 33 s | exit 0, import check "voice venv ok" |
| Computer venv | `node tools/setup-runtimes.js computer` | 59 s | exit 0, "computer venv ok"; resolved versions are not pinned (BL-04) |
| Wake venv (needed by `pnpm dist`) | `node tools/setup-runtimes.js wake` | 2 s | exit 0, "wake venv ok" |
| UI build | `pnpm ui:build` | 7 s | exit 0; warning: `index-*.js` 1,827 kB (gzip 507 kB) is above the 900 kB limit (BL-11) |
| Packaged build | `pnpm dist` (ui:build, patch-bundle, prepare-dist, `electron-builder --win nsis`; `publish: null`, nothing uploaded) | 879 s | exit 0. `release/Jarvis-Setup-1.0.0.exe` = 559,167,932 bytes (533 MiB). `release/win-unpacked` = 1,626,882,728 bytes in 33,179 files: voice-runtime 738 MB, app.asar 184 MB, computer-runtime 139 MB, app.asar.unpacked 66 MB, python-runtime 58 MB, wake-runtime 56 MB, videos 8.5 MB. No errors; 124 "no code signing certificate configured, signing is skipped" lines |
| Tree after build | `git status --short` in the worktree | | empty: the build does not change tracked files |

The network was reachable (Electron zip and `pnpm audit` downloaded). uv's local cache may have served Python wheels, so the venv times are not a cold-network measurement. The clean build has no offline speech or wake-word models (they are fetched separately by `tools/fetch-offline-models.js` and are not in git), so this installer has none, unlike the 893 MB file from 3 Dec. The packaged app was not started (that would use a real profile), so "Packaged app starts" stays as recorded above for the 2 Dec build: **Not verified for acd6f94**. The clean-machine installer test is still not done.

### Dependency scan

`pnpm audit --prod`: 3 advisories (1 high, 2 moderate). `pnpm audit` (all): 55 findings (1 critical, 43 high, 11 moderate) from 40 advisories. Nothing was upgraded.

Production dependencies (shipped in the app):

| Severity | Package (installed) | Path | Advisory | Fixed in |
|---|---|---|---|---|
| high | unzipper 0.10.14 | exceljs > unzipper | GHSA-2756-j7rr-9464 Zip Slip file write | >=0.12.4 |
| moderate | glob 7.2.3 | exceljs > archiver > archiver-utils > glob | GHSA-c6wh-w8c3-cv3g absolute `ignore` bypassed | >=14.0.6 |
| moderate | uuid 8.3.2 | exceljs > uuid | GHSA-w5hq-g745-h8pq buffer bounds in v3/v5/v6 | >=11.1.1 |

Development and build only (not shipped): node-tar 6.2.1 (via @electron/rebuild) and 7.5.24 (via electron-builder > app-builder-lib) carry 1 critical (GHSA-23hp-3jrh-7fpw, decompression DoS, fixed >=7.5.19) and 33 high / 4 moderate advisories, all with a fixed version (>=8.0.0 or >=8.0.2 for the newest ones). Also minimatch 9.0.9 and 10.2.6 (2 moderate, fixed >=11.0.1 / >=11.0.8) and glob 8.1.0 (via @electron/node-gyp). Full list: `pnpm audit --json` at acd6f94.

Python: **Blocked.** pip-audit is not installed in any venv, and the uv cache does not have it (`uvx --offline pip-audit` failed: "network was disabled"). Not installed, by the no-new-dependency rule.

### Findings

| ID | File · lines | Severity | Root cause | User impact | Proposed fix | Acceptance | Verification |
|---|---|---|---|---|---|---|---|
**15 Dec 2026 (T-015):** `exceljs` was removed from the app: its only user, the `read-file-content` handler, was removed on 14 Dec. With it went the `unzipper`, `glob` and `uuid` advisories and the unlicensed `buffers` package. `pnpm audit --prod`: no known vulnerabilities. BL-01 to BL-03 below are closed.

| BL-01 | `package.json` dependency `exceljs` ^4.4.0; used in `electron/main/ipc/system-handlers.js` 537-544 (`workbook.xlsx.load(buffer)`) | Medium (advisory: high) | exceljs 4.4.0 pins unzipper 0.10.14 | the app reads `.xlsx` files the user picks with exceljs; the Zip Slip bug is in extracting to disk, and this path loads into memory, so exploitability is Not verified | pnpm `overrides` for unzipper >=0.12.4 (and uuid >=11.1.1), or a newer exceljs; needs owner approval (dependency change) | `pnpm audit --prod` shows 0 high; `.xlsx` reader test still passes | Verified fixed 10 Dec 2026: pnpm override `exceljs>unzipper` 0.12.4 (no exceljs release fixes it); `pnpm audit --prod` 0 high; `pnpm why unzipper` shows 0.12.4 under exceljs; new `tests/node/exceljs-xlsx.test.js` passes. See "Dependency upgrade, 10 Dec 2026" |
| BL-02 | `package.json` devDependencies `@electron/rebuild` ^3.7.1, `electron-builder` ^26.18.0 | Medium | old node-tar 6.2.1 / 7.5.24 inside build tools | build machine only: a hostile tarball during rebuild/packaging; end users not affected | upgrade the build tools or override tar >=8.0.2; needs owner approval | `pnpm audit` shows no critical/high in tar | Open |
| BL-03 | same as BL-01 (glob, uuid moderates in prod) | Low | transitive via exceljs | no known reachable path | same fix as BL-01 | `pnpm audit --prod` shows 0 | Open (10 Dec 2026): still 2 moderate; no exceljs release removes them and overriding uuid 8 to 11 / glob 7 to 14 would be a major-version change under exceljs. See "Dependency upgrade, 10 Dec 2026". Checked again 14 Dec 2026, still 2 moderate and left as they are: exceljs calls only `uuid.v4()` (one file; the advisory is about v3/v5/v6 with a caller-supplied buffer), and `archiver` (which brings glob) is loaded only by the streaming workbook writer, while the app only reads a workbook from memory (`workbook.xlsx.load`) |
| BL-04 | `jarvis-computer/requirements.txt` 7-22; `tools/setup-runtimes.js` 100-106 | Medium | the computer runtime uses `>=` ranges, and the setup script keeps its own copy of the list instead of reading the file | two builds on different days get different packages (this run got e.g. regex 2026.12.8, truststore 0.10.5, typing-inspection 0.4.5 vs 0.10.4/0.4.4 in the voice venv); a bad upstream release can break screen control in a new installer | pin exact versions (like `jarvis-voice/requirements.txt`) and have the script install from the file | two clean setups produce identical `pip freeze` | Open. 19 Dec 2026: a hashed lock of what ships exists (`jarvis-computer/requirements.lock.txt`, DEP-L1 in "Remediation wave, 19 Dec 2026"); closed when `tools/setup-runtimes.js` installs from it |
| BL-05 | `src/renderer/vite.config.mts`; `package.json` devDependencies | Medium | `@vitest/coverage-v8` is not installed (only listed as an optional peer in `pnpm-lock.yaml` 3053-3074) | 315 renderer files (48,696 lines) have no coverage measurement | add `@vitest/coverage-v8` 5.1.2 as a dev dependency: **needs owner approval** | `pnpm ui:test --coverage` reports numbers | Verified fixed 10 Dec 2026: `@vitest/coverage-v8` 5.1.2 (exact, dev only); `pnpm ui:coverage` reports 81.75% lines / 72.71% branches over 315 files. See `docs/TESTING_STRATEGY.md`, "Coverage tools, 10 Dec 2026" |
| BL-06 | Python venvs | Low | coverage.py and pip-audit are not in any venv | Python coverage only via stdlib `trace` (no branch data); Python deps are not vulnerability-scanned | add coverage.py and pip-audit as dev-only tools outside the shipped venvs: **needs owner approval** | coverage report with branches; pip-audit run on both requirement files | Verified fixed 10 Dec 2026: coverage 7.18.0 and pip-audit 2.10.1 pinned in `jarvis-voice/requirements-dev.txt` and `jarvis-computer/requirements-dev.txt`, installed only in `.venv-dev/`; branch coverage and pip-audit both ran. pip-audit findings are new open items DEP-P1 to DEP-P4 |
| BL-07 | `electron/main.js` (1808 lines), `electron/preload.js` (2304), `electron/services/world-feed.js`, `file-memory/*`, `visual-memory/*`, `push-to-talk*.js`, `facelock-*.js` | Medium | 32 of 167 tracked `electron/**/*.js` files (11,383 lines) are never loaded by any Node test | the app's entry point, the preload bridge, file memory and Face Lock have no unit coverage; regressions there show only in smoke runs | add tests that load these modules with stubs, starting with preload channel exposure and file-memory store/migrate | each file appears in the Node coverage report | Open |
| BL-08 | `tests/node` (verifyModel test), 11 engine tests | Low | tests skip when the gitignored offline and wake models are absent | the counts in the status doc depend on the machine (see TESTING_STRATEGY) | report skipped counts with their reasons, or fetch models in CI | the same commit gives the same counts on a clean checkout and the dev tree, or the difference is listed | Open |
| BL-09 | `.github/workflows/ci.yml` 27, 59, 78; `package.json` (no `engines` or `packageManager`) | Low | CI runs Node 24, this machine Node 26.10.0; versions not pinned in the repo | a result on one may not hold on the other | add `engines.node` and `packageManager: pnpm@10.33.2`, and pick one Node major | CI and local use the same Node major | Open |
| BL-10 | `electron-builder.yml` (no signing config) | Info | no certificate (known, gate "Code signing") | SmartScreen warning; 124 unsigned executables in this build | as above | signed installer | Open (known) |
| BL-11 | `src/renderer/vite.config.mts` 32 | Info | one 1.83 MB main chunk | slower first paint | split heavy pages with dynamic import | no chunk over the limit | Open |
| BL-12 | `package.json` 31-38 (`onlyBuiltDependencies`) | Info | pnpm skips install scripts of @google/genai, better-sqlite3, protobufjs | none seen: `check-native` reports better-sqlite3 ok and all suites pass | keep, or list them explicitly as allowed/denied so the warning is a decision | install log has no unexplained warning | Verified no impact (this run) |

Counts: Critical 0, High 0, Medium 5 (BL-01, BL-02, BL-04, BL-05, BL-07), Low 4 (BL-03, BL-06, BL-08, BL-09), Info 3 (BL-10, BL-11, BL-12).

## Dependency upgrade, 10 Dec 2026

Owner approval of 9 Dec 2026: `@vitest/coverage-v8`, coverage.py, pip-audit and the exceljs upgrade, nothing else. Work done on the main tree at HEAD 07cc44b (not committed). Windows 11 Pro 10.0.26300, Node v26.10.0, pnpm 10.33.2, Python 3.11.16. Logs: the session scratchpad folder `deps/`.

### What changed

| Item | Before | After | Why |
|---|---|---|---|
| `@vitest/coverage-v8` | not installed | 5.1.2, devDependencies, exact pin | same version as vitest 5.1.2 (its peer dependency is `vitest: 5.1.2`) |
| exceljs | 4.4.0 (`^4.4.0`) | 4.4.0, unchanged | no release fixes the advisory: 4.4.0 is `latest`; the only newer build, `4.4.1-prerelease.0`, still asks for unzipper `^0.11.2`, which is also vulnerable (fixed in >=0.12.4). A prerelease is not a safe upgrade |
| unzipper under exceljs | 0.10.14 | 0.12.4 | `package.json` `pnpm.overrides` `"exceljs>unzipper": "0.12.4"`, scoped to exceljs only (electron-builder's own 0.12.5 is untouched). 0.12.4 is the first fixed release. exceljs uses unzipper in one place only, `Parse()` in its streaming reader (`lib/stream/xlsx/workbook-reader.js` line 82), an API that 0.12 keeps. The app's own path (`workbook.xlsx.load(buffer)`) uses JSZip, not unzipper |
| Lockfile | | 13 packages added (coverage provider), 85 removed (unzipper 0.10's old deps: binary, buffers, fstream, rimraf 2, bluebird 3.4, big-integer, the es-abstract family). No other package changed version | `pnpm add -D -E @vitest/coverage-v8@5.1.2` with the override in place |
| Scripts | | `ui:coverage`, `py:dev-setup`, `py:coverage`, `audit:deps` | `tools/dev-tools.js` (not shipped) |
| Python dev tools | none | `jarvis-voice/requirements-dev.txt`, `jarvis-computer/requirements-dev.txt`: `coverage==7.18.0`, `pip-audit==2.10.1` | installed only into `.venv-dev/` at the repo root (gitignored). coverage.py alone also goes into `.venv-dev/coverage-lib/` and is put on `PYTHONPATH` only while the tests run under the runtime's own interpreter, so the shipped venvs are never changed |
| `electron-builder.yml` | | jarvis-voice and jarvis-computer filters also leave out `requirements-dev.txt`, `.coverage*`, `htmlcov/` | both folders are copied whole into the installer |
| Tests | | `tests/node/exceljs-xlsx.test.js` (5), `tests/node/dev-deps-excluded.test.js` (7) | see below |

Side effect: `buffers` 0.1.1 (no licence stated, LIC-13 in `docs/LICENSING_AND_ATTRIBUTION.md`) is no longer in the dependency tree, because unzipper 0.12 does not use it (`pnpm why buffers` prints nothing).

exceljs changelog: exceljs itself was not upgraded, so there is no exceljs breaking change. unzipper 0.10 to 0.12 drops `binary`/`fstream`/`buffers` for `fs-extra`/`node-int64` and moves bluebird 3.4 to 3.7; `Parse` keeps its API. Checked by test, below.

**exceljs behaviour test** (`tests/node/exceljs-xlsx.test.js`): writes a real `.xlsx` with exceljs (formulas, dates, rich text, hyperlink, a CSV quote, Bangla text, a 450-row sheet, an empty sheet and a fourth sheet), then reads it through the app's own `read-file-content` IPC handler (`electron/main/ipc/system-handlers.js` 537-566) with a fake user profile, and checks the exact text: first three sheets only, at most 400 rows, formula results, `YYYY-MM-DD` dates, CSV quoting, whitespace collapsed. A damaged `.xlsx` gives an error answer. The streaming reader (the only exceljs code that loads unzipper) reads the same workbook. The resolved unzipper must be >=0.12.4. On 0.10.14 the four behaviour tests passed and the version test failed; on 0.12.4 all five pass. Found while writing it: exceljs 4.4.0's streaming reader cannot read files written by exceljs itself (it needs `xl/workbook.xml` before the sheets; it throws "Cannot read properties of undefined (reading 'sheets')" with either unzipper), so that test re-packs the zip in a reader-friendly order. The app does not use the streaming reader.

**pnpm settings (pnpm 10.33.2, checked with a throwaway project with three local packages):**
- Build-script approval: when `package.json` has `pnpm.onlyBuiltDependencies`, `pnpm install` uses that list and ignores `allowBuilds` in `pnpm-workspace.yaml` (the package listed only in `allowBuilds` was reported as "Ignored build scripts"). With no list in `package.json`, `allowBuilds` works. So in this repo today the effective list is `package.json`'s (electron, @jitsi/robotjs, bytenode, electron-winstaller), and the owner's `allowBuilds` (adds @google/genai, better-sqlite3, protobufjs; omits electron and bytenode) has no effect. Left as is: see DEP-J3.
- Overrides: both `package.json` `pnpm.overrides` and `pnpm-workspace.yaml` `overrides` work; when both name the same package, `package.json` wins. The override is in `package.json`, next to the build list that pnpm actually uses.

### Dev tools stay out of the installer

| Check | Result |
|---|---|
| `package.json` | `@vitest/coverage-v8` only in devDependencies; no production dependency is a coverage or audit tool (test `dev-deps-excluded`) |
| `app.asar` listing (5,692 entries, `@electron/asar listPackage`) | no `vitest`, `@vitest`, `istanbul`, `pip-audit` or `pip_audit` entry. The only "coverage" entries are 33 files of `node_modules/pngjs/coverage/` (pngjs ships its own old test report in its npm package; it comes with qrcode, was there before and is not ours) |
| `app.asar` contents grep | "@vitest" / "coverage-v8" appear only inside the `devDependencies` lists of 7 third-party `package.json` files (axios, pdf-parse, pkijs, asn1js, pvutils, @peculiar/utils, @peculiar/x509); no code. "pip-audit"/"pip_audit": 0. The app's own `package.json` in the asar has no scripts and no devDependencies (electron-builder strips them) |
| `app.asar.unpacked` | 0 files mention @vitest, coverage-v8, pip-audit, pip_audit |
| `resources/jarvis-voice`, `resources/jarvis-computer` | only `requirements.txt`; no `requirements-dev.txt`, `.coverage`, `htmlcov` |
| `resources/voice-runtime`, `computer-runtime`, `wake-runtime` site-packages | 0 coverage / pip_audit packages (same in the dev venvs they are copied from) |
| unzipper in the asar | `node_modules/unzipper/package.json` version 0.12.4 |
| Production runtime setup | `tools/setup-runtimes.js` installs only `jarvis-voice/requirements.txt` and its own computer list; it never names the -dev files (test `dev-deps-excluded`) |

### Before and after (same dev tree, same day)

| Measure | Before (07cc44b, clean tree) | After (this change) | Change |
|---|---|---|---|
| `pnpm dist` | exit 0, 812 s | exit 0, 684 s | build time depends on load (tests ran in parallel with the after build) |
| `release/Jarvis-Setup-1.0.0.exe` | 949,775,593 bytes | 949,572,500 bytes | -203,093 bytes |
| `release/win-unpacked` | 2,310,848,000 bytes, 34,247 files | 2,306,617,784 bytes, 34,247 files | -4,230,216 bytes |
| `resources/app.asar` | 184,158,068 bytes | 179,927,852 bytes | -4,230,216 bytes (old unzipper deps gone) |
| other resources | voice-runtime 1,420,935,299; computer-runtime 140,369,813; app.asar.unpacked 65,869,030; python-runtime 57,620,060; wake-runtime 55,859,660 | identical | 0 |
| Startup time, RAM at 30 s / 120 s, idle CPU | **Blocked** | **Blocked** | see below |

This dev-tree installer is larger than the 9 Dec clean-checkout baseline (559,167,932 bytes, 1.63 GB unpacked, 33,179 files) because the dev tree's voice-runtime holds the offline speech and wake-word models (1.42 GB vs 738 MB). Before and after here are the same tree, so the difference is only this change.

**Runtime measurement: Blocked, and one run touched the real profile.** In a packaged build `electron/main.js` ignores `AXE_PROFILE` and `AXE_SMOKE` (lines 79 and 82, `!app.isPackaged`), so there is no profile switch for `win-unpacked\Jarvis.exe`. The measuring script pointed `APPDATA` and `LOCALAPPDATA` at a new throwaway folder (a probe with the dev Electron binary showed `app.getPath('appData')` following `APPDATA`), but the packaged app still opened the real `%APPDATA%\jarvis`: on 10 Dec 2026 between 10:48 and 10:50 it wrote there (window-state.json, account.json, app-config.json, Preferences, wake_word_settings.json, language.json, os-reminders.json, awareness, Session Storage, GrShaderCache), logged "[Account] session ended: refresh_token_not_found", and started the offline wake word on the microphone for about two minutes. No screen was captured. The run was stopped there (process tree killed), no number from it is used, and no further packaged run was made. Measuring the packaged app safely needs a profile switch that also works when packaged (for example an `--user-data-dir`-style argument honoured by `main.js`), which is outside this task (main.js is not to be edited). The owner should check that the sign-in still works.

### Scans, 10 Dec 2026

**JavaScript** (`pnpm audit`, after the change):
- `pnpm audit --prod`: 2 moderate, 0 high (was 1 high, 2 moderate). Gone: GHSA-2756-j7rr-9464 unzipper Zip Slip.
- `pnpm audit`: 54 (1 critical, 42 high, 11 moderate), was 55 (1 critical, 43 high, 11 moderate). The only change is the unzipper advisory. `@vitest/coverage-v8` added no advisory.

| ID | Package | Path | Severity | Advisory | Fix exists | Status / recommendation |
|---|---|---|---|---|---|---|
| DEP-J1 | uuid 8.3.2 | exceljs > uuid (prod) | moderate | GHSA-w5hq-g745-h8pq | uuid >=11.1.1 | Open. exceljs calls only `uuid.v4()`, not the v3/v5/v6 functions the advisory is about. A uuid 8 to 11 override is a major jump under exceljs; owner decision (BL-03) |
| DEP-J2 | glob 7.2.3 | exceljs > archiver > archiver-utils > glob (prod) | moderate | GHSA-c6wh-w8c3-cv3g | glob >=14.0.6 | Open. archiver uses glob only for `directory()`/`glob()` archive inputs, which exceljs does not call. Major jump; owner decision (BL-03) |
| DEP-J3 | (config) | `package.json` `pnpm.onlyBuiltDependencies` vs `pnpm-workspace.yaml` `allowBuilds` | Info | n/a | n/a | Open. Only the `package.json` list is used (see above). Recommendation: keep one list. If the owner moves to `allowBuilds`, it must also list `electron` and `bytenode`, and the `package.json` list must then be removed in the same change |
| DEP-J3 update | (config) | both lists | Info | n/a | n/a | Closed 13 Dec 2026 (`b70be98`): both files now hold the same seven packages. Seen on Ubuntu before the change as three ignored build scripts |
| DEP-J4 | unzipper 0.12.4 | exceljs > unzipper (prod), through the override | high | a second Zip Slip advisory, fixed in 0.12.5 | unzipper >=0.12.5 | Fixed 13 Dec 2026: override raised to 0.12.5; `tests/node/exceljs-xlsx.test.js` (reads a real workbook, checks the resolved version) passes; `pnpm audit --prod` shows 0 high, 2 moderate (DEP-J1, DEP-J2) |
| BL-02 | tar, minimatch, glob | @electron/rebuild, electron-builder (build only, not shipped) | the other findings of the 54: 1 critical, 42 high, the rest moderate | as on 9 Dec | yes (tar >=8.0.2 etc.) | Open, unchanged; needs owner approval (not in the approved four) |

**Python** (`pip-audit` 2.10.1 from `.venv-dev`; severity from the GitHub advisory records via api.osv.dev):

| Scan | Packages | Result |
|---|---|---|
| `jarvis-voice/requirements.txt` (`-r`, `--no-deps --disable-pip`, all pinned) | 103 | 50 findings in 5 packages (49 distinct advisories) |
| shipped `voice-runtime/venv` (`--path` site-packages) | 106 | the same 50 |
| shipped `computer-runtime/venv` | 49 | none |
| shipped `wake-runtime/venv` | 7 | none |
| `jarvis-computer/requirements.txt` as a file | | not audited as a file: it uses ranges (BL-04), so pip-audit would have to resolve and install it, including gui-agents' 700 MB of dependencies that the setup leaves out on purpose. The installed computer venv, which is what ships, is audited instead |

| ID | Package (installed) | Severity | Advisories | Fixed in | Recommendation |
|---|---|---|---|---|---|
| DEP-P1 | pillow 12.3.0 (voice) | 5 critical, 24 high, 13 moderate (42) | e.g. GHSA-8g5g-8vmr-9782 heap overflow in ImagingJpegDecode, GHSA-5x8w-8jj5-q52h FPX JPEG overflow, GHSA-v9pv-5gc8-w2m6, GHSA-w889-685w-c8fh (Ghostscript), GHSA-332p-7hrc-92wf (TIFF) | 13.0.0 | **Verified fixed 10 Dec 2026** (owner approved): upgraded in `jarvis-voice/requirements.txt` and the voice venv; `pip-audit` on the requirements file and on the voice, computer and wake venvs each report "No known vulnerabilities found"; engine suite `Ran 1280 tests … OK (skipped=13)`. Residual: pipecat-ai 1.12.0 declares `Pillow<13` (the venv is installed with `--no-deps`, so the pin installs). pipecat 1.12.0 calls only `Image.open` and `Image.frombytes`; those, python-pptx's `Image.open` and the engine's own Pillow calls were run on 13.0.0. Not verified: a live voice session with image frames. pipecat-ai 1.18.0 lifts the cap; upgrading it is a separate, larger change. |
| DEP-P2 | certifi 2026.7.22 (voice) | critical | GHSA-6q48-6c7w-9gw2 (bundles emSign roots with compromised intermediate keys) | 2026.10.18 | **Verified fixed 10 Dec 2026** (owner approved): upgraded in `jarvis-voice/requirements.txt` and the voice venv; `pip-audit` on the requirements file and on the voice, computer and wake venvs each report "No known vulnerabilities found"; engine suite `Ran 1280 tests … OK (skipped=13)`. |
| DEP-P3 | pyasn1 0.6.4 (voice) | 4 high (CPU DoS in decoding) | GHSA-2qm8-x737-gmw5, GHSA-fm9c-5rcf-2q5p, GHSA-mm57-4v3p-rchx, GHSA-9m75-vc3g-4x39 | 0.6.5 | **Verified fixed 10 Dec 2026** (owner approved): upgraded in `jarvis-voice/requirements.txt` and the voice venv; `pip-audit` on the requirements file and on the voice, computer and wake venvs each report "No known vulnerabilities found"; engine suite `Ran 1280 tests … OK (skipped=13)`. |
| DEP-P4 | dnspython 2.9.0 (high, GHSA-vvf4-9x63-8xvv, CPU/memory), opentelemetry-api 1.45.1 (moderate, GHSA-mf5v-w3w3-f6cg, traceparent parsing) | 1 high, 1 moderate | | 2.9.2 / 1.45.2 | **Verified fixed 10 Dec 2026** (owner approved): upgraded in `jarvis-voice/requirements.txt` and the voice venv; `pip-audit` on the requirements file and on the voice, computer and wake venvs each report "No known vulnerabilities found"; engine suite `Ran 1280 tests … OK (skipped=13)`. |

Nothing outside the approved four was upgraded.

### Regression after the change

| Check | Result | At 5db8d80 |
|---|---|---|
| `npx tsc -p src/renderer/tsconfig.json` | exit 0 | clean |
| `pnpm ui:test --maxWorkers=2` | 99 files, 1010 passed | 1010 |
| `node --test "tests/node/*.test.js"` | 1158 tests: 1156 pass, 2 skipped, 0 fail (12 new) | 1144 pass |
| engine (`voice-runtime` unittest) | 1280 run, OK, 13 skipped | 1280 OK |
| jarvis-computer | 136 run, OK | 136 |
| `node tools/check-ipc.js` | allowlist 369, handled 382, owed 0, unreachable 13 (no file under `electron/` or the preload was changed here, so this is the state of 07cc44b) | owed 0 |
| `pnpm ui:build` | exit 0 | OK |
| `pnpm dist` | exit 0 | |

## Remediation wave, 19 Dec 2026

Remediation plan P2 "dependencies and packaging" and the CI part of "tests and CI" (`docs/REMEDIATION_PLAN.md`; owner's decisions of 19 Dec: the project stays private, nothing is released or published). Worktree `NEMESIS-remediation` (branch `remediation`, from `edb84bb`), other streams editing other files at the same time. Windows 11 Pro 10.0.26300, Node v26.10.0, pnpm 10.33.2, Python 3.11.16, uv 0.12.19. Test runs and coverage: `docs/TESTING_STRATEGY.md`, section of the same name. Raw command output: the session scratchpad `rem/` folder (not kept in git).

### Scans (19 Dec 2026, 13:3x local time)

| Scan | Command | Real output | Was (10 Dec) |
|---|---|---|---|
| npm, shipped | `pnpm audit --prod` | `No known vulnerabilities found`, exit 0 | 2 moderate (DEP-J1 uuid, DEP-J2 glob under exceljs; exceljs removed 15 Dec) |
| npm, everything | `pnpm audit` | `27 vulnerabilities found`, `Severity: 6 moderate \| 21 high`, exit 1; 577 dependencies scanned | 54 (1 critical, 42 high, 11 moderate) |
| Python, voice list | `.venv-dev` `pip-audit` 2.10.1 `-r jarvis-voice/requirements.txt --no-deps --disable-pip` | 107 packages, `No known vulnerabilities found` | none (after DEP-P1 to P4) |
| Python, shipped venvs | `pip-audit --path <venv>/Lib/site-packages` | voice-runtime 110 packages, computer-runtime 49, wake-runtime 7: each `No known vulnerabilities found` | none |

The 27 npm findings, grouped by advisory (`pnpm audit --json`), are all in build tools that do not ship (BL-02, still Open, needs owner approval to upgrade):

| Package | Version | Path | Advisories | Fixed in |
|---|---|---|---|---|
| tar | 7.5.24 | @electron/rebuild > node-gyp > tar | 21 high, 1 moderate | >=8.0.0 / >=8.0.2 |
| minimatch | 9.0.9, 10.2.6 | electron-builder > app-builder-lib | 2 moderate | >=11.0.1 / >=11.0.8 |
| glob | 7.2.3 | electron-builder > app-builder-lib > @electron/asar | 1 moderate | >=14.0.6 |

The critical tar advisory of 10 Dec is gone (tar 6.2.1 is no longer in the tree). pip-audit warned that a different `VIRTUAL_ENV` (the main checkout's `.venv-dev`) was set in the shell; the runs were repeated with it unset and JSON output, same result, so the package counts above are from the JSON reports.

### DEP-L1: hashed lock files for the Python runtimes

| Field | Record |
|---|---|
| ID, priority | DEP-L1 (plan P2: one dependency source per runtime with a reproducible lock), relates to BL-04 |
| Root cause | `jarvis-voice/requirements.txt` was exact but had no hashes; `jarvis-computer/requirements.txt` uses ranges, so two builds on different days could ship different packages (BL-04) |
| Files | `tools/py-lock.js` (new), `jarvis-voice/requirements.lock.txt`, `jarvis-computer/requirements.lock.txt` (generated), `package.json` script `py:lock` |
| How the locks are made | `node tools/py-lock.js`, with the installed uv 0.12.19: `uv pip compile --generate-hashes --universal --python-version 3.11 --no-header --no-annotate`. Voice: the requirements file with `--no-deps` (it is already the complete list the setup installs with `--no-deps`), so the lock has exactly its 107 names and versions plus the sha256 of every file PyPI has for each. Computer: two resolutions joined, (a) `requirements.txt` with its dependencies, held by a constraint file made from `uv pip freeze` of `computer-runtime/venv` (45 packages, pip/setuptools/wheel left out) so the lock records what ships today, and (b) `requirements-nodeps.txt` (gui-agents 0.3.2) with `--no-deps`; 52 entries, Linux-only (python3-xlib) and macOS-only (pyobjc-core, Quartz, Cocoa, rubicon-objc) lines keep their markers. Install from a lock: `uv pip install --no-deps --require-hashes -r <lock>` |
| Tests | `tests/node/ci-config.test.js`: every entry pinned with a sha256; the voice lock equals `requirements.txt` name for name and version for version; the computer lock covers every requirement and the `--no-deps` packages at their exact version; no dev tool in a lock |
| Real output | Each lock installed into a new scratch venv with `--require-hashes --no-deps`: computer "Installed 46 packages", voice "Installed 107 packages". `uv pip freeze` of each scratch venv is identical to the shipped venv's freeze minus pip, setuptools and wheel (`diff` empty, both runtimes). The setup's import checks pass in both scratch venvs ("voice venv ok", "computer venv ok") |
| Limits | `tools/setup-runtimes.js` (cross-platform stream) does not install from the locks yet: it installs `requirements.txt` (ranges for the computer runtime), so a clean build can still pick newer versions than the lock. Switching it to `--require-hashes -r requirements.lock.txt` is that stream's change. The Linux and macOS lines were resolved, not installed: they are proven only by the CI Arch, Ubuntu and macOS jobs once they run. The wake runtime has no requirements file and so no lock (two packages named in the setup script). A changed `requirements.txt` needs `pnpm py:lock`, then `pnpm sbom` |
| Status | Implemented and tested |

### DEP-S1: software bill of materials (CycloneDX 1.6)

| Field | Record |
|---|---|
| Files | `tools/sbom.js` (new), `docs/sbom/node.cdx.json`, `python-voice.cdx.json`, `python-computer.cdx.json`, `python-wake.cdx.json` (generated), scripts `sbom`, `sbom:check` |
| Generator and its licence | written in this repository; nothing was downloaded. The CycloneDX npm generator reads `npm ls`, which does not understand a pnpm tree, and `cdxgen` is a large download, so the plan's "npx with an exact version" route was not needed. Uses js-yaml (already a dependency) and each runtime's own Python (`-I`, `importlib.metadata`) |
| Sources | Node: `pnpm-lock.yaml`. scope `required` = shipped: the closure of `dependencies` (packed into app.asar, 196) plus the closure of the devDependencies the interface imports, which Vite bundles into `dist/next` (react, react-dom, three, @mediapipe/tasks-vision, @pipecat-ai/client-js, @pipecat-ai/small-webrtc-transport, @fontsource/orbitron; 31 more, an upper bound because Vite drops unused code); `excluded` = build and test tools (349). Property `jarvis:shipped` says which. sha512 from the lock's integrity. Licence from each installed `package.json`. Python: the lock files, licence and dependency edges from the installed venvs; wake runtime from its venv |
| Counts | node 576 components (227 required, 349 excluded; 54 without a licence, all non-Windows optional binaries that are not installed here, 9 of them in the shipped set: `@napi-rs/canvas-*`); python-voice 107 (all with a licence); python-computer 52 (6 macOS/Linux-only entries without a licence because they are not installed here); python-wake 4 |
| Reproducible | no timestamp; the serial number is derived from the content; each file records the sha256 of its source lock (line endings normalised). `node tools/sbom.js --check` (CI node job) fails when a lock changed and the SBOM was not rewritten |
| Validation | all four files validated against the official CycloneDX 1.6 JSON schema (`bom-1.6.schema.json`, `spdx.schema.json`, `jsf-0.82.schema.json` from the CycloneDX/specification repository, tag 1.6, fetched as data into the scratchpad) with ajv 8.20.0 from this tree: `valid` x4; a copy with an invalid `scope` was rejected (check of the check). The schema is not in the repository, so CI checks structure (`tests/node/ci-config.test.js`), not the full schema |
| Licences seen (shipped) | the known risks reappear and are already in `docs/LICENSING_AND_ATTRIBUTION.md`: `mouseinfo` (GPLv3+) and `pymsgbox` (classifier GPLv3+) in the computer runtime (R7), `num2words` and `soxr` LGPL (R8), `web-push`, `certifi`, `tqdm` MPL-2.0 (R14), `jszip` MIT OR GPL-3.0-or-later. Licence strings are kept as the package wrote them unless every part is a known SPDX id ("BSD", "PSF", "Apache 2.0" stay names) |
| Status | Implemented and tested. Regenerated after every lock change in this wave |

### DEP-P1: package build check, development tools out of installers

| Field | Record |
|---|---|
| Files | `tools/check-package.js` (new, script `package:check`), CI job `package`, `tests/node/ci-config.test.js` |
| What it fails on | in `app.asar`: a top-level `node_modules/<name>` that is only a devDependency, or `tests/`, `tools/`, `coverage/`, `.venv-dev/`, `src/`; in `resources/jarvis-voice` and `jarvis-computer`: `requirements-dev.txt`, `.coverage*`, `htmlcov/`; in the three shipped venvs: a coverage or pip-audit package. It reports, without failing, the engine test files that ship (see PKG-01) |
| Tests | synthetic unpacked builds (a real asar header written by the test): a clean one passes; one with vitest, @vitest/coverage-v8, `tests/`, `requirements-dev.txt`, `.coverage` and `pip_audit` in a venv reports all six; engine tests are a note, not a failure |
| Real output | **Not run on a real build.** The only local build folder (`C:\ai-agent\NEMESIS\release\win-unpacked`, another checkout, read only) holds a leftover `voice-runtime` and no `app.asar` ("no app.asar under ...", exit 1). A fresh `electron-builder --dir` was not made: the disk had 13 GB free (95% used) with other streams working on it, and an unpacked build is 1.6 to 2.3 GB. The CI `package` job is the first real run |
| Status | Implemented and tested on fixtures; Verified only after the CI job passes on a real build |

**PKG-01 (finding, for the packaging stream):** `electron-builder.yml` copies `jarvis-voice` and `jarvis-computer` whole apart from `__pycache__`, `requirements-dev.txt`, `.coverage*` and `htmlcov`, so the engine and sidecar test folders (`jarvis-voice/tests` 152 files and `jarvis-computer/tests` 23 files today, bytecode caches not counted) go into the installer. They are not tools and run nothing by themselves, but they are development files. Fix: add `!tests/**` to both filters (owned by the cross-platform/packaging stream), then turn the note in `check-package.js` into a failure. Severity Low.

### Release gates added by this wave

The project stays private (owner, 19 Dec 2026): the gates below are what a release would need, not a plan to release.

| Gate | Status | Evidence |
|---|---|---|
| CI green on GitHub, all eight jobs | NOT_VERIFIED | workflow written and pinned by tests; never run (no push in this wave) |
| Arch and macOS build and unit tests | NOT_VERIFIED | CI jobs `arch`, `macos`; macOS sidecar steps non-blocking until a first green run (M01) |
| Electron smoke run in CI | NOT_VERIFIED | CI job `smoke` (`tools/ci-smoke.js`) |
| Package contains no development tools | TESTED on fixtures | `tools/check-package.js`; real build in CI job `package` |
| Python runtimes reproducible from a hashed lock | TESTED | DEP-L1 above; the setup script still installs from ranges (needs the cross-platform stream) |
| SBOM for what ships | TESTED | DEP-S1 above |
| No known vulnerability in shipped dependencies | TESTED (19 Dec scans) | npm production 0, Python 0; build tools 27 findings (BL-02, owner approval needed to upgrade) |
| Licences cleared for distribution | BLOCKED | `docs/LICENSING_AND_ATTRIBUTION.md` (S06, R1 to R14, LIC items); owner's decision 19 Dec: stay private |
| Code signing, clean-machine install | BLOCKED / NOT_VERIFIED | unchanged (rows at the top of this file) |
