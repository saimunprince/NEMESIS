"""Every screen for the screen hands: layout, corners, picture <-> desktop pixels, privacy.

No real mouse, keyboard or screen picture: the hands are a stand-in that records
what it was asked to do. The arrangements match tests/node/_monitors-fixtures.js.
"""

from __future__ import annotations

import asyncio
import io
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from jarvis_voice import desktop, hands as hands_mod  # noqa: E402
from jarvis_voice.config import ScreenLimits  # noqa: E402
from jarvis_voice.hands import Hands, Shot, UserTookMouse, absolute_input, to_desktop  # noqa: E402
from jarvis_voice.screen import ScreenTools  # noqa: E402

# (left, top, width, height, primary) in real pixels.
OWNER_PC = [(-1920, -48, 1920, 1080, False), (0, 0, 1920, 1080, True)]   # second screen on the LEFT, 48 px higher
SINGLE = [(0, 0, 1920, 1080, True)]
MIXED_DPI = [(0, 0, 2560, 1440, True), (2560, 0, 1920, 1080, False)]     # 150% panel + 100% monitor, real pixels
PORTRAIT_ABOVE = [(0, 0, 1920, 1080, True), (-1080, -1920, 1080, 1920, False)]
THREE_IN_ROW = [(-1920, 0, 1920, 1080, False), (0, 0, 2560, 1440, True), (2560, 200, 1280, 1024, False)]


class LayoutTests(unittest.TestCase):
    def test_main_screen_is_number_one_then_left_to_right(self) -> None:
        screens = desktop.order(THREE_IN_ROW)
        self.assertEqual([(s.number, s.left, s.primary) for s in screens], [(1, 0, True), (2, -1920, False), (3, 2560, False)])

    def test_bounds_cover_screens_left_of_and_above_the_main_one(self) -> None:
        self.assertEqual(desktop.bounds(desktop.order(OWNER_PC)), (-1920, -48, 3840, 1128))
        self.assertEqual(desktop.bounds(desktop.order(PORTRAIT_ABOVE)), (-1080, -1920, 3000, 3000))

    def test_describe_says_where_each_screen_stands(self) -> None:
        screens = desktop.order(OWNER_PC)
        self.assertEqual(desktop.describe(screens), "screen 1 (main, 1920x1080) and screen 2 (1920x1080, left of screen 1)")
        self.assertIn("screen 2 (1080x1920, above and left of screen 1)", desktop.describe(desktop.order(PORTRAIT_ABOVE)))
        self.assertEqual(desktop.describe(desktop.order(SINGLE)), "screen 1 (main, 1920x1080)")

    def test_covered_lists_the_screens_a_region_shows(self) -> None:
        screens = desktop.order(OWNER_PC)
        self.assertEqual([s.number for s in desktop.covered(screens, desktop.bounds(screens))], [1, 2])
        self.assertEqual([s.number for s in desktop.covered(screens, screens[1].region)], [2])


class CornerTests(unittest.TestCase):
    def test_owner_pc_corner_that_leads_onto_the_left_screen_is_not_a_stop(self) -> None:
        corners = set(desktop.stuck_corners(desktop.order(OWNER_PC)))
        # The main screen's top-left (0, 0) slides onto the left screen; its bottom-left does not (the left screen ends at y=1031).
        self.assertNotIn((0, 0), corners)
        self.assertNotIn((-1, 1031), corners)  # left screen's bottom-right leads onto the main screen
        self.assertEqual(corners, {(1919, 0), (1919, 1079), (0, 1079), (-1920, -48), (-1, -48), (-1920, 1031)})

    def test_single_screen_has_all_four_corners(self) -> None:
        self.assertEqual(set(desktop.stuck_corners(desktop.order(SINGLE))), {(0, 0), (1919, 0), (0, 1079), (1919, 1079)})

    def test_three_screens_and_portrait(self) -> None:
        three = set(desktop.stuck_corners(desktop.order(THREE_IN_ROW)))
        self.assertIn((-1920, 0), three)
        self.assertIn((3839, 200), three)
        self.assertNotIn((2560, 200), three)   # screen 3's top-left runs on into the main screen
        self.assertIn((2559, 0), three)        # above screen 3's top: nothing to the right, so the pointer stops
        portrait = set(desktop.stuck_corners(desktop.order(PORTRAIT_ABOVE)))
        self.assertIn((-1080, -1920), portrait)
        self.assertNotIn((0, 0), portrait)     # diagonally it touches the portrait screen's corner (-1, -1)
        self.assertIn((1919, 0), portrait)


class PixelTests(unittest.TestCase):
    def test_absolute_input_lands_on_the_same_pixel(self) -> None:
        for virtual in ((-1920, -48, 3840, 1128), (0, 0, 1920, 1080), (-1080, -1920, 3000, 3000), (0, 0, 4480, 1440)):
            left, top, width, height = virtual
            for x in (left, left + 1, left + width // 2, left + width - 1):
                for y in (top, top + height - 1):
                    dx, dy = absolute_input(x, y, virtual)
                    # Windows maps 0..65535 onto the virtual desktop.
                    self.assertEqual(left + dx * width // 65536, x)
                    self.assertEqual(top + dy * height // 65536, y)

    def test_picture_fraction_to_desktop_pixel(self) -> None:
        region = (-1920, -48, 3840, 1128)
        self.assertEqual(to_desktop(0.0, 0.0, region), (-1920, -48))
        self.assertEqual(to_desktop(1.0, 1.0, region), (1919, 1079))
        self.assertEqual(to_desktop(0.75, 0.5, region), (960, 516))


class PrivacyTests(unittest.TestCase):
    def test_private_titles_and_apps(self) -> None:
        self.assertTrue(desktop.is_private("New Tab - Google Chrome (Incognito)"))
        self.assertTrue(desktop.is_private("InPrivate - Microsoft Edge"))
        self.assertTrue(desktop.is_private("Vault", r"C:\Program Files\KeePassXC\KeePassXC.exe"))
        self.assertFalse(desktop.is_private("Inbox - Outlook", "OUTLOOK.EXE"))

    def test_blank_paints_only_the_part_inside_the_picture(self) -> None:
        image = Image.new("RGB", (100, 50), (255, 255, 255))
        hidden = desktop.blank(image, [(-1900, -40, -1850, 0), (5000, 0, 5100, 10)], (-1920, -48))
        self.assertEqual(hidden, 1)
        self.assertEqual(image.getpixel((25, 20)), (0, 0, 0))
        self.assertEqual(image.getpixel((80, 20)), (255, 255, 255))

    def test_rule_matches_the_app_and_the_computer_agent(self) -> None:
        root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        with open(os.path.join(root, "electron", "services", "awareness-timeline.js"), encoding="utf-8") as fh:
            js = fh.read()
        for app in desktop.PRIVATE_APPS:
            self.assertIn(f"'{app}'", js)
        self.assertIn("inprivate|incognito|private browsing|private window", js)
        with open(os.path.join(root, "jarvis-computer", "desktop_layout.py"), encoding="utf-8") as fh:
            py = fh.read()
        for app in desktop.PRIVATE_APPS:
            self.assertIn(f'"{app}"', py)


# ── ScreenTools over a stand-in for the hands ────────────────────────────────


class FakeHands:
    available = True

    def __init__(self, raw) -> None:
        self.raw = raw
        self.calls: list[tuple] = []
        self.hidden = 0

    async def run(self, fn, *args, **kwargs):
        return fn(*args, **kwargs)

    def resume(self) -> None: ...
    def forget_cursor(self) -> None: ...
    def cancel(self) -> None: ...
    def user_moved(self) -> bool:
        return False

    def screens(self):
        return desktop.order(self.raw)

    def capture(self, max_dim, quality=85, multiple=1, region=None):
        region = region or desktop.bounds(self.screens())
        width, height = hands_mod.fit_size(region[2], region[3], max_dim, multiple)
        buffer = io.BytesIO()
        Image.new("RGB", (width, height)).save(buffer, format="JPEG")
        self.calls.append(("capture", region))
        return Shot(buffer.getvalue(), width, height, region=region, hidden=self.hidden)

    def click(self, x, y, button="left", count=1, modifiers=None):
        self.calls.append(("click", x, y))

    def move(self, x, y):
        self.calls.append(("move", x, y))


def make(raw, aim="claude"):
    fake = FakeHands(raw)
    tools = ScreenTools(aim=aim, hands=fake, limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0), emit=lambda *a, **k: None)
    return fake, tools


def text(result) -> str:
    return result["content"][0]["text"]


class ScreenToolsTests(unittest.TestCase):
    def test_screenshot_shows_every_screen_and_says_so(self) -> None:
        fake, tools = make(OWNER_PC)
        result = asyncio.run(tools.call("screenshot", {}))
        self.assertFalse(result["is_error"])
        self.assertEqual(fake.calls[-1], ("capture", (-1920, -48, 3840, 1128)))
        self.assertIn("All 2 screens right now, 1366 by 401 pixels", text(result))
        self.assertIn("screen 2 (1920x1080, left of screen 1)", text(result))

    def test_one_screen_pc_keeps_the_old_words(self) -> None:
        _fake, tools = make(SINGLE)
        self.assertEqual(text(asyncio.run(tools.call("screenshot", {}))), "The screen right now, 1366 by 768 pixels.")

    def test_click_on_the_left_screen_lands_there(self) -> None:
        fake, tools = make(OWNER_PC)
        asyncio.run(tools.call("screenshot", {}))
        # 1366x401 picture of a 3840x1128 desktop: pixel (100, 200) is on the left screen.
        result = asyncio.run(tools.call("left_click", {"coordinate": [100, 200], "target": "x"}))
        self.assertFalse(result["is_error"], text(result))
        click = next(c for c in fake.calls if c[0] == "click")
        self.assertEqual(click, ("click", -1920 + int((100.5 / 1366) * 3840), -48 + int((200.5 / 401) * 1128)))
        self.assertIsNotNone(desktop.screen_at(fake.screens(), click[1], click[2]))

    def test_click_in_the_black_gap_is_refused(self) -> None:
        fake, tools = make(OWNER_PC)
        asyncio.run(tools.call("screenshot", {}))
        # Top strip above the main screen (y < 0, x > 0) belongs to no screen.
        result = asyncio.run(tools.call("left_click", {"coordinate": [1000, 2], "target": "x"}))
        self.assertTrue(result["is_error"])
        self.assertIn("black area between screens", text(result))
        self.assertFalse(any(c[0] == "click" for c in fake.calls))

    def test_one_screen_by_number_then_positions_are_in_that_picture(self) -> None:
        fake, tools = make(OWNER_PC)
        result = asyncio.run(tools.call("screenshot", {"screen": 2}))
        self.assertIn("Only screen 2 (1920x1080, left of screen 1) right now, 1366 by 768 pixels", text(result))
        self.assertEqual(fake.calls[-1], ("capture", (-1920, -48, 1920, 1080)))
        asyncio.run(tools.call("left_click", {"coordinate": [0, 0], "target": "x"}))
        self.assertIn(("click", -1920, -48), fake.calls)
        # The picture after the click is of the same screen.
        self.assertEqual(fake.calls[-1], ("capture", (-1920, -48, 1920, 1080)))

    def test_unknown_screen_number_is_explained(self) -> None:
        _fake, tools = make(OWNER_PC)
        result = asyncio.run(tools.call("screenshot", {"screen": 3}))
        self.assertTrue(result["is_error"])
        self.assertIn("There is no screen 3", text(result))

    def test_screen_that_went_away_stops_the_click_then_falls_back_to_all(self) -> None:
        fake, tools = make(OWNER_PC)
        asyncio.run(tools.call("screenshot", {"screen": 2}))
        fake.raw = SINGLE
        result = asyncio.run(tools.call("left_click", {"coordinate": [10, 10], "target": "x"}))
        self.assertTrue(result["is_error"])
        self.assertIn("The screens changed", text(result))
        self.assertFalse(any(c[0] == "click" for c in fake.calls))
        tools.turn_ended(aborted=False)
        asyncio.run(tools.call("screenshot", {}))
        self.assertEqual(fake.calls[-1], ("capture", (0, 0, 1920, 1080)))

    def test_private_window_is_reported(self) -> None:
        fake, tools = make(OWNER_PC)
        fake.hidden = 1
        self.assertIn("1 private window (private browsing or a password manager) is blacked out", text(asyncio.run(tools.call("screenshot", {}))))

    def test_grid_positions_map_over_every_screen(self) -> None:
        fake, tools = make(MIXED_DPI, aim="grid")
        asyncio.run(tools.call("screenshot", {}))
        asyncio.run(tools.call("left_click", {"coordinate": [750, 500], "target": "x"}))
        self.assertIn(("click", int(0.75 * 4480), int(0.5 * 1440)), fake.calls)


class CornerStopTests(unittest.TestCase):
    def hands(self, cursor):
        h = Hands.__new__(Hands)
        Hands.__init__(h)
        h.available = True
        h.screens = lambda: desktop.order(OWNER_PC)
        h.cursor = lambda: cursor[0]
        return h

    def test_pointer_thrown_into_a_stuck_corner_stops_mid_action(self) -> None:
        cursor = [(500, 500)]
        h = self.hands(cursor)
        h._left_at = (500, 500)
        h._pause(0.0)  # nothing yet
        cursor[0] = (1919, 1079)
        with self.assertRaises(UserTookMouse):
            h._pause(0.0)

    def test_the_corner_that_leads_onto_another_screen_does_not_stop(self) -> None:
        cursor = [(0, 0)]
        h = self.hands(cursor)
        h._left_at = (500, 500)
        self.assertFalse(h.thrown_to_corner())

    def test_the_hands_own_move_into_a_corner_does_not_stop(self) -> None:
        cursor = [(-1920, -48)]
        h = self.hands(cursor)
        h._left_at = (-1920, -48)
        self.assertFalse(h.thrown_to_corner())


if __name__ == "__main__":
    unittest.main()
