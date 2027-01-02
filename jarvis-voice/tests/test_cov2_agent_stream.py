"""agent.py: what comes back from the SDK. Tool steps and their results, background jobs,
the chat's length and compaction, errors, and how a long job keeps its running commentary quiet.

The brain is real; messages are fed through a fake SDK client (tests/test_cov2_agent_start.py).
Tool calls are handed to the PreToolUse hook as the SDK would: nothing is ever run.
"""

from __future__ import annotations

import json
import os
import unittest
from unittest import mock

try:
    from tests.test_cov2_agent_start import (
        SESSION, BrainCase, FakeScreen, agent, message_end, message_start, reply, result, stream, system,
        text_delta, thinking_delta, tool_block,
    )
except ImportError:  # run from inside tests/
    from test_cov2_agent_start import (  # type: ignore[no-redef]
        SESSION, BrainCase, FakeScreen, agent, message_end, message_start, reply, result, stream, system,
        text_delta, thinking_delta, tool_block,
    )

if agent is not None:
    from claude_agent_sdk import (
        AssistantMessage, TaskNotificationMessage, TaskStartedMessage, TaskUpdatedMessage, TextBlock, ToolResultBlock, UserMessage,
    )

    from jarvis_voice import hostos

    SHELL = hostos.SHELL_TOOL


def tool_result(tool_id: str, content="ok", is_error: bool = False):
    return UserMessage(content=[ToolResultBlock(tool_use_id=tool_id, content=content, is_error=is_error)])


def job_started(task_id: str, call_id: str | None, description: str = "Installing Git"):
    return TaskStartedMessage(subtype="task_started", data={}, task_id=task_id, description=description, uuid="u", session_id="s", tool_use_id=call_id)


def job_notice(task_id: str, status: str):
    return TaskNotificationMessage(subtype="task_notification", data={}, task_id=task_id, status=status, output_file="", summary="", uuid="u", session_id="s")


def job_update(task_id: str, patch: dict, status: str | None = None):
    return TaskUpdatedMessage(subtype="task_updated", data={}, task_id=task_id, patch=patch, status=status)


class ToolSteps(BrainCase):
    async def working(self, **overrides):
        brain = await self.started(voice=False, **overrides)
        await brain.say("look at the notes")
        await self.feed(message_start())
        return brain

    async def test_an_allowed_call_shows_as_a_step_and_its_result_closes_it(self) -> None:
        brain = await self.working()
        path = os.path.join(self.work, "notes.txt")
        self.assertEqual((await self.hook(brain, "Read", {"file_path": path}, "t1"))["permissionDecision"], "allow")
        start = self.of("tool_start")
        self.assertEqual(len(start), 1)
        self.assertEqual((start[0]["id"], start[0]["tool"], start[0]["args"]), ("t1", "Read", {"file_path": path}))
        self.assertTrue(start[0]["label"])
        await self.feed(tool_result("t1", [{"type": "text", "text": "3 lines"}]))
        end = self.of("tool_end")
        self.assertEqual(len(end), 1)
        self.assertEqual((end[0]["id"], end[0]["ok"], end[0]["output"]), ("t1", True, "3 lines"))
        self.assertIsInstance(end[0]["ms"], int)
        self.assertGreaterEqual(end[0]["ms"], 0)

    async def test_a_failed_step_is_shown_failed_and_counted_in_the_run(self) -> None:
        lessons: list[tuple] = []
        brain = await self.working()
        with mock.patch.object(agent.lessons, "record", lambda name, text: lessons.append((name, text))):
            await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "gone.txt")}, "t1")
            await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "notes.txt")}, "t2")
            await self.feed(tool_result("t1", "File does not exist.", is_error=True), tool_result("t2", "3 lines"))
            await self.until(lambda: lessons, "the failed step to be kept as a lesson")
        self.assertEqual([(e["id"], e["ok"]) for e in self.of("tool_end")], [("t1", False), ("t2", True)])
        self.assertEqual(lessons, [("Read", "File does not exist.")])  # the kind of failure, by tool name
        await self.feed(result(num_turns=2))
        run = self.of("run")[0]
        self.assertEqual((run["status"], run["tool_calls"], run["tool_errors"], run["refused"], run["held"]), ("completed", 2, 1, 0, 0))
        self.assertEqual([{k: v for k, v in tool.items() if k != "ms"} for tool in run["tools"]], [{"name": "Read", "calls": 2, "errors": 1}])
        # The time each tool took, summed per tool name (Status → tools); a number, never text.
        self.assertIsInstance(run["tools"][0]["ms"], int)
        self.assertGreaterEqual(run["tools"][0]["ms"], 0)
        self.assertEqual(run["mode"], "classic")

    async def test_the_run_summary_carries_names_and_counts_never_arguments_or_results(self) -> None:
        brain = await self.working()
        secret = os.path.join(self.work, "my-private-diary.txt")
        await self.hook(brain, "Read", {"file_path": secret}, "t1")
        await self.hook(brain, "mcp__jarvis__recall", {"query": "my-private-diary"}, "t2")
        await self.feed(tool_result("t1", "dear diary, my-private-diary"), tool_result("t2", "nothing"), result(num_turns=2))
        run = self.of("run")[0]
        self.assertNotIn("my-private-diary", json.dumps(run))
        self.assertEqual(sorted(tool["name"] for tool in run["tools"]), ["Read", "recall"])
        self.assertGreaterEqual(run["duration_ms"], 0)

    async def test_a_refused_call_never_shows_as_a_step_and_is_counted_as_refused(self) -> None:
        brain = await self.working()
        answer = await self.hook(brain, SHELL, {"command": "format d:"}, "t1")
        self.assertEqual(answer["permissionDecision"], "deny")
        # The CLI hands the refusal back to the model as that call's result.
        await self.feed(tool_result("t1", answer["permissionDecisionReason"], is_error=True))
        self.assertEqual(self.of("tool_start"), [])
        self.assertEqual(self.of("tool_end"), [])
        self.assertFalse(brain.doing_work)
        await self.feed(reply("I will not format a drive."), result())
        run = self.of("run")
        self.assertEqual([(r["status"], r["tool_calls"], r["refused"], r["held"], r["tools"]) for r in run], [("completed", 0, 1, 0, [])])
        self.assertEqual([kind for kind, _fields in self.audits], ["command_blocked"])

    async def test_a_call_waiting_for_their_spoken_ok_is_counted_as_held(self) -> None:
        await self.working()
        await self.feed(tool_result("t7", "NOT RUN YET: sending this email needs their spoken OK first.", is_error=True), result())
        run = self.of("run")[0]
        self.assertEqual((run["held"], run["refused"], run["tool_calls"]), (1, 0, 0))

    async def test_a_turn_of_plain_talk_makes_no_run_summary(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(reply("Hello."), result())
        self.assertEqual(self.of("run"), [])
        self.assertEqual(self.of("turn_end"), [{"aborted": False, "steps": 1, "cost_usd": None}])

    async def test_a_result_for_a_call_nobody_knows_is_ignored(self) -> None:
        await self.working()
        await self.feed(tool_result("t-unknown", "some output"), UserMessage(content=[TextBlock(text="a plain user echo")]))
        self.assertEqual(self.of("tool_end"), [])

    async def test_the_brains_thinking_goes_to_the_chat_not_to_the_voice(self) -> None:
        brain = await self.started()
        await brain.say("what is 2 + 2?")
        await self.feed(message_start(), thinking_delta("They want a sum."), text_delta("Four."), message_end(), result())
        self.assertEqual(self.of("thinking"), [{"text": "They want a sum."}])
        self.assertEqual(self.spoken(), "Four.")

    async def test_a_sub_agents_own_words_are_never_spoken(self) -> None:
        brain = await self.working()
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "a.txt")}, "t1")
        inner = AssistantMessage(content=[TextBlock(text="inner report")], model="m", parent_tool_use_id="t1", error="server_error")
        await self.feed(text_delta("inner words", parent="t1"), inner)
        self.assertEqual(self.of("text"), [])
        self.assertEqual(self.of("error"), [])

    async def test_the_compact_summary_echo_is_neither_spoken_nor_a_step(self) -> None:
        await self.working()
        self.events.clear()
        echo = agent.COMPACT_SUMMARY_START + ". <for-me>Sure, here is what you asked."
        await self.feed(UserMessage(content=echo), UserMessage(content=[TextBlock(text=echo)]))
        self.assertEqual(self.events, [])

    async def test_the_turn_end_forgets_the_turns_steps(self) -> None:
        screen = FakeScreen()
        brain = await self.working(screen=screen)
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "a.txt")}, "t1")
        await self.feed(result())
        self.assertEqual(screen.named("turn_ended"), [("turn_ended", False)])
        # A late result for the old step is not shown as a step of the new turn.
        await brain.say("and now?")
        await self.feed(tool_result("t1", "late"))
        self.assertEqual(self.of("tool_end"), [])


class BackgroundJobs(BrainCase):
    async def with_job(self):
        """A long command the hook moved to the background, and the CLI's notice that it started."""
        brain = await self.started(voice=False)
        await brain.say("install git")
        await self.feed(message_start())
        answer = await self.hook(brain, SHELL, {"command": "winget install Git.Git"}, "t1")
        self.assertIs(answer["updatedInput"]["run_in_background"], True)
        await self.feed(job_started("j1", "t1", "Installing   Git with winget"))
        return brain

    async def test_a_command_sent_to_the_background_becomes_a_job(self) -> None:
        brain = await self.with_job()
        self.assertEqual(self.of("job_start"), [{"id": "j1", "label": "Installing Git with winget", "running": 1}])
        self.assertEqual(brain.jobs, ["Installing Git with winget"])

    async def test_a_command_that_stayed_in_front_is_not_a_job(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("what time is it")
        await self.feed(message_start())
        await self.hook(brain, SHELL, {"command": "Get-Date"}, "t1")
        await self.feed(job_started("j1", "t1"), job_started("j2", None))
        self.assertEqual(self.of("job_start"), [])
        self.assertEqual(brain.jobs, [])

    async def test_a_finished_job_is_reported_and_leaves_the_list(self) -> None:
        brain = await self.with_job()
        await self.feed(job_update("j1", {"status": "running"}), job_update("j1", {}))
        self.assertEqual(self.of("job_end"), [])  # still running
        await self.feed(job_notice("j1", "completed"))
        self.assertEqual(self.of("job_end"), [{"id": "j1", "label": "Installing Git with winget", "status": "completed", "running": 0}])
        self.assertEqual(brain.jobs, [])
        await self.feed(job_notice("j1", "completed"), job_notice("j-unknown", "failed"))
        self.assertEqual(len(self.of("job_end")), 1)  # told once; a job nobody started is not told at all

    async def test_a_killed_job_ends_through_its_update(self) -> None:
        brain = await self.with_job()
        await self.feed(job_update("j1", {"status": "killed"}))
        self.assertEqual([(j["id"], j["status"]) for j in self.of("job_end")], [("j1", "killed")])
        self.assertEqual(brain.jobs, [])

    async def test_an_update_without_a_patch_uses_its_own_status(self) -> None:
        await self.with_job()
        await self.feed(job_update("j1", {}, status="failed"))
        self.assertEqual([j["status"] for j in self.of("job_end")], ["failed"])

    async def test_the_news_of_a_finished_job_is_a_turn_the_session_started_itself(self) -> None:
        brain = await self.started()  # the voice: "speak first" applies to the user's own turns
        await brain.say("install git")
        await self.feed(message_start(), text_delta("Installing it in the background. "), tool_block("t1", SHELL))
        await self.hook(brain, SHELL, {"command": "winget install Git.Git"}, "t1")
        await self.feed(job_started("j1", "t1"), message_end("tool_use"), tool_result("t1", "started"), reply("It is running."), result())
        self.events.clear()
        await self.feed(job_notice("j1", "completed"), message_start())
        self.assertTrue(brain.working)
        # Nobody is waiting in silence: a call in this turn is not handed back to "speak first".
        answer = await self.hook(brain, SHELL, {"command": "git --version"}, "t2")
        self.assertEqual(answer["permissionDecision"], "allow")
        await self.feed(message_end("tool_use"), tool_result("t2", "git version 2.47"), reply("Git is installed."), result())
        self.assertEqual(self.spoken(), "Git is installed.")
        self.assertEqual([(r["trigger"], r["status"], r["tool_calls"]) for r in self.of("run")], [("notice", "completed", 1)])

    async def test_a_users_own_turn_is_never_marked_as_a_notice(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("what time is it")
        await self.feed(message_start())
        await self.hook(brain, SHELL, {"command": "Get-Date"}, "t1")
        await self.feed(result())
        self.assertEqual([r["trigger"] for r in self.of("run")], ["user"])

    async def test_jobs_still_running_at_stop_are_still_listed(self) -> None:
        brain = await self.with_job()
        await self.feed(result())
        self.assertEqual(brain.jobs, ["Installing Git with winget"])  # the turn ended; the job did not


class ContextRing(BrainCase):
    async def test_the_length_is_the_last_calls_input_plus_its_answer(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        usage = {"input_tokens": 1000, "cache_read_input_tokens": 2000, "cache_creation_input_tokens": 0, "output_tokens": 1}
        await self.feed(message_start(usage), text_delta("Hello."), message_end(output_tokens=50), result())
        context = self.of("context")
        self.assertEqual(len(context), 1)
        self.assertEqual(context[0]["used"], 3050)
        self.assertEqual((context[0]["compacting"], context[0]["summarized"]), (False, False))
        self.assertNotIn("compacted", context[0])
        self.assertNotIn("compact_failed", context[0])

    async def test_an_unreadable_answer_size_keeps_the_input_size(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(
            message_start({"input_tokens": 1000}),
            stream({"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": "lots"}}),
            stream({"type": "message_stop"}), result(),
        )
        self.assertEqual([c["used"] for c in self.of("context")], [1000])

    async def test_a_call_with_no_usage_shows_no_ring(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(reply("Hello."), result())
        self.assertEqual(self.of("context"), [])


class AutoCompact(BrainCase):
    async def talking(self, **overrides):
        brain = await self.started(**overrides)
        await brain.say("and what about tomorrow?")
        return brain

    async def test_the_user_hears_one_line_while_the_chat_is_gathered_up(self) -> None:
        await self.talking()
        await self.feed(system("status", status="compacting"), system("status", status="compacting"))
        self.assertEqual(self.kinds(), ["context", "reply_start", "text", "reply_end"])
        self.assertEqual(self.of("context")[0]["compacting"], True)
        self.assertEqual(self.spoken(), agent.COMPACT_LINES["start"]["en"])  # said once, though the CLI said it twice

    async def test_the_line_is_in_the_language_jarvis_was_speaking(self) -> None:
        brain = await self.started(voice_script="roman")
        await brain.say("kemon acho?")
        await self.feed(reply("Ami bhalo achi, apni kemon achen?"), result())
        self.events.clear()
        await brain.say("ar kal?")
        await self.feed(system("status", status="compacting"))
        self.assertEqual(self.spoken(), agent.COMPACT_LINES["start"]["roman"])

    async def test_no_line_for_the_work_desk_or_while_they_are_talking(self) -> None:
        await self.talking(voice=False)
        await self.feed(system("status", status="compacting"))
        self.assertEqual(self.kinds(), ["context"])
        brain = await self.talking()
        self.events.clear()
        brain.user_speaking(True)
        await self.feed(system("status", status="compacting"))
        self.assertEqual(self.kinds(), ["context"])

    async def test_no_line_in_a_turn_nobody_is_waiting_on(self) -> None:
        brain = await self.started()
        await brain.cue("[A quiet moment. Speak one short line or stay quiet.]")
        await self.feed(system("status", status="compacting"))
        self.assertEqual(self.of("text"), [])

    async def test_the_finished_compact_resets_the_ring_and_the_answer_follows(self) -> None:
        brain = await self.talking()
        await self.feed(message_start({"input_tokens": 960_000}), system("status", status="compacting"))
        self.events.clear()
        await self.feed(system("status", status=None, compact_result="success"))
        self.assertEqual(self.events, [])  # the boundary that follows carries the news
        await self.feed(system("compact_boundary", compact_metadata={"trigger": "auto", "pre_tokens": 960_000, "post_tokens": 9000}))
        self.assertEqual(self.of("context"), [{"used": 0, "limit": brain._ctx_limit, "window": brain._ctx_window, "compacting": False, "summarized": True, "compacted": True}])
        await self.feed(message_start({"input_tokens": 9000}), text_delta("Tomorrow is free."), message_end(output_tokens=10), result())
        self.assertEqual(self.spoken(), "Tomorrow is free.")
        last = self.of("context")[-1]
        self.assertEqual((last["used"], last["summarized"], last["compacting"]), (9010, True, False))
        self.assertNotIn("compacted", last)

    async def test_a_status_that_is_not_about_a_compact_is_ignored(self) -> None:
        await self.talking()
        await self.feed(system("status", status=None), system("status", status="requesting"), system("init", tools=[]), system("something_new"))
        self.assertEqual(self.events, [])

    async def test_a_failed_compact_asks_them_to_say_it_again_instead_of_showing_an_error(self) -> None:
        brain = await self.talking()
        await self.feed(system("status", status="compacting"))
        self.events.clear()
        await self.feed(system("status", status=None, compact_result="failed", compact_error="the summary request failed"))
        self.assertEqual(self.of("context"), [{"used": 0, "limit": brain._ctx_limit, "window": brain._ctx_window, "compacting": False, "summarized": False, "compact_failed": True}])
        held = AssistantMessage(content=[TextBlock(text="Prompt is too long · automatic compaction failed")], model="m", error="invalid_request")
        await self.feed(held, result(is_error=True, errors=["Prompt is too long"]))
        self.assertEqual(self.spoken(), agent.COMPACT_LINES["failed"]["en"])
        self.assertEqual(self.of("error"), [])
        self.assertEqual(len(self.of("turn_end")), 1)
        self.assertFalse(brain.working)

    async def test_a_compact_they_cut_short_is_not_a_failure(self) -> None:
        await self.talking()
        await self.feed(system("status", status="compacting"))
        self.events.clear()
        await self.feed(system("status", status=None, compact_result="failed", compact_error="aborted"))
        context = self.of("context")
        self.assertEqual(len(context), 1)
        self.assertNotIn("compact_failed", context[0])
        self.assertIs(context[0]["compacting"], False)

    async def test_an_error_later_in_a_turn_whose_call_went_through_is_an_ordinary_error(self) -> None:
        await self.talking()
        await self.feed(
            system("status", status="compacting"),
            system("status", status=None, compact_result="failed", compact_error="the summary request failed"),
            message_start(),  # the model call ran after all: the chat was still inside the window
        )
        self.events.clear()
        failed = AssistantMessage(content=[TextBlock(text="Overloaded")], model="m", error="server_error")
        await self.feed(failed)
        self.assertEqual([e["kind"] for e in self.of("error")], ["server_error"])
        self.assertEqual(self.of("text"), [])

    async def test_a_turn_that_ends_mid_compact_does_not_leave_the_ring_spinning(self) -> None:
        await self.talking()
        await self.feed(system("status", status="compacting"))
        self.events.clear()
        await self.feed(result(is_error=True, errors=["the request failed"]))
        self.assertEqual([c["compacting"] for c in self.of("context")], [False])


class Failures(BrainCase):
    async def test_the_models_error_is_told_once_with_its_kind(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("look at the notes")
        await self.feed(message_start())
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "a.txt")}, "t1")
        failed = AssistantMessage(content=[TextBlock(text="429 Too Many Requests")], model="m", error="rate_limit")
        await self.feed(failed, result(is_error=True, errors=["429 Too Many Requests"], api_error_status=429))
        errors = self.of("error")
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0]["kind"], "rate_limit")
        self.assertIn("429 Too Many Requests", errors[0]["detail"])
        self.assertNotIn("fatal", errors[0])  # the conversation goes on
        self.assertEqual([(r["status"], r["error_kind"]) for r in self.of("run")], [("failed", "rate_limit")])
        self.assertEqual([t["aborted"] for t in self.of("turn_end")], [False])
        self.assertFalse(brain.working)

    async def test_an_error_kind_the_app_knows_is_worded_so_it_recognises_it(self) -> None:
        from jarvis_voice import errors

        brain = await self.started()
        await brain.say("hello")
        failed = AssistantMessage(content=[TextBlock(text="Invalid API key")], model="m", error="authentication_failed")
        await self.feed(failed)
        detail = self.of("error")[0]["detail"]
        self.assertTrue(errors.is_permanent(detail, cloud=False))  # a bad key does not fix itself

    async def test_a_failed_turn_with_no_model_error_reports_the_result(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        with mock.patch("jarvis_voice.brain_ladder.note_missing") as gone:   # the app may have to replace a retired model
            await self.feed(result(is_error=True, errors=["upstream timed out", "gave up"], api_error_status=529, subtype="error_during_execution"))
        self.assertEqual(gone.call_args.args[1], 529)
        self.assertIn("upstream timed out", gone.call_args.args[2])
        self.assertEqual(self.of("error"), [{"detail": "upstream timed out; gave up (status 529)", "subtype": "error_during_execution"}])
        self.assertEqual([(r["status"], r["error_kind"], r["tool_calls"]) for r in self.of("run")], [("failed", "error_during_execution", 0)])

    async def test_with_no_error_list_the_result_text_or_subtype_is_shown(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(result(is_error=True, result="Reached the step limit", subtype="error_max_turns"))
        await brain.say("hello")
        await self.feed(result(is_error=True, subtype="error_max_turns"))
        self.assertEqual([e["detail"] for e in self.of("error")], ["Reached the step limit", "error_max_turns"])

    async def test_the_error_of_one_turn_does_not_silence_the_next(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        failed = AssistantMessage(content=[TextBlock(text="Overloaded")], model="m", error="server_error")
        await self.feed(failed, result(is_error=True, errors=["Overloaded"]))
        await brain.say("hello again")
        await self.feed(result(is_error=True, errors=["Overloaded again"]))
        self.assertEqual(len(self.of("error")), 2)

    async def test_a_failed_turn_does_not_say_a_held_claim(self) -> None:
        brain = await self.started()
        await brain.say("remember that my car is blue")
        await self.feed(message_start(), text_delta("I've saved that to memory."), message_end(), result(is_error=True, errors=["Overloaded"]))
        self.assertEqual(self.of("text"), [])  # neither the claim nor a line in its place

    async def test_the_sdk_renaming_the_notebook_is_passed_on_to_the_app(self) -> None:
        brain = await self.started(persist=True, session_id=SESSION)
        await brain.say("hello")
        await self.feed(reply("Hello."), result(session_id="99999999-0000-0000-0000-000000000000"))
        self.assertEqual(self.of("session")[-1], {"id": "99999999-0000-0000-0000-000000000000", "resumed": False})
        await brain.say("again")
        await self.feed(reply("Yes."), result(session_id="99999999-0000-0000-0000-000000000000"))
        self.assertEqual(len(self.of("session")), 2)  # the start, and the one rename


class LongJobCommentary(BrainCase):
    """After a couple of steps the voice stops narrating: mid-job lines go to the chat, the result is spoken."""

    async def two_steps_in(self, **overrides):
        brain = await self.started(**overrides)
        await brain.say("move the two reports")
        await self.feed(message_start(), text_delta("Moving them now. "), tool_block("t1", "Read"))
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "one.txt")}, "t1")
        await self.feed(message_end("tool_use"), tool_result("t1"))
        await self.feed(message_start(), text_delta("The first one is here. "), tool_block("t2", "Read"))
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "two.txt")}, "t2")
        await self.feed(message_end("tool_use"), tool_result("t2"))
        return brain

    async def test_the_first_lines_are_spoken_then_commentary_goes_to_the_chat_only(self) -> None:
        brain = await self.two_steps_in()
        self.assertEqual(self.spoken(), "Moving them now. The first one is here. ")
        await self.feed(message_start(), text_delta("The second is bigger than I thought. "), tool_block("t3", "Read"))
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "three.txt")}, "t3")
        await self.feed(message_end("tool_use"), tool_result("t3"))
        self.assertEqual(self.spoken(), "Moving them now. The first one is here. ")
        self.assertEqual(self.of("thinking"), [{"text": "The second is bigger than I thought."}])
        await self.feed(reply("Both reports are moved."), result(num_turns=4))
        self.assertEqual(self.spoken(), "Moving them now. The first one is here. Both reports are moved.")

    async def test_a_message_that_ends_without_a_tool_is_the_result_and_is_spoken(self) -> None:
        await self.two_steps_in()
        await self.feed(message_start(), text_delta("Should I also rename them?"), message_end("end_turn"))
        self.assertTrue(self.spoken().endswith("Should I also rename them?"))

    async def test_commentary_after_the_models_thinking_is_set_apart_in_the_chat(self) -> None:
        await self.two_steps_in()
        await self.feed(message_start(), thinking_delta("Check sizes."), text_delta("Checking sizes. "), tool_block("t3", "Read"))
        self.assertEqual([t["text"] for t in self.of("thinking")], ["Check sizes.", "\n\nChecking sizes."])

    async def test_when_they_speak_mid_job_the_answer_is_spoken_at_once(self) -> None:
        brain = await self.two_steps_in()
        await brain.say("how long will it take?", mid_job=True)
        await self.feed(message_start(), text_delta("About a minute more. "), tool_block("t3", "Read"))
        self.assertTrue(self.spoken().endswith("About a minute more. "))

    async def test_the_work_desk_is_not_a_voice_so_nothing_is_held_back(self) -> None:
        brain = await self.two_steps_in(voice=False)
        await self.feed(message_start(), text_delta("The second is bigger than I thought. "), tool_block("t3", "Read"))
        self.assertTrue(self.spoken().endswith("The second is bigger than I thought. "))
        self.assertEqual(self.of("thinking"), [])
        self.assertTrue(brain.working)

    async def test_an_answer_followed_by_a_memory_note_is_still_the_answer(self) -> None:
        memory = os.path.join(self.tmp, "Memory")
        os.makedirs(memory)
        await self.two_steps_in(memory_dir=memory)
        args = json.dumps({"file_path": os.path.join(memory, "reports.md"), "content": "moved on Monday"})
        await self.feed(
            message_start(), text_delta("Both reports are moved. "), tool_block("t3", "Write", index=1),
            stream({"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": args[:20]}}),
            stream({"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": args[20:]}}),
        )
        self.assertFalse(self.spoken().endswith("Both reports are moved. "))  # not decided before the path is known
        await self.feed(stream({"type": "content_block_stop", "index": 1}))
        self.assertTrue(self.spoken().endswith("Both reports are moved. "))

    async def test_commentary_before_a_file_write_elsewhere_stays_quiet(self) -> None:
        memory = os.path.join(self.tmp, "Memory")
        os.makedirs(memory)
        await self.two_steps_in(memory_dir=memory)
        args = json.dumps({"file_path": os.path.join(self.work, "log.txt"), "content": "x"})
        await self.feed(
            message_start(), text_delta("Writing the log next. "), tool_block("t3", "Write", index=1),
            stream({"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": '{"other": 1}'}}),
            stream({"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": args}}),
            stream({"type": "content_block_stop", "index": 0}),
            stream({"type": "content_block_stop", "index": 1}),
        )
        self.assertFalse(self.spoken().endswith("Writing the log next. "))
        self.assertEqual(self.of("thinking")[-1], {"text": "Writing the log next."})

    async def test_arguments_that_never_arrive_whole_count_as_not_memory(self) -> None:
        memory = os.path.join(self.tmp, "Memory")
        os.makedirs(memory)
        await self.two_steps_in(memory_dir=memory)
        await self.feed(
            message_start(), text_delta("One more step. "), tool_block("t3", "Edit", index=1),
            stream({"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": '{"file_path": "C:'}}),
            stream({"type": "content_block_stop", "index": 1}),
        )
        self.assertEqual(self.of("thinking")[-1], {"text": "One more step."})


if __name__ == "__main__":
    unittest.main()
