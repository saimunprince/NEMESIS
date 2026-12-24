# Clean-room group "voice-beta": behaviour specifications (stage 1)

Status: stage 1 (specification) for the PROV-01 / PROV-08 group `voice-beta`. See
`docs/SOURCE_PROVENANCE.md` ("Remeasure, 24 Dec 2026") and the format of `docs/cleanroom/pilot.md`,
`services-b.md` and `engine-b.md`.

This document describes what nine "part" modules of the voice engine manager do, so that an
engineer who has never seen the current files can write new ones. For each module it gives the
purpose, the public API (everything another module, main.js, an IPC handler or a test reaches),
the observable behaviour, wire formats, limits, platform behaviour, the exact strings that are
true contracts, the strings that are NOT contracts, and the safety rules. It does not describe how
the current files are built. Do not read the current files while implementing. Read this document,
the tests listed for each module and the callers.

Modules in this group (all in `electron/services/voice-beta/`; all nine exist):

1. `shared.js`: limits, id patterns, lists and small pure helpers shared by the manager and its parts
2. `config.js`: the voice settings (brain, keys, mode, switches), what is missing, and the payload pieces the engine gets
3. `providers.js`: checking a brain key or Ollama server, listing Ollama models, web search for the brain
4. `files.js`: attachments staged on disk for a conversation, forgetting a conversation's notebook
5. `runs.js`: engine usage totals and the per-turn run record
6. `screen.js`: the engine's screen/pointer events, the HUD overlay, the emergency stop's engine part
7. `visual.js`: Visual Hub drawer runs through the engine
8. `work.js`: work desks (typed tasks) and background tasks
9. `world.js`: "Your world" briefs, routines, and the soul's thoughts

## Shared rules

- Node (Electron main process), CommonJS, `'use strict'`. No new dependencies.
- **The mix-in contract.** `electron/services/voice-beta-manager.js` (clean-room, `services-b.md`
  section 13) defines the class `VoiceBetaManager` and, after the class, copies every own property
  of the prototype of each part class onto `VoiceBetaManager.prototype`, in this order:
  `config`→`ConfigPart`, `screen`→`ScreenPart`, `work`→`WorkPart`, `visual`→`VisualPart`,
  `world`→`WorldPart`, `meeting`, `identity`, `bridges`, `providers`→`ProvidersPart`,
  `runs`→`RunsPart`, `files`→`FilesPart`, `guide`, `draw`, `live`. So:
  - each part file exports a class with exactly that name (`module.exports = { ConfigPart, ... }`);
  - inside a part method `this` is the manager;
  - a part must not define a method name that the manager class itself or an earlier part
    already defines (the manager throws `VoiceBetaManager.<name> is defined twice` at load time). Keep every
    method name listed below and do not add public names that clash with the manager
    (`start`, `stop`, `hangup`, `getStatus`, `shutdown`, `_read`, `_request`, ...).
  - Constructors of part classes are never called; state lives on the manager.
- **What a part may use from the manager** (defined in the manager or in other parts, not in this
  group). New code may rely on these and nothing else:
  `this._read()` (the cleaned stored settings, below), `this._request(method, route, body)`
  (HTTP to the engine; resolves `{status, data}`; rejects with an `Error` that may carry `code`,
  for example `engine_unreachable`), `this._ensureEngine()` (starts the engine; resolves when ready,
  rejects with a coded error), `this._cancelIdleStop()`, `this._scheduleIdleStop(ms)`,
  `this._sendToWindow(channel, payload)`, `this._memoryDir(path)` (returns a checked notes folder
  or `''`), `this._enginePayload(config, character, cloud, agent)`, `this._openCloudSession(config)`
  (resolves `{ok:true, cloud}` or `{ok:false, code, message}`), `this._memoryUserActive()`,
  `this._memoryCard(agent)`, `this._sendApprovalClosed(id)`, `this._selfOn()`, `this._livePublic(config)`,
  `this._liveSave(patch, config)` (returns an error code string or a falsy value),
  `this._drawSwitched(on)`, `this._showLiveSign()`, `this._getAppGeminiKey()`,
  `this._getAppOpenRouterKey()`, `this._getCloudState()`, `this._getCloudAccess()`, `this._fetch`,
  `this._available` (array of provider names), `this._language()`, `this._recordRun(run)`,
  `this._onTaskHook`, `this._unavailableTools`, `this._memory`, `this._memoryScope`,
  `this.fileMemory`, `this.skills`, `this.overlay`, `this.mainWindow`, `this.child`, `this.state`,
  `this.userDataDir`, `this.configPath`, `this._session` (`{mode, provider, chat, ...}` or null),
  `this._classicLive`, `this._screen`, `this._screenRuns`, `this._workCloud`, `this._tasks` (Map),
  `this._workTasks` (Map task→desk), `this._routineWaiters` (Map run→resolve), `this._worldRuns`,
  `this._visualRuns`, `this._soulRuns` (Sets), `this._approvals` (has `size()`, `clear()`),
  `this._live` (Live mode, `{id}` or null), `this._meetingWaiters` (Map, may be undefined),
  `this._localAsks` (Map id→settle, may be undefined), `this.onEmergencyStop`, `this.onSelfFact`,
  `this.onModelReplaced`, `this.documentsDir`.
- **"Engine ready"** means `this.child` is truthy and `this.state === 'ready'`. Many methods answer
  without contacting the engine when it is not ready (given per method).
- **Never throws** where stated: those methods catch everything and answer a result object.
- The stored settings object returned by `this._read()` (built by the manager) has at least:
  `keys` (`{gemini, geminiBackup, anthropic, groq, openrouter}` strings), `models` (one model id per
  provider in `PROVIDERS`), `approvals`, `askBeforeIrreversible`, `captions`, `characterId`,
  `fallback` (array), `imageModel`, `mode` (`'cloud'|'custom'|null`), `offlineEars`, `ollamaUrl`,
  `provider` (or null), `screen` (`'off'|'claude'|'uitars'|null`), `speech`, `speechLanguages`,
  `stayQuiet`, `thinking`, `voice`, the extras of `_modelExtras` (section 2), `walkthrough`,
  `drawOnScreen`, `pointerPreview`, `elementTable`, `textLane` and the Live fields.
  The manager calls `this._modelExtras(saved)` while building it.
- Logs (console) never carry an API key, a token, transcript or task text, memory note contents or
  brief text. Key names, codes, counts and ids may be logged. The console prefix `[VoiceBeta]` is
  used by log readers but no test matches a whole log sentence except the ones listed as contracts.
- Window channels are sent with `win.webContents.send(channel, event)` only when
  `this.mainWindow` exists and `!win.isDestroyed()`; a throw while sending is swallowed.

## Dependency map

| Module | Uses | Used by |
| --- | --- | --- |
| `shared.js` | `path`, `../python-runtime` (`pythonSpawnEnv`) | the manager (`vb.*`), all parts, `bridges.js`, `identity.js`, `identity-quick.js`, `live.js`, `meeting.js`, `teach/recorder.js` (`engineLaunch`), `self/*` and `workspaces/controller.js` (`taskSummary`, `plainTask`, `selfRunFacts`, `selfFact` through tests and data shapes) |
| `config.js` | `fs`, `path`, `../key-store` (`writeObject`), `../speech-languages` (`validSpeechLanguages`), lazily `../local-only`, `../usage-log`, `electron`, `../memory/character-names`, `../user-blocked`, `../assistant-name`, `../tool-availability`, `../injection-scan` | the manager (`_read`, `_enginePayload`, `start`), `voice-beta-handlers.js` (`getConfig`, `saveConfig`, `tokenUse`), `key-reveal.js` (`savedKey`), `main.js` |
| `providers.js` | `../web-search`, lazily `../local-only` | handlers (`checkProvider`, `ollamaModels`, `webSearch`), `world.js` (`_searchRaw`) |
| `files.js` | `crypto`, `fs`, `path` | handlers (`stageFiles`); `forgetSession` (no caller found, see owner findings) |
| `runs.js` | — | the manager's stdout reader (`_onRun`, `_onSelfFact`), handlers (`usage`) |
| `screen.js` | `../../platform/supports`, lazily `../overlay-marks`, `../safety` | the manager's stdout reader (`_onScreen`, `_onPointer`), `main.js` / `emergency-stop.js` (`emergencyStop`, `declineOpenAsks`, `screenHandsOn`), the manager (`_pointerPreviewPayload`, `_endScreen`, `_overlayEvent`), `live.js`, `guide.js`, `draw.js` |
| `visual.js` | — | handlers (`visualRun`, `visualStop`), the stdout reader (`_onVisual`), `meeting.js`, the manager (`_failOpenVisuals`), `world.js` (`_idleAfterVisual`) |
| `work.js` | `crypto` | handlers (`workTask`, `workWarm`, `workIdle`, `workStop`, `workStatus`, `tasksCommand`), `main.js`/HUD (`interruptWork`), `emergency-stop.js` (`stopWorkspaceTasks`), the stdout reader (`_onWork`, `_onTask`), the manager (`_endOpenTasks`, `_failOpenWork`), `visual.js`/`world.js`/`meeting.js` (`_workRoute`, `_workCloudSession`) |
| `world.js` | `../web-search` | handlers (`worldRun`, `worldStop`, `soulThink`, `soulStop`), `routines.js` (`runRoutine`), the stdout reader (`_onWorld`, `_onSoul`), the manager (`_failOpenWorlds`, `_failOpenSouls`) |

---

## 1. `shared.js`

### Purpose

One place for the limits, allowed values, id patterns and small cleaners that the manager, its
parts and a few other services use. Pure: no I/O, no state, no timers.

### Public API (exported names; every one is a contract, values are contracts unless noted)

Environment-tunable numbers (read once at load; `num(name, dflt)` = `Number(process.env[name]) || dflt`):

| Name | Value |
| --- | --- |
| `num(name, dflt)` | function as above |
| `START_TIMEOUT_MS` | env `JARVIS_VOICE_START_TIMEOUT_MS`, default 5 min (300 000) |
| `KEEP_WARM_MS` | env `JARVIS_VOICE_KEEP_WARM_MS`, default 2 min |
| `WORK_KEEP_WARM_MS` | env `JARVIS_VOICE_WORK_KEEP_WARM_MS`, default 10 min |
| `WORK_CLOUD_TTL_MS` | env `JARVIS_VOICE_WORK_CLOUD_TTL_MS`, default 5 min |

Fixed values:

| Name | Value |
| --- | --- |
| `markFatal(err)` | defines a **non-enumerable** `fatal: true` on `err` and returns the same object (so `JSON.stringify`/spread of `{code, message}` stays unchanged) |
| `STDERR_TAIL_LINES` / `STDERR_REPORT_LINES` / `STDERR_REPORT_CHARS` | 40 / 20 / 4000 |
| `PROVIDERS` | `['anthropic', 'gemini', 'groq', 'openrouter', 'ollama']` (order is a contract) |
| `AVAILABLE_PROVIDERS` | `['anthropic', 'openrouter', 'gemini']` |
| `EXTRA_PROVIDERS` | `['ollama']` (selectable though not listed as available) |
| `MAX_FALLBACK` | 3 |
| `THINKING` | `['low', 'medium', 'high']` |
| `MODES` | `['cloud', 'custom']` |
| `VOICES` | `['live', 'tts']` |
| `SPEECH` | `['cloud', 'offline', 'auto']` |
| `APPROVALS` | `['full-trust', 'ask']` |
| `EARS` | `['base', 'small']` |
| `IMAGE_MODEL_ID` | `/^[a-z0-9][a-z0-9._-]{1,79}$/` |
| `GATEWAY_TIMEOUT_MS` | 15 000 |
| `DEFAULT_MODELS` | `{anthropic: 'claude-haiku-5-5', gemini: 'gemini-3.5-flash-lite', groq: 'openai/gpt-oss-120b', openrouter: 'anthropic/claude-haiku-5.5', ollama: 'qwen3:4b-instruct'}` |
| `KEY_NAMES` | `['gemini', 'geminiBackup', 'anthropic', 'groq', 'openrouter']` |
| `AIMS` | `['off', 'claude', 'uitars']` |
| `MAX_KEY_CHARS` | 400 |
| `MODEL_ID` | `/^[A-Za-z0-9._:/@-]{1,120}$/` |
| `CHARACTER_ID` | `/^[A-Za-z0-9_-]{1,64}$/` |
| `MAX_PROMPT_CHARS` | 6000 |
| `MAX_URL_CHARS` | 300 |
| `OLLAMA_TAGS_TIMEOUT_MS` / `MAX_OLLAMA_MODELS` | 3000 / 200 |
| `MAX_AGENT_TOOLS` / `MAX_AGENT_MEMORY_CHARS` / `MAX_AWARENESS_CHARS` | 48 / 40 000 / 8000 (48 matches the engine's tool cap) |
| `MAX_HISTORY_TURNS` / `MAX_HISTORY_TURN_CHARS` | 40 / 1500 |
| `SESSION_ID` | lower-case UUID: `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/` |
| `TOOL_NAME` | `/^[a-z][a-z0-9_]{1,48}$/` |
| `WORK_ID` | `/^[A-Za-z0-9_-]{1,64}$/` |
| `LOCAL_BRAIN_HELD` | `Set(['local_brain_busy', 'local_brain_off'])` |
| `MAX_WORK_TEXT_CHARS` | 8000 |
| `WORK_EVENT_KINDS` | `Set(['started', 'step', 'step_failed', 'job', 'done'])` |
| `WORK_ORIGINS` | `Set(['task', 'notice', 'followup'])` |
| `TASK_ACTIONS` | `Set(['list', 'get', 'pause', 'resume', 'cancel', 'stop', 'wrap_up', 'steer', 'priority'])` |
| `TASK_ID` | `/^[A-Za-z0-9_-]{4,64}$/` |
| `CID` | `/^[A-Za-z0-9_.-]{1,40}$/` |
| `TASK_STATES` | `Set(['queued', 'running', 'paused', 'done', 'failed', 'cancelled', 'stopped', 'needs_input', 'interrupted'])` |
| `TASK_OPEN` | `Set(['queued', 'running', 'needs_input'])` |
| `WORK_INTENTS` | `Set(['task', 'update'])` |
| `VISUAL_KINDS` | `Set(['page', 'meeting'])` |
| `MAX_MEETING_AUDIO_B64` | `Math.ceil((60 * 48000 * 2 * 4) / 3) + 16` |
| `MAX_SPEAKER_SAMPLE_B64` | 1 400 000 |
| `MEETING_RATES` | `[16000, 24000, 48000]` |
| `MEETING_PIECE_TIMEOUT_MS` / `MEETING_SUMMARY_TIMEOUT_MS` | 60 000 / 240 000 |
| `VISUAL_STATUSES`, `WORLD_STATUSES`, `SOUL_STATUSES` | each `Set(['done', 'failed', 'stopped'])` |
| `MAX_VISUAL_SYSTEM_CHARS` / `MAX_VISUAL_PROMPT_CHARS` / `MAX_VISUAL_DELTA_CHARS` | 20 000 / 160 000 / 20 000 |
| `WORLD_STEP_TOOLS` | `Set(['read', 'search', 'write'])` |
| `MAX_WORLD_SYSTEM_CHARS` / `MAX_WORLD_PROMPT_CHARS` / `MAX_WORLD_BRIEF_CHARS` | 20 000 / 60 000 / 24 000 |
| `MAX_WORLD_SOURCES` / `MAX_WORLD_SEARCHES` | 60 / 5 (5 matches the engine's cap) |
| `SOUL_MODES` | `Set(['moment', 'sleep'])` |
| `SOUL_STEP_TOOLS` | `Set(['read', 'write'])` |
| `MAX_SOUL_SYSTEM_CHARS` / `MAX_SOUL_PROMPT_CHARS` | 18 000 / 60 000 |
| `MAX_SOUL_IMAGES` / `MAX_SOUL_IMAGE_CHARS` / `MAX_SOUL_TEXT_CHARS` | 4 / 4 000 000 / 24 000 |
| `SOUL_IMAGE` | `/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/` |
| `WORLD_SEARCH_ASK` | an English instruction appended to every brief search (see "Not contracts") |
| `RUN_MODES` | `Set(['new', 'classic'])` |
| `RUN_STATUSES` | `Set(['completed', 'failed', 'stopped'])` |
| `RUN_TRIGGERS` | `Set(['user', 'cue', 'notice'])` |
| `RUN_ROUTES` | `Set(['anthropic', 'openrouter', 'gemini', 'ollama'])` |
| `RUN_KIND` / `RUN_TOOL` / `RUN_MAX_TOOLS` | `/^[a-z0-9_]{1,40}$/` / `/^[A-Za-z0-9_.-]{1,64}$/` / 20 |
| `RUN_CHAT` | `/^[A-Za-z0-9_.:-]{1,80}$/` |
| `ATTACHMENTS_DIR` | `'voice-beta-attachments'` (folder name under userData: on-disk contract) |
| `MAX_ATTACHMENTS` / `MAX_ATTACHMENT_BYTES` / `ATTACHMENT_KEEP_MS` | 5 / 50 MiB / 14 days |
| `EXT_BY_MIME` | `{'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/bmp': '.bmp'}` |
| `PYCACHE_DIR` | `'voice-beta-pycache'` (on-disk contract) |
| `LEGACY_CACHE_SWEEP_DELAY_MS` | 60 000 |
| `MEMORY_TEXT_MAX` / `MEMORY_ABOUT_MAX` / `MEMORY_QUERY_MAX` / `MEMORY_RESULT_MAX` | 1000 / 80 / 300 / 6000 |
| `BUSY_MAX_MS` | 30 min |
| `CHARACTER_TOOL_WORDS` | `['read_files', 'write_files', 'shell', 'web', 'screen', 'memory', 'messages', 'none']` (order is a contract) |

Functions:

- `isOpenRouterClaude(model)`: true when `String(model)` lower-cased starts with `anthropic/`.
- `allowedModel(provider, model)`: `MODEL_ID` matches, and for `openrouter` the model is an
  OpenRouter Claude, and for `gemini` the model starts with `gemini-` (case-insensitive).
- `cleanOllamaUrl(value)`: the Ollama server base URL or a verdict. Trim, cut to `MAX_URL_CHARS`,
  drop trailing slashes. Empty → `''`. Not a URL, a scheme other than http/https, a user name or
  password or any `@`, a query or fragment, or no host → `null`. Otherwise
  `protocol//host` + the path without trailing slashes and without a final `/v1`.
  Examples: `'http://192.168.1.5:11434/'` → `'http://192.168.1.5:11434'`;
  `'http://h:11434/v1'` → `'http://h:11434'`; `'ftp://h'` → null; `'http://u:p@h'` → null;
  `'http://h/?x=1'` → null.
- `localBrainSkipLine(job, code)`: `null` unless `code` is in `LOCAL_BRAIN_HELD`; otherwise one log
  line that contains `background <job> skipped — local brain busy` (for `local_brain_busy`) or
  `background <job> skipped — local brain slow` (for `local_brain_off`), starting with
  `[VoiceBeta] `. **Contract** (tests match it with a regex, the em dash included). The rest of the
  line after `busy`/`slow` is free.
- `cidOf(message)`: `String(message.cid)` when it matches `CID`, else `''`.
- `taskSummary(raw, {self = false} = {})`: the cleaned task the page may see, or `null` when `raw`
  is not an object or `raw.id` does not match `TASK_ID`. Output keys, in this order:
  `id`, `agent` (≤40 chars), `goal` (≤200), `status` (one of `TASK_STATES`, else `'queued'`),
  `reason` (≤120), `priority` (`low|normal|high`, else `'normal'`), `deadline` (≤40), `rounds`,
  `maxRounds` (from `max_rounds`), `minutes`, `maxMinutes` (from `max_minutes`) — numbers or
  `null` when not finite —, `steps` (first 30 of `raw.steps`, each `{text ≤160, status ≤20}`, plus
  `check` ≤20 only when `self === true` and the step has a non-empty string `check`), `workflow`
  (only with `self` and when `raw.workflow.approved` is a boolean: `{approved}`), `brain` (only with
  `self` and a non-blank string: trimmed, ≤80), `evidence` (number or 0), `question` (≤400),
  `progress` (≤300), `result` (≤600), `updated` (number if numeric, else the text ≤40), then the
  coordination fields, each only when present and valid: `role` (one of `research, browser, map,
  coding, file, monitoring`), `workspaceId` (from `workspace_id`, `/^w_[0-9a-f]{16}$/`),
  `dependsOn` (from `depends_on`, ids matching `TASK_ID`, at most 8), `waiting` (≤200), `locks`
  (`/^(workspace|tab):(active|[A-Za-z0-9_]{1,40})$/`, at most 8), `history` (last 12 entries whose
  `to` is a task state, each `{at: number|null, from: state or '', to, reason ≤120}`).
  Text fields are `String(v ?? '')` cut to length (not trimmed). Without `self` the result never
  has `check`, `workflow` or `brain`.
- `plainTask(task)`: returns the same object when it has no `workflow`, no `brain` and no step with
  a `check`; otherwise a copy without `workflow`, `brain` and every step's `check`. Non-objects are
  returned unchanged.
- `selfRunFacts(raw)`: `null` for a non-object or an array; otherwise
  `{checks, failKinds, claimsHeld}`: `checks` is `{seen, receipt, asked, missing}` of whole
  non-negative numbers (floored, capped at 10 000) only when all four are valid, else `null`;
  `failKinds` from `raw.fail_kinds`, at most 10, each `{tool, kind}` with `tool` matching
  `RUN_TOOL` (entries without a valid tool are skipped) and `kind` matching
  `/^[a-z][a-z0-9_]{0,39}$/` or `''`; `claimsHeld` from `raw.claims_held` (whole number as above, or
  `null`).
- `selfFact(raw)`: only `kind: 'fallback'` facts: `{kind: 'fallback', where: 'turn'|'task', failed,
  using, reason}` (`failed`/`using` trimmed ≤80, both required; `reason` matching the class pattern
  above or `''`), plus `task` when `where === 'task'` and `raw.task` matches `TASK_ID`. Anything
  else → `null`.
- `safeFileName(name, mimeType)`: a bare file name that is safe on Windows: base name only (both
  slash kinds), each of `<>:"/\|?*` and control characters replaced with `_`, trailing dots and
  spaces removed, trimmed; empty or only dots → `attachment`; a Windows device name
  (`con, prn, aux, nul, com<digit>, lpt<digit>`, alone or before a dot, any case) gets a leading `_`;
  without an extension and with a known MIME type, the extension from `EXT_BY_MIME` is added; longer
  than 120 characters → cut to 120 keeping the extension (at most 16 characters of it).
- `clean(value, limit)`: `String(value ?? '').trim().slice(0, limit)`.
- `engineLaunch({runtime, userDataDir, baseEnv, token, parentPid, logPath, spawnedAt = Date.now()})`:
  `{args, env, shipped}` for spawning the engine. `shipped = Boolean(runtime.bytecode)`.
  `env` = `pythonSpawnEnv(baseEnv, runtime)` plus `PYTHONIOENCODING=utf-8`, `PYTHONUTF8=1`,
  `PYTHONUNBUFFERED=1`, `JARVIS_VOICE_TOKEN`, `JARVIS_VOICE_PARENT_PID` (string),
  `JARVIS_VOICE_LOG`, `JARVIS_VOICE_SPAWNED_AT` (string), `JARVIS_VOICE_AGENT_HOME` =
  `<userDataDir>/voice-beta-agent`. Shipped: `PYTHONPYCACHEPREFIX` and `PYTHONOPTIMIZE` removed,
  `args = ['-B', runtime.server]`. Not shipped: `PYTHONPYCACHEPREFIX = <userDataDir>/voice-beta-pycache`,
  `args = [runtime.server]`. Always removed: `PYTHONHOME`, `PYTHONPATH`, and every variable whose
  name starts with `ANTHROPIC_`, `CLAUDE_` or `CLAUDECODE` (case-insensitive). Safety rule: the
  user's own Claude Code settings never reach the engine.
- `startTiming({startedAt, engineWaitMs, gatewayMs, now = Date.now()})`:
  `{engine_wait_ms}` (rounded, ≥0), plus `gateway_ms` when `gatewayMs` is finite (rounded, ≥0),
  plus `since_click_ms` when `now - startedAt` is finite, ≥0 and under 10 minutes.
- `legacyBytecodeDir(userDataDir, sourceRoot)`: `null` when either is empty; else the pair
  `{prefix: <userDataDir>/voice-beta-pycache, target}` where `target` is `prefix` joined with the
  absolute `sourceRoot` minus its drive letter and leading separators; `null` when that would be
  empty or would leave `prefix`.
- `cleanFallback(value)`: `null` unless an array whose every item (trimmed, lower-cased) is in
  `PROVIDERS`; then the names de-duplicated in order, at most `MAX_FALLBACK`.
- `cleanKey(value)`: all whitespace removed, cut to `MAX_KEY_CHARS`.
- `hint(key)`: `''` for an empty key, else `'…'` (U+2026) followed by the last 4 characters.
- `pickMemory(out, keys)`: not an object → `{ok: false, code: 'memory_failed', message: <text>}`;
  else `{ok: out.ok === true}`, plus `code` (from `out.code` or `out.reason` or `'memory_failed'`,
  trimmed ≤40) when not ok, plus for each listed key present in `out`: strings cut to 400, anything
  else coerced to `=== true`.
- `characterTools(raw)`: `[]` for a non-array; else the words of `CHARACTER_TOOL_WORDS` that occur
  in `raw`, in list order; when more than one remains, `'none'` is dropped.

### Not contracts (reword freely)

- `WORLD_SEARCH_ASK` text (the instruction appended to brief searches): only its purpose matters
  (ask for one story per line with what happened, date, place and the reporting site's name).
- The `message` text in `pickMemory`'s non-object answer.
- The tail of `localBrainSkipLine` after `busy`/`slow`.
- All comments.

### Existing tests

`tests/node/self-event-readers.test.js`, `self-goals.test.js`, `self-handlers.test.js`,
`workspace-tasks.test.js` (taskSummary / plainTask / selfRunFacts / selfFact),
`local-brain-background.test.js` (localBrainSkipLine), `voice-beta-ollama.test.js`,
`brain-card.test.js`, `memory-embeddings.test.js` (cleanOllamaUrl, cleanFallback),
`jarvis-browser.test.js` (safeFileName via browser downloads), `cleanroom-sb-voice-beta-manager.test.js`
(engineLaunch, startTiming, legacyBytecodeDir through the manager),
`tests/node/cleanroom-vb-shared.test.js` (new).

---

## 2. `config.js`

### Purpose

The voice settings as the Settings page sees and saves them, the rules that pick the brain
provider, its key and the route (Jarvis Cloud or the user's own keys), what is still missing, and
the pieces of the engine payload that describe the character, the agent, the fallback ladder, the
skills and the model extras.

### Public API

Module exports: `{ConfigPart, modelExtras, routingExtras, modelKind, LITE_SUGGEST_DEFAULT_B}`.

- `LITE_SUGGEST_DEFAULT_B = 8`.
- `modelKind(provider, model)`: for `anthropic`/`openrouter`: the tier `haiku`, `sonnet` or `opus`
  when the lower-cased name contains `claude` and exactly one tier occurs as a whole segment
  (delimited by start/end or one of `- / . _`); else `''`. For `gemini`: the first of
  `flash-lite`, `flash`, `pro` that occurs as `-<kind>` followed by `-` or the end; else `''`.
  Others: `''`. Examples: `('anthropic','claude-haiku-5-5')` → `haiku`;
  `('openrouter','anthropic/claude-sonnet-5')` → `sonnet`; `('gemini','gemini-3.5-flash-lite')` →
  `flash-lite`; `('gemini','gemini-3.8-flash')` → `flash`.
- `modelExtras(stored = {})`: `{lite, liteSuggestB, localVision, replaceRetired, tokensOnHome}`:
  booleans are `=== true`; `liteSuggestB` is the stored number rounded to one decimal when within
  1..200, else 8; `localVision` is `{ollama: 'unset'|'yes'|'no'}` (anything else → `'unset'`).
- `routingExtras(stored = {})`: `{strongBrain: one of PROVIDERS or '', summaryLocal: === true}`.

`ConfigPart` methods (all on the manager):

| Method | Callers |
| --- | --- |
| `getConfig()` | handler `voice-beta:get-config`, main.js, many tests |
| `saveConfig(patch = {})` | handler `voice-beta:save-config`, `_onModelMissing`, many tests |
| `savedKey(name)` | `electron/services/key-reveal.js` |
| `tokenUse()` | handler `voice-beta:token-use` |
| `_modelExtras(stored)` | manager `_read` |
| `_modelExtrasPayload(payload, config)` | manager `_enginePayload` |
| `_onModelMissing(message = {})` | manager stdout reader (event `model_missing`) |
| `_documentsDir()` | `tokenUse` |
| `_selectable(provider)`, `_geminiKey(config)`, `_openRouterKey(config)`, `_aim(config = null)`, `_provider(config)`, `_brainKey(config, provider)`, `_acts(config, provider)`, `_cloudState()`, `_mode(config)`, `_missing(config)` | manager, other parts, tests (`_aim`, `_mode`, `_provider`, `_missing`) |
| `_characterPayload(character)`, `_blockedPhrases()`, `_appName()`, `_agentPayload(agent)`, `_fallbackPayload(config, provider)`, `_skillsPayload()` | manager `_enginePayloadFields` / `start`, tests (`_agentPayload`, `_characterPayload`, `_appName`) |

### Brain, key and route rules

- `_selectable(p)`: `p` is in `this._available` or in `EXTRA_PROVIDERS`.
- `_geminiKey(config)`: the app's Gemini key (`cleanKey(this._getAppGeminiKey())`; a throw counts
  as none) wins → `{key, source: 'jarvis'}`; else the stored `config.keys.gemini` →
  `{key, source: 'beta'}`; else `{key: '', source: null}`.
- `_openRouterKey(config)`: the same with `this._getAppOpenRouterKey()` and `config.keys.openrouter`.
- `_aim(config = null)`: reads `screen` from the given config or `this._read()` (a throw → off):
  `'claude'` or `'uitars'` → `'claude'`; everything else (including `null`, never chosen) → `'off'`.
  Safety rule: screen hands are off unless the user turned them on.
- `_provider(config)`: the stored provider when it is selectable; else `'anthropic'` when available
  and (an Anthropic key is stored or it is the only available provider); else `'gemini'` when
  available; else the first available provider.
- `_brainKey(config, provider)`: gemini → `_geminiKey().key`; openrouter → `_openRouterKey().key`;
  ollama → `config.ollamaUrl || ''`; others → `config.keys[provider] || ''`.
- `_acts(config, provider)`: true for `anthropic`, `gemini`, `ollama`; for `openrouter` only when
  the saved OpenRouter model is an OpenRouter Claude; false otherwise.
- `_cloudState()`: `{signedIn: Boolean, active: signedIn && active}` from `this._getCloudState()`;
  a throw → both false.
- `_mode(config)`: Local-only on → `'custom'` always (safety rule: never Jarvis Cloud in Local-only
  mode); else the stored mode when set; else `'cloud'` when the cloud plan is active, else `'custom'`.
- `_missing(config)`: Local-only on → `[]` when the provider is `ollama` and a server URL is saved,
  else `['ollama']`. Cloud mode → `[]`. Otherwise: `'gemini'` when speech is `cloud` (or unset) and
  there is no Gemini key; then the provider when it has no brain key and is not already listed.

### `getConfig()`

Returns (no secret value ever, only `set`/`hint`/`source`):

```
{ ok: true, mode, modeChosen: config.mode !== null, voice,
  screen: { aim: _aim(config), chosen: config.screen !== null },
  cloud: _cloudState(),
  keys: { gemini: {set, hint, source}, geminiBackup: {set, hint}, anthropic: {set, hint},
          groq: {set, hint}, openrouter: {set, hint, source} },
  provider, availableProviders: copy of this._available, models, thinking, captions, stayQuiet,
  askBeforeIrreversible, approvals, speech, offlineEars, imageModel, speechLanguages (copy),
  characterId, ollama: { url, set: Boolean(url) }, fallback (copy),
  lite, liteSuggestB (default 8), localVision (copy, default {ollama:'unset'}), replaceRetired,
  tokensOnHome, strongBrain ('' default), summaryLocal, attachedFiles, walkthrough, drawOnScreen,
  pointerPreview, elementTable, textLane,
  ...this._livePublic(config),
  missing, ready }
```

`ready` = `cloud.signedIn` in cloud mode, else `missing.length === 0`. The `hint` of a key is
`hint(key)` from `shared.js` (`'…' + last 4`). The key fields of `gemini` and `openrouter` describe
the key that will really be used (app key first).

### `saveConfig(patch = {})`

Reads the stored settings, applies the patch field by field, writes, and answers `getConfig()`.
On the first invalid field it answers `{ok: false, code}` and writes nothing. Codes and rules (all
codes are contracts; the page maps them to text):

| Field | Rule | Code on error |
| --- | --- | --- |
| `keys` (object) | for each name in `KEY_NAMES` given as a string: stored as `cleanKey(value)` (`''` removes) | — |
| `provider` | must be selectable | `bad_provider` |
| `ollamaUrl` | `cleanOllamaUrl`; `null` refused | `bad_ollama_url` |
| `fallback` | `cleanFallback` must give a list and each must be selectable | `bad_fallback` |
| (after the three above) | only when the patch has `provider` or `ollamaUrl`: provider `ollama` without a URL is refused | `ollama_url_missing` |
| (always) | the main provider is removed from the fallback list | — |
| `strongBrain` | string trimmed lower-cased; `''` turns it off; else must be in the fallback list; non-string refused | `bad_strong_brain` |
| (always) | a strong brain no longer in the fallback list is cleared | — |
| `models` (object) | for each provider in `PROVIDERS` given: `clean(v,120)` must pass `allowedModel` | `bad_model` |
| `thinking` / `mode` / `voice` / `screen` | one of `THINKING` / `MODES` / `VOICES` / `AIMS` | `bad_thinking` / `bad_mode` / `bad_voice` / `bad_screen` |
| `captions` | coerced to boolean | — |
| `stayQuiet` | boolean | `bad_stay_quiet` |
| `offlineEars` | one of `EARS` | `bad_offline_ears` |
| `speechLanguages` | `validSpeechLanguages(value)` (from `../speech-languages`) | `bad_speech_languages` |
| `imageModel` | string trimmed lower-cased; `''` allowed; else `IMAGE_MODEL_ID` | `bad_image_model` |
| `speech` / `approvals` | one of `SPEECH` / `APPROVALS` | `bad_speech` / `bad_approvals` |
| `askBeforeIrreversible` | boolean | `bad_ask_before_irreversible` |
| `characterId` | kept when it matches `CHARACTER_ID`, else stored as `null` (never an error) | — |
| `lite`, `replaceRetired`, `tokensOnHome`, `walkthrough`, `drawOnScreen`, `summaryLocal`, `attachedFiles`, `pointerPreview`, `elementTable`, `textLane` | boolean | `bad_<name>` (for example `bad_lite`, `bad_pointerPreview`) |
| `liteSuggestB` | a JS number, finite, 1..200; stored rounded to one decimal | `bad_lite_suggest` |
| `localVision` | object; each entry's key must be `ollama` and value `unset|yes|no`; merged into the stored map | `bad_local_vision` |
| Live fields | `this._liveSave(patch, config)` returns a code to refuse | that code |

Write: `keyStore.writeObject(this.configPath, {version: 1, updatedAt: <ms>, ...config})`. A write
error answers `{ok: false, code}` where `code` is the error's own code when it is
`secure_storage_unprotected` or `secure_storage_unavailable`, else `save_failed` (one error log
line). After a successful write, when the patch has `drawOnScreen`, `this._drawSwitched(value)` is
called. Safety rule: keys are only ever written through the key store (encrypted at rest).

### `savedKey(name)`

`''` unless `name` is in `KEY_NAMES`. `gemini` → the key `_geminiKey` would use; `openrouter` → the
key `_openRouterKey` would use; others → the stored key or `''`. Never logged.

### `tokenUse()` (never throws)

- `_read()` throws → `{ok: false, code: 'settings_unreadable'}`.
- `tokensOnHome !== true` → `{ok: true, show: false, reason: 'off'}`.
- Local-only on → `{ok: true, show: false, reason: 'local'}`.
- provider = `'cloud'` in cloud mode, else `_provider`; empty or `ollama` →
  `{ok: true, show: false, reason: 'local'}`.
- No documents folder (`_documentsDir()` empty) and no `process.env.JARVIS_DATA_DIR` →
  `{ok: false, code: 'no_documents'}`.
- Else `require('../usage-log').tokenTotals({documentsDir, provider})`; not ok → that answer as is;
  ok → `{ok: true, show: true, provider, today, month}`.
- `_documentsDir()`: `this.documentsDir` when it is a string, else Electron's documents path, else `''`.

### `_modelExtras(stored)`

`{...modelExtras(stored), ...routingExtras(stored), attachedFiles: stored.attachedFiles === true}`.

### `_modelExtrasPayload(payload, config)`

Returns `payload` unchanged when it is not an object or `config` is missing. Otherwise, mutating
and returning the same payload:
- `config.lite === true` and `payload.brain` is an object → `brain.lite = true` and
  `payload.screen = {aim: 'off'}` (no screen hands in Lite mode).
- When the brain's provider is a local server (`ollama`) and `config.localVision.ollama` is
  `yes`/`no` → `brain.sees_images = (value === 'yes')`. The same for each `payload.fallback` rung
  whose provider is `ollama`.
- Only when `payload.mode === 'custom'` and there is a brain: `payload.strong_brain = config.strongBrain`
  when that provider is one of the payload's fallback rungs; `payload.summary_local = true` when
  `config.summaryLocal === true`.
- `config.attachedFiles === true` → `payload.attached_files = true`.
- With every switch off / unset nothing is added (contract: the payload stays byte-for-byte the same).

### `_onModelMissing(message = {})`

Event `model_missing` from the engine: `{provider, model, using}`. Logs one warning (provider,
model, nearest model). Answers, in this order of checks:
`{ok:false, code:'replace_off'}` when `replaceRetired` is not true; `local_only` in Local-only mode;
`bad_provider` when the provider (trimmed, lower-cased, ≤20) is not in `PROVIDERS` or is `ollama`;
`not_the_saved_model` when `model` is empty or not the saved model of that provider; `bad_model`
when `using` is empty, equal to `model` or not `allowedModel`; `other_kind` when `modelKind` of the
old model is `''` or differs from the new one's; `already_told` when this `provider:model` pair was
already replaced in this process. Then `saveConfig({models: {[provider]: using}})`; a failed save
→ `{ok:false, code: <its code or 'save_failed'>}`. On success: remembers the pair, logs one warning,
sends `voice-beta:model-replaced` with `{provider, from, to}` through `this._sendToWindow`, calls
`this.onModelReplaced({provider, from, to})` when it is a function (throws swallowed), and answers
`{ok: true, provider, from, to}`.

### `_characterPayload(character)`

Notes the character's name for memory labels (`require('../memory/character-names').noteCharacterName(id, name)`,
throws swallowed). Returns `{id, name, gender, prompt, app_name, tools?}`: `id` lower-cased when it
matches `CHARACTER_ID`, else `'custom'`; `name` `clean(…, 60)`; `gender` `'female'` only when given
as `'female'`, else `'male'`; `prompt` `clean(…, MAX_PROMPT_CHARS)`; `app_name` = `this._appName()`;
`tools` = `characterTools(character.tools)` only when non-empty.

- `_appName()`: `require('../assistant-name').createAssistantName({userDataDir}).get()`; a throw →
  `'Jarvis'` (contract: the factory name).
- `_blockedPhrases()`: `require('../user-blocked').createUserBlocked({userDataDir}).get()`; a throw
  → `[]`.

### `_agentPayload(agent)`

`null` for a non-object. Otherwise (order matters only where stated):
1. People mode (`this._memoryScope.active()` true): the agent's `memory` and `memory_dir` are blanked.
2. When the agent has no non-blank memory text and no `memory_dir`, `this._memoryCard(agent)` may
   supply the memory text (when truthy). When it does have its own memory, `this._card = null`.
   `memory_card: true` is added to the output when `this._card` is truthy after this step.
3. Unavailable tools: `this._unavailableTools()` (a throw → none), then
   `require('../tool-availability').withMemoryTools(unavailable, correcting)` where `correcting`
   is `this._memory`, or in People mode the first of the typed/voice work-memory stores when every
   such store reports `correctionsEnabled() === true` (else `null`).
4. `tools`: items that are objects with a `name` matching `TOOL_NAME` and a non-blank description,
   not unavailable, at most `MAX_AGENT_TOOLS`, each `{name, description: clean(…,2000), parameters: object or {}}`.
5. `history`: turns with role `user`/`assistant` and non-blank text, the last `MAX_HISTORY_TURNS`,
   each `{role, text: clean(…, MAX_HISTORY_TURN_CHARS)}`.
6. Trims: when the memory text (trimmed) is longer than `MAX_AGENT_MEMORY_CHARS` and/or awareness is
   longer than `MAX_AWARENESS_CHARS`, `this._trimmed` becomes `['memory']`, `['awareness']` or both
   (in that order) and one warning is logged; otherwise `this._trimmed = []`. (Tests read `_trimmed`.)
7. `memory_dir` only when `this._memoryDir(agent.memory_dir)` gives a folder.
8. Log-only injection scan (`require('../injection-scan').scanAndLog`) of the memory text and of the
   folder's `MEMORY.md` (first 200 000 chars); any error ignored.

Output keys: `tools`, `memory` (`clean(…, MAX_AGENT_MEMORY_CHARS)`), `memory_card?`, `memory_dir?`,
`user_name` (`clean(…, 60)`), `awareness?` (only when non-empty after `clean(…, MAX_AWARENESS_CHARS)`),
`greet: false?` (only when `agent.greet === false`), `history?` (only when non-empty), `session?`
(lower-cased, only when it matches `SESSION_ID` after lower-casing). A field that is absent must be
absent, not empty (contract: the engine's prompt stays unchanged).

### `_fallbackPayload(config, provider)`

From `config.fallback`: names that are not the main provider, selectable, `_acts`, and have a
brain key; at most `MAX_FALLBACK`; each `{provider, model: config.models[name]}` plus `url:
config.ollamaUrl` for `ollama`.

### `_skillsPayload()`

`null` when `this.skills.forEngine` is not a function; else its result (or `null`); when there is
a result and `process.env.JARVIS_SKILLS_VIA_APP === '1'`, `saveViaApp = true` is set on it. A
throw → one warning, `null`.

### Safety rules

- No key value in `getConfig`, logs or window events; only `set`, `hint`, `source`.
- Local-only: route forced to custom, cloud providers never "missing", `tokenUse` hidden,
  retired-model replacement refused.
- Screen hands off by default (`_aim`), off in Lite mode.
- People mode: no memory text or notes folder at conversation start.

### Not contracts (reword freely)

- Every console message (model-missing warning, "retired model replaced", trims warning, skills
  warning, settings write error).
- Comments.

### Existing tests

`brain-card.test.js`, `roamies-models.test.js` (`_onModelMissing`, `modelKind`, `tokenUse`,
`_modelExtrasPayload` through `_enginePayload`), `screen-control-default.test.js` (`_aim`),
`usage-routing.test.js`, `voice-beta-ollama.test.js`, `local-only.test.js` (`_mode`, `_missing`),
`key-reveal.test.js` (`savedKey`), `assistant-name-coverage.test.js` (`_appName`),
`character-tools.test.js` (`_characterPayload`), `voice-beta-trim.test.js` (`_trimmed`),
`tool-availability.test.js`, `memory-intelligence.test.js`, `identity-memory.test.js`
(`_agentPayload`), `attached-files.test.js`, `walkthrough-ring.test.js`, `live-mode.test.js`,
`pointer-preview.test.js`, `element-table.test.js`, `text-lane.test.js`, `undo-key.test.js`,
`live-keys-spare.test.js`, `tests/node/cleanroom-vb-config.test.js` (new).

---

## 3. `providers.js`

### Purpose

Check a brain provider's key (or an Ollama server) by listing its models through the engine; list
an Ollama server's models directly; run the brain's `web_search` tool along the route of the
current conversation.

### Public API

Module exports `{ProvidersPart, parameterBillions}`.

- `parameterBillions(value)`: parses an Ollama parameter size. `"4.0B"` → 4, `"671M"` → 0.671,
  `"8x7B"` → 56 (optional `N x` multiplier, spaces allowed, case-insensitive `B`/`M`), rounded to
  three decimals; anything else, zero or negative → `null`.

`ProvidersPart` methods: `checkProvider({provider, key, url} = {})`, `ollamaModels({url} = {})`,
`webSearch({query} = {})`, `_searchRaw(q)`.

### `checkProvider({provider, key, url})`

- `provider === 'geminiBackup'`: the spare key is `cleanKey(key)` or the stored
  `keys.geminiBackup`; none → `{ok:false, code:'gemini_key_missing'}`; else the answer of
  `checkProvider({provider: 'gemini', key: spare})`.
- Not in `PROVIDERS` → `{ok:false, code:'bad_provider'}`.
- A provider other than `ollama` while Local-only is on → `{ok:false, code:'local_only_refused', message}`
  (the engine is not started; nothing is contacted).
- `ollama`: `cleanOllamaUrl(url || key)`; `null` → `ollama_bad_url`; empty → the saved URL; none →
  `ollama_url_missing`; Local-only on and `localOnly.refuses(url)` → `local_only_refused` with a
  message; else cancel the idle stop, `await this._ensureEngine()`, then
  `POST /beta/models {provider: 'ollama', url}`.
- Others: `cleanKey(key)` or `this._brainKey(config, provider)`; none → `{ok:false, code:'<provider>_key_missing'}`;
  else cancel the idle stop, ensure the engine, `POST /beta/models {provider, key}`.
- The engine's answer object (`res.data`) is returned as is; a non-object →
  `{ok:false, code:'engine_failed'}`; a throw → `{ok:false, code: err.code || 'engine_failed', message}`.

### `ollamaModels({url})` (never throws; no engine start, no key)

`cleanOllamaUrl(url)`: `null` → `{ok:false, code:'ollama_bad_url'}`; empty → saved URL; none →
`ollama_url_missing`. Then `this._fetch(<url>/api/tags, {method: 'GET', signal, redirect: 'error'})`
with a 3 s abort (`OLLAMA_TAGS_TIMEOUT_MS`).
- HTTP not ok → `{ok:false, code:'ollama_http', message}` (message names the status).
- Body not JSON or without a `models` array → `{ok:false, code:'ollama_not_ollama', message}`.
- Else `{ok:true, url, models, sizes?}`: model names from `item.name` or `item.model`
  (`clean(…,120)`), kept when they match `MODEL_ID`, do not contain `embed` (case-insensitive) and
  are new; at most `MAX_OLLAMA_MODELS`. `sizes` maps a kept name to
  `parameterBillions(item.details.parameter_size)` when not null; the `sizes` key is present only
  when at least one size is known.
- Abort → `{ok:false, code:'ollama_timeout', message}`; other errors →
  `{ok:false, code:'ollama_unreachable', message}`.
- The timer is always cleared.

### `webSearch({query})` (never throws)

`q = webSearch.cleanQuery(query)` (`../web-search`). Empty → `{ok: false, text: <brain-facing text
saying the query is required>}`. Else `result = await this._searchRaw(q)`;
ok → one log line, `{ok: true, via: result.via, text: webSearch.formatResult(result) || <no results text>}`;
not ok → one warning, `{ok: false, code: result.code, text: webSearch.failureText(result)}`.

### `_searchRaw(q)` (never throws)

`mode = this._session?.mode || this._mode(config)`.
- Cloud: `access = await this._getCloudAccess()` (a rejection → null). Without `ok`, `gateway` and
  `token`: `{ok:false, code: 'search_network'}` when `access.code === 'cloud_unavailable'`, else
  `{ok:false, code:'cloud_signin'}`. Otherwise `webSearch.searchCloud({url, token, query: q, fetchImpl: this._fetch})`
  where `url` is the gateway with `ws:`/`wss:` turned into `http:`/`https:` and trailing slashes removed.
- Custom: `provider = this._session?.provider || this._provider(config)`;
  `webSearch.searchWithOwnKeys({query: q, fetchImpl: this._fetch, keys, log})` with
  `keys = {gemini: _geminiKey(config).key, anthropic: provider === 'anthropic' ? config.keys.anthropic : '',
  openrouter: provider === 'openrouter' ? _openRouterKey(config).key : ''}`.
  Safety rule: Claude's or OpenRouter's search is only used on the key that already runs the brain.
- A throw → `{ok:false, code:'search_network', reason: <message>}`.
- The answer always carries `mode` added to the result.

### Exact strings

Codes listed above are contracts. These are NOT contracts (the page shows its own text for each
code; reword freely): the `local_only_refused` messages, the `ollama_http` / `ollama_not_ollama` /
`ollama_timeout` / `ollama_unreachable` messages, the brain-facing empty-query text and the
"no results" fallback text, and every log line.

### Existing tests

`voice-beta-ollama.test.js`, `brain-card.test.js`, `local-only.test.js`, `roamies-models.test.js`
(`sizes`), `tests/node/cleanroom-vb-providers.test.js` (new).

---

## 4. `files.js`

### Purpose

Keep chat-box files that have no place on disk (a pasted picture) in the profile so the brain can
open them by path; delete a deleted chat's agent notebook.

### Public API

`FilesPart` methods: `forgetSession({id} = {})`, `stageFiles({files} = {})`, `_sweepAttachments(root)`.

### `forgetSession({id})`

`id` lower-cased must match `SESSION_ID`, else `{ok:false, code:'bad_session'}`. For every folder
directly under `<userDataDir>/voice-beta-agent/projects/`, removes `<id>.jsonl` and the folder
`<id>` when they exist (recursive). Answers `{ok: true, removed: <count>}`. Works whether or not the
engine runs. A missing `projects` folder → `{ok:true, removed:0}`. A failed delete logs a warning and
is not counted.

### `stageFiles({files})`

- `files` must be a non-empty array of at most `MAX_ATTACHMENTS` items, else `{ok:false, code:'bad_files'}`.
- Each item's `data` is base64, optionally a `data:` URL (the part after the first comma). An empty
  decode or more than `MAX_ATTACHMENT_BYTES` → `{ok:false, code:'bad_files'}` (nothing written).
- Each name is `safeFileName(file.name, file.mimeType)`.
- Before writing, old upload folders are swept (`_sweepAttachments(<userDataDir>/voice-beta-attachments)`).
- A new folder `<userDataDir>/voice-beta-attachments/<Date.now()>-<8 hex chars>` is made and each
  file written there. Names that repeat (case-insensitive) get ` (2)`, ` (3)`, ... before the
  extension (`image.png`, `image (2).png`).
- Answers `{ok: true, paths: [absolute paths in input order]}`; a write error →
  `{ok:false, code:'stage_failed', message}`.

### `_sweepAttachments(root)`

Deletes every sub-folder of `root` whose modification time is older than `ATTACHMENT_KEEP_MS`
(14 days). A missing root or a folder that cannot be removed is skipped silently.

### Safety rules

- Paths come only from the main process (userData), never from the renderer.
- File names are reduced to a bare, Windows-safe name (no folders, no device names).
- `forgetSession` only touches `<id>.jsonl` / `<id>` with a validated UUID.

### Not contracts

Warning texts. The `message` of `stage_failed` (the OS error text).

### Existing tests

`doc-files-images.test.js` (stageFiles through attachments), `tests/node/cleanroom-vb-files-runs.test.js` (new).

---

## 5. `runs.js`

### Purpose

Usage totals for the status panel, and the cleaned per-turn run record the engine reports
(event `run`), plus self-awareness facts (event `self_fact`).

### Public API

`RunsPart` methods: `usage(args = {})`, `_onRun(message)`, `_onSelfFact(message)`, `_runRoute()`.

### `usage(args)`

Engine not ready → `{ok:false, code:'engine_off', message}`. `days` = `Number(args.days)` or 30,
clamped to 1..366. `GET /usage?days=<days>`; `data.ok` → `{ok:true, usage: data.usage, health: data.health}`;
else `{ok:false, code:'engine_error'}`; a throw → `{ok:false, code:'engine_error', message: clean(err.message, 200)}`.

### `_onRun(message)` (never throws; a throw inside logs one warning)

Ignored unless `message.mode` is in `RUN_MODES` and `message.status` in `RUN_STATUSES`. Calls
`this._recordRun(run)` once with:

```
{ mode, route: this._runRoute(), trigger: one of RUN_TRIGGERS else 'user', status,
  errorKind: status === 'failed' ? (error_kind matching RUN_KIND, else 'unknown') : '',
  steps, toolCalls (tool_calls), toolErrors (tool_errors), held, refused, durationMs (duration_ms),
  tools }
```

Counts are whole numbers: positive finite values floored and capped (10 000; durations at 24 h in
ms), everything else 0. `tools`: from `message.tools`, at most `RUN_MAX_TOOLS`, names matching
`RUN_TOOL`, first occurrence only, each `{name, calls, errors, ms}` capped the same way.
Then: mode `classic` → `origin` = one of `WORK_ORIGINS`, else `'task'`; mode `new` and
`this._session.chat` set → `chat` = that id. When `this._selfOn?.() === true` and
`selfRunFacts(message.self)` is not null → `self` = those facts. No free text from the engine is
ever kept (contract: telemetry carries only known values).

### `_onSelfFact(message)` (never throws)

Only when `this._selfOn?.() === true` and `this.onSelfFact` is a function: `selfFact(message)`, and
when not null `this.onSelfFact(fact)`. Never logged (except a code-only warning on a throw), never
sent to a window.

### `_runRoute()`

`'cloud'` in cloud mode; else the provider when it is in `RUN_ROUTES`; else `'unknown'`; any throw
→ `'unknown'`.

### Not contracts

The `engine_off` message text (the page uses the code), warnings.

### Existing tests

`voice-beta-run-record.test.js`, `usage-routing.test.js`, `self-event-readers.test.js`,
`tests/node/cleanroom-vb-files-runs.test.js` (new).

---

## 6. `screen.js`

### Purpose

Turn the engine's screen events into HUD overlay events, run the engine's part of the emergency
stop, close open approval questions, and add the pointer-preview switch to the engine payload.

### Public API

`ScreenPart` methods: `_onScreen(message)`, `screenHandsOn()`, `emergencyStop(reason)`,
`declineOpenAsks()`, `_onPointer(message)`, `_pointerPreviewOn()`, `_pointerPreviewPayload(payload, config)`,
`_endScreen(status, steps)`, `_overlayEvent(event)`.

### Overlay events

`_overlayEvent(event)` calls `this.overlay?.event(event)`; a throw logs one warning. All HUD output
goes through it. Event names and fields below are a contract with `computer-overlay.js` /
`overlay_hud.py`.

### `_onScreen(message)` by `message.phase`

- `start`: when Live mode runs and the current screen task is the Live one (`this._screen.id ===
  this._live.id`), nothing happens. Otherwise the current screen task is ended as `stopped`
  (`_endScreen('stopped')`), `this._screenRuns` grows by one and `this._screen = {id: 'beta-<n>',
  maxSteps}` where `maxSteps` is `message.max_steps` when a positive integer, else undefined. Two
  overlay events: `{event: 'task_queued', id, source: 'voice', engine: true, max_steps, task}`
  (`task` = `clean(message.task, 200)` or a default English label) and
  `{event: 'task_started', id, max_steps}`.
- `step` (with a current screen task): `{event: 'step', id, step: Number(message.step) || 0,
  max_steps: <task's maxSteps>, thought: clean(message.label, 120), action: ''}`.
- `target`, `acted`, `check` (with a current screen task): `mark = require('../overlay-marks').cleanScreenMark(phase, message)`.
  When `mark.preview === true`: the fields `preview`, `verb`, `name` are removed; when
  `_pointerPreviewOn()` is true, `preview: true` and `status: marks.previewStatus(mark, lang)` are
  added (`lang` = `'bn'` when `this._language()` is `'bn'`, else `'en'`). For `check`,
  `require('../safety').observeScreenCheck(message)` is called (log only). Overlay
  `{event: 'screen_mark', id, ...mark}`; and when `mark.phase === 'check' && mark.ok === false`,
  `this._sendToWindow('voice-beta:screen', {...mark, at: Date.now()})`.
- `end`: `_endScreen(status, steps)` with `status` in `done|stopped|interrupted` (else `done`) and
  `Number(message.steps) || undefined`.
- `stop_all` (the engine stopped everything itself): `_endScreen('stopped')`, overlay
  `{event: 'draw_clear'}`, then `this.onEmergencyStop(clean(message.reason, 40) || 'voice')` when it
  is a function (a throw logs one warning).
- Other phases are ignored. `message.task` is user text: it goes only to the HUD, never to a log.

### `_endScreen(status, steps)`

No current task → nothing. When the current task is Live's (`this._live.id`) → nothing (Live ends
it). Otherwise `this._screen = null`, overlay `{event: 'task_done', id, status, steps, summary: ''}`,
and when Live mode is running `this._showLiveSign()`.

### `screenHandsOn()`

`supports('screen.hands') && this._aim() !== 'off'` (`electron/platform/supports`). main.js holds the
emergency hotkey while this is true.

### `emergencyStop(reason)`

1. Overlay `{event: 'pointer_clear'}`; with a current screen task also `{event: 'stopping', id}`.
2. Engine not ready → `_endScreen('stopped')`, answer `{ok: true, engine: false}`.
3. Else `POST /beta/stop-all {reason: clean(reason, 40) || 'app'}`. Status other than 200 →
   `{ok:false, error: 'engine answered <status>'}`. 200 → `{ok: true, engine: true, latched: d.latched === true,
   hands: d.hands === true, live: d.live === true, desks: Number(d.desks) || 0,
   approvals: Number(d.approvals) || 0, tasks: Array.isArray(d.tasks) ? d.tasks.length : 0}`.
   A throw → `{ok:false, error: clean(err.code || 'engine_unreachable', 40)}`.
4. In every engine case `_endScreen('stopped')` runs at the end.

### `declineOpenAsks()`

Every settle function in `this._localAsks` is called with `false` (a throw in one does not stop the
others). When `this._approvals.size()` is above 0, `this._approvals.clear()` and
`this._sendApprovalClosed(null)`. Answers `{ok: true, declined: <local count + engine count>}`.

### `_onPointer(message)`

`phase === 'show'` → overlay `{event: 'pointer', steps: <first 8 of message.steps or []>}`; any
other phase → `{event: 'pointer_clear'}`.

### `_pointerPreviewOn()` / `_pointerPreviewPayload(payload, config)`

`_pointerPreviewOn()`: `this._read().pointerPreview === true`; a throw → false (read again per
event, so turning the switch off stops previews at once).
`_pointerPreviewPayload`: unchanged unless `payload` is an object, `config.pointerPreview === true`,
`payload.screen` is an object with a truthy `aim` other than `'off'`; then `payload.screen` is
replaced by a copy with `pointer_preview: true`, and the same payload object is returned.

### Exact strings

Contracts: overlay event names and fields, channel `voice-beta:screen`, the screen task id form
`beta-<n>`, `source: 'voice'`, the default stop reasons `'voice'` (engine-initiated) and `'app'`
(sent to the engine), route `/beta/stop-all`, the `error` field form `engine answered <status>` (kept for log readers;
no test matches it, so the wording after the status may change if the field stays a short string).
NOT contracts: the default HUD task label used when the engine sends no task text
(currently an English "working on your screen" phrase), warnings.

### Platform

`screen.hands` support comes from the platform layer (Windows; a Linux Wayland desktop through the
portal; X11 with xdotool). No `process.platform` check in this module.

### Existing tests

`emergency-stop.test.js`, `overlay-marks.test.js`, `overlay-draw.test.js`, `pointer-preview.test.js`,
`safety-screen-check.test.js`, `eyes-pointer.test.js`, `walkthrough-ring.test.js`, `live-mode.test.js`,
`approval.test.js` (`declineOpenAsks`), `screen-control-default.test.js` (`screenHandsOn`),
`tests/node/cleanroom-vb-screen.test.js` (new).

---

## 7. `visual.js`

### Purpose

Run a Visual Hub drawer request (an HTML page or a meeting summary) on the user's own brain route
through the engine (no tools; text only), stream its words to the window, and stop it.

### Public API

`VisualPart` methods: `visualRun({run, kind, system, prompt} = {})`, `visualWarm({kind, system} = {})`,
`visualStop({run} = {})`, `_visualRoute(config)`, `_idleAfterVisual()`, `_onVisual(message)`,
`_sendVisual(event)`, `_failOpenVisuals()`.

### The shared "brain payload" rule (also used by work, world and soul)

`payload = this._enginePayload(config, null, cloud, null)`; when `payload.keys` exists it is
replaced by a copy where `gemini` is kept only when `payload.brain.provider === 'gemini'` (else
`''`) and `gemini_backup` is `''`. Safety rule: a job that does not run on Gemini never receives the
Gemini key.

The shared cloud rule: in cloud mode `opened = await this._workCloudSession(config)`; not ok →
refuse with its code (and message); `opened.cloud.brain_provider !== 'anthropic'` → refuse with
`cloud_no_agent`; else `cloud = opened.cloud`.

### `visualRun` (never throws)

- `run` must match `WORK_ID`, `kind` be in `VISUAL_KINDS`, `system` and `prompt` (trimmed strings)
  non-empty, else `{ok:false, code:'bad_request'}`; `system` longer than `MAX_VISUAL_SYSTEM_CHARS` →
  `{ok:false, code:'bad_request', message}`.
- `route = this._visualRoute(config)` (= `_workRoute`); not ok → that answer.
- Cancel the idle stop, ensure the engine, the cloud rule, the brain payload rule.
- `POST /visual/run {run, kind, system, prompt: prompt cut to MAX_VISUAL_PROMPT_CHARS, config: payload}`.
  Status ≠ 200 or `!data.ok` → `{ok:false, code: data.code || 'visual_rejected', message: data.message || ''}`;
  when the code is a local-brain hold, `localBrainSkipLine('visual page', code)` is logged.
- Success: the run id joins `this._visualRuns`; answer `{ok: true, run, route: 'cloud' | <provider>}`.
- A throw → `{ok:false, code: err.code || 'engine_failed', message}`.
- Always at the end: `_idleAfterVisual()`.

### `visualWarm` (never throws; never starts the engine)

`kind` in `VISUAL_KINDS` and `system` non-empty and within the limit, else `bad_request`. Engine not
ready → `{ok:true, warmed:false}`. Route not ok → `{ok:true, warmed:false, code}`. Cloud: a failed
session or a non-Anthropic brain → `{ok:true, warmed:false}`. Else brain payload rule and
`POST /visual/warm {kind, system, config}`; answer `{ok:true, warmed: status 200 && data.ok}`; any
throw → `{ok:true, warmed:false}`.

### `visualStop({run})`

Bad id → `bad_request`. Engine not ready → `{ok:true, stopped:false}`. `POST /visual/stop {run}` →
`{ok:true, stopped: Boolean(data.stopped)}`; a throw → `{ok:true, stopped:false}`.

### `_idleAfterVisual()`

When the engine child exists, no conversation (`this._session`) and the work desk is not live
(`this._classicLive`): `this._scheduleIdleStop(WORK_KEEP_WARM_MS)`.

### `_onVisual(message)` (stdout event `visual`)

Ignored unless `run` matches `WORK_ID`. When a meeting waiter exists for the run
(`this._meetingWaiters.get(run)`): `delta` text is appended to `waiter.text`; on `done` the waiter is
removed (also from `_visualRuns`), resolved with `{status: <valid status or 'failed'>, error:
clean(error, 40), text: waiter.text}` and `_idleAfterVisual()` runs; nothing goes to the window.
Otherwise, on channel `voice-beta:visual`:
- `delta`: `{run, kind, text}` with text cut to `MAX_VISUAL_DELTA_CHARS` (empty text → nothing sent);
- `started`: `{run, kind, warm: Boolean}`;
- `done`: removed from `_visualRuns`; `{run, kind, status (valid or 'failed'), error ≤40, detail ≤300,
  truncated: Boolean, outputTokens (output_tokens), ms, firstMs (first_ms), warm}` (numbers or 0);
  then `_idleAfterVisual()`.
- Other kinds ignored.

### `_failOpenVisuals()`

Every meeting waiter is resolved `{status: 'failed', error: 'engine_stopped', text}` and the waiters
are cleared; for every open visual run the window gets `{run, kind: 'done', status: 'failed', error:
'engine_stopped', detail: '', truncated: false, outputTokens: 0, ms: 0, firstMs: 0, warm: false}`;
the set is cleared.

### Not contracts

The `system prompt too long` message, comments.

### Existing tests

`local-brain-background.test.js`, `identity-meeting.test.js`, `voice-languages-meeting.test.js`,
`voice-beta-warm-idle.test.js`, `tests/node/cleanroom-vb-visual-world.test.js` (new).

---

## 8. `work.js`

### Purpose

The work desk: typed tasks run by the brain in the engine, their steps and reports; stop and status;
background tasks (the Task panel) and their commands; interrupting work.

### Public API

`WorkPart` methods: `interruptWork()`, `_workRoute(config)`, `_workCloudSession(config)`, `workWarm()`,
`workIdle()`, `workTask({desk, task, text, userName, intent} = {})`, `workStop({desk} = {})`,
`workStatus({desk} = {})`, `_onWork(message)`, `_onTask(message)`, `_endOpenTasks()`,
`stopWorkspaceTasks()`, `tasksCommand(args = {})`, `_sendWork(event)`, `_failOpenWork(reason)`.

### `interruptWork()`

Overlay `{event: 'pointer_clear'}` first. Engine not ready → `{ok:true, stopped:false}`.
`POST /beta/interrupt` (no body) → `{ok:true, stopped: Boolean(data.stopped)}`; a throw →
`{ok:true, stopped:false}`.

### `_workRoute(config)`

Cloud mode → `{ok:true, mode:'cloud'}`. Custom: provider that does not `_acts` →
`{ok:false, code:'brain_not_claude'}`; no brain key → `{ok:false, code:'<provider>_key_missing'}`;
else `{ok:true, mode:'custom', provider}`.

### `_workCloudSession(config)`

A remembered success younger than `WORK_CLOUD_TTL_MS` (`this._workCloud = {at, cloud}`) answers
`{ok:true, cloud}` without asking. Otherwise `this._openCloudSession(config)`; a success is
remembered, a failure clears the memory; the answer is returned as is. Only successes are cached.

### `workWarm()` (never throws)

Sets `this._classicLive = true`, calls `this._memoryUserActive()`. Route not ok →
`{ok:true, warmed:false, code}`. Cancel idle stop, ensure engine; cloud: a failed session →
`{ok:true, warmed:true, cloud:false, code}`; else `{ok:true, warmed:true}`. A throw →
`{ok:false, code: err.code || 'engine_failed'}`.

### `workIdle()`

`this._classicLive = false`; when the child exists and no conversation runs,
`_scheduleIdleStop(WORK_KEEP_WARM_MS)`. Answers `{ok: true}`.

### `workTask(...)` (never throws)

- `desk` must match `WORK_ID` and `clean(text, MAX_WORK_TEXT_CHARS)` be non-empty, else
  `{ok:false, code:'bad_request'}`.
- `this._memoryUserActive()`.
- Task id = `task` when it matches `WORK_ID`, else `task-<10 hex chars>`.
- Route not ok → that answer. Cancel idle stop, ensure engine, cloud rule, brain payload rule;
  then `payload.agent = {user_name: clean(userName, 60)}` (no character, no memory).
- Request `POST /work/task {desk, task, text, config: payload, intent: 'task'|'update' (else 'task'), turn_id: <task id>}`.
  When the first send rejects with `code === 'engine_unreachable'`, the engine is ensured again and
  the **same** request is sent once more (the engine runs a turn id only once). Other rejections
  fall through to the catch.
- Status ≠ 200 or `!data.ok` → `{ok:false, code: data.code || 'work_rejected', message: data.message || ''}`.
- Success: `started = String(data.task || taskId)`; `this._workTasks.set(started, desk)`; answer
  `{ok:true, task: started, joined: Boolean(data.joined)}` plus `duplicate: true` when
  `data.duplicate` or `data.repeat` is truthy.
- A throw → `{ok:false, code: err.code || 'engine_failed', message}`.

### `workStop({desk})` / `workStatus({desk})`

Bad desk → `bad_request`. Engine not ready → `{ok:true, stopped:false}` /
`{ok:true, open:false, busy:false, task:'', steps:0, jobs:[]}`. `POST /work/stop {desk}` →
`{ok:true, stopped}`; `POST /work/status {desk}` → `{ok:true, open, busy, task, steps, jobs}` (jobs
cleaned ≤160, empty dropped) plus `starting: true` / `stopping: true` when the engine says so.
A throw → the not-ready answers.

### `_onWork(message)` (stdout event `work`) → channel `voice-beta:work`

Ignored unless `kind` is in `WORK_EVENT_KINDS` and `desk` and `task` match `WORK_ID`. Event base:
`{desk, task, kind}` plus `cid` when `cidOf(message)` is non-empty. `started` and `done` log one
line with ids (and status), never task text.
- `started`: `_workTasks.set(task, desk)`; `origin` (valid or `'task'`); for `followup` also
  `text: clean(message.text, 300)`.
- `step`: `step` number, `tool: clean(tool, 80)` (name only, no arguments), `label: clean(label, 160)`.
- `step_failed`: `step`, `output: clean(output, 400)`.
- `job`: `status ≤20`, `label ≤160`, `running` number.
- `done`: `_workTasks.delete(task)`; `origin`; when `status === 'failed'` and
  `error_kind + ' ' + error` matches `/auth|billing|401|402|403|sign.?in|plan/i`, the cloud session
  memory is dropped (`this._workCloud = null`); `status` (`completed|failed|stopped`, else
  `failed`), `report: clean(report, 6000)`, `steps`, `jobs` (cleaned ≤160, empty dropped), `error`
  (≤600) and `errorKind` (≤40) when present; when `error` is present and the route is custom,
  `provider` = the provider (never on cloud).

### `_onTask(message)` (stdout event `task`)

`task = taskSummary(message.task, {self: this._selfOn?.() === true})`; null → ignored. Logs one line
when the task is new or its status changed (id, status, cid). Stored in `this._tasks` (at most 60:
the oldest entry is dropped), sent on `voice-beta:task` through `this._sendToWindow`, then
`this._onTaskHook(task)` (throws swallowed).

### `_endOpenTasks()`

Without `_onTaskHook` nothing. For every stored task whose status is in `TASK_OPEN`, the hook gets
`{...task, status: 'stopped', reason: 'engine_stopped'}`. `_tasks` itself is not changed.

### `stopWorkspaceTasks()` (never throws)

Task list: `tasksCommand({action: 'list'})`'s `tasks` when it is an array, else the stored copies.
Every task whose status is `queued|running|paused|needs_input|interrupted` and that is a workflow
(`agent === 'workflow'`) or has a `workspaceId` gets `tasksCommand({action: 'stop', id})`; ids whose
answer is ok are collected. Answers `{ok: true, stopped: [ids]}`. Background tasks without a
workspace are left alone.

### `tasksCommand(args)`

- `action` (lower-cased) must be in `TASK_ACTIONS`; for every action but `list`, `id` must match
  `TASK_ID`; else `{ok:false, code:'bad_request'}`.
- Engine not ready: `list` → `{ok:true, offline:true, tasks: <stored copies>}` (each passed through
  `plainTask` unless self-awareness is on); other actions → `{ok:false, code:'engine_off'}`.
- Body `{action, id?}`; `steer` adds `note: clean(note, 2000)`; `priority` adds `priority`
  (`low|normal|high`, else `normal`). `POST /tasks/command`.
- `data.tasks` array → each through `taskSummary` (nulls dropped), stored, answer
  `{ok: Boolean(data.ok), tasks}`. Otherwise `task = taskSummary(data.task)` (stored when not null),
  answer `{ok: Boolean(data.ok), message: clean(data.message || data.error, 300), task}`.
- A throw → `{ok:false, code:'engine_error', message: clean(err.message, 200)}`.

### `_failOpenWork(reason)`

Every open work task gets `{desk, task, kind: 'done', origin: 'task', status: 'failed', report: '',
steps: 0, jobs: [], error: reason}` on `voice-beta:work`; the map is cleared.

### Safety rules

- Work never gets the character, memory text or (unless the brain is Gemini) the Gemini key.
- No task text in logs.
- Cloud internals (which model) are never named to the page: `provider` only on own keys.

### Not contracts

Log lines. Comments.

### Existing tests

`workspace-tasks.test.js`, `workspace-engine-bridge.test.js`, `voice-beta-tasks-stop.test.js`,
`voice-beta-warm-idle.test.js`, `emergency-stop.test.js` (`interruptWork`, `stopWorkspaceTasks`),
`self-handlers.test.js`, `tests/node/cleanroom-vb-work.test.js` (new).

---

## 9. `world.js`

### Purpose

"Your world" briefs (the brain reads the memory folder read-only and asks the main process for web
searches), routines (the same brief engine, answered to the main process), and the soul's thoughts
(awareness on the brain, tools limited to the memory folder).

### Public API

`WorldPart` methods: `worldRun({run, system, prompt} = {})`, `_worldStartingRuns()`,
`_worldRunStart(runId, systemText, promptText, starting)`, `runRoutine({run, system, prompt, timeoutMs = 6 * 60 * 1000} = {})`,
`worldStop({run} = {})`, `_worldStopEngine(runId)`, `_worldMemoryDir()`, `_onWorld(message)`,
`_worldSearch(run, id, rawQuery, n)`, `_sendWorld(event)`, `_failOpenWorlds()`,
`soulThink({run, mode, system, prompt, images} = {})`, `soulStop({run} = {})`, `_onSoul(message)`,
`_sendSoul(event)`, `_failOpenSouls()`.

### `worldRun` (never throws)

- `run` matches `WORK_ID`, `system` and `prompt` (trimmed strings) non-empty, else `bad_request`;
  `system` longer than `MAX_WORLD_SYSTEM_CHARS` → `{ok:false, code:'bad_request', message}`.
- **Stop while starting (UI-03, contract):** `_worldStartingRuns()` is a Map run → "stop asked"
  (created on first use as `this._worldStarting`). The run is entered as `false` for the duration of
  the start and always removed afterwards.
- Start: route (`_workRoute`) not ok → refuse with its code. Cancel idle stop, ensure engine, cloud
  rule, brain payload rule. `memoryDir = _worldMemoryDir()`. When a stop was asked by now → answer
  `{ok:false, code:'stopped'}` (the engine is never asked). Otherwise the run joins
  `this._worldRuns` **before** the request (the engine's first event may arrive before its answer),
  then `POST /world/run {run, system, prompt: cut to MAX_WORLD_PROMPT_CHARS, config: payload,
  max_searches: MAX_WORLD_SEARCHES, memory_dir?}` (`memory_dir` only when non-empty).
  Not 200 or `!data.ok` → removed from the set, refuse with `data.code || 'world_rejected'` and the
  message. Success: one log line (route, whether the memory folder was found); when a stop was asked
  meanwhile, `_worldStopEngine(run)` is called; answer `{ok:true, run, route: 'cloud'|<provider>, memory: Boolean(data.memory)}`.
- A throw → removed from the set, refuse with `err.code || 'engine_failed'` and message.
- "Refuse" = answer `{ok:false, code, message?}` (message only when non-empty) and log: the local
  brain hold line (`localBrainSkipLine('world brief', code)`) for hold codes, else one warning.
- Always at the end `_idleAfterVisual()`.

### `worldStop({run})`

Bad id → `bad_request`. When the run is still starting and not yet in `_worldRuns`: mark the stop
and answer `{ok:true, stopped:true}` without contacting the engine. When it is starting and already
in the set, the stop is marked too and the engine is asked. Else `_worldStopEngine(run)`.
`_worldStopEngine`: engine not ready → `{ok:true, stopped:false}`; `POST /world/stop {run}` →
`{ok:true, stopped: Boolean(data.stopped)}`; a throw → `{ok:true, stopped:false}`.

### `runRoutine({run, system, prompt, timeoutMs})` (never throws)

Bad id → `bad_request`. A waiter is registered in `this._routineWaiters` **before** `worldRun`
(events may come first). `worldRun` not ok → waiter removed, `{ok:false, code: code || 'engine_failed', message: message || ''}`.
Then waits for the `done` event or `timeoutMs`. Timeout → waiter removed, `worldStop({run})` fired
without waiting, `{ok:false, code:'timeout', message}`. A done event with status other than `done`
→ `{ok:false, code: error || status || 'failed', message: detail || ''}`; `done` →
`{ok:true, text: String(text || ''), sources: array or []}`.

### `_worldMemoryDir()`

People mode → `this._memoryScope.notesDir('typed')` (a throw → `''`). Else `''` unless
`this.fileMemory.folder` is a function; its folder passed through `this._memoryDir(folder)`; empty
or a throw → `''`. Safety rule: the folder never comes from the renderer.

### `_onWorld(message)` (stdout event `world`)

Ignored unless `run` matches `WORK_ID` and is in `_worldRuns`.
- `search`: `_worldSearch(run, String(id), query, Number(n) || 0)` (not awaited).
- `started`: send `{run, kind, memory: Boolean}`.
- `step`: only tools in `WORLD_STEP_TOOLS`: `{run, kind, tool, detail: clean(detail, 120), n}`.
- `done`: removed from the set; one log line with status, error code, counts and seconds (never the
  brief text or note names); send `{run, kind, status (valid or 'failed'), error ≤40, detail ≤300,
  text (string cut to MAX_WORLD_BRIEF_CHARS, else ''), sources, searches, reads, ms, costUsd?}` where
  `sources` keeps only items whose `uri` starts with `https://` (case-insensitive), at most
  `MAX_WORLD_SOURCES`, each `{uri: ≤2000, title: clean(title, 160)}`, and `costUsd` only when
  `cost_usd` is a finite number; then `_idleAfterVisual()`.

### `_worldSearch(run, id, rawQuery, n)`

`query = webSearch.cleanQuery(rawQuery)`. Sends step `{run, kind:'step', tool:'search', detail:
clean(query, 120), n}`. When the query is non-empty, `this._searchRaw(query + '. ' + WORLD_SEARCH_ASK)`,
else a `bad_request` failure. A failure logs one warning. Sends `{run, kind:'searched', ok, code: ok ? '' : clean(code, 40), n}`.
Then `POST /world/search-result {run, id, ok, text, sources}`: on success `text` cut to 6000 and the
first 10 sources that have a `uri`; on failure `ok:false`, `sources: []` and a brain-facing text that
says the search is unavailable (naming the code) and asks it to continue with what it has. A
rejected request is ignored.

### `_sendWorld(event)`

When a routine waiter exists for `event.run`: on `done` the waiter is removed and called with the
event; any other event is swallowed (a routine's run never reaches the World page). Otherwise
channel `voice-beta:world`.

### `_failOpenWorlds()`

For every open run: `{run, kind:'done', status:'failed', error:'engine_stopped', detail:'', text:'',
sources:[], searches:0, reads:0, ms:0}` through `_sendWorld` (so routine waiters are answered too);
the set is cleared.

### `soulThink(...)` (never throws)

- `run` matches `WORK_ID`, `mode` in `SOUL_MODES`, `system` and `prompt` non-empty, else
  `bad_request`; `system` longer than `MAX_SOUL_SYSTEM_CHARS` → `bad_request` with a message.
- `images`: strings no longer than `MAX_SOUL_IMAGE_CHARS` matching `SOUL_IMAGE`, at most `MAX_SOUL_IMAGES`.
- Route not ok → refuse. People mode: only when `this._memoryScope.ownerAtScreen() === true`
  (a throw counts as not), else refuse `no_memory`. `this.fileMemory.agentSetup` missing → refuse
  `no_memory`. `setup = await fileMemory.agentSetup()` (a throw → null); `memoryDir =
  this._memoryDir(setup.dir)` when `setup.ok && setup.dir`; empty → refuse `no_memory`.
- Cancel idle stop, ensure engine, cloud rule, brain payload rule. The run joins `_soulRuns`, then
  `POST /soul/think {run, mode, system: (system + '\n\n' + (setup.rules || '')).trim(), prompt: cut to
  MAX_SOUL_PROMPT_CHARS, images, config: payload, memory_dir}`. Not 200 / not ok → removed, refuse
  `data.code || 'soul_rejected'`. Success → `{ok:true, run, route}`. A throw → removed, refuse
  `err.code || 'engine_failed'`.
- "Refuse" logs the local-brain hold line (`localBrainSkipLine('soul <mode>', code)`) for hold codes,
  else one warning except for `busy` (silent).
- Always `_idleAfterVisual()` at the end.

### `soulStop({run})`

As `visualStop` with route `/soul/stop`.

### `_onSoul(message)` (stdout event `soul`) → channel `voice-beta:soul`

Ignored unless `run` matches `WORK_ID` and is in `_soulRuns`.
- `started`: `{run, kind, images: number}`.
- `step`: tools `read`/`write` only: `{run, kind, tool, file: clean(file, 120), action: clean(action, 12), n}`.
- `done`: removed; `writes` from `message.writes` (items with a string `file`, at most 20, each
  `{file ≤120, action: 'created' if so else 'updated'}`); one log line (mode, status, error code,
  counts, seconds; never the note text); send `{run, kind, status (valid or 'failed'), error ≤40,
  detail ≤300, text (cut to MAX_SOUL_TEXT_CHARS), writes, reads, ms, model ≤80, costUsd?}`; then
  `_idleAfterVisual()`.

### `_failOpenSouls()`

Every open run gets `{run, kind:'done', status:'failed', error:'engine_stopped', detail:'', text:'',
writes:[], reads:0, ms:0, model:''}`; the set is cleared.

### Safety rules

- The brief and soul brains get only the memory folder chosen by the main process (or none);
  People mode limits the soul to the Owner at the screen.
- Search keys never reach the engine; the main process runs every search.
- Only `https://` sources reach the page.
- No brief text, note text or note names in logs.

### Not contracts (reword freely)

The `system prompt too long` message, the routine timeout message, the brain-facing "search
unavailable" text sent back to the engine, all log lines except the local-brain hold line.

### Existing tests

`world-stop-early.test.js` (UI-03), `routines-brain.test.js`, `local-brain-background.test.js`,
`notes-folder.test.js`, `identity-memory.test.js`, `voice-memory-root.test.js`,
`tests/node/cleanroom-vb-visual-world.test.js` (new).

---

## Owner findings (stage 1)

1. **Dead entry points.** `forgetSession` (files.js) and `visualWarm` (visual.js) have no caller in
   `electron/` or `src/` (no IPC channel either). Deleting a chat therefore never deletes its agent
   notebook under `voice-beta-agent/projects/`. Owner decision: wire `forgetSession` to chat deletion
   (privacy gain) or drop both. The implementer must keep both methods with the behaviour above
   (tests cover them) unless the owner decides otherwise.
2. **`_onRun` keeps `chat` only for `new` runs** and `origin` only for `classic` runs; a `new` run with
   no open conversation gets neither. This is intended (telemetry keeps a fixed field list) but is
   worth keeping in mind for the memory look-back.
3. **`stageFiles` sweeps only on the next upload.** Pasted pictures stay on disk up to 14 days after
   the last upload, even after the chat is deleted. Consider sweeping at app start and on chat delete.
4. **Brain payload rule is repeated in four places** (visual, work, world, soul). A single private
   helper in the rewrite is allowed and recommended (same output).
5. `_workCloudSession` caches only successes; a cloud failure is re-asked on every task (by design;
   the cache is also cleared after an auth/billing/plan failure in `_onWork`).
6. `screen.js` sends the full engine `task` text to the HUD only; keep it out of logs in the rewrite.
