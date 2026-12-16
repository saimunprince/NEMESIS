"""Gap #18, the rest: the wrapper over a UIA element (with a stand-in element),
non-ASCII text through the clipboard, focus loss before Enter, elements that
cannot be acted on, calls that block, and the planner text's limits.

No real window, no UI Automation, no real clipboard.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import os
import sys
import threading
import time
import types
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import action_safety  # noqa: E402
import uia  # noqa: E402
from test_action_safety import FakeGui  # noqa: E402
from test_uia import AT_POINT, FakeNode, Stopped, node_at, notepad_tree  # noqa: E402


class Rect:
    def __init__(self, left, top, right, bottom):
        self.left, self.top, self.right, self.bottom = left, top, right, bottom


class ComElement:
    """The few COM properties UiaNode reads."""

    def __init__(self, offscreen=False, password=False, focused=False):
        self.CurrentIsOffscreen = offscreen
        self.CurrentIsPassword = password
        self.CurrentHasKeyboardFocus = focused
        self.focus_calls = 0

    def SetFocus(self):  # noqa: N802 - COM name
        self.focus_calls += 1
        self.CurrentHasKeyboardFocus = True


class Info:
    """Same attributes as pywinauto's UIAElementInfo."""

    def __init__(self, control_type="Button", name="Save", automation_id="SaveBtn", class_name="Button", enabled=True,
                 rect=(10, 10, 60, 40), runtime_id=(42, 7), handle=11, children=(), parent=None, element=None):
        self.control_type, self.name, self.automation_id, self.class_name = control_type, name, automation_id, class_name
        self.enabled, self.rectangle, self.runtime_id, self.handle = enabled, Rect(*rect), runtime_id, handle
        self._children, self.parent = list(children), parent
        self.element = element or ComElement()

    def children(self):
        return list(self._children)


class WrapperOverAnElement(unittest.TestCase):
    def test_properties_are_plain_values(self):
        node = uia.UiaNode(Info(element=ComElement(offscreen=True, password=True)))
        self.assertEqual((node.role, node.name, node.automation_id, node.class_name), ("Button", "Save", "SaveBtn", "Button"))
        self.assertEqual((node.enabled, node.rect, node.runtime_id, node.handle), (True, (10, 10, 60, 40), (42, 7), 11))
        self.assertTrue(node.offscreen)
        self.assertTrue(node.is_password)

    def test_missing_values_become_empty_ones(self):
        node = uia.UiaNode(Info(control_type=None, name=None, automation_id=None, class_name=None, enabled=None, runtime_id=None, handle=None))
        self.assertEqual((node.role, node.name, node.automation_id, node.class_name), ("", "", "", ""))
        self.assertEqual((node.enabled, node.runtime_id, node.handle), (False, (), 0))

    def test_children_and_parent_are_wrapped_too(self):
        child = Info(name="OK", runtime_id=(1,))
        top = Info(control_type="Window", name="Dialog", children=[child], runtime_id=(2,))
        child.parent = top
        node = uia.UiaNode(top)
        kids = node.children()
        self.assertEqual([k.name for k in kids], ["OK"])
        self.assertEqual(kids[0].parent().name, "Dialog")
        self.assertIsNone(node.parent())

    def test_two_wrappers_of_the_same_element_are_the_same(self):
        a, b = uia.UiaNode(Info(runtime_id=(5, 6))), uia.UiaNode(Info(runtime_id=(5, 6)))
        self.assertTrue(a.same_as(b))
        self.assertFalse(a.same_as(uia.UiaNode(Info(runtime_id=(5, 7)))))
        # Without a runtime id nothing can be said to be the same.
        self.assertFalse(uia.UiaNode(Info(runtime_id=())).same_as(uia.UiaNode(Info(runtime_id=()))))
        self.assertFalse(a.same_as(object()))

    def test_focus(self):
        element = ComElement()
        node = uia.UiaNode(Info(element=element))
        self.assertFalse(node.has_focus())
        node.set_focus()
        self.assertEqual(element.focus_calls, 1)
        self.assertTrue(node.has_focus())

    def patterns(self, **available):
        calls = []

        class Pattern:
            def __init__(self, name):
                self.name = name
                self.CurrentValue = available.get("value")
                self.DocumentRange = types.SimpleNamespace(GetText=lambda n: available.get("text"))

            def Invoke(self):  # noqa: N802
                calls.append("Invoke")

            def Select(self):  # noqa: N802
                calls.append("Select")

            def Toggle(self):  # noqa: N802
                calls.append("Toggle")

        class Node(uia.UiaNode):
            __slots__ = ()

            def _pattern(self, name):
                return Pattern(name) if name in available.get("names", ()) else None

        return Node, calls

    def test_an_action_reports_whether_the_element_supports_it(self):
        Node, calls = self.patterns(names=("Invoke", "Toggle"))
        node = Node(Info())
        self.assertTrue(node.invoke())
        self.assertTrue(node.toggle())
        self.assertFalse(node.select())                              # no SelectionItem pattern: nothing called
        self.assertEqual(calls, ["Invoke", "Toggle"])
        Node, calls = self.patterns(names=("SelectionItem",))
        node = Node(Info())
        self.assertTrue(node.select())
        self.assertFalse(node.invoke())
        self.assertFalse(node.toggle())
        self.assertEqual(calls, ["Select"])

    def test_text_of_a_password_field_is_never_read(self):
        Node, _ = self.patterns(names=("Value",), value="hunter2")
        node = Node(Info(control_type="Edit", element=ComElement(password=True)))
        with self.assertRaises(uia.ElementSkipped) as cm:
            node.read_text()
        self.assertTrue(cm.exception.refused)
        self.assertNotIn("hunter2", str(cm.exception))

    def test_text_comes_from_the_value_or_the_text_pattern(self):
        Node, _ = self.patterns(names=("Value", "Text"), value="from value", text="from text")
        self.assertEqual(Node(Info(control_type="Edit")).read_text(), "from value")
        Node, _ = self.patterns(names=("Text",), text="from text")
        self.assertEqual(Node(Info(control_type="Document")).read_text(), "from text")
        Node, _ = self.patterns(names=("Value",), value=None)
        self.assertEqual(Node(Info(control_type="Edit")).read_text(), "")
        Node, _ = self.patterns(names=())
        self.assertEqual(Node(Info(control_type="Button")).read_text(), "")

    def test_a_tree_of_wrappers_gives_the_same_snapshot_as_any_other_tree(self):
        pwd = Info(control_type="Edit", name="Password", automation_id="pwd", rect=(100, 10, 300, 40), runtime_id=(3,), element=ComElement(password=True))
        hidden = Info(name="Hidden", automation_id="hid", runtime_id=(4,), element=ComElement(offscreen=True))
        save = Info(runtime_id=(5,))
        root = Info(control_type="Window", name="Untitled - Notepad", handle=77, children=[save, pwd, hidden], runtime_id=(1,))
        snap = uia.take_snapshot(lambda: uia.UiaNode(root))
        self.assertEqual([(e.index, e.role, e.name, e.is_password) for e in snap.elements], [(0, "Button", "Save", False), (1, "Edit", "Password", True)])
        self.assertEqual((snap.window_handle, snap.window_title), (77, "Untitled - Notepad"))
        self.assertEqual(snap.elements[0].runtime_id, (5,))


class Helpers(unittest.TestCase):
    def test_rect_in_any_of_its_shapes(self):
        self.assertEqual(uia._rect_of(types.SimpleNamespace(rect=[1.9, 2, 3, 4])), (1, 2, 3, 4))
        self.assertEqual(uia._rect_of(types.SimpleNamespace(rect=Rect(5, 6, 7, 8))), (5, 6, 7, 8))
        self.assertEqual(uia._rect_of(object()), (0, 0, 0, 0))       # no rect at all

    def test_names_from_the_screen_are_made_one_safe_line(self):
        self.assertEqual(uia._clean('  Save\n"now"\t please ', 60), "Save 'now' please")
        self.assertEqual(uia._clean(None, 10), "")
        cut = uia._clean("x" * 100, 10)
        self.assertEqual((len(cut), cut[-1]), (10, "…"))

    def test_run_with_timeout(self):
        self.assertEqual(uia._run_with_timeout(lambda: 5, 1.0, "t"), (True, 5))
        with self.assertRaises(KeyError):
            uia._run_with_timeout(lambda: {}["missing"], 1.0, "t")
        release = threading.Event()
        self.addCleanup(release.set)
        t0 = time.monotonic()
        self.assertEqual(uia._run_with_timeout(lambda: release.wait(10), 0.05, "t"), (False, None))
        self.assertLess(time.monotonic() - t0, 5)

    def test_element_centre_and_snapshot_lookup(self):
        el = uia.Element(0, "Button", "Save", "SaveBtn", "", True, (10, 10, 61, 41))
        self.assertEqual(el.center(), (35, 25))
        self.assertEqual(el.describe(), 'Button "Save"')
        snap = uia.Snapshot(id=1, elements=[el])
        self.assertIs(snap.get(0), el)
        for bad in (1, -1, True, "0", 0.0, None):
            self.assertIsNone(snap.get(bad), repr(bad))


class PlannerText(unittest.TestCase):
    def test_a_cut_list_says_that_more_elements_exist(self):
        kids = [FakeNode("Button", f"button number {i}", f"id{i}") for i in range(40)]
        snap = uia.take_snapshot(lambda: FakeNode("Window", "big", children=kids))
        full = uia.format_elements(snap)
        self.assertNotIn("more elements not listed", full)
        self.assertIn("[39] Button", full)
        short = uia.format_elements(snap, max_chars=1200)
        self.assertLessEqual(len(short), 1200)
        self.assertIn("more elements not listed", short)
        self.assertIn("[0] Button", short)
        self.assertNotIn("[39] Button", short)
        self.assertTrue(short.startswith(uia.PROMPT_BEGIN) and short.endswith(uia.PROMPT_END))

    def test_a_snapshot_cut_by_the_element_limit_says_so_too(self):
        kids = [FakeNode("Button", f"b{i}", f"id{i}") for i in range(5)]
        snap = uia.take_snapshot(lambda: FakeNode("Window", "w", children=kids), max_elements=3)
        self.assertEqual(len(snap.elements), 3)
        self.assertIn("more elements not listed", uia.format_elements(snap))

    def test_state_can_be_cleared(self):
        state = uia.UiaState()
        root, _ = notepad_tree()
        state.set(uia.take_snapshot(lambda: root))
        self.assertIn("Save", state.prompt_block())
        state.clear()
        self.assertEqual(state.prompt_block(), "")
        self.assertIs(state.current, uia.EMPTY)

    def test_a_planner_action_on_an_index_without_a_state(self):
        class Aci(uia.UiaActionsMixin):
            pass

        with self.assertRaises(ValueError) as cm:
            Aci().click_element(0)
        self.assertIn("not in the current UI ELEMENTS list (0 elements)", str(cm.exception))


class FakeClipboard:
    def __init__(self):
        self.copied = []

    def copy(self, text):
        self.copied.append(text)


class ExecMore(unittest.TestCase):
    def setUp(self):
        self.root, self.n = notepad_tree()
        self.state = uia.UiaState()
        self.state.set(uia.take_snapshot(lambda: self.root))
        self.sid = self.state.current.id
        self.stop = threading.Event()
        self.fake = FakeGui(self.stop)
        self.gui = action_safety.GuardedGui(self.fake, self.stop, Stopped, chunk_chars=4)
        self.hit = AT_POINT
        self.acts = self.make()

    def make(self, **kw):
        return uia.UiaActions(self.gui, self.state, root_provider=lambda: self.root, point_provider=self.point,
                              focus_wait_s=0.05, sleep=lambda s: None, **kw)

    def point(self, x, y):
        return node_at(self.root, x, y) if self.hit is AT_POINT else self.hit

    def clipboard(self):
        clip = FakeClipboard()
        patcher = mock.patch.dict(sys.modules, {"pyperclip": clip})
        patcher.start()
        self.addCleanup(patcher.stop)
        return clip

    def test_non_ascii_text_is_pasted_not_typed(self):
        clip = self.clipboard()
        self.acts.type_into(2, "নমস্কার world", False, True, self.sid)
        self.assertEqual(clip.copied, ["নমস্কার world"])
        self.assertEqual(self.fake.calls, [("hotkey", ("ctrl", "v"), {}), ("press", ("enter",), {})])

    def test_a_stop_before_the_paste_leaves_the_clipboard_alone(self):
        clip = self.clipboard()
        edit = self.n["edit"]
        real = edit.has_focus

        def has_focus():
            if edit.focused:
                self.stop.set()                    # the stop arrives once the field has the focus
            return real()

        edit.has_focus = has_focus
        with self.assertRaises(Stopped):
            self.acts.type_into(2, "নমস্কার", False, False, self.sid)
        self.assertEqual(clip.copied, [])
        self.assertEqual(self.fake.calls, [])

    def test_empty_text_only_focuses_and_can_still_press_enter(self):
        self.acts.type_into(2, "", False, True, self.sid)
        self.assertEqual(self.n["edit"].done, ["focus"])
        self.assertEqual(self.fake.names(), ["press"])

    def test_focus_lost_before_enter_means_no_enter(self):
        edit = self.n["edit"]
        real = edit.has_focus
        seen = {"n": 0}

        def has_focus():
            seen["n"] += 1
            return real() if seen["n"] <= 2 else False     # focused for the checks before the text, gone after it

        edit.has_focus = has_focus
        with self.assertRaises(uia.ElementSkipped) as cm:
            self.acts.type_into(2, "hi", False, True, self.sid)
        self.assertIn("before Enter", cm.exception.reason)
        self.assertFalse(cm.exception.refused)
        self.assertEqual(self.fake.names(), ["write"])              # the text went out, Enter did not

    def test_focus_lost_before_the_text_means_no_text(self):
        edit = self.n["edit"]
        real = edit.has_focus
        seen = {"n": 0}

        def has_focus():
            seen["n"] += 1
            return real() if seen["n"] <= 1 else False

        edit.has_focus = has_focus
        with self.assertRaises(uia.ElementSkipped) as cm:
            self.acts.type_into(2, "hi", True, False, self.sid)
        self.assertIn("before typing", cm.exception.reason)
        self.assertNotIn("write", self.fake.names())

    def test_text_that_is_not_a_string_is_refused(self):
        for bad in (None, 5, ["a"], b"x"):
            with self.assertRaises(uia.ElementSkipped) as cm:
                self.acts.type_into(2, bad, False, False, self.sid)
            self.assertTrue(cm.exception.refused)
        self.assertEqual(self.fake.calls, [])
        self.assertEqual(self.n["edit"].done, [])

    def test_a_field_whose_password_flag_cannot_be_read_is_treated_as_a_password_field(self):
        class Unreadable(FakeNode):
            @property
            def is_password(self):
                if getattr(self, "armed", False):
                    raise OSError("COM error")
                return False

            @is_password.setter
            def is_password(self, value):
                pass

        edit = Unreadable("Edit", "Search", "search", rect=(0, 0, 200, 30), invoke=False)
        self.root = FakeNode("Window", "w", handle=5, children=[edit])
        self.state.set(uia.take_snapshot(lambda: self.root))
        edit.armed = True
        with self.assertRaises(uia.ElementSkipped) as cm:
            self.make().type_into(0, "hello", False, False, self.state.current.id)
        self.assertTrue(cm.exception.refused)
        self.assertEqual(self.fake.calls, [])

    def test_focus_by_a_real_click_when_uia_focus_does_not_take(self):
        edit = self.n["edit"]
        edit.focusable = False
        clicks = []
        real_click = self.fake.click

        def click(*a, **k):
            real_click(*a, **k)
            clicks.append(a)
            edit.focused = True                    # the click put the caret in the field

        self.fake.click = click
        self.acts.type_into(2, "hi", False, False, self.sid)
        self.assertEqual(clicks, [(400, 330)])
        self.assertEqual(self.fake.names(), ["click", "write"])

    def test_typing_into_something_that_is_not_a_text_field_is_still_tried(self):
        self.acts.type_into(0, "x", False, False, self.sid)         # a Button: focus works in the stand-in tree
        self.assertEqual(self.fake.names(), ["write"])

    def test_covered_element_with_no_pattern_is_skipped(self):
        self.hit = FakeNode("Pane", "overlay")
        self.n["save"]._can = {"invoke": False, "select": False, "toggle": False}
        with self.assertRaises(uia.ElementSkipped) as cm:
            self.acts.click_element(0, self.sid)
        self.assertIn("is covered and cannot be invoked", cm.exception.reason)
        self.assertEqual(self.fake.calls, [])

    def test_covered_checkbox_is_toggled(self):
        self.hit = FakeNode("Pane", "overlay")
        self.n["save"]._can = {"invoke": False, "select": False, "toggle": True}
        self.acts.click_element(0, self.sid)
        self.assertEqual(self.n["save"].done, ["toggle"])
        self.assertEqual(self.fake.calls, [])

    def test_select_on_a_covered_item_falls_back_to_invoke_then_gives_up(self):
        self.hit = FakeNode("Pane", "overlay")
        self.acts.select_element(0, self.sid)                       # no SelectionItem, covered: Invoke
        self.assertEqual(self.n["save"].done, ["invoke"])
        self.n["save"]._can = {"invoke": False, "select": False, "toggle": False}
        with self.assertRaises(uia.ElementSkipped) as cm:
            self.acts.select_element(0, self.sid)
        self.assertIn("cannot be selected", cm.exception.reason)
        self.assertEqual(self.fake.calls, [])

    def test_a_pattern_call_that_blocks_counts_as_done(self):
        # Invoke on a button that opens a modal dialog returns only when the dialog closes.
        release = threading.Event()
        self.addCleanup(release.set)
        self.hit = FakeNode("Pane", "overlay")
        self.n["save"].invoke = lambda: release.wait(10)
        t0 = time.monotonic()
        self.make(pattern_timeout_s=0.05).click_element(0, self.sid)
        self.assertLess(time.monotonic() - t0, 5)
        self.assertEqual(self.fake.calls, [])

    def test_a_check_that_crashes_is_reported_not_raised(self):
        def broken():
            raise OSError("UIA core not available")

        acts = uia.UiaActions(self.gui, self.state, root_provider=broken)
        self.assertEqual(acts.verify(0, self.sid), "accessibility check failed (OSError)")

    def test_an_index_that_is_not_in_the_list(self):
        for bad in (99, -1, "0", None):
            self.assertIn("is not in the current UI element list", self.acts.verify(bad, self.sid))

    def test_no_window_in_front(self):
        acts = uia.UiaActions(self.gui, self.state, root_provider=lambda: None)
        self.assertEqual(acts.verify(0, self.sid), "no window is in front any more")

    def test_an_element_scrolled_out_of_view_is_skipped(self):
        self.n["save"].offscreen = True
        self.assertIn("is not visible now", self.acts.verify(0, self.sid))
        self.n["save"].offscreen = False
        self.n["save"].rect = (10, 10, 10, 10)                      # collapsed to nothing
        self.assertIn("is not visible now", self.acts.verify(0, self.sid))

    def test_of_two_look_alikes_the_one_with_the_same_identity_is_used(self):
        a = FakeNode("ListItem", "Item", "", rect=(0, 0, 100, 20), rid=(1,))
        b = FakeNode("ListItem", "Item", "", rect=(0, 300, 100, 320), rid=(2,))
        self.root = FakeNode("Window", "list", handle=3, children=[a, b])
        self.state.set(uia.take_snapshot(lambda: self.root))
        self.make().click_element(1, self.state.current.id)
        self.assertEqual(self.fake.calls[0][1], (50, 310))
        # Identities gone (the list was rebuilt): the nearest look-alike is taken.
        a.runtime_id, b.runtime_id = (8,), (9,)
        self.fake.calls.clear()
        self.make().click_element(1, self.state.current.id)
        self.assertEqual(self.fake.calls[0][1], (50, 310))

    def test_an_unnamed_element_is_found_again_only_by_its_identity(self):
        item = FakeNode("ListItem", "", "", rect=(0, 0, 100, 20), rid=(7,))
        self.root = FakeNode("Window", "list", handle=3, children=[item])
        self.state.set(uia.take_snapshot(lambda: self.root))
        sid = self.state.current.id
        self.assertIsNone(self.make().verify(0, sid))
        item.runtime_id = (8,)
        self.assertIn("is gone", self.make().verify(0, sid))

    def test_stop_while_waiting_for_the_focus(self):
        edit = self.n["edit"]
        edit.focusable = False
        slept = []

        def sleep(seconds):
            slept.append(seconds)
            self.stop.set()

        acts = uia.UiaActions(self.gui, self.state, root_provider=lambda: self.root, point_provider=lambda x, y: None,
                              focus_wait_s=5.0, sleep=sleep)
        with self.assertRaises(Stopped):
            acts.type_into(2, "hi", False, False, self.sid)
        self.assertEqual(self.fake.calls, [])
        self.assertEqual(len(slept), 1)


if __name__ == "__main__":
    unittest.main()
