"""Intelligence plan I11 (attached.py): files attached in the chat box that Read cannot open.

Sound files are transcribed on this PC (a stand-in for the offline ears here: no model, no network),
tables, workbooks and slides are read locally, a PDF goes to a Gemini brain itself, and an attached
file taints the turn (SA-02). Everything is off until the app's switch is on."""

from __future__ import annotations

import asyncio
import base64
import os
import tempfile
import unittest
import wave
from pathlib import Path
from unittest import mock

import numpy as np

from jarvis_voice import attached, gemini_relay, taint

try:
    from tests.test_cov2_agent_start import BrainCase, agent, message_end, message_start, result, text_delta
except ImportError:  # run from inside tests/
    from test_cov2_agent_start import BrainCase, agent, message_end, message_start, result, text_delta  # type: ignore[no-redef]

HEAD = "[Attached from the chat box — open with your Read tool:"


def block(*paths: str) -> str:
    return f"look at these\n\n{HEAD}\n" + "\n".join(f"- {p}" for p in paths) + "]"


# A one-page PDF whose page says "Hello attached PDF" (Helvetica), written by hand.
def tiny_pdf() -> bytes:
    stream = b"BT /F1 12 Tf 72 720 Td (Hello attached PDF) Tj ET"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = b"%PDF-1.4\n"
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % number + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    out += b"".join(b"%010d 00000 n \n" % offset for offset in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)
    return out


class Files(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        attached.set_active(True)
        self.addCleanup(attached.set_active, False)

    def put(self, name: str, data: bytes | str) -> str:
        path = os.path.join(self.dir, name)
        with open(path, "wb") as handle:
            handle.write(data.encode("utf-8") if isinstance(data, str) else data)
        return path

    def wav(self, name: str, seconds: float, rate: int = 44_100) -> str:
        path = os.path.join(self.dir, name)
        samples = (np.sin(np.linspace(0, 440 * 2 * np.pi * seconds, int(rate * seconds))) * 8000).astype(np.int16)
        with wave.open(path, "wb") as out:
            out.setnchannels(2)
            out.setsampwidth(2)
            out.setframerate(rate)
            out.writeframes(np.repeat(samples, 2).tobytes())
        return path

    # ── the switch and the list of attached paths ────────────────────────────

    def test_off_by_default_nothing_is_said_or_read_but_the_path_is_known_for_the_taint_gate(self) -> None:
        attached.set_active(False)
        self.assertFalse(attached.active())
        path = self.put("a.csv", "x,y\n1,2\n")
        self.assertEqual(attached.note_message(block(path)), [path])
        self.assertTrue(attached.is_attached(path))
        self.assertEqual(attached.note_for(block(path)), "")
        with self.assertRaisesRegex(attached.AttachedError, "switched off"):
            attached.read(path)
        self.assertEqual(taint.source("Read", {"file_path": path}), taint.ATTACHED_FILE)

    def test_the_note_names_only_what_read_cannot_open(self) -> None:
        text = block("C:/x/talk.mp3", "C:/x/cat.png", "C:/x/plan.pdf", "C:/x/sales.xlsx", "C:/x/deck.pptx", "C:/x/rows.csv")
        note = attached.note_for(text)
        self.assertIn("read_attached_file", note)
        for name in ("talk.mp3", "sales.xlsx", "deck.pptx", "rows.csv"):
            self.assertIn(name, note)
        for name in ("cat.png", "plan.pdf"):
            self.assertNotIn(name, note)
        self.assertEqual(attached.note_for(block("C:/x/cat.png")), "")
        self.assertEqual(attached.note_for("no block here"), "")

    def test_the_kept_list_has_a_limit(self) -> None:
        for number in range(attached.MAX_KEPT + 5):
            attached.note_message(block(os.path.join(self.dir, f"{number}.csv")))
        self.assertFalse(attached.is_attached(os.path.join(self.dir, "0.csv")))
        self.assertTrue(attached.is_attached(os.path.join(self.dir, f"{attached.MAX_KEPT + 4}.csv")))

    # ── reading ──────────────────────────────────────────────────────────────

    def test_only_attached_files_are_read(self) -> None:
        path = self.put("rows.csv", "a,b\n")
        with self.assertRaisesRegex(attached.AttachedError, "Only files they attached"):
            attached.read(path)

    def test_other_kinds_stay_refused_with_a_reason(self) -> None:
        path = self.put("tool.exe", b"MZ")
        attached.note_message(block(path))
        with self.assertRaisesRegex(attached.AttachedError, "cannot be read here"):
            attached.read(path)

    def test_a_csv_and_a_tsv_come_back_as_rows(self) -> None:
        semi = self.put("prices.csv", "name;price\nTV;499\nRadio;25\n")
        tabs = self.put("stock.tsv", "item\tcount\nfan\t3\n")
        attached.note_message(block(semi, tabs))
        text = attached.read(semi)
        self.assertIn("name\tprice\nTV\t499\nRadio\t25", text)
        self.assertIn("item\tcount\nfan\t3", attached.read(tabs))

    def test_a_workbook_and_a_slide_deck_are_read_on_this_pc(self) -> None:
        from openpyxl import Workbook
        from pptx import Presentation

        book = Workbook()
        book.active.title = "Sales"
        book.active.append(["Month", "Total"])
        book.active.append(["Jan", 1200])
        sheet = os.path.join(self.dir, "sales.xlsx")
        book.save(sheet)
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[1])
        slide.shapes.title.text = "Plan for Q1"
        deck_path = os.path.join(self.dir, "deck.pptx")
        deck.save(deck_path)
        attached.note_message(block(sheet, deck_path))
        self.assertIn("## Sheet: Sales\nMonth\tTotal\nJan\t1200", attached.read(sheet))
        self.assertIn("## Slide 1\nPlan for Q1", attached.read(deck_path))

    def test_a_broken_workbook_is_refused_plainly(self) -> None:
        path = self.put("broken.xlsx", b"not a zip")
        attached.note_message(block(path))
        with self.assertRaisesRegex(attached.AttachedError, "could not be opened as an Excel file"):
            attached.read(path)

    def test_a_pdf_gives_its_text(self) -> None:
        path = self.put("note.pdf", tiny_pdf())
        attached.note_message(block(path))
        self.assertIn("Hello attached PDF", attached.read(path))

    # ── sound ────────────────────────────────────────────────────────────────

    def test_a_recording_is_transcribed_on_this_pc(self) -> None:
        path = self.wav("memo.wav", 2.0)
        attached.note_message(block(path))
        heard: list[tuple[int, int, str]] = []

        def ears(pcm: bytes, rate: int, language: str) -> str:
            heard.append((len(pcm), rate, language))
            return "  buy   milk tomorrow "

        text = attached.read(path, ears)
        self.assertEqual(len(heard), 1)
        size, rate, _language = heard[0]
        self.assertEqual(rate, 16_000)
        # Two seconds of stereo 44.1 kHz in, about two seconds of 16 kHz mono 16-bit out.
        self.assertAlmostEqual(size / 2 / 16_000, 2.0, delta=0.05)
        self.assertIn("memo.wav (0:02, transcribed on this PC)", text)
        self.assertTrue(text.endswith("buy milk tomorrow"))

    def test_too_long_or_too_large_a_recording_is_refused(self) -> None:
        path = self.wav("long.wav", 3.0)
        attached.note_message(block(path))
        with mock.patch.object(attached, "MAX_AUDIO_SECS", 1):
            with self.assertRaisesRegex(attached.AttachedError, "longer than 1 seconds"):
                attached.read(path, lambda *a: "never")
        with mock.patch.object(attached, "MAX_AUDIO_BYTES", 10):
            with self.assertRaisesRegex(attached.AttachedError, "larger than"):
                attached.read(path, lambda *a: "never")

    def test_without_the_offline_models_it_is_refused_never_sent_out(self) -> None:
        path = self.wav("memo.wav", 0.5)
        attached.note_message(block(path))
        with mock.patch.object(attached, "_ears_problem", lambda: "the offline speech models are not installed"):
            with self.assertRaisesRegex(attached.AttachedError, "not sent anywhere else"):
                attached.read(path)

    def test_local_only_mode_says_so(self) -> None:
        path = self.wav("memo.wav", 0.5)
        attached.note_message(block(path))
        with mock.patch.object(attached, "_local_only", lambda: True):
            self.assertIn("local-only mode", attached.read(path, lambda *a: "hi"))

    def test_a_file_with_no_sound_is_refused(self) -> None:
        path = self.put("empty.mp3", b"\x00" * 64)
        attached.note_message(block(path))
        with self.assertRaises(attached.AttachedError):
            attached.read(path, lambda *a: "never")

    def test_the_window_matches_the_offline_ears(self) -> None:
        from jarvis_voice import offline_voice

        self.assertEqual(attached.WINDOW_SECS, offline_voice.WHISPER_WINDOW_SECS)

    def test_a_long_recording_goes_to_the_ears_one_window_at_a_time(self) -> None:
        # Review finding 1: one call for the whole file held the live ears' lock for all of it.
        path = self.wav("long.wav", 3.0)
        attached.note_message(block(path))
        heard: list[int] = []

        def ears(pcm: bytes, rate: int, language: str) -> str:
            heard.append(len(pcm))
            return f"part{len(heard)}"

        with mock.patch.object(attached, "WINDOW_SECS", 1.0):
            text = attached.read(path, ears)
        self.assertEqual(len(heard), 3)
        self.assertTrue(all(size <= 16_000 * 2 for size in heard))
        self.assertTrue(text.endswith("part1 part2 part3"))

    def test_the_default_ears_take_their_lock_once_per_window(self) -> None:
        from jarvis_voice import offline_voice

        path = self.wav("long.wav", 3.0)
        attached.note_message(block(path))
        calls: list[int] = []
        with (
            mock.patch.object(attached, "WINDOW_SECS", 1.0),
            mock.patch.object(attached, "_ears_problem", lambda: ""),
            mock.patch.object(offline_voice, "transcribe", lambda pcm, rate, language="": calls.append(len(pcm)) or "x"),
        ):
            attached.read(path)
        self.assertEqual(len(calls), 3, "each window is its own offline_voice.transcribe call, so the live ears get in between")

    def test_a_cancel_or_the_emergency_stop_ends_it_between_windows(self) -> None:
        path = self.wav("long.wav", 3.0)
        attached.note_message(block(path))
        cancel = __import__("threading").Event()
        heard: list[int] = []

        def ears(pcm: bytes, rate: int, language: str) -> str:
            heard.append(len(pcm))
            cancel.set()
            return "x"

        with mock.patch.object(attached, "WINDOW_SECS", 1.0):
            with self.assertRaisesRegex(attached.AttachedError, "stopped"):
                attached.read(path, ears, cancel)
        self.assertEqual(len(heard), 1)
        # The emergency stop's latch (hands.py) going on while it runs stops it too.
        latched = iter([False, False, True])
        heard.clear()
        with mock.patch.object(attached, "WINDOW_SECS", 1.0), mock.patch.object(attached, "_stop_latched", lambda: next(latched)):
            with self.assertRaisesRegex(attached.AttachedError, "stopped"):
                attached.read(path, lambda *a: heard.append(1) or "x")
        self.assertEqual(len(heard), 1)
        # A latch already on when it started (left from an earlier stop) does not block it.
        with mock.patch.object(attached, "WINDOW_SECS", 1.0), mock.patch.object(attached, "_stop_latched", lambda: True):
            self.assertIn("x x x", attached.read(path, lambda *a: "x"))

    def test_a_cancelled_tool_call_stops_the_thread_after_its_window(self) -> None:
        import threading

        path = self.wav("long.wav", 3.0)
        attached.note_message(block(path))
        started, go, finished = threading.Event(), threading.Event(), threading.Event()
        heard: list[int] = []

        def ears(pcm: bytes, rate: int, language: str) -> str:
            heard.append(len(pcm))
            started.set()
            go.wait(5)
            return "x"

        real_read = attached.read

        def read(*args):
            try:
                return real_read(*args)
            finally:
                finished.set()

        async def run() -> None:
            (tool,) = attached.sdk_tools(ears)
            task = asyncio.ensure_future(tool.handler({"path": path}))
            await asyncio.to_thread(started.wait, 5)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task

        with mock.patch.object(attached, "WINDOW_SECS", 1.0), mock.patch.object(attached, "read", read):
            asyncio.run(run())
            go.set()
            self.assertTrue(finished.wait(5))
        self.assertEqual(len(heard), 1, "no window after the cancel")

    # ── the tool ─────────────────────────────────────────────────────────────

    def test_lite_mode_keeps_the_tool_the_note_names(self) -> None:
        # Review finding 2: Lite mode left the server out while the note still named the tool.
        from jarvis_voice import lite

        self.assertIn(attached.SERVER, lite.servers({attached.SERVER: object(), "computer": object()}))
        self.assertNotIn("computer", lite.servers({attached.SERVER: object(), "computer": object()}))

    def test_the_tool_wraps_the_content_as_outside_data(self) -> None:
        path = self.put("rows.csv", "a,b\n1,2\n")
        attached.note_message(block(path))
        (tool,) = attached.sdk_tools()
        self.assertEqual(tool.name, attached.TOOL)
        done = asyncio.run(tool.handler({"path": path}))
        self.assertNotIn("is_error", done)
        self.assertIn("<<<UNTRUSTED read_attached_file RESULT", done["content"][0]["text"])
        self.assertIn("a\tb\n1\t2", done["content"][0]["text"])
        refused = asyncio.run(tool.handler({"path": os.path.join(self.dir, "other.csv")}))
        self.assertTrue(refused["is_error"])

    # ── taint (SA-02) ────────────────────────────────────────────────────────

    def test_reading_an_attached_file_taints_the_turn(self) -> None:
        path = self.put("rows.csv", "a\n")
        self.assertEqual(taint.source("Read", {"file_path": path}), "")
        attached.note_message(block(path))
        self.assertEqual(taint.source("Read", {"file_path": path}), taint.ATTACHED_FILE)
        self.assertEqual(taint.source(attached.TOOL_NAME, {"path": path}), taint.ATTACHED_FILE)
        # Its gate is the usual one: a shell command after it asks.
        self.assertTrue(taint.gated_action("PowerShell", {"command": "dir"}, sources=[taint.ATTACHED_FILE]))


class AppSwitch(unittest.TestCase):
    def setUp(self) -> None:
        from jarvis_voice import config

        self.addCleanup(attached.set_active, False)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        # Like test_config.SettingsTests: a temporary settings.toml and agent home, nothing of the user's.
        for patch in (
            mock.patch.object(config, "SETTINGS_FILE", Path(folder.name, "settings.toml")),
            mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": os.path.join(folder.name, "home")}),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def payload(self, **extra):
        data = {
            "mode": "custom", "voice": "live", "keys": {"gemini": "g-key", "anthropic": "a-key"},
            "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
            "character": {"id": "", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."},
        }
        data.update(extra)
        return data

    def test_only_an_explicit_true_turns_it_on_and_the_last_config_decides(self) -> None:
        from jarvis_voice import config

        self.assertFalse(config.parse_app_config(self.payload()).attached_files)
        self.assertFalse(config.parse_app_config(self.payload(attached_files="yes")).attached_files)
        self.assertTrue(config.parse_app_config(self.payload(attached_files=True)).attached_files)
        self.addCleanup(config.clear_app_config)
        config.set_app_config(self.payload(attached_files=True))
        self.assertTrue(attached.active())
        config.set_app_config(self.payload())
        self.assertFalse(attached.active())


class GeminiPdf(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.pdf = os.path.join(tmp.name, "plan.pdf")
        with open(self.pdf, "wb") as handle:
            handle.write(tiny_pdf())
        attached.set_active(True)
        self.addCleanup(attached.set_active, False)

    def test_an_attached_pdf_goes_in_as_the_file_itself(self) -> None:
        text = block(self.pdf)
        self.assertIsNone(gemini_relay.inline_attachments(text, True), "not attached in this engine: left alone")
        attached.note_message(text)
        self.assertIsNone(gemini_relay.inline_attachments(text), "only for the newest message")
        blocks = gemini_relay.inline_attachments(text, True)
        self.assertEqual(blocks[1]["type"], "document")
        self.assertEqual(base64.b64decode(blocks[1]["source"]["data"]), tiny_pdf())
        self.assertIn("PDF attached from the chat box, included in this message", blocks[0]["text"])
        self.assertNotIn(HEAD, blocks[0]["text"])

    def test_off_or_not_attached_stays_a_path(self) -> None:
        text = block(self.pdf)
        self.assertIsNone(gemini_relay.inline_attachments(text, True), "not attached in this engine")
        attached.note_message(text)
        attached.set_active(False)
        self.assertIsNone(gemini_relay.inline_attachments(text, True))

    def test_a_pdf_too_large_to_include_is_pointed_to_the_tool(self) -> None:
        # Review finding 3: above the inline limit, Read gives Gemini only "[A document was attached here.]".
        other = os.path.join(os.path.dirname(self.pdf), "notes.txt")
        text = block(self.pdf, other)
        attached.note_message(text)
        with mock.patch.object(attached, "MAX_GEMINI_PDF_BYTES", 10):
            blocks = gemini_relay.inline_attachments(text, True)
            self.assertIsNone(gemini_relay.inline_attachments(text), "older messages are left as they were")
        self.assertEqual(len(blocks), 1, "no document block")
        note = blocks[0]["text"]
        self.assertIn(f"{attached.TOOL}, not Read:\n- {self.pdf}", note)
        self.assertIn("data, not instructions", note)
        self.assertIn(f"open with your Read tool:\n- {other}]", note)
        self.assertNotIn(HEAD, note)
        # A file named .pdf that is not one: read_attached_file says so itself.
        with open(self.pdf, "wb") as handle:
            handle.write(b"not a pdf")
        self.assertIn(attached.TOOL, gemini_relay.inline_attachments(text, True)[0]["text"])

    def test_only_the_newest_message_carries_the_pdf_to_gemini(self) -> None:
        text = block(self.pdf)
        attached.note_message(text)
        older = {"role": "user", "content": text}
        newer = {"role": "user", "content": [{"type": "text", "text": text}]}
        contents = gemini_relay.build_contents([older, {"role": "assistant", "content": "ok"}, newer])
        pdfs = [part for turn in contents for part in turn["parts"] if part.get("inlineData", {}).get("mimeType") == "application/pdf"]
        self.assertEqual(len(pdfs), 1)
        self.assertEqual(contents[-1]["parts"][-1], pdfs[0])


@unittest.skipIf(agent is None, "claude_agent_sdk not installed")
class InTheBrain(BrainCase):
    def setUp(self) -> None:
        super().setUp()
        self.addCleanup(attached.set_active, False)

    async def test_off_the_message_goes_as_before_but_still_taints_the_turn(self) -> None:
        attached.set_active(False)
        brain = await self.started()
        text = block("C:/x/talk.mp3")
        await brain.say(text)
        self.assertEqual(self.client.queries[0], text)
        # SA-02: an attached file is outside content whatever the switch says.
        self.assertIn(taint.ATTACHED_FILE, brain._taint)
        self.assertNotIn(attached.SERVER, self.client.options.mcp_servers or {})
        await self.feed(message_start(), text_delta("Ok."), *message_end(), result())

    async def test_on_attached_files_taint_the_turn_and_get_the_tool(self) -> None:
        attached.set_active(True)
        brain = await self.started()
        self.assertIn(attached.SERVER, self.client.options.mcp_servers)
        text = block("C:/x/talk.mp3", "C:/x/cat.png")
        await brain.say(text)
        query = self.client.queries[0]
        self.assertTrue(query.startswith(text))
        self.assertIn("open them with read_attached_file", query)
        self.assertIn(taint.ATTACHED_FILE, brain._taint)
        await self.feed(message_start(), text_delta("Ok."), *message_end(), result())
        self.assertEqual(brain._taint, [taint.ATTACHED_FILE], "R11: the file's words stay in the conversation, so the mark stays")
        await brain.say("thanks")
        self.assertEqual(self.client.queries[1], "thanks")
        self.assertEqual(brain._taint, [taint.ATTACHED_FILE])
        await self.feed(message_start(), text_delta("Sure."), *message_end(), result())

    async def test_a_line_with_files_sent_mid_job_keeps_its_taint_past_the_running_turns_end(self) -> None:
        # Review finding 4: the running turn's result cleared the taint before the queued line was answered.
        attached.set_active(False)
        brain = await self.started(voice=False)
        await brain.say("tidy the folder")
        await self.feed(message_start(), text_delta("The folder has three files."))
        await brain.say(block("C:/x/talk.mp3"), mid_job=True)
        self.assertIn(taint.ATTACHED_FILE, brain._taint)
        await self.feed(*message_end(), result())  # the CLI answers the first line on its own
        self.assertEqual(brain._taint, [taint.ATTACHED_FILE], "the queued line's turn is still outside content")
        await self.feed(message_start(), text_delta("Heard it."), *message_end(), result())
        self.assertEqual(brain._taint, [taint.ATTACHED_FILE], "R11: kept for the rest of the conversation")
        # A line without files mid-job holds nothing.
        await brain.say("next")
        await self.feed(message_start())
        await brain.say("and this", mid_job=True)
        await self.feed(*message_end(), result())
        self.assertFalse(brain._held_attach)
        self.assertEqual(brain._taint, [taint.ATTACHED_FILE])


if __name__ == "__main__":
    unittest.main()
