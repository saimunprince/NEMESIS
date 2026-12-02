"""Browser purchases / sign-ups / sends always ask the user (browser.PageMemory + agent.py's `_review`).

Run (from jarvis-voice/):  python -m unittest discover -s tests -p "test_browser_confirm*.py" -v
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


def shop_read(url="https://shop.example.com/product/42"):
    return {
        "ok": True, "url": url, "title": "Phone", "text": "A phone",
        "links": [{"index": 0, "text": "Reviews", "href": url + "#reviews"}, {"index": 1, "text": "Buy now", "href": url + "/buy"}],
        "controls": [
            {"index": 2, "kind": "button", "label": "Add to wishlist"},
            {"index": 3, "kind": "button", "label": "Place order"},
            {"index": 4, "kind": "input", "type": "text", "label": "Search"},
            {"index": 5, "kind": "button", "label": "এখনই কিনুন"},
            {"index": 6, "kind": "button", "label": "Create account"},
            {"index": 7, "kind": "button", "label": "Send"},
        ],
    }


class Words(unittest.TestCase):
    def test_commit_labels(self):
        for label in (
            "Buy now", "BUY", "Pay $20", "Place order", "Proceed to checkout", "Checkout", "Check out", "Confirm purchase",
            "Subscribe", "Sign up", "Signup", "Create an account", "Create account", "Delete my account", "Send",
            "Send money", "Transfer", "Start free trial", "Register", "Proceed to payment",
            "কিনুন", "অর্ডার করুন", "পেমেন্ট করুন", "সাবস্ক্রাইব", "টাকা পাঠান", "সাইন আপ",
        ):
            self.assertTrue(browser.commits(label), label)

    def test_harmless_labels(self):
        for label in (
            "Reviews", "Add to wishlist", "Search", "Sign in", "Log in", "Next page", "Display settings", "Resend code",
            "Sender details", "Buyer's guide", "", None, "Home",
        ):
            self.assertFalse(browser.commits(label), label)

    def test_checkout_urls(self):
        for url in (
            "https://shop.example.com/checkout", "https://shop.example.com/cart?x=1", "https://example.com/en/payment/step-2",
            "https://pay.example.com/", "https://example.com/signup", "https://example.com/account/register",
            "https://example.com/place-order", "https://example.com/subscribe?plan=pro",
        ):
            self.assertTrue(browser.checkout_url(url), url)
        for url in (
            "https://shop.example.com/product/42", "https://www.paypal.com/about", "https://example.com/cartoons",
            "https://news.example.com/repayment-plans", "", None,
        ):
            self.assertFalse(browser.checkout_url(url), url)


class Memory(unittest.TestCase):
    def setUp(self):
        self.page = browser.PageMemory()

    def test_unknown_page_allows_clicks(self):
        self.assertEqual(self.page.confirm_needed(CLICK, {"index": 3}), "")

    def test_read_labels_decide_clicks(self):
        self.page.note("read", {}, shop_read())
        self.assertEqual(self.page.label(1), "Buy now")
        self.assertEqual(self.page.confirm_needed(CLICK, {"index": 0}), "")
        self.assertEqual(self.page.confirm_needed(CLICK, {"index": 2}), "")
        question = self.page.confirm_needed(CLICK, {"index": 3})
        self.assertIn('"Place order"', question)
        self.assertIn("shop.example.com", question)
        for index in (1, 5, 6, 7, "3"):
            self.assertTrue(self.page.confirm_needed(CLICK, {"index": index}), index)
        # Unknown number on an ordinary page: allowed (the app refuses it anyway).
        self.assertEqual(self.page.confirm_needed(CLICK, {"index": 99}), "")

    def test_unknown_label_on_checkout_page_asks(self):
        self.page.note("open", {"url": "https://shop.example.com/checkout"}, {"ok": True, "url": "https://shop.example.com/checkout"})
        self.assertIn("checkout or sign-up page", self.page.confirm_needed(CLICK, {"index": 0}))

    def test_known_harmless_label_on_checkout_page_is_allowed(self):
        self.page.note("read", {}, shop_read("https://shop.example.com/checkout"))
        self.assertEqual(self.page.confirm_needed(CLICK, {"index": 2}), "")
        self.assertTrue(self.page.confirm_needed(CLICK, {"index": 3}))

    def test_navigation_forgets_labels(self):
        self.page.note("read", {}, shop_read())
        self.page.note("click", {"index": 0}, {"ok": True, "url": "https://shop.example.com/product/42/reviews"})
        self.assertIsNone(self.page.label(3))
        self.page.note("read", {}, shop_read())
        # Same page after a click (a menu opened): the labels stay.
        self.page.note("click", {"index": 2}, {"ok": True, "url": "https://shop.example.com/product/42"})
        self.assertEqual(self.page.label(3), "Place order")
        self.page.note("back", {}, {"ok": True, "url": "https://shop.example.com/"})
        self.assertIsNone(self.page.label(3))
        self.page.note("close", {}, {"ok": True, "closed": True})
        self.assertEqual(self.page.url, "")

    def test_failed_actions_change_nothing(self):
        self.page.note("read", {}, shop_read())
        self.page.note("read", {}, {"ok": False, "code": "timeout"})
        self.assertEqual(self.page.label(1), "Buy now")

    def test_enter_on_focused_commit_element_or_checkout(self):
        self.page.note("read", {}, shop_read())
        self.assertEqual(self.page.confirm_needed(PRESS, {"key": "Enter"}), "")  # nothing focused, ordinary page
        self.page.note("type", {"index": 4, "text": "phone"}, {"ok": True, "typed": 5})
        self.assertEqual(self.page.confirm_needed(PRESS, {"key": "Enter"}), "")  # Enter in the search box
        self.page.note("click", {"index": 7}, {"ok": True, "url": "https://shop.example.com/product/42"})
        self.assertIn('"Send"', self.page.confirm_needed(PRESS, {"key": "enter"}))
        self.assertEqual(self.page.confirm_needed(PRESS, {"key": "Escape"}), "")
        self.page.note("open", {}, {"ok": True, "url": "https://shop.example.com/cart"})
        self.assertIn("checkout or sign-up page", self.page.confirm_needed(PRESS, {"key": "Enter"}))
        self.assertEqual(self.page.confirm_needed(PRESS, {"key": "Tab"}), "")

    def test_other_browser_tools_never_ask(self):
        self.page.note("open", {}, {"ok": True, "url": "https://shop.example.com/checkout"})
        for name in ("browse_type", "browse_read", "browse_scroll", "browse_open", "browse_back"):
            self.assertEqual(self.page.confirm_needed("mcp__browser__" + name, {"index": 1, "key": "Enter"}), "", name)


class HandlerKeepsMemory(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        browser.cancel_all()
        browser.PAGE.reset()
        self.addCleanup(browser.PAGE.reset)
        self.events: list[dict] = []
        patcher = mock.patch.object(browser.host, "emit", lambda event, **fields: self.events.append(fields))
        patcher.start()
        self.addCleanup(patcher.stop)

    async def test_read_result_is_remembered(self):
        task = asyncio.create_task(browser.make_handler("read", 2)({}))
        await asyncio.sleep(0)
        browser.deliver({"id": self.events[0]["id"], "result": shop_read()})
        await task
        self.assertEqual(browser.PAGE.label(3), "Place order")
        self.assertTrue(browser.confirm_needed(CLICK, {"index": 3}))


class FakeChannel:
    def __init__(self, answer=None):
        self.sent: list[dict] = []
        self.answer = answer

    def __call__(self, message):
        self.sent.append(message)
        if self.answer is not None:
            from jarvis_voice import approval

            asyncio.get_running_loop().call_soon(approval.APPROVALS.resolve, message["id"], self.answer)
        return True


class BrainFlow(unittest.TestCase):
    """agent.py: browser purchases ask whatever the approve_irreversible setting."""

    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        from jarvis_voice import approval

        self.agent, self.approval = agent, approval
        saved = (approval.APPROVALS._send, approval.APPROVALS._timeout)
        self.addCleanup(lambda: setattr(approval.APPROVALS, "_send", saved[0]))
        self.addCleanup(lambda: setattr(approval.APPROVALS, "_timeout", saved[1]))
        approval.APPROVALS._timeout = 0.05
        self.channel = FakeChannel()
        approval.APPROVALS._send = self.channel
        patcher = mock.patch.object(approval, "audit", lambda kind, **fields: None)
        patcher.start()
        self.addCleanup(patcher.stop)
        browser.PAGE.reset()
        self.addCleanup(browser.PAGE.reset)
        browser.PAGE.note("read", {}, shop_read())

    def brain(self, on: bool):
        async def listener(*_args, **_kwargs):
            return None

        config = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=False, approve_irreversible=on)
        return self.agent.AgentBrain(config, listener=listener)

    def decide(self, brain, name, args=None):
        return asyncio.run(brain._decide(name, dict(args or {}), None))

    def test_purchase_asks_even_with_setting_off_and_timeout_refuses(self):
        brain = self.brain(False)
        allowed, message = self.decide(brain, CLICK, {"index": 3})
        self.assertFalse(allowed)
        self.assertEqual(message, browser.CONFIRM_DECLINED)
        self.assertEqual(len(self.channel.sent), 1)
        self.assertIn('"Place order"', self.channel.sent[0]["summary"])
        self.assertNotIn(self.channel.sent[0]["id"], message)

    def test_declined_with_setting_on(self):
        self.channel.answer = False
        brain = self.brain(True)
        allowed, message = self.decide(brain, CLICK, {"index": 6})
        self.assertFalse(allowed)
        self.assertEqual(message, browser.CONFIRM_DECLINED)

    def test_approved_purchase_runs_once_asked(self):
        self.channel.answer = True
        brain = self.brain(True)
        self.assertEqual(self.decide(brain, CLICK, {"index": 1}), (True, ""))
        self.assertEqual(len(self.channel.sent), 1)

    def test_ordinary_click_and_enter_do_not_ask(self):
        brain = self.brain(False)
        self.assertEqual(self.decide(brain, CLICK, {"index": 0}), (True, ""))
        self.assertEqual(self.decide(brain, PRESS, {"key": "Enter"}), (True, ""))
        self.assertEqual(self.channel.sent, [])

    def test_enter_on_checkout_page_asks(self):
        browser.PAGE.note("open", {}, {"ok": True, "url": "https://shop.example.com/checkout/payment"})
        brain = self.brain(False)
        self.assertFalse(self.decide(brain, PRESS, {"key": "Enter"})[0])
        self.assertIn("checkout or sign-up page", self.channel.sent[0]["summary"])

    def test_hook_waits_for_the_answer_when_browser_is_on(self):
        brain = self.brain(False)
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_BROWSER": "1"}):
            self.assertGreater(brain._options().hooks["PreToolUse"][0].timeout, self.approval.APPROVALS.timeout_secs)


if __name__ == "__main__":
    unittest.main()
