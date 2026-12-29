"""agent.py: what comes from the user's side. A spoken line (`say`), a reply that never reached
them (`retry`), Jarvis's own moment in a silence (`cue`), "Compact now", speaking over Jarvis
(`barge_in`) and Stop (`interrupt`).

The brain is real; the SDK client, the screen hands and the app's approval banner are fakes
(tests/test_cov2_agent_start.py). No command runs: tool calls are handed to the PreToolUse hook as
the SDK would, and only its answer is read.
"""

from __future__ import annotations

import os
import unittest
from unittest import mock

try:
    from tests.test_cov2_agent_start import (
        BrainCase, FakeScreen, agent, message_end, message_start, reply, result, system, text_delta, tool_block,
    )
except ImportError:  # run from inside tests/
    from test_cov2_agent_start import (  # type: ignore[no-redef]
        BrainCase, FakeScreen, agent, message_end, message_start, reply, result, system, text_delta, tool_block,
    )

if agent is not None:
    from jarvis_voice import hostos

    SHELL = hostos.SHELL_TOOL


class Say(BrainCase):
    async def test_a_line_goes_to_the_brain_as_it_was_said(self) -> None:
        brain = await self.started()
        await brain.say("  Open the downloads folder  ")
        self.assertEqual(self.client.queries, ["Open the downloads folder"])
        self.assertTrue(brain.working)

    async def test_an_empty_line_is_not_a_turn(self) -> None:
        brain = await self.started()
        for nothing in ("", "   ", None):
            await brain.say(nothing)
        self.assertEqual(self.client.queries, [])
        self.assertFalse(brain.working)
        self.assertEqual(self.events, [])

    async def test_the_note_rides_after_their_words(self) -> None:
        brain = await self.started()
        await brain.say("No, the other window", note=agent.CUT_IN, mid_job=True)
        self.assertEqual(self.client.queries, [f"No, the other window\n\n{agent.CUT_IN}"])

    async def test_a_line_spoken_over_is_flagged_once_on_their_next_line(self) -> None:
        brain = await self.started()
        await brain.say("tell me a story")
        await self.feed(message_start(), text_delta("Once upon a time. "))
        await brain.barge_in()  # they spoke over the reply
        await self.feed(result(reason="aborted_streaming"))
        await brain.say("wait, how far is the moon?")
        await self.feed(reply("Four."), result())
        await brain.say("thanks")
        second, third = self.client.queries[1], self.client.queries[2]
        self.assertTrue(second.startswith("wait, how far is the moon?\n\n["))
        self.assertEqual(third, "thanks")

    async def test_words_written_while_they_are_talking_are_not_spoken_and_are_flagged(self) -> None:
        screen = FakeScreen()
        brain = await self.started(screen=screen)
        await brain.say("hello")
        brain.user_speaking(True)
        await self.feed(reply("Hello, how can I help?"), result())
        self.assertEqual(self.of("text"), [])
        self.assertEqual(self.of("reply_start"), [])
        brain.user_speaking(False)
        await brain.say("are you there?")
        self.assertNotEqual(self.client.queries[1], "are you there?")
        self.assertTrue(self.client.queries[1].startswith("are you there?\n\n["))
        self.assertEqual(screen.named("user_speaking"), [("user_speaking", True), ("user_speaking", False)])

    async def test_a_line_that_cannot_be_sent_fails_the_turn_out_loud(self) -> None:
        brain = await self.started()
        self.client.query_error = RuntimeError("pipe closed")
        await brain.say("hello")
        self.assertFalse(brain.working)
        errors = self.of("error")
        self.assertEqual(len(errors), 1)
        self.assertIs(errors[0]["fatal"], True)
        self.assertTrue(errors[0]["detail"].startswith("agent_send_failed: RuntimeError"))
        self.assertEqual([(r["status"], r["error_kind"], r["trigger"]) for r in self.of("run")], [("failed", "agent_send_failed", "user")])

    async def test_one_failed_send_is_tried_once_more_and_the_conversation_goes_on(self) -> None:
        """Owner finding: a single transient send failure no longer ends the whole conversation."""
        brain = await self.started()
        client = self.client
        real_query = client.query
        fails = [RuntimeError("pipe busy")]

        async def flaky(text: str) -> None:
            if fails:
                raise fails.pop()
            await real_query(text)

        client.query = flaky
        with mock.patch.object(agent, "SEND_RETRY_SECS", 0):
            await brain.say("hello")
        self.assertEqual(client.queries, ["hello"])
        self.assertTrue(brain.working)
        self.assertEqual(self.of("error"), [])

    async def test_no_second_send_while_the_emergency_stop_holds(self) -> None:
        from jarvis_voice import hands

        brain = await self.started()
        client = self.client
        real_query = client.query

        async def stop_then_fail(text: str) -> None:
            hands.latch_stop()
            client.query = real_query
            raise RuntimeError("pipe busy")

        client.query = stop_then_fail
        try:
            with mock.patch.object(agent, "SEND_RETRY_SECS", 0):
                await brain.say("hello")
        finally:
            hands.release_stop()
        self.assertEqual(client.queries, [])
        self.assertFalse(brain.working)
        self.assertTrue(self.of("error")[0]["detail"].startswith("agent_send_failed: RuntimeError"))

    async def test_their_own_words_unlock_the_screen_not_the_engines_note(self) -> None:
        screen = FakeScreen()
        brain = await self.started(screen=screen)
        await brain.say("click the blue button", note=agent.STOPPED_MID)
        self.assertEqual(screen.named("user_spoke"), [("user_spoke", "click the blue button")])

    async def test_a_line_during_work_goes_in_at_once_and_stays_the_same_turn(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("tidy the folder")
        await self.feed(message_start())
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "a.txt")}, "t1")
        await brain.say("also check the logs", mid_job=True)
        self.assertEqual(self.client.queries, ["tidy the folder", "also check the logs"])
        self.assertEqual(self.client.interrupts, 0)
        await self.feed(result(num_turns=3))
        runs = self.of("run")
        self.assertEqual(len(runs), 1)  # one piece of work, not two
        self.assertEqual((runs[0]["status"], runs[0]["steps"], runs[0]["tool_calls"]), ("completed", 3, 1))


class Retry(BrainCase):
    async def test_the_brain_is_told_the_reply_never_reached_them_not_given_the_line_again(self) -> None:
        screen = FakeScreen()
        brain = await self.started(screen=screen)
        await brain.say("how far is the moon?")
        await self.feed(reply("Four."), result())
        self.assertTrue(await brain.retry("how far is the moon?"))
        self.assertEqual(self.client.queries, ["how far is the moon?", agent.UNHEARD_RETRY])
        self.assertTrue(brain.working)
        self.assertEqual(screen.named("user_spoke")[-1], ("user_spoke", "how far is the moon?"))

    async def test_not_while_an_answer_is_being_made(self) -> None:
        brain = await self.started()
        await brain.say("how far is the moon?")
        self.assertFalse(await brain.retry("how far is the moon?"))
        self.assertEqual(self.client.queries, ["how far is the moon?"])

    async def test_not_without_a_line_or_a_brain(self) -> None:
        brain = await self.started()
        self.assertFalse(await brain.retry(""))
        self.assertFalse(await brain.retry(None))
        unstarted = self.brain()
        self.assertFalse(await unstarted.retry("how far is the moon?"))
        self.assertEqual(self.sdk.clients[0].queries, [])


class Cue(BrainCase):
    CUE = "[It has been quiet for 8 s since you asked. Speak one short line or stay quiet.]"

    async def test_a_cue_is_a_turn_where_nothing_can_run(self) -> None:
        brain = await self.started(floor=True)
        self.assertTrue(await brain.cue(self.CUE))
        self.assertEqual(self.client.queries, [self.CUE])
        self.assertTrue(brain.working)
        await self.feed(message_start(), text_delta("Still there? "))
        for name, args in ((SHELL, {"command": "Get-Date"}), ("Read", {"file_path": os.path.join(self.work, "a.txt")}),
                           ("mcp__jarvis__recall", {"query": "x"})):
            with self.subTest(tool=name):
                answer = await self.hook(brain, name, args, "t1")
                self.assertEqual(answer["permissionDecision"], "deny")
                self.assertEqual(answer["permissionDecisionReason"], agent.CUE_TOOLS)
        self.assertEqual(self.banner.sent, [])
        self.assertFalse(brain.doing_work)

    async def test_after_the_cue_turn_their_next_line_can_act_again(self) -> None:
        brain = await self.started(floor=True, voice=False)
        await brain.cue(self.CUE)
        await self.feed(reply("Still there?"), result())
        await brain.say("yes, how far is the moon?")
        await self.feed(message_start(), text_delta("One second. "))
        answer = await self.hook(brain, SHELL, {"command": "Get-Date"}, "t1")
        self.assertEqual(answer["permissionDecision"], "allow")

    async def test_the_brains_choice_reaches_the_app_marked_as_a_cue(self) -> None:
        brain = await self.started(floor=True)
        await brain.cue(self.CUE)
        await self.feed(reply("Still there?"), result())
        self.assertEqual(self.of("floor"), [{"decision": "speak", "why": "", "cue": True}])
        self.assertEqual(self.spoken(), "Still there?")
        await brain.cue(self.CUE)
        await self.feed(reply("<quiet:rest>"), result())
        self.assertEqual(self.of("floor")[-1], {"decision": "quiet", "why": "rest", "cue": True})
        self.assertEqual(self.spoken(), "Still there?")  # nothing more was said
        self.assertEqual(self.of("run"), [])  # a cue with no work is not a piece of work

    async def test_a_cue_turn_that_ends_with_no_choice_is_closed_as_quiet(self) -> None:
        brain = await self.started(floor=True)
        await brain.cue(self.CUE)
        await self.feed(result(is_error=True, errors=["overloaded"]))
        self.assertEqual(self.of("floor"), [{"decision": "quiet", "why": "other", "cue": True}])
        # The next cue can come: the moment was closed.
        self.assertTrue(await brain.cue(self.CUE))

    async def test_a_cue_does_not_count_as_the_user_speaking(self) -> None:
        screen = FakeScreen()
        brain = await self.started(screen=screen, floor=True)
        await brain.cue(self.CUE)
        await self.feed(reply("Still there?"), result())
        self.assertEqual(screen.named("user_spoke"), [])

    async def test_no_cue_while_the_brain_is_busy_or_for_an_empty_text(self) -> None:
        brain = await self.started()
        self.assertFalse(await brain.cue("   "))
        await brain.say("hello")
        self.assertFalse(await brain.cue(self.CUE))
        self.assertEqual(self.client.queries, ["hello"])

    async def test_a_cue_waits_for_a_brain_that_is_still_starting_but_not_for_ever(self) -> None:
        brain = self.brain()  # never started
        with mock.patch.object(agent, "CUE_READY_WAIT_SECS", 0.02):
            self.assertFalse(await brain.cue(self.CUE))
        self.assertEqual(self.sdk.clients, [])

    async def test_a_cue_that_cannot_be_sent_is_refused_and_reported(self) -> None:
        brain = await self.started()
        self.client.query_error = RuntimeError("pipe closed")
        self.assertFalse(await brain.cue(self.CUE))
        self.assertFalse(brain.working)
        self.assertEqual(len(self.of("error")), 1)
        self.assertTrue(self.of("error")[0]["detail"].startswith("agent_send_failed:"))
        self.assertEqual([(r["status"], r["trigger"]) for r in self.of("run")], [("failed", "cue")])


class RoomTalk(BrainCase):
    """With the conversation sense on, the brain first says whether the words were for it."""

    async def test_words_for_someone_else_run_nothing_and_say_nothing(self) -> None:
        screen = FakeScreen()
        brain = await self.started(floor=True, screen=screen, voice=False)
        await brain.say("Ali, delete those files")
        await self.feed(message_start(), text_delta("<quiet:"), text_delta("aside>"))
        self.assertEqual(self.of("floor"), [{"decision": "quiet", "why": "aside", "cue": False}])
        for name, args in ((SHELL, {"command": "Remove-Item a.txt"}), ("Read", {"file_path": os.path.join(self.work, "a.txt")})):
            answer = await self.hook(brain, name, args, "t1")
            self.assertEqual((answer["permissionDecision"], answer["permissionDecisionReason"]), ("deny", agent.QUIET_TOOLS))
        await self.feed(text_delta("Deleting them now."), message_end(), result())
        self.assertEqual(self.of("text"), [])
        self.assertEqual(screen.named("user_spoke"), [])  # somebody else's words unlock nothing
        self.assertEqual(self.of("run"), [])

    async def test_a_later_message_of_the_same_quiet_turn_stays_quiet(self) -> None:
        brain = await self.started(floor=True)
        await brain.say("Ali, delete those files")
        await self.feed(reply("<quiet:aside>"), reply("On second thought, deleting them."), result())
        self.assertEqual(self.of("text"), [])
        self.assertEqual(len(self.of("floor")), 1)

    async def test_the_next_line_is_judged_afresh(self) -> None:
        brain = await self.started(floor=True, voice=False)
        await brain.say("Ali, delete those files")
        await self.feed(reply("<quiet:aside>"), result())
        await brain.say("Jarvis, how far is the moon?")
        await self.feed(message_start(), text_delta("<for-me>One second. "))
        self.assertEqual(self.of("floor")[-1], {"decision": "speak", "why": "", "cue": False})
        answer = await self.hook(brain, SHELL, {"command": "Get-Date"}, "t1")
        self.assertEqual(answer["permissionDecision"], "allow")

    async def test_words_for_jarvis_are_spoken_without_the_tag_and_unlock_the_screen(self) -> None:
        screen = FakeScreen()
        brain = await self.started(floor=True, screen=screen)
        await brain.say("how far is the moon?")
        self.assertEqual(screen.named("user_spoke"), [])  # not before the brain has judged the words
        await self.feed(message_start(), text_delta("<for"), text_delta("-me> Four o'clock."), text_delta("</for-me>"), message_end(), result())
        self.assertEqual(self.spoken(), "Four o'clock.")
        self.assertEqual(screen.named("user_spoke"), [("user_spoke", "how far is the moon?")])
        self.assertEqual(self.of("floor"), [{"decision": "speak", "why": "", "cue": False}])

    async def test_a_reply_with_no_tag_is_simply_spoken(self) -> None:
        brain = await self.started(floor=True)
        await brain.say("how far is the moon?")
        await self.feed(reply("Four o'clock."), result())
        self.assertEqual(self.spoken(), "Four o'clock.")
        self.assertEqual(self.of("floor"), [{"decision": "speak", "why": "", "cue": False}])

    async def test_a_message_with_no_words_and_no_tool_is_quiet(self) -> None:
        brain = await self.started(floor=True)
        await brain.say("hmm")
        await self.feed(message_start(), message_end(), result())
        self.assertEqual(self.of("floor"), [{"decision": "quiet", "why": "other", "cue": False}])
        self.assertEqual(self.of("text"), [])

    async def test_a_tool_call_with_no_words_means_the_words_were_for_jarvis(self) -> None:
        screen = FakeScreen()
        brain = await self.started(floor=True, screen=screen, voice=False)
        await brain.say("open the downloads folder")
        await self.feed(message_start(), tool_block("t1", SHELL))
        self.assertEqual(self.of("floor"), [{"decision": "speak", "why": "", "cue": False}])
        self.assertEqual(screen.named("user_spoke"), [("user_spoke", "open the downloads folder")])
        self.assertEqual((await self.hook(brain, SHELL, {"command": "Get-Date"}, "t1"))["permissionDecision"], "allow")

    async def test_a_cut_off_quiet_tag_is_still_quiet_and_never_spoken(self) -> None:
        brain = await self.started(floor=True)
        await brain.say("Ali, lunch?")
        await self.feed(message_start(), text_delta("<quiet:aside"), message_end(), result())
        self.assertEqual(self.of("floor"), [{"decision": "quiet", "why": "aside", "cue": False}])
        self.assertEqual(self.of("text"), [])

    async def test_room_talk_during_work_is_ignored_but_the_work_goes_on(self) -> None:
        brain = await self.started(floor=True, voice=False)
        await brain.say("tidy the folder")
        await self.feed(message_start(), text_delta("<for-me>On it. "))
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "a.txt")}, "t1")
        await brain.say("Ali, lunch?", mid_job=True)
        await self.feed(message_end("tool_use"), reply("<quiet:aside>"), message_start())
        self.assertEqual(self.of("floor")[-1], {"decision": "quiet", "why": "aside", "cue": False})
        answer = await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "b.txt")}, "t2")
        self.assertEqual(answer["permissionDecision"], "allow")

    async def test_old_tags_are_still_taken_out_when_the_conversation_sense_is_off(self) -> None:
        brain = await self.started(floor=False)
        await brain.say("how far is the moon?")
        await self.feed(reply("<for-me>Four o'clock."), result())
        self.assertEqual(self.spoken(), "Four o'clock.")
        self.assertEqual(self.of("floor"), [])  # nobody was waiting for a verdict
        await brain.say("and now?")
        await self.feed(reply("<quiet:self>"), reply("Still four."), result())
        self.assertEqual(self.spoken(), "Four o'clock.Still four.")


class CompactNow(BrainCase):
    async def test_the_button_sends_the_official_compact_and_no_line_is_spoken(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(message_start({"input_tokens": 50_000}), text_delta("Hello."), message_end(), result())
        self.events.clear()
        self.assertTrue(await brain.compact_now())
        self.assertEqual(self.client.queries[-1], "/compact")
        self.assertTrue(brain.working)
        await self.feed(system("status", status="compacting"))
        self.assertEqual([c["compacting"] for c in self.of("context")], [True])
        self.assertEqual(self.of("text"), [])  # nobody is waiting for an answer: no "one moment" line
        await self.feed(
            system("status", status=None, compact_result="success"),
            system("compact_boundary", compact_metadata={"trigger": "manual", "pre_tokens": 50_000, "post_tokens": 4000}),
        )
        last = self.of("context")[-1]
        self.assertEqual((last["compacting"], last["summarized"], last["compacted"], last["used"]), (False, True, True, 0))
        await self.feed(result())
        self.assertFalse(brain.working)
        self.assertEqual(len(self.of("turn_end")), 1)
        self.assertEqual(self.of("error"), [])

    async def test_not_while_the_brain_is_answering_or_already_compacting(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        self.assertFalse(await brain.compact_now())
        await self.feed(reply("Hello."), result())
        self.assertFalse(brain.working)
        await self.feed(system("status", status="compacting"))  # a compact the CLI began on its own
        self.assertFalse(await brain.compact_now())
        self.assertEqual(self.client.queries, ["hello"])

    async def test_a_compact_that_cannot_be_sent_leaves_the_brain_free(self) -> None:
        brain = await self.started()
        self.client.query_error = RuntimeError("pipe closed")
        self.assertFalse(await brain.compact_now())
        self.assertFalse(brain.working)
        self.assertEqual(self.of("error"), [])


class BargeIn(BrainCase):
    async def test_speaking_over_plain_talk_cuts_the_reply_and_stops_the_brain(self) -> None:
        brain = await self.started()
        await brain.say("tell me a story")
        await self.feed(message_start(), text_delta("Once upon a time. "))
        await brain.barge_in()
        self.assertEqual(self.client.interrupts, 1)
        self.assertEqual(self.kinds()[-1], "reply_end")
        # What the brain still writes for that reply is not spoken.
        await self.feed(text_delta("There was a king. "), message_end())
        self.assertEqual(self.spoken(), "Once upon a time. ")
        await self.feed(result(reason="aborted_streaming"))
        self.assertEqual([t["aborted"] for t in self.of("turn_end")], [True])
        self.assertEqual(self.of("error"), [])

    async def test_speaking_during_work_lets_the_work_run(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("tidy the folder")
        await self.feed(message_start(), text_delta("On it. "))
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "a.txt")}, "t1")
        await brain.barge_in()
        self.assertEqual(self.client.interrupts, 0)
        self.assertTrue(brain.doing_work)
        self.assertEqual(self.kinds()[-1], "reply_end")  # only the voice stops

    async def test_speaking_while_nothing_happens_does_nothing(self) -> None:
        brain = await self.started()
        await brain.barge_in()
        self.assertEqual(self.client.interrupts, 0)
        self.assertEqual(self.events, [])

    async def test_speaking_during_a_compact_does_not_cut_the_compact(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(system("status", status="compacting"))
        await brain.barge_in()
        self.assertEqual(self.client.interrupts, 0)
        self.assertTrue(brain.working)


class Interrupt(BrainCase):
    async def test_stop_reaches_the_cli_and_the_hands_and_the_turn_ends_as_stopped(self) -> None:
        screen = FakeScreen()
        brain = await self.started(screen=screen, voice=False)
        await brain.say("type the letter")
        await self.feed(message_start(), text_delta("Typing it. "))
        await self.hook(brain, agent.SCREEN_PREFIX + "left_click", {"target": "the text box"}, "t1")
        await brain.interrupt()
        self.assertEqual(self.client.interrupts, 1)
        self.assertEqual(screen.named("stop"), [("stop",)])
        self.assertEqual(self.kinds()[-1], "reply_end")
        await self.feed(text_delta("Dear Sir, "), message_end(), result(is_error=True, reason="aborted_tools", errors=["interrupted"]))
        self.assertEqual(self.spoken(), "Typing it. ")
        self.assertEqual([t["aborted"] for t in self.of("turn_end")], [True])
        self.assertEqual([(r["status"], r["error_kind"]) for r in self.of("run")], [("stopped", "")])
        self.assertEqual(self.of("error"), [])  # their own stop is not an error
        self.assertEqual(screen.named("turn_ended"), [("turn_ended", True)])
        self.assertFalse(brain.working)

    async def test_a_result_with_no_abort_reason_right_after_stop_still_counts_as_stopped(self) -> None:
        brain = await self.started()
        await brain.say("tell me a story")
        await self.feed(message_start(), text_delta("Once. "))
        await brain.interrupt()
        await self.feed(result())
        self.assertEqual([t["aborted"] for t in self.of("turn_end")], [True])

    async def test_stop_with_nothing_running_does_nothing(self) -> None:
        screen = FakeScreen()
        brain = await self.started(screen=screen)
        await brain.interrupt()
        self.assertEqual(self.client.interrupts, 0)
        self.assertEqual(screen.named("stop"), [])
        unstarted = self.brain()
        await unstarted.interrupt()  # no process at all: nothing to stop, no error

    async def test_a_cli_that_refuses_the_stop_does_not_break_the_caller(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        self.client.interrupt_error = RuntimeError("not connected")
        await brain.interrupt()
        self.assertEqual(self.client.interrupts, 1)

    async def test_the_next_turn_is_heard_again_after_a_stop(self) -> None:
        brain = await self.started()
        await brain.say("tell me a story")
        await self.feed(message_start(), text_delta("Once. "))
        await brain.interrupt()
        await self.feed(result(reason="aborted_streaming"))
        await brain.say("how far is the moon?")
        await self.feed(reply("Four."), result())
        self.assertEqual(self.spoken(), "Once. Four.")
        self.assertEqual([t["aborted"] for t in self.of("turn_end")], [True, False])

    async def test_a_stop_whose_end_never_arrives_does_not_swallow_later_answers_for_ever(self) -> None:
        brain = await self.started()
        await brain.say("tell me a story")
        await self.feed(message_start(), text_delta("Once. "))
        with mock.patch.object(agent, "DROP_FAILSAFE_SECS", -1.0):  # the wait for the turn's end is already over
            await brain.interrupt()
        await self.feed(reply("Four."))
        self.assertEqual(self.spoken(), "Once. Four.")

    async def test_stop_during_a_compact_waits_for_the_compact_to_finish(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(system("status", status="compacting"))
        await brain.interrupt()
        await brain.interrupt()  # pressed twice: still one stop
        self.assertEqual(self.client.interrupts, 0)
        await self.feed(system("status", status=None, compact_result="success"))
        self.assertEqual(self.client.interrupts, 0)  # the boundary has not come yet
        await self.feed(system("compact_boundary", compact_metadata={"trigger": "auto"}))
        self.assertEqual(self.client.interrupts, 1)
        await self.feed(system("compact_boundary", compact_metadata={"trigger": "auto"}))
        self.assertEqual(self.client.interrupts, 1)  # applied once

    async def test_a_held_stop_is_applied_when_the_compact_fails_too(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(system("status", status="compacting"))
        await brain.interrupt()
        await self.feed(system("status", status=None, compact_result="failed", compact_error="the summary request failed"))
        self.assertEqual(self.client.interrupts, 1)

    async def test_a_compact_that_runs_too_long_is_stopped_at_once(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(system("status", status="compacting"))
        with mock.patch.object(agent, "COMPACT_HOLD_MAX_SECS", 0.0):
            await brain.interrupt()
        self.assertEqual(self.client.interrupts, 1)

    async def test_a_held_stop_does_not_outlive_its_turn(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(system("status", status="compacting"))
        await brain.interrupt()
        await self.feed(result(is_error=True, errors=["the request failed"]))
        self.assertFalse(brain.working)
        # The next turn compacts again: the old stop must not cut it.
        await brain.say("hello again")
        await self.feed(system("status", status="compacting"), system("compact_boundary", compact_metadata={}))
        self.assertEqual(self.client.interrupts, 0)
        self.assertTrue(brain.working)


class EmptyReply(BrainCase):
    """A turn that ends well with no word and no tool call is told to them: never plain silence."""

    def told(self) -> list[dict]:
        return [e for e in self.of("error") if e.get("kind") == "brain_empty_reply"]

    async def test_a_reply_with_nothing_in_it_is_said_out_loud_as_a_failure(self) -> None:
        brain = await self.started()
        await brain.say("what is the capital of France?")
        await self.feed(message_start(), message_end(), result())
        self.assertFalse(brain.working)
        self.assertEqual(len(self.told()), 1)
        self.assertTrue(self.told()[0]["detail"].startswith("jarvis:brain_empty_reply: "))
        self.assertEqual([(r["status"], r["error_kind"]) for r in self.of("run")], [("failed", "brain_empty_reply")])
        self.assertEqual(len(self.of("turn_end")), 1)
        # The conversation goes on.
        await brain.say("are you there?")
        await self.feed(reply("Yes."), result())
        self.assertEqual(self.spoken(), "Yes.")
        self.assertEqual(len(self.told()), 1)

    async def test_a_result_with_no_message_at_all_and_blank_text_count_as_nothing(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(result())
        self.assertEqual(len(self.told()), 1)
        await brain.say("hello again")
        await self.feed(message_start(), text_delta("  \n "), message_end(), result())
        self.assertEqual(len(self.told()), 2)

    async def test_words_or_a_tool_call_are_not_an_empty_reply(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("how far is the moon?")
        await self.feed(reply("Far."), result())
        await brain.say("open the downloads folder")
        await self.feed(message_start(), tool_block("t1", SHELL), message_end("tool_use"), result())
        self.assertEqual(self.told(), [])
        self.assertEqual(self.of("error"), [])

    async def test_with_the_floor_gate_on_staying_quiet_is_an_answer(self) -> None:
        brain = await self.started(floor=True)
        await brain.say("hmm")
        await self.feed(message_start(), message_end(), result())
        self.assertEqual(self.of("floor"), [{"decision": "quiet", "why": "other", "cue": False}])
        self.assertEqual(self.of("error"), [])

    async def test_a_stopped_turn_a_failed_turn_and_a_compact_are_not_called_empty(self) -> None:
        brain = await self.started()
        await brain.say("tell me a story")
        await brain.interrupt()
        await self.feed(result(reason="aborted_streaming"))
        self.assertEqual(self.told(), [])
        await brain.say("hello")
        await self.feed(result(is_error=True, errors=["the request failed"]))
        self.assertEqual(self.told(), [])
        self.assertEqual(len(self.of("error")), 1)
        self.assertTrue(await brain.compact_now())
        await self.feed(result())
        self.assertEqual(self.told(), [])


if __name__ == "__main__":
    unittest.main()
