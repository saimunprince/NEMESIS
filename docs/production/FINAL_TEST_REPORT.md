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
