"""Clean-room stage 1 (agent-parts): black-box tests for agent_config.py.

Spec: docs/cleanroom/agent-parts.md, section 4. Keys in this file are placeholders built by
concatenation; none is a real credential.
"""

from __future__ import annotations

import dataclasses
import json
import os
import tempfile
import unittest

try:
    from jarvis_voice import agent_config as cfg
    from jarvis_voice import hostos

    ERROR = ""
except ImportError as error:
    cfg = None
    ERROR = str(error)

KEY = "test" + "-" + "placeholder"
TICKET = "ticket" + "-" + "one"
MODELS = ("ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL")


@unittest.skipIf(cfg is None, f"engine imports missing: {ERROR}")
class Dataclasses(unittest.TestCase):
    def test_app_tool(self) -> None:
        tool = cfg.AppTool("recall", "Look up memory", {"type": "object"})
        self.assertEqual((tool.name, tool.description, tool.schema), ("recall", "Look up memory", {"type": "object"}))
        self.assertEqual(cfg.AppTool(name="a", description="b", schema={}).name, "a")

    def test_agent_config_defaults(self) -> None:
        config = cfg.AgentConfig(model="m", system_prompt="p", env={"ANTHROPIC_API_KEY": KEY}, cwd="/w")
        expected = {
            "effort": "low", "thinking": None, "app_tools": [], "max_turns": 40, "floor": False, "session_id": "",
            "resume": False, "fresh_system_prompt": None, "memory_dir": "", "memory_card": False, "life": None,
            "phone": False, "capabilities": [], "tasks": False, "app_memory": False, "voice": True, "persist": True,
            "ladder": [], "rung": 0, "brain_label": "", "skills_plugin": "", "skills": [], "skill_permissions": {},
            "skills_locked_dirs": [], "persona_tools": [], "voice_gender": "female", "voice_script": "bengali",
            "approve_irreversible": False, "approvals_mode": "full-trust", "lean": None, "lean_rungs": {},
            "language": "auto", "guards": None, "images": None, "connectors": [], "lite": False, "blind": False,
            "blind_rungs": (), "retry_effort": None, "strong_rung": None, "recall_retry": False,
        }
        for name, value in expected.items():
            self.assertEqual(getattr(config, name), value, name)
        self.assertEqual(config.builtin_tools, [hostos.SHELL_TOOL, "Read", "Write", "Edit", "Glob", "Grep", "TaskStop"])

    def test_required_fields_come_first(self) -> None:
        names = [field.name for field in dataclasses.fields(cfg.AgentConfig)]
        self.assertEqual(names[:4], ["model", "system_prompt", "env", "cwd"])
        config = cfg.AgentConfig("m", "p", {}, "/w")
        self.assertEqual(config.cwd, "/w")

    def test_mutable_defaults_are_fresh(self) -> None:
        one = cfg.AgentConfig(model="m", system_prompt="p", env={}, cwd="/w")
        two = cfg.AgentConfig(model="m", system_prompt="p", env={}, cwd="/w")
        one.builtin_tools.append("Extra")
        one.app_tools.append(cfg.AppTool("x", "y", {}))
        self.assertNotIn("Extra", two.builtin_tools)
        self.assertEqual(two.app_tools, [])

    def test_env_never_in_repr(self) -> None:
        config = cfg.AgentConfig(model="m", system_prompt="p", env={"ANTHROPIC_API_KEY": KEY}, cwd="/w")
        self.assertNotIn(KEY, repr(config))
        self.assertNotIn("ANTHROPIC_API_KEY", repr(config))


@unittest.skipIf(cfg is None, f"engine imports missing: {ERROR}")
class Environments(unittest.TestCase):
    def test_base_env(self) -> None:
        env = cfg.base_env("C:/home")
        expected = {
            "CLAUDE_CONFIG_DIR": "C:/home", "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1",
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "DISABLE_AUTOUPDATER": "1", "ENABLE_TOOL_SEARCH": "false",
            "CLAUDE_AGENT_SDK_CLIENT_APP": "jarvis-ai", "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB": "1",
        }
        if hostos.IS_WINDOWS:
            expected["CLAUDE_CODE_USE_POWERSHELL_TOOL"] = "1"
        self.assertEqual(env, expected)
        self.assertEqual(cfg._SHELL_ENV, {"CLAUDE_CODE_USE_POWERSHELL_TOOL": "1"} if hostos.IS_WINDOWS else {})

    def test_memory_options(self) -> None:
        self.assertEqual(cfg.memory_options(""), ({"CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1"}, None))
        env, settings = cfg.memory_options("D:/mem")
        self.assertEqual(env, {"CLAUDE_CODE_DISABLE_AUTO_MEMORY": "0"})
        self.assertEqual(json.loads(settings), {"autoMemoryDirectory": "D:/mem"})

    def test_key_env(self) -> None:
        self.assertEqual(cfg.key_env(KEY), {"ANTHROPIC_API_KEY": KEY})

    def test_openrouter_env(self) -> None:
        self.assertEqual(cfg.OPENROUTER_ANTHROPIC_URL, "https://openrouter.ai/api")
        env = cfg.openrouter_env(KEY, "anthropic/claude-haiku-5.5")
        self.assertEqual(env["ANTHROPIC_BASE_URL"], "https://openrouter.ai/api")
        self.assertEqual(env["ANTHROPIC_AUTH_TOKEN"], KEY)
        self.assertEqual(env["ANTHROPIC_API_KEY"], "")
        for name in MODELS:
            self.assertEqual(env[name], "anthropic/claude-haiku-5.5")

    def test_gemini_env_carries_only_the_ticket(self) -> None:
        env = cfg.gemini_env("http://127.0.0.1:5000", TICKET, "gemini-3.1-flash-lite")
        self.assertEqual(env["ANTHROPIC_BASE_URL"], "http://127.0.0.1:5000")
        self.assertEqual(env["ANTHROPIC_AUTH_TOKEN"], TICKET)
        self.assertEqual(env["ANTHROPIC_API_KEY"], "")
        for name in MODELS:
            self.assertEqual(env[name], "gemini-3.1-flash-lite")
        self.assertEqual(env["CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS"], "1")
        self.assertEqual(env["DISABLE_NON_ESSENTIAL_MODEL_CALLS"], "1")
        self.assertEqual(env["NO_PROXY"], "127.0.0.1,localhost")
        self.assertEqual(env["no_proxy"], "127.0.0.1,localhost")

    def test_ollama_env_and_base(self) -> None:
        env = cfg.ollama_env("http://192.168.10.41:11434", "qwen3")
        self.assertEqual(env["ANTHROPIC_BASE_URL"], "http://192.168.10.41:11434")
        self.assertEqual(env["ANTHROPIC_AUTH_TOKEN"], "ollama")
        self.assertEqual(env["ANTHROPIC_API_KEY"], "")
        for name in MODELS:
            self.assertEqual(env[name], "qwen3")
        self.assertEqual(env["CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS"], "1")
        self.assertEqual(env["DISABLE_NON_ESSENTIAL_MODEL_CALLS"], "1")
        self.assertEqual(env["NO_PROXY"], "127.0.0.1,localhost,192.168.10.41")
        self.assertEqual(env["no_proxy"], env["NO_PROXY"])
        self.assertEqual(cfg.ollama_base(env), "http://192.168.10.41:11434")
        self.assertEqual(cfg.ollama_base(cfg.key_env(KEY)), "")
        self.assertEqual(cfg.ollama_base({"ANTHROPIC_BASE_URL": "http://x", "ANTHROPIC_AUTH_TOKEN": TICKET}), "")
        self.assertEqual(cfg.ollama_base(None), "")

    def test_cloud_env(self) -> None:
        self.assertEqual(cfg.cloud_env("https://gw.example/v1", TICKET, "voice"), {
            "ANTHROPIC_BASE_URL": "https://gw.example/v1", "ANTHROPIC_AUTH_TOKEN": TICKET,
            "ANTHROPIC_CUSTOM_HEADERS": "x-jarvis-purpose: voice",
        })


@unittest.skipIf(cfg is None, f"engine imports missing: {ERROR}")
class Skills(unittest.TestCase):
    def test_constants(self) -> None:
        self.assertEqual(cfg.SKILL_TOOL, "Skill")
        self.assertEqual(cfg.SKILL_SETTINGS, {"disableBundledSkills": True, "disableSkillShellExecution": True})

    def test_skill_options(self) -> None:
        self.assertEqual(cfg.skill_options("", ["jarvis:a"]), {})
        self.assertEqual(cfg.skill_options("D:/plugin", []), {})
        self.assertEqual(cfg.skill_options("D:/plugin", ["jarvis:a"]),
                         {"plugins": [{"type": "local", "path": "D:/plugin"}], "skills": ["jarvis:a"]})

    def test_skill_label_shows_the_short_name_only(self) -> None:
        label = cfg.skill_label({"skill": " /jarvis:weekly-report "})
        self.assertIn("weekly-report", label)
        self.assertNotIn("jarvis:", label)
        self.assertIn("plain", cfg.skill_label({"skill": "plain"}))
        generic = cfg.skill_label({})
        self.assertTrue(generic)
        self.assertEqual(generic, cfg.skill_label({"skill": "  "}))
        self.assertLessEqual(len(cfg.skill_label({"skill": "x" * 200})), 120)


@unittest.skipIf(cfg is None, f"engine imports missing: {ERROR}")
class MemoryFolder(unittest.TestCase):
    def test_inside_outside(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            memory = os.path.join(tmp, "mem")
            self.assertTrue(cfg.in_memory_dir(memory, memory))
            self.assertTrue(cfg.in_memory_dir(memory + os.sep, memory))
            self.assertTrue(cfg.in_memory_dir(os.path.join(memory, "notes", "a.md"), memory + os.sep))
            self.assertFalse(cfg.in_memory_dir(os.path.join(tmp, "mem2", "a.md"), memory))
            self.assertFalse(cfg.in_memory_dir(os.path.join(tmp, "other.md"), memory))
            self.assertFalse(cfg.in_memory_dir("", memory))
            self.assertFalse(cfg.in_memory_dir(os.path.join(memory, "a.md"), ""))
            if os.name == "nt":
                self.assertTrue(cfg.in_memory_dir(os.path.join(memory.upper(), "A.MD"), memory))


@unittest.skipIf(cfg is None, f"engine imports missing: {ERROR}")
class PromptSurface(unittest.TestCase):
    def test_line(self) -> None:
        tools = [cfg.AppTool("recall", "Look up", {"type": "object"}), cfg.AppTool("remember", "", {})]
        config = cfg.AgentConfig(model="m", system_prompt="x" * 400, env={}, cwd="/w", app_tools=tools)
        size = sum(len(t.name) + len(t.description) + len(json.dumps(t.schema)) for t in tools)
        line = cfg.prompt_surface(config)
        self.assertIn("system 400 chars", line)
        self.assertIn(f"2 app tools {size} chars", line)
        self.assertIn(f"{len(config.builtin_tools)} built-in tools", line)
        self.assertIn(f"about {round((400 + size) / 4)} tokens", line)


if __name__ == "__main__":
    unittest.main()
