"""Esc = stop, but only the user's own Esc (esc_guard.py).

The decision (EscFilter) is plain logic. The hook around it is driven here by
stand-ins for user32 / kernel32: no real keyboard hook is installed and no key
is pressed.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import ctypes
import os
import sys
import threading
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import esc_guard as eg  # noqa: E402

ESC, CTRL, LSHIFT, ALT, WIN, KEY_A = 0x1B, 0x11, 0xA0, 0x12, 0x5B, 0x41
SWALLOW_AND_STOP, SWALLOW, PASS = (True, True), (True, False), (False, False)


class EscDecision(unittest.TestCase):
    def setUp(self):
        self.down = set()                         # keys physically down right now
        self.flt = eg.EscFilter(lambda vk: vk in self.down)

    def test_a_real_esc_stops_the_task_and_never_reaches_the_app(self):
        self.assertEqual(self.flt.feed(ESC, True, False), SWALLOW_AND_STOP)
        self.assertEqual(self.flt.feed(ESC, False, False), SWALLOW)      # its key-up is swallowed too
        # The next key-up with no swallowed key-down before it is not ours.
        self.assertEqual(self.flt.feed(ESC, False, False), PASS)

    def test_not_taking_esc_still_signals_once_and_lets_the_key_reach_the_app(self):
        # Roamies plan R4: only a walkthrough's ring shows (EscGuard.take False).
        flt = eg.EscFilter(lambda vk: vk in self.down, lambda: False)
        self.assertEqual(flt.feed(ESC, True, False), (False, True))     # the app gets it, the HUD hears it
        self.assertEqual(flt.feed(ESC, True, False), PASS)              # auto-repeat: no second signal
        self.assertEqual(flt.feed(ESC, False, False), PASS)             # its key-up reaches the app too
        self.assertEqual(flt.feed(ESC, True, True), PASS)               # the agent's own Esc stays untouched

    def test_whether_esc_is_taken_is_decided_on_its_key_down(self):
        take = [True]
        flt = eg.EscFilter(lambda vk: vk in self.down, lambda: take[0])
        self.assertEqual(flt.feed(ESC, True, False), SWALLOW_AND_STOP)
        take[0] = False                                                 # a task ended while Esc was held
        self.assertEqual(flt.feed(ESC, False, False), SWALLOW)          # no half key reaches the app
        self.assertEqual(flt.feed(ESC, True, False), (False, True))

    def test_the_agents_own_esc_is_left_alone(self):
        self.assertEqual(self.flt.feed(ESC, True, True), PASS)
        self.assertEqual(self.flt.feed(ESC, False, True), PASS)
        # And it does not change what the user's next Esc does.
        self.assertEqual(self.flt.feed(ESC, True, False), SWALLOW_AND_STOP)

    def test_holding_esc_stops_once(self):
        results = [self.flt.feed(ESC, True, False) for _ in range(5)]     # keyboard auto-repeat
        self.assertEqual(results, [SWALLOW_AND_STOP] + [SWALLOW] * 4)
        self.assertEqual(self.flt.feed(ESC, False, False), SWALLOW)
        self.assertEqual(self.flt.feed(ESC, True, False), SWALLOW_AND_STOP)   # a new press stops again

    def test_other_keys_pass(self):
        for vk in (KEY_A, 0x0D, 0x20, 0x70):
            self.assertEqual(self.flt.feed(vk, True, False), PASS)
            self.assertEqual(self.flt.feed(vk, False, False), PASS)

    def test_esc_with_a_modifier_is_a_windows_shortcut_not_a_stop(self):
        for mod in (CTRL, LSHIFT, ALT, WIN, 0xA2, 0xA5, 0x5C):
            flt = eg.EscFilter(lambda vk, mod=mod: vk == mod)
            self.assertEqual(flt.feed(mod, True, False), PASS)
            self.assertEqual(flt.feed(ESC, True, False), PASS, hex(mod))
            self.assertEqual(flt.feed(ESC, False, False), PASS, hex(mod))

    def test_ctrl_shift_esc_passes_and_plain_esc_works_after_the_keys_are_released(self):
        self.down = {CTRL, LSHIFT}
        self.flt.feed(CTRL, True, False)
        self.flt.feed(LSHIFT, True, False)
        self.assertEqual(self.flt.feed(ESC, True, False), PASS)
        self.assertEqual(self.flt.feed(ESC, False, False), PASS)
        self.flt.feed(LSHIFT, False, False)
        self.assertEqual(self.flt.feed(ESC, True, False), PASS)          # Ctrl is still held
        self.flt.feed(CTRL, False, False)
        self.down = set()
        self.assertEqual(self.flt.feed(ESC, True, False), SWALLOW_AND_STOP)

    def test_a_modifier_whose_release_was_never_seen_does_not_block_esc_for_ever(self):
        # Ctrl went down, then an elevated window hid its key-up from the hook.
        self.down = {CTRL}
        self.flt.feed(CTRL, True, False)
        self.down = set()                         # physically released, no key-up event
        self.assertEqual(self.flt.feed(ESC, True, False), SWALLOW_AND_STOP)

    def test_a_modifier_the_agent_holds_does_not_block_the_users_esc(self):
        # The agent's Ctrl is injected: physically "down" for the system, but not the user's.
        self.down = {CTRL}
        self.assertEqual(self.flt.feed(CTRL, True, True), PASS)
        self.assertEqual(self.flt.feed(ESC, True, False), SWALLOW_AND_STOP)

    def test_modifier_pressed_while_esc_is_held_does_not_restart_or_leak_the_key_up(self):
        self.assertEqual(self.flt.feed(ESC, True, False), SWALLOW_AND_STOP)
        self.down = {CTRL}
        self.flt.feed(CTRL, True, False)
        self.assertEqual(self.flt.feed(ESC, True, False), SWALLOW)       # still the same held Esc
        self.assertEqual(self.flt.feed(ESC, False, False), SWALLOW)

    def test_without_a_key_state_reader_a_seen_modifier_counts_as_held(self):
        flt = eg.EscFilter()
        flt.feed(ALT, True, False)
        self.assertEqual(flt.feed(ESC, True, False), PASS)
        flt.feed(ALT, False, False)
        self.assertEqual(flt.feed(ESC, True, False), SWALLOW_AND_STOP)


class GuardState(unittest.TestCase):
    """arm / disarm with a stand-in hook thread (works on every platform)."""

    def guard(self, hook_ok=True):
        guard = eg.EscGuard(lambda: None)
        self.runs = []
        release = threading.Event()
        self.addCleanup(release.set)

        def fake_run(session):
            self.runs.append(session)
            session.ok = hook_ok
            session.ready.set()
            if hook_ok:
                while not session.cancelled:
                    release.wait(0.01)

        guard._run = fake_run
        patcher = mock.patch.object(eg, "_WINDOWS", True)
        patcher.start()
        self.addCleanup(patcher.stop)
        return guard

    def test_not_armed_until_asked(self):
        self.assertFalse(eg.EscGuard(lambda: None).armed)

    def test_no_hook_where_there_is_no_windows(self):
        guard = eg.EscGuard(lambda: None)
        with mock.patch.object(eg, "_WINDOWS", False):
            self.assertFalse(guard.arm())
        self.assertFalse(guard.armed)
        guard.disarm()                             # nothing to undo, no error

    def test_arm_then_disarm(self):
        guard = self.guard()
        self.assertTrue(guard.arm())
        self.assertTrue(guard.armed)
        self.assertTrue(guard.arm())               # already armed: no second hook thread
        self.assertEqual(len(self.runs), 1)
        guard.disarm()
        self.assertFalse(guard.armed)
        self.assertTrue(self.runs[0].cancelled)
        self.assertFalse(self.runs[0].thread.is_alive())
        guard.disarm()                             # twice is fine

    def test_a_hook_that_could_not_be_set_reports_false(self):
        guard = self.guard(hook_ok=False)
        self.assertFalse(guard.arm())
        self.assertFalse(guard.armed)

    def test_each_arm_is_a_new_session(self):
        guard = self.guard()
        guard.arm()
        guard.disarm()
        self.assertTrue(guard.arm())
        self.assertEqual(len(self.runs), 2)
        self.assertIsNot(self.runs[0], self.runs[1])
        self.assertTrue(self.runs[0].cancelled)
        self.assertFalse(self.runs[1].cancelled)
        guard.disarm()


# ── the hook thread itself, on stand-in DLLs ────────────────────────────────

WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN = 0x0100, 0x0101, 0x0104


class FakeUser32:
    """Feeds scripted key events into the hook procedure from inside GetMessageW."""

    def __init__(self, keys=(), hook_handles=(77,), physically_down=(), hold=False):
        self.keys = list(keys)                     # (n_code, w_param, vk, injected)
        self.hook_handles = list(hook_handles)
        self.physically_down = set(physically_down)
        self.hold = threading.Event() if hold else None
        self.hook_calls = []
        self.results = []
        self.passed_on = []
        self.unhooked = []
        self.posted = []
        self.proc = None
        self._structs = []

    def PeekMessageW(self, *_a):  # noqa: N802 - Win32 name
        return 0

    def SetWindowsHookExW(self, kind, proc, module, thread):  # noqa: N802
        self.hook_calls.append((kind, module, thread))
        self.proc = proc
        return self.hook_handles.pop(0) if self.hook_handles else 0

    def GetMessageW(self, *_a):  # noqa: N802
        for n_code, w_param, vk, injected in self.keys:
            event = eg._KBDLLHOOKSTRUCT(vkCode=vk, scanCode=0, flags=eg.LLKHF_INJECTED if injected else 0, time=0, dwExtraInfo=0)
            self._structs.append(event)
            self.results.append(self.proc(n_code, w_param, ctypes.addressof(event)))
        self.keys = []
        if self.hold is not None:
            self.hold.wait(5)
        return 0                                   # WM_QUIT

    def CallNextHookEx(self, _hook, n_code, w_param, l_param):  # noqa: N802
        self.passed_on.append((n_code, w_param))
        return 0

    def UnhookWindowsHookEx(self, hook):  # noqa: N802
        self.unhooked.append(hook)
        return 1

    def PostThreadMessageW(self, thread_id, msg, _w, _l):  # noqa: N802
        self.posted.append((thread_id, msg))
        if self.hold is not None:
            self.hold.set()
        return 1

    def GetAsyncKeyState(self, vk):  # noqa: N802
        return -32768 if vk in self.physically_down else 0


class FakeKernel32:
    def GetCurrentThreadId(self):  # noqa: N802
        return 4242

    def GetModuleHandleW(self, _name):  # noqa: N802
        return 1


@unittest.skipUnless(os.name == "nt", "the keyboard hook is Win32 (ctypes callback and KBDLLHOOKSTRUCT)")
class HookThread(unittest.TestCase):
    def run_hook(self, user32, on_escape=None):
        fired = []
        guard = eg.EscGuard(on_escape or (lambda: fired.append(1)))
        with mock.patch.object(eg, "_user32", user32), mock.patch.object(eg, "_kernel32", FakeKernel32()):
            ok = guard.arm()
            session = guard._session
            if user32.hold is None and session is not None and session.thread is not None:
                session.thread.join(5)
            self.guard, self.session = guard, session
            return ok, fired

    def key(self, vk, down=True, injected=False, n_code=0):
        return (n_code, WM_KEYDOWN if down else WM_KEYUP, vk, injected)

    def test_users_esc_is_swallowed_and_stops_once_while_the_agents_passes(self):
        user32 = FakeUser32([
            self.key(ESC, injected=True), self.key(ESC, down=False, injected=True),    # the agent closing a menu
            self.key(KEY_A), self.key(KEY_A, down=False),
            self.key(ESC), self.key(ESC), self.key(ESC, down=False),                   # the user, with auto-repeat
        ])
        ok, fired = self.run_hook(user32)
        self.assertTrue(ok)
        self.assertEqual(fired, [1])
        self.assertEqual(user32.results, [0, 0, 0, 0, 1, 1, 1])        # 1 = the key goes no further
        self.assertEqual(len(user32.passed_on), 4)
        self.assertEqual(user32.hook_calls, [(eg.WH_KEYBOARD_LL, 1, 0)])
        self.assertEqual(user32.unhooked, [77])                        # the hook is removed when the thread ends

    def test_ctrl_shift_esc_reaches_windows(self):
        user32 = FakeUser32([self.key(CTRL), self.key(LSHIFT), self.key(ESC), self.key(ESC, down=False)], physically_down={CTRL, LSHIFT})
        ok, fired = self.run_hook(user32)
        self.assertEqual((ok, fired), (True, []))
        self.assertEqual(user32.results, [0, 0, 0, 0])
        self.assertEqual(len(user32.passed_on), 4)

    def test_alt_esc_arrives_as_a_system_key_and_passes(self):
        user32 = FakeUser32([(0, WM_SYSKEYDOWN, ALT, False), (0, WM_SYSKEYDOWN, ESC, False)], physically_down={ALT})
        ok, fired = self.run_hook(user32)
        self.assertEqual(fired, [])
        self.assertEqual(user32.results, [0, 0])

    def test_messages_that_are_not_key_actions_are_passed_on_untouched(self):
        user32 = FakeUser32([self.key(ESC, n_code=-1), self.key(ESC, n_code=3)])
        ok, fired = self.run_hook(user32)
        self.assertEqual(fired, [])
        self.assertEqual(user32.passed_on, [(-1, WM_KEYDOWN), (3, WM_KEYDOWN)])

    def test_a_failing_stop_callback_does_not_jam_the_keyboard(self):
        def broken():
            raise RuntimeError("queue closed")

        user32 = FakeUser32([self.key(ESC), self.key(KEY_A)])
        ok, _ = self.run_hook(user32, on_escape=broken)
        self.assertTrue(ok)
        self.assertEqual(len(user32.results), 2)                       # both events were answered
        self.assertEqual(len(user32.passed_on), 2)

    def test_second_try_without_a_module_handle(self):
        user32 = FakeUser32(hook_handles=[0, 88])
        ok, _ = self.run_hook(user32)
        self.assertTrue(ok)
        self.assertEqual(user32.hook_calls, [(eg.WH_KEYBOARD_LL, 1, 0), (eg.WH_KEYBOARD_LL, None, 0)])
        self.assertEqual(user32.unhooked, [88])

    def test_no_hook_at_all(self):
        user32 = FakeUser32(hook_handles=[0, 0])
        ok, _ = self.run_hook(user32)
        self.assertFalse(ok)
        self.assertFalse(self.guard.armed)
        self.assertEqual(user32.unhooked, [])

    def test_disarm_ends_the_hook_thread_and_removes_the_hook(self):
        user32 = FakeUser32(hold=True)
        fired = []
        guard = eg.EscGuard(lambda: fired.append(1))
        with mock.patch.object(eg, "_user32", user32), mock.patch.object(eg, "_kernel32", FakeKernel32()):
            self.assertTrue(guard.arm())
            self.assertTrue(guard.armed)
            thread = guard._session.thread
            guard.disarm()
            thread.join(5)
        self.assertEqual(user32.posted, [(4242, eg.WM_QUIT)])
        self.assertFalse(thread.is_alive())
        self.assertEqual(user32.unhooked, [77])
        self.assertFalse(guard.armed)

    def test_key_state_reader_uses_the_high_bit(self):
        with mock.patch.object(eg, "_user32", FakeUser32(physically_down={CTRL})):
            self.assertTrue(eg._key_is_down(CTRL))
            self.assertFalse(eg._key_is_down(ALT))


if __name__ == "__main__":
    unittest.main()
