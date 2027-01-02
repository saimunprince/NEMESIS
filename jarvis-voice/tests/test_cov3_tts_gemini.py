"""tts_gemini: the speakers (key lanes, Live, Expressive) and the TTS service — fake Google clients, no sound."""

import asyncio
import time
import unittest
from types import SimpleNamespace
from unittest import mock

try:
    from jarvis_voice import tts_gemini as tg
except ImportError as error:  # pragma: no cover
    tg = None
    _MISSING = str(error)


class GoogleError(Exception):
    def __init__(self, message, code=None):
        super().__init__(message)
        self.code = code


RATE_ERR = "429 RESOURCE_EXHAUSTED. Quota exceeded, limit: 10. Please retry in 0.01s."
DAILY_ERR = "429 RESOURCE_EXHAUSTED. Quota exceeded for metric generate_requests_per_model_per_day, limit: 100."
AUTH_ERR = "API key not valid. Please pass a valid API key."


def _chunk(*datas):
    parts = [SimpleNamespace(inline_data=SimpleNamespace(data=data) if data is not None else None) for data in datas]
    return SimpleNamespace(candidates=[SimpleNamespace(content=SimpleNamespace(parts=parts))])


class FakeModels:
    def __init__(self, script):
        self.script = list(script)
        self.requests = []
        self.get_error = None

    async def generate_content_stream(self, **request):
        self.requests.append(request)
        step = self.script.pop(0)
        if isinstance(step, BaseException):
            raise step

        async def stream():
            for item in step:
                if isinstance(item, BaseException):
                    raise item
                yield item

        return stream()

    async def get(self, model):
        if self.get_error:
            raise self.get_error
        return SimpleNamespace(name=model)


def _client(script=(), close_error=None):
    return SimpleNamespace(aio=SimpleNamespace(models=FakeModels(script), aclose=mock.AsyncMock(side_effect=close_error)))


class _Skip(unittest.TestCase):
    def setUp(self):
        if tg is None:  # pragma: no cover
            self.skipTest(f"pipecat missing: {_MISSING}")
        patcher = mock.patch.dict(tg._budgets, clear=True)
        patcher.start()
        self.addCleanup(patcher.stop)


class Helpers(_Skip):
    def test_tts_request(self):
        request = tg.tts_request(model="m", voice="Kore", text="hi", style="calm")
        self.assertEqual(request["model"], "m")
        self.assertEqual(request["contents"][0]["parts"][0], {"text": "hi", "speech_metadata": {"style": "calm"}})
        self.assertNotIn("speech_metadata", tg.tts_request(model="m", voice="v", text="x")["contents"][0]["parts"][0])

    def test_audio_from_chunk(self):
        self.assertEqual(list(tg.audio_from_chunk(_chunk(b"a", None, b"", b"b"))), [b"a", b"b"])
        self.assertEqual(list(tg.audio_from_chunk(SimpleNamespace(candidates=[]))), [])
        self.assertEqual(list(tg.audio_from_chunk(SimpleNamespace(candidates=[SimpleNamespace(content=None)]))), [])

    def test_classify_and_retry(self):
        self.assertEqual(tg.classify_google_error(GoogleError("x", code=429)), "rate")
        self.assertEqual(tg.classify_google_error(GoogleError(DAILY_ERR)), "daily")
        self.assertEqual(tg.classify_google_error(GoogleError("denied", code=403)), "auth")
        self.assertEqual(tg.classify_google_error(GoogleError("boom", code=True)), "other")
        self.assertAlmostEqual(tg.retry_secs(GoogleError("Please retry in 1h2m3.5s.")), 3600 + 120 + 3.5 + 0.5)
        self.assertAlmostEqual(tg.retry_secs(GoogleError("'retryDelay': '7s'")), 7.5)
        self.assertIsNone(tg.retry_secs(GoogleError("nothing")))

    def test_budget_learns_and_forgets_the_limit(self):
        budget = tg.Budget()
        now = 1000.0
        for i in range(3):
            budget.started.append(now + i)
        budget.hit_limit(GoogleError("429 no limit given"), now + 3, daily=False)
        self.assertEqual(budget.limit, 2)
        # Blocked for the default 15 s, but three starts already fill a window of two: wait for the oldest to expire.
        self.assertAlmostEqual(budget.blocked_until, now + 3 + tg.DEFAULT_RETRY_SECS)
        self.assertAlmostEqual(budget.wait_secs(now + 3), tg.RATE_WINDOW_SECS - 3)
        # After the window the starts expire; after LIMIT_MEMORY_SECS the limit is forgotten.
        self.assertEqual(budget.wait_secs(now + 3 + tg.LIMIT_MEMORY_SECS), 0.0)
        self.assertIsNone(budget.limit)

    def test_budget_stated_limit_of_zero_still_answers(self):
        budget = tg.Budget()
        budget.started.append(1000.0)
        budget.hit_limit(GoogleError("429 quota exceeded, limit: 0. Please retry in 12s."), 1001.0, daily=False)
        for later in (1002.0, 1070.0, 1200.0):
            self.assertGreaterEqual(budget.wait_secs(later), 0.0, later)
        self.assertEqual(budget.wait_secs(1070.0), 0.0)

    def test_budget_full_window_waits(self):
        budget = tg.Budget(limit=2, limit_at=1000.0)
        budget.started.extend([1000.0, 1010.0])
        self.assertAlmostEqual(budget.wait_secs(1020.0), 40.0)

    def test_budget_daily(self):
        budget = tg.Budget()
        budget.hit_limit(GoogleError(DAILY_ERR), 0.0, daily=True)
        self.assertEqual(budget.daily_limit, 100)
        self.assertEqual(budget.blocked_until, tg.DAILY_QUOTA_BLOCK_SECS)

    def test_speech_client_has_timeout(self):
        with mock.patch.object(tg.genai, "Client") as client:
            tg.speech_client("test-key", 2.5)
        self.assertEqual(client.call_args.kwargs["http_options"].timeout, 2500)


class Lanes(_Skip, unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        _Skip.setUp(self)

    def lanes(self, scripts, models=("tts-model",), keys=None):
        clients = {}

        def make(key):
            clients[key] = _client(scripts.get(key, []))
            return clients[key]

        lanes = tg.SpeechLanes(keys=keys or [("key", "k1"), ("backup", "k2")], models=list(models), make_client=make)
        return lanes, clients

    async def say(self, lanes, max_wait=0.5):
        return b"".join([audio async for audio in lanes.synthesize(lambda model: {"model": model}, max_wait)])

    def test_duplicate_backup_and_no_keys(self):
        lanes, clients = self.lanes({}, keys=[("key", "same"), ("backup", "same")], models=["a", "b", ""])
        self.assertEqual(len(clients), 1)
        self.assertEqual([lane.name for lane in lanes._lanes], ["key", "key/alt"])
        with self.assertRaises(tg.SpeechUnavailable) as caught:
            tg.SpeechLanes(keys=[("key", "")], models=["m"], make_client=_client)
        self.assertEqual(caught.exception.code, "gemini_key_missing")

    async def test_primary_speaks(self):
        lanes, clients = self.lanes({"k1": [[_chunk(b"ab"), _chunk(b"cd")]]})
        self.assertEqual(await self.say(lanes), b"abcd")
        self.assertEqual(clients["k1"].aio.models.requests, [{"model": "tts-model"}])
        self.assertEqual(lanes.blocked_secs(), 0.0)

    async def test_rate_limit_moves_to_backup_and_is_remembered(self):
        lanes, clients = self.lanes({"k1": [GoogleError(RATE_ERR, code=429)], "k2": [[_chunk(b"zz")]]})
        self.assertEqual(await self.say(lanes), b"zz")
        self.assertEqual(lanes.primary.budget.limit, 10)
        self.assertGreater(lanes.primary.budget.blocked_until, 0)

    async def test_auth_failure_on_all_keys(self):
        lanes, _ = self.lanes({"k1": [GoogleError(AUTH_ERR)], "k2": [GoogleError(AUTH_ERR, code=401)]})
        with self.assertRaises(tg.SpeechUnavailable) as caught:
            await self.say(lanes)
        self.assertEqual(caught.exception.code, "gemini_key_invalid")
        self.assertEqual(lanes.blocked_secs(), 0.0)  # every key dead: nothing to wait for

    async def test_silent_and_other_failures_give_voice_failed(self):
        lanes, _ = self.lanes({"k1": [[_chunk(None)]], "k2": [GoogleError("500 internal")]})
        with self.assertRaises(tg.SpeechUnavailable) as caught:
            await self.say(lanes)
        self.assertEqual(caught.exception.code, "gemini_voice_failed")

    async def test_error_after_audio_started_is_raised_as_is(self):
        lanes, _ = self.lanes({"k1": [[_chunk(b"a"), GoogleError("stream broke")]]})
        with self.assertRaises(GoogleError):
            await self.say(lanes)

    async def test_all_lanes_limited_gives_rate_message_with_wait(self):
        lanes, _ = self.lanes({}, keys=[("key", "k1")])
        budget = lanes.primary.budget
        budget.limit, budget.limit_at = 1, time.monotonic()
        budget.started.append(time.monotonic())
        with self.assertRaises(tg.SpeechUnavailable) as caught:
            await self.say(lanes, max_wait=0.1)
        self.assertEqual(caught.exception.code, "gemini_rate_limit")
        self.assertIn("(1 requests per minute)", str(caught.exception))
        self.assertIn("opens again in", str(caught.exception))
        self.assertGreater(lanes.blocked_secs(), 50)

    async def test_daily_limit_message(self):
        lanes, _ = self.lanes({"k1": [GoogleError(DAILY_ERR)]}, keys=[("key", "k1")])
        with self.assertRaises(tg.SpeechUnavailable) as caught:
            await self.say(lanes)
        self.assertEqual(caught.exception.code, "gemini_daily_quota")
        self.assertIn("(100 requests per day)", str(caught.exception))

    async def test_short_wait_then_speaks(self):
        lanes, _ = self.lanes({"k1": [[_chunk(b"ok")]]}, keys=[("key", "k1")])
        lanes.primary.budget.blocked_until = time.monotonic() + 0.02
        self.assertEqual(await self.say(lanes, max_wait=1.0), b"ok")

    async def test_check_key(self):
        lanes, clients = self.lanes({})
        await lanes.check_key()  # fine
        clients["k1"].aio.models.get_error = GoogleError("timeout")
        await lanes.check_key()  # not auth: ignored
        clients["k1"].aio.models.get_error = GoogleError(AUTH_ERR)
        await lanes.check_key()  # backup still alive
        self.assertIn("key", lanes._dead)
        lanes._dead["backup"] = "x"
        with self.assertRaises(tg.SpeechUnavailable):
            await lanes.check_key()

    async def test_close_swallows_errors(self):
        lanes = tg.SpeechLanes(keys=[("key", "k1")], models=["m"], make_client=lambda key: _client(close_error=RuntimeError("closed")))
        await lanes.close()

    async def test_key_speech_wraps_lanes(self):
        lanes, clients = self.lanes({"k1": [[_chunk(b"hi")]]})
        speech = tg.KeySpeech(lanes=lanes, voice="Kore")
        await speech.check()
        self.assertIsNone(await speech.new_reply())
        self.assertEqual(speech.blocked_secs(), 0.0)
        self.assertEqual(b"".join([a async for a in speech.speak("hello", "calm")]), b"hi")
        request = clients["k1"].aio.models.requests[0]
        self.assertEqual(request["contents"][0]["parts"][0]["speech_metadata"], {"style": "calm"})
        await speech.close()


# ── Live ──


class LiveSession:
    def __init__(self, replies):
        self.replies = list(replies)  # per line: list of messages, or an exception on send
        self.sent = []

    async def send_client_content(self, turns, turn_complete):
        reply = self.replies[0] if self.replies else []
        if isinstance(reply, BaseException):
            self.replies.pop(0)
            raise reply
        self.sent.append(turns.parts[0].text)

    async def receive(self):
        messages = self.replies.pop(0) if self.replies else []
        for message in messages:
            if isinstance(message, BaseException):
                raise message
            yield message


def _audio(data):
    return SimpleNamespace(data=data, server_content=None)


def _done():
    return SimpleNamespace(data=None, server_content=SimpleNamespace(turn_complete=True))


class LiveContext:
    def __init__(self, session, fail=None):
        self.session = session
        self.fail = fail
        self.exited = False

    async def __aenter__(self):
        if self.fail:
            raise self.fail
        return self.session

    async def __aexit__(self, *exc):
        self.exited = True
        if self.session == "bad-exit":
            raise RuntimeError("exit failed")


class LiveGoogle:
    def __init__(self, sessions):
        self.sessions = list(sessions)
        self.contexts = []

    def client(self, key, timeout=None):
        google = self

        def connect(model, config):
            item = google.sessions.pop(0)
            context = LiveContext(None, fail=item) if isinstance(item, BaseException) else LiveContext(item)
            google.contexts.append(context)
            return context

        return SimpleNamespace(key=key, aio=SimpleNamespace(live=SimpleNamespace(connect=connect), aclose=mock.AsyncMock()))


class Live(_Skip, unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        _Skip.setUp(self)

    def make(self, sessions, keys=None, **kwargs):
        self.google = LiveGoogle(sessions)
        patcher = mock.patch.object(tg, "speech_client", self.google.client)
        patcher.start()
        self.addCleanup(patcher.stop)
        return tg.LiveSpeech(api_key="k1", model="live-model", voice="Aoede", keys=keys, **kwargs)

    async def say(self, speech, text="Five.", style="calm"):
        return b"".join([audio async for audio in speech.speak(text, style)])

    async def asyncTearDown(self):
        speech = getattr(self, "speech", None)
        if speech is not None:
            await speech.close()

    async def test_speaks_a_line_and_closes_when_idle(self):
        session = LiveSession([[_audio(b"a"), _audio(b"b"), _done()]])
        self.speech = speech = self.make([session], idle_close_secs=0.0)
        await speech.check()
        self.assertEqual(await self.say(speech), b"ab")
        self.assertEqual(session.sent, [tg.live_line("Five.", "calm")])
        await speech._idling
        self.assertIsNone(speech._session)  # nothing is held open for the next reply
        self.assertEqual(len(self.google.contexts), 1)
        self.assertTrue(self.google.contexts[0].exited)

    async def test_no_session_is_opened_before_it_is_needed(self):
        self.speech = speech = self.make([LiveSession([[_audio(b"a"), _done()]])])
        self.assertEqual(self.google.contexts, [])
        self.assertEqual(await self.say(speech), b"a")
        await asyncio.sleep(0)
        self.assertEqual(len(self.google.contexts), 1)  # and none opened ahead for the next reply
        self.assertIsNone(speech._connecting)

    async def test_start_up_check_does_not_keep_its_session(self):
        self.speech = speech = self.make([LiveSession([])], idle_close_secs=0.0)
        await speech.check()
        await speech._idling
        self.assertIsNone(speech._session)
        self.assertTrue(self.google.contexts[0].exited)

    async def test_warm_up_opens_one_session_and_drops_it_unused(self):
        self.speech = speech = self.make([LiveSession([])], idle_close_secs=0.0)
        await speech.warm_up()
        await speech.warm_up()  # still opening: no second session
        await speech._idling
        self.assertEqual(len(self.google.contexts), 1)
        self.assertIsNone(speech._session)
        self.assertTrue(self.google.contexts[0].exited)

    async def test_warmed_session_says_the_reply(self):
        session = LiveSession([[_audio(b"w"), _done()]])
        self.speech = speech = self.make([session])
        await speech.warm_up()
        await speech.new_reply()
        self.assertEqual(await self.say(speech), b"w")
        self.assertEqual(len(self.google.contexts), 1)

    async def test_a_line_keeps_the_session_from_closing_under_it(self):
        session = LiveSession([[_audio(b"a"), _done()], [_audio(b"b"), _done()]])
        self.speech = speech = self.make([session], idle_close_secs=30.0)
        self.assertEqual(await self.say(speech), b"a")
        waiting = speech._idling
        self.assertEqual(await self.say(speech), b"b")
        await asyncio.sleep(0)
        self.assertTrue(waiting.cancelled())
        self.assertEqual(len(self.google.contexts), 1)

    def test_idle_time_is_a_setting_with_a_default(self):
        from jarvis_voice import config

        self.assertEqual(config.Voice().live_idle_close_secs, tg.LIVE_IDLE_CLOSE_SECS)
        self.assertLess(tg.LIVE_IDLE_CLOSE_SECS, 60)

    async def test_new_reply_after_use_opens_a_fresh_session(self):
        first = LiveSession([[_audio(b"a"), _done()]])
        second = LiveSession([])
        self.speech = speech = self.make([first, second])
        await self.say(speech)
        await speech.new_reply()
        await speech._connecting
        self.assertIs(speech._session, second)
        self.assertTrue(self.google.contexts[0].exited)

    async def test_silent_turn_is_said_again_in_a_fresh_session(self):
        first = LiveSession([[_done()]])
        second = LiveSession([[_audio(b"x"), _done()]])
        self.speech = speech = self.make([first, second])
        self.assertEqual(await self.say(speech), b"x")
        self.assertEqual(len(second.sent), 1)

    async def test_session_closed_for_idling_is_reopened_and_the_line_said(self):
        # Owner's Linux PC, 16 Dec 2026: "The voice failed … 1008 (policy violation) … client inactivity".
        idle = RuntimeError("received 1008 (policy violation) Session closed due to client inactivity.; then sent 1008")
        first = LiveSession([idle])
        second = LiveSession([[_audio(b"ok"), _done()]])
        self.speech = speech = self.make([first, second])
        self.assertEqual(await self.say(speech), b"ok")
        self.assertEqual(second.sent, [tg.live_line("Five.", "calm")])

    async def test_closed_for_idling_while_waiting_for_audio_is_said_again(self):
        idle = RuntimeError("received 1008 (policy violation) Session closed due to client inactivity.")
        first = LiveSession([[idle]])
        second = LiveSession([[_audio(b"x"), _done()]])
        self.speech = speech = self.make([first, second])
        self.assertEqual(await self.say(speech), b"x")

    async def test_other_close_or_after_audio_still_fails(self):
        self.speech = speech = self.make([LiveSession([[RuntimeError("received 1011 internal error")]]), LiveSession([])])
        with self.assertRaises(RuntimeError):
            await self.say(speech)
        idle = RuntimeError("received 1008 (policy violation) Session closed due to client inactivity.")
        self.speech = speech = self.make([LiveSession([[_audio(b"a"), idle]]), LiveSession([])])
        with self.assertRaises(RuntimeError):
            await self.say(speech)

    async def test_silent_twice_fails(self):
        self.speech = speech = self.make([LiveSession([[_done()]]), LiveSession([[_done()]]), LiveSession([])])
        with self.assertRaises(tg.SpeechUnavailable) as caught:
            await self.say(speech)
        self.assertEqual(caught.exception.code, "gemini_voice_failed")

    async def test_unavailable_mapping(self):
        u = tg.LiveSpeech._unavailable
        self.assertEqual(u(GoogleError(AUTH_ERR)).code, "gemini_key_invalid")
        self.assertEqual(u(GoogleError(DAILY_ERR)).code, "gemini_daily_quota")
        self.assertEqual(u(GoogleError("429 RESOURCE_EXHAUSTED")).code, "gemini_rate_limit")
        self.assertEqual(u(GoogleError("")).code, "gemini_voice_failed")
        same = tg.SpeechUnavailable("x", "y")
        self.assertIs(u(same), same)

    async def test_check_raises_bad_key(self):
        self.speech = speech = self.make([GoogleError(AUTH_ERR)])
        with self.assertRaises(tg.SpeechUnavailable) as caught:
            await speech.check()
        self.assertEqual(caught.exception.code, "gemini_key_invalid")

    async def test_check_moves_to_spare_key_on_limit(self):
        pool = mock.Mock()
        pool.current.return_value = "gemini"
        pool.rotate.return_value = ("gemini_backup", "k2")
        self.speech = speech = self.make([GoogleError("429 RESOURCE_EXHAUSTED"), LiveSession([])], keys=pool)
        await speech.check()
        self.assertEqual(speech._client.key, "k2")

    async def test_check_spare_also_fails(self):
        pool = mock.Mock()
        pool.current.return_value = "gemini"
        pool.rotate.return_value = ("gemini_backup", "k2")
        self.speech = speech = self.make([GoogleError("429 RESOURCE_EXHAUSTED"), GoogleError(AUTH_ERR)], keys=pool)
        with self.assertRaises(tg.SpeechUnavailable) as caught:
            await speech.check()
        self.assertEqual(caught.exception.code, "gemini_key_invalid")

    async def test_switch_key_refusals(self):
        self.speech = speech = self.make([])
        limit = tg.SpeechUnavailable("gemini_rate_limit", "x")
        self.assertFalse(await speech._switch_key(limit))  # no pool
        pool = mock.Mock()
        speech._keys = pool
        self.assertFalse(await speech._switch_key(tg.SpeechUnavailable("gemini_key_invalid", "x")))
        pool.rotate.return_value = None
        self.assertFalse(await speech._switch_key(limit))
        pool.rotate.side_effect = RuntimeError("pool broken")
        self.assertFalse(await speech._switch_key(limit))

    async def test_send_limit_moves_to_spare_mid_line(self):
        pool = mock.Mock()
        pool.current.return_value = "gemini"
        pool.rotate.return_value = ("gemini_backup", "k2")
        first = LiveSession([GoogleError("429 RESOURCE_EXHAUSTED")])
        second = LiveSession([[_audio(b"ok"), _done()]])
        self.speech = speech = self.make([first, second], keys=pool)
        speech._client.aio.aclose.side_effect = RuntimeError("closing")
        self.assertEqual(await self.say(speech), b"ok")

    async def test_send_error_without_spare_is_raised(self):
        self.speech = speech = self.make([LiveSession([GoogleError("500 internal")]), LiveSession([])])
        with self.assertRaises(tg.SpeechUnavailable):
            await self.say(speech)

    async def test_expired_session_is_replaced(self):
        first = LiveSession([])
        second = LiveSession([[_audio(b"n"), _done()]])
        self.speech = speech = self.make([first, second])
        await speech.check()
        speech._opened_at -= tg.LIVE_SESSION_MAX_AGE_SECS + 1
        self.assertEqual(await self.say(speech), b"n")

    async def test_new_reply_without_a_session_opens_one(self):
        self.speech = speech = self.make([LiveSession([])])
        await speech.new_reply()
        await speech._connecting
        self.assertEqual(len(self.google.contexts), 1)

    async def test_close_session_swallows_exit_errors(self):
        self.speech = speech = self.make(["bad-exit"])
        await speech.check()
        await speech._close_session()
        self.assertIsNone(speech._session)


class FakeSpeaker:
    def __init__(self, error=None, audio=(b"\x01\x02",)):
        self.error = error
        self.audio = audio
        self.calls = []
        self.checked = self.closed = self.replies = 0
        self.blocked = 0.0

    async def check(self):
        self.checked += 1

    async def new_reply(self):
        self.replies += 1

    def blocked_secs(self):
        return self.blocked

    async def speak(self, text, style, max_wait=None):
        self.calls.append((text, style, max_wait))
        for chunk in self.audio:
            yield chunk
        if self.error:
            raise self.error

    async def close(self):
        self.closed += 1


class Expressive(_Skip, unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        _Skip.setUp(self)

    async def collect(self, speech):
        return b"".join([a async for a in speech.speak("hi", "calm")])

    async def test_key_voice_when_open(self):
        key = FakeSpeaker()
        speech = tg.ExpressiveSpeech(key=key, make_standard=mock.Mock())
        self.assertEqual(await self.collect(speech), b"\x01\x02")
        self.assertEqual(key.calls[0][2], tg.STANDARD_INSTEAD_AFTER_SECS)

    async def test_limit_falls_back_to_standard_and_tells_once(self):
        told = []

        async def notify(data):
            told.append(data)

        key = FakeSpeaker(error=tg.SpeechUnavailable("gemini_rate_limit", "x"), audio=())
        standard = FakeSpeaker(audio=(b"s",))
        speech = tg.ExpressiveSpeech(key=key, make_standard=lambda: standard, notify=notify)
        self.assertEqual(await self.collect(speech), b"s")
        self.assertEqual(await self.collect(speech), b"s")
        self.assertEqual(told, [{"type": "jarvis-voice", "voice": "standard", "why": "rate"}])
        key.error = tg.SpeechUnavailable("gemini_daily_quota", "x")
        await self.collect(speech)
        key.error = tg.SpeechUnavailable("gemini_rate_limit", "x")
        await self.collect(speech)  # daily already told: no smaller message after it
        self.assertEqual([t["why"] for t in told], ["rate", "daily"])
        await speech.new_reply()
        self.assertEqual((key.replies, standard.replies), (1, 1))
        await speech.close()
        self.assertEqual((key.closed, standard.closed), (1, 1))

    async def test_other_errors_and_mid_line_errors_are_raised(self):
        key = FakeSpeaker(error=tg.SpeechUnavailable("gemini_key_invalid", "x"), audio=())
        speech = tg.ExpressiveSpeech(key=key, make_standard=mock.Mock())
        with self.assertRaises(tg.SpeechUnavailable):
            await self.collect(speech)
        key = FakeSpeaker(error=tg.SpeechUnavailable("gemini_rate_limit", "x"))
        speech = tg.ExpressiveSpeech(key=key, make_standard=mock.Mock())
        with self.assertRaises(tg.SpeechUnavailable):
            await self.collect(speech)  # audio had started: no second voice

    async def test_notify_failure_is_swallowed(self):
        async def notify(data):
            raise RuntimeError("app gone")

        key = FakeSpeaker(error=tg.SpeechUnavailable("gemini_rate_limit", "x"), audio=())
        speech = tg.ExpressiveSpeech(key=key, make_standard=lambda: FakeSpeaker(), notify=notify)
        self.assertEqual(await self.collect(speech), b"\x01\x02")

    async def test_check_warms_standard_after_a_daily_limit(self):
        key, standard = FakeSpeaker(), FakeSpeaker()
        speech = tg.ExpressiveSpeech(key=key, make_standard=lambda: standard)
        await speech.check()
        self.assertEqual(standard.checked, 0)
        key.blocked = tg.RATE_WINDOW_SECS * 3
        await speech.check()
        self.assertEqual(standard.checked, 1)
        await speech.close()


class Service(_Skip, unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        _Skip.setUp(self)

    def make(self, speaker, **kwargs):
        service = tg.GeminiDirectedTTSService(speaker=speaker, style=" warm ", **kwargs)
        service.start_tts_usage_metrics = mock.AsyncMock()
        service.stop_ttfb_metrics = mock.AsyncMock()
        service.push_error = mock.AsyncMock()
        return service

    async def frames(self, service, text):
        return [frame async for frame in service._run_genai_tts(text, "ctx")]

    async def test_audio_is_cut_into_whole_samples(self):
        speaker = FakeSpeaker(audio=(b"\x01" * 5, b"\x02" * 6))
        service = self.make(speaker)
        service._sample_rate = 24000
        with mock.patch.object(type(service), "chunk_size", new_callable=mock.PropertyMock, return_value=4):
            frames = await self.frames(service, "[soft] Hello there. [sigh] Fine.")
        self.assertEqual([len(f.audio) for f in frames], [4, 4, 2])  # 11 bytes -> 10 (no half sample)
        self.assertEqual(speaker.calls[0][:2], ("Hello there. <sigh> Fine.", "soft"))
        self.assertEqual(service._style, "soft")
        self.assertIsNone(service._create_client(None, None))

    async def test_speech_unavailable_becomes_error_frame(self):
        service = self.make(FakeSpeaker(error=tg.SpeechUnavailable("gemini_daily_quota", "limit"), audio=()))
        frames = await self.frames(service, "Hello.")
        self.assertEqual(frames[0].error, "jarvis:gemini_daily_quota: limit")

    async def test_other_errors_become_voice_error(self):
        service = self.make(FakeSpeaker(error=RuntimeError("socket"), audio=()))
        frames = await self.frames(service, "Hello.")
        self.assertEqual(frames[0].error, "Voice error: socket")

    async def test_garbled_text_is_not_spoken(self):
        speaker = FakeSpeaker()
        service = self.make(speaker)
        self.assertEqual(await self.frames(service, "the the the the the the the the the the the the"), [])
        self.assertEqual(speaker.calls, [])

    async def test_check_reports_speech_unavailable(self):
        speaker = FakeSpeaker()

        async def bad():
            raise tg.SpeechUnavailable("gemini_key_invalid", "bad key")

        speaker.check = bad
        service = self.make(speaker)
        await service._check()
        self.assertIn("jarvis:gemini_key_invalid", service.push_error.await_args.kwargs["error_msg"])

    async def test_new_turn_resets_style_and_close_cancels_check(self):
        speaker = FakeSpeaker()
        service = self.make(speaker)
        service._style = "angry"
        with mock.patch.object(tg.GeminiTTSService, "on_turn_context_created", mock.AsyncMock()):
            await service.on_turn_context_created("c1")
        self.assertEqual(service._style, "warm")
        self.assertEqual(speaker.replies, 1)
        service._check_task = asyncio.create_task(asyncio.sleep(10))
        await service._close_client()
        self.assertIsNone(service._check_task)
        self.assertEqual(speaker.closed, 1)

    async def test_paragraph_start_resets_style(self):
        service = self.make(FakeSpeaker())
        service._style = "angry"
        with mock.patch.object(tg.GeminiTTSService, "_handle_aggregated_text", mock.AsyncMock()):
            await service._handle_aggregated_text(SimpleNamespace(text="\n\nNew paragraph."))
            self.assertEqual(service._style, "warm")
            service._style = "angry"
            await service._handle_aggregated_text(SimpleNamespace(text="Same paragraph."))
        self.assertEqual(service._style, "angry")

    async def test_start_checks_the_speaker(self):
        speaker = FakeSpeaker()
        service = self.make(speaker)
        with mock.patch.object(tg.GeminiTTSService, "start", mock.AsyncMock()):
            await service.start(None)
        await service._check_task
        self.assertEqual(speaker.checked, 1)


if __name__ == "__main__":
    unittest.main()


class WarmUp(_Skip, unittest.IsolatedAsyncioTestCase):
    """The paid Live session is asked for when the user starts talking, not before."""

    def setUp(self):
        _Skip.setUp(self)

    async def push(self, speaker, frame):
        from pipecat.processors.frame_processor import FrameDirection

        service = tg.GeminiDirectedTTSService(speaker=speaker)
        with mock.patch.object(tg.GeminiTTSService, "process_frame", new=mock.AsyncMock()) as passed_on:
            await service.process_frame(frame, FrameDirection.DOWNSTREAM)
        passed_on.assert_awaited_once()

    async def test_user_speech_warms_the_speaker(self):
        from pipecat.frames.frames import UserStartedSpeakingFrame, UserStoppedSpeakingFrame

        speaker = FakeSpeaker()
        speaker.warm_up = mock.AsyncMock()
        await self.push(speaker, UserStoppedSpeakingFrame())
        speaker.warm_up.assert_not_awaited()
        await self.push(speaker, UserStartedSpeakingFrame())
        speaker.warm_up.assert_awaited_once()

    async def test_a_speaker_without_warm_up_and_a_failing_one_are_fine(self):
        from pipecat.frames.frames import UserStartedSpeakingFrame

        await self.push(FakeSpeaker(), UserStartedSpeakingFrame())
        speaker = FakeSpeaker()
        speaker.warm_up = mock.AsyncMock(side_effect=RuntimeError("no network"))
        await self.push(speaker, UserStartedSpeakingFrame())

    async def test_expressive_warms_standard_only_once_it_is_in_use(self):
        standard = FakeSpeaker()
        standard.warm_up = mock.AsyncMock()
        key = FakeSpeaker(error=tg.SpeechUnavailable("gemini_rate_limit", "x"), audio=())
        speech = tg.ExpressiveSpeech(key=key, make_standard=lambda: standard)
        await speech.warm_up()
        standard.warm_up.assert_not_awaited()
        self.assertEqual(b"".join([a async for a in speech.speak("Hi.", "")]), b"\x01\x02")
        await speech.warm_up()
        standard.warm_up.assert_awaited_once()
