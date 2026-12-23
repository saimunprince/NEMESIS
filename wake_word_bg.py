"""
Jarvis Wake Word Detector — Background Process
Listens for the character's own name (and for "Jarvis") and emits JSON events
to stdout. Spawned by Electron main.js as a child process.

Usage: wake_word_bg.py [--name "Ayesha"] [--models-dir DIR] [--extra-site DIR]
                       [--mode auto|offline|online] [--parent-pid PID]

--name        is the name the user gave their character (onboarding's "Their name"
              step). It arrives on argv so this script needs no settings file of its
              own; main.js restarts the process when the name changes.
--models-dir  the offline speech models folder (the offline speech pack in the app's
              data folder; voice-runtime/models/offline in a development tree). When
              the keyword-spotting model is in it and sherpa-onnx can be imported,
              the wake word runs fully offline.
--extra-site  site-packages folders appended to sys.path, separated by os.pathsep
              (main.js passes the offline speech pack's, which has sherpa-onnx, and
              the wake runtime's, which has PyAudio).
--mode        auto (default) or offline: offline, and an error when the offline model
              cannot start. online: SpeechRecognition's Google recognizer; only on an
              explicit request (development), never chosen by itself and never passed
              by the app (licence clean-up: the library's built-in key is for testing,
              and its FLAC programs are GPL and are not in the installer).
              The JARVIS_WAKE_MODE environment variable does the same.
--parent-pid  the app's process id. When that process is gone (crash, Task Manager)
              this listener closes the microphone and exits, so it never stays behind
              holding the microphone.

Output protocol (one JSON object per line on stdout):
  {"type": "INFO",  "msg": "..."}
  {"type": "ERROR", "msg": "..."}
  {"type": "WAKE_WORD", "text": "hey jarvis", "command": "...", "mode": "offline"|"online"}
"""

import json
import os
import struct
import sys
import tempfile
import threading
import time


def emit(obj: dict) -> None:
    print(json.dumps(obj))
    sys.stdout.flush()


def _arg(argv, flag: str, default: str = "") -> str:
    for index, arg in enumerate(argv):
        if arg == flag and index + 1 < len(argv):
            return argv[index + 1]
    return default


# ── Parent watch ─────────────────────────────────────────────────────────────
# The app stops this process on quit. If the app dies without doing that (crash, kill),
# nobody else will: this watch ends the listener so the microphone is released.

PARENT_POLL_SECS = 2.0
_recorders: list = []  # recorder child processes (PipeMic) to stop before leaving


def open_parent(pid: int):
    """A reference to the parent process for parent_alive(), or None for "do not watch"."""
    if not pid or pid <= 0:
        return None
    if os.name == "nt":
        import ctypes

        # SYNCHRONIZE only. The handle is opened once, so a reused pid cannot fool the check.
        return ("handle", ctypes.windll.kernel32.OpenProcess(0x00100000, False, pid) or None)
    return ("pid", pid)


def parent_alive(parent) -> bool:
    if parent is None:
        return True
    kind, value = parent
    if value is None:
        return False
    if kind == "handle":
        import ctypes

        return ctypes.windll.kernel32.WaitForSingleObject(value, 0) == 0x102  # WAIT_TIMEOUT: still running
    try:
        os.kill(value, 0)
        return True
    except PermissionError:
        return True  # it exists, we just may not signal it
    except OSError:
        return False


def stop_recorders() -> None:
    for proc in list(_recorders):
        try:
            proc.kill()
        except Exception:
            pass  # already gone


def _leave() -> None:
    stop_recorders()
    os._exit(0)


def watch_parent(pid: int, poll_s: float = PARENT_POLL_SECS, on_gone=_leave):
    """Start a daemon thread that calls on_gone once the parent process is gone. None = not watching."""
    parent = open_parent(pid)
    if parent is None:
        return None

    def run() -> None:
        while parent_alive(parent):
            time.sleep(poll_s)
        on_gone()

    thread = threading.Thread(target=run, name="parent-watch", daemon=True)
    thread.start()
    return thread


def _parent_pid(argv, environ) -> int:
    try:
        return int(_arg(argv, "--parent-pid") or environ.get("JARVIS_WAKE_PARENT_PID") or 0)
    except ValueError:
        return 0


# ── Fuzzy Wake Word Matching (online path) ───────────────────────────────────
# Google Speech API sometimes mis-hears the wake word as a near spelling. Only
# spellings that are not ordinary English words are listed: a dictionary word
# here ("sonic", "chronic", "stink", ...) or a suffix rule (once: anything ending
# in "nic" / "nick", so "panic", "clinic" and "picnic" woke the assistant) fires
# on everyday speech.
WAKE_WORD_VARIANTS = {
    "jarvis", "jarvisk", "jarviss", "stonik", "stdonic", "stonnick",
}


# ── The name the user gave their character ───────────────────────────────────
#
# A character the user named themselves should answer to that name: saying
# "Ayesha?" out loud is the whole point. The name comes in on argv (--name), so
# there is no settings file to read here and no way for a bad value to do
# anything but fail to match.
#
# Only the FIRST word of the name is used (people call each other by the first
# name), and anything under three letters is dropped: a two-letter word turns up
# so often in ordinary speech that the detector would fire all day.
def _custom_names(argv) -> set:
    names = set()
    for index, arg in enumerate(argv):
        if arg != "--name" or index + 1 >= len(argv):
            continue
        parts = argv[index + 1].strip().split()
        first = parts[0].lower() if parts else ""
        if len(first) >= 3:
            names.add(first)
    return names


CUSTOM_NAMES = _custom_names(sys.argv[1:])


def _is_custom_name(w: str) -> bool:
    for name in CUSTOM_NAMES:
        if w == name:
            return True
        # Speech-to-text drops or adds a letter at the end of a name often
        # enough ("ayesha" -> "ayeshaa", "ayesh") that a little slack is worth
        # it — but only on names of four letters or more, only one letter
        # either way, and only for a heard word that itself starts with the
        # name's first four letters. Shorter words never match: "the" is not
        # "Theo", "an" / "and" are not "Anna" / "Andy", "theory" is not "Theo".
        if (
            len(name) >= 4
            and len(w) >= 4
            and abs(len(w) - len(name)) <= 1
            and w.startswith(name[:4])
        ):
            return True
    return False


# Primary check: the character's own name, then "Jarvis" and the spellings it
# is mis-heard as.
def is_wake_word(word: str) -> bool:
    w = word.lower().strip()
    if _is_custom_name(w):
        return True
    return w in WAKE_WORD_VARIANTS


def find_trigger_word(words: list) -> str | None:
    """Find the trigger word from a list of words. Returns the word or None."""
    for word in words:
        if is_wake_word(word):
            return word
    return None


def split_wake_text(text: str) -> tuple:
    """(trigger word or None, the text without that word). The word is removed by
    position, never by substring: "can anna open it" must not lose the "an" of "can"."""
    words = text.split()
    for index, word in enumerate(words):
        if is_wake_word(word):
            return word, " ".join(words[:index] + words[index + 1:])
    return None, text.strip()


# ── Offline keyword spotting (sherpa-onnx) ───────────────────────────────────
#
# A 3.3M-parameter streaming zipformer trained on GigaSpeech. It only listens
# for the phrases in its keywords file, so it never transcribes anything else
# and nothing leaves the PC. The keywords have to be written in the model's
# own BPE pieces; sherpa-onnx's text2token needs the sentencepiece package,
# which the runtime does not ship, so the (small, unigram) bpe.model is read
# here directly.

KWS_DIR = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01"
KWS_FILES = {
    "encoder": "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
    "decoder": "decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
    "joiner": "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
    "tokens": "tokens.txt",
    "bpe": "bpe.model",
}
SAMPLE_RATE = 16000

# Tuning. The boost (":") makes a keyword easier to keep alive in the beam
# search, the threshold ("#") is the probability a keyword needs to fire.
# A bare "JARVIS" is short, so it gets a higher bar than "HEY JARVIS".
# Checked (Dec 2026) against piper-voiced phrases at 0.9x-1.2x speed: every
# "hey/ok Jarvis" and "Jarvis, ..." fired (45/45 with room noise around the
# phrase); sentences full of near misses (Travis, Marvin, jars, harvest,
# jarring) fired nothing. Raising the boost or num_trailing_blanks only lost
# hits. The character's name is weaker: a short name like "Maya" fired on
# "mayor"/"mayo" at every threshold tried, so only names of five letters or
# more are spotted offline, and even those are caught less reliably than
# "Jarvis" (a piper "Ayesha" fired about half the time).
KWS_DEFAULT_SCORE = 1.0
KWS_DEFAULT_THRESHOLD = 0.25
BASE_KEYWORDS = [
    # (phrase, boost, threshold)
    ("HEY JARVIS", 1.5, 0.20),
    ("OK JARVIS", 1.5, 0.20),
    ("JARVIS", 1.0, 0.25),
]
NAME_BOOST, NAME_THRESHOLD = 1.0, 0.25
NAME_MIN_LETTERS = 5


def find_kws_model(models_dir: str) -> dict | None:
    """Absolute paths of the keyword-spotting model files, or None if any is missing."""
    if not models_dir:
        return None
    root = os.path.join(models_dir, KWS_DIR)
    paths = {key: os.path.join(root, name) for key, name in KWS_FILES.items()}
    return paths if all(os.path.isfile(p) for p in paths.values()) else None


def _varint(buf: bytes, i: int) -> tuple:
    result = shift = 0
    while True:
        byte = buf[i]
        i += 1
        result |= (byte & 0x7F) << shift
        shift += 7
        if byte < 0x80:
            return result, i


def _proto_fields(buf: bytes):
    """(field number, wire type, value) of one protobuf message, enough for a sentencepiece ModelProto."""
    i = 0
    while i < len(buf):
        key, i = _varint(buf, i)
        field, wire = key >> 3, key & 7
        if wire == 0:
            value, i = _varint(buf, i)
        elif wire == 1:
            value, i = buf[i:i + 8], i + 8
        elif wire == 5:
            value, i = buf[i:i + 4], i + 4
        elif wire == 2:
            size, i = _varint(buf, i)
            value, i = buf[i:i + size], i + size
        else:
            raise ValueError(f"unsupported protobuf wire type {wire}")
        yield field, wire, value


def load_bpe(path: str) -> dict:
    """The normal pieces of a sentencepiece unigram model and their log-probabilities."""
    with open(path, "rb") as f:
        data = f.read()
    vocab = {}
    for field, _wire, value in _proto_fields(data):
        if field == 2:  # trainer_spec: refuse anything but a unigram model
            for sub, _w, v in _proto_fields(value):
                if sub == 3 and v != 1:
                    raise ValueError("bpe.model is not a unigram sentencepiece model")
        if field != 1:  # pieces
            continue
        piece, score, kind = None, 0.0, 1
        for sub, _w, v in _proto_fields(value):
            if sub == 1:
                piece = v.decode("utf-8")
            elif sub == 2:
                score = struct.unpack("<f", v)[0]
            elif sub == 3:
                kind = v
        if piece and kind == 1:
            vocab[piece] = score
    return vocab


def encode_bpe(text: str, vocab: dict) -> list | None:
    """Best-scoring split of `text` into pieces (sentencepiece's Viterbi). None if a letter has no piece."""
    s = "▁" + "▁".join(text.upper().split())
    longest = max(len(p) for p in vocab)
    best = [(float("-inf"), -1)] * (len(s) + 1)
    best[0] = (0.0, 0)
    for end in range(1, len(s) + 1):
        for start in range(max(0, end - longest), end):
            piece = s[start:end]
            if piece in vocab and best[start][0] != float("-inf"):
                score = best[start][0] + vocab[piece]
                if score > best[end][0]:
                    best[end] = (score, start)
    if best[-1][0] == float("-inf"):
        return None
    pieces, end = [], len(s)
    while end > 0:
        start = best[end][1]
        pieces.append(s[start:end])
        end = start
    return pieces[::-1]


def keyword_phrases(names) -> list:
    """(phrase, boost, threshold) for "Hey Jarvis", "Jarvis" and the character's own name."""
    phrases = list(BASE_KEYWORDS)
    seen = {p for p, _b, _t in phrases}
    for name in sorted(names):
        word = name.upper()
        # The model only knows English letters; a name in another script cannot be spotted.
        # Short names sound like too many ordinary words (see NAME_MIN_LETTERS).
        if word.isascii() and word.isalpha() and len(word) >= NAME_MIN_LETTERS and word not in seen:
            phrases.append((word, NAME_BOOST, NAME_THRESHOLD))
            seen.add(word)
    return phrases


def keywords_text(phrases, vocab: dict) -> str:
    """Contents of a sherpa-onnx keywords file: pieces, :boost, #threshold, @label."""
    lines = []
    for phrase, boost, threshold in phrases:
        pieces = encode_bpe(phrase, vocab)
        if not pieces:
            continue
        label = phrase.replace(" ", "_")
        lines.append(f"{' '.join(pieces)} :{boost} #{threshold} @{label}")
    return "\n".join(lines) + "\n"


def write_keywords_file(model: dict, names) -> str:
    """Encode the keywords and write them to a temp file. Returns its path."""
    text = keywords_text(keyword_phrases(names), load_bpe(model["bpe"]))
    fd, path = tempfile.mkstemp(prefix="jarvis-wake-", suffix=".txt")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
    return path


def make_spotter(model: dict, keywords_file: str, num_threads: int = 1):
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
        keywords_score=KWS_DEFAULT_SCORE,
        keywords_threshold=KWS_DEFAULT_THRESHOLD,
        num_trailing_blanks=1,
        provider="cpu",
    )


def feed(spotter, stream, samples) -> list:
    """Push float32 samples (16 kHz, -1..1) through the spotter. Returns the keywords that fired."""
    hits = []
    stream.accept_waveform(SAMPLE_RATE, samples)
    while spotter.is_ready(stream):
        spotter.decode_stream(stream)
        result = spotter.get_result(stream)
        if result:
            hits.append(result)
            spotter.reset_stream(stream)
    return hits


def spot_samples(spotter, samples, chunk: int = 1600, keywords: str | None = None) -> list:
    """Run a whole clip through a fresh stream in mic-sized chunks.

    The clip is framed by quiet (0.3 s before, 1 s after) the way a live mic stream is: a
    phrase that starts on the very first sample of a stream is caught less often.
    """
    import numpy as np

    stream = spotter.create_stream(keywords) if keywords else spotter.create_stream()
    hits = []
    quiet = np.full(SAMPLE_RATE, 1e-4, dtype=np.float32)
    quiet[::2] = -1e-4
    samples = np.concatenate([quiet[: SAMPLE_RATE * 3 // 10], np.asarray(samples, dtype=np.float32), quiet])
    for start in range(0, len(samples), chunk):
        hits += feed(spotter, stream, samples[start:start + chunk])
    return hits


# ── Microphone ───────────────────────────────────────────────────────────────
#
# PyAudio is the first choice where it is installed (Windows ships it). Next is `sounddevice`
# (PY-17): its macOS and Windows wheels carry PortAudio inside, so a Mac needs no compiler and no
# Homebrew; on Linux it loads the system's libportaudio when there is one. On Linux PyAudio has no
# ready-made package either, and every Linux desktop ships a recorder that writes raw samples to a
# pipe (PipeWire's pw-record, PulseAudio's parecord, ALSA's arecord), so that is the last fallback
# there: same 16 kHz mono 16-bit audio, nothing to compile. Each is chosen by whether it really
# imports here, not by the name of the OS.

def mic_recorder_command(rate: int, which=None) -> list | None:
    """The command line of a recorder that writes raw 16-bit mono audio to stdout, or None."""
    if not sys.platform.startswith("linux"):
        return None
    if which is None:
        import shutil
        which = shutil.which
    if which("pw-record"):
        return ["pw-record", "--rate", str(rate), "--channels", "1", "--format", "s16", "--raw", "-"]
    if which("parecord"):
        return ["parecord", "--raw", "--format=s16le", f"--rate={rate}", "--channels=1"]
    if which("arecord"):
        return ["arecord", "-q", "-t", "raw", "-f", "S16_LE", "-r", str(rate), "-c", "1"]
    return None


def have_pyaudio() -> bool:
    try:
        import pyaudio  # noqa: F401
        return True
    except ImportError:
        return False


def have_sounddevice() -> bool:
    """sounddevice imports and found PortAudio (bundled in its macOS / Windows wheels; the system's on Linux)."""
    try:
        import sounddevice  # noqa: F401
        return True
    except (ImportError, OSError):  # OSError: the module is there but no PortAudio library was found
        return False


def mic_problem() -> str | None:
    """Why no microphone can be opened here, or None when one can."""
    if have_pyaudio() or have_sounddevice() or mic_recorder_command(SAMPLE_RATE):
        return None
    if sys.platform.startswith("linux"):
        return "no microphone reader: install PyAudio, or pw-record / parecord / arecord"
    return "no microphone reader: neither PyAudio nor sounddevice is installed in the wake runtime (run `node tools/setup-runtimes.js wake`)"


# A microphone the system refuses (macOS without the Microphone permission) does not fail: it hands
# out exact zeros. Real rooms are never digitally silent, so this many seconds of nothing but zeros is
# said once, as a problem, instead of listening to silence forever and calling it working.
SILENT_SECS = 3.0
SILENT_MSG = ("MICROPHONE_SILENT: the microphone gives only digital silence. On macOS this is what a refused Microphone "
              "permission looks like: System Settings > Privacy & Security > Microphone, switch on the app, then start it again.")


class SilenceWatch:
    """Says once when the first SILENT_SECS of audio are all exact zeros. Pure: feed it the raw 16-bit bytes."""

    def __init__(self, rate: int, report=None):
        self.limit = int(rate * SILENT_SECS)
        self.seen = 0
        self.done = False
        self._report = report or (lambda: emit({"type": "ERROR", "msg": SILENT_MSG}))

    def feed(self, data: bytes) -> None:
        if self.done or not data:
            return
        if any(data):
            self.done = True   # real sound: nothing to say, ever
            return
        self.seen += len(data) // 2
        if self.seen >= self.limit:
            self.done = True
            self._report()


class SoundDeviceMic:
    """The microphone through sounddevice (PortAudio). read(n) returns n samples of 16-bit mono."""

    def __init__(self, rate: int, chunk: int, module=None):
        if module is None:
            import sounddevice as module
        self.rate = rate
        self._silence = SilenceWatch(rate)
        self._stream = module.RawInputStream(samplerate=rate, channels=1, dtype="int16", blocksize=chunk)
        try:
            self._stream.start()
        except Exception:
            self._stream.close()
            raise

    def read(self, samples: int, exception_on_overflow: bool = False) -> bytes:
        data, _overflowed = self._stream.read(samples)
        data = bytes(data)
        self._silence.feed(data)
        return data

    def close(self) -> None:
        try:
            self._stream.stop()
        finally:
            self._stream.close()


class PipeMic:
    """A microphone read through a recorder program's stdout. read(n) returns n samples."""

    def __init__(self, command: list, rate: int):
        import subprocess
        self.rate = rate
        self._proc = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
        _recorders.append(self._proc)

    def read(self, samples: int, exception_on_overflow: bool = False) -> bytes:
        want = samples * 2
        chunks = []
        while want > 0:
            data = self._proc.stdout.read(want)
            if not data:
                raise OSError("the recorder stopped (no microphone, or it is in use)")
            chunks.append(data)
            want -= len(data)
        return b"".join(chunks)

    def close(self) -> None:
        if self._proc in _recorders:
            _recorders.remove(self._proc)
        try:
            self._proc.terminate()
            self._proc.wait(timeout=2)
        except Exception:
            try:
                self._proc.kill()
            except Exception:
                pass  # the recorder already exited; nothing left to stop


class PyAudioMic:
    def __init__(self, rate: int, chunk: int):
        import pyaudio
        self.rate = rate
        self._audio = pyaudio.PyAudio()
        try:
            self._stream = self._audio.open(format=pyaudio.paInt16, channels=1, rate=rate, input=True, frames_per_buffer=chunk)
        except OSError:
            self._audio.terminate()
            raise

    def read(self, samples: int, exception_on_overflow: bool = False) -> bytes:
        return self._stream.read(samples, exception_on_overflow=exception_on_overflow)

    def close(self) -> None:
        try:
            self._stream.stop_stream()
            self._stream.close()
        finally:
            self._audio.terminate()


def open_mic(rate: int, chunk: int):
    """A microphone with read(samples) and close(). Raises OSError when none can be opened."""
    if have_pyaudio():
        return PyAudioMic(rate, chunk)
    if have_sounddevice():
        try:
            return SoundDeviceMic(rate, chunk)
        except Exception as err:  # PortAudio could not open the input: try the recorder pipe, else say why
            if not mic_recorder_command(rate):
                raise OSError(f"sounddevice could not open the microphone ({err})") from err
    command = mic_recorder_command(rate)
    if not command:
        raise OSError(mic_problem() or "no microphone reader")
    return PipeMic(command, rate)


def offline_problem(models_dir: str) -> str | None:
    """Why offline mode cannot run here, or None when it can."""
    if not find_kws_model(models_dir):
        return f"wake word model not found in {models_dir or '(no models folder given)'}"
    try:
        import numpy  # noqa: F401
        import sherpa_onnx  # noqa: F401
    except ImportError as e:
        return f"sherpa-onnx is not available ({e})"
    return mic_problem()


def listen_offline(models_dir: str) -> None:
    import numpy as np

    model = find_kws_model(models_dir)
    keywords_file = write_keywords_file(model, CUSTOM_NAMES)
    try:
        spotter = make_spotter(model, keywords_file)
    finally:
        try:
            os.remove(keywords_file)
        except OSError:
            pass  # temp keywords file is already gone or locked; the spotter has read it
    stream = spotter.create_stream()

    chunk = SAMPLE_RATE // 10  # 100 ms per read
    try:
        mic = open_mic(SAMPLE_RATE, chunk)
    except OSError as e:
        emit({"type": "ERROR", "msg": f"MICROPHONE_ERROR: {str(e)}. Make sure a microphone is connected."})
        sys.exit(1)

    spotted = [p for p, _b, _t in keyword_phrases(CUSTOM_NAMES)]
    listening = " or ".join(p.title() for p in spotted if p != "OK JARVIS")
    emit({"type": "INFO", "msg": f"Listening offline for {listening}."})
    skipped = sorted(n for n in CUSTOM_NAMES if n.upper() not in spotted)
    if skipped:
        emit({"type": "INFO", "msg": f"The name {', '.join(n.capitalize() for n in skipped)} is too short or not in English letters for the offline wake word; say \"Hey Jarvis\" instead."})
    try:
        while True:
            data = mic.read(chunk, exception_on_overflow=False)
            samples = np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0
            for hit in feed(spotter, stream, samples):
                text = hit.replace("_", " ").lower()
                emit({"type": "WAKE_WORD", "text": text, "command": "", "mode": "offline"})
    except OSError as e:
        emit({"type": "ERROR", "msg": f"MICROPHONE_ERROR: {str(e)}. Make sure a microphone is connected."})
        sys.exit(1)
    finally:
        mic.close()


# ── Online path (Google Speech via speech_recognition) ───────────────────────

ONLINE_ERROR_BACKOFF_SECS = 1.0


def online_loop(r, source, sr, sleep=time.sleep) -> None:
    """Listen, transcribe, emit. Runs until the microphone fails.

    An OSError from the microphone (the recorder died, the device was unplugged) is
    raised to the caller, which reports MICROPHONE_ERROR and exits so the app can restart
    or give up; it must not be swallowed here, or a dead microphone spins this loop at
    full speed. Transcription failures (network, a timeout, which is also an OSError)
    are reported and retried after a short pause.
    """
    while True:
        try:
            audio = r.listen(source, phrase_time_limit=10)
        except OSError:
            raise
        except Exception as e:
            emit({"type": "ERROR", "msg": str(e)})
            sleep(ONLINE_ERROR_BACKOFF_SECS)
            continue
        try:
            text = r.recognize_google(audio).lower()
        except sr.UnknownValueError:
            continue  # no speech in that phrase: normal, keep listening
        except sr.RequestError:
            emit({"type": "ERROR", "msg": "Google Speech API Connection Issue"})
            sleep(ONLINE_ERROR_BACKOFF_SECS)
            continue
        except Exception as e:
            emit({"type": "ERROR", "msg": str(e)})
            sleep(ONLINE_ERROR_BACKOFF_SECS)
            continue
        trigger_word, command = split_wake_text(text)
        if trigger_word:
            emit({"type": "WAKE_WORD", "text": text, "command": command, "mode": "online"})


def listen_for_jarvis():
    # If speech_recognition or pyaudio is missing, emit a clean error and exit
    # instead of crashing silently.
    try:
        import speech_recognition as sr
    except ImportError:
        emit({
            "type": "ERROR",
            "msg": "DEPENDENCY_MISSING: 'speech_recognition' is not installed. Run: pip install SpeechRecognition"
        })
        sys.exit(1)
    # speech_recognition's own Microphone needs PyAudio; without it the same microphone as the
    # offline path (sounddevice, or the Linux recorder pipe) is wrapped as an audio source.
    problem = mic_problem()
    if problem:
        emit({"type": "ERROR", "msg": f"DEPENDENCY_MISSING: {problem}"})
        sys.exit(1)
    if have_pyaudio():
        make_source = sr.Microphone
    else:
        class PipeSource(sr.AudioSource):
            def __init__(self):
                self.SAMPLE_RATE = SAMPLE_RATE
                self.SAMPLE_WIDTH = 2
                self.CHUNK = 1024
                self.stream = None

            def __enter__(self):
                self.stream = open_mic(SAMPLE_RATE, self.CHUNK)
                return self

            def __exit__(self, exc_type, exc_value, traceback):
                if self.stream:
                    self.stream.close()
                self.stream = None

        make_source = PipeSource

    r = sr.Recognizer()
    r.energy_threshold = 300
    r.dynamic_energy_threshold = True

    try:
        with make_source() as source:
            emit({"type": "INFO", "msg": "Microphone initialized. Tuning ambient noise..."})

            r.adjust_for_ambient_noise(source, duration=0.5)

            listening = " or ".join(sorted(CUSTOM_NAMES) + ["Jarvis"])
            emit({"type": "INFO", "msg": f"Listening in background for {listening}."})

            online_loop(r, source, sr)

    except OSError as e:
        # Microphone not found or audio device error
        emit({
            "type": "ERROR",
            "msg": f"MICROPHONE_ERROR: {str(e)}. Make sure a microphone is connected."
        })
        sys.exit(1)


def choose_mode(argv, environ) -> tuple:
    """('offline'|'online', reason). --mode / JARVIS_WAKE_MODE: auto, offline or online."""
    wanted = (_arg(argv, "--mode") or environ.get("JARVIS_WAKE_MODE") or "auto").strip().lower()
    if wanted == "online":
        return "online", "online mode requested"
    problem = offline_problem(_arg(argv, "--models-dir") or environ.get("JARVIS_OFFLINE_MODELS", ""))
    if problem is None:
        return "offline", "offline model ready"
    # auto and offline alike: fail loudly rather than go online by itself (licence clean-up).
    return "offline", problem


def main(argv) -> None:
    for extra in (_arg(argv, "--extra-site") or "").split(os.pathsep):
        if extra and os.path.isdir(extra) and extra not in sys.path:
            # Appended, not prepended: the running venv's own packages win.
            sys.path.append(extra)
    watch_parent(_parent_pid(argv, os.environ))
    mode, reason = choose_mode(argv, os.environ)
    models_dir = _arg(argv, "--models-dir") or os.environ.get("JARVIS_OFFLINE_MODELS", "")
    if mode == "offline":
        if reason != "offline model ready":
            emit({"type": "ERROR", "msg": f"OFFLINE_WAKE_UNAVAILABLE: {reason}"})
            sys.exit(1)
        listen_offline(models_dir)
    else:
        if reason != "online mode requested":
            emit({"type": "INFO", "msg": f"Offline wake word unavailable ({reason}); using online recognition."})
        listen_for_jarvis()


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except KeyboardInterrupt:
        sys.exit(0)
