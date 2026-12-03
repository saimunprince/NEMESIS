"""An Ollama context-window overflow is named as such and is not retried."""
import unittest

from jarvis_voice import errors


class ContextTooSmall(unittest.TestCase):
    TEXT = "request (15549 tokens) exceeds the available context size (8192 tokens), try increasing it"

    def test_named_and_permanent(self):
        self.assertEqual(errors.code_for(self.TEXT, "ollama", cloud=False), "ollama_context_too_small")
        self.assertTrue(errors.is_permanent(self.TEXT, cloud=False))
        self.assertFalse(errors.is_rate_limited(self.TEXT, cloud=False))

    def test_ordinary_quota_unchanged(self):
        self.assertEqual(errors.code_for("RESOURCE_EXHAUSTED quota", "gemini", cloud=False), "gemini_rate_limit")


if __name__ == "__main__":
    unittest.main()
