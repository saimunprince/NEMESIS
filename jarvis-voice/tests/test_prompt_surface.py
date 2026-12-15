"""Plan M4: the brain's system prompt is a golden file; any change to it fails until re-approved.

The prompt is built through the real app path with fixed settings. What belongs to this PC
(folders, account and computer name) is replaced by a marker, so the file is the same on every
machine of one OS family. An intended change is approved by rewriting the file:

    set UPDATE_PROMPT_SURFACE=1 && python -m unittest tests.test_prompt_surface

and the diff of the fixture is then read in review, like any other change.
"""

from __future__ import annotations

import difflib
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.setdefault("JARVIS_VOICE_AGENT_HOME", tempfile.mkdtemp(prefix="jarvis-surface-home-"))

from jarvis_voice import config  # noqa: E402

FIXTURE = ROOT / "tests" / "fixtures" / f"prompt_surface_{os.name}.txt"


def _tool(name: str) -> dict:
    return {"name": name, "description": f"The {name} tool.", "parameters": {"type": "OBJECT", "properties": {}}}


def _payload() -> dict:
    return {
        "mode": "custom",
        "voice": "live",
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
        "keys": {"anthropic": "sk-ant-test-surface", "gemini": "test-surface-gemini"},
        "character": {"id": "surface", "name": "Jarvis", "prompt": "You are Jarvis.", "voice": "Charon", "gender": "male"},
        "agent": {"tools": [_tool(name) for name in ("remember", "recall", "web_search", "manage_notes", "show_visual", "play_media")]},
        "screen": {"aim": "claude"},
    }


def surface() -> str:
    config.set_app_config(_payload())
    settings = config.load_settings()
    with mock.patch.object(config, "pc_facts", lambda _settings: "<facts about this PC>"):
        prompt = config.agent_system_prompt(settings)
    tools = ", ".join(tool.name for tool in config.agent_tools(settings))
    return f"# App tools offered: {tools}\n\n{prompt}\n"


class PromptSurfaceTest(unittest.TestCase):
    def test_prompt_matches_the_approved_file(self):
        now = surface()
        if os.environ.get("UPDATE_PROMPT_SURFACE") == "1" or not FIXTURE.exists():
            FIXTURE.parent.mkdir(parents=True, exist_ok=True)
            FIXTURE.write_text(now, encoding="utf-8", newline="\n")
            if os.environ.get("UPDATE_PROMPT_SURFACE") != "1":
                self.skipTest(f"no approved prompt yet: written {FIXTURE.name}; review and commit it")
            return
        approved = FIXTURE.read_text(encoding="utf-8")
        if now != approved:
            diff = "".join(list(difflib.unified_diff(approved.splitlines(True), now.splitlines(True), "approved", "now"))[:40])
            self.fail(f"The brain's prompt changed. If intended, re-approve with UPDATE_PROMPT_SURFACE=1.\n{diff}")

    def test_what_changes_every_session_comes_after_the_stable_part(self):
        # Plan S7: the shared time (clock, "talk number N") sits after the stable rules, so the
        # prompt cache can reuse everything before it.
        config.set_app_config(_payload())
        settings = config.load_settings()
        life = mock.Mock(needs_name=False)
        life.prompt_section.return_value = "## Your time together\n\n- This is talk number 7."
        settings.life = life
        with mock.patch.object(config, "pc_facts", lambda _settings: "<facts about this PC>"):
            prompt = config.agent_system_prompt(settings)
        self.assertLess(prompt.index(config.COMPACT_RULE), prompt.index("## Your time together"))
        self.assertLess(prompt.index("## What you can do right now"), prompt.index("## Your time together"))

    def test_the_surface_is_the_same_when_built_twice(self):
        self.assertEqual(surface(), surface())


if __name__ == "__main__":
    unittest.main()
