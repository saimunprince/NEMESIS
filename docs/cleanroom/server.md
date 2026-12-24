# Clean-room group "server": behaviour specification (stage 1)

Status: stage 1 (specification) for the PROV-01 file `jarvis-voice/server.py` (49.2 % of its words in
8-word runs shared with the port commit `6e16a03`, remeasure of 24 Dec 2026). Format as
`docs/cleanroom/pilot.md` and `docs/cleanroom/engine-b.md`.

This document describes what the voice engine's entry point does, so that an engineer who has never
seen the current file can write a new one. It gives the process contract (environment, stdout events,
exit codes), every HTTP route with its request checks and answers, the gates in front of the routes,
start-up and shut-down, the module-level names other tests reach, and the safety rules. It does not
describe how the current file is built. **Do not read the current `server.py` (or its history, or
`6e16a03`) while implementing.** Read this document, the tests listed in section 12 and the callers.

One file: `jarvis-voice/server.py`, run as `python server.py` (cwd = the app's data folder; the file is
found through `electron/services/voice-runtime.js`). It is also imported as the module `server` by tests
(section 10).

## 1. Purpose

The engine's door. One local HTTP server (FastAPI on uvicorn) that the Electron main process starts
when voice is used, and that:

- takes the app's settings (keys, brain, character) and keeps them in memory only;
- opens WebRTC voice sessions (Pipecat SmallWebRTC) and steers the running one (push-to-talk, cue,
  interrupt, compact, interpreter, Live mode);
- runs the text lanes that share the same agent brain: the work desk, Visual Hub, "Your world" brief,
  the Soul (awareness) and meeting transcription;
- receives the app's answers to tool calls the engine asked the app to run (browser, workspaces,
  memory, notes, self, Chrome, boards, connectors, world search, generic tool results);
- receives People (identity) and speaker-print switches, approval answers and the emergency stop;
- tells the app it is starting, ready or failed through one JSON line per event on stdout.

All real work lives in other modules (`jarvis_voice.*`); this file only checks requests, calls one
entry function per route and maps its answer to HTTP.

## 2. Shared rules

- Python 3.11, FastAPI/Starlette, uvicorn, Pipecat (`pipecat.__version__`, SmallWebRTC request handler,
  `SmallWebRTCRequest`, `SmallWebRTCPatchRequest`, `IceCandidate`), loguru. These names are facts about
  the libraries.
- stdout carries only JSON lines written through `jarvis_voice.host.emit(event, **fields)`. Do not
  `print`. `emit` must be looked up as the module global `server.emit` at call time (tests replace it).
- Every refusal from this file has the JSON body `{"ok": false, "code": <code>, "message": <text>, ...extra}`.
  A module-level helper `refuse(status, code, message="", **extra)` returning a `JSONResponse` with that
  body exists and is reached by tests (section 10).
- A JSON body that cannot be parsed is never a 500. Each route's answer to it is listed in section 6.
- `ConfigError` (`jarvis_voice.config.ConfigError(code, message)`, a `ValueError` subclass) raised by a
  collaborator is answered **400** `{ok:false, code: error.code, message: str(error)}`. A collaborator
  result `{"ok": false, "code"?: ...}` from a "run" route is answered **409** (section 6).
- Logs never contain the token, keys, transcript text or memory contents. See section 9.

## 3. Process contract

### 3.1 Environment (read by this file)

| Variable | Meaning |
|---|---|
| `JARVIS_VOICE_TOKEN` | Required. Per-launch secret. Read once at import (leading/trailing space stripped) and **removed from `os.environ` at once**, before any child process can exist. Kept only as the module global `TOKEN`. |
| `JARVIS_VOICE_PORT` | Optional. Port to bind; missing/empty/`0` = the OS picks a free port. |
| `JARVIS_VOICE_PARENT_PID` | Optional. The app's pid; when that process is gone the engine exits (3.4). |
| `JARVIS_VOICE_LOG` | Optional. Log file path (section 9). |
| `JARVIS_VOICE_LOG_LEVEL` | Optional. `INFO` (default) or `DEBUG`, case-insensitive. |
| `JARVIS_VOICE_SPAWNED_AT` | Optional. Epoch ms when the app spawned the engine; used only in log lines ("... ms after the app started it"; `?` when absent or not an integer). |
| `JARVIS_VOICE_AUDIT` | Optional. When set, `/beta/status` also lists loaded top-level modules. |
| `JARVIS_IDENTITY_GATE` | Optional. People rules start stage: `off` / `log` / `enforce` (section 7). |
| `JARVIS_VOICE_UNDO_KEY` | Not read here, but `jarvis_voice.undo` must be **imported at module load, right after the token is taken**, because that import takes the undo signing key out of the environment (security review E-11). |

The app sets these in `electron/services/voice-beta/shared.js` (`engineLaunch`) and
`voice-beta-manager.js` (`JARVIS_IDENTITY_GATE`). `JARVIS_VOICE_AGENT_HOME` and `JARVIS_DATA_DIR` are read
by other modules, not here.

### 3.2 Module load order (observable)

1. stdout and stderr are switched to UTF-8 with `errors="replace"` when the stream supports
   `reconfigure` (a cp1252 Windows console must not crash on non-Latin text).
2. `TOKEN` is taken from the environment (3.1); then `jarvis_voice.undo` is imported.
3. Logging is set up (section 9).
4. `emit("starting")` — the first stdout line, before any heavy import.
5. `jarvis_voice.loudness_guard.install()` runs **before Pipecat is imported**; when it returns false a
   warning naming `loudness_guard.fallback_reason()` is logged and start-up continues.
6. Heavy imports (uvicorn, FastAPI, Pipecat, the engine modules).
7. One module-level Pipecat `SmallWebRTCRequestHandler()` is created as `server.handler` (tests replace it).
8. People's start stage is applied (section 7).

### 3.3 `python server.py` (main)

- `TOKEN` empty → `emit("fatal", code="no_token", message=<text>)`, exit status **2**. No socket opened.
- Bind a TCP socket on **`127.0.0.1` only** at `JARVIS_VOICE_PORT` (or 0). Bind failure →
  `emit("fatal", code="port_busy", message=str(os_error))`, exit status **3**.
- `listen(128)` **before** "ready" is sent (a bound socket that is not listening refuses the app's first
  request; a listening one queues it).
- The module global `PORT` becomes the bound port. Then `gemini_relay.set_port(PORT)` and
  `safety.set_engine_port(PORT)` (no brain command may call the engine's own port).
- uvicorn serves the FastAPI app on that same socket (no second bind), uvicorn log level `warning`,
  access log off.

### 3.4 Start-up (application lifespan, also run by a test client)

On start, in this order of effect:
1. A background task watches the parent (`_watch_parent`, below).
2. A background thread warms models (`_warm`, below); the app does not wait for it.
3. The background-task store is opened in a thread (`jarvis_voice.tasks.runner.get_runner()`); any
   exception is logged as a warning and start-up continues.
4. `jarvis_voice.model_catalog.start()`.
5. `emit("ready", port=PORT, version=jarvis_voice.__version__, pipecat=pipecat.__version__)` — exactly
   once.

`_warm()` (module global; tests replace it with a no-op): builds the user-side audio params once from
default `Settings()` (any exception only logged at debug) and calls `pipeline.preload_agent()`; logs one
info line.

`_watch_parent()` (async): parent from `_open_parent()`; `None` → returns at once. Otherwise every 3 s
checks `_parent_alive(parent)`; when false, logs a warning and calls `os._exit(0)` (looked up through
`server.os`).

`_open_parent()`: pid from `JARVIS_VOICE_PARENT_PID` (missing/empty/0 → `None`). On Windows returns
`("handle", h)` where `h` is a process handle opened once with SYNCHRONIZE access only (or `None` when it
could not be opened); elsewhere `("pid", pid)`.

`_parent_alive(parent)`: `None` → true. `(kind, None)` → false. `"handle"`: alive while a zero-timeout
wait on the handle times out. `"pid"`: `os.kill(pid, 0)` succeeds → true; `PermissionError` → true (the
process exists under another user); other `OSError` → false.

### 3.5 Shut-down (lifespan end)

Cancel the parent watcher and the warm task; then, awaiting each: `pipeline.end_all_sessions("the engine
is stopping")`, `work.close_all()`, `tasks.runner.close_all()`, `visual.close_all()`, `world.close_all()`,
`soul.close_all()`, `meeting.close()`, `gemini_relay.close()`, `handler.close()`.

### 3.6 stdout events this file emits

| Event | Fields | Reader |
|---|---|---|
| `starting` | none | app (log only) |
| `ready` | `port` (int), `version`, `pipecat` | `voice-beta-manager.js`: needs `event === 'ready'` and an integer `port` |
| `fatal` | `code` (`no_token` / `port_busy`), `message` | `voice-beta-manager.js`: shows `message || code` |

`host.emit` may add a `cid` field; readers ignore unknown fields.

## 4. The gates (every HTTP request)

Order, outermost first: **body size cap → CORS → host check → token check → route**.

### 4.1 Body size cap (ASGI middleware class `BodySizeLimit(app)`)

- Applies to `http` scopes only; anything else (lifespan, websocket) passes untouched.
- Cap per path, `body_cap(path)` (module function): paths starting with the Gemini relay prefix
  `gemini_relay.PATH + "/"` → 64 MiB; `/beta/tool-result` → 8 MiB (one screenshot); everything else →
  `MAX_BODY_BYTES` = 2 MiB (module constant, tests read it).
- A `content-length` header that is not an integer, is negative, or is over the cap → 413 before the
  body is read.
- A streamed (chunked) body is counted as it arrives; over the cap → 413, provided no response has
  started yet. (Starlette may deliver the refusal wrapped in an `ExceptionGroup`; it must still become a
  413, and other exception groups must propagate.)
- The 413 body is exactly the bytes `{"ok":false,"code":"body_too_large","message":""}` with
  `content-type: application/json` and a matching `content-length`.
- Because it is outermost, an over-size request without a token gets 413, not 401.

### 4.2 CORS

The app page is served from `http://127.0.0.1:<port>` (dev: `http://localhost:5173`), the engine on
another port. CORS allows origins matching `^https?://(127\.0\.0\.1|localhost)(:\d+)?$`, methods GET,
POST, PATCH, any request header. A preflight from any other origin gets no
`access-control-allow-origin`. Preflights are answered by the CORS layer and never reach the token check.

### 4.3 Host check (DNS-rebinding guard, QA-SEC-16)

`host_ok(host)` (module function, tests call it): true only for `127.0.0.1`, `localhost` or `[::1]`
(case-insensitive), each optionally followed by `:` and 1-5 digits, after trimming surrounding space.
Empty or `None` → false. Any other Host header → **403** `{ok:false, code:"bad_host", message:""}`, before
the token is looked at.

### 4.4 Token check

- Requests whose path starts with `gemini_relay.PATH + "/"` (`/relay/gemini/`) skip the engine token: the
  relay checks its own ticket (`jarvis_voice.gemini_relay`, installed on the app with
  `gemini_relay.install(app)`).
- Every other request needs header `x-jarvis-voice-token` equal to `TOKEN`, compared in constant time
  (a token of another length is a plain 401, never an exception). Missing/wrong, or `TOKEN` empty →
  **401** `{ok:false, code:"unauthorized", message:""}`.

### 4.5 No API docs

FastAPI's `/docs`, `/redoc` and `/openapi.json` are disabled (404 with a valid token).

## 5. Module-level names (contract with tests and other code)

`app`, `handler`, `TOKEN`, `PORT`, `emit`, `refuse`, `host_ok`, `body_cap`, `BodySizeLimit`,
`MAX_BODY_BYTES` (2 MiB), `MAX_CUE_CHARS` (4000), `SPEAKER_SAMPLE_MAX_B64` (1 400 000),
`_MAX_TURN_AUDIO_B64` (= `pipeline.MAX_BUFFERED_AUDIO_BYTES * 4 // 3 + 16`), `_warm`, `_watch_parent`,
`_open_parent`, `_parent_alive`, `identity_start_stage`, `_apply_identity_start_stage`,
`_identity_stage`, `_takes`, plus the imported modules `os`, `approval` and `__version__` reachable as
attributes (`server.os.kill`, `server.os._exit`, `server.approval.APPROVALS` are patched by tests).

Source pins (Node and Python tests read the file text, whitespace removed where noted):
- `tests/node/identity-bench.test.js` (whitespace removed): the text `SPEAKER_SAMPLE_MAX_B64 = 1_400_000`,
  `not 8000 <= rate <= 48000`, and
  `asyncio.to_thread(speaker.embed, pcm, rate, min_speech_secs=2.0)` must appear.
- `tests/node/workspace-engine-bridge.test.js`: the decorator text `@app.post("/workspace/result")`.
- `jarvis-voice/tests/test_log_redact.py`: `logcid.install()` appears before the first `logger.add(`;
  every `logger.add(` call carries `format=logcid.FORMAT` (same count).
- `jarvis-voice/tests/test_engine_hardening.py`: at least 2 `logger.add(` calls; the counts of
  `diagnose=False` and `backtrace=False` each equal the count of `logger.add(`.
- `jarvis-voice/tests/test_safety.py`: `server.py` stays in `safety.ENGINE_DIR` (a protected path).

## 6. Routes

All bodies are JSON. "bad JSON" = the body cannot be parsed. Unless stated, a missing/invalid field is
**400** `bad_request`. `delivered` is the boolean the collaborator returned (false = nobody waits any more
/ no conversation).

### 6.1 Health, status, settings

| Route | Request | Answer |
|---|---|---|
| `GET /beta/health` | — | `{ok:true, version, pipecat, configured: config.has_app_config(), sessions: <count of pipeline.active_sessions()>}` |
| `GET /beta/status` | — | `{ok:true, configured, sessions: [state.public() for each active session], speed: speed.report()}`; plus `modules`: sorted unique top-level names of `sys.modules` when `JARVIS_VOICE_AUDIT` is set |
| `POST /beta/config` | the app config payload | `config.set_app_config(payload)`. `ConfigError` → `live_eye.config_refused()` then 400 with its code; bad JSON → 400 `bad_config`. On success: `pipeline.config_received()`, `live_eye.settings_changed(settings)`, the optional `timing` object (`since_click_ms`, `engine_wait_ms`, `gateway_ms`; numbers 0..3 600 000 ms, else `?`) is only logged; answer `{ok:true, missing: config.missing_keys(settings), config: settings.public()}`. Never echoes keys. |
| `POST /beta/models` | `{provider, key, url}` | `await providers.list_models(provider, key.strip(), url.strip())` (each `str(... or "")`; non-object body → all three `""`); its answer is returned as is. Bad JSON → 400 `bad_request`. |
| `POST /beta/forget` | — | `pipeline.end_all_sessions("the app removed the config")`, `config.clear_app_config()`, `{ok:true}` |
| `POST /beta/hangup` | — | `pipeline.end_all_sessions("the app ended the session")`, `{ok:true}` |

### 6.2 The running conversation

| Route | Request checks | Answer |
|---|---|---|
| `POST /beta/tool-result` | object with string `id` | `{ok:true, delivered: pipeline.resolve_tool(id, body)}` (the whole body is passed) |
| `POST /beta/approve` | object with string `id` | `{ok:true, delivered: approval.APPROVALS.resolve(id, body.approved is True)}` — only a literal JSON `true` approves |
| `POST /beta/cue` | non-empty trimmed `text` | `{ok:true, delivered: await pipeline.awareness_cue(text[:MAX_CUE_CHARS])}` |
| `POST /beta/memory-note` | non-empty trimmed `text` | `{ok:true, delivered: pipeline.memory_note(text[:app_memory.MAX_NOTE_CHARS])}` |
| `POST /beta/interrupt` | — | `{ok:true, stopped: await pipeline.interrupt_work()}` |
| `POST /beta/stop-all` | **never refused**: bad JSON = `{}` | reason = `body.get("reason")` for an object (may be `None`), `""` otherwise; `{ok:true, **await stop_all.stop_all(reason)}` |
| `POST /beta/walkthrough-stop` | — | `{ok:true, stopped: walkthrough.stop_all_guides("esc")}` (not the emergency stop: nothing else is touched) |
| `POST /beta/interpreter` | object with boolean `on` | `await pipeline.set_interpreter(on)` returned as is |
| `POST /beta/live` | object with boolean `on` | `await live_eye.set_live(on, pipeline.active_sessions())` returned as is; a `RuntimeError` → HTTP **200** `{ok:false, on:false, code: str(error) or live_eye.NO_SCREEN}` (200 is a contract: `voice-beta/live.js` reads `code` only from a 200) |
| `POST /beta/compact` | — | `{ok:true, started: await pipeline.compact_now()}` |

`/beta/interpreter` and `/beta/live` refuse with message text in the form `on: true | false` (not a contract).

### 6.3 Push-to-talk `POST /beta/turn`

- Body must be an object (else 400 `bad_request`); `state` must be `"start"` or `"end"` (else 400
  `bad_request`).
- Optional `audio`: when truthy it must be a string no longer than `_MAX_TURN_AUDIO_B64`, else **413**
  `audio_too_large`; strict base64 decode failure → 400 `bad_audio`.
- `rate` (default 16000) must be an int in {16000, 24000, 48000}, else 400 `bad_rate`. (Checked after
  audio.)
- Optional `turn_id` (plan F9) through `jarvis_voice.receipts`: `valid_id(turn_id)`, then
  `claim("turn-" + state, id)`; a non-`None` claim result is returned as the answer (the stored answer
  plus `repeat: true`, made by `receipts`) and nothing runs. Otherwise run, `finish(...)` with the
  answer; on any exception `release(...)` and re-raise.
- Runs `await pipeline.manual_turn(state, audio if state == "start" else b"", rate)`; answer
  `{ok:true, delivered}`.

### 6.4 Work desk

- `POST /work/task`: bad JSON → 400 `bad_request`. `turn_id` (object bodies only) through `receipts`
  with kind `"work"` as in 6.3. `await work.submit(body)`: `ConfigError` → 400 with its code (receipt
  released); result not ok → 409 with `result.code` or `work_unavailable` (receipt released); ok → the
  result as is (receipt finished).
- `POST /work/stop`, `POST /work/status`: desk = `str(body.desk or "")` for an object body, `""` for bad
  JSON or a non-object. `{ok:true, stopped: await work.stop(desk)}` / `{ok:true, **work.status(desk)}`;
  `ConfigError` → 400.

### 6.5 Text lanes

Run routes: `POST /visual/run` (`visual.run`), `POST /visual/warm` (`visual.warm`), `POST /world/run`
(`world.run`), `POST /soul/think` (`soul.think`), `POST /meeting/transcribe` (`meeting.transcribe`), each
awaited with the body. Bad JSON → 400 `bad_request`; `ConfigError` → 400; result not ok → 409 with its
`code` or the default `visual_unavailable` / `world_unavailable` / `soul_unavailable` /
`meeting_unavailable`; ok → the result as is.

Stop routes: `POST /visual/stop`, `/world/stop`, `/soul/stop`: run = `body.get("run")` for an object
(so `None` when absent; bad JSON counts as `{}`), `""` for a non-object; `{ok:true, stopped: await
<lane>.stop(run)}`; `ConfigError` → 400.

`POST /world/search-result`: bad JSON → 400; `{ok:true, delivered: world.search_result(body)}`;
`ConfigError` → 400.

### 6.6 Result inboxes (answers to engine → app events)

`POST /browser/result` (`browser.deliver`), `/workspace/result` (`workspaces.deliver`), `/memory/result`
(`app_memory.deliver`), `/notes/result` (`notes.deliver`), `/self/result` (`self_state.deliver`),
`/chrome/result` (`chrome.deliver`), `/board/result` (`boards.deliver`), `/connector/result`
(`connectors.deliver`): bad JSON → 400 `bad_request`; `{ok:true, delivered: <module>.deliver(body)}`; a
`ValueError` from `deliver` → 400 `bad_request` with `message = str(error)`.

### 6.7 Switches pushed during a conversation

- `POST /self/config`: object required (else 400); `self_state.set_active(body.on is True)`; answer
  `{ok:true, on: self_state.active()}`.
- `POST /notes/config`: object required; `notes.update(notes.parse(body.get("notes")), body.get("owner"))`;
  answer `{ok:true, on: notes.active()}`.

### 6.8 People and speaker prints

- `POST /beta/identity`: object with boolean `enabled` (else 400). mode = `"enforce"` only when
  `body.mode == "enforce"`, else `"log"`. `identity_gate.GATE.set_enabled(enabled, mode)`; answer
  `{ok:true, **_identity_stage(GATE)}` — the stage **read back from the gate**, not echoed (the app
  retries until it matches).
- `POST /beta/identity/answer`: object with string `id`. extra = `{reason: str(reason or "")[:40],
  who: str(who or "")[:80]}`; `GATE.resolve(id, body.effect, body.mode, **_takes(GATE.resolve, extra))`;
  answer `{ok:true, delivered}`.
- `POST /beta/identity/speaker`: object with boolean `on`, else 400 `bad_request` with message exactly
  `on is required` (pinned by `test_identity_speaker.py`); answer `{ok:true, **identity_speaker.set_state(body)}`.
- `POST /beta/speaker`: object with boolean `enabled`; `on = speaker.set_enabled(enabled)`; answer
  `{ok:true, enabled: on, available: speaker.available(), model: speaker.model_name()}`.
- `POST /beta/speaker/embed`: `pcm` must be a string of at most `SPEAKER_SAMPLE_MAX_B64` chars (400);
  `sample_rate` (default `speaker.SAMPLE_RATE`) must be an int, not a bool, with
  `8000 <= rate <= 48000` (400); speaker switch off (`speaker.enabled()` false) → **409** `speaker_off`
  (checked before decoding); strict base64 failure → 400; then the answer is
  `await asyncio.to_thread(speaker.embed, pcm_bytes, rate, min_speech_secs=2.0)` returned as is. The
  sound is never stored here.

`_identity_stage(gate)` → `{enabled, mode}`: `enabled = bool(gate.on)`; mode from a callable
`gate.stage()` when it returns `"log"`/`"enforce"` (exceptions ignored), else `"enforce"` when enabled and
`gate._enforce` is truthy, else `"log"`; mode is always `"log"` when not enabled.

`_takes(func, extra)` → the items of `extra` that `func` accepts as keyword arguments (all of them when it
takes `**kwargs`; none when no signature can be read).

### 6.9 Usage and tasks

- `GET /usage?days=<float, default 30>`: days clamped to 1..366; answer `{ok:true, usage:
  usage.totals(days), health: provider_health.HEALTH.summary(), retry_effort: retry_effort.totals(days)}`.
  A non-number `days` is FastAPI's own 422.
- `POST /tasks/command`: any body read failure = `{}`; answer
  `tasks.tools.app_command(tasks.runner.get_runner(), body)` as is.

### 6.10 WebRTC

- `POST /api/offer`: `SmallWebRTCRequest.from_dict(body)`; bad JSON or a body it rejects (`TypeError` /
  `ValueError`, e.g. no `sdp` or no `type`) → 400 `bad_offer`. When the offer has **no `pc_id`** (a new
  connection): `config.load_settings()` — `ConfigError` → **409** with its code (`no_config` before the
  app sent settings); missing keys → **409** `key_missing` with extra `missing: [...]`; then
  `pipeline.end_all_sessions("a new session is starting")`. A renegotiation (with `pc_id`) skips all of
  that. The handler's answer (`await handler.handle_web_request(request=..., webrtc_connection_callback=cb)`)
  is returned as is; the callback schedules `pipeline.run_session(connection)` as a background task.
- `PATCH /api/offer`: `{pc_id, candidates?: [IceCandidate fields]}`; missing `pc_id`, bad JSON, or a
  candidate that is not a valid `IceCandidate(**c)` → 400 `bad_candidates`. Else
  `await handler.handle_patch_request(SmallWebRTCPatchRequest(pc_id, candidates))` and answer exactly
  `{"status": "success"}` (Pipecat client convention).

## 7. People's start stage

`identity_start_stage(value=None)` → `"log"` / `"enforce"` / `"off"`: from `value`, or from
`JARVIS_IDENTITY_GATE` when `value is None`; trimmed, lower-cased; anything else (missing, `on`, ...) is
`"off"`.

`_apply_identity_start_stage()` runs once at module load and is callable again by tests: when the stage
is not `"off"` and `identity_gate.GATE.on` is false, `GATE.set_enabled(True, stage)`; logs the stage it
ended in. Any exception is logged as a warning (type name only) and swallowed (the app pushes the stage
again once the engine is up). Purpose: an engine that restarts never runs with People's rules off while
they are on in the app.

## 8. Limits

| Name | Value |
|---|---|
| default body cap | 2 MiB |
| `/beta/tool-result` body cap | 8 MiB |
| relay body cap | 64 MiB |
| cue text | 4000 chars |
| memory note | `app_memory.MAX_NOTE_CHARS` (1500) |
| push-to-talk audio | base64 length ≤ `MAX_BUFFERED_AUDIO_BYTES * 4 // 3 + 16` |
| speaker sample | base64 length ≤ 1 400 000; rate 8000..48000 |
| identity answer | reason ≤ 40, who ≤ 80 chars |
| usage days | 1..366 |
| parent poll | 3 s |
| listen backlog | 128 |
| log file | rotate at 5 MB, keep 3 |

## 9. Logging

- loguru: remove the default sink; `logcid.install()` **before** adding sinks; a stderr sink at the
  configured level with `format=logcid.FORMAT`, `colorize=False`, `backtrace=False`, `diagnose=False`;
  when `JARVIS_VOICE_LOG` is set, also a file sink (same level, rotation `5 MB`, retention 3, UTF-8, same
  format, `backtrace=False`, `diagnose=False`). `diagnose` must stay off: loguru would print every local
  variable (keys, tickets) of a traceback.
- INFO logs only session state (start, stop, timing, errors). User words and replies only at DEBUG
  (written by other modules).

## 10. Tests reach

- `tests/test_cov2_server.py` (`ServerCase` harness, also imported by `test_stop_all.py`,
  `test_walkthrough.py`, `test_memory_note.py`) patches `server._warm`, `server.emit`, `server.handler`,
  `server.approval.APPROVALS`, `server.os.kill`, and reads `server.TOKEN`, `server.PORT`,
  `server.__version__`, `server.MAX_CUE_CHARS`, `server._MAX_TURN_AUDIO_B64`, `server.BodySizeLimit`,
  `server.app`, `server._open_parent`, `server._parent_alive`, `server._watch_parent`.
- `tests/test_engine_hardening.py`: `server.host_ok`, `server.TOKEN`, `server.MAX_BODY_BYTES`,
  `server.body_cap`, `server.__file__` (source pins, section 5).
- `tests/test_identity_wiring.py`: `identity_start_stage`, `_apply_identity_start_stage`,
  `_identity_stage`, `_takes`.
- `tests/test_identity_speaker.py`: the speaker routes and the exact messages `the JSON could not be read`
  and `on is required` on `/beta/identity/speaker`.
- All server tests import the module once per process with the same token; a new file must keep the
  import side effects listed in 3.2 (token read at import, `starting` emitted at import).

## 11. Safety rules (must hold)

1. Listen on `127.0.0.1` only. Never `0.0.0.0`, never IPv6 any.
2. Token: required to start; removed from the environment at import; constant-time compare; every route
   except the Gemini relay prefix needs it.
3. Host header must be a loopback name (DNS rebinding); checked before the token.
4. Body caps before anything reads the body; refusal without reading.
5. CORS only for the loopback origins; the token is the real lock.
6. The undo signing key leaves the environment at import (import `jarvis_voice.undo` before any child
   process can start).
7. `safety.set_engine_port(PORT)` before serving (no brain command may call the engine).
8. The emergency stop is never refused for its body.
9. Only a literal `true` approves an approval question; `/self/config` only a literal `true` turns on.
10. The speaker embed route refuses while the speaker switch is off, before decoding the audio; the
    sound is not kept.
11. Settings live in memory only; `/beta/config` never echoes keys; `/beta/forget` ends sessions and drops
    them.
12. No API docs routes. No `diagnose`/`backtrace` in log sinks.
13. When the app process dies, the engine exits (status 0).

## 12. Exact strings that ARE contracts

- Header `x-jarvis-voice-token`; env names in 3.1; the route paths and methods in section 6.
- Body keys `ok`, `code`, `message`, `missing`, `delivered`, `stopped`, `started`, `configured`,
  `sessions`, `version`, `pipecat`, `speed`, `modules`, `config`, `enabled`, `mode`, `available`, `model`,
  `on`, `usage`, `health`, `retry_effort`.
- Codes: `bad_host`, `unauthorized`, `body_too_large`, `bad_config`, `bad_request`, `bad_audio`,
  `audio_too_large`, `bad_rate`, `speaker_off`, `key_missing`, `bad_offer`, `bad_candidates`,
  `work_unavailable`, `visual_unavailable`, `world_unavailable`, `soul_unavailable`,
  `meeting_unavailable`, `no_token`, `port_busy`; plus whatever code a collaborator or `ConfigError` gives.
- The 413 body bytes (4.1). `{"status": "success"}` for ICE patches.
- stdout events `starting`, `ready`, `fatal` and their fields.
- Message texts `the JSON could not be read` and `on is required` on `/beta/identity/speaker` (pinned by
  `test_identity_speaker.py`). Messages of `ConfigError` and of `deliver` `ValueError`s are passed
  through unchanged.
- The reasons passed to `pipeline.end_all_sessions` are only logged by `pipeline`; keep them short and
  English but they are **not** matched by any test.
- The source pins of section 5.

## 13. Not contracts (reword freely)

No caller or test matches these exactly; the implementer should write their own wording:

- Every refusal `message` other than the two pinned above, for example "the JSON could not be read" on
  routes other than `/beta/identity/speaker`, "JSON could not be read" on the inboxes, "id is required",
  "enabled is required", "text is required", "an object is required", "state: start | end",
  "rate: 16000 | 24000 | 48000", "the audio is too long", "the audio could not be read",
  "pcm (base64, 16-bit mono) is required", "sample_rate is out of range", "pcm is not base64",
  "speaker recognition is off or its model is not installed", "on: true | false", "JSON object expected",
  "a key is missing", "the offer could not be read", "the ICE candidates could not be read". Keep the
  *code*; the sentence is free. (Keep them short, English, without user data.)
- The `fatal` `message` for `no_token` (the app shows it, but nothing matches it).
- All log lines ("Engine ready — … after the app started it", "Engine warm …", "The app closed — stopping
  the engine too.", "Start: clicked in the app …", the identity start-stage line, the loudness fallback
  warning, the task check warning).
- The reasons given to `pipeline.end_all_sessions(...)`.
- All comments and docstrings (the current ones are in Roman Urdu/Hindi; write your own, in English).

## 14. Existing tests

`jarvis-voice/tests/test_cov2_server.py` (64), `test_engine_hardening.py` (30, partly server),
`test_identity_wiring.py`, `test_identity_speaker.py`, `test_stop_all.py`, `test_walkthrough.py`,
`test_memory_note.py`, `test_log_redact.py`, `test_safety.py`; Node: `tests/node/identity-bench.test.js`,
`workspace-engine-bridge.test.js`, `cleanroom-sb-voice-beta-manager.test.js`,
`cleanroom-sb-voice-runtime.test.js`.

Clean-room black-box tests for this group (pass against the current file):
- `jarvis-voice/tests/test_cleanroom_srv_gate.py` (19): host check, token, relay bypass, no docs, CORS,
  body caps (declared, streamed, per path, raw ASGI), refusal shape.
- `jarvis-voice/tests/test_cleanroom_srv_routes.py` (36): every route's checks and answer mapping.
- `jarvis-voice/tests/test_cleanroom_srv_process.py` (17): `no_token` exit 2 and `port_busy` exit 3 with a
  real `python server.py`, `ready` once, start-up survives a broken task store, shut-down closes every
  lane, parent watch, People start stage, `_identity_stage`, `_takes`, limits, undo key gone.

## 15. Owner findings (from writing this spec; decide in stage 2, keep tests green)

1. `/beta/live` reports a refused switch as HTTP 200 `{ok:false, on:false, code}` while every other refusal is
   4xx. This is a contract: `electron/services/voice-beta/live.js` reads `code` only from a 200 answer and
   turns any other status into `engine`. Keep 200 (changing it needs the app side too).
2. The lane stop routes pass `None` when `run` is absent but `""` for a non-object body, and
   `/beta/stop-all` does the same with `reason`. Harmless (both mean "all"); keep as the tests pin.
3. An over-size request without a token gets 413 (cap is outermost) and reveals only that the port is an
   engine; acceptable. A non-number `/usage?days=` returns FastAPI's own 422 body, not the `{ok, code}`
   shape; may be normalised to 400 `bad_request` (no caller sends it).
4. `PATCH /api/offer` does not check that `pc_id` is a string; Pipecat ignores unknown ids. Optional
   tightening: 400 `bad_candidates` for a non-string `pc_id`.
