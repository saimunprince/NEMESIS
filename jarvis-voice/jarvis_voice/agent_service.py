"""Written from docs/cleanroom/engine-b.md (clean-room, 24 Dec 2026).

The agent brain as the LLM stage of the Pipecat voice pipeline.

An ordinary Pipecat LLM answers one request per user turn. AgentBrain is different: one process
lives for the whole conversation and may keep working between turns. This stage therefore

* hands every finished user line to the brain exactly once and in order, and answers a line
  again when a noise-only turn cut the reply off;
* turns brain events into Pipecat frames (speech) and app channel messages (the chat page);
* handles barge-in and "stop", and steers screen work while the user talks over it;
* runs the floor sense (moment notes, Jarvis's own openings in a silence);
* lets the app's quick command matcher try short lines before the brain sees them.

The user's words never go into a log line; only counts and kinds do.

Parts adapted from freefall (https://github.com/walidboulanouar/freefall, commit 67d3757), MIT License,
Copyright (c) 2026 Freefall contributors
"""

from __future__ import annotations

import asyncio
import dataclasses
import inspect
import re
import time
import unicodedata
import uuid
from collections import deque
from typing import Any, Optional

from loguru import logger
from pipecat.frames import frames as pf
from pipecat.processors.frame_processor import FrameDirection
from pipecat.services.ai_service import AIService
from pipecat.services.llm_service import LLMService
from pipecat.services.settings import LLMSettings

from jarvis_voice import config, host, identity_gate, speaker
from jarvis_voice.agent import AgentBrain
from jarvis_voice.agent_words import CUT_IN, CUT_IN_GUIDE, JOBS_RUNNING, STOPPED_MID
from jarvis_voice.floor import read_signals
from jarvis_voice.turns import EMPTY_TURN_CUE

# Text typed into the chat box arrives as its own frame in newer Pipecat releases only.
RTVISendTextFrame: Any
try:
    from pipecat.processors.frameworks.rtvi import RTVISendTextFrame
except Exception:  # noqa: BLE001
    RTVISendTextFrame = None

# ── timing and size limits; tests swap several of these on the module ──

# A finished line waits this long at most while the user keeps on talking.
HOLD_MAX_SECS = 10.0
# Short pause after their turn ends, so the aggregator can add the last words.
TURN_SETTLE_SECS = 0.05
# A cut-off answer gets this long to wind down before the line is tried again.
SETTLE_WAIT_SECS = 1.5
# Noise-only turns may re-ask one owed line this many times.
MAX_RETRIES = 2
# Lines kept from the chat box, to tell typed lines from spoken ones.
TYPED_LINES_KEPT = 16
# A typed line the user stopped before it got here is refused when it arrives, for this long at most:
# after that the same words are a new line of theirs (round 4, Stop pressed before the turn began).
STOP_LINE_SECS = 15.0

# The app's quick command matcher: tool name, its "not mine" answer, which lines it sees, how long it gets.
QUICK_TOOL = "quick_command"
# what the matcher answers for a line that is not one of its commands
QUICK_NOT = "NOT_QUICK"
QUICK_WAIT_SECS = 2.0
QUICK_IDENTITY_WAIT_SECS = 2.0   # added while People (identity) is on
QUICK_MAX_WORDS = 8
QUICK_MAX_CHARS = 60

_FLOOR_PERIOD_SECS = 1.0
_SETTLE_POLL_SECS = 0.1
_NOISE = object()                # inbox marker: a turn that was only noise

# Pipecat settings this brain has no use for. Each one the installed Pipecat knows is given as None.
_UNUSED_SETTINGS = tuple(sorted((
    "filter_incomplete_user_turns", "frequency_penalty", "max_tokens", "presence_penalty", "seed",
    "system_instruction", "temperature", "top_k", "top_p", "user_turn_completion_config",
)))


# ── whole-line phrases ──

_INVISIBLE = dict.fromkeys(map(ord, "\u200b\u200c\u200d\u2060\ufeff"))
# Letters and marks of the scripts below count as word characters; danda and Arabic punctuation do not.
_SEP = r"[^\w\u0900-\u0963\u0966-\u097f\u0980-\u09ff\u0610-\u061a\u0620-\u06d3]+"


def _clean(text: Any) -> str:
    if not isinstance(text, str):
        return ""
    return unicodedata.normalize("NFC", text).translate(_INVISIBLE).strip()


def _words(*forms: str) -> str:
    """An alternation of forms; a space inside a form stands for any separator."""
    joined = "|".join(unicodedata.normalize("NFC", form).replace(" ", _SEP) for form in forms)
    return f"(?:{joined})"


_SOFT = _words(
    "জার্ভিস", "প্লিজ", "এখনই", "এখন", "একটু", "এই",
    "jarvis", "plz", "please", "okay", "ok", "now", "ekhoni", "ekhon", "ektu", "arey", "are", "ei", "bas",
)

_BANGLA_STOPS = (
    "দাঁড়া(?:ও|ন)?", "ছাড়ো", "ছেড়ে (?:দাও|দিন|দে)", "থাক", "বাদ (?:দাও|দিন|দে)",
    "থেমে (?:যাও|যান|যা)", "থাম(?:ো|ুন|েন)? তো", "থাম(?:ো|ুন|েন)?",
    "থামিয়ে (?:দে|দেন|দিন|দাও)",
    "(?:ক্যান্সেল|ক্যানসেল|স্টপ|বন্ধ) করে (?:দে|দেন|দিন|দাও)",
    "বন্ধ (?:করুন|করেন|করো|কর)",
    "(?:স্টপ|ক্যানসেল|ক্যান্সেল)(?: (?:করুন|করেন|করো|কর))?",
)
_OTHER_SCRIPT_STOPS = ("बस करो", "रुक जाओ", "रुको", "بس کرو", "رک جاؤ", "رکو")
_LATIN_STOPS = (
    "halt", "abort", "nevermind", "never mind",
    "cancel (?:it|that|everything)", "cancel", "stop (?:it|that|now|everything)", "stop",
    "(?:cancel|stop|bandh|bondo|bondho) kore (?:de|den|din|daw|dao)",
    "(?:cancel|stop) kor(?:en|un|o)", "bond(?:h)?o kor(?:o|un|en)",
    "thamiy?e d(?:e|en|in|aw|ao)", "theme (?:ja|jao|jan)", "tham(?:o|un|en)? to", "tham(?:o|un|en)?",
    "chh?ere d(?:ao|in|e)", "baa?d d(?:ao|in|e)", "thak thak", "thak", "dara(?:o|n)?",
    "bas (?:kariye|karo|kar)", "ruk (?:jaiye|jao|ja)", "ruko",
)
_STOP_FORMS = _words(*_BANGLA_STOPS, *_OTHER_SCRIPT_STOPS, *_LATIN_STOPS)

_NOD_FORMS = _words(
    "শাবাশ", "ভালো", "বেশ", "বাহ", "জি", "হু+ম+", "হ্যাঁ", "ঠিক আছে", "ঠিক", "আচ্ছা",
    "shabash", "bhalo", "besh", "bah", "great", "nice", "good", "right", "yep", "yeah", "yes", "ji",
    "hya+", "hae", "ha+", "thik ache", "thik", "a+c+hh?a+", "h+m+", "okay", "ok",
)


def _whole_line(core: str, *, soft: bool) -> re.Pattern:
    run = f"{core}(?:{_SEP}{core}){{0,2}}"
    if soft:
        run = f"(?:{_SOFT}{_SEP})*{run}(?:{_SEP}{_SOFT})*"
    return re.compile(f"^(?:{_SEP})?{run}(?:{_SEP})?$", re.IGNORECASE)


_STOP_LINE = _whole_line(_STOP_FORMS, soft=True)
_NOD_LINE = _whole_line(_NOD_FORMS, soft=False)


def is_stop_request(text: Any) -> bool:
    """True when the whole line is a stop command (one to three stops, soft words around them)."""
    line = _clean(text)
    return bool(line) and _STOP_LINE.match(line) is not None


def is_backchannel(text: Any) -> bool:
    """True when the whole line is a nod such as "ok" or "hmm" (one to three of them)."""
    line = _clean(text)
    return bool(line) and _NOD_LINE.match(line) is not None


_GAP = r"[\s,!.।?]"
_LEAD = re.compile(
    rf"^(?:(?:(?:hey|ok|okay)\s+)?jarvis|প্লিজ|pls|plz|please|জার্ভিস)(?:{_GAP}+|$)", re.IGNORECASE)
_TAIL = re.compile(rf"(?:^|{_GAP}+)(?:জার্ভিস|প্লিজ|jarvis|pls|plz|please){_GAP}*$", re.IGNORECASE)
_LATIN_THE = re.compile(r"(?<![\w])(video|track|music|song|gan|gaan)\s+(?:ti|ta)\s", re.IGNORECASE)
_BANGLA_THE = re.compile(r"(?<![\w\u0980-\u09ff])(ভিডিও|মিউজিক|গান)\s?(?:টি|টা)\s")


def quick_line(text: Any) -> str:
    """The line as the app's quick matcher should see it: no name, no please, no "song ta"."""
    whole = _clean(text)
    line = whole
    for _ in range(4):
        shorter = _TAIL.sub("", _LEAD.sub("", line, count=1), count=1).strip()
        if shorter == line:
            break
        line = shorter
    line = _BANGLA_THE.sub(r"\1 ", _LATIN_THE.sub(r"\1 ", line)).strip()
    return line or whole


# --- helpers -----------------------------------------------------------------------------------


def _llm_settings(model: str) -> LLMSettings:
    try:
        known = {item.name for item in dataclasses.fields(LLMSettings)}
    except TypeError:
        known = set(inspect.signature(LLMSettings).parameters)
    blanks = {name: None for name in _UNUSED_SETTINGS if name in known}
    return LLMSettings(model=model, **blanks)


def _message_text(message: Any) -> Optional[Any]:
    """User words of one context message, the noise marker, or None."""
    if not isinstance(message, dict):
        return None
    role, content = message.get("role"), message.get("content")
    if role == "developer":
        return _NOISE if content == EMPTY_TURN_CUE else None
    if role != "user":
        return None
    if isinstance(content, str):
        return content.strip() or None
    if isinstance(content, list):
        bits = [part.get("text", "") for part in content if isinstance(part, dict) and part.get("type") == "text"]
        return " ".join(str(bit) for bit in bits).strip() or None
    return None


def _as_stretches(value: Any) -> Optional[tuple[int, int]]:
    if isinstance(value, (tuple, list)) and len(value) == 2 and all(type(v) is int for v in value):
        return (value[0], value[1])
    return None


async def _maybe_await(value: Any) -> None:
    if inspect.isawaitable(value):
        await value


# --- the service -------------------------------------------------------------------------------


class ClaudeAgentLLMService(LLMService):
    """Pipecat LLM stage backed by one long-lived AgentBrain."""

    def __init__(self, *, config, channel, bridge=None, screen=None, floor=None, parent_pid: int = 0, **kwargs) -> None:
        super().__init__(settings=_llm_settings(config.model), **kwargs)
        self._channel = channel
        self._app_link = bridge
        self._link_closed = False
        self._room = floor
        self._app_pid = parent_pid
        self._brain = AgentBrain(config, listener=self._on_brain_event,
                                 call_app=bridge.call if bridge is not None else None, screen=screen)
        # brain events before the pipeline runs wait here, in order
        self._running = False
        self._waiting_events: list[tuple[str, dict]] = []
        self._boot_task: Optional[asyncio.Task] = None
        # the user's lines on their way to the brain
        self._ctx = None
        self._read_upto = 0
        self._pending_lines: deque = deque()
        self._courier: Optional[asyncio.Task] = None
        self._typed: deque = deque(maxlen=TYPED_LINES_KEPT)
        # lines that got here lately (cleaned text, when), and typed lines stopped before they got here (until when)
        self._arrived: deque = deque(maxlen=TYPED_LINES_KEPT)
        self._stopped_lines: dict[str, float] = {}
        # the line being prepared for the brain right now (`_give`), and whether their Stop named it meanwhile
        self._handing: Optional[str] = None
        self._handing_stopped = False
        # whose turn it is
        self._they_talk = False
        self._turn_over = asyncio.Event()
        self._turn_over.set()
        # the last line handed over, for noise retries
        self._last_line: Optional[str] = None
        self._retried = 0
        self._floor_task: Optional[asyncio.Task] = None

    # -- what pipeline.py reads --

    @property
    def brain(self):
        return self._brain

    @property
    def floor(self):
        return self._room

    def watch_context(self, context) -> None:
        self._ctx = context

    def start_brain(self) -> None:
        """Boot the brain process once; the first caller wins. Needs a running loop."""
        if self._boot_task is not None:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._boot_task = loop.create_task(self._brain.start())

    async def awareness_cue(self, text: str) -> bool:
        """Awareness wants Jarvis to speak first. Refused while a user line is still on its way."""
        if self._pending_lines:
            return False
        if self._room is not None:
            self._room.initiative()
        sent = await self._brain.cue(text)
        if sent:
            self._last_line = None
        return bool(sent)

    async def discard(self) -> None:
        """The session ends before its pipeline stopped. The screen hands are shared: left alone."""
        await self._close_bridge()
        if not getattr(self._brain, "closed", False):
            await self._brain.stop(touch_hands=False)

    # -- Pipecat lifecycle --

    async def start(self, frame: pf.StartFrame) -> None:
        await super().start(frame)
        if self._room is not None and self._floor_task is None:
            self._floor_task = asyncio.get_running_loop().create_task(self._watch_floor())

    async def stop(self, frame) -> None:
        await super().stop(frame)
        await self._shut_down()

    async def cancel(self, frame) -> None:
        await super().cancel(frame)
        await self._shut_down()

    async def _shut_down(self) -> None:
        for task in (self._floor_task, self._courier):
            if task is not None and not task.done():
                task.cancel()
        self._floor_task = None
        self._pending_lines.clear()
        await self._close_bridge()
        if not getattr(self._brain, "closed", False):
            await self._brain.stop()

    async def _close_bridge(self) -> None:
        if self._app_link is None or self._link_closed:
            return
        self._link_closed = True
        try:
            await _maybe_await(self._app_link.close())
        except Exception as error:  # noqa: BLE001
            logger.warning("agent service: closing the app bridge failed ({})", type(error).__name__)

    async def _go_live(self) -> None:
        while self._waiting_events:
            event, data = self._waiting_events.pop(0)
            await self._deliver_safely(event, data)
        self._running = True
        self.start_brain()

    # -- frames --

    async def process_frame(self, frame: pf.Frame, direction: FrameDirection) -> None:
        # Lifecycle (start / stop / cancel) only; LLMService's own turn handling is not wanted here.
        await AIService.process_frame(self, frame, direction)

        if isinstance(frame, pf.LLMContextFrame):
            if not getattr(frame, "speculation", False):
                self._collect(frame.context)
                await self._wait_for_delivery()
            return

        if RTVISendTextFrame is not None and isinstance(frame, RTVISendTextFrame):
            typed = _clean(getattr(frame, "text", ""))
            if typed:
                self._typed.append(typed)

        if isinstance(frame, pf.InterruptionFrame):
            self._collect(None)            # before Pipecat empties its queues
            self._kick()
            await self.push_frame(frame, direction)
            await self._brain.barge_in()
            return

        if isinstance(frame, pf.UserStartedSpeakingFrame):
            self._turn_changed(True)
        elif isinstance(frame, pf.UserStoppedSpeakingFrame):
            self._turn_changed(False)
        elif isinstance(frame, pf.BotStartedSpeakingFrame) and self._room is not None:
            self._room.bot_speaking(True)
        elif isinstance(frame, pf.BotStoppedSpeakingFrame) and self._room is not None:
            self._room.bot_speaking(False)

        await self.push_frame(frame, direction)

        if isinstance(frame, pf.StartFrame):
            await self._go_live()
        elif isinstance(frame, pf.UserStoppedSpeakingFrame):
            self._collect(None)
            self._kick()

    def _turn_changed(self, talking: bool) -> None:
        self._they_talk = talking
        if talking:
            self._turn_over.clear()
        else:
            self._turn_over.set()
        if self._room is not None:
            self._room.user_speaking(talking)
        self._brain.user_speaking(talking)

    # -- reading the context --

    def _collect(self, context) -> None:
        """Move new user lines from the context into the inbox. No await in here."""
        source = self._ctx if self._ctx is not None else context
        if source is None:
            return
        messages = list(getattr(source, "messages", None) or [])
        if len(messages) < self._read_upto:
            self._read_upto = max(len(messages) - 1, 0)
        fresh, self._read_upto = messages[self._read_upto:], len(messages)
        for message in fresh:
            item = _message_text(message)
            if item is None or self._stopped_before_it_came(item):
                continue
            self._pending_lines.append(item)

    def _stopped_before_it_came(self, item: Any) -> bool:
        """A line arrives: was it stopped while it was still on its way here (`stop_lines`)? Then it is
        dropped, once. Every other line is noted as arrived."""
        if not isinstance(item, str):
            return False
        line = _clean(item)
        until = self._stopped_lines.pop(line, None)
        if until is not None and time.monotonic() < until:
            if line in self._typed:
                self._typed.remove(line)
            logger.info("agent service: a line stopped before it got here was not started")
            return True
        self._arrived.append((line, time.monotonic()))
        return False

    def stop_lines(self, pending_line: Any = None) -> bool:
        """Their Stop names the typed line the page has seen nothing of yet (pipeline.interrupt_work).

        Still waiting in the inbox: it is taken out and never handed to the brain. Being prepared for the
        brain right now (`_give`: the room's signals, the quick matcher): it is not handed over. Not here yet:
        it is refused when it arrives (for STOP_LINE_SECS at most). Already handed over: nothing is done here,
        the brain's own stop ends it. Other waiting lines are left alone: what they say while they press
        Stop is a new line of theirs. True = the named line will not start."""
        line = _clean(pending_line)
        now = time.monotonic()
        for text, until in list(self._stopped_lines.items()):
            if until <= now:
                del self._stopped_lines[text]
        if not line:
            return False
        waiting = [item for item in self._pending_lines if isinstance(item, str) and _clean(item) == line]
        if waiting:
            self._pending_lines.remove(waiting[-1])
            if line in self._typed:
                self._typed.remove(line)
            logger.info("agent service: a waiting line was stopped before it started")
            return True
        if self._handing == line:
            self._handing_stopped = True      # being prepared right now (`_give`): it is not handed to the brain
            return True
        if any(text == line and now - at < STOP_LINE_SECS for text, at in self._arrived):
            return False      # it got here and was handed over: stopped with the brain's work, if it still runs
        if len(self._stopped_lines) < TYPED_LINES_KEPT:
            self._stopped_lines[line] = now + STOP_LINE_SECS
            return True
        return False

    def _kick(self) -> Optional[asyncio.Task]:
        if not self._pending_lines:
            return self._courier if self._courier is not None and not self._courier.done() else None
        if self._courier is None or self._courier.done():
            self._courier = asyncio.get_running_loop().create_task(self._drain())
        return self._courier

    async def _wait_for_delivery(self) -> None:
        runner = self._kick()
        if runner is None:
            return
        try:
            await asyncio.shield(runner)   # Pipecat may cancel this wait, never the delivery
        except asyncio.CancelledError:
            me = asyncio.current_task()
            if runner.cancelled() and not (me is not None and me.cancelling()):
                return
            raise

    # -- delivery --

    async def _drain(self) -> None:
        hold_began: Optional[float] = None
        while self._pending_lines:
            if self._they_talk:
                now = time.monotonic()
                hold_began = now if hold_began is None else hold_began
                remaining = HOLD_MAX_SECS - (now - hold_began)
                if remaining > 0:
                    if await self._turn_end_within(remaining):
                        await asyncio.sleep(TURN_SETTLE_SECS)
                        self._collect(None)
                        continue
                    remaining = 0
                if remaining <= 0:
                    logger.info("agent service: line sent while the user still talks (held {:.1f} s)",
                                time.monotonic() - hold_began)
            patient = hold_began is None or time.monotonic() - hold_began < HOLD_MAX_SECS
            hold_began = None
            item = self._next_batch()
            if item is _NOISE:
                await self._answer_unheard()
                continue
            try:
                await self._give(item, patient=patient)
            except asyncio.CancelledError:
                raise
            except Exception as error:  # noqa: BLE001 — one line must not block the next
                logger.warning("agent service: a line could not be handed over ({})", type(error).__name__)

    async def _turn_end_within(self, secs: float) -> bool:
        try:
            await asyncio.wait_for(self._turn_over.wait(), timeout=secs)
            return True
        except asyncio.TimeoutError:
            return False

    def _is_typed(self, line: str) -> bool:
        return _clean(line) in self._typed

    def _next_batch(self) -> Any:
        """The next inbox item, with the plain lines right behind it joined on."""
        head = self._pending_lines.popleft()
        if head is _NOISE or config.is_opening_cue(head):
            return head
        keep_apart = bool(getattr(identity_gate.GATE, "on", False))
        typed = self._is_typed(head)
        parts = [head]
        while self._pending_lines:
            nxt = self._pending_lines[0]
            if nxt is _NOISE or config.is_opening_cue(nxt):
                break
            if keep_apart and self._is_typed(nxt) != typed:
                break
            parts.append(self._pending_lines.popleft())
        return " ".join(parts)

    async def _signals(self):
        try:
            return await asyncio.to_thread(read_signals, self._app_pid)
        except Exception:  # noqa: BLE001 — the note is made without PC facts
            return None

    async def _give(self, line: str, patient: bool = True) -> bool:
        """Hand one line to the brain (or to the quick matcher). False when it was put back."""
        self._handing, self._handing_stopped = _clean(line), False
        try:
            return await self._give_line(line, patient)
        finally:
            self._handing = None

    async def _give_line(self, line: str, patient: bool) -> bool:
        brain = self._brain
        if not self._they_talk:
            brain.user_speaking(False)
        mid_job = bool(getattr(brain, "doing_work", False))
        opening = bool(config.is_opening_cue(line))
        typed = self._is_typed(line)

        moment = ""
        if self._room is not None and not opening:
            signals = await self._signals()
            if self._they_talk and patient:
                self._pending_lines.appendleft(line)   # goes with what they say next
                return False
            moment = self._room.heard(signals, typed=typed)

        if typed:
            self._typed.remove(_clean(line))
            origin, stretches = "typed", None
            mark_typed = getattr(brain, "typed_turn", None)
            if callable(mark_typed):
                mark_typed()
        else:
            origin = "spoken"
            try:
                stretches = _as_stretches(speaker.take_turn())
            except Exception:  # noqa: BLE001
                stretches = None

        asked_stop = is_stop_request(line)
        stopping = bool(brain.working) and asked_stop
        if not stopping and await self._quick(line, origin, stretches):
            return True

        notes: list[str] = []
        if stopping:
            was_on_screen = bool(brain.on_screen)
            await brain.interrupt()
            if was_on_screen:
                notes.append(STOPPED_MID)
        elif brain.on_screen and not is_backchannel(line):
            if getattr(brain, "guiding", False) is True:
                await brain.interrupt(cut_in=True)
                notes.append(CUT_IN_GUIDE)
            else:
                await brain.interrupt()
                notes.append(CUT_IN)
        jobs = [str(job) for job in (getattr(brain, "jobs", None) or [])]
        if asked_stop and jobs:
            notes.append(JOBS_RUNNING.format(jobs="; ".join(jobs)))

        note = "\n\n".join(part for part in (moment, *notes) if part)
        if self._handing_stopped:
            # Their Stop named this line while it was being prepared here: it is not handed to the brain.
            logger.info("agent service: a line stopped while it was being handed over was not started")
            self._last_line = None
            return True
        tell_identity = getattr(brain, "identity_line", None)
        if callable(tell_identity):
            tell_identity(origin, stretches)
        await brain.say(line, note=note, mid_job=mid_job)
        self._last_line, self._retried = line, 0
        return True

    async def _quick(self, line: str, origin: str, stretches) -> bool:
        """Let the app's quick matcher answer a short line. True when it did."""
        bridge = self._app_link
        words = line.strip()
        if bridge is None or not words:
            return False
        if len(words) > QUICK_MAX_CHARS or len(words.split()) > QUICK_MAX_WORDS:
            return False
        if config.is_opening_cue(line) or self._brain.on_screen:
            return False
        wait = QUICK_WAIT_SECS
        if getattr(identity_gate.GATE, "on", False):
            wait += QUICK_IDENTITY_WAIT_SECS
        call = uuid.uuid4().hex[:16]
        host.emit("identity_quick", origin=origin, stretches=list(stretches) if stretches else None, call=call)
        answer: Any = None
        try:
            answer = await asyncio.wait_for(bridge.call(QUICK_TOOL, {"line": quick_line(line)}), wait)
        except Exception as error:  # noqa: BLE001 — slow or gone: the brain takes the line
            logger.info("agent service: quick matcher gave no answer ({})", type(error).__name__)
        finally:
            host.emit("identity_quick", done=True, call=call)
        if not isinstance(answer, dict) or answer.get("ok") is not True:
            return False
        reply = answer.get("text")
        if not isinstance(reply, str) or reply.strip() in ("", QUICK_NOT):
            return False
        await self._deliver("reply_start", {})
        await self._deliver("text", {"text": reply.strip()})
        await self._deliver("reply_end", {})
        self._last_line = None
        return True

    async def _answer_unheard(self) -> None:
        """A noise-only turn cut the answer off: ask the brain to answer the owed line again."""
        owed = self._last_line
        if not owed or self._retried >= MAX_RETRIES:
            return
        brain = self._brain
        give_up_at = time.monotonic() + SETTLE_WAIT_SECS
        while brain.working and time.monotonic() < give_up_at:
            await asyncio.sleep(_SETTLE_POLL_SECS)
        if brain.working or self._they_talk:
            return
        accepted = await brain.retry(owed)
        # A retry the brain refused (for example while the emergency stop holds) is not used up.
        if accepted is not False:
            self._retried += 1

    # -- the floor --

    async def _watch_floor(self) -> None:
        floor = self._room
        while True:
            await asyncio.sleep(_FLOOR_PERIOD_SECS)
            try:
                self._collect(None)
                self._kick()
                cue = floor.due(busy=bool(self._brain.working) or bool(self._pending_lines))
                if not cue:
                    continue
                cue = floor.with_signals(cue, await self._signals())
                if await self._brain.cue(cue):
                    self._last_line = None
                else:
                    floor.decided("quiet", "other")
            except asyncio.CancelledError:
                raise
            except Exception as error:  # noqa: BLE001 — never fatal
                logger.warning("agent service: floor watcher step failed ({})", type(error).__name__)

    # -- brain events --

    async def _on_brain_event(self, event: str, data: Optional[dict] = None) -> None:
        if not self._running:
            self._waiting_events.append((event, dict(data or {})))
            return
        await self._deliver_safely(event, data or {})

    async def _deliver_safely(self, event: str, data: dict) -> None:
        try:
            await self._deliver(event, data)
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001
            logger.warning("agent service: brain event {} not delivered ({})", event, type(error).__name__)

    async def _deliver(self, event: str, data: dict) -> None:
        """Turn one brain event into frames, a chat-page card or a stdout note."""
        data = data or {}
        card = _CARDS.get(event)
        if card is not None:
            await self._channel.send(_card(card, data))
            if event in ("job_start", "job_end"):
                await self._channel.send(self._background_card())
            return
        if event == "text":
            words = data.get("text", "")
            if self._room is not None:
                self._room.jarvis_text(words)
            await self.push_frame(pf.LLMTextFrame(words))
        elif event == "reply_start":
            if self._room is not None:
                self._room.reply_started()
            await self.push_frame(pf.LLMFullResponseStartFrame())
        elif event == "reply_end":
            await self.push_frame(pf.LLMFullResponseEndFrame())
        elif event == "floor":
            await self._verdict(data)
        elif event == "run":
            host.emit("run", **data)
        elif event == "error":
            said = data.get("detail") or "agent error"
            prefix = "jarvis:engine_agent_failed: " if data.get("fatal") else ""
            await self.push_error(error_msg=prefix + said)

    async def _verdict(self, data: dict) -> None:
        verdict, why = data.get("decision"), data.get("why", "")
        if self._room is not None:
            self._room.decided(verdict, why)
        if verdict != "quiet" or data.get("cue"):
            return
        self._last_line = None   # staying quiet: nothing is owed any more
        await self._channel.send({"why": why, "state": "quiet", "type": "jarvis-floor"})

    def _background_card(self) -> dict:
        running = [str(job) for job in (getattr(self._brain, "jobs", None) or [])]
        return {"label": running[-1] if running else "", "count": len(running),
                "state": "background", "type": "jarvis-activity"}


# Cards for the chat page: event -> (fixed fields, then (field, default, kind) read from the event).
# kind "raw" copies the value, "bool" turns it into a plain flag, "given" adds the field only when the event has it.
_CARDS: dict[str, tuple[dict, tuple]] = {
    "thinking": ({"type": "jarvis-thinking"}, (("text", None, "raw"),)),
    "life": ({"type": "jarvis-life"}, (("name", "", "raw"), ("character", "", "raw"))),
    "session": ({"type": "jarvis-agent-session"}, (("resumed", False, "bool"), ("id", None, "raw"))),
    "turn_end": ({"state": "idle", "type": "jarvis-activity"}, (("steps", None, "raw"), ("aborted", None, "raw"))),
    "tool_start": ({"state": "working", "type": "jarvis-activity"},
                   (("args", None, "raw"), ("label", None, "raw"), ("tool", None, "raw"), ("id", None, "raw"))),
    "tool_end": ({"state": "step_done", "type": "jarvis-activity"},
                 (("ms", None, "raw"), ("output", "", "raw"), ("ok", None, "raw"), ("id", None, "raw"), ("cut", None, "given"))),
    # Their Stop: the calls that were running (each with what the stop does to it), the background jobs that
    # go on, the ones ended with the turn, and whether the CLI confirmed the stop (agent.py `interrupt`).
    "stop": ({"state": "stopped", "type": "jarvis-activity"},
             (("running", None, "raw"), ("jobs", None, "raw"), ("jobs_ended", None, "raw"), ("confirmed", True, "bool"))),
    "document": ({"type": "jarvis-document"},
                 (("size", 0, "raw"), ("path", "", "raw"), ("name", "", "raw"), ("kind", "", "raw"), ("action", "made", "raw"))),
    "context": ({"type": "jarvis-context"},
                (("compact_failed", False, "bool"), ("summarized", False, "bool"), ("compacted", False, "bool"),
                 ("compacting", False, "bool"), ("window", 0, "raw"), ("limit", 0, "raw"), ("used", 0, "raw"))),
    "job_start": ({"event": "start", "type": "jarvis-job"},
                  (("status", "running", "raw"), ("label", "", "raw"), ("id", "", "raw"))),
    "job_end": ({"event": "end", "type": "jarvis-job"},
                (("status", "running", "raw"), ("label", "", "raw"), ("id", "", "raw"))),
}


def _card(spec: tuple[dict, tuple], data: dict) -> dict:
    fixed, fields = spec
    card = dict(fixed)
    for name, default, kind in fields:
        value = data.get(name, default)
        if kind == "given" and value is None:
            continue
        card[name] = bool(value) if kind == "bool" else value
    return card
