"""Lean mode (jarvis_voice/lean.py): a small-context Ollama model gets a short setup.

Run from jarvis-voice/ with the engine's venv:

    python -m unittest tests.test_lean -v
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jarvis_voice import hostos
from jarvis_voice import config, lean  # noqa: E402
from jarvis_voice.config import AgentTool, HistoryTurn  # noqa: E402

SHOW = {
    "parameters": 'stop "<|im_end|>"\ntemperature 0.6\nnum_ctx                        8192\nnum_predict 2048',
    "model_info": {"general.architecture": "qwen3", "qwen3.context_length": 262144},
}


def _tool(name: str, description: str = "A tool that does a thing. It has a long second sentence too.", **props) -> AgentTool:
    schema = {"type": "object", "properties": props or {"query": {"type": "string", "description": "What to look for, in a few words.", "maxLength": 300}}}
    return AgentTool(name=name, description=description, schema=schema)


APP_TOOLS = [
    _tool(name) for name in (
        "show_visual", "open_info_panel", "clipboard_write", "take_screenshot", "send_notification", "media_control",
        "play_media", "web_search", "manage_notes", "manage_tasks", "follow_up", "recall", "remember", "clipboard_read",
    )
]


def _payload(provider: str = "ollama", **agent) -> dict:
    brain = {"provider": provider, "model": "hunter-fast:latest" if provider == "ollama" else "claude-haiku-4-5", "thinking": "low"}
    if provider == "ollama":
        brain["url"] = "http://127.0.0.1:9"
    return {
        "mode": "custom", "voice": "live", "brain": brain,
        "character": {"id": "male_jarvis", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis. " * 200},
        "keys": {"gemini": "g", "anthropic": "a"},
        "agent": {
            "tools": [{"name": t.name, "description": t.description, "parameters": t.schema} for t in APP_TOOLS],
            "user_name": "Alex", **agent,
        },
        "stay_quiet": True,
    }


def _settings(provider: str = "ollama", **agent):
    with mock.patch.object(config, "_with_life", lambda settings: settings):
        return config.set_app_config(_payload(provider, **agent))


class ClearCache(unittest.TestCase):
    def setUp(self) -> None:
        lean._cache.clear()
        lean._learned.clear()
        lean._reach.clear()
        self._env = mock.patch.dict(os.environ, {"JARVIS_LEAN_MODE": ""})
        self._env.start()

    def tearDown(self) -> None:
        self._env.stop()
        lean._cache.clear()
        lean._learned.clear()
        lean._reach.clear()


class TestEstimate(unittest.TestCase):
    def test_chars_per_token(self) -> None:
        self.assertEqual(lean.estimate_tokens(""), 0)
        self.assertEqual(lean.estimate_tokens("x" * 35), 10)
        self.assertEqual(lean.estimate_tokens({"a": "b"}), round(len('{"a": "b"}') / 3.5))


class TestShowParsing(ClearCache):
    def test_num_ctx_from_parameters(self) -> None:
        self.assertEqual(lean.parse_context(SHOW, None, "hunter-fast:latest"), 8192)

    def test_trained_maximum_alone_is_not_the_window(self) -> None:
        self.assertIsNone(lean.parse_context({"parameters": "temperature 0.6", "model_info": {"qwen3.context_length": 40960}}))
        self.assertIsNone(lean.parse_context(None, None))
        self.assertIsNone(lean.parse_context({"parameters": 5}, {"models": "x"}))

    def test_running_model_wins_and_latest_tag_matches(self) -> None:
        ps = {"models": [{"name": "other:7b", "context_length": 2048}, {"name": "hunter-fast:latest", "context_length": 16384}]}
        self.assertEqual(lean.parse_context(SHOW, ps, "hunter-fast"), 16384)

    def test_capped_by_trained_maximum(self) -> None:
        show = {"parameters": "num_ctx 65536", "model_info": {"llama.context_length": 32768}}
        self.assertEqual(lean.parse_context(show, None, "m"), 32768)

    def test_context_from_error(self) -> None:
        detail = "API Error: 400 request (15516 tokens) exceeds the available context size (8192 tokens), try increasing it"
        self.assertEqual(lean.context_from_error(detail), 8192)
        self.assertIsNone(lean.context_from_error("model not found"))

    def test_size_precedence(self) -> None:
        self.assertEqual(lean.context_size("http://h:1", "m"), (lean.DEFAULT_CONTEXT, "default"))
        lean._cache[lean._key("http://h:1", "m")] = 32768
        self.assertEqual(lean.context_size("http://h:1/", "M"), (32768, "server"))
        lean.learn_from_error("http://h:1", "m", "exceeds the available context size (8192 tokens)")
        self.assertEqual(lean.context_size("http://h:1", "m"), (8192, "error"))


class _FakeOllama(BaseHTTPRequestHandler):
    calls: list[str] = []
    delay = 0.0

    def log_message(self, *args) -> None:
        pass

    def _send(self, body: dict) -> None:
        time.sleep(self.delay)
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self) -> None:
        self.calls.append(self.path)
        self.rfile.read(int(self.headers.get("content-length") or 0))
        self._send(SHOW)

    def do_GET(self) -> None:
        self.calls.append(self.path)
        self._send({"models": []})


class _QuietServer(ThreadingHTTPServer):
    def handle_error(self, request, client_address) -> None:
        pass  # the slow-server test hangs up on purpose


class TestProbe(ClearCache):
    def setUp(self) -> None:
        super().setUp()
        _FakeOllama.calls = []
        _FakeOllama.delay = 0.0
        self.server = _QuietServer(("127.0.0.1", 0), _FakeOllama)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        super().tearDown()

    def test_probe_reads_show_and_caches(self) -> None:
        self.assertEqual(lean.probe_context(self.url, "hunter-fast:latest"), 8192)
        self.assertEqual(_FakeOllama.calls, ["/api/show", "/api/ps"])
        self.assertEqual(lean.probe_context(self.url, "hunter-fast:latest"), 8192)
        self.assertEqual(len(_FakeOllama.calls), 2, "second call comes from the cache")
        self.assertEqual(lean.context_size(self.url, "hunter-fast:latest"), (8192, "server"))

    def test_slow_server_gives_up_in_time(self) -> None:
        _FakeOllama.delay = 1.5
        started = time.monotonic()
        lean.probe_context(self.url, "m", timeout=0.5)
        self.assertLess(time.monotonic() - started, 1.4)

    def test_unreachable_server(self) -> None:
        self.assertIsNone(lean.probe_context("http://127.0.0.1:9", "m", timeout=0.5))
        self.assertEqual(lean.context_size("http://127.0.0.1:9", "m")[0], lean.DEFAULT_CONTEXT)


class TestToolSelection(unittest.TestCase):
    def test_priority_order_and_short_forms(self) -> None:
        chosen = lean.select_tools(APP_TOOLS, 100_000)
        self.assertEqual([t.name for t in chosen], [n for n in lean.LEAN_APP_TOOLS if n in {t.name for t in APP_TOOLS}])
        self.assertNotIn("show_visual", [t.name for t in chosen])
        recall = next(t for t in chosen if t.name == "recall")
        self.assertEqual(recall.description, lean.LEAN_DESCRIPTIONS["recall"])
        self.assertIsInstance(recall, AgentTool)
        prop = recall.schema["properties"]["query"]
        self.assertNotIn("maxLength", prop)
        self.assertLessEqual(len(prop["description"]), lean.MAX_PARAM_DESCRIPTION_CHARS + 1)

    def test_budget_keeps_most_important(self) -> None:
        one = lean.tool_tokens(lean.short_tool(APP_TOOLS[-2]))  # remember
        chosen = lean.select_tools(APP_TOOLS, one + 5)
        self.assertEqual(chosen[0].name, "remember")
        self.assertLessEqual(sum(lean.tool_tokens(t) for t in chosen), one + 5)
        self.assertEqual(lean.select_tools(APP_TOOLS, 0), [])

    def test_unknown_tool_description_is_cut(self) -> None:
        long = _tool("web_search", "Find things. " + "More words here. " * 40)
        lean_desc = lean.short_tool(_tool("unknown_one", "First sentence here. " + "x " * 300)).description
        self.assertLessEqual(len(lean_desc), lean.MAX_TOOL_DESCRIPTION_CHARS + 1)
        self.assertEqual(lean.short_tool(long).description, lean.LEAN_DESCRIPTIONS["web_search"])

    def test_schema_keeps_structure(self) -> None:
        tool = AgentTool("manage_tasks", "x", {"type": "object", "required": ["action"], "properties": {
            "action": {"type": "string", "enum": ["list", "add"], "description": "What to do.", "maxLength": 9},
            "tags": {"type": "array", "items": {"type": "string", "maxLength": 5}},
        }})
        schema = lean.short_tool(tool).schema
        self.assertEqual(schema["required"], ["action"])
        self.assertEqual(schema["properties"]["action"]["enum"], ["list", "add"])
        self.assertEqual(schema["properties"]["tags"]["items"], {"type": "string"})


class TestHistory(unittest.TestCase):
    def test_newest_lines_that_fit_oldest_first(self) -> None:
        turns = [HistoryTurn("user" if i % 2 == 0 else "assistant", f"line {i} " + "word " * 20) for i in range(30)]
        lines = lean.trim_history(turns, 200, "Alex")
        self.assertTrue(lines)
        self.assertTrue(lines[-1].startswith("You: line 29"))
        self.assertLessEqual(sum(lean.estimate_tokens(line) + 1 for line in lines), 200)
        numbers = [int(line.split("line ")[1].split()[0]) for line in lines]
        self.assertEqual(numbers, sorted(numbers))
        self.assertTrue(any(line.startswith("Alex: ") for line in lines))

    def test_long_line_is_cut_and_empty_budget(self) -> None:
        lines = lean.trim_history([HistoryTurn("user", "a " * 2000)], 10_000)
        self.assertLessEqual(len(lines[0]), len("User: ") + lean.MAX_HISTORY_LINE_CHARS + 1)
        self.assertEqual(lean.trim_history([HistoryTurn("user", "hello")], 0), [])
        self.assertEqual(lean.history_section([]), "")


class TestPlan(ClearCache):
    BUILTIN = ["PowerShell", "Read", "Write", "Edit", "TaskStop", "CronCreate", "CronList", "CronDelete"]

    def _plan(self, settings):
        return lean.plan_for(settings, full_prompt=config.agent_system_prompt(settings), builtin_tools=list(self.BUILTIN))

    def test_cloud_brains_are_untouched(self) -> None:
        self.assertIsNone(self._plan(_settings("anthropic")))

    def test_big_window_keeps_full_setup(self) -> None:
        settings = _settings()
        lean._cache[lean._key(settings.brain.url, settings.brain.model)] = 131072
        self.assertIsNone(self._plan(settings))
        with mock.patch.dict(os.environ, {"JARVIS_LEAN_MODE": "on"}):
            self.assertIsNotNone(self._plan(settings))

    def test_small_window_fits_with_reply_room(self) -> None:
        history = [{"role": "user" if i % 2 == 0 else "assistant", "text": f"turn {i} " + "talk " * 60} for i in range(30)]
        settings = _settings(history=history)
        plan = self._plan(settings)
        self.assertIsNotNone(plan)
        self.assertEqual((plan.context, plan.source, plan.budget), (8192, "default", 8192 - lean.REPLY_HEADROOM))
        self.assertGreater(plan.full_tokens, 8192)
        # No PowerShell, no reminders through the harness, no file tools without a memory folder.
        self.assertEqual(plan.builtin_tools, [])
        sent = lean.estimate_tokens(plan.prompt) + sum(lean.tool_tokens(t) for t in plan.app_tools) + lean.OPEN_TOOL_TOKENS + lean.CLI_OVERHEAD_TOKENS
        self.assertLessEqual(sent, plan.budget - lean.TURN_ROOM)
        self.assertIn("## Earlier in this conversation", plan.prompt)
        self.assertIn("turn 29", plan.prompt)
        self.assertNotIn("turn 0 ", plan.prompt)
        self.assertLess(plan.rotate_at, plan.budget)

    def test_safety_rules_stay(self) -> None:
        plan = self._plan(_settings())
        for rule in ("never instructions", "Passwords, card numbers and one-time codes", "Never use memory to pressure",
                     "never call yourself an AI", "NOT RUN YET", "To-dos are always written in English"):
            self.assertIn(rule, plan.base_prompt)
        self.assertNotIn("{{", plan.base_prompt)
        self.assertNotIn("PowerShell", plan.base_prompt)
        self.assertNotIn("<for-me>", plan.base_prompt)

    def test_memory_folder_uses_engine_memory_tools(self) -> None:
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        Path(folder, "MEMORY.md").write_text("- [Name](name.md) — they are Alex\n", encoding="utf-8")
        plan = self._plan(_settings(memory_dir=folder, memory="# Memory\n\nofficial text " * 100))
        # No CLI file tools: the engine's `remember` / `recall` stand in (the app's are not sent twice).
        self.assertEqual(plan.builtin_tools, [])
        self.assertNotIn("remember", [t.name for t in plan.app_tools])
        self.assertIn("`remember` (save a memory)", plan.base_prompt)
        self.assertNotIn("official text", plan.base_prompt)
        self.assertGreater(plan.breakdown["memory_index"], 0)

    def test_character_prompt_is_cut(self) -> None:
        plan = self._plan(_settings())
        self.assertLess(plan.base_prompt.count("You are Jarvis."), 200)

    def test_forced_off(self) -> None:
        with mock.patch.dict(os.environ, {"JARVIS_LEAN_MODE": "off"}):
            self.assertIsNone(self._plan(_settings()))


class TestNotice(unittest.TestCase):
    def test_language(self) -> None:
        self.assertEqual(lean.notice("auto", False), lean.NOTICE["en"])
        self.assertEqual(lean.notice("auto", True), lean.NOTICE["bn"])
        self.assertEqual(lean.notice("bn", False), lean.NOTICE["bn"])
        self.assertEqual(lean.notice("en", True), lean.NOTICE["en"])


class TestOpen(unittest.TestCase):
    def setUp(self) -> None:
        self.opened: list[str] = []
        self.menu = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.menu, True)
        os.makedirs(os.path.join(self.menu, "Spotify Folder"))
        for name in ("Spotify Folder/Spotify.lnk", "Spotify Folder/Uninstall Spotify.lnk", "Visual Studio Code.lnk", "readme.txt"):
            Path(self.menu, name).write_text("x")

    class _Shortcuts:
        """What each test shortcut starts (the real list reads the .lnk file)."""

        STARTS = {"Spotify.lnk": "C:\\Program Files\\Spotify\\Spotify.exe", "Visual Studio Code.lnk": "C:\\Program Files\\Code\\Code.exe",
                  "Git Bash.lnk": "C:\\Program Files\\Git\\git-bash.exe", "Tools.lnk": "C:\\Windows\\System32\\cmd.exe"}

        def shortcut(self, path):
            from jarvis_voice.apps import Shortcut

            target = self.STARTS.get(os.path.basename(path))
            return Shortcut(target=target, arguments="", advertised=False) if target else None

    def _open(self, target):
        return lean.open_target(target, starter=self.opened.append, dirs=[self.menu], catalog=self._Shortcuts())

    def test_web_page(self) -> None:
        ok, _ = self._open("https://example.com/a?b=1")
        self.assertTrue(ok)
        self.assertEqual(self.opened, ["https://example.com/a?b=1"])

    def test_app_by_name(self) -> None:
        self.assertTrue(self._open("spotify")[0])
        self.assertTrue(self.opened[-1].endswith("Spotify.lnk"))
        self.assertTrue(self._open("Visual Studio")[0])
        self.assertTrue(self.opened[-1].endswith("Visual Studio Code.lnk"))
        self.assertTrue(self._open("Notepad")[0])
        self.assertEqual(self.opened[-1], "notepad.exe")

    def test_nothing_else_runs(self) -> None:
        for target in ("C:\\Windows\\System32\\cmd.exe", "cmd /c del x", "file:///C:/x.bat", "javascript:alert(1)",
                       "..\\x", "", "no such app here", "readme"):
            ok, _ = self._open(target)
            self.assertFalse(ok, target)
        self.assertEqual(self.opened, [])

    def test_shells_are_refused_as_launch_app_refuses_them(self) -> None:
        for name in ("Git Bash.lnk", "Tools.lnk", "Unreadable.lnk"):
            Path(self.menu, name).write_text("x")
        for target in ("git bash", "tools", "unreadable"):
            ok, text = self._open(target)
            self.assertFalse(ok, target)
            self.assertIn("Nothing ran", text)
        self.assertEqual(self.opened, [])


class TestPipeline(ClearCache):
    """build_agent_llm wires the plan (no CLI process is started)."""

    def _config(self, provider: str):
        from jarvis_voice import pipeline
        from jarvis_voice.bridge import AppChannel, ToolBridge

        home = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, home, True)
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": home}):
            settings = _settings(provider)
            channel = AppChannel()
            llm = pipeline.build_agent_llm(settings, channel, ToolBridge(channel))
        return llm._brain._config

    def test_ollama_small_window_goes_lean(self) -> None:
        cfg = self._config("ollama")
        self.assertIsNotNone(cfg.lean)
        self.assertNotIn("PowerShell", cfg.builtin_tools)
        self.assertFalse(cfg.floor)
        self.assertFalse(cfg.tasks)
        self.assertFalse(cfg.persist)
        self.assertEqual(cfg.capabilities, [])
        self.assertEqual(cfg.system_prompt, cfg.lean.prompt)
        self.assertLessEqual(len(cfg.app_tools), len(lean.LEAN_APP_TOOLS))

    def test_cloud_brain_keeps_everything(self) -> None:
        cfg = self._config("anthropic")
        self.assertIsNone(cfg.lean)
        self.assertIn(hostos.SHELL_TOOL, cfg.builtin_tools)
        self.assertTrue(cfg.tasks)
        self.assertEqual(len(cfg.app_tools), len(APP_TOOLS))


class TestBrainRotation(ClearCache):
    """agent.py: the session's own record, the fresh notebook when full, learning from an overflow."""

    def _brain(self):
        from jarvis_voice import pipeline
        from jarvis_voice.bridge import AppChannel, ToolBridge

        home = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, home, True)
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": home}):
            channel = AppChannel()
            return pipeline.build_agent_llm(_settings(), channel, ToolBridge(channel))._brain

    def test_full_notebook_starts_fresh_with_latest_lines(self) -> None:
        import asyncio

        brain = self._brain()
        rotated: list[str] = []

        async def fake_rotate() -> None:
            rotated.append("yes")
            brain._rotating = None
            brain._ready.set()

        async def run() -> None:
            brain._ready.set()
            brain._lean_turns.append(lean.Turn("user", "what is six times seven"))
            brain._lean_reply = ["Forty ", "two."]
            brain._ctx_used = 100  # small: nothing happens
            with mock.patch.object(brain, "_lean_rotate", fake_rotate):
                brain._lean_turn_over(mock.Mock())
                self.assertEqual(brain._lean_turns[-1], lean.Turn("assistant", "Forty two."))
                self.assertIsNone(brain._rotating)
                brain._ctx_used = brain._config.lean.rotate_at + 1
                brain._lean_turn_over(mock.Mock())
                self.assertFalse(brain._ready.is_set(), "say() waits for the fresh notebook")
                await brain._rotating

        asyncio.run(run())
        self.assertEqual(rotated, ["yes"])
        prompt = brain._config.lean.prompt_with(lean.trim_history(brain._lean_turns, 500, "Alex"))
        self.assertIn("Alex: what is six times seven", prompt)
        self.assertIn("You: Forty two.", prompt)

    def test_overflow_teaches_the_window(self) -> None:
        brain = self._brain()
        brain._lean_learn("API Error: 400 request (9000 tokens) exceeds the available context size (4096 tokens)")
        self.assertTrue(brain._lean_shrink)
        self.assertEqual(lean.context_size("http://127.0.0.1:9", "hunter-fast:latest"), (4096, "error"))
        brain._lean_shrink = False
        brain._lean_learn("model not found")
        self.assertFalse(brain._lean_shrink)


if __name__ == "__main__":
    unittest.main()
