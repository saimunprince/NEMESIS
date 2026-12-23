"""Review fixes for FREEFALL_AUDIT.md F11 (numbered control table) and F13 (one cached UI Automation read).

1. SA-02: with the table on, a screen result that carries the table carries screen text (control names and box
   values), so the turn counts as "text read off the screen" (taint.SCREEN_TEXT) and screen typing / key presses
   ask, as after read_screen_text. With the table off the 9 Dec owner rule ("the screen alone" does not gate
   typing) is unchanged.
2. The cached read never asks UI Automation to copy every control's VALUE into the process: the value is read per
   control, only where `value_allowed` lets it through.
3. A cached read that runs past the time limit falls back to the old, capped walk (and that window is then read
   the old way).
4. A table read for a call that was stopped is dropped (the epoch is taken when the call starts).

No real UI Automation, COM object, window, screen, mouse, keyboard, model or network: fakes only.
"""

from __future__ import annotations

import time
import unittest
from unittest import mock

from jarvis_voice import taint, uia
from tests import test_sa_fixes as sa   # the module, not the class: its own tests are not collected here again
from tests.test_freefall_f11_f13 import (
    NAME, SAVE, CachedFake, FakeUia, Finder, _ReadPatch, app_tree, make, read, snap,
)
from tests.test_screen_checks import run, text


# ── 1. SA-02: a table-bearing screen result taints as screen text ───────────


class TableTaint(unittest.TestCase):
    setUp = sa.BrainGates.setUp
    brain = sa.BrainGates.brain
    decide = sa.BrainGates.decide

    def screen_brain(self, on: bool):
        brain = self.brain()
        _hands, tools, _events = make(Finder(snap(SAVE, NAME)), on=on)
        brain._screen = tools  # noqa: SLF001
        return brain, tools

    def test_typing_after_a_table_bearing_screenshot_asks(self) -> None:
        brain, _tools = self.screen_brain(on=True)
        self.assertEqual(self.decide(brain, "mcp__computer__screenshot", {}), (True, ""))
        self.assertIn(taint.SCREEN_TEXT, brain._taint)  # noqa: SLF001
        self.assertEqual(self.decide(brain, "mcp__computer__type", {"text": "hello"}), (False, taint.REFUSED))
        self.assertEqual(self.decide(brain, "mcp__computer__key", {"text": "enter"}), (False, taint.REFUSED))
        self.assertEqual(len(self.channel.sent), 2)
        self.assertIn("text read off the screen", self.channel.sent[0]["summary"])

    def test_an_action_whose_picture_carries_the_table_taints_too(self) -> None:
        brain, _tools = self.screen_brain(on=True)
        self.decide(brain, "mcp__computer__left_click", {"coordinate": [10, 10]})
        self.assertIn(taint.SCREEN_TEXT, brain._taint)  # noqa: SLF001

    def test_a_zoom_carries_no_table_and_keeps_the_owner_rule(self) -> None:
        brain, _tools = self.screen_brain(on=True)
        self.decide(brain, "mcp__computer__zoom", {"region": [0, 0, 10, 10]})
        self.assertEqual(brain._taint, [taint.SCREEN])  # noqa: SLF001

    def test_table_off_keeps_the_owner_rule(self) -> None:
        brain, _tools = self.screen_brain(on=False)
        self.assertEqual(self.decide(brain, "mcp__computer__screenshot", {}), (True, ""))
        self.assertEqual(brain._taint, [taint.SCREEN])  # noqa: SLF001
        self.assertEqual(self.decide(brain, "mcp__computer__type", {"text": "hello"}), (True, ""))
        self.assertEqual(self.channel.sent, [])

    def test_a_screen_that_cannot_answer_counts_as_screen_text(self) -> None:
        brain = self.brain()

        class Broken:
            def table_in_result(self, name):
                raise RuntimeError("x")

        brain._screen = Broken()  # noqa: SLF001
        self.decide(brain, "mcp__computer__screenshot", {})
        self.assertIn(taint.SCREEN_TEXT, brain._taint)  # noqa: SLF001

    def test_the_screen_session_says_which_results_carry_the_table(self) -> None:
        _hands, on, _events = make(Finder(snap(SAVE)), on=True)
        _hands, off, _events = make(Finder(snap(SAVE)), on=False)
        self.assertTrue(on.table_in_result("mcp__computer__screenshot"))
        self.assertTrue(on.table_in_result("mcp__computer__left_click"))
        self.assertFalse(on.table_in_result("mcp__computer__zoom"))
        self.assertFalse(off.table_in_result("mcp__computer__screenshot"))


# ── 4. A stopped call gets no table ──────────────────────────────────────────


class StoppedCall(unittest.TestCase):
    def test_a_stop_during_the_call_drops_the_table(self) -> None:
        finder = Finder(snap(SAVE))
        _hands, tools, _events = make(finder)
        real = tools._call  # noqa: SLF001

        async def stopped(name, args):
            result = await real(name, args)
            tools.stop()   # Stop / the emergency stop while the call ran
            return result

        with mock.patch.object(tools, "_call", stopped):
            out = run(tools, "screenshot")
        self.assertNotIn("#1", text(out))
        self.assertIsNone(tools._table)  # noqa: SLF001

    def test_a_call_that_was_not_stopped_still_gets_it(self) -> None:
        _hands, tools, _events = make(Finder(snap(SAVE)))
        self.assertIn("#1", text(run(tools, "screenshot")))
        self.assertIsNotNone(tools._table)  # noqa: SLF001


# ── 2. The cache request never carries the VALUE property ────────────────────


class _Com:
    """`uia._method` / `uia._release` stand-ins: records every COM call by slot, touches no real object."""

    def __init__(self) -> None:
        self.calls: list[tuple[int, int, tuple]] = []
        self.released: list[int] = []

    def method(self, ptr, slot, *_argtypes):
        def call(*args):
            self.calls.append((ptr, slot, args))
            if ptr == 1 and slot == uia._A_CREATE_CACHE_REQUEST:  # noqa: SLF001
                args[0]._obj.value = 0x100
            if ptr == 1 and slot == uia._A_ELEMENT_FROM_HANDLE_BUILD_CACHE:  # noqa: SLF001
                args[2]._obj.value = 0x200
            return 0
        return call

    def added(self) -> list[int]:
        return [args[0] for ptr, slot, args in self.calls if ptr == 0x100 and slot == uia._C_ADD_PROPERTY]  # noqa: SLF001


@unittest.skipUnless(uia.IS_WINDOWS, "ctypes COM types exist on Windows only")
class CacheRequest(unittest.TestCase):
    def build(self, **kwargs):
        com = _Com()
        reader = uia._Uia()  # noqa: SLF001 — never entered: no real COM object is made
        reader._uia = 1  # noqa: SLF001
        with mock.patch.object(uia, "_method", com.method), mock.patch.object(uia, "_release", com.released.append):
            node = reader.from_handle_cached(4242, **kwargs)
        return com, node

    def test_the_value_property_is_never_cached(self) -> None:
        com, node = self.build()
        self.assertIsInstance(node, uia.CachedNode)
        self.assertEqual(com.added(), list(uia.CACHED_PROPERTIES))
        self.assertNotIn(30045, com.added())
        self.assertNotIn(30045, uia.CACHED_PROPERTIES)

    def test_a_cached_node_reads_its_value_now_not_from_the_cache(self) -> None:
        asked: list[tuple[int, int, int]] = []
        node = uia.CachedNode(uia._Uia(), 0x300)  # noqa: SLF001
        with mock.patch.object(uia, "_variant_text", lambda ptr, slot, prop: asked.append((ptr, slot, prop)) or "x"):
            self.assertEqual(node.value, "x")
        self.assertEqual(asked, [(0x300, uia._E_GET_CURRENT_PROPERTY, 30045)])  # noqa: SLF001


class CountedCached(CachedFake):
    """A cached node that counts whose value was asked."""

    asked: list[str] = []

    @property
    def value(self):
        CountedCached.asked.append(self._spec.name)
        return self._spec.value

    def children(self):
        return [CountedCached(self._com, k) for k in self._spec.kids]


class CountingUia(FakeUia):
    def from_handle_cached(self, hwnd):
        self.cached_asked.append(True)
        self.com.cross()
        return CountedCached(self.com, type(self).tree)


class ValuesPerControl(unittest.TestCase):
    def test_only_allowed_controls_are_asked_for_a_value(self) -> None:
        CountedCached.asked = []
        with _ReadPatch(app_tree()), mock.patch.object(uia, "_Uia", CountingUia):
            got = read(uia.WindowsFinder(cached=True, values=True))
        # Subject (text box) and Folder (combo box); never the password box or the box named for a PIN.
        self.assertEqual(sorted(CountedCached.asked), ["Folder", "Subject"])
        self.assertEqual({e.name: e.value for e in got.elements if e.value}, {"Subject": "Quarterly report", "Folder": "Inbox"})

    def test_the_cached_call_takes_no_values_switch(self) -> None:
        with _ReadPatch(app_tree()):
            read(uia.WindowsFinder(cached=True, values=True))
        self.assertEqual(FakeUia.made[0].cached_asked, [False])


# ── 3. A cached read past the time limit falls back to the capped walk ───────


class SlowCachedUia(FakeUia):
    delay_s = 0.6

    def from_handle_cached(self, hwnd):
        self.cached_asked.append(False)
        time.sleep(type(self).delay_s)   # the one bulk call of a huge window: longer than the time limit
        return CachedFake(self.com, type(self).tree)


class SlowCachedRead(unittest.TestCase):
    def test_a_timed_out_cached_read_falls_back_and_the_window_is_then_read_the_old_way(self) -> None:
        with _ReadPatch(app_tree()), mock.patch.object(uia, "_Uia", SlowCachedUia), \
                mock.patch.object(uia, "SNAPSHOT_TIMEOUT_S", 0.2):
            finder = uia.WindowsFinder(cached=True)
            got = read(finder)
            self.assertEqual(len(got.elements), 56)
            self.assertIsNone(got.error)
            self.assertFalse(finder.last_cached)
            made = len(FakeUia.made)
            again = read(finder)
        self.assertEqual(len(again.elements), 56)
        self.assertEqual([m.cached_asked for m in FakeUia.made[made:]], [[]])   # no second slow cached call

    def test_a_fast_cached_read_is_unchanged(self) -> None:
        with _ReadPatch(app_tree()):
            finder = uia.WindowsFinder(cached=True)
            got = read(finder)
        self.assertTrue(finder.last_cached)
        self.assertEqual(len(got.elements), 56)
        self.assertEqual(len(FakeUia.made), 1)


if __name__ == "__main__":
    unittest.main()
