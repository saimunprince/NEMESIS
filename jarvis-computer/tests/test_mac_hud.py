"""The computer-control HUD on macOS (mac_hud.py): the Esc watch's filter and tap, the window tuning, the stop hint.

No Mac, no Tk window: Quartz and AppKit are small fakes."""

import os
import sys
import threading
import types
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import linux_hud as lh  # noqa: E402
import mac_hud as mh  # noqa: E402


class FakeQuartz(types.SimpleNamespace):
    def __init__(self, listen=True, tap=True):
        super().__init__()
        self.listen, self.tap_ok = listen, tap
        self.kCGEventKeyDown, self.kCGEventTapDisabledByTimeout, self.kCGEventTapDisabledByUserInput = 10, 0xFFFFFFFE, 0xFFFFFFFF
        self.kCGKeyboardEventKeycode, self.kCGEventSourceUserData, self.kCGEventSourceUnixProcessID = 9, 42, 41
        self.kCGSessionEventTap, self.kCGHeadInsertEventTap, self.kCGEventTapOptionListenOnly = 1, 0, 1
        self.kCFRunLoopCommonModes = "common"
        self.created = []
        self.enabled = []
        self.stopped = []
        self.ran = 0
        self._stop = threading.Event()

    def CGPreflightListenEventAccess(self):
        return self.listen

    def CGEventMaskBit(self, kind):
        return 1 << kind

    def CGEventTapCreate(self, where, place, options, mask, callback, refcon):
        self.created.append((where, place, options, mask))
        self.callback = callback
        return "tap" if self.tap_ok else None

    def CFMachPortCreateRunLoopSource(self, _a, tap, _o):
        return "source"

    def CFRunLoopGetCurrent(self):
        return "loop"

    def CFRunLoopAddSource(self, loop, source, mode):
        pass

    def CGEventTapEnable(self, tap, on):
        self.enabled.append(on)

    def CFRunLoopRun(self):
        self.ran += 1
        self._stop.wait(5)   # a real run loop runs until it is stopped

    def CFRunLoopStop(self, loop):
        self.stopped.append(loop)
        self._stop.set()

    def CGEventGetIntegerValueField(self, event, field):
        return event[field]

    def CGEventGetFlags(self, event):
        return event["flags"]


class SyncThread:
    def __init__(self, target, **_kw):
        self.target = target

    def start(self):
        self.target()


def key(q, code=53, flags=0, data=0, pid=0):
    return {q.kCGKeyboardEventKeycode: code, q.kCGEventSourceUserData: data, q.kCGEventSourceUnixProcessID: pid, "flags": flags}


class EscFilterTest(unittest.TestCase):
    def test_only_the_users_lone_esc(self):
        f = mh.EscFilter.users_esc
        self.assertTrue(f(53, 0, 0, 0))
        self.assertFalse(f(53, 0, mh.INPUT_TAG, 0), "the hands' own Esc")
        self.assertFalse(f(53, 0, 0, 4242), "posted by a program")
        self.assertFalse(f(53, 0x100000, 0, 0), "Cmd+Esc is not a lone Esc")
        self.assertFalse(f(0, 0, 0, 0), "another key")

    def test_the_tag_is_the_engines(self):
        self.assertEqual(mh.INPUT_TAG, 0x4A52564E)


class EscWatchTest(unittest.TestCase):
    def test_no_input_monitoring_means_no_watch_and_says_why(self):
        watch = mh.MacEscWatch(lambda: None, quartz=FakeQuartz(listen=False), thread=SyncThread)
        self.assertFalse(watch.arm())
        self.assertIn("Input Monitoring", watch.why)

    def test_no_pyobjc_means_no_watch(self):
        watch = mh.MacEscWatch(lambda: None, quartz=None, thread=SyncThread)
        real = mh.load_quartz
        mh.load_quartz = lambda: (None, "pyobjc Quartz is not installed in the computer runtime (x)")
        try:
            ok, why = watch.available()
        finally:
            mh.load_quartz = real
        self.assertFalse(ok)
        self.assertIn("pyobjc", why)

    def test_a_listen_only_tap_that_passes_every_key_on(self):
        q = FakeQuartz()
        hits = []
        watch = mh.MacEscWatch(lambda: hits.append(1), quartz=q)
        self.assertTrue(watch.arm())
        self.assertEqual(q.created[0][2], q.kCGEventTapOptionListenOnly)
        for event in (key(q), key(q, data=mh.INPUT_TAG), key(q, pid=99), key(q, code=0)):
            self.assertIs(watch._callback(None, q.kCGEventKeyDown, event, None), event)  # noqa: SLF001 - never swallowed
        self.assertEqual(hits, [1])
        watch.disarm()
        self.assertEqual(q.stopped, ["loop"])
        self.assertFalse(watch.armed)

    def test_a_tap_macos_turned_off_is_turned_on_again(self):
        q = FakeQuartz()
        watch = mh.MacEscWatch(lambda: None, quartz=q)
        self.assertTrue(watch.arm())
        q.enabled.clear()
        watch._callback(None, q.kCGEventTapDisabledByTimeout, key(q), None)  # noqa: SLF001
        self.assertEqual(q.enabled, [True])
        watch.disarm()

    def test_a_refused_tap_is_not_armed(self):
        watch = mh.MacEscWatch(lambda: None, quartz=FakeQuartz(tap=False), thread=SyncThread)
        self.assertFalse(watch.arm())
        self.assertIn("refused", watch.why)

    def test_esc_from_the_watch_stops_a_running_task_through_the_core(self):
        out = []

        class View:
            def __getattr__(self, name):
                return lambda *a: None

        core = lh.HudCore(View(), types.SimpleNamespace(arm=lambda: True, disarm=lambda: None), out=lambda e, **f: out.append((e, f)))
        core.apply({"cmd": "state", "state": {"phase": "running", "id": "t1"}})
        core.apply({"cmd": "esc_key"})
        self.assertIn(("stop", {"id": "t1", "via": "esc"}), out)


class FakeWindow:
    def __init__(self, title):
        self._title, self.calls = title, {}

    def title(self):
        return self._title

    def __getattr__(self, name):
        return lambda value: self.calls.__setitem__(name, value)


class TuneTest(unittest.TestCase):
    def _kit(self, windows):
        app = types.SimpleNamespace(windows=lambda: windows)
        return types.SimpleNamespace(NSApplication=types.SimpleNamespace(sharedApplication=lambda: app), NSWindowSharingNone=0,
                                     NSStatusWindowLevel=25, NSWindowCollectionBehaviorCanJoinAllSpaces=1,
                                     NSWindowCollectionBehaviorFullScreenAuxiliary=256)

    def test_hud_windows_leave_pictures_and_only_the_card_takes_clicks(self):
        pill, ring, card, other = FakeWindow("hud-pill"), FakeWindow("hud-ring"), FakeWindow("hud-card"), FakeWindow("Python")
        self.assertEqual(mh.tune_windows(self._kit([pill, ring, card, other])), 3)
        for w in (pill, ring, card):
            self.assertEqual(w.calls["setSharingType_"], 0)
            self.assertEqual(w.calls["setLevel_"], 25)
        self.assertTrue(pill.calls["setIgnoresMouseEvents_"])
        self.assertTrue(ring.calls["setIgnoresMouseEvents_"])
        self.assertFalse(card.calls["setIgnoresMouseEvents_"])
        self.assertEqual(other.calls, {})

    def test_no_appkit_tunes_nothing(self):
        self.assertEqual(mh.tune_windows(None), 0)

    def test_the_stop_hint_names_the_global_shortcut_when_esc_cannot_be_watched(self):
        self.assertIn("Control+Option+Esc", mh.STOP_HINT)
        self.assertNotIn("Jarvis", mh.STOP_HINT)


if __name__ == "__main__":
    unittest.main()
