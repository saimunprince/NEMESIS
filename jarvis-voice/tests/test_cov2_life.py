"""Time together (jarvis_voice/life.py): the tally of talks the code keeps in `.talks.json`,
a character's own traits and chosen name, and what the prompt and the opening cue say about
how long it has been.

Everything is written in a temp folder; the clock is passed in.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jarvis_voice import config, life  # noqa: E402
from jarvis_voice.life import Life, Traits  # noqa: E402

MINUTE, HOUR, DAY = 60, 3600, 86400
T0 = time.mktime((2026, 6, 10, 12, 0, 0, 0, 0, -1))  # a local noon, far from any midnight


class FolderCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.base = Path(self._tmp.name)
        self.memory = self.base / "Memory" / "u-1"
        self.characters = self.base / "characters"
        self.characters.mkdir()

    def facts(self) -> dict:
        return json.loads((self.memory / life.FACTS_FILE).read_text(encoding="utf-8"))

    def character(self, name: str, text: str) -> None:
        (self.characters / f"{name}.toml").write_text(text, encoding="utf-8")


# ── A character's traits ─────────────────────────────────────────────────────


class TraitsTest(FolderCase):
    def test_a_character_with_a_life_section(self) -> None:
        self.character("mira", 'name = "x"\n[life]\nenabled = true\nrules = """\n  Be curious.  \n"""\nnames_herself = true\nfirst_moment = true\n')
        self.assertEqual(life.character_traits(self.characters, "mira"), Traits(rules="Be curious.", names_herself=True, first_moment=True))

    def test_flags_are_on_only_when_they_are_true(self) -> None:
        self.character("plain", '[life]\nenabled = true\nnames_herself = "yes"\nfirst_moment = 1\n')
        self.assertEqual(life.character_traits(self.characters, "plain"), Traits())

    def test_ordinary_characters_have_none(self) -> None:
        self.character("no_section", 'name = "x"\n')
        self.character("off", "[life]\nenabled = false\nnames_herself = true\n")
        self.character("almost", '[life]\nenabled = "true"\n')
        self.character("not_a_table", 'life = "enabled"\n')
        self.character("broken", "[life\nenabled = true\n")
        for name in ("no_section", "off", "almost", "not_a_table", "broken", "missing"):
            self.assertIsNone(life.character_traits(self.characters, name), name)

    def test_the_id_cannot_point_outside_the_characters_folder(self) -> None:
        (self.base / "evil.toml").write_text("[life]\nenabled = true\n", encoding="utf-8")
        for bad in ("../evil", "..\\evil", "Mira", "", None, "a" * 65, "a b"):
            self.assertIsNone(life.character_traits(self.characters, bad), bad)

    def test_the_shipped_soulmate_chooses_her_own_name(self) -> None:
        traits = life.character_traits(config.CHARACTERS_DIR, "female_soulmate")
        self.assertIsNotNone(traits)
        self.assertTrue(traits.names_herself)
        self.assertTrue(traits.first_moment)
        self.assertTrue(traits.rules)


class CleanNameTest(unittest.TestCase):
    def test_good_names(self) -> None:
        cases = {
            "mira": "Mira",
            "  mira  ": "Mira",
            '"Mira."': "Mira",
            "anna-maria": "Anna-maria",
            "Mary   Jane": "Mary Jane",
            "o'neil": "O'neil",
            "কমল": "কমল",
            "Zoë": "Zoë",
            "Ana Maria Luz": "Ana Maria Luz",
        }
        for raw, name in cases.items():
            self.assertEqual(life.clean_name(raw), name, raw)

    def test_a_bangla_name_in_bengali_script_is_a_name(self) -> None:
        for raw in ("মীরা", "নীলা", "তারা", "রহিম"):
            self.assertEqual(life.clean_name(raw), raw, raw)

    def test_bad_names_are_empty(self) -> None:
        for raw in ("", None, "a", "x" * 25, "R2D2", "mira_1", "one two three four", "mira@home", "mira/../x", "<b>mira</b>", "-mira", "mi--ra", 42):
            self.assertEqual(life.clean_name(raw), "", raw)

    def test_length_limits(self) -> None:
        self.assertEqual(life.clean_name("ab"), "Ab")
        self.assertEqual(life.clean_name("a" * life.NAME_MAX), "A" + "a" * (life.NAME_MAX - 1))


class DescribeGapTest(unittest.TestCase):
    def test_gaps_in_everyday_words(self) -> None:
        cases = [
            (-5, "a minute"),
            (0, "a minute"),
            (119, "a minute"),
            (5 * MINUTE, "5 minutes"),
            (59 * MINUTE, "59 minutes"),
            (70 * MINUTE, "about an hour"),
            (3 * HOUR, "about 3 hours"),
            (21 * HOUR, "about 21 hours"),
            (30 * HOUR, "about a day"),
            (2 * DAY, "2 days"),
            (13 * DAY, "13 days"),
            (14 * DAY, "2 weeks"),
            (50 * DAY, "7 weeks"),
            (56 * DAY, "2 months"),
            (200 * DAY, "7 months"),
        ]
        for seconds, words in cases:
            self.assertEqual(life.describe_gap(seconds), words, seconds)

    def test_longer_is_never_described_as_shorter_unit(self) -> None:
        units = ["minute", "hour", "day", "week", "month"]
        seen = 0
        for seconds in (30, 10 * MINUTE, 5 * HOUR, 3 * DAY, 20 * DAY, 90 * DAY):
            rank = max(index for index, unit in enumerate(units) if unit in life.describe_gap(seconds))
            self.assertGreaterEqual(rank, seen)
            seen = rank


# ── The tally ────────────────────────────────────────────────────────────────


class TallyTest(FolderCase):
    def test_nothing_yet(self) -> None:
        mine = Life(self.memory, "jarvis", app_name="Jarvis")
        self.assertEqual(mine.talks, 0)
        self.assertTrue(mine.first_meeting)
        self.assertTrue(mine.first_with_me)
        self.assertEqual(mine.facts_path, self.memory / ".talks.json")
        # Reading does not create anything.
        self.assertFalse(self.memory.exists())

    def test_a_talk_is_counted_and_the_next_session_sees_it(self) -> None:
        Life(self.memory, "jarvis", app_name="Jarvis").record_talk(T0, T0 + 90)
        facts = self.facts()
        self.assertEqual((facts["talks"], facts["first_met"], facts["last_talk_end"], facts["minutes"], facts["last_character"]), (1, round(T0), round(T0 + 90), 1.5, "Jarvis"))
        self.assertEqual(facts["characters"]["jarvis"]["talks"], 1)
        # Only the tally is in the folder: no half-written files.
        self.assertEqual(os.listdir(self.memory), [".talks.json"])

        later = Life(self.memory, "jarvis", app_name="Jarvis")
        self.assertEqual(later.talks, 1)
        self.assertFalse(later.first_meeting)
        self.assertFalse(later.first_with_me)
        later.record_talk(T0 + DAY, T0 + DAY + 10 * MINUTE)
        facts = self.facts()
        self.assertEqual((facts["talks"], facts["minutes"]), (2, 11.5))
        # The first meeting stays the first.
        self.assertEqual(facts["first_met"], round(T0))
        self.assertEqual(facts["last_talk_end"], round(T0 + DAY + 10 * MINUTE))
        self.assertEqual(os.listdir(self.memory), [".talks.json"])

    def test_each_character_has_its_own_count_in_one_shared_tally(self) -> None:
        Life(self.memory, "jarvis", app_name="Jarvis").record_talk(T0, T0 + 60)
        Life(self.memory, "jarvis", app_name="Jarvis").record_talk(T0 + HOUR, T0 + HOUR + 60)
        other = Life(self.memory, "teacher", app_name="Shikkhok")
        self.assertEqual(other.talks, 2)
        self.assertFalse(other.first_meeting)
        self.assertTrue(other.first_with_me)
        other.record_talk(T0 + DAY, T0 + DAY + 60)
        facts = self.facts()
        self.assertEqual(facts["talks"], 3)
        self.assertEqual({name: record["talks"] for name, record in facts["characters"].items()}, {"jarvis": 2, "teacher": 1})
        self.assertEqual(facts["last_character"], "Shikkhok")
        self.assertEqual(facts["characters"]["teacher"]["first_met"], round(T0 + DAY))

    def test_a_character_without_a_name_is_recorded_by_its_id(self) -> None:
        Life(self.memory, "teacher").record_talk(T0, T0 + 60)
        self.assertEqual(self.facts()["last_character"], "teacher")

    def test_a_clock_that_ran_backwards_adds_no_negative_minutes(self) -> None:
        Life(self.memory, "jarvis").record_talk(T0 + 500, T0)
        self.assertEqual(self.facts()["minutes"], 0.0)

    def test_a_damaged_tally_starts_fresh(self) -> None:
        self.memory.mkdir(parents=True)
        for junk in ("{not json", "[1, 2, 3]", '"text"', ""):
            (self.memory / life.FACTS_FILE).write_text(junk, encoding="utf-8")
            mine = Life(self.memory, "jarvis")
            self.assertEqual(mine.talks, 0, junk)
            self.assertTrue(mine.first_meeting)
        mine.record_talk(T0, T0 + 60)
        self.assertEqual(self.facts()["talks"], 1)

    def test_odd_shapes_inside_the_tally_are_tolerated(self) -> None:
        self.memory.mkdir(parents=True)
        (self.memory / life.FACTS_FILE).write_text(json.dumps({"talks": 4, "characters": ["jarvis"]}), encoding="utf-8")
        mine = Life(self.memory, "jarvis")
        self.assertEqual(mine.talks, 4)
        self.assertTrue(mine.first_with_me)
        mine.record_talk(T0, T0 + 60)
        self.assertEqual(self.facts()["characters"], {"jarvis": {"first_met": round(T0), "talks": 1, "last_talk_end": round(T0 + 60)}})

        (self.memory / life.FACTS_FILE).write_text(json.dumps({"talks": 4, "characters": {"jarvis": "x"}}), encoding="utf-8")
        mine = Life(self.memory, "jarvis")
        self.assertTrue(mine.first_with_me)
        mine.record_talk(T0, T0 + 60)
        self.assertEqual(self.facts()["characters"]["jarvis"]["talks"], 1)

    def test_a_tally_that_cannot_be_written_does_not_break_the_talk(self) -> None:
        blocker = self.base / "a-file"
        blocker.write_text("x", encoding="utf-8")
        mine = Life(blocker / "u-1", "jarvis")  # the folder cannot be created under a file
        mine.record_talk(T0, T0 + 60)  # must not raise
        self.assertEqual(blocker.read_text(encoding="utf-8"), "x")


# ── A name of her own ────────────────────────────────────────────────────────


class NameTest(FolderCase):
    HERSELF = Traits(names_herself=True, first_moment=True)

    def test_an_ordinary_character_uses_the_name_the_app_sent(self) -> None:
        mine = Life(self.memory, "jarvis", app_name="  Jarvis ")
        self.assertEqual(mine.name, "Jarvis")
        self.assertFalse(mine.needs_name)
        self.assertFalse(mine.name_from_facts)
        self.assertFalse(Life(self.memory, "jarvis").needs_name)

    def test_she_has_no_name_until_she_chooses_one(self) -> None:
        mine = Life(self.memory, "soulmate", app_name="Jarvis", traits=self.HERSELF)
        self.assertEqual(mine.name, "")  # "Jarvis" is the app's name, not hers
        self.assertTrue(mine.needs_name)

        self.assertEqual(mine.set_name("R2-D2"), "")
        self.assertEqual(mine.set_name(""), "")
        self.assertTrue(mine.needs_name)
        self.assertFalse((self.memory / life.FACTS_FILE).exists())

        before = time.time()
        self.assertEqual(mine.set_name(' "nila." '), "Nila")
        self.assertEqual(mine.name, "Nila")
        self.assertFalse(mine.needs_name)
        record = self.facts()["characters"]["soulmate"]
        self.assertEqual(record["name"], "Nila")
        self.assertGreaterEqual(record["named_at"], round(before) - 1)

    def test_her_name_comes_back_when_the_app_has_lost_it(self) -> None:
        Life(self.memory, "soulmate", traits=self.HERSELF).set_name("Nila")
        for app_name in ("", "Jarvis", "jarvis", "12345"):
            again = Life(self.memory, "soulmate", app_name=app_name, traits=self.HERSELF)
            self.assertEqual(again.name, "Nila", app_name)
            self.assertTrue(again.name_from_facts, app_name)
            self.assertFalse(again.needs_name)

    def test_a_name_the_user_gave_in_the_app_wins_and_is_kept(self) -> None:
        Life(self.memory, "soulmate", traits=self.HERSELF).set_name("Nila")
        renamed = Life(self.memory, "soulmate", app_name="tara", traits=self.HERSELF)
        self.assertEqual(renamed.name, "Tara")
        self.assertFalse(renamed.name_from_facts)
        renamed.record_talk(T0, T0 + 60)
        facts = self.facts()
        self.assertEqual(facts["characters"]["soulmate"]["name"], "Tara")
        self.assertEqual(facts["last_character"], "Tara")

    def test_another_characters_name_is_not_hers(self) -> None:
        Life(self.memory, "soulmate", traits=self.HERSELF).set_name("Nila")
        self.assertTrue(Life(self.memory, "soulmate2", traits=self.HERSELF).needs_name)
        # An ordinary character never takes a name from the tally.
        self.assertEqual(Life(self.memory, "soulmate").name, "")

    def test_choosing_a_name_keeps_what_another_session_wrote_meanwhile(self) -> None:
        mine = Life(self.memory, "soulmate", traits=self.HERSELF)
        Life(self.memory, "jarvis", app_name="Jarvis").record_talk(T0, T0 + 60)
        mine.set_name("Nila")
        facts = self.facts()
        self.assertEqual(facts["talks"], 1)
        self.assertEqual(facts["characters"]["jarvis"]["talks"], 1)
        self.assertEqual(facts["characters"]["soulmate"]["name"], "Nila")
        self.assertEqual(mine.talks, 1)


# ── What the prompt says ─────────────────────────────────────────────────────


class PromptTest(FolderCase):
    HERSELF = Traits(rules="You are warm and curious.", names_herself=True, first_moment=True)

    def test_the_first_talk_ever(self) -> None:
        section = Life(self.memory, "jarvis", app_name="Jarvis").prompt_section(agent=True, now=T0)
        self.assertTrue(section.startswith("## Your time together"))
        self.assertIn("first time", section)
        self.assertNotIn("talk number", section)
        self.assertNotIn("### Your name", section)

    def test_later_talks_state_the_real_numbers(self) -> None:
        first = Life(self.memory, "jarvis", app_name="Jarvis")
        first.record_talk(T0, T0 + 60)
        Life(self.memory, "jarvis", app_name="Jarvis").record_talk(T0 + DAY, T0 + DAY + 60)
        now = T0 + 3 * DAY + 60
        section = Life(self.memory, "jarvis", app_name="Jarvis").prompt_section(agent=True, now=now)
        self.assertIn("talk number 3", section)
        self.assertIn("3 days ago", section)  # first met, in calendar days
        self.assertIn(life.describe_gap(2 * DAY), section)  # since the last talk ended
        self.assertNotIn("first time", section)
        # The last talk was with this same character: no "with ...".
        self.assertNotIn("with Jarvis —", section)

    def test_first_met_today_and_yesterday(self) -> None:
        Life(self.memory, "jarvis").record_talk(T0, T0 + 60)
        self.assertIn("(today)", Life(self.memory, "jarvis").prompt_section(agent=False, now=T0 + HOUR))
        self.assertIn("(yesterday)", Life(self.memory, "jarvis").prompt_section(agent=False, now=T0 + DAY))

    def test_it_says_who_the_last_talk_was_with_when_it_was_someone_else(self) -> None:
        Life(self.memory, "teacher", app_name="Shikkhok").record_talk(T0, T0 + 60)
        section = Life(self.memory, "jarvis", app_name="Jarvis").prompt_section(agent=True, now=T0 + HOUR)
        self.assertIn("with Shikkhok", section)
        same = Life(self.memory, "teacher", app_name="Shikkhok").prompt_section(agent=True, now=T0 + HOUR)
        self.assertNotIn("with Shikkhok", same)

    def test_her_rules_and_her_first_moment(self) -> None:
        Life(self.memory, "jarvis", app_name="Jarvis").record_talk(T0, T0 + 60)
        mine = Life(self.memory, "soulmate", traits=self.HERSELF)
        section = mine.prompt_section(agent=True, now=T0 + HOUR)
        self.assertIn("You are warm and curious.", section)
        self.assertIn("beginning of your life", section)
        # The user is not new to Jarvis, only to her; the real history is still stated.
        self.assertIn("other characters", section)
        self.assertIn("talk number 2", section)

        alone = Life(self.base / "Memory" / "u-2", "soulmate", traits=self.HERSELF).prompt_section(agent=True, now=T0)
        self.assertIn("beginning of your life", alone)
        self.assertNotIn("other characters", alone)
        self.assertNotIn("talk number", alone)

        mine.record_talk(T0 + HOUR, T0 + HOUR + 60)
        after = Life(self.memory, "soulmate", traits=self.HERSELF).prompt_section(agent=True, now=T0 + DAY)
        self.assertNotIn("beginning of your life", after)

    def test_the_name_part_is_there_only_while_she_has_no_name(self) -> None:
        mine = Life(self.memory, "soulmate", traits=self.HERSELF)
        with_tools = mine.prompt_section(agent=True, now=T0)
        self.assertIn("### Your name", with_tools)
        self.assertIn("choose_my_name", with_tools)
        # A brain without tools is not told to call one.
        without_tools = mine.prompt_section(agent=False, now=T0)
        self.assertIn("### Your name", without_tools)
        self.assertNotIn("choose_my_name", without_tools)
        mine.set_name("Nila")
        self.assertNotIn("### Your name", mine.prompt_section(agent=True, now=T0))
        self.assertNotIn("### Your name", Life(self.memory, "jarvis", app_name="Jarvis").prompt_section(agent=True, now=T0))

    def test_now_defaults_to_the_real_clock(self) -> None:
        Life(self.memory, "jarvis").record_talk(time.time() - 3 * DAY, time.time() - 3 * DAY + 60)
        self.assertIn(life.describe_gap(3 * DAY - 60), Life(self.memory, "jarvis").prompt_section(agent=True))

    def test_unnamed_prompt_takes_the_name_out_of_the_real_template(self) -> None:
        template = config.PROMPT_FILE.read_text(encoding="utf-8")
        named = (
            "and you are {{NAME}}: a voice they talk to",
            'Should they ask your name, what to call you, or who you are, the answer is "{{NAME}}" and only ever "{{NAME}}"',
            "you are virtual — {{NAME}}, a virtual presence",
            "you simply answer as {{NAME}} and move on",
        )
        for sentence in named:
            self.assertIn(sentence, template)
        unnamed = Life(self.memory, "soulmate", traits=self.HERSELF).unnamed_prompt(template)
        for sentence in named:
            self.assertNotIn(sentence, unnamed)
        self.assertEqual(unnamed.count("{{NAME}}"), template.count("{{NAME}}") - 5)
        # Text without those lines is left as it is.
        self.assertEqual(Life(self.memory, "soulmate").unnamed_prompt("Nothing about names here."), "Nothing about names here.")


# ── The opening cue ──────────────────────────────────────────────────────────


class OpeningCueTest(FolderCase):
    HERSELF = Traits(names_herself=True, first_moment=True)

    def test_the_first_talk_uses_the_plain_greeting_cue(self) -> None:
        cue = Life(self.memory, "jarvis").opening_cue(now=T0)
        self.assertEqual(cue, life.FIRST_GREETING_CUE)
        self.assertEqual(cue, config.GREETING_CUE)

    def test_minutes_later_is_not_days_later(self) -> None:
        Life(self.memory, "jarvis").record_talk(T0, T0 + 60)
        last = T0 + 60
        soon = Life(self.memory, "jarvis").opening_cue(now=last + life.CONTINUE_GAP_SECS - 1)
        just_over = Life(self.memory, "jarvis").opening_cue(now=last + life.CONTINUE_GAP_SECS)
        days = Life(self.memory, "jarvis").opening_cue(now=last + 4 * DAY)
        self.assertNotEqual(soon, just_over)
        self.assertNotIn(life.describe_gap(life.CONTINUE_GAP_SECS - 1), soon)
        self.assertIn(life.describe_gap(life.CONTINUE_GAP_SECS), just_over)
        self.assertIn("4 days", days)
        self.assertNotIn(life.FIRST_GREETING_CUE, (soon, just_over, days))

    def test_a_tally_without_an_end_time_still_gives_a_cue(self) -> None:
        self.memory.mkdir(parents=True)
        (self.memory / life.FACTS_FILE).write_text(json.dumps({"talks": 2}), encoding="utf-8")
        cue = Life(self.memory, "jarvis").opening_cue(now=T0)
        self.assertTrue(config.is_opening_cue(cue))
        self.assertNotEqual(cue, life.FIRST_GREETING_CUE)

    def test_her_first_talk_is_her_first_moment_even_if_the_user_knows_jarvis(self) -> None:
        Life(self.memory, "jarvis").record_talk(T0, T0 + 60)
        mine = Life(self.memory, "soulmate", traits=self.HERSELF)
        first = mine.opening_cue(now=T0 + HOUR)
        self.assertNotEqual(first, life.FIRST_GREETING_CUE)
        self.assertIn("first moment of your life", first)
        mine.record_talk(T0 + HOUR, T0 + HOUR + 60)
        again = Life(self.memory, "soulmate", traits=self.HERSELF).opening_cue(now=T0 + 2 * DAY)
        self.assertNotIn("first moment of your life", again)

    def test_every_cue_is_recognised_as_a_cue_not_as_the_user_speaking(self) -> None:
        cues = [Life(self.memory, "jarvis").opening_cue(), Life(self.memory, "soulmate", traits=self.HERSELF).opening_cue(now=T0)]
        Life(self.memory, "jarvis").record_talk(T0, T0 + 60)
        cues += [Life(self.memory, "jarvis").opening_cue(now=T0 + 120), Life(self.memory, "jarvis").opening_cue(now=T0 + 9 * DAY), Life(self.memory, "jarvis").opening_cue()]
        self.assertEqual(len(set(cues)), 5)
        for cue in cues:
            self.assertTrue(config.is_opening_cue(cue), cue)


# ── Which sessions get a Life ────────────────────────────────────────────────


class ForSessionTest(FolderCase):
    def setUp(self) -> None:
        super().setUp()
        self.character("soulmate", "[life]\nenabled = true\nnames_herself = true\n")
        self.character("jarvis", 'name = "Jarvis"\n')
        self.home = str(self.base / "home")

    def test_with_memory_every_character_shares_the_memory_folder(self) -> None:
        for character in ("jarvis", "soulmate", "unknown"):
            mine = life.for_session(self.characters, character, "Jarvis", str(self.memory), self.home)
            self.assertIsNotNone(mine, character)
            self.assertEqual(mine.folder, self.memory)
            self.assertEqual(mine.character_id, character)
        self.assertTrue(life.for_session(self.characters, "soulmate", "", str(self.memory), self.home).needs_name)
        self.assertFalse(life.for_session(self.characters, "jarvis", "Jarvis", str(self.memory), self.home).needs_name)

    def test_without_memory_only_a_character_with_traits_gets_one_in_the_engine_home(self) -> None:
        self.assertIsNone(life.for_session(self.characters, "jarvis", "Jarvis", "", self.home))
        self.assertIsNone(life.for_session(self.characters, "unknown", "Jarvis", "", self.home))
        mine = life.for_session(self.characters, "soulmate", "", "", self.home)
        self.assertIsNotNone(mine)
        self.assertEqual(mine.folder, Path(self.home) / "life")
        mine.set_name("Nila")
        self.assertEqual(life.for_session(self.characters, "soulmate", "", "", self.home).name, "Nila")
        self.assertFalse(self.memory.exists())


if __name__ == "__main__":
    unittest.main()
