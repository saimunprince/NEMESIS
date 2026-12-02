"""Provider health: a rolling record of the last calls to each brain provider, and a
circuit breaker on top of it.

    closed     the provider is fine (or not enough failures yet)
    open       3 failures in a row: the provider is skipped for 60 s
    half_open  the 60 s are over: the next call is a probe — success closes the
               circuit, failure opens it again for another 60 s

Keys are provider names ("anthropic", "ollama", ...). Each record keeps only
{ok, latency_ms, error_kind, ts} — never a prompt, a reply, a key or a URL.

Thread-safe, in memory only (the engine lives as long as the app), no network.
`summary()` is the compact view the app shows; a change listener (set_listener)
hears every state change so the engine can tell the app (event "brain_health").
"""

from __future__ import annotations

import threading
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Callable

WINDOW = 20             # calls kept per provider
FAIL_THRESHOLD = 3      # consecutive failures that open the circuit
OPEN_SECS = 60.0        # how long an open circuit skips the provider
ERROR_KINDS = ("rate_limit", "unreachable", "auth", "other")

CLOSED, OPEN, HALF_OPEN = "closed", "open", "half_open"

# brain_ladder.classify kinds and SDK AssistantMessage.error values -> our four kinds.
_KIND_MAP = {
    "quota": "rate_limit",
    "rate_limit": "rate_limit",
    "billing_error": "rate_limit",
    "unreachable": "unreachable",
    "auth": "auth",
    "authentication_failed": "auth",
}


def error_kind(value: Any) -> str:
    """Normalise any failure label to rate_limit | unreachable | auth | other."""
    text = str(value or "").strip().lower()
    if text in ERROR_KINDS:
        return text
    return _KIND_MAP.get(text, "other")


@dataclass
class _Provider:
    calls: deque = field(default_factory=lambda: deque(maxlen=WINDOW))
    streak: int = 0          # consecutive failures
    state: str = CLOSED
    open_until: float = 0.0


class ProviderHealth:
    def __init__(self, *, window: int = WINDOW, threshold: int = FAIL_THRESHOLD, open_secs: float = OPEN_SECS,
                 clock: Callable[[], float] = time.monotonic, wall: Callable[[], float] = time.time):
        self._window = max(1, int(window))
        self._threshold = max(1, int(threshold))
        self._open_secs = float(open_secs)
        self._clock = clock
        self._wall = wall
        self._lock = threading.Lock()
        self._providers: dict[str, _Provider] = {}
        self._listener: Callable[[str, str, str], None] | None = None

    # -- listener ---------------------------------------------------------------

    def set_listener(self, listener: Callable[[str, str, str], None] | None) -> None:
        """listener(provider, old_state, new_state) on every circuit change. Called outside the lock."""
        self._listener = listener

    def _notify(self, changes: list[tuple[str, str, str]]) -> None:
        listener = self._listener
        if listener is None:
            return
        for provider, old, new in changes:
            try:
                listener(provider, old, new)
            except Exception:  # noqa: BLE001 — a broken listener must never break a brain call
                pass

    # -- internals (lock held) ----------------------------------------------------

    def _get(self, provider: str) -> _Provider:
        entry = self._providers.get(provider)
        if entry is None:
            entry = self._providers[provider] = _Provider(calls=deque(maxlen=self._window))
        return entry

    def _tick(self, provider: str, entry: _Provider, now: float, changes: list) -> None:
        """open -> half_open once the rest is over."""
        if entry.state == OPEN and now >= entry.open_until:
            entry.state = HALF_OPEN
            changes.append((provider, OPEN, HALF_OPEN))

    # -- public -------------------------------------------------------------------

    def record(self, provider: str, ok: bool, latency_ms: Any = None, kind: Any = None) -> bool:
        """One finished call. Returns True when the circuit state changed."""
        provider = str(provider or "").strip().lower()
        if not provider:
            return False
        try:
            latency = max(0, int(latency_ms)) if latency_ms is not None else None
        except (TypeError, ValueError):
            latency = None
        changes: list[tuple[str, str, str]] = []
        with self._lock:
            now = self._clock()
            entry = self._get(provider)
            self._tick(provider, entry, now, changes)
            entry.calls.append({
                "ok": bool(ok),
                "latency_ms": latency,
                "error_kind": None if ok else error_kind(kind),
                "ts": round(self._wall(), 3),
            })
            old = entry.state
            if ok:
                entry.streak = 0
                entry.state = CLOSED
                entry.open_until = 0.0
            else:
                entry.streak += 1
                if old == HALF_OPEN or entry.streak >= self._threshold:
                    entry.state = OPEN
                    entry.open_until = now + self._open_secs
            if entry.state != old:
                changes.append((provider, old, entry.state))
        self._notify(changes)
        return bool(changes)

    def state(self, provider: str) -> str:
        provider = str(provider or "").strip().lower()
        changes: list[tuple[str, str, str]] = []
        with self._lock:
            entry = self._providers.get(provider)
            if entry is None:
                return CLOSED
            self._tick(provider, entry, self._clock(), changes)
            result = entry.state
        self._notify(changes)
        return result

    def healthy(self, provider: str) -> bool:
        """False only while the circuit is open. Half-open lets the probe call through."""
        return self.state(provider) != OPEN

    def summary(self) -> dict[str, Any]:
        """Compact, JSON-safe view for the app: one entry per provider seen."""
        changes: list[tuple[str, str, str]] = []
        out: dict[str, Any] = {}
        with self._lock:
            now = self._clock()
            for provider, entry in sorted(self._providers.items()):
                self._tick(provider, entry, now, changes)
                calls = list(entry.calls)
                oks = [c for c in calls if c["ok"]]
                latencies = [c["latency_ms"] for c in oks if c["latency_ms"] is not None]
                last_fail = next((c for c in reversed(calls) if not c["ok"]), None)
                out[provider] = {
                    "state": entry.state,
                    "calls": len(calls),
                    "ok": len(oks),
                    "fail": len(calls) - len(oks),
                    "streak": entry.streak,
                    "avg_latency_ms": round(sum(latencies) / len(latencies)) if latencies else None,
                    "last_error": last_fail["error_kind"] if last_fail else None,
                    "last_ts": calls[-1]["ts"] if calls else None,
                    "retry_in": max(0, round(entry.open_until - now)) if entry.state == OPEN else 0,
                }
        self._notify(changes)
        return {"providers": out}

    def calls(self, provider: str) -> list[dict[str, Any]]:
        """The rolling record (copies), oldest first."""
        with self._lock:
            entry = self._providers.get(str(provider or "").strip().lower())
            return [dict(c) for c in entry.calls] if entry else []

    def reset(self) -> None:
        with self._lock:
            self._providers.clear()


# The engine's one shared record.
HEALTH = ProviderHealth()


def record(provider: str, ok: bool, latency_ms: Any = None, kind: Any = None) -> bool:
    return HEALTH.record(provider, ok, latency_ms, kind)


def healthy(provider: str) -> bool:
    return HEALTH.healthy(provider)


def summary() -> dict[str, Any]:
    return HEALTH.summary()


def reset() -> None:
    HEALTH.reset()
