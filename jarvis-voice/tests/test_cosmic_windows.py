"""The window tools on COSMIC (cosmic_windows.py), against a stand-in for its Wayland socket."""

from __future__ import annotations

import asyncio
import os
import socket
import struct
import tempfile
import threading
import unittest
from unittest import mock

from jarvis_voice import agent, config
from jarvis_voice import cosmic_windows as cw
from jarvis_voice import windows_tools as wt
from jarvis_voice.apps import App
from jarvis_voice.linux_hands import DeskError

GLOBALS = [("wl_seat", 9), ("zcosmic_toplevel_info_v1", 3), ("zcosmic_toplevel_manager_v1", 4), ("ext_foreign_toplevel_list_v1", 1)]


class FakeCosmic:
    """Answers as COSMIC does: the windows after the list is bound, each one's state only when it is asked for."""

    def __init__(self, wins, offered=GLOBALS):
        self.wins, self.offered = wins, offered
        self.asked = []
        self.dir = tempfile.TemporaryDirectory()
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.bind(os.path.join(self.dir.name, "way"))
        self.sock.listen()
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self):
        while True:
            try:
                peer, _ = self.sock.accept()
            except OSError:
                return
            with peer:
                self._serve(peer)

    def _serve(self, peer):
        got, names, handles = b"", {}, {}
        send = lambda *a: peer.sendall(cw.wire(*a))  # noqa: E731
        while True:
            while len(got) < 8 or len(got) < struct.unpack_from("=I", got, 4)[0] >> 16:
                more = peer.recv(4096)
                if not more:
                    return
                got += more
            obj, head = struct.unpack_from("=II", got)
            op, body, got = head & 0xFFFF, got[8:head >> 16], got[head >> 16:]
            args = [n[0] for n in struct.iter_unpack("=I", body)]
            if (obj, op) == (1, 1):
                for number, (name, version) in enumerate(self.offered):
                    send(2, 0, number, name, version)
            elif (obj, op) == (1, 0):
                send(args[0], 0, 0)
            elif (obj, op) == (2, 0):
                name = self.offered[args[0]][0]
                names[args[-1]] = name
                if name.startswith("ext_"):
                    for place, win in enumerate(self.wins):
                        ext = 0xFF000000 + place
                        handles[ext] = win
                        send(args[-1], 0, ext)
                        send(ext, 4, win["key"])
                        send(ext, 2, win["title"])
                        send(ext, 3, win["app"])
            elif names.get(obj, "").endswith("info_v1") and op == 1:
                handles[args[0]] = handles[args[1]]
                states = handles[args[1]]["states"]
                peer.sendall(struct.pack(f"=III{len(states)}I", args[0], (12 + 4 * len(states)) << 16 | 8, 4 * len(states), *states))
            elif names.get(obj, "").endswith("manager_v1"):
                win = handles[args[0]]
                self.asked.append((win["title"], op))
                self._do(win, op)

    def _do(self, win, op):
        on = {cw.MAXIMISE: cw.MAXIMISED, cw.MINIMISE: cw.MINIMISED, cw.ACTIVATE: cw.ACTIVATED}.get(op)
        off = {cw.UNMAXIMISE: cw.MAXIMISED, cw.UNMINIMISE: cw.MINIMISED, cw.ACTIVATE: cw.MINIMISED, cw.MINIMISE: cw.ACTIVATED}.get(op)
        if op == cw.ACTIVATE:
            for other in self.wins:
                other["states"] = [s for s in other["states"] if s != cw.ACTIVATED]
        if op == cw.CLOSE:
            self.wins.remove(win)
        win["states"] = [s for s in win["states"] if s not in (on, off)] + ([on] if on is not None else [])

    def close(self):
        self.sock.close()
        self.dir.cleanup()


def win(key, title, app, *states):
    return {"key": key, "title": title, "app": app, "states": list(states)}


# FakeCosmic listens on a Unix socket, which Windows does not have; COSMIC itself is a Linux desktop.
@unittest.skipUnless(hasattr(socket, "AF_UNIX"), "needs a Unix socket; COSMIC is a Linux desktop")
class CosmicTest(unittest.TestCase):
    def setUp(self):
        self.start([
            win("a", "notes.txt", "com.system76.CosmicEdit", cw.ACTIVATED),
            win("b", "হোয়াটসঅ্যাপ", "chrome-web", cw.MINIMISED),
            win("c", cw.COCKPIT, "jarvis", 4),
            win("d", "My vault", "org.keepassxc.KeePassXC"),
        ])

    def start(self, wins, **kw):
        self.cosmic = FakeCosmic(wins, **kw)
        self.addCleanup(self.cosmic.close)
        env = mock.patch.dict(os.environ, {"XDG_RUNTIME_DIR": self.cosmic.dir.name, "WAYLAND_DISPLAY": "way"})
        env.start()
        self.addCleanup(env.stop)

        async def run(fn, *args):
            return fn(*args)

        # No hands and no desk: nothing here may press a key or ask for the screen.
        self.tools = wt.WindowTools(backend=cw.CosmicBackend(None, None), catalog=None, run=run)

    def call(self, tool, **args):
        out = asyncio.run(self.tools.call(tool, args))
        return bool(out.get("is_error")), out["content"][0]["text"]

    def test_the_list(self):
        _bad, text = self.call(wt.LIST_TOOL)
        self.assertIn("notes.txt", text)
        self.assertRegex(text, r"হোয়াটসঅ্যাপ.*minimised")
        self.assertNotIn(cw.COCKPIT, text)
        self.assertNotIn("0x0", text)
        self.assertNotIn("My vault", text)   # a password manager's title is never shown
        self.assertIn("private window", text)

    def test_an_app_is_named_by_its_own_launcher_entry(self):
        apps = mock.Mock(**{"apps.return_value": [App("YouTube", "desktop", "/a/chrome-yt-Default.desktop", ("google-chrome",)),
                                                  App("Google Chrome", "desktop", "/b/google-chrome.desktop")]})
        self.assertEqual(cw.CosmicBackend(None, None, apps)._pretty("google-chrome"), "Google Chrome")

    def test_a_minimised_window_comes_to_the_front(self):
        bad, text = self.call(wt.FOCUS_TOOL, window="হোয়াটসঅ্যাপ")
        self.assertFalse(bad, text)
        self.assertEqual(self.cosmic.asked[-1], ("হোয়াটসঅ্যাপ", cw.ACTIVATE))

    def test_states_and_close_reach_only_that_window(self):
        for tool in (wt.MAXIMISE_TOOL, wt.RESTORE_TOOL, wt.MINIMISE_TOOL):
            bad, text = self.call(tool, window="notes.txt")
            self.assertFalse(bad, text)
        self.assertFalse(self.call(wt.MOVE_TOOL, window="notes.txt", layout="fill")[0])
        self.assertTrue(self.call(wt.MOVE_TOOL, window="notes.txt", layout="left_half")[0])
        backend = self.tools._backend
        self.assertTrue(backend.post_close(backend.windows()[0].hwnd))
        self.assertEqual({title for title, _op in self.cosmic.asked}, {"notes.txt"})
        self.assertEqual(len(backend.windows()), 2)

    def test_a_window_that_is_gone_gets_nothing(self):
        self.assertFalse(self.tools._backend.bring_to_front(12345, False))
        self.assertEqual(self.cosmic.asked, [])

    def test_no_windows_and_no_cosmic(self):
        self.start([])
        self.assertEqual(cw.ask(), [])
        self.start([], offered=GLOBALS[:1])
        with self.assertRaises(DeskError):
            cw.ask()


class SwitchPermissionTest(unittest.TestCase):
    """The "switch windows" permission: it reaches the brain by itself, and brings nothing of screen control."""

    def offered(self, desktop="COSMIC", **config):
        made = {}
        brain = agent.AgentBrain(agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=False, **config), listener=None)
        with mock.patch.object(wt, "IS_WINDOWS", False), mock.patch.object(wt.hostos, "IS_LINUX", True), \
                mock.patch.dict(os.environ, {"XDG_CURRENT_DESKTOP": desktop}), \
                mock.patch("jarvis_voice.hands.shared_hands", return_value=mock.Mock(_desk=object())), \
                mock.patch.object(brain, "_server", side_effect=lambda name, tools: made.setdefault(name, [t.name for t in tools])):
            brain._servers()
        return made.get(agent.SCREEN_SERVER)

    def test_only_the_five_window_tools_and_only_with_the_permission(self):
        self.assertEqual(self.offered(windows=True), ["list_windows", "focus_window", "minimise_window", "maximise_window", "restore_window"])
        self.assertIsNone(self.offered())
        self.assertIsNone(self.offered(desktop="ubuntu:GNOME", windows=True))   # there it would take key presses

    def test_the_app_config_carries_it_while_screen_control_is_off(self):
        base = {"mode": "custom", "brain": {"provider": "gemini", "model": "gemini-3.5-flash-lite"}, "keys": {"gemini": "g"},
                "character": {"id": "jarvis", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."}}
        for sent, expected in (({"aim": "off", "windows": True}, True), ({"aim": "claude"}, False), ({"aim": "off", "windows": "yes"}, False)):
            app = config.parse_app_config({**base, "screen": sent})
            self.assertIs(app.screen_windows, expected)
        self.assertIn("screen_windows", config._COPIED)


if __name__ == "__main__":
    unittest.main()
