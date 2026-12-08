"""Whisper token text that keeps every Bengali letter (sherpa-onnx workaround).

Whisper's tokens are byte pieces: one Bengali letter (3 UTF-8 bytes) is often split over
two tokens. sherpa-onnx (1.13.8) turns each token into text on its own, so a split letter
is silently dropped from `result.text`. The fix:

    1. load Whisper with a copy of tokens.txt in which every token reads as the hex of its
       bytes (`hex_tokens_file`);
    2. join the bytes of all tokens first, then decode once (`text_from_result`).

English text comes out the same as before (its tokens are whole ASCII pieces).
Standard library only: the engine (offline_voice) and the benchmark (tools/voice-bench)
both use it.
"""

from __future__ import annotations

import base64
import hashlib
import os
import tempfile
from pathlib import Path

# Cache for the hex copies: the system temp folder (never the user's Documents).
CACHE_ENV = "JARVIS_WHISPER_TOKENS_CACHE"


def default_cache_dir() -> Path:
    override = os.environ.get(CACHE_ENV, "").strip()
    return Path(override) if override else Path(tempfile.gettempdir()) / "jarvis-voice-whisper-tokens"


def hex_tokens_text(source_text: str) -> str:
    """tokens.txt content ("<base64 bytes> <id>" per line) -> the same with hex-of-bytes tokens."""
    lines = []
    for line in source_text.splitlines():
        parts = line.split()
        if len(parts) == 2:
            raw = base64.b64decode(parts[0])
            lines.append(base64.b64encode(raw.hex().encode()).decode() + " " + parts[1])
        else:
            lines.append(line)
    return "\n".join(lines) + "\n"


def hex_tokens_file(source: Path | str, cache: Path | str | None = None) -> Path:
    """A hex-token copy of Whisper's tokens file, made once and reused.

    The file name carries the source's path, size and modification time, so a changed
    tokens file gets a fresh copy; older copies of the same source are removed.
    """
    source = Path(source)
    cache = Path(cache) if cache is not None else default_cache_dir()
    info = source.stat()
    where = hashlib.sha1(str(source.resolve()).encode("utf-8")).hexdigest()[:10]
    version = f"{info.st_size}-{info.st_mtime_ns}"
    prefix = f"{source.stem}-{where}-"
    target = cache / f"{prefix}{version}.hex.txt"
    if target.exists():
        return target
    cache.mkdir(parents=True, exist_ok=True)
    text = hex_tokens_text(source.read_text(encoding="utf-8"))
    # Write then rename, so a second process never reads a half-written file.
    temp = target.with_name(f"{target.name}.{os.getpid()}.tmp")
    temp.write_text(text, encoding="utf-8")
    os.replace(temp, target)
    for old in cache.glob(f"{prefix}*.hex.txt"):
        if old != target:
            try:
                old.unlink()
            except OSError:
                pass  # an old cache file still open in another process; it is unused and gets removed on a later run
    return target


def token_bytes(tokens: list[str]) -> list[bytes] | None:
    """Hex tokens -> their bytes; None when any token is not hex (plain tokens file)."""
    try:
        return [bytes.fromhex(token) for token in tokens]
    except (ValueError, TypeError):
        return None


def text_from_hex_tokens(tokens: list[str]) -> str | None:
    """The real text: every token's bytes joined, then decoded once. None if not hex tokens."""
    pieces = token_bytes(tokens)
    if pieces is None:
        return None
    return " ".join(b"".join(pieces).decode("utf-8", errors="replace").split())


def per_token_text(tokens: list[str]) -> str:
    """What sherpa-onnx's own result.text holds: each hex token decoded on its own."""
    out = []
    for token in tokens:
        try:
            out.append(bytes.fromhex(token).decode("utf-8", errors="ignore"))
        except ValueError:
            out.append(token)
    return " ".join("".join(out).split())


def text_from_result(result, hex_tokens: bool = True) -> str:
    """A recognizer result -> text. Hex-token models join bytes; anything else -> result.text."""
    if hex_tokens:
        tokens = list(getattr(result, "tokens", None) or [])
        if tokens:
            text = text_from_hex_tokens(tokens)
            if text is not None:
                return text
    return " ".join(str(getattr(result, "text", "") or "").split())
