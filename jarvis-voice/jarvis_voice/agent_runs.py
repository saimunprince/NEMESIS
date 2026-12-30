"""Written from docs/cleanroom/agent-parts.md (clean-room, 24 Dec 2026).

`RunsMixin`: what one turn of the brain did, in numbers. Which tools ran, how many failed, how many
the gate refused or held for a spoken OK, how long they took, and one `run` event at the end of a turn
in which work was done or which failed. The event feeds the admin's product insights and the
self-awareness feature, so it carries counts, short tool names and a machine error word only, never
the user's words, tool arguments, tool output or error details.

People's "REFUSED FOR NOW:" answers (an unclear or ambiguous speaker, a broken identity check, "prove
it first") count as refused, like every other refusal (owner finding 7 of the spec).
"""

from __future__ import annotations

import time

from jarvis_voice import bg_gate, logcid, self_state
from jarvis_voice.agent_labels import RUN_MAX_TOOLS, _Run, _refusal_text, guard_kind, run_kind, run_tool_name

_CALLS, _ERRORS, _MS = 0, 1, 2   # positions in a tools entry: [calls, errors, ms]
# People's answers for "not now" (agent_gate): a refusal, though guard_kind only knows "REFUSED:".
_PEOPLE_LATER_PREFIX = "REFUSED FOR NOW:"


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

    def _run_tool(self, key, name):
        """A call passed the gate."""
        run = self._open_run()
        short = run_tool_name(name)
        run.keys[key] = short          # so the result and its time find the tool again
        self._tool_entry(run, short)[_CALLS] += 1
        run.tool_calls += 1

    def _run_time(self, key, ms):
        run = self._run
        if run is None or ms is None or ms < 0:
            return
        entry = run.tools.get(run.keys.get(key))
        if entry is not None:
            entry[_MS] += ms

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
            return
        if getattr(block, "is_error", False):
            short = run.keys.get(getattr(block, "tool_use_id", None)) or "tool"
            self._tool_entry(run, short)[_ERRORS] += 1
            run.tool_errors += 1
            self._learn(short, content)
            self_state.note_failure(run, short, content)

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
        # A yes only, when the turn read outside content: the app's memory then keeps nothing inferred from it.
        if run.outside or getattr(self, "_taint", None):
            event["outside"] = True
        await self._emit("run", event)
