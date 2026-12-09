# Ported from the owner's red-hawk repo (tests/test_lessons.py), adapted to unittest and to JARVIS's rules.
"""lessons.py: store / de-duplicate / decay / retrieve / inject, with no brain call.

Run (from jarvis-voice/):  python -m unittest tests.test_lessons -v
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import lessons as L  # noqa: E402

DAY = 86400.0
T0 = 1_800_000_000.0


class LessonsCase(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="jarvis-lessons-")

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def stored(self):
        with open(os.path.join(self.dir, "lessons.json"), encoding="utf-8") as handle:
            return json.load(handle)["lessons"]

    def write_settings(self, **values):
        with open(os.path.join(self.dir, "settings.json"), "w", encoding="utf-8") as handle:
            json.dump(values, handle)


class Classify(unittest.TestCase):
    def test_tool_failures_get_a_kind(self):
        cases = {
            "File not found": "not_found",
            "ENOENT: no such file or directory, open 'C:\\x.txt'": "not_found",
            "Only files in your user folders (Documents, Desktop, Downloads ...) or imported folders can be used.": "refused",
            "The file is too large (40 MB; the limit is 25 MB).": "too_large",
            "web_search did not finish in time. Do not retry it right now": "timeout",
            "manage_notes was called with bad arguments: title is required": "bad_args",
            "show_screen is not available in this interface yet.": "unsupported",
            "No mail or calendar account is connected.": "not_connected",
        }
        for text, kind in cases.items():
            self.assertEqual(L.classify(text), kind, text)

    def test_provider_wording_comes_from_errors_py(self):
        self.assertEqual(L.classify("429 Too Many Requests"), "rate_limit")
        self.assertEqual(L.classify("getaddrinfo ENOTFOUND api.example.com"), "network")
        self.assertEqual(L.classify("API key not valid. Please pass a valid API key."), "key")

    def test_choices_and_noise_are_not_lessons(self):
        for text in ("The user did not approve it on screen, so it was NOT done.",
                     "Jarvis is locked; nothing was read or changed.",
                     "stopped by the user", "", "   ", "something odd happened"):
            self.assertIsNone(L.classify(text), text)

    def test_lesson_text_has_only_the_tool_name(self):
        for kind, template in L.LESSONS.items():
            text = template.format(tool="read_mail")
            self.assertIn("read_mail", text, kind)
            self.assertLessEqual(len(text.split()), 40, kind)


class StoreDedupDecay(LessonsCase):
    def test_store_dedupe_retrieve_inject(self):
        first = L.record("Glob", "No such file or directory: C:\\Users\\me\\secret plan.docx", where=self.dir, now=T0)
        self.assertIsNotNone(first)
        # Same tool + same kind (other words) → the same lesson, counted twice.
        again = L.record("Glob", "path does not exist", where=self.dir, now=T0 + 60)
        self.assertEqual(again.count, 2)
        L.record("web_search", "web_search did not finish in time.", where=self.dir, now=T0 + 120)
        rows = self.stored()
        self.assertEqual(len(rows), 2)
        # Nothing of the error text (file names, the user's words) is stored.
        self.assertNotIn("secret", json.dumps(rows))
        self.assertNotIn("Users", json.dumps(rows))

        found = L.relevant("can you find the folder with my files", where=self.dir, now=T0 + 200)
        self.assertTrue(found)
        self.assertEqual(found[0].tool, "Glob")

        shown: set[str] = set()
        note = L.note_for("find that file again", shown, where=self.dir, now=T0 + 200)
        self.assertIn("lessons from earlier tool failures", note)
        self.assertIn("check the exact name or path first", note)
        # Once per session: the same lesson does not ride along twice.
        self.assertEqual(L.note_for("find that file again", shown, where=self.dir, now=T0 + 300), "")

    def test_empty_when_no_lessons(self):
        self.assertEqual(L.relevant("anything", where=self.dir), [])
        self.assertEqual(L.note_for("anything", set(), where=self.dir), "")

    def test_choices_are_never_stored(self):
        self.assertIsNone(L.record("send_mail", "The user did not approve it on screen, so it was NOT done.", where=self.dir, now=T0))
        self.assertFalse(os.path.exists(os.path.join(self.dir, "lessons.json")))

    def test_bad_tool_names_are_refused(self):
        self.assertIsNone(L.record("../../evil", "File not found", where=self.dir, now=T0))
        self.assertIsNone(L.record("", "File not found", where=self.dir, now=T0))

    def test_cap_keeps_the_strongest_and_the_newest(self):
        for i in range(L.MAX_LESSONS):
            for _ in range(3):
                L.record(f"tool_{i}", "File not found", where=self.dir, now=T0 + i)
        newest = L.record("brand_new", "File not found", where=self.dir, now=T0 + 1000)
        rows = self.stored()
        self.assertEqual(len(rows), L.MAX_LESSONS)
        self.assertIn(newest.tool, [row["tool"] for row in rows])

    def test_old_lessons_decay_and_are_forgotten(self):
        L.record("Read", "File not found", where=self.dir, now=T0)
        fresh = L.load(self.dir, now=T0)[0]
        self.assertAlmostEqual(fresh.weight(T0 + L.HALF_LIFE_DAYS * DAY), 0.5, places=3)
        self.assertEqual(L.load(self.dir, now=T0 + (L.FORGET_DAYS + 1) * DAY), [])

    def test_fresh_repeated_lesson_rides_along_without_word_overlap(self):
        L.record("web_search", "429 Too Many Requests", where=self.dir, now=T0)
        L.record("web_search", "429 Too Many Requests", where=self.dir, now=T0 + 10)
        picked = L.relevant("aaj ki khobor bolo", where=self.dir, now=T0 + 20)
        self.assertEqual([item.tool for item in picked], ["web_search"])
        # A single old one with no overlap does not.
        L.record("Read", "File not found", where=self.dir, now=T0)
        self.assertNotIn("Read", [item.tool for item in L.relevant("aaj ki khobor bolo", where=self.dir, now=T0 + 5 * DAY)])

    def test_broken_file_is_ignored_not_fatal(self):
        with open(os.path.join(self.dir, "lessons.json"), "w", encoding="utf-8") as handle:
            handle.write("{not json")
        self.assertEqual(L.load(self.dir, now=T0), [])
        self.assertIsNotNone(L.record("Read", "File not found", where=self.dir, now=T0))


class AppSwitch(LessonsCase):
    def test_on_by_default(self):
        self.assertTrue(L.enabled(self.dir))

    def test_off_stores_and_injects_nothing(self):
        L.record("Read", "File not found", where=self.dir, now=T0)
        self.write_settings(enabled=False)
        self.assertIsNone(L.record("Read", "File not found", where=self.dir, now=T0 + 1))
        self.assertEqual(L.note_for("read the file", set(), where=self.dir, now=T0 + 2), "")

    def test_clear_drops_lessons_held_from_before(self):
        L.record("Read", "File not found", where=self.dir, now=T0)
        # The app cleared (deleted the file is not needed: cleared_at alone hides older lessons).
        self.write_settings(enabled=True, cleared_at=int((T0 + 5) * 1000))
        self.assertEqual(L.load(self.dir, now=T0 + 10), [])
        again = L.record("Read", "File not found", where=self.dir, now=T0 + 10)
        self.assertEqual(again.count, 1)


if __name__ == "__main__":
    unittest.main()
