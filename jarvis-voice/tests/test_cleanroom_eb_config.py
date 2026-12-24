"""Clean-room black-box tests for config.py (group engine-b). Public API and the private names
callers really use (_file_settings, _with_languages, _MODEL_ID, _parse_skills, _KNOWN_FOLDERS,
_known_folder). No network, no real keys: key-like strings are built by concatenation."""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from jarvis_voice import approval, attached, config, local_only, safety
from jarvis_voice.config import ConfigError, parse_app_config

FAKE = "fake-" + "key"


def payload(**extra):
    base = {
        "mode": "custom",
        "voice": "live",
        "keys": {"gemini": FAKE + "-g", "anthropic": FAKE + "-a"},
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
        "character": {"id": "", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."},
    }
    base.update(extra)
    return base


def cloud_payload(**cloud):
    data = {"url": "https://gw.example.com", "token": "tok" + "en", "brain_model": "claude-sonnet-5", "brain_provider": "anthropic"}
    data.update(cloud)
    return payload(mode="cloud", keys={}, brain={}, cloud=data)


class _Clean(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.settings_file = Path(self.folder.name) / "settings.toml"
        patches = [
            mock.patch.object(config, "SETTINGS_FILE", self.settings_file),
            mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": os.path.join(self.folder.name, "home")}),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def tearDown(self):
        config.clear_app_config()
        local_only.set_active(False)
        safety.set_user_blocked([])
        approval.set_mode("full-trust")
        attached.set_active(False)
        self.folder.cleanup()

    def write(self, text: str) -> None:
        self.settings_file.write_text(text, encoding="utf-8")


class ConstantsTest(unittest.TestCase):
    def test_enums_and_limits(self):
        self.assertEqual(config.PROVIDERS, ("anthropic", "gemini", "groq", "openrouter", "ollama"))
        self.assertEqual(config.AGENT_PROVIDERS, ("anthropic", "openrouter", "gemini", "ollama"))
        self.assertEqual(config.MODES, ("cloud", "custom"))
        self.assertEqual(config.VOICE_ENGINES, ("live", "tts"))
        self.assertEqual(config.SPEECH_MODES, ("cloud", "offline", "auto"))
        self.assertEqual(config.SCREEN_AIMS, ("off", "claude", "uitars"))
        self.assertEqual(config.THINKING_LEVELS, ("low", "medium", "high"))
        self.assertEqual(config.CLOUD_PROVIDER, "cloud")
        self.assertEqual(config.MAX_FALLBACK_RUNGS, 3)
        self.assertEqual(config.MAX_TOOLS, 48)
        self.assertEqual((config.AUDIO_IN_SAMPLE_RATE, config.AUDIO_OUT_SAMPLE_RATE), (16000, 24000))
        self.assertEqual(config.LIVE_CONSENT_VERSION, 1)
        self.assertEqual(config.SAVE_SKILL_TOOL, "save_skill")
        self.assertEqual(config.MEMORY_TOOL_NAMES, frozenset({"memory", "recall", "remember", "follow_up"}))
        self.assertIn("click_element", config.SCREEN_TOOL_NAMES)
        self.assertEqual(len(config.SCREEN_TOOL_NAMES), 15)

    def test_model_id_pattern(self):
        self.assertTrue(config._MODEL_ID.fullmatch("anthropic/claude-haiku-5.5:free@x"))
        self.assertFalse(config._MODEL_ID.fullmatch("bad model"))

    def test_cues(self):
        self.assertTrue(config.is_opening_cue("  " + config.GREETING_CUE))
        self.assertTrue(config.is_opening_cue(config.RESUME_CUE))
        self.assertTrue(config.GREETING_CUE.startswith(config.OPENING_CUE_PREFIX))
        self.assertFalse(config.is_opening_cue("hello"))
        self.assertFalse(config.is_opening_cue(None))


class KeysAndBrainsTest(unittest.TestCase):
    def test_keys_never_in_repr(self):
        keys = config.Keys(gemini="SECRET" + "1", anthropic="SECRET" + "2")
        self.assertNotIn("SECRET", repr(keys))
        self.assertEqual(keys.for_brain("anthropic"), "SECRET2")
        self.assertEqual(keys.for_brain("ollama"), "")
        self.assertNotIn("tok", repr(config.Cloud(token="tok" + "en")))

    def test_brain_access_and_agent_capable(self):
        keys = config.Keys(openrouter=FAKE)
        self.assertEqual(config.brain_access(config.Brain(provider="ollama", url="http://h:1"), keys), "http://h:1")
        self.assertEqual(config.brain_access(config.Brain(provider="openrouter"), keys), FAKE)
        self.assertTrue(config.agent_capable(config.Brain(provider="openrouter", model="Anthropic/claude-x")))
        self.assertFalse(config.agent_capable(config.Brain(provider="openrouter", model="openai/gpt")))
        self.assertFalse(config.agent_capable(config.Brain(provider="groq")))
        self.assertTrue(config.agent_capable(config.Brain(provider="gemini")))
        self.assertTrue(config.openrouter_claude("anthropic/claude-haiku-5.5"))

    def test_ollama_url_cleaning(self):
        self.assertEqual(config.ollama_url(""), "")
        self.assertEqual(config.ollama_url(None), "")
        self.assertEqual(config.ollama_url(" http://192.168.1.5:11434/v1/ "), "http://192.168.1.5:11434")
        self.assertEqual(config.ollama_url("https://box.lan/ollama/"), "https://box.lan/ollama")
        for bad in ("ftp://h", "http://u:p@h:1", "http://h/?q=1", "http://h:99999", "http://h#x", "http://h_x"):
            with self.assertRaises(ConfigError) as caught:
                config.ollama_url(bad)
            self.assertEqual(caught.exception.code, "ollama_bad_url")


class ThinkingParamsTest(unittest.TestCase):
    def test_agent_thinking(self):
        self.assertEqual(config.agent_thinking("claude-haiku-5-5", "low"), {"type": "disabled"})
        self.assertIsNone(config.agent_thinking("claude-haiku-5-5", "high"))
        self.assertIsNone(config.agent_thinking("claude-sonnet-5-5", "low"))

    def test_claude_thinking(self):
        self.assertIsNone(config.claude_thinking("claude-opus-5-5", "low"))
        self.assertIsNone(config.claude_thinking("fable-1", "high"))
        self.assertEqual(config.claude_thinking("claude-sonnet-5-5", "low"), {"type": "between_tools"})
        self.assertEqual(config.claude_thinking("claude-haiku-5-5", "low"), {"type": "disabled"})
        self.assertEqual(config.claude_thinking("claude-haiku-5-5", "medium"), {"type": "adaptive"})
        self.assertEqual(config.claude_thinking("claude-sonnet-4-5", "high"), {"type": "disabled"})

    def test_claude_extra(self):
        self.assertEqual(config.claude_extra("claude-haiku-4-5", "low"), {})
        self.assertEqual(config.claude_extra("claude-haiku-5-5", "high"), {"output_config": {"effort": "high"}})

    def test_gemini_groq_openrouter(self):
        self.assertIsNone(config.gemini_thinking("gemini-3.8-flash", "low"))
        self.assertEqual(config.gemini_thinking("gemini-2.5-flash", "medium"), {"thinking_budget": 1024})
        self.assertEqual(config.gemini_thinking("gemini-2.5-flash", "high"), {"thinking_budget": -1})
        self.assertIsNone(config.gemini_thinking("gemini-3.1-pro-preview", "medium"))
        self.assertEqual(config.gemini_thinking("gemini-3.1-pro-preview", "high"), {"thinking_level": "high"})
        self.assertEqual(config.gemini_thinking("gemini-3.8-flash", "medium"), {"thinking_level": "medium"})
        self.assertEqual(config.groq_reasoning("openai/gpt-oss-120b", "low"), "low")
        self.assertEqual(config.groq_reasoning("qwen-2", "low"), "none")
        self.assertEqual(config.groq_reasoning("qwen-2", "high"), "default")
        self.assertIsNone(config.groq_reasoning("llama-3.3", "low"))
        self.assertEqual(config.openrouter_reasoning("medium"), {"effort": "medium"})


class PayloadTest(_Clean):
    def test_blocked_commands_are_cleaned(self):
        app = parse_app_config(payload(blocked_commands=["  rm   -rf  ", "x", "rm -rf", 5, "y" * 121, *[f"p{i}" for i in range(60)]]))
        self.assertEqual(app.blocked_commands[0], "rm -rf")
        self.assertNotIn("x", app.blocked_commands)
        self.assertEqual(app.blocked_commands.count("rm -rf"), 1)
        self.assertTrue(all(2 <= len(p) <= 120 for p in app.blocked_commands))
        self.assertLessEqual(len(app.blocked_commands), 50)
        self.assertEqual(parse_app_config(payload(blocked_commands="rm")).blocked_commands, [])

    def test_screen_switches_need_aim_and_exact_true(self):
        off = parse_app_config(payload(screen={"aim": "off", "walkthrough": True, "draw": True}))
        self.assertFalse(off.screen_walkthrough or off.screen_draw)
        on = parse_app_config(payload(screen={"aim": "claude", "walkthrough": True, "draw": 1, "pointer_preview": True, "element_table": True, "text_lane": True}))
        self.assertTrue(on.screen_walkthrough and on.screen_pointer_preview and on.screen_element_table)
        self.assertFalse(on.screen_draw)
        self.assertFalse(on.screen_text_lane)  # only for an Ollama brain
        lane = parse_app_config(payload(brain={"provider": "ollama", "model": "qwen3", "url": "http://127.0.0.1:11434"}, screen={"aim": "claude", "text_lane": True}))
        self.assertTrue(lane.screen_text_lane)
        self.assertEqual(lane.brain.url, "http://127.0.0.1:11434")

    def test_bad_screen_aim(self):
        with self.assertRaises(ConfigError) as caught:
            parse_app_config(payload(screen={"aim": "eyes"}))
        self.assertEqual(caught.exception.code, "bad_config")

    def test_live_mode_needs_consent(self):
        self.assertFalse(parse_app_config(payload(live_mode=True)).live_mode)
        self.assertFalse(parse_app_config(payload(live_mode=True, live_consent=2)).live_mode)
        self.assertTrue(parse_app_config(payload(live_mode=True, live_consent=config.LIVE_CONSENT_VERSION)).live_mode)

    def test_approvals_mode(self):
        self.assertEqual(parse_app_config(payload()).approvals_mode, "full-trust")
        asked = parse_app_config(payload(approvals_mode="ask", approve_irreversible=True))
        self.assertEqual(asked.approvals_mode, "ask")
        self.assertTrue(asked.approve_irreversible)
        trust = parse_app_config(payload(approvals_mode="full-trust", approve_irreversible=True))
        self.assertFalse(trust.approve_irreversible)
        old = parse_app_config(payload(approve_irreversible=True))  # older app, no mode
        self.assertEqual(old.approvals_mode, "ask")

    def test_small_fields(self):
        app = parse_app_config(payload(offline_ears="SMALL", images={"model": "imagen-4"}, attached_files=True, summary_local=True))
        self.assertEqual(app.offline_ears, "small")
        self.assertEqual(app.image_model, "imagen-4")
        self.assertTrue(app.attached_files and app.summary_local)
        app = parse_app_config(payload(offline_ears="huge", images={"model": "a/b"}, attached_files="yes"))
        self.assertEqual(app.offline_ears, "base")
        self.assertEqual(app.image_model, "")
        self.assertFalse(app.attached_files)

    def test_speech_mode(self):
        self.assertEqual(parse_app_config(payload()).speech, "cloud")
        self.assertEqual(parse_app_config(payload(speech="AUTO")).speech, "auto")
        with self.assertRaises(ConfigError):
            parse_app_config(payload(speech="radio"))
        with mock.patch.object(config, "offline_speech_problem", return_value="missing"):
            with self.assertRaises(ConfigError) as caught:
                parse_app_config(payload(speech="offline"))
        self.assertEqual(caught.exception.code, "offline_models_missing")
        self.assertIn("Offline speech is not available: missing", str(caught.exception))

    def test_fallback_and_strong_brain(self):
        rungs = [
            {"provider": "anthropic", "model": "claude-haiku-5-5"},  # the main brain again
            {"provider": "groq", "model": "llama"},  # not an agent brain
            {"provider": "gemini", "model": "gemini-3.8-flash"},
            {"provider": "openrouter", "model": "anthropic/claude-sonnet-5.5"},  # no key
            {"provider": "ollama", "model": "qwen3", "url": "http://10.0.0.2:11434"},
            {"provider": "ollama", "model": "qwen3", "url": "ftp://x"},
            {"provider": "anthropic", "model": "claude-opus-5-5"},
            {"provider": "anthropic", "model": "claude-sonnet-5-5"},  # past the 3-rung limit
        ]
        app = parse_app_config(payload(fallback=rungs, strong_brain="Gemini"))
        self.assertEqual([(r.provider, r.model) for r in app.fallback], [("gemini", "gemini-3.8-flash"), ("ollama", "qwen3"), ("anthropic", "claude-opus-5-5")])
        self.assertEqual(app.fallback[0].thinking, "low")
        self.assertEqual(app.strong_brain, "gemini")
        self.assertEqual(parse_app_config(payload(strong_brain="groq")).strong_brain, "")
        cloud = parse_app_config(cloud_payload())
        self.assertEqual(cloud.fallback, [])
        self.assertEqual(cloud.brain.provider, "cloud")
        self.assertEqual(cloud.brain.model, "claude-sonnet-5")

    def test_cloud_fields(self):
        app = parse_app_config(cloud_payload(url="https://gw.example.com/", transcribe=True, brain_provider="OpenAI"))
        self.assertEqual(app.cloud.url, "https://gw.example.com")
        self.assertTrue(app.cloud.transcribe)
        self.assertEqual(app.cloud.brain_provider, "openai")
        self.assertEqual(app.cloud.purpose, "voice_beta_brain")
        for bad, code in (({"url": "gw"}, "bad_config"), ({"token": ""}, "cloud_signin"), ({"brain_model": ""}, "bad_config"), ({"brain_provider": "x"}, "bad_config")):
            with self.assertRaises(ConfigError) as caught:
                parse_app_config(cloud_payload(**bad))
            self.assertEqual(caught.exception.code, code)

    def test_agent_tool_schema_is_converted(self):
        tool = {"name": "web_search", "description": "Search", "parameters": {"type": "OBJECT", "properties": {"q": {"type": "STRING"}}}}
        app = parse_app_config(payload(agent={"tools": [tool, {"name": "bare", "description": "d", "parameters": {"type": "ARRAY"}}]}))
        self.assertEqual(app.agent.tools[0].schema, {"type": "object", "properties": {"q": {"type": "string"}}})
        self.assertEqual(app.agent.tools[1].schema, {"type": "object", "properties": {}})
        with self.assertRaises(ConfigError):
            parse_app_config(payload(agent={"tools": [{"name": "x" * 3, "description": ""}]}))
        with self.assertRaises(ConfigError):
            parse_app_config(payload(agent={"tools": [{"name": "Bad", "description": "d"}]}))
        many = [{"name": f"t{i:02d}", "description": "d"} for i in range(config.MAX_TOOLS + 1)]
        with self.assertRaises(ConfigError):
            parse_app_config(payload(agent={"tools": many}))

    def test_agent_session_and_greet(self):
        uuid = "0123ABCD-0123-0123-0123-0123456789AB"
        app = parse_app_config(payload(agent={"session": uuid, "greet": False, "memory_card": True}))
        self.assertEqual(app.agent.session, uuid.lower())
        self.assertFalse(app.agent.greet)
        self.assertTrue(app.agent.memory_card)
        app = parse_app_config(payload(agent={"session": "not-a-uuid", "memory_dir": "relative/dir"}))
        self.assertEqual(app.agent.session, "")
        self.assertEqual(app.agent.memory_dir, "")
        self.assertTrue(app.agent.greet)

    def test_memory_dir_gets_a_trailing_separator(self):
        app = parse_app_config(payload(agent={"memory_dir": self.folder.name}))
        self.assertTrue(app.agent.memory_dir.endswith(os.sep))

    def test_character_fields(self):
        app = parse_app_config(payload(character={"id": "MALE_JARVIS", "name": "J", "gender": "Female", "prompt": "p", "app_name": "Nova", "tools": ["nonsense-word"]}))
        self.assertEqual(app.character.id, "male_jarvis")
        self.assertEqual(app.character.gender, "female")
        self.assertEqual(app.character.app_name, "Nova")
        self.assertEqual(app.character.tools, ())
        self.assertEqual(parse_app_config(payload()).character.app_name, "Jarvis")


class SettingsFileTest(_Clean):
    def test_errors_name_the_bad_line(self):
        cases = {
            "[nope]\nx = 1\n": "settings.toml: [nope] is not a section",
            "[ears]\nnot_a_key = 1\n": "settings.toml: 'not_a_key' is not a setting in [ears]",
            "[guards]\nlanguages = ['bn-BD']\n": "settings.toml: 'languages' is not a setting in [guards]",
            '[voice]\nscript = "latin"\n': "settings.toml: voice.script 'latin' — write bengali or roman",
            '[screen]\npointing = "dots"\n': "settings.toml: screen.pointing 'dots' — write auto, pixels or grid",
        }
        for text, message in cases.items():
            self.write(text)
            with self.assertRaises(ConfigError) as caught:
                config._file_settings()
            self.assertEqual(caught.exception.code, "bad_settings_file")
            self.assertEqual(str(caught.exception), message)

    def test_sections_map_to_settings(self):
        self.write('[brain]\nmax_tokens = 900\n[agent]\nmax_steps = 7\n[screen]\nmax_dim = 1000\n[ears]\nlanguages = ["en-US"]\nclip_languages = ["en-US", "fr-FR"]\n')
        settings = config._file_settings()
        self.assertEqual(settings.limits.max_tokens, 900)
        self.assertEqual(settings.agent_limits.max_steps, 7)
        self.assertEqual(settings.screen_limits.max_dim, 1000)
        self.assertEqual(settings.guards.languages, ["en-US", "fr-FR"])

    def test_defaults_without_a_file(self):
        settings = config._file_settings()
        self.assertEqual(settings.ears.model, "gemini-3.5-transcribe-live")
        self.assertEqual(settings.ears.languages, [])
        self.assertEqual(settings.voice.male_voice, "Charon")
        self.assertEqual(settings.session.idle_timeout_secs, 2400.0)
        self.assertEqual(settings.screen_limits.risky_clicks, "off")
        self.assertEqual(settings.mode, "custom")
        self.assertEqual(settings.guards.languages, ["bn-BD", "en-US"])

    def test_app_switches_override_the_file(self):
        self.write("[screen]\nwalkthrough = true\ndraw = true\n")
        settings = config.set_app_config(payload())
        self.assertFalse(settings.screen_limits.walkthrough)
        self.assertFalse(settings.screen_limits.draw)

    def test_with_languages(self):
        settings = config._file_settings()
        config._with_languages(settings, [])
        self.assertEqual(settings.extra_languages, [])
        self.assertEqual(settings.ears.languages, [])  # empty hint list stays empty


class SettingsPropertiesTest(_Clean):
    def settings(self, **extra):
        return config.set_app_config(payload(**extra))

    def test_push_to_talk_and_clip_ears(self):
        s = self.settings(listen="ptt", clip=True)
        self.assertTrue(s.push_to_talk and s.clip_ears)
        self.assertFalse(self.settings(listen="PTT", clip=True).push_to_talk)
        self.assertFalse(self.settings(listen="ptt", clip=True, keys={"anthropic": FAKE}).clip_ears)
        cloud = config.set_app_config({**cloud_payload(), "listen": "ptt", "clip": True})
        self.assertFalse(cloud.clip_ears)

    def test_voice_name_and_model(self):
        s = self.settings()
        self.assertEqual(s.voice_name, "Charon")
        self.assertEqual(s.voice_model, s.voice.live_model)
        f = self.settings(voice="tts", character={"name": "A", "gender": "female", "prompt": "p"})
        self.assertEqual(f.voice_name, "Aoede")
        self.assertEqual(f.voice_model, f.voice.model)
        self.assertEqual(config.set_app_config(cloud_payload()).voice_model, "jarvis-cloud")

    def test_uses_floor_needs_stay_quiet(self):
        self.assertFalse(self.settings().uses_floor)
        self.assertTrue(self.settings(stay_quiet=True).uses_floor)
        self.assertEqual(config.floor_rules(self.settings()), "")
        rules = config.floor_rules(self.settings(stay_quiet=True, character={"name": "Nova", "gender": "male", "prompt": "p"}))
        self.assertIn('"Nova" or "Jarvis"', rules)

    def test_screen_pointing(self):
        with mock.patch.object(config, "screen_hands_here", return_value=True):
            self.assertEqual(self.settings(screen={"aim": "claude"}).screen_pointing, "claude")
            gem = self.settings(brain={"provider": "gemini", "model": "gemini-3.8-flash"}, keys={"gemini": FAKE}, screen={"aim": "claude"})
            self.assertEqual(gem.screen_pointing, "grid")
            self.assertEqual(self.settings(screen={"aim": "uitars"}).screen_pointing, "uitars")
            self.write('[screen]\npointing = "grid"\n')
            self.assertEqual(self.settings(screen={"aim": "claude"}).screen_pointing, "grid")
            self.write('[screen]\npointing = "pixels"\n')
            self.assertEqual(gem.screen_pointing, "grid")  # computed on the earlier settings object
            gem2 = self.settings(brain={"provider": "gemini", "model": "gemini-3.8-flash"}, keys={"gemini": FAKE}, screen={"aim": "claude"})
            self.assertEqual(gem2.screen_pointing, "claude")

    def test_missing_keys(self):
        self.assertEqual(config.missing_keys(self.settings(keys={})), ["gemini", "anthropic"])
        ollama = self.settings(keys={"gemini": FAKE}, brain={"provider": "ollama", "model": "m", "url": ""})
        self.assertEqual(config.missing_keys(ollama), ["ollama"])
        self.assertEqual(config.missing_keys(config.set_app_config(cloud_payload())), [])
        s = self.settings(keys={"anthropic": FAKE})
        s.speech = "offline"
        self.assertEqual(config.missing_keys(s), [])
        self.assertFalse(config.speech_needs_gemini(s))

    def test_public_shape(self):
        public = self.settings().public()
        self.assertEqual(set(public), {"mode", "brain", "character", "voice", "ears", "keys", "cloud", "agent", "screen", "floor", "listen", "life", "skills", "speech", "local_only", "notes"})
        self.assertEqual(public["keys"], {"gemini": True, "gemini_backup": False, "anthropic": True, "groq": False, "openrouter": False})
        self.assertNotIn(FAKE, repr(public))

    def test_load_settings_needs_a_config(self):
        config.clear_app_config()
        self.assertFalse(config.has_app_config())
        with self.assertRaises(ConfigError) as caught:
            config.load_settings()
        self.assertEqual(caught.exception.code, "no_config")
        self.assertEqual(str(caught.exception), "The app has not sent a config yet")
        self.settings()
        self.assertTrue(config.has_app_config())
        self.assertEqual(config.load_settings().brain.model, "claude-haiku-5-5")

    def test_set_app_config_applies_engine_wide_state(self):
        self.settings(blocked_commands=["format disk"], approvals_mode="ask")
        self.assertEqual(approval.parse_mode("ask"), "ask")
        with mock.patch.object(safety, "set_user_blocked") as blocked, mock.patch.object(approval, "set_mode") as mode:
            self.settings(blocked_commands=["format disk"], approvals_mode="ask")
        blocked.assert_called_with(["format disk"])
        mode.assert_called_with("ask")


class PromptsTest(_Clean):
    def test_app_named(self):
        settings = config.set_app_config(payload(character={"name": "x", "gender": "male", "prompt": "p", "app_name": "Nova"}))
        text = "Jarvis opens Jarvis.exe in Jarvis Data and %APPDATA%\\Jarvis\\x; JarvisBot"
        self.assertEqual(config.app_named(text, settings), "Nova opens Jarvis.exe in Jarvis Data and %APPDATA%\\Jarvis\\x; JarvisBot")
        self.assertEqual(config.app_named("Jarvis", object()), "Jarvis")

    def test_opening_cue_and_history(self):
        s = config.set_app_config(payload())
        s.life = None
        self.assertEqual(config.opening_cue(s), config.GREETING_CUE)
        self.assertEqual(config.opening_cue(s, resumed=True), config.RESUME_CUE)
        self.assertEqual(config.history_prompt(s), "")
        turns = [{"role": "user" if i % 2 == 0 else "assistant", "text": f"line {i} " + "w" * 300} for i in range(14)]
        s = config.set_app_config(payload(agent={"history": turns, "user_name": "Ali"}))
        s.life = None
        self.assertEqual(config.opening_cue(s), config.RESUME_CUE)
        text = config.history_prompt(s)
        self.assertTrue(text.startswith("## Earlier in this conversation\n\n"))
        self.assertIn("Ali: line 0 ", text)
        self.assertIn("You: line 1 ", text)
        # Claude keeps every line whole; another brain shortens all but the latest 12.
        self.assertNotIn("…", text)
        g = config.set_app_config(payload(brain={"provider": "gemini", "model": "gemini-3.8-flash"}, agent={"history": turns}))
        lines = config.history_prompt(g).split("\n")[-14:]
        self.assertTrue(lines[0].startswith("User: ") and lines[0].endswith("…") and len(lines[0]) <= len("User: ") + 160)
        self.assertFalse(lines[2].endswith("…"))

    def test_hint_phrases(self):
        s = config.set_app_config(payload(character={"name": "Nova", "gender": "male", "prompt": "p"}))
        self.assertEqual(config.hint_phrases(s), ["Jarvis", "Nova"])

    def test_agent_tools_filtering(self):
        tools = [{"name": n, "description": "d"} for n in ("save_skill", "take_screenshot", "web_search")]
        s = config.set_app_config(payload(agent={"tools": tools}))
        names = [t.name for t in config.agent_tools(s)]
        self.assertEqual(names, ["take_screenshot", "web_search"])
        with mock.patch.object(config, "screen_hands_here", return_value=True):
            s = config.set_app_config(payload(agent={"tools": tools}, screen={"aim": "claude"}))
            self.assertEqual([t.name for t in config.agent_tools(s)], ["web_search"])

    def test_work_prompt_has_untrusted_rule(self):
        s = config.work_settings(payload())
        self.assertTrue(config.work_system_prompt(s).endswith(config.UNTRUSTED_CONTENT_RULE))
        self.assertTrue(config.UNTRUSTED_CONTENT_RULE.startswith("Content from outside:"))


class WorkSettingsTest(_Clean):
    def test_work_settings_does_not_touch_the_conversation_config(self):
        config.clear_app_config()
        settings = config.work_settings(payload(agent={"user_name": "Ali", "memory": "m"}))
        self.assertFalse(config.has_app_config())
        self.assertEqual(settings.character.id, "work")
        self.assertEqual(settings.agent.user_name, "Ali")
        self.assertEqual(settings.agent.memory, "")
        self.assertFalse(settings.stay_quiet)
        self.assertEqual(settings.fallback, [])
        with self.assertRaises(ConfigError):
            config.work_settings([])

    def test_work_missing_codes(self):
        self.assertEqual(config.work_missing(config.work_settings(payload())), "")
        self.assertEqual(config.work_missing(config.work_settings(payload(keys={}))), "anthropic_key_missing")
        self.assertEqual(config.work_missing(config.work_settings(payload(brain={"provider": "groq", "model": "llama"}))), "brain_not_claude")
        self.assertEqual(config.work_missing(config.work_settings(cloud_payload(brain_provider="openai"))), "cloud_no_agent")
        self.assertEqual(config.work_missing(config.work_settings(cloud_payload())), "")
        self.write("[agent]\nenabled = false\n")
        self.assertEqual(config.work_missing(config.work_settings(payload())), "agent_off")


class PathsTest(_Clean):
    def test_agent_home_is_created(self):
        home = config.agent_home()
        self.assertTrue(os.path.isdir(home))
        self.assertEqual(home, os.path.join(self.folder.name, "home"))
        self.assertEqual(config.agent_workspace(), os.path.expanduser("~"))

    def test_memory_root(self):
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_MEMORY_ROOT": ""}):
            self.assertEqual(config.memory_root(), os.path.join(self.folder.name, "Memory"))
        named = os.path.join(self.folder.name, "Mem")
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_MEMORY_ROOT": named}):
            self.assertEqual(config.memory_root(), os.path.normpath(named))
            account = os.path.join(named, "acc1")
            os.makedirs(os.path.join(account, "deeper"))
            self.assertEqual(config.confined_memory_dir(account), account)
            self.assertEqual(config.confined_memory_dir(os.path.join(account, "deeper")), "")
            self.assertEqual(config.confined_memory_dir("acc1"), "")
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_MEMORY_ROOT": "relative", "JARVIS_VOICE_AGENT_HOME": ""}):
            self.assertEqual(config.memory_root(), "")

    def test_known_folder_fallback(self):
        self.assertEqual(set(config._KNOWN_FOLDERS), {"Desktop", "Documents", "Downloads"})
        if os.name != "nt":
            self.assertEqual(config._known_folder("{x}", "/fallback"), "/fallback")
        else:
            self.assertEqual(config._known_folder("{00000000-0000-0000-0000-000000000000}", "C:\\fallback"), "C:\\fallback")

    def test_offline_paths(self):
        with mock.patch.dict(os.environ, {config.OFFLINE_MODELS_ENV: self.folder.name}):
            self.assertEqual(config.offline_models_dir(), Path(self.folder.name))
        problem = config.offline_speech_problem(Path(self.folder.name))
        self.assertTrue(problem)  # an empty folder can never run offline speech
        self.assertEqual(config.add_addon_site({config.ADDON_SITE_ENV: ""}), "")
        self.assertEqual(config.add_addon_site({config.ADDON_SITE_ENV: os.path.join(self.folder.name, "nope")}), "")

    def test_parse_skills_refuses_a_fake_plugin(self):
        self.assertFalse(config._parse_skills({"plugin": self.folder.name, "names": ["a"]}).on)
        plugin = Path(self.folder.name) / "plug"
        (plugin / "skills").mkdir(parents=True)
        (plugin / ".claude-plugin").mkdir()
        (plugin / ".claude-plugin" / "plugin.json").write_text('{"name": "jarvis"}', encoding="utf-8")
        skills = config._parse_skills({"plugin": str(plugin), "names": ["weekly-report", "Bad Name", "weekly-report"], "version": "v1", "saveViaApp": True, "dir": self.folder.name})
        self.assertTrue(skills.on)
        self.assertEqual(skills.qualified, ["jarvis:weekly-report"])
        self.assertEqual(skills.version, "v1")
        self.assertTrue(skills.via_app)
        self.assertIn(os.path.join(str(plugin), "skills"), skills.locked_dirs)


class FileValueTypesTest(_Clean):
    """Owner finding: settings.toml values were set as given. A wrong type now logs once and keeps the default."""

    def test_wrong_types_fall_back_to_the_default_and_log_once(self):
        from loguru import logger

        defaults = config.Settings()
        self.write('[screen]\nmax_dim = "big"\n[brain]\nmax_tokens = true\n[session]\nidle_timeout_secs = "soon"\n[ears]\nlanguages = "en-US"\n')
        lines: list[str] = []
        sink = logger.add(lambda message: lines.append(str(message)), level="WARNING", format="{message}")
        try:
            settings = config._file_settings()
            config._file_settings()
        finally:
            logger.remove(sink)
        self.assertEqual(settings.screen_limits.max_dim, defaults.screen_limits.max_dim)
        self.assertEqual(settings.limits.max_tokens, defaults.limits.max_tokens)
        self.assertEqual(settings.session.idle_timeout_secs, defaults.session.idle_timeout_secs)
        self.assertEqual(settings.ears.languages, defaults.ears.languages)
        self.assertEqual(sum("screen.max_dim" in line for line in lines), 1, lines)
        self.assertEqual(sum("brain.max_tokens" in line for line in lines), 1, lines)

    def test_right_types_are_kept(self):
        self.write("[screen]\nmax_dim = 1000\n[session]\nidle_timeout_secs = 60\n")
        settings = config._file_settings()
        self.assertEqual(settings.screen_limits.max_dim, 1000)
        self.assertEqual(settings.session.idle_timeout_secs, 60)

    def test_the_shipped_settings_file_has_no_wrong_type(self):
        shipped = Path(__file__).resolve().parent.parent / "settings.toml"
        self.write(shipped.read_text(encoding="utf-8"))
        with mock.patch.object(config, "_warn_file_type") as warned:
            config._file_settings()
        warned.assert_not_called()


if __name__ == "__main__":
    unittest.main()
