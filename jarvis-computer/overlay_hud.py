"""Overlay HUD process. Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).

Electron (electron/services/computer-overlay.js) starts this file on the computer runtime while the
agent has the screen. It draws on top of everything, and nothing it draws is ever in a screenshot:

* a glow round the edges of every screen (Aura),
* a soft light on the cursor, with a ripple when the agent's cursor jumps (Comet),
* the status card at the top centre of the main screen (Hud),
* the "show me how" pointer (Pointer), the engine's action marks, a walkthrough ring and free
  drawings (Marks; the rules live in overlay_marks.py) and the recording sign (RecordingSign).

It also owns the Esc hook (esc_guard.py). Python is used because a layered Win32 window can be left
out of screen capture properly; a transparent Electron window turns black in screenshots instead.

Protocol: one JSON object per line. Commands come on stdin, events go to stdout (event name first,
non-ASCII kept as it is). `--demo` plays a short made-up task. Logging goes to stderr at the level in
JARVIS_OVERLAY_LOG (default INFO).
"""

from __future__ import annotations

import ctypes
import json
import logging
import math
import os
import queue
import sys
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFont, features

import desktop_layout as dl
import overlay_marks as om

try:
    from esc_guard import EscGuard
except Exception:  # noqa: BLE001 - the HUD runs without the hook; the card then shows the backup keys
    EscGuard = None

log = logging.getLogger("overlay_hud")

_ON_WIN32 = os.name == "nt"

# ── Win32 window flags (also checked by the tests) ────────────────────────────

WS_POPUP = 0x80000000
WS_EX_LAYERED = 0x00080000
WS_EX_TOPMOST = 0x00000008
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_NOACTIVATE = 0x08000000
WS_EX_TRANSPARENT = 0x00000020
WDA_EXCLUDEFROMCAPTURE = 0x11
WM_SETCURSOR = 0x0020
WM_MOUSEACTIVATE = 0x0021
WM_LBUTTONUP = 0x0202
MA_NOACTIVATE = 3
SW_HIDE = 0
SW_SHOWNOACTIVATE = 4
PM_REMOVE = 0x0001
ULW_ALPHA = 0x02
IDC_HAND = 32649

user32 = None
gdi32 = None
kernel32 = None

if _ON_WIN32:
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    _LRESULT = ctypes.c_ssize_t
    _WNDPROC = ctypes.WINFUNCTYPE(_LRESULT, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)

    class _WNDCLASSEXW(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.UINT), ("style", wintypes.UINT), ("lpfnWndProc", _WNDPROC),
                    ("cbClsExtra", ctypes.c_int), ("cbWndExtra", ctypes.c_int), ("hInstance", wintypes.HINSTANCE),
                    ("hIcon", wintypes.HICON), ("hCursor", wintypes.HANDLE), ("hbrBackground", wintypes.HBRUSH),
                    ("lpszMenuName", wintypes.LPCWSTR), ("lpszClassName", wintypes.LPCWSTR), ("hIconSm", wintypes.HICON)]

    class _BLEND(ctypes.Structure):
        _fields_ = [("BlendOp", ctypes.c_ubyte), ("BlendFlags", ctypes.c_ubyte),
                    ("SourceConstantAlpha", ctypes.c_ubyte), ("AlphaFormat", ctypes.c_ubyte)]

    class _BIHEADER(ctypes.Structure):
        _fields_ = [("biSize", wintypes.DWORD), ("biWidth", wintypes.LONG), ("biHeight", wintypes.LONG),
                    ("biPlanes", wintypes.WORD), ("biBitCount", wintypes.WORD), ("biCompression", wintypes.DWORD),
                    ("biSizeImage", wintypes.DWORD), ("biXPelsPerMeter", wintypes.LONG), ("biYPelsPerMeter", wintypes.LONG),
                    ("biClrUsed", wintypes.DWORD), ("biClrImportant", wintypes.DWORD)]

    class _BITMAPINFO(ctypes.Structure):
        _fields_ = [("bmiHeader", _BIHEADER), ("bmiColors", wintypes.DWORD * 3)]

    _POINT = wintypes.POINT
    _MSG = wintypes.MSG

    user32.RegisterClassExW.argtypes = [ctypes.POINTER(_WNDCLASSEXW)]
    user32.RegisterClassExW.restype = wintypes.ATOM
    user32.CreateWindowExW.argtypes = [wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD, ctypes.c_int,
                                       ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.HWND, wintypes.HMENU,
                                       wintypes.HINSTANCE, wintypes.LPVOID]
    user32.CreateWindowExW.restype = wintypes.HWND
    user32.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user32.DefWindowProcW.restype = _LRESULT
    user32.DestroyWindow.argtypes = [wintypes.HWND]
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.UpdateLayeredWindow.argtypes = [wintypes.HWND, wintypes.HDC, ctypes.POINTER(_POINT), ctypes.POINTER(wintypes.SIZE),
                                           wintypes.HDC, ctypes.POINTER(_POINT), wintypes.COLORREF,
                                           ctypes.POINTER(_BLEND), wintypes.DWORD]
    user32.SetWindowDisplayAffinity.argtypes = [wintypes.HWND, wintypes.DWORD]
    user32.GetDC.argtypes = [wintypes.HWND]
    user32.GetDC.restype = wintypes.HDC
    user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
    user32.PeekMessageW.argtypes = [ctypes.POINTER(_MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT]
    user32.TranslateMessage.argtypes = [ctypes.POINTER(_MSG)]
    user32.DispatchMessageW.argtypes = [ctypes.POINTER(_MSG)]
    user32.GetCursorPos.argtypes = [ctypes.POINTER(_POINT)]
    user32.LoadCursorW.argtypes = [wintypes.HINSTANCE, ctypes.c_void_p]
    user32.LoadCursorW.restype = wintypes.HANDLE
    user32.SetCursor.argtypes = [wintypes.HANDLE]
    user32.GetSystemMetrics.argtypes = [ctypes.c_int]
    gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
    gdi32.CreateCompatibleDC.restype = wintypes.HDC
    gdi32.CreateDIBSection.argtypes = [wintypes.HDC, ctypes.POINTER(_BITMAPINFO), wintypes.UINT,
                                       ctypes.POINTER(ctypes.c_void_p), wintypes.HANDLE, wintypes.DWORD]
    gdi32.CreateDIBSection.restype = wintypes.HBITMAP
    gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
    gdi32.SelectObject.restype = wintypes.HGDIOBJ
    gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
    gdi32.DeleteDC.argtypes = [wintypes.HDC]
    kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
    kernel32.GetModuleHandleW.restype = wintypes.HMODULE

_BY_HWND: Dict[int, "LayeredWindow"] = {}
_CLASS_NAME = "JarvisOverlayLayer"
_class_proc = None


def _window_proc(hwnd, msg, wparam, lparam):
    owner = _BY_HWND.get(hwnd)
    if owner is not None and owner.handler is not None:
        try:
            answer = owner.handler(msg, wparam, lparam)
        except Exception:  # noqa: BLE001 - a broken handler must not take the window down
            log.exception("window handler failed")
            answer = None
        if answer is not None:
            return answer
    return user32.DefWindowProcW(hwnd, msg, wparam, lparam)


def _register_class() -> None:
    global _class_proc
    if _class_proc is not None:
        return
    _class_proc = _WNDPROC(_window_proc)
    wc = _WNDCLASSEXW()
    wc.cbSize = ctypes.sizeof(_WNDCLASSEXW)
    wc.lpfnWndProc = _class_proc
    wc.hInstance = kernel32.GetModuleHandleW(None)
    wc.lpszClassName = _CLASS_NAME
    user32.RegisterClassExW(ctypes.byref(wc))


class LayeredWindow:
    """A popup, topmost, never-activated, capture-excluded window with per-pixel alpha.

    Pictures go in as premultiplied BGRA arrays (see premul); flush() puts the last one on screen with
    an overall alpha and an optional new position or visible height."""

    def __init__(self, w: int, h: int, x: int, y: int, click_through: bool, handler: Optional[Callable] = None):
        self.w, self.h, self.x, self.y = max(1, int(w)), max(1, int(h)), int(x), int(y)
        self.click_through = click_through
        self.handler = handler
        self.shown = False
        _register_class()
        ex = WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
        if click_through:
            ex |= WS_EX_TRANSPARENT
        self.hwnd = user32.CreateWindowExW(ex, _CLASS_NAME, "", WS_POPUP, self.x, self.y, self.w, self.h,
                                           None, None, kernel32.GetModuleHandleW(None), None)
        if not self.hwnd:
            raise OSError(f"CreateWindowExW failed ({ctypes.get_last_error()})")
        _BY_HWND[self.hwnd] = self
        try:
            user32.SetWindowDisplayAffinity(self.hwnd, WDA_EXCLUDEFROMCAPTURE)
        except Exception:  # noqa: BLE001 - older Windows: drawn, just not hidden from capture
            pass
        self._dc = gdi32.CreateCompatibleDC(None)
        info = _BITMAPINFO()
        info.bmiHeader.biSize = ctypes.sizeof(_BIHEADER)
        info.bmiHeader.biWidth = self.w
        info.bmiHeader.biHeight = -self.h          # top-down rows
        info.bmiHeader.biPlanes = 1
        info.bmiHeader.biBitCount = 32
        self._bits = ctypes.c_void_p()
        self._bmp = gdi32.CreateDIBSection(self._dc, ctypes.byref(info), 0, ctypes.byref(self._bits), None, 0)
        self._old = gdi32.SelectObject(self._dc, self._bmp)

    def set_array(self, arr: np.ndarray) -> None:
        if self._bits is None or not self._bits.value:
            return
        data = np.ascontiguousarray(arr[: self.h, : self.w], dtype=np.uint8)
        rows, cols = data.shape[0], data.shape[1]
        if cols == self.w:
            ctypes.memmove(self._bits.value, data.ctypes.data, rows * cols * 4)
        else:
            stride = self.w * 4
            for r in range(rows):
                ctypes.memmove(self._bits.value + r * stride, data[r].ctypes.data, cols * 4)

    def show(self) -> None:
        if not self.shown:
            user32.ShowWindow(self.hwnd, SW_SHOWNOACTIVATE)
            self.shown = True

    def hide(self) -> None:
        if self.shown:
            user32.ShowWindow(self.hwnd, SW_HIDE)
            self.shown = False

    def flush(self, alpha: int = 255, x: Optional[int] = None, y: Optional[int] = None, h: Optional[int] = None) -> None:
        if x is not None:
            self.x = int(x)
        if y is not None:
            self.y = int(y)
        height = self.h if h is None else max(1, min(self.h, int(h)))
        blend = _BLEND(0, 0, max(0, min(255, int(alpha))), 1)
        user32.UpdateLayeredWindow(self.hwnd, None, ctypes.byref(_POINT(self.x, self.y)),
                                   ctypes.byref(wintypes.SIZE(self.w, height)), self._dc,
                                   ctypes.byref(_POINT(0, 0)), 0, ctypes.byref(blend), ULW_ALPHA)

    def destroy(self) -> None:
        if self.hwnd:
            _BY_HWND.pop(self.hwnd, None)
            user32.DestroyWindow(self.hwnd)
            self.hwnd = None
        if self._dc:
            gdi32.SelectObject(self._dc, self._old)
            gdi32.DeleteObject(self._bmp)
            gdi32.DeleteDC(self._dc)
            self._dc = None
        self._bits = None
        self.shown = False


# ── Pictures: colours, fonts, text fitting, masks ─────────────────────────────

PALETTES: Dict[str, List[str]] = {
    "live": ["#4FB3FF", "#6E8BFF", "#36D6FF", "#8A7CFF"],
    "ok": ["#3DD66E", "#7BEA9C", "#20C2A0"],
    "warn": ["#FFB340", "#FFD36B", "#FF8C42"],
    "bad": ["#FF6961", "#FF3D5E", "#FF8F7A"],
}
ACCENT: Dict[str, str] = {"live": "#4FB3FF", "ok": "#3DD66E", "warn": "#FFB340", "bad": "#FF6961"}

CARD_FILL = (16, 20, 28, 236)
TEXT_MAIN = (238, 242, 248, 255)
TEXT_DIM = (150, 160, 176, 255)

_FONT_FILES = {"reg": "segoeui.ttf", "sb": "seguisb.ttf", "b": "segoeuib.ttf", "bn": "Nirmala.ttc"}
_FONT_CACHE: Dict[Tuple[str, int], Any] = {}
_HAS_SHAPING = bool(features.check("raqm"))


def hexrgb(value: str) -> Tuple[int, int, int]:
    code = value.lstrip("#")
    return int(code[0:2], 16), int(code[2:4], 16), int(code[4:6], 16)


def premul(img: Image.Image) -> np.ndarray:
    """RGBA picture -> (h, w, 4) uint8 BGRA with the colour multiplied by alpha (what a layered window wants)."""
    src = np.asarray(img.convert("RGBA"), dtype=np.uint16)
    alpha = src[..., 3]
    out = np.empty(src.shape, dtype=np.uint8)
    for dst, chan in ((0, 2), (1, 1), (2, 0)):
        out[..., dst] = (src[..., chan] * alpha + 127) // 255
    out[..., 3] = alpha
    return out


def make_lut(colours: Sequence[str]) -> np.ndarray:
    """A 256-step colour wheel that runs through `colours` and back to the first: (256, 3) floats."""
    stops = np.array([hexrgb(c) for c in colours], dtype=np.float64)
    pos = np.arange(256, dtype=np.float64) * len(stops) / 256.0
    lower = np.floor(pos).astype(int)
    frac = (pos - lower)[:, None]
    a = stops[lower % len(stops)]
    b = stops[(lower + 1) % len(stops)]
    return a + (b - a) * frac


def ease_out(t: float) -> float:
    t = min(1.0, max(0.0, float(t)))
    return 1.0 - (1.0 - t) ** 3


def mmss(ms: float) -> str:
    secs = max(0, int(ms) // 1000)
    return f"{secs // 60}:{secs % 60:02d}"


def font(kind: str, size: float):
    px = max(6, int(round(size)))
    key = (kind, px)
    if key not in _FONT_CACHE:
        folder = os.path.join(os.environ.get("WINDIR", "C:\\Windows"), "Fonts")
        try:
            _FONT_CACHE[key] = ImageFont.truetype(os.path.join(folder, _FONT_FILES.get(kind, _FONT_FILES["reg"])), px)
        except OSError:
            _FONT_CACHE[key] = ImageFont.load_default(px)
    return _FONT_CACHE[key]


def _has_bangla(text: str) -> bool:
    return any("\u0980" <= ch <= "\u09ff" for ch in text)


def label_font(text: str, size: float, bold: bool = False):
    """The font for a label: the Indic-capable face when the text has Bangla in it."""
    if _has_bangla(text):
        return font("bn", size)
    return font("sb" if bold else "reg", size)


def shown_text(text: str) -> str:
    """Bangla letters in the order they are seen, when the imaging library cannot shape text itself."""
    return text if _HAS_SHAPING or not _has_bangla(text) else om.bangla_seen_order(text)


def _one_line(text: Any) -> str:
    return " ".join(str(text).split()) if text is not None else ""


def ellipsize(text: Any, fnt, width: float) -> str:
    """One line of `text` (spaces collapsed) that fits `width`, cut with "…" when it does not."""
    line = _one_line(text)
    if fnt.getlength(line) <= width:
        return line
    lo, hi = 0, len(line)
    while lo < hi:                      # the longest prefix that still fits with the dots
        mid = (lo + hi + 1) // 2
        if fnt.getlength(line[:mid].rstrip() + "…") <= width:
            lo = mid
        else:
            hi = mid - 1
    head = line[:lo].rstrip()
    return head + "…" if head else "…"


def wrap_lines(text: Any, fnt, width: float, max_lines: int) -> List[str]:
    """Word wrap into at most `max_lines` lines; whatever does not fit ends the last line with "…"."""
    words = _one_line(text).split(" ") if _one_line(text) else []
    if not words:
        return [""]
    lines: List[str] = []
    current = ""
    for word in words:
        joined = f"{current} {word}" if current else word
        if fnt.getlength(joined) <= width:
            current = joined
            continue
        if current:
            lines.append(current)
        if fnt.getlength(word) <= width:
            current = word
        else:
            lines.append(ellipsize(word, fnt, width))
            current = ""
    if current:
        lines.append(current)
    limit = max(1, int(max_lines))
    if len(lines) > limit:
        tail = " ".join(lines[limit - 1:])
        lines = lines[: limit - 1] + [ellipsize(tail, fnt, width)]
    return lines


def wrap2(text: Any, fnt, width: float) -> List[str]:
    return wrap_lines(text, fnt, width, 2)


def rr_mask(w: int, h: int, r: float) -> Image.Image:
    """Smooth rounded-rectangle mask (L), drawn four times bigger and shrunk."""
    k = 4
    big = Image.new("L", (max(1, w) * k, max(1, h) * k), 0)
    ImageDraw.Draw(big).rounded_rectangle((0, 0, w * k - 1, h * k - 1), radius=max(0, r) * k, fill=255)
    return big.resize((max(1, w), max(1, h)), Image.LANCZOS)


def circle_mask(d: int) -> Image.Image:
    k = 4
    big = Image.new("L", (d * k, d * k), 0)
    ImageDraw.Draw(big).ellipse((0, 0, d * k - 1, d * k - 1), fill=255)
    return big.resize((d, d), Image.LANCZOS)


def alpha_scaled(img: Image.Image, k: float) -> Image.Image:
    out = img.copy()
    out.putalpha(img.getchannel("A").point(lambda v: int(round(v * k))))
    return out


def monitor_icon(size: int, rgb: Tuple[int, int, int]) -> Tuple[Image.Image, Tuple[int, int, int, int]]:
    """A small computer: a coloured frame with a dark screen and a stand. Returns (picture, screen box)."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    pen = ImageDraw.Draw(img)
    margin = max(2, size // 8)
    body = (margin, margin + size // 12, size - 1 - margin, int(size * 0.72))
    pen.rounded_rectangle(body, radius=max(2, size // 10), fill=rgb + (255,))
    border = max(2, size // 12)
    inner = (body[0] + border, body[1] + border, body[2] - border, body[3] - border)
    pen.rectangle(inner, fill=(12, 16, 24, 255))
    mid = size // 2
    pen.rectangle((mid - max(1, size // 16), body[3], mid + max(1, size // 16), int(size * 0.84)), fill=rgb + (255,))
    pen.rounded_rectangle((mid - size // 5, int(size * 0.84), mid + size // 5, int(size * 0.84) + max(2, size // 14)),
                          radius=1, fill=rgb + (255,))
    return img, inner


def angle_map(w: int, h: int, cx: float, cy: float) -> np.ndarray:
    """Each pixel's angle round (cx, cy) as a turn fraction in [0, 1)."""
    yy, xx = np.mgrid[0:h, 0:w]
    turn = np.mod(np.arctan2(yy - cy, xx - cx) / (2 * math.pi), 1.0)
    return np.where(turn >= 1.0, 0.0, turn)


def colorize(amap: np.ndarray, lut: np.ndarray, offset: float) -> Image.Image:
    idx = (np.floor(amap * 256).astype(np.int64) + int(offset)) % 256
    rgb = lut[idx].clip(0, 255).astype(np.uint8)
    alpha = np.full(amap.shape + (1,), 255, dtype=np.uint8)
    return Image.fromarray(np.concatenate([rgb, alpha], axis=2), "RGBA")


def _line_h(fnt) -> int:
    return int(round(getattr(fnt, "size", 12) * 1.32))


def _breath(t0: float, now: float, period: float = 1.4) -> int:
    """Window alpha of a breathing marker: 150..255 on a sine."""
    return int(round(150 + 105 * (0.5 + 0.5 * math.sin(2 * math.pi * (now - t0) / period))))


def _card(w: int, lines: List[Tuple[str, Any, Tuple[int, int, int, int]]], s: float,
          accent: Optional[Tuple[int, int, int]] = None, extra_h: int = 0) -> Tuple[Image.Image, int]:
    """A dark rounded card with text lines (text, font, colour). Returns (picture, y below the text)."""
    pad = int(round(13 * s))
    gap = int(round(3 * s))
    h = pad * 2 + sum(_line_h(f) for _t, f, _c in lines) + gap * max(0, len(lines) - 1) + extra_h
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    plate = Image.new("RGBA", (w, h), CARD_FILL)
    img.paste(plate, (0, 0), rr_mask(w, h, 12 * s))
    pen = ImageDraw.Draw(img)
    if accent is not None:
        pen.rounded_rectangle((0, int(10 * s), max(2, int(3 * s)), h - int(10 * s)), radius=2, fill=accent + (255,))
    y = pad
    for text, fnt, colour in lines:
        pen.text((pad + int(4 * s), y), shown_text(text), font=fnt, fill=colour)
        y += _line_h(fnt) + gap
    return img, y


# ── Pointer input ("show me how") ─────────────────────────────────────────────

POINTER_MAX_STEPS = 8
POINTER_LABEL_CHARS = 160
POINTER_MAX_COORD = 100000


def _whole(value: Any) -> Optional[int]:
    if isinstance(value, (list, dict, tuple)) or value is None:
        return None
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        try:
            return int(float(value))
        except (TypeError, ValueError, OverflowError):
            return None


def clean_pointer(raw: Any) -> Optional[Dict[str, Any]]:
    """Electron's pointer -> {"steps": [{"x","y","label"}], "index"}, or None when nothing is usable."""
    if not isinstance(raw, dict) or not isinstance(raw.get("steps"), list):
        return None
    steps: List[Dict[str, Any]] = []
    for item in raw["steps"]:
        if len(steps) >= POINTER_MAX_STEPS:
            break
        if not isinstance(item, dict):
            continue
        x, y = _whole(item.get("x")), _whole(item.get("y"))
        if x is None or y is None or abs(x) > POINTER_MAX_COORD or abs(y) > POINTER_MAX_COORD:
            continue
        steps.append({"x": x, "y": y, "label": _one_line(item.get("label") or "")[:POINTER_LABEL_CHARS]})
    if not steps:
        return None
    index = _whole(raw.get("index"))
    index = 0 if index is None else min(max(index, 0), len(steps) - 1)
    return {"steps": steps, "index": index}


def place_card(px: int, py: int, screen: Tuple[int, int, int, int], w: int, h: int, off: int, margin: int) -> Tuple[int, int, int, int]:
    """Where the pointer's card goes beside (px, py): the first corner that fits, else pushed inside the screen.

    Returns (x, y, dx, dy) with dx / dy the side used (+1 right / below, -1 left / above)."""
    left, top, width, height = screen
    lo_x, hi_x = left + margin, left + width - margin
    lo_y, hi_y = top + margin, top + height - margin
    for dx, dy in ((1, 1), (-1, 1), (1, -1), (-1, -1)):
        x = px + off if dx == 1 else px - off - w
        y = py + off if dy == 1 else py - off - h
        if x >= lo_x and x + w <= hi_x and y >= lo_y and y + h <= hi_y:
            return x, y, dx, dy
    return min(max(px + off, lo_x), hi_x - w), min(max(py + off, lo_y), hi_y - h), 1, 1


def _screen_box(screen: dl.Screen) -> Tuple[int, int, int, int]:
    return screen.left, screen.top, screen.width, screen.height


# ── Status card ───────────────────────────────────────────────────────────────

LIVE_PHASES = ("starting", "running", "stopping")
END_LABELS = {"done": "Done", "failed": "Couldn't finish", "error": "Error", "stopped": "Stopped",
              "interrupted": "Paused", "max_steps": "Step limit"}
END_TONES = {"done": "ok", "failed": "bad", "error": "bad"}
SOURCES = {"voice": "Voice", "hermes": "Hermes"}
PANEL_ROWS = 8
ROW_H = 36
HOVER_GRACE_S = 0.6
APPEAR_S = 0.35
LEAVE_S = 0.3


def _num(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    return _whole(value)


class Hud:
    """The status card, top centre of the main screen, click-through."""

    def __init__(self, sw: int, scale: float, emit: Callable, ox: int = 0, oy: int = 0):
        self.s = float(scale or 1.0)
        self.emit = emit
        self.WW = self._px(560)
        self.WH = self._px(520)
        self.ox, self.oy = int(ox), int(oy)
        self.win_x = self.ox + (int(sw) - self.WW) // 2
        self.win = LayeredWindow(self.WW, self.WH, self.win_x, self.oy, True)
        self.pw = self._px(500)
        self.px = (self.WW - self.pw) // 2
        self.py = self._px(14)
        self.state: Dict[str, Any] = {"phase": "idle"}
        self.expanded = False
        self.esc_stop = False
        self.tone = "live"
        self.layout: Dict[str, Any] = {"meta_base": "", "hint": None, "bar": None, "live_dot": None}
        self._static: Optional[Image.Image] = None
        self._static_key: Any = None
        self._pill_rect: Optional[Tuple[int, int, int, int]] = None
        self._panel_rect: Optional[Tuple[int, int, int, int]] = None
        self._meta_xy = (0, 0)
        self._shown_since: Optional[float] = None
        self._leave_t0: Optional[float] = None
        self._hovering = False
        self._away_since: Optional[float] = None

    def _px(self, v: float) -> int:
        return int(round(v * self.s))

    # state from the app

    def set_state(self, state: Dict[str, Any], now: float) -> None:
        state = state if isinstance(state, dict) and state else {"phase": "idle"}
        was_idle = self.state.get("phase", "idle") == "idle"
        self.state = state
        if state.get("phase", "idle") == "idle":
            self._shown_since = None
            self._leave_t0 = None
            return
        if was_idle or self._shown_since is None:
            self._shown_since = now
        if state.get("leaving"):
            if self._leave_t0 is None:
                self._leave_t0 = now
        else:
            self._leave_t0 = None

    def set_expanded(self, value: bool) -> None:
        self.expanded = bool(value)
        if not self.expanded:
            self._hovering = False
            self._away_since = None

    def set_esc_stop(self, value: bool) -> None:
        self.esc_stop = bool(value)

    def set_pointer(self, x: int, y: int, now: float) -> None:
        """Opens the details while the real cursor is over the card; closes them a moment after it leaves."""
        if self.state.get("phase", "idle") == "idle" or self._pill_rect is None:
            return
        rects = [self._pill_rect] + ([self._panel_rect] if self.expanded and self._panel_rect else [])
        inside = any(l <= x < l + w and t <= y < t + h for l, t, w, h in rects)
        if inside:
            self._away_since = None
            self._hovering = True
            if not self.expanded:
                self.expanded = True
            return
        if not (self._hovering and self.expanded):
            return
        if self._away_since is None:
            self._away_since = now
        elif now - self._away_since > HOVER_GRACE_S:
            self.set_expanded(False)

    def hide(self) -> None:
        self.state = {"phase": "idle"}
        self.set_expanded(False)
        self._shown_since = None
        self._leave_t0 = None
        self._pill_rect = None
        self._panel_rect = None
        self._static_key = None
        self.win.hide()

    # words

    def _tone(self) -> str:
        if self.state.get("phase") == "done":
            return END_TONES.get(self.state.get("status"), "warn")
        return "live"

    def _chip(self) -> str:
        phase = self.state.get("phase")
        if phase == "starting":
            return "Starting"
        if phase == "running":
            return "Working"
        if phase == "stopping":
            return "Stopping"
        status = self.state.get("status")
        return END_LABELS.get(status) or (str(status) if status else "Finished")

    def _meta_base(self) -> str:
        st = self.state
        phase = st.get("phase")
        step, top = _num(st.get("step")), _num(st.get("maxSteps"))
        if phase == "starting":
            return f"Up to {top} steps" if top else ""
        if phase in ("running", "stopping"):
            return f"Step {step or 0} of {top}" if top else f"Step {step or 0}"
        count = _num(st.get("steps"))
        count = step if count is None else count
        count = count or 0
        return f"{count} step" if count == 1 else f"{count} steps"

    def _line(self) -> str:
        st = self.state
        phase = st.get("phase")
        if phase == "done":
            return _one_line(st.get("summary") or "")
        if phase == "stopping":
            return "Releasing the mouse…"
        thought = _one_line(st.get("thought") or "")
        if thought:
            return thought
        if phase == "starting":
            waited = _num(st.get("loadingFor"))
            return f"Waking up the agent… {waited}s" if waited is not None and waited >= 5 else "Waking up the agent…"
        return "Looking at the screen…"

    def _hint_text(self) -> str:
        if self.state.get("phase") not in LIVE_PHASES:
            return ""
        keys = "Esc" if self.esc_stop else "Ctrl Alt Esc"
        return f"Move your mouse to pause · {keys} to stop"

    def _elapsed(self) -> str:
        started = _num(self.state.get("startedAt"))
        if not started:
            return ""
        finished = _num(self.state.get("finishedAt"))
        return mmss((finished if finished else time.time() * 1000) - started)

    # drawing

    def _key(self) -> Any:
        st = self.state
        fields = ("phase", "id", "task", "source", "step", "maxSteps", "steps", "status", "thought", "summary", "loadingFor")
        try:
            hist = json.dumps(st.get("history"), sort_keys=True, default=str)
        except (TypeError, ValueError):
            hist = repr(st.get("history"))
        return tuple(str(st.get(f)) for f in fields) + (hist, self.expanded, self.esc_stop)

    def _rows(self) -> List[Dict[str, Any]]:
        rows = self.state.get("history")
        return [r for r in rows if isinstance(r, dict)][-PANEL_ROWS:] if isinstance(rows, list) else []

    def _draw_static(self) -> None:
        P = self._px
        st = self.state
        self.tone = self._tone()
        accent = hexrgb(ACCENT[self.tone])
        body_w = self.pw - P(78)
        line_font = font("reg", 13 * self.s)
        lines = [ellipsize(self._line(), line_font, body_w)]
        if st.get("phase") == "done":
            lines = wrap2(self._line(), line_font, body_w)
        ph = P(98) if len(lines) > 1 else P(84)
        rows = self._rows()
        panel_h = 0
        if self.expanded:
            panel_h = P(40) + (len(rows) * P(ROW_H) if rows else P(30)) + P(12)
        total_h = self.py + ph + (P(8) + panel_h if self.expanded else 0) + P(14)
        total_h = min(total_h, self.WH)
        img = Image.new("RGBA", (self.WW, total_h), (0, 0, 0, 0))
        x0, y0 = self.px, self.py

        # the pill
        img.paste(Image.new("RGBA", (self.pw, ph), CARD_FILL), (x0, y0), rr_mask(self.pw, ph, 22 * self.s))
        pen = ImageDraw.Draw(img)
        pen.rounded_rectangle((x0, y0, x0 + self.pw - 1, y0 + ph - 1), radius=P(22), outline=accent + (90,), width=1)
        icon, _box = monitor_icon(P(34), accent)
        img.alpha_composite(icon, (x0 + P(16), y0 + P(12)))
        tx = x0 + P(62)
        name_font = font("sb", 14 * self.s)
        pen.text((tx, y0 + P(10)), "Jarvis Agent", font=name_font, fill=TEXT_MAIN)
        src = st.get("source")
        if src:
            via = f"via {SOURCES.get(str(src).lower(), str(src).title())}"
            pen.text((tx + int(name_font.getlength("Jarvis Agent")) + P(8), y0 + P(12)), via,
                     font=font("reg", 12 * self.s), fill=TEXT_DIM)
        chip_font = font("sb", 11 * self.s)
        chip = self._chip()
        cw = int(chip_font.getlength(chip)) + P(18)
        cx1 = x0 + self.pw - P(16)
        pen.rounded_rectangle((cx1 - cw, y0 + P(10), cx1, y0 + P(30)), radius=P(10), fill=accent + (60,), outline=accent + (200,))
        pen.text((cx1 - cw + P(9), y0 + P(12)), chip, font=chip_font, fill=accent + (255,))
        ly = y0 + P(32)
        for text in lines:
            pen.text((tx, ly), shown_text(text), font=line_font, fill=TEXT_MAIN)
            ly += P(15)

        # meta line (drawn per frame) and the hint
        meta_y = y0 + ph - P(28)
        self._meta_xy = (tx, meta_y)
        hint_font = font("reg", 11 * self.s)
        hint = self._hint_text()
        hint_img = Image.new("RGBA", (max(1, int(hint_font.getlength(hint)) + 2), _line_h(hint_font)), (0, 0, 0, 0))
        ImageDraw.Draw(hint_img).text((0, 0), hint, font=hint_font, fill=TEXT_DIM)
        img.alpha_composite(hint_img, (max(tx, x0 + self.pw - P(18) - hint_img.width), meta_y + P(1)))

        # the progress bar: a see-through groove with a solid fill
        bx, bw, bh = x0 + P(20), self.pw - P(40), max(2, P(4))
        by = y0 + ph - P(10)
        groove = Image.new("RGBA", (bw, bh), (0, 0, 0, 0))
        ImageDraw.Draw(groove).rounded_rectangle((0, 0, bw - 1, bh - 1), radius=bh // 2, fill=accent + (70,))
        img.paste(groove, (bx, by))
        step, top = _num(st.get("step")) or 0, _num(st.get("maxSteps"))
        if st.get("phase") == "done":
            frac = 1.0
        else:
            frac = min(1.0, max(0.0, step / top)) if top else 0.0
        fill_w = int(round(bw * frac))
        if fill_w > 0:
            pen.rounded_rectangle((bx, by, bx + fill_w - 1, by + bh - 1), radius=bh // 2, fill=accent + (255,))

        # the details panel
        live_dot = None
        panel_rect = None
        if self.expanded:
            qy = y0 + ph + P(8)
            ph2 = min(panel_h, total_h - qy - 1)
            img.paste(Image.new("RGBA", (self.pw, ph2), CARD_FILL), (x0, qy), rr_mask(self.pw, ph2, 16 * self.s))
            pen = ImageDraw.Draw(img)
            pen.text((x0 + P(18), qy + P(10)), "TASK", font=font("sb", 10 * self.s), fill=TEXT_DIM)
            pen.text((x0 + P(56), qy + P(8)), ellipsize(st.get("task") or "", font("reg", 13 * self.s), self.pw - P(74)),
                     font=font("reg", 13 * self.s), fill=TEXT_MAIN)
            ry = qy + P(40)
            if not rows:
                pen.text((x0 + P(18), ry + P(4)), "Waiting for the first step…", font=font("reg", 12 * self.s), fill=TEXT_DIM)
            started = _num(st.get("startedAt"))
            for i, row in enumerate(rows):
                newest = i == len(rows) - 1
                dot_c = accent if newest else (110, 120, 136)
                d = P(8)
                dx, dy = x0 + P(18), ry + P(6)
                pen.ellipse((dx, dy, dx + d, dy + d), fill=dot_c + (255,))
                if newest and st.get("phase") in LIVE_PHASES:
                    live_dot = (dx + d // 2, dy + d // 2)
                head_font, sub_font = font("sb", 12 * self.s), font("reg", 11 * self.s)
                when = ""
                at = _num(row.get("at"))
                if at is not None and started:
                    when = mmss(at - started) if at > started else mmss(at)
                elif at is not None:
                    when = mmss(at)
                tw = int(sub_font.getlength(when)) if when else 0
                head = f"{_num(row.get('step')) or i + 1}. {_one_line(row.get('thought') or '')}"
                pen.text((dx + P(18), ry + P(1)), ellipsize(head, head_font, self.pw - P(70) - tw), font=head_font, fill=TEXT_MAIN)
                if when:
                    pen.text((x0 + self.pw - P(18) - tw, ry + P(2)), when, font=sub_font, fill=TEXT_DIM)
                result = om.result_line(row)
                if result is not None:
                    sub, sub_tone = result
                    sub_c = hexrgb(ACCENT.get(sub_tone, ACCENT["live"])) + (255,)
                else:
                    sub, sub_c = _one_line(row.get("action") or ""), TEXT_DIM
                if sub:
                    pen.text((dx + P(18), ry + P(18)), ellipsize(sub, sub_font, self.pw - P(60)), font=sub_font, fill=sub_c)
                ry += P(ROW_H)
            panel_rect = (self.win_x + x0, self.oy + qy, self.pw, panel_h)

        self._static = img
        self._pill_rect = (self.win_x + x0, self.oy + y0, self.pw, ph)
        self._panel_rect = panel_rect
        self.layout = {"meta_base": self._meta_base(), "hint": hint_img, "bar": (bx, by, bw, bh), "live_dot": live_dot}
        self.emit("layout", pill=list(self._pill_rect), panel=list(panel_rect) if panel_rect else None)

    def render(self, now: float) -> Optional[Image.Image]:
        """The card's picture now (static part plus the clock and the live dot), or None while idle."""
        if self.state.get("phase", "idle") == "idle":
            return None
        key = self._key()
        if key != self._static_key or self._static is None:
            self._draw_static()
            self._static_key = key
        img = self._static.copy()
        pen = ImageDraw.Draw(img)
        meta = self.layout["meta_base"]
        clock = self._elapsed()
        text = " · ".join(t for t in (meta, clock) if t)
        if text:
            pen.text(self._meta_xy, text, font=font("sb", 11 * self.s), fill=TEXT_DIM)
        dot = self.layout.get("live_dot")
        if dot is not None:
            r = self._px(3 + 2 * (0.5 + 0.5 * math.sin(now * 4.0)))
            pen.ellipse((dot[0] - r - 2, dot[1] - r - 2, dot[0] + r + 2, dot[1] + r + 2),
                        outline=hexrgb(ACCENT[self.tone]) + (140,), width=1)
        return img

    def frame(self, now: float) -> Optional[Image.Image]:
        img = self.render(now)
        if img is None:
            self.win.hide()
            return None
        t0 = self._shown_since if self._shown_since is not None else now
        k = ease_out((now - t0) / APPEAR_S)
        alpha = 255.0 * k
        if self._leave_t0 is not None:
            alpha *= 1.0 - ease_out((now - self._leave_t0) / LEAVE_S)
        drop = int(round(-28 * self.s * (1.0 - k)))
        self.win.set_array(premul(img))
        self.win.show()
        self.win.flush(alpha=int(round(alpha)), x=self.win_x, y=self.oy + drop, h=img.height)
        return img


# ── Edge glow ─────────────────────────────────────────────────────────────────

FADE_IN_S = 0.9
FADE_OUT_S = 1.4
TONE_MIX_S = 0.6


class Aura:
    """The glow round one screen's edges: a colour wheel turning slowly, breathing, fading in and out."""

    def __init__(self, w: int, h: int, scale: float, x: int, y: int):
        self.w, self.h = int(w), int(h)
        self.win = LayeredWindow(self.w, self.h, x, y, True)
        self.alpha = 0.0
        self.alpha_target = 0.0
        self._fade_from = 0.0
        self._fade_t0: Optional[float] = None
        self.tone = "live"
        self.lut_to = make_lut(PALETTES["live"])
        self._lut_from = self.lut_to.copy()
        self.mix_t0 = -1.0
        band = max(8.0, 120.0 * (scale or 1.0))
        radius = 28.0 * (scale or 1.0)
        yy, xx = np.mgrid[0:self.h, 0:self.w].astype(np.float32)
        ex = np.minimum(xx, self.w - 1 - xx)
        ey = np.minimum(yy, self.h - 1 - yy)
        dist = np.minimum(ex, ey)
        corner = (ex < radius) & (ey < radius)
        dist = np.where(corner, np.maximum(0.0, radius - np.hypot(radius - ex, radius - ey)), dist)
        weight = np.clip(1.0 - dist / band, 0.0, 1.0) ** 2
        flat = weight.reshape(-1)
        self._idx = np.nonzero(flat > 0.0)[0]
        self._weight = flat[self._idx].astype(np.float32)[:, None]
        cy, cx = (self.h - 1) / 2.0, (self.w - 1) / 2.0
        turn = np.mod(np.arctan2(yy.reshape(-1)[self._idx] - cy, xx.reshape(-1)[self._idx] - cx) / (2 * math.pi), 1.0)
        self._turn = (turn * 256).astype(np.int64) % 256
        self.buf = np.zeros((self.h, self.w, 4), dtype=np.uint8)
        self.buf.reshape(-1, 4)[self._idx, 3] = np.round(self._weight[:, 0] * 255).astype(np.uint8)
        self._paint(self.lut_to, 0)
        del yy, xx, ex, ey, dist, corner, weight

    def _paint(self, lut: np.ndarray, offset: int) -> None:
        rgb = lut[(self._turn + offset) % 256] * self._weight
        px = self.buf.reshape(-1, 4)
        px[self._idx, 0] = rgb[:, 2].astype(np.uint8)
        px[self._idx, 1] = rgb[:, 1].astype(np.uint8)
        px[self._idx, 2] = rgb[:, 0].astype(np.uint8)

    def _lut(self, now: float) -> np.ndarray:
        if self.mix_t0 < 0:
            return self.lut_to
        k = (now - self.mix_t0) / TONE_MIX_S
        if k >= 1.0:
            self._lut_from = self.lut_to.copy()
            self.mix_t0 = -1.0
            return self.lut_to
        k = max(0.0, k)
        return self._lut_from * (1.0 - k) + self.lut_to * k

    def set_tone(self, tone: str, now: float) -> None:
        name = tone if tone in PALETTES else "live"
        if name == self.tone:
            return
        self._lut_from = self._lut(now).copy()
        self.tone = name
        self.lut_to = make_lut(PALETTES[name])
        self.mix_t0 = now

    def fade_to(self, target: float, now: float) -> None:
        target = float(target)
        if target == self.alpha_target:
            return
        self._fade_from = self.alpha
        self.alpha_target = target
        self._fade_t0 = now

    def hide(self) -> None:
        self.alpha = 0.0
        self.alpha_target = 0.0
        self._fade_t0 = None
        self.win.hide()

    def picture(self, now: float) -> Image.Image:
        """The glow as a plain RGBA picture at full strength (for the debug snapshot)."""
        self._paint(self._lut(now), int(now * 10) % 256)
        px = self.buf.astype(np.uint16)
        a = np.maximum(px[..., 3:4], 1)
        rgb = np.minimum(px[..., [2, 1, 0]] * 255 // a, 255)
        return Image.fromarray(np.concatenate([rgb, px[..., 3:4]], axis=2).astype(np.uint8), "RGBA")

    def frame(self, now: float) -> None:
        if self._fade_t0 is not None:
            span = FADE_IN_S if self.alpha_target > self._fade_from else FADE_OUT_S
            k = (now - self._fade_t0) / span
            if k >= 1.0:
                self.alpha = self.alpha_target
                self._fade_t0 = None
            else:
                k = max(0.0, k)
                self.alpha = self._fade_from + (self.alpha_target - self._fade_from) * k
        if self.alpha <= 0.0:
            self.win.hide()
            return
        self._paint(self._lut(now), int(now * 10) % 256)
        breath = 0.84 + 0.16 * math.sin(2 * math.pi * now / 4.2)
        self.win.set_array(self.buf)
        self.win.show()
        self.win.flush(alpha=int(round(255 * self.alpha * breath)))


# ── Cursor light ──────────────────────────────────────────────────────────────

COMET_SIZE = 170
JUMP_PX = 70


class Comet:
    """A soft light on the cursor while a task is live, with a ripple when the cursor jumps."""

    def __init__(self, scale: float):
        self.s = float(scale or 1.0)
        self.size = int(COMET_SIZE * self.s)
        self.half = self.size // 2
        self.win = LayeredWindow(self.size, self.size, 0, 0, True)
        self._calm = self._draw(None)
        self._ripples: Dict[int, np.ndarray] = {}
        self._prev: Optional[Tuple[int, int]] = None
        self._ripple_t0 = -1.0

    def _draw(self, k: Optional[float]) -> np.ndarray:
        n = self.size
        yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
        r = np.hypot(xx - (n - 1) / 2.0, yy - (n - 1) / 2.0) / (n / 2.0)
        glow = np.clip(1.0 - r / 0.42, 0.0, 1.0) ** 2 * 120.0 + np.clip(1.0 - r / 0.1, 0.0, 1.0) * 110.0
        if k is not None:
            ring_r = 0.12 + 0.82 * k
            glow = glow + np.clip(1.0 - np.abs(r - ring_r) / 0.05, 0.0, 1.0) * 220.0 * (1.0 - k)
        alpha = np.clip(glow, 0, 255)
        colour = np.array(hexrgb(ACCENT["live"]), dtype=np.float32)
        out = np.zeros((n, n, 4), dtype=np.uint8)
        for dst, chan in ((0, 2), (1, 1), (2, 0)):
            out[..., dst] = (colour[chan] * alpha / 255.0).astype(np.uint8)
        out[..., 3] = alpha.astype(np.uint8)
        return out

    def hide(self) -> None:
        self.win.hide()
        self._prev = None
        self._ripple_t0 = -1.0

    def frame(self, now: float, pos: Tuple[int, int], on: bool, running: bool) -> None:
        if not on:
            self.hide()
            return
        x, y = int(pos[0]), int(pos[1])
        if running and self._prev is not None and math.hypot(x - self._prev[0], y - self._prev[1]) > JUMP_PX * self.s:
            self._ripple_t0 = now
        self._prev = (x, y)
        idx = om.ripple_frame(self._ripple_t0, now)
        if idx is None:
            self.win.set_array(self._calm)
        else:
            if idx not in self._ripples:
                self._ripples[idx] = self._draw((idx + 0.5) / om.RIPPLE_FRAMES)
            self.win.set_array(self._ripples[idx])
        self.win.show()
        self.win.flush(alpha=255, x=x - self.half, y=y - self.half)


# ── "Show me how" pointer ─────────────────────────────────────────────────────


class Pointer:
    """A breathing ring at the step's point and a card beside it with Next / Done (the only clickable window)."""

    def __init__(self, emit: Callable):
        self.emit = emit
        self.data: Optional[Dict[str, Any]] = None
        self.marker = None
        self.card = None
        self.buttons: Dict[str, Tuple[int, int, int, int]] = {}
        self._t0 = 0.0
        self._screens: List[dl.Screen] = []

    def _drop_windows(self) -> None:
        for win in (self.marker, self.card):
            if win is not None:
                win.destroy()
        self.marker = None
        self.card = None
        self.buttons = {}

    def destroy(self) -> None:
        self._drop_windows()
        self.data = None

    def set(self, raw: Any, screens: Sequence[dl.Screen], now: float) -> None:
        self._screens = list(screens)
        self._drop_windows()
        self.data = clean_pointer(raw)
        if self.data is not None:
            self._show(now)

    def relayout(self, screens: Sequence[dl.Screen], now: float) -> None:
        self._screens = list(screens)
        self._drop_windows()
        if self.data is not None:
            self._show(now)

    def _show(self, now: float) -> None:
        data = self.data
        step = data["steps"][data["index"]]
        screen = dl.screen_at(self._screens, step["x"], step["y"])
        if screen is None:
            self.data = None
            self.emit("pointer", action="gone")
            return
        s = screen.scale or 1.0
        self._t0 = now
        side = int(round(64 * s))
        self.marker = LayeredWindow(side, side, step["x"] - side // 2, step["y"] - side // 2, True)
        self.marker.set_array(premul(self._ring_picture(side, s)))
        self.marker.show()
        self.marker.flush(alpha=_breath(now, now))
        w = int(300 * s)
        total = len(data["steps"])
        lines = []
        if total > 1:
            lines.append((f"Step {data['index'] + 1} of {total}", font("sb", 11 * s), hexrgb(ACCENT["live"]) + (255,)))
        label_f = label_font(step["label"], 14 * s, bold=True)
        for text in wrap_lines(step["label"], label_f, w - int(34 * s), 4):
            lines.append((text, label_f, TEXT_MAIN))
        bh, bw, gap = int(round(28 * s)), int(round(70 * s)), int(round(8 * s))
        img, _below = _card(w, lines, s, hexrgb(ACCENT["live"]), extra_h=bh + int(round(8 * s)))
        pad = int(round(13 * s))
        right, bottom = w - pad, img.height - pad
        names = ["done"] if data["index"] >= total - 1 else ["next", "done"]
        x1 = right
        pen = ImageDraw.Draw(img)
        for name in names:
            box = (x1 - bw, bottom - bh, x1, bottom)
            self.buttons[name] = box
            primary = name == names[0]
            fill = hexrgb(ACCENT["live"]) + (255,) if primary else (52, 60, 74, 255)
            pen.rounded_rectangle((box[0], box[1], box[2] - 1, box[3] - 1), radius=int(8 * s), fill=fill)
            word = "Next" if name == "next" else "Done"
            bf = font("sb", 12 * s)
            pen.text((box[0] + (bw - bf.getlength(word)) / 2, box[1] + int(5 * s)), word, font=bf,
                     fill=(10, 14, 20, 255) if primary else TEXT_MAIN)
            x1 = box[0] - gap
        cx, cy, _dx, _dy = place_card(step["x"], step["y"], _screen_box(screen), w, img.height,
                                      int(round(46 * s)), int(round(10 * s)))
        self.card = LayeredWindow(w, img.height, cx, cy, False, handler=self._on_card)
        self.card.set_array(premul(img))
        self.card.show()
        self.card.flush(alpha=255)

    @staticmethod
    def _ring_picture(side: int, s: float) -> Image.Image:
        img = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        pen = ImageDraw.Draw(img)
        c = hexrgb(ACCENT["live"])
        m = int(round(8 * s))
        pen.ellipse((m, m, side - 1 - m, side - 1 - m), outline=c + (255,), width=max(2, int(round(4 * s))))
        mid = side // 2
        tip = int(round(5 * s))
        pen.polygon([(mid - tip, mid), (mid + tip, mid), (mid, mid + tip)], fill=c + (255,))   # a small arrow head at the point
        return img

    def hit(self, x: int, y: int) -> Optional[str]:
        for name, (l, t, r, b) in self.buttons.items():
            if l <= x < r and t <= y < b:
                return name
        return None

    def _on_card(self, msg: int, wparam: int, lparam: int) -> Optional[int]:
        if msg == WM_LBUTTONUP:
            x = ctypes.c_short(lparam & 0xFFFF).value
            y = ctypes.c_short((lparam >> 16) & 0xFFFF).value
            action = self.hit(x, y)
            if action:
                self.emit("pointer", action=action)
            return 0
        if msg == WM_MOUSEACTIVATE:
            return MA_NOACTIVATE
        if msg == WM_SETCURSOR and user32 is not None:
            user32.SetCursor(user32.LoadCursorW(None, IDC_HAND))
            return 1
        return None

    def frame(self, now: float) -> None:
        if self.marker is not None:
            self.marker.flush(alpha=_breath(self._t0, now))


# ── Action marks, walkthrough ring, free drawing ──────────────────────────────


class Marks:
    """Draws what overlay_marks.py has cleaned: target boxes, click ripples, refusals, the walkthrough
    ring, the pointer preview line and free drawings. Every window is click-through."""

    def __init__(self, screens: Optional[Sequence[dl.Screen]] = None):
        self.screens: List[dl.Screen] = list(screens or [])
        self.active = False
        self.target: Optional[Dict[str, Any]] = None
        self.boxes: List[Any] = []
        self.ripple_id: Optional[int] = None
        self.ripple_win = None
        self._ripple_t0 = -1.0
        self._refused_id: Optional[int] = None
        self.refused_wins: List[Any] = []
        self._refused_t0 = -1.0
        self.ring: Optional[Dict[str, Any]] = None
        self.ring_wins: List[Any] = []
        self._ring_t0 = 0.0
        self._ring_has_ring = False
        self.draw: Optional[Dict[str, Any]] = None
        self.draw_wins: List[Any] = []
        self.draw_t0 = 0.0
        self._dismissed_draw: Optional[int] = None
        self.status_win = None
        self._fly_to: Optional[Tuple[int, int]] = None
        self._fly_from: Optional[Tuple[int, int]] = None
        self._fly_t0 = 0.0

    # helpers

    def _screen(self, x: int, y: int) -> Optional[dl.Screen]:
        return dl.screen_at(self.screens, x, y)

    @staticmethod
    def _kill(wins) -> None:
        for win in wins:
            if win is not None:
                win.destroy()

    @staticmethod
    def _put(img: Image.Image, x: int, y: int, alpha: int = 255):
        win = LayeredWindow(img.width, img.height, x, y, True)
        win.set_array(premul(img))
        win.show()
        win.flush(alpha=alpha)
        return win

    @property
    def drawing(self) -> bool:
        return bool(self.draw_wins)

    @property
    def fly_to(self) -> Optional[Tuple[int, int]]:
        return self._fly_to

    # updates from Electron

    def update(self, raw: Any, now: float) -> None:
        m = om.clean_marks(raw)
        self.active = m["active"]
        self._set_target(m["target"], now)
        ripple = m["ripple"]
        if ripple is not None and ripple["id"] != self.ripple_id:
            self.ripple_id = ripple["id"]
            self._start_ripple(ripple["x"], ripple["y"], now)
        refused = m["refused"]
        if refused is not None and refused["id"] != self._refused_id:
            self._refused_id = refused["id"]
            self._start_refusal(refused, now)
        if not om.same_ring(m["ring"], self.ring):
            self._kill(self.ring_wins)
            self.ring_wins = []
            self.ring = m["ring"]
            if self.ring is not None:
                self._ring_t0 = now
                self._build_ring()
        draw = m["draw"]
        if draw is None:
            self._kill(self.draw_wins)
            self.draw_wins = []
            self.draw = None
        elif not om.same_draw(draw, self.draw):
            self._kill(self.draw_wins)
            self.draw_wins = []
            self.draw = draw
            if draw["id"] != self._dismissed_draw:
                self._dismissed_draw = None
                self.draw_t0 = now
                self._build_draw()

    def _set_target(self, target: Optional[Dict[str, Any]], now: float) -> None:
        old = self.target
        if not om.same_points(target, old):
            self._kill(self.boxes)
            self.boxes = []
            for x, y in om.points_of(target):
                screen = self._screen(x, y)
                if screen is not None:
                    left, top, side = om.box_window(x, y, screen.scale)
                    self.boxes.append(self._put(self._box_picture(side, screen.scale), left, top))
        if not om.same_status(target, old) or (self.status_win is None and om.preview_point(target) and (target or {}).get("status")):
            self._kill([self.status_win])
            self.status_win = None
            self._build_status(target)
        point = om.preview_point(target)
        if point != self._fly_to:
            self._fly_to = point
            self._fly_from = None
        self.target = target

    def _build_status(self, target: Optional[Dict[str, Any]]) -> None:
        point = om.preview_point(target)
        text = (target or {}).get("status") or ""
        if point is None or not text:
            return
        screen = self._screen(*point)
        if screen is None:
            return
        s = screen.scale or 1.0
        f = label_font(text, 13 * s, bold=True)
        w = int(f.getlength(shown_text(text))) + int(round(30 * s))
        img, _ = _card(w, [(text, f, TEXT_MAIN)], s)
        x, y = om.place_beside(point[0], point[1], _screen_box(screen), img.width, img.height,
                               int(round(30 * s)), int(round(8 * s)))
        self.status_win = self._put(img, x, y)

    def pointer_at(self, now: float, cursor: Tuple[int, int]) -> Tuple[int, int]:
        """Where the cursor light goes: the real cursor, or along the preview flight to the target."""
        if self._fly_to is None:
            return cursor
        if self._fly_from is None:
            self._fly_from = (int(cursor[0]), int(cursor[1]))
            self._fly_t0 = now
        screen = self._screen(*self._fly_to)
        return om.flight_point(self._fly_from, self._fly_to, self._fly_t0, now, screen.scale if screen else 1.0)

    @staticmethod
    def _box_picture(side: int, s: float) -> Image.Image:
        img = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        pen = ImageDraw.Draw(img)
        inner = int(round(om.BOX * (s or 1.0)))
        m = (side - inner) // 2
        c = hexrgb(ACCENT["live"])
        pen.rounded_rectangle((m - 3, m - 3, side - m + 2, side - m + 2), radius=int(12 * s), outline=c + (70,), width=3)
        pen.rounded_rectangle((m, m, side - m - 1, side - m - 1), radius=int(10 * s), outline=c + (255,), width=max(2, int(2 * s)))
        return img

    def _start_ripple(self, x: int, y: int, now: float) -> None:
        self._kill([self.ripple_win])
        self.ripple_win = None
        screen = self._screen(x, y)
        if screen is None:
            return
        side = int(round(120 * (screen.scale or 1.0)))
        self.ripple_win = LayeredWindow(side, side, x - side // 2, y - side // 2, True)
        self._ripple_t0 = now

    @staticmethod
    def _ripple_picture(side: int, k: float) -> Image.Image:
        img = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        r = (0.15 + 0.8 * k) * side / 2
        c = side / 2
        ImageDraw.Draw(img).ellipse((c - r, c - r, c + r, c + r), outline=hexrgb(ACCENT["live"]) + (int(255 * (1 - k)),),
                                    width=max(2, side // 30))
        return img

    def _start_refusal(self, refused: Dict[str, Any], now: float) -> None:
        self._kill(self.refused_wins)
        self.refused_wins = []
        screen = self._screen(refused["x"], refused["y"])
        if screen is None:
            return
        s = screen.scale or 1.0
        side = int(round(64 * s))
        ring = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        m = int(round(8 * s))
        ImageDraw.Draw(ring).ellipse((m, m, side - 1 - m, side - 1 - m), outline=hexrgb(ACCENT["bad"]) + (255,),
                                     width=max(2, int(round(4 * s))))
        ring_win = self._put(ring, refused["x"] - side // 2, refused["y"] - side // 2, alpha=0)
        kicker, reason = om.refusal_lines(refused.get("reason") or "")
        w = int(round(280 * s))
        body = font("reg", 12 * s)
        lines = [(kicker, font("sb", 10 * s), hexrgb(ACCENT["bad"]) + (255,))]
        lines += [(t, body, TEXT_MAIN) for t in wrap2(reason, body, w - int(34 * s))]
        img, _ = _card(w, lines, s, hexrgb(ACCENT["bad"]))
        x, y = om.place_beside(refused["x"], refused["y"], _screen_box(screen), img.width, img.height,
                               int(round(40 * s)), int(round(10 * s)))
        self.refused_wins = [ring_win, self._put(img, x, y, alpha=0)]
        self._refused_t0 = now

    def _build_ring(self) -> None:
        ring = self.ring
        main = self.screens[0] if self.screens else None
        rect = ring.get("rect")
        screen = self._screen((rect[0] + rect[2]) // 2, (rect[1] + rect[3]) // 2) if rect else None
        found = screen is not None
        base = screen or main
        if base is None:
            return
        s = base.scale or 1.0
        wins = []
        if found:
            left, top, w, h = om.ring_window(rect, s)
            img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
            pen = ImageDraw.Draw(img)
            g = int(round(om.RING_GLOW * s))
            c = hexrgb(ACCENT["live"])
            pen.rounded_rectangle((g // 2, g // 2, w - 1 - g // 2, h - 1 - g // 2), radius=int(12 * s), outline=c + (80,), width=max(2, g // 2))
            pen.rounded_rectangle((g, g, w - 1 - g, h - 1 - g), radius=int(10 * s), outline=c + (255,), width=max(2, int(3 * s)))
            wins.append(self._put(img, left, top))
        cw = int(round(om.RING_CARD_W * s))
        body = font("reg", 12 * s)
        lines = [(om.ring_kicker(ring["index"], ring["total"], found), font("sb", 10 * s), hexrgb(ACCENT["live"]) + (255,)),
                 (ring["label"], label_font(ring["label"], 14 * s, bold=True), TEXT_MAIN)]
        if ring.get("say"):
            lines += [(t, body, TEXT_MAIN) for t in wrap_lines(ring["say"], body, cw - int(34 * s), 3)]
        lines.append((om.ring_note(found), font("reg", 11 * s), TEXT_DIM))
        card, _ = _card(cw, lines, s, hexrgb(ACCENT["live"]))
        if found:
            x, y = om.card_beside_rect(rect, _screen_box(screen), cw, card.height, int(round(18 * s)), int(round(10 * s)))
        else:
            x, y = om.missing_place(_screen_box(main), cw, card.height, main.scale)
        wins.append(self._put(card, x, y))
        self._ring_has_ring = found
        self.ring_wins = wins

    def _render_draw_outline(self, kind: str, w: int, h: int, color: str, scale: float) -> Image.Image:
        """A circle or box filling a w x h window inside its edge room; the inside stays clear."""
        s = scale or 1.0
        edge = int(round(om.DRAW_EDGE * s))
        stroke = max(2, int(round(om.DRAW_STROKE * s)))
        rgb = hexrgb(om.DRAW_COLORS.get(color, om.DRAW_COLORS[om.DRAW_DEFAULT_COLOR]))
        img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        pen = ImageDraw.Draw(img)
        box = (edge, edge, w - 1 - edge, h - 1 - edge)
        shade = (box[0] - 2, box[1] - 2, box[2] + 2, box[3] + 2)
        if kind == "circle":
            pen.ellipse(shade, outline=(0, 0, 0, 110), width=stroke + 4)
            pen.ellipse(box, outline=rgb + (255,), width=stroke)
        else:
            pen.rounded_rectangle(shade, radius=int(10 * s), outline=(0, 0, 0, 110), width=stroke + 4)
            pen.rounded_rectangle(box, radius=int(8 * s), outline=rgb + (255,), width=stroke)
        return img

    def _render_line(self, w: int, h: int, a: Tuple[float, float], b: Tuple[float, float], color: str, s: float,
                     head: bool) -> Image.Image:
        stroke = max(2, int(round(om.DRAW_STROKE * s)))
        rgb = hexrgb(om.DRAW_COLORS.get(color, om.DRAW_COLORS[om.DRAW_DEFAULT_COLOR]))
        img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        pen = ImageDraw.Draw(img)
        pen.line([a, b], fill=(0, 0, 0, 110), width=stroke + 4)
        pen.line([a, b], fill=rgb + (255,), width=stroke)
        if head:
            ang = math.atan2(b[1] - a[1], b[0] - a[0])
            size = om.DRAW_ARROW_HEAD * s
            wing = [(b[0] - size * math.cos(ang + d), b[1] - size * math.sin(ang + d)) for d in (0.45, -0.45)]
            pen.polygon([b, wing[0], wing[1]], fill=rgb + (255,))
        return img

    def _build_draw(self) -> None:
        wins = []
        for shape in self.draw["shapes"]:
            cx, cy = om.draw_middle(shape)
            screen = self._screen(cx, cy)
            if screen is None:
                continue
            s = screen.scale or 1.0
            box_of_screen = _screen_box(screen)
            kind = shape["kind"]
            ends = None
            if kind != "text":
                if kind == "arrow":
                    ends = om.arrow_ends(shape, box_of_screen, s)
                    outline = (ends[0][0], ends[0][1], ends[1][0], ends[1][1])
                elif kind == "underline":
                    a, b = om.underline_ends(shape, s)
                    outline = (a[0], a[1], b[0], b[1])
                else:
                    outline = om.draw_outline(shape, s)
                left, top, w, h = om.draw_window(outline, s)
                if kind in ("arrow", "underline"):
                    p, q = (ends if kind == "arrow" else om.underline_ends(shape, s))
                    img = self._render_line(w, h, (p[0] - left, p[1] - top), (q[0] - left, q[1] - top), shape["color"], s,
                                            head=kind == "arrow")
                else:
                    img = self._render_draw_outline(kind, w, h, shape["color"], s)
                wins.append(self._put(img, left, top, alpha=0))
            if shape.get("text"):
                text = shape["text"]
                f = label_font(text, 14 * s, bold=True)
                w = int(f.getlength(shown_text(text))) + int(round(28 * s))
                rgb = hexrgb(om.DRAW_COLORS.get(shape["color"], om.DRAW_COLORS[om.DRAW_DEFAULT_COLOR]))
                img, _ = _card(w, [(text, f, TEXT_MAIN)], s, rgb)
                x, y = om.label_place(shape, box_of_screen, img.width, img.height, s, ends)
                wins.append(self._put(img, x, y, alpha=0))
        self.draw_wins = wins

    def dismiss_draw(self) -> None:
        """Esc took the drawing down: it is not drawn again while Electron still sends the same one."""
        self._kill(self.draw_wins)
        self.draw_wins = []
        if self.draw is not None:
            self._dismissed_draw = self.draw["id"]

    # time

    def frame(self, now: float) -> None:
        if self.ripple_win is not None:
            k = om.ripple_progress(self._ripple_t0, now)
            if k is None and now >= self._ripple_t0:
                self.ripple_win.destroy()
                self.ripple_win = None
            elif k is not None:
                self.ripple_win.set_array(premul(self._ripple_picture(self.ripple_win.w, k)))
                self.ripple_win.show()
                self.ripple_win.flush(alpha=255)
        if self.refused_wins:
            a = om.refused_alpha(self._refused_t0, now)
            if a is None and now >= self._refused_t0:
                self._kill(self.refused_wins)
                self.refused_wins = []
            elif a is not None:
                for win in self.refused_wins:
                    win.flush(alpha=int(round(a * 255)))
        if self.ring_wins and self._ring_has_ring:
            self.ring_wins[0].flush(alpha=_breath(self._ring_t0, now))
        if self.draw_wins:
            a = om.draw_alpha(self.draw_t0, now, self.draw["seconds"] if self.draw else om.DRAW_DEFAULT_S)
            if a is None and now >= self.draw_t0:
                self._kill(self.draw_wins)
                self.draw_wins = []
            elif a is not None:
                for win in self.draw_wins:
                    win.flush(alpha=int(round(a * 255)))

    def hide(self) -> None:
        """The task ended: its marks and the ring go; a free drawing stays (it is not part of the task)."""
        self._kill(self.boxes + [self.ripple_win, self.status_win] + self.refused_wins + self.ring_wins)
        self.boxes, self.refused_wins, self.ring_wins = [], [], []
        self.ripple_win = None
        self.status_win = None
        self.ring = None
        self.target = None
        self.active = False
        self._fly_to = None
        self._fly_from = None

    def relayout(self, screens: Sequence[dl.Screen], now: float) -> None:
        self.screens = list(screens)
        self._kill(self.boxes + [self.ripple_win, self.status_win] + self.refused_wins + self.ring_wins + self.draw_wins)
        self.boxes, self.refused_wins, self.ring_wins, self.draw_wins = [], [], [], []
        self.ripple_win = None
        self.status_win = None
        target, self.target = self.target, None
        self._set_target(target, now)
        if self.ring is not None:
            self._build_ring()
        if self.draw is not None and self.draw["id"] != self._dismissed_draw:
            self._build_draw()

    def destroy(self) -> None:
        self.hide()
        self._kill(self.draw_wins)
        self.draw_wins = []
        self.draw = None


# ── Recording sign ────────────────────────────────────────────────────────────


class RecordingSign:
    """The red dot and timer at the top right of the main screen while the user records a skill."""

    def __init__(self):
        self.win = None
        self.data: Optional[Dict[str, int]] = None
        self._since = 0.0
        self._scale = 1.0
        self._drawn: Any = None
        self._on = False

    def shown(self) -> bool:
        return self.win is not None and self._on

    def destroy(self) -> None:
        if self.win is not None:
            try:
                self.win.destroy()
            except Exception:  # noqa: BLE001
                pass
        self.win = None
        self._on = False
        self._drawn = None

    def set(self, raw: Any, main: Optional[dl.Screen], now: float) -> bool:
        self.destroy()
        self.data = om.clean_recording(raw)
        self._since = now
        if self.data is None:
            return False
        return self._open(main, now)

    def relayout(self, main: Optional[dl.Screen], now: float) -> None:
        if self.data is None:
            return
        self.data["elapsed_ms"] += int(round(max(0.0, now - self._since) * 1000))
        self._since = now
        self.destroy()
        self._open(main, now)

    def _open(self, main: Optional[dl.Screen], now: float) -> bool:
        if main is None:
            return False
        try:
            self._scale = main.scale or 1.0
            left, top, w, h = om.recording_place(_screen_box(main), self._scale)
            self.win = LayeredWindow(w, h, left, top, True)
            self._paint(now)
            self.win.show()
            self.win.flush(alpha=255)
            self._on = True
        except Exception:  # noqa: BLE001 - never claim a sign that is not on screen
            log.exception("recording sign could not be drawn")
            self.destroy()
            return False
        return True

    def _paint(self, now: float) -> None:
        clock = om.recording_clock(self.data["elapsed_ms"], self._since, now)
        level = int(round(om.recording_dot_alpha(self._since, now) * 20))
        if (clock, level) == self._drawn:
            return
        s = self._scale
        w, h = self.win.w, self.win.h
        img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        img.paste(Image.new("RGBA", (w, h), CARD_FILL), (0, 0), rr_mask(w, h, h / 2))
        pen = ImageDraw.Draw(img)
        d = int(round(12 * s))
        dx, dy = int(round(13 * s)), (h - d) // 2
        pen.ellipse((dx, dy, dx + d, dy + d), fill=(255, 69, 58, int(255 * level / 20)))
        f = font("sb", 13 * s)
        pen.text((dx + d + int(round(9 * s)), (h - _line_h(f)) // 2), f"REC  {clock}", font=f, fill=TEXT_MAIN)
        self.win.set_array(premul(img))
        self._drawn = (clock, level)

    def frame(self, now: float) -> None:
        if self.win is not None and self.data is not None:
            self._paint(now)
            self.win.flush(alpha=255)


# ── The process ───────────────────────────────────────────────────────────────

ESC_RENEW_S = 30.0


def _fallback_screens() -> List[dl.Screen]:
    w, h = 1920, 1080
    try:
        w, h = int(user32.GetSystemMetrics(0)) or w, int(user32.GetSystemMetrics(1)) or h
    except Exception:  # noqa: BLE001
        pass
    return dl.order([(0, 0, w, h, True)])


class OverlayApp:
    def __init__(self):
        self.state: Dict[str, Any] = {"phase": "idle"}
        self.q: "queue.Queue[Any]" = queue.Queue()
        self.running = True
        self._out_lock = threading.Lock()
        self.esc = EscGuard(lambda: self.q.put({"cmd": "esc_key"})) if EscGuard is not None else None
        self._esc_since: Optional[float] = None
        relay = lambda event, **fields: self.emit(event, **fields)  # noqa: E731 - reads self.emit at call time
        self.pointer = Pointer(relay)
        self.marks = Marks()
        self.recording = RecordingSign()
        self.hud = None
        self.comet = None
        self.auras: List[Aura] = []
        self._screens: List[dl.Screen] = []
        self._key: Any = None
        try:
            screens = dl.read_screens()
        except Exception:  # noqa: BLE001
            screens = []
        self._build(screens or _fallback_screens(), 0.0)

    # output

    def emit(self, event: str, **fields: Any) -> None:
        line = json.dumps({"event": event, **fields}, ensure_ascii=False)
        with self._out_lock:
            out = sys.stdout
            out.write(line + "\n")
            out.flush()

    # screens

    def _main(self) -> Optional[dl.Screen]:
        return self._screens[0] if self._screens else None

    def _build(self, screens: Sequence[dl.Screen], now: float) -> None:
        expanded = self.hud.expanded if self.hud is not None else False
        esc_hint = self.hud.esc_stop if self.hud is not None else False
        for win_owner in self.auras + [self.comet, self.hud]:
            if win_owner is not None:
                win_owner.win.destroy()
        self._screens = list(screens)
        self._key = dl.layout_key(self._screens)
        main = self._screens[0]
        relay = lambda event, **fields: self.emit(event, **fields)  # noqa: E731
        self.auras = [Aura(sc.width, sc.height, sc.scale, sc.left, sc.top) for sc in self._screens]
        self.comet = Comet(main.scale)
        self.hud = Hud(main.width, main.scale, relay, main.left, main.top)
        self.hud.set_expanded(expanded)
        self.hud.set_esc_stop(esc_hint)
        if self.state.get("phase", "idle") != "idle":
            self.hud.set_state(self.state, now)
            self._follow_glow(now)
        self.pointer.relayout(self._screens, now)
        self.marks.relayout(self._screens, now)
        self.recording.relayout(main, now)

    def _check_layout(self, now: float) -> None:
        try:
            screens = dl.read_screens()
        except Exception:  # noqa: BLE001 - keep what is shown until the layout can be read again
            return
        if not screens or dl.layout_key(screens) == self._key:
            return
        log.info("screen layout changed: %d screen(s)", len(screens))
        self._build(screens, now)

    # the Esc hook

    def _set_esc(self, now: float) -> None:
        live = self.state.get("phase") in LIVE_PHASES
        wanted = live or self.marks.ring is not None or self.marks.drawing
        guard = self.esc
        if guard is None:
            self.hud.set_esc_stop(False)
            return
        if not wanted:
            if guard.armed:
                guard.disarm()
            self._esc_since = None
            self.hud.set_esc_stop(False)
            return
        guard.take = live
        if guard.armed and self._esc_since is not None and now - self._esc_since > ESC_RENEW_S:
            guard.disarm()           # Windows drops a hook that once answered late: put a fresh one on
        fresh = not guard.armed
        guard.arm()
        if fresh and guard.armed:
            self._esc_since = now
        self.hud.set_esc_stop(bool(guard.armed))

    # commands

    def _follow_glow(self, now: float) -> None:
        phase = self.state.get("phase", "idle")
        for aura in self.auras:
            if phase in LIVE_PHASES:
                aura.set_tone("live", now)
                aura.fade_to(1.0, now)
            elif phase == "done":
                aura.set_tone(END_TONES.get(self.state.get("status"), "warn"), now)
                aura.fade_to(0.0, now)
            else:
                aura.fade_to(0.0, now)

    def _apply(self, msg: Any, now: float) -> None:
        if not isinstance(msg, dict):
            return
        cmd = msg.get("cmd")
        if cmd == "state":
            st = msg.get("state")
            self.state = st if isinstance(st, dict) and st else {"phase": "idle"}
            self._set_esc(now)
            self.hud.set_state(self.state, now)
            self._follow_glow(now)
        elif cmd == "esc_key":
            self._on_esc(now)
        elif cmd == "hide":
            self.marks.hide()
            self.state = {"phase": "idle"}
            self.hud.hide()
            for aura in self.auras:
                aura.hide()
            self.comet.hide()
            self._set_esc(now)
        elif cmd == "expand":
            self.hud.set_expanded(bool(msg.get("value", True)))
        elif cmd == "pointer":
            self.pointer.set(msg.get("pointer"), self._screens, now)
        elif cmd == "marks":
            self.marks.update(msg.get("marks"), now)
            self._set_esc(now)
        elif cmd == "recording":
            shown = self.recording.set(msg.get("recording"), self._main(), now)
            seq = msg.get("seq")
            if isinstance(seq, int) and not isinstance(seq, bool):
                self.emit("recording", seq=seq, shown=shown)
        elif cmd == "snapshot":
            path = msg.get("path") or "overlay-snapshot.png"
            try:
                self._snapshot(str(path), now)
            except Exception as err:  # noqa: BLE001 - reported to Electron
                self.emit("error", message=f"snapshot: {err}")
            else:
                self.emit("snapshot", path=path)
        elif cmd == "ping":
            self.emit("pong")
        elif cmd == "shutdown":
            self.running = False

    def _on_esc(self, now: float) -> None:
        phase = self.state.get("phase")
        if phase in ("starting", "running"):
            self.emit("stop", id=self.state.get("id"), via="esc")
            return
        if phase == "stopping":
            return
        if self.marks.ring is not None:
            self.emit("guide_stop", via="esc")
        if self.marks.drawing:
            self.marks.dismiss_draw()
            self.emit("draw_stop", via="esc")
            self._set_esc(now)

    def _snapshot(self, path: str, now: float) -> None:
        main = self._main()
        canvas = Image.new("RGBA", (main.width, main.height), (58, 60, 68, 255))
        if self.auras:
            canvas.alpha_composite(self.auras[0].picture(now))
        card = self.hud.render(now)
        if card is not None:
            canvas.alpha_composite(card, (self.hud.win_x - main.left, 0))
        canvas.convert("RGB").save(path)

    # input

    def _reader(self) -> None:
        try:
            for raw in sys.stdin:
                line = raw.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except ValueError:
                    self.emit("error", message="invalid json")
                    continue
                self.q.put(msg)
        except Exception:  # noqa: BLE001 - a broken pipe ends the process like end of input
            log.exception("stdin reader stopped")
        self.q.put(None)

    def _demo_feeder(self) -> None:
        start = time.monotonic()
        for at, msg in _demo_sequence(0.0):
            time.sleep(max(0.0, at - (time.monotonic() - start)))
            self.q.put(msg)

    # main loop

    def run(self, demo: bool = False) -> None:
        main = self._main()
        self.emit("ready", screen={"width": main.width, "height": main.height}, scale=main.scale,
                  screens=len(self._screens), pid=os.getpid())
        threading.Thread(target=self._demo_feeder if demo else self._reader, name="overlay-input", daemon=True).start()
        frame_no = 0
        last_layout = time.monotonic()
        point = None
        msg = None
        try:
            while self.running:
                started = time.monotonic()
                now = started
                while True:
                    try:
                        cmd = self.q.get_nowait()
                    except queue.Empty:
                        break
                    if cmd is None:
                        self.running = False
                        break
                    try:
                        self._apply(cmd, now)
                    except Exception:  # noqa: BLE001
                        log.exception("command failed: %r", cmd)
                if not self.running:
                    break
                if point is None:
                    point = _POINT() if _ON_WIN32 else None
                    msg = _MSG() if _ON_WIN32 else None
                try:
                    while user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_REMOVE):
                        user32.TranslateMessage(ctypes.byref(msg))
                        user32.DispatchMessageW(ctypes.byref(msg))
                    user32.GetCursorPos(ctypes.byref(point))
                    cursor = (int(point.x), int(point.y))
                except Exception:  # noqa: BLE001
                    log.exception("window messages failed")
                    cursor = (0, 0)
                self.hud.set_pointer(cursor[0], cursor[1], now)
                if now - last_layout >= 1.0:
                    last_layout = now
                    self._check_layout(now)
                self._draw_frame(frame_no, now, cursor)
                frame_no += 1
                time.sleep(max(0.0, 1.0 / 60 - (time.monotonic() - started)))
        finally:
            self.running = False
            if self.esc is not None:
                try:
                    self.esc.disarm()
                except Exception:  # noqa: BLE001
                    pass
            for owner in self.auras + [self.comet, self.hud]:
                try:
                    owner.win.destroy()
                except Exception:  # noqa: BLE001
                    pass
            for close in (self.pointer.destroy, self.marks.destroy, self.recording.destroy):
                try:
                    close()
                except Exception:  # noqa: BLE001
                    pass

    def _draw_frame(self, n: int, now: float, cursor: Tuple[int, int]) -> None:
        phase = self.state.get("phase", "idle")
        steps = [
            (True, lambda: self.marks.frame(now)),
            (True, lambda: self.comet.frame(now, self.marks.pointer_at(now, cursor),
                                            phase in LIVE_PHASES or self.marks.fly_to is not None,
                                            phase == "running" and not self.marks.active)),
            (n % 4 == 0, lambda: [aura.frame(now) for aura in self.auras]),
            (n % 2 == 0, lambda: self.hud.frame(now)),
            (n % 2 == 0, lambda: self.pointer.frame(now)),
            (n % 6 == 0, lambda: self.recording.frame(now)),
        ]
        for due, draw in steps:
            if not due:
                continue
            try:
                draw()
            except Exception:  # noqa: BLE001 - a drawing error never ends the loop
                log.exception("drawing failed")


def _demo_sequence(t0: float) -> List[Tuple[float, Dict[str, Any]]]:
    """A made-up task for `--demo`: (time in seconds, command) pairs from t0."""
    started = int(t0 * 1000)
    thoughts = ["Opening the Start menu", "Typing Notepad", "Pressing Enter"]
    actions = ['agent.key("win")', 'agent.type("notepad")', 'agent.key("enter")']
    rows: List[Dict[str, Any]] = []
    base = {"id": "demo", "task": "Open Notepad", "source": "voice", "maxSteps": 10, "startedAt": started}
    seq: List[Tuple[float, Dict[str, Any]]] = [(t0 + 0.5, {"cmd": "state", "state": dict(base, phase="starting", step=0, history=[])})]
    for i in range(3):
        rows = rows + [{"step": i + 1, "thought": thoughts[i], "action": actions[i], "at": started + 2000 * (i + 1)}]
        seq.append((t0 + 2.0 + 2.0 * i, {"cmd": "state", "state": dict(base, phase="running", step=i + 1,
                                                                            thought=thoughts[i], history=list(rows))}))
    done = dict(base, phase="done", status="done", steps=3, summary="Notepad is open.", history=list(rows),
                finishedAt=started + 8000)
    seq.append((t0 + 8.0, {"cmd": "state", "state": done}))
    seq.append((t0 + 11.0, {"cmd": "state", "state": dict(done, leaving=True)}))
    seq.append((t0 + 11.6, {"cmd": "hide"}))
    seq.append((t0 + 12.2, {"cmd": "shutdown"}))
    return seq


def main(argv: Optional[List[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)     # per-monitor aware, before any window or screen read
    except Exception:  # noqa: BLE001
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:  # noqa: BLE001
            pass
    logging.basicConfig(stream=sys.stderr, level=getattr(logging, os.environ.get("JARVIS_OVERLAY_LOG", "INFO").upper(), logging.INFO),
                        format="%(asctime)s overlay %(levelname)s %(message)s")
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stdin.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    app = OverlayApp()
    app.run(demo="--demo" in args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
