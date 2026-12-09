# Ported from the owner's ERIX repo (core/live/keys.py).
"""The live voice's Gemini keys — plural, because one key is a single point of silence.

On a free key one rate limit used to freeze the live voice (ears.py hearing, tts_gemini.LiveSpeech
speaking) until Google let it back in. The user can save a spare key of their own (Settings ›
AI keys › "Gemini (backup)"; the app sends it as keys.gemini_backup). When the key in use is
rate-limited, the pool rests it — a per-key cooldown, not a verdict — and the live line comes
straight back on the next key, so a quota hit costs a sub-second reconnect.

Keys come only from the session's settings (the app's key store). Nothing here logs a key: logs
and status name the SLOT ("gemini" / "gemini_backup"), never its value.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

# How long a rate-limited key sits out (free-tier minute quotas refill on the order of minutes).
COOLDOWN_SECS = 90.0
# A key whose DAILY quota is spent: no point asking again for an hour.
DAILY_COOLDOWN_SECS = 3600.0

Slots = list[tuple[str, str]]


class LiveKeyPool:
    """Which Gemini key should the next live connection use?

    The pool never decides a key is DEAD — an invalid key stays the connect loop's business
    (errors.is_permanent). It only tracks "rate-limited until", a fact with an expiry.
    `slots` is read on every ask, so a key added in Settings joins without a restart.
    """

    def __init__(self, slots: Callable[[], Slots], now: Callable[[], float] = time.monotonic) -> None:
        self._read = slots
        self._now = now
        self._cooling: dict[str, float] = {}   # slot name -> monotonic expiry
        self._preferred: str | None = None     # stick to one key while it works

    def slots(self) -> Slots:
        """(slot name, key) for every configured key, in order, blanks and repeats dropped."""
        try:
            raw = list(self._read() or [])
        except Exception:  # noqa: BLE001 — no slots = the caller keeps its own key
            return []
        out: Slots = []
        seen: set[str] = set()
        for name, value in raw:
            key = str(value or "").strip()
            if key and key not in seen:
                seen.add(key)
                out.append((str(name), key))
        return out

    def pick(self) -> tuple[str, str] | None:
        """The key the next connect should use.

        Sticky: while the preferred key is configured and not cooling, keep it. When everything
        is cooling, the one that recovers FIRST (a late retry still beats no voice).
        """
        slots = self.slots()
        if not slots:
            return None
        now = self._now()
        ready = [(n, k) for n, k in slots if self._cooling.get(n, 0.0) <= now]
        if ready:
            for name, key in ready:
                if name == self._preferred:
                    return name, key
            name, key = ready[0]
            self._preferred = name
            return name, key
        name, key = min(slots, key=lambda kv: self._cooling.get(kv[0], 0.0))
        self._preferred = name
        return name, key

    def current(self) -> str | None:
        """The slot in use now (after a pick), or None."""
        return self._preferred

    def burn(self, slot: str | None, cooldown: float = COOLDOWN_SECS) -> None:
        """This key just got rate-limited; let it sit out."""
        if slot:
            self._cooling[slot] = max(self._cooling.get(slot, 0.0), self._now() + cooldown)

    def spare_ready(self) -> bool:
        """Is a DIFFERENT key ready right now? True = rotate at once; False = back off politely."""
        now = self._now()
        return any(self._cooling.get(n, 0.0) <= now and n != self._preferred for n, _ in self.slots())

    def rotate(self, *, daily: bool = False) -> tuple[str, str] | None:
        """Rest the key in use and move to a ready spare. None = no spare ready (nothing changed
        but the rest); the caller keeps its usual retry pacing."""
        if len(self.slots()) < 2:
            return None
        self.burn(self._preferred, DAILY_COOLDOWN_SECS if daily else COOLDOWN_SECS)
        if not self.spare_ready():
            return None
        return self.pick()

    def status(self) -> dict[str, Any]:
        now = self._now()
        slots = self.slots()
        return {
            "configured": len(slots),
            "cooling": sorted(n for n, _ in slots if self._cooling.get(n, 0.0) > now),
            "active": self._preferred or (slots[0][0] if slots else None),
        }


def pool_for(settings: Any) -> LiveKeyPool | None:
    """The session's pool (one per Settings object, shared by ears and mouth). None on Jarvis
    Cloud (the gateway's token is not the user's key) or with fewer than two keys."""
    if getattr(settings, "is_cloud", False):
        return None
    keys = getattr(settings, "keys", None)
    if keys is None:
        return None
    existing = getattr(settings, "_live_key_pool", None)
    if existing is not None:
        return existing
    pool = LiveKeyPool(lambda: [("gemini", keys.gemini), ("gemini_backup", keys.gemini_backup)])
    if len(pool.slots()) < 2:
        return None
    pool.pick()
    try:
        settings._live_key_pool = pool
    except Exception:  # noqa: BLE001 — a frozen settings object: a pool per caller still works
        pass
    return pool
