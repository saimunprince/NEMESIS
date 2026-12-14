"""The Visual Hub drawer (jarvis_voice/visual.py): error codes, routes, one visual from request
to "done", and the brain kept warm for the next one.

No Claude Code process and no network: `claude_agent_sdk.ClaudeSDKClient` is a scripted fake
and the events the app would read from stdout are recorded.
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
from claude_agent_sdk import AssistantMessage, PermissionResultDeny, ResultMessage, StreamEvent, TextBlock  # noqa: E402

from jarvis_voice import bg_gate, host, visual  # noqa: E402
from jarvis_voice.config import ConfigError  # noqa: E402


def said(text: str, error: str | None = None) -> AssistantMessage:
    return AssistantMessage(content=[TextBlock(text)], model="m", error=error)


def result(**fields) -> ResultMessage:
    base = dict(subtype="success", duration_ms=1, duration_api_ms=1, is_error=False, num_turns=1, session_id="s")
    base.update(fields)
    return ResultMessage(**base)


def stream(event: dict) -> StreamEvent:
    return StreamEvent(uuid="u", session_id="s", event=event)


def words(text: str) -> StreamEvent:
    return stream({"type": "content_block_delta", "delta": {"type": "text_delta", "text": text}})


def ended(stop_reason: str = "end_turn", output_tokens: int = 0) -> StreamEvent:
    return stream({"type": "message_delta", "delta": {"stop_reason": stop_reason}, "usage": {"output_tokens": output_tokens}})


class FakeClient:
    """Stands in for ClaudeSDKClient. Each new client takes the next script from `scripts`
    (none left = an empty answer). Script items are messages, exceptions or async steps."""

    scripts: list[list] = []
    connect_error: BaseException | None = None
    made: list["FakeClient"] = []

    def __init__(self, options=None) -> None:
        self.options = options
        self.queries: list = []
        self.connected = False
        self.interrupted = False
        self.disconnected = False
        type(self).made.append(self)

    async def connect(self) -> None:
        if type(self).connect_error is not None:
            raise type(self).connect_error
        self.connected = True

    async def query(self, prompt) -> None:
        self.queries.append(prompt)
        self.script = type(self).scripts.pop(0) if type(self).scripts else []

    async def receive_response(self):
        for item in self.script:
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


def custom_config(**brain) -> dict:
    return {
        "mode": "custom",
        "voice": "live",
        "keys": {"gemini": "g-key", "anthropic": "a-key"},
        "brain": {"provider": "anthropic", "model": "claude-sonnet-5-5", **brain},
    }


def cloud_config(brain_provider: str = "anthropic") -> dict:
    return {
        "mode": "cloud",
        "voice": "live",
        "keys": {},
        "brain": {},
        "cloud": {"url": "https://gateway.example.com", "token": "device-token", "brain_model": "claude-sonnet-5", "brain_provider": brain_provider},
    }


class VisualCase(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.home = os.path.join(os.path.realpath(self._tmp.name), "userData", "voice-beta-agent")
        os.makedirs(self.home)
        env = mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": self.home})
        env.start()
        self.addCleanup(env.stop)
        self.addCleanup(self._tmp.cleanup)

        self.events: list[dict] = []
        emit = mock.patch.object(host, "emit", lambda event, **fields: self.events.append({"event": event, **fields}))
        emit.start()
        self.addCleanup(emit.stop)

        class Client(FakeClient):
            scripts = []
            connect_error = None
            made = []

        self.Client = Client
        sdk = mock.patch.object(claude_agent_sdk, "ClaudeSDKClient", Client)
        sdk.start()
        self.addCleanup(sdk.stop)

        saved = bg_gate.GATE
        bg_gate.GATE = bg_gate.Gate()
        self.addCleanup(lambda: setattr(bg_gate, "GATE", saved))

    async def asyncTearDown(self) -> None:
        await visual.close_all()
        timer = visual._spare_timer
        if timer is not None and not timer.done():
            timer.cancel()
        # Nothing of this test may be left for the next one (module state).
        visual._runs.clear()
        visual._spare = None
        visual._spare_timer = None

    def payload(self, run: str = "v1", **extra) -> dict:
        base = {"run": run, "kind": "page", "system": "You design pages.", "prompt": "Draw the solar system.", "config": custom_config()}
        base.update(extra)
        return base

    def of_kind(self, kind: str, run: str | None = None) -> list[dict]:
        return [e for e in self.events if e["event"] == "visual" and e["kind"] == kind and (run is None or e["run"] == run)]

    async def until(self, check, what: str = "the expected state"):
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

    async def done(self, run: str = "v1") -> dict:
        found = (await self.until(lambda: self.of_kind("done", run), f"the end of {run}"))[0]
        await self.closed(run, "visual")
        return found

    async def draw(self, script: list, run: str = "v1", **extra) -> dict:
        self.Client.scripts.append(script)
        started = await visual.run(self.payload(run, **extra))
        self.assertEqual(started, {"ok": True, "run": run})
        return await self.done(run)

    def text_of(self, run: str = "v1") -> str:
        return "".join(e["text"] for e in self.of_kind("delta", run))


# ── Error codes (pure) ───────────────────────────────────────────────────────


class ClassifyTest(unittest.TestCase):
    def test_the_words_of_the_answer_decide_first(self) -> None:
        cases = {
            "HTTP 402 Payment Required": "blocked",
            "You have hit your usage limit": "blocked",
            "jarvis_rate_limit: daily_limit reached": "blocked",
            "insufficient_balance": "blocked",
            "401 Unauthorized": "auth",
            "invalid x-api-key": "auth",
            "API key not valid. Please pass a valid API key.": "auth",
            "PERMISSION_DENIED": "auth",
            "Your credit balance is too low": "no_credit",
            "HTTP 429 Too Many Requests": "rate_limit",
            "RESOURCE_EXHAUSTED: quota": "rate_limit",
            "overloaded_error": "upstream",
            "": "upstream",
        }
        for text, code in cases.items():
            self.assertEqual(visual.classify(text), code, text)

    def test_a_gateway_block_wins_over_a_plain_rate_limit(self) -> None:
        self.assertEqual(visual.classify("429 jarvis_rate_limit: plan_limit"), "blocked")

    def test_the_sdk_error_name_is_used_when_the_words_say_nothing(self) -> None:
        self.assertEqual(visual.classify("something went wrong", "authentication_failed"), "auth")
        self.assertEqual(visual.classify("", "billing_error"), "no_credit")
        self.assertEqual(visual.classify("", "rate_limit"), "rate_limit")
        self.assertEqual(visual.classify("", "server_error"), "upstream")
        self.assertEqual(visual.classify("", "unknown"), "upstream")
        # The words still win.
        self.assertEqual(visual.classify("credit balance too low", "authentication_failed"), "no_credit")
        self.assertEqual(visual.classify(None), "upstream")


# ── The request ──────────────────────────────────────────────────────────────


class RequestTest(VisualCase):
    async def refused(self, call, payload) -> str:
        with self.assertRaises(ConfigError) as caught:
            await call(payload)
        return caught.exception.code

    async def test_malformed_requests_are_bad_requests(self) -> None:
        for bad in (None, [], "draw"):
            self.assertEqual(await self.refused(visual.run, bad), "bad_request")
            self.assertEqual(await self.refused(visual.warm, bad), "bad_request")
        for run in ("", "has space", "a.b", "x" * 65):
            self.assertEqual(await self.refused(visual.run, self.payload(run)), "bad_request", run)
        for kind in ("", "video", "PAGE"):
            self.assertEqual(await self.refused(visual.run, self.payload(kind=kind)), "bad_request", kind)
        self.assertEqual(await self.refused(visual.run, self.payload(system=" ")), "bad_request")
        self.assertEqual(await self.refused(visual.run, self.payload(system="x" * (visual.MAX_SYSTEM_CHARS + 1))), "bad_request")
        self.assertEqual(await self.refused(visual.run, self.payload(prompt="")), "bad_request")
        self.assertEqual(await self.refused(visual.run, self.payload(config=[])), "bad_config")
        self.assertEqual(self.Client.made, [])
        self.assertEqual(visual.status(), {"runs": [], "warm": False})

    async def test_routes_that_cannot_draw_are_answered_with_a_code(self) -> None:
        no_key = custom_config()
        no_key["keys"] = {"gemini": "g-key"}
        groq = custom_config(provider="groq", model="llama-3.3-70b-versatile")
        groq["keys"] = {"gemini": "g-key", "groq": "q-key"}
        cases = {"anthropic_key_missing": no_key, "brain_not_claude": groq, "cloud_no_agent": cloud_config("openai")}
        for code, config in cases.items():
            self.assertEqual(await visual.run(self.payload(config=config)), {"ok": False, "code": code})
            self.assertEqual(await visual.warm(self.payload(config=config)), {"ok": False, "code": code})
        self.assertEqual(self.Client.made, [])
        self.assertEqual(visual.status(), {"runs": [], "warm": False})

    async def test_jarvis_cloud_draws_and_bills_it_as_visual(self) -> None:
        done = await self.draw([words("<html>"), result()], config=cloud_config())
        self.assertEqual(done["status"], "done")
        env = self.Client.made[0].options.env
        self.assertEqual(env["ANTHROPIC_BASE_URL"], "https://gateway.example.com")
        self.assertEqual(env["ANTHROPIC_AUTH_TOKEN"], "device-token")
        self.assertIn(visual.PURPOSE, env["ANTHROPIC_CUSTOM_HEADERS"])


# ── One visual ───────────────────────────────────────────────────────────────


class DrawTest(VisualCase):
    async def test_the_words_reach_the_app_in_order(self) -> None:
        script = [words("<html>"), words("<body>Sun"), stream({"type": "content_block_delta", "delta": {"type": "thinking_delta", "thinking": "hm"}}),
                  words("</body></html>"), ended("end_turn", 321), said("<html><body>Sun</body></html>"), result(usage={"output_tokens": 345})]
        self.Client.scripts.append(script)
        self.assertEqual(await visual.run(self.payload()), {"ok": True, "run": "v1"})
        done = await self.done()
        # The full message that follows the stream is not written a second time.
        self.assertEqual(self.text_of(), "<html><body>Sun</body></html>")
        self.assertEqual((done["status"], done["error"], done["truncated"], done["warm"]), ("done", "", False, False))
        self.assertEqual(done["output_tokens"], 345)
        self.assertGreaterEqual(done["ms"], done["first_ms"])
        self.assertEqual(self.of_kind("started")[0]["warm"], False)
        client = self.Client.made[0]
        self.assertEqual(client.queries, ["Draw the solar system."])
        self.assertTrue(client.disconnected)
        # "done" is the last word about this run.
        mine = [e["kind"] for e in self.events if e.get("run") == "v1"]
        self.assertEqual((mine[0], mine[-1]), ("started", "done"))

    async def test_the_drawer_has_no_tools_at_all(self) -> None:
        await self.draw([words("<html>"), result()])
        options = self.Client.made[0].options
        self.assertEqual(options.tools, [])
        self.assertEqual(options.setting_sources, [])
        self.assertEqual(options.mcp_servers, {})
        self.assertEqual(options.max_turns, 1)
        self.assertIn("no-session-persistence", options.extra_args)
        self.assertEqual(options.system_prompt["prompt"], "You design pages.")
        self.assertTrue(os.path.normcase(str(options.cwd)).startswith(os.path.normcase(self.home)))
        self.assertEqual(options.env["CLAUDE_CODE_MAX_OUTPUT_TOKENS"], str(visual.MAX_OUTPUT_TOKENS["page"]))
        # Any tool call that still arrives is refused.
        for tool in ("PowerShell", "Write", "Read"):
            verdict = await options.can_use_tool(tool, {"command": "whoami"}, None)
            self.assertIsInstance(verdict, PermissionResultDeny)

    async def test_an_answer_cut_at_the_token_limit_is_marked(self) -> None:
        done = await self.draw([words("<html><body>half a pa"), ended("max_tokens", 16000), result()])
        self.assertEqual((done["status"], done["truncated"], done["output_tokens"]), ("done", True, 16000))

    async def test_a_route_that_does_not_stream_still_delivers_the_page(self) -> None:
        done = await self.draw([said("<html>whole page</html>"), result(usage={"output_tokens": 12})])
        self.assertEqual(self.text_of(), "<html>whole page</html>")
        self.assertEqual((done["status"], done["output_tokens"], done["first_ms"]), ("done", 12, 0))

    async def test_a_meeting_summary_is_shorter_and_keeps_no_brain_warm(self) -> None:
        done = await self.draw([words("Summary: three decisions."), result()], kind="meeting")
        self.assertEqual(done["status"], "done")
        self.assertEqual(self.Client.made[0].options.env["CLAUDE_CODE_MAX_OUTPUT_TOKENS"], str(visual.MAX_OUTPUT_TOKENS["meeting"]))
        self.assertEqual(len(self.Client.made), 1)
        self.assertFalse(visual.status()["warm"])

    async def test_a_very_long_prompt_is_cut(self) -> None:
        await self.draw([words("ok"), result()], prompt="p" * (visual.MAX_PROMPT_CHARS + 100))
        self.assertEqual(len(self.Client.made[0].queries[0]), visual.MAX_PROMPT_CHARS)

    async def test_no_words_is_a_failure(self) -> None:
        done = await self.draw([ended("end_turn", 0), result()])
        self.assertEqual((done["status"], done["error"]), ("failed", "empty"))
        self.assertEqual(self.of_kind("delta"), [])
        # A failed visual warms nothing.
        self.assertFalse(visual.status()["warm"])

    async def test_failures_become_short_codes(self) -> None:
        done = await self.draw([said("API Error: 401 invalid x-api-key", error="authentication_failed")], run="a")
        self.assertEqual((done["status"], done["error"]), ("failed", "auth"))
        self.assertIn("401", done["detail"])
        # The error text is not shown as a page.
        self.assertEqual(self.text_of("a"), "")
        done = await self.draw([words("<html>"), result(is_error=True, errors=["rate_limit_error: slow down"])], run="b")
        self.assertEqual((done["status"], done["error"]), ("failed", "rate_limit"))
        done = await self.draw([words("<html>"), result(is_error=True, result="Credit balance is too low")], run="c")
        self.assertEqual((done["status"], done["error"]), ("failed", "no_credit"))
        done = await self.draw([words("<html>"), ConnectionError("pipe closed")], run="d")
        self.assertEqual((done["status"], done["error"]), ("failed", "upstream"))
        # What was already drawn before the failure still reached the app.
        self.assertEqual(self.text_of("d"), "<html>")
        self.assertFalse(visual.status()["warm"])

    async def test_a_brain_that_does_not_start(self) -> None:
        self.Client.connect_error = OSError("claude binary missing")
        self.assertTrue((await visual.run(self.payload()))["ok"])
        done = await self.done()
        self.assertEqual((done["status"], done["error"]), ("failed", "engine_failed"))
        self.assertEqual(self.of_kind("started"), [])
        self.assertEqual(visual.status()["runs"], [])

    async def test_the_clock_ends_a_visual_that_never_finishes(self) -> None:
        with mock.patch.object(visual, "RUN_TIMEOUT_SECS", 0.05):
            done = await self.draw([words("<html>"), hang])
        self.assertEqual((done["status"], done["error"]), ("failed", "timeout"))
        self.assertEqual(self.text_of(), "<html>")
        self.assertTrue(self.Client.made[0].disconnected)


# ── The warm brain ───────────────────────────────────────────────────────────


class WarmTest(VisualCase):
    async def spare_ready(self, count: int) -> FakeClient:
        await self.until(lambda: len(self.Client.made) >= count and self.Client.made[count - 1].connected, "the warm brain")
        return self.Client.made[count - 1]

    async def test_after_a_page_the_next_brain_is_started_and_used(self) -> None:
        await self.draw([words("<html>one</html>"), result()], run="one")
        spare = await self.spare_ready(2)
        self.assertTrue(visual.status()["warm"])
        self.assertEqual(spare.queries, [])

        done = await self.draw([words("<html>two</html>"), result()], run="two")
        self.assertTrue(self.of_kind("started", "two")[0]["warm"])
        self.assertTrue(done["warm"])
        self.assertEqual(spare.queries, ["Draw the solar system."])
        self.assertEqual(self.text_of("two"), "<html>two</html>")
        # ... and another one is warmed behind it.
        await self.spare_ready(3)
        self.assertEqual(len(self.Client.made), 3)

    async def test_a_warm_brain_for_another_route_is_closed_not_used(self) -> None:
        await self.draw([words("<html>one</html>"), result()], run="one")
        spare = await self.spare_ready(2)
        for run, change in (("two", {"system": "You design slides."}), ("three", {"config": custom_config(model="claude-opus-5-5")})):
            before = len(self.Client.made)
            done = await self.draw([words("<html>x</html>"), result()], run=run, **change)
            self.assertFalse(done["warm"], run)
            self.assertTrue(spare.disconnected)
            self.assertEqual(spare.queries, [])
            self.assertEqual(self.Client.made[before].queries, ["Draw the solar system."])
            spare = await self.spare_ready(before + 2)

    async def test_warm_starts_a_brain_before_the_first_visual(self) -> None:
        request = {"kind": "page", "system": "You design pages.", "config": custom_config()}
        self.assertEqual(await visual.warm(request), {"ok": True})
        self.assertTrue(visual.status()["warm"])
        spare = await self.spare_ready(1)
        # Asking again does not start a second one.
        self.assertEqual(await visual.warm(request), {"ok": True})
        await asyncio.sleep(0.02)
        self.assertEqual(len(self.Client.made), 1)
        done = await self.draw([words("<html>first</html>"), result()])
        self.assertTrue(done["warm"])
        self.assertEqual(spare.queries, ["Draw the solar system."])

    async def test_a_warm_brain_that_failed_to_start_is_replaced(self) -> None:
        self.Client.connect_error = OSError("claude binary missing")
        self.assertEqual(await visual.warm({"kind": "page", "system": "You design pages.", "config": custom_config()}), {"ok": True})
        await self.until(lambda: self.Client.made, "the warm attempt")
        await asyncio.sleep(0.02)
        self.Client.connect_error = None
        done = await self.draw([words("<html>ok</html>"), result()])
        self.assertEqual((done["status"], done["warm"]), ("done", False))
        self.assertEqual(self.text_of(), "<html>ok</html>")

    async def test_close_all_closes_the_warm_brain(self) -> None:
        await self.draw([words("<html>one</html>"), result()])
        spare = await self.spare_ready(2)
        await visual.close_all()
        self.assertTrue(spare.disconnected)
        self.assertFalse(visual.status()["warm"])

    async def test_a_warm_brain_nobody_uses_is_closed_after_a_while(self) -> None:
        real_sleep = asyncio.sleep

        async def no_long_waits(delay, *args):
            # The idle check sleeps 30 s between looks; here it looks at once.
            return await real_sleep(0.005 if delay >= 30 else delay, *args)

        with mock.patch.object(visual, "SPARE_IDLE_SECS", 0), mock.patch.object(asyncio, "sleep", no_long_waits):
            self.assertEqual(await visual.warm({"kind": "page", "system": "You design pages.", "config": custom_config()}), {"ok": True})
            await self.until(lambda: not visual.status()["warm"], "the idle close")
        await self.until(lambda: self.Client.made[0].disconnected, "the disconnect")
        self.assertEqual(len(self.Client.made), 1)


# ── Several visuals ──────────────────────────────────────────────────────────


class RunsTest(VisualCase):
    async def start_hanging(self, run: str) -> None:
        self.Client.scripts.append([hang])
        self.assertTrue((await visual.run(self.payload(run)))["ok"])
        await self.until(lambda: self.of_kind("started", run), "the start")

    async def test_stop_ends_a_running_visual(self) -> None:
        self.Client.scripts.append([words("<html>half"), hang])
        self.assertTrue((await visual.run(self.payload()))["ok"])
        await self.until(lambda: self.of_kind("started", "v1"), "the start")
        self.assertEqual(visual.status()["runs"], [{"run": "v1", "kind": "page"}])
        self.assertTrue(await visual.stop("v1"))
        done = await self.done()
        self.assertEqual((done["status"], done["error"]), ("stopped", ""))
        client = self.Client.made[0]
        self.assertTrue(client.interrupted)
        self.assertTrue(client.disconnected)
        self.assertEqual(visual.status(), {"runs": [], "warm": False})
        self.assertFalse(await visual.stop("v1"))
        with self.assertRaises(ConfigError):
            await visual.stop("not a run id")

    async def test_stop_works_even_when_the_brain_does_not_take_the_interrupt(self) -> None:
        await self.start_hanging("v1")

        async def broken() -> None:
            raise RuntimeError("transport closed")

        self.Client.made[0].interrupt = broken
        self.assertTrue(await visual.stop("v1"))
        self.assertEqual((await self.done())["status"], "stopped")

    async def test_a_visual_stopped_at_once_still_ends(self) -> None:
        self.Client.scripts.append([hang])
        self.assertTrue((await visual.run(self.payload("v1")))["ok"])
        self.assertTrue(await visual.stop("v1"))
        await asyncio.sleep(0.05)
        self.assertEqual(visual.status()["runs"], [])
        self.assertEqual([e["status"] for e in self.of_kind("done", "v1")], ["stopped"])

    async def test_the_same_run_cannot_start_twice(self) -> None:
        await self.start_hanging("v1")
        self.assertEqual(await visual.run(self.payload("v1")), {"ok": False, "code": "duplicate"})
        self.assertEqual(len(self.Client.made), 1)

    async def test_the_oldest_visual_gives_way_to_a_new_one(self) -> None:
        for run in ("a", "b"):
            await self.start_hanging(run)
        self.assertEqual(len(visual.status()["runs"]), visual.MAX_RUNS)
        await self.start_hanging("c")
        self.assertEqual((await self.done("a"))["status"], "stopped")
        self.assertEqual(sorted(item["run"] for item in visual.status()["runs"]), ["b", "c"])

    async def test_close_all_stops_everything_and_waits(self) -> None:
        for run in ("a", "b"):
            await self.start_hanging(run)
        await visual.close_all()
        self.assertEqual(visual.status(), {"runs": [], "warm": False})
        self.assertEqual([self.of_kind("done", run)[0]["status"] for run in ("a", "b")], ["stopped", "stopped"])
        await visual.close_all()


if __name__ == "__main__":
    unittest.main()
