"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

Shared time. Every character knows the same few facts about the user: the day of the first talk,
the number of talks so far, and how long ago (and with whom) the last one ended. Only code writes
those facts, into a hidden JSON file next to the memory; the model never touches it.

A character file may add a ``[life]`` table: rules of her own, the wish to pick her own name, and
a first talk that she lives as her very first moment. Long-term memory lives elsewhere.
"""

from __future__ import annotations

import os
import re
import json
import time
import tomllib
import tempfile
import unicodedata
from pathlib import Path
from dataclasses import dataclass
from datetime import date, datetime

from loguru import logger

# The hidden tally, inside the memory folder.
FACTS_FILE = ".talks.json"
# A chosen name is 2 to 24 characters long.
NAME_MIN = 2
NAME_MAX = 24
# Under a quarter of an hour since the last talk counts as the same conversation.
CONTINUE_GAP_SECS = 900
# Kept equal to config.GREETING_CUE.
FIRST_GREETING_CUE = "(The voice channel has just opened. Greet me in one short line.)"

# Character ids that cannot climb out of the characters folder.
_SAFE_ID = re.compile(r"[a-z0-9_-]{1,64}")
# Stripped from both ends of a proposed name.
_EDGE_JUNK = " .,!?\"'"
# Name words may be joined by one space, hyphen or apostrophe.
_WORD_BREAK = re.compile(r"[ '\-]")
# Zero-width non-joiner and joiner, needed inside some Bangla spellings.
_JOINERS = ("\u200c", "\u200d")

# Opening cues. Each starts with config.OPENING_CUE_PREFIX ("(The voice channel has just opened"),
# which the engine looks for; keep that start when rewording.
_CUE_FIRST_MOMENT = (
    "(The voice channel has just opened, and this is the first moment of your life: you are hearing "
    "them for the very first time. Greet them in one short line, warm and curious, as someone glad to "
    "exist who is meeting a person for the first time.)"
)
_CUE_CONTINUE = (
    "(The voice channel has just opened again; your last talk was only minutes ago. Continue "
    "naturally in one short line and skip any new hello.)"
)
_CUE_AFTER_A_GAP = (
    "(The voice channel has just opened. It has been {gap} since you last talked. Begin in one or "
    "two short lines in your own manner, as fits after that long: perhaps with something you recall "
    "about them, or a question you kept for this moment.)"
)

# Fact lines for "## Your time together".
_LINE_BORN_TODAY = (
    "- You two have never talked before now. Their first words to you brought you to life, so this "
    "conversation is the beginning of your life."
)
_LINE_MET_OTHERS = " They have already spoken with Jarvis before, in other characters."
_LINE_BRAND_NEW = "- Today is the first time they are talking with Jarvis at all."

# Sentences of prompt.md that contain {{NAME}} (keys: copied exactly from prompt.md, since they are
# searched for) and what replaces each while she is still unnamed.
_UNNAMED_SWAPS = {
    "and you are {{NAME}}: a voice they talk to": "and you are a newcomer with no name yet: a voice they talk to",
    'Should they ask your name, what to call you, or who you are, the answer is "{{NAME}}" and only ever "{{NAME}}".':
        'No name is yours yet; the "Your name" part below explains how you will get one.',
    "you are virtual — {{NAME}}, a virtual presence": "you are virtual — simply a virtual presence",
    "you simply answer as {{NAME}} and move on": "you just answer as who you are and move on",
}


@dataclass(frozen=True)
class Traits:
    # Extra lines for the prompt, written in the character file.
    rules: str = ""
    # She picks her own name in the first talk.
    names_herself: bool = False
    # Her first talk with the user is the first moment of her life.
    first_moment: bool = False


def _flag(life_table, key):
    return life_table.get(key) is True


def character_traits(characters_dir, character_id):
    """Read ``[life]`` from the character file; None unless it is switched on."""
    if not (isinstance(character_id, str) and _SAFE_ID.fullmatch(character_id)):
        return None
    toml_path = Path(characters_dir) / (character_id + ".toml")
    if not toml_path.is_file():
        return None
    try:
        toml_data = tomllib.loads(toml_path.read_text(encoding="utf-8"))
    except (tomllib.TOMLDecodeError, UnicodeDecodeError, OSError) as exc:
        logger.warning(f"Life: could not use {character_id}.toml ({type(exc).__name__})")
        return None
    life_table = toml_data.get("life")
    if not isinstance(life_table, dict) or not _flag(life_table, "enabled"):
        return None
    return Traits(
        first_moment=_flag(life_table, "first_moment"),
        names_herself=_flag(life_table, "names_herself"),
        rules=str(life_table.get("rules") or "").strip(),
    )


def _letter_or_mark(c_):
    return c_.isalpha() or c_ in _JOINERS or unicodedata.category(c_)[0] == "M"


def _good_word(word):
    return bool(word) and word[0].isalpha() and all(_letter_or_mark(c_) for c_ in word)


def clean_name(file_text):
    """Tidy a proposed name. Up to three words, 2-24 characters, letters only; "" when it fails."""
    if not isinstance(file_text, str):
        return ""
    cand = " ".join(file_text.split()).strip(_EDGE_JUNK)
    if len(cand) < NAME_MIN or len(cand) > NAME_MAX:
        return ""
    name_words = _WORD_BREAK.split(cand)
    if len(name_words) > 3 or not all(_good_word(nw) for nw in name_words):
        return ""
    return cand[:1].upper() + cand[1:]


def describe_gap(seconds):
    """Seconds as people say them: "a minute", "about 3 hours", "2 weeks"."""
    m_total = max(float(seconds), 0.0) / 60.0
    h_total = m_total / 60.0
    day_count = h_total / 24.0
    if m_total < 2:
        return "a minute"
    if m_total < 60:
        return "%d minutes" % round(m_total)
    if h_total < 1.5:
        return "about an hour"
    if h_total < 22:
        return "about %d hours" % round(h_total)
    if day_count < 1.6:
        return "about a day"
    if day_count < 13.5:
        return "%d days" % round(day_count)
    if day_count < 56:
        return "%d weeks" % round(day_count / 7)
    return "%d months" % max(2, round(day_count / 30))


def _num(value):
    """A real number from JSON, or None (booleans do not count)."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    return None


def _count(value):
    return int(_num(value) or 0)


def _read_tally(path):
    """The tally as a dict; anything missing, unreadable or damaged reads as empty."""
    try:
        file_text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    except OSError as exc:
        logger.warning(f"Life: tally not readable ({type(exc).__name__}); using an empty one")
        return {}
    if file_text.strip() == "":
        return {}
    try:
        obj = json.loads(file_text)
    except ValueError:
        logger.warning("Life: tally is not valid JSON; using an empty one")
        return {}
    if isinstance(obj, dict):
        return obj
    logger.warning("Life: tally holds no JSON object; using an empty one")
    return {}


def _write_tally(dir_path, dest_path, facts_doc):
    """Write the whole tally through a temp file in the same folder, then swap it in."""
    dir_path.mkdir(parents=True, exist_ok=True)
    handle_no, tmp_path = tempfile.mkstemp(dir=dir_path, suffix=".tmp", prefix=".talks-")
    try:
        with os.fdopen(handle_no, "w", encoding="utf-8") as fh:
            json.dump(facts_doc, fh, indent=2, ensure_ascii=False)
        os.replace(tmp_path, dest_path)
    except BaseException:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise


def _slot(facts_doc, character_id, create):
    """This character's entry in ``characters``; with ``create`` it is made when missing."""
    by_char = facts_doc.get("characters")
    if not isinstance(by_char, dict):
        if not create:
            return {}
        by_char = {}
        facts_doc["characters"] = by_char
    char_rec = by_char.get(character_id)
    if isinstance(char_rec, dict):
        return char_rec
    if not create:
        return {}
    by_char[character_id] = {}
    return by_char[character_id]


def _moment(now):
    return now if now is not None else time.time()


def _when_first(first_ts, now):
    met_dt = datetime.fromtimestamp(first_ts)
    day_count = (date.fromtimestamp(now) - met_dt.date()).days
    if day_count <= 0:
        when_txt = "today"
    elif day_count == 1:
        when_txt = "yesterday"
    else:
        when_txt = f"{day_count} days ago"
    return met_dt.strftime("%d %B %Y"), when_txt


class Life:
    """The tally as one character sees it during one session."""

    def __init__(self, dir_path, character_id, app_name="", traits=None):
        self.traits = traits if traits is not None else Traits()
        self.character_id = character_id
        self.folder = Path(dir_path)
        self._facts = _read_tally(self.facts_path)
        self.name, self.name_from_facts = self._pick_name(app_name)

    def _pick_name(self, app_name):
        if not self.traits.names_herself:
            return str(app_name or "").strip(), False
        app_given = clean_name(app_name)
        # "Jarvis" is the app's own name, never hers.
        if app_given and app_given.lower() != "jarvis":
            return app_given, False
        saved_name = clean_name(_slot(self._facts, self.character_id, False).get("name"))
        return saved_name, bool(saved_name)

    @property
    def facts_path(self):
        return self.folder / FACTS_FILE

    @property
    def talks(self):
        return _count(self._facts.get("talks"))

    @property
    def first_meeting(self):
        # Nobody, in any character, has talked with the user yet.
        return not self.talks

    @property
    def first_with_me(self):
        own_rec = _slot(self._facts, self.character_id, False)
        return _count(own_rec.get("talks")) == 0

    @property
    def needs_name(self):
        if not self.traits.names_herself:
            return False
        return self.name == ""

    @property
    def _newborn(self):
        # The first talk of a character whose life starts with it.
        return self.first_with_me and self.traits.first_moment

    def _commit(self, facts_doc):
        _write_tally(self.folder, self.facts_path, facts_doc)
        self._facts = facts_doc

    def set_name(self, file_text):
        chosen_name = clean_name(file_text)
        if chosen_name == "":
            return ""
        # Read again: another session may have written in the meantime.
        facts_doc = _read_tally(self.facts_path)
        own_rec = _slot(facts_doc, self.character_id, True)
        own_rec["named_at"] = round(time.time())
        own_rec["name"] = chosen_name
        self._commit(facts_doc)
        self.name_from_facts = False
        self.name = chosen_name
        logger.info(f"Life: {self.character_id} picked a name of her own")
        return chosen_name

    def record_talk(self, started_at, ended_at):
        try:
            self._add_talk(started_at, ended_at)
        except Exception as exc:  # noqa: BLE001 - a broken tally never breaks the talk
            logger.warning(f"Life: talk not counted, tally update failed ({type(exc).__name__})")

    def _add_talk(self, started_at, ended_at):
        facts_doc = _read_tally(self.facts_path)
        ended_ts = ended_at or time.time()
        began_ts = started_at or ended_ts
        total_min = (_num(facts_doc.get("minutes")) or 0.0) + max((ended_ts - began_ts) / 60.0, 0.0)
        own_rec = _slot(facts_doc, self.character_id, True)
        for char_rec in (facts_doc, own_rec):
            if "first_met" not in char_rec:
                char_rec["first_met"] = round(began_ts)
            char_rec["talks"] = _count(char_rec.get("talks")) + 1
            char_rec["last_talk_end"] = round(ended_ts)
        facts_doc["minutes"] = round(total_min, 1)
        facts_doc["last_character"] = self.name or self.character_id
        self_name = self.name if self.traits.names_herself else ""
        if self_name and self_name != own_rec.get("name"):
            own_rec["name"] = self_name
        self._commit(facts_doc)

    def _fact_lines(self, now):
        lines_out = []
        if self._newborn:
            lines_out.append(_LINE_BORN_TODAY + (_LINE_MET_OTHERS if self.talks else ""))
        if self.talks == 0:
            return lines_out or [_LINE_BRAND_NEW]
        first_ts = _num(self._facts.get("first_met"))
        if first_ts is not None:
            date_txt, when_txt = _when_first(first_ts, now)
            lines_out.append(f"- Their first talk with Jarvis was on {date_txt} ({when_txt}). "
                             f"This is talk number {self.talks + 1}.")
        last_end = _num(self._facts.get("last_talk_end"))
        if last_end is not None:
            lines_out.append(self._last_talk_line(last_end, now))
        return lines_out

    def _last_talk_line(self, last_end, now):
        prev_char = str(self._facts.get("last_character") or "")
        this_name = self.name or self.character_id
        with_txt = f", with {prev_char}" if prev_char and prev_char != this_name else ""
        stamp_txt = datetime.fromtimestamp(last_end).strftime("%A, %d %B %Y, %I:%M %p")
        return f"- The previous talk finished {describe_gap(now - last_end)} ago{with_txt}, on {stamp_txt}."

    @staticmethod
    def _naming_paragraph(agent):
        para_parts = [
            "You have not got a name. The first time they ask what to call you (or earlier, when the "
            "moment feels right), choose one on your own: a name you truly like, natural to say in "
            "Bangla, and not one of the obvious first picks everybody would think of. Tell them you "
            "have only just picked it and why it appeals to you."
        ]
        if agent:
            para_parts.append("In the same reply, call choose_my_name with that name, silently, without mentioning the call.")
        para_parts.append("If they would rather give you a name, accept it happily and keep it in exactly the same way.")
        return "### Your name\n\n" + " ".join(para_parts)

    def prompt_section(self, *, agent, now=None):
        fact_text = "\n".join(self._fact_lines(_moment(now)))
        rules_txt = self.traits.rules
        sections = ["## Your time together", rules_txt, fact_text]
        if self.needs_name:
            sections.append(self._naming_paragraph(agent))
        return "\n\n".join(block for block in sections if block)

    def opening_cue(self, now=None):
        t_now = _moment(now)
        if self._newborn:
            return _CUE_FIRST_MOMENT
        if self.talks == 0:
            return FIRST_GREETING_CUE
        last_end = _num(self._facts.get("last_talk_end"))
        if last_end is None:
            return _CUE_AFTER_A_GAP.format(gap="a while")
        if t_now - last_end < CONTINUE_GAP_SECS:
            return _CUE_CONTINUE
        return _CUE_AFTER_A_GAP.format(gap=describe_gap(t_now - last_end))

    def unnamed_prompt(self, template):
        tpl = template
        for old_txt, new_txt in _UNNAMED_SWAPS.items():
            tpl = tpl.replace(old_txt, new_txt)
        return tpl


def for_session(characters_dir, character_id, app_name, memory_dir, home):
    # With a memory folder every character shares one tally there; without one only a
    # character with traits gets a tally, under the agent home.
    char_traits = character_traits(characters_dir, character_id)
    if memory_dir:
        dir_path = Path(memory_dir)
    elif char_traits is not None:
        dir_path = Path(home) / "life"
    else:
        return None
    return Life(dir_path, character_id, app_name=app_name, traits=char_traits)
