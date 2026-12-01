"""Record the onboarding and tour voice lines in English with Gemini TTS.

    voice-runtime/venv/Scripts/python.exe -X utf8 tools/gen-voice.py [--live] [--only PREFIX] [--force] [--limit N]

--live speaks each line through Gemini Live (the app's "Standard" voice) instead of Gemini TTS:
a little less expressive, but it has no requests-per-day limit, so it works on a free key.

Text:      tools/voice-lines.en.json  (the same text tools/patch-bundle.js shows as the caption)
Direction: tools/voice-meta.json      (how each character speaks, and the mood of each line)
Output:    dist/onboarding/voice/<character>-<line>.mp3, dist/tour/voice/<character>-<line>.mp3

The Gemini key comes from the GEMINI_API_KEY environment variable (the key saved inside the
Jarvis app is encrypted and is not read here).
Lines already recorded are skipped (tools/voice-recorded.json remembers the text each file was
made from), so a run that stops at the key's limit carries on where it left off next time.
A free key allows only 10 lines a DAY on this model (measured 2026-12-01), so the full set needs a
key with paid usage enabled; the script paces itself to about 9 lines a minute.
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import io
import json
import os
import re
import sys
import time
from pathlib import Path

import numpy as np
import soundfile
from google import genai
from google.genai import types

ROOT = Path(__file__).resolve().parent.parent
LINES = ROOT / "tools" / "voice-lines.en.json"
META = ROOT / "tools" / "voice-meta.json"
DONE = ROOT / "tools" / "voice-recorded.json"
OUT = {"onboarding": ROOT / "dist" / "onboarding" / "voice", "tour": ROOT / "dist" / "tour" / "voice"}

MODEL = "gemini-3.8-flash-tts"
LIVE_MODEL = "gemini-3.8-live"
# The same instruction the engine gives Gemini Live when it only lends its voice (tts_gemini.py).
LIVE_INSTRUCTION = (
    "You are the speaking voice of Jarvis. Each message you receive is one line of a script, in two parts. "
    "DELIVERY says how the line is performed: the mood, pace and volume. LINE holds the words. "
    "Speak the LINE out loud exactly as written, word for word, in English, performed the way DELIVERY "
    "describes. Your whole reply is the spoken LINE: no greeting, no comment, nothing added or left out."
)
VOICES = {"male": "Charon", "female": "Aoede"}
RATE = 24000
# The billing stop is gone from the tour and has no text; its old files were deleted.
UNUSED = re.compile(r"-(billing)$")
LANGUAGE = "Speak natural, warm English with a neutral international accent."
# The butler is described in plain words, with no film or actor named.
JARVIS_STYLE = "Say briskly, in the crisp, composed, quietly amused voice of an impeccable English butler"
SECONDS_BETWEEN = 6.5  # ~9 a minute: under the free key's per-minute limit


def app_key() -> str:
    return os.environ.get("GEMINI_API_KEY", "").strip()


def character_of(key: str, meta: dict) -> str:
    return max((cid for cid in meta if not cid.startswith(("_", "tour:")) and key.startswith(cid + "-")), key=len)


def direction(part: str, key: str, meta: dict) -> str:
    """One style sentence for the line: the character's voice, then the mood of this moment."""
    cid = character_of(key, meta)
    line = key[len(cid) + 1 :]
    voice = meta[cid]
    style = JARVIS_STYLE if cid == "male_jarvis" else str(voice.get("style") or "")
    moments = meta.get(f"tour:{cid}", {}).get("moments", {}) if part == "tour" else (voice.get("moments") or {})
    if part == "tour" and not style:
        style = str(meta.get(meta.get(f"tour:{cid}", {}).get("voiceFrom", cid), {}).get("style") or "")
    moment = str(moments.get(line) or "")
    return " ".join(piece for piece in (style.rstrip(".") + ".", LANGUAGE, moment) if piece.strip(". "))


def record(client: genai.Client, voice: str, text: str, style: str) -> bytes:
    response = client.models.generate_content(
        model=MODEL,
        contents=[{"role": "user", "parts": [{"text": text, "speech_metadata": {"style": style}}]}],
        config=types.GenerateContentConfig(
            response_modalities=["AUDIO"],
            speech_config=types.SpeechConfig(voice_config=types.VoiceConfig(voice=voice)),
        ),
    )
    pcm = b""
    for candidate in response.candidates or []:
        for part in (candidate.content.parts if candidate.content else None) or []:
            if part.inline_data and part.inline_data.data:
                pcm += part.inline_data.data
    if len(pcm) < RATE:  # under half a second: nothing usable came back
        raise RuntimeError("no audio returned")
    return pcm


async def _record_live(client: genai.Client, voice: str, text: str, style: str) -> bytes:
    config = types.LiveConnectConfig(
        response_modalities=[types.Modality.AUDIO],
        speech_config=types.SpeechConfig(voice_config=types.VoiceConfig(prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice))),
        system_instruction=LIVE_INSTRUCTION,
    )
    pcm = b""
    # A fresh session per line: Live counts every earlier line of a session again as input.
    async with client.aio.live.connect(model=LIVE_MODEL, config=config) as session:
        await session.send_client_content(
            turns=types.Content(role="user", parts=[types.Part(text=f"DELIVERY: {style}\nLINE: {text}")]),
            turn_complete=True,
        )
        async for message in session.receive():
            if message.data:
                pcm += message.data
            if message.server_content and message.server_content.turn_complete:
                break
    if len(pcm) < RATE:
        raise RuntimeError("no audio returned")
    return pcm


def record_live(client: genai.Client, voice: str, text: str, style: str) -> bytes:
    return asyncio.run(asyncio.wait_for(_record_live(client, voice, text, style), 90))


def to_mp3(pcm: bytes) -> bytes:
    samples = np.frombuffer(pcm, dtype=np.int16)
    out = io.BytesIO()
    soundfile.write(out, samples, RATE, format="MP3")
    return out.getvalue()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", default="", help="record only lines whose name starts with this (e.g. male_jarvis-intro)")
    parser.add_argument("--force", action="store_true", help="record again even if the text has not changed")
    parser.add_argument("--limit", type=int, default=0, help="stop after this many lines")
    parser.add_argument("--live", action="store_true", help="speak through Gemini Live (no daily limit on a free key)")
    args = parser.parse_args()

    key = app_key()
    if not key:
        print("No Gemini key: set the GEMINI_API_KEY environment variable and run again.")
        return 2
    client = genai.Client(api_key=key)
    lines = json.loads(LINES.read_text(encoding="utf-8"))
    meta = json.loads(META.read_text(encoding="utf-8"))
    done = json.loads(DONE.read_text(encoding="utf-8")) if DONE.exists() else {}

    todo = []
    for part in ("tour", "onboarding"):
        for name, text in lines[part].items():
            if not text or UNUSED.search(name) or not name.startswith(args.only):
                continue
            style = direction(part, name, meta)
            stamp = hashlib.sha256(f"{MODEL}|{style}|{text}".encode("utf-8")).hexdigest()[:16]
            # A line counts as recorded whichever of the two voices made it.
            if not args.force and str(done.get(f"{part}/{name}", "")).split(":")[-1] == stamp and (OUT[part] / f"{name}.mp3").exists():
                continue
            todo.append((part, name, text, style, stamp))
    if args.limit:
        todo = todo[: args.limit]
    print(f"{len(todo)} line(s) to record")

    made = 0
    skipped: list[str] = []
    for index, (part, name, text, style, stamp) in enumerate(todo):
        gender = "male" if name.startswith("male_") else "female"
        pcm = b""
        for attempt in range(4):
            try:
                pcm = (record_live if args.live else record)(client, VOICES[gender], text, style)
                break
            except Exception as error:  # noqa: BLE001 — report and decide by the message
                message = str(error) or type(error).__name__
                daily = "PerDay" in message or "per day" in message.lower()
                if daily or "API key" in message or "401" in message or "403" in message:
                    print(f"STOPPED at {part}/{name}: {message[:300]}")
                    print(f"recorded {made} this run, {len(todo) - index} still to do")
                    return 1
                # A rate limit, a dropped connection or an empty answer: wait and try the line again.
                wait = 60 if "429" in message else 8
                print(f"  {name}: {message[:80]} — trying again in {wait} s")
                time.sleep(wait)
        if not pcm:
            # One stubborn line does not hold up the rest; the next run picks it up.
            skipped.append(f"{part}/{name}")
            continue
        (OUT[part] / f"{name}.mp3").write_bytes(to_mp3(pcm))
        done[f"{part}/{name}"] = f"live:{stamp}" if args.live else stamp
        DONE.write_text(json.dumps(done, indent=1, sort_keys=True), encoding="utf-8")
        made += 1
        print(f"  {part}/{name}.mp3  {len(pcm) / 2 / RATE:.1f} s")
        if index + 1 < len(todo):
            time.sleep(2.0 if args.live else SECONDS_BETWEEN)
    if skipped:
        print(f"recorded {made} line(s); {len(skipped)} could not be recorded: {' '.join(skipped)}")
        return 1
    print(f"recorded {made} line(s); nothing left to do")
    return 0


if __name__ == "__main__":
    sys.exit(main())
