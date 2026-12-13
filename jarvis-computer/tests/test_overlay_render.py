"""The glow / HUD process (overlay_hud.py): text fitting, colours, the HUD card's
states, the glow, the cursor light and the app's commands, with stand-ins.

No real window, no real screen, no keyboard hook: the layered windows are
recorders (they keep the last picture given to them), Esc is a recorder, and
user32 is a recorder where the main loop needs it.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import io
import json
import os
import sys
import tempfile
import threading
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import desktop_layout as dl  # noqa: E402

SMALL = [(0, 0, 800, 600, True)]
LEFT_AND_MAIN = [(-800, -40, 800, 600, False), (0, 0, 800, 600, True)]
WINDOWS_ONLY = unittest.skipUnless(os.name == "nt", "the overlay is Windows only (layered windows, Win32 structures at import)")


class RecWindow:
    """Stands where overlay_hud.LayeredWindow stands."""

    made = []

    def __init__(self, w, h, x, y, click_through, handler=None):
        self.w, self.h, self.x, self.y, self.click_through, self.handler = w, h, x, y, click_through, handler
        self.shown = False
        self.destroyed = False
        self.array = None
        self.flushed = []
        RecWindow.made.append(self)

    def set_array(self, arr):
        self.array = arr.copy()

    def show(self):
        self.shown = True

    def hide(self):
        self.shown = False

    def flush(self, alpha=255, x=None, y=None, h=None):
        self.flushed.append({"alpha": alpha, "x": x, "y": y, "h": h})

    def destroy(self):
        self.destroyed = True


class OverlayCase(unittest.TestCase):
    def setUp(self):
        import overlay_hud

        self.hud_mod = overlay_hud
        RecWindow.made = []
        for name, value in (("LayeredWindow", RecWindow), ("EscGuard", None)):
            patcher = mock.patch.object(overlay_hud, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.events = []

    def emit(self, event, **fields):
        self.events.append((event, fields))

    def of(self, name):
        return [f for e, f in self.events if e == name]

    def app(self, raw=SMALL):
        with mock.patch.object(dl, "read_screens", lambda: dl.order(raw)):
            app = self.hud_mod.OverlayApp()
        app.emit = self.emit
        app.hud.emit = self.emit
        app.pointer.emit = self.emit
        return app


@WINDOWS_ONLY
class TextAndColour(OverlayCase):
    def test_premultiplied_bgra(self):
        from PIL import Image

        img = Image.new("RGBA", (3, 1))
        img.putdata([(200, 100, 50, 128), (10, 20, 30, 255), (255, 255, 255, 0)])
        out = self.hud_mod.premul(img)
        self.assertEqual(out.shape, (1, 3, 4))
        self.assertEqual(out[0, 0].tolist(), [25, 50, 100, 128])      # B, G, R scaled by alpha
        self.assertEqual(out[0, 1].tolist(), [30, 20, 10, 255])
        self.assertEqual(out[0, 2].tolist(), [0, 0, 0, 0])            # fully clear carries no colour

    def test_hex_colours(self):
        self.assertEqual(self.hud_mod.hexrgb("#4FB3FF"), (0x4F, 0xB3, 0xFF))
        self.assertEqual(self.hud_mod.hexrgb("000000"), (0, 0, 0))

    def test_colour_wheel_is_cyclic_through_its_colours(self):
        lut = self.hud_mod.make_lut(["#FF0000", "#00FF00"])
        self.assertEqual(lut.shape, (256, 3))
        self.assertEqual(lut[0].tolist(), [255.0, 0.0, 0.0])
        self.assertEqual(lut[128].tolist(), [0.0, 255.0, 0.0])
        self.assertEqual(lut[64].tolist(), [127.5, 127.5, 0.0])       # half way
        self.assertLess(abs(lut[255][0] - 255), 3)                    # nearly back at the first colour
        for tone, colours in self.hud_mod.PALETTES.items():
            self.assertIn(tone, self.hud_mod.ACCENT)
            self.assertEqual(self.hud_mod.make_lut(colours)[0].tolist(), [float(v) for v in self.hud_mod.hexrgb(colours[0])])

    def test_ease_out_starts_fast_ends_at_one_and_never_leaves_0_to_1(self):
        ease = self.hud_mod.ease_out
        self.assertEqual((ease(0), ease(1), ease(-3), ease(7)), (0, 1, 0, 1))
        self.assertGreater(ease(0.5), 0.5)
        values = [ease(i / 20) for i in range(21)]
        self.assertEqual(values, sorted(values))

    def test_elapsed_time_text(self):
        mmss = self.hud_mod.mmss
        self.assertEqual([mmss(0), mmss(999), mmss(1000), mmss(59999), mmss(61000), mmss(600000), mmss(3600000)],
                         ["0:00", "0:00", "0:01", "0:59", "1:01", "10:00", "60:00"])
        self.assertEqual(mmss(-5000), "0:00")                         # a clock that went backwards

    def test_ellipsize_fits_the_width(self):
        fnt = self.hud_mod.font("reg", 13)
        short = "Open Notepad"
        self.assertEqual(self.hud_mod.ellipsize(short, fnt, 1000), short)
        self.assertEqual(self.hud_mod.ellipsize("  Open \n  Notepad ", fnt, 1000), short)      # one line, single spaces
        long = "Open the Start menu and search for Notepad then press Enter " * 4
        for width in (60, 120, 300):
            cut = self.hud_mod.ellipsize(long, fnt, width)
            self.assertTrue(cut.endswith("…"))
            self.assertLessEqual(fnt.getlength(cut), width)
            self.assertTrue(long.startswith(cut[:-1]))
        self.assertEqual(self.hud_mod.ellipsize(None, fnt, 100), "")
        self.assertEqual(self.hud_mod.ellipsize("abcdefgh", fnt, 1), "…")

    def test_wrap_to_two_lines(self):
        fnt = self.hud_mod.font("reg", 13)
        self.assertEqual(self.hud_mod.wrap2("short text", fnt, 500), ["short text"])
        lines = self.hud_mod.wrap2("one two three four five six seven eight nine ten eleven twelve", fnt, 120)
        self.assertEqual(len(lines), 2)
        self.assertTrue(lines[0].startswith("one two"))
        self.assertTrue(lines[1].endswith("…"))
        self.assertTrue(all(fnt.getlength(line) <= 120 for line in lines))

    def test_wrap_lines_keeps_every_word_until_the_line_limit(self):
        fnt = self.hud_mod.font("reg", 13)
        wrap = self.hud_mod.wrap_lines
        text = "one two three four five six seven eight nine ten eleven twelve"
        lines = wrap(text, fnt, 120, 10)
        self.assertEqual(" ".join(lines), text)                       # nothing lost when there is room
        self.assertGreater(len(lines), 1)
        self.assertTrue(all(fnt.getlength(line) <= 120 for line in lines))
        two = wrap(text, fnt, 120, 2)
        self.assertEqual(len(two), 2)
        self.assertEqual(two[0], lines[0])
        self.assertTrue(two[1].endswith("…"))
        self.assertLessEqual(fnt.getlength(two[1]), 120)
        self.assertEqual(wrap("", fnt, 120, 3), [""])
        self.assertEqual(wrap(None, fnt, 120, 3), [""])
        # One word wider than the line is cut, and the words after it still follow.
        got = wrap("Supercalifragilisticexpialidocious_and_more_and_more ok", fnt, 80, 3)
        self.assertTrue(got[0].endswith("…"))
        self.assertEqual(got[1], "ok")

    def test_font_falls_back_when_the_windows_fonts_are_not_there(self):
        saved = dict(self.hud_mod._FONT_CACHE)
        self.addCleanup(lambda: (self.hud_mod._FONT_CACHE.clear(), self.hud_mod._FONT_CACHE.update(saved)))
        self.hud_mod._FONT_CACHE.clear()
        with mock.patch.dict(os.environ, {"WINDIR": os.path.join(tempfile.gettempdir(), "no-such-windows-dir")}):
            fnt = self.hud_mod.font("sb", 12)
            self.assertGreater(fnt.getlength("Jarvis"), 0)
            self.assertIs(self.hud_mod.font("sb", 12), fnt)           # asked once, kept

    def test_masks_are_clear_in_the_corners_and_solid_inside(self):
        m = self.hud_mod.rr_mask(60, 40, 12)
        self.assertEqual(m.size, (60, 40))
        self.assertLess(m.getpixel((0, 0)), 40)
        self.assertEqual(m.getpixel((30, 20)), 255)
        c = self.hud_mod.circle_mask(30)
        self.assertEqual(c.size, (30, 30))
        self.assertLess(c.getpixel((0, 0)), 10)
        self.assertEqual(c.getpixel((15, 15)), 255)

    def test_the_computer_icon_has_its_screen_inside_the_picture(self):
        icon, inner = self.hud_mod.monitor_icon(34, (79, 179, 255))
        self.assertEqual((icon.size, icon.mode), ((34, 34), "RGBA"))
        x0, y0, x1, y1 = inner
        self.assertTrue(0 < x0 < x1 < 34 and 0 < y0 < y1 < 34)
        self.assertEqual(icon.getpixel((0, 0))[3], 0)                 # nothing in the corner
        self.assertGreater(icon.getpixel(((x0 + x1) // 2, (y0 + y1) // 2))[3], 200)   # the dark screen

    def test_alpha_scaled_only_changes_the_alpha(self):
        from PIL import Image

        img = Image.new("RGBA", (2, 2), (10, 20, 30, 200))
        half = self.hud_mod.alpha_scaled(img, 0.5)
        self.assertEqual(half.getpixel((0, 0)), (10, 20, 30, 100))
        self.assertEqual(img.getpixel((0, 0)), (10, 20, 30, 200))     # the original is untouched

    def test_colour_ring_picture(self):
        amap = self.hud_mod.angle_map(40, 20, 20, 10)
        self.assertEqual(amap.shape, (20, 40))
        ring = self.hud_mod.colorize(amap, self.hud_mod.make_lut(["#FF0000", "#0000FF"]), 0)
        self.assertEqual((ring.size, ring.mode), ((40, 20), "RGBA"))
        self.assertEqual(ring.getpixel((0, 0))[3], 255)
        # Turning the wheel changes the colours.
        self.assertNotEqual(ring.tobytes(), self.hud_mod.colorize(amap, self.hud_mod.make_lut(["#FF0000", "#0000FF"]), 100).tobytes())


@WINDOWS_ONLY
class PointerInput(OverlayCase):
    def test_bad_pointer_messages_never_crash_and_show_nothing(self):
        clean = self.hud_mod.clean_pointer
        for raw in (None, "x", 5, [], {}, {"steps": None}, {"steps": "abc"}, {"steps": []}, {"steps": [None, 5, {}]},
                    {"steps": [{"x": 1}]}, {"steps": [{"x": None, "y": 2}]}, {"steps": [{"x": 0, "y": 200001}]}):
            self.assertIsNone(clean(raw), repr(raw))

    def test_steps_are_limited_and_labels_cut(self):
        clean = self.hud_mod.clean_pointer
        got = clean({"steps": [{"x": i, "y": i, "label": "L" * 500} for i in range(30)], "index": 3})
        self.assertEqual(len(got["steps"]), self.hud_mod.POINTER_MAX_STEPS)
        self.assertEqual(len(got["steps"][0]["label"]), self.hud_mod.POINTER_LABEL_CHARS)
        self.assertEqual(got["index"], 3)

    def test_index_is_kept_inside_the_steps(self):
        clean = self.hud_mod.clean_pointer
        steps = [{"x": 1, "y": 2}, {"x": 3, "y": 4}]
        self.assertEqual(clean({"steps": steps, "index": -4})["index"], 0)
        self.assertEqual(clean({"steps": steps, "index": 99})["index"], 1)
        self.assertEqual(clean({"steps": steps, "index": "one"})["index"], 0)
        self.assertEqual(clean({"steps": steps, "index": [1]})["index"], 0)
        self.assertEqual(clean({"steps": steps})["index"], 0)
        self.assertEqual(clean({"steps": steps, "index": "1"})["index"], 1)
        self.assertEqual(clean({"steps": [{"x": "7", "y": 8.9}]})["steps"], [{"x": 7, "y": 8, "label": ""}])

    def test_card_on_a_screen_too_small_for_it_is_pushed_inside(self):
        x, y, dx, dy = self.hud_mod.place_card(150, 100, (0, 0, 320, 200), 300, 150, 46, 10)
        self.assertEqual((dx, dy), (1, 1))
        self.assertEqual((x, y), (10, 40))                            # as far right / down as fits inside the margins

    def test_card_flips_to_each_side_that_has_room(self):
        place = self.hud_mod.place_card
        screen = (0, 0, 1920, 1080)
        self.assertEqual(place(1800, 100, screen, 300, 150, 46, 10)[2:], (-1, 1))     # no room on the right
        self.assertEqual(place(100, 1000, screen, 300, 150, 46, 10)[2:], (1, -1))     # no room below
        self.assertEqual(place(1800, 1000, screen, 300, 150, 46, 10)[2:], (-1, -1))

    def test_hit_test_of_the_cards_buttons(self):
        app = self.app()
        app._apply({"cmd": "pointer", "pointer": {"steps": [{"x": 300, "y": 300, "label": "A"}, {"x": 320, "y": 320, "label": "B"}], "index": 0}}, 1.0)
        l, t, r, b = app.pointer.buttons["next"]
        self.assertEqual(app.pointer.hit(l, t), "next")
        self.assertEqual(app.pointer.hit(r - 1, b - 1), "next")
        self.assertIsNone(app.pointer.hit(r, t))                      # right edge is outside
        self.assertIsNone(app.pointer.hit(l, b))
        dl_, dt, dr, db = app.pointer.buttons["done"]
        self.assertLess(dr, l)                                        # Done sits left of Next, not under it
        self.assertEqual(app.pointer.hit(dl_ + 1, dt + 1), "done")
        # A click on Next is reported; other window messages are left to Windows.
        lp = ((t + 1) << 16) | (l + 1)
        app.pointer._on_card(self.hud_mod.WM_LBUTTONUP, 0, lp)
        self.assertEqual(self.events[-1], ("pointer", {"action": "next"}))
        self.assertIsNone(app.pointer._on_card(0x0200, 0, lp))        # WM_MOUSEMOVE

    def test_the_ring_breathes_and_a_cleared_pointer_draws_nothing(self):
        app = self.app()
        app.pointer.frame(1.0)                                        # nothing shown: no error
        app._apply({"cmd": "pointer", "pointer": {"steps": [{"x": 300, "y": 300, "label": "A"}]}}, 1.0)
        marker = app.pointer.marker
        before = len(marker.flushed)
        app.pointer.frame(1.0)
        app.pointer.frame(1.35)                                       # a quarter of the 1.4 s breath later
        alphas = [f["alpha"] for f in marker.flushed[before:]]
        self.assertEqual(alphas[0], 202)                              # 150 + 105 * 0.5
        self.assertEqual(alphas[1], 255)
        app.pointer.destroy()
        self.assertTrue(marker.destroyed)
        self.assertIsNone(app.pointer.data)

    def test_a_point_on_no_screen_is_reported_as_gone(self):
        app = self.app()
        app._apply({"cmd": "pointer", "pointer": {"steps": [{"x": 5000, "y": 5000, "label": "A"}]}}, 1.0)
        self.assertIsNone(app.pointer.marker)
        self.assertEqual(self.events[-1], ("pointer", {"action": "gone"}))

    def test_single_step_card_has_no_step_count_and_only_done(self):
        app = self.app()
        app._apply({"cmd": "pointer", "pointer": {"steps": [{"x": 300, "y": 300, "label": ""}]}}, 1.0)
        self.assertEqual(set(app.pointer.buttons), {"done"})
        one = app.pointer.card.h
        app._apply({"cmd": "pointer", "pointer": {"steps": [{"x": 300, "y": 300, "label": "word " * 60}]}}, 2.0)
        self.assertGreater(app.pointer.card.h, one)                   # a long instruction makes the card taller
        self.assertEqual(app.pointer.card.w, int(300 * 1.0))


RUNNING = {"phase": "running", "id": "t1", "task": "Open Notepad and type hello", "source": "voice",
           "step": 3, "maxSteps": 50, "thought": "Click into the text area", "startedAt": 1000}


def history(n):
    return [{"step": i + 1, "thought": f"thought {i + 1}", "action": f'agent.click("thing {i + 1}", 1, "left")', "at": 1000 * (i + 1)} for i in range(n)]


@WINDOWS_ONLY
class HudCard(OverlayCase):
    def hud(self, sw=800, ox=0, oy=0):
        return self.hud_mod.Hud(sw, 1.0, self.emit, ox, oy)

    def test_idle_shows_nothing(self):
        hud = self.hud()
        hud.win.shown = True
        self.assertIsNone(hud.frame(1.0))
        self.assertFalse(hud.win.shown)
        self.assertEqual(self.events, [])

    def test_running_card_sits_at_the_top_centre_of_the_main_screen(self):
        hud = self.hud()
        hud.set_state(dict(RUNNING), 1.0)
        img = hud.frame(2.0)
        self.assertEqual(img.width, hud.WW)
        self.assertTrue(hud.win.shown)
        layout = self.of("layout")
        self.assertEqual(len(layout), 1)
        x, y, w, h = layout[0]["pill"]
        self.assertEqual((w, h), (500, 84))
        self.assertEqual(x + w / 2, 400)                              # centred on an 800 px screen
        self.assertTrue(0 <= y < 40)
        self.assertIsNone(layout[0]["panel"])                         # details are closed
        self.assertEqual(hud.layout["meta_base"], "Step 3 of 50")
        self.assertEqual(hud.tone, "live")
        # The picture has something in it where the card is.
        self.assertGreater(img.getpixel((hud.px + 250, hud.py + 40))[3], 200)
        self.assertEqual(img.getpixel((0, 0))[3], 0)

    def test_card_follows_a_main_screen_that_is_not_at_zero(self):
        hud = self.hud(sw=800, ox=-800, oy=-40)
        hud.set_state(dict(RUNNING), 1.0)
        hud.frame(5.0)
        x, y, w, h = self.of("layout")[0]["pill"]
        self.assertEqual(x + w / 2, -400)
        self.assertTrue(-40 <= y < 0)
        last = hud.win.flushed[-1]
        self.assertEqual((last["x"], last["y"]), (-800 + (800 - hud.WW) // 2, -40))

    def test_the_static_part_is_drawn_once_per_change(self):
        hud = self.hud()
        hud.set_state(dict(RUNNING), 1.0)
        for now in (1.1, 1.2, 1.3):
            hud.frame(now)
        self.assertEqual(len(self.of("layout")), 1)
        hud.set_state(dict(RUNNING, step=4), 1.4)
        hud.frame(1.5)
        self.assertEqual(len(self.of("layout")), 2)
        self.assertEqual(hud.layout["meta_base"], "Step 4 of 50")
        hud.set_expanded(False)                                       # no change: no redraw
        hud.set_esc_stop(False)
        hud.frame(1.6)
        self.assertEqual(len(self.of("layout")), 2)

    def test_step_text_for_each_phase(self):
        hud = self.hud()
        cases = [
            ({"phase": "running", "step": 2}, "Step 2"),
            ({"phase": "running"}, "Step 0"),
            ({"phase": "starting", "maxSteps": 50}, "Up to 50 steps"),
            ({"phase": "starting"}, ""),
            ({"phase": "stopping", "step": 7, "maxSteps": 9}, "Step 7 of 9"),
            ({"phase": "done", "status": "done", "steps": 1}, "1 step"),
            ({"phase": "done", "status": "done", "steps": 3}, "3 steps"),
            ({"phase": "done", "status": "done", "steps": 0}, "0 steps"),
            ({"phase": "done", "status": "done", "step": 5}, "5 steps"),          # no total: the last step number
        ]
        for i, (state, meta) in enumerate(cases):
            hud.set_state(state, float(i))
            hud.frame(float(i) + 0.5)
            self.assertEqual(hud.layout["meta_base"], meta, state)

    def test_how_a_task_ended_picks_the_colour(self):
        hud = self.hud()
        expected = {"done": "ok", "failed": "bad", "error": "bad", "stopped": "warn", "interrupted": "warn", "max_steps": "warn", "something-new": "warn", None: "warn"}
        for status, tone in expected.items():
            hud.set_state({"phase": "done", "status": status, "summary": "Task ended.", "finishedAt": 5000, "startedAt": 1000}, 1.0)
            hud.frame(2.0)
            self.assertEqual(hud.tone, tone, status)
        hud.set_state(dict(RUNNING), 3.0)
        hud.frame(3.1)
        self.assertEqual(hud.tone, "live")

    def test_a_long_summary_makes_the_card_two_lines_tall(self):
        hud = self.hud()
        hud.set_state({"phase": "done", "status": "done", "summary": "Done."}, 1.0)
        hud.frame(2.0)
        self.assertEqual(self.of("layout")[-1]["pill"][3], 84)
        hud.set_state({"phase": "done", "status": "done", "summary": "Task completed in 3 steps. " * 8}, 3.0)
        hud.frame(4.0)
        self.assertEqual(self.of("layout")[-1]["pill"][3], 98)

    def test_details_open_under_the_card_and_show_at_most_eight_steps(self):
        hud = self.hud()
        hud.set_state(dict(RUNNING, history=history(2)), 1.0)
        closed = hud.frame(2.0)
        hud.set_expanded(True)
        img = hud.frame(2.1)
        layout = self.of("layout")[-1]
        px, py, pw, ph = layout["pill"]
        x, y, w, h = layout["panel"]
        self.assertEqual((x, w), (px, pw))
        self.assertGreater(y, py + ph)                                # under the card, with a gap
        self.assertGreater(img.height, closed.height)
        two_rows = h
        hud.set_state(dict(RUNNING, history=history(8)), 3.0)
        hud.frame(3.1)
        eight_rows = self.of("layout")[-1]["panel"][3]
        hud.set_state(dict(RUNNING, history=history(25)), 4.0)
        img = hud.frame(4.1)
        self.assertEqual(self.of("layout")[-1]["panel"][3], eight_rows)       # 25 steps take the room of 8
        self.assertEqual(eight_rows - two_rows, 6 * 36)
        self.assertLessEqual(img.height, hud.WH)
        self.assertIsNotNone(hud.layout["live_dot"])                  # the newest step is marked as "now"
        # No steps yet: the panel still opens, with its waiting line.
        hud.set_state(dict(RUNNING, history=[]), 5.0)
        hud.frame(5.1)
        self.assertLess(self.of("layout")[-1]["panel"][3], two_rows)
        self.assertIsNone(hud.layout["live_dot"])

    def test_a_finished_task_has_no_now_marker(self):
        hud = self.hud()
        hud.set_expanded(True)
        hud.set_state({"phase": "done", "status": "done", "summary": "ok", "steps": 3, "history": history(3), "task": "x", "startedAt": 0, "finishedAt": 9000}, 1.0)
        hud.frame(2.0)
        self.assertIsNone(hud.layout["live_dot"])

    def test_details_open_on_hover_and_close_a_moment_after_the_pointer_leaves(self):
        hud = self.hud()
        hud.set_pointer(400, 40, 0.5)                                 # idle: nothing to open
        self.assertFalse(hud.expanded)
        hud.set_state(dict(RUNNING, history=history(3)), 1.0)
        hud.set_pointer(400, 40, 1.0)                                 # not drawn yet: nothing to hit
        self.assertFalse(hud.expanded)
        hud.frame(1.1)
        x, y, w, h = self.of("layout")[-1]["pill"]
        hud.set_pointer(x + w // 2, y + h // 2, 1.2)
        self.assertTrue(hud.expanded)
        hud.frame(1.3)
        px, py, pw, ph = self.of("layout")[-1]["panel"]
        hud.set_pointer(px + 10, py + ph - 5, 2.0)                    # down into the open details: stays open
        self.assertTrue(hud.expanded)
        hud.set_pointer(5, 500, 3.0)                                  # away
        self.assertTrue(hud.expanded)
        hud.set_pointer(5, 500, 3.5)                                  # 0.5 s away: still inside the grace time
        self.assertTrue(hud.expanded)
        hud.set_pointer(x + 5, y + 5, 3.55)                           # came back in time
        hud.set_pointer(5, 500, 4.0)
        hud.set_pointer(5, 500, 4.5)
        self.assertTrue(hud.expanded)
        hud.set_pointer(5, 500, 4.7)                                  # 0.7 s away
        self.assertFalse(hud.expanded)

    def test_the_stop_hint_names_esc_alone_only_when_the_hook_is_on(self):
        hud = self.hud()
        hud.set_state(dict(RUNNING), 1.0)
        hud.frame(2.0)
        three_keys = hud.layout["hint"].tobytes()
        hud.set_esc_stop(True)
        hud.frame(2.1)
        one_key = hud.layout["hint"].tobytes()
        self.assertNotEqual(three_keys, one_key)
        hud.set_esc_stop(False)
        hud.frame(2.2)
        self.assertEqual(hud.layout["hint"].tobytes(), three_keys)

    def test_card_fades_in_and_slides_down_then_fades_out_when_leaving(self):
        hud = self.hud()
        hud.set_state(dict(RUNNING), 10.0)
        hud.frame(10.0)
        first = hud.win.flushed[-1]
        self.assertEqual(first["alpha"], 0)
        self.assertEqual(first["y"], -28)                             # starts above its place
        hud.frame(10.1)
        mid = hud.win.flushed[-1]
        self.assertTrue(0 < mid["alpha"] < 255)
        self.assertTrue(-28 < mid["y"] < 0)
        hud.frame(11.0)
        self.assertEqual((hud.win.flushed[-1]["alpha"], hud.win.flushed[-1]["y"]), (255, 0))
        hud.set_state({"phase": "done", "status": "done", "summary": "ok", "leaving": True}, 20.0)
        hud.frame(20.1)
        self.assertTrue(0 < hud.win.flushed[-1]["alpha"] < 255)
        hud.frame(20.4)
        self.assertEqual(hud.win.flushed[-1]["alpha"], 0)
        # A second "leaving" message does not restart the fade.
        hud.set_state({"phase": "done", "status": "done", "summary": "ok", "leaving": True}, 20.5)
        hud.frame(20.6)
        self.assertEqual(hud.win.flushed[-1]["alpha"], 0)

    def test_hide_goes_back_to_idle_with_details_closed(self):
        hud = self.hud()
        hud.set_state(dict(RUNNING), 1.0)
        hud.set_expanded(True)
        hud.frame(2.0)
        hud.hide()
        self.assertFalse(hud.win.shown)
        self.assertFalse(hud.expanded)
        self.assertEqual(hud.state, {"phase": "idle"})
        self.assertIsNone(hud.frame(3.0))
        # The next task fades in from the start again.
        hud.set_state(dict(RUNNING), 30.0)
        hud.frame(30.0)
        self.assertEqual(hud.win.flushed[-1]["alpha"], 0)

    def test_progress_bar_grows_with_the_step(self):
        hud = self.hud()

        def lit(step):
            hud.set_state(dict(RUNNING, step=step, maxSteps=10), 100.0)
            hud.frame(200.0)
            img = hud.frame(200.0)
            bx, by, bw, bh = hud.layout["bar"]
            row = by + bh // 2
            return sum(1 for x in range(bx, bx + bw) if img.getpixel((x, row))[3] > 200), bw

        one, width = lit(1)
        five, _ = lit(5)
        ten, _ = lit(10)
        over, _ = lit(40)
        self.assertLess(one, five)
        self.assertLess(five, ten)
        self.assertGreaterEqual(ten, width - 8)                       # full at the last step (rounded ends aside)
        self.assertEqual(over, ten)                                   # never past the end


@WINDOWS_ONLY
class GlowAndCursorLight(OverlayCase):
    def test_glow_is_on_the_edges_of_the_screen_and_not_in_the_middle(self):
        aura = self.hud_mod.Aura(800, 600, 1.0, 0, 0)
        self.assertEqual(aura.buf[300, 400, 3], 0)                    # the middle stays clear
        self.assertGreater(aura.buf[0, 400, 3], 100)
        self.assertGreater(aura.buf[599, 400, 3], 100)
        self.assertGreater(aura.buf[300, 0, 3], 100)
        self.assertGreater(aura.buf[300, 799, 3], 100)
        self.assertGreater(aura.buf[2, 400, 3], aura.buf[120, 400, 3])    # fades towards the inside
        self.assertTrue(aura.win.click_through)

    def test_glow_fades_in_and_out_and_hides_when_gone(self):
        aura = self.hud_mod.Aura(800, 600, 1.0, 0, 0)
        aura.frame(1.0)
        self.assertFalse(aura.win.shown)                              # nothing asked yet
        aura.fade_to(1.0, 10.0)
        aura.frame(10.3)
        self.assertTrue(aura.win.shown)
        self.assertTrue(0 < aura.alpha < 1)
        aura.fade_to(1.0, 10.4)                                       # the same target does not restart the fade
        aura.frame(11.0)
        self.assertEqual(aura.alpha, 1.0)
        self.assertGreater(aura.win.flushed[-1]["alpha"], 150)
        aura.fade_to(0.0, 20.0)
        aura.frame(20.5)
        self.assertTrue(0 < aura.alpha < 1)
        self.assertTrue(aura.win.shown)
        aura.frame(21.5)
        self.assertFalse(aura.win.shown)

    def test_glow_colour_moves_to_the_new_tone(self):
        aura = self.hud_mod.Aura(800, 600, 1.0, 0, 0)
        aura.fade_to(1.0, 0.0)
        aura.frame(2.0)
        blue = aura.win.array[0, 400, :3].astype(int).tolist()        # B, G, R
        self.assertGreater(blue[0], blue[2])                          # more blue than red while working
        aura.set_tone("bad", 10.0)
        aura.frame(10.3)                                              # half way through the 0.6 s mix
        aura.frame(11.0)
        red = aura.win.array[0, 400, :3].astype(int).tolist()
        self.assertGreater(red[2], red[0])                            # red after a failure
        self.assertEqual(aura.tone, "bad")
        before = aura.lut_to.copy()
        aura.set_tone("bad", 12.0)                                    # same tone again: nothing restarts
        self.assertEqual(aura.mix_t0, -1.0)
        self.assertTrue((aura.lut_to == before).all())
        aura.set_tone("no-such-tone", 13.0)                           # unknown: the working colours
        self.assertTrue((aura.lut_to == self.hud_mod.make_lut(self.hud_mod.PALETTES["live"])).all())

    def test_cursor_light_follows_the_pointer_only_while_the_agent_works(self):
        comet = self.hud_mod.Comet(1.0)
        self.assertTrue(comet.win.click_through)
        comet.frame(1.0, (400, 300), False, False)
        self.assertFalse(comet.win.shown)
        comet.frame(2.0, (400, 300), True, True)
        self.assertTrue(comet.win.shown)
        last = comet.win.flushed[-1]
        self.assertEqual((last["x"], last["y"]), (400 - 85, 300 - 85))        # centred on the pointer
        comet.frame(3.0, (400, 300), False, False)
        self.assertFalse(comet.win.shown)

    def test_a_jump_of_the_pointer_makes_a_ripple_that_ends(self):
        comet = self.hud_mod.Comet(1.0)
        comet.frame(1.0, (100, 100), True, True)
        calm = comet.win.array.tobytes()
        comet.frame(1.1, (130, 100), True, True)                      # a small move: no ripple
        self.assertEqual(comet.win.array.tobytes(), calm)
        comet.frame(1.2, (600, 400), True, True)                      # the agent clicked far away
        self.assertNotEqual(comet.win.array.tobytes(), calm)
        comet.frame(1.5, (600, 400), True, True)
        self.assertNotEqual(comet.win.array.tobytes(), calm)
        comet.frame(1.9, (600, 400), True, True)                      # 0.7 s later it is over
        self.assertEqual(comet.win.array.tobytes(), calm)

    def test_no_ripple_outside_the_running_phase_or_right_after_the_light_comes_on(self):
        comet = self.hud_mod.Comet(1.0)
        comet.frame(1.0, (100, 100), True, False)
        calm = comet.win.array.tobytes()
        comet.frame(1.1, (700, 500), True, False)                     # starting / stopping: jumps are not clicks
        self.assertEqual(comet.win.array.tobytes(), calm)
        comet.frame(2.0, (0, 0), False, False)
        comet.frame(3.0, (700, 500), True, True)                      # first frame after being off: no "previous place"
        self.assertEqual(comet.win.array.tobytes(), calm)


class FakeEsc:
    def __init__(self, on_escape, hook_ok=True):
        self.on_escape = on_escape
        self.hook_ok = hook_ok
        self._armed = False
        self.calls = []

    @property
    def armed(self):
        return self._armed

    def arm(self):
        self.calls.append("arm")
        self._armed = self.hook_ok
        return self.hook_ok

    def disarm(self):
        self.calls.append("disarm")
        self._armed = False


@WINDOWS_ONLY
class AppCommands(OverlayCase):
    def app_with_esc(self, hook_ok=True):
        app = self.app()
        app.esc = FakeEsc(lambda: app.q.put({"cmd": "esc_key"}), hook_ok)
        return app

    def test_users_esc_stops_a_running_task_and_only_a_running_one(self):
        app = self.app()
        app._apply({"cmd": "esc_key"}, 0.5)                           # idle
        self.assertEqual(self.of("stop"), [])
        for phase in ("starting", "running"):
            app._apply({"cmd": "state", "state": {"phase": phase, "id": "t7"}}, 1.0)
            app._apply({"cmd": "esc_key"}, 1.1)
        self.assertEqual(self.of("stop"), [{"id": "t7", "via": "esc"}] * 2)
        for phase in ("stopping", "done"):
            app._apply({"cmd": "state", "state": {"phase": phase, "id": "t7", "status": "done"}}, 2.0)
            app._apply({"cmd": "esc_key"}, 2.1)
        self.assertEqual(len(self.of("stop")), 2)                     # not sent again while it is already stopping

    def test_esc_hook_is_on_only_while_the_agent_has_the_screen(self):
        app = self.app_with_esc()
        app._apply({"cmd": "state", "state": {"phase": "running", "id": "t1"}}, 1.0)
        self.assertTrue(app.esc.armed)
        self.assertTrue(app.hud.esc_stop)                             # the hint may promise plain Esc
        app._apply({"cmd": "state", "state": {"phase": "done", "id": "t1", "status": "done"}}, 2.0)
        self.assertFalse(app.esc.armed)
        app._apply({"cmd": "state", "state": {"phase": "stopping", "id": "t1"}}, 3.0)
        self.assertTrue(app.esc.armed)
        app._apply({"cmd": "hide"}, 4.0)
        self.assertFalse(app.esc.armed)

    def test_a_hook_that_could_not_be_set_is_not_promised_in_the_hint(self):
        app = self.app_with_esc(hook_ok=False)
        app._apply({"cmd": "state", "state": {"phase": "running", "id": "t1"}}, 1.0)
        self.assertFalse(app.hud.esc_stop)

    def test_esc_hook_is_set_again_every_half_minute(self):
        app = self.app_with_esc()
        app._apply({"cmd": "state", "state": {"phase": "running", "id": "t1", "step": 1}}, 100.0)
        app._apply({"cmd": "state", "state": {"phase": "running", "id": "t1", "step": 2}}, 110.0)
        self.assertEqual(app.esc.calls, ["arm", "arm"])               # still fresh: only asked again (a no-op when armed)
        app._apply({"cmd": "state", "state": {"phase": "running", "id": "t1", "step": 3}}, 131.0)
        self.assertEqual(app.esc.calls, ["arm", "arm", "disarm", "arm"])
        self.assertTrue(app.esc.armed)
        app._apply({"cmd": "state", "state": {"phase": "running", "id": "t1", "step": 4}}, 140.0)
        self.assertEqual(app.esc.calls[-1], "arm")
        self.assertNotEqual(app.esc.calls[-2], "disarm")              # the 30 s count started again at 131

    def test_glow_tone_follows_how_the_task_ended(self):
        app = self.app(LEFT_AND_MAIN)
        self.assertEqual(len(app.auras), 2)
        app._apply({"cmd": "state", "state": {"phase": "starting", "id": "t1"}}, 1.0)
        self.assertTrue(all(a.alpha_target == 1.0 and a.tone == "live" for a in app.auras))
        app._apply({"cmd": "state", "state": {"phase": "done", "id": "t1", "status": "failed"}}, 2.0)
        self.assertTrue(all(a.alpha_target == 0.0 and a.tone == "bad" for a in app.auras))
        app._apply({"cmd": "state", "state": {"phase": "running", "id": "t2"}}, 3.0)
        app._apply({"cmd": "state", "state": {"phase": "done", "id": "t2", "status": "done"}}, 4.0)
        self.assertTrue(all(a.tone == "ok" for a in app.auras))
        app._apply({"cmd": "state", "state": {"phase": "running", "id": "t3"}}, 5.0)
        app._apply({"cmd": "state", "state": {"phase": "idle"}}, 6.0)
        self.assertTrue(all(a.alpha_target == 0.0 for a in app.auras))
        app._apply({"cmd": "state", "state": None}, 7.0)              # no state at all = idle
        self.assertEqual(app.state, {"phase": "idle"})

    def test_hide_clears_everything_at_once(self):
        app = self.app()
        app._apply({"cmd": "state", "state": dict(RUNNING)}, 1.0)
        for aura in app.auras:
            aura.frame(2.5)
        app.hud.frame(2.5)
        app.comet.frame(2.5, (100, 100), True, True)
        self.assertTrue(app.hud.win.shown and app.comet.win.shown and app.auras[0].win.shown)
        app._apply({"cmd": "hide"}, 3.0)
        self.assertFalse(app.hud.win.shown or app.comet.win.shown or any(a.win.shown for a in app.auras))
        self.assertEqual(app.state, {"phase": "idle"})
        self.assertTrue(all(a.alpha == 0.0 for a in app.auras))

    def test_expand_ping_shutdown_and_unknown_commands(self):
        app = self.app()
        app._apply({"cmd": "expand"}, 1.0)
        self.assertTrue(app.hud.expanded)
        app._apply({"cmd": "expand", "value": False}, 1.1)
        self.assertFalse(app.hud.expanded)
        app._apply({"cmd": "ping"}, 1.2)
        self.assertEqual(self.events[-1], ("pong", {}))
        before = list(self.events)
        app._apply({"cmd": "no-such-command"}, 1.3)
        app._apply({}, 1.4)
        self.assertEqual(self.events, before)
        self.assertTrue(app.running)
        app._apply({"cmd": "shutdown"}, 1.5)
        self.assertFalse(app.running)

    def test_debug_picture_of_the_overlay_is_written_and_a_bad_path_is_reported(self):
        # This draws the overlay's own glow and card onto a grey background. It does not read the screen.
        from PIL import Image

        app = self.app()
        app._apply({"cmd": "state", "state": dict(RUNNING)}, 1.0)
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "overlay.png")
            app._apply({"cmd": "snapshot", "path": path}, 5.0)
            self.assertEqual(self.of("snapshot"), [{"path": path}])
            with Image.open(path) as img:
                self.assertEqual(img.size, (800, 600))
                self.assertEqual(img.getpixel((400, 400)), (58, 60, 68))      # the plain background, mid screen
                self.assertNotEqual(img.getpixel((400, 50)), (58, 60, 68))    # the card, top centre
            bad = os.path.join(d, "no-such-folder", "overlay.png")
            app._apply({"cmd": "snapshot", "path": bad}, 6.0)
        self.assertEqual(len(self.of("snapshot")), 1)
        self.assertTrue(self.of("error")[-1]["message"].startswith("snapshot: "))

    def test_events_are_one_json_line_each(self):
        with mock.patch.object(dl, "read_screens", lambda: dl.order(SMALL)):
            app = self.hud_mod.OverlayApp()
        out = io.StringIO()
        with mock.patch.object(sys, "stdout", out):
            app.emit("stop", id="t1", via="esc")
            app.emit("pointer", action="গন")
        lines = out.getvalue().splitlines()
        self.assertEqual([json.loads(line) for line in lines], [{"event": "stop", "id": "t1", "via": "esc"}, {"event": "pointer", "action": "গন"}])
        self.assertIn("গন", lines[1])

    def test_stdin_reader_queues_commands_reports_bad_lines_and_marks_the_end(self):
        app = self.app()
        text = '{"cmd":"ping"}\n\nnot json\n  {"cmd":"hide"}  \n'
        with mock.patch.object(sys, "stdin", io.StringIO(text)):
            app._reader()
        got = []
        while not app.q.empty():
            got.append(app.q.get_nowait())
        self.assertEqual(got, [{"cmd": "ping"}, {"cmd": "hide"}, None])
        self.assertEqual(self.of("error"), [{"message": "invalid json"}])

    def test_screen_list_that_cannot_be_read_keeps_the_overlay_as_it_is(self):
        app = self.app()
        count = len(RecWindow.made)

        def broken():
            raise OSError("display driver restarting")

        with mock.patch.object(dl, "read_screens", broken):
            app._check_layout(2.0)
        with mock.patch.object(dl, "read_screens", lambda: []):
            app._check_layout(3.0)                                    # an empty list is not a real layout
        self.assertEqual(len(RecWindow.made), count)

    def test_rebuild_keeps_open_details_and_the_esc_hint(self):
        app = self.app()
        app._apply({"cmd": "state", "state": dict(RUNNING)}, 1.0)
        app.hud.set_expanded(True)
        app.hud.set_esc_stop(True)
        with mock.patch.object(dl, "read_screens", lambda: dl.order(LEFT_AND_MAIN)):
            app._check_layout(2.0)
        self.assertEqual(len(app.auras), 2)
        self.assertTrue(app.hud.expanded)
        self.assertTrue(app.hud.esc_stop)
        self.assertEqual(app.hud.state["id"], "t1")

    def test_demo_script_walks_a_whole_task(self):
        seq = self.hud_mod._demo_sequence(1000.0)
        times = [at for at, _ in seq]
        self.assertEqual(times, sorted(times))
        phases = [m["state"]["phase"] if m["cmd"] == "state" else m["cmd"] for _, m in seq]
        self.assertEqual(phases, ["starting", "running", "running", "running", "done", "done", "hide", "shutdown"])
        steps = [len(m["state"]["history"]) for _, m in seq if m["cmd"] == "state"]
        self.assertEqual(steps, [0, 1, 2, 3, 3, 3])
        self.assertTrue(seq[5][1]["state"]["leaving"])


class FakeUser32:
    """What OverlayApp.run asks of user32: no window messages, a fixed pointer place."""

    def __init__(self, app, frames):
        self.app, self.frames, self.peeks = app, frames, 0

    def PeekMessageW(self, *_a):  # noqa: N802 - Win32 name
        self.peeks += 1
        if self.peeks == self.frames:
            self.app.q.put({"cmd": "shutdown"})
        return 0

    def GetCursorPos(self, ref):  # noqa: N802
        ref._obj.x, ref._obj.y = 400, 40
        return 1


@WINDOWS_ONLY
class MainLoop(OverlayCase):
    def test_run_announces_ready_draws_frames_and_cleans_up_on_shutdown(self):
        app = self.app()
        app.esc = FakeEsc(lambda: None)
        app.q.put({"cmd": "state", "state": dict(RUNNING, history=history(2))})
        stdin = _OpenStdin()
        self.addCleanup(stdin.closed.set)
        with mock.patch.object(self.hud_mod, "user32", FakeUser32(app, frames=8)), mock.patch.object(sys, "stdin", stdin):
            app.run()
        ready = self.of("ready")
        self.assertEqual(len(ready), 1)
        self.assertEqual((ready[0]["screen"], ready[0]["scale"], ready[0]["screens"], ready[0]["pid"]),
                         ({"width": 800, "height": 600}, 1.0, 1, os.getpid()))
        self.assertTrue(self.of("layout"))                            # the card was drawn
        self.assertTrue(app.hud.expanded)                             # the pointer was over the card
        self.assertTrue(app.hud.win.flushed and app.comet.win.flushed and app.auras[0].win.flushed)
        self.assertFalse(app.running)
        self.assertEqual(app.esc.calls[-1], "disarm")                 # the keyboard hook does not outlive the loop
        self.assertTrue(all(w.destroyed for w in [app.hud.win, app.comet.win] + [a.win for a in app.auras]))

    def test_closed_stdin_ends_the_loop(self):
        app = self.app()
        with mock.patch.object(self.hud_mod, "user32", FakeUser32(app, frames=10 ** 9)), \
                mock.patch.object(sys, "stdin", io.StringIO('{"cmd":"ping"}\n')):
            app.run()
        self.assertFalse(app.running)
        self.assertTrue(app.hud.win.destroyed)

    def test_idle_frames_keep_everything_hidden(self):
        app = self.app()
        for win in [app.hud.win, app.comet.win] + [a.win for a in app.auras]:
            win.shown = True
        stdin = _OpenStdin()
        self.addCleanup(stdin.closed.set)
        with mock.patch.object(self.hud_mod, "user32", FakeUser32(app, frames=3)), mock.patch.object(sys, "stdin", stdin):
            app.run()
        self.assertFalse(app.hud.win.shown or app.comet.win.shown or any(a.win.shown for a in app.auras))


class _OpenStdin:
    """A stdin that stays open with nothing to read, until the test lets it end."""

    def __init__(self):
        self.closed = threading.Event()

    def __iter__(self):
        self.closed.wait(10)
        return iter(())


if __name__ == "__main__":
    unittest.main()
