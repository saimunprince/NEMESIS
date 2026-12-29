"""N9: a fault inside the outbound-data guard is a finding of its own, not "nothing found".

outbound.check is only called when [agent] outbound_guard is on (agent.py). Before, any exception
inside it returned "" and the call went out unasked. Now it returns outbound.UNCHECKED, which asks,
and the log line carries the fault's kind and the tool's name, never the arguments.

Run (from jarvis-voice/):  python -m unittest tests.test_outbound_fail_closed -v
"""

from __future__ import annotations

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from loguru import logger  # noqa: E402

from jarvis_voice import outbound  # noqa: E402

MARK = "zq-private-text-zq"


class FaultInsideTheGuard(unittest.TestCase):
    def test_a_fault_while_reading_the_arguments_is_a_finding(self):
        with mock.patch.object(outbound, "_walk", side_effect=RuntimeError(MARK)):
            self.assertEqual(outbound.check("WebFetch", {"url": "https://example.com/" + MARK}), outbound.UNCHECKED)

    def test_a_fault_while_classifying_the_tool_is_a_finding(self):
        with mock.patch.object(outbound, "reaches_outside", side_effect=ValueError(MARK)):
            self.assertEqual(outbound.check("WebFetch", {"url": "https://example.com/"}), outbound.UNCHECKED)

    def test_a_fault_in_the_pieces_check_is_a_finding(self):
        with mock.patch.object(outbound, "_pieces", side_effect=KeyError(MARK)):
            self.assertEqual(outbound.check("WebFetch", {"url": "https://example.com/"}), outbound.UNCHECKED)

    def test_the_log_line_has_no_argument_text(self):
        lines: list[str] = []
        sink = logger.add(lambda message: lines.append(str(message)), level="DEBUG")
        try:
            with mock.patch.object(outbound, "_walk", side_effect=RuntimeError(MARK)):
                outbound.check("WebFetch", {"url": "https://example.com/" + MARK})
        finally:
            logger.remove(sink)
        text = "".join(lines)
        self.assertIn("WebFetch", text)
        self.assertIn("RuntimeError", text)
        self.assertNotIn(MARK, text)

    def test_the_question_names_the_tool_and_not_the_data(self):
        text = outbound.summary("WebFetch", outbound.UNCHECKED)
        self.assertIn("WebFetch", text)
        self.assertIn(outbound.UNCHECKED, text)
        self.assertNotIn(MARK, text)

    def test_ordinary_calls_still_find_nothing(self):
        self.assertEqual(outbound.check("WebFetch", {"url": "https://example.com/news?id=4"}), "")
        self.assertEqual(outbound.check("Read", {"file_path": "C:\\a.txt"}), "")
        self.assertEqual(outbound.check("WebFetch", None), "")


if __name__ == "__main__":
    unittest.main()
