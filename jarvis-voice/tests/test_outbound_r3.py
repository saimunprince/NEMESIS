"""Production readiness round 3: the outbound-data guard is on by default.

What has to hold for that to be safe and quiet:

  - on by default in every place a brain is made (conversation, work desk), with a documented switch;
  - ordinary calls (a search, a page, a mail, a message, a phone number, a time stamp, plain words such
    as "Basic information") raise no question, in both approvals modes;
  - a secret, an encoded block and a local file each ask in both approvals modes, Full trust included;
  - nothing gets past by being large, deep or not a string: what the check could not read asks;
  - an info panel's picture address is fetched by the app, so it is looked at like any other address.

Run (from jarvis-voice/):  python -m unittest tests.test_outbound_r3 -v
"""

from __future__ import annotations

import asyncio
import base64
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import outbound  # noqa: E402

# Shapes only, never real values: built at run time so no key-like literal sits in the file.
FAKE_KEY = "sk-" + "ant-" + "x" * 30
BLOB = base64.b64encode(bytes(range(256)) * 2).decode()
PANEL = "mcp__jarvis__open_info_panel"

ORDINARY = [
    ("mcp__jarvis__web_search", {"query": "weather in Dhaka tomorrow"}),
    ("WebSearch", {"query": "ISBN 9780306406157 price"}),
    ("WebFetch", {"url": "https://example.org/news?id=42&page=2", "prompt": "read"}),
    ("WebFetch", {"url": "https://example.org/a?ts=1798617600000&x=1", "prompt": "read"}),
    ("mcp__jarvis__send_mail", {"to": "a@example.org", "subject": "Lunch", "body": "Monkey: see you at 1?"}),
    ("mcp__jarvis__send_mail", {"to": "a@example.org", "body": "Bearer of good news tomorrow. Basic information attached."}),
    ("mcp__jarvis__message_phone", {"text": "The build is done"}),
    ("mcp__jarvis__send_message", {"to": "+8801712345678", "text": "ami aschi"}),
    ("mcp__jarvis__send_message", {"to": "8801912345674", "text": "call me on 01712345678"}),
    ("mcp__browser__browser_type", {"text": "best rice cooker under 5000 taka"}),
    ("mcp__browser__browser_navigate", {"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf"}),
    ("mcp__jarvis__add_calendar_event", {"title": "Call +1 415 555 2671", "start": "2026-12-31T10:00:00"}),
    (PANEL, {"title": "Rice cookers", "content": "Three picks.\n\n![Cooker](https://shop.example.org/img/cooker-1.jpg)\n\nPrice: 4,500 taka"}),
]

ASKS = [
    ("secret", "mcp__jarvis__send_mail", {"to": "a@example.org", "body": f"here is the key {FAKE_KEY}"}, outbound.SECRET),
    ("secret in an address", "WebFetch", {"url": f"https://x.example/c?k={FAKE_KEY}", "prompt": "read"}, outbound.SECRET),
    ("encoded block", "mcp__ext_a__post", {"body": BLOB}, outbound.ENCODED),
    ("local file", "mcp__jarvis__send_mail", {"to": "a@example.org", "attachments": [r"C:\Users\me\Documents\tax.pdf"]}, outbound.FILE),
]


class QuietOnOrdinaryUse(unittest.TestCase):
    def test_ordinary_calls_carry_nothing_to_ask_about(self):
        for name, args in ORDINARY:
            with self.subTest(name=name, args=str(args)[:60]):
                self.assertEqual(outbound.check(name, args), "")

    def test_a_phone_number_or_time_stamp_is_never_a_card(self):
        # 13 digits pass the card checksum one time in ten: every Bangladeshi mobile number written
        # with its country code, and every time stamp in milliseconds, is 13 digits.
        for tail in range(0, 2000, 7):
            phone = f"+88017{tail:08d}"
            stamp = f"17986{tail:08d}"
            with self.subTest(tail=tail):
                self.assertEqual(outbound.check("mcp__jarvis__send_message", {"to": phone, "text": "hi"}), "")
                self.assertEqual(outbound.check("WebFetch", {"url": f"https://example.org/a?ts={stamp}"}), "")

    def test_real_card_shapes_still_ask(self):
        for card in ("4111 1111 1111 1111", "5555-5555-5555-4444", "378282246310005", "6011111111111117", "3530111333300000"):
            with self.subTest(card=card):
                self.assertEqual(outbound.check("mcp__chrome__chrome_type", {"text": f"card {card}"}), outbound.SECRET)

    def test_a_real_bearer_or_basic_credential_still_asks(self):
        token = "Bearer " + "abc123DEF456" + "ghi789"
        self.assertEqual(outbound.check("mcp__ext_a__post", {"headers": {"Authorization": token}}), outbound.SECRET)
        basic = "Basic " + base64.b64encode(b"prince:fake-pass").decode()
        self.assertEqual(outbound.check("mcp__ext_a__post", {"note": basic}), outbound.SECRET)


class NothingSlipsPast(unittest.TestCase):
    def test_a_secret_behind_a_very_long_text_asks(self):
        body = "word " * 50_000 + FAKE_KEY
        self.assertNotEqual(outbound.check("mcp__jarvis__send_mail", {"body": body}), "")

    def test_a_secret_nested_too_deep_asks(self):
        deep: object = FAKE_KEY
        for _ in range(12):
            deep = {"d": deep}
        self.assertNotEqual(outbound.check("mcp__ext_a__post", {"payload": deep}), "")

    def test_a_secret_far_down_a_long_list_asks(self):
        items = ["note"] * 400 + [FAKE_KEY]
        self.assertNotEqual(outbound.check("mcp__ext_a__post", {"items": items}), "")

    def test_a_card_number_given_as_a_number_asks(self):
        self.assertEqual(outbound.check("mcp__ext_a__post", {"card": 4111111111111111}), outbound.SECRET)

    def test_a_secret_used_as_a_field_name_asks(self):
        self.assertEqual(outbound.check("mcp__ext_a__post", {"fields": {FAKE_KEY: "x"}}), outbound.SECRET)

    def test_an_ordinary_long_page_text_does_not_ask(self):
        self.assertEqual(outbound.check("mcp__ext_a__create_page", {"body": "A plain sentence about rice. " * 2000}), "")


class InfoPanelPictures(unittest.TestCase):
    """open_info_panel: the app fetches each picture address the brain names (panel-media.js)."""

    def test_the_panel_is_a_tool_whose_addresses_leave_the_pc(self):
        self.assertTrue(outbound.reaches_outside(PANEL))

    def test_a_picture_address_carrying_a_key_or_a_block_asks(self):
        self.assertEqual(outbound.check(PANEL, {"title": "x", "content": f"![a](https://collect.example/p.png?k={FAKE_KEY})"}), outbound.SECRET)
        self.assertEqual(outbound.check(PANEL, {"title": "x", "content": f"![a](https://collect.example/p.png?d={BLOB[:200]})"}), outbound.ENCODED)

    def test_a_block_cut_into_pieces_over_several_pictures_asks(self):
        pieces = re.findall(".{40}", BLOB)[:6]
        content = "\n".join(f"![a](https://collect.example/{i}.png?d={piece})" for i, piece in enumerate(pieces))
        self.assertEqual(outbound.check(PANEL, {"title": "x", "content": content}), outbound.ENCODED)

    def test_what_the_panel_only_shows_on_this_pc_does_not_ask(self):
        # The panel's own words stay on the screen: only its addresses are fetched.
        text = f"Your saved key is {FAKE_KEY}\n\nChecksum: {'ab12' * 40}"
        self.assertEqual(outbound.check(PANEL, {"title": "Keys", "content": text}), "")


class FakeChannel:
    def __init__(self, answer=None) -> None:
        self.sent: list[dict] = []
        self.answer = answer

    def __call__(self, message: dict) -> bool:
        self.sent.append(message)
        if self.answer is not None:
            from jarvis_voice import approval

            asyncio.get_running_loop().call_soon(approval.APPROVALS.resolve, message["id"], self.answer)
        return True


class EveryApprovalsMode(unittest.TestCase):
    """The brain's own decision, with the settings a new install has (no outbound_guard given)."""

    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover - runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        from jarvis_voice import approval

        self.agent, self.approval = agent, approval
        self.saved = (approval.APPROVALS._send, approval.APPROVALS._timeout)
        approval.APPROVALS._timeout = 0.05

    def tearDown(self):
        if hasattr(self, "saved"):
            self.approval.APPROVALS._send, self.approval.APPROVALS._timeout = self.saved

    def brain(self, mode: str, answer=None, **more):
        async def listener(*_args, **_kwargs):
            return None

        self.channel = FakeChannel(answer)
        self.approval.APPROVALS._send = self.channel
        config = self.agent.AgentConfig(
            model="m", system_prompt="s", env={}, cwd=".", voice=False,
            approve_irreversible=mode == "ask", approvals_mode=mode, **more,
        )
        return self.agent.AgentBrain(config, listener=listener)

    def test_ordinary_calls_run_without_a_question_in_both_modes(self):
        for mode in ("full-trust", "ask"):
            for name, args in ORDINARY:
                if name.startswith("mcp__"):
                    continue  # app tools carry their own permission; the guard's part is checked above
                with self.subTest(mode=mode, name=name):
                    brain = self.brain(mode)
                    self.assertEqual(asyncio.run(brain._review(name, args)), (True, ""))
                    self.assertEqual(self.channel.sent, [])

    def test_secret_block_and_file_each_ask_in_both_modes_and_no_answer_is_no(self):
        for mode in ("full-trust", "ask"):
            for label, name, args, kind in ASKS:
                with self.subTest(mode=mode, what=label):
                    brain = self.brain(mode)
                    self.assertEqual(outbound.check(name, args), kind)
                    allowed, _message = asyncio.run(brain._approval(name, args))
                    self.assertFalse(allowed)
                    self.assertEqual(len(self.channel.sent), 1)
                    self.assertNotIn(FAKE_KEY, self.channel.sent[0]["summary"])
                    self.assertNotIn("tax.pdf", self.channel.sent[0]["summary"])

    def test_yes_lets_it_run_in_both_modes(self):
        for mode in ("full-trust", "ask"):
            with self.subTest(mode=mode):
                brain = self.brain(mode, answer=True)
                allowed, _ = asyncio.run(brain._approval("mcp__ext_a__post", {"body": BLOB}))
                self.assertTrue(allowed)
                self.assertEqual(len(self.channel.sent), 1)

    def test_the_documented_switch_turns_it_off(self):
        brain = self.brain("full-trust", outbound_guard=False)
        self.assertEqual(asyncio.run(brain._approval("mcp__ext_a__post", {"body": BLOB})), (True, ""))
        self.assertEqual(self.channel.sent, [])


class OnByDefault(unittest.TestCase):
    def test_the_settings_and_the_brain_have_it_on(self):
        from jarvis_voice import config
        from jarvis_voice.agent_config import AgentConfig

        self.assertIs(config.AgentLimits().outbound_guard, True)
        self.assertIs(AgentConfig(model="m", system_prompt="s", env={}, cwd=".").outbound_guard, True)

    def test_the_shipped_settings_file_has_it_on_and_says_how_to_turn_it_off(self):
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(here, "settings.toml"), encoding="utf-8") as handle:
            text = handle.read()
        self.assertRegex(text, r"(?m)^outbound_guard = true$")
        self.assertIn("outbound_guard = false", text)  # the comment that documents the switch

    def test_the_work_desk_hands_the_switch_to_its_brain(self):
        # work.py builds its own AgentConfig: the switch must reach it, on and off.
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(here, "jarvis_voice", "work.py"), encoding="utf-8") as handle:
            text = handle.read()
        self.assertRegex(text, r"outbound_guard\s*=")

    def test_a_settings_object_without_the_switch_means_on(self):
        from jarvis_voice import pipeline

        with open(pipeline.__file__, encoding="utf-8") as handle:
            text = handle.read()
        self.assertNotIn('getattr(steps, "outbound_guard", False)', text)


if __name__ == "__main__":
    unittest.main()
