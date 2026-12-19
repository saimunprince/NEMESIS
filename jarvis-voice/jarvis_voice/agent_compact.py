"""Conversation length: Claude Code's own auto-compact, the extra instructions for its summary, the
line Jarvis says while it runs, and reading the session notebook. Split out of agent.py."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

from jarvis_voice import usage

# Baat-cheet ki lambai — Claude Code ki official auto-compact, us ki APNI had par:
# had ke qareeb CLI khud purani baat ki summary bana kar usi chat mein aage chalta
# hai. Hum koi window nahi dete (31 Oct 2026: "jo Claude ka
# official hai wohi"). Naapa (CLI 2.1.294, `get_context_usage`): 5.5 models
# (Haiku / Sonnet / Opus) 10 lakh window → compact 9,67,000 par; 4.5 models aur
# jo naam CLI na pehchane (jaise OpenRouter ka "anthropic/claude-haiku-5.5") 2 lakh
# → 1,67,000. Docs: code.claude.com/docs/en/model-config ("about 967K tokens by default").
# CLI window ke aakhir mein itni jagah summary aur agle jawab ke liye chhorta hai.
COMPACT_RESERVE_TOKENS = 33_000


# Ring ki had baat-cheet ke shuru mein CLI se ek dafa poochhi jati hai; itni der intezar.
COMPACT_POINT_WAIT_SECS = 10.0


# Compact ki summary likhne wale ko hamari izafi hidayat — Claude Code ka official
# PreCompact hook (code.claude.com/docs/en/hooks#precompact). Compact khud Claude ka
# hai (kab, kaise, kya bachta hai); hum sirf ye batate hain ke kya zaroor bache.
# Claude ka apna summary prompt coding ke kaam ke liye hai (files, code, errors) —
# Jarvis ki chat ek insaan ki zindagi hai, jo saalon ek hi chat mein reh sakta hai.
# SDK ke callback ka `systemMessage` hi CLI hidayat ki tarah parhta hai. Lab mein
# naapa (18 Nov 2026, CLI 2.1.318, asli CLI + naqli server): ye matn summary ki
# request ke "Additional Instructions:" mein pohnchta hai; PreCompact ka
# `hookSpecificOutput` CLI rad karta hai ("invalid answer"). CLI ki had 10,000 harf.
COMPACT_INSTRUCTIONS = (
    "IMPORTANT: this is a written summary for continuity, not a reply to the user. Do not start with <for-me> or any <quiet:…> "
    "tag, do not use stage directions like [warm], and do not answer their last message. Use exactly the <analysis> and "
    "<summary> format described above.\n\n"
    "This is a long-running spoken conversation between the user and their personal assistant, not a coding session. "
    "The user may keep talking in this same conversation for months, so this summary is how you will remember them. "
    "Besides the sections above, keep these in full detail:\n"
    "- Who the user is: their name and what they like to be called, family, friends and colleagues (names and relationships), "
    "work, places, routines, health, likes and dislikes, goals and worries.\n"
    "- Everything either of you promised, planned or agreed to follow up on, with dates and times.\n"
    "- How the user wants you to talk and behave: language, tone, nicknames, what to avoid, and any rules they set.\n"
    "- Important facts, names, numbers and dates from files, links, screenshots or tasks you handled for them, and what is still unfinished.\n"
    "- How the user has been feeling lately and anything emotionally important they shared.\n"
    "- The topic you were in the middle of, so you can carry on naturally.\n"
    "Quote the user's own words where they matter, in the language they used (for example Bangla). "
    "Leave out greetings and small talk that carry no information."
)


# Compact ke waqt Jarvis ki apni ek line (dimagh us waqt summary likh raha hota hai,
# bol nahi sakta). Zubaan wohi jo Jarvis abhi bol rahi thi (English / Bangla); Bangla
# ki likhai (Bengali / Roman) awaaz ki settings se. Bangla mein jins ka farq nahi.
COMPACT_LINES: dict[str, dict[str, str]] = {
    "start": {
        "en": "One moment — I'm gathering up our long conversation so I keep remembering all of it. I'll answer right after.",
        "bengali": "এক মিনিট — আমাদের লম্বা কথাগুলো গুছিয়ে নিচ্ছি, যাতে সব মনে থাকে। তারপরই উত্তর দিচ্ছি।",
        "roman": "Ek minute — amader lomba kothagulo guchiye nicchi, jate shob mone thake. Tarporei uttor dicchi.",
    },
    "failed": {
        "en": "I couldn't gather up our conversation just now. Please say that again and I'll try once more.",
        "bengali": "এই মুহূর্তে কথাগুলো গুছিয়ে নিতে পারলাম না। আরেকবার বলুন, আমি আবার চেষ্টা করছি।",
        "roman": "Ei muhurte kothagulo guchiye nite parlam na. Arekbar bolun, ami abar cheshta korchi.",
    },
}


_BENGALI = re.compile(r"[\u0980-\u09ff]")


# Roman Bangla ke aam lafz (English mein na hone wale) — teen mil jayen to Bangla.
_BANGLA_WORDS = frozenset({
    "ami", "amar", "amake", "amra", "tumi", "tomar", "tomake", "apni", "apnar", "apnake", "tui", "tor", "eta", "ota",
    "ei", "oi", "ki", "keno", "kemon", "kothay", "kokhon", "kobe", "ache", "achi", "acho", "achen", "nai", "nei", "na",
    "hae", "hya", "ji", "thik", "bhalo", "valo", "kharap", "ekhon", "ekhoni", "ekta", "ektu", "onek", "shob", "sob",
    "kichu", "ar", "kintu", "tai", "jodi", "tahole", "korchi", "korbo", "koro", "korun", "korte", "kore", "hobe",
    "hoyeche", "holo", "bolo", "bolun", "dekho", "dekhun", "jani", "chai", "pari", "parbo", "kotha", "kaj", "aj", "kal",
})


# Compact ke baad CLI summary isi jumle se shuru karta hai; model ne <summary> likhi ho
# to us ka matn "Summary:" ke saath aata hai (naapa, CLI 2.1.318).
COMPACT_SUMMARY_START = "This session is being continued from a previous conversation"


def summary_ok(text: str) -> bool:
    """Compact ki summary sahi shakal mein bani? (Na bani ho to model ne kuch aur likha — purani baat gayi.)"""
    body = str(text or "").split("</system-reminder>", 1)[-1]
    return "Summary:" in body and "<for-me>" not in body[:300]


def speaks_bangla(text: str) -> bool:
    """Jarvis abhi Bangla bol rahi thi? (Bengali likhai, ya Roman ke teen aam lafz.)"""
    text = str(text or "")
    if _BENGALI.search(text):
        return True
    return len(set(re.findall(r"[a-z]+", text.lower())) & _BANGLA_WORDS) >= 3


def compact_line(kind: str, recent: str, gender: str, script: str) -> str:
    """Compact ki line ("start" / "failed") — Jarvis ki abhi wali zubaan mein. Khali `recent` = English."""
    lines = COMPACT_LINES[kind]
    if not speaks_bangla(recent):
        return lines["en"]
    return lines["roman" if script == "roman" else "bengali"]


def compact_point(model: str) -> tuple[int, int]:
    """(window, compact ki had) — jab tak CLI khud na bataye (naapa hua andaza)."""
    name = model.lower()
    # Gemini (muft key, gemini_relay.py): CLI is naam ko nahi pehchanta — anjaan naam = 2 lakh.
    small = "4-5" in name or "4.5" in name or ("/" in name and "haiku" in name) or name.startswith("gemini")
    window = 200_000 if small else 1_000_000
    return window, window - COMPACT_RESERVE_TOKENS


# Purani notebook kholte waqt us ki aakhri lambai: file ke aakhir se itna parhte hain.
NOTEBOOK_TAIL_BYTES = 2 * 1024 * 1024


def context_tokens(usage: Any, *, with_output: bool = True) -> int:
    """Ek model call ka poora context (tokens): naya + cache se parha + cache mein likha + jawab.

    Claude Code bhi apni had isi ginti par naapta hai. `/context` (`get_context_usage`)
    har dafa 5 `count_tokens` calls karta hai (naapa) — is liye har jawab par nahi,
    sirf shuru mein ek dafa (compact ki had jaanne ke liye).
    `with_output=False`: stream ka shuru — wahan jawab ka 1 token pehle se likha hota hai.
    """
    if not isinstance(usage, dict):
        return 0
    total = 0
    keys = ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens") + (("output_tokens",) if with_output else ())
    for key in keys:
        try:
            total += max(0, int(usage.get(key) or 0))
        except (TypeError, ValueError):
            continue
    return total


def notebook_context(home: str, session_id: str) -> int:
    """Purani notebook ki aakhri lambai: aakhri jawab ka `usage`. 0 = pata nahi.

    Aakhri cheez compact ho (us ke baad koi jawab nahi) to bhi 0 — nayi lambai agle
    jawab ke saath aati hai. Sirf file ka aakhri hissa parha jata hai (bari PDF wali
    notebook 10 MB+ hoti hai).
    """
    if not home or not session_id:
        return 0
    try:
        paths = [path for path in (Path(home) / "projects").glob(f"*/{session_id}.jsonl") if path.is_file()]
    except OSError:
        return 0
    for path in paths:
        try:
            with path.open("rb") as handle:
                size = handle.seek(0, os.SEEK_END)
                handle.seek(max(0, size - NOTEBOOK_TAIL_BYTES))
                tail = handle.read().decode("utf-8", errors="replace")
        except OSError:
            continue
        for line in reversed(tail.splitlines()):
            try:
                entry = json.loads(line)
            except ValueError:
                continue  # aadhi kati pehli line
            if not isinstance(entry, dict):
                continue
            if entry.get("type") == "system" and entry.get("subtype") == "compact_boundary":
                return 0
            message = entry.get("message")
            if entry.get("type") != "assistant" or entry.get("isSidechain") or not isinstance(message, dict):
                continue
            used = context_tokens(message.get("usage"))
            if used:
                return used
    return 0


_COMPACT_MARK = re.compile(rb'"subtype"\s*:\s*"compact_boundary"')


def notebook_summarized(home: str, session_id: str) -> bool:
    """Is chat mein kabhi compact hua? (app ka ring phir hamesha dikhta hai)."""
    if not home or not session_id:
        return False
    try:
        paths = [path for path in (Path(home) / "projects").glob(f"*/{session_id}.jsonl") if path.is_file()]
        return any(_COMPACT_MARK.search(path.read_bytes()) for path in paths)
    except OSError:
        return False


def notebook_last_words(home: str, session_id: str) -> str:
    """Purani notebook mein Jarvis ke aakhri bole hue lafz (zubaan pehchanne ke liye). Khali = pata nahi."""
    if not home or not session_id:
        return ""
    try:
        paths = [path for path in (Path(home) / "projects").glob(f"*/{session_id}.jsonl") if path.is_file()]
    except OSError:
        return ""
    for path in paths:
        try:
            with path.open("rb") as handle:
                size = handle.seek(0, os.SEEK_END)
                handle.seek(max(0, size - NOTEBOOK_TAIL_BYTES))
                tail = handle.read().decode("utf-8", errors="replace")
        except OSError:
            continue
        for line in reversed(tail.splitlines()):
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if not isinstance(entry, dict) or entry.get("type") != "assistant" or entry.get("isSidechain"):
                continue
            message = entry.get("message")
            if not isinstance(message, dict):
                continue
            content = message.get("content")
            texts = [block.get("text", "") for block in content if isinstance(block, dict) and block.get("type") == "text"] if isinstance(content, list) else []
            words = " ".join(text for text in texts if text).strip()
            if words:
                return words[-600:]
    return ""
