# Clean-room group "extras": behaviour specifications (stage 1)

Status: stage 1 (specification) for six files that the remeasure of 24 Dec 2026
(`docs/SOURCE_PROVENANCE.md`, "Remeasure, 24 Dec 2026") found to carry reference wording by content,
although they have no same-name counterpart in the reference. Same format as `docs/cleanroom/pilot.md`
and `engine-b.md`.

| # | File | Share of its words in 8-word runs of one reference file |
|---|---|---|
| 1 | `electron/platform/adapters/macos/windows.js` | 73.7 % (reference `platform-utils.js`) |
| 2 | `src/renderer/services/tools/labels.ts` | 37.2 % (reference `agent.py`, its tool labels) |
| 3 | `electron/services/identity/match.js` | 25.5 % (reference `facelock-core.js`) |
| 4 | `electron/services/file-content-search.js` | 8.2 % (reference `system-handlers.js`) |
| 5 | `jarvis-voice/jarvis_voice/input_watch.py` | 12.7 % (reference `esc_guard.py`) |
| 6 | `electron/services/memory/llm-direct.js` | 9.8 % (reference `web-search.js`) |

This document describes what each file does so that an engineer who has never seen it can write a new
one. It does not describe how the current files are built. Do not open the current files, their git
history, commit `6e16a03`, or the appendices of `docs/SOURCE_PROVENANCE.md` while implementing. Work from
this document, the tests listed per file and the callers (which may be read).

## Shared rules

- Keep every export name and the shape of every return value given here; callers and tests depend on
  them.
- Each new file starts with a header line `Written from docs/cleanroom/extras.md (clean-room, <date>).`
  (Python: in the module docstring).
- "Exact" strings below are contracts (another file or a test compares them). Every other sentence
  shown to a user or the brain is **not** a contract: write your own wording. Each section ends with a
  "Not contracts" list naming the user-facing texts that exist today, so you know they may change.
- No new `process.platform` / `sys.platform` checks: use `electron/platform` / `jarvis_voice.hostos`
  (`tests/node/platform-guard-allowlist.json`, `tests/node/platform-guard*.test.js`).
- Logs never contain an API key, a user's text, a window title or which key was pressed.

---

## 1. `electron/platform/adapters/macos/windows.js`

### Purpose
On macOS, read which app and window are in front (name, title, process id, position, size). Window
titles need the Accessibility permission; without it every call fails and the caller stops asking.
Written for macOS and never run on a Mac (`docs/MACOS_SUPPORT.md`).

### Public API
`module.exports = { macGetActiveWindow }` (exactly this one export).

`macGetActiveWindow(): Promise<{ title: string, processName: string, pid: number, x: number, y: number,
width: number, height: number }>`

### Caller
`electron/services/awareness-manager.js` `_askMacEvery()` requires the module lazily on every tick
(`require('../platform/adapters/macos/windows').macGetActiveWindow()`), uses `processName`, `title`,
`pid`, and counts a rejected promise as a miss (after a number of misses it stops polling).

### Behaviour
- Runs `osascript -e '<script>'` through `child_process.exec` with an option `timeout: 10000` (ms).
  The tests replace `child_process.exec` before the module loads, so the module must call `exec`
  from `child_process` (taking it at load time is fine) with `(command, options, callback)`.
- The AppleScript asks `System Events` for the first application process whose `frontmost` is true,
  and returns, joined by the separator `||`, seven fields in this order: app name, front window title
  (empty when it cannot be read), the process's unix id, window x, window y, width, height (position
  and size default to 0 when they cannot be read). Write your own script; only these facts matter.
- The script is passed as one shell argument in single quotes; any single quote inside it is written
  as `'\''`.
- Output is trimmed and split on `||`. `title` is the window title, or the app name when the title is
  empty. `pid`, `x`, `y`, `width`, `height` are parsed as base-10 integers; anything unparsable is `0`.
- If `exec` reports an error (no permission, timeout, no osascript) the promise rejects with that error.

### Platform
macOS only; nothing in it may run at require time (the module is required only on macOS, lazily).

### Tests
`tests/node/cleanroom-extras-mac-window.test.js` (5): export list; command starts `osascript -e '` and
names `System Events` and `frontmost`; timeout 10000; parsing incl. title fallback and zeros; quoting;
rejection.

### Not contracts (reword freely)
The comments; helper names; the AppleScript's variable names and layout.

### Owner findings
1. A window title containing `||` shifts the fields (pid would read part of the title). A different
   separator (or a structured AppleScript record) would be safer; keep `||` only if no test needs it
   (only the clean-room test feeds `||`-joined output, as stand-in for `osascript`; changing the
   separator means changing that test's fake output, which the implementer may do).
2. `execFile('osascript', ['-e', script])` would avoid the shell entirely; the current tests mock
   `exec`, so keep `exec` unless the tests are updated together.

---

## 2. `src/renderer/services/tools/labels.ts`

### Purpose
A short line shown in the chat for an app tool's call when the engine sent no activity line of its own
(the tool summary row).

### Public API
`export function toolLabel(name: string): string`

### Caller
`src/renderer/services/voiceSession.ts` (the app-tool path; the summary event's `label`).

### Behaviour (contract)
- Named tools with their own label: `remember`, `recall`, `forget`, `correct_memory`, `follow_up`,
  `manage_notes`, `manage_tasks`, `web_search`, `take_screenshot`, `clipboard_read`,
  `clipboard_write`, `send_notification`, `play_media`, `media_control`, `show_visual`,
  `open_info_panel`, `show_screen`, `switch_character`. Each label is short (at most 40 characters),
  distinct from the others, and not just the tool name with spaces.
- `show_visual`'s label contains the feature name `Visual Hub`.
- Any other non-empty name: the name with every `_` replaced by a space.
- Empty name: `Tool`.

### Not contracts (reword freely, and you should)
Every current label text (for example "Saving to memory", "Checking memory", "Searching the web",
"Looking at the screen", "Finding the video", "Controlling the music", "Switching character" and the
rest). These are the derived part of this file: write new, plain, present-tense phrases. Other renderer
tests that show such phrases (`ChatPanel.test.tsx`, `MessageList.test.tsx`, `logs.test.ts`,
`workDesk.test.ts`, `voiceSession.test.ts`) feed them in as input data; they do not call `toolLabel`.
The engine has its own label table (`agent_labels.py`, another group); the two need not match.

### Tests
`src/renderer/services/tools/cleanroom-labels.test.ts` (5, vitest:
`vitest run --config src/renderer/vite.config.mts src/renderer/services/tools/cleanroom-labels.test.ts`).

### Owner findings
None.

---

## 3. `electron/services/identity/match.js`

### Purpose
"Whose face or voice is this?" among enrolled people (`docs/MULTI_USER_IDENTITY_PLAN.md` 3.1). Never a
guess: one of `recognized`, `ambiguous`, `candidate`, `unknown`. Model-independent: vectors are compared
by cosine after being scaled to unit length.

### Public API (all used by callers or tests)
`module.exports = { DEFAULTS, identify, prepareTemplates, unit, cosine, scoreAgainst, sameModel }`

Callers: `electron/services/identity/service.js`, `identity/meeting-speakers.js`,
`tools/identity-bench/score.js`; tests `tests/node/identity.test.js`, `identity-acceptance.test.js`,
`identity-bench.test.js`, `identity-evidence.test.js`, `identity-meeting.test.js`.

### `DEFAULTS` (exact values, deep-frozen: the object and both members)
- `face`: `{ dim: 128, accept: 0.5, candidate: 0.363, margin: 0.08, coherence: 0.45, minProbes: 2, maxProbes: 8 }`
- `voice`: `{ dim: 0, accept: 0.6, candidate: 0.45, margin: 0.1, coherence: 0.35, minProbes: 1, maxProbes: 4 }`
  (`dim: 0` = any size; the size is checked against the enrolled templates.)
These are first values, to be replaced by measured ones from `tools/identity-bench`.

### `unit(raw, dim?)`
Array-like of numbers (arrays, typed arrays, numeric strings) → a new plain array of unit length, or
`null` when: not array-like, length < 8 or > 4096, `dim` given (non-zero) and length differs, any entry
not finite after `Number()`, or the norm is not above 1e-6.

### `cosine(a, b)`
Dot product of two equal-length (already unit) vectors; `-1` when lengths differ.

### `scoreAgainst(probes, templates)`
For each probe, the best cosine over the templates; the score is the median of those (mean of the two
middle values for an even count). `-1` when there are no templates.

### `identify(rawProbes, people, lines)` → `{ verdict, profileId, score, runnerUp, reason }`
1. Probes: an array with `lines.minProbes`..`lines.maxProbes` entries, each made unit with `lines.dim`
   (or, when `dim` is 0, the size of the first probe). Any failure → `unknown`, reason `bad_input`,
   score 0, runnerUp 0, profileId null.
2. With more than one probe and `lines.coherence > 0`: if the lowest pairwise cosine among probes is
   below `coherence` → `unknown`, `incoherent` (score 0, runnerUp 0).
3. People: skip null entries, entries without a non-empty `templates` array, and entries whose first
   template's length differs from the probe size. Templates are used as given (callers store unit
   vectors from `prepareTemplates`). None left → `unknown`, `nobody_enrolled`.
4. Score each person with `scoreAgainst`; best and runner-up (runner-up `-1` when only one person).
5. best ≥ `accept`: if runner-up ≥ `candidate` and best − runner-up < `margin` → `ambiguous`,
   profileId null, reason `two_people_close`; else `recognized`, profileId = best's id, reason `match`.
6. Else best ≥ `candidate` → `candidate`, profileId = best's id, reason `below_accept`.
7. Else `unknown`, profileId null, reason `no_match`, with the real score and runner-up.

`score` and `runnerUp` in steps 5-7 are the raw numbers (not rounded).

### `prepareTemplates(raw, { min = 3, max = 12, dim = 0, coherence = 0.3 } = {})`
Enrolment samples → `{ ok: true, templates }` or `{ ok: false, reason }`. Count outside min..max or any
bad vector (as `unit`, with `dim`, else all the size of the first) → `bad_input`. If any sample's cosine
with the first sample is below `coherence` → `incoherent`. Templates are unit vectors with every number
rounded to 6 decimal places (`Math.round(v * 1e6) / 1e6`).

### `sameModel(stored, given)`
True only when both have a non-empty (trimmed) `name`, the names are equal, and the trimmed `version`
strings are equal (missing version = empty string, so "versioned" vs "unversioned" differ).

### Exact strings (contracts)
Verdicts `recognized`, `ambiguous`, `candidate`, `unknown`; reasons `bad_input`, `incoherent`,
`nobody_enrolled`, `two_people_close`, `match`, `below_accept`, `no_match`; the field names above.

### Safety rules
Never return `recognized` unless the accept line and the margin rule both pass; never guess when input
is malformed. No logging (the vectors are biometric data).

### Tests
`tests/node/cleanroom-extras-match.test.js` (13) plus the identity tests listed above (they must keep
passing; `identity-bench.test.js` checks measured outcomes on synthetic people).

### Not contracts (reword freely)
All comments, including the explanation of the verdicts and the SFace remark; internal helper names.

### Owner findings
1. `identify` trusts stored templates to be unit length; a template saved by other code without
   `prepareTemplates` would skew scores. Normalising templates on read would be stricter (same results
   for correctly stored data).

---

## 4. `electron/services/file-content-search.js`

### Purpose
The folder walk of the document index: list candidate files without reading them. (The old text search
that lived here was removed on 14 Dec 2026; the file name stayed.)

### Public API
`module.exports = { listFiles, LIMITS }`

- `LIMITS` = `{ maxDepth: 5, maxFilesScanned: 5000 }` (exact).
- `listFiles({ basePath, exts, isReadable = () => true, maxDepth = LIMITS.maxDepth,
  maxFiles = LIMITS.maxFilesScanned, shouldStop = () => false })` →
  `{ files: Array<{ path, size, mtimeMs }>, truncated: boolean }`

Callers: `electron/services/doc-index.js` (passes `isReadable` = the fs read policy, its own depth and
per-folder cap, and `shouldStop` from settings); `tests/node/doc-index.test.js`.

### Behaviour
- Synchronous. The base folder is depth 0; its subfolders depth 1, and so on. A folder deeper than
  `maxDepth` is not entered (with `maxDepth: 0`, only files directly in the base folder).
- Skips (never descends into, never lists) any entry whose name starts with `.`, `node_modules`,
  `__pycache__`, and every symbolic link or junction (as reported by the directory entry; links are
  never followed).
- A file is listed when its extension (lower-cased, `path.extname`) is in `exts` (compared lower-cased)
  and `isReadable(fullPath)` returns true. The policy is asked only for files that passed the name and
  extension filters. `size` and `mtimeMs` come from `lstat`; an entry that is no longer a regular file
  (or vanished) is skipped.
- Before each entry: if `maxFiles` files are already listed, or `shouldStop()` returns true, the walk
  ends and `truncated` is true.
- An unreadable or missing folder (including the base) is skipped silently; the function never throws
  for file-system errors. Order of `files` is not a contract.
- File contents are never opened.

### Safety rules
No link following (a junction to `C:\` or `/` must not widen the index); every listed file passed the
read policy (secret files such as `.env` or keys are excluded there).

### Tests
`tests/node/cleanroom-extras-file-walk.test.js` (9) and `tests/node/doc-index.test.js`.

### Not contracts (reword freely)
The comments (including the history note about the removed search).

### Owner findings
1. The file name no longer says what it does; a rename (with `doc-index.js` and its test) would be
   clearer, but the clean-room rewrite should keep the name.

---

## 5. `jarvis-voice/jarvis_voice/input_watch.py`

### Purpose
While the screen hands work (an opt-in setting, `[screen] input_watch`, off by default), notice the
user's own key presses, mouse clicks and wheel turns, also in the middle of an action, so the hands can
stop. Two listen-only low-level hooks run on their own thread; they count, never block, change or
swallow input, and never record which key. The module docstring must keep the MIT attribution to
freefall (https://github.com/walidboulanouar/freefall, commit 67d3757) for the ideas adapted from it:
listen-only hooks with their own message pump, a tag in the extra-info field to mark the agent's own
input, "count real input, ignore our own". Write the docstring in your own words.

### Public API (used by `hands.py`, `screen.py`, `live_eye.py`, `mac_desk.py` and tests)
Constants (exact values):
- `INPUT_TAG = 0x4A52564E` (put in `dwExtraInfo` of every input the hands send; `mac_desk.py` puts it in
  the event source user data).
- `HEALTH_S = 1.0`, `START_TIMEOUT_S = 2.0`.
- `WH_KEYBOARD_LL = 13`, `WH_MOUSE_LL = 14`, `HC_ACTION = 0`, `WM_QUIT = 0x0012`, `PM_NOREMOVE = 0`,
  `WM_KEYDOWN = 0x0100`, `WM_SYSKEYDOWN = 0x0104`, `WM_LBUTTONDOWN = 0x0201`, `WM_RBUTTONDOWN = 0x0204`,
  `WM_MBUTTONDOWN = 0x0207`, `WM_XBUTTONDOWN = 0x020B`, `WM_MOUSEWHEEL = 0x020A`,
  `WM_MOUSEHWHEEL = 0x020E`.
- `USER_KINDS`: frozenset of the eight key-down / button-down / wheel messages above. Pointer moves and
  key/button ups are not counted (moves are the hands' own drift check, `hands.user_moved`).
- `LOST`: the message returned by `problem()`; a `str.format` template with a `{why}` field.

`class InputWatch(clock=time.monotonic)` with public attributes `user_events` (int), `baseline` (int),
`last_user_at` (float or None), `tagged_seen` (int), `error` (str or None), and private attributes tests
reach: `_ready` (threading.Event), `_thread` (Thread or None), `_stopping` (bool), `_thread_id` (int).
Methods:
- `handle(kind, tagged, now=None)`: tagged → `tagged_seen += 1` only. Else if `kind` in `USER_KINDS`:
  `last_user_at = now` (or the clock) and `user_events += 1`. Never raises.
- `user_input()` → `user_events > baseline`. `rebase()` → `baseline = user_events`.
- `idle_for()` → seconds since `last_user_at` (never negative), `inf` when none seen.
- `before_send()` → starts the health check (remember clock time and `tagged_seen`) and returns True;
  returns False when a check is already waiting.
- `not_sent()` → drops a waiting check (the OS accepted none of the input).
- `problem()` → None, or `LOST.format(why=error)`:
  - an `error` already set → that;
  - the hook thread exists, is no longer alive and `stop()` was not called → set an error ("thread
    ended") and report;
  - a waiting check: if `tagged_seen` grew since it started → clear it; else if more than `HEALTH_S`
    passed → set an error ("did not see the hands' own input") and report.
  `error` is set once and never cleared.
- `start(install=None)` → runs `install(self)` (default: the real Windows hooks) on a daemon thread
  named `jarvis-input-watch`; waits up to `START_TIMEOUT_S` for `_ready`; if not ready, sets an error.
  An exception in the installer sets `error` (the exception's type name is enough) and never escapes the
  thread; `_ready` is always set when the installer returns. Returns `self`.
- `stop()` → marks stopping, posts `WM_QUIT` to the hook thread on Windows (when its id is known),
  joins the thread (2 s) unless called from it.

Module level:
- `installer`: None (real hooks) or a stand-in callable tests patch in.
- `_current` (the armed watch or None), `_owners` (set of `id(owner)`), a lock: tests reset the first
  two directly.
- `arm(owner)` → creates the watch once for all owners: without a stand-in `installer` on a non-Windows
  desktop it sets an error and `_ready` without starting a thread; otherwise `start(installer)` (an
  exception from starting the thread propagates and the owner is not kept). Adds the owner, rebases,
  returns the watch.
- `disarm(owner)` → removes the owner; when none remain, clears `_current` and stops the watch (outside
  the lock).
- `current()` → `_current`.
- `before_send()` → the armed watch when its `before_send()` started a check, else None.

### The Windows hooks (`_run_hooks(watch)`, never run by tests)
On the hook thread: create its message queue first (peek with `PM_NOREMOVE`), install `WH_KEYBOARD_LL`
and `WH_MOUSE_LL` with callbacks that, for `HC_ACTION`, read only the message id and whether
`dwExtraInfo == INPUT_TAG`, call `watch.handle`, swallow any exception, and **always** return
`CallNextHookEx`. Keep the callback objects alive while hooked. If either hook fails: set an error
naming the Windows error code. Else store the thread id, set `_ready`, pump `GetMessageW` until it
returns 0 (`WM_QUIT`) or -1 (set an error). Always unhook both and clear the thread id. The key code is
never read. Windows types and `ctypes` set-up exist only when `hostos.on_windows()`.

### Safety rules
Fail-open for the user (input always passed on), fail-closed for the agent (any doubt → `problem()` is
not None → the hands refuse to act; that refusal is in `hands.py`). Armed only during a screen job.
Never log or keep which key was pressed.

### Tests
`jarvis-voice/tests/test_cleanroom_extras_input_watch.py` (19); existing `test_freefall_f1.py`,
`test_cleanroom_eb_tightening_screen.py`, `test_live_eye.py`, `test_mac_desk.py`, `test_uia_press.py`.

### Not contracts (reword freely)
The whole `LOST` sentence except that it contains `{why}` and names the setting `[screen] input_watch`
(today: "Screen actions are stopped: the watch on the keyboard and mouse stopped working ({why}), and
with it on nothing is done without it. Tell them; they can switch the watch off in the settings ...");
every `error` text ("its thread ended", "it did not see the screen hands' own input arrive", "it did not
start in time", "this desktop has no such watch", "Windows did not take the hooks (error N)", "its
message loop failed"); the docstrings and comments.

### Owner findings
1. On a non-Windows desktop with the setting on, `arm` returns a watch that is already lost, so the
   hands refuse every action; macOS has its own input path (`mac_desk.py`) but no watch. Either the
   setting should be hidden off Windows, or a macOS watch added.

---

## 6. `electron/services/memory/llm-direct.js`

### Purpose
The memory digest's model call, made by the main process with the user's own key: first the Gemini key,
then the spare Gemini key, then OpenRouter, then the Claude key. Uses the same cheap models as web
search. Nothing is sent when no key is saved.

### Public API
`module.exports = { createDirectLlm, classify, costOf }`

Caller: `electron/main.js` (`createDirectLlm({ keys, onUsage })`, used by the memory digest and look-back
review in `electron/services/memory/service.js`); `electron/services/usage-log.js` receives `onUsage`.
Tests: `tests/node/memory-llm-cost.test.js`, `memory-review.test.js`, `memory-chat-feed.test.js`,
`usage-routing.test.js`.

### `createDirectLlm({ keys = {}, fetchImpl = fetch, timeoutMs = 60000, onUsage = null } = {})`
`keys`: `{ gemini?, geminiBackup?, openrouter?, anthropic? }`, each a function returning the key; a
getter that throws or returns blank counts as no key. Returns `async directLlm({ system, user,
maxOutputTokens?, signal? })`.

- `system`, `user` are turned into strings; a blank `user` → throws code `error` before any call.
- `maxOutputTokens`: a positive number is floored; otherwise 2000.
- Attempt order: Gemini (key), Gemini (spare, only when different from the first), OpenRouter, Claude.
  None → throws code `no_key` (nothing sent).
- Before each attempt, an already-aborted `signal` throws code `aborted`. An attempt that ends
  `aborted` stops the chain.
- First attempt that returns text wins:
  `{ text, costUsd?, usage?: { provider, input, output } }` — `costUsd` only when `costOf` gives a
  finite number, `usage` only when the provider sent token counts.
- All failed → throws the last attempt's code.
- Thrown errors are `Error` objects with a `code` property (`no_key`, `blocked`, `auth`, `network`,
  `timeout`, `aborted`, `empty`, `error`). The message text is not a contract.
- `onUsage` (if a function) is called once per successful answer with
  `{ provider, model, inputTokens?, outputTokens?, cacheReadTokens?, costUsd?, durationMs }`: token
  numbers when usage was sent (`inputTokens` = input minus cache-read tokens; `cacheReadTokens` only when
  above 0), `costUsd` only when the **provider** reported a cost (OpenRouter), never any text. An
  exception thrown by `onUsage` is swallowed.

### HTTP (contract: wire formats)
Every request: `POST`, header `content-type: application/json`, JSON body, an abort timer of `timeoutMs`,
and the caller's `signal` linked in. Status mapping before `classify`: timer fired → -1, caller aborted
→ -2, fetch threw → 0. The body is read as text and parsed as JSON when possible.

- Gemini: `https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`, header
  `x-goog-api-key: <key>` (the key is never in the URL), body
  `{ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }],
  generationConfig: { maxOutputTokens, thinkingConfig } }`. Models and their `thinkingConfig` come in
  order from `web-search.js` `GEMINI_SEARCH_MODELS`. On 200: text = the non-`thought` parts of the first
  candidate joined and trimmed; usage from `usageMetadata`: input = `promptTokenCount`, output =
  `candidatesTokenCount + thoughtsTokenCount` (missing = 0). Blank text → code `empty` (no further Gemini
  model). Otherwise the next model is tried only when the code is `model` (404) or `error`; a final
  `model` code is reported as `error`.
- OpenRouter: `https://openrouter.ai/api/v1/chat/completions`, headers `authorization: Bearer <key>`,
  `X-Title: Jarvis`, body `{ model: OPENROUTER_SEARCH_MODEL, max_tokens, usage: { include: true },
  messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }`. Text =
  `choices[0].message.content` trimmed; usage input `prompt_tokens`, output `completion_tokens`, and
  `costUsd` = `usage.cost` when it is a finite number (not null).
- Claude: `https://api.anthropic.com/v1/messages`, headers `x-api-key: <key>`,
  `anthropic-version: 2023-06-01`, body `{ model: ANTHROPIC_SEARCH_MODEL, max_tokens, system,
  messages: [{ role: 'user', content: user }] }`. Text = the `text` blocks joined and trimmed; usage input
  = `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`, output `output_tokens`,
  cache-read = `cache_read_input_tokens`. A 400 whose error mentions `credit balance` → `blocked`.
- For OpenRouter and Claude a `model` code is reported as `error`.

### `classify(status, data)` (exact codes)
-2 `aborted`; -1 `timeout`; 0 `network`; 429 or 402, or error text (JSON of `data.error`, lower-cased)
containing `resource_exhausted` or `quota` → `blocked`; 401 or 403, or error text containing
`api key not valid` or `api_key_invalid` → `auth`; 404 → `model`; anything else `error`. Checked in
that order.

### `costOf(provider, usage)`
undefined without usage; `usage.costUsd` when finite; else with
`memory/config.js` `DIGEST.pricesPerMTok[provider]` (falling back to `.default`):
`(input * price.input + output * price.output) / 1e6`, undefined when input/output are not finite.

### Safety rules
Never log a key or any text. Send only to the provider whose key the user saved. Stop at once on the
caller's abort. The digest service decides when calls are allowed (paused memory, limits); this module
does not call by itself.

### Tests
`tests/node/cleanroom-extras-llm-direct.test.js` (15) plus the existing tests listed above.

### Not contracts (reword freely)
The thrown error message (today `memory llm: <code>`), all comments (the long header explaining what
leaves the PC must stay true but may be reworded).

### Owner findings
1. Gemini "empty answer" stops the Gemini model loop and moves to the next provider; trying the next
   Gemini model first would be friendlier but changes cost. Keep as is unless the owner decides.

---

## Test summary

| File | Tests |
|---|---:|
| `tests/node/cleanroom-extras-mac-window.test.js` | 5 |
| `src/renderer/services/tools/cleanroom-labels.test.ts` | 5 |
| `tests/node/cleanroom-extras-match.test.js` | 13 |
| `tests/node/cleanroom-extras-file-walk.test.js` | 9 |
| `jarvis-voice/tests/test_cleanroom_extras_input_watch.py` | 19 |
| `tests/node/cleanroom-extras-llm-direct.test.js` | 15 |

All pass against the current files (24 Dec 2026).
