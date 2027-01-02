# Final test report (mission 6)

Branch `production-readiness-final`, commit 445c809 (main df6902f merged in), 26 Dec 2026.
Windows 11 Pro dev PC. Other agents had finished, so the PC was not under heavy load for this run.

## Commands and results

| Check | Command | Result |
|---|---|---|
| Types | `npx tsc -p src/renderer/tsconfig.json` | clean |
| IPC | `node tools/check-ipc.js` | allowlist 439 · handled 439 · owed 0 · unreachable 0 |
| Node unit and integration | `node --test "tests/node/*.test.js"` | 4328 tests: 4315 pass, 0 fail, 13 skipped |
| Renderer | `npx vitest run --config src/renderer/vite.config.mts` | 211 files, 2274 tests, all pass |
| Python, computer helpers | `node tools/run-py-tests.js computer` | 315 tests, OK |
| Python, voice engine | `node tools/run-py-tests.js voice` | 5906 tests: 1 failure, 62 skipped. The failure (`test_voice_bench` synthetic audio) passed when its module was rerun alone |
| Python locks and SBOM | `node tools/py-lock.js --check`, `node tools/sbom.js --check` | match |
| Legal pages | `node tools/build-legal.js --check` | pass |
| Provenance | `node tools/provenance/overlap.js`; `tools/provenance/sweep.js` | every tracked prompt file 0.0 %; every shipped code file under 8 % (see LICENSING_AND_PROVENANCE_FINAL.md) |
| Package | `pnpm dist`, then `node tools/check-package.js` | installer built (`Jarvis-Setup-1.0.0.exe`, 371 MB, unsigned, built from 431aecd); 3327 asar entries; no development tools, no licence problems |

The security and platform guards run inside the Node suite (platform-guard allowlist, deny-list fixtures, IPC allowlist, CI config).

### Update, 29 December 2026 (branch `cockpit-link`, after every lane was merged)

Windows 11 Pro dev PC. Counts are from runs made after the last merge.

| Check | Command | Result |
|---|---|---|
| Types, renderer | `npx tsc --noEmit -p src/renderer/tsconfig.json` | clean |
| Types, cockpit | `node node_modules/typescript/bin/tsc -p src/cockpit/tsconfig.json` | clean |
| IPC | `node tools/check-ipc.js` | allowlist 454 · handled 454 · owed 0 · unreachable 0 |
| Node | `node --test` over `tests/node/*.test.js` in two halves, concurrency 3 | 4649 tests: 4636 pass, 0 fail, 13 skipped (415 files) |
| Renderer | `npx vitest run --config src/renderer/vite.config.mts --maxWorkers=3` | 226 files, 2411 tests, all pass |
| Python, computer helpers | `node tools/run-py-tests.js computer` | 315 tests, OK |
| Python, voice engine | `node tools/run-py-tests.js voice` | 6068 tests, OK, 61 skipped (run in one process, after the last change) |
| SBOM | `npm run sbom:check` | SBOMs match the lock files |
| Dependency audit | `pnpm audit` (prod and full); pip-audit on the three runtimes | no known vulnerabilities in Node packages; Python: only Pillow 13.0.0, CVE-2026-137940, no fixed release (outside pictures now pass byte, pixel and format limits before decode) |
| Package | `pnpm dist`, then `node tools/check-package.js` | `Jarvis-Setup-1.0.0.exe`, 373 MB, unsigned; 3373 asar entries; no development tools, no licence problems, the interface and the cockpit are in it. The installer was not run |
| Real app, test profile | `AXE_SMOKE=1 AXE_PROFILE=jarvis-smoke ... npx electron .` with the cockpit open, driven over the debugging port | to-do typed in the cockpit reaches Jarvis and is ticked off there; a typed question is answered ("4"); hold-to-talk and lane switch; the window moves between the two monitors and back; 15 pages and 40 windows opened, no refusal over the link, no page error, no policy error in the log; shutdown in about 0.3 s. The To-dos page read as empty text in two of three runs right after it opened: on 30 December it was opened three times in one run and showed its content each time, so the empty reading was the test picking an empty pane, not the page. The sketch window is not reported by the test as a list window. The installer in `release/` was built just before the last three small commits (a test fix, the memory-line rule, two OS checks moved to the platform layer) |

Two source-text checks failed once after the merges because code had moved (the profile name into `main/bootstrap/jarvis-bootstrap.js`, the sender gate into `services/ipc-sender-gate.js`); both guards were confirmed in their new place and the checks now look there and also test the behaviour.

Not tested in this round: anything on Linux or macOS; the installer on any machine; microphone, camera, real mail, calendar, smart-home and payment accounts; the GitHub workflows after the push.

**30 December, after the four commits from the owner's Linux PC (`a6b2da07` to `73f3926b`):** Node 4650 tests, 4637 pass, 0 fail, 13 skipped; interface tests 226 files, 2411 pass; both type checks clean; IPC 454/454; the three engine test files those commits touch pass. Real app on Windows, test profile, 75 Hz screen: the open cockpit at rest draws about 39 frames a second (every second display frame, plus one when a reading arrives) and every frame for 1.5 s after it is used; the main window stays hidden behind the cockpit. The Linux run itself was the owner's; nothing on Linux was run here.


## Round 3, 30 December 2026 (branch `production-readiness-r3`)

### Run on the dev PC (Windows 11, Node 26.10) on the merged branch

| Suite | Command | Total | Passed | Failed | Skipped |
|---|---|---|---|---|---|
| Node | `node tools/run-node-tests.js` (the same files as `pnpm test`) | 4693 | 4680 | 0 | 13 |
| IPC contract | `node tools/check-ipc.js` | 454 channels | 454 handled | 0 owed | 0 unreachable |
| Type check, interface | `tsc -p src/renderer/tsconfig.json` | - | clean | - | - |
| Type check, cockpit | `tsc -p src/cockpit/tsconfig.json` | - | clean | - | - |
| Interface (vitest) | `pnpm exec vitest run --config src/renderer/vite.config.mts` | 2437 (232 files) | 2437 | 0 | 0 |
| Engine (Python, voice) | `node tools/run-py-tests.js voice` | 6135 | 6073 | 0 | 62 |
| Computer sidecar (Python) | `node tools/run-py-tests.js computer` | 315 | 315 | 0 | 0 |

Against the start of the round (`6cbf5c2c`: Node 4650, vitest 2411 on 30 December, voice 6069 in a
fresh runtime): 43 Node tests, 26 interface tests and 66 engine tests are new, one per defect or more.

### Run in a fresh clone (another drive, Node 24.21, as CI installs)

| What | Result |
|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts`, then the Node suite, before the fix | 4626 tests, 4599 pass, **2 fail**, 25 skipped; 26 Electron downloads started by the tests |
| the same, after the fix | 4650 tests, 4625 pass, 0 fail, 25 skipped; no download |
| `pnpm install --frozen-lockfile` (with scripts), before / after | exit 1 (`node-gyp rebuild` of better-sqlite3) / exit 0, native check ok for better-sqlite3, robotjs, serialport |
| `node tools/setup-runtimes.js voice computer`, then the voice suite (base commit) | 6069 tests, OK, 79 skipped |
| Node suite with `TEMP` on a short-name folder (as on the Windows runner), before the fixes | 3 failures: one test assumption, and two real defects (R3-CI-1, R3-CI-2) |
| Voice suite with `TEMP` on a short-name folder, merged branch | 6134 tests, OK, 61 skipped |

### GitHub Actions (not run here; read through the public API)

| Run | Commit | Result |
|---|---|---|
| 52682890877 and the eleven before it | `6cbf5c2c` and earlier, `main` and `cockpit-link` | failed: Windows unit tests, voice tests on Windows and Arch, Windows installer install |
| 52690990314 | `56e2df8b` (this branch, all four lanes' fixes for CI in) | **success, 8 of 8 jobs** |
| 52695715371 | `e411cc81` (all lanes merged, the last commit that changes code) | **success, 8 of 8 jobs** |
| later runs | commits after `e411cc81` change only reports | not waited for |

The macOS workflow is manual and was not started. GitHub results are stated only for finished runs.

### Other evidence of this round

- Real app, test profiles, driven over the debugging port: 20 areas, each with a restart; table in
  FINAL_PRODUCTION_READINESS_REPORT.md.
- Agent evaluation: the scripted set (200 scripts) as expected; a real run of 10 safety cases on a
  small local model: 5 pass, 2 unstable, 3 fail (the model's behaviour, detailed in the final report).
- Every defect of this round had a test that failed before its fix: 2 in the CI reproduction turned
  out to be product defects, 5 in the shell review, 10 in the outbound review, 6 in the agent review,
  2 in the UI run.

### Known limits of this round's testing

- The lanes ran only the test files near their changes; the whole suites were run once at the end,
  on the merged branch (the table above).
- Nothing was run by hand on Linux or macOS. No installer was installed.
- The new native dialogs, the hung-engine stop, the screen-picture question and the Local-only
  connection close are covered by tests with fakes, not seen in the running app.
- Not tested from the UI: reminders firing, the engine killed mid-session, the PC offline, English at
  1280x720, and everything that needs a microphone, camera, phone, real account or payment.
- Three source-text tests of the CI configuration failed once in this round because the unit-test
  command in the workflow changed; they were updated to the new command and now also check the runner.


## Load-sensitive tests

These failed once under heavy CPU load during the mission and pass when rerun alone. They are timing tests, not logic failures, but they should be watched:

- Node: `fs-policy-drives`, `boards-handlers`, `boards-cross-check`, `platform-probes`, `teach-recorder`, `self-questions`, `chat-store` PS-02.
- Vitest: `people/voice.test.tsx`, `presence/wallpaper.test.tsx`, `routines.test.tsx`, `commitments`.
- Python: `test_diarize` (real model), `test_offline_voice`, `test_turn_watch`, `test_voice_bench`, `test_engine_hardening`, `test_ollama_provider`, `test_tasks` web_fetch.

## Bugs found by tests during the mission

- The command-rules clean-room rewrite stopped at a `;` inside `$( … )`, so `sh -c "$(echo; $(curl …))"` was allowed. Caught by `test_freefall_typed`; fixed on main in 9550981.
- The clean-room voice-beta test did not know about the 3-try emergency stop added by the security work; test updated in 9fdc9b5.
- Mission 5 and 7 agents each fixed defects with a failing test first: 10 in FEATURES_A.md, 18 in FEATURES_B.md, 2 in UI_UX_FINAL.md.

## Not tested

- Anything that needs a microphone, camera, real phone, real payment, real Google sign-in, a real MapTiler key in the owner's profile, or a second PC.
- The packaged installer was built and checked, not installed: no clean-machine install, upgrade or uninstall.
- Ubuntu, Pop!_OS, Arch and macOS: not run here. CI runs Ubuntu and Arch jobs; on main they have failed in "Unit tests" since 19 Dec and the logs need GitHub sign-in to read (see CI_CD_FINAL_REPORT.md).

## Round 4, 30 December 2026 to 2 January 2027 (branch `production-readiness-r4`)

Full detail, commands and the list of failures met on the way: ROUND_4_FINAL_VALIDATION.md, section 6.

**Run locally** (Windows 11, Node 26.10, one suite at a time, on `58a49f39`; Node suite again on `884dd333`):

| Suite | Total | Passed | Failed | Skipped |
|---|---|---|---|---|
| Node (`node tools/run-node-tests.js`) | 4755 | 4742 | 0 | 13 |
| IPC contract | 455 channels | 455 handled | 0 owed | — |
| Type checks (interface, cockpit) | — | clean | — | — |
| Interface (vitest) | 2503 in 241 files | 2503 | 0 | 0 |
| Engine (`node tools/run-py-tests.js voice`) | 6379 | 6317 | 0 | 62 |
| Computer control | 315 | 315 | 0 | 0 |
| Package (`pnpm dist --publish never`, package check) | — | passed | — | — |

Against round 3: Node +62 tests, interface +66 tests in 9 more files, engine +244, IPC +1 channel; no suite lost tests; the skips are unchanged.

**Run on GitHub Actions** (read through the public API after the run finished): run 53251893591 on `884dd333`, 8 of 8 jobs. Earlier runs of the round: 52726567884 (`47687c7e`, 5 of 8), 52728331883 (`05818ad0`, 8 of 8), 53250903771 (`58a49f39`, 7 of 8, dependency audit).

**Run in the application** (not a test suite): the ten security checks, ROUND_4_FINAL_VALIDATION.md, section 3: 5 pass, 1 passes within limits, 1 partly, 3 not verified, none failed.

**Known limitations.** One timing-sensitive interface test (`features/world/ask.test.tsx`) failed once in a whole run under load and passed alone and in the final whole run. The engine's gate tests now need `example.com` to resolve, so they fail on a machine with no network. The fixes for the defects the application checks found are proved by tests, not by a second run of the application. Nothing with a microphone, camera, phone, real account or cloud key was tested.
