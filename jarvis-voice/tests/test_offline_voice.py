"""Offline speech (offline_voice.py): the `speech` setting, choices, model paths, and a real round trip."""

from __future__ import annotations

import asyncio
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from jarvis_voice import config, offline_voice
from jarvis_voice.config import ConfigError, Settings, parse_app_config


def payload(**extra):
    base = {
        "mode": "custom",
        "voice": "live",
        "keys": {"gemini": "g-key", "anthropic": "a-key"},
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
        "character": {"id": "", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."},
    }
    base.update(extra)
    return base


def make_models(root: Path) -> None:
    """Empty stand-ins for every model file, so the path checks pass."""
    for folder, names in config.OFFLINE_FILES.items():
        for name in names:
            target = root / folder / name
            if name == "espeak-ng-data":
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(b"")


MODELS_READY = not config.offline_speech_problem()


class SpeechSettingTests(unittest.TestCase):
    def test_default_is_cloud(self):
        self.assertEqual(parse_app_config(payload()).speech, "cloud")

    def test_known_values(self):
        with mock.patch.object(config, "offline_speech_problem", return_value=""):
            for value in ("cloud", "offline", "auto", " AUTO "):
                self.assertEqual(parse_app_config(payload(speech=value)).speech, value.strip().lower())

    def test_bad_value(self):
        with self.assertRaises(ConfigError) as caught:
            parse_app_config(payload(speech="local"))
        self.assertEqual(caught.exception.code, "bad_config")

    def test_offline_without_models_is_a_clear_error(self):
        with mock.patch.object(config, "offline_speech_problem", return_value="models missing"):
            with self.assertRaises(ConfigError) as caught:
                parse_app_config(payload(speech="offline"))
        self.assertEqual(caught.exception.code, "offline_models_missing")

    def test_auto_without_models_is_accepted(self):
        with mock.patch.object(config, "offline_speech_problem", return_value="models missing"):
            self.assertEqual(parse_app_config(payload(speech="auto")).speech, "auto")

    def test_settings_carry_speech_and_public_shows_it(self):
        with mock.patch.object(config, "offline_speech_problem", return_value=""), mock.patch.object(config, "SETTINGS_FILE", Path("missing-settings.toml")):
            settings = config.set_app_config(payload(speech="offline"))
            self.assertEqual(settings.speech, "offline")
            self.assertEqual(settings.public()["speech"], "offline")
            self.assertEqual(config.load_settings().speech, "offline")
        config.clear_app_config()

    def test_gemini_key_not_needed_offline(self):
        settings = Settings()
        settings.keys.anthropic = "a-key"
        self.assertEqual(config.missing_keys(settings), ["gemini"])
        settings.speech = "offline"
        self.assertEqual(config.missing_keys(settings), [])
        settings.speech = "auto"
        with mock.patch.object(config, "offline_speech_problem", return_value=""):
            self.assertEqual(config.missing_keys(settings), [])
        with mock.patch.object(config, "offline_speech_problem", return_value="missing"):
            self.assertEqual(config.missing_keys(settings), ["gemini"])

    def test_gemini_brain_still_needs_its_key_offline(self):
        settings = Settings()
        settings.brain.provider, settings.speech = "gemini", "offline"
        self.assertEqual(config.missing_keys(settings), ["gemini"])


class ModelPathTests(unittest.TestCase):
    def test_env_override(self):
        with mock.patch.dict(os.environ, {config.OFFLINE_MODELS_ENV: "D:/models/here"}):
            self.assertEqual(config.offline_models_dir(), Path("D:/models/here"))

    def test_default_is_voice_runtime_next_to_engine(self):
        with mock.patch.dict(os.environ, {config.OFFLINE_MODELS_ENV: ""}):
            found = config.offline_models_dir()
        self.assertEqual(found.parts[-3:], ("voice-runtime", "models", "offline"))

    def test_problem_lists_missing_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            with mock.patch("importlib.util.find_spec", return_value=object()):
                problem = config.offline_speech_problem(root)
                self.assertIn("base-encoder.int8.onnx", problem)
                self.assertIn("bn-multi_low.onnx", problem)
                make_models(root)
                self.assertEqual(config.offline_speech_problem(root), "")

    def test_problem_without_package(self):
        with mock.patch("importlib.util.find_spec", return_value=None):
            self.assertIn("sherpa-onnx", config.offline_speech_problem())

    def test_model_paths(self):
        root = Path("C:/m")
        paths = offline_voice.model_paths(root)
        self.assertEqual(Path(paths["stt"]["encoder"]), root / "sherpa-onnx-whisper-base" / "base-encoder.int8.onnx")
        self.assertEqual(Path(paths["en"]["model"]), root / "vits-piper-en_US-lessac-medium-int8" / "en_US-lessac-medium.onnx")
        self.assertEqual(Path(paths["bn"]["data_dir"]), root / "vits-mimic3-bn-multi_low" / "espeak-ng-data")


class ChoiceTests(unittest.TestCase):
    def settings(self, speech="auto", provider="anthropic", gemini="g-key"):
        settings = Settings()
        settings.speech, settings.brain.provider, settings.keys.gemini = speech, provider, gemini
        return settings

    def choose(self, settings, *, ready=True, reachable=True):
        with mock.patch.object(offline_voice, "offline_speech_problem", return_value="" if ready else "missing"):
            return offline_voice.choose_speech(settings, probe=lambda _s: reachable)

    def test_cloud_never_probes(self):
        probe = mock.Mock(return_value=False)
        self.assertEqual(offline_voice.choose_speech(self.settings("cloud"), probe=probe), "cloud")
        probe.assert_not_called()

    def test_offline(self):
        self.assertEqual(self.choose(self.settings("offline")), "offline")
        with self.assertRaises(ConfigError) as caught:
            self.choose(self.settings("offline"), ready=False)
        self.assertEqual(caught.exception.code, "offline_models_missing")

    def test_auto(self):
        self.assertEqual(self.choose(self.settings()), "cloud")
        self.assertEqual(self.choose(self.settings(), reachable=False), "offline")
        self.assertEqual(self.choose(self.settings(provider="ollama")), "offline")
        self.assertEqual(self.choose(self.settings(gemini="")), "offline")
        # No models: cloud, whatever else is true.
        self.assertEqual(self.choose(self.settings(provider="ollama"), ready=False, reachable=False), "cloud")

    def test_probe_address(self):
        settings = self.settings()
        self.assertEqual(offline_voice.cloud_speech_address(settings), offline_voice.GOOGLE_SPEECH_HOST)
        settings.mode, settings.cloud.url = "cloud", "https://gw.example.com:8443"
        self.assertEqual(offline_voice.cloud_speech_address(settings), ("gw.example.com", 8443))

    def test_probe_fails_fast_on_closed_port(self):
        settings = self.settings()
        settings.mode, settings.cloud.url = "cloud", "http://127.0.0.1:9"
        self.assertFalse(offline_voice.speech_reachable(settings, timeout=0.5))


class LanguageTests(unittest.TestCase):
    def test_stt_language(self):
        self.assertEqual(offline_voice.stt_language("bn"), "bn")
        self.assertEqual(offline_voice.stt_language("en"), "en")
        self.assertEqual(offline_voice.stt_language("auto"), "")

    def test_voice_by_script(self):
        self.assertEqual(offline_voice.tts_language("Hello there."), "en")
        self.assertEqual(offline_voice.tts_language("আমি ভালো আছি।"), "bn")
        self.assertEqual(offline_voice.tts_language("Ami bhalo achi."), "en")

    def test_speakable_pieces_drop_directions(self):
        pieces = offline_voice.speakable_pieces("[soft] Hello there. [sigh] আমি ভালো আছি। Done!")
        self.assertEqual(pieces, [("en", "Hello there."), ("bn", "আমি ভালো আছি।"), ("en", "Done!")])
        self.assertEqual(offline_voice.speakable_pieces("[soft] ... "), [])


@unittest.skipUnless(MODELS_READY, "offline models or sherpa-onnx not installed")
class RoundTripTests(unittest.TestCase):
    """Real models: English voice -> Whisper, and the Pipecat services on the same path."""

    def test_english_round_trip(self):
        samples, rate = offline_voice.synthesize("Please open the offline speech settings.", "en", 16000)
        self.assertEqual(rate, 16000)
        self.assertGreater(samples.size, 16000)
        pcm = (samples.clip(-1, 1) * 32767).astype("int16").tobytes()
        text = offline_voice.transcribe(pcm, 16000, "en").lower()
        for word in ("open", "offline", "speech", "settings"):
            self.assertIn(word, text)

    def test_bangla_voice_speaks(self):
        samples, rate = offline_voice.synthesize("আমি ভালো আছি।", "bn", 24000)
        self.assertEqual(rate, 24000)
        self.assertGreater(samples.size, 24000 // 4)

    def test_services_round_trip(self):
        async def run():
            tts = offline_voice.OfflineTTSService()
            tts._sample_rate = 16000
            frames = [frame async for frame in tts.run_tts("Turn on the kitchen lights.", "ctx-1")]
            audio = b"".join(frame.audio for frame in frames if hasattr(frame, "audio"))
            self.assertTrue(audio)
            stt = offline_voice.OfflineSTTService(language="en")
            stt._sample_rate = 16000
            stt._user_id = ""
            padded = audio + bytes(int(16000 * offline_voice.TRAILING_SILENCE_SECS) * 2)
            out = [frame async for frame in stt.run_stt(padded)]
            return " ".join(getattr(frame, "text", "") for frame in out).lower()

        text = asyncio.run(run())
        self.assertIn("kitchen", text)
        self.assertIn("lights", text)

    def test_too_short_segment_is_skipped(self):
        async def run():
            stt = offline_voice.OfflineSTTService()
            stt._sample_rate = 16000
            return [frame async for frame in stt.run_stt(bytes(int(16000 * 0.4) * 2))]

        self.assertEqual(asyncio.run(run()), [])


class AddonSiteTests(unittest.TestCase):
    """The offline speech pack is installed on demand into a folder the app passes in JARVIS_VOICE_ADDON_SITE."""

    def test_folder_goes_on_the_path_once(self):
        import sys

        with tempfile.TemporaryDirectory() as tmp:
            try:
                self.assertEqual(config.add_addon_site({config.ADDON_SITE_ENV: tmp}), tmp)
                config.add_addon_site({config.ADDON_SITE_ENV: tmp})
                self.assertEqual(sys.path.count(tmp), 1)
            finally:
                while tmp in sys.path:
                    sys.path.remove(tmp)

    def test_missing_or_unset_folder_is_ignored(self):
        self.assertEqual(config.add_addon_site({}), "")
        self.assertEqual(config.add_addon_site({config.ADDON_SITE_ENV: "Z:/no/such/folder"}), "")


if __name__ == "__main__":
    unittest.main()
