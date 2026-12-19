"""People: the wires between the engine and the app (docs/MULTI_USER_IDENTITY_PLAN.md, decisions D1-D5).

What is tested here, with fakes at the edges (no model, no microphone, no app):
  - the question before a tool call carries origin, stretches and who, per turn (voice-06, CORE-24, voice-08);
  - the refusal sentence follows the answer's reason, and never shows `who`;
  - a gate that breaks while enforcing refuses, and an enforcing gate binds whatever one answer says (voice-15);
  - a schedule keeps the `who` of the answer that allowed it, and fires as that person (D5);
  - typed lines in a voice conversation are typed; spoken lines carry speaker.take_turn();
  - a line that joins running work never hands that work to the newer line's person (review: mid-job mixes);
  - typed lines are kept apart from spoken ones only while People is on (People off: joined as before);
  - quick commands tell the app where their line came from, and close that note once the page answered (voice-14);
  - a fired schedule's maker is found from the fire notice's text or the fired message when no prompt field comes;
  - the engine starts in the stage the app gives (JARVIS_IDENTITY_GATE) and reports the stage it holds (voice-07, voice-17);
  - no command reads /proc/<pid>/environ or calls the engine's own port (voice-13).

Run (from jarvis-voice/):  python -m unittest tests.test_identity_wiring -v
"""

from __future__ import annotations

import asyncio
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from jarvis_voice import agent_gate, safety, schedules
from jarvis_voice.agent_gate import ToolGateMixin


class Answer(SimpleNamespace):
    """The gate's answer, in the shape agent_gate reads it (effect, enforce, action, asked, reason, who)."""


def answer(effect: str = "allow", enforce: bool = True, *, reason: str = "", who: str = "", action: str = "delete_files", asked: bool = True) -> Answer:
    return Answer(effect=effect, enforce=enforce, action=action, asked=asked, reason=reason, who=who)


class FakeGate:
    """identity_gate.GATE as the new interface has it: check() takes origin, stretches and who."""

    def __init__(self, reply: Answer | Exception, *, enforcing: bool = False) -> None:
        self.reply = reply
        self.enforcing = enforcing
        self.asked: list[dict] = []

    async def check(self, name, args, *, channel, origin="typed", stretches=None, who="", memory_dir=None, cwd=None):
        self.asked.append({"name": name, "channel": channel, "origin": origin, "stretches": stretches, "who": who})
        self.folders = (memory_dir, cwd)
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply


class Brain(ToolGateMixin):
    """Just enough of AgentBrain for the gate's identity part."""

    def __init__(self, voice: bool = True) -> None:
        self._config = SimpleNamespace(voice=voice, memory_dir="", cwd=".")


def refusal(brain: Brain, gate: FakeGate, name: str = "PowerShell", args: dict | None = None, approved: bool = False) -> str:
    from jarvis_voice import approval, identity_gate

    async def ask(summary, cid="", taint=""):
        return approved

    async def run() -> str:
        with mock.patch.object(identity_gate, "GATE", gate), mock.patch.object(approval.APPROVALS, "ask", ask):
            return await brain._identity_refusal(name, args if args is not None else {"command": "Remove-Item x.txt"})

    return asyncio.run(run())


class QuestionTests(unittest.TestCase):
    def test_a_spoken_line_is_asked_with_its_stretches(self) -> None:
        brain, gate = Brain(), FakeGate(answer("allow"))
        brain.identity_line("spoken", (7, 9))
        brain._identity_line_begins(False)
        refusal(brain, gate)
        self.assertEqual(gate.asked[0], {"name": "PowerShell", "channel": "voice", "origin": "spoken", "stretches": [7, 9], "who": ""})

    def test_the_brains_folders_go_with_the_question(self) -> None:
        brain, gate = Brain(), FakeGate(answer("allow"))
        brain._config.memory_dir, brain._config.cwd = "C:/mem", "C:/home"
        refusal(brain, gate)
        self.assertEqual(gate.folders, ("C:/mem", "C:/home"))

    def test_text_typed_during_a_voice_conversation_is_typed_with_no_stretches(self) -> None:
        brain, gate = Brain(voice=True), FakeGate(answer("allow"))
        brain.identity_line("typed", (3, 4))  # stretches never travel with a typed line
        brain._identity_line_begins(False)
        refusal(brain, gate)
        self.assertEqual((gate.asked[0]["channel"], gate.asked[0]["origin"], gate.asked[0]["stretches"]), ("voice", "typed", None))

    def test_the_work_desk_is_typed(self) -> None:
        brain, gate = Brain(voice=False), FakeGate(answer("allow"))
        brain._identity_line_begins(False)
        refusal(brain, gate)
        self.assertEqual((gate.asked[0]["channel"], gate.asked[0]["origin"]), ("typed", "typed"))

    def test_a_voice_line_with_nothing_heard_has_no_stretches(self) -> None:
        brain, gate = Brain(), FakeGate(answer("allow"))
        brain._identity_line_begins(False)  # nobody said where the line came from
        refusal(brain, gate)
        self.assertEqual((gate.asked[0]["origin"], gate.asked[0]["stretches"]), ("spoken", None))

    def test_a_line_that_joins_running_work_widens_the_stretches(self) -> None:
        brain, gate = Brain(), FakeGate(answer("allow"))
        brain.identity_line("spoken", (4, 5))
        brain._identity_line_begins(False)
        brain.identity_line("spoken", (8, 8))
        brain._identity_line_begins(True)
        refusal(brain, gate)
        self.assertEqual(gate.asked[0]["stretches"], [4, 8])
        brain.identity_line("spoken", (10, 10))
        brain._identity_line_begins(False)  # a new turn starts afresh
        refusal(brain, gate)
        self.assertEqual(gate.asked[1]["stretches"], [10, 10])

    def mid_job(self, first: tuple, second: tuple, *, voice: bool = True, scheduled_who: str | None = None) -> dict:
        """One line starts a job, a second joins it mid-job: how the job's next tool call is asked."""
        brain, gate = Brain(voice=voice), FakeGate(answer("allow"))
        if scheduled_who is not None:
            brain._ident_turn = ("scheduled", None, scheduled_who)  # as _identity_self_started leaves it
        else:
            brain.identity_line(*first)
            brain._identity_line_begins(False)
        brain.identity_line(*second)
        brain._identity_line_begins(True)
        refusal(brain, gate)
        return {k: gate.asked[0][k] for k in ("origin", "stretches", "who")}

    def test_a_typed_line_joining_a_spoken_job_does_not_hand_it_to_the_person_at_the_screen(self) -> None:
        # Review (A): a guest speaks a job, the proven Owner types mid-job; the job's next call was asked as typed.
        self.assertEqual(self.mid_job(("spoken", (3, 4)), ("typed", None)), {"origin": "spoken", "stretches": None, "who": ""})

    def test_a_spoken_line_joining_a_typed_job_does_not_hand_it_to_the_speaker(self) -> None:
        # Review (B): a guest types a job, the Owner speaks mid-job; the job was asked as the Owner's stretches.
        self.assertEqual(self.mid_job(("typed", None), ("spoken", (9, 9))), {"origin": "spoken", "stretches": None, "who": ""})

    def test_a_spoken_line_joining_a_scheduled_job_does_not_give_it_the_speakers_rights(self) -> None:
        # Review (C): a scheduled job for nobody; someone speaks mid-job.
        self.assertEqual(self.mid_job((), ("spoken", (5, 6)), scheduled_who=""), {"origin": "spoken", "stretches": None, "who": ""})
        # And the maker's `who` of a scheduled job does not travel to the new line's request either.
        self.assertEqual(self.mid_job((), ("typed", None), scheduled_who="p_owner"), {"origin": "spoken", "stretches": None, "who": ""})

    def test_typed_lines_joining_a_typed_job_stay_typed(self) -> None:
        self.assertEqual(self.mid_job(("typed", None), ("typed", None), voice=False), {"origin": "typed", "stretches": None, "who": ""})

    def test_a_spoken_line_with_nothing_heard_joining_a_spoken_job_keeps_no_stretches(self) -> None:
        self.assertEqual(self.mid_job(("spoken", (3, 4)), ("spoken", None)), {"origin": "spoken", "stretches": None, "who": ""})

    def test_bad_stretches_are_dropped(self) -> None:
        brain, gate = Brain(), FakeGate(answer("allow"))
        for bad in ((5, 2), (-1, 3), (True, 2), ("1", "2"), (1, 2, 3), None):
            brain.identity_line("spoken", bad)
            brain._identity_line_begins(False)
            refusal(brain, gate)
            self.assertIsNone(gate.asked[-1]["stretches"], bad)

    def test_an_older_gate_that_takes_channel_only_still_works(self) -> None:
        from jarvis_voice import identity_gate

        seen = []

        async def check(name, args, *, channel):
            seen.append(channel)
            return answer("allow")

        brain = Brain()
        with mock.patch.object(identity_gate.GATE, "check", check):
            self.assertEqual(asyncio.run(brain._identity_refusal("Read", {})), "")
        self.assertEqual(seen, ["voice"])


class ScheduledTests(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        patch = mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": self.dir.name})
        patch.start()
        self.addCleanup(patch.stop)

    def test_a_schedule_keeps_the_who_of_the_answer_that_allowed_it_and_fires_as_that_person(self) -> None:
        brain = Brain()
        brain.identity_line("spoken", (1, 2))
        brain._identity_line_begins(False)
        args = {"cron": "0 9 * * *", "prompt": "Read me the news headlines and open my calendar", "recurring": True}
        self.assertEqual(refusal(brain, FakeGate(answer("allow", who="p_mitu")), schedules.CREATE_TOOL, args), "")
        self.assertEqual(schedules.who_for(args["prompt"], args["cron"]), "p_mitu")

        # Next morning the harness fires it while someone else was the last voice heard.
        later = Brain()
        later.identity_line("spoken", (40, 41))
        later._identity_line_begins(False)
        later._identity_fired({"prompt": args["prompt"], "cron": args["cron"], "taskId": "t1"})
        later._identity_self_started(False)
        gate = FakeGate(answer("allow"))
        refusal(later, gate)
        self.assertEqual({k: gate.asked[0][k] for k in ("origin", "stretches", "who")}, {"origin": "scheduled", "stretches": None, "who": "p_mitu"})

    def test_a_self_started_turn_with_no_known_schedule_is_nobodys(self) -> None:
        brain = Brain()
        brain.identity_line("spoken", (1, 1))
        brain._identity_line_begins(False)
        brain._identity_self_started(False)
        gate = FakeGate(answer("allow"))
        refusal(brain, gate)
        self.assertEqual((gate.asked[0]["origin"], gate.asked[0]["who"]), ("scheduled", ""))

    def test_a_finished_background_job_keeps_the_turn_it_belongs_to(self) -> None:
        brain = Brain()
        brain.identity_line("spoken", (5, 6))
        brain._identity_line_begins(False)
        brain._identity_self_started(True)  # notice_due: a background command finished
        gate = FakeGate(answer("allow"))
        refusal(brain, gate)
        self.assertEqual((gate.asked[0]["origin"], gate.asked[0]["stretches"]), ("spoken", [5, 6]))

    def test_nothing_is_kept_while_people_is_off_or_for_a_refused_schedule(self) -> None:
        args = {"cron": "0 9 * * *", "prompt": "water the plants"}
        refusal(Brain(), FakeGate(answer("allow", asked=False, who="p1")), schedules.CREATE_TOOL, args)
        refusal(Brain(), FakeGate(answer("deny", who="p2", reason="role_denies")), schedules.CREATE_TOOL, args)
        self.assertFalse(os.path.exists(schedules.who_path()))

    def test_two_entries_that_disagree_name_nobody_and_old_ones_expire(self) -> None:
        schedules.keep_who("same prompt", "0 9 * * *", "p1", now=1000.0)
        self.assertEqual(schedules.who_for("same prompt", "0 9 * * *", now=1001.0), "p1")
        self.assertEqual(schedules.who_for("same prompt", "0 10 * * *", now=1001.0), "", "another cron is another schedule")
        self.assertEqual(schedules.who_for("same prompt", "", now=1001.0), "p1", "the cron may be unknown")
        schedules.keep_who("same prompt", "0 9 * * *", "p2", now=1002.0)
        self.assertEqual(schedules.who_for("same prompt", "0 9 * * *", now=1003.0), "")
        self.assertEqual(schedules.who_for("same prompt", "0 9 * * *", now=1000.0 + schedules.WHO_KEEP_SECS + 5), "")

    def test_a_fired_prompt_cut_by_the_harness_still_matches(self) -> None:
        prompt = "Remind me " + "about the long report " * 20
        schedules.keep_who(prompt, "", "p9")
        self.assertEqual(schedules.who_for(prompt[:199] + "…"), "p9")

    def fired_turn(self, brain: Brain) -> dict:
        brain._identity_self_started(False)
        gate = FakeGate(answer("allow"))
        refusal(brain, gate)
        return {k: gate.asked[0][k] for k in ("origin", "who")}

    def test_a_fire_notice_with_only_its_text_still_names_the_maker(self) -> None:
        # Review: the SDK's declared shape of `scheduled_task_fire` is {content, uuid, session_id}, no prompt.
        schedules.keep_who("Read me the news headlines", "0 9 * * *", "p_mitu")
        brain = Brain()
        brain._identity_fired({"content": "Running scheduled task (0 9 * * *): Read me the news headlines", "uuid": "u1"})
        self.assertEqual(self.fired_turn(brain), {"origin": "scheduled", "who": "p_mitu"})

    def test_the_longest_matching_prompt_wins_and_two_owners_name_nobody(self) -> None:
        schedules.keep_who("check mail", "", "p1")
        schedules.keep_who("check mail and calendar", "", "p2")
        self.assertEqual(schedules.who_in("Scheduled: check mail and calendar"), "p2")
        self.assertEqual(schedules.who_in("Scheduled: check mail"), "p1")
        self.assertEqual(schedules.who_in("Scheduled: water the plants"), "")
        schedules.keep_who("check mail and calendar", "", "p3")
        self.assertEqual(schedules.who_in("Scheduled: check mail and calendar"), "")
        schedules.keep_who("go", "", "p4")
        self.assertEqual(schedules.who_in("good morning, go and check"), "", "a very short prompt must match whole")
        self.assertEqual(schedules.who_in("go"), "p4")

    def test_the_fired_user_message_names_the_maker_when_seen_before_its_turn(self) -> None:
        schedules.keep_who("Open my calendar for today", "", "p_owner")
        origin = {"kind": "task-notification", "subkind": "scheduled-trigger"}
        brain = Brain()
        brain._identity_fired_message(origin, [SimpleNamespace(text="Open my calendar for today")])
        self.assertEqual(self.fired_turn(brain), {"origin": "scheduled", "who": "p_owner"})

    def test_a_fired_user_message_seen_after_its_turn_began_or_of_another_kind_is_ignored(self) -> None:
        schedules.keep_who("Open my calendar for today", "", "p_owner")
        brain = Brain()
        brain._working = True  # its turn already began: it must not carry over to a later turn
        brain._identity_fired_message({"kind": "task-notification", "subkind": "scheduled-trigger"}, "Open my calendar for today")
        self.assertIsNone(getattr(brain, "_ident_fired", None))
        brain._working = False
        for origin in ({"kind": "human"}, {"kind": "task-notification"}, {"kind": "peer", "subkind": "scheduled-trigger"}, None, "x"):
            brain._identity_fired_message(origin, "Open my calendar for today")
            self.assertIsNone(getattr(brain, "_ident_fired", None), origin)

    def test_the_fire_notices_owner_is_not_replaced_by_the_fired_message(self) -> None:
        schedules.keep_who("water the plants", "0 8 * * *", "p1")
        schedules.keep_who("water the plants now", "", "p2")
        brain = Brain()
        brain._identity_fired({"prompt": "water the plants", "cron": "0 8 * * *"})
        brain._identity_fired_message({"kind": "task-notification", "subkind": "scheduled-trigger"}, "water the plants now")
        self.assertEqual(self.fired_turn(brain)["who"], "p1")


class RefusalTests(unittest.TestCase):
    def test_the_sentence_follows_the_reason_and_never_shows_who(self) -> None:
        cases = {
            "speaker_unclear": "could not tell who asked",
            "ambiguous_identity": "not sure which person",
            "profile_disabled": "switched off in Settings, People",
            "store_fault": "could not check who is asking",
            "not_recognized": "not open to a guest",
            "role_denies": "not allowed to do this (delete files)",
            "unknown_action": "not allowed to do this (delete files)",
        }
        for reason, words in cases.items():
            text = refusal(Brain(), FakeGate(answer("deny", reason=reason, who="p_secret_42")))
            self.assertIn(words, text, reason)
            self.assertNotIn("p_secret_42", text, reason)
            self.assertTrue(text.startswith("REFUSED"), reason)

    def test_prove_asks_for_a_proof(self) -> None:
        text = refusal(Brain(), FakeGate(answer("prove", reason="proof_needed", who="p1")))
        self.assertIn("prove who they are", text)
        self.assertNotIn("p1", text)

    def test_a_gate_that_breaks_refuses_only_while_enforcing(self) -> None:
        self.assertEqual(refusal(Brain(), FakeGate(RuntimeError("x"), enforcing=False)), "")
        self.assertIn("could not check who is asking", refusal(Brain(), FakeGate(RuntimeError("x"), enforcing=True)))

    def test_an_enforcing_gate_binds_whatever_one_answer_says(self) -> None:
        # The reply says "log" (or nothing), but the gate was switched to enforce: the refusal holds.
        self.assertTrue(refusal(Brain(), FakeGate(answer("deny", enforce=False), enforcing=True)).startswith("REFUSED"))
        self.assertEqual(refusal(Brain(), FakeGate(answer("deny", enforce=False), enforcing=False)), "")

    def test_people_off_asks_nothing_and_refuses_nothing(self) -> None:
        self.assertEqual(refusal(Brain(), FakeGate(answer("deny", asked=False), enforcing=False)), "")


class EngineDoorTests(unittest.TestCase):
    def setUp(self) -> None:
        self.addCleanup(safety.set_engine_port, 0)

    def verdict(self, command: str, tool: str = "Bash") -> str:
        return safety.review_tool(tool, {"command": command}).action

    def test_no_command_reads_a_process_start_environment(self) -> None:
        for command in (
            "cat /proc/1234/environ", "xargs -0 -n1 < /proc/self/environ", "strings /proc/*/env*",
            "cd /proc/77; cat environ", "cat /proc/1/*", "tr '\\0' '\\n' < /proc/$(pgrep -f server.py)/environ",
        ):
            self.assertEqual(self.verdict(command), "deny", command)
        self.assertEqual(safety.review_tool("Read", {"file_path": "/proc/1/environ"}).action, "deny")
        for command in ("cat /proc/cpuinfo", "ls /proc", "Get-ChildItem env:PATH"):
            self.assertNotEqual(self.verdict(command, "PowerShell" if command.startswith("Get") else "Bash"), "deny", command)

    def test_no_command_calls_the_engines_own_port_or_its_control_routes(self) -> None:
        safety.set_engine_port(52341)
        for command, tool in (
            ("curl -X POST http://127.0.0.1:52341/beta/x -d '{}'", "Bash"),
            ("Invoke-RestMethod -Method Post http://localhost:52341/health", "PowerShell"),
            ("curl http://127.1:52341/", "Bash"),
            ("curl http://[::1]:52341/", "Bash"),
            ("$p = 9; Invoke-RestMethod \"http://127.0.0.1:$p/beta/identity\"", "PowerShell"),
            ("curl -s http://127.0.0.1:1/beta/approve", "Bash"),
        ):
            self.assertEqual(self.verdict(command, tool), "deny", command)
        for command in ("curl http://127.0.0.1:8080/", "echo 10:52341", "Get-Date"):
            self.assertNotEqual(self.verdict(command, "PowerShell" if command.startswith("Get") else "Bash"), "deny", command)

    def test_an_ipv4_mapped_loopback_address_is_the_engine_too_and_a_lookalike_route_elsewhere_is_not(self) -> None:
        # Review: `[::ffff:127.0.0.1]` got past the rule; `/beta/speaker-notes` on another site was refused.
        # The rule stays best-effort (it reads command text); the barrier is the token.
        safety.set_engine_port(52341)
        for command in ("curl http://[::ffff:127.0.0.1]:52341/", "curl http://[::ffff:7f00:1]:52341/health"):
            self.assertEqual(self.verdict(command), "deny", command)
        self.assertNotEqual(self.verdict("curl https://example.com/beta/speaker-notes"), "deny")
        self.assertEqual(self.verdict("curl -s http://127.0.0.1:1/beta/speaker/embed"), "deny")


try:
    from tests.test_cov2_agent_service import ServiceCase, agent_service  # noqa: F401  (same harness and skip)
    from tests.test_cov2_agent_service import FakeBrain as _ServiceFakeBrain
    from tests import test_cov2_agent_service as _service_tests
except Exception:  # noqa: BLE001 — pipecat missing: the service cases are skipped
    ServiceCase = None  # type: ignore[assignment,misc]

if ServiceCase is not None and agent_service is not None:
    from pipecat.processors.frameworks.rtvi import RTVISendTextFrame

    class LineBrain(_ServiceFakeBrain):
        def identity_line(self, origin, stretches=None) -> None:
            self.calls.append(("identity_line", origin, stretches))

    class Bridge:
        def __init__(self, answers: dict | None = None) -> None:
            self.answers = answers or {}
            self.calls: list = []

        async def call(self, name, args):
            self.calls.append((name, dict(args)))
            return self.answers.get(args.get("line", ""), {"ok": False, "text": "NOT_QUICK"})

        def close(self) -> None:
            pass

    class ServiceLineTests(ServiceCase):
        async def make(self, **kw) -> None:  # type: ignore[override]
            with mock.patch.object(_service_tests, "FakeBrain", LineBrain):
                await super().make(**kw)

        def turns(self) -> list:
            return [c for c in self.brain.calls if c[0] == "identity_line"]

        async def test_a_spoken_line_carries_the_stretches_of_speech_behind_it(self) -> None:
            from jarvis_voice import speaker

            await self.make()
            turns = iter([(3, 5), (6, 6)])
            with mock.patch.object(speaker, "take_turn", lambda: next(turns)):
                await self.hear("open the report")
                await self.spin()
            self.assertEqual(self.turns(), [("identity_line", "spoken", (3, 5))])
            self.assertEqual(self.brain.said, ["open the report"])

        async def test_text_typed_in_the_chat_box_is_typed_and_takes_no_stretches(self) -> None:
            from jarvis_voice import speaker

            await self.make()
            taken = []
            with mock.patch.object(speaker, "take_turn", lambda: taken.append(1) or (1, 2)):
                await self.frame(RTVISendTextFrame(msg_id="m1", text="delete the downloads folder"))
                await self.hear("delete the downloads folder")
                await self.spin()
            self.assertEqual(self.turns(), [("identity_line", "typed", None)])
            self.assertEqual(taken, [], "the spoken stretches stay for the next spoken line")

        async def test_a_typed_line_is_never_joined_to_a_spoken_one_while_people_is_on(self) -> None:
            from jarvis_voice import identity_gate, speaker

            await self.make()
            with mock.patch.object(speaker, "take_turn", lambda: (8, 8)), mock.patch.object(identity_gate.GATE, "_on", True):
                await self.frame(RTVISendTextFrame(msg_id="m1", text="typed words"))
                self.context.add_message({"role": "user", "content": "spoken words"})
                await self.hear("typed words")
                await self.spin()
            self.assertEqual(sorted(self.brain.said), ["spoken words", "typed words"])
            self.assertEqual(sorted(t[1] for t in self.turns()), ["spoken", "typed"])

        async def test_people_off_joins_a_typed_line_to_a_spoken_one_as_before(self) -> None:
            from jarvis_voice import identity_gate, speaker

            await self.make()
            with mock.patch.object(speaker, "take_turn", lambda: (8, 8)), mock.patch.object(identity_gate.GATE, "_on", False):
                await self.frame(RTVISendTextFrame(msg_id="m1", text="typed words"))
                self.context.add_message({"role": "user", "content": "spoken words"})
                await self.hear("typed words")
                await self.spin()
            self.assertEqual(self.brain.said, ["spoken words typed words"])

        async def test_quick_commands_open_and_close_their_note_and_the_page_call_keeps_its_shape(self) -> None:
            from jarvis_voice import identity_gate, speaker

            bridge = Bridge({"volume up": {"ok": True, "text": "Volume up."}})
            await self.make(bridge=bridge)
            emitted = []
            with mock.patch.object(agent_service.host, "emit", lambda event, **f: emitted.append((event, f))), \
                    mock.patch.object(speaker, "take_turn", lambda: (11, 12)):
                with mock.patch.object(identity_gate.GATE, "_on", True):
                    await self.hear("volume up")
                    await self.spin()
            notes = [f for e, f in emitted if e == "identity_quick"]
            self.assertEqual(len(notes), 2)
            opened, closed = notes
            self.assertEqual({k: opened[k] for k in ("origin", "stretches")}, {"origin": "spoken", "stretches": [11, 12]})
            self.assertEqual(closed, {"done": True, "call": opened["call"]}, "closed once the page answered")
            self.assertTrue(opened["call"])
            self.assertEqual(bridge.calls[-1], ("quick_command", {"line": "volume up"}), "the page's call keeps its shape")
            self.assertEqual(self.brain.said, [], "done without the brain")

        async def test_a_line_that_is_no_quick_command_closes_its_note_too(self) -> None:
            # Review: a spoken line that was not a quick command left its note open in main for 6 s,
            # and a command typed into the chat box then was judged as that speaker's.
            from jarvis_voice import identity_gate, speaker

            bridge = Bridge()  # every line: NOT_QUICK
            await self.make(bridge=bridge)
            emitted = []
            with mock.patch.object(agent_service.host, "emit", lambda event, **f: emitted.append((event, f))), \
                    mock.patch.object(speaker, "take_turn", lambda: (4, 5)), mock.patch.object(identity_gate.GATE, "_on", True):
                await self.hear("what time")
                await self.spin()
            notes = [f for e, f in emitted if e == "identity_quick"]
            self.assertEqual([n.get("done", False) for n in notes], [False, True])
            self.assertEqual(notes[1]["call"], notes[0]["call"])
            self.assertEqual(self.brain.said, ["what time"])

        async def test_the_note_is_sent_even_before_the_engine_took_the_peoples_stage(self) -> None:
            # Review: People just switched on in the app, the engine's gate not yet confirmed: the app
            # still needs the note (it alone knows whether People is on); the page call is unchanged.
            from jarvis_voice import identity_gate, speaker

            bridge = Bridge({"mute": {"ok": True, "text": "Muted."}})
            await self.make(bridge=bridge)
            emitted = []
            with mock.patch.object(agent_service.host, "emit", lambda event, **f: emitted.append((event, f))), \
                    mock.patch.object(speaker, "take_turn", lambda: (2, 2)), mock.patch.object(identity_gate.GATE, "_on", False):
                await self.hear("mute")
                await self.spin()
            notes = [f for e, f in emitted if e == "identity_quick"]
            self.assertEqual(notes[0]["stretches"], [2, 2])
            self.assertEqual(notes[1].get("done"), True)
            self.assertEqual(bridge.calls[-1], ("quick_command", {"line": "mute"}))


class ServerStageTests(unittest.TestCase):
    """server.py: the start stage from the app, and the stage the gate holds (no HTTP needed)."""

    @classmethod
    def setUpClass(cls) -> None:
        try:
            from tests.test_cov2_server import _import_server

            cls.server = _import_server()
        except Exception as error:  # noqa: BLE001
            raise unittest.SkipTest(f"server.py could not be imported: {type(error).__name__}: {error}")
        if cls.server is None:
            raise unittest.SkipTest("server.py could not be imported")

    def test_the_start_stage_is_off_only_when_the_app_says_so(self) -> None:
        stage = self.server.identity_start_stage
        self.assertEqual([stage(v) for v in ("", "off", " OFF ", "log", "enforce", "Enforce", "garbage")], ["off", "off", "off", "log", "enforce", "enforce", "off"])

    def test_the_engine_starts_in_that_stage(self) -> None:
        from jarvis_voice import identity_gate

        class OlderGate:  # a gate that does not read the variable itself
            def __init__(self) -> None:
                self.on = False
                self._enforce = False

            def set_enabled(self, on: bool, mode: str = "log") -> bool:
                self.on, self._enforce = bool(on), bool(on) and mode == "enforce"
                return self.on

        gate = OlderGate()
        with mock.patch.object(identity_gate, "GATE", gate), mock.patch.dict(os.environ, {"JARVIS_IDENTITY_GATE": "enforce"}):
            self.server._apply_identity_start_stage()
            self.assertEqual(self.server._identity_stage(gate), {"enabled": True, "mode": "enforce"})
        gate = OlderGate()
        with mock.patch.object(identity_gate, "GATE", gate), mock.patch.dict(os.environ, {"JARVIS_IDENTITY_GATE": "off"}):
            self.server._apply_identity_start_stage()
            self.assertEqual(self.server._identity_stage(gate), {"enabled": False, "mode": "log"})

    def test_the_answer_passes_reason_and_who_to_a_gate_that_takes_them(self) -> None:
        got = []

        def new(ask_id, effect, mode, reason="", who=""):
            got.append((ask_id, effect, mode, reason, who))

        def old(ask_id, effect, mode):
            got.append((ask_id, effect, mode))

        extra = {"reason": "speaker_unclear", "who": "p1"}
        new("a", "deny", "enforce", **self.server._takes(new, extra))
        old("b", "deny", "enforce", **self.server._takes(old, extra))
        self.assertEqual(got, [("a", "deny", "enforce", "speaker_unclear", "p1"), ("b", "deny", "enforce")])


if __name__ == "__main__":
    unittest.main()
