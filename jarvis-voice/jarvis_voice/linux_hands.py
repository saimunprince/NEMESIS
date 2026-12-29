"""The screen hands on a Linux Wayland desktop (the engine's side of linux_screen_helper.py).

`hands.Hands` keeps every rule (stop, pauses, limits, the checks' fingerprints); on Linux it hands the
few things that touch the desktop to `LinuxDesk`: the screens, a grab of a region, pointer, buttons,
wheel, keys and characters, the window in front, and the controls of that window (AT-SPI).

Coordinates are the desktop's own (the portal's stream positions and sizes, "logical" pixels on a
scaled screen). Input goes to the same coordinates, so a place read off a picture is the place
clicked, at any scaling. A grab is made at the screens' real resolution (sharper on a HiDPI screen)
and covers the asked region of the desktop.

The helper runs on the system Python (PyGObject, GStreamer and AT-SPI come with the desktop). It is
started on first use; the desktop asks the user once (its own dialog), later sessions reuse the
answer. When the user ends the sharing from the desktop's indicator, the helper says so and ends;
the next action starts a new session (with the restore token: no question).

Self-healing without a popup storm: when a new session cannot start (the token no longer works and
the user did not allow it again, or the portal refused), or the desktop closed the sharing twice in
a short time, the link does not ask again for REASK_GAP_S. Every action in that time fails at once
with a plain reason for the brain, and the app gets ONE notice (event "screen_share") saying why and
what to do. The engine never answers the desktop's question by script: only the user does.

The hold is only against the brain asking again by itself. When the USER asks again for screen work
(a new line of theirs that names the screen: `user_asked_again`, called from agent.py `say`), the hold
is lifted once, so the next action may start a session and the desktop's own question can appear for
the user to answer. A brain retry in the same turn never lifts it.

What Wayland does not allow, stated so nobody assumes otherwise: the pointer cannot be read back, so
"the user took the mouse" and the screen-corner stop are not seen here. The Stop button, "ruk jao"
and the emergency stop still stop the hands.
"""

from __future__ import annotations

import json
import os
import queue
import re
import subprocess
import threading
import time
from typing import Any, Callable

from jarvis_voice import desktop
from jarvis_voice.desktop import Screen

SYSTEM_PYTHON = "/usr/bin/python3"
HELPER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "linux_screen_helper.py")
# The first start may wait for the user to answer the desktop's question.
START_TIMEOUT_S = 130.0
# The read-only helper (`--reads`: AT-SPI, no screen sharing, no question) starts at once or not at all.
READS_START_TIMEOUT_S = 10.0
CALL_TIMEOUT_S = 10.0
# A window's id on this desktop: pid * ID_STRIDE + its place among the app's windows + 1 (never 0).
ID_STRIDE = 100


def window_id(pid: Any, index: Any) -> int:
    """The id the engine gives a window AT-SPI lists (linux_windows uses the same ids)."""
    try:
        pid, index = int(pid or 0), int(index)
    except (TypeError, ValueError):
        return 0
    return pid * ID_STRIDE + index + 1 if pid > 0 and index >= 0 else 0


# After a session could not start again (or the desktop closed it twice inside this time): no new
# session, so no new question from the desktop, for this long.
REASK_GAP_S = 90.0
# The app's notice about it: at most once per this time (the same stop is one notice).
NOTICE_GAP_S = 600.0

# What the brain is told while screen control is held back (English, plain).
STOPPED_FOR_BRAIN = (
    "Screen sharing was stopped on this desktop and it was not allowed again, so the screen cannot be seen or "
    "used right now. Do not try the screen again in this turn and never try to answer the desktop's sharing "
    "question yourself. Tell the user in one short line: screen sharing was stopped; to let you use the screen, "
    "they should ask again and allow it when the desktop asks."
)
CLOSED_TWICE_FOR_BRAIN = (
    "The user stopped screen sharing from the desktop again, so the screen is not used for now. Do not try the "
    "screen again in this turn. Tell the user in one short line that you stopped using the screen, and that "
    "they can ask again when they want you to."
)

# Windows virtual-key codes (hands._VK) -> X keysyms. Letters and digits are their lower-case ASCII.
_VK_KEYSYM: dict[int, int] = {
    0x11: 0xFFE3, 0xA2: 0xFFE3, 0xA3: 0xFFE4, 0x10: 0xFFE1, 0xA0: 0xFFE1, 0xA1: 0xFFE2,
    0x12: 0xFFE9, 0xA4: 0xFFE9, 0xA5: 0xFFEA, 0x5B: 0xFFEB, 0x5C: 0xFFEC,
    0x0D: 0xFF0D, 0x1B: 0xFF1B, 0x09: 0xFF09, 0x20: 0x0020, 0x08: 0xFF08,
    0x2E: 0xFFFF, 0x2D: 0xFF63, 0x24: 0xFF50, 0x23: 0xFF57, 0x21: 0xFF55, 0x22: 0xFF56,
    0x26: 0xFF52, 0x28: 0xFF54, 0x25: 0xFF51, 0x27: 0xFF53,
    0x14: 0xFFE5, 0x90: 0xFF7F, 0x91: 0xFF14, 0x2C: 0xFF61, 0x13: 0xFF13, 0x5D: 0xFF67,
    0x6B: 0xFFAB, 0x6D: 0xFFAD, 0x6A: 0xFFAA, 0x6F: 0xFFAF, 0x6E: 0xFFAE,
    0xAF: 0x1008FF13, 0xAE: 0x1008FF11, 0xAD: 0x1008FF12, 0xB3: 0x1008FF14, 0xB0: 0x1008FF17, 0xB1: 0x1008FF16,
    0xBB: 0x003D, 0xBD: 0x002D, 0xBC: 0x002C, 0xBE: 0x002E, 0xBF: 0x002F, 0xBA: 0x003B, 0xDE: 0x0027,
    0xC0: 0x0060, 0xDC: 0x005C, 0xDB: 0x005B, 0xDD: 0x005D,
}
_VK_KEYSYM.update({0x6F + n: 0xFFBE + n - 1 for n in range(1, 25)})   # F1..F24
_VK_KEYSYM.update({0x60 + n: 0xFFB0 + n for n in range(10)})          # keypad digits
_VK_KEYSYM.update({code: code + 0x20 for code in range(0x41, 0x5B)})  # A..Z -> a..z
_VK_KEYSYM.update({code: code for code in range(0x30, 0x3A)})         # 0..9


def keysym_for_vk(code: int) -> int:
    try:
        return _VK_KEYSYM[int(code)]
    except KeyError:
        raise DeskError(f"That key cannot be pressed on this desktop (code {code}).") from None


def keyable(ch: str) -> bool:
    """Typed as a key press: printable ASCII, new line and tab (on every layout the desktop has these)."""
    return ch in "\n\t" or 0x20 <= ord(ch) <= 0x7E


def keysym_for_char(ch: str) -> int:
    """The keysym that types one character: Latin-1 keysyms are their code points, the rest Unicode keysyms."""
    if ch == "\n":
        return 0xFF0D
    if ch == "\t":
        return 0xFF09
    cp = ord(ch)
    return cp if 0x20 <= cp <= 0x7E or 0xA0 <= cp <= 0xFF else 0x01000000 + cp


class DeskError(Exception):
    """The desktop could not do it. The text goes to the brain (English)."""


def reads_supported() -> bool:
    """Can this desktop be read (window in front, focus, open windows) through AT-SPI? Linux with the
    system Python and the helper; no screen sharing is needed for these reads."""
    if os.environ.get("JARVIS_SCREEN_HANDS", "").lower() == "off":
        return False   # the tests (tests/__init__.py): what the brain gets must not depend on the desktop they run on
    try:
        from jarvis_voice import hostos

        if hostos.on_windows():
            return False
    except Exception:  # noqa: BLE001
        pass
    return os.path.exists(SYSTEM_PYTHON) and os.path.exists(HELPER)


def supported() -> bool:
    """Can this desktop give the hands a session? A Wayland session with the system Python and the helper."""
    return reads_supported() and (os.environ.get("XDG_SESSION_TYPE", "").lower() == "wayland" or bool(os.environ.get("WAYLAND_DISPLAY")))

# The app's notice, by reason (plain words for the user).
_NOTICES = {
    "revoked": "Screen sharing was stopped. To let Jarvis use the screen, ask again and allow it when the desktop asks.",
    "restart_failed": "Screen sharing was stopped and could not start again. Ask again in a moment and allow it when the desktop asks.",
    "denied": "Screen sharing was not allowed. To let Jarvis use the screen, ask again and allow it when the desktop asks.",
    "no_answer": "The desktop's screen-sharing question was not answered. Ask again and allow it when the desktop asks.",
    "closed_twice": "You stopped screen sharing, so Jarvis stopped using the screen. Ask again when you want it to.",
}


def _tell_app(fields: dict[str, Any]) -> None:
    """The app's one notice (electron voice-beta-manager.js, event "screen_share")."""
    from jarvis_voice import host

    host.emit("screen_share", **fields)


class HelperLink:
    """The helper process and its line protocol. Thread-safe; starts it again after it ended."""

    def __init__(self, python: str = SYSTEM_PYTHON, helper: str = HELPER, spawn: Any = None, reads: bool = False,
                 notify: Callable[[dict[str, Any]], None] | None = None, clock: Callable[[], float] = time.monotonic,
                 act: bool = False) -> None:
        self._python, self._helper = python, helper
        self._spawn = spawn or self._spawn_helper
        # reads: the helper without a screen-sharing session (AT-SPI reads only, no question to the user).
        self._reads = bool(reads)
        # act (with reads): the read helper also lists and uses controls by name (`--reads --act`, the X11 desk).
        self._act = bool(reads and act)
        self._start_timeout = READS_START_TIMEOUT_S if reads else START_TIMEOUT_S
        self._notify = notify or _tell_app
        self._clock = clock
        self._proc: Any = None
        self._answers: "queue.Queue[dict[str, Any]]" = queue.Queue()
        self._lock = threading.Lock()
        self.hello: dict[str, Any] = {}
        self.closed_by_desktop = 0
        self._closed_at: list[float] = []   # when the desktop ended a session (recent ones only)
        self._held_until = 0.0              # no new session (no new question) before this
        self._held_why = ""
        self._noticed_at: float | None = None

    def _spawn_helper(self) -> Any:
        env = {k: v for k, v in os.environ.items() if k not in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV", "__PYVENV_LAUNCHER__")}
        from jarvis_voice import children

        return children.track(subprocess.Popen(  # noqa: S603 - the fixed system interpreter and our own helper file
            [self._python, "-I", self._helper, "--serve", *(["--reads"] if self._reads else []), *(["--act"] if self._act else [])],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1, env=env,
        ))  # ended with the engine when the app is gone

    def _reader(self, proc: Any, answers: "queue.Queue[dict[str, Any]]") -> None:
        for line in proc.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if msg.get("event") == "closed":
                self.closed_by_desktop += 1
                self._closed_at = [*self._closed_at[-3:], self._clock()]
                continue
            answers.put(msg)
        answers.put({"ok": False, "error": "the screen helper stopped", "gone": True})

    def alive(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    @property
    def held(self) -> bool:
        """Screen control is held back for now (no new session, no new question from the desktop)."""
        return self._clock() < self._held_until

    def _hold(self, why: str, reason: str, detail: str = "") -> None:
        """No new session for REASK_GAP_S; the app hears it once (NOTICE_GAP_S)."""
        now = self._clock()
        self._held_until = now + REASK_GAP_S
        self._held_why = why
        if self._noticed_at is not None and now - self._noticed_at < NOTICE_GAP_S:
            return
        self._noticed_at = now
        message = _NOTICES.get(reason, _NOTICES["revoked"])
        try:
            self._notify({"state": "stopped", "reason": reason, "message": message, "detail": str(detail)[:200],
                          "retry_secs": round(REASK_GAP_S)})
        except Exception:  # noqa: BLE001 — a notice never breaks the hands
            pass

    def lift_hold(self) -> bool:
        """The user asked again to use the screen: the next action may start a session (and so the
        desktop may ask its question again). Once: a failure after it holds again. True = a hold was lifted.
        Takes no lock (a start may be waiting on the desktop's question); plain assignments only."""
        if not self.held and not self._closed_at:
            return False
        was_held = self.held
        self._held_until = 0.0
        self._held_why = ""
        self._closed_at = []   # the user's own ask: earlier closes no longer count as "closed twice"
        return was_held

    def _start_locked(self) -> None:
        if self.alive():
            return
        self._stop_locked()
        if self.held:
            raise DeskError(self._held_why)
        recent = [at for at in self._closed_at if self._clock() - at < REASK_GAP_S]
        if len(recent) >= 2:
            # The user keeps ending the sharing: respect it instead of starting it again and again.
            self._closed_at = []
            self._hold(CLOSED_TWICE_FOR_BRAIN, "closed_twice")
            raise DeskError(CLOSED_TWICE_FOR_BRAIN)
        after_close = bool(recent)
        try:
            self._proc = self._spawn()
        except OSError as err:
            raise DeskError(f"The screen helper did not start ({err}).") from err
        self._answers = queue.Queue()
        threading.Thread(target=self._reader, args=(self._proc, self._answers), name="jarvis-screen-link", daemon=True).start()
        try:
            hello = self._get(self._start_timeout)
        except DeskError:
            if self._reads:
                raise  # the reads helper asks the user nothing: no hold on screen sharing
            # Nobody answered the desktop's question: asking again at once would only pop it up again.
            self._hold(STOPPED_FOR_BRAIN, "no_answer", "the desktop's question was not answered in time")
            raise DeskError(STOPPED_FOR_BRAIN) from None
        if not hello.get("ready"):
            self._stop_locked()
            why = str(hello.get("error") or "screen control is not available")
            if hello.get("denied") or after_close:
                # The restore token no longer works and sharing was not allowed again (or the portal
                # refused right after the desktop ended the sharing): no re-ask storm, one notice.
                reason = ("revoked" if after_close else "denied") if hello.get("denied") else "restart_failed"
                self._hold(STOPPED_FOR_BRAIN, reason, why)
            if after_close and not hello.get("denied"):
                raise DeskError(f"{STOPPED_FOR_BRAIN} (The desktop said: {why}.)")
            if hello.get("no_pointer"):
                raise DeskError("The desktop shared the screen but not the mouse and keyboard. Ask the user to try again and, "
                                "in the desktop's question, keep \"Allow remote interaction\" on.")
            if hello.get("denied"):
                raise DeskError(f"Screen control was not allowed ({why}). Ask the user to allow it when the desktop asks, then try again.")
            raise DeskError(f"Screen control could not start: {why}.")
        self.hello = hello

    def _get(self, timeout: float) -> dict[str, Any]:
        try:
            return self._answers.get(timeout=timeout)
        except queue.Empty:
            self._stop_locked()
            raise DeskError("The screen helper did not answer in time.") from None

    def call(self, op: str, **args: Any) -> dict[str, Any]:
        with self._lock:
            for attempt in (1, 2):
                self._start_locked()
                try:
                    self._proc.stdin.write(json.dumps({"op": op, **args}) + "\n")
                    self._proc.stdin.flush()
                except (OSError, ValueError):
                    self._stop_locked()
                    if attempt == 2:
                        raise DeskError("The screen helper stopped.") from None
                    continue
                answer = self._get(CALL_TIMEOUT_S)
                if answer.get("gone"):
                    # The desktop ended the sharing (or the helper died) under this call: once more, new session.
                    self._stop_locked()
                    if attempt == 2:
                        raise DeskError("The desktop ended screen control.")
                    continue
                if not answer.get("ok"):
                    raise DeskError(str(answer.get("error") or "the desktop refused it"))
                return answer
        raise DeskError("The screen helper stopped.")

    def _stop_locked(self) -> None:
        proc, self._proc = self._proc, None
        if proc is None:
            return
        try:
            proc.stdin.close()
        except Exception:  # noqa: BLE001
            pass
        try:
            proc.wait(timeout=3)
        except Exception:  # noqa: BLE001
            try:
                proc.kill()
            except Exception:  # noqa: BLE001
                pass

    def close(self) -> None:
        with self._lock:
            self._stop_locked()


class LinuxDesk:
    """What `hands.Hands` needs from a Linux desktop, and the desk (desk.py) of a Linux machine.

    Two helper links: `link` is the screen-sharing session (pictures, input, controls by name),
    started when the hands first act; `reader` answers the reads (window in front, focus, open
    windows) through AT-SPI without a screen-sharing session, so reading never asks the user anything.
    A test gives one fake link for both."""

    positions = False   # Wayland does not say where a window or a control is

    def __init__(self, link: HelperLink | None = None, reader: HelperLink | None = None) -> None:
        self.link = link or HelperLink()
        self.reader = reader or (link if link is not None else HelperLink(reads=True))
        self._pos: tuple[int, int] | None = None

    # ── screens and pictures ───────────────────────────────────────────────

    def _streams(self) -> list[dict[str, int]]:
        if not self.link.alive():
            self.link.call("ping")
        return list(self.link.hello.get("streams") or [])

    def screens(self) -> list[Screen]:
        streams = self._streams()
        return desktop.order((s["x"], s["y"], s["width"], s["height"], i == 0) for i, s in enumerate(streams))

    def grab(self, area: tuple[int, int, int, int]) -> tuple[Any, int]:
        """The desktop region (left, top, width, height in desktop coordinates) as a picture at the screens'
        real resolution, and how many private windows were blacked out (desktop.Hidden).

        Wayland does not say where a window is: when a private window is open (in front or not, not
        minimised) the whole picture is black (fail closed), and the count says so (`whole`)."""
        from PIL import Image

        if not self.link.hello.get("frames", True) and self.link.alive():
            raise DeskError(f"Pictures of the screen are not available: {self.link.hello.get('frames_error') or 'no stream'}.")
        left, top, width, height = area
        streams = self._streams()
        parts: list[tuple[dict[str, int], Any]] = []
        scale = 1.0
        for index, s in enumerate(streams):
            if s["x"] >= left + width or s["x"] + s["width"] <= left or s["y"] >= top + height or s["y"] + s["height"] <= top:
                continue
            got = self.link.call("frame", stream=index)
            with open(got["path"], "rb") as handle:
                raw = handle.read()
            image = Image.frombytes("RGBX", (int(got["width"]), int(got["height"])), raw).convert("RGB")
            scale = max(scale, image.width / max(s["width"], 1))
            parts.append((s, image))
        if not parts:
            raise DeskError("No screen covers that part of the desktop.")
        out = Image.new("RGB", (max(1, round(width * scale)), max(1, round(height * scale))))
        for s, image in parts:
            if image.width != round(s["width"] * scale):
                image = image.resize((max(1, round(s["width"] * scale)), max(1, round(s["height"] * scale))), Image.LANCZOS)
            out.paste(image, (round((s["x"] - left) * scale), round((s["y"] - top) * scale)))
        return out, desktop.cover(out, self.private_windows(), (0, 0))

    # ── input ──────────────────────────────────────────────────────────────

    def move(self, x: int, y: int) -> None:
        self.link.call("move", x=int(x), y=int(y))
        self._pos = (int(x), int(y))

    def cursor(self) -> tuple[int, int]:
        """Where these hands last put the pointer (Wayland does not tell where it is)."""
        if self._pos is not None:
            return self._pos
        screens = self.screens()
        main = screens[0] if screens else None
        return (main.left + main.width // 2, main.top + main.height // 2) if main else (0, 0)

    def button(self, name: str, down: bool) -> None:
        self.link.call("button", button=name, down=bool(down))

    def wheel(self, direction: str) -> None:
        dx, dy = {"up": (0, 1), "down": (0, -1), "right": (1, 0), "left": (-1, 0)}[direction]
        self.link.call("scroll", dx=dx, dy=dy)

    def key(self, code: int, down: bool) -> None:
        self.link.call("key", keysym=keysym_for_vk(code), down=bool(down))

    def char(self, ch: str) -> None:
        sym = keysym_for_char(ch)
        self.link.call("key", keysym=sym, down=True)
        self.link.call("key", keysym=sym, down=False)

    def insert(self, text: str) -> None:
        """Text with no key on the keyboard layout (Bangla, emoji...): put in the focused box through AT-SPI.
        The desktop drops a key press it has no key for, so these are never sent as keys."""
        try:
            self.link.call("insert", text=text)
        except DeskError as error:
            raise DeskError(f"These characters have no key on this keyboard layout and the box in front did not take "
                            f"them directly ({error}). Write them another way (a file, or the app's own paste).") from error

    # ── the desk (desk.py): the window in front, focus, open windows (AT-SPI) ──

    def front(self) -> dict[str, Any] | None:
        """The helper's raw answer for the window in front, or None when it cannot be read."""
        try:
            return self.reader.call("front")
        except DeskError:
            return None

    def windows(self) -> list[dict[str, Any]]:
        """The helper's raw window list (linux_windows works on it). Raises DeskError."""
        return list(self.reader.call("windows").get("windows") or [])

    def front_window(self) -> Any:
        """desk.FrontWindow of the window in front, or None (nothing in front, or AT-SPI unreadable)."""
        from jarvis_voice import action_checks

        front = self.front()
        if not front or not (front.get("title") or front.get("app")):
            return None
        pid = int(front.get("pid") or 0)
        return action_checks.WindowInfo(hwnd=window_id(pid, front.get("index", -1)) or pid, title=str(front.get("title") or ""),
                                        exe=str(front.get("app") or ""), pid=pid)

    def focused(self, timeout_s: float = 0.5) -> Any:  # noqa: ARG002 - the helper call has its own time limit
        """desk.Focused: the focused control's kind and name, password flag; no box (Wayland). None = unknown."""
        from jarvis_voice import desk

        try:
            got = self.reader.call("focus")
        except DeskError:
            return None
        if not (got.get("role") or got.get("name")):
            return None
        password = got.get("password")
        return desk.Focused(str(got.get("role") or ""), " ".join(str(got.get("name") or "").split())[:80], None,
                            None if password is None else bool(password))

    def focused_password(self, timeout_s: float = 0.5) -> bool | None:  # noqa: ARG002
        """Is the focused control a password box? None = could not tell."""
        front = self.front()
        if not front:
            return None
        password = front.get("password")
        return None if password is None else bool(password)

    def open_windows(self) -> list[Any]:
        """desk.OpenWindow for every app window AT-SPI lists; no rectangles (Wayland). [] when unreadable."""
        from jarvis_voice import desk, linux_windows

        try:
            raw = self.windows()
        except DeskError:
            return []
        return [desk.OpenWindow(handle=window_id(w.get("pid"), w.get("index")), title=str(w.get("title") or ""),
                                app=str(w.get("app") or ""), pid=int(w.get("pid") or 0), rect=None, front=bool(w.get("active")),
                                minimised=bool(w.get("iconified")), shown=w.get("showing"))
                for w in raw if not linux_windows.shell_surface(w)]

    def private_windows(self) -> Any:
        """desk.PrivateWindows: every open private window is unplaced (Wayland gives no positions).

        When the window list cannot be read, the window in front is still checked; when nothing can be
        read, nothing is known (as on Windows: unknown = none known)."""
        from jarvis_voice import desk

        windows = self.open_windows()
        if not windows:
            front = self.front_window()
            if front is None:
                return desk.PrivateWindows()
            windows = [desk.OpenWindow(handle=front.hwnd, title=front.title, app=front.exe, pid=front.pid, front=True)]
        return desk.private_of(windows)

    def controls(self, limit: int) -> dict[str, Any]:
        return self.link.call("controls", max=int(limit))

    def act(self, ident: int, do: str = "press", text: str = "") -> str:
        return str(self.link.call("act", id=int(ident), do=do, text=text).get("done") or "")

    def close(self) -> None:
        self.link.close()
        if self.reader is not self.link:
            self.reader.close()


class LinuxFinder:
    """uia.Finder for a Wayland desktop: the window in front through AT-SPI.

    Wayland does not say where a window is on the screen, so a control has no desktop position
    (`positions` is False, rects are empty): a control is used through its own action instead
    (`press`), which needs no pointer and works at any scaling, on any screen."""

    positions = False

    def __init__(self, desk: LinuxDesk) -> None:
        self._desk = desk

    def snapshot(self) -> Any:
        from jarvis_voice import uia

        try:
            got = self._desk.controls(uia.MAX_ELEMENTS)
        except Exception as error:  # noqa: BLE001 — never an exception: the brain works by position instead
            return uia.Snapshot(error=f"The controls could not be read ({error}).")
        title, app = str(got.get("title") or ""), str(got.get("app") or "")
        if desktop.is_private(title, app):
            return uia.Snapshot(window_title=title, window_exe=app, error=uia.PRIVATE)
        elements = [
            uia.Element(role=str(c.get("role") or ""), name=uia.clean(c.get("name") or "", 200), automation_id=str(c.get("id") or ""),
                        enabled=bool(c.get("enabled", True)), rect=(0, 0, 0, 0), is_password=bool(c.get("password")))
            for c in got.get("controls") or []
            if str(c.get("role") or "") in uia.ACTIONABLE_ROLES
        ]
        note = str(got.get("note") or "")
        if not elements and not note:
            note = ("This app shows no controls to the accessibility service (many Electron apps and games do not); "
                    "work by position from a screenshot instead.")
        return uia.Snapshot(window_title=title, window_exe=app, window=1, elements=elements, truncated=bool(got.get("cut")), error=note or None)

    def reachable(self, snap: Any, el: Any) -> bool:
        return True

    def private_rects(self) -> list[tuple[int, int, int, int]]:
        return []

    def press(self, element: Any, action: str = "left_click") -> str:
        """Use the control: its own press / click action; a box without one takes the focus (then type)."""
        ident = int(element.automation_id or 0)
        if action != "left_click":
            raise DeskError(f"A {action.replace('_', ' ')} on a named control is not possible on this desktop; "
                            "take a screenshot and do it by position.")
        try:
            return self._desk.act(ident, "press")
        except DeskError as error:
            if "no action" not in str(error):
                raise
        return self._desk.act(ident, "focus")


_shared: LinuxDesk | None = None
_shared_lock = threading.Lock()

# Words in the user's own line that ask for the screen (English, Banglish, Bengali, Hindi/Urdu).
_SCREEN_ASK = re.compile(
    r"\b(?:screen|screens|desktop|screen ?shar\w*|share|sharing|display|monitor|mouse|cursor|click|"
    r"dekho|dekhte|dekhen|dekh)\b|স্ক্রিন|স্ক্রীন|ডেস্কটপ|শেয়ার|শেয়ার|स्क्रीन|डेस्कटॉप|اسکرین",
    re.I,
)


def asks_for_screen(line: Any) -> bool:
    """The user's line asks for screen work (it names the screen, the desktop, sharing or a click)."""
    return bool(_SCREEN_ASK.search(str(line or "")))


def user_asked_again(line: Any) -> bool:
    """A new line from the USER that asks for the screen: lift the re-ask hold once, so the desktop's
    question can appear. Never answers that question. The brain's own retries never come here.
    True = a hold was lifted. Never raises; nothing happens before the desk exists."""
    desk = _shared
    if desk is None or not asks_for_screen(line):
        return False
    try:
        lifted = desk.link.lift_hold()
    except Exception:  # noqa: BLE001 — a lift never breaks the turn
        return False
    if lifted:
        try:
            from loguru import logger

            logger.info("Screen: the user asked again for the screen — the re-ask hold is lifted once")
        except Exception:  # noqa: BLE001
            pass
    return lifted


def route(environ: dict[str, str] | None = None, which: Callable[[str], str | None] | None = None) -> tuple[str, str]:
    """Which desk the screen hands use on this Linux session, decided by the backend that answers:
    ("wayland-portal", "") through the RemoteDesktop portal, ("x11", "") through xdotool on an X11 display,
    or ("", why not) with the reason the brain and the app are told. Elsewhere ("", "")."""
    env = os.environ if environ is None else environ
    if str(env.get("JARVIS_SCREEN_HANDS", "")).lower() == "off":
        return "", "screen control is switched off for this run"
    try:
        from jarvis_voice import hostos

        if not hostos.on_linux():
            return "", ""
    except Exception:  # noqa: BLE001
        return "", ""
    if str(env.get("XDG_SESSION_TYPE", "")).lower() == "wayland" or env.get("WAYLAND_DISPLAY"):
        if reads_supported():
            return "wayland-portal", ""
        return "", f"the Wayland screen helper needs the system Python at {SYSTEM_PYTHON} with PyGObject (python3-gi)"
    from jarvis_voice import linux_x11_desk

    return linux_x11_desk.route(env, which)


def any_supported() -> bool:
    """Do the screen hands have a desk on this session (Wayland portal or X11)?"""
    return bool(route()[0])


def unavailable_reason() -> str:
    """'' when the hands have a desk here; otherwise "unavailable: <reason>" (plain English, for the brain)."""
    kind, why = route()
    if kind:
        return ""
    return f"unavailable: {why}" if why else ""


def shared_desk() -> LinuxDesk:
    """One desk for the hands and the reads: the X11 desk (xdotool + AT-SPI) on an X11 session where it
    answers, otherwise the Wayland desk (portal session + AT-SPI reads)."""
    global _shared
    with _shared_lock:
        if _shared is None:
            if route()[0] == "x11":
                from jarvis_voice import linux_x11_desk

                _shared = linux_x11_desk.X11Desk()
            else:
                _shared = LinuxDesk()
        return _shared

