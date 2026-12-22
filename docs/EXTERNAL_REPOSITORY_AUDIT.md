# External Repository Audit

> Historical, kept for reference. A one-time audit of 2 December 2026; it is not updated.

Audit date: 2 December 2026. Four public repositories by FatihMakes were read over the web (GitHub API tree listings and raw files; nothing was cloned or downloaded). Each audit read the code, not just the README, and marked a feature **implemented** only when the code is present and wired into the running app.

## Licences — what may be reused

| Repository | Licence | Reuse of code in Jarvis | Activity |
|---|---|---|---|
| Mark-LVII | CC BY-NC 4.0 (LICENSE file) | **No.** Non-commercial + attribution. Ideas only, re-implemented. | ~weekly uploads, last 11 Nov 2026; 2.4k stars |
| Mark-XXXIX-OR | None in the repo; README claims CC BY-NC 4.0 | **No.** Ideas only. | last push 10 May 2026 |
| Mark-X.1 | None; README: "No commercial use" | **No.** Ideas only. | 3 commits, 8 Feb 2026 |
| AI-Assistant-for-Computer | None (all rights reserved) | **No.** Ideas only. | last push 15 Dec 2025 |

Rule followed in this project: **no code from these repositories is copied.** Everything adopted below is a JARVIS-native implementation of a general idea.

None of the four has meaningful automated tests (Mark-LVII has a provider test harness only), and all keep API keys in plain-text JSON. Jarvis is already ahead on secret storage (DPAPI via `key-store.js`) and on the IPC boundary (preload allowlist).

---

## 1. Mark-LVII (the most complete)

**Architecture.** Python 3.11 + PyQt6 HUD. `main.py` runs `JarvisLive` (Gemini Live native audio, session resumption, context compression, a 30 s stall watchdog) on an asyncio thread. Tools resolve in three layers: inline tools → `actions/*.py` (each exports a `TOOL` dict + handler) → `plugins/*.py` (`PLUGIN` dict + `run`). One-shot model calls go through a model "ladder" in `core/gemini.py`.

**Implemented features worth knowing**

| Feature | Files | How it works |
|---|---|---|
| Background tasks with checkpoint/recovery | `core/tasks/engine.py`, `store.py` | Scheduler thread, ≤2 workers. Conversation saved after every round; tasks left "running" are re-queued on restart (≤3 attempts). Budgets in minutes (1–720) and rounds; stop / finish-early / steering notes injected next round; identical repeated tool calls answered from cache; 300 s back-off on quota errors. |
| Markdown-defined agents | `core/tasks/agents.py`, `agents/*.md` | Front-matter (name, tools, minutes, rounds, mode) + instructions body; a user folder overrides shipped agents. |
| Agent tool safety | `core/tasks/tools.py`, `web.py` | Agents get no acting tools; memory recall removed from agents with web access; files confined to the task folder; fetches block private/loopback addresses and re-check redirects; fetched text wrapped as untrusted. |
| Deep research with verified citations | `core/tasks/research.py` | plan → investigate → review (≤2 cycles) → write → verify → revise, each stage checkpointed. Quotes checked **in code** against saved page text (exact, or ≥60 % of 6-word windows); unknown sources become `[?]`; the code writes the Sources and Method sections. |
| Routines, quiet hours | `core/routines/engine.py`, `rules.py` | Triggers: time, startup, idle-after-N. Actions: say / prompt / task / builtin; output voice / panel / silent. Grace window per kind (missed ones are skipped forward). Quiet hours hold back "quiet" routines; exact reminders still fire. JSON persistence. |
| Proactive check-ins, news watch | `actions/proactive.py`, `background_monitor.py` | Silence ≥900 s + cooldown; one headline per topic per day with change detection. |
| Undo | `core/undo.py` | In-memory stack of 10 `(label, reverse())` entries pushed by reversible actions. |
| Human approval | `core/confirm.py` | Irreversible actions (shutdown, restart, Wi-Fi) wait for a HUD button (90 s timeout); the model never holds a confirmation token. |
| Tool outcome contract | `core/outcome.py` | Tools return `done / unverified / failed / started / ask` as key=value lines, external text wrapped by `untrusted()`. |
| Providers + fallback | `core/gemini.py`, `providers/*` | FAST / SMART / SEARCH ladders with per-error cooldowns (quota 5 min, unavailable 30 min, gone 6 h). OpenAI-compatible provider (Ollama, LM Studio, vLLM, Groq) joins as a rung; `tier`/`brief` tool metadata trims the tool list for small models; prompt-mode fallback for models without tool calling. |
| Offline STT/TTS (optional) | `providers/stt_whisper.py`, `tts_piper.py` | faster-whisper + Piper; energy-based end of turn (700 ms); sentence-by-sentence speech; `<think>` filtering. |
| Wake word, echo guard | `core/wake_word.py`, `core/echo.py` | openWakeWord "hey_jarvis" on the shared mic; 8-band spectral self-echo comparison with an adaptive threshold. |
| Screen + computer control | `core/screenview.py`, `screenact.py` | Accessibility tree first, vision fallback; refuses password fields and its own window. |
| Browser automation | `actions/browser_control.py` | Playwright persistent context on the user's profile. |
| Hardware monitor | `actions/system_monitor.py` | psutil + NVML thresholds with cooldowns (polled; alerts spoken via the model). |
| Phone dashboard | `dashboard/server.py` | FastAPI, QR pairing, 12 h tokens, command queue, mic stream, uploads. |
| Clipboard panel | `gui/overlays.py` | Translate / summarise / explain / fix templates. |

**Not as claimed:** the README's messaging/e-mail/Telegram plugins are missing (`plugins/` holds only a template while `core/cloud.py` imports two of them).

**Risks seen:** plain-text keys (also in `.broken-*` backups); dashboard on 0.0.0.0 over HTTP by default, key in a URL, non-expiring device tokens, 500 MB uploads of any type; `dev_agent` runs generated code and `pip install`s whatever the model names; unescaped window titles in PowerShell strings; plugins run in-process with full rights; SSRF gaps (DNS rebinding).

## 2. Mark-XXXIX-OR ("OR" = OpenRouter)

**Architecture.** Python + PyQt6; Gemini Live native audio (voice "Charon") with 20 JSON-declared tools dispatched in `_execute_tool`. Secondary calls split between Gemini and an OpenRouter client.

| Feature | Files | Notes |
|---|---|---|
| OpenRouter model pool with fallback | `or_client.py` | 22 free text + 8 vision models; 2 tries each; 60 s cooldown on 429; falls through the pool. No streaming, no tool calling. |
| Multi-step agent | `agent/planner.py`, `executor.py`, `error_handler.py`, `task_queue.py` | JSON plan (≤5 steps), 3 tries per step, an LLM chooses RETRY / SKIP / REPLAN / ABORT (≤2 replans). **Broken:** references a missing `cmd_control` module; generated "fixes" run unsandboxed. In-memory queue only. |
| OS-scheduler reminders | `reminder.py` | One-shot Windows Task Scheduler XML (WakeToRun, StartWhenAvailable) — survives the app being closed. Message not escaped into XML. |
| Memory | `memory/memory_manager.py` | One JSON file, 6 categories, size caps with oldest-first pruning; after each turn a cheap YES/NO gate then JSON extraction. `forget()` exists but is not exposed. |
| Vision side-session | `actions/screen_processor.py` | 640×360 screenshot/webcam frame to a second Live session that answers aloud while the main model stays silent. |
| Browser automation | `actions/browser_control.py` | Playwright, keyword → ARIA role clicks. |
| Others | `send_message.py`, `computer_settings.py`, `file_processor.py`, `dev_agent.py` | Blind keystroke messaging; ~60 settings actions; PDF/DOCX/XLSX handling; code agent (unsandboxed). |

Web search is mostly the model's own knowledge (no search plugin on the default path). No tests.

## 3. Mark-X.1

A tutorial code drop (22 files, ~40 KB). Vosk STT (offline), Edge TTS, one OpenRouter call per turn returning `{intent, parameters, needs_clarification, text, memory_update}`, four-bucket JSON profile memory, pyautogui "open app" / "send message", SerpAPI headlines. Several parts are unwired or buggy (`needs_clarification` never read; a `re.sub` crash in web search). Useful ideas only: slot-filling across turns before acting, and a whitelisted slice of profile memory in the prompt.

## 4. AI-Assistant-for-Computer

A small hobby project (6 Python files). Groq chat with startup model selection from the live model list, Vosk STT, Edge TTS, a Tkinter face, and an OpenSky "aircraft radar" skill with fuzzy intent matching before the LLM. No license. Useful ideas only: choose models from the provider's live list so retired IDs never break the app; a cheap deterministic intent check before the LLM.

---

## Where Jarvis already stands (for comparison)

Jarvis is an Electron app with a prebuilt renderer, a Python voice engine (Pipecat; Claude Agent SDK brain for "New", Gemini Live for "Classic"), Supabase-backed account/sync/phone, and DPAPI-protected keys. It already has: Markdown skills with validation, durable reminders (Claude Code cron), SQLite/FTS5 memory with a recall agent plus inspect/edit/delete IPC, session resumption with compaction, screen control (Claude computer-tool shape with three aim modes) and an Agent S3 sidecar, awareness (idle, lock, focus), wake word and push-to-talk, a phone PWA with WebRTC calls and Web Push, a daily "Your world" brief, and a fail-closed safety hook that hard-denies a fixed list of dangerous operations. Details: `docs/history/FEATURE_GAP_ANALYSIS.md`.
