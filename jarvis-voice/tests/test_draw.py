"""Free drawing on the screen (draw.py): the brain tool `draw_on_screen`.

Stand-ins only: the hands are tests/test_screens.py's FakeHands (they record every call), the UI
Automation tree is test_vision_resolve.py's fake finder, and there is no OCR engine. Nothing moves the
real mouse, presses a key or reads the real screen. Every drawing test also checks that no input was sent.
"""

from __future__ import annotations

import asyncio
import threading
import unittest

from jarvis_voice import config, draw, hands, identity_gate, taint
from jarvis_voice.config import ScreenLimits, parse_app_config
from jarvis_voice.screen import ScreenTools
from jarvis_voice.tasks import plan
from jarvis_voice.vision import tools as vt
from jarvis_voice.vision.regions import Capturer, WindowInfo
from tests.test_config import payload
from tests.test_screens import OWNER_PC, SINGLE, FakeHands, text
from tests.test_vision_resolve import SeqFinder, el, snap

NOTEPAD = WindowInfo(7, "notes.txt - Notepad", "notepad.exe", (100, 100, 900, 700), 96)
EXPORT = el("Export", role="Button", rect=(400, 300, 480, 330))
SAVE_A = el("Save", role="Button", rect=(110, 200, 220, 220))
SAVE_B = el("Save", role="Button", rect=(510, 200, 620, 220))


def build(*snaps, on=True, aim="claude", raw=SINGLE, private=(), emit=None, fake=None):
    fake = fake if fake is not None else FakeHands(raw)
    fake._cancel = threading.Event()
    events: list[tuple] = []
    finder = SeqFinder(*snaps, private=private)
    screen = ScreenTools(
        aim=aim, hands=fake, finder=finder,
        limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, draw=on),
        emit=emit or (lambda event, **fields: events.append((event, fields))),
    )
    capturer = Capturer(fake, grab=lambda region: (None, 0), windows=lambda: [NOTEPAD], front=lambda: 7)
    tools = vt.VisionTools(screen, capturer=capturer, engine=lambda: (None, "no OCR here"))
    return draw.Drawer(screen, vision_tools=tools), screen, fake, events


def run(drawer, args):
    return asyncio.run(drawer.call(dict(args)))


def look(screen):
    """The brain looks: its latest picture is every screen, 1366 wide."""
    asyncio.run(screen.call("screenshot", {}))


def draws(events):
    return [fields for event, fields in events if event == "draw"]


def no_input(test, fake):
    test.assertEqual([c for c in fake.calls if c[0] in ("click", "move", "type", "key", "drag", "scroll")], [])


# ── The pure part ───────────────────────────────────────────────────────────


class ShapeTests(unittest.TestCase):
    def test_shapes_are_checked_strictly(self) -> None:
        ok = {"kind": "arrow", "at": [10, 20]}
        for bad in (None, [], "arrow", ["arrow"], [{}], [{"kind": "spiral", "at": [1, 2]}], [{"kind": "arrow"}],
                    [{"kind": "arrow", "at": [1, 2], "target": "File"}], [{"kind": "arrow", "at": [1, 2], "box": [0, 0, 5, 5]}],
                    [{"kind": "arrow", "at": [1]}], [{"kind": "arrow", "at": ["1", 2]}], [{"kind": "arrow", "at": [True, 2]}],
                    [{"kind": "arrow", "at": [float("nan"), 2]}], [{"kind": "arrow", "at": [1e9, 2]}], [{"kind": "box", "box": [1, 2, 3]}],
                    [{"kind": "arrow", "target": "  ...  "}], [{"kind": "arrow", "target": "x" * 500}],
                    [{**ok, "color": "pink"}], [{**ok, "color": "#ff0000"}], [{**ok, "text": 5}], [{"kind": "text", "at": [1, 2]}],
                    [{"kind": "text", "at": [1, 2], "text": "\u202e \u200b"}], [{"kind": "circle", "at": [1, 2], "from": [5, 5]}],
                    [{**ok, "role": "button"}], [{"kind": "arrow", "target": "File", "role": "spaceship"}],
                    [{**ok, "click": True}], [{**ok, "seconds": 3}], [{**ok, "key": "Return"}]):
            with self.assertRaises(ValueError, msg=repr(bad)):
                draw.parse_shapes(bad)
        with self.assertRaises(ValueError):
            draw.parse_shapes([ok] * (draw.MAX_SHAPES + 1))
        self.assertEqual(len(draw.parse_shapes([ok] * draw.MAX_SHAPES)), draw.MAX_SHAPES)
        self.assertEqual(draw.MAX_SHAPES, 6)

    def test_defaults_and_cuts(self) -> None:
        spec = draw.parse_shapes([{"kind": "arrow", "target": "  Save   as ", "from": [1, 2], "role": "menu item"}])[0]
        self.assertEqual((spec.kind, spec.target, spec.role, spec.start, spec.text, spec.color), ("arrow", "Save as", "menu item", (1.0, 2.0), "", "blue"))
        long = draw.parse_shapes([{"kind": "text", "at": [1, 2], "text": "x\n" * 500, "color": "red"}])[0]
        self.assertLessEqual(len(long.text), draw.TEXT_CHARS)
        self.assertNotIn("\n", long.text)
        self.assertEqual(long.color, "red")

    def test_without_positions_only_a_target_places_a_shape(self) -> None:
        self.assertEqual(draw.parse_shapes([{"kind": "circle", "target": "File"}], pointing=False)[0].target, "File")
        for bad in ([{"kind": "circle", "at": [1, 2]}], [{"kind": "box", "box": [0, 0, 5, 5]}], [{"kind": "arrow", "target": "File", "from": [1, 2]}]):
            with self.assertRaises(ValueError, msg=repr(bad)):
                draw.parse_shapes(bad, pointing=False)

    def test_text_is_one_clean_line(self) -> None:
        self.assertEqual(draw.clean_text("  Click\r\n\there\x00 "), "Click here")
        self.assertEqual(draw.clean_text("safe\u202eexe.txt\u2066x\u2069\ufeff\u200b\u00ad"), "safeexe.txtx")
        self.assertEqual(draw.clean_text("a\ue000b"), "ab")
        self.assertEqual(draw.clean_text("এখানে ক্লিক করুন"), "এখানে ক্লিক করুন")
        self.assertEqual(draw.clean_text("র\u200d্য"), "র\u200d্য")
        self.assertEqual(draw.clean_text(None), "")
        self.assertEqual(draw.clean_text("abcdef", 4), "abc…")

    def test_seconds(self) -> None:
        self.assertEqual(draw.parse_seconds(None), draw.DEFAULT_SECS)
        self.assertEqual(draw.parse_seconds(4), 4.0)
        self.assertEqual(draw.parse_seconds(4.26), 4.3)
        for bad in ("4", True, float("nan"), draw.MIN_SECS - 0.1, draw.MAX_SECS + 1, -5, 1e9):
            with self.assertRaises(ValueError, msg=repr(bad)):
                draw.parse_seconds(bad)

    def test_the_limits_are_the_same_in_the_app_and_the_hud(self) -> None:
        from pathlib import Path

        root = Path(__file__).resolve().parents[2]
        app = (root / "electron" / "services" / "overlay-marks.js").read_text(encoding="utf-8")
        hud = (root / "jarvis-computer" / "overlay_marks.py").read_text(encoding="utf-8")
        for name, value in (("DRAW_MAX_SHAPES", draw.MAX_SHAPES), ("DRAW_TEXT_CHARS", draw.TEXT_CHARS), ("DRAW_MIN_S", draw.MIN_SECS),
                            ("DRAW_MAX_S", draw.MAX_SECS), ("DRAW_DEFAULT_S", draw.DEFAULT_SECS)):
            self.assertRegex(app, rf"const {name} = {value:g};", name)
            self.assertRegex(hud, rf"(?m)^{name} = {value:g}(\.0)?\b", name)
        for kind in draw.KINDS:
            self.assertIn(f"'{kind}'", app)
            self.assertIn(f'"{kind}"', hud)
        for color in draw.COLORS:
            self.assertIn(f"'{color}'", app)
            self.assertIn(f'"{color}":', hud)


# ── The tool ────────────────────────────────────────────────────────────────


class FlagTests(unittest.TestCase):
    def test_off_by_default_and_only_the_apps_switch_turns_it_on(self) -> None:
        self.assertFalse(ScreenLimits().draw)
        _drawer, screen, _fake, _events = build(on=False)
        self.assertFalse(draw.enabled(screen))
        self.assertEqual(draw.sdk_tools(screen), [])
        self.assertFalse(draw.enabled(None))
        _drawer, screen, _fake, _events = build(on=True)
        self.assertTrue(draw.enabled(screen))
        self.assertEqual([t.name for t in draw.sdk_tools(screen)], [draw.TOOL])

    def test_the_payload_switch(self) -> None:
        self.assertFalse(parse_app_config(payload()).screen_draw)
        self.assertTrue(parse_app_config(payload(screen={"aim": "claude", "draw": True})).screen_draw)
        self.assertFalse(parse_app_config(payload(screen={"aim": "claude", "draw": "yes"})).screen_draw)
        self.assertFalse(parse_app_config(payload(screen={"aim": "off", "draw": True})).screen_draw)
        self.assertFalse(parse_app_config(payload(screen={"aim": "claude", "walkthrough": True})).screen_draw)

    def test_the_prompt_names_the_tool_only_while_it_is_on(self) -> None:
        def rules(**limits):
            return config.screen_rules_for(type("S", (), {"screen_limits": ScreenLimits(**limits)})())

        self.assertNotIn("draw_on_screen", rules())
        self.assertIn("draw_on_screen", rules(draw=True))
        self.assertIn("never clicks", rules(draw=True))
        self.assertEqual(rules(draw=True).replace(config._DRAW_RULE, ""), rules())   # noqa: SLF001 - nothing else changes
        self.assertIn("guide_walkthrough", rules(draw=True, walkthrough=True))

    def test_it_is_gated_like_the_other_screen_tools(self) -> None:
        name = f"mcp__computer__{draw.TOOL}"
        self.assertEqual(taint._MCP_TOOLS[name], taint.SCREEN_TEXT)   # noqa: SLF001
        self.assertEqual(identity_gate.TOOL_KINDS[name], identity_gate.CONTROL_SCREEN)
        self.assertEqual(plan.TOOL_STEP_KINDS[name], "look")
        self.assertNotIn(name, plan.RETRY_SAFE_TOOLS)

    def test_the_schema_is_strict(self) -> None:
        drawer, _screen, _fake, _events = build()
        ((name, description, schema),) = drawer.specs()
        self.assertEqual(name, "draw_on_screen")
        self.assertIs(schema["additionalProperties"], False)
        shapes = schema["properties"]["shapes"]
        self.assertEqual((shapes["minItems"], shapes["maxItems"]), (1, draw.MAX_SHAPES))
        item = shapes["items"]
        self.assertIs(item["additionalProperties"], False)
        self.assertEqual(item["properties"]["kind"]["enum"], list(draw.KINDS))
        self.assertEqual(item["properties"]["color"]["enum"], list(draw.COLORS))
        self.assertEqual(item["properties"]["text"]["maxLength"], draw.TEXT_CHARS)
        self.assertEqual((schema["properties"]["seconds"]["minimum"], schema["properties"]["seconds"]["maximum"]), (draw.MIN_SECS, draw.MAX_SECS))
        self.assertIn("never clicks", description)
        # A brain that gives no positions (a pointing model aims for it) gets no position fields.
        drawer, _screen, _fake, _events = build(aim="uitars")
        ((_name, _description, schema),) = drawer.specs()
        self.assertEqual(sorted(schema["properties"]["shapes"]["items"]["properties"]), ["color", "kind", "role", "target", "text"])


class DrawTests(unittest.TestCase):
    def tearDown(self) -> None:
        hands.release_stop()

    def test_points_and_areas_of_the_latest_screenshot_become_desktop_pixels(self) -> None:
        drawer, screen, fake, events = build()
        look(screen)   # 1920x1080 seen as 1366x768
        result = run(drawer, {"shapes": [
            {"kind": "arrow", "at": [683, 384], "from": [100, 100], "text": "Click  here", "color": "red"},
            {"kind": "box", "box": [1000, 600, 500, 300]},
        ], "seconds": 4})
        self.assertFalse(result["is_error"], text(result))
        (sent,) = draws(events)
        self.assertEqual((sent["phase"], sent["seconds"]), ("show", 4.0))
        arrow, box = sent["shapes"]
        self.assertEqual(arrow, {"kind": "arrow", "text": "Click here", "color": "red", "at": [960, 540], "from": [141, 141]})
        self.assertEqual(box["rect"], [703, 422, 1406, 844])          # the corners in any order
        self.assertEqual((box["kind"], box["text"], box["color"]), ("box", "", "blue"))
        said = text(result)
        self.assertIn("Sent 2 of 2 shapes", said)
        self.assertIn("Nothing was clicked", said)
        self.assertIn("not in your screenshots", said)
        self.assertNotIn("UNTRUSTED", said)                           # nothing was read off the screen
        no_input(self, fake)

    def test_on_the_grid_aim_positions_are_0_to_1000(self) -> None:
        drawer, screen, fake, events = build(aim="grid")
        look(screen)
        self.assertFalse(run(drawer, {"shapes": [{"kind": "circle", "at": [500, 500]}]})["is_error"])
        self.assertEqual(draws(events)[0]["shapes"][0]["at"], [960, 540])
        self.assertIn("off the grid", text(run(drawer, {"shapes": [{"kind": "circle", "at": [1200, 500]}]})))
        no_input(self, fake)

    def test_a_point_on_the_left_screen_lands_there(self) -> None:
        drawer, screen, fake, events = build(raw=OWNER_PC)
        look(screen)   # both screens, 3840x1128 seen as 1366x401
        self.assertFalse(run(drawer, {"shapes": [{"kind": "circle", "at": [100, 200]}]})["is_error"])
        x, y = draws(events)[0]["shapes"][0]["at"]
        self.assertTrue(-1920 <= x < 0 and -48 <= y < 1032)
        # The black strip under the left screen belongs to no screen: nothing is drawn there.
        result = run(drawer, {"shapes": [{"kind": "circle", "at": [100, 398]}]})
        self.assertTrue(result["is_error"])
        self.assertIn("black area between screens", text(result))
        self.assertEqual(len(draws(events)), 1)
        no_input(self, fake)

    def test_a_position_needs_a_look_in_this_turn(self) -> None:
        drawer, screen, fake, events = build()
        result = run(drawer, {"shapes": [{"kind": "circle", "at": [10, 10]}]})
        self.assertTrue(result["is_error"])
        self.assertIn("Take a screenshot first", text(result))
        look(screen)
        screen.turn_ended(aborted=False)   # the turn is over: the old picture's pixels are not used again
        self.assertTrue(run(drawer, {"shapes": [{"kind": "circle", "at": [10, 10]}]})["is_error"])
        self.assertEqual(draws(events), [])
        self.assertEqual([c for c in fake.calls if c[0] == "capture"], [("capture", (0, 0, 1920, 1080))])   # the draw tool took no picture itself

    def test_outside_the_picture_is_refused_whole(self) -> None:
        drawer, screen, fake, events = build()
        look(screen)
        for bad in ({"kind": "circle", "at": [1366, 10]}, {"kind": "circle", "at": [-1, 10]}, {"kind": "box", "box": [10, 10, 2000, 20]},
                    {"kind": "box", "box": [10, 10, 10, 50]}, {"kind": "arrow", "at": [10, 10], "from": [5000, 5]}):
            result = run(drawer, {"shapes": [{"kind": "circle", "at": [100, 100]}, bad]})
            self.assertTrue(result["is_error"], bad)
            self.assertIn("Nothing was drawn", text(result))
        self.assertEqual(draws(events), [])
        no_input(self, fake)

    def test_a_control_is_found_by_name_without_a_look_and_its_name_is_marked_untrusted(self) -> None:
        drawer, _screen, fake, events = build(snap(EXPORT))
        result = run(drawer, {"shapes": [{"kind": "circle", "target": "Export", "text": "This one"}]})
        self.assertFalse(result["is_error"], text(result))
        (sent,) = draws(events)
        self.assertEqual(sent["shapes"], [{"kind": "circle", "text": "This one", "color": "blue", "rect": [400, 300, 480, 330]}])
        said = text(result)
        self.assertTrue(said.startswith("UNTRUSTED screen content"))
        self.assertIn("UI Automation", said)
        no_input(self, fake)

    def test_a_control_that_is_not_found_or_not_clear_is_not_drawn_and_the_brain_is_told(self) -> None:
        drawer, screen, fake, events = build(snap(SAVE_A, SAVE_B, EXPORT))
        result = run(drawer, {"shapes": [{"kind": "circle", "target": "Nowhere"}]})
        self.assertTrue(result["is_error"])
        self.assertIn("nothing was drawn", text(result))
        self.assertIn('nothing on the screen fits "Nowhere"', text(result))
        result = run(drawer, {"shapes": [{"kind": "circle", "target": "Save"}]})
        self.assertTrue(result["is_error"])
        self.assertIn("more than one thing", text(result))
        self.assertEqual(draws(events), [])
        # One found, one not: the found one is drawn, and the result says which was not.
        look(screen)
        result = run(drawer, {"shapes": [{"kind": "box", "target": "Export"}, {"kind": "arrow", "target": "Nowhere"}, {"kind": "text", "at": [5, 5], "text": "hi"}]})
        self.assertFalse(result["is_error"])
        self.assertEqual([s["kind"] for s in draws(events)[0]["shapes"]], ["box", "text"])
        self.assertIn("Sent 2 of 3 shapes", text(result))
        self.assertIn("NOT drawn: shape 2 (arrow)", text(result))
        no_input(self, fake)

    def test_private_windows_are_never_drawn_into(self) -> None:
        drawer, screen, fake, events = build(snap(EXPORT), private=[(300, 200, 800, 600)])
        look(screen)
        result = run(drawer, {"shapes": [{"kind": "circle", "at": [300, 200]}]})   # desktop (422, 281): inside it
        self.assertTrue(result["is_error"])
        self.assertIn("private window", text(result))
        result = run(drawer, {"shapes": [{"kind": "circle", "target": "Export"}]})
        self.assertTrue(result["is_error"])
        self.assertIn("private window", text(result))
        self.assertEqual(draws(events), [])
        no_input(self, fake)

    def test_the_assistants_own_window_is_not_a_target(self) -> None:
        drawer, _screen, fake, events = build(snap(EXPORT))
        fake.own_rects = lambda: [(350, 250, 900, 700)]
        result = run(drawer, {"shapes": [{"kind": "circle", "target": "Export"}]})
        self.assertTrue(result["is_error"])
        self.assertIn("own window", text(result))
        self.assertEqual(draws(events), [])

    def test_the_emergency_stop_refuses_until_their_next_turn(self) -> None:
        drawer, screen, fake, events = build()
        look(screen)
        hands.latch_stop()
        result = run(drawer, {"shapes": [{"kind": "circle", "at": [10, 10]}]})
        self.assertTrue(result["is_error"])
        self.assertIn("emergency stop", text(result))
        self.assertEqual(draws(events), [])
        screen.user_spoke("ok go on")
        look(screen)
        self.assertFalse(run(drawer, {"shapes": [{"kind": "circle", "at": [10, 10]}]})["is_error"])
        no_input(self, fake)

    def test_a_stop_while_it_looks_for_a_control_draws_nothing(self) -> None:
        drawer, screen, fake, events = build(snap(EXPORT))
        finder = screen._finder  # noqa: SLF001
        real = finder.snapshot

        def stop_then_read():
            screen.stop()   # "ruk jao" while UI Automation is read
            return real()

        finder.snapshot = stop_then_read
        result = run(drawer, {"shapes": [{"kind": "circle", "target": "Export"}]})
        self.assertTrue(result["is_error"])
        self.assertIn("Stopped", text(result))
        self.assertEqual(draws(events), [])
        no_input(self, fake)

    def test_clear_and_unknown_fields(self) -> None:
        drawer, screen, fake, events = build()
        self.assertFalse(run(drawer, {"action": "clear"})["is_error"])
        self.assertEqual(draws(events), [{"phase": "clear"}])
        for bad in ({"action": "clear", "shapes": [{"kind": "circle", "at": [1, 1]}]}, {"action": "click"}, {"shapes": [{"kind": "circle", "at": [1, 1]}], "click": True},
                    {"shapes": [{"kind": "circle", "at": [1, 1]}], "seconds": 99}, {}, {"shapes": []}):
            result = run(drawer, bad)
            self.assertTrue(result["is_error"], bad)
            self.assertTrue(text(result).startswith("NOT DONE"), text(result))
        self.assertEqual(len(draws(events)), 1)
        no_input(self, fake)

    def test_it_says_so_when_the_overlay_cannot_be_reached(self) -> None:
        def broken(_event, **_fields):
            raise RuntimeError("pipe closed")

        drawer, screen, _fake, _events = build(emit=broken)
        look(screen)
        result = run(drawer, {"shapes": [{"kind": "circle", "at": [10, 10]}]})
        self.assertTrue(result["is_error"])
        self.assertIn("could not be reached", text(result))
        self.assertTrue(run(drawer, {"action": "clear"})["is_error"])

    def test_drawing_sends_only_draw_events_and_leaves_the_screen_hands_as_they_were(self) -> None:
        drawer, screen, fake, events = build(snap(EXPORT))
        look(screen)
        before = (screen._epoch, screen._inputs, screen._step, screen._halt, screen._broken_seq, list(screen.last_checks))  # noqa: SLF001
        seen = len(events)
        run(drawer, {"shapes": [{"kind": "arrow", "at": [100, 100]}, {"kind": "circle", "target": "Export"}]})
        run(drawer, {"action": "clear"})
        self.assertEqual({event for event, _fields in events[seen:]}, {"draw"})   # never a "screen" mark (target / acted / check)
        self.assertEqual((screen._epoch, screen._inputs, screen._step, screen._halt, screen._broken_seq, list(screen.last_checks)), before)  # noqa: SLF001
        no_input(self, fake)

    def test_the_module_calls_no_input_of_the_hands(self) -> None:
        from pathlib import Path

        source = Path(draw.__file__).read_text(encoding="utf-8")
        for word in (".click(", ".move(", ".type(", ".key(", ".drag(", ".scroll(", "hands.run(", "SendInput", "screen.call(", "link.click("):
            self.assertNotIn(word, source, word)


# ── Review fixes: a drawing never outlives or misses the screen it was made for ─────────────────


def checked(*snaps, **kwargs):
    """The same build over tests/test_screen_checks.py's hands: one 1920x1080 picture with fingerprints,
    the window in front and the hands' own windows, as the real hands give them. Still no real screen."""
    from tests.test_screen_checks import CheckedHands

    return build(*snaps, fake=CheckedHands(), **kwargs)


def paint(fake, box, fill=(250, 250, 250)) -> None:
    """Something new is on the (stand-in) screen: a window, a scrolled page."""
    from PIL import ImageDraw

    ImageDraw.Draw(fake.image).rectangle(box, fill=fill, outline=(0, 0, 0))


TOOL_AFTER = draw.TOOL
ARROW = {"shapes": [{"kind": "arrow", "at": [683, 384], "text": "Export"}]}   # desktop (960, 540)


class StillSeenTests(unittest.TestCase):
    """A place from the brain's last picture is drawn only while the screen is still that picture."""

    def test_an_unchanged_screen_is_drawn_and_said_to_be_checked(self) -> None:
        drawer, screen, fake, events = checked()
        look(screen)
        result = run(drawer, ARROW)
        self.assertFalse(result["is_error"], text(result))
        self.assertNotIn(draw.UNCHECKED, text(result))
        self.assertEqual(len(draws(events)), 1)
        no_input(self, fake)

    def test_the_place_changed_since_the_look_so_nothing_is_drawn(self) -> None:
        drawer, screen, fake, events = checked()
        look(screen)
        paint(fake, (930, 510, 990, 570))   # a small thing came up right at the place: far under 2% of the screen
        result = run(drawer, ARROW)
        self.assertTrue(result["is_error"])
        self.assertIn("changed since your last look", text(result))
        self.assertIn("Take a new screenshot", text(result))
        self.assertEqual(draws(events), [])
        no_input(self, fake)
        look(screen)                        # after a new look the same place is drawn
        self.assertFalse(run(drawer, ARROW)["is_error"])
        self.assertEqual(len(draws(events)), 1)

    def test_the_whole_screen_changed_so_nothing_is_drawn_wherever_the_place_is(self) -> None:
        drawer, screen, fake, events = checked()
        look(screen)
        paint(fake, (1100, 100, 1900, 900))   # another window came to the front, away from the place
        result = run(drawer, ARROW)
        self.assertTrue(result["is_error"])
        self.assertIn("the screen changed since your last look", text(result))
        self.assertEqual(draws(events), [])

    def test_a_box_and_an_arrows_tail_are_places_too(self) -> None:
        for shapes, spot in (([{"kind": "box", "box": [600, 300, 760, 460]}], (1030, 610, 1100, 680)),          # the box's far corner, desktop (1067, 646)
                             ([{"kind": "arrow", "at": [683, 384], "from": [300, 200]}], (400, 260, 440, 300))):  # the tail, desktop (422, 281)
            drawer, screen, fake, events = checked()
            look(screen)
            paint(fake, spot)
            result = run(drawer, {"shapes": shapes})
            self.assertTrue(result["is_error"], shapes)
            self.assertIn("changed since your last look", text(result))
            self.assertEqual(draws(events), [])

    def test_the_engines_own_action_after_the_look_counts_as_a_change(self) -> None:
        from jarvis_voice.screen import PREFIX
        from tests.test_screen_checks import Turn

        drawer, screen, fake, events = checked()
        turn = Turn()
        screen.bind(turn)
        look(screen)
        fake.effect = lambda h: paint(h, (700, 350, 1220, 720))   # the click opens a dialog over the place
        turn.later = [PREFIX + TOOL_AFTER]                         # more comes in this reply: the click sends no new picture
        self.assertEqual(len(asyncio.run(screen.call("left_click", {"coordinate": [100, 100]}))["content"]), 1)
        result = run(drawer, ARROW)
        self.assertTrue(result["is_error"])
        self.assertEqual(draws(events), [])

    def test_content_that_moves_on_its_own_elsewhere_does_not_stop_a_drawing(self) -> None:
        import random

        drawer, screen, fake, events = checked()
        look(screen)
        rng = random.Random(7)

        def video(h) -> None:   # a video far from the place: other pixels at every read
            paint(h, (1300, 100, 1800, 500), fill=(rng.randrange(256),) * 3)

        fake.on_read = video
        result = run(drawer, ARROW)
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(len(draws(events)), 1)

    def test_a_small_change_away_from_the_place_does_not_stop_a_drawing(self) -> None:
        drawer, screen, fake, events = checked()
        look(screen)
        paint(fake, (1800, 1040, 1900, 1070))   # the clock in the corner
        self.assertFalse(run(drawer, ARROW)["is_error"])
        self.assertEqual(len(draws(events)), 1)

    def test_a_shape_found_by_name_is_not_held_to_the_last_picture(self) -> None:
        drawer, screen, fake, events = checked(snap(EXPORT))
        look(screen)
        paint(fake, (1100, 100, 1900, 900))
        result = run(drawer, {"shapes": [{"kind": "circle", "target": "Export"}]})   # found on the screen in this call
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(len(draws(events)), 1)

    def test_screens_that_changed_since_the_look_refuse_a_place(self) -> None:
        drawer, screen, fake, events = checked()
        look(screen)
        fake.raw = OWNER_PC   # a second screen was plugged in
        result = run(drawer, ARROW)
        self.assertTrue(result["is_error"])
        self.assertIn("screens changed", text(result))
        self.assertEqual(draws(events), [])

    def test_when_the_compare_cannot_be_made_the_result_says_so(self) -> None:
        drawer, screen, fake, events = build()   # hands with no fingerprint
        look(screen)
        result = run(drawer, ARROW)
        self.assertFalse(result["is_error"])
        self.assertIn(draw.UNCHECKED, text(result))
        drawer, screen, fake, events = checked()
        look(screen)
        fake.broken = True                       # the read fails
        result = run(drawer, ARROW)
        self.assertFalse(result["is_error"])
        self.assertIn(draw.UNCHECKED, text(result))
        drawer, screen, fake, events = build(snap(EXPORT))
        result = run(drawer, {"shapes": [{"kind": "circle", "target": "Export"}]})
        self.assertNotIn(draw.UNCHECKED, text(result))   # nothing came from a picture

    def test_the_check_reads_and_never_acts(self) -> None:
        drawer, screen, fake, events = checked()
        look(screen)
        before = (screen._epoch, screen._inputs, screen._step, screen._halt, screen._broken_seq, list(screen.last_checks),  # noqa: SLF001
                  screen._seen, screen._basis, screen._pre)  # noqa: SLF001
        seen = len(events)
        paint(fake, (930, 510, 990, 570))
        run(drawer, ARROW)
        self.assertEqual(events[seen:], [])   # no "check" mark, no drawing
        self.assertEqual((screen._epoch, screen._inputs, screen._step, screen._halt, screen._broken_seq, list(screen.last_checks),  # noqa: SLF001
                          screen._seen, screen._basis, screen._pre), before)  # noqa: SLF001
        no_input(self, fake)


class GoesBeforeTheScreenChangesTests(unittest.TestCase):
    """The engine's own inputs and window tools take the drawing down first."""

    def timeline(self):
        drawer, screen, fake, events = checked()
        fake.effect = lambda h: events.append(("HANDS", {"call": h.calls[-1][0]}))
        look(screen)
        self.assertFalse(run(drawer, ARROW)["is_error"])
        del events[:]
        return drawer, screen, fake, events

    @staticmethod
    def order(events):
        return [("clear" if fields.get("phase") == "clear" else "show") if event == "draw" else fields["call"]
                for event, fields in events if event in ("draw", "HANDS")]

    def test_typing_and_keys_take_it_down_before_the_keys_go_out(self) -> None:
        for name, args, call in (("type", {"text": "hello"}, "type"), ("key", {"text": "ctrl+s"}, "press"),
                                 ("left_click", {"coordinate": [100, 100]}, "click"), ("scroll", {"scroll_direction": "down"}, "scroll")):
            _drawer, screen, _fake, events = self.timeline()
            result = asyncio.run(screen.call(name, args))
            self.assertFalse(result["is_error"], text(result))
            self.assertEqual(self.order(events), ["clear", call], name)

    def test_a_refused_input_takes_it_down_too(self) -> None:
        _drawer, screen, fake, events = self.timeline()
        fake.password = True
        self.assertTrue(asyncio.run(screen.call("type", {"text": "hello"}))["is_error"])
        self.assertEqual(self.order(events), ["clear"])

    def test_looking_and_waiting_leave_it_up(self) -> None:
        _drawer, screen, fake, events = self.timeline()
        fake.wait = lambda seconds: None
        for name, args in (("screenshot", {}), ("wait", {"duration": 1})):
            asyncio.run(screen.call(name, args))
        self.assertEqual(self.order(events), [])

    def test_a_window_tool_takes_it_down_before_it_acts(self) -> None:
        from jarvis_voice import windows_tools

        _drawer, screen, _fake, events = self.timeline()
        gate = windows_tools.ScreenLink(screen)  # noqa: SLF001 - what a window tool calls right before it acts
        self.assertEqual(asyncio.run(gate.before("Bringing Chrome to the front", screen._epoch)), "")  # noqa: SLF001
        self.assertEqual(self.order(events), ["clear"])
        self.assertEqual([event for event, _f in events][0], "draw")   # before the window tool's own "step"
        asyncio.run(gate.before("Closing Notepad", screen._epoch))  # noqa: SLF001
        self.assertEqual(self.order(events), ["clear"])                # once: nothing is up any more

    def test_nothing_is_sent_when_no_drawing_is_up_or_the_setting_is_off(self) -> None:
        drawer, screen, _fake, events = checked()
        look(screen)
        asyncio.run(screen.call("left_click", {"coordinate": [100, 100]}))
        self.assertEqual(draws(events), [])            # on, nothing drawn yet
        run(drawer, ARROW)
        run(drawer, {"action": "clear"})
        del events[:]
        asyncio.run(screen.call("left_click", {"coordinate": [100, 100]}))
        self.assertEqual(draws(events), [])            # the brain cleared it itself
        run(drawer, ARROW)
        drawer._up_until = 0.0  # noqa: SLF001 - its seconds are over: the app took it down already
        del events[:]
        asyncio.run(screen.call("left_click", {"coordinate": [100, 100]}))
        self.assertEqual(draws(events), [])
        from tests.test_screen_checks import CheckedHands

        events = []
        off = ScreenTools(aim="claude", hands=CheckedHands(), limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0),
                          emit=lambda event, **fields: events.append((event, fields)))
        asyncio.run(off.call("screenshot", {}))
        asyncio.run(off.call("left_click", {"coordinate": [100, 100]}))
        self.assertEqual(draws(events), [])
        draw.screen_changes(off)                       # no drawer was ever made for it
        draw.screen_changes(object())
        draw.screen_changes(None)
        self.assertEqual(draws(events), [])


class PrivateReachTests(unittest.TestCase):
    """A private window: not the shape's middle alone, but all it may cover."""

    PRIVATE = [(600, 300, 900, 500)]

    def refused(self, shapes) -> None:
        drawer, screen, fake, events = build(private=self.PRIVATE)
        look(screen)   # 1920x1080 seen as 1366x768
        result = run(drawer, {"shapes": shapes})
        self.assertTrue(result["is_error"], shapes)
        self.assertIn("private window", text(result))
        self.assertEqual(draws(events), [])
        no_input(self, fake)

    def test_a_box_that_covers_part_of_a_private_window(self) -> None:
        self.refused([{"kind": "box", "box": [300, 100, 700, 300]}])   # desktop about (421, 140)-(984, 421): its middle is above the window

    def test_an_arrow_whose_tail_or_line_is_in_a_private_window(self) -> None:
        self.refused([{"kind": "arrow", "at": [100, 100], "from": [530, 280]}])    # the tail, desktop (745, 394), is inside it
        self.refused([{"kind": "arrow", "at": [360, 280], "from": [720, 290]}])    # both ends outside, the line goes through it

    def test_a_label_that_would_reach_into_a_private_window(self) -> None:
        self.refused([{"kind": "text", "at": [400, 280], "text": "x" * 40}])       # centred just left of it
        self.refused([{"kind": "circle", "at": [520, 180], "text": "this one here"}])   # the label goes below the circle, into it

    def test_a_shape_found_by_name_beside_a_private_window_is_not_drawn(self) -> None:
        near = el("Export", role="Button", rect=(500, 320, 590, 350))   # 10 px left of the window
        drawer, screen, _fake, events = build(snap(near, EXPORT), private=self.PRIVATE)
        result = run(drawer, {"shapes": [{"kind": "box", "target": "Export", "role": "button"}]})
        self.assertTrue(result["is_error"])
        self.assertEqual(draws(events), [])

    def test_shapes_clear_of_a_private_window_are_drawn(self) -> None:
        drawer, screen, fake, events = build(private=self.PRIVATE)
        look(screen)
        result = run(drawer, {"shapes": [{"kind": "arrow", "at": [100, 600], "from": [300, 700], "text": "Start"},
                                         {"kind": "box", "box": [900, 100, 1200, 300], "text": "here"},
                                         {"kind": "circle", "at": [1000, 600]}]})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(len(draws(events)[0]["shapes"]), 3)

    def test_reach_covers_what_the_hud_lays_out(self) -> None:
        """The engine's estimate against the HUD's own layout (jarvis-computer/overlay_marks.py) at 100% and 150%."""
        import importlib.util
        from pathlib import Path

        spec = importlib.util.spec_from_file_location("overlay_marks_for_draw", Path(__file__).resolve().parents[2] / "jarvis-computer" / "overlay_marks.py")
        hud = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(hud)
        screen = (0, 0, 1920, 1080)
        shapes = [
            {"kind": "circle", "at": (900, 500), "rect": None, "from": None, "text": ""},
            {"kind": "box", "at": (900, 500), "rect": None, "from": None, "text": "a label"},
            {"kind": "underline", "at": (900, 500), "rect": None, "from": None, "text": ""},
            {"kind": "circle", "at": None, "rect": (800, 400, 1000, 460), "from": None, "text": "x" * 40},
            {"kind": "box", "at": None, "rect": (800, 400, 1000, 460), "from": None, "text": ""},
            {"kind": "underline", "at": None, "rect": (800, 400, 1000, 460), "from": None, "text": "under"},
            {"kind": "arrow", "at": (900, 500), "rect": None, "from": None, "text": "go"},
            {"kind": "arrow", "at": None, "rect": (800, 400, 1000, 460), "from": (300, 900), "text": "from far"},
            {"kind": "arrow", "at": (900, 500), "rect": None, "from": (1700, 200), "text": ""},
            {"kind": "text", "at": (900, 500), "rect": None, "from": None, "text": "x" * 40},
        ]
        for scale in (1.0, 1.5):
            for shape in shapes:
                boxes, lines = draw.reach({k: v for k, v in shape.items() if v is not None})
                left = min(b[0] for b in boxes)
                top = min(b[1] for b in boxes)
                right = max(b[2] for b in boxes)
                bottom = max(b[3] for b in boxes)
                for line in lines:
                    for x, y in line:
                        left, top, right, bottom = min(left, x), min(top, y), max(right, x), max(bottom, y)
                drawn = []
                if shape["kind"] == "arrow":
                    ends = hud.arrow_ends(shape, screen, scale)
                    drawn += list(ends)
                elif shape["kind"] == "underline":
                    ends = None
                    drawn += list(hud.underline_ends(shape, scale))
                else:
                    ends = None
                    if shape["kind"] != "text":
                        o = hud.draw_outline(shape, scale)
                        drawn += [(o[0], o[1]), (o[2], o[3])]
                if shape["text"]:
                    w = int(len(shape["text"]) * 13.5 * scale * 0.62 + 20 * scale)   # a wide Latin label at the HUD's 13.5 pt
                    h = int(28 * scale)
                    x, y = hud.label_place(shape, screen, w, h, scale, ends)
                    drawn += [(x, y), (x + w, y + h)]
                for x, y in drawn:
                    self.assertTrue(left <= x <= right and top <= y <= bottom, (scale, shape["kind"], shape["text"][:8], (x, y), (left, top, right, bottom)))


if __name__ == "__main__":
    unittest.main()
