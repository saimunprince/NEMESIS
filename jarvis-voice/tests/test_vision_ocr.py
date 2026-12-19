"""Local OCR (vision/ocr.py).

Tesseract is checked with a stand-in program (nothing is started). Windows OCR runs for real on a
picture drawn here (no screen capture), and only where Windows has an OCR language pack.
"""

from __future__ import annotations

import os
import subprocess
import unittest
from unittest import mock

from PIL import Image, ImageDraw, ImageFont

from jarvis_voice.vision import ocr

TSV = (
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n"
    "1\t1\t0\t0\t0\t0\t0\t0\t400\t100\t-1\t\n"
    "4\t1\t1\t1\t1\t0\t10\t10\t200\t20\t-1\t\n"
    "5\t1\t1\t1\t1\t1\t10\t10\t60\t20\t96.1\tSave\n"
    "5\t1\t1\t1\t1\t2\t80\t12\t130\t18\t95.0\tchanges?\n"
    "5\t1\t1\t1\t2\t1\t10\t50\t40\t20\t91.0\tYes\n"
    "5\t1\t1\t1\t2\t2\t60\t50\t40\t20\t-1\t\n"
)


def rendered(lines, size=(1200, 260), font_size=32):
    image = Image.new("RGB", size, "white")
    draw = ImageDraw.Draw(image)
    try:
        font = ImageFont.truetype(os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", "arial.ttf"), font_size)
    except OSError:
        font = ImageFont.load_default()
    for index, text in enumerate(lines):
        draw.text((40, 30 + index * 100), text, fill="black", font=font)
    return image


class PureTests(unittest.TestCase):
    def test_parse_tsv_groups_words_into_lines(self) -> None:
        lines = ocr.parse_tsv(TSV)
        self.assertEqual([line.text for line in lines], ["Save changes?", "Yes"])
        self.assertEqual(lines[0].box, (10, 10, 210, 30))
        self.assertEqual(lines[0].words[1].box, (80, 12, 210, 30))

    def test_scale_for(self) -> None:
        self.assertEqual(ocr.scale_for(400, 100, 10000), ocr.UPSCALE_FACTOR)    # small: enlarged
        self.assertEqual(ocr.scale_for(1920, 1080, 10000), 1.0)
        self.assertEqual(ocr.scale_for(20000, 100, 10000), 0.5)                 # over the engine's limit

    def test_union(self) -> None:
        self.assertEqual(ocr.union([(5, 6, 10, 12), (1, 8, 7, 20)]), (1, 6, 10, 20))
        self.assertEqual(ocr.union([]), (0, 0, 0, 0))


class TesseractTests(unittest.TestCase):
    def test_picture_goes_on_stdin_and_nothing_to_disk(self) -> None:
        calls = []

        def runner(args, **kwargs):
            calls.append((args, kwargs))
            return subprocess.CompletedProcess(args, 0, TSV.encode("utf-8"), b"")

        engine = ocr.TesseractOcr(r"C:\tools\tesseract.exe", runner=runner)
        result = engine.recognize(Image.new("RGB", (1000, 400), "white"))
        args, kwargs = calls[0]
        self.assertEqual(args[:3], [r"C:\tools\tesseract.exe", "stdin", "stdout"])
        self.assertEqual(args[-1], "tsv")
        self.assertTrue(kwargs["input"].startswith(b"\x89PNG"))
        self.assertEqual(result.engine, "tesseract")
        self.assertEqual([line.text for line in result.lines], ["Save changes?", "Yes"])

    def test_small_picture_is_enlarged_and_boxes_come_back(self) -> None:
        sizes = []

        def runner(args, **kwargs):
            sizes.append(Image.open(__import__("io").BytesIO(kwargs["input"])).size)
            return subprocess.CompletedProcess(args, 0, TSV.encode("utf-8"), b"")

        result = ocr.TesseractOcr("t", runner=runner).recognize(Image.new("RGB", (300, 100)))
        self.assertEqual(sizes, [(600, 200)])
        self.assertEqual(result.lines[0].box, (5, 5, 105, 15))   # halved back

    def test_failure_is_a_plain_error(self) -> None:
        def runner(args, **kwargs):
            return subprocess.CompletedProcess(args, 1, b"", b"Error opening data file eng.traineddata\n")

        with self.assertRaises(ocr.OcrError) as caught:
            ocr.TesseractOcr("t", runner=runner).recognize(Image.new("RGB", (1000, 1000)))
        self.assertIn("traineddata", str(caught.exception))

    def test_missing_program(self) -> None:
        def runner(args, **kwargs):
            raise FileNotFoundError("no such file")

        with self.assertRaises(ocr.OcrUnavailable):
            ocr.TesseractOcr("t", runner=runner).recognize(Image.new("RGB", (1000, 1000)))


class BestEngineTests(unittest.TestCase):
    def tearDown(self) -> None:
        ocr.best_engine(refresh=True)

    def test_nothing_available_says_why(self) -> None:
        with mock.patch.object(ocr, "IS_WINDOWS", False), mock.patch.object(ocr, "tesseract_path", return_value=""):
            engine, why = ocr.best_engine(refresh=True)
        self.assertIsNone(engine)
        self.assertIn("Tesseract is not installed", why)

    def test_tesseract_when_windows_ocr_is_missing(self) -> None:
        with mock.patch.object(ocr, "IS_WINDOWS", False), mock.patch.object(ocr, "tesseract_path", return_value=r"C:\t.exe"):
            engine, why = ocr.best_engine(refresh=True)
        self.assertEqual((engine.name, engine.path, why), ("tesseract", r"C:\t.exe", ""))

    def test_windows_without_language_packs_falls_through(self) -> None:
        with mock.patch.object(ocr, "IS_WINDOWS", True), mock.patch.object(ocr._windows, "languages", return_value=[]), \
                mock.patch.object(ocr, "tesseract_path", return_value=""):
            engine, why = ocr.best_engine(refresh=True)
        self.assertIsNone(engine)
        self.assertIn("no OCR language pack", why)

    def test_the_answer_is_kept(self) -> None:
        with mock.patch.object(ocr, "IS_WINDOWS", False), mock.patch.object(ocr, "tesseract_path", return_value="") as path:
            ocr.best_engine(refresh=True)
            ocr.best_engine()
        self.assertEqual(path.call_count, 1)


def _windows_ocr_ready() -> bool:
    if os.name != "nt":
        return False
    try:
        return bool(ocr.WindowsOcr().languages())
    except Exception:  # noqa: BLE001
        return False


@unittest.skipUnless(_windows_ocr_ready(), "Windows OCR with a language pack is not on this PC")
class WindowsOcrTests(unittest.TestCase):
    """The real Windows.Media.Ocr, on a picture drawn here."""

    def test_reads_rendered_lines_with_boxes(self) -> None:
        engine = ocr.WindowsOcr()
        result = engine.recognize(rendered(["Invoice 2026 total 4,250.00", "Save changes before closing?"]))
        self.assertEqual(result.engine, "windows")
        texts = [line.text for line in result.lines]
        self.assertEqual(len(texts), 2, texts)
        self.assertIn("Invoice", texts[0])
        self.assertIn("4,250.00", texts[0])
        self.assertIn("Save changes before closing", texts[1])
        x0, y0, x1, y1 = result.lines[1].box
        self.assertTrue(30 <= x0 <= 60 and 120 <= y0 <= 150 and y1 <= 180 and x1 > 300, result.lines[1].box)

    def test_small_region_is_enlarged_and_boxes_stay_in_its_pixels(self) -> None:
        engine = ocr.WindowsOcr()
        result = engine.recognize(rendered(["OK Cancel"], size=(400, 100), font_size=20))
        self.assertTrue(any("Cancel" in line.text for line in result.lines), [line.text for line in result.lines])
        for line in result.lines:
            self.assertLessEqual(line.box[2], 400)
            self.assertLessEqual(line.box[3], 100)

    def test_empty_picture_has_no_lines(self) -> None:
        self.assertEqual(ocr.WindowsOcr().recognize(Image.new("RGB", (1000, 600), "white")).lines, ())

    def test_languages_and_unknown_language(self) -> None:
        engine = ocr.WindowsOcr()
        self.assertTrue(all("-" in tag or tag.isalpha() for tag in engine.languages()))
        with self.assertRaises(ocr.OcrUnavailable):
            engine.recognize(rendered(["x"]), language="xx-XX")


if __name__ == "__main__":
    unittest.main()
