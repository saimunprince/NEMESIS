"""teach/steps.py and teach/watch.py (R6 teach by showing): pure parts, on any OS.

No real hooks, mouse or keyboard: the step builder gets made-up inputs with made-up places, and the
hook callback is driven with fake Windows functions to show it only looks (never swallows, changes
or sends an input).
"""

from __future__ import annotations

import unittest
from unittest import mock

from jarvis_voice.teach import steps as st
from jarvis_voice.teach import watch

NONE = (False, False, False, False)
SHIFT = (True, False, False, False)
CTRL = (False, True, False, False)
CTRL_ALT = (False, True, True, False)

NOTEPAD = st.Place(hwnd=10, app="notepad.exe", window="Untitled - Notepad", name="Text editor", role="Document")
FILE_MENU = st.Place(hwnd=10, app="notepad.exe", window="Untitled - Notepad", name="File", role="MenuItem")
LOGIN_USER = st.Place(hwnd=20, app="chrome.exe", window="Sign in", name="User name", role="Edit")
LOGIN_PASS = st.Place(hwnd=20, app="chrome.exe", window="Sign in", name="Password", role="Edit", password=True)
OK_BUTTON = st.Place(hwnd=20, app="chrome.exe", window="Sign in", name="Sign in", role="Button")


def type_text(builder: st.StepBuilder, text: str, place: st.Place, at: int = 1000, **kw) -> None:
    for i, ch in enumerate(text):
        vk = ord(ch.upper()) if ch.isalnum() else 0x20
        builder.key(at + i * 50, vk, NONE, ch, place, **kw)


class StepTests(unittest.TestCase):
    def test_click_then_typing_is_two_steps_with_names(self):
        b = st.StepBuilder()
        b.click(100, "left", NOTEPAD)
        type_text(b, "hello world", NOTEPAD)
        steps = b.result()["steps"]
        self.assertEqual([s["kind"] for s in steps], ["click", "type"])
        self.assertEqual(steps[0]["name"], "Text editor")
        self.assertEqual(steps[0]["app"], "notepad.exe")
        self.assertEqual(steps[1]["text"], "hello world")
        self.assertFalse(steps[1]["password"])

    def test_password_box_never_keeps_characters_or_their_count(self):
        b = st.StepBuilder()
        b.click(0, "left", LOGIN_USER)
        type_text(b, "prince", LOGIN_USER)
        b.key(900, 0x09, NONE, "\t", LOGIN_USER)
        type_text(b, "s3cret!", LOGIN_PASS, at=1000)
        b.key(2000, 0x0D, NONE, "\r", LOGIN_PASS)
        result = b.result()
        kinds = [s["kind"] for s in result["steps"]]
        self.assertEqual(kinds, ["click", "type", "key", "type", "key"])
        password_step = result["steps"][3]
        self.assertTrue(password_step["password"])
        self.assertEqual(password_step["text"], "")
        self.assertEqual(password_step["dropped"], 0)   # not even how many characters
        self.assertNotIn("s3cret", repr(result))
        self.assertEqual(result["notes"]["password"], 1)

    def test_a_box_found_to_be_a_password_box_loses_what_was_kept(self):
        b = st.StepBuilder()
        unsure = st.Place(hwnd=20, app="x.exe", window="w", name="Code", role="Edit", password=False)
        type_text(b, "ab", unsure)
        b.key(5000, ord("C"), NONE, "c", st.Place(hwnd=20, app="x.exe", window="w", name="Code", role="Edit", password=True))
        step = b.result()["steps"][0]
        self.assertTrue(step["password"])
        self.assertEqual(step["text"], "")

    def test_unknown_box_or_late_read_keeps_no_character(self):
        b = st.StepBuilder()
        unknown = st.Place(hwnd=5, app="a.exe", window="w", name="Box", role="Edit", password=None)
        type_text(b, "abc", unknown)
        self.assertEqual(b.result()["steps"][0]["text"], "")
        self.assertEqual(b.result()["steps"][0]["dropped"], 3)
        b2 = st.StepBuilder()
        type_text(b2, "abc", NOTEPAD, stale=True)
        self.assertEqual(b2.result()["steps"][0]["text"], "")
        self.assertEqual(b2.result()["notes"]["dropped"], 3)

    def test_private_and_own_windows_are_only_counted(self):
        b = st.StepBuilder()
        b.click(0, "left", st.Place(hwnd=1, private=True))
        b.key(10, ord("A"), NONE, "a", st.Place(hwnd=1, private=True))
        b.click(20, "left", st.Place(hwnd=2, own=True))
        result = b.result()
        self.assertEqual(result["steps"], [])
        self.assertEqual(result["notes"]["private"], 2)
        self.assertEqual(result["notes"]["own"], 1)

    def test_shortcuts_keys_repeats_and_the_emergency_stop(self):
        b = st.StepBuilder()
        b.key(0, ord("S"), CTRL, None, NOTEPAD)
        b.key(10, 0x28, NONE, None, NOTEPAD)
        b.key(20, 0x28, NONE, None, NOTEPAD)
        b.key(30, 0x09, SHIFT, None, NOTEPAD)
        b.key(40, 0x1B, CTRL_ALT, None, NOTEPAD)   # ctrl+alt+Escape: the emergency stop
        steps = b.result()["steps"]
        self.assertEqual([(s["kind"], s["keys"], s["repeat"]) for s in steps],
                         [("shortcut", "ctrl+s", 1), ("key", "Down", 2), ("key", "shift+Tab", 1)])

    def test_altgr_character_is_typing_and_backspace_edits_text(self):
        b = st.StepBuilder()
        b.key(0, ord("Q"), CTRL_ALT, "@", NOTEPAD)
        b.key(10, ord("X"), NONE, "x", NOTEPAD)
        b.key(20, st.VK_BACK, NONE, "\b", NOTEPAD)
        self.assertEqual(b.result()["steps"][0]["text"], "@")
        b.key(30, st.VK_BACK, NONE, "\b", FILE_MENU)  # not typing there: a key step
        self.assertEqual(b.result()["steps"][-1]["keys"], "BackSpace")

    def test_double_click_and_space_on_a_button(self):
        b = st.StepBuilder()
        b.click(0, "left", OK_BUTTON)
        b.click(200, "left", OK_BUTTON)
        b.click(5000, "left", OK_BUTTON)
        b.key(5100, 0x20, NONE, " ", OK_BUTTON)
        steps = b.result()["steps"]
        self.assertTrue(steps[0]["double"])
        self.assertFalse(steps[1]["double"])
        self.assertEqual(steps[2]["keys"], "space")

    def test_limits_count_what_is_left_out(self):
        b = st.StepBuilder(max_steps=2, max_text=3)
        type_text(b, "abcdef", NOTEPAD)
        b.click(9000, "left", FILE_MENU)
        b.click(9900, "right", OK_BUTTON)
        result = b.result()
        self.assertEqual(len(result["steps"]), 2)
        self.assertEqual(result["steps"][0]["text"], "abc")
        self.assertEqual(result["notes"]["dropped"], 3)
        self.assertEqual(result["notes"]["over"], 1)

    def test_names_are_cleaned_screen_text(self):
        place = st.Place(hwnd=1, app="APP.EXE", window='Say "hi"\n' + "x" * 200, name="  Save\t now ", role="Button")
        where = place.where()
        self.assertEqual(where["app"], "app.exe")
        self.assertNotIn('"', where["window"])
        self.assertLessEqual(len(where["window"]), st.TITLE_CHARS)
        self.assertEqual(where["name"], "Save now")

    def test_key_names_are_the_engine_key_tool_names(self):
        try:
            from jarvis_voice import hands
        except Exception as err:  # noqa: BLE001 — hands needs the screen packages of the runtime
            self.skipTest(f"hands.py not importable here: {err}")
        for vk, name in {**st.NAMED_KEYS, **st.CHORD_KEYS}.items():
            self.assertEqual(hands.parse_keys(name)[0][-1], vk, name)
        self.assertEqual(hands.parse_keys("ctrl+shift+s")[0], [0x11, 0x10, 0x53])


class PassiveHookTests(unittest.TestCase):
    def test_hook_always_passes_the_input_on(self):
        seen = []
        calls = []

        def call_next(hook, n_code, w_param, l_param):
            calls.append((hook, n_code, w_param, l_param))
            return 1234   # whatever the next hook says goes back unchanged

        proc = watch.passive_proc(lambda w, l: seen.append((w, l)), call_next)
        self.assertEqual(proc(0, watch.WM_KEYDOWN, 99), 1234)
        self.assertEqual(proc(-1, watch.WM_KEYDOWN, 99), 1234)   # not HC_ACTION: not noted, still passed on
        self.assertEqual(seen, [(watch.WM_KEYDOWN, 99)])
        self.assertEqual(len(calls), 2)

    def test_an_error_while_noting_never_stops_the_input(self):
        def broken(_w, _l):
            raise RuntimeError("boom")

        proc = watch.passive_proc(broken, lambda *_a: 0)
        self.assertEqual(proc(0, watch.WM_LBUTTONDOWN, 1), 0)

    def test_feed_ignores_injected_input_and_notes_real_downs(self):
        items = []
        feed = watch.HookFeed(items.append, clock=lambda: 5.0)
        feed.keyboard(watch.WM_KEYDOWN, ord("A"), 30, watch.LLKHF_INJECTED)       # software: ignored
        feed.keyboard(watch.WM_KEYDOWN, 0xA2, 29, 0)                               # ctrl down
        feed.keyboard(watch.WM_KEYDOWN, ord("S"), 31, 0)
        feed.keyboard(watch.WM_KEYUP, ord("S"), 31, 0)
        feed.keyboard(watch.WM_KEYUP, 0xA2, 29, 0)
        feed.mouse(watch.WM_LBUTTONDOWN, 10, 20, watch.LLMHF_INJECTED)            # software: ignored
        feed.mouse(watch.WM_RBUTTONDOWN, 10, 20, 0)
        feed.mouse(0x0200, 10, 20, 0)                                              # a move: not an input step
        self.assertEqual(items[0][:3], ("key", 5.0, 0xA2))
        self.assertEqual(items[1][2], ord("S"))
        self.assertEqual(items[1][4], (False, True, False, False))                # ctrl held at that moment
        self.assertEqual(items[2], ("click", 5.0, "right", 10, 20))
        self.assertEqual(len(items), 3)

    def test_main_off_windows_says_so(self):
        if watch.IS_WINDOWS:
            self.skipTest("Windows: main would install real hooks")
        self.assertEqual(watch.main(), 2)


class _Clock:
    """A made-up perf_counter: the slow focus/password read moves it on."""

    def __init__(self) -> None:
        self.t = 100.0

    def perf_counter(self) -> float:
        return self.t


class _User32:
    @staticmethod
    def GetForegroundWindow():
        return 20


SEARCH = st.Place(hwnd=20, app="chrome.exe", window="Inbox", name="Search mail", role="Edit", password=False)


class RecorderReadTimingTests(unittest.TestCase):
    """Recorder._handle: a typed character is kept only when the password-box read is sure to be the
    box the key went to. No hooks, no UI Automation: the reads are made up and take made-up time."""

    def setUp(self):
        self.clock = _Clock()
        for target, name, value in ((watch, "time", self.clock), (watch, "_user32", _User32()),
                                    (watch, "to_char", lambda vk, scan, mods, caps, hwnd: chr(vk).lower())):
            patcher = mock.patch.object(target, name, value, create=True)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.rec = watch.Recorder(0, lambda _m: None)
        self.reads = []   # (place, seconds the read takes, inputs pressed while it runs)

        def place_for_key(_self, typing_maybe):
            place, takes, during = self.reads.pop(0)
            for later in during:
                self.rec.queue.put(later)
            self.clock.t += takes
            return place

        patcher = mock.patch.object(watch.Recorder, "place_for_key", place_for_key)
        patcher.start()
        self.addCleanup(patcher.stop)

    def key(self, ch: str, at: float) -> tuple:
        return ("key", at, ord(ch.upper()), 0, NONE, False)

    def type_password(self):
        for ch in "secret":
            self.reads.append((LOGIN_PASS, 0.005, ()))
            self.rec._handle(self.key(ch, self.clock.t))
            self.clock.t += 0.1

    def kept_text(self) -> list[str]:
        return [s["text"] for s in self.rec.builder.result()["steps"] if s["kind"] == "type" and not s["password"] and s["text"]]

    def test_a_read_that_lands_late_keeps_no_character(self):
        # The review's case: the last key waited 0.2 s in the queue, its read took 0.45 s more and found
        # another (normal) box. Timed after the reads it is 0.65 s late: nothing is kept.
        self.type_password()
        self.reads.append((SEARCH, 0.45, ()))
        self.rec._handle(self.key("7", self.clock.t - 0.2))
        self.assertEqual(self.kept_text(), [])
        steps = self.rec.builder.result()["steps"]
        self.assertTrue(steps[0]["password"])
        self.assertEqual(steps[1]["dropped"], 1)
        self.assertNotIn("secret", repr(self.rec.builder.result()))

    def test_tab_or_click_before_the_read_finished_keeps_no_character(self):
        # A fast read (60 ms, under STALE_MS) but Tab was pressed 30 ms after the key, before the read
        # landed on the next box: the read is not trusted for that key.
        for later in (("key", None, 0x09, 15, NONE, False), ("click", None, "left", 5, 5)):
            with self.subTest(later=later[0]):
                self.rec.builder = st.StepBuilder()
                self.type_password()
                at = self.clock.t
                pressed = (later[0], at + 0.03) + later[2:]
                self.reads.append((SEARCH, 0.06, (pressed,)))
                self.rec._handle(self.key("7", at))
                self.assertEqual(self.kept_text(), [])
                while not self.rec.queue.empty():
                    self.rec.queue.get_nowait()

    def test_input_after_the_read_or_a_modifier_alone_does_not_drop_normal_typing(self):
        # Normal typing in a normal box: each read is done before the next key; a Shift going down
        # during a read (for the next capital) moves no focus.
        for i, ch in enumerate("hello"):
            during = (("key", self.clock.t + 0.002, 0xA0, 42, NONE, False),) if i == 2 else ()
            self.reads.append((SEARCH, 0.005, during))
            self.rec._handle(self.key(ch, self.clock.t))
            self.clock.t += 0.08
            while not self.rec.queue.empty():
                self.rec.queue.get_nowait()
        self.assertEqual(self.kept_text(), ["hello"])

    def test_a_key_pressed_after_the_read_finished_does_not_count(self):
        self.reads.append((SEARCH, 0.01, (("key", self.clock.t + 0.5, 0x0D, 28, NONE, False),)))
        self.rec._handle(self.key("a", self.clock.t))
        self.assertEqual(self.kept_text(), ["a"])


if __name__ == "__main__":
    unittest.main()
