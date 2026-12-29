"""Security audit events from the engine to the app (B7).

    audit("tool_denied", tool="PowerShell", reason="...", cid="toolu_01...")

goes out on stdout as one JSON line through host.emit:

    {"event": "security", "kind": "tool_denied", "tool": "PowerShell", "reason": "...", "cid": "..."}

The app (voice-beta-manager.js) hands it to electron/services/security-log.js, which writes
<userData>/logs/security.log. Every string value is stripped of secret-looking text and capped
here too, so a key never leaves the engine even if the app side changes. Never raises.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from typing import Any

MAX_VALUE = 500
MAX_FIELDS = 24

KINDS = frozenset({
    "ipc_refused", "nav_blocked", "command_blocked", "tool_denied", "approval",
    "sign_in", "sign_out", "skill_saved", "key_saved",
    # Phase F workspace / Jarvis Browser / map tools (workspaces.py): one line per call with its status.
    "workspace_tool",
})

# Same shapes as electron/services/log-redact.js (specific shapes first, generic pairs last).
_RULES: list[tuple[re.Pattern[str], Any]] = [
    (re.compile(r"\beyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]*"), "<jwt>"),
    (re.compile(r"\b(Bearer|Basic)\s+[\w.~+/=-]{8,}", re.I), r"\1 <token>"),
    (re.compile(r"\bsb_(?:secret|publishable)_[\w-]{8,}"), "<supabase-key>"),
    (re.compile(r"\bAIza[\w-]{20,}"), "<google-key>"),
    (re.compile(r"\bya29\.[\w.-]{10,}"), "<google-token>"),
    (re.compile(r"\b1//0[\w-]{20,}"), "<google-token>"),
    (re.compile(r"\bsk-ant-[\w-]{8,}"), "<anthropic-key>"),
    (re.compile(r"\bsk-or-[\w-]{8,}"), "<openrouter-key>"),
    (re.compile(r"\bsk-[\w-]{16,}"), "<openai-key>"),
    (re.compile(r"\bgsk_[\w-]{16,}"), "<groq-key>"),
    (re.compile(r"\bxai-[\w-]{20,}"), "<xai-key>"),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}"), "<github-token>"),
    (re.compile(r"\bxox[abposr]-[\w-]{10,}"), "<slack-token>"),
    (re.compile(r"\bhf_[A-Za-z0-9]{20,}"), "<hf-token>"),
    (re.compile(r"\b(?:sk|rk)_(?:live|test)_\w{10,}"), "<stripe-key>"),
    (
        re.compile(
            r"(\b[\w-]*(?:api[_-]?key|apikey|key|token|secret|password|passwd|pwd|signature|sig|auth|"
            r"code_verifier|refresh_token|access_token|id_token|client_secret)[\"']?\s*[=:]\s*[\"']?)"
            r"([^\s\"'&,;}<>]{4,})",
            re.I,
        ),
        lambda m: m.group(0) if re.fullmatch(r"<[\w-]+>", m.group(2)) else f"{m.group(1)}<redacted>",
    ),
]


def redact(text: Any) -> str:
    """The text with secret-looking parts replaced by short placeholders. Never raises."""
    try:
        out = text if isinstance(text, str) else str(text)
        for pattern, to in _RULES:
            out = pattern.sub(to, out)
        return out
    except Exception:  # noqa: BLE001 — logging must never break the engine
        return "[redaction failed]"


def _pin_scrub(text: str) -> str:
    """SEC-15: the digits of a PIN the user just gave never go into a security event (pin_mask.py)."""
    try:
        from jarvis_voice import pin_mask

        return pin_mask.scrub(text)
    except Exception:  # noqa: BLE001
        return text


def _clean(value: Any) -> Any:
    if isinstance(value, bool) or (isinstance(value, (int, float)) and value == value and abs(value) != float("inf")):
        return value
    if isinstance(value, str):
        text = value
    else:
        try:
            text = json.dumps(value, ensure_ascii=False, default=str)
        except Exception:  # noqa: BLE001
            text = "[unserializable]"
    text = _pin_scrub(redact(text))
    return text if len(text) <= MAX_VALUE else text[:MAX_VALUE] + "…"


def _host_emit(event: str, **fields: Any) -> None:
    from jarvis_voice.host import emit

    emit(event, **fields)


# Where events go (tests swap it).
send: Callable[..., None] = _host_emit


def build(kind: str, /, **fields: Any) -> dict[str, Any]:
    """The cleaned event fields (without the "event" key)."""
    out: dict[str, Any] = {"kind": kind if kind in KINDS else _clean(kind or "unknown")}
    count = 0
    for raw_key, value in fields.items():
        if value is None or callable(value):
            continue
        if count >= MAX_FIELDS:
            out["truncated_fields"] = True
            break
        key = re.sub(r"[^\w.-]", "_", str(raw_key))[:40]
        if key in ("correlation_id", "correlationId"):
            key = "cid"
        if not key or key in ("kind", "event"):
            continue
        out[key] = _clean(value)
        count += 1
    return out


def audit(kind: str, /, **fields: Any) -> None:
    """Send one security event to the app. Never raises."""
    try:
        send("security", **build(kind, **fields))
    except Exception:  # noqa: BLE001 — a lost audit line must never stop a tool decision
        pass
