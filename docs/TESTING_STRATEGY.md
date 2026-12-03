# Testing Strategy

How Jarvis is tested today, and what each layer can and cannot prove.

## Layers

| Layer | Command | What it covers | Count (2 Dec 2026) |
|---|---|---|---|
| New UI tests | `pnpm ui:test` (Vitest + Testing Library, jsdom) + `npx tsc -p src/renderer/tsconfig.json` | Own React renderer in `src/renderer`: chat state machine, IPC client, voice session, tool bridge, Settings, Memory, Skills, Character, Visual Hub, World, Notes/To-dos, chat persistence | 184+ pass |
| Node unit tests | `pnpm test` (`node --test tests/node/`) | Electron main services: URL/path guards, command policy, key store, bridge, security log, supervisor, memory (migrations, provenance; SQLite through a `node:sqlite` test stand-in), skills manifest and save confirmation, phone server/push/devices, notify centre, cron, clipboard, status-panel helpers | 504 pass (3 Dec 2026) |
| Python engine tests | `pnpm test:py` (`node tools/run-py-tests.js voice`) | Voice engine: safety policy (incl. 93 reviewed bypass strings), approval, undo, research (+ PDF/local sources, tables, history), safe fetch, tasks (lifecycle, guards, routing), brain ladder, provider health, usage, audit, capabilities, config | 587 pass, 2 skipped (3 Dec 2026) |
| Computer sidecar tests | `pnpm test:computer` | Planner action allow-list, stale-screen check, no-progress stop, emergency stop between every low-level input | 91 pass |
| IPC contract | `node tools/check-ipc.js` | Every preload-allowlisted channel has a handler and vice versa | 291 / 291 |
| Smoke runs | `AXE_SMOKE=1 AXE_PROFILE=axe-smoke npx electron .` with `AXE_SMOKE_STEPS` (scripted page JS + screenshots), `AXE_SMOKE_VOICE=1`, `AXE_SMOKE_TASK=<text>` | Boots the real app in a separate profile, runs page scripts, takes screenshots to `%APPDATA%/axe-smoke/logs/`, can start the engine and run a real brain turn | used for every UI and security change |

Python tests run with `JARVIS_DATA_DIR` pointed at a temp folder (`jarvis-voice/tests/__init__.py`), so they never write into the user's `Documents/Jarvis Data`.

All of it in one go: `pnpm test:all` (plus `pnpm ui:test`). CI: `.github/workflows/ci.yml` runs the same on every pull request and push to main, plus a gitleaks secret scan.

## Rules

1. A change is TESTED when its unit tests pass, VERIFIED only after it was seen working in the running app (smoke run or the owner's own use). Hardware (microphone, camera, Face Lock, gestures, a real phone) is never VERIFIED without a device.
2. Security fixes get a test with the attack input (the reviewed bypass strings, the `127.0.0.1:port@evil.com` URL, `%2e%2e` traversal, etc.) and a test that normal use still works.
3. After every batch: all four suites + one smoke boot. UI work also needs a screenshot.
4. Tests that touch the user's data must use a temp folder.

## Known gaps

- No automated renderer tests: the renderer is a prebuilt bundle; UI is checked through smoke screenshots.
- Live Supabase paths (push broadcast to the phone, device revoke) and real SDK background tasks are NOT_VERIFIED.
- PDF sources: text extraction checked on a small real PDF; large real-world PDFs not yet tried.
- The installer is built locally; a clean-machine install test has not been done.
