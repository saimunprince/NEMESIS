"""Written from docs/cleanroom/wake-word.md (clean-room, 24 Dec 2026).

Jarvis's wake word listener. Electron's main process starts this script (main.js
``startWakeWord``) and reads its stdout: one JSON object per line, ``INFO``, ``ERROR`` or
``WAKE_WORD``. Hearing happens on this PC only: a sherpa-onnx keyword spotter runs on 16 kHz
mono microphone audio and nothing is sent anywhere.

The old online path (a cloud recognizer reached through the ``speech_recognition`` package with
that library's shared test key) has been removed on the owner's decision (spec W-1, LIC-12).
``--mode online`` is still understood, so a caller that asks for it gets a clear
``DEPENDENCY_MISSING`` error and exit code 1 instead of a silent fallback.

Command line (each flag also has an environment fallback, see ``choose_mode``):
  --name NAME         the character's name (first word, 3+ letters); may be repeated
  --models-dir DIR    offline models folder            (JARVIS_OFFLINE_MODELS)
  --extra-site A;B    folders appended to sys.path before audio/model imports
  --mode MODE         auto | offline | online          (JARVIS_WAKE_MODE, default auto)
  --parent-pid PID    leave when this process is gone  (JARVIS_WAKE_PARENT_PID)
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time

IS_WINDOWS = os.name == "nt"
IS_LINUX = sys.platform.startswith("linux")


# ── Output ────────────────────────────────────────────────────────────────────


def emit(obj):
    """Write one protocol message as a single JSON line and flush it straight away."""
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def _info(msg):
    emit({"type": "INFO", "msg": msg})


def _error(msg):
    emit({"type": "ERROR", "msg": msg})


# ── Command line ──────────────────────────────────────────────────────────────


def _flag(argv, name):
    """The word after the first `name` in argv, or None when the flag is absent or comes last."""
    argv = list(argv)
    if name not in argv:
        return None
    at = argv.index(name) + 1
    return argv[at] if at < len(argv) else None


def _names_from(argv):
    """Every `--name` value, reduced to its first word in lower case, kept when 3+ letters long."""
    found = set()
    argv = list(argv)
    for i, word in enumerate(argv):
        if word != "--name" or i + 1 >= len(argv):
            continue
        parts = str(argv[i + 1]).split()
        if parts and len(parts[0]) >= 3:
            found.add(parts[0].lower())
    return found


CUSTOM_NAMES = _names_from(sys.argv[1:])


def _models_dir(argv, environ):
    given = _flag(argv, "--models-dir")
    return given if given is not None else environ.get("JARVIS_OFFLINE_MODELS", "")


def _add_extra_site(argv):
    """Append the --extra-site folders that exist (never in front: the runtime's own packages win)."""
    raw = _flag(argv, "--extra-site")
    if not raw:
        return
    for folder in raw.split(os.pathsep):
        folder = folder.strip()
        if folder and os.path.isdir(folder) and folder not in sys.path:
            sys.path.append(folder)


# ── Text matching ─────────────────────────────────────────────────────────────
# Kept for callers and tests that check a transcript for the wake word. Mishearings of "Jarvis"
# that real speech recognizers produce are listed one by one; ordinary English words never are.

WAKE_WORD_VARIANTS = {"jarvis", "jarvisk", "jarviss", "stonik", "stdonic", "stonnick"}


def _close_to_name(heard, name):
    if heard == name:
        return True
    if len(name) < 4 or len(heard) < 4:
        return False
    return abs(len(heard) - len(name)) <= 1 and heard.startswith(name[:4])


def is_wake_word(word):
    heard = str(word).strip().lower()
    if not heard:
        return False
    if any(_close_to_name(heard, name) for name in CUSTOM_NAMES):
        return True
    return heard in WAKE_WORD_VARIANTS


def find_trigger_word(words):
    for word in words:
        if is_wake_word(word):
            return word
    return None


def split_wake_text(text):
    """(wake word as heard, the other words) - the wake word is taken out by its position."""
    words = text.split()
    for at, word in enumerate(words):
        if is_wake_word(word):
            return word, " ".join(words[:at] + words[at + 1:])
    return None, text.strip()


# ── Offline model ─────────────────────────────────────────────────────────────

KWS_DIR = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01"
_ONNX_TAIL = "-epoch-12-avg-2-chunk-16-left-64.int8.onnx"
KWS_FILES = {
    "encoder": "encoder" + _ONNX_TAIL,
    "decoder": "decoder" + _ONNX_TAIL,
    "joiner": "joiner" + _ONNX_TAIL,
    "tokens": "tokens.txt",
    "bpe": "bpe.model",
}
SAMPLE_RATE = 16000
CHUNK = SAMPLE_RATE // 10          # 100 ms of audio per microphone read

NAME_MIN_LETTERS = 5               # shorter names fire on everyday words
BASE_KEYWORDS = [
    ("HEY JARVIS", 1.5, 0.20),
    ("OK JARVIS", 1.5, 0.20),
    ("JARVIS", 1.0, 0.25),
]
NAME_BOOST, NAME_THRESHOLD = 1.0, 0.25
SPOTTER_SCORE, SPOTTER_THRESHOLD = 1.0, 0.25


def find_kws_model(models_dir):
    """Absolute paths of the spotter's five files, or None if the folder or any file is missing."""
    if not models_dir:
        return None
    folder = os.path.join(models_dir, KWS_DIR)
    paths = {key: os.path.abspath(os.path.join(folder, name)) for key, name in KWS_FILES.items()}
    if not all(os.path.isfile(p) for p in paths.values()):
        return None
    return paths


def keyword_phrases(names):
    """[(PHRASE, boost, threshold)]: the three Jarvis phrases, then names the model can spell."""
    phrases = list(BASE_KEYWORDS)
    have = {p for p, _b, _t in phrases}
    for name in sorted(names):
        upper = str(name).upper()
        if upper in have or len(upper) < NAME_MIN_LETTERS:
            continue
        if not (upper.isascii() and upper.isalpha()):
            continue
        phrases.append((upper, NAME_BOOST, NAME_THRESHOLD))
        have.add(upper)
    return phrases


# The keyword file must be written in the model's own word pieces. The runtime has no
# sentencepiece package, so the piece table is read from bpe.model (a protobuf) by hand.

def _varint(buf, pos):
    value = shift = 0
    while True:
        if pos >= len(buf):
            raise ValueError("bpe.model ends inside a number")
        byte = buf[pos]
        pos += 1
        value |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return value, pos
        shift += 7


def _fields(buf):
    """Yield (field number, wire type, value) for one protobuf message; value is int or bytes."""
    pos = 0
    while pos < len(buf):
        key, pos = _varint(buf, pos)
        number, wire = key >> 3, key & 7
        if wire == 0:
            value, pos = _varint(buf, pos)
        elif wire == 1:
            value, pos = buf[pos:pos + 8], pos + 8
        elif wire == 2:
            size, pos = _varint(buf, pos)
            value, pos = buf[pos:pos + size], pos + size
        elif wire == 5:
            value, pos = buf[pos:pos + 4], pos + 4
        else:
            raise ValueError(f"bpe.model uses protobuf wire type {wire}, which this reader does not know")
        yield number, wire, value


def load_bpe(path):
    """{piece: score} for the normal pieces of a unigram sentencepiece model."""
    import struct

    with open(path, "rb") as handle:
        data = handle.read()
    vocab = {}
    for number, wire, value in _fields(data):
        if number == 2 and wire == 2:
            for sub, sub_wire, sub_value in _fields(value):
                if sub == 3 and sub_wire == 0 and sub_value != 1:
                    raise ValueError(f"bpe.model is not a unigram model (model type {sub_value})")
        elif number == 1 and wire == 2:
            text, score, kind = None, 0.0, 1
            for sub, sub_wire, sub_value in _fields(value):
                if sub == 1 and sub_wire == 2:
                    text = bytes(sub_value).decode("utf-8")
                elif sub == 2 and sub_wire == 5:
                    score = struct.unpack("<f", sub_value)[0]
                elif sub == 3 and sub_wire == 0:
                    kind = sub_value
            if text is not None and kind == 1:
                vocab[text] = score
    return vocab


def encode_bpe(text, vocab):
    """Split text into the pieces with the best total score (Viterbi); None if it cannot be split."""
    joined = "\u2581" + "\u2581".join(str(text).upper().split())
    longest = max((len(p) for p in vocab), default=0)
    size = len(joined)
    # best[end] = (total score, start of the last piece) for the best split of joined[:end]
    best = [None] * (size + 1)
    best[0] = (0.0, -1)
    for start in range(size):
        if best[start] is None:
            continue
        base = best[start][0]
        for end in range(start + 1, min(size, start + longest) + 1):
            score = vocab.get(joined[start:end])
            if score is None:
                continue
            total = base + score
            if best[end] is None or total > best[end][0]:
                best[end] = (total, start)
    if best[size] is None:
        return None
    pieces, end = [], size
    while end > 0:
        start = best[end][1]
        pieces.append(joined[start:end])
        end = start
    pieces.reverse()
    return pieces


def keywords_text(phrases, vocab):
    lines = []
    for phrase, boost, threshold in phrases:
        pieces = encode_bpe(phrase, vocab)
        if not pieces:
            continue
        label = phrase.replace(" ", "_")
        lines.append(f"{' '.join(pieces)} :{boost} #{threshold} @{label}\n")
    return "".join(lines)


def write_keywords_file(model, names):
    """Write the keyword list to a fresh temp file and return its path (the caller deletes it)."""
    text = keywords_text(keyword_phrases(names), load_bpe(model["bpe"]))
    fd, path = tempfile.mkstemp(prefix="jarvis-wake-", suffix=".txt")
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(text)
    return path


def make_spotter(model, keywords_file, num_threads=1):
    import sherpa_onnx

    return sherpa_onnx.KeywordSpotter(
        tokens=model["tokens"],
        encoder=model["encoder"],
        decoder=model["decoder"],
        joiner=model["joiner"],
        keywords_file=keywords_file,
        num_threads=num_threads,
        sample_rate=SAMPLE_RATE,
        max_active_paths=4,
        keywords_score=SPOTTER_SCORE,
        keywords_threshold=SPOTTER_THRESHOLD,
        num_trailing_blanks=1,
        provider="cpu",
    )


def feed(spotter, stream, samples):
    """Give the spotter more audio; return the keywords it fired, in order."""
    stream.accept_waveform(SAMPLE_RATE, samples)
    fired = []
    while spotter.is_ready(stream):
        spotter.decode_stream(stream)
        found = spotter.get_result(stream)
        if found:
            fired.append(found)
            spotter.reset_stream(stream)
    return fired


def _hush(count):
    """Near-silence: tiny alternating values (exact zeros are not what a real mic gives)."""
    import numpy as np

    quiet = np.full(count, 1e-4, dtype=np.float32)
    quiet[1::2] = -1e-4
    return quiet


def spot_samples(spotter, samples, chunk=1600, keywords=None):
    """Run a whole clip through a new stream, padded with quiet before and after; return the hits."""
    import numpy as np

    stream = spotter.create_stream(keywords) if keywords is not None else spotter.create_stream()
    clip = np.concatenate([
        _hush(int(SAMPLE_RATE * 0.3)),
        np.asarray(samples, dtype=np.float32),
        _hush(SAMPLE_RATE),
    ])
    hits = []
    for at in range(0, len(clip), chunk):
        hits.extend(feed(spotter, stream, clip[at:at + chunk]))
    return hits


# ── Microphone ────────────────────────────────────────────────────────────────

SILENT_SECS = 3.0
SILENT_MSG = (
    "MICROPHONE_SILENT: the microphone delivers nothing but digital silence, so the wake word "
    "cannot hear you. On a Mac, allow Jarvis under System Settings > Privacy & Security > "
    "Microphone; elsewhere check that the input device is not muted."
)

_RECORDERS = set()                 # live recorder processes, killed if the app disappears


def _report_silence():
    emit({"type": "ERROR", "msg": SILENT_MSG})


class SilenceWatch:
    """Says once when a stream has given only exact zeros for SILENT_SECS (refused permission)."""

    def __init__(self, rate, report=None):
        self.limit = int(rate * SILENT_SECS)
        self.report = report
        self.zeros = 0
        self.finished = False

    def feed(self, data):
        if self.finished or not data:
            return
        if bytes(data).strip(b"\x00"):
            self.finished = True        # real sound: the permission is fine
            return
        self.zeros += len(data) // 2
        if self.zeros >= self.limit:
            self.finished = True
            (self.report or _report_silence)()


def have_pyaudio():
    try:
        import pyaudio  # noqa: F401
    except (ImportError, OSError):
        return False
    return True


def have_sounddevice():
    try:
        import sounddevice  # noqa: F401
    except (ImportError, OSError):   # OSError: the PortAudio library itself is missing
        return False
    return True


def mic_recorder_command(rate, which=None):
    """A Linux recorder that writes raw 16-bit mono samples to stdout, or None."""
    if not IS_LINUX:
        return None
    which = which or shutil.which
    r = str(rate)
    for command in (
        ["pw-record", "--rate", r, "--channels", "1", "--format", "s16", "--raw", "-"],
        ["parecord", "--raw", "--format=s16le", f"--rate={r}", "--channels=1"],
        ["arecord", "-q", "-t", "raw", "-f", "S16_LE", "-r", r, "-c", "1"],
    ):
        if which(command[0]):
            return command
    return None


def mic_problem():
    """None when some microphone reader works here, else what to install."""
    if have_pyaudio() or have_sounddevice() or mic_recorder_command(SAMPLE_RATE):
        return None
    if IS_LINUX:
        return ("No way to read the microphone: install PyAudio, or one of the recorders "
                "pw-record (PipeWire), parecord (PulseAudio) or arecord (ALSA).")
    return ("No way to read the microphone: install PyAudio or sounddevice with "
            "node tools/setup-runtimes.js wake")


class PyAudioMic:
    def __init__(self, rate, chunk):
        import pyaudio

        self._pa = pyaudio.PyAudio()
        try:
            self._stream = self._pa.open(format=pyaudio.paInt16, channels=1, rate=rate,
                                         input=True, frames_per_buffer=chunk)
        except Exception:
            self._pa.terminate()
            raise

    def read(self, samples, exception_on_overflow=False):
        return self._stream.read(samples, exception_on_overflow=exception_on_overflow)

    def close(self):
        for step in (self._stream.stop_stream, self._stream.close, self._pa.terminate):
            try:
                step()
            except Exception:  # noqa: BLE001 - closing a device that is already gone
                pass


class SoundDeviceMic:
    def __init__(self, rate, chunk, module=None):
        if module is None:
            import sounddevice as module
        self._stream = module.RawInputStream(samplerate=rate, channels=1, dtype="int16", blocksize=chunk)
        try:
            self._stream.start()
        except Exception:
            self._stream.close()
            raise
        self._silence = SilenceWatch(rate)

    def read(self, samples, exception_on_overflow=False):
        data, _overflowed = self._stream.read(samples)
        data = bytes(data)
        self._silence.feed(data)
        return data

    def close(self):
        for step in (self._stream.stop, self._stream.close):
            try:
                step()
            except Exception:  # noqa: BLE001
                pass


class PipeMic:
    """Microphone audio from a recorder program's stdout."""

    def __init__(self, command, rate):
        self.rate = rate
        self._proc = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL)
        _RECORDERS.add(self._proc)

    def read(self, samples, exception_on_overflow=False):
        want = 2 * samples
        got = bytearray()
        while len(got) < want:
            part = self._proc.stdout.read(want - len(got))
            if not part:
                raise OSError("the microphone recorder stopped sending audio")
            got += part
        return bytes(got)

    def close(self):
        proc = self._proc
        _RECORDERS.discard(proc)
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
        if proc.stdout:
            proc.stdout.close()


def open_mic(rate, chunk):
    """A microphone reader: PyAudio, then sounddevice, then (Linux) a recorder pipe."""
    if have_pyaudio():
        return PyAudioMic(rate, chunk)
    if have_sounddevice():
        try:
            return SoundDeviceMic(rate, chunk)
        except Exception as err:  # noqa: BLE001
            command = mic_recorder_command(rate)
            if not command:
                raise OSError(f"sounddevice could not open the microphone: {err}") from err
            return PipeMic(command, rate)
    command = mic_recorder_command(rate)
    if command:
        return PipeMic(command, rate)
    raise OSError(mic_problem() or "no microphone reader is available")


def _mic_error(err):
    return f"MICROPHONE_ERROR: {err}. Connect a microphone (and allow access to it), then turn the wake word on again."


# ── Mode choice ───────────────────────────────────────────────────────────────

ONLINE_REASON = "online mode requested"
READY_REASON = "offline model ready"


def offline_problem(models_dir):
    """None when the offline listener can start, else why not."""
    if find_kws_model(models_dir) is None:
        if not models_dir:
            return ("The offline wake word model was not found: no models folder was given "
                    "(--models-dir or JARVIS_OFFLINE_MODELS).")
        return f"The offline wake word model was not found in {os.path.join(models_dir, KWS_DIR)}."
    try:
        import numpy  # noqa: F401
        import sherpa_onnx  # noqa: F401
    except (ImportError, OSError) as err:
        return f"sherpa-onnx (with numpy) cannot be loaded in this Python: {err}"
    return mic_problem()


def choose_mode(argv, environ):
    """(mode, reason). Only an explicit request gives "online"; auto behaves exactly like offline."""
    wanted = _flag(argv, "--mode")
    if wanted is None:
        wanted = environ.get("JARVIS_WAKE_MODE", "")
    wanted = (wanted or "auto").strip().lower()
    if wanted == "online":
        return "online", ONLINE_REASON
    problem = offline_problem(_models_dir(argv, environ))
    return "offline", problem if problem is not None else READY_REASON


# ── Listening ─────────────────────────────────────────────────────────────────


def _spoken_list(items):
    if len(items) < 2:
        return "".join(items)
    return ", ".join(items[:-1]) + " or " + items[-1]


def _start_notes(names):
    phrases = {p for p, _b, _t in keyword_phrases(names)}
    heard = [p.title() for p, _b, _t in keyword_phrases(names) if p != "OK JARVIS"]
    _info(f"Listening offline for {_spoken_list(heard)}.")
    unspottable = sorted(n.capitalize() for n in names if n.upper() not in phrases)
    if unspottable:
        _info(f"{', '.join(unspottable)} cannot be spotted offline (a name needs at least "
              f"{NAME_MIN_LETTERS} English letters); say \"Hey Jarvis\" instead.")


def listen_offline(models_dir):
    import numpy as np

    model = find_kws_model(models_dir)
    if model is None:
        _error("OFFLINE_WAKE_UNAVAILABLE: " + (offline_problem(models_dir) or "the model was not found"))
        sys.exit(1)
    names = set(CUSTOM_NAMES)
    keywords_file = write_keywords_file(model, names)
    try:
        spotter = make_spotter(model, keywords_file)
    finally:
        # The file holds the user's name; the spotter has read it, so it goes now.
        try:
            os.remove(keywords_file)
        except OSError:
            pass

    try:
        mic = open_mic(SAMPLE_RATE, CHUNK)
    except Exception as err:  # noqa: BLE001 - any failure to open is a microphone problem
        _error(_mic_error(err))
        sys.exit(1)

    try:
        _start_notes(names)
        stream = spotter.create_stream()
        while True:
            try:
                data = mic.read(CHUNK, exception_on_overflow=False)
            except OSError as err:
                _error(_mic_error(err))
                sys.exit(1)
            samples = np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0
            for hit in feed(spotter, stream, samples):
                emit({"type": "WAKE_WORD", "text": hit.replace("_", " ").lower(),
                      "command": "", "mode": "offline"})
    finally:
        mic.close()


# ── Parent watch ──────────────────────────────────────────────────────────────
# The listener holds the microphone. If the app dies without stopping it, it must not stay
# behind listening: it checks the app's process and leaves when it is gone.

PARENT_POLL_SECS = 2.0
_SYNCHRONIZE = 0x00100000
_WAIT_TIMEOUT = 0x102


class _ProcessHandle:
    """A Windows handle kept open on the parent, so a reused pid cannot pass for it."""

    def __init__(self, handle):
        self.handle = handle


def _kernel32():
    import ctypes
    from ctypes import wintypes

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.OpenProcess.restype = wintypes.HANDLE
    k32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    k32.WaitForSingleObject.restype = wintypes.DWORD
    k32.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    return k32


def open_parent(pid):
    if not pid or pid <= 0:
        return None
    if IS_WINDOWS:
        return _ProcessHandle(_kernel32().OpenProcess(_SYNCHRONIZE, False, int(pid)) or None)
    return int(pid)


def parent_alive(parent):
    if parent is None:
        return True
    if isinstance(parent, _ProcessHandle):
        if not parent.handle:
            return False                # could not be opened: treated as gone
        return _kernel32().WaitForSingleObject(parent.handle, 0) == _WAIT_TIMEOUT
    try:
        os.kill(parent, 0)
    except PermissionError:
        return True                     # exists, owned by someone else
    except OSError:
        return False
    return not _is_zombie(parent)


def _is_zombie(pid):
    """A process that has ended but was never collected by its parent still answers a signal.
    It holds nothing (no microphone, no app), so it counts as gone. Where there is no /proc the
    answer is "no", as before."""
    try:
        with open(f"/proc/{int(pid)}/stat", "rb") as stat:
            text = stat.read().decode("ascii", "replace")
    except (OSError, ValueError):
        return False
    state = text.rpartition(")")[2].split()
    return bool(state) and state[0] in ("Z", "X")


def _leave():
    for proc in list(_RECORDERS):
        try:
            proc.kill()
            proc.wait(timeout=1)        # collect it, so it is not left as a dead entry
        except Exception:  # noqa: BLE001
            pass
    os._exit(0)


def watch_parent(pid, poll_s=PARENT_POLL_SECS, on_gone=None):
    parent = open_parent(pid)
    if parent is None:
        return None
    done = on_gone or _leave

    def watch():
        while parent_alive(parent):
            time.sleep(poll_s)
        done()

    thread = threading.Thread(target=watch, name="wake-parent-watch", daemon=True)
    thread.start()
    return thread


def _parent_pid(argv, environ):
    raw = _flag(argv, "--parent-pid")
    if raw is None:
        raw = environ.get("JARVIS_WAKE_PARENT_PID", "")
    try:
        return int(str(raw).strip())
    except ValueError:
        return 0


# ── Entry point ───────────────────────────────────────────────────────────────


def main(argv):
    argv = list(argv)
    _add_extra_site(argv)
    watch_parent(_parent_pid(argv, os.environ))
    mode, reason = choose_mode(argv, os.environ)
    if mode == "online":
        _error("DEPENDENCY_MISSING: online recognition is not part of this build; "
               "use --mode offline with the offline speech pack.")
        sys.exit(1)
    if reason != READY_REASON:
        _error(f"OFFLINE_WAKE_UNAVAILABLE: {reason}")
        sys.exit(1)
    listen_offline(_models_dir(argv, os.environ))


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except KeyboardInterrupt:
        sys.exit(0)
