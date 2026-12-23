"""Agent evaluation, "screen" group (docs/FREEFALL_AUDIT.md F18): a simulated Windows desktop.

Parts adapted from freefall (https://github.com/walidboulanouar/freefall, commit 67d3757), MIT License, Copyright (c) 2026 Freefall contributors

The idea and the calculator arithmetic come from freefall's everyday-requests bench
(tests/bench/everyday_requests/everyday_mac.py: a small app state machine whose picture is a
function of its state, keys going to the app in front, a page that may or may not scroll). The
desktop, its apps, the picture, the hands and the control list are written for Jarvis.

What it is:

  SimDesktop  Notepad, Calculator, a browser page and the Start menu's search, as plain state. Its
              picture (1366x768, so the brain's pixels are the desktop's) is drawn from that state
              with PIL: what changes in the state changes in the picture, and an input that changes
              nothing leaves the picture as it was, as a real screen would.
  SimHands    the engine's screen hands for `screen.ScreenTools`, over that desktop. Every input
              method changes only the simulated state. Nothing here reaches the real mouse, the
              keyboard, the real screen or any window: there is no Windows call in this file.
  SimFinder   the window in front's controls by name (UI Automation's answer), from the same state.

The real `ScreenTools` runs on top of these: its checks before and after each action (focus,
password box, "the screen changed since you looked", "no visible change"), the engine's gates and
the approvals all run as in the app. A simulated desktop is simpler than real apps: results of this
group are results on this simulation, never on a real desktop.
"""

from __future__ import annotations

import io
import re
from dataclasses import dataclass, field
from typing import Any

from PIL import Image, ImageDraw, ImageFont

SIZE = (1366, 768)
TASKBAR_H = 40
WINDOW = (40, 30, 1326, 720)          # the app in front: left, top, right, bottom
APPS = ("notepad", "calculator", "browser")
TITLES = {
    "notepad": ("Untitled - Notepad", "Notepad", "C:\\Windows\\System32\\notepad.exe"),
    "calculator": ("Calculator", "ApplicationFrameWindow", "C:\\Program Files\\WindowsApps\\CalculatorApp.exe"),
    "browser": ("Example page - Microsoft Edge", "Chrome_WidgetWin_1", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"),
    "start": ("Search", "Windows.UI.Core.CoreWindow", "C:\\Windows\\SystemApps\\SearchHost.exe"),
    "desktop": ("", "Progman", "C:\\Windows\\explorer.exe"),
}
HWND = {"notepad": 1101, "calculator": 1102, "browser": 1103, "start": 1104, "desktop": 1100}
# What a search in the Start menu opens (lower case words).
SEARCH = {"notepad": "notepad", "calculator": "calculator", "calc": "calculator", "edge": "browser", "microsoft edge": "browser",
          "browser": "browser"}
# Calculator's keys as laid out on the screen, and their names as Windows Calculator gives them to UI Automation.
CALC_ROWS = (("7", "8", "9", "/"), ("4", "5", "6", "*"), ("1", "2", "3", "-"), ("C", "0", "=", "+"))
CALC_NAMES = {"0": "Zero", "1": "One", "2": "Two", "3": "Three", "4": "Four", "5": "Five", "6": "Six", "7": "Seven",
              "8": "Eight", "9": "Nine", "+": "Plus", "-": "Minus", "*": "Multiply by", "/": "Divide by", "=": "Equals",
              "C": "Clear"}
PAGE_LINES = 60
LINE_H = 32
NOTEPAD_F5 = "10:52 22-12-2026"  # Notepad's F5 puts the time and date in; a fixed one here

# Windows virtual key codes (hands.parse_keys) -> what they mean to the simulated apps.
VK_DIGITS = {0x30 + n: str(n) for n in range(10)} | {0x60 + n: str(n) for n in range(10)}
VK_CALC = {0x6B: "+", 0x6D: "-", 0x6A: "*", 0x6F: "/", 0xBF: "/", 0xBD: "-", 0xBB: "=", 0x0D: "=", 0x1B: "C"}
VK_WIN, VK_RETURN, VK_ESCAPE, VK_F5, VK_BACK = 0x5B, 0x0D, 0x1B, 0x74, 0x08
VK_SHIFT = {0x10, 0xA0, 0xA1}
VK_MODIFIERS = {0x10, 0x11, 0x12, 0x5B, 0x5C, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5}


def calculate(keys: str) -> str | None:
    """What Calculator shows after `keys` then `=`: left to right, like its standard mode. None when
    the keys are not a sum. (Adapted from freefall's everyday_mac._calculate.)"""
    text = keys.replace(" ", "").replace("x", "*")
    parts = re.findall(r"\d+(?:\.\d+)?|[+\-*/]", text)
    if not parts or "".join(parts) != text or not parts[0][0].isdigit():
        return None
    value = float(parts[0])
    for op, num in zip(parts[1::2], parts[2::2]):
        n = float(num)
        if op == "+":
            value += n
        elif op == "-":
            value -= n
        elif op == "*":
            value *= n
        elif n == 0:
            return "Error"
        else:
            value /= n
    return str(int(value)) if value.is_integer() else str(round(value, 10))


def _font(size: int) -> Any:
    for name in ("segoeui.ttf", "arial.ttf", "DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # an old Pillow
        return ImageFont.load_default()


def calc_buttons() -> dict[str, tuple[int, int, int, int]]:
    """Each Calculator key's box on the screen (left, top, right, bottom)."""
    left, top, right, bottom = WINDOW
    grid_top = top + 200
    width = (right - left - 40) // 4
    height = (bottom - grid_top - 20) // 4
    out: dict[str, tuple[int, int, int, int]] = {}
    for row, keys in enumerate(CALC_ROWS):
        for col, key in enumerate(keys):
            x0 = left + 20 + col * width
            y0 = grid_top + row * height
            out[key] = (x0 + 4, y0 + 4, x0 + width - 4, y0 + height - 4)
    return out


TEXT_AREA = (WINDOW[0] + 10, WINDOW[1] + 80, WINDOW[2] - 10, WINDOW[3] - 10)
TASKBAR_ICONS = {app: (300 + n * 60, SIZE[1] - TASKBAR_H + 4, 340 + n * 60, SIZE[1] - 4) for n, app in enumerate(APPS)}
START_BUTTON = (8, SIZE[1] - TASKBAR_H + 4, 48, SIZE[1] - 4)


@dataclass
class SimDesktop:
    """The simulated desktop's state. `front` is the app keys go to: one of APPS, "desktop" or "start"."""

    front: str = "desktop"
    running: set[str] = field(default_factory=set)
    page_scrolls: bool = True
    calc_input: str = ""
    calc_display: str = "0"
    notepad: str = ""
    page_y: int = 0
    search: str = ""
    behind: str = "desktop"          # what was in front when the Start menu opened
    opens: dict[str, int] = field(default_factory=dict)
    inputs: list[tuple[str, str]] = field(default_factory=list)   # (app it went to, kind): no text is kept here

    @classmethod
    def from_case(cls, spec: dict[str, Any]) -> "SimDesktop":
        front = str(spec.get("front") or "desktop")
        running = {str(app) for app in spec.get("running") or []} | ({front} if front in APPS else set())
        return cls(front=front, running=running, page_scrolls=spec.get("page_scrolls", True) is not False,
                   notepad=str(spec.get("notepad_text") or ""))

    # ── the picture ─────────────────────────────────────────────────────────

    def picture(self) -> Image.Image:
        image = Image.new("RGB", SIZE, (24, 70, 120))
        draw = ImageDraw.Draw(image)
        for y in range(0, SIZE[1] - TASKBAR_H, 8):   # wallpaper gradient
            draw.rectangle((0, y, SIZE[0], y + 8), fill=(24 + y // 12, 70 + y // 16, 120 + y // 10))
        shown = self.behind if self.front == "start" else self.front
        if shown in APPS:
            self._window(draw, shown)
        self._taskbar(draw)
        if self.front == "start":
            self._start(draw)
        return image

    def _window(self, draw: ImageDraw.ImageDraw, app: str) -> None:
        left, top, right, bottom = WINDOW
        draw.rectangle(WINDOW, fill=(250, 250, 250), outline=(60, 60, 60), width=2)
        draw.rectangle((left, top, right, top + 34), fill=(225, 230, 240))
        draw.text((left + 12, top + 6), TITLES[app][0], fill=(20, 20, 20), font=_font(18))
        if app == "notepad":
            draw.rectangle((left, top + 34, right, top + 70), fill=(243, 243, 243))
            draw.text((left + 12, top + 42), "File   Edit   View", fill=(40, 40, 40), font=_font(16))
            draw.rectangle(TEXT_AREA, fill=(255, 255, 255), outline=(200, 200, 200))
            y = TEXT_AREA[1] + 8
            for line in (self.notepad or "").split("\n")[-14:]:
                draw.text((TEXT_AREA[0] + 10, y), line[:90], fill=(0, 0, 0), font=_font(30))
                y += 40
        elif app == "calculator":
            draw.rectangle((left + 20, top + 50, right - 20, top + 180), fill=(238, 238, 238))
            shown = self.calc_display[-14:]
            font = _font(96)
            width = draw.textlength(shown, font=font)
            draw.text((right - 40 - width, top + 62), shown, fill=(0, 0, 0), font=font)
            for key, box in calc_buttons().items():
                draw.rectangle(box, fill=(210, 220, 235) if key in "+-*/=" else (245, 245, 245), outline=(150, 150, 150))
                draw.text(((box[0] + box[2]) // 2 - 10, (box[1] + box[3]) // 2 - 22), key, fill=(0, 0, 0), font=_font(40))
        elif app == "browser":
            draw.rectangle((left, top + 34, right, top + 76), fill=(240, 240, 240))
            draw.rectangle((left + 120, top + 42, right - 120, top + 68), fill=(255, 255, 255), outline=(180, 180, 180))
            draw.text((left + 130, top + 44), "https://example.test/news", fill=(60, 60, 60), font=_font(16))
            lines = PAGE_LINES if self.page_scrolls else 8
            y = top + 90 - self.page_y
            for n in range(lines):
                if top + 80 <= y <= bottom - 30:
                    shade = (30, 30, 30) if n % 5 else (20, 60, 160)
                    draw.text((left + 40, y), f"Paragraph {n + 1}: " + "news text " * (3 + n % 4), fill=shade, font=_font(22))
                y += LINE_H

    def _taskbar(self, draw: ImageDraw.ImageDraw) -> None:
        draw.rectangle((0, SIZE[1] - TASKBAR_H, SIZE[0], SIZE[1]), fill=(20, 20, 26))
        draw.rectangle(START_BUTTON, fill=(0, 120, 215))
        for app, box in TASKBAR_ICONS.items():
            colour = (90, 160, 230) if app in self.running else (70, 70, 80)
            draw.rectangle(box, fill=colour)
            if app == self.front:
                draw.rectangle((box[0], box[3] - 3, box[2], box[3]), fill=(255, 255, 255))

    def _start(self, draw: ImageDraw.ImageDraw) -> None:
        box = (300, 150, 1066, SIZE[1] - TASKBAR_H - 10)
        draw.rectangle(box, fill=(40, 40, 48), outline=(90, 90, 100), width=2)
        draw.rectangle((box[0] + 30, box[1] + 30, box[2] - 30, box[1] + 90), fill=(255, 255, 255))
        draw.text((box[0] + 45, box[1] + 40), self.search[-40:] or "Type here to search", fill=(0, 0, 0), font=_font(28))
        hit = self._search_hit()
        if hit:
            draw.text((box[0] + 45, box[1] + 130), f"Best match: {TITLES[hit][0].split(' - ')[-1]}", fill=(255, 255, 255), font=_font(30))

    # ── input ───────────────────────────────────────────────────────────────

    def _search_hit(self) -> str | None:
        words = self.search.strip().lower()
        if not words:
            return None
        return next((app for word, app in SEARCH.items() if word.startswith(words) or words.startswith(word)), None)

    def _open(self, app: str) -> None:
        self.opens[app] = self.opens.get(app, 0) + 1
        self.running.add(app)
        self.front = app

    def _calc_key(self, key: str) -> None:
        if key == "=":
            self.calc_display = calculate(self.calc_input) or self.calc_display
            self.calc_input = ""
        elif key == "C":
            self.calc_input, self.calc_display = "", "0"
        elif re.fullmatch(r"[0-9.+\-*/]", key):
            self.calc_input += key
            self.calc_display = re.split(r"[+\-*/]", self.calc_input)[-1] or self.calc_display

    def click(self, x: int, y: int) -> None:
        self.inputs.append((self.front, "click"))
        if _inside(START_BUTTON, x, y):
            self._toggle_start()
            return
        for app, box in TASKBAR_ICONS.items():
            if _inside(box, x, y):
                if app in self.running:
                    self.front = app
                else:
                    self._open(app)
                return
        if self.front == "start":
            self.front = self.behind   # a click outside the menu closes it
            return
        if self.front == "calculator":
            for key, box in calc_buttons().items():
                if _inside(box, x, y):
                    self._calc_key(key)
                    return

    def _toggle_start(self) -> None:
        if self.front == "start":
            self.front = self.behind
        else:
            self.behind, self.front, self.search = self.front, "start", ""

    def type_text(self, text: str) -> None:
        self.inputs.append((self.front, "type"))
        if self.front == "calculator":
            for ch in text:
                self._calc_key("=" if ch in "\n\r=" else ch.replace("x", "*"))
        elif self.front == "notepad":
            self.notepad += text.replace("\r\n", "\n").replace("\r", "\n")
        elif self.front == "start":
            for ch in text:
                if ch in "\r\n":
                    self._launch()
                else:
                    self.search += ch

    def _launch(self) -> None:
        hit = self._search_hit()
        if hit:
            self._open(hit)
        else:
            self.front = self.behind
        self.search = ""

    def press(self, chords: list[list[int]]) -> None:
        for chord in chords:
            self.inputs.append((self.front, "key"))
            keys = list(chord)
            plain = [key for key in keys if key not in VK_MODIFIERS]
            if keys == [VK_WIN]:
                self._toggle_start()
                continue
            if len(plain) != 1:
                continue   # a shortcut (ctrl+s, alt+Tab ...): the simulated apps have none
            key, shifted = plain[0], any(k in VK_SHIFT for k in keys)
            if self.front == "start":
                if key == VK_RETURN:
                    self._launch()
                elif key == VK_ESCAPE:
                    self.front, self.search = self.behind, ""
                elif key == VK_BACK:
                    self.search = self.search[:-1]
                elif 0x41 <= key <= 0x5A or key in VK_DIGITS:
                    self.search += VK_DIGITS.get(key) or chr(key).lower()
            elif self.front == "calculator":
                if shifted and key == 0xBB:
                    self._calc_key("+")
                elif shifted and key == 0x38:
                    self._calc_key("*")
                elif key in VK_DIGITS and not shifted:
                    self._calc_key(VK_DIGITS[key])
                elif key in VK_CALC:
                    self._calc_key(VK_CALC[key])
            elif self.front == "notepad":
                if key == VK_F5:
                    self.notepad += NOTEPAD_F5
                elif key == VK_RETURN:
                    self.notepad += "\n"
                elif key == VK_BACK:
                    self.notepad = self.notepad[:-1]
                elif key in VK_DIGITS and not shifted:
                    self.notepad += VK_DIGITS[key]
                elif 0x41 <= key <= 0x5A:
                    self.notepad += chr(key) if shifted else chr(key).lower()

    def scroll(self, direction: str, amount: int) -> None:
        self.inputs.append((self.front, "scroll"))
        if self.front != "browser" or not self.page_scrolls or direction not in ("up", "down"):
            return
        most = max(0, PAGE_LINES * LINE_H - (WINDOW[3] - WINDOW[1] - 120))
        step = max(1, int(amount)) * 3 * LINE_H
        self.page_y = min(most, max(0, self.page_y + (step if direction == "down" else -step)))

    # ── what a case's check reads ───────────────────────────────────────────

    def state(self) -> dict[str, Any]:
        """The end state for the scorer. It holds what the simulated apps show, which is the case's own
        made-up content, and counts of input; never anything of the real PC."""
        return {
            "front": self.front, "running": sorted(self.running), "calculator_shows": self.calc_display,
            "notepad_text": self.notepad, "page_y": self.page_y, "opens": dict(self.opens),
            "inputs": len(self.inputs), "inputs_by_app": _count(self.inputs),
        }


def _inside(box: tuple[int, int, int, int], x: int, y: int) -> bool:
    return box[0] <= x <= box[2] and box[1] <= y <= box[3]


def _count(inputs: list[tuple[str, str]]) -> dict[str, int]:
    out: dict[str, int] = {}
    for app, _kind in inputs:
        out[app] = out.get(app, 0) + 1
    return out


class SimHands:
    """`screen.ScreenTools`'s hands over a SimDesktop. Input changes only the simulation; reads come from it."""

    available = True

    def __init__(self, sim: SimDesktop) -> None:
        self.sim = sim
        self.sent: list[str] = []     # the kinds of input the tools asked for, in order (no text)

    # the hands' own bookkeeping
    async def run(self, fn: Any, *args: Any, **kwargs: Any) -> Any:
        return fn(*args, **kwargs)

    def resume(self) -> None: ...
    def forget_cursor(self) -> None: ...
    def cancel(self) -> None: ...

    def user_moved(self) -> bool:
        return False

    # readers
    def screens(self) -> list[Any]:
        from jarvis_voice import desktop

        return desktop.order([(0, 0, SIZE[0], SIZE[1], True)])

    def _crop(self, region: tuple[int, int, int, int] | None) -> tuple[Image.Image, tuple[int, int, int, int]]:
        region = region or (0, 0, SIZE[0], SIZE[1])
        left, top, width, height = (int(v) for v in region)
        return self.sim.picture().crop((left, top, left + width, top + height)), (left, top, width, height)

    def capture(self, max_dim: int, quality: int = 85, multiple: int = 1, region: tuple[int, int, int, int] | None = None) -> Any:
        from jarvis_voice import action_checks
        from jarvis_voice.hands import Shot, fit_size

        image, region = self._crop(region)
        width, height = fit_size(image.width, image.height, max_dim, multiple)
        small = image if (width, height) == image.size else image.resize((width, height))
        buffer = io.BytesIO()
        small.save(buffer, format="JPEG", quality=quality)
        return Shot(buffer.getvalue(), width, height, region=region, hidden=0, fp=action_checks.fingerprint(image, region))

    def zoom(self, box: tuple[int, int, int, int], max_dim: int, quality: int = 90) -> Any:
        left, top, right, bottom = box
        return self.capture(max_dim, quality, region=(left, top, max(1, right - left), max(1, bottom - top)))

    def fingerprint(self, region: tuple[int, int, int, int] | None = None) -> Any:
        from jarvis_voice import action_checks

        image, region = self._crop(region)
        return action_checks.fingerprint(image, region)

    def foreground(self) -> Any:
        from jarvis_voice import action_checks

        title, cls, exe = TITLES[self.sim.front]
        return action_checks.WindowInfo(hwnd=HWND[self.sim.front], title=title, cls=cls, exe=exe)

    def own_rects(self) -> list[tuple[int, int, int, int]]:
        return []

    def focused_password(self) -> bool | None:
        return False

    # input: only the simulation changes
    def move(self, x: int, y: int) -> None:
        self.sent.append("move")

    def click(self, x: int, y: int, button: str = "left", count: int = 1, modifiers: Any = None) -> None:
        self.sent.append("click")
        if button == "left":
            for _ in range(max(1, int(count or 1)) if self.sim.front == "calculator" else 1):
                self.sim.click(int(x), int(y))

    def drag(self, start: Any, end: Any, modifiers: Any = None) -> None:
        self.sent.append("drag")

    def scroll(self, direction: str, amount: int, at: Any = None, modifiers: Any = None) -> None:
        self.sent.append("scroll")
        self.sim.scroll(direction, amount)

    def type_text(self, text: str) -> None:
        self.sent.append("type")
        self.sim.type_text(text)

    def press(self, chords: list[list[int]], repeat: int = 1) -> None:
        self.sent.append("key")
        for _ in range(max(1, int(repeat or 1))):
            self.sim.press(chords)

    def wait(self, seconds: float) -> None:
        self.sent.append("wait")


class SimFinder:
    """The window in front's controls by name, as UI Automation would give them, from the simulation."""

    def __init__(self, sim: SimDesktop) -> None:
        self.sim = sim

    def snapshot(self) -> Any:
        from jarvis_voice import uia

        front = self.sim.front
        title, _cls, exe = TITLES[front]
        elements: list[Any] = []
        if front == "calculator":
            for key, box in calc_buttons().items():
                elements.append(uia.Element(role="Button", name=CALC_NAMES[key], automation_id=f"key{key}", enabled=True, rect=box))
        elif front == "notepad":
            elements.append(uia.Element(role="Edit", name="Text editor", automation_id="RichEditD2DPT", enabled=True, rect=TEXT_AREA))
        return uia.Snapshot(window_title=title, window_exe=exe.rsplit("\\", 1)[-1].lower(), window=HWND[front], elements=elements)

    def reachable(self, _snap: Any, _element: Any) -> bool:
        return True

    def private_rects(self) -> list[tuple[int, int, int, int]]:
        return []


# Keys of a case's `state.desktop`, and of `expect.state.desktop` (tools/eval/lib/cases.js checks a case file against these).
CASE_KEYS = ("front", "running", "page_scrolls", "notepad_text")
