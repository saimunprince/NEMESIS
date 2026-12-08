# Improvement Roadmap

The order of work for the "Master Engineering Upgrade" brief, built from `REPOSITORY_AUDIT.md` (8 December 2026). Finding ids (S-1, R-1, F-2 …) are defined there. Progress on each task is tracked in `IMPLEMENTATION_STATUS.md`; this file only sets the order and says when a task counts as done.

The brief covers many months of work. Each task below is small enough to finish, test and commit on its own. A task is never marked done on unit tests alone when it needs a live check: it stays "Requires manual testing".

Rules carried over from the project (`MASTER_IMPLEMENTATION_STATUS.md`, standing constraints): nothing is pushed or published without the owner; no new heavy dependency or model download without the owner; shelved items (payment, community channel, auto-update, support contact, Jarvis Cloud) are not started; hardware features are never called verified without a device.

## P0 — foundation

| Task | What | Done when | State |
|---|---|---|---|
| T-000 | Repository audit and the six audit documents | documents exist and match the code | done |
| T-001 | R-1: wake word listener ends when the app is gone | test kills a parent and the listener and its recorder exit | done |
| T-002 | R-2: tests never call a fixed LAN server | suite passes with no variable set and makes no outside call | done |
| T-003 | S-1: taint gate on by default | **owner decides**; then: default changed, tests for a tainted turn asking and an untainted turn not asking, live check of the banner | waiting for the owner |
| T-004 | R-3, R-4: fresh `pnpm install` on Windows, rebuild the installer, smoke-test the packaged app; correct README and `PLAN.md` | a dated row in `PRODUCTION_READINESS.md` | pending (takes about an hour of machine time, changes `node_modules`) |
| T-005 | CI: check one real run on GitHub; make the dependency audit blocking for high and above once S-3 is closed | green run linked in the status file | pending (needs a push, which needs the owner) |

## P1 — intelligence and reliability

| Task | What | Done when |
|---|---|---|
| T-010 | S-2: command policy for typed text when a shell or Run box has focus; screen tools inside the taint gate | tests with a focused terminal; live check on Notepad and Run |
| T-011 | F-2: commands without a model (open app, volume, media keys, time, window actions) through the existing validated handlers, English and Banglish | a table-driven test of phrases; measured ≤ 500 ms; anything unclear still goes to the brain |
| T-012 | F-1: processing modes (automatic, local only, cloud only) as one setting read by `brain_ladder.route()` and the ladder; shown in both UIs | route tests per mode; "local only" proven to make no cloud call with a fake server |
| T-013 | F-3: cost estimate from token counts for the providers that publish prices (table in one file, user-editable, never guessed for unknown models); per-task token limit for background tasks | usage totals show cost for a fake OpenRouter turn; a task stops at its limit |
| T-014 | P-1, P-3: per-process memory measurement (done); own UI core animation frame rate (changed, live check open); bundle the fonts locally; find why the classic home screen starts the camera and audio services; then decide what else to cut | new dated rows in `PERFORMANCE_BASELINE.md`; no request to `fonts.gstatic.com` in a smoke log |
| T-015 | S-3: pnpm override for `unzipper`; real `.xlsx` read test | `pnpm audit --prod` shows no high |
| T-016 | R-5: wake word gives up after repeated failures and tells the user why | supervisor-style test |
| T-017 | A-2: split `agent.py` (hooks, MCP servers, turn loop) and `main.js` (wake word, windows, session) into modules with no behaviour change | all suites unchanged and green |
| T-018 | Q-1: coverage collection for Node (`node --test --experimental-test-coverage`), Python (`coverage`) and the own UI (Vitest) | numbers recorded in the status file |

## P2 — advanced capabilities

| Task | What |
|---|---|
| T-020 | F-4: one OpenAI-compatible provider adapter (LM Studio, llama.cpp server, DeepSeek) behind the existing provider interface |
| T-021 | F-5: connect user-chosen MCP servers (list, enable, per-server tool permissions; never auto-installed) |
| T-022 | F-6: automation triggers beyond time (folder watch, app start, disk / CPU thresholds reuse `hardware-monitor.js`), with history, pause and approval for risky actions |
| T-023 | F-7: encrypted memory backup, expiry, project memory |
| T-024 | F-8: dry-run mode for computer control |
| T-025 | A-1: own UI reaches parity and becomes the default; classic bundle and `patch-bundle.js` retired |
| T-026 | A-3, A-5: one screen-control stack; one source for the command and address rules (generated or checked by a test) |
| T-027 | A-4: typed IPC contract shared by main, preload and the own UI |
| T-028 | S-4, S-5, S-6: engine file manifest check, encrypted face templates and phone key, phone pairing |
| T-029 | Vision: region capture, change detection, a visible indicator while the screen is captured |

### Interface brief (own UI as a command centre)

| Task | What |
|---|---|
| T-030 | P1. Core state machine (13 states), real telemetry wings, live waveform, privacy flags, Stop all, three quality modes. First round done, see the tracker |
| T-031 | P1. Start-up sequence from real readiness. Done, see the tracker |
| T-032 | P1. Interface commands: typed lines and the brain's `show_screen` tool through one typed bus. Done except a live model check; self-opening context panels still open |
| T-033 | P2. Screen-control view: each real step with its target; words heard so far in the command layer. Done except a live check, see the tracker |
| T-034 | P2. Memory map from stored data only: done. Agent network view: not built, there is no stored relation to draw (see the tracker) |
| T-035 | P2. GPU: name shown, load where the driver reports it (needs an NVIDIA PC to check). Network throughput: not added, its only source costs a helper process per reading |
| T-036 | P3. Interface sounds (off by default) and the command launcher (Ctrl + K): done, tones still to be checked by ear. Floating and ambient modes: owner decision |
| T-039 | P2. The floating window in the new interface: built; pointer, menu and commands still to be checked by hand in the real window |
| T-040 | P1. Everything the classic interface had, in the new interface: round 1 (Settings) done; the remaining list is in the T-040 entry of `IMPLEMENTATION_STATUS.md` |
| T-038 | P1. Home fixes from the owner's screenshots and the start-up as the orb gathering from points: done; glow with a live microphone to be checked by the owner |
| T-037 | P1. Home rebuilt to the owner's own design: WebGL orb (three.js, owner approved), readings round it, one bar, drawer. Done except live-state checks and an idle-cost measurement, see the tracker |

## P3 — ecosystem and distribution

Linux installer and the missing Linux features; phone pairing and remote approvals; visual workflow builder; signed installer and a signed update feed (both need the owner: certificate, hosting, and auto-update is shelved); macOS.

## Blockers no code can remove

- **Licensing** (`DECISIONS.md` 0004 and 0005): most of the code base is ported vendor material. No release, commercial or open source, until it is replaced or permission is obtained. The owner decides.
- **Code-signing certificate.**
- **Live checks** that need the owner at the PC: microphone sessions (cloud and offline), Bangla recordings, Face Lock, gestures, a real phone.
