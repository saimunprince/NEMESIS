# Feature Gap Analysis

> Historical, kept for reference. This is the inventory of 2 December 2026; many gaps listed here have been closed since. Current state: `docs/history/MASTER_IMPLEMENTATION_STATUS.md`.

Sources: `docs/EXTERNAL_REPOSITORY_AUDIT.md` (reference repositories) and an inventory of this codebase (2 December 2026). Repository abbreviations: **LVII** = Mark-LVII, **XXXIX** = Mark-XXXIX-OR, **X.1** = Mark-X.1, **AAC** = AI-Assistant-for-Computer.

Priority: **P1** = high value, fits now · **P2** = valuable, after P1 · **P3** = later / optional · **—** = not adopting. Difficulty: S / M / L.

| # | Feature | Reference | Existing Jarvis | Priority | Difficulty |
|---|---|---|---|---|---|
| 1 | Persistent background tasks | LVII task engine (≤2 workers, budgets, steering) | Partial: shell commands go to background; jobs die with the brain process | P1 | L |
| 2 | Checkpointing + recovery after restart | LVII: conversation saved per round, re-queue on restart | Partial: chat sessions resume; running tasks are lost | P1 (with #1) | L |
| 3 | Deep research with verified citations | LVII research pipeline, quotes checked in code | Partial: `web_search` + "Your world" cite sources; no multi-step research, no quote verification | P1 | M–L |
| 4 | Multi-agent / specialised agents | LVII agents; XXXIX planner/executor | Partial: fixed roles (voice brain, Classic desk, world brief, recall agent, computer sidecar) | P2 (via #1/#5) | M |
| 5 | Markdown-defined agents | LVII `agents/*.md` with user overrides | No (skills are Markdown; agents are code) | P1 (with #1) | M |
| 6 | Self-discovering skills/plugins | LVII actions/plugins scan | **Yes**: Markdown skills, validated, per-skill on/off | — (already better) | — |
| 7 | Scheduled routines / proactive help | LVII routines (time/startup/idle, grace windows) | **Yes** for reminders (durable cron) + awareness-based proactive speech; reminders only fire while a voice session runs | P1: fire due reminders when the engine is not running | M |
| 8 | Quiet hours + notification management | LVII quiet hours | Partial: "Stay quiet" turn-taking only; no time-based quiet hours | P1 | S–M |
| 9 | Long-term memory + semantic retrieval | LVII keyword JSON | **Ahead**: SQLite FTS5 + LLM recall agent + Claude auto memory | P3: embeddings via local Ollama | M |
| 10 | Memory inspect / edit / delete | LVII memory panel | **Yes** (memory:* and file-memory:* IPC + UI) | — | — |
| 11 | Undo / reversible actions | LVII undo stack (10 entries) | Partial: UI delete undo only; brain file edits not reversible | P1 | M |
| 12 | Human approval for sensitive operations | LVII HUD confirm button | Deliberate: owner decision (3 Nov 2026) = no confirmations, hard-deny list only | P2: **optional** setting, off by default | M |
| 13 | Multiple providers + automatic fallback | LVII ladders with per-error cooldowns; XXXIX OpenRouter pool | Partial: Anthropic / Gemini / Groq / OpenRouter keys; fallback only between Gemini models | P1 | M |
| 14 | Local LLM (Ollama / OpenAI-compatible) | LVII OpenAI-compatible rung | **No**. Owner runs Ollama 0.40.12 on the LAN (qwen3 4B/8B, "hunter"); it answers the Anthropic Messages API directly | P1 | S–M |
| 15 | Offline STT/TTS | LVII faster-whisper + Piper; X.1/AAC Vosk | No (Gemini-based) | P3 | L |
| 16 | Wake word + mic management | LVII openWakeWord + spectral echo guard | **Yes** (online recogniser) + push-to-talk + mic-in-use detection | P3: offline wake word | M |
| 17 | Session continuity | LVII resumption handles | **Yes** (SDK notebooks, compaction, last words) | — | — |
| 18 | Screen awareness / computer control | LVII accessibility-tree-first | **Yes** (three aim modes, Agent S3 sidecar, ESC abort) | P3: accessibility tree first | L |
| 19 | Hardware monitoring + alerts | LVII thresholds + cooldowns | Partial: on-demand system info; no alerts | P1 | S |
| 20 | Clipboard intelligence | LVII clipboard panel | Partial: read/write tools only | P2 | M |
| 21 | Browser automation | LVII / XXXIX Playwright | No (opens URLs; generic screen control) | P3 (new heavy dependency) | L |
| 22 | Remote dashboard / phone control | LVII FastAPI dashboard | **Ahead**: hosted PWA, accounts, WebRTC + TURN, Web Push | — | — |
| 23 | Context-aware notifications, daily briefing | LVII proactive check-ins, news watch | **Yes**: daily "Your world" brief, notifications, phone push | P2: route all alerts through #8 | S |
| 24 | Runtime capability self-awareness | LVII prompt placeholders filled at start | No | P1 | S |
| 25 | Tool outcome contract + untrusted wrapper | LVII `core/outcome.py` | Partial: tools return text; external text not marked untrusted | P2 (part of #3) | S |
| 26 | Automated tests | LVII provider harness only | **None** (smoke harness + IPC check only) | P1 | M |
| 27 | Model chosen from the provider's live list | AAC | Partial: model lists fetched for settings; fixed IDs at runtime | P3 | S |
| 28 | OS-scheduler reminders (fire while the app is closed) | XXXIX Task Scheduler XML | No | P3 (after #7) | M |
| 29 | Generated-code agents (dev agent, auto pip install) | LVII, XXXIX | Not present | — (unsandboxed; not adopting) | — |
| 30 | Keystroke messaging (WhatsApp etc.) | XXXIX, X.1 | Not present | — (blind, unconfirmed; not adopting) | — |

## Not adopting, and why

- **Code from any of the four repositories** — none has a licence that permits it (CC BY-NC or no licence).
- **Running model-generated code / auto `pip install`** — no sandbox in the references; conflicts with Jarvis's hard-deny rule against running downloaded code.
- **Blind keystroke messaging** — sends to whoever has focus; no confirmation.
- **A second local dashboard server on 0.0.0.0** — Jarvis's phone link already uses accounts, private realtime channels and HTTPS.

## Already ahead of the references

Secret storage (DPAPI), the IPC allowlist, the fail-closed safety hook, SQLite FTS5 memory with recall, skills with validation, the hosted phone app with WebRTC/TURN/Web Push, and account sync.
