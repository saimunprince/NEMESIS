"""Per-turn run record: tools called, errors, time, and the `run` event at the end of a turn.
Split out of agent.py as a mixin."""

from __future__ import annotations

import time
from typing import Any, TYPE_CHECKING

from jarvis_voice import bg_gate, logcid, self_state
from jarvis_voice.agent_labels import _Run, guard_kind, run_kind, RUN_MAX_TOOLS, run_tool_name

if TYPE_CHECKING:
    from jarvis_voice.agent_sdk import ToolResultBlock


class RunsMixin:
    """Per-turn run record (part of AgentBrain)."""

    # ── Kaam ka hisaab ("run") ──────────────────────────────────────────────

    def _run_begin(self, trigger: str) -> None:
        """Turn shuru — hisaab ek hi dafa khulta hai (kaam ke beech ka jumla wohi turn hai)."""
        if self._run is None:
            self._run = _Run(trigger=trigger, started=time.monotonic())
            bg_gate.turn_started(id(self))   # local brain: stop background jobs, the user's turn comes first
            # New turn, new correlation id — or the caller's (a work task binds its own before `say`).
            inherited = logcid.current()
            self._cid = inherited if inherited and inherited != self._cid else logcid.new_cid("v")

    def _run_tool(self, key: str, name: str) -> None:
        """Pehre se guzra tool chala."""
        self._run_begin("user")
        run = self._run
        assert run is not None
        short = run_tool_name(name)
        run.tool_calls += 1
        run.keys[key] = short
        run.tools.setdefault(short, [0, 0, 0])[0] += 1

    def _run_time(self, key: str, ms: int | None) -> None:
        """Tool kitni der chala: us ke naam ke hisaab mein jor do (Status → tools; ms ki ginti, kuch aur nahi)."""
        run = self._run
        if run is None or ms is None or ms < 0:
            return
        counts = run.tools.get(run.keys.get(key, ""))
        if counts is not None:
            counts[2] += ms

    def _run_result(self, block: ToolResultBlock, ran: bool) -> None:
        """Tool ka natija: chala hua tool nakaam (`is_error`), ya pehre ne rad / roka (chala hi nahi)."""
        run = self._run
        if run is None:
            return
        if ran:
            if block.is_error:
                run.tool_errors += 1
                counts = run.tools.get(run.keys.get(block.tool_use_id, ""))
                if counts is not None:
                    counts[1] += 1
                self._learn(run.keys.get(block.tool_use_id, ""), block.content)
                # Self-awareness (off by default): the kind of failure, for the app's reflection. Never its text.
                self_state.note_failure(run, run.keys.get(block.tool_use_id, ""), block.content)
            return
        kind = guard_kind(block.content)
        if kind == "refused":
            run.refused += 1
        elif kind == "held":
            run.held += 1

    def _run_check(self, status: str) -> None:
        """Verified completion (verify_done.py): what the check of one finished call found, counted for the run."""
        run = self._run
        if run is not None and status:
            run.checks[status] = run.checks.get(status, 0) + 1

    def _run_claim_held(self) -> None:
        """A claim of done work that no tool made true was held back (honesty.py), counted for the run."""
        if self._run is not None:
            self._run.claims_held += 1

    async def _run_end(self, status: str, error_kind: str = "", *, steps: Any = 0) -> None:
        """Turn khatam: kaam hua ho (ya ghalti) to EK "run" paigham. Sirf baat / chup = kuch nahi."""
        bg_gate.turn_ended(id(self))
        self._nothing_heard.turn_over()  # every turn end, failed ones too (unheard.py window starts)
        run, self._run = self._run, None
        if run is None:
            return
        effort = getattr(self, "_effort_turn_over", None)
        if effort is not None:
            effort(run, status)  # plan I15: did this turn fail? (agent_effort.py)
        if status != "failed" and not (run.tool_calls or run.refused or run.held):
            return
        kind = (run.error_kind or run_kind(error_kind) or "unknown") if status == "failed" else ""
        tools = sorted(run.tools.items(), key=lambda item: -item[1][0])[:RUN_MAX_TOOLS]
        # Self-awareness (self_state.py): the run's checks, failure kinds and held claims. None while its
        # switch is off, and the event is then exactly what it was.
        facts = self_state.run_facts(run)
        await self._emit("run", {
            **({"self": facts} if facts is not None else {}),
            "mode": "new" if self._config.voice else "classic",
            "trigger": run.trigger,
            "status": status,
            "error_kind": kind,
            "steps": steps if isinstance(steps, int) and steps >= 0 else 0,
            "tool_calls": run.tool_calls,
            "tool_errors": run.tool_errors,
            "held": run.held,
            "refused": run.refused,
            "duration_ms": max(0, round((time.monotonic() - run.started) * 1000)),
            "tools": [{"name": name, "calls": calls, "errors": errors, "ms": ms} for name, (calls, errors, ms) in tools],
        })
