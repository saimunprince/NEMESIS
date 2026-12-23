"""The screen ready when a turn starts: `[screen] prefetch` (docs/FREEFALL_AUDIT.md F14, prefetch.py).

Off by default. The hands are tests/test_screen_speed.py's stand-in (the real Hands.grab / shot_of over
a generated desktop picture), here with a grab that takes a set time and runs off the event loop as
the real hands' pool does: no real screen, mouse or keyboard, no model, no network. What is tested:
off changes nothing; on, the brain's first whole-screen look is made from the background grab and is
sooner; a stale grab (too old, another window in front, a stop, an action, another screen asked) is
thrown away; the checks still compare with the picture the brain was shown; and agent.py takes no grab
when screen use is not allowed for the turn.
"""

from __future__ import annotations

import asyncio
import time
import types
import unittest

from PIL import ImageDraw

from jarvis_voice import action_checks as ac
from jarvis_voice import prefetch
from jarvis_voice.agent import AgentBrain
from jarvis_voice.config import OPENING_CUE_PREFIX, ScreenLimits
from jarvis_voice.screen import ScreenTools
from tests.test_eyes import FakeFinder
from tests.test_screen_checks import Turn, checks_of
from tests.test_screen_speed import SpeedHands, pictures
from tests.test_screens import text

OTHER = ac.WindowInfo(hwnd=200, title="Inbox - Mail", cls="Mail", exe="C:\\Mail\\mail.exe")


class SlowHands(SpeedHands):
    """A grab that takes `grab_secs`, and a pool off the event loop, like the real hands."""

    def __init__(self, grab_secs: float = 0.0) -> None:
        super().__init__()
        self.grab_secs = grab_secs

    async def run(self, fn, *args, **kwargs):
        return await asyncio.to_thread(fn, *args, **kwargs)

    def _grab(self, area):
        if self.grab_secs:
            time.sleep(self.grab_secs)
        return super()._grab(area)


def make(*, grab_secs: float = 0.0, **limits):
    hands = SlowHands(grab_secs)
    events: list[tuple[str, dict]] = []
    base = dict(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0)
    tools = ScreenTools(
        aim="claude", hands=hands, limits=ScreenLimits(**{**base, **limits}),
        emit=lambda event, **fields: events.append((event, fields)), finder=FakeFinder(),
    )
    tools.bind(Turn())
    return hands, tools, events


async def grabbed(tools) -> None:
    """Until the background grab has finished (or there is none)."""
    task = tools._prefetch._task  # noqa: SLF001
    while task is not None and not task.done():
        await asyncio.sleep(0.005)


def kinds(hands) -> list[str]:
    return [call[0] for call in hands.calls]


class DefaultsTests(unittest.TestCase):
    def test_off_by_default_in_code_and_in_the_shipped_settings_file(self) -> None:
        from jarvis_voice import config

        self.assertIs(ScreenLimits().prefetch, False)
        self.assertEqual(ScreenLimits().prefetch_max_age_ms, 1500)
        shipped = config._file_settings().screen_limits  # noqa: SLF001
        self.assertIs(shipped.prefetch, False)
        self.assertEqual(shipped.prefetch_max_age_ms, 1500)

    def test_off_takes_no_grab_and_the_look_is_the_old_capture(self) -> None:
        hands, tools, events = make()

        async def go():
            self.assertFalse(tools.prefetch())
            await asyncio.sleep(0.05)
            return await tools.call("screenshot", {})

        result = asyncio.run(go())
        self.assertFalse(result["is_error"])
        self.assertEqual(kinds(hands), ["capture"])
        self.assertEqual(hands.grabs, 1)


class UseTests(unittest.TestCase):
    def test_the_first_look_is_made_from_the_background_grab(self) -> None:
        hands, tools, events = make(prefetch=True)

        async def go():
            self.assertTrue(tools.prefetch())
            await asyncio.sleep(0.05)
            self.assertEqual(events, [])          # nothing is shown or sent by the grab itself
            return await tools.call("screenshot", {})

        result = asyncio.run(go())
        self.assertFalse(result["is_error"])
        self.assertEqual(kinds(hands), [])         # no second grab: the prefetch IS the picture
        self.assertEqual(hands.grabs, 1)
        self.assertEqual([p.size for p in pictures(result)], [(1366, 768)])
        self.assertEqual(tools._prefetch.stats.used, 1)  # noqa: SLF001
        # The brain's last look is that grab: the checks compare with what it was really shown.
        self.assertIsNotNone(tools._seen)  # noqa: SLF001
        self.assertEqual(tools._seen_focus, hands.window)  # noqa: SLF001

    def test_the_picture_is_the_same_as_a_new_capture(self) -> None:
        hands, tools, _events = make(prefetch=True)
        plain_hands, plain, _ = make()

        async def look(t, start):
            if start:
                t.prefetch()
                await asyncio.sleep(0.02)
            return await t.call("screenshot", {})

        a = pictures(asyncio.run(look(tools, True)))[0]
        b = pictures(asyncio.run(look(plain, False)))[0]
        self.assertEqual(a.tobytes(), b.tobytes())

    def test_used_once_the_next_look_grabs_anew(self) -> None:
        hands, tools, _events = make(prefetch=True)

        async def go():
            tools.prefetch()
            await tools.call("screenshot", {})
            await tools.call("screenshot", {})

        asyncio.run(go())
        self.assertEqual(kinds(hands), ["capture"])
        self.assertEqual(hands.grabs, 2)

    def test_a_grab_still_running_is_waited_for_not_doubled(self) -> None:
        hands, tools, _events = make(prefetch=True, grab_secs=0.1)

        async def go():
            tools.prefetch()
            await asyncio.sleep(0.01)              # the brain asks while the grab is still running
            return await tools.call("screenshot", {})

        result = asyncio.run(go())
        self.assertFalse(result["is_error"])
        self.assertEqual(hands.grabs, 1)
        self.assertEqual(kinds(hands), [])

    def test_the_fresh_check_still_refuses_after_a_change_since_the_prefetched_picture(self) -> None:
        hands, tools, events = make(prefetch=True)

        async def go():
            tools.prefetch()
            await tools.call("screenshot", {})
            ImageDraw.Draw(hands.image).rectangle((760, 400, 1160, 680), fill=(250, 250, 250), outline=(0, 0, 0))
            return await tools.call("left_click", {"coordinate": [683, 384]})

        result = asyncio.run(go())
        self.assertTrue(result["is_error"])
        self.assertIn("NOT DONE", text(result))
        self.assertEqual([c[0] for c in hands.calls if c[0] == "click"], [])
        self.assertEqual([c["ok"] for c in checks_of(events, "fresh")][-1:], [False])


class StaleTests(unittest.TestCase):
    def _dropped(self, tools) -> dict:
        return dict(tools._prefetch.stats.dropped)  # noqa: SLF001

    def _look_after(self, between, **limits):
        hands, tools, events = make(prefetch=True, **limits)

        async def go():
            self.assertTrue(tools.prefetch())
            await grabbed(tools)
            between(hands, tools)
            await asyncio.sleep(0.0)
            return await tools.call("screenshot", {})

        result = asyncio.run(go())
        self.assertFalse(result["is_error"])
        self.assertEqual(kinds(hands), ["capture"])   # a new grab, as without the setting
        return tools

    def test_too_old_is_thrown_away(self) -> None:
        tools = self._look_after(lambda h, t: time.sleep(0.12), prefetch_max_age_ms=60)
        self.assertEqual(self._dropped(tools), {"too old": 1})

    def test_another_window_in_front_is_thrown_away(self) -> None:
        tools = self._look_after(lambda h, t: setattr(h, "window", OTHER))
        self.assertEqual(list(self._dropped(tools)), ["another window is in front (or it cannot be read)"])

    def test_a_window_that_cannot_be_read_is_thrown_away(self) -> None:
        tools = self._look_after(lambda h, t: setattr(h, "window", None))
        self.assertEqual(list(self._dropped(tools)), ["another window is in front (or it cannot be read)"])

    def test_a_stop_in_between_throws_it_away(self) -> None:
        tools = self._look_after(lambda h, t: t.stop())
        self.assertEqual(self._dropped(tools), {"stopped": 1})

    def test_an_action_since_throws_it_away(self) -> None:
        tools = self._look_after(lambda h, t: setattr(t, "_acted_at", time.monotonic()))
        self.assertEqual(self._dropped(tools), {"the hands acted since": 1})

    def test_one_screen_asked_throws_it_away(self) -> None:
        hands, tools, _events = make(prefetch=True)

        async def go():
            tools.prefetch()
            await grabbed(tools)
            # The look for one screen of several: its region is not the whole desktop.
            return await tools._take_prefetch(tools._epoch, (0, 0, 960, 1080))  # noqa: SLF001

        self.assertIsNone(asyncio.run(go()))
        self.assertEqual(self._dropped(tools), {"one screen asked": 1})

    def test_screens_changed_since_the_grab_throws_it_away(self) -> None:
        hands, tools, _events = make(prefetch=True)

        async def go():
            tools.prefetch()
            await grabbed(tools)
            tools._screens = []  # noqa: SLF001 - the desktop's bounds now differ from the grab's area
            return await tools._take_prefetch(tools._epoch, None)  # noqa: SLF001

        self.assertIsNone(asyncio.run(go()))
        self.assertEqual(self._dropped(tools), {"the screens changed": 1})
        self.assertEqual(tools._prefetch.stats.used, 0)  # noqa: SLF001

    def test_the_window_changing_during_the_grab_keeps_nothing(self) -> None:
        hands, tools, _events = make(prefetch=True)
        hands.on_read = lambda h: setattr(h, "window", OTHER)   # during the grab

        async def go():
            tools.prefetch()
            await grabbed(tools)
            hands.on_read = None
            return await tools.call("screenshot", {})

        asyncio.run(go())
        self.assertEqual(kinds(hands), ["capture"])
        self.assertEqual(self._dropped(tools), {"no grab": 1})

    def test_the_end_of_the_turn_drops_it(self) -> None:
        hands, tools, _events = make(prefetch=True)

        async def go():
            tools.prefetch()
            await grabbed(tools)
            tools.turn_ended(aborted=False)
            self.assertFalse(tools._prefetch.pending)  # noqa: SLF001

        asyncio.run(go())
        self.assertEqual(self._dropped(tools), {"turn ended": 1})


class NotTakenTests(unittest.TestCase):
    def test_not_while_the_user_holds_the_mouse_or_the_emergency_stop_holds_or_work_runs(self) -> None:
        from jarvis_voice import hands as hands_mod

        async def go():
            _h, tools, _e = make(prefetch=True)
            tools._halt = True  # noqa: SLF001
            self.assertFalse(tools.prefetch())
            _h, tools, _e = make(prefetch=True)
            tools._active = True  # noqa: SLF001
            self.assertFalse(tools.prefetch())
            _h, tools, _e = make(prefetch=True)
            hands_mod.latch_stop()
            try:
                self.assertFalse(tools.prefetch())
            finally:
                hands_mod.release_stop()
            self.assertTrue(tools.prefetch())

        asyncio.run(go())

    def test_not_without_a_window_reader(self) -> None:
        hands, tools, _events = make(prefetch=True)
        hands.foreground = None
        self.assertFalse(tools.prefetch_on())


class FakeScreen:
    def __init__(self, on: bool = True) -> None:
        self.on = on
        self.started = 0

    def prefetch_on(self) -> bool:
        return self.on

    def prefetch(self) -> bool:
        self.started += 1
        return True


def agent(*, persona=(), skills=None, env=None, screen=None):
    fake = types.SimpleNamespace(
        _screen=screen or FakeScreen(), _closed=False, _active_skills=skills or {},
        _config=types.SimpleNamespace(persona_tools=tuple(persona), env=env or {}, voice=True),
    )
    fake._speaker_channel = lambda: "voice"
    return fake


def ask(fake, line="what is on my screen", *, mid_job=False, retry=False) -> bool:
    return AgentBrain._prefetch_screen(fake, line, mid_job=mid_job, retry=retry)


OLLAMA_LAN = {"ANTHROPIC_AUTH_TOKEN": "ollama", "ANTHROPIC_BASE_URL": "http://192.168.10.41:11434"}


class AgentGateTests(unittest.TestCase):
    def test_a_users_own_line_with_screen_allowed_starts_a_grab(self) -> None:
        fake = agent()
        self.assertTrue(ask(fake))
        self.assertEqual(fake._screen.started, 1)

    def test_setting_off_or_no_screen_tools_takes_nothing(self) -> None:
        fake = agent(screen=FakeScreen(on=False))
        self.assertFalse(ask(fake))
        self.assertEqual(fake._screen.started, 0)
        fake = agent()
        fake._screen = None
        self.assertFalse(ask(fake))

    def test_not_for_running_work_a_retry_or_a_cue(self) -> None:
        for kwargs in ({"mid_job": True}, {"retry": True}, {"line": OPENING_CUE_PREFIX + " hello"}):
            fake = agent()
            self.assertFalse(ask(fake, **kwargs), kwargs)
            self.assertEqual(fake._screen.started, 0)

    def test_local_only_takes_none_for_a_cloud_brain_but_does_for_a_local_one(self) -> None:
        from jarvis_voice import local_only

        local_only.set_active(True)
        try:
            cloud = agent()
            self.assertFalse(ask(cloud))
            self.assertEqual(cloud._screen.started, 0)
            outside = agent(env={"ANTHROPIC_AUTH_TOKEN": "ollama", "ANTHROPIC_BASE_URL": "https://ollama.example.com"})
            self.assertFalse(ask(outside))
            self.assertTrue(ask(agent(env=OLLAMA_LAN)))
        finally:
            local_only.set_active(False)

    def test_people_on_takes_none(self) -> None:
        from jarvis_voice import identity_gate

        gate = identity_gate.GATE
        was = (gate._on, gate._enforce)  # noqa: SLF001
        gate._on = True  # noqa: SLF001
        try:
            fake = agent()
            self.assertFalse(ask(fake))
            self.assertEqual(fake._screen.started, 0)
        finally:
            gate._on, gate._enforce = was  # noqa: SLF001

    def test_a_character_or_skill_without_the_screen_takes_none(self) -> None:
        self.assertFalse(ask(agent(persona=("memory",))))
        self.assertTrue(ask(agent(persona=("screen",))))
        self.assertFalse(ask(agent(skills={"weekly": ["files"]})))
        self.assertTrue(ask(agent(skills={"weekly": ["screen"]})))

    def test_floor_line_not_yet_ruled_for_the_assistant_takes_none(self) -> None:
        # The review's repro (f14review/test_floor_repro.py): what _send_turn sets in floor mode.
        fake = agent()
        fake._config.floor = True
        fake._awaiting = True
        self.assertFalse(ask(fake, "ami bhabchi kal bazar jabo"), "prefetch grabbed the screen for a line that may not be for the assistant")
        self.assertEqual(fake._screen.started, 0)


class RefusalTests(unittest.TestCase):
    def test_every_reason(self) -> None:
        ok = dict(mid_job=False, cue=False, retry=False, local_only=False, local_brain=False, people=False, screen_allowed=True)
        self.assertEqual(prefetch.refusal(**ok), "")
        self.assertEqual(prefetch.refusal(**{**ok, "local_only": True, "local_brain": True}), "")
        for key, value in (("mid_job", True), ("cue", True), ("retry", True), ("local_only", True), ("people", True),
                           ("screen_allowed", False), ("undecided", True), ("nothing_heard", True)):
            self.assertTrue(prefetch.refusal(**{**ok, key: value}), key)


class SavingTests(unittest.TestCase):
    """The saving on the stand-in: a grab of 100 ms (a first value near the audit's 70-120 ms, not measured on
    a real desktop) and a brain that asks for its first look 150 ms after the line went in."""

    def _first_look(self, on: bool) -> float:
        _hands, tools, _events = make(prefetch=on, grab_secs=0.1)

        async def go():
            tools.prefetch()
            await asyncio.sleep(0.15)
            start = time.monotonic()
            await tools.call("screenshot", {})
            return time.monotonic() - start

        return asyncio.run(go())

    def test_the_first_look_is_sooner_by_about_one_grab(self) -> None:
        off = min(self._first_look(False) for _ in range(3))
        on = min(self._first_look(True) for _ in range(3))
        self.assertGreaterEqual(off, 0.1)
        self.assertLess(on, off - 0.07)


if __name__ == "__main__":
    unittest.main()


class TurnScreen(FakeScreen):
    """FakeScreen as the agent holds it for a whole turn: records the screen lock opening."""

    def __init__(self) -> None:
        super().__init__()
        self.opened: list[str] = []

    def bind(self, _brain) -> None:
        pass

    def user_spoke(self, line: str) -> None:
        self.opened.append(line)

    def __getattr__(self, _name):  # any other screen call made during a turn: a no-op
        return lambda *_a, **_k: None


class TurnClient:
    async def query(self, _text) -> None:
        pass


class ThroughTheTurnTests(unittest.TestCase):
    """Through `_send_turn` / `_floor_decided` (not `_prefetch_screen` alone): floor (stay-quiet) mode takes
    no grab until the brain rules the words were for the assistant (the 19 Dec owner rule: screen work only
    in a turn the user started), and a line with no clear speech takes none."""

    def setUp(self) -> None:
        import os
        import tempfile
        from unittest import mock

        from jarvis_voice import agent as agent_module
        from jarvis_voice.agent import AgentConfig

        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": tempfile.mkdtemp()})
        env.start()
        self.addCleanup(env.stop)
        audit = mock.patch.object(agent_module, "audit", lambda *_a, **_k: None)
        audit.start()
        self.addCleanup(audit.stop)
        self.config = lambda floor: AgentConfig(
            model="m", system_prompt="s", env={}, cwd=".", voice=True, memory_dir=tempfile.mkdtemp() + os.sep, floor=floor,
        )

    def brain(self, *, floor: bool):
        async def listener(_kind, _payload=None) -> None:
            pass

        screen = TurnScreen()
        brain = AgentBrain(self.config(floor), listener=listener, screen=screen)
        brain._client = TurnClient()
        return brain, screen

    def turn(self, brain, line: str) -> None:
        asyncio.run(brain._send_turn(brain._client, line, line=line, mid_job=False))

    def test_without_floor_a_users_line_grabs_at_once(self) -> None:
        brain, screen = self.brain(floor=False)
        self.turn(brain, "what is on my screen")
        self.assertEqual(screen.started, 1)

    def test_floor_takes_no_grab_before_the_words_are_ruled_for_the_assistant(self) -> None:
        brain, screen = self.brain(floor=True)
        self.turn(brain, "ami bhabchi kal bazar jabo")  # room talk: the brain has not decided yet
        self.assertEqual(screen.started, 0, "prefetch grabbed the screen for a line that may not be for the assistant")
        self.assertEqual(screen.opened, [])

    def test_floor_quiet_verdict_never_grabs(self) -> None:
        brain, screen = self.brain(floor=True)
        self.turn(brain, "ami bhabchi kal bazar jabo")
        asyncio.run(brain._floor_decided("quiet", "other"))
        self.assertEqual(screen.started, 0)
        self.assertEqual(screen.opened, [])

    def test_floor_speak_verdict_opens_the_lock_then_grabs(self) -> None:
        brain, screen = self.brain(floor=True)
        self.turn(brain, "what is on my screen")
        asyncio.run(brain._floor_decided("speak"))
        self.assertEqual(screen.opened, ["what is on my screen"])
        self.assertEqual(screen.started, 1)
        asyncio.run(brain._floor_decided("speak"))  # a second verdict in the same turn grabs nothing more
        self.assertEqual(screen.started, 1)

    def test_floor_speak_for_running_work_still_takes_none(self) -> None:
        brain, screen = self.brain(floor=True)
        asyncio.run(brain._send_turn(brain._client, "and the next one", line="and the next one", mid_job=True))
        asyncio.run(brain._floor_decided("speak"))
        self.assertEqual(screen.started, 0)

    def test_a_line_with_no_clear_speech_takes_none(self) -> None:
        brain, screen = self.brain(floor=False)
        line = "..."
        self.assertTrue(brain._nothing_heard.heard(line), "the stand-in line must count as content-free")
        self.turn(brain, line)
        self.assertEqual(screen.started, 0)
