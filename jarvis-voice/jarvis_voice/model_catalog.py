"""Model catalogue: the live model list per provider, cached on disk, and a resolver.

Model IDs are fixed in the app's settings. When a provider retires one, the brain would
fail at the first turn. This module keeps a small cache of each provider's current list
and, at session start, swaps a retired / mistyped model for the closest current model of
the same family:

    <data_root()>/cache/models.json   {"anthropic": {"at": <epoch s>, "models": [ids]}, ...}

Rules (gap #27):
  - wanted model in the live list           -> use it
  - not in the list (retired, typo)         -> newest model of the same family, once logged
                                               + engine event {"event": "model_resolved", ...}
  - never another provider; Claude never a different tier (haiku -> haiku, sonnet -> sonnet);
    no match in the family                  -> keep wanted
  - no list (offline, no key, cache older than 6 h) -> keep wanted

Nothing here ever blocks a session start: the resolver only reads the cache, and a stale
cache only schedules a background refresh. Ollama is left alone (local models are pulled
by the owner, they do not get retired).

Off until `start()` (server.py lifespan) turns it on, so unit tests of config.py never
read a real cache file or reach the network.
"""

from __future__ import annotations

import asyncio
import difflib
import json
import os
import re
import tempfile
import threading
import time
from dataclasses import replace
from pathlib import Path
from typing import Any

CACHE_TTL_SECS = 6 * 3600
# Providers whose lists are fetched and resolved. Ollama is local: no retirement.
RESOLVED_PROVIDERS = ("anthropic", "gemini", "groq", "openrouter")
MAX_CACHED_MODELS = 500
# How close a typo must be to a current id (difflib ratio) to be corrected.
TYPO_CUTOFF = 0.9

_CLAUDE_TIERS = ("haiku", "sonnet", "opus")

_enabled = False
_lock = threading.Lock()
_emitted: set[tuple[str, str, str]] = set()
_inflight: set[str] = set()
_tasks: set[asyncio.Task] = set()


# ── switch ───────────────────────────────────────────────────────────────────


def start() -> None:
    """Turn the catalogue on (engine start). Off by default so tests stay offline."""
    global _enabled
    _enabled = True


def stop() -> None:
    global _enabled
    _enabled = False


def enabled() -> bool:
    return _enabled


# ── cache file ───────────────────────────────────────────────────────────────


def cache_path() -> Path:
    from jarvis_voice.tasks.store import data_root

    return data_root() / "cache" / "models.json"


def _read(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def cached_models(provider: str, *, path: Path | None = None, now: float | None = None) -> list[str] | None:
    """The provider's cached ids, or None (no cache, unreadable, or older than 6 h)."""
    entry = _read(path or cache_path()).get(provider)
    if not isinstance(entry, dict):
        return None
    at, models = entry.get("at"), entry.get("models")
    if not isinstance(at, (int, float)) or not isinstance(models, list):
        return None
    age = (time.time() if now is None else now) - at
    if age < 0 or age > CACHE_TTL_SECS:
        return None
    ids = [m for m in models if isinstance(m, str) and m]
    return ids or None


def store(provider: str, models: list[str], *, path: Path | None = None, now: float | None = None) -> None:
    """Write the provider's list (ids only, never a key) to the cache. Errors are swallowed."""
    if provider not in RESOLVED_PROVIDERS:
        return
    target = path or cache_path()
    ids = [str(m) for m in models if isinstance(m, str) and m][:MAX_CACHED_MODELS]
    if not ids:
        return
    with _lock:
        data = _read(target)
        data[provider] = {"at": time.time() if now is None else now, "models": ids}
        tmp = ""
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=".models-", suffix=".tmp")
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(data, handle)
            os.replace(tmp, target)
        except OSError:
            if tmp:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass  # leftover temp file could not be removed; the cache is optional and is rebuilt next time


def remember(provider: str, result: dict[str, Any]) -> None:
    """providers.list_models hands every successful list here (Settings "Check" = on demand)."""
    if not _enabled or not isinstance(result, dict) or not result.get("ok"):
        return
    ids = [str(m.get("id") or "") for m in result.get("models") or [] if isinstance(m, dict)]
    store(provider, [i for i in ids if i])


# ── background refresh ───────────────────────────────────────────────────────


async def refresh(provider: str, key: str) -> bool:
    """Fetch the provider's list now and cache it. False on any failure (cache untouched)."""
    if provider not in RESOLVED_PROVIDERS or not key:
        return False
    from jarvis_voice import providers

    try:
        result = await providers.list_models(provider, key)
    except Exception:  # noqa: BLE001 — a catalogue must never break the engine
        return False
    if not isinstance(result, dict) or not result.get("ok"):
        return False
    if not _enabled:  # when on, list_models has already stored it (remember)
        ids = [str(m.get("id") or "") for m in result.get("models") or [] if isinstance(m, dict)]
        store(provider, [i for i in ids if i])
    return True


def refresh_soon(provider: str, key: str) -> bool:
    """Schedule a background refresh when the cache is stale. Never blocks; True = scheduled."""
    if not _enabled or provider not in RESOLVED_PROVIDERS or not key:
        return False
    if cached_models(provider) is not None:
        return False
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return False  # no loop in this thread (a sync caller): the next session retries
    with _lock:
        if provider in _inflight:
            return False
        _inflight.add(provider)

    async def run() -> None:
        try:
            await refresh(provider, key)
        finally:
            with _lock:
                _inflight.discard(provider)

    task = loop.create_task(run())
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return True


# ── resolver ─────────────────────────────────────────────────────────────────

# Parts of an id that are not the family: preview / experimental / latest tags and dates.
_TAGS = re.compile(r"(-preview|-exp|-latest)(-[\d-]+)?$|-\d{8}$|@\d{8}$")
# Sizes ("70b", "8x7b", "e4b") are part of the family: never trade a small model for a big one.
_SIZE = re.compile(r"\d+(?:x\d+)?[bm]\b", re.IGNORECASE)


def _base(model: str) -> tuple[str, bool]:
    """(id without tags, was it a stable id)."""
    base, stable = model.lower(), True
    while True:
        match = _TAGS.search(base)
        if not match:
            return base, stable
        if match.group(1) in ("-preview", "-exp"):
            stable = False
        base = base[: match.start()]


def family(model: str) -> str:
    """The family shape: version numbers become '#', sizes and words stay.
    "gemini-3.8-flash" -> "gemini-#.#-flash", "claude-sonnet-5-5" -> "claude-sonnet-#-#"."""
    base, _ = _base(model)
    return _SHAPE.sub(lambda m: m.group(1) or "#", base)


# A size stays as it is, any other number becomes '#'.
_SHAPE = re.compile(rf"({_SIZE.pattern})|\d+", re.IGNORECASE)


def _sizes(model: str) -> list[str]:
    return [size.lower() for size in _SIZE.findall(_base(model)[0])]


def _version(model: str) -> tuple[int, ...]:
    base, _ = _base(model)
    return tuple(int(n) for n in re.findall(r"\d+", _SIZE.sub("", base)))


def claude_tier(model: str) -> str:
    name = model.lower()
    if "claude" not in name:
        return ""
    found = [tier for tier in _CLAUDE_TIERS if re.search(rf"(^|[-/._]){tier}([-/._]|$)", name)]
    return found[0] if len(found) == 1 else ""


def _rank(model: str) -> tuple[Any, ...]:
    base, stable = _base(model)
    # A stable model beats any preview: a retired model is not swapped for an experiment.
    return (stable, _version(model), model.lower() == base, model)


def closest(wanted: str, models: list[str]) -> str:
    """The model to use from `models` for `wanted`; `wanted` itself when nothing fits."""
    if not models or wanted in models:
        return wanted
    lowered = {m.lower(): m for m in models}
    if wanted.lower() in lowered:
        return lowered[wanted.lower()]
    tier = claude_tier(wanted)
    if "claude" in wanted.lower() and not tier:
        return wanted  # a Claude id whose tier we cannot read: never guess a price
    shape = family(wanted)
    same = [m for m in models if family(m) == shape and claude_tier(m) == tier]
    if same:
        return max(same, key=_rank)
    # A typo ("gemini-3.8-flahs"): a very close id, same Claude tier and same size only.
    for match in difflib.get_close_matches(wanted.lower(), list(lowered), n=3, cutoff=TYPO_CUTOFF):
        candidate = lowered[match]
        if claude_tier(candidate) == tier and _sizes(candidate) == _sizes(wanted):
            return candidate
    return wanted


def resolve_model(provider: str, wanted: str, models: list[str] | None = None, *, path: Path | None = None) -> str:
    """The model id to run for `wanted` on `provider`. `models` = the live list; None reads
    the cache (fresh only). No list -> `wanted`. A change is logged and reported once."""
    if provider not in RESOLVED_PROVIDERS or not wanted:
        return wanted
    if models is None:
        models = cached_models(provider, path=path)
    using = closest(wanted, models or [])
    if using != wanted:
        _report(provider, wanted, using)
    return using


def _report(provider: str, wanted: str, using: str) -> None:
    key = (provider, wanted, using)
    with _lock:
        if key in _emitted:
            return
        _emitted.add(key)
    try:
        from loguru import logger

        logger.warning(f"Model catalogue: {provider} model '{wanted}' is not offered any more — using '{using}'")
    except Exception:  # noqa: BLE001
        pass
    from jarvis_voice.host import emit

    emit("model_resolved", provider=provider, wanted=wanted, using=using)


def resolve_brain(brain: Any, key: str = "") -> Any:
    """A copy of `brain` (config.Brain) with its model resolved from the cache; schedules a
    background refresh when the cache is stale. The same object back when nothing changes
    or the catalogue is off."""
    if not _enabled or getattr(brain, "provider", "") not in RESOLVED_PROVIDERS:
        return brain
    try:
        refresh_soon(brain.provider, key)
        using = resolve_model(brain.provider, brain.model)
    except Exception:  # noqa: BLE001 — never stop a session over the catalogue
        return brain
    return brain if using == brain.model else replace(brain, model=using)


def _reset_for_tests() -> None:
    stop()
    with _lock:
        _emitted.clear()
        _inflight.clear()


# ── Picture models (images.py, feature B6) ───────────────────────────────────
#
# Image-capable Gemini models on the user's own Gemini key. The first entry is the default; Settings
# (AI brain → Pictures) lets the user pick another entry, or another image model their key offers
# (providers._gemini_models "images"). Ids live only here: images.py never names one.
#   edits = the model also changes a picture it is given (edit_image).

IMAGE_MODELS: tuple[dict[str, Any], ...] = (
    {"id": "gemini-2.5-flash-image", "label": "Gemini 2.5 Flash Image", "note": "Default: fast; also edits pictures", "edits": True},
    {"id": "gemini-3-pro-image-preview", "label": "Gemini 3 Pro Image (preview)", "note": "Sharper text in pictures; usually needs billing", "edits": True},
)
DEFAULT_IMAGE_MODEL: str = IMAGE_MODELS[0]["id"]
# A model id the user may choose (same shape as config._MODEL_ID: no paths, no spaces).
_IMAGE_ID = re.compile(r"[a-z0-9][a-z0-9._-]{1,79}")
# Names on a key that are image models answered through generateContent (Imagen uses predict).
_IMAGE_NAME = re.compile(r"(^|-)image(-|$)")


def image_models() -> list[dict[str, Any]]:
    """The catalogue's picture models (copies)."""
    return [dict(entry) for entry in IMAGE_MODELS]


def image_model(wanted: Any = "") -> str:
    """The picture model to use: the user's choice when it is a usable id, else the default."""
    text = str(wanted or "").strip().lower()
    return text if _IMAGE_ID.fullmatch(text) else DEFAULT_IMAGE_MODEL


def image_model_edits(model: str) -> bool:
    """Can this model change a picture? A model outside the catalogue is tried (the model says no if it cannot)."""
    for entry in IMAGE_MODELS:
        if entry["id"] == model:
            return bool(entry["edits"])
    return True


def image_choices(offered: dict[str, list[str]] | None) -> list[dict[str, Any]]:
    """Settings' list: the catalogue (each marked offered on this key or not), then other image
    models the key offers through generateContent. `offered` = {model name: supported actions}."""
    names = offered or {}
    out = [{**entry, "offered": entry["id"] in names} for entry in IMAGE_MODELS]
    known = {entry["id"] for entry in IMAGE_MODELS}
    for name in sorted(names, reverse=True):
        if name in known or not _IMAGE_NAME.search(name) or "generateContent" not in (names.get(name) or []):
            continue
        if not _IMAGE_ID.fullmatch(name) or "tts" in name or "embedding" in name:
            continue
        out.append({"id": name, "label": name, "note": "", "edits": True, "offered": True})
    return out
