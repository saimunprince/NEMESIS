"""Clean-room black-box tests for screen.py (group engine-b, docs/cleanroom/engine-b.md).

The public API (ScreenTools.call and the lifecycle methods, the tool specs, the label and note
helpers, the exact strings) plus the private names other modules really reach (`_halt`,
`_broken_seq`, `_epoch`, `_step`, `_view`). The hands are a stand-in that records what it was asked
to do: no real mouse, keyboard or screen picture.
"""

from __future__ import annotations

import asyncio
import io
import unittest

from PIL import Image

from jarvis_voice import action_checks, desktop, hands as hands_mod, screen
from jarvis_voice.config import ScreenLimits
from jarvis_voice.hands import HandsError, HandsStopped, Shot, UserTookMouse
from jarvis_voice.screen import ScreenTools

SINGLE = [(0, 0, 1920, 1080, True)]


def setUpModule() -> None:
    from loguru import logger

    logger.disable("jarvis_voice.screen")   # the failures below are expected; keep the run quiet


def tearDownModule() -> None:
    from loguru import logger

    logger.enable("jarvis_voice.screen")


class FakeHands:
    available = True

    def __init__(self) -> None:
        self.calls: list[tuple] = []
        self.moved = False
        self.password: bool | None = None
        self.fail: BaseException | None = None
        self.hidden = 0

    async def run(self, fn, *args, **kwargs):
        return fn(*args, **kwargs)

    def resume(self) -> None: ...
    def forget_cursor(self) -> None: ...

    def cancel(self) -> None:
        self.calls.append(("cancel",))

    def user_moved(self) -> bool:
        return self.moved

    def screens(self):
        return desktop.order(SINGLE)

    def capture(self, max_dim, quality=85, multiple=1, region=None):
        region = region or desktop.bounds(self.screens())
        width, height = hands_mod.fit_size(region[2], region[3], max_dim, multiple)
        buffer = io.BytesIO()
        Image.new("RGB", (width, height)).save(buffer, format="JPEG")
        self.calls.append(("capture", region))
        return Shot(buffer.getvalue(), width, height, region=region, hidden=self.hidden)

    def zoom(self, box, max_dim, quality=90):
        self.calls.append(("zoom", box))
        return Shot(b"z", 10, 10, region=box)

    def _act(self, *call):
        if self.fail is not None:
            raise self.fail
        self.calls.append(call)

    def click(self, x, y, button="left", count=1, modifiers=None):
        self._act("click", x, y, button, count, list(modifiers or []))

    def move(self, x, y):
        self._act("move", x, y)

    def drag(self, start, end, modifiers=None):
        self._act("drag", start, end)

    def scroll(self, direction, amount, at=None, modifiers=None):
        self._act("scroll", direction, amount, at)

    def type_text(self, text):
        self._act("type", text)

    def press(self, chords, repeat=1):
        self._act("press", chords, repeat)

    def wait(self, seconds):
        self._act("wait", seconds)


class PasswordHands(FakeHands):
    def focused_password(self):
        return self.password


class FieldHands(FakeHands):
    def __init__(self, check) -> None:
        super().__init__()
        self.check = check

    def field_check(self):
        return self.check


class FakeFinder:
    positions = True

    def private_rects(self):
        return []


def make(aim="claude", hands=None, **limits):
    fake = hands or FakeHands()
    events: list[tuple[str, dict]] = []
    base = dict(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0)
    base.update(limits)
    tools = ScreenTools(aim=aim, hands=fake, limits=ScreenLimits(**base), finder=FakeFinder(),
                        emit=lambda event, **fields: events.append((event, fields)))
    return fake, tools, events


def run(tools, name, args=None):
    return asyncio.run(tools.call(name, dict(args or {})))


def text(result) -> str:
    return result["content"][0]["text"]


def acted(fake) -> list[tuple]:
    return [c for c in fake.calls if c[0] not in ("capture", "zoom", "cancel")]


class ConstantsTests(unittest.TestCase):
    def test_names(self) -> None:
        self.assertEqual(screen.SERVER, "computer")
        self.assertEqual(screen.PREFIX, "mcp__computer__")
        self.assertEqual(screen.AIMS, ("claude", "uitars", "grid"))
        self.assertEqual(screen.GRID, 1000)
        self.assertEqual(screen.CLICKS["double_click"], ("left", 2, "Double-clicking"))
        self.assertEqual(screen.CLICKS["triple_click"], ("left", 3, "Selecting"))
        self.assertEqual((screen.POINT_TOOL, screen.FIND_TOOL, screen.ELEMENT_TOOL), ("point_at", "find_elements", "click_element"))
        self.assertEqual(screen.ELEMENT_ACTIONS, ("left_click", "double_click", "right_click"))
        self.assertEqual((screen.MAX_POINT_STEPS, screen.POINT_LABEL_CHARS, screen.PREVIEW_NAME_CHARS), (8, 160, 40))
        self.assertEqual((screen.HOLD_MAX_SECS, screen.TAKEOVER_MAX_WAIT_SECS), (20.0, 30.0))
        self.assertEqual((screen.READ_BACK_TRIES, screen.READ_BACK_GAP_SECS), (3, 0.1))

    def test_exact_strings(self) -> None:
        self.assertEqual(screen.STOPPED, "Stopped.")
        self.assertEqual(screen.NOT_EXECUTED, "Not executed: an earlier screen action in this step did not go through.")
        self.assertTrue(screen.TOOK_MOUSE.startswith("NOT DONE: they moved the mouse themselves"))
        self.assertTrue(screen.TOOK_INPUT.startswith("NOT DONE: they pressed a key or a mouse button themselves"))
        self.assertTrue(screen.NOT_LOOKED.startswith("NOT DONE: you have not looked at the screen since they last spoke"))
        self.assertEqual(screen.PASSWORD_BOX, "The box with the keyboard focus is a password box, so nothing was typed. "
                                              "They type passwords themselves, never you; tell them.")
        self.assertEqual(screen.NO_CHANGE_NOTE, " No visible change on the screen.")
        self.assertIn("{n}", screen.NO_PROGRESS)
        self.assertIn("{n}", screen.UNSETTLED)
        self.assertEqual(set(screen.READ_BACK_NOTES), {"typed", "not_confirmed", "differs"})
        self.assertEqual(screen.PART_SENT["type"], "The text before that was typed; the rest was not")


class HelperTests(unittest.TestCase):
    def test_private_note(self) -> None:
        self.assertEqual(screen.private_note(0), "")
        self.assertEqual(screen.private_note(1), " 1 private window (private browsing or a password manager) is blacked out: "
                                                 "you cannot see or work in it.")
        self.assertIn("2 private windows (private browsing or a password manager) are blacked out", screen.private_note(2))
        self.assertTrue(screen.private_note(2).endswith("work in them."))

    def test_part_text(self) -> None:
        shot = Shot(b"", 1366, 768, part=(10, 20, 110, 220))
        words = screen.part_text(shot, "claude")
        self.assertIn("rectangle from (10, 20) to (110, 220)", words)
        self.assertIn("A point at (a, b) in the first picture is at (10 + a, 20 + b)", words)
        self.assertNotIn("A point at", screen.part_text(shot, "uitars"))

    def test_label_for(self) -> None:
        self.assertEqual(screen.label_for("mcp__computer__screenshot", {}), "Looking at the screen")
        self.assertEqual(screen.label_for("zoom", {}), "Looking closer")
        self.assertEqual(screen.label_for("left_click", {"target": "Save  button"}), "Clicking Save button")
        self.assertEqual(screen.label_for("triple_click", {}), "Selecting")
        self.assertEqual(screen.label_for("mouse_move", {}), "Moving the pointer")
        self.assertEqual(screen.label_for("mouse_move", {"target": "menu"}), "Pointing at menu")
        self.assertEqual(screen.label_for("left_click_drag", {"start_target": "file"}), "Dragging file")
        self.assertEqual(screen.label_for("scroll", {}), "Scrolling down")
        self.assertEqual(screen.label_for("type", {"text": "secret words"}), "Typing")   # never the text
        self.assertEqual(screen.label_for("key", {"text": "ctrl+s"}), "Pressing ctrl+s")
        self.assertEqual(screen.label_for("wait", {}), "Waiting for the screen")
        self.assertEqual(screen.label_for("point_at", {}), "Pointing on the screen")
        self.assertEqual(screen.label_for("find_elements", {}), "Reading the window's controls")
        self.assertEqual(screen.label_for("click_element", {"name": "OK"}), "Clicking OK")
        self.assertEqual(screen.label_for("something_new", {}), "Something new")
        self.assertTrue(screen.label_for("left_click", {"target": "x" * 100}).endswith("…"))


class SpecTests(unittest.TestCase):
    NAMES = ["screenshot", "zoom", "left_click", "double_click", "right_click", "triple_click", "mouse_move",
             "left_click_drag", "scroll", "type", "key", "wait", "find_elements", "click_element", "point_at"]

    def test_same_tools_for_every_aim(self) -> None:
        for aim in screen.AIMS:
            self.assertEqual(screen.tool_names(aim), self.NAMES)

    def test_pixels_for_claude_words_for_uitars_grid_for_gemini(self) -> None:
        specs = {name: schema for name, _d, schema in screen.tool_specs("claude")}
        self.assertEqual(specs["left_click"]["required"], ["coordinate", "target"])
        self.assertEqual(specs["left_click_drag"]["required"], ["start_coordinate", "coordinate", "target"])
        self.assertEqual(specs["scroll"]["required"], ["scroll_direction"])
        self.assertEqual(specs["key"]["properties"]["repeat"]["maximum"], 100)
        self.assertEqual(specs["wait"]["properties"]["duration"]["maximum"], 30.0)
        self.assertEqual(specs["point_at"]["properties"]["steps"]["maxItems"], 8)
        ui = {name: schema for name, _d, schema in screen.tool_specs("uitars")}
        self.assertEqual(ui["left_click"]["required"], ["target"])
        self.assertNotIn("coordinate", ui["left_click"]["properties"])
        self.assertEqual(ui["left_click_drag"]["required"], ["start_target", "target"])
        grid = {name: desc for name, desc, _s in screen.tool_specs("grid")}
        self.assertIn("0-1000 grid", grid["screenshot"])

    def test_walkthrough_hands_show_me_how_to_the_guide(self) -> None:
        _f, plain, _e = make()
        _f, guided, _e = make(walkthrough=True)
        point = dict((n, d) for n, d, _s in plain.specs())["point_at"]
        self.assertIn(screen.POINT_SHOW_HOW, point)
        point = dict((n, d) for n, d, _s in guided.specs())["point_at"]
        self.assertIn(screen.POINT_WITH_GUIDE, point)

    def test_unknown_aim(self) -> None:
        with self.assertRaises(ValueError) as ctx:
            ScreenTools(aim="mouse", hands=FakeHands(), limits=ScreenLimits(), finder=FakeFinder())
        self.assertEqual(str(ctx.exception), "aim 'mouse' — must be one of claude, uitars, grid")


class CallTests(unittest.TestCase):
    def test_not_available(self) -> None:
        fake = FakeHands()
        fake.available = False
        _f, tools, _e = make(hands=fake)
        result = run(tools, "screenshot")
        self.assertTrue(result["is_error"])
        # R15: the sentence names every way in (Windows, Wayland, X11, macOS), not two of them.
        self.assertEqual(text(result), "Screen control is not available on this desktop (it needs Windows, a Linux Wayland "
                                       "desktop with screen sharing, a Linux X11 desktop with xdotool, or a Mac with pyobjc "
                                       "in the voice runtime).")

    def test_events_for_a_job(self) -> None:
        fake, tools, events = make(aim="grid")
        tools.user_spoke("open   the file")
        run(tools, "screenshot")
        run(tools, "left_click", {"coordinate": [500, 500], "target": "x"})
        tools.turn_ended(aborted=False)
        screens = [f for e, f in events if e == "screen"]
        start = screens[0]
        self.assertEqual((start["phase"], start["task"], start["aim"]), ("start", "open the file", "claude"))
        self.assertEqual([f["phase"] for f in screens if f["phase"] in ("step", "acted", "end")],
                         ["step", "step", "acted", "end"])
        self.assertEqual(screens[-1]["status"], "done")
        self.assertEqual(screens[-1]["steps"], 2)
        self.assertIn(("click", 960, 540, "left", 1, []), fake.calls)

    def test_a_result_has_text_then_the_picture(self) -> None:
        _f, tools, _e = make()
        result = run(tools, "screenshot")
        self.assertFalse(result["is_error"])
        self.assertEqual(result["content"][1]["type"], "image")
        self.assertEqual(result["content"][1]["mimeType"], "image/jpeg")
        result = run(tools, "left_click", {"coordinate": [10, 10], "target": "x"})
        self.assertEqual(text(result), "Clicked. The screen now:")
        self.assertEqual(len(result["content"]), 2)

    def test_a_position_without_a_look_gets_the_picture_and_breaks_the_step(self) -> None:
        fake, tools, _e = make()
        result = run(tools, "left_click", {"coordinate": [10, 10], "target": "x"})
        self.assertTrue(result["is_error"])
        self.assertEqual(text(result), screen.NOT_LOOKED)
        self.assertEqual(result["content"][1]["type"], "image")
        self.assertEqual(acted(fake), [])
        self.assertEqual(text(run(tools, "screenshot")), screen.NOT_EXECUTED)   # same message: the rest does not run
        tools.turn_ended(aborted=False)
        self.assertFalse(run(tools, "screenshot")["is_error"])

    def test_the_user_took_the_mouse_until_they_speak(self) -> None:
        fake, tools, events = make()
        run(tools, "screenshot")
        fake.moved = True
        self.assertEqual(text(run(tools, "left_click", {"coordinate": [5, 5], "target": "x"})), screen.TOOK_MOUSE)
        self.assertTrue(tools._halt)
        fake.moved = False
        tools.turn_ended(aborted=False)
        self.assertEqual([f["status"] for e, f in events if e == "screen" and f["phase"] == "end"], ["interrupted"])
        self.assertEqual(text(run(tools, "screenshot")), screen.TOOK_MOUSE)   # even a look, until they speak
        tools.user_spoke("go on")
        self.assertFalse(tools._halt)
        self.assertFalse(run(tools, "screenshot")["is_error"])
        self.assertEqual(acted(fake), [])

    def test_hands_errors_become_not_done(self) -> None:
        fake, tools, _e = make()
        run(tools, "screenshot")
        fake.fail = HandsError("Windows did not accept the input.")
        self.assertEqual(text(run(tools, "left_click", {"coordinate": [5, 5], "target": "x"})),
                         "NOT DONE: Windows did not accept the input.")
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        fake.fail = HandsStopped("Stopped.")
        self.assertEqual(text(run(tools, "left_click", {"coordinate": [5, 5], "target": "x"})), "Stopped.")
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        fake.fail = RuntimeError("boom")
        self.assertEqual(text(run(tools, "left_click", {"coordinate": [5, 5], "target": "x"})),
                         "NOT DONE: left_click failed (RuntimeError: boom).")
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        fake.fail = UserTookMouse()
        self.assertEqual(text(run(tools, "left_click", {"coordinate": [5, 5], "target": "x"})), screen.TOOK_MOUSE)

    def test_position_refusals(self) -> None:
        _f, tools, _e = make()
        self.assertEqual(text(run(tools, "zoom", {"region": [0, 0, 10, 10]})),
                         "NOT DONE: Take a screenshot first: the region is given on the latest screenshot.")
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        self.assertEqual(text(run(tools, "left_click", {"coordinate": [5000, 5], "target": "x"})),
                         "NOT DONE: (5000, 5) is outside the screenshot, which is 1366 by 768 pixels.")
        _f, grid, _e = make(aim="grid")
        run(grid, "screenshot")
        self.assertEqual(text(run(grid, "left_click", {"coordinate": [1001, 5], "target": "x"})),
                         "NOT DONE: (1001, 5) is off the grid: both numbers go from 0 to 1000.")

    def test_zoom_maps_the_region_to_the_desktop(self) -> None:
        fake, tools, _e = make()
        run(tools, "screenshot")
        result = run(tools, "zoom", {"region": [683, 384, 0, 0]})
        self.assertEqual(text(result), "That part of the screen, enlarged. Positions for the other tools still come from the full screenshot.")
        self.assertEqual(fake.calls[-1], ("zoom", (0, 0, 961, 541)))

    def test_typing_and_keys(self) -> None:
        fake, tools, _e = make()
        run(tools, "screenshot")
        self.assertEqual(text(run(tools, "type", {"text": "hello"})), "Typed. The screen now:")
        self.assertIn(("type", "hello"), fake.calls)
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        self.assertEqual(text(run(tools, "type", {"text": ""})), "NOT DONE: There is no text to type.")
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        self.assertEqual(text(run(tools, "key", {"text": "ctrl+s", "repeat": 2})), "Pressed. The screen now:")
        self.assertIn(("press", [[0x11, 0x53]], 2), fake.calls)
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        self.assertTrue(text(run(tools, "key", {"text": "hyper"})).startswith('NOT DONE: "hyper" is not a key I know.'))

    def test_held_keys_during_a_click_and_their_refusal(self) -> None:
        fake, tools, _e = make()
        run(tools, "screenshot")
        run(tools, "left_click", {"coordinate": [0, 0], "target": "x", "text": "ctrl+shift"})
        self.assertIn(("click", 0, 0, "left", 1, [0x11, 0x10]), fake.calls)
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        self.assertEqual(text(run(tools, "left_click", {"coordinate": [0, 0], "target": "x", "text": "a"})),
                         "NOT DONE: Only ctrl, shift, alt or win can be held during a click.")

    def test_scroll_drag_move_wait(self) -> None:
        fake, tools, _e = make()
        run(tools, "screenshot")
        self.assertEqual(text(run(tools, "scroll", {"scroll_direction": "UP"})), "Scrolled up. The screen now:")
        self.assertIn(("scroll", "up", 3, None), fake.calls)
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        self.assertEqual(text(run(tools, "scroll", {"scroll_direction": "back"})),
                         "NOT DONE: scroll_direction must be up, down, left or right.")
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        self.assertEqual(text(run(tools, "mouse_move", {"coordinate": [0, 0], "target": "x"})), "Moved. The screen now:")
        self.assertEqual(text(run(tools, "left_click_drag", {"start_coordinate": [0, 0], "coordinate": [10, 0], "target": "x"})),
                         "Dragged. The screen now:")
        self.assertEqual(text(run(tools, "wait", {"duration": 0.2})), "Waited. The screen now:")
        self.assertIn(("wait", 0.2), fake.calls)

    def test_uitars_without_a_pointing_model(self) -> None:
        _f, tools, _e = make(aim="uitars")
        run(tools, "screenshot")
        self.assertEqual(text(run(tools, "left_click", {"target": "ok"})), "NOT DONE: Describe the element to act on.")
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        self.assertEqual(text(run(tools, "left_click", {"target": "the blue Save button"})),
                         "NOT DONE: Screen control is set to UI-TARS, but the pointing model is not set up.")


class PasswordTests(unittest.TestCase):
    def test_a_password_box_is_never_typed_into(self) -> None:
        fake = PasswordHands()
        fake.password = True
        _f, tools, _e = make(hands=fake)
        run(tools, "screenshot")
        result = run(tools, "type", {"text": "hunter-two"})
        self.assertTrue(result["is_error"])
        self.assertEqual(text(result), "NOT DONE: " + screen.PASSWORD_BOX)
        self.assertEqual(acted(fake), [])

    def test_unknown_password_flag_without_a_field_reader_goes_ahead(self) -> None:
        fake = PasswordHands()
        fake.password = None
        _f, tools, _e = make(hands=fake)
        run(tools, "screenshot")
        self.assertFalse(run(tools, "type", {"text": "plain"})["is_error"])

    def test_credential_and_unknown_boxes(self) -> None:
        for check, words in ((action_checks.FieldCheck(credential=True), screen.CREDENTIAL_BOX),
                             (action_checks.FieldCheck(failed=True), screen.UNKNOWN_BOX)):
            fake = FieldHands(check)
            _f, tools, _e = make(hands=fake)
            run(tools, "screenshot")
            self.assertEqual(text(run(tools, "type", {"text": "123456"})), "NOT DONE: " + words)
            self.assertEqual(acted(fake), [])

    def test_key_presses_that_write_are_checked_too(self) -> None:
        fake = PasswordHands()
        fake.password = True
        _f, tools, _e = make(hands=fake)
        run(tools, "screenshot")
        self.assertEqual(text(run(tools, "key", {"text": "a b c"})), "NOT DONE: " + screen.PASSWORD_BOX)
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        self.assertFalse(run(tools, "key", {"text": "ctrl+s"})["is_error"])   # a shortcut writes nothing


class LifecycleTests(unittest.TestCase):
    def tearDown(self) -> None:
        hands_mod.release_stop()

    def test_stop_moves_the_epoch_and_cancels_the_hands(self) -> None:
        fake, tools, _e = make()
        before = tools._epoch
        tools.stop()
        self.assertEqual(tools._epoch, before + 1)
        self.assertIn(("cancel",), fake.calls)

    def test_close_can_spare_the_shared_hands(self) -> None:
        fake, tools, _e = make()
        asyncio.run(tools.close(cancel_hands=False))
        self.assertNotIn(("cancel",), fake.calls)
        asyncio.run(tools.close())
        self.assertIn(("cancel",), fake.calls)

    def test_user_spoke_ends_the_emergency_latch(self) -> None:
        _f, tools, _e = make()
        hands_mod.latch_stop()
        tools.user_spoke("")
        self.assertFalse(hands_mod.stop_latched())

    def test_defaults_that_callers_read(self) -> None:
        _f, tools, _e = make()
        self.assertIsNone(tools.effect_of("t1"))          # [screen] unchanged_claims off
        self.assertFalse(tools.table_in_result("screenshot"))   # [screen] element_table off
        self.assertFalse(tools.prefetch_on())
        self.assertFalse(tools.prefetch())
        self.assertEqual(tools.last_checks, [])
        tools.typed_turn()
        tools.user_speaking(True)
        tools.user_speaking(False)

    def test_turn_binding_decides_where_the_picture_goes(self) -> None:
        class Turn:
            def current_tool_id(self):
                return "t1"

            def message_seq(self):
                return 7

            def later_tool_names(self, tool_id):
                return [screen.PREFIX + "type"]

        fake, tools, _e = make()
        tools.bind(Turn())
        run(tools, "screenshot")
        result = run(tools, "left_click", {"coordinate": [1, 1], "target": "x"})
        self.assertEqual(text(result), "Clicked.")       # not the last screen tool of the reply: no picture
        self.assertEqual(len(result["content"]), 1)

    def test_point_at_validation(self) -> None:
        _f, tools, events = make()
        self.assertEqual(text(run(tools, "point_at", {"steps": []})), "Give steps: at least one place with a label.")
        self.assertEqual(text(run(tools, "point_at", {"steps": [{"coordinate": [1, 1], "label": "x"}] * 9})),
                         "Give at most 8 steps at a time.")
        run(tools, "screenshot")
        self.assertEqual(text(run(tools, "point_at", {"steps": [{"coordinate": [1, 1], "label": " "}]})),
                         "NOT DONE: Every step needs a short label (what to do there).")
        result = run(tools, "point_at", {"steps": [{"coordinate": [683, 384], "label": "Click File"}]})
        self.assertFalse(result["is_error"])
        self.assertTrue(text(result).startswith('Showing the place: "Click File".'))
        shown = [f for e, f in events if e == "pointer"]
        self.assertEqual(shown[-1], {"phase": "show", "steps": [{"x": 960, "y": 540, "label": "Click File"}]})


if __name__ == "__main__":
    unittest.main()
