"""Times each stage of one screen step (look, check, act, verify) of the engine's screen hands.

    node tools/perf/screen-loop.js [--runs 15] [--no-real] [--no-ocr] [--no-uia] [--json out.json]
    (or: <voice-runtime python> tools/perf/screen_loop.py ...)

What it runs:

  generated   the picture stages on made-up desktops (1920x1080 and 3840x2160): the two fingerprints,
              the downscale, the JPEG encode, base64, the compares, OCR of a made-up page of text.
  real        (unless --no-real) this PC's real screen, READ ONLY: the screen list, the grab, the
              private-window list, the whole `Hands.capture` and `Hands.fingerprint`, the window in
              front, the app's own windows, the focused-password read, one UI Automation read of the
              window in front, OCR of the grab. Nothing is clicked, typed, moved or saved; no picture,
              window title, control name or recognised text is printed or written: only sizes, counts
              and times.
  step        whole tool calls of `screen.ScreenTools` with stand-ins: a stand-in brain (a fixed list
              of tool calls, no model), stand-in input (clicks and typing are only written to a list)
              and a generated desktop in place of the grab. The real picture code, checks and waits
              run. Each call is timed and split into its stages: once as shipped, once with each
              speed setting of `[screen]` (quick_settle, changed_part) on, once with both.
              `--grab-ms` adds a real grab's cost to every stand-in grab (default: none).

It never sends input: the step part uses `BenchHands`, whose every input method only records the
call, and the real part calls only readers. Model time is not in any number here (there is no
model). Times are wall-clock `time.perf_counter()`; each figure is the median of `--runs` runs
with the lowest and highest beside it.

All of this file is original code written for this project.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import io
import json
import os
import platform
import statistics
import sys
import time
from dataclasses import fields
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "jarvis-voice"))

from loguru import logger  # noqa: E402
from PIL import Image, ImageDraw, ImageFont  # noqa: E402

logger.remove()   # the engine's own log lines are not part of this tool's output

from jarvis_voice import action_checks as ac  # noqa: E402
from jarvis_voice import desktop, uia  # noqa: E402
from jarvis_voice.config import ScreenLimits  # noqa: E402
from jarvis_voice.hands import Hands, fit_size  # noqa: E402
from jarvis_voice.screen import ScreenTools  # noqa: E402
from jarvis_voice.vision import frames  # noqa: E402

SIZES = ((1920, 1080), (3840, 2160))
# The [screen] speed settings this tool compares (config.ScreenLimits). All are off as shipped.
SPEED_FLAGS = ("quick_settle", "changed_part")


# ── timing ──────────────────────────────────────────────────────────────────


def timed(fn: Callable[[], Any], runs: int) -> tuple[list[float], Any]:
    """`fn` `runs` times -> (milliseconds each, the last result). One untimed run first (imports, caches)."""
    result = fn()
    out: list[float] = []
    for _ in range(runs):
        start = time.perf_counter()
        result = fn()
        out.append((time.perf_counter() - start) * 1000)
    return out, result


def stat(ms: list[float]) -> dict[str, float]:
    return {"median": round(statistics.median(ms), 2), "min": round(min(ms), 2), "max": round(max(ms), 2), "runs": len(ms)}


def show(label: str, s: dict[str, float], extra: str = "") -> None:
    print(f"  {label:<46} {s['median']:>8.2f} ms   ({s['min']:.2f} - {s['max']:.2f}){('   ' + extra) if extra else ''}")


# ── generated desktops ──────────────────────────────────────────────────────


def _font(size: int) -> Any:
    for name in ("segoeui.ttf", "arial.ttf", "DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


WORDS = ("File Edit View Insert Format Tools Table Window Help Save Open Cancel Apply Settings Search "
         "Network Display Sound Notifications Storage Privacy Update Accounts Report Total Invoice Date").split()


def generated_desktop(size: tuple[int, int], seed: int = 7) -> Image.Image:
    """A made-up desktop with real text: wallpaper gradient, windows with lines of words, a taskbar."""
    import random

    rng = random.Random(seed)
    width, height = size
    scale = min(width / 1920, height / 1080)
    image = Image.new("RGB", size, (30, 60, 110))
    draw = ImageDraw.Draw(image)
    for y in range(0, height, 4):   # a gradient, so the JPEG is not a flat colour
        draw.rectangle((0, y, width, y + 4), fill=(30 + y * 40 // height, 60 + y * 50 // height, 110 + y * 60 // height))
    font = _font(int(15 * scale))
    for _ in range(5):
        w, h = int(rng.randint(500, 900) * scale), int(rng.randint(300, 600) * scale)
        x, y = rng.randint(0, width - w), rng.randint(0, height - h - int(60 * scale))
        draw.rectangle((x, y, x + w, y + h), fill=(246, 246, 246), outline=(90, 90, 90))
        draw.rectangle((x, y, x + w, y + int(32 * scale)), fill=(222, 226, 236))
        line = y + int(44 * scale)
        while line < y + h - int(24 * scale):
            text = " ".join(rng.choice(WORDS) for _ in range(rng.randint(3, 9)))
            draw.text((x + int(14 * scale), line), text, fill=(30, 30, 30), font=font)
            line += int(24 * scale)
    draw.rectangle((0, height - int(48 * scale), width, height), fill=(20, 20, 24))
    return image


def change(image: Image.Image, box: tuple[int, int, int, int]) -> Image.Image:
    """The same desktop with a small dialog drawn at `box` (what an action's effect looks like)."""
    out = image.copy()
    draw = ImageDraw.Draw(out)
    draw.rectangle(box, fill=(252, 252, 252), outline=(0, 0, 0))
    draw.text((box[0] + 16, box[1] + 16), "Save changes?", fill=(20, 20, 20), font=_font(18))
    return out


# ── 1. picture stages on generated desktops ─────────────────────────────────


def picture_stages(runs: int, limits: ScreenLimits, ocr: bool) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for size in SIZES:
        name = f"{size[0]}x{size[1]}"
        image = generated_desktop(size)
        region = (0, 0, size[0], size[1])
        box = (size[0] // 3, size[1] // 3, size[0] // 3 + size[0] // 5, size[1] // 3 + size[1] // 5)
        after = change(image, box)
        target = fit_size(image.width, image.height, limits.max_dim)
        small = image.resize(target, Image.LANCZOS)
        print(f"\nGenerated desktop {name} (downscaled to {target[0]}x{target[1]}, JPEG quality {limits.jpeg_quality})")
        row: dict[str, Any] = {}

        def jpeg(picture: Image.Image = small) -> bytes:
            buffer = io.BytesIO()
            picture.convert("RGB").save(buffer, format="JPEG", quality=limits.jpeg_quality)
            return buffer.getvalue()

        data = jpeg()
        fp_a, fp_b = ac.fingerprint(image, region), ac.fingerprint(after, region)
        fr_a, fr_b = frames.fingerprint(image, region), frames.fingerprint(after, region)
        stages: list[tuple[str, Callable[[], Any]]] = [
            ("fingerprint for the checks (160x90)", lambda: ac.fingerprint(image, region)),
            ("fingerprint for live frames (192x108)", lambda: frames.fingerprint(image, region)),
            ("downscale (LANCZOS)", lambda: image.resize(target, Image.LANCZOS)),
            ("JPEG encode of the downscaled picture", jpeg),
            ("base64 of the JPEG", lambda: base64.b64encode(data)),
            ("checks' compare of two fingerprints", lambda: ac.compare(fp_a, fp_b, targets=((box[0] + 5, box[1] + 5),))),
            ("live frames' compare (grid + boxes)", lambda: frames.compare(fr_a, fr_b)),
            ("live frames' compare, boxes tightened", lambda: frames.compare(fr_a, fr_b, full_before=image, full_after=after)),
        ]
        for label, fn in stages:
            ms, _ = timed(fn, runs)
            row[label] = stat(ms)
            show(label, row[label])
        row["jpeg_bytes"] = len(data)
        print(f"  {'JPEG size of the whole picture':<46} {len(data):>8} bytes")

        # The changed part plus a small overview, in place of the whole picture (frames.changed_part).
        small_after = after.resize(target, Image.LANCZOS)
        ms, part = timed(lambda: frames.changed_part(small, small_after), runs)
        row["changed part: find the box (two downscaled pictures)"] = stat(ms)
        show("changed part: find the box", row["changed part: find the box (two downscaled pictures)"])
        if part is not None:
            def part_pictures() -> int:
                crop = small_after.crop(part)
                overview = small_after.resize(frames.overview_size(*small_after.size), Image.BILINEAR)
                return len(jpeg(crop)) + len(jpeg(overview))

            ms, size_bytes = timed(part_pictures, runs)
            row["changed part: crop + overview, encoded"] = stat(ms)
            row["changed_part_bytes"] = size_bytes
            row["changed_part_box"] = list(part)
            show("changed part: crop + overview, encoded", row["changed part: crop + overview, encoded"],
                 f"{size_bytes} bytes ({size_bytes * 100 // len(data)} % of the whole), part {part[2] - part[0]}x{part[3] - part[1]}")
        if ocr:
            row.update(ocr_stage(image, runs))
        out[name] = row
    return out


def ocr_stage(image: Image.Image, runs: int) -> dict[str, Any]:
    from jarvis_voice.vision import ocr as ocr_mod

    engine, why = ocr_mod.best_engine()
    if engine is None:
        print(f"  OCR: not available on this PC ({why})")
        return {"ocr": {"available": False, "why": why}}
    try:
        ms, result = timed(lambda: engine.recognize(image), max(3, runs // 3))
    except Exception as error:  # noqa: BLE001 - a benchmark reports, it does not stop
        print(f"  OCR: failed ({type(error).__name__})")
        return {"ocr": {"available": False, "why": type(error).__name__}}
    s = stat(ms)
    words = sum(len(line.words) or len(line.text.split()) for line in result.lines)
    show(f"OCR ({result.engine})", s, f"{len(result.lines)} lines, {words} words")
    return {"ocr": {"available": True, "engine": result.engine, "lines": len(result.lines), "words": words, **s}}


# ── 2. this PC's real screen: readers only ──────────────────────────────────


def real_stages(runs: int, limits: ScreenLimits, with_uia: bool, with_ocr: bool) -> dict[str, Any]:
    hands = Hands()
    if not hands.available:
        print("\nReal screen: skipped (the screen hands work on Windows only).")
        return {"skipped": "not Windows"}
    row: dict[str, Any] = {}

    def on_hands(fn: Callable[..., Any], *args: Any) -> Callable[[], Any]:
        # The hands' own thread: per-monitor DPI aware, as in the engine.
        return lambda: hands._pool.submit(fn, *args).result()  # noqa: SLF001 - the same thread the engine uses

    screens = on_hands(hands.screens)()
    area = desktop.bounds(screens)
    print(f"\nReal screen, read only: {len(screens)} screen(s), desktop {area[2]}x{area[3]} "
          f"({', '.join(f'{s.width}x{s.height}' for s in screens)})")
    row["screens"] = [[s.width, s.height] for s in screens]
    row["desktop"] = [area[2], area[3]]
    from PIL import ImageGrab

    def raw_grab() -> Any:
        left, top, width, height = area
        return ImageGrab.grab(bbox=(left, top, left + width, top + height), all_screens=True)

    stages: list[tuple[str, Callable[[], Any]]] = [
        ("screen list (EnumDisplayMonitors)", on_hands(hands.screens)),
        ("grab of the whole desktop (ImageGrab)", on_hands(raw_grab)),
        ("private-window list (EnumWindows)", on_hands(desktop.private_windows)),
        ("Hands.capture: grab + fingerprint + scale + JPEG", on_hands(hands.capture, limits.max_dim, limits.jpeg_quality)),
        ("Hands.fingerprint: grab + fingerprint", on_hands(hands.fingerprint)),
        ("window in front (title, class, exe)", on_hands(hands.foreground)),
        ("the app's own visible windows", on_hands(hands.own_rects)),
        ("user moved the mouse? (cursor read)", on_hands(hands.user_moved)),
        ("focused box is a password box? (UI Automation)", hands.focused_password),
    ]
    for label, fn in stages:
        try:
            ms, result = timed(fn, runs)
        except Exception as error:  # noqa: BLE001
            print(f"  {label:<46} failed ({type(error).__name__})")
            row[label] = {"failed": type(error).__name__}
            continue
        row[label] = stat(ms)
        extra = ""
        if label.startswith("Hands.capture"):
            extra = f"{result.width}x{result.height}, {len(result.data)} bytes, {result.hidden} private window(s) blacked out"
            row["capture_bytes"] = len(result.data)
        show(label, row[label], extra)
    if with_uia:
        finder = uia.WindowsFinder()
        ms, snap = timed(finder.snapshot, max(3, runs // 3))
        row["UI Automation read of the window in front"] = {**stat(ms), "controls": len(snap.elements), "truncated": snap.truncated}
        show("UI Automation read of the window in front", stat(ms),
             f"{len(snap.elements)} controls{', cut short' if snap.truncated else ''}{', private or unreadable' if snap.error else ''}")
    if with_ocr:
        image = on_hands(hands._grab, area)()[0]  # noqa: SLF001 - private windows already blacked out
        row.update({"real_" + k: v for k, v in ocr_stage(image, runs).items()})
        del image
    hands._pool.shutdown(wait=True)  # noqa: SLF001
    return row


# ── 3. whole tool calls with stand-ins ──────────────────────────────────────


class BenchHands(Hands):
    """The real picture code over a generated desktop; every input method only records the call.

    Nothing here reaches the mouse, the keyboard or the real screen: `_grab` gives the generated
    picture, the readers give fixed answers, and an input changes the picture `effect_ms` later
    (as an app that takes a moment to react).
    """

    def __init__(self, size: tuple[int, int], effect_ms: float) -> None:
        super().__init__()
        self.available = True
        self.size = size
        self.picture = generated_desktop(size)
        self.pending: tuple[float, Image.Image] | None = None
        self.effect_ms = effect_ms
        self.sent: list[tuple[Any, ...]] = []
        self.times: dict[str, list[float]] = {}
        self._n = 0

    # readers (stand-ins)
    def screens(self) -> list[desktop.Screen]:  # type: ignore[override]
        return desktop.order([(0, 0, self.size[0], self.size[1], True)])

    def _now(self) -> Image.Image:
        if self.pending is not None and time.monotonic() >= self.pending[0]:
            self.picture, self.pending = self.pending[1], None
        return self.picture

    grab_ms = 0.0

    def _grab(self, region: tuple[int, int, int, int]) -> Any:  # type: ignore[override]
        if self.grab_ms:
            time.sleep(self.grab_ms / 1000)   # a real grab's measured cost (--grab-ms)
        left, top, width, height = region
        return self._now().crop((left, top, left + width, top + height)), 0

    def foreground(self) -> Any:  # type: ignore[override]
        return ac.WindowInfo(hwnd=100, title="Untitled - Notepad", cls="Notepad", exe="C:\\Windows\\notepad.exe")

    def own_rects(self) -> list[tuple[int, int, int, int]]:  # type: ignore[override]
        return []

    def focused_password(self) -> bool | None:  # type: ignore[override]
        time.sleep(self.password_ms / 1000)   # the real read's measured cost, so parallel reads can be compared
        return False

    password_ms = 0.0

    def thrown_to_corner(self) -> bool:
        return False

    def cursor(self) -> tuple[int, int]:
        return self._left_at or (0, 0)

    def user_moved(self) -> bool:
        return False

    # input (stand-ins: recorded, never sent)
    def _did(self, *call: Any) -> None:
        self._check()
        self.sent.append(call)
        self._n += 1
        w, h = self.size
        x = (w // 8) + (self._n * 97) % (w // 2)
        y = (h // 8) + (self._n * 61) % (h // 2)
        self.pending = (time.monotonic() + self.effect_ms / 1000, change(self._now(), (x, y, x + w // 5, y + h // 5)))

    def move(self, x: int, y: int) -> None:
        self._did("move", x, y)

    def click(self, x: int, y: int, button: str = "left", count: int = 1, modifiers: Any = None) -> None:
        self._left_at = (x, y)
        self._did("click", x, y)

    def drag(self, start: Any, end: Any, modifiers: Any = None) -> None:
        self._did("drag", start, end)

    def scroll(self, direction: str, amount: int, at: Any = None, modifiers: Any = None) -> None:
        self._did("scroll", direction)

    def type_text(self, text: str) -> None:
        self._did("type", len(text))

    def press(self, chords: Any, repeat: int = 1) -> None:
        self._did("press", len(chords))

    def wait(self, seconds: float) -> None:
        self._did("wait")


class BenchFinder:
    """A stand-in UI Automation read: one Save button, after `read_ms` (the real read's measured cost)."""

    def __init__(self, size: tuple[int, int], read_ms: float) -> None:
        w, h = size
        self.read_ms = read_ms
        self.snap = uia.Snapshot(window_title="Untitled - Notepad", window_exe="notepad.exe", window=100, elements=[
            uia.Element(role="Button", name="Save", automation_id="save", enabled=True, rect=(w // 2, h // 2, w // 2 + 90, h // 2 + 30)),
        ])

    def snapshot(self) -> uia.Snapshot:
        time.sleep(self.read_ms / 1000)
        return self.snap

    def reachable(self, _snap: Any, _element: Any) -> bool:
        return True

    def private_rects(self) -> list[tuple[int, int, int, int]]:
        return []


class Brain:
    """The stand-in brain's running reply: which screen tools come after the current one."""

    def __init__(self) -> None:
        self.later: list[str] = []
        self.seq = 0

    def current_tool_id(self) -> str:
        return "t"

    def message_seq(self) -> int:
        return self.seq

    def later_tool_names(self, _tool_id: Any) -> list[str]:
        return list(self.later)


STAGES = ("_guard_basic", "_verify_before", "_settle_after", "_settled", "_quick_settle", "_look", "_snapshot", "_refind")


def instrument(tools: ScreenTools, hands: BenchHands, into: dict[str, float]) -> None:
    """Wrap the step's stages so each adds its wall time to `into` (nested stages are also counted alone)."""

    def wrap_async(owner: Any, name: str) -> None:
        inner = getattr(owner, name)

        async def run(*args: Any, **kwargs: Any) -> Any:
            start = time.perf_counter()
            try:
                return await inner(*args, **kwargs)
            finally:
                into[name] = into.get(name, 0.0) + (time.perf_counter() - start) * 1000

        setattr(owner, name, run)

    def wrap_sync(owner: Any, name: str, label: str) -> None:
        inner = getattr(owner, name)

        def run(*args: Any, **kwargs: Any) -> Any:
            start = time.perf_counter()
            try:
                return inner(*args, **kwargs)
            finally:
                into[label] = into.get(label, 0.0) + (time.perf_counter() - start) * 1000

        setattr(owner, name, run)

    for name in STAGES:
        wrap_async(tools, name)
    wrap_sync(tools, "_effect", "_effect")
    for name in ("capture", "fingerprint", "grab", "shot_of", "click", "type_text", "press", "focused_password"):
        wrap_sync(hands, name, f"hands.{name}")


SCENARIOS: dict[str, list[list[tuple[str, dict[str, Any]]]]] = {
    # Each scenario: replies of the stand-in brain; each reply a list of tool calls. Only the LAST reply is timed
    # (the first is the look every job starts with).
    "look (screenshot)": [[("screenshot", {})]],
    "click, then the picture": [[("screenshot", {})], [("left_click", {"coordinate": [400, 300]})]],
    "type, then the picture": [[("screenshot", {})], [("type", {"text": "hello world"})]],
    "click + type + Enter in one reply": [[("screenshot", {})], [("left_click", {"coordinate": [400, 300]}), ("type", {"text": "hello world"}),
                                                                 ("key", {"text": "Return"})]],
    "click a control by name": [[("screenshot", {})], [("click_element", {"name": "Save"})]],
}


async def one_scenario(replies: list[list[tuple[str, dict[str, Any]]]], size: tuple[int, int], limits: ScreenLimits,
                       effect_ms: float, uia_ms: float, password_ms: float, grab_ms: float = 0.0) -> tuple[float, dict[str, float], int, int]:
    hands = BenchHands(size, effect_ms)
    hands.password_ms = password_ms
    hands.grab_ms = grab_ms
    tools = ScreenTools(aim="claude", hands=hands, limits=limits, emit=lambda *a, **k: None, finder=BenchFinder(size, uia_ms),
                        checks=ac.CheckLimits(fresh=limits.strict_checks, effect=limits.strict_checks))
    brain = Brain()
    tools.bind(brain)
    spent: dict[str, float] = {}
    total, sent_bytes, errors = 0.0, 0, 0
    for index, reply in enumerate(replies):
        last = index == len(replies) - 1
        if last:
            instrument(tools, hands, spent)
        brain.seq += 1
        for position, (name, args) in enumerate(reply):
            brain.later = ["mcp__computer__" + later for later, _ in reply[position + 1:]]
            start = time.perf_counter()
            result = await tools.call(name, dict(args))
            if last:
                total += (time.perf_counter() - start) * 1000
                errors += 1 if result.get("is_error") else 0
                sent_bytes += sum(len(part["data"]) * 3 // 4 for part in result["content"] if part.get("type") == "image")
    hands._pool.shutdown(wait=True)  # noqa: SLF001
    assert all(call[0] in ("move", "click", "drag", "scroll", "type", "press", "wait") for call in hands.sent)
    return total, spent, sent_bytes, errors


def step_runs(runs: int, base: ScreenLimits, effect_ms: float, uia_ms: float, password_ms: float, flags: list[str],
              grab_ms: float = 0.0) -> dict[str, Any]:
    out: dict[str, Any] = {}
    variants: list[tuple[str, dict[str, Any]]] = [("as shipped", {})]
    known = {f.name for f in fields(ScreenLimits)}
    for flag in flags:
        if flag in known:
            variants.append((f"{flag} on", {flag: True}))
    every = {flag: True for flag in flags if flag in known}
    if len(every) > 1:
        variants.append(("all speed settings on", every))
    for size in SIZES:
        name = f"{size[0]}x{size[1]}"
        out[name] = {}
        for variant, changes in variants:
            limits = ScreenLimits(**{**{f.name: getattr(base, f.name) for f in fields(ScreenLimits)}, **changes})
            print(f"\nWhole tool calls, stand-in brain and input, generated desktop {name}, {variant} "
                  f"(settle {limits.settle_ms} ms, between {limits.between_ms} ms; the app reacts {effect_ms:.0f} ms after an input"
                  f"{f'; each grab costs {grab_ms:.0f} ms more' if grab_ms else ''})")
            table: dict[str, Any] = {}
            for label, replies in SCENARIOS.items():
                totals: list[float] = []
                parts: dict[str, list[float]] = {}
                sizes: list[int] = []
                failed = 0
                for _ in range(runs):
                    total, spent, sent, errors = asyncio.run(one_scenario(replies, size, limits, effect_ms, uia_ms, password_ms, grab_ms))
                    totals.append(total)
                    sizes.append(sent)
                    failed += errors
                    for key, value in spent.items():
                        parts.setdefault(key, []).append(value)
                s = stat(totals)
                table[label] = {**s, "bytes": int(statistics.median(sizes)), "errors": failed,
                                "stages": {key: round(statistics.median(values), 2) for key, values in sorted(parts.items())}}
                show(label, s, f"{int(statistics.median(sizes))} picture bytes{f', {failed} refused' if failed else ''}")
                inner = ", ".join(f"{key.lstrip('_')} {value:.1f}" for key, value in table[label]["stages"].items())
                print(f"      stages (ms, medians; some are inside others): {inner}")
            out[name][variant] = table
    return out


# ── main ────────────────────────────────────────────────────────────────────


def machine() -> dict[str, Any]:
    info: dict[str, Any] = {
        "os": f"{platform.system()} {platform.release()} {platform.version()}",
        "python": platform.python_version(),
        "cpu": platform.processor() or platform.machine(),
        "logical_cpus": os.cpu_count(),
    }
    try:
        import PIL

        info["pillow"] = PIL.__version__
    except Exception:  # noqa: BLE001
        pass
    return info


def main() -> int:
    parser = argparse.ArgumentParser(description="Times each stage of one screen step. No input is sent; nothing is saved but --json.")
    parser.add_argument("--runs", type=int, default=15)
    parser.add_argument("--no-real", action="store_true", help="skip this PC's real screen (generated desktops only)")
    parser.add_argument("--no-ocr", action="store_true")
    parser.add_argument("--no-uia", action="store_true")
    parser.add_argument("--no-steps", action="store_true")
    parser.add_argument("--effect-ms", type=float, default=80.0, help="how long after an input the stand-in app changes the picture (first value)")
    parser.add_argument("--uia-ms", type=float, default=None, help="cost of the stand-in UI Automation read (default: the real read measured here, else 100)")
    parser.add_argument("--grab-ms", type=float, default=0.0, help="added to every stand-in grab in the whole calls, to stand for a real grab's cost")
    parser.add_argument("--json", type=str, default="")
    args = parser.parse_args()
    runs = max(3, args.runs)
    limits = ScreenLimits()
    report: dict[str, Any] = {"machine": machine(), "runs": runs, "at": time.strftime("%Y-%m-%d %H:%M:%S")}
    print(f"Screen step benchmark, {report['at']}, {runs} runs a figure (median, lowest - highest)")
    print("Machine: " + ", ".join(f"{k} {v}" for k, v in report["machine"].items()))
    report["generated"] = picture_stages(runs, limits, not args.no_ocr)
    uia_ms, password_ms = 100.0, 0.0
    if not args.no_real:
        report["real"] = real_stages(runs, limits, not args.no_uia, not args.no_ocr)
        read = report["real"].get("UI Automation read of the window in front")
        if isinstance(read, dict) and "median" in read:
            uia_ms = read["median"]
        read = report["real"].get("focused box is a password box? (UI Automation)")
        if isinstance(read, dict) and "median" in read:
            password_ms = read["median"]
    if args.uia_ms is not None:
        uia_ms = args.uia_ms
    if not args.no_steps:
        print(f"\nStand-in costs in the whole calls: UI Automation read {uia_ms:.0f} ms, focused-password read {password_ms:.0f} ms "
              "(this PC's real figures when the real part ran)")
        report["steps"] = step_runs(max(3, runs // 3), limits, args.effect_ms, uia_ms, password_ms, list(SPEED_FLAGS), args.grab_ms)
        report["stand_ins"] = {"uia_ms": uia_ms, "password_ms": password_ms, "effect_ms": args.effect_ms, "grab_ms": args.grab_ms}
    print("\nNot in any number above: the model's own time (there is no model here), the network, and speech.")
    if args.json:
        Path(args.json).write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"Written: {args.json}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
