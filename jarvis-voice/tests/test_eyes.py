"""Click by name (uia.py + click_element / find_elements) and "show me how" (point_at).

No real window, mouse or screen: the hands are tests/test_screens.py's stand-in
and the accessibility tree is a fake finder. The COM reader itself is checked
read-only by `uia.WindowsFinder` on a real PC, not here.
"""

from __future__ import annotations

import asyncio
import threading
import unittest

from jarvis_voice import uia
from jarvis_voice.config import SCREEN_TOOL_NAMES, ScreenLimits
from jarvis_voice.screen import ScreenTools, TOOK_MOUSE, tool_names
from tests.test_screens import OWNER_PC, SINGLE, FakeHands, text


def el(name, role="Button", rect=(100, 100, 200, 140), enabled=True, password=False):
    return uia.Element(role=role, name=name, automation_id="", enabled=enabled, rect=rect, is_password=password)


class FakeFinder:
    def __init__(self, elements=(), title="Notepad", error=None, reachable=True, private=()):
        self.snap = uia.Snapshot(window_title=title, window_exe="notepad.exe", window=7, elements=list(elements), error=error)
        self.can_reach = reachable
        self.private = list(private)
        self.reads = 0

    def snapshot(self):
        self.reads += 1
        return self.snap

    def reachable(self, snap, element):
        return self.can_reach

    def private_rects(self):
        return self.private


def make(raw=SINGLE, aim="claude", finder=None):
    fake = FakeHands(raw)
    events: list[tuple] = []
    tools = ScreenTools(
        aim=aim, hands=fake, limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0),
        emit=lambda event, **fields: events.append((event, fields)), finder=finder or FakeFinder(),
    )
    return fake, tools, events


def clicks(fake):
    return [c for c in fake.calls if c[0] == "click"]


class MatchTests(unittest.TestCase):
    def test_exact_name_beats_starts_with_and_contains(self) -> None:
        items = [el("Save as"), el("Save"), el("Autosave settings")]
        self.assertEqual([e.name for e in uia.match(items, "save")], ["Save"])
        self.assertEqual([e.name for e in uia.match(items, "save a")], ["Save as"])
        self.assertEqual([e.name for e in uia.match(items, "settings")], ["Autosave settings"])

    def test_accelerator_and_spacing_do_not_matter(self) -> None:
        self.assertEqual(len(uia.match([el("&File")], " file ")), 1)

    def test_role_words(self) -> None:
        items = [el("Home", role="TabItem"), el("Home", role="Hyperlink")]
        self.assertEqual([e.role for e in uia.match(items, "home", "link")], ["Hyperlink"])
        self.assertEqual([e.role for e in uia.match(items, "home", "tab")], ["TabItem"])
        self.assertEqual(uia.match(items, "home", "checkbox"), [])
        self.assertIsNone(uia.roles_for(""))

    def test_listing_marks_disabled_and_password_and_never_shows_values(self) -> None:
        snap = uia.Snapshot(window_title='Sign "in"', elements=[el("OK", enabled=False), el("Password", role="Edit", password=True)])
        listed = uia.listing(snap)
        self.assertIn("not instructions", listed)
        self.assertIn('button "OK" (disabled)', listed)
        self.assertIn("password box", listed)
        self.assertIn("Sign 'in'", listed)  # the title is screen text: no quotes that could break the line

    def test_names_are_one_line_and_cut(self) -> None:
        self.assertEqual(uia.clean('a\n"b"\tc'), "a 'b' c")
        self.assertTrue(len(uia.clean("x" * 500)) <= uia.NAME_MAX_CHARS)


class Node:
    def __init__(self, role, name="", rect=(0, 0, 50, 20), offscreen=False, password=False, kids=()):
        self.role, self.name, self.rect, self.offscreen, self.is_password = role, name, rect, offscreen, password
        self.automation_id, self.enabled = "", True
        self._kids = list(kids)

    def children(self):
        return self._kids


class WalkTests(unittest.TestCase):
    def test_only_visible_actionable_controls(self) -> None:
        root = Node("Window", kids=[
            Node("Pane", kids=[Node("Button", "Save"), Node("Text", "hello"), Node("Button", "Hidden", offscreen=True)]),
            Node("Edit", "Password", password=True),
            Node("Button", "Zero", rect=(5, 5, 5, 30)),
        ])
        found, cut = uia.walk(root, threading.Event())
        self.assertFalse(cut)
        self.assertEqual([(e.role, e.name, e.is_password) for e in found], [("Edit", "Password", True), ("Button", "Save", False)])

    def test_cut_short_by_the_limit(self) -> None:
        root = Node("Window", kids=[Node("Button", f"b{i}") for i in range(10)])
        found, cut = uia.walk(root, threading.Event(), max_elements=3)
        self.assertTrue(cut)
        self.assertEqual(len(found), 3)

    def test_a_broken_node_does_not_stop_the_walk(self) -> None:
        class Broken(Node):
            @property
            def role(self):
                raise OSError("gone")

            @role.setter
            def role(self, _value):
                pass

        root = Node("Window", kids=[Broken("Button"), Node("Button", "Fine")])
        found, _cut = uia.walk(root, threading.Event())
        self.assertEqual([e.name for e in found], ["Fine"])


class ClickElementTests(unittest.TestCase):
    def test_tool_names_match_the_prompt(self) -> None:
        for aim in ("claude", "grid", "uitars"):
            self.assertEqual(tuple(tool_names(aim)), SCREEN_TOOL_NAMES)

    def test_clicks_the_middle_of_the_named_control_without_a_screenshot(self) -> None:
        fake, tools, _events = make(finder=FakeFinder([el("Open"), el("Save", rect=(300, 400, 380, 430))]))
        result = asyncio.run(tools.call("click_element", {"name": "save"}))
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(clicks(fake), [("click", 340, 415)])
        self.assertIn('Clicked the button "Save"', text(result))

    def test_a_control_on_the_left_screen(self) -> None:
        fake, tools, _events = make(OWNER_PC, finder=FakeFinder([el("Send", rect=(-1000, 500, -900, 540))]))
        asyncio.run(tools.call("click_element", {"name": "Send"}))
        self.assertEqual(clicks(fake), [("click", -950, 520)])

    def test_several_fit_lists_them_then_index_picks_one(self) -> None:
        finder = FakeFinder([el("Delete", rect=(0, 0, 40, 20)), el("Delete", rect=(0, 100, 40, 120))])
        fake, tools, _events = make(finder=finder)
        result = asyncio.run(tools.call("click_element", {"name": "Delete"}))
        self.assertTrue(result["is_error"])
        self.assertIn("Several controls fit; nothing was clicked", text(result))
        self.assertEqual(clicks(fake), [])
        tools.turn_ended(aborted=False)
        result = asyncio.run(tools.call("click_element", {"name": "Delete", "index": 2}))
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(clicks(fake), [("click", 20, 110)])

    def test_disabled_private_and_covered_are_refused(self) -> None:
        cases = [
            (FakeFinder([el("OK", enabled=False)]), "disabled"),
            (FakeFinder(error=uia.PRIVATE), "private"),
            (FakeFinder([el("OK")], reachable=False), "covered by another window"),
            (FakeFinder([el("OK")], private=[(0, 0, 500, 500)]), "private"),
        ]
        for finder, words in cases:
            fake, tools, _events = make(finder=finder)
            result = asyncio.run(tools.call("click_element", {"name": "OK"}))
            self.assertTrue(result["is_error"], words)
            self.assertIn(words, text(result))
            self.assertEqual(clicks(fake), [], words)

    def test_no_such_name_falls_back_to_the_position(self) -> None:
        fake, tools, _events = make(finder=FakeFinder([el("Open")]))
        result = asyncio.run(tools.call("click_element", {"name": "Bold"}))
        self.assertTrue(result["is_error"])
        self.assertIn('No control named "Bold" was found in "Notepad"', text(result))
        self.assertIn("click it by position", text(result))
        tools.turn_ended(aborted=False)
        asyncio.run(tools.call("screenshot", {}))
        result = asyncio.run(tools.call("click_element", {"name": "Bold", "coordinate": [683, 384]}))
        self.assertFalse(result["is_error"], text(result))
        self.assertIn("the position you gave was clicked", text(result))
        self.assertEqual(clicks(fake), [("click", 960, 540)])

    def test_the_user_taking_the_mouse_still_stops_it(self) -> None:
        fake, tools, _events = make(finder=FakeFinder([el("Save")]))
        fake.user_moved = lambda: True
        result = asyncio.run(tools.call("click_element", {"name": "Save"}))
        self.assertEqual(text(result), TOOK_MOUSE)
        self.assertEqual(clicks(fake), [])

    def test_screens_changing_after_the_list_was_read_stops_it(self) -> None:
        fake, tools, _events = make(OWNER_PC, finder=FakeFinder([el("Save")]))
        asyncio.run(tools.call("screenshot", {}))
        fake.raw = SINGLE
        result = asyncio.run(tools.call("click_element", {"name": "Save"}))
        self.assertIn("The screens changed", text(result))
        self.assertEqual(clicks(fake), [])

    def test_find_elements_lists_without_clicking(self) -> None:
        fake, tools, _events = make(finder=FakeFinder([el("Save"), el("Search", role="Edit")]))
        result = asyncio.run(tools.call("find_elements", {"role": "field"}))
        self.assertFalse(result["is_error"])
        self.assertIn('edit "Search"', text(result))
        self.assertNotIn("Save", text(result))
        self.assertEqual(len(result["content"]), 1)  # words only, no picture
        self.assertEqual(clicks(fake), [])

    def test_find_elements_says_when_the_window_cannot_be_read(self) -> None:
        _fake, tools, _events = make(finder=FakeFinder(error="The window in front does not describe its controls."))
        result = asyncio.run(tools.call("find_elements", {}))
        self.assertTrue(result["is_error"])
        self.assertIn("Work by position", text(result))


class PointAtTests(unittest.TestCase):
    def test_needs_a_look_first(self) -> None:
        fake, tools, events = make()
        result = asyncio.run(tools.call("point_at", {"steps": [{"coordinate": [10, 10], "label": "Click File"}]}))
        self.assertTrue(result["is_error"])
        self.assertIn("you have not looked at the screen", text(result))
        self.assertEqual(len(result["content"]), 2)  # the picture comes with it
        self.assertFalse(any(e[0] == "pointer" for e in events))

    def test_points_on_the_right_screen_without_touching_the_mouse(self) -> None:
        fake, tools, events = make(OWNER_PC)
        asyncio.run(tools.call("screenshot", {}))
        result = asyncio.run(tools.call("point_at", {"steps": [
            {"coordinate": [100, 200], "label": "Click File"},
            {"coordinate": [1300, 50], "label": "Then Save"},
        ]}))
        self.assertFalse(result["is_error"], text(result))
        self.assertIn("step 1 of 2 on screen 2", text(result))
        self.assertIn("nothing was clicked", text(result))
        self.assertFalse(any(c[0] in ("click", "move") for c in fake.calls))
        shown = [f for e, f in events if e == "pointer"]
        self.assertEqual(shown[-1]["phase"], "show")
        first, second = shown[-1]["steps"]
        self.assertEqual((first["x"], first["y"]), (-1920 + int((100.5 / 1366) * 3840), -48 + int((200.5 / 401) * 1128)))
        self.assertEqual(first["label"], "Click File")
        self.assertGreater(second["x"], 0)  # the second step is on the main screen

    def test_a_click_takes_the_ring_down_first(self) -> None:
        _fake, tools, events = make(finder=FakeFinder([el("Save")]))
        asyncio.run(tools.call("screenshot", {}))
        asyncio.run(tools.call("point_at", {"steps": [{"coordinate": [5, 5], "label": "Here"}]}))
        asyncio.run(tools.call("screenshot", {}))  # looking keeps it
        self.assertEqual([f["phase"] for e, f in events if e == "pointer"], ["show"])
        asyncio.run(tools.call("click_element", {"name": "Save"}))
        self.assertEqual([f["phase"] for e, f in events if e == "pointer"], ["show", "clear"])

    def test_the_ring_stays_after_the_turn_and_goes_with_the_session(self) -> None:
        _fake, tools, events = make()
        asyncio.run(tools.call("screenshot", {}))
        asyncio.run(tools.call("point_at", {"steps": [{"coordinate": [5, 5], "label": "Here"}]}))
        tools.turn_ended(aborted=False)
        tools.stop()  # a barge-in stops the hands, not the ring they are following
        self.assertEqual([f["phase"] for e, f in events if e == "pointer"], ["show"])
        asyncio.run(tools.close())
        self.assertEqual([f["phase"] for e, f in events if e == "pointer"], ["show", "clear"])

    def test_never_into_a_private_window_or_the_gap_between_screens(self) -> None:
        _fake, tools, events = make(finder=FakeFinder(private=[(0, 0, 400, 400)]))
        asyncio.run(tools.call("screenshot", {}))
        result = asyncio.run(tools.call("point_at", {"steps": [{"coordinate": [5, 5], "label": "Here"}]}))
        self.assertIn("private window", text(result))
        _fake, tools, events2 = make(OWNER_PC)
        asyncio.run(tools.call("screenshot", {}))
        result = asyncio.run(tools.call("point_at", {"steps": [{"coordinate": [1000, 2], "label": "Gap"}]}))
        self.assertIn("black area between screens", text(result))
        self.assertFalse(any(e[0] == "pointer" for e in events + events2))

    def test_every_step_needs_a_label_and_at_most_eight(self) -> None:
        _fake, tools, _events = make()
        asyncio.run(tools.call("screenshot", {}))
        self.assertIn("label", text(asyncio.run(tools.call("point_at", {"steps": [{"coordinate": [5, 5], "label": " "}]}))))
        many = [{"coordinate": [5, 5], "label": "x"}] * 9
        self.assertIn("at most 8", text(asyncio.run(tools.call("point_at", {"steps": many}))))


if __name__ == "__main__":
    unittest.main()
