"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

"Your world": a short daily brief. The user's chosen brain runs through the Claude Agent SDK; it
may look at the account's memory notes (Read, Glob and Grep only) and call ``web_search``, a tool
served inside this process that hands each query to the app. The app's main process does the
searching, so no search key ever reaches the engine. The brain ends with a JSON brief for the app.

Both background minds share some plumbing, which lives here and is borrowed by ``soul.py``: run
names, the "is this path under that folder" test, the read guard, and the tally of one answer.
"""

from __future__ import annotations

import os
import time
import asyncio
import secrets
import contextlib
from dataclasses import dataclass, field

from loguru import logger
import claude_agent_sdk

from jarvis_voice.visual import classify, route_missing
from jarvis_voice.config import (
    ConfigError,
    work_settings,
    confined_memory_dir,
    agent_thinking,
    agent_home,
)
from jarvis_voice import usage as usage_log
from jarvis_voice import local_only, host, bg_gate

# Purpose header for the Cloud gateway.
PURPOSE = "world"
# Size limits on the request.
MAX_SYSTEM_CHARS = 20_000
MAX_PROMPT_CHARS = 60_000
# Most searches one brief may make.
MAX_SEARCHES = 5
# Turns and note reads for one brief.
MAX_TURNS = 48
MAX_READS = 40
# How hard the brain thinks, and its longest answer.
EFFORT = "medium"
MAX_OUTPUT_TOKENS = 6000
# Clocks: the whole brief, and one search.
RUN_TIMEOUT_SECS = 300.0
SEARCH_TIMEOUT_SECS = 75.0
# A query is cut to this length.
MAX_QUERY_CHARS = 160
# What the app sends back for one search.
MAX_SEARCH_TEXT_CHARS = 6000
MAX_SOURCES_PER_SEARCH = 10
# Numbered sources over the whole brief, and the shown part of each link.
MAX_SOURCES = 60
MAX_SOURCE_SHOWN_CHARS = 90
# The brief itself.
MAX_BRIEF_CHARS = 24_000
MAX_MEMORY_DIR_CHARS = 1024

# Note reading tools.
READ_TOOLS = ("Read", "Glob", "Grep")
# The in-process MCP server and its one tool.
SERVER = "world"
SEARCH_TOOL = "web_search"
SEARCH_TOOL_FULL = "mcp__" + SERVER + "__" + SEARCH_TOOL

# What the brain is told when a call is turned away.
SEARCH_LIMIT_TEXT = "Search limit reached for this brief. Write the brief now from what you already found."
READ_LIMIT_TEXT = "You have read enough of the notes. Search the web now, then write the brief."
OUTSIDE_MEMORY = "You can only read inside the memory folder. Read the notes there, then search the web."
NO_OTHER_TOOLS = "This brief only reads the memory folder and searches the web."

# The search tool's own description and replies.
_SEARCH_DESCRIPTION = (
    "Search the live web for something happening in the world right now. One focused, public topic per call. "
    "Returns a short answer and the source links."
)
_NO_QUERY = "query is required."
_SEARCH_LATE = "The search did not answer in time. Carry on with what you have."
_SEARCH_BROKEN = "The search did not work."
_SEARCH_ABANDONED = "The brief stopped before this search finished."
_NOTHING_FOUND = "No results found."

_LONGEST_RUN_NAME = 64
# Whole-number usage fields copied from the result message.
_USAGE_KEYS = ("input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")


def _need_object(body_in):
    """Refuse a request body that is not a JSON object (a 400 for the server)."""
    if isinstance(body_in, dict):
        return
    raise ConfigError("bad_request", "a JSON object is required")


def _squash(raw_val2):
    return " ".join(str(raw_val2 or "").split())


def _run_name(raw_in):
    """A run id from the app: 1-64 letters, digits, '-' or '_'. Anything else is a bad request."""
    run_name = str(raw_in or "").strip()
    valid = run_name and len(run_name) <= _LONGEST_RUN_NAME and all(chx.isalnum() or chx in "-_" for chx in run_name)
    if not valid:
        raise ConfigError("bad_request", "run: a short name is required (letters, digits, - _)")
    return run_name


def _resolved(fs_path):
    return os.path.normcase(os.path.realpath(str(fs_path))).rstrip("\\/")


def inside(fs_path, root_dir):
    """True when ``path``, with links followed, is ``root`` or lies somewhere under it."""
    if not fs_path or not root_dir:
        return False
    try:
        real_path, real_root = _resolved(fs_path), _resolved(root_dir)
    except (TypeError, ValueError, OSError):
        return False
    if real_path == "" or real_root == "":
        return False
    return real_path == real_root or real_path.startswith(real_root + os.sep)


def _climbs(glob_pat):
    return ".." in glob_pat.replace("\\", "/").split("/")


def _read_refusal(run_name, tool_args, memory_dir, outside_text):
    """Why a Read, Glob or Grep call would leave the memory folder ('' when it stays in)."""
    if run_name == "Read":
        read_path = tool_args.get("file_path")
        return "" if inside(read_path, memory_dir) else outside_text
    mem_dir = tool_args.get("path")
    if mem_dir and not inside(mem_dir, memory_dir):
        return outside_text
    if run_name != "Glob":
        return ""
    glob_pat = str(tool_args.get("pattern") or "")
    return outside_text if (os.path.isabs(glob_pat) or _climbs(glob_pat)) else ""


def _shown_name(tool_args, limit):
    """The short label of a read step: the last part of the path or pattern."""
    raw_path = tool_args.get("file_path") or tool_args.get("pattern") or tool_args.get("path") or ""
    clean_path = str(raw_path).replace("\\", "/").rstrip("/")
    return os.path.basename(clean_path)[:limit]


def _hook_reply(ok_dir, reason=""):
    verdict = {"permissionDecision": "allow" if ok_dir else "deny", "hookEventName": "PreToolUse"}
    if not ok_dir:
        verdict["permissionDecisionReason"] = reason
    return {"hookSpecificOutput": verdict}


def _permission(ok_dir, reason):
    if not ok_dir:
        return claude_agent_sdk.PermissionResultDeny(message=reason)
    return claude_agent_sdk.PermissionResultAllow()


def _free_bridge(conf_obj):
    """True for a free Gemini key behind the local bridge, whose reported cost means nothing."""
    return conf_obj.brain.provider == "gemini" and not conf_obj.is_cloud


def _whole_numbers(raw_in):
    if not isinstance(raw_in, dict):
        return {}
    return {key: raw_in[key] for key in _USAGE_KEYS if type(raw_in.get(key)) is int}


@dataclass
class _Answer:
    """What one background thought produced, built up message by message."""

    turns: int = 0
    text: str = ""
    failed: str = ""
    detail: str = ""
    result: object = None
    cost: object = None
    usage: object = None

    def _fail(self, code, words):
        if not self.failed:
            self.failed = code
            self.detail = words[:300]

    def _assistant(self, msg, on_text):
        self.turns += 1
        msg_blocks = msg.content
        text_out = "".join(b.text for b in msg_blocks if isinstance(b, claude_agent_sdk.TextBlock)).strip()
        if msg.error:
            if not self.failed:
                self._fail(classify(text_out, str(msg.error)), text_out)
            return
        if any(isinstance(b, claude_agent_sdk.ToolUseBlock) for b in msg_blocks):
            # It went on to use a tool: the words so far were not the answer.
            self.text = ""
        elif text_out:
            self.text = text_out
            if on_text is not None:
                on_text()

    def _result(self, msg, free_route):
        self.result = msg
        if msg.is_error and not self.failed:
            err_texts = "; ".join(str(e) for e in (msg.errors or []))
            exc_text = err_texts or str(msg.result or "") or str(msg.subtype or "")
            self._fail(classify(exc_text), exc_text)
        if not free_route and msg.total_cost_usd is not None:
            self.cost = msg.total_cost_usd
        self.usage = _whole_numbers(msg.usage) or None

    def take(self, msg, free_route, on_text=None):
        if isinstance(msg, claude_agent_sdk.AssistantMessage):
            self._assistant(msg, on_text)
        elif isinstance(msg, claude_agent_sdk.ResultMessage):
            self._result(msg, free_route)


async def _hang_up(client, tag):
    """Disconnect the SDK client, giving it five seconds; never raises."""
    if client is not None:
        try:
            await asyncio.wait_for(client.disconnect(), timeout=5)
        except BaseException as exc:  # noqa: BLE001 - closing never fails a run
            logger.debug(f"{tag}: disconnect went wrong: {exc!r}")


async def _interrupt(client, tag):
    """Ask the SDK client to stop, giving it three seconds; never raises."""
    if client is not None:
        try:
            await asyncio.wait_for(client.interrupt(), timeout=3)
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"{tag}: interrupt went wrong: {exc!r}")


def _cancel_next_step(task):
    """Cancel a task one loop step later. A task cancelled before its first step never runs its
    clean-up (and so never reports), so it first gets that one step."""
    if task is not None and not task.done():
        asyncio.get_running_loop().call_soon(lambda: task.done() or task.cancel())


async def _log_usage(conf_obj, result, usage_kind, permitted):
    """Note the token numbers of a finished thought (off the event loop; never raises)."""
    if result is None:
        return
    brain_cfg = conf_obj.brain
    try:
        await asyncio.to_thread(usage_log.record_result, brain_cfg.provider, brain_cfg.model, result, kind=usage_kind, ok=permitted)
    except Exception as exc:  # noqa: BLE001
        logger.debug(f"usage ({usage_kind}) not recorded: {exc!r}")


def review(run_name, tool_args, memory_dir, searches, max_searches, reads=0):
    """May the brief's brain make this tool call? (allowed, reason when not)."""
    if run_name == SEARCH_TOOL_FULL:
        if searches >= max_searches:
            return False, SEARCH_LIMIT_TEXT
        return True, ""
    if not memory_dir or run_name not in READ_TOOLS:
        return False, NO_OTHER_TOOLS
    if reads >= MAX_READS:
        return False, READ_LIMIT_TEXT
    refusal = _read_refusal(run_name, tool_args if isinstance(tool_args, dict) else {}, memory_dir, OUTSIDE_MEMORY)
    return refusal == "", refusal


def world_workspace():
    """``<agent home>/world``, made when missing."""
    folder_path = os.path.join(agent_home(), "world")
    if not os.path.isdir(folder_path):
        os.makedirs(folder_path, exist_ok=True)
    return folder_path


@dataclass
class _Run:
    """One brief in flight."""

    id: str
    memory_dir: str = ""
    max_searches: int = MAX_SEARCHES
    # Counters.
    searches: int = 0
    reads: int = 0
    turns: int = 0
    stopped: bool = False
    began: float = field(default_factory=time.monotonic)
    client: object = None
    task: object = None
    # Search calls waiting for the app, by call id.
    waiting: dict = field(default_factory=dict)
    # Link -> its number in this brief, and the numbered links in order.
    numbers: dict = field(default_factory=dict)
    sources: list = field(default_factory=list)


_runs = {}


def _emit(brief, usage_kind, **more_opts):
    host.emit("world", run=brief.id, kind=usage_kind, **more_opts)


def _tool_text(text, failed=False):
    out = {"content": [{"text": text, "type": "text"}]}
    if failed:
        out["is_error"] = True
    return out


def _number_for(brief, link, link_title):
    """The number this link has in the brief (new links get the next one); None when full."""
    num = brief.numbers.get(link)
    if num is not None:
        return num
    if len(brief.sources) >= MAX_SOURCES:
        return None
    brief.sources.append({"uri": link, "title": link_title})
    brief.numbers[link] = len(brief.sources)
    return brief.numbers[link]


def _number_sources(brief, results):
    """Number each https source for this brief (the first number sticks) and list them."""
    src_lines = []
    for src in results:
        link = str(src.get("uri") or "") if isinstance(src, dict) else ""
        if not link.startswith("https://"):
            continue
        link_title = str(src.get("title") or "")
        num_for = _number_for(brief, link, link_title)
        if num_for is not None:
            src_lines.append(f"[{num_for}] {link_title or 'source'} — {link[:MAX_SOURCE_SHOWN_CHARS]}")
    return src_lines


async def _ask_app(brief, q_text):
    """Send one search to the app and wait for its answer (or a stand-in when it is late)."""
    call_id = secrets.token_hex(8)
    fut = asyncio.get_running_loop().create_future()
    brief.waiting[call_id] = fut
    _emit(brief, "search", id=call_id, query=q_text, n=brief.searches)
    try:
        return await asyncio.wait_for(fut, timeout=SEARCH_TIMEOUT_SECS)
    except asyncio.TimeoutError:
        return {"ok": False, "text": _SEARCH_LATE}
    finally:
        brief.waiting.pop(call_id, None)


def _search_tool(brief):
    @claude_agent_sdk.tool(SEARCH_TOOL, _SEARCH_DESCRIPTION, {"query": str})
    async def web_search(tool_args):
        raw_q = tool_args.get("query") if isinstance(tool_args, dict) else None
        q_text = _squash(raw_q)[:MAX_QUERY_CHARS].rstrip()
        if q_text == "":
            return _tool_text(_NO_QUERY, failed=True)
        if brief.searches >= brief.max_searches:
            return _tool_text(SEARCH_LIMIT_TEXT, failed=True)
        brief.searches += 1
        answer_in = await _ask_app(brief, q_text)
        reply_text = str(answer_in.get("text") or "")
        if not answer_in.get("ok"):
            return _tool_text(reply_text or _SEARCH_BROKEN, failed=True)
        src_lines = _number_sources(brief, answer_in.get("sources") or [])
        result_text = reply_text.strip() or _NOTHING_FOUND
        if src_lines:
            result_text = result_text + "\n\nSources:\n" + "\n".join(src_lines)
        return _tool_text(result_text)

    return web_search


def _world_stderr(line):
    logger.debug("claude[world]: " + line.rstrip()[:400])


def options_for(conf_obj, sys_prompt, run):
    """Claude Code options for one brief: memory read tools and web_search, behind a hook that fails closed."""
    from jarvis_voice.pipeline import agent_env

    brief = run

    def judge(tool_id, tool_args):
        permitted, refusal = review(tool_id, tool_args, brief.memory_dir, brief.searches, brief.max_searches, brief.reads)
        if permitted and tool_id in READ_TOOLS:
            brief.reads += 1
            label_txt = _shown_name(tool_args if isinstance(tool_args, dict) else {}, 80)
            _emit(brief, "step", tool="read", detail=label_txt, n=brief.reads)
        return permitted, refusal

    async def pre_tool_use(data, _tool_use_id, _context):
        result_text = data if isinstance(data, dict) else {}
        return _hook_reply(*judge(str(result_text.get("tool_name") or ""), result_text.get("tool_input") or {}))

    async def can_use_tool(tool_id, tool_args, _context):
        return _permission(*judge(tool_id, tool_args or {}))

    model_name = conf_obj.brain.model
    child_env = {**agent_env(conf_obj, agent_home()), "CLAUDE_CODE_MAX_OUTPUT_TOKENS": str(MAX_OUTPUT_TOKENS)}
    search_server = claude_agent_sdk.create_sdk_mcp_server(name=SERVER, version="1.0.0", tools=[_search_tool(brief)])
    more_opts = {}
    think_cfg = agent_thinking(model_name, EFFORT)
    if think_cfg is not None:
        more_opts["thinking"] = think_cfg
    return claude_agent_sdk.ClaudeAgentOptions(
        cwd=brief.memory_dir or world_workspace(),
        env=child_env,
        model=model_name,
        effort=EFFORT,
        max_turns=MAX_TURNS,
        tools=list(READ_TOOLS) if brief.memory_dir else [],
        mcp_servers={SERVER: search_server},
        hooks={"PreToolUse": [claude_agent_sdk.HookMatcher(on_failure="block", hooks=[pre_tool_use])]},
        can_use_tool=can_use_tool,
        permission_mode="default",
        setting_sources=[],
        system_prompt={"prompt": sys_prompt, "type": "custom", "snapshot": False},
        extra_args={"no-session-persistence": None},
        stderr=_world_stderr,
        **more_opts,
    )


def _memory_dir(raw_in):
    """The notes folder the brief may read: '' when none was given; any other folder is refused."""
    if str(raw_in or "").strip() == "":
        return ""
    ok_dir = confined_memory_dir(raw_in)
    if ok_dir:
        return ok_dir
    raise ConfigError("memory_dir_refused", "memory_dir: only the app's own account memory folder is allowed")


def _search_budget(raw_in):
    try:
        asked_n = int(raw_in or MAX_SEARCHES)
    except (ValueError, TypeError):
        asked_n = MAX_SEARCHES
    return min(MAX_SEARCHES, max(1, asked_n))


def _request(body_in):
    """Checked parts of a brief request: (system, prompt, settings, memory folder, search budget)."""
    sys_text = str(body_in.get("system") or "").strip()
    if not sys_text or len(sys_text) > MAX_SYSTEM_CHARS:
        raise ConfigError("bad_request", f"system: 1–{MAX_SYSTEM_CHARS} characters")
    user_text = str(body_in.get("prompt") or "").strip()
    if not user_text:
        raise ConfigError("bad_request", "prompt is required")
    conf = work_settings(body_in.get("config"))
    conf.brain.thinking = EFFORT
    if conf.is_cloud:
        conf.cloud.purpose = PURPOSE
    search_cap = _search_budget(body_in.get("max_searches"))
    return sys_text, user_text[:MAX_PROMPT_CHARS], conf, _memory_dir(body_in.get("memory_dir")), search_cap


def _local_only_asked(body_in):
    conf = body_in.get("config")
    return isinstance(conf, dict) and conf.get("local_only") is True


async def run(body_in):
    """POST /world/run: start one brief in the background and reply at once."""
    _need_object(body_in)
    run_name = _run_name(body_in.get("run"))
    lo_refusal = local_only.world_refusal(_local_only_asked(body_in))
    if lo_refusal is not None:
        return lo_refusal
    sys_text, user_text, conf, mem_dir, search_cap = _request(body_in)
    refusal_code = route_missing(conf) or ("duplicate" if run_name in _runs else "") or bg_gate.refuse("world", conf)
    if refusal_code:
        return {"ok": False, "code": refusal_code}
    for older in list(_runs):
        await stop(older)
    new_brief = _runs[run_name] = _Run(id=run_name, memory_dir=mem_dir, max_searches=search_cap)
    ev_loop = asyncio.get_running_loop()
    new_brief.task = ev_loop.create_task(_drive(new_brief, conf, sys_text, user_text), name="jarvis-world-" + run_name)

    async def stop_cb():
        return await stop(run_name)

    bg_gate.job_started("world", run_name, conf, stop_cb)
    return {"ok": True, "run": run_name, "memory": bool(mem_dir)}


async def _converse(brief, conf_obj, sys_prompt, prompt, reply_state):
    free_route = _free_bridge(conf_obj)

    def wrote():
        _emit(brief, "step", tool="write", detail="", n=0)

    brief.client = claude_agent_sdk.ClaudeSDKClient(options=options_for(conf_obj, sys_prompt, brief))
    await brief.client.connect()
    _emit(brief, "started", memory=bool(brief.memory_dir))
    async with asyncio.timeout(RUN_TIMEOUT_SECS):
        await brief.client.query(prompt)
        async for msg in brief.client.receive_response():
            reply_state.take(msg, free_route, wrote)


def _release_searches(brief):
    """Answer every search still waiting, so no tool call hangs after the brief ends."""
    for fut in list(brief.waiting.values()):
        if not fut.done():
            fut.set_result({"ok": False, "text": _SEARCH_ABANDONED})
    brief.waiting.clear()


async def _drive(brief, conf_obj, sys_prompt, prompt):
    reply_state = _Answer()
    end_state, err_code, detail = "done", "", ""
    try:
        await _converse(brief, conf_obj, sys_prompt, prompt, reply_state)
        if reply_state.failed:
            end_state, err_code, detail = "failed", reply_state.failed, reply_state.detail
        elif not reply_state.text:
            end_state, err_code = "failed", "empty"
    except asyncio.CancelledError:
        end_state = "stopped"
    except TimeoutError:
        if brief.stopped:
            end_state = "stopped"
        else:
            end_state, err_code = "failed", "timeout"
    except Exception as exc:  # noqa: BLE001 - every ending is reported as "done"
        if brief.stopped:
            end_state = "stopped"
        else:
            exc_text = f"{type(exc).__name__}: {exc}"
            end_state, detail = "failed", exc_text[:300]
            err_code = "engine_failed" if brief.client is None else classify(exc_text)
    finally:
        brief.turns = reply_state.turns
        _runs.pop(brief.id, None)
        bg_gate.job_ended("world", brief.id)
        _release_searches(brief)
    await _report(brief, conf_obj, reply_state, end_state, err_code, detail)
    await _hang_up(brief.client, f"World[{brief.id}]")


async def _report(brief, conf_obj, reply_state, end_state, err_code, detail):
    await _log_usage(conf_obj, reply_state.result, "brief", end_state == "done")
    elapsed_ms = int((time.monotonic() - brief.began) * 1000)
    done_fields = dict(status=end_state, ms=elapsed_ms, turns=brief.turns, reads=brief.reads, searches=brief.searches)
    done_fields.update(error=err_code, detail=detail, sources=[dict(srcd) for srcd in brief.sources])
    done_fields["text"] = reply_state.text[:MAX_BRIEF_CHARS] if end_state == "done" else ""
    if reply_state.cost is not None:
        done_fields["cost_usd"] = reply_state.cost
    _emit(brief, "done", **done_fields)
    refusal = f" [{err_code}]" if err_code else ""
    logger.info(
        f"World[{brief.id}] ended {end_state}{refusal}: {brief.reads} read, {brief.searches} searched, "
        f"{brief.turns} turns in {elapsed_ms} ms"
    )


def _clean_sources(raw_in):
    if not isinstance(raw_in, list):
        return []
    src_items = [src for src in raw_in if isinstance(src, dict)][:MAX_SOURCES_PER_SEARCH]
    return [
        {"title": _squash(str(src.get("title") or "")[:160]), "uri": str(src.get("uri") or "")[:2000]}
        for src in src_items
    ]


def search_result(body_in):
    """POST /world/search-result: the app's answer to one "search" event."""
    _need_object(body_in)
    brief = _runs.get(_run_name(body_in.get("run")))
    fut = None if brief is None else brief.waiting.get(str(body_in.get("id") or ""))
    if fut is None or fut.done():
        return False
    fut.set_result({
        "sources": _clean_sources(body_in.get("sources")),
        "text": str(body_in.get("text") or "")[:MAX_SEARCH_TEXT_CHARS],
        "ok": bool(body_in.get("ok")),
    })
    return True


async def stop(run_id):
    """POST /world/stop (also a newer brief or the user's turn): end a brief that is running."""
    live_brief = _runs.get(_run_name(run_id))
    if live_brief is not None:
        live_brief.stopped = True
        await _interrupt(live_brief.client, f"World[{live_brief.id}]")
        _cancel_next_step(live_brief.task)
    return live_brief is not None


def status():
    return {"runs": [dict(run=b.id, searches=b.searches, reads=b.reads) for b in _runs.values()]}


async def close_all():
    """At shutdown: stop every brief and wait for each to finish."""
    for run_name in list(_runs):
        with contextlib.suppress(ConfigError):
            await stop(run_name)
    tasks_left = [b.task for b in list(_runs.values()) if b.task is not None]
    if tasks_left:
        await asyncio.gather(*tasks_left, return_exceptions=True)
