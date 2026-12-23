"""Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "overlay HUD process"): black-box tests of the
HUD process's line protocol with Electron, on top of the existing HUD tests: the commands it reads
from stdin, the events it writes to stdout, and when the Esc hook is armed, taken or watched.

No real window, keyboard hook or screen: layered windows are recorders (test_pointer_hud.RecWindow),
the Esc hook is a counting fake and the screen is a fixed arrangement.

Run:
  node tools/run-py-tests.js computer
"""

import io
import json
import os
import sys
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import desktop_layout as dl  # noqa: E402
from test_pointer_hud import SINGLE, RecWindow  # noqa: E402


class CountingEsc:
    made = []

    def __init__(self, callback):
        self.callback = callback
        self.armed = False
        self.take = True
        self.arms = 0
        self.disarms = 0
        CountingEsc.made.append(self)

    def arm(self):
        self.arms += 1
        self.armed = True
        return True

    def disarm(self):
        self.disarms += 1
        self.armed = False


RUNNING = {"phase": "running", "id": "t1", "task": "Open Notepad", "source": "voice", "step": 2, "maxSteps": 50,
           "thought": "Click Start", "startedAt": 1712345678901}


@unittest.skipUnless(os.name == "nt", "the overlay is Windows only")
class ProtocolTests(unittest.TestCase):
    def setUp(self):
        import overlay_hud
        self.hud = overlay_hud
        self._win, self._read, self._esc = overlay_hud.LayeredWindow, dl.read_screens, overlay_hud.EscGuard
        overlay_hud.LayeredWindow = RecWindow
        overlay_hud.EscGuard = CountingEsc
        RecWindow.made = []
        CountingEsc.made = []
        self.events = []

    def tearDown(self):
        self.hud.LayeredWindow, dl.read_screens, self.hud.EscGuard = self._win, self._read, self._esc

    def app(self):
        dl.read_screens = lambda: dl.order(SINGLE)
        app = self.hud.OverlayApp()
        app.emit = lambda event, **fields: self.events.append((event, fields))
        return app

    def names(self):
        return [event for event, _fields in self.events]

    # ── stdin commands ─────────────────────────────────────────────────────
    def test_starts_idle_with_esc_not_armed(self):
        app = self.app()
        self.assertEqual(app.state, {"phase": "idle"})
        self.assertFalse(app.esc.armed)
        self.assertTrue(app.running)

    def test_a_live_task_arms_esc_and_takes_it_for_each_live_phase(self):
        for phase in ("starting", "running", "stopping"):
            app = self.app()
            app._apply({"cmd": "state", "state": dict(RUNNING, phase=phase)}, 1.0)
            self.assertTrue(app.esc.armed, phase)
            self.assertTrue(app.esc.take, phase)
            self.assertTrue(app.hud.esc_stop, phase)   # the HUD hint says "Esc" only when the hook really works

    def test_done_or_idle_disarms_esc(self):
        app = self.app()
        app._apply({"cmd": "state", "state": RUNNING}, 1.0)
        app._apply({"cmd": "state", "state": dict(RUNNING, phase="done", status="done")}, 2.0)
        self.assertFalse(app.esc.armed)
        app._apply({"cmd": "state", "state": RUNNING}, 3.0)
        app._apply({"cmd": "state", "state": None}, 4.0)
        self.assertEqual(app.state, {"phase": "idle"})
        self.assertFalse(app.esc.armed)

    def test_the_users_esc_stops_a_starting_or_running_task_with_its_id(self):
        for phase in ("starting", "running"):
            self.events = []
            app = self.app()
            app._apply({"cmd": "state", "state": dict(RUNNING, phase=phase)}, 1.0)
            app._apply({"cmd": "esc_key"}, 1.1)
            self.assertEqual(self.events, [("stop", {"id": "t1", "via": "esc"})], phase)

    def test_esc_while_stopping_or_idle_sends_nothing(self):
        app = self.app()
        app._apply({"cmd": "state", "state": dict(RUNNING, phase="stopping")}, 1.0)
        app._apply({"cmd": "esc_key"}, 1.1)
        app._apply({"cmd": "state", "state": {"phase": "idle"}}, 1.2)
        app._apply({"cmd": "esc_key"}, 1.3)
        self.assertEqual(self.events, [])

    def test_the_esc_hook_is_renewed_after_30_seconds_of_a_long_task(self):
        app = self.app()
        app._apply({"cmd": "state", "state": RUNNING}, 1.0)
        esc = app.esc
        self.assertEqual((esc.arms, esc.disarms), (1, 0))
        app._apply({"cmd": "state", "state": dict(RUNNING, step=3)}, 20.0)
        self.assertEqual((esc.arms, esc.disarms), (2, 0))   # still armed: arm() again is a no-op for a real hook
        app._apply({"cmd": "state", "state": dict(RUNNING, step=4)}, 32.0)
        self.assertEqual(esc.disarms, 1)                     # older than 30 s: taken off and put back
        self.assertTrue(esc.armed)

    def test_hide_ends_everything_of_the_task(self):
        app = self.app()
        app._apply({"cmd": "state", "state": RUNNING}, 1.0)
        app._apply({"cmd": "hide"}, 2.0)
        self.assertEqual(app.state, {"phase": "idle"})
        self.assertFalse(app.esc.armed)
        self.assertEqual(app.hud.state, {"phase": "idle"})
        self.assertFalse(app.hud.expanded)
        for aura in app.auras:
            self.assertEqual(aura.alpha, 0.0)
            self.assertFalse(aura.win.shown)
        self.assertFalse(app.comet.win.shown)

    def test_expand_opens_or_closes_the_details_panel(self):
        app = self.app()
        app._apply({"cmd": "expand", "value": True}, 1.0)
        self.assertTrue(app.hud.expanded)
        app._apply({"cmd": "expand", "value": False}, 1.1)
        self.assertFalse(app.hud.expanded)
        app._apply({"cmd": "expand"}, 1.2)
        self.assertTrue(app.hud.expanded)        # no value means open

    def test_ping_pong_shutdown_and_unknown_commands(self):
        app = self.app()
        app._apply({"cmd": "ping"}, 1.0)
        self.assertEqual(self.events, [("pong", {})])
        app._apply({"cmd": "no-such-command"}, 1.1)
        app._apply({}, 1.2)
        self.assertEqual(len(self.events), 1)
        self.assertTrue(app.running)
        app._apply({"cmd": "shutdown"}, 1.3)
        self.assertFalse(app.running)

    def test_recording_answers_only_a_whole_number_seq(self):
        app = self.app()
        app._apply({"cmd": "recording", "recording": {"elapsed_ms": 1000, "steps": 1}, "seq": 7}, 1.0)
        self.assertEqual(self.events[-1], ("recording", {"seq": 7, "shown": True}))
        app._apply({"cmd": "recording", "recording": None, "seq": 8}, 1.1)
        self.assertEqual(self.events[-1], ("recording", {"seq": 8, "shown": False}))
        n = len(self.events)
        app._apply({"cmd": "recording", "recording": None, "seq": True}, 1.2)
        app._apply({"cmd": "recording", "recording": None, "seq": "9"}, 1.3)
        app._apply({"cmd": "recording", "recording": None}, 1.4)
        self.assertEqual(len(self.events), n)

    def test_recording_and_pointer_are_not_taken_down_by_hide(self):
        app = self.app()
        app._apply({"cmd": "recording", "recording": {"elapsed_ms": 0, "steps": 0}, "seq": 1}, 1.0)
        app._apply({"cmd": "pointer", "pointer": {"steps": [{"x": 100, "y": 100, "label": "Click File"}], "index": 0}}, 1.0)
        app._apply({"cmd": "hide"}, 2.0)
        self.assertTrue(app.recording.shown())
        self.assertIsNotNone(app.pointer.data)

    # ── stdout / stdin framing ─────────────────────────────────────────────
    def test_events_are_one_json_object_per_line_with_the_event_name_first(self):
        app = self.app()
        del app.emit   # the real writer
        out = io.StringIO()
        with mock.patch.object(sys, "stdout", out):
            app.emit("stop", id="t1", via="esc")
            app.emit("pointer", action="näxt")
        lines = out.getvalue().split("\n")
        self.assertEqual(lines[-1], "")
        self.assertEqual(json.loads(lines[0]), {"event": "stop", "id": "t1", "via": "esc"})
        self.assertTrue(lines[0].startswith('{"event": "stop"'))
        self.assertIn("näxt", lines[1])          # not escaped to \\u sequences

    def test_stdin_lines_are_queued_blank_lines_skipped_bad_json_reported_and_eof_ends(self):
        app = self.app()
        feed = io.StringIO('{"cmd":"ping"}\n\n   \nnot json\n{"cmd":"hide"}\n')
        with mock.patch.object(sys, "stdin", feed):
            app._reader()
        got = []
        while not app.q.empty():
            got.append(app.q.get_nowait())
        self.assertEqual(got, [{"cmd": "ping"}, {"cmd": "hide"}, None])
        self.assertEqual(self.events, [("error", {"message": "invalid json"})])

    def test_run_says_ready_first_and_ends_on_end_of_input(self):
        app = self.app()
        del app.emit
        out = io.StringIO()
        with mock.patch.object(sys, "stdout", out), mock.patch.object(sys, "stdin", io.StringIO("")):
            app.run()
        first = json.loads(out.getvalue().split("\n")[0])
        self.assertEqual(first["event"], "ready")
        self.assertEqual(first["screen"], {"width": 1920, "height": 1080})
        self.assertEqual(first["scale"], 1.0)
        self.assertEqual(first["screens"], 1)
        self.assertEqual(first["pid"], os.getpid())
        self.assertFalse(app.running)
        self.assertTrue(app.hud.win.destroyed and app.comet.win.destroyed)
        self.assertTrue(all(a.win.destroyed for a in app.auras))

    # ── windows ────────────────────────────────────────────────────────────
    def test_one_glow_per_screen_and_hud_comet_are_click_through(self):
        dl.read_screens = lambda: dl.order([(-1920, 0, 1920, 1080, False), (0, 0, 2560, 1440, True, 1.5)])
        app = self.hud.OverlayApp()
        self.assertEqual(len(app.auras), 2)
        self.assertTrue(all(a.win.click_through for a in app.auras))
        self.assertTrue(app.hud.win.click_through and app.comet.win.click_through)
        # The HUD sits at the top centre of the main screen.
        self.assertEqual(app.hud.win.y, 0)
        self.assertEqual(app.hud.win.x, (2560 - app.hud.WW) // 2)

    def test_no_esc_module_means_the_hud_still_runs_and_shows_the_backup_keys(self):
        self.hud.EscGuard = None
        app = self.app()
        self.assertIsNone(app.esc)
        app._apply({"cmd": "state", "state": RUNNING}, 1.0)
        app._apply({"cmd": "esc_key"}, 1.1)    # a queued Esc still counts while a task runs
        self.assertEqual(self.events, [("stop", {"id": "t1", "via": "esc"})])
        self.assertFalse(app.hud.esc_stop)


@unittest.skipUnless(os.name == "nt", "the overlay is Windows only")
class WindowFlagTests(unittest.TestCase):
    def test_window_style_constants(self):
        import overlay_hud as h
        self.assertEqual(h.WDA_EXCLUDEFROMCAPTURE, 0x11)
        for flag in (h.WS_EX_LAYERED, h.WS_EX_TOPMOST, h.WS_EX_TOOLWINDOW, h.WS_EX_NOACTIVATE, h.WS_EX_TRANSPARENT):
            self.assertTrue(flag)


if __name__ == "__main__":
    unittest.main()
