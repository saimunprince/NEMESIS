"""Written from docs/cleanroom/engine-b.md (clean-room, 24 Dec 2026).

Visual Hub "drawer". The app writes the designer prompt; this module only carries it out, producing
either an HTML page (kind "page") or a meeting summary (kind "meeting"). It goes over whatever brain
route the user has picked (Jarvis Cloud, a personal Claude or OpenRouter key, a Gemini key behind the
local relay) and uses the Claude Agent SDK with an empty tool list. Text reaches the app as `visual`
events on stdout.

Each request starts with a fresh brain. Once a page is finished, a spare brain for that same route is
opened quietly, so the following visual does not wait for a cold start.

What is logged: run id, kind, status, failure code, timings, token counts. Prompt and page never are.
"""

from __future__ import annotations

import asyncio
import copy
import dataclasses
import hashlib
import os
import re
import time
from typing import Any, Optional

import claude_agent_sdk
from loguru import logger

from jarvis_voice import bg_gate, brain_ladder, host
from jarvis_voice import config as _cfg
from jarvis_voice.config import ConfigError

KINDS = frozenset({"page", "meeting"})
PURPOSE = "visual"
MAX_SYSTEM_CHARS = 20_000      # passed on the CLI command line, which Windows caps near 32k
MAX_PROMPT_CHARS = 160_000     # sent on stdin; longer prompts are cut
MAX_OUTPUT_TOKENS = {"page": 16_000, "meeting": 4_000}
RUN_TIMEOUT_SECS = 200.0
MAX_RUNS = 2
DELTA_FLUSH_SECS = 0.05
SPARE_IDLE_SECS = 180

_WATCH_EVERY = 30
_DISCONNECT_LIMIT = 5.0
_INTERRUPT_LIMIT = 3.0
_DETAIL_MAX = 300
_ERROR_MAX = 40
_CLI_LOG_MAX = 400
_VALID_RUN = re.compile(r"[A-Za-z0-9_-]{1,64}")
_NO_TOOLS = "The Visual Hub drawer has no tools. Write the visual as text only."

# ── failure codes ───────────────────────────────────────────────────────────

# Groups are tried top to bottom and the first group with a matching phrase decides.
_PHRASES: tuple[tuple[str, frozenset], ...] = (
    ("blocked", frozenset({"plan_unavailable", "monthly_limit", "402", "daily_limit", "insufficient_balance",
                           "usage limit", "plan_limit", "jarvis_rate_limit"})),
    ("auth", frozenset({"permission_denied", "authentication", "401", "invalid_token",
                        "api key not valid", "invalid x-api-key"})),
    ("no_credit", frozenset({"billing", "credit balance"})),
    ("rate_limit", frozenset({"quota", "rate limit", "429", "resource_exhausted", "rate_limit"})),
)
_SDK_ERROR_CODE = {"billing_error": "no_credit", "authentication_failed": "auth", "rate_limit": "rate_limit"}


def classify(text: Any, assistant_error: Any = "") -> str:
    """Turn error text (and, failing that, the SDK's error name) into a short code for the app."""
    haystack = str(text or "").lower()
    for code, phrases in _PHRASES:
        if any(p in haystack for p in phrases):
            return code
    return _SDK_ERROR_CODE.get(str(assistant_error or ""), "upstream")


def route_missing(settings: Any) -> str:
    """Empty when this route can write a visual; otherwise the reason code. Tools are not needed."""
    if settings.is_cloud:
        return "cloud_no_agent" if settings.cloud.brain_provider != "anthropic" else ""
    main = settings.brain
    if not _cfg.agent_capable(main):
        return "brain_not_claude"
    if _cfg.brain_access(main, settings.keys):
        return ""
    return main.provider + "_key_missing"


def summary_brain(settings: Any) -> Any:
    """Plan I10: a local brain for meeting summaries, or None when none applies."""
    if getattr(settings, "is_cloud", False) or getattr(settings, "summary_local", False) is not True:
        return None
    ranked = brain_ladder.route("summary", settings) or []
    if not ranked:
        return None
    first = ranked[0]
    same_as_main = first is settings.brain or first == settings.brain
    if same_as_main or not brain_ladder.is_local(first):
        return None
    return dataclasses.replace(first, thinking="low")


def _may_follow(settings: Any, main: Any) -> bool:
    """Should the main brain take over when the local summary brain fails? Never send a transcript
    to a cloud brain in local-only mode."""
    if getattr(settings, "local_only", False) is True:
        return brain_ladder.is_local(main)
    return True


def visual_workspace() -> str:
    path = os.path.join(_cfg.agent_home(), "visual")
    os.makedirs(path, exist_ok=True)
    return path


def options_for(settings: Any, kind: str, system: str) -> Any:
    """SDK options for one drawer brain: no tools, one turn, no settings, nothing saved."""
    from jarvis_voice import pipeline

    async def deny_every_tool(name: str, _input: Any, _ctx: Any) -> Any:
        logger.warning(f"Visual Hub: {name} was asked for and refused (no tools here)")
        return claude_agent_sdk.PermissionResultDeny(message=_NO_TOOLS)

    def log_cli(line: str) -> None:
        logger.debug("Visual Hub CLI: " + str(line)[:_CLI_LOG_MAX])

    model = settings.brain.model
    environment = dict(pipeline.agent_env(settings, _cfg.agent_home()))
    environment["CLAUDE_CODE_MAX_OUTPUT_TOKENS"] = str(MAX_OUTPUT_TOKENS.get(kind, 16_000))
    optional: dict[str, Any] = {}
    think = _cfg.agent_thinking(model, "low")
    if think is not None:
        optional["thinking"] = think
    return claude_agent_sdk.ClaudeAgentOptions(
        tools=[],
        max_turns=1,
        setting_sources=[],
        can_use_tool=deny_every_tool,
        extra_args={"no-session-persistence": None},
        model=model,
        effort="low",
        system_prompt={"type": "custom", "prompt": system, "snapshot": False},
        cwd=visual_workspace(),
        env=environment,
        stderr=log_cli,
        include_partial_messages=True,
        **optional,
    )


# ── reading a request ───────────────────────────────────────────────────────


@dataclasses.dataclass
class _Request:
    run: str
    kind: str
    system: str
    prompt: str
    settings: Any


def _refuse_request(why: str) -> ConfigError:
    return ConfigError("bad_request", why)


def _stripped(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _run_name(value: Any) -> str:
    name = _stripped(value)
    if _VALID_RUN.fullmatch(name) is None:
        raise _refuse_request("run: a short name is required (letters, digits, - _)")
    return name


def _read(payload: Any, *, with_run: bool) -> _Request:
    if not isinstance(payload, dict):
        raise _refuse_request("a JSON object is required")
    run_id = _run_name(payload.get("run")) if with_run else ""
    kind = payload.get("kind")
    if kind not in KINDS:
        raise _refuse_request("kind: meeting | page")
    system = _stripped(payload.get("system"))
    if not (0 < len(system) <= MAX_SYSTEM_CHARS):
        raise _refuse_request("system: 1–20000 characters")
    settings = _cfg.work_settings(payload.get("config"))
    settings.brain.thinking = "low"
    if settings.is_cloud:
        settings.cloud.purpose = PURPOSE
    prompt = ""
    if with_run:
        prompt = _stripped(payload.get("prompt"))
        if prompt == "":
            raise _refuse_request("prompt is required")
        prompt = prompt[:MAX_PROMPT_CHARS]
    return _Request(run=run_id, kind=kind, system=system, prompt=prompt, settings=settings)


def _with_brain(settings: Any, brain: Any) -> Any:
    """A shallow copy of `settings` that uses another brain."""
    swapped = copy.copy(settings)
    swapped.brain = brain
    return swapped


# ── the spare (warm) brain ──────────────────────────────────────────────────


@dataclasses.dataclass
class _Spare:
    key: tuple
    client: Any
    opening: "asyncio.Task[bool]"
    born: float = dataclasses.field(default_factory=time.monotonic)


_spare: Optional[_Spare] = None
_spare_timer: "Optional[asyncio.Task[None]]" = None


def _route_key(settings: Any, kind: str, system: str) -> tuple:
    """Everything that decides whether a warm brain fits a new request (memory only)."""
    cloud = settings.cloud
    fingerprint = hashlib.sha256(system.encode("utf-8")).hexdigest()[:16]
    access = "" if settings.is_cloud else _cfg.brain_access(settings.brain, settings.keys)
    cloud_bits = tuple(getattr(cloud, attr, "") for attr in ("url", "token", "brain_model"))
    return (kind, fingerprint, settings.mode, settings.brain.provider, settings.brain.model, access) + cloud_bits


async def _close(client: Any) -> None:
    if client is None:
        return
    try:
        await asyncio.wait_for(client.disconnect(), _DISCONNECT_LIMIT)
    except asyncio.CancelledError:
        raise
    except BaseException as problem:  # noqa: BLE001 — best effort
        logger.debug(f"Visual Hub: disconnect was not clean ({type(problem).__name__})")


async def _open(client: Any) -> bool:
    try:
        await client.connect()
    except Exception as problem:  # noqa: BLE001
        logger.warning(f"Visual Hub: spare brain failed to connect ({type(problem).__name__})")
        return False
    return True


def _drop_spare() -> Optional[_Spare]:
    global _spare
    taken = _spare
    _spare = None
    return taken


async def _discard(spare: Optional[_Spare]) -> None:
    if spare is None:
        return
    opening = spare.opening
    if not opening.done():
        opening.cancel()
    try:
        await opening
    except BaseException:  # noqa: BLE001 — cancelled or failed, either way nothing to keep
        pass
    await _close(spare.client)


async def _take_client(key: tuple, options: Any) -> tuple[Any, bool]:
    """A connected client for this route plus whether it came warm."""
    spare = _drop_spare()
    if spare is not None and spare.key != key:
        await _discard(spare)
    elif spare is not None:
        if await spare.opening:
            return spare.client, True
        await _close(spare.client)       # the spare never came up: start a new one below
    fresh = claude_agent_sdk.ClaudeSDKClient(options)
    await fresh.connect()
    return fresh, False


async def _idle_watch() -> None:
    global _spare_timer
    try:
        while _spare is not None:
            await asyncio.sleep(_WATCH_EVERY)
            current = _spare
            if current is None or time.monotonic() - current.born < SPARE_IDLE_SECS:
                continue
            _drop_spare()
            logger.info("Visual Hub: closed a spare brain nobody used")
            await _discard(current)
    finally:
        if _spare_timer is asyncio.current_task():
            _spare_timer = None


def _warm_next(settings: Any, kind: str, system: str) -> None:
    global _spare, _spare_timer
    if _spare is not None:
        return
    client = claude_agent_sdk.ClaudeSDKClient(options_for(settings, kind, system))
    opening = asyncio.create_task(_open(client))
    _spare = _Spare(key=_route_key(settings, kind, system), client=client, opening=opening)
    if _spare_timer is None or _spare_timer.done():
        _spare_timer = asyncio.create_task(_idle_watch())


async def warm(payload: Any) -> dict:
    req = _read(payload, with_run=False)
    code = route_missing(req.settings)
    if code:
        return {"ok": False, "code": code}
    _warm_next(req.settings, req.kind, req.system)
    return {"ok": True}


# ── one visual ──────────────────────────────────────────────────────────────


@dataclasses.dataclass
class _Run:
    run: str
    kind: str
    task: "Optional[asyncio.Task[None]]" = None
    client: Any = None
    stopped: bool = False


_runs: dict[str, _Run] = {}


@dataclasses.dataclass
class _Outcome:
    status: str = "done"
    error: str = ""
    detail: str = ""
    truncated: bool = False
    output_tokens: int = 0
    first_ms: int = 0
    wrote: bool = False
    result: Any = None

    def fail(self, code: str, detail: str = "") -> None:
        self.status, self.error, self.detail = "failed", code, detail[:_DETAIL_MAX]

    def mark_stopped(self) -> None:
        self.status, self.error, self.detail = "stopped", "", ""


def _emit(run_id: str, kind: str, **fields: Any) -> None:
    host.emit("visual", run=run_id, kind=kind, **fields)


class _Deltas:
    """Collects text and hands it to the app no more often than every DELTA_FLUSH_SECS."""

    def __init__(self, run_id: str, t0: float) -> None:
        self._run = run_id
        self._t0 = t0
        self._buffer: list[str] = []
        self._last_send = 0.0
        self.from_stream = False     # true once a streamed text delta arrived

    def push(self, text: str, outcome: _Outcome) -> None:
        if not text:
            return
        if not outcome.wrote:
            outcome.wrote = True
            if self.from_stream:  # a whole message at once has no "first text" moment (stays 0)
                outcome.first_ms = int(1000 * (time.monotonic() - self._t0))
        self._buffer.append(text)
        if time.monotonic() - self._last_send >= DELTA_FLUSH_SECS:
            self.send()

    def send(self) -> None:
        if self._buffer:
            _emit(self._run, "delta", text="".join(self._buffer))
            self._buffer.clear()
        self._last_send = time.monotonic()


def _blocks_text(message: Any) -> str:
    pieces = []
    for block in getattr(message, "content", None) or []:
        text = getattr(block, "text", None)
        if isinstance(text, str):
            pieces.append(text)
    return "".join(pieces)


def _on_stream_event(event: dict, deltas: _Deltas, outcome: _Outcome) -> None:
    what = event.get("type")
    body = event.get("delta") or {}
    if what == "content_block_delta" and body.get("type") == "text_delta":
        deltas.from_stream = True
        deltas.push(str(body.get("text") or ""), outcome)
    elif what == "message_delta":
        outcome.truncated = body.get("stop_reason") == "max_tokens"
        count = (event.get("usage") or {}).get("output_tokens")
        if isinstance(count, int) and count:
            outcome.output_tokens = count


def _on_assistant(message: Any, deltas: _Deltas, outcome: _Outcome) -> None:
    text = _blocks_text(message)
    failure = getattr(message, "error", None)
    if failure:
        outcome.fail(classify(text, failure), text)
    elif not deltas.from_stream:
        deltas.push(text, outcome)


def _on_result(message: Any, outcome: _Outcome) -> None:
    outcome.result = message
    spent = getattr(message, "usage", None)
    if isinstance(spent, dict) and isinstance(spent.get("output_tokens"), int):
        outcome.output_tokens = spent["output_tokens"]
    if outcome.status != "failed" and getattr(message, "is_error", False):
        listed = [str(item) for item in (getattr(message, "errors", None) or [])]
        reason = "; ".join(listed) or str(message.result or "")
        outcome.fail(classify(reason), reason)


async def _read_answer(client: Any, prompt: str, deltas: _Deltas, outcome: _Outcome) -> None:
    sdk = claude_agent_sdk
    await client.query(prompt)
    async for message in client.receive_response():
        if isinstance(message, sdk.StreamEvent):
            _on_stream_event(message.event or {}, deltas, outcome)
        elif isinstance(message, sdk.AssistantMessage):
            _on_assistant(message, deltas, outcome)
        elif isinstance(message, sdk.ResultMessage):
            _on_result(message, outcome)


def _record_usage(settings: Any, result: Any, kind: str, ok: bool) -> None:
    from jarvis_voice import usage

    if settings.is_cloud:
        provider, model = _cfg.CLOUD_PROVIDER, str(getattr(settings.cloud, "brain_model", "") or "")
    else:
        provider, model = settings.brain.provider, settings.brain.model
    usage.record_result(provider, model, result, kind="summary" if kind == "meeting" else "visual", ok=ok)


class _Job:
    """The driver state for one visual: which brain is writing, what it said, how it ended."""

    def __init__(self, entry: _Run, request: _Request, local: Any) -> None:
        self.entry = entry
        self.request = request
        self.local = local
        self.main = request.settings
        self.settings = _with_brain(self.main, local) if local is not None else self.main
        self.t0 = time.monotonic()
        self.deltas = _Deltas(request.run, self.t0)
        self.outcome = _Outcome()
        self.client: Any = None
        self.warm = False
        self.announced = False

    async def attempt(self, label: str) -> None:
        """Let the current brain write. Fills the outcome; only a stop escapes as CancelledError."""
        req = self.request
        try:
            client, warm = await _take_client(_route_key(self.settings, req.kind, req.system),
                                              options_for(self.settings, req.kind, req.system))
        except asyncio.CancelledError:
            raise
        except Exception as problem:  # noqa: BLE001 — no client: the brain never started
            logger.warning(f"Visual[{req.run}]: {label} did not start ({type(problem).__name__})")
            self.outcome.fail("engine_failed")
            return
        self.client = self.entry.client = client
        self.warm = warm
        if not self.announced:
            self.announced = True
            _emit(req.run, "started", warm=warm)
        try:
            await asyncio.wait_for(_read_answer(client, req.prompt, self.deltas, self.outcome), RUN_TIMEOUT_SECS)
        except asyncio.TimeoutError:
            self.outcome.fail("timeout")
        except asyncio.CancelledError:
            raise
        except Exception as problem:  # noqa: BLE001
            said = f"{type(problem).__name__}: {problem}"
            self.outcome.fail(classify(said), said)
        if self.outcome.status == "done" and not self.outcome.wrote:
            self.outcome.fail("empty")

    def _local_label(self) -> str:
        return brain_ladder.rung_label(self.local.provider, self.local.model)

    async def hand_over(self) -> None:
        """Plan I10: the local brain failed before writing; the main brain gets the same request."""
        brain_ladder.observe(self._local_label(), False, kind=self.outcome.error or "other")
        if self.outcome.result is not None:
            await asyncio.to_thread(_record_usage, self.settings, self.outcome.result, self.request.kind, False)
        await _close(self.client)
        self.client = self.entry.client = None
        run_id = self.request.run
        # The local job ends here; the main brain is a separate job for bg_gate (finish() ends it).
        bg_gate.job_ended(PURPOSE, run_id)
        self.settings, self.local = self.main, None
        self.outcome = _Outcome()
        code = route_missing(self.settings)
        if code:
            self.outcome.fail(code)
            return
        bg_gate.job_started(PURPOSE, run_id, self.settings, lambda: stop(run_id))
        await self.attempt("the main brain")

    async def finish(self) -> None:
        req, result = self.request, self.outcome
        if self.entry.stopped:
            result.mark_stopped()
        if _runs.get(req.run) is self.entry:
            del _runs[req.run]
        bg_gate.job_ended(PURPOSE, req.run)
        ok = result.status == "done"
        if self.local is not None:
            brain_ladder.observe(self._local_label(), ok, kind="" if ok else (result.error or "other"))
        if result.result is not None:
            try:
                await asyncio.shield(asyncio.to_thread(_record_usage, self.settings, result.result, req.kind, ok))
            except BaseException:  # noqa: BLE001 — bookkeeping must not cost the answer
                pass
        elapsed = int(1000 * (time.monotonic() - self.t0))
        logger.info(f"Visual[{req.run}] {req.kind}: {result.status} {result.error or ''} ({elapsed} ms, "
                    f"first text {result.first_ms} ms, {result.output_tokens} tokens, warm={self.warm})")
        _emit(req.run, "done", status=result.status, error=result.error[:_ERROR_MAX],
              detail=result.detail[:_DETAIL_MAX], truncated=result.truncated,
              output_tokens=result.output_tokens, ms=elapsed, first_ms=result.first_ms, warm=self.warm)
        await _close(self.client)
        if ok and req.kind == "page":
            try:
                _warm_next(self.main, req.kind, req.system)
            except Exception as problem:  # noqa: BLE001
                logger.debug(f"Visual Hub: skipped warming a spare ({type(problem).__name__})")


async def _drive(entry: _Run, request: _Request, local: Any, follow: bool) -> None:
    job = _Job(entry, request, local)
    try:
        await job.attempt("the brain")
        if job.local is not None and follow and job.outcome.status == "failed" and not job.outcome.wrote:
            await job.hand_over()
        job.deltas.send()
    except asyncio.CancelledError:
        job.outcome.mark_stopped()     # a stop: nothing more is flushed
    finally:
        await job.finish()


async def run(payload: Any) -> dict:
    req = _read(payload, with_run=True)
    local: Any = None
    follow = False
    if req.kind == "meeting":
        candidate = summary_brain(req.settings)
        # The local brain is skipped while the user's own turn is holding it.
        if candidate is not None and not bg_gate.refuse(PURPOSE, _with_brain(req.settings, candidate), asked=True):
            local = candidate
            follow = _may_follow(req.settings, req.settings.brain)
    chosen = _with_brain(req.settings, local) if local is not None else req.settings
    code = route_missing(chosen)
    if code:
        return {"ok": False, "code": code}
    if req.run in _runs:
        return {"ok": False, "code": "duplicate"}
    code = bg_gate.refuse(PURPOSE, chosen, asked=True)
    if code:
        return {"ok": False, "code": code}
    live = [e for e in _runs.values() if not e.stopped]
    while len(live) >= MAX_RUNS:
        await stop(live[0].run)
        live = [e for e in _runs.values() if not e.stopped]
    entry = _Run(run=req.run, kind=req.kind)
    _runs[req.run] = entry
    entry.task = asyncio.create_task(_drive(entry, req, local, follow), name=f"jarvis-visual-{req.run}")
    bg_gate.job_started(PURPOSE, req.run, chosen, lambda: stop(req.run))
    return {"ok": True, "run": req.run}


async def stop(run_id: Any) -> bool:
    name = _run_name(run_id)
    entry = _runs.get(name)
    if entry is None:
        return False
    entry.stopped = True
    # A stopped visual is no longer listed, even while its driver is still winding down.
    del _runs[name]
    if entry.client is not None:
        try:
            await asyncio.wait_for(entry.client.interrupt(), _INTERRUPT_LIMIT)
        except Exception as problem:  # noqa: BLE001
            logger.debug(f"Visual[{name}]: interrupt not accepted ({type(problem).__name__})")
    task = entry.task
    if task is not None and not task.done():
        # One loop step later, so the driver still runs its cleanup and sends `done`.
        asyncio.get_running_loop().call_soon(task.cancel)
    return True


def status() -> dict:
    return {"runs": [{"run": e.run, "kind": e.kind} for e in _runs.values()], "warm": _spare is not None}


async def close_all() -> None:
    global _spare_timer
    pending = [e.task for e in _runs.values() if e.task is not None]
    for name in list(_runs):
        await stop(name)
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)
    await _discard(_drop_spare())
    timer, _spare_timer = _spare_timer, None
    if timer is not None and not timer.done():
        timer.cancel()
