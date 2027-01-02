"""The computer-control HUD on Linux (linux_hud.py): the protocol core and the X11 Esc watch.

No Tk window, no X server, no xinput: the view and the tools are stand-ins."""

import os
import re
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import linux_hud as lh  # noqa: E402

XINPUT_LIST = """\
⎡ Virtual core pointer                    	id=2	[master pointer  (3)]
⎜   ↳ Virtual core XTEST pointer              	id=4	[slave  pointer  (2)]
⎜   ↳ SynPS/2 Synaptics TouchPad              	id=12	[slave  pointer  (2)]
⎣ Virtual core keyboard                   	id=3	[master keyboard (2)]
    ↳ Virtual core XTEST keyboard             	id=5	[slave  keyboard (3)]
    ↳ AT Translated Set 2 keyboard            	id=11	[slave  keyboard (3)]
"""
XMODMAP = "keycode   9 = Escape NoSymbol Escape\nkeycode  37 = Control_L NoSymbol Control_L\nkeycode  38 = a A a A\nkeycode  50 = Shift_L NoSymbol Shift_L\n"


def raw(kind, device, source, detail):
    return [f"EVENT type 13 ({kind})", f"    device: {device} ({source})", f"    detail: {detail}", "    valuators:"]


class FakeView:
    def __init__(self):
        self.calls = []

    def __getattr__(self, name):
        return lambda *a: self.calls.append((name, a))


class FakeEsc:
    def __init__(self):
        self.armed = False

    def arm(self):
        self.armed = True
        return True

    def disarm(self):
        self.armed = False


def core(esc_ok=True):
    out = []
    view, esc = FakeView(), FakeEsc()
    return lh.HudCore(view, esc, out=lambda ev, **f: out.append((ev, f)), esc_ok=esc_ok), view, esc, out


class RawKeysTest(unittest.TestCase):
    def setUp(self):
        self.hits = []
        esc, mods = lh.keycodes(XMODMAP)
        self.keys = lh.RawKeys(lambda: self.hits.append(1), lh.xtest_ids(XINPUT_LIST), esc, mods)

    def feed(self, *events):
        for event in events:
            for line in event:
                self.keys.line(line)

    def test_parsing_the_tool_output(self):
        self.assertEqual(lh.xtest_ids(XINPUT_LIST), {4, 5})
        self.assertEqual(lh.keycodes(XMODMAP), ({9}, {37, 50}))
        self.assertEqual(lh.keycodes("")[0], {9})

    def test_the_users_esc_stops(self):
        self.feed(raw("RawKeyPress", 11, 11, 9), raw("RawKeyPress", 3, 11, 9), raw("RawKeyRelease", 11, 11, 9))
        self.assertEqual(self.hits, [1], "one press, counted once (the master's copy is skipped)")

    def test_the_agents_esc_never_stops(self):
        self.feed(raw("RawKeyPress", 5, 5, 9), raw("RawKeyRelease", 5, 5, 9), raw("RawKeyPress", 3, 5, 9))
        self.assertEqual(self.hits, [])

    def test_esc_with_a_modifier_is_not_a_stop(self):
        self.feed(raw("RawKeyPress", 11, 11, 37), raw("RawKeyPress", 11, 11, 9), raw("RawKeyRelease", 11, 11, 9),
                  raw("RawKeyRelease", 11, 11, 37), raw("RawKeyPress", 11, 11, 9))
        self.assertEqual(self.hits, [1], "only the lone Esc after Ctrl was let go")

    def test_an_esc_seen_only_on_the_master_device_counts(self):
        self.feed(raw("RawKeyPress", 3, 11, 9), raw("RawKeyRelease", 3, 11, 9))
        self.assertEqual(self.hits, [1])

    def test_a_held_esc_repeating_is_one_stop(self):
        self.feed(raw("RawKeyPress", 11, 11, 9), raw("RawKeyPress", 11, 11, 9), raw("RawKeyPress", 11, 11, 9))
        self.assertEqual(self.hits, [1])

    def test_a_modifier_pressed_by_the_agent_does_not_block_the_users_esc(self):
        self.feed(raw("RawKeyPress", 5, 5, 37), raw("RawKeyPress", 11, 11, 9))
        self.assertEqual(self.hits, [1])


class EscRouteTest(unittest.TestCase):
    def test_wayland_is_named_not_faked(self):
        ok, why = lh.esc_watch_route({"XDG_SESSION_TYPE": "wayland", "DISPLAY": ":0"}, lambda n: "/usr/bin/" + n)
        self.assertFalse(ok)
        self.assertIn("Wayland", why)

    def test_x11_needs_xinput(self):
        self.assertEqual(lh.esc_watch_route({"XDG_SESSION_TYPE": "x11", "DISPLAY": ":0"}, lambda n: "/usr/bin/" + n), (True, ""))
        ok, why = lh.esc_watch_route({"XDG_SESSION_TYPE": "x11", "DISPLAY": ":0"}, lambda n: None)
        self.assertFalse(ok)
        self.assertIn("xinput", why)

    def test_arm_starts_xinput_on_the_root_window_and_disarm_ends_it(self):
        started = []

        class Proc:
            stdout = iter(())

            def terminate(self):
                started.append("terminated")

        def popen(args, **_kw):
            started.append(args)
            return Proc()

        def run(args, **_kw):
            text = XINPUT_LIST if "list" in args else XMODMAP
            return subprocess.CompletedProcess(args, 0, text, "")

        watch = lh.EscWatch(lambda: None, which=lambda n: "/usr/bin/" + n, run=run, popen=popen)
        env = {"XDG_SESSION_TYPE": "x11", "DISPLAY": ":0"}
        old = dict(os.environ)
        os.environ.clear()
        os.environ.update(env)
        try:
            self.assertTrue(watch.arm())
            self.assertTrue(watch.arm(), "arming twice starts one process")
        finally:
            os.environ.clear()
            os.environ.update(old)
        self.assertEqual(started[0], ["/usr/bin/stdbuf", "-oL", "/usr/bin/xinput", "test-xi2", "--root"])
        self.assertEqual(len([s for s in started if isinstance(s, list)]), 1)
        watch.disarm()
        self.assertEqual(started[-1], "terminated")


class CoreTest(unittest.TestCase):
    def test_a_running_task_shows_the_pill_and_arms_esc(self):
        c, view, esc, _out = core()
        c.apply({"cmd": "state", "state": {"phase": "running", "id": "t1", "step": 2, "maxSteps": 10, "thought": "Opening the menu"}})
        self.assertTrue(esc.armed)
        self.assertEqual(view.calls[-1], ("pill", ("Step 2 of 10 · Esc to stop", "Opening the menu", "")))
        c.apply({"cmd": "hide"})
        self.assertFalse(esc.armed)
        self.assertIn(("hide_pill", ()), view.calls)

    def test_without_an_esc_watch_the_pill_names_the_shortcut_that_works(self):
        c, view, _esc, _out = core(esc_ok=False)
        c.apply({"cmd": "state", "state": {"phase": "running", "step": 1}})
        self.assertIn("Ctrl+Alt+Esc to stop", view.calls[-1][1][0])
        self.assertNotIn("· Esc to stop", view.calls[-1][1][0])

    def test_esc_stops_a_running_task_and_ends_only_the_walkthrough_otherwise(self):
        c, _view, _esc, out = core()
        c.apply({"cmd": "state", "state": {"phase": "running", "id": "t9"}})
        c.apply({"cmd": "esc_key"})
        self.assertEqual(out[-1], ("stop", {"id": "t9", "via": "esc"}))
        c.apply({"cmd": "state", "state": {"phase": "idle"}})
        c.apply({"cmd": "marks", "marks": {"ring": {"index": 0, "total": 2, "rect": [10, 10, 30, 30], "label": "File"}}})
        c.apply({"cmd": "esc_key"})
        self.assertEqual(out[-1], ("guide_stop", {"via": "esc"}))
        c.apply({"cmd": "marks", "marks": {}})
        n = len(out)
        c.apply({"cmd": "esc_key"})
        self.assertEqual(len(out), n, "nothing up, nothing sent")

    def test_marks_put_the_ring_where_the_input_goes_and_a_refusal_wins(self):
        c, view, _esc, _out = core()
        c.apply({"cmd": "state", "state": {"phase": "running"}})
        c.apply({"cmd": "marks", "marks": {"target": {"tool": "left_click", "points": [[100, 200]]}}})
        self.assertEqual(view.calls[-2], ("ring", (100, 200, "target")))
        c.apply({"cmd": "marks", "marks": {"target": {"points": [[100, 200]]}, "refused": {"x": 5, "y": 6, "reason": "Password field"}}})
        self.assertIn(("ring", (5, 6, "refused")), view.calls)
        self.assertIn(("pill", ("Refused", "Password field", "bad")), view.calls)

    def test_a_walkthrough_ring_goes_round_the_whole_control_and_covers_none_of_it(self):
        from unittest import mock
        c, view, _out, _esc = core()
        c.apply({"cmd": "marks", "marks": {"ring": {"index": 0, "total": 2, "rect": [100, 200, 300, 240], "label": "Export"}}})
        args = dict(view.calls)["ring"]
        self.assertEqual(args, (200, 220, "ring", 216, 56))
        tk = lh.TkView.__new__(lh.TkView)
        tk._ring = [mock.Mock() for _ in range(4)]
        tk.ring(*args)
        for bar in tk._ring:
            w, h, x, y = (int(n) for n in re.match(r"(\d+)x(\d+)\+(\d+)\+(\d+)", bar.geometry.call_args.args[0]).groups())
            self.assertTrue(x + w <= 100 or x >= 300 or y + h <= 200 or y >= 240, (w, h, x, y))

    def test_the_pointer_card_offers_next_then_done_and_reports_the_choice(self):
        c, view, _esc, out = core()
        c.apply({"cmd": "pointer", "pointer": {"steps": [{"x": 1, "y": 2, "label": "Click File"}, {"x": 3, "y": 4, "label": "Save"}], "index": 0}})
        self.assertEqual(view.calls[-1], ("card", ("Step 1 of 2", "Click File", ["done", "next"])))
        c.apply({"cmd": "pointer", "pointer": {"steps": [{"x": 1, "y": 2}, {"x": 3, "y": 4, "label": "Save"}], "index": 1}})
        self.assertEqual(view.calls[-1], ("card", ("Step 2 of 2", "Save", ["done"])))
        c.apply({"cmd": "pointer_action", "action": "done"})
        self.assertEqual(out[-1], ("pointer", {"action": "done"}))
        c.apply({"cmd": "pointer", "pointer": None})
        self.assertIn(("hide_card", ()), view.calls)

    def test_the_recording_sign_is_never_claimed(self):
        c, _view, _esc, out = core()
        c.apply({"cmd": "recording", "recording": {"elapsed_ms": 1, "steps": 0}, "seq": 4})
        self.assertEqual(out[-1], ("recording", {"seq": 4, "shown": False}))

    def test_done_and_shutdown(self):
        c, view, esc, _out = core()
        c.apply({"cmd": "state", "state": {"phase": "done", "status": "done", "steps": 3, "summary": "Saved"}})
        self.assertEqual(view.calls[-1], ("pill", ("Done · 3 steps", "Saved", "done")))
        self.assertFalse(esc.armed)
        c.apply({"cmd": "shutdown"})
        self.assertFalse(c.running)

    def test_pill_lines(self):
        self.assertEqual(lh.pill_lines({"phase": "idle"}), ("", ""))
        self.assertEqual(lh.pill_lines({"phase": "starting", "task": "x"})[0], "Starting · Esc to stop")
        self.assertEqual(lh.pill_lines({"phase": "done", "status": "stopped", "steps": 1})[0], "Stopped · 1 step")


if __name__ == "__main__":
    unittest.main()
