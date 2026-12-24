"""Clean-room black-box tests for host.py (group engine-b): one JSON object per stdout line."""

from __future__ import annotations

import io
import json
import threading
import unittest
from unittest import mock

from jarvis_voice import host, logcid


class EmitTest(unittest.TestCase):
    def capture(self, *calls):
        out = io.StringIO()
        with mock.patch("sys.stdout", out):
            for event, fields in calls:
                host.emit(event, **fields)
        return out.getvalue()

    def test_one_line_event_first(self):
        text = self.capture(("ready", {"port": 51234, "version": "0.1.0"}))
        self.assertTrue(text.endswith("\n"))
        self.assertEqual(text.count("\n"), 1)
        self.assertEqual(list(json.loads(text)), ["event", "port", "version"])

    def test_multiline_text_stays_one_line_and_unicode_is_raw(self):
        text = self.capture(("screen", {"phase": "start", "note": "line1\nline2 এখনই"}))
        self.assertEqual(text.count("\n"), 1)
        self.assertIn("এখনই", text)
        self.assertEqual(json.loads(text)["note"], "line1\nline2 এখনই")

    def test_cid_events(self):
        self.assertEqual(host.CID_EVENTS, frozenset({"security", "work", "task"}))
        self.assertNotIn("cid", json.loads(self.capture(("work", {"kind": "x"}))))
        with logcid.bind("v-abc123"):
            self.assertNotIn("cid", json.loads(self.capture(("visual", {"kind": "x"}))))
            self.assertEqual(json.loads(self.capture(("task", {"task": {"id": "t-1"}})))["cid"], "v-abc123")
        line = json.loads(self.capture(("task", {"task": {"id": "t 9<>"}})))
        self.assertEqual(line["cid"], "t9")
        self.assertNotIn("cid", json.loads(self.capture(("task", {"task": "nope"}))))

    def test_closed_pipe_is_silent(self):
        broken = mock.Mock()
        broken.write.side_effect = OSError("pipe closed")
        with mock.patch("sys.stdout", broken):
            host.emit("screen", phase="start")
        closed = io.StringIO()
        closed.close()
        with mock.patch("sys.stdout", closed):
            host.emit("screen", phase="start")  # ValueError swallowed

    def test_cid_failure_never_costs_the_event(self):
        with mock.patch.object(logcid, "current", side_effect=RuntimeError("x")):
            line = json.loads(self.capture(("security", {"kind": "k"})))
        self.assertEqual(line, {"event": "security", "kind": "k"})

    def test_threads_do_not_interleave(self):
        out = io.StringIO()
        with mock.patch("sys.stdout", out):
            threads = [threading.Thread(target=lambda i=i: [host.emit("run", n=i, pad="x" * 500) for _ in range(20)]) for i in range(8)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
        lines = out.getvalue().splitlines()
        self.assertEqual(len(lines), 160)
        for line in lines:
            json.loads(line)


if __name__ == "__main__":
    unittest.main()
