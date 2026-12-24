"""Plan I4 (true usage figures) and I10 (routing uses what is defined).

usage.py: cache-read tokens and the ladder rung are stored; totals() groups by model, keeps the
reported cost apart from an estimate, never turns "unknown" into 0, and names the last turn's brain.
usage_prices.py: the estimate table. The writers: research, the world brief, the soul, the Visual
Hub, the interpreter and background tasks all reach the log. Routing: the strong brain and the
meeting summary's local-first route, both off by default.

No model call, no network: the SDK client is the scripted fake of the test_cov2_* files.
"""

from __future__ import annotations

import json
import sys
import tempfile
import time
import unittest
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import claude_agent_sdk  # noqa: E402

from jarvis_voice import brain_ladder, config, interpreter, research, usage, usage_prices, visual, world  # noqa: E402
from jarvis_voice.agent_app_tools import AppToolsMixin  # noqa: E402
from jarvis_voice.config import Brain, Keys  # noqa: E402
from jarvis_voice.provider_health import ProviderHealth  # noqa: E402
from jarvis_voice.tasks import runner as task_runner  # noqa: E402
from jarvis_voice.tasks.runner import RoundResult, Route  # noqa: E402

from tests import test_cov2_interpreter, test_cov2_soul, test_cov2_visual, test_cov2_world  # noqa: E402
from tests.test_tasks import Base, agent_def  # noqa: E402

DAY = 86400.0
OLLAMA_URL = "http://192.168.10.249:11434"
USED = {"input_tokens": 1000, "output_tokens": 200, "cache_read_input_tokens": 5000, "cache_creation_input_tokens": 7}


class UsageDir:
    """Sends usage.record to a folder of this test (the suite's own data folder is shared)."""

    def use_usage_dir(self) -> Path:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        folder = Path(tmp.name)
        patch = mock.patch.object(usage, "usage_dir", lambda: folder)
        patch.start()
        self.addCleanup(patch.stop)
        self.usage_root = folder
        return folder

    def logged(self) -> list[dict]:
        out: list[dict] = []
        for path in sorted(self.usage_root.glob("usage-*.jsonl")):
            out += [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
        return out


# ── usage_prices.py ──────────────────────────────────────────────────────────


class PriceTests(unittest.TestCase):
    def test_listed_models_have_a_price(self) -> None:
        self.assertEqual(usage_prices.price_of("anthropic", "claude-haiku-5-5"), (0.10, 0.50, 0.01))
        self.assertEqual(usage_prices.price_of("openrouter", "anthropic/claude-haiku-5.5"), (0.10, 0.50, 0.01))
        self.assertEqual(usage_prices.price_of("anthropic", "claude-sonnet-5-5-20261001"), (2.00, 10.00, 0.10))
        self.assertEqual(usage_prices.price_of("gemini", "gemini-3.5-flash-lite"), (0.30, 2.50, 0.03))

    def test_a_version_is_never_confused_with_a_longer_one(self) -> None:
        # "sonnet-5" and "sonnet-5-5" are different models with different cache prices.
        self.assertEqual(usage_prices.price_of("anthropic", "claude-sonnet-5")[2], 0.20)
        self.assertEqual(usage_prices.price_of("anthropic", "claude-sonnet-5-20260601")[2], 0.20)
        self.assertEqual(usage_prices.price_of("anthropic", "claude-sonnet-5-5")[2], 0.10)

    def test_an_unknown_brain_has_no_price_never_a_guess(self) -> None:
        for provider, model in (
            ("ollama", "qwen3:8b"), ("cloud", "claude-sonnet-5"), ("groq", "llama-3.3-70b-versatile"),
            ("gemini", "gemini-flash-latest"), ("gemini", "gemini-9-ultra"), ("openrouter", "openai/gpt-oss-120b"),
            ("anthropic", "claude-haiku-9"), ("anthropic", "claude-haiku-5-5-turbo"), ("anthropic", ""), ("", "claude-haiku-5-5"),
        ):
            self.assertIsNone(usage_prices.price_of(provider, model), (provider, model))
            self.assertIsNone(usage_prices.estimate(provider, model, 1000, 1000), (provider, model))

    def test_the_estimate_counts_fresh_cached_and_written_tokens(self) -> None:
        # 1M fresh at $0.10 + 1M out at $0.50 + 1M cache read at $0.01
        self.assertEqual(usage_prices.estimate("anthropic", "claude-haiku-5-5", 1_000_000, 1_000_000, 1_000_000), 0.61)
        self.assertEqual(usage_prices.estimate("gemini", "gemini-3.5-flash-lite", 2_000_000, None), 0.6)

    def test_no_token_counts_means_no_estimate(self) -> None:
        self.assertIsNone(usage_prices.estimate("anthropic", "claude-haiku-5-5", None, None, 500))
        self.assertIsNone(usage_prices.estimate("anthropic", "claude-haiku-5-5", "many", -3))

    def test_the_announced_2027_price_applies_from_january(self) -> None:
        before = time.mktime((2026, 12, 31, 12, 0, 0, 0, 0, -1))
        after = time.mktime((2027, 1, 1, 12, 0, 0, 0, 0, -1))
        self.assertEqual(usage_prices.price_of("gemini", "gemini-3.8-flash", before), (0.75, 3.75, 0.075))
        self.assertEqual(usage_prices.price_of("gemini", "gemini-3.8-flash", after), (1.50, 7.50, 0.15))
        self.assertEqual(usage_prices.price_of("gemini", "gemini-3.5-flash-lite", after), (0.30, 2.50, 0.03))

    def test_the_table_carries_its_date(self) -> None:
        self.assertRegex(usage_prices.AS_OF, r"^\d{4}-\d{2}-\d{2}$")


# ── usage.py ─────────────────────────────────────────────────────────────────


class UsageTotalsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.now = time.mktime((2026, 12, 2, 12, 0, 0, 0, 0, -1))

    def rec(self, provider, model, age_days=1.0, **fields):
        return usage.record(provider, model, now=self.now - age_days * DAY, root=self.root, **fields)

    def test_cache_read_tokens_and_the_rung_are_stored(self) -> None:
        entry = self.rec("anthropic", "claude-haiku-5-5", input_tokens=10, output_tokens=2, cache_read_tokens=900, rung=1)
        self.assertEqual((entry["cache_read_tokens"], entry["rung"]), (900, 1))
        stored = json.loads((self.root / "usage-2026-12.jsonl").read_text(encoding="utf-8"))
        self.assertEqual((stored["cache_read_tokens"], stored["rung"]), (900, 1))
        bad = self.rec("anthropic", "m", cache_read_tokens="lots", rung=-2)
        self.assertEqual((bad["cache_read_tokens"], bad["rung"]), (None, None))

    def test_totals_are_grouped_by_model(self) -> None:
        self.rec("anthropic", "claude-haiku-5-5", input_tokens=100, output_tokens=10, cost_usd=0.01, cache_read_tokens=40)
        self.rec("anthropic", "claude-haiku-5-5", input_tokens=50, output_tokens=5, cost_usd=0.02, cache_read_tokens=60)
        self.rec("anthropic", "claude-opus-5-5", input_tokens=7, output_tokens=1, cost_usd=0.5)
        self.rec("ollama", "qwen3:8b", input_tokens=30, output_tokens=3)
        result = usage.totals(30, now=self.now, root=self.root)
        self.assertEqual(sorted(result["by_model"]), ["anthropic:claude-haiku-5-5", "anthropic:claude-opus-5-5", "ollama:qwen3:8b"])
        haiku = result["by_model"]["anthropic:claude-haiku-5-5"]
        self.assertEqual((haiku["provider"], haiku["model"]), ("anthropic", "claude-haiku-5-5"))
        self.assertEqual((haiku["calls"], haiku["input_tokens"], haiku["output_tokens"], haiku["cache_read_tokens"]), (2, 150, 15, 100))
        self.assertEqual(haiku["cost_usd"], 0.03)
        self.assertEqual(result["cache_read_tokens"], 100)
        self.assertEqual(result["by_provider"]["anthropic"]["calls"], 3)

    def test_an_estimate_is_kept_apart_from_a_reported_cost(self) -> None:
        self.rec("anthropic", "claude-haiku-5-5", input_tokens=1_000_000, output_tokens=0, cost_usd=0.25)   # reported
        self.rec("openrouter", "anthropic/claude-haiku-5.5", input_tokens=1_000_000, output_tokens=1_000_000)  # estimated
        result = usage.totals(30, now=self.now, root=self.root)
        self.assertEqual(result["cost_usd"], 0.25)
        self.assertEqual(result["est_cost_usd"], 0.6)
        self.assertEqual(result["unpriced_calls"], 0)
        self.assertEqual(result["prices_as_of"], usage_prices.AS_OF)
        # A line with a reported cost is never estimated a second time.
        self.assertIsNone(result["by_provider"]["anthropic"]["est_cost_usd"])
        self.assertIsNone(result["by_provider"]["openrouter"]["cost_usd"])
        self.assertEqual(result["by_model"]["openrouter:anthropic/claude-haiku-5.5"]["est_cost_usd"], 0.6)

    def test_no_price_stays_null_not_zero(self) -> None:
        self.rec("ollama", "qwen3:8b", input_tokens=5000, output_tokens=900)
        self.rec("cloud", "claude-sonnet-5", input_tokens=5000, output_tokens=900)
        result = usage.totals(30, now=self.now, root=self.root)
        self.assertIsNone(result["cost_usd"])
        self.assertIsNone(result["est_cost_usd"])
        self.assertEqual(result["unpriced_calls"], 2)
        for bucket in (result["by_provider"]["ollama"], result["by_model"]["cloud:claude-sonnet-5"]):
            self.assertIsNone(bucket["cost_usd"])
            self.assertIsNone(bucket["est_cost_usd"])
            self.assertEqual(bucket["unpriced_calls"], 1)

    def test_older_lines_without_the_new_fields_still_count(self) -> None:
        old = {"ts": self.now - DAY, "provider": "gemini", "model": "gemini-3.5-flash-lite", "kind": "voice_turn", "ok": True,
               "input_tokens": 1_000_000, "output_tokens": 0, "cost_usd": None, "duration_ms": 10}
        (self.root / "usage-2026-12.jsonl").write_text(json.dumps(old) + "\n", encoding="utf-8")
        result = usage.totals(30, now=self.now, root=self.root)
        self.assertEqual((result["calls"], result["cache_read_tokens"], result["est_cost_usd"]), (1, 0, 0.3))
        self.assertEqual(result["last_turn"]["rung"], None)

    def test_the_last_turn_names_the_brain_that_answered(self) -> None:
        self.assertIsNone(usage.totals(30, now=self.now, root=self.root)["last_turn"])
        self.rec("anthropic", "claude-sonnet-5-5", age_days=3, kind="voice_turn", rung=0)
        self.rec("ollama", "qwen3:8b", age_days=2, kind="work", ok=False, rung=1)
        self.rec("anthropic", "claude-haiku-5-5", age_days=1, kind="reflection")   # not a conversation turn
        last = usage.totals(30, now=self.now, root=self.root)["last_turn"]
        self.assertEqual((last["provider"], last["model"], last["kind"], last["ok"], last["rung"]), ("ollama", "qwen3:8b", "work", False, 1))

    def test_the_new_kinds_are_kept(self) -> None:
        kinds = ("brief", "reflection", "visual", "translation", "memory_digest", "research", "summary")
        for kind in kinds:
            self.rec("anthropic", "m", kind=kind)
        self.assertEqual(sorted(usage.totals(30, now=self.now, root=self.root)["by_kind"]), sorted(kinds))

    def test_record_result_reads_only_numbers(self) -> None:
        message = SimpleNamespace(usage=USED, total_cost_usd=0.02, duration_ms=1234, is_error=False, result="SECRET ANSWER")
        entry = usage.record_result("Anthropic", "claude-haiku-5-5", message, kind="research", root=self.root)
        self.assertEqual((entry["provider"], entry["kind"], entry["ok"]), ("anthropic", "research", True))
        self.assertEqual((entry["input_tokens"], entry["output_tokens"], entry["cache_read_tokens"]), (1000, 200, 5000))
        self.assertEqual((entry["cost_usd"], entry["duration_ms"]), (0.02, 1234))
        [path] = list(self.root.glob("usage-*.jsonl"))
        self.assertNotIn("SECRET", path.read_text(encoding="utf-8"))

    def test_record_result_keeps_claude_codes_cost_only_for_the_anthropic_key(self) -> None:
        message = SimpleNamespace(usage=USED, total_cost_usd=0.02, duration_ms=5, is_error=True)
        for provider in ("gemini", "openrouter", "ollama", "cloud"):
            entry = usage.record_result(provider, "m", message, kind="summary", root=self.root)
            self.assertIsNone(entry["cost_usd"], provider)
            self.assertFalse(entry["ok"])

    def test_record_result_never_raises(self) -> None:
        self.assertIsNone(usage.record_result("", "m", object(), kind="research", root=self.root))
        entry = usage.record_result("gemini", "m", SimpleNamespace(usage="nonsense"), kind="research", root=self.root)
        self.assertEqual((entry["input_tokens"], entry["output_tokens"]), (None, None))
        with mock.patch.object(usage, "record", side_effect=RuntimeError("disk")):
            self.assertIsNone(usage.record_result("gemini", "m", SimpleNamespace(usage={}), kind="research"))


# ── The writers ──────────────────────────────────────────────────────────────


class ResearchAskTests(UsageDir, unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.use_usage_dir()
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.env = {"CLAUDE_CONFIG_DIR": tmp.name}

        class Client(test_cov2_interpreter.FakeClient):
            made = []
            connect_error = None
            answer = staticmethod(lambda prompt: [test_cov2_interpreter.said("an answer"), test_cov2_interpreter.result(usage=USED, total_cost_usd=0.5)])

        sdk = mock.patch.object(claude_agent_sdk, "ClaudeSDKClient", Client)
        sdk.start()
        self.addCleanup(sdk.stop)

    async def test_each_call_is_logged_as_research(self) -> None:
        ask = research.sdk_ask("gemini-3.5-flash-lite", self.env, provider="gemini")
        self.assertEqual(await ask("What is known about heat pumps?"), "an answer")
        [line] = self.logged()
        self.assertEqual((line["provider"], line["model"], line["kind"], line["ok"]), ("gemini", "gemini-3.5-flash-lite", "research", True))
        self.assertEqual((line["input_tokens"], line["output_tokens"], line["cache_read_tokens"]), (1000, 200, 5000))
        self.assertIsNone(line["cost_usd"])   # Claude Code's figure means nothing for a Gemini brain
        self.assertNotIn("heat pumps", json.dumps(line))

    async def test_without_a_provider_nothing_is_logged(self) -> None:
        self.assertEqual(await research.sdk_ask("m", self.env)("q"), "an answer")
        self.assertEqual(self.logged(), [])


class AgentTurnUsageTests(UsageDir, unittest.IsolatedAsyncioTestCase):
    """The conversation brain's own line: which rung answered, and the cache-read tokens."""

    def setUp(self) -> None:
        self.use_usage_dir()
        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)

    async def record(self, **config_fields) -> dict:
        from jarvis_voice.agent import AgentBrain

        base = dict(ladder=[], rung=0, brain_label="anthropic:claude-haiku-5-5", model="claude-haiku-5-5", voice=True)
        base.update(config_fields)
        message = SimpleNamespace(is_error=False, api_error_status=None, errors=[], duration_ms=900, usage=USED, total_cost_usd=0.004)
        await AgentBrain._record_brain_use(SimpleNamespace(_config=SimpleNamespace(**base)), message, False)
        return self.logged()[-1]

    async def test_the_main_brain_is_rung_zero(self) -> None:
        line = await self.record()
        self.assertEqual((line["provider"], line["model"], line["kind"], line["rung"]), ("anthropic", "claude-haiku-5-5", "voice_turn", 0))
        self.assertEqual((line["cache_read_tokens"], line["cost_usd"]), (5000, 0.004))

    async def test_a_turn_answered_by_a_spare_brain_says_so(self) -> None:
        rungs = [brain_ladder.Rung(label="anthropic:claude-haiku-5-5", model="claude-haiku-5-5"),
                 brain_ladder.Rung(label="ollama:qwen3:8b", model="qwen3:8b")]
        line = await self.record(ladder=rungs, rung=1, model="qwen3:8b", voice=False)
        self.assertEqual((line["provider"], line["model"], line["kind"], line["rung"]), ("ollama", "qwen3:8b", "work", 1))
        self.assertIsNone(line["cost_usd"])
        last = usage.totals(1)["last_turn"]
        self.assertEqual((last["provider"], last["model"], last["rung"]), ("ollama", "qwen3:8b", 1))


class InterpreterUsageTests(UsageDir, unittest.IsolatedAsyncioTestCase):
    async def test_a_translated_line_is_logged(self) -> None:
        self.use_usage_dir()
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)

        class Client(test_cov2_interpreter.FakeClient):
            made = []
            connect_error = None
            answer = staticmethod(lambda prompt: [test_cov2_interpreter.said("translated"), test_cov2_interpreter.result(usage=USED)])

        with mock.patch.object(claude_agent_sdk, "ClaudeSDKClient", Client):
            translator = interpreter.SdkTranslator("qwen3:8b", {}, tmp.name, provider="ollama")
            self.assertEqual(await translator("Hello"), "translated")
            await translator.close()
            silent = interpreter.SdkTranslator("qwen3:8b", {}, tmp.name)
            await silent("Hello")
            await silent.close()
        [line] = self.logged()
        self.assertEqual((line["provider"], line["model"], line["kind"]), ("ollama", "qwen3:8b", "translation"))

    def test_the_sessions_translator_knows_its_provider(self) -> None:
        settings = SimpleNamespace(uses_agent=True, brain=Brain(provider="openrouter", model="anthropic/claude-haiku-5.5"))
        with mock.patch("jarvis_voice.pipeline.agent_env", lambda settings, home: {}):
            translator = interpreter.sdk_translator(settings)
        self.assertEqual(translator._provider, "openrouter")


class WorldUsageTests(UsageDir, test_cov2_world.WorldCase):
    async def test_the_brief_is_logged(self) -> None:
        self.use_usage_dir()
        done = await self.brief([test_cov2_world.said('{"items": []}'), test_cov2_world.result(usage=USED, total_cost_usd=0.03)])
        self.assertEqual(done["status"], "done")
        [line] = self.logged()
        self.assertEqual((line["provider"], line["model"], line["kind"], line["ok"]), ("anthropic", "claude-sonnet-5-5", "brief", True))
        self.assertEqual((line["cost_usd"], line["cache_read_tokens"]), (0.03, 5000))

    async def test_a_brief_that_never_reached_the_brain_logs_nothing(self) -> None:
        self.use_usage_dir()
        self.Client.connect_error = RuntimeError("no process")
        self.assertTrue((await world.run(self.payload()))["ok"])
        self.assertEqual((await self.done())["status"], "failed")
        self.assertEqual(self.logged(), [])


class SoulUsageTests(UsageDir, test_cov2_soul.SoulCase):
    async def test_the_souls_thought_is_logged(self) -> None:
        self.use_usage_dir()
        done = await self.think_through([test_cov2_soul.said('{"speak": false}'), test_cov2_soul.result(usage=USED, total_cost_usd=0.0021)])
        self.assertEqual(done["status"], "done")
        [line] = self.logged()
        self.assertEqual((line["provider"], line["kind"], line["ok"], line["cost_usd"]), ("anthropic", "reflection", True, 0.0021))
        self.assertEqual(line["model"], done["model"])   # the light model the soul really ran on


class VisualUsageTests(UsageDir, test_cov2_visual.VisualCase):
    def answer(self, text: str = "Summary.") -> list:
        return [test_cov2_visual.said(text), test_cov2_visual.result(usage=USED)]

    def local_config(self, **extra) -> dict:
        base = test_cov2_visual.custom_config()
        base["fallback"] = [{"provider": "ollama", "model": "qwen3:8b", "url": OLLAMA_URL}]
        base.update(extra)
        return base

    async def test_a_page_is_logged_as_visual_and_a_meeting_as_summary(self) -> None:
        self.use_usage_dir()
        await self.draw(self.answer("<html></html>"))
        await self.draw(self.answer(), run="v2", kind="meeting")
        self.assertEqual([(line["kind"], line["provider"], line["model"]) for line in self.logged()],
                         [("visual", "anthropic", "claude-sonnet-5-5"), ("summary", "anthropic", "claude-sonnet-5-5")])

    # ── Plan I10: the meeting summary's local-first route ───────────────────

    async def test_off_by_default_the_summary_stays_on_the_main_brain(self) -> None:
        self.use_usage_dir()
        await self.draw(self.answer(), kind="meeting", config=self.local_config())
        self.assertEqual(self.Client.made[0].options.model, "claude-sonnet-5-5")
        self.assertEqual(self.logged()[0]["provider"], "anthropic")

    async def test_with_the_switch_on_the_local_brain_writes_the_summary(self) -> None:
        self.use_usage_dir()
        await self.draw(self.answer(), kind="meeting", config=self.local_config(summary_local=True))
        self.assertEqual(self.Client.made[0].options.model, "qwen3:8b")
        [line] = self.logged()
        self.assertEqual((line["provider"], line["model"], line["kind"]), ("ollama", "qwen3:8b", "summary"))

    async def test_a_page_never_moves_to_the_local_brain(self) -> None:
        self.use_usage_dir()
        await self.draw(self.answer("<html></html>"), config=self.local_config(summary_local=True))
        self.assertEqual(self.Client.made[0].options.model, "claude-sonnet-5-5")

    async def test_a_local_brain_busy_with_the_users_turn_leaves_the_summary_on_the_main_brain(self) -> None:
        self.use_usage_dir()
        visual.bg_gate.GATE.turn_started("the user")
        await self.draw(self.answer(), kind="meeting", config=self.local_config(summary_local=True))
        self.assertEqual(self.Client.made[0].options.model, "claude-sonnet-5-5")

    async def test_the_background_gate_knows_the_main_brain_job_after_the_local_one_failed(self) -> None:
        """Owner finding (engine-b, visual I10): while the main brain writes the follow-up, bg_gate must
        count the visual job as running, and every start is matched by exactly one end."""
        self.use_usage_dir()
        started, ended, open_at_attempt = [], [], []
        real_start, real_end, real_attempt = visual.bg_gate.job_started, visual.bg_gate.job_ended, visual._Job.attempt

        def on_start(kind, run_id, settings, stop):
            started.append((kind, run_id, settings.brain.provider))
            real_start(kind, run_id, settings, stop)

        def on_end(kind, run_id):
            ended.append((kind, run_id))
            real_end(kind, run_id)

        async def attempt(job, *args, **kwargs):
            open_at_attempt.append(len(started) - len(ended))
            return await real_attempt(job, *args, **kwargs)

        self.Client.scripts.append([RuntimeError("local brain fell over")])
        with mock.patch.object(visual.bg_gate, "job_started", on_start), \
                mock.patch.object(visual.bg_gate, "job_ended", on_end), \
                mock.patch.object(visual._Job, "attempt", attempt):
            await self.draw(self.answer(), kind="meeting", config=self.local_config(summary_local=True))
        self.assertEqual([c.options.model for c in self.Client.made][:2], ["qwen3:8b", "claude-sonnet-5-5"])
        self.assertEqual(open_at_attempt, [1, 1], "a visual job is known to bg_gate during both attempts")
        self.assertEqual(len(started), 2)
        self.assertEqual(len(ended), 2)
        self.assertEqual(started[1][2], "anthropic")

    def test_only_a_local_brain_is_ever_chosen(self) -> None:
        cloud_spare = SimpleNamespace(
            summary_local=True, is_cloud=False, keys=Keys(anthropic="a", openrouter="o"),
            brain=Brain(provider="anthropic", model="claude-sonnet-5-5"),
            fallback=[Brain(provider="openrouter", model="anthropic/claude-haiku-5.5")],
        )
        self.assertIsNone(visual.summary_brain(cloud_spare))
        on_cloud = SimpleNamespace(summary_local=True, is_cloud=True, brain=Brain(), fallback=[Brain(provider="ollama", model="q", url=OLLAMA_URL)])
        self.assertIsNone(visual.summary_brain(on_cloud))


# ── Plan I10: the strong brain ───────────────────────────────────────────────


def claude() -> Brain:
    return Brain(provider="anthropic", model="claude-haiku-5-5")


def opus() -> Brain:
    return Brain(provider="openrouter", model="anthropic/claude-opus-5.5")


def local() -> Brain:
    return Brain(provider="ollama", model="qwen3:8b", url=OLLAMA_URL)


def settings(main, fallback=(), strong="", **extra):
    return SimpleNamespace(brain=main, fallback=list(fallback), keys=Keys(anthropic="sk-test", openrouter="or-test"),
                           is_cloud=False, strong_brain=strong, **extra)


def names(brains) -> list[str]:
    return [f"{b.provider}:{b.model}" for b in brains]


class StrongRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)

    def test_nothing_marked_keeps_the_usual_order(self) -> None:
        s = settings(claude(), [opus(), local()])
        for kind in brain_ladder.ROUTE_KINDS:
            if kind == "summary":
                continue
            self.assertEqual(names(brain_ladder.route(kind, s, None)),
                             ["anthropic:claude-haiku-5-5", "openrouter:anthropic/claude-opus-5.5", "ollama:qwen3:8b"], kind)
        self.assertEqual(brain_ladder.route("research", s, None), brain_ladder.route("background_task", s, None))

    def test_the_strong_brain_goes_first_for_research_only(self) -> None:
        s = settings(claude(), [opus(), local()], strong="openrouter")
        self.assertEqual(names(brain_ladder.route("research", s, None)),
                         ["openrouter:anthropic/claude-opus-5.5", "anthropic:claude-haiku-5-5", "ollama:qwen3:8b"])
        for kind in ("voice_turn", "work", "background_task"):
            self.assertEqual(names(brain_ladder.route(kind, s, None))[0], "anthropic:claude-haiku-5-5", kind)

    def test_a_strong_brain_that_is_not_configured_changes_nothing(self) -> None:
        s = settings(claude(), [local()], strong="gemini")
        self.assertEqual(names(brain_ladder.route("research", s, None)), ["anthropic:claude-haiku-5-5", "ollama:qwen3:8b"])

    def test_local_only_mode_never_gets_a_cloud_strong_brain(self) -> None:
        s = settings(claude(), [opus(), local()], strong="openrouter")
        self.assertEqual(names(brain_ladder.route("research", s, None, local_only=True)), ["ollama:qwen3:8b"])

    def test_a_strong_brain_whose_circuit_is_open_is_skipped(self) -> None:
        health = ProviderHealth(clock=lambda: 0.0)
        for _ in range(3):
            health.record("openrouter", False, None, "unreachable")
        s = settings(claude(), [opus()], strong="openrouter")
        self.assertEqual(names(brain_ladder.route("research", s, health)), ["anthropic:claude-haiku-5-5"])


class StrongConfigTests(unittest.TestCase):
    def payload(self, **extra) -> dict:
        base = {
            "mode": "custom", "voice": "live", "keys": {"gemini": "g-key", "anthropic": "a-key", "openrouter": "o-key"},
            "brain": {"provider": "anthropic", "model": "claude-haiku-5-5"},
            "fallback": [{"provider": "openrouter", "model": "anthropic/claude-opus-5.5"}],
            "character": {"id": "c", "name": "N", "gender": "female", "prompt": "p"},
        }
        base.update(extra)
        return base

    def parse(self, **extra):
        return config._parse_app_config(self.payload(**extra))

    def test_off_by_default(self) -> None:
        app = self.parse()
        self.assertEqual((app.strong_brain, app.summary_local), ("", False))

    def test_only_a_configured_brain_can_be_strong(self) -> None:
        self.assertEqual(self.parse(strong_brain="openrouter").strong_brain, "openrouter")
        self.assertEqual(self.parse(strong_brain="Anthropic").strong_brain, "anthropic")
        for bad in ("gemini", "ollama", "nonsense", 5, None, ["openrouter"], "openrouter:anthropic/claude-opus-5.5"):
            self.assertEqual(self.parse(strong_brain=bad).strong_brain, "", bad)
        # A spare that cannot run (no key) is not on the ladder, so it cannot be the strong brain.
        self.assertEqual(self.parse(strong_brain="openrouter", keys={"anthropic": "a-key"}).strong_brain, "")

    def test_summary_local_needs_an_exact_true(self) -> None:
        self.assertTrue(self.parse(summary_local=True).summary_local)
        for bad in ("true", 1, None, "yes"):
            self.assertFalse(self.parse(summary_local=bad).summary_local, bad)

    def test_work_settings_carry_the_spares_only_with_the_summary_switch(self) -> None:
        self.assertEqual(config.work_settings(self.payload()).fallback, [])
        on = config.work_settings(self.payload(summary_local=True))
        self.assertEqual([rung.provider for rung in on.fallback], ["openrouter"])
        self.assertTrue(on.summary_local)


class StrongTaskTests(Base):
    def setUp(self) -> None:
        super().setUp()
        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)
        self.usage: list = []
        self.agents = {name: replace(agent_def(), name=name) for name in ("tester", "planning", "researcher")}

    def make(self, s):
        runner = self.runner(brain_env=lambda settings, brain, home: {"CLAUDE_CONFIG_DIR": home},
                             usage_log=lambda *a, **k: self.usage.append((a, k)), health=ProviderHealth())
        runner.settings = s
        return runner

    def run_task(self, s, agent: str) -> dict:
        self.factory.on_round = lambda index, session: RoundResult(
            text="done", session_id=session.spec.session_id, finished=True, result="answer", reported=True,
            input_tokens=10, output_tokens=2, cache_read_tokens=300, duration_ms=5)

        async def go():
            runner = self.make(s)
            task = runner.start(agent, "plan the move")
            runner.set_route(Route(model="claude-haiku-5-5", env={"CLAUDE_CONFIG_DIR": "C:/fake-home"}))
            await runner.wait_idle()
            return task["id"]

        return self.store.load(self.run_async(go()))

    def test_route_kind(self) -> None:
        self.assertEqual([task_runner.route_kind(name) for name in ("planning", "researcher", "general", "memory", "", None)],
                         ["research", "research", "background_task", "background_task", "background_task", "background_task"])

    def test_nothing_marked_every_agent_uses_the_main_brain(self) -> None:
        for agent in ("planning", "researcher", "tester"):
            self.assertEqual(self.run_task(settings(claude(), [opus()]), agent)["brain"], "anthropic:claude-haiku-5-5", agent)

    def test_planning_and_research_tasks_prefer_the_strong_brain(self) -> None:
        s = settings(claude(), [opus()], strong="openrouter")
        self.assertEqual(self.run_task(s, "planning")["brain"], "openrouter:anthropic/claude-opus-5.5")
        self.assertEqual(self.run_task(s, "researcher")["brain"], "openrouter:anthropic/claude-opus-5.5")
        self.assertEqual(self.run_task(s, "tester")["brain"], "anthropic:claude-haiku-5-5")

    def test_an_agents_own_model_line_still_wins(self) -> None:
        self.agents["planning"] = replace(agent_def(), name="planning", model="anthropic:claude-haiku-5-5")
        self.assertEqual(self.run_task(settings(claude(), [opus()], strong="openrouter"), "planning")["brain"], "anthropic:claude-haiku-5-5")

    def test_a_tasks_cache_read_tokens_reach_the_log(self) -> None:
        self.run_task(settings(claude()), "tester")
        _args, kwargs = self.usage[0]
        self.assertEqual(kwargs["cache_read_tokens"], 300)


class ResearchRouteTests(Base):
    """deep_research's writing calls: the brain's own route unless a strong brain is marked."""

    def brain(self, **config_fields):
        base = dict(model="claude-haiku-5-5", env={"CLAUDE_CONFIG_DIR": "C:/fake-home", "KEY": "main"}, thinking=None,
                    ladder=[], rung=0, brain_label="anthropic:claude-haiku-5-5")
        base.update(config_fields)
        return SimpleNamespace(_config=SimpleNamespace(**base))

    def with_runner(self, s) -> None:
        runner = self.runner(brain_env=lambda settings, brain, home: {"CLAUDE_CONFIG_DIR": home, "KEY": brain.provider},
                             usage_log=lambda *a, **k: None, health=ProviderHealth())
        runner.settings = s
        runner.route = Route(model="claude-haiku-5-5", env={"CLAUDE_CONFIG_DIR": "C:/fake-home"})
        patch = mock.patch.object(task_runner, "get_runner", lambda: runner)
        patch.start()
        self.addCleanup(patch.stop)
        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)

    def test_nothing_marked_is_the_brains_own_route(self) -> None:
        self.with_runner(settings(claude(), [opus()]))
        model, env, _thinking, provider = AppToolsMixin._research_route(self.brain())
        self.assertEqual((model, env["KEY"], provider), ("claude-haiku-5-5", "main", "anthropic"))

    def test_the_rung_in_use_names_the_provider(self) -> None:
        self.with_runner(settings(claude(), [opus()]))
        rungs = [brain_ladder.Rung(label="anthropic:claude-haiku-5-5", model="claude-haiku-5-5"),
                 brain_ladder.Rung(label="ollama:qwen3:8b", model="qwen3:8b")]
        _model, _env, _thinking, provider = AppToolsMixin._research_route(self.brain(ladder=rungs, rung=1, model="qwen3:8b"))
        self.assertEqual(provider, "ollama")

    def test_a_marked_strong_brain_writes_the_research(self) -> None:
        self.with_runner(settings(claude(), [opus()], strong="openrouter"))
        model, env, _thinking, provider = AppToolsMixin._research_route(self.brain())
        self.assertEqual((model, env["KEY"], provider), ("anthropic/claude-opus-5.5", "openrouter", "openrouter"))

    def test_a_broken_runner_falls_back_to_the_brains_own_route(self) -> None:
        with mock.patch.object(task_runner, "get_runner", side_effect=RuntimeError("no runner")):
            model, _env, _thinking, provider = AppToolsMixin._research_route(self.brain())
        self.assertEqual((model, provider), ("claude-haiku-5-5", "anthropic"))


class RunnerDocTests(unittest.TestCase):
    def test_the_docstring_no_longer_says_local_first_for_tasks(self) -> None:
        text = " ".join((task_runner.__doc__ or "").split())
        self.assertNotIn("a local (Ollama) one first", text)
        self.assertIn("NOT put first for a task", text)
        # ... and that is what route() does.
        s = settings(claude(), [local()])
        self.assertEqual(names(brain_ladder.route("background_task", s, None))[0], "anthropic:claude-haiku-5-5")


if __name__ == "__main__":
    unittest.main()
