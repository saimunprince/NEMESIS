"""rules_table.py: the engine reads the app's one rule table (S05 / T-047) and answers as the app does.

The app's answers are in rules_table_vectors.json (tools/gen-rules-table.js writes it from
electron/services/safety/rules.js; a Node test fails when it is stale).
"""

from __future__ import annotations

import json
import os
import tempfile
import unittest

from jarvis_voice import identity_gate, rules_table

VECTORS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "rules_table_vectors.json")


class RulesTableTest(unittest.TestCase):
    def test_same_answers_as_the_app(self) -> None:
        with open(VECTORS, encoding="utf-8") as handle:
            cases = json.load(handle)["cases"]
        self.assertGreater(len(cases), 500)
        for kind, origin, taint, workflow, risk, effect, level, dry in cases:
            with self.subTest(kind=kind, origin=origin, taint=taint, workflow=workflow, risk=risk):
                got = rules_table.decide(kind, origin=origin, taint=taint, workflow=workflow, risk=risk)
                self.assertEqual((got.effect, got.risk, got.dry_run), (effect, level, dry))

    def test_kinds_are_the_engine_kinds(self) -> None:
        table = rules_table.load()
        self.assertEqual(set(table["kinds"]), set(identity_gate.KINDS))
        for kind in table["kinds"]:
            self.assertEqual(set(table["rows"][kind]["effects"]), set(table["origins"]))

    def test_workflow_contract(self) -> None:
        # A workflow step carries {kind, risk}; dry-run for medium and high risk (owner, 19 Dec 2026).
        low = rules_table.decide("everyday", origin="local_voice", workflow=True, risk="low")
        self.assertFalse(low.dry_run)
        self.assertEqual(low.effect, "allow")
        medium = rules_table.decide("change_files", origin="local_voice", workflow=True, risk="medium")
        self.assertTrue(medium.dry_run)
        high = rules_table.decide("control_screen", origin="local_voice", workflow=True, risk="high")
        self.assertTrue(high.dry_run)
        self.assertEqual(high.effect, "confirm")
        # Scheduled background jobs never touch the screen.
        self.assertEqual(rules_table.decide("control_screen", origin="background", workflow=True).effect, "deny")

    def test_decide_all_same_answers_as_the_app(self) -> None:
        with open(VECTORS, encoding="utf-8") as handle:
            cases = json.load(handle)["all_cases"]
        self.assertGreater(len(cases), 40)
        for kinds, origin, taint, workflow, risk, effect, level, dry, kind in cases:
            with self.subTest(kinds=kinds, origin=origin, taint=taint, workflow=workflow, risk=risk):
                got = rules_table.decide_all(kinds, origin=origin, taint=taint, workflow=workflow, risk=risk)
                self.assertEqual((got.effect, got.risk, got.dry_run, got.kind), (effect, level, dry, kind))

    def test_decide_all_is_the_strictest(self) -> None:
        got = rules_table.decide_all(["everyday", "delete_files"], origin="local_typed")
        self.assertEqual(got.effect, "confirm")
        self.assertEqual(got.kind, "delete_files")
        self.assertEqual(rules_table.decide_all([], origin="local_typed").effect, "deny")
        # A bare string is one kind (as the app), not its letters.
        one = rules_table.decide_all("run_command", origin="local_typed")
        self.assertEqual((one.effect, one.kind), ("allow", "run_command"))
        self.assertEqual(rules_table.decide_all(None, origin="local_typed").effect, "deny")

    def test_no_table_denies(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            broken = os.path.join(folder, "rules_table.json")
            with open(broken, "w", encoding="utf-8") as handle:
                handle.write("{}")
            with self.assertRaises(ValueError):
                rules_table.load(broken)
        got = rules_table.decide("everyday", origin="local_typed", table={"broken": True})
        self.assertEqual(got.effect, "deny")


if __name__ == "__main__":
    unittest.main()
