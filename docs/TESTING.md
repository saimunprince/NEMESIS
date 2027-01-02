# Testing

How to run the tests, what each suite covers, and what no test here can show. Use Node 24 or newer (`engines.node` in `package.json`), pnpm 10 and `uv`.

## Before the first run

```
pnpm install --frozen-lockfile
node tools/setup-runtimes.js voice computer     # builds voice-runtime/ and computer-runtime/ with uv
pnpm ui:build                                   # builds the interface and the cockpit into dist/
```

## Suites

| Suite | Command | What it covers |
|---|---|---|
| IPC contract | `node tools/check-ipc.js` | every channel in the preload allowlist has a handler and the other way round |
| Interface types | `node node_modules/typescript/bin/tsc -p src/renderer/tsconfig.json` | type check of `src/renderer` |
| Cockpit types | `node node_modules/typescript/bin/tsc -p src/cockpit/tsconfig.json` (`pnpm cockpit:check`) | type check of `src/cockpit`; the cockpit's tests are part of the Node suite |
| Node | `node tools/run-node-tests.js` (`pnpm test` runs `node --test "tests/node/*.test.js"`) | main-process services: URL and path guards, command policy (Windows and Linux rules), key store, engine token, IPC sender gate and argument checks, safety rule table, memory, skills, phone link and devices, reminders, packaging and CI configuration, the doc checks (`environment-doc.test.js`, `node-floor.test.js`, `legal-docs.test.js`) |
| Interface | `pnpm ui:test` (Vitest, jsdom) | the React interface in `src/renderer`: chat, voice session, tool bridge, Settings, Memory, Skills, Notes and To-dos, first run, Face Lock screen, panels |
| Engine | `node tools/run-py-tests.js voice` (`pnpm test:py`) | the voice engine: safety rules and the reviewed bypass strings, approvals, taint, outbound guard, address gate, done-claims, brain routing, tasks, research, offline speech helpers |
| Screen helpers | `node tools/run-py-tests.js computer` (`pnpm test:computer`) | `jarvis-computer/`: the HUD, the real-Esc guard, the Linux portal and window helpers |
| Build | `pnpm ui:build` | the interface and the cockpit build |
| Package check | `pnpm package:check` after `pnpm dist` or `pnpm dist:linux` | the unpacked build holds no development tools, no package the licence rules leave out, has the notices and both interfaces |
| Dependency and lock checks | `node tools/sbom.js --check`, `node tools/py-lock.js --check`, `pnpm audit:deps` | the software bill of materials and the Python lock files match their sources; known advisories |

`pnpm test:all` runs the Node, IPC, both type checks, interface, engine and screen-helper suites in one go.

Practical notes:

- Run the suites one at a time. `pnpm ui:test` can time out starting workers when another suite runs beside it; add `--maxWorkers=2` on a busy PC.
- The engine tests set `JARVIS_DATA_DIR` to a temporary folder (`jarvis-voice/tests/__init__.py`), so they never write into the user's `Documents/Jarvis Data`. They make no outside network call by default.
- Skipped tests are gated, not disabled: Linux-only tests skip on Windows and Windows-only tests skip on Linux; tests that need installed offline models, the real Claude CLI or a reachable Ollama server (`JARVIS_OLLAMA_URL`) skip when those are missing.

### One file

```
node --test tests/node/url-guard.test.js
pnpm exec vitest run --config src/renderer/vite.config.mts src/renderer/features/settings/settings.test.tsx
cd jarvis-voice && PYTHONIOENCODING=utf-8 ../voice-runtime/venv/Scripts/python.exe -m unittest tests.test_safety
```

On Linux the interpreter is `../voice-runtime/venv/bin/python`.

## Mocked, integration and real-device tests

The split is by name and by skip gate. `tests/node/ci-config.test.js` checks that every Python file in the two test folders is either discovered as a test or a helper (`_name.py`, `__init__.py`); a file that is neither must be listed here as real-device.

| Kind | How it is named or gated | Runs in CI | Needs |
|---|---|---|---|
| Mocked (unit) | `tests/node/*.test.js`, `src/renderer/**/*.test.ts(x)`, `jarvis-voice/tests/test_*.py`, `jarvis-computer/tests/test_*.py` | yes | nothing: fakes for Electron, the system, the network, the model and audio |
| Integration (local, gated) | inside the same files, `skipUnless(...)` with the reason | only where the gate is met; the models are not in git | installed offline models, the real Claude CLI, Windows UI Automation or a Linux session |
| Integration (live service) | `JARVIS_OLLAMA_URL` (`jarvis-voice/tests/test_ollama_provider.py`) | no | a reachable Ollama server |
| Real device | not matched by any test runner: `tools/voice-bench/`, `tools/identity-bench/`, `tools/perf/`, `tools/eval/`, the smoke run by hand | no | a microphone, a camera, a phone, a desktop session, the owner |

## Smoke run

A smoke run starts the real app from the source tree in a separate profile, probes its services, saves a screenshot and quits. It works only in a development build; an installed copy ignores these switches.

```
CI=true xvfb-run -a node tools/ci-smoke.js          # Linux, not as root
node tools/ci-smoke.js --allow-local                # on your own PC
```

`tools/ci-smoke.js` always uses the throwaway profile `jarvis-ci-smoke`, refuses to run outside CI without `--allow-local`, and passes only when the log shows the interface loaded and a screenshot was saved. It starts the app with no device, key or account.

The Linux smoke under a virtual display cannot run on Windows; there it is read from the CI job.

### Smoke harness variables

Read by the app when it is started with `electron .` from the source tree (`electron/main.js`, `electron/services/smoke-gates.js`); the full list is in `docs/ENVIRONMENT.md`.

| Variable | Effect |
|---|---|
| `AXE_SMOKE=1` | probe services, save `logs/smoke.png` in the profile, quit after `AXE_SMOKE_MS` |
| `AXE_PROFILE=<name>` | a separate profile folder under `%APPDATA%` (`~/.config` on Linux) |
| `AXE_SMOKE_SKIP_ONBOARDING=1`, `AXE_SMOKE_SEED='{json}'` | skip first-run setup; seed the page's localStorage |
| `AXE_SMOKE_STEPS=<file>` | a JSON list of `{ at, js, shot }`: run JS in the page and save `logs/step-<shot>.png` |
| `AXE_SMOKE_TASK`, `AXE_SMOKE_VOICE=1` | run a PC task; warm the voice engine |
| `AXE_SMOKE_AWARENESS=1` | let Awareness start as the profile's setting says; without it a smoke run makes no Awareness model calls |

Profile rule: a test run never uses the real profile. `pnpm smoke` names the profile `jarvis-smoke`; if a profile of that name on your PC already holds a real account or a real key, use another name (for example `AXE_PROFILE=jarvis-smoke-2`). Never run a packaged build on a development PC: it uses the real profile.

## CI

`.github/workflows/ci.yml` runs on pull requests, on pushes to `main`, `cockpit-link` and `production-readiness-*` branches, and by hand. Every job uses Node 24. It publishes nothing and keeps no installer.

| Job | Runs on | Steps |
|---|---|---|
| `node` | Windows | syntax check of main, preload and services; Node tests; IPC contract; interface and cockpit type checks; interface tests; interface and cockpit build; Python locks and SBOM match their sources; dependency audit (shipped packages, high and above) |
| `python` | Windows | build the Python runtimes; engine tests; screen-helper tests |
| `linux` | Ubuntu | Node tests; IPC contract; interface and cockpit type check, tests and build; build the runtimes; engine tests; screen-helper tests under a virtual display |
| `package` | Ubuntu | unpacked Linux build; package check |
| `installer` | Windows | NSIS installer (unsigned); package check; file size and SHA-256; keeps the summary, not the installer |
| `smoke` | Ubuntu | starts the app once under a virtual display with the profile `jarvis-ci-smoke`; keeps the screenshot |
| `secrets` | Ubuntu | secret scan of the repository |

## What no test here shows

A passing suite means the code under test behaved as the test expects with fakes in place of the microphone, the camera, the phone, the network and the model. It does not show that a real voice conversation works, that the wake word fires, that Face Lock recognises a face, that a phone pairs, that a reminder fires with the app closed, or that the installer installs on a clean PC. Those are in `HAND_TEST.md`, and nothing in this tree claims they were verified.

Rules for new tests:

1. A security fix gets a test with the attack input and a test that normal use still works.
2. A test that touches user data uses a temporary folder.
3. A test is not weakened, skipped or deleted to make a run pass.
4. A benchmark reports what was really run; a scenario that was not run says so.
