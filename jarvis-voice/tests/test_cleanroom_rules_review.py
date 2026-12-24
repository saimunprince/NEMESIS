"""Clean-room black-box tests: the shared hard-deny list as the engine applies it.

docs/cleanroom/command-rules.md. The file jarvis_voice/command_rules.json is read as data; the cases in
tests/fixtures/cleanroom_rules_cases.json are the same ones tests/node/cleanroom-rules-policy.test.js runs
against the app. Commands are text only; nothing is ever run.
"""
from __future__ import annotations

import json
import os
import re
import time
import unittest

from jarvis_voice import safety

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, "fixtures", "cleanroom_rules_cases.json"), encoding="utf-8") as _fh:
    CASES = json.load(_fh)
with open(safety._RULES_FILE, encoding="utf-8") as _fh:
    DOC = json.load(_fh)
RULES = DOC["rules"]
WHY = {rule["id"]: rule["why"] for rule in RULES}
FLAGS = {"i": re.IGNORECASE, "m": re.MULTILINE, "s": re.DOTALL}


def worded(why: str) -> str:
    return {"@core-folder": safety.CORE_FOLDER_WHY, "@face-prints": safety.FACE_PRINTS_WHY}.get(why, why)


class RulesFileTest(unittest.TestCase):
    def test_the_engine_reads_the_file_next_to_safety_py(self):
        self.assertEqual(os.path.basename(safety._RULES_FILE), "command_rules.json")
        self.assertEqual(os.path.dirname(os.path.abspath(safety._RULES_FILE)), os.path.dirname(os.path.abspath(safety.__file__)))

    def test_shape(self):
        self.assertIsInstance(DOC["about"], str)
        self.assertEqual(DOC["version"], 1)
        ids = [rule["id"] for rule in RULES]
        self.assertEqual(len(ids), len(set(ids)))
        for rule in RULES:
            self.assertTrue(rule["why"].strip(), rule["id"])
            self.assertTrue(set(rule.get("flags", "")) <= set("ims"), rule["id"])

    def test_every_pattern_compiles_as_a_python_re_with_its_flags(self):
        for rule in RULES:
            flags = 0
            for letter in rule.get("flags", ""):
                flags |= FLAGS[letter]
            with self.subTest(rule=rule["id"]):
                re.compile(rule["pattern"], flags)

    def test_one_compiled_rule_per_file_rule_in_file_order(self):
        self.assertEqual(len(safety._NEVER), len(RULES))
        for (pattern, why), rule in zip(safety._NEVER, RULES):
            self.assertEqual(pattern.pattern, rule["pattern"])
            self.assertEqual(why, worded(rule["why"]))

    def test_named_reasons_are_worded_never_left_as_keys(self):
        whys = {why for _, why in safety._NEVER}
        self.assertNotIn("@core-folder", whys)
        self.assertNotIn("@face-prints", whys)
        self.assertIn(safety.CORE_FOLDER_WHY, whys)
        self.assertIn(safety.FACE_PRINTS_WHY, whys)

    def test_a_missing_file_raises_instead_of_giving_an_empty_list(self):
        with self.assertRaises(OSError):
            safety._load_rules(os.path.join(HERE, "fixtures", "no-such-rules-file.json"))

    def test_no_pattern_takes_long_on_large_hostile_text(self):
        inputs = ["env " * 1900, ":" * 7900, " " * 7900 + "x", "net user " * 850, "find " * 1500 + "/", "sudo " * 1500]
        for pattern, _ in safety._NEVER:
            for text in inputs:
                start = time.perf_counter()
                pattern.search(text)
                self.assertLess(time.perf_counter() - start, 2.0, pattern.pattern[:40])


class SharedCasesTest(unittest.TestCase):
    def test_every_rule_has_a_deny_case(self):
        self.assertTrue({rule["id"] for rule in RULES} <= {case["rule"] for case in CASES["deny"]})

    def test_deny_cases_are_refused_with_the_rule_reason(self):
        for case in CASES["deny"]:
            with self.subTest(command=case["command"]):
                verdict = safety.review_powershell(case["command"], bash=case["bash"])
                self.assertEqual(verdict.action, "deny")
                self.assertEqual(verdict.reason, worded(WHY[case["rule"]]))

    def test_allow_cases_are_not_refused(self):
        for case in CASES["allow"]:
            with self.subTest(command=case["command"]):
                verdict = safety.review_powershell(case["command"], bash=case["bash"])
                self.assertNotEqual(verdict.action, "deny", verdict.reason)

    def test_the_tool_gate_applies_the_same_list_to_both_shells(self):
        for tool in ("PowerShell", "Bash"):
            with self.subTest(tool=tool):
                verdict = safety.review_tool(tool, {"command": "vssadmin delete shadows /all"})
                self.assertEqual(verdict.action, "deny")
                self.assertEqual(verdict.reason, WHY["backups"])

    def test_obfuscated_spellings_are_read_before_the_rules(self):
        for command in ("v`ssadmin delete shadows /all", "vss''admin delete shadows /all"):
            with self.subTest(command=command):
                self.assertEqual(safety.review_powershell(command).reason, WHY["backups"])


if __name__ == "__main__":
    unittest.main()
