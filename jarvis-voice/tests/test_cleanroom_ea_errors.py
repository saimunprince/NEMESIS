"""Clean-room (engine-a) black-box tests for jarvis_voice.errors: the error message the app shows.

Public API only (describe, code_for, is_permanent, is_rate_limited, scrub, PERMANENT,
CATEGORY_OF_CODE). See docs/cleanroom/engine-a.md, section "errors".
"""

from __future__ import annotations

import unittest
from types import SimpleNamespace as NS

from pipecat.services.llm_service import LLMService
from pipecat.services.stt_service import STTService
from pipecat.services.tts_service import TTSService
from pipecat.utils.errors import ErrorCategory

from jarvis_voice import errors


def _processor(base: type) -> object:
    """An instance of a subclass of a Pipecat service, without running its constructor."""
    cls = type(f"Fake{base.__name__}", (base,), {})
    cls.__abstractmethods__ = frozenset()
    return object.__new__(cls)


EARS, VOICE, BRAIN = _processor(STTService), _processor(TTSService), _processor(LLMService)


def _settings(*, cloud: bool = False, provider: str = "anthropic", gemini: str = "", token: str = "") -> NS:
    keys = NS(gemini=gemini, gemini_backup="", anthropic="", groq="", openrouter="")
    return NS(is_cloud=cloud, brain=NS(provider=provider), keys=keys, cloud=NS(token=token))


def _frame(error: str, processor: object = None, category: object = None) -> NS:
    return NS(error=error, processor=processor, category=category)


class DescribeShapeTest(unittest.TestCase):
    def test_the_message_has_exactly_the_fields_the_app_reads(self):
        out = errors.describe(_frame("API key not valid", EARS), _settings())
        self.assertEqual(set(out), {"type", "code", "part", "provider", "permanent", "fatal", "detail"})
        self.assertEqual(out["type"], "jarvis-error")

    def test_part_and_provider_follow_the_failing_service(self):
        cases = [
            (EARS, "ears", "gemini", "gemini_key_invalid"),
            (VOICE, "voice", "gemini", "gemini_key_invalid"),
            (BRAIN, "brain", "anthropic", "anthropic_key_invalid"),
            (None, "session", "", "session_key_invalid"),
        ]
        for processor, part, provider, code in cases:
            with self.subTest(part=part):
                out = errors.describe(_frame("API key not valid", processor), _settings())
                self.assertEqual((out["part"], out["provider"], out["code"]), (part, provider, code))
                self.assertTrue(out["permanent"])

    def test_on_jarvis_cloud_ears_and_voice_belong_to_cloud(self):
        for processor in (EARS, VOICE):
            out = errors.describe(_frame("invalid_token", processor), _settings(cloud=True))
            self.assertEqual(out["provider"], "cloud")
            self.assertEqual(out["code"], "cloud_signin")

    def test_only_the_ears_or_a_lost_engine_are_fatal(self):
        self.assertTrue(errors.describe(_frame("timed out", EARS), _settings())["fatal"])
        self.assertFalse(errors.describe(_frame("timed out", VOICE), _settings())["fatal"])
        self.assertFalse(errors.describe(_frame("timed out", BRAIN), _settings())["fatal"])
        self.assertTrue(errors.describe(_frame("jarvis:engine_lost: the brain process ended"), _settings())["fatal"])

    def test_network_words_give_the_plain_network_code(self):
        out = errors.describe(_frame("ConnectError: getaddrinfo failed", BRAIN), _settings())
        self.assertEqual(out["code"], "network")
        self.assertFalse(out["permanent"])


class CodedErrorTest(unittest.TestCase):
    def test_a_coded_error_keeps_its_code_and_detail(self):
        out = errors.describe(_frame("jarvis:gemini_daily_quota: the daily limit\nwas reached", VOICE), _settings())
        self.assertEqual(out["code"], "gemini_daily_quota")
        self.assertTrue(out["permanent"])
        self.assertEqual(out["detail"], "the daily limit was reached")

    def test_a_coded_rate_limit_is_not_permanent(self):
        out = errors.describe(_frame("jarvis:gemini_rate_limit: slow down", VOICE), _settings())
        self.assertEqual(out["code"], "gemini_rate_limit")
        self.assertFalse(out["permanent"])

    def test_permanent_is_decided_by_the_part_after_the_first_underscore(self):
        self.assertTrue(errors.describe(_frame("jarvis:cloud_no_plan: none"), _settings())["permanent"])
        self.assertTrue(errors.describe(_frame("jarvis:ollama_unreachable: off"), _settings())["permanent"])
        self.assertFalse(errors.describe(_frame("jarvis:cloud_unavailable: busy"), _settings())["permanent"])


class TextHintsTest(unittest.TestCase):
    def test_gateway_words_count_only_on_jarvis_cloud(self):
        text = "usage limit reached, quota resets at 10:00"
        self.assertEqual(errors.code_for(text, "cloud", cloud=True), "cloud_limit")
        # Off Cloud the same words fall through to the ordinary quota hint.
        self.assertEqual(errors.code_for(text, "gemini", cloud=False), "gemini_rate_limit")
        self.assertEqual(errors.code_for("insufficient_balance", "cloud", cloud=True), "cloud_no_plan")
        self.assertEqual(errors.code_for("insufficient_balance", "gemini", cloud=False), "gemini_failed")
        self.assertEqual(errors.code_for("prepayment credits are depleted", "cloud", cloud=True), "cloud_unavailable")

    def test_daily_quota_wins_over_the_general_quota_word(self):
        self.assertEqual(errors.code_for("Quota exceeded: requests per day", "gemini", cloud=False), "gemini_daily_quota")
        self.assertEqual(errors.code_for("GenerateRequestsPerDayPerProject quota", "gemini", cloud=False), "gemini_daily_quota")

    def test_common_provider_wordings(self):
        cases = [
            ("invalid x-api-key", "key_invalid"),
            ("No auth credentials found", "key_invalid"),
            ("Your credit balance is too low", "no_credit"),
            ("prompt is too long for this model", "context_too_small"),
            ("429 Too Many Requests", "rate_limit"),
            ("model_not_found: x", "model_not_found"),
            ("Overloaded", "overloaded"),
            ("something nobody knows", "failed"),
        ]
        for text, suffix in cases:
            with self.subTest(text=text):
                self.assertEqual(errors.code_for(text, "anthropic", cloud=False), f"anthropic_{suffix}")
        self.assertEqual(errors.code_for("Network is unreachable", "anthropic", cloud=False), "network")

    def test_the_category_is_used_only_when_no_words_match(self):
        out = errors.describe(_frame("odd", BRAIN, ErrorCategory.RATE_LIMIT), _settings())
        self.assertEqual(out["code"], "anthropic_rate_limit")
        out = errors.describe(_frame("odd", BRAIN, ErrorCategory.AUTHENTICATION), _settings())
        self.assertEqual(out["code"], "anthropic_key_invalid")
        out = errors.describe(_frame("Overloaded", BRAIN, ErrorCategory.AUTHENTICATION), _settings())
        self.assertEqual(out["code"], "anthropic_overloaded")
        out = errors.describe(_frame("odd", BRAIN), _settings())
        self.assertEqual(out["code"], "anthropic_failed")

    def test_is_permanent_and_is_rate_limited(self):
        self.assertTrue(errors.is_permanent("API_KEY_INVALID", cloud=False))
        self.assertTrue(errors.is_permanent("jarvis_auth failed", cloud=True))
        self.assertFalse(errors.is_permanent("jarvis_auth failed", cloud=False))
        self.assertFalse(errors.is_permanent("RESOURCE_EXHAUSTED", cloud=False))
        self.assertTrue(errors.is_rate_limited("RESOURCE_EXHAUSTED", cloud=False))
        self.assertFalse(errors.is_rate_limited("requests per day", cloud=False))


class ScrubTest(unittest.TestCase):
    def test_keys_and_the_cloud_token_are_masked_and_space_collapsed(self):
        settings = _settings(gemini="AIza-secret-1", token="tok-secret-2")
        out = errors.scrub("bad  key AIza-secret-1\n token tok-secret-2", settings)
        self.assertEqual(out, "bad key <key> token <key>")

    def test_the_text_is_cut_to_300_characters(self):
        self.assertEqual(len(errors.scrub("x" * 1000, _settings())), 300)

    def test_describe_never_returns_a_key(self):
        settings = _settings(gemini="AIza-secret-1")
        out = errors.describe(_frame("API key not valid: AIza-secret-1", EARS), settings)
        self.assertNotIn("AIza-secret-1", out["detail"])


class ConstantsTest(unittest.TestCase):
    def test_permanent_suffixes(self):
        self.assertEqual(
            set(errors.PERMANENT),
            {"key_invalid", "key_missing", "no_credit", "model_not_found", "daily_quota", "signin", "no_plan", "limit", "context_too_small", "unreachable"},
        )

    def test_category_of_code(self):
        self.assertEqual(errors.CATEGORY_OF_CODE["key_invalid"], ErrorCategory.AUTHENTICATION)
        self.assertEqual(errors.CATEGORY_OF_CODE["key_missing"], ErrorCategory.AUTHENTICATION)
        self.assertEqual(errors.CATEGORY_OF_CODE["rate_limit"], ErrorCategory.RATE_LIMIT)
        self.assertEqual(errors.CATEGORY_OF_CODE["daily_quota"], ErrorCategory.QUOTA)


class StatusAndTimeoutTest(unittest.TestCase):
    """A provider that sends only a status number, or a client library's own timeout name, still gets a
    code the app can word (29 Dec 2026): before, these were all `<provider>_failed`."""

    def test_a_bare_status_number_is_read_only_where_it_is_named_as_one(self):
        cases = [
            ("Error code: 429", "groq_rate_limit"),
            ("HTTP 429", "groq_rate_limit"),
            ("status_code: 429, body: {}", "groq_rate_limit"),
            ("server rejected WebSocket connection: HTTP 429", "groq_rate_limit"),
            ("Error code: 401", "groq_key_invalid"),
            ("401 Unauthorized", "groq_key_invalid"),
            ("Error code: 402", "groq_no_credit"),
            ("Error code: 500", "groq_overloaded"),
            ("request failed (status 503)", "groq_overloaded"),
            ("Error code: 502 - Bad Gateway", "groq_overloaded"),
            ("504 Gateway Timeout", "groq_overloaded"),
            # Not a status: three digits in ordinary text, a longer number, a status with no fixed meaning.
            ("the answer has 500 words", "groq_failed"),
            ("It used 4290 tokens", "groq_failed"),
            ("error code: 40112", "groq_failed"),
            ("403 Forbidden", "groq_failed"),
            ("Error code: 404", "groq_failed"),
        ]
        for text, code in cases:
            with self.subTest(text=text):
                self.assertEqual(errors.code_for(text, "groq", cloud=False), code)

    def test_words_still_win_over_the_number(self):
        self.assertEqual(errors.code_for("Error code: 429 - requests per day used up", "gemini", cloud=False), "gemini_daily_quota")
        self.assertEqual(errors.code_for("Error code: 400 - API key not valid", "gemini", cloud=False), "gemini_key_invalid")
        self.assertEqual(errors.code_for("Error code: 429 - usage limit reached", "cloud", cloud=True), "cloud_limit")

    def test_timeouts_and_dropped_connections_are_the_network_code(self):
        for text in (
            "APITimeoutError", "httpx.ReadTimeout", "asyncio.TimeoutError", "Request timed out.",
            "Connection reset by peer", "Server disconnected without sending a response.",
            "RemoteProtocolError: peer closed connection without sending complete message body",
            "All connection attempts failed", "Cannot connect to host api.example.com:443",
        ):
            with self.subTest(text=text):
                self.assertEqual(errors.code_for(text, "groq", cloud=False), "network")
                self.assertFalse(errors.is_permanent(text, cloud=False))

    def test_which_of_them_a_retry_cannot_help(self):
        self.assertTrue(errors.is_permanent("Error code: 401", cloud=False))
        self.assertTrue(errors.is_permanent("API key expired. Please renew the API key.", cloud=False))
        self.assertFalse(errors.is_permanent("Error code: 429", cloud=False))
        self.assertTrue(errors.is_rate_limited("HTTP 429", cloud=False))
        self.assertFalse(errors.is_permanent("Error code: 503", cloud=False))

    def test_the_message_for_the_app_carries_the_code(self):
        out = errors.describe(_frame("Error code: 429", BRAIN), _settings())
        self.assertEqual((out["code"], out["permanent"], out["fatal"]), ("anthropic_rate_limit", False, False))
        out = errors.describe(_frame("ReadTimeout", VOICE), _settings())
        self.assertEqual(out["code"], "network")


if __name__ == "__main__":
    unittest.main()
