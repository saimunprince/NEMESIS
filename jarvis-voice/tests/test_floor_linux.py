"""floor.py on Linux: the microphone, screen-awake and screen-locked signals from the desktop's own
read-only tools (pactl / pw-dump / gdbus / loginctl), with fake command output only. Nothing runs."""

from __future__ import annotations

import json
import os
import unittest
from unittest import mock

from jarvis_voice import floor, hostos
from jarvis_voice.floor import Signals, signal_parts

JARVIS_APP, ENGINE, SIDECAR, ZOOM, RECORDER = 4000, 4100, 4200, 7000, 7100
PARENTS = {SIDECAR: ENGINE, ENGINE: JARVIS_APP, JARVIS_APP: 1, ZOOM: 1, RECORDER: 1}


def parent(pid: int) -> int:
    return PARENTS.get(pid, 0)


def pactl_item(name, pid, *, corked=False, **props):
    return {"index": pid, "corked": corked,
            "properties": {"application.name": name, "application.process.id": str(pid), **props}}


def pw_node(name, pid, *, state="running", media="Stream/Input/Audio", **props):
    return {"id": pid, "type": "PipeWire:Interface:Node",
            "info": {"state": state, "props": {"media.class": media, "application.name": name, "application.process.id": pid, **props}}}


class Fake:
    """A runner: argv[0] → output (None = the tool is not installed / failed)."""

    def __init__(self, **outputs):
        self.outputs = outputs
        self.calls: list[list[str]] = []

    def __call__(self, argv):
        self.calls.append(argv)
        key = argv[0].replace("-", "_")
        if argv[0] == "gdbus":
            key = "inhibit" if "org.gnome.SessionManager.IsInhibited" in argv else "saver"
        return self.outputs.get(key)


class MicTests(unittest.TestCase):
    def test_pactl_lists_other_apps_and_leaves_out_jarvis_paused_and_speaker_recordings(self):
        out = json.dumps([
            pactl_item("ZOOM VoiceEngine", ZOOM),
            pactl_item("Chromium", SIDECAR),                        # Jarvis's own sidecar (child of the engine)
            pactl_item("Jarvis", JARVIS_APP),
            pactl_item("OBS", RECORDER, **{"stream.capture.sink": "true"}),  # records the speakers
            pactl_item("Recorder", RECORDER, corked=True),          # paused
            pactl_item("zoom voiceengine", ZOOM),                   # the same app twice
        ])
        run = Fake(pactl=out)
        self.assertEqual(floor.mic_apps_linux(JARVIS_APP, run, parent), ["ZOOM VoiceEngine"])
        self.assertEqual(run.calls, [["pactl", "-f", "json", "list", "source-outputs"]], "pw-dump is not needed")

    def test_pw_dump_when_pactl_is_missing_or_old(self):
        out = json.dumps([
            pw_node("Discord", ZOOM),
            pw_node("Jarvis", ENGINE),
            pw_node("RustDesk", RECORDER, **{"stream.capture.sink": True}),
            pw_node("Idle", RECORDER, state="suspended"),
            pw_node("Speaker", RECORDER, media="Stream/Output/Audio"),
            {"id": 1, "type": "PipeWire:Interface:Client", "info": {}},
        ])
        for pactl in (None, "pactl: unrecognized option '-f'"):
            run = Fake(pactl=pactl, pw_dump=out)
            self.assertEqual(floor.mic_apps_linux(JARVIS_APP, run, parent), ["Discord"], pactl)

    def test_no_tool_or_bad_output_is_empty(self):
        self.assertEqual(floor.mic_apps_linux(JARVIS_APP, Fake(), parent), [])
        self.assertEqual(floor.mic_apps_linux(JARVIS_APP, Fake(pactl="{", pw_dump="[1, 2"), parent), [])
        self.assertEqual(floor.mic_apps_linux(JARVIS_APP, Fake(pactl="[]"), parent), [])

    def test_ours_walks_up_the_process_tree(self):
        self.assertTrue(floor.is_ours(SIDECAR, {JARVIS_APP}, parent))
        self.assertFalse(floor.is_ours(ZOOM, {JARVIS_APP}, parent))
        self.assertFalse(floor.is_ours(0, {JARVIS_APP}, parent))


class ScreenTests(unittest.TestCase):
    def test_kept_awake_and_locked_from_gdbus(self):
        run = Fake(inhibit="(true,)\n", saver="(false,)\n")
        self.assertTrue(floor.screen_kept_awake(run))
        self.assertFalse(floor.screen_locked(run))
        self.assertTrue(floor.screen_locked(Fake(saver="(true,)")))

    def test_locked_falls_back_to_logind(self):
        with mock.patch.dict("os.environ", {"XDG_SESSION_ID": "2"}):
            run = Fake(loginctl="yes\n")
            self.assertTrue(floor.screen_locked(run))
            self.assertEqual(run.calls[-1], ["loginctl", "show-session", "2", "-p", "LockedHint", "--value"])
            self.assertFalse(floor.screen_locked(Fake(loginctl="no\n")))
        with mock.patch.dict("os.environ", {"XDG_SESSION_ID": "; rm -rf ~"}):
            run = Fake(loginctl="yes")
            self.assertFalse(floor.screen_locked(run), "an odd session id is never passed on")
            self.assertEqual([c[0] for c in run.calls], ["gdbus"])

    def test_missing_tools_are_false(self):
        self.assertFalse(floor.screen_kept_awake(Fake()))
        self.assertFalse(floor.screen_locked(Fake()))
        self.assertFalse(floor.screen_kept_awake(Fake(inhibit="Error: no such service")))


class KeptTests(unittest.TestCase):
    def setUp(self):
        floor._linux_kept.update(at=None, value=([], False, False))
        self.addCleanup(floor._linux_kept.update, at=None, value=([], False, False))

    def test_answers_are_kept_a_few_seconds(self):
        now = [100.0]
        run = Fake(pactl=json.dumps([pactl_item("Zoom", ZOOM)]), inhibit="(true,)", saver="(true,)")
        first = floor.linux_signals(JARVIS_APP, run=run, parent=parent, clock=lambda: now[0])
        self.assertEqual(first, (["Zoom"], True, True))
        asked = len(run.calls)
        now[0] += 1
        self.assertEqual(floor.linux_signals(JARVIS_APP, run=run, parent=parent, clock=lambda: now[0]), first)
        self.assertEqual(len(run.calls), asked, "kept: no tool asked again")
        now[0] += floor.LINUX_KEEP_SECS
        floor.linux_signals(JARVIS_APP, run=run, parent=parent, clock=lambda: now[0])
        self.assertGreater(len(run.calls), asked)

    @unittest.skipIf(os.name == "nt", "floor.py picks its Windows reader at import time")
    def test_read_signals_on_linux_carries_them(self):
        with mock.patch.object(hostos, "on_linux", lambda: True), \
                mock.patch.object(floor, "_foreground", lambda pid: ("firefox", "Video", False)), \
                mock.patch.object(floor, "linux_signals", lambda pid: (["Zoom"], True, False)):
            signals = floor.read_signals(JARVIS_APP)
        self.assertEqual((signals.app, signals.mic_apps, signals.video, signals.locked), ("firefox", ["Zoom"], True, False))

    def test_read_signals_survives_a_broken_reader(self):
        def broken(pid):
            raise RuntimeError("boom")

        with mock.patch.object(hostos, "on_linux", lambda: True), \
                mock.patch.object(floor, "_foreground", lambda pid: ("", "", False)), \
                mock.patch.object(floor, "linux_signals", broken):
            self.assertEqual(floor.read_signals(JARVIS_APP).mic_apps, [])

    def test_run_tool_without_the_tool_is_none(self):
        self.assertIsNone(floor.run_tool(["jarvis-no-such-tool-xyz"]))
        self.assertIsNone(floor.run_tool([]))


class LockedPartTests(unittest.TestCase):
    def test_locked_screen_is_told_to_the_brain(self):
        self.assertIn("the screen is locked, so they may be away from the desk", signal_parts(Signals(locked=True)))


if __name__ == "__main__":
    unittest.main()
