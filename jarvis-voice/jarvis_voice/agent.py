"""Written from docs/cleanroom/engine-b.md (clean-room, 24 Dec 2026).

The working brain of both assistants. One `AgentBrain` serves one voice conversation
(`voice=True`) or one work-desk task (`voice=False`, work.py). It drives the Claude Code CLI
through the Claude Agent SDK: it builds the process options, hands it the user's lines, turns the
SDK's messages into events for one listener, and puts every tool call through the engine's gate
(`_review`) before it may run.

The class is assembled from mixins kept in sibling files (agent_app_tools, agent_gate,
agent_stream, agent_typed, agent_voice, agent_runs, agent_effort). This file holds the core: the
life cycle, the turn, the watchdogs, lean mode, the fallback ladder and the safety review. Names
that moved to agent_words / agent_compact / agent_config / agent_labels / agent_sdk stay reachable
as `agent.<name>` (the re-export block below).

Names tests replace (`ClaudeSDKClient`, `audit`, `create_sdk_mcp_server`, the timing constants) are
always read from this module when they are used, never bound at import.
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import os
import sys
import threading
import time
import types
import uuid
from typing import Any

from loguru import logger

# Gates, the fallback ladder and the cost meter (tests patch these through `agent.`).
from jarvis_voice import approval, brain_ladder, hostos, safety, taint, usage
# Memory, learning and honesty.
from jarvis_voice import app_memory, honesty, lean, lessons, procedures, promises, research
# Turn helpers.
from jarvis_voice import hold_line, host, pin_mask, pseudo_calls, schedules, script_guard, undo, unheard
# Sibling files that hold code once kept here; their names stay reachable as agent.<name>.
from jarvis_voice import agent_compact, agent_config, agent_labels, agent_sdk, agent_words
from jarvis_voice.agent_app_tools import AppToolsMixin
from jarvis_voice.agent_effort import EffortMixin
from jarvis_voice.agent_gate import ToolGateMixin
from jarvis_voice.agent_runs import RunsMixin
from jarvis_voice.agent_stream import StreamMixin
from jarvis_voice.agent_typed import TypedMemoryMixin
from jarvis_voice.agent_voice import VoiceMixin
from jarvis_voice.audit import audit
from jarvis_voice.config import is_opening_cue
from jarvis_voice.floor import SpeakTagScrubber, open_reply, settle_reply  # noqa: F401 — re-exported
from jarvis_voice.notes import SERVER as NOTES_SERVER  # noqa: F401 — re-exported
from jarvis_voice.screen import PREFIX as SCREEN_PREFIX, SERVER as SCREEN_SERVER, ScreenTools, label_for  # noqa: F401


def _adopt(module: types.ModuleType) -> None:
    """Copy a sibling's names into this module, never over a name defined here, and no modules.
    Words, compact, config, labels and the SDK classes are used below by their bare names."""
    here = globals()
    for key, value in vars(module).items():
        if key.startswith("__") or key in here or isinstance(value, types.ModuleType):
            continue
        here[key] = value


for _sibling in (agent_sdk, agent_config, agent_words, agent_compact, agent_labels):
    _adopt(_sibling)
del _sibling

_this = sys.modules[__name__]

# ── Timings (read through the module at use time: tests shorten them) ────────
COMPACT_HOLD_MAX_SECS = 300.0   # a stop asked during a compact waits at most this long for its end
DROP_FAILSAFE_SECS = 12.0       # after a stop, output of the stopped turn is dropped at most this long
INTERRUPT_WAIT_SECS = 5.0       # emergency-stop.js counts on this bound for the CLI to stop
NO_OUTPUT_SECS = 90.0           # nothing at all from the CLI this long after a line = no answer
GIVE_UP_WAIT_SECS = 8.0         # how long a give-up waits for the stuck CLI to stop
CUE_READY_WAIT_SECS = 15.0      # a cue waits this long for the process to be ready
SEND_RETRY_SECS = 0.5           # a failed send is tried once more after this rest
HOLD_LINE_SECS = 4.0            # silent this long after their line = one short hold line
HOLD_LINE_GAP_SECS = 25.0       # never two hold lines closer than this
PROGRESS_SECS = 20.0            # silent work this long = a progress line
PROGRESS_MAX = 2                # progress lines per turn
STALL_SECS = 120.0              # no sign of life this long = the turn is given up
TURN_TICK_SECS = 1.0            # how often the turn watch looks

REREAD_NOTE = (
    "(Engine note: the model server could not read your last reply, so nothing of it reached them. "
    "Answer this again. Call tools only through the tool interface, never by writing tool-call markup "
    "or XML as text.)"
)

TALKED_OVER_NOTE = "[They were speaking over you, so they did not hear your last line.]"

_DENY_TAIL = (
    "Jarvis never does this from a voice request. Tell them plainly that you will not do it and why; "
    "offer a safer way if there is one."
)
_PERSONA_TAIL = (
    "Do not try another way around this. Tell the user plainly what you could not do, and that they can "
    "change what this character may do in its settings."
)
_CONNECTOR_PREFIXES = ("mcp__ext_", "mcp__extl_")
# The app tool that takes one picture of the screen for the brain (src/renderer/services/tools/screenshot.ts).
_LOOK_TOOL = "mcp__jarvis__take_screenshot"
_STDERR_CHARS = 400


def _refused(reason: str) -> str:
    return f"REFUSED: {reason}. {_DENY_TAIL}"


def _call_field(args: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        value = args.get(key)
        if value:
            return value
    return None


def _life_flag(life: Any, name: str) -> bool:
    value = getattr(life, name, False)
    try:
        return bool(value() if callable(value) else value)
    except Exception:  # a broken record never stops the brain
        return False


def _aborted(message: Any) -> bool:
    return str(getattr(message, "terminal_reason", "") or "").startswith("aborted")


def _error_text(message: Any) -> str:
    found = getattr(message, "errors", None) or []
    if isinstance(found, (list, tuple)):
        text = "; ".join(str(item) for item in found if item)
    else:
        text = str(found)
    if not text:
        text = str(getattr(message, "result", "") or getattr(message, "subtype", "") or "")
    return text


# Per-brain state with a plain starting value, by that value (names without their leading "_").
# Mutable ones ([] / {} / set()) get a new container per brain.
# A list of pairs, not a dict: False, 0 and 0.0 are equal keys.
_STARTING_STATE = (
    (False, """
    awaiting cli_missing closed compact_failed compacting cue_turn cut effort_held engine_spoke
    error_told giving_up held_attach hold_said hush_rest interrupted lean_claimed
    lean_forget_ran lean_shrink lean_told may_continue memory_saved message_done message_thought
    moved notice_due nudged quiet_turn recall_retried reply_open reread retry_turn settled spoke
    stop_after_compact summarized talk_recorded tool_tried turn_output unheard used_tools user_pending
    user_speaking working
"""),
    (None, """
    client current_tool echo echo_cache effort effort_saved effort_settling held held_prefetch
    held_words hold_timer ident_fired ident_next ident_turn pending_block point_task proc_log
    reader recall_rephraser retry_check rotating run speak_first_seq speaker_told turn_watch
    typed_recall watchdog
"""),
    ("", """
    cid gate_buf give_up last_query last_tool lost spoken_tail stop_reason turn_line typed_line
"""),
    (0, """
    ctx_call ctx_used deciding job_steps lean_spent message_seq progress_said turn_spoken
    user_lines
"""),
    (0.0, """
    compact_since drop_until first_line_at last_hold last_life last_line_at last_said
"""),
)
_STARTING_CONTAINERS = {
    list: """
    fetched_dirs handed_back lean_news lean_reply memory_notes message_tools rung_failures taint
""",
    dict: """
    active_skills checks claim_calls claim_tools jobs receipts tool_started tools
""",
    set: """
    background_calls lessons_shown
""",
}


def _lay_out(brain: Any) -> None:
    for value, listed in _STARTING_STATE:
        for name in listed.split():
            setattr(brain, "_" + name, value)
    for make, listed in _STARTING_CONTAINERS.items():
        for name in listed.split():
            setattr(brain, "_" + name, make())


class AgentBrain(AppToolsMixin, ToolGateMixin, StreamMixin, TypedMemoryMixin, VoiceMixin, RunsMixin, EffortMixin):
    """One conversation's (or one work task's) brain."""

    # Inert fallbacks for brains a test builds with __new__ (only some fields set). A real brain
    # sets every one of these in __init__; nothing here is ever changed in place.
    _scripts = script_guard.ScriptGuard((), enabled=False)
    _nothing_heard = unheard.UnheardGuard(enabled=False)
    _working = False
    _closed = False
    _lost = ""
    _cli_missing = False
    _unheard = False
    _cue_turn = False
    _quiet_turn = False
    _awaiting = False
    _held_attach = False
    _interrupted = False
    _stale_results = 0  # ends of stopped turns still to come that a newer line must not take for its own (`_on_result`)
    _echo = None
    _gate_buf = ""
    _pending_block = None
    _held_words = None
    _turn_token = ""   # what the app knows this brain's work by until its next stop (`_turn_now`)
    _giving_up = False
    _give_up = ""
    _memory_notes: Any = ()
    _taint: Any = ()
    _user_lines = 0
    _first_line_at = 0.0
    _last_line_at = 0.0
    _proc_log = None
    _screen = None
    _run = None
    _next_send = ""

    def __init__(self, config: AgentConfig, *, listener: Listener, call_app: AppCall | None = None,
                 screen: ScreenTools | None = None) -> None:
        _lay_out(self)
        self._config, self._listener, self._call_app, self._screen = config, listener, call_app, screen
        guards = config.guards
        languages = tuple(getattr(guards, "languages", None) or ("bn-BD", "en-US"))

        def guard_on(name: str) -> bool:
            return getattr(guards, name, True) is not False

        self._ready = asyncio.Event()
        self._meter = usage.CostMeter()
        self._hold_lines = hold_line.Picker()
        self._gate = "open"
        self._tags = SpeakTagScrubber()
        self._typed = lean.TypedRemember(forget=True)
        self._pseudo = pseudo_calls.PseudoCalls()
        self._claims = honesty.ClaimGuard()
        self._promise_nudge = guard_on("promise_nudge")
        self._scripts = script_guard.ScriptGuard(languages, enabled=guard_on("script_filter"))
        window = float(getattr(guards, "unheard_window_secs", unheard.WINDOW_SECS) or unheard.WINDOW_SECS)
        self._nothing_heard = unheard.UnheardGuard(enabled=guard_on("unheard"), languages=languages, window_secs=window)
        self._ctx_window, self._ctx_limit = compact_point(config.model)
        self._lean_track = config.lean is not None
        self._lean_turns = list(getattr(config.lean, "history", None) or [])
        # Undo only where a built-in tool can change files or run commands, and never in lean mode.
        self._undo: Any = None
        can_change = any(name in safety.WRITE_TOOLS or name in safety.SHELL_TOOLS for name in config.builtin_tools)
        if can_change and config.lean is None:
            try:
                self._undo = undo.UndoStore(undo.default_root(), config.memory_dir)
            except Exception as exc:  # no undo is better than no brain
                logger.warning(f"brain: undo is off for this session — {type(exc).__name__}: {exc}")
        if screen is not None:
            screen.bind(self)

    # ── What callers read ────────────────────────────────────────────────────

    working = property(lambda self: self._working, doc="A turn is in flight.")
    closed = property(lambda self: self._closed, doc="stop() ran; nothing more is heard.")
    doing_work = property(lambda self: self._working and self._used_tools, doc="This turn ran a tool.")
    jobs = property(lambda self: list(self._jobs.values()), doc="Labels of background jobs running.")
    on_screen = property(lambda self: self._working and self._last_tool.startswith(SCREEN_PREFIX))

    @property
    def resuming(self) -> bool:
        cfg = self._config
        return bool(cfg.session_id and cfg.persist and cfg.resume)

    @property
    def reminder_soon(self) -> bool:
        """A schedule fires within schedules.HOLD_SECS (a fresh notebook would miss it)."""
        cfg = self._config
        if self._closed or schedules.CREATE_TOOL not in cfg.builtin_tools:
            return False
        try:
            due = schedules.due_within(cfg.cwd, schedules.HOLD_SECS)
        except Exception:
            due = None
        return bool(due)

    @property
    def guiding(self) -> bool:
        """A step-by-step walkthrough is on screen."""
        if self._screen is None:
            return False
        try:
            from jarvis_voice import walkthrough

            return walkthrough.guiding(self._screen)
        except Exception:
            return False

    def current_tool_id(self) -> str | None:
        return self._current_tool

    def message_seq(self) -> int:
        return self._message_seq

    def later_tool_names(self, tool_id: str | None) -> list[str] | None:
        """Names of the calls that follow `tool_id` in its message; None until that is known."""
        order = [pair[0] for pair in self._message_tools]
        if not tool_id or tool_id not in order:
            return None
        rest = [pair[1] for pair in self._message_tools[order.index(tool_id) + 1:]]
        return rest if (rest or self._message_done) else None

    # ── Process ──────────────────────────────────────────────────────────────

    async def wait_ready(self) -> None:
        await self._ready.wait()

    def _attach(self, client: Any) -> None:
        """`client` becomes this brain's live process, with its own reader."""
        self._client, self._lost = client, ""
        self._stale_results = 0  # a new process: no end of a turn stopped in the old one will come
        self._reader = asyncio.create_task(self._read(client), name="jarvis-agent-reader")

    async def start(self) -> None:
        """Bring the CLI up. A failure is reported to the listener, never raised."""
        if not self._closed:
            t0 = time.monotonic()
            try:
                client = await self._open_client()
            except Exception as exc:
                why = f"{type(exc).__name__}: {exc}"
                if self._resume_lost(why) and await self._start_fresh(why):
                    return
                self._note_lost(exc)
                self._ready.set()
                await self._emit("error", {"fatal": True, "detail": "agent_start_failed: " + why})
                return
            if self._closed:  # stop() came while it was connecting
                await self._disconnect(client)
            else:
                self._attach(client)
                self._ready.set()
                await self._after_start(client, int((time.monotonic() - t0) * 1000))
                return
        self._ready.set()

    async def _after_start(self, client: Any, took_ms: int) -> None:
        cfg = self._config
        logger.info(f"brain: up on {cfg.model} after {took_ms} ms")
        resumed = self.resuming
        await self._announce_session(resumed=resumed)
        self._point_task = asyncio.create_task(self._learn_compact_point(client), name="jarvis-agent-compact-point")
        if resumed:
            await self._read_notebook()
        life = cfg.life
        named = getattr(life, "name", "") if life is not None else ""
        if named and _life_flag(life, "name_from_facts"):
            await self._emit("life", {"character": life.character_id, "name": named})

    async def _open_client(self) -> Any:
        sdk_client = _this.ClaudeSDKClient(self._options())
        try:
            await sdk_client.connect()
            return sdk_client
        except BaseException:
            await self._disconnect(sdk_client)
            raise

    def _note_lost(self, exc: BaseException) -> None:
        kind = type(exc).__name__
        self._cli_missing = kind == "CLINotFoundError"
        self._lost = f"{kind}: {exc}"
        logger.error(f"brain: no brain process — {self._lost[:300]}")

    async def _announce_session(self, *, resumed: bool) -> None:
        if self._config.persist and self._config.session_id:
            await self._emit("session", {"id": self._config.session_id, "resumed": resumed})
            # The app ties the notebook to the open chat, so deleting the chat deletes it too.
            host.emit("notebook", id=self._config.session_id)

    async def _read_notebook(self) -> None:
        """A resumed chat: its length, whether it was ever summarised, and the language last spoken."""
        home = self._config.env.get("CLAUDE_CONFIG_DIR", "")
        session = self._config.session_id

        def read() -> tuple[int, bool, str]:
            return (notebook_context(home, session) or 0, bool(notebook_summarized(home, session)),
                    notebook_last_words(home, session) or "")

        await self._restore_taint(home, session)
        try:
            used, summarized, last = await asyncio.to_thread(read)
        except Exception as exc:  # the ring is only a display
            logger.debug(f"brain: notebook not read — {type(exc).__name__}: {exc}")
            return
        self._summarized = summarized
        if last:
            self._spoken_tail = last[-600:]
        if used:
            self._ctx_used = used
        if used or summarized:
            await self._tell_context()

    async def _restore_taint(self, home: str, session: str) -> None:
        """A resumed chat still holds what it read from outside: the mark comes back with it (taint.py)."""
        try:
            calls = await asyncio.to_thread(agent_compact.notebook_tool_calls, home, session)
            found = [taint.source(name, args) for name, args in calls]
        except Exception as exc:
            # Cannot tell what this chat read: ask, as after outside content.
            logger.warning(f"brain: the notebook's tool calls were not read — {type(exc).__name__}: {exc}")
            found = [taint.EARLIER_TALK]
        for source in found:
            self._add_taint(source)
        if found and any(found):
            await self._restore_known(home, session)

    async def _restore_known(self, home: str, session: str) -> None:
        """R4-URL-14: a resumed chat that read outside content gets back the addresses its tool
        results showed, so a link from an earlier search does not ask again. By the live rules
        (agent_gate.py): an address the brain wrote before anything was read, and what a tool that
        reads outside content returned. The user's own earlier lines are not in the notebook as
        theirs alone, so an address they typed before the resume asks once."""
        def read() -> None:
            known = self._known_urls()
            read_outside = False
            for name, args, result in agent_compact.notebook_tool_results(home, session):
                if read_outside:
                    known.note_written(args)
                else:
                    known.add_result(args)
                if taint.source(name, args):
                    read_outside = True
                    if result is not None:
                        known.add_result(result)

        try:
            await asyncio.to_thread(read)
        except Exception as exc:  # not restored: those addresses ask, the safe side
            logger.debug(f"brain: the notebook's addresses were not read — {type(exc).__name__}")

    def _resume_lost(self, text: str) -> bool:
        return bool(self.resuming and not self._settled and RESUME_MISSING in str(text or ""))

    async def _start_fresh(self, why: str) -> bool:
        """The notebook to resume is gone: a new one, with the chat so far in the prompt, then the
        last line again. True = the new process is up."""
        config = self._config
        logger.warning(f"brain: the saved notebook could not be resumed — a new one ({_clip(why, 160)})")
        old, self._client = self._client, None
        if old is not None:
            await self._disconnect(old)
        config.session_id = str(uuid.uuid4())
        config.resume = False
        if config.fresh_system_prompt:
            config.system_prompt = config.fresh_system_prompt
        try:
            client = await self._open_client()
        except Exception as exc:
            logger.error(f"brain: the new notebook did not open either — {type(exc).__name__}: {exc}")
            self._lost = why
            self._ready.set()
            await self._emit("error", {"detail": f"agent_start_failed: {why}", "fatal": True})
            if self._working:
                await self._close_failed_turn("agent_start_failed")
            return True
        if self._closed:
            await self._disconnect(client)
            self._ready.set()
            return True
        self._attach(client)
        self._ready.set()
        await self._announce_session(resumed=False)
        if self._working and self._last_query:
            try:
                await client.query(self._last_query)
            except Exception as exc:
                text = f"{type(exc).__name__}: {exc}"
                logger.error(f"brain: the line did not reach the new notebook — {text[:300]}")
                await self._emit("error", {"detail": f"agent_send_failed: {text}", "fatal": True})
                await self._close_failed_turn("agent_send_failed")
        return True

    async def _close_failed_turn(self, kind: str) -> None:
        self._error_told = True
        await self._on_result(_Synthetic(kind))

    async def _connect_brain(self, what: str) -> Any:
        """A new process on the current settings. None = it did not start (logged)."""
        try:
            return await self._open_client()
        except Exception as exc:
            self._note_lost(exc)
            logger.error(f"brain: {what} — {self._config.model} did not start: {self._lost[:300]}")
            self._rung_failures.append(f"{self._brain_label() or self._config.model}: {self._lost}")
            return None

    async def stop(self, *, touch_hands: bool = True) -> None:
        """Close for good."""
        first = not self._closed
        self._closed = True
        self._ready.set()
        for task in (self._watchdog, self._hold_timer, self._turn_watch):
            if task is not None and task is not asyncio.current_task():
                task.cancel()
        self._watchdog = self._hold_timer = self._turn_watch = None
        if self._working:
            self._working = False
            await self._run_end("stopped")
        if self._screen is not None and first:
            try:
                await self._screen.close(cancel_hands=touch_hands)
            except Exception as exc:
                logger.debug(f"brain: screen close — {exc}")
        reader, self._reader = self._reader, None
        if reader is not None and reader is not asyncio.current_task():
            reader.cancel()
        point, self._point_task = self._point_task, None
        if point is not None and not point.done():
            point.cancel()
        self._record_talk()
        client, self._client = self._client, None
        if client is not None:
            await self._disconnect(client)

    def _record_talk(self) -> None:
        life = self._config.life
        if self._talk_recorded or life is None or not self._user_lines:
            return
        self._talk_recorded = True
        try:
            life.record_talk(self._first_line_at, max(self._last_line_at, self._first_line_at))
        except Exception as exc:
            logger.debug(f"brain: talk not recorded — {exc}")

    # ── Options for the SDK ──────────────────────────────────────────────────

    def _options(self) -> ClaudeAgentOptions:
        config = self._config
        self._lean_news = []  # a new process: its prompt already holds the memory as it is now
        timeout = approval.APPROVALS.timeout_secs + 30
        hooks: dict[str, list[Any]] = {
            "PreToolUse": [HookMatcher(matcher=None, hooks=[self._pre_tool_use], timeout=timeout, on_failure="block")],
            "PostToolUse": [HookMatcher(matcher=None, hooks=[self._post_tool_use])],
            "PostToolUseFailure": [HookMatcher(matcher=None, hooks=[self._post_tool_use])],
        }
        if config.voice:
            hooks["PreCompact"] = [HookMatcher(matcher=None, hooks=[self._pre_compact])]
        memory_env, memory_json = memory_options(config.memory_dir)
        env = {**config.env, **memory_env}
        flags: dict[str, Any] = json.loads(memory_json) if memory_json else {}
        tools = list(config.builtin_tools)
        if "Bash" in tools:
            reach_env, reach_flags = hostos.desktop_reach()
            env.update(reach_env)
            flags.update(reach_flags)
        if config.lean is not None:
            env.update(lean.CLI_ENV)
            flags.update(lean.CLI_SETTINGS)
        extra: dict[str, Any] = {}
        skills = skill_options(config.skills_plugin, config.skills)
        if skills:
            flags.update(SKILL_SETTINGS)
            if SKILL_TOOL not in tools:
                tools.append(SKILL_TOOL)
            extra.update(skills)
        # Keyword arguments for ClaudeAgentOptions, alphabetical. setting_sources=[]: the user's own
        # Claude Code settings and CLAUDE.md never load; the prompt is re-sent on every resume.
        kwargs: dict[str, Any] = {
            "can_use_tool": self._can_use_tool,
            "cwd": config.cwd,
            "effort": config.effort,
            "env": env,
            "hooks": hooks,
            "include_partial_messages": True,
            "max_buffer_size": MAX_MESSAGE_BYTES,
            "max_turns": config.max_turns,
            "model": config.model,
            "permission_mode": "default",
            "setting_sources": [],
            "settings": json.dumps(flags) if flags else None,
            "stderr": self._stderr_line,
            "system_prompt": {"prompt": config.system_prompt, "snapshot": False, "type": "custom"},
            "tools": tools,
        }
        kwargs.update(extra)
        if config.thinking:
            kwargs["thinking"] = config.thinking
        if not config.persist:
            kwargs["extra_args"] = {"no-session-persistence": None}
        elif config.session_id:
            kwargs["resume" if config.resume else "session_id"] = config.session_id
        servers = self._servers()
        from jarvis_voice import local_only, lite

        if local_only.active():
            servers = local_only.local_servers(servers)
        if config.lite or config.blind or config.rung in (config.blind_rungs or ()):
            servers = lite.finish_options(self, config, kwargs, servers)
        servers = self._text_lane(servers)
        kwargs["mcp_servers"] = servers
        return ClaudeAgentOptions(**kwargs)

    @staticmethod
    def _stderr_line(line: str) -> None:
        logger.debug(f"brain cli: {str(line)[:_STDERR_CHARS]}")

    def _server(self, name: str, tools: list[Any]) -> Any:
        return _this.create_sdk_mcp_server(name=name, version="1.0.0", tools=[self._in_turn(tool) for tool in tools])

    def _turn_now(self) -> str:
        """The id the app knows this brain's work by, until its next stop (`interrupt` ends it)."""
        token = self._turn_token
        if not token:
            token = self._turn_token = "t-" + uuid.uuid4().hex[:12]
        return token

    def _in_turn(self, tool: Any) -> Any:
        """The tool, run as part of this brain's work: what it asks the app carries the id that was
        current when the call started (host.turn_scope), so a stop can name exactly those calls."""
        handler = getattr(tool, "handler", None)
        if not callable(handler) or isinstance(tool, type) or not dataclasses.is_dataclass(tool):
            return tool

        async def in_turn(args: Any) -> Any:
            with host.turn_scope(self._turn_now()):
                return await handler(args)

        try:
            return dataclasses.replace(tool, handler=in_turn)
        except Exception as exc:  # the tool then runs as before, as nobody's
            logger.debug(f"brain: tool not tied to its turn — {type(exc).__name__}")
            return tool

    def _servers(self) -> dict[str, Any]:
        """The engine's in-process MCP servers this brain gets, each only when it applies."""
        config = self._config
        plan = config.lean
        found: dict[str, Any] = {}
        add = found.__setitem__
        if plan is not None:
            lean_tools = [self._open_tool()]
            if config.memory_dir:
                lean_tools += [self._remember_tool(), self._recall_tool(), self._forget_tool()]
            add(lean.LEAN_SERVER, self._server(lean.LEAN_SERVER, lean_tools))
        elif hostos.COMMANDS_ARE_SANDBOXED and hostos.POSIX_SHELL in config.builtin_tools:
            add(lean.LEAN_SERVER, self._server(lean.LEAN_SERVER, [self._open_tool()]))
        if config.app_tools and self._call_app is not None:
            add(MCP_SERVER, self._server(MCP_SERVER, [self._bridge_tool(spec) for spec in config.app_tools]))
        if plan is None and not config.lite and not self._blind():
            from jarvis_voice import draw, vision, walkthrough, windows_tools
            from jarvis_voice.vision import text_lane, tools as vision_tools

            hands = None
            if self._screen is not None and not text_lane.enabled(self._screen):
                # Each of the added ones answers [] while its own switch is off.
                hands = [*self._screen.sdk_tools(), *vision.sdk_tools(self._screen),
                         *vision_tools.resolver_sdk_tools(self._screen), *walkthrough.sdk_tools(self._screen),
                         *draw.sdk_tools(self._screen)]
            if config.windows:
                hands = [*(hands or []), *windows_tools.switch_tools(self._screen)] or None
            if hands is not None:
                add(SCREEN_SERVER, self._server(SCREEN_SERVER, hands))
        life = config.life
        if life is not None and _life_flag(life, "needs_name"):
            add(LIFE_SERVER, self._server(LIFE_SERVER, [self._name_tool()]))
        if config.phone:
            add(PHONE_SERVER, self._server(PHONE_SERVER, [self._phone_tool()]))
        self_tools = [self._capabilities_tool()] if config.capabilities else []
        try:
            from jarvis_voice import self_state

            if self_state.active():
                self_tools += self_state.sdk_tools(self._speaker_channel, lambda: list(config.capabilities))
        except Exception as exc:
            logger.debug(f"brain: self tools left out — {exc}")
        if self_tools:
            add(SELF_SERVER, self._server(SELF_SERVER, self_tools))
        if self._undo is not None:
            add(UNDO_SERVER, self._server(UNDO_SERVER, self._undo_tools()))
        self._optional_servers(found)
        return found

    def _optional_servers(self, found: dict[str, Any]) -> None:
        """Servers whose module says whether its side is there (documents, browser …)."""
        config = self._config
        plan = config.lean

        def offer(module_name: str, build: Any) -> None:
            try:
                module = __import__(f"jarvis_voice.{module_name}", fromlist=["x"])
                available = getattr(module, "available", None)
                if callable(available) and not available():
                    return
                found[module.SERVER] = self._server(module.SERVER, build(module))
            except Exception as exc:  # a missing extra never stops the brain
                logger.debug(f"brain: {module_name} tools left out — {type(exc).__name__}: {exc}")

        full = plan is None
        changes_files = any(t in safety.WRITE_TOOLS or t in safety.SHELL_TOOLS for t in config.builtin_tools)
        if full and changes_files:
            offer("documents", lambda m: m.sdk_tools(self._undo, self._file_made))
        if full:
            if config.images is not None:
                offer("images", lambda m: m.sdk_tools(config.images, self._undo, self._file_made))
            try:
                from jarvis_voice import connectors

                if config.connectors:
                    found.update(connectors.sdk_servers(config.connectors, fit=self._fit_result, in_turn=self._in_turn))
            except Exception as exc:
                logger.debug(f"brain: connectors left out — {exc}")
            if config.voice:
                try:
                    found[RESEARCH_SERVER] = self._server(RESEARCH_SERVER, [self._research_tool(), self._past_research_tool()])
                except Exception as exc:
                    logger.debug(f"brain: research left out — {exc}")
            offer("browser", lambda m: m.sdk_tools())
            offer("workspaces", lambda m: m.sdk_tools())
            offer("browser_ui", lambda m: m.sdk_tools())
            offer("geomap", lambda m: m.sdk_tools())
            offer("chrome", lambda m: m.sdk_tools())
        elif getattr(plan, "browse", False):
            offer("browser", lambda m: m.sdk_tools(only=lean.LEAN_BROWSE_TOOLS, descriptions=lean.LEAN_BROWSE_DESCRIPTIONS,
                                                   fit=self._fit_result))
        if self._app_memory_on():
            found[app_memory.SERVER] = self._server(app_memory.SERVER, app_memory.sdk_tools())
        try:
            from jarvis_voice import notes

            if notes.active():
                found[notes.SERVER] = self._server(notes.SERVER, notes.sdk_tools(
                    self._call_app, self._speaker_channel, self._notes_web, lambda: self._speaker_told))
        except Exception as exc:
            logger.debug(f"brain: notes left out — {exc}")
        if config.tasks and full:
            try:
                from jarvis_voice.tasks import tools as task_tools
                from jarvis_voice.tasks.runner import Route

                route = Route(model=config.model, env=dict(config.env), effort=config.effort, thinking=config.thinking,
                              label=self._brain_label())
                found[TASKS_SERVER] = self._server(TASKS_SERVER, task_tools.brain_tools(route, brain=self))
            except Exception as exc:
                logger.debug(f"brain: task tools left out — {exc}")
        try:
            from jarvis_voice import attached

            if attached.active():
                found[attached.SERVER] = self._server(attached.SERVER, attached.sdk_tools())
        except Exception as exc:
            logger.debug(f"brain: attached files left out — {exc}")

    def _blind(self) -> bool:
        config = self._config
        return bool(config.blind) or config.rung in (config.blind_rungs or ())

    def _text_lane(self, servers: dict[str, Any]) -> dict[str, Any]:
        """The plain-text screen lane (switch on): offered alone on the user's own Ollama brain,
        and no screen server at all on any other rung."""
        if self._screen is None:
            return servers
        try:
            from jarvis_voice.vision import text_lane

            if not text_lane.enabled(self._screen):
                return servers
            servers.pop(SCREEN_SERVER, None)
            if text_lane.local_brain(self) is not None:
                servers[SCREEN_SERVER] = self._server(SCREEN_SERVER, text_lane.sdk_tools(self._screen, self))
        except Exception as exc:
            logger.debug(f"brain: text lane left out — {exc}")
        return servers

    def _brain_label(self) -> str:
        config = self._config
        if config.ladder and 0 <= config.rung < len(config.ladder):
            return config.ladder[config.rung].label
        return config.brain_label

    # ── Their lines ──────────────────────────────────────────────────────────

    async def say(self, text: str, *, note: str = "", mid_job: bool = False) -> None:
        """One whole user line."""
        line = str(text or "").strip()
        if not line:
            return
        if mid_job and self._interrupted:
            mid_job = False  # the work this line would have joined was stopped: it starts a turn of its own
        self._note_user_urls(line)
        await self._ready.wait()
        if self._client is None and self._lost and not self._closed:
            await self._revive(line, mid_job=mid_job)
            return
        if self._closed or self._client is None:
            logger.debug("brain: a line arrived with no brain to hear it — dropped")
            return
        client = await self._effort_before_line(self._client, line, mid_job=mid_job)
        if client is None or self._closed:
            return
        if not is_opening_cue(line):
            self._note_real_line(line)
            if hostos.on_linux():
                from jarvis_voice import linux_hands

                linux_hands.user_asked_again(text)  # they asked for the screen again: lift the hold
        query = await self._build_query(line, note=note, mid_job=mid_job)
        await self._send_turn(client, query, line=line, mid_job=mid_job)

    def _note_real_line(self, line: str) -> None:
        now = time.time()
        if not self._user_lines:
            self._first_line_at = now
        self._user_lines += 1
        self._last_line_at = now

    async def _build_query(self, line: str, *, note: str, mid_job: bool) -> str:
        parts = [line]
        if self._unheard:
            self._unheard = False
            parts.append(TALKED_OVER_NOTE)
        if note:
            parts.append(note)
        if self._nothing_heard.enabled and unheard.is_content_free(line, self._nothing_heard.languages):
            logger.info("brain: no clear speech in their line — the brain is told not to act on it")
            parts.append(unheard.NOTE)
        news = getattr(self, "_lean_news", None)
        if news and self._config.lean is not None and not self._memory_closed():
            self._lean_news = []
            parts.append(lean.memory_news_note(list(news)))
        card = self._card_note()
        if card:
            parts.append(card)
        own_words = not is_opening_cue(line)
        if not mid_job and own_words:
            shown = self.__dict__.setdefault("_lessons_shown", set())
            learned = await asyncio.to_thread(lessons.note_for, line, shown)
            if learned:
                parts.append(learned)
            self._proc_log = procedures.TurnLog(line=line) if procedures.enabled() else None
            ways = await asyncio.to_thread(procedures.note_for, line, self._proc_log) if self._proc_log is not None else ""
            if ways:
                parts.append(ways)
        attached_note = self._attached_note(line)
        if attached_note:
            parts.append(attached_note)
        if own_words:
            try:
                from jarvis_voice import clock_note

                said = clock_note.note(line)
                if said:
                    parts.append(said)
            except Exception as exc:
                logger.debug(f"brain: clock note skipped — {exc}")
        return "\n\n".join(part for part in parts if part)

    def _card_note(self) -> str:
        if not self._memory_notes:
            return ""
        if app_memory.people_on(self._speaker_channel()):
            self._memory_notes = []
            return ""
        if self._memory_closed():
            return ""  # held while memory is closed for this speaker
        notes, self._memory_notes = list(self._memory_notes), []
        return app_memory.card_note(notes)

    def _attached_note(self, line: str) -> str:
        try:
            from jarvis_voice import attached

            note_for = getattr(attached, "note_for", None)
            found = note_for(line) if callable(note_for) else ""
        except Exception as exc:
            logger.debug(f"brain: attached note skipped — {exc}")
            return ""
        if found or attached_in(line):
            if taint.ATTACHED_FILE not in self._taint:
                self._taint = [*self._taint, taint.ATTACHED_FILE]
            if self._working:
                self._held_attach = True
        return found or ""

    async def _send_turn(self, client: Any, text: str, *, line: str, mid_job: bool) -> bool:
        """Send one prepared query as (part of) a turn. A cue or a retry is announced beforehand
        in `_next_send` (the call shape stays the same for every caller)."""
        kind, self._next_send = self._next_send, ""
        cue, retry = kind == "cue", kind == "retry"
        speaker = self._speaker_note(same_turn=mid_job)  # People: who this is, last on every query
        if speaker:
            text = f"{text}\n\n{speaker}"
        self._identity_line_begins(mid_job)
        self._cue_turn = cue
        self._retry_turn = retry
        if not mid_job and not cue:
            self._nothing_heard.heard(line)
        if mid_job and not cue:
            # Their words during work: the work carries on whatever the verdict, and what the brain
            # answers to them is spoken at once (not held back as mid-job commentary).
            self._may_continue = True
            self._job_steps = 0
        if self._config.floor:
            self._awaiting = True
            self._held = None if cue else line
            self._held_prefetch = None if cue else (mid_job, retry)
        else:
            self._awaiting = False
            if self._screen is not None and not cue:
                self._screen.user_spoke(line)
            if not cue:
                self._prefetch_screen(line, mid_job=mid_job, retry=retry)
        if not mid_job:
            if self._working and self._dropping():
                # Their Stop, then this line before the stopped turn's own end has come back: that end is
                # still on its way and is not this line's (`_on_result`). The stopped turn's record ends here.
                self._stale_results += 1
                await self._run_end("stopped")
            self._reset_turn(line, cue=cue)
        self._last_query = text
        self._user_pending = not self._working
        self._working = True
        self._run_begin("cue" if cue else "user")
        if self._lean_track and not cue and not mid_job:
            self._lean_turns.append(lean.Turn("user", line))
            await self._lean_notice(line)
        self._arm_watchdog()
        if self._config.voice and not cue and not mid_job:
            self._arm_hold(line)
        self._arm_turn_watch()
        if await self._server_down():
            return False
        try:
            await client.query(text)
        except Exception as exc:
            if not await self._send_again(client, text, exc):
                await self._send_failed(exc)
                return False
        return True

    async def _send_again(self, client: Any, text: str, exc: BaseException) -> bool:
        """One more try after a failed send, unless the emergency stop holds or the turn has ended."""
        from jarvis_voice import hands

        def gone() -> bool:
            return self._closed or hands.stop_latched() or self._client is None or not self._working

        if gone():
            return False
        logger.warning(f"brain: the line did not go ({type(exc).__name__}) — trying once more")
        await asyncio.sleep(_this.SEND_RETRY_SECS)
        if gone():
            return False
        try:
            await client.query(text)
        except Exception:  # noqa: BLE001 - the first error is the one reported
            return False
        return True

    def _reset_turn(self, line: str, *, cue: bool) -> None:
        if not cue:
            # SEC-15: an answer to "what is your PIN?" is kept masked (pin_mask.py). The live turn uses
            # the real line; `_kept_line` is the copy for anything the engine stores or logs.
            if line != getattr(self, "_turn_line", None) or not hasattr(self, "_kept_line"):
                reply = self._spoken_tail[-self._turn_spoken:] if getattr(self, "_turn_spoken", 0) else ""
                self._kept_line = pin_mask.note_answer(line, reply)
        self._turn_line = line
        self._spoke = False
        self._turn_spoken = 0
        self._turn_output = False
        self._hush_rest = False
        self._quiet_turn = False
        self._may_continue = False
        self._used_tools = False
        self._tool_tried = False
        self._job_steps = 0
        self._handed_back = []
        self._speak_first_seq = None
        self._hold_said = False
        self._engine_spoke = False
        self._nudged = False
        self._reread = False
        self._error_told = False
        self._interrupted = False
        self._memory_saved = False
        self._lean_forget_ran = False
        self._lean_claimed = False
        self._typed_recall = None
        self._recall_retried = False
        self._progress_said = 0
        self._lean_spent = 0
        self._lean_reply = []
        self._last_said = time.monotonic()
        if not cue:
            asks = bool(REMEMBER_ASK.search(line))
            forget = lean.asks_to_forget(line)
            self._claims = honesty.ClaimGuard(asked_to_remember=asks, asked_to_forget=forget,
                                              answering=honesty.asks_about(line), command=honesty.asks_action(line),
                                              save_asked=honesty.asks_save(line))

    async def _send_failed(self, exc: BaseException) -> None:
        text = f"{type(exc).__name__}: {exc}"
        logger.error(f"brain: the line did not reach the brain — {text[:300]}")
        self._disarm_timers()
        if self._working:
            self._working = False
            await self._run_end("failed", "agent_send_failed")
        await self._close_reply()
        self._error_told = True
        await self._emit("error", {"detail": f"agent_send_failed: {text}", "fatal": True})

    async def _revive(self, line: str, *, mid_job: bool) -> None:
        """No process after a failed start: try the current brain, then each rung that is not resting."""
        config = self._config
        tried: set[int] = set()
        self._rung_failures = []
        client = await self._connect_brain("starting the brain again")
        while client is None and config.ladder:
            tried.add(config.rung)
            nxt = brain_ladder.next_rung(config.ladder, tried)
            if nxt is None:
                break
            self._use_rung(nxt)
            client = await self._connect_brain(f"starting {config.ladder[nxt].label}")
        if client is not None and self._closed:
            await self._disconnect(client)
            return
        if client is None:
            self._lost = "; ".join(self._rung_failures) or self._lost
            self._reset_turn(line, cue=False)
            self._working = True
            self._run_begin("user")
            await self._fail_turn("brain_start_failed", self._start_failed_message(), stuck=False)
            return
        self._attach(client)
        if not is_opening_cue(line):
            self._note_real_line(line)
        query = await self._build_query(line, note="", mid_job=mid_job)
        await self._send_turn(client, query, line=line, mid_job=mid_job)

    def _start_failed_message(self) -> str:
        if getattr(self, "_cli_missing", False) or "CLINotFoundError" in str(getattr(self, "_lost", "") or ""):
            return CLI_MISSING_MESSAGE
        return START_FAILED_MESSAGE

    async def retry(self, line: str) -> bool:
        """Ask again after a noise cut the reply off. Refused while the emergency stop holds."""
        from jarvis_voice import hands

        line = str(line or "").strip()
        if not line or self._client is None or self._closed or self._working or hands.stop_latched():
            return False
        client = await self._effort_restore(self._client)
        if client is None:
            return False
        self._next_send = "retry"
        sent = await self._send_turn(client, UNHEARD_RETRY, line=line, mid_job=False)
        return sent is not False

    async def cue(self, text: str) -> bool:
        """A silence / awareness moment: speaking only, no tools."""
        text = str(text or "").strip()
        if not text:
            return False
        try:
            await asyncio.wait_for(self._ready.wait(), _this.CUE_READY_WAIT_SECS)
        except asyncio.TimeoutError:
            return False
        if self._client is None or self._closed or self._working:
            return False
        if self._config.lean is not None and not is_opening_cue(text):
            return False
        client = await self._effort_restore(self._client)
        if client is None:
            return False
        self._next_send = "cue"
        sent = await self._send_turn(client, text, line=text, mid_job=False)
        return sent is not False

    async def compact_now(self) -> bool:
        if self._client is None or self._closed or self._working or self._compacting:
            return False
        self._reset_turn("/compact", cue=True)
        self._last_query = "/compact"
        self._working = True
        self._run_begin("user")
        try:
            await self._client.query("/compact")
        except Exception as exc:  # nobody asked a question: the button simply did nothing
            logger.warning(f"brain: the compact did not go — {type(exc).__name__}: {exc}")
            self._working = False
            await self._run_end("completed")
            return False
        return True

    def memory_changed(self, text: str) -> bool:
        note = str(text or "").strip()[:app_memory.MAX_NOTE_CHARS]
        if not note or self._closed:
            return False
        self._memory_notes.append(note)
        del self._memory_notes[:-app_memory.MAX_NOTES]
        return True

    def user_speaking(self, speaking: bool) -> None:
        self._user_speaking = bool(speaking)
        if self._screen is not None:
            self._screen.user_speaking(bool(speaking))

    def typed_turn(self) -> None:
        if self._screen is not None:
            marker = getattr(self._screen, "typed_turn", None)
            if callable(marker):
                marker()

    async def barge_in(self) -> None:
        """They began to talk while Jarvis was speaking."""
        if not self._compacting:
            if self._reply_open:
                # What they talked over never reached them; their next line says so.
                self._cut = self._unheard = True
            await self._close_reply()
            if self._working and not self._used_tools and not self._interrupted:
                # Plain talk is simply stopped; real work goes on. A turn their own Stop has just ended is
                # not stopped a second time: that Stop also cuts the voice through the pipeline
                # (pipeline.py `_cut_voice`), and the cut arrives here looking like a cut-in.
                await self.interrupt()
            return
        await self._close_reply()  # a summary is being made: only the voice stops

    def _hold_stop_for_compact(self) -> bool:
        if not self._compacting:
            return False
        if time.monotonic() - self._compact_since >= _this.COMPACT_HOLD_MAX_SECS:
            return False  # a compact this old is stopped at once
        self._stop_after_compact = True
        logger.info("brain: stop held until the running compact is over")
        return True

    async def stop_turn(self) -> None:
        """Their own Stop (the button, the lock, sign-out, the emergency stop; pipeline.interrupt_work): the
        running turn, and the background jobs that turn itself started. The page is told what was running
        and what goes on (event `stop`). A cut-in or a spoken "stop" uses `interrupt` and leaves the jobs."""
        await self.interrupt(end_jobs=True)

    async def interrupt(self, *, cut_in: bool = False, end_jobs: bool = False) -> None:
        """Stop the running turn: their own stop, the emergency stop, or a cut-in."""
        cli = self._client
        if cli is None or not self._working or self._hold_stop_for_compact():
            return
        hands_on_screen = self._screen
        if hands_on_screen is not None:
            if cut_in:
                try:
                    from jarvis_voice import walkthrough

                    walkthrough.cut_in(hands_on_screen)
                except Exception as exc:
                    logger.debug(f"brain: cut-in note for the walkthrough failed — {exc}")
            hands_on_screen.stop()
        self._interrupted = True
        self._drop_until = _this.DROP_FAILSAFE_SECS + time.monotonic()
        # Words of the stopped turn that the stream filters still held are thrown away with it, here and
        # not at the turn's end: a new line may come first, and its reply must begin with its own words.
        self._drop_stream_tail()
        # The app is told which work was stopped: its own open questions for it are answered no, and a
        # call of it that reaches the app from now on is not started. Work after the stop gets a new id.
        stopped, self._turn_token = self._turn_token, ""
        if stopped:
            try:
                host.emit("turn", state="stopped", id=stopped)
            except Exception as exc:
                logger.warning(f"brain: the app was not told of the stop ({type(exc).__name__})")
        try:  # a question the stopped turn asked is answered no: an Approve after the stop counts for nothing
            declined = approval.APPROVALS.decline_for(id(self))
            if declined:
                logger.info(f"brain: {declined} open question(s) of the stopped turn answered no")
        except Exception as exc:
            logger.warning(f"brain: open questions were not answered at the stop ({type(exc).__name__})")
        await self._close_reply()
        # The page is told what was running, and for each call whether the stop ends it or it had been
        # handed on and finishes (agent_runs.py `stop_reach`); each call's own end follows as its tool_end.
        running = self._note_stop()
        confirmed = True
        try:
            await asyncio.wait_for(cli.interrupt(), timeout=_this.INTERRUPT_WAIT_SECS)
        except Exception as exc:  # if the CLI never answers, the watchdog deals with it
            confirmed = False
            logger.warning(f"brain: stop not confirmed by the CLI ({type(exc).__name__}: {exc})")
        if end_jobs:
            ended_jobs, jobs = await self._stop_turn_jobs(cli)
            await self._emit("stop", {"running": running, "jobs": jobs, "jobs_ended": ended_jobs, "confirmed": confirmed})

    # ── Timers ───────────────────────────────────────────────────────────────

    def _saw_output(self) -> None:
        """Anything from the CLI: it is alive."""
        self._last_life = time.monotonic()
        dog, self._watchdog = self._watchdog, None
        if dog is not None and dog is not asyncio.current_task():
            dog.cancel()

    def _arm_watchdog(self) -> None:
        dog = self._watchdog
        if dog is not None and dog is not asyncio.current_task():
            dog.cancel()
        self._last_life = time.monotonic()
        try:
            self._watchdog = asyncio.get_running_loop().create_task(self._watch_output(), name="jarvis-agent-watchdog")
        except RuntimeError:
            self._watchdog = None

    async def _watch_output(self) -> None:
        try:
            while True:
                await asyncio.sleep(_this.NO_OUTPUT_SECS)
                if not self._working or self._closed:
                    return
                if self._tools:
                    continue  # a tool still runs: keep watching
                break
        except asyncio.CancelledError:
            return
        self._watchdog = None
        base = ollama_base(self._config.env)
        if base:
            ok, _why = await asyncio.to_thread(lean.check_reachable, base)
            if not ok:
                if await self._fall_back("unreachable", "the model server is not answering"):
                    return
                await self._fail_turn("ollama_unreachable", UNREACHABLE_MESSAGE.format(host=lean.host_of(base)), stuck=True)
                return
        if await self._fall_back("unreachable", "no answer"):
            return
        await self._fail_turn("brain_no_answer", NO_ANSWER_MESSAGE.format(secs=int(_this.NO_OUTPUT_SECS)), stuck=True)

    def _arm_hold(self, line: str) -> None:
        if self._hold_timer is not None:
            self._hold_timer.cancel()
        try:
            self._hold_timer = asyncio.get_running_loop().create_task(self._hold_after(line), name="jarvis-agent-hold")
        except RuntimeError:
            self._hold_timer = None

    async def _hold_after(self, line: str) -> None:
        try:
            await asyncio.sleep(_this.HOLD_LINE_SECS)
        except asyncio.CancelledError:
            return
        self._hold_timer = None
        if not self._working or self._spoke or self._closed or self._user_speaking or self._awaiting:
            return
        if self._job_steps or is_opening_cue(line) or self._handed_back or self._hold_said:
            return
        if time.monotonic() - self._last_hold < _this.HOLD_LINE_GAP_SECS:
            return
        await self._engine_line("hold", line)

    async def _engine_line(self, kind: str, line: str = "") -> None:
        """Jarvis's own short line (hold / progress / stalled / fallback), never in the notebook."""
        if not self._config.voice:
            return
        try:
            said = self._hold_lines.pick(line or self._turn_line, self._spoken_tail, self._config.voice_script, kind)
        except Exception as exc:
            logger.debug(f"brain: no {kind} line — {exc}")
            return
        if not said:
            return
        self._last_hold = time.monotonic()
        # Heard by them, so it counts as having spoken first; but it is not the brain's own reply
        # (no promise check, no fallback block, nothing for the lean notebook).
        spoken_before, kept_before = self._turn_spoken, len(self._lean_reply)
        await self._voice(said)
        self._turn_spoken = spoken_before
        del self._lean_reply[kept_before:]
        self._engine_spoke = True
        await self._close_reply()

    def _arm_turn_watch(self) -> None:
        if self._turn_watch is not None and not self._turn_watch.done():
            return
        try:
            self._turn_watch = asyncio.get_running_loop().create_task(self._watch_turn(), name="jarvis-agent-turn-watch")
        except RuntimeError:
            self._turn_watch = None

    def _waiting_elsewhere(self) -> bool:
        return bool(self._tools or self._jobs or self._deciding or self._compacting or approval.APPROVALS.pending())

    async def _watch_turn(self) -> None:
        silent = 0.0
        lifeless = 0.0
        try:
            while self._working and not self._closed:
                await asyncio.sleep(_this.TURN_TICK_SECS)
                if not self._working or self._closed:
                    return
                if self._waiting_elsewhere():
                    silent = lifeless = 0.0
                    self._last_life = time.monotonic()  # the wait is not the brain's silence
                    continue
                now = time.monotonic()
                silent = now - max(self._last_said, now - silent - _this.TURN_TICK_SECS)
                lifeless = now - self._last_life
                if (silent >= _this.PROGRESS_SECS and self._progress_said < _this.PROGRESS_MAX
                        and not self._user_speaking and not self._awaiting):
                    self._progress_said += 1
                    self._last_said = now
                    await self._engine_line("progress")
                if lifeless >= _this.STALL_SECS:
                    if await self._fall_back("unreachable", "stalled"):
                        return
                    await self._engine_line("stalled")
                    await self._fail_turn("brain_no_answer", STALLED_MESSAGE.format(secs=int(_this.STALL_SECS)), stuck=True)
                    return
        except asyncio.CancelledError:
            return
        finally:
            if self._turn_watch is asyncio.current_task():
                self._turn_watch = None

    def _disarm_timers(self) -> None:
        current = asyncio.current_task() if _loop_running() else None
        for name in ("_watchdog", "_hold_timer", "_turn_watch"):
            task = getattr(self, name)
            if task is not None and task is not current:
                task.cancel()
            setattr(self, name, None)

    async def _server_down(self) -> bool:
        """The user's own Ollama server: asked before the line goes. True = the turn was handled."""
        base = ollama_base(self._config.env)
        if not base:
            return False
        try:
            ok, _why = await asyncio.to_thread(lean.check_reachable, base)
        except Exception:  # cannot tell: send it
            return False
        if ok:
            return False
        if await self._fall_back("unreachable", "the model server is not answering"):
            return True
        await self._fail_turn("ollama_unreachable", UNREACHABLE_MESSAGE.format(host=lean.host_of(base)), stuck=False)
        return True

    async def _on_api_retry(self, data: dict[str, Any]) -> None:
        """The CLI says it is retrying a request. With no HTTP status on the user's own Ollama server
        that usually means the server went away: look, and end the turn early if it did."""
        if not self._working or self._giving_up or (data or {}).get("error_status") is not None:
            return
        base = ollama_base(self._config.env)
        if not base:
            return
        # Off the reader: a give-up waits for the CLI's own end of turn, which this reader delivers.
        self._retry_check = asyncio.get_running_loop().create_task(self._check_dead_server(base), name="jarvis-agent-retry-check")

    async def _check_dead_server(self, base: str) -> None:
        try:
            ok, _why = await asyncio.to_thread(lean.check_reachable, base)
        except Exception:
            return
        if ok or not self._working:
            return
        if await self._fall_back("unreachable", "the model server went away"):
            return
        await self._fail_turn("ollama_unreachable", UNREACHABLE_MESSAGE.format(host=lean.host_of(base)), stuck=True)

    async def _fail_turn(self, code: str, text: str, detail: str = "", *, stuck: bool = False) -> None:
        """Give the turn up plainly. A stuck CLI is asked to stop; one that does not end its turn
        within GIVE_UP_WAIT_SECS is replaced by a fresh process for the next line."""
        self._giving_up = True
        self._give_up = code
        replace = None
        try:
            self._disarm_timers()
            await self._close_reply()
            await self._emit("thinking", {"text": "\n\n" + text})
            self._error_told = True
            await self._emit("error", {"detail": f"jarvis:{code}: {text}", "kind": code})
            if self._run is not None:
                self._run.error_kind = code
            client = self._client
            if stuck and client is not None:
                if not await self._stopped_in_time(client):
                    replace = client
                    self._ready.clear()
            if self._working:
                await self._on_result(_Synthetic(code, detail or text))
        finally:
            self._giving_up = False
            self._give_up = ""
        if replace is not None:
            await self._replace_process(replace)

    async def _stopped_in_time(self, client: Any) -> bool:
        """Interrupt, then wait for the turn to end on its own. False = the process is stuck."""
        deadline = time.monotonic() + _this.GIVE_UP_WAIT_SECS
        try:
            await asyncio.wait_for(client.interrupt(), _this.GIVE_UP_WAIT_SECS)
        except Exception as exc:
            logger.warning(f"brain: the stuck brain did not take the stop ({type(exc).__name__})")
            return False
        while self._working and time.monotonic() < deadline:
            await asyncio.sleep(0.02)
        return not self._working

    async def _replace_process(self, client: Any) -> None:
        """Swap a process that will not stop for a fresh one on the same settings."""
        logger.warning("brain: the brain would not stop — starting a fresh process")
        try:
            if self._client is client:
                self._client = None
            await self._disconnect(client)
            reader, self._reader = self._reader, None
            if reader is not None and reader is not asyncio.current_task():
                reader.cancel()
            if self._closed:
                return
            try:
                new = await self._open_client()
            except Exception as exc:
                self._note_lost(exc)
                await self._emit("error", {"detail": f"agent_restart_failed: {self._lost}", "fatal": True})
                return
            if self._closed:
                await self._disconnect(new)
                return
            self._attach(new)
        finally:
            self._ready.set()

    # ── Fallback ladder ──────────────────────────────────────────────────────

    def _use_rung(self, index: int) -> None:
        """Point the session at ladder rung `index` (model, environment, thinking)."""
        config = self._config
        rung = config.ladder[index]
        config.rung = index
        config.model = rung.model
        config.env = dict(rung.env)
        config.thinking = rung.thinking
        self._ctx_window, self._ctx_limit = compact_point(rung.model)

    async def _fall_back(self, kind: str, text: str) -> bool:
        """The brain failed (quota / unreachable / server) before anything was said or run: the next
        rung takes the same line. True = the line went to a new brain (or the turn was ended)."""
        config = self._config
        if kind not in brain_ladder.COOLDOWNS or len(config.ladder) < 2 or self._closed:
            return False
        if self._used_tools or self._turn_spoken or self._spoke and self._turn_spoken:
            return False
        if self._interrupted:
            return False
        brain_ladder.cool(config.ladder[config.rung].label, kind)
        tried = {config.rung}
        while True:
            nxt = brain_ladder.next_rung(config.ladder, tried)
            if nxt is None:
                return False
            tried.add(nxt)
            base = ollama_base(config.ladder[nxt].env)
            if base:
                known = lean.known_reach(base, fresh=float("inf"))
                if known is not None and not known[0]:
                    continue
            break
        old_label = config.ladder[config.rung].label
        logger.warning(f"brain: {old_label} failed ({kind}) — {config.ladder[nxt].label} takes the line")
        plan = config.lean_rungs.get(nxt) if config.lean_rungs else None
        self._use_rung(nxt)
        if plan is not None:
            self._go_lean(plan)
        try:
            from jarvis_voice import self_state

            self_state.fact("fallback", old=old_label, new=config.ladder[nxt].label, kind=kind)
        except Exception:
            pass
        self._ready.clear()
        old, self._client = self._client, None
        if old is not None:
            await self._disconnect(old)
        reader, self._reader = self._reader, None
        client = None
        self._rung_failures = []
        try:
            client = await self._connect_brain(f"fallback to {config.ladder[nxt].label}")
            while client is None:
                nxt2 = brain_ladder.next_rung(config.ladder, tried)
                if nxt2 is None:
                    break
                tried.add(nxt2)
                self._use_rung(nxt2)
                client = await self._connect_brain(f"fallback to {config.ladder[nxt2].label}")
            if client is not None and self._closed:
                await self._disconnect(client)
                return True
            if client is not None:
                self._attach(client)
        finally:
            self._ready.set()
            if reader is not None and reader is not asyncio.current_task():
                reader.cancel()
        if client is None:
            self._lost = "; ".join(self._rung_failures) or self._lost
            await self._fail_turn("brain_start_failed", self._start_failed_message(), stuck=False)
            return True
        await self._engine_line("fallback")
        if not self._last_query:
            return True
        try:
            await client.query(self._last_query)
        except Exception as exc:
            logger.error(f"brain: the spare brain did not take the line — {type(exc).__name__}: {exc}")
            return False
        self._arm_watchdog()
        return True

    def _go_lean(self, plan: Any) -> None:
        """Falling back to a small-context brain: its short setup replaces the full one."""
        config = self._config
        lines = lean.trim_history(self._lean_turns_for_prompt(), plan.history_budget or 0, plan.who)
        config.lean = plan
        config.system_prompt = plan.prompt_with(lines)
        config.builtin_tools = list(plan.builtin_tools)
        config.app_tools = list(plan.app_tools)
        config.persist = config.resume = config.floor = False
        config.capabilities = []
        config.tasks = False
        config.skills = []
        self._screen = None
        self._undo = None
        self._lean_track = True

    def _lean_turns_for_prompt(self) -> list[Any]:
        """The talk so far without their line now in flight (it goes again as the query)."""
        turns = list(self._lean_turns)
        if turns and getattr(turns[-1], "role", "") == "user" and turns[-1].text == self._turn_line:
            turns.pop()
        return turns

    async def _reread_once(self, detail: str) -> bool:
        """The user's Ollama server could not read the model's reply (tool markup as text): ask once more."""
        from jarvis_voice import hands, model_traits

        if self._reread or not self._last_query or not ollama_base(self._config.env):
            return False
        if self._used_tools or self._turn_spoken or hands.stop_latched():
            return False
        if not model_traits.unreadable_reply(detail) or self._client is None:
            return False
        self._reread = True
        logger.info("brain: the model server could not read the reply — asking once more")
        try:
            await self._client.query(f"{self._last_query}\n\n{REREAD_NOTE}")
        except Exception as exc:
            logger.warning(f"brain: the re-ask did not go — {exc}")
            return False
        self._arm_watchdog()
        return True

    # ── Lean mode ────────────────────────────────────────────────────────────

    async def _lean_notice(self, line: str) -> None:
        if self._lean_told or self._config.lean is None or not self._config.voice:
            return
        self._lean_told = True
        await self._emit("thinking", {"text": lean.notice(self._config.language, speaks_bangla(line))})

    def _lean_keep_reply(self) -> None:
        text = "".join(self._lean_reply).strip()
        self._lean_reply = []
        if text:
            self._lean_turns.append(lean.Turn("assistant", text))

    def _lean_turn_over(self, message: Any) -> None:
        """A lean turn ended: keep the reply, and start a fresh notebook when the window is nearly full."""
        self._lean_keep_reply()
        plan = self._config.lean
        if plan is None or self._rotating is not None:
            return
        if self._ctx_used <= plan.rotate_at and not self._lean_shrink:
            return
        if self._jobs or self.reminder_soon:
            return
        self._lean_shrink = False
        self._ready.clear()
        self._rotating = asyncio.get_running_loop().create_task(self._lean_rotate(), name="jarvis-agent-lean-rotate")

    def _lean_learn(self, detail: str) -> None:
        """A lean turn failed: when the server named its real window, remember it and rotate."""
        base = ollama_base(self._config.env)
        if base and lean.learn_from_error(base, self._config.model, detail) is not None:
            self._lean_shrink = True

    async def _lean_rotate(self) -> None:
        plan = self._config.lean
        try:
            lines = lean.trim_history(self._lean_turns, plan.history_budget or 0, plan.who)
            self._config.system_prompt = plan.prompt_with(lines)
            old, self._client = self._client, None
            if old is not None:
                await self._disconnect(old)
            self._ctx_used = self._ctx_call = 0
            if self._closed:
                return
            try:
                client = await self._open_client()
            except Exception as exc:
                self._note_lost(exc)
                await self._emit("error", {"detail": f"agent_start_failed: {self._lost}", "fatal": True})
                return
            if self._closed:
                await self._disconnect(client)
                return
            self._attach(client)
            logger.info("brain: lean — a fresh notebook with the latest lines")
        finally:
            self._rotating = None
            self._ready.set()

    def _fit_result(self, text: str) -> str:
        plan = self._config.lean
        if plan is None:
            return text
        fitted = lean.fit_tool_result(text, lean.result_room(plan, self._ctx_used, self._lean_spent))
        self._lean_spent += lean.estimate_tokens(fitted)
        return fitted

    # ── Learning (lessons / ways that worked) ────────────────────────────────

    def _learn(self, tool_name: str, content: Any) -> None:
        text = str(tool_output(content) or "")

        def work() -> None:
            try:
                _this.lessons.record(tool_name, text)
            except Exception as exc:
                logger.debug(f"brain: lesson not kept — {exc}")

        threading.Thread(target=work, name="jarvis-lesson", daemon=True).start()

    def _proc_ran(self, key: str, name: str, args: dict[str, Any]) -> None:
        if self._proc_log is not None:
            self._proc_log.ran(key, name, args, review=lambda n, a: safety.review_tool(n, a, self._config.memory_dir, self._config.cwd))

    def _proc_result(self, key: str, ok: bool, content: Any) -> None:
        if self._proc_log is not None:
            self._proc_log.result(key, ok, tool_output(content))

    def _proc_turn_over(self, ended_well: bool) -> None:
        log, self._proc_log = self._proc_log, None
        if log is None:
            return
        tainted = bool(self._taint)

        def work() -> None:
            try:
                _this.procedures.reused(log)
                found = procedures.distil(log, machine=procedures.machine_id(), tainted=tainted, ended_well=ended_well)
                if found is not None:
                    _this.procedures.remember(found)
            except Exception as exc:
                logger.debug(f"brain: way not kept — {exc}")

        threading.Thread(target=work, name="jarvis-procedure", daemon=True).start()

    # ── Turn end ─────────────────────────────────────────────────────────────

    async def _stopped_turn_over(self, message: Any) -> None:
        """The end of a stopped turn, come back after a newer line was sent: it ends that turn only.

        The brain's stream is one line of messages in order, so the first end after a stop belongs to the turn
        that was stopped. Taken for the newer line's end it closed that line's turn before its reply had begun
        (the page went back to ready, and the reply then arrived as if nobody had asked). The newer line's
        turn stays open, its timers armed; the stopped turn's output is dropped up to here and no further,
        unless the newer line was stopped as well.
        """
        self._stale_results -= 1
        self._drop_stream_tail()
        if not self._stale_results and not self._interrupted:
            self._drop_until = 0.0
        logger.info("brain: the stopped turn ended after a new line had been sent; the new line's turn goes on")
        try:
            self._observe(message, False)
        except Exception as exc:
            logger.debug(f"brain: the stopped turn's end was not read — {exc}")

    async def _on_result(self, message: Any) -> None:
        if self._stale_results and not isinstance(message, _Synthetic) and self._dropping():
            await self._stopped_turn_over(message)
            return
        self._stale_results = 0
        # Nothing the stream filters still hold may reach a later turn (a message that ended emptied them).
        self._drop_stream_tail()
        given_up = bool(self._give_up)
        failed = given_up or bool(getattr(message, "is_error", False))
        aborted = (_aborted(message) or self._interrupted) and not given_up
        text = _error_text(message) if failed else ""
        synthetic = isinstance(message, _Synthetic)
        self._settled = self._settled or not failed
        if failed and not synthetic and not self._error_told:
            if self._config.lean is not None:
                self._lean_learn(text)
            if self._resume_lost(text) and await self._start_fresh(text):
                return
            if not aborted and await self._reread_once(text):
                return
            kind = brain_ladder.classify(None, getattr(message, "api_error_status", None), text)
            if not aborted and not self._compact_failed and await self._fall_back(kind, text):
                return
        session = str(getattr(message, "session_id", "") or "")
        if session and self._config.persist and self._config.session_id and session != self._config.session_id:
            self._config.session_id = session
            await self._announce_session(resumed=False)
        if not synthetic:
            self._observe(message, failed)
            await self._record_brain_use(message, aborted)
        if not failed and not aborted and await self._retry_handed_back():
            return
        if not failed and not aborted and not synthetic and self._said_nothing():
            # A finished turn with no word and no tool call: say so, never leave them with silence.
            logger.warning("brain: the turn ended with an empty reply")
            await self._fail_turn("brain_empty_reply", EMPTY_REPLY_MESSAGE)
            return
        await self._settle_claims(silent=aborted or failed)
        self._disarm_timers()
        self._drop_until = 0.0
        await self._close_reply()
        if self._lean_track:
            try:
                self._lean_turn_over(message)
            except Exception as exc:
                logger.debug(f"brain: lean turn bookkeeping — {exc}")
        self._proc_turn_over(not failed and not aborted)
        if self._screen is not None:
            try:
                self._screen.turn_ended(aborted)
            except Exception as exc:
                logger.debug(f"brain: screen turn end — {exc}")
        if self._awaiting:
            await self._floor_decided("quiet", "other")  # the turn closed with no verdict: the moment is over
        self._clear_turn()
        if failed and not aborted and not self._error_told:
            self._error_told = True
            await self._emit("error", self._result_error(message, text))
        ring_spun, self._compacting = self._compacting, False
        if self._ctx_used or self._summarized or ring_spun:
            await self._tell_context()
        was_working, self._working = self._working, False
        status = "stopped" if aborted else "failed" if failed else "completed"
        await self._run_end(status, (self._give_up or getattr(message, "subtype", "")) if failed else "",
                            steps=getattr(message, "num_turns", 0))
        if was_working or True:
            await self._emit("turn_end", {"aborted": aborted, "steps": getattr(message, "num_turns", 0) or 0,
                                          "cost_usd": getattr(message, "total_cost_usd", None)})
        self._interrupted = False
        self._cue_turn = False

    def _said_nothing(self) -> bool:
        """Their own line got a finished turn with nothing in it: no text, no tool call.

        Not a cue or a notice (nobody asked), not "Compact now", and not with the floor gate on:
        there, staying quiet is an answer, and the app is told it by the `floor` event."""
        run = self._run
        return bool(
            self._working and not self._turn_output and not self._cue_turn
            and run is not None and run.trigger == "user"
            and self._last_query != "/compact" and not self._compacting
            and not self._config.floor
            and not self._used_tools and not self._tool_tried and not self._turn_spoken
            and not self._user_speaking and not self._closed
        )

    @staticmethod
    def _result_error(message: Any, text: str) -> dict[str, Any]:
        status = getattr(message, "api_error_status", None)
        detail = text or "agent_failed"
        if status is not None:
            detail = f"{detail} (status {status})"
        return {"detail": detail, "subtype": str(getattr(message, "subtype", "") or "")}

    def _observe(self, message: Any, failed: bool) -> None:
        label = self._brain_label()
        if not label:
            return
        kind = ""
        if failed:
            kind = brain_ladder.classify(None, getattr(message, "api_error_status", None), _error_text(message))
        try:
            brain_ladder.observe(label, not failed, kind=kind, latency_ms=getattr(message, "duration_ms", None))
        except Exception as exc:
            logger.debug(f"brain: provider health not noted — {exc}")
        if failed:
            words = f"{_error_text(message)}; {getattr(message, 'result', '') or ''}"
            brain_ladder.note_missing(label, getattr(message, "api_error_status", None), words, work=not self._config.voice)

    async def _record_brain_use(self, message: Any, aborted: bool) -> None:
        """One usage line for this turn (no prompt text). An aborted turn's spend rides with the next."""
        if aborted:
            return
        config = self._config
        meter = getattr(self, "_meter", None)
        if meter is None:
            meter = usage.CostMeter()
            try:
                self._meter = meter
            except Exception:
                pass
        ladder = list(getattr(config, "ladder", None) or [])
        rung = getattr(config, "rung", 0) or 0
        label = ladder[rung].label if ladder and 0 <= rung < len(ladder) else getattr(config, "brain_label", "")
        provider = brain_ladder.provider_of(label)
        kind = "voice_turn" if getattr(config, "voice", True) else "work"
        await asyncio.to_thread(
            usage.record_result, provider, config.model, message, kind=kind, rung=rung,
            meter=meter, client=getattr(self, "_client", None),
        )

    async def _retry_handed_back(self) -> bool:
        """Once per user turn: a handed-back call, an unsaved "remember", a typed recall or an unkept
        promise gets one engine note and the turn carries on. True = a note went."""
        if self._nudged or self._cue_turn or self._client is None or self._closed:
            return False
        note = ""
        if self._handed_back:
            name, args = self._handed_back[-1]
            note = SPEAK_FIRST_RETRY.format(tool=name, args=json.dumps(args, ensure_ascii=False)[:400])
        elif (REMEMBER_ASK.search(self._turn_line or "") and not self._memory_saved and self._can_save_memory()):
            note = REMEMBER_RETRY
        elif self._typed_recall is not None and not self._turn_spoken:
            query, found = self._typed_recall
            note = TYPED_RECALL_NOTE.format(query=query, found=found)
        elif self._config.lean is not None and await self._lean_memory_fallbacks():
            return False
        elif self._promise_nudge and self._turn_spoken and not self._nothing_heard.acting_on_nothing():
            reply = self._spoken_tail[-self._turn_spoken:]
            run = self._run
            said = promises.broke_a_promise(reply, run.tool_calls if run is not None else 0)
            if said and not (self._used_tools or self._tool_tried):
                note = promises.NUDGE.format(said=said)
        if not note:
            return False
        self._nudged = True
        self._handed_back = []
        self._typed_recall = None
        try:
            await self._client.query(note)
        except Exception as exc:
            logger.warning(f"brain: the engine note did not go — {exc}")
            return False
        self._arm_watchdog()
        return True

    async def _lean_memory_fallbacks(self) -> bool:
        """Lean: forget from their line, or save from it, when the model claimed but did not."""
        if await self._forget_from_line():
            return False
        await self._save_from_line()
        return False

    def _clear_turn(self) -> None:
        self._tools.clear()
        self._tool_started.clear()
        self._current_tool = None
        self._active_skills.clear()
        # The turn's run record (agent_runs.py) ends after this: it keeps whether outside content was read.
        if self._taint and getattr(self, "_run", None) is not None:
            self._run.outside = True
        # What was read from outside stays in the brain's context after the turn, so the mark stays too.
        if self._held_attach and taint.ATTACHED_FILE not in self._taint:
            self._taint = [*self._taint, taint.ATTACHED_FILE]
        self._held_attach = False
        self._typed_line = ""
        self._receipts = {}
        self._handed_back = []
        self._awaiting = False
        self._held = None
        self._held_prefetch = None
        self._stop_after_compact = False
        self._may_continue = False
        self._gate = "open"
        self._gate_buf = ""
        if self._undo is not None:
            ender = getattr(self._undo, "end_turn", None)
            if callable(ender):
                try:
                    ender()
                except Exception as exc:
                    logger.debug(f"brain: undo group not closed — {exc}")

    # ── The gate's final word ────────────────────────────────────────────────

    async def _review(self, name: str, args: dict[str, Any]) -> tuple[bool, str]:
        """Every tool call the model wants: (allowed, message for the model)."""
        from jarvis_voice import local_only, notes

        config = self._config
        self._tool_tried = True  # it tried to act (a promise to act is kept even if refused)
        refusal = local_only.tool_refusal(name, args)
        if refusal:
            return False, refusal
        refusal = notes.tool_refusal(name, args, config.cwd)
        if refusal:
            return False, refusal
        if self._quiet_turn:
            return False, QUIET_TOOLS
        if self._cue_turn:
            return False, CUE_TOOLS
        if self._nothing_heard.refuses(name, args):
            return False, unheard.REFUSED
        refusal = self._skill_gate(name, args) or self._persona_gate(name, args)
        if refusal:
            return False, refusal
        if config.skills_locked_dirs and safety.writes_locked_skill(name, args, config.skills_locked_dirs):
            return False, safety.SKILL_VIA_APP
        checked = self._typed_args(name, args)
        verdict = safety.review_tool(name, checked, config.memory_dir, config.cwd)
        if verdict.action == "redo":
            return False, f"NOT RUN YET: {verdict.reason}"
        if verdict.action not in ("allow", "ask"):
            self._audit_denied(name, args, verdict.reason)
            return False, _refused(verdict.reason)
        refusal = self._url_refusal(name, args)
        if refusal:
            self._audit_denied(name, {}, "web address refused (not a plain web address, or on this PC / the local network)")
            return False, refusal
        handed = self._speak_first(name, args)
        if handed:
            if not self._hold_said:
                self._hold_said = True  # the engine says a short line itself, once
                await self._engine_line("hold")
            return False, handed
        allowed, message = await self._own_permission(name, args)
        if not allowed:
            return False, message
        allowed, message = await self._approval(name, args, unlisted=verdict.action == "ask")
        if not allowed:
            return False, message
        refusal = await self._url_points_local(name, args)
        if refusal:
            self._audit_denied(name, {}, "web address refused (the name points at this PC or the local network, or could not be looked up)")
            return False, refusal
        if name in safety.SHELL_TOOLS and safety.shell_moves(name, args):
            self._moved = True
        self._note_typed(name, args)
        return True, ""

    def _audit_denied(self, name: str, args: dict[str, Any], reason: str) -> None:
        shell = name in safety.SHELL_TOOLS
        try:
            _this.audit(
                "command_blocked" if shell else "tool_denied", tool=name, reason=reason,
                command=args.get("command") if shell else None,
                path=_call_field(args, "file_path", "path", "notebook_path"),
            )
        except Exception as exc:  # the log never changes the decision
            logger.warning(f"brain: refusal not written to the security log — {exc}")

    def _speak_first(self, name: str, args: dict[str, Any]) -> str:
        """Voice: nothing said yet this turn and a slow tool: hand the call back once."""
        if self._speak_first_seq is not None:
            # After a hand-back: its own words in the same message, or its next message, let the
            # call run; until then every call of that message goes back too.
            if self._speak_first_seq != self._message_seq or self._spoke:
                self._handed_back = []
                return ""
        elif not self._config.voice or self._spoke or self._engine_spoke or self._quick_tool(name, args):
            return ""
        self._speak_first_seq = self._message_seq
        self._handed_back.append((name, dict(args)))
        return SPEAK_FIRST

    async def _own_permission(self, name: str, args: dict[str, Any]) -> tuple[bool, str]:
        """Tools that carry their own question: connectors, risky browser steps, risky keys."""
        if name.startswith(_CONNECTOR_PREFIXES):
            return await self._connector_gate(name, args)
        from jarvis_voice import browser, key_gate

        label = taint.audit_label(self._taint)
        try:
            browse_question = browser.confirm_needed(name, args)
        except Exception:
            browse_question = ""
        if browse_question:
            if not await approval.APPROVALS.ask(browse_question, taint=label):
                return False, browser.CONFIRM_DECLINED
        key_question = await key_gate.question(name, args, self._config.language, read=self._key_reader())
        if key_question:
            if not await approval.APPROVALS.ask(key_question, taint=label):
                return False, key_gate.DECLINED
        return True, ""

    def _key_reader(self) -> Any:
        """What key_gate reads to know where a key would land: the screen hands' desk, if any."""
        from jarvis_voice import key_gate

        hands = getattr(getattr(self, "_screen", None), "_hands", None)
        desk = getattr(hands, "reads", None) if hands is not None else None
        if desk is None:
            return lambda: key_gate.NOWHERE
        return lambda: key_gate.read_place(desk)

    async def _approval(self, name: str, args: dict[str, Any], unlisted: bool = False) -> tuple[bool, str]:
        """The approval question this call needs, if any (irreversible, Git, power, upload, taint).
        `unlisted`: the safety tables do not allow this tool by name, so it is asked about every time."""
        config = self._config
        command = str(args.get("command") or args.get("text") or "")
        kind = ""
        question = ""
        if config.approve_irreversible and not approval.full_trust(config.approvals_mode):
            question = safety.approval_summary(name, args, config.memory_dir)
        git_kind = safety.destructive_git(name, args, config.cwd, self._moved)
        if git_kind:
            kind = git_kind
            question = question or safety.git_summary(name, args, config.cwd, moved=self._moved)
        if safety.power_action(name, args):
            kind = kind or safety.KIND_POWER
            question = question or safety.approval_summary(name, args, config.memory_dir) or f"{safety.KIND_POWER}: {command[:200]}"
        sending = safety.sends_off_pc(name, args)
        if sending:
            kind = kind or sending
            question = question or safety.send_summary(name, args)
        # Outbound-data guard (outbound.py; [agent] outbound_guard, on by default): a call that reaches
        # outside the PC with a key, an encoded block or a local file asks, in Full trust too.
        outgoing = ""
        if getattr(config, "outbound_guard", True):
            from jarvis_voice import outbound

            outgoing = outbound.check(name, args)
            if outgoing:
                kind = kind or safety.SEND_OFF_PC
                question = question or outbound.summary(name, outgoing)
        # Round 3 (consent.py; [agent] screen_consent): the first picture of the screen for a cloud
        # model asks, once per provider. A model on this PC or the local network never asks.
        looking = ""
        if name == _LOOK_TOOL and getattr(config, "screen_consent", False) and not question:
            from jarvis_voice import consent, local_only

            base = ollama_base(getattr(config, "env", None))
            if not (base and local_only.is_local_url(base)):
                # Through Jarvis Cloud the picture goes to the gateway, whatever model answers there.
                through_cloud = "x-jarvis-purpose" in str((getattr(config, "env", None) or {}).get("ANTHROPIC_CUSTOM_HEADERS") or "")
                brain_name = "jarvis-cloud" if through_cloud else getattr(config, "brain_label", "")
                to = consent.destination(brain_name)
                if not consent.given(consent.SCREEN_TO_MODEL, to):
                    looking = to
                    question = consent.screen_question(brain_name)
        kind = kind or safety.irreversible(name, args, config.memory_dir)
        if unlisted:
            question = question or safety.tool_question(name, args)
        tainted = list(self._taint)
        strange: list[str] = []
        if tainted:
            # After untrusted content the question says why it is asked. A send is asked about even
            # where the gated list lets the call through (typing on a screen that was only read).
            action = taint.gated_action(name, args, self._safe_dirs(), tainted, self._prompt_files(), config.memory_card)
            if not action and sending:
                action = f"send: {_clip(command, 200)}"
            if not outgoing and getattr(config, "outbound_guard", True):
                # R4-URL-11: a search made after outside content that carries more than a search.
                from jarvis_voice import outbound

                outgoing = outbound.query_payload(name, args)
                if outgoing:
                    kind = kind or safety.SEND_OFF_PC
            if not action and outgoing:
                action = f"send {outgoing} off this PC ({_clip(name, 60)})"
            if not action and unlisted:
                asked = safety.tool_question(name, args)
                action = asked[:1].lower() + asked[1:]
            # Round 4 (url_gate.py): an address to fetch or open that neither the user nor a tool
            # result gave. The content that was read may be naming the place and what to carry there.
            from jarvis_voice import url_gate

            strange = url_gate.unknown(name, args, self._known_urls())
            if not action and strange:
                kind = kind or url_gate.KIND
                action = url_gate.question_action(strange)
            if action:
                question = taint.summary(tainted, action, kind)
        if not question:
            return True, ""
        label = taint.audit_label(tainted) if tainted else ""
        if await approval.APPROVALS.ask(question, taint=label):
            if looking:
                from jarvis_voice import consent

                consent.record(consent.SCREEN_TO_MODEL, looking)
            for url in strange:
                self._known_urls().add(url)  # their yes makes it an address they gave
            return True, ""
        logger.info(f"brain: {name} not approved on screen")
        if looking:
            from jarvis_voice import consent

            return False, consent.DECLINED
        return False, taint.REFUSED if tainted else approval.DECLINED

    def _skill_gate(self, name: str, args: dict[str, Any]) -> str:
        """Every skill active this turn must allow the tool."""
        from jarvis_voice import skill_perms

        if not self._active_skills:
            return ""
        in_memory = in_memory_dir(_call_field(args, "file_path", "path") or "", self._config.memory_dir)
        for skill, perms in self._active_skills.items():
            ok, reason = skill_perms.allowed(name, perms, in_memory=in_memory)
            if not ok:
                try:
                    _this.audit("tool_denied", tool=name, reason=reason, skill=skill,
                                command=args.get("command"), path=_call_field(args, "file_path", "path", "notebook_path"))
                except Exception:  # the log never changes the decision
                    pass
                return skill_perms.denial(skill, perms, reason)
        return ""

    def _persona_gate(self, name: str, args: dict[str, Any]) -> str:
        """The character's own tool limit (plan A4)."""
        from jarvis_voice import skill_perms

        perms = list(self._config.persona_tools or [])
        if not perms:
            return ""
        in_memory = in_memory_dir(_call_field(args, "file_path", "path") or "", self._config.memory_dir)
        ok, reason = skill_perms.allowed(name, perms, in_memory=in_memory)
        if ok:
            return ""
        try:
            _this.audit("tool_denied", tool=name, reason=reason, character=True)
        except Exception:
            pass
        listed = ", ".join(p for p in skill_perms.clean(perms) if p != skill_perms.NONE) or "use no tools"
        return f"NOT ALLOWED: This character is only allowed to: {listed}; {reason}. {_PERSONA_TAIL}"

    # ── Screen prefetch (F14) ────────────────────────────────────────────────

    def _prefetch_screen(self, line: str, *, mid_job: bool, retry: bool) -> bool:
        """Start a screen grab for this line when nothing speaks against it. True = one started."""
        screen = getattr(self, "_screen", None)
        if screen is None or getattr(self, "_closed", False):
            return False
        try:
            if not screen.prefetch_on():
                return False
        except Exception:
            return False
        from jarvis_voice import identity_gate, local_only, prefetch, skill_perms

        config = self._config
        base = ollama_base(getattr(config, "env", None))
        guard = getattr(self, "_nothing_heard", None)
        try:
            nothing = bool(guard is not None and guard.enabled and unheard.is_content_free(line, guard.languages))
        except Exception:
            nothing = False
        allowed = True
        perms = list(getattr(config, "persona_tools", None) or [])
        if perms and not skill_perms.allowed(prefetch.SCREENSHOT_TOOL, perms)[0]:
            allowed = False
        for skill_list in (getattr(self, "_active_skills", None) or {}).values():
            if not skill_perms.allowed(prefetch.SCREENSHOT_TOOL, skill_list)[0]:
                allowed = False
        people = bool(getattr(identity_gate.GATE, "_on", False))
        why = prefetch.refusal(
            mid_job=mid_job, cue=is_opening_cue(line), retry=retry, local_only=local_only.active(),
            local_brain=bool(base) and local_only.is_local_url(base), people=people, screen_allowed=allowed,
            undecided=bool(getattr(config, "floor", False) and getattr(self, "_awaiting", False)), nothing_heard=nothing,
        )
        if why:
            logger.debug(f"brain: no screen prefetch — {why}")
            return False
        try:
            return bool(screen.prefetch())
        except Exception as exc:
            logger.debug(f"brain: screen prefetch failed — {exc}")
            return False


class _Synthetic:
    """A result made by the engine itself (a give-up or a failed start), shaped like the SDK's."""

    def __init__(self, kind: str, text: str = "") -> None:
        self.subtype = kind
        self.is_error = True
        self.errors = [text or kind]
        self.result = ""
        self.session_id = ""
        self.terminal_reason = ""
        self.num_turns = 0
        self.total_cost_usd = None
        self.duration_ms = 0
        self.usage = {}
        self.api_error_status = None


def attached_in(line: str) -> bool:
    return "[Attached from the chat box" in str(line or "")


def _loop_running() -> bool:
    try:
        asyncio.get_running_loop()
        return True
    except RuntimeError:
        return False
