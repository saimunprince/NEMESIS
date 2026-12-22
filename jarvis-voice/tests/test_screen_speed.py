"""The speed settings of one screen step: `[screen] quick_settle` and `[screen] changed_part`.

Both are off by default. The hands are the stand-in of tests/test_screen_checks.py over a generated
desktop picture, with the real `Hands.grab` / `Hands.shot_of` on top: no real screen, mouse or
keyboard. What is tested: with the settings off nothing is different; with them on the picture comes
sooner (or smaller), and every stop and every check still works as before.
"""

from __future__ import annotations

import asyncio
import base64
import io
import time
import unittest

from PIL import Image, ImageDraw

from jarvis_voice import action_checks as ac
from jarvis_voice import desktop
from jarvis_voice.config import ScreenLimits
from jarvis_voice.hands import Grab, Hands, HandsStopped, Shot
from jarvis_voice.screen import PASSWORD_BOX, STOPPED, TOOK_MOUSE, ScreenTools
from jarvis_voice.vision import frames
from tests.test_eyes import FakeFinder
from tests.test_screen_checks import CheckedHands, Turn, checks_of, dialog, run
from tests.test_screens import text


def small_dialog(hands) -> None:
    """An action's effect: a small dialog appears (desktop 900-1100 x 500-600)."""
    ImageDraw.Draw(hands.image).rectangle((900, 500, 1100, 600), fill=(250, 250, 250), outline=(0, 0, 0))


class SpeedHands(CheckedHands):
    """The checks' stand-in plus the real grab -> picture code of hands.py over the same generated picture."""

    def __init__(self) -> None:
        super().__init__()
        self.grabs = 0
        self.effect_at: float | None = None    # the effect shows this long after the input (None = at once)
        self._due: tuple[float, object] | None = None

    def _region(self, region):
        return region or desktop.bounds(self.screens())

    def _grab(self, area):
        self.grabs += 1
        if self.on_read is not None:
            self.on_read(self)
        if self._due is not None and time.monotonic() >= self._due[0]:
            effect, self._due = self._due[1], None
            effect(self)
        left, top, width, height = area
        return self.image.crop((left, top, left + width, top + height)), 0

    _fingerprint_of = staticmethod(Hands._fingerprint_of)
    _encode = staticmethod(Hands._encode)
    grab = Hands.grab
    shot_of = Hands.shot_of
    whole_of = Hands.whole_of

    def fingerprint(self, region=None):
        if self.broken:
            raise OSError("grab failed")
        area = self._region(region)
        return ac.fingerprint(self._grab(area)[0], area)

    def capture(self, max_dim, quality=85, multiple=1, region=None):
        self.calls.append(("capture", self._region(region)))
        return Hands.shot_of(self, Hands.grab(self, region), max_dim, quality, multiple)

    def _did(self, call) -> None:
        self.calls.append(call)
        if self.effect is None:
            return
        if self.effect_at is None:
            self.effect(self)
        else:
            self._due = (time.monotonic() + self.effect_at, self.effect)


def make(*, aim="claude", checks=None, **limits):
    hands = SpeedHands()
    events: list[tuple[str, dict]] = []
    base = dict(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0)
    tools = ScreenTools(
        aim=aim, hands=hands, limits=ScreenLimits(**{**base, **limits}),
        emit=lambda event, **fields: events.append((event, fields)), finder=FakeFinder(), checks=checks,
    )
    turn = Turn()
    tools.bind(turn)
    return hands, tools, events, turn


def pictures(result) -> list[Image.Image]:
    return [Image.open(io.BytesIO(base64.b64decode(part["data"]))) for part in result["content"] if part["type"] == "image"]


def timed(tools, name, args=None):
    start = time.monotonic()
    result = run(tools, name, args)
    return result, time.monotonic() - start


class DefaultsTests(unittest.TestCase):
    def test_both_settings_are_off_by_default(self) -> None:
        limits = ScreenLimits()
        self.assertIs(limits.quick_settle, False)
        self.assertIs(limits.changed_part, False)

    def test_the_shipped_settings_file_keeps_them_off(self) -> None:
        from jarvis_voice import config

        limits = config._file_settings().screen_limits  # noqa: SLF001
        self.assertIs(limits.quick_settle, False)
        self.assertIs(limits.changed_part, False)

    def test_off_means_the_old_capture_and_one_whole_picture(self) -> None:
        hands, tools, _events, _turn = make()
        hands.effect = small_dialog
        run(tools, "screenshot")
        result = run(tools, "left_click", {"coordinate": [683, 384]})
        self.assertFalse(result["is_error"])
        self.assertTrue(text(result).endswith("The screen now:"))
        self.assertEqual([p.size for p in pictures(result)], [(1366, 768)])
        self.assertEqual([c[0] for c in hands.calls], ["capture", "click", "capture"])
        self.assertIsNone(tools._sent)  # noqa: SLF001 - no picture is kept in memory while the setting is off

    def test_a_grab_made_into_a_picture_is_the_same_picture_as_capture(self) -> None:
        hands = SpeedHands()
        whole = hands.capture(1366, 85)
        again = Hands.shot_of(hands, Hands.grab(hands), 1366, 85)
        self.assertEqual((whole.data, whole.width, whole.height, whole.region, whole.hidden), (again.data, again.width, again.height, again.region, again.hidden))
        self.assertIsNone(again.part)
        self.assertIsNone(again.picture)
        self.assertEqual(again.fp.image.tobytes(), ac.fingerprint(hands.image, (0, 0, 1920, 1080)).image.tobytes())


class QuickSettleTests(unittest.TestCase):
    def test_the_picture_comes_once_the_change_stood_still_not_after_the_whole_settle_time(self) -> None:
        hands, tools, events, _turn = make(quick_settle=True, quick_quiet_ms=100, settle_ms=3000, between_ms=20)
        hands.effect, hands.effect_at = small_dialog, 0.05
        run(tools, "screenshot")
        before = hands.grabs
        result, took = timed(tools, "left_click", {"coordinate": [683, 384]})
        self.assertFalse(result["is_error"])
        self.assertLess(took, 1.5)                       # far under settle_ms (3 s)
        self.assertGreaterEqual(took, 0.05 + 0.1)        # never before the change plus the quiet time
        self.assertEqual([c[0] for c in hands.calls], ["capture", "click"])   # the still grab IS the picture: no second capture
        self.assertGreaterEqual(hands.grabs - before, 3)
        self.assertEqual(len(pictures(result)), 1)
        # The picture shows the dialog, and the effect check saw the change.
        self.assertGreater(pictures(result)[0].getpixel((711, 391))[0], 200)
        self.assertEqual([c["ok"] for c in checks_of(events, "effect")], [True])

    def test_no_change_seen_waits_the_whole_settle_time_as_before(self) -> None:
        hands, tools, events, _turn = make(quick_settle=True, quick_quiet_ms=50, settle_ms=400, between_ms=20)
        run(tools, "screenshot")
        result, took = timed(tools, "left_click", {"coordinate": [683, 384]})
        self.assertGreaterEqual(took, 0.4)
        self.assertIn("No visible change", text(result))
        self.assertEqual([c[0] for c in hands.calls], ["capture", "click", "capture"])   # the old capture, after the old wait
        self.assertEqual([c["ok"] for c in checks_of(events, "effect")], [False])

    def test_a_screen_that_never_goes_still_waits_the_whole_settle_time(self) -> None:
        hands, tools, _events, _turn = make(quick_settle=True, quick_quiet_ms=80, settle_ms=400, between_ms=20)
        run(tools, "screenshot")
        ticks = [0]

        def video(h) -> None:
            ticks[0] += 1
            shade = 40 + (ticks[0] * 37) % 200
            ImageDraw.Draw(h.image).rectangle((200, 200, 700, 500), fill=(shade, shade, shade))

        hands.effect = lambda h: setattr(h, "on_read", video)
        result, took = timed(tools, "left_click", {"coordinate": [1200, 700]})
        self.assertGreaterEqual(took, 0.4)
        self.assertEqual([c[0] for c in hands.calls][-1], "capture")
        self.assertFalse(result["is_error"])

    def test_without_the_strict_checks_there_is_no_fingerprint_and_the_wait_is_the_old_one(self) -> None:
        hands, tools, _events, _turn = make(quick_settle=True, settle_ms=300, between_ms=20, checks=ac.CheckLimits(fresh=False, effect=False))
        hands.effect = small_dialog
        run(tools, "screenshot")
        _result, took = timed(tools, "left_click", {"coordinate": [683, 384]})
        self.assertGreaterEqual(took, 0.3)
        self.assertEqual([c[0] for c in hands.calls], ["capture", "click", "capture"])

    def test_a_failed_read_falls_back_to_the_old_wait(self) -> None:
        hands, tools, _events, _turn = make(quick_settle=True, settle_ms=300, between_ms=20)
        run(tools, "screenshot")

        def breaks(h) -> None:
            small_dialog(h)
            h.grab = lambda region=None: (_ for _ in ()).throw(OSError("grab failed"))

        hands.effect = breaks
        _result, took = timed(tools, "left_click", {"coordinate": [683, 384]})
        self.assertGreaterEqual(took, 0.3)
        self.assertEqual([c[0] for c in hands.calls][-1], "capture")

    def test_a_stop_during_the_wait_stops_the_call(self) -> None:
        hands, tools, _events, _turn = make(quick_settle=True, quick_quiet_ms=2000, settle_ms=5000, between_ms=20)
        hands.effect = small_dialog
        run(tools, "screenshot")
        reads = [0]

        def stop_soon(_h) -> None:
            reads[0] += 1
            if reads[0] == 3:
                tools.stop()

        hands.effect = lambda h: (small_dialog(h), setattr(h, "on_read", stop_soon))
        result, took = timed(tools, "left_click", {"coordinate": [683, 384]})
        self.assertTrue(result["is_error"])
        self.assertEqual(text(result), STOPPED)
        self.assertLess(took, 2.0)

    def test_the_emergency_stop_latch_during_the_wait_stops_the_call(self) -> None:
        hands, tools, _events, _turn = make(quick_settle=True, quick_quiet_ms=2000, settle_ms=5000, between_ms=20)
        run(tools, "screenshot")

        def latched(_h) -> None:
            raise HandsStopped("Stopped.")   # what every reading of the real hands does once the latch is set

        hands.effect = lambda h: (small_dialog(h), setattr(h, "on_read", latched))
        result, took = timed(tools, "left_click", {"coordinate": [683, 384]})
        self.assertEqual(text(result), STOPPED)
        self.assertLess(took, 2.0)

    def test_the_user_taking_the_mouse_still_halts_everything(self) -> None:
        hands, tools, _events, turn = make(quick_settle=True, changed_part=True)
        hands.effect = small_dialog
        run(tools, "screenshot")
        hands.user_moved = lambda: True
        result = run(tools, "left_click", {"coordinate": [683, 384]})
        self.assertEqual(text(result), TOOK_MOUSE)
        self.assertNotIn("click", [c[0] for c in hands.calls])
        turn.seq += 1
        hands.user_moved = lambda: False
        self.assertEqual(text(run(tools, "left_click", {"coordinate": [683, 384]})), TOOK_MOUSE)   # until they speak

    def test_the_checks_before_an_action_refuse_as_before(self) -> None:
        hands, tools, events, turn = make(quick_settle=True, changed_part=True)
        run(tools, "screenshot")
        hands.password = True
        refused = run(tools, "type", {"text": "secret words"})
        self.assertIn(PASSWORD_BOX, text(refused))
        self.assertNotIn("type", [c[0] for c in hands.calls])
        hands.password = False
        turn.seq += 1
        dialog(hands.image)                              # the screen changed since the brain looked
        stale = run(tools, "left_click", {"coordinate": [683, 384]})
        self.assertTrue(stale["is_error"])
        self.assertIn("NOT DONE", text(stale))
        self.assertNotIn("click", [c[0] for c in hands.calls])
        self.assertEqual([c["ok"] for c in checks_of(events, "fresh")], [False])
        self.assertEqual([p.size for p in pictures(stale)], [(1366, 768)])   # a refusal always comes with the whole picture

    def test_the_fingerprint_kept_for_the_next_check_is_the_pictures_own(self) -> None:
        hands, tools, events, turn = make(quick_settle=True, quick_quiet_ms=60, settle_ms=2000, between_ms=20)
        hands.effect, hands.effect_at = small_dialog, 0.03
        run(tools, "screenshot")
        run(tools, "left_click", {"coordinate": [683, 384]})
        self.assertEqual(tools._seen.image.tobytes(), ac.fingerprint(hands.image, (0, 0, 1920, 1080)).image.tobytes())  # noqa: SLF001
        hands.effect = None
        turn.seq += 1
        again = run(tools, "left_click", {"coordinate": [100, 100]})   # nothing changed since: the fresh check passes
        self.assertEqual([c["ok"] for c in checks_of(events, "fresh")], [True, True])
        self.assertIn("Clicked.", text(again))


class ChangedPartTests(unittest.TestCase):
    def test_after_an_action_only_the_changed_part_and_an_overview_go(self) -> None:
        hands, tools, _events, turn = make(changed_part=True)
        hands.effect = small_dialog
        whole = run(tools, "screenshot")
        self.assertEqual([p.size for p in pictures(whole)], [(1366, 768)])
        result = run(tools, "left_click", {"coordinate": [683, 384]})
        self.assertFalse(result["is_error"])
        part, overview = pictures(result)
        self.assertEqual(overview.size, (480, 270))
        said = text(result)
        self.assertIn("only one part of it changed", said)
        import re

        x0, y0, x1, y1 = (int(v) for v in re.search(r"from \((\d+), (\d+)\) to \((\d+), (\d+)\)", said).groups())
        self.assertEqual(part.size, (x1 - x0, y1 - y0))
        # The dialog (desktop 900-1100 x 500-600) is 640-783 x 355-427 in the 1366-wide picture: inside the part.
        self.assertTrue(x0 <= 640 and y0 <= 355 and x1 >= 783 and y1 >= 427)
        self.assertIn(f"({x0} + a, {y0} + b)", said)
        self.assertIn("1366 by 768", said)
        self.assertLess(sum(len(p["data"]) for p in result["content"] if p["type"] == "image"),
                        len(whole["content"][1]["data"]))
        # Positions are still pixels of the whole picture: the next click lands where the whole picture says.
        hands.effect = None
        turn.seq += 1
        run(tools, "left_click", {"coordinate": [683, 384]})
        self.assertEqual(hands.calls[-2], ("click", 960, 540))

    def test_the_looks_the_brain_asks_for_and_refusals_are_always_whole(self) -> None:
        hands, tools, _events, turn = make(changed_part=True)
        hands.effect = small_dialog
        run(tools, "screenshot")
        run(tools, "left_click", {"coordinate": [683, 384]})
        self.assertEqual([p.size for p in pictures(run(tools, "screenshot"))], [(1366, 768)])
        hands.effect = None
        turn.seq += 1
        dialog(hands.image)
        refused = run(tools, "left_click", {"coordinate": [683, 384]})
        self.assertTrue(refused["is_error"])
        self.assertEqual([p.size for p in pictures(refused)], [(1366, 768)])

    def test_no_change_a_big_change_and_the_first_picture_of_a_turn_are_whole(self) -> None:
        hands, tools, _events, turn = make(changed_part=True)
        run(tools, "screenshot")
        same = run(tools, "left_click", {"coordinate": [683, 384]})
        self.assertEqual([p.size for p in pictures(same)], [(1366, 768)])
        self.assertTrue(text(same).endswith("The screen now:"))
        turn.seq += 1
        hands.effect = lambda h: ImageDraw.Draw(h.image).rectangle((100, 100, 1700, 900), fill=(250, 250, 250))
        self.assertEqual([p.size for p in pictures(run(tools, "left_click", {"coordinate": [683, 384]}))], [(1366, 768)])
        # A new turn: nothing is kept from the last one, so the first picture after an action is whole.
        tools.turn_ended(aborted=False)
        self.assertIsNone(tools._sent)  # noqa: SLF001
        hands.effect = None
        run(tools, "screenshot")
        tools._sent = None  # noqa: SLF001 - as if the brain had no picture of this view yet
        hands.effect = small_dialog
        turn.seq += 1
        self.assertEqual(len(pictures(run(tools, "key", {"text": "Return"}))), 1)

    def test_after_a_few_parts_in_a_row_the_next_picture_is_whole(self) -> None:
        hands, tools, _events, turn = make(changed_part=True)
        run(tools, "screenshot")
        spots = iter(range(100, 1700, 150))

        def another(h) -> None:
            x = next(spots)
            ImageDraw.Draw(h.image).rectangle((x, 300, x + 60, 340), fill=(250, 250, 250), outline=(0, 0, 0))

        hands.effect = another
        counts = []
        for _ in range(frames.PART_MAX_IN_A_ROW + 2):
            turn.seq += 1
            counts.append(len(pictures(run(tools, "left_click", {"coordinate": [100, 700]}))))
        self.assertEqual(counts, [2] * frames.PART_MAX_IN_A_ROW + [1, 2])

    def test_the_grid_aim_always_gets_the_whole_picture(self) -> None:
        hands, tools, _events, _turn = make(aim="grid", changed_part=True)
        hands.effect = small_dialog
        run(tools, "screenshot")
        result = run(tools, "left_click", {"coordinate": [500, 500]})
        self.assertEqual([p.size for p in pictures(result)], [(1366, 768)])
        self.assertEqual([c[0] for c in hands.calls], ["capture", "click", "capture"])

    def test_a_pointing_model_brain_gets_no_pixel_arithmetic(self) -> None:
        shot = Shot(b"x", 1366, 768, region=(0, 0, 1920, 1080), part=(10, 20, 210, 220), overview=b"y")
        from jarvis_voice.screen import part_text

        self.assertNotIn("+ a", part_text(shot, "uitars"))
        self.assertIn("(10 + a, 20 + b)", part_text(shot, "claude"))
        self.assertIn("from (10, 20) to (210, 220)", part_text(shot, "uitars"))

    def test_both_settings_together(self) -> None:
        hands, tools, events, _turn = make(changed_part=True, quick_settle=True, quick_quiet_ms=60, settle_ms=3000, between_ms=20)
        hands.effect, hands.effect_at = small_dialog, 0.03
        run(tools, "screenshot")
        result, took = timed(tools, "left_click", {"coordinate": [683, 384]})
        self.assertLess(took, 1.5)
        self.assertEqual(len(pictures(result)), 2)
        self.assertEqual([c["ok"] for c in checks_of(events, "effect")], [True])
        self.assertIsInstance(Hands.grab(hands), Grab)

    def test_no_visible_change_and_the_no_progress_stop_come_with_the_whole_picture(self) -> None:
        # A few pixels change far from the click: enough for a part (pixels), too little for the effect check (cells).
        hands, tools, events, turn = make(changed_part=True)
        spots = iter(range(1500, 1900, 20))

        def tiny(h) -> None:
            x = next(spots)
            ImageDraw.Draw(h.image).rectangle((x, 900, x + 5, 905), fill=(255, 0, 0))

        hands.effect = tiny
        run(tools, "screenshot")
        self.assertIsNotNone(frames.changed_part(tools._sent, self._after(hands, tiny)))  # noqa: SLF001 - it would be a part
        results = []
        for _ in range(tools._checks.max_no_change):  # noqa: SLF001
            turn.seq += 1
            results.append(run(tools, "left_click", {"coordinate": [300, 300]}))
        for result in results:
            self.assertIn("No visible change", text(result))
            self.assertNotIn("two pictures", text(result))
            self.assertEqual([p.size for p in pictures(result)], [(1366, 768)])
        self.assertEqual([r["is_error"] for r in results], [False] * (len(results) - 1) + [True])
        self.assertIn("changed nothing on the screen", text(results[-1]))
        self.assertTrue(text(results[0]).endswith("The screen now:"))
        self.assertEqual([c["ok"] for c in checks_of(events, "effect")], [False] * len(results))
        self.assertEqual(tools._parts, 0)  # noqa: SLF001 - a whole picture went: the count of parts starts again
        # The whole picture is the very one the part was cut from (the same grab), red dot included.
        dot = pictures(results[0])[0].getpixel((round(1502 * 1366 / 1920), round(902 * 768 / 1080)))
        self.assertGreater(dot[0] - dot[2], 40)

    @staticmethod
    def _after(hands, effect):
        """The brain's picture of the desktop as it would be after `effect`, without touching the stand-in's own."""
        probe = SpeedHands()
        probe.image = hands.image.copy()
        effect_spots = ImageDraw.Draw(probe.image)
        effect_spots.rectangle((1500, 900, 1505, 905), fill=(255, 0, 0))
        return Hands.shot_of(probe, Hands.grab(probe), 1366, 85, keep=True).picture

    def test_hands_that_cannot_give_the_whole_picture_back_get_no_parts(self) -> None:
        hands, tools, _events, _turn = make(changed_part=True)
        hands.whole_of = None
        hands.effect = small_dialog
        run(tools, "screenshot")
        self.assertEqual(len(pictures(run(tools, "left_click", {"coordinate": [683, 384]}))), 1)

    def test_whole_of_is_the_picture_the_part_was_cut_from(self) -> None:
        hands = SpeedHands()
        first = Hands.shot_of(hands, Hands.grab(hands), 1366, 85, keep=True)
        small_dialog(hands)
        part = Hands.shot_of(hands, Hands.grab(hands), 1366, 85, since=first.picture, keep=True)
        self.assertIsNotNone(part.part)
        whole = Hands.whole_of(hands, part, 85)
        self.assertIsNone(whole.part)
        self.assertEqual(whole.overview, b"")
        self.assertEqual((whole.width, whole.height, whole.region, whole.hidden), (1366, 768, part.region, part.hidden))
        self.assertIs(whole.fp, part.fp)
        self.assertIs(whole.picture, part.picture)
        self.assertEqual(whole.data, hands.capture(1366, 85).data)
        self.assertIs(Hands.whole_of(hands, first, 85), first)   # already whole: unchanged


class RelayKeepsWhatAPartRestsOnTests(unittest.TestCase):
    """A Gemini brain gets only the newest pictures (gemini_relay.KEEP_IMAGES). With changed_part on, the whole
    picture a part refers to ("everything outside the rectangle is as in the last picture you got") must still go."""

    def test_the_screen_tools_own_results_through_the_relay(self) -> None:
        import json

        from jarvis_voice import gemini_relay as relay
        from jarvis_voice.screen import PREFIX

        hands, tools, _events, turn = make(changed_part=True)
        spots = iter(range(100, 1800, 150))

        def another(h) -> None:
            x = next(spots)
            ImageDraw.Draw(h.image).rectangle((x, 300, x + 60, 340), fill=(250, 250, 250), outline=(0, 0, 0))

        hands.effect = another
        messages: list[dict] = [{"role": "user", "content": "do it"}]
        shapes: list[int] = []

        def step(number: int, name: str, args: dict) -> None:
            turn.seq += 1
            result = run(tools, name, args)
            content = []
            for block in result["content"]:
                if block["type"] == "image":
                    content.append({"type": "image", "source": {"type": "base64", "media_type": block["mimeType"], "data": block["data"]}})
                else:
                    content.append(block)
            shapes.append(len(pictures(result)))
            messages.append({"role": "assistant", "content": [{"type": "tool_use", "id": f"t{number}", "name": PREFIX + name, "input": args}]})
            messages.append({"role": "user", "content": [{"type": "tool_result", "tool_use_id": f"t{number}", "content": content}]})

        step(0, "screenshot", {})
        for number in range(1, 9):
            step(number, "left_click", {"coordinate": [100, 700]})
            # After every step: every part since the last whole picture, and that whole picture, are in the request.
            sent = json.dumps(relay.build_contents(messages))
            last_whole = max(i for i, count in enumerate(shapes) if count == 1)
            for index in range(last_whole, len(shapes)):
                for block in messages[2 + 2 * index]["content"][0]["content"]:
                    if block["type"] == "image":
                        self.assertIn(block["source"]["data"], sent, f"step {number}: a picture of result {index} was dropped")
        self.assertEqual(shapes, [1, 2, 2, 2, 1, 2, 2, 2, 1])   # whole, three parts, whole, ...
        self.assertIn(relay.OLD_IMAGE, sent)                     # older pictures still give way


class WithADrawingUpTests(unittest.TestCase):
    """The speed settings together with free drawing (draw.py): the drawing still goes before the input, and the
    quick picture and the changed part still come. Stand-ins only; what the real overlay window does to a grab
    is for the hand tests."""

    def test_a_click_takes_the_drawing_down_first_and_the_quick_part_still_comes(self) -> None:
        from tests import test_draw

        hands = SpeedHands()
        drawer, tools, _fake, events = test_draw.build(fake=hands)
        tools._limits = ScreenLimits(max_dim=1366, settle_ms=3000, between_ms=20, hold_after_ms=0, draw=True,  # noqa: SLF001
                                     quick_settle=True, quick_quiet_ms=100, changed_part=True)
        tools.bind(Turn())

        def effect(h) -> None:
            events.append(("HANDS", {"call": h.calls[-1][0]}))
            h._due = (time.monotonic() + 0.05, small_dialog)

        hands.effect = effect
        run(tools, "screenshot")
        self.assertFalse(test_draw.run(drawer, test_draw.ARROW)["is_error"])
        del events[:]
        result, took = timed(tools, "left_click", {"coordinate": [683, 384]})
        self.assertFalse(result["is_error"], text(result))
        order = [("clear" if fields.get("phase") == "clear" else "show") if event == "draw" else fields["call"]
                 for event, fields in events if event in ("draw", "HANDS")]
        self.assertEqual(order, ["clear", "click"])
        self.assertLess(took, 1.5)                       # far under settle_ms (3 s)
        self.assertEqual(len(pictures(result)), 2)       # the changed part and its overview
        self.assertEqual([c["ok"] for c in checks_of(events, "effect")], [True])


class QuickSettleEarlyPictureTests(unittest.TestCase):
    """The known limit of quick_settle: something small changes at once, the real reaction comes later, so the
    picture is taken before it. The check before the next action is what catches it."""

    def scene(self):
        hands, tools, events, turn = make(quick_settle=True, quick_quiet_ms=100, settle_ms=1200, between_ms=20)
        run(tools, "screenshot")

        def highlight_then_dialog(h) -> None:
            ImageDraw.Draw(h.image).rectangle((960, 540, 1020, 570), fill=(200, 220, 255))   # at once
            h._due = (time.monotonic() + 1.0, small_dialog)                                   # the real reaction, 1 s later

        hands.effect = highlight_then_dialog
        result, took = timed(tools, "left_click", {"coordinate": [683, 384]})
        self.assertLess(took, 0.9)
        self.assertLess(pictures(result)[0].getpixel((770, 365))[0], 200)   # the dialog is not in the picture
        hands.effect = None
        time.sleep(max(0.0, 1.1 - took))
        turn.seq += 1
        return hands, tools, events

    def test_a_click_where_the_late_change_appeared_is_refused_with_a_new_picture(self) -> None:
        hands, tools, events = self.scene()
        clicks = len([c for c in hands.calls if c[0] == "click"])
        refused = run(tools, "left_click", {"coordinate": [700, 390]})
        self.assertTrue(refused["is_error"])
        self.assertIn("NOT DONE", text(refused))
        self.assertEqual(len([c for c in hands.calls if c[0] == "click"]), clicks)   # nothing was clicked
        self.assertEqual([c["ok"] for c in checks_of(events, "fresh")][-1], False)
        self.assertGreater(pictures(refused)[0].getpixel((770, 365))[0], 200)       # and the new picture shows the dialog

    def test_a_click_far_from_a_small_late_change_still_goes_as_it_does_without_the_setting(self) -> None:
        # Not a new hole: a small change away from the target does not stop an action with the setting off either
        # (a clock, a notification). What quick_settle changes is how often the brain has not seen it yet.
        hands, tools, _events = self.scene()
        done = run(tools, "left_click", {"coordinate": [100, 700]})
        self.assertFalse(done["is_error"])
        self.assertGreater(pictures(done)[0].getpixel((770, 365))[0], 200)   # the picture after that click shows the dialog


if __name__ == "__main__":
    unittest.main()
