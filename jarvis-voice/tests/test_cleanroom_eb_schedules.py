"""Clean-room black-box tests for schedules.py (group engine-b): constants, the read-only harness
file, one-shot times, the `who` store. Temp folders only."""

from __future__ import annotations

import datetime as dt
import json
import os
import tempfile
import unittest
from unittest import mock

from jarvis_voice import schedules


class ConstantsTest(unittest.TestCase):
    def test_names(self):
        self.assertEqual(schedules.SCHEDULE_TOOLS, ("CronCreate", "CronList", "CronDelete"))
        self.assertEqual(schedules.LABELS, {
            "CronCreate": "Setting a reminder",
            "CronList": "Checking your reminders",
            "CronDelete": "Removing a reminder",
        })
        self.assertEqual(schedules.FILE_PARTS, (".claude", "scheduled_tasks.json"))
        self.assertEqual(schedules.MAX_FILE_BYTES, 1024 * 1024)
        self.assertEqual(schedules.HOLD_SECS, 7200)
        self.assertEqual(schedules.WHO_FILE, "identity_schedules.json")
        self.assertEqual((schedules.WHO_HEAD_CHARS, schedules.WHO_MAX_ENTRIES, schedules.WHO_MIN_INSIDE_CHARS), (120, 200, 4))
        self.assertEqual(schedules.WHO_KEEP_SECS, 400 * 86400)

    def test_file_path_without_cwd_is_home(self):
        self.assertEqual(schedules.file_path(""), os.path.join(os.path.expanduser("~"), ".claude", "scheduled_tasks.json"))


class ReadTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        os.makedirs(os.path.join(self.dir.name, ".claude"))

    def write(self, data):
        with open(schedules.file_path(self.dir.name), "w", encoding="utf-8") as handle:
            handle.write(data if isinstance(data, str) else json.dumps(data))

    def test_shapes(self):
        self.write({"tasks": [
            {"id": "a", "cron": "0 9 * * *", "prompt": "p", "recurring": 1, "createdAt": True},
            {"id": "b", "cron": "5 4 3 2 *", "prompt": "q", "recurring": True, "createdAt": 1500},
            "junk", {"id": 3, "cron": "x", "prompt": "y"},
        ]})
        jobs = schedules.read(self.dir.name)
        self.assertEqual(jobs, [
            {"id": "a", "cron": "0 9 * * *", "prompt": "p", "recurring": False, "created_at": 0.0},
            {"id": "b", "cron": "5 4 3 2 *", "prompt": "q", "recurring": True, "created_at": 1.5},
        ])

    def test_not_a_dict(self):
        self.write([1, 2])
        self.assertEqual(schedules.read(self.dir.name), [])
        self.write({"tasks": "x"})
        self.assertEqual(schedules.read(self.dir.name), [])


class OneShotTest(unittest.TestCase):
    def test_bad_shapes(self):
        for cron in ("", "0 9 * *", "0 9 1 1 1", "*/5 9 1 1 *", "0 9 1-3 1 *", None):
            self.assertIsNone(schedules.one_shot_time(cron, 0))

    def test_never_valid_date(self):
        self.assertIsNone(schedules.one_shot_time("0 9 31 11 *", dt.datetime(2026, 1, 1).timestamp()))

    def test_due_within_window(self):
        with tempfile.TemporaryDirectory() as folder:
            os.makedirs(os.path.join(folder, ".claude"))
            created = dt.datetime(2026, 3, 1, 8, 0)
            fire = dt.datetime(2026, 3, 1, 9, 0).timestamp()
            with open(schedules.file_path(folder), "w", encoding="utf-8") as handle:
                json.dump({"tasks": [{"id": "x", "cron": "0 9 1 3 *", "prompt": "p", "createdAt": created.timestamp() * 1000}]}, handle)
            self.assertTrue(schedules.due_within(folder, 3600, now=fire - 3600))
            self.assertFalse(schedules.due_within(folder, 3599, now=fire - 3600))
            self.assertTrue(schedules.due_within(folder, 0, now=fire + 59))
            self.assertFalse(schedules.due_within(folder, 0, now=fire + 61))


class WhoStoreTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.root = self.dir.name

    def test_path(self):
        self.assertEqual(schedules.who_path(self.root), os.path.join(self.root, "identity_schedules.json"))
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": self.root}):
            self.assertEqual(schedules.who_path(), os.path.join(self.root, "identity_schedules.json"))
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": "  "}):
            self.assertEqual(schedules.who_path(), os.path.join(tempfile.gettempdir(), "jarvis-voice-agent", "identity_schedules.json"))

    def test_empty_prompt_is_not_kept(self):
        self.assertFalse(schedules.keep_who("   ", "", "p", root=self.root))
        self.assertEqual(schedules.who_for("", root=self.root), "")
        self.assertEqual(schedules.who_in("", root=self.root), "")

    def test_written_shape(self):
        self.assertTrue(schedules.keep_who("  call   mum  ", "0 9 * * *", "p1", root=self.root, now=10.0))
        with open(schedules.who_path(self.root), encoding="utf-8") as handle:
            data = json.load(handle)
        self.assertEqual(data, {"schedules": [{"head": "call mum", "cron": "0 9 * * *", "who": "p1", "at": 10.0}]})
        self.assertEqual(schedules.who_for("call mum", root=self.root, now=11.0), "p1")

    def test_cap_and_expiry(self):
        for i in range(schedules.WHO_MAX_ENTRIES + 5):
            schedules.keep_who(f"prompt {i}", "", f"p{i}", root=self.root, now=100.0 + i)
        with open(schedules.who_path(self.root), encoding="utf-8") as handle:
            entries = json.load(handle)["schedules"]
        self.assertEqual(len(entries), schedules.WHO_MAX_ENTRIES)
        self.assertEqual(entries[0]["head"], "prompt 5")
        late = 100.0 + schedules.WHO_KEEP_SECS + 1000
        schedules.keep_who("new", "", "pn", root=self.root, now=late)
        with open(schedules.who_path(self.root), encoding="utf-8") as handle:
            self.assertEqual([e["head"] for e in json.load(handle)["schedules"]], ["new"])

    def test_short_heads_must_equal(self):
        schedules.keep_who("go", "", "p1", root=self.root, now=1.0)
        self.assertEqual(schedules.who_in("let us go now", root=self.root, now=2.0), "")
        self.assertEqual(schedules.who_in("go", root=self.root, now=2.0), "p1")

    def test_head_is_cut_to_120(self):
        long = "x" * 300
        schedules.keep_who(long, "", "p1", root=self.root, now=1.0)
        self.assertEqual(schedules.who_for("x" * 120 + "different tail", root=self.root, now=2.0), "p1")

    def test_broken_store_reads_empty(self):
        with open(schedules.who_path(self.root), "w", encoding="utf-8") as handle:
            handle.write("{not json")
        self.assertEqual(schedules.who_for("a", root=self.root), "")
        self.assertTrue(schedules.keep_who("a", "", "p", root=self.root, now=1.0))


if __name__ == "__main__":
    unittest.main()
