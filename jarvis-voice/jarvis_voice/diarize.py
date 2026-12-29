"""Who spoke when in one piece of a meeting (docs/MULTI_USER_IDENTITY_PLAN.md 5.5).

Meeting notes only (meeting.py). One piece of sound goes in; out come the speaker turns of that
piece and one speaker print per speaker. A speaker here is a number that means something inside
this one piece only. Nothing in the engine knows a person: the prints go to the app's main
process, which links the speakers of the pieces of one meeting and puts a name on one only when
it matches an enrolled person who agreed to voice matching
(electron/services/identity/meeting-speakers.js).

    piece (16-bit mono PCM at 16 kHz, at most MAX_PIECE_SECS)
      -> sherpa-onnx offline diarization: pyannote segmentation 3.0 + the speaker print model
      -> turns [{start, end, speaker}], tidied for writing down (`tidy`)
      -> per speaker: a print of that speaker's own sound (speaker.py: the same print as live speech)

Off unless both models are on disk (tools/fetch-offline-models.js --diarize and --speaker), and
used only for a request that asks for it. The app asks only while People is on.

The work runs in a helper process, not in a thread. This build of sherpa-onnx (1.13.8) keeps
Python's interpreter lock for the whole diarization call: measured on the development PC, every
other thread of the engine stood still for as long as the call took (4 to 7 s for a 60 s piece,
1 to 2 s for the 18 s pieces the app sends), which would freeze a live conversation. The helper
is started on first use, keeps the models loaded between pieces, and is stopped when it was idle
for IDLE_SECS, when a piece takes longer than WORK_TIMEOUT_SECS, and when the engine stops. It
also ends by itself when the engine is gone (its input closes).

No sound is written to disk: a piece goes to the helper through a pipe and is dropped after the
answer. Prints are never logged, here or in the helper.

Not measured: the diarization error rate. There is no labelled meeting recording to measure it
on, so no rate is stated anywhere. The lines below are first values.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, BinaryIO

from loguru import logger

from jarvis_voice import speaker

SAMPLE_RATE = 16000
MODEL_DIR = "sherpa-onnx-pyannote-segmentation-3-0"
MODEL_FILE = "model.onnx"
MODEL_ENV = "JARVIS_DIARIZE_MODEL"

# A piece is never longer than meeting.py takes (meeting.MAX_CHUNK_SECS; a test holds the two together).
MAX_PIECE_SECS = 60.0
MIN_PIECE_SECS = 1.0
MAX_PIECE_BYTES = int((MAX_PIECE_SECS + 0.5) * SAMPLE_RATE) * 2

# First values, not measured.
CLUSTER_LINE = 0.5  # how unlike two stretches may be and still be one speaker (sherpa-onnx's own default)
MIN_ON_SECS = 0.3  # sherpa-onnx's own defaults: shorter speech is dropped, a shorter pause is closed
MIN_OFF_SECS = 0.5
MIN_TURN_SECS = 0.4  # a shorter turn carries no word worth writing down
MAX_SPEAKERS = 8  # prints are made for at most this many speakers of one piece
PRINT_MAX_SECS = 20.0  # how much of one speaker's sound goes into the print

# The helper process. The app waits 20 s for a piece and the piece must still be written down
# after this, so the helper gets only a few seconds. First values: on the development PC an 18 s
# piece took 1.2 s, and 1.9 s plus about 1 s to start on a helper's first piece.
WORK_TIMEOUT_SECS = 6.0  # one piece
START_SECS = 4.0  # added for a helper's first piece: it starts and loads the models then
IDLE_SECS = 180.0

_lock = threading.Lock()  # one piece at a time
_helper: _Helper | None = None
_idle: threading.Timer | None = None
_last_used = 0.0

# Inside the helper only.
_diarizer: Any = None
_diarizer_key: tuple[str, str] = ("", "")


# ── the models ───────────────────────────────────────────────────────────────


def model_path(root: Path | None = None) -> Path | None:
    """The segmentation model file, or None when it is not installed."""
    override = os.environ.get(MODEL_ENV, "").strip()
    if override:
        path = Path(override)
        return path if path.is_file() else None
    if root is None:
        from jarvis_voice.config import offline_models_dir

        root = offline_models_dir()
    path = Path(root) / MODEL_DIR / MODEL_FILE
    return path if path.is_file() else None


def available(root: Path | None = None) -> bool:
    """True when both models are on disk: the segmentation model and the speaker print model."""
    return model_path(root) is not None and speaker.available(root)


# ── turns ────────────────────────────────────────────────────────────────────


def _merge(items: list[tuple[float, float, int]]) -> list[tuple[float, float, int]]:
    out: list[tuple[float, float, int]] = []
    for start, end, who in items:
        if out and out[-1][2] == who:
            out[-1] = (out[-1][0], max(out[-1][1], end), who)
        else:
            out.append((start, end, who))
    return out


def tidy(raw: list[tuple[float, float, int]], secs: float) -> tuple[list[dict[str, Any]], list[int]]:
    """The diarizer's stretches -> the turns that get written down, and the speakers in new order.

    In time order; neighbouring turns of one speaker become one turn; a turn under MIN_TURN_SECS
    is dropped, and what then touches is joined again. Speakers are numbered 0, 1, 2 ... in the
    order they first speak; the second value gives the diarizer's own number for each.
    """
    found = sorted((max(0.0, float(start)), min(float(secs), float(end)), int(who)) for start, end, who in raw)
    turns = _merge([item for item in found if item[1] > item[0]])
    turns = _merge([item for item in turns if item[1] - item[0] >= MIN_TURN_SECS])
    order: list[int] = []
    for _start, _end, who in turns:
        if who not in order:
            order.append(who)
    return [{"start": round(start, 2), "end": round(end, 2), "speaker": order.index(who)} for start, end, who in turns], order


def own_sound(data: Any, raw: list[tuple[float, float, int]], who: int, rate: int = SAMPLE_RATE) -> Any:
    """The samples in which `who` speaks and nobody else does, in time order, at most PRINT_MAX_SECS.

    Speech of two people at once would give a print of neither, so it is left out.
    """
    import numpy as np

    talking = np.zeros(data.size, dtype=np.int16)
    mine = np.zeros(data.size, dtype=bool)
    for start, end, other in raw:
        low, high = max(0, int(start * rate)), min(data.size, int(end * rate))
        if high <= low:
            continue
        talking[low:high] += 1
        if other == who:
            mine[low:high] = True
    return data[mine & (talking == 1)][: int(PRINT_MAX_SECS * rate)]


# ── the work (runs in the helper) ────────────────────────────────────────────


def _load() -> Any:
    """The diarizer, loaded once per helper process. None when it cannot be."""
    global _diarizer, _diarizer_key
    segmentation, prints = model_path(), speaker.model_path()
    if segmentation is None or prints is None:
        return None
    key = (str(segmentation), str(prints))
    if _diarizer is not None and _diarizer_key == key:
        return _diarizer
    try:
        import sherpa_onnx

        threads = max(1, min(4, os.cpu_count() or 1))
        config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
            segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
                pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=key[0]),
                num_threads=threads,
                provider="cpu",
            ),
            embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=key[1], num_threads=threads, provider="cpu"),
            clustering=sherpa_onnx.FastClusteringConfig(num_clusters=-1, threshold=CLUSTER_LINE),
            min_duration_on=MIN_ON_SECS,
            min_duration_off=MIN_OFF_SECS,
        )
        if not config.validate():
            raise ValueError("the diarizer does not take these models")
        made = sherpa_onnx.OfflineSpeakerDiarization(config)
        if int(made.sample_rate) != SAMPLE_RATE:
            raise ValueError("the segmentation model wants another sample rate")
        _diarizer, _diarizer_key = made, key
    except Exception:  # noqa: BLE001 — no diarizer means the piece is written down whole, never a crash
        _diarizer, _diarizer_key = None, ("", "")
        return None
    try:
        speaker.embed(b"", SAMPLE_RATE)  # loads the print model now, so that is not part of a piece's work time
    except Exception:  # noqa: BLE001 — it is then loaded with the first print
        pass
    return _diarizer


def work(pcm: bytes, rate: int = SAMPLE_RATE) -> dict[str, Any]:
    """The turns of one piece and a print per speaker. Blocking, and it keeps Python's lock:
    `segments` runs it in the helper process."""
    import numpy as np

    if rate != SAMPLE_RATE:
        return {"ok": False, "reason": "bad_rate"}
    data = np.frombuffer(pcm[: len(pcm) - (len(pcm) % 2)], dtype="<i2")
    secs = data.size / rate
    if secs > MAX_PIECE_SECS + 0.5:
        return {"ok": False, "reason": "too_long"}
    if secs < MIN_PIECE_SECS:
        return {"ok": False, "reason": "too_short"}
    diarizer = _load()
    if diarizer is None:
        return {"ok": False, "reason": "no_model"}
    started = time.monotonic()
    found = diarizer.process(data.astype("float32") / 32768.0).sort_by_start_time()
    raw = [(max(0.0, float(part.start)), min(secs, float(part.end)), int(part.speaker)) for part in found]
    raw = [item for item in raw if item[1] > item[0]]
    turns, order = tidy(raw, secs)
    speakers: list[dict[str, Any]] = []
    model = {"name": speaker.model_name(), "version": ""}
    for index, who in enumerate(order):
        vector = None
        if index < MAX_SPEAKERS:
            # speaker.embed checks the sound too: too little, too quiet or clipped gives no print.
            made = speaker.embed(own_sound(data, raw, who, rate).tobytes(), rate)
            if made.get("ok"):
                vector, model = made["probes"][0], made["model"]
        seconds = round(sum(end - start for start, end, other in raw if other == who), 2)
        speakers.append({"index": index, "seconds": seconds, "print": vector})
    return {"ok": True, "secs": round(secs, 2), "took": round(time.monotonic() - started, 2), "turns": turns, "speakers": speakers, "model": model}


def serve(source: BinaryIO, sink: BinaryIO) -> None:
    """The helper's loop: one piece in, one answer out, until the engine closes the pipe.

    In:  one JSON line {"rate": 16000, "bytes": N}, then N bytes of PCM.
    Out: one JSON line, the answer of `work`.
    """
    while True:
        head = source.readline(200)
        if not head:
            return
        try:
            ask = json.loads(head)
            size, rate = int(ask["bytes"]), int(ask["rate"])
        except (ValueError, KeyError, TypeError):
            return
        if not 0 <= size <= MAX_PIECE_BYTES:
            return
        pcm = source.read(size) if size else b""
        if len(pcm) != size:
            return
        try:
            answer = work(pcm, rate)
        except Exception:  # noqa: BLE001 — the piece is then written down whole
            answer = {"ok": False, "reason": "failed"}
        del pcm
        sink.write(json.dumps(answer).encode("ascii") + b"\n")
        sink.flush()


def helper_main() -> None:
    """Entry of the helper process (`_start`)."""
    logger.remove()  # the helper speaks through its answers only; nothing about a piece is logged
    sink = os.fdopen(os.dup(1), "wb")
    # Whatever a library prints must not land among the answers.
    os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
    # Its own process id first: on Windows the engine may hold only a launcher in front of this one.
    sink.write(json.dumps({"pid": os.getpid()}).encode("ascii") + b"\n")
    sink.flush()
    serve(sys.stdin.buffer, sink)


# ── the engine's side ────────────────────────────────────────────────────────


class _Helper:
    """The helper process and the pipes to it."""

    def __init__(self, proc: Any) -> None:
        self.proc = proc
        self.pid = 0  # the helper's own process id, from its first line
        self.loaded = False  # it has done a piece: the models are in its memory

    def alive(self) -> bool:
        return self.proc.poll() is None

    def kill(self) -> None:
        try:
            # Only while `proc` still runs: afterwards the number may belong to another program.
            if self.pid > 0 and self.pid != self.proc.pid and self.proc.poll() is None:
                os.kill(self.pid, signal.SIGTERM)
        except (OSError, ValueError):
            pass
        try:
            self.proc.kill()
        except OSError:
            pass

    def close(self) -> None:
        # Closing its input ends the helper by itself; the kill is for one that is stuck.
        for pipe in (self.proc.stdin, self.proc.stdout):
            try:
                pipe.close()
            except (OSError, ValueError):
                pass
        self.kill()
        try:
            self.proc.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired):
            pass

    def exchange(self, pcm: bytes, rate: int) -> bytes:
        """One piece to the helper, its answer line back (b'' when the helper is gone)."""
        if not self.pid:
            hello = json.loads(self.proc.stdout.readline() or b"{}")
            pid = int(hello.get("pid") or 0)
            if pid <= 0:
                return b""  # it did not say who it is: no sound goes to it
            self.pid = pid
        self.proc.stdin.write(json.dumps({"rate": rate, "bytes": len(pcm)}).encode("ascii") + b"\n" + pcm)
        self.proc.stdin.flush()
        return self.proc.stdout.readline()


def _start() -> _Helper | None:
    root = str(Path(__file__).resolve().parent.parent)
    code = "import sys; sys.path.insert(0, sys.argv[1]); from jarvis_voice import diarize; diarize.helper_main()"
    try:
        proc = subprocess.Popen(  # noqa: S603 — fixed arguments: this interpreter and this module
            [sys.executable, "-c", code, root],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except OSError as error:
        logger.warning(f"Meeting speakers: the helper did not start ({type(error).__name__})")
        return None
    from jarvis_voice import children

    children.track(proc)  # ended with the engine when the app is gone
    return _Helper(proc)


def _stop_helper() -> None:
    global _helper
    helper, _helper = _helper, None
    if helper is not None:
        helper.close()


def _idle_stop() -> None:
    with _lock:
        if time.monotonic() - _last_used >= IDLE_SECS - 1:
            _stop_helper()


def _ask(pcm: bytes, rate: int) -> dict[str, Any]:
    global _helper, _idle, _last_used
    with _lock:
        if _idle is not None:
            _idle.cancel()
            _idle = None
        if _helper is None or not _helper.alive():
            _stop_helper()
            _helper = _start()
        helper = _helper
        if helper is None:
            return {"ok": False, "reason": "no_helper"}
        late = threading.Event()

        def give_up() -> None:
            late.set()
            helper.kill()

        timer = threading.Timer(WORK_TIMEOUT_SECS + (0.0 if helper.loaded else START_SECS), give_up)
        timer.daemon = True
        timer.start()
        answer: Any = None
        try:
            line = helper.exchange(pcm, rate)
            answer = json.loads(line) if line else None
        except (OSError, ValueError, TypeError, AttributeError):
            answer = None
        finally:
            timer.cancel()
        if not isinstance(answer, dict):
            _stop_helper()
            return {"ok": False, "reason": "timeout" if late.is_set() else "helper_failed"}
        if answer.get("ok") is True:
            helper.loaded = True
        _last_used = time.monotonic()
        _idle = threading.Timer(IDLE_SECS, _idle_stop)
        _idle.daemon = True
        _idle.start()
        return answer


def segments(pcm: bytes, rate: int = SAMPLE_RATE) -> dict[str, Any]:
    """The speaker turns of one piece and one print per speaker of that piece.

    Blocking (it waits for the helper, at most WORK_TIMEOUT_SECS, plus START_SECS on a helper's
    first piece): call it in a thread. `took` is the helper's own work time, without its start.

    {"ok": True, "secs": 17.6, "took": 1.2,
     "turns": [{"start": 0.0, "end": 4.2, "speaker": 0}, ...],
     "speakers": [{"index": 0, "seconds": 9.5, "print": [...] or None}, ...],
     "model": {"name": ..., "version": ...}}
    or {"ok": False, "reason": no_model | bad_rate | too_long | too_short | timeout | no_helper | helper_failed | failed}.
    """
    if not available():
        return {"ok": False, "reason": "no_model"}
    if rate != SAMPLE_RATE:
        return {"ok": False, "reason": "bad_rate"}
    if len(pcm) > MAX_PIECE_BYTES:
        return {"ok": False, "reason": "too_long"}
    if len(pcm) < int(MIN_PIECE_SECS * rate) * 2:
        return {"ok": False, "reason": "too_short"}
    answer = _ask(pcm, rate)
    if answer.get("ok") is not True:
        return {"ok": False, "reason": str(answer.get("reason") or "failed")[:40]}
    if not isinstance(answer.get("turns"), list) or not isinstance(answer.get("speakers"), list) or not isinstance(answer.get("model"), dict):
        return {"ok": False, "reason": "failed"}
    return answer


def close() -> None:
    """Stops the helper (the engine is stopping, or a test is done). Does not wait for a piece in work."""
    global _idle
    helper = _helper
    if helper is not None:
        helper.kill()  # a piece in work comes back at once, empty
    if not _lock.acquire(timeout=3):
        return
    try:
        if _idle is not None:
            _idle.cancel()
            _idle = None
        _stop_helper()
    finally:
        _lock.release()
