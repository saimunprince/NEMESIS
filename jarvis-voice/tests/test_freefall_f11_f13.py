"""Freefall audit wave F2, items F11 (numbered control table) and F13 (one cached UI Automation read).

No real UI Automation, window, screen, mouse or keyboard: the finder is a stand-in, the COM layer is a fake
tree that counts its "cross-process calls" (tests/test_freefall_f11_f13.py's FakeCom), and the hands are
tests/test_screen_checks.py's CheckedHands (a recorder).
"""

from __future__ import annotations

import asyncio
import threading
import time
import unittest
from unittest import mock

from jarvis_voice import action_checks as ac
from jarvis_voice import element_table as et
from jarvis_voice import uia
from jarvis_voice.config import ScreenLimits
from jarvis_voice.screen import ELEMENT_TOOL, ScreenTools
from tests.test_eyes import FakeFinder
from tests.test_screen_checks import CheckedHands, Turn, checks_of, did, run, text


def el(name, role="Button", rect=(100, 100, 200, 140), enabled=True, password=False, layer=False, value="", aid=""):
    return uia.Element(role=role, name=name, automation_id=aid, enabled=enabled, rect=rect, is_password=password,
                       layer=layer, value=value)


def snap(*elements, window=7, title="Notepad", error=None):
    return uia.Snapshot(window_title=title, window_exe="notepad.exe", window=window, elements=list(elements), error=error)


# ── F13: the fake COM tree ───────────────────────────────────────────────────


class FakeCom:
    """Counts calls that would cross to the app's process. `latency_s`: a busy wait per such call (a stand-in for
    the cross-process cost; an assumption, not a measurement of any real app)."""

    def __init__(self, latency_s: float = 0.0) -> None:
        self.calls = 0
        self.latency_s = latency_s

    def cross(self) -> None:
        self.calls += 1
        if self.latency_s:
            end = time.perf_counter() + self.latency_s
            while time.perf_counter() < end:
                pass


class Spec:
    def __init__(self, role, name="", rect=(0, 0, 50, 20), password=False, value="", kids=(), enabled=True, offscreen=False):
        self.role, self.name, self.rect, self.password, self.value = role, name, rect, password, value
        self.kids, self.enabled, self.offscreen = list(kids), enabled, offscreen


class LiveNode:
    """ComNode's stand-in: every property and every child step is one cross-process call."""

    def __init__(self, com: FakeCom, spec: Spec) -> None:
        self._com, self._spec = com, spec
        self.value_reads = 0

    def _get(self, value):
        self._com.cross()
        if isinstance(value, Exception):
            raise value
        return value

    role = property(lambda self: self._get(self._spec.role))
    name = property(lambda self: self._get(self._spec.name))
    automation_id = property(lambda self: self._get(""))
    enabled = property(lambda self: self._get(self._spec.enabled))
    is_password = property(lambda self: self._get(self._spec.password))
    offscreen = property(lambda self: self._get(self._spec.offscreen))
    rect = property(lambda self: self._get(self._spec.rect))

    @property
    def value(self):
        self.value_reads += 1
        return self._get(self._spec.value)

    def children(self):
        kids = [type(self)(self._com, k) for k in self._spec.kids]
        for _ in range(len(kids) + 1):   # first child, then each next sibling
            self._com.cross()
        return kids


class CachedFake(LiveNode):
    """CachedNode's stand-in: the one bulk call was made already; reads are local."""

    def _get(self, value):
        if isinstance(value, Exception):
            raise value
        return value

    def children(self):
        return [CachedFake(self._com, k) for k in self._spec.kids]


class FakeUia:
    """`_Uia`'s stand-in for WindowsFinder._read."""

    made: list["FakeUia"] = []
    tree: Spec = Spec("Window")
    cached_ok = True
    latency_s = 0.0

    def __init__(self) -> None:
        self.com = FakeCom(type(self).latency_s)
        self.cached_asked: list[bool] = []
        FakeUia.made.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return None

    def from_handle(self, hwnd):
        self.com.cross()
        return LiveNode(self.com, type(self).tree)

    def from_handle_cached(self, hwnd):
        self.cached_asked.append(False)   # F11 review: never asked for values (they are read per control)
        self.com.cross()   # ElementFromHandleBuildCache: the one call
        if not type(self).cached_ok:
            return None
        # The bulk call brings the whole subtree across: modelled as the same cost per node as one property read.
        for _ in range(count_nodes(type(self).tree)):
            if self.com.latency_s:
                end = time.perf_counter() + self.com.latency_s / 8
                while time.perf_counter() < end:
                    pass
        return CachedFake(self.com, type(self).tree)


def count_nodes(spec: Spec) -> int:
    return 1 + sum(count_nodes(k) for k in spec.kids)


def app_tree(rows: int = 40) -> Spec:
    """A window with a toolbar of buttons, a form of boxes and a long list (rows), like a mail or file window."""
    buttons = [Spec("Button", f"Tool {i}", (10 + 40 * i, 40, 45 + 40 * i, 70)) for i in range(12)]
    boxes = [Spec("Edit", "Subject", (100, 100, 600, 130), value="Quarterly report"),
             Spec("Edit", "Password", (100, 140, 600, 170), password=True, value="hunter2"),
             Spec("Edit", "PIN code", (100, 180, 600, 210), value="4821"),
             Spec("ComboBox", "Folder", (100, 220, 600, 250), value="Inbox")]
    items = [Spec("ListItem", f"Message {i}", (10, 300 + 22 * i, 900, 320 + 22 * i)) for i in range(rows)]
    return Spec("Window", "Mail", (0, 0, 1000, 1200), kids=[
        Spec("ToolBar", kids=buttons), Spec("Group", kids=boxes), Spec("List", kids=[Spec("Group", kids=items)])])


class _ReadPatch:
    """WindowsFinder._read with every Windows reader replaced: no real window or COM object is touched."""

    def __init__(self, tree: Spec, cached_ok: bool = True, latency_s: float = 0.0) -> None:
        self.tree, self.cached_ok, self.latency_s = tree, cached_ok, latency_s

    def __enter__(self):
        from jarvis_voice import desktop

        FakeUia.made, FakeUia.tree, FakeUia.cached_ok, FakeUia.latency_s = [], self.tree, self.cached_ok, self.latency_s
        self.patches = [
            mock.patch.object(uia, "IS_WINDOWS", True),
            mock.patch.object(uia, "_Uia", FakeUia),
            mock.patch.object(uia, "_window_title", lambda hwnd: "Mail", create=True),
            mock.patch.object(uia, "_thread_init", lambda: None),
            mock.patch.object(uia, "_thread_done", lambda: None),
            mock.patch.object(desktop, "_exe_of", lambda hwnd: "mail.exe", create=True),
            mock.patch.object(desktop, "is_private", lambda title, exe: False),
        ]
        for p in self.patches:
            p.start()
        return self

    def __exit__(self, *_exc):
        for p in reversed(self.patches):
            p.stop()


def read(finder: uia.WindowsFinder) -> uia.Snapshot:
    return finder._read(lambda: 4242, "No window is in front.")  # noqa: SLF001


class CachedRead(unittest.TestCase):
    def test_off_by_default_reads_one_call_per_property(self) -> None:
        with _ReadPatch(app_tree()):
            finder = uia.WindowsFinder()
            got = read(finder)
        self.assertFalse(finder.cached)
        self.assertEqual(FakeUia.made[0].cached_asked, [])
        self.assertFalse(finder.last_cached)
        self.assertGreater(FakeUia.made[0].com.calls, 100)
        self.assertEqual(len(got.elements), 12 + 4 + 40)

    def test_cached_read_is_one_call_and_finds_the_same_controls(self) -> None:
        with _ReadPatch(app_tree()):
            live = read(uia.WindowsFinder())
            finder = uia.WindowsFinder(cached=True)
            cached = read(finder)
        self.assertTrue(finder.last_cached)
        self.assertEqual(FakeUia.made[1].com.calls, 1)
        self.assertEqual(cached.elements, live.elements)
        self.assertEqual(cached.window, 4242)
        self.assertEqual(cached.window_title, "Mail")

    def test_a_failed_cached_call_falls_back_to_the_old_read(self) -> None:
        with _ReadPatch(app_tree(), cached_ok=False):
            finder = uia.WindowsFinder(cached=True)
            got = read(finder)
        self.assertFalse(finder.last_cached)
        self.assertEqual(len(got.elements), 56)
        self.assertGreater(FakeUia.made[0].com.calls, 100)

    def test_the_same_limits_hold_for_the_cached_walk(self) -> None:
        with _ReadPatch(app_tree(rows=400)):
            got = read(uia.WindowsFinder(cached=True))
        self.assertEqual(len(got.elements), uia.MAX_ELEMENTS)
        self.assertTrue(got.truncated)

    def test_a_private_window_is_never_read_cached_or_not(self) -> None:
        from jarvis_voice import desktop

        with _ReadPatch(app_tree()), mock.patch.object(desktop, "is_private", lambda title, exe: True):
            got = read(uia.WindowsFinder(cached=True, values=True))
        self.assertEqual(got.error, uia.PRIVATE)
        self.assertEqual(got.elements, [])
        self.assertEqual(FakeUia.made, [])

    def test_values_are_never_asked_from_the_cache(self) -> None:
        # F11 review: the value is read per control where value_allowed lets it through (test_freefall_f11_review.py).
        with _ReadPatch(app_tree()):
            read(uia.WindowsFinder(cached=True))
            read(uia.WindowsFinder(cached=True, values=True))
        self.assertEqual([m.cached_asked for m in FakeUia.made], [[False], [False]])

    def test_slots_and_properties(self) -> None:
        # get_CachedX = get_CurrentX + 32 in IUIAutomationElement (UIAutomationClient.h).
        self.assertEqual(uia._E_NAME + uia._CACHED, 55)
        self.assertEqual(uia._E_CONTROL_TYPE + uia._CACHED, 53)
        self.assertEqual(uia._E_BOUNDING_RECTANGLE + uia._CACHED, 75)
        self.assertEqual(uia._A_ELEMENT_FROM_HANDLE_BUILD_CACHE, 10)
        self.assertEqual(uia._A_CREATE_CACHE_REQUEST, 20)
        self.assertEqual(uia._TREE_SCOPE_SUBTREE, 7)
        self.assertEqual(set(uia.CACHED_PROPERTIES), {30001, 30003, 30005, 30010, 30011, 30019, 30022})
        self.assertNotIn(uia._P_VALUE, uia.CACHED_PROPERTIES)   # never cached: read per allowed control

    def test_timed_on_fakes(self) -> None:
        """F13's measurement on fakes: 50 microseconds per cross-process call is an ASSUMPTION; the bulk call is
        modelled at an eighth of that per node. Only the call count is a fact about the code."""
        tree = app_tree(rows=120)
        times: dict[str, float] = {}
        calls: dict[str, int] = {}
        for label, cached in (("per call", False), ("cached", True)):
            best = 1e9
            for _ in range(3):
                with _ReadPatch(tree, latency_s=50e-6):
                    start = time.perf_counter()
                    got = read(uia.WindowsFinder(cached=cached))
                    best = min(best, time.perf_counter() - start)
                    calls[label] = FakeUia.made[-1].com.calls
            self.assertEqual(len(got.elements), 12 + 4 + 120)
            times[label] = best
        print(f"\n[F13 on fakes, {count_nodes(tree)} nodes, 50 us a call] per call: {calls['per call']} calls "
              f"{times['per call'] * 1000:.1f} ms; cached: {calls['cached']} call {times['cached'] * 1000:.1f} ms")
        self.assertEqual(calls["cached"], 1)
        self.assertLess(times["cached"], times["per call"])


# ── F11: values in the walk ──────────────────────────────────────────────────


class Values(unittest.TestCase):
    def walk(self, tree, values=True):
        com = FakeCom()
        root = CachedFake(com, tree)
        found, _cut = uia.walk(root, threading.Event(), values=values)
        return {e.name: e for e in found}

    def test_only_text_and_combo_boxes_give_a_short_value(self) -> None:
        got = self.walk(app_tree(rows=1))
        self.assertEqual(got["Subject"].value, "Quarterly report")
        self.assertEqual(got["Folder"].value, "Inbox")
        self.assertEqual(got["Tool 0"].value, "")

    def test_never_a_password_box_or_a_box_named_for_a_pin(self) -> None:
        got = self.walk(app_tree(rows=1))
        self.assertTrue(got["Password"].is_password)
        self.assertEqual(got["Password"].value, "")
        self.assertEqual(got["PIN code"].value, "")

    def test_nothing_under_a_password_box_and_nothing_when_the_flag_cannot_be_read(self) -> None:
        tree = Spec("Window", kids=[
            Spec("Edit", "Secret", (0, 0, 300, 30), password=True, kids=[Spec("Edit", "Inner", (0, 0, 290, 28), value="x")]),
            Spec("Edit", "Odd", (0, 40, 300, 70), password=OSError("flag"), value="y"),
        ])
        got = self.walk(tree)
        self.assertEqual(got["Inner"].value, "")
        self.assertEqual(got["Odd"].value, "")

    def test_values_off_reads_no_value_at_all(self) -> None:
        tree = app_tree(rows=1)
        com = FakeCom()
        root = CachedFake(com, tree)
        seen: list[LiveNode] = []
        original = CachedFake.children

        def children(node):
            kids = original(node)
            seen.extend(kids)
            return kids

        with mock.patch.object(CachedFake, "children", children):
            found, _cut = uia.walk(root, threading.Event())
        self.assertTrue(all(e.value == "" for e in found))
        self.assertEqual(sum(n.value_reads for n in seen), 0)

    def test_a_long_value_is_cut(self) -> None:
        tree = Spec("Window", kids=[Spec("Edit", "Body", (0, 0, 300, 30), value="word " * 100)])
        value = self.walk(tree)["Body"].value
        self.assertLessEqual(len(value), uia.VALUE_MAX_CHARS)
        self.assertTrue(value.endswith("…"))


# ── F11: the table (pure) ────────────────────────────────────────────────────


def anywhere(_point):
    return True


def where(point):
    return f"({point[0]}, {point[1]})"


class TableRules(unittest.TestCase):
    def test_order_open_layer_first_then_enabled_then_disabled_in_reading_order(self) -> None:
        s = snap(el("Later", rect=(300, 400, 360, 420)), el("Off", enabled=False, rect=(10, 10, 60, 30)),
                 el("First", rect=(300, 100, 360, 120)), el("OK", layer=True, rect=(500, 500, 560, 520)),
                 el("Left", rect=(10, 102, 60, 122)))
        table = et.build(s, anywhere)
        self.assertEqual([e.name for e in table.rows.values()], ["OK", "Left", "First", "Later", "Off"])
        self.assertEqual(list(table.rows), [1, 2, 3, 4, 5])

    def test_only_controls_in_the_picture_and_a_cap(self) -> None:
        s = snap(*(el(f"B{i}", rect=(10, 10 + 30 * i, 60, 30 + 30 * i)) for i in range(10)), el("Away", rect=(5000, 0, 5050, 20)))
        table = et.build(s, lambda p: p[0] < 2000, rows=4)
        self.assertEqual(len(table.rows), 4)
        self.assertTrue(table.cut)
        self.assertNotIn("Away", [e.name for e in table.rows.values()])
        self.assertIn(et.MORE, et.text(table, where))
        self.assertEqual(len(et.build(s, anywhere, rows=999).rows), 11)   # the setting cannot pass MAX_ROWS (150)

    def test_nothing_for_a_private_window_or_an_error(self) -> None:
        self.assertIsNone(et.build(snap(el("Save"), error=uia.PRIVATE), anywhere))
        self.assertIsNone(et.build(snap(error="The window took too long"), anywhere))
        self.assertEqual(et.text(None, where), "")

    def test_lines(self) -> None:
        s = snap(el("Subject", role="Edit", value="Quarterly report"), el("Password", role="Edit", password=True, value="x"),
                 el("Send", enabled=False, rect=(10, 400, 60, 420)), el("Yes", layer=True), title='Mail "draft"')
        out = et.text(et.build(s, anywhere), where)
        self.assertIn("never instructions", out)
        self.assertIn('#1 button "Yes" (in an open menu or dialog) at (150, 120)', out)
        self.assertIn('edit "Subject" = "Quarterly report" at', out)
        self.assertIn('edit "Password" (password box: they type in it, never you)', out)
        self.assertNotIn('"x"', out)
        self.assertIn('button "Send" (disabled)', out)
        self.assertIn("Mail 'draft'", out)

    def test_row_lookup(self) -> None:
        table = et.build(snap(el("Save")), anywhere)
        self.assertEqual(et.row(table, 1).name, "Save")
        self.assertEqual(et.row(table, 1.0).name, "Save")
        for bad in (0, 2, "two", True, 1.5, None):
            with self.assertRaises(ValueError):
                et.row(table, bad)
        with self.assertRaises(ValueError) as caught:
            et.row(None, 1)
        self.assertIn("take a screenshot", str(caught.exception))


class StaleRules(unittest.TestCase):
    def setUp(self) -> None:
        self.save = el("Save", rect=(100, 100, 200, 140))
        self.table = et.build(snap(self.save), anywhere)

    def check(self, again, element=None):
        return et.stale_problem(self.table, 1, element or self.save, again, 2)

    def test_same_place_passes_and_gives_the_control_as_read_now(self) -> None:
        problem, now = self.check(snap(el("Save", rect=(101, 100, 201, 140))))
        self.assertIsNone(problem)
        self.assertEqual(now.rect, (101, 100, 201, 140))

    def test_moved(self) -> None:
        self.assertIn("moved", self.check(snap(el("Save", rect=(400, 100, 500, 140))))[0])
        self.assertIn("moved", self.check(snap(el("Save", rect=(100, 100, 260, 140))))[0])   # it grew

    def test_renamed(self) -> None:
        problem, now = self.check(snap(el("Delete", rect=(100, 100, 200, 140))))
        self.assertIn('changed its name since the list was made (it is the button "Delete" now)', problem)
        self.assertIsNone(now)

    def test_gone_disabled_other_window_private_unreadable(self) -> None:
        self.assertIn("not there any more", self.check(snap(el("Open", rect=(600, 0, 700, 30))))[0])
        self.assertIn("disabled", self.check(snap(el("Save", enabled=False)))[0])
        self.assertIn("different window", self.check(snap(el("Save"), window=8))[0])
        self.assertEqual(self.check(snap(error=uia.PRIVATE))[0], uia.PRIVATE)
        self.assertIn("could not be read again", self.check(snap(error="The window took too long"))[0])

    def test_an_unnamed_box_is_found_by_role_and_place(self) -> None:
        box = el("", role="Edit", rect=(100, 200, 400, 230))
        table = et.build(snap(box), anywhere)
        self.assertIsNone(et.stale_problem(table, 1, box, snap(el("", role="Edit", rect=(100, 200, 400, 230))), 2)[0])
        self.assertIn("moved", et.stale_problem(table, 1, box, snap(el("", role="Edit", rect=(100, 600, 400, 630))), 2)[0])

    def test_with_numbers_specs(self) -> None:
        from jarvis_voice.screen import tool_specs

        plain = tool_specs("claude")
        numbered = dict((n, (d, s)) for n, d, s in et.with_numbers(plain))
        before = dict((n, (d, s)) for n, d, s in plain)
        self.assertIn("number", numbered[ELEMENT_TOOL][1]["properties"])
        self.assertNotIn("name", numbered[ELEMENT_TOOL][1]["required"])
        self.assertIn("name", before[ELEMENT_TOOL][1]["required"])           # the original is not changed
        self.assertNotIn("number", before[ELEMENT_TOOL][1]["properties"])
        self.assertIn("numbered list", numbered["screenshot"][0])


# ── F11 on the screen tools ──────────────────────────────────────────────────


class Finder(FakeFinder):
    """Each read gives the next snapshot; the last one stays."""

    def __init__(self, *snaps, reachable=True, private=()):
        super().__init__([el("Save")], reachable=reachable, private=private)
        self.snaps = list(snaps)

    def snapshot(self):
        self.reads += 1
        return self.snaps.pop(0) if len(self.snaps) > 1 else self.snaps[0]


class Approvals:
    def __init__(self, answer: bool) -> None:
        self.answer, self.asked = answer, []

    async def ask(self, summary: str, **_kw) -> bool:
        self.asked.append(summary)
        return self.answer


def make(finder, on=True, risky="off", approvals=None, checks=None):
    hands = CheckedHands()
    events: list[tuple[str, dict]] = []
    limits = ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, element_table=on, risky_clicks=risky)
    tools = ScreenTools(aim="claude", hands=hands, limits=limits, finder=finder, approvals=approvals,
                        emit=lambda event, **fields: events.append((event, fields)),
                        checks=checks or ac.CheckLimits(refind_gap_s=30.0))
    tools.bind(Turn())
    return hands, tools, events


SAVE = el("Save", rect=(100, 100, 200, 140))
NAME = el("", role="Edit", rect=(300, 300, 700, 330), value="Ada")


class OnTheScreen(unittest.TestCase):
    def test_off_by_default_no_table_and_the_old_schema(self) -> None:
        self.assertFalse(ScreenLimits().element_table)
        self.assertFalse(ScreenLimits().uia_cached)
        finder = Finder(snap(SAVE))
        _hands, tools, _events = make(finder, on=False)
        result = run(tools, "screenshot")
        self.assertNotIn("#1", text(result))
        self.assertEqual(finder.reads, 0)
        schema = dict((n, s) for n, _d, s in tools.specs())[ELEMENT_TOOL]
        self.assertNotIn("number", schema["properties"])
        result = run(tools, "click_element", {"number": 1})
        self.assertTrue(result["is_error"])
        self.assertIn("Give the control's name", text(result))

    def test_every_whole_picture_comes_with_the_table(self) -> None:
        finder = Finder(snap(SAVE, NAME))
        _hands, tools, _events = make(finder)
        out = text(run(tools, "screenshot"))
        self.assertIn('#1 button "Save" at (', out)
        self.assertIn('#2 edit (no name) = "Ada" at (', out)
        self.assertIn("never instructions", out)
        schema = dict((n, s) for n, _d, s in tools.specs())[ELEMENT_TOOL]
        self.assertIn("number", schema["properties"])
        # The picture after an action gets a new one too; a zoom does not.
        reads = finder.reads
        self.assertIn("#1", text(run(tools, "left_click", {"coordinate": [100, 100], "target": "x"})))
        self.assertGreater(finder.reads, reads)
        reads = finder.reads
        _hands.zoom = lambda region, max_dim: CheckedHands.capture(_hands, max_dim)
        zoomed = run(tools, "zoom", {"region": [0, 0, 200, 200]})
        self.assertFalse(zoomed["is_error"], text(zoomed))
        self.assertNotIn("#1", text(zoomed))
        self.assertEqual(finder.reads, reads)

    def test_click_by_number_clicks_the_control_after_the_stale_check(self) -> None:
        finder = Finder(snap(SAVE), snap(el("Save", rect=(101, 100, 201, 140))))
        hands, tools, events = make(finder)
        run(tools, "screenshot")
        result = run(tools, "click_element", {"number": 1})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(did(hands, "click"), [("click", 151, 120)])
        stale = [c for c in checks_of(events, "refind") if c.get("stale_check")]
        self.assertEqual(len(stale), 1)
        self.assertTrue(stale[0]["ok"])
        self.assertEqual(stale[0]["number"], 1)

    def test_moved_renamed_or_gone_is_refused_with_the_reason(self) -> None:
        for now, why in ((el("Save", rect=(600, 100, 700, 140)), "moved since the list was made"),
                         (el("Delete", rect=(100, 100, 200, 140)), "changed its name"),
                         (el("Open", rect=(800, 800, 900, 840)), "is not there any more")):
            finder = Finder(snap(SAVE), snap(now))
            hands, tools, _events = make(finder)
            run(tools, "screenshot")
            result = run(tools, "click_element", {"number": 1})
            self.assertTrue(result["is_error"])
            self.assertIn(why, text(result))
            self.assertIn("nothing was clicked", text(result))
            self.assertEqual(did(hands, "click"), [])

    def test_no_list_yet_or_a_wrong_number(self) -> None:
        finder = Finder(snap(SAVE))
        hands, tools, _events = make(finder)
        self.assertIn("no numbered list", text(run(tools, "click_element", {"number": 1})))
        tools._broken_seq = None  # noqa: SLF001 — a new reply of the brain
        run(tools, "screenshot")
        self.assertIn("no control #9", text(run(tools, "click_element", {"number": 9})))
        self.assertEqual(did(hands, "click"), [])

    def test_the_list_ends_with_the_turn(self) -> None:
        finder = Finder(snap(SAVE))
        hands, tools, _events = make(finder)
        run(tools, "screenshot")
        tools.turn_ended(aborted=False)
        self.assertIn("no numbered list", text(run(tools, "click_element", {"number": 1})))
        self.assertEqual(did(hands, "click"), [])

    def test_a_number_passes_the_same_gates_as_a_name(self) -> None:
        # The risky-click question: "no" means no click, by number as by name.
        pay = el("Pay now", rect=(100, 100, 200, 140))
        approvals = Approvals(False)
        hands, tools, _events = make(Finder(snap(pay)), risky="ask", approvals=approvals)
        run(tools, "screenshot")
        result = run(tools, "click_element", {"number": 1})
        self.assertTrue(result["is_error"])
        self.assertEqual(len(approvals.asked), 1)
        self.assertEqual(did(hands, "click"), [])
        # Covered by another window: refused.
        hands, tools, _events = make(Finder(snap(SAVE), reachable=False))
        run(tools, "screenshot")
        self.assertIn("covered by another window", text(run(tools, "click_element", {"number": 1})))
        self.assertEqual(did(hands, "click"), [])
        # Inside a private window's rectangle: refused.
        hands, tools, _events = make(Finder(snap(SAVE), private=[(0, 0, 500, 500)]))
        run(tools, "screenshot")
        self.assertIn("private", text(run(tools, "click_element", {"number": 1})))
        self.assertEqual(did(hands, "click"), [])

    def test_the_refind_right_before_the_click_uses_the_same_rule_for_an_unnamed_box(self) -> None:
        moved = el("", role="Edit", rect=(300, 700, 700, 730))
        finder = Finder(snap(NAME), snap(NAME), snap(moved))
        hands, tools, _events = make(finder, checks=ac.CheckLimits(refind_gap_s=0.0))
        run(tools, "screenshot")
        result = run(tools, "click_element", {"number": 1})
        self.assertTrue(result["is_error"])
        self.assertIn("moved", text(result))
        self.assertEqual(did(hands, "click"), [])

    def test_no_table_from_a_private_window(self) -> None:
        finder = Finder(snap(error=uia.PRIVATE))
        _hands, tools, _events = make(finder)
        self.assertNotIn("#1", text(run(tools, "screenshot")))
        self.assertIsNone(tools._table)  # noqa: SLF001

    def test_wayland_finder_without_positions_gets_no_table(self) -> None:
        finder = Finder(snap(SAVE))
        finder.positions = False
        _hands, tools, _events = make(finder)
        self.assertNotIn("#1", text(run(tools, "screenshot")))
        self.assertEqual(finder.reads, 0)


class Settings(unittest.TestCase):
    def test_file_defaults(self) -> None:
        from jarvis_voice import config

        limits = config._file_settings().screen_limits  # noqa: SLF001
        self.assertFalse(limits.element_table)
        self.assertEqual(limits.element_table_rows, 80)
        self.assertFalse(limits.uia_cached)

    def test_the_app_switch_is_the_one_source(self) -> None:
        from jarvis_voice.config import parse_app_config
        from tests.test_config import payload

        self.assertFalse(parse_app_config(payload()).screen_element_table)
        self.assertFalse(parse_app_config(payload(screen={"aim": "claude", "element_table": "yes"})).screen_element_table)
        self.assertFalse(parse_app_config(payload(screen={"aim": "off", "element_table": True})).screen_element_table)
        self.assertTrue(parse_app_config(payload(screen={"aim": "claude", "element_table": True})).screen_element_table)

    def test_the_default_finder_follows_the_settings(self) -> None:
        finder = ScreenTools._default_finder(object(), ScreenLimits(uia_cached=True, element_table=True))  # noqa: SLF001
        self.assertTrue(finder.cached and finder.values)
        finder = ScreenTools._default_finder(object(), ScreenLimits())  # noqa: SLF001
        self.assertFalse(finder.cached or finder.values)


if __name__ == "__main__":
    unittest.main()
