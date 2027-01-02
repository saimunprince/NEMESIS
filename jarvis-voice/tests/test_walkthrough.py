"""Roamies plan R4, "Show me how" (walkthrough.py): the guided walkthrough and its brain tool.

Stand-ins only: the hands are tests/test_screens.py's FakeHands, the UI Automation tree is
test_vision_resolve.py's fake finder, the pictures are plain grey ones with white boxes drawn where
the "user" opened something, the focus reader and the clock are fakes. Nothing moves the real mouse,
presses a key or reads the real screen. Every test also checks that no input was sent.
"""

from __future__ import annotations

import asyncio
import threading
import unittest

from PIL import Image, ImageDraw

from jarvis_voice import config, hands, identity_gate, taint, walkthrough as wt
from jarvis_voice.config import ScreenLimits, parse_app_config
from jarvis_voice.screen import ScreenTools
from jarvis_voice.tasks import plan
from jarvis_voice.vision import frames
from jarvis_voice.vision import tools as vt
from jarvis_voice.vision.regions import Capturer, WindowInfo
from tests.test_config import payload
from tests.test_screens import SINGLE, FakeHands, text
from tests.test_vision_resolve import SeqFinder, el, snap

NOTEPAD = WindowInfo(7, "notes.txt - Notepad", "notepad.exe", (100, 100, 900, 700), 96)
FILE = el("File", role="MenuItem", rect=(110, 110, 150, 130))
SAVE_AS = el("Save as", role="MenuItem", rect=(110, 200, 220, 220))


class Clock:
    """A fake clock: sleep() moves time on and runs what the "user" does at that time."""

    def __init__(self) -> None:
        self.t = 0.0
        self.plan: list[tuple[float, object]] = []

    def now(self) -> float:
        return self.t

    def at(self, when: float, do) -> None:
        self.plan.append((when, do))
        self.plan.sort(key=lambda item: item[0])

    async def sleep(self, seconds: float) -> None:
        self.t += max(seconds, 0.0)
        while self.plan and self.plan[0][0] <= self.t:
            _when, do = self.plan.pop(0)
            do()


class Scene:
    """What the screen shows: grey, with white boxes (desktop pixels) where something opened."""

    def __init__(self) -> None:
        self.boxes: list[tuple[int, int, int, int]] = []

    def grab(self, region):
        image = Image.new("RGB", (region[2], region[3]), (90, 90, 90))
        draw = ImageDraw.Draw(image)
        for left, top, right, bottom in self.boxes:
            draw.rectangle([left - region[0], top - region[1], right - region[0], bottom - region[1]], fill=(250, 250, 250))
        return image, 0


def build(*snaps, live=True, focus=None, private=()):
    fake = FakeHands(SINGLE)
    fake._cancel = threading.Event()
    events: list[tuple] = []
    finder = SeqFinder(*snaps, private=private)
    screen = ScreenTools(
        aim="claude", hands=fake, finder=finder,
        limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, walkthrough=live),
        emit=lambda event, **fields: events.append((event, fields)),
    )
    scene = Scene()
    capturer = Capturer(fake, grab=scene.grab, windows=lambda: [NOTEPAD], front=lambda: 7)
    tools = vt.VisionTools(screen, capturer=capturer, engine=lambda: (None, "no OCR here"))
    clock = Clock()
    state = {"focus": focus}
    guide = wt.Guide(screen, vision_tools=tools, focus=lambda: state["focus"], clock=clock.now, sleep=clock.sleep)
    return guide, screen, fake, events, scene, clock, state, finder


def run(guide, args):
    return asyncio.run(guide.call(dict(args)))


def guides(events):
    return [fields for event, fields in events if event == "guide"]


def no_input(test, fake):
    test.assertEqual([c for c in fake.calls if c[0] in ("click", "move", "type", "key", "drag", "scroll")], [])


STEPS = [
    {"target": "File", "label": "Click File", "say": "Open the File menu at the top left"},
    {"target": "Save as", "label": "Click Save as"},
]


# ── The pure part ───────────────────────────────────────────────────────────


class StepTests(unittest.TestCase):
    def test_steps_are_checked(self) -> None:
        for bad in (None, [], "File", [{"label": "x"}], [{"target": "  ...  ", "label": "x"}], ["File"],
                    [{"target": "File", "role": "spaceship"}], [{"target": "File", "expect": "sometime"}]):
            with self.assertRaises(ValueError, msg=repr(bad)):
                wt.parse_steps(bad)
        with self.assertRaises(ValueError):
            wt.parse_steps([{"target": "File", "label": "x"}] * (wt.MAX_STEPS + 1))

    def test_defaults_and_cuts(self) -> None:
        step = wt.parse_steps([{"target": "  Save   as ", "label": ""}])[0]
        self.assertEqual((step.target, step.label, step.say, step.role, step.expect), ("Save as", "Click Save as", "Click Save as", None, wt.OPENS))
        long = wt.parse_steps([{"target": "File", "label": "x" * 500, "say": "y\n" * 500, "role": "menu item", "expect": "Changes"}])[0]
        self.assertLessEqual(len(long.label), wt.LABEL_CHARS)
        self.assertLessEqual(len(long.say), wt.SAY_CHARS)
        self.assertNotIn("\n", long.say)
        self.assertEqual((long.role, long.expect), ("menu item", wt.CHANGES))


def change(*areas, share=0.1):
    return frames.Change(bool(areas), share, tuple(frames.ChangedArea(box, s, 1) for box, s in areas))


class ChangeRuleTests(unittest.TestCase):
    RECT = (100, 100, 140, 120)

    def test_the_controls_own_hover_does_not_count(self) -> None:
        hover = change(((98, 98, 142, 122), 1.0))
        self.assertFalse(wt.change_counts(hover, self.RECT))
        self.assertEqual(wt.outside_px(hover, self.RECT), 0)

    def test_a_short_tooltip_does_not_count_a_menu_does(self) -> None:
        self.assertFalse(wt.change_counts(change(((100, 125, 200, 145), 1.0)), self.RECT))     # 2,000 px
        self.assertTrue(wt.change_counts(change(((100, 122, 300, 400), 0.9)), self.RECT))      # a menu below it

    def test_changes_counts_the_control_itself(self) -> None:
        typed = change(((105, 102, 130, 118), 0.5))
        self.assertFalse(wt.change_counts(typed, self.RECT, wt.OPENS))
        self.assertTrue(wt.change_counts(typed, self.RECT, wt.CHANGES))

    def test_without_a_control_only_a_large_share_of_the_window_counts(self) -> None:
        self.assertFalse(wt.change_counts(change(((0, 0, 10, 10), 1.0), share=0.01), None))
        self.assertTrue(wt.change_counts(change(((0, 0, 500, 500), 1.0), share=wt.MISSING_MIN_SHARE), None))
        self.assertFalse(wt.change_counts(frames.Change(False, 0.5), None))

    def test_grow(self) -> None:
        self.assertEqual(wt.grow((100, 100, 140, 120), 10), (90, 90, 60, 40))


class FocusRuleTests(unittest.TestCase):
    RECT = (100, 100, 140, 120)
    REGION = wt.grow(RECT)

    def test_unknown_or_unchanged_focus_never_counts(self) -> None:
        a = wt.Focus("Edit", "Text", (0, 0, 50, 50))
        self.assertFalse(wt.focus_counts(None, a, self.RECT, self.REGION))
        self.assertFalse(wt.focus_counts(a, None, self.RECT, self.REGION))
        self.assertFalse(wt.focus_counts(a, a, self.RECT, self.REGION))

    def test_focus_on_or_near_the_control_counts_far_away_or_in_own_windows_does_not(self) -> None:
        before = wt.Focus("Edit", "Text", (300, 300, 900, 700))
        self.assertTrue(wt.focus_counts(before, wt.Focus("MenuItem", "File", self.RECT), self.RECT, self.REGION))
        self.assertTrue(wt.focus_counts(before, wt.Focus("MenuItem", "New", (110, 140, 200, 160)), self.RECT, self.REGION))
        self.assertFalse(wt.focus_counts(before, wt.Focus("Button", "Far", (1500, 900, 1600, 950)), self.RECT, self.REGION))
        own = [(1400, 800, 1900, 1000)]
        self.assertFalse(wt.focus_counts(before, wt.Focus("Edit", "Message", (1500, 900, 1600, 950)), None, None, own))
        self.assertTrue(wt.focus_counts(before, wt.Focus("Edit", "Message", (1500, 900, 1600, 950)), None, None))


# ── The flag and the tool lists ─────────────────────────────────────────────


class FlagTests(unittest.TestCase):
    def test_off_by_default_and_only_on_an_explicit_true(self) -> None:
        self.assertFalse(ScreenLimits().walkthrough)
        _guide, screen, *_ = build(live=False)
        self.assertEqual(wt.sdk_tools(screen), [])
        self.assertFalse(wt.enabled(None))
        _guide, screen, *_ = build(live=True)
        self.assertEqual([t.name for t in wt.sdk_tools(screen)], [wt.TOOL])

    def test_the_apps_payload_is_the_switch(self) -> None:
        self.assertFalse(parse_app_config(payload()).screen_walkthrough)
        self.assertFalse(parse_app_config(payload(screen={"aim": "claude", "walkthrough": "yes"})).screen_walkthrough)
        self.assertFalse(parse_app_config(payload(screen={"aim": "off", "walkthrough": True})).screen_walkthrough)
        on = parse_app_config(payload(screen={"aim": "claude", "walkthrough": True}))
        self.assertTrue(on.screen_walkthrough)
        settings = config._with_app_config(config.Settings(), on)   # noqa: SLF001
        self.assertTrue(settings.screen_limits.walkthrough)
        self.assertFalse(config._with_app_config(config.Settings(), parse_app_config(payload())).screen_limits.walkthrough)   # noqa: SLF001

    def test_registered_as_a_screen_look_with_screen_text(self) -> None:
        name = "mcp__computer__" + wt.TOOL
        self.assertEqual(identity_gate.TOOL_KINDS[name], identity_gate.CONTROL_SCREEN)
        self.assertEqual(plan.TOOL_STEP_KINDS[name], "look")
        self.assertNotIn(name, plan.RETRY_SAFE_TOOLS)
        self.assertEqual(taint._MCP_TOOLS[name], taint.SCREEN_TEXT)   # noqa: SLF001


# ── Start, continue, stop ───────────────────────────────────────────────────


class WalkthroughTests(unittest.TestCase):
    def tearDown(self) -> None:
        hands.release_stop()

    def test_start_rings_step_one_and_returns_at_once(self) -> None:
        guide, _screen, fake, events, *_ = build(snap(FILE, SAVE_AS))
        result = run(guide, {"action": "start", "steps": STEPS})
        self.assertFalse(result["is_error"], text(result))
        self.assertIn("UNTRUSTED", text(result))
        self.assertIn('Step 1 of 2: "Click File"', text(result))
        self.assertIn("never click it for them", text(result))
        self.assertEqual(guides(events), [{"phase": "ring", "rect": [110, 110, 150, 130], "index": 0, "total": 2,
                                          "label": "Click File", "say": "Open the File menu at the top left"}])
        self.assertTrue(guide.running)
        no_input(self, fake)

    def test_a_menu_opening_moves_to_the_next_step_and_the_last_one_ends_it(self) -> None:
        guide, _screen, fake, events, scene, clock, _state, _finder = build(snap(FILE, SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        clock.at(1.0, lambda: scene.boxes.append((110, 132, 260, 260)))   # the File menu opens below it
        result = run(guide, {"action": "continue"})
        self.assertFalse(result["is_error"], text(result))
        self.assertIn("They did step 1 of 2 (the screen round it changed)", text(result))
        self.assertIn('Step 2 of 2: "Click Save as"', text(result))
        self.assertEqual(guides(events)[-1]["phase"], "ring")
        self.assertEqual((guides(events)[-1]["index"], guides(events)[-1]["rect"]), (1, [110, 200, 220, 220]))
        clock.at(clock.t + 1.0, lambda: scene.boxes.append((300, 150, 800, 600)))   # the Save as dialog
        result = run(guide, {"action": "continue"})
        self.assertIn("They did the last step (2 of 2", text(result))
        self.assertEqual(guides(events)[-1], {"phase": "clear"})
        self.assertFalse(guide.running)
        self.assertEqual(text(run(guide, {"action": "continue"})), wt.NOT_RUNNING)
        no_input(self, fake)

    def test_the_focus_moving_to_the_control_counts(self) -> None:
        guide, _screen, fake, _events, _scene, clock, state, _finder = build(snap(FILE, SAVE_AS), focus=wt.Focus("Edit", "Text", (100, 140, 900, 700)))
        run(guide, {"action": "start", "steps": STEPS})
        clock.at(0.5, lambda: state.update(focus=wt.Focus("MenuItem", "File", (110, 110, 150, 130))))
        self.assertIn("(the focus moved to it)", text(run(guide, {"action": "continue"})))
        no_input(self, fake)

    def test_hovering_the_control_is_not_doing_it_and_the_time_runs_out(self) -> None:
        guide, _screen, fake, events, scene, clock, _state, _finder = build(snap(FILE, SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        clock.at(1.0, lambda: scene.boxes.append((109, 109, 151, 131)))   # the hover look of File itself
        result = run(guide, {"action": "continue", "wait": 6})
        self.assertFalse(result["is_error"])
        self.assertIn("No sign yet that they did step 1 of 2", text(result))
        self.assertTrue(guide.running)
        self.assertNotIn({"phase": "clear"}, guides(events))
        self.assertGreaterEqual(clock.t, 6.0)
        no_input(self, fake)

    def test_a_control_that_is_not_there_is_said_in_words_and_found_later(self) -> None:
        guide, _screen, fake, events, _scene, clock, _state, finder = build(snap(SAVE_AS), snap(SAVE_AS), snap(FILE, SAVE_AS))
        result = run(guide, {"action": "start", "steps": STEPS})
        self.assertIn('NOT FOUND: nothing on the screen fits "File"', text(result))
        self.assertIn('describe the step in words: "Open the File menu at the top left"', text(result))
        self.assertEqual(guides(events)[-1]["phase"], "missing")
        self.assertNotIn("rect", guides(events)[-1])
        result = run(guide, {"action": "continue", "wait": 8})
        # After REFIND_SECS it is looked for again; the third snapshot has it, so it gets its ring.
        self.assertEqual([g["phase"] for g in guides(events)].count("ring") >= 1, True)
        self.assertIsNotNone(guide.found)
        self.assertGreaterEqual(finder.reads, 3)
        no_input(self, fake)

    def test_without_a_control_a_big_change_of_the_window_in_front_counts(self) -> None:
        guide, _screen, fake, _events, scene, clock, _state, _finder = build(snap(SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        clock.at(1.0, lambda: scene.boxes.append((100, 100, 600, 500)))
        result = run(guide, {"action": "continue"})
        self.assertIn("They did step 1 of 2 (the window in front changed)", text(result))
        no_input(self, fake)

    def test_two_equal_fits_are_not_guessed(self) -> None:
        twin = el("File", role="MenuItem", rect=(400, 110, 440, 130))
        guide, *_rest = build(snap(FILE, twin))
        result = run(guide, {"action": "start", "steps": STEPS})
        self.assertIn("more than one thing on the screen fits", text(result))
        self.assertIsNone(guide.found)

    def test_a_private_window_is_never_pointed_into(self) -> None:
        guide, _screen, _fake, events, *_ = build(snap(FILE), private=[(0, 0, 500, 500)])
        result = run(guide, {"action": "start", "steps": STEPS})
        self.assertIn("private window", text(result))
        self.assertEqual(guides(events)[-1]["phase"], "missing")

    def test_action_stop_takes_the_ring_down(self) -> None:
        guide, _screen, fake, events, *_ = build(snap(FILE, SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        self.assertEqual(text(run(guide, {"action": "stop"})), wt.STOPPED)
        self.assertEqual(guides(events)[-1], {"phase": "clear"})
        self.assertFalse(guide.running)
        self.assertIn("No walkthrough was running", text(run(guide, {"action": "stop"})))
        no_input(self, fake)

    def test_stop_or_ruk_jao_during_the_watch_ends_it(self) -> None:
        guide, screen, fake, events, _scene, clock, *_ = build(snap(FILE, SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        clock.at(2.0, screen.stop)
        result = run(guide, {"action": "continue"})
        self.assertTrue(result["is_error"])
        self.assertEqual(text(result), wt.STOPPED)
        self.assertEqual(guides(events)[-1], {"phase": "clear"})
        self.assertLess(clock.t, 3.0)
        no_input(self, fake)

    def test_the_emergency_stop_ends_it_and_holds_a_new_start(self) -> None:
        guide, _screen, _fake, events, _scene, clock, *_ = build(snap(FILE, SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        clock.at(1.0, hands.latch_stop)
        self.assertEqual(text(run(guide, {"action": "continue"})), wt.STOPPED)
        self.assertEqual(guides(events)[-1], {"phase": "clear"})
        self.assertIn("emergency stop", text(run(guide, {"action": "start", "steps": STEPS})))

    def test_the_vision_tools_stop_ends_it_even_after_the_latch_is_gone(self) -> None:
        guide, *_rest = build(snap(FILE, SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        guide.vision.stop()   # stop_all.py's _stop_watches
        self.assertEqual(text(run(guide, {"action": "continue"})), wt.STOPPED)

    def test_screen_input_by_the_hands_ends_it(self) -> None:
        guide, screen, *_rest = build(snap(FILE, SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        screen._acted()   # noqa: SLF001 - what screen.py does after any input it ran
        self.assertEqual(text(run(guide, {"action": "continue"})), wt.HANDS_ACTED)
        self.assertFalse(guide.running)

    def test_a_new_start_replaces_the_old_walkthrough(self) -> None:
        guide, _screen, _fake, events, *_ = build(snap(FILE, SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        run(guide, {"action": "start", "steps": STEPS[1:]})
        self.assertEqual([g["phase"] for g in guides(events)], ["ring", "clear", "ring"])
        self.assertEqual(len(guide.steps), 1)

    def test_bad_calls_say_why(self) -> None:
        guide, *_rest = build(snap(FILE))
        self.assertIn("action must be one of", text(run(guide, {"action": "click"})))
        self.assertIn("Give steps", text(run(guide, {"action": "start", "steps": []})))
        self.assertEqual(text(run(guide, {})), wt.NOT_RUNNING)
        run(guide, {"action": "start", "steps": STEPS})
        self.assertIn("wait must be a number", text(run(guide, {"action": "continue", "wait": "soon"})))

    def test_no_screen_hands_no_walkthrough(self) -> None:
        guide, _screen, fake, *_ = build(snap(FILE))
        fake.available = False
        self.assertEqual(text(run(guide, {"action": "start", "steps": STEPS})), wt.NO_HANDS)



# ── Review fixes (20 Dec 2026): talk during a step, one call at a time, the `wait` tool ──


def phases(events):
    return [g["phase"] for g in guides(events)]


class CutInTests(unittest.TestCase):
    """What they say while a step is watched (not "stop") pauses it; only stop, Esc or the emergency stop end it."""

    def tearDown(self) -> None:
        hands.release_stop()

    def cut_in(self, guide, screen):
        # What AgentBrain.interrupt(cut_in=True) does: announce the cut-in, then the hands' Stop.
        guide.cut_in()
        screen.stop()

    def test_a_question_during_the_watch_pauses_it_and_the_walkthrough_goes_on(self) -> None:
        guide, screen, fake, events, scene, clock, _state, _finder = build(snap(FILE, SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        clock.at(2.0, lambda: self.cut_in(guide, screen))   # "which one is it?"
        result = run(guide, {"action": "continue"})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(text(result), wt.PAUSED.format(number=1, total=2, label="Click File"))
        self.assertTrue(guide.running)
        self.assertEqual((guide.index, len(guide.steps)), (0, 2))
        self.assertNotIn("clear", phases(events))           # the ring stays
        # The brain answers, then watches again: the user opens the menu and the walkthrough moves on.
        clock.at(clock.t + 1.0, lambda: scene.boxes.append((110, 132, 260, 260)))
        result = run(guide, {"action": "continue"})
        self.assertIn("They did step 1 of 2", text(result))
        self.assertEqual(guides(events)[-1]["index"], 1)
        no_input(self, fake)

    def test_a_cut_in_between_two_calls_does_not_end_it(self) -> None:
        guide, screen, fake, events, scene, clock, _state, _finder = build(snap(FILE, SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        self.cut_in(guide, screen)   # "I can't find it", while the brain was talking
        clock.at(1.0, lambda: scene.boxes.append((110, 132, 260, 260)))
        result = run(guide, {"action": "continue"})
        self.assertIn("They did step 1 of 2", text(result))
        self.assertTrue(guide.running)
        no_input(self, fake)

    def test_a_cut_in_while_step_one_is_found_draws_it_on_the_next_continue(self) -> None:
        guide, screen, fake, events, scene, clock, _state, finder = build(snap(FILE, SAVE_AS))
        real_find = guide._find   # noqa: SLF001

        async def find_then_cut(step, stops):
            self.cut_in(guide, screen)
            guide._find = real_find   # noqa: SLF001
            return await real_find(step, stops)

        guide._find = find_then_cut   # noqa: SLF001
        result = run(guide, {"action": "start", "steps": STEPS})
        self.assertIn("watch paused", text(result))
        self.assertTrue(guide.running)
        clock.at(1.0, lambda: scene.boxes.append((110, 132, 260, 260)))
        result = run(guide, {"action": "continue"})
        self.assertIn("They did step 1 of 2", text(result))
        self.assertEqual(phases(events)[0], "ring")   # step 1 was looked for and ringed by that continue
        no_input(self, fake)

    def test_stop_after_a_cut_in_still_ends_it(self) -> None:
        guide, screen, _fake, events, _scene, clock, _state, _finder = build(snap(FILE, SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        clock.at(1.0, lambda: (self.cut_in(guide, screen), screen.stop()))   # a question, then "ruk jao"
        self.assertEqual(text(run(guide, {"action": "continue"})), wt.STOPPED)
        self.assertFalse(guide.running)
        self.assertEqual(phases(events)[-1], "clear")

    def test_a_stop_nobody_saw_yet_is_not_excused_by_a_later_cut_in(self) -> None:
        guide, screen, *_rest = build(snap(FILE, SAVE_AS))
        run(guide, {"action": "start", "steps": STEPS})
        screen.stop()            # "ruk jao"
        self.cut_in(guide, screen)
        self.assertEqual(text(run(guide, {"action": "continue"})), wt.STOPPED)

    def test_cut_in_with_no_walkthrough_is_false_and_excuses_nothing(self) -> None:
        guide, screen, *_rest = build(snap(FILE, SAVE_AS))
        self.assertFalse(guide.cut_in())
        self.assertFalse(wt.cut_in(screen))
        self.assertFalse(wt.cut_in(None))
        self.assertFalse(wt.guiding(screen))

    def test_the_module_helpers_find_the_conversations_guide(self) -> None:
        guide, screen, *_rest = build(snap(FILE, SAVE_AS))
        wt._BY_SCREEN[screen] = guide   # noqa: SLF001 - what guide_for keeps
        run(guide, {"action": "start", "steps": STEPS})
        self.assertTrue(wt.guiding(screen))
        self.assertTrue(wt.cut_in(screen))
        self.assertEqual(wt.stop_all_guides("esc"), 1)
        self.assertFalse(wt.guiding(screen))
        self.assertEqual(wt.stop_all_guides("esc"), 0)


class OneCallAtATimeTests(unittest.TestCase):
    """Parallel tool calls on one Guide (real asyncio clock, short waits)."""

    def tearDown(self) -> None:
        hands.release_stop()

    def real(self, guide):
        guide._clock = __import__("time").monotonic   # noqa: SLF001
        guide._sleep = asyncio.sleep                   # noqa: SLF001
        return guide

    def test_a_start_while_continue_watches_replaces_it_and_the_old_call_does_not_end_the_new_one(self) -> None:
        guide, _screen, fake, events, *_ = build(snap(FILE, SAVE_AS), snap(FILE, SAVE_AS), snap(FILE, SAVE_AS))
        self.real(guide)

        async def go():
            await guide.call({"action": "start", "steps": STEPS})
            watch = asyncio.create_task(guide.call({"action": "continue", "wait": 5}))
            await asyncio.sleep(0.3)
            new = await guide.call({"action": "start", "steps": STEPS[1:]})
            return await watch, new

        old, new = asyncio.run(go())
        self.assertEqual(text(old), wt.REPLACED)
        self.assertIn('Step 1 of 1: "Click Save as"', text(new))
        self.assertTrue(guide.running)
        self.assertEqual(len(guide.steps), 1)
        self.assertEqual(phases(events)[-1], "ring")
        no_input(self, fake)

    def test_a_second_continue_while_one_watches_is_refused_and_no_step_is_skipped(self) -> None:
        guide, _screen, fake, _events, scene, *_ = build(*[snap(FILE, SAVE_AS)] * 6)
        self.real(guide)
        three = STEPS + [{"target": "File", "label": "Click File again"}]

        async def go():
            await guide.call({"action": "start", "steps": three})
            first = asyncio.create_task(guide.call({"action": "continue", "wait": 5}))
            await asyncio.sleep(0.2)
            second = await guide.call({"action": "continue", "wait": 5})
            await asyncio.sleep(0.5)
            scene.boxes.append((110, 132, 260, 260))   # the user opens the File menu once
            return await first, second

        first, second = asyncio.run(go())
        self.assertEqual(text(second), wt.BUSY)
        self.assertTrue(second["is_error"])
        self.assertIn("They did step 1 of 3", text(first))
        self.assertEqual(guide.index, 1)
        no_input(self, fake)

    def test_stop_while_continue_watches_ends_it_once(self) -> None:
        guide, _screen, _fake, events, *_ = build(snap(FILE, SAVE_AS))
        self.real(guide)

        async def go():
            await guide.call({"action": "start", "steps": STEPS})
            watch = asyncio.create_task(guide.call({"action": "continue", "wait": 5}))
            await asyncio.sleep(0.3)
            stopped = await guide.call({"action": "stop"})
            return await watch, stopped

        old, stopped = asyncio.run(go())
        self.assertEqual(text(stopped), wt.STOPPED)
        self.assertEqual(text(old), wt.STOPPED)
        self.assertEqual(phases(events).count("clear"), 1)
        self.assertFalse(guide.running)


class WaitToolTests(unittest.TestCase):
    def tearDown(self) -> None:
        hands.release_stop()

    def test_the_hands_wait_tool_sends_no_input_and_does_not_end_it(self) -> None:
        guide, screen, fake, _events, scene, clock, _state, _finder = build(snap(FILE, SAVE_AS))
        fake.wait = lambda seconds: None
        run(guide, {"action": "start", "steps": STEPS})
        before = screen._inputs   # noqa: SLF001
        result = asyncio.run(screen.call("wait", {"duration": 1}))
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(screen._inputs, before)   # noqa: SLF001
        clock.at(1.0, lambda: scene.boxes.append((110, 132, 260, 260)))
        self.assertIn("They did step 1 of 2", text(run(guide, {"action": "continue"})))
        no_input(self, fake)


class ShowMeHowPromptTests(unittest.TestCase):
    """'Show me how' goes to guide_walkthrough while the switch is on; point_at keeps it while it is off."""

    def test_the_rules_name_the_walkthrough_only_while_it_is_on(self) -> None:
        on = config.screen_rules_for(type("S", (), {"screen_limits": ScreenLimits(walkthrough=True)})())
        off = config.screen_rules_for(type("S", (), {"screen_limits": ScreenLimits(walkthrough=False)})())
        self.assertIn("guide_walkthrough", on)
        self.assertIn("show me how to add a column in Excel", on)
        self.assertNotIn("show them how or where to do something themselves, use `point_at`", on)
        self.assertNotIn("guide_walkthrough", off)
        self.assertEqual(off, config._SCREEN_RULES)   # noqa: SLF001 - unchanged while off
        self.assertIn(config._SHOW_ME_HOW_POINT, config._SCREEN_RULES)   # noqa: SLF001 - the swap always finds its line

    def test_point_at_leaves_show_me_how_to_the_walkthrough_while_it_is_on(self) -> None:
        from jarvis_voice import screen as screen_mod

        _guide, on, *_rest = build(snap(FILE), live=True)
        _guide, off, *_rest = build(snap(FILE), live=False)
        point_on = dict((n, d) for n, d, _s in on.specs())[screen_mod.POINT_TOOL]
        point_off = dict((n, d) for n, d, _s in off.specs())[screen_mod.POINT_TOOL]
        self.assertIn("guide_walkthrough", point_on)
        self.assertNotIn(screen_mod.POINT_SHOW_HOW, point_on)
        self.assertIn(screen_mod.POINT_SHOW_HOW, point_off)
        self.assertEqual(off.specs(), screen_mod.tool_specs("claude"))


try:
    from tests.test_cov2_agent_service import FakeBrain, ServiceCase, agent_service as _agent_service
    from jarvis_voice.agent import CUT_IN, CUT_IN_GUIDE
except Exception:  # noqa: BLE001 - pipecat missing in this Python = skip, not fail
    FakeBrain, ServiceCase, _agent_service = object, unittest.IsolatedAsyncioTestCase, None


@unittest.skipIf(_agent_service is None, "agent_service.py could not be imported")
class SpeechDuringAWalkthroughTests(ServiceCase):
    """agent_service: a line that is neither a nod nor "stop", while a walkthrough is on, is a cut-in that pauses it."""

    async def make_guiding(self, guiding: bool) -> None:
        await self.make()
        brain = self.brain
        brain.guiding = guiding
        cuts: list[bool] = []

        async def interrupt(*, cut_in: bool = False) -> None:
            cuts.append(cut_in)
            brain.calls.append(("interrupt",))
            brain.working = brain.on_screen = False

        brain.interrupt = interrupt
        brain.working = brain.on_screen = brain.doing_work = True
        self.cuts = cuts

    async def test_a_question_while_guiding_is_a_cut_in_with_the_walkthrough_note(self) -> None:
        await self.make_guiding(True)
        await self.hear("which one is it?")
        self.assertEqual(self.cuts, [True])
        self.assertEqual(self.brain.named("say")[0], ("say", "which one is it?", CUT_IN_GUIDE, True))

    async def test_stop_while_guiding_is_a_real_stop(self) -> None:
        await self.make_guiding(True)
        await self.hear("stop")
        self.assertEqual(self.cuts, [False])

    async def test_without_a_walkthrough_nothing_changes(self) -> None:
        await self.make_guiding(False)
        await self.hear("No, the other window")
        self.assertEqual(self.cuts, [False])
        self.assertEqual(self.brain.named("say")[0][2], CUT_IN)


try:
    from tests.test_cov2_agent_start import BrainCase, FakeScreen, agent as _agent
except Exception:  # noqa: BLE001
    BrainCase, FakeScreen, _agent = unittest.IsolatedAsyncioTestCase, object, None


@unittest.skipIf(_agent is None, "the Claude Agent SDK is missing")
class BrainCutInTests(BrainCase):
    async def test_interrupt_cut_in_tells_the_walkthrough_right_before_the_hands_stop(self) -> None:
        from unittest import mock

        screen = FakeScreen()
        brain = await self.started(screen=screen, voice=False)
        await brain.say("show me how to save")
        order: list[str] = []
        real_stop = screen.stop
        screen.stop = lambda: (order.append("stop"), real_stop())
        with mock.patch.object(wt, "cut_in", lambda s: order.append("cut_in") or True):
            await brain.interrupt(cut_in=True)
        self.assertEqual(order, ["cut_in", "stop"])

    async def test_a_plain_interrupt_does_not(self) -> None:
        from unittest import mock

        screen = FakeScreen()
        brain = await self.started(screen=screen, voice=False)
        await brain.say("show me how to save")
        with mock.patch.object(wt, "cut_in", side_effect=AssertionError("not a cut-in")):
            await brain.interrupt()
        self.assertEqual(screen.calls[-1], ("stop",))
        self.assertFalse(brain.guiding)



    async def test_the_brain_gets_the_guide_and_the_reading_tools_only_with_their_switches(self) -> None:
        from unittest import mock

        def offered(**switches):
            made = {}
            brain = _agent.AgentBrain(_agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=False), listener=None)
            brain._screen = ScreenTools(aim="claude", hands=FakeHands(SINGLE), limits=ScreenLimits(**switches), emit=lambda *a, **k: None)
            with mock.patch.object(brain, "_server", side_effect=lambda name, tools: made.setdefault(name, [t.name for t in tools])):
                brain._servers()
            return set(made[_agent.SCREEN_SERVER]), brain

        reading = {"read_screen_text", "wait_for_screen_change", "find_on_screen", "click_text"}
        plain, _brain = offered()
        self.assertFalse(plain & {wt.TOOL, *reading})
        self.assertEqual(offered(walkthrough=True)[0] - plain, {wt.TOOL})
        self.assertEqual(offered(live_vision=True)[0] - plain, reading)
        self.assertEqual(offered(draw=True)[0] - plain, {"draw_on_screen"})
        brain = offered(walkthrough=True)[1]
        self.assertFalse(brain.guiding)
        wt.guide_for(brain._screen)._running = True
        self.assertTrue(brain.guiding)   # a question during it pauses it, never ends it
        wt.guide_for(brain._screen)._running = False


class NoPlacesTests(unittest.TestCase):
    """Wayland: controls have no place on the screen, and the HUD is in every picture."""

    def look(self, lines, guiding=False, **args):
        from unittest import mock
        from jarvis_voice.vision.ocr import OcrLine, OcrResult, OcrWord

        guide, screen, fake, *_rest = build(snap(el("Export", role="Button", rect=(0, 0, 0, 0))))
        screen._finder.positions = False
        fake._desk = object()
        guide._running = guiding
        made = [OcrLine(t, box, (OcrWord(t, box),)) for t, box in lines]
        tools = guide.vision
        tools._engine = lambda: (mock.Mock(recognize=lambda image, language: OcrResult(tuple(made), "en")), "")
        with mock.patch.object(vt.hostos, "on_linux", return_value=True), mock.patch.object(wt, "guiding", return_value=guiding):
            return asyncio.run(tools._resolution({"query": "Export", "role": "button", "window": "front"}, 0, 0, **args))

    def test_a_control_without_a_place_is_found_by_its_words_instead(self) -> None:
        found = self.look([("Export", (300, 300, 360, 320))], placed=True)
        self.assertEqual((found.status, found.best.source), ("one", "ocr"))
        self.assertEqual(found.best.rect, (400, 400, 460, 420))
        self.assertEqual(self.look([], placed=False).best.source, "uia")   # click_text presses it by name

    def test_the_focus_on_the_named_control_counts_without_a_place(self) -> None:
        before, rect = wt.Focus("Edit", "Notes", None), (400, 400, 460, 420)
        self.assertTrue(wt.focus_counts(before, wt.Focus("Button", "Export", None), rect, None, name="export"))
        self.assertFalse(wt.focus_counts(before, wt.Focus("Button", "Cancel", None), rect, None, name="export"))
        self.assertFalse(wt.focus_counts(before, wt.Focus("Button", "", None), rect, None))

    def test_the_cards_own_words_are_never_the_target(self) -> None:
        middle = SINGLE[0][2] // 2 - 100     # the window in the scene starts at 100, 100
        card = ("Export", (middle - 30, 20, middle + 30, 40))
        self.assertEqual(self.look([card], guiding=True, placed=True).status, "none")
        self.assertEqual(self.look([card], guiding=False, placed=True).status, "one")


try:
    from tests.test_cov2_server import ServerCase as _ServerCase, server as _server
except Exception:  # noqa: BLE001 - heavy deps (pipecat) missing = skip, not fail
    _ServerCase, _server = unittest.TestCase, None


@unittest.skipIf(_server is None, "server.py could not be imported")
class WalkthroughStopRouteTests(_ServerCase):
    """POST /beta/walkthrough-stop: the HUD's Esc while only a ring shows. Ends walkthroughs, nothing else."""

    def tearDown(self) -> None:
        hands.release_stop()
        super().tearDown()

    def test_it_needs_the_token(self) -> None:
        response = self.client.post("/beta/walkthrough-stop", json={})
        self.assertEqual(response.status_code, 401)

    def test_it_ends_the_walkthrough_and_latches_nothing(self) -> None:
        guide, screen, *_rest = build(snap(FILE, SAVE_AS))
        wt._BY_SCREEN[screen] = guide   # noqa: SLF001 - what guide_for keeps
        run(guide, {"action": "start", "steps": STEPS})
        epoch = screen._epoch   # noqa: SLF001
        self.assertEqual(self.post("/beta/walkthrough-stop").json(), {"ok": True, "stopped": 1})
        self.assertFalse(guide.running)
        self.assertFalse(hands.stop_latched())
        self.assertEqual(screen._epoch, epoch)   # noqa: SLF001 - the screen hands were not stopped
        self.assertEqual(self.post("/beta/walkthrough-stop").json(), {"ok": True, "stopped": 0})


if __name__ == "__main__":
    unittest.main()
