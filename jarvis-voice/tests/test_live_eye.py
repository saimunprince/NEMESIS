"""Freefall audit F16: the optional Live mode (jarvis_voice/live_eye.py).

Run from the repo root:
    node tools/run-py-tests.js voice -p "test_live_eye*"

Fakes only: no Gemini Live connection, no real mouse or keyboard, no screen capture, no network. The Live
session is a fake that records what would be sent; the screen tools are a fake (and once the real ScreenTools on
the screen tests' fake hands).
"""

from __future__ import annotations

import asyncio
import unittest
from types import SimpleNamespace
from unittest import mock

from jarvis_voice import hands as hands_mod
from jarvis_voice import key_gate, live_eye, local_only, taint
from jarvis_voice.live_eye import LiveEye

try:
    from pipecat.frames.frames import EndFrame, InputAudioRawFrame, OutputAudioRawFrame, TextFrame
    from pipecat.processors.frame_processor import FrameDirection
except ImportError:  # pragma: no cover
    InputAudioRawFrame = None  # type: ignore[assignment,misc]

END = object()     # the server ends one receive() turn
CLOSE = object()   # the socket closes (a receive() that yields nothing)


class FakeSession:
    def __init__(self) -> None:
        self.inbox: asyncio.Queue = asyncio.Queue()
        self.audio: list[tuple[bytes, str]] = []
        self.video: list[bytes] = []
        self.answers: list[tuple[str, str, dict]] = []

    async def send_realtime_input(self, *, audio=None, video=None) -> None:
        if audio is not None:
            self.audio.append((audio.data, audio.mime_type))
        if video is not None:
            self.video.append(video.data)

    async def send_tool_response(self, *, function_responses) -> None:
        for r in function_responses:
            self.answers.append((r.id, r.name, dict(r.response)))

    async def receive(self):
        while True:
            item = await self.inbox.get()
            if item is END or item is CLOSE:
                return
            yield item

    def push(self, *items) -> None:
        for item in items:
            self.inbox.put_nowait(item)


class FakeConnect:
    def __init__(self) -> None:
        self.sessions: list[FakeSession] = []
        self.configs: list = []
        self.models: list[str] = []

    def __call__(self, model, config):
        session = FakeSession()
        self.sessions.append(session)
        self.configs.append(config)
        self.models.append(model)
        outer = self

        class _Ctx:
            async def __aenter__(self):
                return session

            async def __aexit__(self, *exc):
                return False

        _ = outer
        return _Ctx()


class FakeTools:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.spoke: list[str] = []
        self.stopped = 0
        self.turns_ended = 0
        self.result = {"content": [{"type": "text", "text": "Clicked Save."}, {"type": "image", "data": "x"}], "is_error": False}

    async def call(self, name, args):
        self.calls.append((name, dict(args)))
        return self.result

    def user_spoke(self, text=""):
        self.spoke.append(text)

    def stop(self):
        self.stopped += 1

    def turn_ended(self, aborted):
        self.turns_ended += 1


class FakeApprovals:
    def __init__(self, answer=True) -> None:
        self.answer = answer
        self.asked: list[tuple[str, str]] = []

    async def ask(self, summary, cid="", taint=""):
        self.asked.append((summary, taint))
        return self.answer


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def shot(fp, data=b"jpeg"):
    return SimpleNamespace(data=data, mime="image/jpeg", fp=fp)


def heard(text):
    return SimpleNamespace(server_content=SimpleNamespace(input_transcription=SimpleNamespace(text=text)))


def call(name, args=None, call_id="c1"):
    return SimpleNamespace(tool_call=SimpleNamespace(function_calls=[SimpleNamespace(id=call_id, name=name, args=args or {})]))


def done():
    return SimpleNamespace(server_content=SimpleNamespace(turn_complete=True))


async def settle(times=30):
    for _ in range(times):
        await asyncio.sleep(0)


class Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        local_only.set_active(False)
        hands_mod.release_stop()
        self.connect = FakeConnect()
        self.tools = FakeTools()
        self.approvals = FakeApprovals()
        self.events: list[tuple[str, dict]] = []
        self.played: list[tuple[bytes, int]] = []
        self.clock = Clock()
        self.frames = [shot(None)]
        self.stopped_all = 0

        async def play(pcm, rate):
            self.played.append((pcm, rate))

        async def spoken_stop():
            self.stopped_all += 1

        async def never(_secs):   # the frame pump waits for ever unless a test drives send_frame itself
            await asyncio.Event().wait()

        self.eye = LiveEye(
            connect=self.connect, screen_tools=self.tools, capture=lambda: self.frames[-1], approvals=self.approvals,
            emit=lambda event, **f: self.events.append((event, f)), audio_out=play, clock=self.clock, sleep=never,
            on_spoken_stop=spoken_stop, place=lambda: key_gate.NOWHERE,
        )

    async def asyncTearDown(self) -> None:
        await self.eye.stop("test")
        local_only.set_active(False)
        hands_mod.release_stop()

    async def started(self) -> FakeSession:
        self.assertEqual(await self.eye.start(), {"ok": True, "on": True})
        await settle()
        return self.connect.sessions[-1]

    def phases(self):
        return [(f["phase"], f.get("reason")) for e, f in self.events if e == "live"]


class SettingsTests(unittest.TestCase):
    def settings(self, **over):
        base = dict(live_mode=True, local_only=False, is_cloud=False, keys=SimpleNamespace(gemini="g"), uses_screen=True)
        return SimpleNamespace(**{**base, **over})

    def test_off_by_default_in_the_engine_settings(self) -> None:
        from jarvis_voice.config import Settings

        self.assertIs(Settings().live_mode, False)
        self.assertEqual(live_eye.refusal(Settings()), live_eye.OFF)

    def test_each_reason_it_cannot_start(self) -> None:
        self.assertEqual(live_eye.refusal(self.settings()), "")
        self.assertEqual(live_eye.refusal(self.settings(live_mode=False)), live_eye.OFF)
        self.assertEqual(live_eye.refusal(self.settings(local_only=True)), live_eye.LOCAL_ONLY)
        self.assertEqual(live_eye.refusal(self.settings(is_cloud=True)), live_eye.CLOUD)
        self.assertEqual(live_eye.refusal(self.settings(keys=SimpleNamespace(gemini=" "))), live_eye.NO_KEY)
        self.assertEqual(live_eye.refusal(self.settings(uses_screen=False)), live_eye.NO_SCREEN)

    def test_people_on_refuses(self) -> None:
        from jarvis_voice import identity_gate

        with mock.patch.object(type(identity_gate.GATE), "on", new_callable=mock.PropertyMock, return_value=True):
            self.assertEqual(live_eye.refusal(self.settings()), live_eye.PEOPLE)

    def test_a_character_limited_away_from_the_screen_refuses(self) -> None:
        # Plan A4: the character's tool limit (settings.character.tools) holds in Live mode too (review finding 1).
        self.assertEqual(live_eye.refusal(self.settings(character=SimpleNamespace(tools=["none"]))), live_eye.CHARACTER)
        self.assertEqual(live_eye.refusal(self.settings(character=SimpleNamespace(tools=["web"]))), live_eye.CHARACTER)
        self.assertEqual(live_eye.refusal(self.settings(character=SimpleNamespace(tools=["screen"]))), "")
        self.assertEqual(live_eye.refusal(self.settings(character=SimpleNamespace(tools=[]))), "")

    def test_people_named_by_the_app_refuses_too(self) -> None:
        # The brain counts identity_speaker (app_memory.people_on) as People on as well (review finding 7).
        from jarvis_voice import identity_speaker

        with mock.patch.object(identity_speaker, "current", side_effect=lambda ch: object() if ch == "voice" else None):
            self.assertEqual(live_eye.refusal(self.settings()), live_eye.PEOPLE)

    def test_local_only_switched_on_in_the_engine_refuses_too(self) -> None:
        local_only.set_active(True)
        try:
            self.assertEqual(live_eye.refusal(self.settings()), live_eye.LOCAL_ONLY)
        finally:
            local_only.set_active(False)

    def test_the_app_switch_needs_true_and_this_consent_version(self) -> None:
        from jarvis_voice import config

        def payload(**extra):
            return {"mode": "custom", "brain": {"provider": "gemini", "model": "gemini-3.8-flash"}, "keys": {"gemini": "g"},
                    "character": {"name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."}, **extra}

        self.assertFalse(config.parse_app_config(payload()).live_mode)
        self.assertFalse(config.parse_app_config(payload(live_mode=True)).live_mode)
        self.assertFalse(config.parse_app_config(payload(live_mode="yes", live_consent=1)).live_mode)
        self.assertFalse(config.parse_app_config(payload(live_mode=True, live_consent=0)).live_mode)
        self.assertTrue(config.parse_app_config(payload(live_mode=True, live_consent=live_eye.CONSENT_VERSION)).live_mode)

    def test_the_tools_carry_no_positions(self) -> None:
        specs = live_eye.tool_specs()
        self.assertEqual(sorted(n for n, _d, _s in specs), sorted(live_eye.LIVE_TOOL_NAMES))
        for _name, _desc, schema in specs:
            self.assertFalse(set(schema["properties"]) & live_eye.POSITION_ARGS)
            self.assertTrue(set(schema["required"]) <= set(schema["properties"]))

    def test_session_setup(self) -> None:
        config = live_eye.live_config(prompt="p", voice="Charon", handle="h1")
        self.assertEqual(config.media_resolution.name, "MEDIA_RESOLUTION_LOW")
        self.assertEqual(config.realtime_input_config.automatic_activity_detection.silence_duration_ms, 300)
        self.assertEqual(config.session_resumption.handle, "h1")
        self.assertIsNotNone(config.context_window_compression.sliding_window)
        self.assertEqual(sorted(d.name for d in config.tools[0].function_declarations), sorted(live_eye.LIVE_TOOL_NAMES))


class ToolGateTests(Base):
    async def test_no_action_without_the_users_words_in_the_turn(self) -> None:
        session = await self.started()
        session.push(call("click_element", {"name": "Save"}))
        await settle()
        self.assertEqual(self.tools.calls, [])
        self.assertEqual(session.answers, [("c1", "click_element", {"error": live_eye.NO_REQUEST})])

    async def test_an_asked_click_goes_through_the_screen_tools_and_answers_text_only(self) -> None:
        session = await self.started()
        session.push(heard("click save"), call("click_element", {"name": "Save"}))
        await settle()
        self.assertEqual(self.tools.calls, [("click_element", {"name": "Save"})])
        self.assertEqual(self.tools.spoke, ["click save"])
        self.assertEqual(session.answers, [("c1", "click_element", {"output": "Clicked Save."})])
        # R11: a Live turn has always seen the screen video, so a click asks like typing does (never "screen alone").
        self.assertEqual(self.approvals.asked, [(
            "Jarvis read text read off the screen in this conversation and now wants to click a control on the screen: Save",
            "text_read_off_the_screen")])

    async def test_the_turn_ends_and_the_next_call_needs_new_words(self) -> None:
        session = await self.started()
        session.push(heard("scroll down"), done(), call("scroll", {"scroll_direction": "down"}, "c2"))
        await settle()
        self.assertEqual(self.tools.calls, [])
        self.assertEqual(self.tools.turns_ended, 1)
        self.assertEqual(session.answers[-1][2], {"error": live_eye.NO_REQUEST})

    async def test_positions_are_refused(self) -> None:
        session = await self.started()
        session.push(heard("click there"), call("click_element", {"name": "Save", "coordinate": [10, 10]}))
        await settle()
        self.assertEqual(self.tools.calls, [])
        self.assertEqual(session.answers[-1][2], {"error": live_eye.NO_POSITIONS})

    async def test_unknown_tools_are_refused(self) -> None:
        session = await self.started()
        session.push(heard("look"), call("left_click", {"coordinate": [1, 1]}))
        await settle()
        self.assertEqual(self.tools.calls, [])
        self.assertEqual(session.answers[-1][2], {"error": live_eye.UNKNOWN_TOOL})

    async def test_typing_always_asks_because_the_screen_video_taints_the_turn(self) -> None:
        session = await self.started()
        self.approvals.answer = False
        session.push(heard("type hello"), call("type", {"text": "hello"}))
        await settle()
        self.assertEqual(self.tools.calls, [])
        self.assertEqual(session.answers[-1][2], {"error": taint.REFUSED})
        self.assertEqual(len(self.approvals.asked), 1)
        summary, label = self.approvals.asked[0]
        self.assertIn("type on the screen: hello", summary)
        self.assertIn(taint.SCREEN_TEXT, summary)
        self.assertEqual(label, taint.audit_label([taint.SCREEN_TEXT]))

    async def test_typing_runs_after_the_user_says_yes(self) -> None:
        session = await self.started()
        session.push(heard("type hello"), call("type", {"text": "hello"}))
        await settle()
        self.assertEqual(self.tools.calls, [("type", {"text": "hello"})])
        self.assertIn("output", session.answers[-1][2])

    async def test_a_closing_key_asks_the_f4_question_first(self) -> None:
        session = await self.started()
        self.approvals.answer = False
        session.push(heard("close it"), call("key", {"text": "alt+F4"}))
        await settle()
        self.assertEqual(self.tools.calls, [])
        self.assertEqual(session.answers[-1][2], {"error": key_gate.DECLINED})
        self.assertEqual(len(self.approvals.asked), 1)

    async def test_safety_deny_list_is_consulted(self) -> None:
        session = await self.started()
        deny = SimpleNamespace(action="deny", reason="that text is on the never-type list")
        with mock.patch("jarvis_voice.safety.review_tool", return_value=deny) as review:
            session.push(heard("type it"), call("type", {"text": "x"}))
            await settle()
        review.assert_called_with("mcp__computer__type", {"text": "x"})
        self.assertEqual(self.tools.calls, [])
        self.assertEqual(session.answers[-1][2], {"error": "REFUSED: that text is on the never-type list"})

    async def test_people_switched_on_while_it_runs_stops_it(self) -> None:
        from jarvis_voice import identity_gate

        session = await self.started()
        with mock.patch.object(type(identity_gate.GATE), "on", new_callable=mock.PropertyMock, return_value=True):
            session.push(heard("click save"), call("click_element", {"name": "Save"}))
            await settle()
        self.assertEqual(self.tools.calls, [])
        self.assertFalse(self.eye.active)
        self.assertIn(("off", live_eye.PEOPLE), self.phases())

    async def test_the_emergency_latch_refuses(self) -> None:
        session = await self.started()
        hands_mod.latch_stop()
        session.push(heard("click save"), call("click_element", {"name": "Save"}))
        await settle()
        self.assertEqual(self.tools.calls, [])
        self.assertEqual(session.answers[-1][2], {"error": live_eye.STOPPED})

    async def test_a_call_delivered_again_runs_once_and_is_answered_again(self) -> None:
        session = await self.started()
        session.push(heard("click save"), call("click_element", {"name": "Save"}))
        await settle()
        session.push(call("click_element", {"name": "Save"}))
        await settle()
        self.assertEqual(len(self.tools.calls), 1)
        self.assertEqual(len(session.answers), 2)
        self.assertEqual(self.eye.stats["repeated"], 1)

    async def test_a_failed_tool_is_an_error_for_the_model(self) -> None:
        session = await self.started()
        self.tools.result = {"content": [{"type": "text", "text": "NOT DONE: no such control"}], "is_error": True}
        session.push(heard("click save"), call("click_element", {"name": "Save"}))
        await settle()
        self.assertEqual(session.answers[-1][2], {"error": "NOT DONE: no such control"})


class FrameTests(Base):
    async def test_the_first_look_is_sent_at_once(self) -> None:
        session = await self.started()
        self.assertEqual(session.video, [b"jpeg"])
        self.assertEqual(self.eye.stats["frames_sent"], 1)

    async def test_first_frame_is_sent_and_an_unchanged_screen_is_not(self) -> None:
        session = await self.started()
        session.video.clear()
        self.eye.stats["frames_skipped"] = 0
        fp = object()
        self.frames = [shot(fp)]
        with mock.patch.object(live_eye, "_same_screen", side_effect=lambda a, b: a is b):
            self.assertTrue(await self.eye.send_frame(session))
            self.clock.now += live_eye.FRAME_GAP_SECS
            self.assertFalse(await self.eye.send_frame(session))
            self.clock.now += live_eye.KEEPALIVE_SECS
            self.assertTrue(await self.eye.send_frame(session))   # the keepalive
            self.frames = [shot(object(), b"new")]
            self.clock.now += live_eye.FRAME_GAP_SECS
            self.assertTrue(await self.eye.send_frame(session))
        self.assertEqual(session.video, [b"jpeg", b"jpeg", b"new"])
        self.assertEqual(self.eye.stats["frames_skipped"], 1)

    async def test_the_next_look_is_one_gap_later(self) -> None:
        session = await self.started()
        await self.eye.send_frame(session)
        self.assertEqual(self.eye._next_look, self.clock.now + live_eye.FRAME_GAP_SECS)  # noqa: SLF001
        self.assertEqual(live_eye.FRAME_GAP_SECS, 2.0)

    async def test_a_frame_that_cannot_be_covered_is_not_sent(self) -> None:
        session = await self.started()
        session.video.clear()

        def broken():
            raise OSError("private windows could not be read")

        self.eye._capture = broken  # noqa: SLF001
        self.assertFalse(await self.eye.send_frame(session))
        self.assertEqual(session.video, [])
        self.assertEqual(self.eye.stats["frames_failed"], 1)

    async def test_real_fingerprints_tell_a_still_screen(self) -> None:
        from PIL import Image

        from jarvis_voice import action_checks

        a = action_checks.fingerprint(Image.new("RGB", (320, 180), (20, 20, 20)), (0, 0, 320, 180))
        b = action_checks.fingerprint(Image.new("RGB", (320, 180), (20, 20, 20)), (0, 0, 320, 180))
        c = action_checks.fingerprint(Image.new("RGB", (320, 180), (240, 240, 240)), (0, 0, 320, 180))
        self.assertTrue(live_eye._same_screen(a, b))  # noqa: SLF001
        self.assertFalse(live_eye._same_screen(a, c))  # noqa: SLF001
        self.assertFalse(live_eye._same_screen(None, a))  # noqa: SLF001


class LifeTests(Base):
    async def test_sign_on_then_off(self) -> None:
        await self.started()
        await self.eye.stop("user")
        self.assertEqual(self.phases(), [("on", None), ("off", "user")])
        self.assertFalse(self.eye.active)
        # Nothing of Live's own was running: the shared hands are not cancelled (review of 27ebe46, finding 5),
        # and the tools' turn ends (finding 3).
        self.assertEqual(self.tools.stopped, 0)
        self.assertEqual(self.tools.turns_ended, 1)

    async def test_local_only_refuses_the_start(self) -> None:
        local_only.set_active(True)
        self.assertEqual(await self.eye.start(), {"ok": False, "on": False, "code": live_eye.LOCAL_ONLY})
        self.assertEqual(self.connect.sessions, [])
        self.assertEqual(self.phases(), [])

    async def test_local_only_switched_on_while_it_runs_stops_it_at_the_next_frame(self) -> None:
        self.eye._sleep = lambda _s: asyncio.sleep(0)  # noqa: SLF001 — the pump runs freely here
        await self.started()
        local_only.set_active(True)
        self.clock.now += live_eye.FRAME_GAP_SECS   # the next look is due
        await settle(60)
        self.assertFalse(self.eye.active)
        self.assertIn(("off", live_eye.LOCAL_ONLY), self.phases())

    async def test_a_spoken_stop_stops_everything(self) -> None:
        session = await self.started()
        session.push(heard("stop"))
        await settle()
        self.assertEqual(self.stopped_all, 1)
        self.assertFalse(self.eye.active)
        self.assertIn(("off", "voice"), self.phases())

    async def test_mic_audio_goes_to_the_session_and_the_model_voice_to_the_speaker(self) -> None:
        session = await self.started()
        self.eye.feed_audio(b"\x01\x02", 16000)
        await settle()
        self.assertEqual(session.audio, [(b"\x01\x02", "audio/pcm;rate=16000")])
        blob = SimpleNamespace(data=b"\x03\x04", mime_type="audio/pcm;rate=24000")
        session.push(SimpleNamespace(server_content=SimpleNamespace(model_turn=SimpleNamespace(parts=[SimpleNamespace(inline_data=blob)]))))
        await settle()
        self.assertEqual(self.played, [(b"\x03\x04", 24000)])

    async def test_a_full_mic_queue_drops_the_oldest_and_counts_it(self) -> None:
        self.eye.active = True   # no session: nothing drains the queue
        for i in range(live_eye.AUDIO_QUEUE + 3):
            self.eye.feed_audio(bytes([i % 256, 0]), 16000)
        self.assertEqual(self.eye.stats["audio_dropped"], 3)
        self.assertEqual(len(self.eye._audio), live_eye.AUDIO_QUEUE)  # noqa: SLF001
        self.eye.active = False

    async def test_reconnects_with_the_resumption_handle_then_gives_up(self) -> None:
        self.eye._sleep = lambda _s: asyncio.sleep(0)  # noqa: SLF001
        self.frames = [shot(None)]
        self.eye._capture = lambda: (_ for _ in ()).throw(OSError("no screen in tests"))  # noqa: SLF001
        session = await self.started()
        update = SimpleNamespace(session_resumption_update=SimpleNamespace(resumable=True, new_handle="h-1"))
        session.push(update, END, CLOSE)
        await settle(40)
        self.assertGreaterEqual(len(self.connect.sessions), 2)
        self.assertEqual(self.connect.configs[1].session_resumption.handle, "h-1")
        for _ in range(live_eye.MAX_RECONNECTS + 2):
            if not self.eye.active:
                break
            self.connect.sessions[-1].push(CLOSE)
            await settle(40)
        self.assertFalse(self.eye.active)
        self.assertIn(("off", "closed"), self.phases())

    async def test_interrupted_cancels_a_running_action(self) -> None:
        session = await self.started()
        gate = asyncio.Event()

        async def slow(name, args):
            await gate.wait()
            return {"content": [], "is_error": False}

        self.tools.call = slow
        session.push(heard("click save"), call("click_element", {"name": "Save"}))
        await settle()
        session.push(SimpleNamespace(server_content=SimpleNamespace(interrupted=True)))
        await settle()
        self.assertEqual(session.answers[-1][2], {"error": live_eye.STOPPED})

    async def test_stop_current_and_the_stop_paths(self) -> None:
        await self.started()
        live_eye._current = self.eye  # noqa: SLF001
        try:
            from jarvis_voice import pipeline

            with mock.patch.object(pipeline, "active_sessions", return_value=[]):
                self.assertTrue(await pipeline.interrupt_work())   # Stop, Face Lock, sign-out and the emergency stop
            self.assertFalse(self.eye.active)
            self.assertFalse(await live_eye.stop_current("again"))
        finally:
            live_eye._current = None  # noqa: SLF001


class ReviewFixTests(Base):
    """The F16 review's findings (fakes only), each failing before its fix."""

    def real_user_spoke(self) -> None:
        # The real ScreenTools.user_spoke (screen.py) ends the emergency latch.
        orig = self.tools.user_spoke

        def spoke(text=""):
            orig(text)
            hands_mod.release_stop()

        self.tools.user_spoke = spoke

    async def test_the_characters_tool_limit_refuses_each_call(self) -> None:
        session = await self.started()
        self.eye._persona_tools = ["web"]  # noqa: SLF001
        session.push(heard("click save"), call("click_element", {"name": "Save"}))
        await settle()
        self.assertEqual(self.tools.calls, [])
        self.assertIn("NOT ALLOWED", session.answers[-1][2]["error"])
        self.eye._persona_tools = ["screen"]  # noqa: SLF001
        session.push(call("click_element", {"name": "Save"}, call_id="c2"))
        await settle()
        self.assertEqual(self.tools.calls, [("click_element", {"name": "Save"})])

    async def test_a_spoken_stop_keeps_the_emergency_latch_and_nothing_after_it_runs(self) -> None:
        self.real_user_spoke()
        session = await self.started()

        async def spoken():
            hands_mod.latch_stop()   # what stop_all.stop_all('voice') does first

        self.eye._on_spoken_stop = spoken  # noqa: SLF001
        session.push(heard("stop"))
        await settle()
        self.assertFalse(self.eye.active)
        session.push(heard(" now please"))
        blob = SimpleNamespace(data=b"\x09", mime_type="audio/pcm;rate=24000")
        session.push(SimpleNamespace(server_content=SimpleNamespace(model_turn=SimpleNamespace(parts=[SimpleNamespace(inline_data=blob)]))))
        await settle()
        self.assertTrue(hands_mod.stop_latched())
        self.assertEqual(self.played, [])
        self.assertEqual(self.eye._runner, None)  # noqa: SLF001

    async def test_the_real_emergency_stop_is_not_undone_by_a_queued_transcription(self) -> None:
        from jarvis_voice import pipeline, stop_all

        self.real_user_spoke()
        session = await self.started()
        live_eye._current = self.eye  # noqa: SLF001
        try:
            session.push(heard("hello"))   # queued, not yet read
            with mock.patch.object(pipeline, "active_sessions", return_value=[]):
                await stop_all.stop_all("app")
            await settle()
            self.assertFalse(self.eye.active)
            self.assertTrue(hands_mod.stop_latched())
        finally:
            live_eye._current = None  # noqa: SLF001

    async def test_the_users_turn_tells_the_screen_tools_once_not_per_fragment(self) -> None:
        session = await self.started()
        session.push(heard("click"), heard(" the save"), heard(" button"))
        await settle()
        self.assertEqual(self.tools.spoke, ["click"])
        session.push(done(), heard("now close it"))
        await settle()
        self.assertEqual(self.tools.spoke, ["click", "now close it"])

    async def test_a_stop_split_over_fragments_is_heard(self) -> None:
        session = await self.started()
        session.push(heard("st"), heard("op"))
        await settle()
        self.assertEqual(self.stopped_all, 1)
        self.assertFalse(self.eye.active)

    async def test_a_stop_said_after_other_words_in_the_turn_is_heard(self) -> None:
        session = await self.started()
        session.push(heard("click save"), done(), heard("stop"))
        await settle()
        self.assertFalse(self.eye.active)

    async def test_barge_in_stops_the_action_already_running_on_the_hands(self) -> None:
        session = await self.started()
        gate = asyncio.Event()

        async def slow(name, args):
            await gate.wait()
            return {"content": [], "is_error": False}

        self.tools.call = slow
        session.push(heard("type hello"), call("click_element", {"name": "Save"}))
        await settle()
        before = self.tools.stopped
        session.push(SimpleNamespace(server_content=SimpleNamespace(interrupted=True)))
        await settle()
        self.assertEqual(self.tools.stopped, before + 1)
        self.assertEqual(session.answers[-1][2], {"error": live_eye.STOPPED})

    async def test_barge_in_with_nothing_running_does_not_stop_the_hands(self) -> None:
        session = await self.started()
        session.push(SimpleNamespace(server_content=SimpleNamespace(interrupted=True)))
        await settle()
        self.assertEqual(self.tools.stopped, 0)

    async def test_people_named_by_the_app_while_it_runs_stops_it(self) -> None:
        from jarvis_voice import identity_speaker

        session = await self.started()
        with mock.patch.object(identity_speaker, "current", side_effect=lambda ch: object()):
            session.push(heard("click save"), call("click_element", {"name": "Save"}))
            await settle()
        self.assertEqual(self.tools.calls, [])
        self.assertFalse(self.eye.active)



class Review27ebe46Tests(Base):
    """The read-only review of 27ebe46 (Live mode): each finding's fix, fakes only."""

    async def test_settings_with_local_only_stop_the_running_session(self) -> None:
        await self.started()
        live_eye._current = self.eye  # noqa: SLF001
        try:
            settings = SimpleNamespace(live_mode=True, local_only=True, is_cloud=False, keys=SimpleNamespace(gemini="g"), uses_screen=True)
            live_eye.settings_changed(settings)
            await settle()
            self.assertFalse(self.eye.active)
            self.assertEqual(self.phases()[-1], ("off", "settings"))
        finally:
            live_eye._current = None  # noqa: SLF001

    async def test_a_refused_config_with_local_only_on_still_stops_it(self) -> None:
        await self.started()
        live_eye._current = self.eye  # noqa: SLF001
        try:
            live_eye.config_refused()   # Local-only off: nothing happens
            await settle()
            self.assertTrue(self.eye.active)
            local_only.set_active(True)   # what parse_app_config does before it refuses the rest
            live_eye.config_refused()
            await settle()
            self.assertFalse(self.eye.active)
            self.assertEqual(self.phases()[-1], ("off", live_eye.LOCAL_ONLY))
        finally:
            live_eye._current = None  # noqa: SLF001

    async def test_no_microphone_goes_out_once_local_only_is_on(self) -> None:
        session = await self.started()
        local_only.set_active(True)
        self.eye.feed_audio(b"\x01\x02", 16000)
        await settle()
        self.assertEqual(session.audio, [])
        self.assertFalse(self.eye.active)

    async def test_a_denied_command_split_over_two_type_calls_meets_the_hard_deny(self) -> None:
        from jarvis_voice import safety

        first, second = "format", " c:"   # test_sa_fixes.test_sa03_command_split_over_calls_is_denied
        self.eye.active = True
        self.assertNotEqual(safety.review_tool(live_eye.SCREEN_PREFIX + "type", {"text": first + second}).action, "allow")
        self.assertEqual(safety.review_tool(live_eye.SCREEN_PREFIX + "type", {"text": second}).action, "allow")
        self.assertEqual(await self.eye.gate("type", {"text": first}, user_turn=True), "")
        refused = await self.eye.gate("type", {"text": second}, user_turn=True)
        self.assertTrue(refused.startswith("REFUSED"), refused)
        # Enter starts a new line; so does the end of the turn.
        self.eye._typed_line = "x"  # noqa: SLF001
        await self.eye.gate("key", {"text": "Return"}, user_turn=True)
        self.assertEqual(self.eye._typed_line, "")  # noqa: SLF001
        self.eye.active = False

    async def test_stop_ends_the_tools_turn_so_input_watch_is_disarmed(self) -> None:
        await self.started()
        await self.eye.stop("user")
        self.assertEqual(self.tools.turns_ended, 1)

    async def test_stop_with_a_live_action_running_still_stops_it(self) -> None:
        session = await self.started()
        gate = asyncio.Event()

        async def slow(name, args):
            await gate.wait()
            return {"content": [], "is_error": False}

        self.tools.call = slow
        session.push(heard("click save"), call("click_element", {"name": "Save"}))
        await settle()
        await self.eye.stop("user")
        self.assertEqual(self.tools.stopped, 1)

    async def test_starting_live_does_not_end_the_emergency_latch(self) -> None:
        hands_mod.latch_stop()
        await self.started()
        self.assertTrue(hands_mod.stop_latched())

    async def test_an_old_latch_ends_with_the_users_first_words_in_live(self) -> None:
        ReviewFixTests.real_user_spoke(self)  # type: ignore[arg-type]
        hands_mod.latch_stop()
        session = await self.started()
        session.push(call("click_element", {"name": "Save"}, call_id="c0"))
        await settle()
        self.assertTrue(hands_mod.stop_latched())   # no words yet: nothing ends it
        session.push(heard("click save"))
        await settle()
        self.assertFalse(hands_mod.stop_latched())

    async def test_a_latch_set_while_live_runs_is_not_ended_by_its_words(self) -> None:
        ReviewFixTests.real_user_spoke(self)  # type: ignore[arg-type]
        session = await self.started()
        hands_mod.latch_stop()
        session.push(heard("hello"))
        await settle()
        self.assertTrue(hands_mod.stop_latched())


class RealScreenToolsTests(unittest.IsolatedAsyncioTestCase):
    """The same gate in front of the real ScreenTools, on the screen tests' fake hands (no real input)."""

    async def test_approved_typing_reaches_the_fake_hands_and_declined_does_not(self) -> None:
        from tests.test_screen_speed import make

        local_only.set_active(False)
        hands_mod.release_stop()
        hands, tools, _events, _turn = make()
        tools.bind(None)
        approvals = FakeApprovals(answer=False)
        eye = LiveEye(connect=FakeConnect(), screen_tools=tools, capture=lambda: None, approvals=approvals,
                      emit=lambda *a, **k: None, place=lambda: key_gate.NOWHERE)
        eye.active = True
        refused = await eye.gate("type", {"text": "hello"}, user_turn=True)
        self.assertEqual(refused, taint.REFUSED)
        approvals.answer = True
        self.assertEqual(await eye.gate("type", {"text": "hello"}, user_turn=True), "")
        result = await tools.call("type", {"text": "hello"})
        self.assertFalse(result["is_error"], result)
        self.assertTrue(any(c[0] == "type" for c in hands.calls))
        eye.active = False


@unittest.skipIf(InputAudioRawFrame is None, "pipecat is not installed")
class GateTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.gate = live_eye.build_gate(sample_rate=16000)
        self.pushed: list = []

        async def push(frame, direction=FrameDirection.DOWNSTREAM):
            self.pushed.append(frame)

        self.gate.push_frame = push  # type: ignore[method-assign]
        self.base = mock.patch("pipecat.processors.frame_processor.FrameProcessor.process_frame", new=mock.AsyncMock())
        self.base.start()

    async def asyncTearDown(self) -> None:
        self.base.stop()

    async def test_passes_everything_while_off(self) -> None:
        frame = InputAudioRawFrame(b"\1\1", 16000, 1)
        await self.gate.process_frame(frame, FrameDirection.DOWNSTREAM)
        self.assertEqual(self.pushed, [frame])

    async def test_while_on_the_mic_goes_only_to_live_and_the_voice_goes_down(self) -> None:
        fed: list = []
        eye = SimpleNamespace(active=True, feed_audio=lambda pcm, rate: fed.append((pcm, rate)), stop=mock.AsyncMock())
        await self.gate.attach(eye)
        settle_frames = len(self.pushed)
        self.assertEqual(settle_frames, 50)   # a second of silence first (20 ms chunks)
        await self.gate.process_frame(InputAudioRawFrame(b"\1\1", 16000, 1), FrameDirection.DOWNSTREAM)
        other = TextFrame("x")
        await self.gate.process_frame(other, FrameDirection.DOWNSTREAM)
        self.assertEqual(fed, [(b"\1\1", 16000)])
        self.assertEqual(self.pushed[settle_frames:], [other])
        await self.gate.play(b"\5\5", 24000)
        self.assertIsInstance(self.pushed[-1], OutputAudioRawFrame)
        await self.gate.process_frame(EndFrame(), FrameDirection.DOWNSTREAM)
        eye.stop.assert_awaited_with("ended")

    async def test_the_model_voice_is_not_played_once_live_has_stopped(self) -> None:
        eye = SimpleNamespace(active=True, feed_audio=lambda pcm, rate: None, stop=mock.AsyncMock())
        await self.gate.attach(eye)
        eye.active = False
        count = len(self.pushed)
        await self.gate.play(b"\5\5", 24000)
        self.assertEqual(len(self.pushed), count)


if __name__ == "__main__":
    unittest.main()
