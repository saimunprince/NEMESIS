"""Jarvis voice engine: the local HTTP entry point.

Written from docs/cleanroom/server.md (clean-room, 24 Dec 2026).

The Electron main process runs this file as ``python server.py``. It binds 127.0.0.1 only, guards every
request (body size, CORS, Host header, per-launch token) and hands each route to one function of a
``jarvis_voice`` module. The app learns about the process through JSON lines on stdout
(``starting``, ``ready``, ``fatal``). Tests import the file as the module ``server``.
"""

from __future__ import annotations

import os
import sys

# Light standard-library modules only up here; nothing heavy is loaded before "starting" is sent.
import re
import time
import math
import hmac
import socket
import base64
import asyncio
import inspect
import binascii
import contextlib
from typing import Any


def _utf8_streams() -> None:
    """A cp1252 console must not crash on Bengali or emoji text: write UTF-8, replace what cannot be written."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        try:
            reconfigure(encoding="utf-8", errors="replace")
        except (OSError, ValueError):
            pass


_utf8_streams()

# The per-launch secret leaves the environment before anything can start a child process.
TOKEN = os.environ.pop("JARVIS_VOICE_TOKEN", "").strip()

# Importing undo takes the undo signing key out of the environment too (security review E-11).
from jarvis_voice import undo  # noqa: E402,F401

from loguru import logger  # noqa: E402

from jarvis_voice import logcid  # noqa: E402


def _log_level() -> str:
    wanted = os.environ.get("JARVIS_VOICE_LOG_LEVEL", "").strip().upper()
    return "DEBUG" if wanted == "DEBUG" else "INFO"


def _setup_logging() -> None:
    """stderr always, a rotating file when the app gives a path. Tracebacks never print local variables."""
    level = _log_level()
    logger.remove()
    logcid.install()
    logger.add(sys.stderr, format=logcid.FORMAT, level=level, colorize=False, diagnose=False, backtrace=False)
    file_target = os.environ.get("JARVIS_VOICE_LOG", "").strip()
    if not file_target:
        return
    logger.add(file_target, format=logcid.FORMAT, level=level, encoding="utf-8", rotation="5 MB", retention=3,
               diagnose=False, backtrace=False)


_setup_logging()

from jarvis_voice.host import emit  # noqa: E402

emit("starting")

# Pipecat imports `loudness`; its native DLL can be blocked, so a stand-in goes in first when needed.
from jarvis_voice import loudness_guard  # noqa: E402

if not loudness_guard.install():
    logger.warning("Loudness meter: using the numpy stand-in ({})", loudness_guard.fallback_reason())

# The heavy part: web server, Pipecat and the engine itself.
import uvicorn  # noqa: E402
import pipecat  # noqa: E402
from fastapi import FastAPI, Request  # noqa: E402
from fastapi.responses import JSONResponse  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from pipecat.transports.smallwebrtc import request_handler as rtc  # noqa: E402

from jarvis_voice import __version__  # noqa: E402
from jarvis_voice.config import ConfigError  # noqa: E402
# settings, the voice session and its controls
from jarvis_voice import config, pipeline, speed, live_eye, providers, approval, hands  # noqa: E402
from jarvis_voice import stop_all, walkthrough, receipts, safety, gemini_relay, model_catalog  # noqa: E402
# text lanes and the work desk
from jarvis_voice import work, soul, world, visual, meeting  # noqa: E402
# modules whose calls the app answers through a result inbox
from jarvis_voice import chrome, browser, boards, notes, connectors, self_state, workspaces, app_memory  # noqa: E402
# People, speaker prints, usage
from jarvis_voice import identity_gate, identity_speaker, speaker, usage, retry_effort, provider_health  # noqa: E402
import jarvis_voice.tasks.tools  # noqa: E402  (also loads jarvis_voice.tasks.runner)
from jarvis_voice import tasks  # noqa: E402

# ── Limits ───────────────────────────────────────────────────────────────────

MAX_BODY_BYTES = 2 * 1024 * 1024
TOOL_RESULT_BODY_BYTES = 8 * 1024 * 1024  # room for one screenshot
RELAY_BODY_BYTES = 64 * 1024 * 1024
MAX_CUE_CHARS = 4000
MAX_PENDING_LINE_CHARS = 20_000   # the typed line a Stop names; a longer one is simply not matched
SPEAKER_SAMPLE_MAX_B64 = 1_400_000
_MAX_TURN_AUDIO_B64 = pipeline.MAX_BUFFERED_AUDIO_BYTES * 4 // 3 + 16
_TURN_RATES = (16000, 24000, 48000)
_PARENT_POLL_SECS = 3.0
_LISTEN_BACKLOG = 128
_TIMING_MAX_MS = 3_600_000

TOKEN_HEADER = "x-jarvis-voice-token"
PORT = 0

# ── Refusals and request helpers ─────────────────────────────────────────────


def refuse(status: int, code: str, message: str = "", **extra: Any) -> JSONResponse:
    """Every refusal this file sends: {ok: false, code, message, ...extra}."""
    return JSONResponse({"ok": False, "code": code, "message": message, **extra}, status_code=status)


def _ok(**fields: Any) -> dict[str, Any]:
    """A successful answer: {ok: true, ...fields}."""
    return {"ok": True, **fields}


def _bad(message: str) -> JSONResponse:
    """400 bad_request with a short reason."""
    return refuse(400, "bad_request", message)


class _Unreadable:
    """Marker for a body that is not JSON."""


UNREADABLE = _Unreadable()


async def _json_body(req: Request) -> Any:
    """The parsed body, or UNREADABLE. A body over the size cap is not caught here (BodySizeLimit answers it)."""
    try:
        return await req.json()
    except ValueError:
        return UNREADABLE


def _declined(result: dict, fallback: str) -> JSONResponse:
    """409 for a collaborator that said no: its own code when it gave one, else the lane's default."""
    why = result.get("message")
    return refuse(409, result.get("code") or fallback, why if isinstance(why, str) else "")


def _config_refusal(error: ConfigError) -> JSONResponse:
    return refuse(400, error.code, str(error))


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


# ── Gate 1: body size ────────────────────────────────────────────────────────

_TOO_LARGE_BODY = b'{"ok":false,"code":"body_too_large","message":""}'
_DIGITS = re.compile(r"[0-9]+")


def _relay_prefix() -> str:
    return gemini_relay.PATH + "/"


def body_cap(path: str) -> int:
    """Largest body a path may carry, in bytes."""
    if path.startswith(_relay_prefix()):
        return RELAY_BODY_BYTES
    if path == "/beta/tool-result":
        return TOOL_RESULT_BODY_BYTES
    return MAX_BODY_BYTES


class _BodyOverCap(Exception):
    """Raised from inside receive() when a streamed body passes its cap."""


async def _send_too_large(send: Any) -> None:
    await send({
        "type": "http.response.start",
        "status": 413,
        "headers": [
            (b"content-type", b"application/json"),
            (b"content-length", str(len(_TOO_LARGE_BODY)).encode("ascii")),
        ],
    })
    await send({"type": "http.response.body", "body": _TOO_LARGE_BODY})


def _header(scope: dict, name: bytes) -> bytes | None:
    for key, value in scope.get("headers") or ():
        if key.lower() == name:
            return value
    return None


class BodySizeLimit:
    """Outermost ASGI layer: refuses an HTTP body over its path's cap, declared or streamed."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        cap = body_cap(scope.get("path") or "")
        declared = _header(scope, b"content-length")
        if declared is not None:
            text = declared.decode("latin-1").strip()
            if not _DIGITS.fullmatch(text) or int(text) > cap:
                await _send_too_large(send)
                return

        seen = 0
        answered = False

        async def counted_receive() -> dict:
            nonlocal seen
            message = await receive()
            if message.get("type") == "http.request":
                seen += len(message.get("body") or b"")
                if seen > cap:
                    raise _BodyOverCap()
            return message

        async def tracked_send(message: dict) -> None:
            nonlocal answered
            if message.get("type") == "http.response.start":
                answered = True
            await send(message)

        try:
            await self.app(scope, counted_receive, tracked_send)
        except _BodyOverCap:
            if not answered:
                await _send_too_large(send)
        except BaseExceptionGroup as group:  # Starlette may wrap the error raised in receive()
            over, rest = group.split(_BodyOverCap)
            if over is None or rest is not None:
                raise
            if not answered:
                await _send_too_large(send)


# ── Gates 3 and 4: Host header and token ─────────────────────────────────────

_LOOPBACK_HOST = re.compile(r"(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?", re.IGNORECASE)


def host_ok(host: Any) -> bool:
    """True for a loopback Host header only (guards against DNS rebinding, QA-SEC-16)."""
    if not isinstance(host, str):
        return False
    return bool(_LOOPBACK_HOST.fullmatch(host.strip()))


def _token_ok(given: bytes | None) -> bool:
    if not TOKEN or given is None:
        return False
    return hmac.compare_digest(given, TOKEN.encode("utf-8"))


class _HostAndToken:
    """Refuses a foreign Host (403), then a missing or wrong token (401). The Gemini relay checks its own ticket."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        kind = scope.get("type")
        if kind not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        host = _header(scope, b"host")
        refusal: tuple[int, str] | None = None
        if not host_ok(host.decode("latin-1") if host is not None else None):
            refusal = (403, "bad_host")
        elif not (scope.get("path") or "").startswith(_relay_prefix()) and not _token_ok(_header(scope, TOKEN_HEADER.encode())):
            refusal = (401, "unauthorized")
        if refusal is None:
            await self.app(scope, receive, send)
        elif kind == "http":
            await refuse(*refusal)(scope, receive, send)
        else:
            await send({"type": "websocket.close", "code": 1008})


# ── Parent process watch ─────────────────────────────────────────────────────

_kernel32: Any = None


def _kernel() -> Any:
    """A private, typed kernel32 handle (Windows only); other code's ctypes settings stay untouched."""
    global _kernel32
    if _kernel32 is None:
        import ctypes  # noqa: PLC0415
        from ctypes import wintypes as w  # noqa: PLC0415

        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.OpenProcess.restype, k32.OpenProcess.argtypes = w.HANDLE, (w.DWORD, w.BOOL, w.DWORD)
        k32.WaitForSingleObject.restype, k32.WaitForSingleObject.argtypes = w.DWORD, (w.HANDLE, w.DWORD)
        _kernel32 = k32
    return _kernel32


def _open_parent() -> tuple[str, Any] | None:
    """What to watch for the app's exit. Windows: ("handle", h) opened once, wait-only rights (h None if the
    open failed). Elsewhere: ("child_of", pid) when the app is this process's own parent (the usual case:
    once it is gone the engine is handed to another parent, which a reused pid cannot hide), else
    ("pid", pid). None when the app gave no pid."""
    text = os.environ.get("JARVIS_VOICE_PARENT_PID", "").strip()
    pid = int(text) if text.isascii() and text.isdigit() else 0
    if not pid:
        return None
    if os.name != "nt":
        return ("child_of" if os.getppid() == pid else "pid", pid)
    wait_only = 0x00100000  # SYNCHRONIZE
    return ("handle", _kernel().OpenProcess(wait_only, False, pid) or None)


def _parent_alive(parent: tuple[str, Any] | None) -> bool:
    if parent is None:
        return True  # nothing to watch
    kind, target = parent
    if target is None:
        return False  # it could not even be opened
    if kind == "handle":
        still_running = 0x00000102  # WAIT_TIMEOUT: the process has not signalled its exit
        return _kernel().WaitForSingleObject(target, 0) == still_running
    if kind == "child_of":
        return os.getppid() == target
    try:
        os.kill(target, 0)
        return True
    except PermissionError:
        return True  # signalling is refused, so it exists (another user's process)
    except OSError:
        return False


def _leave_with_the_app() -> None:
    """Ends the engine's known children (the brain CLI, the helpers), then exits with status 0.
    os._exit runs no exit handlers, so nothing else would end them (children.py)."""
    try:
        from jarvis_voice import children  # noqa: PLC0415

        children.end_all()
    except Exception:  # noqa: BLE001 — the exit never waits on this
        pass
    os._exit(0)


async def _watch_parent() -> None:
    """Exit (status 0) once the app's process is gone: the engine must never outlive it."""
    parent = _open_parent()
    while parent is not None:
        await asyncio.sleep(_PARENT_POLL_SECS)
        if _parent_alive(parent):
            continue
        logger.warning("The app closed; the engine follows it.")
        _leave_with_the_app()


def _guard_parent(parent: tuple[str, Any] | None, stop: Any, poll: float = _PARENT_POLL_SECS) -> None:
    """The same watch on a thread of its own: the engine follows the app even while the event loop is
    busy or stuck (a model loading, a blocked call), when `_watch_parent` cannot run. It acts on the
    second look in a row that finds the app gone, so the loop's own watch goes first when it can."""
    gone = 0
    while parent is not None and not stop.wait(poll):
        gone = 0 if _parent_alive(parent) else gone + 1
        if gone >= 2:
            _leave_with_the_app()


def _start_parent_guard() -> Any:
    """Starts the thread watch; returns the event that ends it."""
    import threading  # noqa: PLC0415

    stop = threading.Event()
    try:
        parent = _open_parent()
    except Exception as error:  # noqa: BLE001 — the loop's watch still runs
        logger.warning("Parent watch: the thread watch did not start ({})", type(error).__name__)
        return stop
    if parent is not None:
        threading.Thread(target=_guard_parent, args=(parent, stop), name="jarvis-parent-guard", daemon=True).start()
    return stop


# ── Warm-up ──────────────────────────────────────────────────────────────────


def _warm() -> None:
    """Load the turn models and the brain ahead of the first Connect (runs in a thread)."""
    began = time.monotonic()
    try:
        pipeline.build_user_params(config.Settings())
    except Exception as error:  # noqa: BLE001
        logger.debug("Warm-up: turn models not built ({})", type(error).__name__)
    try:
        pipeline.preload_agent()
    except Exception as error:  # noqa: BLE001
        logger.warning("Warm-up: brain preload failed ({})", type(error).__name__)
    logger.info("Engine warmed up in {} ms", int((time.monotonic() - began) * 1000))


# ── People (identity) start stage ────────────────────────────────────────────

_STAGES = ("log", "enforce")


def identity_start_stage(value: Any = None) -> str:
    """"log", "enforce" or "off", from `value` or else from JARVIS_IDENTITY_GATE."""
    raw = os.environ.get("JARVIS_IDENTITY_GATE", "") if value is None else value
    stage = str(raw or "").strip().lower()
    return stage if stage in _STAGES else "off"


def _identity_stage(gate: Any) -> dict[str, Any]:
    """What the gate holds now: {enabled, mode}. Read from the gate, never echoed from a request."""
    if not bool(getattr(gate, "on", False)):
        return {"enabled": False, "mode": "log"}
    reader = getattr(gate, "stage", None)
    if callable(reader):
        try:
            stage = reader()
        except Exception:  # noqa: BLE001
            stage = None
        if stage in _STAGES:
            return {"enabled": True, "mode": stage}
    return {"enabled": True, "mode": "enforce" if getattr(gate, "_enforce", False) else "log"}


def _apply_identity_start_stage() -> None:
    """A restarted engine must not run with People's rules off while the app has them on."""
    try:
        gate = identity_gate.GATE
        stage = identity_start_stage()
        if stage != "off" and not gate.on:
            gate.set_enabled(True, stage)
        now = _identity_stage(gate)
        logger.info("People rules at start: {}", now["mode"] if now["enabled"] else "off")
    except Exception as error:  # noqa: BLE001 — the app pushes the stage again once the engine is up
        logger.warning("People rules: the start stage could not be applied ({})", type(error).__name__)


def _takes(func: Any, extra: dict[str, Any]) -> dict[str, Any]:
    """The entries of `extra` that `func` accepts as keyword arguments."""
    try:
        params = list(inspect.signature(func).parameters.values())
    except (TypeError, ValueError):
        return {}
    if any(p.kind is inspect.Parameter.VAR_KEYWORD for p in params):
        return dict(extra)
    named = {p.name for p in params if p.kind in (inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY)}
    return {key: value for key, value in extra.items() if key in named}


# ── Background tasks and lifespan ────────────────────────────────────────────

_background: set[asyncio.Task] = set()


def _spawn(coro: Any, name: str) -> asyncio.Task:
    task = asyncio.get_running_loop().create_task(coro, name=name)
    _background.add(task)
    task.add_done_callback(_background.discard)
    return task


def _since_spawn() -> str:
    raw = os.environ.get("JARVIS_VOICE_SPAWNED_AT", "").strip()
    try:
        return str(int(time.time() * 1000) - int(raw))
    except ValueError:
        return "?"


async def _close_quietly(label: str, step: Any) -> None:
    try:
        await step()
    except Exception as error:  # noqa: BLE001 — one lane failing to close must not keep the others open
        logger.warning("Shut-down: {} did not close cleanly ({})", label, type(error).__name__)


@contextlib.asynccontextmanager
async def _lifespan(_app: FastAPI):
    watcher = _spawn(_watch_parent(), "jarvis-parent-watch")
    guard = _start_parent_guard()
    warming = _spawn(asyncio.to_thread(_warm), "jarvis-warm")
    try:
        await asyncio.to_thread(tasks.runner.get_runner)
    except Exception as error:  # noqa: BLE001
        logger.warning("Background tasks: the task store could not be opened ({})", type(error).__name__)
    model_catalog.start()
    emit("ready", port=PORT, version=__version__, pipecat=pipecat.__version__)
    logger.info("Engine ready on port {}, {} ms after the app started it", PORT, _since_spawn())
    try:
        yield
    finally:
        watcher.cancel()
        guard.set()
        warming.cancel()
        # Voice first (it may still be talking), then every text lane, the relay and the WebRTC peers.
        steps = (
            ("voice", lambda: pipeline.end_all_sessions("engine shut-down")),
            ("work desk", work.close_all),
            ("task runner", tasks.runner.close_all),
            ("visual hub", visual.close_all),
            ("world brief", world.close_all),
            ("soul", soul.close_all),
            ("meeting", meeting.close),
            ("relay", gemini_relay.close),
            ("webrtc", lambda: handler.close()),
        )
        for label, step in steps:
            await _close_quietly(label, step)


# ── The app ──────────────────────────────────────────────────────────────────

# No /docs, /redoc or /openapi.json: nothing about the engine is described to whoever asks.
app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None, lifespan=_lifespan)

# The app page lives on another loopback port (dev server: localhost:5173). The token is the real lock.
_APP_ORIGINS = r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$"
_CORS = {"allow_origin_regex": _APP_ORIGINS, "allow_methods": ("POST", "GET", "PATCH"), "allow_headers": ("*",)}

# add_middleware puts each new layer outside the earlier ones, so requests meet them bottom-up:
# size cap, CORS, Host/token, route.
for _layer, _options in ((_HostAndToken, {}), (CORSMiddleware, _CORS), (BodySizeLimit, {})):
    app.add_middleware(_layer, **_options)
gemini_relay.install(app)

handler = rtc.SmallWebRTCRequestHandler()

_apply_identity_start_stage()


# ── Health, status, settings ─────────────────────────────────────────────────


@app.get("/beta/health")
async def answer_health() -> dict:
    live = pipeline.active_sessions()
    return _ok(version=__version__, pipecat=pipecat.__version__, configured=config.has_app_config(), sessions=len(live))


@app.get("/beta/status")
async def answer_status() -> dict:
    views = [session.public() for session in pipeline.active_sessions()]
    report = _ok(configured=config.has_app_config(), sessions=views, speed=speed.report())
    if os.environ.get("JARVIS_VOICE_AUDIT"):
        # Runtime audit: which top-level packages this engine actually loaded.
        report["modules"] = sorted({loaded.partition(".")[0] for loaded in tuple(sys.modules)})
    return report


def _timing_ms(value: Any) -> str:
    ok = isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    return str(int(value)) if ok and 0 <= value <= _TIMING_MAX_MS else "?"


@app.post("/beta/config")
async def answer_config(req: Request):
    payload = await _json_body(req)
    if payload is UNREADABLE:
        return refuse(400, "bad_config", "the settings are not JSON")
    try:
        settings = config.set_app_config(payload)
    except ConfigError as error:
        live_eye.config_refused()
        return _config_refusal(error)
    pipeline.config_received()
    live_eye.settings_changed(settings)
    timing = payload.get("timing") if isinstance(payload, dict) else None
    if isinstance(timing, dict):
        logger.info(
            "Settings in: {} ms since the click, {} ms engine wait, {} ms gateway",
            _timing_ms(timing.get("since_click_ms")),
            _timing_ms(timing.get("engine_wait_ms")),
            _timing_ms(timing.get("gateway_ms")),
        )
    return _ok(missing=config.missing_keys(settings), config=settings.public())


@app.post("/beta/models")
async def answer_models(req: Request):
    body = await _json_body(req)
    if body is UNREADABLE:
        return _bad("the request is not JSON")
    fields = body if isinstance(body, dict) else {}
    provider = str(fields.get("provider") or "")
    key = str(fields.get("key") or "").strip()
    url = str(fields.get("url") or "").strip()
    return await providers.list_models(provider, key, url)


@app.post("/beta/forget")
async def answer_forget() -> dict:
    await pipeline.end_all_sessions("settings removed by the app")
    config.clear_app_config()
    return _ok()


@app.post("/beta/hangup")
async def answer_hangup() -> dict:
    await pipeline.end_all_sessions("hung up in the app")
    return _ok()


# ── The running conversation ─────────────────────────────────────────────────


async def _object_with_id(req: Request) -> dict | JSONResponse:
    body = await _json_body(req)
    if not isinstance(body, dict) or not isinstance(body.get("id"), str):
        return _bad("an object with a text id is needed")
    return body


@app.post("/beta/tool-result")
async def answer_tool_result(req: Request):
    body = await _object_with_id(req)
    if isinstance(body, JSONResponse):
        return body
    return _ok(delivered=pipeline.resolve_tool(body["id"], body))


@app.post("/beta/approve")
async def answer_approve(req: Request):
    body = await _object_with_id(req)
    if isinstance(body, JSONResponse):
        return body
    approved = body.get("approved") is True  # nothing but a literal JSON true approves
    return _ok(delivered=approval.APPROVALS.resolve(body["id"], approved))


@app.get("/beta/input-age")
async def answer_input_age() -> dict:
    """How long ago the screen hands last made input (ms; null = never). The app asks before it takes an
    Approve from its window: a press the hands made is not the person's (hands.note_synthetic_input)."""
    return _ok(age_ms=hands.synthetic_input_age_ms())


async def _required_text(req: Request) -> str | JSONResponse:
    body = await _json_body(req)
    text = _text(body.get("text")) if isinstance(body, dict) else ""
    return text or _bad("text is missing")


@app.post("/beta/cue")
async def answer_cue(req: Request):
    text = await _required_text(req)
    if isinstance(text, JSONResponse):
        return text
    return _ok(delivered=await pipeline.awareness_cue(text[:MAX_CUE_CHARS]))


@app.post("/beta/memory-note")
async def answer_memory_note(req: Request):
    text = await _required_text(req)
    if isinstance(text, JSONResponse):
        return text
    return _ok(delivered=pipeline.memory_note(text[: app_memory.MAX_NOTE_CHARS]))


@app.post("/beta/interrupt")
async def answer_interrupt(req: Request) -> dict:
    """Stop. `pending`: the typed line the page has seen nothing of yet, so a Stop pressed before the
    engine began that turn still stops it (agent_service `stop_lines`). The body is never a reason to refuse."""
    body = await _json_body(req)
    pending = body.get("pending") if isinstance(body, dict) else None
    if isinstance(pending, str) and pending.strip():
        return _ok(stopped=await pipeline.interrupt_work(pending_line=pending[:MAX_PENDING_LINE_CHARS]))
    return _ok(stopped=await pipeline.interrupt_work())


@app.post("/beta/stop-all")
async def answer_stop_all(req: Request) -> dict:
    """The emergency stop. Its body is never a reason to refuse it."""
    body = await _json_body(req)
    if body is UNREADABLE:
        body = {}
    reason = body.get("reason") if isinstance(body, dict) else ""
    return _ok(**await stop_all.stop_all(reason))


@app.post("/beta/walkthrough-stop")
async def answer_walkthrough_stop() -> dict:
    return _ok(stopped=walkthrough.stop_all_guides("esc"))


async def _switch(req: Request, field: str) -> bool | JSONResponse:
    body = await _json_body(req)
    value = body.get(field) if isinstance(body, dict) else None
    if not isinstance(value, bool):
        return _bad(f"{field} must be true or false")
    return value


@app.post("/beta/interpreter")
async def answer_interpreter(req: Request):
    on = await _switch(req, "on")
    if isinstance(on, JSONResponse):
        return on
    return await pipeline.set_interpreter(on)


@app.post("/beta/live")
async def answer_live(req: Request):
    on = await _switch(req, "on")
    if isinstance(on, JSONResponse):
        return on
    try:
        return await live_eye.set_live(on, pipeline.active_sessions())
    except RuntimeError as error:
        # HTTP 200 on purpose: the app's Live switch reads `code` only from a 200 answer.
        return {"ok": False, "on": False, "code": str(error) or live_eye.NO_SCREEN}


@app.post("/beta/compact")
async def answer_compact() -> dict:
    return _ok(started=await pipeline.compact_now())


# ── Push-to-talk ─────────────────────────────────────────────────────────────


async def _run_once(kind: str, turn_id: str, run: Any) -> Any:
    """Plan F9: a request resent with the same turn id gets the first answer back; nothing runs twice.

    `run` returns (answer, keep): keep=False forgets the claim so a retry may run.
    """
    if not turn_id:
        answer, _keep = await run()
        return answer
    # The receipts live in sqlite: their reads and writes go to a thread, off the event loop.
    earlier = await asyncio.to_thread(receipts.claim, kind, turn_id)
    if earlier is not None:
        return earlier
    try:
        answer, keep = await run()
    except BaseException:
        await asyncio.to_thread(receipts.release, kind, turn_id)
        raise
    if keep:
        await asyncio.to_thread(receipts.finish, kind, turn_id, answer)
    else:
        await asyncio.to_thread(receipts.release, kind, turn_id)
    return answer


@app.post("/beta/turn")
async def answer_turn(req: Request):
    body = await _json_body(req)
    if not isinstance(body, dict):
        return _bad("an object is needed")
    state = body.get("state")
    if state not in ("start", "end"):
        return _bad("state must be start or end")
    # Sound captured before the connection was up rides along with the press (ignored on release).
    early = body.get("audio") or None
    pcm = b""
    if early is not None:
        if not isinstance(early, str) or len(early) > _MAX_TURN_AUDIO_B64:
            return refuse(413, "audio_too_large", "too much audio")
        try:
            pcm = base64.b64decode(early, validate=True)
        except (binascii.Error, ValueError):
            return refuse(400, "bad_audio", "the audio is not base64")
    hz = body["rate"] if "rate" in body else _TURN_RATES[0]
    if type(hz) is not int or hz not in _TURN_RATES:
        return refuse(400, "bad_rate", "rate must be 16000, 24000 or 48000")
    pressed = state == "start"

    async def run() -> tuple[dict, bool]:
        return _ok(delivered=await pipeline.manual_turn(state, pcm if pressed else b"", hz)), True

    return await _run_once("turn-" + state, receipts.valid_id(body.get("turn_id")), run)


# ── Work desk ────────────────────────────────────────────────────────────────


@app.post("/work/task")
async def answer_work_task(req: Request):
    body = await _json_body(req)
    if body is UNREADABLE:
        return _bad("the request is not JSON")
    turn_id = receipts.valid_id(body.get("turn_id")) if isinstance(body, dict) else ""

    async def run() -> tuple[Any, bool]:
        try:
            result = await work.submit(body)
        except ConfigError as error:
            return _config_refusal(error), False
        if not result.get("ok"):
            return _declined(result, "work_unavailable"), False
        return result, True

    return await _run_once("work", turn_id, run)


def _desk(body: Any) -> str:
    return str(body.get("desk") or "") if isinstance(body, dict) else ""


@app.post("/work/stop")
async def answer_work_stop(req: Request):
    desk = _desk(await _json_body(req))
    try:
        return _ok(stopped=await work.stop(desk))
    except ConfigError as error:
        return _config_refusal(error)


@app.post("/work/status")
async def answer_work_status(req: Request):
    desk = _desk(await _json_body(req))
    try:
        return _ok(**work.status(desk))
    except ConfigError as error:
        return _config_refusal(error)


# ── Text lanes ───────────────────────────────────────────────────────────────


async def _lane_run(req: Request, entry: Any, fallback: str):
    body = await _json_body(req)
    if body is UNREADABLE:
        return _bad("the request is not JSON")
    try:
        result = await entry(body)
    except ConfigError as error:
        return _config_refusal(error)
    if not result.get("ok"):
        return _declined(result, fallback)
    return result


async def _lane_stop(req: Request, entry: Any):
    body = await _json_body(req)
    if body is UNREADABLE:
        body = {}
    run = body.get("run") if isinstance(body, dict) else ""
    try:
        return _ok(stopped=await entry(run))
    except ConfigError as error:
        return _config_refusal(error)


# Lane name -> (module, its run-like entries, the code used when a refusal names none). The entry is looked
# up on the module at call time, so a test that swaps it is seen.
_LANES: dict[str, tuple[Any, tuple[str, ...], str]] = {
    "visual": (visual, ("run", "warm"), "visual_unavailable"),
    "world": (world, ("run",), "world_unavailable"),
    "soul": (soul, ("think",), "soul_unavailable"),
    "meeting": (meeting, ("transcribe",), "meeting_unavailable"),
}
_STOPPABLE_LANES = ("visual", "world", "soul")


def _lane_runner(module: Any, entry: str, fallback: str) -> Any:
    async def lane_route(req: Request):
        return await _lane_run(req, getattr(module, entry), fallback)

    return lane_route


def _lane_stopper(module: Any) -> Any:
    async def stop_route(req: Request):
        return await _lane_stop(req, module.stop)

    return stop_route


for _lane, (_module, _entries, _fallback) in _LANES.items():
    for _entry in _entries:
        app.add_api_route(f"/{_lane}/{_entry}", _lane_runner(_module, _entry, _fallback), methods=["POST"])
    if _lane in _STOPPABLE_LANES:
        app.add_api_route(f"/{_lane}/stop", _lane_stopper(_module), methods=["POST"])


@app.post("/world/search-result")
async def answer_world_search_result(req: Request):
    body = await _json_body(req)
    if body is UNREADABLE:
        return _bad("the request is not JSON")
    try:
        return _ok(delivered=world.search_result(body))
    except ConfigError as error:
        return _config_refusal(error)


# ── Result inboxes: the app's answers to calls the engine asked it to make ──


async def _inbox(req: Request, module: Any):
    body = await _json_body(req)
    if body is UNREADABLE:
        return _bad("the result is not JSON")
    try:
        return _ok(delivered=module.deliver(body))
    except ValueError as error:
        return _bad(str(error))


@app.post("/workspace/result")
async def answer_workspace_result(req: Request):
    return await _inbox(req, workspaces)


def _inbox_route(module: Any) -> Any:
    async def inbox_route(req: Request):
        return await _inbox(req, module)

    return inbox_route


for _kind, _module in (("browser", browser), ("memory", app_memory), ("notes", notes), ("self", self_state),
                       ("chrome", chrome), ("board", boards), ("connector", connectors)):
    app.add_api_route(f"/{_kind}/result", _inbox_route(_module), methods=["POST"])


# ── Switches pushed during a conversation ────────────────────────────────────


async def _object(req: Request) -> dict | JSONResponse:
    body = await _json_body(req)
    return body if isinstance(body, dict) else _bad("a JSON object is needed")


@app.post("/self/config")
async def answer_self_config(req: Request):
    body = await _object(req)
    if isinstance(body, JSONResponse):
        return body
    self_state.set_active(body.get("on") is True)
    return _ok(on=self_state.active())


@app.post("/notes/config")
async def answer_notes_config(req: Request):
    body = await _object(req)
    if isinstance(body, JSONResponse):
        return body
    notes.update(notes.parse(body.get("notes")), body.get("owner"))
    return _ok(on=notes.active())


# ── People and speaker prints ────────────────────────────────────────────────


@app.post("/beta/identity")
async def answer_identity(req: Request):
    body = await _json_body(req)
    enabled = body.get("enabled") if isinstance(body, dict) else None
    if not isinstance(enabled, bool):
        return _bad("enabled must be true or false")
    mode = "enforce" if body.get("mode") == "enforce" else "log"
    identity_gate.GATE.set_enabled(enabled, mode)
    return _ok(**_identity_stage(identity_gate.GATE))


@app.post("/beta/identity/answer")
async def answer_identity_answer(req: Request):
    body = await _object_with_id(req)
    if isinstance(body, JSONResponse):
        return body
    gate = identity_gate.GATE
    extra = {"reason": str(body.get("reason") or "")[:40], "who": str(body.get("who") or "")[:80]}
    delivered = gate.resolve(body["id"], body.get("effect"), body.get("mode"), **_takes(gate.resolve, extra))
    return _ok(delivered=delivered)


@app.post("/beta/identity/speaker")
async def answer_identity_speaker(req: Request):
    body = await _json_body(req)
    if body is UNREADABLE:
        return _bad("the JSON could not be read")
    if not isinstance(body, dict) or not isinstance(body.get("on"), bool):
        return _bad("on is required")
    return _ok(**identity_speaker.set_state(body))


@app.post("/beta/speaker")
async def answer_speaker(req: Request):
    enabled = await _switch(req, "enabled")
    if isinstance(enabled, JSONResponse):
        return enabled
    on = speaker.set_enabled(enabled)
    return _ok(enabled=on, available=speaker.available(), model=speaker.model_name())


@app.post("/beta/speaker/embed")
async def answer_speaker_embed(req: Request):
    """One enrolment sample in, one voice print out. The sound itself is not kept."""
    body = await _object(req)
    if isinstance(body, JSONResponse):
        return body
    sample = body.get("pcm")
    if not isinstance(sample, str) or not sample or len(sample) > SPEAKER_SAMPLE_MAX_B64:
        return _bad("pcm must be base64 16-bit mono sound")
    rate = body.get("sample_rate", speaker.SAMPLE_RATE)
    if not isinstance(rate, int) or isinstance(rate, bool) or not 8000 <= rate <= 48000:
        return _bad("sample_rate must be 8000 to 48000")
    if not speaker.enabled():
        return refuse(409, "speaker_off", "speaker recognition is switched off")
    try:
        pcm = base64.b64decode(sample, validate=True)
    except (binascii.Error, ValueError):
        return _bad("pcm is not base64")
    return await asyncio.to_thread(speaker.embed, pcm, rate, min_speech_secs=2.0)


# ── Usage and background tasks ───────────────────────────────────────────────


@app.get("/usage")
async def answer_usage_report(days: float = 30.0) -> dict:
    if not math.isfinite(days):
        days = 30.0
    days = min(366.0, max(1.0, days))
    return {
        "ok": True,
        "usage": usage.totals(days),
        "health": provider_health.HEALTH.summary(),
        "retry_effort": retry_effort.totals(days),
    }


@app.post("/tasks/command")
async def answer_tasks_command(req: Request):
    body = await _json_body(req)
    if body is UNREADABLE:
        body = {}
    return tasks.tools.app_command(tasks.runner.get_runner(), body)


# ── WebRTC ───────────────────────────────────────────────────────────────────


@app.post("/api/offer")
async def answer_offer(req: Request):
    body = await _json_body(req)
    if body is UNREADABLE:
        return refuse(400, "bad_offer", "the offer is not JSON")
    try:
        sdp_offer = rtc.SmallWebRTCRequest.from_dict(body)
    except (TypeError, ValueError):
        return refuse(400, "bad_offer", "the offer needs sdp and type")
    if not sdp_offer.pc_id:
        # A new connection: it needs settings and keys, and it replaces whatever session runs now.
        try:
            settings = config.load_settings()
        except ConfigError as error:
            return refuse(409, error.code, str(error))
        missing = config.missing_keys(settings)
        if missing:
            return refuse(409, "key_missing", "a key the session needs is not set", missing=missing)
        await pipeline.end_all_sessions("replaced by a new session")

    async def connected(connection: Any) -> None:
        _spawn(pipeline.run_session(connection), "jarvis-voice-session")
        await asyncio.sleep(0)  # let the session task take its first step before the answer goes out

    return await handler.handle_web_request(request=sdp_offer, webrtc_connection_callback=connected)


@app.patch("/api/offer")
async def answer_offer_candidates(req: Request):
    body = await _json_body(req)
    pc_id = body.get("pc_id") if isinstance(body, dict) else None
    if not isinstance(pc_id, str) or not pc_id:
        return refuse(400, "bad_candidates", "pc_id is missing")
    try:
        candidates = [rtc.IceCandidate(**item) for item in body.get("candidates") or []]
    except TypeError:
        return refuse(400, "bad_candidates", "an ICE candidate could not be read")
    await handler.handle_patch_request(rtc.SmallWebRTCPatchRequest(pc_id=pc_id, candidates=candidates))
    return {"status": "success"}


# ── Process entry ────────────────────────────────────────────────────────────


def _wanted_port() -> int:
    raw = os.environ.get("JARVIS_VOICE_PORT", "").strip()
    try:
        port = int(raw)
    except ValueError:
        return 0
    return port if 0 < port < 65536 else 0


def main() -> int:
    global PORT
    if not TOKEN:
        emit("fatal", code="no_token", message="The engine was started without its access token.")
        return 2
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    exclusive = getattr(socket, "SO_EXCLUSIVEADDRUSE", None)
    if exclusive is not None:
        sock.setsockopt(socket.SOL_SOCKET, exclusive, 1)  # Windows: no other process may share the port
    try:
        sock.bind(("127.0.0.1", _wanted_port()))
        sock.listen(_LISTEN_BACKLOG)  # listening before "ready", so the app's first request queues
    except OSError as error:
        sock.close()
        emit("fatal", code="port_busy", message=str(error))
        return 3
    PORT = sock.getsockname()[1]
    gemini_relay.set_port(PORT)
    safety.set_engine_port(PORT)  # no brain command may call the engine's own port
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning", access_log=False))
    server.run(sockets=[sock])
    return 0


if __name__ == "__main__":
    sys.exit(main())
