"""Written from docs/cleanroom/agent-parts.md (clean-room, 24 Dec 2026).

`StreamMixin` is the receiving half of the brain. The SDK client hands over stream deltas, whole
assistant messages, tool results, background-job notices, compact status and context sizes; this
mixin turns each into brain state and into events for the single listener.

Model text goes through the floor gate ("speak" or "quiet") before a word of it is voiced. Thinking
is shown in the chat but never voiced. Tool calls the model typed out as plain text are removed and
never run.
"""

from __future__ import annotations

import json
import time
import asyncio

from loguru import logger

from jarvis_voice import agent_compact as compact, agent_sdk as sdk
from jarvis_voice import floor, honesty, lean, logcid, pseudo_calls
from jarvis_voice.agent_labels import tool_output
from jarvis_voice.agent_words import _JOB_OVER, _MEMORY_FILE_TOOLS, QUIET_AFTER_STEPS, _clip

# System messages that arrive even when nothing is happening; they do not count as progress.
_SILENT_SYSTEM = ("init", "api_retry")
_JOB_LABEL = "Working in the background"

# Brain state set at the start of every model message, as (attribute, value or factory).
_MESSAGE_START = (
    ("_working", True),
    ("_user_pending", False),
    ("_cut", False),                 # not cut off by the user (yet)
    ("_compact_failed", False),
    ("_message_tools", list),        # (id, name) of each tool block in this message
    ("_message_done", False),
    ("_message_thought", False),
    ("_stop_reason", ""),
    ("_pending_block", None),        # a memory-file call waiting for its path
    ("_gate_buf", ""),
)

_STREAM_ROUTES = {"content_block_delta": "delta", "content_block_stop": "block_stop", "message_stop": "message_stop"}

# What the "context" event carries, as (event key, brain attribute).
_CONTEXT_FIELDS = (
    ("summarized", "_summarized"),
    ("compacting", "_compacting"),
    ("window", "_ctx_window"),
    ("limit", "_ctx_limit"),
    ("used", "_ctx_used"),
)


def _field(source, name):
    """Read `name` from a dict or from an object's attribute."""
    if isinstance(source, dict):
        return source.get(name)
    return getattr(source, name, None)


def _positive(value):
    """A whole number above zero, else 0."""
    try:
        number = int(value)
    except (TypeError, ValueError):
        return 0
    return max(number, 0)


def _message_text(content):
    """The plain text of a user message, whether a string or a list of blocks."""
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    pieces = []
    for part in content:
        words = _field(part, "text")
        if words and _field(part, "type") in (None, "text"):
            pieces.append(str(words))
    return " ".join(pieces)


def _parsed_args(chunks):
    """The JSON a tool block streamed in pieces, as a dict ({} when it is not one)."""
    try:
        value = json.loads("".join(chunks) or "{}")
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


class StreamMixin:
    """Reader for AgentBrain."""

    # Events to the listener

    async def _emit(self, event, data=None):
        payload = data or {}
        with logcid.bind(self._cid):
            try:
                await self._listener(event, payload)
            except Exception as exc:
                # The brain keeps going whatever the listener does.
                logger.warning(f"brain: listener raised on {event!r} ({type(exc).__name__}: {exc})")

    async def _close_reply(self):
        """Close the open reply bubble, if there is one."""
        if self._reply_open:
            self._reply_open = False      # at most one reply_end per opened reply
            await self._emit("reply_end", {})

    def _dropping(self):
        """True while output of a stopped turn is still being thrown away."""
        until = self._drop_until
        if until and time.monotonic() < until:
            return True
        if until:
            self._drop_until = 0.0     # the window is over
            self._stale_results = 0    # ... and no end of a stopped turn is waited for any longer
        return False

    def _drop_stream_tail(self):
        """A turn was stopped, or is over: the words still inside the stream filters go with it.

        Each filter keeps back the last word or two of what it was fed until it has seen what follows (the
        echo guard of lean mode two words, the typed-call and tool-call filters a half-written line, the
        floor gate the opening words). They are emptied when a message ends. A stopped turn's message never
        ends here: what follows the stop is dropped before it reaches them. What they held then came out in
        front of the NEXT turn's first words (live check of round 4: "Emperorok", "ofI cannot …").
        """
        held = bool(self._gate_buf) or self._echo is not None
        self._tags.flush()
        self._typed = lean.TypedRemember(forget=True)
        self._pseudo = pseudo_calls.PseudoCalls()
        self._echo = None
        self._gate_buf = ""
        self._pending_block = None
        if isinstance(self._held_words, list):
            self._held_words = []
        return held

    # Reading the client

    async def _read(self, client):
        stream = client.receive_messages()
        try:
            async for message in stream:
                if self._client is not client:
                    return     # a fresh notebook has replaced this client
                with logcid.bind(self._cid):
                    await self._handle(message)
        except Exception as exc:     # CancelledError is not an Exception, so a cancel passes through
            await self._reader_failed(client, exc)

    async def _reader_failed(self, client, exc):
        """The CLI process went away under the reader."""
        if self._client is not client:
            return
        detail = f"{type(exc).__name__}: {exc}"
        # A notebook that can no longer be resumed is retried once without it.
        retried = self._resume_lost(detail) and await self._start_fresh(detail)
        if retried or self._closed:
            return
        logger.error("brain: CLI process gone: " + detail[:300])
        was_busy, self._working = self._working, False
        if was_busy:
            await self._run_end("failed", "agent_exited")    # the open run ends as failed
        await self._close_reply()
        await self._emit("error", {"fatal": True, "detail": "agent_exited: " + detail})

    async def _handle(self, message):
        quiet_system = isinstance(message, sdk.SystemMessage) and message.subtype in _SILENT_SYSTEM
        if not quiet_system:
            self._saw_output()
        # Task* messages subclass SystemMessage, so they are matched first.
        if isinstance(message, sdk.ResultMessage):
            return await self._on_result(message)
        if isinstance(message, sdk.TaskStartedMessage):
            return await self._on_job_started(message)
        if isinstance(message, (sdk.TaskUpdatedMessage, sdk.TaskNotificationMessage)):
            return await self._on_job_update(message)
        if isinstance(message, sdk.SystemMessage):
            return await self._on_system(message)
        if getattr(message, "parent_tool_use_id", None):
            return None     # from a sub-agent: not ours to show
        if isinstance(message, sdk.StreamEvent):
            return await self._on_stream(message.event)
        for kind, handler in ((sdk.AssistantMessage, self._on_assistant), (sdk.UserMessage, self._on_user_message)):
            if isinstance(message, kind):
                return await handler(message)
        return None

    async def _on_user_message(self, message):
        content = message.content
        self._identity_fired_message(getattr(message, "origin", None), content)
        opening = _message_text(content).lstrip()
        if opening.startswith(compact.COMPACT_SUMMARY_START) and not compact.summary_ok(opening):
            logger.warning("brain: summary text is malformed (Summary: missing or a tag up front)")
        for part in content if isinstance(content, list) else ():
            if isinstance(part, sdk.ToolResultBlock):
                await self._tool_came_back(part)

    async def _tool_came_back(self, block):
        call_id = block.tool_use_id
        ran = call_id in self._tools     # not there: the gate refused it, so nothing ran
        self._run_result(block, ran)
        if not ran:
            return
        ok = not block.is_error
        output = tool_output(block.content)
        self._settle_call(call_id, ok, output)
        claimed = self._claim_tools.pop(call_id, None)
        proc = getattr(self, "_proc_result", None)
        if callable(proc):
            proc(call_id, ok, block.content)
        # What became of it (honesty.py: done, failed, started, missing, unchanged), for the turn's record of
        # actions and for the step row: a step whose effect the check did not find is not shown as done.
        outcome = honesty.OK
        if ok and claimed:
            outcome = await self._claims_checked(call_id, claimed, output) or honesty.OK
        elif not ok:
            outcome = honesty.failed_outcome(output)     # failed, or they said no on screen
            self._claim_calls.pop(call_id, None)
            self._claims.action_ended(call_id, outcome)
            logger.info(f"brain: {self._tools.get(call_id, 'a tool')} failed ({_clip(output, 200)})")
        else:
            self._claims.tool_looked()
        self._tools.pop(call_id, None)
        # How long it ran, for the chat step and the run record.
        started = self._tool_started.pop(call_id, None)
        took = None if started is None else round(1000 * (time.monotonic() - started))
        self._run_time(call_id, took)
        ended = {"id": call_id, "ok": ok and outcome != honesty.MISSING, "output": output, "ms": took}
        if outcome not in (honesty.OK, honesty.FAILED):
            ended["outcome"] = outcome    # says more than ok does: "started", "missing", "unchanged" or "declined"
        # Cut off by their Stop: the page is told whether the stop ended it or it had been handed on (agent_runs.py).
        cut = self._stop_cut(call_id, ok)
        if cut:
            ended["cut"] = cut
        await self._emit("tool_end", ended)

    # Background jobs

    async def _on_job_started(self, message):
        origin = getattr(message, "tool_use_id", None)
        if origin not in self._background_calls:
            return     # a long foreground command shows up as a task too; skip it
        self._background_calls.discard(origin)
        job = message.task_id
        name = _clip(getattr(message, "description", "") or _JOB_LABEL, 80)
        self._jobs[job] = name
        self._run_job(job)      # this turn's job: their Stop of this turn ends it too
        await self._emit("job_start", {"id": job, "label": name, "running": len(self._jobs)})

    async def _on_job_update(self, message):
        state = getattr(message, "status", None)
        if isinstance(message, sdk.TaskUpdatedMessage):
            patch = getattr(message, "patch", None) or {}
            state = _field(patch, "status") or state
        job = getattr(message, "task_id", None)
        if job not in self._jobs or state not in _JOB_OVER:
            return
        name = self._jobs.pop(job)
        if state in ("completed", "failed"):
            self._notice_due = True     # the session will start a turn to report it
        await self._emit("job_end", {"id": job, "label": name, "status": state, "running": len(self._jobs)})
        if getattr(self, "_effort_held", False):
            self._effort_settle()

    # Context size and summaries

    async def _learn_compact_point(self, client):
        """Ask the CLI for its real window and compact threshold, replacing the estimate."""
        try:
            usage = await asyncio.wait_for(client.get_context_usage(), compact.COMPACT_POINT_WAIT_SECS)
        except Exception as exc:    # an old CLI, a timeout: the estimate is good enough
            logger.debug(f"brain: keeping the estimated compact point ({type(exc).__name__})")
            return
        if usage is None or self._client is not client:
            return
        learned = {"_ctx_window": _positive(_field(usage, "rawMaxTokens")),
                   "_ctx_limit": _positive(_field(usage, "autoCompactThreshold"))}
        if not all(learned.values()):
            return  # half an answer is no answer: the two numbers only make sense together
        changed = [attr for attr, value in learned.items() if value and value != getattr(self, attr)]
        for attr in changed:
            setattr(self, attr, learned[attr])
        if changed and (self._summarized or self._ctx_used):
            await self._tell_context()

    async def _tell_context(self, *, compacted=False, failed=False):
        report = {key: getattr(self, attr) for key, attr in _CONTEXT_FIELDS}
        for flag, wanted in (("compacted", compacted), ("compact_failed", failed)):
            if wanted:
                report[flag] = True
        await self._emit("context", report)

    async def _pre_compact(self, data, tool_use_id, context):
        """PreCompact hook. The CLI passes `systemMessage` on to whoever writes the summary."""
        trigger = data.get("trigger") if isinstance(data, dict) else None
        logger.info(f"brain: summarising the conversation ({trigger or 'unknown'} trigger)")
        return {"systemMessage": compact.COMPACT_INSTRUCTIONS}

    async def _compact_notice(self, kind):
        """A spoken line of Jarvis's own while summarising, or after it failed (kept out of the notebook)."""
        cfg = self._config
        busy = self._cue_turn or self._user_speaking
        if busy or not cfg.voice:
            return
        if kind == "start" and not self._user_pending:
            return      # nobody is waiting on an answer
        words = compact.compact_line(kind, self._spoken_tail, cfg.voice_gender, cfg.voice_script)
        await self._close_reply()
        for event, data in (("reply_start", {}), ("text", {"text": words}), ("reply_end", {})):
            await self._emit(event, data)

    async def _release_stop(self):
        """A stop asked for during a summary is carried out now that the summary is over."""
        wanted, self._stop_after_compact = self._stop_after_compact, False
        if wanted:
            await self.interrupt()

    def _note_usage(self, kind, event):
        """Keep `_ctx_used` current from the usage numbers on the stream.

        message_start carries the prompt size of this call; each message_delta adds the output so far.
        """
        if kind == "message_start":
            usage = _field(event.get("message") or {}, "usage")
            self._ctx_call = compact.context_tokens(usage, with_output=False)
            if self._ctx_call:
                self._ctx_used = self._ctx_call
        elif kind == "message_delta" and self._ctx_call:
            numbers = event.get("usage") or {}
            try:
                written = int(_field(numbers, "output_tokens") or 0)
            except (TypeError, ValueError):
                written = 0
            self._ctx_used = written + self._ctx_call

    async def _on_system(self, message):
        kind, data = message.subtype, message.data or {}
        if kind == "compact_boundary":
            await self._compact_finished(data.get("compact_metadata") or {})
        elif kind == "status":
            await self._on_compact_status(data)
        elif kind == "api_retry":
            await self._on_api_retry(data)
        elif kind == "scheduled_task_fire":
            self._identity_fired(data)

    async def _compact_finished(self, meta):
        before, after = meta.get("pre_tokens", "?"), meta.get("post_tokens", "?")
        logger.info(f"brain: summary written ({meta.get('trigger', '?')}): {before} to {after} tokens "
                    f"in {meta.get('duration_ms', '?')} ms")
        self._summarized, self._compacting = True, False
        self._ctx_used = self._ctx_call = 0     # the next message_start gives the new size
        await self._tell_context(compacted=True)
        # A stop that waited for the summary can happen now.
        await self._release_stop()

    async def _on_compact_status(self, data):
        if data.get("status") == "compacting":
            await self._compact_started()
            return
        outcome = data.get("compact_result")
        if outcome is None and not self._compacting:
            return
        self._compacting = False
        if outcome == "success":
            return      # compact_boundary comes next and finishes the job
        gave_up = outcome == "failed" and data.get("compact_error") != "aborted"
        if gave_up:
            self._compact_failed = True
        await self._tell_context(failed=gave_up)
        await self._release_stop()

    async def _compact_started(self):
        if self._compacting:
            return      # a repeat of a start we already know
        self._compacting = True
        self._compact_since = time.monotonic()
        self._compact_failed = False
        await self._tell_context()
        # Someone waiting on an answer hears why it takes a moment.
        await self._compact_notice("start")

    # Stream events

    def _new_message(self):
        """A model message begins: reset the per-message state (and open a run if none is open)."""
        idle = not self._working
        if idle and (self._notice_due or not self._user_pending):
            # Nobody asked: a finished job or a reminder made the CLI begin a turn.
            told, self._notice_due = self._notice_due, False
            if self._run is None:
                self._run_begin("notice")
            self._identity_self_started(told)
            self._job_steps, self._spoke = 0, True
            # A fresh honesty guard for this turn. It reports work a job or a reminder did earlier, so the
            # general kind (honesty.ACTED) is not judged here: this turn's tools cannot show that work.
            self._claims = honesty.ClaimGuard(answering=True)
        elif self._run is None:
            self._run_begin("user")
        self._message_seq += 1
        for attr, fresh in _MESSAGE_START:
            setattr(self, attr, fresh() if callable(fresh) else fresh)
        # A quiet turn keeps the floor gate shut; otherwise it waits for the opening words.
        self._gate = "quiet" if self._quiet_turn else "pending"
        self._tags.flush()
        # On a long job, words are held back once enough steps have passed.
        long_job = self._job_steps >= QUIET_AFTER_STEPS
        self._held_words = [] if (long_job and self._config.voice) else None

    def _track_stream(self, kind, event, block):
        """Bookkeeping that happens even while a stopped turn's output is dropped.

        Returns True when this event opens a tool block.
        """
        if kind == "message_delta":
            change = event.get("delta") or {}
            self._stop_reason = change.get("stop_reason") or ""
        elif kind == "message_stop":
            self._message_done = True
        elif kind == "content_block_start" and block.get("type") == "tool_use":
            entry = (block.get("id"), block.get("name"))
            self._message_tools.append(entry)
            return True
        return False

    async def _on_stream(self, event):
        if not isinstance(event, dict):
            return
        kind = event.get("type")
        if kind == "message_start":
            self._note_usage(kind, event)
            self._new_message()
            return
        if kind == "message_delta":
            self._note_usage(kind, event)
        block = event.get("content_block") or {}
        opens_tool = self._track_stream(kind, event, block)
        if self._dropping():
            return      # a stopped turn: bookkeeping only
        if opens_tool or (kind == "content_block_delta" and str((event.get("delta") or {}).get("text") or "").strip()):
            # The turn holds words or a tool call (agent.py _said_nothing). What a stopped turn still sends
            # is not counted: after a stop and a new line it would be counted for the new line's turn.
            self._turn_output = True
        if opens_tool:
            await self._tool_block_starts(event.get("index"), str(block.get("name") or ""))
            return
        route = _STREAM_ROUTES.get(kind)
        if route == "delta":
            await self._on_delta(event)
        elif route == "block_stop":
            await self._block_stopped(event.get("index"))
        elif route == "message_stop":
            await self._message_stopped()

    async def _block_stopped(self, index):
        held = self._pending_block
        if held is None or held[0] != index:
            return
        self._pending_block = None
        talk = self._talk_tool(held[1], _parsed_args(held[2]))
        await self._settle_held(spoken=talk)
        await self._close_reply()

    async def _message_stopped(self):
        await self._flush_pseudo()
        await self._settle_gate(at_end=True)
        # Any half-written "</for-me" left in the tag filter is thrown away, never voiced.
        self._tags.flush()
        more_tools = self._stop_reason == "tool_use"
        await self._settle_held(spoken=not more_tools)
        await self._close_reply()

    async def _on_delta(self, event):
        delta = event.get("delta") or {}
        kind = delta.get("type")
        if kind == "text_delta":
            await self._on_text(delta.get("text") or "")
        elif kind == "thinking_delta":
            thought = delta.get("thinking") or ""
            if thought:
                self._message_thought = True
                await self._emit("thinking", {"text": thought})
        elif kind == "input_json_delta":
            held = self._pending_block
            if held is not None and held[0] == event.get("index"):
                held[2].append(delta.get("partial_json") or "")

    async def _on_text(self, piece):
        """One text delta through the floor gate, then to the voice."""
        if not piece or self._gate == "quiet":
            return
        if self._gate == "pending":
            self._gate_buf += piece
            decision, reason, remainder = floor.open_reply(self._gate_buf)
            if decision == "wait":
                return
            if decision == "quiet":
                await self._floor_decided("quiet", reason)
                return
            await self._floor_decided("speak")
            piece = remainder
        if piece:
            await self._speak(piece)

    async def _tool_block_starts(self, index, name):
        # Whatever text came before the call is finished first.
        await self._flush_pseudo()
        await self._settle_gate(at_end=False)
        self._tags.flush()
        memory_file = self._config.memory_dir and name in _MEMORY_FILE_TOOLS
        if memory_file and self._held_words:
            # Wait for the path: a note in the memory folder is talk, a file elsewhere is real work.
            self._pending_block = (index, name, [])
            return
        talk = self._talk_tool(name, None)
        await self._settle_held(spoken=talk)
        await self._close_reply()

    async def _flush_pseudo(self):
        """End of a text block: close the typed-memory and pseudo-call filters, then voice the rest."""
        typed = self._typed
        leftover = typed.finish()
        for step in (self._save_typed, self._forget_typed, self._recall_typed):
            await step()
        if typed.claimed:
            self._lean_claimed = True
        self._typed = lean.TypedRemember(forget=True)
        filt = self._pseudo
        said = filt.feed(leftover) if leftover else ""
        tail, calls = filt.finish()
        said += tail
        if calls or filt.actions:
            named = ", ".join(str(getattr(c, "name", "?")) for c in calls) or "action lines"
            logger.info(f"brain: removed tool calls typed as text; none ran ({_clip(named, 160)})")
        self._pseudo = pseudo_calls.PseudoCalls()
        if said:
            echo = self._echo_filter()
            await self._say(said if echo is None else echo.feed(said))
        await self._flush_echo()
        kept = self._claims.end_block()
        if kept:
            await self._pass_on(kept)
