"""Plan I15: raise the effort for the next attempt after a failed turn (measure first).

A turn of the conversation brain FAILED when the engine's own counts for it (agent_runs._Run) say so:

    tool_error   a tool that ran came back with an error
    claim_held   the honesty guard held back a claim of done work no tool made true (honesty.py)
    not_done     verified completion found the work not done (verify_done MISSING / UNCHANGED)
    failed       the turn itself ended in an error (agent_runs: status "failed")

and, from their next line, `user_wrong`: their words say the answer was wrong ("that's wrong",
"it didn't work", "bhul hoyeche", "thik hoy ni", "ভুল").

Their next line is the NEXT ATTEMPT at the same request when it comes within WINDOW_SECS of that turn's
end and says it was wrong, asks again ("try again", "abar koro", "আবার"), or shares most of its words
with the failed line (OVERLAP). A cue, a line mid-job and an opening cue are never an attempt.

Measure (`[agent] retry_effort_measure`, off by default): every time that rule fires, one JSON line is appended to
Jarvis Data/effort/effort-YYYY-MM.jsonl. Only these fields, words from fixed lists and counts:

    {"ts": 1764660000.0, "reasons": ["tool_error"], "acted": false, "how": "", "skipped": "off"}

Never a line of theirs, a reply, a tool name, a path or a key. `totals(days)` counts them.

Raise (`[agent] retry_effort_raise`, OFF by default): that one turn runs on the brain the user marked
as strong (plan I10, `strong_brain`, the rung `strong_rung()` picks; never a cloud brain in local-only
mode), else one effort step higher (low -> medium -> high). The turn after it is back on the usual
setting (agent_effort.py). Rules:
  - never on every turn: a raised turn that failed again does not raise the next one ("capped");
  - nothing is sent again by the engine: their own new line is the attempt, so every approval,
    action check and gate asks again exactly as for any other line;
  - the switch changes how hard the brain thinks, never what it may do.

WINDOW_SECS, OVERLAP and the word lists are first values, not tuned on real use.
"""

from __future__ import annotations

import json
import math
import re
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

REASONS = ("tool_error", "claim_held", "not_done", "failed", "user_wrong")
HOWS = ("", "effort", "strong_brain")
# Why an attempt was not raised: the switch is off, the failed turn was itself raised, background work
# would be cut by a restart, the conversation is not kept on disk (a restart would lose it), already the
# highest effort with no strong brain, or the raised brain did not start.
SKIPS = ("", "off", "capped", "busy", "no_session", "top", "start_failed")
EFFORT_STEPS = ("low", "medium", "high")

# First values (not tuned on real use).
WINDOW_SECS = 180.0          # their next line must come this soon after the failed turn ended
OVERLAP = 0.5                # share of the new line's words that were in the failed line
MIN_SHARED = 2               # ... and at least this many words in common

_lock = threading.Lock()


@dataclass
class EffortSettings:
    """settings.toml [agent] retry_effort_measure / retry_effort_raise."""

    measure: bool = False
    raise_on: bool = False

    @property
    def on(self) -> bool:
        return self.measure or self.raise_on


# ── What failed ──────────────────────────────────────────────────────────────


def failure_reasons(run: Any, status: str) -> tuple[str, ...]:
    """The reasons a finished turn failed, from its run record. () = it did not fail (or was not theirs)."""
    if run is None or getattr(run, "trigger", "") != "user" or status == "stopped":
        return ()
    from jarvis_voice import verify_done

    out: list[str] = []
    if int(getattr(run, "tool_errors", 0) or 0) > 0:
        out.append("tool_error")
    if int(getattr(run, "claims_held", 0) or 0) > 0:
        out.append("claim_held")
    checks = getattr(run, "checks", None) or {}
    if checks.get(verify_done.MISSING) or checks.get(verify_done.UNCHANGED):
        out.append("not_done")
    if status == "failed":
        out.append("failed")
    return tuple(out)


_BN = "\u0980-\u09ff"
# Narrow on purpose (the counts are what the owner judges the switch by): "it's wrong" only as a whole
# clause ("its wrong to eat late" is not a complaint), "still not" / "didn't work" only about the thing
# asked ("still not sure", "didn't work out at the gym" are not), "bhul" only as "that is wrong" or "a
# mistake was made", never "amar bhul" (my mistake).
_END = r"(?=\s*(?:$|[.,!?;:]))"
_WRONG = re.compile(
    rf"\b(?:that'?s|that is|it'?s|it is|this is|thats|its)\s+(?:wrong|not right|incorrect){_END}"
    r"|\bwrong (?:answer|one|file|app|window|thing)\b|\byou got it wrong\b|\bnot what i (?:asked|meant|wanted|said)\b"
    r"|\b(?:it|that|this) (?:didn'?t|did not|doesn'?t|does not) work\b(?! out)"
    r"|\bstill (?:not (?:working|open|opened|done|fixed|closed|playing|there|right|sent|saved)\b|(?:doesn'?t|didn'?t|does not|did not) work\b|isn'?t working\b|wrong\b)"
    r"|\b(?:eta|ota|seta|eita|oita|ta|sob|puro)\s+(?:bhul|vul)\b|(?<!amar )\b(?:bhul|vul)\s+(?:ho|kor)\w*"
    r"|\bthik hoy ?ni\b|\bkaj (?:kore|hoy) ?ni\b|\bhoy ?ni to\b"
    rf"|(?<!আমার )ভুল(?![{_BN}])|ঠিক হয় ?নি|কাজ (?:করে|হয়) ?নি",
    re.I,
)
_AGAIN = re.compile(
    r"\btry again\b|\bagain\b|\bone more time\b|\bretry\b|\ba+bar\b|\bar ekbar\b|আবার|আরেকবার",
    re.I,
)
_WORD = re.compile(rf"[A-Za-z0-9{_BN}']+")
_SMALL = frozenset(
    "the and for you your that this with from what can please just now then them have has are was "
    "ami amar tumi tomar ki ta ti eta ota koro koro na ar".split()
)


def says_wrong(line: str) -> bool:
    """Their words say the last answer was wrong or did not work (a narrow list, English and Bangla)."""
    return bool(_WRONG.search(str(line or "")))


def asks_again(line: str) -> bool:
    return bool(_AGAIN.search(str(line or "")))


def _words(line: str) -> set[str]:
    return {word for word in (w.lower().strip("'") for w in _WORD.findall(str(line or ""))) if len(word) >= 3 and word not in _SMALL}


def same_request(before: str, line: str) -> bool:
    """The new line repeats most of the failed one (OVERLAP of its words, at least MIN_SHARED)."""
    old, new = _words(before), _words(line)
    if not old or not new:
        return False
    shared = len(old & new)
    return shared >= MIN_SHARED and shared / len(new) >= OVERLAP


def next_effort(level: str) -> str:
    """One step up ("" = already the highest, or a level this list does not know)."""
    level = str(level or "").lower()
    if level not in EFFORT_STEPS:
        return ""
    index = EFFORT_STEPS.index(level)
    return EFFORT_STEPS[index + 1] if index + 1 < len(EFFORT_STEPS) else ""


# ── One conversation's memory of its last turn ───────────────────────────────


@dataclass
class Decision:
    reasons: tuple[str, ...] = ()
    raise_now: bool = False      # the switch is on and nothing in this module says no
    skipped: str = ""            # SKIPS: why not (before the brain's own checks)


@dataclass
class Tracker:
    """The last turn of one conversation brain: how it ended and on which line. Lives in memory only."""

    settings: EffortSettings = field(default_factory=EffortSettings)
    _line: str = ""
    _ended: float = 0.0
    _reasons: tuple[str, ...] = ()
    _raised: bool = False
    _open: bool = False          # a turn ended and no line of theirs has been judged against it yet

    def turn_over(self, reasons: tuple[str, ...], *, line: str, raised: bool, now: float | None = None) -> None:
        self._line = str(line or "")
        self._ended = time.monotonic() if now is None else now
        self._reasons = tuple(reason for reason in reasons if reason in REASONS)
        self._raised = bool(raised)
        self._open = True

    def next_line(self, line: str, *, now: float | None = None) -> Decision:
        """Their next line (not mid-job, not a cue): is it the next attempt at a failed request?"""
        if not self._open:
            return Decision()
        self._open = False  # one decision per finished turn
        at = time.monotonic() if now is None else now
        if at - self._ended > WINDOW_SECS:
            return Decision()
        wrong = says_wrong(line)
        reasons = self._reasons
        if reasons and not (wrong or asks_again(line) or same_request(self._line, line)):
            return Decision()
        if wrong:
            reasons = (*reasons, "user_wrong")
        if not reasons:
            return Decision()
        if not self.settings.raise_on:
            return Decision(reasons, False, "off")
        if self._raised:
            return Decision(reasons, False, "capped")
        return Decision(reasons, True, "")


# ── The counts log ───────────────────────────────────────────────────────────


def effort_dir() -> Path:
    from jarvis_voice.tasks.store import data_root

    return data_root() / "effort"


def _file_for(ts: float, root: Path) -> Path:
    return root / time.strftime("effort-%Y-%m.jsonl", time.localtime(ts))


def record(reasons: tuple[str, ...], *, acted: bool, how: str = "", skipped: str = "",
           now: float | None = None, root: Path | None = None) -> dict[str, Any] | None:
    """Append one line (words from the fixed lists only). None = nothing written. Never raises."""
    ts = time.time() if now is None else float(now)
    entry = {
        # Cut, not rounded, to the millisecond: a rounded-up stamp could lie past a read made in the same clock tick.
        "ts": math.floor(ts * 1000) / 1000,
        "reasons": [reason for reason in dict.fromkeys(reasons) if reason in REASONS],
        "acted": bool(acted),
        "how": how if how in HOWS else "",
        "skipped": skipped if skipped in SKIPS else "",
    }
    if not entry["reasons"]:
        return None
    try:
        folder = root if root is not None else effort_dir()
        line = json.dumps(entry, ensure_ascii=True) + "\n"
        with _lock:
            folder.mkdir(parents=True, exist_ok=True)
            with open(_file_for(ts, folder), "a", encoding="utf-8") as handle:
                handle.write(line)
    except Exception:  # noqa: BLE001 — bookkeeping never breaks a turn
        return None
    return entry


def totals(days: float = 30, *, now: float | None = None, root: Path | None = None) -> dict[str, Any]:
    """How often the rule fired in the last `days` days: in all, by reason, how it acted, why not."""
    from jarvis_voice.usage import _months

    until = time.time() if now is None else float(now)
    since = until - max(0.0, float(days)) * 86400
    folder = root if root is not None else effort_dir()
    out: dict[str, Any] = {"days": days, "attempts": 0, "raised": 0, "by_reason": {}, "by_how": {}, "skipped": {}}
    for name in _months(since, until):
        try:
            text = (folder / name.replace("usage-", "effort-")).read_text(encoding="utf-8")
        except OSError:
            continue
        for raw in text.splitlines():
            try:
                item = json.loads(raw)
            except ValueError:
                continue
            ts = item.get("ts") if isinstance(item, dict) else None
            if not isinstance(ts, (int, float)) or not since <= ts <= until:
                continue
            out["attempts"] += 1
            for reason in item.get("reasons") or []:
                if reason in REASONS:
                    out["by_reason"][reason] = out["by_reason"].get(reason, 0) + 1
            if item.get("acted") is True:
                out["raised"] += 1
                how = item.get("how") if item.get("how") in HOWS else ""
                out["by_how"][how] = out["by_how"].get(how, 0) + 1
            else:
                why = item.get("skipped") if item.get("skipped") in SKIPS else ""
                out["skipped"][why] = out["skipped"].get(why, 0) + 1
    return out


# ── The strong brain for a raised turn (plan I10) ────────────────────────────


def strong_rung(settings: Any, ladder: list[Any]) -> int | None:
    """The ladder rung of the brain the user marked as strong, as brain_ladder.route("research") puts it
    first: only a brain the user configured and can run, and in local-only mode only a local one.
    None = no strong brain (the raised turn uses a higher effort instead)."""
    from jarvis_voice import brain_ladder

    strong = str(getattr(settings, "strong_brain", "") or "").lower()
    if not strong or not ladder:
        return None
    brains = brain_ladder.route("research", settings, health=None)
    if not brains or str(getattr(brains[0], "provider", "")).lower() != strong:
        return None
    label = brain_ladder.rung_label(brains[0].provider, brains[0].model)
    for index, rung in enumerate(ladder):
        if getattr(rung, "label", "") == label:
            return index
    return None
