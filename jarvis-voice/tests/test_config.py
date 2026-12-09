"""config.parse_app_config / set_app_config / load_settings: the app's payload and settings.toml."""

from __future__ import annotations

import os
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest import mock

from jarvis_voice import config
from jarvis_voice.config import ConfigError, parse_app_config


def payload(**extra):
    """A minimal valid custom-mode payload from the app."""
    base = {
        "mode": "custom",
        "voice": "live",
        "keys": {"gemini": "g-key", "anthropic": "a-key"},
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
        "character": {"id": "", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."},
    }
    base.update(extra)
    return base


def cloud_payload(**cloud):
    data = {"url": "https://gateway.example.com", "token": "device-token", "brain_model": "claude-sonnet-5", "brain_provider": "anthropic"}
    data.update(cloud)
    return payload(mode="cloud", keys={}, brain={}, cloud=data)


class ParseAppConfigTests(unittest.TestCase):
    def assert_error(self, data, code="bad_config"):
        with self.assertRaises(ConfigError) as caught:
            parse_app_config(data)
        self.assertEqual(caught.exception.code, code)
        return caught.exception

    def test_minimal_custom_payload(self):
        app = parse_app_config(payload())
        self.assertEqual(app.mode, "custom")
        self.assertEqual(app.voice_engine, "live")
        self.assertEqual(app.brain.provider, "anthropic")
        self.assertEqual(app.keys.gemini, "g-key")
        self.assertEqual(app.screen_aim, "off")
        self.assertEqual(app.listen, "conversation")
        self.assertEqual(app.language, "auto")
        self.assertFalse(app.phone)
        self.assertFalse(app.stay_quiet)
        self.assertFalse(app.clip)

    def test_not_an_object(self):
        for value in (None, [], "x", 3):
            self.assert_error(value)

    def test_old_app_without_mode_uses_tts_voice(self):
        data = payload()
        del data["mode"], data["voice"]
        app = parse_app_config(data)
        self.assertEqual((app.mode, app.voice_engine), ("custom", "tts"))

    def test_bad_enums(self):
        self.assert_error(payload(mode="local"))
        self.assert_error(payload(voice="robot"))
        self.assert_error(payload(brain={"provider": "anthropic", "model": "m", "thinking": "max"}))
        self.assert_error(payload(brain={"provider": "openai", "model": "gpt"}))
        self.assert_error(payload(brain={"provider": "anthropic", "model": ""}))
        self.assert_error(payload(brain={"provider": "anthropic", "model": "bad model name"}))
        self.assert_error(payload(character={"gender": "other", "prompt": "x"}))
        self.assert_error(payload(character={"gender": "male", "prompt": "   "}))
        self.assert_error(payload(screen={"aim": "eyes"}))

    def test_language_rules(self):
        for value in ("auto", "en", "bn"):
            self.assertEqual(parse_app_config(payload(language=value)).language, value)
        for value in ("hi", "EN", None, 1, ""):
            self.assertEqual(parse_app_config(payload(language=value)).language, "auto", value)
        self.assertEqual(set(config.LANGUAGE_RULES), {"auto", "en", "bn"})

    def test_phone_flag_only_on_true(self):
        self.assertTrue(parse_app_config(payload(phone=True)).phone)
        for value in ("true", 1, None, False):
            self.assertFalse(parse_app_config(payload(phone=value)).phone, value)

    def test_strict_boolean_and_listen_flags(self):
        app = parse_app_config(payload(stay_quiet=True, clip=True, listen="ptt"))
        self.assertTrue(app.stay_quiet and app.clip)
        self.assertEqual(app.listen, "ptt")
        app = parse_app_config(payload(stay_quiet="yes", clip=1, listen="PTT"))
        self.assertFalse(app.stay_quiet or app.clip)
        self.assertEqual(app.listen, "conversation")

    def test_text_is_trimmed_and_clipped(self):
        app = parse_app_config(payload(
            keys={"gemini": "  k  ", "anthropic": "x" * 1000},
            character={"id": "Male_Jarvis", "name": "n" * 100, "gender": "FEMALE", "prompt": "p" * 10_000},
        ))
        self.assertEqual(app.keys.gemini, "k")
        self.assertEqual(len(app.keys.anthropic), config.MAX_KEY_CHARS)
        self.assertEqual(app.character.id, "male_jarvis")
        self.assertEqual(len(app.character.name), config.MAX_NAME_CHARS)
        self.assertEqual(app.character.gender, "female")
        self.assertEqual(len(app.character.prompt), config.MAX_PROMPT_CHARS)

    def test_cloud_mode(self):
        app = parse_app_config(cloud_payload(url="https://gateway.example.com/", transcribe=True))
        self.assertEqual(app.mode, "cloud")
        self.assertEqual(app.cloud.url, "https://gateway.example.com")
        self.assertTrue(app.cloud.transcribe)
        self.assertEqual(app.brain.provider, config.CLOUD_PROVIDER)
        self.assertEqual(app.brain.model, "claude-sonnet-5")

    def test_cloud_validation(self):
        self.assert_error(cloud_payload(url="ftp://gateway"))
        self.assert_error(cloud_payload(url="https://gateway.example.com/path"))
        self.assert_error(cloud_payload(token=""), code="cloud_signin")
        self.assert_error(cloud_payload(brain_model=""))
        self.assert_error(cloud_payload(brain_provider="gemini"))

    def test_cloud_never_uses_uitars(self):
        app = parse_app_config({**cloud_payload(), "screen": {"aim": "uitars"}})
        self.assertEqual(app.screen_aim, "claude")
        self.assertEqual(parse_app_config(payload(screen={"aim": "uitars"})).screen_aim, "uitars")

    def test_agent_tools(self):
        tool = {"name": "open_app", "description": "Opens an app", "parameters": {"type": "OBJECT", "properties": {"name": {"type": "STRING"}}}}
        app = parse_app_config(payload(agent={"tools": [tool, {"name": "no_schema", "description": "d"}]}))
        self.assertEqual([t.name for t in app.agent.tools], ["open_app", "no_schema"])
        self.assertEqual(app.agent.tools[0].schema, {"type": "object", "properties": {"name": {"type": "string"}}})
        self.assertEqual(app.agent.tools[1].schema, {"type": "object", "properties": {}})
        self.assert_error(payload(agent={"tools": [tool, tool]}))  # duplicate
        self.assert_error(payload(agent={"tools": [{**tool, "name": "Bad-Name"}]}))
        self.assert_error(payload(agent={"tools": [{**tool, "description": ""}]}))
        self.assert_error(payload(agent={"tools": ["x"]}))
        many = [{"name": f"tool_{i}", "description": "d"} for i in range(config.MAX_TOOLS + 1)]
        self.assert_error(payload(agent={"tools": many}))

    def test_agent_optional_fields(self):
        with tempfile.TemporaryDirectory() as folder:
            app = parse_app_config(payload(agent={
                "memory_dir": folder,
                "session": "0F8FAD5B-D9CB-469F-A165-70867728950E",
                "history": [{"role": "user", "text": " hi \n there "}, {"role": "system", "text": "x"}, {"role": "assistant", "text": ""}, "bad"],
                "greet": False,
            }))
            self.assertEqual(app.agent.memory_dir, os.path.normpath(folder) + os.sep)
        self.assertEqual(app.agent.session, "0f8fad5b-d9cb-469f-a165-70867728950e")
        self.assertEqual([(t.role, t.text) for t in app.agent.history], [("user", "hi there")])
        self.assertFalse(app.agent.greet)
        # Invalid optional values are dropped, never an error.
        app = parse_app_config(payload(agent={"memory_dir": "relative/dir", "session": "not-a-uuid", "history": "x"}))
        self.assertEqual((app.agent.memory_dir, app.agent.session, app.agent.history), ("", "", []))
        app = parse_app_config(payload(agent={"memory_dir": os.path.join(tempfile.gettempdir(), "does-not-exist-jarvis-test")}))
        self.assertEqual(app.agent.memory_dir, "")

    def test_history_keeps_the_newest_within_limits(self):
        turns = [{"role": "user", "text": f"{i} " + "x" * 1400} for i in range(60)]
        history = parse_app_config(payload(agent={"history": turns})).agent.history
        self.assertLessEqual(sum(len(t.text) for t in history), config.MAX_HISTORY_CHARS)
        self.assertTrue(history[-1].text.startswith("59 "))

    def test_skills_need_a_real_plugin_folder(self):
        self.assertFalse(parse_app_config(payload(skills={"plugin": "relative", "names": ["a"]})).skills.on)
        with tempfile.TemporaryDirectory() as folder:
            os.makedirs(os.path.join(folder, "skills"))
            os.makedirs(os.path.join(folder, ".claude-plugin"))
            Path(folder, ".claude-plugin", "plugin.json").write_text('{"name": "jarvis"}', encoding="utf-8")
            skills = parse_app_config(payload(skills={"plugin": folder, "names": ["weekly-report", "Bad Name", "weekly-report"], "version": "v1"})).skills
            self.assertTrue(skills.on)
            self.assertEqual(skills.names, ["weekly-report"])
            self.assertEqual(skills.qualified, ["jarvis:weekly-report"])
            self.assertEqual(skills.version, "v1")


class SettingsTests(unittest.TestCase):
    """set_app_config / load_settings against a temporary settings.toml and agent home."""

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.settings_file = Path(self.folder.name, "settings.toml")
        patches = [
            mock.patch.object(config, "SETTINGS_FILE", self.settings_file),
            mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": os.path.join(self.folder.name, "home")}),
        ]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        config.clear_app_config()
        self.addCleanup(config.clear_app_config)

    def test_no_config_yet(self):
        self.assertFalse(config.has_app_config())
        with self.assertRaises(ConfigError) as caught:
            config.load_settings()
        self.assertEqual(caught.exception.code, "no_config")

    def test_set_then_load(self):
        self.settings_file.write_text('[voice]\nscript = "roman"\n[floor]\nenabled = false\n', encoding="utf-8")
        settings = config.set_app_config(payload(language="bn", phone=True, stay_quiet=True))
        self.assertTrue(config.has_app_config())
        loaded = config.load_settings()
        for current in (settings, loaded):
            self.assertEqual(current.language, "bn")
            self.assertTrue(current.phone)
            self.assertEqual(current.voice.script, "roman")
            self.assertFalse(current.floor_limits.enabled)
            self.assertFalse(current.uses_floor)  # [floor] master switch off
            self.assertIsNone(current.life)  # no memory folder, ordinary character
        self.assertEqual(config.missing_keys(loaded), [])

    def test_missing_file_uses_defaults(self):
        settings = config.set_app_config(payload())
        self.assertEqual(settings.voice.script, "bengali")
        self.assertTrue(settings.uses_agent)

    def test_language_rule_reaches_the_prompt(self):
        for language in ("auto", "en", "bn"):
            settings = config.set_app_config(payload(language=language))
            self.assertIn(config.LANGUAGE_RULES[language], config.system_prompt(settings))

    def test_bad_settings_file(self):
        for text in ("[nope]\nx = 1\n", "[voice]\nunknown_key = 1\n", '[voice]\nscript = "latin"\n'):
            self.settings_file.write_text(text, encoding="utf-8")
            with self.assertRaises(ConfigError) as caught:
                config.set_app_config(payload())
            self.assertEqual(caught.exception.code, "bad_settings_file", text)
        # A bad file does not replace the previous good config.
        self.assertFalse(config.has_app_config())

    def test_settings_file_without_guards_loads(self):
        # Old settings.toml files (and the user's own copy) have no [guards]: every guard stays on.
        self.settings_file.write_text('[voice]\nscript = "roman"\n[ears]\nlanguages = ["bn-IN"]\n', encoding="utf-8")
        settings = config.set_app_config(payload())
        self.assertEqual(settings.voice.script, "roman")
        self.assertTrue(settings.guards.unheard)
        self.assertEqual(settings.guards.unheard_window_secs, 8.0)
        self.assertTrue(settings.guards.promise_nudge)
        self.assertTrue(settings.guards.garbled_filter)
        self.assertIn("bn-IN", settings.guards.languages)
        # A [guards] section, when written, still loads.
        self.settings_file.write_text("[guards]\npromise_nudge = false\n", encoding="utf-8")
        settings = config.set_app_config(payload())
        self.assertFalse(settings.guards.promise_nudge)
        self.assertTrue(settings.guards.unheard)

    def test_shipped_settings_file_has_no_live_guards_section(self):
        # An engine already running with an older config.py rejects an unknown section,
        # so the shipped file keeps [guards] only as comments.
        shipped = tomllib.loads((Path(config.__file__).resolve().parent.parent / "settings.toml").read_text(encoding="utf-8"))
        self.assertNotIn("guards", shipped)

    def test_bad_payload_keeps_previous_config(self):
        config.set_app_config(payload(language="en"))
        with self.assertRaises(ConfigError):
            config.set_app_config(payload(mode="bad"))
        self.assertEqual(config.load_settings().language, "en")

    def test_missing_keys(self):
        settings = config.set_app_config(payload(keys={}))
        self.assertEqual(config.missing_keys(settings), ["gemini", "anthropic"])
        settings = config.set_app_config(payload(keys={}, brain={"provider": "gemini", "model": "gemini-3.5-flash"}))
        self.assertEqual(config.missing_keys(settings), ["gemini"])
        self.assertEqual(config.missing_keys(config.set_app_config(cloud_payload())), [])

    def test_uses_agent(self):
        self.assertTrue(config.set_app_config(payload()).uses_agent)
        self.assertFalse(config.set_app_config(payload(brain={"provider": "groq", "model": "llama"})).uses_agent)
        self.assertTrue(config.set_app_config(payload(brain={"provider": "openrouter", "model": "anthropic/claude-haiku-5.5"})).uses_agent)
        self.assertFalse(config.set_app_config(payload(brain={"provider": "openrouter", "model": "openai/gpt-5"})).uses_agent)
        self.assertTrue(config.set_app_config(cloud_payload()).uses_agent)
        self.assertFalse(config.set_app_config(cloud_payload(brain_provider="openai")).uses_agent)

    def test_public_view_has_no_keys(self):
        public = config.set_app_config(payload()).public()
        self.assertNotIn("g-key", repr(public))
        self.assertNotIn("a-key", repr(public))
        self.assertTrue(public["keys"]["gemini"])


if __name__ == "__main__":
    unittest.main()
