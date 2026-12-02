"""W7 — runtime capability self-awareness (jarvis_voice/capabilities.py).

Settings are built through the real app path (config.set_app_config / load_settings).
Runs with pytest or plain unittest:  python -m unittest tests.test_capabilities
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

_HOME = tempfile.mkdtemp(prefix="jarvis-caps-home-")
os.environ["JARVIS_VOICE_AGENT_HOME"] = _HOME

from jarvis_voice import capabilities, config  # noqa: E402

SECRETS = {
    "anthropic": "sk-ant-SECRET-anthropic-123456",
    "gemini": "AIza-SECRET-gemini-123456",
    "groq": "gsk-SECRET-groq-123456",
    "openrouter": "sk-or-SECRET-openrouter-123456",
}
CLOUD_TOKEN = "eyJ-SECRET-cloud-token-123456"


def _tool(name: str) -> dict:
    return {"name": name, "description": f"The {name} tool.", "parameters": {"type": "OBJECT", "properties": {}}}


def _payload(**over) -> dict:
    payload = {
        "mode": "custom",
        "voice": "live",
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
        "keys": dict(SECRETS),
        "character": {"id": "test_caps", "name": "Jarvis", "prompt": "You are Jarvis.", "voice": "Charon", "gender": "male"},
        "agent": {"tools": [_tool("web_search"), _tool("manage_notes"), _tool("show_visual")]},
        "screen": {"aim": "claude"},
    }
    payload.update(over)
    return payload


def _settings(**over):
    config.set_app_config(_payload(**over))
    return config.load_settings()


def _ids(caps, available=True):
    return {cap.id for cap in caps if cap.available == available}


def _make_skills(root: Path, names: list[str]) -> dict:
    plugin = root / "plugin"
    (plugin / ".claude-plugin").mkdir(parents=True)
    (plugin / "skills").mkdir()
    (plugin / ".claude-plugin" / "plugin.json").write_text(json.dumps({"name": "jarvis"}), encoding="utf-8")
    return {"plugin": str(plugin), "names": names}


class CapabilitiesTest(unittest.TestCase):
    def tearDown(self) -> None:
        config.clear_app_config()

    def test_claude_brain_lists_work_tools(self):
        caps = capabilities.describe(_settings())
        on = _ids(caps)
        self.assertTrue({"brain", "voice", "pc_work", "app_tools", "reminders", "language", "listen"} <= on)
        self.assertIn("visual_hub", on)
        brain = next(cap for cap in caps if cap.id == "brain")
        self.assertIn("claude-haiku-5-5", brain.text)
        self.assertIn("Anthropic", brain.text)

    def test_talk_only_brain_turns_tools_off_with_reason(self):
        caps = capabilities.describe(_settings(brain={"provider": "groq", "model": "llama-3.3-70b", "thinking": "low"}))
        off = {cap.id: cap for cap in caps if not cap.available}
        for key in ("pc_work", "app_tools", "screen", "reminders", "memory", "skills", "phone"):
            self.assertIn(key, off)
            self.assertTrue(off[key].reason)
        self.assertIn("talk", off["pc_work"].reason)

    def test_phone_needs_sign_in(self):
        caps = {cap.id: cap for cap in capabilities.describe(_settings())}
        self.assertFalse(caps["phone"].available)
        self.assertEqual(caps["phone"].reason, "needs a Jarvis account sign-in")
        caps = {cap.id: cap for cap in capabilities.describe(_settings(phone=True))}
        self.assertTrue(caps["phone"].available)

    def test_screen_aim_and_off(self):
        caps = {cap.id: cap for cap in capabilities.describe(_settings(screen={"aim": "off"}))}
        self.assertFalse(caps["screen"].available)
        self.assertIn("turned off", caps["screen"].reason)
        if os.name == "nt":
            caps = {cap.id: cap for cap in capabilities.describe(_settings(
                brain={"provider": "gemini", "model": "gemini-3.5-flash", "thinking": "low"},
            ))}
            self.assertTrue(caps["screen"].available)
            self.assertIn("grid", caps["screen"].text)

    def test_skills_change_the_list(self):
        without = capabilities.describe(_settings())
        self.assertNotIn("skills", _ids(without))
        with tempfile.TemporaryDirectory() as folder:
            skills = _make_skills(Path(folder), ["weekly-report", "email-triage"])
            with_skills = capabilities.describe(_settings(skills=skills))
        self.assertIn("skills", _ids(with_skills))
        text = next(cap.text for cap in with_skills if cap.id == "skills")
        self.assertIn("weekly-report", text)
        self.assertNotEqual(capabilities.prompt_block(_settings()), "")

    def test_provider_change_changes_the_list(self):
        a = capabilities.prompt_block(_settings())
        b = capabilities.prompt_block(_settings(brain={"provider": "openrouter", "model": "anthropic/claude-haiku-5.5", "thinking": "medium"}))
        self.assertNotEqual(a, b)
        self.assertIn("OpenRouter", b)

    def test_language_and_listen(self):
        caps = {cap.id: cap for cap in capabilities.describe(_settings(language="bn", listen="ptt"))}
        self.assertIn("Bangla", caps["language"].text)
        self.assertIn("push-to-talk", caps["listen"].text)

    def test_memory_dir(self):
        with tempfile.TemporaryDirectory() as folder:
            caps = {cap.id: cap for cap in capabilities.describe(_settings(agent={"memory_dir": folder, "memory": "# Memory"}))}
        self.assertTrue(caps["memory"].available)

    def test_cloud_talk_only(self):
        settings = _settings(mode="cloud", cloud={
            "url": "https://gateway.example.com", "token": CLOUD_TOKEN, "brain_model": "gpt-x", "brain_provider": "openai",
        })
        caps = {cap.id: cap for cap in capabilities.describe(settings)}
        self.assertIn("Jarvis Cloud", caps["brain"].text)
        self.assertFalse(caps["pc_work"].available)
        self.assertIn("Cloud", caps["pc_work"].reason)
        self.assertNotIn(CLOUD_TOKEN, capabilities.full_text(list(caps.values()), detail=True))
        self.assertNotIn("gateway.example.com", capabilities.full_text(list(caps.values()), detail=True))

    def test_no_secrets_anywhere(self):
        settings = _settings(phone=True)
        texts = [
            capabilities.prompt_block(settings),
            capabilities.full_text(capabilities.describe(settings), detail=True),
            config.agent_system_prompt(settings),
        ]
        for text in texts:
            for secret in SECRETS.values():
                self.assertNotIn(secret, text)

    def test_block_is_short_and_available_only(self):
        settings = _settings(phone=True, screen={"aim": "off"})
        block = capabilities.prompt_block(settings)
        lines = [line for line in block.splitlines() if line.strip()]
        self.assertTrue(lines[0].startswith("## What you can do right now"))
        self.assertGreaterEqual(len(lines), 6)
        self.assertLessEqual(len(lines), 12)
        self.assertNotIn("screen", block.lower().replace("screen control", ""))  # screen is off: not in the block
        self.assertIn(block, config.agent_system_prompt(settings))
        # Stable for the session: same settings, same block.
        self.assertEqual(block, capabilities.prompt_block(config.load_settings()))

    def test_full_text_lists_off_items_with_reasons(self):
        text = capabilities.full_text(capabilities.describe(_settings(screen={"aim": "off"})))
        self.assertIn("Not available now:", text)
        self.assertIn("needs a Jarvis account sign-in", text)
        self.assertIn("screen control is turned off in Settings", text)


if __name__ == "__main__":
    unittest.main()
