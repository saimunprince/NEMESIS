"""Make the benchmark audio from dataset.json with the offline TTS voices.

    voice-runtime/venv/Scripts/python.exe tools/voice-bench/make_audio.py [--force] [--only bn01,mx03]

Writes tools/voice-bench/audio/tts/<variant>/<id>.wav (16 kHz mono 16-bit):
    clean   speed 1.0
    slow    speed 0.9
    fast    speed 1.1
    noise   the clean clip + synthetic pink noise at 15 dB SNR (seeded, reproducible)
Bengali script is read by the Bangla voice (mimic3 bn, speaker 0, as the app speaks),
everything else by the English voice (piper lessac); Banglish lines are made piece by
piece and joined. Existing files are kept unless --force.

TTS audio is NOT human speech: two clean studio voices, no accent, no room. Scores on it
are a lower bound and a fair base-vs-small comparison, not what the owner will get.
"""

from __future__ import annotations

import argparse
import sys
import zlib

import numpy as np

import benchlib as bl


def synth(voices: dict, text: str, speed: float) -> np.ndarray:
    import soxr

    pieces = []
    for voice, piece in bl.script_segments(text):
        # The Bangla voice has no phonemes for Latin punctuation; drop it to keep the log quiet.
        spoken = piece.replace("?", "").replace("।", "") if voice == "bn" else piece
        audio = voices[voice].generate(spoken, sid=0, speed=speed)
        samples = np.asarray(audio.samples, dtype=np.float32)
        if int(audio.sample_rate) != bl.SAMPLE_RATE and samples.size:
            samples = soxr.resample(samples, int(audio.sample_rate), bl.SAMPLE_RATE).astype(np.float32)
        pieces.append(samples)
        pieces.append(np.zeros(int(bl.SEGMENT_GAP_SECS * bl.SAMPLE_RATE), dtype=np.float32))
    speech = np.concatenate(pieces[:-1]) if pieces else np.zeros(0, dtype=np.float32)
    peak = float(np.max(np.abs(speech))) if speech.size else 0.0
    if peak > 0:
        speech = speech / peak * 0.7  # same loudness for both voices
    lead = np.zeros(int(bl.LEAD_SILENCE_SECS * bl.SAMPLE_RATE), dtype=np.float32)
    trail = np.zeros(int(bl.TRAIL_SILENCE_SECS * bl.SAMPLE_RATE), dtype=np.float32)
    return np.concatenate([lead, speech, trail])


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--force", action="store_true", help="remake files that already exist")
    parser.add_argument("--only", default="", help="comma-separated item ids")
    parser.add_argument("--out", default=str(bl.AUDIO_DIR), help="audio root folder")
    args = parser.parse_args(argv)

    if not bl.voices_installed():
        print(f"The offline voices are missing in {bl.MODELS_DIR} (run node tools/fetch-offline-models.js).")
        return 2
    items = bl.load_dataset()
    if args.only:
        wanted = set(args.only.split(","))
        items = [item for item in items if item["id"] in wanted]
    root = bl.Path(args.out)
    voices = {"en": bl.load_voice("en"), "bn": bl.load_voice("bn")}
    made = 0
    for item in items:
        clean = None
        for variant in bl.VARIANTS:
            path = bl.clip_path("tts", variant, item["id"], root)
            if path.exists() and not args.force:
                continue
            if variant == "noise":
                clean = clean if clean is not None else synth(voices, item["text"], 1.0)
                samples = bl.add_noise(clean, bl.NOISE_SNR_DB, seed=zlib.crc32(item["id"].encode()))
            else:
                samples = synth(voices, item["text"], bl.VARIANT_SPEED[variant])
                if variant == "clean":
                    clean = samples
            bl.write_wav(path, samples)
            made += 1
        print(f"{item['id']}  {item['text']}", flush=True)
    print(f"Made {made} clips in {root / 'tts'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
