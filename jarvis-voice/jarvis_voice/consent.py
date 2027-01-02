"""Answers the user gave once, kept by the engine (production readiness round 3).

Some data leaves the PC as an ordinary part of a tool the brain may call at any time. The first use
asks on the approval banner, in plain words naming the kind of data and who receives it; a yes is
kept here so the same question is not asked again. A no is not kept: the next call asks again.

    SCREEN_TO_MODEL   a picture of the screen (take_screenshot) sent to a cloud AI model. Kept per
                      provider: a yes for one provider is not a yes for another.

The file is `consent.json` in the engine's own folder (config.agent_home(); the app puts it in the
profile, so "Delete all my data" removes it, and deleting the file withdraws every answer). A file
that cannot be read means nothing was given. Nothing here is sent anywhere.
"""

from __future__ import annotations

import json
import os
import tempfile
import time
from typing import Any

SCREEN_TO_MODEL = "screen_to_model"
FILE = "consent.json"

_PROVIDERS = {
    "anthropic": "Anthropic",
    "gemini": "Google",
    "google": "Google",
    "openrouter": "OpenRouter",
    "groq": "Groq",
    "cloud": "Jarvis Cloud",
    "jarvis-cloud": "Jarvis Cloud",
}


def folder() -> str:
    from jarvis_voice.config import agent_home

    return agent_home()


def destination(brain_label: Any) -> str:
    """The provider part of a brain label ("anthropic:model" -> "anthropic"); "model" when unknown."""
    name = str(brain_label or "").split(":", 1)[0].strip().lower()
    return name if name and len(name) <= 40 else "model"


def _read(where: str) -> dict[str, Any]:
    try:
        with open(os.path.join(where, FILE), encoding="utf-8") as handle:
            raw = json.load(handle)
    except (OSError, ValueError):
        return {}
    given = raw.get("given") if isinstance(raw, dict) else None
    return given if isinstance(given, dict) else {}


def given(kind: str, to: str, where: str | None = None) -> bool:
    """True only when a yes for this kind of data and this destination was recorded."""
    try:
        entry = _read(where or folder()).get(str(kind))
        return isinstance(entry, dict) and isinstance(entry.get(str(to)), dict) and entry[str(to)].get("yes") is True
    except Exception:  # noqa: BLE001 - an answer that cannot be read was not given
        return False


def record(kind: str, to: str, where: str | None = None) -> bool:
    """Keep a yes. False when it could not be written (the question is then asked again next time)."""
    where = where or folder()
    try:
        os.makedirs(where, exist_ok=True)
        all_given = _read(where)
        entry = all_given.get(str(kind))
        entry = dict(entry) if isinstance(entry, dict) else {}
        entry[str(to)] = {"yes": True, "at": int(time.time())}
        all_given[str(kind)] = entry
        handle, tmp = tempfile.mkstemp(prefix=".consent-", suffix=".tmp", dir=where)
        try:
            with os.fdopen(handle, "w", encoding="utf-8") as out:
                json.dump({"version": 1, "given": all_given}, out, ensure_ascii=False, indent=1)
            os.replace(tmp, os.path.join(where, FILE))
        except OSError:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
        return True
    except Exception:  # noqa: BLE001
        return False


def screen_question(brain_label: Any) -> str:
    """The banner question for the first picture of the screen. Names the data and who receives it."""
    who = _PROVIDERS.get(destination(brain_label), "")
    to = f"{who}, the AI model you use" if who else "the AI model you use"
    return (
        f"Look at your screen: a picture of your screen would be sent to {to}, so that it can see it. "
        "Allow this? If you approve, you will not be asked again for this provider."
    )


DECLINED = (
    "NOT DONE: looking at the screen would send a picture of it to the AI model's provider, and the user did not "
    "allow that. Do not try another way to see the screen. Tell them briefly, and that they can ask again."
)
