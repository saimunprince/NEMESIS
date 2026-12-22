"""runner.py, the parts that need no agent: plan text, error wording, retry
give-up, cloud-call abort, the stop-aware sleep, the Linux screen read.

Nothing here reaches a cloud, a screen or the mouse.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import io
import json
import os
import sys
import threading
import time
import types
import unittest
from unittest import mock

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import desktop_layout as dl  # noqa: E402
import runner  # noqa: E402


class ApiError(Exception):
    """Shaped like the OpenAI SDK's APIStatusError: status_code, response.text, body."""

    def __init__(self, status, text="", body=None):
        super().__init__(f"Error code: {status}")
        self.status_code = status
        self.response = types.SimpleNamespace(text=text) if text else None
        self.body = body


PLAN = """Some preamble.
(Previous action verification)
The click opened the File menu.

(Screenshot Analysis)
Notepad is open   with the
File menu showing.

(Next Action)
Click "Save As".

(Grounded Action)
```python
agent.click("Save As", 1, "left")
```"""


class PlanText(unittest.TestCase):
    def test_the_four_sections_are_split_out(self):
        got = runner._plan_sections(PLAN)
        self.assertEqual(set(got), {"previous action verification", "screenshot analysis", "next action", "grounded action"})
        self.assertEqual(got["previous action verification"], "The click opened the File menu.")
        self.assertEqual(got["next action"], 'Click "Save As".')
        self.assertIn('agent.click("Save As", 1, "left")', got["grounded action"])

    def test_section_names_in_any_case(self):
        got = runner._plan_sections("(next action) go\n(SCREENSHOT ANALYSIS) a desktop")
        self.assertEqual(got, {"next action": "go", "screenshot analysis": "a desktop"})

    def test_text_without_sections_or_empty(self):
        self.assertEqual(runner._plan_sections("just words (and brackets)"), {})
        self.assertEqual(runner._plan_sections(""), {})
        self.assertEqual(runner._plan_sections(None), {})

    def test_a_repeated_section_keeps_the_last_one(self):
        self.assertEqual(runner._plan_sections("(Next Action) one (Next Action) two"), {"next action": "two"})

    def test_clip_makes_one_line_and_cuts_with_an_ellipsis(self):
        self.assertEqual(runner._clip("  a\n\n b\t c  ", 50), "a b c")
        self.assertEqual(runner._clip("abcdef", 6), "abcdef")
        self.assertEqual(runner._clip("abcdefg", 6), "abcde…")
        self.assertEqual(runner._clip("abcd  efgh", 6), "abcd…")       # no space left before the ellipsis
        self.assertEqual(runner._clip(None, 5), "")
        self.assertEqual(len(runner._clip("x" * 1000, 160)), 160)

    def test_scaled_size_shrinks_only_what_is_too_big(self):
        self.assertEqual(runner._scaled_size(2560, 1440, 1920), (1920, 1080))
        self.assertEqual(runner._scaled_size(1920, 1080, 1920), (1920, 1080))
        self.assertEqual(runner._scaled_size(1280, 720, 1920), (1280, 720))
        self.assertEqual(runner._scaled_size(1440, 2560, 1920), (1080, 1920))
        self.assertEqual(runner._scaled_size(3840, 2160, 1920), (1920, 1080))

    def test_summary_for_each_way_a_task_ends(self):
        s = runner.ComputerAgent._summary
        self.assertEqual(s("done", 7, {}, None), "Task completed in 7 steps.")
        self.assertEqual(s("stopped", 2, {}, None), "Task stopped by request after 2 steps.")
        self.assertIn("because the user took the mouse", s("interrupted", 3, {}, None))
        self.assertIn("Step limit reached after 50 steps", s("max_steps", 50, {}, None))
        self.assertIn("judged the task impossible", s("failed", 4, {}, None))
        self.assertEqual(s("error", 1, {}, "Stopped: no progress."), "Task aborted after 1 steps: Stopped: no progress.")
        self.assertEqual(s("error", 1, {}, None), "Task aborted after 1 steps: unknown error.")
        self.assertEqual(s("something-new", 1, {}, None), "something-new")

    def test_summary_adds_the_last_check_and_the_final_screen(self):
        sections = runner._plan_sections(PLAN)
        got = runner.ComputerAgent._summary("done", 3, sections, None)
        self.assertEqual(got, "Task completed in 3 steps. Last check: The click opened the File menu. "
                              "Final screen: Notepad is open with the File menu showing.")
        long = {"previous action verification": "v" * 900, "screenshot analysis": "s" * 900}
        got = runner.ComputerAgent._summary("done", 3, long, None)
        self.assertLessEqual(len(got), len("Task completed in 3 steps. Last check:  Final screen: ") + 300 + 400)


class CloudErrors(unittest.TestCase):
    def test_error_body_prefers_the_response_text(self):
        self.assertEqual(runner._error_body(ApiError(402, text='{"error":"daily_limit"}', body={"x": 1})), '{"error":"daily_limit"}')
        self.assertEqual(runner._error_body(ApiError(402, body={"error": "monthly_limit"})), "{'error': 'monthly_limit'}")
        self.assertEqual(runner._error_body(ApiError(402, body="plain body")), "plain body")
        self.assertEqual(runner._error_body(ApiError(500)), "Error code: 500")
        self.assertEqual(runner._error_body(ValueError("boom")), "boom")

    def test_no_retry_for_what_waiting_cannot_fix(self):
        give_up = runner._giveup_on_permanent
        for status in (400, 401, 402, 403, 404):
            self.assertTrue(give_up(ApiError(status)), status)
        self.assertTrue(give_up(ApiError(429, text='{"error":"daily_limit"}')))
        self.assertTrue(give_up(ApiError(429, text='{"error":"MONTHLY_LIMIT"}')))
        self.assertTrue(give_up(ApiError(429, body={"error": "insufficient_balance"})))
        self.assertTrue(give_up(ApiError(503, text="billing_not_configured")))
        self.assertTrue(give_up(ApiError(503, text="upstream_not_configured")))

    def test_retry_for_what_may_pass(self):
        give_up = runner._giveup_on_permanent
        self.assertFalse(give_up(ApiError(429, text="queue full")))        # a busy gateway does clear
        self.assertFalse(give_up(ApiError(503, text="overloaded")))
        self.assertFalse(give_up(ApiError(500, text="daily_limit")))       # the marker only counts on 429
        self.assertFalse(give_up(ApiError(502)))
        self.assertFalse(give_up(TimeoutError("no status at all")))

    def test_cloud_wording(self):
        f = runner._friendly_error
        self.assertIn("Sign in again", f(ApiError(401)))
        self.assertIn("Contact support", f(ApiError(403)))
        self.assertIn("Today's usage limit", f(ApiError(402, text="daily_limit")))
        self.assertIn("Today's usage limit", f(ApiError(429, text="daily_limit")))
        self.assertTrue(f(ApiError(429, text="monthly_limit")).startswith("Usage limit reached"))
        self.assertIn("no balance left", f(ApiError(402)))
        self.assertIn("no balance left", f(ApiError(429, text="insufficient_balance")))
        self.assertIn("busy right now", f(ApiError(429, text="queue full")))
        self.assertIn("server config", f(ApiError(503, text="billing_not_configured")))
        self.assertIn("No answer from the cloud", f(ApiError(503, text="overloaded")))
        self.assertIn("No answer from the cloud", f(ApiError(500)))

    def test_unknown_errors_get_no_wording(self):
        self.assertIsNone(runner._friendly_error(ValueError("boom")))
        self.assertIsNone(runner._friendly_error(ApiError(400)))
        self.assertIsNone(runner._friendly_error(ApiError(404)))
        self.assertIsNone(runner._friendly_error(ApiError(418)))

    def test_own_key_route_names_the_cause(self):
        e = runner._explain_byok_error
        self.assertEqual(e(ApiError(401))[0], "invalid_key")
        self.assertEqual(e(ApiError(402))[0], "no_credits")
        self.assertEqual(e(ApiError(403))[0], "forbidden")
        self.assertEqual(e(ApiError(429))[0], "rate_limit")
        self.assertEqual(e(ApiError(404, text="No endpoints found matching your data policy"))[0], "model_unavailable")
        self.assertEqual(e(ApiError(403, text="no allowed providers"))[0], "model_unavailable")
        # A spending limit on the key wins over the status it came with.
        for status in (402, 403, 429):
            self.assertEqual(e(ApiError(status, text="Key limit exceeded"))[0], "key_limit", status)
        kind, text = e(ApiError(502))
        self.assertIsNone(kind)
        self.assertIn("did not answer", text)
        self.assertEqual(e(ApiError(400)), (None, None))
        self.assertEqual(e(ValueError("boom")), (None, None))
        # Every named cause comes with a sentence that says where to fix it.
        for status in (401, 402, 403, 429):
            self.assertIn("OpenRouter", e(ApiError(status))[1])

    def test_route_picks_the_wording(self):
        err = ApiError(402)
        with mock.patch.object(runner, "ROUTE", "byok"):
            kind, text = runner._explain_error(err)
            self.assertEqual(kind, "no_credits")
            self.assertIn("no credits left", text)
        with mock.patch.object(runner, "ROUTE", "cloud"):
            kind, text = runner._explain_error(err)
            self.assertIsNone(kind)
            self.assertIn("no balance left", text)
            self.assertEqual(runner._explain_error(ValueError("x")), (None, None))


class FakeClient:
    def __init__(self, fail=False):
        self.closed = 0
        self.fail = fail

    def close(self):
        self.closed += 1
        if self.fail:
            raise OSError("socket already gone")


class FakeEngine:
    def __init__(self, client, base_url="http://127.0.0.1:9/v1", api_key="k"):
        self.llm_client = client
        self.base_url = base_url
        self.api_key = api_key


class AbortCloudCalls(unittest.TestCase):
    def setUp(self):
        # Only this test's engines are in the registry while it runs.
        self._saved = list(runner._engines)
        runner._engines.clear()
        self.addCleanup(self._restore)

    def _restore(self):
        runner._engines.clear()
        for eng in self._saved:
            runner._engines.add(eng)

    def register(self, *engines):
        for eng in engines:
            runner._engines.add(eng)

    def test_stop_closes_each_client_and_later_use_raises_task_stopped(self):
        a, b = FakeEngine(FakeClient()), FakeEngine(FakeClient())
        ca, cb = a.llm_client, b.llm_client
        self.register(a, b)
        self.assertEqual(runner._abort_llm_calls(), 2)
        self.assertEqual((ca.closed, cb.closed), (1, 1))
        for eng in (a, b):
            with self.assertRaises(runner.TaskStopped):
                eng.llm_client.chat.completions.create(model="m", messages=[])
            with self.assertRaises(runner.TaskStopped):
                eng.llm_client.anything
        # A second stop has nothing left to close.
        self.assertEqual(runner._abort_llm_calls(), 0)
        self.assertEqual((ca.closed, cb.closed), (1, 1))

    def test_a_client_that_fails_to_close_does_not_keep_the_others_open(self):
        bad, good, idle = FakeEngine(FakeClient(fail=True)), FakeEngine(FakeClient()), FakeEngine(None)
        good_client = good.llm_client
        self.register(bad, good, idle)
        self.assertEqual(runner._abort_llm_calls(), 1)
        self.assertEqual(good_client.closed, 1)
        for eng in (bad, good, idle):
            self.assertIsInstance(eng.llm_client, runner._AbortedClient)

    def test_task_stopped_passes_through_except_exception(self):
        # The agent's retry loops catch Exception; a stop must not be swallowed there.
        self.assertFalse(issubclass(runner.TaskStopped, Exception))
        client = runner._AbortedClient()
        with self.assertRaises(runner.TaskStopped):
            try:
                client.chat
            except Exception:  # noqa: BLE001 - what the retry loops do
                self.fail("the stop was swallowed")

    def test_next_task_gets_working_clients_again(self):
        with_key, without_key, untouched = FakeEngine(FakeClient()), FakeEngine(FakeClient(), api_key=""), FakeEngine(FakeClient())
        self.register(with_key, without_key)
        runner._abort_llm_calls()
        self.register(untouched)
        keep = untouched.llm_client
        runner._revive_llm_clients()
        self.assertIs(untouched.llm_client, keep)                 # a live client is left alone
        self.assertIsNone(without_key.llm_client)                 # nothing to build one from
        client = with_key.llm_client
        self.addCleanup(client.close)
        self.assertEqual(str(client.base_url).rstrip("/"), "http://127.0.0.1:9/v1")
        self.assertEqual(client.api_key, "k")
        self.assertEqual(client.timeout.read, runner.LLM_TIMEOUT_S)   # not the SDK's 10 minutes
        self.assertEqual(client.timeout.connect, 15.0)
        self.assertEqual(client.max_retries, 1)

    def test_engines_that_are_gone_are_forgotten(self):
        eng = FakeEngine(FakeClient())
        self.register(eng)
        del eng
        import gc

        gc.collect()
        self.assertEqual(runner._abort_llm_calls(), 0)


class StopAwareSleep(unittest.TestCase):
    def test_sleeps_when_not_stopped(self):
        sleep = runner._interruptible_sleep(threading.Event())
        t0 = time.monotonic()
        self.assertIsNone(sleep(0.05))
        self.assertGreaterEqual(time.monotonic() - t0, 0.04)
        sleep(-5)                                                  # a negative time is no wait, not an error
        sleep("0")

    def test_raises_at_once_when_already_stopped(self):
        stop = threading.Event()
        stop.set()
        t0 = time.monotonic()
        with self.assertRaises(runner.TaskStopped):
            runner._interruptible_sleep(stop)(30)
        self.assertLess(time.monotonic() - t0, 5)

    def test_a_stop_from_another_thread_ends_a_long_wait(self):
        stop = threading.Event()
        threading.Timer(0.05, stop.set).start()
        t0 = time.monotonic()
        with self.assertRaises(runner.TaskStopped):
            runner._interruptible_sleep(stop)(30)
        self.assertLess(time.monotonic() - t0, 5)

    def test_agent_wait_code_uses_it(self):
        # What the loop does to `agent.wait`'s code before running it.
        code = runner._SLEEP_RE.sub("_jarvis_sleep(", "import time; time.sleep(8); mytime.sleep(1)")
        self.assertEqual(code, "import time; _jarvis_sleep(8); mytime.sleep(1)")
        stop = threading.Event()
        stop.set()
        with self.assertRaises(runner.TaskStopped):
            exec(code, {"_jarvis_sleep": runner._interruptible_sleep(stop)})  # noqa: S102 - test


class TaskRecord(unittest.TestCase):
    def test_done_is_reported_once(self):
        task = runner.Task("t1", "x", 5, overlay=True, fast=False)
        self.assertTrue(task.mark_done())
        self.assertFalse(task.mark_done())
        self.assertFalse(task.mark_done())

    def test_done_is_reported_once_across_threads(self):
        task = runner.Task("t1", "x", 5, overlay=True, fast=False)
        wins = []
        threads = [threading.Thread(target=lambda: wins.append(task.mark_done())) for _ in range(20)]
        for th in threads:
            th.start()
        for th in threads:
            th.join()
        self.assertEqual(wins.count(True), 1)

    def test_each_task_has_its_own_stop(self):
        a = runner.Task("a", "x", 5, overlay=True, fast=False)
        b = runner.Task("b", "x", 5, overlay=True, fast=False)
        a.stop.set()
        self.assertFalse(b.stop.is_set())
        self.assertEqual((a.steps, a.abandoned, a.thread), (0, False, None))


class Protocol(unittest.TestCase):
    def test_one_json_line_per_event_with_text_as_typed(self):
        out = io.StringIO()
        with mock.patch.object(sys, "stdout", out):
            runner.Emitter().send("step", id="t1", thought="ফাইল খুলুন", step=3)
            runner.Emitter().send("pong", busy=False)
        lines = out.getvalue().splitlines()
        self.assertEqual(len(lines), 2)
        self.assertEqual(json.loads(lines[0]), {"event": "step", "id": "t1", "thought": "ফাইল খুলুন", "step": 3})
        self.assertIn("ফাইল খুলুন", lines[0])                       # not \\u-escaped
        self.assertEqual(json.loads(lines[1]), {"event": "pong", "busy": False})

    def test_lines_from_many_threads_do_not_mix(self):
        out = io.StringIO()
        emitter = runner.Emitter()
        with mock.patch.object(sys, "stdout", out):
            threads = [threading.Thread(target=lambda n=n: [emitter.send("e", n=n, pad="x" * 200) for _ in range(20)]) for n in range(8)]
            for th in threads:
                th.start()
            for th in threads:
                th.join()
        lines = out.getvalue().splitlines()
        self.assertEqual(len(lines), 160)
        self.assertTrue(all(json.loads(line)["event"] == "e" for line in lines))

    def test_stdin_lines_off_windows_are_the_lines_of_stdin(self):
        with mock.patch.object(runner.platform, "system", lambda: "Linux"), \
                mock.patch.object(sys, "stdin", io.StringIO('{"cmd":"ping"}\n\n{"cmd":"shutdown"}\n')):
            self.assertEqual(list(runner.Runner._stdin_lines()), ['{"cmd":"ping"}\n', "\n", '{"cmd":"shutdown"}\n'])


class EmergencyCorners(unittest.TestCase):
    def setUp(self):
        saved = list(runner.pyautogui.FAILSAFE_POINTS)
        self.addCleanup(lambda: runner.pyautogui.FAILSAFE_POINTS.__setitem__(slice(None), saved))

    def test_corners_follow_the_screens(self):
        screens = dl.order([(-1920, -48, 1920, 1080, False), (0, 0, 1920, 1080, True)])
        corners = runner._set_failsafe_corners(screens)
        self.assertEqual(list(runner.pyautogui.FAILSAFE_POINTS), corners)
        self.assertNotIn((0, 0), corners)
        self.assertIn((-1920, -48), corners)

    def test_no_screen_list_keeps_the_corners_there_were(self):
        runner.pyautogui.FAILSAFE_POINTS[:] = [(0, 0), (5, 5)]
        self.assertEqual(runner._set_failsafe_corners([]), [])
        self.assertEqual(list(runner.pyautogui.FAILSAFE_POINTS), [(0, 0), (5, 5)])


def png(size=(64, 32), colour=(10, 200, 30)):
    buf = io.BytesIO()
    Image.new("RGBA", size, colour + (255,)).save(buf, format="PNG")
    return buf.getvalue()


class WaylandSharedSession(unittest.TestCase):
    """Wayland: the picture and the window list come from the one shared screen session (screen_link.py)."""

    class Link:
        def __init__(self, picture=None, error=None, alive=True, frames=True, windows=None):
            self.picture, self.error, self._alive, self.frames, self._windows = picture, error, alive, frames, windows

        def grab(self):
            if self.error:
                raise RuntimeError(self.error)
            return self.picture

        def alive(self):
            return self._alive

        def windows(self):
            if isinstance(self._windows, Exception):
                raise self._windows
            return self._windows

    def use(self, link):
        return mock.patch.object(runner, "_screen_link", link)

    def no_portal(self):
        fake = types.ModuleType("portal_screenshot")
        fake.grab = mock.Mock(side_effect=AssertionError("the Screenshot portal must not be used"))
        return mock.patch.dict(sys.modules, {"portal_screenshot": fake})

    def test_the_sessions_live_frames_are_the_picture(self):
        picture = Image.new("RGB", (30, 20), (4, 5, 6))
        with self.use(self.Link(picture)), self.no_portal():
            self.assertIs(runner._linux_screen(), picture)

    def test_a_refused_session_is_an_error_not_a_second_way_in(self):
        x11 = mock.Mock(side_effect=AssertionError("the X11 grab must not be used on Wayland"))
        with self.use(self.Link(error="the user did not allow screen control", alive=False)), self.no_portal(), \
                mock.patch.object(runner.pyautogui, "screenshot", x11):
            with self.assertRaises(RuntimeError) as cm:
                runner._linux_screen()
        self.assertIn("could not be read on this Wayland session", str(cm.exception))
        self.assertIn("did not allow", str(cm.exception))

    def test_a_session_without_frames_falls_back_to_the_screenshot_portal(self):
        fake = types.ModuleType("portal_screenshot")
        fake.grab = lambda: png()
        with self.use(self.Link(error="no live picture", frames=False)), mock.patch.dict(sys.modules, {"portal_screenshot": fake}):
            self.assertEqual(runner._linux_screen().size, (64, 32))

    def test_the_window_list_is_the_sessions(self):
        windows = [{"title": "a", "processName": "x", "minimized": False}]
        run = mock.Mock(side_effect=AssertionError("linux_windows.py must not run"))
        with self.use(self.Link(windows=windows)), mock.patch("subprocess.run", run):
            self.assertEqual(runner._linux_window_list(), windows)
        with self.use(self.Link(windows=RuntimeError("AT-SPI is not available"))):
            self.assertIsNone(runner._linux_window_list())   # unchecked: the grab fails closed


class LinuxScreenRead(unittest.TestCase):
    """_linux_screen with a stand-in portal helper: no portal and no screenshot."""

    def portal(self, grab):
        fake = types.ModuleType("portal_screenshot")
        fake.grab = grab
        return mock.patch.dict(sys.modules, {"portal_screenshot": fake})

    def test_the_portal_picture_is_used(self):
        with self.portal(lambda: png()):
            image = runner._linux_screen()
        self.assertEqual((image.mode, image.size), ("RGB", (64, 32)))
        self.assertEqual(image.getpixel((5, 5)), (10, 200, 30))

    def test_on_wayland_a_failed_portal_is_an_error_not_a_black_x11_picture(self):
        def refused():
            raise RuntimeError("the screenshot was refused")

        x11 = mock.Mock(side_effect=AssertionError("the X11 grab must not be used on Wayland"))
        with self.portal(refused), mock.patch.dict(os.environ, {"WAYLAND_DISPLAY": "wayland-0"}), \
                mock.patch.object(runner.pyautogui, "screenshot", x11):
            with self.assertRaises(RuntimeError) as cm:
                runner._linux_screen()
        self.assertIn("could not be read on this Wayland session", str(cm.exception))
        self.assertIn("the screenshot was refused", str(cm.exception))
        x11.assert_not_called()

    def test_on_plain_x11_the_x11_grab_is_the_fallback(self):
        def no_portal():
            raise RuntimeError("the desktop has no screenshot portal")

        picture = Image.new("RGB", (80, 40), (1, 2, 3))
        env = {k: v for k, v in os.environ.items() if k != "WAYLAND_DISPLAY"}
        with self.portal(no_portal), mock.patch.dict(os.environ, env, clear=True), \
                mock.patch.object(runner.pyautogui, "screenshot", lambda: picture):
            self.assertIs(runner._linux_screen(), picture)

    def test_a_broken_picture_file_counts_as_a_failed_portal(self):
        with self.portal(lambda: b"not a png"), mock.patch.dict(os.environ, {"WAYLAND_DISPLAY": "wayland-0"}):
            with self.assertRaises(RuntimeError) as cm:
                runner._linux_screen()
        self.assertIn("Wayland session", str(cm.exception))


class LinuxPrivateWindows(unittest.TestCase):
    """_linux_grab: private windows (desktop_layout.is_private) never reach the planner on Linux."""

    def setUp(self):
        runner._linux_private_cache.update(at=0.0, answer=None)
        self.addCleanup(runner._linux_private_cache.update, at=0.0, answer=None)

    def grab(self, windows, *, wayland):
        env = {"WAYLAND_DISPLAY": "wayland-0"} if wayland else {}
        picture = Image.new("RGB", (200, 100), (255, 255, 255))
        with mock.patch.object(runner, "_linux_screen", return_value=picture), \
                mock.patch.object(runner, "_linux_window_list", return_value=windows) as listed, \
                mock.patch.dict(os.environ, env, clear=False):
            if not wayland:
                os.environ.pop("WAYLAND_DISPLAY", None)
            return runner._linux_grab(), listed

    def win(self, title, app, box=(10, 10, 50, 40), minimized=False):
        x, y, w, h = box
        return {"title": title, "processName": app, "pid": 1, "active": False, "minimized": minimized, "x": x, "y": y, "width": w, "height": h}

    def test_no_private_window_sends_the_screen_as_it_is(self):
        image, _ = self.grab([self.win("notes.txt - gedit", "gedit")], wayland=True)
        self.assertEqual(image.getpixel((20, 20)), (255, 255, 255))

    def test_x11_blacks_out_the_private_windows_only(self):
        windows = [self.win("Vault - Bitwarden", "bitwarden", (10, 10, 50, 40)),
                   self.win("Mozilla Firefox Private Browsing", "firefox", (100, 50, 60, 30)),
                   self.win("notes.txt - gedit", "gedit", (0, 60, 40, 30))]
        image, _ = self.grab(windows, wayland=False)
        self.assertEqual(image.getpixel((20, 20)), (0, 0, 0))
        self.assertEqual(image.getpixel((120, 60)), (0, 0, 0))
        self.assertEqual(image.getpixel((5, 90)), (255, 255, 255))
        self.assertEqual(image.getpixel((190, 5)), (255, 255, 255))

    def test_wayland_refuses_a_private_window_on_screen(self):
        with self.assertRaises(runner.PrivateWindowShowing) as cm:
            self.grab([self.win("Vault - Bitwarden", "bitwarden")], wayland=True)
        self.assertIn("bitwarden", str(cm.exception))
        self.assertIn("Minimize or close it", str(cm.exception))

    def test_a_minimized_private_window_does_not_count(self):
        image, _ = self.grab([self.win("New Incognito Tab - Google Chrome", "chrome", minimized=True)], wayland=True)
        self.assertEqual(image.getpixel((20, 20)), (255, 255, 255))

    def test_an_unreadable_window_list_sends_nothing(self):
        for wayland in (True, False):
            runner._linux_private_cache.update(at=0.0, answer=None)
            with self.subTest(wayland=wayland), self.assertRaises(runner.PrivateWindowShowing) as cm:
                self.grab(None, wayland=wayland)
            self.assertIn("could not check it for private windows", str(cm.exception))

    def test_x11_private_window_without_a_place_is_refused(self):
        with self.assertRaises(runner.PrivateWindowShowing):
            self.grab([self.win("KeePassXC", "keepassxc", (0, 0, 0, 0))], wayland=False)

    def test_the_check_is_kept_for_a_moment(self):
        with mock.patch.object(runner, "_linux_window_list", return_value=[]) as listed:
            runner._linux_private_windows()
            runner._linux_private_windows()
        self.assertEqual(listed.call_count, 1)

    def test_the_window_list_helper_failing_is_none(self):
        done = types.SimpleNamespace(stdout=json.dumps({"ok": False, "error": "no bus"}) + "\n")
        with mock.patch("subprocess.run", return_value=done):
            self.assertIsNone(runner._linux_window_list())
        with mock.patch("subprocess.run", side_effect=FileNotFoundError("/usr/bin/python3")):
            self.assertIsNone(runner._linux_window_list())
        ok = types.SimpleNamespace(stdout=json.dumps({"ok": True, "windows": [{"title": "a"}]}) + "\n")
        with mock.patch("subprocess.run", return_value=ok):
            self.assertEqual(runner._linux_window_list(), [{"title": "a"}])


class Tesseract(unittest.TestCase):
    def test_path_from_the_environment_is_given_to_pytesseract(self):
        try:
            import pytesseract
        except Exception as err:  # noqa: BLE001
            self.skipTest(f"pytesseract not importable: {err}")
        exe = os.path.join("opt", "tess", "tesseract")
        saved = pytesseract.pytesseract.tesseract_cmd
        self.addCleanup(setattr, pytesseract.pytesseract, "tesseract_cmd", saved)
        env = {k: v for k, v in os.environ.items() if k != "TESSDATA_PREFIX"}
        with mock.patch.object(runner, "TESSERACT", exe), mock.patch.dict(os.environ, env, clear=True):
            runner._configure_tesseract()
            self.assertEqual(pytesseract.pytesseract.tesseract_cmd, exe)
            self.assertEqual(os.environ["TESSDATA_PREFIX"], os.path.join("opt", "tess", "tessdata"))
        # A language folder the user set themselves is not overwritten.
        with mock.patch.object(runner, "TESSERACT", exe), mock.patch.dict(os.environ, {"TESSDATA_PREFIX": "mine"}):
            runner._configure_tesseract()
            self.assertEqual(os.environ["TESSDATA_PREFIX"], "mine")

    def test_no_path_changes_nothing(self):
        try:
            import pytesseract
        except Exception as err:  # noqa: BLE001
            self.skipTest(f"pytesseract not importable: {err}")
        before = pytesseract.pytesseract.tesseract_cmd
        with mock.patch.object(runner, "TESSERACT", ""):
            runner._configure_tesseract()
        self.assertEqual(pytesseract.pytesseract.tesseract_cmd, before)


if __name__ == "__main__":
    unittest.main()
