"""Plan F9: the same turn id sent twice runs once, including across an engine restart."""
import os
import tempfile
import time
import unittest
from unittest import mock

from jarvis_voice import receipts


class ReceiptsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        env = mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": tmp.name})
        env.start()
        self.addCleanup(env.stop)
        receipts.close()
        self.addCleanup(receipts.close)

    def test_first_runs_repeat_gets_the_first_answer(self):
        self.assertIsNone(receipts.claim("work", "turn-abc123"))
        receipts.finish("work", "turn-abc123", {"ok": True, "task": "t1"})
        self.assertEqual(receipts.claim("work", "turn-abc123"), {"ok": True, "task": "t1", "repeat": True})

    def test_kept_across_a_restart(self):
        self.assertIsNone(receipts.claim("work", "turn-restart1"))
        receipts.finish("work", "turn-restart1", {"ok": True, "task": "t9"})
        receipts.close()  # the engine process ends; a new one opens the same file
        self.assertEqual(receipts.claim("work", "turn-restart1")["task"], "t9")

    def test_a_running_request_is_not_started_twice(self):
        self.assertIsNone(receipts.claim("work", "turn-running"))
        self.assertEqual(receipts.claim("work", "turn-running"), {"ok": True, "repeat": True, "pending": True})

    def test_a_lost_claim_runs_again_after_a_while(self):
        self.assertIsNone(receipts.claim("work", "turn-lost-1"))
        later = time.time() + receipts.PENDING_SECONDS + 5
        with mock.patch.object(receipts.time, "time", return_value=later):
            self.assertIsNone(receipts.claim("work", "turn-lost-1"))

    def test_a_failed_request_is_released(self):
        self.assertIsNone(receipts.claim("work", "turn-failed"))
        receipts.release("work", "turn-failed")
        self.assertIsNone(receipts.claim("work", "turn-failed"))

    def test_kinds_are_separate_and_no_id_means_no_receipt(self):
        self.assertIsNone(receipts.claim("turn-start", "turn-same-id"))
        self.assertIsNone(receipts.claim("turn-end", "turn-same-id"))
        self.assertIsNone(receipts.claim("work", ""))
        self.assertIsNone(receipts.claim("work", ""))

    def test_ids_are_checked(self):
        self.assertEqual(receipts.valid_id("task-1a2b3c4d"), "task-1a2b3c4d")
        for bad in (None, 5, "short", "has space here", "x" * 65, "a/b/c/d/e/f"):
            self.assertEqual(receipts.valid_id(bad), "")

    def test_without_a_home_everything_runs(self):
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": ""}):
            receipts.close()
            self.assertIsNone(receipts.claim("work", "turn-nohome1"))
            self.assertIsNone(receipts.claim("work", "turn-nohome1"))
