# Ported from the owner's ERIX repo (tests/test_live_keys.py), adapted to unittest + JARVIS's live voice.
"""live_keys.py: a rate-limited key costs a reconnect onto the user's spare key, not the voice.

Time is injected and keys are fakes; the ears / mouth tests use stand-in Google clients (nothing
leaves the PC). Run (from jarvis-voice/):  python -m unittest tests.test_live_keys -v
"""

from __future__ import annotations

import asyncio
import os
import sys
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import live_keys  # noqa: E402
from jarvis_voice.live_keys import COOLDOWN_SECS, DAILY_COOLDOWN_SECS, LiveKeyPool  # noqa: E402

K1 = "AIzaFAKE_primary_000000000000000000000"
K2 = "AIzaFAKE_backup_1111111111111111111111"


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


def pool(cfg: dict, clock: Clock) -> LiveKeyPool:
    return LiveKeyPool(lambda: [("gemini", cfg.get("gemini", "")), ("gemini_backup", cfg.get("gemini_backup", ""))], now=clock)


class ThePool(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()

    def test_the_primary_key_is_preferred_and_sticky(self):
        p = pool({"gemini": K1, "gemini_backup": K2}, self.clock)
        self.assertEqual(p.pick(), ("gemini", K1))
        self.assertEqual(p.pick(), ("gemini", K1))

    def test_a_rate_limited_key_rotates_to_the_spare(self):
        p = pool({"gemini": K1, "gemini_backup": K2}, self.clock)
        p.pick()
        self.assertEqual(p.rotate(), ("gemini_backup", K2))
        self.assertEqual(p.pick(), ("gemini_backup", K2))  # sticky on the new one too

    def test_a_burnt_key_returns_after_its_cooldown(self):
        p = pool({"gemini": K1}, self.clock)
        p.pick()
        p.burn("gemini")
        self.clock.t += COOLDOWN_SECS + 1
        self.assertEqual(p.pick(), ("gemini", K1))

    def test_a_spent_daily_quota_rests_longer(self):
        p = pool({"gemini": K1, "gemini_backup": K2}, self.clock)
        p.pick()
        p.rotate(daily=True)
        self.clock.t += COOLDOWN_SECS + 1
        self.assertEqual(p.status()["cooling"], ["gemini"])
        self.clock.t += DAILY_COOLDOWN_SECS
        self.assertEqual(p.status()["cooling"], [])

    def test_all_burnt_still_offers_the_soonest_key(self):
        p = pool({"gemini": K1, "gemini_backup": K2}, self.clock)
        p.burn("gemini")
        self.clock.t += 10
        p.burn("gemini_backup")
        self.assertEqual(p.pick(), ("gemini", K1))
        self.assertFalse(p.spare_ready())

    def test_no_spare_means_no_rotation(self):
        p = pool({"gemini": K1}, self.clock)
        p.pick()
        self.assertIsNone(p.rotate())
        p = pool({"gemini": K1, "gemini_backup": K2}, self.clock)
        p.pick()
        p.rotate()
        self.assertIsNone(p.rotate())  # the spare is limited too: nothing ready, caller backs off

    def test_a_key_added_in_settings_joins_without_restart(self):
        cfg = {"gemini": K1}
        p = pool(cfg, self.clock)
        p.pick()
        p.burn("gemini")
        self.assertFalse(p.spare_ready())
        cfg["gemini_backup"] = K2
        self.assertTrue(p.spare_ready())
        self.assertEqual(p.pick(), ("gemini_backup", K2))

    def test_blank_and_repeated_slots_are_not_keys(self):
        self.assertEqual([n for n, _ in pool({"gemini": K1, "gemini_backup": "  "}, self.clock).slots()], ["gemini"])
        self.assertEqual([n for n, _ in pool({"gemini": K1, "gemini_backup": K1}, self.clock).slots()], ["gemini"])

    def test_an_empty_pool_says_so(self):
        self.assertIsNone(pool({}, self.clock).pick())

    def test_status_names_slots_never_keys(self):
        p = pool({"gemini": K1, "gemini_backup": K2}, self.clock)
        p.pick()
        p.rotate()
        text = repr(p.status())
        self.assertNotIn(K1, text)
        self.assertNotIn(K2, text)

    def test_pool_for_a_session(self):
        keys = SimpleNamespace(gemini=K1, gemini_backup=K2)
        settings = SimpleNamespace(is_cloud=False, keys=keys)
        first = live_keys.pool_for(settings)
        self.assertIsNotNone(first)
        self.assertIs(live_keys.pool_for(settings), first)  # ears and mouth share one pool
        self.assertIsNone(live_keys.pool_for(SimpleNamespace(is_cloud=True, keys=keys)))
        self.assertIsNone(live_keys.pool_for(SimpleNamespace(is_cloud=False, keys=SimpleNamespace(gemini=K1, gemini_backup=""))))


RATE = "429 RESOURCE_EXHAUSTED. You exceeded your current quota, please check your plan and billing details."
DAILY = "429 RESOURCE_EXHAUSTED. Quota exceeded for metric: generate_content_free_tier_requests, limit: 0 PerDay"


class TheEars(unittest.TestCase):
    """ears.py: a rate limit on the key in use moves the next line to the spare key at once."""

    def setUp(self):
        try:
            from jarvis_voice import ears
        except ImportError as error:  # pragma: no cover
            self.skipTest(f"pipecat missing: {error}")
        self.ears = ears
        self.clock = Clock()

    def service(self, cfg):
        p = pool(cfg, self.clock)
        p.pick()
        made = []

        def fake_client(this):
            made.append(this._api_key)
            this._client = SimpleNamespace(key=this._api_key)

        with mock.patch.object(self.ears.GeminiSTTService, "_create_client", fake_client):
            stt = self.ears.SeamlessGeminiSTTService(api_key=cfg["gemini"], keys=p)
        return stt, p, made, fake_client

    def test_rate_limit_switches_to_the_spare(self):
        stt, p, made, fake = self.service({"gemini": K1, "gemini_backup": K2})
        with mock.patch.object(self.ears.GeminiSTTService, "_create_client", fake):
            self.assertTrue(stt._switch_key(RATE))
        self.assertEqual(made[-1], K2)
        self.assertEqual(p.current(), "gemini_backup")
        self.assertEqual(stt.stats["key_switches"], 1)
        with mock.patch.object(self.ears.GeminiSTTService, "_create_client", fake):
            self.assertFalse(stt._switch_key(RATE))  # the spare is limited too: the usual path

    def test_daily_quota_switches_too(self):
        stt, p, made, fake = self.service({"gemini": K1, "gemini_backup": K2})
        with mock.patch.object(self.ears.GeminiSTTService, "_create_client", fake):
            self.assertTrue(stt._switch_key(DAILY))
        self.assertEqual(made[-1], K2)

    def test_other_errors_do_not_switch(self):
        stt, _p, made, fake = self.service({"gemini": K1, "gemini_backup": K2})
        with mock.patch.object(self.ears.GeminiSTTService, "_create_client", fake):
            for text in ("API key not valid", "connection error: getaddrinfo failed", "1011 internal error"):
                self.assertFalse(stt._switch_key(text), text)
        self.assertEqual(made, [K1])

    def test_no_pool_no_switch(self):
        with mock.patch.object(self.ears.GeminiSTTService, "_create_client", lambda this: None):
            stt = self.ears.SeamlessGeminiSTTService(api_key=K1)
        self.assertFalse(stt._switch_key(RATE))
        with mock.patch.object(self.ears.GeminiSTTService, "_create_client", lambda this: None):
            cloud = self.ears.SeamlessGeminiSTTService(api_key="token", cloud=True, keys=pool({"gemini": K1, "gemini_backup": K2}, self.clock))
        self.assertFalse(cloud._switch_key(RATE))

    def test_recovery_retries_at_once_on_the_spare(self):
        """The dropped line's recovery: open fails with a rate limit, the spare opens on the next
        try with no back-off sleep in between."""
        stt, p, made, fake = self.service({"gemini": K1, "gemini_backup": K2})
        sleeps: list[float] = []
        opened: list[str] = []

        async def open_line():
            key = stt._api_key
            if key == K1:
                raise RuntimeError(RATE)
            opened.append(key)
            return SimpleNamespace(number=2, dead=False, session=SimpleNamespace(send_realtime_input=None), responsible_from=0.0)

        async def fake_sleep(secs):
            sleeps.append(secs)

        async def replay(line, start):
            return 0.0

        stt.recover_delays_secs = (0.0, 0.5, 1.0)
        with mock.patch.object(self.ears.GeminiSTTService, "_create_client", fake), \
                mock.patch.object(stt, "_open_line", open_line), mock.patch.object(stt, "_replay", replay), \
                mock.patch.object(stt, "_activate", lambda line: None), mock.patch.object(self.ears.asyncio, "sleep", fake_sleep):
            asyncio.run(stt._recover())
        self.assertEqual(opened, [K2])
        self.assertEqual(sleeps, [])  # straight onto the spare: no 0.5 s wait
        self.assertEqual(p.current(), "gemini_backup")


class TheMouth(unittest.TestCase):
    """tts_gemini.LiveSpeech: a line refused for the key's limit is said on the spare key."""

    def setUp(self):
        try:
            from jarvis_voice import tts_gemini
        except ImportError as error:  # pragma: no cover
            self.skipTest(f"pipecat missing: {error}")
        self.tts = tts_gemini
        self.clock = Clock()

    def test_speak_moves_to_the_spare_key(self):
        tts = self.tts
        clients: list[str] = []

        class Session:
            def __init__(self, key):
                self.key = key

            async def send_client_content(self, **_kw):
                if self.key == K1:
                    raise RuntimeError(RATE)

            async def receive(self):
                yield SimpleNamespace(data=b"\x01\x00", server_content=None)
                yield SimpleNamespace(data=None, server_content=SimpleNamespace(turn_complete=True))

        class Ctx:
            def __init__(self, key):
                self.key = key

            async def __aenter__(self):
                return Session(self.key)

            async def __aexit__(self, *a):
                return None

        def fake_client(key, _timeout):
            clients.append(key)

            async def aclose():
                return None

            live = SimpleNamespace(connect=lambda model, config: Ctx(key))
            return SimpleNamespace(aio=SimpleNamespace(live=live, aclose=aclose))

        p = pool({"gemini": K1, "gemini_backup": K2}, self.clock)
        p.pick()

        async def run():
            speech = tts.LiveSpeech(api_key=K1, model="m", voice="Charon", keys=p)
            out = [chunk async for chunk in speech.speak("Hello sir.", "")]
            speech._cancel_idle_close()
            if speech._connecting is not None:
                speech._connecting.cancel()
            return out

        with mock.patch.object(tts, "speech_client", fake_client):
            out = asyncio.run(run())
        self.assertEqual(out, [b"\x01\x00"])
        self.assertEqual(clients[:2], [K1, K2])
        self.assertEqual(p.current(), "gemini_backup")

    def test_no_spare_keeps_the_old_error(self):
        tts = self.tts

        class Ctx:
            async def __aenter__(self):
                raise RuntimeError(RATE)

            async def __aexit__(self, *a):
                return None

        def fake_client(key, _timeout):
            return SimpleNamespace(aio=SimpleNamespace(live=SimpleNamespace(connect=lambda model, config: Ctx())))

        async def run():
            speech = tts.LiveSpeech(api_key=K1, model="m", voice="Charon", keys=None)
            with self.assertRaises(tts.SpeechUnavailable) as caught:
                async for _chunk in speech.speak("Hello.", ""):
                    pass
            if speech._connecting is not None:
                speech._connecting.cancel()
            return caught.exception.code

        with mock.patch.object(tts, "speech_client", fake_client):
            self.assertEqual(asyncio.run(run()), "gemini_rate_limit")

    def _sessions(self, plan):
        """A fake Live client whose n-th session answers with plan[n] (True = audio, False = none)."""
        opened = []

        class Session:
            def __init__(self, audio):
                self.audio = audio

            async def send_client_content(self, **_kw):
                return None

            async def receive(self):
                if self.audio:
                    yield SimpleNamespace(data=b"\x01\x00", server_content=None)
                yield SimpleNamespace(data=None, server_content=SimpleNamespace(turn_complete=True))

        class Ctx:
            async def __aenter__(self):
                audio = plan[min(len(opened), len(plan) - 1)]
                opened.append(audio)
                return Session(audio)

            async def __aexit__(self, *a):
                return None

        def fake_client(key, _timeout):
            async def aclose():
                return None

            return SimpleNamespace(aio=SimpleNamespace(live=SimpleNamespace(connect=lambda model, config: Ctx()), aclose=aclose))

        return fake_client, opened

    def _speak(self, fake_client):
        tts = self.tts

        async def run():
            speech = tts.LiveSpeech(api_key=K1, model="m", voice="Charon", keys=None)
            try:
                return [chunk async for chunk in speech.speak("Five.", "")]
            finally:
                speech._cancel_idle_close()
                if speech._connecting is not None:
                    speech._connecting.cancel()

        with mock.patch.object(tts, "speech_client", fake_client):
            return asyncio.run(run())

    def test_a_line_with_no_audio_is_said_again_in_a_fresh_session(self):
        fake_client, opened = self._sessions([False, True])
        self.assertEqual(self._speak(fake_client), [b"\x01\x00"])
        self.assertEqual(opened[:2], [False, True])

    def test_twice_no_audio_still_reports_the_failure(self):
        fake_client, opened = self._sessions([False, False])
        with self.assertRaises(self.tts.SpeechUnavailable) as caught:
            self._speak(fake_client)
        self.assertEqual(caught.exception.code, "gemini_voice_failed")
        self.assertEqual(len(opened), 2)


if __name__ == "__main__":
    unittest.main()
