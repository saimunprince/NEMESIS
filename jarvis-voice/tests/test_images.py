"""Tests for jarvis_voice/images.py (B6: pictures on request) and its model catalogue entry.

No network: a stand-in client answers like google-genai's `client.models.generate_content` (real
google.genai.types responses built in the test), and files go to a temp "Documents" folder
(JARVIS_DOCUMENTS_DIR).
Run from the repo: voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice
"""

from __future__ import annotations

import asyncio
import io
import os
import sys
import tempfile
import unittest
from typing import Any
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import documents, images, model_catalog  # noqa: E402
from jarvis_voice.documents import Undo  # noqa: E402
from jarvis_voice.undo import UndoStore  # noqa: E402

LIBS = images.available()


def png_bytes(size=(8, 6), color=(200, 30, 30)) -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, "PNG")
    return out.getvalue()


def jpeg_bytes(size=(8, 6)) -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", size, (10, 120, 10)).save(out, "JPEG")
    return out.getvalue()


def read(path: str) -> bytes:
    with open(path, "rb") as handle:
        return handle.read()


def response(*, picture: bytes | None = None, text: str = "", finish: str = "STOP", blocked: str = "") -> Any:
    from google.genai import types

    if blocked:
        return types.GenerateContentResponse(prompt_feedback=types.GenerateContentResponsePromptFeedback(block_reason=blocked))
    parts = []
    if text:
        parts.append(types.Part(text=text))
    if picture is not None:
        parts.append(types.Part(inline_data=types.Blob(mime_type="image/png", data=picture)))
    return types.GenerateContentResponse(candidates=[types.Candidate(content=types.Content(role="model", parts=parts), finish_reason=finish)])


class APIError(Exception):
    """Shaped like google.genai.errors.APIError (code / status / message)."""

    def __init__(self, code: int, status: str, message: str) -> None:
        super().__init__(f"{code} {status}. {message}")
        self.code, self.status, self.message = code, status, message


class StandIn:
    """client.models.generate_content: answers from a queue, records every call."""

    def __init__(self, *answers: Any) -> None:
        self.answers = list(answers)
        self.calls: list[dict[str, Any]] = []
        self.models = self

    def generate_content(self, *, model: str, contents: Any, config: Any) -> Any:
        self.calls.append({"model": model, "contents": contents, "config": config})
        answer = self.answers.pop(0) if self.answers else response(picture=png_bytes())
        if isinstance(answer, BaseException):
            raise answer
        return answer


class Catalogue(unittest.TestCase):
    def test_default_comes_from_the_catalogue(self) -> None:
        self.assertEqual(model_catalog.DEFAULT_IMAGE_MODEL, model_catalog.IMAGE_MODELS[0]["id"])
        self.assertEqual(model_catalog.image_model(""), model_catalog.DEFAULT_IMAGE_MODEL)
        self.assertEqual(model_catalog.image_model(None), model_catalog.DEFAULT_IMAGE_MODEL)
        second = model_catalog.IMAGE_MODELS[1]["id"]
        self.assertEqual(model_catalog.image_model(second), second)
        # A typed override of the right shape is kept; anything else falls back.
        self.assertEqual(model_catalog.image_model("Some-Image-Model"), "some-image-model")
        for bad in ("../x", "a b", "x" * 120, "models/x"):
            self.assertEqual(model_catalog.image_model(bad), model_catalog.DEFAULT_IMAGE_MODEL, bad)

    def test_catalogue_entries_have_their_fields(self) -> None:
        self.assertGreaterEqual(len(model_catalog.IMAGE_MODELS), 2)
        for entry in model_catalog.image_models():
            self.assertEqual(set(entry), {"id", "label", "note", "edits"})
            self.assertEqual(model_catalog.image_model(entry["id"]), entry["id"])
            self.assertTrue(model_catalog.image_model_edits(entry["id"]))
        self.assertTrue(model_catalog.image_model_edits("unknown-image-model"))

    def test_choices_mark_what_the_key_offers(self) -> None:
        first = model_catalog.IMAGE_MODELS[0]["id"]
        offered = {
            first: ["generateContent"],
            "gemini-9.9-flash-image": ["generateContent"],
            "imagen-9.0-generate": ["predict"],         # not through generateContent
            "gemini-9.9-flash": ["generateContent"],    # a brain, not an image model
        }
        choices = model_catalog.image_choices(offered)
        ids = [c["id"] for c in choices]
        self.assertEqual(ids[: len(model_catalog.IMAGE_MODELS)], [e["id"] for e in model_catalog.IMAGE_MODELS])
        self.assertTrue(choices[0]["offered"])
        self.assertFalse(choices[1]["offered"])
        self.assertIn("gemini-9.9-flash-image", ids)
        self.assertNotIn("imagen-9.0-generate", ids)
        self.assertNotIn("gemini-9.9-flash", ids)
        self.assertEqual([c["offered"] for c in model_catalog.image_choices(None)], [False] * len(model_catalog.IMAGE_MODELS))

    def test_images_never_name_a_model(self) -> None:
        with open(images.__file__, encoding="utf-8") as handle:
            source = handle.read()
        for entry in model_catalog.IMAGE_MODELS:
            self.assertNotIn(entry["id"], source)


class SettingsFor(unittest.TestCase):
    def settings(self, **kw: Any) -> Any:
        keys = mock.Mock(gemini=kw.pop("key", "AIza-test"))
        return mock.Mock(mode=kw.pop("mode", "custom"), keys=keys, image_model=kw.pop("image_model", ""))

    @unittest.skipUnless(LIBS, "google-genai / Pillow not installed")
    def test_needs_an_own_gemini_key(self) -> None:
        got = images.settings_for(self.settings())
        self.assertEqual(got.model, model_catalog.DEFAULT_IMAGE_MODEL)
        self.assertNotIn("AIza", repr(got))  # the key never shows in a repr / log
        self.assertIsNone(images.settings_for(self.settings(key="")))
        self.assertIsNone(images.settings_for(self.settings(mode="cloud")))
        second = model_catalog.IMAGE_MODELS[1]["id"]
        self.assertEqual(images.settings_for(self.settings(image_model=second)).model, second)


@unittest.skipUnless(LIBS, "google-genai / Pillow not installed")
class ImagesCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.base = os.path.realpath(self._tmp.name)
        self.docs = os.path.join(self.base, "Documents")
        os.makedirs(self.docs)
        self.out = os.path.join(self.docs, "Jarvis", "Images")
        env = mock.patch.dict(os.environ, {"JARVIS_DOCUMENTS_DIR": self.docs})
        env.start()
        self.addCleanup(env.stop)
        self.store = UndoStore(os.path.join(self.base, "undo"))
        self.undo = Undo(self.store)
        self.settings = images.ImageSettings(key="AIza-test", model=model_catalog.DEFAULT_IMAGE_MODEL)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def files(self) -> list[str]:
        return sorted(os.listdir(self.out)) if os.path.isdir(self.out) else []

    def make(self, args: dict[str, Any], client: StandIn, *, edit: bool = False) -> images.Drawn:
        return images.run(args, self.settings, self.undo, client, edit=edit)


class Make(ImagesCase):
    def test_one_picture_is_a_labelled_png_in_images(self) -> None:
        client = StandIn(response(picture=jpeg_bytes(), text="Here is a fox logo."))
        drawn = self.make({"prompt": "A minimal fox logo, orange on white", "aspect_ratio": "16:9"}, client)
        self.assertEqual(len(drawn.files), 1)
        made = drawn.files[0]
        self.assertEqual(os.path.dirname(made.path), self.out)
        self.assertEqual(made.name, "A minimal fox logo orange on white.png")
        self.assertEqual((made.kind, made.action), ("png", "made"))
        self.assertTrue(images.is_labelled(made.path))
        from PIL import Image

        with Image.open(made.path) as picture:
            self.assertEqual(picture.format, "PNG")  # the model's JPEG became a PNG
            self.assertEqual(picture.text["Description"], "A minimal fox logo, orange on white")
        self.assertEqual(drawn.said, "Here is a fox logo.")
        # The request: the catalogue's model, the aspect ratio, the people rule as a system instruction.
        call = client.calls[0]
        self.assertEqual(call["model"], model_catalog.DEFAULT_IMAGE_MODEL)
        self.assertEqual(call["config"].image_config.aspect_ratio, "16:9")
        self.assertIn("photorealistic", call["config"].system_instruction)
        self.assertEqual(call["config"].response_modalities, ["TEXT", "IMAGE"])

    def test_count_makes_that_many_and_never_overwrites(self) -> None:
        client = StandIn()
        drawn = self.make({"prompt": "Logo idea", "count": 3, "file_name": "Logo"}, client)
        self.assertEqual([m.name for m in drawn.files], ["Logo.png", "Logo (2).png", "Logo (3).png"])
        self.assertEqual(len(client.calls), 3)
        again = self.make({"prompt": "Logo idea", "file_name": "Logo"}, StandIn())
        self.assertEqual(again.files[0].name, "Logo (4).png")
        self.assertEqual(self.files(), ["Logo (2).png", "Logo (3).png", "Logo (4).png", "Logo.png"])  # no temp file left

    def test_safe_names(self) -> None:
        drawn = self.make({"prompt": "x", "file_name": 'CON: <"bad">/name?'}, StandIn())
        self.assertNotRegex(drawn.files[0].name, r'[<>:"/\\|?*]')
        drawn = self.make({"prompt": "x", "file_name": "nul"}, StandIn())
        self.assertEqual(drawn.files[0].name, "nul file.png")

    def test_undo_removes_the_picture(self) -> None:
        drawn = self.make({"prompt": "A tree"}, StandIn())
        self.assertIn("created or rewrote", self.store.list_recent())
        self.assertIn("Undone", self.store.undo())
        self.assertFalse(os.path.exists(drawn.files[0].path))

    def test_validation(self) -> None:
        cases = [
            ({"prompt": ""}, "prompt is empty"),
            ({"prompt": 5}, "prompt must be text"),
            ({"prompt": "x" * (images.MAX_PROMPT + 1)}, "too long"),
            ({"prompt": "x", "aspect_ratio": "5:1"}, "aspect_ratio must be one of"),
            ({"prompt": "x", "count": 5}, "count must be from 1 to 4"),
            ({"prompt": "x", "count": 0}, "count must be from 1 to 4"),
            ({"prompt": "x", "count": 1.5}, "whole number"),
            ({"prompt": "x", "count": True}, "whole number"),
        ]
        for args, message in cases:
            client = StandIn()
            with self.subTest(args=args), self.assertRaises(images.ImageError) as caught:
                self.make(args, client)
            self.assertIn(message, str(caught.exception))
            self.assertEqual(client.calls, [])  # nothing sent
        self.assertEqual(self.files(), [])


class Refusals(ImagesCase):
    def test_photoreal_real_person_is_refused_before_sending(self) -> None:
        for args in (
            {"prompt": "A famous actor at the beach", "real_person": True, "style": "photo"},
            {"prompt": "A photorealistic portrait of the prime minister", "real_person": True},
            {"prompt": "A realistic selfie of my neighbour", "real_person": True, "style": "other"},
        ):
            client = StandIn()
            with self.subTest(args=args), self.assertRaises(images.Refused) as caught:
                self.make(args, client)
            self.assertIn("photorealistic pictures of real, identifiable people", str(caught.exception))
            self.assertEqual(client.calls, [])
        # A cartoon of a real person, or a photo of nobody real, is sent.
        self.make({"prompt": "A cartoon of a famous scientist", "real_person": True, "style": "illustration"}, StandIn())
        self.make({"prompt": "A photo of a mountain lake", "style": "photo"}, StandIn())
        self.assertEqual(len(self.files()), 2)

    def test_prompt_blocked_by_google_is_said_plainly(self) -> None:
        with self.assertRaises(images.Refused) as caught:
            self.make({"prompt": "something"}, StandIn(response(blocked="PROHIBITED_CONTENT")))
        self.assertIn("Google's safety filter blocked this request (prohibited_content)", str(caught.exception))
        self.assertEqual(self.files(), [])

    def test_picture_refused_by_the_model(self) -> None:
        with self.assertRaises(images.Refused) as caught:
            self.make({"prompt": "something"}, StandIn(response(finish="IMAGE_SAFETY", text="I can't make that.")))
        self.assertIn("safety filter refused this picture (image_safety). It said: I can't make that.", str(caught.exception))

    def test_text_only_answer_is_the_models_refusal(self) -> None:
        with self.assertRaises(images.Refused) as caught:
            self.make({"prompt": "Photo of a real politician"}, StandIn(response(text="I can't create images of real people.")))
        self.assertIn("The model made no picture. It said: I can't create images of real people.", str(caught.exception))

    def test_empty_answer(self) -> None:
        with self.assertRaises(images.ImageError) as caught:
            self.make({"prompt": "x"}, StandIn(response(finish="NO_IMAGE")))
        self.assertIn("made no picture (no_image)", str(caught.exception))


class Errors(ImagesCase):
    def check(self, error: BaseException, wanted: str, kind: type = images.ImageError) -> None:
        client = StandIn(error)
        with self.assertRaises(kind) as caught:
            self.make({"prompt": "x", "count": 4}, client)
        self.assertIn(wanted, str(caught.exception))
        self.assertEqual(len(client.calls), 1)  # never retried, the other 3 never asked

    def test_quota_and_billing_are_plain(self) -> None:
        self.check(APIError(429, "RESOURCE_EXHAUSTED", "Quota exceeded for metric: generate_content_free_tier_requests, limit: 0"),
                   "no image quota", images.QuotaError)
        self.check(APIError(429, "RESOURCE_EXHAUSTED", "Quota exceeded: GenerateRequestsPerDayPerProjectPerModel"),
                   "image quota for today is used up", images.QuotaError)
        self.check(APIError(429, "RESOURCE_EXHAUSTED", "Too many requests"), "Your Gemini key's image quota is used up for now", images.QuotaError)
        self.check(APIError(400, "FAILED_PRECONDITION", "Image generation is not available in your country / needs billing"),
                   "needs billing turned on", images.QuotaError)

    def test_key_model_and_network(self) -> None:
        self.check(APIError(400, "INVALID_ARGUMENT", "API key not valid. Please pass a valid API key."), "Google refused the Gemini key")
        self.check(APIError(404, "NOT_FOUND", "models/x is not found"), "is not offered on your Gemini key")
        self.check(APIError(400, "INVALID_ARGUMENT", "Unsupported aspect ratio"), "Google did not accept the request: Unsupported aspect ratio")
        self.check(APIError(503, "UNAVAILABLE", "overloaded"), "had a problem")
        self.check(ConnectionError("down"), "Could not reach Google")

    def test_a_later_error_keeps_the_pictures_already_made(self) -> None:
        client = StandIn(response(picture=png_bytes()), APIError(429, "RESOURCE_EXHAUSTED", "Too many requests"))
        drawn = self.make({"prompt": "Logo", "count": 3}, client)
        self.assertEqual(len(drawn.files), 1)
        self.assertIn("Picture 2 of 3 was not made", drawn.stopped)
        self.assertEqual(len(client.calls), 2)

    def test_not_a_picture(self) -> None:
        with self.assertRaises(images.ImageError) as caught:
            self.make({"prompt": "x"}, StandIn(response(picture=b"not an image")))
        self.assertIn("not a usable picture", str(caught.exception))


class Edit(ImagesCase):
    def source(self, folder: str, name: str = "photo.png", data: bytes | None = None) -> str:
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, name)
        with open(path, "wb") as handle:
            handle.write(data if data is not None else png_bytes())
        return path

    def test_edit_a_made_picture_is_a_new_file(self) -> None:
        made = self.make({"prompt": "A fox", "file_name": "Fox"}, StandIn()).files[0]
        before = read(made.path)
        client = StandIn()
        drawn = self.make({"path": "Fox.png", "instruction": "Make the background blue"}, client, edit=True)
        self.assertEqual(drawn.files[0].name, "Fox (edited).png")
        self.assertEqual(drawn.files[0].action, "copied")
        self.assertEqual(read(made.path), before)  # the original is never changed
        contents = client.calls[0]["contents"]
        self.assertEqual(contents[1], "Make the background blue")
        self.assertEqual(contents[0].inline_data.mime_type, "image/png")
        self.assertTrue(images.is_labelled(drawn.files[0].path))

    def test_edit_an_attached_picture(self) -> None:
        staged = self.source(os.path.join(self.base, "userData", images.ATTACH_DIR, "1700000000"), "pasted.jpg", jpeg_bytes())
        drawn = self.make({"path": staged, "instruction": "Add a hat"}, StandIn(), edit=True)
        self.assertEqual(drawn.files[0].name, "pasted (edited).png")
        self.assertEqual(os.path.dirname(drawn.files[0].path), self.out)

    def test_large_source_is_shrunk(self) -> None:
        big = self.source(self.docs, "big.png", png_bytes(size=(images.SOURCE_EDGE + 400, 100)))
        client = StandIn()
        self.make({"path": big, "instruction": "x"}, client, edit=True)
        from PIL import Image

        sent = client.calls[0]["contents"][0].inline_data.data
        with Image.open(io.BytesIO(sent)) as picture:
            self.assertEqual(max(picture.size), images.SOURCE_EDGE)

    def test_sources_outside_are_refused(self) -> None:
        outside = self.source(os.path.join(self.base, "elsewhere"))
        cases = [
            ({"path": outside, "instruction": "x"}, "Only a picture attached in the chat"),
            ({"path": "", "instruction": "x"}, "Give the picture"),
            ({"path": os.path.join(self.docs, "notes.txt"), "instruction": "x"}, "Only .png, .jpg and .webp"),
            ({"path": os.path.join(self.docs, "missing.png"), "instruction": "x"}, "There is no picture"),
            ({"path": self.source(self.docs), "instruction": ""}, "instruction is empty"),
        ]
        for args, message in cases:
            client = StandIn()
            with self.subTest(args=args), self.assertRaises(images.ImageError) as caught:
                self.make(args, client, edit=True)
            self.assertIn(message, str(caught.exception))
            self.assertEqual(client.calls, [])

    def test_photoreal_edit_of_a_real_person_is_refused(self) -> None:
        src = self.source(self.docs)
        with self.assertRaises(images.Refused):
            self.make({"path": src, "instruction": "Make him look older", "real_person": True, "style": "photo"}, StandIn(), edit=True)


class Tools(ImagesCase):
    def handlers(self, client: StandIn, store: Any = None, sink: Any = None) -> dict[str, Any]:
        return {t.name: t.handler for t in images.sdk_tools(self.settings, store, sink, client_factory=lambda key: client)}

    def test_tool_success_tells_the_card(self) -> None:
        seen = []

        async def sink(made):
            seen.append(made.event())

        tools = self.handlers(StandIn(), self.store, sink)
        self.assertEqual(sorted(tools), sorted(images.TOOL_NAMES))
        result = asyncio.run(tools["make_image"]({"prompt": "A lighthouse", "count": 2}))
        self.assertNotIn("is_error", result)
        text = result["content"][0]["text"]
        self.assertIn('Saved "A lighthouse.png"', text)
        self.assertIn("labelled AI-generated", text)
        self.assertIn("undo_last_change", text)
        self.assertEqual([e["kind"] for e in seen], ["png", "png"])
        self.assertEqual(seen[1]["name"], "A lighthouse (2).png")

    def test_tool_refusal_and_quota_say_do_not_retry(self) -> None:
        tools = self.handlers(StandIn(APIError(429, "RESOURCE_EXHAUSTED", "limit: 0 free_tier")))
        result = asyncio.run(tools["make_image"]({"prompt": "x"}))
        self.assertTrue(result["is_error"])
        self.assertIn("no image quota", result["content"][0]["text"])
        self.assertIn("do not retry", result["content"][0]["text"])
        tools = self.handlers(StandIn())
        result = asyncio.run(tools["make_image"]({"prompt": "photo of a senator", "real_person": True}))
        self.assertTrue(result["is_error"])
        self.assertIn("Refused", result["content"][0]["text"])

    def test_labels_and_names(self) -> None:
        self.assertEqual(images.label_for(images.PREFIX + "make_image"), "Drawing a picture")
        self.assertEqual(images.label_for(images.PREFIX + "edit_image"), "Editing a picture")
        self.assertTrue(images.is_tool("mcp__images__make_image"))
        self.assertFalse(images.is_tool("mcp__docs__make_word"))


class Wiring(unittest.TestCase):
    def test_skill_permissions_know_the_tools(self) -> None:
        from jarvis_voice import skill_perms

        for name in images.TOOL_NAMES:
            self.assertEqual(skill_perms.permission_for(images.PREFIX + name), "web")

    def test_agent_label(self) -> None:
        from jarvis_voice import agent

        self.assertEqual(agent.describe_tool(images.PREFIX + "make_image", {}), "Drawing a picture")
        self.assertEqual(agent.IMAGES_PREFIX, "mcp__images__")


class AppPayload(unittest.TestCase):
    def payload(self, **extra: Any) -> dict[str, Any]:
        base = {
            "mode": "custom",
            "voice": "live",
            "keys": {"gemini": "g-key", "anthropic": "a-key"},
            "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
            "character": {"id": "", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."},
        }
        base.update(extra)
        return base

    def test_image_model_from_settings(self) -> None:
        from jarvis_voice import config

        second = model_catalog.IMAGE_MODELS[1]["id"]
        self.assertEqual(config.parse_app_config(self.payload(images={"model": second})).image_model, second)
        self.assertEqual(config.parse_app_config(self.payload()).image_model, "")  # older app: the default
        for bad in ({"model": "../../x"}, {"model": "a b"}, "nope", {"model": 5}):
            self.assertEqual(config.parse_app_config(self.payload(images=bad)).image_model, "", bad)


if __name__ == "__main__":
    unittest.main()
