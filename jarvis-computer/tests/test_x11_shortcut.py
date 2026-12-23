"""Push-to-talk on X11 (x11_shortcut.py): the trigger, and press / release with the X server's auto-repeat.

No X server and no python-xlib: the grab itself is not run here."""

import os
import sys
import unittest
import unittest.mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import x11_shortcut as xs  # noqa: E402


class FakeX:
    ControlMask, ShiftMask, LockMask, Mod1Mask, Mod2Mask, Mod4Mask = 4, 1, 2, 8, 16, 64


class Rep:
    def __init__(self):
        self.calls = []

    def start(self):
        self.calls.append("start")

    def stop(self):
        self.calls.append("stop")


class TriggerTest(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(xs.parse_trigger("CTRL+space"), (("CTRL",), "space"))
        self.assertEqual(xs.parse_trigger("grave"), ((), "grave"))
        self.assertEqual(xs.parse_trigger("CTRL+ALT+SHIFT+LOGO+F9"), (("CTRL", "ALT", "SHIFT", "LOGO"), "F9"))
        for bad in ("", "HYPER+a"):
            with self.assertRaises(ValueError):
                xs.parse_trigger(bad)

    def test_masks_and_lock_variants(self):
        self.assertEqual(xs.modifier_mask(("CTRL", "ALT"), FakeX), 12)
        self.assertEqual(xs.lock_variants(FakeX), (0, 2, 16, 18))

    def test_no_xlib_asks_for_the_next_helper(self):
        out = []
        real = xs.say
        xs.say = out.append
        try:
            with unittest.mock.patch.dict(sys.modules, {"Xlib": None}):
                self.assertEqual(xs.main(["--trigger", "CTRL+space"]), 1)
        finally:
            xs.say = real
        self.assertEqual(out[0]["ev"], "ready")
        self.assertEqual((out[0]["ok"], out[0]["fallback"]), (0, 1))


class KeyStateTest(unittest.TestCase):
    def test_hold_with_auto_repeat_is_one_press_and_one_release(self):
        out, rep = [], Rep()
        k = xs.KeyState(rep, out=out.append)
        k.press()
        self.assertFalse(k.release(100, lambda: ("press", 100)), "auto-repeat pair dropped")
        k.press()
        self.assertTrue(k.release(200, lambda: None))
        self.assertEqual(rep.calls, ["start", "stop"])
        self.assertEqual(out, [{"ev": "up"}])

    def test_a_quick_second_press_is_not_lost(self):
        out, rep = [], Rep()
        k = xs.KeyState(rep, out=out.append)
        k.press()
        self.assertTrue(k.release(100, lambda: ("press", 150)))
        self.assertEqual(out, [{"ev": "up"}])
        self.assertTrue(k.down)
        self.assertEqual(rep.calls, ["start", "stop", "start"])


if __name__ == "__main__":
    unittest.main()
