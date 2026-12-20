"""Roamies ideas plan R9 / R10 / R11 in the engine: Lite mode (lite.py), a local model that cannot
see (sight.py) and a retired model (brain_ladder.model_missing / nearest_listed / note_missing).

Fakes only: no CLI process, no network, no real model.

    voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice -p "test_roamies_models.py"
"""

from __future__ import annotations

import base64
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jarvis_voice import brain_ladder, config, hostos, lite, local_only, sight  # noqa: E402
from tests.test_lean import APP_TOOLS, ClearCache  # noqa: E402

OLLAMA_URL = "http://127.0.0.1:9"
# The full tool list a renderer sends, a little wider than test_lean's (screen, camera, apps, cards).
TOOLS = [
    *({"name": t.name, "description": t.description, "parameters": t.schema} for t in APP_TOOLS),
    {"name": "show_screen", "description": "Show the screen.", "parameters": {"type": "object", "properties": {}}},
    {"name": "look_at_camera", "description": "Look through the camera.", "parameters": {"type": "object", "properties": {}}},
    {"name": "operate_app", "description": "Operate an app.", "parameters": {"type": "object", "properties": {}}},
    {"name": "forget", "description": "Forget a memory.", "parameters": {"type": "object", "properties": {}}},
    {"name": "context_reminder", "description": "Remind in a context.", "parameters": {"type": "object", "properties": {}}},
]
PICTURES = {"take_screenshot", "show_screen", "look_at_camera"}
LEFT_OUT_BY_LITE = {"show_visual", "open_info_panel", "clipboard_write", "take_screenshot", "media_control", "play_media",
                    "clipboard_read", "show_screen", "look_at_camera", "operate_app"}
KEPT_BY_LITE = {"send_notification", "web_search", "manage_notes", "manage_tasks", "follow_up", "recall", "remember",
                "forget", "context_reminder"}


def _payload(provider: str = "anthropic", aim: str = "off", fallback: list | None = None, **brain_extra) -> dict:
    if provider == "ollama":
        brain = {"provider": "ollama", "model": "qwen3:4b-instruct", "thinking": "low", "url": OLLAMA_URL}
    else:
        brain = {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"}
    brain.update(brain_extra)
    return {
        "mode": "custom", "voice": "live", "brain": brain,
        "character": {"id": "male_jarvis", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."},
        "keys": {"gemini": "g", "anthropic": "sk-test"},
        "agent": {"tools": TOOLS, "user_name": "Alex"},
        "screen": {"aim": aim},
        **({"fallback": fallback} if fallback else {}),
    }


def _settings(provider: str = "anthropic", aim: str = "off", fallback: list | None = None, **brain_extra):
    with mock.patch.object(config, "_with_life", lambda settings: settings):
        return config.set_app_config(_payload(provider, aim, fallback, **brain_extra))


def _fake_server(name: str, version: str = "", tools: list | None = None) -> dict:
    """Stands in for create_sdk_mcp_server where lite.py / sight.py build a server: the tool names stay readable."""
    return {"fake": True, "name": name, "tools": [tool.name for tool in tools or []], "objects": list(tools or [])}


def _brain(settings):
    from jarvis_voice import pipeline
    from jarvis_voice.bridge import AppChannel, ToolBridge

    home = tempfile.mkdtemp()
    try:
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": home}):
            channel = AppChannel()
            return pipeline.build_agent_llm(settings, channel, ToolBridge(channel))._brain
    finally:
        shutil.rmtree(home, True)


def _names(config_) -> set[str]:
    return {tool.name for tool in config_.app_tools}


class ParseTests(unittest.TestCase):
    def test_lite_and_sight_only_on_exact_booleans(self) -> None:
        on = config._parse_app_config(_payload("ollama", lite=True, sees_images=False)).brain
        self.assertTrue(on.lite)
        self.assertIs(on.sees_images, False)
        loose = config._parse_app_config(_payload("ollama", lite="true", sees_images="no")).brain
        self.assertFalse(loose.lite)
        self.assertIsNone(loose.sees_images)
        plain = config._parse_app_config(_payload("anthropic")).brain
        self.assertFalse(plain.lite)
        self.assertIsNone(plain.sees_images)


class LiteSessionTests(ClearCache):
    """The engine really takes the tools out of the session (R9)."""

    def test_lite_off_keeps_the_full_session(self) -> None:
        brain = _brain(_settings("anthropic"))
        cfg = brain._config
        self.assertFalse(cfg.lite)
        self.assertIn(hostos.SHELL_TOOL, cfg.builtin_tools)
        self.assertTrue(LEFT_OUT_BY_LITE <= _names(cfg))
        self.assertNotIn(lite.LITE_RULE, cfg.system_prompt)

    def test_lite_on_keeps_only_chat_reminders_memory_and_web_search(self) -> None:
        # Screen hands on (aim "claude"): Lite mode still leaves the screen out.
        brain = _brain(_settings("anthropic", "claude", lite=True))
        cfg = brain._config
        self.assertTrue(cfg.lite)
        self.assertEqual(set(cfg.builtin_tools), set(lite.LITE_BUILTIN_TOOLS))
        for gone in (hostos.SHELL_TOOL, "Write", "Edit", "Read", "Glob", "Grep"):
            self.assertNotIn(gone, cfg.builtin_tools)
        self.assertEqual(_names(cfg), KEPT_BY_LITE)
        self.assertIsNone(cfg.images)
        self.assertEqual((cfg.connectors, cfg.tasks, cfg.capabilities, cfg.skills), ([], False, [], []))
        self.assertIn(lite.LITE_RULE, cfg.system_prompt)
        self.assertIsNone(brain._screen)

        options = brain._options()
        self.assertEqual(set(options.tools), set(lite.LITE_BUILTIN_TOOLS))
        servers = set(options.mcp_servers or {})
        for gone in ("computer", "self", "undo", "docs", "images", "research", "browser", "chrome", "tasks", "lean"):
            self.assertNotIn(gone, servers)
        self.assertIn("jarvis", servers)  # the app's kept tools
        self.assertIn(lite.LITE_RULE, options.system_prompt["prompt"])

    def test_a_lean_fallback_cannot_bring_a_left_out_tool_back(self) -> None:
        from jarvis_voice.agent_config import AppTool

        brain = _brain(_settings("anthropic", lite=True))
        cfg = brain._config
        # What agent._go_lean does: the plan's lists replace the session's.
        cfg.builtin_tools = [hostos.SHELL_TOOL, "Write", *lite.LITE_BUILTIN_TOOLS]
        cfg.app_tools = [AppTool(name="take_screenshot", description="d", schema={}), AppTool(name="remember", description="d", schema={})]
        cfg.system_prompt = "a lean prompt"
        options = brain._options()
        self.assertNotIn(hostos.SHELL_TOOL, options.tools)
        self.assertNotIn("Write", options.tools)
        self.assertEqual([tool.name for tool in cfg.app_tools], ["remember"])
        self.assertIn(lite.LITE_RULE, options.system_prompt["prompt"])

    def test_apply_is_safe_twice(self) -> None:
        brain = _brain(_settings("anthropic", lite=True))
        cfg = brain._config
        lite.apply(cfg)
        self.assertEqual(cfg.system_prompt.count(lite.LITE_RULE), 1)

    def test_servers_keeps_only_the_allowed_ones(self) -> None:
        kept = lite.servers({"jarvis": 1, "life": 2, "phone": 3, "memory": 4, "computer": 5, "browser": 6, "ext_x": 7})
        self.assertEqual(set(kept), {"jarvis", "life", "phone", "memory"})


class SightTests(ClearCache):
    """A local model marked "cannot see" gets no picture tools (R10)."""

    def setUp(self) -> None:
        super().setUp()
        # Screen hands are Windows-only (Settings.uses_screen reads os.name): here the rest of that
        # rule holds on every OS, so what sight.py keeps or takes away is checked on Linux and macOS too.
        windows_rule = property(lambda settings: settings.uses_agent and settings.screen_aim != "off")
        patcher = mock.patch.object(config.Settings, "uses_screen", windows_rule)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_unmarked_server_changes_nothing(self) -> None:
        with mock.patch.dict(os.environ, {"JARVIS_LEAN_MODE": "off"}):
            cfg = _brain(_settings("ollama"))._config
        self.assertFalse(cfg.blind)
        self.assertTrue(PICTURES <= _names(cfg))
        self.assertNotIn(sight.SIGHT_RULE, cfg.system_prompt)

    def test_marked_able_to_see_changes_nothing(self) -> None:
        with mock.patch.dict(os.environ, {"JARVIS_LEAN_MODE": "off"}):
            cfg = _brain(_settings("ollama", sees_images=True))._config
        self.assertFalse(cfg.blind)
        self.assertTrue(PICTURES <= _names(cfg))

    def test_text_only_model_gets_no_picture_tools_and_says_so(self) -> None:
        with mock.patch.dict(os.environ, {"JARVIS_LEAN_MODE": "off"}):
            brain = _brain(_settings("ollama", sees_images=False))
        cfg = brain._config
        self.assertTrue(cfg.blind)
        self.assertFalse(PICTURES & _names(cfg))
        self.assertIn("I can't look with this model.", cfg.system_prompt)
        options = brain._options()
        self.assertIn(sight.SIGHT_RULE, options.system_prompt["prompt"])

    def test_text_only_model_gets_no_screen_hands_and_no_browser_screenshot(self) -> None:
        # Screen hands asked for (aim "claude") and the app's browser on: neither may hand the model a picture.
        with mock.patch.dict(os.environ, {"JARVIS_LEAN_MODE": "off", "JARVIS_VOICE_BROWSER": "1"}):
            brain = _brain(_settings("ollama", "claude", sees_images=False))
            self.assertIsNone(brain._screen)
            with mock.patch("jarvis_voice.agent_sdk.create_sdk_mcp_server", _fake_server):
                servers = brain._options().mcp_servers or {}
        self.assertNotIn("computer", servers)
        browser_server = servers.get("browser")
        self.assertIsNotNone(browser_server)
        self.assertTrue(browser_server.get("fake"))
        self.assertNotIn("browse_screenshot", browser_server["tools"])
        self.assertIn("browse_read", browser_server["tools"])
        self.assertFalse(PICTURES & set(servers["jarvis"]["tools"]))

    def test_able_to_see_keeps_screen_hands_and_browser_screenshot(self) -> None:
        with mock.patch.dict(os.environ, {"JARVIS_LEAN_MODE": "off", "JARVIS_VOICE_BROWSER": "1"}):
            brain = _brain(_settings("ollama", "claude", sees_images=True))
            self.assertIsNotNone(brain._screen)
            servers = brain._options().mcp_servers or {}
        self.assertIn("computer", servers)
        self.assertIn("browser", servers)
        self.assertFalse(isinstance(servers["browser"], dict) and servers["browser"].get("fake"))

    def test_a_text_only_spare_goes_blind_when_the_ladder_switches_to_it(self) -> None:
        spare = [{"provider": "ollama", "model": "qwen3:4b-instruct", "url": OLLAMA_URL, "sees_images": False}]
        with mock.patch.dict(os.environ, {"JARVIS_LEAN_MODE": "off", "JARVIS_VOICE_BROWSER": "1"}):
            settings = _settings("anthropic", "claude", fallback=spare)
            self.assertIs(settings.fallback[0].sees_images, False)
            brain = _brain(settings)
            cfg = brain._config
            self.assertEqual(cfg.blind_rungs, (1,))
            # The main brain (Claude) still sees: nothing changes on rung 0 (with screen hands on,
            # take_screenshot is left out as before; the hands take the pictures).
            self.assertFalse(cfg.blind)
            self.assertTrue({"show_screen", "look_at_camera"} <= _names(cfg))
            self.assertIn("computer", brain._options().mcp_servers or {})
            # The Claude brain fails over to the text-only Ollama spare.
            brain._use_rung(1)
            with mock.patch("jarvis_voice.agent_sdk.create_sdk_mcp_server", _fake_server):
                options = brain._options()
        servers = options.mcp_servers or {}
        self.assertTrue(cfg.blind)
        self.assertFalse(PICTURES & _names(cfg))
        self.assertNotIn("computer", servers)
        self.assertNotIn("browse_screenshot", servers["browser"]["tools"])
        self.assertFalse(PICTURES & set(servers["jarvis"]["tools"]))
        self.assertIn(sight.SIGHT_RULE, options.system_prompt["prompt"])

    def test_a_spare_that_can_see_or_is_not_marked_changes_nothing(self) -> None:
        for mark in ({}, {"sees_images": True}, {"sees_images": "no"}):
            spare = [{"provider": "ollama", "model": "qwen3:4b-instruct", "url": OLLAMA_URL, **mark}]
            with mock.patch.dict(os.environ, {"JARVIS_LEAN_MODE": "off"}):
                brain = _brain(_settings("anthropic", fallback=spare))
            self.assertEqual(brain._config.blind_rungs, (), mark)

    def test_no_pictures_takes_a_picture_out_of_any_answer(self) -> None:
        import asyncio

        from claude_agent_sdk import SdkMcpTool

        async def answer(args):
            return {"content": [{"type": "text", "text": "Done."}, {"type": "image", "data": "AAAA", "mimeType": "image/png"}]}

        async def words(args):
            return {"content": [{"type": "text", "text": "Only words."}]}

        tool = sight.no_pictures(SdkMcpTool(name="t", description="d", input_schema={}, handler=answer))
        result = asyncio.run(tool.handler({}))
        self.assertEqual([block["type"] for block in result["content"]], ["text", "text"])
        self.assertEqual(result["content"][-1]["text"], sight.PICTURE_LEFT_OUT)
        plain = sight.no_pictures(SdkMcpTool(name="w", description="d", input_schema={}, handler=words))
        self.assertEqual(asyncio.run(plain.handler({})), {"content": [{"type": "text", "text": "Only words."}]})

    def test_no_look_sentence(self) -> None:
        self.assertEqual(sight.no_look("en"), "I can't look with this model.")
        self.assertEqual(sight.no_look("bn"), sight.NO_LOOK["bn"])
        self.assertTrue(sight.blind(config.Brain(sees_images=False)))
        self.assertFalse(sight.blind(config.Brain()))


class SoulPictureTests(unittest.IsolatedAsyncioTestCase):
    """R10: the awareness soul (soul.py) sends no picture to a local model marked text-only."""

    PNG = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 64).decode("ascii")

    def _payload(self, **brain_extra) -> dict:
        brain = {"provider": "ollama", "model": "qwen3:4b-instruct", "url": OLLAMA_URL, **brain_extra}
        # No memory folder: a thought that passes the picture check stops at "no_memory", before any brain.
        return {"run": "r1", "mode": "moment", "system": "You are the soul.", "prompt": "What do you see?",
                "memory_dir": "", "images": [self.PNG], "config": {"mode": "custom", "voice": "live", "keys": {"gemini": "g"}, "brain": brain}}

    async def test_text_only_model_gets_no_picture(self) -> None:
        from jarvis_voice import soul

        self.assertEqual(await soul.think(self._payload(sees_images=False)), {"ok": False, "code": "cannot_see"})

    async def test_lite_mode_sends_no_screen_picture(self) -> None:
        from jarvis_voice import soul

        self.assertEqual(await soul.think(self._payload(lite=True)), {"ok": False, "code": "lite_mode"})
        # Words only still think (they stop at the memory step here, before any brain).
        words_only = self._payload(lite=True)
        words_only.pop("images")
        self.assertEqual(await soul.think(words_only), {"ok": False, "code": "no_memory"})

    async def test_unmarked_or_seeing_model_is_as_before(self) -> None:
        from jarvis_voice import soul

        for extra in ({}, {"sees_images": True}):
            self.assertEqual(await soul.think(self._payload(**extra)), {"ok": False, "code": "no_memory"}, extra)
        words_only = self._payload(sees_images=False)
        words_only.pop("images")
        self.assertEqual(await soul.think(words_only), {"ok": False, "code": "no_memory"})


class RetiredModelTests(unittest.TestCase):
    """R11: "model not found" is noticed once and the nearest listed model of the same kind is named."""

    def setUp(self) -> None:
        brain_ladder._reset_missing_for_tests()
        self.addCleanup(brain_ladder._reset_missing_for_tests)

    def test_model_missing_reads_the_providers_words(self) -> None:
        gone = brain_ladder.model_missing
        self.assertTrue(gone(404, "not_found_error: model: claude-haiku-4-5", "claude-haiku-4-5"))
        self.assertTrue(gone(None, "There's an issue with the selected model (claude-x). It may not exist", "claude-x"))
        self.assertTrue(gone(400, "The model `gemini-1.5-flash` does not exist or is no longer available", "gemini-1.5-flash"))
        self.assertTrue(gone(404, "models/gemini-1.0-pro is not found for API version v1beta", "gemini-1.0-pro"))
        self.assertTrue(gone(404, "model_not_found: claude-sonnet-4.5 has been retired", "anthropic/claude-sonnet-4.5"))
        self.assertFalse(gone(404, "page not found", "claude-haiku-4-5"))
        self.assertFalse(gone(429, "rate limit", "claude-haiku-4-5"))
        self.assertFalse(gone(None, "", "claude-haiku-4-5"))

    def test_model_missing_does_not_fire_on_a_working_model(self) -> None:
        gone = brain_ladder.model_missing
        model = "claude-sonnet-4-5"
        # Words that sound close but do not say the model is gone (written to probe the matcher, not seen live).
        for text in (
            f"API Error: invalid model response from server ({model})",
            f"deprecated model parameter thinking.budget for {model}",
            f"Requested model {model} is not available in your region",
            f"The model {model} does not support tool use; this model is not supported for tools",
            f"No endpoints found matching your data policy (Free model publication) for {model}",
            f"model {model}: unsupported model feature",
        ):
            self.assertFalse(gone(404, text, model), text)
        # Gone words, but about another model (or no model given): never.
        self.assertFalse(gone(404, "not_found_error: model: claude-opus-4-1", model))
        self.assertFalse(gone(404, "model not here", model))
        self.assertFalse(gone(404, "not_found_error: model: claude-haiku-4-5"))

    def test_nearest_listed_keeps_provider_and_kind(self) -> None:
        self.assertEqual(brain_ladder.nearest_listed("anthropic", "claude-haiku-4-5"), "claude-haiku-5-5")
        self.assertEqual(brain_ladder.nearest_listed("anthropic", "claude-opus-4-1"), "claude-opus-5-5")
        self.assertEqual(brain_ladder.nearest_listed("openrouter", "anthropic/claude-sonnet-4.5"), "anthropic/claude-sonnet-5.5")
        self.assertEqual(brain_ladder.nearest_listed("gemini", "gemini-2.0-flash-lite"), "gemini-3.5-flash-lite")
        self.assertEqual(brain_ladder.nearest_listed("gemini", "gemini-2.5-flash"), "gemini-3.8-flash")
        # The listed model itself retired: nothing else of its kind on the list.
        self.assertEqual(brain_ladder.nearest_listed("anthropic", "claude-haiku-5-5"), "")
        # Unknown kind, local brain: never a guess.
        self.assertEqual(brain_ladder.nearest_listed("anthropic", "claude-instant"), "")
        self.assertEqual(brain_ladder.nearest_listed("ollama", "qwen3:4b"), "")
        self.assertEqual(brain_ladder.nearest_listed("gemini", "gemini-2.5-pro", listed=["gemini-3.5-flash-lite"]), "")

    def test_note_missing_tells_the_app_once(self) -> None:
        with mock.patch("jarvis_voice.host.emit") as emit, mock.patch.object(local_only, "active", return_value=False):
            told = brain_ladder.note_missing("anthropic:claude-haiku-4-5", 404, "not_found_error: model: claude-haiku-4-5", work=False)
            again = brain_ladder.note_missing("anthropic:claude-haiku-4-5", 404, "not_found_error: model: claude-haiku-4-5")
        self.assertEqual(told, "claude-haiku-5-5")
        self.assertEqual(again, "")
        emit.assert_called_once_with("model_missing", provider="anthropic", model="claude-haiku-4-5", using="claude-haiku-5-5", kind="voice_turn")

    def test_note_missing_never_for_local_cloud_other_errors_or_local_only(self) -> None:
        with mock.patch("jarvis_voice.host.emit") as emit:
            with mock.patch.object(local_only, "active", return_value=False):
                self.assertEqual(brain_ladder.note_missing("ollama:qwen3:4b", 404, "model 'qwen3:4b' not found"), "")
                self.assertEqual(brain_ladder.note_missing("cloud:claude-haiku-5-5", 404, "not_found_error: model: claude-haiku-5-5"), "")
                # A working model whose turn failed for another reason is never replaced.
                self.assertEqual(brain_ladder.note_missing("anthropic:claude-sonnet-4-5", 400, "Requested model claude-sonnet-4-5 is not available in your region"), "")
                self.assertEqual(brain_ladder.note_missing("anthropic:claude-haiku-4-5", 429, "rate limit"), "")
            with mock.patch.object(local_only, "active", return_value=True):
                self.assertEqual(brain_ladder.note_missing("gemini:gemini-2.0-flash", 404, "not_found_error: model: gemini-2.0-flash"), "")
        emit.assert_not_called()

    def test_classify_is_unchanged_for_a_missing_model(self) -> None:
        # The fallback ladder still does not fail over on a 404: it is a setting to fix.
        self.assertEqual(brain_ladder.classify(None, 404, "not_found_error: model"), "")


if __name__ == "__main__":
    unittest.main()
