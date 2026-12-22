"""List prices for the usage log's cost ESTIMATE (usage.py `totals`).

The usage log stores a cost only when the provider itself reported one (today: Claude on the
user's own Anthropic key). For the other lines, `estimate()` turns the stored token counts into
US dollars with the list prices below. The result is always shown as an estimate, with `AS_OF`.

What the estimate is not:
  - not a bill: a free Gemini key is not charged at all, and OpenRouter adds its own fees;
  - cache-write tokens are not in the log, so a Claude line through OpenRouter is a little low;
  - Claude Haiku 5.5 costs more for prompts over 100,000 tokens; the lower price is used;
  - the Gemini relay may answer with a sibling model; the line carries the configured one.

A model that is not listed has NO estimate (None, never 0): Ollama (the owner's own PC), Jarvis
Cloud (its price is the plan's, not a token price), Groq, and any id not in the table. Prices
are never guessed from a similar name.

Sources, read on 20 December 2026:
  Claude  https://platform.claude.com/docs/en/about-claude/pricing  (base input, output, cache hits)
  Gemini  https://ai.google.dev/gemini-api/docs/pricing, which now forwards to
          https://aistudio.google.com/docs/pricing  (paid tier, standard, text)
Update the table and AS_OF together.
"""

from __future__ import annotations

import re
import time
from typing import Any

AS_OF = "2026-12-20"

# USD per million tokens: (input, output, cache read).
Price = tuple[float, float, float]

# Claude, by "<tier>-<version>" (the id's date suffix and OpenRouter's "anthropic/" are dropped).
_CLAUDE: dict[str, Price] = {
    "haiku-5-5": (0.10, 0.50, 0.01),
    "sonnet-5-5": (2.00, 10.00, 0.10),
    "opus-5-5": (4.00, 20.00, 0.20),
    "sonnet-5": (2.00, 10.00, 0.20),
    "opus-5": (5.00, 25.00, 0.50),
    "haiku-4-5": (1.00, 5.00, 0.10),
}
_CLAUDE_ID = re.compile(r"^claude-(haiku|sonnet|opus)-(\d+(?:-\d)?)(?:-\d{8})?$")

# Gemini, by exact model id. gemini-3.1-pro-preview: the price for prompts up to 200k tokens.
_GEMINI: dict[str, Price] = {
    "gemini-3.5-flash-lite": (0.30, 2.50, 0.03),
    "gemini-3.8-flash": (0.75, 3.75, 0.075),
    "gemini-3.6-flash": (0.75, 3.75, 0.075),
    "gemini-3.1-flash-lite": (0.25, 1.50, 0.025),
    "gemini-3-flash-preview": (0.50, 3.00, 0.05),
    "gemini-2.5-flash-lite": (0.10, 0.40, 0.01),
    "gemini-3.1-pro-preview": (2.00, 12.00, 0.20),
}
# The price page announces a new price for these from 1 January 2027.
_GEMINI_FROM_2027: dict[str, Price] = {
    "gemini-3.8-flash": (1.50, 7.50, 0.15),
    "gemini-3.6-flash": (1.50, 7.50, 0.15),
}
_YEAR_2027 = time.mktime((2027, 1, 1, 0, 0, 0, 0, 0, -1))

# Providers whose lines may be estimated. Anything else has no price here.
PRICED_PROVIDERS = ("anthropic", "openrouter", "gemini")


def price_of(provider: Any, model: Any, ts: Any = None) -> Price | None:
    """The list price of this brain, or None when it is not in the table."""
    provider = str(provider or "").lower()
    name = str(model or "").strip().lower()
    if provider not in PRICED_PROVIDERS or not name:
        return None
    if provider == "gemini":
        later = _GEMINI_FROM_2027.get(name)
        if later is not None and isinstance(ts, (int, float)) and ts >= _YEAR_2027:
            return later
        return _GEMINI.get(name)
    if provider == "openrouter":
        if not name.startswith("anthropic/"):
            return None
        name = name.split("/", 1)[1]
    match = _CLAUDE_ID.fullmatch(name.replace(".", "-"))
    return _CLAUDE.get(f"{match.group(1)}-{match.group(2)}") if match else None


def _tokens(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or value < 0:
        return None
    return int(value)


def estimate(provider: Any, model: Any, input_tokens: Any, output_tokens: Any, cache_read_tokens: Any = None,
             ts: Any = None) -> float | None:
    """An estimated cost in USD for one usage line, or None when it cannot be estimated:
    the brain has no list price here, or the provider gave neither token count."""
    price = price_of(provider, model, ts)
    if price is None:
        return None
    fresh, written, cached = _tokens(input_tokens), _tokens(output_tokens), _tokens(cache_read_tokens)
    if fresh is None and written is None:
        return None
    total = (fresh or 0) * price[0] + (written or 0) * price[1] + (cached or 0) * price[2]
    return round(total / 1_000_000, 6)
