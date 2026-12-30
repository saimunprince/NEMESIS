"""Written from docs/cleanroom/agent-parts.md (clean-room, 24 Dec 2026).

One conversation can live in a single SDK session for months. When the context window fills up,
Claude Code's own auto-compact writes a summary of the older part. This module keeps what the engine
needs around that: the reserve and the wait limits, the extra guidance the summary writer gets (the
`systemMessage` of the `PreCompact` hook answer), the line Jarvis says while a summary is being made,
the language check that picks that line, and readers of the session notebook file
(`<home>/projects/*/<session>.jsonl`).
"""

from __future__ import annotations

import glob
import json
import os
import re

COMPACT_RESERVE_TOKENS = 33_000     # room the CLI keeps free at the end of the window
COMPACT_POINT_WAIT_SECS = 10.0      # wait for the CLI's own threshold at session start
NOTEBOOK_TAIL_BYTES = 2 * 1024 * 1024
# How the CLI's summary message opens (its own wording, matched as is).
COMPACT_SUMMARY_START = (
    "This session is being continued"
    " from a previous conversation"
)

_SMALL_WINDOW = 200_000
_LARGE_WINDOW = 1_000_000

COMPACT_INSTRUCTIONS = """\
What you write now is a summary kept for continuity. It is not a reply to anyone. So: do not begin \
with a <for-me> or <quiet:...> tag, write no stage directions such as [warm], and do not answer the \
last message. Keep exactly the <analysis> and <summary> layout the instructions above ask for.

Keep in mind what this conversation is. It is not a coding session: it is a long spoken \
conversation between one person and their personal assistant, and it may have been going for \
months. In addition to the sections already asked for, keep these in full detail:

1. Who the user is: their name and the name they like to be called, family, friends, colleagues and \
how they relate to them, work, places, daily routines, health, likes and dislikes, goals and worries.
2. Everything that was promised, planned or agreed, with its date and time.
3. How the user wants the assistant to speak and behave: language, tone, nicknames and any rules \
they set.
4. Important facts, names, numbers and dates that came from files, links, screenshots or tasks, \
and anything that is still unfinished.
5. How the user has been feeling, and anything that mattered to them emotionally.
6. The topic that was in progress at the end.

Where the user's own words matter, quote them, in the language they used (Bangla, for example). \
Leave out greetings and small talk.
"""

COMPACT_LINES: dict[str, dict[str, str]] = {
    "start": {
        "en": "Give me a moment, I'm pulling our long conversation together so I keep all of it in mind. "
              "I'll answer right after.",
        "bengali": "একটু সময় দিন, আমাদের লম্বা কথাগুলো গুছিয়ে নিচ্ছি যাতে সবকিছু মনে থাকে। "
                   "এরপরই উত্তর দিচ্ছি।",
        "roman": "Ektu shomoy din, amader lomba kothagulo guchiye nicchi jate shob kichu mone thake. "
                 "Er porei uttor dicchi.",
    },
    "failed": {
        "en": "I couldn't pull our conversation together just now. Please say that again and I'll try "
              "once more.",
        "bengali": "এই মুহূর্তে আমাদের কথাগুলো গুছিয়ে নিতে পারলাম না। দয়া করে আরেকবার বলুন, "
                   "আমি আবার চেষ্টা করব।",
        "roman": "Ei muhurte amader kothagulo guchiye nite parlam na. Doya kore arekbar bolun, ami abar "
                 "chesta korbo.",
    },
}

_BENGALI = re.compile("[\u0980-\u09ff]")
# Roman-Bangla words that are not English words; three different ones mark a Bangla line.
_BANGLA_WORDS = frozenset("""
    ami amar amake amra amader tumi tomar tomake tora apni apnar apnake ki keno kemon kothay kobe
    ache achi acho achen nai nei na thik bhalo valo ekhon ekta ektu onek shob sob kichu kintu tahole
    korchi korbo koro korun kore korte hobe holo hoyeche bolo bolun dekho dekhi jani jano chai pari
    parbo kotha kaj aj aaj kal kalke ekhane okhane shathe diye theke jonno eta ota oita eita dekhchi
    korchen bujhte bujhlam lagbe lagche hoye gelo khub
""".split())
_BANGLA_THRESHOLD = 3
_LATIN_WORD = re.compile(r"[a-z]+")
# A compact boundary entry anywhere in the raw notebook bytes.
_COMPACT_MARK = re.compile(
    rb'"subtype"\s*:\s*'
    rb'"compact_boundary"'
)
_REMINDER_END = "</system-reminder>"


def summary_ok(text):
    """A compact summary that reads as one: it has `Summary:` and does not open with `<for-me>`."""
    if text is None:
        return False
    body = str(text)
    cut = body.find(_REMINDER_END)
    if cut >= 0:
        body = body[cut + len(_REMINDER_END):]
    return "Summary:" in body and "<for-me>" not in body[:300]


def speaks_bangla(text):
    if not text:
        return False
    line = str(text)
    if _BENGALI.search(line):
        return True
    found = {word for word in _LATIN_WORD.findall(line.lower()) if word in _BANGLA_WORDS}
    return len(found) >= _BANGLA_THRESHOLD


def compact_line(kind, recent, gender, script):
    """The line for a summary starting or failing, in the language last spoken. Bangla has no
    grammatical gender here, so `gender` changes nothing."""
    del gender
    lines = COMPACT_LINES[kind]
    if not speaks_bangla(recent):
        return lines["en"]
    return lines["roman" if script == "roman" else "bengali"]


def _small_window(name):
    """Models known to have the 200k window: the 4.5 family, OpenRouter's Haiku, and Gemini."""
    if name.startswith("gemini") or "4-5" in name or "4.5" in name:
        return True
    return "/" in name and "haiku" in name


def compact_point(model):
    """(window, compact point) guessed from the model name, until the CLI reports its own."""
    window = _LARGE_WINDOW
    if _small_window(str(model or "").lower()):
        window = _SMALL_WINDOW
    return window, window - COMPACT_RESERVE_TOKENS


# The parts of a usage record that fill the context (output counts too, unless asked not to).
_INPUT_KEYS = ("cache_creation_input_tokens", "cache_read_input_tokens", "input_tokens")


def _count(raw):
    try:
        return max(int(raw), 0)
    except (TypeError, ValueError):
        return 0


def context_tokens(usage, *, with_output=True):
    if not isinstance(usage, dict):
        return 0
    wanted = list(_INPUT_KEYS)
    if with_output:
        wanted.append("output_tokens")
    return sum(_count(usage[k]) for k in wanted if usage.get(k) is not None)


def _notebooks(home, session_id):
    """The notebook files of a session (one per project folder the CLI used)."""
    if not (home and session_id):
        return []
    name = glob.escape(session_id + ".jsonl")
    return glob.glob(os.path.join(glob.escape(home), "projects", "*", name))


def _tail_lines(path):
    """The lines of the last NOTEBOOK_TAIL_BYTES of a file (a cut first line is skipped later)."""
    with open(path, "rb") as handle:
        end = handle.seek(0, os.SEEK_END)
        handle.seek(max(0, end - NOTEBOOK_TAIL_BYTES))
        raw = handle.read()
    return raw.decode("utf-8", errors="replace").splitlines()


def _entries_from_end(path):
    """Notebook entries, newest first; lines that are not JSON objects are skipped."""
    for raw in _tail_lines(path)[::-1]:
        try:
            item = json.loads(raw)
        except ValueError:
            item = None
        if isinstance(item, dict):
            yield item


def _main_reply(entry):
    """The message dict of an assistant entry on the main thread (not a sidechain), else None."""
    if entry.get("isSidechain") or entry.get("type") != "assistant":
        return None
    inner = entry.get("message")
    return inner if isinstance(inner, dict) else None


def _is_boundary(entry):
    return entry.get("subtype") == "compact_boundary" and entry.get("type") == "system"


def _newest(home, session_id):
    """Every entry of the session's notebooks, newest first within each file."""
    for path in _notebooks(home, session_id):
        yield from _entries_from_end(path)


def notebook_context(home, session_id):
    """The context size the newest main reply reported; 0 once a compact boundary is newer, or unknown."""
    try:
        for entry in _newest(home, session_id):
            if _is_boundary(entry):
                return 0
            reply = _main_reply(entry)
            size = context_tokens(reply.get("usage")) if reply is not None else 0
            if size:
                return size
    except OSError:
        pass
    return 0


def notebook_summarized(home, session_id):
    """True when any notebook of the session holds a compact boundary."""
    try:
        for path in _notebooks(home, session_id):
            with open(path, "rb") as handle:
                found = _COMPACT_MARK.search(handle.read())
            if found:
                return True
    except OSError:
        pass
    return False


def notebook_tool_calls(home, session_id):
    """Every tool call in the session's notebooks, as (name, arguments): what a resumed chat has read.
    The whole file, not its tail: a call from long ago is still in the context, or in its summary."""
    calls = []
    for path in _notebooks(home, session_id):
        with open(path, "rb") as handle:
            for raw in handle:
                if b'"tool_use"' not in raw:
                    continue
                try:
                    entry = json.loads(raw.decode("utf-8", errors="replace"))
                except ValueError:
                    continue
                inner = entry.get("message") if isinstance(entry, dict) and entry.get("type") == "assistant" else None
                parts = inner.get("content") if isinstance(inner, dict) else None
                for part in parts if isinstance(parts, list) else ():
                    if isinstance(part, dict) and part.get("type") == "tool_use" and part.get("name"):
                        args = part.get("input")
                        calls.append((str(part["name"]), args if isinstance(args, dict) else {}))
    return calls


RESULTS_KEPT = 4000


def notebook_tool_results(home, session_id):
    """Every tool call in the session's notebooks with what it returned, in order, as
    (name, arguments, result): result is None when the notebook holds none for that call.
    For a resumed chat's known web addresses (url_gate.Known, R4-URL-14)."""
    rows = []
    at = {}
    for path in _notebooks(home, session_id):
        with open(path, "rb") as handle:
            for raw in handle:
                if b'"tool_use"' not in raw and b'"tool_result"' not in raw:
                    continue
                try:
                    entry = json.loads(raw.decode("utf-8", errors="replace"))
                except ValueError:
                    continue
                inner = entry.get("message") if isinstance(entry, dict) else None
                parts = inner.get("content") if isinstance(inner, dict) else None
                kind = entry.get("type") if isinstance(entry, dict) else None
                for part in parts if isinstance(parts, list) else ():
                    if not isinstance(part, dict):
                        continue
                    if kind == "assistant" and part.get("type") == "tool_use" and part.get("name"):
                        args = part.get("input")
                        if part.get("id"):
                            at[str(part["id"])] = len(rows)
                        rows.append([str(part["name"]), args if isinstance(args, dict) else {}, None])
                    elif kind == "user" and part.get("type") == "tool_result" and str(part.get("tool_use_id") or "") in at:
                        rows[at[str(part["tool_use_id"])]][2] = part.get("content")
    return [tuple(row) for row in rows[-RESULTS_KEPT:]]


def _spoken_text(reply):
    parts = reply.get("content") if reply is not None else None
    if not isinstance(parts, list):
        return []
    return [str(p["text"]) for p in parts if isinstance(p, dict) and p.get("type") == "text" and p.get("text")]


def notebook_last_words(home, session_id):
    """Jarvis's last words in the notebook, so the compact line's language is right after a restart."""
    try:
        for entry in _newest(home, session_id):
            pieces = _spoken_text(_main_reply(entry))
            if pieces:
                return " ".join(pieces).strip()[-600:]
    except OSError:
        pass
    return ""
