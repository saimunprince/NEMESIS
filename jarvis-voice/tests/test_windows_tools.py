"""Window and app tools (windows_tools.py) with a fake Win32 layer.

No real window is moved, focused or closed, no key is pressed and no app is started: the
backend, the app list and the approval banner are stand-ins. One read-only smoke test
enumerates the real monitors and windows on Windows (nothing is changed, nothing is printed).
"""

from __future__ import annotations

import asyncio
import os
import struct
import tempfile
import unittest
from dataclasses import replace
from unittest import mock

from jarvis_voice import approval, desktop, safety, skill_perms, taint, unheard
from jarvis_voice import windows_tools as wt
from jarvis_voice.config import SCREEN_TOOL_NAMES, ScreenLimits

SCREEN1 = desktop.Screen(1, 0, 0, 1920, 1080, True)
SCREEN2 = desktop.Screen(2, 1920, 0, 1920, 1080, False)
MONITORS = [wt.Monitor(SCREEN1, (0, 0, 1920, 1040)), wt.Monitor(SCREEN2, (1920, 0, 3840, 1040))]
BORDER = 7  # Windows 10/11 invisible resize border, left / right / bottom


def raw(hwnd, title, exe=r"C:\Windows\notepad.exe", app="Notepad", frame=(100, 100, 900, 700), minimised=False,
        maximised=False, monitor=(0, 0), pid=None):
    outer = (frame[0] - BORDER, frame[1], frame[2] + BORDER, frame[3] + BORDER)
    return wt.RawWindow(hwnd=hwnd, title=title, pid=pid or hwnd * 10, exe=exe, app=app, frame=frame, outer=outer,
                        minimised=minimised, maximised=maximised, monitor=monitor)


class FakeBackend:
    def __init__(self, windows, front=0):
        self.wins = {w.hwnd: w for w in windows}
        self.order = [w.hwnd for w in windows]
        self.front = front
        self.calls: list[tuple] = []
        self.focus_ok = [True]        # answers to successive bring_to_front calls
        self.obey_show = True
        self.obey_place = True
        self.closes = True
        self.started_window = None    # a RawWindow that appears after start()
        self.start_error = None
        self.hung: set[int] = set()   # windows Windows reports as not responding

    def responding(self, hwnd):
        return hwnd not in self.hung

    def windows(self):
        return [self.wins[h] for h in self.order if h in self.wins]

    def monitors(self):
        return list(MONITORS)

    def foreground(self):
        return self.front

    def exists(self, hwnd):
        return hwnd in self.wins

    def show(self, hwnd, how):
        self.calls.append(("show", hwnd, how))
        if self.obey_show and hwnd in self.wins:
            w = self.wins[hwnd]
            self.wins[hwnd] = replace(w, minimised=how == "minimise", maximised=how == "maximise")
        return True

    def bring_to_front(self, hwnd, firm):
        self.calls.append(("front", hwnd, firm))
        ok = self.focus_ok.pop(0) if self.focus_ok else False
        if ok:
            self.front = hwnd
        return ok

    def place(self, hwnd, outer):
        self.calls.append(("place", hwnd, outer))
        if self.obey_place and hwnd in self.wins:
            frame = (outer[0] + BORDER, outer[1], outer[2] - BORDER, outer[3] - BORDER)
            corner = (1920, 0) if frame[0] >= 1920 else (0, 0)
            self.wins[hwnd] = replace(self.wins[hwnd], frame=frame, outer=outer, monitor=corner)
        return True

    def post_close(self, hwnd):
        self.calls.append(("close", hwnd))
        if self.closes:
            self.wins.pop(hwnd, None)
        return True

    def start(self, target):
        self.calls.append(("start", target))
        if self.start_error:
            raise self.start_error
        if self.started_window is not None:
            self.wins[self.started_window.hwnd] = self.started_window
            self.order.insert(0, self.started_window.hwnd)
            self.front = self.started_window.hwnd


class FakeApprovals:
    def __init__(self, answer=True):
        self.answer = answer
        self.asked: list[tuple[str, str]] = []
        self.during = None   # called while "the user decides"

    async def ask(self, summary, cid="", taint=""):
        self.asked.append((summary, taint))
        if self.during:
            self.during()
        return self.answer


class FakeCatalog:
    def __init__(self, apps=(), shortcuts=None, existing=()):
        self._apps = list(apps)
        self._shortcuts = dict(shortcuts or {})
        self._existing = set(existing)

    def apps(self):
        return list(self._apps)

    def shortcut(self, path):
        return self._shortcuts.get(path)

    def exists(self, path):
        return path in self._existing


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now

    async def sleep(self, seconds):
        self.now += seconds


def ASKING() -> bool:  # approvals mode "ask" (approval.py): not full trust
    return False


def make(windows=None, front=0, catalog=None, approvals=None, sources=(), **kwargs):
    backend = FakeBackend(windows if windows is not None else [
        raw(11, "notes.txt - Notepad"),
        raw(22, "Inbox - Google Chrome", exe=r"C:\Program Files\Google\Chrome\Application\chrome.exe", app="Google Chrome",
            frame=(2000, 50, 3000, 800), monitor=(1920, 0)),
        raw(33, "Passwords - KeePassXC", exe=r"C:\Program Files\KeePassXC\KeePassXC.exe", app="KeePassXC"),
    ], front=front or 11)
    clock = Clock()
    state = {"sources": list(sources), "epoch": 0}
    tools = wt.WindowTools(
        backend=backend, catalog=catalog or FakeCatalog(), approvals=approvals or FakeApprovals(),
        taint_sources=lambda: state["sources"], sleep=clock.sleep, clock=clock, epoch=lambda: state["epoch"], **kwargs,
    )
    return tools, backend, state


def call(tools, tool, /, **args):
    return asyncio.run(tools.call(tool, args))


def text(result):
    return result["content"][0]["text"]


# ── Registration and the existing gates ──────────────────────────────────────


class RegistrationTests(unittest.TestCase):
    def test_names_are_new_and_do_not_clash_with_the_screen_tools(self) -> None:
        names = [name for name, _d, _s in wt.tool_specs()]
        self.assertEqual(tuple(names), wt.TOOL_NAMES)
        self.assertFalse(set(names) & set(SCREEN_TOOL_NAMES))

    def test_they_sit_on_the_screen_server_so_the_existing_gates_see_them(self) -> None:
        for name in wt.TOOL_NAMES:
            full = wt.PREFIX + name
            self.assertEqual(taint.source(full, {}), taint.SCREEN)   # results count as screen content
            self.assertEqual(skill_perms.permission_for(full), "screen")   # a character without "screen" cannot use them
            self.assertEqual(safety.review_tool(full, {"window": "1"}).action, "allow")
        self.assertFalse(unheard.is_side_effect(wt.PREFIX + wt.LIST_TOOL))
        for name in wt.TOOL_NAMES[1:]:
            self.assertTrue(unheard.is_side_effect(wt.PREFIX + name))

    def test_flag_default_on_and_off_from_screen_limits(self) -> None:
        self.assertTrue(wt.enabled(None))
        self.assertTrue(wt.enabled(ScreenLimits()))
        self.assertFalse(wt.enabled(ScreenLimits(window_tools=False)))

        class Off:
            _limits = ScreenLimits(window_tools=False)

        self.assertEqual(wt.sdk_tools_for(Off()), [])

    def test_sdk_tools_are_made_for_each_name(self) -> None:
        tools, _backend, _state = make()
        made = tools.sdk_tools()
        self.assertEqual([t.name for t in made], list(wt.TOOL_NAMES))

    def test_not_supported_off_windows(self) -> None:
        tools = wt.WindowTools(backend=None)
        for name in wt.TOOL_NAMES:
            result = call(tools, name, window="1", name="x")
            self.assertTrue(result["is_error"])
            self.assertIn("not supported", text(result))

    def test_unknown_tool(self) -> None:
        tools, _b, _s = make()
        self.assertTrue(call(tools, "explode_window")["is_error"])


# ── list_windows ─────────────────────────────────────────────────────────────


class ListTests(unittest.TestCase):
    def test_lists_front_to_back_with_screen_state_and_focus(self) -> None:
        tools, _b, _s = make()
        out = text(call(tools, wt.LIST_TOOL))
        lines = out.splitlines()
        self.assertIn(wt.TITLES_NOTE, lines[0])
        self.assertIn('id 11: "notes.txt - Notepad" — Notepad (notepad.exe), screen 1, normal', lines[1])
        self.assertIn("focused", lines[1])
        self.assertIn("screen 2", lines[2])
        self.assertNotIn("focused", lines[2])

    def test_private_window_is_listed_without_its_title(self) -> None:
        tools, _b, _s = make()
        out = text(call(tools, wt.LIST_TOOL))
        self.assertIn("id 33: private window (title hidden) — KeePassXC (KeePassXC.exe)", out)
        self.assertNotIn("Passwords", out)

    def test_private_browsing_title_is_hidden_too(self) -> None:
        tools, _b, _s = make([raw(5, "Bank — Private Browsing — Mozilla Firefox", exe=r"C:\Program Files\Mozilla Firefox\firefox.exe", app="Firefox")])
        out = text(call(tools, wt.LIST_TOOL))
        self.assertNotIn("Bank", out)
        self.assertIn("private window", out)

    def test_filter_by_app(self) -> None:
        tools, _b, _s = make()
        out = text(call(tools, wt.LIST_TOOL, app="chrome"))
        self.assertIn("id 22", out)
        self.assertNotIn("id 11", out)

    def test_minimised_has_no_rectangle(self) -> None:
        tools, _b, _s = make([raw(5, "Doc", minimised=True)])
        self.assertNotIn(" at x ", text(call(tools, wt.LIST_TOOL)))

    def test_list_works_even_while_paused(self) -> None:
        tools, _b, _s = make(halted=lambda: True, latched=lambda: True)
        self.assertFalse(call(tools, wt.LIST_TOOL)["is_error"])


# ── Finding one window ───────────────────────────────────────────────────────


class MatchTests(unittest.TestCase):
    def windows(self):
        return [wt.present(r, MONITORS, 11) for r in make()[1].windows()]

    def test_by_id_title_or_app(self) -> None:
        wins = self.windows()
        self.assertEqual([w.id for w in wt.match_windows(wins, "22")], [22])
        self.assertEqual([w.id for w in wt.match_windows(wins, 22)], [22])
        self.assertEqual([w.id for w in wt.match_windows(wins, "inbox")], [22])
        self.assertEqual([w.id for w in wt.match_windows(wins, "Notepad")], [11])
        self.assertEqual(wt.match_windows(wins, True), [])

    def test_private_window_is_never_matched_by_title_words(self) -> None:
        wins = self.windows()
        self.assertEqual(wt.match_windows(wins, "Passwords"), [])
        self.assertEqual([w.id for w in wt.match_windows(wins, "keepassxc")], [33])

    def test_ambiguous_lists_the_ids(self) -> None:
        tools, _b, _s = make([raw(1, "a.txt - Notepad"), raw(2, "b.txt - Notepad")])
        out = call(tools, wt.FOCUS_TOOL, window="notepad")
        self.assertTrue(out["is_error"])
        self.assertIn("2 windows match", text(out))
        self.assertIn("id 1", text(out))
        self.assertIn("id 2", text(out))

    def test_missing_window(self) -> None:
        tools, _b, _s = make()
        self.assertIn("no open window matches", text(call(tools, wt.FOCUS_TOOL, window="999")))
        self.assertIn("say which window", text(call(tools, wt.FOCUS_TOOL, window=" ")))

    def test_private_window_actions_are_refused(self) -> None:
        tools, backend, _s = make()
        for name in (wt.FOCUS_TOOL, wt.MINIMISE_TOOL, wt.MOVE_TOOL, wt.CLOSE_TOOL):
            out = call(tools, name, window="33", screen=2, confirmed=True)
            self.assertEqual(text(out), wt.PRIVATE_REFUSED)
        self.assertEqual(backend.calls, [])


# ── focus_window ─────────────────────────────────────────────────────────────


class FocusTests(unittest.TestCase):
    def test_focus_is_checked_after_the_call(self) -> None:
        tools, backend, _s = make()
        out = call(tools, wt.FOCUS_TOOL, window="22")
        self.assertFalse(out["is_error"])
        self.assertIn("in front now", text(out))
        self.assertEqual(backend.calls, [("front", 22, False)])

    def test_refused_first_then_the_firm_try_works(self) -> None:
        tools, backend, _s = make()
        backend.focus_ok = [False, True]
        out = call(tools, wt.FOCUS_TOOL, window="22")
        self.assertFalse(out["is_error"])
        self.assertEqual(backend.calls, [("front", 22, False), ("front", 22, True)])

    def test_windows_refusal_is_reported_truthfully(self) -> None:
        tools, backend, _s = make()
        backend.focus_ok = [False, False]
        out = call(tools, wt.FOCUS_TOOL, window="22")
        self.assertTrue(out["is_error"])
        self.assertIn("did not let Jarvis" if wt.IS_WINDOWS else "did not bring", text(out))
        self.assertIn("notes.txt - Notepad", text(out))  # what is still in front
        self.assertEqual(backend.front, 11)

    def test_a_call_that_says_yes_but_does_not_change_the_foreground_is_not_trusted(self) -> None:
        tools, backend, _s = make()

        def lies(hwnd, firm):
            backend.calls.append(("front", hwnd, firm))
            return True   # says it worked, the foreground stays

        backend.bring_to_front = lies
        self.assertTrue(call(tools, wt.FOCUS_TOOL, window="22")["is_error"])

    def test_minimised_window_is_restored_first(self) -> None:
        tools, backend, _s = make([raw(11, "a - Notepad"), raw(44, "Paint", minimised=True)])
        call(tools, wt.FOCUS_TOOL, window="44")
        self.assertEqual(backend.calls[0], ("show", 44, "restore"))

    def test_already_in_front(self) -> None:
        tools, backend, _s = make()
        self.assertIn("already in front", text(call(tools, wt.FOCUS_TOOL, window="11")))
        self.assertEqual(backend.calls, [])

    def test_clears_the_show_me_ring_before_acting(self) -> None:
        cleared = []
        tools, _b, _s = make(before_act=lambda: cleared.append(1))
        call(tools, wt.FOCUS_TOOL, window="22")
        self.assertEqual(cleared, [1])

    def test_hung_window_is_not_touched(self) -> None:
        tools, backend, _s = make()
        backend.hung = {22}
        for name in (wt.FOCUS_TOOL, wt.MINIMISE_TOOL, wt.MAXIMISE_TOOL, wt.MOVE_TOOL):
            out = call(tools, name, window="22", screen=1)
            self.assertTrue(out["is_error"], name)
            self.assertIn("not responding", text(out))
        self.assertEqual(backend.calls, [])


@unittest.skipUnless(os.name == "nt", "Windows only")
class Win32RaiseTests(unittest.TestCase):
    """The firm focus try raises the window with the asynchronous SetWindowPos (a stand-in user32: nothing real moves)."""

    def test_firm_try_never_uses_the_synchronous_raise(self) -> None:
        calls = []

        class User32:
            def __getattr__(self, name):
                def record(*args):
                    calls.append((name, args))
                    return {"GetForegroundWindow": 9, "GetWindowThreadProcessId": 77}.get(name, 1)
                return record

        class Kernel32:
            def GetCurrentThreadId(self):
                return 5

        with mock.patch.object(wt, "_u32", User32()), mock.patch.object(wt, "_k32", Kernel32()):
            wt.Win32Backend().bring_to_front(1234, True)
        names = [name for name, _args in calls]
        self.assertNotIn("BringWindowToTop", names)
        raise_call = next(args for name, args in calls if name == "SetWindowPos")
        self.assertEqual(raise_call[0], 1234)
        self.assertTrue(raise_call[-1] & wt._SWP_ASYNCWINDOWPOS)
        self.assertEqual(names[-1], "AttachThreadInput")   # joined input is always let go
        self.assertIn("SetForegroundWindow", names)

    def test_hung_check_reads_windows_own_flag(self) -> None:
        class User32:
            def IsHungAppWindow(self, hwnd):
                return hwnd == 1

        with mock.patch.object(wt, "_u32", User32()):
            self.assertFalse(wt.Win32Backend().responding(1))
            self.assertTrue(wt.Win32Backend().responding(2))


# ── minimise / maximise / restore ────────────────────────────────────────────


class StateTests(unittest.TestCase):
    def test_each_state_is_checked(self) -> None:
        tools, backend, _s = make()
        self.assertIn("minimised now", text(call(tools, wt.MINIMISE_TOOL, window="11")))
        self.assertIn("normal now", text(call(tools, wt.RESTORE_TOOL, window="11")))
        self.assertIn("maximised now", text(call(tools, wt.MAXIMISE_TOOL, window="11")))
        self.assertEqual([c[2] for c in backend.calls], ["minimise", "restore", "maximise"])

    def test_already(self) -> None:
        tools, backend, _s = make()
        self.assertIn("already normal", text(call(tools, wt.RESTORE_TOOL, window="11")))
        self.assertEqual(backend.calls, [])

    def test_an_app_that_ignores_it_is_reported(self) -> None:
        tools, backend, _s = make()
        backend.obey_show = False
        out = call(tools, wt.MINIMISE_TOOL, window="11")
        self.assertTrue(out["is_error"])
        self.assertIn("still normal", text(out))


# ── move_window ──────────────────────────────────────────────────────────────


class MoveTests(unittest.TestCase):
    def test_to_another_screen_keeps_size_and_place(self) -> None:
        tools, backend, _s = make()
        out = call(tools, wt.MOVE_TOOL, window="11", screen=2)
        self.assertFalse(out["is_error"], text(out))
        frame = backend.wins[11].frame
        self.assertEqual(frame, (2020, 100, 2820, 700))
        self.assertIn("on screen 2", text(out))

    def test_invisible_borders_are_added_to_the_set_rectangle(self) -> None:
        tools, backend, _s = make()
        call(tools, wt.MOVE_TOOL, window="11", layout="left_half")
        place = next(c for c in backend.calls if c[0] == "place")
        self.assertEqual(place[2], (0 - BORDER, 0, 960 + BORDER, 1040 + BORDER))
        self.assertEqual(backend.wins[11].frame, (0, 0, 960, 1040))

    def test_halves_use_the_work_area(self) -> None:
        self.assertEqual(wt.layout_rect("right_half", (0, 0, 1920, 1040), (10, 10)), (960, 0, 1920, 1040))
        self.assertEqual(wt.layout_rect("bottom_half", (0, 0, 1920, 1040), (10, 10)), (0, 520, 1920, 1040))
        self.assertEqual(wt.layout_rect("center", (0, 0, 1920, 1040), (800, 600)), (560, 220, 1360, 820))
        self.assertEqual(wt.layout_rect("keep", (0, 0, 1920, 1040), (4000, 600), (5, 5)), (0, 5, 1920, 605))

    def test_region(self) -> None:
        tools, backend, _s = make()
        out = call(tools, wt.MOVE_TOOL, window="11", region=[300, 200, 640, 480])
        self.assertFalse(out["is_error"], text(out))
        self.assertEqual(backend.wins[11].frame, (300, 200, 940, 680))

    def test_region_off_every_screen_or_too_small_is_refused(self) -> None:
        tools, backend, _s = make()
        self.assertIn("off every screen", text(call(tools, wt.MOVE_TOOL, window="11", region=[5000, 5000, 640, 480])))
        self.assertIn("too small", text(call(tools, wt.MOVE_TOOL, window="11", region=[0, 0, 50, 50])))
        self.assertIn("four whole numbers", text(call(tools, wt.MOVE_TOOL, window="11", region=[0, 0, 640])))
        self.assertEqual([c for c in backend.calls if c[0] == "place"], [])

    def test_needs_a_target_and_a_known_screen_and_layout(self) -> None:
        tools, _b, _s = make()
        self.assertIn("say where", text(call(tools, wt.MOVE_TOOL, window="11")))
        self.assertIn("no screen 3", text(call(tools, wt.MOVE_TOOL, window="11", screen=3)))
        self.assertIn("layout must be", text(call(tools, wt.MOVE_TOOL, window="11", layout="diagonal")))

    def test_maximised_window_is_restored_then_moved(self) -> None:
        tools, backend, _s = make([raw(11, "Doc", maximised=True, frame=(0, 0, 1920, 1040))], front=11)
        call(tools, wt.MOVE_TOOL, window="11", screen=2, layout="center")
        self.assertEqual(backend.calls[0], ("show", 11, "restore"))
        self.assertEqual(backend.wins[11].frame[0] >= 1920, True)

    def test_fill_maximises_on_the_target_screen(self) -> None:
        tools, backend, _s = make()
        out = call(tools, wt.MOVE_TOOL, window="11", screen=2, layout="fill")
        self.assertIn("fills screen 2", text(out))
        self.assertEqual(backend.calls[-1], ("show", 11, "maximise"))

    def test_a_window_that_does_not_move_is_reported(self) -> None:
        tools, backend, _s = make()
        backend.obey_place = False
        out = call(tools, wt.MOVE_TOOL, window="11", screen=2)
        self.assertTrue(out["is_error"])
        self.assertIn("did not move", text(out))


# ── close_window ─────────────────────────────────────────────────────────────


class CloseTests(unittest.TestCase):
    def test_first_call_only_asks(self) -> None:
        approvals = FakeApprovals()
        tools, backend, _s = make(approvals=approvals)
        out = call(tools, wt.CLOSE_TOOL, window="11")
        self.assertFalse(out["is_error"])
        self.assertIn("needs_confirmation", text(out))
        self.assertIn("id 11", text(out))
        self.assertEqual(backend.calls, [])
        self.assertEqual(approvals.asked, [])

    def test_confirmed_true_only_counts_as_true(self) -> None:
        approvals = FakeApprovals()
        tools, backend, _s = make(approvals=approvals)
        for value in ("true", 1, "yes"):
            self.assertIn("needs_confirmation", text(call(tools, wt.CLOSE_TOOL, window="11", confirmed=value)))
        self.assertEqual(approvals.asked, [])

    @staticmethod
    def live_sources(*others):
        """The sources as the engine has them when the tool runs: agent_gate._note_taint notes this server's
        own result (the screen) before the tool itself runs."""
        noted = taint.source(wt.PREFIX + wt.CLOSE_TOOL, {})
        return [*others, noted]

    def test_confirmed_and_approved_closes_and_checks(self) -> None:
        approvals = FakeApprovals(True)
        tools, backend, _s = make(approvals=approvals, sources=self.live_sources(), full_trust=ASKING)
        out = call(tools, wt.CLOSE_TOOL, window="11", confirmed=True)
        self.assertEqual(text(out), 'Closed "notes.txt - Notepad" (Notepad).')
        self.assertEqual(backend.calls, [("close", 11)])
        self.assertEqual(approvals.asked[0], ('Jarvis wants to close the window "notes.txt - Notepad" (Notepad). It may lose unsaved work.', ""))

    def test_full_trust_closes_a_confirmed_window_without_a_banner(self) -> None:
        # "Full trust + 2 safety" (approval.py, the default): they said yes in words (confirmed: true); no banner.
        approvals = FakeApprovals(False)
        tools, backend, _s = make(approvals=approvals, sources=self.live_sources())
        out = call(tools, wt.CLOSE_TOOL, window="11", confirmed=True)
        self.assertEqual(text(out), 'Closed "notes.txt - Notepad" (Notepad).')
        self.assertEqual(backend.calls, [("close", 11)])
        self.assertEqual(approvals.asked, [])

    def test_declined_closes_nothing(self) -> None:
        tools, backend, _s = make(approvals=FakeApprovals(False), sources=self.live_sources(), full_trust=ASKING)
        out = call(tools, wt.CLOSE_TOOL, window="11", confirmed=True)
        self.assertTrue(out["is_error"])
        self.assertEqual(text(out), approval.DECLINED)
        self.assertEqual(backend.calls, [])

    def test_tainted_turn_says_why_and_logs_the_taint(self) -> None:
        approvals = FakeApprovals(False)
        tools, backend, _s = make(approvals=approvals, sources=self.live_sources(taint.WEB_PAGE))
        out = call(tools, wt.CLOSE_TOOL, window="11", confirmed=True)
        self.assertEqual(text(out), taint.REFUSED)
        self.assertIn("Jarvis read a web page and the screen in this conversation", approvals.asked[0][0])
        self.assertEqual(approvals.asked[0][1], "a_web_page,the_screen")
        self.assertEqual(backend.calls, [])

    def test_hung_window_is_not_asked_about_or_closed(self) -> None:
        approvals = FakeApprovals(True)
        tools, backend, _s = make(approvals=approvals)
        backend.hung = {11}
        out = call(tools, wt.CLOSE_TOOL, window="11", confirmed=True)
        self.assertTrue(out["is_error"])
        self.assertIn("not responding", text(out))
        self.assertEqual((approvals.asked, backend.calls), ([], []))

    def test_still_open_after_close_is_reported(self) -> None:
        tools, backend, _s = make()
        backend.closes = False
        out = call(tools, wt.CLOSE_TOOL, window="11", confirmed=True)
        self.assertIn("still open", text(out))

    def test_a_stop_while_deciding_wins(self) -> None:
        approvals = FakeApprovals(True)
        tools, backend, state = make(approvals=approvals, full_trust=ASKING)
        approvals.during = lambda: state.update(epoch=1)
        out = call(tools, wt.CLOSE_TOOL, window="11", confirmed=True)
        self.assertEqual(text(out), wt.STOPPED)
        self.assertEqual(backend.calls, [])

    def test_window_replaced_while_deciding_is_not_closed(self) -> None:
        approvals = FakeApprovals(True)
        tools, backend, _s = make(approvals=approvals, full_trust=ASKING)
        approvals.during = lambda: backend.wins.update({11: replace(backend.wins[11], pid=999)})
        out = call(tools, wt.CLOSE_TOOL, window="11", confirmed=True)
        self.assertIn("no longer open", text(out))
        self.assertEqual(backend.calls, [])


# ── launch_app ───────────────────────────────────────────────────────────────

CHROME_LNK = r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Google Chrome.lnk"
CMD_LNK = r"C:\Users\u\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\System Tools\Command Prompt.lnk"
WORD_LNK = r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Word.lnk"
ODD_LNK = r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Odd.lnk"
APPS = [
    wt.App("File Explorer", "system", r"C:\Windows\explorer.exe", ("Explorer",)),
    wt.App("Google Chrome", "shortcut", CHROME_LNK),
    wt.App("Command Prompt", "shortcut", CMD_LNK),
    wt.App("Word", "shortcut", WORD_LNK),
    wt.App("WordPad", "shortcut", r"C:\x\WordPad.lnk"),
    wt.App("Odd", "shortcut", ODD_LNK),
    wt.App("Windows Calculator", "store", r"shell:AppsFolder\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App", ("Calculator",)),
    wt.App("Windows Terminal", "store", r"shell:AppsFolder\Microsoft.WindowsTerminal_8wekyb3d8bbwe!App", ("Terminal",)),
]
SHORTCUTS = {
    CHROME_LNK: wt.Shortcut(r"C:\Program Files\Google\Chrome\Application\chrome.exe", "--source-shortcut-location=start-menu", False),
    CMD_LNK: wt.Shortcut(r"C:\Windows\system32\cmd.exe", "", False),
    WORD_LNK: wt.Shortcut("", "", True),
    ODD_LNK: wt.Shortcut("", "", False),
}


def launcher(**kwargs):
    return make(catalog=FakeCatalog(APPS, SHORTCUTS), **kwargs)


@mock.patch.object(wt, "audit", lambda *a, **k: None)
class LaunchTests(unittest.TestCase):
    def test_starts_the_shortcut_itself_and_reports_the_new_window(self) -> None:
        tools, backend, _s = launcher()
        backend.started_window = raw(77, "New Tab - Google Chrome", exe=r"C:\Program Files\Google\Chrome\Application\chrome.exe", app="Google Chrome")
        out = call(tools, wt.LAUNCH_TOOL, name="chrome")
        self.assertFalse(out["is_error"], text(out))
        self.assertEqual([c for c in backend.calls if c[0] == "start"], [("start", CHROME_LNK)])
        self.assertIn("id 77", text(out))
        self.assertIn("It is in front", text(out))

    def test_no_new_window_is_said_plainly(self) -> None:
        tools, _b, _s = launcher()
        out = call(tools, wt.LAUNCH_TOOL, name="Google Chrome")
        self.assertIn("no new window showed", text(out))

    def test_store_and_system_apps(self) -> None:
        tools, backend, _s = launcher()
        call(tools, wt.LAUNCH_TOOL, name="calculator")
        call(tools, wt.LAUNCH_TOOL, name="explorer")
        starts = [c[1] for c in backend.calls if c[0] == "start"]
        self.assertEqual(starts, [r"shell:AppsFolder\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App", r"C:\Windows\explorer.exe"])

    def test_exact_name_beats_a_longer_one(self) -> None:
        app, _c = wt.pick_app(APPS, "word")
        self.assertEqual(app.name, "Word")

    def test_ambiguous_and_unknown(self) -> None:
        apps = [*APPS, wt.App("Google Chrome Beta", "shortcut", r"C:\b.lnk")]
        tools, backend, _s = make(catalog=FakeCatalog(apps, SHORTCUTS))
        self.assertIn("several apps fit", text(call(tools, wt.LAUNCH_TOOL, name="chro")))
        out = call(tools, wt.LAUNCH_TOOL, name="google maps")
        self.assertIn("no installed app", text(out))
        self.assertIn("Google Chrome", text(out))
        self.assertEqual([c for c in backend.calls if c[0] == "start"], [])

    def test_shells_script_hosts_and_unreadable_shortcuts_are_refused(self) -> None:
        tools, backend, _s = launcher()
        self.assertIn("command shell", text(call(tools, wt.LAUNCH_TOOL, name="Command Prompt")))
        self.assertIn("command shell", text(call(tools, wt.LAUNCH_TOOL, name="terminal")))
        self.assertIn("cannot tell", text(call(tools, wt.LAUNCH_TOOL, name="Odd")))
        self.assertIn("uninstallers", text(call(tools, wt.LAUNCH_TOOL, name="Uninstall Chrome")))
        self.assertEqual([c for c in backend.calls if c[0] == "start"], [])

    def test_installer_managed_shortcut_is_allowed(self) -> None:
        tools, backend, _s = launcher()
        self.assertFalse(call(tools, wt.LAUNCH_TOOL, name="Word")["is_error"])
        self.assertIn(("start", WORD_LNK), backend.calls)

    def test_never_arguments_and_one_of_name_or_path(self) -> None:
        tools, backend, _s = launcher()
        self.assertIn("one of them", text(call(tools, wt.LAUNCH_TOOL)))
        self.assertIn("one of them", text(call(tools, wt.LAUNCH_TOOL, name="chrome", path=r"C:\Program Files\x.exe")))
        schema = dict((n, s) for n, _d, s in wt.tool_specs())[wt.LAUNCH_TOOL]
        self.assertEqual(set(schema["properties"]), {"name", "path"} if wt.IS_WINDOWS else {"name"})

    def test_start_failure_is_reported(self) -> None:
        tools, backend, _s = launcher()
        backend.start_error = OSError(2, "The system cannot find the file specified")
        out = call(tools, wt.LAUNCH_TOOL, name="chrome")
        self.assertTrue(out["is_error"])
        self.assertIn("could not start", text(out))

    def test_tainted_turn_asks_like_screen_typing(self) -> None:
        approvals = FakeApprovals(False)
        tools, backend, _s = launcher(approvals=approvals, sources=[taint.WEB_PAGE, taint.SCREEN])
        out = call(tools, wt.LAUNCH_TOOL, name="chrome")
        self.assertEqual(text(out), taint.REFUSED)
        self.assertIn("open the app Google Chrome", approvals.asked[0][0])
        self.assertEqual(approvals.asked[0][1], "a_web_page,the_screen")
        self.assertEqual([c for c in backend.calls if c[0] == "start"], [])

    def test_tainted_and_approved_starts(self) -> None:
        tools, backend, _s = launcher(approvals=FakeApprovals(True), sources=[taint.CLIPBOARD])
        call(tools, wt.LAUNCH_TOOL, name="chrome")
        self.assertIn(("start", CHROME_LNK), backend.calls)

    def test_screen_only_taint_does_not_ask(self) -> None:
        approvals = FakeApprovals(False)
        tools, backend, _s = launcher(approvals=approvals, sources=[taint.SCREEN])
        call(tools, wt.LAUNCH_TOOL, name="chrome")
        self.assertEqual(approvals.asked, [])
        self.assertIn(("start", CHROME_LNK), backend.calls)


class PathTests(unittest.TestCase):
    def test_only_exe_inside_program_files(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            program_files = os.path.join(root, "Program Files")
            app = os.path.join(program_files, "Vendor", "App.exe")
            pwsh = os.path.join(program_files, "PowerShell", "7", "pwsh.exe")
            store = os.path.join(program_files, "WindowsApps", "Pkg", "App.exe")
            env = {"ProgramW6432": program_files, "ProgramFiles": program_files, "ProgramFiles(x86)": ""}
            with mock.patch.dict(os.environ, env):
                exists = {app, pwsh, store}.__contains__
                self.assertEqual(wt.path_refusal(app, exists=exists), "")
                self.assertIn("command shell", wt.path_refusal(pwsh, exists=exists))
                self.assertIn("Store apps", wt.path_refusal(store, exists=exists))
                self.assertIn("inside Program Files", wt.path_refusal(os.path.join(root, "Downloads", "x.exe"), exists=exists))
                self.assertIn(".exe", wt.path_refusal(os.path.join(program_files, "Vendor", "run.bat"), exists=exists))
                self.assertIn("plain program path", wt.path_refusal(f'"{app}" --evil', exists=exists))
                self.assertIn("uninstallers", wt.path_refusal(os.path.join(program_files, "Vendor", "unins000.exe"), exists=exists))
                self.assertIn("no such program", wt.path_refusal(os.path.join(program_files, "Vendor", "Gone.exe"), exists=exists))
                escape = os.path.join(program_files, "..", "Evil", "x.exe")
                self.assertIn("inside Program Files", wt.path_refusal(escape, exists=lambda p: True))

    @mock.patch.object(wt, "audit", lambda *a, **k: None)
    def test_launch_by_path(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            program_files = os.path.join(root, "Program Files")
            app = os.path.join(program_files, "Vendor", "App.exe")
            with mock.patch.dict(os.environ, {"ProgramW6432": program_files, "ProgramFiles": program_files, "ProgramFiles(x86)": ""}):
                tools, backend, _s = make(catalog=FakeCatalog(existing={app}))
                self.assertFalse(call(tools, wt.LAUNCH_TOOL, path=app)["is_error"])
                self.assertIn(("start", app), backend.calls)
                out = call(tools, wt.LAUNCH_TOOL, path=r"C:\Users\u\Downloads\setup.exe")
                self.assertTrue(text(out).startswith("REFUSED"))


class ShortcutRuleTests(unittest.TestCase):
    def test_rules(self) -> None:
        app = wt.App("Thing", "shortcut", "x.lnk")
        self.assertEqual(wt.shortcut_refusal(app, wt.Shortcut(r"C:\Program Files\Thing\thing.exe", "--flag", False)), "")
        self.assertIn("not a shortcut", wt.shortcut_refusal(app, None))
        self.assertIn("script host", wt.shortcut_refusal(app, wt.Shortcut(r"C:\Windows\System32\wscript.exe", "evil.vbs", False)))
        self.assertIn("does not start a program", wt.shortcut_refusal(app, wt.Shortcut(r"C:\Program Files\Thing\help.chm", "", False)))
        self.assertIn("download", wt.shortcut_refusal(app, wt.Shortcut(r"C:\Users\u\Downloads\thing.exe", "", False)))
        self.assertIn("uninstallers", wt.shortcut_refusal(app, wt.Shortcut(r"C:\Program Files\Thing\unins000.exe", "", False)))


class ShellListTests(unittest.TestCase):
    """Shells, terminals and command lines that other software installs (names seen on the dev PC's own Start menu)."""

    def test_programs_by_name_and_pattern(self) -> None:
        for program in (
            r"C:\Program Files\Git\git-bash.exe", r"C:\Program Files\Git\git-cmd.exe", r"C:\Program Files\Git\usr\bin\mintty.exe",
            r"C:\Program Files\Python312\python3.12.exe", r"C:\Program Files\Python312\pythonw3.exe",
            r"C:\Program Files\PowerShell\7-preview\pwsh-preview.exe", r"C:\Program Files\nodejs\node18.exe",
            r"C:\Program Files\ConEmu\ConEmu64.exe", r"C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe",
            r"C:\Program Files\PuTTY\putty.exe", r"C:\Program Files\msys64\msys2-cmd.exe", r"C:\Program Files\WezTerm\wezterm-gui.exe",
        ):
            self.assertTrue(wt.is_shell_program(program), program)
        for program in (
            r"C:\Program Files\Google\Chrome\Application\chrome.exe", r"C:\Windows\notepad.exe", r"C:\Windows\explorer.exe",
            r"C:\Program Files\Microsoft VS Code\Code.exe", r"C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", r"C:\Program Files\Mozilla Firefox\firefox.exe",
        ):
            self.assertFalse(wt.is_shell_program(program), program)

    def test_shortcut_names_that_say_shell(self) -> None:
        exe = wt.Shortcut(r"C:\Program Files\Thing\thing.exe", "", False)
        for name in ("Git Bash", "Git CMD", "MySQL 8.4 Command Line Client", "Developer Command Prompt for VS 2022",
                     "Developer PowerShell for VS 2022", "Ubuntu Terminal", "Recovery Console"):
            self.assertIn("command line", wt.shortcut_refusal(wt.App(name, "shortcut", "x.lnk"), exe), name)
        for name in ("Google Chrome", "Visual Studio Code", "Word", "Microsoft Edge", "Notepad++", "Calculator"):
            self.assertEqual(wt.shortcut_refusal(wt.App(name, "shortcut", "x.lnk"), exe), "", name)

    def test_paths_refused(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            program_files = os.path.join(root, "Program Files")
            with mock.patch.dict(os.environ, {"ProgramW6432": program_files, "ProgramFiles": program_files, "ProgramFiles(x86)": ""}):
                for parts in (("Git", "git-bash.exe"), ("Git", "git-cmd.exe"), ("Git", "usr", "bin", "mintty.exe"),
                              ("Python312", "python3.12.exe"), ("PowerShell", "7-preview", "pwsh-preview.exe")):
                    path = os.path.join(program_files, *parts)
                    self.assertIn("command shell", wt.path_refusal(path, exists=lambda p: True), path)

    @mock.patch.object(wt, "audit", lambda *a, **k: None)
    def test_asking_for_cmd_or_bash_does_not_open_git_shells(self) -> None:
        git_bash = r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Git\Git Bash.lnk"
        git_cmd = r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Git\Git CMD.lnk"
        apps = [wt.App("Git Bash", "shortcut", git_bash), wt.App("Git CMD", "shortcut", git_cmd),
                wt.App("Windows Terminal Preview", "store", r"shell:AppsFolder\Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe!App")]
        shortcuts = {git_bash: wt.Shortcut(r"C:\Program Files\Git\git-bash.exe", "--cd-to-home", False),
                     git_cmd: wt.Shortcut(r"C:\Program Files\Git\git-cmd.exe", "--cd-to-home", False)}
        tools, backend, _s = make(catalog=FakeCatalog(apps, shortcuts))
        for name in ("cmd", "bash", "Git Bash", "git cmd", "terminal preview"):
            out = call(tools, wt.LAUNCH_TOOL, name=name)
            self.assertTrue(text(out).startswith("REFUSED"), (name, text(out)))
        self.assertEqual([c for c in backend.calls if c[0] == "start"], [])


# ── The .lnk reader ──────────────────────────────────────────────────────────


def lnk(*, local="", arguments="", env_target="", darwin=False, unicode=True, relative=""):
    flags = 0x80 if unicode else 0
    body = b""
    if local:
        flags |= 0x2
        base = local.encode("latin-1") + b"\0"
        header = 0x1C
        info = struct.pack("<7I", 0, header, 0x1, 0, header, 0, header + len(base)) + base + b"\0"
        info = struct.pack("<I", len(info)) + info[4:]
        body += info
    for bit, value in ((0x8, relative), (0x20, arguments)):
        if value:
            flags |= bit
            body += struct.pack("<H", len(value)) + (value.encode("utf-16-le") if unicode else value.encode("latin-1"))
    if darwin:
        flags |= 0x1000
    extra = b""
    if env_target:
        ansi = env_target.encode("latin-1").ljust(260, b"\0")
        wide = env_target.encode("utf-16-le").ljust(520, b"\0")
        extra += struct.pack("<2I", 0x314, 0xA0000001) + ansi + wide
    extra += struct.pack("<I", 0)
    header = struct.pack("<I", 0x4C) + bytes.fromhex("0114020000000000c000000000000046") + struct.pack("<I", flags) + b"\0" * (76 - 24)
    return header + body + extra


class LnkTests(unittest.TestCase):
    def test_local_path_and_arguments(self) -> None:
        found = wt.parse_lnk(lnk(local=r"C:\Program Files\App\app.exe", arguments="--start"))
        self.assertEqual(found, wt.Shortcut(r"C:\Program Files\App\app.exe", "--start", False))

    def test_environment_block_wins(self) -> None:
        with mock.patch.dict(os.environ, {"windir": r"C:\Windows"}):
            found = wt.parse_lnk(lnk(env_target=r"%windir%\system32\cmd.exe"))
        self.assertTrue(found.target.lower().endswith(r"system32\cmd.exe"))
        self.assertNotIn("%", found.target)

    def test_installer_managed_and_relative(self) -> None:
        self.assertTrue(wt.parse_lnk(lnk(darwin=True)).advertised)
        found = wt.parse_lnk(lnk(relative=r"..\App\app.exe"), folder=r"C:\Start\Programs")
        self.assertEqual(found.target, r"C:\Start\App\app.exe")

    def test_not_a_shortcut(self) -> None:
        self.assertIsNone(wt.parse_lnk(b"MZ" + b"\0" * 200))
        self.assertIsNone(wt.parse_lnk(b""))
        broken = lnk(local=r"C:\Program Files\App\app.exe")[:90]
        self.assertIn(wt.parse_lnk(broken), (None, wt.Shortcut("", "", False)))


# ── Stops and pauses ─────────────────────────────────────────────────────────


class StopTests(unittest.TestCase):
    def test_paused_and_emergency_stop_refuse_actions(self) -> None:
        for kwargs, message in (
            ({"halted": lambda: True}, wt.TOOK_MOUSE),
            ({"latched": lambda: True}, wt.EMERGENCY_STOPPED),
        ):
            tools, backend, _s = make(catalog=FakeCatalog(APPS, SHORTCUTS), **kwargs)
            for name in wt.TOOL_NAMES[1:]:
                self.assertEqual(text(call(tools, name, window="11", name="chrome", screen=2)), message)
            self.assertEqual(backend.calls, [])

    def test_stop_during_a_wait(self) -> None:
        tools, backend, state = make()
        backend.focus_ok = [False, False]
        real_sleep = tools._sleep

        async def sleep_then_stop(seconds):
            state["epoch"] = 5
            await real_sleep(seconds)

        tools._sleep = sleep_then_stop
        self.assertEqual(text(call(tools, wt.FOCUS_TOOL, window="22")), wt.STOPPED)

    def test_a_crash_inside_is_a_plain_answer(self) -> None:
        tools, backend, _s = make()

        def boom():
            raise RuntimeError("bad handle")

        backend.windows = boom
        out = call(tools, wt.LIST_TOOL)
        self.assertTrue(out["is_error"])
        self.assertIn("bad handle", text(out))


class ForScreenTests(unittest.TestCase):
    def test_reads_the_screen_tools_state(self) -> None:
        class Hands:
            available = False

            async def run(self, fn, *args):
                return fn(*args)

        class Screen:
            _hands = Hands()
            _halt = True
            _epoch = 3
            _limits = ScreenLimits()

            def _clear_pointer(self):
                pass

        tools = wt.for_screen(Screen())
        self.assertIsNone(tools._backend)  # hands not available: "not supported here"
        self.assertTrue(tools._halted())
        self.assertEqual(tools._epoch(), 3)
        self.assertEqual(len(wt.sdk_tools_for(Screen())), len(wt.TOOL_NAMES))

    def _screen_with_desk(self, desk):
        class Hands:
            available = True
            _desk = desk

            async def run(self, fn, *args):
                return fn(*args)

        class Screen:
            _hands = Hands()
            _limits = ScreenLimits()

        return Screen()

    def test_a_mac_desk_never_gets_the_linux_backend(self) -> None:
        class MacDesk:   # mac_desk.MacDesk has no windows(): nothing here may reach for one
            def __getattr__(self, name):
                raise AssertionError(f"the Mac desk was asked for {name}")

        with mock.patch.object(wt, "IS_WINDOWS", False), mock.patch.object(wt.hostos, "IS_LINUX", False), \
                mock.patch.object(wt.hostos, "IS_MAC", True), mock.patch.object(wt.apps, "catalog") as catalog:
            tools = wt.for_screen(self._screen_with_desk(MacDesk()))
            out = call(tools, wt.LIST_TOOL)
        self.assertIsNone(tools._backend)
        catalog.assert_not_called()
        self.assertTrue(out["is_error"])
        self.assertEqual(text(out), wt.NOT_HERE)
        self.assertIn("not supported on this system", wt.NOT_HERE)

    def test_a_linux_desk_gets_the_linux_backend(self) -> None:
        from jarvis_voice import cosmic_windows, linux_windows

        for desktop_name, kind in (("ubuntu:GNOME", linux_windows.LinuxBackend), ("COSMIC", cosmic_windows.CosmicBackend)):
            with mock.patch.object(wt, "IS_WINDOWS", False), mock.patch.object(wt.hostos, "IS_LINUX", True), \
                    mock.patch.object(wt.apps, "catalog", return_value=None), \
                    mock.patch.dict("os.environ", {"XDG_CURRENT_DESKTOP": desktop_name}):
                tools = wt.for_screen(self._screen_with_desk(object()))
            self.assertIs(type(tools._backend), kind)


# ── With the real screen tools (screen.py) over stand-in hands ───────────────


class ScreenRulesTests(unittest.TestCase):
    """The window tools inside one message of screen work: screen.py's ScreenTools (stand-in hands, no real
    screen) and the window tools linked to it as for_screen links them."""

    def setUp(self) -> None:
        from tests import test_screen_checks as sc

        self.sc = sc
        self.hands, self.screen, self.events, self.turn = sc.make()
        self.hands.window = sc.OUTLOOK
        self.backend = FakeBackend([
            raw(100, "Untitled - Notepad"),
            raw(200, "Inbox - Outlook", exe=r"C:\Office\OUTLOOK.EXE", app="Outlook"),
        ], front=200)
        original = self.backend.bring_to_front

        def front(hwnd, firm):
            ok = original(hwnd, firm)
            if ok:
                self.hands.window = sc.NOTEPAD   # the screen hands see the same window in front
            return ok

        self.backend.bring_to_front = front
        self.clock = Clock()
        self.tools = wt.WindowTools(
            backend=self.backend, catalog=FakeCatalog(APPS, SHORTCUTS), approvals=FakeApprovals(True),
            sleep=self.clock.sleep, clock=self.clock, epoch=lambda: self.screen._epoch,
            halted=lambda: self.screen._halt or bool(self.screen._stuck), link=wt.ScreenLink(self.screen),
        )

    def screen_call(self, name, args=None):
        return asyncio.run(self.screen.call(name, dict(args or {})))

    def window_call(self, tool, /, **args):
        return asyncio.run(self.tools.call(tool, args))

    def typed(self):
        return self.sc.did(self.hands, "type")

    def test_link_fits_the_real_screen_tools(self) -> None:
        self.assertTrue(wt.ScreenLink.fits(self.screen))

    def test_a_refused_focus_stops_the_typing_after_it(self) -> None:
        self.backend.focus_ok = [False, False]
        self.turn.later = ["mcp__computer__type"]
        self.assertTrue(self.window_call(wt.FOCUS_TOOL, window="Notepad")["is_error"])
        out = self.screen_call("type", {"text": "hello"})
        self.assertTrue(out["is_error"])
        self.assertIn("Not executed", text(out))
        self.assertEqual(self.typed(), [])

    def test_a_focus_before_any_look_takes_no_picture(self) -> None:
        """On Wayland a picture opens the screen sharing question, and a window is switched without one."""
        with mock.patch.object(self.hands, "fingerprint", side_effect=AssertionError("a picture was taken")) as picture:
            self.assertFalse(self.window_call(wt.FOCUS_TOOL, window="Notepad")["is_error"])
        picture.assert_not_called()

    def test_a_verified_focus_lets_the_typing_through_after_a_look(self) -> None:
        self.screen_call("screenshot")          # the brain looks: Outlook in front
        self.turn.seq = 2
        self.turn.later = ["mcp__computer__type"]
        self.assertFalse(self.window_call(wt.FOCUS_TOOL, window="Notepad")["is_error"])
        out = self.screen_call("type", {"text": "hello"})
        self.assertFalse(out["is_error"], text(out))
        self.assertEqual(self.typed(), [("type", "hello")])

    def test_after_a_verified_focus_a_different_window_is_still_caught(self) -> None:
        self.screen_call("screenshot")
        self.turn.seq = 2
        self.assertFalse(self.window_call(wt.FOCUS_TOOL, window="Notepad")["is_error"])
        self.hands.window = self.sc.CMD          # something else took the front before the typing
        out = self.screen_call("type", {"text": "hello"})
        self.assertTrue(out["is_error"])
        self.assertIn("different window is in front", text(out))
        self.assertEqual(self.typed(), [])

    def test_launch_not_in_front_stops_the_typing_after_it(self) -> None:
        self.backend.started_window = raw(77, "New Tab - Google Chrome", exe=r"C:\Program Files\Google\Chrome\Application\chrome.exe", app="Google Chrome")
        original = self.backend.start

        def start_behind(target):
            original(target)
            self.backend.front = 200             # Windows kept Outlook in front

        self.backend.start = start_behind
        out = self.window_call(wt.LAUNCH_TOOL, name="chrome")
        self.assertIn("not in front yet", text(out))
        self.assertIn("Not executed", text(self.screen_call("type", {"text": "hello"})))
        self.assertEqual(self.typed(), [])

    def test_close_that_only_asks_stops_the_key_press_after_it(self) -> None:
        self.assertIn("needs_confirmation", text(self.window_call(wt.CLOSE_TOOL, window="Notepad")))
        self.assertIn("Not executed", text(self.screen_call("key", {"text": "enter"})))
        self.assertEqual(self.sc.did(self.hands, "press"), [])

    def test_an_earlier_failed_screen_action_stops_the_window_tool(self) -> None:
        self.screen._broken_seq = self.turn.seq   # as screen.py marks it after its own failure in this message
        out = self.window_call(wt.FOCUS_TOOL, window="Notepad")
        self.assertIn("Not executed", text(out))
        self.assertEqual(self.backend.calls, [])
        self.turn.seq += 1                        # the next message starts clean
        self.assertFalse(self.window_call(wt.FOCUS_TOOL, window="Notepad")["is_error"])

    def test_the_users_own_mouse_stops_it_and_halts_screen_work(self) -> None:
        self.hands.user_moved = lambda: True
        out = self.window_call(wt.MINIMISE_TOOL, window="Notepad")
        self.assertTrue(out["is_error"])
        from jarvis_voice import screen as screen_module

        self.assertEqual(text(out), screen_module.TOOK_MOUSE)
        self.assertTrue(self.screen._halt)
        self.assertEqual(self.backend.calls, [])

    def test_it_waits_while_the_user_speaks_and_a_stop_then_wins(self) -> None:
        async def scenario():
            self.screen.user_speaking(True)       # holds new actions until their sentence is done
            task = asyncio.create_task(self.tools.call(wt.MINIMISE_TOOL, {"window": "Notepad"}))
            await asyncio.sleep(0.15)
            self.assertFalse(task.done())          # still waiting: nothing changed yet
            self.assertEqual(self.backend.calls, [])
            self.screen.stop()
            return await task

        out = asyncio.run(scenario())
        self.assertEqual(text(out), wt.STOPPED)
        self.assertEqual(self.backend.calls, [])

    def test_it_goes_on_once_the_user_stops_speaking(self) -> None:
        async def scenario():
            self.screen.user_speaking(True)
            task = asyncio.create_task(self.tools.call(wt.MINIMISE_TOOL, {"window": "Notepad"}))
            await asyncio.sleep(0.1)
            self.screen.user_speaking(False)      # hold_after_ms is 0 in these screen tools
            return await task

        self.assertIn("minimised now", text(asyncio.run(scenario())))

    def test_the_hud_shows_the_step(self) -> None:
        self.window_call(wt.FOCUS_TOOL, window="Notepad")
        phases = [(f.get("phase"), f.get("label")) for e, f in self.events if e == "screen" and f.get("phase") in ("start", "step")]
        self.assertEqual(phases[0][0], "start")
        self.assertEqual(phases[1], ("step", 'Bring to front: "Untitled - Notepad" (Notepad)'))

    def test_list_does_not_touch_the_screen_state(self) -> None:
        self.window_call(wt.LIST_TOOL)
        self.assertIsNone(self.screen._broken_seq)
        self.assertFalse(any(e == "screen" for e, _f in self.events))

    def test_a_window_that_was_not_found_stops_the_typing_after_it(self) -> None:
        self.assertIn("no open window matches", text(self.window_call(wt.FOCUS_TOOL, window="Paint")))
        self.assertIn("Not executed", text(self.screen_call("type", {"text": "hello"})))
        self.assertEqual(self.typed(), [])

    def test_for_screen_links_the_real_screen_tools(self) -> None:
        self.assertIsInstance(wt.for_screen(self.screen)._link, wt.ScreenLink)


@unittest.skipUnless(os.name == "nt", "Windows only")
class RealReadOnlyTests(unittest.TestCase):
    """Reads the real monitors and window list (nothing changes on screen; nothing is printed)."""

    def test_real_reader_shapes(self) -> None:
        backend = wt.Win32Backend()
        monitors = backend.monitors()
        self.assertTrue(monitors)
        self.assertEqual(monitors[0].screen.number, 1)
        for win in backend.windows():
            self.assertIsInstance(win.hwnd, int)
            self.assertTrue(win.title)
            self.assertEqual(len(win.frame), 4)
            self.assertNotEqual(win.pid, os.getpid())
        self.assertIsInstance(backend.foreground(), int)


if __name__ == "__main__":
    unittest.main()
