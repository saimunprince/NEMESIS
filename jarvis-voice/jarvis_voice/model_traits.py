# Parts adapted from freefall (https://github.com/walidboulanouar/freefall, commit 67d3757), MIT License, Copyright (c) 2026 Freefall contributors
# (commands.model_space, providers/base.unreadable_reply and the idea of providers/gemini._drop_thinking_for_retry;
# see docs/SOURCE_PROVENANCE.md).
"""What a model's name, or its server's error, tells about it (FREEFALL_AUDIT.md, item F9).

  points_on_grid     Models trained to point on a 0-1000 grid over the picture get the "grid" aim
                     (screen.py), so Jarvis converts their positions instead of reading them as
                     pixels: Qwen3-VL, Qwen3.5, H Company's Holo3 (a Qwen3.5 fine-tune) and any
                     Gemini model. Everything else, Qwen2.5-VL included (it was trained on absolute
                     pixels), stays in pixels. The rule is freefall's `model_space`.
  unreadable_reply   Ollama ended the stream because it could not parse the model's own reply (its
                     Qwen tool-call parser: "XML syntax error ...", "tool call parsing failed"). The
                     request itself was fine, so asking once more can work (agent.py `_reread`).
  thinking_refused   Google answered 400 because the model does not take the thinking setting
                     (gemini_relay.py `_open` then asks once more without it).
"""

from __future__ import annotations

import re
from typing import Any

_GRID_MODEL = re.compile(r"(?:qwen3-vl|qwen3\.5|holo-?3(?:\.\d+)?)(?:$|[:-])")


def points_on_grid(model: Any) -> bool:
    """Was this model trained to give positions on a 0-1000 grid? (By its name; unknown = pixels.)"""
    name = str(model or "").strip().lower()
    if not name:
        return False
    # "hf.co/Hcompany/Holo3-7B-GGUF:Q4_K_M" and "huihui_ai/qwen3-vl-abliterated" count by their last part.
    return bool(_GRID_MODEL.match(name.rsplit("/", 1)[-1])) or "gemini" in name


def unreadable_reply(detail: Any) -> bool:
    """Is this failure the model server's own parser giving up on the model's reply?"""
    text = str(detail or "").lower()
    return "xml syntax error" in text or "tool call parsing failed" in text


def thinking_refused(status: Any, message: Any) -> bool:
    """Did Google refuse the request because of its thinking setting (HTTP 400 that names it)?"""
    try:
        code = int(status)
    except (TypeError, ValueError):
        return False
    return code == 400 and "think" in str(message or "").lower()
