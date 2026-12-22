"""floor.py: the Floor state machine (moment notes, Jarvis's own opening in a silence) and the PC signals.

The clock is injected, so no test sleeps. The Windows signal readers are driven through
`read_signals` with the Win32 DLLs and the registry faked at their boundary.
"""

from __future__ import annotations

import os
import unittest
from unittest import mock

from jarvis_voice import floor
from jarvis_voice.floor import Floor, FloorLimits, Signals


class Clock:
    def __init__(self, at: float = 1000.0) -> None:
        self.at = at

    def __call__(self) -> float:
        return self.at

    def tick(self, secs: float) -> None:
        self.at += secs


class FloorCase(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = Clock()
        self.floor = Floor(FloorLimits(), clock=self.clock, wall=lambda: 0.0)

    def say(self, line: str, *, secs: float = 1.0) -> None:
        """Jarvis speaks one whole line and falls silent."""
        self.floor.reply_started()
        self.floor.jarvis_text(line)
        self.floor.bot_speaking(True)
        self.clock.tick(secs)
        self.floor.bot_speaking(False)

    def user_line(self, verdict: str = "speak", why: str = "", *, secs: float = 1.0) -> str:
        """The user says one whole sentence and the brain decides about it."""
        self.floor.user_speaking(True)
        self.clock.tick(secs)
        self.floor.user_speaking(False)
        note = self.floor.heard()
        self.floor.decided(verdict, why)
        return note

    def due(self, *, busy: bool = False) -> str | None:
        return self.floor.due(busy=busy)


class MomentNoteTests(FloorCase):
    def test_note_is_one_bracketed_line_that_asks_for_a_verdict_first(self) -> None:
        note = self.floor.heard()
        self.assertTrue(note.startswith("[moment: "))
        self.assertTrue(note.endswith("]"))
        self.assertIn(floor.SPEAK_TAG, note)
        self.assertIn(floor.QUIET_TAG, note)
        self.assertNotIn("\n", note)

    def test_before_jarvis_ever_spoke_the_note_says_so(self) -> None:
        self.assertIn("you have not spoken yet", self.floor.heard())

    def test_note_tells_how_long_ago_jarvis_spoke(self) -> None:
        self.say("Done.")
        for secs, shown in ((30, "30 s ago"), (5 * 60, "5 min ago"), (2 * 3600, "2 h ago")):
            self.clock.at = 1001.0 + secs
            self.assertIn(f"you last spoke {shown}", self.floor.heard())
            self.floor.decided("speak")

    def test_a_question_that_was_heard_to_the_end_is_mentioned(self) -> None:
        self.say("Shall I open it?")
        self.assertIn("asked them something", self.floor.heard())

    def test_a_plain_statement_is_not_called_a_question(self) -> None:
        self.say("I opened it.")
        self.assertNotIn("asked them something", self.floor.heard())

    def test_user_starting_over_jarvis_is_noted_and_the_cut_question_does_not_count(self) -> None:
        self.floor.reply_started()
        self.floor.jarvis_text("Shall I open it?")
        self.floor.bot_speaking(True)
        self.floor.user_speaking(True)  # the user cuts in
        self.floor.bot_speaking(False)
        self.floor.user_speaking(False)
        note = self.floor.heard()
        self.assertIn("they started while you were still speaking", note)
        self.assertNotIn("asked them something", note)

    def test_lines_meant_for_someone_else_are_counted_then_forgotten(self) -> None:
        self.user_line("quiet", "aside")
        note = self.floor.heard()
        self.assertIn("1 line not meant for you", note)
        self.floor.decided("quiet", "aside")
        self.assertIn("2 lines not meant for you", self.floor.heard())
        self.floor.decided("speak")  # the user turned back to Jarvis
        self.assertNotIn("not meant for you", self.floor.heard())

    def test_old_asides_drop_out_of_the_note(self) -> None:
        self.user_line("quiet", "aside")
        self.clock.tick(self.floor.limits.aside_memory_secs + 1)
        self.assertNotIn("not meant for you", self.floor.heard())

    def test_a_wait_request_is_remembered_until_the_user_speaks_to_jarvis_again(self) -> None:
        self.user_line("quiet", "wait")
        self.assertIn("they had asked you to wait", self.floor.heard())
        self.floor.decided("speak")
        self.assertNotIn("they had asked you to wait", self.floor.heard())

    def test_pc_signals_are_added_to_the_note(self) -> None:
        note = self.floor.heard(Signals(app="zoom", title="Weekly sync", mic_apps=["zoom"]))
        for part in floor.signal_parts(Signals(app="zoom", title="Weekly sync", mic_apps=["zoom"])):
            self.assertIn(part, note)

    def test_pending_is_true_from_the_sentence_until_the_verdict(self) -> None:
        self.assertFalse(self.floor.pending)
        self.floor.heard()
        self.assertTrue(self.floor.pending)
        self.floor.decided("speak")
        self.assertFalse(self.floor.pending)


class NudgeTests(FloorCase):
    def test_nothing_is_due_before_anyone_spoke(self) -> None:
        self.clock.tick(3600)
        self.assertIsNone(self.due())

    def test_unanswered_question_gets_one_call_after_the_wait(self) -> None:
        self.say("Shall I open it?")
        self.clock.tick(self.floor.limits.nudge_after_secs - 0.5)
        self.assertIsNone(self.due())
        self.clock.tick(0.5)
        self.assertEqual(self.due(), floor.NUDGE_FIRST.format(silence="8 s", line="Shall I open it?", between=""))

    def test_after_a_typed_line_a_question_gets_no_spoken_call(self) -> None:
        # They typed: the question is on their screen, and a reply 8 s later is not a missed one.
        self.floor.heard(typed=True)
        self.floor.decided("speak", "")
        self.say("Anything else, Sir?")
        self.clock.tick(600)
        self.assertIsNone(self.due())
        # Their next line is spoken: the call into the silence is back.
        self.user_line()
        self.say("Shall I open it?")
        self.clock.tick(self.floor.limits.nudge_after_secs)
        self.assertEqual(self.due(), floor.NUDGE_FIRST.format(silence="8 s", line="Shall I open it?", between=""))

    def test_a_statement_is_never_followed_up(self) -> None:
        self.say("I opened it.")
        self.clock.tick(600)
        self.assertIsNone(self.due())

    def test_no_opening_while_the_brain_or_anyone_is_busy(self) -> None:
        self.say("Shall I open it?")
        self.clock.tick(30)
        self.assertIsNone(self.due(busy=True))
        self.floor.user_speaking(True)
        self.assertIsNone(self.due())
        self.floor.user_speaking(False)
        self.floor.bot_speaking(True)
        self.assertIsNone(self.due())

    def test_user_activity_restarts_the_silence(self) -> None:
        self.say("Shall I open it?")
        self.clock.tick(7)
        self.floor.user_speaking(True)   # noise: no sentence came of it
        self.floor.user_speaking(False)
        self.clock.tick(7)
        self.assertIsNone(self.due())
        self.clock.tick(1)
        self.assertIsNotNone(self.due())

    def test_an_opening_waits_for_its_verdict_before_the_next(self) -> None:
        self.say("Shall I open it?")
        self.clock.tick(60)
        self.assertIsNotNone(self.due())
        self.assertTrue(self.floor.pending)
        self.clock.tick(600)
        self.assertIsNone(self.due())

    def test_second_call_comes_later_and_is_the_last(self) -> None:
        self.say("Shall I open it?")
        self.clock.tick(8)
        self.assertIsNotNone(self.due())
        self.floor.decided("speak")
        self.say("Sir?")  # the call itself
        self.clock.tick(self.floor.limits.nudge_again_secs - 1)
        self.assertIsNone(self.due())
        self.clock.tick(1)
        self.assertEqual(self.due(), floor.NUDGE_AGAIN.format(silence="20 s", between=""))
        self.floor.decided("speak")
        self.say("No rush, Sir?")
        self.clock.tick(3600)
        self.assertIsNone(self.due())

    def test_staying_quiet_on_an_opening_still_uses_it_up(self) -> None:
        self.say("Shall I open it?")
        self.clock.tick(8)
        self.assertIsNotNone(self.due())
        self.floor.decided("quiet", "rest")
        self.clock.tick(self.floor.limits.nudge_again_secs)
        self.assertEqual(self.due(), floor.NUDGE_AGAIN.format(silence="28 s", between=""))
        self.floor.decided("quiet", "rest")
        self.clock.tick(3600)
        self.assertIsNone(self.due())

    def test_an_answer_from_the_user_gives_the_next_question_fresh_calls(self) -> None:
        self.say("Shall I open it?")
        self.clock.tick(8)
        self.due()
        self.floor.decided("speak")
        self.say("Sir?")
        self.user_line("speak")
        self.say("Which one?")
        self.clock.tick(8)
        self.assertEqual(self.due(), floor.NUDGE_FIRST.format(silence="8 s", line="Which one?", between=""))

    def test_no_call_while_the_user_asked_jarvis_to_wait(self) -> None:
        self.say("Shall I open it?")
        self.user_line("quiet", "wait")
        self.clock.tick(3600)
        self.assertIsNone(self.due())

    def test_no_call_right_after_talk_with_someone_else_and_the_call_mentions_it(self) -> None:
        self.say("Shall I open it?")
        self.user_line("quiet", "aside")
        self.clock.tick(self.floor.limits.aside_hold_secs - 1)
        self.assertIsNone(self.due())
        self.clock.tick(1)
        cue = self.due()
        self.assertEqual(cue, floor.NUDGE_FIRST.format(silence="15 s", line="Shall I open it?", between=floor.BETWEEN))

    def test_jarvis_own_remark_is_not_followed_up(self) -> None:
        self.floor.initiative()  # Awareness made Jarvis speak first
        self.say("Did you drink water?")
        self.clock.tick(3600)
        self.assertIsNone(self.due())

    def test_a_verdict_nobody_was_waiting_for_changes_nothing(self) -> None:
        self.say("Shall I open it?")
        self.floor.decided("quiet", "aside")  # no sentence and no opening is pending
        self.clock.tick(8)
        self.assertEqual(self.due(), floor.NUDGE_FIRST.format(silence="8 s", line="Shall I open it?", between=""))

    def test_noise_over_one_line_does_not_spoil_the_next(self) -> None:
        self.floor.bot_speaking(True)
        self.floor.user_speaking(True)  # a cough over Jarvis: no sentence follows
        self.floor.bot_speaking(False)
        self.floor.user_speaking(False)
        self.say("Shall I open it?")
        self.clock.tick(8)
        self.assertIsNotNone(self.due())


class ResumeTests(FloorCase):
    LINE = "The report has three parts and the second one"

    def cut(self, verdict: str, why: str = "") -> None:
        self.floor.reply_started()
        self.floor.jarvis_text(self.LINE)
        self.floor.bot_speaking(True)
        self.floor.user_speaking(True)
        self.clock.tick(1)
        self.floor.bot_speaking(False)
        self.floor.user_speaking(False)
        self.floor.heard()
        self.floor.decided(verdict, why)

    def test_line_cut_by_talk_for_someone_else_is_offered_back_once(self) -> None:
        self.cut("quiet", "aside")
        self.clock.tick(self.floor.limits.aside_hold_secs)
        self.assertEqual(self.due(), floor.RESUME.format(silence="15 s", line=self.LINE))
        self.floor.decided("speak")
        self.say("As I was saying, three parts.")
        self.clock.tick(3600)
        self.assertIsNone(self.due())

    def test_line_cut_by_the_user_talking_to_jarvis_is_not_offered_back(self) -> None:
        self.cut("speak")
        self.clock.tick(3600)
        self.assertIsNone(self.due())

    def test_line_cut_by_a_wait_request_is_not_offered_back(self) -> None:
        self.cut("quiet", "wait")
        self.clock.tick(3600)
        self.assertIsNone(self.due())

    def test_a_long_cut_line_is_shortened_in_the_cue(self) -> None:
        self.LINE = "word " * 100
        self.cut("quiet", "aside")
        self.clock.tick(60)
        cue = self.due()
        self.assertIsNotNone(cue)
        self.assertIn("…", cue)
        self.assertNotIn("word " * 40, cue)


class WithSignalsTests(unittest.TestCase):
    CUE = floor.NUDGE_AGAIN.format(silence="20 s", between="")

    def test_current_pc_state_goes_inside_the_cue(self) -> None:
        signals = Signals(app="zoom", title="Call", video=True)
        out = Floor.with_signals(self.CUE, signals)
        self.assertEqual(out, self.CUE[:-1] + floor.NOW.format(parts="; ".join(floor.signal_parts(signals))) + ")")

    def test_nothing_known_leaves_the_cue_alone(self) -> None:
        self.assertEqual(Floor.with_signals(self.CUE, None), self.CUE)
        self.assertEqual(Floor.with_signals(self.CUE, Signals()), self.CUE)

    def test_a_cue_that_is_not_a_bracket_note_is_left_alone(self) -> None:
        self.assertEqual(Floor.with_signals("plain words", Signals(app="zoom")), "plain words")


# ── Windows signals: Win32 and the registry faked at the DLL / winreg boundary ──


class _User32:
    def __init__(self, *, window: int = 77, pid: int = 4321, title: str = "") -> None:
        self.window, self.pid, self.title = window, pid, title

    def GetForegroundWindow(self) -> int:  # noqa: N802
        return self.window

    def GetWindowThreadProcessId(self, _window, ref) -> int:  # noqa: N802
        ref._obj.value = self.pid
        return 1

    def GetWindowTextLengthW(self, _window) -> int:  # noqa: N802
        return len(self.title)

    def GetWindowTextW(self, _window, buffer, _size) -> int:  # noqa: N802
        buffer.value = self.title
        return len(self.title)


class _Kernel32:
    def __init__(self, images: dict[int, str]) -> None:
        self.images = images
        self.open: list[int] = []

    def OpenProcess(self, _access, _inherit, pid) -> int:  # noqa: N802
        if pid not in self.images:
            return 0
        self.open.append(pid)
        return pid

    def QueryFullProcessImageNameW(self, handle, _flags, buffer, _size) -> int:  # noqa: N802
        if not self.images[handle]:
            return 0
        buffer.value = self.images[handle]
        return 1

    def CloseHandle(self, handle) -> int:  # noqa: N802
        self.open.remove(handle)
        return 1


class _Powrprof:
    def __init__(self, state: int = 0, status: int = 0) -> None:
        self.state, self.status = state, status

    def CallNtPowerInformation(self, _level, _in, _in_size, ref, _size) -> int:  # noqa: N802
        ref._obj.value = self.state
        return self.status


class _Key:
    def __init__(self, node: dict) -> None:
        self.node = node

    def __enter__(self) -> "_Key":
        return self

    def __exit__(self, *_exc) -> None:
        return None


class _Registry:
    """A tiny winreg: nested dicts are keys, other entries are values."""

    HKEY_CURRENT_USER = "HKCU"

    def __init__(self, microphone: dict | None) -> None:
        self.microphone = microphone

    def OpenKey(self, parent, name):  # noqa: N802
        if parent == self.HKEY_CURRENT_USER:
            if self.microphone is None:
                raise OSError("no such key")
            return _Key(self.microphone)
        child = parent.node.get(name)
        if not isinstance(child, dict):
            raise OSError("no such key")
        return _Key(child)

    def EnumKey(self, key, index):  # noqa: N802
        names = [name for name, value in key.node.items() if isinstance(value, dict)]
        if index >= len(names):
            raise OSError("no more keys")
        return names[index]

    def QueryValueEx(self, key, name):  # noqa: N802
        if name not in key.node:
            raise OSError("no such value")
        return key.node[name], 11


IN_USE = {"LastUsedTimeStart": 133, "LastUsedTimeStop": 0}
USED_BEFORE = {"LastUsedTimeStart": 133, "LastUsedTimeStop": 140}


@unittest.skipUnless(os.name == "nt", "the PC signals are read on Windows only")
class WindowsSignalsTests(unittest.TestCase):
    PARENT = 999

    def read(self, *, user32=None, images=None, power=None, registry=None) -> Signals:
        kernel = _Kernel32(images if images is not None else {})
        patches = (
            mock.patch.object(floor, "_user32", user32 or _User32(window=0)),
            mock.patch.object(floor, "_kernel32", kernel),
            mock.patch.object(floor, "_powrprof", power or _Powrprof()),
            mock.patch.object(floor, "winreg", registry or _Registry(None)),
        )
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        signals = floor.read_signals(self.PARENT)
        self.assertEqual(kernel.open, [], "every process handle is closed again")
        return signals

    def test_foreground_window_gives_app_and_title(self) -> None:
        signals = self.read(
            user32=_User32(pid=4321, title="Inbox   -  Mail"),
            images={4321: r"C:\Program Files\Google\Chrome\chrome.exe"},
        )
        self.assertEqual((signals.app, signals.title, signals.own_window), ("chrome", "Inbox - Mail", False))

    def test_a_long_title_is_cut(self) -> None:
        signals = self.read(user32=_User32(title="t" * 500), images={4321: r"C:\x\app.exe"})
        self.assertEqual(len(signals.title), floor.TITLE_LIMIT)
        self.assertTrue(signals.title.endswith("…"))

    def test_jarvis_own_window_is_reported_without_its_title(self) -> None:
        signals = self.read(user32=_User32(pid=self.PARENT, title="Jarvis"), images={self.PARENT: r"C:\app\Jarvis.exe"})
        self.assertEqual((signals.app, signals.title, signals.own_window), ("", "", True))

    def test_no_foreground_window(self) -> None:
        signals = self.read(user32=_User32(window=0))
        self.assertEqual(signals, Signals())

    def test_a_process_that_cannot_be_opened_or_named_gives_no_app(self) -> None:
        self.assertEqual(self.read(user32=_User32(pid=5, title="Admin tool")).app, "")
        self.assertEqual(self.read(user32=_User32(pid=6, title="Admin tool"), images={6: ""}).app, "")

    def test_video_flag_follows_the_display_required_bit(self) -> None:
        self.assertTrue(self.read(power=_Powrprof(state=0x3)).video)
        self.assertFalse(self.read(power=_Powrprof(state=0x1)).video)
        self.assertFalse(self.read(power=_Powrprof(state=0x2, status=5)).video)  # the call failed

    def test_apps_using_the_microphone_now_are_listed_without_jarvis_itself(self) -> None:
        registry = _Registry({
            "Microsoft.WindowsSoundRecorder_8wekyb3d8bbwe": dict(IN_USE),
            "Microsoft.SkypeApp_kzf8qxf38zg5c": dict(USED_BEFORE),
            "Broken.App_1": {},
            "NonPackaged": {
                "C:#Program Files#Zoom#bin#Zoom.exe": dict(IN_USE),
                "C:#Tools#zoom.exe": dict(IN_USE),          # same name again: listed once
                "C:#app#Jarvis.exe": dict(IN_USE),          # the app itself
                "C:#Old#Recorder.exe": dict(USED_BEFORE),
            },
        })
        signals = self.read(registry=registry, images={self.PARENT: r"C:\app\Jarvis.exe"})
        self.assertEqual(signals.mic_apps, ["WindowsSoundRecorder", "Zoom"])

    def test_at_most_four_microphone_apps(self) -> None:
        registry = _Registry({f"Vendor.App{n}_id": dict(IN_USE) for n in range(7)})
        self.assertEqual(self.read(registry=registry).mic_apps, ["App0", "App1", "App2", "App3"])

    def test_no_microphone_key_means_no_apps(self) -> None:
        self.assertEqual(self.read(registry=_Registry(None)).mic_apps, [])

    def test_a_failing_probe_leaves_only_its_own_field_empty(self) -> None:
        class Broken:
            def __getattr__(self, name):
                raise RuntimeError("boom")

        signals = self.read(user32=Broken(), power=_Powrprof(state=0x2), registry=_Registry({"A.Mic_1": dict(IN_USE)}))
        self.assertEqual((signals.app, signals.title, signals.own_window), ("", "", False))
        self.assertEqual(signals.mic_apps, ["Mic"])
        self.assertTrue(signals.video)
        signals = self.read(power=Broken(), registry=Broken())
        self.assertEqual(signals, Signals())


@unittest.skipIf(os.name == "nt", "the non-Windows fallback")
class OtherSystemsSignalsTests(unittest.TestCase):
    def test_no_signals_outside_windows(self) -> None:
        # Linux's own microphone / screen readers are tested in test_floor_linux.py: here they find nothing.
        with mock.patch.object(floor, "linux_signals", lambda pid: ([], False, False)):
            self.assertEqual(floor.read_signals(123), Signals())


if __name__ == "__main__":
    unittest.main()
