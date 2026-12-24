"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

The soul: a quiet second mind that runs while the app is open. A "moment" glances over the
account's memory notes, may add what it noticed, and ends with a JSON verdict for the app (keep
still, say something, take a look). A "sleep", once a day while the user is away, sorts the day
into notes and keeps a diary.

Claude Code (through the Agent SDK) does the thinking. The soul may only Read, Glob, Grep, Write
and Edit in its memory folder; a PreToolUse hook that blocks on its own failure holds that line.
Notes are never lost: an existing note is copied to a backup folder the soul cannot reach before
it changes, and a write that would cut a note down a lot is turned away.
"""

from __future__ import annotations

import os
import re
import time
import shutil
import base64
import asyncio
import binascii
import contextlib
from datetime import datetime, timedelta
from pathlib import Path
from dataclasses import dataclass, field

from loguru import logger
import claude_agent_sdk

from jarvis_voice import host, sight, lite, bg_gate
from jarvis_voice.visual import classify, route_missing
from jarvis_voice.agent_config import memory_options
from jarvis_voice.config import (
    ConfigError,
    work_settings,
    confined_memory_dir,
    agent_thinking,
    agent_home,
)
from jarvis_voice.world import (
    inside,
    _Answer,
    _need_object,
    _run_name,
    _shown_name,
    _read_refusal,
    _hook_reply,
    _permission,
    _free_bridge,
    _log_usage,
    _hang_up,
    _interrupt,
    _cancel_next_step,
)

# Sent as the purpose header to the Cloud gateway.
PURPOSE = "awareness"
# The system prompt travels on the Windows command line (about 32k), so it stays well under that.
MAX_SYSTEM_CHARS = 24_000
MAX_PROMPT_CHARS = 60_000
# Longest memory folder path accepted.
MAX_MEMORY_DIR_CHARS = 1024
# Pictures: one screen and up to three camera frames,
MAX_IMAGES = 4
# each at most this much base64,
MAX_IMAGE_B64_CHARS = 4_000_000
# in one of these formats.
IMAGE_TYPES = ("image/jpeg", "image/png", "image/webp")
# The light model on the user's own Anthropic key ...
SOUL_MODEL_ANTHROPIC = "claude-haiku-5-5"
# ... and the same model through OpenRouter.
SOUL_MODEL_OPENROUTER = "anthropic/claude-haiku-5.5"


@dataclass(frozen=True)
class Mode:
    # Thinking effort handed to the SDK.
    effort: str
    # Turns, reads and writes allowed in one thought.
    max_turns: int
    max_reads: int
    max_writes: int
    # Longest single heard from the model.
    max_output_tokens: int
    # Clock on the whole thought.
    timeout_secs: float


MODES = {
    # A short glance.
    "moment": Mode("low", 14, 8, 4, 2000, 90.0),
    # The nightly tidy-up.
    "sleep": Mode("medium", 48, 40, 16, 8000, 300.0),
}

# The only tools there are.
READ_TOOLS = ("Read", "Glob", "Grep")
# Writing goes through two tools only.
WRITE_TOOLS = ("Write", "Edit")
TOOLS = (*READ_TOOLS, *WRITE_TOOLS)

# A rewrite may not drop below half the old size,
SHRINK_FLOOR = 0.5
# and an edit replacing this many characters counts as a big cut.
ERASE_CHARS = 300
# Backup day folders are kept this long.
BACKUP_DAYS = 30
# Longest note the soul may write.
MAX_NOTE_CHARS = 40_000

# Refusal texts the model reads.
OUTSIDE_MEMORY = "You can only read and write inside your memory folder."
NO_OTHER_TOOLS = "You only have your memory: Read, Glob, Grep, Write and Edit inside the memory folder."
ONLY_NOTES = "You can only write Markdown notes (.md) in your memory folder, not hidden files or other file types."
NO_ERASING = (
    "You never erase memories. Do not shorten a note or remove a big part of it — add to it, merge, or correct a detail instead."
)
READ_LIMIT_TEXT = "You have read enough for this moment. Decide now with what you know."
WRITE_LIMIT_TEXT = "You have written enough for now. Finish with what you have."
NOTE_TOO_LONG = "That note would be too long. Keep notes short; start a new note for a new subject."
_BACKUP_FAILED = "Your memory could not be saved safely right now. Do not write; carry on without it."

_BACKUP_DIR_NAME = ".soul-backup"
_DAY = "%Y-%m-%d"
_PICTURE_URL = re.compile(r"data:([^;,]+);base64,(.*)", re.DOTALL)


@dataclass
class _Run:
    """Bookkeeping for one thought in flight."""

    id: str
    mode: str
    memory_dir: str = ""
    # Counters the guard reads.
    reads: int = 0
    writes: list = field(default_factory=list)
    turns: int = 0
    stopped: bool = False
    # Clocks: monotonic for the duration, wall time for checking writes on disk.
    began: float = field(default_factory=time.monotonic)
    # (set from the wall clock)
    started_wall: float = field(default_factory=time.time)
    client: object = None
    task: object = None


_runs = {}


def _under(fs_path, memory_dir):
    """Path relative to the memory folder, links resolved; '' when that cannot be worked out."""
    try:
        return os.path.relpath(os.path.realpath(fs_path), os.path.realpath(memory_dir))
    except (ValueError, OSError):
        return ""


def _is_note(fs_path, memory_dir):
    """True for a visible .md file (no part of its path under the folder starts with a dot)."""
    if not fs_path.lower().endswith(".md"):
        return False
    pieces = [part_s for part_s in _under(fs_path, memory_dir).replace("\\", "/").split("/") if part_s]
    if not pieces:
        return False
    return all(not part_s.startswith(".") for part_s in pieces)


def _current_text(fs_path):
    """What the note holds now ('' when it does not exist or cannot be read)."""
    note_path = Path(fs_path)
    try:
        return note_path.read_text(encoding="utf-8", errors="replace") if note_path.is_file() else ""
    except OSError:
        return ""


def _too_small(new_text, old_text):
    """The new text keeps less than SHRINK_FLOOR of the old one."""
    return len(new_text.strip()) < len(old_text) * SHRINK_FLOOR


def _shrinks(run_name, tool_args):
    """The size rules for one Write or Edit; a refusal text, or '' when it may go ahead."""
    if run_name != "Edit":
        new_body = str(tool_args.get("content") or "")
        if len(new_body) > MAX_NOTE_CHARS:
            return NOTE_TOO_LONG
        old_body = _current_text(str(tool_args["file_path"])).strip()
        return NO_ERASING if old_body and _too_small(new_body, old_body) else ""
    old_part = str(tool_args.get("old_string") or "")
    new_part = str(tool_args.get("new_string") or "")
    if len(old_part) >= ERASE_CHARS and _too_small(new_part, old_part):
        return NO_ERASING
    if tool_args.get("replace_all") and len(new_part) < len(old_part):
        return NO_ERASING
    return ""


def review(run_name, tool_args, rec, mode_limits):
    """May the soul make this tool call? (allowed, reason when not). Pure: counts nothing."""
    tool_args = tool_args if isinstance(tool_args, dict) else {}
    refusal = _first_refusal(run_name, tool_args, rec, mode_limits)
    return not refusal, refusal


def _first_refusal(run_name, tool_args, rec, mode_limits):
    mem_dir = rec.memory_dir
    if run_name not in TOOLS or not mem_dir:
        return NO_OTHER_TOOLS
    if run_name in READ_TOOLS:
        if rec.reads < mode_limits.max_reads:
            return _read_refusal(run_name, tool_args, mem_dir, OUTSIDE_MEMORY)
        return READ_LIMIT_TEXT
    folder_path = tool_args.get("file_path")
    if not inside(folder_path, mem_dir):
        return OUTSIDE_MEMORY
    if not _is_note(str(folder_path), mem_dir):
        return ONLY_NOTES
    full = len(rec.writes) >= mode_limits.max_writes
    return WRITE_LIMIT_TEXT if full else _shrinks(run_name, tool_args)


def backup_root(memory_dir):
    """Where copies go: a hidden sibling of the memory folder, out of the soul's reach."""
    acct = Path(os.path.normpath(memory_dir))
    return str(acct.parent / _BACKUP_DIR_NAME / acct.name)


def back_up(note_file, memory_dir, now=None):
    """Copy a note before it changes; returns the copy's path ('' when the note is new).
    An OSError means no copy was made, and the write is then refused."""
    note_path = Path(note_file)
    if not note_path.is_file():
        return ""
    when_dt = datetime.now() if now is None else now
    rel_path = _under(note_file, memory_dir) or note_path.name
    day_folder = Path(backup_root(memory_dir)) / when_dt.strftime(_DAY)
    day_folder.mkdir(parents=True, exist_ok=True)
    copy_name = "{:%H%M%S}-{:03d}-{}".format(when_dt, when_dt.microsecond // 1000, re.sub(r"[\\/]", "__", rel_path))
    dest = day_folder / copy_name
    dup_no = 0
    # An earlier copy from the same millisecond is kept: the new one gets a number.
    while dest.exists():
        dup_no += 1
        dest = day_folder / f"{copy_name}.{dup_no}"
    shutil.copy2(note_path, dest)
    return str(dest)


def prune_backups(memory_dir, now=None):
    """Remove backup day folders past BACKUP_DAYS; nothing else is ever deleted."""
    backups = Path(backup_root(memory_dir))
    if not backups.is_dir():
        return 0
    cutoff_day = (datetime.now() if now is None else now).date() - timedelta(days=BACKUP_DAYS)
    n_removed = 0
    for entry_dir in sorted(backups.iterdir()):
        try:
            day_date = datetime.strptime(entry_dir.name, _DAY).date()
        except ValueError:
            continue  # not a day folder: left alone
        if day_date < cutoff_day and entry_dir.is_dir():
            shutil.rmtree(entry_dir)
            n_removed += 1
    return n_removed


def _image_block(pic):
    """One SDK image block for a good picture data URL, else None."""
    m_url = _PICTURE_URL.fullmatch(pic) if isinstance(pic, str) else None
    if not m_url:
        return None
    mime, b64 = m_url.group(1).lower(), m_url.group(2)
    ok_image = mime in IMAGE_TYPES and 0 < len(b64) <= MAX_IMAGE_B64_CHARS
    if ok_image:
        try:
            base64.b64decode(b64[:64], validate=True)
        except (ValueError, binascii.Error):
            ok_image = False
    if not ok_image:
        return None
    return {"source": {"data": b64, "media_type": mime, "type": "base64"}, "type": "image"}


def parse_images(raw_in):
    """The app's picture data URLs as SDK image blocks; doubtful ones are dropped."""
    if not isinstance(raw_in, list):
        return []
    content_blocks = (_image_block(pic) for pic in raw_in[:MAX_IMAGES])
    return [block for block in content_blocks if block is not None]


def soul_model(conf_obj):
    """Model for the soul: the gateway's choice on Cloud, a light one on the user's own key."""
    if not conf_obj.is_cloud:
        light = {"anthropic": SOUL_MODEL_ANTHROPIC, "openrouter": SOUL_MODEL_OPENROUTER}
        if conf_obj.brain.provider in light:
            return light[conf_obj.brain.provider]
    return conf_obj.brain.model


def soul_workspace():
    """``<agent home>/soul``, made when missing: the working folder when there is no memory folder."""
    folder_path = os.path.join(agent_home(), "soul")
    if not os.path.isdir(folder_path):
        os.makedirs(folder_path, exist_ok=True)
    return folder_path


def _memory_dir(raw_in):
    """Only an account folder right inside the engine's memory root counts; else ''."""
    return confined_memory_dir(raw_in)


def _field(body_in, k_name, fallback=""):
    return str(body_in.get(k_name) or fallback)


def _request(body_in):
    """Checked parts of a thought: (mode, system, prompt, images, settings, memory folder)."""
    think_mode = _field(body_in, "mode", "moment")
    if think_mode not in MODES:
        raise ConfigError("bad_request", "mode: moment | sleep")
    sys_text = _field(body_in, "system").strip()
    if not sys_text or len(sys_text) > MAX_SYSTEM_CHARS:
        raise ConfigError("bad_request", f"system: 1–{MAX_SYSTEM_CHARS} characters")
    user_text = _field(body_in, "prompt").strip()
    if not user_text:
        raise ConfigError("bad_request", "prompt is required")
    conf = work_settings(body_in.get("config"))
    conf.brain.thinking = MODES[think_mode].effort
    conf.brain.model = soul_model(conf)
    if conf.is_cloud:
        conf.cloud.purpose = PURPOSE
    return (think_mode, sys_text, user_text[:MAX_PROMPT_CHARS], parse_images(body_in.get("images")), conf,
            _memory_dir(body_in.get("memory_dir")))


def _emit(rec, think_mode, **more_opts):
    host.emit("soul", run=rec.id, mode=rec.mode, kind=think_mode, **more_opts)


def _accept_write(rec, note_file):
    """Make the backup and log the write; a refusal text when the backup failed."""
    brand_new = not os.path.isfile(note_file)
    try:
        back_up(note_file, rec.memory_dir)
    except OSError as exc:
        logger.warning(f"Soul[{rec.id}]: backup failed ({type(exc).__name__}); the write is refused")
        return _BACKUP_FAILED
    rel_shown = _under(note_file, rec.memory_dir).replace("\\", "/")
    act = "created" if brand_new else "updated"
    rec.writes.append({"file": rel_shown, "action": act})
    _emit(rec, "step", tool="write", file=rel_shown[:120], action=act, n=len(rec.writes))
    return ""


def _hook_input(b64):
    """(tool name, tool arguments) from the PreToolUse hook's input, tolerating odd shapes."""
    hook_body = b64 if isinstance(b64, dict) else {}
    raw_input = hook_body.get("tool_input")
    return str(hook_body.get("tool_name") or ""), (raw_input if isinstance(raw_input, dict) else {})


def _make_hooks(rec, mode_limits):
    async def pre_tool_use(b64, _tool_use_id, _context):
        tool_name_, tool_args = _hook_input(b64)
        permitted, refusal = review(tool_name_, tool_args, rec, mode_limits)
        if permitted and tool_name_ in READ_TOOLS:
            rec.reads += 1
            _emit(rec, "step", tool="read", file=_shown_name(tool_args, 80), n=rec.reads)
        elif permitted:
            # A write: the backup must succeed first.
            refusal = _accept_write(rec, str(tool_args["file_path"]))
            permitted = refusal == ""
        return _hook_reply(permitted, refusal)

    async def can_use_tool(tool_name_, tool_args, _context):
        return _permission(*review(tool_name_, tool_args or {}, rec, mode_limits))

    return pre_tool_use, can_use_tool


def _soul_stderr(line):
    logger.debug("claude[soul]: " + line.rstrip()[:400])


def options_for(conf_obj, sys_prompt, rec):
    """Claude Code options for one thought: memory tools only, behind a hook that fails closed."""
    from jarvis_voice.pipeline import agent_env

    mode_cfg = MODES[rec.mode]
    pre_hook, perm_hook = _make_hooks(rec, mode_cfg)
    model_name = conf_obj.brain.model
    mem_env, mem_settings = memory_options(rec.memory_dir)
    child_env = {**agent_env(conf_obj, agent_home()), "CLAUDE_CODE_MAX_OUTPUT_TOKENS": str(mode_cfg.max_output_tokens)}
    child_env.update(mem_env)
    more_opts = {} if mem_settings is None else {"settings": mem_settings}
    think_cfg = agent_thinking(model_name, mode_cfg.effort)
    if think_cfg is not None:
        more_opts["thinking"] = think_cfg
    return claude_agent_sdk.ClaudeAgentOptions(
        cwd=rec.memory_dir or soul_workspace(),
        env=child_env,
        model=model_name,
        effort=mode_cfg.effort,
        max_turns=mode_cfg.max_turns,
        tools=list(TOOLS) if rec.memory_dir else [],
        hooks={"PreToolUse": [claude_agent_sdk.HookMatcher(on_failure="block", hooks=[pre_hook])]},
        can_use_tool=perm_hook,
        permission_mode="default",
        setting_sources=[],
        system_prompt={"prompt": sys_prompt, "type": "custom", "snapshot": False},
        extra_args={"no-session-persistence": None},
        stderr=_soul_stderr,
        **more_opts,
    )


def _changed_since(fs_path, since):
    try:
        return os.path.getmtime(fs_path) >= since
    except OSError:
        return False


def confirmed_writes(rec):
    """Writes that really landed on disk during this thought, one entry per note."""
    since_t = rec.started_wall - 1.0
    unique = {}
    for w in rec.writes:
        note_path = w["file"]
        if note_path not in unique and _changed_since(os.path.join(rec.memory_dir, note_path), since_t):
            unique[note_path] = dict(w)
    return list(unique.values())


def _refusal(think_mode, run_name, images_in, conf, mem_dir):
    """The code that stops this thought from starting, or ''."""
    missing_code = route_missing(conf)
    if missing_code:
        return missing_code
    if images_in and sight.blind(conf.brain):
        return "cannot_see"
    if images_in and lite.on(conf.brain):
        return "lite_mode"
    if not mem_dir:
        return "no_memory"
    if run_name in _runs:
        return "duplicate"
    gate_code = bg_gate.refuse(think_mode, conf)
    if gate_code:
        return gate_code
    # One soul at a time; a sleep never shares.
    if think_mode == "sleep" and _runs:
        return "busy"
    if any(other.mode == "sleep" for other in _runs.values()):
        return "busy"
    return ""


async def think(body_in):
    """POST /soul/think: start one thought in the background and reply at once."""
    _need_object(body_in)
    run_name = _run_name(body_in.get("run"))
    think_mode, sys_text, user_text, images_in, conf, mem_dir = _request(body_in)
    refusal_code = _refusal(think_mode, run_name, images_in, conf, mem_dir)
    if refusal_code:
        return {"ok": False, "code": refusal_code}
    # A new moment replaces older ones.
    for old_run in list(_runs):
        await stop(old_run)
    new_rec = _runs[run_name] = _Run(id=run_name, mode=think_mode, memory_dir=mem_dir)
    ev_loop = asyncio.get_running_loop()
    new_rec.task = ev_loop.create_task(_drive(new_rec, conf, sys_text, user_text, images_in), name="jarvis-soul-" + run_name)

    async def stop_cb():
        return await stop(run_name)

    bg_gate.job_started(think_mode, run_name, conf, stop_cb)
    return {"ok": True, "run": run_name, "mode": think_mode}


async def _one_message(user_prompt, image_blocks):
    content_blocks = [{"type": "text", "text": user_prompt}] + list(image_blocks)
    yield {"type": "user", "parent_tool_use_id": None, "message": {"role": "user", "content": content_blocks}}


async def _converse(rec, conf_obj, sys_prompt, user_prompt, image_blocks, reply_state):
    """Connect, ask, and read the reply into ``heard``; returns the client (or raises)."""
    try:
        prune_backups(rec.memory_dir)
    except OSError as exc:
        logger.debug(f"Soul[{rec.id}]: could not clear old backups: {exc!r}")
    rec.client = claude_agent_sdk.ClaudeSDKClient(options=options_for(conf_obj, sys_prompt, rec))
    await rec.client.connect()
    _emit(rec, "started", images=len(image_blocks))
    free = _free_bridge(conf_obj)
    async with asyncio.timeout(MODES[rec.mode].timeout_secs):
        await rec.client.query(_one_message(user_prompt, image_blocks) if image_blocks else user_prompt)
        async for message in rec.client.receive_response():
            reply_state.take(message, free)


async def _drive(rec, conf_obj, sys_prompt, user_prompt, image_blocks):
    reply_state = _Answer()
    end_state, err_code, err_detail = "done", "", ""
    try:
        await _converse(rec, conf_obj, sys_prompt, user_prompt, image_blocks, reply_state)
        if reply_state.failed:
            end_state, err_code, err_detail = "failed", reply_state.failed, reply_state.detail
        elif not reply_state.text:
            end_state, err_code = "failed", "empty"
    except asyncio.CancelledError:
        end_state = "stopped"
    except TimeoutError:
        if rec.stopped:
            end_state = "stopped"
        else:
            end_state, err_code = "failed", "timeout"
    except Exception as exc:  # noqa: BLE001 - every ending is reported as "done"
        if rec.stopped:
            end_state = "stopped"
        else:
            exc_text = f"{type(exc).__name__}: {exc}"
            end_state, err_detail = "failed", exc_text[:300]
            err_code = "engine_failed" if rec.client is None else classify(exc_text)
    finally:
        rec.turns = reply_state.turns
        _runs.pop(rec.id, None)
        bg_gate.job_ended(rec.mode, rec.id)
    await _report(rec, conf_obj, reply_state, end_state, err_code, err_detail)
    await _hang_up(rec.client, f"Soul[{rec.id}]")


async def _report(rec, conf_obj, reply_state, end_state, err_code, err_detail):
    landed = confirmed_writes(rec)
    await _log_usage(conf_obj, reply_state.result, "reflection", end_state == "done")
    elapsed_ms = int((time.monotonic() - rec.began) * 1000)
    done_fields = dict(status=end_state, model=conf_obj.brain.model, ms=elapsed_ms, turns=rec.turns, reads=rec.reads)
    done_fields.update(writes=landed, error=err_code, detail=err_detail)
    done_fields["text"] = reply_state.text[:24_000] if end_state == "done" else ""
    for k_name, value in (("cost_usd", reply_state.cost), ("usage", reply_state.usage)):
        if value is not None:
            done_fields[k_name] = value
    _emit(rec, "done", **done_fields)
    refusal = f" [{err_code}]" if err_code else ""
    logger.info(
        f"Soul[{rec.id}] ({rec.mode}) ended {end_state}{refusal}: {rec.reads} read, {len(landed)} written, "
        f"{rec.turns} turns in {elapsed_ms} ms"
    )


async def stop(rid):
    """POST /soul/stop (also a newer moment or the user's turn): end a thought that is running."""
    live_rec = _runs.get(_run_name(rid))
    if live_rec is not None:
        live_rec.stopped = True
        await _interrupt(live_rec.client, f"Soul[{live_rec.id}]")
        # Cancelled one loop step later, so the task still gets to report "done".
        _cancel_next_step(live_rec.task)
    return live_rec is not None


def status():
    return {"runs": [dict(run=r.id, mode=r.mode, reads=r.reads, writes=len(r.writes)) for r in _runs.values()]}


async def close_all():
    """At shutdown: stop every thought and wait for each to finish."""
    for run_name in list(_runs):
        with contextlib.suppress(ConfigError):
            await stop(run_name)
    tasks_left = [r.task for r in list(_runs.values()) if r.task is not None]
    if tasks_left:
        await asyncio.gather(*tasks_left, return_exceptions=True)
