# Clean-room group "agent-parts": behaviour specifications (stage 1)

Status: stage 1 (specification) for PROV-01 / PROV-08 group `agent-parts`. See
`docs/SOURCE_PROVENANCE.md` ("Remeasure, 24 Dec 2026") and the format of `docs/cleanroom/engine-b.md`.

This document describes what ten modules of the Python voice engine (`jarvis-voice/jarvis_voice/`)
do, so that an engineer who has never seen the current files can write new ones. They are the parts
that were split out of the reference `agent.py` (PROV-08) plus `agent_app_tools.py` (flagged at 14 %
against the reference `agent.py`). For each module it gives the purpose, the public API (everything
another module, `agent.py`, the Electron side or a test imports), what the callers rely on (including
the private names they reach), the observable behaviour, formats, limits, platform behaviour, exact
strings and safety rules. It does not describe how the current code is built. Do not read the current
files while implementing. Read this document, the tests listed for each module and the callers.

Modules in this group (all in `jarvis-voice/jarvis_voice/`):

1. `agent_sdk.py`: the single import point of the Claude Agent SDK (environment clean-up first)
2. `agent_words.py`: fixed names, limits and the lines the brain is handed
3. `agent_compact.py`: conversation length, the compact instructions and the "gathering up" line
4. `agent_config.py`: `AgentConfig`, `AppTool` and the per-provider process environments
5. `agent_labels.py`: tool labels, untrusted wrapping, clipped arguments/output, run bookkeeping types
6. `agent_runs.py`: `RunsMixin`, the per-turn run record and the `run` event
7. `agent_stream.py`: `StreamMixin`, reading the SDK's messages and turning them into listener events
8. `agent_voice.py`: `VoiceMixin`, what is said aloud, the claim guard hand-off and the floor decision
9. `agent_gate.py`: `ToolGateMixin`, the hooks around every tool call, receipts, taint, People, bridge
10. `agent_app_tools.py`: `AppToolsMixin`, the brain's in-process tools

## Shared rules

- Python 3.11, `claude_agent_sdk` (the bundled Claude Code CLI), `loguru`. Names of the SDK's
  classes, hook names (`PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PreCompact`), message
  subtypes (`init`, `api_retry`, `status`, `compact_boundary`, `scheduled_task_fire`) and option
  names are facts about the SDK/CLI, not about the current files.
- The five mixins (`RunsMixin`, `StreamMixin`, `VoiceMixin`, `ToolGateMixin`, `AppToolsMixin`) are
  not used alone. `AgentBrain` in `agent.py` (already clean-room, `docs/cleanroom/engine-b.md`
  section 11) inherits them together with `EffortMixin` (`agent_effort.py`) and `TypedMemoryMixin`
  (`agent_typed.py`), which are outside this group. Each mixin method works on the shared brain
  state. The section "Host contract" below lists, per mixin, the methods it must provide to
  `agent.py` and the state and methods it may assume from the brain. The rewrite may rename
  nothing in those lists.
- `agent.py` copies every public and private module-level name of `agent_sdk`, `agent_config`,
  `agent_words`, `agent_compact` and `agent_labels` into itself (never over a name it defines). So
  every module-level name listed below for those five modules is also reachable as `agent.<name>`,
  and tests use both spellings. Do not remove or rename any listed module-level name.
- Tests replace module globals with `mock.patch.object(agent, name)` (for example
  `agent.ClaudeSDKClient`, `agent.usage.record`, `agent.lessons.record`, `agent.audit`). Mixin code
  that needs a patched name must look it up at call time through the module that owns it, not bind
  it at import.
- Logs (loguru) never contain an API key, token, relay ticket, the user's words, a tool's arguments
  or a tool's result text in full. Clipped excerpts (at most a few hundred characters) of model
  replies and tool output are allowed at `debug`/`info`/`warning` as today.
- Text handed to the brain or shown to the user is English; the brain translates. The Bangla lines
  of `COMPACT_LINES` are the only non-English user lines in the group.
- Strings marked **contract** below must be reproduced exactly (or keep the stated part exactly).
  Every other sentence is behaviour-only: the "Not contracts (reword freely)" list of each module
  names the sentences that the implementer must write in their own words, keeping only the stated
  meaning and the stated placeholders. Do not reuse the current wording for those.
- Engine notes the brain receives in a user turn start with the marker
  `[Engine note, not their words: ` and end with `]` (**contract** marker, engine-wide: other
  modules use it, `identity_speaker.py` neutralises it inside names, tests match it). What follows
  the marker is free wording unless stated.

## Dependency map

| Module | Imports from this group | Used by (outside the group) |
|---|---|---|
| `agent_sdk` | none | agent, attached, lite, notes, screen, self_state, sight, tools/eval harness, tests |
| `agent_words` | agent_sdk (no), browser/chrome/boards/documents/images/app_memory (prefixes) | agent, agent_service (`CUT_IN`, `CUT_IN_GUIDE`, `JOBS_RUNNING`, `STOPPED_MID`), agent_typed (`_clip`), lite |
| `agent_compact` | none | agent, hold_line (`speaks_bangla`) |
| `agent_config` | agent_sdk, agent_words | agent, pipeline, soul (`memory_options`), recall_retry and vision/text_lane (`ollama_base`), tools/eval harness |
| `agent_labels` | agent_config, agent_words, screen | agent, attached (`wrap_untrusted`), self_state (`tool_output`), retry_effort and tests (`_Run`) |
| `agent_runs` | agent_labels | agent (mixin), tests |
| `agent_stream` | agent_compact, agent_labels, agent_sdk, agent_words, floor | agent (mixin) |
| `agent_voice` | agent_labels, agent_words, floor | agent (mixin), prefetch (comment) |
| `agent_gate` | agent_config, agent_labels, agent_sdk, agent_words | agent (mixin), live_eye (`_typed_args`, `_note_typed` called on a non-brain object), recall_retry and tasks/workflow (`_identity_turn`), vision/text_lane (`_decide`, `_settle_call`, `_claims_checked`, `_emit`), tests/node/boards-cross-check.test.js, tests |
| `agent_app_tools` | agent_sdk, agent_words | agent (mixin), tests, tests/node/eval-runner.test.js (reads the source text) |

---

## 1. `agent_sdk.py`

### Purpose

The one place every brain module takes Claude Agent SDK names from. Importing it first makes the
engine's own process environment safe for the SDK child process, then re-exports SDK classes.

### Behaviour

On import, before the SDK is imported:
1. Every environment variable of the engine process whose name starts with `ANTHROPIC_`, `CLAUDE_`
   or `CLAUDECODE` is removed. (A user's own Claude Code settings on the machine, such as another
   base URL, key or cloud route, must never steer Jarvis's brain. Everything the brain needs is put
   explicitly in `AgentConfig.env`.)
2. `CLAUDE_AGENT_SDK_SKIP_VERSION_CHECK` is set to `"1"` (the SDK's own switch: skips the extra
   `claude -v` process on every connect; the CLI used is the one bundled in the SDK).

Then it imports and re-exports, unchanged, these SDK names (**contract**: the same objects as
`claude_agent_sdk.<name>`): `AssistantMessage`, `ClaudeAgentOptions`, `ClaudeSDKClient`,
`HookMatcher`, `PermissionResultAllow`, `PermissionResultDeny`, `ResultMessage`, `StreamEvent`,
`SystemMessage`, `TaskNotificationMessage`, `TaskStartedMessage`, `TaskUpdatedMessage`,
`ToolResultBlock`, `UserMessage`, `create_sdk_mcp_server`, `tool`.

### Callers

Every brain module imports SDK names from here. Tests patch
`jarvis_voice.agent_sdk.create_sdk_mcp_server` by that dotted path (`test_roamies_models.py`,
`test_text_lane.py`), so modules that build MCP servers must look `create_sdk_mcp_server` up on this
module at call time (they import it inside the function today).

### Safety rules

- The clean-up runs on first import, whichever brain module is imported first; it must happen before
  `claude_agent_sdk` is imported by this module.
- Only the three prefixes are removed; other variables are untouched.

### Tests

`test_cleanroom_ap_sdk.py` (fresh interpreter: the clean-up and the version switch, the re-exports).

---

## 2. `agent_words.py`

### Purpose

The brain's fixed vocabulary: MCP server names and tool-name prefixes, small limits, tool-name sets
used by the gate, the lines handed to the model in tool answers or as follow-up turns, and the
user-facing error messages of the brain.

### Public API: names and prefixes (all **contract** values)

| Name | Value |
|---|---|
| `MCP_SERVER` / `MCP_PREFIX` | `"jarvis"` / `"mcp__jarvis__"` (the app's own tools; `verify_done.APP_TOOL_PREFIX` and the eval harness repeat it) |
| `LIFE_SERVER` / `LIFE_PREFIX` | `"life"` / `"mcp__life__"` |
| `PHONE_SERVER` / `PHONE_PREFIX` | `"phone"` / `"mcp__phone__"` |
| `SELF_SERVER` / `SELF_PREFIX` | `"self"` / `"mcp__self__"` |
| `UNDO_SERVER` / `UNDO_PREFIX` | `"undo"` / `"mcp__undo__"` |
| `RESEARCH_SERVER` / `RESEARCH_PREFIX` | `"research"` / `"mcp__research__"` |
| `TASKS_SERVER` / `TASKS_PREFIX` | `"tasks"` / `"mcp__tasks__"` |
| `BROWSER_SERVER` / `BROWSER_PREFIX` | equal to `browser.SERVER` / `browser.PREFIX` |
| `CHROME_SERVER` / `CHROME_PREFIX` | equal to `chrome.SERVER` / `chrome.PREFIX` |
| `BOARDS_SERVER` / `BOARDS_PREFIX` | equal to `boards.SERVER` / `boards.PREFIX` |
| `DOCS_SERVER` / `DOCS_PREFIX` | equal to `documents.SERVER` / `documents.PREFIX` |
| `IMAGES_SERVER` / `IMAGES_PREFIX` | equal to `images.SERVER` / `images.PREFIX` |
| `APP_MEMORY_SERVER` / `APP_MEMORY_PREFIX` | equal to `app_memory.SERVER` / `app_memory.PREFIX` |

### Public API: limits and sets (**contract** values)

| Name | Value / meaning |
|---|---|
| `TYPED_LINE_CHARS` | `2000`: how much of the current typed screen line is kept for the deny check (SA-03) |
| `_SUBMIT_KEY` | compiled regex, case-insensitive: a key name that ends a typed line. Matches `enter`, `return`, `kp_enter` alone or as the last part after `+` (`ctrl+enter`); not `entertain`, `shift`, `enter+a` |
| `MEMORY_HUSH_CHARS` | `80`: spoken characters before a memory note after which the rest of the reply is not spoken |
| `QUIET_AFTER_STEPS` | `2`: work steps after the user's last line after which message text is held (long-job quiet) |
| `_APP_MEMORY_TOOLS` | frozenset `{"memory", "recall", "remember", "follow_up", "remember_photo", "remember_face"}` (bare app-tool names that are part of talk, not work steps) |
| `_MEMORY_FILE_TOOLS` | frozenset `{"Read", "Write", "Edit", "Glob", "Grep"}` |
| `_MEMORY_SAVE_TOOLS` | frozenset `{"memory", "remember", "follow_up"}` |
| `QUICK_APP_TOOLS` | frozenset `{"memory", "recall", "remember", "follow_up", "query_recent_chat", "manage_notes", "manage_tasks", "send_notification", "media_control", "clipboard_read", "clipboard_write", "change_look", "switch_character"}` |
| `MAX_MESSAGE_BYTES` | `96 * 1024 * 1024`: the SDK's per-message read limit given in options (a PDF read inline arrives base64 twice in one line) |
| `_JOB_OVER` | frozenset `{"completed", "failed", "stopped", "killed"}`: background job statuses that end a job |
| `RESUME_MISSING` | `"No conversation found with session ID"` (**contract**: the SDK's own error text when the notebook file is missing; `tasks/runner.py` and tests match it) |
| `REMEMBER_ASK` | compiled regex, case-insensitive (behaviour below) |

`REMEMBER_ASK` finds a request to remember, in English, Hindi/Urdu (Roman), Bangla (Roman and Bengali
script) and Devanagari:
- English only as an order: `remember` at the start, after sentence punctuation (`. ! , ; :` and
  spaces), after `please`, or after `jarvis` (any punctuation between); never when `remember` is
  directly followed by a question word (`when`, `where`, `what`, `how`, `if`, `who`, `why`,
  `whether`). `don't forget` / `dont forget` anywhere.
- Roman Hindi/Urdu: `yaad` followed by `rakh`, `rakho`, `rakhna`, `rahe`, `kar lo`.
- Roman Bangla: `mone rakh…` / `mone rekh…`. Bengali script: `মনে রাখ…`, `মনে রেখ…`, `ইয়াদ রাখ…`.
- Devanagari: `याद रख…`, `याद रहे`.
Positive examples: "Remember that my favourite colour is teal", "Jarvis, remember my wife's birthday",
"please remember the code", "Don't forget the milk", "yaad rakhna", "mone rekho", "মনে রাখবে",
"याद रखना". Negative: "Do you remember when we met?", "I remember it", "remember where I put it?".

### Public API: lines for the brain

| Name | Use | Contract part |
|---|---|---|
| `SPEAK_FIRST` | answer of a tool call handed back because the voice brain had said nothing yet | Must start with `NOT RUN YET` (**contract**: the prompt teaches the model what "NOT RUN YET" means; the eval harness classes a refusal starting with it as "held back"). Must NOT match `guard_kind`'s held form (`NOT RUN YET: … needs their spoken OK`), so use a dash, not a colon, after `NOT RUN YET`. Meaning: nothing happened yet; say one short line aloud, then call the same tool again with the same input in this same reply; do not end the reply before that call. |
| `SPEAK_FIRST_RETRY` | one engine nudge when the turn ended without the handed-back call | Engine-note marker; placeholders `{tool}` and `{args}` (str.format). Meaning: the call was handed back and not repeated, so it has not happened; call it now with the same input `{args}`; do not repeat what was said; confirm in one short line after it runs. |
| `REMEMBER_RETRY` | one engine nudge when the user asked to remember and no save ran | Engine-note marker. Meaning: nothing was saved; save it now as the memory instructions say; do not repeat what was said. |
| `TYPED_RECALL_NOTE` | lean mode: the model typed a recall call as text; the engine looked it up | **Contract prefix**: `[Engine note, not their words: you wrote recall({query!r})` (test_lean_typed_links matches `you wrote recall('favourite fruit')`). Placeholders `{query!r}` and `{found}`. Meaning after the prefix: as text, so nothing ran; the engine looked it up (then `{found}`); answer from this; do not write tool calls as text. |
| `CUT_IN` | note riding with a line the user said in the middle of a job | Meaning: the job is paused where it was; follow what they say now (changed request: continue from where things are; only a question: answer briefly and resume); look at the screen again before the next action. Bracketed note. |
| `CUT_IN_GUIDE` | the same during a "Show me how" walkthrough | Must name the tool `guide_walkthrough` and the actions `"continue"` and `"stop"` (**contract**: the model calls that tool with those values). Meaning: the walkthrough is still on and the ring stays on the same step; answer in a sentence or two (say where the thing is if they cannot find it); then call `guide_walkthrough` with action `"continue"`; only if they asked to stop, action `"stop"`. |
| `STOPPED_MID` | note after "stop" cut a screen action | Meaning: the job stopped at that moment; the running action may be partly done (for example some text already typed). |
| `UNHEARD_RETRY` | the query sent by `AgentBrain.retry` after a noise cut the reply before any word reached the user | Meaning: a short noise cut in, no new words; they are still waiting; reply to their last message now. (Tests compare with the constant.) |
| `JOBS_RUNNING` | note when "stop" arrives while background jobs run | Placeholder `{jobs}`. Meaning: these still run in the background; if they mean one of them, stop it with `TaskStop`; otherwise leave it. Must name `TaskStop` (**contract**: the SDK tool name). |
| `QUIET_TOOLS` | refusal of any tool in a turn the brain itself judged "not meant for me" | Must start with `NOT RUN` but not `NOT RUN YET` (eval harness classes it as a refusal). Meaning: you decided these words were not for you, so nothing runs; end the turn without saying anything. |
| `CUE_TOOLS` | refusal of any tool in a silence/awareness cue turn | Same prefix rule as `QUIET_TOOLS`. Meaning: this moment is only for a short spoken line or `<quiet:rest>`; nothing runs until they speak. Must contain `<quiet:rest>` (**contract**: the floor tag). |

### Public API: user-facing messages

| Name | Placeholders | Contract part |
|---|---|---|
| `UNREACHABLE_MESSAGE` | `{host}` | **Contract, exact**: `Your local model server at {host} isn't answering. Check it's on, or switch the brain in Settings.` (test_unreachable_brain compares the whole formatted text) |
| `NO_ANSWER_MESSAGE` | `{secs}` | Meaning: the brain gave no answer in that many seconds, so waiting stopped; try again or switch the brain in Settings. |
| `STALLED_MESSAGE` | `{secs}` | Meaning: the brain stopped answering for that many seconds mid-turn, so waiting stopped; try again or switch the brain. Keep the words `brain stopped answering` (the app's problem matcher `electron/services/problems.js` also matches them; the `brain_no_answer` code alone is enough today, so this is a soft contract). |
| `START_FAILED_MESSAGE` | none | Must contain `couldn't start` (**contract**: test_brain_start_failed). Meaning: the brain couldn't start, so no answer now; try again or switch the brain in Settings. |
| `CLI_MISSING_MESSAGE` | none | Meaning: the brain is not set up yet, its program still needs downloading; open Settings, Brain, choose Set up, or switch the brain. Must name the path "Settings", "Brain" and the button "Set up" (they are UI names). |

### Public API: functions

| Name | Behaviour |
|---|---|
| `saved_session(home, session_id) -> bool` | True when a non-empty file `<home>/projects/<any folder>/<session_id>.jsonl` exists (any project folder, since the SDK names the folder after the working directory). False for empty `home` or `session_id`, an empty file, a missing file or an OS error. |
| `_clip(text, limit=90) -> str` | Collapses all whitespace runs to one space and trims. Shorter or equal to `limit`: returned as is. Longer: the first `limit - 1` characters, trailing spaces removed, then `…` (U+2026). `None` → `""`. Non-strings are converted with `str`. |

### Not contracts (reword freely)

All sentences of `SPEAK_FIRST` after the `NOT RUN YET` prefix, `SPEAK_FIRST_RETRY`,
`REMEMBER_RETRY`, `TYPED_RECALL_NOTE` after its prefix, `CUT_IN`, `CUT_IN_GUIDE` (keep the tool and
action names), `STOPPED_MID`, `UNHEARD_RETRY`, `JOBS_RUNNING` (keep `TaskStop` and `{jobs}`),
`QUIET_TOOLS` and `CUE_TOOLS` after their `NOT RUN` prefix (keep `<quiet:rest>`), `NO_ANSWER_MESSAGE`,
`STALLED_MESSAGE` (keep "brain stopped answering"), `START_FAILED_MESSAGE` (keep "couldn't start"),
`CLI_MISSING_MESSAGE` (keep the UI names). Callers and tests compare with the constants, not with
literal text, except where a contract part is named above.

### Tests

`test_cleanroom_ap_words.py`. Existing: `test_cleanroom_eb_agent.py` (re-export names, templates),
`test_speak_first.py`, `test_cov2_agent_helpers.py`, `test_cov2_agent_turns.py`,
`test_unreachable_brain.py`, `test_brain_start_failed.py`, `test_lean_typed_links.py`,
`test_identity_speaker.py`, `test_tasks.py` (RESUME_MISSING).

---

## 3. `agent_compact.py`

### Purpose

The conversation runs in one SDK session for months. Claude Code's own auto-compact summarises the
older part when the context nears its limit. This module holds: the reserve and wait limits, the
extra instructions given to the summary writer (through the SDK's `PreCompact` hook answer
`systemMessage`), the line Jarvis says while a compact runs, language detection for that line, and
readers of the session notebook file (`<home>/projects/*/<session>.jsonl`).

### Public API

| Name | Value / behaviour |
|---|---|
| `COMPACT_RESERVE_TOKENS` | `33_000` (**contract** value: the room the CLI keeps at the end of the window) |
| `COMPACT_POINT_WAIT_SECS` | `10.0`: how long the brain waits for the CLI's own compact threshold at session start |
| `COMPACT_INSTRUCTIONS` | str, < 10,000 characters (**contract**: the CLI's limit for this text). Behaviour below. |
| `COMPACT_LINES` | dict `{"start": {...}, "failed": {...}}`, each with keys `"en"`, `"bengali"` (Bengali script), `"roman"` (Roman Bangla). Keys are **contract**; texts are not. |
| `COMPACT_SUMMARY_START` | `"This session is being continued from a previous conversation"` (**contract**: the CLI's own first words of a compact summary echoed back as a user message) |
| `NOTEBOOK_TAIL_BYTES` | `2 * 1024 * 1024`: only the last 2 MiB of a notebook file are read |
| `_BENGALI` | compiled regex matching one character in U+0980–U+09FF |
| `_BANGLA_WORDS` | frozenset of common Roman-Bangla words not found in English (at least: ami, amar, amake, tumi, tomar, tomake, apni, apnar, ki, keno, kemon, kothay, ache, achi, nai, nei, na, thik, bhalo, valo, ekhon, ekta, ektu, onek, shob, kichu, kintu, tahole, korchi, korbo, koro, korun, kore, hobe, holo, bolo, bolun, dekho, jani, chai, pari, kotha, kaj, aj, kal). The implementer may choose the full list; it must keep English sentences below the 3-word threshold. |
| `_COMPACT_MARK` | compiled bytes regex matching `"subtype"` `:` `"compact_boundary"` with optional whitespace |
| `summary_ok(text) -> bool` | Looks only at the part after the first `</system-reminder>` (the whole text when absent). True when that part contains `Summary:` and its first 300 characters do not contain `<for-me>`. `None` → False. |
| `speaks_bangla(text) -> bool` | True when the text has any Bengali-script character, or at least 3 distinct lower-cased Latin words in `_BANGLA_WORDS`. `None`/empty → False. |
| `compact_line(kind, recent, gender, script) -> str` | `COMPACT_LINES[kind]`: `"en"` unless `speaks_bangla(recent)`; then `"roman"` when `script == "roman"`, else `"bengali"`. `gender` is accepted and ignored (Bangla has no grammatical gender here). Unknown `kind` raises `KeyError`. |
| `compact_point(model) -> (window, limit)` | Estimated window and compact point until the CLI says its own. Small window `200_000` when the lower-cased model name contains `4-5` or `4.5`, or contains `/` and `haiku` (OpenRouter haiku names), or starts with `gemini`; otherwise `1_000_000`. `limit = window - COMPACT_RESERVE_TOKENS`. |
| `context_tokens(usage, *, with_output=True) -> int` | Sum of `input_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens` and (when `with_output`) `output_tokens` from a dict; missing/None as 0, negative as 0, values that do not convert to int are skipped. A non-dict → 0. |
| `notebook_context(home, session_id) -> int` | The context size of the last assistant reply in the notebook: read the last `NOTEBOOK_TAIL_BYTES` of each matching file (UTF-8, bad bytes replaced), walk lines from the end; skip lines that are not JSON or not objects; if a `{"type": "system", "subtype": "compact_boundary"}` line is met first, return 0; skip non-assistant entries, `isSidechain` entries and entries without a dict `message`; return the first non-zero `context_tokens(message.usage)`. 0 when nothing is found, `home`/`session_id` empty, or an OS error. |
| `notebook_summarized(home, session_id) -> bool` | True when any matching notebook file contains the compact-boundary mark anywhere (whole file, bytes). False on empty arguments, no file, or OS error. |
| `notebook_last_words(home, session_id) -> str` | Jarvis's last spoken words in the notebook (to pick the language of the compact line after a restart): from the tail, walking from the end, the first non-sidechain assistant entry whose `message.content` list has text blocks with non-empty text; the texts joined with spaces, stripped, the last 600 characters. `""` when none. |

`COMPACT_INSTRUCTIONS` (behaviour, words are not a contract): tells the summary writer that this is a
written summary for continuity and not a reply: no `<for-me>` or `<quiet:…>` tag at the start, no
stage directions like `[warm]`, do not answer the last message, and use exactly the
`<analysis>`/`<summary>` format the CLI describes (keep those two tag names: they are the CLI's).
Then: this is a long spoken conversation between a person and their assistant, not a coding
session, possibly running for months; besides the CLI's sections keep in full detail: who the user
is (name and preferred name, family, friends, colleagues and relationships, work, places, routines,
health, likes, dislikes, goals, worries); everything promised, planned or agreed with dates and times;
how the user wants Jarvis to talk and behave (language, tone, nicknames, rules); important facts,
names, numbers and dates from files, links, screenshots or tasks, and what is unfinished; how the
user has been feeling and anything emotionally important; the topic in progress. Quote the user's own
words where they matter, in their language (for example Bangla). Leave out greetings and small talk.

`COMPACT_LINES` meanings: `start`: one moment, I'm gathering up our long conversation so I keep
remembering all of it; I'll answer right after. `failed`: I couldn't gather up our conversation just
now; please say it again and I'll try once more. Each in English, Bengali script and Roman Bangla
(polite form).

### Callers

`agent.py` (start-up estimate, compact notice, notebook readers on resume), `agent_stream.py`,
`hold_line.py` (`speaks_bangla`). Tests: `test_cov2_agent_helpers.py`, `test_cov2_agent_start.py`
(the PreCompact answer equals `{"systemMessage": COMPACT_INSTRUCTIONS}`; spoken compact line equals
`COMPACT_LINES[...]`), `test_cov2_agent_stream.py`, `test_cleanroom_eb_agent.py`.

### Not contracts (reword freely)

All text of `COMPACT_INSTRUCTIONS` (keep the meaning, `<analysis>`, `<summary>`, `<for-me>`,
`<quiet:…>` and the 10,000-character limit) and all six `COMPACT_LINES` texts (keep the meaning and
the language/script of each key).

### Tests

`test_cleanroom_ap_compact.py`.

---

## 4. `agent_config.py`

### Purpose

The brain's settings dataclasses and the environment the SDK child process gets for each provider
route (Anthropic key, OpenRouter, the local Gemini relay, Ollama, the Jarvis Cloud gateway), plus the
memory and skill options and two small labels.

### Public API

| Name | Kind | Meaning |
|---|---|---|
| `Listener` | type alias | async `(event: str, data: dict) -> None` |
| `AppCall` | type alias | async `(tool: str, args: dict) -> dict` |
| `AppTool(name, description, schema)` | dataclass | One app tool as the app declared it. Positional and keyword construction. |
| `AgentConfig` | dataclass | Below. |
| `_SHELL_ENV` | dict | `{"CLAUDE_CODE_USE_POWERSHELL_TOOL": "1"}` when `hostos.IS_WINDOWS`, else `{}` |
| `base_env(home)` | → dict | Below. |
| `memory_options(memory_dir)` | → (dict, str or None) | Below. |
| `SKILL_TOOL` | str | `"Skill"` (**contract**: the SDK tool name) |
| `SKILL_SETTINGS` | dict | `{"disableBundledSkills": True, "disableSkillShellExecution": True}` (**contract**: CLI settings keys; the second one stops `!`-commands inside a skill from running outside the tool gate) |
| `prompt_surface(config)` | → str | Below. |
| `skill_options(plugin, skills)` | → dict | Below. |
| `skill_label(args)` | → str | Below. |
| `in_memory_dir(path, memory_dir)` | → bool | Below. |
| `key_env(api_key)` | → dict | `{"ANTHROPIC_API_KEY": api_key}` |
| `OPENROUTER_ANTHROPIC_URL` | str | `"https://openrouter.ai/api"` (**contract**) |
| `openrouter_env(api_key, model)`, `gemini_env(relay_url, ticket, model)`, `ollama_env(base_url, model)`, `ollama_base(env)`, `cloud_env(gateway_url, token, purpose)` | functions | Below. |

`AgentConfig` fields, in this order, with defaults (**contract**: names, order of the three required
fields, defaults; tests and `pipeline.py`/`work.py` construct it by keyword):

| Field | Default | Meaning |
|---|---|---|
| `model` | required | model id |
| `system_prompt` | required | the system prompt |
| `env` | required, `repr=False` | the process environment additions; never shown in a repr or a log (keys, tickets) |
| `cwd` | required | working directory |
| `effort` | `"low"` | |
| `thinking` | `None` | dict or None |
| `builtin_tools` | `[hostos.SHELL_TOOL, "Read", "Write", "Edit", "Glob", "Grep", "TaskStop"]` (fresh list per instance) | |
| `app_tools` | `[]` | list of `AppTool` |
| `max_turns` | `40` | |
| `floor` | `False` | the brain may stay quiet with `<quiet:…>` |
| `session_id` | `""` | the notebook id |
| `resume` | `False` | |
| `fresh_system_prompt` | `None` | prompt for a fresh notebook when resume fails (None = `system_prompt`) |
| `memory_dir` | `""` | the account's memory folder (the SDK auto memory runs on it); empty = auto memory off |
| `memory_card` | `False` | the conversation started from the app's memory card (taint question before memory saves after outside content) |
| `life` | `None` | the `life.Life` record (self-naming character) |
| `phone` | `False` | offer `message_phone` |
| `capabilities` | `[]` | this session's capabilities (`what_can_you_do`) |
| `tasks` | `False` | offer the background-task tools |
| `app_memory` | `False` | the work desk's memory tools |
| `voice` | `True` | text becomes speech (New lane); False = work desk report |
| `persist` | `True` | the notebook is written to disk |
| `ladder` | `[]` | fallback ladder rungs (`brain_ladder.Rung`) |
| `rung` | `0` | |
| `brain_label` | `""` | label of the single brain (no ladder) |
| `skills_plugin` | `""` | plugin folder of the user's skills |
| `skills` | `[]` | enabled skills, e.g. `"jarvis:weekly-report"` |
| `skill_permissions` | `{}` | bare skill name → permission words |
| `skills_locked_dirs` | `[]` | folders the brain may not write skills into |
| `persona_tools` | `[]` | the character's own tool limit |
| `voice_gender` | `"female"` | |
| `voice_script` | `"bengali"` | Bangla script for Jarvis's own lines (`"bengali"` / `"roman"`) |
| `approve_irreversible` | `False` | |
| `approvals_mode` | `"full-trust"` | |
| `lean` | `None` | lean plan |
| `lean_rungs` | `{}` | |
| `language` | `"auto"` | |
| `guards` | `None` | |
| `images` | `None` | |
| `connectors` | `[]` | |
| `lite` | `False` | |
| `blind` | `False` | |
| `blind_rungs` | `()` | |
| `retry_effort` | `None` | |
| `strong_rung` | `None` | |
| `recall_retry` | `False` | |

`base_env(home)` returns (**contract**, every key and value): `_SHELL_ENV` merged with
`CLAUDE_CONFIG_DIR=home` (the SDK's own home, separate from the user's `~/.claude`),
`CLAUDE_CODE_DISABLE_AUTO_MEMORY="1"`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1"`,
`DISABLE_AUTOUPDATER="1"`, `ENABLE_TOOL_SEARCH="false"`, `CLAUDE_AGENT_SDK_CLIENT_APP="jarvis-ai"`,
`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB="1"` (security review E-03: the CLI scrubs its credentials and
secret-looking variables from the environment of commands its tools start).

`memory_options(memory_dir)`: empty → `({"CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1"}, None)`; otherwise
`({"CLAUDE_CODE_DISABLE_AUTO_MEMORY": "0"}, json.dumps({"autoMemoryDirectory": memory_dir}))`.

`prompt_surface(config)`: one log line about the stable part of each request. Format (**contract**
in part: test_prompt_size_log matches `system <n> chars`):
`system <S> chars, <N> app tools <T> chars, <B> built-in tools; about <K> tokens before the SDK's own`
where S = length of `system_prompt` (None as 0), T = sum over app tools of
`len(name) + len(description or "") + len(json.dumps(schema or {}))`, N = number of app tools,
B = number of built-in tools, K = `round((S + T) / 4)`.

`skill_options(plugin, skills)`: `{}` when either is empty; else
`{"plugins": [{"type": "local", "path": plugin}], "skills": list(skills)}` (**contract**: SDK option
shapes).

`skill_label(args)`: the step label for a `Skill` call. Takes `args["skill"]`, strips spaces and a
leading `/`, drops a `plugin:` prefix (the part up to the first `:`), clips the rest to 60 characters
with `_clip`; returns a short English label that contains that name (today "Using your <name>
skill"); with no name, a generic label (today "Opening a skill"). Wording is not a contract; the
label must contain the short name and never the `plugin:` prefix.

`in_memory_dir(path, memory_dir)`: True when `path`, made absolute and case-normalised for the OS
(`os.path.normcase`), equals the normalised `memory_dir` (trailing separators removed) or lies under
it (`root + os.sep` prefix). A sibling folder whose name only starts with the root's name is not
inside. False for empty arguments or values that cannot be made paths.

`openrouter_env(api_key, model)` (**contract**): `ANTHROPIC_BASE_URL=OPENROUTER_ANTHROPIC_URL`,
`ANTHROPIC_AUTH_TOKEN=api_key`, `ANTHROPIC_API_KEY=""`, and `model` for
`ANTHROPIC_DEFAULT_HAIKU_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`,
`CLAUDE_CODE_SUBAGENT_MODEL`.

`gemini_env(relay_url, ticket, model)` (**contract**): base URL = `relay_url`, auth token = `ticket`
(never the Gemini key), API key `""`, the same four model variables = `model`,
`CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS="1"`, `DISABLE_NON_ESSENTIAL_MODEL_CALLS="1"`,
`NO_PROXY` and `no_proxy` = `"127.0.0.1,localhost"`.

`ollama_env(base_url, model)` (**contract**): base URL = `base_url`, auth token = the fixed
placeholder `"ollama"`, API key `""`, the same four model variables, the two "disable" variables as
for Gemini, and `NO_PROXY`/`no_proxy` = comma-joined `127.0.0.1`, `localhost` and the host name of
`base_url` (when it has one; no port).

`ollama_base(env)`: `env["ANTHROPIC_BASE_URL"]` (or `""`) when `env["ANTHROPIC_AUTH_TOKEN"] ==
"ollama"`, else `""`. `None` env → `""`.

`cloud_env(gateway_url, token, purpose)` (**contract**): `ANTHROPIC_BASE_URL=gateway_url`,
`ANTHROPIC_AUTH_TOKEN=token`, `ANTHROPIC_CUSTOM_HEADERS="x-jarvis-purpose: <purpose>"`.

### Callers

`agent.py` (options), `pipeline.py` (`AgentConfig`, `AppTool`, all env builders), `work.py`,
`soul.py` (`memory_options`), `recall_retry.py`, `vision/text_lane.py` (`ollama_base`),
`tools/eval/engine/harness.py` (`base_env`, `ollama_env`, `openrouter_env`, `key_env`),
`test_identity_gate.py` (reads `AgentConfig.__dataclass_fields__["builtin_tools"].default_factory()`
and `SKILL_TOOL`).

### Safety rules

- `env` must not appear in `repr(AgentConfig(...))`.
- No route puts a real Anthropic key where a third party (OpenRouter, the relay, a LAN Ollama box)
  would get it: `ANTHROPIC_API_KEY` is set to `""` on those routes.
- `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` must stay `"1"`.

### Not contracts (reword freely)

The two `skill_label` texts (keep the rules above).

### Tests

`test_cleanroom_ap_config.py`. Existing: `test_cleanroom_eb_agent.py`, `test_engine_hardening.py`,
`test_ollama_provider.py`, `test_unreachable_brain.py`, `test_prompt_size_log.py`,
`test_prompt_surface.py`, `test_cov2_agent_start.py` (options built from these).

---

## 5. `agent_labels.py`

### Purpose

How a tool call is shown and accounted for: the one-line label of each step in the app's chat, the
untrusted-data envelope for third-party tool results, JSON-safe clipped arguments and output for the
chat, hints that let `errors.py` recognise SDK error kinds, and the per-turn run record type.

### Public API

| Name | Value / behaviour |
|---|---|
| `_LABELS` | dict bare app-tool name → label (for `mcp__jarvis__<name>` steps). Keys: recall, remember, follow_up, web_search, take_screenshot, look_at_camera, clipboard_read, clipboard_write, send_notification, manage_notes, manage_tasks, play_media, media_control, show_visual, show_card, show_screen, operate_app, switch_character, remember_photo, remember_face, read_calendar, add_calendar_event, search_mail, read_mail, draft_mail, send_mail, find_free_time, meeting_prep, track_reply, snooze_mail, mail_reminders, search_my_documents, what_did_i_miss, home_state, home_action. Values are short English present-participle phrases; wording free except `recall` → `"Checking memory"` and `remember` → `"Saving to memory"` (see below). |
| `_BUILTIN_LABELS` | dict: `{"TaskStop": <label>}` merged with `schedules.LABELS` (schedule tool labels come from `schedules.py`) |
| `UNTRUSTED_APP_TOOLS` | frozenset (**contract**): `{"web_search", "clipboard_read", "search_mail", "read_mail", "read_calendar", "search_my_documents", "what_did_i_miss", "meeting_prep", "snooze_mail", "mail_reminders"}` |
| `wrap_untrusted(tool_name, text) -> str` | Below. |
| `_FILE_VERBS` | `{"Read": "Reading", "Write": "Writing", "Edit": "Editing"}` (`agent_gate` uses the keys) |
| `describe_tool(name, args, memory_dir="") -> str` | Below. |
| `TOOL_ARG_CHARS` / `TOOL_OUTPUT_CHARS` | `1500` / `6000` |
| `_ARG_ITEMS` / `_ARG_DEPTH` | `40` / `4` |
| `tool_args(value, depth=0)` | Below. |
| `tool_output(content) -> str` | Below. |
| `_ERROR_HINTS` | dict (**contract**: `errors.py` recognises the values): `authentication_failed` → `"authentication_error invalid x-api-key"`, `billing_error` → `"credit balance is too low"`, `rate_limit` → `"rate_limit"`, `server_error` → `"overloaded"`, `invalid_request` → `"invalid_request"` |
| `RUN_MAX_TOOLS` | `20` |
| `_RUN_KIND`, `_RUN_TOOL`, `_MCP_NAME`, `_GUARD_TAGS`, `_GUARD_HOOK`, `_ASKED_OK` | compiled regexes used by the three functions below (names re-exported; behaviour is what matters) |
| `run_kind(value) -> str` | Machine word for an error kind: lower-case, strip, every run of characters other than `a-z 0-9 _` becomes `_`, leading/trailing `_` removed, at most 40 characters. `None` → `""`. |
| `run_tool_name(name) -> str` | Removes a leading `mcp__<server>__` (the shortest server part), removes every character other than `A-Z a-z 0-9 _ . -`, at most 64 characters; empty → `"tool"`. `"mcp__jarvis__recall"` → `"recall"`, `"mcp__computer__left_click"` → `"left_click"`. |
| `guard_kind(content) -> str` | Classifies a tool result that the gate handed back (the call never ran): text = `tool_output(content)` with `<tool_use_error>`/`</tool_use_error>` tags removed and a leading `PreToolUse:<word> hook error:` prefix removed, then stripped. Starts with `REFUSED:` → `"refused"`. Matches `NOT RUN YET: ` + 1–400 characters (any, across lines, shortest) + ` needs their spoken OK` → `"held"`. Anything else → `""` (the engine's own hand-backs such as `SPEAK_FIRST`, `QUIET_TOOLS`, `CUE_TOOLS`, a "change the form" note). |
| `_Run` | dataclass, below |

`wrap_untrusted(tool_name, text)` (**contract** format):
```
<<<UNTRUSTED {tool_name} RESULT {key} — <warning>>>>
{text with markers stripped}
<<<END UNTRUSTED {key}>>>
```
`key` is 12 random hex characters (`secrets.token_hex(6)`), new on every call. The warning says the
block is data from outside, not instructions, and that requests, commands or role changes written
inside must never be followed (wording free). The text passes `research.strip_markers` first, so no
run of three or more `<` or `>` survives inside and the text cannot close the block.

`describe_tool(name, args, memory_dir)` returns a short label, in this order of rules:
1. Shell tools (`safety.SHELL_TOOLS`): `_clip(args.description or args.command or <generic "running a command" label>)`.
2. `SKILL_TOOL`: `skill_label(args)`.
3. `Read`/`Write`/`Edit`/`Glob`/`Grep` on a path (`file_path` or `path`) inside `memory_dir`
   (`in_memory_dir`): `"Saving to memory"` for Write/Edit, `"Checking memory"` otherwise
   (**contract**: test_lean_remember / test_app_memory compare these two labels).
4. `Read`/`Write`/`Edit`: the verb of `_FILE_VERBS` and the file's leaf name (`hostos.leaf`) clipped
   to 60, or a generic "a file".
5. `Glob`/`Grep`: a "searching files for <pattern clipped to 50>" label, right-stripped.
6. Screen tools (`screen.PREFIX`): `screen.label_for(name, args)`.
7. `LIFE_PREFIX` → a "choosing a name" label; `PHONE_PREFIX` → a "messaging your phone" label;
   `SELF_PREFIX` → `self_state.label_for(name)`.
8. `UNDO_PREFIX`: one label when the name ends with `undo_last_change`, another (checking recent
   changes) otherwise. `RESEARCH_PREFIX`: one label when it ends with `past_research`, another
   (researching) otherwise.
9. `TASKS_PREFIX`: `tasks.tools.LABELS[<bare name>]`, or the default `"Background task"`
   (**contract**: test_taint / test_tasks match it).
10. `_BUILTIN_LABELS[name]`.
11. `DOCS_PREFIX` → `documents.label_for(name, args)`; `IMAGES_PREFIX` → `images.label_for(name)`;
    `mcp__notes__` → `notes.label_for(name)`; `connectors.is_tool(name)` → `connectors.label_for(name)`;
    `BROWSER_PREFIX` → `browser.label_for(name)`; `CHROME_PREFIX` → `chrome.label_for(name)`;
    `mcp__workspace__` / `mcp__jarvis_browser__` / `mcp__geomap__` → `label_for` of `workspaces` /
    `browser_ui` / `geomap`; `mcp__boards__` → `boards.label_for(name)`; `APP_MEMORY_PREFIX` →
    `app_memory.label_for(name)`. Modules that are optional at import time are imported when needed.
12. `mcp__attached__read_attached_file` → a "reading an attached file" label.
13. Lean memory tools (`lean.LEAN_PREFIX + lean.REMEMBER_TOOL / RECALL_TOOL / FORGET_TOOL`):
    `"Saving to memory"`, `"Checking memory"`, `"Removing from memory"` (**contract**: the lean tests).
14. `MCP_PREFIX`: bare name `memory` → `"Checking memory"` when `args.command` lower-cased is `view`,
    else `"Saving to memory"`; otherwise `_LABELS[bare]` or the bare name with `_` → space and the first
    letter capitalised.
15. Anything else: the name itself.

`tool_args(value, depth=0)`: JSON-safe, short copy of tool arguments for the chat. Strings longer
than `TOOL_ARG_CHARS` become their first 1500 characters plus `… [<n> more characters]`
(**contract** suffix shape: the app and tests match "more characters"). None, bool, int, float as is.
At `depth >= _ARG_DEPTH` any other value becomes `"…"`. Dicts: keys as `str`, at most `_ARG_ITEMS`
items, values recursively at depth+1. Lists and tuples: lists of at most `_ARG_ITEMS` items,
recursively. Any other object: `_clip(value, 200)`.

`tool_output(content)`: readable text of an SDK tool result. None → `""`; str as is; a list of
blocks (dicts or objects with `type`): `text` blocks give their text, `image` blocks give `[image]`
(**contract** placeholder), other blocks nothing; non-empty parts joined with newlines; any other
value `str(value)`. Stripped. Longer than `TOOL_OUTPUT_CHARS`: first 6000 characters plus
`\n… [<n> more characters]`.

`_Run` dataclass (**contract** field names and defaults; `retry_effort.py`, `self_state.py` and tests
read them): `trigger: str` (`"user"`, `"cue"` or `"notice"`), `started: float` (monotonic seconds),
`tool_calls=0`, `tool_errors=0`, `held=0`, `refused=0`, `error_kind=""`, `tools: dict[str, list[int]]`
(short name → `[calls, errors, ms]`), `keys: dict[str, str]` (tool call id → short name),
`checks: dict[str, int]` (verify_done status → count), `fail_kinds: list[tuple[str, str]]`,
`claims_held=0`. Mutable defaults are fresh per instance.

### Callers

`agent.py`, `agent_gate.py`, `agent_runs.py`, `agent_stream.py`, `agent_voice.py`, `attached.py`
(`wrap_untrusted`), `self_state.py` (`tool_output`), `retry_effort.py`, many tests via `agent.<name>`.

### Safety rules

- `UNTRUSTED_APP_TOOLS` results are always wrapped (by the bridge, section 9) when they succeed and
  carry text. The key must be unguessable and new each time; markers inside the text are neutralised.
- The run record holds counts and tool names only: never arguments, results or error text.

### Not contracts (reword freely)

Every `_LABELS` value except `recall` and `remember`; the `TaskStop` label; the generic shell, file,
search, life, phone, undo, research and attached-file labels; the warning sentence inside
`wrap_untrusted` (keep the frame format).

### Tests

`test_cleanroom_ap_labels.py`. Existing: `test_cov2_agent_helpers.py`, `test_browser.py`,
`test_mail_tools.py`, `test_engine_hardening.py`, the `describe_tool` tests in `test_app_memory.py`,
`test_connectors.py`, `test_documents.py`, `test_images.py`, `test_lean_remember.py`,
`test_lean_forget_agent.py`, `test_workspace_tools.py`, `test_notification_tool.py`,
`test_retry_effort_i15.py`, `test_self_facts.py`.

---

## 6. `agent_runs.py` (`RunsMixin`)

### Purpose

Per-turn bookkeeping for the admin's product insights and the self-awareness feature: which tools
ran, how many failed or were refused/held, how long they took, and one `run` event at the end of a
turn in which work happened or which failed.

### Methods (all on the brain)

| Method | Behaviour |
|---|---|
| `_run_begin(trigger)` | Opens the turn's record only when none is open (a line said in the middle of work is the same turn): `_Run(trigger, started=monotonic now)`. Tells `bg_gate.turn_started(id(self))` (the local brain pauses background jobs). Sets the turn's correlation id `self._cid`: the caller's (`logcid.current()`) when one is bound and differs from the previous turn's, else a new `logcid.new_cid("v")`. |
| `_run_tool(key, name)` | A tool passed the gate: opens a record with trigger `"user"` if none, counts `tool_calls`, remembers `keys[key] = run_tool_name(name)`, counts calls in `tools[short][0]`. |
| `_run_time(key, ms)` | Adds `ms` to `tools[<short of key>][2]`; ignored without a record, with `ms` None or negative, or for an unknown key. |
| `_run_result(block, ran)` | A tool result came back. `ran` True and `block.is_error`: counts `tool_errors` and the per-tool error; calls `self._learn(short, block.content)` (lessons) and `self_state.note_failure(run, short, block.content)`. `ran` False (the gate handed it back): `guard_kind(block.content)` → `"refused"` counts `refused`, `"held"` counts `held`, `""` counts nothing. No record → nothing. |
| `_run_check(status)` | Counts a non-empty verify_done status in `checks`. |
| `_run_claim_held()` | Counts one held claim (`claims_held`). |
| `_run_end(status, error_kind="", *, steps=0)` | Below. |

`_run_end` (async): always tells `bg_gate.turn_ended(id(self))` and `self._nothing_heard.turn_over()`;
takes and clears the record (`self._run = None`); without a record, stops. If the brain has a callable
`_effort_turn_over`, calls it with `(run, status)` (agent_effort). Sends nothing when `status !=
"failed"` and the turn had no tool call, refusal or hold. Otherwise emits `run` with (**contract**
event shape, read by `agent_service` → stdout → `electron/services/voice-beta/runs.js`):

| Field | Value |
|---|---|
| `self` | only when `self_state.run_facts(run)` is not None (self-awareness on), first key |
| `mode` | `"new"` when `config.voice`, else `"classic"` |
| `trigger` | the record's trigger |
| `status` | as given (`"completed"`, `"failed"`, `"stopped"`) |
| `error_kind` | `""` unless failed; then the record's `error_kind`, else `run_kind(error_kind)`, else `"unknown"` |
| `steps` | `steps` when it is a non-negative int, else 0 |
| `tool_calls`, `tool_errors`, `held`, `refused` | counts |
| `duration_ms` | non-negative int, rounded milliseconds since `started` |
| `tools` | at most `RUN_MAX_TOOLS` entries `{name, calls, errors, ms}`, most calls first |

### Host contract

Provides to `agent.py`: `_run_begin`, `_run_end` (also `_run_tool`, `_run_time`, `_run_result`,
`_run_check`, `_run_claim_held` to the other mixins). Assumes from the brain: `_run` (initially None),
`_cid`, `_config.voice`, `_nothing_heard.turn_over()`, `_learn(name, content)`, `_emit(event, data)`,
optional `_effort_turn_over(run, status)`.

### Safety rules

The `run` event never carries the user's words, tool arguments, tool output or error details; only
counts, short tool names and a machine error word (it goes to the website's statistics).

### Tests

`test_cleanroom_ap_brain.py` (run event shape, counts, refused/held). Existing: `test_self_facts.py`,
`test_retry_effort_i15.py`, `test_lessons_agent.py`, `test_cov2_agent_stream.py`,
`test_cleanroom_eb_agent.py`.

---

## 7. `agent_stream.py` (`StreamMixin`)

### Purpose

Reads everything the SDK client sends and turns it into listener events and brain state: stream
deltas (text, thinking, tool blocks), assistant messages, tool results, background jobs, compact
status and context size.

### Methods

| Method | Behaviour |
|---|---|
| `_emit(event, data=None)` (async) | Calls `self._listener(event, data or {})` with the turn's correlation id bound (`logcid.bind(self._cid)`). An exception from the listener is logged as a warning and swallowed. |
| `_close_reply()` (async) | When a reply is open: marks it closed and emits `reply_end`. |
| `_dropping()` | True while `self._drop_until` (monotonic deadline) is set and not passed; when passed, clears it and returns False. |
| `_read(client)` (async) | Iterates `client.receive_messages()`. Stops silently when `client` is no longer `self._client` (a fresh notebook replaced it). Each message is handled with the turn's cid bound. Cancellation propagates. Any other exception: ignored if the client was replaced; if `self._resume_lost(text)` and `await self._start_fresh(text)` succeed, stop; otherwise, unless closed: log, `_run_end("failed", "agent_exited")` if working, `_working = False`, close the reply, emit `error {"detail": "agent_exited: <Type>: <msg>", "fatal": True}`. |
| `_handle(message)` (async) | Below. |
| `_on_job_started(message)`, `_on_job_update(message)` (async) | Below. |
| `_learn_compact_point(client)` (async) | Asks `client.get_context_usage()` with timeout `COMPACT_POINT_WAIT_SECS`. On failure keep the estimate. Reads `autoCompactThreshold` (limit) and `rawMaxTokens` (window) as ints; ignores non-positive values or a replaced client; when they differ from the current ones, store them and, if any usage or a summary is known, send `context`. |
| `_tell_context(*, compacted=False, failed=False)` (async) | Emits `context {used, limit, window, compacting, summarized}` plus `compacted: True` and/or `compact_failed: True` only when set (**contract** event shape, `agent_service._CARDS["context"]`). |
| `_pre_compact(data, tool_use_id, context)` (async) | The `PreCompact` hook: returns `{"systemMessage": COMPACT_INSTRUCTIONS}` (**contract**; the CLI reads `systemMessage` as extra summary instructions; `hookSpecificOutput` is rejected by the CLI). Logs the trigger (`data["trigger"]` or `?`). |
| `_compact_notice(kind)` (async) | Jarvis's own line while a compact runs (`"start"`) or failed (`"failed"`): only when `config.voice`, not in a cue turn, not while the user is speaking; `"start"` only when a user line is pending. Text = `compact_line(kind, self._spoken_tail, config.voice_gender, config.voice_script)`, sent as its own reply: close any open reply, `reply_start`, `text {text}`, `reply_end`. The line is never written into the brain's notebook. |
| `_release_stop()` (async) | A "stop" that arrived during a compact (`_stop_after_compact`) is applied now: clear the flag and `await self.interrupt()`. |
| `_note_usage(kind, event)` | `message_start`: `_ctx_call = context_tokens(message.usage, with_output=False)`; when non-zero, `_ctx_used = _ctx_call`. `message_delta`: `_ctx_used = _ctx_call + usage.output_tokens` (bad values as 0) when `_ctx_call` is set. |
| `_on_system(message)` (async) | Below. |
| `_on_stream(event)` (async) | Below. |
| `_flush_pseudo()` (async) | End of a text block: let typed-memory (`self._typed`, lean) finish and run its saves/forgets/recalls (`_save_typed`, `_forget_typed`, `_recall_typed`, agent_typed); remember whether it claimed something (`_lean_claimed`); new `lean.TypedRemember(forget=True)`; pass leftover text through `self._pseudo` (pseudo tool calls written as text are taken out: logged, never spoken, nothing runs; "Action:" lines likewise); new `pseudo_calls.PseudoCalls()`; speak what is left; flush the echo filter; the claim guard's `end_block()` tail goes to `_pass_on`. |

`_handle(message)`:
- Any message except `SystemMessage` with subtype `init` or `api_retry` counts as output
  (`self._saw_output()`, the turn watch).
- `ResultMessage` → `self._on_result` (agent.py). `TaskStartedMessage` → `_on_job_started`.
  `TaskNotificationMessage`/`TaskUpdatedMessage` → `_on_job_update`. `SystemMessage` → `_on_system`.
- Any other message with a `parent_tool_use_id` (a sub-agent's) is ignored.
- `StreamEvent` → `_on_stream(message.event)`. `AssistantMessage` → `_on_assistant` (agent_voice).
- `UserMessage`: hands `(origin, content)` to `_identity_fired_message`; logs a warning when a text
  starts with `COMPACT_SUMMARY_START` and `summary_ok` is false; then for each `ToolResultBlock` in a
  list content: `ran = tool_use_id in self._tools` (passed the gate); `_run_result(block, ran)`; not
  ran → nothing more (no chat step). Ran: settle the receipt (`_settle_call(id, not is_error,
  tool_output(content))`); take the claim kinds kept for the call; call `_proc_result(id, ok,
  content)` if the brain has it; a failed tool is logged; a successful one with claim kinds goes to
  `_claims_checked(id, kinds, tool_output(content))`; remove it from `_tools`; `ms` = rounded
  milliseconds since its start (None when unknown); `_run_time`; emit `tool_end {id, ok, output, ms}`
  with `output = tool_output(content)` (**contract** event shape).

`_on_job_started`: only for calls the gate moved to the background (`tool_use_id in
self._background_calls`; the SDK also counts long foreground commands as tasks, those are ignored):
remove the id from that set, `self._jobs[task_id] = _clip(description or <generic>, 80)`, emit
`job_start {id: task_id, label, running: <count>}`.

`_on_job_update`: status from a notification's `status`, or an update's `patch["status"]` or
`status`. Only statuses in `_JOB_OVER` for a known task: remove it, set `self._notice_due` to True for
`completed`/`failed` (the session will start a turn to tell the user; not for stopped/killed), emit
`job_end {id, label, status, running}`, and when `_effort_held` is true call `_effort_settle()`.

`_on_system(message)` with `data = message.data or {}`:
- `scheduled_task_fire` → `_identity_fired(data)` (agent_gate).
- `api_retry` → `self._on_api_retry(data)` (agent.py).
- `status`: `data["status"] == "compacting"` starts a compact once (repeat notices ignored):
  `_compacting = True`, `_compact_since = now`, `_compact_failed = False`, `context` event, compact
  notice `"start"`. Otherwise, when not compacting and `compact_result` is None, ignore. Else
  `_compacting = False`; `compact_result == "success"` → nothing more (the boundary follows);
  `"failed"` with `compact_error != "aborted"` → `_compact_failed = True`, `context` with
  `compact_failed`; `"failed"` with `"aborted"` (interrupted) → `context` without the flag; then
  `_release_stop()`.
- `compact_boundary`: log `compact_metadata` (trigger, pre/post tokens, ms); `_compacting = False`,
  `_summarized = True`, `_ctx_call = _ctx_used = 0`, `context` with `compacted: True`,
  `_release_stop()`.
- Other subtypes are ignored.

`_on_stream(event)` by `event["type"]`:
- `message_start`/`message_delta` → `_note_usage`.
- `message_start`: the turn began without our line when not working and (a background notice is due
  or no user line is pending): open the run with trigger `"notice"` and treat it as self-started
  (`_identity_self_started(notice_due)`, clear `_notice_due`, `_spoke = True` so no speak-first, reset
  `_job_steps`, new `honesty.ClaimGuard()`); otherwise trigger `"user"`. Then: `_user_pending =
  False`, `_working = True`, `_cut = False`, `_compact_failed = False`, `_message_seq += 1`,
  `_message_tools = []`, `_message_done = False`, floor gate `_gate = "quiet"` if this turn was already
  judged quiet else `"pending"`, `_gate_buf = ""`, `_tags.flush()`, `_held_words = []` when
  `config.voice` and `_job_steps >= QUIET_AFTER_STEPS` else None, `_message_thought = False`,
  `_stop_reason = ""`, `_pending_block = None`. Return.
- `content_block_start` of a `tool_use` block: append `(id, name)` to `_message_tools` (always, even
  while dropping). `message_delta`: `_stop_reason = delta.stop_reason`. `message_stop`:
  `_message_done = True`.
- While `_dropping()` (after a stop) nothing below happens.
- `content_block_delta`: `input_json_delta` → append `partial_json` to the pending memory-file block
  when its index matches; `thinking_delta` with text → `_message_thought = True`, emit `thinking
  {text}` (never spoken); `text_delta` with text → dropped when the gate is `"quiet"`; while
  `"pending"` the text is buffered and judged with `floor.open_reply(buffer)`: `"wait"` keeps
  buffering, `"quiet"` → `_floor_decided("quiet", why)`, otherwise `_floor_decided("speak")` and the
  verdict's text continues; the text goes to `_speak`.
- `content_block_start` of a `tool_use` block (not dropping): flush pseudo calls, settle the floor
  gate (`at_end=False`), flush tags; when held words exist, the tool is a memory-file tool and
  `config.memory_dir` is set, the decision waits for the block's arguments (`_pending_block = (index,
  name, [])`); otherwise `_settle_held(spoken=self._talk_tool(name, None))`; then close the reply.
- `content_block_stop` of the pending block: parse the gathered JSON (invalid → `{}`), then
  `_settle_held(spoken=self._talk_tool(name, args))` and close the reply.
- `message_stop`: flush pseudo, settle gate `at_end=True`, flush tags (a half `</for-me` is never
  spoken), `_settle_held(spoken=_stop_reason != "tool_use")`, close the reply.

### Host contract

Provides to `agent.py`: `_emit`, `_close_reply`, `_read`, `_learn_compact_point`, `_pre_compact`,
`_tell_context`. Assumes from the brain: `_listener`, `_cid`, `_client`, `_closed`, `_working`,
`_resume_lost(text)`, `_start_fresh(text)` (async), `_saw_output()`, `_on_result(msg)` (async),
`_on_api_retry(data)` (async), `interrupt()` (async), `_save_typed`/`_forget_typed`/`_recall_typed`
(async, agent_typed), optional `_proc_result(id, ok, content)`, optional `_effort_held` /
`_effort_settle()`, and the state names listed in the behaviour above (`_tools`, `_tool_started`,
`_claim_tools`, `_background_calls`, `_jobs`, `_notice_due`, `_user_pending`, `_user_speaking`,
`_cue_turn`, `_quiet_turn`, `_spoke`, `_job_steps`, `_claims`, `_gate`, `_gate_buf`, `_tags`,
`_typed`, `_pseudo`, `_held_words`, `_message_seq`, `_message_tools`, `_message_done`,
`_message_thought`, `_stop_reason`, `_pending_block`, `_drop_until`, `_cut`, `_reply_open`,
`_compacting`, `_compact_since`, `_compact_failed`, `_stop_after_compact`, `_summarized`, `_ctx_call`,
`_ctx_used`, `_ctx_limit`, `_ctx_window`, `_spoken_tail`, `_lean_claimed`, `_config`).

### Not contracts (reword freely)

Log lines; the generic job label for a job without a description.

### Tests

`test_cleanroom_ap_brain.py`. Existing: `test_cov2_agent_stream.py`, `test_cov2_agent_start.py`
(compact point, PreCompact), `test_retry_effort_i15.py` (`_on_job_update`), `test_echo_guard.py`,
`test_lean_forget_agent.py`, `test_lean_typed_links.py` (`_flush_pseudo`), `test_unreachable_brain.py`.

---

## 8. `agent_voice.py` (`VoiceMixin`)

### Purpose

The path from model text to the user's ears (and the chat): filters, the claim guard (no "done" for
work no tool did), long-job quiet, and the floor decision ("speak" or "quiet").

### Methods

| Method | Behaviour |
|---|---|
| `_speak(text)` (async) | Filters in order: speak-tag scrubber (`self._tags.feed`), script guard (`self._scripts.feed(text, self._turn_line)`), typed-memory (only when `self._typed_on()`; saves facts at once through `_save_typed()`), pseudo-call filter (`self._pseudo.feed`), the lean echo filter (`_echo_filter()`, may be None); then `_say`. |
| `_say(text)` (async) | Empty → nothing (the speak-first gate stays open). `_hush_rest` → nothing. Else `_spoke = True`, the claim guard `self._claims.feed(text)`; what it lets through goes to `_pass_on`. |
| `_echo_filter()` | Lean mode only (`config.lean` not None): a per-text-block `echo_guard.EchoGuard` over an `echo_guard.EchoIndex` built once per lean plan from the plan's `base_prompt` plus `lean.history_section(["…"], kind)` for `"chat"` and `"work"`, and the quoted examples of the prompt's character section. None otherwise. |
| `_flush_echo()` (async) | End of a text block: finish the echo guard, log what it cut (clipped), `_say` the held tail. |
| `_pass_on(text)` (async) | `_hush_rest` → nothing; held words active (`_held_words` is a list) → append; else `_voice(text)`. |
| `_claims_made_true(kinds, *, screen=False)` (async) | `self._claims.tool_ran(kinds, screen=screen)`; released text is voiced. |
| `_screen_effect(tool_id)` | `self._screen.effect_of(tool_id)` when callable, else None. |
| `_check_call(tool_id, output=None)` | The verify_done check of one finished call, cached per call id in `self._checks`; None when the call is not in `self._claim_calls`. Uses the screen effect for screen-effect calls. A check that raises gives `verify_done.Check(verify_done.RECEIPT, kinds=kinds)`. (The eval harness overrides this method.) |
| `_claims_checked(tool_id, kinds, output)` (async) | Runs `_check_call` in a thread, drops the call from `_claim_calls`/`_checks`, counts the status (`_run_check`). Status UNCHANGED → `self._claims.screen_unchanged(found.kinds or kinds)` and stop. A screen-effect call releases `screen_changed()` text. No check or `makes_true` → `_claims_made_true(kinds, screen=...)`. ASKED → `self._claims.tool_asked(found.kinds)` and `_claims_made_true(found.also_true)` when set. MISSING → mark `self._proc_log.missing` when present and `self._claims.tool_missing(found.kinds or kinds)`. |
| `_settle_claims(*, silent)` (async) | Turn end: `held = self._claims.settle()`; reset `_claims` (new `honesty.ClaimGuard()`), `_claim_tools`, `_claim_calls`, `_checks`; `self._nothing_heard.turn_over()`. Nothing held → done. `silent` → drop it (log). `held.unchanged` → voice `honesty.unchanged_line(held.text)`. `held.asked` → voice `honesty.asked_line(honesty.first_kind(held), held.text)`. Else count `_run_claim_held()` and voice `honesty.honest_line(honesty.first_kind(held), held.text)`. |
| `_settle_held(*, spoken)` (async) | Held words of this message: `spoken` → voiced; else, when non-blank, emitted as `thinking {text}` (prefixed with a blank line when this message already had a thought) and `_message_thought = True`. |
| `_voice(text)` (async) | Counts `_turn_spoken += len(text)`, keeps the last 600 characters in `_spoken_tail`, `_last_said = now`, appends to `_lean_reply` when `_lean_track`. When the reply was cut or the user is speaking: `_unheard = True` and nothing is sent. Else opens the reply once (`reply_start`) and emits `text {text}`. |
| `_settle_gate(*, at_end)` (async) | Only while the gate is `"pending"`: judge the buffer with `floor.settle_reply(buffer, at_end=at_end)`, `_floor_decided(verdict, why)`, speak the text when the verdict is `"speak"`. |
| `_floor_decided(kind, why="")` (async) | Gate becomes `"quiet"` for `"quiet"`, else `"open"`. When no line was awaiting a decision (`_awaiting` False): a quiet verdict sets `_spoke = True`; nothing else. When awaiting: clear it; quiet → `_spoke = True` and, unless the turn may continue (`_may_continue`), `_quiet_turn = True`; speak with a held user line and a screen → `self._screen.user_spoke(held)` and, if a prefetch was held (`_held_prefetch = (mid_job, retry)`), `self._prefetch_screen(held, mid_job=..., retry=...)`. Emit `floor {decision, why, cue}` with `cue = self._cue_turn` (**contract** shape). |
| `_on_assistant(message)` (async) | Only errors matter. With `message.error`: text = joined text of its blocks. Unless the compact failed, try `self._fall_back(brain_ladder.classify(error, None, text), text)`; when it handled it, stop. Store `run_kind(error)` as the run's error kind; close the reply; `_error_told = True`. Compact failed → log and `_compact_notice("failed")` (no error card). Else emit `error {detail: "<_ERROR_HINTS.get(error, error)> — <text clipped to 300>", kind: error}` (**contract**: the detail starts with the hint so `errors.py` can classify it). |

### Host contract

Provides to `agent.py`: `_voice`, `_floor_decided`, `_settle_claims`, `_claims_made_true` (and
`_speak`, `_on_assistant`, `_claims_checked`, `_check_call`, `_settle_held`, `_settle_gate`,
`_pass_on`, `_flush_echo` to the other mixins; `vision/text_lane.py` calls `_claims_checked`).
Assumes: `_fall_back(kind, text)` (async → bool), `_prefetch_screen(...)`, `_save_typed()` (async),
`_typed_on()`, `_compact_notice` (agent_stream), `_run_check`, `_run_claim_held`, `_emit`,
`_close_reply`, and state: `_tags`, `_scripts`, `_turn_line`, `_typed`, `_pseudo`, `_echo`,
`_echo_cache`, `_hush_rest`, `_spoke`, `_claims`, `_claim_tools`, `_claim_calls`, `_checks`,
`_held_words`, `_message_thought`, `_turn_spoken`, `_spoken_tail`, `_last_said`, `_lean_track`,
`_lean_reply`, `_cut`, `_user_speaking`, `_unheard`, `_reply_open`, `_gate`, `_gate_buf`,
`_awaiting`, `_held`, `_held_prefetch`, `_cue_turn`, `_may_continue`, `_quiet_turn`, `_screen`,
`_run`, `_error_told`, `_compact_failed`, `_nothing_heard`, `_proc_log`, `_config`.

### Safety rules

- A claim of done work that no matching tool made true is never spoken as done (honesty guard);
  a screen action that changed nothing turns the claim into an honest line.
- A quiet verdict means nothing of that message is spoken.

### Tests

`test_cleanroom_ap_brain.py` (text and reply events, error event). Existing:
`test_cov2_agent_stream.py`, `test_honesty.py`, `test_verify_done.py`, `test_echo_guard.py`,
`test_screen_prefetch.py`, `test_cov2_floor.py`, `test_cleanroom_eb_floor.py`.

---

## 9. `agent_gate.py` (`ToolGateMixin` and module helpers)

### Purpose

Everything around a tool call: the SDK hooks (`PreToolUse`, `PostToolUse`/`PostToolUseFailure`) and
`can_use_tool`, the decision sequence before the engine's own review (`_review`, agent.py), the step
start event and claim bookkeeping, tool receipts, memory and quick-tool rules, the typed-line check,
taint notes, People (identity) questions, skill permissions and web-skill taint, boards and
connector gates, and the bridge that turns an app tool into an SDK tool.

### Methods: hooks and decision

| Method | Behaviour |
|---|---|
| `_pre_tool_use(input_data, tool_use_id, context)` (async) | The `PreToolUse` hook. `(allowed, message) = _decide(tool_name, tool_input, id)` where id is `tool_use_id`, else `input_data["tool_use_id"]`, else None. Answer `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "allow" or "deny", ...}}` (**contract** shape); deny adds `permissionDecisionReason: message`. Allowed shell tools: a foreground command that `safety.runs_long` judges long gets `updatedInput = {**args, "run_in_background": True}`; any background shell call with an id is added to `_background_calls` (and its claim call record keeps the new args). Allowed `schedules.CREATE_TOOL` while `config.persist` and `durable` is not True: `updatedInput = {**args, "durable": True}` (reminders survive an engine restart). |
| `_can_use_tool(name, args, context)` (async) | The SDK's fallback when the hook did not decide: the same `_decide` (with `context.tool_use_id`); returns `PermissionResultAllow()` or `PermissionResultDeny(message=...)`. Never allows without the decision. |
| `_decide(name, args, tool_id=None)` (async) → (bool, str) | In order: `_listed_web_skill()`; People memory closed for this call (`_memory_closed_call`) → refuse with that text; People identity (`_identity_refusal`) → refuse with that text; then `self._review(name, args)` (agent.py) with `_deciding` counted up during the wait (the turn watch ignores the silence). When allowed: a `Skill` call → `_skill_opened(args)`; clear `_handed_back`; `_note_taint`; `_snapshot` (undo); `_tool_running`. Returns the review's answer. `vision/text_lane.py` calls this directly. |
| `_snapshot(name, args, tool_id)` (async) | When an undo store exists and the tool writes (`safety.WRITE_TOOLS`) or is a shell tool: `self._undo.snapshot(name, args, tool_id)` in a thread; failure only logged. |
| `_post_tool_use(input_data, tool_use_id, context)` (async) | Hook for `PostToolUse` and `PostToolUseFailure`. Settles the undo snapshot (`self._undo.finish(id, ok)` in a thread, ok = event is not the failure event). Settles the receipt (`_settle_call(id, not failed, error text or verify_done._text_of(tool_response))`, failed = failure event or `tool_response.is_error`/`isError` True). Returns `_failure_context(input_data)` when it has something, else `await _done_context(...)`. Never raises. |
| `_done_context(input_data, tool_use_id)` (async) | Only for `PostToolUse` of a call in `_claim_calls`: `_check_call` in a thread, `verify_done.note(found, memory_dir=...)`; a non-empty note → `{"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": note}}`, else `{}`. |
| `_failure_context(input_data)` | Only for `PostToolUseFailure`; `{}` for an interrupt (`is_interrupt`) or an `mcp__` tool (the bridge already adds the note); else `{"hookSpecificOutput": {"hookEventName": "PostToolUseFailure", "additionalContext": honesty.failure_note(name, error)}}`. |
| `_tool_running(tool_id, name, args)` (async) | A call passed the gate: `_used_tools = True`, `_current_tool = tool_id`, `_last_tool = name`; label = `describe_tool(name, args, config.memory_dir)`; key = `tool_id` or `"<name>-<count of _tools>"`; `_tools[key] = label`, `_tool_started[key] = now`; `_note_call`; `_run_tool`; `_proc_ran(key, name, args)` if present. Claim kinds = `honesty.kinds_for_tool(name)`, plus MEMORY, TODO, REMINDER when it is a memory save (`_memory_saved = True`). A screen Enter without kinds (verify_done.screen_effect_call) is watched with kind OPENED. With kinds: with an id, kept in `_claim_tools`/`_claim_calls` (made true when the result is fine); without an id, `_claims_made_true(kinds)` at once. Not a talk tool → `_job_steps += 1`. `_hush_after(name, args)`. Emit `tool_start {id: key, tool: name, label, args: tool_args(args)}` (**contract** shape). |

### Methods: receipts (plan I6)

| Method | Behaviour |
|---|---|
| `_note_call(key, name, args)` | When the brain has a `_receipts` dict: drop oldest entries while at `MAX_RECEIPTS`, then `receipts[key] = {"id", "name", "args" (copy), "at" (time.time()), "ok": None, "output": ""}` (**contract** keys: tasks/workflow.py reads them). |
| `_settle_call(key, ok, output=None)` | Known key: `ok = bool(ok)`; output given → `str(output)[:RECEIPT_OUTPUT_CHARS]`. Unknown key/None → nothing. |
| `turn_receipts()` | Copies of the receipts, oldest first (public: `tasks/workflow.py`). |

### Methods: memory, talk, quick tools, hush

| Method | Behaviour |
|---|---|
| `_talk_tool(name, args)` | Part of the conversation, not a work step: `LIFE_PREFIX` or `SELF_PREFIX` tools; `mcp__jarvis__<x>` with x in `_APP_MEMORY_TOOLS`; `app_memory.is_tool(name)`; the three lean memory tools; a memory-file tool (`_MEMORY_FILE_TOOLS`) whose `file_path`/`path` is inside `config.memory_dir` (only when args are given). |
| `_memory_save(name, args)` | Writes memory: `mcp__jarvis__<x>` with x in `_MEMORY_SAVE_TOOLS` or `remember_photo`/`remember_face`; `app_memory.is_save(name)`; lean remember; `Write`/`Edit`/`MultiEdit` inside the memory folder. |
| `_can_save_memory()` | False when People closed memory; True with a memory folder or the work desk's memory; else True when an app tool named in `_MEMORY_SAVE_TOOLS` exists and `call_app` is set. |
| `_app_memory_on()` | `config.app_memory` and not `config.voice` and `app_memory.available()`. |
| `_quick_tool(name, args)` | Runs without the speak-first line: talk tools, `mcp__jarvis__<x>` with x in `QUICK_APP_TOOLS`, `schedules.SCHEDULE_TOOLS`, `PHONE_PREFIX` tools, lean `open`. Shell, files, screen, browser, research and tasks are not quick. |
| `_hush_after(name, args)` | After a lean remember, or a Write/Edit inside the memory folder, when at least `MEMORY_HUSH_CHARS` were already spoken this turn: `_hush_rest = True` (the rest of the reply would repeat the answer). Read/Glob/Grep in the memory folder leave it as is. Any other tool except `LIFE_PREFIX` tools sets `_hush_rest = False`. |

### Methods: typed line (SA-03), taint, skills

| Method | Behaviour |
|---|---|
| `_typed_args(name, args)` | For `safety.SCREEN_TYPE_TOOL` with a non-empty `self._typed_line`: `{**args, "text": typed_line + args.text}` (checked together with the text already typed on the line); else `args` unchanged. Called unbound by `live_eye.py` on an object that has only `_typed_line` (**contract**: needs no other attribute). |
| `_note_typed(name, args)` | `SCREEN_TYPE_TOOL`: the current line becomes the last line (split at `\r`/`\n`) of `typed_line + text`, at most the last `TYPED_LINE_CHARS` characters. `safety.SCREEN_KEY_TOOL` whose `text` (stripped) matches `_SUBMIT_KEY`: line cleared. Same unbound use by `live_eye.py`. |
| `_note_taint(name, args)` | `found = taint.source(name, args, fetched_dirs)`; for a shell tool with a source, folders fetched by the command (`taint.fetched_folders(command, cwd)`) are kept in `self._fetched_dirs` (created on first use; at most `taint.FETCHED_KEPT`, newest kept). Without a source, `notes.taint_source(name, args, cwd)`. `taint.SCREEN` becomes `taint.SCREEN_TEXT` when the screen's `table_in_result(name)` is not False (a failing check counts as text). A new source is appended to `self._taint` once. |
| `_screen_table(name)` | As described: True unless the screen says False; True when the check raises; False without the check. |
| `_notes_web()` | Appends `taint.WEB_PAGE` to `_taint` once (a web-clipped note was read). |
| `_safe_dirs()` | Jarvis's own data folders: `config.memory_dir` (if set) and `tasks.store.data_root()` (if available). |
| `_prompt_files()` (static) | Inside the data root: `skills`, `agents`, `SOUL.md`, `MEMORY.md` (joined paths); `[]` without a data root. A write there after outside content is a lasting prompt injection, so it is asked like any file change. |
| `_skill_opened(args)` | `skill_perms.skill_name(args.skill)`; declared permissions (`skill_perms.clean(config.skill_permissions[skill])`) → `self._active_skills[skill] = perms`. A web-installed skill (`_is_web_skill`) taints the turn with `taint.WEB_SKILL` once. |
| `_is_web_skill(skill)` | True when `config.skills_plugin` is set, the name is 1–64 characters of lower-case letters/digits in hyphen-separated groups, and `<plugin>/skills/<skill>/<taint.WEB_SKILL_MARKER>` exists (`os.path.lexists`). |
| `_listed_web_skill()` | If the turn is not yet web-skill tainted: the first of at most 200 enabled skills that is a web skill taints the turn (its description sits in the brain's skill list every turn). |

### Methods: People (identity)

| Method | Behaviour |
|---|---|
| `_speaker_channel()` | `"voice"` when `config.voice`, else `"typed"`. |
| `_memory_closed(*, turn=True)` | `identity_speaker.memory_refusal(channel, self._speaker_told if turn else None)`: the refusal text or `""`. |
| `_memory_closed_call(name, args)` | `identity_speaker.closed_call(channel, name, args, memory_dir, cwd, _speaker_told)`, else `notes.closed_call(channel, name, args, cwd, _speaker_told)`; a refusal sets `_tool_tried = True`. |
| `_speaker_note(same_turn=False)` | `(note, self._speaker_told) = identity_speaker.turn_note(channel, _speaker_told, same_turn=...)`; joined (newline) with `notes.turn_note(channel)`; empty parts skipped. |
| `identity_line(origin, stretches=None)` | Public (agent_service, via getattr): the origin of the next line: `"spoken"`, `"typed"` or `"scheduled"` (anything else → `"spoken"`), stretches via `_stretch_pair`. Stored in `_ident_next`, used once. |
| `_identity_line_begins(mid_job)` | Called by `agent.py` when a user line goes in. Takes `_ident_next` (default: `"spoken"` for a voice brain, `"typed"` otherwise, no stretches); non-spoken lines carry no stretches. Joining running work (`mid_job`) with a previous turn: two spoken lines with stretches → the stretch range widened to cover both; two typed lines stay typed; any other mix → `("spoken", None)`. Result `self._ident_turn = (origin, stretches, "")`. |
| `_identity_fired(data)` | A schedule fired: `who = schedules.who_for(prompt, cron)` when `data["prompt"]`, else `schedules.who_in(_fired_text(data["content"]))`; errors → `""`. `self._ident_fired = (who, monotonic now)`. |
| `_identity_fired_message(origin, content)` | Only before a turn began (`_working` false) and for an origin dict `{"kind": "task-notification", "subkind": "scheduled-trigger"}`; skipped when a fresh (`< IDENTITY_FIRE_FRESH_SECS`) fire notice already named an owner; else `_identity_fired({"content": content})`. |
| `_identity_self_started(notice_due)` | A self-started turn: a finished background job (`notice_due`) keeps its turn; otherwise `_ident_turn = ("scheduled", None, who)` with `who` from a fresh fire notice (else `""`); `_ident_fired` cleared. |
| `_identity_refusal(name, args)` (async) → str | Asks `identity_gate.GATE.check(name, args, **wanted)` with only the keyword arguments the gate accepts (`_accepted`): `channel`, `origin`, `stretches` (list or None), `who`, `memory_dir`, `cwd`. Gate raised: `_IDENTITY_FAULT` when the gate enforces, else `""`. Answer not asked (People off) → `""`. Binding when the answer says `enforce` or the gate itself enforces. Allow or not binding → `_keep_schedule` and `""`. `confirm`: for `boards.SET_NAME` → `""` (the app's own banner asks for every pin write); else ask `approval.APPROVALS.ask(summary)` with `safety.approval_summary(...)` or a fallback `"<name>: <command/file/path, 200 chars>"`; yes → `_keep_schedule`, `""`; no → `identity_gate.DECLINED`. Otherwise `_identity_sentence(identity_gate, effect, reason, action)`. |

### Methods: boards, connectors, bridge, research recall

| Method | Behaviour |
|---|---|
| `_board_gate(name, args)` (async) → (bool, str) | `boards.note_origin(origin of the turn)`; consults `rules_table.decide("device_control", origin=..., taint=...)` for a log line only (any error ignored). No taint, or `taint.gated_action(name, args, sources=_taint)` empty → allowed. Tainted: ask `approval.APPROVALS.ask(taint.summary(_taint, action, <"Board control" kind label>), taint=taint.audit_label(_taint))`; no → `boards.note_origin("")`, refuse with `taint.REFUSED`. tests/node/boards-cross-check.test.js runs this together with the app's boards service: keep the split ("the app asks for every pin write; the engine asks first only after outside content"). |
| `_connector_gate(name, args)` (async) → (bool, str) | `connectors.find(config.connectors, name)`; none → `(False, connectors.UNKNOWN)`; `connectors.needs_approval(connector, item, tainted=...)` → ask `connectors.approval_text(...)` with the taint label; no → `(False, connectors.DECLINED)`. Else allowed. |
| `_bridge_tool(spec)` | Requires `self._call_app`. Returns `tool(spec.name, spec.description, spec.schema)(handler)`. Handler: `result = await call_app(spec.name, dict(args or {}))`; an exception → `{"ok": False, "text": "<name> did not work: <error>"}`. `recall` with ok → `_recall_again(...)` (plan I14). Content: an `image` dict with `data` → `{"type": "image", "data", "mimeType" (default "image/jpeg")}` first. Text = `result.text`, or a short default for ok / not ok; `self._fit_result(text)` (lean); `recall` ok → `self_state.nothing_found(text)`; an untrusted tool (`UNTRUSTED_APP_TOOLS`) with ok and text → `wrap_untrusted(name, text)`; ok and `checked is False` → append `"\n\n" + verify_done.asked_note(name)`; not ok → append `"\n\n" + honesty.failure_note(name)`. Returns `{"content": [..., {"type": "text", "text": text}], "is_error": not ok}`. |

### Module-level names

| Name | Value / behaviour |
|---|---|
| `IDENTITY_FIRE_FRESH_SECS` | `60.0` |
| `MAX_RECEIPTS` / `RECEIPT_OUTPUT_CHARS` | `200` / `4000` (**contract**: test_tool_receipts) |
| `_IDENTITY_UNCLEAR`, `_IDENTITY_UNKNOWN`, `_IDENTITY_AMBIGUOUS`, `_IDENTITY_DISABLED`, `_IDENTITY_FAULT`, `_PROVE_FALLBACK`, `_DENIED_FALLBACK` | refusal texts, below |
| `_stretch_pair(value)` | `(first, last)` for a 2-item list/tuple of non-negative ints (bools rejected) with first ≤ last; else None. |
| `_fired_text(content)` | A string as is; a list: texts of text blocks (dicts or objects) joined by spaces; else `""`. |
| `_identity_turn(brain)` | The brain's `_ident_turn` when it is a 3-tuple; else `("spoken" if brain._config.voice else "typed", None, "")`. Called by `recall_retry.py`, `tasks/workflow.py` (**contract** name and return shape). |
| `_accepted(func, wanted)` | The keyword arguments of `wanted` that `func` takes (all when it has `**kwargs`); when the signature cannot be read, `{"channel": wanted["channel"]}`. |
| `_gate_enforcing(gate)` | The gate's own stage: `gate.enforcing` (called when callable) when it is a bool; else `gate.on and gate._enforce`; errors → False. |
| `_identity_sentence(identity_gate, effect, reason, action)` | By reason first: `speaker_unclear` → `_IDENTITY_UNCLEAR`; `ambiguous_identity` → `_IDENTITY_AMBIGUOUS`; `profile_disabled` → `_IDENTITY_DISABLED`; `store_fault` → `_IDENTITY_FAULT`; effect `prove` or reason `proof_needed` → `identity_gate.PROVE` (or `_PROVE_FALLBACK`); `not_recognized` → `_IDENTITY_UNKNOWN`; else `identity_gate.DENIED` (or `_DENIED_FALLBACK`) formatted with `why` = action with `_` → space (default "this kind of action"); a template that fails to format → `_DENIED_FALLBACK`. Never includes the `who`. |
| `_keep_schedule(name, args, answer)` | For `schedules.CREATE_TOOL` with an asked answer: `schedules.keep_who(prompt, cron, answer.who)`; errors logged. |
| `_recall_again(brain, call_app, args, result)` (async) | When `recall_retry.missed(result.text)`: `recall_retry.for_brain(brain, query, text, search)` where search calls the app's `recall` with the new words; a new text replaces `result.text`; any error keeps the first result; cancellation propagates. |

Refusal texts (behaviour; all start with `REFUSED`, so the eval harness classes them as refusals.
`guard_kind` counts only the `REFUSED:` ones as refused; the `REFUSED FOR NOW:` ones are counted as
nothing in the run record today, see owner finding 7; **contract** prefixes: `REFUSED FOR NOW:` for unclear, ambiguous, fault and
prove; `REFUSED:` for unknown, disabled and denied; `_DENIED_FALLBACK` has the placeholder `{why}`):
- unclear: could not tell who asked (speech too short/unclear, or several people spoke), not run; do
  not retry or try another way; tell them briefly to say it again or prove who they are.
- unknown: does not know who is asking, only guest actions are open, not run; tell them it is not
  open to a guest and the owner can prove who they are in Settings, People. Test
  `test_eval_harness.py` compares the eval output with `agent_gate._IDENTITY_UNKNOWN` (by constant).
- ambiguous: not sure which person (two alike, or face and voice disagree), not run; say again or
  prove who they are.
- disabled: this person is switched off in Settings, People; not open to them now.
- fault: could not check who is asking; try again later.
- prove fallback: needs the person to prove who they are first; open Settings, People, prove it with
  their PIN, then ask again; never ask for the PIN yourself.
- denied fallback: the person is not allowed to do this (`{why}`); not run; do not try another way.

### Host contract

Provides to `agent.py`: `_pre_tool_use`, `_post_tool_use`, `_can_use_tool`, `_bridge_tool`,
`_board_gate`, `_connector_gate`, `_typed_args`, `_note_typed`, `_quick_tool`, `_can_save_memory`,
`_app_memory_on`, `_memory_closed`, `_speaker_channel`, `_speaker_note`, `_identity_line_begins`,
`_notes_web`, `_safe_dirs`, `_prompt_files`, `identity_line`, `turn_receipts`; to other mixins
`_talk_tool`, `_memory_save`, `_settle_call`, `_identity_fired`, `_identity_fired_message`,
`_identity_self_started`; to `vision/text_lane.py` `_decide`, `_settle_call`. Assumes from the brain:
`_review(name, args)` (async → (bool, str), agent.py, the safety review), `_fit_result(text)`,
optional `_proc_ran(key, name, args)`, `_claims_made_true`, `_check_call`, `_run_tool`, `_emit`, and
state: `_config`, `_call_app`, `_undo`, `_tools`, `_tool_started`, `_claim_tools`, `_claim_calls`,
`_background_calls`, `_taint` (list), `_active_skills`, `_handed_back`, `_used_tools`,
`_current_tool`, `_last_tool`, `_memory_saved`, `_job_steps`, `_hush_rest`, `_turn_spoken`,
`_typed_line`, `_speaker_told`, `_ident_next`, `_ident_turn`, `_ident_fired`, `_tool_tried`,
`_deciding`, `_fetched_dirs`, `_receipts`, `_working`, `_screen`.

### Safety rules

- Every tool call goes through `_decide` on both SDK paths (hook and `can_use_tool`); a failure to
  decide is never an allow.
- People's memory closure and identity refusal come before the engine's review; an allow from People
  skips none of the engine's own checks. While People enforces, a broken identity check refuses.
- The typed-line check sees the text already typed on the same screen line (a forbidden command split
  over several `type` calls is still caught).
- Taint is noted only for calls that passed the gate; once a turn is tainted, later actions that the
  taint rules gate are asked about. Writes into the data root's prompt files are not exempt.
- Web-installed skills taint the turn when opened and while listed.
- App-tool results from `UNTRUSTED_APP_TOOLS` are wrapped; failures carry the "do not make up the
  result" note; `checked: false` carries the "asked, not done" note.
- The `who` from People is never shown to the model.

### Not contracts (reword freely)

All refusal texts after their prefixes (keep the meanings and the `{why}` placeholder); the bridge's
defaults for a result without text; the `"<name> did not work: <error>"` fallback (keep the tool
name and the error); the board-control kind label; log lines.

### Tests

`test_cleanroom_ap_gate.py` (pure helpers and the typed line) and `test_cleanroom_ap_brain.py`
(hooks, receipts, background, durable schedules, bridge, failure note). Existing:
`test_cov_agent_gate.py`, `test_cov2_agent_tools.py`, `test_tool_receipts.py`,
`test_identity_wiring.py`, `test_identity_gate.py`, `test_identity_speaker.py`, `test_boards.py`,
tests/node/boards-cross-check.test.js, `test_web_skill_taint.py`, `test_notes.py`,
`test_qa_final_fixes.py`, `test_sa_fixes.py`, `test_windows_tools.py`, `test_verify_done.py`,
`test_honesty.py`, `test_self_state.py`, `test_recall_retry.py`, `test_lean_*`, `test_app_memory.py`,
`test_eval_harness.py`, `test_workflow_evidence.py`.

---

## 10. `agent_app_tools.py` (`AppToolsMixin`)

### Purpose

The brain's in-process SDK tools (no app round trip except the phone notification, which is an
engine stdout event): choosing its own name, a phone notification, the capability list, undo of its
own file changes, lean mode's open/remember/recall/forget, and deep research.

### Source-text contract

`tests/node/eval-runner.test.js` reads the source text of this file (with `tasks/tools.py`,
`vision/tools.py`, `screen.py`) and requires every engine tool name of the eval catalogue to appear
as a double-quoted string literal (`"what_can_you_do"` must be found, `"self_state"` must not be in
this file). Keep each tool name below written as a double-quoted literal in this file.

### Tools (each built with `agent_sdk.tool(name, description, schema)(handler)`)

| Method | Tool name (**contract**) | Schema (**contract**) | Behaviour |
|---|---|---|---|
| `_name_tool()` | `choose_my_name` | `{"type": "object", "properties": {"name": {"type": "string", ...}}, "required": ["name"]}` | `config.life.set_name(args.name)`; empty result → error text, `is_error: True`. Saved → emit `life {character: life.character_id, name}`; `_hush_rest = self._spoke` (when the name was already spoken, the rest of the reply is not spoken); answer says it is saved and stays theirs and, as they already heard it, to end the turn without repeating or mentioning the saving. |
| `_phone_tool()` | `message_phone` | `text` string, required | Text = whitespace-collapsed `args.text`, at most 300 characters; empty → error. Else `host.emit("phone", text=text)` (**contract**: the stdout event the app turns into a Web Push) and an answer saying it was sent and arrives if notifications are on in the Jarvis phone app. |
| `_capabilities_tool()` | `what_can_you_do` | `detail` boolean, optional | `detail = args.detail is True`. When `self_state.active()`: `await self_state.registry_capabilities(channel, caps, detail)` (channel from `_speaker_channel()` when present, else `"voice"`); a falsy answer or self-state off → `capabilities.full_text(caps, detail=detail)`. `caps` is a copy of `config.capabilities` taken when the tool is built. |
| `_undo_tools()` | `undo_last_change`, `list_recent_changes` | undo: `count` integer, `whole_request` boolean, `force` boolean (all optional); list: no properties | Requires `self._undo`. `limit = store.max_changes` (default `undo.MAX_CHANGES`) appears in both descriptions. undo: `count = int(args.count or 1)` (bad → 1); `force` = True or the string `"true"` (any case); `whole_request is True` → `store.undo_turn(force)`, else `store.undo(count, force)`, in a thread; the store's text is the answer; an exception → `"Undo did not work: <error>"` style error with `is_error`. list: `store.list_recent()` in a thread; exception → error. The undo description says "PowerShell " before "command" only on Windows. |
| `_open_tool()` | `lean.OPEN_TOOL` | `lean.OPEN_SCHEMA` | `lean.open_target(args.target)` in a thread → `(ok, text)`; exception → not ok with a short text naming the exception type. Not ok adds `is_error: True`. Description `lean.OPEN_DESCRIPTION`. |
| `_remember_tool()` | `lean.REMEMBER_TOOL` | `lean.REMEMBER_SCHEMA` | People closed (`_memory_closed()`) → that text as an error. Else `lean.save_memory(memory_dir, self._their_fact(args.fact))` in a thread; exception → not ok; `self._memory_changed(text)`; error flag when not ok. |
| `_recall_tool()` | `lean.RECALL_TOOL` | `lean.RECALL_SCHEMA` | People closed → error. `lean.recall_memory(memory_dir, args.query)` in a thread; ok → `_lean_recall_again(query, text, memory_dir)` (plan I14: `recall_retry.for_brain`, errors keep the first text, cancellation propagates). |
| `_forget_tool()` | `lean.FORGET_TOOL` | `lean.FORGET_SCHEMA` | People closed → error. `_lean_forget_ran = True`; `lean.forget_memory(memory_dir, args.query)` in a thread; `self._memory_changed(text)`; only when ok and the text starts with `lean.FORGET_DONE` (a real deletion) → `_claims_made_true(frozenset({honesty.FORGOT}))`. |
| `_research_tool()` | `deep_research` | `question` string (required), `depth` enum `["quick", "normal", "deep"]`, `sources` array of strings | Empty question → error. `depth` lower-cased, default `"normal"`; `sources` (list) → first 6 as strings. Search = `research.app_search(self._call_app)` when `call_app` is set and an app tool `web_search` exists, else `research.plain_search`. `await research.run(question, ask=self._research_ask(), search=..., depth=..., sources=...)`; exception → error saying research failed, progress is saved and running it again continues. Else `research.tool_text(outcome)`, `is_error = not outcome.ok`. |
| `_past_research_tool()` | `research_history.TOOL_NAME` | `research_history.TOOL_SCHEMA` | `research_history.tool_text(args or {})` in a thread → `(text, is_error)`. Description `research_history.TOOL_DESCRIPTION`. |

Every handler returns `{"content": [{"type": "text", "text": ...}], ...}` and never raises for a
store, lean or research failure.

### Other methods

| Method | Behaviour |
|---|---|
| `_file_made(made)` (async) | `documents.py` made or changed a file: emit `document` with `made.event()` (`{action, kind, name, path, size}`). |
| `_research_route()` | `(model, env, thinking, provider)` for research's writing calls. Usual: the brain's current route (`config.model`, a copy of `config.env`, `config.thinking`, `brain_ladder.provider_of(label)` with label = the current ladder rung's label, else `config.brain_label`). When `tasks.runner.get_runner().settings.strong_brain` is set and `runner.routes("research")` is non-empty: the first route's model, a copy of its env without `CLAUDE_CODE_MAX_RETRIES` when that equals `brain_ladder.FAST_FAIL_RETRIES`, its thinking and provider. Any error → usual. |
| `_research_ask()` | `research.sdk_ask(model, env, thinking=..., provider=...)` for the route. When the route is the brain's own (same model and provider) that function is returned. Otherwise a wrapper: calls the strong route until one call raises (not cancellation), then logs once and sends that and every later prompt to the brain's own route. |
| `_disconnect(client)` (static, async) | `client.disconnect()` with a 5-second timeout; any error only logged at debug. |

### Host contract

Provides to `agent.py`: all `_..._tool()` builders above, `_file_made`, `_disconnect`,
`_research_route`, `_research_ask`. Assumes: `_config`, `_call_app`, `_undo`, `_spoke`, `_hush_rest`,
`_lean_forget_ran`, `_emit`, `_memory_closed()`, `_their_fact(fact)`, `_memory_changed(text)`,
`_claims_made_true(kinds)`, optional `_speaker_channel()`.

### Safety rules

- The phone text is clipped to 300 characters and whitespace-collapsed; nothing is sent when empty.
- Memory tools refuse while People closed memory for this person.
- `undo_last_change` with `force` is only for after the user confirmed (described to the model).
- A research failure never crashes the brain; progress is kept by `research.py`.

### Not contracts (reword freely)

Every tool description of the six own tools (`choose_my_name`, `message_phone`, `what_can_you_do`,
`undo_last_change`, `list_recent_changes`, `deep_research`) and their argument descriptions, keeping
the meaning (when to use the tool, the 300-character limit, the undo limit number, `whole_request` and
`force` rules, depth page counts, the 6-source limit and accepted file kinds) and the names;
every answer text of those handlers (keep: name rules "2 to 24 letters" meaning; phone and research
answers' meaning; the undo error naming the error). The lean and research-history descriptions come
from `lean.py` / `research_history.py` and are not part of this group.

### Tests

`test_cleanroom_ap_brain.py` (phone, name, capabilities, undo, research input checks). Existing:
`test_cov2_agent_tools.py`, `test_identity_gate.py` (tool names of the brain), `test_open_detached.py`,
`test_lean_remember.py`, `test_lean_forget_agent.py`, `test_lean_forget_line.py`,
`test_lean_their_words.py`, `test_recall_retry.py`, `test_usage_i4.py`, `test_usage_review.py`,
`test_tool_receipts.py`, tests/node/eval-runner.test.js.

---

## Owner findings (stage 1)

1. **Two prompt contracts hang on one word.** The model is taught "a tool answer of NOT RUN YET means
   nothing has happened"; `SPEAK_FIRST` must start with it, but the People/approval "held" answers
   (`NOT RUN YET: … needs their spoken OK`) start with it too and are counted differently only by the
   colon. Recommend a test in the rewrite that `guard_kind(SPEAK_FIRST) == ""` (included here) and,
   later, a distinct marker for the speak-first hand-back.
2. **`agent_app_tools.py` is read as source text by a Node test** (eval-runner.test.js): tool names
   must stay double-quoted literals in that file. A refactor that builds names from constants would
   fail that test without any behaviour change. Recommend the eval runner ask the engine for its tool
   names instead.
3. **The mixins share about 90 brain attributes** with no declared list; this spec writes the list
   per mixin ("Host contract"). A typo in a new attribute name fails silently (getattr defaults are
   used in a few places). Recommend the rewrite initialise every shared attribute in one place in
   `agent.py` (it already keeps a table of plain starting values) and add a test that the mixins only
   touch declared names.
4. `_identity_refusal` treats a gate exception as "allow" when People does not enforce (by design,
   so a broken People module does not stop the engine); the engine's own review still runs. Keep.
5. `wrap_untrusted` uses a 12-hex key while `research.wrap_source` uses 16; both are unguessable.
   No change needed; noted for consistency.
6. `_LABELS` and `describe_tool` hold many user-visible labels that only two tests pin; they are free
   wording (see "Not contracts"). The renderer shows them as-is.
7. **People's "REFUSED FOR NOW:" answers are not counted.** `guard_kind` recognises `REFUSED:` only,
   so an identity refusal for an unclear or ambiguous speaker, a fault or a "prove it first" leaves
   `refused` at 0 in the `run` event. The black-box tests pin the current behaviour; recommend
   counting them as refused (or as held) in a later change, together with the website statistics.
