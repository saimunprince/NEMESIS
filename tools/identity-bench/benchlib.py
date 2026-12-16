"""Shared pieces of the identity bench: the clip folder, WAV reading, memory, the machine, made sound.

Standard library and numpy only (numpy on use), so the folder and WAV code runs in tests without
the speaker model. The model itself is reached only through jarvis_voice.speaker, the app's own
module, so the bench prints a recording exactly as the app does.
"""

from __future__ import annotations

import os
import platform
import re
import statistics
import struct
import sys
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
# jarvis_voice is the engine's own package; the bench imports its speaker module from there.
if str(REPO / "jarvis-voice") not in sys.path:
    sys.path.insert(0, str(REPO / "jarvis-voice"))

RESULTS_DIR = HERE / "results"
FORMAT = "jarvis-identity-prints"
FORMAT_VERSION = 1

UNKNOWN_DIR = "_unknown"
ATTACK_DIR = "_attack"

# What the app's enrolment route takes (jarvis-voice/server.py, POST /beta/speaker/embed).
# tests/node/identity-bench.test.js reads server.py and fails when these stop matching it.
ENROL_MIN_SPEECH_SECS = 2.0
ENROL_MAX_B64 = 1_400_000
ENROL_RATE_MIN = 8000
ENROL_RATE_MAX = 48000

MB = 1024 * 1024


# ── The clip folder ──────────────────────────────────────────────────────────


def natural_key(name: str) -> list:
    """Sort key that puts clip2 before clip10. Text and number parts alternate, text first."""
    return [int(part) if index % 2 else part.lower() for index, part in enumerate(re.split(r"(\d+)", name))]


def _wavs(folder: Path) -> list[Path]:
    found = (p for p in folder.iterdir() if p.is_file() and p.suffix.lower() == ".wav" and not p.name.startswith("."))
    return sorted(found, key=lambda p: natural_key(p.name))


def _folders(folder: Path) -> list[Path]:
    return sorted((p for p in folder.iterdir() if p.is_dir() and not p.name.startswith(".")), key=lambda p: natural_key(p.name))


def _person_clips(folder: Path, kind: str, person: str, root: Path, notes: list[str]) -> list[dict]:
    """One person's clips: the loose files first, then each condition folder, each in name order."""

    def clip(condition: str, path: Path) -> dict:
        return {"set": kind, "person": person, "condition": condition, "path": path, "file": path.relative_to(root).as_posix()}

    clips = [clip("", path) for path in _wavs(folder)]
    for sub in _folders(folder):
        clips += [clip(sub.name, path) for path in _wavs(sub)]
        if _folders(sub):
            notes.append(f"{sub.relative_to(root).as_posix()}: folders inside a condition folder are not read")
    return clips


def collect_clips(root: Path) -> tuple[list[dict], list[str]]:
    """Every clip under the root, in the order score.js will see it, and notes on what was skipped.

        <root>/<person>/[<condition>/]*.wav              people to enrol
        <root>/_unknown/[<person>/[<condition>/]]*.wav   people who are not enrolled
        <root>/_attack/<person>/[<condition>/]*.wav      a recording of <person> played back
    """
    root = Path(root)
    notes: list[str] = []
    clips: list[dict] = []
    if _wavs(root):
        notes.append("WAV files directly in the root are not read: put each in its person's folder")
    special = {}
    for folder in _folders(root):
        if folder.name in (UNKNOWN_DIR, ATTACK_DIR):
            special[folder.name] = folder
        elif folder.name.startswith("_"):
            notes.append(f"{folder.name}: not read (only {UNKNOWN_DIR} and {ATTACK_DIR} start with an underscore)")
        else:
            clips += _person_clips(folder, "enrolled", folder.name, root, notes)
    if UNKNOWN_DIR in special:
        folder = special[UNKNOWN_DIR]
        clips += [{"set": "unknown", "person": "", "condition": "", "path": path, "file": path.relative_to(root).as_posix()} for path in _wavs(folder)]
        for sub in _folders(folder):
            clips += _person_clips(sub, "unknown", sub.name, root, notes)
    if ATTACK_DIR in special:
        folder = special[ATTACK_DIR]
        if _wavs(folder):
            notes.append(f"{ATTACK_DIR}: WAV files outside a person's folder are not read (whose voice is played back?)")
        for sub in _folders(folder):
            clips += _person_clips(sub, "attack", sub.name, root, notes)
    return clips, notes


# ── WAV ──────────────────────────────────────────────────────────────────────


def read_wav16(path: Path) -> tuple[bytes, int, int]:
    """A 16-bit PCM WAV -> (mono PCM bytes, sample rate, channels in the file). Stereo is averaged.

    Reads the RIFF chunks itself: plain PCM (format 1) and the "extensible" header some recorders
    write (format 0xFFFE with the PCM sub-format). Anything else raises ValueError with the reason.
    """
    raw = Path(path).read_bytes()
    if len(raw) < 12 or raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
        raise ValueError("not a WAV file")
    fmt = data = None
    pos = 12
    while pos + 8 <= len(raw):
        tag = raw[pos : pos + 4]
        size = struct.unpack_from("<I", raw, pos + 4)[0]
        body = pos + 8
        if tag == b"fmt ":
            fmt = raw[body : body + size]
        elif tag == b"data":
            # A size past the end of the file (a recording that was cut off) gives what is there.
            data = raw[body : body + size]
            break
        pos = body + size + (size & 1)
    if fmt is None or len(fmt) < 16:
        raise ValueError("no format chunk")
    if data is None:
        raise ValueError("no sound data")
    kind, channels, rate, _byte_rate, _block, bits = struct.unpack_from("<HHIIHH", fmt)
    if kind == 0xFFFE and len(fmt) >= 26:
        kind = struct.unpack_from("<H", fmt, 24)[0]
    if kind != 1 or bits != 16:
        raise ValueError("not 16-bit PCM (save it as 16-bit PCM WAV)")
    if channels < 1 or rate < 1:
        raise ValueError("bad channel count or sample rate")
    width = 2 * channels
    data = data[: len(data) - (len(data) % width)]
    if channels == 1:
        return data, rate, 1
    import numpy as np

    mono = np.frombuffer(data, dtype="<i2").reshape(-1, channels).astype("float64").mean(axis=1)
    return np.round(mono).astype("<i2").tobytes(), rate, channels


def write_wav16(path: Path, pcm: bytes, rate: int, channels: int = 1) -> None:
    """16-bit PCM bytes -> a plain WAV file (for tests and for trying the tool with made sound)."""
    import wave

    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as out:
        out.setnchannels(channels)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm)


def generated_sound(secs: float, rate: int = 16000, pitch: float = 140.0, level: float = 0.25) -> bytes:
    """A steady buzz (a pitch and its overtones) as 16-bit mono PCM. Made, not recorded.

    It is for timing and for trying the tool only: it is not a voice and says nothing about
    telling people apart.
    """
    import numpy as np

    t = np.arange(int(secs * rate), dtype="float64") / rate
    wave = np.zeros_like(t)
    harmonic = 1
    while pitch * harmonic < min(4000.0, rate / 2 - 1):
        wave += np.sin(2 * np.pi * pitch * harmonic * t) / harmonic
        harmonic += 1
    peak = float(np.max(np.abs(wave))) or 1.0
    return np.round(wave / peak * level * 32767).astype("<i2").tobytes()


# ── This process and this machine ────────────────────────────────────────────


def process_memory() -> dict[str, float]:
    """This process's memory now, in MB. {} when the system gives no reading.

    "rss" is what is in RAM now (Windows: the working set), "peak" the most it has been,
    "private" (Windows only) the memory only this process holds.
    """
    try:
        if sys.platform == "win32":
            import ctypes
            from ctypes import wintypes

            class Counters(ctypes.Structure):
                _fields_ = [
                    ("cb", wintypes.DWORD),
                    ("PageFaultCount", wintypes.DWORD),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                    ("PrivateUsage", ctypes.c_size_t),
                ]

            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel32.GetCurrentProcess.restype = wintypes.HANDLE
            read = kernel32.K32GetProcessMemoryInfo
            read.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
            read.restype = wintypes.BOOL
            counters = Counters()
            counters.cb = ctypes.sizeof(Counters)
            if not read(kernel32.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
                return {}
            return {
                "rss": round(counters.WorkingSetSize / MB, 1),
                "peak": round(counters.PeakWorkingSetSize / MB, 1),
                "private": round(counters.PrivateUsage / MB, 1),
            }
        status = Path("/proc/self/status")
        if status.is_file():
            fields = dict(line.split(":", 1) for line in status.read_text(encoding="utf-8").splitlines() if ":" in line)
            out = {}
            for key, name in (("rss", "VmRSS"), ("peak", "VmHWM")):
                if name in fields:
                    out[key] = round(int(fields[name].split()[0]) / 1024, 1)
            return out
        import resource

        # macOS gives only the peak, in bytes.
        return {"peak": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / MB, 1)}
    except Exception:  # noqa: BLE001 - a missing reading must not stop a measurement
        return {}


def cpu_name() -> str:
    """The processor as its maker names it, or what Python knows of it."""
    try:
        if sys.platform == "win32":
            import winreg

            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
                return str(winreg.QueryValueEx(key, "ProcessorNameString")[0]).strip()
        info = Path("/proc/cpuinfo")
        if info.is_file():
            for line in info.read_text(encoding="utf-8", errors="replace").splitlines():
                if line.lower().startswith("model name"):
                    return line.split(":", 1)[1].strip()
    except Exception:  # noqa: BLE001
        pass
    return platform.processor() or platform.machine()


def system_name() -> str:
    """The operating system with its version, e.g. "Windows 11 Professional (10.0.26100)"."""
    release, version = platform.release(), platform.version()
    if sys.platform == "win32":
        # Older Pythons call Windows 11 "10"; the build number tells them apart.
        build = version.split(".")[2] if version.count(".") >= 2 else ""
        if release == "10" and build.isdigit() and int(build) >= 22000:
            release = "11"
        try:
            release = f"{release} {platform.win32_edition()}"
        except Exception:  # noqa: BLE001
            pass
    return f"{platform.system()} {release} ({version})"


def machine() -> dict[str, Any]:
    return {
        "cpu": cpu_name(),
        "logical_cpus": os.cpu_count() or 0,
        "system": system_name(),
        "arch": platform.machine(),
        "python": platform.python_version(),
    }


def middle(values: list[float], digits: int = 1) -> dict[str, Any]:
    """The median of several runs with their spread: {"median", "min", "max", "n"}."""
    if not values:
        return {"median": None, "min": None, "max": None, "n": 0}
    return {
        "median": round(statistics.median(values), digits),
        "min": round(min(values), digits),
        "max": round(max(values), digits),
        "n": len(values),
    }
