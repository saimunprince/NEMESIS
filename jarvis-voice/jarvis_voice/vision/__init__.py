"""Local live vision (docs/DESKTOP_AGENT_PLAN.md, Phase 2): frames, regions, OCR. No cloud.

  frames.py   fingerprints, change detection over a grid, a bounded frame buffer, the pace
  regions.py  one window (handle or title) or one rectangle, captured by the screen hands
  ocr.py      Windows OCR through the WinRT ABI, else an installed Tesseract, else "not available"
  tools.py    the brain tools `read_screen_text` and `wait_for_screen_change`

Off by default: `[screen] live_vision = true` in settings.toml (config.ScreenLimits) turns the two
tools on, on the screen hands' own server, only where screen control itself is on.

All of this package is original code written for this project.
"""

from __future__ import annotations

import sys
import weakref
from typing import Any

TOOL_NAMES = ("read_screen_text", "wait_for_screen_change")

# One VisionTools per conversation's ScreenTools: the brain's options may be built again, the watch
# state and its stop stay with the conversation. The VisionTools holds its ScreenTools only weakly
# (tools._Link), so an entry goes away with its conversation's screen hands.
_BY_SCREEN: "weakref.WeakKeyDictionary[Any, Any]" = weakref.WeakKeyDictionary()


def enabled(screen: Any) -> bool:
    """The flag: `[screen] live_vision` of the screen hands' limits, exactly True."""
    limits = getattr(screen, "_limits", None)
    return screen is not None and getattr(limits, "live_vision", False) is True


def tools_for(screen: Any) -> Any:
    """The conversation's VisionTools (made once)."""
    from jarvis_voice.vision.tools import VisionTools

    made = _BY_SCREEN.get(screen)
    if made is None:
        made = VisionTools(screen)
        _BY_SCREEN[screen] = made
    return made


def sdk_tools(screen: Any) -> list[Any]:
    """The two tools for the screen hands' MCP server, or none while the flag is off."""
    if not enabled(screen):
        return []
    return tools_for(screen).sdk_tools()


def stop_all() -> int:
    """End every running watch now (for the emergency stop). Returns how many were running."""
    module = sys.modules.get("jarvis_voice.vision.tools")
    return int(module.stop_all()) if module is not None else 0   # never loaded = no watch ever ran
