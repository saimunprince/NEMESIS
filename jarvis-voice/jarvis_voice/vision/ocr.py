"""Text off a picture, on this PC only (plan Phase 2: local OCR).

Two engines, in this order:

  windows    Windows' own OCR (Windows.Media.Ocr), reached through ctypes and the documented
             WinRT ABI (combase.dll). No package is installed for it: the engine's venv has no
             winrt / winsdk package, and none is needed. Which languages it reads depends on the
             OCR language packs installed in Windows (`languages()`).
  tesseract  The `tesseract` program, only if it is already on this PC (JARVIS_COMPUTER_TESSERACT,
             the sidecar's setting, or PATH). The picture goes to it on stdin and the words come
             back on stdout: nothing is written to disk. Nothing is installed.

If neither is there, `best_engine()` says so in plain words and the tool reports "not available".

All of this file is original code written for this project. Pictures never leave the PC here.
"""

from __future__ import annotations

import ctypes
import io
import os
import shutil
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Callable

from jarvis_voice import hostos  # noqa: E402 - the OS is read in the platform layer only
IS_WINDOWS = hostos.on_windows()

# Windows OCR refuses pictures larger than this on either side (OcrEngine.MaxImageDimension is
# 10000 on Windows 11; read at run time when possible). First value; the engine's own number wins.
DEFAULT_MAX_DIM = 10000
# A small region is enlarged before reading: Windows OCR misses text that is only a few pixels
# high. First values, not tuned on real screens yet.
UPSCALE_BELOW = 900        # longest side, in pixels
UPSCALE_FACTOR = 2
# One recognition may not hang the tool. First value.
RECOGNIZE_TIMEOUT_SECS = 10.0
TESSERACT_TIMEOUT_SECS = 20.0


class OcrError(Exception):
    """Reading text failed. Text is English: it goes to the brain."""


class OcrUnavailable(OcrError):
    """No OCR engine on this PC."""


@dataclass(frozen=True)
class OcrWord:
    text: str
    box: tuple[int, int, int, int]   # x0, y0, x1, y1 in the picture's pixels


@dataclass(frozen=True)
class OcrLine:
    text: str
    box: tuple[int, int, int, int]
    words: tuple[OcrWord, ...] = ()


@dataclass(frozen=True)
class OcrResult:
    lines: tuple[OcrLine, ...]
    engine: str
    language: str = ""
    millis: float = 0.0
    angle: float | None = None
    notes: tuple[str, ...] = field(default=())


def union(boxes: list[tuple[int, int, int, int]]) -> tuple[int, int, int, int]:
    if not boxes:
        return (0, 0, 0, 0)
    return (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))


def scale_for(width: int, height: int, max_dim: int) -> float:
    """How much to enlarge (small region) or shrink (over the engine's limit) a picture before reading."""
    longest = max(width, height, 1)
    if longest > max_dim:
        return max_dim / longest
    if longest < UPSCALE_BELOW:
        return float(min(UPSCALE_FACTOR, max(1, max_dim // longest)))
    return 1.0


def _rescale(line: OcrLine, factor: float) -> OcrLine:
    """Boxes back into the original picture's pixels."""
    if factor == 1.0:
        return line

    def back(box: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
        return (int(box[0] / factor), int(box[1] / factor), int(round(box[2] / factor)), int(round(box[3] / factor)))

    return OcrLine(line.text, back(line.box), tuple(OcrWord(w.text, back(w.box)) for w in line.words))


# Windows.Media.Ocr through the WinRT ABI.
#
# Every WinRT object is a COM interface: a pointer to a table of functions. The first six slots
# are IInspectable's (QueryInterface, AddRef, Release, GetIids, GetRuntimeClassName,
# GetTrustLevel); an interface's own methods follow in the order of its definition in the
# Windows metadata. Only the activation factories and IAsyncInfo are asked for by IID; every
# other pointer comes back already typed from a call.

_IID_OCR_ENGINE_STATICS = "{5BFFA85A-3384-3540-9940-699120D428A8}"
_IID_SOFTWARE_BITMAP_STATICS = "{DF0385DB-672F-4A9D-806E-C2442F343E86}"
_IID_CRYPTOGRAPHIC_BUFFER_STATICS = "{320B7E22-3CB0-4CDF-8663-1D28910065EB}"
_IID_ASYNC_INFO = "{00000036-0000-0000-C000-000000000046}"

_BGRA8 = 87          # BitmapPixelFormat.Bgra8
_ASYNC_STARTED, _ASYNC_COMPLETED, _ASYNC_CANCELED, _ASYNC_ERROR = 0, 1, 2, 3
_RO_INIT_MULTITHREADED = 1
_RPC_E_CHANGED_MODE = -2147417850  # 0x80010106: the thread already has a COM mode; fine for us

# Slots (after IInspectable's six).
_RELEASE = 2
_QI = 0
_OCR_STATICS_MAX_DIM, _OCR_STATICS_LANGUAGES, _OCR_STATICS_FROM_LANGUAGE, _OCR_STATICS_FROM_PROFILE = 6, 7, 9, 10
_OCR_ENGINE_RECOGNIZE, _OCR_ENGINE_LANGUAGE = 6, 7
_OCR_RESULT_LINES, _OCR_RESULT_ANGLE = 6, 7
_OCR_LINE_WORDS, _OCR_LINE_TEXT = 6, 7
_OCR_WORD_RECT, _OCR_WORD_TEXT = 6, 7
_BITMAP_COPY_FROM_BUFFER = 9
_CRYPTO_FROM_BYTES = 9
_ASYNC_OP_RESULTS = 8
_ASYNC_INFO_STATUS, _ASYNC_INFO_ERROR = 7, 8
_VECTOR_GET_AT, _VECTOR_SIZE = 6, 7
_LANGUAGE_TAG = 6
_REFERENCE_VALUE = 6


class _Rect(ctypes.Structure):
    _fields_ = [("x", ctypes.c_float), ("y", ctypes.c_float), ("width", ctypes.c_float), ("height", ctypes.c_float)]


class _Guid(ctypes.Structure):
    _fields_ = [("data1", ctypes.c_uint32), ("data2", ctypes.c_uint16), ("data3", ctypes.c_uint16), ("data4", ctypes.c_ubyte * 8)]


def _guid(text: str) -> _Guid:
    raw = text.strip("{}").replace("-", "")
    out = _Guid(int(raw[0:8], 16), int(raw[8:12], 16), int(raw[12:16], 16))
    for index in range(8):
        out.data4[index] = int(raw[16 + index * 2:18 + index * 2], 16)
    return out


class _WinRt:
    """The few combase.dll calls WinRT needs, and calls through an interface's table."""

    def __init__(self) -> None:
        combase = ctypes.WinDLL("combase")
        self.ro_initialize = combase.RoInitialize
        self.ro_initialize.argtypes = [ctypes.c_int]
        self.ro_initialize.restype = ctypes.c_long
        self.get_factory = combase.RoGetActivationFactory
        self.get_factory.argtypes = [ctypes.c_void_p, ctypes.POINTER(_Guid), ctypes.POINTER(ctypes.c_void_p)]
        self.get_factory.restype = ctypes.c_long
        self.create_string = combase.WindowsCreateString
        self.create_string.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.POINTER(ctypes.c_void_p)]
        self.create_string.restype = ctypes.c_long
        self.delete_string = combase.WindowsDeleteString
        self.delete_string.argtypes = [ctypes.c_void_p]
        self.delete_string.restype = ctypes.c_long
        self.raw_string = combase.WindowsGetStringRawBuffer
        self.raw_string.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
        self.raw_string.restype = ctypes.c_void_p

    @staticmethod
    def call(obj: ctypes.c_void_p | int, slot: int, *args: Any, argtypes: tuple[Any, ...] = ()) -> None:
        """Call method `slot` of the interface `obj`; raise on a failed HRESULT."""
        pointer = obj.value if isinstance(obj, ctypes.c_void_p) else obj
        if not pointer:
            raise OcrError("Windows OCR returned nothing where an object was expected.")
        table = ctypes.cast(pointer, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p)))[0]
        prototype = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, *argtypes)
        result = prototype(table[slot])(pointer, *args)
        if result < 0:
            raise OcrError(f"Windows OCR call failed (0x{result & 0xFFFFFFFF:08X}).")

    def release(self, obj: ctypes.c_void_p | None) -> None:
        if obj is not None and obj.value:
            table = ctypes.cast(obj.value, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p)))[0]
            ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(table[_RELEASE])(obj.value)
            obj.value = None

    def factory(self, class_name: str, iid: str) -> ctypes.c_void_p:
        name = ctypes.c_void_p()
        if self.create_string(class_name, len(class_name), ctypes.byref(name)) < 0:
            raise OcrError("Windows could not make a string.")
        try:
            out = ctypes.c_void_p()
            result = self.get_factory(name, ctypes.byref(_guid(iid)), ctypes.byref(out))
            if result < 0 or not out.value:
                raise OcrUnavailable(f"{class_name} is not available on this Windows (0x{result & 0xFFFFFFFF:08X}).")
            return out
        finally:
            self.delete_string(name)

    def text(self, handle: ctypes.c_void_p) -> str:
        """An HSTRING's text; the string is freed."""
        try:
            if not handle.value:
                return ""
            length = ctypes.c_uint32()
            raw = self.raw_string(handle, ctypes.byref(length))
            return ctypes.wstring_at(raw, length.value) if raw else ""
        finally:
            if handle.value:
                self.delete_string(handle)

    def get_text(self, obj: ctypes.c_void_p, slot: int) -> str:
        handle = ctypes.c_void_p()
        self.call(obj, slot, ctypes.byref(handle), argtypes=(ctypes.POINTER(ctypes.c_void_p),))
        return self.text(handle)

    def get_object(self, obj: ctypes.c_void_p, slot: int) -> ctypes.c_void_p:
        out = ctypes.c_void_p()
        self.call(obj, slot, ctypes.byref(out), argtypes=(ctypes.POINTER(ctypes.c_void_p),))
        return out

    def vector(self, view: ctypes.c_void_p) -> list[ctypes.c_void_p]:
        """Every item of an IVectorView<object>; the caller releases them."""
        size = ctypes.c_uint32()
        self.call(view, _VECTOR_SIZE, ctypes.byref(size), argtypes=(ctypes.POINTER(ctypes.c_uint32),))
        items: list[ctypes.c_void_p] = []
        for index in range(size.value):
            item = ctypes.c_void_p()
            self.call(view, _VECTOR_GET_AT, ctypes.c_uint32(index), ctypes.byref(item),
                      argtypes=(ctypes.c_uint32, ctypes.POINTER(ctypes.c_void_p)))
            items.append(item)
        return items

    def wait(self, operation: ctypes.c_void_p, timeout: float) -> None:
        """Wait for an IAsyncOperation to finish (polling its IAsyncInfo; this thread is MTA)."""
        info = ctypes.c_void_p()
        self.call(operation, _QI, ctypes.byref(_guid(_IID_ASYNC_INFO)), ctypes.byref(info),
                  argtypes=(ctypes.POINTER(_Guid), ctypes.POINTER(ctypes.c_void_p)))
        try:
            end = time.monotonic() + timeout
            status = ctypes.c_int()
            while True:
                self.call(info, _ASYNC_INFO_STATUS, ctypes.byref(status), argtypes=(ctypes.POINTER(ctypes.c_int),))
                if status.value != _ASYNC_STARTED:
                    break
                if time.monotonic() > end:
                    raise OcrError(f"Windows OCR took longer than {timeout:.0f} s.")
                time.sleep(0.004)
            if status.value == _ASYNC_ERROR:
                code = ctypes.c_long()
                self.call(info, _ASYNC_INFO_ERROR, ctypes.byref(code), argtypes=(ctypes.POINTER(ctypes.c_long),))
                raise OcrError(f"Windows OCR failed (0x{code.value & 0xFFFFFFFF:08X}).")
            if status.value == _ASYNC_CANCELED:
                raise OcrError("Windows OCR was cancelled.")
        finally:
            # IAsyncInfo.Close is not called: it would make GetResults fail (E_ILLEGAL_METHOD_CALL),
            # and releasing the operation frees it anyway.
            self.release(info)


class WindowsOcr:
    """Windows.Media.Ocr. Every call runs on one worker thread of its own (WinRT, multithreaded)."""

    name = "windows"

    def __init__(self) -> None:
        self._pool: ThreadPoolExecutor | None = None
        self._rt: _WinRt | None = None
        self._lock = threading.Lock()

    def _thread_init(self) -> None:
        assert self._rt is not None
        result = self._rt.ro_initialize(_RO_INIT_MULTITHREADED)
        if result < 0 and result != _RPC_E_CHANGED_MODE:
            raise OcrUnavailable(f"WinRT could not start (0x{result & 0xFFFFFFFF:08X}).")

    def _run(self, fn: Callable[..., Any], *args: Any) -> Any:
        if not IS_WINDOWS:
            raise OcrUnavailable("Windows OCR works on Windows only.")
        with self._lock:
            if self._pool is None:
                self._rt = _WinRt()
                self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="jarvis-ocr")
                self._pool.submit(self._thread_init).result()
        return self._pool.submit(fn, *args).result()

    # What the engine offers.

    def languages(self) -> list[str]:
        """The OCR languages installed in Windows (BCP-47 tags, e.g. "en-US")."""
        return self._run(self._languages)

    def max_dim(self) -> int:
        return self._run(self._max_dim)

    def _statics(self) -> ctypes.c_void_p:
        assert self._rt is not None
        return self._rt.factory("Windows.Media.Ocr.OcrEngine", _IID_OCR_ENGINE_STATICS)

    def _max_dim(self) -> int:
        rt = self._rt
        assert rt is not None
        statics = self._statics()
        try:
            value = ctypes.c_uint32()
            rt.call(statics, _OCR_STATICS_MAX_DIM, ctypes.byref(value), argtypes=(ctypes.POINTER(ctypes.c_uint32),))
            return int(value.value) or DEFAULT_MAX_DIM
        finally:
            rt.release(statics)

    def _languages(self) -> list[str]:
        rt = self._rt
        assert rt is not None
        statics = self._statics()
        view = None
        items: list[ctypes.c_void_p] = []
        try:
            view = rt.get_object(statics, _OCR_STATICS_LANGUAGES)
            items = rt.vector(view)
            return [rt.get_text(item, _LANGUAGE_TAG) for item in items]
        finally:
            for item in items:
                rt.release(item)
            rt.release(view)
            rt.release(statics)

    def _engine(self, statics: ctypes.c_void_p, language: str | None) -> ctypes.c_void_p:
        """An OcrEngine for `language` (a tag such as "en-US"; its first part is enough), else for the user's languages."""
        rt = self._rt
        assert rt is not None
        if language:
            wanted = language.strip().lower()
            view = rt.get_object(statics, _OCR_STATICS_LANGUAGES)
            items = rt.vector(view)
            try:
                for item in items:
                    tag = rt.get_text(item, _LANGUAGE_TAG).lower()
                    if tag == wanted or tag.split("-")[0] == wanted.split("-")[0]:
                        engine = ctypes.c_void_p()
                        rt.call(statics, _OCR_STATICS_FROM_LANGUAGE, item, ctypes.byref(engine),
                                argtypes=(ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)))
                        if engine.value:
                            return engine
            finally:
                for item in items:
                    rt.release(item)
                rt.release(view)
            raise OcrUnavailable(f'Windows has no OCR language pack for "{language}" on this PC.')
        engine = ctypes.c_void_p()
        rt.call(statics, _OCR_STATICS_FROM_PROFILE, ctypes.byref(engine), argtypes=(ctypes.POINTER(ctypes.c_void_p),))
        if not engine.value:
            # None of the user's display languages has an OCR pack: take the first installed one.
            view = rt.get_object(statics, _OCR_STATICS_LANGUAGES)
            items = rt.vector(view)
            try:
                if items:
                    rt.call(statics, _OCR_STATICS_FROM_LANGUAGE, items[0], ctypes.byref(engine),
                            argtypes=(ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)))
            finally:
                for item in items:
                    rt.release(item)
                rt.release(view)
        if not engine.value:
            raise OcrUnavailable("Windows has no OCR language pack installed.")
        return engine

    def recognize(self, image: Any, language: str | None = None) -> OcrResult:
        """Read the text of a PIL picture. Boxes are in that picture's pixels."""
        return self._run(self._recognize, image, language)

    def _recognize(self, image: Any, language: str | None) -> OcrResult:
        from PIL import Image

        rt = self._rt
        assert rt is not None
        started = time.perf_counter()
        factor = scale_for(image.width, image.height, self._max_dim())
        picture = image
        if factor != 1.0:
            picture = image.resize((max(1, round(image.width * factor)), max(1, round(image.height * factor))), Image.LANCZOS)
        data = picture.convert("RGBA").tobytes("raw", "BGRA")
        held: list[ctypes.c_void_p] = []

        def keep(obj: ctypes.c_void_p) -> ctypes.c_void_p:
            held.append(obj)
            return obj

        try:
            statics = keep(self._statics())
            engine = keep(self._engine(statics, language))
            tag = ""
            try:
                lang = keep(rt.get_object(engine, _OCR_ENGINE_LANGUAGE))
                tag = rt.get_text(lang, _LANGUAGE_TAG)
            except OcrError:
                pass
            crypto = keep(rt.factory("Windows.Security.Cryptography.CryptographicBuffer", _IID_CRYPTOGRAPHIC_BUFFER_STATICS))
            raw = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
            buffer = keep(ctypes.c_void_p())
            rt.call(crypto, _CRYPTO_FROM_BYTES, ctypes.c_uint32(len(data)), raw, ctypes.byref(buffer),
                    argtypes=(ctypes.c_uint32, ctypes.POINTER(ctypes.c_ubyte), ctypes.POINTER(ctypes.c_void_p)))
            del raw
            bitmaps = keep(rt.factory("Windows.Graphics.Imaging.SoftwareBitmap", _IID_SOFTWARE_BITMAP_STATICS))
            bitmap = keep(ctypes.c_void_p())
            rt.call(bitmaps, _BITMAP_COPY_FROM_BUFFER, buffer, ctypes.c_int(_BGRA8), ctypes.c_int32(picture.width),
                    ctypes.c_int32(picture.height), ctypes.byref(bitmap),
                    argtypes=(ctypes.c_void_p, ctypes.c_int, ctypes.c_int32, ctypes.c_int32, ctypes.POINTER(ctypes.c_void_p)))
            operation = keep(ctypes.c_void_p())
            rt.call(engine, _OCR_ENGINE_RECOGNIZE, bitmap, ctypes.byref(operation),
                    argtypes=(ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)))
            rt.wait(operation, RECOGNIZE_TIMEOUT_SECS)
            result = keep(rt.get_object(operation, _ASYNC_OP_RESULTS))
            angle = None
            try:
                reference = keep(rt.get_object(result, _OCR_RESULT_ANGLE))
                if reference.value:
                    value = ctypes.c_double()
                    rt.call(reference, _REFERENCE_VALUE, ctypes.byref(value), argtypes=(ctypes.POINTER(ctypes.c_double),))
                    angle = float(value.value)
            except OcrError:
                pass
            lines_view = keep(rt.get_object(result, _OCR_RESULT_LINES))
            lines: list[OcrLine] = []
            for line in rt.vector(lines_view):
                keep(line)
                words_view = keep(rt.get_object(line, _OCR_LINE_WORDS))
                words: list[OcrWord] = []
                for word in rt.vector(words_view):
                    keep(word)
                    rect = _Rect()
                    rt.call(word, _OCR_WORD_RECT, ctypes.byref(rect), argtypes=(ctypes.POINTER(_Rect),))
                    box = (int(rect.x), int(rect.y), int(round(rect.x + rect.width)), int(round(rect.y + rect.height)))
                    words.append(OcrWord(rt.get_text(word, _OCR_WORD_TEXT), box))
                text = rt.get_text(line, _OCR_LINE_TEXT)
                lines.append(_rescale(OcrLine(text, union([w.box for w in words]), tuple(words)), factor))
            return OcrResult(tuple(lines), self.name, tag, (time.perf_counter() - started) * 1000, angle)
        finally:
            for obj in reversed(held):
                rt.release(obj)


# Tesseract, only when it is already on this PC.


def tesseract_path() -> str:
    """The tesseract program: the sidecar's setting, else PATH. "" when there is none."""
    configured = str(os.environ.get("JARVIS_COMPUTER_TESSERACT") or "").strip().strip('"')
    if configured and os.path.isfile(configured):
        return configured
    return shutil.which("tesseract") or ""


def parse_tsv(tsv: str) -> list[OcrLine]:
    """Tesseract's TSV (level 5 = one word) -> lines, in reading order."""
    order: list[tuple[str, str, str, str]] = []
    grouped: dict[tuple[str, str, str, str], list[OcrWord]] = {}
    for row in tsv.splitlines()[1:]:
        cells = row.split("\t")
        if len(cells) < 12 or cells[0] != "5":
            continue
        text = cells[11].strip()
        try:
            left, top, width, height = (int(cells[i]) for i in (6, 7, 8, 9))
            confidence = float(cells[10])
        except ValueError:
            continue
        if not text or confidence < 0:
            continue
        key = (cells[1], cells[2], cells[3], cells[4])  # page, block, paragraph, line
        if key not in grouped:
            grouped[key] = []
            order.append(key)
        grouped[key].append(OcrWord(text, (left, top, left + width, top + height)))
    return [OcrLine(" ".join(w.text for w in grouped[k]), union([w.box for w in grouped[k]]), tuple(grouped[k])) for k in order]


class TesseractOcr:
    name = "tesseract"

    def __init__(self, path: str, runner: Callable[..., Any] = subprocess.run) -> None:
        self.path = path
        self._run = runner

    def languages(self) -> list[str]:
        try:
            done = self._run([self.path, "--list-langs"], capture_output=True, timeout=TESSERACT_TIMEOUT_SECS,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except (OSError, subprocess.SubprocessError):
            return []
        out = (done.stdout or b"").decode("utf-8", "replace").splitlines()
        return [line.strip() for line in out[1:] if line.strip()]

    def recognize(self, image: Any, language: str | None = None) -> OcrResult:
        from PIL import Image

        started = time.perf_counter()
        factor = scale_for(image.width, image.height, DEFAULT_MAX_DIM)
        picture = image if factor == 1.0 else image.resize(
            (max(1, round(image.width * factor)), max(1, round(image.height * factor))), Image.LANCZOS)
        buffer = io.BytesIO()
        picture.convert("RGB").save(buffer, format="PNG")
        lang = (language or "eng").strip() or "eng"
        try:
            done = self._run([self.path, "stdin", "stdout", "-l", lang, "tsv"], input=buffer.getvalue(), capture_output=True,
                             timeout=TESSERACT_TIMEOUT_SECS, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except subprocess.TimeoutExpired as error:
            raise OcrError(f"Tesseract took longer than {TESSERACT_TIMEOUT_SECS:.0f} s.") from error
        except OSError as error:
            raise OcrUnavailable(f"Tesseract could not be started ({error}).") from error
        if done.returncode != 0:
            why = (done.stderr or b"").decode("utf-8", "replace").strip().splitlines()[-1:] or ["unknown error"]
            raise OcrError(f"Tesseract failed: {why[0][:200]}")
        lines = [_rescale(line, factor) for line in parse_tsv((done.stdout or b"").decode("utf-8", "replace"))]
        return OcrResult(tuple(lines), self.name, lang, (time.perf_counter() - started) * 1000)


# Which engine.

_windows = WindowsOcr()
_checked: tuple[Any, str] | None = None
_checked_lock = threading.Lock()


def best_engine(*, refresh: bool = False) -> tuple[Any, str]:
    """(engine, "") or (None, why there is none). The answer is kept: an engine does not come and go."""
    global _checked
    with _checked_lock:
        if _checked is not None and not refresh:
            return _checked
        reasons: list[str] = []
        if IS_WINDOWS:
            try:
                if _windows.languages():
                    _checked = (_windows, "")
                    return _checked
                reasons.append("Windows has no OCR language pack installed")
            except Exception as error:  # noqa: BLE001 - any failure here means "not this engine"
                reasons.append(f"Windows OCR could not be reached ({error})")
        else:
            reasons.append("Windows OCR exists on Windows only")
        path = tesseract_path()
        if path:
            _checked = (TesseractOcr(path), "")
            return _checked
        reasons.append("Tesseract is not installed")
        _checked = (None, "; ".join(reasons) + ".")
        return _checked
