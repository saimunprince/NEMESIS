"""Whisper hex tokens (whisper_tokens.py) and how offline_voice.transcribe reads results."""

from __future__ import annotations

import base64
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import numpy as np

from jarvis_voice import offline_voice, whisper_tokens


def hexes(*pieces: bytes) -> list[str]:
    return [piece.hex() for piece in pieces]


class TextFromTokensTests(unittest.TestCase):
    def test_split_bengali_letters_join(self):
        # "বাংলা": each letter is 3 bytes; cut the byte stream mid-letter into tokens.
        raw = " বাংলা".encode("utf-8")
        tokens = hexes(raw[:3], raw[3:5], raw[5:9], raw[9:])
        self.assertEqual(whisper_tokens.text_from_hex_tokens(tokens), "বাংলা")
        # sherpa-onnx's own per-token text loses the split letters.
        self.assertNotEqual(whisper_tokens.per_token_text(tokens), "বাংলা")

    def test_english_unchanged(self):
        words = [" Please", " open", " the", " settings", "."]
        tokens = hexes(*(word.encode() for word in words))
        old_text = " ".join("".join(words).split())
        self.assertEqual(whisper_tokens.text_from_hex_tokens(tokens), old_text)
        self.assertEqual(whisper_tokens.per_token_text(tokens), old_text)

    def test_not_hex_returns_none(self):
        self.assertIsNone(whisper_tokens.text_from_hex_tokens([" Hello", " world"]))
        self.assertIsNone(whisper_tokens.token_bytes(["abc"]))  # odd length is not hex

    def test_result_fallbacks(self):
        bn = SimpleNamespace(tokens=hexes("বা".encode()[:4], "বা".encode()[4:]), text="garbage")
        self.assertEqual(whisper_tokens.text_from_result(bn), "বা")
        plain = SimpleNamespace(tokens=[" Hello", " world"], text=" Hello  world ")
        self.assertEqual(whisper_tokens.text_from_result(plain), "Hello world")  # not hex -> text
        self.assertEqual(whisper_tokens.text_from_result(SimpleNamespace(tokens=[], text=" Hi ")), "Hi")
        self.assertEqual(whisper_tokens.text_from_result(SimpleNamespace(text="Hi")), "Hi")  # no tokens attribute
        # A model loaded with plain tokens: never read its tokens as hex ("be" would parse).
        self.assertEqual(whisper_tokens.text_from_result(SimpleNamespace(tokens=["be"], text="be"), hex_tokens=False), "be")


class HexTokensFileTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.source = self.dir / "model" / "base-tokens.txt"
        self.source.parent.mkdir()
        self.cache = self.dir / "cache"

    def write_source(self, pieces: list[bytes]) -> None:
        lines = [f"{base64.b64encode(piece).decode()} {i}" for i, piece in enumerate(pieces)]
        self.source.write_text("\n".join(lines) + "\n", encoding="utf-8")

    def read_tokens(self, path: Path) -> list[str]:
        return [base64.b64decode(line.split()[0]).decode() for line in path.read_text(encoding="utf-8").splitlines()]

    def test_made_once_in_cache(self):
        self.write_source([b" Hello", "বা".encode()[:4]])
        first = whisper_tokens.hex_tokens_file(self.source, self.cache)
        self.assertEqual(first.parent, self.cache)
        self.assertEqual(self.read_tokens(first), [b" Hello".hex(), "বা".encode()[:4].hex()])
        stamp = first.stat().st_mtime_ns
        self.assertEqual(whisper_tokens.hex_tokens_file(self.source, self.cache), first)
        self.assertEqual(first.stat().st_mtime_ns, stamp)  # reused, not rewritten

    def test_remade_when_source_changes(self):
        self.write_source([b"a"])
        first = whisper_tokens.hex_tokens_file(self.source, self.cache)
        self.write_source([b"a", b"bc"])
        info = self.source.stat()
        os.utime(self.source, ns=(info.st_atime_ns, info.st_mtime_ns + 5_000_000_000))
        second = whisper_tokens.hex_tokens_file(self.source, self.cache)
        self.assertNotEqual(first, second)
        self.assertFalse(first.exists())  # the old copy is cleaned up
        self.assertEqual(self.read_tokens(second), ["61", "6263"])

    def test_default_cache_is_temp_or_override(self):
        with mock.patch.dict(os.environ, {whisper_tokens.CACHE_ENV: ""}):
            self.assertEqual(whisper_tokens.default_cache_dir().parent, Path(tempfile.gettempdir()))
        with mock.patch.dict(os.environ, {whisper_tokens.CACHE_ENV: str(self.cache)}):
            self.assertEqual(whisper_tokens.default_cache_dir(), self.cache)


class FakeStream:
    def __init__(self, result):
        self.result = result

    def accept_waveform(self, rate, samples):
        pass


class FakeRecognizer:
    def __init__(self, result):
        self._result = result

    def create_stream(self):
        return FakeStream(self._result)

    def decode_stream(self, stream):
        pass


class TranscribeTests(unittest.TestCase):
    """transcribe() reads hex-token results by bytes, plain ones by result.text."""

    def setUp(self):
        self.pcm = (np.zeros(16000, dtype=np.int16) + 100).tobytes()
        self.key = ("stt", offline_voice._ears, "bn")
        self.addCleanup(offline_voice._models.pop, self.key, None)
        self.addCleanup(offline_voice._hex_models.discard, self.key)

    def install(self, result, hex_tokens: bool):
        offline_voice._models[self.key] = FakeRecognizer(result)
        if hex_tokens:
            offline_voice._hex_models.add(self.key)
        else:
            offline_voice._hex_models.discard(self.key)

    def test_hex_model_keeps_split_letters(self):
        raw = " আমি ভালো".encode("utf-8")
        self.install(SimpleNamespace(tokens=hexes(raw[:5], raw[5:11], raw[11:]), text="lost"), hex_tokens=True)
        self.assertEqual(offline_voice.transcribe(self.pcm, 16000, "bn"), "আমি ভালো")

    def test_plain_model_uses_text(self):
        self.install(SimpleNamespace(tokens=["be", "ad"], text=" bead "), hex_tokens=False)
        self.assertEqual(offline_voice.transcribe(self.pcm, 16000, "bn"), "bead")

    def test_non_speech_marker_still_dropped(self):
        self.install(SimpleNamespace(tokens=hexes(b" [BLANK_AUDIO]"), text=""), hex_tokens=True)
        self.assertEqual(offline_voice.transcribe(self.pcm, 16000, "bn"), "")

    def test_recognizer_falls_back_to_plain_tokens(self):
        # No hex copy possible (e.g. no writable temp): load with the plain tokens file.
        calls = {}

        class FakeSherpa:
            class OfflineRecognizer:
                @staticmethod
                def from_whisper(**kwargs):
                    calls.update(kwargs)
                    return "model"

        key = ("stt", offline_voice._ears, "en")
        self.addCleanup(offline_voice._models.pop, key, None)
        self.addCleanup(offline_voice._hex_models.discard, key)
        offline_voice._models.pop(key, None)
        paths = {"stt": {"encoder": "e", "decoder": "d", "tokens": "plain-tokens.txt"}}
        with mock.patch.dict("sys.modules", {"sherpa_onnx": FakeSherpa}), \
                mock.patch.object(offline_voice, "model_paths", return_value=paths), \
                mock.patch.object(offline_voice, "hex_tokens_file", side_effect=OSError("read-only")):
            self.assertEqual(offline_voice.recognizer("en"), "model")
        self.assertEqual(calls["tokens"], "plain-tokens.txt")
        self.assertNotIn(key, offline_voice._hex_models)

    def test_recognizer_uses_hex_tokens(self):
        calls = {}

        class FakeSherpa:
            class OfflineRecognizer:
                @staticmethod
                def from_whisper(**kwargs):
                    calls.update(kwargs)
                    return "model"

        key = ("stt", offline_voice._ears, "en")
        self.addCleanup(offline_voice._models.pop, key, None)
        self.addCleanup(offline_voice._hex_models.discard, key)
        offline_voice._models.pop(key, None)
        paths = {"stt": {"encoder": "e", "decoder": "d", "tokens": "plain-tokens.txt"}}
        with mock.patch.dict("sys.modules", {"sherpa_onnx": FakeSherpa}), \
                mock.patch.object(offline_voice, "model_paths", return_value=paths), \
                mock.patch.object(offline_voice, "hex_tokens_file", return_value=Path("hex.txt")):
            offline_voice.recognizer("en")
        self.assertEqual(calls["tokens"], "hex.txt")
        self.assertIn(key, offline_voice._hex_models)


if __name__ == "__main__":
    unittest.main()
