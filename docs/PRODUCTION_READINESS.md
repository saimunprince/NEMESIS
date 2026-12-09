# Production Readiness

Release gates from the master brief (phase 19), with the evidence for each one. Anything not proven is marked BLOCKED or NOT_VERIFIED.

The gate evidence below was recorded on 2 December 2026 unless a row says otherwise; the test row and the notes marked "8 Dec" were updated on 8 December 2026. Test counts are kept in one place only: `docs/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state".

| Gate | Status | Evidence |
|---|---|---|
| Unit tests green | TESTED (8 Dec 2026) | all five suites pass (Node, Python engine, computer sidecar, new UI, IPC contract). Counts, date and commit: `docs/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state" |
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

## Before a public release

1. Rebuild the installer from the current code (the one on disk is from 3 Dec 2026), smoke-test the packaged app, then a clean-machine install test.
2. A code-signing certificate.
3. A voice session on a real microphone on Electron 45 (key store already on the async `safeStorage` API).
4. Test device revoke and the task card on a phone (SQL applied and page redeployed on 2 Dec 2026).
5. Licensing and the release blockers listed under Milestone A in `docs/MASTER_IMPLEMENTATION_STATUS.md`. (The earlier item "rebuild so the runtime includes pypdf" is done: `release/win-unpacked/resources/voice-runtime` contains pypdf.)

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
| BL-01 | `package.json` dependency `exceljs` ^4.4.0; used in `electron/main/ipc/system-handlers.js` 537-544 (`workbook.xlsx.load(buffer)`) | Medium (advisory: high) | exceljs 4.4.0 pins unzipper 0.10.14 | the app reads `.xlsx` files the user picks with exceljs; the Zip Slip bug is in extracting to disk, and this path loads into memory, so exploitability is Not verified | pnpm `overrides` for unzipper >=0.12.4 (and uuid >=11.1.1), or a newer exceljs; needs owner approval (dependency change) | `pnpm audit --prod` shows 0 high; `.xlsx` reader test still passes | Open |
| BL-02 | `package.json` devDependencies `@electron/rebuild` ^3.7.1, `electron-builder` ^26.18.0 | Medium | old node-tar 6.2.1 / 7.5.24 inside build tools | build machine only: a hostile tarball during rebuild/packaging; end users not affected | upgrade the build tools or override tar >=8.0.2; needs owner approval | `pnpm audit` shows no critical/high in tar | Open |
| BL-03 | same as BL-01 (glob, uuid moderates in prod) | Low | transitive via exceljs | no known reachable path | same fix as BL-01 | `pnpm audit --prod` shows 0 | Open |
| BL-04 | `jarvis-computer/requirements.txt` 7-22; `tools/setup-runtimes.js` 100-106 | Medium | the computer runtime uses `>=` ranges, and the setup script keeps its own copy of the list instead of reading the file | two builds on different days get different packages (this run got e.g. regex 2026.12.8, truststore 0.10.5, typing-inspection 0.4.5 vs 0.10.4/0.4.4 in the voice venv); a bad upstream release can break screen control in a new installer | pin exact versions (like `jarvis-voice/requirements.txt`) and have the script install from the file | two clean setups produce identical `pip freeze` | Open |
| BL-05 | `src/renderer/vite.config.mts`; `package.json` devDependencies | Medium | `@vitest/coverage-v8` is not installed (only listed as an optional peer in `pnpm-lock.yaml` 3053-3074) | 315 renderer files (48,696 lines) have no coverage measurement | add `@vitest/coverage-v8` 5.1.2 as a dev dependency: **needs owner approval** | `pnpm ui:test --coverage` reports numbers | Blocked (approval) |
| BL-06 | Python venvs | Low | coverage.py and pip-audit are not in any venv | Python coverage only via stdlib `trace` (no branch data); Python deps are not vulnerability-scanned | add coverage.py and pip-audit as dev-only tools outside the shipped venvs: **needs owner approval** | coverage report with branches; pip-audit run on both requirement files | Blocked (approval) |
| BL-07 | `electron/main.js` (1808 lines), `electron/preload.js` (2304), `electron/services/world-feed.js`, `file-memory/*`, `visual-memory/*`, `push-to-talk*.js`, `facelock-*.js` | Medium | 32 of 167 tracked `electron/**/*.js` files (11,383 lines) are never loaded by any Node test | the app's entry point, the preload bridge, file memory and Face Lock have no unit coverage; regressions there show only in smoke runs | add tests that load these modules with stubs, starting with preload channel exposure and file-memory store/migrate | each file appears in the Node coverage report | Open |
| BL-08 | `tests/node` (verifyModel test), 11 engine tests | Low | tests skip when the gitignored offline and wake models are absent | the counts in the status doc depend on the machine (see TESTING_STRATEGY) | report skipped counts with their reasons, or fetch models in CI | the same commit gives the same counts on a clean checkout and the dev tree, or the difference is listed | Open |
| BL-09 | `.github/workflows/ci.yml` 27, 59, 78; `package.json` (no `engines` or `packageManager`) | Low | CI runs Node 24, this machine Node 26.10.0; versions not pinned in the repo | a result on one may not hold on the other | add `engines.node` and `packageManager: pnpm@10.33.2`, and pick one Node major | CI and local use the same Node major | Open |
| BL-10 | `electron-builder.yml` (no signing config) | Info | no certificate (known, gate "Code signing") | SmartScreen warning; 124 unsigned executables in this build | as above | signed installer | Open (known) |
| BL-11 | `src/renderer/vite.config.mts` 32 | Info | one 1.83 MB main chunk | slower first paint | split heavy pages with dynamic import | no chunk over the limit | Open |
| BL-12 | `package.json` 31-38 (`onlyBuiltDependencies`) | Info | pnpm skips install scripts of @google/genai, better-sqlite3, protobufjs | none seen: `check-native` reports better-sqlite3 ok and all suites pass | keep, or list them explicitly as allowed/denied so the warning is a decision | install log has no unexplained warning | Verified no impact (this run) |

Counts: Critical 0, High 0, Medium 5 (BL-01, BL-02, BL-04, BL-05, BL-07), Low 4 (BL-03, BL-06, BL-08, BL-09), Info 3 (BL-10, BL-11, BL-12).
