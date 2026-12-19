"""The target resolver (vision/resolve.py) and its brain tools find_on_screen / click_text (vision/tools.py).

Stand-ins only: the hands are tests/test_screens.py's FakeHands, the UI Automation tree is a fake
finder, OCR results are made up here and the picture is a plain grey one. Nothing moves the real
mouse, presses a key, reads the real screen or reaches the cloud pointing model (no aimer is set).
"""

from __future__ import annotations

import asyncio
import threading
import unittest

from PIL import Image

from jarvis_voice import skill_perms, taint, uia, vision
from jarvis_voice.config import ScreenLimits
from jarvis_voice.screen import NOT_EXECUTED, STOPPED, ScreenTools
from jarvis_voice.vision import resolve as rs
from jarvis_voice.vision import tools as vt
from jarvis_voice.vision.ocr import OcrLine, OcrResult, OcrWord
from jarvis_voice.vision.regions import Area, Capturer, WindowInfo
from tests.test_screens import SINGLE, FakeHands, text

NOTEPAD = WindowInfo(7, "notes.txt - Notepad", "notepad.exe", (100, 100, 900, 700), 96)
BROWSER = WindowInfo(9, "Shop - Browser", "browser.exe", (0, 0, 1920, 1080), 96)
WHOLE = Area((0, 0, 1920, 1080), "every screen")


def el(name, role="Button", rect=(100, 100, 200, 140), enabled=True):
    return uia.Element(role=role, name=name, automation_id="", enabled=enabled, rect=rect)


def snap(*elements, window=7, title="notes.txt - Notepad", error=None):
    return uia.Snapshot(window_title=title, window_exe="notepad.exe", window=window, elements=list(elements), error=error)


def line(words, y=500):
    """One OCR line from (text, x0, x1) words at height y..y+20 (picture pixels)."""
    made = tuple(OcrWord(t, (x0, y, x1, y + 20)) for t, x0, x1 in words)
    return OcrLine(" ".join(t for t, _a, _b in words), (made[0].box[0], y, made[-1].box[2], y + 20), made)


class SeqFinder:
    """A fake UI Automation reader: each snapshot() gives the next of `snaps` (the last one repeats)."""

    def __init__(self, *snaps, private=()):
        self.snaps = list(snaps) or [snap()]
        self.reads = 0
        self.private = list(private)

    def snapshot(self):
        self.reads += 1
        return self.snaps[min(self.reads - 1, len(self.snaps) - 1)]

    def reachable(self, _snap, _element):
        return True

    def private_rects(self):
        return self.private


class SeqEngine:
    """A fake OCR engine: each recognize() gives the next of `results` (the last one repeats)."""

    name = "windows"

    def __init__(self, *line_sets):
        self.line_sets = [tuple(lines) for lines in line_sets] or [()]
        self.calls = 0

    def recognize(self, image, language=None):
        self.calls += 1
        lines = self.line_sets[min(self.calls - 1, len(self.line_sets) - 1)]
        return OcrResult(lines, "windows", "en-US", 9.0)


def build(*, finder=None, engine=None, live=True, aim="claude", windows=(NOTEPAD, BROWSER), front=7):
    fake = FakeHands(SINGLE)
    fake._cancel = threading.Event()
    events: list[tuple] = []
    screen = ScreenTools(
        aim=aim, hands=fake, finder=finder or SeqFinder(),
        limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, live_vision=live),
        emit=lambda event, **fields: events.append((event, fields)),
    )
    grabs: list[tuple] = []

    def grab(region):
        grabs.append(region)
        return Image.new("RGB", (region[2], region[3]), (235, 235, 235)), 0

    capturer = Capturer(fake, grab=grab, windows=lambda: list(windows), front=lambda: front)
    found = (engine, "") if engine is not None else (None, "Windows has no OCR language pack installed; Tesseract is not installed.")
    tools = vt.VisionTools(screen, capturer=capturer, engine=lambda: found)
    return screen, tools, fake, events, grabs


def call(tools, name, args):
    return asyncio.run(tools.call(name, dict(args)))


def clicks(fake):
    return [c for c in fake.calls if c[0] == "click"]


# ── The pure part ───────────────────────────────────────────────────────────


class ScoreTests(unittest.TestCase):
    def test_kinds_of_fit(self) -> None:
        self.assertEqual(rs.score("Save", "&Save"), rs.EXACT)
        self.assertEqual(rs.score("save as", "Save As..."), rs.EXACT)
        self.assertEqual(rs.score("save", "Save As"), rs.STARTS)
        self.assertEqual(rs.score("settings", "Autosave settings"), rs.INSIDE)
        self.assertEqual(rs.score("save", "Autosave"), rs.PART)
        self.assertEqual(rs.score("save", "Open"), 0.0)
        self.assertEqual(rs.score("", "Save"), 0.0)

    def test_a_near_match_is_found_but_never_sure_enough_to_click(self) -> None:
        near = rs.score("Submit", "Subm1t")   # an OCR misread
        self.assertGreater(near, 0.0)
        self.assertLess(near, rs.CLICK_MIN)

    def test_query_limits(self) -> None:
        with self.assertRaises(ValueError):
            rs.check_query("  ...  ")
        with self.assertRaises(ValueError):
            rs.check_query("x" * (rs.QUERY_MAX_CHARS + 1))
        self.assertEqual(rs.check_query("  Save   as "), "Save as")


class UiaCandidateTests(unittest.TestCase):
    def test_exact_name_is_clearly_best(self) -> None:
        found = rs.rank(rs.uia_candidates(snap(el("Save as", rect=(0, 0, 50, 20)), el("Save", rect=(100, 0, 150, 20))), "save"))
        self.assertEqual([c.name for c in found], ["Save", "Save as"])
        self.assertEqual(rs.verdict(found), rs.ONE)
        self.assertEqual(found[0].to_dict(), {"source": "uia", "name": "Save", "role": "Button", "rect": [100, 0, 150, 20],
                                              "confidence": 1.0, "window": "notes.txt - Notepad"})

    def test_two_equally_good_is_ambiguous(self) -> None:
        found = rs.rank(rs.uia_candidates(snap(el("Delete", rect=(0, 0, 40, 20)), el("Delete", rect=(0, 100, 40, 120))), "delete"))
        self.assertEqual(len(found), 2)
        self.assertEqual(rs.verdict(found), rs.AMBIGUOUS)

    def test_role_narrows_it(self) -> None:
        items = snap(el("Home", role="TabItem", rect=(0, 0, 40, 20)), el("Home", role="Hyperlink", rect=(0, 100, 40, 120)))
        found = rs.rank(rs.uia_candidates(items, "home", "link"))
        self.assertEqual([c.role for c in found], ["Hyperlink"])
        self.assertEqual(rs.verdict(found), rs.ONE)

    def test_one_control_reported_twice_counts_once(self) -> None:
        items = snap(el("Inbox", role="ListItem", rect=(0, 0, 300, 40)), el("Inbox", role="Button", rect=(10, 5, 80, 35)))
        found = rs.rank(rs.uia_candidates(items, "inbox"))
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0].role, "Button")   # the smaller, more exact one
        self.assertEqual(rs.verdict(found), rs.ONE)

    def test_two_same_kind_same_name_controls_one_inside_the_other_stay_two(self) -> None:
        # An expanded tree: the parent item's box holds its child of the same name. Two things, not one.
        parent = el("Documents", role="TreeItem", rect=(0, 100, 300, 400))
        child = el("Documents", role="TreeItem", rect=(20, 200, 300, 220))
        found = rs.rank(rs.uia_candidates(snap(parent, child), "documents"))
        self.assertEqual(len(found), 2)
        self.assertEqual(rs.verdict(found), rs.AMBIGUOUS)

    def test_nothing(self) -> None:
        self.assertEqual(rs.verdict(rs.rank(rs.uia_candidates(snap(el("Open")), "bold"))), rs.NONE)
        self.assertEqual(rs.uia_candidates(None, "x"), [])


class OcrCandidateTests(unittest.TestCase):
    def test_word_boxes_are_used_and_moved_to_the_desktop(self) -> None:
        area = Area((100, 100, 800, 600), 'the window "notes.txt - Notepad"', 7)
        result = OcrResult((line([("File", 10, 40), ("Edit", 50, 80), ("View", 90, 130)], y=5),), "windows")
        found = rs.rank(rs.ocr_candidates(result, area, "edit"))
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0].rect, (150, 105, 180, 125))
        self.assertEqual(found[0].confidence, rs.INSIDE)
        self.assertEqual(found[0].window, 'the window "notes.txt - Notepad"')
        self.assertTrue(found[0].precise)

    def test_a_whole_line_beats_the_same_words_inside_a_sentence(self) -> None:
        result = OcrResult((
            line([("Click", 10, 60), ("Submit", 70, 130), ("below", 140, 190)], y=100),
            line([("Submit", 400, 470)], y=600),
        ), "windows")
        found = rs.rank(rs.ocr_candidates(result, WHOLE, "submit"))
        self.assertEqual(found[0].rect, (400, 600, 470, 620))
        self.assertEqual(rs.verdict(found), rs.ONE)

    def test_same_words_twice_is_ambiguous(self) -> None:
        result = OcrResult((line([("OK", 100, 130)], y=100), line([("OK", 100, 130)], y=700)), "windows")
        found = rs.rank(rs.ocr_candidates(result, WHOLE, "ok"))
        self.assertEqual(rs.verdict(found), rs.AMBIGUOUS)

    def test_a_line_without_word_boxes_is_only_exact_or_not_precise(self) -> None:
        whole = OcrLine("Sign in", (10, 10, 90, 30))
        part = OcrLine("Please sign in to continue", (10, 50, 300, 70))
        found = rs.ocr_candidates(OcrResult((whole, part), "tesseract"), WHOLE, "sign in")
        by_rect = {c.rect: c for c in found}
        self.assertTrue(by_rect[(10, 10, 90, 30)].precise)
        self.assertEqual(by_rect[(10, 10, 90, 30)].confidence, rs.EXACT)
        self.assertFalse(by_rect[(10, 50, 300, 70)].precise)
        self.assertLess(by_rect[(10, 50, 300, 70)].confidence, rs.CLICK_MIN)

    def test_misread_text_is_found_as_a_near_match(self) -> None:
        found = rs.ocr_candidates(OcrResult((line([("Subm1t", 10, 80)]),), "windows"), WHOLE, "submit")
        self.assertEqual(len(found), 1)
        self.assertLess(found[0].confidence, rs.CLICK_MIN)


class FindAgainTests(unittest.TestCase):
    def _res(self, *candidates):
        ranked = rs.rank(list(candidates))
        return rs.Resolution("save", tuple(ranked), rs.verdict(ranked))

    def setUp(self) -> None:
        self.before = rs.Candidate(rs.OCR, "Save", (100, 100, 160, 120), rs.EXACT, "every screen")

    def test_same_place_passes(self) -> None:
        now, problem = rs.find_again(self.before, self._res(rs.Candidate(rs.OCR, "Save", (102, 101, 162, 121), rs.EXACT, "every screen")))
        self.assertIsNone(problem)
        self.assertEqual(now.rect, (102, 101, 162, 121))

    def test_moved_gone_or_rivalled_is_refused(self) -> None:
        moved = self._res(rs.Candidate(rs.OCR, "Save", (300, 100, 360, 120), rs.EXACT, "every screen"))
        self.assertIn("moved", rs.find_again(self.before, moved)[1])
        self.assertIn("not there any more", rs.find_again(self.before, self._res())[1])
        rival = self._res(rs.Candidate(rs.OCR, "Save", (100, 100, 160, 120), rs.EXACT, "every screen"),
                          rs.Candidate(rs.OCR, "Save", (100, 700, 160, 720), rs.EXACT, "every screen"))
        self.assertIn("fits as well", rs.find_again(self.before, rival)[1])

    def test_a_control_greyed_out_meanwhile_is_refused(self) -> None:
        before = rs.Candidate(rs.UIA, "OK", (0, 0, 40, 20), rs.EXACT, "w", "Button", 7)
        after = self._res(rs.Candidate(rs.UIA, "OK", (0, 0, 40, 20), rs.EXACT, "w", "Button", 7, enabled=False))
        self.assertIn("disabled", rs.find_again(before, after)[1])

    def test_a_different_window_in_front_is_refused(self) -> None:
        before = rs.Candidate(rs.UIA, "OK", (0, 0, 40, 20), rs.EXACT, "w", "Button", 7)
        after = self._res(rs.Candidate(rs.UIA, "OK", (0, 0, 40, 20), rs.EXACT, "w", "Button", 8))
        self.assertIn("different window", rs.find_again(before, after)[1])


# ── The brain tools ─────────────────────────────────────────────────────────


class RegistrationTests(unittest.TestCase):
    def test_off_by_default_and_on_with_the_flag(self) -> None:
        screen, *_ = build(live=False)
        self.assertEqual(vt.resolver_sdk_tools(screen), [])
        screen, *_ = build(live=True)
        self.assertEqual([t.name for t in vt.resolver_sdk_tools(screen)], list(vt.RESOLVER_TOOL_NAMES))
        # The existing pair is unchanged (agent.py adds the resolver's tools beside them).
        self.assertEqual([t.name for t in vision.sdk_tools(screen)], list(vision.TOOL_NAMES))

    def test_results_taint_the_turn_as_screen_text(self) -> None:
        for name in vt.RESOLVER_TOOL_NAMES:
            full = f"mcp__computer__{name}"
            self.assertEqual(taint.source(full), taint.SCREEN_TEXT)
            self.assertEqual(skill_perms.permission_for(full), "screen")
        # After them, screen typing asks first, as after read_screen_text.
        self.assertIn("type on the screen", taint.gated_action("mcp__computer__type", {"text": "hi"}, sources=[taint.SCREEN_TEXT]))


class FindTests(unittest.TestCase):
    def test_ui_automation_first_and_no_ocr_when_it_is_enough(self) -> None:
        engine = SeqEngine([line([("Save", 300, 360)])])
        _s, tools, _f, events, grabs = build(finder=SeqFinder(snap(el("Save", rect=(300, 400, 380, 430)))), engine=engine)
        result = call(tools, vt.FIND_TOOL, {"query": "save"})
        body = text(result)
        self.assertFalse(result["is_error"], body)
        self.assertTrue(body.startswith(vt.FOUND_UNTRUSTED))
        self.assertIn('1. button "Save" at [300, 400, 380, 430] (UI Automation, 100% sure, in notes.txt - Notepad)', body)
        self.assertIn("real desktop pixels", body)
        self.assertIn("Best: 1.", body)
        self.assertIn(rs.SCOPE_NOTE, body)                              # says the rest of the screen was not read
        self.assertEqual(engine.calls, 0)
        self.assertEqual(grabs, [])
        self.assertEqual(events[-1][1], {"phase": "step", "step": 1, "label": "Finding save"})

    def test_ocr_text_when_ui_automation_has_nothing(self) -> None:
        engine = SeqEngine([line([("Buy", 800, 840), ("now", 850, 890)], y=500)])
        _s, tools, *_ = build(engine=engine)
        body = text(call(tools, vt.FIND_TOOL, {"query": "buy now"}))
        self.assertIn('1. text "Buy now" at [800, 500, 890, 520] (OCR, 100% sure, in every screen)', body)
        self.assertIn("the text on the screen (OCR)", body)
        self.assertEqual(engine.calls, 1)

    def test_two_equally_good_are_reported_not_guessed(self) -> None:
        engine = SeqEngine([line([("OK", 100, 130)], y=100), line([("OK", 100, 130)], y=700)])
        _s, tools, *_ = build(engine=engine)
        body = text(call(tools, vt.FIND_TOOL, {"query": "OK"}))
        self.assertIn("1 and 2 fit equally well: ask them which one", body)
        self.assertNotIn("Best: 1.", body)

    def test_a_weak_control_lets_ocr_run_and_one_thing_found_twice_counts_once(self) -> None:
        # UI Automation only has "Autosave" (part of a word: not good enough), so OCR runs; the word "Save"
        # it reads lies inside that same control, so it is one target, not two.
        finder = SeqFinder(snap(el("Autosave", role="ListItem", rect=(780, 490, 900, 530))))
        engine = SeqEngine([line([("Save", 800, 840)], y=500)])
        _s, tools, *_ = build(finder=finder, engine=engine)
        body = text(call(tools, vt.FIND_TOOL, {"query": "save"}))
        self.assertEqual(engine.calls, 1)
        self.assertIn("1 candidate for", body)
        self.assertIn('1. text "Save" at [800, 500, 840, 520] (OCR, 100% sure', body)
        self.assertIn("Best: 1.", body)

    def test_nothing_found_says_where_it_looked(self) -> None:
        _s, tools, *_ = build(engine=SeqEngine([line([("Hello", 10, 60)])]))
        result = call(tools, vt.FIND_TOOL, {"query": "checkout"})
        self.assertFalse(result["is_error"])
        self.assertIn('Nothing on the screen fits "checkout"', text(result))
        self.assertIn("UI Automation", text(result))
        self.assertIn("OCR", text(result))

    def test_no_ocr_on_this_pc_is_said_and_ui_automation_still_works(self) -> None:
        _s, tools, *_ = build(engine=None)
        body = text(call(tools, vt.FIND_TOOL, {"query": "checkout"}))
        self.assertIn("not available on this PC", body)

    def test_a_window_that_is_not_in_front_is_read_by_ocr_only(self) -> None:
        engine = SeqEngine([line([("Pay", 10, 50)], y=10)])
        finder = SeqFinder(snap(el("Pay", rect=(5, 5, 60, 30))))
        _s, tools, _f, _e, grabs = build(finder=finder, engine=engine, front=7)
        body = text(call(tools, vt.FIND_TOOL, {"query": "pay", "window": "Shop"}))
        self.assertIn("reads only the window in front", body)
        self.assertIn("(OCR,", body)
        self.assertNotIn("UI Automation, 100%", body)
        self.assertEqual(grabs, [(0, 0, 1920, 1080)])

    def test_a_private_window_in_front_gives_no_controls(self) -> None:
        _s, tools, *_ = build(finder=SeqFinder(snap(error=uia.PRIVATE)), engine=SeqEngine())
        self.assertIn("private", text(call(tools, vt.FIND_TOOL, {"query": "password"})))

    def test_a_role_is_never_met_by_ocr_text(self) -> None:
        engine = SeqEngine([line([("Delete", 800, 860)], y=500)])
        _s, tools, *_ = build(finder=SeqFinder(snap(el("Open"))), engine=engine)
        body = text(call(tools, vt.FIND_TOOL, {"query": "Delete", "role": "button"}))
        self.assertIn('Nothing on the screen fits "Delete"', body)
        self.assertIn(rs.ROLE_NOTE, body)
        self.assertEqual(engine.calls, 0)

    def test_text_in_jarvis_own_windows_is_left_out(self) -> None:
        # Jarvis's transcript shows the user's own words "click send": never a target.
        engine = SeqEngine([line([("Send", 300, 360)], y=400), line([("click", 900, 950), ("send", 955, 1000)], y=800)])
        _s, tools, fake, *_ = build(engine=engine)
        fake.own_rects = lambda: [(880, 780, 1200, 900)]
        body = text(call(tools, vt.FIND_TOOL, {"query": "send"}))
        self.assertIn('1. text "Send" at [300, 400, 360, 420]', body)
        self.assertNotIn("955", body)
        self.assertIn("Text in Jarvis's own windows was not read.", body)
        self.assertIn("Best: 1.", body)

    def test_bad_query(self) -> None:
        _s, tools, *_ = build()
        result = call(tools, vt.FIND_TOOL, {"query": "  "})
        self.assertTrue(result["is_error"])
        self.assertIn("Give the name", text(result))


class ClickTests(unittest.TestCase):
    def test_a_control_is_clicked_through_click_element_after_a_re_find(self) -> None:
        finder = SeqFinder(snap(el("Open", rect=(0, 0, 50, 20)), el("Save", rect=(300, 400, 380, 430))))
        screen, tools, fake, events, _g = build(finder=finder, engine=SeqEngine())
        result = call(tools, vt.CLICK_TOOL, {"query": "Save"})
        body = text(result)
        self.assertFalse(result["is_error"], body)
        self.assertEqual(clicks(fake), [("click", 340, 415)])
        self.assertIn('Found the button "Save" (UI Automation, 100% sure', body)
        self.assertIn('Clicked the button "Save"', body)               # the hands' own click_element said this
        self.assertGreaterEqual(finder.reads, 3)                        # find, re-find, and click_element's own read
        labels = [f.get("label") for e, f in events if f.get("phase") == "step"]
        self.assertEqual(labels[:2], ["Finding Save to click", "Clicking Save"])
        self.assertEqual(result["content"][-1]["type"], "image")       # the screen after the click, as for any click

    def test_text_is_clicked_by_position_through_the_normal_click(self) -> None:
        engine = SeqEngine([line([("Submit", 800, 860)], y=500)])
        screen, tools, fake, _e, _g = build(engine=engine)
        asyncio.run(screen.call("screenshot", {}))                      # 1920x1080 shown as 1366x768
        result = call(tools, vt.CLICK_TOOL, {"query": "submit"})
        self.assertFalse(result["is_error"], text(result))
        (_c, x, y), = clicks(fake)
        self.assertTrue(800 <= x <= 860 and 500 <= y <= 520, (x, y))
        self.assertIn('Found the text "Submit" (OCR, 100% sure', text(result))
        self.assertTrue(text(result).startswith(vt.FOUND_UNTRUSTED))
        self.assertEqual(engine.calls, 2)                               # found, then found again right before

    def test_text_on_the_grid_aim(self) -> None:
        engine = SeqEngine([line([("Submit", 800, 860)], y=500)])
        screen, tools, fake, _e, _g = build(engine=engine, aim="grid")
        asyncio.run(screen.call("screenshot", {}))
        self.assertFalse(call(tools, vt.CLICK_TOOL, {"query": "submit"})["is_error"])
        (_c, x, y), = clicks(fake)
        self.assertTrue(800 <= x <= 860 and 500 <= y <= 520, (x, y))

    def test_text_needs_a_screenshot_first(self) -> None:
        _s, tools, fake, *_ = build(engine=SeqEngine([line([("Submit", 800, 860)], y=500)]))
        result = call(tools, vt.CLICK_TOOL, {"query": "submit"})
        self.assertTrue(result["is_error"])
        self.assertIn("Take a screenshot first", text(result))
        self.assertEqual(clicks(fake), [])

    def test_never_the_cloud_pointing_model_for_text(self) -> None:
        engine = SeqEngine([line([("Submit", 800, 860)], y=500)])
        screen, tools, fake, *_ = build(engine=engine, aim="uitars")   # no aimer is set: it would fail if asked
        asyncio.run(screen.call("screenshot", {}))
        result = call(tools, vt.CLICK_TOOL, {"query": "submit"})
        self.assertTrue(result["is_error"])
        self.assertIn("pointing model", text(result))
        self.assertEqual(clicks(fake), [])

    def test_ambiguity_clicks_nothing(self) -> None:
        finder = SeqFinder(snap(el("Delete", rect=(0, 0, 40, 20)), el("Delete", rect=(0, 100, 40, 120))))
        _s, tools, fake, *_ = build(finder=finder, engine=SeqEngine())
        result = call(tools, vt.CLICK_TOOL, {"query": "delete"})
        self.assertTrue(result["is_error"])
        self.assertIn("nothing was clicked, several fit equally well", text(result))
        self.assertIn("ask them which one", text(result))
        self.assertEqual(clicks(fake), [])

    def test_a_weak_fit_clicks_nothing(self) -> None:
        engine = SeqEngine([line([("Subm1t", 800, 860)], y=500)])
        screen, tools, fake, *_ = build(engine=engine)
        asyncio.run(screen.call("screenshot", {}))
        result = call(tools, vt.CLICK_TOOL, {"query": "submit"})
        self.assertTrue(result["is_error"])
        self.assertIn("the best fit is weak", text(result))
        self.assertEqual(clicks(fake), [])

    def test_nothing_found_clicks_nothing(self) -> None:
        _s, tools, fake, *_ = build(engine=SeqEngine())
        result = call(tools, vt.CLICK_TOOL, {"query": "checkout"})
        self.assertTrue(result["is_error"])
        self.assertIn("NOT DONE: nothing was clicked", text(result))
        self.assertEqual(clicks(fake), [])

    def test_text_that_moved_before_the_click_is_not_clicked(self) -> None:
        engine = SeqEngine([line([("Submit", 800, 860)], y=500)], [line([("Submit", 800, 860)], y=560)])
        screen, tools, fake, *_ = build(engine=engine)
        asyncio.run(screen.call("screenshot", {}))
        result = call(tools, vt.CLICK_TOOL, {"query": "submit"})
        self.assertTrue(result["is_error"])
        self.assertIn('The text "Submit" moved since it was found; nothing was clicked', text(result))
        self.assertEqual(clicks(fake), [])

    def test_a_control_that_moved_before_the_click_is_not_clicked(self) -> None:
        finder = SeqFinder(snap(el("Save", rect=(300, 400, 380, 430))), snap(el("Save", rect=(300, 480, 380, 510))))
        _s, tools, fake, *_ = build(finder=finder, engine=SeqEngine())
        result = call(tools, vt.CLICK_TOOL, {"query": "save"})
        self.assertTrue(result["is_error"])
        self.assertIn("moved since it was found", text(result))
        self.assertEqual(clicks(fake), [])

    def test_a_control_gone_before_the_click_is_not_clicked(self) -> None:
        finder = SeqFinder(snap(el("Save", rect=(300, 400, 380, 430))), snap(el("Open")))
        _s, tools, fake, *_ = build(finder=finder, engine=SeqEngine())
        result = call(tools, vt.CLICK_TOOL, {"query": "save"})
        self.assertTrue(result["is_error"])
        self.assertIn("not there any more", text(result))
        self.assertEqual(clicks(fake), [])

    def test_a_target_inside_a_private_window_is_refused(self) -> None:
        finder = SeqFinder(snap(el("Unlock", rect=(300, 400, 380, 430))), private=[(0, 0, 1000, 1000)])
        _s, tools, fake, *_ = build(finder=finder, engine=SeqEngine())
        result = call(tools, vt.CLICK_TOOL, {"query": "unlock"})
        self.assertTrue(result["is_error"])
        self.assertIn("private", text(result))
        self.assertEqual(clicks(fake), [])

    def test_the_emergency_stop_refuses_the_click_but_not_a_find(self) -> None:
        finder = SeqFinder(snap(el("Save", rect=(300, 400, 380, 430))))
        _s, tools, fake, *_ = build(finder=finder, engine=SeqEngine())
        fake._cancel.set()
        self.assertEqual(text(call(tools, vt.CLICK_TOOL, {"query": "save"})), STOPPED)
        self.assertEqual(clicks(fake), [])
        self.assertFalse(call(tools, vt.FIND_TOOL, {"query": "save"})["is_error"])

    def test_stop_all_between_find_and_click_stops_it(self) -> None:
        class StoppingFinder(SeqFinder):
            def snapshot(self):
                found = super().snapshot()
                if self.reads == 1:
                    vision.stop_all()   # the emergency stop arrives while the target is being found
                return found

        _s, tools, fake, *_ = build(finder=StoppingFinder(snap(el("Save", rect=(300, 400, 380, 430)))), engine=SeqEngine())
        self.assertEqual(text(call(tools, vt.CLICK_TOOL, {"query": "save"})), STOPPED)
        self.assertEqual(clicks(fake), [])

    def test_the_user_holding_the_mouse_still_stops_it(self) -> None:
        screen, tools, fake, *_ = build(finder=SeqFinder(snap(el("Save", rect=(300, 400, 380, 430)))), engine=SeqEngine())
        fake.user_moved = lambda: True
        result = call(tools, vt.CLICK_TOOL, {"query": "save"})
        self.assertTrue(result["is_error"])
        self.assertIn("moved the mouse themselves", text(result))   # screen.py's own refusal, through its click path
        self.assertEqual(clicks(fake), [])

    def test_a_refused_click_text_stops_the_rest_of_the_step(self) -> None:
        # The broken-step rule (screen.py): click_text refused (two "Delete"), so a type in the same message does not run.
        two = snap(el("Delete", rect=(0, 0, 40, 20)), el("Delete", rect=(0, 100, 40, 120)))
        screen, tools, fake, *_ = build(finder=SeqFinder(two), engine=SeqEngine())
        fake.type_text = lambda t: fake.calls.append(("type", t))
        self.assertTrue(call(tools, vt.CLICK_TOOL, {"query": "Delete"})["is_error"])
        after = asyncio.run(screen.call("type", {"text": "hello"}))
        self.assertTrue(after["is_error"])
        self.assertEqual(text(after), NOT_EXECUTED)
        self.assertEqual([c for c in fake.calls if c[0] == "type"], [])

    def test_every_kind_of_refusal_breaks_the_step(self) -> None:
        cases = {
            "nothing found": dict(engine=SeqEngine()),
            "no screenshot for text": dict(engine=SeqEngine([line([("Submit", 800, 860)], y=500)])),
            "moved": dict(finder=SeqFinder(snap(el("Submit", rect=(300, 400, 380, 430))), snap(el("Submit", rect=(300, 480, 380, 510)))),
                          engine=SeqEngine()),
            "private": dict(finder=SeqFinder(snap(el("Submit", rect=(300, 400, 380, 430))), private=[(0, 0, 1000, 1000)]),
                            engine=SeqEngine()),
        }
        for why, kwargs in cases.items():
            with self.subTest(why):
                screen, tools, fake, *_ = build(**kwargs)
                self.assertTrue(call(tools, vt.CLICK_TOOL, {"query": "submit"})["is_error"])
                self.assertEqual(text(asyncio.run(screen.call("key", {"text": "Return"}))), NOT_EXECUTED)

    def test_a_click_text_after_a_broken_step_does_not_run_and_a_good_one_does_not_break_it(self) -> None:
        finder = SeqFinder(snap(el("Save", rect=(300, 400, 380, 430))))
        screen, tools, fake, *_ = build(finder=finder, engine=SeqEngine())
        self.assertFalse(call(tools, vt.CLICK_TOOL, {"query": "save"})["is_error"])
        self.assertIsNone(screen._broken_seq)
        screen._broken_seq = 0                       # an earlier action in this message (message 0 without a turn) failed
        reads = finder.reads
        result = call(tools, vt.CLICK_TOOL, {"query": "save"})
        self.assertEqual(text(result), NOT_EXECUTED)
        self.assertEqual(finder.reads, reads)        # not even looked for
        self.assertEqual(len(clicks(fake)), 1)

    def test_a_nested_same_name_tree_item_is_asked_about_not_clicked(self) -> None:
        parent = el("Documents", role="TreeItem", rect=(0, 100, 300, 400))
        child = el("Documents", role="TreeItem", rect=(20, 200, 300, 220))
        _s, tools, fake, *_ = build(finder=SeqFinder(snap(parent, child)), engine=SeqEngine())
        result = call(tools, vt.CLICK_TOOL, {"query": "Documents"})
        self.assertTrue(result["is_error"])
        self.assertIn("several fit equally well", text(result))
        self.assertEqual(clicks(fake), [])

    def test_a_role_never_clicks_ocr_text(self) -> None:
        engine = SeqEngine([line([("Delete", 800, 860)], y=500)])
        screen, tools, fake, *_ = build(finder=SeqFinder(snap(el("Open"))), engine=engine)
        asyncio.run(screen.call("screenshot", {}))
        result = call(tools, vt.CLICK_TOOL, {"query": "Delete", "role": "button"})
        self.assertTrue(result["is_error"])
        self.assertIn(rs.ROLE_NOTE, text(result))
        self.assertEqual(clicks(fake), [])
        self.assertEqual(engine.calls, 0)

    def test_text_in_jarvis_own_window_is_never_clicked(self) -> None:
        engine = SeqEngine([line([("click", 900, 950), ("send", 955, 1000)], y=800)])
        screen, tools, fake, *_ = build(engine=engine)
        fake.own_rects = lambda: [(880, 780, 1200, 900)]
        asyncio.run(screen.call("screenshot", {}))
        result = call(tools, vt.CLICK_TOOL, {"query": "send"})
        self.assertTrue(result["is_error"])
        self.assertIn("NOT DONE: nothing was clicked", text(result))
        self.assertEqual(clicks(fake), [])

    def test_the_real_button_text_is_not_tied_with_jarvis_own_echo(self) -> None:
        engine = SeqEngine([line([("Send", 300, 350), ("now", 355, 400)], y=400), line([("click", 900, 950), ("send", 955, 1000)], y=800)])
        screen, tools, fake, *_ = build(engine=engine)
        fake.own_rects = lambda: [(880, 780, 1200, 900)]
        asyncio.run(screen.call("screenshot", {}))
        result = call(tools, vt.CLICK_TOOL, {"query": "send"})
        self.assertFalse(result["is_error"], text(result))
        (_c, x, y), = clicks(fake)
        self.assertTrue(300 <= x <= 400 and 400 <= y <= 420, (x, y))

    def test_the_emergency_stop_latch_alone_refuses_the_click(self) -> None:
        from unittest import mock

        from jarvis_voice import hands

        finder = SeqFinder(snap(el("Save", rect=(300, 400, 380, 430))))
        _s, tools, fake, *_ = build(finder=finder, engine=SeqEngine())
        with mock.patch.object(hands, "_stop_latched", True):   # the hands' own cancel is not set
            self.assertEqual(text(call(tools, vt.CLICK_TOOL, {"query": "save"})), STOPPED)
            self.assertFalse(call(tools, vt.FIND_TOOL, {"query": "save"})["is_error"])   # a look still works
        self.assertEqual(clicks(fake), [])
        self.assertEqual(finder.reads, 1)            # only the find read the controls; the click never looked

    def test_bad_action(self) -> None:
        _s, tools, fake, *_ = build()
        self.assertIn("action must be one of", text(call(tools, vt.CLICK_TOOL, {"query": "x", "action": "drag"})))


if __name__ == "__main__":
    unittest.main()
