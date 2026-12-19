"""The app's one risk-based permission table (remediation plan S05; desktop agent plan T-047), engine side.

The table is written in the app (electron/services/safety/rules.js) and exported to
rules_table.json beside this file by tools/gen-rules-table.js; a Node test fails when the JSON is
not in sync, and tests/test_rules_table.py checks that `decide` here gives the same answers as the
app's for every kind, origin, taint and workflow risk (rules_table_vectors.json).

    decide(kind, origin=None, taint=None, workflow=False, risk=None) -> Decision

    kind      a People kind (identity_gate.KINDS): talk, everyday, own_memory, change_files, ...
    origin    local_voice | local_typed | remote_phone | background | screen_only
              (None or unknown: the strictest effect of all origins for that kind)
    taint     none | screen (only the screen was read) | untrusted (None: none; unknown: untrusted)
    workflow  True for a step of a planned workflow
    risk      the step's own risk: low | medium | high (raises the kind's risk, never lowers it;
              unknown text counts as high)

    Decision.effect   allow | confirm | prove | deny
    Decision.dry_run  "show the plan and wait for yes before doing" (medium and high risk workflow
                      steps; owner decision, 19 Dec 2026). A workflow step carries {kind, risk}.

Pure: no I/O after the table is read once, never raises from `decide` (a table that cannot be read
answers deny for everything). Nothing in the engine is gated by this file yet: the app consults the
table next to its existing gates, log-only first (docs/SECURITY_AUDIT.md, "Remediation S05").
"""

from __future__ import annotations

import json
import os
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any

TABLE_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "rules_table.json")


@dataclass(frozen=True)
class Decision:
    effect: str
    risk: str
    dry_run: bool
    kind: str
    origin: str
    taint: str
    workflow: bool
    notes: tuple[str, ...] = field(default_factory=tuple)


_TABLE: dict[str, Any] | None = None


def load(path: str | None = None) -> dict[str, Any]:
    """The table (read once and kept). Raises when the file is missing or malformed."""
    global _TABLE
    if path is None and _TABLE is not None:
        return _TABLE
    with open(path or TABLE_FILE, encoding="utf-8") as handle:
        table = json.load(handle)
    for key in ("kinds", "origins", "taints", "risks", "effects", "strictness", "rows", "taint_rules", "workflow"):
        if key not in table:
            raise ValueError(f"rules table: '{key}' missing")
    if path is None:
        _TABLE = table
    return table


def _blank(value: Any) -> bool:
    return value is None or value == ""


def decide(
    kind: str, origin: str | None = None, taint: str | None = None, workflow: bool = False,
    risk: str | None = None, *, table: dict[str, Any] | None = None,
) -> Decision:
    """The table's answer for one kind. Never raises: a table that cannot be read or used denies."""
    try:
        return _decide(kind, origin, taint, workflow, risk, table or load())
    except Exception:  # noqa: BLE001 - no usable table: nothing is allowed by it
        name = kind[:40] if isinstance(kind, str) else ""
        return Decision("deny", "high", False, name, str(origin or "unknown")[:40], "untrusted", workflow is True, ("no_table",))


def _decide(kind: Any, origin: Any, taint: Any, workflow: Any, risk: Any, t: dict[str, Any]) -> Decision:
    strict: dict[str, int] = t["strictness"]
    rank = lambda effect: strict.get(effect, strict["deny"])  # noqa: E731
    risk_rank = {name: i for i, name in enumerate(t["risks"])}
    notes: list[str] = []

    good_origin = origin if origin in t["origins"] else None
    if good_origin is None:
        notes.append("unknown_origin")
    taint_now = "none"
    if not _blank(taint):
        if taint in t["taints"]:
            taint_now = str(taint)
        else:
            taint_now = "untrusted"
            notes.append("unknown_taint")
    is_workflow = workflow is True
    step_risk = None if _blank(risk) else (risk if risk in t["risks"] else "high")

    if kind not in t["kinds"]:
        return Decision("deny", "high", False, str(kind or "")[:40] if isinstance(kind, str) else "",
                        good_origin or "unknown", taint_now, is_workflow, tuple(notes + ["unknown_kind"]))
    row = t["rows"][kind]
    if good_origin:
        effect = row["effects"][good_origin]
    else:
        effect = max((row["effects"][o] for o in t["origins"]), key=rank)
    notes.append("row")

    rule = t["taint_rules"].get(taint_now)
    if rule and kind not in rule["unless"] and rank(rule["at_least"]) > rank(effect):
        effect = rule["at_least"]
        notes.append("taint")
    level = row["risk"]
    if step_risk and risk_rank[step_risk] > risk_rank[level]:
        level = step_risk
    flow = t["workflow"]
    if is_workflow and level == flow["ask_every_time_risk"] and rank(flow["ask_every_time_at_least"]) > rank(effect):
        effect = flow["ask_every_time_at_least"]
        notes.append("workflow_high")
    if step_risk == "high" and rank(t["step_high_at_least"]) > rank(effect):
        effect = t["step_high_at_least"]
        notes.append("step_high")
    dry_run = is_workflow and level in flow["dry_run_risks"] and effect != "deny"
    return Decision(effect, level, dry_run, kind, good_origin or "unknown", taint_now, is_workflow, tuple(notes))


def decide_all(kinds: Iterable[str] | str, **ctx: Any) -> Decision:
    """The strictest answer over every kind a call touches; risk and dry-run over all of them.

    As the app's decideAll: a list or tuple is the kinds (a set too, in sorted order); anything else
    (a bare string, None, a number) is one kind, so 'run_command' is judged as run_command, not
    letter by letter.
    """
    if isinstance(kinds, (list, tuple)):
        items = list(kinds)
    elif isinstance(kinds, (set, frozenset)):
        items = sorted(kinds, key=str)
    else:
        items = [kinds]
    seen: list[str] = []
    for kind in items:
        value = kind[:40] if isinstance(kind, str) else ""
        if value not in seen:
            seen.append(value)
        if len(seen) >= 16:
            break
    if not seen:
        seen.append("")
    answers = [decide(k, **ctx) for k in seen]
    try:
        strict = (ctx.get("table") or load())["strictness"]
        order = (ctx.get("table") or load())["risks"]
    except Exception:  # noqa: BLE001
        return answers[0]
    worst = answers[0]
    for one in answers[1:]:
        if strict.get(one.effect, 3) > strict.get(worst.effect, 3):
            worst = one
    level = max((a.risk for a in answers), key=order.index)
    dry = any(a.dry_run for a in answers) and worst.effect != "deny"
    return Decision(worst.effect, level, dry, worst.kind, worst.origin, worst.taint, worst.workflow, worst.notes)
