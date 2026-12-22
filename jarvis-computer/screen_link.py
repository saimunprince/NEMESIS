"""The computer sidecar's way to the ONE Wayland screen session (the engine's screen helper).

On a Wayland desktop every part of Jarvis uses one RemoteDesktop + ScreenCast portal session: the
engine's `jarvis-voice/jarvis_voice/linux_screen_helper.py`. This file starts that helper on the
system Python (`--serve`). The helper itself decides: when a session is already open (the engine's
hands, or the app's robot, started it) it joins it through the session's private socket and relays;
otherwise it opens the session (the desktop asks the user once; the answer is kept as the one
restore token, `~/.local/state/jarvis/screen-hands.token`) and shares it with the others. So the
desktop asks once, there is one sharing indicator, and only one program drives the pointer.

`ScreenLink` speaks the helper's line protocol (one JSON object per line):
  start()         the hello: {"ready", "streams", "frames", ...}; raises ScreenLinkError with the reason
  call(op, ...)   one command and its answer; send(...) is call without the answer
  size()          the desktop's size in the portal's (logical) pixels
  grab()          the whole desktop as one RGB picture, from the session's live frames
  windows()       the open windows (AT-SPI), in linux_windows.py's shape

Not on Windows, X11 or macOS: those keep pyautogui and their own screenshot paths (runner.py).
"""

from __future__ import annotations

import json
import os
import subprocess
import threading
from typing import Any, Dict, List, Optional

SYSTEM_PYTHON = "/usr/bin/python3"
HERE = os.path.dirname(os.path.abspath(__file__))
# The app ships jarvis-computer/ and jarvis-voice/ side by side (dev tree and resources/ alike).
DEFAULT_HELPER = os.path.join(os.path.dirname(HERE), "jarvis-voice", "jarvis_voice", "linux_screen_helper.py")


def helper_path() -> str:
    return os.environ.get("JARVIS_SCREEN_HELPER") or DEFAULT_HELPER


class ScreenLinkError(RuntimeError):
    """The shared screen session could not be opened or joined, or a command failed."""


class ScreenLink:
    """Starts the shared helper on first use and sends it commands. Thread-safe."""

    def __init__(self, python: str = SYSTEM_PYTHON, helper: Optional[str] = None, spawn: Any = None) -> None:
        self._python = python
        self._helper = helper or helper_path()
        self._spawn = spawn or self._spawn_helper
        self._proc: Any = None
        self._lock = threading.Lock()
        self.hello: Dict[str, Any] = {}
        self.streams: List[Dict[str, int]] = []

    def _spawn_helper(self) -> Any:
        if not os.path.exists(self._python):
            raise ScreenLinkError(f"{self._python} not found")
        if not os.path.exists(self._helper):
            raise ScreenLinkError(f"the screen helper is missing ({self._helper})")
        env = {k: v for k, v in os.environ.items() if k not in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV", "__PYVENV_LAUNCHER__")}
        return subprocess.Popen(  # noqa: S603 - the fixed system interpreter and Jarvis's own helper file
            [self._python, "-I", self._helper, "--serve"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1, env=env,
        )

    def _read(self) -> Dict[str, Any]:
        while True:
            line = self._proc.stdout.readline()
            if not line:
                raise ScreenLinkError("the screen helper stopped")
            try:
                msg = json.loads(line)
            except ValueError:
                raise ScreenLinkError("the screen helper gave an unreadable answer") from None
            if isinstance(msg, dict) and msg.get("event") == "closed":
                continue   # the desktop ended the sharing: the helper's end-of-file follows
            return msg

    def alive(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    def start(self) -> Dict[str, Any]:
        """Open or join the session (the desktop may ask the user). Raises ScreenLinkError with a plain reason."""
        with self._lock:
            self._start_locked()
            return dict(self.hello)

    def _start_locked(self) -> None:
        if self.alive():
            return
        self._stop_locked()
        try:
            self._proc = self._spawn()
        except OSError as err:
            raise ScreenLinkError(f"the screen helper did not start ({err})") from err
        try:
            hello = self._read()
        except ScreenLinkError:
            self._stop_locked()
            raise
        if not hello.get("ready"):
            self._stop_locked()
            raise ScreenLinkError(str(hello.get("error") or "screen control is not available"))
        self.hello = hello
        self.streams = list(hello.get("streams") or [])

    def call(self, op: str, **args: Any) -> Dict[str, Any]:
        """One command and its answer. A helper that ended (the desktop closed the sharing, the owner
        left) is started again once: it joins or opens the session with the kept restore token."""
        with self._lock:
            for attempt in (1, 2):
                self._start_locked()
                try:
                    self._proc.stdin.write(json.dumps({"op": op, **args}) + "\n")
                    self._proc.stdin.flush()
                    answer = self._read()
                except (OSError, ValueError, ScreenLinkError) as err:
                    self._stop_locked()
                    if attempt == 2:
                        raise ScreenLinkError(f"the screen helper stopped ({err})") from err
                    continue
                if not answer.get("ok"):
                    raise ScreenLinkError(str(answer.get("error") or "the desktop refused it"))
                return answer
        raise ScreenLinkError("the screen helper stopped")

    def send(self, **cmd: Any) -> None:
        op = cmd.pop("op")
        self.call(op, **cmd)

    def size(self) -> tuple:
        """The desktop's size in pixels, from the shared screens ((0, 0) before start)."""
        if not self.streams:
            return (0, 0)
        return (max(s["x"] + s["width"] for s in self.streams), max(s["y"] + s["height"] for s in self.streams))

    @property
    def frames(self) -> bool:
        return bool(self.hello.get("frames"))

    def grab(self) -> Any:
        """The whole desktop (0, 0 to size()) as one RGB picture, at the screens' real resolution.
        Raises ScreenLinkError when the session has no frames."""
        from PIL import Image

        if not self.alive():
            self.start()
        if not self.frames:
            raise ScreenLinkError(f"no live picture of the screen ({self.hello.get('frames_error') or 'no stream'})")
        width, height = self.size()
        parts = []
        scale = 1.0
        for index, s in enumerate(self.streams):
            got = self.call("frame", stream=index)
            try:
                with open(str(got["path"]), "rb") as handle:
                    raw = handle.read()
                image = Image.frombytes("RGBX", (int(got["width"]), int(got["height"])), raw).convert("RGB")
            except (OSError, KeyError, ValueError) as err:
                raise ScreenLinkError(f"the screen picture could not be read ({err})") from err
            scale = max(scale, image.width / max(s["width"], 1))
            parts.append((s, image))
        out = Image.new("RGB", (max(1, round(width * scale)), max(1, round(height * scale))))
        for s, image in parts:
            size = (max(1, round(s["width"] * scale)), max(1, round(s["height"] * scale)))
            if image.size != size:
                image = image.resize(size, Image.LANCZOS)
            out.paste(image, (round(s["x"] * scale), round(s["y"] * scale)))
        return out

    def windows(self) -> List[Dict[str, Any]]:
        """The open windows through the session's AT-SPI reader, in linux_windows.py's shape. No positions
        (Wayland gives none). Raises ScreenLinkError."""
        got = self.call("windows").get("windows") or []
        return [{"title": str(w.get("title") or ""), "processName": str(w.get("app") or ""), "pid": int(w.get("pid") or 0),
                 "active": bool(w.get("active")), "minimized": bool(w.get("iconified")),
                 "x": 0, "y": 0, "width": 0, "height": 0}
                for w in got if isinstance(w, dict)]

    def _stop_locked(self) -> None:
        proc, self._proc = self._proc, None
        if proc is None:
            return
        try:
            proc.stdin.close()
        except Exception:  # noqa: BLE001 - already closed
            pass
        try:
            proc.wait(timeout=3)
        except Exception:  # noqa: BLE001 - did not leave on its own
            try:
                proc.kill()
            except Exception:  # noqa: BLE001 - already gone
                pass

    def close(self) -> None:
        with self._lock:
            self._stop_locked()
