"""The recording set: one manifest line per audio file, with its transcript and labels.

Human recordings (the owner records them; none are in the repository) live in
tools/voice-bench/recordings/ (git-ignored, apart from the example manifest):

    recordings/manifest.jsonl          one JSON object per line (blank lines are skipped)
    recordings/<speaker>/<mic>-<condition>/<id>.wav    (record.py writes this layout; any
                                                        path under recordings/ is accepted)

A manifest line:

    {"file": "s01/laptop-fan/qc02.wav",  path relative to the manifest's folder
     "kind": "utterance",                utterance | wake | background
     "item": "qc02",                     an id from dataset.json (utterance) or wake.json (wake);
                                         the transcript and labels then come from there
     "text": "...", "lang": "bn",        instead of item: the transcript and bn | en | mixed
     "command": "quick:key/volume_up",   optional: brain or a quick-command label (from the item if any)
     "keywords": ["Rahim"],              optional: terms that must survive (from the item if any)
     "wake": true,                       kind wake without item: should this line wake the assistant
     "speaker": "s01",                   a made-up label, never a name
     "mic": "laptop",                    which microphone: laptop, usb-headset, bt-earbuds, phone...
     "condition": "fan",                 quiet, fan, tv, music, street, kitchen, crowd...
     "distance": "near",                 optional: near | arm | room
     "recorded": "2026-12-20",           optional
     "synthetic": false}                 true only for generated audio

Background lines (kind background) are long stretches of ordinary sound with no wake word; they
give false wakes per hour and need no text.

Speaker, mic and condition are short lowercase labels ([a-z0-9_-]); the report groups by them.
A set is either all human or all synthetic: one manifest never mixes the two, so a synthetic
score can never be read as a human one.

The same records are made for the generated sets (synthetic_speech, synthetic_wake) and for the
older single-folder recordings of record.py (legacy_mine), so every set is scored the same way.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import benchlib as bl

RECORDINGS_DIR = bl.HERE / "recordings"
MANIFEST = RECORDINGS_DIR / "manifest.jsonl"
WAKE_SET = bl.HERE / "wake.json"

KINDS = ("utterance", "wake", "background")
_LABEL = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_ITEM_ID = re.compile(r"^[a-z]{2}\d{2}$")  # the id form of dataset.json and wake.json (benchlib checks the same)
DISTANCES = ("near", "arm", "room")

# The generated sets: what each audio variant stands for in the report.
SYNTH_CONDITION = {"clean": "quiet", "slow": "rate-0_9", "fast": "rate-1_1", "noise": "pink-15db"}
SYNTH_SPEAKER = "tts-piper-mimic3"


def load_wake_set(path: Path = WAKE_SET) -> list[dict]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    problems = validate_wake_set(data)
    if problems:
        raise ValueError("wake.json is not valid: " + "; ".join(problems))
    return data["items"]


def validate_wake_set(data: dict) -> list[str]:
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list) or not items:
        return ["'items' must be a non-empty list"]
    problems, seen = [], set()
    for index, item in enumerate(items):
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            problems.append(f"item {index}: needs an id")
            continue
        where = item["id"]
        if not re.match(r"^[a-z]{2}\d{2}$", where):
            problems.append(f"{where}: id must look like wk01")
        if where in seen:
            problems.append(f"{where}: duplicate id")
        seen.add(where)
        if not isinstance(item.get("text"), str) or not item["text"].strip():
            problems.append(f"{where}: missing text")
        if not isinstance(item.get("wake"), bool):
            problems.append(f"{where}: wake must be true or false")
        if item.get("lang") not in bl.LANGS:
            problems.append(f"{where}: lang must be one of {bl.LANGS}")
    return problems


def read_manifest(path: Path) -> list[dict]:
    """The raw lines of a manifest (blank lines skipped). A bad JSON line raises with its number."""
    records = []
    for number, line in enumerate(Path(path).read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            record = json.loads(line)
        except json.JSONDecodeError as error:
            raise ValueError(f"line {number}: not JSON ({error.msg})") from None
        if not isinstance(record, dict):
            raise ValueError(f"line {number}: not an object")
        record["_line"] = number
        records.append(record)
    return records


def resolve(records: list[dict], root: Path, dataset: list[dict] | None = None, wake_set: list[dict] | None = None,
            check_files: bool = True) -> tuple[list[dict], list[str]]:
    """Manifest lines -> (clips ready to score, every problem found). Clips with a problem are left out."""
    dataset = {item["id"]: item for item in (dataset if dataset is not None else bl.load_dataset())}
    wakes = {item["id"]: item for item in (wake_set if wake_set is not None else load_wake_set())}
    clips, problems, seen = [], [], set()
    synthetic_flags = set()
    for record in records:
        where = f"line {record.get('_line', '?')}"
        bad = []
        file = record.get("file")
        if not isinstance(file, str) or not file.strip():
            problems.append(f"{where}: missing file")
            continue
        where = f"{where} ({file})"
        path = (Path(root) / file).resolve()
        try:
            path.relative_to(Path(root).resolve())
        except ValueError:
            bad.append("file must be inside the manifest's folder")
        if file in seen:
            bad.append("the same file is listed twice")
        seen.add(file)
        kind = record.get("kind", "utterance")
        if kind not in KINDS:
            bad.append(f"kind must be one of {KINDS}")
        for key in ("speaker", "mic", "condition"):
            if not isinstance(record.get(key), str) or not _LABEL.match(record[key]):
                bad.append(f"{key} must be a short lowercase label ([a-z0-9_-])")
        if not isinstance(record.get("synthetic"), bool):
            bad.append("synthetic must be true or false")
        else:
            synthetic_flags.add(record["synthetic"])
        if "distance" in record and record["distance"] not in DISTANCES:
            bad.append(f"distance must be one of {DISTANCES}")
        if "recorded" in record and not (isinstance(record["recorded"], str) and _DATE.match(record["recorded"])):
            bad.append("recorded must be a date like 2026-12-20")
        clip = {
            "key": file, "path": path, "kind": kind, "item": record.get("item"),
            "speaker": record.get("speaker"), "mic": record.get("mic"), "condition": record.get("condition"),
            "distance": record.get("distance", ""), "synthetic": record.get("synthetic"),
            "text": None, "lang": None, "command": None, "keywords": [], "wake": None,
        }
        item_id = record.get("item")
        if item_id not in (None, "") and not (isinstance(item_id, str) and _ITEM_ID.match(item_id)):
            # A list or number here would crash the lookup below: name the line instead.
            bad.append("item must be an id like qc01")
            item_id = None
        if kind == "utterance":
            item = dataset.get(item_id) if item_id else None
            if item_id and item is None:
                bad.append(f"item {record['item']} is not in dataset.json")
            if item:
                clip.update(text=item["text"], lang=item["lang"], command=bl.command_label(item), keywords=list(item.get("keywords", [])),
                            category=item["category"])
            else:
                if not isinstance(record.get("text"), str) or not record["text"].strip():
                    bad.append("an utterance needs item or text")
                if record.get("lang") not in bl.LANGS:
                    bad.append(f"lang must be one of {bl.LANGS}")
                clip.update(text=record.get("text"), lang=record.get("lang"), category="own")
                # Free text has no route unless the line says so: it is then not scored for commands.
                clip["command"] = record.get("command")
            if "command" in record:
                if not bl.valid_command_label(record["command"]):
                    bad.append("command must be brain or a quick-command label")
                else:
                    clip["command"] = record["command"]
            if "keywords" in record:
                if not isinstance(record["keywords"], list) or not all(isinstance(k, str) and k.strip() for k in record["keywords"]):
                    bad.append("keywords must be a list of strings")
                else:
                    clip["keywords"] = record["keywords"]
        elif kind == "wake":
            item = wakes.get(item_id) if item_id else None
            if item_id and item is None:
                bad.append(f"item {record['item']} is not in wake.json")
            if item:
                clip.update(text=item["text"], lang=item["lang"], wake=item["wake"])
            else:
                if not isinstance(record.get("wake"), bool):
                    bad.append("a wake line needs item or wake: true/false")
                clip.update(text=record.get("text") or "", lang=record.get("lang") or "", wake=record.get("wake"))
        if check_files and not bad:
            problem = audio_problem(path)
            if problem:
                bad.append(problem)
        if bad:
            problems.append(f"{where}: " + "; ".join(bad))
            continue
        clips.append(clip)
    if len(synthetic_flags) > 1:
        problems.append("the manifest mixes synthetic and human recordings: keep them in separate sets")
        clips = []
    return clips, problems


def audio_problem(path: Path) -> str | None:
    """Why a file cannot be scored, or None."""
    if not Path(path).is_file():
        return "file not found"
    try:
        import wave

        with wave.open(str(path), "rb") as src:
            if src.getsampwidth() != 2:
                return "only 16-bit WAV is supported"
            if src.getnframes() == 0:
                return "the file is empty"
    except Exception as error:  # noqa: BLE001 — any unreadable file is a problem to report
        return f"not a readable WAV ({error})"
    return None


def load(path: Path = MANIFEST, check_files: bool = True) -> tuple[list[dict], list[str]]:
    path = Path(path)
    if not path.is_file():
        return [], [f"no manifest at {path}"]
    try:
        records = read_manifest(path)
    except ValueError as error:
        return [], [str(error)]
    return resolve(records, path.parent, check_files=check_files)


def is_synthetic(clips: list[dict]) -> bool:
    return bool(clips) and all(clip["synthetic"] for clip in clips)


# ── Generated and older sets, as the same clip records ───────────────────────


def synthetic_speech(audio_root: Path = bl.AUDIO_DIR, variants=bl.VARIANTS, dataset: list[dict] | None = None) -> list[dict]:
    """The TTS speech set (make_audio.py: audio/tts/<variant>/<id>.wav). Synthetic."""
    records = []
    for item in dataset if dataset is not None else bl.load_dataset():
        for variant in variants:
            path = bl.clip_path("tts", variant, item["id"], audio_root)
            if path.exists():
                records.append({"file": f"tts/{variant}/{item['id']}.wav", "kind": "utterance", "item": item["id"],
                                "speaker": SYNTH_SPEAKER, "mic": "none", "condition": SYNTH_CONDITION[variant], "synthetic": True})
    return resolve(records, audio_root, dataset=dataset, check_files=False)[0]


def synthetic_wake(audio_root: Path = bl.AUDIO_DIR, variants=("clean", "noise"), wake_set: list[dict] | None = None) -> list[dict]:
    """The TTS wake set (bench.py synth: audio/tts-wake/<variant>/<id>.wav). Synthetic."""
    records = []
    for item in wake_set if wake_set is not None else load_wake_set():
        for variant in variants:
            path = bl.clip_path("tts-wake", variant, item["id"], audio_root)
            if path.exists():
                records.append({"file": f"tts-wake/{variant}/{item['id']}.wav", "kind": "wake", "item": item["id"],
                                "speaker": SYNTH_SPEAKER, "mic": "none", "condition": SYNTH_CONDITION[variant], "synthetic": True})
    return resolve(records, audio_root, dataset=[], wake_set=wake_set, check_files=False)[0]


def legacy_mine(audio_root: Path = bl.AUDIO_DIR, dataset: list[dict] | None = None) -> list[dict]:
    """Recordings made by record.py before the manifest (audio/mine/clean/<id>.wav): human,
    speaker, mic and room unknown."""
    records = []
    for item in dataset if dataset is not None else bl.load_dataset():
        path = bl.clip_path("mine", "clean", item["id"], audio_root)
        if path.exists():
            records.append({"file": f"mine/clean/{item['id']}.wav", "kind": "utterance", "item": item["id"],
                            "speaker": "owner", "mic": "unknown", "condition": "unknown", "synthetic": False})
    return resolve(records, audio_root, dataset=dataset, check_files=False)[0]


def manifest_line(file: str, kind: str, item: str, speaker: str, mic: str, condition: str, recorded: str = "",
                  distance: str = "") -> str:
    """One manifest line for a human recording (record.py appends these)."""
    record = {"file": file, "kind": kind, "item": item, "speaker": speaker, "mic": mic, "condition": condition, "synthetic": False}
    if distance:
        record["distance"] = distance
    if recorded:
        record["recorded"] = recorded
    return json.dumps(record, ensure_ascii=False)
