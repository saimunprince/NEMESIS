"""schedules.py: reading the harness's reminder file and the one-shot time helpers."""

from __future__ import annotations

import datetime as dt
import json
import os
import tempfile
import unittest

from jarvis_voice import schedules


def stamp(*args: int) -> float:
    return dt.datetime(*args).timestamp()


class OneShotTimeTests(unittest.TestCase):
    def test_same_year(self):
        created = stamp(2026, 2, 1, 10, 0)
        self.assertEqual(schedules.one_shot_time("30 14 28 2 *", created), stamp(2026, 2, 28, 14, 30))

    def test_date_already_passed_rolls_to_next_year(self):
        created = stamp(2026, 3, 1, 10, 0)
        self.assertEqual(schedules.one_shot_time("30 14 28 2 *", created), stamp(2027, 2, 28, 14, 30))

    def test_slightly_before_creation_counts_as_this_year(self):
        # The harness may fire up to 90 s early; a time 1 minute before creation is still this one.
        created = stamp(2026, 5, 10, 9, 1)
        self.assertEqual(schedules.one_shot_time("0 9 10 5 *", created), stamp(2026, 5, 10, 9, 0))

    def test_leap_day_skips_to_a_year_that_has_it(self):
        created = stamp(2026, 1, 1, 0, 0)
        # 2026 and 2027 have no 29 Feb: nothing within the two years tried.
        self.assertIsNone(schedules.one_shot_time("0 12 29 2 *", created))
        self.assertEqual(schedules.one_shot_time("0 12 29 2 *", stamp(2027, 6, 1, 0, 0)), stamp(2028, 2, 29, 12, 0))

    def test_recurring_shapes_are_not_one_shot(self):
        for cron in ("*/5 * * * *", "0 9 * * 1", "0 9 1-5 2 *", "30 14 28 2 1", "30 14 28 2", "", None):
            self.assertIsNone(schedules.one_shot_time(cron, stamp(2026, 1, 1, 0, 0)), cron)


class ReadAndDueTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.cwd = self.folder.name

    def write(self, data) -> None:
        path = schedules.file_path(self.cwd)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(data if isinstance(data, str) else json.dumps(data))

    def test_file_path(self):
        self.assertEqual(schedules.file_path(self.cwd), os.path.join(self.cwd, ".claude", "scheduled_tasks.json"))

    def test_missing_or_broken_file_is_empty(self):
        self.assertEqual(schedules.read(self.cwd), [])
        self.write("{broken")
        self.assertEqual(schedules.read(self.cwd), [])
        self.write({"tasks": "x"})
        self.assertEqual(schedules.read(self.cwd), [])

    def test_read_filters_and_converts(self):
        self.write({"tasks": [
            {"id": "a", "cron": "0 9 * * *", "prompt": "stand up", "recurring": True, "createdAt": 1_700_000_000_000},
            {"id": "b", "cron": "0 9 1 1 *", "prompt": "new year", "createdAt": True},
            {"id": 3, "cron": "x", "prompt": "bad id"},
            "junk",
        ]})
        jobs = schedules.read(self.cwd)
        self.assertEqual([job["id"] for job in jobs], ["a", "b"])
        self.assertTrue(jobs[0]["recurring"])
        self.assertEqual(jobs[0]["created_at"], 1_700_000_000.0)
        self.assertFalse(jobs[1]["recurring"])
        self.assertEqual(jobs[1]["created_at"], 0.0)  # a bool is not a timestamp

    def test_too_big_file_is_ignored(self):
        self.write({"tasks": [], "pad": "x" * (schedules.MAX_FILE_BYTES + 1)})
        self.assertEqual(schedules.read(self.cwd), [])

    def test_due_within(self):
        created = stamp(2026, 6, 1, 8, 0)
        now = stamp(2026, 6, 1, 9, 0)
        self.write({"tasks": [
            {"id": "soon", "cron": "30 9 1 6 *", "prompt": "tea", "createdAt": created * 1000},
            {"id": "daily", "cron": "0 9 * * *", "prompt": "x", "recurring": True, "createdAt": created * 1000},
        ]})
        self.assertTrue(schedules.due_within(self.cwd, 60 * 60, now=now))
        self.assertFalse(schedules.due_within(self.cwd, 10 * 60, now=now))
        # Just fired (within the last minute) still counts; long past does not.
        self.assertTrue(schedules.due_within(self.cwd, 0, now=stamp(2026, 6, 1, 9, 30, 30)))
        self.assertFalse(schedules.due_within(self.cwd, 0, now=stamp(2026, 6, 1, 9, 35)))

    def test_recurring_jobs_never_hold_the_conversation(self):
        self.write({"tasks": [{"id": "r", "cron": "30 9 1 6 *", "prompt": "x", "recurring": True, "createdAt": stamp(2026, 6, 1, 8, 0) * 1000}]})
        self.assertFalse(schedules.due_within(self.cwd, 24 * 3600, now=stamp(2026, 6, 1, 9, 0)))


if __name__ == "__main__":
    unittest.main()
