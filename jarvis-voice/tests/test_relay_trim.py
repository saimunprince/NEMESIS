"""Gemini relay prompt trimming (gemini_relay.trim_cli_text / trim_description): the CLI's coding-session
notes a voice brain never uses are left out of every request; everything else goes word for word."""

from __future__ import annotations

import unittest

from jarvis_voice import gemini_relay as relay

ATTRIBUTION = (
    "<system-reminder>\nAttribution for git commits and pull requests you create from here on (this replaces ...):\n"
    "- End git commit messages with:\nCo-Authored-By: Claude Code <noreply@anthropic.com>\n</system-reminder>\n"
)
SANDBOX = (
    "## Bash command sandbox\nBy default, Bash commands run inside an OS-level sandbox.\n\n"
    "How the sandbox is configured in this session:\n"
    'Filesystem: {"read":{"denyOnly":["/home/u/.claude/ide"]},"write":{"allowOnly":["/dev/null","."],"denyWithinAllow":["' + "/x" * 900 + '"]}}\n'
    'Network: {"allowedHosts":["' + "h," * 300 + '"]}\n\n'
    " - You should always default to running commands within the sandbox.\n"
    " - For temporary files, always use the `$TMPDIR` environment variable.\n"
)
CRON = (
    "Schedule a prompt to be enqueued at a future time.\n\n## One-shot tasks (recurring: false)\n\nFire once.\n\n"
    "## Avoid the :00 and :30 minute marks when the task allows it\n\nEvery user who asks for 9am...\n\n"
    "## Durability\n\nBy default the job lives only in this session.\n\n"
    "## Not for live watching\n\nUse the Monitor tool instead.\n\n## Runtime behavior\n\nJobs fire while idle."
)
BASH = (
    "Executes a bash command.\n\n# Git\n- Use the `gh` CLI for GitHub operations.\n"
    "- GitHub notifies the owner of any `@name` written in a PR.\n"
    "- Commit or push only when the user asks. If on the default branch, branch first.\n"
    "- End git commit messages and PR bodies with the attribution lines given in the conversation's system-reminder, when one is present."
)


class Trim(unittest.TestCase):
    def test_the_attribution_reminder_is_dropped(self) -> None:
        self.assertEqual(relay.trim_cli_text(ATTRIBUTION), "")
        # Any other reminder, and their own words, go as they are.
        other = "<system-reminder>\nThe date changed.\n</system-reminder>"
        self.assertEqual(relay.trim_cli_text(other), other)
        self.assertEqual(relay.trim_cli_text("Attribution for git commits, what is that?"), "Attribution for git commits, what is that?")

    def test_the_sandbox_path_lists_become_one_line_and_its_rules_stay(self) -> None:
        trimmed = relay.trim_cli_text(SANDBOX)
        self.assertLess(len(trimmed), len(SANDBOX) - 2000)
        self.assertNotIn("denyWithinAllow", trimmed)
        self.assertIn("Filesystem: commands may write inside the working folder and $TMPDIR", trimmed)
        self.assertIn("Network: only the hosts the sandbox allows", trimmed)
        self.assertIn("You should always default to running commands within the sandbox.", trimmed)
        self.assertIn("always use the `$TMPDIR` environment variable", trimmed)
        # A "Filesystem: {" line outside the sandbox note is someone's text: untouched.
        theirs = 'Filesystem: {"a": 1}'
        self.assertEqual(relay.trim_cli_text(theirs), theirs)

    def test_cron_keeps_what_a_reminder_needs(self) -> None:
        trimmed = relay.trim_description("CronCreate", CRON)
        for kept in ("## One-shot tasks (recurring: false)", "## Durability", "## Runtime behavior", "Jobs fire while idle."):
            self.assertIn(kept, trimmed)
        for gone in ("minute marks", "Every user who asks", "Not for live watching", "Monitor tool"):
            self.assertNotIn(gone, trimmed)

    def test_bash_keeps_the_commit_rule(self) -> None:
        trimmed = relay.trim_description("Bash", BASH)
        self.assertIn("- Commit or push only when the user asks.", trimmed)
        self.assertIn("- Use the `gh` CLI", trimmed)
        self.assertNotIn("@name", trimmed)
        self.assertNotIn("attribution lines", trimmed)

    def test_other_tools_and_unknown_shapes_pass_unchanged(self) -> None:
        self.assertEqual(relay.trim_description("Read", CRON), CRON)
        self.assertEqual(relay.trim_description("CronCreate", "Short."), "Short.")

    def test_a_whole_request_carries_the_trims(self) -> None:
        body = {
            "system": [{"type": "text", "text": "You are Jarvis."}],
            "messages": [{"role": "user", "content": [{"type": "text", "text": ATTRIBUTION}, {"type": "text", "text": "hello"}, {"type": "text", "text": SANDBOX}]}],
            "tools": [{"name": "CronCreate", "description": CRON, "input_schema": {"type": "object", "properties": {}}}],
        }
        route = relay.Route(key="k", model="gemini-3.5-flash-lite", thinking="low")
        payload = relay.build_request(body, route)
        texts = [part.get("text", "") for part in payload["contents"][0]["parts"]]
        self.assertNotIn(ATTRIBUTION, texts)
        self.assertIn("hello", texts)
        self.assertFalse(any("denyWithinAllow" in text for text in texts))
        declaration = payload["tools"][0]["functionDeclarations"][0]
        self.assertNotIn("Monitor tool", declaration["description"])


if __name__ == "__main__":
    unittest.main()
