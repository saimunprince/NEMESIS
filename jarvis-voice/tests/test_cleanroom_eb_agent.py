"""Clean-room stage 1 (engine-b): black-box tests for agent.py (AgentBrain and its exported surface).

Spec: docs/cleanroom/engine-b.md, section "agent.py". Only the public API is used, plus the few
private names that callers and other modules really reach (named where used). The Claude Agent SDK
client is faked: no process starts and no model is called. Everything on disk is in a temp folder.
"""

from __future__ import annotations

import asyncio
import os
import tempfile
import unittest
from unittest import mock

try:
    from claude_agent_sdk import ResultMessage, StreamEvent

    from jarvis_voice import agent, approval, brain_ladder
    from jarvis_voice.agent import AgentBrain, AgentConfig, base_env, key_env

    AGENT_ERROR = ""
except ImportError as error:  # the Claude Agent SDK is not in this Python
    agent = None
    AGENT_ERROR = str(error)

WAIT = 5.0
# Not a real key: a placeholder built by concatenation (push protection never sees a key shape).
PLACEHOLDER_KEY = "test" + "-" + "placeholder"


class Client:
    """Stands where ClaudeSDKClient is. Messages put on `queue` reach the brain's reader."""

    made: list["Client"] = []

    def __init__(self, options=None) -> None:
        self.options = options
        self.queries: list[str] = []
        self.interrupts = 0
        self.closed = False
        self.queue: asyncio.Queue = asyncio.Queue()
        Client.made.append(self)

    async def connect(self) -> None:
        return None

    async def query(self, text: str) -> None:
        self.queries.append(text)

    async def interrupt(self) -> None:
        self.interrupts += 1

    async def disconnect(self) -> None:
        self.closed = True

    async def get_context_usage(self):
        raise RuntimeError("not offered by this fake")

    async def receive_messages(self):
        while True:
            item = await self.queue.get()
            try:
                yield item
            finally:
                self.queue.task_done()


class Screen:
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


def done(**fields):
    values = dict(subtype="success", duration_ms=1, duration_api_ms=1, is_error=False, num_turns=1, session_id="")
    values.update(fields)
    return ResultMessage(**values)


def words(text: str) -> list:
    """A reply's text as the CLI streams it: an answer has words in it (a turn with none is an empty reply)."""
    return [
        StreamEvent(uuid="u", session_id="", event={"type": "message_start", "message": {}}),
        StreamEvent(uuid="u", session_id="", event={"type": "content_block_delta", "index": 0,
                                                    "delta": {"type": "text_delta", "text": text}}),
    ]


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {AGENT_ERROR}")
class Constants(unittest.TestCase):
    def test_timings(self) -> None:
        self.assertEqual(agent.COMPACT_HOLD_MAX_SECS, 300.0)
        self.assertEqual(agent.DROP_FAILSAFE_SECS, 12.0)
        self.assertEqual(agent.INTERRUPT_WAIT_SECS, 5.0)
        self.assertEqual(agent.NO_OUTPUT_SECS, 90.0)
        self.assertEqual(agent.GIVE_UP_WAIT_SECS, 8.0)
        self.assertEqual(agent.CUE_READY_WAIT_SECS, 15.0)
        self.assertEqual(agent.HOLD_LINE_SECS, 4.0)
        self.assertEqual(agent.HOLD_LINE_GAP_SECS, 25.0)
        self.assertEqual(agent.PROGRESS_SECS, 20.0)
        self.assertEqual(agent.PROGRESS_MAX, 2)
        self.assertEqual(agent.STALL_SECS, 120.0)
        self.assertEqual(agent.TURN_TICK_SECS, 1.0)

    def test_reread_note_wording(self) -> None:
        self.assertTrue(agent.REREAD_NOTE.startswith("(Engine note: the model server could not read your last reply"))
        self.assertIn("never by writing tool-call markup or XML as text.)", agent.REREAD_NOTE)

    def test_names_other_modules_and_tests_reach_through_agent(self) -> None:
        # Moved to agent_words / agent_compact / agent_config / agent_labels, still reachable as agent.<name>.
        for name in (
            "CUT_IN", "CUT_IN_GUIDE", "JOBS_RUNNING", "STOPPED_MID", "SPEAK_FIRST", "QUIET_TOOLS", "CUE_TOOLS",
            "UNHEARD_RETRY", "RESUME_MISSING", "START_FAILED_MESSAGE", "CLI_MISSING_MESSAGE", "NO_ANSWER_MESSAGE",
            "STALLED_MESSAGE", "UNREACHABLE_MESSAGE", "REMEMBER_ASK", "REMEMBER_RETRY", "MCP_SERVER", "MCP_PREFIX",
            "SCREEN_SERVER", "SCREEN_PREFIX", "LIFE_SERVER", "LIFE_PREFIX", "PHONE_SERVER", "PHONE_PREFIX",
            "UNDO_SERVER", "UNDO_PREFIX", "SELF_SERVER", "SELF_PREFIX", "TASKS_PREFIX", "RESEARCH_PREFIX",
            "IMAGES_PREFIX", "NOTES_SERVER", "SKILL_TOOL", "UNTRUSTED_APP_TOOLS", "TOOL_ARG_CHARS", "TOOL_OUTPUT_CHARS",
            "COMPACT_LINES", "COMPACT_INSTRUCTIONS", "COMPACT_SUMMARY_START", "COMPACT_RESERVE_TOKENS", "MEMORY_HUSH_CHARS",
            "AgentBrain", "AgentConfig", "AppTool", "ClaudeSDKClient", "ResultMessage", "SpeakTagScrubber",
            "base_env", "key_env", "cloud_env", "gemini_env", "ollama_env", "openrouter_env", "ollama_base",
            "memory_options", "saved_session", "in_memory_dir", "skill_options", "skill_label", "describe_tool",
            "guard_kind", "tool_args", "tool_output", "run_kind", "run_tool_name", "wrap_untrusted",
            "notebook_context", "notebook_last_words", "notebook_summarized", "speaks_bangla", "summary_ok",
            "context_tokens", "compact_line", "compact_point", "create_sdk_mcp_server", "audit",
            "usage", "lessons", "procedures", "research", "safety", "approval", "hostos", "host",
        ):
            self.assertTrue(hasattr(agent, name), name)

    def test_message_templates_take_their_fields(self) -> None:
        self.assertIn("2", agent.JOBS_RUNNING.format(jobs="job 2"))
        self.assertIn("42", agent.STALLED_MESSAGE.format(secs=42))
        self.assertIn("90", agent.NO_ANSWER_MESSAGE.format(secs=90))
        self.assertIn("host.example", agent.UNREACHABLE_MESSAGE.format(host="host.example"))


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {AGENT_ERROR}")
class BrainTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = os.path.realpath(tmp.name)
        self.work = os.path.join(self.tmp, "work")
        os.makedirs(self.work)
        Client.made = []
        self.events: list[tuple[str, dict]] = []
        self.audits: list[tuple[str, dict]] = []
        self.brains: list[AgentBrain] = []
        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)
        saved = (approval.APPROVALS._send, approval.APPROVALS._timeout)
        self.addCleanup(lambda: setattr(approval.APPROVALS, "_send", saved[0]))
        self.addCleanup(lambda: setattr(approval.APPROVALS, "_timeout", saved[1]))
        approval.APPROVALS._send = lambda message: False  # no app banner: every question is a "no"
        approval.APPROVALS._timeout = 0.05
        for patch in (
            mock.patch.object(agent, "ClaudeSDKClient", Client),
            mock.patch.object(agent.usage, "record", lambda *a, **k: None),
            mock.patch.object(agent.lessons, "note_for", lambda *a, **k: ""),
            mock.patch.object(agent.lessons, "record", lambda *a, **k: None),
            mock.patch.object(agent, "audit", lambda kind, **fields: self.audits.append((kind, fields))),
            mock.patch.dict(os.environ, {
                "JARVIS_DATA_DIR": os.path.join(self.tmp, "data"), "APPDATA": os.path.join(self.tmp, "appdata"),
                "JARVIS_VOICE_AGENT_HOME": "", "JARVIS_VOICE_UNDO_DIR": os.path.join(self.tmp, "undo"),
            }),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    async def asyncTearDown(self) -> None:
        for brain in self.brains:
            await brain.stop()

    async def listener(self, event: str, data: dict) -> None:
        self.events.append((event, dict(data)))

    def make(self, *, screen=None, **overrides) -> AgentBrain:
        settings = dict(
            model="claude-test", system_prompt="the prompt", env={**base_env(os.path.join(self.tmp, "home")), **key_env(PLACEHOLDER_KEY)},
            cwd=self.work, persist=False, voice=False, brain_label="anthropic:claude-test",
        )
        settings.update(overrides)
        brain = AgentBrain(AgentConfig(**settings), listener=self.listener, screen=screen)
        self.brains.append(brain)
        return brain

    async def started(self, **overrides) -> AgentBrain:
        brain = self.make(**overrides)
        await brain.start()
        return brain

    async def feed(self, *messages) -> None:
        client = Client.made[-1]
        for message in messages:
            client.queue.put_nowait(message)
        await asyncio.wait_for(client.queue.join(), WAIT)

    # ── Life cycle ──

    async def test_state_before_and_after_start_and_stop(self) -> None:
        brain = self.make()
        self.assertFalse(brain.working)
        self.assertFalse(brain.closed)
        self.assertEqual(brain.jobs, [])
        self.assertFalse(brain.doing_work)
        self.assertFalse(brain.on_screen)
        self.assertFalse(brain.resuming)
        await brain.start()
        await asyncio.wait_for(brain.wait_ready(), WAIT)
        self.assertEqual(len(Client.made), 1)
        await brain.stop()
        self.assertTrue(brain.closed)
        self.assertTrue(Client.made[0].closed)

    async def test_a_brain_stopped_before_start_starts_no_process(self) -> None:
        brain = self.make()
        await brain.stop()
        await brain.start()
        await asyncio.wait_for(brain.wait_ready(), WAIT)
        self.assertEqual(Client.made, [])

    async def test_the_screen_is_bound_and_closed_with_the_brain(self) -> None:
        screen = Screen()
        brain = await self.started(screen=screen)
        self.assertIn(("bind",), screen.calls)
        await brain.stop(touch_hands=False)
        self.assertIn(("close", False), screen.calls)

    # ── say ──

    async def test_an_empty_line_sends_nothing(self) -> None:
        brain = await self.started()
        await brain.say("   ")
        await brain.say(None)  # type: ignore[arg-type]
        self.assertEqual(Client.made[-1].queries, [])
        self.assertFalse(brain.working)

    async def test_a_line_goes_to_the_brain_and_the_turn_ends_with_turn_end(self) -> None:
        brain = await self.started()
        await brain.say("  what is in this folder  ")
        self.assertTrue(brain.working)
        self.assertEqual(Client.made[-1].queries[-1].split("\n\n")[0], "what is in this folder")
        await self.feed(*words("Two files."), done())
        self.assertFalse(brain.working)
        ends = [data for event, data in self.events if event == "turn_end"]
        self.assertEqual(len(ends), 1)
        self.assertEqual(ends[0]["aborted"], False)
        # Plain talk (no tool, no failure) sends no `run` summary.
        self.assertNotIn("run", [event for event, _ in self.events])

    async def test_a_failed_turn_sends_run_before_turn_end_and_an_error(self) -> None:
        brain = await self.started()
        await brain.say("do it")
        await self.feed(done(subtype="error_during_execution", is_error=True, errors=["the provider broke"]))
        kinds = [event for event, _ in self.events]
        self.assertIn("run", kinds)
        self.assertLess(kinds.index("run"), kinds.index("turn_end"))
        run = [data for event, data in self.events if event == "run"][-1]
        self.assertEqual((run["status"], run["mode"], run["trigger"]), ("failed", "classic", "user"))
        errors = [data for event, data in self.events if event == "error"]
        self.assertTrue(any("the provider broke" in data["detail"] for data in errors))

    async def test_a_note_rides_after_the_line(self) -> None:
        brain = await self.started()
        await brain.say("go on", note="(a note for the brain)")
        query = Client.made[-1].queries[-1]
        self.assertTrue(query.startswith("go on\n\n(a note for the brain)"))

    async def test_a_line_they_talked_over_carries_the_not_heard_note_once(self) -> None:
        # `_unheard` is set by barge_in while a reply is open (agent_service relies on that path).
        brain = await self.started()
        brain._unheard = True
        await brain.say("and now?")
        self.assertIn("[They were speaking over you, so they did not hear your last line.]", Client.made[-1].queries[-1])
        await self.feed(done())
        await brain.say("again")
        self.assertNotIn("speaking over you", Client.made[-1].queries[-1])

    async def test_a_line_on_a_closed_brain_is_dropped(self) -> None:
        brain = await self.started()
        await brain.stop()
        await brain.say("hello")
        self.assertEqual(Client.made[-1].queries, [])

    # ── retry / cue / compact / memory note ──

    async def test_retry_needs_a_line_an_idle_running_brain(self) -> None:
        brain = self.make()
        self.assertFalse(await brain.retry("hello"))  # not started
        await brain.start()
        self.assertFalse(await brain.retry(""))
        await brain.say("first")
        self.assertFalse(await brain.retry("first"))  # still working
        await self.feed(done())
        self.assertTrue(await brain.retry("first"))
        self.assertEqual(Client.made[-1].queries[-1], agent.UNHEARD_RETRY)

    async def test_no_retry_while_the_emergency_stop_holds(self) -> None:
        brain = await self.started()
        with mock.patch("jarvis_voice.hands.stop_latched", lambda: True):
            self.assertFalse(await brain.retry("first"))
        self.assertEqual(Client.made[-1].queries, [])

    async def test_cue_sends_the_text_and_refuses_when_busy_or_empty(self) -> None:
        brain = await self.started()
        self.assertFalse(await brain.cue("  "))
        self.assertTrue(await brain.cue("(silence cue)"))
        self.assertTrue(Client.made[-1].queries[-1].startswith("(silence cue)"))
        self.assertTrue(brain.working)
        self.assertFalse(await brain.cue("(another)"))  # working
        await self.feed(done())
        await brain.stop()
        self.assertFalse(await brain.cue("(closed)"))

    async def test_a_cue_before_the_brain_is_ready_waits_then_drops(self) -> None:
        brain = self.make()  # never started: not ready
        with mock.patch.object(agent, "CUE_READY_WAIT_SECS", 0.05):
            self.assertFalse(await brain.cue("(cue)"))

    async def test_compact_now_sends_the_official_command_only_when_idle(self) -> None:
        brain = self.make()
        self.assertFalse(await brain.compact_now())  # no process
        await brain.start()
        self.assertTrue(await brain.compact_now())
        self.assertEqual(Client.made[-1].queries[-1], "/compact")
        self.assertFalse(await brain.compact_now())  # working now
        await self.feed(done())

    async def test_memory_changed_keeps_text_until_closed(self) -> None:
        brain = self.make()
        self.assertFalse(brain.memory_changed("   "))
        self.assertTrue(brain.memory_changed("the card now says: likes tea"))
        await brain.stop()
        self.assertFalse(brain.memory_changed("later"))

    # ── interrupt ──

    async def test_interrupt_does_nothing_when_idle(self) -> None:
        brain = await self.started()
        await brain.interrupt()
        self.assertEqual(Client.made[-1].interrupts, 0)

    async def test_interrupt_stops_the_hands_and_asks_the_cli_to_stop(self) -> None:
        screen = Screen()
        brain = await self.started(screen=screen)
        await brain.say("click something")
        await brain.interrupt()
        self.assertEqual(Client.made[-1].interrupts, 1)
        self.assertIn(("stop",), screen.calls)
        await self.feed(done(terminal_reason="aborted_streaming"))
        ends = [data for event, data in self.events if event == "turn_end"]
        self.assertTrue(ends[-1]["aborted"])

    async def test_user_speaking_reaches_the_screen(self) -> None:
        screen = Screen()
        brain = self.make(screen=screen)
        brain.user_speaking(True)
        brain.user_speaking(False)
        self.assertEqual([c for c in screen.calls if c[0] == "user_speaking"], [("user_speaking", True), ("user_speaking", False)])

    # ── The gate's final word (private `_review`, reached by agent_gate and many tests) ──

    async def test_a_deny_listed_command_is_refused_with_the_fixed_wording_and_audited(self) -> None:
        brain = await self.started()
        ok, message = await brain._review("PowerShell", {"command": "format d:"})
        self.assertFalse(ok)
        self.assertTrue(message.startswith("REFUSED: "))
        self.assertTrue(message.endswith(
            "Jarvis never does this from a voice request. Tell them plainly that you will not do it and why; "
            "offer a safer way if there is one."
        ))
        self.assertEqual(self.audits[-1][0], "command_blocked")
        self.assertEqual(self.audits[-1][1]["command"], "format d:")

    async def test_a_plain_read_in_the_work_folder_is_allowed(self) -> None:
        brain = await self.started()
        ok, message = await brain._review("Read", {"file_path": os.path.join(self.work, "a.txt")})
        self.assertEqual((ok, message), (True, ""))

    async def test_a_cue_turn_allows_no_tool(self) -> None:
        brain = await self.started()
        await brain.cue("(cue)")
        ok, message = await brain._review("Read", {"file_path": os.path.join(self.work, "a.txt")})
        self.assertFalse(ok)
        self.assertEqual(message, agent.CUE_TOOLS)
        await self.feed(done())

    async def test_a_character_limited_to_no_tools_refuses_with_its_wording(self) -> None:
        brain = await self.started(persona_tools=["none"])
        ok, message = await brain._review("Read", {"file_path": os.path.join(self.work, "a.txt")})
        self.assertFalse(ok)
        self.assertTrue(message.startswith("NOT ALLOWED: This character is only allowed to: "), message)
        self.assertIn("they can change what this character may do in its settings.", message)


if __name__ == "__main__":
    unittest.main()
