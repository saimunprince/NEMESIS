"""Step 1 of the identity bench: speaker prints of a folder of recordings, made as the app makes them.

    voice-runtime/venv/Scripts/python.exe tools/identity-bench/voice_embed.py <root> [--out prints.json]

    <root>/<person>/[<condition>/]*.wav              people to enrol
    <root>/_unknown/[<person>/[<condition>/]]*.wav   people who are NOT enrolled
    <root>/_attack/<person>/[<condition>/]*.wav      a recording of <person> played back

16-bit PCM WAV at any rate; stereo is averaged to mono. A person's clips are taken in name order,
the loose files first, then each condition folder (clip2 comes before clip10).

Every clip is printed twice, by the app's own code (jarvis_voice.speaker.embed):
    print    one print of the whole clip, as an enrolment recording is printed
             (POST /beta/speaker/embed: at least 2 s of speech, 8,000 to 48,000 Hz, and no more
             sound than that route takes: about 32 s at 16 kHz, 11 s at 48 kHz)
    probes   the prints of live speech, as the SpeakerTap makes them (at least 1.2 s of speech;
             a clip of 8 s or more is cut into windows, each printed by itself; the first 30 s)
A clip the app would turn away (too short, too quiet, too loud) gets no print and the reason.

Writes one JSON file: the model, each clip's length, its prints and the time each took, the
model's load time and this process's memory before and after. Step 2 is score.js.

Only people who agreed. The recordings and the prints file are biometric data: they stay on this
PC, are never committed (see .gitignore here) and are deleted when the measuring is done.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import benchlib as bl


def b64_length(byte_count: int) -> int:
    return 4 * ((byte_count + 2) // 3)


def enrol_print(speaker: Any, pcm: bytes, rate: int) -> dict:
    """One print of the whole clip, as the app prints an enrolment recording, or why it would not."""
    if not bl.ENROL_RATE_MIN <= rate <= bl.ENROL_RATE_MAX:
        return {"ok": False, "reason": "bad_rate"}
    if b64_length(len(pcm)) > bl.ENROL_MAX_B64:
        return {"ok": False, "reason": "too_long"}
    return speaker.embed(pcm, rate, min_speech_secs=bl.ENROL_MIN_SPEECH_SECS)


def live_prints(speaker: Any, pcm: bytes, rate: int) -> dict:
    """The prints of live speech, as the SpeakerTap makes them: windows, and no more than it holds."""
    held = pcm[: int(speaker.MAX_STRETCH_SECS * rate) * 2]
    return speaker.embed(held, rate, windows=True, check_end=True)


def embed_clip(speaker: Any, clip: dict) -> dict:
    """One clip -> its entry in the prints file."""
    item = {"set": clip["set"], "person": clip["person"], "condition": clip["condition"], "file": clip["file"]}
    try:
        pcm, rate, channels = bl.read_wav16(clip["path"])
    except (OSError, ValueError) as error:
        reason = f"bad_file: {error}"
        item.update(rate=0, channels=0, secs=0.0, speech_secs=None, level_db=None, print=None, print_reason=reason, print_ms=0.0,
                    probes=[], probes_reason=reason, probes_ms=0.0)
        return item
    started = time.perf_counter()
    enrol = enrol_print(speaker, pcm, rate)
    enrol_ms = (time.perf_counter() - started) * 1000
    started = time.perf_counter()
    live = live_prints(speaker, pcm, rate)
    live_ms = (time.perf_counter() - started) * 1000
    quality = enrol.get("quality") or live.get("quality") or {}
    item.update(
        rate=rate,
        channels=channels,
        secs=round(len(pcm) / 2 / rate, 3),
        speech_secs=quality.get("speech_secs"),
        level_db=quality.get("level_db"),
        print=enrol["probes"][0] if enrol.get("ok") else None,
        print_reason="" if enrol.get("ok") else str(enrol.get("reason") or "no_print"),
        print_ms=round(enrol_ms, 1),
        probes=live["probes"] if live.get("ok") else [],
        probes_reason="" if live.get("ok") else str(live.get("reason") or "no_print"),
        probes_ms=round(live_ms, 1),
    )
    return item


def run(root: Path, log=print) -> dict | None:
    """Prints of every clip under the root, or None (with the reason logged) when it cannot be done."""
    memory = {"start": bl.process_memory()}
    clips, notes = bl.collect_clips(root)
    for note in notes:
        log(f"Note: {note}")
    if not clips:
        log(f"No WAV files found under {root}. The layout is <root>/<person>/[<condition>/]*.wav")
        return None

    from jarvis_voice import speaker

    if not speaker.available():
        log("The speaker model is not installed. Get it with: node tools/fetch-offline-models.js --speaker")
        return None
    started = time.perf_counter()
    import sherpa_onnx  # noqa: F401 - timed apart from the model, which the loader would import itself

    import_secs = time.perf_counter() - started
    memory["after_import"] = bl.process_memory()
    started = time.perf_counter()
    extractor = speaker._load()  # the app's own loader; it has no public name
    load_secs = time.perf_counter() - started
    if extractor is None:
        log("The speaker model did not load.")
        return None
    memory["after_load"] = bl.process_memory()

    items = []
    for count, clip in enumerate(clips, 1):
        items.append(embed_clip(speaker, clip))
        if count % 25 == 0:
            log(f"  {count}/{len(clips)} clips")
    memory["end"] = bl.process_memory()
    return {
        "format": bl.FORMAT,
        "version": bl.FORMAT_VERSION,
        "modality": "voice",
        "model": {"name": speaker.model_name(), "version": str(extractor.dim)},
        "made": datetime.now().isoformat(timespec="seconds"),
        "machine": bl.machine(),
        # The app's own settings that shaped these prints.
        "app": {
            "enrol_min_speech_secs": bl.ENROL_MIN_SPEECH_SECS,
            "live_min_speech_secs": speaker.MIN_SPEECH_SECS,
            "window_secs": speaker.WINDOW_SECS,
            "max_windows": speaker.MAX_WINDOWS,
            "max_stretch_secs": speaker.MAX_STRETCH_SECS,
        },
        "load": {"import_secs": round(import_secs, 3), "model_secs": round(load_secs, 3)},
        "memory_mb": memory,
        "notes": notes,
        "items": items,
    }


def write_prints(doc: dict, path: Path) -> None:
    """The header readable, each clip on one line."""
    head = {key: value for key, value in doc.items() if key != "items"}
    lines = ",\n".join("  " + json.dumps(item, ensure_ascii=False, separators=(",", ":")) for item in doc["items"])
    text = json.dumps(head, ensure_ascii=False, indent=1)[:-2] + ',\n "items": [\n' + lines + "\n ]\n}\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def summary(doc: dict) -> str:
    items = doc["items"]
    lines = [
        f"Speaker model: {doc['model']['name']} ({doc['model']['version']} numbers per print)",
        f"Load: import sherpa-onnx {doc['load']['import_secs']:.2f} s, model {doc['load']['model_secs']:.2f} s",
    ]
    memory = doc["memory_mb"]
    if memory.get("start"):
        key = "rss" if "rss" in memory["start"] else "peak"
        lines.append(f"Memory ({key}, MB): " + ", ".join(f"{name.replace('_', ' ')} {memory[name].get(key)}" for name in ("start", "after_import", "after_load", "end") if memory.get(name)))
    for kind, title in (("enrolled", "People"), ("unknown", "Not enrolled"), ("attack", "Played back")):
        own = [item for item in items if item["set"] == kind]
        if not own:
            continue
        people: dict[str, int] = {}
        for item in own:
            people[item["person"] or "(no name)"] = people.get(item["person"] or "(no name)", 0) + 1
        lines.append(f"{title}: {len(own)} clip(s), by label: {', '.join(f'{name} {count}' for name, count in people.items())}")
    lines.append(f"Enrolment print: {sum(1 for item in items if item['print'])} of {len(items)} clips. Live prints: {sum(1 for item in items if item['probes'])} of {len(items)} clips.")
    for item in items:
        if item["print_reason"] or item["probes_reason"]:
            lines.append(f"  {item['file']}: enrolment {item['print_reason'] or 'ok'}, live {item['probes_reason'] or 'ok'}")
    timed = [item["print_ms"] for item in items if item["print"]]
    if timed:
        spread = bl.middle(timed)
        lengths = [item["secs"] for item in items if item["print"]]
        lines.append(f"One print: median {spread['median']} ms (lowest {spread['min']}, highest {spread['max']}) over {spread['n']} clips of {min(lengths):.1f} to {max(lengths):.1f} s")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("root", help="the folder of recordings")
    parser.add_argument("--out", default="", help="the prints file (default: results/<root name>.prints.json here)")
    args = parser.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    root = Path(args.root)
    if not root.is_dir():
        print(f"{root} is not a folder.")
        return 2
    doc = run(root)
    if doc is None:
        return 2
    out = Path(args.out) if args.out else bl.RESULTS_DIR / f"{root.resolve().name}.prints.json"
    write_prints(doc, out)
    print(summary(doc))
    print(f"Saved {out}")
    print(f"Next: node tools/identity-bench/score.js {out}")
    print("The recordings and this file are biometric data: keep them on this PC and delete them when you are done.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
