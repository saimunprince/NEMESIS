"""The "Your world" brief (jarvis_voice/world.py): the read-only guard, the web search hand-off
to the app, and one brief from request to "done".

No Claude Code process and no network: `claude_agent_sdk.ClaudeSDKClient` is a scripted fake,
the search tool is taken from the options the engine builds, and the "search" events are
answered through `world.search_result` the way the app's main process does.
"""

from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import claude_agent_sdk  # noqa: E402
from claude_agent_sdk import AssistantMessage, PermissionResultAllow, PermissionResultDeny, ResultMessage, TextBlock, ToolUseBlock  # noqa: E402

from jarvis_voice import bg_gate, gemini_relay, host, world  # noqa: E402
from jarvis_voice.config import ConfigError  # noqa: E402


def said(text: str, error: str | None = None) -> AssistantMessage:
    return AssistantMessage(content=[TextBlock(text)], model="m", error=error)


def used_tool(name: str = world.SEARCH_TOOL_FULL) -> AssistantMessage:
    return AssistantMessage(content=[TextBlock("searching"), ToolUseBlock("t1", name, {})], model="m")


def result(**fields) -> ResultMessage:
    base = dict(subtype="success", duration_ms=1, duration_api_ms=1, is_error=False, num_turns=1, session_id="s")
    base.update(fields)
    return ResultMessage(**base)


class FakeClient:
    """Stands in for ClaudeSDKClient. `script` items are messages to yield, exceptions to
    raise, or `async def step(client)` callables to run in the middle of the answer."""

    script: list = []
    connect_error: BaseException | None = None
    made: list["FakeClient"] = []

    def __init__(self, options=None) -> None:
        self.options = options
        self.queries: list = []
        self.interrupted = False
        self.disconnected = False
        type(self).made.append(self)

    async def connect(self) -> None:
        if type(self).connect_error is not None:
            raise type(self).connect_error

    async def query(self, prompt) -> None:
        self.queries.append(prompt)

    async def receive_response(self):
        for item in list(type(self).script):
            if isinstance(item, BaseException):
                raise item
            if callable(item):
                await item(self)
            else:
                yield item

    async def interrupt(self) -> None:
        self.interrupted = True

    async def disconnect(self) -> None:
        self.disconnected = True


async def hang(_client) -> None:
    await asyncio.sleep(3600)


class WorldCase(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        base = os.path.realpath(self._tmp.name)
        self.home = os.path.join(base, "userData", "voice-beta-agent")
        self.memory = os.path.join(base, "userData", "Memory", "u-1")
        self.outside = os.path.join(base, "elsewhere")
        for folder in (self.home, self.memory, self.outside):
            os.makedirs(folder)
        env = mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": self.home})
        env.start()
        self.addCleanup(env.stop)
        self.addCleanup(self._tmp.cleanup)

        self.events: list[dict] = []
        emit = mock.patch.object(host, "emit", lambda event, **fields: self.events.append({"event": event, **fields}))
        emit.start()
        self.addCleanup(emit.stop)

        class Client(FakeClient):
            script = []
            connect_error = None
            made = []

        self.Client = Client
        sdk = mock.patch.object(claude_agent_sdk, "ClaudeSDKClient", Client)
        sdk.start()
        self.addCleanup(sdk.stop)

        # The search tool the engine hands to the SDK, kept so a test can call it like the CLI would.
        self.search_tools: list = []
        real_server = claude_agent_sdk.create_sdk_mcp_server

        def keep_tools(name, version="1.0.0", tools=None):
            self.search_tools.extend(tools or [])
            return real_server(name=name, version=version, tools=tools)

        server = mock.patch.object(claude_agent_sdk, "create_sdk_mcp_server", keep_tools)
        server.start()
        self.addCleanup(server.stop)

        saved = bg_gate.GATE
        bg_gate.GATE = bg_gate.Gate()
        self.addCleanup(lambda: setattr(bg_gate, "GATE", saved))

    async def asyncTearDown(self) -> None:
        await world.close_all()
        world._runs.clear()  # a failed test must not leave its run behind for the next one

    def payload(self, run: str = "w1", **extra) -> dict:
        base = {
            "run": run,
            "system": "Write today's brief.",
            "prompt": "Today is Monday.",
            "memory_dir": self.memory,
            "config": {
                "mode": "custom",
                "voice": "live",
                "keys": {"gemini": "g-key", "anthropic": "a-key"},
                "brain": {"provider": "anthropic", "model": "claude-sonnet-5-5"},
            },
        }
        base.update(extra)
        return base

    def of_kind(self, kind: str, run: str | None = None) -> list[dict]:
        return [e for e in self.events if e["event"] == "world" and e["kind"] == kind and (run is None or e["run"] == run)]

    async def until(self, check, what: str = "the expected event"):
        for _ in range(1000):
            found = check()
            if found:
                return found
            await asyncio.sleep(0.005)
        self.fail(f"{what} never came")

    async def closed(self, run: str, kind: str) -> None:
        """The "done" notice comes just before the brain is closed: wait for the run's task to end."""
        tasks = {t for t in asyncio.all_tasks() if t.get_name() == f"jarvis-{kind}-{run}"}
        if tasks:
            await asyncio.wait(tasks, timeout=2)

    async def done(self, run: str = "w1") -> dict:
        found = (await self.until(lambda: self.of_kind("done", run), f"the end of {run}"))[0]
        await self.closed(run, "world")
        return found

    async def brief(self, script: list, run: str = "w1", **extra) -> dict:
        self.Client.script = script
        started = await world.run(self.payload(run, **extra))
        self.assertEqual(started.get("ok"), True, started)
        return await self.done(run)

    async def search(self, query, answer: dict | None, run: str = "w1") -> dict:
        """Call the search tool as the CLI would; answer its "search" event as the app would."""
        before = len(self.of_kind("search", run))
        call = asyncio.ensure_future(self.search_tools[-1].handler({"query": query}))
        if answer is not None:
            asked = (await self.until(lambda: self.of_kind("search", run)[before:], "the search event"))[0]
            self.assertTrue(world.search_result({"run": run, "id": asked["id"], **answer}))
        return await call


# ── The guard (pure) ─────────────────────────────────────────────────────────


class InsideTest(WorldCase):
    def test_a_path_is_inside_only_when_it_resolves_under_the_folder(self) -> None:
        self.assertTrue(world.inside(self.memory, self.memory))
        self.assertTrue(world.inside(os.path.join(self.memory, "people", "a.md"), self.memory))
        self.assertTrue(world.inside(os.path.join(self.memory, "people", "..", "a.md"), self.memory))
        self.assertFalse(world.inside(os.path.join(self.memory, "..", "u-2", "a.md"), self.memory))
        self.assertFalse(world.inside(self.outside, self.memory))
        # A folder whose name only starts the same is another folder.
        self.assertFalse(world.inside(self.memory + "-old", self.memory))
        self.assertFalse(world.inside(os.path.dirname(self.memory), self.memory))

    def test_nothing_is_inside_nothing(self) -> None:
        self.assertFalse(world.inside("", self.memory))
        self.assertFalse(world.inside(None, self.memory))
        self.assertFalse(world.inside(os.path.join(self.memory, "a.md"), ""))
        self.assertFalse(world.inside("bad\x00path", self.memory))

    @unittest.skipUnless(os.name == "nt", "Windows paths are case-insensitive")
    def test_case_does_not_matter_on_windows(self) -> None:
        self.assertTrue(world.inside(os.path.join(self.memory.upper(), "A.MD"), self.memory.lower()))


class ReviewTest(WorldCase):
    def check(self, name: str, args: dict, searches: int = 0, max_searches: int = 3, reads: int = 0) -> tuple[bool, str]:
        return world.review(name, args, self.memory, searches, max_searches, reads)

    def test_search_is_allowed_up_to_the_limit(self) -> None:
        self.assertEqual(self.check(world.SEARCH_TOOL_FULL, {"query": "weather"}, searches=2), (True, ""))
        self.assertEqual(self.check(world.SEARCH_TOOL_FULL, {"query": "weather"}, searches=3), (False, world.SEARCH_LIMIT_TEXT))
        # Search needs no memory folder.
        self.assertEqual(world.review(world.SEARCH_TOOL_FULL, {}, "", 0, 1), (True, ""))

    def test_nothing_that_writes_or_runs(self) -> None:
        for tool in ("Write", "Edit", "PowerShell", "Bash", "WebFetch", "WebSearch", "mcp__other__web_search", world.SEARCH_TOOL):
            self.assertEqual(self.check(tool, {"file_path": os.path.join(self.memory, "a.md")}), (False, world.NO_OTHER_TOOLS), tool)

    def test_without_a_memory_folder_there_is_nothing_to_read(self) -> None:
        self.assertEqual(world.review("Read", {"file_path": os.path.join(self.memory, "a.md")}, "", 0, 3), (False, world.NO_OTHER_TOOLS))

    def test_reading_stays_inside_the_memory_folder(self) -> None:
        self.assertEqual(self.check("Read", {"file_path": os.path.join(self.memory, "a.md")}), (True, ""))
        self.assertEqual(self.check("Read", {"file_path": os.path.join(self.outside, "a.md")}), (False, world.OUTSIDE_MEMORY))
        self.assertEqual(self.check("Read", {}), (False, world.OUTSIDE_MEMORY))
        self.assertEqual(self.check("Grep", {"pattern": "x"}), (True, ""))
        self.assertEqual(self.check("Grep", {"pattern": "x", "path": self.outside}), (False, world.OUTSIDE_MEMORY))
        self.assertEqual(self.check("Glob", {"pattern": "*.md", "path": self.memory}), (True, ""))
        self.assertEqual(self.check("Glob", {"pattern": "../../*"}), (False, world.OUTSIDE_MEMORY))
        self.assertEqual(self.check("Glob", {"pattern": os.path.join(self.outside, "*")}), (False, world.OUTSIDE_MEMORY))

    def test_read_limit(self) -> None:
        args = {"file_path": os.path.join(self.memory, "a.md")}
        self.assertEqual(self.check("Read", args, reads=world.MAX_READS - 1), (True, ""))
        self.assertEqual(self.check("Read", args, reads=world.MAX_READS), (False, world.READ_LIMIT_TEXT))
        # Searching is still possible after the notes are read.
        self.assertEqual(self.check(world.SEARCH_TOOL_FULL, {}, reads=world.MAX_READS), (True, ""))


# ── The request ──────────────────────────────────────────────────────────────


class RequestTest(WorldCase):
    async def refused(self, payload) -> str:
        with self.assertRaises(ConfigError) as caught:
            await world.run(payload)
        return caught.exception.code

    async def test_malformed_requests_are_bad_requests(self) -> None:
        for bad in (None, [], "brief"):
            self.assertEqual(await self.refused(bad), "bad_request")
        for run in ("", "has space", "a/b", "x" * 65):
            self.assertEqual(await self.refused(self.payload(run)), "bad_request", run)
        self.assertEqual(await self.refused(self.payload(system="")), "bad_request")
        self.assertEqual(await self.refused(self.payload(system="x" * (world.MAX_SYSTEM_CHARS + 1))), "bad_request")
        self.assertEqual(await self.refused(self.payload(prompt="   ")), "bad_request")
        self.assertEqual(await self.refused(self.payload(config="x")), "bad_config")
        self.assertEqual(await self.refused(self.payload(memory_dir=self.outside)), "memory_dir_refused")
        self.assertEqual(self.Client.made, [])
        self.assertEqual(world.status(), {"runs": []})

    async def test_a_route_that_cannot_run_is_answered_with_a_code(self) -> None:
        payload = self.payload()
        payload["config"]["keys"] = {"gemini": "g-key"}
        self.assertEqual(await world.run(payload), {"ok": False, "code": "anthropic_key_missing"})
        payload["config"]["keys"] = {"gemini": "g-key", "groq": "q-key"}
        payload["config"]["brain"] = {"provider": "groq", "model": "llama-3.3-70b-versatile"}
        self.assertEqual(await world.run(payload), {"ok": False, "code": "brain_not_claude"})

    async def test_the_brief_says_whether_it_has_memory(self) -> None:
        self.Client.script = [hang]
        self.assertEqual(await world.run(self.payload("with")), {"ok": True, "run": "with", "memory": True})
        await self.until(lambda: self.of_kind("started", "with"), "the start")
        await world.stop("with")
        await self.done("with")
        self.assertEqual(await world.run(self.payload("without", memory_dir="")), {"ok": True, "run": "without", "memory": False})


# ── One brief ────────────────────────────────────────────────────────────────


class BriefTest(WorldCase):
    async def test_the_last_message_without_a_tool_is_the_brief(self) -> None:
        self.Client.script = [said("first I read"), used_tool(), said('{"items": []}'), result(total_cost_usd=0.03)]
        self.assertTrue((await world.run(self.payload()))["ok"])
        done = await self.done()
        self.assertEqual((done["status"], done["error"], done["text"]), ("done", "", '{"items": []}'))
        self.assertEqual((done["turns"], done["searches"], done["reads"], done["sources"]), (3, 0, 0, []))
        self.assertEqual(done["cost_usd"], 0.03)
        self.assertEqual(self.of_kind("started")[0]["memory"], True)
        client = self.Client.made[0]
        self.assertEqual(client.queries, ["Today is Monday."])
        self.assertTrue(client.disconnected)
        self.assertEqual(world.status(), {"runs": []})

    async def test_the_brain_can_only_read_memory_and_search(self) -> None:
        await self.brief([said("{}"), result()])
        options = self.Client.made[0].options
        self.assertEqual(sorted(options.tools), ["Glob", "Grep", "Read"])
        self.assertEqual(list(options.mcp_servers), [world.SERVER])
        self.assertEqual([tool.name for tool in self.search_tools], [world.SEARCH_TOOL])
        self.assertEqual(options.setting_sources, [])
        self.assertEqual(os.path.normcase(str(options.cwd)), os.path.normcase(self.memory))
        self.assertEqual(options.system_prompt["prompt"], "Write today's brief.")
        self.assertIn("no-session-persistence", options.extra_args)
        self.assertEqual(options.hooks["PreToolUse"][0].on_failure, "block")
        self.assertEqual(options.env["CLAUDE_CODE_MAX_OUTPUT_TOKENS"], str(world.MAX_OUTPUT_TOKENS))
        self.assertEqual(options.model, "claude-sonnet-5-5")

    async def test_without_memory_there_are_no_file_tools(self) -> None:
        done = await self.brief([said("{}"), result()], memory_dir="")
        self.assertEqual(done["status"], "done")
        options = self.Client.made[0].options
        self.assertEqual(options.tools, [])
        self.assertTrue(os.path.normcase(str(options.cwd)).startswith(os.path.normcase(self.home)))
        self.assertEqual(self.of_kind("started")[0]["memory"], False)

    async def test_a_free_gemini_key_reports_no_cost(self) -> None:
        payload = self.payload()
        payload["config"]["brain"] = {"provider": "gemini", "model": "gemini-3.5-flash-lite"}
        self.Client.script = [said("{}"), result(total_cost_usd=0.5)]
        with mock.patch.object(gemini_relay, "base_url", return_value="http://127.0.0.1:9/relay"):
            self.assertTrue((await world.run(payload))["ok"])
            done = await self.done()
        self.assertEqual(done["status"], "done")
        self.assertNotIn("cost_usd", done)

    async def test_jarvis_cloud_bills_it_as_world(self) -> None:
        done = await self.brief([said("{}"), result(total_cost_usd=0.01)], config={
            "mode": "cloud", "voice": "live", "keys": {}, "brain": {},
            "cloud": {"url": "https://gateway.example.com", "token": "device-token", "brain_model": "claude-sonnet-5", "brain_provider": "anthropic"},
        })
        self.assertEqual((done["status"], done["cost_usd"]), ("done", 0.01))
        env = self.Client.made[0].options.env
        self.assertEqual(env["ANTHROPIC_BASE_URL"], "https://gateway.example.com")
        self.assertIn(world.PURPOSE, env["ANTHROPIC_CUSTOM_HEADERS"])

    async def test_a_long_prompt_and_brief_are_cut(self) -> None:
        done = await self.brief([said("b" * (world.MAX_BRIEF_CHARS + 10)), result()], prompt="p" * (world.MAX_PROMPT_CHARS + 10))
        self.assertEqual(len(done["text"]), world.MAX_BRIEF_CHARS)
        self.assertEqual(len(self.Client.made[0].queries[0]), world.MAX_PROMPT_CHARS)

    async def test_ending_on_a_tool_call_is_no_brief(self) -> None:
        done = await self.brief([said("a draft"), used_tool(), result()])
        self.assertEqual((done["status"], done["error"], done["text"]), ("failed", "empty", ""))

    async def test_failures_become_short_codes(self) -> None:
        done = await self.brief([said("Your credit balance is too low", error="billing_error")], run="a")
        self.assertEqual((done["status"], done["error"], done["text"]), ("failed", "no_credit", ""))
        done = await self.brief([said("a draft"), result(is_error=True, errors=["jarvis_rate_limit: daily_limit"])], run="b")
        self.assertEqual((done["status"], done["error"], done["text"]), ("failed", "blocked", ""))
        done = await self.brief([said("a draft"), ConnectionError("pipe closed")], run="c")
        self.assertEqual((done["status"], done["error"]), ("failed", "upstream"))
        self.Client.connect_error = RuntimeError("authentication failed")
        done = await self.brief([], run="d")
        self.assertEqual((done["status"], done["error"]), ("failed", "auth"))

    async def test_an_engine_fault_before_the_brain_exists(self) -> None:
        with mock.patch.object(claude_agent_sdk, "ClaudeSDKClient", side_effect=OSError("claude binary missing")):
            self.assertTrue((await world.run(self.payload()))["ok"])
            done = await self.done()
        self.assertEqual((done["status"], done["error"]), ("failed", "engine_failed"))

    async def test_the_clock_ends_a_brief_that_never_finishes(self) -> None:
        with mock.patch.object(world, "RUN_TIMEOUT_SECS", 0.05):
            done = await self.brief([said("still working"), hang])
        self.assertEqual((done["status"], done["error"], done["text"]), ("failed", "timeout", ""))
        self.assertTrue(self.Client.made[0].disconnected)


# ── The guard while a brief runs ─────────────────────────────────────────────


class HookTest(WorldCase):
    @staticmethod
    async def ask(client, tool: str, **args) -> dict:
        hook = client.options.hooks["PreToolUse"][0].hooks[0]
        return (await hook({"tool_name": tool, "tool_input": args}, "tu-1", None))["hookSpecificOutput"]

    async def test_reads_are_counted_shown_and_kept_inside(self) -> None:
        note = os.path.join(self.memory, "family.md")
        answers: list[dict] = []

        async def read_things(client) -> None:
            answers.append(await self.ask(client, "Read", file_path=note))
            answers.append(await self.ask(client, "Glob", pattern="*.md"))
            answers.append(await self.ask(client, "Read", file_path=os.path.join(self.outside, "x.md")))
            answers.append(await self.ask(client, "Write", file_path=note, content="x"))
            answers.append(await self.ask(client, world.SEARCH_TOOL_FULL, query="weather"))

        done = await self.brief([read_things, said("{}"), result()])
        self.assertEqual([a["permissionDecision"] for a in answers], ["allow", "allow", "deny", "deny", "allow"])
        self.assertEqual(answers[2]["permissionDecisionReason"], world.OUTSIDE_MEMORY)
        self.assertEqual(answers[3]["permissionDecisionReason"], world.NO_OTHER_TOOLS)
        self.assertNotIn("permissionDecisionReason", answers[0])
        self.assertEqual(done["reads"], 2)
        reads = [s for s in self.of_kind("step") if s["tool"] == "read"]
        self.assertEqual([(s["detail"], s["n"]) for s in reads], [("family.md", 1), ("*.md", 2)])

    async def test_reading_stops_at_the_limit(self) -> None:
        note = os.path.join(self.memory, "family.md")
        answers: list[dict] = []

        async def read_too_much(client) -> None:
            for _ in range(world.MAX_READS + 1):
                answers.append(await self.ask(client, "Read", file_path=note))

        done = await self.brief([read_too_much, said("{}"), result()])
        self.assertEqual(answers[-1], {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": world.READ_LIMIT_TEXT})
        self.assertEqual(done["reads"], world.MAX_READS)

    async def test_the_permission_callback_applies_the_same_guard(self) -> None:
        verdicts: list = []

        async def ask_permission(client) -> None:
            can_use = client.options.can_use_tool
            verdicts.append(await can_use("Read", {"file_path": os.path.join(self.memory, "a.md")}, None))
            verdicts.append(await can_use("Read", {"file_path": os.path.join(self.outside, "a.md")}, None))
            verdicts.append(await can_use("PowerShell", {"command": "whoami"}, None))
            verdicts.append(await can_use(world.SEARCH_TOOL_FULL, None, None))

        await self.brief([ask_permission, said("{}"), result()])
        self.assertIsInstance(verdicts[0], PermissionResultAllow)
        self.assertIsInstance(verdicts[1], PermissionResultDeny)
        self.assertEqual(verdicts[1].message, world.OUTSIDE_MEMORY)
        self.assertIsInstance(verdicts[2], PermissionResultDeny)
        self.assertEqual(verdicts[2].message, world.NO_OTHER_TOOLS)
        self.assertIsInstance(verdicts[3], PermissionResultAllow)


# ── Web search: asked through the app, answered by the app ───────────────────


class SearchTest(WorldCase):
    async def test_a_search_goes_to_the_app_and_its_links_get_numbers(self) -> None:
        replies: list[dict] = []
        long_link = "https://news.example.com/" + "a" * 300

        async def search_twice(_client) -> None:
            replies.append(await self.search("  dhaka   weather\n today ", {
                "ok": True,
                "text": "Sunny, 28 degrees.",
                "sources": [
                    {"uri": "https://weather.example.com/dhaka", "title": "Dhaka   weather\n"},
                    {"uri": "http://plain.example.com/", "title": "not https"},
                    {"uri": "javascript:alert(1)", "title": "bad"},
                    "not a source",
                    {"uri": long_link},
                ],
            }))
            replies.append(await self.search("cricket score", {
                "ok": True,
                "text": "",
                "sources": [{"uri": "https://sport.example.com/", "title": "Sport"}, {"uri": "https://weather.example.com/dhaka", "title": "again"}],
            }))

        done = await self.brief([search_twice, said('{"items": [{"ref": 1}]}'), result()])
        asked = self.of_kind("search")
        self.assertEqual([(e["query"], e["n"]) for e in asked], [("dhaka weather today", 1), ("cricket score", 2)])
        self.assertNotEqual(asked[0]["id"], asked[1]["id"])

        first = replies[0]["content"][0]["text"]
        self.assertFalse(replies[0].get("is_error"))
        self.assertIn("Sunny, 28 degrees.", first)
        self.assertIn("[1] Dhaka weather", first)
        self.assertIn("[2]", first)
        self.assertNotIn("plain.example.com", first)
        self.assertNotIn("javascript:", first)
        # The brain sees only the start of a long link; the app keeps the whole one.
        self.assertNotIn(long_link, first)
        self.assertIn(long_link[: world.MAX_SOURCE_SHOWN_CHARS], first)
        # A link seen before keeps its number; a new one gets the next.
        second = replies[1]["content"][0]["text"]
        self.assertIn("[3] Sport", second)
        self.assertIn("[1] ", second)

        self.assertEqual(done["searches"], 2)
        self.assertEqual(done["sources"], [
            {"uri": "https://weather.example.com/dhaka", "title": "Dhaka weather"},
            {"uri": long_link, "title": ""},
            {"uri": "https://sport.example.com/", "title": "Sport"},
        ])

    async def test_a_search_with_no_words_is_not_sent(self) -> None:
        replies: list[dict] = []

        async def empty_search(_client) -> None:
            replies.append(await self.search("   ", None))
            replies.append(await asyncio.ensure_future(self.search_tools[-1].handler(None)))

        done = await self.brief([empty_search, said("{}"), result()])
        self.assertTrue(all(reply["is_error"] for reply in replies))
        self.assertEqual(self.of_kind("search"), [])
        self.assertEqual(done["searches"], 0)

    async def test_a_long_query_is_cut_before_it_leaves(self) -> None:
        async def long_search(_client) -> None:
            await self.search("word " * 100, {"ok": True, "text": "ok"})

        await self.brief([long_search, said("{}"), result()])
        self.assertLessEqual(len(self.of_kind("search")[0]["query"]), world.MAX_QUERY_CHARS)

    async def test_the_app_may_ask_for_fewer_searches_never_more(self) -> None:
        replies: list[dict] = []

        async def three_searches(_client) -> None:
            for index in range(3):
                replies.append(await self.search(f"topic {index}", {"ok": True, "text": "found"} if index < 2 else None))

        done = await self.brief([three_searches, said("{}"), result()], max_searches=2)
        self.assertEqual([bool(reply.get("is_error")) for reply in replies], [False, False, True])
        self.assertEqual(replies[2]["content"][0]["text"], world.SEARCH_LIMIT_TEXT)
        self.assertEqual(len(self.of_kind("search")), 2)
        self.assertEqual(done["searches"], 2)

    async def test_the_hard_limit_holds_whatever_the_app_asks(self) -> None:
        for run, asked in (("a", 99), ("b", "lots"), ("c", 0), ("d", -4)):
            count = 0

            async def many(_client) -> None:
                nonlocal count
                for index in range(world.MAX_SEARCHES + 2):
                    reply = await self.search(f"topic {index}", {"ok": True, "text": "found"} if index < allowed else None, run=run)
                    count += 0 if reply.get("is_error") else 1

            allowed = 1 if asked == -4 else world.MAX_SEARCHES
            done = await self.brief([many, said("{}"), result()], run=run, max_searches=asked)
            self.assertEqual((count, done["searches"]), (allowed, allowed), asked)

    async def test_a_failed_search_is_told_as_a_failure(self) -> None:
        replies: list[dict] = []

        async def failing(_client) -> None:
            replies.append(await self.search("news", {"ok": False, "text": "search key missing", "sources": [{"uri": "https://x.example.com/"}]}))
            replies.append(await self.search("news again", {"ok": False}))

        done = await self.brief([failing, said("{}"), result()])
        self.assertTrue(all(reply["is_error"] for reply in replies))
        self.assertEqual(replies[0]["content"][0]["text"], "search key missing")
        self.assertTrue(replies[1]["content"][0]["text"])
        self.assertEqual(done["sources"], [])

    async def test_a_search_nobody_answers_times_out(self) -> None:
        replies: list[dict] = []

        async def unanswered(_client) -> None:
            with mock.patch.object(world, "SEARCH_TIMEOUT_SECS", 0.05):
                replies.append(await self.search("news", None))

        done = await self.brief([unanswered, said('{"items": []}'), result()])
        self.assertTrue(replies[0]["is_error"])
        # The brief itself goes on.
        self.assertEqual(done["status"], "done")
        # A late answer has nobody waiting for it.
        self.assertFalse(world.search_result({"run": "w1", "id": self.of_kind("search")[0]["id"], "ok": True, "text": "late"}))

    async def test_long_answers_and_many_sources_are_cut(self) -> None:
        replies: list[dict] = []
        many = [{"uri": f"https://s{index}.example.com/", "title": "t" * 500} for index in range(world.MAX_SOURCES_PER_SEARCH + 5)]

        async def big(_client) -> None:
            replies.append(await self.search("news", {"ok": True, "text": "x" * (world.MAX_SEARCH_TEXT_CHARS * 2), "sources": many}))

        done = await self.brief([big, said("{}"), result()])
        self.assertEqual(len(done["sources"]), world.MAX_SOURCES_PER_SEARCH)
        self.assertTrue(all(len(source["title"]) <= 160 for source in done["sources"]))
        self.assertLess(len(replies[0]["content"][0]["text"]), world.MAX_SEARCH_TEXT_CHARS * 2)

    async def test_search_results_for_nobody_are_refused(self) -> None:
        self.assertFalse(world.search_result({"run": "nobody", "id": "abc", "ok": True}))
        for bad in (None, "x", []):
            with self.assertRaises(ConfigError):
                world.search_result(bad)
        with self.assertRaises(ConfigError):
            world.search_result({"run": "bad id!", "id": "abc"})

        async def wrong_id(_client) -> None:
            self.assertFalse(world.search_result({"run": "w1", "id": "no-such-search", "ok": True}))
            self.assertFalse(world.search_result({"run": "w1", "ok": True}))

        await self.brief([wrong_id, said("{}"), result()])

    async def test_a_search_still_waiting_when_the_brief_ends_is_released(self) -> None:
        waiting: list[asyncio.Future] = []

        async def search_then_crash(_client) -> None:
            waiting.append(asyncio.ensure_future(self.search_tools[-1].handler({"query": "news"})))
            await self.until(lambda: self.of_kind("search"), "the search event")
            raise ConnectionError("pipe closed")

        done = await self.brief([search_then_crash])
        self.assertEqual(done["status"], "failed")
        reply = await asyncio.wait_for(waiting[0], 2)
        self.assertTrue(reply["is_error"])


# ── One brief at a time ──────────────────────────────────────────────────────


class RunsTest(WorldCase):
    async def start_hanging(self, run: str) -> None:
        self.Client.script = [hang]
        self.assertTrue((await world.run(self.payload(run)))["ok"])
        await self.until(lambda: self.of_kind("started", run), "the start")

    async def test_stop_ends_a_running_brief(self) -> None:
        await self.start_hanging("w1")
        self.assertEqual(world.status(), {"runs": [{"run": "w1", "searches": 0, "reads": 0}]})
        self.assertTrue(await world.stop("w1"))
        done = await self.done("w1")
        self.assertEqual((done["status"], done["error"], done["text"]), ("stopped", "", ""))
        self.assertTrue(self.Client.made[0].interrupted)
        self.assertTrue(self.Client.made[0].disconnected)
        self.assertEqual(world.status(), {"runs": []})
        self.assertFalse(await world.stop("w1"))
        with self.assertRaises(ConfigError):
            await world.stop("")

    async def test_stop_works_even_when_the_brain_does_not_take_the_interrupt(self) -> None:
        await self.start_hanging("w1")

        async def broken() -> None:
            raise RuntimeError("transport closed")

        self.Client.made[0].interrupt = broken
        self.assertTrue(await world.stop("w1"))
        self.assertEqual((await self.done("w1"))["status"], "stopped")

    async def test_a_brief_stopped_at_once_still_ends(self) -> None:
        self.Client.script = [hang]
        self.assertTrue((await world.run(self.payload("w1")))["ok"])
        self.assertTrue(await world.stop("w1"))
        await asyncio.sleep(0.05)
        self.assertEqual(world.status(), {"runs": []})
        self.assertEqual([e["status"] for e in self.of_kind("done", "w1")], ["stopped"])

    async def test_the_same_brief_cannot_start_twice(self) -> None:
        await self.start_hanging("w1")
        self.assertEqual(await world.run(self.payload("w1")), {"ok": False, "code": "duplicate"})
        self.assertEqual(len(self.Client.made), 1)

    async def test_a_new_brief_replaces_the_old_one(self) -> None:
        await self.start_hanging("old")
        self.Client.script = [said("{}"), result()]
        self.assertTrue((await world.run(self.payload("new")))["ok"])
        self.assertEqual((await self.done("old"))["status"], "stopped")
        self.assertEqual((await self.done("new"))["status"], "done")

    async def test_close_all_stops_everything_and_waits(self) -> None:
        await self.start_hanging("w1")
        await world.close_all()
        self.assertEqual(world.status(), {"runs": []})
        self.assertEqual(self.of_kind("done", "w1")[0]["status"], "stopped")
        await world.close_all()


if __name__ == "__main__":
    unittest.main()
