"""Every Google client the engine makes names the v1beta API.

google-genai 3 defaults to v1, which serves neither the Gemini Live models nor the
preview ones: the spoken voice then fails with "server rejected WebSocket connection:
HTTP 404" (seen 19 Dec 2026, after the move to google-genai 3.11). pipecat pins v1beta
for its own Google services (pipecat/services/google/utils.py); these are ours.
"""

import ast
import pathlib
import unittest

PACKAGE = pathlib.Path(__file__).resolve().parents[1] / "jarvis_voice"


def _client_calls():
    for path in sorted(PACKAGE.glob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "Client":
                base = node.func.value
                if isinstance(base, ast.Name) and base.id == "genai":
                    yield path.name, node


class GeminiApiVersionTest(unittest.TestCase):
    def test_every_client_names_v1beta(self):
        calls = list(_client_calls())
        self.assertGreaterEqual(len(calls), 4)
        for name, call in calls:
            with self.subTest(file=name, line=call.lineno):
                options = next((k.value for k in call.keywords if k.arg == "http_options"), None)
                self.assertIsNotNone(options, "no http_options")
                version = next((k.value for k in getattr(options, "keywords", []) if k.arg == "api_version"), None)
                self.assertIsInstance(version, ast.Constant, "no api_version")
                self.assertEqual(version.value, "v1beta")

    def test_speech_client_really_uses_v1beta(self):
        from jarvis_voice.tts_gemini import speech_client

        client = speech_client("AIzaFAKE-test-key-not-real")
        self.assertEqual(client._api_client._http_options.api_version, "v1beta")


if __name__ == "__main__":
    unittest.main()
