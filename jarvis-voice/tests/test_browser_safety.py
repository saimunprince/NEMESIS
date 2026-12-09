"""The engine's half of the web agent safety port (P3): one yes, not two; redacted pages say so.

electron/services/web-agent.js asks the user before a click / typing / Enter that commits them. When this
engine already asked (browser.py confirm_needed + agent.py), it passes `approved: True` so the app does not
ask a second time. Only the engine sets it, never the model's arguments.

Run (from jarvis-voice/):  python -m unittest discover -s tests -p "test_browser_safety*.py" -v
"""

from __future__ import annotations

import asyncio
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import browser  # noqa: E402

CLICK = "mcp__browser__browse_click"
PRESS = "mcp__browser__browse_press"
READ = "mcp__browser__browse_read"


def shop_read(url="https://shop.example.com/product/42"):
    return {
        "ok": True, "url": url, "title": "Phone", "text": "A phone",
        "links": [{"index": 0, "text": "Reviews", "href": url + "#reviews"}],
        "controls": [{"index": 1, "kind": "button", "label": "Buy now"}, {"index": 2, "kind": "button", "label": "Add to wishlist"}],
    }


class Approval(unittest.TestCase):
    def setUp(self) -> None:
        browser.PAGE.reset()
        browser.PAGE.note("read", {}, shop_read())

    def test_the_call_that_was_asked_about_is_approved_once(self) -> None:
        self.assertTrue(browser.confirm_needed(CLICK, {"index": 1}))
        self.assertTrue(browser.PAGE.take_approval("click", {"index": 1}))
        self.assertFalse(browser.PAGE.take_approval("click", {"index": 1}), "used once")

    def test_a_different_call_is_not_approved(self) -> None:
        self.assertTrue(browser.confirm_needed(CLICK, {"index": 1}))
        self.assertFalse(browser.PAGE.take_approval("click", {"index": 2}))
        self.assertFalse(browser.PAGE.take_approval("click", {"index": 1}), "cleared by the other call")

    def test_a_call_with_no_question_clears_an_earlier_one(self) -> None:
        self.assertTrue(browser.confirm_needed(CLICK, {"index": 1}))
        self.assertEqual(browser.confirm_needed(READ, {}), "")
        self.assertFalse(browser.PAGE.take_approval("click", {"index": 1}))

    def test_enter_on_a_checkout_page(self) -> None:
        browser.PAGE.note("open", {}, {"ok": True, "url": "https://shop.example.com/checkout"})
        self.assertTrue(browser.confirm_needed(PRESS, {"key": "Enter"}))
        self.assertTrue(browser.PAGE.take_approval("press", {"key": "enter"}))


class Handler(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        browser.PAGE.reset()
        browser.PAGE.note("read", {}, shop_read())

    async def _run(self, action: str, args: dict) -> dict:
        seen: dict = {}

        async def fake_call(act, sent, timeout):
            seen.update(sent)
            seen["_timeout"] = timeout
            return {"ok": True, "url": "https://shop.example.com/product/42", "title": "Phone"}

        with mock.patch.object(browser, "call", fake_call):
            await browser.make_handler(action, 1.0)(args)
        return seen

    async def test_engine_yes_is_passed_on(self) -> None:
        browser.confirm_needed(CLICK, {"index": 1})
        self.assertIs((await self._run("click", {"index": 1}))["approved"], True)

    async def test_the_model_cannot_claim_approval(self) -> None:
        sent = await self._run("click", {"index": 2, "approved": True})
        self.assertNotIn("approved", sent)
        sent = await self._run("type", {"index": 2, "text": "x", "approved": True})
        self.assertNotIn("approved", sent)

    def test_acting_calls_wait_for_the_apps_question(self) -> None:
        timeouts = {spec[1]: spec[4] for spec in browser.TOOL_SPECS}
        for action in ("click", "type", "press"):
            self.assertGreaterEqual(timeouts[action], browser.DEFAULT_TIMEOUT_SECS + 90 + 5, action)
        self.assertEqual(timeouts["read"], browser.DEFAULT_TIMEOUT_SECS)


class Redacted(unittest.TestCase):
    def test_a_redacted_page_says_so(self) -> None:
        text = browser.format_read({**shop_read(), "text": "Card [redacted card]", "redacted": 2})
        self.assertIn("2 card number(s), token(s) or one-time code(s) on this page were hidden", text)

    def test_a_whole_page_says_nothing(self) -> None:
        self.assertNotIn("were hidden", browser.format_read(shop_read()))
        self.assertNotIn("were hidden", browser.format_read({**shop_read(), "redacted": True}))


if __name__ == "__main__":
    unittest.main()
