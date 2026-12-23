"""Jarvis Voice engine ka darwaza — dono voice assistants ka kaam karne wala dimagh yahin hai.

New voice ki poori baat-cheet (WebRTC, /api/offer) aur classic lane ka likha hua
kaam (/work/*, work desk) — dono ek hi Claude Agent SDK dimagh
(jarvis_voice/agent.py) par.

App (electron/services/voice-beta-manager.js) ise chalati hai jab user Beta
kholta hai, aur band kar deti hai jab wo wapas jata hai:

    python server.py

Mahaul (environment) se:
    JARVIS_VOICE_TOKEN       lazmi. Har request ke saath yehi token aana chahiye.
    JARVIS_VOICE_PORT        ikhtiyari. Na ho to khali port khud chuna jata hai.
    JARVIS_VOICE_PARENT_PID  ikhtiyari. Wo process mar jaye to engine khud band.
    JARVIS_VOICE_LOG         ikhtiyari. Log file ka raasta.
    JARVIS_VOICE_LOG_LEVEL   ikhtiyari. INFO (default) ya DEBUG.

App ko khabar stdout par, har line ek JSON: {"event": "ready", "port": 51234, ...}

Hifazat: sirf isi machine par sunta hai (127.0.0.1), aur token ke baghair koi
request nahi chalti — user ke browser mein khuli koi website is engine se
user ki chabiyon par baat-cheet shuru nahi kar sakti.
"""

from __future__ import annotations

import sys

# Windows ka console aksar cp1252 hota hai; Pipecat ka banner aur Urdu/Hindi
# text us mein chhap nahi sakte aur engine shuru hote hi gir jata hai.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

import asyncio  # noqa: E402
import base64  # noqa: E402
import binascii  # noqa: E402
import hmac  # noqa: E402
import os  # noqa: E402
import re  # noqa: E402
import socket  # noqa: E402
import time  # noqa: E402
from contextlib import asynccontextmanager  # noqa: E402
from typing import Any  # noqa: E402

from loguru import logger  # noqa: E402

# App ko khabar (stdout par ek JSON line). Halka module: bhaari imports neeche hain.
from jarvis_voice.host import emit  # noqa: E402


# Read once, kept only in this process's memory, and removed from os.environ right
# away: every child process (the Claude Code CLI and the PowerShell commands it runs)
# inherits os.environ, and with this token a brain command could call every engine
# route (security review E-03).
TOKEN = os.environ.pop("JARVIS_VOICE_TOKEN", "").strip()
# The undo store's signing key (undo.py, intelligence plan I8) comes from the app the same way and
# leaves os.environ the same way: undo.py takes JARVIS_VOICE_UNDO_KEY as it loads, here, before any
# child process exists. With it a brain command could forge an undo record (security review E-11).
from jarvis_voice import undo as _undo  # noqa: E402,F401
LOG_LEVEL = os.environ.get("JARVIS_VOICE_LOG_LEVEL", "INFO").upper()
PORT = 0  # asli port neeche, socket khulne par
# Awareness ka ishara (/beta/cue) — app ka banaya, chand jumle.
MAX_CUE_CHARS = 4000

# Log: INFO par sirf session ka haal (shuru, band, der, ghalti). User ki baatein
# aur Jarvis ke jawab sirf DEBUG par chhapte hain — wo developer ke liye hai.
# backtrace/diagnose OFF: loguru's default `diagnose=True` prints every local variable
# of a traceback (keys, tickets, settings) into the log file (security review E-10).
# Every line also carries `cid=` (one id per voice turn / work task / background task,
# '-' outside one) and passes the same key/token redaction as the app log (B5, logcid.py).
from jarvis_voice import logcid  # noqa: E402

logger.remove()
logcid.install()
logger.add(sys.stderr, level=LOG_LEVEL, format=logcid.FORMAT, colorize=False, backtrace=False, diagnose=False)
if os.environ.get("JARVIS_VOICE_LOG"):
    logger.add(
        os.environ["JARVIS_VOICE_LOG"], level=LOG_LEVEL, rotation="5 MB", retention=3, encoding="utf-8",
        format=logcid.FORMAT, backtrace=False, diagnose=False,
    )

emit("starting")

# Pipecat se PEHLE: Windows ka Smart App Control `loudness` ki C++ DLL rok de to
# engine yahin gir jata tha ("Jarvis Voice could not start", 15 Nov 2026). Ab
# wohi hisaab numpy mein chalta hai (jarvis_voice/loudness_guard.py).
from jarvis_voice import loudness_guard  # noqa: E402

if not loudness_guard.install():
    logger.warning(f"loudness DLL did not load ({loudness_guard.fallback_reason()}); measuring the audio level with numpy")

# Bhaari imports (Pipecat, onnxruntime) yahan — "starting" ke baad, taake app
# ko pata ho ke engine utha hai aur load ho raha hai.
import uvicorn  # noqa: E402
from fastapi import BackgroundTasks, FastAPI, Request  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.responses import JSONResponse  # noqa: E402
from pipecat import __version__ as pipecat_version  # noqa: E402
from pipecat.transports.smallwebrtc.connection import SmallWebRTCConnection  # noqa: E402
from pipecat.transports.smallwebrtc.request_handler import (  # noqa: E402
    IceCandidate,
    SmallWebRTCPatchRequest,
    SmallWebRTCRequest,
    SmallWebRTCRequestHandler,
)

from jarvis_voice import __version__, approval, gemini_relay, pipeline, providers, receipts, soul, speed, visual, work, world  # noqa: E402
from jarvis_voice.config import (  # noqa: E402
    ConfigError,
    Settings,
    clear_app_config,
    has_app_config,
    load_settings,
    missing_keys,
    set_app_config,
)

handler = SmallWebRTCRequestHandler()


def _open_parent() -> Any:
    """Parent process ka hawala, jab tak zinda hai ye dekhne ke liye."""
    pid = int(os.environ.get("JARVIS_VOICE_PARENT_PID", "0") or 0)
    if not pid:
        return None
    if os.name == "nt":
        import ctypes

        # SYNCHRONIZE: sirf "khatam hua ya nahi" poochhne ka haq. Hawala ek hi
        # dafa khulta hai, is liye pid kisi aur process ko mil jaye to dhoka nahi hota.
        return ("handle", ctypes.windll.kernel32.OpenProcess(0x00100000, False, pid) or None)
    return ("pid", pid)


def _parent_alive(parent: Any) -> bool:
    if parent is None:
        return True
    kind, value = parent
    if value is None:
        return False
    if kind == "handle":
        import ctypes

        return ctypes.windll.kernel32.WaitForSingleObject(value, 0) == 0x102  # WAIT_TIMEOUT = abhi chal raha hai
    try:
        os.kill(value, 0)
        return True
    except PermissionError:
        # PY-25: the process is there, it only belongs to another user, so it may not be signalled.
        return True
    except OSError:
        return False


async def _watch_parent() -> None:
    """App crash ho ya Task Manager se maari jaye to engine peeche na rahe."""
    parent = _open_parent()
    if parent is None:
        return
    while True:
        await asyncio.sleep(3)
        if not _parent_alive(parent):
            logger.warning("The app closed — stopping the engine too.")
            os._exit(0)


def _warm() -> None:
    """Pehli baat-cheet ka bhaari kaam abhi, peeche (app ko "ready" pehle hi mil chuka):

      - VAD aur Smart Turn ke models ek dafa load
      - agent ka engine (Claude Agent SDK) import — garam disk par ~1 s, thandi par 16 s (naapa)

    Thread mein, taake HTTP raaste (config, offer) is ke dauran bhi chalte rahein.
    """
    try:
        pipeline.build_user_params(Settings())
    except Exception as error:  # noqa: BLE001
        logger.debug(f"Models could not be preloaded: {error}")
    pipeline.preload_agent()
    logger.info(f"Engine warm (models + the agent's engine) — {_since_spawn()} after the app started it")


def _since_spawn() -> str:
    """App ne engine kab chalaya (JARVIS_VOICE_SPAWNED_AT, epoch ms — voice-beta-manager) se ab tak."""
    try:
        spawned = int(os.environ.get("JARVIS_VOICE_SPAWNED_AT", "0") or 0)
    except ValueError:
        spawned = 0
    return f"{round(time.time() * 1000) - spawned} ms" if spawned else "?"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    watcher = asyncio.create_task(_watch_parent())
    warm = asyncio.create_task(asyncio.to_thread(_warm))
    # Background tasks: tasks left "running" by the last run go back to the queue.
    from jarvis_voice.tasks import runner as task_runner

    try:
        await asyncio.to_thread(task_runner.get_runner)
    except Exception as error:  # noqa: BLE001 — tasks must never block the engine
        logger.warning(f"Tasks: start-up check failed — {error}")
    # Live model lists (model_catalog.py): a retired model is swapped for the newest of its family.
    from jarvis_voice import model_catalog

    model_catalog.start()
    emit("ready", port=PORT, version=__version__, pipecat=pipecat_version)
    logger.info(f"Engine ready — {_since_spawn()} after the app started it")
    try:
        yield
    finally:
        watcher.cancel()
        warm.cancel()
        await pipeline.end_all_sessions("the engine is stopping")
        await work.close_all()
        await task_runner.close_all()
        await visual.close_all()
        await world.close_all()
        await soul.close_all()
        from jarvis_voice import meeting

        await meeting.close()
        await gemini_relay.close()
        await handler.close()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


def refuse(status: int, code: str, message: str = "", **extra: Any) -> JSONResponse:
    return JSONResponse({"ok": False, "code": code, "message": message, **extra}, status_code=status)


# QA-SEC-16 (SA-15, 23 Dec 2026): the engine is reached only by its loopback names. A page on another site
# whose name was pointed at 127.0.0.1 (DNS rebinding) sends its own name as Host and is refused, before the
# token is even looked at. A missing Host (HTTP/1.0) is refused too.
_LOOPBACK_HOST = re.compile(r"^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$", re.I)


def host_ok(host: str) -> bool:
    return bool(_LOOPBACK_HOST.match(str(host or "").strip()))


@app.middleware("http")
async def require_token(request: Request, call_next):
    if not host_ok(request.headers.get("host", "")):
        return refuse(403, "bad_host")
    # OPTIONS (browser ka CORS sawal) CORS middleware khud jawab deta hai; wo yahan tak nahi aata.
    if request.url.path.startswith(gemini_relay.PATH + "/"):
        # Gemini ka pul (muft key wala dimagh): Claude Code CLI apna ticket bhejta hai,
        # engine ka token nahi. Ticket ki jaanch pul khud karta hai (gemini_relay.route_for).
        return await call_next(request)
    given = request.headers.get("x-jarvis-voice-token", "")
    if not TOKEN or not hmac.compare_digest(given.encode(), TOKEN.encode()):
        return refuse(401, "unauthorized")
    return await call_next(request)


# ── Request body size cap (security review E-16) ──────────────────────────
#
# `await request.json()` reads any size. Pure ASGI middleware: a declared
# content-length over the cap is refused before the body is read, and a streamed
# (chunked) body is counted as it arrives. A few routes carry more by design.
MAX_BODY_BYTES = 2 * 1024 * 1024
# /beta/tool-result may carry one screenshot (bridge.MAX_IMAGE_BASE64_CHARS = 6 MB).
# The Gemini relay gets the CLI's whole conversation, images included.
BODY_CAPS = ((gemini_relay.PATH + "/", 64 * 1024 * 1024), ("/beta/tool-result", 8 * 1024 * 1024))


def body_cap(path: str) -> int:
    for prefix, cap in BODY_CAPS:
        if path == prefix or path.startswith(prefix):
            return cap
    return MAX_BODY_BYTES


class _BodyTooLarge(Exception):
    pass


class BodySizeLimit:
    """ASGI middleware: 413 for HTTP bodies over `body_cap(path)`."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        cap = body_cap(str(scope.get("path") or ""))
        for name, value in scope.get("headers") or []:
            if name == b"content-length":
                try:
                    declared = int(value)
                except ValueError:
                    declared = -1
                if declared < 0 or declared > cap:
                    await _too_large(send)
                    return
        seen = 0
        started = False

        async def counted_receive() -> dict[str, Any]:
            nonlocal seen
            message = await receive()
            if message.get("type") == "http.request":
                seen += len(message.get("body") or b"")
                if seen > cap:
                    raise _BodyTooLarge()
            return message

        async def tracked_send(message: dict[str, Any]) -> None:
            nonlocal started
            if message.get("type") == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, counted_receive, tracked_send)
        except _BodyTooLarge:
            if not started:
                await _too_large(send)
        except BaseExceptionGroup as group:
            # Starlette's @app.middleware("http") reads the body in a task group, so the
            # refusal arrives wrapped in an ExceptionGroup.
            if group.subgroup(_BodyTooLarge) is None:
                raise
            if not started:
                await _too_large(send)


async def _too_large(send: Any) -> None:
    body = b'{"ok":false,"code":"body_too_large","message":""}'
    await send({"type": "http.response.start", "status": 413, "headers": [
        (b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
    ]})
    await send({"type": "http.response.body", "body": body})


# App ka page http://127.0.0.1:<port> (ya dev mein http://localhost:5173) se aata
# hai aur engine doosre port par hai, is liye browser CORS ki ijazat maangta hai.
# Asal pehra token hai; origin ki shart sirf ek aur taala hai.
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$",
    allow_methods=["GET", "POST", "PATCH"],
    allow_headers=["*"],
)


# Outermost: the size cap runs before the token check and CORS read anything.
app.add_middleware(BodySizeLimit)

# Gemini ka pul: Classic / New ka Claude Code dimagh muft Gemini key par (gemini_relay.py).
gemini_relay.install(app)


@app.get("/beta/health")
async def health():
    return {
        "ok": True,
        "version": __version__,
        "pipecat": pipecat_version,
        "configured": has_app_config(),
        "sessions": len(pipeline.active_sessions()),
    }


@app.get("/beta/status")
async def status():
    report: dict[str, Any] = {
        "ok": True,
        "configured": has_app_config(),
        "sessions": [state.public() for state in pipeline.active_sessions()],
        # Where spoken answers' time went (jarvis_voice/speed.py): medians, numbers only.
        "speed": speed.report(),
    }
    if os.environ.get("JARVIS_VOICE_AUDIT"):
        # Runtime banane wale ke liye (scripts/setup-voice-runtime.js): asli
        # baat-cheet ke dauran kaun se packages waqai load hue.
        report["modules"] = sorted({name.split(".")[0] for name in sys.modules})
    return report


@app.post("/beta/config")
async def configure(request: Request):
    """App ki settings (chabiyan, dimagh, kirdar). Sirf yaad-dasht mein; agli Connect se lagti hain."""
    try:
        payload = await request.json()
        settings = set_app_config(payload)
    except ConfigError as error:
        from jarvis_voice import live_eye

        live_eye.config_refused()   # Freefall F16: a refused Local-only config still ends a running Live session
        return refuse(400, error.code, str(error))
    except ValueError:
        return refuse(400, "bad_config", "the JSON could not be read")
    pipeline.config_received()
    # Freefall F16: a running Live session ends when the new settings no longer allow it (switch off, Local-only on).
    from jarvis_voice import live_eye

    live_eye.settings_changed(settings)
    _log_start_timing(payload.get("timing") if isinstance(payload, dict) else None)
    return {"ok": True, "missing": missing_keys(settings), "config": settings.public()}


def _log_start_timing(timing: Any) -> None:
    """App ka bheja hua "Start" ka hisaab (voice-beta-manager `start`) — sirf log ke liye, settings mein nahi."""
    if not isinstance(timing, dict):
        return

    def ms(name: str) -> str:
        value = timing.get(name)
        return f"{int(value)} ms" if isinstance(value, (int, float)) and 0 <= value < 3_600_000 else "?"

    logger.info(
        f"Start: clicked in the app {ms('since_click_ms')} ago — waited for the engine {ms('engine_wait_ms')}, "
        f"gateway {ms('gateway_ms')}"
    )


@app.post("/beta/models")
async def models(request: Request):
    """Provider par is chabi ke models — Settings ka "Check" aur model ki list."""
    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    provider = str(body.get("provider") or "") if isinstance(body, dict) else ""
    key = str(body.get("key") or "").strip() if isinstance(body, dict) else ""
    url = str(body.get("url") or "").strip() if isinstance(body, dict) else ""
    return await providers.list_models(provider, key, url)


@app.post("/beta/forget")
async def forget():
    """Chabiyan yaad-dasht se hata do (user ne Beta chhor diya)."""
    await pipeline.end_all_sessions("the app removed the config")
    clear_app_config()
    return {"ok": True}


@app.post("/beta/hangup")
async def hangup():
    await pipeline.end_all_sessions("the app ended the session")
    return {"ok": True}


@app.post("/beta/tool-result")
async def tool_result(request: Request):
    """App ne Jarvis ka koi tool chala liya: us ka natija (bridge.py)."""
    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    if not isinstance(body, dict) or not isinstance(body.get("id"), str):
        return refuse(400, "bad_request", "id is required")
    # False = us call ka intezar khatam ho chuka (waqt guzar gaya ya session band).
    return {"ok": True, "delivered": pipeline.resolve_tool(body["id"], body)}


@app.post("/beta/approve")
async def approve(request: Request):
    """The user's answer to an "Ask before irreversible actions" banner (approval.py).

    Needs the engine token (middleware) and the one-time id the engine sent only to the app.
    """
    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    if not isinstance(body, dict) or not isinstance(body.get("id"), str):
        return refuse(400, "bad_request", "id is required")
    # False = that question is no longer waiting (timed out or already answered).
    return {"ok": True, "delivered": approval.APPROVALS.resolve(body["id"], body.get("approved") is True)}


@app.post("/beta/identity")
async def identity_switch(request: Request):
    """People is on or off in the app, and whether its answers are followed or only recorded (identity_gate.py)."""
    from jarvis_voice import identity_gate

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    if not isinstance(body, dict) or not isinstance(body.get("enabled"), bool):
        return refuse(400, "bad_request", "enabled is required")
    mode = "enforce" if body.get("mode") == "enforce" else "log"
    identity_gate.GATE.set_enabled(body["enabled"], mode)
    # The stage the gate is in now, read back from it: the app retries until this matches what it sent.
    return {"ok": True, **_identity_stage(identity_gate.GATE)}


@app.post("/beta/identity/answer")
async def identity_answer(request: Request):
    """The app's answer to an "identity_ask": may the person Jarvis is dealing with do this (identity_gate.py)."""
    from jarvis_voice import identity_gate

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    if not isinstance(body, dict) or not isinstance(body.get("id"), str):
        return refuse(400, "bad_request", "id is required")
    # `reason` picks the refusal sentence; `who` (the profile id the request was judged as) is kept only
    # to tag a schedule made in that turn and never reaches the model (agent_gate.py).
    extra = {"reason": str(body.get("reason") or "")[:40], "who": str(body.get("who") or "")[:80]}
    resolve = identity_gate.GATE.resolve
    return {"ok": True, "delivered": resolve(body["id"], body.get("effect"), body.get("mode"), **_takes(resolve, extra))}


def _identity_stage(gate: Any) -> dict[str, Any]:
    """{enabled, mode} as the gate holds them (not as they were asked for)."""
    enabled = bool(getattr(gate, "on", False))
    stage = getattr(gate, "stage", None)
    try:
        mode = stage() if callable(stage) else None
    except Exception:  # noqa: BLE001
        mode = None
    if mode not in ("log", "enforce"):
        mode = "enforce" if enabled and getattr(gate, "_enforce", False) else "log"
    return {"enabled": enabled, "mode": mode if enabled else "log"}


def _takes(func: Any, extra: dict[str, Any]) -> dict[str, Any]:
    """The keyword arguments of `extra` that `func` accepts (an older gate takes id, effect and mode only)."""
    import inspect

    try:
        params = inspect.signature(func).parameters
    except (TypeError, ValueError):
        return {}
    if any(p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values()):
        return dict(extra)
    return {key: value for key, value in extra.items() if key in params}


def identity_start_stage(value: str | None = None) -> str:
    """People's rules stage the app started this engine in (JARVIS_IDENTITY_GATE: off | log | enforce).

    The gate starts in it, so an engine that the app cannot reach (or that restarted) never runs
    with the rules off while they are on in the app; the app then pushes the stage and retries until
    this engine confirms. Missing or not one of the three = off, as identity_gate.py reads it (the app
    only ever sends one of the three).
    """
    raw = os.environ.get("JARVIS_IDENTITY_GATE", "") if value is None else value
    stage = str(raw or "").strip().lower()
    return stage if stage in ("log", "enforce") else "off"


def _apply_identity_start_stage() -> None:
    """Build the gate now (it reads JARVIS_IDENTITY_GATE itself), so it is in its start stage before any
    request; a gate that does not read the variable is set from it here."""
    stage = identity_start_stage()
    try:
        from jarvis_voice import identity_gate

        gate = identity_gate.GATE
        if stage != "off" and not getattr(gate, "on", False):
            gate.set_enabled(True, stage)
        if stage != "off":
            logger.info(f"Identity: the rules start in the {_identity_stage(gate)['mode']} stage (from the app)")
    except Exception as error:  # noqa: BLE001 — the app pushes the stage again once the engine is up
        logger.warning(f"Identity: start stage not applied ({type(error).__name__})")


_apply_identity_start_stage()


@app.post("/beta/identity/speaker")
async def identity_speaker_state(request: Request):
    """People: who Jarvis is talking to on each channel, and whether their memory is open (identity_speaker.py)."""
    from jarvis_voice import identity_speaker

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    if not isinstance(body, dict) or not isinstance(body.get("on"), bool):
        return refuse(400, "bad_request", "on is required")
    return {"ok": True, **identity_speaker.set_state(body)}


@app.post("/beta/speaker")
async def speaker_switch(request: Request):
    """The app's switch for speaker prints (speaker.py): on only while People is on and recognition is allowed."""
    from jarvis_voice import speaker

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    if not isinstance(body, dict) or not isinstance(body.get("enabled"), bool):
        return refuse(400, "bad_request", "enabled is required")
    on = speaker.set_enabled(body["enabled"])
    return {"ok": True, "enabled": on, "available": speaker.available(), "model": speaker.model_name()}


# One enrolment sample: 30 s of 16 kHz 16-bit mono is 960 KB; base64 makes it a third longer.
SPEAKER_SAMPLE_MAX_B64 = 1_400_000


@app.post("/beta/speaker/embed")
async def speaker_embed(request: Request):
    """One enrolment recording in, its speaker print and sound checks out (speaker.py).

    The print goes only to the app's main process, which seals it; the sound is dropped here.
    Refused while the switch is off, so nothing is printed without the app having asked consent.
    """
    from jarvis_voice import speaker

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    if not isinstance(body, dict) or not isinstance(body.get("pcm"), str) or len(body["pcm"]) > SPEAKER_SAMPLE_MAX_B64:
        return refuse(400, "bad_request", "pcm (base64, 16-bit mono) is required")
    rate = body.get("sample_rate", speaker.SAMPLE_RATE)
    if not isinstance(rate, int) or isinstance(rate, bool) or not 8000 <= rate <= 48000:
        return refuse(400, "bad_request", "sample_rate is out of range")
    if not speaker.enabled():
        return refuse(409, "speaker_off", "speaker recognition is off or its model is not installed")
    try:
        pcm = base64.b64decode(body["pcm"], validate=True)
    except (binascii.Error, ValueError):
        return refuse(400, "bad_request", "pcm is not base64")
    return await asyncio.to_thread(speaker.embed, pcm, rate, min_speech_secs=2.0)


@app.post("/beta/cue")
async def cue(request: Request):
    """Awareness (app) ka ishara: Jarvis khud pehle bole — wohi jo Standard voice ko jata hai."""
    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    text = str(body.get("text") or "").strip() if isinstance(body, dict) else ""
    if not text:
        return refuse(400, "bad_request", "text is required")
    # False = koi baat-cheet nahi, ya dimagh is waqt kaam mein (app dobara koshish karti hai).
    return {"ok": True, "delivered": await pipeline.awareness_cue(text[:MAX_CUE_CHARS])}


@app.post("/beta/memory-note")
async def memory_note(request: Request):
    """Intelligence plan I1 (off by default in the app): what changed on the memory card this talk began with.

    The text is the user's own memory, as data: the brain reads it with their next line (app_memory.card_note).
    """
    from jarvis_voice import app_memory

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    text = str(body.get("text") or "").strip() if isinstance(body, dict) else ""
    if not text:
        return refuse(400, "bad_request", "text is required")
    # False = no conversation is running, or its brain takes no such note.
    return {"ok": True, "delivered": pipeline.memory_note(text[: app_memory.MAX_NOTE_CHARS])}


@app.post("/beta/interrupt")
async def interrupt():
    """Stop: jo kaam chal raha hai wo ruke, baat-cheet chalti rahe."""
    return {"ok": True, "stopped": await pipeline.interrupt_work()}


@app.post("/beta/stop-all")
async def stop_all_route(request: Request):
    """The app's emergency stop (electron/services/emergency-stop.js, jarvis_voice/stop_all.py).

    A body it cannot read still stops everything: a stop is never refused for its form.
    """
    from jarvis_voice import stop_all

    try:
        body = await request.json()
    except ValueError:
        body = {}
    reason = body.get("reason") if isinstance(body, dict) else ""
    return {"ok": True, **await stop_all.stop_all(reason)}


@app.post("/beta/walkthrough-stop")
async def walkthrough_stop():
    """Roamies plan R4: Esc while a "Show me how" ring shows ends the walkthrough only (walkthrough.py).

    Not the emergency stop: no job, task, question or screen run is touched, and nothing is latched.
    """
    from jarvis_voice import walkthrough

    return {"ok": True, "stopped": walkthrough.stop_all_guides("esc")}


@app.post("/beta/interpreter")
async def interpreter_mode(request: Request):
    """Live interpreter (Bangla <-> English) on / off for the running conversation (interpreter.py)."""
    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    if not isinstance(body, dict) or not isinstance(body.get("on"), bool):
        return refuse(400, "bad_request", "on: true | false")
    return await pipeline.set_interpreter(body["on"])


@app.post("/beta/live")
async def live_mode(request: Request):
    """Freefall F16 Live mode on / off for the running conversation (live_eye.py). Off always works; on is
    refused unless the app's switch and consent came with the settings, and never in Local-only mode."""
    from jarvis_voice import live_eye

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    if not isinstance(body, dict) or not isinstance(body.get("on"), bool):
        return refuse(400, "bad_request", "on: true | false")
    try:
        return await live_eye.set_live(body["on"], pipeline.active_sessions())
    except RuntimeError as error:
        return {"ok": False, "on": False, "code": str(error) or live_eye.NO_SCREEN}


@app.post("/beta/compact")
async def compact():
    """Chat box ka "Compact now": purani baat ki summary abhi (Claude Code ka official `/compact`)."""
    return {"ok": True, "started": await pipeline.compact_now()}


# Push-to-talk ki pehle se record hui awaaz (base64) ki hadd — pipeline.MAX_BUFFERED_AUDIO_BYTES se thori upar.
_MAX_TURN_AUDIO_B64 = (pipeline.MAX_BUFFERED_AUDIO_BYTES * 4) // 3 + 16
_TURN_RATES = {16000, 24000, 48000}


@app.post("/beta/turn")
async def turn(request: Request):
    """Push-to-talk (app ki Settings): user ne shortcut dabaya ("start") / chhora ("end").

    "start" ke saath `audio` ho sakti hai — baat-cheet judne se pehle boli gayi awaaz
    (PCM16 mono, `rate`), taake pehle lafz zaya na hon (pipeline.manual_turn).
    """
    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    if not isinstance(body, dict):
        return refuse(400, "bad_request", "an object is required")
    state = str(body.get("state") or "")
    if state not in ("start", "end"):
        return refuse(400, "bad_request", "state: start | end")
    audio = b""
    raw_audio = body.get("audio")
    if raw_audio:
        if not isinstance(raw_audio, str) or len(raw_audio) > _MAX_TURN_AUDIO_B64:
            return refuse(413, "audio_too_large", "the audio is too long")
        try:
            audio = base64.b64decode(raw_audio, validate=True)
        except (binascii.Error, ValueError):
            return refuse(400, "bad_audio", "the audio could not be read")
    rate = body.get("rate", 16000)
    if not isinstance(rate, int) or rate not in _TURN_RATES:
        return refuse(400, "bad_rate", "rate: 16000 | 24000 | 48000")
    # Plan F9: an optional turn id; the same id again is answered from its receipt and runs once.
    turn_id = receipts.valid_id(body.get("turn_id"))
    repeat = receipts.claim(f"turn-{state}", turn_id)
    if repeat is not None:
        return repeat
    try:
        result = {"ok": True, "delivered": await pipeline.manual_turn(state, audio if state == "start" else b"", rate)}
    except BaseException:
        receipts.release(f"turn-{state}", turn_id)
        raise
    receipts.finish(f"turn-{state}", turn_id, result)
    return result


# ── Work desk (work.py): classic lane ka likha hua kaam, wohi Claude Code dimagh, text mein ──
#
# Page likha hua kaam deta hai; app (main process) yahan
# bhejti hai. Natija stdout ki "work" khabron mein aata hai (host.emit) — jawab
# mein sirf "shuru hua / chalte kaam mein gaya".


@app.post("/work/task")
async def work_task(request: Request):
    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    # Plan F9: an optional turn id; the same id again is answered from its receipt and runs once.
    turn_id = receipts.valid_id(body.get("turn_id")) if isinstance(body, dict) else ""
    repeat = receipts.claim("work", turn_id)
    if repeat is not None:
        return repeat
    try:
        result = await work.submit(body)
    except ConfigError as error:
        receipts.release("work", turn_id)
        return refuse(400, error.code, str(error))
    except BaseException:
        receipts.release("work", turn_id)
        raise
    if not result.get("ok"):
        receipts.release("work", turn_id)
        return refuse(409, str(result.get("code") or "work_unavailable"))
    receipts.finish("work", turn_id, result)
    return result


async def _desk_of(request: Request) -> str:
    try:
        body = await request.json()
    except ValueError:
        body = {}
    return str(body.get("desk") or "") if isinstance(body, dict) else ""


@app.post("/work/stop")
async def work_stop(request: Request):
    try:
        return {"ok": True, "stopped": await work.stop(await _desk_of(request))}
    except ConfigError as error:
        return refuse(400, error.code, str(error))


@app.post("/work/status")
async def work_status(request: Request):
    try:
        return {"ok": True, **work.status(await _desk_of(request))}
    except ConfigError as error:
        return refuse(400, error.code, str(error))


# ── Background tasks (tasks/): the app's Task panel lists and steers them ──


@app.get("/usage")
async def usage_totals(days: float = 30):
    from jarvis_voice import provider_health, retry_effort, usage

    days = max(1.0, min(float(days), 366.0))
    # Plan I15: how often a line retried a failed turn, and whether it was raised (counts only).
    return {"ok": True, "usage": usage.totals(days), "health": provider_health.HEALTH.summary(), "retry_effort": retry_effort.totals(days)}


@app.post("/tasks/command")
async def tasks_command(request: Request):
    from jarvis_voice.tasks import runner as task_runner, tools as task_tools
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        body = {}
    return task_tools.app_command(task_runner.get_runner(), body)


# ── Visual Hub ka drawer (visual.py): wohi dimagh, bina tools ke, sirf likhai ──
#
# App ka Visual Hub (HTML page) yahan likhwata hai. Lafz stdout ki "visual"
# khabron mein aate hain (host.emit) — jawab mein sirf "shuru hua".


@app.post("/visual/run")
async def visual_run(request: Request):
    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    try:
        result = await visual.run(body)
    except ConfigError as error:
        return refuse(400, error.code, str(error))
    if not result.get("ok"):
        return refuse(409, str(result.get("code") or "visual_unavailable"))
    return result


@app.post("/visual/warm")
async def visual_warm(request: Request):
    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    try:
        result = await visual.warm(body)
    except ConfigError as error:
        return refuse(400, error.code, str(error))
    if not result.get("ok"):
        return refuse(409, str(result.get("code") or "visual_unavailable"))
    return result


@app.post("/visual/stop")
async def visual_stop(request: Request):
    try:
        body = await request.json()
    except ValueError:
        body = {}
    run_id = body.get("run") if isinstance(body, dict) else ""
    try:
        return {"ok": True, "stopped": await visual.stop(run_id)}
    except ConfigError as error:
        return refuse(400, error.code, str(error))


# ── Your world ka brief (world.py): wohi dimagh — yaadein parhta, web par dhoondta, brief likhta ──
#
# Qadam aur brief stdout ki "world" khabron mein (host.emit). Web search app ka
# apna hai (main process): engine "search" khabar bhejta hai, natija yahan wapas aata hai.


@app.post("/world/run")
async def world_run(request: Request):
    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    try:
        result = await world.run(body)
    except ConfigError as error:
        return refuse(400, error.code, str(error))
    if not result.get("ok"):
        return refuse(409, str(result.get("code") or "world_unavailable"))
    return result


@app.post("/world/search-result")
async def world_search_result(request: Request):
    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    try:
        return {"ok": True, "delivered": world.search_result(body)}
    except ConfigError as error:
        return refuse(400, error.code, str(error))


@app.post("/browser/result")
async def browser_result(request: Request):
    """The app's answer to a `browser` event (web-agent.js, Wave E2): wakes the waiting browse_* call."""
    from jarvis_voice import browser

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "JSON could not be read")
    try:
        return {"ok": True, "delivered": browser.deliver(body)}
    except ValueError as error:
        return refuse(400, "bad_request", str(error))


@app.post("/workspace/result")
async def workspace_result(request: Request):
    """The app's answer to a `workspace` event (Phase F: services/workspaces/engine-bridge.js): wakes the
    waiting workspace_* / browser_* (Jarvis Browser) / map_* call."""
    from jarvis_voice import workspaces

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "JSON could not be read")
    try:
        return {"ok": True, "delivered": workspaces.deliver(body)}
    except ValueError as error:
        return refuse(400, "bad_request", str(error))


@app.post("/memory/result")
async def memory_result(request: Request):
    """The app's answer to a `memory` event (memory service, work desk): wakes the waiting memory_* call."""
    from jarvis_voice import app_memory

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "JSON could not be read")
    try:
        return {"ok": True, "delivered": app_memory.deliver(body)}
    except ValueError as error:
        return refuse(400, "bad_request", str(error))


@app.post("/notes/result")
async def notes_result(request: Request):
    """The app's answer to a `notes` event (notes-folder.js, plan R19): wakes the waiting notes_search call."""
    from jarvis_voice import notes

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "JSON could not be read")
    try:
        return {"ok": True, "delivered": notes.deliver(body)}
    except ValueError as error:
        return refuse(400, "bad_request", str(error))


@app.post("/self/result")
async def self_result(request: Request):
    """The app's answer to a `self` event (electron/services/self, docs/SELF_AWARENESS_PLAN.md): wakes the
    waiting self_state / my_work call. Read-only on both sides."""
    from jarvis_voice import self_state

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "JSON could not be read")
    try:
        return {"ok": True, "delivered": self_state.deliver(body)}
    except ValueError as error:
        return refuse(400, "bad_request", str(error))


@app.post("/self/config")
async def self_config(request: Request):
    """The app's self-awareness switch, pushed while a conversation runs: off reaches an open conversation
    at once (its self tools then answer "off" and ask the app nothing). Body: {"on": bool}; anything but
    true is off. The tools and the prompt block of a new conversation follow the config it starts with."""
    from jarvis_voice import self_state

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "JSON could not be read")
    if not isinstance(body, dict):
        return refuse(400, "bad_request", "JSON object expected")
    self_state.set_active(body.get("on") is True)
    return {"ok": True, "on": self_state.active()}


@app.post("/notes/config")
async def notes_config(request: Request):
    """The app's notes setting, pushed while a conversation runs (notes-folder.js, plan R19): turning the
    feature off, removing or changing the folder, and the lock take effect at once, not at the next
    conversation. Body: {"notes": {enabled, folder, readOnly, writeFolder} | null, "owner": {"voice", "typed"} | null};
    malformed notes = off. `owner` (People on): whether the Owner is the one on each channel."""
    from jarvis_voice import notes

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "JSON could not be read")
    if not isinstance(body, dict):
        return refuse(400, "bad_request", "JSON object expected")
    notes.update(notes.parse(body.get("notes")), body.get("owner"))
    return {"ok": True, "on": notes.active()}


@app.post("/chrome/result")
async def chrome_result(request: Request):
    """The app's answer to a `chrome` event (chrome-control.js, B9): wakes the waiting chrome_* call."""
    from jarvis_voice import chrome

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "JSON could not be read")
    try:
        return {"ok": True, "delivered": chrome.deliver(body)}
    except ValueError as error:
        return refuse(400, "bad_request", str(error))


@app.post("/board/result")
async def board_result(request: Request):
    """The app's answer to a `board` event (the serial service, docs/ARDUINO_SENSORS_PLAN.md A3): wakes the waiting board_* call."""
    from jarvis_voice import boards

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "JSON could not be read")
    try:
        return {"ok": True, "delivered": boards.deliver(body)}
    except ValueError as error:
        return refuse(400, "bad_request", str(error))


@app.post("/connector/result")
async def connector_result(request: Request):
    """The app's answer to a `connector` event (user-added MCP connectors, B1): wakes the waiting call."""
    from jarvis_voice import connectors

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "JSON could not be read")
    try:
        return {"ok": True, "delivered": connectors.deliver(body)}
    except ValueError as error:
        return refuse(400, "bad_request", str(error))


@app.post("/world/stop")
async def world_stop(request: Request):
    try:
        body = await request.json()
    except ValueError:
        body = {}
    run_id = body.get("run") if isinstance(body, dict) else ""
    try:
        return {"ok": True, "stopped": await world.stop(run_id)}
    except ConfigError as error:
        return refuse(400, error.code, str(error))


# ── Jarvis ki Ruh (soul.py): awareness ka dimagh — yaadash parhti / likhti, phir faisla ──
#
# Qadam aur jawab stdout ki "soul" khabron mein (host.emit).


@app.post("/soul/think")
async def soul_think(request: Request):
    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    try:
        result = await soul.think(body)
    except ConfigError as error:
        return refuse(400, error.code, str(error))
    if not result.get("ok"):
        return refuse(409, str(result.get("code") or "soul_unavailable"))
    return result


@app.post("/soul/stop")
async def soul_stop(request: Request):
    try:
        body = await request.json()
    except ValueError:
        body = {}
    run_id = body.get("run") if isinstance(body, dict) else ""
    try:
        return {"ok": True, "stopped": await soul.stop(run_id)}
    except ConfigError as error:
        return refuse(400, error.code, str(error))


# ── Meeting notes (meeting.py): one piece of a meeting the user chose to record, written down ──


@app.post("/meeting/transcribe")
async def meeting_transcribe(request: Request):
    from jarvis_voice import meeting

    try:
        body = await request.json()
    except ValueError:
        return refuse(400, "bad_request", "the JSON could not be read")
    try:
        result = await meeting.transcribe(body)
    except ConfigError as error:
        return refuse(400, error.code, str(error))
    if not result.get("ok"):
        return refuse(409, str(result.get("code") or "meeting_unavailable"))
    return result


@app.post("/api/offer")
async def offer(request: Request, background_tasks: BackgroundTasks):
    """WebRTC ka offer (Pipecat SmallWebRTC ka apna tareeqa). Naya connection = nayi session."""
    try:
        webrtc_request = SmallWebRTCRequest.from_dict(await request.json())
    except (TypeError, ValueError):
        return refuse(400, "bad_offer", "the offer could not be read")

    if not webrtc_request.pc_id:
        # Naya connection: session shuru hone se pehle hi bata do ke kya kam hai,
        # taake app saaf paigham dikha sake (khamosh connection nahi).
        try:
            settings = load_settings()
        except ConfigError as error:
            return refuse(409, error.code, str(error))
        missing = missing_keys(settings)
        if missing:
            return refuse(409, "key_missing", "a key is missing", missing=missing)
        await pipeline.end_all_sessions("a new session is starting")

    async def on_connection(connection: SmallWebRTCConnection) -> None:
        background_tasks.add_task(pipeline.run_session, connection)

    return await handler.handle_web_request(request=webrtc_request, webrtc_connection_callback=on_connection)


@app.patch("/api/offer")
async def ice_candidates(request: Request):
    try:
        body = await request.json()
        patch = SmallWebRTCPatchRequest(
            pc_id=body["pc_id"],
            candidates=[IceCandidate(**candidate) for candidate in body.get("candidates", [])],
        )
    except (KeyError, TypeError, ValueError):
        return refuse(400, "bad_candidates", "the ICE candidates could not be read")
    await handler.handle_patch_request(patch)
    return {"status": "success"}


if __name__ == "__main__":
    if not TOKEN:
        emit("fatal", code="no_token", message="JARVIS_VOICE_TOKEN not found")
        raise SystemExit(2)

    # Socket khud kholte hain: port 0 = system khali port deta hai, aur wohi
    # socket uvicorn ko jata hai — "port dekha, phir kisi aur ne le liya" ka mauqa nahi.
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        listener.bind(("127.0.0.1", int(os.environ.get("JARVIS_VOICE_PORT", "0") or 0)))
    except OSError as error:
        emit("fatal", code="port_busy", message=str(error))
        raise SystemExit(3) from error
    # Listen now: "ready" is sent during start-up, before uvicorn serves. A bound socket that is
    # not listening refuses connections, so the app's first request could fail ("fetch failed").
    # A listening socket queues them until uvicorn accepts.
    listener.listen(128)
    PORT = listener.getsockname()[1]
    gemini_relay.set_port(PORT)
    # People (voice-13): no command may call the engine's own port (safety.py).
    from jarvis_voice import safety as _safety

    _safety.set_engine_port(PORT)

    uvicorn.Server(uvicorn.Config(app, log_level="warning", access_log=False)).run(sockets=[listener])
