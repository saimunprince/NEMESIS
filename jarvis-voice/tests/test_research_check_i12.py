"""Plan I12: the background researcher's result is checked against the pages the task opened
(jarvis_voice/tasks/research_check.py, wired in tasks/runner.py). Fakes only: no network, no model.

Run from the repo root:  node tools/run-py-tests.js voice -p "test_research_check_i12.py"
"""

from __future__ import annotations

import asyncio
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from loguru import logger  # noqa: E402

from jarvis_voice import local_only, research, safe_fetch  # noqa: E402
from jarvis_voice.tasks import guard, research_check  # noqa: E402
from jarvis_voice.tasks.agents import load_agents, parse_agent  # noqa: E402
from jarvis_voice.tasks.runner import Route, RoundResult, SdkSession, SessionSpec, TaskRunner  # noqa: E402
from jarvis_voice.tasks.store import TaskStore  # noqa: E402

logger.remove()
logger.add(sys.stderr, level="ERROR")

PAGE_A = ("<html><head><title>A</title></head><body><p>The bridge was opened to traffic in 1932 after six years "
          "of building work by the city council.</p><p>It carries four lanes.</p></body></html>")
PAGE_B = "<html><body><p>Visitors can walk across the bridge every day of the year without a ticket.</p></body></html>"

BRIEF = """The bridge is old and busy.

- It "was opened to traffic in 1932 after six years of building work" [1].
- It "was opened to traffic in 1950 by the king" [1].
- Walking across it is free [2].
- It "has a museum at the north end" [3].

Sources
[1] https://a.example/bridge
[2] https://www.b.example/walk/
[3] https://c.example/museum"""


class FakeFetch:
    def __init__(self, pages: dict[str, str], broken: tuple[str, ...] = ()) -> None:
        self.pages, self.broken, self.calls = pages, broken, []

    async def __call__(self, url: str) -> safe_fetch.Page:
        self.calls.append(url)
        if url in self.broken:
            raise safe_fetch.FetchError("gone")
        return safe_fetch.Page(url=url, final_url=url, status=200, content_type="text/html", text=self.pages[url])


def run(coro):
    return asyncio.run(coro)


class PureTests(unittest.TestCase):
    def test_split_sources(self) -> None:
        body, sources, links = research_check.split_sources(BRIEF)
        self.assertEqual(links, {1: "https://a.example/bridge", 2: "https://www.b.example/walk/", 3: "https://c.example/museum"})
        self.assertTrue(sources.startswith("Sources"))
        self.assertNotIn("https://", body)
        md = "Answer [1].\n\n## **Sources:**\n1. [Title](https://x.example/p). \n- 2) https://y.example/q"
        self.assertEqual(research_check.split_sources(md)[2], {1: "https://x.example/p", 2: "https://y.example/q"})
        self.assertEqual(research_check.split_sources("No list here [1].")[2], {})

    def test_lines_after_the_sources_list_are_checked_text(self) -> None:
        # Review finding 2: a claim written after the list used to pass through with no mark and no count.
        text = ('It "was opened to traffic in 1932 after six years of building work" [1].\n\nSources\n'
                '[1] https://a.example/bridge\n\nAlso, the bridge is made of solid gold and was built by aliens in 1700.\n\n'
                '- The toll is 500 dollars per car, says the city.')
        body, sources, links = research_check.split_sources(text)
        self.assertEqual(sources, "Sources\n[1] https://a.example/bridge")
        self.assertIn("solid gold", body)
        self.assertIn("500 dollars", body)
        out = run(research_check.check(text, ["https://a.example/bridge"], FakeFetch({"https://a.example/bridge": PAGE_A})))
        self.assertEqual((out.verified, out.uncertain), (1, 2))
        self.assertIn("built by aliens in 1700. (no source)", out.text)
        self.assertIn("500 dollars per car, says the city. (no source)", out.text)
        self.assertIn("2 uncertain in all", out.text.split("\n")[-1])

    def test_link_key_and_add_fetched(self) -> None:
        self.assertEqual(research_check.link_key("https://www.B.example/walk/#top"), research_check.link_key("http://b.example/walk"))
        self.assertNotEqual(research_check.link_key("https://b.example/walk?x=1"), research_check.link_key("https://b.example/walk"))
        out = research_check.add_fetched(["https://a.example/x"], ["https://a.example/x/", "ftp://no", "", "https://b.example/"])
        self.assertEqual(out, ["https://a.example/x", "https://b.example/"])

    def test_applies_only_to_researcher_when_on(self) -> None:
        on = SimpleNamespace(agent_limits=SimpleNamespace(research_check=True))
        off = SimpleNamespace(agent_limits=SimpleNamespace(research_check=False))
        self.assertTrue(research_check.applies("researcher", on))
        self.assertFalse(research_check.applies("general", on))
        self.assertFalse(research_check.applies("researcher", off))
        self.assertFalse(research_check.applies("researcher", None))

    def test_default_is_off(self) -> None:
        from jarvis_voice.config import AgentLimits, _file_settings

        self.assertFalse(AgentLimits().research_check)
        self.assertFalse(_file_settings().agent_limits.research_check)  # the shipped settings.toml


class CheckTests(unittest.TestCase):
    def test_marks_against_opened_pages_only(self) -> None:
        fetch = FakeFetch({"https://a.example/bridge": PAGE_A, "https://www.b.example/walk/": PAGE_B})
        # The task opened pages 1 and 2 (in other spellings); page 3 was only listed.
        out = run(research_check.check(BRIEF, ["http://a.example/bridge#x", "https://b.example/walk"], fetch))
        self.assertTrue(out.done)
        self.assertEqual(sorted(fetch.calls), ["https://a.example/bridge", "https://www.b.example/walk/"])
        self.assertEqual((out.verified, out.unverified, out.not_checked), (1, 2, 1))
        self.assertEqual((out.cited, out.read, out.not_opened, out.unreadable), (3, 2, 1, 0))
        lines = out.text.split("\n")
        self.assertEqual(lines[0], "The bridge is old and busy. (no source)")   # the answer first (finding 5)
        self.assertTrue(lines[-1].startswith("*Quote check in code, against the pages this task opened: 1 checked, 2 unverified, 1 not checked"))
        self.assertIn('six years of building work" [1].', out.text)                       # found: no mark
        self.assertIn('in 1950 by the king" [1] (unverified)', out.text)                  # not in page 1
        self.assertIn('museum at the north end" [3] (unverified)', out.text)              # page 3 never opened
        self.assertIn("Walking across it is free [2] (not checked)", out.text)            # no quote
        self.assertIn("The bridge is old and busy. (no source)", out.text)
        self.assertIn("Sources\n[1] https://a.example/bridge\n[2] https://www.b.example/walk/\n[3] https://c.example/museum\n\n*Quote check", out.text)
        self.assertEqual(out.record()["verified"], 1)
        self.assertNotIn("text", out.record())

    def test_unreadable_page_leaves_quotes_unverified(self) -> None:
        fetch = FakeFetch({}, broken=("https://a.example/bridge",))
        out = run(research_check.check(BRIEF, ["https://a.example/bridge"], fetch))
        self.assertEqual((out.verified, out.unverified, out.unreadable, out.read), (0, 3, 1, 0))
        self.assertIn("1 not readable now or over the limits", out.text.split("\n")[-1])

    def test_no_sources_list_is_said(self) -> None:
        fetch = FakeFetch({})
        out = run(research_check.check("Just an answer [1].", ["https://a.example/bridge"], fetch))
        self.assertFalse(out.done)
        self.assertEqual(fetch.calls, [])
        self.assertTrue(out.text.startswith("Just an answer [1]."))
        self.assertTrue(out.text.endswith("None of the claims above is checked.*"))
        self.assertIn("*Quote check: not done — the result has no numbered Sources list", out.text)

    def test_local_only_reads_nothing(self) -> None:
        fetch = FakeFetch({"https://a.example/bridge": PAGE_A})
        with mock.patch.object(local_only, "active", return_value=True):
            out = run(research_check.check(BRIEF, ["https://a.example/bridge"], fetch))
        self.assertEqual(fetch.calls, [])
        self.assertFalse(out.done)
        self.assertIn("Local-only mode is on", out.text.split("\n")[-1])

    def test_page_cap(self) -> None:
        fetch = FakeFetch({"https://a.example/bridge": PAGE_A, "https://www.b.example/walk/": PAGE_B})
        out = run(research_check.check(BRIEF, ["https://a.example/bridge", "https://b.example/walk"], fetch, max_pages=1))
        self.assertEqual(fetch.calls, ["https://a.example/bridge"])
        self.assertEqual(out.unreadable, 1)

    def test_reuses_deep_research_checker(self) -> None:
        with mock.patch.object(research, "verify", wraps=research.verify) as spy:
            run(research_check.check(BRIEF, ["https://a.example/bridge"], FakeFetch({"https://a.example/bridge": PAGE_A})))
        spy.assert_called_once()

    def test_cancel_cancels_the_page_reads(self) -> None:
        # Review finding 3: a stopped task's check left its page reads running.
        started, finished = [], []

        async def slow(url: str) -> safe_fetch.Page:
            started.append(url)
            await asyncio.sleep(0.5)
            finished.append(url)
            return safe_fetch.Page(url=url, final_url=url, status=200, content_type="text/html", text=PAGE_A)

        async def body() -> None:
            links = "\n".join(f"[{i}] https://p{i}.example/x" for i in range(1, 5))
            text = 'It "was opened to traffic in 1932 after six years" [1].\n\nSources\n' + links
            job = asyncio.ensure_future(research_check.check(text, [f"https://p{i}.example/x" for i in range(1, 5)], slow))
            await asyncio.sleep(0.1)
            job.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await job
            await asyncio.sleep(0.8)

        run(body())
        self.assertTrue(started)
        self.assertEqual(finished, [])

    def test_long_result_is_cut_before_the_check_and_keeps_its_sources(self) -> None:
        # Review finding 6: the runner's result limit used to cut the Sources list and the last claims.
        long_body = "\n\n".join(f'- Point {i}: it "was opened to traffic in 1932 after six years of building work" [1].'
                                  for i in range(200))
        text = f"{long_body}\n\nSources\n[1] https://a.example/bridge"
        out = run(research_check.check(text, ["https://a.example/bridge"], FakeFetch({"https://a.example/bridge": PAGE_A}),
                                       max_chars=3000))
        self.assertLessEqual(len(out.text), 3000)
        self.assertTrue(out.cut)
        self.assertIn(research_check.CUT_NOTE, out.text)
        self.assertIn("Sources\n[1] https://a.example/bridge", out.text)
        self.assertTrue(out.text.split("\n")[-1].startswith("*Quote check in code, against the pages this task opened: "))
        # The counts are those of the text kept: one checked quote per point that is still there.
        self.assertEqual(out.verified, out.text.count('building work" [1].'))
        self.assertLess(out.verified, 200)
        short = run(research_check.check("x" * 5000, [], FakeFetch({}), max_chars=1000))
        self.assertLessEqual(len(short.text), 1000)
        self.assertTrue(short.cut)
        self.assertTrue(short.text.endswith("None of the claims above is checked.*"))


# ── Runner wiring ────────────────────────────────────────────────────────────


class _Session:
    def __init__(self, factory: "_Factory", spec) -> None:
        self.factory, self.spec = factory, spec

    async def start(self) -> None:
        return None

    async def run_round(self, prompt: str) -> RoundResult:
        self.factory.rounds += 1
        if self.factory.rounds == 1:
            return RoundResult(text="reading", fetched=["https://a.example/bridge"], tools=["WebFetch"], session_id=self.spec.session_id)
        return RoundResult(text="done", finished=True, result=BRIEF, session_id=self.spec.session_id)

    async def interrupt(self) -> None:
        return None

    async def close(self) -> None:
        return None


class _Factory:
    def __init__(self) -> None:
        self.specs: list = []
        self.rounds = 0

    def saved(self, route, session_id: str) -> bool:
        return False

    def open(self, spec):
        self.specs.append(spec)
        return _Session(self, spec)


class RunnerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.store = TaskStore(self.root / "tasks")
        self.factory = _Factory()
        self.fetch = FakeFetch({"https://a.example/bridge": PAGE_A})
        agents, _ = load_agents(user=self.root / "no-user-agents")
        self.agents = {"researcher": agents["researcher"], "general": agents["general"]}

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def go(self, agent: str, on: bool) -> dict:
        async def body():
            runner = TaskRunner(self.store, factory=self.factory, agents=lambda: self.agents, notify=lambda *a, **k: None,
                                page_fetch=self.fetch)
            runner.set_settings(SimpleNamespace(agent_limits=SimpleNamespace(research_check=on)))
            runner.set_route(Route("m", {}))
            task = runner.start(agent, "how old is the bridge")
            await runner.wait_idle()
            return task["id"]

        return self.store.load(run(body()))

    def test_on_checks_the_researcher_result(self) -> None:
        task = self.go("researcher", True)
        self.assertEqual(task["status"], "done")
        self.assertEqual(task["fetched"], ["https://a.example/bridge"])
        self.assertTrue(task["result"].startswith("The bridge is old and busy. (no source)"))
        self.assertTrue(task["result"].split("\n")[-1].startswith("*Quote check in code, against the pages this task opened: 1 checked"))
        self.assertIn('[3] (unverified)', task["result"])
        saved = (self.store.folder(task["id"]) / "result.md").read_text(encoding="utf-8")
        self.assertIn("*Quote check in code", saved)
        self.assertEqual(task["research_check"]["verified"], 1)
        self.assertIsNone(task["checking"])
        # Review finding 5: the spoken news and the panel summary start with the answer, not the check line.
        from jarvis_voice import task_voice
        from jarvis_voice.tasks.store import summary

        self.assertIn("The bridge is old and busy.", task_voice.cue_text(task))
        self.assertTrue(summary(task)["result"].startswith("The bridge is old and busy."))
        self.assertEqual(self.fetch.calls, ["https://a.example/bridge"])
        self.assertIn(research_check.PROMPT_RULE, self.factory.specs[0].system_prompt)

    def test_off_leaves_the_result_alone(self) -> None:
        task = self.go("researcher", False)
        self.assertEqual(task["result"], BRIEF)
        self.assertNotIn("research_check", task)
        self.assertNotIn("fetched", task)    # review finding 4: off saves no list of links
        self.assertNotIn("checking", task)
        self.assertEqual(self.fetch.calls, [])
        self.assertNotIn(research_check.PROMPT_RULE, self.factory.specs[0].system_prompt)

    def test_other_agents_are_not_checked(self) -> None:
        task = self.go("general", True)
        self.assertEqual(task["result"], BRIEF)
        self.assertNotIn("fetched", task)
        self.assertEqual(self.fetch.calls, [])

    def test_failed_check_keeps_the_result_and_says_so(self) -> None:
        async def broken(*_a, **_k):
            raise RuntimeError("boom")

        with mock.patch.object(research_check, "check", broken):
            task = self.go("researcher", True)
        self.assertEqual(task["status"], "done")
        self.assertTrue(task["result"].startswith(BRIEF))
        self.assertTrue(task["result"].endswith("*Quote check: not done — it failed (RuntimeError). None of the claims above is checked.*"))

    def _stuck_check(self, then):
        """Run the researcher until its quote check is reading a page (which never ends), then `then(runner, id)`."""
        async def body():
            reading = asyncio.Event()

            async def stuck(url: str) -> safe_fetch.Page:
                reading.set()
                await asyncio.sleep(60)
                raise AssertionError("not cancelled")

            runner = TaskRunner(self.store, factory=self.factory, agents=lambda: self.agents, notify=lambda *a, **k: None,
                                page_fetch=stuck)
            runner.set_settings(SimpleNamespace(agent_limits=SimpleNamespace(research_check=True)))
            runner.set_route(Route("m", {}))
            task = runner.start("researcher", "how old is the bridge")
            await asyncio.wait_for(reading.wait(), 5)
            await then(runner, task["id"])
            return task["id"]

        return run(body())

    def test_shutdown_during_the_check_resumes_only_the_check(self) -> None:
        # Review finding 3: a shutdown during the check left the answer only in the transcript and the
        # next start ran another model round.
        async def shutdown(runner, _task_id):
            await runner.close_all()

        task_id = self._stuck_check(shutdown)
        task = self.store.load(task_id)
        self.assertEqual(task["status"], "running")
        self.assertEqual(task["result"], BRIEF)
        self.assertEqual(task["checking"], {"reason": ""})
        rounds = self.factory.rounds
        self.store.requeue_interrupted()   # the next engine start

        async def again():
            runner = TaskRunner(self.store, factory=self.factory, agents=lambda: self.agents, notify=lambda *a, **k: None,
                                page_fetch=self.fetch)
            runner.set_settings(SimpleNamespace(agent_limits=SimpleNamespace(research_check=True)))
            runner.set_route(Route("m", {}))
            runner.kick()
            await runner.wait_idle()

        run(again())
        task = self.store.load(task_id)
        self.assertEqual(self.factory.rounds, rounds)    # no model round
        self.assertEqual(len(self.factory.specs), 1)     # no new session
        self.assertEqual(task["status"], "done")
        self.assertEqual(task["research_check"]["verified"], 1)
        self.assertEqual(self.fetch.calls, ["https://a.example/bridge"])

    def test_stop_during_the_check_keeps_the_answer(self) -> None:
        async def stop(runner, task_id):
            runner.stop(task_id)
            await runner.wait_idle()

        with mock.patch("jarvis_voice.tasks.runner.STOP_GRACE_SECS", 0.1):
            task_id = self._stuck_check(stop)
        task = self.store.load(task_id)
        self.assertEqual(task["status"], "stopped")
        self.assertEqual(task["result"], BRIEF)
        self.assertNotIn("research_check", task)


class GuardHookTests(unittest.TestCase):
    def test_allowed_webfetch_links_are_kept_per_round(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            agent = parse_agent("---\nname: researcher\ndescription: d\ntools: WebFetch, Read\n---\nGo.\n", "t")
            spec = SessionSpec("t1", agent, Route("m", {}), folder, folder / "files", "p", "s", False)
            session = SdkSession(spec)
            hook = session._guard_hook
            # A fake name lookup: no real network (a public address for the wiki, a LAN one for the router).
            fake = {"en.wikipedia.org": ["93.184.216.34"], "router.example.com": ["192.168.1.1"]}
            patch = mock.patch.object(guard, "resolve", lambda host, _port: fake.get(host, []))
            patch.start()
            self.addCleanup(patch.stop)
            run(hook({"tool_name": "WebFetch", "tool_input": {"url": "https://en.wikipedia.org/wiki/Bridge", "prompt": "p"}}, None, None))
            refused = run(hook({"tool_name": "WebFetch", "tool_input": {"url": "http://router.example.com/", "prompt": "p"}}, None, None))
            self.assertEqual(refused["hookSpecificOutput"]["permissionDecision"], "deny")  # refused: never counted as opened
            denied = run(hook({"tool_name": "WebSearch", "tool_input": {"query": "q"}}, None, None))  # not on its list
            self.assertEqual(denied["hookSpecificOutput"]["permissionDecision"], "deny")
            run(hook({"tool_name": "Read", "tool_input": {"file_path": str(folder / "a.txt")}}, None, None))
            self.assertEqual(session._fetched, ["https://en.wikipedia.org/wiki/Bridge"])


if __name__ == "__main__":
    unittest.main()
