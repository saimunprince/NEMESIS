"""Check the recorded voice lines: transcribe each mp3 and compare it with its text.

    voice-runtime/venv/Scripts/python.exe -X utf8 tools/check-voice.py [--only PREFIX]

Needs GEMINI_API_KEY. Prints every line whose audio does not say its text (or is not English)
and writes their names to tools/voice-recheck.json; record those again with
`tools/gen-voice.py --force --only <name>`. Lines already checked are remembered in
tools/voice-checked.json, so a run that stops at a limit carries on next time.
"""
from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import sys
import time
from pathlib import Path

from google import genai
from google.genai import types

ROOT = Path(__file__).resolve().parent.parent
LINES = ROOT / "tools" / "voice-lines.en.json"
DONE = ROOT / "tools" / "voice-recorded.json"
CHECKED = ROOT / "tools" / "voice-checked.json"
RECHECK = ROOT / "tools" / "voice-recheck.json"
# Tried in order: when one model's free allowance for the day is used up, the next takes over.
MODELS = ["gemini-2.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash"]
NUMBERS = {"0": "zero", "1": "one", "2": "two", "3": "three", "4": "four", "5": "five", "6": "six", "7": "seven", "8": "eight", "9": "nine", "10": "ten"}
ASK = "Transcribe this audio word for word, with nothing added. Then on a new line write LANGUAGE: and the language spoken."
GOOD = 0.9


# The same word in its other spelling, so a transcript in American spelling still matches.
SAME = {"canceled": "cancelled", "favorite": "favourite", "nonstop": "non stop", "everyday": "every day", "humor": "humour",
        "recognize": "recognise", "minimize": "minimise", "color": "colour", "ok": "okay", "todo": "to do"}


def words(text: str) -> list[str]:
    text = re.sub(r"\b\d{1,2}:\d{2}\b", " ", text.lower())  # time stamps some transcripts carry
    text = text.replace("—", " ").replace("-", " ")
    out: list[str] = []
    for word in re.sub(r"[^a-z0-9' ]", " ", text).replace("'", "").split():
        out.extend(SAME.get(word, NUMBERS.get(word, word)).split())
    return out


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", default="")
    args = parser.parse_args()
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not key:
        print("Set the GEMINI_API_KEY environment variable and run again.")
        return 2
    client = genai.Client(api_key=key)
    lines = json.loads(LINES.read_text(encoding="utf-8"))
    done = json.loads(DONE.read_text(encoding="utf-8")) if DONE.exists() else {}
    checked = json.loads(CHECKED.read_text(encoding="utf-8")) if CHECKED.exists() else {}
    bad: dict[str, str] = {}
    models = list(MODELS)
    looked = 0
    for name, stamp in sorted(done.items()):
        part, line = name.split("/")
        if not line.startswith(args.only):
            continue
        if checked.get(name, {}).get("stamp") == stamp:
            if not checked[name]["ok"]:
                bad[name] = checked[name]["heard"]
            continue
        path = ROOT / "dist" / part / "voice" / f"{line}.mp3"
        reply = None
        for attempt in range(8):
            if not models:
                print(f"STOPPED at {name}: every model's free allowance is used up for today")
                return 1
            try:
                reply = client.models.generate_content(model=models[0], contents=[types.Part.from_bytes(data=path.read_bytes(), mime_type="audio/mpeg"), ASK])
                break
            except Exception as error:  # noqa: BLE001
                message = str(error)
                if "PerDay" in message:
                    models.pop(0)
                    continue
                if ("429" in message or "503" in message) and attempt < 7:
                    time.sleep(30)
                    continue
                print(f"STOPPED at {name}: {message[:200]}")
                return 1
        if reply is None:
            print(f"STOPPED at {name}: no answer")
            return 1
        heard = (reply.text or "").strip()
        spoken, _, language = heard.partition("LANGUAGE:")
        ratio = difflib.SequenceMatcher(None, words(lines[part][line]), words(spoken)).ratio()
        ok = ratio >= GOOD and "english" in language.lower()
        checked[name] = {"stamp": stamp, "ok": ok, "match": round(ratio, 2), "heard": " ".join(heard.split())[:400]}
        CHECKED.write_text(json.dumps(checked, indent=1, sort_keys=True), encoding="utf-8")
        looked += 1
        if not ok:
            bad[name] = checked[name]["heard"]
            print(f"MISMATCH {name} ({ratio:.2f})\n   want:  {lines[part][line]}\n   heard: {checked[name]['heard']}")
        time.sleep(6.5)
    RECHECK.write_text(json.dumps(sorted(bad), indent=1), encoding="utf-8")
    print(f"checked {looked} new, {len(done)} recorded in all, {len(bad)} to record again")
    return 0


if __name__ == "__main__":
    sys.exit(main())
