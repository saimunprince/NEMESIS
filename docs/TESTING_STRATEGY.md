# Testing Strategy

How Jarvis is tested today, and what each layer can and cannot prove.

## Layers

Test counts are kept in one place only: `docs/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state" (with the date and commit of the run). This file says what each layer covers, not how many tests it has.

`pnpm ui:test` can time out starting workers when other suites run at the same time; run it alone, with `--maxWorkers=2` if the PC is busy. The Python engine suite makes no outside network call by default; its two live Ollama tests run only when `JARVIS_OLLAMA_URL` names a server that answers.

| Layer | Command | What it covers | Result |
|---|---|---|---|
| New UI tests | `pnpm ui:test` (Vitest + Testing Library, jsdom) + `npx tsc -p src/renderer/tsconfig.json` | Own React renderer in `src/renderer`: chat state machine, IPC client, voice session, tool bridge, Settings, Memory, Skills, Character, Visual Hub, World, Notes/To-dos, chat persistence, first-run setup, Face Lock, panels | see the status doc |
| Node unit tests | `pnpm test` (`node --test tests/node/`) | Electron main services: URL/path guards, command policy (Windows + Linux rules), key store, bridge, engine auth (token stays in main), diagnostics export redaction, security log, supervisor, memory (migrations to v4, provenance, fact validity, entities; SQLite through a `node:sqlite` test stand-in), skills manifest and save confirmation, skill-dev CLI, phone server/push/devices, notify centre, cron, clipboard (Electron 45 async API), Electron 45 API guard, status-panel helpers, app-drawn chat pieces (turn card, Face Lock screen) | see the status doc |
| Python engine tests | `pnpm test:py` (`node tools/run-py-tests.js voice`) | Voice engine: safety policy (93 reviewed bypass strings + POSIX rules), approval, undo, research, safe fetch, tasks, brain ladder, provider health, usage, audit, capabilities, config, lean mode, skill permissions (incl. `none`), offline voice and Whisper token decoding, voice-bench scoring | see the status doc |
| Computer sidecar tests | `pnpm test:computer` (`node tools/run-py-tests.js computer`) | Planner action allow-list, stale-screen check, no-progress stop, emergency stop between every input, UIA element actions (incl. focus check while typing), benchmark bookkeeping | see the status doc |
| IPC contract | `node tools/check-ipc.js` | Every preload-allowlisted channel has a handler and vice versa | see the status doc |
| Memory benchmark | `node --test tests/node/memory-bench.test.js` (part of the Node suite) | Recall on a fixed fixture: current fact beats a replaced one, guesses never shown as facts, past facts marked, entity-linked memories first, no false FOUND | included in the Node count |
| Skill developer kit | `node tools/skill-dev/index.js validate <folder>` (also `inspect`, `test`); tests in `tests/node/skill-dev.test.js` | Skill files and examples validate; the CLI's permission map matches the engine's (`skill_perms.py`) | included in the Node count |
| Screen-control benchmark | `computer-runtime\venv\Scripts\python.exe jarvis-computer\bench\run.py --runs 3` | 7 real scenarios on Notepad, Calculator and a test password box through the real UIA layer, scripted planner (no model). Needs the PC left alone | last run 3 Dec 2026: 6 of 7 scenarios run once, `calc_moved` not run, 3-run pass not done (`docs/COMPUTER_BENCHMARK.md`) |
| Voice benchmark | `tools/voice-bench/run.py` (dataset, TTS audio maker, record-your-own mode) | Offline Whisper base vs small on Bangla / English / Banglish: WER, CER, roman CER, language ID, speed | full run on TTS-made audio on 7 Dec 2026 (61 lines, 4 audio variants); the owner's own recordings not run (`docs/VOICE_BENCHMARK.md`) |
| Smoke runs | `AXE_SMOKE=1 AXE_PROFILE=jarvis-smoke npx electron .` with `AXE_SMOKE_STEPS` (scripted page JS + screenshots), `AXE_SMOKE_VOICE=1`, `AXE_SMOKE_TASK=<text>`; Awareness stays off unless `AXE_SMOKE_AWARENESS=1`. Export the variables first: `env VAR=... electron.exe .` made Electron exit at once | Boots the real app in a separate profile, runs page scripts, takes screenshots to `%APPDATA%/<profile name>/logs/`, can start the engine and run a real brain turn | used for every UI and security change |

Python tests run with `JARVIS_DATA_DIR` pointed at a temp folder (`jarvis-voice/tests/__init__.py`), so they never write into the user's `Documents/Jarvis Data`. Linux-only Python tests are skipped on Windows (most of the skipped count).

All of it in one go: `pnpm test:all` plus `pnpm ui:test` and the typecheck. `test:all` runs Node, IPC, the engine and the sidecar only; it skips the UI suite and the typecheck (checked in `package.json` on 19 Dec 2026; REMEDIATION_PLAN T01 owns the fix), so a green `test:all` alone says nothing about the UI. CI: `.github/workflows/ci.yml` runs Node tests, IPC contract, new UI typecheck / tests / build, Python tests on Windows, a Linux job (Node, IPC, Python), and a gitleaks secret scan on every pull request and push to main.

## Rules

1. A change is TESTED when its unit tests pass, VERIFIED only after it was seen working in the running app (smoke run or the owner's own use). Hardware (microphone, camera, Face Lock, gestures, a real phone) is never VERIFIED without a device.
2. Security fixes get a test with the attack input (the reviewed bypass strings, the `127.0.0.1:port@evil.com` URL, `%2e%2e` traversal, etc.) and a test that normal use still works.
3. After every batch: all five suites + one smoke boot. UI work also needs a screenshot.
4. Tests that touch the user's data must use a temp folder.
5. Benchmarks report what was really run. A scenario that was not run says NOT RUN, never a guess.

## Known gaps

- The classic renderer is a prebuilt bundle with no unit tests; it is checked through smoke screenshots. The new UI has Vitest tests.
- Live Supabase paths (push broadcast to the phone, device revoke) and real SDK background tasks are NOT_VERIFIED.
- Screen-control benchmark: no model in the loop, so only the execution layer is measured; the focus check added after the first runs has not been re-run live.
- Voice benchmark: TTS-made audio only (clean, slower, faster, with noise); the owner's own Bangla recordings are the result to trust and are not done.
- Linux: only the owner's Ubuntu 26.04 (GNOME, Wayland) PC; no Linux installer.
- PDF sources: text extraction checked on a small real PDF; large real-world PDFs not yet tried.
- The installer is built locally and has not been rebuilt since 3 Dec 2026; a clean-machine install test has not been done.
- Whether CI passes on GitHub was not checked (see `docs/OPEN_QUESTIONS.md`).

## Consolidation audit, 9 Dec 2026, commit acd6f94

Every suite below ran against the same clean checkout of acd6f94 (a separate `git worktree`, fresh `pnpm install --frozen-lockfile`, fresh venvs from the requirements files). Toolchain, install, build and dependency-scan results, plus findings BL-01 to BL-12, are in `docs/PRODUCTION_READINESS.md`, section of the same name. Windows 11 Pro 10.0.26300, Node v26.10.0, pnpm 10.33.2, Python 3.11.16.

### Results on the clean checkout

| Check | Command | Time | Result | Lead's number |
|---|---|---|---|---|
| Typecheck | `npx tsc -p src/renderer/tsconfig.json` | 16 s | exit 0, no errors | clean |
| UI tests | `pnpm ui:test --maxWorkers=2` | 120 s / 151 s / 106 s (3 runs) | 1010 passed, 99 files, each run | 1010 (99 files) |
| Node tests | `node --test "tests/node/*.test.js"` | 16 s / 16 s / 15 s | 1144 tests: 1141 pass, 3 skipped, 0 fail, each run | 1142 pass / 2 skipped |
| Engine tests | `voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice` | 84 s | 1249 run, OK, 23 skipped | 1249 OK / 13 skipped |
| jarvis-computer tests | `cd jarvis-computer && ../computer-runtime/venv/Scripts/python.exe -m unittest discover -s tests` | 18 s | 136 run, OK | 136 OK |
| IPC contract | `node tools/check-ipc.js` | 3 s | allowlist 382, handled 382, owed 0, unreachable 0 | 382/382 |
| UI build | `pnpm ui:build` | 7 s | exit 0 (chunk-size warning) | OK |

**Why the counts differ (explained, machine-dependent):**
- Node, 1 extra skip: `verifyModel: the installed models match the pinned hashes` skips with "models not installed". The offline models are not in git, so a clean checkout lacks them. The other 2 skips ("POSIX folders") are the same as the lead's.
- Engine, 23 skips instead of 13: on the clean checkout, 11 tests skip because the offline speech and wake-word models are missing ("offline models or sherpa-onnx not installed" 4, "offline speech models are not installed" 1, "wake word model not installed" 2, "wake word model or sherpa-onnx missing" 4). On the dev tree (run the same day, same command), those 11 run and one other test skips instead ("model test_wavs trimmed"). The other 12 skips are the same on both: Linux launcher 3, POSIX folders 5, wording for Linux and macOS 1, symlinks not allowed 1, live Ollama 2. 23 = 12 + 11, and 13 = 12 + 1.
- No test failed anywhere.

### Flaky tests

UI suite 3 runs at `--maxWorkers=2` plus 1 run at default workers while the Node and engine suites ran at the same time (50 s, all 1010 passed; Node 1141/3 and engine OK/23 also passed in parallel). Node suite 3 runs. Per-test status compared from the Vitest JSON reports: **0 unstable tests**. The known candidate `features/presence/wallpaper.test.tsx` passed all 13 of its tests in all 4 runs; its slowest test ("says it is ready once, after the scene is up") took 322 / 338 / 314 ms, far below the timeout. One wallpaper test varied 4 / 39 / 2 ms ("reads the PC's clock") but passed. Slowest UI test: `features/signin/signin.test.tsx` "after signing in the first-run setup comes next" at up to 3.1 s, the closest to a timeout and the first to watch. Run time alone varied 106-151 s for the same command, so UI time is load-dependent. Flakiness under heavier load than this was not reproduced.

### Coverage

| Area | Tool | Line | Branch | Notes |
|---|---|---|---|---|
| UI (`src/renderer`, 315 files, 48,696 lines) | none | Blocked | Blocked | `@vitest/coverage-v8` not installed; needs owner approval (BL-05) |
| Node: files loaded by `tests/node` (146 files, 47,580 lines counted) | `node --test --experimental-test-coverage` (built in), tests and node_modules excluded | 78.8% | 77.3% | functions 73.3% |
| Node: all of `electron/**/*.js` | same | lower than above | | 32 of 167 files (11,383 lines) are never loaded and are not in the 78.8% (BL-07) |
| Engine (`jarvis-voice`, 73 files, 22,723 executable lines) | stdlib `python -m trace --count --summary` (coverage.py not installed) | ~71.8% | not available | trace counts executed lines, no branches; 163 s vs 84 s untraced |
| jarvis-computer (10 files loaded, 4,066 executable lines) | stdlib `trace` | ~57.4% | not available | never imported by tests: `bench/run.py`, `bench/scenarios.py`, `bench/password_window.py`, `linux_windows.py`, `portal_screenshot.py` |

Node areas under 50% line coverage (files loaded by tests): media-finder 26.1%, voice-runtime (the Electron launcher `electron/services/voice-runtime.js`) 37.9%, awareness-manager 39.4%, web-search 40.0%, awareness-timeline 43.4%, computer-manager 45.1%, shell-runner 45.4%, visual-page-capture 45.6%, platform-utils 48.5%, media-browser 49.6%. The rest of `electron/services` is mostly 80-100%. Areas: `electron/main/ipc` 79.8% / 81.6% branch, `electron/services/memory` 81.6% / 74.9%, `electron/services/mail-calendar` 96.2% / 77.4%, `tools` 89.4% / 82.5%.

**20 largest source files with the lowest coverage** (the 60 largest non-test files in electron, jarvis-voice and jarvis-computer, sorted by line coverage; UI not measurable):

| # | File | Lines | Line coverage | Measured by |
|---|---|---|---|---|
| 1 | `electron/preload.js` | 2304 | 0.0% | Node, never loaded |
| 2 | `electron/main.js` | 1808 | 0.0% | Node, never loaded |
| 3 | `electron/services/world-feed.js` | 999 | 0.0% | Node, never loaded |
| 4 | `electron/services/file-memory/store.js` | 902 | 0.0% | Node, never loaded |
| 5 | `electron/services/file-memory/migrate.js` | 503 | 0.0% | Node, never loaded |
| 6 | `electron/services/push-to-talk.js` | 486 | 0.0% | Node, never loaded |
| 7 | `jarvis-voice/jarvis_voice/soul.py` | 558 | 25% | stdlib trace |
| 8 | `electron/services/media-finder.js` | 717 | 26.1% | Node |
| 9 | `jarvis-voice/jarvis_voice/agent_service.py` | 575 | 28% | stdlib trace |
| 10 | `jarvis-voice/jarvis_voice/ears.py` | 1049 | 29% | stdlib trace |
| 11 | `jarvis-voice/jarvis_voice/clip_ears.py` | 485 | 34% | stdlib trace |
| 12 | `jarvis-voice/server.py` | 881 | 35% | stdlib trace |
| 13 | `jarvis-computer/runner.py` | 1445 | 36% | stdlib trace |
| 14 | `electron/services/awareness-manager.js` | 684 | 39.4% | Node |
| 15 | `electron/services/memory/recall-agent.js` | 505 | 42.5% | Node |
| 16 | `jarvis-voice/jarvis_voice/work.py` | 558 | 43% | stdlib trace |
| 17 | `jarvis-voice/jarvis_voice/pipeline.py` | 1123 | 44% | stdlib trace |
| 18 | `electron/main/ipc/system-handlers.js` | 779 | 44.9% | Node |
| 19 | `electron/services/computer-manager.js` | 1064 | 45.1% | Node |
| 20 | `jarvis-computer/overlay_hud.py` | 1561 | 47% | stdlib trace |

Also low among large files: `electron/services/desktop-presence.js` 50.8%, `desktop-manager.js` 51.2%, `voice-beta-manager.js` (3074 lines) 70.5%, `jarvis-voice/jarvis_voice/agent.py` (3779 lines) 73%. The prebuilt classic bundle (`dist/jv-home.js` 45.5%, `dist/jv-polish.js` 51.2%) is left out of the table because it is not hand-written source.

## Coverage tools, 10 Dec 2026

Approved by the owner on 9 Dec 2026 (BL-05, BL-06 in `docs/PRODUCTION_READINESS.md`). All of it is development-only: nothing below is in the installer (proof in `docs/PRODUCTION_READINESS.md`, "Dependency upgrade, 10 Dec 2026", and `tests/node/dev-deps-excluded.test.js`). Output goes to `coverage/` (gitignored).

### How to run

| What | Command | Output |
|---|---|---|
| UI coverage | `pnpm ui:coverage` (add `--maxWorkers=2` on a busy PC) | `@vitest/coverage-v8` 5.1.2 (same version as vitest), config in `src/renderer/vite.config.mts` `test.coverage`: provider v8, every `.ts`/`.tsx` under `src/renderer` counts (tests, `test/`, `*.d.ts` excluded), reporters text-summary (console), json-summary and html in `coverage/ui/`. `pnpm ui:test` stays without coverage |
| Python dev tools, once | `pnpm py:dev-setup` | `.venv-dev/` with `coverage==7.18.0` and `pip-audit==2.10.1` from `jarvis-voice/requirements-dev.txt` and `jarvis-computer/requirements-dev.txt`, plus coverage.py alone in `.venv-dev/coverage-lib/`. Needs `uv`. Never install the -dev files into `voice-runtime/`, `computer-runtime/` or `wake-runtime/`: those venvs ship |
| Python coverage | `pnpm py:coverage` (or `node tools/dev-tools.js py-coverage voice` / `computer`) | each suite runs with its runtime's own interpreter (the packages that ship) and only coverage.py added on `PYTHONPATH`; branch coverage; `--source` the engine folder, tests (and `jarvis-computer/bench`) left out. HTML in `coverage/py-voice/` and `coverage/py-computer/`, also `coverage.json` and a console table. Exits non-zero if a suite fails |
| Dependency scans | `pnpm audit:deps` | `pnpm audit --prod`, `pnpm audit`, pip-audit on `jarvis-voice/requirements.txt` and on the three runtime venvs (`--path` site-packages). Exits non-zero when anything is found |

### First numbers (10 Dec 2026, main tree at 07cc44b plus the dependency change, not committed)

| Area | Tool | Lines | Branches | Other | Run |
|---|---|---|---|---|---|
| UI (`src/renderer`, 315 files) | `pnpm ui:coverage` | 81.75% (11,344 / 13,876) | 72.71% (11,170 / 15,361) | statements 78.72%, functions 80.30%; 3 files at 0% | 116 s, 99 files / 1010 tests passed |
| Engine (`jarvis-voice`) | `pnpm py:coverage` | 71.2% (14,551 / 20,447 statements) | 62.5% (4,293 / 6,866) | combined 69% | 1280 tests OK, 13 skipped |
| jarvis-computer | `pnpm py:coverage` | 51.2% (1,872 / 3,656) | 37.5% (392 / 1,046) | combined 48% | 136 tests OK |

The 9 Dec numbers for Python (~71.8% and ~57.4%) came from the stdlib `trace` module, which counts differently (no branches, executable lines by its own rules, only files the tests loaded), so they are not directly comparable. This run counts every file under the folder (minus tests and bench), including ones no test imports.

Largest UI files with the lowest line coverage (of the 40 largest): `features/home/orbScene.ts` 0% (479 lines), `components/Core.tsx` 31.7%, `services/face/engine.ts` 55.7%, `app/App.tsx` 57.9%, `features/memory/logic.ts` 62.4%, `features/stage/Stage.tsx` 74.0%, `features/memory/MemoryPage.tsx` 77.2%. Raising coverage is a separate task; no tests were written for that here.

### Numbers after the behavioural tests (13 Dec 2026, commit 8839ef3)

Both measured with `node tools/dev-tools.js py-coverage` on Windows. Combined line and branch figure, as coverage.py prints it.

| Area | Before | 13 Dec | Run |
|---|---|---|---|
| Engine (`jarvis-voice`), whole | 69% | 70% (20,606 statements, 5,787 missed) | 1602 tests OK, 18 skipped |
| `safety.py` | 93% | 98% | |
| `taint.py` | 96% | 99% | |
| `tasks/guard.py` | 85% | 95% | |
| `undo.py` | 91% | 98% | |
| `hostos.py` | 75% | 100% | |
| `agent.py` | 71% | 72% | |
| jarvis-computer, whole | 48% | 92% (4,201 statements, 289 missed) | 604 tests OK, 1 skipped (measured at 6b3047f) |
| `action_guard.py`, `action_safety.py` | | 99% each | |
| `desktop_layout.py` | | 97% | |
| `runner.py` / `wayland_input.py` | | 87% / 84% | |

The per-file "Before" figures are the ones the test-writing run read before it started; the 13 Dec figures are from a fresh run. Against the targets (80% core, 90% security-critical): the security modules and the sidecar meet them; the engine as a whole (70%) and `agent.py` (72%) do not. The UI was not re-measured.

## Numbers on 14 Dec 2026

Engine line coverage is 81% (70% on 13 Dec), measured with `node tools/dev-tools.js py-coverage voice`. 477 behavioural tests were added for `server.py`, `agent_service.py`, `turns.py`, `work.py`, `floor.py`, `soul.py`, `world.py`, `visual.py`, `life.py`, `providers.py`, `aim.py` and `interpreter.py`; each of those is now 93-100%. They found two faults, both fixed: names in scripts that write vowels as marks were refused, and a background run stopped in the instant it started never ended.

Still under the 80% target: `agent.py` 72% (620 lines), and the modules that need a microphone, a speaker or the Windows UI tree: `ears.py` 24%, `clip_ears.py` 28%, `hands.py` 39%, `uia.py` 51%, `tts_gemini.py` 51%, `pipeline.py` 55%.

## Desktop-agent baseline, 19 Dec 2026

The baseline the desktop-agent wave (`DESKTOP_AGENT_PLAN.md`, T-041 to T-046) is compared against. Commit `edb84bb37c7288426874ace1dd88529bc88bed55` (origin/main, "Merge pull request #5 … aura-orb"), worktree `NEMESIS-desktop`, branch `desktop-agent`. Windows 11 Pro 10.0.26300, Node v26.10.0, pnpm 10.33.2, Python 3.11.16 (both runtimes). The six suites ran alone, one after the other, from 13:25:50 to 13:33:35 (+06:00), each started with `git rev-parse HEAD` = `edb84bb…` and `git status --short` saved before and after it. Coverage was not measured in this run.

| Suite | Command | Result | Time (suite's own / wall) |
|---|---|---|---|
| Node | `node --test "tests/node/*.test.js"` | 1570 tests, 11 suites: 1559 pass, 0 fail, 0 cancelled, 11 skipped | 35.5 s / 35.7 s |
| IPC contract | `node tools/check-ipc.js` | allowlist 296 · handled 296 · owed 0 · unreachable 0 | — / 0.4 s |
| Voice engine | `node tools/run-py-tests.js voice` | Ran 2948 tests, OK (skipped=35) | 272.5 s / 316.9 s |
| Computer sidecar | `node tools/run-py-tests.js computer` | Ran 616 tests, OK (skipped=1) | 34.7 s / 37.0 s |
| Typecheck | `npx tsc -p src/renderer/tsconfig.json` | exit 0, no output | — / 3.5 s |
| UI | `pnpm ui:test` (default workers) | Test Files 145 passed (145); Tests 1586 passed (1586) | 67.1 s / 68.7 s |

No test failed. Node skips (11, all by platform): 4 "POSIX folders", 4 marked `# SKIP` (push-to-talk helper and the Python runtime stand-in), 2 "needs a POSIX shell" (check-native), 1 "chmod 000 does not lock a file on Windows". The 35 engine skips and the 1 sidecar skip were not itemised in this run (the suite prints `s` only); the engine count was 13 to 23 before (section "Consolidation audit") and the suite has more than doubled since, so the reasons need a verbose run before a skip can be called new.

What was in the tree during the run:
- Before the first suite: only the untracked plan `docs/DESKTOP_AGENT_PLAN.md`.
- During the engine suite: this pass's own edits to `docs/IMPLEMENTATION_STATUS.md`, `REPOSITORY_AUDIT.md`, `SECURITY_AUDIT.md` (documents only).
- After the engine suite, during the sidecar suite: another engineer's new untracked folder `jarvis-voice/jarvis_voice/vision/` appeared. The engine suite had already finished, and the sidecar, typecheck and UI suites do not load it, so no suite ran another engineer's code.
- Side effect of `pnpm ui:test`: Vitest rewrote `src/renderer/services/tools/__snapshots__/surface.test.ts.snap` with LF line endings in this CRLF checkout (`core.autocrlf=true`). `git status` then lists it as modified, but its content is identical to `HEAD` (`git diff` empty; same checksum with `\r` removed). Nothing in it changed; it was left as is.

The regression run at the end of the wave compares against these numbers: a lower pass count, any failure, or a new skip needs an explanation.

### Wave 1 regression run, 19 Dec 2026

Same worktree and machine, the working tree with all of wave 1 (T-042 to T-046, not committed), after the integration fixes. Each suite alone, one after the other.

| Suite | Result | Against the baseline |
|---|---|---|
| Node | 1586 tests: 1575 pass, 0 fail, 11 skipped | +16 (`tests/node/emergency-stop.test.js`); same 11 skips |
| IPC contract | allowlist 296 · handled 296 · owed 0 · unreachable 0 | same (the new main-to-page event `emergency-stop:event` is not a request channel) |
| Voice engine | Ran 3230 tests, OK (skipped=35); 214.4 s. A second (verbose) run: 3230, OK, 35 skipped, 177.1 s; one earlier run of the same tree counted 36 | +282 tests in 8 new files; 1 new skip (`test_action_checks`: "only checks the non-Windows answers") |
| Computer sidecar | Ran 616 tests, OK (skipped=1); 23.2 s | same (no sidecar file changed) |
| Typecheck | exit 0 | same |
| UI | 145 files, 1586 tests passed | same |

The verbose run itemised the engine skips; every one is by platform or environment: POSIX paths and folders (13), Linux launcher (3), Windows renames instead of linking (4), symbolic links need a privilege this account lacks (4), the non-Windows fallbacks of `floor`, `desktop`, `action_checks` and `hostos` (4), the live Ollama tests without `JARVIS_OLLAMA_URL` (2), no benchmark audio or trimmed test wavs (2), symlinks not allowed (1), Linux and macOS system folders (1), POSIX path forms (1). The baseline's skips were not itemised, so only the `test_action_checks` skip is known to be new. `pnpm ui:test` again rewrote `surface.test.ts.snap` with LF line endings; it was converted back to CRLF (content unchanged).
