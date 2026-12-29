"""Correlation ids for engine logs (B5).

One short id per voice turn, work task or background task. Every loguru line logged
while it is bound carries it as `{extra[cid]}` (server.py prints it, '-' when there is
none), and host.emit adds it to the "security", "work" and "task" events it writes, so
one turn can be followed from the engine log to the app log and security.log.

    with logcid.bind(logcid.new_cid("v")):
        ...  # every logger.* call here, and every task created here, carries the id

`patch(record)` is the loguru patcher: it fills the default cid and strips keys and
tokens from the message (same shapes as electron/services/log-redact.js, via audit.redact).
"""

from __future__ import annotations

import copy
import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

from loguru import logger

from jarvis_voice import pin_mask
from jarvis_voice.audit import redact

MAX_CID = 40

_current: ContextVar[str] = ContextVar("jarvis_cid", default="")


def new_cid(prefix: str = "") -> str:
    """A short random id, e.g. "v-3fa91c". Not a secret; only for joining log lines."""
    body = secrets.token_hex(3)
    return f"{prefix}-{body}" if prefix else body


def clean(cid: Any) -> str:
    """A cid safe to print: word characters, dot and dash only, capped."""
    text = "".join(ch for ch in str(cid or "") if ch.isalnum() or ch in "-_.")
    return text[:MAX_CID]


def current() -> str:
    """The cid bound in this context ("" when none)."""
    return _current.get()


@contextmanager
def bind(cid: Any) -> Iterator[str]:
    """Bind `cid` for loguru lines and host events in this context (and tasks created in it)."""
    value = clean(cid)
    if not value:
        yield ""
        return
    token = _current.set(value)
    try:
        with logger.contextualize(cid=value):
            yield value
    finally:
        _current.reset(token)


def patch(record: dict[str, Any]) -> None:
    """loguru patcher: default cid and redacted message/extra. Never raises."""
    try:
        extra = record["extra"]
        if not extra.get("cid"):
            extra["cid"] = _current.get() or "-"
        record["message"] = pin_mask.scrub(redact(record["message"]))
        for key, value in list(extra.items()):
            if isinstance(value, str) and key != "cid":
                extra[key] = pin_mask.scrub(redact(value))
        _patch_exception(record)
    except Exception:  # noqa: BLE001 — logging must never break the engine
        pass


def _patch_exception(record: dict[str, Any]) -> None:
    """`logger.exception(...)` prints str(error) after the traceback: redact that text too.

    The traceback itself holds only file names and code lines (diagnose=False in server.py).
    """
    exc = record.get("exception")
    if exc is None or exc.value is None:
        return
    text = str(exc.value)
    clean_text = redact(text)
    if clean_text == text:
        return
    try:
        value = copy.copy(exc.value)
        value.args = (clean_text,)
        if str(value) != clean_text:
            raise TypeError("custom __str__")
    except Exception:  # noqa: BLE001 — an exception type that cannot be copied: plain one, same text
        value = RuntimeError(f"{type(exc.value).__name__}: {clean_text}")
    value.__traceback__ = exc.value.__traceback__
    record["exception"] = exc._replace(type=type(value), value=value)


# Engine log format: time, level, module, cid, message.
FORMAT = (
    "<green>{time:YYYY-MM-DD HH:mm:ss.SSS}</green> | <level>{level: <8}</level> | "
    "<cyan>{name}</cyan>:<cyan>{line}</cyan> | cid={extra[cid]} - <level>{message}</level>"
)


def install() -> None:
    """Patcher for every engine log line (server.py calls this once, before adding sinks)."""
    logger.configure(patcher=patch, extra={"cid": "-"})


def add_sink(target: Any, level: str = "INFO", **kwargs: Any) -> int:
    """One engine sink: the cid format, and backtrace/diagnose OFF (security review E-10:
    loguru's diagnose=True prints every local variable of a traceback, keys included)."""
    return logger.add(target, level=level, format=FORMAT, backtrace=False, diagnose=False, **kwargs)
