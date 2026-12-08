# Architecture

The short view: how a request travels, where each stage lives in the code today, and where the code differs from the target layout. The full map (processes, ports, data stores, external services, packaging) is `ARCHITECTURE_MAP.md`; trust boundaries are in `SYSTEM_BOUNDARIES.md`; data paths in `DATA_FLOW.md`.

State of 8 December 2026.

## Processes

| Process | Code | Talks to |
|---|---|---|
| Electron main | `electron/main.js`, `electron/main/`, `electron/services/` | everything below |
| Renderer, classic (default) | `dist/` (compiled bundle, no source) + app-drawn pieces in `electron/preload.js`, `dist/jv-*.js` | main over IPC (295 allowlisted channels) |
| Renderer, own UI | `src/renderer/` (React, TypeScript, Vite), built to `dist/next/` | same IPC |
| Voice engine | `jarvis-voice/` (Python, FastAPI on 127.0.0.1, random port, per-launch token held by main) | model providers, main (stdout events) |
| Agent brain | Claude Code CLI started by the Claude Agent SDK inside the engine | the chosen provider |
| Computer sidecar | `jarvis-computer/` (Python, NDJSON over stdin / stdout) | main |
| Wake word | `wake_word_bg.py` (Python, JSON lines on stdout) | main |
| Phone page | `phone/` (hosted PWA) | Supabase, WebRTC to the PC |

Every child process ends when the app does: the engine and the wake word listener watch the app's process id, the sidecar exits when its stdin closes, and `shutdownServices()` stops them in order on a normal quit.

## Request path

| Stage in the target architecture | Where it is today |
|---|---|
| Input: voice, text, screen, image | Classic lane: Gemini Live in the renderer. New lane: `pipeline.py`, `ears.py`, `turns.py` (engine). Text: both renderers. Screen and images: `screen.py`, Visual Hub |
| Intent detection | none as a separate stage: the brain decides. Gap F-2 in `REPOSITORY_AUDIT.md` |
| Orchestrator | `agent.py` (`AgentBrain`), `work.py` (Classic desk), `tasks/runner.py` (background) |
| Context and memory | `electron/services/memory/` (SQLite, FTS5, embeddings, recall agent), `file-memory/`, `app_memory.py`, `lean.py` (small-context trimming) |
| Model router | `brain_ladder.py` (fallback ladder, `route()` by kind of work), `provider_health.py`, `providers.py`, `model_catalog.py`, `gemini_relay.py` |
| Planning and tool choice | the brain with the engine's in-process MCP servers (`jarvis`, `computer`, `life`, `phone`, `self`, `undo`, `research`, `browser`, `tasks`) |
| Permission gateway | engine: `safety.py`, `approval.py`, `taint.py`, `skill_perms.py` (every tool call passes a fail-closed hook). Main: `command-policy.js`, `fs-policy.js`, `process-policy.js`, `url-guard.js`, `safe-fetch.js`, `main/ipc/channel-checks.js` |
| Execution | engine tools; `bridge.py` (tools that run in the page); `jarvis-computer` (UI Automation first, pixels second); `web-agent.js` (browser) |
| Verification | `honesty.py` (a claimed action with no tool call is replaced), `action_safety.py` (stale screen, no progress), task evidence in `tasks/store` |
| Response | TTS (`tts_gemini.py`, `offline_voice.py`) and the chat views |

## Target layout against the repository

The brief sketches `electron/{main,ipc,preload,security,services}`, `engines/{brain,voice,vision,computer}`, `packages/…`. The repository is not moved to match it, because moving 800 files would break history and the packaging paths for no gain. The mapping:

| Target | Today | Planned move |
|---|---|---|
| `electron/main`, `electron/ipc` | `electron/main.js`, `electron/main/ipc/` | keep; split `main.js` by concern into `electron/main/` over time |
| `electron/preload` | `electron/preload.js` (allowlist + app-drawn classic UI) | split the allowlist from the drawn UI when the own UI becomes the default |
| `electron/security` | policy modules inside `electron/services/` | group into one folder when next touched |
| `src/renderer`, `src/shared` | `src/renderer`; no shared contract package | add shared IPC types (A-4) |
| `engines/brain`, `engines/voice` | `jarvis-voice/jarvis_voice` (one package for both) | split `agent.py` first; folders later |
| `engines/vision`, `engines/computer` | `jarvis-computer/`, `screen.py`, `visual.py` | one screen-control stack (A-3) |
| `packages/providers`, `memory`, `agents`, `automation`, `skills`, `security` | modules listed in the table above | no move planned |
| `integrations/` | none | when MCP support lands (F-5) |
| `benchmarks/` | `jarvis-computer/bench`, `tools/voice-bench`, `tests/node/memory-bench.test.js` | no move planned |

## Rules that hold today

- The renderer never holds provider keys or the engine token: main swaps placeholders for the real header.
- Every IPC channel is on one allowlist and has an argument check; `pnpm ipc:check` fails when a channel has no handler.
- Tool results, web text, screen text and notes are data to the brain, never instructions (stated in every prompt; enforced in part by the taint gate when it is on).
- Tests never touch the user's data folder or a real server: temp folders, fake servers on 127.0.0.1.
