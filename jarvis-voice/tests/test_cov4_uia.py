"""uia.py: the pure rules' edges, the time box, WindowsFinder with Windows faked, and the ctypes
COM layer driven through in-memory fake COM objects (vtables of Python callbacks).

Nothing here reads a real window: user32, ole32 and oleaut32 are stand-ins, and the
"UI Automation" objects are fake vtables built in this file.
"""

from __future__ import annotations

import ctypes
import threading
import unittest
from unittest import mock

from jarvis_voice import desktop, uia

WINDOWS_ONLY = "the COM layer and the finder are Windows only"


class Node:
    def __init__(self, role, name="", rect=(0, 0, 50, 20), offscreen=False, password=False, kids=()):
        self.role, self.name, self.rect, self.offscreen, self.is_password = role, name, rect, offscreen, password
        self.automation_id, self.enabled = "", True
        self._kids = list(kids)

    def children(self):
        return self._kids


def join_threads(name: str) -> None:
    """Let a time-boxed worker that was left running finish before the fakes are taken away."""
    for thread in threading.enumerate():
        if thread.name == name:
            thread.join(5)


def el(name, role="Button", enabled=True, password=False, rect=(0, 0, 40, 20)):
    return uia.Element(role=role, name=name, automation_id="", enabled=enabled, rect=rect, is_password=password)


# ── Pure rules ──────────────────────────────────────────────────────────────


class Rules(unittest.TestCase):
    def test_describe(self) -> None:
        self.assertEqual(el("Docs", role="Hyperlink").describe(), 'link "Docs"')
        self.assertEqual(el("", role="SplitButton").describe(), "split button (no name)")
        self.assertEqual(el("Pick", role="MenuItem").describe(), 'menu item "Pick"')

    def test_roles_for_the_uia_names_and_unknown_words(self) -> None:
        self.assertEqual(uia.roles_for("MenuItem"), frozenset({"MenuItem"}))
        self.assertEqual(uia.roles_for("menu item"), frozenset({"MenuItem"}))
        self.assertEqual(uia.roles_for("hyperlink"), frozenset({"Hyperlink"}))
        self.assertEqual(uia.roles_for("spaceship"), frozenset())  # a word with no role matches nothing

    def test_match_edges(self) -> None:
        items = [el(""), el("Save")]
        self.assertEqual(uia.match(items, "   "), [])
        self.assertEqual([e.name for e in uia.match(items, "save")], ["Save"])  # a control with no name is skipped
        self.assertEqual(uia.match(items, "save", "spaceship"), [])

    def test_listing_by_role_none_found_and_cut(self) -> None:
        snap = uia.Snapshot(window_title="", elements=[el("OK"), el("Name", role="Edit"), el("Cancel")])
        listed = uia.listing(snap, role="button")
        self.assertIn('Controls in "the window in front"', listed)
        self.assertIn('1. button "OK"', listed)
        self.assertNotIn("Name", listed)
        self.assertEqual(uia.listing(snap, name="Delete"), 'No control named "Delete" was found in "the window in front".')
        self.assertEqual(uia.listing(uia.Snapshot(window_title="Empty")), 'No control was found in "Empty".')
        cut = uia.listing(snap, where=lambda point: f"{point[0]},{point[1]}", max_chars=110)
        self.assertIn("at 20,10", cut)
        self.assertTrue(cut.endswith("(more controls not listed: name the one you want, or work by position)"))
        self.assertNotIn("Cancel", cut)

    def test_walk_stops_when_cancelled_at_the_node_limit_and_at_the_depth_limit(self) -> None:
        cancel = threading.Event()
        cancel.set()
        self.assertEqual(uia.walk(Node("Button", "x"), cancel), ([], True))
        wide = Node("Window", kids=[Node("Text") for _ in range(uia.MAX_NODES_VISITED + 5)])
        found, cut = uia.walk(wide, threading.Event())
        self.assertEqual((found, cut), ([], True))
        deep = leaf = Node("Pane")
        for _ in range(uia.MAX_DEPTH + 3):
            child = Node("Pane")
            leaf._kids = [child]
            leaf = child
        leaf._kids = [Node("Button", "too deep")]
        self.assertEqual(uia.walk(deep, threading.Event()), ([], False))


# ── The time box ────────────────────────────────────────────────────────────


class _NoCom(unittest.TestCase):
    """The worker threads skip COM set-up (`_thread_init` / `_thread_done` are recorded instead)."""

    def setUp(self) -> None:
        self.inits: list[str] = []
        for name in ("_thread_init", "_thread_done"):
            patcher = mock.patch.object(uia, name, lambda name=name: self.inits.append(name))
            patcher.start()
            self.addCleanup(patcher.stop)


class TimeBox(_NoCom):
    def test_finished_result(self) -> None:
        self.assertEqual(uia._timed(lambda: 42, 2.0, "t"), (True, 42))
        self.assertEqual(self.inits, ["_thread_init", "_thread_done"])

    def test_an_error_comes_back_to_the_caller(self) -> None:
        def broken():
            raise ValueError("bad tree")

        with self.assertRaises(ValueError):
            uia._timed(broken, 2.0, "t")
        self.assertEqual(self.inits, ["_thread_init", "_thread_done"])

    def test_too_slow_is_not_finished(self) -> None:
        release = threading.Event()
        self.assertEqual(uia._timed(lambda: release.wait(5), 0.05, "uia-test-slow"), (False, None))
        release.set()
        join_threads("uia-test-slow")
        self.assertEqual(self.inits, ["_thread_init", "_thread_done"])


# ── WindowsFinder with Windows faked ────────────────────────────────────────


class FakeUser32:
    def __init__(self, front=7, title="Notepad", hit=7, root=7) -> None:
        self.front, self.title, self.hit, self.root = front, title, hit, root
        self.points: list[tuple[int, int]] = []

    def GetForegroundWindow(self):  # noqa: N802
        return self.front

    def GetWindowTextLengthW(self, hwnd):  # noqa: N802
        return len(self.title)

    def GetWindowTextW(self, hwnd, buffer, size):  # noqa: N802
        buffer.value = self.title[: size - 1]
        return len(buffer.value)

    def WindowFromPoint(self, point):  # noqa: N802
        if isinstance(self.hit, Exception):
            raise self.hit
        self.points.append((point.x, point.y))
        return self.hit

    def GetAncestor(self, hwnd, flags):  # noqa: N802
        assert flags == uia._GA_ROOT
        return self.root


class FakeUiaSession:
    """Stands in for `_Uia` inside the finder: `from_handle` gives a pure Node tree."""

    tree = None
    gate: threading.Event | None = None
    entered = 0

    def __enter__(self):
        FakeUiaSession.entered += 1
        return self

    def __exit__(self, *exc):
        return None

    def from_handle(self, hwnd):
        if FakeUiaSession.gate is not None:
            FakeUiaSession.gate.wait(5)
        return FakeUiaSession.tree


@unittest.skipUnless(uia.IS_WINDOWS, WINDOWS_ONLY)
class Finder(_NoCom):
    def setUp(self) -> None:
        super().setUp()
        self.user32 = FakeUser32()
        FakeUiaSession.tree = Node("Window", kids=[Node("Button", "Save", rect=(10, 10, 90, 40)), Node("Edit", "Name")])
        FakeUiaSession.gate = None
        FakeUiaSession.entered = 0
        for patcher in (
            mock.patch.object(uia, "_user32", self.user32),
            mock.patch.object(uia, "_Uia", FakeUiaSession),
            mock.patch.object(desktop, "_exe_of", return_value="C:\\Windows\\notepad.exe"),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_the_window_in_front_is_read(self) -> None:
        snap = uia.WindowsFinder().snapshot()
        self.assertIsNone(snap.error)
        self.assertEqual((snap.window_title, snap.window_exe, snap.window, snap.truncated), ("Notepad", "C:\\Windows\\notepad.exe", 7, False))
        self.assertEqual([e.name for e in snap.elements], ["Save", "Name"])

    def test_no_window_in_front(self) -> None:
        self.user32.front = 0
        snap = uia.WindowsFinder().snapshot()
        self.assertEqual(snap.error, "No window is in front.")
        self.assertEqual(snap.elements, [])

    def test_a_private_window_is_never_read(self) -> None:
        self.user32.title = "Bank - InPrivate"
        snap = uia.WindowsFinder().snapshot()
        self.assertEqual(snap.error, uia.PRIVATE)
        self.assertEqual(snap.elements, [])
        self.assertEqual(FakeUiaSession.entered, 0)

    def test_a_window_that_does_not_describe_itself(self) -> None:
        FakeUiaSession.tree = None
        snap = uia.WindowsFinder().snapshot()
        self.assertEqual(snap.error, "The window in front does not describe its controls.")
        FakeUiaSession.tree = Node("Window", kids=[Node("Text", "only text")])
        self.assertIsNone(uia.WindowsFinder().snapshot().error)  # nothing actionable, no reason known

    def test_a_slow_window_is_cut_short(self) -> None:
        FakeUiaSession.gate = threading.Event()
        with mock.patch.object(uia, "SNAPSHOT_TIMEOUT_S", 0.05):
            snap = uia.WindowsFinder().snapshot()
        FakeUiaSession.gate.set()
        join_threads("uia-voice-snapshot")
        self.assertTrue(snap.truncated)
        self.assertEqual(snap.error, "The window took too long to describe its controls.")

    def test_a_failure_becomes_a_reason_never_an_exception(self) -> None:
        with mock.patch.object(uia, "_timed", side_effect=OSError("COM broke")):
            snap = uia.WindowsFinder().snapshot()
            self.assertEqual(snap.error, "Reading the window's controls failed (OSError).")
            self.assertFalse(uia.WindowsFinder().reachable(uia.Snapshot(window=7), el("Save")))
            self.assertEqual(uia.WindowsFinder().private_rects(), [])

    def test_reachable(self) -> None:
        finder = uia.WindowsFinder()
        snap = uia.Snapshot(window=7)
        button = el("Save", rect=(10, 10, 90, 40))
        self.assertTrue(finder.reachable(snap, button))
        self.assertEqual(self.user32.points, [(50, 25)])
        self.assertFalse(finder.reachable(uia.Snapshot(window=0), button))
        self.user32.root = 9  # another window covers the middle
        self.assertFalse(finder.reachable(snap, button))
        self.user32.root, self.user32.hit = 7, 0
        self.assertFalse(finder.reachable(snap, button))
        self.user32.hit, self.user32.front = 7, 8  # another window came to the front
        self.assertFalse(finder.reachable(snap, button))

    def test_the_window_at_a_point_is_read_the_same_way(self) -> None:
        # Review of I5: a click on a window that is not in front is named from the window it lands on.
        self.user32.front, self.user32.hit, self.user32.root, self.user32.title = 7, 31, 9, "Files"
        snap = uia.WindowsFinder().snapshot_at(960, 540)
        self.assertEqual(self.user32.points, [(960, 540)])
        self.assertIsNone(snap.error)
        self.assertEqual((snap.window, snap.window_title), (9, "Files"))      # the top-level window under the point
        self.assertEqual([e.name for e in snap.elements], ["Save", "Name"])
        self.user32.hit = 0
        nothing = uia.WindowsFinder().snapshot_at(5, 5)
        self.assertEqual((nothing.error, nothing.elements), ("No window is at that place.", []))

    def test_a_private_window_at_a_point_is_never_read(self) -> None:
        self.user32.hit, self.user32.root, self.user32.title = 31, 9, "Bank - InPrivate"
        snap = uia.WindowsFinder().snapshot_at(960, 540)
        self.assertEqual((snap.error, snap.elements), (uia.PRIVATE, []))
        self.assertEqual(FakeUiaSession.entered, 0)

    def test_private_rects(self) -> None:
        with mock.patch.object(desktop, "private_windows", return_value=[(0, 0, 10, 10)]):
            self.assertEqual(uia.WindowsFinder().private_rects(), [(0, 0, 10, 10)])
        with mock.patch.object(uia, "_timed", return_value=(False, None)):
            self.assertEqual(uia.WindowsFinder().private_rects(), [])

    def test_window_title(self) -> None:
        self.assertEqual(uia._window_title(7), "Notepad")
        self.user32.title = ""
        self.assertEqual(uia._window_title(7), "")


@unittest.skipUnless(uia.IS_WINDOWS, WINDOWS_ONLY)
class ThreadSetup(unittest.TestCase):
    def test_init_and_done_survive_errors(self) -> None:
        windll = mock.MagicMock()
        ole32 = mock.MagicMock()
        with mock.patch.object(uia.ctypes, "windll", windll), mock.patch.object(uia, "_ole32", ole32):
            uia._thread_init()
            uia._thread_done()
            ole32.CoInitializeEx.assert_called_once_with(None, uia._COINIT_MULTITHREADED)
            windll.ole32.CoUninitialize.assert_called_once()
            windll.user32.SetThreadDpiAwarenessContext.side_effect = AttributeError("old Windows")
            ole32.CoInitializeEx.side_effect = OSError("already initialised")
            windll.ole32.CoUninitialize.side_effect = OSError("not initialised")
            uia._thread_init()
            uia._thread_done()


# ── The COM layer, through fake in-memory COM objects ───────────────────────

if uia.IS_WINDOWS:
    from ctypes import wintypes

    _HR = ctypes.c_long
    _RELEASE = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)
    _OUT_INT = ctypes.WINFUNCTYPE(_HR, ctypes.c_void_p, ctypes.POINTER(ctypes.c_int))
    _OUT_PTR = ctypes.WINFUNCTYPE(_HR, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))
    _IN_OUT_PTR = ctypes.WINFUNCTYPE(_HR, ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))
    _OUT_RECT = ctypes.WINFUNCTYPE(_HR, ctypes.c_void_p, ctypes.POINTER(wintypes.RECT))

E_FAIL = -2147467259


class FakeCom:
    """A COM object in memory: a pointer to a vtable whose slots are Python callbacks."""

    def __init__(self, released: list) -> None:
        self._callbacks: list = []
        self._vtable = (ctypes.c_void_p * 48)()
        self._object = (ctypes.c_void_p * 1)(ctypes.addressof(self._vtable))
        self.slot(uia._RELEASE, _RELEASE, lambda this: released.append(self.ptr) or 0)

    @property
    def ptr(self) -> int:
        return ctypes.addressof(self._object)

    def slot(self, index: int, proto, fn) -> None:
        callback = proto(fn)
        self._callbacks.append(callback)
        self._vtable[index] = ctypes.cast(callback, ctypes.c_void_p).value


class FakeStrings:
    """oleaut32: BSTRs are plain unicode buffers here; frees are recorded."""

    def __init__(self) -> None:
        self.buffers: dict[int, ctypes.Array] = {}
        self.freed: list[int] = []

    def make(self, text: str) -> int:
        buffer = ctypes.create_unicode_buffer(text)
        address = ctypes.addressof(buffer)
        self.buffers[address] = buffer
        return address

    def SysStringLen(self, address):  # noqa: N802
        return len(self.buffers[address].value)

    def SysFreeString(self, address):  # noqa: N802
        self.freed.append(address)


class FakeElement(FakeCom):
    def __init__(self, released, strings, role=50000, name="", automation_id="", enabled=1, password=0,
                 offscreen=0, rect=(0, 0, 80, 30), fail=()) -> None:
        super().__init__(released)

        def int_slot(index, value):
            def read(this, out):
                if index in fail:
                    return E_FAIL
                out[0] = value
                return 0

            self.slot(index, _OUT_INT, read)

        def text_slot(index, value):
            def read(this, out):
                if index in fail:
                    return E_FAIL
                out[0] = strings.make(value) if value else None
                return 0

            self.slot(index, _OUT_PTR, read)

        def read_rect(this, out):
            if uia._E_BOUNDING_RECTANGLE in fail:
                return E_FAIL
            out[0].left, out[0].top, out[0].right, out[0].bottom = rect
            return 0

        int_slot(uia._E_CONTROL_TYPE, role)
        int_slot(uia._E_IS_ENABLED, enabled)
        int_slot(uia._E_IS_PASSWORD, password)
        int_slot(uia._E_IS_OFFSCREEN, offscreen)
        text_slot(uia._E_NAME, name)
        text_slot(uia._E_AUTOMATION_ID, automation_id)
        self.slot(uia._E_BOUNDING_RECTANGLE, _OUT_RECT, read_rect)


class FakeWalker(FakeCom):
    """IUIAutomationTreeWalker over a {parent ptr: [child ptrs]} map."""

    def __init__(self, released, tree: dict[int, list[int]], fail_next: set[int] = frozenset()) -> None:
        super().__init__(released)
        self.tree = tree

        def first_child(this, element, out):
            kids = self.tree.get(element or 0, [])
            out[0] = kids[0] if kids else None
            return 0

        def next_sibling(this, element, out):
            if (element or 0) in fail_next:
                return E_FAIL
            for kids in self.tree.values():
                if element in kids:
                    index = kids.index(element)
                    out[0] = kids[index + 1] if index + 1 < len(kids) else None
                    return 0
            out[0] = None
            return 0

        self.slot(uia._W_FIRST_CHILD, _IN_OUT_PTR, first_child)
        self.slot(uia._W_NEXT_SIBLING, _IN_OUT_PTR, next_sibling)


class FakeAutomation(FakeCom):
    """IUIAutomation: ElementFromHandle and ControlViewWalker."""

    def __init__(self, released, root: int, walker: int, handle_fails=False, walker_fails=False) -> None:
        super().__init__(released)
        self.handles: list[int] = []

        def from_handle(this, hwnd, out):
            self.handles.append(hwnd)
            if handle_fails:
                return E_FAIL
            out[0] = root
            return 0

        def control_view_walker(this, out):
            if walker_fails:
                return E_FAIL
            out[0] = walker
            return 0

        self.slot(uia._A_ELEMENT_FROM_HANDLE, _IN_OUT_PTR, from_handle)
        self.slot(uia._A_CONTROL_VIEW_WALKER, _OUT_PTR, control_view_walker)


class FakeOle32:
    def __init__(self, automation: int, hr: int = 0) -> None:
        self.automation, self.hr = automation, hr
        self.guids: list[str] = []

    def CLSIDFromString(self, text, ref):  # noqa: N802
        self.guids.append(text)
        return 0

    def CoCreateInstance(self, clsid, outer, context, iid, out):  # noqa: N802
        assert context == uia._CLSCTX_INPROC_SERVER
        if self.hr >= 0:
            out._obj.value = self.automation
        return self.hr


@unittest.skipUnless(uia.IS_WINDOWS, WINDOWS_ONLY)
class ComLayer(unittest.TestCase):
    def setUp(self) -> None:
        self.released: list[int] = []
        self.strings = FakeStrings()
        patcher = mock.patch.object(uia, "_oleaut32", self.strings)
        patcher.start()
        self.addCleanup(patcher.stop)

    def build(self, walker_fails=False, handle_fails=False, fail_next=frozenset()):
        r, s = self.released, self.strings
        self.root = FakeElement(r, s, role=50032, name="Untitled - Notepad")  # Window: not offered
        self.save = FakeElement(r, s, role=50000, name="&Save", automation_id="save-btn", rect=(10, 20, 110, 60))
        self.secret = FakeElement(r, s, role=50004, name="Password", password=1, rect=(0, 100, 200, 130))
        self.hidden = FakeElement(r, s, role=50000, name="Hidden", offscreen=1)
        self.odd = FakeElement(r, s, role=50000, name="Odd", fail={uia._E_IS_ENABLED, uia._E_AUTOMATION_ID, uia._E_BOUNDING_RECTANGLE})
        tree = {self.root.ptr: [self.save.ptr, self.secret.ptr, self.hidden.ptr, self.odd.ptr]}
        self.walker = FakeWalker(r, tree, {self.ptr_of(p) for p in fail_next})
        self.automation = FakeAutomation(r, self.root.ptr, self.walker.ptr, handle_fails=handle_fails, walker_fails=walker_fails)
        self.ole32 = FakeOle32(self.automation.ptr)
        patcher = mock.patch.object(uia, "_ole32", self.ole32)
        patcher.start()
        self.addCleanup(patcher.stop)

    def ptr_of(self, name: str) -> int:
        return getattr(self, name).ptr

    def test_a_full_walk_through_com(self) -> None:
        self.build()
        with uia._Uia() as session:
            root = session.from_handle(4242)
            self.assertEqual(self.automation.handles, [4242])
            found, cut = uia.walk(root, threading.Event())
        self.assertFalse(cut)
        self.assertEqual(
            [(e.role, e.name, e.automation_id, e.enabled, e.rect, e.is_password) for e in found],
            [("Button", "&Save", "save-btn", True, (10, 20, 110, 60), False), ("Edit", "Password", "", True, (0, 100, 200, 130), True)],
        )
        self.assertEqual(self.ole32.guids, [uia._CLSID_CUIAutomation, uia._IID_IUIAutomation])
        # Every element made through the session, then the walker, then UI Automation itself, is released.
        nodes = [self.root.ptr, self.save.ptr, self.secret.ptr, self.hidden.ptr, self.odd.ptr]
        self.assertEqual(sorted(self.released[:5]), sorted(nodes))
        self.assertEqual(self.released[5:], [self.walker.ptr, self.automation.ptr])
        self.assertEqual(len(self.strings.freed), len(self.strings.buffers))  # every string given back

    def test_node_properties_and_their_failures(self) -> None:
        self.build()
        with uia._Uia() as session:
            node = uia.ComNode(session, self.odd.ptr)
            self.assertEqual((node.role, node.name, node.automation_id), ("Button", "Odd", ""))
            with self.assertRaises(OSError):
                node.enabled
            self.assertEqual(node.rect, (0, 0, 0, 0))
            self.assertFalse(node.is_password)
            self.assertFalse(node.offscreen)
            self.assertIsNone(uia.element_of(node))  # no size: not offered
            self.assertEqual(uia.ComNode(session, self.root.ptr).children()[0]._ptr, self.save.ptr)

    def test_a_sibling_that_cannot_be_read_ends_the_list(self) -> None:
        self.build(fail_next={"secret"})
        with uia._Uia() as session:
            kids = uia.ComNode(session, self.root.ptr).children()
        self.assertEqual([kid._ptr for kid in kids], [self.save.ptr, self.secret.ptr])

    def test_no_walker_means_no_children(self) -> None:
        self.build(walker_fails=True)
        with uia._Uia() as session:
            self.assertEqual(session._walker, 0)
            self.assertIsNone(session.walker_step(uia._W_FIRST_CHILD, self.root.ptr))
            self.assertEqual(uia.ComNode(session, self.root.ptr).children(), [])
        self.assertEqual(self.released, [self.automation.ptr])  # release(0) for the walker does nothing

    def test_a_window_that_gives_no_element(self) -> None:
        self.build(handle_fails=True)
        with uia._Uia() as session:
            self.assertIsNone(session.from_handle(1))

    def test_ui_automation_missing(self) -> None:
        self.build()
        self.ole32.hr = E_FAIL
        with self.assertRaises(OSError) as caught:
            uia._Uia().__enter__()
        self.assertIn("0x80004005", str(caught.exception))

    def test_a_release_that_fails_does_not_stop_the_others(self) -> None:
        self.build()
        real = uia._release

        def release(ptr):
            if ptr == self.save.ptr:
                raise OSError("already gone")
            real(ptr)

        with mock.patch.object(uia, "_release", release):
            with uia._Uia() as session:
                uia.ComNode(session, self.root.ptr).children()
                session._keep(self.root.ptr)
        self.assertNotIn(self.save.ptr, self.released)
        self.assertIn(self.secret.ptr, self.released)
        self.assertEqual(self.released[-2:], [self.walker.ptr, self.automation.ptr])


if __name__ == "__main__":
    unittest.main()
