"""Engine se app (main process) ko khabar: stdout par ek JSON line.

    {"event": "ready", "port": 51234}
    {"event": "screen", "phase": "start"}

App (electron/services/voice-beta-manager.js) engine ka stdout line ba line
parhta hai. Jo line JSON nahi (kisi library ka chhapa hua kuch) wo wahan
nazar-andaz hoti hai, is liye yahan har khabar poori ek line mein jati hai.
"""

from __future__ import annotations

import json
import sys
import threading
from typing import Any

_lock = threading.Lock()

# Events that carry the correlation id of the turn / task they belong to (B5, logcid.py).
CID_EVENTS = frozenset({"security", "work", "task"})


def _with_cid(event: str, fields: dict[str, Any]) -> dict[str, Any]:
    if event not in CID_EVENTS or fields.get("cid"):
        return fields
    try:
        from jarvis_voice import logcid

        cid = logcid.current()
        if not cid and event == "task" and isinstance(fields.get("task"), dict):
            cid = logcid.clean(fields["task"].get("id"))  # a background task's own id
        return {**fields, "cid": cid} if cid else fields
    except Exception:  # noqa: BLE001 — an id must never cost the event
        return fields


def emit(event: str, **fields: Any) -> None:
    fields = _with_cid(event, fields)
    line = json.dumps({"event": event, **fields}, ensure_ascii=False)
    with _lock:
        try:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()
        except (OSError, ValueError):
            pass  # app ja chuki (pipe band): khabar sunne wala koi nahi
