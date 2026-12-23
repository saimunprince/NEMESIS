"""Plan R9: the app's chosen name reaches the brain's prompts; folder names stay as they are."""

from __future__ import annotations

import unittest
from unittest import mock

from jarvis_voice import config


def _payload(app_name: str | None) -> dict:
    character = {"id": "", "name": "", "gender": "male", "prompt": "Be kind."}
    if app_name is not None:
        character["app_name"] = app_name
    return {
        "mode": "custom",
        "voice": "live",
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
        "keys": {"anthropic": "sk-ant-test-name", "gemini": "test-name-gemini"},
        "character": character,
    }


class AppNameTest(unittest.TestCase):

    def _prompt(self, app_name):
        config.set_app_config(_payload(app_name))
        settings = config.load_settings()
        with mock.patch.object(config, "pc_facts", lambda _settings: "C:\\Users\\x\\AppData\\Roaming\\Jarvis\\Memory"):
            return settings, config.agent_system_prompt(settings)

    def test_the_factory_name_when_the_app_sends_none(self):
        settings, prompt = self._prompt(None)
        self.assertEqual(settings.character.app_name, "Jarvis")
        self.assertIn("Jarvis", prompt)

    def test_a_chosen_name_replaces_jarvis_but_not_folder_names(self):
        settings, prompt = self._prompt("Nova")
        self.assertEqual(settings.character.app_name, "Nova")
        self.assertIn("The app you live in is called Nova", prompt)
        # No name of its own: the character answers to the app's name.
        self.assertIn("Nova", config.system_prompt(settings))
        self.assertIn("\\Jarvis\\Memory", prompt)

    def test_app_named_keeps_real_file_names(self):
        settings = mock.Mock()
        settings.character.app_name = "Nova"
        text = "Jarvis opens Jarvis Data and Jarvis.exe; Jarvis's notes."
        self.assertEqual(config.app_named(text, settings), "Nova opens Jarvis Data and Jarvis.exe; Nova's notes.")


if __name__ == "__main__":
    unittest.main()
