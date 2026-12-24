# Clean-room group "engine-a": behaviour specifications (stage 1)

Status: stage 1 (specification) for PROV-01 group `engine-a`. See `docs/SOURCE_PROVENANCE.md` and
the format of `docs/cleanroom/pilot.md`.

This document describes what fourteen modules of the Python voice engine
(`jarvis-voice/jarvis_voice/`) do, so that an engineer who has never seen the current files can
write new ones. For each module it gives the public API (everything another module or a test
imports), who calls it and what they rely on, the observable behaviour, wire formats, limits,
exact strings that callers, tests or the UI match, and the safety rules. It does not describe how
the current code is built. Do not read the current files while implementing. Read this document
and the tests listed for each module.

Modules in this group (all in `jarvis-voice/jarvis_voice/`):

1. `__init__.py`: package marker and version
2. `loudness_guard.py`: a numpy stand-in for the native `loudness` library
3. `errors.py`: turning pipeline errors into the message the app shows
4. `bridge.py`: calling the app's own tools from the engine
5. `cloud.py`: speech and listening through the Jarvis Cloud gateway
6. `aim.py`: asking a pointing model (UI-TARS) where an element is on screen
7. `clip_ears.py`: push-to-talk listening (one transcription per held key)
8. `ears.py`: conversation listening over Google's Live transcription, without a cut every 10 min
9. `turns.py`: deciding when the user's turn has ended
10. `tts_gemini.py`: speaking the brain's lines, with delivery directions
11. `life.py`: the shared sense of time across characters, and a character that names herself
12. `soul.py`: the "awareness" brain that reads and writes the memory folder
13. `world.py`: the daily "Your world" brief (memory + web search)
14. `work.py`: the Work desk (typed tasks for the classic lane)

## Shared rules

- Python 3.11, `from __future__ import annotations` is fine. The engine runs on Pipecat 1.18
  (pinned in `requirements.txt`), `google-genai` (Live and generate APIs, always with
  `api_version="v1beta"`), `httpx`, `numpy`, `loguru` and `claude_agent_sdk`. Names of those
  libraries' classes, methods and hook points in this document are facts about the libraries, not
  about the current files.
- Settings: none of these modules reads `settings.toml` itself. Callers (mostly `pipeline.py` and
  `config.py`) read it and pass values in. The keys that reach this group are listed per module.
- Logging goes through `loguru`. Logs must never contain an API key, a token, a user's words
  (transcripts) or memory note contents. Key names (`gemini`, `gemini_backup`) may be logged.
- Text sent to the brain or shown to the user is English; the brain translates it for the user.
- "Collapse whitespace" means: split on any whitespace and join with one space (this also trims).
- Error messages that the app or tests match are given in backticks and must be reproduced
  exactly.
- The engine's stdout carries one JSON object per line, written by `host.emit(event, **fields)`
  (module `host.py`, not in this group). It adds a correlation id (`cid`) where one is bound. The
  Electron main process reads these lines. Several modules here emit through it.
- `ConfigError(code, message)` comes from `config.py`. The HTTP server (`server.py`) answers a
  `ConfigError` with HTTP 400 `{code, message}`, and a result `{"ok": false, "code": ...}` with
  HTTP 409 (soul, world, work).

Acceptance: each module passes its listed tests unchanged, and the whole suite
(`node tools/run-py-tests.js voice`) stays green.

A warning about the existing tests: most `test_cov*` files listed below were written as coverage
tests and reach into private attributes (for example `ears` tests drive `_tick`, `_line`,
`_standby`; `tts_gemini` tests read `_style`, `_switch_key`). Those names are not part of this
specification. Stage 2 must either keep test-compatible names or rewrite those tests against the
behaviour here, and say which in its report. The `test_cleanroom_ea_*` files use the public API
only.

---

## 1. `__init__.py`

### Public API

| Name | Kind | Meaning |
|---|---|---|
| `__version__` | str | The engine version, currently `"0.1.0"` |

The module docstring describes the engine (hearing → brain → speaking on the user's own keys). No
imports, no side effects.

### Callers

- `server.py` sends it as `version` in the `ready` stdout event (`{"event":"ready","port",
  "version","pipecat"}`) and in the `/health` answer.

### Tests

- `tests/test_cov2_server.py` (ready event and `/health` carry `server.__version__`).
- `tests/test_cleanroom_ea_turns.py::ConstantsTest.test_package_version`.

---

## 2. `loudness_guard.py`

### Purpose

Pipecat imports the native `loudness` package (a small unsigned C++ library) as soon as it loads;
its VAD and RTVI use `loudness.integrated_loudness` (ITU-R BS.1770, LUFS). Windows Smart App
Control can block that DLL ("An Application Control policy has blocked this file"), and the whole
engine then fails to start. This module installs a pure numpy implementation under the module
name `loudness` when the native one cannot load. Pipecat's code is not changed.

### Public API

| Name | Kind | Meaning |
|---|---|---|
| `install()` | function → bool | Call before Pipecat is imported. `True` = the native library is (or was already) in use; `False` = the numpy stand-in is in use. |
| `fallback_reason()` | function → str or None | The import error text when the stand-in was installed by this process, else `None`. |
| `integrated_loudness(data, rate)` | function → float | BS.1770 integrated loudness in LUFS. |
| `BLOCK_SECS` | `0.4` | gating block |
| `STEP_SECS` | `0.1` | block step (75 % overlap) |
| `ABSOLUTE_GATE_LUFS` | `-70.0` | |
| `RELATIVE_GATE_LU` | `-10.0` | |
| `CHANNEL_WEIGHTS` | `(1.0, 1.0, 1.0, 1.41, 1.41)` | L, R, C, Ls, Rs |

### Caller

`server.py`, before anything imports Pipecat:
`if not loudness_guard.install(): logger.warning(f"loudness DLL did not load ({loudness_guard.fallback_reason()}); ...")`.

### `install()`

- If `sys.modules["loudness"]` already exists: return `True` unless that module carries the
  attribute `__jarvis_fallback__ = True` (then `False`). Nothing changes. Calling twice is safe.
- Otherwise try `import loudness`. Success → `True`.
- On `ImportError` or `OSError`: create a new module object named `loudness` with a short
  docstring, `__jarvis_fallback__ = True` and `integrated_loudness` set to this module's function;
  put it in `sys.modules["loudness"]`; remember the error text for `fallback_reason()`; return
  `False`.

### `integrated_loudness(data, rate)`

- `rate` is converted to int; `<= 0` → `ValueError`.
- `data`: array-like of float samples in -1..1, shape `(samples,)` or `(samples, channels)`; a 1-D
  input is one channel. Any other shape, or zero channels → `ValueError`. More than 5 channels →
  `ValueError`.
- Shorter than one block (`round(0.4 × rate)` samples) → `ValueError` (as the native library).
- Algorithm (standard BS.1770-4):
  1. K-weighting: a high-shelf filter followed by a high-pass filter, both biquads derived per
     sample rate from the analog prototype used by libebur128 (shelf f0 ≈ 1681.974 Hz, gain ≈
     3.99984 dB, Q ≈ 0.70718; high-pass f0 ≈ 38.135 Hz, Q ≈ 0.50033). At 48 kHz these give the
     coefficients printed in the standard. The filter starts from zero state. It may be applied
     by FFT convolution with the filter's impulse response (the VAD calls this every ~30 ms, so it
     must be fast); results must match a direct IIR filter.
  2. Mean square per 400 ms block, blocks every 100 ms (only whole blocks), per channel; block
     power = channel mean squares weighted by `CHANNEL_WEIGHTS`.
  3. Block loudness = `-0.691 + 10·log10(power)`. Keep blocks above -70 LUFS; none → `-inf`.
  4. Relative gate = loudness of the mean power of the kept blocks − 10 LU; keep blocks above it;
     none → `-inf`.
  5. Result = `-0.691 + 10·log10(mean power of the kept blocks)` as a Python float.
- Observable checks (tested): a full-scale 997 Hz sine reads about -3.0 LUFS; 20 dB quieter reads
  20 LU lower; another sample rate gives the same reading; two identical channels add their power
  (+3 dB); silence and audio under the absolute gate give `-inf`; quiet blocks below the relative
  gate are dropped.

### Tests

- `tests/test_cov3_loudness_guard.py` (13 tests: readings, gates, bad input, 48 kHz coefficients,
  all `install()` branches).

---

## 3. `errors.py`

### Purpose

Pipecat reports a failure as an `ErrorFrame` (with an optional `ErrorCategory`). This module turns
it into the message the app shows: which part failed (ears / brain / voice / session), on which
provider, a short code the app picks its own wording from, whether retrying is useless, whether
the conversation must end, and a scrubbed detail line. Provider English is never shown as the
title; only the code is used for that.

### Public API

| Name | Kind | Meaning |
|---|---|---|
| `describe(frame, settings)` | function → dict | The `jarvis-error` message (below). |
| `code_for(text, provider, *, cloud)` | function → str | A code from provider text: `"network"` or `"<provider>_<suffix>"`. |
| `is_permanent(text, *, cloud)` | function → bool | The suffix found in `text` is in `PERMANENT`. |
| `is_rate_limited(text, *, cloud)` | function → bool | The suffix found in `text` is `rate_limit`. |
| `scrub(text, settings)` | function → str | Keys/token replaced by `<key>`, whitespace collapsed, cut to 300 chars. |
| `PERMANENT` | frozenset | `{key_invalid, key_missing, no_credit, model_not_found, daily_quota, signin, no_plan, limit, context_too_small, unreachable}` |
| `CATEGORY_OF_CODE` | dict | `{key_invalid: AUTHENTICATION, key_missing: AUTHENTICATION, rate_limit: RATE_LIMIT, daily_quota: QUOTA}` (Pipecat `ErrorCategory`) |
| `_suffix(text, category, cloud=False)` | function → str | Used by `lessons.py` (by this private name): the bare suffix for text, see "Suffix rules". Keep it, or change `lessons.py` in the same commit. |

`settings` needs: `is_cloud`, `brain.provider`, `keys.gemini`, `keys.gemini_backup`,
`keys.anthropic`, `keys.groq`, `keys.openrouter`, `cloud.token`. `frame` needs `error` (any, used
as text), `processor` (a Pipecat processor or `None`) and `category` (`ErrorCategory` or `None`).

### Callers

- `pipeline.py` (`on_pipeline_error`): `errors.describe(frame, settings)`, stores it with an `at`
  time, logs `code`, `part`, `detail`, and sends it to the app as an RTVI server message.
- `ears.py`: `is_permanent(text, cloud=...)` (stop reconnecting), `is_rate_limited` (the key does
  not allow two Live lines at once), `code_for(text, "gemini", cloud=False)` (switch to the spare
  key on `gemini_rate_limit` / `gemini_daily_quota`).
- `clip_ears.py`: `code_for(text, "gemini", cloud=False)` and `is_permanent(text, cloud=False)`.
- `lessons.py`: `_suffix(body, None, cloud=False)`.
- App: `src/renderer/types/engine.ts` (`EngineErrorMessage`) and `voiceSession.ts`. A `fatal`
  message drops the call; the title comes from `code`.

### `describe(frame, settings)` → message

```
{ "type": "jarvis-error", "code": str, "part": "ears"|"voice"|"brain"|"session",
  "provider": str, "permanent": bool, "fatal": bool, "detail": str }
```

- Part and provider from the processor: a Pipecat `STTService` → `("ears", G)`; a `TTSService` →
  `("voice", G)`; an `LLMService` → `("brain", settings.brain.provider)`; anything else or `None`
  → `("session", "")`. `G` is `"cloud"` when `settings.is_cloud`, else `"gemini"`.
- Coded errors: if the text contains `jarvis:<code>: <detail>` (code = lowercase letters and
  `_`; detail may span lines), the code is used as is and the detail is the text after it. Its
  suffix is the part after the first `_` (or the whole code when it has no `_`).
- Otherwise: suffix from the text (rules below, with `cloud=settings.is_cloud`) and, when no hint
  matches, from the frame's category. Code = `"network"` for the network suffix, else
  `"<provider>_<suffix>"`, or `"session_<suffix>"` when the provider is empty. Detail = the text.
- `permanent` = suffix in `PERMANENT`.
- `fatal` = part is `ears` (no conversation without hearing) or the code starts with `engine_`
  (the agent brain's process is gone). Brain and voice errors are not fatal.
- `detail` = `scrub(detail, settings)`.

Producers rely on the coded form: `tts_gemini` and `clip_ears` push `jarvis:<code>: <message>`;
`agent.py` uses for example `jarvis:ollama_unreachable: …`, `jarvis:brain_no_answer: …`,
`jarvis:brain_start_failed: …` (the last two are not permanent).

### Suffix rules (`code_for`, `is_permanent`, `is_rate_limited`)

Lowercase the text and test these groups in this order; the first group with any substring match
wins. Groups marked (cloud) are skipped unless `cloud` is true.

| Order | Suffix | Substrings |
|---|---|---|
| 1 | `limit` (cloud) | `usage limit reached`, `jarvis_rate_limit`, `daily_limit`, `monthly_limit`, `plan_limit` |
| 2 | `no_plan` (cloud) | `insufficient_balance`, `jarvis_billing`, `plan_unavailable`, `subscription_` |
| 3 | `signin` (cloud) | `invalid_token`, `account_inactive`, `jarvis_auth` |
| 4 | `unavailable` (cloud) | `prepayment credits`, `voice_beta_not_ready`, `upstream_not_configured`, `upstream_unavailable` |
| 5 | `key_invalid` | `api key not valid`, `api_key_invalid`, `invalid x-api-key`, `authentication_error`, `invalid api key`, `incorrect api key`, `invalid_api_key`, `unauthenticated`, `no auth credentials found`, `user not found` |
| 6 | `no_credit` | `credit balance is too low`, `insufficient_quota`, `insufficient credits`, `payment required`, `requires more credits` |
| 7 | `context_too_small` | `exceeds the available context size`, `exceeds the context window`, `maximum context length`, `context length exceeded`, `prompt is too long` |
| 8 | `daily_quota` | `perday`, `per day`, `daily limit` |
| 9 | `rate_limit` | `resource_exhausted`, `rate_limit`, `rate limit`, `too many requests`, `quota` |
| 10 | `model_not_found` | `not_found_error`, `model_not_found`, `is not found for api version`, `does not exist`, `unknown model` |
| 11 | `overloaded` | `overloaded`, `unavailable`, `internal server error` |
| 12 | `network` | `getaddrinfo`, `name resolution`, `connection error`, `connecterror`, `timed out`, `network is unreachable` |

No match: from the category (`AUTHENTICATION`/`AUTHORIZATION` → `key_invalid`, `RATE_LIMIT` →
`rate_limit`, `QUOTA` → `no_credit`, `CONNECTIVITY` → `network`, `SERVER` → `overloaded`, any other
category → `failed`); no category → `failed`. `code_for`, `is_permanent` and `is_rate_limited` use
no category. Note: `billing` alone is deliberately not a hint (Google's ordinary rate-limit text
says "check your plan and billing details"). `unreachable` is permanent but is only ever sent
coded, never guessed from text.

### `scrub(text, settings)`

Replace each non-empty value of `keys.gemini`, `keys.gemini_backup`, `keys.anthropic`,
`keys.groq`, `keys.openrouter` and `cloud.token` with `<key>`, collapse whitespace, cut to 300
characters.

### Tests

- `tests/test_errors_context.py` (2), `tests/test_unreachable_brain.py::ErrorCodeTest` (3),
  `tests/test_brain_start_failed.py::...test_code_is_named_and_not_fatal`,
  `tests/test_cov2_agent_stream.py` (one `is_permanent` check).
- Added: `tests/test_cleanroom_ea_errors.py` (18 tests: message shape, part/provider/fatal per
  service, coded errors, the hint order including cloud-only words, category fallback, scrub,
  constants).

---

## 4. `bridge.py`

### Purpose

Jarvis's own tools (memory, web search, screenshot, notes…) run inside the app, not the engine.
The engine sends a request over the voice session's data channel and waits for the app to post
the result back. The same channel carries "what is happening now" notices.

### Wire protocol

- Engine → app (RTVI server message on the WebRTC data channel):
  `{"type": "jarvis-tool-call", "id": "<32 hex>", "name": "<tool>", "args": {...}}`.
- App → engine: `POST /beta/tool-result` with `{id, ok, text, image?: {data, mimeType}, checked?}`.
  `server.py` checks that `id` is a string and calls `pipeline.resolve_tool(id, body)`, which asks
  each live session's bridge to `resolve`. The HTTP answer is `{"ok": true, "delivered": bool}`.
  The server caps this route's body at 8 MB.
- `checked: false` means the app handed the request on (for example a link to the browser) but
  did not see its effect; only an explicit `false` counts (`verify_done.py`, `agent_gate.py`).

### Public API

| Name | Kind | Meaning |
|---|---|---|
| `MAX_RESULT_CHARS` | `24_000` | result text cap |
| `MAX_IMAGE_BASE64_CHARS` | `6_000_000` | image cap (base64 chars) |
| `AppChannel()` | class | The way to send messages to the app. `attach(worker)`; `async send(data) -> bool`. |
| `ToolBridge(channel, timeout_secs=90.0)` | class | `async call(name, args) -> dict`; `resolve(call_id, payload) -> bool`; `close()`. |

### `AppChannel`

- Created before the pipeline exists; `attach(worker)` is called once the pipeline worker (a
  Pipecat `PipelineTask`) exists.
- `send(data)`: with no worker → `False`. Otherwise queue
  `RTVIServerMessageFrame(data=data)` on the worker and return `True`. Any exception → log at
  debug level and return `False` (a session that is closing must not crash the brain).

### `ToolBridge`

- `call(name, args)`: make a new id (uuid4 hex), remember a pending future, send the
  `jarvis-tool-call` message.
  - Send failed → `{"ok": False, "text": "<name> could not run: the Jarvis app is not connected right now."}`.
  - No answer within `timeout_secs` → log a warning and return
    `{"ok": False, "text": "<name> did not answer in time. Do not retry it right now; tell them it did not work."}`.
  - Otherwise return the resolved result. The pending entry is removed in every case.
- `resolve(call_id, payload)`: `call_id` is compared as a string. Unknown id or already finished →
  `False`. Otherwise finish the call with:
  - `ok`: `bool(payload.ok)`; `text`: `str(payload.text or "")` cut to 24 000 characters;
  - `image` only when `payload.image` is a dict whose `data` is a string of length 1..6 000 000:
    `{"data": data, "mimeType": str(mimeType or "image/jpeg")[:40]}`; otherwise no image key;
  - `checked: False` only when `payload.checked is False`.
  Returns `True`.
- `close()`: every unfinished call gets `{"ok": False, "text": "The conversation ended before this finished."}`;
  the pending table is cleared.

### Callers

- `pipeline.py`: one `AppChannel` per session; a `ToolBridge(channel, timeout_secs=settings.agent_limits.tool_timeout_secs)`
  (`[agent] tool_timeout_secs`, default 90.0) for agent sessions; `resolve` via `resolve_tool`.
- `agent_service.py`: `AgentBrain(..., call_app=bridge.call)`; quick-tool calls with its own
  shorter `asyncio.wait_for`; many `channel.send({...})` notices (`jarvis-floor`,
  `jarvis-thinking`, `jarvis-life`, `jarvis-activity`, `jarvis-agent-session`…).

### Tests

- `tests/test_cov3_bridge_cloud.py` (bridge part: 9 tests), `tests/test_verify_done.py`
  (`checked`), `tests/test_lean.py`, `tests/test_lean_more.py`, `tests/test_roamies_models.py`,
  `tests/test_connectors.py`, `tests/test_self_state.py` (use `MAX_RESULT_CHARS` / the bridge).

---

## 5. `cloud.py`

### Purpose

On Jarvis Cloud the engine has no provider key, only the user's Jarvis token (device key or login
token) from the app. The gateway (`jarvis-cloud-gateway`) identifies the user, checks the plan,
talks to Google and bills each part. Routes on the gateway:

- ears: WebSocket `…/v1/voice-beta/listen/…` (a relay of Google Live transcription; the
  google-genai SDK is pointed at it)
- brain: `POST /v1/chat/completions` (not in this module)
- voice: `POST /v1/voice-beta/speech` (Gemini 3.8 TTS, audio streamed back)
- push-to-talk transcription: `POST /v1/voice-beta/transcribe` (`clip_ears.py`)

### Public API

| Name | Kind | Meaning |
|---|---|---|
| `SPEECH_PATH` | `"/v1/voice-beta/speech"` | |
| `LISTEN_PATH` | `"/v1/voice-beta/listen"` | |
| `CONNECT_TIMEOUT_SECS` | `10.0` | |
| `READ_TIMEOUT_SECS` | `30.0` | |
| `KEEP_ALIVE_SECS` | `300.0` | keep idle connections this long |
| `describe_denial(status, body)` | function → `SpeechUnavailable` | gateway refusal → app code |
| `CloudSpeech(*, url, token, voice, transport=None)` | class | the voice on Jarvis Cloud (speaker interface, see `tts_gemini`) |
| `listen_http_options(url)` | function | google-genai `HttpOptions(base_url=url + LISTEN_PATH)` |
| `allow_plain_gateway(stt, url)` | function | development only: lets the ears use a plain `http://` gateway |

`SpeechUnavailable` is imported from `tts_gemini` (an `Exception` with a `code` attribute).

### `describe_denial(status, body)`

`body` is bytes. Parse it as JSON (empty → `{}`). If `error` is a dict, `message = str(error.message or "")`
and `resets_at = str(error.resets_at or "")`; if it is anything else, `message = str(error)`.
Unparseable body → empty message. `detail` = message with whitespace collapsed, cut to 200.

| Status | Code | Message |
|---|---|---|
| 401, 403 | `cloud_signin` | detail, or `Jarvis Cloud did not accept this sign-in.` |
| 402 | `cloud_no_plan` | detail, or `No active Jarvis Cloud plan.` |
| 429 with message `too_many_requests` or `queue_timeout` | `cloud_unavailable` | `Too many requests at once.` |
| 429 otherwise | `cloud_limit` | `resets_at=<value>` when `resets_at` is given (the app reads the reset time from this), else detail |
| 422 | `cloud_voice_rejected` | `The voice model would not speak this line.` |
| anything else | `cloud_unavailable` | detail, or `Jarvis Cloud returned <status>.` |

### `CloudSpeech`

- One `httpx.AsyncClient` per instance: `base_url=url`, header `Authorization: Bearer <token>`,
  timeout read 30 s / connect 10 s, keep-alive expiry 300 s (the gap between two replies is often
  longer than httpx's default, and a new TLS handshake would delay the first audio). `transport`
  is for tests only.
- `async check()`: `GET /health` to warm the connection; any `httpx.HTTPError` is ignored (logged
  at debug). Plan and sign-in were already checked by the app.
- `async new_reply()`: nothing.
- `speak(text, style)` (async generator of PCM bytes): `POST SPEECH_PATH` streamed, JSON
  `{"text": text, "voice": voice}` plus `"style": style` only when `style` is non-empty.
  - Status ≠ 200: read the body and raise `describe_denial(status, body)`.
  - 200: yield every non-empty chunk. No chunk at all → raise
    `SpeechUnavailable("cloud_voice_failed", "Jarvis Cloud returned no audio for this line.")`.
  - Any `httpx.HTTPError` → `SpeechUnavailable("cloud_unavailable", "<ErrorType>: <error>"[:200])`.
  - Audio is raw 16-bit PCM, 24 kHz, mono (same as the other speakers).
- `async close()`: close the client; ignore errors.

### `listen_http_options(url)` / `allow_plain_gateway(stt, url)`

- The ears keep using the google-genai SDK; only its base URL moves to the gateway
  (`url + LISTEN_PATH`). The SDK appends its own Live path and sends the token as its "API key" in
  the `x-goog-api-key` header.
- The SDK always builds `wss://` for Live. For a local development gateway at `http://…`,
  `allow_plain_gateway` makes the given ears service's SDK client use
  `ws://<host…>/v1/voice-beta/listen` (the `http://` prefix replaced by `ws://` once) with no TLS
  context. For any other URL (the real gateway is `https://`) it does nothing. The existing test
  checks this through the SDK client's websocket base URL and SSL context attributes.

### Callers

- `pipeline.build_speaker`: `CloudSpeech(url=settings.cloud.url, token=settings.cloud.token, voice=settings.voice_name)` on Cloud.
- `pipeline.build_stt`: `listen_http_options(cloud.url)` and `allow_plain_gateway(stt, cloud.url)`.
- `clip_ears.py`: `describe_denial`.

### Tests

- `tests/test_cov3_bridge_cloud.py` (cloud part: 13 tests), `tests/test_cov3_pipeline_audio.py`.

---

## 6. `aim.py`

### Purpose

When "Screen control" is set to UI-TARS, the brain describes what to click in words ("the blue
Save button at the bottom right of the dialog"). This module sends that sentence and the latest
screenshot to UI-TARS (a small model trained only for pointing) through OpenRouter, on the user's
own OpenRouter key, and returns a pixel position. Errors are plain English for the brain, which
tells the user. There is no silent fallback to another route: if aiming fails, the action stops
and the reason is said.

### Public API

| Name | Kind | Meaning |
|---|---|---|
| `AimError(message, kind="")` | exception | `.kind` is one of the names the app's card knows (`src/lib/api-issue.ts`) |
| `prompt_for(description)` | function → str | `"Query:<description>\nOutput only the coordinate of one point in your response.\n"` |
| `parse_point(text, width, height)` | function → `(x, y)` | |
| `explain_status(status, body)` | function → `AimError` | |
| `Aimer(*, url, key, model, timeout_secs=20.0)` | class | `ready` (property), `async locate(description, shot) -> (x, y)`, `async close()` |

### `parse_point(text, width, height)`

- Find all numbers (`digits` with an optional `.digits` part) in `str(text or "")`. Fewer than two
  → `AimError("No position came back from the pointing model. Try wording the element another way.", "bad_answer")`.
- The first two are x, y (in pixels of the picture that was sent). If `x > width × 1.02` or
  `y > height × 1.02` → `AimError("The pointing model gave a spot that lies off the screen. Try wording the element another way.", "bad_answer")`.
- Return `(min(round(x), width − 1), min(round(y), height − 1))` as ints.

### `explain_status(status, body)`

Checks in this order (`body` lowercased):

| Condition | Kind | Message |
|---|---|---|
| body has `key limit exceeded`, `limit exceeded for this key` or `key spending limit` | `key_limit` | `This OpenRouter key has hit the spending cap placed on it. Lift the cap on openrouter.ai, or switch to a different key.` |
| 401 | `invalid_key` | `The OpenRouter key in Beta settings was not accepted (it is wrong, deleted or switched off). A valid OpenRouter key has to go there.` |
| 402 | `no_credits` | `The key itself is valid, but its OpenRouter account is out of credits. Top it up on openrouter.ai.` |
| body has `no endpoints found`, `data policy` or `no allowed providers` | `model_unavailable` | `Under this account's privacy settings, no OpenRouter provider serves the pointing model. Allow it on openrouter.ai in Settings, Privacy.` |
| 403 | `forbidden` | `OpenRouter turned the request down (an account guardrail or privacy setting, or a key without permission).` |
| 429 | `rate_limit` | `OpenRouter is throttling this key for the moment. The key is fine; try again in about a minute.` |
| ≥ 500 | `unavailable` | `No answer came from OpenRouter. A retry in a moment normally works.` |
| otherwise | `refused` | `The pointing model turned the request down (HTTP <status>).` |

### `Aimer`

- Endpoint = `url` without trailing `/` + `/chat/completions` (OpenAI-compatible). Timeout
  `timeout_secs` with an 8 s connect limit. One `httpx.AsyncClient` per conversation, created on
  first use and kept warm (keep-alive 300 s); `close()` closes it and a later `locate` makes a new
  one.
- `ready` = the key is non-empty.
- `locate(description, shot)`. `shot` (a `hands.Shot`) provides `mime`, `b64()`, `width`, `height`.
  - No key → `AimError("UI-TARS is chosen for Screen control, but Beta settings hold no OpenRouter API key. Add a key there, or set Screen control back to Claude.", "no_key")`;
    nothing is sent.
  - `POST` with header `Authorization: Bearer <key>` and body
    ```
    {"model": model, "temperature": 0, "max_tokens": 128, "stream": false,
     "messages": [{"role": "user", "content": [
        {"type": "image_url", "image_url": {"url": "data:<mime>;base64,<b64>", "detail": "high"}},
        {"type": "text", "text": prompt_for(description)}]}]}
    ```
  - Timeout → `AimError("No reply came from the pointing model in time. A retry normally works.", "timeout")`.
    Other transport error → `AimError("Could not get through to the pointing model (<ErrorType>). The internet connection may be down.", "network")`.
  - Status ≠ 200 → `explain_status(status, first 2000 chars of the body)`.
  - Body not JSON → `AimError("The pointing model's reply could not be parsed.", "bad_answer")`.
  - A 200 body whose `error` is a dict (OpenRouter sometimes does this) →
    `explain_status(error.code if it is an int else 502, str(error.message or ""))`.
  - `choices[0].message.content` missing → `AimError("The pointing model's reply had nothing in it.", "bad_answer")`.
  - Otherwise `parse_point(content, shot.width, shot.height)`. Log the time in ms and the point;
    the description and raw answer only at debug level.

### Callers and settings

- `pipeline.build_screen`: `Aimer(url=limits.aim_url, key=settings.keys.openrouter, model=limits.aim_model, timeout_secs=limits.aim_timeout_secs)`
  from `[screen] aim_url` (`https://openrouter.ai/api/v1`), `aim_model`
  (`bytedance/ui-tars-1.5-7b`), `aim_timeout_secs` (20.0). `pipeline.py` also imports the module
  early to check it loads.
- `screen.py`: calls `locate`, catches `AimError`, logs `error.kind`, and tells the brain the
  message. It raises its own `AimError("Screen control is set to UI-TARS, but the pointing model is not set up.", "no_key")`
  when no aimer exists.

### Security

- The key goes only in the `Authorization` header to the configured URL. It is never logged or put
  in an error message.
- The screenshot is sent only when Screen control is set to UI-TARS (the user's choice), only to
  OpenRouter, and only on the user's own key.

### Tests

- `tests/test_cov2_aim.py` (13 tests: parsing, every refusal kind, request shape, kept connection,
  no-key, errors inside 200, timeouts). `tests/test_cov4_pipeline_builders.py` (builder wiring).

---

## 7. `clip_ears.py`

### Purpose

Push-to-talk listening. In the normal "Conversation" mode the ears are a Live line that is always
open (`ears.py`). In push-to-talk the app says when the turn starts and ends (key down / up →
`/beta/turn` → Pipecat `ProposedUserStartedSpeakingFrame` / `ProposedUserStoppedSpeakingFrame`).
So the whole clip of the turn is recorded, encoded small (Opus, about 3.6 KB per second) and
transcribed once by Google's file transcription model, giving one final sentence. No line stays
open between turns (no idle cost), and only spoken clips are paid for.

Routes: Jarvis Cloud → gateway `POST /v1/voice-beta/transcribe`; own key → Google directly with
the user's Gemini key.

Errors: plan / sign-in / key problems (retry is useless) end the conversation like the Live ears
(an error frame). Short-lived problems (network, Google busy) are retried once; if it still fails
the conversation does not end: the app gets `jarvis-unheard` ("please say it again") and the turn
is empty.

### Public API

Constants:

| Name | Value | Meaning |
|---|---|---|
| `TRANSCRIBE_PATH` | `"/v1/voice-beta/transcribe"` | gateway route |
| `SAMPLE_RATE` | `16000` | clip rate (Hz), PCM16 mono |
| `GRACE_SECS` | `0.12` | keep listening this long after key-up (WebRTC audio can trail the "end") |
| `MAX_CLIP_SECS` | `125.0` | clip cap (app's 120 s turn limit + margin) |
| `MIN_CLIP_SECS` | `0.2` | shorter clips are never sent |
| `SILENT_PEAK` | `50` | a clip whose peak sample magnitude is below this is silence (about -56 dBFS) |
| `TIMEOUT_SECS` | `15.0` | per transcription attempt |
| `CONNECT_TIMEOUT_SECS` | `8.0` | |
| `REWARM_AFTER_SECS` | `60.0` | warm the connection again at turn start after this much idle |
| `KEEP_ALIVE_SECS` | `300.0` | |
| `TRIM_MARGIN_SECS` | `0.25` | |
| `TRIM_FRAME_SECS` | `0.02` | |
| `TRIM_RELATIVE` | `0.02` | |
| `TRIM_FLOOR_RMS` | `120.0` | |

Classes and functions:

| Name | Meaning |
|---|---|
| `ClipError(code, detail="", *, permanent=False)` | exception; `.code`, `.detail`, `.permanent`; `str()` is detail or code |
| `ClipTranscriber` | protocol: `async warm()`, `async transcribe(audio: bytes, mime: str, vocabulary: list[str]) -> str`, `async close()` |
| `ClipTurnListener` | protocol: `clip_pending()`, `async clip_done(heard: bool)` (implemented by `turns.PushToTalkStopStrategy`) |
| `pcm_to_wav(pcm, rate=16000) -> bytes` | mono 16-bit WAV |
| `encode_clip(pcm, rate=16000) -> (bytes, mime)` | Opus in OGG (`audio/ogg`) when it can be made, else WAV (`audio/wav`) |
| `trim_silence(pcm, rate=16000) -> bytes` | cut silence at both ends only |
| `_resample(pcm, rate) -> bytes` | to 16 kHz; imported by `meeting.py` under this name |
| `CloudClipTranscriber(*, url, token, timeout_secs=15.0, transport=None)` | gateway transcriber |
| `DirectClipTranscriber(*, api_key, model, languages, timeout_secs=15.0)` | Google transcriber |
| `ClipSTTService(*, transcriber, vocabulary=None, turn_listener=None, notify=None, grace_secs=0.12, timeout_secs=15.0, **kwargs)` | Pipecat `STTService`; attribute `clips_done` (int) |

### Audio helpers

- `encode_clip`: try writing the int16 samples as OGG/Opus with `soundfile`; accept it only if the
  bytes start with `OggS`. Any failure → WAV from `pcm_to_wav`. Never raises for valid PCM.
- `trim_silence`: frames of 20 ms. Fewer than 3 whole frames → unchanged. RMS per frame;
  threshold = max(120, 0.02 × loudest frame RMS). No frame at or above threshold → unchanged.
  Keep from 12 frames before the first loud frame to 12 frames after the last loud frame
  (inclusive, clamped); if that reaches the last whole frame, keep to the very end of the input.
  Silence in the middle is never cut.
- `_resample(pcm, rate)`: unchanged when `rate == 16000` or empty; otherwise linear interpolation
  to `max(1, int(n × 16000 / rate))` samples, int16.

### `CloudClipTranscriber`

- `httpx.AsyncClient(base_url=url, headers={"Authorization": "Bearer <token>"}, timeout=timeout_secs with connect 8 s, keep-alive 300 s)`.
- `warm()`: `GET /health`, errors ignored.
- `transcribe`: `POST TRANSCRIBE_PATH` with JSON `{"audio": <base64>, "mime": mime}` plus
  `"vocabulary": [...]` only when non-empty.
  - Transport error → `ClipError("network", "<ErrorType>: <error>"[:200])`.
  - 404 (an old gateway) → `ClipError("cloud_unavailable", "Jarvis Cloud does not have push-to-talk transcription yet.")`.
  - Other non-200 → `describe_denial(status, body)`; `ClipError(denial.code, str(denial), permanent=code in {cloud_signin, cloud_no_plan, cloud_limit})`.
  - Body not JSON → `ClipError("cloud_unavailable", "Jarvis Cloud returned an unreadable transcript.")`.
  - 200 → `data.text` with whitespace collapsed (`""` when missing).
- `close()`: close the client, ignore errors.

### `DirectClipTranscriber`

- A google-genai client with the user's key, timeout `timeout_secs × 1000` ms, `api_version="v1beta"`
  (preview models live there).
- `warm()`: nothing.
- `transcribe`: `client.aio.models.generate_content(model=model, contents=[Part.from_bytes(data=audio, mime_type=mime)], config=GenerateContentConfig(audio_transcription_config=AudioTranscriptionConfig(language_codes=languages or None, custom_vocabulary=vocabulary or None)))`.
  The text is all text parts of the first candidate joined, whitespace collapsed. No candidate →
  `""`.
- Any SDK exception: `text = "<ErrorType>: <error>"`;
  `ClipError(errors.code_for(text, "gemini", cloud=False), text[:300], permanent=errors.is_permanent(text, cloud=False))`.
- `close()`: close the async client, ignore errors.

### `ClipSTTService` behaviour

- Default Pipecat settings `STTSettings(model="clip-ears", language=None)` when the caller gives
  none (Pipecat logs an error at each start otherwise). Metrics are off.
- Vocabulary: non-blank items as strings, at most the first 24, sent with every clip.
- `start`: start a background warm-up of the transcriber. `stop` / `cancel`: cancel every
  background job of this service, close the transcriber, then the parent's stop/cancel.
- Pipecat's per-chunk `run_stt` produces nothing; audio is collected instead.
- Turn frames are handled before passing them downstream (so the turn strategy knows a clip is
  being written when it sees the "end"):
  - Started-speaking (downstream): begin a new clip unless one is already open and not ending (a
    double "start" is ignored). If the last transcriber call was more than 60 s ago, warm the
    connection now in the background.
  - Audio frames while a clip is open: append, resampled to 16 kHz from the frame's rate (16000
    if missing), until the clip holds 125 s.
  - Stopped-speaking (downstream): if a clip is open and not ending, mark it ending, call
    `turn_listener.clip_pending()` at once, and start a background job for it. A second "end" is
    ignored.
- The clip job: wait `grace_secs`; detach the clip (a new turn may already have started its own);
  transcribe clips one at a time, in order; then call `await turn_listener.clip_done(heard)`
  (`heard` = text non-empty) BEFORE pushing the text, so the turn strategy knows no other clip is
  pending when the sentence arrives; then, if there is text, push
  `TranscriptionFrame(text, <user id>, <now ISO-8601>, finalized=True)`. `clip_done` is called
  exactly once per clip even when something fails; a failure inside the job is logged and never
  ends the conversation.
- Transcribing a clip:
  - Shorter than 0.2 s, or silent (peak < 50) → `""` without any request (log that it was
    silence).
  - Trim silence and encode (off the event loop).
  - Up to two attempts, each limited to `timeout_secs` (a timeout counts as
    `ClipError("network", "transcription timed out")`):
    - permanent `ClipError` → `push_error("jarvis:<code>: <detail>")` and `""`;
    - first transient failure → retry;
    - second transient failure → send `{"type": "jarvis-unheard", "code": <code>}` through
      `notify` (errors from `notify` are ignored) and return `""`.
  - Success → increment `clips_done`; log seconds, size, mime and characters (never the words).

### Callers and settings

- `pipeline.build_clip_stt`: Cloud → `CloudClipTranscriber(url=settings.cloud.url, token=settings.cloud.token, timeout_secs=ears.clip_timeout_secs)`;
  own key → `DirectClipTranscriber(api_key=settings.keys.gemini, model=ears.clip_model, languages=list(ears.clip_languages), timeout_secs=ears.clip_timeout_secs)`;
  then `ClipSTTService(transcriber=..., vocabulary=hint_phrases(settings), turn_listener=<PushToTalkStopStrategy>, notify=..., timeout_secs=ears.clip_timeout_secs)`.
  `clip_model` (`gemini-3.5-transcribe`), `clip_languages` (`["bn-BD", "en-US"]`, merged with the
  user's languages by `config.py`) and `clip_timeout_secs` (15.0) are config defaults, not
  `settings.toml` lines.
- `meeting.py` imports `SILENT_PEAK`, `ClipError`, `CloudClipTranscriber`, `DirectClipTranscriber`,
  `_resample`, `encode_clip` to transcribe meeting chunks.
- App: `jarvis-unheard` shows the "say it again" notice (`voiceSession.ts`).

### Tests

- `tests/test_cov3_clip_ears.py` (27 tests: helpers, both transcribers, retries, unheard notice,
  permanent errors, turn listener order, frames, warm-up). `tests/test_meeting.py`,
  `tests/test_diarize.py`, `tests/test_cov3_pipeline_audio.py` (wiring).

---

## 8. `ears.py`

### Purpose

Conversation listening that does not break. One Google Live transcription WebSocket ("line",
model `gemini-3.5-transcribe-live`) lasts at most about 10 minutes (Google sends `go_away` about
60 s before the end) and is closed after about 60 s without audio (1008 "session idle timeout").
Pipecat's `GeminiSTTService` keeps a single line and treats its end as an ears error, which is
fatal. This service replaces the line before Google cuts it, recovers from a broken line by
replaying audio, and sends Google only the audio where someone is speaking (Google bills every
second sent, silence included).

### Public API

| Name | Kind | Meaning |
|---|---|---|
| `SeamlessGeminiSTTService(*, cloud=False, gate=None, keys=None, **kwargs)` | class | subclass of Pipecat `GeminiSTTService`; `kwargs` are the parent's (`api_key`, `settings`, `http_options`) |
| `GateSettings` | dataclass | `enabled=True, confidence=0.5, min_volume=0.35, start_secs=0.06, hangover_secs=0.8, preroll_secs=1.0` |
| `SpeechGate(settings)` | class | `prepare(sample_rate)`, `ready` (property), `voice(audio) -> bool` |
| constants | | timing defaults, table below |

Service attributes others read: `stats` (dict), `gate_active` (property), `gate_open` (property),
`gate_settings`. Timing defaults are copied to instance attributes with the same lowercase names
(`rotate_after_secs`, `force_after_secs`, `hard_after_secs`, `go_away_margin_secs`, `quiet_secs`,
`preroll_secs`, `final_wait_secs`, `replay_max_secs`, `ring_secs`, `idle_ping_secs`,
`retire_grace_secs`, `retire_max_secs`, `standby_retry_secs`, `connect_timeout_secs`,
`recover_delays_secs`, `split_wait_secs`, `nudge_after_secs`, `stall_after_secs`,
`stall_cooldown_secs`, `tick_secs`) so tests can shrink them.

| Constant | Value | Meaning |
|---|---|---|
| `ROTATE_AFTER_SECS` | 420 | line age at which a replacement is prepared |
| `FORCE_AFTER_SECS` | 540 | after this, switch at the next pause between sentences, not only in silence |
| `HARD_AFTER_SECS` | 555 | last moment: switch even mid-sentence |
| `GO_AWAY_MARGIN_SECS` | 10.0 | after `go_away`, force when this little time is left |
| `GO_AWAY_DEFAULT_SECS` | 30.0 | time left assumed when `go_away` gives none |
| `QUIET_SECS` | 0.6 | VAD silent this long = a quiet moment |
| `PREROLL_SECS` | 0.5 | audio before "now" given to a new line |
| `PAUSE_PREROLL_SECS` | 0.1 | preroll when switching at a pause between sentences |
| `FINAL_WAIT_SECS` | 4.0 | wait for an open sentence to be finished before calling it quiet |
| `REPLAY_MAX_SECS` | 30.0 | longest running sentence replayed from its start |
| `RING_SECS` | 45.0 | audio memory |
| `IDLE_PING_SECS` | 10.0 | a line that got no audio this long gets a ping |
| `PING_AUDIO_SECS` | 0.1 | ping = this much silence |
| `RETIRE_GRACE_SECS` | 2.0 | a retiring line closes this long after its last output |
| `RETIRE_MAX_SECS` | 8.0 | and at most this long after retiring |
| `STANDBY_RETRY_SECS` | 5.0 | retry delay when a standby line fails to open |
| `STANDBY_MAX_AGE_SECS` | 240 | a standby older than this is replaced |
| `CONNECT_TIMEOUT_SECS` | 15.0 | opening a line |
| `RECOVER_DELAYS_SECS` | (0.0, 0.5, 1.0, 2.0, 4.0, 8.0) | reconnect attempts after a break |
| `REPLAY_CHUNK_SECS` | 0.1 | replayed audio is sent in pieces this size |
| `GAP_FLOOR_RMS` | 200.0 | a gap between words: below this int16 RMS… |
| `GAP_SPEECH_RATIO` | 0.2 | …or below this share of the running speech level |
| `SPLIT_WAIT_SECS` | 10.0 | longest wait for a gap between words |
| `NUDGE_AFTER_SECS` | 1.0 | unfinished sentence, user silent: ask Google to finish after this |
| `STALL_AFTER_SECS` | 2.5 | still nothing after the nudge: the line is stuck |
| `STALL_COOLDOWN_SECS` | 30.0 | at most one stuck-line restart per this period |
| `TICK_SECS` | 0.2 | supervisor period |

### Google Live wire facts used

- Open: `client.aio.live.connect(model=<settings.model>, config=<the parent's Live config>)`, used
  as an async context manager; opening is limited to `connect_timeout_secs`.
- Send audio: `session.send_realtime_input(audio=Blob(data=pcm, mime_type="audio/pcm;rate=<rate>"))`
  (rate = the service's sample rate, 16000 if unknown).
- "Transcribe what you have now": `session.send_realtime_input(audio_stream_end=True)`.
- Receive: `session.receive()` yields messages; `message.go_away.time_left` (`"59s"`, `"1.5s"` or a
  number) announces the end; `message.server_content.interim_input_transcription.text` is a partial
  sentence; `message.server_content.input_transcription.text` a final sentence. A receive loop that
  ends without any message counts as a broken line.

### Pipecat integration

It extends Pipecat's `GeminiSTTService` through its own extension points: connect, disconnect,
reconnect on settings change, send audio, send the finalization signal, keepalive readiness (this
service does its own pings, so the parent's keepalive is off), `process_frame`. Interim and final
sentences are passed to the parent's handlers only for the lines named below. It fires the
parent's `on_connected` / `on_disconnected` events and reports fatal problems with
`push_error(error_msg="connection error: <text>", exception=..., force_treat_as_permanent=True)`.
It also reads `VADUserStartedSpeakingFrame` (`start_secs`) and `VADUserStoppedSpeakingFrame` from
the turn VAD.

### Speech gate

- `GateSettings` come from `[ears]` `gate`, `gate_confidence`, `gate_min_volume`,
  `gate_start_secs`, `gate_hangover_secs`, `gate_preroll_secs`. A service built with `gate=None`
  has the gate disabled.
- `SpeechGate.prepare(rate)` loads Pipecat's Silero VAD with `VADParams(confidence, start_secs,
  stop_secs=hangover_secs, min_volume)` for that rate (about 0.2 s; called off the event loop).
  `voice(audio)` is true while the VAD state is speaking or stopping (the hangover).
- `gate_active` = enabled, prepared and still working. If the model fails to load or fails during
  use, log a warning and send everything (as before). When in doubt, send: losing a word is worse
  than sending silence.
- A chunk is "wanted" when the gate says voice, or the turn VAD says the user is speaking.
- Gate opening: send the audio from the last `preroll_secs` that was not already sent, then live
  audio. Count `gate_opens`.
- Gate closing (first unwanted chunk after wanted ones): send the finalization signal and stop
  sending. While closed, only pings go out.

### Audio memory and replay

- Every incoming chunk is remembered for 45 s with its arrival time and whether it was meant for
  Google. Only audio meant for Google is ever replayed; silence the gate held back is not.
- Replay to a line: the remembered wanted audio from a given time, in 0.1 s pieces.

### Line life cycle (observable behaviour)

1. First line on connect. If it fails to open and the error is a key limit with a spare key, the
   spare key is used and the open retried; otherwise the error propagates (the session does not
   start).
2. When the active line is `rotate_after_secs` old, Google sent `go_away`, or settings changed
   (languages, phrases), a standby line is opened in the background and kept alive with pings.
3. Switch in a quiet moment (VAD silent ≥ `quiet_secs` and no sentence still being written within
   `final_wait_secs`): the last 0.5 s of audio goes to the new line, the mic moves over, and the
   old line stops being listened to. A sentence the old line finishes after that is dropped (its
   audio is on the new line), so no word appears twice. If the old line had an open sentence, it
   is allowed to finish it and that sentence is kept.
4. After `force_after_secs` (or within `go_away_margin_secs` of a `go_away` deadline) the switch
   also happens at the next pause between sentences (when the gate closes and sends the
   finalization signal): the old line finishes its sentence and keeps it; the new line gets only
   the last 0.1 s.
5. After `hard_after_secs` (or ≤ 4 s before the deadline) while the user keeps talking:
   - if the running sentence can be replayed without repeating a word (it started ≤ 30 s ago and
     within the ring, after this line took over, and the old line has written none of it), replay
     it from its start (minus preroll) on the new line and drop the old line's partial sentence;
   - otherwise wait for a short gap between words (level below max(200, 0.2 × speech level)), up
     to `split_wait_secs` (or until 3 s before the deadline), then switch there.
   If no standby is ready at the hard limit, close the old line first and open a new one, replaying
   the audio in between.
6. Broken active line (network, Google): the conversation continues. A new line opens (a ready
   standby is used first) with the delays in `RECOVER_DELAYS_SECS`, and all audio not yet
   transcribed is replayed (from the earliest of: now − preroll; the start of the current
   utterance − preroll; 1.5 s before the open sentence began, but not before its last final; the
   first utterance the line never answered − preroll; never before the line's own start or the
   ring's start). If no speech is ongoing after the replay, the finalization signal is sent.
   The error is reported only when every attempt fails, or the reason is permanent
   (`errors.is_permanent(text, cloud=...)`: bad key, plan limit…).
7. A key that does not allow two lines at once (`errors.is_rate_limited` when opening a standby):
   from then on, close the old line first in a quiet moment (or at the hard limit), then open the
   new one, replaying the audio in between.
8. Unfinished sentence while the user is silent: after `nudge_after_secs` (counted from the last
   output, or from the VAD silence if later) send the finalization signal once more; if nothing
   arrives within `stall_after_secs` after that, treat the line as stuck: restart on a new line
   with the sentence replayed from its start. At most once per `stall_cooldown_secs`. Without a
   final sentence the turn would never end and Jarvis would stay silent.
9. Retiring lines are closed once settled (no open sentence and `retire_grace_secs` since retiring
   or last output) or after `retire_max_secs`. A standby older than 240 s is closed and replaced.
10. Pings: the active line and the standby each get 0.1 s of silence when nothing was sent to them
    for `idle_ping_secs`.
11. A send failure on any line is handled as that line breaking. A broken standby is dropped and
    retried after `standby_retry_secs`.
12. Disconnect: stop the supervisor and helpers, close all lines (waiting up to 2 s for closes in
    progress), clear the audio memory, log "X s of audio in, Y s forwarded to Google, Z% held back
    (gate on/off, opened N times)" and fire `on_disconnected` if a line was active.

### Spare key

Not on Cloud. `keys` is a `live_keys.LiveKeyPool` (shared with the voice) or `None`. On a failure
whose `errors.code_for(text, "gemini", cloud=False)` is `gemini_rate_limit` or
`gemini_daily_quota`: `old = pool.current()` (a name), `pool.rotate(daily=<daily?>)` returns
`(name, key)` or `None` (no spare). With a spare, the service's API key is replaced and its client
recreated; `stats["key_switches"]` is incremented; the log names only the two key names. Any
failure while switching → no switch.

### `stats`

Keys (numbers): `lines`, `switches`, `recoveries`, `replayed_secs`, `nudges`, `stalls`,
`heard_secs` (audio received), `sent_secs` (audio sent including replays and pings), `gate_opens`,
`key_switches`.

### Callers and settings

- `pipeline.build_stt`: own key → `SeamlessGeminiSTTService(api_key=settings.keys.gemini, settings=GeminiSTTService.Settings(model=ears.model, languages=list(ears.languages), adaptation_phrases=hint_phrases(settings) or None), cloud=False, gate=GateSettings(...), keys=live_keys.pool_for(settings))`;
  Cloud → `api_key=cloud.token, http_options=listen_http_options(cloud.url), cloud=True, gate=...`,
  then `allow_plain_gateway`. Settings: `[ears] model`, `languages`, `phrases`, `gate*`.
- `test_live_keys.py` drives the spare-key switch.

### Tests

- `tests/test_cov3_ears.py` (69 tests, white-box: gate, lines, switches, recovery, replay, nudges,
  pings). `tests/test_live_keys.py`, `tests/test_cov3_pipeline_audio.py`.

---

## 9. `turns.py`

### Purpose

Deciding when the user's turn is over.

Conversation mode: Pipecat's Smart Turn judges from intonation whether the user finished. When it
says "incomplete", the turn ends only after `smart_turn_max_wait_secs` (3 s) of silence. Smart
Turn is trained mostly on English and often calls short Bangla/Urdu/Hindi lines incomplete, which
felt like Jarvis was stuck. A second opinion is added: Google's transcript ends with a sentence
mark only when the sentence is complete. So:

| Smart Turn | Google's last final text | Turn ends after |
|---|---|---|
| complete | any | at once (as Pipecat) |
| incomplete | ends with a sentence mark, or is a one-word answer | `finished_wait_secs` (1.2 s) of silence, counted from when the silence began |
| incomplete | anything else | the normal 3 s silence |

The short wait is cancelled when the user speaks again (VAD) or Google writes new words (an interim
transcript).

Push-to-talk mode: the app sends start/end; see `PushToTalkStopStrategy`.

### Public API

| Name | Kind | Meaning |
|---|---|---|
| `sounds_finished(text)` | function → bool | see below |
| `EMPTY_TURN_CUE` | `"[jarvis:empty-turn]"` | marker for a turn where VAD heard sound but no words came |
| `WHY_SMART` | `"Smart Turn said complete"` | log reasons |
| `WHY_GOOGLE` | `"Smart Turn said incomplete, Google's sentence is complete"` | |
| `WHY_SILENCE` | `"Smart Turn said incomplete, the silence limit passed"` | |
| `WHY_TEXT_ONLY` | `"VAD did not catch speech, transcript only"` | |
| `WHY_OUTSIDE` | `"5 s watchdog / from outside"` | |
| `JarvisTurnStopStrategy(*, finished_wait_secs=1.2, now=time.monotonic, **kwargs)` | class | subclass of Pipecat `TurnAnalyzerUserTurnStopStrategy`; `kwargs` include `turn_analyzer` |
| `EMPTY_GRACE_SECS` | `1.5` | |
| `STUCK_INTERIM_SECS` | `2.5` | |
| `CLIP_TEXT_WAIT_SECS` | `2.0` | |
| `CLIP_PENDING_MAX_SECS` | `35.0` | |
| `PushToTalkStopStrategy(*, now=time.monotonic, **kwargs)` | class | subclass of Pipecat `ExternalUserTurnStopStrategy` (`kwargs` include `timeout`); `clip_pending()`, `async clip_done(heard)`, attribute `clip_mode` |

### `sounds_finished(text)`

- Strip. Empty → false. Ends with `...` or `…` (optionally followed by closing quotes/brackets and
  spaces) → false (trailing off is not a sentence).
- True when the text ends with one of `. ! ? ؟ ۔ । ！ ？ 。`, optionally followed by any of the
  closers `' " ) ] » ” ’` and whitespace.
- Also true when the whole text (case-insensitive) is one complete short answer: `ha`, `haa…`,
  `hae`, `hya…`, `ji`, `jee`, `na`, `naa…`, `nah`, `nai`, `thik`, `thik ache`, `acha`/`achha`
  (`a` repeatable), `ok`, `okay`, `yes`, `yeah`, `yep`, `no`, `nope`, `obosshoi`, `oboshshoi`,
  `dhonnobad`, `thanks`, `thank you`, and in Bengali script `হ্যাঁ`, `হুম`, `জি`, `না`, `নাহ`,
  `ঠিক`, `ঠিক আছে`, `আচ্ছা`, `অবশ্যই`, `ধন্যবাদ` (one or more spaces allowed inside the two-word
  forms). With a trailing comma it is not complete (`Haan,`). Joining words (`ar`, `kintu`) are not
  answers.

### `JarvisTurnStopStrategy` behaviour

- When the VAD reports a stop, the silence start is "now − the frame's `stop_secs`". After the
  parent has asked Smart Turn, remember its verdict (complete / incomplete).
- Early end is ready when: `finished_wait_secs > 0`, Smart Turn said incomplete for this pause, the
  VAD has stopped, the user is not speaking, the transcript is finalized, and
  `sounds_finished(<the turn's text>)`. It is checked after the VAD stop, after each final
  transcription, and after a separate "transcription finalized" frame (Pipecat 1.18 can send one).
  When ready, wait until `silence start + finished_wait_secs`, check again, then end the turn with
  reason `WHY_GOOGLE`. `finished_wait_secs = 0` turns the second opinion off.
- New user speech or a discarded pending end cancels the wait and forgets the verdict.
- Each final transcription adds its stripped length to a character count (for the log only).
- At the end of each turn log exactly one line:
  `Turn ended: <N> ms after the silence began — <why> (<chars> chars)`, or with
  `VAD did not catch a silence` in place of the time. If no reason was set: `WHY_SILENCE` when the
  verdict was incomplete, `WHY_SMART` when the VAD had stopped, else `WHY_TEXT_ONLY`; an end
  forced from outside logs `WHY_OUTSIDE`. Never log the user's words. Counters reset at each turn
  start and end.
- `cleanup` cancels a pending early end.

### `PushToTalkStopStrategy` behaviour

Pipecat's external strategy waits after "end" for Google's final sentence. Added protections:

- Empty turn: if nothing was transcribed `EMPTY_GRACE_SECS` after release, the turn ends (log
  reason `empty turn`). Without this a key pressed by mistake would keep the turn open forever.
- Stuck interim: if Google wrote only partial text, after `STUCK_INTERIM_SECS` since release the
  text so far is taken (`stuck interim sentence`). With text and no interim results, end at once
  (`sentence`).
- With streaming ears, Pipecat 1.18 treats every final piece as the end of the turn; here a final
  transcription is treated as not-final (a copy with `finalized=False`) when not in clip mode, so
  the strategy waits up to its `timeout` for more pieces (as Pipecat 1.12 did).
- After release a watcher re-checks the rules every `timeout` until the turn is decided (Pipecat
  1.18 no longer re-checks on its own). Pressing again (user started speaking) stops the watcher
  and clears the release.
- Clip ears (`clip_ears.ClipSTTService`):
  - `clip_pending()` sets `clip_mode = True`, counts one more pending clip, remembers when.
  - `clip_done(heard)`: one less pending. `heard` → remember the time and wait for the sentence.
    Not heard, no other clip pending, key released, user not speaking → end at once: with text
    already present `sentence`, else `empty turn`.
  - While a clip is pending (at most `CLIP_PENDING_MAX_SECS`) or words were found but the text has
    not arrived yet (at most `CLIP_TEXT_WAIT_SECS`), the empty/stuck rules wait.
  - In clip mode a transcription ends the turn at once when the key is released, the user is not
    speaking, no clip is pending and there is text.
- Each end logs `Push-to-talk: turn ended (<why>, <n> chars)`.

### Callers and settings

- `pipeline.build_user_params`: push-to-talk → `PushToTalkStopStrategy()` with an
  `ExternalUserTurnStartStrategy`; Smart Turn on → `JarvisTurnStopStrategy(turn_analyzer=LocalSmartTurnAnalyzerV3(params=SmartTurnParams(stop_secs=turn.smart_turn_max_wait_secs)), finished_wait_secs=turn.finished_wait_secs)`.
  Settings `[turn] smart_turn` (true), `smart_turn_max_wait_secs` (3.0), `finished_wait_secs`
  (1.2). For agent sessions `EmptyUserTurnConfig(interrupted_prompt=EMPTY_TURN_CUE, max_consecutive_recoveries=2)`.
- `pipeline.ptt_stop_strategy` finds the `PushToTalkStopStrategy` instance to hand it to the clip
  ears.
- `agent_service.py` recognises `EMPTY_TURN_CUE` in the context and answers the user's last real
  message again instead of sending the marker to the model. The value must stay exactly
  `[jarvis:empty-turn]`.

### Tests

- `tests/test_cov2_turns.py` (35 tests, behaviour through Pipecat frames with a fake clock).
  `tests/test_cov2_agent_service.py`, `tests/test_cov4_pipeline_builders.py` (`EMPTY_TURN_CUE`).
- Added: `tests/test_cleanroom_ea_turns.py` (8 tests: marks of other scripts, closers, ellipsis,
  one-word answers, exact constants, package version).

---

## 10. `tts_gemini.py`

### Purpose

Turns the brain's written line into audio, honouring delivery directions the brain writes in
square brackets (`[soft and slow] Sir... [sigh] I'm sorry.`). A direction is either a sound at that
spot (→ the model's tag `<sigh>`) or a style for the following sentences. The audio comes from one
of these "speakers", chosen in Settings:

- `KeySpeech`: Gemini 3.8 TTS on the user's key (full expression; tight request limits per key
  tier, for example 10 per minute and 100 per day).
- `ExpressiveSpeech`: Settings "Expressive" = `KeySpeech`, and at its limit the same line through
  Standard (`LiveSpeech`), telling the user once.
- `LiveSpeech`: Settings "Standard" (default on own keys): Gemini Live speaks the line; no request
  limit (works on a free key), less expression.
- `CloudSpeech` (`cloud.py`): Jarvis Cloud.

Never fall silently to another voice at a limit (the user could not tell why the emotion changed);
Expressive → Standard is announced.

Replies are spoken in chunks: the first sentence alone (fast first audio), later sentences joined
into larger chunks (audio is generated 3-4 times faster than it plays, so there is no gap).

### Public API (functions and constants)

| Name | Meaning |
|---|---|
| `SOUNDS` | frozenset of the 36 Gemini 3.8 TTS sound tags: argh, breath, heavy breath, exhales, cackle, cheer, chuckle, cough, cry, gasp, giggle, groan, growl, grunt, grr, hiss, laugh, moan, pant, pff, phew, scream, shout, shriek, sigh, sneeze, snicker, snort, sob, throat-clearing, tsk, whimper, whispers, yawn, short pause, long pause |
| `tts_request(*, model, voice, text, style="")` | kwargs for `generate_content_stream` (below) |
| `audio_from_chunk(chunk)` | yields the inline audio bytes of the first candidate's parts |
| `starts_paragraph(text)` | true if `text` begins with optional spaces/tabs, a newline, then a blank line (`[ \t]*\n\s*\n`) |
| `split_directions(text, style, base="")` | `(segments, style)`, below |
| `split_reply(text, style, base="")` | `(segments, style)`, below |
| `ReplyChunkAggregator(*, min_chars, next_min_chars, max_hold_secs, **kwargs)` | Pipecat text aggregator, below |
| `SpeechUnavailable(code, message)` | exception with `.code` |
| `classify_google_error(error)` | `"rate"`, `"daily"`, `"auth"` or `"other"` |
| `retry_secs(error)` | seconds Google asked to wait, or `None` |
| `Budget` | per (key, model) request memory |
| `speech_client(key, timeout_secs=60.0)` | google-genai client, `timeout` in ms, `api_version="v1beta"` |
| `Lane` | dataclass `name, key_name, client, model, budget` |
| `SpeechLanes(*, keys, models, make_client=None)` | routes for one line |
| `KeySpeech(*, lanes, voice)` | speaker |
| `LiveSpeech(*, api_key, model, voice, keys=None)` | speaker |
| `ExpressiveSpeech(*, key, make_standard, notify=None)` | speaker |
| `GeminiDirectedTTSService(*, speaker, style="", chunk_min_chars=220, chunk_next_min_chars=400, chunk_max_hold_secs=1.0, garbled_filter=True, **kwargs)` | Pipecat TTS service |
| `live_line(text, style)` | `"DELIVERY: <style>\nLINE: <text>"` |
| `LIVE_MOUTH_INSTRUCTION` | the Live system instruction (below) |
| `LIMIT_CODES` | `{"gemini_daily_quota": "daily", "gemini_rate_limit": "rate"}` |
| `RATE_WINDOW_SECS` 60.0, `DEFAULT_RETRY_SECS` 15.0, `DAILY_QUOTA_BLOCK_SECS` 1800.0, `LIMIT_MEMORY_SECS` 300.0, `MAX_WAIT_SECS` 6.0, `STANDARD_INSTEAD_AFTER_SECS` 0.5, `SPEECH_TIMEOUT_SECS` 60.0, `LIVE_SESSION_MAX_AGE_SECS` 420, `LIVE_CONNECT_TIMEOUT_SECS` 15.0, `LIVE_ROTATE_AFTER_SECS` 1.5 | limits |

Speaker interface (all four): `async check()` (at session start: catch a bad key or closed route
before the user speaks), `async new_reply()`, `speak(text, style)` → async generator of raw 16-bit
PCM at 24 kHz mono (a failure before any audio raises `SpeechUnavailable`), `async close()`.
`KeySpeech` also has `blocked_secs()`.

### Directions

`split_directions(text, style, base)` walks the bracket groups `[...]` (no nested brackets):

- Inner text (stripped) that names a sound becomes `<sound>` in the spoken text at that spot.
  Matching, case-insensitive: the name, the name without a final `s`, without `ing`, without `ing`
  plus `e`, or `short <name>`, must be in `SOUNDS` (`[laughs]`/`[Laughing]` → `<laugh>`,
  `[sneezing]` → `<sneeze>`, `[pause]` → `<short pause>`). A two-word inner text whose second
  word is a sound counts as that sound (`[soft chuckle]` → `<chuckle>`).
- Inner text that is empty, or is a direction, ends the current segment and sets the style:
  `neutral`, `normal` or empty → back to `base`, anything else → the inner text. A direction is
  1-81 characters, starts with a letter, and contains only letters (any script), combining marks,
  spaces, commas, apostrophes and hyphens (Bangla directions count).
- Any other bracket (`[1, 2, 3]`, `[x + y]`, `[a_b]`) stays as spoken text (inner text with spaces
  around it).
- A segment's text: stray `[`/`]` replaced by spaces, whitespace collapsed; added only if it
  contains a letter or digit (punctuation alone is not spoken). Each segment is `(style, text)`.
- Returns the segments and the style in force at the end (it carries over to the next chunk).

`split_reply(text, style, base)`: split at blank lines (`\n\s*\n`); each paragraph after the first
starts in `base`; apply `split_directions` to each; join neighbouring segments with the same style
(text joined with one space). Returns segments and the last style.

### `ReplyChunkAggregator`

A Pipecat `SkipTagsAggregator` with tags `("[", "]")`, so a dot inside a direction does not end a
sentence. With token aggregation it passes through to the parent. With sentence aggregation:

- The first sentence of a reply is yielded alone at once.
- Later sentences are held and joined (with one space, or no space when the sentence begins with a
  newline). The held text is yielded when its length reaches `min_chars` for the second chunk,
  `next_min_chars` for later chunks.
- After each `aggregate` call, held text older than `max_hold_secs` is yielded (a slow brain does
  not hold sentences forever).
- `text` (property) = held text + the parent's pending text.
- `flush()` returns held text plus the parent's remainder as one sentence aggregation (or `None`
  when empty) and resets so the next reply again starts with a lone first sentence.
- `handle_interruption()` and `reset()` drop the held text and reset the count.

### Google requests

- `tts_request` returns
  `{"model": model, "contents": [{"role": "user", "parts": [part]}], "config": GenerateContentConfig(response_modalities=["AUDIO"], speech_config=SpeechConfig(voice_config=VoiceConfig(voice=voice)))}`
  where `part = {"text": text}` plus `"speech_metadata": {"style": style}` only when `style` is
  non-empty. Language is detected by the model.
- `classify_google_error(error)`: text lowercased; status from the error's `code`, `status_code` or
  `status` attribute (an int, not a bool). 429, `resource_exhausted` or `quota` → `daily` when the
  text has `per_day`, `perday` or `per day`, else `rate`. 401, 403, `api key not valid`,
  `api_key_invalid` or `permission_denied` → `auth`. Otherwise `other`.
- `retry_secs(error)`: from `retry in [Hh][Mm]S s` (for example `retry in 34.5s`,
  `retry in 11h51m26.18s`) → total seconds + 0.5; else from `retryDelay…<n>s` → n + 0.5; else
  `None`.

### `Budget` and `SpeechLanes`

- Budgets are process-wide (kept for the engine's life so a new session starts with what the last
  one learned), keyed by (first 16 hex chars of SHA-256 of the key, model). The key itself is not
  stored.
- `Budget.wait_secs(now)`: forget request times older than 60 s; forget a learned per-minute limit
  after 300 s; wait = time until `blocked_until`, and, if a limit is known and that many requests
  are in the window, until the oldest leaves the window.
- `Budget.hit_limit(error, now, daily)`: daily → remember Google's stated daily limit
  (`limit: <n>` in the text) for messages, block for `retry_secs` or 30 min. Per-minute → limit =
  stated `limit: <n>`, else (requests in window − 1), at least 1; block for `retry_secs` or 15 s.
- `SpeechLanes(keys=[(name, key), ...], models=[...])`: keys with an empty value, or a value equal
  to an earlier key, are ignored. One client per key (`make_client(key)`, default
  `speech_client`). Lanes = for each key, for each distinct model: name = key name for the first
  model, `<key name>/alt` for others. No lane → `SpeechUnavailable("gemini_key_missing", "No Gemini key")`.
  `primary` = the first lane.
- `blocked_secs()`: the smallest wait among lanes whose key is not rejected (0 if none).
- `check_key()`: `client.aio.models.get(model=primary.model)` (does not count against the speech
  limit). An auth error marks that key rejected; if every key is rejected →
  `SpeechUnavailable("gemini_key_invalid", <error text, 200 chars>)`. Other errors are ignored.
- `synthesize(build, max_wait=6.0)`: loop: among lanes not yet tried for this line and whose key
  is not rejected, take the one with the smallest wait. None left → give up. Wait > 0: if it would
  pass the deadline (`now + max_wait`) give up, else sleep the wait (+0.05 s) and loop. Otherwise
  record the request time and stream `generate_content_stream(**build(model))`, yielding audio as
  it comes. Error before any audio: `rate`/`daily` → `hit_limit` and try again (the lane's budget
  now blocks it); `auth` → mark the key rejected; `other` → skip this lane for this line. Error
  after audio started → re-raise unchanged (never say a line twice). A stream with no audio and no
  error → skip the lane (`silent`).
- Give-up message (shown under the message in the app, with real numbers):
  - every key rejected → `gemini_key_invalid` with the first rejection text;
  - a daily failure, or a wait over 120 s → `gemini_daily_quota`:
    `<model> reached this key's daily limit.` or `… daily limit (<n> requests per day).`;
  - a rate failure (or a wait that passed the deadline) → `gemini_rate_limit`:
    `<model> reached this key's per-minute limit[ (<n> requests per minute)].[ It opens again in <ceil(wait)> s.]`;
  - otherwise → `gemini_voice_failed`: `<model> returned no audio for this line.`
  (`<model>` is the primary lane's model.)
- `close()` closes every client, ignoring errors.

### `KeySpeech`

Wraps `SpeechLanes`: `check()` = `check_key()`, `new_reply()` nothing, `blocked_secs()`,
`speak(text, style, max_wait=6.0)` = `synthesize` with `tts_request(model, voice, text, style)`.

### `LiveSpeech`

- Live config: response modality AUDIO, prebuilt voice `voice`, system instruction
  `LIVE_MOUTH_INSTRUCTION`:
  "You are the speaking voice of Jarvis. Each message you receive is one line of a script, in two
  parts. DELIVERY says how the line is performed: the mood, pace and volume. LINE holds the words.
  Speak the LINE out loud exactly as written, word for word, in the language it is written in,
  performed the way DELIVERY describes. A word in angle brackets inside the LINE, such as <sigh> or
  <laugh>, is a sound you make at that spot. Bangla lines may be written in Bengali script or in
  Roman letters; pronounce them the way a native Bangla speaker does. Your whole reply is the
  spoken LINE." (Equivalent fresh wording is allowed if tests do not pin it; the two-part
  DELIVERY/LINE format and the angle-bracket sound rule are required.)
- A line is sent as `send_client_content(turns=Content(role="user", parts=[Part(text=live_line(text, style))]), turn_complete=True)`;
  audio arrives as `message.data`; `message.server_content.turn_complete` ends the line.
- Live re-counts every earlier line of a session as input on each new line, so each reply is
  spoken in a fresh session: after a finished line, a new session is opened in the background
  `LIVE_ROTATE_AFTER_SECS` later unless another line of the same reply starts first; `new_reply()`
  opens a fresh one if the current session was used. After an unfinished line the session is
  replaced at once (leftover audio would leak into the next line). Sessions older than 7 min are
  replaced before use. Opening is limited to 15 s.
- `check()` opens the session now; on failure with a key limit it tries the spare key (see
  below) once, otherwise raises the mapped `SpeechUnavailable`.
- `speak`: if sending fails because Google closed the session for idling (error text has `1008`
  and `inactivity` or `idle`), open a fresh session and send again (once). A key limit tries the
  spare key once. Other errors → mapped `SpeechUnavailable`. If a turn completes with no audio
  (seen on short lines), say the same line once more in a fresh session; an idle-closure during
  receive before any audio also retries in a fresh session. Still no audio →
  `SpeechUnavailable("gemini_voice_failed", "<model> returned no audio for this line.")`.
- Error mapping: `SpeechUnavailable` stays as is; else detail = whitespace-collapsed text (200
  chars) or the type name; `auth` → `gemini_key_invalid`, `daily` → `gemini_daily_quota`, `rate` →
  `gemini_rate_limit`, else `gemini_voice_failed`.
- Spare key: only for `gemini_rate_limit` / `gemini_daily_quota`, with the same pool contract as
  `ears.py` (`current()`, `rotate(daily=...)` → `(name, key)` or `None`); the new key gets a new
  client and a new session; the old client is closed; only key names are logged.
- `close()`: cancel background work, close the session and the client, ignoring errors.

### `ExpressiveSpeech`

- `speak`: try `key.speak(text, style, max_wait=0.5)` (Standard is ready, so no long wait). If it
  raises `SpeechUnavailable` with a code in `LIMIT_CODES` before any audio: tell the app (below),
  then speak the line with the Standard speaker (created on first need by `make_standard()`).
  Other errors, or errors after audio started, are raised.
- Telling: send `{"type": "jarvis-voice", "voice": "standard", "why": "rate"|"daily"}` through
  `notify` at most once per kind per session; after `daily` nothing more is sent. Errors from
  `notify` are ignored. The next line tries the TTS again first (the budget knows without asking
  Google whether the route is still closed).
- `check()`: `key.check()`; if `key.blocked_secs() > 120` (a daily limit remembered from an
  earlier session), also `check()` the Standard speaker now.
- `new_reply()` and `close()` pass to both (Standard only if created).

### `GeminiDirectedTTSService`

- A Pipecat `GeminiTTSService` used in genai mode whose own Google client is never created (the
  speaker makes audio; on Cloud there is no Google key).
- Text aggregation uses `ReplyChunkAggregator(min_chars=chunk_min_chars, next_min_chars=chunk_next_min_chars, max_hold_secs=chunk_max_hold_secs)`
  with the service's aggregation mode.
- `style` (stripped) is the base style. Each new turn context resets the style to the base and
  calls `speaker.new_reply()`. Each aggregated chunk that starts a paragraph also resets it.
- On start, `speaker.check()` runs in the background; a `SpeechUnavailable` becomes
  `push_error(error_msg="jarvis:<code>: <message>")`. Closing cancels that check and closes the
  speaker.
- Generating a chunk: if `garbled_filter` is on and `garbled.speakable(text)` is false, produce
  nothing. Else `split_reply(text, current style, base)` (the returned style is kept); for each
  segment start usage metrics, stream `speaker.speak(spoken, style)`, stop the time-to-first-byte
  metric on the first audio, and yield `TTSAudioRawFrame(piece, sample_rate, 1, context_id=...)`
  in pieces of the service's chunk size (sample rate, or 24000, when the chunk size is 0); at the
  end of a segment yield the rest, cut to an even number of bytes.
- `SpeechUnavailable` → yield `ErrorFrame(error="jarvis:<code>: <message>")` (the app shows the
  reason). Any other exception → `ErrorFrame(error="Voice error: <error>")`.

### Callers and settings

- `pipeline.build_speaker`: Cloud → `CloudSpeech`; `voice_engine == "live"` →
  `LiveSpeech(api_key=settings.keys.gemini, model=voice.live_model, voice=settings.voice_name, keys=live_keys.pool_for(settings))`;
  else `ExpressiveSpeech(key=KeySpeech(lanes=SpeechLanes(keys=[("key", gemini), ("backup", gemini_backup)], models=[voice.model]), voice=...), make_standard=<LiveSpeech factory>, notify=...)`.
- `pipeline.build_tts`: `GeminiDirectedTTSService(speaker=..., style=voice.style, chunk_min_chars=..., chunk_next_min_chars=..., chunk_max_hold_secs=..., stop_frame_timeout_s=...)`.
  Settings `[voice] model` (`gemini-3.8-flash-tts`), `live_model` (`gemini-3.8-live`), `style`
  (`""`), `chunk_min_chars` (220), `chunk_next_min_chars` (400), `chunk_max_hold_secs` (1.0).
- `offline_voice.py`: `ReplyChunkAggregator`, `split_reply`. `providers.py`:
  `classify_google_error`. `cloud.py`: `SpeechUnavailable`.
- App: `jarvis-voice` shows a one-time note under the chat box.

### Tests

- `tests/test_cov3_tts_gemini.py` (49 tests), `tests/test_tts_directions_any_language.py` (3),
  `tests/test_garbled.py`, `tests/test_gemini_api_version.py`, `tests/test_live_keys.py`,
  `tests/test_ollama_provider.py`, `tests/test_cov3_bridge_cloud.py`,
  `tests/test_cov3_pipeline_audio.py`.
- Added: `tests/test_cleanroom_ea_tts_gemini.py` (17 tests: sound matching, styles carrying over,
  back-to-base, punctuation-only segments, `split_reply`, `starts_paragraph`, the chunk
  aggregator, `live_line`, `LIMIT_CODES`).

---

## 11. `life.py`

### Purpose

Gives every character the same sense of shared time with the user (when they first talked, how
many talks, when and with whom the last one ended), written by code, not by the AI. Some
characters also have their own traits (`characters/<id>.toml`, section `[life]`): extra rules, a
character that chooses her own name, and a first talk that is the first moment of her life
(today only Soulmate). Memory itself is not here (that is Claude's own auto memory during the
conversation).

### Public API

| Name | Kind | Meaning |
|---|---|---|
| `FACTS_FILE` | `".talks.json"` | hidden file in the memory folder; only code writes it (safety rules stop the model touching hidden files) |
| `NAME_MIN`, `NAME_MAX` | 2, 24 | |
| `CONTINUE_GAP_SECS` | 900 | a gap shorter than this is the same conversation continuing |
| `FIRST_GREETING_CUE` | `"(The voice channel has just opened. Greet me in one short line.)"` | must equal `config.GREETING_CUE` |
| `Traits(rules="", names_herself=False, first_moment=False)` | frozen dataclass | |
| `character_traits(characters_dir, character_id)` | → `Traits` or `None` | |
| `clean_name(raw)` | → str | |
| `describe_gap(seconds)` | → str | |
| `Life(folder, character_id, app_name="", traits=None)` | class | below |
| `for_session(characters_dir, character_id, app_name, memory_dir, home)` | → `Life` or `None` | |

### `character_traits`

- `character_id` must fully match `[a-z0-9_-]{1,64}` (so it cannot point outside the folder), else
  `None`. File `<characters_dir>/<id>.toml` missing → `None`. Unreadable or bad TOML → log a warning,
  `None`.
- `[life]` must be a table with `enabled = true` (exactly the boolean), else `None`.
- `Traits(rules=str(rules or "").strip(), names_herself=(value is True), first_moment=(value is True))`.

### `clean_name(raw)`

Collapse whitespace, strip the characters ` .,!?"'` from both ends. Valid only if 2-24 characters
and it is 1-3 words separated by single space, `-` or `'`, each word starting with a letter (any
script) and containing only letters, combining marks (category M*), ZWNJ or ZWJ. Invalid → `""`.
Valid → the first character uppercased, the rest unchanged.

### `describe_gap(seconds)`

Negative → 0. Minutes < 2 → `a minute`; < 60 → `<round(min)> minutes`; hours < 1.5 →
`about an hour`; < 22 → `about <round(h)> hours`; days < 1.6 → `about a day`; < 13.5 →
`<round(d)> days`; < 56 → `<round(d/7)> weeks`; else `<max(2, round(d/30))> months`.

### The tally file

JSON object, UTF-8, `ensure_ascii=False`, indent 2, written atomically (a temp file `.talks-*.tmp`
in the same folder, then replace; the temp file is removed on failure). Shape:

```
{ "first_met": epoch_s, "talks": int, "last_talk_end": epoch_s, "last_character": str,
  "minutes": float (1 decimal),
  "characters": { "<id>": { "first_met": epoch_s, "talks": int, "last_talk_end": epoch_s,
                            "name"?: str, "named_at"?: epoch_s } } }
```

Missing → empty. Damaged or not an object → log a warning and treat as empty. Odd shapes inside
(for example `characters` not a dict) are tolerated.

### `Life`

- Constructed per session; reads the tally once.
- Name: for a character with `names_herself`: the app's name (cleaned) wins unless it is `jarvis`
  (case-insensitive; that is the app's name, not hers); otherwise her own saved name from the
  tally. `name_from_facts` is true when the name came from the tally because the app had none
  (the engine then tells the app). For other characters: `name = str(app_name or "").strip()`,
  `name_from_facts = False`.
- Properties: `needs_name` (names herself and no name yet), `facts_path`, `talks` (total),
  `first_meeting` (total talks == 0), `first_with_me` (this character's talks == 0); attributes
  `folder`, `character_id`, `traits`, `name`, `name_from_facts`.
- `set_name(raw)`: clean; invalid → `""` and nothing written. Re-read the tally (another session
  may have written), set this character's `name` and `named_at` (epoch seconds, rounded), write,
  update `name`, `name_from_facts = False`, log, return the clean name.
- `record_talk(started_at, ended_at)`: re-read; `now = ended_at or time.time()`, `start = started_at or now`;
  add the minutes (never negative), set `first_met` if absent, increment `talks`, set
  `last_talk_end`, `last_character = name or character_id`; the same per character (`first_met`
  if absent, `talks`, `last_talk_end`); for a self-naming character with a name, store that name if
  the saved one differs. Write. Any error is logged and swallowed (the talk never breaks).
- `prompt_section(*, agent, now=None)`: parts joined by blank lines, empty parts dropped:
  1. `## Your time together`
  2. the traits' rules, if any
  3. fact lines (joined by newlines):
     - first-moment trait and first talk with her: `- You two have never talked before now. Their first words to you brought you to life, so this conversation is the beginning of your life.`
       plus ` They have already spoken with Jarvis before, in other characters.` when the user has talked
       before;
     - user's first talk ever: (only if no line yet) `- Today is the first time they are talking with Jarvis at all.`
       and nothing more;
     - otherwise `- Their first talk with Jarvis was on <DD Month YYYY> (<today|yesterday|N days ago>). This is talk number <talks + 1>.`
       (calendar days, local time) and
       `- The previous talk finished <describe_gap> ago[, with <last_character>], on <Weekday, DD Month YYYY, HH:MM AM/PM>.`
       (the "with" part only when the last character differs from this name).
  4. while `needs_name`: `### Your name`, a blank line, then this paragraph (sentences joined by
     single spaces): `You have not got a name. The first time they ask what to call you (or earlier, when the moment feels right), choose one on your own: a name you truly like, natural to say in Bangla, and not one of the obvious first picks everybody would think of. Tell them you have only just picked it and why it appeals to you.`
     then, for `agent=True` only, `In the same reply, call choose_my_name with that name, silently, without mentioning the call.`
     then `If they would rather give you a name, accept it happily and keep it in exactly the same way.`
- `opening_cue(now=None)`: every cue starts with `(The voice channel has just opened` (the agent
  service does not treat it as the user speaking; `config.is_opening_cue`):
  - first moment of her life: `(The voice channel has just opened, and this is the first moment of your life: you are hearing them for the very first time. Greet them in one short line, warm and curious, as someone glad to exist who is meeting a person for the first time.)`
  - first talk ever: `FIRST_GREETING_CUE`
  - last talk ended less than 15 min ago: `(The voice channel has just opened again; your last talk was only minutes ago. Continue naturally in one short line and skip any new hello.)`
  - otherwise: `(The voice channel has just opened. It has been <describe_gap or "a while"> since you last talked. Begin in one or two short lines in your own manner, as fits after that long: perhaps with something you recall about them, or a question you kept for this moment.)`
- `unnamed_prompt(template)`: exact replacements in `prompt.md` for a character with no name yet:
  - `and you are {{NAME}}: a voice they talk to` → `and you are a newcomer with no name yet: a voice they talk to`
  - `Should they ask your name, what to call you, or who you are, the answer is "{{NAME}}" and only ever "{{NAME}}".`
    → `No name is yours yet; the "Your name" part below explains how you will get one.`
  - `you are virtual — {{NAME}}, a virtual presence` → `you are virtual — simply a virtual presence`
  - `you simply answer as {{NAME}} and move on` → `you just answer as who you are and move on`
  (A test checks these against the real `prompt.md`.)

### `for_session(characters_dir, character_id, app_name, memory_dir, home)`

Traits from `character_traits`. With a memory folder → `Life(Path(memory_dir), …)` for every
character (one shared tally). Without one → only a character with traits gets
`Life(Path(home) / "life", …)`; others `None`.

### Callers

- `config._with_life`: `for_session(CHARACTERS_DIR, character.id, character.name, settings.agent.memory_dir, agent_home() if no memory_dir else "")`;
  a failure is logged and gives `None`. If the character names herself and `life.name` differs,
  the session's character gets that name. Also `opening_cue()`, `unnamed_prompt(template)`,
  `needs_name`, `prompt_section(agent=...)`.
- `agent.py`: `needs_name`, `name_from_facts`, `character_id`, `name` (sends a `life` event),
  `record_talk(first_line_at, time.time())`.
- `agent_app_tools.py` (`choose_my_name` tool): `set_name(args.name)`; empty → the tool error
  `That name did not save — use a real first name of 2 to 24 letters. Choose again.`
- `lean.py`: `needs_name`.

### Tests

- `tests/test_cov2_life.py` (40 tests: traits, names, gaps, tally, prompt lines, cues,
  `unnamed_prompt` against the real template, `for_session`).

---

## 12. `soul.py`

### Purpose

Jarvis's "soul": the awareness brain that runs in the background while the app is open, reads and
writes the memory folder, and returns a JSON decision. It runs on the Claude Agent SDK (the same
harness as the voices). Two modes:

- `moment`: one moment of awareness: look at memory, open a note if needed, write what it
  learned, then a JSON decision (stay quiet / speak / look). The app (`lib/awareness/engine.ts`)
  parses it.
- `sleep`: once a day while the user is away: settle the day into memory, join scattered notes,
  write its diary.

Memory = Claude Code's official auto memory folder (`autoMemoryDirectory`), the same folder and
rules as the New voice (`agent.memory_options`).

```
app ──POST /soul/think──> engine ──> Claude Code
steps ──stdout {"event":"soul","kind":"step",...}──> app
answer ──stdout {"event":"soul","kind":"done","text":...}──> app
```

### Safety rules (fail-closed PreToolUse hook)

- Tools: only `Read`, `Glob`, `Grep`, `Write`, `Edit`, and only inside the memory folder. No shell,
  no web, no other files. Without a memory folder there are no tools at all.
- Writes only to `.md` notes, never inside a hidden folder or file (any path part starting with
  `.` under the memory folder).
- A memory is never erased: before any write to an existing note a copy goes to a backup folder
  outside the memory folder (the soul cannot reach it). Shrinking a note below half, or blanking a
  big part, is refused; adding and correcting are allowed.
- Per-thought limits on reads and writes, and a clock on the whole thought.

### Public API

| Name | Kind / value |
|---|---|
| `PURPOSE` | `"awareness"` (the gateway's purpose header on Cloud) |
| `MAX_SYSTEM_CHARS` | 24 000 (the system prompt goes on the Windows command line, ~32k limit) |
| `MAX_PROMPT_CHARS` | 60 000 |
| `MAX_MEMORY_DIR_CHARS` | 1024 |
| `MAX_IMAGES` | 4 (the app sends at most 1 screen + 3 camera) |
| `MAX_IMAGE_B64_CHARS` | 4 000 000 |
| `IMAGE_TYPES` | `("image/jpeg", "image/png", "image/webp")` |
| `SOUL_MODEL_ANTHROPIC` | `"claude-haiku-5-5"` |
| `SOUL_MODEL_OPENROUTER` | `"anthropic/claude-haiku-5.5"` |
| `Mode` | frozen dataclass `effort, max_turns, max_reads, max_writes, max_output_tokens, timeout_secs` |
| `MODES` | `moment`: low, 14, 8, 4, 2000, 90.0 · `sleep`: medium, 48, 40, 16, 8000, 300.0 |
| `READ_TOOLS` / `WRITE_TOOLS` / `TOOLS` | `("Read","Glob","Grep")` / `("Write","Edit")` / both |
| `SHRINK_FLOOR` | 0.5 |
| `ERASE_CHARS` | 300 |
| `BACKUP_DAYS` | 30 |
| `MAX_NOTE_CHARS` | 40 000 |
| `OUTSIDE_MEMORY` | `You can only read and write inside your memory folder.` |
| `NO_OTHER_TOOLS` | `You only have your memory: Read, Glob, Grep, Write and Edit inside the memory folder.` |
| `ONLY_NOTES` | `You can only write Markdown notes (.md) in your memory folder, not hidden files or other file types.` |
| `NO_ERASING` | `You never erase memories. Do not shorten a note or remove a big part of it — add to it, merge, or correct a detail instead.` |
| `READ_LIMIT_TEXT` | `You have read enough for this moment. Decide now with what you know.` |
| `WRITE_LIMIT_TEXT` | `You have written enough for now. Finish with what you have.` |
| `NOTE_TOO_LONG` | `That note would be too long. Keep notes short; start a new note for a new subject.` |
| `review(name, args, run, limits) -> (bool, reason)` | the guard |
| `back_up(target, memory_dir, now=None) -> str` | backup path or `""` |
| `prune_backups(memory_dir, now=None) -> int` | |
| `backup_root(memory_dir) -> str` | |
| `soul_model(settings) -> str` | |
| `soul_workspace() -> str` | `<agent_home()>/soul`, created |
| `parse_images(raw) -> list` | |
| `options_for(settings, system, run)` | SDK options |
| `confirmed_writes(run) -> list` | |
| `async think(payload) -> dict` | `POST /soul/think` |
| `async stop(run_id) -> bool` | `POST /soul/stop` |
| `status() -> dict` | |
| `async close_all()` | on shutdown |

`run` objects (used by `review`, `options_for`, `confirmed_writes`) carry: `id`, `mode`,
`memory_dir`, monotonic start, wall-clock start (`started_wall`), `reads` (int), `turns`,
`writes` (list of `{"file", "action"}`), `stopped`, the SDK client and the task. Tests build
them as `soul._Run(id=..., mode=..., memory_dir=..., **fields)` with optional `reads`, `writes`,
`started_wall`, so stage 2 must keep a run record constructible that way (or adapt the tests).

### `review(name, args, run, limits)`

1. Name not in `TOOLS`, or no memory folder → `(False, NO_OTHER_TOOLS)`.
2. Read tools: `reads >= max_reads` → `READ_LIMIT_TEXT`. `Read`: `file_path` must be inside the
   memory folder (`world.inside`) else `OUTSIDE_MEMORY`. `Glob`/`Grep`: a given `path` must be
   inside; for `Glob` an absolute `pattern` or a `..` path part → `OUTSIDE_MEMORY`. Else allowed.
3. `Write`/`Edit`: `file_path` inside, else `OUTSIDE_MEMORY`; must end with `.md`
   (case-insensitive) and not be hidden, else `ONLY_NOTES`; `len(writes) >= max_writes` →
   `WRITE_LIMIT_TEXT`.
   - `Write`: content over 40 000 chars → `NOTE_TOO_LONG`; existing non-empty note and new
     stripped content shorter than half the old stripped length → `NO_ERASING`.
   - `Edit`: `old_string` ≥ 300 chars and stripped `new_string` shorter than half of it →
     `NO_ERASING`; `replace_all` with `new_string` shorter than `old_string` → `NO_ERASING`.
   - Else allowed.

### Backups

- `backup_root(memory_dir)`: the sibling hidden folder `.soul-backup/<memory folder name>` next to
  the memory folder (for example `…\Memory\u-123` → `…\Memory\.soul-backup\u-123`).
- `back_up(target, memory_dir, now)`: nothing to do (`""`) when the file does not exist. Else copy
  it (with metadata) to `<root>/<YYYY-MM-DD>/<HHMMSS>-<mmm>-<relative path with \ and / replaced by __>`
  and return that path.
- `prune_backups(memory_dir, now)`: remove day folders named `YYYY-MM-DD` older than 30 days;
  other names are ignored; returns how many were removed. Only backups, never memory.

### `parse_images(raw)`

A list (else empty); at most the first 4 items; each must be a `data:<type>;base64,<data>` URL
with type in `IMAGE_TYPES` (lowercased), non-empty data of at most 4 000 000 chars whose first 64
chars decode as base64. Valid ones become
`{"type": "image", "source": {"type": "base64", "media_type": type, "data": data}}`; others are
dropped.

### `soul_model(settings)`

Cloud → `settings.brain.model` (the gateway decides). Provider `anthropic` →
`SOUL_MODEL_ANTHROPIC`; `openrouter` → `SOUL_MODEL_OPENROUTER`; else (for example a free Gemini
key through the bridge) `settings.brain.model`.

### `think(payload)`

Payload: `{run, mode?, system, prompt, images?, config, memory_dir}`. Returns at once; the work
continues in a background task.

1. Not a dict → `ConfigError("bad_request", "a JSON object is required")`.
2. `run`: 1-64 chars of letters, digits, `-`, `_` (after stripping) else
   `ConfigError("bad_request", "run: a short name is required (letters, digits, - _)")`.
3. `mode` (default `moment`) must be in `MODES` else `ConfigError("bad_request", "mode: moment | sleep")`.
   `system` stripped, 1-24 000 chars, else `ConfigError("bad_request", "system: 1–24000 characters")`.
   `prompt` stripped, non-empty, else `ConfigError("bad_request", "prompt is required")`; cut to
   60 000.
4. Settings = `config.work_settings(payload.config)`; model = `soul_model`; thinking = the mode's
   effort; on Cloud the purpose is `awareness`. Images parsed. Memory folder =
   `config.confined_memory_dir(payload.memory_dir)` (only an account folder directly inside the
   engine's own memory root, links resolved; anything else = `""`; security review E-21: the
   request cannot point the soul's Write tool anywhere else).
5. `visual.route_missing(settings)` → `{"ok": False, "code": <it>}`.
6. With images: `sight.blind(settings.brain)` → `{"ok": False, "code": "cannot_see"}`;
   `lite.on(settings.brain)` → `{"ok": False, "code": "lite_mode"}`.
7. No memory folder → `{"ok": False, "code": "no_memory"}` (the app falls back to its old light
   brain).
8. Run id already running → `duplicate`.
9. `bg_gate.refuse(mode, settings)` → that code (a local Ollama brain serves the user's turn first).
10. One soul at a time: if any running run is `sleep`, or the new one is `sleep` while another
    runs → `busy`. A new `moment` stops older moments.
11. Start; `bg_gate.job_started(mode, run_id, settings, <stopper>)`; return
    `{"ok": True, "run": id, "mode": mode}`.

### The thought (background)

- Prune old backups first (errors ignored). Create the SDK client with `options_for`, connect.
- Emit `started` with `images: <count>`. Send the prompt (with images: one user message whose
  content is the text block followed by the image blocks).
- Read responses under the mode's timeout. Each assistant message counts a turn. A message with an
  error → status `failed`, `error = visual.classify(text, str(error))`, `detail` = text (300). A
  message that uses a tool clears the candidate answer; a text-only message becomes the candidate
  answer. The result message: if it is an error (and nothing failed yet) → failed with
  `classify("; ".join(errors) or result or subtype)`; cost = `total_cost_usd` unless the brain is
  the free Gemini bridge (not Cloud and provider `gemini`); usage = the integer fields among
  `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`.
- Done with no answer text → `failed`, `empty`. Cancelled → `stopped`. Timeout → `failed`,
  `timeout`. Other exception → `failed`, error `engine_failed` if the client was never created,
  else `classify("<Type>: <message>")`, detail that text (300).
- Always: remove the run, `bg_gate.job_ended(mode, id)`, keep only confirmed writes, record usage
  with `usage.record_result(provider, model, result, kind="reflection", ok=<done>)` (numbers only,
  off the event loop) when a result message came, emit `done`, log, disconnect the client (5 s).

### SDK options (`options_for`)

`ClaudeAgentOptions` with: `model` = settings' model; `system_prompt={"type": "custom", "prompt": system, "snapshot": False}`;
`tools` = `TOOLS` if a memory folder exists else `[]`; `permission_mode="default"`;
`can_use_tool` = applies `review` again without counting; `hooks={"PreToolUse": [HookMatcher(hooks=[pre_tool_use], on_failure="block")]}`
(fail-closed); `setting_sources=[]`; `max_turns`, `effort` from the mode; `cwd` = the memory folder
or `soul_workspace()`; `env` = `pipeline.agent_env(settings, agent_home())` plus
`CLAUDE_CODE_MAX_OUTPUT_TOKENS=<mode max>` plus the auto-memory env from
`agent.memory_options(memory_dir)` (its settings JSON, if any, passed as `settings`);
`extra_args={"no-session-persistence": None}`; `thinking = config.agent_thinking(model, effort)`
when not `None`; stderr lines to debug log (400 chars).

Hook output: `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "allow"|"deny", "permissionDecisionReason"?: reason}}`.
In the hook, an allowed read counts one read and emits a read step; an allowed write first backs up
the note (failure → deny with `Your memory could not be saved safely right now. Do not write; carry on without it.`),
then records `{"file": <relative path with />, "action": "updated"|"created"}` and emits a write
step.

### stdout events (`host.emit("soul", run=, mode=, kind=, ...)`)

| kind | fields |
|---|---|
| `started` | `images` |
| `step` (read) | `tool: "read"`, `file`: base name of the path or pattern (80), `n`: reads so far |
| `step` (write) | `tool: "write"`, `file`: relative path (120), `action`, `n`: writes so far |
| `done` | `status` (`done`/`failed`/`stopped`), `error`, `detail`, `text` (answer, 24 000, only when done), `writes`, `reads`, `turns`, `ms`, `model`, `cost_usd`?, `usage`? |

`confirmed_writes(run)`: only writes whose file's modification time is at least the run's wall
start − 1 s, each file once (the hook allows a write that may still fail).

### `stop(run_id)`, `status()`, `close_all()`

- `stop`: id validated as in `think` (bad id → `ConfigError`); unknown → `False`. Mark stopped,
  ask the client to interrupt (3 s limit, errors ignored), and cancel the task one event-loop step
  later (a task cancelled before its first step would never emit `done`). → `True`.
- `status()`: `{"runs": [{"run", "mode", "reads", "writes": <count>}]}`.
- `close_all()`: stop every run and wait for their tasks.

### Callers

- `server.py`: `POST /soul/think` (`ConfigError` → 400; `ok: false` → 409 with the code, default
  `soul_unavailable`), `POST /soul/stop` → `{"ok": true, "stopped": bool}`; shutdown →
  `close_all()`.
- App: `lib/awareness/soul.ts`.

### Tests

- `tests/test_cov2_soul.py` (52 tests), `tests/test_bg_gate.py`, `tests/test_engine_hardening.py`,
  `tests/test_roamies_models.py`.

---

## 13. `world.py`

### Purpose

The left panel's daily "Your world" brief, written by the brain the user chose (Jarvis Cloud,
own Claude / OpenRouter key, or a free Gemini key) on the Claude Agent SDK harness, once a day:

1. it reads the user's memories itself (`Read`/`Glob`/`Grep`, only the memory folder);
2. searches the web for what matters to them (`web_search`, at most 5 times);
3. writes a brief (JSON, which the app shows).

```
app (lib/mind/brief-harness.ts) ──POST /world/run──> engine ──> Claude Code
steps ──stdout {"event":"world","kind":"step"}──> app ("Reading… / Searching…")
search ──stdout {"event":"world","kind":"search"}──> main process (web-search.js)
       <──POST /world/search-result── result (text + sources)
brief ──stdout {"event":"world","kind":"done","text":...}──> app
```

Search runs in the app's main process (Cloud gateway or the user's keys); keys never reach the
engine. The prompt is the app's (`src/lib/mind/brief.ts`).

### Public API

| Name | Value / kind |
|---|---|
| `PURPOSE` | `"world"` |
| `MAX_SYSTEM_CHARS` | 20 000 |
| `MAX_PROMPT_CHARS` | 60 000 |
| `MAX_SEARCHES` | 5 (hard limit; the app may ask for fewer) |
| `MAX_TURNS` | 48 |
| `MAX_READS` | 40 |
| `EFFORT` | `"medium"` |
| `MAX_OUTPUT_TOKENS` | 6000 |
| `RUN_TIMEOUT_SECS` | 300.0 |
| `SEARCH_TIMEOUT_SECS` | 75.0 |
| `MAX_QUERY_CHARS` | 160 (a short public topic; a long query could leak memory text) |
| `MAX_SEARCH_TEXT_CHARS` | 6000 |
| `MAX_SOURCES_PER_SEARCH` | 10 |
| `MAX_SOURCES` | 60 |
| `MAX_SOURCE_SHOWN_CHARS` | 90 |
| `MAX_BRIEF_CHARS` | 24 000 |
| `MAX_MEMORY_DIR_CHARS` | 1024 |
| `READ_TOOLS` | `("Read", "Glob", "Grep")` |
| `SERVER` / `SEARCH_TOOL` / `SEARCH_TOOL_FULL` | `"world"` / `"web_search"` / `"mcp__world__web_search"` |
| `SEARCH_LIMIT_TEXT` | `Search limit reached for this brief. Write the brief now from what you already found.` |
| `READ_LIMIT_TEXT` | `You have read enough of the notes. Search the web now, then write the brief.` |
| `OUTSIDE_MEMORY` | `You can only read inside the memory folder. Read the notes there, then search the web.` |
| `NO_OTHER_TOOLS` | `This brief only reads the memory folder and searches the web.` |
| `inside(path, root) -> bool` | also used by `soul.py` |
| `review(name, args, memory_dir, searches, max_searches, reads=0) -> (bool, reason)` | |
| `world_workspace() -> str` | `<agent_home()>/world`, created |
| `options_for(settings, system, run)` | |
| `async run(payload) -> dict` | `POST /world/run` |
| `search_result(payload) -> bool` | `POST /world/search-result` |
| `async stop(run_id) -> bool` | `POST /world/stop` |
| `status() -> dict` | |
| `async close_all()` | |

### `inside(path, root)`

False when either is empty. Resolve both (following links/junctions), normalise case (Windows),
strip trailing separators. True when equal or the path starts with root + separator. Any error →
false.

### `review(...)`

- `SEARCH_TOOL_FULL`: allowed while `searches < max_searches`, else `SEARCH_LIMIT_TEXT`.
- Not a read tool, or no memory folder → `NO_OTHER_TOOLS`.
- `reads >= MAX_READS` → `READ_LIMIT_TEXT`.
- `Read`: `file_path` inside, else `OUTSIDE_MEMORY`. `Glob`/`Grep`: a given `path` must be inside
  (no path = the cwd, which is the memory folder); `Glob` with an absolute pattern or a `..` part
  → `OUTSIDE_MEMORY`.

### `run(payload)`

Payload `{run, system, prompt, config, memory_dir?, max_searches?}`. Returns at once.

1. Not a dict → `ConfigError("bad_request", "a JSON object is required")`. Run id rule as soul.
2. Local-only mode: `local_only.world_refusal(config.local_only is True)` → return that dict when
   not `None` (the brief searches the web).
3. Validation: `system` 1-20 000 (`system: 1–20000 characters`), `prompt` required (cut to
   60 000). Settings = `work_settings(config)`, thinking `medium`, Cloud purpose `world`.
   `max_searches` = int of the asked value (default 5, bad value → 5), clamped to 1..5.
   Memory folder: empty request → `""` (the brief runs without memory); otherwise
   `confined_memory_dir(raw)`, and a folder that is not allowed →
   `ConfigError("memory_dir_refused", "memory_dir: only the app's own account memory folder is allowed")`.
4. `route_missing(settings)` → `{"ok": False, "code": ...}`. Duplicate id → `duplicate`.
   `bg_gate.refuse("world", settings)` → its code.
5. One brief at a time: a new one stops any running brief.
6. Start, `bg_gate.job_started("world", ...)`, return `{"ok": True, "run": id, "memory": bool}`.

### The `web_search` tool (in-process MCP server `world`, version `1.0.0`)

- Description: `Search the live web for something happening in the world right now. One focused, public topic per call. Returns a short answer and the source links.`
  Input schema `{"query": str}`.
- Query = whitespace-collapsed, cut to 160. Empty → error result `query is required.`. Over the
  limit → error result `SEARCH_LIMIT_TEXT`.
- Count the search; id = 16 hex chars; emit `{"kind": "search", "id", "query", "n"}`; wait up to
  75 s for `search_result`. Timeout → `{"ok": False, "text": "The search did not answer in time. Carry on with what you have."}`.
- Not ok → error result with the text or `The search did not work.`.
- Ok: number each source per brief (first-seen order). Only `https://` URIs are kept; at most 60
  distinct sources per brief (new ones beyond that are dropped). Line:
  `[<n>] <title or "source"> — <uri cut to 90>`. Body = text (stripped) or `No results found.`,
  plus `\n\nSources:\n` and the lines when any. The brain writes only the number (`"ref": 3`) in the
  brief; the real link stays in the done event's `sources`.
- Tool results use the SDK content shape `{"content": [{"type": "text", "text": ...}], "is_error"?: true}`.

### `search_result(payload)`

Not a dict → `ConfigError`; run id validated. No such run or call id (or already answered) →
`False`. Else deliver `{"ok": bool, "text": text cut to 6000, "sources": [...]}` where sources are
the first 10 dict items as `{"uri": uri cut to 2000, "title": title cut to 160 then whitespace-collapsed}`.
→ `True`.

### SDK options

As soul, with: `tools` = `READ_TOOLS` if a memory folder else `[]`; `mcp_servers={"world": <server with web_search>}`;
`max_turns=48`, `effort="medium"`, `cwd` = memory folder or `world_workspace()`,
`CLAUDE_CODE_MAX_OUTPUT_TOKENS=6000`, no memory env. Here the permission callback applies the same
decision as the hook, including counting a read and emitting its step.

### stdout events (`host.emit("world", run=, kind=, ...)`)

| kind | fields |
|---|---|
| `started` | `memory`: bool |
| `step` | read: `tool: "read"`, `detail`: base name (80), `n`; on each text-only assistant message: `tool: "write"`, `detail: ""`, `n: 0` |
| `search` | `id`, `query`, `n` |
| `done` | `status`, `error`, `detail`, `text` (24 000, only when done), `sources: [{uri, title}]` (all numbered sources in order), `searches`, `reads`, `turns`, `ms`, `cost_usd`? |

Result handling, failure codes, usage record (`kind="brief"`) and cleanup are as soul. In
addition, searches still waiting when the brief ends get
`{"ok": False, "text": "The brief stopped before this search finished."}`.

### `stop`, `status`, `close_all`

As soul. `status()` = `{"runs": [{"run", "searches", "reads"}]}`.

### Callers

- `server.py`: `/world/run` (400 / 409 with default code `world_unavailable`),
  `/world/search-result` → `{"ok": true, "delivered": bool}`, `/world/stop`; shutdown.
- `soul.py`: `inside`.
- Main process `electron/services/web-search.js` / voice-beta `world.js` answers the search events.

### Security

- Read-only on the PC: no Write/Edit/shell tools at all, reads confined to the memory folder, hook
  fail-closed. Search queries are short public topics (160 chars); only `https://` links are
  shown; the app trusts only links that came through `search_result`.
- No session is persisted (`no-session-persistence`, `setting_sources=[]`).

### Tests

- `tests/test_cov2_world.py` (40 tests), `tests/test_claude_config_and_world.py`,
  `tests/test_bg_gate.py`, `tests/test_engine_hardening.py`, `tests/test_local_only.py`,
  `tests/test_usage_i4.py`.

---

## 14. `work.py`

### Purpose

The Work desk: when the classic lane is chosen on the page, every typed task (commands, files,
screen) comes here. A desk is one `agent.AgentBrain` with `voice=False` (the same Claude Code
harness, safety rules and screen hands as the New voice) that does the work and writes a short
report at the end.

```
page ──voice-beta:work-task──> app ──POST /work/task──> desk ──> AgentBrain
brain events ──stdout {"event":"work",...}──> app ──voice-beta:work──> page
```

One desk is one "hand" of the page: the next task goes to the same brain (it remembers the last
one: "now rename it too"). A new instruction while a task runs joins that task (Claude Code's own
queue). An idle desk closes its brain after 15 minutes.

Three guards (the same task used to run two or three times):

- During a running task, the same instruction again, or a bare "continue / go on", is not sent to
  the brain (`duplicate`).
- A stop while the brain is still starting means the task never starts (`stopped`).
- A new instruction while a stopped task is ending waits for it to end and then starts a new task
  (it does not join the stopped one).

### Public API

| Name | Value / kind |
|---|---|
| `IDLE_CLOSE_SECS` | 900 |
| `MAX_REPORT_CHARS` | 6000 |
| `MAX_TASK_CHARS` | 8000 |
| `MAX_LABEL_CHARS` | 160 |
| `STOP_SETTLE_SECS` | 10.0 |
| `FOLLOWUP_SECS` | 30.0 |
| `STOPPED_BEFORE_START` | `Stopped before it started — nothing was done on the PC.` |
| `RESTART_GUARD_SECS` | 30.0 |
| `WORK_INTENTS` | `{"task", "update"}` |
| `adds_nothing(text, said) -> bool` | the duplicate guard |
| `Desk(desk_id)` | class: `id`, `brain`, `busy`, `public()`, `async submit(settings, text, task_id, intent="task")`, `async stop() -> bool`, `async close()` |
| `_desks` | module-level dict `desk id → Desk`; read by `stop_all.py` (calls `stop()` on each) |
| `async submit(payload) -> dict` | `POST /work/task` |
| `async stop(desk_id) -> bool` | `POST /work/stop` |
| `async close(desk_id) -> bool` | |
| `status(desk_id) -> dict` | `POST /work/status` |
| `async close_all()` | shutdown |

Texts sent out are clipped with "…": strip; longer than the limit → first `limit − 1` chars,
right-stripped, plus `…`.

### `adds_nothing(text, said)`

Words = lowercase runs of `a-z 0-9 '`. True (nothing new) when:
- there are no words; or the word list equals that of any earlier instruction;
- else false if any word is a change word: `no not don't dont never instead only except without but rather actually other another different stop cancel undo`;
- else, content words = words not in the nudge set
  (`continue continuing keep keeping going go ahead carry on proceed resume finish finishing complete please pls now just quickly fast faster hurry up still again same task work job it this that the a an and to with in on of for do doing make sure ok okay yes yeah sure`),
  stemmed by removing one suffix `ing`, `ed` or `s` when the word is longer than the suffix + 2.
  No content words → true;
- else if no word is a continue word (`continue continuing keep carry proceed resume finish go`) →
  false (old words without "continue" may be a real change; the brain decides);
- else true only if every content word (stemmed) appears among the stemmed words of earlier
  instructions.

When in doubt the instruction goes through.

### `submit(payload)`

Payload `{desk, task?, text, config, intent?}`.
- Not a dict → `ConfigError("bad_request", "a JSON object is required")`. Desk id: 1-64 letters,
  digits, `-`, `_` else `ConfigError("bad_request", "desk: a short name is required (letters, digits, - _)")`.
  Text clipped to 8000; empty → `ConfigError("bad_request", "text is required")`. Task id = given
  (stripped, 64 chars) or `task-<10 hex>`. Settings = `config.work_settings(config)` (raises for a
  missing config). `config.work_missing(settings)` → `{"ok": False, "code": ...}` and no brain
  starts. Intent outside `WORK_INTENTS` → `task`. The desk is created on first use.

`Desk.submit(settings, text, task_id, intent)` (serialised per desk):
1. A stopped task still ending → wait up to 10 s for it to end; if it does not, close the brain
   (a new one will start).
2. Route key changed while idle, or brain closed → close the old brain. The route key is: mode,
   brain provider, model, thinking, `config.brain_access(brain, keys)`, cloud url, token, cloud
   brain model, screen aim, the enabled skills list and skills version, the approval setting and
   the approvals mode. (A changed route never swaps the brain under a running task.)
3. Brain busy (and not "stop asked"): `adds_nothing(text, said)` →
   `{"ok": True, "task": <current>, "joined": True, "duplicate": True}`; else remember the
   instruction (and the step count when it came), `brain.say(text, mid_job=True)`, return
   `{"ok": True, "task": <current>, "joined": True}`.
4. A task the user stopped (the one still pending a stop, or one stopped within 30 s) and this
   instruction `adds_nothing` against its instructions → `{"ok": False, "code": "stopped_by_user"}`.
5. A task stopped before it started is finished as `stopped` with `STOPPED_BEFORE_START`.
6. No brain → `lean.prepare(settings)` (off the loop), build a new brain (below), start it in the
   background.
7. Begin the task (new correlation id unless one is bound), emit `started`
   (`task`, `text` 300), send the text when the brain is ready (if the task changed meanwhile do
   nothing; if a stop was asked finish `stopped` with `STOPPED_BEFORE_START`; an exception becomes
   a fatal `error` event), start the idle watcher, return `{"ok": True, "task": id, "joined": False}`.

### The brain

`AgentBrain(AgentConfig(...), listener=<event handler>, screen=<build_screen(settings) or None>)`
with: the work system prompt (`config.work_system_prompt`), `agent_env`, `cwd=agent_workspace()`,
effort/thinking from settings, built-in tools from `settings.agent_limits.tools`,
`max_turns=agent_limits.max_steps`, a brain label from `brain_ladder.rung_label`, `voice=False`,
`persist=False`, `app_memory=True`, `memory_card` from settings, skills (plugin, list,
permissions, locked dirs) when skills are on, persona tools, `approve_irreversible`,
`approvals_mode`, connectors. Lean mode (`lean.work_plan_for`, small local models) replaces the
prompt and tools, and turns off screen, skills and connectors. `lite.prepare(config, brain)` may
trim tools; no screen in lean, lite or blind mode. The "free" flag (not Cloud and provider
`gemini`) hides cost.

AgentBrain interface used: `start()`, `wait_ready()`, `say(text, mid_job=False)`, `interrupt()`,
`stop()`, `closed`, `working`. Listener events: `tool_start {label, tool}`, `tool_end {ok, output}`,
`text {text}`, `reply_start`, `job_start {id, label}`, `job_end {id, label, status}`,
`error {detail, kind|subtype, fatal}`, `run {...}`, `turn_end {aborted, cost_usd}`.

### Events → report

- A `tool_start`, `text` or `reply_start` with no task running opens a task by itself: a
  `followup` (when instructions were added after the last step of a task completed within 30 s;
  its text is those instructions joined with ` / `) or a `notice` (a background command finished).
  Ids `followup-<10 hex>` / `notice-<10 hex>`; `started` carries `origin`.
- `tool_start`: count a step; text written so far becomes the "before" text; emit `step`
  (`task`, `step`, `label` 160, `tool`). A step that starts after a stop → interrupt again.
- `tool_end` with `ok: false`: count a failed step, emit `step_failed` (`task`, `step`, `output`
  400); otherwise count a good step.
- `text`: collect.
- `job_start` / `job_end`: keep the running background jobs; emit `job` (`task`, `status`
  `started` or the given status, `label`, `running`).
- `error`: remember detail (600) and kind; `fatal` → finish the task `failed`, drop the brain
  (stop it in the background), clear jobs.
- `run`: `host.emit("run", **data, origin=<the turn's origin or "notice">)` (counts and tool names
  for Product Insights).
- `turn_end`: if every step failed and none worked, the error becomes
  `None of the <n> steps worked. The last one said: <last failure output or "no reason given">`
  with kind `tools_failed`. Status = `stopped` if aborted, `failed` if an error, else `completed`.
  Finish with the cost (omitted on the free bridge).
- Finish: report = text after the last step, else text before it, else the fallback; emit `done`
  (`task`, `origin`, `status`, `report` 6000, `steps`, `jobs`, `error`?, `error_kind`?,
  `cost_usd`?). Remember a stopped task's instructions for the 30 s restart guard, and, after a
  completed task, instructions added after its last step (follow-up window). Reset.

All `work` events are `host.emit("work", desk=<id>, kind=<kind>, cid=<task cid>, ...)`.

### Stop, close, idle

- `Desk.stop()`: no brain or closed → `False`. Brain working → mark stopping (if a task), interrupt,
  `True`. Task accepted but brain not working yet → "stop asked", `True` (the text is never sent).
  Else `False`.
- Closing a brain with a task finishes it `stopped` with `The work stopped because the desk closed.`;
  jobs are cleared (their end will never come).
- Idle watcher: every 60 s; a brain with no task and no jobs and no activity for 15 min is closed.
- `status(desk_id)` = `public()`:
  `{"desk", "open", "busy", "task", "steps", "jobs": [labels], "starting", "stopping"}`; for an
  unknown desk `{"desk": <id>, "open": False, "busy": False, "task": "", "steps": 0, "jobs": [], "starting": False, "stopping": False}`.
  `starting` = a task is accepted, the brain is not working yet, and no stop was asked.
- `stop`, `close`, `status` validate the desk id like `submit`.

### Callers

- `server.py`: `/work/task` (with a receipt id so the same turn runs once; `ConfigError` → 400;
  `ok: false` → 409 with default code `work_unavailable`), `/work/stop`
  (`{"ok": true, "stopped": bool}`), `/work/status` (`{"ok": true, ...public}`); shutdown
  `close_all()`.
- `stop_all.py`: `work._desks.values()` → `desk.stop()`; counts the `True` results.

### Tests

- `tests/test_cov2_work.py` (58 tests), `tests/test_work_jobs.py`, `tests/test_work_outcome.py`,
  `tests/test_workflow_engine.py`, `tests/test_stop_all.py`, `tests/test_lean_more.py`,
  `tests/test_cov2_server.py`.

---

## Summary of test coverage

| Module | Existing tests | Clean-room tests added | Added |
|---|---|---|---|
| `__init__` | `test_cov2_server.py` | in `test_cleanroom_ea_turns.py` | 1 |
| `loudness_guard` | `test_cov3_loudness_guard.py` (13) | none needed | 0 |
| `errors` | `test_errors_context.py`, `test_unreachable_brain.py`, `test_brain_start_failed.py`, `test_cov2_agent_stream.py` (few) | `test_cleanroom_ea_errors.py` | 18 |
| `bridge` | `test_cov3_bridge_cloud.py` (9), `test_verify_done.py` | none needed | 0 |
| `cloud` | `test_cov3_bridge_cloud.py` (13) | none needed | 0 |
| `aim` | `test_cov2_aim.py` (13) | none needed | 0 |
| `clip_ears` | `test_cov3_clip_ears.py` (27), `test_meeting.py` | none needed | 0 |
| `ears` | `test_cov3_ears.py` (69, white-box) | none (needs a fake Live server; behaviour above is the acceptance) | 0 |
| `turns` | `test_cov2_turns.py` (35) | `test_cleanroom_ea_turns.py` | 7 |
| `tts_gemini` | `test_cov3_tts_gemini.py` (49), `test_tts_directions_any_language.py` (3) | `test_cleanroom_ea_tts_gemini.py` | 17 |
| `life` | `test_cov2_life.py` (40) | none needed | 0 |
| `soul` | `test_cov2_soul.py` (52) | none needed | 0 |
| `world` | `test_cov2_world.py` (40) | none needed | 0 |
| `work` | `test_cov2_work.py` (58) and others | none needed | 0 |

All added tests use only the public API and fakes. They pass against the current code and are
part of the acceptance tests for the stage-2 rewrite.
