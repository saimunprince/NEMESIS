"""Plan F3: one hard-deny list (jarvis_voice/command_rules.json) for the engine and the app.

The same cases run in tests/node/command-rules.test.js against the app's command-policy.js;
a command the two judge differently fails one of the two tests.
"""
import json
import os
import re
import unittest

from jarvis_voice import safety

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, "command_rule_cases.json"), encoding="utf-8") as _fh:
    CASES = json.load(_fh)
with open(safety._RULES_FILE, encoding="utf-8") as _fh:
    RULES = json.load(_fh)["rules"]


class CommandRulesFileTest(unittest.TestCase):
    def test_every_rule_loads_with_known_flags_and_unique_id(self):
        ids = [rule["id"] for rule in RULES]
        self.assertEqual(len(ids), len(set(ids)))
        for rule in RULES:
            self.assertTrue(set(rule.get("flags", "")) <= set("ims"), rule["id"])
            re.compile(rule["pattern"])
            self.assertTrue(rule["why"])
        self.assertEqual(len(safety._NEVER), len(RULES))

    def test_named_reasons_are_worded_per_os(self):
        whys = {why for _, why in safety._NEVER}
        self.assertNotIn("@core-folder", whys)
        self.assertNotIn("@face-prints", whys)
        self.assertIn(safety.CORE_FOLDER_WHY, whys)

    def test_every_rule_has_a_deny_case(self):
        covered = {case["rule"] for case in CASES["deny"]}
        self.assertEqual(covered, {rule["id"] for rule in RULES})


class SharedCasesTest(unittest.TestCase):
    def test_deny_cases_are_denied(self):
        for case in CASES["deny"]:
            with self.subTest(case=case["command"]):
                verdict = safety.review_powershell(case["command"], bash=case["bash"])
                self.assertEqual(verdict.action, "deny")

    def test_allow_cases_are_allowed(self):
        for case in CASES["allow"]:
            with self.subTest(case=case["command"]):
                verdict = safety.review_powershell(case["command"], bash=case["bash"])
                self.assertNotEqual(verdict.action, "deny", verdict.reason)

    def test_a_missing_rules_file_fails_loudly(self):
        with self.assertRaises(OSError):
            safety._load_rules(os.path.join(HERE, "no-such-rules.json"))


if __name__ == "__main__":
    unittest.main()
