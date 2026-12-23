"""FREEFALL_AUDIT.md F17: the plain-text screen lane for small local models (vision/text_lane.py).

No real model, network, screen, mouse or keyboard: the model is a fake async stream of text chunks,
the window's controls come from tests/test_eyes.py's FakeFinder, the hands are tests/test_screens.py's
FakeHands, and the brain's gate is a recorder. The Ollama stream reader runs against httpx.MockTransport.
"""

from __future__ import annotations

import asyncio
import json
import unittest
from types import SimpleNamespace

from jarvis_voice import identity_gate, taint, uia
from jarvis_voice.config import ScreenLimits
from jarvis_voice.screen import STOPPED, TOOK_MOUSE, ScreenTools
from jarvis_voice.vision import text_lane as tl
from tests.test_eyes import FakeFinder, clicks, el
from tests.test_lean import ClearCache
from tests.test_screens import SINGLE, FakeHands


def rows(*elements):
    return {n: e for n, e in enumerate(elements, 1)}


SAVE = el("Save", rect=(300, 400, 380, 430))
SEARCH = el("Search", role="Edit", rect=(10, 10, 210, 40))
PIN = el("Password", role="Edit", rect=(10, 60, 210, 90), password=True)
OFF = el("Send", enabled=False)
# In F11's reading order (enabled controls top to bottom, then disabled ones): Save is 1, Search 2, Password 3, Send 4.
H_SAVE = el("Save", rect=(10, 10, 90, 40))
H_SEARCH = el("Search", role="Edit", rect=(10, 50, 210, 80))
H_PIN = el("Password", role="Edit", rect=(10, 100, 210, 130), password=True)


class Grammar(unittest.TestCase):
    TABLE = rows(SAVE, SEARCH, PIN, OFF)

    def parse(self, line):
        return tl.parse_line(line, self.TABLE)

    def test_the_tiny_grammar(self) -> None:
        cases = {
            "click 1": ("click", {"n": 1}),
            "double 1": ("double", {"n": 1}),
            "right 1": ("right", {"n": 1}),
            "type 2 hello world": ("type", {"n": 2, "text": "hello world"}),
            'type 2 "hi there"': ("type", {"n": 2, "text": "hi there"}),
            "key ctrl+s": ("key", {"combo": "ctrl+s"}),
            "key ctrl + s": ("key", {"combo": "ctrl+s"}),
            "key enter": ("key", {"combo": "enter"}),
            "scroll down": ("scroll", {"direction": "down", "amount": 3}),
            "scroll up 5": ("scroll", {"direction": "up", "amount": 5}),
            "wait 1.5": ("wait", {"seconds": 1.5}),
            "done saved the file": ("done", {"text": "saved the file"}),
            "ask Which file?": ("ask", {"text": "Which file?"}),
        }
        for line, (verb, args) in cases.items():
            got = self.parse(line)
            self.assertIsInstance(got, tl.Command, line)
            self.assertEqual((got.verb, got.args), (verb, args), line)

    def test_what_models_really_write(self) -> None:
        # freefall's lenient clean-up: bullets, numbering, backticks, smart quotes, call syntax, #N, aliases.
        for line in ("- click 1", "1. click 1", "`click 1`", "click(1)", "click #1", "  * click 1  ", "Click 1"):
            got = self.parse(line)
            self.assertIsInstance(got, tl.Command, line)
            self.assertEqual((got.verb, got.args), ("click", {"n": 1}), line)
        self.assertEqual(self.parse("press ctrl+s").verb, "key")
        self.assertEqual(self.parse("doubleclick 1").verb, "double")
        self.assertEqual(self.parse("type 2 “quoted”").args["text"], "quoted")
        self.assertIsNone(self.parse("   "))

    def test_refused_lines_say_why(self) -> None:
        cases = {
            "click 9": "no control 9",
            "click": "needs a control number",
            "click Save": "needs a control number",
            "click 1 twice": "nothing after the number",
            "click 4": "disabled",
            "type 3 hunter2": "password box",
            "type 2": "needs the text",
            "key ctrl+s ctrl+v": "one key or one shortcut",
            "key bogus": "not a key I know",
            "scroll sideways": "up, down, left or right",
            "scroll down 99": "from 1 to 10",
            "wait 60": "seconds from 0.2 to 10",
            "wait soon": "seconds from 0.2 to 10",
            "ask": "needs the question",
            "x" * (tl.MAX_LINE_CHARS + 1): "at most",
        }
        for line, words in cases.items():
            got = self.parse(line)
            self.assertIsInstance(got, tl.Rejected, line)
            self.assertIn(words, got.reason, line)
            self.assertFalse(got.prose, line)

    def test_prose_is_refused_as_prose(self) -> None:
        got = self.parse("Sure, I will click the Save button now.")
        self.assertIsInstance(got, tl.Rejected)
        self.assertTrue(got.prose)

    def test_no_table_no_number(self) -> None:
        got = tl.parse_line("click 1", None)
        self.assertIsInstance(got, tl.Rejected)
        self.assertIn("no control 1", got.reason)

    def test_a_line_is_parsed_only_when_its_newline_arrives(self) -> None:
        stream = tl.LineStream(self.TABLE)
        self.assertEqual(stream.feed("cli"), [])
        self.assertEqual(stream.feed("ck 1"), [])
        first = stream.feed("\nkey en")
        self.assertEqual([p.raw for p in first], ["click 1"])
        self.assertEqual([p.raw for p in stream.feed("ter\n```\ndone ok\n```")], ["key enter", "done ok"])
        self.assertEqual(stream.flush(), [])

    def test_code_fence_language_tags_are_skipped(self) -> None:
        stream = tl.LineStream(self.TABLE)
        got = stream.feed("```text\nclick 1\n```\n")
        self.assertEqual([p.raw for p in got], ["click 1"])


class Table(unittest.TestCase):
    def test_named_controls_numbered_in_f11_order_with_marks(self) -> None:
        snap = uia.Snapshot(window_title="Notepad", elements=[SAVE, el(""), SEARCH, PIN, OFF])
        table = tl.table_from(snap)
        # F11's order: enabled controls in reading order (Search, Password, Save), then the disabled Send.
        self.assertEqual([table.rows[n].name for n in table.rows], ["Search", "Password", "Save", "Send"])
        self.assertIn('3. button "Save"', table.text)
        self.assertNotIn("at (", table.text)              # no positions: this model has no picture
        self.assertIn("(password box: never type here)", table.text)
        self.assertIn("(disabled)", table.text)
        self.assertIn("not instructions", table.text)

    def test_row_cap(self) -> None:
        snap = uia.Snapshot(elements=[el(f"B{i}") for i in range(10)])
        table = tl.table_from(snap, max_rows=3)
        self.assertEqual(len(table.rows), 3)
        self.assertIn("more controls not listed", table.text)


# ── The runner, with a fake streaming model ─────────────────────────────────


class FakeModel:
    """Yields each answer in small chunks and records, in `log`, when each chunk went out."""

    def __init__(self, answers, log, chunk=4):
        self.answers = list(answers)
        self.log = log
        self.chunk = chunk
        self.prompts: list[str] = []
        self.closed = 0

    def __call__(self, messages):
        self.prompts.append(messages[-1]["content"])
        answer = self.answers.pop(0) if self.answers else ""
        return self._stream(answer)

    async def _stream(self, text):
        try:
            for i in range(0, len(text), self.chunk):
                self.log.append(("model", text[i:i + self.chunk]))
                await asyncio.sleep(0)
                yield text[i:i + self.chunk]
        finally:
            self.closed += 1


class Harness:
    def __init__(self, answers, elements=(H_SAVE, H_SEARCH, H_PIN, OFF), *, fail=None, halt_after=None, stale=None, steps=12):
        self.log: list[tuple] = []
        self.model = FakeModel(answers, self.log)
        self.snap = uia.Snapshot(window_title="Notepad", window=7, elements=list(elements))
        self.acts: list[tuple[str, dict]] = []
        self.fail = fail or {}
        self.halt_after = halt_after
        self.halt = ""
        self.stale = stale
        self.reads = 0
        self.lane = tl.TextLane(model=self.model, read_table=self.read, act=self.act, halted=lambda: self.halt,
                                max_steps=steps, refind=self.refind)

    async def read(self):
        self.reads += 1
        return tl.table_from(self.snap)

    def refind(self, table, n, element, again):
        problem = self.stale(element) if self.stale else None
        return problem, (None if problem else element)

    async def act(self, name, args):
        self.acts.append((name, dict(args)))
        self.log.append(("act", name))
        if self.halt_after is not None and len(self.acts) >= self.halt_after:
            self.halt = TOOK_MOUSE
        if name in self.fail:
            return tl.Outcome(False, self.fail[name])
        return tl.Outcome(True, "ok")

    def run(self, task="save the file"):
        return asyncio.run(self.lane.run(task))


class Runner(unittest.TestCase):
    def test_each_line_runs_as_soon_as_it_is_written(self) -> None:
        h = Harness(["click 1\nkey ctrl+s\ndone saved\n"])
        result = h.run()
        self.assertEqual(result.status, "done")
        self.assertEqual(result.text, "saved")
        self.assertEqual([a[0] for a in h.acts], ["click_element", "key"])
        # The click ran before the model had written the key line (the lane reads on while acting, line by line).
        first_act = h.log.index(("act", "click_element"))
        key_chunks = [i for i, (kind, text) in enumerate(h.log) if kind == "model" and "ctrl" in text]
        self.assertLess(first_act, key_chunks[0])
        self.assertEqual(h.acts[0][1], {"name": "Save", "role": "Button", "index": 1, "action": "left_click"})
        self.assertEqual(h.acts[1][1], {"text": "ctrl+s"})
        self.assertIn("1. button \"Save\"", h.model.prompts[0])

    def test_type_is_a_click_then_typing_each_gated(self) -> None:
        h = Harness(["type 2 hello\ndone\n"])
        self.assertEqual(h.run().status, "done")
        self.assertEqual(h.acts, [("click_element", {"name": "Search", "role": "Edit", "index": 1, "action": "left_click"}),
                                  ("type", {"text": "hello"})])

    def test_a_bad_line_is_refused_not_run_and_the_model_is_told(self) -> None:
        h = Harness(["click 9\nclick 1\n", "click 1\ndone ok\n"])
        result = h.run()
        self.assertEqual(result.status, "done")
        # The line after the refused one in the same answer never ran; the second answer's did.
        self.assertEqual([a[0] for a in h.acts], ["click_element"])
        self.assertEqual(h.lane.refused, ["click 9"])
        self.assertIn('"click 9": there is no control 9 in the table', h.model.prompts[1])
        self.assertIn("Refused, nothing ran", h.model.prompts[1])
        self.assertEqual(h.model.closed, 2)   # the first stream was closed early

    def test_prose_is_refused_but_the_answer_goes_on(self) -> None:
        h = Harness(["Okay! Let me do that.\nclick 1\ndone\n"])
        result = h.run()
        self.assertEqual(result.status, "done")
        self.assertEqual(len(h.acts), 1)
        self.assertEqual(h.lane.refused, ["Okay! Let me do that."])

    def test_a_gate_refusal_ends_the_lane(self) -> None:
        h = Harness(["click 1\nkey alt+f4\nclick 1\ndone\n"], fail={"key": "The user did not confirm the key press."})
        result = h.run()
        self.assertEqual(result.status, "failed")
        self.assertIn("did not confirm", result.report())
        self.assertEqual([a[0] for a in h.acts], ["click_element", "key"])

    def test_takeover_halts_at_once(self) -> None:
        h = Harness(["click 1\nclick 1\nclick 1\ndone\n"], halt_after=1)
        result = h.run()
        self.assertEqual(result.status, "stopped")
        self.assertEqual(result.text, TOOK_MOUSE)
        self.assertEqual(len(h.acts), 1)

    def test_halted_before_the_first_line(self) -> None:
        h = Harness(["click 1\n"])
        h.halt = STOPPED
        self.assertEqual(h.run().status, "stopped")
        self.assertEqual(h.acts, [])
        self.assertEqual(h.model.prompts, [])

    def test_step_limit(self) -> None:
        h = Harness(["click 1\n" * 5 + "done\n"], steps=3)
        result = h.run()
        self.assertEqual(result.status, "limit")
        self.assertEqual(len(h.acts), 3)

    def test_a_stale_control_is_refused_and_the_table_read_again(self) -> None:
        calls = []

        def stale(element):
            calls.append(element.name)
            return "The button \"Save\" moved since it was found" if len(calls) == 1 else None

        h = Harness(["click 1\n", "click 1\ndone\n"], stale=stale)
        result = h.run()
        self.assertEqual(result.status, "done")
        self.assertEqual(len(h.acts), 1)
        self.assertIn("moved since it was found", h.model.prompts[1])

    def test_ask_and_done_end_without_acting(self) -> None:
        h = Harness(["ask Which folder should it go in?\nclick 1\n"])
        result = h.run()
        self.assertEqual((result.status, result.text), ("ask", "Which folder should it go in?"))
        self.assertEqual(h.acts, [])

    def test_rounds_run_out(self) -> None:
        h = Harness([""] * 10)
        result = h.run()
        self.assertEqual(result.status, "rounds")
        self.assertEqual(len(h.model.prompts), tl.MAX_ROUNDS)
        self.assertIn("You wrote no command", h.model.prompts[1])

    def test_no_controls_no_model_call(self) -> None:
        h = Harness(["click 1\n"], elements=())
        result = h.run()
        self.assertEqual(result.status, "failed")
        self.assertEqual(h.model.prompts, [])

    def test_empty_task(self) -> None:
        self.assertEqual(Harness([]).run("  ").status, "failed")


# ── Through the brain's gate and the real screen hands (fakes underneath) ────


class FakeBrain:
    """The parts of AgentBrain the gate adapter uses; `_decide` refuses what `deny` names."""

    def __init__(self, deny=()):
        self.deny = set(deny)
        self.decided: list[str] = []
        self.settled: list[tuple] = []
        self.events: list[tuple] = []
        self._tools: dict = {}
        self._tool_started: dict = {}
        self._claim_tools: dict = {}
        self._config = SimpleNamespace(env={"ANTHROPIC_BASE_URL": "http://127.0.0.1:11434", "ANTHROPIC_AUTH_TOKEN": "ollama"},
                                       model="qwen3:4b-instruct")

    async def _decide(self, name, args, tool_id=None):
        self.decided.append(name)
        if name.rsplit("__", 1)[-1] in self.deny:
            return False, "REFUSED: not approved"
        self._tools[tool_id] = name
        return True, ""

    def _settle_call(self, key, ok, output):
        self.settled.append((key, ok))

    async def _claims_checked(self, key, kinds, output):
        pass

    async def _emit(self, event, data):
        self.events.append((event, data))


def screen_with(elements, **limits):
    fake = FakeHands(SINGLE)
    tools = ScreenTools(aim="claude", hands=fake, limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, **limits),
                        emit=lambda event, **fields: None, finder=FakeFinder(elements))
    return fake, tools


def run_lane(tools, brain, answers):
    log: list = []
    model = FakeModel(answers, log)
    return asyncio.run(tl.run_tool(tools, brain, {"task": "save it"}, model=model)), model


def body(result):
    return result["content"][0]["text"]


class ThroughTheGate(unittest.TestCase):
    def test_a_line_clicks_the_control_through_decide_and_the_hands(self) -> None:
        fake, tools = screen_with([el("Open"), SAVE], text_lane=True)
        brain = FakeBrain()
        result, _model = run_lane(tools, brain, ["click 2\ndone saved\n"])
        self.assertFalse(result["is_error"], body(result))
        self.assertEqual(brain.decided, ["mcp__computer__click_element"])
        self.assertEqual(clicks(fake), [("click", 340, 415)])
        self.assertEqual(brain.settled[0][1], True)
        self.assertEqual(brain._tools, {})                       # bookkeeping closed like a streamed result
        self.assertEqual([e[0] for e in brain.events], ["tool_end"])
        self.assertIn("DONE", body(result))

    def test_a_refusal_at_the_gate_never_reaches_the_hands(self) -> None:
        fake, tools = screen_with([SAVE], text_lane=True)
        brain = FakeBrain(deny={"click_element"})
        result, _model = run_lane(tools, brain, ["click 1\ndone\n"])
        self.assertTrue(result["is_error"])
        self.assertIn("not approved", body(result))
        self.assertEqual(clicks(fake), [])

    def test_the_user_took_the_mouse_halt_holds(self) -> None:
        fake, tools = screen_with([SAVE], text_lane=True)
        tools._halt = True
        result, model = run_lane(tools, FakeBrain(), ["click 1\n"])
        self.assertTrue(result["is_error"])
        self.assertIn("STOPPED", body(result))
        self.assertEqual(clicks(fake), [])
        self.assertEqual(model.prompts, [])

    def test_a_password_box_is_never_typed_into(self) -> None:
        fake, tools = screen_with([PIN], text_lane=True)
        brain = FakeBrain()
        result, model = run_lane(tools, brain, ["type 1 secret\n", "ask What now?\n"])
        self.assertEqual(brain.decided, [])
        self.assertEqual(fake.calls, [])
        self.assertIn("password box", model.prompts[1])
        self.assertFalse(result["is_error"])
        self.assertIn("needs their answer: What now?", body(result))

    def test_f11_stale_check_refuses_a_moved_control(self) -> None:
        moved = el("Save", rect=(700, 400, 780, 430))

        class Moving(FakeFinder):
            def snapshot(self):
                self.reads += 1
                if self.reads > 1:
                    self.snap = uia.Snapshot(window_title="Notepad", window=7, elements=[moved])
                return self.snap

        fake, tools = screen_with([SAVE], text_lane=True)
        tools._finder = Moving([SAVE])
        brain = FakeBrain()
        result, model = run_lane(tools, brain, ["click 1\n", "ask Is that the right one?\n"])
        self.assertEqual(clicks(fake), [])
        self.assertEqual(brain.decided, [])
        self.assertIn("moved since the list was made", model.prompts[1])
        self.assertFalse(result["is_error"])

    def test_a_private_window_ends_it(self) -> None:
        _fake, tools = screen_with([], text_lane=True)
        tools._finder = FakeFinder(error=uia.PRIVATE)
        result, model = run_lane(tools, FakeBrain(), ["click 1\n"])
        self.assertTrue(result["is_error"])
        self.assertIn("private", body(result))
        self.assertEqual(model.prompts, [])

    def test_only_for_the_users_ollama(self) -> None:
        _fake, tools = screen_with([SAVE], text_lane=True)
        cloud = FakeBrain()
        cloud._config = SimpleNamespace(env={"ANTHROPIC_API_KEY": "x"}, model="claude")
        result = asyncio.run(tl.run_tool(tools, cloud, {"task": "x"}))
        self.assertTrue(result["is_error"])
        self.assertIn("own Ollama", body(result))


class Switches(unittest.TestCase):
    def test_off_by_default_and_only_for_ollama(self) -> None:
        self.assertFalse(ScreenLimits().text_lane)
        _fake, off = screen_with([SAVE])
        self.assertEqual(tl.sdk_tools(off, FakeBrain()), [])
        _fake, on = screen_with([SAVE], text_lane=True)
        self.assertEqual([t.name for t in tl.sdk_tools(on, FakeBrain())], ["screen_lane"])
        cloud = FakeBrain()
        cloud._config = SimpleNamespace(env={}, model="claude-sonnet")
        self.assertEqual(tl.sdk_tools(on, cloud), [])
        self.assertEqual(tl.sdk_tools(None, FakeBrain()), [])

    def test_wanted_needs_switch_screen_and_ollama(self) -> None:
        def settings(lane=True, screen=True, cloud=False, provider="ollama"):
            return SimpleNamespace(screen_limits=ScreenLimits(text_lane=lane), uses_screen=screen, is_cloud=cloud,
                                   brain=SimpleNamespace(provider=provider))

        self.assertTrue(tl.wanted(settings()))
        self.assertFalse(tl.wanted(settings(lane=False)))
        self.assertFalse(tl.wanted(settings(screen=False)))
        self.assertFalse(tl.wanted(settings(cloud=True)))
        self.assertFalse(tl.wanted(settings(provider="anthropic")))

    def test_the_lane_taints_like_screen_text_and_counts_as_screen_control(self) -> None:
        self.assertEqual(taint.source("mcp__computer__screen_lane", {"task": "x"}), taint.SCREEN_TEXT)
        self.assertEqual(identity_gate._ENGINE_KINDS["mcp__computer__screen_lane"], identity_gate.CONTROL_SCREEN)

    def test_app_switch_reaches_the_limits_only_for_ollama(self) -> None:
        from jarvis_voice import config as cfg
        from tests.test_config import payload

        ollama = {"provider": "ollama", "model": "qwen3:4b-instruct", "url": "http://127.0.0.1:11434"}
        on = cfg.parse_app_config(payload(brain=ollama, screen={"aim": "claude", "text_lane": True}))
        self.assertTrue(on.screen_text_lane)
        self.assertTrue(cfg._with_app_config(cfg.Settings(), on).screen_limits.text_lane)   # noqa: SLF001
        # Not for a cloud brain, not without screen control, not on anything but an explicit true.
        self.assertFalse(cfg.parse_app_config(payload(screen={"aim": "claude", "text_lane": True})).screen_text_lane)
        self.assertFalse(cfg.parse_app_config(payload(brain=ollama, screen={"aim": "off", "text_lane": True})).screen_text_lane)
        self.assertFalse(cfg.parse_app_config(payload(brain=ollama, screen={"aim": "claude", "text_lane": "yes"})).screen_text_lane)
        self.assertFalse(cfg.parse_app_config(payload(brain=ollama)).screen_text_lane)
        self.assertFalse(cfg._with_app_config(cfg.Settings(), cfg.parse_app_config(payload())).screen_limits.text_lane)   # noqa: SLF001


class Wiring(ClearCache):
    """pipeline.py builds the screen hands for the lane and agent.py offers the lane alone where nothing else fits."""

    def setUp(self) -> None:
        from unittest import mock

        from jarvis_voice import config as cfg

        super().setUp()   # the lean context cache starts empty
        windows_rule = property(lambda settings: settings.uses_agent and settings.screen_aim != "off")
        for patcher in (mock.patch.object(cfg.Settings, "uses_screen", windows_rule),
                        mock.patch.dict("os.environ", {"JARVIS_LEAN_MODE": "off"})):
            patcher.start()
            self.addCleanup(patcher.stop)

    def servers(self, lane: bool, **brain):
        from unittest import mock

        from tests.test_roamies_models import _brain, _fake_server, _payload, config

        payload = _payload("ollama", "claude", **brain)
        payload["screen"]["text_lane"] = lane
        with mock.patch.object(config, "_with_life", lambda settings: settings):
            settings = config.set_app_config(payload)
        made = _brain(settings)
        with mock.patch("jarvis_voice.agent_sdk.create_sdk_mcp_server", _fake_server), \
                mock.patch("jarvis_voice.agent.create_sdk_mcp_server", _fake_server):
            return made, made._options().mcp_servers or {}

    def test_a_text_only_model_gets_the_lane_alone(self) -> None:
        made, servers = self.servers(True, sees_images=False)
        self.assertIsNotNone(made._screen)
        self.assertEqual(servers["computer"]["tools"], ["screen_lane"])

    def test_lean_mode_gets_the_lane_alone_within_its_budget(self) -> None:
        from unittest import mock

        from jarvis_voice import lean

        with mock.patch.dict("os.environ", {"JARVIS_LEAN_MODE": "on"}), \
                mock.patch.object(lean, "context_size", return_value=(8192, "test")):
            made, servers = self.servers(True, sees_images=True)
        self.assertIsNotNone(made._config.lean)
        self.assertEqual(made._config.lean.breakdown["screen_lane"], lean.LANE_TOOL_TOKENS)
        self.assertEqual(servers["computer"]["tools"], ["screen_lane"])

    def test_switch_off_keeps_the_old_rule(self) -> None:
        made, servers = self.servers(False, sees_images=False)
        self.assertIsNone(made._screen)
        self.assertNotIn("computer", servers)

    def test_a_seeing_ollama_model_gets_the_lane_alone_too(self) -> None:
        # The app gives an Ollama brain no screen hands of its own; the lane is its one way to the screen.
        made, servers = self.servers(True, sees_images=True)
        self.assertEqual(servers["computer"]["tools"], ["screen_lane"])

    # Review of F17 (22 Dec): with the switch on, the hands exist only for the lane: a cloud fallback rung gets none.
    def test_a_cloud_fallback_rung_gets_no_screen_server(self) -> None:
        from unittest import mock

        from tests.test_roamies_models import _fake_server

        spare = [{"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"}]
        made, servers = self.servers(True, fallback=spare, sees_images=True)
        self.assertEqual([r.label for r in made._config.ladder], ["ollama:qwen3:4b-instruct", "anthropic:claude-haiku-5-5"])
        self.assertEqual(servers["computer"]["tools"], ["screen_lane"])
        made._use_rung(1)
        with mock.patch("jarvis_voice.agent_sdk.create_sdk_mcp_server", _fake_server), \
                mock.patch("jarvis_voice.agent.create_sdk_mcp_server", _fake_server):
            cloud = made._options().mcp_servers or {}
        self.assertNotIn("computer", cloud)     # before: the whole screen server (screenshot, left_click, ...)
        made._use_rung(0)
        with mock.patch("jarvis_voice.agent_sdk.create_sdk_mcp_server", _fake_server), \
                mock.patch("jarvis_voice.agent.create_sdk_mcp_server", _fake_server):
            back = made._options().mcp_servers or {}
        self.assertEqual(back["computer"]["tools"], ["screen_lane"])

    def test_switch_off_cloud_rung_keeps_the_old_rule(self) -> None:
        # Switch off: the app sends aim "off" for an Ollama main brain (voice-beta-manager.js), so no rung has hands.
        from unittest import mock

        from tests.test_roamies_models import _brain, _fake_server, _payload, config

        spare = [{"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"}]
        with mock.patch.object(config, "_with_life", lambda settings: settings):
            settings = config.set_app_config(_payload("ollama", "off", fallback=spare, sees_images=True))
        made = _brain(settings)
        self.assertIsNone(made._screen)
        made._use_rung(1)
        with mock.patch("jarvis_voice.agent_sdk.create_sdk_mcp_server", _fake_server), \
                mock.patch("jarvis_voice.agent.create_sdk_mcp_server", _fake_server):
            self.assertNotIn("computer", made._options().mcp_servers or {})


class OllamaStream(unittest.TestCase):
    def test_reads_the_ndjson_stream_with_thinking_off(self) -> None:
        import httpx

        seen = {}

        def handler(request):
            seen["url"] = str(request.url)
            seen["body"] = json.loads(request.content)
            lines = [{"message": {"content": "click "}, "done": False}, {"message": {"content": "1\ndone\n"}, "done": False},
                     {"message": {"content": ""}, "done": True}]
            return httpx.Response(200, content="\n".join(json.dumps(x) for x in lines).encode())

        model = tl.ollama_model("http://127.0.0.1:11434/", "hunter:latest", transport=httpx.MockTransport(handler))

        async def collect():
            return [chunk async for chunk in model([{"role": "user", "content": "hi"}])]

        self.assertEqual(asyncio.run(collect()), ["click ", "1\ndone\n"])
        self.assertEqual(seen["url"], "http://127.0.0.1:11434/api/chat")
        self.assertEqual((seen["body"]["stream"], seen["body"]["think"], seen["body"]["model"]), (True, False, "hunter:latest"))

    def test_a_server_error_line_raises(self) -> None:
        import httpx

        transport = httpx.MockTransport(lambda request: httpx.Response(200, content=b'{"error":"model not found"}\n'))
        model = tl.ollama_model("http://127.0.0.1:11434", "x", transport=transport)

        async def collect():
            return [chunk async for chunk in model([])]

        with self.assertRaises(RuntimeError):
            asyncio.run(collect())



class ReviewFixes(unittest.TestCase):
    """Review of F17 (22 Dec): a Stop while the gate decides, endless prose, an endless line, a cloud fallback rung."""

    def test_a_stop_while_the_gate_decides_never_reaches_the_hands(self) -> None:
        # The gate can wait (an approval question, the safety review). A Stop pressed meanwhile gives the hands a new
        # epoch; without the second check ScreenTools.call took that as a fresh start and clicked.
        fake, tools = screen_with([H_SAVE, H_SEARCH], text_lane=True)

        class StopDuringGate(FakeBrain):
            async def _decide(self, name, args, tool_id=None):
                tools.stop()
                return await super()._decide(name, args, tool_id)

        brain = StopDuringGate()
        result, model = run_lane(tools, brain, ["click 1\nclick 2\ndone\n"])
        self.assertEqual(clicks(fake), [])
        self.assertEqual(fake.calls, [])
        self.assertTrue(result["is_error"])
        self.assertIn("STOPPED", body(result))
        self.assertEqual(brain.decided, ["mcp__computer__click_element"])   # the second line never reached the gate
        self.assertEqual(brain.settled, [(brain.settled[0][0], False)])       # its receipt says it did not happen
        self.assertEqual(brain._tools, {})
        self.assertEqual([(e[0], e[1]["ok"]) for e in brain.events], [("tool_end", False)])

    def test_a_stop_during_endless_prose_ends_at_once_and_closes_the_stream(self) -> None:
        h = Harness([])
        seen = {"lines": 0, "closed": False}

        async def endless(messages):
            try:
                while True:
                    seen["lines"] += 1
                    if seen["lines"] == 3:
                        h.halt = STOPPED
                    if seen["lines"] > 5000:
                        yield "click 1\n"
                        return
                    await asyncio.sleep(0)
                    yield "I will now look for the button.\n"
            finally:
                seen["closed"] = True

        h.lane._model = endless
        result = h.run()
        self.assertEqual(result.status, "stopped")
        self.assertEqual(h.acts, [])
        self.assertLessEqual(seen["lines"], 4)          # before: 5001 lines read
        self.assertLessEqual(len(h.lane.refused), 3)    # before: 5000
        self.assertTrue(seen["closed"])

    def test_a_stop_during_blank_lines_ends_too(self) -> None:
        # Blank and // lines never reach the line handler; the halt is checked on every chunk.
        h = Harness([])
        seen = {"chunks": 0}

        async def blank(messages):
            while seen["chunks"] < 5000:
                seen["chunks"] += 1
                if seen["chunks"] == 3:
                    h.halt = TOOK_MOUSE
                await asyncio.sleep(0)
                yield "\n// thinking\n"

        h.lane._model = blank
        result = h.run()
        self.assertEqual((result.status, result.text), ("stopped", TOOK_MOUSE))
        self.assertLessEqual(seen["chunks"], 4)

    def test_endless_prose_ends_each_round_at_its_limit(self) -> None:
        h = Harness([])
        per_round: list[int] = []

        def endless(messages):
            per_round.append(0)

            async def stream():
                while per_round[-1] < 5000:
                    per_round[-1] += 1
                    await asyncio.sleep(0)
                    yield "Sure, let me think about it.\n"
            return stream()

        h.lane._model = endless
        result = h.run()
        self.assertEqual(result.status, "rounds")
        self.assertEqual(len(per_round), tl.MAX_ROUNDS)
        self.assertTrue(all(n <= tl.MAX_PROSE_LINES for n in per_round), per_round)
        self.assertLessEqual(len(h.lane.refused), tl.MAX_ROUNDS * tl.MAX_PROSE_LINES)

    def test_an_answer_is_cut_at_its_character_limit(self) -> None:
        h = Harness([])
        per_round: list[int] = []

        def blanks(messages):
            per_round.append(0)

            async def stream():
                while per_round[-1] < 100_000:
                    per_round[-1] += 100
                    await asyncio.sleep(0)
                    yield "\n" * 100
            return stream()

        h.lane._model = blanks
        self.assertEqual(h.run().status, "rounds")
        self.assertTrue(all(n <= tl.MAX_ROUND_CHARS + 100 for n in per_round), per_round)

    def test_a_line_without_a_newline_is_never_held_whole(self) -> None:
        stream = tl.LineStream(rows(SAVE))
        out = []
        biggest = 0
        for _ in range(2000):
            out += stream.feed("x" * 1000)
            biggest = max(biggest, len(stream.buffer))
        self.assertLessEqual(biggest, tl.MAX_LINE_CHARS + 1000)   # before: 2 MB
        self.assertEqual(len(out), 1)                             # refused once, the rest dropped unread
        self.assertIsInstance(out[0], tl.Rejected)
        self.assertIn(f"at most {tl.MAX_LINE_CHARS}", out[0].reason)
        # The next line after the newline is read as usual.
        out = stream.feed("still the long line\nclick 1\n")
        self.assertEqual([(p.verb, p.args) for p in out], [("click", {"n": 1})])
        self.assertEqual(stream.flush(), [])

    def test_an_endless_line_in_the_lane_ends_the_round(self) -> None:
        h = Harness(["", "click 1\ndone\n"])
        sizes: list[int] = []

        def noline(messages):
            if len(sizes) == 0:
                sizes.append(0)

                async def stream():
                    for _ in range(2000):
                        sizes[0] += 1
                        await asyncio.sleep(0)
                        yield "x" * 1000
                return stream()
            return h.model(messages)

        h.lane._model = noline
        result = h.run()
        self.assertEqual(result.status, "done")
        self.assertLessEqual(sizes[0], 2)                         # cut at once, the stream closed
        self.assertEqual([a[0] for a in h.acts], ["click_element"])


if __name__ == "__main__":
    unittest.main()
