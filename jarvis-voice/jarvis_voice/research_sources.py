"""Extra source kinds for deep research (E4): PDF text and the user's own documents.

PDF  — text is pulled out with a PDF library that is ALREADY installed in the
       voice runtime (pypdf, pdfminer.six or PyMuPDF, first one found). No new
       dependency: when none is installed, `pdf_text` raises PdfUnsupported and
       research.py writes a clear note in the report instead of failing.
       At most PDF_MAX_PAGES pages and PDF_MAX_CHARS characters are read.

Local files — `deep_research(sources=[...])` may name .txt / .md / .html / .pdf
       files, but only inside the user's Documents, Desktop or Downloads folder,
       never a secret file or a face print (safety.py decides, same rules as the
       brain's file tools), never through a link that leads elsewhere, and only up
       to LOCAL_MAX_BYTES (PDF: LOCAL_MAX_PDF_BYTES).

A local file comes back as a safe_fetch.Page (url = its path), so research.py
treats it exactly like a fetched page and checks quotes against it the same way.
"""

from __future__ import annotations

import importlib
import importlib.util
import io
import os
from collections.abc import Callable, Iterable
from urllib.parse import unquote, urlsplit

from jarvis_voice import safe_fetch, safety

PDF_MAX_PAGES = 40
PDF_MAX_CHARS = 60_000
LOCAL_MAX_BYTES = 2 * 1024 * 1024
LOCAL_MAX_PDF_BYTES = 10 * 1024 * 1024
LOCAL_TYPES = {
    ".txt": "text/plain",
    ".md": "text/plain",
    ".markdown": "text/plain",
    ".html": "text/html",
    ".htm": "text/html",
    ".pdf": safe_fetch.PDF_TYPE,
}
LOCAL_FOLDERS = ("Documents", "Desktop", "Downloads")
NO_PDF_READER = "no PDF reader is installed (pypdf, pdfminer.six or PyMuPDF), so PDF text cannot be read"


class PdfUnsupported(Exception):
    """No PDF library is installed in this runtime."""


class SourceError(Exception):
    """A local file that is not allowed or cannot be read (the message says why, in plain words)."""


# ── PDF ──────────────────────────────────────────────────────────────────────


def _pypdf(data: bytes, max_pages: int) -> str:
    pypdf = importlib.import_module("pypdf")
    reader = pypdf.PdfReader(io.BytesIO(data), strict=False)
    parts = []
    for page in list(reader.pages)[:max_pages]:
        parts.append(page.extract_text() or "")
    return "\n\n".join(parts)


def _pdfminer(data: bytes, max_pages: int) -> str:
    high_level = importlib.import_module("pdfminer.high_level")
    return str(high_level.extract_text(io.BytesIO(data), maxpages=max_pages) or "")


def _fitz(data: bytes, max_pages: int) -> str:
    fitz = importlib.import_module("fitz")
    document = fitz.open(stream=data, filetype="pdf")
    try:
        return "\n\n".join(document[i].get_text() for i in range(min(max_pages, document.page_count)))
    finally:
        document.close()


_READERS: tuple[tuple[str, str, Callable[[bytes, int], str]], ...] = (
    ("pypdf", "pypdf", _pypdf),
    ("pdfminer.six", "pdfminer", _pdfminer),
    ("PyMuPDF", "fitz", _fitz),
)


def _installed(module: str) -> bool:
    try:
        return importlib.util.find_spec(module) is not None
    except (ImportError, ValueError):
        return False


def available_readers() -> list[tuple[str, Callable[[bytes, int], str]]]:
    """The PDF libraries installed here, in order of preference."""
    return [(name, reader) for name, module, reader in _READERS if _installed(module)]


def pdf_supported() -> bool:
    return bool(available_readers())


def pdf_text(data: bytes, *, max_pages: int = PDF_MAX_PAGES, max_chars: int = PDF_MAX_CHARS) -> str:
    """Plain text of a PDF (first `max_pages` pages, at most `max_chars`).

    Raises PdfUnsupported when no reader is installed, ValueError when the file cannot be read.
    """
    readers = available_readers()
    if not readers:
        raise PdfUnsupported(NO_PDF_READER)
    if not bytes(data[:1024]).lstrip().startswith(b"%PDF-"):
        raise ValueError("not a PDF file")
    last: Exception | None = None
    for _name, reader in readers:
        try:
            text = reader(bytes(data), max_pages)
        except Exception as error:  # noqa: BLE001 — broken / encrypted PDF: try the next reader
            last = error
            continue
        return text[:max_chars]
    raise ValueError(f"the PDF could not be read ({type(last).__name__ if last else 'unknown error'})")


# ── Local files ──────────────────────────────────────────────────────────────


def is_url(ref: str) -> bool:
    return str(ref).strip().lower().startswith(("http://", "https://"))


def default_roots() -> list[str]:
    """The user's real Documents, Desktop and Downloads folders."""
    from jarvis_voice.config import _KNOWN_FOLDERS, _known_folder

    home = os.path.expanduser("~")
    return [_known_folder(_KNOWN_FOLDERS[name], os.path.join(home, name)) for name in LOCAL_FOLDERS]


def _local_path(ref: str) -> str:
    text = str(ref or "").strip().strip("\"'")
    if text.lower().startswith("file:"):
        parts = urlsplit(text)
        if parts.netloc and parts.netloc.lower() != "localhost":
            raise SourceError("files on other computers are not read")
        text = unquote(parts.path)
        if len(text) > 2 and text[0] == "/" and text[2] == ":":
            text = text[1:]  # file:///C:/x -> C:/x
        elif os.name != "nt" and text.startswith("//"):
            text = "/" + text.lstrip("/")  # file:////home/x -> /home/x (POSIX keeps a leading "//")
    return os.path.abspath(os.path.expanduser(text))


def resolve_local(ref: str, roots: Iterable[str] | None = None) -> str:
    """The checked absolute path of an allowed local document, else SourceError."""
    raw = str(ref or "").strip().strip("\"'")
    if not raw:
        raise SourceError("empty file path")
    if raw.startswith(("\\\\", "//")):
        raise SourceError("network shares are not read")
    path = _local_path(raw)
    extension = os.path.splitext(path)[1].lower()
    if extension not in LOCAL_TYPES:
        raise SourceError(f"only {', '.join(sorted(LOCAL_TYPES))} files can be research sources")
    real = os.path.realpath(path)
    for candidate in (path, real):
        if safety.is_private_path(candidate):
            raise SourceError("that file is private (passwords, keys or face prints) and is never read")
    folders = [safety._file_path(root) for root in (default_roots() if roots is None else roots) if root]
    for candidate in (path, real):
        norm = safety._file_path(candidate)
        if not any(safety._inside(norm, folder) and norm != folder for folder in folders):
            raise SourceError("only files in your Documents, Desktop or Downloads folder can be research sources")
    if not os.path.isfile(real):
        raise SourceError("file not found")
    return real


def load_local(ref: str, roots: Iterable[str] | None = None) -> safe_fetch.Page:
    """Read one allowed local document as a Page (text, or the PDF bytes in `data`)."""
    path = resolve_local(ref, roots)
    content_type = LOCAL_TYPES[os.path.splitext(path)[1].lower()]
    cap = LOCAL_MAX_PDF_BYTES if content_type == safe_fetch.PDF_TYPE else LOCAL_MAX_BYTES
    try:
        size = os.path.getsize(path)
        if size > cap:
            raise SourceError(f"the file is too big ({size // 1024} KB; at most {cap // 1024} KB)")
        with open(path, "rb") as handle:
            data = handle.read(cap + 1)
    except OSError as error:
        raise SourceError(f"could not read the file ({type(error).__name__})") from error
    if len(data) > cap:
        raise SourceError(f"the file is too big (at most {cap // 1024} KB)")
    if content_type == safe_fetch.PDF_TYPE:
        return safe_fetch.Page(url=path, final_url=path, status=200, content_type=content_type, text="", data=data)
    text = safe_fetch.decode(data, "utf-8-sig" if data[:3] == b"\xef\xbb\xbf" else "")
    return safe_fetch.Page(url=path, final_url=path, status=200, content_type=content_type, text=text)
