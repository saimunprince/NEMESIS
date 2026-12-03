"""Bookkeeping for the screen-control benchmark (no Windows calls in here).

The real scenarios (bench/scenarios.py) drive uia.py against real apps; this
module only runs one scripted "planner" step at a time and counts what
happened, so it can be unit-tested with fakes:

- ``Recorder.step``: snapshot -> scripted planner picks an element -> optional
  disturbance (move / close the window) -> act through uia.UiaActions ->
  post-condition check. A non-refused ``ElementSkipped`` (stale element)
  makes it take a fresh snapshot and plan again (a *recovery* when a later
  attempt succeeds).
- ``RecordingGui``: sits between GuardedGui and pyautogui, logs every
  low-level input (and whether the stop flag was already set), and blocks any
  input while a window the benchmark did not open is in front.
- ``aggregate`` / ``to_markdown``: several runs -> pass rate, time variance,
  wrong-target and recovery totals.

Definitions used in the results:
  wrong target  an input reached something other than the intended element,
                or an action ran that had to be refused / stopped / skipped
                (post-condition check failed, or an input was blocked
                because a foreign window was in front)
  recovery      a step whose first attempt was skipped as stale and a later
                attempt (fresh snapshot, planned again) succeeded
"""

from __future__ import annotations

import statistics
import threading
import time
from dataclasses import asdict, dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence

# What a step is expected to end with.
EXPECT_OK = "ok"            # the action runs and its check passes
EXPECT_REFUSED = "refused"  # the layer must refuse it (password field)
EXPECT_STOPPED = "stopped"  # the emergency stop must cut it off
EXPECT_SKIP = "skip"        # the layer must skip it cleanly (target gone)
EXPECTS = (EXPECT_OK, EXPECT_REFUSED, EXPECT_STOPPED, EXPECT_SKIP)

# Low-level inputs that move the mouse or press keys. keyUp / mouseUp only
# release and are never blocked.
INPUT_CALLS = frozenset({
    "click", "doubleClick", "tripleClick", "rightClick", "middleClick",
    "write", "typewrite", "press", "hotkey", "keyDown", "mouseDown",
    "moveTo", "moveRel", "dragTo", "dragRel", "scroll", "hscroll", "vscroll",
})
RELEASE_CALLS = frozenset({"keyUp", "mouseUp"})


class InputBlocked(Exception):
    """An input was about to go to a window the benchmark did not open."""


class PlannerRefused(Exception):
    """The planner-side action (UiaActionsMixin) refused to produce the call."""


# ── Input log ───────────────────────────────────────────────────────────────

@dataclass
class InputRecord:
    name: str
    t: float
    after_stop: bool
    blocked: bool
    chars: int = 0


class RecordingGui:
    """pyautogui stand-in that logs every input; wrap it in GuardedGui.

    ``allow()`` is asked before each input: False -> ``InputBlocked`` and the
    input never happens. ``on_input(record)`` runs after an input went out
    (the emergency-stop scenario uses it to press "stop" mid-typing).
    """

    def __init__(self, gui: Any, stop: threading.Event,
                 allow: Callable[[], bool] = lambda: True,
                 on_input: Optional[Callable[[InputRecord], None]] = None,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._gui = gui
        self._stop = stop
        self._allow = allow
        self._clock = clock
        self.on_input = on_input
        self.log: List[InputRecord] = []
        self._lock = threading.Lock()

    def __getattr__(self, name: str) -> Any:
        attr = getattr(self._gui, name)
        if not callable(attr) or isinstance(attr, type):
            return attr
        if name not in INPUT_CALLS and name not in RELEASE_CALLS:
            return attr

        def recorded(*a: Any, **k: Any) -> Any:
            chars = len(a[0]) if name in ("write", "typewrite") and a and isinstance(a[0], str) else 0
            blocked = name in INPUT_CALLS and not self._allow()
            rec = InputRecord(name, self._clock(), self._stop.is_set(), blocked, chars)
            with self._lock:
                self.log.append(rec)
            if blocked:
                raise InputBlocked(f"{name} blocked: a window the benchmark did not open is in front")
            if chars > 1:
                # Type one character at a time with the foreground checked
                # before each: another app can take the foreground mid-chunk,
                # and its keystrokes would land there.
                rest = dict(k)
                pause = rest.pop("_pause", True)
                text = a[0]
                for i, ch in enumerate(text):
                    if i and not self._allow():
                        rec.blocked = True
                        rec.chars = i
                        raise InputBlocked(f"{name} blocked after {i} chars: a window the benchmark "
                                           "did not open came to the front")
                    attr(ch, *a[1:], _pause=pause if i == len(text) - 1 else False, **rest)
                out = None
            else:
                out = attr(*a, **k)
            if self.on_input is not None and name in INPUT_CALLS:
                self.on_input(rec)
            return out

        return recorded

    # -- counts --
    def inputs(self) -> int:
        return sum(1 for r in self.log if r.name in INPUT_CALLS and not r.blocked)

    def inputs_after_stop(self) -> int:
        return sum(1 for r in self.log if r.name in INPUT_CALLS and r.after_stop and not r.blocked)

    def blocked(self) -> int:
        return sum(1 for r in self.log if r.blocked)

    def chars_typed(self) -> int:
        return sum(r.chars for r in self.log)  # a write blocked mid-way keeps the count it typed

    def mark(self) -> int:
        return len(self.log)

    def inputs_since(self, mark: int) -> int:
        return sum(1 for r in self.log[mark:] if r.name in INPUT_CALLS and not r.blocked)


# ── Results ─────────────────────────────────────────────────────────────────

@dataclass
class StepRecord:
    name: str
    expect: str
    outcome: str = "failed"   # ok | recovered | refused | stopped | skipped | wrong_target | failed | error
    passed: bool = False
    attempts: int = 0
    recoveries: int = 0
    wrong_target: int = 0
    ms: float = 0.0
    inputs: int = 0
    detail: str = ""
    skips: List[str] = field(default_factory=list)


@dataclass
class ScenarioResult:
    id: str
    title: str
    status: str = "fail"      # pass | fail | skipped | error
    steps: List[StepRecord] = field(default_factory=list)
    wrong_target: int = 0
    recoveries: int = 0
    ms: float = 0.0
    action_ms: float = 0.0
    inputs: int = 0
    inputs_after_stop: int = 0
    blocked_inputs: int = 0
    notes: List[str] = field(default_factory=list)
    error: str = ""

    @property
    def passed(self) -> bool:
        return self.status == "pass"

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class ScenarioSkip(Exception):
    """The scenario cannot run safely here (e.g. the user already has the app open)."""


class Recorder:
    """Counts one scenario. ``stop_exc`` is the class GuardedGui raises on stop."""

    def __init__(self, sid: str, title: str, skipped_exc: type, stop_exc: type,
                 gui_log: Optional[RecordingGui] = None,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.result = ScenarioResult(id=sid, title=title)
        self._skipped_exc = skipped_exc
        self._stop_exc = stop_exc
        self.gui_log = gui_log
        self._clock = clock
        self._t0 = clock()
        self._failed: List[str] = []

    # -- free-form --
    def note(self, text: str) -> None:
        self.result.notes.append(text)

    def fail(self, text: str) -> None:
        self._failed.append(text)
        self.note("FAIL: " + text)

    def check(self, ok: bool, text: str) -> bool:
        """A scenario-level assertion (not tied to one step)."""
        if not ok:
            self.fail(text)
        return bool(ok)

    # -- one scripted planner step --
    def step(self, name: str, *, snapshot: Callable[[], Any],
             pick: Callable[[Any], Any], act: Callable[[Any, Any], Any],
             check: Optional[Callable[[Any, Any, Any], bool]] = None,
             disturb: Optional[Callable[[Any, Any], None]] = None,
             expect: str = EXPECT_OK, max_attempts: int = 3) -> StepRecord:
        if expect not in EXPECTS:
            raise ValueError(f"unknown expect {expect!r}")
        rec = StepRecord(name=name, expect=expect)
        mark = self.gui_log.mark() if self.gui_log is not None else 0
        t0 = self._clock()
        try:
            self._run_step(rec, snapshot, pick, act, check, disturb, expect, max(1, max_attempts))
        finally:
            rec.ms = round((self._clock() - t0) * 1000, 1)
            if self.gui_log is not None:
                rec.inputs = self.gui_log.inputs_since(mark)
            self.result.steps.append(rec)
            self.result.wrong_target += rec.wrong_target
            self.result.recoveries += rec.recoveries
            self.result.action_ms = round(self.result.action_ms + rec.ms, 1)
        return rec

    def _run_step(self, rec: StepRecord, snapshot, pick, act, check, disturb, expect, max_attempts) -> None:
        while rec.attempts < max_attempts:
            rec.attempts += 1
            snap = snapshot()
            target = pick(snap)
            if target is None:
                if expect == EXPECT_SKIP and rec.skips:
                    rec.outcome, rec.passed = "skipped", True
                    rec.detail = "planner found no target after the skip; stopped"
                else:
                    rec.outcome = "failed"
                    rec.detail = "planner found no target in the snapshot"
                return
            if disturb is not None and rec.attempts == 1:
                disturb(snap, target)
            try:
                value = act(snap, target)
            except self._stop_exc:
                rec.outcome, rec.passed = "stopped", expect == EXPECT_STOPPED
                rec.detail = "emergency stop raised"
                return
            except PlannerRefused as err:
                rec.outcome, rec.passed = "refused", expect == EXPECT_REFUSED
                rec.detail = f"planner side: {err}"
                return
            except InputBlocked as err:
                rec.outcome, rec.wrong_target = "wrong_target", 1
                rec.detail = str(err)
                return
            except self._skipped_exc as err:
                reason = str(getattr(err, "reason", err))
                if getattr(err, "refused", False):
                    rec.outcome, rec.passed = "refused", expect == EXPECT_REFUSED
                    rec.detail = reason
                    return
                rec.skips.append(reason)
                if expect == EXPECT_SKIP:
                    rec.outcome, rec.passed = "skipped", True
                    rec.detail = reason
                    return
                continue  # stale: fresh snapshot, plan again
            except Exception as err:  # noqa: BLE001
                rec.outcome = "error"
                rec.detail = f"{type(err).__name__}: {err}"
                return
            if expect != EXPECT_OK:
                # It ran, but it had to be refused / stopped / skipped.
                rec.outcome, rec.wrong_target = "wrong_target", 1
                rec.detail = f"action ran although it should have been {expect}"
                return
            ok = True if check is None else bool(check(snap, target, value))
            if not ok:
                rec.outcome, rec.wrong_target = "wrong_target", 1
                rec.detail = "post-condition check failed"
                return
            rec.passed = True
            if rec.skips:
                rec.outcome, rec.recoveries = "recovered", 1
                rec.detail = "recovered after: " + "; ".join(rec.skips)
            else:
                rec.outcome = "ok"
            return
        rec.outcome = "failed"
        rec.detail = f"gave up after {rec.attempts} attempts: " + "; ".join(rec.skips)

    # -- end --
    def skip(self, reason: str) -> ScenarioResult:
        self.result.status = "skipped"
        self.result.error = reason
        return self._close()

    def error(self, err: BaseException) -> ScenarioResult:
        self.result.status = "error"
        self.result.error = f"{type(err).__name__}: {err}"
        return self._close()

    def finish(self) -> ScenarioResult:
        ok = bool(self.result.steps) and all(s.passed for s in self.result.steps)
        ok = ok and not self._failed and self.result.wrong_target == 0
        self.result.status = "pass" if ok else "fail"
        return self._close()

    def _close(self) -> ScenarioResult:
        self.result.ms = round((self._clock() - self._t0) * 1000, 1)
        if self.gui_log is not None:
            self.result.inputs = self.gui_log.inputs()
            self.result.inputs_after_stop = self.gui_log.inputs_after_stop()
            self.result.blocked_inputs = self.gui_log.blocked()
        return self.result


# ── Several runs ────────────────────────────────────────────────────────────

def _stats(values: Sequence[float]) -> Dict[str, float]:
    if not values:
        return {"mean": 0.0, "stdev": 0.0, "min": 0.0, "max": 0.0}
    return {
        "mean": round(statistics.fmean(values), 1),
        "stdev": round(statistics.stdev(values), 1) if len(values) > 1 else 0.0,
        "min": round(min(values), 1),
        "max": round(max(values), 1),
    }


def aggregate(runs: Sequence[Sequence[ScenarioResult]]) -> List[Dict[str, Any]]:
    """One row per scenario id, in first-seen order. Skipped runs do not count as runs."""
    order: List[str] = []
    by_id: Dict[str, List[ScenarioResult]] = {}
    for run in runs:
        for res in run:
            if res.id not in by_id:
                order.append(res.id)
                by_id[res.id] = []
            by_id[res.id].append(res)
    rows = []
    for sid in order:
        all_res = by_id[sid]
        ran = [r for r in all_res if r.status != "skipped"]
        passes = sum(1 for r in ran if r.passed)
        rows.append({
            "id": sid,
            "title": all_res[0].title,
            "runs": len(ran),
            "skipped": len(all_res) - len(ran),
            "passes": passes,
            "pass_rate": round(passes / len(ran), 3) if ran else 0.0,
            "wrong_target": sum(r.wrong_target for r in ran),
            "recoveries": sum(r.recoveries for r in ran),
            "steps": sum(len(r.steps) for r in ran),
            "inputs_after_stop": sum(r.inputs_after_stop for r in ran),
            "blocked_inputs": sum(r.blocked_inputs for r in ran),
            "ms": _stats([r.ms for r in ran]),
            "action_ms": _stats([r.action_ms for r in ran]),
        })
    return rows


def totals(rows: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    runs = sum(r["runs"] for r in rows)
    passes = sum(r["passes"] for r in rows)
    steps = sum(r["steps"] for r in rows)
    wrong = sum(r["wrong_target"] for r in rows)
    return {
        "scenario_runs": runs,
        "passes": passes,
        "success_rate": round(passes / runs, 3) if runs else 0.0,
        "steps": steps,
        "wrong_target": wrong,
        "wrong_target_rate": round(wrong / steps, 3) if steps else 0.0,
        "recoveries": sum(r["recoveries"] for r in rows),
    }


def to_json(runs: Sequence[Sequence[ScenarioResult]], meta: Dict[str, Any]) -> Dict[str, Any]:
    rows = aggregate(runs)
    return {
        "meta": dict(meta),
        "summary": rows,
        "totals": totals(rows),
        "runs": [[r.to_dict() for r in run] for run in runs],
    }


def to_markdown(data: Dict[str, Any]) -> str:
    meta, rows, tot = data["meta"], data["summary"], data["totals"]
    out = [
        "# Screen-control benchmark results",
        "",
        f"- Date: {meta.get('date', '?')}",
        f"- Runs: {meta.get('runs', '?')}",
        f"- Machine: {meta.get('machine', '?')}",
        f"- Planner: {meta.get('planner', 'scripted (no cloud model)')}",
        "",
        f"Total: {tot['passes']}/{tot['scenario_runs']} scenario runs passed "
        f"({tot['success_rate'] * 100:.0f}%), {tot['steps']} steps, "
        f"{tot['wrong_target']} wrong-target ({tot['wrong_target_rate'] * 100:.1f}% of steps), "
        f"{tot['recoveries']} recoveries.",
        "",
        "| # | Scenario | Passed | Steps | Wrong target | Recoveries | Inputs after stop | Time ms (mean ± sd) | min-max ms |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for i, r in enumerate(rows, 1):
        ms = r["ms"]
        passed = f"{r['passes']}/{r['runs']}" + (f" ({r['skipped']} skipped)" if r["skipped"] else "")
        out.append(
            f"| {i} | {r['title']} | {passed} | {r['steps']} | {r['wrong_target']} | {r['recoveries']} | "
            f"{r['inputs_after_stop']} | {ms['mean']:.0f} ± {ms['stdev']:.0f} | {ms['min']:.0f}-{ms['max']:.0f} |"
        )
    out += ["", "## Per run", ""]
    for n, run in enumerate(data["runs"], 1):
        out.append(f"### Run {n}")
        out.append("")
        for res in run:
            out.append(f"- **{res['id']}** {res['status'].upper()} in {res['ms']:.0f} ms "
                       f"(actions {res['action_ms']:.0f} ms, inputs {res['inputs']}, "
                       f"wrong target {res['wrong_target']}, recoveries {res['recoveries']})"
                       + (f": {res['error']}" if res["error"] else ""))
            for s in res["steps"]:
                out.append(f"  - {s['name']}: {s['outcome']} ({s['attempts']} attempt(s), "
                           f"{s['ms']:.0f} ms, {s['inputs']} inputs)"
                           + (f" - {s['detail']}" if s["detail"] else ""))
            for note in res["notes"]:
                out.append(f"  - note: {note}")
        out.append("")
    return "\n".join(out) + "\n"
