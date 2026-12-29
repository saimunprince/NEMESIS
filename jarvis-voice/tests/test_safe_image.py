"""Pillow 13.0.0 is flagged (CVE-2026-137940) with no fixed release: every picture whose bytes come
from outside is opened with a size cap, a short list of formats and a pixel cap, before any decode.

The three places: a chat-box attachment (gemini_relay._make_smaller), a picture the user points at
for editing (images._source_bytes), a picture model's answer (images.labelled_png).

Run (from jarvis-voice/):  python -m unittest tests.test_safe_image -v
"""

from __future__ import annotations

import io
import os
import shutil
import struct
import sys
import tempfile
import unittest
import zlib
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from jarvis_voice import gemini_relay, images, safe_image  # noqa: E402


def picture(fmt: str, size=(40, 30), mode="RGB") -> bytes:
    out = io.BytesIO()
    Image.new(mode, size, (200, 30, 30) if mode == "RGB" else None).save(out, fmt)
    return out.getvalue()


def png_claiming(width: int, height: int) -> bytes:
    """A small PNG whose header says it is width x height (the checksum is made right again)."""
    raw = bytearray(picture("PNG"))
    header = struct.pack(">II", width, height) + bytes(raw[24:29])
    raw[16:29] = header
    raw[29:33] = struct.pack(">I", zlib.crc32(b"IHDR" + header) & 0xFFFFFFFF)
    return bytes(raw)


class OpenOutside(unittest.TestCase):
    def test_the_three_everyday_formats_open(self):
        for fmt in ("PNG", "JPEG", "WEBP"):
            with safe_image.open_outside(picture(fmt)) as opened:
                self.assertEqual(opened.format, fmt)
                self.assertEqual(opened.size, (40, 30))

    def test_other_formats_are_never_tried(self):
        for fmt in ("TIFF", "BMP", "ICO", "GIF", "PPM", "TGA", "PCX"):
            with self.subTest(fmt=fmt), self.assertRaises(safe_image.UnsafeImage):
                safe_image.open_outside(picture(fmt))
        with safe_image.open_outside(picture("GIF"), formats=("GIF",)) as opened:
            self.assertEqual(opened.format, "GIF")

    def test_a_header_that_claims_too_many_pixels_is_refused_before_any_decode(self):
        huge, large, small, allowed = png_claiming(60000, 60000), png_claiming(9000, 9000), picture("PNG"), png_claiming(8000, 8000)
        with mock.patch.object(Image.Image, "load", side_effect=AssertionError("decoded")):
            with self.assertRaises(safe_image.UnsafeImage):
                safe_image.open_outside(huge)
            with self.assertRaises(safe_image.UnsafeImage):
                safe_image.open_outside(large)       # 81 MP: over the cap, under Pillow's own error
            with self.assertRaises(safe_image.UnsafeImage):
                safe_image.open_outside(small, max_pixels=100)
            with safe_image.open_outside(allowed) as opened:  # 64 MP: allowed (only the header is read here)
                self.assertEqual(opened.size, (8000, 8000))

    def test_too_many_bytes_and_things_that_are_not_pictures_are_refused(self):
        with self.assertRaises(safe_image.UnsafeImage):
            safe_image.open_outside(picture("PNG"), max_bytes=10)
        for junk in (b"", b"not a picture", b"\x89PNG\r\n\x1a\n" + b"\x00" * 40, None, "text", 5):
            with self.subTest(junk=junk), self.assertRaises(safe_image.UnsafeImage):
                safe_image.open_outside(junk)


class TheThreePlaces(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="jarvis-img-")
        self.addCleanup(shutil.rmtree, self.folder, True)

    def file(self, name: str, data: bytes) -> str:
        path = os.path.join(self.folder, name)
        with open(path, "wb") as handle:
            handle.write(data)
        return path

    def test_an_attachment_is_shrunk_only_through_the_limits(self):
        big = picture("PNG", (3000, 2000))
        data, mime = gemini_relay._make_smaller(big, "image/png")
        self.assertEqual(mime, "image/jpeg")
        with Image.open(io.BytesIO(data)) as small:
            self.assertLessEqual(max(small.size), gemini_relay.ATTACH_EDGE)
        ok = picture("PNG")
        self.assertEqual(gemini_relay._make_smaller(ok, "image/png"), (ok, "image/png"))
        # Not one of the allowed formats, or too many pixels claimed: handed on as it is, never decoded here.
        for odd in (picture("TIFF", (3000, 2000)), picture("BMP", (3000, 2000)), png_claiming(60000, 60000), png_claiming(9000, 9000)):
            with mock.patch.object(Image, "open", wraps=Image.open) as opened, \
                    mock.patch.object(Image.Image, "convert", side_effect=AssertionError("decoded")) as decoded:
                self.assertEqual(gemini_relay._make_smaller(odd, "image/png"), (odd, "image/png"))
            decoded.assert_not_called()
            self.assertTrue(opened.call_args_list)
            for call in opened.call_args_list:   # Pillow was only asked for the allowed decoders
                self.assertEqual(sorted(call.kwargs.get("formats") or ()), ["JPEG", "PNG", "WEBP"])

    def test_a_picture_to_edit_is_read_only_through_the_limits(self):
        good = self.file("a.png", picture("PNG"))
        self.assertEqual(images._source_bytes(good, "image/png"), (picture("PNG"), "image/png"))
        large = self.file("b.jpg", picture("JPEG", (3000, 2500)))
        data, mime = images._source_bytes(large, "image/jpeg")
        with Image.open(io.BytesIO(data)) as small:
            self.assertLessEqual(max(small.size), images.SOURCE_EDGE)
        for name, data in (("tiff-named.png", picture("TIFF")), ("bmp-named.jpg", picture("BMP")), ("ico-named.webp", picture("ICO")),
                           ("bomb.png", png_claiming(60000, 60000)), ("big.png", png_claiming(9000, 9000))):
            path = self.file(name, data)
            with self.subTest(name=name), mock.patch.object(Image.Image, "load", side_effect=AssertionError("decoded")) as decoded:
                with self.assertRaises(images.ImageError):
                    images._source_bytes(path, "image/png")
                decoded.assert_not_called()
        with mock.patch.object(images, "MAX_SOURCE_BYTES", 10), self.assertRaises(images.ImageError):
            images._source_bytes(good, "image/png")    # the file grew after its size was checked

    def test_a_models_answer_is_read_only_through_the_limits(self):
        png = images.labelled_png(picture("JPEG"), prompt="a red square", model="m")
        path = self.file("out.png", png)
        self.assertTrue(images.is_labelled(path))
        for odd in (picture("TIFF"), picture("BMP"), picture("GIF"), png_claiming(60000, 60000), png_claiming(9000, 9000), b"junk"):
            with mock.patch.object(Image.Image, "load", side_effect=AssertionError("decoded")) as decoded:
                with self.assertRaises(images.ImageError):
                    images.labelled_png(odd, prompt="x", model="m")
                decoded.assert_not_called()
        plain = picture("PNG")
        with mock.patch.object(images, "MAX_ANSWER_BYTES", 10), self.assertRaises(images.ImageError):
            images.labelled_png(plain, prompt="x", model="m")

    def test_the_label_check_reads_png_only(self):
        self.assertFalse(images.is_labelled(self.file("plain.png", picture("PNG"))))
        with self.assertRaises(Exception):
            images.is_labelled(self.file("tiff.png", picture("TIFF")))


if __name__ == "__main__":
    unittest.main()
