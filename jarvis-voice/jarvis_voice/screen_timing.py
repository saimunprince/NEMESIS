"""Timing marks of the screen path (docs/FREEFALL_AUDIT.md F18): end of speech -> first feedback ->
pointer -> action -> done, for each turn that did screen work.

`[screen] timing_marks` (settings.toml, off by default) turns it on. One line per such turn goes to
a local file, <data folder>/screen-timing/screen-timing-YYYY-MM.jsonl, and nowhere else: it is not
sent to the app, to a model or over the network. A line holds only numbers and words from fixed
lists, never what was said, typed, clicked or shown:

    {"ts": 1766400000, "from": "speech", "feedback_ms": 412, "pointer_ms": 2210, "action_ms": 2380,
     "done_ms": 3990, "steps": 2, "actions": 1, "status": "done"}

  from          "speech": measured from the moment they stopped speaking (the pipeline's end of turn);
                "turn": from the moment the turn reached the brain (a typed turn, or no end of speech
                was seen within SPEECH_WINDOW_SECS before it). A typed line handed to the brain drops an
                end of speech that never became a turn (words for someone else, a "hmm").
  A sentence spoken while the turn's screen work runs (a mid-job "ok thanks") does not start a new
  line: the running turn keeps its marks and its start, and that sentence's end of speech is used up.
  feedback_ms   the first screen event the app was sent for this turn (the HUD's "working" start).
  pointer_ms    the first time the action point was shown (the target mark before an action, or the
                "show me how" ring).
  action_ms     the first input the hands sent, once it had gone ("wait" sends no input: never an action).
  done_ms       the turn's screen work ended.
  A mark that did not happen in the turn is null.

The clock is time.monotonic(); `ts` is wall time in whole seconds, only to group lines by day.
Nothing here measures a real desktop by itself: the numbers are whatever this PC did. Never raises.

All of this file is original code written for this project.
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

# An end of speech older than this when the turn reaches the brain is not this turn's (a first value).
SPEECH_WINDOW_SECS = 30.0
STATUSES = ("done", "stopped", "interrupted")
FEEDBACK_PHASES = frozenset({"start", "step", "target", "check", "acted"})
POINTER_PHASES = frozenset({"target"})
RING_PHASES = frozenset({"show"})

_lock = threading.Lock()


def timing_dir() -> Path:
    from jarvis_voice.tasks.store import data_root

    return data_root() / "screen-timing"


def file_for(ts: float, root: Path) -> Path:
    return root / time.strftime("screen-timing-%Y-%m.jsonl", time.localtime(ts))


class ScreenTiming:
    """The marks of one conversation's screen work. Every method is cheap and does nothing while off."""

    def __init__(self, enabled: bool = False, *, root: Path | None = None,
                 clock: Callable[[], float] = time.monotonic, wall: Callable[[], float] = time.time) -> None:
        self.enabled = enabled is True
        self._root = root
        self._clock = clock
        self._wall = wall
        self._speaking = False
        self._speech_end: float | None = None
        self._origin: float | None = None
        self._from = "turn"
        self._marks: dict[str, float] = {}
        self._steps = 0
        self._actions = 0
        self.last: dict[str, Any] | None = None   # the last line written (tests, the eval harness)

    # ── what the screen tools tell it ───────────────────────────────────────

    def speaking(self, speaking: bool) -> None:
        """The pipeline's start and end of their speech. Only a change from speaking to quiet is an end."""
        if not self.enabled:
            return
        if speaking:
            self._speaking = True
        elif self._speaking:
            self._speaking = False
            self._speech_end = self._clock()

    def typed(self) -> None:
        """A typed line was handed to the brain: an end of speech still kept never became a turn."""
        if not self.enabled:
            return
        self._speech_end = None

    def turn_start(self, *, continuing: bool = False) -> None:
        """Their turn reached the brain: the marks of this turn are counted from its end of speech.

        `continuing` = the sentence came while this turn's screen work runs: the running turn goes on."""
        if not self.enabled:
            return
        now = self._clock()
        ended, self._speech_end = self._speech_end, None
        if continuing and (self._origin is not None or self._marks):
            return
        if ended is not None and 0 <= now - ended <= SPEECH_WINDOW_SECS:
            self._origin, self._from = ended, "speech"
        else:
            self._origin, self._from = now, "turn"
        self._marks = {}
        self._steps = 0
        self._actions = 0

    def screen_event(self, phase: str, tool: str | None = None) -> None:
        """An event the screen tools sent the app ("start", "step", "target", "acted", ...).

        An "acted" for the "wait" tool is feedback only: no input went."""
        if not self.enabled:
            return
        if phase in FEEDBACK_PHASES:
            self._mark("feedback")
        if phase in POINTER_PHASES:
            self._mark("pointer")
        if phase == "step":
            self._steps += 1
        if phase == "acted" and tool != "wait":
            self._actions += 1
            self._mark("action")

    def pointer_event(self, phase: str) -> None:
        """The "show me how" ring: it shows the point on the screen, so it is feedback and the pointer."""
        if not self.enabled or phase not in RING_PHASES:
            return
        self._mark("feedback")
        self._mark("pointer")

    def turn_end(self, status: str | None) -> dict[str, Any] | None:
        """The turn ended. `status` None = no screen work in it: nothing is written. Returns the line written."""
        if not self.enabled:
            return None
        origin, self._origin = self._origin, None
        if status is None or not self._marks:
            self._marks = {}
            return None
        if origin is None:   # screen work in a turn whose start was not seen (the first turn of a test)
            origin, self._from = min(self._marks.values()), "turn"
        now = self._clock()
        ms = lambda key: None if key not in self._marks else max(0, round((self._marks[key] - origin) * 1000))  # noqa: E731
        line = {
            "ts": int(self._wall()),
            "from": self._from,
            "feedback_ms": ms("feedback"),
            "pointer_ms": ms("pointer"),
            "action_ms": ms("action"),
            "done_ms": max(0, round((now - origin) * 1000)),
            "steps": self._steps,
            "actions": self._actions,
            "status": status if status in STATUSES else "other",
        }
        self._marks = {}
        self._write(line)
        return line

    # ── inside ──────────────────────────────────────────────────────────────

    def _mark(self, key: str) -> None:
        if key not in self._marks:
            self._marks[key] = self._clock()

    def _write(self, line: dict[str, Any]) -> None:
        self.last = line
        try:
            folder = self._root if self._root is not None else timing_dir()
            text = json.dumps(line, ensure_ascii=True) + "\n"
            with _lock:
                folder.mkdir(parents=True, exist_ok=True)
                with open(file_for(line["ts"], folder), "a", encoding="utf-8") as handle:
                    handle.write(text)
        except Exception:  # noqa: BLE001 — bookkeeping never breaks a turn
            return


def read_lines(root: Path | None = None) -> list[dict[str, Any]]:
    """Every line kept in `root` (default the data folder's), oldest month first. Bad lines are skipped."""
    folder = root if root is not None else timing_dir()
    out: list[dict[str, Any]] = []
    try:
        files = sorted(folder.glob("screen-timing-*.jsonl"))
    except OSError:
        return out
    for path in files:
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        for raw in text.splitlines():
            try:
                item = json.loads(raw)
            except ValueError:
                continue
            if isinstance(item, dict):
                out.append(item)
    return out
