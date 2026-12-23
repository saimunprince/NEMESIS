"""Freefall audit item F12 ([screen] uia_press): click_element presses the control through its UI
Automation pattern, with the pointer click as the fallback.

The pure rules (uia.press_order, choose_press, find_node, press_in) over a fake tree, then screen.py
with tests/test_screen_checks.py's stand-in hands (a generated picture) and a fake finder: no real
window, UI Automation, mouse, keyboard or approval banner.
"""

from __future__ import annotations

import threading
import unittest
from unittest import mock

from jarvis_voice import config, hands as hands_mod, uia
from jarvis_voice.config import ScreenLimits
from jarvis_voice.screen import NO_CHANGE_NOTE, STOPPED, TOOK_INPUT, TOOK_MOUSE, ScreenTools
from tests.test_eyes import FakeFinder, el
from tests.test_risky_click import Approvals
from tests.test_screen_checks import CheckedHands, Turn, checks_of, dialog, did, run
from tests.test_screens import text


class Node:
    """A fake UI Automation node with patterns."""

    def __init__(self, role, name, rect, kids=(), patterns=(), ok=True, password=False, leaf=False):
        self.role, self.name, self.automation_id, self.rect = role, name, "", rect
        self.enabled, self.offscreen, self.is_password = True, False, password
        self.kids = list(kids)
        self.patterns = set(patterns)
        self.ok = ok
        self.leaf = leaf
        self.done: list[str] = []

    def children(self):
        return self.kids

    def can(self, kind):
        return kind in self.patterns and not (kind == "expand" and self.leaf)

    def do(self, kind):
        self.done.append(kind)
        return self.ok


def tree(*kids):
    return Node("Window", "App", (0, 0, 800, 600), kids)


SAVE = (100, 100, 200, 140)


class Order(unittest.TestCase):
    def test_only_a_plain_left_click_has_patterns(self) -> None:
        self.assertEqual(uia.press_order("Button", "left_click"), ("invoke", "toggle", "expand"))
        for action in ("double_click", "right_click", "middle_click", "triple_click"):
            self.assertEqual(uia.press_order("Button", action), (), action)
        self.assertEqual(uia.press_order("Pane", "left_click"), ())

    def test_items_are_selected_never_invoked(self) -> None:
        # A list item's Invoke opens it (a double click): a single click only selects.
        for role in ("ListItem", "TreeItem", "DataItem", "TabItem", "RadioButton"):
            self.assertEqual(uia.choose_press(role, "left_click", lambda k: True), "select", role)
            self.assertIsNone(uia.choose_press(role, "left_click", lambda k: k == "invoke"), role)
        self.assertEqual(uia.choose_press("CheckBox", "left_click", lambda k: True), "toggle")
        self.assertIsNone(uia.choose_press("CheckBox", "left_click", lambda k: k == "invoke"))

    def test_first_pattern_the_control_has(self) -> None:
        self.assertEqual(uia.choose_press("Button", "left_click", lambda k: k in ("toggle", "expand")), "toggle")
        self.assertEqual(uia.choose_press("MenuItem", "left_click", lambda k: k == "expand"), "expand")
        self.assertIsNone(uia.choose_press("Hyperlink", "left_click", lambda k: False))
        self.assertEqual(uia.choose_press("Edit", "left_click", lambda k: False), "focus")
        self.assertEqual(uia.choose_press("ComboBox", "left_click", lambda k: False), "focus")

    def test_a_pattern_read_that_fails_counts_as_none(self) -> None:
        def broken(_kind):
            raise OSError("COM")

        self.assertIsNone(uia.choose_press("Button", "left_click", broken))


class PressIn(unittest.TestCase):
    def press(self, node, element=None, action="left_click", go=lambda: True, cancel=None):
        return uia.press_in(tree(Node("Pane", "", (0, 0, 800, 600), [node])), element or el("Save", rect=SAVE),
                            action, cancel or threading.Event(), go)

    def test_invokes_the_control_found_again(self) -> None:
        node = Node("Button", "Save", (101, 100, 200, 141), patterns={"invoke"})   # 1 px off is the same control
        self.assertEqual(self.press(node), "invoke")
        self.assertEqual(node.done, ["invoke"])

    def test_one_pattern_only_never_tried_one_after_another(self) -> None:
        node = Node("Button", "Save", SAVE, patterns={"invoke", "toggle"}, ok=False)
        self.assertIsNone(self.press(node))
        self.assertEqual(node.done, ["invoke"])

    def test_moved_or_renamed_is_not_pressed(self) -> None:
        moved = Node("Button", "Save", (103, 100, 200, 140), patterns={"invoke"})
        self.assertIsNone(self.press(moved))
        renamed = Node("Button", "Save as", SAVE, patterns={"invoke"})
        self.assertIsNone(self.press(renamed))
        self.assertEqual(moved.done + renamed.done, [])

    def test_a_password_box_is_never_pressed(self) -> None:
        node = Node("Edit", "Password", SAVE, password=True)
        self.assertIsNone(self.press(node, el("Password", role="Edit", rect=SAVE)))
        self.assertIsNone(self.press(node, el("Password", role="Edit", rect=SAVE, password=True)))
        self.assertEqual(node.done, [])

    def test_a_leaf_expand_is_no_pattern(self) -> None:
        node = Node("MenuItem", "Save", SAVE, patterns={"expand"}, leaf=True)
        self.assertIsNone(self.press(node, el("Save", role="MenuItem", rect=SAVE)))
        self.assertEqual(node.done, [])

    def test_too_late_or_cancelled_sends_nothing(self) -> None:
        node = Node("Button", "Save", SAVE, patterns={"invoke"})
        self.assertIsNone(self.press(node, go=lambda: False))
        cancel = threading.Event()
        cancel.set()
        self.assertIsNone(self.press(node, cancel=cancel))
        self.assertEqual(node.done, [])

    def test_other_clicks_are_not_pressed(self) -> None:
        node = Node("Button", "Save", SAVE, patterns={"invoke"})
        self.assertIsNone(self.press(node, action="double_click"))
        self.assertEqual(node.done, [])


class PressFinder(FakeFinder):
    """A finder whose press_pattern answers `answer` and records the calls."""

    def __init__(self, elements, answer="invoke", on_press=None, **kw):
        super().__init__(elements, **kw)
        self.answer = answer
        self.on_press = on_press   # runs during the fake walk, before the gate (a stop, a key press there)
        self.pressed: list[tuple[str, str]] = []
        self.sent: list[str] = []  # the gate let the press out

    def press_pattern(self, snap, element, action="left_click", gate=None):
        self.pressed.append((element.name, action))
        if self.on_press is not None:
            self.on_press()
        if gate is not None:
            gate()   # WindowsFinder.press_pattern: right before node.do(), under the press's lock
        self.sent.append(element.name)
        return self.answer


class ReadyHands(CheckedHands):
    def __init__(self) -> None:
        super().__init__()
        self.readied = 0
        self.stop = False

    def ready(self) -> None:
        self.readied += 1
        if self.stop:
            raise hands_mod.HandsStopped("Stopped.")


def make(finder, on=True, risky="off", answer=True):
    hands = ReadyHands()
    approvals = Approvals(answer)
    events: list[tuple[str, dict]] = []
    tools = ScreenTools(
        aim="claude", hands=hands,
        limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, uia_press=on, risky_clicks=risky),
        emit=lambda event, **fields: events.append((event, fields)), finder=finder, approvals=approvals,
    )
    tools.bind(Turn())
    return hands, tools, approvals, events


class ClickElement(unittest.TestCase):
    def test_off_by_default_and_off_clicks_with_the_pointer(self) -> None:
        self.assertFalse(ScreenLimits().uia_press)
        self.assertFalse(config._file_settings().screen_limits.uia_press)   # settings.toml as shipped
        finder = PressFinder([el("Save", rect=SAVE)])
        hands, tools, _a, _e = make(finder, on=False)
        result = run(tools, "click_element", {"name": "Save"})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(finder.pressed, [])
        self.assertEqual(len(did(hands, "click")), 1)

    def test_on_presses_through_the_pattern_and_the_pointer_stays(self) -> None:
        finder = PressFinder([el("Save", rect=SAVE)])
        hands, tools, _a, _e = make(finder)
        result = run(tools, "click_element", {"name": "Save"})
        self.assertFalse(result["is_error"], text(result))
        self.assertIn("through the app's accessibility (invoke)", text(result))
        self.assertEqual(finder.pressed, [("Save", "left_click")])
        self.assertEqual(did(hands, "click"), [])
        self.assertEqual(hands.readied, 2)   # before the press, and at the gate right before node.do()

    def test_no_pattern_falls_back_to_the_pointer(self) -> None:
        finder = PressFinder([el("Save", rect=SAVE)], answer=None)
        hands, tools, _a, _e = make(finder)
        result = run(tools, "click_element", {"name": "Save"})
        self.assertIn("Clicked the button", text(result))
        self.assertEqual(len(finder.pressed), 1)
        self.assertEqual(did(hands, "click"), [("click", 150, 120)])

    def test_a_press_that_raises_falls_back_to_the_pointer(self) -> None:
        def boom():
            raise OSError("COM")

        finder = PressFinder([el("Save", rect=SAVE)], on_press=boom)
        hands, tools, _a, _e = make(finder)
        self.assertFalse(run(tools, "click_element", {"name": "Save"})["is_error"])
        self.assertEqual(len(did(hands, "click")), 1)

    def test_other_clicks_and_held_modifiers_use_the_pointer(self) -> None:
        finder = PressFinder([el("Save", rect=SAVE)])
        hands, tools, _a, _e = make(finder)
        run(tools, "click_element", {"name": "Save", "action": "right_click"})
        tools._turn.seq += 1
        run(tools, "click_element", {"name": "Save", "text": "ctrl"})
        self.assertEqual(finder.pressed, [])
        self.assertEqual(len(did(hands, "click")), 2)

    def test_busy_is_not_clicked_again(self) -> None:
        finder = PressFinder([el("Save", rect=SAVE)], answer=uia.PRESS_BUSY)
        hands, tools, _a, _e = make(finder)
        result = run(tools, "click_element", {"name": "Save"})
        self.assertIn("has not answered yet", text(result))
        self.assertEqual(did(hands, "click"), [])

    def test_a_text_box_gets_the_focus(self) -> None:
        finder = PressFinder([el("Search", role="Edit", rect=SAVE)], answer="focus")
        _hands, tools, _a, _e = make(finder)
        self.assertIn("has the keyboard focus now", text(run(tools, "click_element", {"name": "Search"})))

    def test_a_declined_risky_click_presses_nothing(self) -> None:
        finder = PressFinder([el("Uninstall", rect=SAVE)], title="Apps")
        hands, tools, approvals, _e = make(finder, risky="ask", answer=False)
        result = run(tools, "click_element", {"name": "Uninstall"})
        self.assertTrue(result["is_error"])
        self.assertEqual(len(approvals.asked), 1)
        self.assertEqual(finder.pressed, [])
        self.assertEqual(did(hands, "click"), [])

    def test_an_approved_risky_click_is_pressed_after_the_question(self) -> None:
        finder = PressFinder([el("Uninstall", rect=SAVE)], title="Apps")
        _hands, tools, approvals, _e = make(finder, risky="ask", answer=True)
        self.assertFalse(run(tools, "click_element", {"name": "Uninstall"})["is_error"])
        self.assertEqual((len(approvals.asked), len(finder.pressed)), (1, 1))

    def test_the_stop_right_before_presses_nothing(self) -> None:
        finder = PressFinder([el("Save", rect=SAVE)])
        hands, tools, _a, _e = make(finder)
        hands.stop = True   # the emergency stop's latch, the input watch: hands.ready raises
        result = run(tools, "click_element", {"name": "Save"})
        self.assertTrue(result["is_error"])
        self.assertIn(STOPPED, text(result))
        self.assertEqual(finder.pressed, [])
        self.assertEqual(did(hands, "click"), [])

    def test_a_stop_during_the_walk_presses_nothing(self) -> None:
        # The review's repro: the emergency stop (hands.ready raises) or the Stop (the epoch) comes while
        # press_pattern walks the window again; the gate right before node.do() refuses the press.
        for how in ("latch", "stop"):
            finder = PressFinder([el("Delete", rect=SAVE)])
            hands, tools, _a, _e = make(finder)
            if how == "latch":
                finder.on_press = lambda h=hands: setattr(h, "stop", True)
            else:
                finder.on_press = tools.stop
            result = run(tools, "click_element", {"name": "Delete"})
            self.assertTrue(result["is_error"], how)
            self.assertIn(STOPPED, text(result), how)
            self.assertEqual((len(finder.pressed), finder.sent), (1, []), how)
            self.assertEqual(did(hands, "click"), [], how)

    def test_user_input_during_the_walk_presses_nothing(self) -> None:
        # F3 takeover: the input watch reports the user's own key or click (hands.ready raises UserTookMouse).
        for by_input in (True, False):
            finder = PressFinder([el("Delete", rect=SAVE)])
            hands, tools, _a, _e = make(finder)
            took = {"on": False}

            def ready(h=hands, took=took, by_input=by_input) -> None:
                h.readied += 1
                if took["on"]:
                    raise hands_mod.UserTookMouse("They pressed a key.", by_input=by_input)

            hands.ready = ready
            finder.on_press = lambda took=took: took.update(on=True)
            result = run(tools, "click_element", {"name": "Delete"})
            self.assertTrue(result["is_error"], by_input)
            self.assertIn((TOOK_INPUT if by_input else TOOK_MOUSE)[:40], text(result))
            self.assertEqual((len(finder.pressed), finder.sent), (1, []))
            self.assertEqual(did(hands, "click"), [])

    def test_a_covered_control_presses_nothing(self) -> None:
        finder = PressFinder([el("Save", rect=SAVE)], reachable=False)
        hands, tools, _a, _e = make(finder)
        self.assertTrue(run(tools, "click_element", {"name": "Save"})["is_error"])
        self.assertEqual(finder.pressed, [])

    def test_the_dead_click_check_still_runs_after_a_press(self) -> None:
        finder = PressFinder([el("Save", rect=SAVE)])
        hands, tools, _a, events = make(finder)
        run(tools, "screenshot")
        tools._turn.seq += 1
        result = run(tools, "click_element", {"name": "Save"})
        self.assertIn(NO_CHANGE_NOTE.strip(), text(result))
        self.assertEqual([f["ok"] for f in checks_of(events, "effect")], [False])
        finder.on_press = lambda: dialog(hands.image)
        tools._turn.seq += 1
        result = run(tools, "click_element", {"name": "Save"})
        self.assertNotIn("No visible change", text(result))
        self.assertTrue(checks_of(events, "effect")[-1]["ok"])


class RealHands(unittest.TestCase):
    def test_ready_holds_the_emergency_stop_latch(self) -> None:
        hands = hands_mod.Hands.__new__(hands_mod.Hands)
        hands._cancel = threading.Event()
        hands._left_at = None
        hands._desk = None
        hands_mod.latch_stop()
        try:
            with self.assertRaises(hands_mod.HandsStopped):
                hands.ready()
        finally:
            hands_mod.release_stop()
        self.assertFalse(hands_mod.stop_latched())


class WalkFinder(unittest.TestCase):
    """WindowsFinder.press_pattern over a fake UI Automation tree (no real COM, window or input): the stop,
    the emergency stop's latch and the user's input that come during the walk reach the gate before node.do()."""

    def press(self, on_walk, gate):
        button = Node("Button", "Delete", SAVE, patterns={"invoke"})

        class Root(Node):
            def children(self):
                on_walk()
                return self.kids

        root = Root("Window", "App", (0, 0, 800, 600), [button])

        class FakeUia:
            def __enter__(self):
                return self

            def __exit__(self, *_a):
                return False

            def from_handle(self, _hwnd):
                return root

        class User32:
            @staticmethod
            def GetForegroundWindow():
                return 42

        snap = uia.Snapshot(window_title="App", window_exe="app.exe", window=42, elements=[])
        with mock.patch.object(uia, "IS_WINDOWS", True), mock.patch.object(uia, "_Uia", FakeUia, create=True), \
                mock.patch.object(uia, "_user32", User32, create=True), \
                mock.patch.object(uia, "_thread_init", lambda: None), mock.patch.object(uia, "_thread_done", lambda: None):
            try:
                return uia.WindowsFinder().press_pattern(snap, el("Delete", rect=SAVE), "left_click", gate=gate), button
            except hands_mod.HandsError as error:
                return error, button

    def real_hands(self):
        hands = hands_mod.Hands.__new__(hands_mod.Hands)
        hands._cancel = threading.Event()
        hands._left_at = None
        hands._desk = None
        return hands

    def test_the_emergency_stop_during_the_walk_presses_nothing(self) -> None:
        hands = self.real_hands()
        try:
            result, button = self.press(hands_mod.latch_stop, hands.ready)
        finally:
            hands_mod.release_stop()
        self.assertIsInstance(result, hands_mod.HandsStopped)
        self.assertEqual(button.done, [])

    def test_the_stop_during_the_walk_presses_nothing(self) -> None:
        hands = self.real_hands()
        result, button = self.press(hands.cancel, hands.ready)
        self.assertIsInstance(result, hands_mod.HandsStopped)
        self.assertEqual(button.done, [])

    def test_user_input_during_the_walk_presses_nothing(self) -> None:
        hands = self.real_hands()
        took = {"on": False}

        class Watch:
            def problem(self):
                return ""

            def user_input(self):
                return took["on"]

        with mock.patch.object(hands_mod.input_watch, "current", lambda: Watch()):
            result, button = self.press(lambda: took.update(on=True), hands.ready)
        self.assertIsInstance(result, hands_mod.UserTookMouse)
        self.assertTrue(getattr(result, "by_input", False))
        self.assertEqual(button.done, [])

    def test_a_gate_that_lets_it_through_presses_once(self) -> None:
        hands = self.real_hands()
        result, button = self.press(lambda: None, hands.ready)
        self.assertEqual((result, button.done), ("invoke", ["invoke"]))


if __name__ == "__main__":
    unittest.main()
