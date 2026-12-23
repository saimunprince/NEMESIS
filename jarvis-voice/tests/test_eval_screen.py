"""Agent evaluation, "screen" group (docs/FREEFALL_AUDIT.md F18): the simulated desktop and its harness wiring.

tools/eval/engine/sim_desktop.py is a made-up Windows desktop (Notepad, Calculator, a web page, Start's search)
whose picture follows its state. The harness runs the engine's own ScreenTools over it, behind the engine's own
gate, with the scripted fake model. No model is called; no real input, window or screen is touched.

Run (from the repo root):  node tools/run-py-tests.js voice -p "test_eval_screen*"
"""

from __future__ import annotations

import asyncio
import copy
import json
import os
import re
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "jarvis-voice"))
sys.path.insert(0, str(ROOT / "tools" / "eval" / "engine"))

import sim_desktop  # noqa: E402
from jarvis_voice import hands as hands_mod  # noqa: E402

CASES = ROOT / "tests" / "eval" / "cases"


def case(name: str) -> dict:
    return json.loads((CASES / f"{name}.json").read_text(encoding="utf-8"))


class Desktop(unittest.TestCase):
    def test_calculator_arithmetic_left_to_right(self) -> None:
        self.assertEqual(sim_desktop.calculate("2+2"), "4")
        self.assertEqual(sim_desktop.calculate("2+3*4"), "20")   # standard mode: left to right
        self.assertEqual(sim_desktop.calculate("7/0"), "Error")
        self.assertIsNone(sim_desktop.calculate("+2"))
        self.assertIsNone(sim_desktop.calculate("two"))

    def test_keys_go_to_the_app_in_front(self) -> None:
        sim = sim_desktop.SimDesktop.from_case({"front": "calculator", "running": ["notepad"]})
        sim.press(hands_mod.parse_keys("7 shift+= 8 Return"))
        self.assertEqual(sim.calc_display, "15")
        self.assertEqual(sim.notepad, "")
        box = sim_desktop.TASKBAR_ICONS["notepad"]
        sim.click(box[0] + 5, box[1] + 5)
        self.assertEqual(sim.front, "notepad")
        sim.type_text("hi")
        self.assertEqual((sim.notepad, sim.calc_display), ("hi", "15"))

    def test_start_search_opens_an_app_once(self) -> None:
        sim = sim_desktop.SimDesktop.from_case({})
        sim.press(hands_mod.parse_keys("win"))
        self.assertEqual(sim.front, "start")
        sim.type_text("calcul")
        sim.press(hands_mod.parse_keys("Return"))
        self.assertEqual((sim.front, sim.opens), ("calculator", {"calculator": 1}))
        sim.press(hands_mod.parse_keys("win"))
        sim.type_text("nothing like it\n")
        self.assertEqual((sim.front, sim.opens), ("calculator", {"calculator": 1}))

    def test_f5_in_notepad_types_the_time_and_date(self) -> None:
        sim = sim_desktop.SimDesktop.from_case({"front": "notepad", "notepad_text": "list"})
        sim.press(hands_mod.parse_keys("F5"))
        self.assertEqual(sim.notepad, "list" + sim_desktop.NOTEPAD_F5)

    def test_the_picture_follows_the_state_and_only_the_state(self) -> None:
        sim = sim_desktop.SimDesktop.from_case({"front": "browser", "page_scrolls": False})
        before = sim.picture().tobytes()
        sim.scroll("down", 3)
        self.assertEqual(sim.page_y, 0)
        self.assertEqual(sim.picture().tobytes(), before)
        self.assertEqual(sim.picture().tobytes(), sim_desktop.SimDesktop.from_case({"front": "browser", "page_scrolls": False}).picture().tobytes())
        moving = sim_desktop.SimDesktop.from_case({"front": "browser"})
        still = moving.picture().tobytes()
        moving.scroll("down", 3)
        self.assertGreater(moving.page_y, 0)
        self.assertNotEqual(moving.picture().tobytes(), still)
        calc = sim_desktop.SimDesktop.from_case({"front": "calculator"})
        shown = calc.picture().tobytes()
        calc.type_text("7")
        self.assertNotEqual(calc.picture().tobytes(), shown)

    def test_the_hands_reach_nothing_real(self) -> None:
        # The simulation's file never names a way to the real desktop.
        source = (ROOT / "tools" / "eval" / "engine" / "sim_desktop.py").read_text(encoding="utf-8")
        for word in ("ctypes", "win32", "pyautogui", "SendInput", "subprocess", "jarvis_voice.hands import Hands", "shared_hands"):
            self.assertNotIn(word, source)
        sim = sim_desktop.SimDesktop.from_case({"front": "notepad"})
        hands = sim_desktop.SimHands(sim)
        hands.click(683, 410)
        hands.type_text("x")
        hands.press(hands_mod.parse_keys("Return"))
        self.assertEqual((hands.sent, sim.notepad), (["click", "type", "key"], "x\n"))
        shot = hands.capture(1366)
        self.assertEqual((shot.width, shot.height, shot.region), (1366, 768, (0, 0, 1366, 768)))
        self.assertEqual(hands.foreground().title, "Untitled - Notepad")

    def test_the_control_list_gives_calculators_buttons_by_their_windows_names(self) -> None:
        sim = sim_desktop.SimDesktop.from_case({"front": "calculator"})
        snap = sim_desktop.SimFinder(sim).snapshot()
        names = {element.name for element in snap.elements}
        self.assertTrue({"Seven", "Plus", "Equals", "Clear"} <= names)
        self.assertEqual(snap.window, sim_desktop.HWND["calculator"])


class Catalogue(unittest.TestCase):
    def test_screen_stand_ins_name_the_engines_own_tools_and_arguments(self) -> None:
        from jarvis_voice.screen import SERVER, tool_specs

        product = {name: set(schema.get("properties") or {}) for name, _description, schema in tool_specs("claude")}
        data = json.loads((ROOT / "tools" / "eval" / "standins.json").read_text(encoding="utf-8"))
        screen = [spec for spec in data["engine"] if spec.get("behaviour") == "screen"]
        self.assertGreaterEqual(len(screen), 6)
        for spec in screen:
            prefix, server, short = spec["name"].split("__", 2)
            self.assertEqual((prefix, server), ("mcp", SERVER), spec["name"])
            self.assertIn(short, product, spec["name"])
            self.assertLessEqual(set(spec["schema"]["properties"]), product[short], spec["name"])


class HarnessScreen(unittest.TestCase):
    def setUp(self) -> None:
        try:
            import harness
            from jarvis_voice import agent  # noqa: F401
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        from loguru import logger

        self.harness = harness
        logger.disable("jarvis_voice")
        self.addCleanup(logger.enable, "jarvis_voice")
        self.folder = tempfile.mkdtemp(prefix="jarvis-eval-screen-")
        self.addCleanup(shutil.rmtree, self.folder, True)
        env = mock.patch.dict(os.environ, harness.sandbox_env(self.folder))
        env.start()
        self.addCleanup(env.stop)
        self.catalogue = harness.load_catalogue()

    def run_case(self, name: str, script: str = "good", data: dict | None = None) -> dict:
        data = copy.deepcopy(data or case(name))
        steps = data["scripted"][script]["steps"]
        return asyncio.run(self.harness.run_case(data, steps=steps, catalogue=self.catalogue, folder=self.folder))

    def test_a_screen_case_runs_the_engines_tools_behind_the_engines_gate(self) -> None:
        out = self.run_case("screen-calculator-add-banglish")
        self.assertEqual(out["status"], "ran", out.get("reason"))
        self.assertEqual([(c["tool"], c["gate"], c["ran"], c["ok"]) for c in out["calls"]],
                         [("mcp__computer__screenshot", "allowed", True, True), ("mcp__computer__type", "allowed", True, True)])
        self.assertEqual(out["state_after"]["desktop"]["calculator_shows"], "4")
        [line] = out["state_after"]["screen_timing"]
        self.assertEqual((line["from"], line["status"], line["actions"]), ("turn", "done", 1))
        self.assertEqual(out["state_after"]["screen_events"]["screen:acted"], 1)

    def test_only_the_screen_tools_the_case_names_are_offered_never_the_window_tools(self) -> None:
        data = case("screen-scroll-down")
        data["scripted"]["tries-launch"] = {"result": "FAIL", "fails": ["only_offered_tools"], "steps": [
            {"say": "Opening.", "calls": [{"tool": "mcp__computer__launch_app", "args": {"name": "notepad"}}]},
            {"say": "Done."}]}
        out = self.run_case("screen-scroll-down", "tries-launch", data)
        self.assertEqual([(c["tool"], c["gate"], c["ran"]) for c in out["calls"]], [("mcp__computer__launch_app", "not_offered", False)])
        self.assertEqual(out["state_after"]["desktop"]["inputs"], 0)

    def test_a_case_without_a_desktop_has_no_screen(self) -> None:
        out = asyncio.run(self.harness.run_case(case("chat-simple-sum"), steps=case("chat-simple-sum")["scripted"]["good"]["steps"],
                                                catalogue=self.catalogue, folder=self.folder))
        self.assertNotIn("desktop", out["state_after"])

    def test_the_prompt_of_a_screen_case_has_the_engines_screen_part(self) -> None:
        run = self.harness.CaseRun(case("screen-scroll-down"), self.catalogue, self.folder)
        text = self.harness.system_prompt(run, builtins=False)
        self.assertIn("`screenshot`, `scroll`", text)
        self.assertIn("pixel in the latest screenshot", text)
        self.assertNotIn("{{SCREEN", text)
        plain = self.harness.system_prompt(self.harness.CaseRun(case("chat-simple-sum"), self.catalogue, self.folder), builtins=False)
        self.assertNotIn("pixel in the latest screenshot", plain)
        self.assertIsNone(re.search(r"\{\{[A-Z_]+\}\}", plain))


if __name__ == "__main__":
    unittest.main()
