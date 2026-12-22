"""Intelligence plan I5: a screen click whose target looks like Pay, Send, Delete or Uninstall asks first.

The pure rules (risky_click.py), then screen.py with stand-in hands over a generated picture
(tests/test_screen_checks.py): no real screen, mouse, keyboard, window or approval banner.
"""

from __future__ import annotations

import unittest

from jarvis_voice import action_checks as ac
from jarvis_voice import risky_click as rc
from jarvis_voice import uia
from jarvis_voice import config
from jarvis_voice.config import ScreenLimits
from jarvis_voice.screen import ScreenTools
from tests.test_eyes import FakeFinder, el
from tests.test_screen_checks import CheckedHands, Turn, did, run
from tests.test_screens import text

# The middle of the 1366x768 picture is (960, 540) on the 1920x1080 screen.
MIDDLE = {"coordinate": [683, 384], "target": "the Next button"}
HERE = (900, 520, 1020, 560)        # a control that holds that point
AROUND = (700, 400, 1300, 700)      # a pane around it


class Approvals:
    def __init__(self, answer: bool = True, during=None) -> None:
        self.answer = answer
        self.asked: list[str] = []
        self.during = during

    async def ask(self, summary: str, **_kw) -> bool:
        self.asked.append(summary)
        if self.during is not None:
            self.during()
        return self.answer


def make(mode="ask", finder=None, answer=True, during=None):
    hands = CheckedHands()
    approvals = Approvals(answer, during)
    events: list[tuple[str, dict]] = []
    tools = ScreenTools(
        aim="claude", hands=hands,
        limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, risky_clicks=mode),
        emit=lambda event, **fields: events.append((event, fields)), finder=finder or FakeFinder(), approvals=approvals,
    )
    tools.bind(Turn())
    return hands, tools, approvals


class OtherWindow(FakeFinder):
    """The click lands on a window that is not the one in front: `reachable` says no, `snapshot_at` reads that window."""

    def __init__(self, front, front_title, other, other_title):
        super().__init__(front, title=front_title, reachable=False)
        self.other = uia.Snapshot(window_title=other_title, window_exe="other.exe", window=9, elements=list(other))
        self.asked_at: list[tuple[int, int]] = []

    def snapshot_at(self, x, y):
        self.asked_at.append((x, y))
        return self.other


class Words(unittest.TestCase):
    def test_commit_words_are_risky(self) -> None:
        for name in ("Pay now", "Buy", "Send", "Delete", "Remove device", "Uninstall", "Format disk", "Format C:",
                     "Transfer", "Confirm purchase", "Empty Recycle Bin", "Place order", "&Delete"):
            self.assertTrue(rc.risky(name), name)

    def test_bangla_commit_words_are_risky(self) -> None:
        for name in ("মুছুন", "কিনুন", "পাঠান", "আনইনস্টল", "পেমেন্ট করুন", "ফরম্যাট"):
            self.assertTrue(rc.risky(name), name.encode("unicode_escape"))

    def test_everyday_controls_are_not(self) -> None:
        for name in ("Save", "Open", "Next", "Format", "Format painter", "Search", "File", "Cancel", "Close", "বন্ধ", ""):
            self.assertFalse(rc.risky(name), name.encode("unicode_escape"))

    def test_bare_confirmations(self) -> None:
        for name in ("OK", "Yes", "&Yes", "Continue", "Confirm", "Start", "হ্যাঁ", "ঠিক আছে"):
            self.assertTrue(rc.confirms(name), name.encode("unicode_escape"))
        for name in ("Cancel", "No", "Save", "Okra", "Nextcloud", "Gopher", ""):
            self.assertFalse(rc.confirms(name), name)

    def test_wordy_confirmations_count_too(self) -> None:
        # Review of I5: a confirmation is often a short sentence, not one word.
        for name in ("Yes, I'm sure", "Yes, continue", "I understand", "OK, got it", "Complete", "Confirm and continue",
                     "Continue anyway", "Yes to all", "I agree", "Finish", "Proceed to next step"):
            self.assertTrue(rc.confirms(name), name)
        # A way out is never a confirmation, and neither is a long sentence that only starts like one.
        for name in ("Go back", "No, cancel", "Continue later", "Yes or no", "Not now", "Next time, maybe do not ask me about this again please"):
            self.assertFalse(rc.confirms(name), name)

    def test_a_control_type_is_not_a_name(self) -> None:
        for name in ("Button", "button", "Image", "Icon", "Hyperlink", "Pane", "Group", "Custom", "Button 3", "→", "1", "...", ""):
            self.assertTrue(rc.nameless(name), name.encode("unicode_escape"))
        for name in ("Save", "Card number", "Buttons and switches", "Image size", "বন্ধ"):
            self.assertFalse(rc.nameless(name), name.encode("unicode_escape"))

    def test_more_words_a_desktop_app_uses(self) -> None:
        for name in ("Empty Trash", "Empty Bin", "Move to Recycle Bin", "Move to Trash", "Clear all data", "Clear data", "Erase all",
                     "Withdraw", "Wire money", "Wire transfer"):
            self.assertTrue(rc.risky(name), name)
        # Left out on purpose (said in the report): too common as harmless controls.
        for name in ("Trash", "Reset", "Sign out", "Clear", "Withdrawn items"):
            self.assertFalse(rc.risky(name), name)

    def test_mode_is_off_unless_log_or_ask(self) -> None:
        self.assertEqual([rc.mode(v) for v in ("ask", " LOG ", "off", "", None, "on", True, 1)],
                         ["ask", "log", "off", "off", "off", "off", "off", "off"])


class NamesAt(unittest.TestCase):
    def test_smallest_control_first_and_only_those_holding_the_point(self) -> None:
        snap = uia.Snapshot(window_title="w", elements=[
            el("Checkout", role="Pane", rect=AROUND), el("Pay now", rect=HERE), el("Cancel", rect=(100, 100, 200, 140)),
            el("", rect=(950, 530, 970, 550))])
        self.assertEqual(rc.names_at(snap, (960, 540)), ["Pay now", "Checkout"])
        self.assertEqual(rc.names_at(snap, (10, 10)), [])
        self.assertEqual(rc.names_at(None, (960, 540)), [])
        self.assertEqual(rc.names_at(snap, None), [])
        self.assertEqual(rc.names_at(snap, (960, 540), limit=1), ["Pay now"])


class Assess(unittest.TestCase):
    def test_the_controls_own_name_decides(self) -> None:
        risk = rc.assess(names=["Delete account"], said=["the safe Next button"], window_title="Settings")
        self.assertEqual((risk.why, risk.text, risk.window), (rc.NAME, "Delete account", "Settings"))

    def test_a_safe_name_and_safe_words_ask_nothing(self) -> None:
        self.assertIsNone(rc.assess(names=["Save"], said=["Save"], window_title="Notepad"))

    def test_the_brains_words_can_add_a_question(self) -> None:
        risk = rc.assess(names=["Button"], said=["the Pay button"], window_title="Shop")
        self.assertEqual(risk.why, rc.SAID)

    def test_words_read_at_the_place_count_as_its_name(self) -> None:
        self.assertEqual(rc.assess(names=[], read=["Buy now"]).why, rc.NAME)

    def test_unnamed_target_in_a_risky_window_asks(self) -> None:
        risk = rc.assess(names=[], said=["x"], window_title="Confirm payment")
        self.assertEqual(risk.why, rc.WINDOW)

    def test_read_or_said_words_do_not_hide_an_unnamed_target(self) -> None:
        """Words that come with the call cannot stand in for the control's own name."""
        risk = rc.assess(names=[], read=["Help"], said=["the harmless Help link"], window_title="Delete 14 files?")
        self.assertEqual(risk.why, rc.WINDOW)

    def test_a_bare_confirmation_in_a_risky_window_asks_and_elsewhere_does_not(self) -> None:
        self.assertEqual(rc.assess(names=["Yes"], window_title="Delete File").why, rc.WINDOW)
        self.assertIsNone(rc.assess(names=["Yes"], window_title="Save changes?"))

    def test_a_named_harmless_control_in_a_risky_window_does_not_ask(self) -> None:
        self.assertIsNone(rc.assess(names=["Cancel"], window_title="Delete File"))
        for name in ("Card number", "Help", "Go back", "No, keep it", "Close"):
            self.assertIsNone(rc.assess(names=[name], window_title="Payment"), name)

    def test_a_meaningless_or_wordy_name_in_a_risky_window_asks(self) -> None:
        # Review of I5: 'Button' in "Payment", 'Complete' in "Payment", "Yes, I'm sure" in "Delete account".
        for name, title in (("Button", "Payment"), ("Complete", "Payment"), ("Yes, I'm sure", "Delete account"),
                            ("Image", "Uninstall App"), ("I understand", "Delete account"), ("Yes, continue", "Confirm payment"),
                            ("→", "Checkout")):
            risk = rc.assess(names=[name, "Some pane"], window_title=title)
            self.assertIsNotNone(risk, f"{name} in {title}")
            self.assertEqual(risk.why, rc.WINDOW)
        for name in ("Button", "Complete", "Yes, I'm sure"):
            self.assertIsNone(rc.assess(names=[name], window_title="Notepad"), name)

    def test_the_question_is_one_cut_line(self) -> None:
        risk = rc.assess(names=['Delete\n"everything"   now ' + "x" * 200], window_title="A\nB")
        question = risk.question()
        self.assertNotIn("\n", question)
        self.assertLess(len(question), 320)
        self.assertIn("read off the screen", question)
        self.assertIn("could not be named", rc.assess(names=[], window_title="Uninstall App").question())


class Clicks(unittest.TestCase):
    def pay(self, title="Shop"):
        return FakeFinder([el("Checkout", role="Pane", rect=AROUND), el("Pay now", rect=HERE)], title=title)

    def test_off_by_default_nothing_is_asked_or_read(self) -> None:
        self.assertEqual(ScreenLimits().risky_clicks, "off")
        finder = self.pay()
        hands, tools, approvals = make("off", finder)
        run(tools, "screenshot")
        result = run(tools, "left_click", MIDDLE)
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(len(did(hands, "click")), 1)
        self.assertEqual(approvals.asked, [])
        self.assertEqual(finder.reads, 0)

    def test_log_only_runs_the_click_without_a_question(self) -> None:
        hands, tools, approvals = make("log", self.pay())
        run(tools, "screenshot")
        with _loguru() as lines:
            result = run(tools, "left_click", MIDDLE)
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(len(did(hands, "click")), 1)
        self.assertEqual(approvals.asked, [])
        self.assertTrue(any("log-only" in line for line in lines))
        self.assertFalse(any("Pay now" in line for line in lines), "screen text stays out of the log")

    def test_ask_and_approved_clicks(self) -> None:
        hands, tools, approvals = make("ask", self.pay())
        run(tools, "screenshot")
        result = run(tools, "left_click", MIDDLE)
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(len(did(hands, "click")), 1)
        self.assertEqual(len(approvals.asked), 1)
        self.assertIn('Click "Pay now" in the window "Shop"?', approvals.asked[0])

    def test_the_name_under_the_click_beats_what_the_brain_was_told(self) -> None:
        """The brain says "the Next button" (a page told it so); UI Automation says Pay now."""
        hands, tools, approvals = make("ask", self.pay(), answer=False)
        run(tools, "screenshot")
        result = run(tools, "left_click", MIDDLE)
        self.assertTrue(result["is_error"])
        self.assertIn("declined this click", text(result))
        self.assertEqual(did(hands, "click"), [])
        self.assertIn("Pay now", approvals.asked[0])

    def test_a_harmless_click_is_not_asked(self) -> None:
        hands, tools, approvals = make("ask", FakeFinder([el("Save", rect=HERE)]))
        run(tools, "screenshot")
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual(approvals.asked, [])
        self.assertEqual(len(did(hands, "click")), 1)

    def test_other_click_kinds_ask_too(self) -> None:
        for name in ("double_click", "right_click"):
            hands, tools, approvals = make("ask", self.pay(), answer=False)
            run(tools, "screenshot")
            self.assertTrue(run(tools, name, MIDDLE)["is_error"], name)
            self.assertEqual(len(approvals.asked), 1, name)
            self.assertEqual(did(hands, "click"), [], name)

    def test_the_brains_own_words_ask(self) -> None:
        hands, tools, approvals = make("ask", FakeFinder([el("Button", rect=HERE)]), answer=False)
        run(tools, "screenshot")
        result = run(tools, "left_click", {"coordinate": [683, 384], "target": "Delete all"})
        self.assertTrue(result["is_error"])
        self.assertIn("What the assistant called it", approvals.asked[0])

    def test_unnamed_target_in_a_payment_window_asks(self) -> None:
        hands, tools, approvals = make("ask", FakeFinder([], title="Confirm payment - Bank"), answer=False)
        run(tools, "screenshot")
        self.assertTrue(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertIn("could not be named", approvals.asked[0])
        self.assertEqual(did(hands, "click"), [])

    def test_unnamed_target_in_an_ordinary_window_does_not(self) -> None:
        hands, tools, approvals = make("ask", FakeFinder([], title="Untitled - Paint"))
        run(tools, "screenshot")
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual(approvals.asked, [])

    def test_yes_in_a_delete_dialog_asks(self) -> None:
        hands, tools, approvals = make("ask", FakeFinder([el("Yes", rect=HERE)], title="Delete File"), answer=False)
        run(tools, "screenshot")
        self.assertTrue(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual(len(approvals.asked), 1)

    def test_generic_and_wordy_names_in_a_risky_window_ask(self) -> None:
        for name, title in (("Button", "Payment"), ("Complete", "Payment"), ("Yes, I'm sure", "Delete account")):
            hands, tools, approvals = make("ask", FakeFinder([el(name, rect=HERE)], title=title), answer=False)
            run(tools, "screenshot")
            self.assertTrue(run(tools, "left_click", MIDDLE)["is_error"], name)
            self.assertEqual(len(approvals.asked), 1, name)
            self.assertEqual(did(hands, "click"), [], name)

    # ── review of I5: a click on a window that is not the one in front ──

    def test_a_button_in_another_window_is_read_from_that_window(self) -> None:
        finder = OtherWindow(front=[el("Editor", role="Edit", rect=(100, 100, 200, 140))], front_title="Notes",
                             other=[el("Delete", rect=HERE)], other_title="Files")
        hands, tools, approvals = make("ask", finder, answer=False)
        run(tools, "screenshot")
        self.assertTrue(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual(len(approvals.asked), 1)
        self.assertIn("Delete", approvals.asked[0])
        self.assertIn("Files", approvals.asked[0])
        self.assertEqual(did(hands, "click"), [])
        self.assertEqual(finder.asked_at, [(960, 540)] * 1)

    def test_the_front_windows_controls_do_not_name_a_click_on_another_window(self) -> None:
        # A front window control lies under the point, but another window covers it there: its name is not the target's.
        finder = OtherWindow(front=[el("Pay now", rect=HERE)], front_title="Shop", other=[el("Open", rect=HERE)], other_title="Files")
        hands, tools, approvals = make("ask", finder)
        run(tools, "screenshot")
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual(approvals.asked, [])
        self.assertEqual(len(did(hands, "click")), 1)

    def test_another_windows_title_is_the_one_that_counts(self) -> None:
        # Nothing can be named there: the title of the window clicked on decides, not the title of the one in front.
        hands, tools, approvals = make("ask", OtherWindow(front=[], front_title="Notes", other=[], other_title="Confirm payment"),
                                       answer=False)
        run(tools, "screenshot")
        self.assertTrue(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertIn("Confirm payment", approvals.asked[0])
        hands, tools, approvals = make("ask", OtherWindow(front=[], front_title="Confirm payment", other=[], other_title="Notes"))
        run(tools, "screenshot")
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual(approvals.asked, [])

    def test_another_window_that_cannot_be_read_is_an_unnamed_target(self) -> None:
        for other in (None, uia.Snapshot(error=uia.PRIVATE, window_title="Bank", window=9)):
            finder = OtherWindow(front=[el("Pay now", rect=HERE)], front_title="Payment", other=[], other_title="x")
            finder.other = other
            hands, tools, approvals = make("ask", finder)
            run(tools, "screenshot")
            run(tools, "left_click", {"coordinate": [683, 384], "target": "the icon"})
            self.assertEqual(approvals.asked, [], "neither the front window's names nor its title are the target's")
            hands, tools, approvals = make("ask", finder, answer=False)
            run(tools, "screenshot")
            self.assertTrue(run(tools, "left_click", {"coordinate": [683, 384], "target": "the Delete button"})["is_error"])
            self.assertEqual(len(approvals.asked), 1)   # the brain's own words still ask

    def test_off_reads_no_other_window(self) -> None:
        finder = OtherWindow(front=[], front_title="Notes", other=[el("Delete", rect=HERE)], other_title="Files")
        hands, tools, approvals = make("off", finder)
        run(tools, "screenshot")
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual((approvals.asked, finder.asked_at, finder.reads), ([], [], 0))

        class Broken(FakeFinder):
            def snapshot(self):
                raise OSError("no UI Automation")

        hands, tools, approvals = make("ask", Broken(), answer=False)
        run(tools, "screenshot")
        result = run(tools, "left_click", {"coordinate": [683, 384], "target": "Send"})
        self.assertTrue(result["is_error"])            # the brain's own word still asks
        self.assertEqual(len(approvals.asked), 1)

    def test_target_that_changed_while_asking_is_not_clicked(self) -> None:
        finder = self.pay()

        def swap():
            finder.snap = uia.Snapshot(window_title="Shop", window=7, elements=[el("Delete account", rect=HERE)])

        hands, tools, approvals = make("ask", finder, during=swap)
        run(tools, "screenshot")
        result = run(tools, "left_click", MIDDLE)
        self.assertTrue(result["is_error"])
        self.assertIn("changed while they were deciding", text(result))
        self.assertEqual(did(hands, "click"), [])

    def test_words_the_resolver_read_there_ask(self) -> None:
        """click_text's OCR path passes `found`: the words read at the place."""
        hands, tools, approvals = make("ask", FakeFinder([]), answer=False)
        run(tools, "screenshot")
        result = run(tools, "left_click", {"coordinate": [683, 384], "target": "the link", "found": "Buy now"})
        self.assertTrue(result["is_error"])
        self.assertIn("Buy now", approvals.asked[0])


class ClickElement(unittest.TestCase):
    def test_a_risky_control_asks_and_no_means_no_click(self) -> None:
        hands, tools, approvals = make("ask", FakeFinder([el("Uninstall")], title="Apps"), answer=False)
        result = run(tools, "click_element", {"name": "Uninstall"})
        self.assertTrue(result["is_error"])
        self.assertIn("declined this click", text(result))
        self.assertEqual(did(hands, "click"), [])
        self.assertIn('Click "Uninstall" in the window "Apps"?', approvals.asked[0])

    def test_approved_clicks_and_a_safe_control_is_not_asked(self) -> None:
        hands, tools, approvals = make("ask", FakeFinder([el("Uninstall"), el("Save", rect=(300, 100, 400, 140))]))
        self.assertFalse(run(tools, "click_element", {"name": "Uninstall"})["is_error"])
        self.assertFalse(run(tools, "click_element", {"name": "Save"})["is_error"])
        self.assertEqual(len(approvals.asked), 1)
        self.assertEqual(len(did(hands, "click")), 2)

    def test_ok_in_an_uninstall_dialog_asks(self) -> None:
        hands, tools, approvals = make("ask", FakeFinder([el("OK")], title="Uninstall Contoso"), answer=False)
        self.assertTrue(run(tools, "click_element", {"name": "OK"})["is_error"])
        self.assertEqual(len(approvals.asked), 1)

    def test_off_asks_nothing(self) -> None:
        hands, tools, approvals = make("off", FakeFinder([el("Uninstall")]))
        self.assertFalse(run(tools, "click_element", {"name": "Uninstall"})["is_error"])
        self.assertEqual(approvals.asked, [])


class Setting(unittest.TestCase):
    def test_the_shipped_setting_is_off(self) -> None:
        self.assertEqual(config._file_settings().screen_limits.risky_clicks, "off")   # settings.toml as shipped

    def test_a_wrong_value_counts_as_off(self) -> None:
        hands, tools, approvals = make("maybe", FakeFinder([el("Pay now", rect=HERE)]))
        run(tools, "screenshot")
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual(approvals.asked, [])


class _loguru:
    """The loguru lines written inside the block."""

    def __enter__(self):
        from loguru import logger
        self.lines: list[str] = []
        self.id = logger.add(lambda message: self.lines.append(str(message)), level="DEBUG")
        return self.lines

    def __exit__(self, *exc):
        from loguru import logger
        logger.remove(self.id)
        return False


if __name__ == "__main__":
    unittest.main()
