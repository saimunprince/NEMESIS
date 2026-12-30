"""Round 3 (outbound data): the first picture of the screen for a cloud model asks, once.

`take_screenshot` is offered to the brain whether or not Screen control is on. Its picture goes to the
AI model in use. With a cloud model that is the user's screen leaving the PC, and nothing asked: no
consent, no switch. Now the first such call asks on the approval banner, naming what leaves (a
picture of the screen) and to whom (the model's provider); a yes is remembered for that provider
(jarvis_voice/consent.py, in the engine's own folder, which "Delete all my data" removes). A model
on this PC or the local network never asks. Switch: settings.toml [agent] screen_consent.

Run (from jarvis-voice/):  python -m unittest tests.test_screen_consent -v
"""

from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import consent  # noqa: E402

TOOL = "mcp__jarvis__take_screenshot"


class TheStore(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)

    def test_nothing_is_given_until_it_is_recorded_and_only_for_that_destination(self):
        where = self.dir.name
        self.assertFalse(consent.given(consent.SCREEN_TO_MODEL, "anthropic", where))
        consent.record(consent.SCREEN_TO_MODEL, "anthropic", where)
        self.assertTrue(consent.given(consent.SCREEN_TO_MODEL, "anthropic", where))
        self.assertFalse(consent.given(consent.SCREEN_TO_MODEL, "gemini", where))
        self.assertFalse(consent.given("something_else", "anthropic", where))

    def test_a_file_that_cannot_be_read_is_not_a_yes(self):
        where = self.dir.name
        with open(os.path.join(where, consent.FILE), "w", encoding="utf-8") as handle:
            handle.write("{not json")
        self.assertFalse(consent.given(consent.SCREEN_TO_MODEL, "anthropic", where))
        with open(os.path.join(where, consent.FILE), "w", encoding="utf-8") as handle:
            handle.write('{"given": {"screen_to_model": "yes"}}')
        self.assertFalse(consent.given(consent.SCREEN_TO_MODEL, "anthropic", where))

    def test_the_question_names_the_data_and_the_destination(self):
        text = consent.screen_question("anthropic:claude-x")
        self.assertIn("picture of your screen", text)
        self.assertIn("Anthropic", text)
        self.assertNotIn("claude-x", text)
        self.assertLessEqual(len(text), 400)  # the banner's limit
        self.assertIn("Jarvis Cloud", consent.screen_question("jarvis-cloud:x"))
        self.assertIn("the AI model you use", consent.screen_question(""))


class FakeChannel:
    def __init__(self, answer=None) -> None:
        self.sent: list[dict] = []
        self.answer = answer

    def __call__(self, message: dict) -> bool:
        self.sent.append(message)
        if self.answer is not None:
            from jarvis_voice import approval

            asyncio.get_running_loop().call_soon(approval.APPROVALS.resolve, message["id"], self.answer)
        return True


class InTheBrain(unittest.TestCase):
    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover - runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        from jarvis_voice import approval

        self.agent, self.approval = agent, approval
        self.saved = (approval.APPROVALS._send, approval.APPROVALS._timeout, consent.folder)
        approval.APPROVALS._timeout = 0.05
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        consent.folder = lambda: self.dir.name

    def tearDown(self):
        if hasattr(self, "saved"):
            self.approval.APPROVALS._send, self.approval.APPROVALS._timeout, consent.folder = self.saved

    def brain(self, answer=None, env=None, label="anthropic:claude-x", **more):
        async def listener(*_args, **_kwargs):
            return None

        self.channel = FakeChannel(answer)
        self.approval.APPROVALS._send = self.channel
        more.setdefault("screen_consent", True)
        config = self.agent.AgentConfig(
            model="m", system_prompt="s", env=env or {}, cwd=".", voice=False, approvals_mode="full-trust",
            brain_label=label, **more,
        )
        return self.agent.AgentBrain(config, listener=listener)

    def test_the_first_look_asks_and_no_answer_means_no_picture_and_nothing_remembered(self):
        brain = self.brain()
        allowed, _ = asyncio.run(brain._approval(TOOL, {}))
        self.assertFalse(allowed)
        self.assertEqual(len(self.channel.sent), 1)
        self.assertIn("picture of your screen", self.channel.sent[0]["summary"])
        self.assertIn("Anthropic", self.channel.sent[0]["summary"])
        self.assertFalse(consent.given(consent.SCREEN_TO_MODEL, "anthropic"))

    def test_a_yes_is_remembered_and_the_next_look_does_not_ask(self):
        brain = self.brain(answer=True)
        self.assertEqual(asyncio.run(brain._approval(TOOL, {})), (True, ""))
        self.assertEqual(len(self.channel.sent), 1)
        again = self.brain()
        self.assertEqual(asyncio.run(again._approval(TOOL, {"screen": 1})), (True, ""))
        self.assertEqual(self.channel.sent, [])

    def test_another_provider_asks_again(self):
        self.assertEqual(asyncio.run(self.brain(answer=True)._approval(TOOL, {})), (True, ""))
        other = self.brain(label="gemini:g-x")
        self.assertFalse(asyncio.run(other._approval(TOOL, {}))[0])
        self.assertIn("Google", self.channel.sent[0]["summary"])

    def test_through_jarvis_cloud_the_question_names_jarvis_cloud(self):
        from jarvis_voice import agent_config

        env = agent_config.cloud_env("https://gateway.example", "ticket-x", "brain")
        brain = self.brain(env=env, label="anthropic:claude-x")
        self.assertFalse(asyncio.run(brain._approval(TOOL, {}))[0])
        self.assertIn("Jarvis Cloud", self.channel.sent[0]["summary"])
        self.assertNotIn("Anthropic", self.channel.sent[0]["summary"])

    def test_a_model_on_this_pc_or_network_never_asks(self):
        for base in ("http://127.0.0.1:11434", "http://192.168.10.41:11434"):
            with self.subTest(base=base):
                from jarvis_voice import agent_config

                brain = self.brain(env={"ANTHROPIC_AUTH_TOKEN": agent_config._OLLAMA_TOKEN, "ANTHROPIC_BASE_URL": base}, label="ollama:qwen")
                self.assertEqual(asyncio.run(brain._approval(TOOL, {})), (True, ""))
                self.assertEqual(self.channel.sent, [])

    def test_the_switch_off_keeps_the_old_behaviour_and_other_tools_are_untouched(self):
        brain = self.brain(screen_consent=False)
        self.assertEqual(asyncio.run(brain._approval(TOOL, {})), (True, ""))
        self.assertEqual(self.channel.sent, [])
        brain = self.brain()
        self.assertEqual(asyncio.run(brain._approval("mcp__jarvis__recall", {"query": "x"})), (True, ""))
        self.assertEqual(self.channel.sent, [])


class TheSwitch(unittest.TestCase):
    def test_on_in_the_settings_and_handed_to_both_brains(self):
        from jarvis_voice import config

        self.assertIs(config.AgentLimits().screen_consent, True)
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(here, "settings.toml"), encoding="utf-8") as handle:
            self.assertRegex(handle.read(), r"(?m)^screen_consent = true$")
        for name in ("pipeline.py", "work.py"):
            with open(os.path.join(here, "jarvis_voice", name), encoding="utf-8") as handle:
                self.assertRegex(handle.read(), r"screen_consent", name)


if __name__ == "__main__":
    unittest.main()
