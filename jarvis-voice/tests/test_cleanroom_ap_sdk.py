"""Clean-room stage 1 (agent-parts): black-box tests for agent_sdk.py.

Spec: docs/cleanroom/agent-parts.md, section 1. The environment clean-up happens on first import, so
it is checked in a fresh interpreter with planted variables (placeholders, built by concatenation).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import unittest

try:
    import claude_agent_sdk

    from jarvis_voice import agent_sdk

    ERROR = ""
except ImportError as error:
    agent_sdk = None
    ERROR = str(error)

ENGINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NAMES = (
    "AssistantMessage", "ClaudeAgentOptions", "ClaudeSDKClient", "HookMatcher", "PermissionResultAllow",
    "PermissionResultDeny", "ResultMessage", "StreamEvent", "SystemMessage", "TaskNotificationMessage",
    "TaskStartedMessage", "TaskUpdatedMessage", "ToolResultBlock", "UserMessage", "create_sdk_mcp_server", "tool",
)


@unittest.skipIf(agent_sdk is None, f"Claude Agent SDK missing: {ERROR}")
class Exports(unittest.TestCase):
    def test_the_same_objects_as_the_sdk(self) -> None:
        for name in NAMES:
            self.assertIs(getattr(agent_sdk, name), getattr(claude_agent_sdk, name), name)


@unittest.skipIf(agent_sdk is None, f"Claude Agent SDK missing: {ERROR}")
class Environment(unittest.TestCase):
    def test_import_cleans_the_engine_environment(self) -> None:
        planted = {
            "ANTHROPIC_" + "API_KEY": "test" + "-" + "placeholder",
            "ANTHROPIC_" + "BASE_URL": "http://elsewhere.example",
            "CLAUDE_" + "CODE_USE_BEDROCK": "1",
            "CLAUDECODE": "1",
            "JARVIS_KEEP_ME": "kept",
            "CLAUDE_AGENT_SDK_SKIP_VERSION_CHECK": "0",
        }
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(("ANTHROPIC_", "CLAUDE_", "CLAUDECODE"))}
        env.update(planted)
        script = (
            "import json, os\n"
            "import jarvis_voice.agent_sdk\n"
            "print(json.dumps({k: v for k, v in os.environ.items() "
            "if k.startswith(('ANTHROPIC_', 'CLAUDE_', 'CLAUDECODE', 'JARVIS_KEEP'))}))\n"
        )
        done = subprocess.run([sys.executable, "-c", script], cwd=ENGINE, env=env, capture_output=True, text=True, timeout=120)
        self.assertEqual(done.returncode, 0, done.stderr[-2000:])
        seen = json.loads(done.stdout.strip().splitlines()[-1])
        self.assertEqual(seen, {"CLAUDE_AGENT_SDK_SKIP_VERSION_CHECK": "1", "JARVIS_KEEP_ME": "kept"})


if __name__ == "__main__":
    unittest.main()
