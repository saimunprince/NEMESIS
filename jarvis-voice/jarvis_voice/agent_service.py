# Parts adapted from freefall (https://github.com/walidboulanouar/freefall, commit 67d3757), MIT License, Copyright (c) 2026 Freefall contributors
# (the stop phrases: a repeated stop word, Unicode normalisation, a few English and Hindi phrases; see docs/SOURCE_PROVENANCE.md).
"""Agent ke dimagh ki jagah Pipecat ki pipeline mein.

    … sunna ──> user aggregator ──> [ClaudeAgentLLMService] ──> awaaz ──> speaker

Pipecat ke baqi dimagh (Anthropic, Gemini…) har jumle par ek request bhejte hain
aur jawab ke saath khatam ho jate hain. Ye dimagh (agent.py ka AgentBrain) poori
baat-cheet mein zinda rehta hai aur beech mein kaam bhi karta hai — is liye
yahan sirf teen kaam hain:

  1. User ka mukammal jumla dimagh ko dena — har jumla, ek hi dafa, tarteeb se
     (neeche "User ki baat dimagh tak"). Shor ne jawab kaata ho to dobara.
  2. Dimagh ke lafz awaaz tak pohnchana (wohi frames jo har Pipecat dimagh
     bhejta hai — captions aur awaaz ka baqi nizaam jaisa tha waisa chalta hai).
  3. User bol pare to dimagh ko batana, aur "ruk jao" par kaam rokna. Screen ke
     kaam ke beech user ka har jumla kaam ko wahin rokta hai aur foran usi
     dimagh ko jata hai (koi doosra agent jawab nahi deta).
  4. Baat-cheet ka ehsaas (floor.py): har jumle ke saath "moment" ka note,
     dimagh ke "chup" (`<quiet:…>`) ki khabar app ko, aur khamoshi mein Jarvis
     ka apna moqa — har second ek nazar (`_watch_floor`).
"""

from __future__ import annotations

import asyncio
import re
import unicodedata
import uuid
from collections import deque
from typing import Any

from loguru import logger
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    CancelFrame,
    EndFrame,
    Frame,
    InterruptionFrame,
    LLMContextFrame,
    LLMFullResponseEndFrame,
    LLMFullResponseStartFrame,
    StartFrame,
    UserStartedSpeakingFrame,
    UserStoppedSpeakingFrame,
)
from pipecat.processors.frame_processor import FrameDirection

try:  # text typed into the chat box during a voice conversation (Pipecat RTVI "send-text")
    from pipecat.processors.frameworks.rtvi import RTVISendTextFrame
except Exception:  # noqa: BLE001 — an older Pipecat: every line counts as spoken
    RTVISendTextFrame = None  # type: ignore[assignment,misc]
from pipecat.services.llm_service import LLMService
from pipecat.services.settings import LLMSettings

from jarvis_voice import host
from jarvis_voice.agent import CUT_IN, CUT_IN_GUIDE, JOBS_RUNNING, STOPPED_MID, AgentBrain, AgentConfig
from jarvis_voice.bridge import AppChannel, ToolBridge
from jarvis_voice.config import is_opening_cue
from jarvis_voice.floor import Floor, Signals, read_signals
from jarvis_voice.screen import ScreenTools
from jarvis_voice.turns import EMPTY_TURN_CUE

# ── User ki baat dimagh tak ─────────────────────────────────────────────────
#
# Asal log (21 Oct 2026, ek 12 minute ki baat-cheet): teen dafa user ka jumla
# app ki screen par likha gaya magar dimagh (Claude) tak pohncha hi nahi — Claude
# ki notebook mein us ka nishan tak nahi. Har dafa foran baad ek nayi baari shuru
# hui thi: jumle ka doosra tukra (Google ne ek jumla do hisson mein likha), ya
# Google ka bhatka kaccha likha. Nayi baari par Pipecat dimagh wale hisse ka chalta
# kaam aur us ki qatar mita deta hai (InterruptionFrame) — aur jumla pehle hi
# "dekha hua" gina ja chuka tha. Ab:
#   - jumle pipeline.py ke usi context se uthaye jate hain (`watch_context`),
#     bina kisi `await` ke — Pipecat ka mitana beech mein nahi aa sakta;
#   - dimagh ko dene ka kaam alag task mein (`_drain`), jise wo nahi kaat-ta;
#   - user phir bolne lage to jumla ruk jata hai aur us baari ke lafz saath jur
#     kar EK jumla jata hai (dimagh adhoori baat par jawab shuru nahi karta).
#
# Shor wali baari (khansi, kursi — VAD ne awaaz suni, Google ne koi lafz nahi
# likha) Jarvis ka jawab kaat deti thi aur phir koi use dobara nahi chalata tha
# (asal log: pehla "Hello" ka jawab kata, Jarvis tab tak chup jab tak user ne phir
# nahi poochha). Pipecat aisi baari ka nishan deta hai (turns.EMPTY_TURN_CUE);
# jawab user tak nahi pohncha tha to dimagh wohi jawab dobara deta hai.

# User bol raha ho to ruka hua jumla zyada se zyada itni der rukta hai.
HOLD_MAX_SECS = 10.0
# Baari khatam hone ke baad us ka apna jumla context mein aane ka waqt.
TURN_SETTLE_SECS = 0.05
# Kati hui baari: dimagh ka "ruk" (interrupt) natije tak itni der.
SETTLE_WAIT_SECS = 1.5
# Ek jumle ka jawab shor ki wajah se itni dafa dobara.
MAX_RETRIES = 2

# Quick commands (plan S1): a short spoken line is first offered to the app's quick-command
# matcher (src/renderer/services/tools/quick.ts). When it is one ("volume up", "next song", "what
# time is it", "open YouTube") the app does it and its answer is spoken at once, with no model
# call. The app answers NOT_QUICK otherwise, and the line goes to the brain as before.
QUICK_TOOL = "quick_command"
QUICK_NOT = "NOT_QUICK"
QUICK_MAX_CHARS = 60
QUICK_MAX_WORDS = 8
QUICK_WAIT_SECS = 2.0
# People on: the app first decides whether the person who said it may (a short wait for that
# stretch's speaker print, electron/services/identity), so the quick answer may take this much longer.
# A first value, not measured.
QUICK_IDENTITY_WAIT_SECS = 2.0
# Typed lines remembered until their sentence reaches `_give` (they are few and short-lived).
TYPED_LINES_KEPT = 16
# Raasta khulne ke ishare (user ki baat nahi) kabhi kisi jumle ke saath nahi jurte:
# config.is_opening_cue (salaam, wapsi, aur saanjhe waqt ke ishare — life.py).

# Poora jumla sirf "ruk jao" ho (aage peeche chand narm lafz chal sakte hain) to
# kaam foran rukta hai. Lambi baat jis mein "stop" aa jaye ("stop sign ki
# tasveer dhoondo") rokne ka hukm nahi — wo model ko jati hai aur wohi samajhta hai.
_SOFT = r"(?:please|plz|bas|ok|okay|arey|are|ei|ektu|ekhon|ekhoni|now|jarvis|একটু|এখন|এখনই|এই|প্লিজ|জার্ভিস)"
_STOP = (
    r"stop(?:\s+(?:it|that|now|everything))?|cancel(?:\s+(?:it|that|everything))?|never\s*mind|abort|halt"
    r"|(?:stop|cancel)\s+kor(?:o|un|en)"
    # HS-04: "… kore dao / kore din" (do it, stop it) and "thamiye dao" (make it stop), Latin and Bangla script.
    r"|(?:bondho?|bondo|bandh|stop|cancel)\s+kore\s+d(?:ao|aw|in|en|e)|tham(?:iy|i)e\s+d(?:ao|aw|in|en|e)"
    r"|(?:বন্ধ|স্টপ|ক্যানসেল|ক্যান্সেল)\s*করে\s*দ(?:াও|িন|েন|ে)|থামিয়ে\s*দ(?:াও|িন|েন|ে)"
    r"|tham(?:o|un|en)?(?:\s+to)?|theme\s+ja(?:o|n)?|bondho?\s+kor(?:o|un|en)?|ba{1,2}d\s+d(?:ao|in|e)|thak(?:\s+thak)?"
    r"|ch{1,2}ere\s+d(?:ao|in|e)|dara(?:o|n)?"
    r"|ruk(?:o|\s+ja(?:o|iye)?)|bas\s+kar(?:o|iye)?"
    r"|থাম(?:ো|ুন|েন)?(?:\s*তো)?|থেমে\s*যা(?:ও|ন)?|বন্ধ\s*কর(?:ো|ুন|েন)?|বাদ\s*দ(?:াও|িন|ে)|থাক|ছেড়ে\s*দ(?:াও|িন|ে)|ছাড়ো"
    r"|দাঁড়া(?:ও|ন)?|স্টপ(?:\s*কর(?:ো|ুন|েন))?|ক্যানসেল(?:\s*কর(?:ো|ুন|েন))?|ক্যান্সেল(?:\s*কর(?:ো|ুন|েন))?"
    r"|रुको|रुक\s*जाओ|बस\s*करो|رکو|رک\s*جاؤ|بس\s*کرو"
)
# The same stop said two or three times ("stop stop", "থামো থামো") is still only a stop (freefall's
# utterance.is_stop). The whole line must be the stop: "don't stop the music" never matches.
_STOP_PHRASE = re.compile(
    unicodedata.normalize("NFC", rf"^\W*(?:{_SOFT}\W+)*(?:{_STOP})(?:\W+(?:{_STOP})){{0,2}}(?:\W+{_SOFT})*\W*$"), re.IGNORECASE,
)
# Marks a keyboard or a transcriber may leave inside a word; they change nothing that is said.
_INVISIBLE = dict.fromkeys(map(ord, "\u200b\u200c\u200d\u2060\ufeff"), None)


def _plain(text: Any) -> str:
    """One Unicode form for matching (NFC). Bangla ড় / ঢ় / য় may come precomposed (U+09DC, U+09DD,
    U+09DF) or as letter + nukta; NFC gives both the same letter + nukta form the patterns use."""
    return unicodedata.normalize("NFC", str(text or "")).translate(_INVISIBLE).strip()


def is_stop_request(text: str) -> bool:
    return bool(_STOP_PHRASE.fullmatch(_plain(text)))


# HS-08: forms the app's quick matcher (src/renderer/services/quickCommands.ts) misses, put in the
# form it knows before the line is offered to it. Only two things are taken off, nothing is added:
# the name and "please" around the command, in Latin and Bangla script ("জার্ভিস, প্লিজ ইউটিউব খোলো"
# → "ইউটিউব খোলো"; the app's `\b` never matches after a Bangla word), and the "ta / টা" said after
# the song word ("gaan ta thamao", "গানটা থামাও" → "gaan thamao", "গান থামাও"). The app still decides
# whether the line is a quick command; the brain gets the line as it was said when it is not.
_QUICK_SEP = r"[\s,!.।?]"
_QUICK_LEAD = re.compile(
    rf"^(?:(?:hey|ok|okay)\s+)?(?:jarvis|জার্ভিস)(?:{_QUICK_SEP}+|$)|^(?:please|plz|pls|প্লিজ)(?:{_QUICK_SEP}+|$)", re.IGNORECASE,
)
_QUICK_TAIL = re.compile(rf"(?:^|{_QUICK_SEP}+)(?:please|plz|pls|jarvis|প্লিজ|জার্ভিস){_QUICK_SEP}*$", re.IGNORECASE)
_QUICK_SONG_TA = re.compile(
    r"(?<![^\s,])(gaan|gan|song|music|track|video)\s+(?:ta|ti)(?=\s)|(?<![^\s,])(গান|মিউজিক|ভিডিও)\s*(?:টা|টি)(?=\s)", re.IGNORECASE,
)


def quick_line(text: Any) -> str:
    """The line as it is offered to the app's quick-command matcher (HS-08); the line itself when
    taking the name, "please" or the song's "ta / টা" off would leave nothing."""
    line = _plain(text)
    rest = line
    for _ in range(4):
        trimmed = _QUICK_TAIL.sub("", _QUICK_LEAD.sub("", rest, count=1)).strip()
        if trimmed == rest:
            break
        rest = trimmed
    rest = _QUICK_SONG_TA.sub(lambda m: m.group(1) or m.group(2), rest)
    return rest if rest.strip() else line


# Kaam ke dauran chhoti si "haan / theek / achha": ye hukm nahi, sirf sunne ka
# ishara hai. Is par screen ka kaam nahi rukta.
_NOD = (
    r"(?:ok(?:ay)?|hmm+|hm+|a+c+hh?a+|thik(?:\s+ache)?|ha+e?|hya+|ji|yes|yeah|yep|right|good|nice|great|bah|besh|bhalo|shabash"
    r"|আচ্ছা|ঠিক(?:\s+আছে)?|হ্যাঁ|হুম+|জি|বাহ|বেশ|ভালো|শাবাশ)"
)
_NOD_PHRASE = re.compile(rf"^\W*{_NOD}(?:\W+{_NOD}){{0,2}}\W*$", re.IGNORECASE)


def is_backchannel(text: str) -> bool:
    return bool(_NOD_PHRASE.fullmatch(_plain(text)))


def _user_text(message: Any) -> str:
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts = [str(part.get("text") or "") for part in content if isinstance(part, dict) and part.get("type") == "text"]
        return " ".join(part for part in parts if part).strip()
    return ""


_UNUSED_LLM_SETTINGS = (
    "system_instruction", "temperature", "max_tokens", "top_p", "top_k", "frequency_penalty", "presence_penalty",
    "seed", "filter_incomplete_user_turns", "user_turn_completion_config",
)


class ClaudeAgentLLMService(LLMService):
    """Claude Agent SDK, Pipecat ke dimagh ki shakal mein."""

    def __init__(
        self,
        *,
        config: AgentConfig,
        channel: AppChannel,
        bridge: ToolBridge | None = None,
        screen: ScreenTools | None = None,
        floor: Floor | None = None,
        parent_pid: int = 0,
        **kwargs: Any,
    ) -> None:
        # Pipecat wants every setting given a value (None = not used here); left out, it logs an
        # ERROR on each session although nothing is wrong.
        known = getattr(LLMSettings, "__dataclass_fields__", {})
        unused = {name: None for name in _UNUSED_LLM_SETTINGS if name in known}
        super().__init__(settings=LLMSettings(model=config.model, **unused), **kwargs)
        self._channel = channel
        self._bridge = bridge
        self._brain = AgentBrain(config, listener=self._on_brain, call_app=bridge.call if bridge else None, screen=screen)
        # User ki baatein (upar "User ki baat dimagh tak"): pipeline ka context, us
        # ke kitne paigham dekhe ja chuke, aur dimagh tak jane wali qatar —
        # ("line", jumla) ya ("empty", "") = shor wali baari.
        self._context: Any = None
        self._seen = 0
        self._inbox: deque[tuple[str, str]] = deque()
        self._handing: asyncio.Task[None] | None = None
        # User ki baari chal rahi hai (UserStartedSpeaking → UserStoppedSpeaking).
        self._user_turn = False
        self._turn_over = asyncio.Event()
        self._turn_over.set()
        # User ki aakhri baat jis ka jawab shor ne kaata ho to dobara diya jata hai.
        self._owed: str | None = None
        self._retries = 0
        self._boot: Any = None
        # Dimagh ka process uthane wala kaam — EK hi dafa (`start_brain`).
        self._brain_boot: asyncio.Task[None] | None = None
        # Is processor ke pipeline mein chalne (`start`) se pehle dimagh ke paigham
        # (notebook ka naam, uthne ki ghalti) yahan rukte hain aur `start` ke baad
        # usi tarteeb se app tak jate hain — dimagh connection judte hi uth sakta
        # hai, jab ke pipeline ka ye hissa abhi start na hua ho (paigham khoye to
        # notebook ka naam kho jata aur agli dafa chat resume nahi hoti).
        # None = chal raha hai, paigham seedhe.
        self._held: list[tuple[str, dict[str, Any]]] | None = []
        # Baat-cheet ka ehsaas (floor.py). None = band (settings.toml [floor]).
        self._floor = floor
        self._parent_pid = parent_pid  # app ka process: us ki window "Jarvis ki apni", us ka mic "hamara"
        self._watch: Any = None
        # People: lines typed into the chat box (RTVI send-text) — judged as typed, not as the last voice heard.
        self._typed_lines: deque[str] = deque(maxlen=TYPED_LINES_KEPT)

    @property
    def brain(self) -> AgentBrain:
        return self._brain

    @property
    def floor(self) -> Floor | None:
        return self._floor

    def watch_context(self, context: Any) -> None:
        """pipeline.py: user aggregator ka context — user ki har baat yahin se uthti hai."""
        self._context = context

    def start_brain(self) -> None:
        """Dimagh ka process uthao — EK dafa, jo pehle bulaye: app ka connection
        jurna (pipeline.py `on_client_connected`) ya pipeline mein is ki baari (`start`).

        Connection judne se PEHLE kabhi nahi: Windows par process ka uthna
        (CreateProcess + antivirus) engine ko lamha bhar rok sakta hai, aur us
        khidki mein Pipecat "connected" ki khabar kho deta hai (pipeline.py
        "Pipecat ka race"). Is ke paigham `_held` mein rukte hain jab tak ye
        processor chal na pare.
        """
        if self._brain_boot is None:
            self._brain_boot = asyncio.get_running_loop().create_task(self._brain.start(), name="jarvis-agent-boot")

    async def start(self, frame: StartFrame) -> None:
        await super().start(frame)
        # Dimagh ke ruke paigham app tak; dimagh abhi na utha ho to ab (pehle jaisa).
        self._boot = self.create_task(self._go_live(), name="jarvis-agent-live")
        if self._floor is not None:
            self._watch = self.create_task(self._watch_floor(), name="jarvis-floor")

    async def _go_live(self) -> None:
        # Pehle wo paigham jo is se pehle aaye, tarteeb se. Is dauran naye aayen
        # to wo bhi isi qatar mein peeche lagte hain; qatar khali hote hi seedha.
        held = self._held
        while held:
            event, data = held.pop(0)
            await self._deliver(event, data)
        self._held = None
        self.start_brain()

    async def discard(self) -> None:
        """Session khatam ho rahi hai aur pipeline ka band hona is tak nahi pohncha
        (misal: connection judte hi pipeline giri): process band. Screen ke haath
        shared hain — kisi aur baat-cheet ka chalta kaam na ruke, is liye unhein
        nahi chhota. Aam baat-cheet ke baad (dimagh pehle hi band) kuch nahi karta."""
        if self._bridge is not None:
            self._bridge.close()
        if not self._brain.closed:
            await self._brain.stop(touch_hands=False)

    async def stop(self, frame: EndFrame) -> None:
        await super().stop(frame)
        await self._shutdown()

    async def cancel(self, frame: CancelFrame) -> None:
        await super().cancel(frame)
        await self._shutdown()

    async def _shutdown(self) -> None:
        watch, self._watch = self._watch, None
        if watch is not None:
            await self.cancel_task(watch)
        handing, self._handing = self._handing, None
        self._inbox.clear()
        if handing is not None and not handing.done():
            handing.cancel()
        if self._bridge is not None:
            self._bridge.close()
        await self._brain.stop()

    async def process_frame(self, frame: Frame, direction: FrameDirection) -> None:
        if RTVISendTextFrame is not None and isinstance(frame, RTVISendTextFrame):
            self._note_typed(getattr(frame, "text", ""))
        if isinstance(frame, InterruptionFrame):
            # Pipecat abhi dimagh wale hisse ki qatar mitayega: jo jumla context mein
            # aa chuka (us ka frame shayad qatar mein tha) wo pehle apni qatar mein.
            self._kick()
        await super().process_frame(frame, direction)

        if isinstance(frame, LLMContextFrame):
            await self._on_context(frame)
            return
        if isinstance(frame, InterruptionFrame):
            await self._brain.barge_in()
        elif isinstance(frame, UserStartedSpeakingFrame):
            self._user_turn = True
            self._turn_over.clear()
            if self._floor is not None:
                self._floor.user_speaking(True)
            self._brain.user_speaking(True)
        elif isinstance(frame, UserStoppedSpeakingFrame):
            self._user_turn = False
            self._turn_over.set()
            if self._floor is not None:
                self._floor.user_speaking(False)
            self._brain.user_speaking(False)
            self._kick()
        elif isinstance(frame, (BotStartedSpeakingFrame, BotStoppedSpeakingFrame)) and self._floor is not None:
            # Awaaz speaker se nikalna shuru / band (transport upar ko bhi bhejta hai).
            # Khamoshi ki ghari Jarvis ki awaaz rukne se chalti hai, lafz likhne se nahi.
            self._floor.bot_speaking(isinstance(frame, BotStartedSpeakingFrame))
        await self.push_frame(frame, direction)

    async def _on_context(self, frame: LLMContextFrame) -> None:
        if frame.speculation:
            return  # adhoore jumle par andaze ka jawab: ye dimagh kaam karta hai, andaze par nahi chalta
        self._collect(frame.context)
        self._kick()
        handing = self._handing
        if handing is not None:
            # Pipecat ye intezar beech mein kaat sakta hai (nayi baari) — dimagh tak
            # pohnchane wala task phir bhi poora chalta hai.
            await asyncio.shield(handing)

    # ── User ki baat dimagh tak (upar "User ki baat dimagh tak") ────────────

    def _collect(self, context: Any = None) -> None:
        """Context ke naye paigham qatar mein — koi `await` nahi, is liye Pipecat beech mein nahi kaat sakta."""
        context = self._context if self._context is not None else context
        if context is None:
            return
        messages = context.get_messages()
        if len(messages) < self._seen:
            self._seen = max(0, len(messages) - 1)
        for message in messages[self._seen:]:
            if not isinstance(message, dict):
                continue
            role = message.get("role")
            if role == "user":
                text = _user_text(message)
                if text:
                    self._inbox.append(("line", text))
            elif role == "developer" and message.get("content") == EMPTY_TURN_CUE:
                self._inbox.append(("empty", ""))
        self._seen = len(messages)

    def _kick(self) -> None:
        """Naye paigham uthao; qatar mein kuch ho to use khali karne wala task chalao (ek hi)."""
        self._collect()
        if self._inbox and (self._handing is None or self._handing.done()):
            self._handing = asyncio.get_running_loop().create_task(self._drain(), name="jarvis-agent-inbox")

    async def _drain(self) -> None:
        loop = asyncio.get_running_loop()
        held_since: float | None = None  # qatar ka pehla jumla kab se user ke bolne ki wajah se ruka hai
        while self._inbox:
            patient = held_since is None or loop.time() - held_since < HOLD_MAX_SECS
            if self._user_turn and patient:
                # User phir bol raha hai: ye jumla us ki baat ke saath jayega (ya akela, agar wo sirf shor tha).
                held_since = held_since if held_since is not None else loop.time()
                await self._wait_turn_end(HOLD_MAX_SECS - (loop.time() - held_since))
                continue
            kind, text = self._inbox.popleft()
            try:
                if kind == "empty":
                    await self._answer_unheard()
                    continue
                # Lagataar jumle (ek hi baat ke tukre, user ke bolte hue ruke) = ek jumla. While People
                # is on, a typed line is never joined to a spoken one (each is judged as its own
                # person); People off: joined as before.
                apart = _identity_on()
                while (
                    not is_opening_cue(text) and self._inbox and self._inbox[0][0] == "line" and not is_opening_cue(self._inbox[0][1])
                    and not (apart and (self._is_typed(text) or self._is_typed(self._inbox[0][1])))
                ):
                    text = f"{text} {self._inbox.popleft()[1]}"
                if await self._give(text, patient=patient):
                    held_since = None
                else:
                    held_since = held_since if held_since is not None else loop.time()
            except asyncio.CancelledError:
                raise
            except Exception as error:  # noqa: BLE001 — ek jumle ki ghalti agle ko na roke
                logger.warning(f"Agent: error while giving the sentence to the brain — {type(error).__name__}: {error}")

    async def _wait_turn_end(self, timeout: float) -> None:
        try:
            await asyncio.wait_for(self._turn_over.wait(), timeout=max(0.0, timeout))
        except asyncio.TimeoutError:
            logger.warning(f"Agent: the user's turn did not end in {HOLD_MAX_SECS:.0f} s — sending the held sentence to the brain now")
            return
        # Baari ka apna jumla (agar koi) context mein aa jaye, phir sab ek saath.
        await asyncio.sleep(TURN_SETTLE_SECS)
        self._collect()

    async def _give(self, text: str, *, patient: bool = True) -> bool:
        """Ek mukammal jumla dimagh ko (zarurat ho to chalta kaam rok kar).

        False = nahi diya: note bante hue user phir bolne laga — jumla wapas qatar
        ke shuru mein, us ki baat ke saath jayega (`patient` = abhi rok sakte hain).
        """
        self._brain.user_speaking(False)
        note = ""
        # Jumla kaam ke beech aaya: dimagh ise "kisi aur se" samjhe to kaam jari rehta hai.
        mid_job = self._brain.doing_work
        moment = await self._moment(text)
        if self._user_turn and patient:
            self._inbox.appendleft(("line", text))
            return False
        # People: where this line came from, and the stretches of speech behind a spoken one.
        origin = "typed" if self._take_typed(text) else "spoken"
        stretches = self._take_turn() if origin == "spoken" else None
        typed_turn = getattr(self._brain, "typed_turn", None) if origin == "typed" else None
        if callable(typed_turn):
            typed_turn()   # F18 timing marks only: an earlier end of speech is not this turn's
        stopping = self._brain.working and is_stop_request(text)
        # A stop while the brain works always reaches that work: the quick-command matcher never takes it.
        if not stopping and await self._quick(text, origin=origin, stretches=stretches):
            return True
        if stopping:
            logger.info("Agent: the user asked to stop — stopping the running job")
            if self._brain.on_screen:
                note = STOPPED_MID
            await self._brain.interrupt()
        elif is_stop_request(text) and self._brain.jobs:
            pass  # saamne kuch nahi chal raha: neeche wala note dimagh ko batata hai ke peeche kya chal raha hai
        elif self._brain.on_screen and not is_backchannel(text):
            # Screen ka kaam chal raha hai aur user ne kuch kaha: haath wahin
            # rukte hain aur jumla ABHI usi dimagh ko milta hai — taake "nahi,
            # aise karo" agle click se pehle sun liya jaye, kaam khatam hone ke
            # baad nahi (wajah aur naap: agent.py CUT_IN). Click aur tehreer
            # chhote kaam hain, in ka rukna kuch nahi torta. Lamba command
            # (PowerShell) beech mein nahi kaata jata: wahan jumla pehle ki
            # tarah agle qadam par pohnchta hai.
            logger.info("Agent: the user spoke during screen work — work stopped, sentence sent to the brain at once")
            if getattr(self._brain, "guiding", False) is True:
                # Roamies plan R4: a question while a "Show me how" step is watched pauses it, never ends it
                # (only "stop", Esc or the emergency stop end a walkthrough).
                await self._brain.interrupt(cut_in=True)
                note = CUT_IN_GUIDE
            else:
                await self._brain.interrupt()
                note = CUT_IN
        if is_stop_request(text) and self._brain.jobs:
            note = f"{note}\n\n{JOBS_RUNNING.format(jobs='; '.join(self._brain.jobs))}".strip()
        note = "\n\n".join(part for part in (moment, note) if part)
        tell = getattr(self._brain, "identity_line", None)
        if callable(tell):
            tell(origin, stretches)
        await self._brain.say(text, note=note, mid_job=mid_job)
        self._owed, self._retries = text, 0
        return True

    async def _quick(self, text: str, *, origin: str = "spoken", stretches: tuple[int, int] | None = None) -> bool:
        """A quick command is done by the app and its answer spoken here; True = the line is handled.

        Only short lines are asked about, and never while the brain works on the screen (there the
        line steers that work). Any trouble reaching the app means the brain gets the line.

        The app is told first (stdout `identity_quick`) where the line came from and the stretches
        of speech behind it, so its main process can ask People's rules before it runs one
        (electron/services/voice-beta/identity-quick.js), and told again (`done`) once the page
        answered. People off: the app reads neither note and nothing else changes; the longer wait
        is only taken while the engine's own gate is on.
        """
        line = str(text or "").strip()
        if (
            self._bridge is None
            or not line
            or len(line) > QUICK_MAX_CHARS
            or len(line.split()) > QUICK_MAX_WORDS
            or is_opening_cue(line)
            or self._brain.on_screen
        ):
            return False
        wait = QUICK_WAIT_SECS
        if _identity_on():
            wait += QUICK_IDENTITY_WAIT_SECS
        # The app's note on where the line came from is sent whatever the engine's own stage: People
        # may be on in the app before this engine has taken the stage, and with People off the app
        # does not read it. It is closed (`done`) once the page answered, quick command or not.
        call = uuid.uuid4().hex[:16]
        host.emit("identity_quick", origin=origin, stretches=list(stretches) if stretches else None, call=call)
        try:
            result = await asyncio.wait_for(self._bridge.call(QUICK_TOOL, {"line": quick_line(line)}), timeout=wait)
        except Exception as error:  # noqa: BLE001 — the brain answers instead
            logger.debug(f"Agent: quick command not checked — {type(error).__name__}: {error}")
            return False
        finally:
            host.emit("identity_quick", done=True, call=call)
        reply = str(result.get("text") or "").strip() if isinstance(result, dict) else ""
        if not (isinstance(result, dict) and result.get("ok") is True and reply and reply != QUICK_NOT):
            return False
        logger.info("Agent: quick command done without the brain")
        await self._deliver("reply_start", {})
        await self._deliver("text", {"text": reply})
        await self._deliver("reply_end", {})
        self._owed, self._retries = None, 0
        return True

    # ── People: typed or spoken, and the stretches of speech behind a line ──

    def _note_typed(self, text: Any) -> None:
        line = str(text or "").strip()
        if line:
            self._typed_lines.append(line)

    def _is_typed(self, text: str) -> bool:
        return str(text or "").strip() in self._typed_lines

    def _take_typed(self, text: str) -> bool:
        """This sentence was typed into the chat box (and is now accounted for)."""
        line = str(text or "").strip()
        if line in self._typed_lines:
            self._typed_lines.remove(line)
            return True
        return False

    @staticmethod
    def _take_turn() -> tuple[int, int] | None:
        """speaker.take_turn(): the first and last stretch of speech since the last spoken line, or None."""
        try:
            from jarvis_voice import speaker

            take = getattr(speaker, "take_turn", None)
            turn = take() if callable(take) else None
        except Exception as error:  # noqa: BLE001 — no stretches = judged as nobody's while prints are in use
            logger.debug(f"Agent: speaker turn not read ({type(error).__name__})")
            return None
        if isinstance(turn, (list, tuple)) and len(turn) == 2 and all(isinstance(n, int) and not isinstance(n, bool) for n in turn):
            return (int(turn[0]), int(turn[1]))
        return None

    async def _answer_unheard(self) -> None:
        """Shor wali baari ne Jarvis ko kaata: user ki aakhri baat ka jawab us tak nahi pohncha to dobara.

        Pipecat ye nishan tab hi deta hai jab baari ne Jarvis ko beech mein kaata
        (soch raha tha ya bol raha tha). Dimagh ne us baat par chup rehna chuna
        tha, ya ab Jarvis khud kuch keh raha tha (moqa / Awareness) — to kuch nahi.
        """
        line = self._owed
        if line is None or self._retries >= MAX_RETRIES:
            return
        # Dimagh ko "ruk" gaya tha: us ka natija (~0.1–0.3 s) aane tak.
        loop = asyncio.get_running_loop()
        deadline = loop.time() + SETTLE_WAIT_SECS
        while self._brain.working and loop.time() < deadline:
            await asyncio.sleep(0.1)
        if self._brain.working or self._user_turn:
            return  # jawab abhi aa raha hai, ya user phir bol raha hai (us ki baat aayegi)
        self._retries += 1
        logger.info("Agent: noise cut the answer (no words) — answering the user's last words again")
        await self._brain.retry(line)

    async def _moment(self, text: str) -> str:
        """Is jumle ka "moment" note (floor.py). Khali = baat-cheet ka ehsaas band, ya raasta khulne ka ishara."""
        if self._floor is None or is_opening_cue(text):
            return ""
        return self._floor.heard(await self._signals(), typed=self._is_typed(text))

    async def _signals(self) -> Signals | None:
        """Saamne wali window + mic wali apps: chand millisecond, magar registry aur Windows API — event loop ko na roke."""
        try:
            return await asyncio.to_thread(read_signals, self._parent_pid)
        except Exception as error:  # noqa: BLE001 — signal na mile to bhi note / moqa banta hai
            logger.debug(f"Floor: PC signals not available — {error}")
            return None

    # ── Khamoshi mein Jarvis ka apna moqa ───────────────────────────────────

    async def _watch_floor(self) -> None:
        """Har second: Jarvis ne kuch poocha aur jawab nahi aaya, ya us ki baat kat gayi?

        Moqa ho to dimagh se poochha jata hai (`AgentBrain.cue`) — bole ya chup
        rahe, faisla us ka. Ye loop kabhi khud kuch nahi bolta.
        """
        floor = self._floor
        assert floor is not None
        while True:
            await asyncio.sleep(1.0)
            try:
                self._kick()  # hifazat: koi jumla context mein reh gaya ho to dimagh tak
                cue = floor.due(busy=self._brain.working or bool(self._inbox))
                if cue is None:
                    continue
                cue = floor.with_signals(cue, await self._signals())
                logger.info("Floor: an opening in the silence — asking the brain (speak or stay quiet)")
                if await self._brain.cue(cue):
                    self._owed = None  # ab Jarvis khud bol raha hai — pichli baat ka hisaab band
                else:
                    floor.decided("quiet", "other")  # dimagh is lamhe masroof: moqa band, baad mein phir
            except asyncio.CancelledError:
                raise
            except Exception as error:  # noqa: BLE001 — ye nigrani baat-cheet ko kabhi na giraye
                logger.warning(f"Floor: watcher error — {type(error).__name__}: {error}")

    async def awareness_cue(self, text: str) -> bool:
        """Awareness (app) ne tay kiya ke Jarvis ko khud pehle bolna hai: wohi
        `[JARVIS_AWARENESS]` ishara jo Standard voice ko jata hai.

        Floor ke moqe jaisa: dimagh apne lafzon mein kehta hai, koi tool nahi
        (CUE_TOOLS). False = dimagh is waqt kaam mein hai — Awareness thori der
        baad dobara koshish karti hai (ya baat chhor deti hai).
        """
        if self._inbox:
            logger.info("Awareness: not the moment for Jarvis's own remark — the user's sentence is on its way to the brain")
            return False
        if self._floor is not None:
            self._floor.initiative()
        sent = await self._brain.cue(text)
        if sent:
            self._owed = None
        logger.info(f"Awareness: Jarvis's own remark {'was given to the brain' if sent else 'could not be given to the brain (brain busy)'}")
        return sent

    async def _on_floor(self, data: dict[str, Any]) -> None:
        """Dimagh ka faisla: suni hui baat (ya khamoshi ka moqa) par bola, ya chup raha."""
        kind = str(data.get("decision") or "")
        why = str(data.get("why") or "")
        if self._floor is not None:
            self._floor.decided(kind, why)
        if kind == "quiet" and not data.get("cue"):
            self._owed = None  # dimagh ne soch kar chup rehna chuna — shor ke baad dobara jawab nahi
            # App ki screen "soch raha hai" par na atke, aur ye jumla user ki baat
            # ke taur par yaadash / chat mein na likha jaye (doosron ki baatein).
            await self._channel.send({"type": "jarvis-floor", "state": "quiet", "why": why})

    # ── Dimagh ke paigham ───────────────────────────────────────────────────

    async def _on_brain(self, event: str, data: dict[str, Any]) -> None:
        held = self._held
        if held is not None:
            held.append((event, data))  # pipeline abhi nahi chali (ya ruke paigham ja rahe hain): qatar mein
            return
        await self._deliver(event, data)

    async def _deliver(self, event: str, data: dict[str, Any]) -> None:
        if event == "text":
            if self._floor is not None:
                self._floor.jarvis_text(data["text"])
            await self._push_llm_text(data["text"])
        elif event == "reply_start":
            if self._floor is not None:
                self._floor.reply_started()
            await self.push_frame(LLMFullResponseStartFrame())
        elif event == "floor":
            await self._on_floor(data)
        elif event == "reply_end":
            await self.push_frame(LLMFullResponseEndFrame())
        elif event == "tool_start":
            # `args`: app ki chat mein tool ka "Input" (agent.py tool_args — chhota kiya hua).
            await self._channel.send({
                "type": "jarvis-activity", "state": "working", "id": data["id"], "tool": data["tool"], "label": data["label"],
                "args": data.get("args"),
            })
        elif event == "tool_end":
            # `output` / `ms`: chat mein tool ka "Output" aur kitni der laga.
            await self._channel.send({
                "type": "jarvis-activity", "state": "step_done", "id": data["id"], "ok": data["ok"],
                "output": data.get("output", ""), "ms": data.get("ms"),
            })
        elif event == "document":
            # A Word / Excel / PowerPoint file the brain made or changed (documents.py): a file card in the chat.
            await self._channel.send({
                "type": "jarvis-document", "action": data.get("action", "made"), "kind": data.get("kind", ""),
                "name": data.get("name", ""), "path": data.get("path", ""), "size": data.get("size", 0),
            })
        elif event == "thinking":
            # Model ki soch — boli nahi jati, sirf app ki chat mein dikhti hai.
            await self._channel.send({"type": "jarvis-thinking", "text": data["text"]})
        elif event == "context":
            # Chat ki lambai (app ka ring, 70% par nazar aata hai) aur compact ka haal — agent.py `_tell_context`.
            await self._channel.send({
                "type": "jarvis-context", "used": data.get("used", 0), "limit": data.get("limit", 0),
                "window": data.get("window", 0), "compacting": bool(data.get("compacting")), "compacted": bool(data.get("compacted")),
                "summarized": bool(data.get("summarized")), "compact_failed": bool(data.get("compact_failed")),
            })
        elif event == "session":
            # Is chat ki notebook (SDK session): app chat ke saath yaad rakhti hai, agli dafa resume.
            await self._channel.send({"type": "jarvis-agent-session", "id": data["id"], "resumed": bool(data.get("resumed"))})
        elif event == "life":
            # Naam khud chunne wale kirdar (Soulmate) ne apna naam chuna (life.py): app ise kirdar ka
            # naam bana leti hai (soul-config savePersona) — wake word, card, sab jagah.
            await self._channel.send({"type": "jarvis-life", "character": data.get("character", ""), "name": data.get("name", "")})
        elif event in ("job_start", "job_end"):
            # Chat mein ek line: kaunsa kaam peeche gaya / khatam hua.
            await self._channel.send({
                "type": "jarvis-job", "event": "start" if event == "job_start" else "end",
                "id": data.get("id", ""), "label": data.get("label", ""), "status": data.get("status", "running"),
            })
            # Peeche chalte kaam: screen par ek chhoti line, taake pata rahe ke kuch chal raha hai.
            jobs = self._brain.jobs
            await self._channel.send({"type": "jarvis-activity", "state": "background", "count": len(jobs), "label": jobs[-1] if jobs else ""})
        elif event == "run":
            # Kaam ka hisaab (sirf ginti + tool ke naam, agent.py `_run_end`): app ke main
            # process tak stdout se — wahan se admin ke Product Insights (telemetry.js).
            host.emit("run", **data)
        elif event == "turn_end":
            await self._channel.send({"type": "jarvis-activity", "state": "idle", "aborted": data["aborted"], "steps": data["steps"]})
        elif event == "error":
            detail = str(data.get("detail") or "agent error")
            if data.get("fatal"):
                # Dimagh ka process hi nahi raha: baat-cheet aage nahi chal sakti.
                detail = f"jarvis:engine_agent_failed: {detail}"
            await self.push_error(error_msg=detail)


def _identity_on() -> bool:
    """People's rules are on in the engine (identity_gate.GATE): only then are typed lines kept apart and a quick command waits longer."""
    try:
        from jarvis_voice import identity_gate

        return bool(identity_gate.GATE.on)
    except Exception:  # noqa: BLE001
        return False
