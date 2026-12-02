"""Usage log: one JSON line per brain call, under Jarvis Data/usage/usage-YYYY-MM.jsonl.

    {"ts": 1764660000.0, "provider": "ollama", "model": "qwen3:8b", "kind": "voice_turn",
     "ok": true, "input_tokens": 1200, "output_tokens": 85, "cost_usd": null, "duration_ms": 2310}

Only these fields are ever written (a whitelist) — never prompt text, a reply, a key or
a URL. Token counts are null when the provider did not say; cost is null unless it is
known (a local Ollama brain has no price). One file per month keeps each file small;
`totals(days)` reads only the months it needs. A torn last line is skipped.
"""

from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path
from typing import Any

KINDS = ("voice_turn", "work", "background_task", "research", "summary")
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


def _file_for(ts: float, root: Path) -> Path:
    return root / time.strftime("usage-%Y-%m.jsonl", time.localtime(ts))


def record(provider: Any, model: Any, *, kind: Any = "voice_turn", ok: bool = True,
           input_tokens: Any = None, output_tokens: Any = None, cost_usd: Any = None,
           duration_ms: Any = None, now: float | None = None, root: Path | None = None) -> dict[str, Any] | None:
    """Append one line. Returns the stored entry (None if it could not be written)."""
    ts = time.time() if now is None else float(now)
    kind = str(kind or "")
    entry = {
        "ts": round(ts, 3),
        "provider": _name(provider).lower(),
        "model": _name(model),
        "kind": kind if kind in KINDS else "other",
        "ok": bool(ok),
        "input_tokens": _count(input_tokens),
        "output_tokens": _count(output_tokens),
        "cost_usd": _cost(cost_usd),
        "duration_ms": _count(duration_ms),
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
    return {"calls": 0, "ok": 0, "input_tokens": 0, "output_tokens": 0, "cost_usd": None, "duration_ms": 0}


def _add(bucket: dict[str, Any], item: dict[str, Any]) -> None:
    bucket["calls"] += 1
    bucket["ok"] += 1 if item.get("ok") else 0
    for key in ("input_tokens", "output_tokens", "duration_ms"):
        value = _count(item.get(key))
        if value is not None:
            bucket[key] += value
    cost = _cost(item.get("cost_usd"))
    if cost is not None:
        bucket["cost_usd"] = round((bucket["cost_usd"] or 0.0) + cost, 6)


def totals(days: float = 30, *, now: float | None = None, root: Path | None = None) -> dict[str, Any]:
    """Sums over the last `days` days: overall, per provider and per task kind.

    cost_usd stays null until at least one call had a known cost.
    """
    overall = _bucket()
    by_provider: dict[str, dict[str, Any]] = {}
    by_kind: dict[str, dict[str, Any]] = {}
    for item in entries(days, now=now, root=root):
        _add(overall, item)
        _add(by_provider.setdefault(str(item.get("provider") or "unknown"), _bucket()), item)
        _add(by_kind.setdefault(str(item.get("kind") or "other"), _bucket()), item)
    return {"days": days, **overall, "by_provider": by_provider, "by_kind": by_kind}
