"""Speed of the speaker model on this PC, with made sound (no recording, no microphone).

    voice-runtime/venv/Scripts/python.exe tools/identity-bench/speed.py [--runs 7] [--repeats 15] [--json out.json]

Each run is a fresh Python process, so the model is loaded from nothing every time. One run measures:
    import        the time to import sherpa-onnx
    load          the time the app's own loader (jarvis_voice.speaker._load) takes to hand back the model
    first print   the first print after loading (it pays the model's first-run cost)
    one print     jarvis_voice.speaker.embed on 2, 4 and 10 s of sound, the call the app makes for
                  an enrolment recording: the median of --repeats calls
    live, 10 s    the live call on 10 s, which cuts it into 2 windows and prints each
    memory        this process before the import, after it, after the load and after the prints
The report gives the median over the runs with the lowest and the highest run, and the load time
of every run.

The model runs on one thread, as the app sets it. The sound is a made buzz (benchlib.generated_sound).

These are speed figures. They say nothing about how well the model tells people apart.
"""

from __future__ import annotations

import argparse
import json
import statistics
import subprocess
import sys
import time
from pathlib import Path

import benchlib as bl

LENGTHS = (2, 4, 10)
RATE = 16000


def child(repeats: int) -> dict:
    """One run, in this process: load the model from nothing and time it."""
    import numpy  # noqa: F401 - counted as "before": the engine has numpy loaded whatever happens

    from jarvis_voice import speaker

    if not speaker.available():
        raise SystemExit("The speaker model is not installed. Get it with: node tools/fetch-offline-models.js --speaker")
    sounds = {secs: bl.generated_sound(float(secs), RATE) for secs in LENGTHS}
    memory = {"before": bl.process_memory()}

    started = time.perf_counter()
    import sherpa_onnx  # noqa: F401

    import_ms = (time.perf_counter() - started) * 1000
    memory["after_import"] = bl.process_memory()
    started = time.perf_counter()
    extractor = speaker._load()  # the app's own loader; it has no public name
    load_ms = (time.perf_counter() - started) * 1000
    if extractor is None:
        raise SystemExit("The speaker model did not load.")
    memory["after_load"] = bl.process_memory()

    def timed(pcm: bytes, **options) -> tuple[float, dict]:
        started = time.perf_counter()
        result = speaker.embed(pcm, RATE, **options)
        took = (time.perf_counter() - started) * 1000
        if not result.get("ok"):
            raise SystemExit(f"The made sound was turned away ({result.get('reason')}); nothing was timed.")
        return took, result

    first_ms, _ = timed(sounds[LENGTHS[0]])
    prints = {str(secs): [timed(sounds[secs])[0] for _ in range(repeats)] for secs in LENGTHS}
    live, windows = [], 0
    for _ in range(repeats):
        took, result = timed(sounds[10], windows=True)
        live.append(took)
        windows = len(result["probes"])
    memory["after_prints"] = bl.process_memory()
    return {
        "model": speaker.model_name(),
        "dim": int(extractor.dim),
        "import_ms": import_ms,
        "load_ms": load_ms,
        "first_print_ms": first_ms,
        "print_ms": prints,
        "live10_ms": live,
        "live10_windows": windows,
        "memory_mb": memory,
    }


def measure(runs: int, repeats: int, log=print) -> dict:
    results = []
    for index in range(runs):
        done = subprocess.run([sys.executable, str(Path(__file__).resolve()), "--child", "--repeats", str(repeats)],
                              capture_output=True, text=True, timeout=900)
        last = [line for line in done.stdout.splitlines() if line.strip()][-1:] or [""]
        if done.returncode != 0 or not last[0].startswith("{"):
            raise SystemExit(f"Run {index + 1} failed: {(done.stdout + done.stderr).strip()[-400:]}")
        results.append(json.loads(last[0]))
        log(f"  run {index + 1}/{runs} done")
    first = results[0]
    report = {
        "what": "speed only; not accuracy",
        "machine": bl.machine(),
        "model": first["model"],
        "numbers_per_print": first["dim"],
        "threads": 1,
        "sound": f"made buzz, {RATE} Hz, 16-bit mono",
        "runs": runs,
        "repeats_per_run": repeats,
        "import_ms": bl.middle([r["import_ms"] for r in results]),
        "load_ms": bl.middle([r["load_ms"] for r in results]),
        # The load time of every run, in order: it can sit at two levels, which a median hides.
        "load_ms_each_run": [round(r["load_ms"], 1) for r in results],
        "first_print_ms": bl.middle([r["first_print_ms"] for r in results]),
        "print_ms": {},
        "live10_ms": bl.middle([statistics.median(r["live10_ms"]) for r in results]),
        "live10_windows": first["live10_windows"],
        "memory_mb": {},
    }
    for secs in LENGTHS:
        per_run = [statistics.median(r["print_ms"][str(secs)]) for r in results]
        every = [value for r in results for value in r["print_ms"][str(secs)]]
        report["print_ms"][str(secs)] = {**bl.middle(per_run), "fastest_call": round(min(every), 1), "slowest_call": round(max(every), 1), "calls": len(every)}
    for key in ("rss", "private", "peak"):
        if key not in first["memory_mb"]["before"]:
            continue
        stages = {stage: bl.middle([r["memory_mb"][stage][key] for r in results]) for stage in ("before", "after_import", "after_load", "after_prints")}
        stages["added"] = bl.middle([r["memory_mb"]["after_prints"][key] - r["memory_mb"]["before"][key] for r in results])
        report["memory_mb"][key] = stages
    return report


def _spread(entry: dict, unit: str) -> str:
    return f"{entry['median']} {unit} (lowest {entry['min']}, highest {entry['max']}; {entry['n']} runs)"


def text(report: dict) -> str:
    machine = report["machine"]
    lines = [
        "Speaker model speed (speed only: this says nothing about telling people apart)",
        f"{machine['cpu']}, {machine['logical_cpus']} logical CPUs, {machine['system']}, Python {machine['python']}",
        f"Model {report['model']} ({report['numbers_per_print']} numbers per print), {report['threads']} thread, {report['sound']}",
        f"{report['runs']} runs, each a fresh process; {report['repeats_per_run']} calls per length in each run",
        "",
        f"import sherpa-onnx        {_spread(report['import_ms'], 'ms')}",
        f"model load                {_spread(report['load_ms'], 'ms')}",
        f"  each run, in order      {', '.join(f'{value:.0f}' for value in report['load_ms_each_run'])} ms",
        f"first print (2 s)         {_spread(report['first_print_ms'], 'ms')}",
    ]
    for secs, entry in report["print_ms"].items():
        lines.append(f"one print from {secs:>2} s       {_spread(entry, 'ms')}; single calls {entry['fastest_call']} to {entry['slowest_call']} ms over {entry['calls']} calls")
    lines.append(f"live call on 10 s         {_spread(report['live10_ms'], 'ms')}; {report['live10_windows']} windows, a print each")
    names = {"rss": "in RAM (working set)", "private": "held by this process alone", "peak": "peak"}
    for key, stages in report["memory_mb"].items():
        lines.append("")
        lines.append(f"memory, {names[key]}, MB")
        for stage, label in (("before", "before the import"), ("after_import", "after the import"), ("after_load", "after the model load"), ("after_prints", "after the prints"), ("added", "added in all")):
            lines.append(f"  {label:<22}{_spread(stages[stage], 'MB')}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--runs", type=int, default=7, help="fresh processes to measure (default 7)")
    parser.add_argument("--repeats", type=int, default=15, help="calls per length in each run (default 15)")
    parser.add_argument("--json", default="", help="also save the numbers here")
    parser.add_argument("--child", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    if args.runs < 1 or args.repeats < 1:
        parser.error("--runs and --repeats must be at least 1")
    if args.child:
        print(json.dumps(child(args.repeats)))
        return 0
    report = measure(args.runs, args.repeats)
    print(text(report))
    if args.json:
        Path(args.json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json).write_text(json.dumps(report, indent=1), encoding="utf-8")
        print(f"\nSaved {args.json}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
