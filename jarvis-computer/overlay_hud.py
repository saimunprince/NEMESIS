"""
Jarvis - Agent takeover overlay (glow + cursor comet + HUD)
==============================================================

Alag process, Electron (computer-overlay.js) isay chalata hai. Screen par:
  1. Aura   — HAR screen ke kinaron par neela glow jo aahista ghoomta aur saans
              leta hai (khatam par sabz, fail par laal). Agent har screen dekhta
              aur chala sakta hai, is liye nishan bhi har screen par.
  2. Comet  — cursor ke peeche naram roshni, agent ke click par ripple
  3. HUD    — upar beech mein card: computer icon, step, soch, waqt, source, aur
              details panel (poora task + har step ki activity: soch, action,
              waqt) jo mouse card par le jane se khulta hai. Main screen par.

Screens har second dobara parhi jati hain (desktop_layout.read_screens): screen
jure, hate, khiske, resolution / scale ya main screen badle to glow aur HUD nayi
jagah par ban jate hain — process 15 minute garam rehta hai, purana naap nahi.

HUD par koi button NAHI, aur wo mouse ko bilkul nahi chhoota (click-through):
  Agent ko ye window screenshot mein dikhti hi nahi — to agar ye click leti,
  agent ko screen ka wo hissa "khali" dikhta magar uska click yahan atak jata
  (browser ke tabs theek isi jagah hote hain). Usool: jo surface agent chala
  raha hai wo 100% sachcha rahe. Rokne ke raste jo agent kabhi trigger nahi
  kar sakta: Esc (asli keyboard ka — agent ka apna Esc nahi ginta, dekho
  esc_guard.py), apna mouse hilao, ya voice ko "stop" bolo. Ctrl+Alt+Esc
  Electron ki taraf se backup hai.

Kyun Python (Electron ki window kyun nahi):
  Agent har step par screenshot leta hai. Electron ki transparent window ko
  screenshot se nikalne par (content protection) wo KAALI aa jati hai — agent
  andha. Windows ke layered (UpdateLayeredWindow) window par
  WDA_EXCLUDEFROMCAPTURE sahi kaam karta hai: window screenshot mein bilkul
  nahi aati. Is liye rendering yahan hai, aur Electron sirf state bhejta hai.

Protocol — NDJSON, ek line ek paigham:
    stdin  (Electron -> yahan)
        {"cmd":"state","state":{"phase":"running","id":"t1","task":"...","source":"voice",
                                 "step":3,"maxSteps":50,"thought":"...","startedAt":1712345678901}}
        {"cmd":"hide"}    {"cmd":"expand","value":true}    {"cmd":"snapshot","path":"..."}  (debug)    {"cmd":"shutdown"}
        {"cmd":"pointer","pointer":{"steps":[{"x":10,"y":20,"label":"Click File"}],"index":0}|null}
        {"cmd":"marks","marks":{"target":{...}|null,"ripple":{...}|null,"refused":{...}|null}}  (overlay_marks.py)
        {"cmd":"recording","recording":{"elapsed_ms":12000,"steps":4}|null,"seq":7}   R6: red dot + timer (RecordingSign)
    stdout (yahan -> Electron)
        {"event":"ready"}   {"event":"layout","pill":[x,y,w,h],"panel":[x,y,w,h]|null}
        {"event":"stop","id":"t1","via":"esc"}    # user ne asli keyboard par Esc dabaya
        {"event":"guide_stop","via":"esc"}        # R4: Esc while only a walkthrough's ring shows (the key still reaches the app)
        {"event":"draw_stop","via":"esc"}         # free drawing: Esc while a drawing shows and no task runs (the key still reaches the app)
        {"event":"pointer","action":"next"|"done"|"gone"}  # "show me how" card: Next / Done, ya jagah ab kisi screen par nahi
        {"event":"recording","seq":7,"shown":true|false}  # R6: answer to that "recording" command: is the sign on screen now

  4. Pointer — "show me how" (voice ka point_at): jahan click karna hai wahan ek
              ring aur teer, saath ek chhota card (Step 1 of 3, kya karna hai,
              Next / Done). Ring click-through hai; sirf card ke do button click
              lete hain. Mouse kabhi nahi hilta, kuch click nahi hota. Ye bhi
              screenshot mein nahi aata (WDA_EXCLUDEFROMCAPTURE). "hide" se nahi
              chhupta: sirf Electron ka `pointer: null` ya user ka Done.
  5. Marks  — the engine's own screen action (overlay_marks.py): a box round the
              place an input is about to go, a ring once a click ran there, and a
              red ring with the reason when a check refused it. Only from Electron's
              "marks" (built from the engine's events); click-through, excluded
              from capture, gone on "hide".
              Roamies plan R4 adds the mark "ring" (a guided walkthrough's step): a
              ring round the control and a card with the step, or the card alone
              when the control was not found. While only a ring shows (no task),
              Esc is watched but NOT taken (the real Esc still reaches the user's
              app) and sends "guide_stop": the app ends the walkthrough alone, never
              its emergency stop. While a task runs, Esc stays the task's stop.
              Free drawing adds the mark "draw" (the brain's draw_on_screen): arrows,
              circles, boxes, underlines and short labels, drawn only from Electron's
              "marks". It fades after its own seconds, is not touched by "hide", and
              while it shows with no task Esc is watched, not taken, and sends
              "draw_stop" (only the drawing goes).

Akela chala kar dekhne ke liye:
    python overlay_hud.py --demo
"""

from __future__ import annotations

import ctypes
import json
import logging
import math
import os
import platform
import queue
import sys
import threading
import time
import traceback
from ctypes import wintypes
from typing import Any, Dict, List, Optional, Tuple


# ── DPI awareness — sab se pehle ─────────────────────────────────────────────
def _dpi_aware() -> None:
    try:
        u = ctypes.windll.user32
        u.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        if u.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
            return
    except Exception:  # noqa: BLE001
        pass
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:  # noqa: BLE001
        pass


if platform.system() == "Windows":
    _dpi_aware()

import numpy as np  # noqa: E402
from PIL import Image, ImageDraw, ImageFilter, ImageFont  # noqa: E402

logging.basicConfig(level=os.environ.get("JARVIS_OVERLAY_LOG", "INFO"), stream=sys.stderr,
                    format="%(asctime)s %(levelname)s overlay: %(message)s")
log = logging.getLogger("overlay")

import desktop_layout  # noqa: E402  (har screen ka naqsha; ye process DPI aware hai, upar)
import overlay_marks  # noqa: E402  (the marks' pure rules: no Win32 there)

# Esc = stop. Na mile to HUD waisa hi chalta hai — sirf ishara purana rehta hai.
try:
    from esc_guard import EscGuard
except Exception:  # noqa: BLE001
    EscGuard = None

# ---------------------------------------------------------------- Win32
user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

WS_EX_LAYERED = 0x00080000
WS_EX_TRANSPARENT = 0x00000020
WS_EX_TOPMOST = 0x00000008
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_NOACTIVATE = 0x08000000
WS_POPUP = 0x80000000
SW_SHOWNOACTIVATE, SW_HIDE = 4, 0
ULW_ALPHA = 0x02
AC_SRC_OVER, AC_SRC_ALPHA = 0x00, 0x01
HWND_TOPMOST = ctypes.c_void_p(-1)
SWP_NOSIZE, SWP_NOACTIVATE, SWP_NOREDRAW, SWP_NOMOVE = 0x0001, 0x0010, 0x0008, 0x0002
WDA_EXCLUDEFROMCAPTURE = 0x11
PM_REMOVE = 0x0001
IDC_ARROW = 32512
IDC_HAND = 32649
WM_SETCURSOR, WM_MOUSEACTIVATE, WM_LBUTTONUP = 0x0020, 0x0021, 0x0202
MA_NOACTIVATE = 3


class BLENDFUNCTION(ctypes.Structure):
    _fields_ = [("BlendOp", ctypes.c_byte), ("BlendFlags", ctypes.c_byte),
                ("SourceConstantAlpha", ctypes.c_byte), ("AlphaFormat", ctypes.c_byte)]


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [("biSize", wintypes.DWORD), ("biWidth", wintypes.LONG), ("biHeight", wintypes.LONG),
                ("biPlanes", wintypes.WORD), ("biBitCount", wintypes.WORD), ("biCompression", wintypes.DWORD),
                ("biSizeImage", wintypes.DWORD), ("biXPelsPerMeter", wintypes.LONG), ("biYPelsPerMeter", wintypes.LONG),
                ("biClrUsed", wintypes.DWORD), ("biClrImportant", wintypes.DWORD)]


class BITMAPINFO(ctypes.Structure):
    _fields_ = [("bmiHeader", BITMAPINFOHEADER), ("bmiColors", wintypes.DWORD * 3)]


WNDPROC =ctypes.WINFUNCTYPE(ctypes.c_longlong, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)


class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [("cbSize", wintypes.UINT), ("style", wintypes.UINT), ("lpfnWndProc", WNDPROC), ("cbClsExtra", ctypes.c_int),
                ("cbWndExtra", ctypes.c_int), ("hInstance", wintypes.HINSTANCE), ("hIcon", wintypes.HICON), ("hCursor", wintypes.HANDLE),
                ("hbrBackground", wintypes.HBRUSH), ("lpszMenuName", wintypes.LPCWSTR), ("lpszClassName", wintypes.LPCWSTR), ("hIconSm", wintypes.HICON)]


HDC, HWND, HGDIOBJ = wintypes.HDC, wintypes.HWND, wintypes.HGDIOBJ
user32.CreateWindowExW.restype = HWND
user32.CreateWindowExW.argtypes = [wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD, ctypes.c_int, ctypes.c_int,
                                   ctypes.c_int, ctypes.c_int, HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID]
user32.DefWindowProcW.restype = ctypes.c_longlong
user32.DefWindowProcW.argtypes = [HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.GetDC.restype = HDC
user32.GetDC.argtypes = [HWND]
user32.ReleaseDC.argtypes = [HWND, HDC]
user32.ShowWindow.argtypes = [HWND, ctypes.c_int]
user32.DestroyWindow.argtypes = [HWND]
user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
user32.GetSystemMetrics.argtypes = [ctypes.c_int]
user32.GetSystemMetrics.restype = ctypes.c_int
user32.SetWindowDisplayAffinity.argtypes = [HWND, wintypes.DWORD]
user32.SetWindowPos.argtypes = [HWND, HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT]
user32.UpdateLayeredWindow.argtypes = [HWND, HDC, ctypes.POINTER(wintypes.POINT), ctypes.POINTER(wintypes.SIZE), HDC,
                                       ctypes.POINTER(wintypes.POINT), wintypes.COLORREF, ctypes.POINTER(BLENDFUNCTION), wintypes.DWORD]
user32.PeekMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT]
user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
user32.DispatchMessageW.restype = ctypes.c_longlong
user32.LoadCursorW.restype = wintypes.HANDLE
user32.LoadCursorW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR]
user32.SetCursor.argtypes = [wintypes.HANDLE]
gdi32.CreateCompatibleDC.restype = HDC
gdi32.CreateCompatibleDC.argtypes = [HDC]
gdi32.CreateDIBSection.restype = wintypes.HBITMAP
gdi32.CreateDIBSection.argtypes = [HDC, ctypes.c_void_p, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p), wintypes.HANDLE, wintypes.DWORD]
gdi32.SelectObject.restype = HGDIOBJ
gdi32.SelectObject.argtypes = [HDC, HGDIOBJ]
gdi32.DeleteObject.argtypes = [HGDIOBJ]
gdi32.DeleteDC.argtypes = [HDC]

_HANDLERS: Dict[int, Any] = {}


def _wndproc(hwnd, msg, wp, lp):
    h = _HANDLERS.get(hwnd)
    if h is not None:
        try:
            r = h(msg, wp, lp)
            if r is not None:
                return r
        except Exception:  # noqa: BLE001
            log.error("wndproc: %s", traceback.format_exc())
    return user32.DefWindowProcW(hwnd, msg, wp, lp)


_WNDPROC_REF = WNDPROC(_wndproc)
_CLASS_NAME = "JarvisAgentOverlay2"
_CLASS_DONE = False


def _register_class() -> None:
    global _CLASS_DONE
    if _CLASS_DONE:
        return
    wc = WNDCLASSEXW()
    wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
    wc.lpfnWndProc = _WNDPROC_REF
    wc.hInstance = kernel32.GetModuleHandleW(None)
    wc.hCursor = user32.LoadCursorW(None, ctypes.cast(IDC_ARROW, wintypes.LPCWSTR))
    wc.lpszClassName = _CLASS_NAME
    if not user32.RegisterClassExW(ctypes.byref(wc)):
        err = ctypes.get_last_error()
        if err != 1410:
            raise ctypes.WinError(err)
    _CLASS_DONE = True


class LayeredWindow:
    """Per-pixel alpha window. click_through=True to mouse aar-paar jata hai."""

    def __init__(self, w: int, h: int, x: int, y: int, click_through: bool, handler=None):
        _register_class()
        self.w, self.h, self.x, self.y = w, h, x, y
        ex = WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | (WS_EX_TRANSPARENT if click_through else 0)
        self.hwnd = user32.CreateWindowExW(ex, _CLASS_NAME, None, WS_POPUP, x, y, w, h, None, None, kernel32.GetModuleHandleW(None), None)
        if not self.hwnd:
            raise ctypes.WinError(ctypes.get_last_error())
        if handler is not None:
            _HANDLERS[self.hwnd] = handler
        try:
            user32.SetWindowDisplayAffinity(self.hwnd, WDA_EXCLUDEFROMCAPTURE)
        except Exception:  # noqa: BLE001
            pass
        self._screen_dc = user32.GetDC(None)
        self._mem_dc = gdi32.CreateCompatibleDC(self._screen_dc)
        bmi = BITMAPINFO()
        bmi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
        bmi.bmiHeader.biWidth, bmi.bmiHeader.biHeight = w, -h
        bmi.bmiHeader.biPlanes, bmi.bmiHeader.biBitCount = 1, 32
        self._bits = ctypes.c_void_p()
        self._bitmap = gdi32.CreateDIBSection(self._screen_dc, ctypes.byref(bmi), 0, ctypes.byref(self._bits), None, 0)
        self._old = gdi32.SelectObject(self._mem_dc, self._bitmap)
        self.visible = False
        self._destroyed = False

    def set_array(self, bgra_premul: np.ndarray) -> None:
        arr = np.ascontiguousarray(bgra_premul)
        ctypes.memmove(self._bits, arr.ctypes.data, arr.nbytes)

    def flush(self, alpha: int = 255, x: Optional[int] = None, y: Optional[int] = None, h: Optional[int] = None) -> None:
        """`h` do to bitmap ka sirf upar wala hissa dikhao (window utni hi unchi ho jati hai)."""
        if self._destroyed:
            return
        if x is not None:
            self.x, self.y = x, y
        blend = BLENDFUNCTION(AC_SRC_OVER, 0, max(0, min(255, int(alpha))), AC_SRC_ALPHA)
        size = wintypes.SIZE(self.w, self.h if h is None else max(1, min(self.h, int(h))))
        src = wintypes.POINT(0, 0)
        dst = wintypes.POINT(self.x, self.y)
        user32.UpdateLayeredWindow(self.hwnd, self._screen_dc, ctypes.byref(dst), ctypes.byref(size), self._mem_dc,
                                   ctypes.byref(src), 0, ctypes.byref(blend), ULW_ALPHA)

    def show(self) -> None:
        if not self.visible:
            user32.ShowWindow(self.hwnd, SW_SHOWNOACTIVATE)
            user32.SetWindowPos(self.hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE)
            self.visible = True

    def hide(self) -> None:
        if self.visible:
            user32.ShowWindow(self.hwnd, SW_HIDE)
            self.visible = False

    def destroy(self) -> None:
        if self._destroyed:
            return
        self._destroyed = True
        _HANDLERS.pop(self.hwnd, None)
        try:
            gdi32.SelectObject(self._mem_dc, self._old)
            gdi32.DeleteObject(self._bitmap)
            gdi32.DeleteDC(self._mem_dc)
            user32.ReleaseDC(None, self._screen_dc)
            user32.DestroyWindow(self.hwnd)
        except Exception:  # noqa: BLE001
            pass


# ---------------------------------------------------------------- helpers
def premul(img: Image.Image) -> np.ndarray:
    """PIL RGBA (straight) -> premultiplied BGRA uint8 array."""
    a = np.asarray(img.convert("RGBA"), dtype=np.uint16)
    out = np.empty(a.shape, dtype=np.uint8)
    al = a[..., 3]
    out[..., 0] = (a[..., 2] * al // 255).astype(np.uint8)
    out[..., 1] = (a[..., 1] * al // 255).astype(np.uint8)
    out[..., 2] = (a[..., 0] * al // 255).astype(np.uint8)
    out[..., 3] = al.astype(np.uint8)
    return out


def hexrgb(h: str) -> Tuple[int, int, int]:
    h = h.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


# Rang: sirf EK khandan — kaam ke dauran neela (gehra → bijli jaisa → aasmani,
# aahista ghoomta hua taake "saans" le), khatam par sabz, rukne par amber,
# fail par laal. Rang-birangi (rainbow) aura jaan boojh kar nahi — saaf sci-fi look.
PALETTES = {
    "live": ["#0A84FF", "#3FA9FF", "#7CD4FF", "#2F8CFF", "#1467F5", "#4FB3FF"],
    "ok": ["#30D158", "#4ADE80", "#22C55E", "#5EEA8C", "#2FBF6B", "#3DD66E"],
    "warn": ["#FF9F0A", "#FFB340", "#FF9F0A", "#FFC069", "#FF9F0A", "#FFAD2E"],
    "bad": ["#FF453A", "#FF6961", "#FF375F", "#FF453A", "#FF7A70", "#FF5A50"],
}
ACCENT = {"live": "#4FB3FF", "ok": "#3DD66E", "warn": "#FFB340", "bad": "#FF6961"}


def make_lut(colors: List[str]) -> np.ndarray:
    """256 x 3 float32 RGB, cyclic (aakhri rang wapas pehle par)."""
    pts = [hexrgb(c) for c in colors] + [hexrgb(colors[0])]
    n = len(pts) - 1
    lut = np.zeros((256, 3), np.float32)
    for i in range(256):
        f = i / 256 * n
        k = int(f)
        t = f - k
        a, b = pts[k], pts[k + 1]
        lut[i] = [a[j] + (b[j] - a[j]) * t for j in range(3)]
    return lut


def ease_out(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return 1 - (1 - t) ** 3


def rr_mask(w: int, h: int, r: float, ss: int = 4) -> Image.Image:
    m = Image.new("L", (w * ss, h * ss), 0)
    ImageDraw.Draw(m).rounded_rectangle([(0, 0), (w * ss - 1, h * ss - 1)], radius=r * ss, fill=255)
    return m.resize((w, h), Image.LANCZOS)


def circle_mask(d: int, ss: int = 4) -> Image.Image:
    m = Image.new("L", (d * ss, d * ss), 0)
    ImageDraw.Draw(m).ellipse([(0, 0), (d * ss - 1, d * ss - 1)], fill=255)
    return m.resize((d, d), Image.LANCZOS)


def angle_map(w: int, h: int, cx: float, cy: float) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    return ((np.arctan2(yy - cy, xx - cx) / (2 * math.pi) + 0.5) * 256).astype(np.uint8)


def colorize(amap: np.ndarray, lut: np.ndarray, phase: int) -> Image.Image:
    idx = (amap + np.uint8(phase & 255))
    rgb = lut[idx].astype(np.uint8)
    return Image.fromarray(np.dstack([rgb, np.full(amap.shape, 255, np.uint8)]), "RGBA")


_FONT_CACHE: Dict[Tuple[str, float], Any] = {}


def font(kind: str, size: float):
    key = (kind, round(size, 1))
    if key in _FONT_CACHE:
        return _FONT_CACHE[key]
    names = {"reg": ["segoeui.ttf", "arial.ttf"], "sb": ["seguisb.ttf", "segoeuib.ttf", "arialbd.ttf"], "b": ["segoeuib.ttf", "arialbd.ttf"]}[kind]
    f = None
    for n in names:
        try:
            f = ImageFont.truetype(os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", n), size)
            break
        except OSError:
            continue
    if f is None:
        f = ImageFont.load_default()
    _FONT_CACHE[key] = f
    return f


_SHAPES_TEXT: Optional[bool] = None


def shapes_text() -> bool:
    """Does the imaging library shape complex scripts itself (its "raqm" part)? Checked once."""
    global _SHAPES_TEXT
    if _SHAPES_TEXT is None:
        try:
            from PIL import features

            _SHAPES_TEXT = bool(features.check("raqm"))
        except Exception:  # noqa: BLE001
            _SHAPES_TEXT = False
    return _SHAPES_TEXT


def label_font(text: str, size: float):
    """The font for a free-drawing label: the HUD's own for Latin text; for other scripts (Bangla) a
    Windows font that has them, when installed. Without a shaping engine the caller puts Bangla's
    front vowel signs in the order they are seen (overlay_marks.bangla_seen_order); joined consonants
    are then still drawn apart."""
    if all(ord(ch) < 0x250 or 0x2000 <= ord(ch) < 0x2100 for ch in text):
        return font("sb", size)
    key = ("wide", round(size, 1))
    if key not in _FONT_CACHE:
        found = None
        for n in ("NirmalaS.ttf", "Nirmala.ttf", "Nirmala.ttc", "seguisb.ttf"):
            try:
                found = ImageFont.truetype(os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", n), size)
                break
            except OSError:
                continue
        _FONT_CACHE[key] = found if found is not None else font("sb", size)
    return _FONT_CACHE[key]


def ellipsize(text: str, fnt, max_w: float) -> str:
    text = " ".join((text or "").split())
    if fnt.getlength(text) <= max_w:
        return text
    lo, hi = 0, len(text)
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if fnt.getlength(text[:mid].rstrip() + "…") <= max_w:
            lo = mid
        else:
            hi = mid - 1
    return text[:lo].rstrip() + "…"


def wrap2(text: str, fnt, max_w: float) -> List[str]:
    text = " ".join((text or "").split())
    if fnt.getlength(text) <= max_w:
        return [text]
    words = text.split(" ")
    line, i = "", 0
    while i < len(words) and fnt.getlength((line + " " + words[i]).strip()) <= max_w:
        line = (line + " " + words[i]).strip()
        i += 1
    rest = " ".join(words[i:])
    return [line, ellipsize(rest, fnt, max_w)] if rest else [line]


# ---------------------------------------------------------------- Aura
class Aura:
    """Ek screen ka glow. `x, y` us screen ka upar-baayan kona (desktop ke asli pixel)."""

    def __init__(self, sw: int, sh: int, S: float, x: int = 0, y: int = 0):
        self.sw, self.sh = sw, sh
        self.win = LayeredWindow(sw, sh, x, y, click_through=True)
        self.buf = np.zeros((sh, sw, 4), np.uint8)
        yy, xx = np.mgrid[0:sh, 0:sw].astype(np.float32)
        r = 18 * S
        hx, hy = sw / 2, sh / 2
        qx = np.abs(xx + 0.5 - hx) - (hx - r)
        qy = np.abs(yy + 0.5 - hy) - (hy - r)
        sd = np.minimum(np.maximum(qx, qy), 0) + np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) - r
        d = np.maximum(-sd, 0)
        soft = np.clip(1 - d / (165 * S), 0, 1) ** 2.2 * 0.40
        core = np.clip(1 - d / (72 * S), 0, 1) ** 2.6 * 0.85
        rim = np.clip(1 - np.abs(d - 1.2 * S) / (1.9 * S), 0, 1) * 0.95
        cx = np.clip(1 - np.minimum(xx, sw - 1 - xx) / (260 * S), 0, 1)
        cy = np.clip(1 - np.minimum(yy, sh - 1 - yy) / (260 * S), 0, 1)
        w = np.clip((soft + core) * (1 + 0.5 * cx * cy) + rim, 0, 1)
        w8 = (w * 255).astype(np.uint8)
        amap = angle_map(sw, sh, hx, hy)
        B = int(175 * S)
        self.strips = []
        for sl in [(slice(0, B), slice(0, sw)), (slice(sh - B, sh), slice(0, sw)),
                   (slice(B, sh - B), slice(0, B)), (slice(B, sh - B), slice(sw - B, sw))]:
            self.strips.append((sl, w8[sl].copy(), amap[sl].copy()))
            self.buf[sl][..., 3] = w8[sl]
        del yy, xx, qx, qy, sd, d, soft, core, rim, cx, cy, w, w8, amap
        self.tone = "live"
        self.lut_cur = make_lut(PALETTES["live"])
        self.lut_from = self.lut_cur.copy()
        self.lut_to = self.lut_cur.copy()
        self.mix_t0 = -1.0
        self.table = self._table(self.lut_cur)
        self.alpha = 0.0
        self.alpha_target = 0.0
        self.alpha_t0 = 0.0
        self.alpha_from = 0.0

    @staticmethod
    def _table(lut: np.ndarray) -> np.ndarray:
        # table[weight, angle] = premultiplied BGR
        wgt = np.arange(256, dtype=np.float32)[:, None, None] / 255.0
        bgr = lut[None, :, ::-1] * wgt
        return bgr.astype(np.uint8)

    def set_tone(self, tone: str, now: float) -> None:
        if tone == self.tone:
            return
        self.tone = tone
        self.lut_from = self.lut_cur.copy()
        self.lut_to = make_lut(PALETTES.get(tone, PALETTES["live"]))
        self.mix_t0 = now

    def fade_to(self, target: float, now: float) -> None:
        if target != self.alpha_target:
            self.alpha_from, self.alpha_target, self.alpha_t0 = self.alpha, target, now

    def frame(self, now: float) -> None:
        if self.mix_t0 >= 0:
            k = min(1.0, (now - self.mix_t0) / 0.6)
            self.lut_cur = self.lut_from + (self.lut_to - self.lut_from) * k
            self.table = self._table(self.lut_cur)
            if k >= 1.0:
                self.mix_t0 = -1.0
        dur = 0.9 if self.alpha_target > self.alpha_from else 1.4
        self.alpha = self.alpha_from + (self.alpha_target - self.alpha_from) * ease_out((now - self.alpha_t0) / dur)
        if self.alpha <= 0.001 and self.alpha_target == 0:
            self.win.hide()
            return
        phase = int((now / 16.0) * 256) & 255
        for sl, w8, amap in self.strips:
            self.buf[sl][..., :3] = self.table[w8, (amap + np.uint8(phase))]
        self.win.set_array(self.buf)
        wave = 0.66 + 0.34 * (0.5 + 0.5 * math.sin(now * 2 * math.pi / 3.6))
        self.win.show()
        self.win.flush(alpha=int(255 * wave * self.alpha))


# ---------------------------------------------------------------- Comet
class Comet:
    def __init__(self, S: float):
        self.size = int(170 * S)
        s = self.size
        r = s / 2
        yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
        d = np.sqrt((xx - r) ** 2 + (yy - r) ** 2) / r
        core = np.clip(1 - d / 0.14, 0, 1) ** 1.4
        c1 = np.clip(1 - d / 0.42, 0, 1) ** 1.8
        c2 = np.clip(1 - d / 0.70, 0, 1) ** 2.4
        img = np.zeros((s, s, 4), np.float32)
        # safed markaz → aasmani → gehra neela (aura ke saath ek hi khandan)
        white, sky, deep = np.array([255, 255, 255]), np.array([120, 205, 255]), np.array([20, 110, 245])
        col = deep[None, None] * c2[..., None] + (sky - deep)[None, None] * c1[..., None] + (white - sky)[None, None] * core[..., None]
        alpha = np.clip(core * 0.55 + c1 * 0.42 + c2 * 0.22, 0, 1)
        img[..., :3] = np.clip(col, 0, 255)
        img[..., 3] = alpha * 255
        self.base = Image.fromarray(img.astype(np.uint8), "RGBA").filter(ImageFilter.GaussianBlur(2 * S))
        self.base_pm = premul(self.base)
        self.rings = []
        for i in range(14):
            t = i / 13
            sc = 0.35 + (3.2 - 0.35) * ease_out(t)
            rad = 13 * S * sc
            a = int(255 * (1 - t) ** 1.2)
            im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
            dr = ImageDraw.Draw(im)
            dr.ellipse([(r - rad, r - rad), (r + rad, r + rad)], outline=(255, 255, 255, a), width=max(1, int(2 * S)))
            glow = im.filter(ImageFilter.GaussianBlur(3 * S))
            g = np.asarray(glow).astype(np.float32)
            g[..., 0], g[..., 1], g[..., 2] = 110, 195, 255
            self.rings.append(Image.alpha_composite(Image.fromarray(g.astype(np.uint8), "RGBA"), im))
        self.win = LayeredWindow(s, s, -s, -s, click_through=True)
        self.ripple_t0 = -1.0
        self.prev: Optional[Tuple[int, int]] = None
        self.pos = (-s, -s)

    def frame(self, now: float, cur: Tuple[int, int], live: bool, ripple_ok: bool) -> None:
        if not live:
            self.win.hide()
            self.prev = None
            return
        if self.prev is not None and ripple_ok and math.hypot(cur[0] - self.prev[0], cur[1] - self.prev[1]) > 70:
            self.ripple_t0 = now
        self.prev = cur
        half = self.size // 2
        x, y = cur[0] - half, cur[1] - half
        if self.ripple_t0 >= 0 and now - self.ripple_t0 < 0.62:
            k = min(13, int((now - self.ripple_t0) / 0.62 * 14))
            self.win.set_array(premul(Image.alpha_composite(self.base, self.rings[k])))
        else:
            self.ripple_t0 = -1.0
            self.win.set_array(self.base_pm)
        wave = 0.5 + 0.5 * math.sin(now * 2 * math.pi / 3.6)
        self.win.show()
        self.win.flush(alpha=int(150 + 85 * wave), x=x, y=y)


# ---------------------------------------------------------------- HUD
DONE_LABEL = {
    "done": ("Done", "ok"), "failed": ("Couldn't finish", "bad"), "error": ("Error", "bad"),
    "stopped": ("Stopped", "warn"), "interrupted": ("Paused", "warn"), "max_steps": ("Step limit", "warn"),
}
SOURCE_LABEL = {"voice": "via Voice", "hermes": "via Hermes"}
MAX_ROWS = 8        # details panel mein itne aakhri steps
CARD_R = 20         # card ke kone (design units)


def mmss(ms: float) -> str:
    s = max(0, int(ms // 1000))
    return f"{s // 60}:{s % 60:02d}"


def wrap_lines(text: str, fnt, max_w: float, max_lines: int) -> List[str]:
    """Lafzon par torna, zyada se zyada `max_lines`; aakhri line par '…'."""
    text = " ".join((text or "").split())
    if not text:
        return [""]
    words = text.split(" ")
    lines: List[str] = []
    i = 0
    while i < len(words) and len(lines) < max_lines:
        line = ""
        while i < len(words) and fnt.getlength((line + " " + words[i]).strip()) <= max_w:
            line = (line + " " + words[i]).strip()
            i += 1
        if not line:  # ek lafz hi itna lamba
            line = ellipsize(words[i], fnt, max_w)
            i += 1
        lines.append(line)
    if i < len(words):
        lines[-1] = ellipsize(lines[-1] + " " + " ".join(words[i:]), fnt, max_w)
    return lines


def spaced_text(d: ImageDraw.ImageDraw, xy, text: str, fnt, fill, sp: float) -> float:
    """Letter-spaced chhota label (PIL mein tracking nahi hota)."""
    x, y = xy
    for ch in text:
        d.text((x, y), ch, font=fnt, fill=fill)
        x += fnt.getlength(ch) + sp
    return x


def alpha_scaled(img: Image.Image, k: float) -> Image.Image:
    out = img.copy()
    out.putalpha(Image.fromarray((np.asarray(out.split()[3], np.float32) * k).astype(np.uint8)))
    return out


def monitor_icon(px: int, color: Tuple[int, int, int], ss: int = 4) -> Tuple[Image.Image, Tuple[int, int, int, int]]:
    """
    Computer ka icon: accent rang ki lakeer wala monitor, andar gehri screen,
    neeche stand. Lautata hai (tasveer, screen ka andar wala rect x0,y0,x1,y1).
    """
    u = px / 24 * ss
    im = Image.new("RGBA", (px * ss, px * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    stroke = max(1, round(1.75 * u))
    d.rounded_rectangle([(1.5 * u, 2.5 * u), (22.5 * u, 16.5 * u)], radius=2.8 * u, fill=(6, 12, 24, 240), outline=color + (255,), width=stroke)
    d.rectangle([(10.4 * u, 16.5 * u), (13.6 * u, 19.3 * u)], fill=color + (255,))
    d.rounded_rectangle([(6.5 * u, 19.3 * u), (17.5 * u, 21.3 * u)], radius=1.0 * u, fill=color + (255,))
    out = im.resize((px, px), Image.LANCZOS)
    inner = (int((1.5 * u + stroke) / ss) + 1, int((2.5 * u + stroke) / ss) + 1,
             int((22.5 * u - stroke) / ss) - 1, int((16.5 * u - stroke) / ss) - 1)
    return out, inner


class Hud:
    def __init__(self, sw: int, S: float, emit, ox: int = 0, oy: int = 0):
        # (ox, oy) = main screen ka upar-baayan kona: HUD usi screen ke upar beech mein.
        self.S, self.sw, self.emit = S, sw, emit
        self.ox, self.oy = ox, oy
        self.W = int(500 * S)
        self.WW = int(self.W + 80 * S)
        self.WH = int(660 * S)          # bitmap ki zyada se zyada unchai; flush utna hi jitna content
        self.px, self.py = int(40 * S), int(16 * S)
        # click_through: HUD mouse ko bilkul nahi chhoota — dekho file ka header.
        self.win = LayeredWindow(self.WW, self.WH, ox + (sw - self.WW) // 2, oy, click_through=True)
        self.state: Dict[str, Any] = {"phase": "idle"}
        self.expanded = False
        self._away_t0 = -1.0            # cursor card se kab hata (details band karne ki mohlat)
        self.static: Optional[Image.Image] = None
        self.layout: Dict[str, Any] = {}
        self.dirty = True
        self.show_t0 = -1.0
        self.leave_t0 = -1.0
        self.hint_t0 = -1.0
        self.esc_stop = False           # Esc ka hook laga hai? ishara wohi bataye jo sach mein chalta hai
        self.tone = "live"
        self.lut = make_lut(PALETTES["live"])
        self.H = int(84 * S)
        self.content_h = self.H
        self.icon_d = int(34 * S)
        self.icon_pad = int(26 * S)     # glow ke liye itni jagah ke blur kinare tak pohnchne se pehle bujh jaye
        gd = self.icon_d + 2 * self.icon_pad
        gm = Image.new("L", (gd, gd), 0)
        cd = self.icon_d + int(6 * S)
        gm.paste(circle_mask(cd), ((gd - cd) // 2, (gd - cd) // 2))
        self.glow_mask = gm
        self._icons: Dict[Tuple[int, int, int], Tuple[Image.Image, Tuple[int, int, int, int]]] = {}

    # ── pointer ───────────────────────────────────────────────────────────
    # Window click-through hai, is liye mouse ke paigham yahan aate hi nahi.
    # OverlayApp har frame asli cursor ki jagah deta hai (GetCursorPos): cursor
    # card par aa jaye to details khul jate hain, hat jaye to thori mohlat ke
    # baad band. Click ki zaroorat nahi — aur click ho bhi to card ke aar-paar,
    # us cheez par jo agent ne dekhi thi.
    HOVER_GRACE_S = 0.6

    @staticmethod
    def _in(rect, x, y) -> bool:
        return bool(rect) and rect[0] <= x < rect[0] + rect[2] and rect[1] <= y < rect[1] + rect[3]

    def set_pointer(self, x: int, y: int, now: float) -> None:
        if self.state.get("phase", "idle") == "idle" or self.static is None:
            return
        lx, ly = x - self.win.x, y - self.win.y
        over = self._in(self.layout.get("pill_local"), lx, ly) or (
            self.expanded and self._in(self.layout.get("panel_local"), lx, ly))
        if over:
            self._away_t0 = -1.0
            self.set_expanded(True)
        elif self.expanded:
            if self._away_t0 < 0:
                self._away_t0 = now
            elif now - self._away_t0 > self.HOVER_GRACE_S:
                self._away_t0 = -1.0
                self.set_expanded(False)

    # ── state ─────────────────────────────────────────────────────────────
    def set_expanded(self, value: bool) -> None:
        value = bool(value)
        if value != self.expanded:
            self.expanded = value
            self.dirty = True

    def set_esc_stop(self, value: bool) -> None:
        value = bool(value)
        if value != self.esc_stop:
            self.esc_stop = value
            self.dirty = True

    def set_state(self, s: Dict[str, Any], now: float) -> None:
        prev = self.state.get("phase")
        self.state = s
        ph = s.get("phase", "idle")
        if ph != "idle" and (prev == "idle" or self.show_t0 < 0):
            self.show_t0 = now
            self.leave_t0 = -1.0
            self.hint_t0 = now
            self._away_t0 = -1.0
        if s.get("leaving") and self.leave_t0 < 0:
            self.leave_t0 = now
        self.dirty = True

    def hide(self) -> None:
        self.state = {"phase": "idle"}
        self.show_t0 = self.leave_t0 = self._away_t0 = -1.0
        self.expanded = False
        self.win.hide()

    # ── drawing helpers ───────────────────────────────────────────────────
    def _card(self, img: Image.Image, x: int, y: int, w: int, h: int, r: float, top, bot, shadow: int = 135) -> Image.Image:
        """Sheesha jaisa gehra card: saaya, upar se neeche gradient, 1px kinara, upar halki lakeer."""
        S = self.S
        pm = rr_mask(w, h, r)
        sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
        sh_m = Image.new("L", img.size, 0)
        sh_m.paste(pm, (x, y + int(10 * S)))
        sh_m = sh_m.filter(ImageFilter.GaussianBlur(16 * S))
        sh.paste((0, 0, 0, shadow), (0, 0), sh_m)
        img = Image.alpha_composite(img, sh)
        grad = np.zeros((h, w, 4), np.float32)
        t = np.linspace(0, 1, h, dtype=np.float32)[:, None]
        grad[:] = np.array(top, np.float32) + (np.array(bot, np.float32) - np.array(top, np.float32)) * t[..., None]
        card = Image.fromarray(grad.astype(np.uint8), "RGBA")
        card.putalpha(Image.fromarray((np.asarray(pm, np.float32) * (np.asarray(card.split()[3], np.float32) / 255)).astype(np.uint8)))
        img.paste(card, (x, y), card)
        inner = rr_mask(w - 2, h - 2, r - 1)
        border_m = pm.copy()
        border_m.paste(Image.new("L", inner.size, 0), (1, 1), inner)
        img.paste(Image.new("RGBA", (w, h), (255, 255, 255, 30)), (x, y), border_m)
        hl_m = Image.new("L", (w, h), 0)
        hl_m.paste(pm.crop((0, 1, w, 2)), (0, 1))
        img.paste(Image.new("RGBA", (w, h), (255, 255, 255, 24)), (x, y), hl_m)
        return img

    def _icon(self, accent: Tuple[int, int, int]) -> Tuple[Image.Image, Tuple[int, int, int, int]]:
        if accent not in self._icons:
            self._icons[accent] = monitor_icon(self.icon_d, accent)
        return self._icons[accent]

    # ── render ────────────────────────────────────────────────────────────
    def _render_static(self) -> None:
        S = self.S
        s = self.state
        ph = s.get("phase", "idle")
        done = ph == "done"
        label, tone = ("", "live")
        if done:
            label, tone = DONE_LABEL.get(s.get("status") or "", (s.get("status") or "Finished", "warn"))
        elif ph == "starting":
            label = "Starting"
        elif ph == "stopping":
            label = "Stopping"
        else:
            label = "Working"
        self.tone = tone
        self.lut = make_lut(PALETTES[tone])
        accent = hexrgb(ACCENT[tone])

        f_title, f_chip, f_small, f_body = font("sb", 13 * S), font("sb", 11 * S), font("reg", 11 * S), font("reg", 13 * S)
        f_lab, f_row, f_sub, f_num = font("sb", 9.5 * S), font("reg", 12.5 * S), font("reg", 10.5 * S), font("sb", 10.5 * S)
        W = self.W
        chev_d = int(24 * S)
        x0 = int(64 * S)
        body_right = W - int(16 * S)
        body_w = body_right - x0

        if done:
            text = s.get("summary") or s.get("task") or ""
            lines = wrap_lines(text, f_body, body_w, 2)
        elif ph == "starting":
            # Thandi machine par agent ka load minute le sakta hai. Bina ginti
            # ke ye jumla atka hua lagta hai — seconds isay zinda dikhate hain.
            secs = int(s.get("loadingFor") or 0)
            lines = ["Waking up the agent…" if secs < 5 else f"Waking up the agent… {secs}s"]
        elif ph == "stopping":
            lines = ["Releasing the mouse…"]
        else:
            lines = [ellipsize(s.get("thought") or s.get("task") or "Looking at the screen…", f_body, body_w)]
        two = len(lines) > 1
        H = int((98 if two else 84) * S)
        self.H = H
        px, py = self.px, self.py
        white = (255, 255, 255)
        muted = (255, 255, 255, 150)

        # ── details panel ka naap (pehle, taake window ki unchai pata ho) ──
        gap = int(8 * S)
        pad = int(16 * S)
        panel_h = 0
        hist: List[Dict[str, Any]] = list(s.get("history") or [])
        rows = hist[-MAX_ROWS:]
        task_lines: List[str] = []
        row_h = int(36 * S)
        lab_h = int(16 * S)
        line_h = int(17 * S)
        if self.expanded:
            task_lines = wrap_lines(s.get("task") or "", f_row, W - 2 * pad, 3)
            panel_h = pad + lab_h + len(task_lines) * line_h + int(12 * S) + 1 + int(12 * S) + lab_h + int(6 * S)
            panel_h += len(rows) * row_h if rows else int(22 * S)
            panel_h += pad
        content_h = py + H + (gap + panel_h if self.expanded else 0)
        hint_h = int(24 * S)
        total_h = min(self.WH, content_h + int(8 * S) + hint_h + int(20 * S))
        img = Image.new("RGBA", (self.WW, total_h), (0, 0, 0, 0))

        # ── main card ──
        img = self._card(img, px, py, W, H, CARD_R * S, (40, 40, 46, 240), (20, 20, 24, 245))
        d = ImageDraw.Draw(img)

        # row 1: title + chip
        y1 = py + int(12 * S)
        d.text((px + x0, y1), "Jarvis Agent", font=f_title, fill=white + (240,))
        tw = f_title.getlength("Jarvis Agent")
        cx = px + x0 + int(tw + 8 * S)
        chip_h = int(18 * S)
        chip_w = int(f_chip.getlength(label) + 24 * S)
        chip_bg = (accent + (46,)) if done else (accent + (30,))
        chip_m = rr_mask(chip_w, chip_h, chip_h / 2)
        img.paste(Image.new("RGBA", (chip_w, chip_h), chip_bg), (cx, y1 - int(1 * S)), chip_m)
        d.text((cx + int(16 * S), y1 - int(1 * S) + (chip_h - f_chip.size) / 2 - 1 * S), label, font=f_chip,
               fill=(accent + (255,)) if done else (255, 255, 255, 205))
        self.layout["dot"] = (cx + int(7 * S), y1 - int(1 * S) + chip_h // 2)

        # chevron (details) — row 1 ke daayein
        # Sirf ishara (details khule hain ya nahi) — button nahi; hover se khulta hai.
        chx, chy = px + body_right - chev_d, y1 - int(4 * S)
        cbg, cfg = ((255, 255, 255, 30), (255, 255, 255, 230)) if self.expanded else ((255, 255, 255, 14), (255, 255, 255, 165))
        img.paste(Image.new("RGBA", (chev_d, chev_d), cbg), (chx, chy), circle_mask(chev_d))
        d = ImageDraw.Draw(img)
        ccx, ccy = chx + chev_d / 2, chy + chev_d / 2
        a = 3.6 * S
        dy = -1.6 * S if self.expanded else 1.6 * S
        d.line([(ccx - a, ccy - dy), (ccx, ccy + dy), (ccx + a, ccy - dy)], fill=cfg, width=max(1, int(1.7 * S)), joint="curve")
        self.layout["chev_local"] = (chx, chy, chev_d, chev_d)

        src = SOURCE_LABEL.get(s.get("source") or "", "")
        if src:
            d.text((chx - int(8 * S) - f_small.getlength(src), y1 + int(1 * S)), src, font=f_small, fill=muted)

        # thought / summary
        yt = py + int(31 * S)
        for i, ln in enumerate(lines):
            d.text((px + x0, yt + i * line_h), ln, font=f_body, fill=white + (235,))

        # meta + bar
        if ph == "starting":
            meta = f"Up to {s.get('maxSteps')} steps" if s.get("maxSteps") else ""
        elif done:
            n = s.get("steps") if s.get("steps") is not None else (s.get("step") or 0)
            meta = f"{n} step{'' if n == 1 else 's'}"
        else:
            meta = f"Step {s.get('step') or 0} of {s.get('maxSteps')}" if s.get("maxSteps") else f"Step {s.get('step') or 0}"
        self.layout["meta_base"] = meta
        ym = py + H - int(20 * S)
        self.layout["meta_pos"] = (px + body_right, ym, f_small)
        bar_right = px + body_right - int(f_small.getlength(meta + " · 00:00") + 10 * S)
        self.layout["bar"] = (px + x0, ym + int(4 * S), max(int(40 * S), bar_right - (px + x0)), max(2, int(3 * S)))
        bx, by, bw, bh = self.layout["bar"]
        img.paste(Image.new("RGBA", (bw, bh), (255, 255, 255, 26)), (bx, by), rr_mask(bw, bh, bh / 2))

        self.layout["pill_local"] = (px, py, W, H)
        self.layout["icon"] = (px + int(15 * S), py + (H - self.icon_d) // 2)

        # ring (1px rounded outline) angle map + mask
        pm = rr_mask(W, H, CARD_R * S)
        inner = rr_mask(W - 2, H - 2, CARD_R * S - 1)
        ring_m = pm.copy()
        ring_m.paste(Image.new("L", inner.size, 0), (1, 1), inner)
        self.layout["ring_mask"] = ring_m
        self.layout["ring_amap"] = angle_map(W, H, W / 2, H / 2)

        # ── details panel ──
        self.layout["panel_local"] = None
        self.layout["live_dot"] = None
        if self.expanded:
            ptop = py + H + gap
            img = self._card(img, px, ptop, W, panel_h, CARD_R * S, (30, 30, 35, 242), (17, 17, 21, 246), shadow=110)
            d = ImageDraw.Draw(img)
            lab_col = accent + (215,)
            y = ptop + pad
            spaced_text(d, (px + pad, y + int(1 * S)), "TASK", f_lab, lab_col, 1.4 * S)
            y += lab_h
            for ln in task_lines:
                d.text((px + pad, y), ln, font=f_row, fill=white + (225,))
                y += line_h
            y += int(12 * S)
            d.line([(px + pad, y), (px + W - pad, y)], fill=(255, 255, 255, 22), width=1)
            y += 1 + int(12 * S)
            spaced_text(d, (px + pad, y + int(1 * S)), "ACTIVITY", f_lab, lab_col, 1.4 * S)
            count = f"{len(hist)} step{'' if len(hist) == 1 else 's'}" if hist else ""
            if count:
                d.text((px + W - pad - f_small.getlength(count), y), count, font=f_small, fill=muted)
            y += lab_h + int(6 * S)
            if not rows:
                d.text((px + pad, y + int(2 * S)), "Waiting for the first step…", font=f_row, fill=muted)
            else:
                num_w = int(22 * S)
                dot_x = px + pad + num_w + int(9 * S)
                text_x = dot_x + int(16 * S)
                # timeline ki lakeer — pehle dot se aakhri tak
                if len(rows) > 1:
                    d.line([(dot_x, y + int(10 * S)), (dot_x, y + (len(rows) - 1) * row_h + int(10 * S))], fill=(255, 255, 255, 30), width=max(1, int(1 * S)))
                for i, r in enumerate(rows):
                    last = i == len(rows) - 1
                    ry = y + i * row_h
                    num = str(r.get("step") or "")
                    d.text((px + pad + num_w - f_num.getlength(num), ry + int(1 * S)), num, font=f_num, fill=(255, 255, 255, 120 if not last else 200))
                    rr = 2.6 * S
                    if last and not done:
                        self.layout["live_dot"] = (dot_x, ry + int(10 * S))
                    else:
                        col = accent + (255,) if last else (255, 255, 255, 95)
                        d.ellipse([(dot_x - rr, ry + 10 * S - rr), (dot_x + rr, ry + 10 * S + rr)], fill=col)
                    tstr = mmss(r.get("at") or 0)
                    tw_ = f_sub.getlength(tstr)
                    d.text((px + W - pad - tw_, ry + int(19 * S)), tstr, font=f_sub, fill=(255, 255, 255, 110))
                    tmax = px + W - pad - text_x
                    th = ellipsize(r.get("thought") or "—", f_row, tmax)
                    d.text((text_x, ry), th, font=f_row, fill=white + (235 if last else 170,))
                    act = " ".join((r.get("action") or "").split())
                    res = None if act else overlay_marks.result_line(r)
                    if act:
                        d.text((text_x, ry + int(19 * S)), ellipsize(act, f_sub, tmax - tw_ - int(10 * S)), font=f_sub, fill=(accent + (200,)) if last else (255, 255, 255, 105))
                    elif res is not None:
                        # The step's result as the engine reported it (target / acted / check): never guessed.
                        rtext, rtone = res
                        d.text((text_x, ry + int(19 * S)), ellipsize(rtext, f_sub, tmax - tw_ - int(10 * S)), font=f_sub, fill=hexrgb(ACCENT[rtone]) + (220 if last else 160,))
            self.layout["panel_local"] = (px, ptop, W, panel_h)

        # hint (alag layer)
        hint = Image.new("RGBA", (self.WW, hint_h), (0, 0, 0, 0))
        hd = ImageDraw.Draw(hint)
        stop_keys = [("Esc", "kbd")] if self.esc_stop else [("Ctrl", "kbd"), ("Alt", "kbd"), ("Esc", "kbd")]
        parts = [("Move your mouse to pause", None), ("·", None), *stop_keys, ("to stop", None)]
        f_h, f_k = font("reg", 11 * S), font("sb", 10 * S)
        total = 0
        widths = []
        for txt, kind in parts:
            w_ = f_k.getlength(txt) + 10 * S if kind else f_h.getlength(txt)
            widths.append(w_)
            total += w_ + 5 * S
        hx = (self.WW - total) / 2
        for (txt, kind), w_ in zip(parts, widths):
            if kind:
                km = rr_mask(int(w_), int(17 * S), 5 * S)
                hint.paste(Image.new("RGBA", km.size, (255, 255, 255, 34)), (int(hx), int(3 * S)), km)
                hd.text((hx + 5 * S, 3 * S + (17 * S - f_k.size) / 2 - 1 * S), txt, font=f_k, fill=(255, 255, 255, 220))
            else:
                hd.text((hx, 5 * S), txt, font=f_h, fill=(255, 255, 255, 165))
            hx += w_ + 5 * S
        self.layout["hint"] = hint
        self.content_h = content_h
        self.static = img
        self.dirty = False
        # Window aaram ki halat mein y=0 par hoti hai (enter animation ke baad).
        wx, wy = self.ox + (self.sw - self.WW) // 2, self.oy
        pl = self.layout["panel_local"]
        self.emit("layout", pill=[wx + px, wy + py, W, H],
                  panel=[wx + pl[0], wy + pl[1], pl[2], pl[3]] if pl else None)

    def frame(self, now: float) -> Optional[Image.Image]:
        ph = self.state.get("phase", "idle")
        if ph == "idle":
            self.win.hide()
            return None
        if self.dirty or self.static is None:
            self._render_static()
        S = self.S
        img = self.static.copy()
        s = self.state
        done = ph == "done"
        live = not done
        phase = int((now / (9.0 if live else 30.0)) * 256) & 255
        breath = 0.5 + 0.5 * math.sin(now * 2 * math.pi / 2.6)
        acc = hexrgb(ACCENT[self.tone])

        # ring — card ke kinare par ghoomti neeli roshni
        rm, ram = self.layout["ring_mask"], self.layout["ring_amap"]
        ring = colorize(ram, self.lut, phase)
        ring.putalpha(Image.fromarray((np.asarray(rm, np.float32) * (0.62 if done else 0.45)).astype(np.uint8)))
        img.alpha_composite(ring, (self.px, self.py))

        # computer icon + glow + scan line
        ix, iy = self.layout["icon"]
        icon, inner = self._icon(acc)
        gd = self.icon_d + 2 * self.icon_pad
        glow = Image.new("RGBA", (gd, gd), acc + (255,))
        glow.putalpha(Image.fromarray((np.asarray(self.glow_mask, np.float32) * (0.62 * (0.6 + 0.4 * breath) if live else 0.42)).astype(np.uint8)))
        glow = glow.filter(ImageFilter.GaussianBlur(9 * S))
        img.alpha_composite(glow, (ix - self.icon_pad, iy - self.icon_pad))
        img.alpha_composite(icon, (ix, iy))
        d = ImageDraw.Draw(img)
        x0_, y0_, x1_, y1_ = inner
        if live:
            # scan line: screen ke andar upar se neeche, peeche halki dum
            t = (now % 1.7) / 1.7
            yy = y0_ + (y1_ - y0_) * t
            for k in range(4):
                a = int(210 * (1 - k / 4) ** 1.6)
                d.line([(ix + x0_ + 1, iy + yy - k * S), (ix + x1_ - 1, iy + yy - k * S)], fill=acc + (a,), width=max(1, int(1 * S)))
            d.line([(ix + x0_ + 1, iy + yy), (ix + x1_ - 1, iy + yy)], fill=(255, 255, 255, 200), width=max(1, int(1 * S)))
        else:
            cx, cy = ix + (x0_ + x1_) / 2, iy + (y0_ + y1_) / 2
            u = (x1_ - x0_) / 20
            wdt = max(2, int(2.2 * S))
            if self.tone == "ok":
                d.line([(cx - 4.5 * u, cy + 0.2 * u), (cx - 1.5 * u, cy + 3 * u), (cx + 5 * u, cy - 3.5 * u)], fill=acc + (255,), width=wdt, joint="curve")
            elif self.tone == "bad":
                d.line([(cx - 3.5 * u, cy - 3.5 * u), (cx + 3.5 * u, cy + 3.5 * u)], fill=acc + (255,), width=wdt)
                d.line([(cx + 3.5 * u, cy - 3.5 * u), (cx - 3.5 * u, cy + 3.5 * u)], fill=acc + (255,), width=wdt)
            else:
                d.rounded_rectangle([(cx - 4 * u, cy - 4 * u), (cx - 1.2 * u, cy + 4 * u)], radius=0.8 * u, fill=acc + (255,))
                d.rounded_rectangle([(cx + 1.2 * u, cy - 4 * u), (cx + 4 * u, cy + 4 * u)], radius=0.8 * u, fill=acc + (255,))

        # chip dot
        dx, dy = self.layout["dot"]
        r = 3 * S * (1 if done else (0.75 + 0.25 * breath))
        if live:
            gl = Image.new("RGBA", (int(20 * S), int(20 * S)), (0, 0, 0, 0))
            ImageDraw.Draw(gl).ellipse([(4 * S, 4 * S), (16 * S, 16 * S)], fill=acc + (int(140 * (0.45 + 0.55 * breath)),))
            gl = gl.filter(ImageFilter.GaussianBlur(3 * S))
            img.alpha_composite(gl, (int(dx - 10 * S), int(dy - 10 * S)))
            d = ImageDraw.Draw(img)
        d.ellipse([(dx - r, dy - r), (dx + r, dy + r)], fill=acc + (int(255 * (1 if done else (0.55 + 0.45 * breath))),))

        # details panel ka "abhi" wala dot (saans leta)
        ld = self.layout.get("live_dot")
        if ld:
            lx, ly = ld
            gl = Image.new("RGBA", (int(22 * S), int(22 * S)), (0, 0, 0, 0))
            ImageDraw.Draw(gl).ellipse([(5 * S, 5 * S), (17 * S, 17 * S)], fill=acc + (int(150 * (0.4 + 0.6 * breath)),))
            gl = gl.filter(ImageFilter.GaussianBlur(3 * S))
            img.alpha_composite(gl, (int(lx - 11 * S), int(ly - 11 * S)))
            d = ImageDraw.Draw(img)
            rr = 2.8 * S
            d.ellipse([(lx - rr, ly - rr), (lx + rr, ly + rr)], fill=acc + (255,))

        # bar
        bx, by, bw, bh = self.layout["bar"]
        if done:
            img.paste(Image.new("RGBA", (bw, bh), acc + (255,)), (bx, by), rr_mask(bw, bh, bh / 2))
        elif ph == "running" and s.get("step") and s.get("maxSteps"):
            fw = max(int(6 * S), int(bw * min(1.0, s["step"] / s["maxSteps"])))
            grad = np.zeros((bh, fw, 4), np.uint8)
            idx = (np.linspace(0, 96, fw)).astype(np.uint8)
            grad[..., :3] = self.lut[idx].astype(np.uint8)[None, :, :]
            grad[..., 3] = 255
            img.paste(Image.fromarray(grad, "RGBA"), (bx, by), rr_mask(fw, bh, bh / 2))
        else:
            segw = int(bw * 0.38)
            t = (now % 1.4) / 1.4
            sx = int(bx - segw + (bw + 2 * segw) * t)
            m = rr_mask(segw, bh, bh / 2)
            cl = Image.new("L", (bw, bh), 0)
            cl.paste(m, (sx - bx, 0))
            img.paste(Image.new("RGBA", (bw, bh), acc + (230,)), (bx, by), cl)

        # meta text with elapsed
        mx, my, f_small = self.layout["meta_pos"]
        base = self.layout["meta_base"]
        end = s.get("finishedAt") or (time.time() * 1000)
        # 'starting' mein bhi ghari chale — sust machine par agent ka load minute
        # le sakta hai, aur ruki hui ghari "atak gaya" lagti hai.
        el = mmss(end - s["startedAt"]) if s.get("startedAt") else ""
        meta = " · ".join([p for p in (base, el) if p])
        d.text((mx - f_small.getlength(meta), my), meta, font=f_small, fill=(255, 255, 255, 150))

        # hint — ab yehi rokne ka akela ishara hai (koi Stop button nahi), is
        # liye task ke dauran poora waqt dikhta hai; sirf aate waqt fade-in.
        if self.hint_t0 >= 0 and live:
            a = ease_out((now - self.hint_t0) / 0.5)
            hint = self.layout["hint"] if a >= 1 else alpha_scaled(self.layout["hint"], a)
            img.alpha_composite(hint, (0, self.content_h + int(8 * S)))

        # enter / leave
        k = ease_out((now - self.show_t0) / 0.48) if self.show_t0 >= 0 else 1.0
        alpha = ease_out((now - self.show_t0) / 0.32) if self.show_t0 >= 0 else 1.0
        if self.leave_t0 >= 0:
            kl = ease_out((now - self.leave_t0) / 0.35)
            k, alpha = 1 - kl, 1 - kl
        yoff = int(-28 * S * (1 - k))
        self.win.set_array(premul(img))
        self.win.show()
        self.win.flush(alpha=int(255 * alpha), x=self.ox + (self.sw - self.WW) // 2, y=self.oy + yoff, h=img.height)
        return img


# ---------------------------------------------------------------- Pointer ("show me how")
POINTER_MAX_STEPS = 8
POINTER_LABEL_CHARS = 160


def clean_pointer(raw: Any) -> Optional[Dict[str, Any]]:
    """Electron ka bheja pointer -> {"steps":[{x,y,label}], "index":i}, ya None. Ghalat cheez kabhi crash na kare."""
    if not isinstance(raw, dict):
        return None
    steps = []
    items = raw.get("steps")
    for item in (items if isinstance(items, list) else [])[:POINTER_MAX_STEPS]:
        try:
            x, y = int(item["x"]), int(item["y"])
        except (KeyError, TypeError, ValueError):
            continue
        if abs(x) > 100000 or abs(y) > 100000:
            continue
        label = " ".join(str(item.get("label") or "").split())[:POINTER_LABEL_CHARS]
        steps.append({"x": x, "y": y, "label": label})
    if not steps:
        return None
    try:
        index = int(raw.get("index") or 0)
    except (TypeError, ValueError):
        index = 0
    return {"steps": steps, "index": max(0, min(index, len(steps) - 1))}


def place_card(px: int, py: int, screen: Tuple[int, int, int, int], cw: int, ch: int, off: int, margin: int) -> Tuple[int, int, int, int]:
    """Card kahan: ring ke ek kone ki taraf (pehle neeche-daayen), poora screen ke andar.

    `screen` = (left, top, width, height). Lautata hai (x, y, dx, dy): card ka
    upar-baayan kona aur ring se card ki simt (+1 / -1); teer usi simt se aata hai.
    """
    left, top, width, height = screen
    right, bottom = left + width, top + height
    for dx, dy in ((1, 1), (-1, 1), (1, -1), (-1, -1)):
        x = px + off if dx > 0 else px - off - cw
        y = py + off if dy > 0 else py - off - ch
        if left + margin <= x and x + cw <= right - margin and top + margin <= y and y + ch <= bottom - margin:
            return x, y, dx, dy
    # Kahin poora na aaye (bohat chhoti screen): neeche-daayen, screen ke andar dhakel kar.
    x = min(max(px + off, left + margin), right - margin - cw)
    y = min(max(py + off, top + margin), bottom - margin - ch)
    return x, y, 1, 1


class Pointer:
    """Ring + teer (click-through) aur Next / Done wala card, us screen par jahan wo jagah hai."""

    CARD_W = 300
    RING = 26          # ring ka radius (design units)
    MARK = 210         # ring wali window ka naap (teer bhi isi mein)

    def __init__(self, emit) -> None:
        self.emit = emit
        self.data: Optional[Dict[str, Any]] = None
        self.marker: Optional["LayeredWindow"] = None
        self.card: Optional["LayeredWindow"] = None
        self.buttons: Dict[str, Tuple[int, int, int, int]] = {}
        self.t0 = 0.0

    # ── state ─────────────────────────────────────────────────────────────
    def set(self, raw: Any, screens: List["desktop_layout.Screen"], now: float) -> None:
        self._close()
        self.data = clean_pointer(raw)
        if self.data is None:
            return
        step = self.data["steps"][self.data["index"]]
        x, y = step["x"], step["y"]
        here = desktop_layout.screen_at(screens, x, y) if screens else None
        if here is None:
            # Wo jagah ab kisi screen par nahi (screen hat gayi): dikhane ko kuch nahi.
            self.data = None
            self.emit("pointer", action="gone")
            return
        S = here.scale or 1.0
        card, buttons = self._render_card(step["label"], self.data["index"], len(self.data["steps"]), S)
        cx, cy, dx, dy = place_card(x, y, (here.left, here.top, here.width, here.height), card.width, card.height, int(46 * S), int(10 * S))
        mark = self._render_marker(S, dx, dy)
        m = mark.width
        self.marker = LayeredWindow(m, m, x - m // 2, y - m // 2, click_through=True)
        self.card = LayeredWindow(card.width, card.height, cx, cy, click_through=False, handler=self._on_card)
        self.buttons = buttons
        self.t0 = now
        self.marker.set_array(premul(mark))
        self.card.set_array(premul(card))
        self.card.show()
        self.card.flush(alpha=255)
        self.marker.show()
        self.marker.flush(alpha=255)

    def _close(self) -> None:
        for win in (self.marker, self.card):
            if win is not None:
                win.destroy()
        self.marker = self.card = None
        self.buttons = {}

    def destroy(self) -> None:
        self._close()
        self.data = None

    # ── input (card ke button) ────────────────────────────────────────────
    def hit(self, x: int, y: int) -> Optional[str]:
        for name, (l, t, r, b) in self.buttons.items():
            if l <= x < r and t <= y < b:
                return name
        return None

    def _on_card(self, msg: int, wp: int, lp: int):
        if msg == WM_MOUSEACTIVATE:
            return MA_NOACTIVATE  # card par click se user ki apni app ka focus na hate
        if msg == WM_SETCURSOR:
            user32.SetCursor(user32.LoadCursorW(None, ctypes.cast(IDC_HAND, wintypes.LPCWSTR)))
            return 1
        if msg == WM_LBUTTONUP:
            x, y = ctypes.c_short(lp & 0xFFFF).value, ctypes.c_short((lp >> 16) & 0xFFFF).value
            which = self.hit(x, y)
            if which:
                self.emit("pointer", action=which)
            return 0
        return None

    # ── har frame: ring ki saans ──────────────────────────────────────────
    def frame(self, now: float) -> None:
        if self.marker is None:
            return
        wave = 0.5 + 0.5 * math.sin((now - self.t0) * 2 * math.pi / 1.4)
        self.marker.flush(alpha=int(150 + 105 * wave))

    # ── drawing ───────────────────────────────────────────────────────────
    def _render_marker(self, S: float, dx: int, dy: int) -> Image.Image:
        """Ring, beech mein nuqta, aur card ki taraf se aata hua teer."""
        ss = 3
        m = int(self.MARK * S)
        big = Image.new("RGBA", (m * ss, m * ss), (0, 0, 0, 0))
        d = ImageDraw.Draw(big)
        c = m * ss / 2
        accent = hexrgb(ACCENT["live"])
        r = self.RING * S * ss
        glow = 6 * S * ss
        d.ellipse([(c - r - glow, c - r - glow), (c + r + glow, c + r + glow)], outline=accent + (90,), width=int(10 * S * ss))
        d.ellipse([(c - r, c - r), (c + r, c + r)], outline=(255, 255, 255, 255), width=int(3.2 * S * ss))
        inner = 3 * S * ss
        d.ellipse([(c - r + inner, c - r + inner), (c + r - inner, c + r - inner)], outline=accent + (255,), width=int(2.6 * S * ss))
        dot = 4.5 * S * ss
        d.ellipse([(c - dot, c - dot), (c + dot, c + dot)], fill=accent + (255,))
        # Teer: card ki simt se aa kar ring ke kinare par.
        ux, uy = dx / math.sqrt(2), dy / math.sqrt(2)
        tip = (c + ux * (r + 7 * S * ss), c + uy * (r + 7 * S * ss))
        tail = (c + ux * (m * ss / 2 - 6 * S * ss), c + uy * (m * ss / 2 - 6 * S * ss))
        d.line([tail, tip], fill=(255, 255, 255, 255), width=int(5 * S * ss))
        d.line([tail, tip], fill=accent + (255,), width=int(3 * S * ss))
        head = 13 * S * ss
        nx, ny = -uy, ux
        base = (tip[0] + ux * head, tip[1] + uy * head)
        d.polygon([tip, (base[0] + nx * head * 0.6, base[1] + ny * head * 0.6), (base[0] - nx * head * 0.6, base[1] - ny * head * 0.6)],
                  fill=accent + (255,), outline=(255, 255, 255, 255))
        return big.resize((m, m), Image.LANCZOS)

    def _render_card(self, label: str, index: int, total: int, S: float) -> Tuple[Image.Image, Dict[str, Tuple[int, int, int, int]]]:
        """Card: "SHOW ME HOW · STEP 2 OF 3", kya karna hai, "only pointing" ki line, aur Next / Done."""
        W = int(self.CARD_W * S)
        pad = int(16 * S)
        f_kick, f_label, f_note, f_btn = font("sb", 10.5 * S), font("sb", 14.5 * S), font("reg", 11 * S), font("sb", 12.5 * S)
        lines = wrap_lines(label or "Here", f_label, W - 2 * pad, 4)
        line_h = int(20 * S)
        btn_h = int(30 * S)
        H = pad + int(24 * S) + line_h * len(lines) + int(8 * S) + int(28 * S) + btn_h + pad
        img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        img.paste(Image.new("RGBA", (W, H), (10, 18, 32, 244)), (0, 0), rr_mask(W, H, 14 * S))
        accent = hexrgb(ACCENT["live"])
        border = Image.new("L", (W, H), 0)
        ImageDraw.Draw(border).rounded_rectangle([(0, 0), (W - 1, H - 1)], radius=14 * S, outline=255, width=max(1, int(1.2 * S)))
        img.paste(Image.new("RGBA", (W, H), accent + (190,)), (0, 0), border)
        d = ImageDraw.Draw(img)
        y = pad
        kicker = "SHOW ME HOW" + (f"  ·  STEP {index + 1} OF {total}" if total > 1 else "")
        spaced_text(d, (pad, y), kicker, f_kick, accent + (255,), 1.2 * S)
        y += int(24 * S)
        for line in lines:
            d.text((pad, y), line, font=f_label, fill=(240, 246, 252, 255))
            y += line_h
        y += int(8 * S)
        d.text((pad, y), "Only pointing: nothing is clicked for you.", font=f_note, fill=(160, 178, 196, 255))
        y += int(28 * S)
        buttons: Dict[str, Tuple[int, int, int, int]] = {}
        last = index >= total - 1
        names = [("done", "Done", True)] if last else [("done", "Done", False), ("next", "Next", True)]
        x_right = W - pad
        for key, text, filled in reversed(names):
            bw = int(f_btn.getlength(text) + 28 * S)
            x0 = x_right - bw
            box = (x0, y, x_right, y + btn_h)
            if filled:
                d.rounded_rectangle([(box[0], box[1]), (box[2] - 1, box[3] - 1)], radius=8 * S, fill=accent + (255,))
                color = (6, 14, 26, 255)
            else:
                d.rounded_rectangle([(box[0], box[1]), (box[2] - 1, box[3] - 1)], radius=8 * S, outline=(255, 255, 255, 90), width=max(1, int(S)))
                color = (226, 236, 246, 255)
            tw = f_btn.getlength(text)
            d.text((x0 + (bw - tw) / 2, y + (btn_h - 12.5 * S) / 2 - 2 * S), text, font=f_btn, fill=color)
            buttons[key] = box
            x_right = x0 - int(8 * S)
        return img, buttons


# ---------------------------------------------------------------- Marks (one engine action)
class Marks:
    """Target box, click ripple and refusal marker of the engine's current screen action.

    Every window is click-through and excluded from capture (LayeredWindow). Rules and times are
    in overlay_marks.py; this class only makes, moves and fades the windows."""

    RING = 13            # ripple's first radius (design units)
    RING_GROW = 3.0      # ...and how many times it grows
    REFUSED_CARD_W = 280

    def __init__(self) -> None:
        self.active = False   # this run sends the engine's own marks
        self.target: Optional[Dict[str, Any]] = None
        self.boxes: List["LayeredWindow"] = []
        self.ripple_win: Optional["LayeredWindow"] = None
        self.ripple_frames: List[Image.Image] = []
        self.ripple_t0 = -1.0
        self.ripple_id: Optional[int] = None
        self.refused_wins: List["LayeredWindow"] = []
        self.refused_t0 = -1.0
        self.refused_id: Optional[int] = None
        self.box_t0 = 0.0
        # R4 walkthrough: the step's ring round the control and its card (or the card alone).
        self.ring: Optional[Dict[str, Any]] = None
        self.ring_wins: List["LayeredWindow"] = []
        self.ring_t0 = 0.0
        # Free drawing: the brain's shapes and their labels. `draw` stays after its time is up (the same
        # id sent again is not drawn again); `draw_wins` is what is on screen now.
        self.draw: Optional[Dict[str, Any]] = None
        self.draw_wins: List["LayeredWindow"] = []
        self.draw_t0 = 0.0
        # Pointer preview (FREEFALL_AUDIT.md F15): the status line beside a preview target, and the comet's
        # flight there ({"start", "end", "t0", "scale"}; start None until the next frame gives the real cursor).
        self.status_target: Optional[Dict[str, Any]] = None
        self.status_win: Optional["LayeredWindow"] = None
        self.fly: Optional[Dict[str, Any]] = None

    @property
    def drawing(self) -> bool:
        """Is a free drawing on screen right now?"""
        return bool(self.draw_wins)

    @staticmethod
    def _screen(screens: List["desktop_layout.Screen"], x: int, y: int):
        return desktop_layout.screen_at(screens, x, y) if screens else None

    # ── state ─────────────────────────────────────────────────────────────
    def set(self, raw: Any, screens: List["desktop_layout.Screen"], now: float) -> None:
        m = overlay_marks.clean_marks(raw)
        self.active = m["active"]
        target = m["target"]
        if not overlay_marks.same_points(target, self.target):
            self._close_boxes()
            self.target = target
            self.box_t0 = now
            for x, y in overlay_marks.points_of(target):
                here = self._screen(screens, x, y)
                if here is None:
                    continue   # that place is on no screen now: nothing to point at
                left, top, side = overlay_marks.box_window(x, y, here.scale or 1.0)
                win = LayeredWindow(side, side, left, top, click_through=True)
                win.set_array(premul(self._render_box(side, here.scale or 1.0)))
                win.show()
                win.flush(alpha=255)
                self.boxes.append(win)
        self._set_preview(target, screens, now)
        ripple = m["ripple"]
        if ripple is not None and ripple["id"] != self.ripple_id:
            self.ripple_id = ripple["id"]
            here = self._screen(screens, ripple["x"], ripple["y"])
            self._close_ripple()
            if here is not None:
                S = here.scale or 1.0
                self.ripple_frames = self._render_ripple(S)
                side = self.ripple_frames[0].width
                self.ripple_win = LayeredWindow(side, side, ripple["x"] - side // 2, ripple["y"] - side // 2, click_through=True)
                self.ripple_t0 = now
        refused = m["refused"]
        if refused is not None and refused["id"] != self.refused_id:
            self.refused_id = refused["id"]
            self._close_refused()
            here = self._screen(screens, refused["x"], refused["y"])
            if here is not None:
                self._open_refused(refused, here, now)
        ring = m["ring"]
        if not overlay_marks.same_ring(ring, self.ring):
            self._close_ring()
            self.ring = ring
            if ring is not None:
                self._open_ring(ring, screens, now)
        draw = m["draw"]
        if not overlay_marks.same_draw(draw, self.draw):
            self.close_draw()
            self.draw = draw
            if draw is not None:
                self.draw_t0 = now
                self._open_draw(draw, screens)

    def _set_preview(self, target: Optional[Dict[str, Any]], screens: List["desktop_layout.Screen"], now: float) -> None:
        """Pointer preview (F15): the status line beside the target, and where the comet flies. Display only."""
        end = overlay_marks.preview_point(target)
        if not overlay_marks.same_status(target, self.status_target):
            self._close_status()
            here = self._screen(screens, end[0], end[1]) if end is not None and target and target.get("status") else None
            if here is not None:
                S = here.scale or 1.0
                card = self._render_draw_label(target["status"], "blue", S)
                x, y = overlay_marks.place_beside(end[0], end[1], (here.left, here.top, here.width, here.height),
                                                  card.width, card.height, int(34 * S), int(10 * S))
                win = LayeredWindow(card.width, card.height, x, y, click_through=True)
                win.set_array(premul(card))
                win.show()
                win.flush(alpha=255)
                self.status_win, self.status_target = win, target
        if end is None or self._screen(screens, end[0], end[1]) is None:
            self.fly = None
        elif self.fly is None or self.fly["end"] != end:
            here = self._screen(screens, end[0], end[1])
            # From where the marker is now (mid-flight to an earlier target) or, on the next frame, the real cursor.
            start = self.pointer_at(now, None) if self.fly is not None else None
            self.fly = {"start": start, "end": end, "t0": now, "scale": here.scale or 1.0}

    def pointer_at(self, now: float, cursor: Optional[Tuple[int, int]]) -> Optional[Tuple[int, int]]:
        """Where the comet is drawn: on its flight to a preview target, else the real cursor (F15)."""
        fly = self.fly
        if fly is None:
            return cursor
        if fly["start"] is None:
            if cursor is None:
                return None
            fly["start"], fly["t0"] = cursor, now
        return overlay_marks.flight_point(fly["start"], fly["end"], fly["t0"], now, fly["scale"])

    def _close_status(self) -> None:
        if self.status_win is not None:
            self.status_win.destroy()
        self.status_win = None
        self.status_target = None

    def redraw_draw(self, screens: List["desktop_layout.Screen"]) -> None:
        """The screens changed: the same drawing again where its places are now; its clock goes on."""
        if not self.draw_wins or self.draw is None:
            return
        draw = self.draw
        self.close_draw()
        self._open_draw(draw, screens)

    def _open_draw(self, draw: Dict[str, Any], screens: List["desktop_layout.Screen"]) -> None:
        """One window per shape and one per label, all click-through. A place on no screen gets nothing."""
        wins: List["LayeredWindow"] = []
        for shape in draw["shapes"]:
            mx, my = overlay_marks.draw_middle(shape)
            here = self._screen(screens, mx, my)
            if here is None:
                continue
            S = here.scale or 1.0
            screen = (here.left, here.top, here.width, here.height)
            kind = shape["kind"]
            ends = None
            img = None
            if kind == "arrow":
                ends = overlay_marks.arrow_ends(shape, screen, S)
                left, top, w, h = overlay_marks.draw_window((ends[0][0], ends[0][1], ends[1][0], ends[1][1]), S)
                img = self._render_draw_arrow(w, h, (ends[0][0] - left, ends[0][1] - top), (ends[1][0] - left, ends[1][1] - top), shape["color"], S)
            elif kind in ("circle", "box"):
                box = overlay_marks.draw_outline(shape, S)
                left, top, w, h = overlay_marks.draw_window(box, S)
                img = self._render_draw_outline(kind, w, h, shape["color"], S)
            elif kind == "underline":
                a, b = overlay_marks.underline_ends(shape, S)
                left, top, w, h = overlay_marks.draw_window((a[0], a[1], b[0], b[1]), S)
                img = self._render_draw_arrow(w, h, (a[0] - left, a[1] - top), (b[0] - left, b[1] - top), shape["color"], S, head=False)
            if img is not None:
                win = LayeredWindow(w, h, left, top, click_through=True)
                win.set_array(premul(img))
                wins.append(win)
            if shape["text"]:
                pill = self._render_draw_label(shape["text"], shape["color"], S)
                x, y = overlay_marks.label_place(shape, screen, pill.width, pill.height, S, ends)
                label = LayeredWindow(pill.width, pill.height, x, y, click_through=True)
                label.set_array(premul(pill))
                wins.append(label)
        self.draw_wins = wins
        for win in wins:
            win.show()
            win.flush(alpha=0)

    def close_draw(self) -> None:
        """The drawing's windows go (its time is up, Esc, a new drawing, none any more). `draw` is kept by the caller."""
        for win in self.draw_wins:
            win.destroy()
        self.draw_wins = []

    def redraw_ring(self, screens: List["desktop_layout.Screen"], now: float) -> None:
        """The screens changed: the same ring again where its control is now (or the card alone)."""
        ring = self.ring
        self._close_ring()
        self.ring = ring
        if ring is not None:
            self._open_ring(ring, screens, now)

    def _open_ring(self, ring: Dict[str, Any], screens: List["desktop_layout.Screen"], now: float) -> None:
        rect = ring["rect"]
        here = None
        if rect is not None:
            here = self._screen(screens, (rect[0] + rect[2]) // 2, (rect[1] + rect[3]) // 2)
        main = here or (next((s for s in screens if s.primary), screens[0]) if screens else None)
        if main is None:
            return
        S = main.scale or 1.0
        found = here is not None
        card = self._render_ring_card(ring, found, S)
        wins: List["LayeredWindow"] = []
        if found:
            left, top, w, h = overlay_marks.ring_window(rect, S)
            mark = LayeredWindow(w, h, left, top, click_through=True)
            mark.set_array(premul(self._render_ring(w, h, S)))
            wins.append(mark)
            cx, cy = overlay_marks.card_beside_rect(rect, (here.left, here.top, here.width, here.height), card.width, card.height,
                                                    int(18 * S), int(10 * S))
        else:
            cx, cy = overlay_marks.missing_place((main.left, main.top, main.width, main.height), card.width, card.height, S)
        label = LayeredWindow(card.width, card.height, cx, cy, click_through=True)
        label.set_array(premul(card))
        wins.append(label)
        self.ring_wins = wins
        self.ring_t0 = now
        for win in wins:
            win.show()
            win.flush(alpha=255)

    def _open_refused(self, refused: Dict[str, Any], here, now: float) -> None:
        S = here.scale or 1.0
        x, y = refused["x"], refused["y"]
        ring = self._render_refused_ring(S)
        side = ring.width
        mark = LayeredWindow(side, side, x - side // 2, y - side // 2, click_through=True)
        mark.set_array(premul(ring))
        card = self._render_refused_card(refused["reason"], S)
        cx, cy = overlay_marks.place_beside(x, y, (here.left, here.top, here.width, here.height), card.width, card.height, int(30 * S), int(10 * S))
        label = LayeredWindow(card.width, card.height, cx, cy, click_through=True)
        label.set_array(premul(card))
        self.refused_wins = [mark, label]
        self.refused_t0 = now
        for win in self.refused_wins:
            win.show()
            win.flush(alpha=0)

    def _close_boxes(self) -> None:
        for win in self.boxes:
            win.destroy()
        self.boxes = []
        self.target = None

    def _close_ripple(self) -> None:
        if self.ripple_win is not None:
            self.ripple_win.destroy()
        self.ripple_win = None
        self.ripple_t0 = -1.0

    def _close_refused(self) -> None:
        for win in self.refused_wins:
            win.destroy()
        self.refused_wins = []
        self.refused_t0 = -1.0

    def _close_ring(self) -> None:
        for win in self.ring_wins:
            win.destroy()
        self.ring_wins = []
        self.ring = None

    def hide(self) -> None:
        """Everything goes ("hide", or the task ended). Ids are kept: an old ripple never replays."""
        self.active = False
        self._close_boxes()
        self._close_status()
        self.fly = None
        self._close_ripple()
        self._close_refused()
        self._close_ring()   # Electron sends the ring again after a "hide" while a walkthrough is on
        # Free drawing is not part of a task: "hide" (a task ended) leaves it; it goes by its own clock
        # or when Electron's marks no longer carry it.

    def destroy(self) -> None:
        self.hide()
        self.close_draw()
        self.draw = None

    # ── har frame ─────────────────────────────────────────────────────────
    def frame(self, now: float) -> None:
        if self.boxes:
            wave = 0.5 + 0.5 * math.sin((now - self.box_t0) * 2 * math.pi / 1.2)
            for win in self.boxes:
                win.flush(alpha=int(170 + 85 * wave))
        if self.ripple_win is not None:
            k = overlay_marks.ripple_frame(self.ripple_t0, now, len(self.ripple_frames))
            if k is None:
                self._close_ripple()
            else:
                self.ripple_win.set_array(premul(self.ripple_frames[k]))
                self.ripple_win.show()
                self.ripple_win.flush(alpha=255)
        if self.refused_wins:
            a = overlay_marks.refused_alpha(self.refused_t0, now)
            if a is None:
                self._close_refused()
            else:
                for win in self.refused_wins:
                    win.flush(alpha=int(255 * a))
        if len(self.ring_wins) > 1:
            # The ring breathes (its card stays still): first value, the pointer's own pace.
            wave = 0.5 + 0.5 * math.sin((now - self.ring_t0) * 2 * math.pi / 1.4)
            self.ring_wins[0].flush(alpha=int(150 + 105 * wave))
        if self.draw_wins and self.draw is not None:
            a = overlay_marks.draw_alpha(self.draw_t0, now, self.draw["seconds"])
            if a is None:
                self.close_draw()   # its time is up (Electron takes the mark down as well)
            else:
                for win in self.draw_wins:
                    win.flush(alpha=int(255 * a))

    # ── drawing (no corner marks: whole rounded shapes only) ──────────────
    @staticmethod
    def _render_box(side: int, S: float) -> Image.Image:
        ss = 3
        big = Image.new("RGBA", (side * ss, side * ss), (0, 0, 0, 0))
        d = ImageDraw.Draw(big)
        c = side * ss / 2
        half = overlay_marks.BOX * S * ss / 2
        accent = hexrgb(ACCENT["live"])
        glow = 5 * S * ss
        d.rounded_rectangle([(c - half - glow, c - half - glow), (c + half + glow, c + half + glow)], radius=12 * S * ss,
                            outline=accent + (80,), width=int(8 * S * ss))
        d.rounded_rectangle([(c - half, c - half), (c + half, c + half)], radius=9 * S * ss, outline=(255, 255, 255, 255), width=int(3 * S * ss))
        inner = 2.6 * S * ss
        d.rounded_rectangle([(c - half + inner, c - half + inner), (c + half - inner, c + half - inner)], radius=7 * S * ss,
                            outline=accent + (255,), width=int(2.2 * S * ss))
        dot = 3.5 * S * ss
        d.ellipse([(c - dot, c - dot), (c + dot, c + dot)], fill=accent + (255,), outline=(255, 255, 255, 255))
        return big.resize((side, side), Image.LANCZOS)

    def _render_ripple(self, S: float) -> List[Image.Image]:
        side = int(2 * (self.RING * self.RING_GROW + 10) * S)
        c = side / 2
        accent = hexrgb(ACCENT["live"])
        frames = []
        for i in range(overlay_marks.RIPPLE_FRAMES):
            t = i / max(1, overlay_marks.RIPPLE_FRAMES - 1)
            rad = self.RING * S * (1 + (self.RING_GROW - 1) * ease_out(t))
            a = int(255 * (1 - t) ** 1.2)
            im = Image.new("RGBA", (side, side), (0, 0, 0, 0))
            dr = ImageDraw.Draw(im)
            dr.ellipse([(c - rad, c - rad), (c + rad, c + rad)], outline=accent + (a,), width=max(1, int(4 * S)))
            dr.ellipse([(c - rad, c - rad), (c + rad, c + rad)], outline=(255, 255, 255, a), width=max(1, int(1.6 * S)))
            frames.append(im)
        return frames

    @staticmethod
    def _render_refused_ring(S: float) -> Image.Image:
        ss = 3
        side = int(64 * S)
        big = Image.new("RGBA", (side * ss, side * ss), (0, 0, 0, 0))
        d = ImageDraw.Draw(big)
        c = side * ss / 2
        bad = hexrgb(ACCENT["bad"])
        r = 22 * S * ss
        d.ellipse([(c - r, c - r), (c + r, c + r)], outline=(255, 255, 255, 255), width=int(3.2 * S * ss))
        inner = 3 * S * ss
        d.ellipse([(c - r + inner, c - r + inner), (c + r - inner, c + r - inner)], outline=bad + (255,), width=int(2.6 * S * ss))
        k = r * 0.5
        d.line([(c - k, c + k), (c + k, c - k)], fill=bad + (255,), width=int(3 * S * ss))
        return big.resize((side, side), Image.LANCZOS)

    @staticmethod
    def _render_ring(w: int, h: int, S: float) -> Image.Image:
        """A rounded ring round the control: glow, white line, accent line, inside the window's edge."""
        ss = 3
        big = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
        d = ImageDraw.Draw(big)
        accent = hexrgb(ACCENT["live"])
        glow = overlay_marks.RING_GLOW * S * ss
        edge = glow * 0.5
        d.rounded_rectangle([(edge, edge), (w * ss - edge, h * ss - edge)], radius=12 * S * ss,
                            outline=accent + (90,), width=max(1, int(8 * S * ss)))
        d.rounded_rectangle([(glow, glow), (w * ss - glow, h * ss - glow)], radius=9 * S * ss,
                            outline=(255, 255, 255, 255), width=max(1, int(3 * S * ss)))
        inner = glow + 2.8 * S * ss
        d.rounded_rectangle([(inner, inner), (w * ss - inner, h * ss - inner)], radius=7 * S * ss,
                            outline=accent + (255,), width=max(1, int(2.4 * S * ss)))
        return big.resize((w, h), Image.LANCZOS)

    # ── free drawing ──────────────────────────────────────────────────────
    @staticmethod
    def _draw_ss(w: int, h: int) -> int:
        """Smoothing by drawing larger: less of it for a large window (memory), none for a huge one."""
        area = w * h
        return 3 if area <= 400 * 400 else 2 if area <= 1400 * 1400 else 1

    @staticmethod
    def _draw_inks(color: str) -> Tuple[Tuple[int, int, int, int], Tuple[int, int, int, int]]:
        """(the line's colour, the outline under it): a light outline, or a dark one under white, so the
        line is seen on any background."""
        name = color if color in overlay_marks.DRAW_COLORS else overlay_marks.DRAW_DEFAULT_COLOR
        ink = hexrgb(overlay_marks.DRAW_COLORS[name]) + (255,)
        under = (12, 18, 30, 220) if name == "white" else (255, 255, 255, 235)
        return ink, under

    def _render_draw_outline(self, kind: str, w: int, h: int, color: str, S: float) -> Image.Image:
        """A circle (ellipse) or a rounded box just inside the window's edge room."""
        ss = self._draw_ss(w, h)
        big = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
        d = ImageDraw.Draw(big)
        ink, under = self._draw_inks(color)
        edge = overlay_marks.DRAW_EDGE * S * ss
        stroke = max(1, int(round(overlay_marks.DRAW_STROKE * S * ss)))
        halo = max(1, int(round(1.5 * S * ss)))
        box = [(edge, edge), (w * ss - 1 - edge, h * ss - 1 - edge)]
        wide = [(edge - halo, edge - halo), (w * ss - 1 - edge + halo, h * ss - 1 - edge + halo)]
        if kind == "circle":
            d.ellipse(wide, outline=under, width=stroke + 2 * halo)
            d.ellipse(box, outline=ink, width=stroke)
        else:
            d.rounded_rectangle(wide, radius=9 * S * ss, outline=under, width=stroke + 2 * halo)
            d.rounded_rectangle(box, radius=8 * S * ss, outline=ink, width=stroke)
        return big if ss == 1 else big.resize((w, h), Image.LANCZOS)

    def _render_draw_arrow(self, w: int, h: int, tail: Tuple[int, int], tip: Tuple[int, int], color: str, S: float, head: bool = True) -> Image.Image:
        """A line from `tail` to `tip` (window pixels) with a filled head at the tip; `head` False = an underline."""
        ss = self._draw_ss(w, h)
        big = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
        d = ImageDraw.Draw(big)
        ink, under = self._draw_inks(color)
        stroke = max(1, int(round(overlay_marks.DRAW_STROKE * S * ss)))
        halo = max(1, int(round(1.5 * S * ss)))
        x0, y0, x1, y1 = tail[0] * ss, tail[1] * ss, tip[0] * ss, tip[1] * ss
        length = math.hypot(x1 - x0, y1 - y0) or 1.0
        ux, uy = (x1 - x0) / length, (y1 - y0) / length
        if head:
            long = min(overlay_marks.DRAW_ARROW_HEAD * S * ss, length)
            half = long * 0.55
            bx, by = x1 - ux * long, y1 - uy * long
            wings = [(x1, y1), (bx - uy * half, by + ux * half), (bx + uy * half, by - ux * half)]
            end = (bx + ux * stroke, by + uy * stroke)   # the shaft ends inside the head
        else:
            wings, end = [], (x1, y1)

        def cap(width: int, fill) -> None:
            r = width / 2
            for cx, cy in ((x0, y0), end):
                d.ellipse([(cx - r, cy - r), (cx + r, cy + r)], fill=fill)

        d.line([(x0, y0), end], fill=under, width=stroke + 2 * halo)
        cap(stroke + 2 * halo, under)
        if wings:
            d.polygon(wings, fill=under)
            d.line(wings + [wings[0]], fill=under, width=2 * halo, joint="curve")
        d.line([(x0, y0), end], fill=ink, width=stroke)
        cap(stroke, ink)
        if wings:
            d.polygon(wings, fill=ink)
        return big if ss == 1 else big.resize((w, h), Image.LANCZOS)

    @staticmethod
    def _render_draw_label(text: str, color: str, S: float) -> Image.Image:
        """A short one-line label: dark pill, the shape's colour round it, light words."""
        name = color if color in overlay_marks.DRAW_COLORS else overlay_marks.DRAW_DEFAULT_COLOR
        tone = hexrgb(overlay_marks.DRAW_COLORS[name])
        fnt = label_font(text, 13.5 * S)
        pad_x, pad_y = int(11 * S), int(6 * S)
        if not shapes_text():
            text = overlay_marks.bangla_seen_order(text)
        text = ellipsize(text, fnt, 360 * S)
        W = int(math.ceil(fnt.getlength(text))) + 2 * pad_x
        H = int(22 * S) + 2 * pad_y
        img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        img.paste(Image.new("RGBA", (W, H), (10, 18, 32, 240)), (0, 0), rr_mask(W, H, 10 * S))
        border = Image.new("L", (W, H), 0)
        ImageDraw.Draw(border).rounded_rectangle([(0, 0), (W - 1, H - 1)], radius=10 * S, outline=255, width=max(1, int(1.6 * S)))
        img.paste(Image.new("RGBA", (W, H), tone + (230,)), (0, 0), border)
        ImageDraw.Draw(img).text((pad_x, H / 2), text, font=fnt, fill=(240, 246, 252, 255), anchor="lm")
        return img

    def _render_ring_card(self, ring: Dict[str, Any], found: bool, S: float) -> Image.Image:
        """The step card: kicker, the label, the step in words (when it says more), and how to end it."""
        W = int(overlay_marks.RING_CARD_W * S)
        pad = int(14 * S)
        f_kick, f_label, f_say, f_note = font("sb", 10.5 * S), font("sb", 14.5 * S), font("reg", 12 * S), font("reg", 11 * S)
        labels = wrap_lines(ring["label"], f_label, W - 2 * pad, 2)
        say = ring["say"] if ring["say"] and ring["say"].casefold() != ring["label"].casefold() else ""
        if not found and not say:
            say = ring["label"]
        says = wrap_lines(say, f_say, W - 2 * pad, 4) if say else []
        H = pad + int(22 * S) + int(20 * S) * len(labels) + (int(6 * S) + int(17 * S) * len(says) if says else 0) + int(26 * S) + pad
        img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        img.paste(Image.new("RGBA", (W, H), (10, 18, 32, 244)), (0, 0), rr_mask(W, H, 14 * S))
        tone = hexrgb(ACCENT["live" if found else "warn"])
        border = Image.new("L", (W, H), 0)
        ImageDraw.Draw(border).rounded_rectangle([(0, 0), (W - 1, H - 1)], radius=14 * S, outline=255, width=max(1, int(1.2 * S)))
        img.paste(Image.new("RGBA", (W, H), tone + (190,)), (0, 0), border)
        d = ImageDraw.Draw(img)
        y = pad
        spaced_text(d, (pad, y), overlay_marks.ring_kicker(ring["index"], ring["total"], found), f_kick, tone + (255,), 1.2 * S)
        y += int(22 * S)
        for line in labels:
            d.text((pad, y), line, font=f_label, fill=(240, 246, 252, 255))
            y += int(20 * S)
        if says:
            y += int(6 * S)
            for line in says:
                d.text((pad, y), line, font=f_say, fill=(214, 226, 238, 255))
                y += int(17 * S)
        y += int(8 * S)
        d.text((pad, y), overlay_marks.ring_note(found), font=f_note, fill=(160, 178, 196, 255))
        return img

    def _render_refused_card(self, reason: str, S: float) -> Image.Image:
        W = int(self.REFUSED_CARD_W * S)
        pad = int(12 * S)
        f_kick, f_text = font("sb", 10 * S), font("reg", 12.5 * S)
        kicker, body = overlay_marks.refusal_lines(reason)
        lines = wrap_lines(body, f_text, W - 2 * pad, 3)
        line_h = int(18 * S)
        H = pad + int(18 * S) + line_h * len(lines) + pad
        img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        img.paste(Image.new("RGBA", (W, H), (24, 12, 16, 240)), (0, 0), rr_mask(W, H, 12 * S))
        bad = hexrgb(ACCENT["bad"])
        border = Image.new("L", (W, H), 0)
        ImageDraw.Draw(border).rounded_rectangle([(0, 0), (W - 1, H - 1)], radius=12 * S, outline=255, width=max(1, int(1.2 * S)))
        img.paste(Image.new("RGBA", (W, H), bad + (200,)), (0, 0), border)
        d = ImageDraw.Draw(img)
        y = pad
        spaced_text(d, (pad, y), kicker, f_kick, bad + (255,), 1.2 * S)
        y += int(18 * S)
        for line in lines:
            d.text((pad, y), line, font=f_text, fill=(244, 236, 238, 255))
            y += line_h
        return img


class RecordingSign:
    """R6 teach by showing: a red dot and a timer at the top right of the main screen while the
    user records a skill. Click-through and left out of screen pictures (LayeredWindow), like the
    marks. Rules and sizes are in overlay_marks.py (clean_recording, recording_clock, ...)."""

    def __init__(self) -> None:
        self.data: Optional[Dict[str, int]] = None
        self.win: Optional["LayeredWindow"] = None
        self.since = 0.0
        self.scale = 1.0
        self._text = ""

    def set(self, raw: Any, screens: List["desktop_layout.Screen"], now: float) -> None:
        data = overlay_marks.clean_recording(raw)
        if data is None:
            self.destroy()
            return
        self.data = data
        self.since = now
        main = next((s for s in screens if s.primary), screens[0]) if screens else None
        if main is None:
            return
        self.scale = main.scale or 1.0
        left, top, w, h = overlay_marks.recording_place((main.left, main.top, main.width, main.height), self.scale)
        if self.win is not None:
            self.win.destroy()
        self.win = LayeredWindow(w, h, left, top, click_through=True)
        self._text = ""
        self.frame(now)
        self.win.show()

    def frame(self, now: float) -> None:
        if self.win is None or self.data is None:
            return
        text = overlay_marks.recording_clock(self.data["elapsed_ms"], self.since, now)
        alpha = overlay_marks.recording_dot_alpha(self.since, now)
        key = f"{text}|{round(alpha * 10)}"
        if key == self._text:
            return
        self._text = key
        self.win.set_array(premul(self._render(text, alpha)))
        self.win.flush(alpha=255)

    def _render(self, clock: str, dot_alpha: float) -> Image.Image:
        S = self.scale
        W, H = int(round(overlay_marks.RECORD_W * S)), int(round(overlay_marks.RECORD_H * S))
        img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        img.paste(Image.new("RGBA", (W, H), (20, 12, 14, 225)), (0, 0), rr_mask(W, H, H / 2))
        d = ImageDraw.Draw(img)
        bad = hexrgb(ACCENT["bad"])
        r = 6 * S
        cx, cy = H / 2, H / 2
        d.ellipse([(cx - r - 3 * S, cy - r - 3 * S), (cx + r + 3 * S, cy + r + 3 * S)], fill=bad + (int(70 * dot_alpha),))
        d.ellipse([(cx - r, cy - r), (cx + r, cy + r)], fill=bad + (int(255 * dot_alpha),))
        f_kick, f_time = font("sb", 10 * S), font("sb", 13 * S)
        spaced_text(d, (H - 2 * S, cy - 7 * S), "REC", f_kick, bad + (255,), 1.2 * S)
        d.text((H + 30 * S, cy - 9 * S), clock, font=f_time, fill=(244, 236, 238, 255))
        return img

    def shown(self) -> bool:
        """Is the sign on screen (a recording is set and its window was made and shown)."""
        return self.win is not None and self.data is not None

    def destroy(self) -> None:
        if self.win is not None:
            self.win.destroy()
        self.win = None
        self.data = None


# ---------------------------------------------------------------- app
class OverlayApp:
    def __init__(self) -> None:
        self.q: "queue.Queue[Optional[Dict[str, Any]]]" = queue.Queue()
        self._out_lock = threading.Lock()
        self.auras: List[Aura] = []
        self.comet: Optional[Comet] = None
        self.hud: Optional[Hud] = None
        self.pointer = Pointer(self.emit)
        self.marks = Marks()
        self.recording = RecordingSign()   # R6: red dot + timer while the user records a skill
        self._screens: List["desktop_layout.Screen"] = []
        self._layout: Tuple = ()
        self._build(desktop_layout.read_screens(), time.perf_counter())
        self.state: Dict[str, Any] = {"phase": "idle"}
        self.running = True
        # Hook ka callback sirf queue mein ek ishara daalta hai — asal kaam
        # (stdout par likhna) isi thread par, `_apply` mein.
        self.esc = EscGuard(lambda: self.q.put({"cmd": "esc_key"})) if EscGuard is not None else None
        self._esc_armed_at = 0.0

    # ── screens ───────────────────────────────────────────────────────────
    def _build(self, screens: List["desktop_layout.Screen"], now: float) -> None:
        """Har screen ka glow, main screen par HUD. Pehle wale (agar thay) hata kar."""
        if not screens:  # naqsha na mila: purana tareeqa, sirf main screen
            sw, sh = user32.GetSystemMetrics(0), user32.GetSystemMetrics(1)
            screens = [desktop_layout.Screen(1, 0, 0, sw, sh, True, 1.0)]
        main = next((s for s in screens if s.primary), screens[0])
        old_hud = self.hud
        for win in [a.win for a in self.auras] + ([self.comet.win] if self.comet else []) + ([old_hud.win] if old_hud else []):
            win.destroy()
        self.sw, self.sh, self.S = main.width, main.height, main.scale
        self.auras = [Aura(s.width, s.height, s.scale, s.left, s.top) for s in screens]
        self.comet = Comet(self.S)
        self.hud = Hud(main.width, main.scale, self.emit, main.left, main.top)
        self._screens = list(screens)
        self._layout = desktop_layout.layout_key(screens)
        if self.pointer.data is not None:
            # Screens badlin: ring aur card nayi jagah par (ya ghaib, agar wo jagah ab kisi screen par nahi).
            self.pointer.set(self.pointer.data, self._screens, now)
        if getattr(self, "marks", None) is not None and self.marks.target is not None:
            # The screens changed: the box is drawn again where its point is now (or not, if on no screen).
            target = self.marks.target
            self.marks._close_boxes()
            self.marks.set({"active": self.marks.active, "target": target}, self._screens, now)
        if getattr(self, "marks", None) is not None and self.marks.ring is not None:
            # R4: the walkthrough's ring again where its control is now (or the card alone).
            self.marks.redraw_ring(self._screens, now)
        if getattr(self, "marks", None) is not None and self.marks.drawing:
            # Free drawing: the same shapes again where their places are now; the drawing's clock goes on.
            self.marks.redraw_draw(self._screens)
        rec = getattr(self, "recording", None)
        if rec is not None and rec.data is not None:
            # The screens changed while recording: the sign goes to the new main screen's corner, timer kept.
            elapsed = rec.data["elapsed_ms"] + int(max(0.0, now - rec.since) * 1000)
            rec.set({"elapsed_ms": elapsed, "steps": rec.data["steps"]}, self._screens, now)
        state = getattr(self, "state", None)
        if old_hud is not None and state:
            # Chalte kaam ke beech naqsha badla: wohi halat nayi jagah par.
            self.hud.set_esc_stop(old_hud.esc_stop)
            self.hud.expanded = old_hud.expanded
            self.hud.set_state(state, now)
            self._aura_state(state, now)
        log.info("screens: %s", [(s.left, s.top, s.width, s.height, s.scale) for s in screens])

    LAYOUT_CHECK_S = 1.0

    def _check_layout(self, now: float) -> None:
        try:
            screens = desktop_layout.read_screens()
        except Exception:  # noqa: BLE001
            return
        if screens and desktop_layout.layout_key(screens) != self._layout:
            self._build(screens, now)

    def _aura_state(self, s: Dict[str, Any], now: float) -> None:
        ph = s.get("phase", "idle")
        for aura in self.auras:
            if ph == "done":
                _, tone = DONE_LABEL.get(s.get("status") or "", ("", "warn"))
                aura.set_tone(tone, now)
                aura.fade_to(0.0, now)
            elif ph in ("starting", "running", "stopping"):
                aura.set_tone("live", now)
                aura.fade_to(1.0, now)
            else:
                aura.fade_to(0.0, now)

    # Windows ek dafa bhi der se jawab dene wale hook ko chup-chaap hata deta
    # hai, aur batata nahi. Lambe task mein Esc ka yun mar jana qubool nahi, is
    # liye hook har thori der mein naya lagaya jata hai.
    ESC_REFRESH_S = 30.0

    def _task_live(self) -> bool:
        return self.state.get("phase", "idle") in ("starting", "running", "stopping")

    def _guard_now(self, now: float) -> None:
        """Esc as things stand: a task runs = taken (its stop); only a walkthrough's ring = watched, not taken."""
        task = self._task_live()
        self._guard(task or self._marks_watch_esc(), now, take=task)

    def _marks_watch_esc(self) -> bool:
        """A walkthrough's ring or a free drawing is up: Esc is watched (not taken) even with no task."""
        return self.marks.ring is not None or self.marks.drawing

    def _guard(self, live: bool, now: float, take: bool = True) -> None:
        """Esc ka hook sirf tab jab agent screen par ho (R4: ya walkthrough ki ring dikh rahi ho, `take` False)."""
        if self.esc is None:
            return
        if not live:
            self.esc.disarm()
            return
        self.esc.take = take
        if self.esc.armed and now - self._esc_armed_at > self.ESC_REFRESH_S:
            self.esc.disarm()
        if not self.esc.armed:
            self._esc_armed_at = now
        self.hud.set_esc_stop(self.esc.arm())

    def emit(self, event: str, **fields: Any) -> None:
        with self._out_lock:
            sys.stdout.write(json.dumps({"event": event, **fields}, ensure_ascii=False) + "\n")
            sys.stdout.flush()

    def _reader(self) -> None:
        for raw in sys.stdin:
            raw = raw.strip()
            if not raw:
                continue
            try:
                self.q.put(json.loads(raw))
            except json.JSONDecodeError:
                self.emit("error", message="invalid json")
        self.q.put(None)

    def _apply(self, msg: Dict[str, Any], now: float) -> None:
        cmd = msg.get("cmd")
        if cmd == "state":
            s = msg.get("state") or {"phase": "idle"}
            self.state = s
            ph = s.get("phase", "idle")
            live = ph in ("starting", "running", "stopping")
            # Pehle hook, phir tasveer — ishara usi frame mein sach bole. R4: a walkthrough's ring keeps Esc watched too.
            self._guard(live or self._marks_watch_esc(), now, take=live)
            self.hud.set_state(s, now)
            self._aura_state(s, now)
        elif cmd == "esc_key":
            # Asli keyboard ka Esc (esc_guard). "stopping" mein dobara nahi bhejte.
            if self.state.get("phase") in ("starting", "running"):
                self.emit("stop", id=self.state.get("id"), via="esc")
            else:
                if self.marks.ring is not None:
                    # R4: Esc ends the walkthrough alone (not the emergency stop); the key itself went on to their app.
                    self.emit("guide_stop", via="esc")
                if self.marks.drawing:
                    # Free drawing: Esc takes the drawing down at once, here, and tells the app (which forgets it).
                    self.marks.close_draw()
                    self.emit("draw_stop", via="esc")
                    self._guard_now(now)
        elif cmd == "hide":
            self.state = {"phase": "idle"}
            self._guard(False, now)
            self.hud.hide()
            for aura in self.auras:
                aura.alpha = aura.alpha_target = 0.0
                aura.win.hide()
            self.comet.win.hide()
            self.marks.hide()
            if self.marks.drawing:
                self._guard_now(now)   # free drawing outlives the task: Esc stays watched (not taken) for it
        elif cmd == "marks":
            self.marks.set(msg.get("marks"), self._screens, now)
            # R4: Esc is watched (not taken) while only a walkthrough's ring shows; a running task still takes it.
            self._guard_now(now)
        elif cmd == "pointer":
            self.pointer.set(msg.get("pointer"), self._screens, now)
        elif cmd == "recording":
            # R6: not touched by "hide" (a finished agent task); only this message takes it down.
            try:
                self.recording.set(msg.get("recording"), self._screens, now)
            except Exception:  # noqa: BLE001 — a sign that could not be drawn is reported, never assumed
                log.error("recording sign: %s", traceback.format_exc())
                self.recording.destroy()
            # The app starts the recording's hooks only after this answer says the sign is on screen.
            seq = msg.get("seq")
            if isinstance(seq, int) and not isinstance(seq, bool):
                self.emit("recording", seq=seq, shown=self.recording.shown())
        elif cmd == "expand":
            self.hud.set_expanded(bool(msg.get("value", True)))
        elif cmd == "snapshot":
            self._snapshot(msg.get("path") or "overlay-snapshot.png", now)
        elif cmd == "shutdown":
            self.running = False
        elif cmd == "ping":
            self.emit("pong")

    def _snapshot(self, path: str, now: float) -> None:
        """Debug: HUD + aura ko ek tasveer mein (asal screenshot mein ye nahi aate)."""
        try:
            bg = Image.new("RGBA", (self.sw, self.sh), (58, 60, 68, 255))
            main = self.auras[0]
            a = main.buf.copy()
            aura = Image.fromarray(np.dstack([a[..., 2], a[..., 1], a[..., 0], a[..., 3]]), "RGBA")
            # premultiplied -> straight
            arr = np.asarray(aura).astype(np.float32)
            al = np.maximum(arr[..., 3:4], 1)
            arr[..., :3] = np.clip(arr[..., :3] * 255 / al, 0, 255)
            arr[..., 3] *= main.alpha
            aura = Image.fromarray(arr.astype(np.uint8), "RGBA")
            bg.alpha_composite(aura)
            hud = self.hud.frame(now)
            if hud is not None:
                bg.alpha_composite(hud, ((self.sw - self.hud.WW) // 2, 0))
            bg.convert("RGB").save(path)
            self.emit("snapshot", path=path)
        except Exception as err:  # noqa: BLE001
            self.emit("error", message=f"snapshot: {err}")

    def run(self) -> None:
        threading.Thread(target=self._reader, name="stdin", daemon=True).start()
        self.emit("ready", screen={"width": self.sw, "height": self.sh}, scale=self.S, screens=len(self.auras), pid=os.getpid())
        checked = time.perf_counter()
        msg = wintypes.MSG()
        pt = wintypes.POINT()
        n = 0
        t_prev = time.perf_counter()
        while self.running:
            try:
                while True:
                    m = self.q.get_nowait()
                    if m is None:
                        self.running = False
                        break
                    self._apply(m, time.perf_counter())
            except queue.Empty:
                pass  # the normal case: no more messages this frame
            if not self.running:
                break
            while user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_REMOVE):
                user32.TranslateMessage(ctypes.byref(msg))
                user32.DispatchMessageW(ctypes.byref(msg))
            now = time.perf_counter()
            ph = self.state.get("phase", "idle")
            live = ph in ("starting", "running", "stopping")
            if now - checked >= self.LAYOUT_CHECK_S:
                checked = now
                self._check_layout(now)
            try:
                if ph != "idle":
                    if n % 4 == 0:
                        for aura in self.auras:
                            aura.frame(now)
                    user32.GetCursorPos(ctypes.byref(pt))
                    self.hud.set_pointer(pt.x, pt.y, now)
                    if n % 2 == 0:
                        self.hud.frame(now)
                    # The comet's own ripple guesses a click from a cursor jump (the task state carries
                    # no click event). While the engine sends real marks, only their ripple is drawn.
                    # Pointer preview (F15): the comet flies to a target whose question or checks are pending.
                    cur = self.marks.pointer_at(now, (pt.x, pt.y)) or (pt.x, pt.y)
                    self.comet.frame(now, cur, live, ph == "running" and not self.marks.active)
                else:
                    self.comet.frame(now, (0, 0), False, False)
                    self.hud.frame(now)
                    for aura in self.auras:
                        aura.win.hide()
                if n % 2 == 0:
                    self.pointer.frame(now)
                drawing = self.marks.drawing
                self.marks.frame(now)
                if drawing and not self.marks.drawing:
                    self._guard_now(now)   # free drawing: its time is up, so Esc is no longer watched for it
                if n % 6 == 0:
                    self.recording.frame(now)
            except Exception:  # noqa: BLE001
                log.error("frame: %s", traceback.format_exc())
            n += 1
            elapsed = time.perf_counter() - t_prev
            time.sleep(max(0.0, (1 / 60) - elapsed))
            t_prev = time.perf_counter()
        if self.esc is not None:
            self.esc.disarm()
        self.pointer.destroy()
        self.marks.destroy()
        self.recording.destroy()
        for w in [self.hud.win, self.comet.win] + [a.win for a in self.auras]:
            w.destroy()


def _demo_sequence(t0: float) -> List[Tuple[float, Dict[str, Any]]]:
    task = "Open Notepad and type hello"
    h1 = [{"step": 1, "thought": "Open the Start menu and search for Notepad", "action": "agent.click(\"Start button\", 1, \"left\")", "at": 2600}]
    h2 = h1 + [{"step": 2, "thought": "Click into the text area and type the message", "action": "agent.type(\"hello\")", "at": 5100}]
    h3 = h2 + [{"step": 3, "thought": "Verify the text appears, then finish", "action": "agent.done()", "at": 8200}]
    base = {"id": "d1", "task": task, "source": "voice", "maxSteps": 50, "startedAt": t0}
    return [
        (0.0, {"cmd": "state", "state": {**base, "phase": "starting", "step": 0, "history": []}}),
        (2.5, {"cmd": "state", "state": {**base, "phase": "running", "step": 1, "thought": h1[-1]["thought"], "history": h1}}),
        (5.0, {"cmd": "state", "state": {**base, "phase": "running", "step": 2, "thought": h2[-1]["thought"], "history": h2}}),
        (8.0, {"cmd": "state", "state": {**base, "phase": "running", "step": 3, "thought": h3[-1]["thought"], "history": h3}}),
        (11.0, {"cmd": "state", "state": {**base, "phase": "done", "step": 3, "steps": 3, "status": "done", "history": h3,
                                          "summary": "Task completed in 3 steps. Final screen: Notepad shows hello.", "finishedAt": t0 + 11000}}),
        (16.5, {"cmd": "state", "state": {**base, "phase": "done", "leaving": True, "status": "done", "summary": "x", "steps": 3, "history": h3, "finishedAt": t0 + 11000}}),
        (17.0, {"cmd": "hide"}),
        (17.5, {"cmd": "shutdown"}),
    ]


def _demo() -> None:
    app = OverlayApp()
    seq = _demo_sequence(time.perf_counter() * 1000)
    start = time.perf_counter()

    def feeder():
        for at, m in seq:
            while time.perf_counter() - start < at:
                time.sleep(0.02)
            app.q.put(m)
    threading.Thread(target=feeder, daemon=True).start()
    app.run()


if __name__ == "__main__":
    if "--demo" in sys.argv:
        _demo()
    else:
        OverlayApp().run()
