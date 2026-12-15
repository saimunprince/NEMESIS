"""SA-27 cost note (docs/SECURITY_AUDIT.md): a delete with thousands of names stays cheap and as strict.

The core folders are worked out once per review instead of once per name. These tests pass command
STRINGS to the review functions; nothing is run. Fixed fake Windows environment (test_safety_gaps).
"""

from __future__ import annotations

import os
import unittest
from unittest import mock

from jarvis_voice import safety
from tests.test_safety_gaps import FAKE_ENV, HOME, WINDOWS, WINDOWS_ONLY

CORE = safety.CORE_FOLDER_WHY
NAMES = [f"file{i}.txt" for i in range(400)]


@unittest.skipUnless(WINDOWS, WINDOWS_ONLY)
class LongDeletes(unittest.TestCase):
    def setUp(self) -> None:
        patcher = mock.patch.dict(os.environ, FAKE_ENV)
        patcher.start()
        self.addCleanup(patcher.stop)

    def verdict(self, command: str, tool: str = "PowerShell", cwd: str = HOME) -> safety.Verdict:
        return safety.review_tool(tool, {"command": command}, cwd=cwd)

    def test_a_core_folder_anywhere_in_a_long_list_is_refused(self):
        for core in ("Documents", ".", "Desk*", "C:\\Windows", "..\\someone"):
            for where in (0, len(NAMES) // 2, len(NAMES)):
                names = NAMES[:where] + [core] + NAMES[where:]
                with self.subTest(core=core, where=where):
                    verdict = self.verdict("Remove-Item -Recurse -Force " + " ".join(names))
                    self.assertEqual((verdict.action, verdict.reason), ("deny", CORE))
        bash = self.verdict("rm -rf " + " ".join(NAMES + ["Downloads/"]), tool="Bash")
        self.assertEqual((bash.action, bash.reason), ("deny", CORE))

    def test_a_long_list_of_ordinary_names_still_runs(self):
        self.assertEqual(self.verdict("rm -rf " + " ".join(NAMES), tool="Bash").action, "allow")
        self.assertEqual(self.verdict("Remove-Item " + " ".join(NAMES)).action, "allow")
        self.assertEqual(self.verdict("cd C:\\proj; Remove-Item -Recurse " + " ".join(NAMES + ["*"])).action, "allow")

    def test_the_core_folders_are_worked_out_once_per_review_not_per_name(self):
        calls = []
        real = safety._roots

        def counted():
            calls.append(1)
            return real()

        with mock.patch.object(safety, "_roots", counted):
            self.assertEqual(self.verdict("rm -rf " + " ".join(NAMES), tool="Bash").action, "allow")
        # Was 8 calls a name (3 200 here); now a few per review, whatever the number of names.
        self.assertLess(len(calls), 20)

    def test_nothing_is_kept_between_reviews(self):
        command = "Remove-Item C:\\Data -Recurse"
        self.assertEqual(self.verdict(command).action, "allow")
        with mock.patch.dict(os.environ, {"OneDrive": "C:\\Data"}):  # the OneDrive folder is a core folder
            self.assertEqual((self.verdict(command).action, self.verdict(command).reason), ("deny", CORE))
        self.assertEqual(self.verdict(command).action, "allow")


class Splitting(unittest.TestCase):
    """The statement splitter now tests for a separator only where one can start: same pieces."""

    def test_statements_and_pipelines(self):
        self.assertEqual(safety._shell_statements("a && b || c; d\ne\rf"), ["a", "b", "c", "d", "e", "f"])
        self.assertEqual(safety._shell_statements("echo 'a;b' && echo \"c&&d\"; x"), ["echo 'a;b'", 'echo "c&&d"', "x"])
        self.assertEqual(safety._shell_statements("a & b | c"), ["a & b | c"])  # a lone & is not a separator
        self.assertEqual(safety._pipeline("gci C:\\x | where { $_ } | Remove-Item"), ["gci C:\\x", "where { $_ }", "Remove-Item"])
        self.assertEqual(safety._pipeline("a || b"), ["a", "b"])
        self.assertEqual(safety._pipeline("'a|b' | c"), ["'a|b'", "c"])
        self.assertEqual(safety._shell_statements(""), [])


if __name__ == "__main__":
    unittest.main()
