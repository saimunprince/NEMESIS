"""Record your own voice set: shows each line of dataset.json, records it from the mic.

    wake-runtime/venv/Scripts/python.exe tools/voice-bench/record.py [--only bn01,mx03] [--redo]

(PyAudio lives in the wake-runtime venv; any Python with PyAudio works. Only the standard
library and PyAudio are used here — no numpy needed.)

For each line: press Enter, say the line naturally (as you would talk to Jarvis), press
Enter again to stop. Type s + Enter to skip a line, r + Enter to redo the last one,
q + Enter to quit (what is recorded so far is kept). Files go to
tools/voice-bench/audio/mine/clean/<id>.wav (16 kHz mono 16-bit), the layout run.py reads:

    voice-runtime/venv/Scripts/python.exe tools/voice-bench/run.py --set mine

Lines already recorded are skipped unless --redo.
"""

from __future__ import annotations

import argparse
import json
import sys
import threading
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", default="", help="comma-separated item ids")
    parser.add_argument("--redo", action="store_true", help="record lines that already have a file")
    parser.add_argument("--set", default="mine", help="audio set folder name (default mine)")
    args = parser.parse_args(argv)
    try:
        import pyaudio
    except ImportError:
        print("PyAudio is not installed in this Python. Use the wake-runtime one:\n"
              "  wake-runtime/venv/Scripts/python.exe tools/voice-bench/record.py")
        return 2
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    items = json.loads((HERE / "dataset.json").read_text(encoding="utf-8"))["items"]
    if args.only:
        wanted = set(args.only.split(","))
        items = [item for item in items if item["id"] in wanted]
    out_dir = HERE / "audio" / args.set / "clean"
    print(f"Recording into {out_dir}. Quiet room is fine, but normal is better: talk as you talk to Jarvis.\n")
    index = 0
    last = None
    while index < len(items):
        item = items[index]
        path = out_dir / f"{item['id']}.wav"
        if path.exists() and not args.redo:
            index += 1
            continue
        print(f"[{index + 1}/{len(items)}] {item['id']} ({item['category']})\n    {item['text']}")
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
        print(f"  Saved {len(pcm) / (RATE * 2):.1f} s\n")
        last = index
        index += 1
    done = len(list(out_dir.glob("*.wav"))) if out_dir.exists() else 0
    print(f"\n{done} lines recorded. Now run:\n  voice-runtime/venv/Scripts/python.exe tools/voice-bench/run.py --set {args.set}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
