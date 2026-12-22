# Implementation Roadmap

> Historical, kept for reference. This is the plan of 2 December 2026; its packages were built as Wave A. Current state: `docs/history/MASTER_IMPLEMENTATION_STATUS.md`.

Built from `docs/history/FEATURE_GAP_ANALYSIS.md`. Every item is a Jarvis-native implementation (no code copied from the reference repositories). Rules for every item: no new heavy dependencies; secrets stay in the key store; the LLM never gets unrestricted system access; existing settings and stored data keep working; nothing existing is removed.

Work is split into independent packages so they can be built in parallel. Each package lists its own files to avoid collisions; shared files (`electron/main.js`, `electron/preload.js`, `jarvis-voice/jarvis_voice/agent.py`, `config.py`, `settings.toml`) get small, additive hooks only.

## Wave 1 (P1)

### W1 — Local LLM brain (Ollama) + cross-provider fallback (#13, #14)
- **Purpose:** run the "New" voice brain on the owner's own Ollama server, and fall back to another configured brain when one fails (quota, outage).
- **Design:** Ollama ≥0.14 speaks the Anthropic Messages API (`POST /v1/messages`, verified against the owner's server 0.40.12), so the Claude Agent SDK can point `ANTHROPIC_BASE_URL` at it — no relay. New provider `ollama` in `providers.py` (check = `GET /api/tags`, model list from it), base URL setting, env builder in `agent.py`. Fallback ladder: an ordered list of configured brains with per-error cooldowns (quota 5 min, unreachable 30 s backoff), used when the current brain fails before speaking.
- **Risks:** small local models with Claude Code's large prompt are slow/weak → trimmed tool set for the `ollama` provider; LAN URL validated (http/https, no credentials in URL).
- **Accept:** with provider = ollama and model `hunter-fast:latest`, a typed turn gets a spoken/written answer; provider check lists the server's models; with a dead primary, the next rung answers and the log names the fallback.

### W2 — Hardware monitor + notification centre with quiet hours (#8, #19, #23)
- **Design:** `electron/services/notify-center.js` (single place every alert goes through: Windows notification, optional phone push, quiet hours window, per-key cooldown, urgent bypass). `electron/services/hardware-monitor.js` polls `systeminformation` every 60 s: battery ≤15 % unplugged, disk ≥95 % full, sustained CPU ≥90 % for 5 min, memory ≥92 %, CPU temperature ≥90 °C when available. Settings in `userData/notify.json`.
- **Accept:** thresholds fire once per cooldown; inside quiet hours normal alerts are held (urgent ones pass); unit tests for the rules.

### W3 — Deep research with verified citations (#3, #25)
- **Design:** `jarvis_voice/research.py` + a `deep_research` brain tool. Stages plan → search → fetch → write → verify, each saved to `Documents/Jarvis Data/research/<slug>/` (checkpointed, resumable). Fetching through a guarded fetcher (http/https only, public addresses only, redirects re-checked, size/time caps). External text wrapped as untrusted. Quotes in the draft are checked in code against saved page text; unverifiable quotes are marked; the source list is written by code.
- **Accept:** a question produces a Markdown report with numbered sources that all exist in the saved pages; a fabricated quote is flagged; tests for the verifier and the URL guard.

### W4 — Background tasks with checkpoint/resume + Markdown agents (#1, #2, #4, #5)
- **Design:** `jarvis_voice/tasks/` — a JSON task store in `Documents/Jarvis Data/tasks/`, a runner with time and round budgets, stop / steer / finish-early, re-queue of interrupted tasks on start (≤3 attempts). Agent definitions are Markdown with front-matter (`name, tools, minutes, rounds`) in `jarvis-voice/agents/` with a user folder override. Brain tools: `start_task`, `task_status`, `stop_task`. Agents get read-only/web tools only — no shell, no file writes outside their task folder.
- **Accept:** a task started, app killed, app restarted → the task continues from its last round and finishes; tests for the store, re-queue and agent parsing.

### W5 — Undo for the brain's file changes (#11)
- **Design:** before `Write`/`Edit` (and simple PowerShell `Move-Item`/`Rename-Item`/`Remove-Item` on single files), the PreToolUse hook snapshots the target into `userData`-side undo storage; an `undo_last_change` tool restores the most recent N (10) changes; the memory folder is excluded.
- **Accept:** "undo that" restores the previous file content / location; tests for snapshot and restore.

### W6 — Due reminders fire when the voice engine is not running (#7)
- **Design:** `electron/services/reminder-watch.js` reads the brain's `scheduled_tasks.json` (read-only, as today), evaluates the cron expressions, and when a one-shot or recurring reminder is due while no voice session is live, shows it through the notification centre (W2) and phone push. Remembers what it fired.
- **Accept:** a reminder due with Jarvis open but no voice session produces a notification exactly once; cron parser unit tests.

### W7 — Runtime capability self-awareness (#24)
- **Design:** `jarvis_voice/capabilities.py` builds a short, true list from the live configuration (brain/provider, tools actually given, skills on, screen control, memory, phone link, reminders) and adds it to the system prompt; a `what_can_you_do` tool returns the full list.
- **Accept:** the list changes when a skill or provider changes; tests.

### W8 — Automated tests (#26)
- **Design:** Node's built-in `node:test` for `electron/services` (no new dependency) and `pytest` (already in the voice venv, else stdlib `unittest`) for `jarvis_voice`. Scripts: `pnpm test` / `pnpm test:py`.
- **Accept:** suites run green locally and cover billing, phone push, app config, cloud-account profile, safety rules and config parsing.

## Wave 2 (P2)

- **W9 — Optional approval for irreversible actions (#12):** setting "Ask before irreversible actions", **off by default** (respects the 3 Nov 2026 decision). When on, the safety hook pauses shutdown/restart/sign-out/deleting many files and asks through an in-app banner (preload-drawn) with a 90 s timeout; the model never gets the approval token.
- **W10 — Clipboard quick actions (#20):** opt-in; when the user copies text, a small panel offers Summarise / Translate (EN↔BN) / Explain / Fix, answered by the configured brain. Clipboard content is never stored.

## Wave 3 (P3, later)

Semantic memory via a local embedding model (#9), offline STT/TTS (#15), offline wake word (#16), accessibility-tree-first screen control (#18), browser automation (#21), live model-list selection (#27), OS-scheduler reminders (#28).

## Validation (after each package and at the end)

Run `pnpm test`, `pnpm test:py`, `pnpm ipc:check`, a smoke boot (`AXE_SMOKE=1`), and the package's own acceptance steps; check the logs; confirm the installer still builds (`pnpm dist`). Nothing is committed or pushed without the owner's approval.
