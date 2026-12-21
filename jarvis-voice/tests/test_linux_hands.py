"""The screen hands on a Linux Wayland desktop (linux_hands.py, hands.Hands with a desk, screen.py's
named controls through AT-SPI). The helper process is faked: no desktop, no portal, no dialog."""

from __future__ import annotations

import asyncio
import io
import json
import os
import tempfile
import threading
import unittest
from unittest import mock

from jarvis_voice import hands as hands_mod
from jarvis_voice import linux_hands, uia
from jarvis_voice.hands import Hands, HandsError


class FakeLink:
    """Stands where HelperLink stands: records every call and answers like the helper."""

    def __init__(self, streams=None, front=None, controls=None, scale=1):
        self.hello = {"ready": True, "streams": streams or [{"node": 40, "x": 0, "y": 0, "width": 200, "height": 100}], "frames": True}
        self.calls: list[tuple[str, dict]] = []
        self._front = front or {"ok": True, "title": "Notes", "app": "gnome-text-editor", "pid": 7, "password": False}
        self._controls = controls
        self._dir = tempfile.mkdtemp(prefix="jv-linux-hands-")
        self.scale = scale
        self.acted: list[tuple[int, str]] = []
        self.no_action: set[int] = set()

    def alive(self):
        return True

    def call(self, op, **args):
        self.calls.append((op, args))
        if op == "frame":
            s = self.hello["streams"][args["stream"]]
            w, h = s["width"] * self.scale, s["height"] * self.scale
            shade = 60 * (args["stream"] + 1)
            path = os.path.join(self._dir, f"f{args['stream']}.raw")
            with open(path, "wb") as handle:
                handle.write(bytes([shade, shade, shade, 0]) * (w * h))
            return {"ok": True, "path": path, "width": w, "height": h, "age_ms": 5}
        if op == "front":
            return dict(self._front)
        if op == "controls":
            return dict(self._controls or {"ok": True, "title": "Notes", "app": "gnome-text-editor", "controls": []})
        if op == "act":
            if args["do"] == "press" and args["id"] in self.no_action:
                raise linux_hands.DeskError("that control has no action of its own")
            self.acted.append((args["id"], args["do"]))
            return {"ok": True, "done": "click" if args["do"] == "press" else "focused"}
        return {"ok": True}

    def close(self):
        pass

    def ops(self, name):
        return [a for op, a in self.calls if op == name]


def make(link=None):
    link = link or FakeLink()
    desk = linux_hands.LinuxDesk(link)
    h = Hands(desk)
    h._pause = lambda seconds: None   # noqa: SLF001 — no waiting in tests
    return h, desk, link


class KeysTest(unittest.TestCase):
    def test_keys_and_characters_map_to_keysyms(self):
        self.assertEqual(linux_hands.keysym_for_vk(0x0D), 0xFF0D)          # Return
        self.assertEqual(linux_hands.keysym_for_vk(0x41), ord("a"))        # A -> a (Shift is its own key)
        self.assertEqual(linux_hands.keysym_for_vk(0x70), 0xFFBE)          # F1
        self.assertEqual(linux_hands.keysym_for_vk(0x11), 0xFFE3)          # ctrl
        self.assertEqual(linux_hands.keysym_for_char("é"), 0xE9)           # Latin-1 is its code point
        self.assertEqual(linux_hands.keysym_for_char("আ"), 0x01000000 + ord("আ"))
        self.assertEqual(linux_hands.keysym_for_char("\n"), 0xFF0D)
        with self.assertRaises(linux_hands.DeskError):
            linux_hands.keysym_for_vk(0x07)

    def test_every_key_name_the_brain_may_use_can_be_pressed(self):
        for name, code in hands_mod._VK.items():  # noqa: SLF001
            with self.subTest(name=name):
                linux_hands.keysym_for_vk(code)

    def test_supported_needs_wayland_and_can_be_switched_off(self):
        with mock.patch.dict(os.environ, {"JARVIS_SCREEN_HANDS": "", "XDG_SESSION_TYPE": "wayland"}), \
                mock.patch("jarvis_voice.hostos.on_windows", return_value=False), mock.patch("os.path.exists", return_value=True):
            self.assertTrue(linux_hands.supported())
        with mock.patch.dict(os.environ, {"JARVIS_SCREEN_HANDS": "off", "XDG_SESSION_TYPE": "wayland"}):
            self.assertFalse(linux_hands.supported())
        with mock.patch.dict(os.environ, {"JARVIS_SCREEN_HANDS": "", "XDG_SESSION_TYPE": "x11", "WAYLAND_DISPLAY": ""}), \
                mock.patch("jarvis_voice.hostos.on_windows", return_value=False):
            self.assertFalse(linux_hands.supported())


class HandsOnLinuxTest(unittest.TestCase):
    def test_available_and_screens_from_the_shared_streams(self):
        link = FakeLink(streams=[{"node": 1, "x": 0, "y": 0, "width": 200, "height": 100},
                                 {"node": 2, "x": 200, "y": 0, "width": 100, "height": 100}])
        h, _desk, _ = make(link)
        self.assertTrue(h.available)
        screens = h.screens()
        self.assertEqual([s.region for s in screens], [(0, 0, 200, 100), (200, 0, 100, 100)])
        self.assertTrue(screens[0].primary)

    def test_a_grab_joins_the_screens_at_their_real_resolution(self):
        link = FakeLink(streams=[{"node": 1, "x": 0, "y": 0, "width": 20, "height": 10},
                                 {"node": 2, "x": 20, "y": 0, "width": 10, "height": 10}], scale=2)
        h, _desk, _ = make(link)
        image, hidden = h._grab((0, 0, 30, 10))  # noqa: SLF001
        self.assertEqual(image.size, (60, 20))   # HiDPI: twice the desktop's numbers, sharper
        self.assertEqual(hidden, 0)
        self.assertEqual(image.getpixel((5, 5)), (60, 60, 60))
        self.assertEqual(image.getpixel((50, 5)), (120, 120, 120))
        shot = h.capture(1366, 85)
        self.assertEqual(shot.region, (0, 0, 30, 10))   # the picture still maps to desktop coordinates

    def test_a_private_window_in_front_is_black_in_the_picture(self):
        link = FakeLink(front={"ok": True, "title": "Private Browsing — Mozilla Firefox", "app": "firefox", "pid": 9, "password": False})
        h, _desk, _ = make(link)
        image, hidden = h._grab((0, 0, 200, 100))  # noqa: SLF001
        self.assertEqual(hidden, 1)
        self.assertEqual(image.getextrema(), ((0, 0), (0, 0), (0, 0)))

    def test_click_moves_then_presses_and_releases(self):
        h, _desk, link = make()
        h.click(50, 40, "right", 2)
        moves = link.ops("move")
        self.assertEqual(moves[0], {"x": 50, "y": 40})
        self.assertEqual(link.ops("button"), [{"button": "right", "down": True}, {"button": "right", "down": False}] * 2)
        self.assertEqual(h.cursor(), (50, 40))
        self.assertFalse(h.user_moved())   # Wayland cannot tell: never a false "took the mouse"

    def test_click_with_a_held_key_releases_it_even_when_the_click_fails(self):
        h, desk, link = make()
        original = link.call

        def failing(op, **args):
            if op == "button":
                raise linux_hands.DeskError("the desktop ended screen control")
            return original(op, **args)

        link.call = failing
        with self.assertRaises(HandsError):
            h.click(5, 5, "left", 1, [0x11])
        keys = link.ops("key")
        self.assertEqual(keys, [{"keysym": 0xFFE3, "down": True}, {"keysym": 0xFFE3, "down": False}])

    def test_drag_scroll_type_and_keys(self):
        h, _desk, link = make()
        h.drag((0, 0), (14, 0))
        self.assertEqual(link.ops("button"), [{"button": "left", "down": True}, {"button": "left", "down": False}])
        self.assertEqual(link.ops("move")[-1], {"x": 14, "y": 0})
        h.scroll("down", 3, (10, 10))
        self.assertEqual(link.ops("scroll"), [{"dx": 0, "dy": -1}] * 3)
        link.calls.clear()
        h.type_text("Hi\nআমি ok é")
        typed = [a["keysym"] for a in link.ops("key") if a["down"]]
        # Keys for ASCII; a run the layout has no keys for goes in through the focused box, in one go.
        self.assertEqual(typed, [ord("H"), ord("i"), 0xFF0D, ord(" "), ord("o"), ord("k"), ord(" ")])
        self.assertEqual(link.ops("insert"), [{"text": "আমি"}, {"text": "é"}])
        link.calls.clear()
        h.press(hands_mod.parse_keys("ctrl+s"))
        self.assertEqual(link.ops("key"), [{"keysym": 0xFFE3, "down": True}, {"keysym": ord("s"), "down": True},
                                           {"keysym": ord("s"), "down": False}, {"keysym": 0xFFE3, "down": False}])

    def test_stop_ends_typing_before_more_is_sent(self):
        h, _desk, link = make()
        h.cancel()
        with self.assertRaises(HandsError):
            h.type_text("hello")
        self.assertEqual(link.ops("key"), [])

    def test_window_in_front_and_password_box(self):
        link = FakeLink(front={"ok": True, "title": "Login", "app": "firefox", "pid": 9, "password": True})
        h, _desk, _ = make(link)
        info = h.foreground()
        self.assertEqual((info.title, info.exe), ("Login", "firefox"))
        self.assertTrue(h.focused_password())
        self.assertEqual(h.own_rects(), [])
        self.assertFalse(h.thrown_to_corner())

    def test_desk_failure_is_a_hands_error_for_the_brain(self):
        h, _desk, link = make()
        link.call = mock.Mock(side_effect=linux_hands.DeskError("Screen control was not allowed"))
        with self.assertRaises(HandsError) as caught:
            h.move(1, 1)
        self.assertIn("not allowed", str(caught.exception))


class HelperLinkTest(unittest.TestCase):
    """The line protocol, with a fake process."""

    class Proc:
        def __init__(self, lines, answer=None):
            self.stdout = io.StringIO("".join(json.dumps(x) + "\n" for x in lines))
            self.stdin = io.StringIO()
            self.returncode = None
            self.answer = answer

        def poll(self):
            return self.returncode

        def wait(self, timeout=None):
            self.returncode = 0

        def kill(self):
            self.returncode = -9

    def test_hello_answer_and_closed_desktop_starts_a_new_session(self):
        spawned: list = []

        def spawn():
            # The first helper: ready, one answer, then the desktop closes the session and it ends.
            if not spawned:
                proc = self.Proc([{"ready": True, "streams": [{"node": 1, "x": 0, "y": 0, "width": 10, "height": 10}]},
                                  {"ok": True}, {"event": "closed"}])
            else:
                proc = self.Proc([{"ready": True, "streams": []}, {"ok": True}])
            spawned.append(proc)
            return proc

        link = linux_hands.HelperLink(spawn=spawn)
        self.assertTrue(link.call("ping")["ok"])
        # The fake's stdout ran dry: the reader thread says "gone"; mark the process ended like the real one.
        for _ in range(50):
            if link.closed_by_desktop:
                break
            threading.Event().wait(0.01)
        self.assertEqual(link.closed_by_desktop, 1)
        spawned[0].returncode = 0
        self.assertTrue(link.call("ping")["ok"])
        self.assertEqual(len(spawned), 2)

    def test_refused_dialog_is_a_plain_reason(self):
        link = linux_hands.HelperLink(spawn=lambda: self.Proc([{"ready": False, "error": "the user did not allow screen control", "denied": True}]))
        with self.assertRaises(linux_hands.DeskError) as caught:
            link.call("ping")
        self.assertIn("not allowed", str(caught.exception))
        self.assertIn("when the desktop asks", str(caught.exception))


class HelperLinkSelfHealingTest(unittest.TestCase):
    """The portal session ends or is revoked: one restart, then a plain reason and one notice, never a popup storm."""

    def setUp(self):
        self.now = [1000.0]
        self.notices: list = []
        self.spawned: list = []

    def link(self, answers):
        """`answers`: one list of helper lines per spawn, in order."""
        def spawn():
            proc = HelperLinkTest.Proc(answers[min(len(self.spawned), len(answers) - 1)])
            self.spawned.append(proc)
            return proc

        return linux_hands.HelperLink(spawn=spawn, notify=self.notices.append, clock=lambda: self.now[0])

    def wait_closed(self, link, count):
        for _ in range(100):
            if link.closed_by_desktop >= count:
                return
            threading.Event().wait(0.01)
        self.fail("the helper's closed line was not read")

    READY = {"ready": True, "streams": []}

    def test_revoked_token_after_a_close_tells_the_brain_and_notifies_once(self):
        link = self.link([
            [self.READY, {"ok": True}, {"event": "closed"}],
            # The restore token no longer works and the user did not allow it again.
            [{"ready": False, "error": "the user did not allow screen control", "denied": True}],
        ])
        self.assertTrue(link.call("ping")["ok"])
        self.wait_closed(link, 1)
        self.spawned[0].returncode = 0
        with self.assertRaises(linux_hands.DeskError) as caught:
            link.call("ping")
        self.assertIn("not allowed", str(caught.exception))
        self.assertEqual(len(self.notices), 1)
        self.assertEqual(self.notices[0]["state"], "stopped")
        self.assertEqual(self.notices[0]["reason"], "revoked")
        self.assertIn("Screen sharing was stopped", self.notices[0]["message"])
        self.assertIn("allow it", self.notices[0]["message"])
        # Every action now fails at once: no new session, so no new question from the desktop.
        for _ in range(5):
            with self.assertRaises(linux_hands.DeskError) as again:
                link.call("ping")
            self.assertIn("Screen sharing was stopped", str(again.exception))
            self.assertIn("never try to answer", str(again.exception))
        self.assertEqual(len(self.spawned), 2)
        self.assertEqual(len(self.notices), 1, "one notice, not a storm")
        # After the gap the desktop may be asked again — and a stop soon after is still one notice.
        self.now[0] += linux_hands.REASK_GAP_S + 1
        with self.assertRaises(linux_hands.DeskError):
            link.call("ping")
        self.assertEqual(len(self.spawned), 3)
        self.assertEqual(len(self.notices), 1)

    def test_portal_failure_right_after_a_close_is_held_with_the_reason(self):
        link = self.link([
            [self.READY, {"ok": True}, {"event": "closed"}],
            [{"ready": False, "error": "the desktop's remote-control portal could not be used (Response 2)"}],
        ])
        link.call("ping")
        self.wait_closed(link, 1)
        self.spawned[0].returncode = 0
        with self.assertRaises(linux_hands.DeskError) as caught:
            link.call("ping")
        self.assertIn("Screen sharing was stopped", str(caught.exception))
        self.assertIn("Response 2", str(caught.exception))
        self.assertEqual([n["reason"] for n in self.notices], ["restart_failed"])

    def test_closed_twice_in_a_short_time_is_respected(self):
        link = self.link([[self.READY, {"ok": True}, {"event": "closed"}]])
        link.call("ping")
        self.wait_closed(link, 1)
        self.spawned[0].returncode = 0
        link.call("ping")  # one restart after a close: the token brings it back without a question
        self.wait_closed(link, 2)
        self.spawned[1].returncode = 0
        with self.assertRaises(linux_hands.DeskError) as caught:
            link.call("ping")
        self.assertIn("stopped screen sharing", str(caught.exception))
        self.assertEqual(len(self.spawned), 2)
        self.assertEqual([n["reason"] for n in self.notices], ["closed_twice"])

    def test_unanswered_question_is_not_asked_again_at_once(self):
        with mock.patch.object(linux_hands, "START_TIMEOUT_S", 0.05):
            link = self.link([[]])
            # The fake ends at once; a real helper would wait on the desktop's question.
            link._reader = lambda proc, answers: None
            with self.assertRaises(linux_hands.DeskError):
                link.call("ping")
            with self.assertRaises(linux_hands.DeskError):
                link.call("ping")
        self.assertEqual(len(self.spawned), 1)
        self.assertEqual([n["reason"] for n in self.notices], ["no_answer"])


class UserAsksAgainTest(unittest.TestCase):
    """The hold is against the brain asking again; the USER asking again lifts it once."""

    setUp = HelperLinkSelfHealingTest.setUp
    link = HelperLinkSelfHealingTest.link
    wait_closed = HelperLinkSelfHealingTest.wait_closed
    READY = HelperLinkSelfHealingTest.READY
    DENIED = [{"ready": False, "error": "the user did not allow screen control", "denied": True}]

    def held_link(self):
        link = self.link([[self.READY, {"ok": True}, {"event": "closed"}], self.DENIED, [self.READY, {"ok": True}]])
        link.call("ping")
        self.wait_closed(link, 1)
        self.spawned[0].returncode = 0
        with self.assertRaises(linux_hands.DeskError):
            link.call("ping")
        self.assertTrue(link.held)
        return link

    def test_a_brain_retry_stays_held(self):
        link = self.held_link()
        for _ in range(3):
            with self.assertRaises(linux_hands.DeskError):
                link.call("ping")
        self.assertEqual(len(self.spawned), 2, "no new session, no new question")

    def test_the_users_new_ask_lifts_the_hold_once(self):
        link = self.held_link()
        self.assertTrue(link.lift_hold())
        self.assertFalse(link.held)
        self.assertTrue(link.call("ping")["ok"], "the desktop may ask again: a new session started")
        self.assertEqual(len(self.spawned), 3)
        self.assertFalse(link.lift_hold(), "nothing to lift any more")

    def test_a_refusal_after_the_lift_holds_again(self):
        link = self.link([[self.READY, {"ok": True}, {"event": "closed"}], self.DENIED])
        link.call("ping")
        self.wait_closed(link, 1)
        self.spawned[0].returncode = 0
        with self.assertRaises(linux_hands.DeskError):
            link.call("ping")
        self.assertTrue(link.lift_hold())
        with self.assertRaises(linux_hands.DeskError):
            link.call("ping")  # asked once; the user said no again
        self.assertTrue(link.held, "held again: one question per ask, never a storm")
        with self.assertRaises(linux_hands.DeskError):
            link.call("ping")
        self.assertEqual(len(self.spawned), 3)

    def test_only_a_line_that_asks_for_the_screen_lifts_it(self):
        link = self.held_link()
        desk = linux_hands.LinuxDesk(link=link)
        with mock.patch.object(linux_hands, "_shared", desk):
            self.assertFalse(linux_hands.user_asked_again("what's the weather"))
            self.assertTrue(link.held)
            self.assertTrue(linux_hands.user_asked_again("ok, use my screen again"))
            self.assertFalse(link.held)
        with mock.patch.object(linux_hands, "_shared", None):
            self.assertFalse(linux_hands.user_asked_again("use the screen"), "no desk yet: nothing to lift")
        for line in ("screen ta dekho", "স্ক্রিন শেয়ার করো", "click the blue button", "share the desktop"):
            self.assertTrue(linux_hands.asks_for_screen(line), line)
        for line in ("hello", "remind me at five", "screenplay ideas"):
            self.assertFalse(linux_hands.asks_for_screen(line), line)

    def test_the_agent_lifts_it_for_a_user_line_only(self):
        import inspect

        from jarvis_voice import agent

        source = inspect.getsource(agent.AgentBrain.say)
        self.assertIn("linux_hands.user_asked_again(text)", source)
        self.assertNotIn("user_asked_again", inspect.getsource(agent.AgentBrain.retry), "a brain retry never lifts it")


class HelperLinkNoPointerTest(unittest.TestCase):
    def test_screen_shared_without_control_says_how_to_answer(self):
        proc = HelperLinkTest.Proc([{"ready": False, "error": "the desktop shared the screen but not the pointer and keyboard",
                                     "denied": True, "no_pointer": True}])
        link = linux_hands.HelperLink(spawn=lambda: proc)
        with self.assertRaises(linux_hands.DeskError) as caught:
            link.call("ping")
        self.assertIn("Allow remote interaction", str(caught.exception))


class FinderTest(unittest.TestCase):
    def controls(self, title="Calculator", app="gnome-calculator"):
        return {"ok": True, "title": title, "app": app, "controls": [
            {"id": 1, "role": "Button", "name": "7", "enabled": True, "password": False},
            {"id": 2, "role": "Edit", "name": "Search", "enabled": True, "password": False},
            {"id": 3, "role": "Edit", "name": "Password", "enabled": True, "password": True},
            {"id": 4, "role": "Text", "name": "label only", "enabled": True, "password": False},
        ]}

    def test_snapshot_offers_actionable_controls_without_positions(self):
        link = FakeLink(controls=self.controls())
        finder = linux_hands.LinuxFinder(linux_hands.LinuxDesk(link))
        self.assertFalse(finder.positions)
        snap = finder.snapshot()
        self.assertEqual([e.name for e in snap.elements], ["7", "Search", "Password"])
        self.assertTrue(snap.elements[2].is_password)
        self.assertIn('button "7"', uia.listing(snap))
        self.assertNotIn(" at ", uia.listing(snap))

    def test_private_window_controls_are_not_read(self):
        link = FakeLink(controls=self.controls(title="KeePassXC", app="keepassxc"))
        snap = linux_hands.LinuxFinder(linux_hands.LinuxDesk(link)).snapshot()
        self.assertEqual(snap.error, uia.PRIVATE)
        self.assertEqual(snap.elements, [])

    def test_press_uses_the_controls_action_and_a_box_takes_the_focus(self):
        link = FakeLink(controls=self.controls())
        link.no_action = {2}
        finder = linux_hands.LinuxFinder(linux_hands.LinuxDesk(link))
        snap = finder.snapshot()
        self.assertEqual(finder.press(snap.elements[0]), "click")
        self.assertEqual(finder.press(snap.elements[1]), "focused")
        self.assertEqual(link.acted, [(1, "press"), (2, "focus")])
        with self.assertRaises(linux_hands.DeskError):
            finder.press(snap.elements[0], "right_click")


class ScreenToolsOnLinuxTest(unittest.TestCase):
    """screen.py's click_element and find_elements through a Linux desk."""

    def tools(self, link):
        from jarvis_voice.config import ScreenLimits
        from jarvis_voice.screen import ScreenTools

        h, _desk, _ = make(link)
        return ScreenTools(aim="claude", hands=h, limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0))

    def test_click_element_uses_the_control_and_never_the_pointer(self):
        link = FakeLink(controls=FinderTest().controls())
        tools = self.tools(link)
        self.assertIsInstance(tools._finder, linux_hands.LinuxFinder)  # noqa: SLF001
        out = asyncio.run(tools.call("click_element", {"name": "7", "role": "button"}))
        text = json.dumps(out)
        self.assertIn("Used the button", text)
        self.assertEqual(link.acted, [(1, "press")])
        self.assertEqual(link.ops("move"), [])
        self.assertEqual(link.ops("button"), [])

    def test_find_elements_lists_names_without_positions(self):
        link = FakeLink(controls=FinderTest().controls())
        out = asyncio.run(self.tools(link).call("find_elements", {}))
        text = json.dumps(out)
        self.assertIn('button \\"7\\"', text)
        self.assertIn("password box", text)


if __name__ == "__main__":
    unittest.main()
