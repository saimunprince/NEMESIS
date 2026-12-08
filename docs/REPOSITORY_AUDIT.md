# Repository Audit

Audit of 8 December 2026 at commit `f1226bc`, made for the "Master Engineering Upgrade" brief. It classifies every major feature and lists the findings by priority. It does not repeat the detailed audits that already exist; it points to them:

| Topic | Detailed document |
|---|---|
| Processes, ports, data stores, packaging | `ARCHITECTURE_MAP.md`, `SYSTEM_BOUNDARIES.md`, `DATA_FLOW.md` |
| Security findings and fixes | `SECURITY_REVIEW_ELECTRON.md`, `SECURITY_REVIEW_ENGINE.md`, `THREAT_MODEL.md` |
| IPC channels and their argument checks | `IPC_CHANNELS.md` |
| Where each file came from, licences | `SOURCE_PROVENANCE.md`, `LICENSING_AND_ATTRIBUTION.md` |
| History of the work so far | `MASTER_IMPLEMENTATION_STATUS.md`, `CHANGELOG.md` |

How this audit was made: the documents above were read, then checked against the code where a claim mattered; all test suites were run; the app was started once in the smoke profile. Anything not checked this way says so.

## Size

844 tracked files. Main process: `electron/main.js` (1,489 lines), `electron/preload.js` (2,143), 96 files in `electron/services`, 20 in `electron/main`. Voice engine: 58 Python modules in `jarvis-voice/jarvis_voice` (`agent.py` 3,281 lines). Computer sidecar: `jarvis-computer`. Own UI: 133 files in `src/renderer` (React 18, TypeScript, Vite). Classic UI: a prebuilt 4.2 MB bundle in `dist/assets` with no source.

## Test baseline (measured for this audit)

| Suite | Result |
|---|---|
| Node unit tests | 675 tests: 673 pass, 2 skipped |
| Python voice engine | 917 tests: OK, 13 skipped |
| Computer sidecar | 118 tests: OK |
| Own UI (Vitest) + typecheck | 233 pass; `tsc` clean |
| IPC contract | allowlist 294, handled 294, owed 0 |
| Smoke boot (after the changes of this session) | clean: every service probe answered, screenshot saved |
| `pnpm audit --prod` | 1 high, 2 moderate, all under `exceljs` (see S-3) |

There is no line-coverage measurement, so the "80 % coverage" goal of the brief cannot be judged yet (finding Q-1).

## Feature classification

Labels: **Full** = implemented and tested · **Partial** · **Unreliable** = implemented, known weak · **Missing** · **Risk** = security risk · **Slow** = performance bottleneck. "Not live-checked" means unit tests pass but nobody has seen it work on real hardware or a real account.

| Area | State | Evidence and limits |
|---|---|---|
| Electron main, preload, IPC | Full | context isolation, sandbox, exact-origin sender gate, 294 channels all with argument checks. Not typed: contracts are a JS allowlist plus `src/renderer/types/ipc.ts` for the own UI only |
| Classic UI | Full, cannot be maintained | compiled bundle without source, changed by string patches (`tools/patch-bundle.js`). Loads fonts from Google at start (finding P-3) |
| Own UI (`src/renderer`) | Partial | tested; not the default; some classic screens not rebuilt yet |
| Python process lifecycle | Full after this audit | engine watches the parent; sidecar exits when stdin closes; supervisor restarts with backoff. The wake word listener had no parent watch (fixed, T-001) |
| AI providers | Partial | Anthropic, Gemini (relay), OpenRouter, Groq, Ollama. Missing: generic OpenAI-compatible endpoint, DeepSeek, LM Studio, llama.cpp (LM Studio and llama.cpp could share one OpenAI-compatible adapter) |
| Model routing | Partial | `brain_ladder.route()` orders the user's brains by kind of work and provider health; used by background tasks. No processing modes (local only, cloud only, …), no routing by cost, latency or complexity |
| Commands without a model | Missing | every request goes through a brain; lean mode only gives small models an `open` tool |
| Token optimisation | Partial | lean mode, SDK compaction, tool results cut to fit, usage log with tokens. Cost is recorded for Anthropic only; no per-task token limit; no response cache |
| Voice (cloud) | Full, not live-checked this month | Gemini Live and STT/TTS pipeline, VAD, turn detection, barge-in, echo guard, push-to-talk |
| Voice (offline) | Unreliable for Bangla | sherpa-onnx Whisper + Piper/Mimic3 work for English; no offline model writes Bengali script (`VOICE_BENCHMARK.md`) |
| Wake word | Full for "Jarvis" in English | offline keyword spotter; sensitivity is fixed in code; offline mode does not capture the command after the wake word |
| Microphone / speaker choice, device recovery | Partial, not checked in depth | the own UI lists devices (`src/renderer/services/micManager.ts`); a search of `electron/`, the engine and the app-drawn classic pieces found no device picker or speaker choice. The classic bundle was not searched |
| Computer control | Partial | UI Automation first, pixels as fallback, stale-screen stop, emergency stop, 3 separate stacks with different safety rules. No dry-run mode. Benchmark: 6 of 7 scenarios run once |
| Browser automation | Full, not live-checked with a brain | hidden window, public sites only, asks before buy / pay / send |
| Face Lock | Full, hardware not checked | optional, PIN fallback (scrypt), templates local |
| Memory | Full | SQLite + FTS5, optional local embeddings, provenance, duplicates and contradictions handled, fact validity, entities, export / import. Missing: encrypted backups, expiry, explicit project memory |
| Background agents and tasks | Full, not live-checked | persistent store, checkpoints, budgets, caps, no recursive delegation, task panel |
| Automation | Partial | reminders (cron, also while the app is closed on Windows), hardware alerts with quiet hours, daily brief. Missing: file-system and app-event triggers, rules, workflow builder |
| Skills | Full | Markdown skills with version, permissions, platforms; permissions enforced in the engine; developer kit and guide |
| MCP | Missing for outside servers | only the engine's own in-process MCP servers; no way to connect a user's MCP server |
| Integrations (GitHub, Gmail, Calendar, …) | Missing | none |
| Vision | Partial | screenshots to a model, Visual Hub, OCR on Linux via tesseract. No change detection or region capture; a search for a screen-capture indicator in `electron/` and the engine found none (the computer HUD shows during screen control only) |
| Security gateway | Partial, **Risk** | three policies kept in step by hand (`safety.py`, `command-policy.js`, `fs-policy.js`). Approval and the taint gate are OFF by default by an owner decision (finding S-1) |
| Windows | Full | primary platform |
| Linux | Partial | runs from source on one tested PC (Ubuntu 26.04, Wayland); no installer; several features absent (README) |
| Phone remote | Partial, not live-checked | hosted page, WebRTC, push, device list and revoke; no pairing confirmed on the PC |
| Packaging | Partial | Windows NSIS installer, fuses, ASAR integrity. Unsigned; no update feed; installer not rebuilt since 3 Dec; not tried on a clean PC |
| CI | Present, result unknown | `.github/workflows/ci.yml`; nobody has checked a run on GitHub |
| Licensing | **Blocker** | 387 of 604 files (at `e64eab8`) are a vendor's work or derived from it; no licence chosen (`DECISIONS.md` 0004, 0005) |

## Findings by priority

P0 = fix before anything else · P1 = next · P2 = planned · P3 = later.

### Security

| ID | Pri | Finding | State |
|---|---|---|---|
| S-1 | P0 (owner decision) | With default settings a hostile web page, file or screen text that the brain reads can reach the shell; only the deny list stands in between. The taint gate that stops this exists but runs only when "Ask before irreversible actions" is ON (`THREAT_MODEL.md` risk 1). Turning it on for tainted turns only would keep plain commands instant | waiting for the owner |
| S-2 | P1 | Typed text and key presses from the brain's own screen tools skip `safety.py` (risk 2) | open |
| S-3 | P2 | `pnpm audit`: `unzipper` ≤ 0.12.3 (high, zip slip in extract), `uuid`, `glob` (moderate), all through `exceljs` 4.4.0. Checked: the app only calls `workbook.xlsx.load(buffer)`, which uses JSZip; `unzipper` is loaded only by the streaming reader and only its `Parse`, never `Extract`. Not reachable today. Fix: a pnpm override to `unzipper` ≥ 0.12.4 and a test read of a real `.xlsx` | open |
| S-4 | P2 | Engine files outside the asar are not verified at start; installer unsigned (risk 8) | open; signing blocked (no certificate) |
| S-5 | P2 | Face-recognition templates and the phone TLS key are stored unencrypted (risk 7) | open |
| S-6 | P2 | Phone: an account password alone gives remote voice control; no pairing confirmed on the PC (risk 6) | open |

### Reliability

| ID | Pri | Finding | State |
|---|---|---|---|
| R-1 | P0 | The wake word listener keeps the microphone open and had no parent watch: if the app crashed or was ended in Task Manager, it stayed behind listening | **fixed** (T-001) |
| R-2 | P0 | `test_ollama_provider.py` called the owner's own LAN server (`192.168.10.249`) by default, on any PC and in CI | **fixed** (T-002) |
| R-3 | P1 | README and `PLAN.md` describe a manual Electron extract step written for Electron 34; not re-checked on 45 | open (needs a fresh `pnpm install`) |
| R-4 | P1 | Installer on disk is from 3 Dec; nothing built from current code | open |
| R-5 | P2 | The wake word restarts forever (2 s to 60 s backoff) and never reports a give-up to the user | open |

### Architecture

| ID | Pri | Finding | State |
|---|---|---|---|
| A-1 | P1 | Two renderers; the default one has no source | open (own UI in progress) |
| A-2 | P1 | Very large files: `agent.py`, `voice-beta-manager.js`, `preload.js`, `main.js`, `config.py` | open |
| A-3 | P1 | Three command / path policies and three screen-control stacks with different rules | open |
| A-4 | P2 | No typed IPC contract shared by main, preload and both renderers | open |
| A-5 | P2 | Duplicate logic: cron parsing (JS and Python), public-address rules (4 places) | open |
| A-6 | P3 | Private LAN address of the owner's server still appears in test fixtures and one docstring (harmless strings, no network call) | open |

### Features against the brief

| ID | Pri | Gap |
|---|---|---|
| F-1 | P1 | Processing modes for routing (automatic, local only, cloud only, …) with a real setting |
| F-2 | P1 | Simple commands ("open Calculator") answered without a model |
| F-3 | P1 | Cost estimate for providers other than Anthropic; per-task token limit |
| F-4 | P2 | OpenAI-compatible provider adapter (covers LM Studio, llama.cpp, DeepSeek) |
| F-5 | P2 | Outside MCP servers; first integrations |
| F-6 | P2 | Automation triggers beyond time (files, apps, system), rules, history |
| F-7 | P2 | Memory: encrypted backup, expiry, project memory |
| F-8 | P2 | Dry-run mode for computer control |
| F-9 | P3 | Workflow builder, Linux installer, phone pairing, macOS |

### Performance

Numbers are in `PERFORMANCE_BASELINE.md`.

| ID | Pri | Finding |
|---|---|---|
| P-1 | P1 | Memory at rest about 880 to 950 MB (6 Electron processes) against a 350 MB goal |
| P-2 | P2 | First paint about 3.3 s after the main process starts against a 3 s goal |
| P-3 | P1 | The classic UI fetches four font families from `fonts.gstatic.com` at start: a network call on every launch and broken type when offline |

### Quality

| ID | Pri | Finding |
|---|---|---|
| Q-1 | P2 | No coverage measurement in any suite |
| Q-2 | P2 | No end-to-end UI test beyond scripted smoke runs; no lint step in CI |
| Q-3 | P2 | Many features are TESTED but never seen working live (list in `OPEN_QUESTIONS.md`) |
