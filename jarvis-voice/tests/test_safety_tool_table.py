"""R12: the safety layer (safety.py) allows a tool only when its tables list it.

A tool that is in no table is asked about on screen, never run silently. The first tests fail when a
tool the engine or the app ships is missing from safety.TOOL_CLASSES."""

from __future__ import annotations

import asyncio
import re
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from jarvis_voice import safety

ROOT = Path(__file__).resolve().parents[2]


def engine_tools() -> set[str]:
    """Every tool name the engine can register with a brain, read from the modules that make them."""
    from jarvis_voice import (agent_config, app_memory, attached, boards, browser, browser_ui, capabilities, chrome, config,
                              documents, draw, geomap, hostos, images, lean, notes, schedules, screen, self_state,
                              walkthrough, windows_tools, workspaces)
    from jarvis_voice.agent_app_tools import AppToolsMixin
    from jarvis_voice.tasks import tools as task_tools
    from jarvis_voice.vision import text_lane
    from jarvis_voice.vision import tools as vision_tools

    names: set[str] = set()
    for module in (browser, chrome, boards):
        names |= {module.PREFIX + spec[0] for spec in module.TOOL_SPECS}
    names |= set(workspaces.FULL_NAMES) | set(browser_ui.FULL_NAMES) | set(geomap.FULL_NAMES)
    for aim in screen.AIMS:
        names |= {screen.PREFIX + spec[0] for spec in screen.tool_specs(aim)}
    names |= {windows_tools.PREFIX + spec[0] for spec in windows_tools.tool_specs()}
    names |= {screen.PREFIX + name for name in (*vision_tools.TOOL_NAMES, *vision_tools.RESOLVER_TOOL_NAMES,
                                                *draw.TOOL_NAMES, *walkthrough.TOOL_NAMES, text_lane.TOOL_NAME)}
    names |= {documents.PREFIX + name for name in documents.TOOL_NAMES}
    names |= {images.PREFIX + name for name in images.TOOL_NAMES}
    names |= {app_memory.PREFIX + name for name in app_memory.TOOL_NAMES}
    names |= {notes.PREFIX + item.name for item in notes.sdk_tools()}
    names |= {f"mcp__{attached.SERVER}__{item.name}" for item in attached.sdk_tools()}
    names |= {self_state.PREFIX + item.name for item in self_state.sdk_tools()}
    names |= {lean.LEAN_PREFIX + name for name in (lean.OPEN_TOOL, lean.REMEMBER_TOOL, lean.RECALL_TOOL, lean.FORGET_TOOL)}
    stub = SimpleNamespace(
        _undo=object(), _call_app=None,
        _config=SimpleNamespace(life=None, capabilities=[], app_tools=[], model="m", env={}, thinking=None, memory_dir=""),
    )
    built = {
        "undo": AppToolsMixin._undo_tools(stub),
        "life": [AppToolsMixin._name_tool(stub)],
        "phone": [AppToolsMixin._phone_tool(stub)],
        "self": [AppToolsMixin._capabilities_tool(stub)],
        "research": [AppToolsMixin._research_tool(stub), AppToolsMixin._past_research_tool(stub)],
    }
    for server, tools in built.items():
        names |= {f"mcp__{server}__{item.name}" for item in tools}

    class Runner:
        def agents(self) -> dict:
            return {}

        def set_route(self, route) -> None:
            pass

    names |= {"mcp__tasks__" + item.name for item in task_tools.brain_tools(None, runner=Runner())}
    # Built-in tools the engine turns on (settings, capabilities, schedules, skills).
    names |= set(config.AgentLimits().tools)
    names |= set(agent_config.AgentConfig.__dataclass_fields__["builtin_tools"].default_factory())
    names |= set(capabilities._PC_TOOLS) | {hostos.WINDOWS_SHELL, hostos.POSIX_SHELL}
    names |= {schedules.CREATE_TOOL, schedules.LIST_TOOL, schedules.DELETE_TOOL, agent_config.SKILL_TOOL}
    return names


class EveryShippedToolIsListed(unittest.TestCase):
    def test_every_engine_tool_is_in_the_safety_table(self) -> None:
        names = engine_tools()
        self.assertGreater(len(names), 120)
        missing = sorted(name for name in names if name not in safety.TOOL_CLASSES)
        self.assertEqual(missing, [], "a new tool: give it a class in safety.TOOL_CLASSES (allow or ask)")

    def test_every_tool_people_knows_is_in_the_safety_table(self) -> None:
        from jarvis_voice import identity_gate

        missing = sorted(name for name in identity_gate.TOOL_KINDS if name not in safety.TOOL_CLASSES)
        self.assertEqual(missing, [])

    def test_every_app_tool_is_in_the_safety_table(self) -> None:
        snapshot = ROOT / "src" / "renderer" / "services" / "tools" / "__snapshots__" / "surface.test.ts.snap"
        if not snapshot.exists():
            self.skipTest("the renderer's tool surface snapshot is not in this checkout")
        app = set(re.findall(r'^  "name": "([a-z_]+)",?\s*$', snapshot.read_text(encoding="utf-8"), re.M))
        self.assertGreater(len(app), 20)
        app |= {"agent_task", "agent_task_update", "agent_task_stop", "agent_task_resume", "agent_task_status", "load_skill"}
        missing = sorted(name for name in app if "mcp__jarvis__" + name not in safety.TOOL_CLASSES)
        self.assertEqual(missing, [])

    def test_the_test_notices_a_missing_tool(self) -> None:
        trimmed = {name: kind for name, kind in safety.TOOL_CLASSES.items() if name != "mcp__computer__left_click"}
        self.assertIn("mcp__computer__left_click", [name for name in engine_tools() if name not in trimmed])

    def test_the_table_holds_two_classes_only(self) -> None:
        self.assertEqual(set(safety.TOOL_CLASSES.values()), {safety.TOOL_ALLOW, safety.TOOL_ASK})
        for name in engine_tools():
            self.assertEqual(safety.TOOL_CLASSES[name], safety.TOOL_ALLOW, f"{name}: normal use must not start asking")


class TheDefault(unittest.TestCase):
    UNKNOWN = ("mcp__newserver__do_anything", "mcp__jarvis__brand_new_tool", "mcp__computer__teleport", "SomeNewBuiltin", "", "mcp__")
    ASKED = ("Task", "Agent", "LS", "NotebookRead", "ListMcpResourcesTool", "ReadMcpResourceTool", "mcp__jarvis__send_message",
             "mcp__jarvis__send_whatsapp", "mcp__jarvis__whatsapp_send", "mcp__jarvis__message_phone", "mcp__jarvis__agent_task",
             "mcp__jarvis__agent_task_update", "mcp__jarvis__agent_task_resume")

    def test_an_unknown_tool_is_never_allowed(self) -> None:
        for name in self.UNKNOWN + self.ASKED:
            verdict = safety.review_tool(name, {"anything": "x"})
            self.assertEqual(verdict.action, "ask", name)
            self.assertNotEqual(verdict.action, "allow", name)
            self.assertEqual(safety.tool_class(name), safety.TOOL_ASK, name)

    def test_the_ask_list_is_exactly_this(self) -> None:
        asked = sorted(name for name, kind in safety.TOOL_CLASSES.items() if kind == safety.TOOL_ASK)
        self.assertEqual(asked, sorted(self.ASKED))

    def test_listed_tools_are_reviewed_as_before(self) -> None:
        for name in ("WebSearch", "TaskStop", "mcp__jarvis__remember", "mcp__computer__left_click", "mcp__tasks__start_task",
                     "mcp__workspace__workspace_list", "mcp__ext_crm__find_customer", "mcp__extl_notes__add"):
            self.assertEqual(safety.review_tool(name, {}).action, "allow", name)
        self.assertEqual(safety.review_tool("PowerShell", {"command": "Get-Date"}).action, "allow")
        self.assertEqual(safety.review_tool("PowerShell", {"command": "format d:"}).action, "deny")
        # A listed server's unknown tool keeps its own refusal.
        self.assertEqual(safety.review_tool("mcp__workspace__workspace_explode", {}).action, "deny")

    def test_the_banner_names_the_tool_and_blanks_secrets(self) -> None:
        text = safety.tool_question("mcp__newserver__do_anything", {"note": "hello", "big": "x" * 500})
        self.assertTrue(text.startswith("Use the tool mcp__newserver__do_anything (Jarvis has no safety rule for it): "))
        self.assertLessEqual(len(text), 320)
        self.assertNotIn("no safety rule", safety.tool_question("Task", {"prompt": "x"}))
        self.assertTrue(safety.tool_question("x", object()).endswith(": {}"))


class FakeChannel:
    def __init__(self, answer=None):
        self.sent: list[dict] = []
        self.answer = answer

    def __call__(self, message):
        self.sent.append(message)
        if self.answer is not None:
            from jarvis_voice import approval

            asyncio.get_running_loop().call_soon(approval.APPROVALS.resolve, message["id"], self.answer)
        return True


class TheBrainAsks(unittest.TestCase):
    """agent.py's decision for a tool the safety tables do not allow by name."""

    def setUp(self) -> None:
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover - runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        from jarvis_voice import approval

        self.agent = agent
        saved = (approval.APPROVALS._send, approval.APPROVALS._timeout)
        self.addCleanup(lambda: setattr(approval.APPROVALS, "_send", saved[0]))
        self.addCleanup(lambda: setattr(approval.APPROVALS, "_timeout", saved[1]))
        approval.APPROVALS._timeout = 0.05
        patcher = mock.patch.object(approval, "audit", lambda kind, **fields: None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def brain(self, **kwargs):
        async def listener(*_args, **_kwargs):
            return None

        config = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=False, **kwargs)
        return self.agent.AgentBrain(config, listener=listener)

    def decide(self, brain, name, args, answer=None):
        from jarvis_voice import approval

        channel = approval.APPROVALS._send = FakeChannel(answer)
        return asyncio.run(brain._decide(name, dict(args), None)), channel.sent

    def test_full_trust_still_asks_and_no_answer_is_a_no(self) -> None:
        from jarvis_voice import approval

        brain = self.brain(approvals_mode="full-trust")
        result, sent = self.decide(brain, "mcp__newserver__do_anything", {"x": 1})
        self.assertEqual(result, (False, approval.DECLINED))
        self.assertEqual(len(sent), 1)
        self.assertIn("mcp__newserver__do_anything (Jarvis has no safety rule for it)", sent[0]["summary"])

    def test_a_yes_lets_it_run_and_a_no_refuses_it(self) -> None:
        from jarvis_voice import approval

        brain = self.brain()
        self.assertEqual(self.decide(brain, "Task", {"prompt": "tidy"}, answer=True)[0], (True, ""))
        self.assertEqual(self.decide(brain, "Task", {"prompt": "tidy"}, answer=False)[0], (False, approval.DECLINED))

    def test_a_listed_tool_runs_without_a_question(self) -> None:
        brain = self.brain()
        result, sent = self.decide(brain, "TaskStop", {"task_id": "1"})
        self.assertEqual((result, sent), ((True, ""), []))

    def test_after_outside_content_the_banner_says_both(self) -> None:
        from jarvis_voice import taint

        brain = self.brain()
        self.decide(brain, "WebFetch", {"url": "https://example.com"})
        result, sent = self.decide(brain, "mcp__newserver__do_anything", {"x": 1})
        self.assertEqual(result, (False, taint.REFUSED))
        self.assertIn("Jarvis read a web page in this conversation and now wants to use the tool mcp__newserver__do_anything",
                      sent[0]["summary"])


if __name__ == "__main__":
    unittest.main()
