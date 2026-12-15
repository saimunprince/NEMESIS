"""Plan M2: the brain logs how big the stable part of each request is."""
import unittest

try:
    from jarvis_voice.agent import AgentConfig, AppTool, prompt_surface
except ImportError as error:  # pragma: no cover — runtime without the SDK
    AgentConfig = None
    MISSING = str(error)


@unittest.skipIf(AgentConfig is None, "Claude Agent SDK missing")
class PromptSurfaceLogTest(unittest.TestCase):
    def test_counts_system_prompt_and_tool_schemas(self):
        config = AgentConfig(
            model="m", system_prompt="x" * 400, env={}, cwd=".",
            app_tools=[AppTool(name="a", description="bb", schema={"type": "object"})],
        )
        line = prompt_surface(config)
        self.assertIn("system 400 chars", line)
        self.assertIn("1 app tools", line)
        self.assertIn("built-in tools", line)
        self.assertNotIn("xxxx", line, "only sizes, never the text")
