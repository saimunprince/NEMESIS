"""The engine's memory save masks a secret and keeps the rest of the line, as the app does.

jarvis_voice/memory_secrets.py is a port of electron/services/memory/secrets.js. The sample lines
in tests/fixtures/memory_secret_samples.json carry the app's own output (written by the JavaScript
rule); this file and tests/node/memory-secrets-engine-parity.test.js both read them, so the two
sides stay the same.

Run (from jarvis-voice/):  python -m unittest tests.test_memory_secrets -v
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import lean, memory_secrets  # noqa: E402

SAMPLES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "memory_secret_samples.json")


def samples() -> list[dict]:
    with open(SAMPLES, encoding="utf-8") as handle:
        return json.load(handle)


class TheSameRuleAsTheApp(unittest.TestCase):
    def test_every_sample_line_gives_the_apps_output(self):
        rows = samples()
        self.assertGreater(len(rows), 150)
        self.assertGreater(sum(1 for row in rows if row["kinds"]), 80)
        for row in rows:
            with self.subTest(line=row["line"][:80]):
                text, kinds = memory_secrets.redact_secrets(row["line"])
                self.assertEqual(text, row["text"])
                self.assertEqual(kinds, row["kinds"])

    def test_masking_twice_changes_nothing(self):
        for row in samples():
            if row["kinds"]:
                self.assertEqual(memory_secrets.redact_secrets(row["text"])[0], row["text"])

    def test_odd_input(self):
        for value in (None, "", 5, ["x"]):
            self.assertEqual(memory_secrets.redact_secrets(value), ("", []))
            self.assertFalse(memory_secrets.has_secret(value))
        self.assertTrue(memory_secrets.has_secret("my otp is 482913"))


class TheMemorySaveMasksAndKeeps(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="jarvis-mem-")
        self.addCleanup(shutil.rmtree, self.folder, True)

    def saved(self) -> str:
        return "".join(path.read_text(encoding="utf-8") for path in sorted(Path(self.folder).iterdir()))

    def test_a_line_with_a_secret_is_saved_with_the_secret_masked(self):
        for fact, secret, kept in (
            ("Their bank PIN is 4821 and their sister is Mina.", "4821", "their sister is Mina"),
            ("Their password is hunter2.", "hunter2", "Their password is [redacted password]."),
            ("Their OTP is 4411.", "4411", "Their OTP is [redacted otp]."),
            ("Their card is 4111 1111 1111 1111.", "4111", "Their card is [redacted card]."),
            ("amar pin ta holo 4821, ar amar priyo rong nil", "4821", "ar amar priyo rong nil"),
        ):
            with self.subTest(fact=fact):
                ok, text = lean.save_memory(self.folder, fact)
                self.assertTrue(ok, text)
                self.assertNotIn(secret, text)
                self.assertIn(kept, text)
                self.assertEqual(text, "Saved to memory: " + memory_secrets.redact_secrets(fact)[0])
                self.assertNotIn(secret, self.saved())
                self.assertIn(kept, self.saved())

    def test_the_stored_line_is_the_apps_line_for_every_masked_sample(self):
        for index, row in enumerate(samples()):
            line = " ".join(row["line"].split())
            if not row["kinds"] or len(line) > lean.MAX_FACT_CHARS or line != row["line"]:
                continue
            folder = os.path.join(self.folder, str(index))
            ok, text = lean.save_memory(folder, line)
            with self.subTest(line=line[:80]):
                if ok:
                    self.assertEqual(text, "Saved to memory: " + row["text"])
                    self.assertIn(f"— {row['text']}\n", Path(folder, "MEMORY.md").read_text(encoding="utf-8"))
                else:  # only a secret, or a long run of digits left: nothing is kept (the app: "secret_only")
                    self.assertIn("never go into memory", text)
                    self.assertFalse(os.path.exists(folder) and os.listdir(folder))

    def test_a_line_that_is_only_a_secret_is_not_saved(self):
        for fact in ("4111 1111 1111 1111", "sk-ant-abc123def456ghi789jkl012mno345"):
            ok, text = lean.save_memory(self.folder, fact)
            self.assertFalse(ok, fact)
            self.assertIn("never go into memory", text)
        self.assertEqual(os.listdir(self.folder), [])

    def test_what_the_old_check_refused_and_the_apps_rule_does_not_mask_is_still_refused(self):
        for fact in ("Their password hint is the name of their first dog.", "They forgot their password last week.",
                     "Their number is 1234 5678 9012 3456 7.", "Their OTP is 4411 and the other number is 123456789012345."):
            ok, text = lean.save_memory(self.folder, fact)
            self.assertFalse(ok, fact)
            self.assertIn("never go into memory", text)
        self.assertEqual(os.listdir(self.folder), [])

    def test_ordinary_lines_are_saved_as_written(self):
        for fact in ("They like tea.", "Their phone number is 01711000000.", "They were born in 1994.",
                     "Their order number is 48213377.", "পোস্টাল কোড ১২০৭"):
            ok, text = lean.save_memory(self.folder, fact)
            self.assertTrue(ok, fact)
            self.assertEqual(text, f"Saved to memory: {fact}")


class ASecondSecretLeftUnmasked(unittest.TestCase):
    def test_a_line_that_still_names_an_unmasked_password_is_refused_whole(self):
        refused = "Their wifi password is correct horse battery staple and the key is sk-ant-abc123def456ghi789jkl012mno345"
        self.assertEqual(lean._without_secrets(refused), "")
        self.assertEqual(lean._without_secrets("The cvv they use and the key is sk-ant-abc123def456ghi789jkl012mno345"), "")

    def test_a_masked_password_with_the_rest_of_the_line_is_kept(self):
        self.assertEqual(lean._without_secrets("Their password is hunter2 and they like tea"), "Their password is [redacted password] and they like tea")
        self.assertEqual(lean._without_secrets("The otp is 482913 for the bank"), "The otp is [redacted otp] for the bank")


if __name__ == "__main__":
    unittest.main()
