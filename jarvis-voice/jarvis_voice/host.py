"""Written from docs/cleanroom/engine-b.md (clean-room, 24 Dec 2026).

News for the app's main process. Every event is one JSON object on its own stdout line;
the app reads stdout line by line and skips anything that does not parse, so a line must
never be split. Keys, tokens and transcripts never go into an event.
"""

from __future__ import annotations

import json
import sys
import threading
from typing import Any

from jarvis_voice import logcid

# Events that carry the correlation id of the turn / task they belong to.
CID_EVENTS = frozenset({"security", "work", "task"})

_lock = threading.Lock()


def _with_cid(event: str, fields: dict[str, Any]) -> dict[str, Any]:
    if event not in CID_EVENTS or fields.get("cid"):
        return fields
    try:
        cid = logcid.current()
        if not cid and event == "task":
            task = fields.get("task")
            if isinstance(task, dict):
                cid = logcid.clean(task.get("id"))
        if cid:
            return {**fields, "cid": cid}
    except Exception:  # an id must never cost the event
        pass
    return fields


def emit(event: str, **fields: Any) -> None:
    """Write `{"event": event, **fields}` as one line on stdout."""
    payload = {"event": event, **_with_cid(event, fields)}
    line = json.dumps(payload, ensure_ascii=False) + "\n"
    with _lock:
        out = sys.stdout
        try:
            out.write(line)
            out.flush()
        except (OSError, ValueError):  # app gone or pipe closed
            pass
