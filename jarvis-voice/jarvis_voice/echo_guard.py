"""Echo guard: a small local model's reply that copies its own setup text is cut (lean mode).

Small Ollama models sometimes read their system prompt back out loud instead of answering:

    Environment You have been invoked in the following environment: Primary working directory …
    Talk the way people talk: a short first sentence, then plain flowing sentences. Hello, Sir.

and a character's quoted example line gets said word for word as the opening line ("Might I
suggest a more cautious approach, Sir?" is quoted in the butler character's own text).

`EchoIndex` is built once from the setup text; `EchoGuard` is a streaming filter over one text
block: `feed()` returns the text safe to speak now, `finish()` the rest. It cuts:

- any run of RUN_WORDS or more words copied in order from the setup text (outside its quotes),
- a heading of the setup text written as a heading ("## Who you are"),
- the CLI's own environment block markers ("You have been invoked", "Primary working directory")
  and the rest of their line (at most MAX_LINE_WORDS words),
- a quoted example line of the character text (`quoted_examples`), only when it is a whole
  sentence of the reply on its own.

Words are compared lower case without punctuation, so "user's" = "users" and "Sir?" = "sir".
Ordinary text is held back only while it could still be the start of one of these, so a word
usually waits for one or two more words at most.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Iterable

# A copied run this long (in words) is an echo of the setup text.
RUN_WORDS = 8
# A quoted example line counts when it has at least this many words ("Very good, Sir" does not).
EXAMPLE_MIN_WORDS = 4
# Held text never grows past this many characters: the first held word is let through.
MAX_HOLD_CHARS = 600
# After a marker, the rest of its line is cut, but never more than this many words.
MAX_LINE_WORDS = 12
# A word still arriving at the end of a chunk is held unless it is already this long.
MAX_PARTIAL_CHARS = 64

# What the Claude Code CLI adds around a custom system prompt (environment block, the reminder
# wrapper around MEMORY.md). The model sees it too, and small models have read it back.
CLI_TEXT = (
    "You are Claude Code, Anthropic's official CLI for Claude.\n"
    "# Environment\n"
    "You have been invoked in the following environment: \n"
    " - Primary working directory: \n"
    " - Is a git repository: \n"
    " - Platform: \n"
    " - OS Version: \n"
    "You are powered by the model named \n"
    "As you answer the user's questions, you can use the following context:\n"
    "Codebase and user instructions are shown below. Be sure to adhere to these instructions. "
    "IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.\n"
    "IMPORTANT: this context may or may not be relevant to your tasks. "
    "You should not respond to this context unless it is highly relevant to your task.\n"
)
# Never ordinary speech: cut wherever they appear, with the rest of their line.
MARKERS = ("Environment You have been invoked", "You have been invoked", "Primary working directory")
# Never ordinary speech either: cut wherever they appear (just the words).
TAGS = ("<system-reminder>", "</system-reminder>")
# Environment keys: cut, with the rest of the line, only at a line start and ending in a colon.
LINE_KEYS = ("Is a git repository:", "OS Version:", "Additional working directories:")

_RUN, _HEADING, _MARKER, _LINE, _EXAMPLE, _TAG = 1, 2, 4, 8, 16, 32
_CLEAN, _ECHO, _UNKNOWN = 0, 1, 2

_QUOTE = re.compile(r"\"([^\"\n]{2,400})\"|“([^”\n]{2,400})”")
_HEADING_LINE = re.compile(r"^[ \t]*#+[ \t]+(.+?)[ \t#]*$", re.M)
_CHARACTER = re.compile(r"^##[ \t]+Character[ \t]*\n(.*?)(?=^##[ \t]|\Z)", re.M | re.S)
_TOKEN = re.compile(r"\S+")
_CLOSERS = "\"'”’)]*_»"
_TERMINAL = (".", "!", "?", "…", "।")


def _norm(token: str) -> str:
    """A word as compared: lower case, no punctuation or symbols ("Sir?" -> "sir")."""
    if token and set(token) == {"#"}:
        return "#"
    text = unicodedata.normalize("NFC", token).lower()
    return "".join(ch for ch in text if not unicodedata.category(ch).startswith(("P", "S")))


def _words(text: str) -> list[str]:
    return [norm for norm in (_norm(token) for token in _TOKEN.findall(text or "")) if norm and norm != "#"]


def _terminal(raw: str) -> bool:
    return raw.rstrip(_CLOSERS).endswith(_TERMINAL)


def quoted_examples(character_text: str, min_words: int = EXAMPLE_MIN_WORDS) -> list[str]:
    """The quoted example lines in a character's text ("Might I suggest …, Sir?"), in order, once
    each. Quotes shorter than `min_words` words are left out: short catchphrases are the
    character's own way of talking, not lines to keep out of a reply."""
    out: list[str] = []
    for match in _QUOTE.finditer(character_text or ""):
        line = (match.group(1) or match.group(2) or "").strip()
        if len(_words(line)) >= min_words and line not in out:
            out.append(line)
    return out


def character_section(prompt: str) -> str:
    """The text under the prompt's "## Character" heading (lean_prompt.md), or ""."""
    match = _CHARACTER.search(prompt or "")
    return match.group(1).strip() if match else ""


class EchoIndex:
    """What counts as an echo, built once from the setup text."""

    def __init__(self, sources: Iterable[str], examples: Iterable[str] = (), *, run_words: int = RUN_WORDS, cli: bool = True) -> None:
        self.kinds: dict[tuple[str, ...], int] = {}
        self.prefixes: set[tuple[str, ...]] = set()
        texts = [text for text in sources if text]
        if cli:
            texts.append(CLI_TEXT)
        for text in texts:
            # Quoted bits are examples of what to say ("Checking now"), never copied runs.
            for segment in _QUOTE.sub("\n\n", text).split("\n\n"):
                words = _words(segment)
                for start in range(len(words) - run_words + 1):
                    self._add(tuple(words[start:start + run_words]), _RUN)
            for heading in _HEADING_LINE.findall(text):
                self._add(tuple(_words(heading)), _HEADING)
        for marker in MARKERS:
            self._add(tuple(_words(marker)), _MARKER)
        for tag in TAGS:
            self._add(tuple(_words(tag)), _TAG)
        for key in LINE_KEYS:
            self._add(tuple(_words(key)), _LINE)
        for line in examples:
            self._add(tuple(_words(line)), _EXAMPLE)

    def _add(self, words: tuple[str, ...], kind: int) -> None:
        if not words:
            return
        self.kinds[words] = self.kinds.get(words, 0) | kind
        for size in range(1, len(words) + 1):
            self.prefixes.add(words[:size])


@dataclass
class _Word:
    norm: str
    start: int   # in the buffer (a heading's "#" marks included)
    end: int
    raw: str
    heading: bool


class EchoGuard:
    """Streaming filter over one text block. `dropped` lists what was cut (for the log)."""

    def __init__(self, index: EchoIndex) -> None:
        self._index = index
        self._buf = ""
        self._sent_start = True   # the buffer starts a sentence
        self._line_start = True   # the buffer starts a line
        self._drop_line = 0       # a marker was cut: this many more words of its line go too
        self._drop_left = 0       # words at the buffer's start already known to be an echo
        self._emitted = False
        self._after_drop = False
        self._cut: list[str] = []
        self.dropped: list[str] = []

    def feed(self, text: str) -> str:
        self._buf += text or ""
        return self._run(final=False)

    def finish(self) -> str:
        out = self._run(final=True)
        self._close_cut()
        return out

    # ── inside ──────────────────────────────────────────────────────────────

    def _tokens(self, buf: str, final: bool) -> list[_Word]:
        words: list[_Word] = []
        heading_at: int | None = None
        for match in _TOKEN.finditer(buf):
            token = match.group()
            if match.end() == len(buf) and not final and len(token) <= MAX_PARTIAL_CHARS:
                break  # the word may still be arriving
            norm = _norm(token)
            if norm == "#":
                heading_at = match.start() if heading_at is None else heading_at
                continue
            if not norm:
                heading_at = None
                continue
            start = heading_at if heading_at is not None else match.start()
            words.append(_Word(norm, start, match.end(), token, heading_at is not None or token.startswith("#")))
            heading_at = None
        return words

    def _sent_end(self, buf: str, words: list[_Word], j: int, final: bool) -> bool:
        if _terminal(words[j].raw):
            return True
        after = re.match(r"(\s*)(\S*)", buf[words[j].end:])
        gap, token = after.group(1), after.group(2)
        if "\n" in gap:
            return True
        if not token:
            return final
        return not _norm(token) and _terminal(token)

    def _match(self, buf: str, words: list[_Word], s: int, final: bool, sent_start: bool, line_start: bool) -> tuple[int, int, int]:
        index = self._index
        best, best_kinds = 0, 0
        size = 1
        while s + size <= len(words):
            key = tuple(word.norm for word in words[s:s + size])
            if key not in index.prefixes:
                break
            kinds = index.kinds.get(key, 0)
            if kinds:
                ok = kinds & (_RUN | _MARKER | _TAG)
                if kinds & _HEADING and words[s].heading:
                    ok |= _HEADING
                if kinds & _LINE and line_start and words[s + size - 1].raw.endswith(":"):
                    ok |= _LINE
                if kinds & _EXAMPLE and sent_start and self._sent_end(buf, words, s + size - 1, final):
                    ok |= _EXAMPLE
                if ok:
                    best, best_kinds = s + size, best_kinds | ok
            size += 1
        else:
            if not final:
                return _UNKNOWN, 0, 0  # could still grow into (a longer) echo
        return (_ECHO, best, best_kinds) if best else (_CLEAN, 0, 0)

    def _emit(self, out: list[str], piece: str) -> None:
        if self._after_drop and not self._emitted:
            piece = piece.lstrip()
        if piece:
            self._close_cut()
            out.append(piece)
            self._emitted = True

    def _drop(self, piece: str) -> None:
        self._cut.append(piece)
        self._after_drop = True

    def _close_cut(self) -> None:
        text = " ".join("".join(self._cut).split())
        if text:
            self.dropped.append(text)
        self._cut = []

    def _run(self, final: bool) -> str:
        buf = self._buf
        words = self._tokens(buf, final)
        out: list[str] = []
        pos = 0
        drop_until = self._drop_left
        last_raw: str | None = None
        i = 0
        while i < len(words):
            word = words[i]
            gap = buf[pos:word.start]
            line_start = "\n" in gap or (i == 0 and self._line_start)
            sent_start = line_start or (_terminal(last_raw) if last_raw is not None else self._sent_start)
            if self._drop_line and line_start:
                self._drop_line = 0
            if self._drop_line:
                self._drop_line -= 1
                self._drop(buf[pos:word.end])
            elif i < drop_until:
                # Inside a cut run: a copied run that goes on from here makes it longer.
                state, end, _ = self._match(buf, words, i, final, sent_start, line_start)
                if state == _UNKNOWN and len(buf) - word.start <= MAX_HOLD_CHARS:
                    break
                if state == _ECHO:
                    drop_until = max(drop_until, end)
                self._drop(buf[pos:word.end])
            else:
                state, end, kinds = self._match(buf, words, i, final, sent_start, line_start)
                if state == _UNKNOWN and len(buf) - word.start <= MAX_HOLD_CHARS:
                    break
                if state == _ECHO:
                    drop_until = end
                    if kinds & (_MARKER | _LINE):
                        self._drop_line = MAX_LINE_WORDS
                    self._drop(buf[pos:word.end])
                else:
                    self._emit(out, buf[pos:word.end])
            pos = word.end
            last_raw = word.raw
            i += 1
        self._drop_left = max(0, drop_until - i)
        if last_raw is not None:
            self._line_start = False
            self._sent_start = _terminal(last_raw)
        rest = buf[pos:]
        if final:
            self._buf = ""
            if self._drop_line:
                cut = rest.find("\n")
                self._drop(rest if cut < 0 else rest[:cut])
                rest = "" if cut < 0 else rest[cut:]
                self._drop_line = 0
            self._emit(out, rest)
        else:
            self._buf = rest
        return "".join(out)


def strip(text: str, index: EchoIndex) -> tuple[str, list[str]]:
    """A finished text without its echoes, and what was cut."""
    guard = EchoGuard(index)
    out = guard.feed(text or "") + guard.finish()
    return out, guard.dropped
