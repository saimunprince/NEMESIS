"""Plan I12: a background researcher's result is checked against the pages the task opened.

The researcher agent (agents/researcher.md) reads the web with the SDK's WebFetch tool. While
`[agent] research_check` is on (settings.toml, off by default), the runner keeps the link of every
WebFetch call the guard let through on the researcher's task (task["fetched"]). When the task
finishes, its result is checked in code with deep research's own checker (research.verify, the
same quote rule and the same marks):

    sources   the numbered "Sources" list at the end of the result: [1] <link>, 2. <link>, ...
              Only the numbered lines with a link count as the list; every other line written
              after the "Sources" heading (a closing note, a claim) is checked like the rest of
              the text, so nothing escapes the check by being written below the list
    pages     each listed link the task itself opened is read again through safe_fetch (public
              addresses only, size and time caps) and turned into text by research.page_text
    verify    a quote directly followed by [n] that is found in page n: checked. A quote that is not
              found, or that cites a page the task never opened or that cannot be read now, is
              marked " (unverified)"; a citation with no quote " (not checked)"; a paragraph with
              no citation " (no source)"; an unknown source number [?]
    result    the checked text first (so the spoken news and the task panel, which show only the
              start of a result, still show the answer), then the Sources list, then one short line
              that says what was checked. The numbers are also saved on the task (record()).
              A result too long for the task's result limit is cut before it is checked, with a
              note, so the Sources list and the closing line are never lost and the counts match
              the text that is saved and shown

Only links the task opened are read again: nothing new is looked up, no model is called, and the
page text never goes to a model (it is only compared, in code). Local-only mode: no page is read
again (the task could not open any either); the result says the check was not done.

Limits (first values, not measured): at most MAX_PAGES pages, CHECK_BUDGET_SECS in all. A page that
changed since the task read it, or that needs a browser to show its text, makes its quotes
unverified; that is on the safe side (a claim is never marked checked without a match). A line of
the Sources list split over two lines (a link on the next line) is checked as text and may be
marked "(no source)"; also on the safe side.
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import asdict, dataclass
from typing import Any
from urllib.parse import urlsplit

from loguru import logger

from jarvis_voice import research

AGENTS = ("researcher",)          # the background agents whose result is checked
MAX_PAGES = 12                    # pages read again per result (first value, like deep research's "deep")
CHECK_BUDGET_SECS = 90.0          # for all of them together (first value)
MAX_FETCHED = 200                 # links kept per task (task["fetched"])

PROMPT_RULE = (
    "- Your result is checked in code against the pages you opened with WebFetch. End it with a \"Sources\" list "
    "numbered [1], [2], ... each with its link; cite them in the text as [n]; for each key claim give a short EXACT "
    "quote (5-25 words, copied word for word from the page; ask WebFetch for the exact sentences) in double quotes "
    "directly followed by its [n]. A quote that is not found in a page you opened is marked unverified.\n"
)

CUT_NOTE = "*[The rest of the result was cut here: it was longer than a task result may be.]*"

_SOURCES_HEAD = re.compile(r"^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*sources\s*:?\s*(?:\*\*|__)?\s*:?\s*$", re.IGNORECASE)
_NUMBER = re.compile(r"^\s*(?:[-*+]\s*)?(?:\[(\d{1,3})\]|(\d{1,3})[.)])")
_LINK = re.compile(r"https?://[^\s<>\"')\]]+")


@dataclass
class Checked:
    text: str                 # the result as shown and saved
    done: bool = False        # research.verify ran
    verified: int = 0         # quotes found in the page the task opened
    unverified: int = 0       # quotes not found there
    not_checked: int = 0      # citations with no quote
    uncertain: int = 0        # unverified + unknown source numbers + paragraphs with no source
    cited: int = 0            # numbered sources in the list
    read: int = 0             # … opened by the task and read again now
    not_opened: int = 0       # … the task never opened
    unreadable: int = 0       # … opened by the task, not readable now (or over the limits)
    cut: bool = False         # the result was cut to fit the task's result limit (before the check)
    reason: str = ""          # why the check was not done ("" when done)

    def record(self) -> dict[str, Any]:
        """The numbers saved on the task (task["research_check"]); no text."""
        out = asdict(self)
        out.pop("text")
        return out


def applies(agent_name: Any, settings: Any) -> bool:
    """True when this agent's result is checked: `[agent] research_check` on and a checked agent."""
    limits = getattr(settings, "agent_limits", None)
    return getattr(limits, "research_check", False) is True and str(agent_name or "") in AGENTS


def link_key(url: Any) -> str:
    """One form of a link for matching: no scheme, no "www.", lower-case host, no fragment or end slash."""
    text = str(url or "").strip()
    try:
        parts = urlsplit(text)
    except ValueError:
        return text.lower()
    host = (parts.hostname or "").lower()
    host = host[4:] if host.startswith("www.") else host
    port = f":{parts.port}" if parts.port else ""
    query = f"?{parts.query}" if parts.query else ""
    return f"{host}{port}{parts.path.rstrip('/')}{query}"


def add_fetched(old: Any, new: list[str]) -> list[str]:
    """task["fetched"] with this round's links added (each once, at most MAX_FETCHED)."""
    out = [str(url) for url in (old or []) if str(url or "").strip()]
    keys = {link_key(url) for url in out}
    for url in new:
        url = str(url or "").strip()
        if url.startswith(("http://", "https://")) and link_key(url) not in keys and len(out) < MAX_FETCHED:
            out.append(url)
            keys.add(link_key(url))
    return out


def split_sources(result: str) -> tuple[str, str, dict[int, str]]:
    """(text to check, the Sources list, {n: link}). The last "Sources" heading wins.

    The Sources list is the heading and its numbered lines with a link, as written. Every other
    line after the heading goes back into the text to check (after the text above the heading).
    """
    lines = str(result or "").split("\n")
    heads = [index for index, line in enumerate(lines) if _SOURCES_HEAD.match(line)]
    if not heads:
        return str(result or ""), "", {}
    at = heads[-1]
    links: dict[int, str] = {}
    listed: list[str] = [lines[at].strip()]
    rest: list[str] = []
    for line in lines[at + 1:]:
        number, link = _NUMBER.match(line), _LINK.search(line)
        if number and link:
            n = int(number.group(1) or number.group(2))
            links.setdefault(n, link.group(0).rstrip(".,;:"))
            listed.append(line.rstrip())
        else:
            rest.append(line)
    body = "\n".join(lines[:at]).rstrip()
    after = "\n".join(rest).strip()
    if after:
        body = f"{body}\n\n{after}" if body else after
    return body, "\n".join(listed) if links else "", links


def _line(out: Checked) -> str:
    """The one short line, at the end of the result, that says what was checked."""
    if not out.done:
        return f"*Quote check: not done — {out.reason}. None of the claims above is checked.*"
    pages = f"{out.read} of {out.cited} listed pages read again"
    if out.not_opened:
        pages += f", {out.not_opened} never opened by the task"
    if out.unreadable:
        pages += f", {out.unreadable} not readable now or over the limits"
    return (
        f"*Quote check in code, against the pages this task opened: {out.verified} checked, {out.unverified} "
        f"unverified, {out.not_checked} not checked, {out.uncertain} uncertain in all ({pages}).*"
    )


def _join(*parts: str) -> str:
    return "\n\n".join(part for part in parts if part)


def not_done(result: str, reason: str, cited: int = 0, *, max_chars: int = 0) -> Checked:
    """The result unchanged (cut to fit `max_chars` if needed, with a note) and the "not done" line."""
    text = str(result or "")
    out = Checked(text="", cited=cited, reason=reason)
    line = _line(out)
    if max_chars and len(_join(text, line)) > max_chars:
        keep = max(0, max_chars - len(line) - len(CUT_NOTE) - 4)
        text, out.cut = _join(text[:keep].rstrip(), CUT_NOTE), True
    out.text = _join(text, line)
    return out


def _apply_once(body: str, sources: str, links: dict[int, str], texts: dict[int, str], not_opened: int,
                cut: bool) -> Checked:
    checked = research.verify(body, {n: texts.get(n, "") for n in links})
    verified, not_checked, uncertain = research.claim_counts(checked)
    read = sum(1 for n in links if texts.get(n))
    out = Checked(text="", done=True, verified=verified, unverified=checked.unverified, not_checked=not_checked,
                  uncertain=uncertain, cited=len(links), read=read, not_opened=not_opened,
                  unreadable=max(0, len(links) - not_opened - read), cut=cut)
    out.text = _join(checked.text.strip(), CUT_NOTE if cut else "", sources, _line(out))
    return out


def apply(body: str, sources: str, links: dict[int, str], texts: dict[int, str], *, not_opened: int = 0,
          max_chars: int = 0) -> Checked:
    """research.verify over the body, with the page text of every listed source ("" = no page). Pure.

    `texts`: the text of the listed pages the task opened and that were read again; `not_opened`: how
    many listed pages the task never opened (the rest of the listed pages could not be read again).
    `max_chars` (0 = no limit): when the checked text would be longer, the body is cut before it is
    checked (a few tries, the marks add length), so the counts are those of the text kept.
    """
    out = _apply_once(body, sources, links, texts, not_opened, False)
    keep = len(body)
    for _ in range(6):
        if not max_chars or len(out.text) <= max_chars or keep <= 0:
            break
        keep = max(0, keep - (len(out.text) - max_chars) - len(CUT_NOTE) - 4)
        out = _apply_once(body[:keep].rstrip(), sources, links, texts, not_opened, True)
    return out


async def check(result: str, fetched: list[str], fetch: research.Fetch | None = None, *,
                budget_secs: float = CHECK_BUDGET_SECS, max_pages: int = MAX_PAGES, max_chars: int = 0) -> Checked:
    """Check one finished result. Never raises for a page; `fetch` is research.default_fetch by default.

    If this is cancelled (the user stops the task, the engine shuts down), every page still being
    read is cancelled too before the cancel goes on.
    """
    from jarvis_voice import local_only

    text = str(result or "")
    body, sources, links = split_sources(text)
    if not links:
        return not_done(text, "the result has no numbered Sources list with links to check against", max_chars=max_chars)
    if local_only.active():
        return not_done(text, "Local-only mode is on, so no page was read again", len(links), max_chars=max_chars)
    opened = {link_key(url) for url in fetched or []}
    wanted = [(n, url) for n, url in sorted(links.items()) if link_key(url) in opened]
    fetch = fetch or research.default_fetch
    texts: dict[int, str] = {}
    semaphore = asyncio.Semaphore(research.FETCH_CONCURRENCY)

    async def one(n: int, url: str) -> None:
        async with semaphore:
            try:
                page = await fetch(url)
                _, page_text = await asyncio.to_thread(research.page_text, page)
            except Exception as error:  # noqa: BLE001 — unsafe, gone, a PDF with no reader: its quotes stay unverified
                logger.info(f"Tasks: research check could not read {url[:120]} — {type(error).__name__}")
                return
            if page_text:
                texts[n] = page_text[:research.MAX_SOURCE_CHARS]

    jobs = [asyncio.ensure_future(one(n, url)) for n, url in wanted[:max_pages]]
    try:
        if jobs:
            await asyncio.wait(jobs, timeout=budget_secs)
    finally:
        # Over the time budget, or this check was cancelled: no page read goes on after it.
        late = [job for job in jobs if not job.done()]
        for job in late:
            job.cancel()
        if late:
            await asyncio.gather(*late, return_exceptions=True)
    return apply(body, sources, links, texts, not_opened=len(links) - len(wanted), max_chars=max_chars)
