# Intelligence upgrade: gap analysis and plan

Status: analysis done on 20 December 2026; wave 1 in progress on branch `intelligence`.

The owner pasted a brief asking for an "intelligence upgrade" in fourteen phases: a multi-provider
brain with a model router, eight agents under an orchestrator, self-awareness, memory, computer
use, autonomous tasks, research, coding, multimodal input, a dashboard, security, performance and
tests. The brief names another company's product; that name is not used in the code or the UI,
and nothing of that product is copied.

Seven read-only reviewers compared each requirement with the code (main at `f1f7e9e`). This file
records what they found and what is built as a result. It does not restart or rename anything
that already works.

## 1. What already exists

Of about 125 requirements checked, 72 exist as working, wired, tested code, 52 are partial and
7 are missing. By area:

| Area | Exists | Partial | Missing |
| --- | --- | --- | --- |
| Brain, model orchestration, context | 4 | 4 | 0 |
| Agents and orchestration | 7 | 6 | 1 |
| Memory | 8 | 8 | 1 |
| Computer use and tasks | 10 | 6 | 0 |
| Research and coding | 10 | 7 | 2 |
| Multimodal | 8 | 6 | 1 |
| Dashboard, security, performance, tests | 25 | 15 | 2 |

Already in place, among others: one provider adapter (Anthropic, Gemini, OpenRouter, Ollama,
Jarvis Cloud) with a fallback ladder, a circuit breaker and retired-model handling; the memory
store with provenance, supersede chains, audit and People scopes; the task engine with pause,
resume, cancel and checkpoints; screen control with action checks, approvals and the emergency
stop; deep research with quote checks; the self-awareness engine (wave A merged, wave B in
progress); skills as procedural memory.

## 2. What is built: wave 1 (small, makes existing promises true)

Each item reuses existing modules. New behaviour is behind a switch that is off by default,
except a fix to something the code already promises (marked "fix").

| Id | Item | Gap found |
| --- | --- | --- |
| I1 | State card reaches the brain | Pinned items, preferences, open promises and "last time" are built into a state card (`memory/context.js`) that nothing calls, so the brain sees them only if it decides to recall |
| I2 | Corrections and conflicts in memory | A spoken correction becomes a second active memory; `remember` does not tell the brain it replaced or contradicts an older fact; a memory the brain saved without a matching user line is stored as certain, with no marker |
| I3 | Hard forget really forgets (fix) | The forgotten text stays in `memory_events` rows |
| I4 | True usage figures | No per-model totals; cost recorded only for Claude on the user's own key; calls from research, the world brief, the soul, the visual hub and the memory digest are not in the log; cache-read tokens are not stored |
| I5 | Risky screen clicks ask first | Outside workflows, a click on a native app's Pay, Send, Delete or Uninstall button runs with no question |
| I6 | Evidence for workflow and screen steps | `workflow_report` accepts the brain's own "ok" without checking that the step's tool was called; a screen step is never checked against the expected result |
| I7 | Research reports mark what is checked | A claim cited without a quote carries no status, so a report looks more verified than it is; disagreement between sources is not checked in code |
| I8 | Git and undo safety | Destructive git commands run without asking; undo keeps only the last 10 changes and loses its history when the engine restarts |
| I9 | Page error boundary and stop-key status | A throw in one page blanks the whole window; nothing shows whether the emergency stop key is armed |
| I10 | Routing uses what is defined | The `research` and `summary` routes exist but are never used; no agent names a stronger brain; the UI does not say which brain served a turn |

## 3. Wave 2 (medium; after wave 1 and the current merges)

| Id | Item | Note |
| --- | --- | --- |
| I11 | Files the chat box already offers | Transcribe an attached audio file; PDFs for Gemini brains; attach CSV, XLSX and PPTX; use Ollama's own "vision" capability flag |
| I12 | Check a background researcher's result against the pages it fetched | Same check deep research already has |
| I13 | Token and cost limit per background task | A task is limited today only by rounds, tool calls and minutes |
| I14 | Recall fallback when wording differs | Typed lane only; measure first (it adds a model call) |
| I15 | Raise effort after a failed turn | Measure first |

The dashboard items of the brief (self-awareness status, memory report, tool availability, goals,
decision history, reflection logs) are the "Self" page of the self-awareness plan (SW-12), now
being built. Behaviour evaluation is `docs/AGENT_EVAL_PLAN.md`, also being built.

## 4. Not built, and why

- **Eight named agents under a new "core" layer.** The roles exist as tools, checks, the task
  engine and background agents. Wrapping them in new agent classes adds model calls and latency
  and no ability.
- **A router that classifies every turn by difficulty.** It adds a model call to every spoken
  turn. Routing by kind of work and raising effort after a failure cover the need.
- **A model that verifies or criticises every answer.** It doubles cost. Checks in code (quotes,
  read-backs, tool receipts) are cheaper and cannot be talked round.
- **Sub-agents spawned inside a turn**, an operating-system sandbox for shell commands, and a
  coding agent that works unattended in its own worktree: large, security-relevant changes with no
  owner request behind them.
- **Unattended long screen tasks.** Refused by the owner's decision of 19 December 2026: screen
  work runs only in a turn the user started.
- **Retention limits for facts.** The store is designed not to forget; a limit for raw
  transcripts can be added as a privacy option if wanted.
- **Video file understanding.** Later, after the audio-file tool it would reuse.
- **The second computer agent (Agent S3).** It is dead code; it is listed for removal in the
  final QA cleanup, not wired in.

## 5. Owner decisions (defaults are kept until changed)

1. `read_document` reads only inside Documents. Widen it to Downloads? Default: no.
2. The conversation brain has the user's shell rights minus the deny list. Tighten the default?
   Default: no change.
3. A monthly spend limit for the voice brain. Default: not built; usage is shown truthfully (I4).

## 6. Limits

Everything here is checked by automated tests only. Nothing is tried by hand on a real desktop,
and no accuracy or speed figure is claimed without a measurement.
