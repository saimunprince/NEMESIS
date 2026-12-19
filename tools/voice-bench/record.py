"""Record your own voice set: shows each line of dataset.json, records it from the mic.

    wake-runtime/venv/Scripts/python.exe tools/voice-bench/record.py [--only bn01,mx03] [--redo]

(PyAudio lives in the wake-runtime venv; any Python with PyAudio works. Only the standard
library and PyAudio are used here — no numpy needed.)

For each line: press Enter, say the line naturally (as you would talk to Jarvis), press
Enter again to stop. Type s + Enter to skip a line, r + Enter to redo the last one,
q + Enter to quit (what is recorded so far is kept). Files go to
tools/voice-bench/audio/mine/clean/<id>.wav (16 kHz mono 16-bit). Score them with

    voice-runtime/venv/Scripts/python.exe tools/voice-bench/bench.py run --set mine

which writes its report to recordings/results/ (git-ignored: transcripts of your voice stay on
this PC). The older run.py --set mine also still works; its mine-* reports in results/ are
git-ignored too (results/.gitignore).

Lines already recorded are skipped unless --redo.

The benchmark set (bench.py) wants each recording labelled. Give the labels and the files go
to tools/voice-bench/recordings/<speaker>/<mic>-<condition>/<id>.wav, with one line per file
appended to recordings/manifest.jsonl (see manifest.py for the format):

    wake-runtime/venv/Scripts/python.exe tools/voice-bench/record.py --speaker s01 --mic laptop --condition quiet
    ... --kind wake                       the wake-word lines (wake.json) instead of dataset.json
    ... --kind background --minutes 10    ordinary room sound with no wake word, for false wakes per hour

Speaker is a made-up label (s01), never a name. Recordings stay on this PC (git-ignored).
Then:  voice-runtime/venv/Scripts/python.exe tools/voice-bench/bench.py check
       voice-runtime/venv/Scripts/python.exe tools/voice-bench/bench.py run
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import threading
import time
import wave
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
RECORDINGS = HERE / "recordings"
LABEL = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
RATE = 16000
CHUNK = 1024
MAX_SECS = 15


def record_until_enter(pyaudio_module) -> bytes:
    audio = pyaudio_module.PyAudio()
    stream = audio.open(format=pyaudio_module.paInt16, channels=1, rate=RATE, input=True, frames_per_buffer=CHUNK)
    frames: list[bytes] = []
    stop = threading.Event()
    threading.Thread(target=lambda: (input(), stop.set()), daemon=True).start()
    try:
        while not stop.is_set() and len(frames) * CHUNK < MAX_SECS * RATE:
            frames.append(stream.read(CHUNK, exception_on_overflow=False))
    finally:
        stream.stop_stream()
        stream.close()
        audio.terminate()
    if not stop.is_set():
        print(f"  (stopped at {MAX_SECS} s) press Enter")
        stop.wait()
    return b"".join(frames)


def save(path: Path, pcm: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(pcm)


def record_for(pyaudio_module, seconds: float) -> bytes:
    """A fixed stretch of sound (background recordings)."""
    audio = pyaudio_module.PyAudio()
    stream = audio.open(format=pyaudio_module.paInt16, channels=1, rate=RATE, input=True, frames_per_buffer=CHUNK)
    frames: list[bytes] = []
    try:
        for _ in range(int(seconds * RATE / CHUNK)):
            frames.append(stream.read(CHUNK, exception_on_overflow=False))
    finally:
        stream.stop_stream()
        stream.close()
        audio.terminate()
    return b"".join(frames)


def labelled_path(speaker: str, mic: str, condition: str, item_id: str, root: Path = RECORDINGS) -> Path:
    return root / speaker / f"{mic}-{condition}" / f"{item_id}.wav"


def manifest_record(path: Path, kind: str, item_id: str, speaker: str, mic: str, condition: str, distance: str = "",
                    root: Path = RECORDINGS, recorded: str = "") -> dict:
    """The manifest line for one human recording (manifest.py reads it)."""
    record = {"file": path.relative_to(root).as_posix(), "kind": kind, "speaker": speaker, "mic": mic,
              "condition": condition, "synthetic": False, "recorded": recorded or date.today().isoformat()}
    if kind != "background":
        record["item"] = item_id
    if distance:
        record["distance"] = distance
    return record


def add_to_manifest(record: dict, root: Path = RECORDINGS) -> None:
    """Append a line, replacing an earlier line for the same file (a redo)."""
    manifest = root / "manifest.jsonl"
    lines = manifest.read_text(encoding="utf-8").splitlines() if manifest.exists() else []
    kept = []
    for line in lines:
        try:
            if json.loads(line).get("file") == record["file"]:
                continue
        except (json.JSONDecodeError, AttributeError):
            pass
        kept.append(line)
    kept.append(json.dumps(record, ensure_ascii=False))
    manifest.parent.mkdir(parents=True, exist_ok=True)
    manifest.write_text("\n".join(kept) + "\n", encoding="utf-8")


def bad_labels(args) -> str:
    for key in ("speaker", "mic", "condition"):
        if not LABEL.match(getattr(args, key) or ""):
            return f"--{key} must be a short lowercase label ([a-z0-9_-]), e.g. s01, laptop, quiet"
    if args.distance and args.distance not in ("near", "arm", "room"):
        return "--distance must be near, arm or room"
    return ""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", default="", help="comma-separated item ids")
    parser.add_argument("--redo", action="store_true", help="record lines that already have a file")
    parser.add_argument("--set", default="mine", help="audio set folder name (default mine; without --speaker)")
    parser.add_argument("--speaker", default="", help="label the recordings for bench.py: a made-up speaker label (s01)")
    parser.add_argument("--mic", default="", help="with --speaker: laptop, usb-headset, bt-earbuds, phone ...")
    parser.add_argument("--condition", default="", help="with --speaker: quiet, fan, tv, music, street, kitchen ...")
    parser.add_argument("--distance", default="", help="with --speaker: near, arm or room (optional)")
    parser.add_argument("--kind", default="utterance", choices=("utterance", "wake", "background"))
    parser.add_argument("--minutes", type=float, default=10.0, help="--kind background: how long to record")
    args = parser.parse_args(argv)
    labelled = bool(args.speaker or args.mic or args.condition or args.kind != "utterance")
    if labelled:
        problem = bad_labels(args)
        if problem:
            print(problem)
            return 2
    try:
        import pyaudio
    except ImportError:
        print("PyAudio is not installed in this Python. Use the wake-runtime one:\n"
              "  wake-runtime/venv/Scripts/python.exe tools/voice-bench/record.py")
        return 2
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if args.kind == "background":
        name = f"background-{time.strftime('%Y%m%d-%H%M%S')}"
        path = labelled_path(args.speaker, args.mic, args.condition, name)
        input(f"Recording {args.minutes:g} min of ordinary sound into {path}. Do not say the wake word. Enter = start: ")
        pcm = record_for(pyaudio, args.minutes * 60)
        save(path, pcm)
        add_to_manifest(manifest_record(path, "background", name, args.speaker, args.mic, args.condition, args.distance))
        print(f"Saved {len(pcm) / (RATE * 2) / 60:.1f} min. Now: bench.py check, then bench.py run")
        return 0
    source = "wake.json" if args.kind == "wake" else "dataset.json"
    items = json.loads((HERE / source).read_text(encoding="utf-8"))["items"]
    if args.only:
        wanted = set(args.only.split(","))
        items = [item for item in items if item["id"] in wanted]
    out_dir = labelled_path(args.speaker, args.mic, args.condition, "x").parent if labelled else HERE / "audio" / args.set / "clean"
    print(f"Recording into {out_dir}. Quiet room is fine, but normal is better: talk as you talk to Jarvis.\n")
    index = 0
    last = None
    while index < len(items):
        item = items[index]
        path = out_dir / f"{item['id']}.wav"
        if path.exists() and not args.redo:
            index += 1
            continue
        print(f"[{index + 1}/{len(items)}] {item['id']} ({item.get('category') or ('wake' if item.get('wake') else 'no wake')})\n    {item['text']}")
        answer = input("  Enter = start, s = skip, r = redo last, q = quit: ").strip().lower()
        if answer == "q":
            break
        if answer == "s":
            index += 1
            continue
        if answer == "r" and last is not None:
            index = last
            items_path = out_dir / f"{items[index]['id']}.wav"
            items_path.unlink(missing_ok=True)
            continue
        print("  Recording... press Enter to stop.")
        pcm = record_until_enter(pyaudio)
        if len(pcm) < RATE * 2 * 0.3:
            print("  Too short, try again.")
            continue
        save(path, pcm)
        if labelled:
            add_to_manifest(manifest_record(path, args.kind, item["id"], args.speaker, args.mic, args.condition, args.distance))
        print(f"  Saved {len(pcm) / (RATE * 2):.1f} s\n")
        last = index
        index += 1
    done = len(list(out_dir.glob("*.wav"))) if out_dir.exists() else 0
    if labelled:
        print(f"\n{done} lines recorded. Now run:\n  voice-runtime/venv/Scripts/python.exe tools/voice-bench/bench.py check\n"
              "  voice-runtime/venv/Scripts/python.exe tools/voice-bench/bench.py run")
    else:
        if args.set == "mine":
            print(f"\n{done} lines recorded. Now run:\n  voice-runtime/venv/Scripts/python.exe tools/voice-bench/bench.py run --set mine")
        else:
            # Other folder names are only read by the older run.py, whose reports go to results/
            # by default, where only mine-* is git-ignored: point it at the ignored folder.
            print(f"\n{done} lines recorded. Now run:\n  voice-runtime/venv/Scripts/python.exe tools/voice-bench/run.py --set {args.set}"
                  " --out tools/voice-bench/recordings/results")
    return 0


if __name__ == "__main__":
    sys.exit(main())
