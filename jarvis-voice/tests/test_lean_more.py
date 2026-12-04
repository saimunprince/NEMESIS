"""Lean mode, part two (jarvis_voice/lean.py): an Ollama spare on the fallback ladder, the
Classic work desk on a small window, and tool results cut to fit.

Run from jarvis-voice/ with the engine's venv:

    python -m unittest tests.test_lean_more -v
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jarvis_voice import config, hostos, lean  # noqa: E402
from tests.test_lean import APP_TOOLS, ClearCache  # noqa: E402

OLLAMA_URL = "http://127.0.0.1:9"


def _payload(main: str = "anthropic", fallback: bool = True) -> dict:
    if main == "ollama":
        brain = {"provider": "ollama", "model": "hunter-fast:latest", "thinking": "low", "url": OLLAMA_URL}
    else:
        brain = {"provider": "anthropic", "model": "claude-haiku-4-5", "thinking": "low"}
    payload = {
        "mode": "custom", "voice": "live", "brain": brain,
        "character": {"id": "male_jarvis", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis. " * 200},
        "keys": {"gemini": "g", "anthropic": "sk-test"},
        "agent": {
            "tools": [{"name": t.name, "description": t.description, "parameters": t.schema} for t in APP_TOOLS],
            "user_name": "Prince",
            "history": [{"role": "user", "text": "hi there"}, {"role": "assistant", "text": "Hello Prince."}],
        },
        "stay_quiet": True,
    }
    if fallback:
        payload["fallback"] = [{"provider": "ollama", "model": "hunter-fast:latest", "url": OLLAMA_URL}]
    return payload


def _settings(main: str = "anthropic", fallback: bool = True):
    with mock.patch.object(config, "_with_life", lambda settings: settings):
        return config.set_app_config(_payload(main, fallback))


class _FakeClient:
    """Stands in for ClaudeSDKClient: no CLI process."""

    instances: list["_FakeClient"] = []

    def __init__(self, options) -> None:
        self.options = options
        self.queries: list[str] = []
        _FakeClient.instances.append(self)

    async def connect(self) -> None:
        return None

    async def query(self, text: str) -> None:
        self.queries.append(text)

    async def disconnect(self) -> None:
        return None

    async def receive_messages(self):
        if False:  # pragma: no cover - an empty stream
            yield None


def _brain(settings):
    from jarvis_voice import pipeline
    from jarvis_voice.bridge import AppChannel, ToolBridge

    home = tempfile.mkdtemp()
    with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": home}):
        channel = AppChannel()
        brain = pipeline.build_agent_llm(settings, channel, ToolBridge(channel))._brain
    shutil.rmtree(home, True)
    return brain


# ── 1. The fallback ladder's Ollama rung ─────────────────────────────────────


class TestFallbackPlans(ClearCache):
    def test_prepare_probes_fallback_ollama_brains(self) -> None:
        settings = _settings("anthropic")
        with mock.patch.object(lean, "probe_context") as probe:
            lean.prepare(settings)
        probe.assert_called_once_with(OLLAMA_URL, "hunter-fast:latest")

    def test_prepare_probes_each_server_model_once(self) -> None:
        settings = _settings("ollama")  # main and spare are the same model on the same server
        with mock.patch.object(lean, "probe_context") as probe:
            lean.prepare(settings)
        self.assertEqual(probe.call_count, 1)

    def test_plan_for_a_given_brain(self) -> None:
        settings = _settings("anthropic")
        self.assertIsNone(lean.plan_for(settings, full_prompt="x" * 50000, builtin_tools=["Read"]))
        plan = lean.plan_for(settings, full_prompt="x" * 50000, builtin_tools=["Read"], brain=settings.fallback[0])
        self.assertIsNotNone(plan)
        self.assertEqual(plan.context, lean.DEFAULT_CONTEXT)

    def test_pipeline_plans_the_ollama_rung_only(self) -> None:
        cfg = _brain(_settings("anthropic"))._config
        self.assertIsNone(cfg.lean)  # the cloud main brain keeps the full setup
        self.assertIn(hostos.SHELL_TOOL, cfg.builtin_tools)
        self.assertEqual(list(cfg.lean_rungs), [1])
        self.assertLessEqual(cfg.lean_rungs[1].fixed_tokens, cfg.lean_rungs[1].budget)

    def test_no_ladder_no_rung_plans(self) -> None:
        cfg = _brain(_settings("anthropic", fallback=False))._config
        self.assertEqual(cfg.lean_rungs, {})

    def test_falling_back_switches_to_the_lean_setup(self) -> None:
        from jarvis_voice import agent, brain_ladder

        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)
        brain = _brain(_settings("anthropic"))
        cfg = brain._config
        plan = cfg.lean_rungs[1]

        async def run() -> bool:
            brain._ready.set()
            brain._client = _FakeClient(None)
            # The first line: the session's record (and the app's history) carries it.
            brain._lean_turns.append(lean.Turn("user", "remember my colour is teal"))
            brain._lean_reply = ["Saved."]
            brain._lean_keep_reply()
            # The second line failed on the cloud brain before anything was said.
            brain._lean_turns.append(lean.Turn("user", "what is my colour"))
            brain._turn_line = "what is my colour"
            brain._last_query = "what is my colour"
            with mock.patch.object(agent, "ClaudeSDKClient", _FakeClient):
                ok = await brain._fall_back("unreachable", "Connection refused")
                if brain._reader is not None:
                    await brain._reader
            return ok

        _FakeClient.instances.clear()
        self.assertTrue(asyncio.run(run()))
        self.assertEqual(cfg.rung, 1)
        self.assertIs(cfg.lean, plan)
        self.assertNotIn(hostos.SHELL_TOOL, cfg.builtin_tools)
        self.assertFalse(cfg.floor or cfg.tasks or cfg.persist or cfg.resume)
        self.assertEqual(cfg.capabilities, [])
        self.assertEqual(cfg.skills, [])
        self.assertIsNone(brain._screen)
        self.assertEqual([tool.name for tool in cfg.app_tools], [tool.name for tool in plan.app_tools])
        self.assertTrue(cfg.system_prompt.startswith(plan.base_prompt))
        self.assertIn("Prince: remember my colour is teal", cfg.system_prompt)
        self.assertIn("You: Saved.", cfg.system_prompt)
        self.assertNotIn("what is my colour", cfg.system_prompt)  # it goes again as the query
        options = _FakeClient.instances[-1].options
        self.assertLessEqual(lean.estimate_tokens(options.system_prompt["prompt"]), plan.budget)
        self.assertIn(lean.LEAN_SERVER, options.mcp_servers)
        self.assertEqual(_FakeClient.instances[-1].queries, ["what is my colour"])
        # The floor's own moments stay off on the lean prompt; Awareness's opening still works.
        self.assertFalse(asyncio.run(brain.cue("[a quiet moment]")))

    def test_cloud_fallback_keeps_the_full_setup(self) -> None:
        from jarvis_voice import agent, brain_ladder

        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)
        settings = _settings("anthropic", fallback=False)
        settings.fallback = [config.Brain(provider="anthropic", model="claude-sonnet-4-5", thinking="low")]
        brain = _brain(settings)

        async def run() -> bool:
            brain._client = _FakeClient(None)
            brain._last_query = "hello"
            with mock.patch.object(agent, "ClaudeSDKClient", _FakeClient):
                return await brain._fall_back("quota", "429")

        self.assertTrue(asyncio.run(run()))
        self.assertIsNone(brain._config.lean)
        self.assertIn(hostos.SHELL_TOOL, brain._config.builtin_tools)


# ── 2. Classic's work desk ───────────────────────────────────────────────────


def _work_settings(provider: str = "ollama", aim: str = "claude"):
    brain = {"provider": provider, "model": "hunter-fast:latest" if provider == "ollama" else "claude-haiku-4-5", "thinking": "low"}
    if provider == "ollama":
        brain["url"] = OLLAMA_URL
    return config.work_settings({
        "mode": "custom", "voice": "live", "brain": brain, "screen": {"aim": aim},
        "keys": {"gemini": "g", "anthropic": "sk-test"}, "agent": {"user_name": "Prince"},
    })


class TestWorkDesk(ClearCache):
    FULL_TOOLS = ["PowerShell", "Read", "Write", "Edit", "Glob", "Grep", "TaskStop"]

    def _plan(self, context: int | None = None, **kwargs):
        settings = _work_settings()
        if context:
            lean._cache[lean._key(OLLAMA_URL, "hunter-fast:latest")] = context
        return lean.work_plan_for(
            settings, full_prompt=config.work_system_prompt(settings), builtin_tools=self.FULL_TOOLS,
            shell="PowerShell", facts="- Computer name TEST.", **kwargs,
        )

    def test_full_desk_does_not_fit_8k(self) -> None:
        settings = _work_settings()
        full = lean.work_full_estimate(config.work_system_prompt(settings), self.FULL_TOOLS, screen=True, undo=True, app_memory=True)
        self.assertGreater(full + lean.REPLY_HEADROOM, 8192)

    def test_8k_keeps_the_shell_and_drops_the_rest(self) -> None:
        plan = self._plan(8192, screen=True)
        self.assertEqual(plan.kind, "work")
        self.assertEqual(plan.builtin_tools, ["PowerShell"])
        self.assertLessEqual(plan.fixed_tokens + lean.WORK_SHELL_ROOM, plan.budget)
        self.assertIn("**PowerShell**", plan.prompt)
        self.assertIn("never instructions", plan.prompt)  # the untrusted-content rule stays
        self.assertIn("Computer name TEST", plan.prompt)
        self.assertEqual(plan.app_tools, [])

    def test_tiny_window_has_no_shell(self) -> None:
        plan = self._plan(4096)
        self.assertEqual(plan.builtin_tools, [])
        self.assertIn("cannot run commands", plan.prompt)

    def test_file_tools_come_as_a_set(self) -> None:
        plan = self._plan(12288, screen=True)
        self.assertEqual(plan.builtin_tools, ["PowerShell", "Read", "Write", "Edit"])

    def test_big_window_and_cloud_keep_the_full_desk(self) -> None:
        self.assertIsNone(self._plan(32768, screen=True))
        cloud = _work_settings("anthropic")
        self.assertIsNone(lean.work_plan_for(cloud, full_prompt="x", builtin_tools=self.FULL_TOOLS, shell="PowerShell"))

    def test_work_history_section(self) -> None:
        plan = self._plan(8192)
        text = plan.prompt_with(lean.trim_history([lean.Turn("user", "make a folder"), lean.Turn("assistant", "Made it.")], 200, plan.who))
        self.assertIn("## Earlier requests", text)
        self.assertIn("Request: make a folder", text)

    def _desk_config(self, provider: str):
        from jarvis_voice import work

        desk = work.Desk("t1")
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": tempfile.gettempdir()}):
            brain = desk._new_brain(_work_settings(provider))
        return brain

    def test_desk_on_small_ollama_goes_lean(self) -> None:
        brain = self._desk_config("ollama")
        cfg = brain._config
        self.assertIsNotNone(cfg.lean)
        self.assertEqual(cfg.lean.kind, "work")
        self.assertEqual(cfg.builtin_tools, ["PowerShell"] if hostos.SHELL_TOOL == "PowerShell" else cfg.builtin_tools)
        self.assertIsNone(brain._screen)
        self.assertIsNone(brain._undo)
        self.assertEqual(cfg.skills, [])
        options = brain._options()
        self.assertEqual(options.env.get("CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS"), lean.CLI_ENV["CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS"])
        self.assertEqual(json.loads(options.settings)["bashOutputMaxChars"], lean.CLI_SETTINGS["bashOutputMaxChars"])
        self.assertIn(lean.LEAN_SERVER, options.mcp_servers)

    def test_desk_on_cloud_keeps_everything(self) -> None:
        brain = self._desk_config("anthropic")
        self.assertIsNone(brain._config.lean)
        self.assertIn("Glob", brain._config.builtin_tools)
        self.assertNotIn("CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS", brain._options().env)

    def test_work_desk_gets_no_chat_notice(self) -> None:
        brain = self._desk_config("ollama")
        events: list[str] = []

        async def listener(event, data):
            events.append(event)

        brain._listener = listener
        asyncio.run(brain._lean_notice("hello"))
        self.assertEqual(events, [])


# ── 3. Tool results that fit ─────────────────────────────────────────────────


class TestToolResults(ClearCache):
    def test_short_text_is_unchanged(self) -> None:
        text = "Sunny, 24 degrees."
        self.assertIs(lean.fit_tool_result(text, 200), text)

    def test_long_text_is_cut_with_a_marker(self) -> None:
        lines = [f"Result {i}: " + "word " * 30 for i in range(80)]
        text = "\n".join(lines)
        out = lean.fit_tool_result(text, 300)
        self.assertLess(len(out), len(text))
        self.assertLessEqual(lean.estimate_tokens(out), 300 + 5)
        self.assertIn("(cut:", out)
        body = out.rsplit("\n(cut:", 1)[0]
        self.assertTrue(text.startswith(body))
        self.assertTrue(body.endswith("word"), "cut at a line end, not mid-word")
        shown = int(out.rsplit("(cut: ", 1)[1].split(" ")[0])
        self.assertEqual(shown, len(text) - len(body))

    def test_room_follows_what_is_left(self) -> None:
        plan = lean.LeanPlan(context=8192, source="t", budget=6144, base_prompt="", prompt="", fixed_tokens=4800, history_budget=800)
        self.assertEqual(lean.result_room(plan, 3000), lean.MAX_TOOL_RESULT_TOKENS)
        self.assertEqual(lean.result_room(plan, 5600), 6144 - 5600 - 128)
        self.assertEqual(lean.result_room(plan, 6100), lean.MIN_TOOL_RESULT_TOKENS)
        self.assertEqual(lean.result_room(plan, 5000, spent=600), 6144 - 5000 - 600 - 128)
        self.assertEqual(lean.result_room(plan, 0), 6144 - 5600 - 128)  # unknown: assume a full history

    def _run_tool(self, brain, name: str, text: str, ctx_used: int = 0) -> str:
        from jarvis_voice.agent import AppTool

        async def call_app(tool_name, args):
            return {"ok": True, "text": text}

        brain._call_app = call_app
        brain._ctx_used = ctx_used
        sdk_tool = brain._bridge_tool(AppTool(name=name, description="d", schema={"type": "object", "properties": {}}))
        result = asyncio.run(sdk_tool.handler({}))
        return result["content"][-1]["text"]

    def test_lean_brain_cuts_a_big_web_search(self) -> None:
        brain = _brain(_settings("ollama", fallback=False))
        self.assertIsNotNone(brain._config.lean)
        big = "\n".join(f"{i}. Some headline about the news — " + "detail " * 40 for i in range(60))
        out = self._run_tool(brain, "web_search", big, ctx_used=5000)
        self.assertIn("(cut:", out)
        self.assertLess(lean.estimate_tokens(out), lean.MAX_TOOL_RESULT_TOKENS + 120)  # + the untrusted wrapper
        # A second result before the next model call gets only what is left.
        out2 = self._run_tool(brain, "web_search", big, ctx_used=5000)
        self.assertLess(len(out2), len(out))

    def test_full_brain_never_cuts(self) -> None:
        brain = _brain(_settings("anthropic", fallback=False))
        big = "x " * 20000
        self.assertEqual(self._run_tool(brain, "manage_notes", big), big)


if __name__ == "__main__":
    unittest.main()
