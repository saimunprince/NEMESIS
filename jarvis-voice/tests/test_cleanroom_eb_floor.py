"""Clean-room black-box tests for jarvis_voice/floor.py (engine-b spec, section E4).

Only the public API and the names callers use. No real window, microphone or desktop tool is
read: clocks are injected and desktop tools are fake runners.
"""

from __future__ import annotations

import json
import unittest

from jarvis_voice import floor
from jarvis_voice.floor import Floor, FloorLimits, Signals, SpeakTagScrubber, open_reply, settle_reply


class Clock:
    def __init__(self, now: float = 1000.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


def make_floor(**limits) -> tuple[Floor, Clock]:
    clock = Clock()
    return Floor(FloorLimits(**limits), clock=clock, wall=lambda: 0.0), clock


class ConstantsTest(unittest.TestCase):
    def test_tags_and_limits(self) -> None:
        self.assertEqual(floor.QUIET_TAG, "<quiet")
        self.assertEqual(floor.SPEAK_TAG, "<for-me>")
        self.assertEqual(floor.WHYS, ("aside", "self", "media", "wait", "rest"))
        self.assertEqual(floor.TAG_LIMIT, 32)
        self.assertEqual(floor.TITLE_LIMIT, 70)
        self.assertEqual(floor.LINE_LIMIT, 160)
        self.assertEqual(floor.LINUX_KEEP_SECS, 5.0)
        self.assertEqual(floor.LINUX_TOOL_SECS, 1.5)
        self.assertEqual(floor.MAX_MIC_APPS, 4)

    def test_limit_defaults(self) -> None:
        limits = FloorLimits()
        self.assertTrue(limits.enabled)
        self.assertEqual(
            (limits.nudge_after_secs, limits.nudge_again_secs, limits.max_nudges, limits.resume_after_secs,
             limits.aside_hold_secs, limits.aside_memory_secs),
            (8.0, 20.0, 2, 5.0, 15.0, 180.0),
        )

    def test_signals_defaults(self) -> None:
        signals = Signals()
        self.assertEqual((signals.app, signals.title, signals.own_window, signals.mic_apps, signals.video, signals.locked),
                         ("", "", False, [], False, False))


class OpenReplyTest(unittest.TestCase):
    def test_variants(self) -> None:
        self.assertEqual(open_reply("   "), ("wait", "", ""))
        self.assertEqual(open_reply("Hello"), ("speak", "", "Hello"))
        self.assertEqual(open_reply("<qui"), ("wait", "", ""))
        self.assertEqual(open_reply("<quiet:media>"), ("quiet", "media", ""))
        self.assertEqual(open_reply("< QUIET reason=self >"), ("quiet", "self", ""))
        self.assertEqual(open_reply("<quiet>"), ("quiet", "other", ""))
        self.assertEqual(open_reply("<for-me>  Ji Sir"), ("speak", "", "Ji Sir"))
        self.assertEqual(open_reply("<for_me/> ok"), ("speak", "", "ok"))
        self.assertEqual(open_reply("<FOR ME>ok"), ("speak", "", "ok"))
        self.assertEqual(open_reply("<b>bold</b>"), ("speak", "", "<b>bold</b>"))

    def test_long_unclosed(self) -> None:
        quiet = "<quiet " + "x" * 40
        self.assertEqual(open_reply(quiet), ("quiet", "other", ""))
        other = "<" + "y" * 40
        self.assertEqual(open_reply(other), ("speak", "", other))

    def test_settle(self) -> None:
        self.assertEqual(settle_reply("", at_end=True), ("quiet", "other", ""))
        self.assertEqual(settle_reply("", at_end=False), ("speak", "", ""))
        self.assertEqual(settle_reply("<quiet:wa", at_end=True), ("quiet", "other", ""))
        self.assertEqual(settle_reply("<quiet:wait", at_end=True), ("quiet", "wait", ""))
        self.assertEqual(settle_reply("<for-m", at_end=True), ("speak", "", ""))
        self.assertEqual(settle_reply("plain", at_end=True), ("speak", "", "plain"))


class ScrubberTest(unittest.TestCase):
    def test_bracket_forms_and_split(self) -> None:
        scrub = SpeakTagScrubber()
        self.assertEqual(scrub.feed("ok [for-me] go"), "ok  go")
        self.assertEqual(scrub.feed("done </fo"), "done ")
        self.assertEqual(scrub.feed("r-me> next"), " next")
        self.assertEqual(scrub.feed("a < b"), "a < b")


class AsksTest(unittest.TestCase):
    def test_brackets_and_urdu_mark(self) -> None:
        self.assertFalse(floor.asks("[soft?] Fine."))
        self.assertTrue(floor.asks("Kya karun؟"))
        self.assertFalse(floor.asks("Is it? Yes. Done. Over."))
        self.assertTrue(floor.asks("Ready? Tell me."))
        self.assertFalse(floor.asks(""))


class HeardNoteTest(unittest.TestCase):
    def test_note_shape(self) -> None:
        fl, _ = make_floor()
        note = fl.heard(None)
        self.assertTrue(note.startswith("[moment: "))
        self.assertTrue(note.endswith("begin with <for-me> or <quiet:…>]"))
        self.assertIn("you have not spoken yet", note)
        self.assertIn(" · ", note)
        self.assertTrue(fl.pending)

    def test_ago_units(self) -> None:
        fl, clock = make_floor()
        fl.bot_speaking(True)
        fl.bot_speaking(False)
        clock.now += 125
        self.assertIn("you last spoke 2 min ago", fl.heard())
        fl.decided("speak")
        clock.now += 7200
        self.assertIn("you last spoke 2 h ago", fl.heard())

    def test_one_aside_wording(self) -> None:
        fl, clock = make_floor()
        fl.heard()
        fl.decided("quiet", "aside")
        clock.now += 3
        note = fl.heard()
        self.assertIn("just before this, 1 line not meant for you (last 3 s ago)", note)
        self.assertIn("they may still be talking with that person", note)

    def test_signal_parts_in_order(self) -> None:
        parts = floor.signal_parts(Signals(app="chrome", mic_apps=["Zoom"], video=True, locked=True))
        self.assertEqual(parts, [
            "on screen: a window in chrome",
            "also using the microphone: Zoom",
            "a video or call is keeping the screen awake, so its sound may be what you heard",
            "the screen is locked, so they may be away from the desk",
        ])
        self.assertEqual(floor.signal_parts(None), [])


class DueTest(unittest.TestCase):
    def _ask(self, fl: Floor, line: str = "Shall I open it?") -> None:
        fl.reply_started()
        fl.jarvis_text(line)
        fl.bot_speaking(True)
        fl.bot_speaking(False)

    def test_first_nudge_text(self) -> None:
        fl, clock = make_floor()
        self._ask(fl)
        clock.now += 8
        cue = fl.due(busy=False)
        self.assertEqual(cue, floor.NUDGE_FIRST.format(silence="8 s", line="Shall I open it?", between=""))
        self.assertTrue(fl.pending)
        self.assertIsNone(fl.due(busy=False))

    def test_custom_limits(self) -> None:
        fl, clock = make_floor(nudge_after_secs=2.0, max_nudges=1)
        self._ask(fl)
        clock.now += 2
        self.assertIsNotNone(fl.due(busy=False))
        fl.decided("quiet", "rest")
        clock.now += 100
        self.assertIsNone(fl.due(busy=False))

    def test_resume_comes_before_nudge(self) -> None:
        fl, clock = make_floor()
        fl.reply_started()
        fl.jarvis_text("The file is ready, should I send it?")
        fl.bot_speaking(True)
        fl.user_speaking(True)
        fl.bot_speaking(False)
        fl.user_speaking(False)
        fl.heard()
        fl.decided("quiet", "aside")
        clock.now += 16  # past aside_hold_secs and resume_after_secs
        cue = fl.due(busy=False)
        self.assertTrue(cue.startswith("(moment: your last line was cut off"))
        self.assertIn('"The file is ready, should I send it?"', cue)

    def test_with_signals(self) -> None:
        cue = Floor.with_signals("(moment: x.)", Signals(app="zoom", title="Call"))
        self.assertEqual(cue, '(moment: x. Right now — on screen: "Call" in zoom.)')
        self.assertEqual(Floor.with_signals("(moment: x.)", Signals()), "(moment: x.)")


class LinuxHelpersTest(unittest.TestCase):
    def test_pw_dump_filters(self) -> None:
        items = [
            {"type": "PipeWire:Interface:Node", "info": {"state": "running", "props": {"media.class": "Stream/Input/Audio", "application.name": "Discord"}}},
            {"type": "PipeWire:Interface:Node", "info": {"state": "idle", "props": {"media.class": "Stream/Input/Audio", "application.name": "Idle"}}},
            {"type": "PipeWire:Interface:Node", "info": {"state": "running", "props": {"media.class": "Stream/Output/Audio", "application.name": "Player"}}},
            {"type": "PipeWire:Interface:Node", "info": {"state": "running", "props": {"media.class": "Stream/Input/Audio", "pulse.corked": "true", "application.name": "Corked"}}},
            {"type": "PipeWire:Interface:Node", "info": {"state": "running", "props": {"media.class": "Stream/Input/Audio", "target.object": "x.monitor", "application.name": "Rec"}}},
        ]
        self.assertEqual(floor.mic_apps_from_pw_dump(json.dumps(items), set()), ["Discord"])
        self.assertIsNone(floor.mic_apps_from_pw_dump("not json", set()))
        self.assertIsNone(floor.mic_apps_from_pw_dump("{}", set()))

    def test_names_are_unique_and_capped(self) -> None:
        items = [{"properties": {"application.name": name}} for name in ("A", "a", "B", "C", "D", "E")]
        self.assertEqual(floor.mic_apps_from_pactl(json.dumps(items), set()), ["A", "B", "C", "D"])

    def test_is_ours_gives_up_on_a_loop(self) -> None:
        self.assertFalse(floor.is_ours(50, {7}, parent=lambda pid: 50))
        self.assertTrue(floor.is_ours(50, {7}, parent=lambda pid: 7))
        self.assertFalse(floor.is_ours(1, {1}))

    def test_parent_of_unknown_process_is_zero(self) -> None:
        self.assertEqual(floor.parent_of(2_000_000_000), 0)

    def test_dbus_answers(self) -> None:
        self.assertTrue(floor.screen_kept_awake(lambda argv: "(true,)\n"))
        self.assertFalse(floor.screen_kept_awake(lambda argv: "(false,)"))
        self.assertFalse(floor.screen_kept_awake(lambda argv: None))
        seen: list[list[str]] = []
        floor.screen_kept_awake(lambda argv: seen.append(argv) or "")
        self.assertEqual(seen[0][:3], ["gdbus", "call", "--session"])
        self.assertEqual(seen[0][-1], "8")

    def test_mic_apps_linux_falls_back_to_pw_dump(self) -> None:
        dump = json.dumps([{"type": "PipeWire:Interface:Node", "info": {"state": "running", "props": {"media.class": "Stream/Input/Audio", "node.name": "obs"}}}])

        def run(argv):
            return None if argv[0] == "pactl" else dump

        self.assertEqual(floor.mic_apps_linux(0, run, parent=lambda pid: 0), ["obs"])
        self.assertEqual(floor.mic_apps_linux(0, lambda argv: None), [])


if __name__ == "__main__":
    unittest.main()
