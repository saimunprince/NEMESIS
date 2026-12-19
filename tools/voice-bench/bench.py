"""Voice benchmark harness: Bengali, Banglish and English speech, quick commands and the wake word,
for the current offline pipeline and any installed alternative, through one interface.

    PY=voice-runtime/venv/Scripts/python.exe        (Linux: voice-runtime/venv/bin/python)

    $PY tools/voice-bench/bench.py engines                  which engines can run here, and why not
    $PY tools/voice-bench/bench.py check                    check recordings/manifest.jsonl and the files
    $PY tools/voice-bench/bench.py run                      score the owner's recordings (the real benchmark)
    $PY tools/voice-bench/bench.py synth [--only ...]       make the synthetic clips (offline TTS voices)
    $PY tools/voice-bench/bench.py run --set synthetic      harness check on synthetic clips (NOT a quality number)

run options:
    --set recordings | synthetic | mine      recordings = recordings/manifest.jsonl (default);
                                             mine = the older record.py folder audio/mine/clean
    --manifest PATH                          another manifest (its folder is the audio root)
    --engines a,b                            default: every available engine
    --settings auto,bn,en                    language settings to run (each line only gets the
                                             ones that suit it: en -> auto,en; bn -> auto,bn;
                                             mixed -> auto,bn,en)
    --what asr | wake | all                  default all
    --only id,id                             only these dataset / wake ids
    --engine-file adapter.py                 add engines from a file (see engines.py)
    --threads N                              decoder threads (the app uses up to 4)
    --out DIR                                default: recordings/results (git-ignored) for human
                                             sets, results/ for the synthetic set

Nothing leaves the PC: every engine here is local, and the harness downloads nothing. The
microphone is never opened here (record.py does that, only when the owner runs it).
"""

from __future__ import annotations

import argparse
import gc
import json
import os
import platform
import subprocess
import sys
import time
import zlib
from datetime import datetime
from pathlib import Path

import numpy as np

import benchlib as bl
import engines as en
import manifest as mf
import scoring as sc

# Which language settings suit a line (the same rule as run.py's modes_for).
SETTINGS_FOR = {"bn": ("auto", "bn"), "en": ("auto", "en"), "mixed": ("auto", "bn", "en")}


def os_name(system: str | None = None, release: str | None = None, version: str | None = None) -> str:
    """The OS as a person would name it. platform.release() says '10' on Windows 11 (Python 3.11),
    so on Windows the build number decides: build 22000 and later is Windows 11."""
    system = platform.system() if system is None else system
    release = platform.release() if release is None else release
    version = platform.version() if version is None else version
    if system != "Windows":
        return f"{system} {release}".strip()
    parts = version.split(".")
    build = int(parts[2]) if len(parts) >= 3 and parts[2].isdigit() else None
    if build is None:
        return f"Windows {release}".strip()
    return f"Windows {'11' if build >= 22000 else release} (build {build})"


def machine() -> str:
    cpu = platform.processor() or platform.machine()
    return f"{os_name()} · {cpu} · {os.cpu_count()} logical CPUs · Python {platform.python_version()}"


def commit() -> str:
    try:
        done = subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True, cwd=str(bl.REPO), timeout=10)
        return done.stdout.strip() if done.returncode == 0 else ""
    except (OSError, subprocess.TimeoutExpired):
        return ""


def load_samples(path: Path) -> np.ndarray:
    samples, rate = bl.read_wav(path)
    if rate != bl.SAMPLE_RATE:
        import soxr

        samples = soxr.resample(samples, rate, bl.SAMPLE_RATE).astype(np.float32)
    return samples.astype(np.float32)


def run_asr(clips: list[dict], engines: list, settings: list[str], log=print) -> tuple[list[dict], dict]:
    rows, loads, cache = [], {}, {}

    def samples_of(clip):
        if clip["key"] not in cache:
            cache[clip["key"]] = load_samples(clip["path"])
        return cache[clip["key"]]

    utterances = [c for c in clips if c["kind"] == "utterance"]
    for engine in engines:
        for setting in settings:
            if setting not in engine.settings:
                continue
            todo = [c for c in utterances if setting in SETTINGS_FOR.get(c["lang"], ())]
            if not todo:
                continue
            started = time.perf_counter()
            engine.load(setting)
            loads[f"{engine.name}/{setting}"] = round(time.perf_counter() - started, 2)
            # Warm-up, so the first clip's delay is not the model's first-run cost.
            engine.transcribe(samples_of(todo[0])[: bl.SAMPLE_RATE], bl.SAMPLE_RATE, setting)
            for clip in todo:
                samples = samples_of(clip)
                started = time.perf_counter()
                heard = engine.transcribe(samples, bl.SAMPLE_RATE, setting)
                seconds = time.perf_counter() - started
                row = {
                    "engine": engine.name, "setting": setting, "key": clip["key"], "item": clip.get("item"), "lang": clip["lang"],
                    "category": clip.get("category", ""), "command": clip.get("command"), "speaker": clip["speaker"], "mic": clip["mic"],
                    "condition": clip["condition"], "distance": clip.get("distance", ""), "ref": clip["text"], "hyp": heard.text,
                    "detected": heard.detected, "audio_secs": round(samples.size / bl.SAMPLE_RATE, 3), "decode_secs": round(seconds, 4),
                }
                # Language ID only means something when the engine chose the language itself.
                row.update(sc.score_utterance(clip, heard.text, heard.detected if setting == "auto" else ""))
                rows.append(row)
            log(f"  {engine.name} {setting}: {len(todo)} clips")
        engine.unload()
        gc.collect()  # one model in memory at a time
    return rows, loads


def run_wake(clips: list[dict], engines: list, log=print) -> list[dict]:
    rows = []
    wanted = [c for c in clips if c["kind"] in ("wake", "background")]
    for engine in engines:
        if not wanted:
            break
        engine.load()
        for clip in wanted:
            samples = load_samples(clip["path"])
            started = time.perf_counter()
            hits = engine.spot(samples, bl.SAMPLE_RATE)
            rows.append({
                "engine": engine.name, "key": clip["key"], "item": clip.get("item"), "kind": clip["kind"], "wake": clip.get("wake"),
                "text": clip.get("text"), "lang": clip.get("lang"), "speaker": clip["speaker"], "mic": clip["mic"], "condition": clip["condition"],
                "hits": hits, "audio_secs": round(samples.size / bl.SAMPLE_RATE, 3), "spot_secs": round(time.perf_counter() - started, 4),
            })
        log(f"  {engine.name}: {len(wanted)} clips")
        engine.unload()
        gc.collect()
    return rows


def clips_for(args) -> tuple[list[dict], list[str], bool, Path]:
    """(clips, problems, synthetic, default output folder)."""
    if args.set == "synthetic":
        clips = mf.synthetic_speech() + mf.synthetic_wake()
        return clips, ([] if clips else ["no synthetic clips: run `bench.py synth` first"]), True, bl.RESULTS_DIR
    if args.set == "mine":
        clips = mf.legacy_mine()
        return clips, ([] if clips else [f"no recordings in {bl.AUDIO_DIR / 'mine' / 'clean'}"]), False, mf.RECORDINGS_DIR / "results"
    path = Path(args.manifest) if args.manifest else mf.MANIFEST
    clips, problems = mf.load(path)
    return clips, problems, mf.is_synthetic(clips), (path.parent / "results")


def cmd_run(args) -> int:
    clips, problems, synthetic, default_out = clips_for(args)
    if args.only:
        wanted = set(args.only.split(","))
        clips = [c for c in clips if c.get("item") in wanted]
    for problem in problems:
        print(f"problem: {problem}")
    if problems and not args.skip_bad:
        print("Fix the manifest (bench.py check), or pass --skip-bad to score only the good lines.")
        return 1
    if not clips:
        print("Nothing to score.")
        return 1
    found = en.discover(threads=args.threads)
    if args.engine_file:
        found += en.load_engine_file(Path(args.engine_file))
    names = [n for n in args.engines.split(",") if n] if args.engines else []
    unknown = en.unknown_names(found, names)
    if unknown:
        print(f"No such engine: {', '.join(unknown)} (bench.py engines lists them)")
        return 1
    # Naming only speech engines leaves the wake word out, and the other way round.
    asr_names = [n for n in names if any(e.name == n and e.kind == "asr" for e in found)]
    wake_names = [n for n in names if any(e.name == n and e.kind == "wake" for e in found)]
    asr_engines, notes = en.pick(found, asr_names, "asr") if (asr_names or not names) else ([], [])
    wake_engines, wake_notes = en.pick(found, wake_names, "wake") if (wake_names or not names) else ([], [])
    notes += wake_notes
    settings = [s for s in args.settings.split(",") if s]
    report = {
        "set": args.set if not args.manifest else Path(args.manifest).stem, "synthetic": synthetic,
        "when": datetime.now().isoformat(timespec="seconds"), "machine": machine(), "commit": commit(),
        "clip_count": len(clips), "settings": settings, "notes": list(notes), "load_secs": {},
        "engines": {e.name: e.description for e in asr_engines + wake_engines},
    }
    if synthetic:
        report["notes"].insert(0, "synthetic audio: harness check only, never a quality number")
    if args.what in ("asr", "all") and asr_engines:
        rows, loads = run_asr(clips, asr_engines, settings)
        why = sc.add_routes(rows)
        if why:
            report["notes"].append(f"command accuracy not scored: {why}")
        report["asr_rows"], report["load_secs"] = rows, loads
    if args.what in ("wake", "all") and wake_engines:
        report["wake_rows"] = run_wake(clips, wake_engines)
    out = Path(args.out) if args.out else default_out
    out.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    name = ("synthetic" if synthetic else report["set"])
    text = sc.markdown(report)
    for stem in (f"{name}-{stamp}", f"{name}-latest"):
        (out / f"{stem}.json").write_text(json.dumps(sc.plain(report), ensure_ascii=False, indent=1), encoding="utf-8")
        (out / f"{stem}.md").write_text(text, encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    print(text)
    print(f"Saved {out / (name + '-latest.md')}")
    return 0


def cmd_engines(args) -> int:
    found = en.discover(threads=args.threads)
    if args.engine_file:
        found += en.load_engine_file(Path(args.engine_file))
    for engine in found:
        ok, reason = engine.available()
        print(f"{engine.kind:4} {engine.name:20} {'ready' if ok else 'not here: ' + reason}")
        if engine.description:
            print(f"     {engine.description}")
    return 0


def cmd_check(args) -> int:
    path = Path(args.manifest) if args.manifest else mf.MANIFEST
    clips, problems = mf.load(path)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    for problem in problems:
        print(f"problem: {problem}")
    print(f"{len(clips)} good lines in {path}" + (" (synthetic)" if mf.is_synthetic(clips) else ""))
    for key in ("kind", "lang", "speaker", "mic", "condition"):
        counts: dict = {}
        for clip in clips:
            counts[clip.get(key) or "-"] = counts.get(clip.get(key) or "-", 0) + 1
        if counts:
            print(f"  {key}: " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))
    return 1 if problems else 0


def cmd_synth(args) -> int:
    """Synthetic clips: the speech set (make_audio.py) and the wake set, both labelled synthetic."""
    import make_audio

    if not bl.voices_installed():
        print(f"The offline voices are missing in {bl.MODELS_DIR}; nothing made.")
        return 2
    speech_args = ["--only", args.only] if args.only else []
    if args.force:
        speech_args.append("--force")
    if make_audio.main(speech_args) != 0:
        return 1
    voices = {"en": bl.load_voice("en"), "bn": bl.load_voice("bn")}
    items = mf.load_wake_set()
    if args.only:
        items = [i for i in items if i["id"] in set(args.only.split(","))]
    made = 0
    for item in items:
        clean = None
        for variant in ("clean", "noise"):
            path = bl.clip_path("tts-wake", variant, item["id"])
            if path.exists() and not args.force:
                continue
            clean = clean if clean is not None else make_audio.synth(voices, item["text"], 1.0)
            samples = clean if variant == "clean" else bl.add_noise(clean, bl.NOISE_SNR_DB, seed=zlib.crc32(item["id"].encode()))
            bl.write_wav(path, samples)
            made += 1
    print(f"Made {made} synthetic wake clips in {bl.AUDIO_DIR / 'tts-wake'}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p_run = sub.add_parser("run")
    p_run.add_argument("--set", default="recordings", choices=("recordings", "synthetic", "mine"))
    p_run.add_argument("--manifest", default="")
    p_run.add_argument("--engines", default="")
    p_run.add_argument("--settings", default="auto,bn,en")
    p_run.add_argument("--what", default="all", choices=("asr", "wake", "all"))
    p_run.add_argument("--only", default="")
    p_run.add_argument("--engine-file", default="")
    p_run.add_argument("--threads", type=int, default=4)
    p_run.add_argument("--out", default="")
    p_run.add_argument("--skip-bad", action="store_true", help="score the good lines even when some lines have problems")
    p_eng = sub.add_parser("engines")
    p_eng.add_argument("--engine-file", default="")
    p_eng.add_argument("--threads", type=int, default=4)
    p_chk = sub.add_parser("check")
    p_chk.add_argument("--manifest", default="")
    p_syn = sub.add_parser("synth")
    p_syn.add_argument("--only", default="")
    p_syn.add_argument("--force", action="store_true")
    args = parser.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")  # Bengali lines, also when the output is piped
    return {"run": cmd_run, "engines": cmd_engines, "check": cmd_check, "synth": cmd_synth}[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
