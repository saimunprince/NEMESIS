"""The Linux window list from the accessibility service (linux_windows.py), on stand-ins.

No accessibility bus: PyGObject is a fake.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import io
import json
import os
import select
import sys
import types
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import linux_windows  # noqa: E402
from _fake_gi import fake_gi, no_gi  # noqa: E402


# ── linux_windows: a stand-in accessibility tree ────────────────────────────

ACTIVE, SHOWING, ICONIFIED = "active", "showing", "iconified"


class Box:
    def __init__(self, x, y, width, height):
        self.x, self.y, self.width, self.height = x, y, width, height


class States:
    def __init__(self, *states):
        self.states = set(states)

    def contains(self, state):
        return state in self.states


class Window:
    def __init__(self, title, role="frame", states=(), box=(0, 0, 800, 600), broken=False):
        self.title, self.role, self.states, self.box, self.broken = title, role, states, box, broken

    def get_role_name(self):
        if self.broken:
            raise RuntimeError("the application went away")
        return self.role

    def get_name(self):
        return self.title

    def get_state_set(self):
        return States(*self.states)

    def get_extents(self, _coord):
        return Box(*self.box)


class App:
    def __init__(self, name, pid, windows):
        self.name, self.pid, self.windows = name, pid, windows

    def get_name(self):
        return self.name

    def get_process_id(self):
        return self.pid

    def get_child_count(self):
        return len(self.windows)

    def get_child_at_index(self, i):
        return self.windows[i]


class Desktop:
    def __init__(self, apps):
        self.apps = apps

    def get_child_count(self):
        return len(self.apps)

    def get_child_at_index(self, i):
        return self.apps[i]


def atspi(*desktops):
    """An Atspi whose get_desktop answers with each given desktop in turn (the last one repeats)."""
    left = list(desktops)

    def get_desktop(_index):
        desktop = left.pop(0) if len(left) > 1 else left[0]
        if isinstance(desktop, BaseException):
            raise desktop
        return desktop

    return types.SimpleNamespace(
        get_desktop=get_desktop,
        StateType=types.SimpleNamespace(ACTIVE=ACTIVE, SHOWING=SHOWING, ICONIFIED=ICONIFIED),
        CoordType=types.SimpleNamespace(SCREEN="screen"),
    )


def desk(*apps):
    return Desktop(list(apps))


EDITOR = App("gedit", 4100, [Window("notes.txt - gedit", states=(ACTIVE, SHOWING), box=(10, 20, 900, 700))])
BROWSER = App("firefox", 4200, [Window("Mozilla Firefox", box=(100, 50, 1200, 800)), Window("", role="tool tip")])


class WindowList(unittest.TestCase):
    def list(self, *desktops):
        with fake_gi(Atspi=atspi(*desktops)):
            return linux_windows.list_windows()

    def test_every_apps_windows_with_the_focused_one_marked(self):
        got = self.list(desk(EDITOR, BROWSER))
        self.assertEqual(got, {"ok": True, "windows": [
            {"title": "notes.txt - gedit", "processName": "gedit", "pid": 4100, "active": True, "minimized": False, "x": 10, "y": 20, "width": 900, "height": 700},
            {"title": "Mozilla Firefox", "processName": "firefox", "pid": 4200, "active": False, "minimized": False, "x": 100, "y": 50, "width": 1200, "height": 800},
        ]})

    def test_a_minimized_window_is_marked(self):
        got = self.list(desk(App("keepassxc", 4300, [Window("Passwords - KeePassXC", states=(ICONIFIED,))])))
        self.assertEqual([(w["title"], w["minimized"]) for w in got["windows"]], [("Passwords - KeePassXC", True)])

    def test_the_desktops_own_surfaces_are_not_windows(self):
        shell = [App(name, 1, [Window("Top bar", states=(ACTIVE, SHOWING))]) for name in sorted(linux_windows.SHELL_APPS)]
        got = self.list(desk(*shell, EDITOR))
        self.assertEqual([w["processName"] for w in got["windows"]], ["gedit"])

    def test_only_window_like_roles_count(self):
        app = App("app", 7, [Window(f"a {role}", role=role) for role in ("frame", "window", "dialog", "file chooser", "alert", "menu", "panel", "tool tip", "application")])
        got = self.list(desk(app))
        self.assertEqual([w["title"] for w in got["windows"]], ["a frame", "a window", "a dialog", "a file chooser", "a alert"])

    def test_untitled_windows_count_only_when_they_have_the_focus(self):
        app = App("app", 7, [Window("", states=(SHOWING,)), Window("", states=(ACTIVE, SHOWING)), Window("", states=(ACTIVE,))])
        got = self.list(desk(app))
        self.assertEqual([(w["title"], w["active"]) for w in got["windows"]], [("", True), ("", False)])   # active but not showing is not "in front"

    def test_an_app_that_does_not_answer_is_skipped_and_the_rest_is_listed(self):
        dead = App("dead", 9, [Window("x", broken=True)])
        got = self.list(desk(dead, None, EDITOR))
        self.assertTrue(got["ok"])
        self.assertEqual([w["processName"] for w in got["windows"]], ["gedit"])

    def test_missing_names_and_window_slots(self):
        app = App(None, 7, [None, Window(None, states=(ACTIVE, SHOWING))])
        got = self.list(desk(app))
        self.assertEqual([(w["title"], w["processName"]) for w in got["windows"]], [("", "")])

    def test_no_accessibility_library(self):
        with no_gi():
            got = linux_windows.list_windows()
        self.assertFalse(got["ok"])
        self.assertIn("the accessibility library is not available", got["error"])

    def test_an_accessibility_service_that_does_not_answer(self):
        got = self.list(RuntimeError("AT-SPI: no bus"))
        self.assertFalse(got["ok"])
        self.assertIn("the accessibility service did not answer", got["error"])
        self.assertIn("AT-SPI: no bus", got["error"])

    def test_an_empty_desktop(self):
        self.assertEqual(self.list(desk()), {"ok": True, "windows": []})


class FocusedWindow(unittest.TestCase):
    def test_the_active_window_with_a_title_wins(self):
        windows = [{"title": "a", "active": False}, {"title": "", "active": True}, {"title": "b", "active": True}, {"title": "c", "active": True}]
        self.assertEqual(linux_windows.focused(windows)["title"], "b")

    def test_an_untitled_active_window_is_better_than_none(self):
        self.assertEqual(linux_windows.focused([{"title": "a", "active": False}, {"title": "", "active": True}]), {"title": "", "active": True})

    def test_nothing_active(self):
        self.assertIsNone(linux_windows.focused([{"title": "a", "active": False}, {"title": "b"}]))
        self.assertIsNone(linux_windows.focused([]))


class FakeStdin:
    def __init__(self, reads):
        self.reads = list(reads)
        self.buffer = self

    def read1(self, _n):
        return self.reads.pop(0) if self.reads else b""


class WatchFocus(unittest.TestCase):
    """`--watch`: one line per focus change, until stdin closes."""

    def watch(self, desktops, cycles, reads=(), select_error=None):
        """Run watch() for `cycles` quiet waits; then stdin becomes readable (and is at its end)."""
        out = io.StringIO()
        stdin = FakeStdin(reads)
        state = {"n": 0}

        def fake_select(rlist, _w, _x, _timeout=None):
            state["n"] += 1
            if select_error is not None and state["n"] > cycles:
                raise select_error
            if state["n"] > cycles:
                return (rlist, [], [])
            return ([], [], [])

        import time as real_time

        clock = {"t": 0.0}

        def monotonic():
            clock["t"] += 0.6                      # every look at the clock is past the deadline of a 0.5 s wait
            return clock["t"]

        with fake_gi(Atspi=atspi(*desktops)), mock.patch.object(sys, "stdout", out), mock.patch.object(sys, "stdin", stdin), \
                mock.patch.object(select, "select", fake_select), mock.patch.object(real_time, "monotonic", monotonic):
            code = linux_windows.watch(1.0)
        return code, [json.loads(line) for line in out.getvalue().splitlines()], state["n"]

    def focus(self, app, title, pid):
        return desk(App(app, pid, [Window(title, states=(ACTIVE, SHOWING))]))

    def test_one_line_when_the_focus_moves_and_none_while_it_stays(self):
        a, b = self.focus("gedit", "notes.txt", 1), self.focus("firefox", "Mozilla Firefox", 2)
        code, lines, _ = self.watch([a, a, b, b, a], cycles=5)
        self.assertEqual(code, 0)
        self.assertEqual(lines, [
            {"app": "gedit", "title": "notes.txt", "pid": 1},
            {"app": "firefox", "title": "Mozilla Firefox", "pid": 2},
            {"app": "gedit", "title": "notes.txt", "pid": 1},
        ])

    def test_a_new_title_in_the_same_app_is_a_change(self):
        code, lines, _ = self.watch([self.focus("firefox", "Inbox", 2), self.focus("firefox", "Calendar", 2)], cycles=2)
        self.assertEqual([line["title"] for line in lines], ["Inbox", "Calendar"])

    def test_no_focused_window_prints_nothing(self):
        nothing = desk(App("firefox", 2, [Window("Mozilla Firefox")]))
        code, lines, _ = self.watch([nothing, self.focus("gedit", "a", 1), nothing, self.focus("gedit", "a", 1)], cycles=4)
        self.assertEqual((code, lines), (0, [{"app": "gedit", "title": "a", "pid": 1}]))    # back to the same window: no second line

    def test_three_failures_in_a_row_end_it_with_the_reason(self):
        err = RuntimeError("no bus")
        code, lines, _ = self.watch([err, err, err, self.focus("gedit", "a", 1)], cycles=10)
        self.assertEqual(code, 1)
        self.assertEqual(len(lines), 1)
        self.assertFalse(lines[0]["ok"])
        self.assertIn("no bus", lines[0]["error"])

    def test_a_failure_that_passes_is_forgotten(self):
        err = RuntimeError("no bus")
        a = self.focus("gedit", "a", 1)
        code, lines, _ = self.watch([err, err, a, err, err, a], cycles=6)
        self.assertEqual((code, lines), (0, [{"app": "gedit", "title": "a", "pid": 1}]))

    def test_closed_stdin_ends_it_at_once(self):
        code, lines, waits = self.watch([self.focus("gedit", "a", 1)], cycles=0)
        self.assertEqual((code, len(lines), waits), (0, 1, 1))

    def test_data_on_stdin_is_not_the_end(self):
        code, lines, waits = self.watch([self.focus("gedit", "a", 1)], cycles=0, reads=[b"x", b"y"])
        self.assertEqual(code, 0)
        self.assertEqual(waits, 3)                 # two reads with data, then the end

    def test_a_stdin_that_cannot_be_watched_ends_it(self):
        for err in (OSError("bad file descriptor"), ValueError("closed file")):
            code, _, _ = self.watch([self.focus("gedit", "a", 1)], cycles=0, select_error=err)
            self.assertEqual(code, 0)


if __name__ == "__main__":
    unittest.main()
