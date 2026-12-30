"""Written from docs/cleanroom/agent-parts.md (clean-room, 24 Dec 2026).

`RunsMixin`: what one turn of the brain did, in numbers. Which tools ran, how many failed, how many
the gate refused or held for a spoken OK, how long they took, and one `run` event at the end of a turn
in which work was done or which failed. The event feeds the admin's product insights and the
self-awareness feature, so it carries counts, short tool names and a machine error word only, never
the user's words, tool arguments, tool output or error details.

Every execution attempt is also kept on its own (R3-AI-7): `attempts`, one row per call in the order they
began, with the tool's short name, when it began (epoch ms), how long it took and how it ended:

    ok           it ran and gave a result
    failed       it ran and its result was an error (`kind`: a lessons.py class, when one fits)
    refused      the gate handed it back; nothing ran
    held         the gate holds it for a spoken OK; nothing ran
    cancelled    they pressed Stop before it started; nothing ran (counted with the refused ones)
    interrupted  it was running when they pressed Stop and came back cut off. Whether what it was doing
                 happened is not known here: a shell command is ended with the call, a call into the app is not
    unfinished   the turn ended and no result had come for it

A tool run again after a failure is a second row: the failed row stays as it ended. The rows agree with the
counts: per tool, `calls` is its ok + failed + interrupted + unfinished rows and `errors` its failed rows;
`refused` is the refused + cancelled rows and `held` the held ones. At most RUN_MAX_ATTEMPTS rows are listed
(a finished ok row gives way first, so failures stay); `attempts_dropped` says how many are only counted.

People's "REFUSED FOR NOW:" answers (an unclear or ambiguous speaker, a broken identity check, "prove
it first") count as refused, like every other refusal (owner finding 7 of the spec).
"""

from __future__ import annotations

import asyncio
import time

from loguru import logger

from jarvis_voice import bg_gate, logcid, self_state
from jarvis_voice.agent_labels import (
    RUN_MAX_ATTEMPTS, RUN_MAX_TOOLS, _Run, _refusal_text, guard_kind, run_kind, run_tool_name, tool_output,
)

_CALLS, _ERRORS, _MS = 0, 1, 2   # positions in a tools entry: [calls, errors, ms]
# People's answers for "not now" (agent_gate): a refusal, though guard_kind only knows "REFUSED:".
_PEOPLE_LATER_PREFIX = "REFUSED FOR NOW:"
# How the gate's answer for a call made after Stop begins (agent_gate._STOPPED).
STOP_REFUSAL_PREFIX = "REFUSED: they pressed Stop"
_RUNNING = "running"     # an attempt with no result yet; never leaves the engine
RAN_STATES = ("ok", "failed", "interrupted", "unfinished")


def _hand_back_kind(content):
    """"refused", "held" or "" for a call the gate gave back without running it."""
    found = guard_kind(content)
    if not found and _refusal_text(content).startswith(_PEOPLE_LATER_PREFIX):
        found = "refused"
    return found


def _whole_steps(value):
    """The step count, or 0 for anything that is not a non-negative int (True is not a count)."""
    if isinstance(value, bool) or not isinstance(value, int):
        return 0
    return max(value, 0)


def _tool_rows(tools):
    """The busiest tools first, at most RUN_MAX_TOOLS of them, as event rows."""
    busiest = sorted(tools.items(), key=lambda item: item[1][_CALLS], reverse=True)
    rows = []
    for short, numbers in busiest[:RUN_MAX_TOOLS]:
        rows.append({"name": short, "calls": numbers[_CALLS], "errors": numbers[_ERRORS], "ms": numbers[_MS]})
    return rows


# What their Stop does to a call that is running, as measured with the real CLI (docs/reports, round 4):
#   "ended"   the call and what it was doing end with the stop: a shell command's process is ended by the
#             CLI, a built-in tool is aborted, the screen hands are stopped by the engine itself.
#   "handed"  the engine stops waiting, but the work had been handed on (to the app, or to a worker thread
#             of the engine): what had begun there runs to its end and is never cut in half.
STOP_ENDED, STOP_HANDED = "ended", "handed"
_SCREEN_PREFIX = "mcp__computer__"
STOP_JOB_SECS = 5.0     # how long the CLI gets to end one background job of the stopped turn


def stop_reach(name):
    """ "ended" or "handed" for a running call of this tool (its full name) at their Stop."""
    name = str(name or "")
    if name.startswith("mcp__") and not name.startswith(_SCREEN_PREFIX):
        return STOP_HANDED
    return STOP_ENDED


def _failure_class(content):
    """The lessons.py class of a failed result ("" when none fits). A fixed word, never the error text."""
    try:
        from jarvis_voice import lessons

        return run_kind(lessons.classify(tool_output(content)) or "")
    except Exception:  # noqa: BLE001 - the row is kept without a class
        return ""


def _new_attempt(run, short, status, at=None):
    """One more row. Past the cap a finished ok row gives way first, then the oldest finished one."""
    run.attempt_no += 1
    row = {"n": run.attempt_no, "tool": short, "at": int(1000 * time.time()) if at is None else at, "ms": None,
           "status": status, "kind": ""}
    rows = run.attempts
    if len(rows) >= RUN_MAX_ATTEMPTS:
        spare = next((i for i, old in enumerate(rows) if old["status"] == "ok"), None)
        if spare is None:
            spare = next((i for i, old in enumerate(rows) if old["status"] != _RUNNING), 0)
        del rows[spare]
        run.attempts_dropped += 1
    rows.append(row)
    return row


def _attempt_rows(run, run_status):
    """The rows as the event carries them. A row still running is closed by how the turn ended."""
    left = "interrupted" if run_status == "stopped" else "unfinished"
    rows = []
    for row in run.attempts:
        out = {"n": row["n"], "tool": row["tool"], "at": row["at"], "status": left if row["status"] == _RUNNING else row["status"]}
        if row["ms"] is not None:
            out["ms"] = row["ms"]
        if row["kind"]:
            out["kind"] = row["kind"]
        rows.append(out)
    return rows


class RunsMixin:
    """Per-turn counts. Expects the brain's `_run`, `_cid`, `_config`, `_nothing_heard`, `_learn`
    and `_emit`; uses `_effort_turn_over` when the brain has it."""

    def _run_begin(self, trigger):
        """A turn starts. A line said in the middle of work joins the record already open."""
        self._run = self._run or _Run(trigger=trigger, started=time.monotonic())
        bg_gate.turn_started(id(self))     # background shell commands are tied to this turn
        # Keep the caller's log id when one is bound; otherwise this turn gets a new one.
        bound = logcid.current()
        self._cid = bound if bound and bound != self._cid else logcid.new_cid("v")

    def _open_run(self):
        """The open record, opened as a user turn when a call arrives with none open."""
        if self._run is None:
            self._run_begin_quietly()
        return self._run

    def _run_begin_quietly(self):
        self._run = _Run(trigger="user", started=time.monotonic())

    @staticmethod
    def _tool_entry(run, short):
        entry = run.tools.get(short)
        if entry is None:
            entry = run.tools[short] = [0, 0, 0]
        return entry

    def _run_asked(self, key, name):
        """The brain asked for a call (before the gate decides): a call handed back is named by this."""
        if not isinstance(key, str) or not key:
            return
        run = self._open_run()
        if len(run.asked) < 4 * RUN_MAX_ATTEMPTS:
            run.asked[key] = (run_tool_name(name), int(1000 * time.time()))

    def _run_tool(self, key, name):
        """A call passed the gate."""
        run = self._open_run()
        short = run_tool_name(name)
        run.keys[key] = short          # so the result and its time find the tool again
        self._tool_entry(run, short)[_CALLS] += 1
        run.tool_calls += 1
        run.asked.pop(key, None)
        # An id that comes again is a new attempt: the earlier row stays as it ended (or unfinished).
        run.open_attempts[key] = _new_attempt(run, short, _RUNNING)

    def _run_time(self, key, ms):
        run = self._run
        if run is None:
            return
        row = run.open_attempts.pop(key, None)     # its result has come: the attempt is over
        if ms is None or ms < 0:
            return
        entry = run.tools.get(run.keys.get(key))
        if entry is not None:
            entry[_MS] += ms
        if row is not None:
            row["ms"] = int(ms)

    def _run_result(self, block, ran):
        """A tool result came back; `ran` is False when the gate handed the call back."""
        run = self._run
        if run is None:
            return
        content = getattr(block, "content", None)
        if not ran:
            verdict = _hand_back_kind(content)
            if verdict:
                setattr(run, verdict, getattr(run, verdict) + 1)    # "refused" or "held"
                short, asked_at = run.asked.pop(getattr(block, "tool_use_id", None), None) or ("tool", None)
                state = "cancelled" if _refusal_text(content).startswith(STOP_REFUSAL_PREFIX) else verdict
                _new_attempt(run, short, state, asked_at)["ms"] = 0
            return
        key = getattr(block, "tool_use_id", None)
        row = run.open_attempts.get(key)      # `_run_time` closes it, right after this
        failed = bool(getattr(block, "is_error", False))
        if failed and getattr(self, "_interrupted", False):
            # Cut off by their Stop while it ran: not a failure of the tool, and nothing to learn from.
            if row is not None:
                row["status"] = "interrupted"
            return
        if row is not None:
            row["status"] = "failed" if failed else "ok"
        if failed:
            short = run.keys.get(key) or "tool"
            self._tool_entry(run, short)[_ERRORS] += 1
            run.tool_errors += 1
            if row is not None:
                row["kind"] = _failure_class(content)
            self._learn(short, content)
            self_state.note_failure(run, short, content)

    # ── Their Stop: what was running, and what the stop reached ───────────────

    _stop_calls = None      # call id -> "ended" / "handed", for the calls that were running at the last Stop
    _jobs_ending = None     # background jobs a Stop is ending right now

    def _note_stop(self):
        """Their Stop arrived: remember which calls are running now and what the stop does to each.
        Returns the rows for the page: [{"id", "tool", "cut"}] (short tool names, no arguments)."""
        receipts = getattr(self, "_receipts", None)
        receipts = receipts if isinstance(receipts, dict) else {}
        calls, rows = {}, []
        for key in list(getattr(self, "_tools", None) or {}):
            name = (receipts.get(key) or {}).get("name") or ""
            calls[key] = stop_reach(name)
            rows.append({"id": key, "tool": run_tool_name(name), "cut": calls[key]})
        self._stop_calls = calls
        return rows

    def _stop_cut(self, key, ok):
        """For a result that comes back: "ended" / "handed" when this call was cut off by their Stop, else None.
        A call that still gave a good result after the stop simply finished."""
        calls = self._stop_calls
        cut = calls.pop(key, None) if isinstance(calls, dict) else None
        return None if ok else cut

    def _run_job(self, job):
        """A background job began in this turn."""
        run = self._run
        if run is not None and job is not None and len(run.jobs) < RUN_MAX_ATTEMPTS:
            run.jobs.append(job)

    async def _stop_turn_jobs(self, client):
        """End the background jobs the stopped turn itself started (a long command is put in the background
        by the gate, so for the user it is this turn's work). Jobs of earlier turns are left alone.
        Returns (labels ended, labels still running: older jobs and any that could not be ended)."""
        jobs = getattr(self, "_jobs", None)
        if not isinstance(jobs, dict) or not jobs:
            return [], []
        run = self._run
        mine = [job for job in (run.jobs if run is not None else ()) if job in jobs]
        stop_task = getattr(client, "stop_task", None)
        ended = []
        ending = self._jobs_ending = self._jobs_ending if isinstance(self._jobs_ending, set) else set()
        for job in mine:
            if not callable(stop_task):
                break
            if job in ending:
                continue        # another press of Stop is ending it right now
            ending.add(job)
            try:
                await asyncio.wait_for(stop_task(job), timeout=STOP_JOB_SECS)
            except Exception as exc:  # noqa: BLE001 - it is then reported as still running
                logger.warning(f"brain: a background job of the stopped turn was not ended ({type(exc).__name__})")
                continue
            finally:
                ending.discard(job)
            label = jobs.pop(job, None)
            if label is None:
                continue        # its end arrived meanwhile and was told already
            ended.append(label)
            await self._emit("job_end", {"id": job, "label": label, "status": "stopped", "running": len(jobs)})
        return ended, [label for job, label in jobs.items() if job not in ending]

    def _run_check(self, status):
        run = self._run
        if run is not None and status:
            run.checks[status] = 1 + run.checks.get(status, 0)

    def _run_claim_held(self):
        """The honesty guard kept a claim back in this turn."""
        run = self._run
        if run is not None:
            run.claims_held = run.claims_held + 1

    async def _run_end(self, status, error_kind="", *, steps=0):
        bg_gate.turn_ended(id(self))
        # The "did not catch that" counter starts over with every turn.
        self._nothing_heard.turn_over()
        run = self._run
        self._run = None
        if run is None:
            return
        # Plan I15: the effort ladder learns from how the turn went.
        effort_hook = getattr(self, "_effort_turn_over", None)
        if callable(effort_hook):
            effort_hook(run, status)
        failed = status == "failed"
        # A turn that only talked is not worth an event; one that failed always is.
        if not failed and not (run.tool_calls or run.refused or run.held):
            return
        event = {}
        about_me = self_state.run_facts(run)     # None when self-awareness is off
        if about_me is not None:
            event["self"] = about_me
        elapsed = round(1000 * (time.monotonic() - run.started))
        event["trigger"] = run.trigger
        event["mode"] = "new" if self._config.voice else "classic"
        event["status"] = status
        reason = run.error_kind or run_kind(error_kind) or "unknown"
        event["error_kind"] = reason if failed else ""
        event["steps"] = _whole_steps(steps)
        event["duration_ms"] = max(int(elapsed), 0)
        for counter in ("tool_calls", "tool_errors", "refused", "held"):
            event[counter] = getattr(run, counter)
        if run.unfinished:
            event["unfinished"] = run.unfinished     # acting calls with no result when the turn ended
        event["tools"] = _tool_rows(run.tools)
        event["attempts"] = _attempt_rows(run, status)
        if run.attempts_dropped:
            event["attempts_dropped"] = run.attempts_dropped
        # A yes only, when the turn read outside content: the app's memory then keeps nothing inferred from it.
        if run.outside or getattr(self, "_taint", None):
            event["outside"] = True
        await self._emit("run", event)
