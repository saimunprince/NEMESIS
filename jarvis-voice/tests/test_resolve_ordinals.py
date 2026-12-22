"""The target resolver's freefall audit item F6 (vision/resolve.py, vision/tools.py, uia.py):
ordinals ("the second result", "the last link", Bangla and Banglish), an open menu or dialog
searched first, and waiting briefly for a control that is about to appear.

Stand-ins only, as tests/test_vision_resolve.py: fake UI Automation trees, made-up OCR results,
a plain grey picture. Nothing moves the real mouse, presses a key or reads the real screen.
"""

from __future__ import annotations

import asyncio
import threading
import unittest

from PIL import Image

from jarvis_voice import uia
from jarvis_voice.config import ScreenLimits
from jarvis_voice.screen import STOPPED, ScreenTools
from jarvis_voice.vision import resolve as rs
from jarvis_voice.vision import tools as vt
from jarvis_voice.vision.regions import Area, Capturer
from tests.test_eyes import Node
from tests.test_screens import SINGLE, FakeHands, text
from tests.test_vision_resolve import BROWSER, NOTEPAD, SeqEngine, SeqFinder, call, clicks, line, snap


def el(name, role="Button", rect=(100, 100, 200, 140), enabled=True, layer=False):
    return uia.Element(role=role, name=name, automation_id="", enabled=enabled, rect=rect, layer=layer)


def links(*names, top=200, role="Hyperlink"):
    """One control per row, 40 pixels apart, in reading order."""
    return [el(n, role=role, rect=(100, top + i * 40, 400, top + i * 40 + 20)) for i, n in enumerate(names)]


def resolve(query, *elements, role=None, read_ocr=None, **kwargs):
    async def read_uia():
        return snap(*elements), ""

    return asyncio.run(rs.resolve(query, read_uia=read_uia, read_ocr=read_ocr, role=role, **kwargs))


class OrdinalWordsTests(unittest.TestCase):
    def test_english(self) -> None:
        pick = rs.ordinal("the second result")
        self.assertEqual((pick.index, pick.rest, pick.roles), (2, "", rs.ENTRY_ROLES))
        pick = rs.ordinal("the last link")
        self.assertEqual((pick.index, pick.rest, pick.roles), (-1, "", frozenset({"Hyperlink"})))
        pick = rs.ordinal("third button")
        self.assertEqual((pick.index, pick.roles), (3, frozenset({"Button", "SplitButton"})))
        pick = rs.ordinal("the 2nd Reply")
        self.assertEqual((pick.index, pick.rest, pick.roles), (2, "reply", None))
        self.assertIsNone(rs.ordinal("Save"))

    def test_bangla_and_banglish(self) -> None:
        self.assertEqual(rs.ordinal("দ্বিতীয় লিংক").index, 2)
        self.assertEqual(rs.ordinal("দ্বিতীয় লিংক").roles, frozenset({"Hyperlink"}))
        # The precomposed য় (U+09DF) and য + nukta are the same word, with or without the counter টা.
        self.assertEqual(rs.ordinal("দ্বিতী\u09dfটা রেজাল্ট").index, 2)
        self.assertEqual(rs.ordinal("দ্বিতী\u09af\u09bcটা রেজাল্ট").index, 2)
        self.assertEqual(rs.ordinal("শেষের লিংক").index, -1)
        pick = rs.ordinal("second ta")
        self.assertEqual((pick.index, pick.rest), (2, ""))
        self.assertEqual(rs.ordinal("sesher link").index, -1)


class OrdinalTests(unittest.TestCase):
    def test_the_second_result_is_counted_in_reading_order(self) -> None:
        # The rows are given out of order; the heading says "Results" but is a button, not a result.
        rows = links("Gamma", "Alpha", "Delta", "Beta", role="ListItem")
        res = resolve("the second result", rows[2], rows[0], el("Results"), rows[3], rows[1])
        self.assertEqual(res.status, rs.ONE)
        self.assertTrue(res.clickable)
        self.assertEqual(res.best.name, "Alpha")
        self.assertIn("the second of 4 that fit (ListItem)", " ".join(res.notes))

    def test_a_result_is_never_a_page_s_menu_link(self) -> None:
        # A web page: the header and menu links come first in reading order (review R2).
        page = links("Skip to main content", "Images", "News", "Result A - example.com", "Result B - example.org")
        res = resolve("the second result", *page)
        self.assertEqual(res.status, rs.NONE)
        self.assertFalse(res.clickable)
        self.assertIn(rs.ENTRY_NOTE, res.notes)
        self.assertEqual(resolve("the second item", *page).status, rs.NONE)
        # Saying "link" still counts the links, as asked.
        self.assertEqual(resolve("the second link", *page).best.name, "Images")

    def test_a_near_name_is_not_counted_with_the_exact_ones(self) -> None:
        # Left to right: Delete, Delete all, Delete (review F6 #1): the second Delete button is the third control.
        row = [el("Delete", rect=(100, 100, 160, 120)), el("Delete all", rect=(200, 100, 260, 120)),
               el("Delete", rect=(300, 100, 360, 120))]
        for query, role in (("the second Delete button", None), ("second Delete", None), ("second Delete", "button")):
            res = resolve(query, *row, role=role)
            self.assertEqual((res.status, res.best.rect), (rs.ONE, row[2].rect), (query, role))
            self.assertNotIn("Delete all", [c.name for c in res.candidates], (query, role))
        saves = [el("Save", rect=(100, 100, 160, 120)), el("Save as", rect=(200, 100, 260, 120)),
                 el("Save", rect=(300, 100, 360, 120))]
        for query, role in (("the second Save button", None), ("second Save", "button")):
            res = resolve(query, *saves, role=role)
            self.assertEqual((res.status, res.best.name, res.best.rect), (rs.ONE, "Save", saves[2].rect), (query, role))
        # Only near fits ("Delete all") and no exact one: nothing is counted.
        self.assertEqual(resolve("the second Delete button", el("Delete all"), el("Delete all", rect=(300, 100, 360, 120))).status,
                         rs.NONE)

    def test_a_cut_short_control_list_is_not_counted(self) -> None:
        # The walk stopped at uia.MAX_ELEMENTS (review R3): what was dropped may sit anywhere in reading order.
        rows = links("link 0", "link 1", "link 2", "link 3", "link 4")

        def cut(query, **kwargs):
            async def read_uia():
                return uia.Snapshot(window_title="Search - Browser", window_exe="browser.exe", window=7,
                                    elements=list(rows), truncated=True), ""

            return asyncio.run(rs.resolve(query, read_uia=read_uia, read_ocr=None, **kwargs))

        for query in ("the last link", "the second link", "the first link"):
            res = cut(query)
            self.assertEqual(res.status, rs.AMBIGUOUS, query)
            self.assertFalse(res.clickable, query)
            self.assertIn("Not every control of this window was read", " ".join(res.notes), query)
        res = cut("the tenth link")
        self.assertEqual(res.status, rs.NONE)
        self.assertNotIn("there is no", " ".join(res.notes))
        self.assertIn("Not every control", " ".join(res.notes))
        # A name that is itself on the screen is not an ordinal and is still found.
        self.assertEqual(cut("link 4").status, rs.ONE)
        # The whole list read: counted as before.
        self.assertEqual(resolve("the last link", *rows).best.name, "link 4")

    def test_the_last_link_and_a_bangla_ordinal(self) -> None:
        rows = links("One", "Two", "Three")
        self.assertEqual(resolve("the last link", *rows).best.name, "Three")
        self.assertEqual(resolve("দ্বিতীয় লিংক", *rows).best.name, "Two")
        self.assertEqual(resolve("second ta", *rows, role="link").best.name, "Two")

    def test_a_control_named_with_the_ordinal_word_wins(self) -> None:
        res = resolve("First name", el("First name", role="Edit"), el("Last name", role="Edit", rect=(100, 300, 200, 340)))
        self.assertEqual((res.status, res.best.name), (rs.ONE, "First name"))
        self.assertFalse(any("Counted" in n for n in res.notes))

    def test_no_kind_named_counts_only_exact_names(self) -> None:
        # "First name" with no such box: never counted onto "Last name".
        res = resolve("First name", el("Last name", role="Edit"))
        self.assertEqual(res.status, rs.NONE)
        replies = links("Reply", "Reply", "Reply all", role="Button")
        res = resolve("the second Reply", *replies)
        self.assertEqual((res.status, res.best.rect), (rs.ONE, replies[1].rect))

    def test_two_kinds_with_as_many_fits_are_ambiguous(self) -> None:
        res = resolve("the second result", *links("A", "B", role="DataItem"), *links("C", "D", top=600, role="ListItem"))
        self.assertEqual(res.status, rs.AMBIGUOUS)
        self.assertFalse(res.clickable)
        self.assertIn("Ask which kind", " ".join(res.notes))

    def test_beyond_the_count_is_not_found(self) -> None:
        res = resolve("the fifth link", *links("A", "B"))
        self.assertEqual(res.status, rs.NONE)
        self.assertIn("Only 2 fits", " ".join(res.notes))

    def test_an_ordinal_with_no_kind_or_name_asks_for_one(self) -> None:
        res = resolve("the second one", *links("A", "B"))
        self.assertEqual(res.status, rs.NONE)
        self.assertIn("give the kind of control", " ".join(res.notes))

    def test_the_re_find_before_a_click_keeps_the_pick(self) -> None:
        rows = links("Reply", "Reply", "Reply", role="Button")
        first = resolve("the second Reply", *rows)
        now, problem = rs.find_again(first.best, resolve("the second Reply", *rows))
        self.assertIsNone(problem)
        self.assertEqual(now.rect, rows[1].rect)


class LayerTests(unittest.TestCase):
    def test_the_dialog_s_control_wins_a_tie(self) -> None:
        behind = el("Save", rect=(10, 10, 60, 30))
        dialog = el("Save", rect=(800, 500, 880, 530), layer=True)
        res = resolve("Save", behind, dialog)
        self.assertEqual(res.status, rs.ONE)
        self.assertEqual(res.best.rect, dialog.rect)
        self.assertIn(rs.LAYER_NOTE, res.notes)
        now, problem = rs.find_again(res.best, resolve("Save", behind, dialog))
        self.assertIsNone(problem)

    def test_two_tied_in_the_dialog_stay_ambiguous(self) -> None:
        res = resolve("OK", el("OK", rect=(800, 500, 850, 530), layer=True), el("OK", rect=(900, 500, 950, 530), layer=True))
        self.assertEqual(res.status, rs.AMBIGUOUS)

    def test_without_a_layer_a_tie_stays_ambiguous(self) -> None:
        res = resolve("Save", el("Save", rect=(10, 10, 60, 30)), el("Save", rect=(800, 500, 880, 530)))
        self.assertEqual(res.status, rs.AMBIGUOUS)

    def test_an_ordinal_counts_inside_the_open_menu(self) -> None:
        behind = links("File", "Edit", "View", role="MenuItem")
        menu = [el(n, role="MenuItem", rect=(300, 300 + i * 30, 500, 320 + i * 30), layer=True) for i, n in enumerate(("New", "Open"))]
        res = resolve("the second menu item", *behind, *menu, role="menu item")
        self.assertEqual(res.best.name, "Open")
        self.assertIn("inside the open menu or dialog", " ".join(res.notes))

    def test_the_walk_marks_controls_in_a_menu_or_inner_window(self) -> None:
        root = Node("Window", kids=[
            Node("Pane", kids=[Node("Button", "Save")]),
            Node("Window", kids=[Node("Pane", kids=[Node("Button", "Save as")])]),
            Node("Menu", kids=[Node("MenuItem", "Open")]),
        ])
        found, _cut = uia.walk(root, threading.Event())
        self.assertEqual({e.name: e.layer for e in found}, {"Save": False, "Save as": True, "Open": True})


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    async def pause(self, seconds: float) -> bool:
        self.now += seconds
        return False


class WaitTests(unittest.TestCase):
    def reader(self, *snaps):
        reads = []

        async def read_uia():
            reads.append(1)
            return snaps[min(len(reads) - 1, len(snaps) - 1)], ""

        return read_uia, reads

    def test_a_control_that_appears_is_found_instead_of_not_found(self) -> None:
        read_uia, reads = self.reader(snap(), snap(), snap(el("Save")))
        clock = FakeClock()
        res = asyncio.run(rs.resolve("Save", read_uia=read_uia, read_ocr=None, wait_s=1.5, pause=clock.pause, clock=clock))
        self.assertEqual(res.status, rs.ONE)
        self.assertEqual(len(reads), 3)
        self.assertAlmostEqual(clock.now, 2 * rs.POLL_S)
        self.assertIn("found after 0.5 s", " ".join(res.notes))

    def test_it_gives_up_after_the_limit(self) -> None:
        read_uia, reads = self.reader(snap())
        clock = FakeClock()
        res = asyncio.run(rs.resolve("Save", read_uia=read_uia, read_ocr=None, wait_s=0.6, pause=clock.pause, clock=clock))
        self.assertEqual(res.status, rs.NONE)
        self.assertEqual(len(reads), 4)                       # at 0, 0.25, 0.5 and 0.6 s
        self.assertAlmostEqual(clock.now, 0.6)
        self.assertIn("Looked again for 0.6 s", " ".join(res.notes))

    def test_no_wait_is_one_lookup(self) -> None:
        read_uia, reads = self.reader(snap(), snap(el("Save")))
        res = asyncio.run(rs.resolve("Save", read_uia=read_uia, read_ocr=None))
        self.assertEqual((res.status, len(reads)), (rs.NONE, 1))

    def test_an_ambiguous_answer_is_not_waited_on(self) -> None:
        read_uia, reads = self.reader(snap(el("OK"), el("OK", rect=(100, 300, 200, 340))))
        clock = FakeClock()
        res = asyncio.run(rs.resolve("OK", read_uia=read_uia, read_ocr=None, wait_s=1.5, pause=clock.pause, clock=clock))
        self.assertEqual((res.status, len(reads), clock.now), (rs.AMBIGUOUS, 1, 0.0))


def build(finder, *, wait=True, images=None):
    fake = FakeHands(SINGLE)
    fake._cancel = threading.Event()
    screen = ScreenTools(
        aim="claude", hands=fake, finder=finder,
        limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, live_vision=True, resolve_wait=wait),
        emit=lambda event, **fields: None,
    )
    grabs = []

    def grab(region):
        grabs.append(region)
        colour = images(len(grabs)) if images is not None else (235, 235, 235)
        return Image.new("RGB", (region[2], region[3]), colour), 0

    capturer = Capturer(fake, grab=grab, windows=lambda: [NOTEPAD, BROWSER], front=lambda: 7)
    tools = vt.VisionTools(screen, capturer=capturer, engine=lambda: (None, "no OCR here"))
    return screen, tools, fake, grabs


class ToolWaitTests(unittest.TestCase):
    def test_click_text_waits_for_the_control_with_the_setting_on(self) -> None:
        finder = SeqFinder(snap(), snap(), snap(el("Save", rect=(300, 400, 380, 430))))
        _s, tools, fake, _g = build(finder)
        result = call(tools, vt.CLICK_TOOL, {"query": "Save"})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(clicks(fake), [("click", 340, 415)])
        self.assertGreaterEqual(finder.reads, 5)              # two empty looks, found, the re-find, click_element's own

    def test_off_by_default_it_says_not_found_at_once(self) -> None:
        self.assertFalse(ScreenLimits().resolve_wait)
        finder = SeqFinder(snap(), snap(el("Save", rect=(300, 400, 380, 430))))
        _s, tools, fake, _g = build(finder, wait=False)
        result = call(tools, vt.CLICK_TOOL, {"query": "Save"})
        self.assertTrue(result["is_error"])
        self.assertIn("Nothing on the screen fits", text(result))
        self.assertEqual((clicks(fake), finder.reads), ([], 1))

    def test_find_on_screen_waits_at_most_its_own_limit(self) -> None:
        finder = SeqFinder(snap())
        _s, tools, _f, _g = build(finder)
        body = text(call(tools, vt.FIND_TOOL, {"query": "Save"}))
        self.assertIn(f"Looked again for {vt.FIND_WAIT_SECS:g} s", body)
        self.assertEqual(finder.reads, 4)

    def test_a_stop_ends_the_wait(self) -> None:
        screen = {}

        class Stopping(SeqFinder):
            def snapshot(self):
                if self.reads == 1:
                    screen["s"].stop()
                return super().snapshot()

        finder = Stopping(snap())
        screen["s"], tools, fake, _g = build(finder)
        result = call(tools, vt.CLICK_TOOL, {"query": "Save"})
        self.assertTrue(result["is_error"])
        self.assertEqual(text(result), STOPPED)
        self.assertEqual(finder.reads, 2)
        self.assertEqual(clicks(fake), [])

    def test_a_changed_screen_wakes_the_wait_early(self) -> None:
        clock = FakeClock()

        async def sleep(seconds):
            clock.now += seconds

        _s, tools, _f, grabs = build(SeqFinder(), images=lambda n: (235, 235, 235) if n < 3 else (10, 10, 10))
        tools._clock, tools._sleep = clock, sleep
        area = Area((0, 0, 800, 600), "the window")
        woke = asyncio.run(tools._until_change(1.0, area, tools._link.epoch(), tools._stops, hands=False))
        self.assertTrue(woke)
        self.assertLess(clock.now, 1.0)
        self.assertEqual(len(grabs), 3)


if __name__ == "__main__":
    unittest.main()
