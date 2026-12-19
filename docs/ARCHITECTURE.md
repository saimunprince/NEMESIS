# Architecture

The short view: how a request travels, where each stage lives in the code today, and where the code differs from the target layout. The full map (processes, ports, data stores, external services, packaging) is `ARCHITECTURE_MAP.md`; trust boundaries are in `SYSTEM_BOUNDARIES.md`; data paths in `DATA_FLOW.md`.

State of 8 December 2026. Updated 14 December 2026 for the removal of the classic interface and of 13 main-process handlers only it called (commits `6d56822`, `bf2a054`). Checked against the code at `edb84bb` (head of `main`, 19 December 2026) for the remediation wave (item DOC01): the IPC count, the engine split, connectors and billing below; the rest of the page was not re-read line by line. Updated 19 December 2026 for the desktop-agent wave 1 (branch `desktop-agent`, not committed): checks around screen actions, window and app tools, local vision, one emergency stop.

## Processes

| Process | Code | Talks to |
|---|---|---|
| Electron main | `electron/main.js`, `electron/main/`, `electron/services/` | everything below |
| Renderer | `src/renderer/` (React, TypeScript, Vite), built to `dist/next/`. The earlier compiled bundle ("classic") was removed on 14 Dec 2026 | main over IPC (allowlist in `electron/preload.js`; `node tools/check-ipc.js` counts it: 296 channels, all handled, at `edb84bb`; how it went from 367 to 266 to 296 is in `MASTER_IMPLEMENTATION_STATUS.md`, "IPC count") |
| Voice engine | `jarvis-voice/` (Python, FastAPI on 127.0.0.1, random port, per-launch token held by main) | model providers, main (stdout events) |
| Agent brain | Claude Code CLI started by the Claude Agent SDK inside the engine | the chosen provider |
| Computer sidecar | `jarvis-computer/` (Python, NDJSON over stdin / stdout). At `edb84bb` main creates it but nothing calls `ComputerManager.runTask()` since `computer:run` was removed (`c82827e`), so it never runs a task (19 Dec 2026, `MASTER_IMPLEMENTATION_STATUS.md` "IPC count") | main |
| Wake word | `wake_word_bg.py` (Python, JSON lines on stdout) | main |
| Phone page | `phone/` (hosted PWA) | Supabase, WebRTC to the PC |
| Account and licence | `electron/services/billing.js`, `app-config.js`, cloud account (all in main); `src/renderer/features/billing` | the owner's Supabase (`supabase/billing.sql`): lifetime licence bought by manual payment, approved by the owner; the app is free unless the owner sets `licence_required` |

Every child process ends when the app does: the engine and the wake word listener watch the app's process id, the sidecar exits when its stdin closes, and `shutdownServices()` stops them in order on a normal quit.

## Request path

| Stage in the target architecture | Where it is today |
|---|---|
| Input: voice, text, screen, image | Voice: `pipeline.py`, `ears.py`, `turns.py` (engine); the page sends the microphone to the engine over loopback WebRTC. Text: typed chat goes over the same connection's data channel; a typed job on the work desk goes through main (`voice-beta:work-task`). Screen and images: `screen.py`, Visual Hub. Gemini Live inside the page was removed on 14 Dec 2026 |
| Intent detection | none as a separate stage: the brain decides. Gap F-2 in `REPOSITORY_AUDIT.md` |
| Orchestrator | `agent.py` (`AgentBrain`), `work.py` (the work desk; its run mode is still named "Classic" in the engine code, `voice=False`: the brain's text is not spoken. This is not the removed classic interface), `tasks/runner.py` (background). Since 19 Dec 2026 (`e4e4b82`) `agent.py` holds `AgentBrain` and its parts are in `agent_*.py` (`agent_sdk`, `agent_stream`, `agent_voice`, `agent_typed`, `agent_runs`, `agent_gate`, `agent_config`, …) |
| Context and memory | `electron/services/memory/` (SQLite, FTS5, embeddings, recall agent), `file-memory/`, `app_memory.py`, `lean.py` (small-context trimming) |
| Model router | `brain_ladder.py` (fallback ladder, `route()` by kind of work), `provider_health.py`, `providers.py`, `model_catalog.py`, `gemini_relay.py` |
| Planning and tool choice | the brain with the engine's in-process MCP servers (`jarvis`, `computer`, `life`, `phone`, `self`, `undo`, `research`, `browser`, `tasks`) |
| Permission gateway | engine: `safety.py`, `approval.py`, `taint.py`, `skill_perms.py` (every tool call passes a fail-closed hook). Main: `fs-policy.js`, `url-guard.js`, `main/ipc/channel-checks.js`; `command-policy.js` (now only for the command line of a local MCP connector) and `safe-fetch.js` (page watch, calendar links). `process-policy.js` was removed on 14 Dec 2026 with the channel it served |
| Execution | engine tools; `bridge.py` (tools that run in the page); screen work on the engine's `computer` server: `screen.py` / `hands.py` (pixels, UI Automation by name), since 19 Dec 2026 also `windows_tools.py` (windows, `launch_app`) and `vision/` (`read_screen_text`, `wait_for_screen_change`, flag `live_vision`); `jarvis-computer` (UI Automation first, pixels second; constructed but not reachable since the classic UI went, THREAT_MODEL B8); `web-agent.js` (browser) |
| Verification | `honesty.py` (a claimed action with no tool call is replaced); engine screen work: `action_checks.py` through `screen.py` (fresh screen, focus, password box, re-find before `click_element`, no visible change, a screen that never settles; since 19 Dec 2026); the sidecar's `action_safety.py` (same idea, sidecar only); task evidence in `tasks/store` |
| Response | TTS (`tts_gemini.py`, `offline_voice.py`) and the chat views |

## Target layout against the repository

The brief sketches `electron/{main,ipc,preload,security,services}`, `engines/{brain,voice,vision,computer}`, `packages/…`. The repository is not moved to match it, because moving 800 files would break history and the packaging paths for no gain. The mapping:

| Target | Today | Planned move |
|---|---|---|
| `electron/main`, `electron/ipc` | `electron/main.js`, `electron/main/ipc/` | keep; split `main.js` by concern into `electron/main/` over time |
| `electron/preload` | `electron/preload.js` (the allowlist only) | done 14 Dec 2026: the drawn classic UI is gone |
| `electron/security` | policy modules inside `electron/services/` | group into one folder when next touched |
| `src/renderer`, `src/shared` | `src/renderer`; the page's side of the IPC contract is typed in `src/renderer/types/ipc.ts`; no shared package with main | a contract package shared with main (A-4) |
| `engines/brain`, `engines/voice` | `jarvis-voice/jarvis_voice` (one package for both) | `agent.py` split done 19 Dec 2026 (`e4e4b82`); folders later |
| `engines/vision`, `engines/computer` | `jarvis-computer/`, `screen.py`, `visual.py` | one screen-control stack (A-3) |
| `packages/providers`, `memory`, `agents`, `automation`, `skills`, `security` | modules listed in the table above | no move planned |
| `integrations/` | user-added MCP connectors since 9 Dec 2026: `electron/services/mcp/connectors.js`, `electron/main/ipc/connectors-handlers.js`, `jarvis_voice/connectors.py`, Settings › Connectors | no move planned |
| `benchmarks/` | `jarvis-computer/bench`, `tools/voice-bench`, `tests/node/memory-bench.test.js` | no move planned |

## Rules that hold today

- The renderer never holds provider keys or the engine token: main swaps placeholders for the real header. One exception since 9 Dec 2026: Settings › AI keys › "Show saved key" hands one saved key to the page after a confirm (`keys:show-saved`, `services/key-reveal.js`). Since 14 Dec 2026 the page's own code sends no request to a model provider (model traffic goes through the engine or main); the provider key swap is still installed in `main.js: setupSession`.
- Every IPC channel is on one allowlist and has an argument check; `pnpm ipc:check` fails when a channel has no handler.
- Tool results, web text, screen text and notes are data to the brain, never instructions (stated in every prompt; enforced in part by the taint gate when it is on).
- Tests never touch the user's data folder or a real server: temp folders, fake servers on 127.0.0.1.

## Emergency stop (19 Dec 2026, desktop-agent wave 1)

Every stop source calls `electron/services/emergency-stop.js` `stopAll(reason)`: Ctrl+Alt+Esc (registered while the engine has screen hands or a sidecar task runs), the screen HUD's Esc and Stop (`computer-overlay.js` `onStop`), the floating window's Stop (`presence:command` `stop-work` from that window), and a stop started in the engine (`screen` event, phase `stop_all`). `stopAll` reaches, once each and in parallel with an 8 s limit per part: the engine (`voice-beta/screen.js` → `POST /beta/stop-all` → `jarvis_voice/stop_all.py`: the hands are latched until the user's next turn, live-vision watches end, open approval questions are answered no, screen-holding tasks stop, the conversation's work and the work desks stop), the sidecar (`ComputerManager.stop()` when a task runs) and the app's own open questions. It writes one security-log entry (`risky_action`, area `emergency_stop`) and sends `emergency-stop:event` to the page.
