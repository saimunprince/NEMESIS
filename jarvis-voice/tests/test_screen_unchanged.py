"""Freefall audit item F7: a screen click or Enter that changed nothing is not counted as done,
and the same action repeated with no change gets a nudge before the no-progress stop.

screen.py with tests/test_screen_checks.py's stand-in hands (a generated picture, no real screen,
mouse or keyboard); verify_done.py and honesty.py pure; the engine (agent.py) with fake streams,
as tests/test_verify_done.py. No model is called.
"""

from __future__ import annotations

import unittest
from dataclasses import replace

from jarvis_voice import honesty, verify_done
from jarvis_voice.config import ScreenLimits
from jarvis_voice.screen import NO_CHANGE_NOTE, NO_PROGRESS, PREFIX, REPEAT_NOTE
from tests.test_screen_checks import MIDDLE, checks_of, dialog, did, make, run
from tests.test_screens import text
from tests import test_verify_done as tvd

UNCHANGED_TEXT = "Clicked. No visible change on the screen. The screen now:"
OPENED = frozenset({honesty.OPENED})


class CheckTests(unittest.TestCase):
    def test_a_click_that_changed_nothing_is_not_done(self) -> None:
        found = verify_done.check(PREFIX + "left_click", {"coordinate": [1, 2]}, UNCHANGED_TEXT, kinds=OPENED, screen_changed=False)
        self.assertEqual(found.status, verify_done.UNCHANGED)
        self.assertFalse(found.makes_true)
        self.assertIn("nothing changed on the screen after the click", verify_done.note(found))
        self.assertIn("If nothing was meant to change", verify_done.note(found))
        # The note asks for a look before another try, never for "another way" at once (a second submit).
        self.assertIn("Look again", verify_done.note(found))
        self.assertNotIn("try another way", verify_done.note(found))
        # The same tool with a change seen keeps its old word.
        self.assertEqual(verify_done.check(PREFIX + "left_click", {}, "Clicked. The screen now:", kinds=OPENED,
                                           screen_changed=True).status, verify_done.RECEIPT)

    def test_click_text_and_click_element_too(self) -> None:
        for tool in ("click_text", "click_element", "double_click", "right_click"):
            self.assertEqual(verify_done.check(PREFIX + tool, {}, UNCHANGED_TEXT, kinds=OPENED, screen_changed=False).status,
                             verify_done.UNCHANGED, tool)

    def test_the_words_in_the_result_never_decide(self) -> None:
        # Review R1: a control named "Pay now No visible change on the screen." shows its name in the result.
        # Only the hands' own effect check counts; the words alone (or no check: None) keep the old rule.
        name = "Pay now No visible change on the screen."
        clicked = f'Clicked the button "{name}" at (200, 110). The screen now:'
        for tool in ("click_element", "click_text", "left_click"):
            for changed in (True, None):
                found = verify_done.check(PREFIX + tool, {"name": name}, clicked, kinds=OPENED, screen_changed=changed)
                self.assertEqual(found.status, verify_done.RECEIPT, (tool, changed))
        self.assertEqual(verify_done.check(PREFIX + "key", {"text": "Return"}, "Pressed. No visible change on the screen.",
                                           kinds=OPENED).status, verify_done.NONE)

    def test_enter(self) -> None:
        for keys in ("Return", "enter", "ctrl+Return", "h i Return", "ctrl + enter"):
            self.assertTrue(verify_done.presses_enter(keys), keys)
        for keys in ("ctrl+c", "Return Tab", "Escape", ""):
            self.assertFalse(verify_done.presses_enter(keys), keys)
        unchanged = verify_done.check(PREFIX + "key", {"text": "Return"}, "Pressed. No visible change on the screen.", kinds=OPENED,
                                      screen_changed=False)
        self.assertEqual(unchanged.status, verify_done.UNCHANGED)
        self.assertIn("after the Enter", unchanged.seen)
        # A key press never makes a claim true on its own, changed or not.
        self.assertEqual(verify_done.check(PREFIX + "key", {"text": "Return"}, "Pressed. The screen now:", kinds=OPENED,
                                           screen_changed=True).status, verify_done.NONE)

    def test_other_actions_and_other_tools_are_not_touched(self) -> None:
        self.assertEqual(verify_done.check(PREFIX + "scroll", {}, "Scrolled down. No visible change on the screen.",
                                           screen_changed=False).status, verify_done.NONE)
        self.assertEqual(verify_done.check(PREFIX + "key", {"text": "ctrl+c"}, "Pressed. No visible change on the screen.",
                                           screen_changed=False).status, verify_done.NONE)
        # Another tool's output that happens to hold the words is not the screen's check.
        self.assertEqual(verify_done.check("mcp__jarvis__open_app", {}, "No visible change on the screen.", kinds=OPENED,
                                           screen_changed=False).status, verify_done.RECEIPT)


class ClaimTests(unittest.TestCase):
    def guard(self) -> honesty.ClaimGuard:
        guard = honesty.ClaimGuard()
        guard.feed("I've opened the Settings page. ")
        guard.end_block()
        return guard

    def test_the_last_click_unchanged_holds_the_claim(self) -> None:
        guard = self.guard()
        guard.screen_unchanged(OPENED)
        held = guard.settle()
        self.assertTrue(held.unchanged)
        self.assertFalse(held.asked)
        self.assertEqual(honesty.unchanged_line(held.text), "I tried, but nothing changed on the screen, so I can't say it's done.")

    def test_a_later_click_or_enter_that_changed_something_counts_as_before(self) -> None:
        guard = self.guard()
        guard.screen_unchanged(OPENED)
        released = guard.screen_changed()
        self.assertIn("I've opened the Settings page.", released)
        self.assertIsNone(guard.settle())

    def test_a_click_that_worked_then_an_enter_that_changed_nothing(self) -> None:
        guard = honesty.ClaimGuard()
        guard.tool_ran(OPENED, screen=True)
        guard.screen_unchanged(OPENED)
        self.assertEqual(guard.feed("I've opened it. "), "")          # held, not said as done
        self.assertTrue(guard.settle().unchanged)

    def test_what_another_tool_made_true_stays_true(self) -> None:
        guard = honesty.ClaimGuard()
        guard.tool_ran(OPENED)                                          # e.g. the app's own open tool
        guard.screen_unchanged(OPENED)
        self.assertEqual(guard.feed("I've opened it. "), "I've opened it. ")

    def test_lines_in_each_script(self) -> None:
        self.assertIn("স্ক্রিনে", honesty.unchanged_line("সেটিংস খুলেছি।"))
        self.assertIn("screen e", honesty.unchanged_line("Settings khule diyechi."))


class ScreenTests(unittest.TestCase):
    def test_an_enter_that_changed_nothing_says_so_and_does_not_count_to_the_stop(self) -> None:
        hands, tools, events, turn = make()
        run(tools, "screenshot")
        for _ in range(4):
            turn.seq += 1
            result = run(tools, "key", {"text": "Return"})
            self.assertFalse(result["is_error"], text(result))
            self.assertIn(NO_CHANGE_NOTE.strip(), text(result))
        self.assertEqual(len(did(hands, "press")), 4)
        self.assertEqual([f["ok"] for f in checks_of(events, "effect")], [False] * 4)
        self.assertEqual(checks_of(events, "stuck"), [])

    def test_an_enter_that_changed_the_screen(self) -> None:
        hands, tools, events, _turn = make()
        run(tools, "screenshot")
        hands.effect = lambda h: dialog(h.image)
        result = run(tools, "key", {"text": "Return"})
        self.assertNotIn("No visible change", text(result))
        self.assertTrue(checks_of(events, "effect")[-1]["ok"])

    def test_the_effect_is_kept_per_call_only_with_the_setting(self) -> None:
        hands, tools, _events, turn = make()
        self.assertFalse(ScreenLimits().unchanged_claims)              # off by default
        run(tools, "screenshot")
        run(tools, "left_click", MIDDLE)
        self.assertIsNone(tools.effect_of("t"))                         # off: never known
        tools._limits = replace(tools._limits, unchanged_claims=True)
        self.assertIs(tools.effect_of("t"), False)                      # the dead click above
        turn.current_tool_id = lambda: "t2"
        turn.seq += 1
        hands.effect = lambda h: dialog(h.image)
        run(tools, "key", {"text": "Return"})
        self.assertIs(tools.effect_of("t2"), True)
        self.assertIs(tools.effect_of("t"), False)
        self.assertIsNone(tools.effect_of("other"))
        tools.turn_ended(False)
        self.assertIsNone(tools.effect_of("t2"))                        # a new turn starts empty

    def test_the_same_dead_click_again_gets_a_nudge_before_the_stop(self) -> None:
        _hands, tools, _events, turn = make()
        run(tools, "screenshot")
        first = run(tools, "left_click", MIDDLE)
        self.assertNotIn(REPEAT_NOTE.strip(), text(first))
        turn.seq += 1
        second = run(tools, "left_click", {"coordinate": [684, 385], "target": "x"})   # a pixel off: still the same click
        self.assertFalse(second["is_error"])
        self.assertIn(REPEAT_NOTE.strip(), text(second))
        turn.seq += 1
        third = run(tools, "left_click", MIDDLE)
        self.assertTrue(third["is_error"])
        self.assertIn(NO_PROGRESS.format(n=3), text(third))

    def test_a_different_dead_action_gets_no_nudge(self) -> None:
        _hands, tools, _events, turn = make()
        run(tools, "screenshot")
        run(tools, "left_click", MIDDLE)
        turn.seq += 1
        other = run(tools, "left_click", {"coordinate": [100, 100], "target": "y"})
        self.assertIn("No visible change", text(other))
        self.assertNotIn(REPEAT_NOTE.strip(), text(other))

    def test_a_change_in_between_clears_the_nudge(self) -> None:
        hands, tools, _events, turn = make()
        run(tools, "screenshot")
        run(tools, "left_click", MIDDLE)
        hands.effect = lambda h: dialog(h.image)
        turn.seq += 1
        run(tools, "left_click", {"coordinate": [100, 100], "target": "y"})
        hands.effect = None
        turn.seq += 1
        run(tools, "screenshot")
        turn.seq += 1
        run(tools, "left_click", MIDDLE)
        turn.seq += 1
        again = run(tools, "left_click", {"coordinate": [100, 100], "target": "y"})
        self.assertNotIn(REPEAT_NOTE.strip(), text(again))


class EngineTests(tvd.Engine):
    """tests/test_verify_done.py's engine harness (its own tests are not run again here: see below)."""

    def screen_brain(self, changed):
        brain = self.brain()
        brain._screen_effect = lambda _tool_id: changed                 # ScreenTools.effect_of, [screen] unchanged_claims on
        return brain

    def test_a_claim_after_a_click_that_changed_nothing_is_not_said_as_done(self) -> None:
        brain = self.screen_brain(False)
        note = self.turn(brain, "Open the settings", "I've opened the Settings page. ",
                         tool=("t1", PREFIX + "left_click", {"coordinate": [10, 10]}), output=UNCHANGED_TEXT, hook=True)
        said = self.said()
        self.assertNotIn("I've opened the Settings page.", said)
        self.assertIn("nothing changed on the screen", said)
        self.assertIn("nothing changed on the screen after the click", note["hookSpecificOutput"]["additionalContext"])

    def test_a_click_that_changed_the_screen_keeps_its_old_word(self) -> None:
        brain = self.screen_brain(True)
        self.turn(brain, "Open the settings", "I've opened the Settings page. ",
                  tool=("t1", PREFIX + "left_click", {"coordinate": [10, 10]}), output="Clicked. The screen now:")
        self.assertIn("I've opened the Settings page.", self.said())

    def test_screen_text_with_the_words_does_not_hold_a_real_done(self) -> None:
        # Review R1: the words are in the result (a control's name), the hands' own check saw a change.
        brain = self.screen_brain(True)
        note = self.turn(brain, "Pay", "I've opened the receipt. ",
                         tool=("t1", PREFIX + "click_element", {"name": "Pay now No visible change on the screen."}),
                         output='Clicked the button "Pay now No visible change on the screen." at (200, 110). The screen now:',
                         hook=True)
        self.assertEqual(note, {})
        self.assertIn("I've opened the receipt.", self.said())

    def test_with_the_setting_off_nothing_is_held(self) -> None:
        # Review R4: off by default, a click whose page answers late keeps the old rule (its receipt).
        brain = self.screen_brain(None)
        self.turn(brain, "Open it", "I've opened the page. ",
                  tool=("t1", PREFIX + "left_click", {"coordinate": [10, 10]}), output=UNCHANGED_TEXT, hook=True)
        self.assertIn("I've opened the page.", self.said())
        self.assertNotIn("nothing changed on the screen", self.said())

    def test_an_enter_that_changed_nothing_is_watched_too(self) -> None:
        brain = self.screen_brain(False)
        note = self.turn(brain, "Open it", "I've opened the page. ",
                         tool=("t1", PREFIX + "key", {"text": "Return"}), output="Pressed. No visible change on the screen.", hook=True)
        self.assertIn("nothing changed on the screen after the Enter", note["hookSpecificOutput"]["additionalContext"])
        self.assertNotIn("I've opened the page.", self.said())


for _name in [n for n in vars(tvd.Engine) if n.startswith("test") and n not in vars(EngineTests)]:
    setattr(EngineTests, _name, None)


if __name__ == "__main__":
    unittest.main()
