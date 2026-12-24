"""Usage log: one JSON line per brain call, under Jarvis Data/usage/usage-YYYY-MM.jsonl.

    {"ts": 1764660000.0, "provider": "ollama", "model": "qwen3:8b", "kind": "voice_turn",
     "ok": true, "input_tokens": 1200, "output_tokens": 85, "cache_read_tokens": null,
     "cost_usd": null, "duration_ms": 2310, "rung": 0}

Only these fields are ever written (a whitelist) — never prompt text, a reply, a key or
a URL. Token counts are null when the provider did not say; cost is null unless the
provider itself reported it (a local Ollama brain has no price). One file per month keeps
each file small; `totals(days)` reads only the months it needs. A torn last line is skipped.

`input_tokens` are the tokens read fresh; `cache_read_tokens` the ones the provider served
from its prompt cache (Anthropic counts them apart). `rung` says which brain answered: 0 the
main brain, 1.. a spare from the Settings ladder, null where there is no ladder position.

Who writes: the conversation brain (agent.py: voice_turn / work), background tasks
(tasks/runner.py), deep research (research.py), the world brief (world.py: brief), the soul
(soul.py: reflection), the Visual Hub (visual.py: visual, and summary for a meeting summary),
the interpreter (interpreter.py: translation) and the app's own memory digest
(electron/services/usage-log.js: memory_digest), which appends the same line shape.

Cost of one call: Claude Code's `total_cost_usd` is a RUNNING total for the whole process, not the
price of the turn that just ended. A writer that keeps one client for many turns (the conversation
brain, a background task, the interpreter) passes it through a `CostMeter`, which stores the
difference; a writer that opens one client per call (research, brief, soul, Visual Hub) has
nothing to subtract.

Known gap: research, the brief, the soul and the Visual Hub write their line when the SDK's
ResultMessage arrives. A run that is cancelled, stopped by the user or times out before that has
spent tokens nobody reported, so it leaves no line and those kinds under-count in that case.

`totals()` never invents a cost. Where a line has no reported cost, it adds an ESTIMATE from
the list prices in usage_prices.py into `est_cost_usd`, apart from `cost_usd`; a line with
neither is counted in `unpriced_calls`.
"""

from __future__ import annotations

import json
import math
import re
import threading
import time
from pathlib import Path
from typing import Any

KINDS = (
    "voice_turn", "work", "background_task", "research", "summary",
    "brief", "reflection", "visual", "translation", "memory_digest",
    "recall_rephrase",  # plan I14: a memory search's words said another way (recall_retry.py)
)
# The kinds that are a turn of the conversation brain (`totals()["last_turn"]`).
TURN_KINDS = ("voice_turn", "work")
MAX_NAME_CHARS = 120
_NAME = re.compile(r"[^A-Za-z0-9._:/@+-]")

_lock = threading.Lock()


def usage_dir() -> Path:
    from jarvis_voice.tasks.store import data_root

    return data_root() / "usage"


def _name(value: Any) -> str:
    """A provider / model id, cleaned to a short safe token (no spaces, no free text)."""
    return _NAME.sub("", str(value or ""))[:MAX_NAME_CHARS]


def _count(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number >= 0 else None


def _cost(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return round(number, 6) if number >= 0 and number == number else None


class CostMeter:
    """Turns Claude Code's running `total_cost_usd` into the cost of each turn.

    One meter per long-lived client. `step(total, client)` returns what was spent since the last
    step. It starts again from zero for a new `client` object, and when the total went DOWN (the
    SDK zeroes it after a conversation reset). A turn that is not stepped (an aborted one) is not
    lost: its spend is in the next step's difference.
    """

    def __init__(self) -> None:
        self._last: float | None = None
        self._owner: Any = None

    def reset(self) -> None:
        self._last, self._owner = None, None

    def step(self, total: Any, client: Any = None) -> float | None:
        if client is not self._owner:
            self._last, self._owner = None, client
        value = _cost(total)
        if value is None:
            return None   # not reported this time: the last known total stays
        last, self._last = self._last, value
        if last is None or value < last:
            return value
        return round(value - last, 6)


def _file_for(ts: float, root: Path) -> Path:
    return root / time.strftime("usage-%Y-%m.jsonl", time.localtime(ts))


def record(provider: Any, model: Any, *, kind: Any = "voice_turn", ok: bool = True,
           input_tokens: Any = None, output_tokens: Any = None, cost_usd: Any = None,
           duration_ms: Any = None, cache_read_tokens: Any = None, rung: Any = None,
           now: float | None = None, root: Path | None = None) -> dict[str, Any] | None:
    """Append one line. Returns the stored entry (None if it could not be written)."""
    ts = time.time() if now is None else float(now)
    kind = str(kind or "")
    entry = {
        # Cut, not rounded, to the millisecond: a rounded-up stamp could lie past a read made in the same clock tick.
        "ts": math.floor(ts * 1000) / 1000,
        "provider": _name(provider).lower(),
        "model": _name(model),
        "kind": kind if kind in KINDS else "other",
        "ok": bool(ok),
        "input_tokens": _count(input_tokens),
        "output_tokens": _count(output_tokens),
        "cache_read_tokens": _count(cache_read_tokens),
        "cost_usd": _cost(cost_usd),
        "duration_ms": _count(duration_ms),
        "rung": _count(rung),
    }
    folder = root if root is not None else usage_dir()
    line = json.dumps(entry, ensure_ascii=True) + "\n"
    with _lock:
        try:
            folder.mkdir(parents=True, exist_ok=True)
            with open(_file_for(ts, folder), "a", encoding="utf-8") as handle:
                handle.write(line)
        except OSError:
            return None
    return entry


def record_result(provider: Any, model: Any, message: Any, *, kind: str, ok: bool | None = None,
                  duration_ms: Any = None, rung: Any = None, root: Path | None = None,
                  meter: CostMeter | None = None, client: Any = None) -> dict[str, Any] | None:
    """One line from the SDK's ResultMessage of a finished call (research, brief, soul, Visual Hub,
    interpreter). Reads only the token counts, the duration and, on the user's own Anthropic key,
    the cost Claude Code reports (its figure is Claude's price list, so it means nothing for another
    provider). That figure is a running total of the client: a caller that sends more than one
    turn through one client passes its `meter` (and the `client`), so the line holds this turn only.
    Bookkeeping never breaks the call: any failure here returns None.
    """
    try:
        used = getattr(message, "usage", None)
        used = used if isinstance(used, dict) else {}
        name = _name(provider).lower()
        if not name:
            return None
        failed = bool(getattr(message, "is_error", False))
        cost = getattr(message, "total_cost_usd", None)
        if meter is not None:
            cost = meter.step(cost, client)
        return record(
            name, model, kind=kind, ok=(not failed) if ok is None else ok,
            input_tokens=used.get("input_tokens"), output_tokens=used.get("output_tokens"),
            cache_read_tokens=used.get("cache_read_input_tokens"),
            cost_usd=cost if name == "anthropic" else None,
            duration_ms=duration_ms if duration_ms is not None else getattr(message, "duration_ms", None),
            rung=rung, root=root,
        )
    except Exception:  # noqa: BLE001 — the log is never a reason for a call to fail
        return None


def _months(since: float, until: float) -> list[str]:
    names: list[str] = []
    year, month = time.localtime(since)[:2]
    end = time.localtime(until)[:2]
    while (year, month) <= end:
        names.append(f"usage-{year:04d}-{month:02d}.jsonl")
        month += 1
        if month > 12:
            year, month = year + 1, 1
    return names


def entries(days: float = 30, *, now: float | None = None, root: Path | None = None) -> list[dict[str, Any]]:
    """Stored lines from the last `days` days, oldest first."""
    until = time.time() if now is None else float(now)
    since = until - max(0.0, float(days)) * 86400
    folder = root if root is not None else usage_dir()
    out: list[dict[str, Any]] = []
    for name in _months(since, until):
        path = folder / name
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        for raw in text.splitlines():
            try:
                item = json.loads(raw)
            except ValueError:
                continue  # torn or foreign line
            if not isinstance(item, dict):
                continue
            ts = item.get("ts")
            if isinstance(ts, (int, float)) and since <= ts <= until:
                out.append(item)
    out.sort(key=lambda item: item["ts"])
    return out


def _bucket() -> dict[str, Any]:
    return {
        "calls": 0, "ok": 0, "input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0,
        "cost_usd": None, "est_cost_usd": None, "unpriced_calls": 0, "duration_ms": 0,
    }


def _add(bucket: dict[str, Any], item: dict[str, Any], estimate: float | None) -> None:
    bucket["calls"] += 1
    bucket["ok"] += 1 if item.get("ok") else 0
    for key in ("input_tokens", "output_tokens", "cache_read_tokens", "duration_ms"):
        value = _count(item.get(key))
        if value is not None:
            bucket[key] += value
    cost = _cost(item.get("cost_usd"))
    if cost is not None:
        bucket["cost_usd"] = round((bucket["cost_usd"] or 0.0) + cost, 6)
    elif estimate is not None:
        bucket["est_cost_usd"] = round((bucket["est_cost_usd"] or 0.0) + estimate, 6)
    else:
        bucket["unpriced_calls"] += 1


def totals(days: float = 30, *, now: float | None = None, root: Path | None = None) -> dict[str, Any]:
    """Sums over the last `days` days: overall, per provider, per model and per kind of work.

    In every bucket:
      cost_usd        what the providers themselves reported; null until one call had it;
      est_cost_usd    an ESTIMATE for the calls with no reported cost, from the list prices in
                      usage_prices.py (dated `prices_as_of`); null until one call could be priced;
      unpriced_calls  calls with neither (no list price for that brain, or no token counts).
    The two money figures never overlap, and neither is ever 0 just because nothing is known.

    `by_model` is keyed "provider:model" and each entry also names its provider and model.
    `last_turn` is the newest conversation turn in the window (voice_turn or work): which brain
    answered it and its place on the ladder (`rung`: 0 main, 1.. a spare), or null.
    It is the newest LOGGED turn: the last brain turn, not always the last answer heard.
    """
    from jarvis_voice import usage_prices

    overall = _bucket()
    by_provider: dict[str, dict[str, Any]] = {}
    by_model: dict[str, dict[str, Any]] = {}
    by_kind: dict[str, dict[str, Any]] = {}
    last_turn: dict[str, Any] | None = None
    for item in entries(days, now=now, root=root):
        provider = str(item.get("provider") or "unknown")
        model = str(item.get("model") or "")
        estimate = None
        if _cost(item.get("cost_usd")) is None:
            estimate = usage_prices.estimate(
                provider, model, _count(item.get("input_tokens")), _count(item.get("output_tokens")),
                _count(item.get("cache_read_tokens")), item.get("ts"),
            )
        _add(overall, item, estimate)
        _add(by_provider.setdefault(provider, _bucket()), item, estimate)
        _add(by_model.setdefault(f"{provider}:{model}", {**_bucket(), "provider": provider, "model": model}), item, estimate)
        _add(by_kind.setdefault(str(item.get("kind") or "other"), _bucket()), item, estimate)
        if item.get("kind") in TURN_KINDS:
            last_turn = {
                "ts": item.get("ts"), "provider": provider, "model": model, "kind": item.get("kind"),
                "ok": bool(item.get("ok")), "rung": _count(item.get("rung")),
            }
    return {
        "days": days, **overall, "by_provider": by_provider, "by_model": by_model, "by_kind": by_kind,
        "last_turn": last_turn, "prices_as_of": usage_prices.AS_OF,
    }
