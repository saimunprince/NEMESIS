"""Freefall audit wave F1, items F1, F2, F3 and F5 (docs/FREEFALL_AUDIT.md).

No real input anywhere: the hands send to tests/test_cov4_hands.py's FakeUser32 (a recorder), the
input watch gets its events from the tests (its Windows hooks are never installed here), and the
focused box is a stand-in. No real screen, window, keyboard or mouse is touched.
"""

from __future__ import annotations

import asyncio
import ctypes
import threading
import time
import unittest
from unittest import mock

from jarvis_voice import action_checks as ac
from jarvis_voice import hands, input_watch
from jarvis_voice.config import ScreenLimits
from jarvis_voice.screen import (
    CREDENTIAL_BOX,
    PASSWORD_BOX,
    TOOK_INPUT,
    UNKNOWN_BOX,
    ScreenTools,
)
from tests.test_cov4_hands import WINDOWS_ONLY, FakeUser32, keys
from tests.test_screen_checks import MIDDLE, CheckedHands, Turn, checks_of, did, run, text
from tests.test_eyes import FakeFinder


class TaggingUser32(FakeUser32):
    """FakeUser32 that also keeps each SendInput call apart and the dwExtraInfo of every record."""

    def __init__(self) -> None:
        super().__init__()
        self.calls: list[int] = []
        self.extra: list[int] = []

    def SendInput(self, count, batch, size):  # noqa: N802
        self.calls.append(count)
        for item in batch:
            self.extra.append(int(item.mi.dwExtraInfo if item.type == hands._INPUT_MOUSE else item.ki.dwExtraInfo))
        return super().SendInput(count, batch, size)


@unittest.skipUnless(hands.IS_WINDOWS, WINDOWS_ONLY)
class _Faked(unittest.TestCase):
    def setUp(self) -> None:
        self.user32 = TaggingUser32()
        patcher = mock.patch.object(hands, "_user32", self.user32)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.hands = hands.Hands()
        self.addCleanup(self.hands._pool.shutdown, False)
        self.pauses: list[float] = []
        self.on_pause = None
        self.hands._pause = self._pause

    def _pause(self, seconds: float) -> None:
        self.pauses.append(seconds)
        if self.on_pause is not None:
            self.on_pause(len(self.pauses))


def unicode_typed(fake: FakeUser32) -> str:
    units = [e[2] for e in fake.sent if e[0] == "key" and e[3] & hands._KEY_UNICODE and not e[3] & hands._KEY_UP]
    return b"".join(u.to_bytes(2, "little") for u in units).decode("utf-16-le")


# ── F1: tag and pace ──────────────────────────────────────────────────────────


class TagAndPace(_Faked):
    def test_every_input_carries_the_tag(self) -> None:
        self.hands.click(10, 10)
        self.hands.press([[0x11, 0x53]])
        self.hands.scroll("down", 2)
        self.hands.type_text("hi\n")
        self.assertTrue(self.user32.extra)
        self.assertEqual(set(self.user32.extra), {input_watch.INPUT_TAG})

    def test_one_character_per_call_with_the_gap(self) -> None:
        self.hands.configure(hands.InputStyle(one_by_one=True, gap_secs=0.015))
        self.hands.type_text("ab😀\r\nc\t")
        # a, b, the emoji (a surrogate pair stays in one call), Return, c, Tab: six calls of one character each.
        self.assertEqual(self.user32.calls, [2, 2, 4, 2, 2, 2])
        self.assertEqual(unicode_typed(self.user32), "ab😀c")
        self.assertEqual(keys(self.user32), [(hands._VK_RETURN, False), (hands._VK_RETURN, True), (hands._VK_TAB, False), (hands._VK_TAB, True)])
        self.assertEqual(self.pauses, [0.015] * 5)   # between characters, never before the first

    def test_bursts_stay_the_default(self) -> None:
        self.hands.type_text("x" * 30)
        self.assertEqual(self.user32.calls, [24, 24, 12])


# ── F2: held modifiers and the window in front ───────────────────────────────


class ModifierGuard(_Faked):
    def test_a_held_ctrl_refuses_and_sends_nothing(self) -> None:
        self.user32.held = frozenset({0xA2})
        for action in (lambda: self.hands.type_text("w"), lambda: self.hands.click(5, 5),
                       lambda: self.hands.press([[0x57]]), lambda: self.hands.scroll("down", 1),
                       lambda: self.hands.drag((1, 1), (9, 9))):
            with self.assertRaises(hands.HandsError) as caught:
                action()
            self.assertIn("Ctrl is held down", str(caught.exception))
        self.assertEqual(self.user32.sent, [])
        # It waited a moment each time before refusing (first value: 0.5 s in 0.05 s steps).
        self.assertEqual(self.pauses.count(hands.MODIFIER_STEP_SECS), 5 * round(hands.MODIFIER_WAIT_SECS / hands.MODIFIER_STEP_SECS))

    def test_let_go_in_time_and_the_input_goes(self) -> None:
        self.user32.held = frozenset({0xA0, 0x5C})

        def let_go(count: int) -> None:
            if count == 2:
                self.user32.held = frozenset()

        self.on_pause = let_go
        self.hands.type_text("w")
        self.assertEqual(unicode_typed(self.user32), "w")

    def test_names_both_keys(self) -> None:
        self.user32.held = frozenset({0xA1, 0xA4})
        with self.assertRaises(hands.HandsError) as caught:
            self.hands.type_text("w")
        self.assertIn("Shift and Alt is held down", str(caught.exception))

    def test_switched_off(self) -> None:
        self.hands.configure(hands.InputStyle(modifier_guard=False))
        self.user32.held = frozenset({0xA2})
        self.hands.type_text("w")
        self.assertEqual(unicode_typed(self.user32), "w")

    def test_a_modifier_pressed_part_way_stops_the_line(self) -> None:
        self.hands.configure(hands.InputStyle(one_by_one=True))

        def press_ctrl(count: int) -> None:
            if count == 3:
                self.user32.held = frozenset({0xA3})

        self.on_pause = press_ctrl
        with self.assertRaises(hands.TypingCut) as caught:
            self.hands.type_text("abcdef")
        self.assertEqual((caught.exception.sent, caught.exception.total), (3, 6))
        self.assertEqual(unicode_typed(self.user32), "abc")
        self.assertIn("Ctrl went down", str(caught.exception))


class WindowLock(_Faked):
    def setUp(self) -> None:
        super().setUp()
        grace = mock.patch.object(hands, "WINDOW_GRACE_SECS", -1.0)   # the grace is over at once
        grace.start()
        self.addCleanup(grace.stop)

    def switch_at(self, at: int, to: int = 200) -> None:
        def switch(count: int) -> None:
            if count == at:
                self.user32.front = to

        self.on_pause = switch

    def test_another_window_stops_the_line_at_once(self) -> None:
        self.hands.configure(hands.InputStyle(one_by_one=True))
        self.switch_at(4)
        with self.assertRaises(hands.TypingCut) as caught:
            self.hands.type_text("secret words")
        self.assertEqual((caught.exception.sent, caught.exception.total), (4, 12))
        self.assertEqual(unicode_typed(self.user32), "secr")
        self.assertIn("Another window came to the front", str(caught.exception))

    def test_in_bursts_it_stops_at_the_next_burst(self) -> None:
        self.switch_at(1)
        with self.assertRaises(hands.TypingCut) as caught:
            self.hands.type_text("y" * 30)
        self.assertEqual(caught.exception.sent, 12)
        self.assertEqual(len(unicode_typed(self.user32)), 12)

    def test_no_window_for_a_moment_is_not_a_change(self) -> None:
        self.hands.configure(hands.InputStyle(one_by_one=True))
        self.switch_at(2, to=0)
        self.hands.type_text("hello")
        self.assertEqual(unicode_typed(self.user32), "hello")

    def test_a_change_after_the_last_character_does_not_count(self) -> None:
        self.switch_at(2)                 # bursts: the pause after the final Return
        self.hands.type_text("abc\n")   # Return opened another window; nothing was left to type
        self.assertEqual(unicode_typed(self.user32), "abc")

    def test_switched_off(self) -> None:
        self.hands.configure(hands.InputStyle(one_by_one=True, window_lock=False))
        self.switch_at(2)
        self.hands.type_text("hello")
        self.assertEqual(unicode_typed(self.user32), "hello")


@unittest.skipUnless(hands.IS_WINDOWS, WINDOWS_ONLY)
class WindowGrace(_Faked):
    """The real WINDOW_GRACE_SECS: only the shell's own Start / Search window is followed at the start of a line."""

    EXES = {100: r"C:\Windows\SystemApps\Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy\StartMenuExperienceHost.exe",
            300: r"C:\Windows\SystemApps\MicrosoftWindows.Client.CBS_cw5n1h2txyewy\SearchHost.exe",
            400: r"C:\Program Files\Chat\chat.exe",
            777: r"C:\Program Files\Chat\chat.exe"}

    def setUp(self) -> None:
        super().setUp()
        exe = mock.patch.object(hands.desktop, "_exe_of", lambda hwnd: self.EXES.get(int(hwnd), ""))
        exe.start()
        self.addCleanup(exe.stop)

    def switch(self, fronts: dict[int, int]) -> None:
        def at(count: int) -> None:
            if count in fronts:
                self.user32.front = fronts[count]

        self.on_pause = at

    def test_one_change_right_at_the_start_is_followed(self) -> None:
        # Typing into the Start menu opens the search window: that first change inside the grace is followed,
        # a second one stops the line.
        self.hands.configure(hands.InputStyle(one_by_one=True))
        self.switch({1: 300, 3: 400})
        with self.assertRaises(hands.TypingCut) as caught:
            self.hands.type_text("notepad")
        self.assertEqual(caught.exception.sent, 3)

    def test_the_start_menu_search_is_typed_into(self) -> None:
        self.switch({1: 300})
        self.hands.type_text("notepad and more words")
        self.assertEqual(unicode_typed(self.user32), "notepad and more words")

    def test_a_pop_up_after_the_first_burst_stops_the_line(self) -> None:
        # The review's repro: in bursts, another program's window came to the front right after the first
        # burst, well inside the grace; it used to be followed and 69 more characters went into it.
        self.switch({1: 777})
        with self.assertRaises(hands.TypingCut) as caught:
            self.hands.type_text("my message to Alice: " + "x" * 60)
        self.assertEqual(caught.exception.sent, 12)
        self.assertEqual(len(unicode_typed(self.user32)), 12)

    def test_a_pop_up_at_the_second_character_stops_the_line(self) -> None:
        self.hands.configure(hands.InputStyle(one_by_one=True))
        self.switch({1: 777})
        with self.assertRaises(hands.TypingCut) as caught:
            self.hands.type_text("hello there")
        self.assertEqual(caught.exception.sent, 1)

    def test_a_window_whose_program_cannot_be_read_is_not_followed(self) -> None:
        self.switch({1: 555})   # no exe known: not followed

        def broken(hwnd):
            raise OSError("access denied")

        with mock.patch.object(hands.desktop, "_exe_of", broken), self.assertRaises(hands.TypingCut):
            self.hands.type_text("y" * 30)
        self.assertFalse(hands._shell_search(555))


# ── F3: the input watch ──────────────────────────────────────────────────────


class Clock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


class WatchLogic(unittest.TestCase):
    def test_counts_keys_clicks_and_wheel_never_its_own_or_moves(self) -> None:
        clock = Clock()
        watch = input_watch.InputWatch(clock)
        watch.handle(input_watch.WM_KEYDOWN, tagged=True)
        watch.handle(0x0200, tagged=False)        # a pointer move: the drift check's job
        watch.handle(0x0101, tagged=False)        # a key going up
        self.assertFalse(watch.user_input())
        self.assertEqual(watch.tagged_seen, 1)
        for kind in (input_watch.WM_KEYDOWN, input_watch.WM_SYSKEYDOWN, input_watch.WM_LBUTTONDOWN,
                     input_watch.WM_RBUTTONDOWN, input_watch.WM_MOUSEWHEEL):
            watch.handle(kind, tagged=False)
        self.assertTrue(watch.user_input())
        self.assertEqual(watch.user_events, 5)
        clock.now += 2.0
        self.assertAlmostEqual(watch.idle_for(), 2.0)
        watch.rebase()
        self.assertFalse(watch.user_input())

    def test_nothing_about_the_key_is_kept(self) -> None:
        watch = input_watch.InputWatch()
        watch.handle(input_watch.WM_KEYDOWN, tagged=False)
        self.assertEqual(set(vars(watch)) & {"keys", "vk", "last_key", "keycode"}, set())

    def test_health_the_hooks_must_see_the_hands_own_input(self) -> None:
        clock = Clock()
        watch = input_watch.InputWatch(clock)
        watch.before_send()
        clock.now += 0.5
        self.assertIsNone(watch.problem())
        watch.handle(input_watch.WM_KEYDOWN, tagged=True)
        clock.now += 5
        self.assertIsNone(watch.problem())            # it arrived: healthy
        watch.before_send()
        clock.now += input_watch.HEALTH_S + 0.1
        problem = watch.problem()
        self.assertIn("stopped working", problem)     # Windows took the hook away silently: fail closed
        self.assertIn("input_watch", problem)
        self.assertIsNotNone(watch.problem())         # and it stays failed

    def test_a_refused_send_drops_only_its_own_check(self) -> None:
        clock = Clock()
        watch = input_watch.InputWatch(clock)
        self.assertTrue(watch.before_send())          # this send started the check
        watch.not_sent()
        clock.now += input_watch.HEALTH_S + 1
        self.assertIsNone(watch.problem())
        self.assertTrue(watch.before_send())
        self.assertFalse(watch.before_send())         # a check already waits: a later send does not own it
        clock.now += input_watch.HEALTH_S + 0.1
        self.assertIn("stopped working", watch.problem())

    def test_a_hook_that_cannot_go_in_or_ends_fails_closed(self) -> None:
        def refuse(watch):
            raise OSError("no hook")

        watch = input_watch.InputWatch().start(refuse)
        self.assertIn("stopped working", watch.problem())

        def ends(watch):
            watch._ready.set()

        watch = input_watch.InputWatch().start(ends)
        watch._thread.join(1)
        self.assertIn("thread ended", watch.problem())


def blocking_installer(watch: input_watch.InputWatch) -> None:
    """Stands in for the Windows hooks: ready at once, runs until stopped."""
    watch._ready.set()
    while not watch._stopping:
        time.sleep(0.005)


class Arming(unittest.TestCase):
    def setUp(self) -> None:
        patcher = mock.patch.object(input_watch, "installer", blocking_installer)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self._clean)

    @staticmethod
    def _clean() -> None:
        watch = input_watch._current
        input_watch._owners.clear()
        input_watch._current = None
        if watch is not None:
            watch.stop()

    def test_one_watch_for_every_owner_and_it_goes_when_the_last_lets_go(self) -> None:
        a, b = object(), object()
        first = input_watch.arm(a)
        first.handle(input_watch.WM_KEYDOWN, tagged=False)
        self.assertIs(input_watch.arm(b), first)
        self.assertFalse(first.user_input())          # arming starts the count again
        input_watch.disarm(a)
        self.assertIs(input_watch.current(), first)
        input_watch.disarm(b)
        self.assertIsNone(input_watch.current())
        self.assertFalse(first._thread.is_alive())
        self.assertIsNone(first.problem())             # stopped on purpose is not a failure

    def test_hands_take_the_controls_back_or_stop(self) -> None:
        owner = object()
        watch = input_watch.arm(owner)
        h = hands.Hands()
        self.addCleanup(h._pool.shutdown, False)
        h._check()                                     # nothing yet
        watch.handle(input_watch.WM_LBUTTONDOWN, tagged=False)
        with self.assertRaises(hands.UserTookMouse) as caught:
            h._check()
        self.assertTrue(caught.exception.by_input)
        watch.rebase()
        watch.error = "test"
        with self.assertRaises(hands.HandsError) as caught:
            h._check()
        self.assertIn("stopped working", str(caught.exception))
        input_watch.disarm(owner)
        h._check()                                     # off again: nothing checked


@unittest.skipUnless(hands.IS_WINDOWS, WINDOWS_ONLY)
class WatchMidLine(_Faked):
    """The real `_pause` between typed characters hears the watch: a key from the user stops the line."""

    def test_a_click_part_way_stops_the_typing(self) -> None:
        del self.hands._pause
        self.hands.available = False   # no corner reads
        self.hands.configure(hands.InputStyle(one_by_one=True, gap_secs=0.001))
        watch = input_watch.InputWatch()
        sent_calls = {"n": 0}
        real = self.user32.SendInput

        def send(count, batch, size):
            sent_calls["n"] += 1
            if sent_calls["n"] == 3:
                watch.handle(input_watch.WM_LBUTTONDOWN, tagged=False)
            watch.handle(input_watch.WM_KEYDOWN, tagged=True)   # the hooks see the hands' own key
            return real(count, batch, size)

        self.user32.SendInput = send
        with mock.patch.object(input_watch, "_current", watch):
            with self.assertRaises(hands.UserTookMouse):
                self.hands.type_text("abcdefgh")
        self.assertEqual(unicode_typed(self.user32), "abc")


@unittest.skipUnless(hands.IS_WINDOWS, WINDOWS_ONLY)
class WatchAfterRefusedInput(_Faked):
    """The review's repro: Windows refused the hands' input (an administrator window in front), and 1.5 s later
    the watch was marked lost for good though nothing was wrong with it."""

    def test_a_refused_send_does_not_fail_the_watch(self) -> None:
        clock = Clock()
        watch = input_watch.InputWatch(clock)
        self.user32.accept = False
        with mock.patch.object(input_watch, "_current", watch):
            with self.assertRaises(hands.HandsError) as caught:
                self.hands.press([[0x41]])
            self.assertIn("did not accept the input", str(caught.exception))
            clock.now += 1.5                   # the brain's next action; the user did nothing
            self.user32.accept = True
            self.hands.press([[0x41]])         # used to be refused: "the watch ... stopped working"
        self.assertIsNone(watch.error)

    def test_a_partly_taken_send_keeps_the_check(self) -> None:
        clock = Clock()
        watch = input_watch.InputWatch(clock)
        self.user32.SendInput = lambda count, batch, size: 1   # one of the four records went in
        with mock.patch.object(input_watch, "_current", watch), self.assertRaises(hands.HandsError):
            self.hands.type_text("ab")
        clock.now += input_watch.HEALTH_S + 0.1
        self.assertIn("stopped working", watch.problem())   # that one must arrive: a lost hook still fails closed


# ── F5 and the read-back (action_checks) ─────────────────────────────────────


class CredentialNames(unittest.TestCase):
    def test_credential_boxes(self) -> None:
        for name in ("Password", "Enter PIN", "PIN code", "One-time code", "OTP", "otp_input", "CVV", "CVC2",
                     "Card security code", "Verification code", "2FA code", "Passcode", "txtPassCode", "Recovery phrase",
                     "Kennwort", "Contraseña", "Hasło", "পাসওয়ার্ড", "পাসও\u09dfার্ড", "পিন নম্বর", "ওটিপি দিন",
                     "যাচাই কোড", "पासवर्ड", "ओटीपी"):
            self.assertTrue(ac.credential_name(name), name)

    def test_camel_case_automation_ids(self) -> None:
        # A web box's HTML id is its automation id; an unlabelled box has only that (the review's list).
        for name in ("otpInput", "cardCvv", "pinInput", "txtPin", "pwdField", "verificationCode", "securityCode",
                     "authCode", "smsCode", "twoFactorCode", "mfaCode", "OTPInput", "txtPIN", "PINCode", "otp1",
                     "cvv2Field", "MFA_code", "PINEntry"):
            self.assertTrue(ac.credential_name(name), name)

    def test_ordinary_boxes(self) -> None:
        for name in ("Search", "Email", "User name", "Address", "Phone number", "Message", "Pincode", "Pinned",
                     "Spinner", "Shopping list", "a2fa9c", "Subject", "নাম", "ঠিকানা", "",
                     "shoppingList", "isPinned", "spinnerText", "opinionBox", "postalCode", "zipCode", "userName2",
                     "x2FA9", "searchInput", "emailAddress"):
            self.assertFalse(ac.credential_name(name), name)


class ReadBackRule(unittest.TestCase):
    def test_verdicts(self) -> None:
        box = ("p", "Edit", "q")
        self.assertEqual(ac.read_back("hello", ac.FieldValue(box, ""), ac.FieldValue(box, "hello")).verdict, "typed")
        self.assertEqual(ac.read_back("hello", None, ac.FieldValue(box, "say hello")).verdict, "typed")
        # Already there once: it must be there twice now.
        self.assertEqual(ac.read_back("hi", ac.FieldValue(box, "hi"), ac.FieldValue(box, "hi")).verdict, "differs")
        self.assertEqual(ac.read_back("hi", ac.FieldValue(box, "hi"), ac.FieldValue(box, "hi hi")).verdict, "typed")
        # Another box before: its text does not count.
        self.assertEqual(ac.read_back("hi", ac.FieldValue(("x",), "hi"), ac.FieldValue(box, "hi")).verdict, "typed")
        found = ac.read_back("hello", None, ac.FieldValue(box, "helo"))
        self.assertEqual((found.verdict, found.typed_chars, found.box_chars), ("differs", 5, 4))
        # Line endings and no-break spaces are the same text.
        self.assertEqual(ac.read_back("a b", None, ac.FieldValue(box, "a\u00a0b")).verdict, "typed")
        for after in (None, ac.FieldValue(box, None)):
            self.assertEqual(ac.read_back("hello", None, after).verdict, "not_confirmed")
        for typed in ("a\tb", "line\n", ""):
            self.assertEqual(ac.read_back(typed, None, ac.FieldValue(box, typed)).verdict, "not_confirmed")

    def test_the_text_never_shows(self) -> None:
        value = ac.FieldValue(("p",), "my secret text")
        self.assertNotIn("secret", repr(value))
        found = ac.read_back("other", None, value)
        self.assertNotIn("secret", repr(found))


class FocusedFieldReader(unittest.TestCase):
    """action_checks.focused_field fails closed: a read that times out or breaks is "could not tell"."""

    @unittest.skipUnless(ac.IS_WINDOWS, WINDOWS_ONLY)
    def test_timeout_and_error_are_failed(self) -> None:
        from jarvis_voice import uia

        with mock.patch.object(uia, "_timed", return_value=(False, None)):
            self.assertEqual(ac.focused_field(), ac.FieldCheck(failed=True))
        with mock.patch.object(uia, "_timed", side_effect=OSError("UI Automation is not available")):
            self.assertEqual(ac.focused_field(), ac.FieldCheck(failed=True))
        with mock.patch.object(uia, "_timed", return_value=(True, ac.FieldCheck(credential=True))):
            self.assertEqual(ac.focused_field(), ac.FieldCheck(credential=True))


# ── screen.py: the brain's side ──────────────────────────────────────────────


class BoxHands(CheckedHands):
    """CheckedHands with the Windows readers of F5 and F1 (field_check, field_value) and a configure."""

    def __init__(self) -> None:
        super().__init__()
        self.field: ac.FieldCheck | None = ac.FieldCheck()
        self.values: list[ac.FieldValue | None] = []
        self.value_reads = 0
        self.style = None
        self.cut: hands.TypingCut | None = None
        self.took: hands.UserTookMouse | None = None

    def configure(self, style) -> None:
        self.style = style

    def field_check(self):
        return self.field

    def field_value(self):
        self.value_reads += 1
        return self.values.pop(0) if self.values else None

    def type_text(self, text):
        if self.took is not None:
            raise self.took
        if self.cut is not None:
            raise self.cut
        super().type_text(text)


def make(limits: ScreenLimits | None = None, checks: ac.CheckLimits | None = None):
    hands_ = BoxHands()
    events: list[tuple[str, dict]] = []
    tools = ScreenTools(
        aim="claude", hands=hands_,
        limits=limits or ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0),
        emit=lambda event, **fields: events.append((event, fields)), finder=FakeFinder(), checks=checks,
    )
    tools.bind(Turn())
    return hands_, tools, events


class UnknownAndCredentialBoxes(unittest.TestCase):
    def test_a_box_that_could_not_be_checked_is_not_typed_into(self) -> None:
        hands_, tools, events = make()
        run(tools, "screenshot")
        hands_.field = ac.FieldCheck(failed=True)
        result = run(tools, "type", {"text": "hello"})
        self.assertTrue(result["is_error"])
        self.assertIn(UNKNOWN_BOX, text(result))
        self.assertEqual(did(hands_, "type"), [])
        self.assertFalse(checks_of(events, "password")[-1]["ok"])
        self.assertEqual(checks_of(events, "password")[-1]["reason"], "the focused box could not be checked")

    def test_the_old_behaviour_can_be_switched_back(self) -> None:
        hands_, tools, events = make(checks=ac.CheckLimits(unknown_box_refuses=False))
        run(tools, "screenshot")
        hands_.field = ac.FieldCheck(failed=True)
        self.assertFalse(run(tools, "type", {"text": "hello"})["is_error"])
        self.assertIsNone(checks_of(events, "password")[-1]["ok"])

    def test_pin_and_code_boxes_are_refused_like_passwords(self) -> None:
        hands_, tools, _events = make()
        run(tools, "screenshot")
        hands_.field = ac.FieldCheck(credential=True)
        result = run(tools, "type", {"text": "123456"})
        self.assertIn(CREDENTIAL_BOX, text(result))
        hands_.field = ac.FieldCheck(password=True)
        tools._turn.seq += 1   # a new message of the brain (a refusal skips the rest of its own)
        self.assertIn(PASSWORD_BOX, text(run(tools, "type", {"text": "123456"})))
        hands_.field = ac.FieldCheck(credential=True)
        tools._turn.seq += 1
        self.assertIn(CREDENTIAL_BOX, text(run(tools, "key", {"text": "1 2 3"})))   # writing keys too
        self.assertEqual(did(hands_, "type"), [])
        self.assertEqual(did(hands_, "press"), [])

    def test_an_ordinary_box_is_typed_into(self) -> None:
        hands_, tools, events = make()
        run(tools, "screenshot")
        self.assertFalse(run(tools, "type", {"text": "hello"})["is_error"])
        self.assertEqual(did(hands_, "type"), [("type", "hello")])
        self.assertTrue(checks_of(events, "password")[-1]["ok"])

    def test_a_reader_that_raises_is_unknown_not_go_ahead(self) -> None:
        # The review: a field_check that raised became None and fell back to focused_password, whose "cannot
        # tell" was typed into. A reader that fails is "could not be checked".
        for refuses in (True, False):
            hands_, tools, events = make(checks=ac.CheckLimits(unknown_box_refuses=refuses))
            run(tools, "screenshot")

            def broken():
                raise OSError("UI Automation failed")

            hands_.field_check = broken
            hands_.focused_password = lambda: None
            result = run(tools, "type", {"text": "hello"})
            if refuses:
                self.assertIn(UNKNOWN_BOX, text(result))
                self.assertEqual(did(hands_, "type"), [])
                self.assertEqual(checks_of(events, "password")[-1]["reason"], "the focused box could not be checked")
            else:
                self.assertFalse(result["is_error"])
                self.assertIsNone(checks_of(events, "password")[-1]["ok"])

    def test_a_desk_without_the_reader_still_asks_focused_password(self) -> None:
        hands_, tools, events = make()
        run(tools, "screenshot")
        hands_.field = None                  # this desk has no field_check reader (Linux): as before
        hands_.focused_password = lambda: True
        self.assertIn(PASSWORD_BOX, text(run(tools, "type", {"text": "hello"})))
        self.assertEqual(did(hands_, "type"), [])

    def test_part_way_into_an_unknown_box(self) -> None:
        hands_, tools, _events = make()
        run(tools, "screenshot")

        def after_first(h) -> None:
            h.field = ac.FieldCheck(failed=True)

        hands_.effect = after_first
        result = run(tools, "type", {"text": "alice\tsecret"})
        self.assertIn("PARTLY DONE", text(result))
        self.assertEqual(did(hands_, "type"), [("type", "alice\t")])


class ReadBackOnScreen(unittest.TestCase):
    def limits(self, on: bool) -> ScreenLimits:
        return ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, type_read_back=on)

    def test_off_by_default_reads_nothing(self) -> None:
        hands_, tools, _events = make()
        run(tools, "screenshot")
        result = run(tools, "type", {"text": "hello"})
        self.assertNotIn("Read back", text(result))
        self.assertEqual(hands_.value_reads, 0)

    def test_typed_differs_and_not_confirmed_lengths_only(self) -> None:
        box = ("1", "Edit", "")
        cases = (
            ([ac.FieldValue(box, "x"), ac.FieldValue(box, "xhello")], "Read back from the box: the typed text is in it."),
            ([ac.FieldValue(box, ""), ac.FieldValue(box, "HELLO SECRET"), ac.FieldValue(box, "HELLO SECRET"),
              ac.FieldValue(box, "HELLO SECRET")], "12 characters in the box, 5 typed"),
            ([None, None, None, None], "Not confirmed"),
        )
        for values, expected in cases:
            hands_, tools, events = make(self.limits(True))
            run(tools, "screenshot")
            hands_.values = list(values)
            result = run(tools, "type", {"text": "hello"})
            self.assertFalse(result["is_error"])
            self.assertIn(expected, text(result))
            self.assertNotIn("SECRET", text(result))
            self.assertNotIn("SECRET", repr(events))
            record = checks_of(events, "read_back")[-1]
            self.assertEqual(record["typed"], 5)

    def test_a_line_with_a_tab_is_not_judged(self) -> None:
        hands_, tools, _events = make(self.limits(True))
        run(tools, "screenshot")
        hands_.values = [ac.FieldValue(("1",), "")]
        result = run(tools, "type", {"text": "a\tb"})
        self.assertIn("Not confirmed", text(result))
        self.assertEqual(hands_.value_reads, 1)   # only the read before typing


class TypingCutOnScreen(unittest.TestCase):
    def test_the_brain_hears_how_much_went(self) -> None:
        hands_, tools, events = make()
        run(tools, "screenshot")
        hands_.cut = hands.TypingCut("Another window came to the front while typing", 4, 11)
        result = run(tools, "type", {"text": "hello world"})
        self.assertTrue(result["is_error"])
        self.assertIn("PARTLY DONE: Another window came to the front while typing: 4 of 11 characters were typed", text(result))
        self.assertEqual(result["content"][1]["type"], "image")
        self.assertEqual(checks_of(events, "window")[-1]["sent"], 4)

    def test_settings_reach_the_hands(self) -> None:
        hands_, _tools, _events = make(ScreenLimits(type_char_by_char=True, type_gap_ms=20, modifier_guard=False, window_lock=False))
        self.assertEqual(hands_.style, hands.InputStyle(one_by_one=True, gap_secs=0.02, modifier_guard=False, window_lock=False))
        hands_, _tools, _events = make()
        self.assertEqual(hands_.style, hands.InputStyle())


class TakeoverOnScreen(unittest.TestCase):
    def setUp(self) -> None:
        patcher = mock.patch.object(input_watch, "installer", blocking_installer)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(Arming._clean)

    def test_off_by_default_nothing_is_armed(self) -> None:
        _hands, tools, _events = make()
        run(tools, "screenshot")
        self.assertIsNone(input_watch.current())

    def test_armed_while_screen_work_runs_and_the_brain_waits_for_quiet(self) -> None:
        limits = ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, input_watch=True, takeover_idle_ms=300)
        hands_, tools, _events = make(limits)
        run(tools, "screenshot")
        watch = input_watch.current()
        self.assertIsNotNone(watch)
        watch.handle(input_watch.WM_KEYDOWN, tagged=False)   # they are typing right now
        hands_.took = hands.UserTookMouse("They pressed a key or a mouse button themselves.", by_input=True)
        started = time.monotonic()
        result = run(tools, "type", {"text": "hello"})
        waited = time.monotonic() - started
        self.assertEqual(text(result), TOOK_INPUT)
        self.assertGreaterEqual(waited, 0.25)                 # it waited until they were quiet (300 ms)
        self.assertLess(waited, 5)
        # The halt holds until they speak, with the same words.
        hands_.took = None
        self.assertEqual(text(run(tools, "left_click", MIDDLE)), TOOK_INPUT)
        tools.turn_ended(aborted=False)
        self.assertIsNone(input_watch.current())              # out again when the turn ends

    def test_a_stop_ends_the_wait(self) -> None:
        limits = ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, input_watch=True, takeover_idle_ms=60_000)
        hands_, tools, _events = make(limits)
        run(tools, "screenshot")
        watch = input_watch.current()
        watch.handle(input_watch.WM_KEYDOWN, tagged=False)
        hands_.took = hands.UserTookMouse("", by_input=True)

        async def go():
            task = asyncio.ensure_future(tools.call("type", {"text": "hello"}))
            await asyncio.sleep(0.3)
            self.assertFalse(task.done())     # still waiting for them to be quiet (60 s)
            tools.stop()
            return await asyncio.wait_for(task, 3)

        self.assertEqual(text(asyncio.run(go())), TOOK_INPUT)

    def test_a_watch_that_could_not_be_armed_is_tried_again(self) -> None:
        # The review: _begin marked the job begun before arming, so after one failed arm every later action of
        # the turn skipped arming and the hands acted unwatched with [screen] input_watch on.
        limits = ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, input_watch=True)
        hands_, tools, _events = make(limits)
        real_start = input_watch.InputWatch.start
        tries = {"n": 0}

        def start_once_broken(watch, install=None):
            tries["n"] += 1
            if tries["n"] == 1:
                raise RuntimeError("can't start new thread")
            return real_start(watch, install)

        with mock.patch.object(input_watch.InputWatch, "start", start_once_broken):
            first = run(tools, "screenshot")
            self.assertTrue(first["is_error"])
            self.assertIsNone(input_watch.current())
            self.assertEqual(input_watch._owners, set())     # the failed arm keeps no owner (no hook left behind)
            tools._turn.seq += 1
            self.assertFalse(run(tools, "screenshot")["is_error"])
        self.assertIsNotNone(input_watch.current())          # armed on the next action
        tools.turn_ended(aborted=False)
        self.assertIsNone(input_watch.current())


class FreefallHeaders(unittest.TestCase):
    """Every Python file docs/SOURCE_PROVENANCE.md lists as adapted from freefall carries the MIT header line."""

    HEADER = ("Parts adapted from freefall (https://github.com/walidboulanouar/freefall, commit 67d3757), MIT License, "
              "Copyright (c) 2026 Freefall contributors")

    def test_each_adapted_file_has_the_header(self) -> None:
        import pathlib
        import re

        root = pathlib.Path(__file__).resolve().parents[2]
        doc = (root / "docs" / "SOURCE_PROVENANCE.md").read_text(encoding="utf-8")
        freefall = doc[doc.index("freefall ports"):]
        files = sorted(set(re.findall(r"`(jarvis-voice/[^`]+\.py)` \(adapted", freefall)))
        self.assertIn("jarvis-voice/jarvis_voice/hands.py", files)
        for name in files:
            source = (root / name).read_text(encoding="utf-8")
            flat = " ".join(line.strip().lstrip("#").strip() for line in source.splitlines())
            self.assertIn(self.HEADER, " ".join(flat.split()), name)


class SettingsFile(unittest.TestCase):
    def test_the_new_keys_load_with_their_defaults(self) -> None:
        from jarvis_voice import config

        limits = config._file_settings().screen_limits
        self.assertFalse(limits.input_watch)
        self.assertEqual(limits.takeover_idle_ms, 1500)
        self.assertTrue(limits.modifier_guard)
        self.assertTrue(limits.window_lock)
        self.assertFalse(limits.type_char_by_char)
        self.assertEqual(limits.type_gap_ms, 15)
        self.assertFalse(limits.type_read_back)


if __name__ == "__main__":
    unittest.main()
