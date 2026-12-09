"""More speech languages (B8): speech_languages.py and its wiring into config, the prompts and the unheard guard."""

from __future__ import annotations

import re
import unittest
from pathlib import Path

from jarvis_voice import config, lean, speech_languages, unheard
from jarvis_voice.config import parse_app_config

ROOT = Path(__file__).resolve().parents[2]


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


class ParseTests(unittest.TestCase):
    def test_known_codes_only_no_repeats_capped(self):
        got = speech_languages.parse_extra(["hi-IN", "xx-YY", "hi-IN", "ur-PK", "ar-EG", "ta-IN"])
        self.assertEqual(got, ["hi-IN", "ur-PK", "ar-EG"])

    def test_garbage_is_empty(self):
        for raw in (None, "hi-IN", 5, {"a": 1}, [None, 3]):
            self.assertEqual(speech_languages.parse_extra(raw), [])

    def test_every_language_has_a_script_the_unheard_guard_knows(self):
        for code in speech_languages.EXTRA_LANGUAGES:
            self.assertIn(code.split("-")[0], unheard._SCRIPTS, code)

    def test_app_list_matches(self):
        """electron/services/speech-languages.js offers exactly these codes."""
        js = (ROOT / "electron" / "services" / "speech-languages.js").read_text(encoding="utf-8")
        codes = re.findall(r"code: '([a-z]{2}-[A-Z]{2})'", js)
        self.assertEqual(codes, list(speech_languages.EXTRA_LANGUAGES))
        self.assertIn(f"MAX_EXTRA = {speech_languages.MAX_EXTRA}", js)


class ConfigWiringTests(unittest.TestCase):
    def tearDown(self):
        config.clear_app_config()

    def test_older_app_has_no_extras(self):
        self.assertEqual(parse_app_config(payload()).extra_languages, [])
        settings = config.set_app_config(payload())
        self.assertEqual(settings.extra_languages, [])
        self.assertEqual(settings.guards.languages, ["bn-BD", "en-US"])

    def test_extras_join_ears_and_guard(self):
        settings = config.set_app_config(payload(extra_languages=["hi-IN", "ar-EG"]))
        self.assertEqual(settings.extra_languages, ["hi-IN", "ar-EG"])
        self.assertEqual(settings.ears.languages, ["bn-BD", "en-US", "hi-IN", "ar-EG"])
        self.assertEqual(settings.ears.clip_languages, ["bn-BD", "en-US", "hi-IN", "ar-EG"])
        self.assertEqual(settings.guards.languages, ["bn-BD", "en-US", "hi-IN", "ar-EG"])

    def test_settings_are_fresh_each_load(self):
        config.set_app_config(payload(extra_languages=["hi-IN"]))
        config.set_app_config(payload())
        self.assertEqual(config.load_settings().ears.languages, ["bn-BD", "en-US"])

    def test_unheard_guard_accepts_the_added_script(self):
        hindi = "मुझे कल सुबह याद दिलाना"
        urdu = "مجھے کل صبح یاد دلانا"
        base = config.set_app_config(payload())
        self.assertTrue(unheard.is_content_free(hindi, base.guards.languages))
        self.assertTrue(unheard.is_content_free(urdu, base.guards.languages))
        added = config.set_app_config(payload(extra_languages=["hi-IN", "ur-PK"]))
        self.assertFalse(unheard.is_content_free(hindi, added.guards.languages))
        self.assertFalse(unheard.is_content_free(urdu, added.guards.languages))
        # Still flagged: a script nobody turned on.
        self.assertTrue(unheard.is_content_free("ನನಗೆ ನಾಳೆ ನೆನಪಿಸು", added.guards.languages))


class PromptTests(unittest.TestCase):
    def tearDown(self):
        config.clear_app_config()

    def test_default_prompt_keeps_the_two_language_rule(self):
        text = config.system_prompt(config.set_app_config(payload()))
        self.assertIn("You speak two languages only: English and Bangla.", text)
        self.assertNotIn("{{SPOKEN_LANGUAGES}}", text)

    def test_added_languages_are_named(self):
        text = config.system_prompt(config.set_app_config(payload(extra_languages=["hi-IN", "ur-PK"])))
        self.assertIn("they turned on Hindi and Urdu too", text)
        self.assertNotIn("two languages only", text)

    def test_offline_session_answers_in_english(self):
        settings = config.set_app_config(payload(extra_languages=["ar-EG"]))
        settings.speech_now = "offline"
        text = config.system_prompt(settings)
        self.assertIn("offline voice can only speak English and Bangla", text)

    def test_lean_prompt(self):
        settings = config.set_app_config(payload())
        text = lean.lean_prompt(settings, "", "")
        self.assertIn("You speak only English and Bangla", text)
        self.assertNotIn("{{SPOKEN_LANGUAGES}}", text)
        settings = config.set_app_config(payload(extra_languages=["hi-IN"]))
        self.assertIn("they turned on Hindi too", lean.lean_prompt(settings, "", ""))

    def test_join(self):
        self.assertIn("Hindi, Urdu and Arabic", speech_languages.spoken_rule(["hi-IN", "ur-PK", "ar-EG"]))


if __name__ == "__main__":
    unittest.main()
