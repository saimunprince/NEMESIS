"""agent.py: the brain's process. Starting, a notebook that will not resume, a process that
breaks, stopping, and what the options ask the Claude Agent SDK for.

Faked at the boundary: `ClaudeSDKClient` (no process, no model) and the listener that would be the
pipeline. Messages are handed to the brain through the fake client's `receive_messages`, the way
the SDK hands them. Everything on disk is in a temporary folder.

`BrainCase` and the message builders below are shared by the other test_cov2_agent_* files.
"""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

try:
    from claude_agent_sdk import ResultMessage, StreamEvent, SystemMessage

    from jarvis_voice import agent, approval, brain_ladder, schedules
    from jarvis_voice.agent import AgentBrain, AgentConfig, base_env, key_env

    AGENT_ERROR = ""
except ImportError as error:  # the Claude Agent SDK is not in this Python
    agent = None
    AGENT_ERROR = str(error)

WAIT_SECS = 5.0
SESSION = "11111111-2222-3333-4444-555555555555"


# ── Messages, as the SDK would deliver them ──────────────────────────────────


def stream(event: dict, parent: str | None = None):
    return StreamEvent(uuid="u", session_id="s", event=event, parent_tool_use_id=parent)


def message_start(usage: dict | None = None):
    return stream({"type": "message_start", "message": {"usage": usage or {}}})


def text_delta(text: str, parent: str | None = None):
    return stream({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text}}, parent)


def thinking_delta(text: str):
    return stream({"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": text}})


def tool_block(tool_id: str, name: str, index: int = 1):
    return stream({"type": "content_block_start", "index": index, "content_block": {"type": "tool_use", "id": tool_id, "name": name}})


def message_end(stop_reason: str = "end_turn", output_tokens: int = 0) -> list:
    return [
        stream({"type": "message_delta", "delta": {"stop_reason": stop_reason}, "usage": {"output_tokens": output_tokens}}),
        stream({"type": "message_stop"}),
    ]


def reply(text: str) -> list:
    """One whole spoken message: start, its text, end."""
    return [message_start(), text_delta(text), *message_end()]


def result(*, is_error: bool = False, reason: str = "completed", **fields):
    values = dict(
        subtype="error_during_execution" if is_error else "success", duration_ms=1, duration_api_ms=1,
        is_error=is_error, num_turns=1, session_id="", terminal_reason=reason,
    )
    values.update(fields)
    return ResultMessage(**values)


def system(subtype: str, **data):
    return SystemMessage(subtype=subtype, data=data)


# ── The SDK client, faked ────────────────────────────────────────────────────


class FakeSDK:
    """Stands where `ClaudeSDKClient` is: every client the brain makes is kept in `clients`."""

    def __init__(self) -> None:
        self.clients: list[FakeClient] = []
        self.connect_errors: list[Exception | None] = []  # one per connect, in order; None = it connects
        self.connect_gate: asyncio.Event | None = None     # set = connect() waits for it
        self.context_usage: object = RuntimeError("not supported")

    def __call__(self, options=None) -> "FakeClient":
        client = FakeClient(self, options)
        self.clients.append(client)
        return client


class FakeClient:
    def __init__(self, sdk: FakeSDK, options) -> None:
        self.sdk = sdk
        self.options = options
        self.queries: list[str] = []
        self.interrupts = 0
        self.disconnected = False
        self.query_error: Exception | None = None
        self.interrupt_error: Exception | None = None
        self.queue: asyncio.Queue = asyncio.Queue()
        self.reader: asyncio.Task | None = None  # the brain's task that reads this client

    async def connect(self) -> None:
        if self.sdk.connect_gate is not None:
            await self.sdk.connect_gate.wait()
        error = self.sdk.connect_errors.pop(0) if self.sdk.connect_errors else None
        if error is not None:
            raise error

    async def query(self, text: str) -> None:
        if self.query_error is not None:
            raise self.query_error
        self.queries.append(text)

    async def interrupt(self) -> None:
        self.interrupts += 1
        if self.interrupt_error is not None:
            raise self.interrupt_error

    async def disconnect(self) -> None:
        self.disconnected = True

    async def get_context_usage(self):
        if isinstance(self.sdk.context_usage, Exception):
            raise self.sdk.context_usage
        return self.sdk.context_usage

    async def receive_messages(self):
        self.reader = asyncio.current_task()
        while True:
            item = await self.queue.get()
            try:
                if isinstance(item, Exception):
                    raise item  # the process broke
                yield item
            finally:
                self.queue.task_done()  # the brain has finished with this message


class FakeScreen:
    """The screen hands (screen.py), as far as the brain talks to them."""

    def __init__(self) -> None:
        self.calls: list[tuple] = []

    def bind(self, brain) -> None:
        self.calls.append(("bind",))

    def sdk_tools(self) -> list:
        return []

    async def close(self, cancel_hands: bool = True) -> None:
        self.calls.append(("close", cancel_hands))

    def user_spoke(self, line: str) -> None:
        self.calls.append(("user_spoke", line))

    def user_speaking(self, speaking: bool) -> None:
        self.calls.append(("user_speaking", speaking))

    def stop(self) -> None:
        self.calls.append(("stop",))

    def turn_ended(self, aborted: bool) -> None:
        self.calls.append(("turn_ended", aborted))

    def named(self, name: str) -> list[tuple]:
        return [call for call in self.calls if call[0] == name]


class FakeLife:
    """life.Life, as far as the brain uses it."""

    def __init__(self, *, needs_name: bool = False, name_from_facts: bool = False, name: str = "") -> None:
        self.character_id = "soulmate"
        self.needs_name = needs_name
        self.name_from_facts = name_from_facts
        self.name = name
        self.talks: list[tuple[float, float]] = []

    def set_name(self, name) -> str:
        name = str(name or "").strip()
        if not (2 <= len(name) <= 24 and name.isalpha()):
            return ""
        self.name = name
        return name

    def record_talk(self, first_at: float, last_at: float) -> None:
        self.talks.append((first_at, last_at))


class FakeBanner:
    """The app's approval banner: records the question and answers True / False, or stays silent (None)."""

    def __init__(self) -> None:
        self.sent: list[dict] = []
        self.answer: bool | None = None
        self.reachable = True

    def __call__(self, message: dict) -> bool:
        self.sent.append(message)
        if not self.reachable:
            return False
        if self.answer is not None:
            asyncio.get_running_loop().call_soon(approval.APPROVALS.resolve, message["id"], self.answer)
        return True


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {AGENT_ERROR}")
class BrainCase(unittest.IsolatedAsyncioTestCase):
    """A real AgentBrain on a fake SDK client. Nothing leaves the temporary folder."""

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = os.path.realpath(tmp.name)
        self.home = os.path.join(self.tmp, "home")
        self.work = os.path.join(self.tmp, "work")
        os.makedirs(self.work)
        self.sdk = FakeSDK()
        self.events: list[tuple[str, dict]] = []
        self.audits: list[tuple[str, dict]] = []
        self.banner = FakeBanner()
        self.brains: list[AgentBrain] = []
        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)
        saved = (approval.APPROVALS._send, approval.APPROVALS._timeout)
        self.addCleanup(lambda: setattr(approval.APPROVALS, "_send", saved[0]))
        self.addCleanup(lambda: setattr(approval.APPROVALS, "_timeout", saved[1]))
        approval.APPROVALS._send = self.banner
        approval.APPROVALS._timeout = 0.05
        patches = [
            mock.patch.object(agent, "ClaudeSDKClient", self.sdk),
            mock.patch.object(agent.usage, "record", lambda *a, **k: None),
            # Lessons from earlier failures live in the user's data folder: not part of these tests.
            mock.patch.object(agent.lessons, "note_for", lambda *a, **k: ""),
            mock.patch.object(agent.lessons, "record", lambda *a, **k: None),
            mock.patch.object(agent, "audit", self.record_audit),
            mock.patch.object(approval, "audit", self.record_audit),
            mock.patch.dict(os.environ, {
                "JARVIS_DATA_DIR": os.path.join(self.tmp, "data"), "APPDATA": os.path.join(self.tmp, "appdata"),
                "JARVIS_VOICE_AGENT_HOME": "", "JARVIS_VOICE_UNDO_DIR": os.path.join(self.tmp, "undo"),
            }),
        ]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)

    async def asyncTearDown(self) -> None:
        for brain in self.brains:
            await brain.stop()

    def record_audit(self, kind, **fields) -> None:
        self.audits.append((kind, fields))

    async def listener(self, event: str, data: dict) -> None:
        self.events.append((event, dict(data)))

    def brain(self, *, screen=None, call_app=None, **overrides) -> AgentBrain:
        settings = dict(
            model="claude-test", system_prompt="the prompt", env={**base_env(self.home), **key_env("sk-test")},
            cwd=self.work, persist=False, brain_label="anthropic:claude-test",
        )
        settings.update(overrides)
        brain = AgentBrain(AgentConfig(**settings), listener=self.listener, call_app=call_app, screen=screen)
        self.brains.append(brain)
        return brain

    async def started(self, **overrides) -> AgentBrain:
        brain = self.brain(**overrides)
        await brain.start()
        return brain

    @property
    def client(self) -> FakeClient:
        return self.sdk.clients[-1]

    async def feed(self, *messages, client: FakeClient | None = None) -> None:
        """Hand messages to the brain and wait until it has dealt with every one of them.

        An Exception stands for the process breaking: the reader ends, and that is waited for."""
        client = client or self.client
        items = [item for message in messages for item in (message if isinstance(message, list) else [message])]
        for item in items:
            client.queue.put_nowait(item)
        await asyncio.wait_for(client.queue.join(), WAIT_SECS)
        if any(isinstance(item, Exception) for item in items):
            await asyncio.wait_for(asyncio.gather(client.reader, return_exceptions=True), WAIT_SECS)

    async def feed_stale(self, client: FakeClient, *messages) -> None:
        """Messages from a process the brain has left: wait until its reader has let go of it."""
        for message in messages:
            for item in message if isinstance(message, list) else [message]:
                client.queue.put_nowait(item)
        await asyncio.wait_for(asyncio.gather(client.reader, return_exceptions=True), WAIT_SECS)

    async def until(self, condition, what: str = "condition") -> None:
        async def poll() -> None:
            while not condition():
                await asyncio.sleep(0.005)

        try:
            await asyncio.wait_for(poll(), WAIT_SECS)
        except asyncio.TimeoutError:
            self.fail(f"timed out waiting for: {what}")

    def of(self, name: str) -> list[dict]:
        return [data for event, data in self.events if event == name]

    def kinds(self) -> list[str]:
        return [event for event, _data in self.events]

    def spoken(self) -> str:
        return "".join(data["text"] for data in self.of("text"))

    async def hook(self, brain: AgentBrain, name: str, args: dict, tool_id: str) -> dict:
        """The PreToolUse hook, called the way the SDK calls it. Returns its `hookSpecificOutput`."""
        answer = await brain._pre_tool_use({"tool_name": name, "tool_input": args}, tool_id, None)
        return answer["hookSpecificOutput"]

    def notebook(self, *entries, session: str = SESSION) -> Path:
        path = Path(self.home) / "projects" / "C--Users-someone" / f"{session}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("\n".join(json.dumps(entry) for entry in entries) + "\n", encoding="utf-8")
        return path


# ── Starting ─────────────────────────────────────────────────────────────────


class Starting(BrainCase):
    async def test_a_brain_stopped_before_it_started_opens_no_process(self) -> None:
        brain = self.brain()
        await brain.stop()
        await brain.start()
        self.assertEqual(self.sdk.clients, [])
        self.assertTrue(brain.closed)
        await asyncio.wait_for(brain.wait_ready(), WAIT_SECS)  # nobody waits for ever on it
        await brain.say("hello")  # and a line to it goes nowhere, without an error
        self.assertEqual(self.events, [])

    async def test_a_start_that_fails_says_so_and_the_next_line_starts_a_brain_again(self) -> None:
        self.sdk.connect_errors = [RuntimeError("the CLI would not spawn")]
        brain = await self.started()
        errors = self.of("error")
        self.assertEqual(len(errors), 1)
        self.assertIs(errors[0]["fatal"], True)
        self.assertTrue(errors[0]["detail"].startswith("agent_start_failed: RuntimeError"))
        await asyncio.wait_for(brain.wait_ready(), WAIT_SECS)
        self.assertFalse(brain.working)
        await brain.say("are you there?")
        self.assertEqual(len(self.sdk.clients), 2)
        self.assertEqual(self.client.queries, ["are you there?"])
        self.assertEqual(len(self.of("error")), 1)  # no second error

    async def test_stop_while_the_process_is_still_starting_closes_that_process(self) -> None:
        self.sdk.connect_gate = asyncio.Event()
        brain = self.brain()
        starting = asyncio.create_task(brain.start())
        await self.until(lambda: len(self.sdk.clients) == 1, "the connect to begin")
        await brain.stop()
        self.sdk.connect_gate.set()
        await asyncio.wait_for(starting, WAIT_SECS)
        self.assertTrue(self.client.disconnected)
        self.assertIsNone(brain._client)
        self.assertIsNone(brain._reader)
        self.assertEqual(self.events, [])

    async def test_a_new_notebook_is_named_and_the_app_is_told(self) -> None:
        brain = await self.started(persist=True, session_id=SESSION)
        self.assertFalse(brain.resuming)
        self.assertEqual(self.client.options.session_id, SESSION)
        self.assertIsNone(self.client.options.resume)
        self.assertEqual(self.of("session"), [{"id": SESSION, "resumed": False}])

    async def test_a_saved_notebook_is_resumed_not_started_over(self) -> None:
        brain = await self.started(persist=True, session_id=SESSION, resume=True)
        self.assertTrue(brain.resuming)
        self.assertEqual(self.client.options.resume, SESSION)
        self.assertIsNone(self.client.options.session_id)
        self.assertEqual(self.of("session"), [{"id": SESSION, "resumed": True}])

    async def test_without_a_notebook_id_nothing_is_announced(self) -> None:
        await self.started(persist=True)
        self.assertEqual(self.of("session"), [])
        self.assertIsNone(self.client.options.session_id)

    async def test_a_work_desk_brain_writes_no_notebook(self) -> None:
        await self.started(persist=False, session_id=SESSION, voice=False)
        self.assertIn("no-session-persistence", self.client.options.extra_args)
        self.assertIsNone(self.client.options.session_id)
        self.assertIsNone(self.client.options.resume)

    async def test_a_resumed_long_chat_shows_its_length_before_the_first_answer(self) -> None:
        self.notebook(
            {"type": "system", "subtype": "compact_boundary"},
            {"type": "assistant", "message": {"content": [{"type": "text", "text": "ami ekhon eta dekhchi"}],
                                              "usage": {"input_tokens": 400, "cache_read_input_tokens": 90000, "output_tokens": 600}}},
        )
        brain = await self.started(persist=True, session_id=SESSION, resume=True)
        context = self.of("context")
        self.assertEqual(len(context), 1)
        self.assertEqual((context[0]["used"], context[0]["summarized"], context[0]["compacting"]), (91000, True, False))
        self.assertEqual(context[0]["window"] - context[0]["limit"], agent.COMPACT_RESERVE_TOKENS)
        # The compact line later comes in the language Jarvis last spoke in this chat.
        await brain.say("hello")
        await self.feed(system("status", status="compacting"))
        self.assertEqual(self.spoken(), agent.COMPACT_LINES["start"]["bengali"])

    async def test_a_resumed_short_chat_shows_no_ring(self) -> None:
        self.notebook({"type": "user", "message": {"content": "hello"}})
        await self.started(persist=True, session_id=SESSION, resume=True)
        self.assertEqual(self.of("context"), [])

    async def test_a_character_that_chose_its_name_before_tells_the_app_again(self) -> None:
        life = FakeLife(name_from_facts=True, name="Zoya")
        await self.started(life=life)
        self.assertEqual(self.of("life"), [{"character": "soulmate", "name": "Zoya"}])

    async def test_no_name_event_when_the_app_already_has_it(self) -> None:
        await self.started(life=FakeLife(name="Zoya"))
        self.assertEqual(self.of("life"), [])


class CompactPoint(BrainCase):
    """The CLI is asked once where it compacts; until it answers, the measured estimate stands."""

    async def learned(self, **overrides) -> AgentBrain:
        brain = await self.started(**overrides)
        await asyncio.wait_for(brain._point_task, WAIT_SECS)
        return brain

    async def test_the_clis_own_limit_replaces_the_estimate(self) -> None:
        self.sdk.context_usage = {"autoCompactThreshold": 150_000, "rawMaxTokens": 180_000}
        self.notebook({"type": "assistant", "message": {"content": [], "usage": {"input_tokens": 5000}}})
        await self.learned(persist=True, session_id=SESSION, resume=True)
        self.assertEqual([(c["used"], c["limit"], c["window"]) for c in self.of("context")][-1], (5000, 150_000, 180_000))

    async def test_a_new_chat_learns_it_silently(self) -> None:
        self.sdk.context_usage = {"autoCompactThreshold": 150_000, "rawMaxTokens": 180_000}
        brain = await self.learned()
        self.assertEqual(self.of("context"), [])  # nothing to show yet
        await brain.say("hello")
        await self.feed(message_start({"input_tokens": 1200}), result())
        self.assertEqual([(c["used"], c["limit"], c["window"]) for c in self.of("context")], [(1200, 150_000, 180_000)])

    async def test_no_answer_or_a_useless_one_keeps_the_estimate(self) -> None:
        window, limit = agent.compact_point("claude-test")
        for answer in (RuntimeError("404"), {"autoCompactThreshold": "soon", "rawMaxTokens": 1}, {"autoCompactThreshold": 0, "rawMaxTokens": 0}, None, {}):
            with self.subTest(answer=answer):
                self.sdk.context_usage = answer
                brain = await self.learned()
                self.assertEqual((brain._ctx_window, brain._ctx_limit), (window, limit))

    async def test_an_answer_from_a_replaced_process_is_not_used(self) -> None:
        self.sdk.context_usage = {"autoCompactThreshold": 150_000, "rawMaxTokens": 180_000}
        brain = await self.started()
        await asyncio.wait_for(brain._point_task, WAIT_SECS)
        estimate = agent.compact_point("claude-test")
        brain._ctx_window, brain._ctx_limit = estimate
        stale = FakeClient(self.sdk, None)  # not this brain's process any more
        await brain._learn_compact_point(stale)
        self.assertEqual((brain._ctx_window, brain._ctx_limit), estimate)


# ── A notebook that does not resume ──────────────────────────────────────────


class ResumeLost(BrainCase):
    MISSING = f"{agent.RESUME_MISSING}: {SESSION}" if agent else ""

    def resumed(self, **overrides) -> dict:
        return dict(persist=True, session_id=SESSION, resume=True, fresh_system_prompt="the prompt, with the chat so far", **overrides)

    async def test_a_notebook_gone_at_start_becomes_a_new_one_with_the_chat_in_the_prompt(self) -> None:
        self.sdk.connect_errors = [RuntimeError(self.MISSING)]
        brain = await self.started(**self.resumed())
        self.assertEqual(len(self.sdk.clients), 2)
        options = self.client.options
        self.assertIsNone(options.resume)
        self.assertNotEqual(options.session_id, SESSION)
        self.assertEqual(options.system_prompt["prompt"], "the prompt, with the chat so far")
        self.assertEqual(self.of("session"), [{"id": options.session_id, "resumed": False}])
        self.assertEqual(self.of("error"), [])
        self.assertFalse(brain.resuming)
        await brain.say("hello")
        self.assertEqual(self.client.queries, ["hello"])

    async def test_without_a_prompt_for_a_fresh_start_the_same_prompt_is_used(self) -> None:
        self.sdk.connect_errors = [RuntimeError(self.MISSING)]
        await self.started(persist=True, session_id=SESSION, resume=True)
        self.assertEqual(self.client.options.system_prompt["prompt"], "the prompt")

    async def test_when_the_new_notebook_does_not_open_either_the_first_error_is_shown(self) -> None:
        self.sdk.connect_errors = [RuntimeError(self.MISSING), RuntimeError("the CLI would not spawn")]
        brain = await self.started(**self.resumed())
        errors = self.of("error")
        self.assertEqual(len(errors), 1)
        self.assertIs(errors[0]["fatal"], True)
        self.assertIn(self.MISSING, errors[0]["detail"])
        self.assertIsNone(brain._client)
        await asyncio.wait_for(brain.wait_ready(), WAIT_SECS)

    async def test_any_other_start_error_is_not_taken_for_a_lost_notebook(self) -> None:
        self.sdk.connect_errors = [RuntimeError("401 invalid x-api-key")]
        await self.started(**self.resumed())
        self.assertEqual(len(self.sdk.clients), 1)
        self.assertEqual(len(self.of("error")), 1)

    async def test_lost_on_the_first_line_the_line_goes_again_on_the_new_notebook(self) -> None:
        brain = await self.started(**self.resumed())
        old = self.client
        await brain.say("what did we decide yesterday?")
        await self.feed(result(is_error=True, errors=[self.MISSING]), client=old)
        self.assertEqual(len(self.sdk.clients), 2)
        self.assertTrue(old.disconnected)
        self.assertEqual(self.client.queries, ["what did we decide yesterday?"])
        self.assertTrue(brain.working)
        self.assertEqual(self.of("error"), [])
        self.assertEqual(self.of("turn_end"), [])  # the turn is still open, on the new notebook
        self.assertEqual([s["resumed"] for s in self.of("session")], [True, False])
        # The old process has nothing more to say to this chat.
        await self.feed_stale(old, reply("a late line from the old process"))
        self.assertEqual(self.of("text"), [])
        await self.feed(reply("We decided on Friday."), result())
        self.assertEqual(self.spoken(), "We decided on Friday.")
        self.assertEqual(len(self.of("turn_end")), 1)

    async def test_lost_when_the_process_exits_with_that_message(self) -> None:
        brain = await self.started(**self.resumed())
        old = self.client
        await brain.say("hello")
        await self.feed(RuntimeError(f"Command failed: {self.MISSING}"), client=old)
        self.assertEqual(len(self.sdk.clients), 2)
        self.assertEqual(self.client.queries, ["hello"])
        self.assertEqual(self.of("error"), [])

    async def test_the_line_failing_on_the_new_notebook_is_reported(self) -> None:
        brain = await self.started(**self.resumed())
        old = self.client
        await brain.say("hello")
        made = self.sdk.__call__

        def broken(options=None):
            client = made(options)
            client.query_error = RuntimeError("pipe closed")
            return client

        with mock.patch.object(agent, "ClaudeSDKClient", broken):
            await self.feed(result(is_error=True, errors=[self.MISSING]), client=old)
        errors = self.of("error")
        self.assertEqual(len(errors), 1)  # said once, not swallowed
        self.assertEqual(len(self.of("turn_end")), 1)
        self.assertFalse(brain.working)

    async def test_after_an_answer_was_made_the_same_message_is_an_ordinary_failure(self) -> None:
        brain = await self.started(**self.resumed())
        await brain.say("hello")
        await self.feed(reply("Hello."), result())
        await brain.say("and now?")
        await self.feed(result(is_error=True, errors=[self.MISSING]))
        self.assertEqual(len(self.sdk.clients), 1)  # the notebook did resume: nothing is thrown away
        self.assertEqual(len(self.of("error")), 1)
        self.assertEqual(self.client.options.resume, SESSION)


# ── A process that breaks ────────────────────────────────────────────────────


class ProcessBroke(BrainCase):
    async def test_mid_work_the_turn_is_closed_as_failed_and_the_error_is_fatal(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("list the folder")
        await self.feed(message_start(), text_delta("Listing it now. "))
        self.assertEqual((await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "a.txt")}, "t1"))["permissionDecision"], "allow")
        await self.feed(RuntimeError("the CLI exited with code 1"))
        self.assertFalse(brain.working)
        run = self.of("run")
        self.assertEqual([(r["status"], r["error_kind"], r["tool_calls"]) for r in run], [("failed", "agent_exited", 1)])
        errors = self.of("error")
        self.assertEqual(len(errors), 1)
        self.assertIs(errors[0]["fatal"], True)
        self.assertTrue(errors[0]["detail"].startswith("agent_exited: RuntimeError"))
        # The open reply was closed before the error: the voice does not wait for more words.
        self.assertLess(self.kinds().index("reply_end"), self.kinds().index("error"))

    async def test_between_turns_only_the_error_is_sent(self) -> None:
        await self.started()
        await self.feed(RuntimeError("the CLI exited"))
        self.assertEqual(self.kinds(), ["error"])

    async def test_a_replaced_process_breaking_is_nobodys_error(self) -> None:
        brain = await self.started()
        old = self.client
        brain._client = FakeClient(self.sdk, None)  # the brain moved to another process
        await self.feed(RuntimeError("the old CLI exited"), client=old)
        self.assertEqual(self.events, [])

    async def test_a_broken_listener_does_not_stop_the_brain(self) -> None:
        brain = await self.started()

        async def broken(event: str, data: dict) -> None:
            self.events.append((event, data))
            if event == "reply_start":
                raise RuntimeError("the pipeline is closing")

        brain._listener = broken
        await brain.say("hello")
        await self.feed(reply("Hello."), result())
        self.assertEqual(self.spoken(), "Hello.")
        self.assertEqual(len(self.of("turn_end")), 1)
        self.assertFalse(brain.working)


# ── Stopping ─────────────────────────────────────────────────────────────────


class Stopping(BrainCase):
    async def test_stop_closes_the_process_and_nothing_is_heard_after(self) -> None:
        brain = await self.started()
        client = self.client
        await brain.stop()
        self.assertTrue(brain.closed)
        self.assertTrue(client.disconnected)
        self.assertIsNone(brain._client)
        await brain.say("hello")
        self.assertFalse(await brain.retry("hello"))
        self.assertFalse(await brain.cue("[a quiet moment]"))
        self.assertFalse(await brain.compact_now())
        self.assertEqual(client.queries, [])
        self.assertEqual(self.events, [])

    async def test_stop_in_the_middle_of_work_reports_the_work_as_stopped(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("tidy the folder")
        await self.feed(message_start())
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "a.txt")}, "t1")
        await brain.stop()
        self.assertEqual([(r["status"], r["mode"], r["trigger"], r["tool_calls"]) for r in self.of("run")], [("stopped", "classic", "user", 1)])

    async def test_stop_in_the_middle_of_plain_talk_reports_no_work(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(message_start(), text_delta("Hel"))
        await brain.stop()
        self.assertEqual(self.of("run"), [])

    async def test_stop_also_stops_the_screen_hands(self) -> None:
        screen = FakeScreen()
        brain = await self.started(screen=screen)
        await brain.stop()
        self.assertEqual(screen.named("close"), [("close", True)])

    async def test_a_brain_that_was_never_used_leaves_the_shared_hands_alone(self) -> None:
        screen = FakeScreen()
        brain = await self.started(screen=screen)
        await brain.stop(touch_hands=False)
        self.assertEqual(screen.named("close"), [("close", False)])

    async def test_a_process_that_will_not_close_does_not_fail_the_stop(self) -> None:
        brain = await self.started()

        async def broken() -> None:
            raise RuntimeError("already gone")

        self.client.disconnect = broken
        await brain.stop()
        self.assertTrue(brain.closed)

    async def test_a_real_talk_is_recorded_once(self) -> None:
        life = FakeLife(name="Zoya")
        brain = await self.started(life=life)
        await brain.say("hello")
        await self.feed(reply("Hello."), result())
        await brain.say("how are you?")
        await self.feed(reply("Fine."), result())
        await brain.stop()
        await brain.stop()
        self.assertEqual(len(life.talks), 1)
        first, last = life.talks[0]
        self.assertGreater(first, 0)
        self.assertGreaterEqual(last, first)

    async def test_a_call_where_they_never_spoke_is_not_a_talk(self) -> None:
        from jarvis_voice import config

        life = FakeLife(name="Zoya")
        brain = await self.started(life=life)
        await brain.say(config.GREETING_CUE)  # the line opened; they said nothing
        await self.feed(reply("Good morning."), result())
        await brain.stop()
        self.assertEqual(life.talks, [])


# ── What the brain says about itself ─────────────────────────────────────────


class State(BrainCase):
    async def test_talk_is_working_but_not_doing_work(self) -> None:
        brain = await self.started(voice=False)
        self.assertFalse(brain.working)
        await brain.say("hello")
        self.assertTrue(brain.working)
        self.assertFalse(brain.doing_work)
        self.assertFalse(brain.on_screen)
        await self.feed(message_start())
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "a.txt")}, "t1")
        self.assertTrue(brain.doing_work)
        self.assertFalse(brain.on_screen)  # a file read is not the screen
        self.assertEqual(brain.current_tool_id(), "t1")
        await self.feed(result())
        self.assertFalse(brain.working)
        self.assertFalse(brain.doing_work)
        self.assertIsNone(brain.current_tool_id())

    async def test_on_screen_only_while_the_last_step_was_a_screen_tool(self) -> None:
        screen = FakeScreen()
        brain = await self.started(screen=screen, voice=False)
        await brain.say("click the blue button")
        await self.feed(message_start())
        await self.hook(brain, agent.SCREEN_PREFIX + "left_click", {"target": "the blue button"}, "t1")
        self.assertTrue(brain.on_screen)
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "a.txt")}, "t2")
        self.assertFalse(brain.on_screen)

    async def test_the_brain_knows_which_tools_come_later_in_the_same_message(self) -> None:
        brain = await self.started()
        await brain.say("do three things")
        before = brain.message_seq()
        await self.feed(message_start(), tool_block("t1", "Read", 0), tool_block("t2", "Write", 1))
        self.assertEqual(brain.message_seq(), before + 1)
        self.assertEqual(brain.later_tool_names("t1"), ["Write"])
        self.assertIsNone(brain.later_tool_names("t2"))  # the message is still coming
        self.assertIsNone(brain.later_tool_names("t9"))
        self.assertIsNone(brain.later_tool_names(None))
        await self.feed(message_end("tool_use"))
        self.assertEqual(brain.later_tool_names("t2"), [])  # now it is known: t2 was the last
        await self.feed(message_start())
        self.assertIsNone(brain.later_tool_names("t1"))  # a new message: the old ids are gone

    async def test_a_reminder_due_soon_is_asked_about_only_when_reminders_exist_here(self) -> None:
        asked: list[tuple] = []

        def due(cwd, secs):
            asked.append((cwd, secs))
            return True

        with mock.patch.object(schedules, "due_within", due):
            plain = await self.started()
            self.assertFalse(plain.reminder_soon)
            self.assertEqual(asked, [])
            brain = await self.started(builtin_tools=["Read", schedules.CREATE_TOOL])
            self.assertTrue(brain.reminder_soon)
            self.assertEqual(asked, [(self.work, schedules.HOLD_SECS)])
            await brain.stop()
            self.assertFalse(brain.reminder_soon)  # a stopped brain holds nothing open
            self.assertEqual(len(asked), 1)


# ── What the SDK is asked for ────────────────────────────────────────────────


class Options(BrainCase):
    def options(self, **overrides):
        return self.brain(**overrides)._options()

    def test_the_users_own_claude_code_settings_never_reach_the_brain(self) -> None:
        options = self.options()
        self.assertEqual(options.setting_sources, [])
        self.assertEqual(options.permission_mode, "default")
        self.assertEqual(options.env["CLAUDE_CONFIG_DIR"], self.home)
        self.assertEqual(options.env["CLAUDE_CODE_SUBPROCESS_ENV_SCRUB"], "1")

    def test_every_tool_call_goes_through_the_gate_and_a_broken_gate_blocks(self) -> None:
        brain = self.brain()
        options = brain._options()
        matchers = options.hooks["PreToolUse"]
        self.assertEqual(len(matchers), 1)
        self.assertEqual(matchers[0].hooks, [brain._pre_tool_use])
        self.assertEqual(matchers[0].on_failure, "block")
        self.assertIsNone(matchers[0].matcher)  # every tool, not a chosen few
        # The hook may wait for the banner: its own limit is longer than the banner's.
        self.assertGreater(matchers[0].timeout, approval.APPROVALS.timeout_secs)
        self.assertEqual(options.can_use_tool, brain._can_use_tool)

    def test_skills_come_with_their_shell_lines_switched_off(self) -> None:
        options = self.options(skills_plugin=os.path.join(self.tmp, "plugin"), skills=["jarvis:weekly-report"], builtin_tools=["Read"])
        self.assertEqual(options.tools, ["Read", agent.SKILL_TOOL])
        self.assertEqual(options.skills, ["jarvis:weekly-report"])
        self.assertEqual(options.plugins, [{"type": "local", "path": os.path.join(self.tmp, "plugin")}])
        settings = json.loads(options.settings)
        self.assertIs(settings["disableSkillShellExecution"], True)
        self.assertIs(settings["disableBundledSkills"], True)

    def test_the_skill_tool_is_not_listed_twice(self) -> None:
        options = self.options(skills_plugin=os.path.join(self.tmp, "plugin"), skills=["jarvis:a"], builtin_tools=["Read", agent.SKILL_TOOL])
        self.assertEqual(options.tools, ["Read", agent.SKILL_TOOL])

    def test_no_switched_on_skill_means_no_skill_tool(self) -> None:
        options = self.options(skills_plugin=os.path.join(self.tmp, "plugin"), skills=[], builtin_tools=["Read"])
        self.assertEqual(options.tools, ["Read"])
        self.assertIsNone(options.settings)
        self.assertEqual(options.plugins, [])

    def test_auto_memory_is_on_only_with_a_memory_folder(self) -> None:
        self.assertEqual(self.options().env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"], "1")
        memory = os.path.join(self.tmp, "Memory")
        options = self.options(memory_dir=memory)
        self.assertEqual(options.env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"], "0")
        settings = json.loads(options.settings)
        settings.pop("sandbox", None)  # Linux: the desktop reach (hostos.desktop_reach), tested on its own
        self.assertEqual(settings, {"autoMemoryDirectory": memory})

    def test_lean_mode_reads_web_pages_when_its_plan_offers_it(self) -> None:
        from jarvis_voice import lean

        plan = lean.LeanPlan(context=8192, source="default", budget=7000, base_prompt="p", prompt="p", browse=True)
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_BROWSER": "1"}):
            offered = self.options(lean=plan).mcp_servers
            plain = self.options(lean=lean.LeanPlan(context=8192, source="default", budget=7000, base_prompt="p", prompt="p")).mcp_servers
        self.assertIn("browser", offered)
        self.assertNotIn("browser", plain)

    def test_linux_commands_reach_the_desktop_session_only_with_a_shell(self) -> None:
        reach = ({"PIPEWIRE_RUNTIME_DIR": "/run/user/7"}, {"sandbox": {"filesystem": {"allowRead": ["/run/user/7"]}}})
        with mock.patch.object(agent.hostos, "desktop_reach", return_value=reach):
            shell = self.options(builtin_tools=["Bash", "Read"])
            plain = self.options(builtin_tools=["Read"])
        self.assertEqual(json.loads(shell.settings)["sandbox"], reach[1]["sandbox"])
        self.assertEqual(shell.env["PIPEWIRE_RUNTIME_DIR"], "/run/user/7")
        self.assertIsNone(plain.settings)
        self.assertNotIn("PIPEWIRE_RUNTIME_DIR", plain.env)

    def test_thinking_is_passed_only_when_set(self) -> None:
        self.assertIsNone(self.options().thinking)
        self.assertEqual(self.options(thinking={"type": "disabled"}).thinking, {"type": "disabled"})

    def test_each_extra_tool_family_is_offered_only_when_switched_on(self) -> None:
        from jarvis_voice.capabilities import Capability

        plain = self.options(builtin_tools=[]).mcp_servers
        for server in (agent.PHONE_SERVER, agent.LIFE_SERVER, agent.SELF_SERVER, agent.UNDO_SERVER, agent.SCREEN_SERVER, agent.MCP_SERVER):
            self.assertNotIn(server, plain)
        self.assertIn(agent.PHONE_SERVER, self.options(phone=True).mcp_servers)
        self.assertIn(agent.LIFE_SERVER, self.options(life=FakeLife(needs_name=True)).mcp_servers)
        self.assertNotIn(agent.LIFE_SERVER, self.options(life=FakeLife(name="Zoya")).mcp_servers)  # already named
        caps = [Capability(id="files", text="Read and write files.", available=True)]
        self.assertIn(agent.SELF_SERVER, self.options(capabilities=caps).mcp_servers)
        self.assertIn(agent.UNDO_SERVER, self.options(builtin_tools=["Write"]).mcp_servers)
        self.assertNotIn(agent.UNDO_SERVER, self.options(builtin_tools=["Read"]).mcp_servers)  # cannot change files: nothing to undo
        self.assertIn(agent.SCREEN_SERVER, self.brain(screen=FakeScreen())._options().mcp_servers)

    def test_app_tools_need_a_way_to_reach_the_app(self) -> None:
        spec = agent.AppTool("recall", "Look in memory.", {"type": "object", "properties": {}})

        async def call_app(name, args):
            return {"ok": True}

        self.assertNotIn(agent.MCP_SERVER, self.options(app_tools=[spec]).mcp_servers)
        self.assertIn(agent.MCP_SERVER, self.brain(app_tools=[spec], call_app=call_app)._options().mcp_servers)

    def test_the_compact_instructions_are_for_the_voice_only(self) -> None:
        brain = self.brain()
        self.assertEqual(brain._options().hooks["PreCompact"][0].hooks, [brain._pre_compact])
        self.assertNotIn("PreCompact", self.options(voice=False).hooks)

    async def test_the_compact_hook_hands_the_summary_its_instructions_whatever_it_is_given(self) -> None:
        brain = self.brain()
        for data in ({"trigger": "auto"}, {"trigger": "manual"}, {}, None, "not a dict"):
            self.assertEqual(await brain._pre_compact(data, None, None), {"systemMessage": agent.COMPACT_INSTRUCTIONS})
        self.assertLess(len(agent.COMPACT_INSTRUCTIONS), 10_000)  # the CLI's limit for this text


if __name__ == "__main__":
    unittest.main()
