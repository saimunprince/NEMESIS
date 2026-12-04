# Testing Strategy

How Jarvis is tested today, and what each layer can and cannot prove.

## Layers

Counts are from a full run on 4 Dec 2026 (Windows 11, this PC). `pnpm ui:test` timed out starting workers once while other suites ran in parallel (94 tests passed, 15 worker errors); run alone with `-- --maxWorkers=2` it passed in full.

| Layer | Command | What it covers | Count (4 Dec 2026) |
|---|---|---|---|
| New UI tests | `pnpm ui:test` (Vitest + Testing Library, jsdom) + `npx tsc -p src/renderer/tsconfig.json` | Own React renderer in `src/renderer`: chat state machine, IPC client, voice session, tool bridge, Settings, Memory, Skills, Character, Visual Hub, World, Notes/To-dos, chat persistence, first-run setup, Face Lock, panels | 233 pass (24 files) |
| Node unit tests | `pnpm test` (`node --test tests/node/`, 65 files) | Electron main services: URL/path guards, command policy (Windows + Linux rules), key store, bridge, engine auth (token stays in main), diagnostics export redaction, security log, supervisor, memory (migrations to v4, provenance, fact validity, entities; SQLite through a `node:sqlite` test stand-in), skills manifest and save confirmation, skill-dev CLI, phone server/push/devices, notify centre, cron, clipboard (Electron 45 async API), Electron 45 API guard, status-panel helpers | 643 pass, 2 skipped (645) |
| Python engine tests | `pnpm test:py` (`node tools/run-py-tests.js voice`, 44 files) | Voice engine: safety policy (93 reviewed bypass strings + POSIX rules), approval, undo, research, safe fetch, tasks, brain ladder, provider health, usage, audit, capabilities, config, lean mode, skill permissions (incl. `none`), offline voice and Whisper token decoding, voice-bench scoring | 713 pass, 11 skipped (724) |
| Computer sidecar tests | `pnpm test:computer` (`node tools/run-py-tests.js computer`) | Planner action allow-list, stale-screen check, no-progress stop, emergency stop between every input, UIA element actions (incl. focus check while typing), benchmark bookkeeping | 118 pass |
| IPC contract | `node tools/check-ipc.js` | Every preload-allowlisted channel has a handler and vice versa | 294 / 294 (owed 0, unreachable 0) |
| Memory benchmark | `node --test tests/node/memory-bench.test.js` (part of the Node suite) | Recall on a fixed fixture: current fact beats a replaced one, guesses never shown as facts, past facts marked, entity-linked memories first, no false FOUND | included in the Node count |
| Skill developer kit | `node tools/skill-dev/index.js validate <folder>` (also `inspect`, `test`); tests in `tests/node/skill-dev.test.js` | Skill files and examples validate; the CLI's permission map matches the engine's (`skill_perms.py`) | included in the Node count |
| Screen-control benchmark | `computer-runtime\venv\Scripts\python.exe jarvis-computer\bench\run.py --runs 3` | 7 real scenarios on Notepad, Calculator and a test password box through the real UIA layer, scripted planner (no model). Needs the PC left alone | last run 3 Dec 2026: 6 of 7 scenarios run once, `calc_moved` not run, 3-run pass not done (`docs/COMPUTER_BENCHMARK.md`) |
| Voice benchmark | `tools/voice-bench/run.py` (dataset, TTS audio maker, record-your-own mode) | Offline Whisper base vs small on Bangla / English / Banglish: WER, CER, roman CER, language ID, speed | partial: 21-line TTS subset only (`docs/VOICE_BENCHMARK.md`) |
| Smoke runs | `AXE_SMOKE=1 AXE_PROFILE=axe-smoke npx electron .` with `AXE_SMOKE_STEPS` (scripted page JS + screenshots), `AXE_SMOKE_VOICE=1`, `AXE_SMOKE_TASK=<text>` | Boots the real app in a separate profile, runs page scripts, takes screenshots to `%APPDATA%/axe-smoke/logs/`, can start the engine and run a real brain turn | used for every UI and security change |

Python tests run with `JARVIS_DATA_DIR` pointed at a temp folder (`jarvis-voice/tests/__init__.py`), so they never write into the user's `Documents/Jarvis Data`. Linux-only Python tests are skipped on Windows (most of the skipped count).

All of it in one go: `pnpm test:all` (plus `pnpm ui:test`). CI: `.github/workflows/ci.yml` runs Node tests, IPC contract, new UI typecheck / tests / build, Python tests on Windows, a Linux job (Node, IPC, Python), and a gitleaks secret scan on every pull request and push to main.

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
- Voice benchmark: only clean TTS audio so far; the owner's own Bangla recordings are the result to trust and are not done.
- Linux: only the owner's Ubuntu 26.04 (GNOME, Wayland) PC; no Linux installer.
- PDF sources: text extraction checked on a small real PDF; large real-world PDFs not yet tried.
- The installer is built locally; a clean-machine install test has not been done.
