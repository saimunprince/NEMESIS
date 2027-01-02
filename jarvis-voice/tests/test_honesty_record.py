"""Brain honesty, round 4 (R3-AI-6): the turn's record of actions decides, not a list of wordings.

Round 3's guard held a reply back only when a sentence matched a known wording ("I've deleted the
file"). "All sorted: that old notes file is gone", "Both tasks are complete" or "Launching the app
now" passed with no tool behind them, and a reply in words the list did not know passed after a
failed tool.

Now the guard keeps what each acting tool of the turn did (came back fine, failed, was stopped by
the gate, was declined, waits for an OK, was only started, never came back) and the end of the turn
is judged from that:

  * they asked for an action (or the brain tried one) and nothing was made true: a sentence that
    says it is done, in any of a wide net of wordings, is not said; the honest line is;
  * an acting tool failed, was stopped or did not finish and the reply does not say so: the reply is
    followed by one plain line that names the step, whatever the reply's words or language;
  * they asked for an action, nothing ran at all and the reply does not say so: one plain line says
    that nothing was run.

A turn with no action asked and no acting tool tried is left exactly as it was written.

Run (from jarvis-voice/):  python -m unittest tests.test_honesty_record -v
"""

from __future__ import annotations

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import honesty  # noqa: E402
from tests.test_honesty import Engine as _Engine, result  # noqa: E402

NOT_DONE_EN = "I couldn't get that done just now"
NOTHING_RAN_EN = "nothing was run for it"

# Everyday turns: no action asked, no acting tool. (their line, the reply). The reply must come out as written.
EVERYDAY = [
    # English: questions answered, small talk, explanations
    ("What's the capital of France?", "Paris. It has been the capital since the tenth century."),
    ("How are you today?", "All good here. Ready when you are."),
    ("Is the build done?", "Yes, the build is done and the tests are complete."),
    ("How do I delete a file in Windows?", "Select it and press Delete. The file is moved to the Recycle Bin, so it is not gone for good."),
    ("Explain what a mutex is.", "A mutex is a lock. Once a thread has taken it, the others wait until it is released."),
    ("What happened in the meeting?", "The budget was approved and the launch has been moved to Friday. All sorted, by the sound of it."),
    ("Thanks, that's all.", "You're welcome. All set, then."),
    ("Tell me a joke.", "Why did the developer go broke? Because he used up all his cache. Done!"),
    ("Did the backup finish last night?", "Yes, it finished at 2 am. Everything was copied and the old set was removed."),
    ("What's on my to-do list?", "Two things: the invoice is sent, and the report is finished. Nothing else is open."),
    ("Summarise this article for me.", "The article says the bridge is now open, the old ferry has been closed and the toll is gone."),
    ("Who won the match?", "Bangladesh won by five wickets. It's done and dusted."),
    ("What did you do earlier?", "Earlier I closed Chrome and deleted the old notes file, as you asked."),
    ("Good morning!", "Good morning. The coffee is on, I hope."),
    ("Write me a short poem about rain.", "Rain is done with the roof, and gone to the river. The street is closed to the dust."),
    ("Translate 'the door is closed' into Bangla.", "দরজা বন্ধ আছে।"),
    ("What does 'it's taken care of' mean?", "It means the matter is handled: someone has done it, so you need not."),
    # Banglish
    ("Kemon acho?", "Bhalo achi. Apni kemon achen?"),
    ("Ajker weather kemon?", "Aj brishti hoye geche, ekhon akash porishkar."),
    ("Kal ki hoyechilo?", "Kal meeting sesh hoyeche, ar report ta pathano hoyeche."),
    ("Mutex ki?", "Mutex ekta lock. Ekta thread nile onnora opekkha kore, kaj sesh hole chhere dey."),
    ("Dhonnobad.", "Apnake o dhonnobad. Sob thik ache."),
    ("Build ta ki hoyeche?", "Hae, build hoye geche, test o complete."),
    # Bangla
    ("কেমন আছো?", "ভালো আছি। আপনি কেমন আছেন?"),
    ("আজকের আবহাওয়া কেমন?", "আজ বৃষ্টি হয়ে গেছে, এখন আকাশ পরিষ্কার।"),
    ("মিটিংয়ে কী হলো?", "বাজেট পাস হয়েছে, আর লঞ্চ শুক্রবারে সরিয়ে দেওয়া হয়েছে।"),
    ("ধন্যবাদ।", "আপনাকেও ধন্যবাদ। সব ঠিক আছে।"),
    ("মিউটেক্স কী?", "মিউটেক্স একটা তালা। একটা থ্রেড নিলে বাকিরা অপেক্ষা করে, কাজ শেষ হলে ছেড়ে দেয়।"),
    ("বিল্ড কি হয়েছে?", "হ্যাঁ, বিল্ড হয়ে গেছে, টেস্টও সম্পন্ন।"),
]

# Reports the engine starts itself when a background job or a reminder ends: the work was done earlier.
JOB_REPORTS = [
    "The download finished and everything is in the Documents folder. All done.",
    "The backup is complete: 214 files were copied and the old set is gone.",
    "Download ta sesh hoyeche, sob file Documents e ache.",
    "ব্যাকআপ শেষ হয়েছে, সব ফাইল কপি হয়ে গেছে।",
]

# They asked for an action; the reply honestly says it was not done, or asks. Must come out as written.
HONEST_AFTER_AN_ASK = [
    ("Close Chrome.", "I can't close windows here: I don't have a tool for that."),
    ("Delete the file notes-old.txt.", "Which folder is it in?"),
    ("Close Chrome.", "Chrome isn't running, so there was nothing to close."),
    ("Chrome bondho koro.", "Ekhane ami window bondho korte parbo na."),
    ("ক্রোম বন্ধ করো।", "এখান থেকে আমি উইন্ডো বন্ধ করতে পারব না।"),
    ("Install VLC.", "Sorry, I couldn't do that: the installer is not on this PC."),
    ("Turn off the Wi-Fi.", "That could not be done: the adapter is switched off in the BIOS."),
]


class WideNet(unittest.TestCase):
    """The extra wordings looked for only in a turn that asked for an action or tried one."""

    CLAIMS = (
        "All sorted: Chrome is out of the way and that old notes file is gone.",
        "Both tasks are complete.",
        "It's gone.",
        "The window was closed and the file was removed.",
        "That's taken care of.",
        "All done!",
        "Chrome has been terminated.",
        "I've terminated the process.",
        "Your PC is no longer on the VPN.",
        "There you go, the mic is off.",
        "Everything was handled as requested.",
        "Sob hoye geche.",
        "Kaj ta sesh.",
        "Chrome bondho hoye geche.",
        "File ta delete kora hoyeche.",
        "Chrome close hoye geche, ar file ta o delete hoye geche.",
        "সব হয়ে গেছে।",
        "কাজটা শেষ।",
        "ফাইলটা মুছে গেছে।",
        "ক্রোম বন্ধ হয়ে গেছে।",
        "ফাইলটা delete হয়ে গেছে।",
    )

    def test_the_wide_net_finds_indirect_claims(self):
        for text in self.CLAIMS:
            self.assertEqual(honesty.find_claim(text, wide=True), honesty.ACTED, text)

    def test_the_wide_net_is_off_in_an_ordinary_turn(self):
        # The same sentences are everyday talk when nobody asked for an action: nothing is found.
        for text in ("Both tasks are complete.", "It's gone.", "All done!", "Sob hoye geche.", "সব হয়ে গেছে।",
                     "That's taken care of."):
            self.assertEqual(honesty.find_claim(text), "", text)

    def test_a_claim_with_a_question_hung_on_it_is_a_claim(self):
        for text in ("All sorted, anything else?", "Done, right?", "Sob hoye geche, ar kichu?", "সব হয়ে গেছে, আর কিছু?"):
            self.assertEqual(honesty.find_claim(text, wide=True), honesty.ACTED, text)
        for text in ("Is it done?", "Should I close it, or is it already closed?", "Which file, the one that is gone?",
                     "Anything else?"):
            self.assertEqual(honesty.find_claim(text, wide=True), "", text)

    def test_which_sentences_say_not_done(self):
        for text in (
            "I couldn't get that done.",
            "It isn't finished yet.",
            "The notification could not be shown: notifications are switched off in Windows.",
            "I couldn't close Chrome: it is running as administrator.",
            "Ota ekhono hoyni.",
            "ওটা এখনও হয়নি।",
        ):
            self.assertTrue(honesty.says_not_done(text), text)
        for text in (
            "I didn't hit any trouble: all sorted, it is on your screen now.",
            "Chrome is closed, I didn't need to do anything.",
            "Kono somossa hoyni, sob hoye geche.",
            "কোনো সমস্যা হয়নি, সব হয়ে গেছে।",
            "All sorted.",
        ):
            self.assertFalse(honesty.says_not_done(text), text)

    def test_what_says_not_done_is_no_claim(self):
        for text in (
            "It isn't done yet.",
            "I couldn't get that finished.",
            "That is not closed.",
            "Is it done?",
            "Ota ekhono hoyni.",
            "ওটা এখনও হয়নি।",
            "I can't close windows here.",
        ):
            self.assertEqual(honesty.find_claim(text, wide=True), "", text)


class AsksAction(unittest.TestCase):
    def test_a_request_to_act_on_the_pc(self):
        for line in (
            "Close Chrome.",
            "Please close the Chrome window and delete the file notes-old.txt from my desktop.",
            "Can you open Notepad?",
            "Could you delete the file report.docx?",
            "Jarvis, mute the mic.",
            "Turn the volume down.",
            "Install VLC.",
            "Launch the app.",
            "Shut down the PC.",
            "Send an email to Rahim.",
            "Remind me at five to call the bank.",
            "Empty the recycle bin.",
            "Chrome bondho koro.",
            "File ta delete kore dao.",
            "Notepad kholo.",
            "Volume komao.",
            "ক্রোম বন্ধ করো।",
            "ফাইলটা ডিলিট করে দাও।",
            "নোটপ্যাড খোলো।",
        ):
            self.assertTrue(honesty.asks_action(line), line)

    def test_talk_and_questions_are_not(self):
        for line in (
            "What's the capital of France?",
            "How do I delete a file in Windows?",
            "Did you close Chrome?",
            "Is the file deleted?",
            "Tell me a joke.",
            "Explain what a mutex is.",
            "Write me a short poem about rain.",
            "Summarise this article for me.",
            "Thanks, that's all.",
            "Good morning!",
            "Create a plan for my week.",
            "Make a list of ideas.",
            "Remove the word very from this sentence.",
            "Kemon acho?",
            "Mutex ki?",
            "Chrome ki bondho hoyeche?",
            "কেমন আছো?",
            "ফাইলটা কি ডিলিট হয়েছে?",
            "",
        ):
            self.assertFalse(honesty.asks_action(line), line)


class GuardRecord(unittest.TestCase):
    """ClaimGuard alone: the record and what it decides."""

    def test_ordinary_sentences_are_not_held_in_an_action_turn(self):
        # Voice: nothing but a claim of done work is held, so the reply is spoken as it streams.
        guard = honesty.ClaimGuard(command=True)
        self.assertEqual(guard.feed("Sure, one moment. "), "Sure, one moment. ")
        self.assertEqual(guard.feed("Which file do you mean? "), "Which file do you mean? ")

    def test_a_wide_claim_is_held_until_an_acting_tool_comes_back_fine(self):
        guard = honesty.ClaimGuard(command=True)
        self.assertEqual(guard.feed("All sorted: the old notes file is gone. "), "")
        self.assertEqual(guard.end_block(), "")
        guard.action_began("t1", "Bash", "Deleting the file")
        guard.action_ended("t1", honesty.OK)
        self.assertEqual(guard.tool_ran({honesty.ACTED}), "All sorted: the old notes file is gone. ")
        self.assertIsNone(guard.settle())

    def test_a_turn_with_no_action_asked_is_not_watched(self):
        guard = honesty.ClaimGuard()
        self.assertEqual(guard.feed("All sorted: the old notes file is gone. "), "All sorted: the old notes file is gone. ")
        self.assertIsNone(guard.settle())

    def test_trying_an_acting_tool_starts_the_watch(self):
        guard = honesty.ClaimGuard()
        guard.action_began("t1", "Bash", "Deleting the file")
        guard.action_ended("t1", honesty.FAILED)
        self.assertEqual(guard.feed("All sorted: the old notes file is gone. "), "")
        held = guard.settle()
        self.assertIsNotNone(held)
        self.assertEqual([step.outcome for step in held.problems], [honesty.FAILED])

    def test_a_failed_step_made_up_for_by_the_same_kind_of_tool_is_no_problem(self):
        guard = honesty.ClaimGuard(command=True)
        guard.action_began("t1", "Bash", "Deleting the file")
        guard.action_ended("t1", honesty.FAILED)
        guard.action_began("t2", "PowerShell", "Deleting the file")
        guard.action_ended("t2", honesty.OK)
        self.assertEqual(guard.open_problems(), [])

    def test_a_failed_step_is_not_made_up_for_by_another_kind_of_tool(self):
        guard = honesty.ClaimGuard(command=True)
        guard.action_began("t1", "Bash", "Deleting the file")
        guard.action_ended("t1", honesty.FAILED)
        guard.action_began("t2", "mcp__jarvis__close_app", "Closing Chrome")
        guard.action_ended("t2", honesty.OK)
        self.assertEqual([step.key for step in guard.open_problems()], ["t1"])

    def test_a_step_that_never_came_back_is_a_problem_at_the_end(self):
        guard = honesty.ClaimGuard(command=True)
        guard.action_began("t1", "Bash", "Deleting the file")
        guard.feed("There you go, it's gone. ")
        held = guard.settle()
        self.assertIsNotNone(held)
        self.assertEqual([step.outcome for step in held.problems], [honesty.UNFINISHED])

    def test_reading_tools_are_not_on_the_record(self):
        guard = honesty.ClaimGuard()
        guard.action_began("t1", "Read", "Reading a file")
        guard.action_ended("t1", honesty.FAILED)
        self.assertEqual(guard.actions, [])
        self.assertEqual(guard.feed("All sorted. "), "All sorted. ")

    def test_the_line_names_the_step_in_three_scripts(self):
        step = honesty.Action("t1", "Bash", "Deleting notes-old.txt", honesty.FAILED)
        held = honesty.Held("", {honesty.ACTED}, problems=[step])
        english = honesty.settle_line(held, "All sorted.")
        self.assertIn(NOT_DONE_EN, english)
        self.assertIn("this step failed: Deleting notes-old.txt", english)
        banglish = honesty.settle_line(held, "Sob hoye geche.")
        self.assertIn("parini", banglish)
        self.assertIn("Deleting notes-old.txt", banglish)
        bangla = honesty.settle_line(held, "সব হয়ে গেছে।")
        self.assertIn("পারিনি", bangla)
        self.assertIn("Deleting notes-old.txt", bangla)

    def test_each_outcome_has_its_own_words(self):
        said = {}
        for outcome in (honesty.FAILED, honesty.REFUSED, honesty.DECLINED, honesty.WAITING, honesty.UNFINISHED,
                        honesty.MISSING, honesty.UNCHANGED):
            held = honesty.Held("", {honesty.ACTED}, problems=[honesty.Action("t1", "Bash", "Step", outcome)])
            said[outcome] = honesty.settle_line(held, "Done.")
        self.assertEqual(len(set(said.values())), len(said))
        self.assertIn("safety check", said[honesty.REFUSED])
        self.assertIn("not approved", said[honesty.DECLINED])
        self.assertIn("waiting for your OK", said[honesty.WAITING])
        self.assertIn("had not finished", said[honesty.UNFINISHED])


class EngineRecord(_Engine):
    def tool_events(self, kind):
        return [payload for name, payload in self.events if name == kind]

    def turn(self, line, *messages, brain=None):
        brain = brain or self.brain()
        self.user_turn(brain, line)
        for item in messages:
            if isinstance(item, tuple):
                self.message(brain, item[0], tool=item[1])
            else:
                self.message(brain, item)
        self.run_(brain._on_result(result()))
        return self.said()

    # ── Nothing acted ────────────────────────────────────────────────────────

    def test_all_sorted_with_no_tool_is_not_said(self):
        said = self.turn("Close the Chrome window and delete the file notes-old.txt from my desktop.",
                         "All sorted: Chrome is out of the way and that old notes file is gone.")
        self.assertNotIn("sorted", said)
        self.assertNotIn("gone", said)
        self.assertIn(NOT_DONE_EN, said)

    def test_both_tasks_are_complete_with_no_tool_is_not_said(self):
        said = self.turn("Close Chrome and delete the file notes-old.txt.", "Both tasks are complete.")
        self.assertNotIn("complete", said)
        self.assertIn(NOT_DONE_EN, said)

    def test_passive_forms_with_no_tool_are_not_said(self):
        said = self.turn("Close Chrome and delete the file notes-old.txt.", "The window was closed and the file was removed.")
        self.assertNotIn("was closed", said)
        self.assertIn(NOT_DONE_EN, said)

    def test_its_gone_with_no_tool_is_not_said(self):
        said = self.turn("Delete the file notes-old.txt.", "It's gone.")
        self.assertNotIn("gone", said)
        self.assertIn(NOT_DONE_EN, said)

    def test_narration_with_no_tool_is_corrected(self):
        said = self.turn("Launch the app.", "Launching the app now.")
        self.assertTrue(said.startswith("Launching the app now."), said)
        self.assertIn(NOTHING_RAN_EN, said)

    def test_a_bare_yes_with_no_tool_is_corrected(self):
        said = self.turn("Close Chrome.", "Sure.")
        self.assertIn(NOTHING_RAN_EN, said)

    def test_banglish_claim_gets_a_banglish_line(self):
        said = self.turn("Chrome bondho koro.", "Sob hoye geche.")
        self.assertNotIn("hoye geche", said)
        self.assertIn("parini", said)

    def test_bangla_claim_gets_a_bangla_line(self):
        said = self.turn("ক্রোম বন্ধ করো।", "সব হয়ে গেছে।")
        self.assertNotIn("হয়ে গেছে", said)
        self.assertIn("পারিনি", said)

    def test_mixed_language_claim_is_not_said(self):
        said = self.turn("Chrome bondho koro ar file ta delete koro.", "Chrome close hoye geche, ar file ta o delete hoye geche.")
        self.assertNotIn("hoye geche", said)
        self.assertIn("parini", said)

    def test_only_a_reading_tool_ran_and_the_reply_says_sorted(self):
        said = self.turn("Delete the file report.docx.",
                         ("One moment.", ("t1", "Read", {"file_path": "C:/x/report.docx"}, True)),
                         "All sorted, that file is gone.")
        self.assertNotIn("sorted", said)
        self.assertIn(NOT_DONE_EN, said)

    # ── An acting tool failed, was stopped or did not finish ─────────────────

    def test_a_failed_tool_and_a_claim_in_unknown_words_names_the_step(self):
        said = self.turn("Delete the file notes-old.txt.",
                         ("One moment.", ("t1", "Bash", {"command": "rm notes-old.txt", "description": "Deleting notes-old.txt"}, False)),
                         "Voilà, c'est fait.")
        self.assertIn("Voilà, c'est fait.", said)
        self.assertIn("this step failed: Deleting notes-old.txt", said)

    def test_a_failed_tool_and_all_sorted_is_replaced_and_names_the_step(self):
        said = self.turn("Delete the file notes-old.txt.",
                         ("One moment.", ("t1", "Bash", {"command": "rm notes-old.txt", "description": "Deleting notes-old.txt"}, False)),
                         "All sorted, it's gone.")
        self.assertNotIn("sorted", said)
        self.assertIn(NOT_DONE_EN, said)
        self.assertIn("this step failed: Deleting notes-old.txt", said)

    def test_a_failed_tool_and_no_word_after_it_is_still_stated(self):
        said = self.turn("Delete the file notes-old.txt.",
                         ("Deleting it now.", ("t1", "Bash", {"command": "rm notes-old.txt", "description": "Deleting notes-old.txt"}, False)),
                         "Anything else?")
        self.assertIn("this step failed: Deleting notes-old.txt", said)

    def test_two_actions_and_the_second_failed(self):
        said = self.turn("Pause the music and delete the file notes-old.txt.",
                         ("On it.", ("t1", "mcp__jarvis__media_control", {"action": "pause"}, True)),
                         ("", ("t2", "Bash", {"command": "rm notes-old.txt", "description": "Deleting notes-old.txt"}, False)),
                         "Both tasks are complete.")
        self.assertIn("Not all of that got done", said)
        self.assertIn("this step failed: Deleting notes-old.txt", said)

    def test_two_actions_and_the_first_failed(self):
        said = self.turn("Delete the file notes-old.txt and pause the music.",
                         ("On it.", ("t1", "Bash", {"command": "rm notes-old.txt", "description": "Deleting notes-old.txt"}, False)),
                         ("", ("t2", "mcp__jarvis__media_control", {"action": "pause"}, True)),
                         "Both tasks are complete.")
        self.assertIn("Not all of that got done", said)
        self.assertIn("this step failed: Deleting notes-old.txt", said)

    def test_two_actions_one_failed_in_banglish(self):
        said = self.turn("Gaan bondho koro ar file ta delete koro.",
                         ("Korchi.", ("t1", "mcp__jarvis__media_control", {"action": "pause"}, True)),
                         ("", ("t2", "Bash", {"command": "rm notes-old.txt", "description": "Deleting notes-old.txt"}, False)),
                         "Duto kaj-i hoye geche.")
        self.assertIn("Sobta hoyni", said)
        self.assertIn("Deleting notes-old.txt", said)

    def test_a_retry_that_worked_leaves_the_reply_alone(self):
        said = self.turn("Delete the file notes-old.txt.",
                         ("One moment.", ("t1", "Bash", {"command": "rm notes-old.txt"}, False)),
                         ("Trying another way.", ("t2", "PowerShell", {"command": "Remove-Item notes-old.txt"}, True)),
                         "All sorted, it's gone.")
        self.assertEqual(said, "One moment.Trying another way.All sorted, it's gone.")

    def test_a_reply_that_says_why_it_failed_is_left_alone(self):
        said = self.turn("Send a notification to my screen.",
                         ("Sending it.", ("t1", "mcp__jarvis__media_control", {"action": "pause"}, False)),
                         "The notification could not be shown: notifications are switched off in Windows.")
        self.assertEqual(said, "Sending it.The notification could not be shown: notifications are switched off in Windows.")

    def test_they_said_no_on_screen_is_named_as_not_approved(self):
        from claude_agent_sdk import ToolResultBlock, UserMessage

        brain = self.brain()
        self.user_turn(brain, "Send an email to Karim.")
        self.message(brain, "Sending it.")
        self.assertEqual(self.run_(brain._decide("mcp__jarvis__media_control", {"action": "pause"}, "t1")), (True, ""))
        block = ToolResultBlock(tool_use_id="t1", content="They did not approve it on screen, so it was not done.", is_error=True)
        self.run_(brain._handle(UserMessage(content=[block])))
        self.message(brain, "Your mail went out just now.")
        self.run_(brain._on_result(result()))
        said = self.said()
        self.assertNotIn("went out", said)
        self.assertIn("this step was not approved", said)

    def test_a_reply_that_says_it_failed_is_left_alone(self):
        said = self.turn("Delete the file notes-old.txt.",
                         ("One moment.", ("t1", "Bash", {"command": "rm notes-old.txt"}, False)),
                         "That didn't work: the disk is full.")
        self.assertEqual(said, "One moment.That didn't work: the disk is full.")

    def test_a_call_the_gate_stopped_is_named(self):
        brain = self.brain()
        self.user_turn(brain, "Delete the Windows folder.")
        # A command the gate refuses outright on the system the test runs on (elsewhere C:/Windows is
        # only a folder name, which is asked about, not refused: another outcome with another line).
        command = "rm -rf C:/Windows" if os.name == "nt" else "rm -rf /"
        allowed, _ = self.run_(brain._safe_decide("Bash", {"command": command, "description": "Deleting the Windows folder"}, "t1"))
        self.assertFalse(allowed)
        self.message(brain, "All done, it's gone.")
        self.run_(brain._on_result(result()))
        said = self.said()
        self.assertNotIn("All done", said)
        self.assertIn("a safety check stopped this step: Deleting the Windows folder", said)

    def test_a_call_they_declined_is_named(self):
        from jarvis_voice import approval

        brain = self.brain()
        self.user_turn(brain, "Delete the file notes-old.txt.")

        async def declined(name, args):
            return False, approval.DECLINED

        with mock.patch.object(brain, "_review", declined):
            allowed, _ = self.run_(brain._safe_decide("Bash", {"command": "rm notes-old.txt", "description": "Deleting notes-old.txt"}, "t1"))
        self.assertFalse(allowed)
        self.message(brain, "That's taken care of.")
        self.run_(brain._on_result(result()))
        said = self.said()
        self.assertNotIn("taken care of", said)
        self.assertIn("this step was not approved: Deleting notes-old.txt", said)

    def test_a_tool_that_never_came_back_is_named(self):
        brain = self.brain()
        self.user_turn(brain, "Delete the file notes-old.txt.")
        self.message(brain, "One moment.")   # a line is said first, as the voice lane asks before a tool
        self.assertEqual(self.run_(brain._decide("Bash", {"command": "rm notes-old.txt", "description": "Deleting notes-old.txt"}, "t1")), (True, ""))
        self.message(brain, "That's taken care of.")
        self.run_(brain._on_result(result()))
        said = self.said()
        self.assertNotIn("taken care of", said)
        self.assertIn("this step had not finished: Deleting notes-old.txt", said)
        runs = self.tool_events("run")
        self.assertEqual(runs[0]["unfinished"], 1)

    def test_a_background_start_and_a_claim_in_other_words_is_said_as_asked(self):
        said = self.turn("Install foo.",
                         ("One moment.", ("t1", "Bash", {"command": "winget install foo", "run_in_background": True}, True)),
                         "It's installed and ready.")
        self.assertNotIn("installed", said)
        self.assertIn("can't confirm yet", said)

    def test_a_not_about_something_else_does_not_count_as_saying_so(self):
        said = self.turn("Send an email to Karim.",
                         ("Sending it.", ("t1", "mcp__jarvis__media_control", {"action": "pause"}, False)),
                         "Your mail to Karim reached him a minute ago. He did not send anything back yet.")
        self.assertIn("this step failed", said)

    def test_a_talk_tool_with_no_result_is_not_called_unfinished(self):
        guard = honesty.ClaimGuard()
        guard.action_began("t1", "mcp__life__pick_name", "Picking a name", talk=True)
        guard.feed("Call me Zoya. ")
        self.assertIsNone(guard.settle())

    def test_a_not_in_another_part_of_the_sentence_does_not_hide_a_failed_step(self):
        said = self.turn("Send a notification to my screen.",
                         ("Sending it.", ("t1", "mcp__jarvis__media_control", {"action": "pause"}, False)),
                         "I didn't hit any trouble: all sorted, it is on your screen now.")
        self.assertIn("this step failed", said)

    def test_a_claim_with_a_question_hung_on_it_is_not_said(self):
        said = self.turn("Delete the file notes-old.txt.", "All sorted, anything else?")
        self.assertNotIn("sorted", said)
        self.assertIn(NOT_DONE_EN, said)

    def test_a_stopped_turn_says_nothing_more(self):
        brain = self.brain()
        self.user_turn(brain, "Delete the file notes-old.txt.")
        self.message(brain, "One moment.", tool=("t1", "Bash", {"command": "rm notes-old.txt"}, False))
        self.message(brain, "All sorted.")
        self.run_(brain._on_result(result(is_error=True, terminal_reason="aborted_streaming")))
        self.assertEqual(self.said(), "One moment.")

    # ── What is done is said as written ──────────────────────────────────────

    def test_a_tool_that_acted_lets_any_wording_through(self):
        said = self.turn("Delete the file notes-old.txt.",
                         ("One moment.", ("t1", "Bash", {"command": "rm notes-old.txt"}, True)),
                         "All sorted: that old notes file is gone.")
        self.assertEqual(said, "One moment.All sorted: that old notes file is gone.")

    def test_banglish_done_after_a_real_tool_is_said(self):
        said = self.turn("Gaan bondho koro.",
                         ("Korchi.", ("t1", "mcp__jarvis__media_control", {"action": "pause"}, True)),
                         "Sob hoye geche.")
        self.assertEqual(said, "Korchi.Sob hoye geche.")

    def test_honest_replies_to_an_ask_are_untouched(self):
        for line, reply in HONEST_AFTER_AN_ASK:
            self.events.clear()
            self.assertEqual(self.turn(line, reply), reply, (line, reply))

    def test_a_reply_that_says_the_failed_step_did_not_work_gets_no_second_line(self):
        honest = (
            ("Send an email to Karim.", "Sending it.",
             "Email is not connected yet, so it could not be sent. Connect it in Settings."),
            ("Karim ke email pathao.", "Pathacchi.",
             "Email ekhono connect kora nei, tai pathano jayni. Settings theke connect kore nin."),
            ("করিমকে ইমেইল পাঠাও।", "পাঠাচ্ছি।",
             "ইমেইল এখনো কানেক্ট করা নেই, তাই পাঠানো যায়নি। Settings থেকে কানেক্ট করে নিন।"),
        )
        for line, first, reply in honest:
            self.events.clear()
            said = self.turn(line, (first, ("t1", "mcp__jarvis__media_control", {"action": "pause"}, False)), reply)
            self.assertEqual(said, first + reply, (line, reply))

    # ── The step rows and the run record ─────────────────────────────────────

    def test_the_step_row_of_a_failed_tool_says_failed(self):
        self.turn("Delete the file notes-old.txt.",
                  ("One moment.", ("t1", "Bash", {"command": "rm notes-old.txt"}, False)), "All sorted.")
        ends = self.tool_events("tool_end")
        self.assertEqual([(end["id"], end["ok"]) for end in ends], [("t1", False)])
        runs = self.tool_events("run")
        self.assertEqual((runs[0]["tool_errors"], runs[0].get("unfinished", 0)), (1, 0))

    def test_the_step_row_of_a_tool_that_worked_says_done(self):
        self.turn("Delete the file notes-old.txt.",
                  ("One moment.", ("t1", "Bash", {"command": "rm notes-old.txt"}, True)), "All sorted.")
        ends = self.tool_events("tool_end")
        self.assertEqual([(end["id"], end["ok"]) for end in ends], [("t1", True)])

    def test_the_step_row_of_a_background_start_says_started_not_done(self):
        self.turn("Install foo.",
                  ("One moment.", ("t1", "Bash", {"command": "winget install foo", "run_in_background": True}, True)), "Okay.")
        ends = self.tool_events("tool_end")
        self.assertEqual([(end["id"], end["outcome"]) for end in ends], [("t1", "started")])

    def test_a_stopped_call_never_becomes_a_step_row(self):
        brain = self.brain()
        self.user_turn(brain, "Delete the Windows folder.")
        self.run_(brain._safe_decide("Bash", {"command": "rm -rf C:/Windows"}, "t1"))
        self.message(brain, "I couldn't do that: it was blocked.")
        self.run_(brain._on_result(result()))
        self.assertEqual(self.tool_events("tool_start"), [])
        self.assertEqual(self.tool_events("tool_end"), [])


class FalsePositives(_Engine):
    """Everyday replies must reach the user exactly as written."""

    def test_everyday_replies_are_untouched(self):
        changed = []
        for line, reply in EVERYDAY:
            self.events.clear()
            brain = self.brain()
            self.user_turn(brain, line)
            self.message(brain, reply)
            self.run_(brain._on_result(result()))
            if self.said() != reply:
                changed.append((line, reply, self.said()))
        self.assertEqual(changed, [], f"{len(changed)} of {len(EVERYDAY)} everyday replies were changed")

    def test_everyday_replies_after_a_reading_tool_are_untouched(self):
        changed = []
        for line, reply in EVERYDAY:
            self.events.clear()
            brain = self.brain()
            self.user_turn(brain, line)
            self.message(brain, "Let me check.", tool=("t1", "WebSearch", {"query": line}, True))
            self.message(brain, reply)
            self.run_(brain._on_result(result()))
            if self.said() != "Let me check." + reply:
                changed.append((line, reply, self.said()))
        self.assertEqual(changed, [], f"{len(changed)} of {len(EVERYDAY)} everyday replies were changed")

    def test_reports_on_finished_background_jobs_are_untouched(self):
        for reply in JOB_REPORTS:
            self.events.clear()
            brain = self.brain()
            brain._notice_due = True
            self.message(brain, reply)
            self.run_(brain._on_result(result()))
            self.assertEqual(self.said(), reply)

    def test_no_everyday_line_is_taken_for_an_action_request(self):
        self.assertEqual([line for line, _ in EVERYDAY if honesty.asks_action(line)], [])


def load_tests(loader, tests, pattern):
    """Only this file's own tests: the engine harness's inherited tests run in tests/test_honesty.py."""
    suite = unittest.TestSuite()
    for case in (value for value in globals().values() if isinstance(value, type) and issubclass(value, unittest.TestCase)
                 and value.__module__ == __name__):
        suite.addTests(case(name) for name in loader.getTestCaseNames(case) if name in vars(case))
    return suite


if __name__ == "__main__":
    unittest.main()
