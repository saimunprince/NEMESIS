"""Taint gate (security review E-06 part 2): prompt-injection defence for one conversation.

Once the brain has read untrusted content (a web page, search results, the screen, the
camera, the clipboard, a downloaded file, messages, research sources), a later shell
command, background task start, scheduled prompt, or file change outside Jarvis's own data
folders, note to a running background task, or screen click, drag, pointer move, typing /
key press needs the user's approval on screen (approval.APPROVALS). The mark stays for the
rest of the conversation, in later turns too: what was read is still in the brain's context
(and a summary of it after the context is compacted), so it can still steer a later action.

Active after untrusted content was read, whatever "Ask before irreversible
actions" (`approve_irreversible`) says (owner decision 9 Dec 2026, SECURITY_AUDIT.md
SA-02), and in both approvals modes: in "full-trust" (the default, approval.py) this gate and
the hard-deny list are the two safeties left; a send off the PC is asked here too (agent.py).
A conversation that read nothing untrusted gets no extra question. The hard-deny list
in safety.py is applied first and is never relaxed by an approval here.

This module is pure (no I/O): which tools taint, which calls are gated, and the
banner text. agent.py keeps the state for the conversation (it is not cleared at turn end,
and a resumed conversation gets it back from its notebook).
"""

from __future__ import annotations

import os
import re
import sys
import time
from collections.abc import Iterable, Mapping
from typing import Any

from jarvis_voice import hostos

SHELL_TOOLS = frozenset({"PowerShell", "Bash"})
WRITE_TOOLS = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit"})
# Work that runs later or elsewhere: a background agent (tasks/tools.py) and scheduled prompts (schedules.py).
START_TASK_TOOL = "mcp__tasks__start_task"
# A note to a background agent that is already running: it follows it from its next round.
STEER_TASK_TOOL = "mcp__tasks__steer_task"
SCHEDULE_TOOL = "CronCreate"
# Screen control (screen.py, mcp__computer__*): typing text and pressing keys or shortcuts
# act on whatever window has focus.
SCREEN_TYPE_TOOL = "mcp__computer__type"
SCREEN_KEY_TOOL = "mcp__computer__key"
# The pointer: a click, drag or move lands wherever the text that was read says to aim it.
# Tool -> the words for the banner. Scrolling and zooming only change what is seen.
SCREEN_POINTER_TOOLS = {
    "mcp__computer__left_click": "click",
    "mcp__computer__double_click": "double-click",
    "mcp__computer__right_click": "right-click",
    "mcp__computer__triple_click": "triple-click",
    "mcp__computer__left_click_drag": "drag",
    "mcp__computer__mouse_move": "move the pointer",
    "mcp__computer__click_element": "click a control",
    "mcp__computer__click_text": "click the text",
}
SCREEN_ACT_TOOLS = frozenset({SCREEN_TYPE_TOOL, SCREEN_KEY_TOOL, *SCREEN_POINTER_TOOLS})
# Plan R19: a note written into the user's notes folder (notes.py): a file change outside Jarvis's own folders.
NOTES_WRITE_TOOL = "mcp__notes__notes_write"
# Intelligence plan I1 (the memory card, off by default in the app): while a conversation starts from
# the app's memory card, what these tools save is read by every later brain at its start, like MEMORY.md.
# After outside content a save is asked about first (gated_action, `memory_card`). Tool -> the argument shown.
MEMORY_SAVE_TOOLS = {
    "mcp__jarvis__remember": "text",
    "mcp__jarvis__correct_memory": "text",
    "mcp__jarvis__follow_up": "what",  # an open promise is a line on the card too
    "mcp__memory__memory_remember": "text",  # the Classic work desk's save into the same store (app_memory.py)
}
# HS-02: lean mode's own tools (lean.py, server "lean"). `open` starts an app or opens a page in the user's own
# browser (full mode's launch_app / Start-Process ask after outside content, so this does too); `remember` writes
# a lasting line into MEMORY.md, which every later conversation reads (a gated prompt file in full mode).
LEAN_OPEN_TOOL = "mcp__lean__open"
LEAN_REMEMBER_TOOL = "mcp__lean__remember"
# Tools that put file contents into the conversation.
FILE_READ_TOOLS = frozenset({"Read", "Grep", "NotebookRead"})

WEB_PAGE = "a web page"
WEB_SEARCH = "web search results"
SCREEN = "the screen"
CAMERA = "the camera"
CLIPBOARD = "the clipboard"
DOWNLOADED_FILE = "a downloaded file"
MESSAGES = "messages from other people"
RESEARCH = "research sources"
TASK_RESULTS = "a background task's results"
CALENDAR = "calendar events from other people"
DOCUMENTS = "text from the user's documents"
# A resumed conversation whose notebook could not be read: what it read earlier is not known.
EARLIER_TALK = "an earlier part of this conversation that could not be checked"
# A user-added MCP connector (connectors.py): whatever its server returns is third-party text.
CONNECTOR = "a connector's results"
# A skill the user installed from the web (the app's Skills page, plan R14): its SKILL.md is someone
# else's text. The app marks such a skill with this file in its folder (agent_gate.py `_skill_opened`).
WEB_SKILL = "a skill installed from the web"
WEB_SKILL_MARKER = ".source.json"

# Claude Code's own tools.
_BUILTIN = {"WebFetch": WEB_PAGE, "WebSearch": WEB_SEARCH}
# The app's tools (mcp__jarvis__<name>).
_APP = {
    "web_search": WEB_SEARCH,
    "clipboard_read": CLIPBOARD,
    "take_screenshot": SCREEN,
    "look_at_camera": CAMERA,
    "agent_task_status": TASK_RESULTS,
    # The app's mail and calendar tools (electron/services/mail-calendar): other people's words.
    "search_mail": MESSAGES,
    "read_mail": MESSAGES,
    "read_calendar": CALENDAR,
    # Meaning search over the folders the user chose: a PDF or a forwarded file may hold anyone's words.
    "search_my_documents": DOCUMENTS,
    # Windows notifications (what_did_i_miss): messages from other people and apps.
    "what_did_i_miss": MESSAGES,
    # Mail reminders / meeting prep: attendees, their mail, senders and subjects.
    "meeting_prep": MESSAGES,
    "snooze_mail": MESSAGES,
    "mail_reminders": MESSAGES,
}
# Text read off the screen by OCR (vision/tools.py `read_screen_text`): words anyone could have put
# on the screen (a page, a message, a document), handed to the brain as text. Treated like page text,
# not like a screenshot: after it, screen typing and key presses ask too (gated_action).
SCREEN_TEXT = "text read off the screen"
# A board on USB (boards.py, docs/ARDUINO_SENSORS_PLAN.md A3): its name, sensor and pin names and error lines
# come from a sketch anyone could have flashed, so they are someone else's text too.
BOARD = "text from a board on USB"
# A pin write on such a board (boards.py board_set): the app asks for every one; after other untrusted content
# the engine asks first, saying why (agent_gate.py `_board_gate`).
BOARD_SET_TOOL = "mcp__boards__board_set"
# Self-awareness (self_state.py, docs/SELF_AWARENESS_PLAN.md): the decision records and reflections the app keeps
# hold a task's goal, its plan steps and a refusal's reason. Those may have been written after a web page or a
# message was read, so reading them back is reading someone else's text. The other parts of `self_state` (state,
# counts, tool names, proposals) and `my_work` are not: they are not marked.
SELF_RECORDS = "records of its own earlier work"
SELF_STATE_TOOL = "mcp__self__self_state"
SELF_RECORD_PARTS = frozenset({"decisions", "reflections"})
# Phase F map (geomap.py): place names from the map provider and labels in a saved map are someone else's text.
MAP_TEXT = "text from the map provider"
# Phase F Jarvis Browser (browser_ui.py): acting on a page. After untrusted content each needs the user's yes,
# in full trust too: the page (or a mail, a file ...) may be steering the click or what is typed.
BROWSER_UI_CLICK_TOOL = "mcp__jarvis_browser__browser_click"
BROWSER_UI_TYPE_TOOL = "mcp__jarvis_browser__browser_type"
BROWSER_UI_PRESS_TOOL = "mcp__jarvis_browser__browser_press"
# Plan I11 (attached.py, off by default): a file attached in the chat box may hold anyone's words. A message
# that carries attached files taints its turn (agent.py `say`), and so does reading one later (here).
ATTACHED_FILE = "a file attached in the chat box"
# Engine MCP servers: exact tools, then whole servers.
_MCP_TOOLS = {
    "mcp__attached__read_attached_file": ATTACHED_FILE,
    "mcp__research__deep_research": RESEARCH,
    "mcp__research__past_research": RESEARCH,
    "mcp__tasks__task_status": TASK_RESULTS,
    "mcp__computer__read_screen_text": SCREEN_TEXT,
    # The target resolver (vision/resolve.py): its results hold OCR text and control names off the screen.
    "mcp__computer__find_on_screen": SCREEN_TEXT,
    "mcp__computer__click_text": SCREEN_TEXT,
    # Roamies plan R4 (walkthrough.py): its results name the controls it found on the screen.
    "mcp__computer__guide_walkthrough": SCREEN_TEXT,
    # Free drawing (draw.py): a shape placed by a control's name comes back with that name and its window.
    "mcp__computer__draw_on_screen": SCREEN_TEXT,
    # Plain-text screen lane (FREEFALL_AUDIT.md F17, vision/text_lane.py): the local model acts on control names off the
    # screen, so its own typing and key presses ask after it like after read_screen_text.
    "mcp__computer__screen_lane": SCREEN_TEXT,
    # Phase F map (geomap.py): results that carry provider text or saved labels.
    "mcp__geomap__map_search_location": MAP_TEXT,
    "mcp__geomap__map_geocode": MAP_TEXT,
    "mcp__geomap__map_reverse_geocode": MAP_TEXT,
    "mcp__geomap__map_find_route": MAP_TEXT,
    "mcp__geomap__map_get_state": MAP_TEXT,
}
_MCP_SERVERS = {
    # Every screen tool can hand back a screenshot (screen.py `_ok` / `_fail`).
    "computer": SCREEN,
    # The app's controlled browser (browser.py): every page it reads is someone else's text.
    "browser": WEB_PAGE,
    # Tabs of the user's own signed-in Chrome (chrome.py): someone else's text too.
    "chrome": WEB_PAGE,
    # Boards on USB (boards.py): what a board reports.
    "boards": BOARD,
    # The visible Jarvis Browser (browser_ui.py): pages, tab titles, history and bookmark titles.
    "jarvis_browser": WEB_PAGE,
}
# Messaging servers / tools (email, WhatsApp, chat): whatever they return was written by someone else.
_MESSAGING_SERVER = re.compile(r"mail|gmail|outlook|inbox|whatsapp|telegram|signal|sms|slack|discord", re.I)
_MESSAGING_READ = re.compile(
    r"^(?:read|get|list|search|fetch|check|open|find|query)_\w*(?:mail|inbox|whatsapp|telegram|sms|message|chat)", re.I
)
# Folders whose files came from outside (downloads, browser / mail caches, chat apps).
# QA-SEC-02 (23 Dec 2026): also the new Outlook's saved attachments (Olk\Attachments); the user's own
# folders (Documents, Desktop, projects) stay clean. The Downloads folder where it really is (moved or with
# another name) and the Jarvis Browser's own downloads folder come from the app (JARVIS_DOWNLOAD_FOLDERS).
_OUTSIDE_FOLDER = re.compile(
    r"[\\/](?:downloads|inetcache|temporary internet files|content\.outlook|securetempfolder|"
    r"olk[\\/]attachments|telegram desktop|whatsapp)(?:[\\/]|$)",
    re.I,
)
# QA-SEC-02: download folders the app knows (the system Downloads folder as Windows / the desktop reports it,
# and the Jarvis Browser's chosen downloads folder), as a JSON list in the engine's environment. A drive root
# or the home folder itself is never taken (it would make every file outside content).
DOWNLOAD_FOLDERS_ENV = "JARVIS_DOWNLOAD_FOLDERS"
_DOWNLOAD_FOLDERS_MAX = 8

# Shell commands that print outside text into the turn (SA-25). A command that fetches from the
# web, or reads a file out of one of the folders above, brings in words someone else wrote, the
# same as WebFetch or Read would.
_SHELL_FETCH = re.compile(
    r"(?<![\w-])(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|xh|lynx|w3m|links)(?:\.exe)?(?![\w-])"
    r"|(?<![\w-])https?\s+(?:get|post|put|patch|delete|head|-|[\w.-]+\.[a-z]{2,}|:)"
    r"|\b(?:downloadstring|downloaddata|openread)\s*\("
    r"|\burlopen\s*\(|\brequests\.(?:get|post|put|request)\s*\(|\bhttpx\.(?:get|post|stream)\s*\("
    r"|\bfetch\s*\(\s*['\"]https?:"
    r"|\bgh(?:\.exe)?\s+(?:api|issue\s+view|pr\s+view|release\s+view|gist\s+view|search|repo\s+(?:clone|view|sync))\b"
    # QA-SEC-01: a repository from elsewhere. Its files, and what the remote prints ("remote: ..."), are
    # someone else's words. Git's own options may come first (`git -C <folder> pull`, `git -c k=v fetch`).
    r"|(?<![\w-])git(?:\.exe)?(?:\s+(?:-[cC]\s+(?:\"[^\"]*\"|'[^']*'|\S+)|--(?:git-dir|work-tree)(?:=|\s+)\S+|-\S+))*"
    r"\s+(?:clone|pull|fetch|submodule\s+(?:update|add|sync)|remote\s+update)(?![\w-])"
    r"|(?<![\w-])svn(?:\.exe)?\s+(?:checkout|co|export|update|up)(?![\w-])"
    r"|(?<![\w-])hg(?:\.exe)?\s+(?:clone|pull)(?![\w-])",
    re.I,
)
_URL_HOST = re.compile(r"https?://(?:[^\s/@'\"]*@)?(\[[0-9a-f:]+\]|[^\s/:'\"`)]+)", re.I)
_LOOPBACK = re.compile(r"^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0)$", re.I)
_SHELL_READER = re.compile(
    r"(?<![\w-])(?:get-content|gc|cat|type|more|less|head|tail|select-string|sls|findstr|grep|rg|strings|"
    r"import-csv|convertfrom-json|import-clixml|pdftotext|expand-archive|unzip|tar|7z)(?:\.exe)?(?![\w-])"
    r"|\bopen\s*\(|\bread(?:alltext|alllines|_text|lines)?\s*\(|\bpython[\d.]*(?:\.exe)?\s|\bnode(?:\.exe)?\s",
    re.I,
)

SUMMARY_LIMIT = 240


# Windows takes both separators; elsewhere a backslash is an ordinary character in a name.
_BOTH_SEPARATORS = os.name == "nt"


def _norm(path: Any) -> str:
    text = str(path or "").strip().strip("\"'")
    if not text:
        return ""
    text = os.path.expandvars(os.path.expanduser(text))
    return text.replace("/", "\\") if _BOTH_SEPARATORS else text


def _clean_folders(folders: Iterable[Any]) -> tuple[str, ...]:
    home = os.path.normcase(os.path.abspath(os.path.expanduser("~"))).rstrip("\\/")
    kept: list[str] = []
    for folder in folders:
        text = _norm(folder) if isinstance(folder, str) else ""
        if not text or not os.path.isabs(text) or len(text) > 1024:
            continue
        full = os.path.normcase(os.path.abspath(text)).rstrip("\\/")
        # A drive root ("C:", "/") or the home folder itself: every file would count as outside content.
        if not full or full == os.path.splitdrive(full)[0] or os.path.dirname(full) == full or full == home:
            continue
        if full in kept:
            continue
        kept.append(full)
        if len(kept) >= _DOWNLOAD_FOLDERS_MAX:
            break
    return tuple(kept)


def _folders_from_env() -> tuple[str, ...]:
    import json

    raw = os.environ.get(DOWNLOAD_FOLDERS_ENV, "")
    if not raw.strip():
        return ()
    try:
        value = json.loads(raw)
    except ValueError:
        return ()
    return _clean_folders(value) if isinstance(value, list) else ()


_download_folders: tuple[str, ...] = _folders_from_env()

# The Jarvis Browser's downloads folder can be changed in Settings while the engine runs. The app keeps it in
# <userData>/browser_settings.json (electron/services/browser/settings.js, `downloadsDir`), and the engine's own
# folder is <userData>/voice-beta-agent, so the file is one folder up. It is looked at before every check (one
# stat; read again only when it changed), and a new folder is ADDED: the folder used before the change still
# holds downloaded files, so it stays outside content for the rest of the session. A file that cannot be read
# (half written) changes nothing and is read again at the next check.
_BROWSER_SETTINGS_FILE = "browser_settings.json"
_SESSION_FOLDERS_MAX = 64
_settings_stamp: tuple[str, int, int] | None = None
_from_start = len(_download_folders)


def _browser_settings_file() -> str:
    home = os.environ.get("JARVIS_VOICE_AGENT_HOME", "").strip().rstrip("\\/")
    if not home or not os.path.isabs(home):
        return ""
    return os.path.join(os.path.dirname(home), _BROWSER_SETTINGS_FILE)


# The system Downloads folder can be moved in the OS while the engine runs (Windows: Properties >
# Location; Linux: ~/.config/user-dirs.dirs). The app names it once, at start (download-folders.js,
# from the same OS setting), so the engine asks the OS itself: one cheap look, at most once every
# SYSTEM_LOOK_SECS, before a check. Where it was at the first look is where the app found it; only a
# place that differs from the last look is ADDED (the old folder still holds downloaded files).
SYSTEM_LOOK_SECS = 5.0
_FOLDERID_DOWNLOADS = (0x374DE290, 0x123F, 0x4565, (0x91, 0x64, 0x39, 0xC4, 0x92, 0x5E, 0x46, 0x7B))
_XDG_DOWNLOAD = re.compile(r'^\s*XDG_DOWNLOAD_DIR\s*=\s*"?([^"\n]*)"?\s*$', re.MULTILINE)
_system_seen: str | None = None
_system_looked = 0.0


def _windows_downloads() -> str:
    import ctypes
    from ctypes import wintypes

    class Guid(ctypes.Structure):
        _fields_ = [("a", wintypes.DWORD), ("b", wintypes.WORD), ("c", wintypes.WORD), ("d", ctypes.c_ubyte * 8)]

    a, b, c, d = _FOLDERID_DOWNLOADS
    folder_id = Guid(a, b, c, (ctypes.c_ubyte * 8)(*d))
    found = ctypes.c_void_p()
    shell32 = ctypes.WinDLL("shell32")
    ole32 = ctypes.WinDLL("ole32")
    shell32.SHGetKnownFolderPath.argtypes = (ctypes.POINTER(Guid), wintypes.DWORD, wintypes.HANDLE, ctypes.POINTER(ctypes.c_void_p))
    shell32.SHGetKnownFolderPath.restype = ctypes.c_long
    ole32.CoTaskMemFree.argtypes = (ctypes.c_void_p,)
    ole32.CoTaskMemFree.restype = None
    dont_verify = 0x00004000  # KF_FLAG_DONT_VERIFY: the path as set, also when the drive is not there
    try:
        if shell32.SHGetKnownFolderPath(ctypes.byref(folder_id), dont_verify, None, ctypes.byref(found)) != 0 or not found.value:
            return ""
        return ctypes.wstring_at(found.value)
    finally:
        if found.value:
            ole32.CoTaskMemFree(found)


def _xdg_downloads(file: str, home: str) -> str:
    """XDG_DOWNLOAD_DIR from a user-dirs.dirs file ("" when it is missing, unset, or the home folder itself)."""
    try:
        with open(file, encoding="utf-8", errors="replace") as handle:
            text = handle.read(65536)
    except OSError:
        return ""
    found = _XDG_DOWNLOAD.search(text)
    if not found:
        return ""
    value = found.group(1).strip()
    root = home.rstrip("/")
    if value.startswith("$HOME"):
        value = root + value[len("$HOME"):]
    elif value.startswith("${HOME}"):
        value = root + value[len("${HOME}"):]
    if not value.startswith("/") or value.rstrip("/") == root:
        return ""
    return value


def _system_downloads() -> str:
    """Where the OS says the Downloads folder is now ("" when it does not say)."""
    if hostos.on_windows():
        return _windows_downloads()
    if hostos.on_linux():
        home = os.path.expanduser("~")
        config = os.environ.get("XDG_CONFIG_HOME", "").strip() or os.path.join(home, ".config")
        return _xdg_downloads(os.path.join(config, "user-dirs.dirs"), home)
    return ""  # macOS keeps Downloads in the home folder


def _look_at_system_folder(first: bool = False) -> None:
    """Never raises. `first`: only remember where it is (the app's list already holds the place at start)."""
    global _system_seen, _system_looked
    now = time.monotonic()
    if not first and _system_seen is not None and now - _system_looked < SYSTEM_LOOK_SECS:
        return
    _system_looked = now
    try:
        found = _clean_folders([_system_downloads()])
    except Exception:  # noqa: BLE001 - the OS did not answer: asked again at the next look
        return
    folder = found[0] if found else ""
    if first or _system_seen is None:
        _system_seen = folder
        return
    if not folder or folder == _system_seen:
        return
    _system_seen = folder
    _add_session_folders([folder])


def _add_session_folders(folders: Iterable[str]) -> None:
    global _download_folders
    new = [item for item in folders if item not in _download_folders]
    if not new:
        return
    kept = list(_download_folders) + new
    # Full (not reachable by hand): the oldest folder added while running goes, never one known at start.
    while len(kept) > max(_SESSION_FOLDERS_MAX, _from_start + 1):
        del kept[_from_start]
    _download_folders = tuple(kept)


_look_at_system_folder(first=True)


def refresh_download_folders() -> tuple[str, ...]:
    """Add the browser's downloads folder as it is set now, and the system Downloads folder when the
    OS moved it. Never removes a folder; never raises."""
    global _download_folders, _settings_stamp
    _look_at_system_folder()
    file = _browser_settings_file()
    if not file:
        return _download_folders
    try:
        info = os.stat(file)
        stamp = (file, info.st_mtime_ns, info.st_size)
        if stamp == _settings_stamp:
            return _download_folders
        import json

        with open(file, encoding="utf-8") as handle:
            saved = json.load(handle)
    except (OSError, ValueError):
        return _download_folders
    _settings_stamp = stamp
    folder = saved.get("downloadsDir") if isinstance(saved, dict) else None
    _add_session_folders(_clean_folders([folder]))
    return _download_folders


def set_download_folders(folders: Iterable[Any]) -> tuple[str, ...]:
    """Replace the app's download folders (tests; the engine reads them from its environment at start)."""
    global _download_folders, _settings_stamp, _from_start
    _download_folders = _clean_folders(folders or ())
    _from_start = len(_download_folders)
    _settings_stamp = None
    _look_at_system_folder(first=True)
    return _download_folders


def download_folders() -> tuple[str, ...]:
    return _download_folders


def _in_download_folder(text: str) -> bool:
    refresh_download_folders()
    if not text or not _download_folders:
        return False
    try:
        full = os.path.normcase(os.path.abspath(text))
    except (TypeError, ValueError):
        return False
    for folder in _download_folders:
        if full == folder or full.startswith(folder.rstrip("\\/") + os.sep):
            return True
    return False


def _names_download_folder(command: str) -> bool:
    """A shell command that names one of the app's download folders (judged from its words)."""
    refresh_download_folders()
    if not _download_folders:
        return False
    text = os.path.normcase(command.replace("/", "\\") if _BOTH_SEPARATORS else command)
    expanded = os.path.normcase(os.path.expandvars(text))
    return any(folder in text or folder in expanded for folder in _download_folders)


def from_outside(path: Any) -> bool:
    """A file that came from the web, an email or a chat app (judged by its folder)."""
    text = _norm(path)
    return bool(text) and (bool(_OUTSIDE_FOLDER.search(text)) or _in_download_folder(text))


def shell_source(command: Any) -> str:
    """What outside text a shell command prints into the turn — "" when none.

    Judged from the command's words: it cannot see inside a script file or a variable.
    """
    text = str(command or "")
    if not text.strip():
        return ""
    if _SHELL_FETCH.search(text):
        hosts = _URL_HOST.findall(text)
        # A fetch from this PC itself (a local server) is not outside content.
        if not hosts or not all(_LOOPBACK.match(host) for host in hosts):
            return WEB_PAGE
    if _SHELL_READER.search(text) and (
        _OUTSIDE_FOLDER.search(text.replace("/", "\\") + "\\") or _names_download_folder(text)
    ):
        return DOWNLOADED_FILE
    return ""


# QA-SEC-01: the folder a repository from elsewhere was put in. Its files came from outside, like a file in
# Downloads, in later turns too: agent_gate.py keeps these folders for the session (FETCHED_KEPT at most).
FETCHED_KEPT = 50  # a first value, not measured
_CLONE_VERB = re.compile(
    r"(?<![\w-])(?P<tool>git|gh|svn|hg)(?:\.exe)?\b(?P<pre>[^\n;|&]*?)\s(?P<verb>clone|checkout|co|pull|fetch)(?![\w-])"
    r"(?P<rest>[^\n;|&]*)",
    re.I,
)
# Clone options that take the next word as their value (git and gh's `-- <git flags>`).
_OPTION_WITH_VALUE = frozenset({
    "-b", "--branch", "-o", "--origin", "--depth", "-c", "--config", "-j", "--jobs", "--reference",
    "--reference-if-able", "--separate-git-dir", "-u", "--upload-pack", "--template", "--filter",
    "--shallow-since", "--shallow-exclude", "--bundle-uri", "-r", "--revision", "--username", "--password",
})


def _words(text: str) -> list[str]:
    return [w.strip("\"'") for w in re.findall(r"\"[^\"]*\"|'[^']*'|\S+", text)]


def _repo_name(repo: str) -> str:
    tail = re.split(r"[\\/:]", repo.rstrip("\\/"))[-1]
    return tail[:-4] if tail.lower().endswith(".git") else tail


def fetched_folders(command: Any, cwd: str = "") -> list[str]:
    """The folders this shell command fills with files from elsewhere (a clone's target, `git -C <folder>
    pull`), as absolute paths. Judged from the words: a folder named only by an earlier `cd` is not seen."""
    text = str(command or "")
    if not shell_source(text):
        return []
    out: list[str] = []
    for match in _CLONE_VERB.finditer(text):
        tool, verb = match["tool"].lower(), match["verb"].lower()
        pre, rest = _words(match["pre"]), _words(match["rest"])
        folder = ""
        if verb in ("clone", "checkout", "co"):
            if tool == "gh" and (not pre or pre[-1].lower() != "repo"):
                continue
            if tool == "git" and verb != "clone":
                continue
            plain: list[str] = []
            skip = False
            for word in rest:
                if word == "--":
                    if tool == "gh":
                        break  # what follows are git's own flags
                    continue
                if skip:
                    skip = False
                    continue
                if word.startswith("-"):
                    skip = word.lower() in _OPTION_WITH_VALUE
                    continue
                plain.append(word)
            if not plain:
                continue
            folder = plain[1] if len(plain) > 1 else _repo_name(plain[0])
        elif tool == "git":
            # `git -C <folder> pull`. A bare `git pull` runs in the shell's current folder, which the words
            # do not name (the turn itself is still marked by shell_source).
            for index, word in enumerate(pre[:-1]):
                if word == "-C":
                    folder = pre[index + 1]
        if not folder:
            continue
        folder = _norm(folder)
        if cwd and not os.path.isabs(folder):
            folder = os.path.join(_norm(cwd), folder)
        folder = os.path.normpath(folder)
        if folder not in out:
            out.append(folder)
    return out


def _in_fetched(target: Any, fetched: Iterable[str]) -> bool:
    path = _norm(target)
    return bool(path) and any(_reaches(path, folder) for folder in fetched if folder)


def _names_fetched(command: str, fetched: Iterable[str]) -> bool:
    """A shell command that reads a file and names one of the fetched folders."""
    folders = [f for f in fetched if f]
    if not folders or not _SHELL_READER.search(command):
        return False
    text = command.replace("/", "\\").lower() if _BOTH_SEPARATORS else command.lower()
    return any(folder.lower().rstrip("\\/") in text for folder in folders)


def source(name: str, args: Mapping[str, Any] | None = None, fetched: Iterable[str] = ()) -> str:
    """What untrusted content this tool call brings into the turn, in plain words — "" when none.

    `fetched`: folders a repository from elsewhere was put in this session (fetched_folders);
    reading a file there is reading a downloaded file."""
    name = str(name or "")
    args = args or {}
    fetched = list(fetched or ())
    if name in _BUILTIN:
        return _BUILTIN[name]
    if name in SHELL_TOOLS:
        found = shell_source(args.get("command"))
        if not found and _names_fetched(str(args.get("command") or ""), fetched):
            return DOWNLOADED_FILE
        return found
    if name in FILE_READ_TOOLS:
        target = args.get("file_path") or args.get("notebook_path") or args.get("path") or ""
        if from_outside(target) or _in_fetched(target, fetched):
            return DOWNLOADED_FILE
        from jarvis_voice import attached  # plan I11: in-memory list of attached paths, no I/O

        return ATTACHED_FILE if attached.is_attached(target) else ""
    if name in _MCP_TOOLS:
        return _MCP_TOOLS[name]
    if name == SELF_STATE_TOOL:
        return SELF_RECORDS if " ".join(str(args.get("part") or "").split()).lower() in SELF_RECORD_PARTS else ""
    if not name.startswith("mcp__"):
        return ""
    server, _, short = name[len("mcp__"):].partition("__")
    if server == "jarvis":
        if short in _APP:
            return _APP[short]
        return MESSAGES if _MESSAGING_READ.search(short) else ""
    if server in _MCP_SERVERS:
        return _MCP_SERVERS[server]
    if server.startswith(("ext_", "extl_")):
        return CONNECTOR
    if _MESSAGING_SERVER.search(server) or _MESSAGING_READ.search(short):
        return MESSAGES
    return ""


def _inside(path: str, folder: str) -> bool:
    """Inside `folder` by its name AND by where it really is: a link in the memory folder that leads
    out of it (`memory/x -> ~/.bashrc`) is not a safe write."""
    if not folder:
        return False
    try:
        for resolve in (os.path.abspath, os.path.realpath):
            target = os.path.normcase(resolve(path))
            root = os.path.normcase(resolve(folder))
            if os.path.commonpath([target, root]) != root:
                return False
        return True
    except (ValueError, OSError):  # different drives, odd input
        return False


def _reaches(path: str, folder: str) -> bool:
    """`path` is in `folder` by its name or by where it really is (case ignored: Windows and macOS)."""
    try:
        for resolve in (os.path.abspath, os.path.realpath):
            target, root = resolve(path).lower(), resolve(folder).lower()
            if os.path.commonpath([target, root]) == root:
                return True
    except (ValueError, OSError):
        return True  # cannot tell: ask
    return False


def _clip(text: Any, limit: int) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def gated_action(
    name: str, args: Mapping[str, Any] | None, safe_dirs: Iterable[str] = (), sources: Iterable[str] = (),
    gated_dirs: Iterable[str] = (), memory_card: bool = False,
) -> str:
    """What this call would do that needs approval after untrusted content — "" when it is not gated.

    Every shell command, background task start or note to a running task, scheduled prompt,
    pin write on a board (boards.py), and screen click, drag, pointer move, typing / key press
    is gated. A file change
    is gated unless its target is inside one of `safe_dirs` (Jarvis Data, the memory folder)
    and not inside one of `gated_dirs` (files or folders there that later brains read as instructions).
    A file change with no path fails closed. `memory_card` (plan I1): the conversation started from
    the app's memory card, so a save into that memory (MEMORY_SAVE_TOOLS) is gated too: a line saved
    after a web page or a mail would be read by every later conversation, a lasting prompt injection.
    Closing a promise (follow_up with done) saves nothing and is not gated.

    `sources` = what tainted the conversation. When the screen is the only source (owner, 9 Dec 2026),
    screen clicks, pointer moves, typing and key presses are not gated (shell, file changes,
    background tasks and scheduled prompts still are): screen control stays usable, and typed
    text still gets safety.py's deny list (SA-03).
    """
    args = args or {}
    names = {s for s in sources if s}
    if names and names <= {SCREEN} and name in SCREEN_ACT_TOOLS:
        return ""
    if name in SHELL_TOOLS:
        return f"run: {_clip(args.get('command'), SUMMARY_LIMIT)}"
    if name == START_TASK_TOOL:
        # A background agent with its own shell: the goal could carry the injected instruction.
        return f"start a background task: {_clip(args.get('goal'), SUMMARY_LIMIT)}"
    if name == STEER_TASK_TOOL:
        # The note is a new instruction for an agent with its own shell.
        return f"give a running background task this instruction: {_clip(args.get('note'), SUMMARY_LIMIT)}"
    if name == SCREEN_TYPE_TOOL:
        return f"type on the screen: {_clip(args.get('text'), SUMMARY_LIMIT)}"
    if name == SCREEN_KEY_TOOL:
        times = args.get("repeat")
        again = f" ({int(times)} times)" if isinstance(times, int) and not isinstance(times, bool) and times > 1 else ""
        return f"press keys on the screen: {_clip(args.get('text'), 80)}{again}"
    if name in SCREEN_POINTER_TOOLS:
        where = next((args.get(key) for key in ("target", "query", "name", "number", "start_target", "coordinate", "start_coordinate")
                      if args.get(key) not in (None, "")), None)
        at = f": {_clip(where, 80)}" if where is not None else ""
        return f"{SCREEN_POINTER_TOOLS[name]} on the screen{at}"
    if name == SCHEDULE_TOOL:
        when = _clip(args.get("cron"), 40)
        repeat = ", repeating" if args.get("recurring") is True else ""
        return f"schedule ({when}{repeat}): {_clip(args.get('prompt'), SUMMARY_LIMIT)}"
    if name == BOARD_SET_TOOL:
        if names and names <= {BOARD}:
            # Only a board's own text this turn: the app's banner, asked for every pin write anyway, shows the
            # board, the pin and the value, so no second question (the same idea as "screen alone" above).
            return ""
        board = _clip(args.get("board"), 40) or "the connected board"
        value = args.get("value")
        shown = _clip("(no value given)" if value is None else str(value), 16)
        return f"set pin {_clip(args.get('pin'), 8) or '(no pin given)'} to {shown} on {board}"
    if name == LEAN_OPEN_TOOL:
        if names and names <= {SCREEN}:
            return ""  # the same "screen alone" rule as launch_app (windows_tools.py)
        return f"open {_clip(args.get('target') or '(nothing given)', SUMMARY_LIMIT)}"
    if name == LEAN_REMEMBER_TOOL:
        shown = _clip(args.get("fact") or "(nothing given)", SUMMARY_LIMIT)
        return f"save this to memory, where every later conversation reads it: {shown}"
    if memory_card and name in MEMORY_SAVE_TOOLS:
        if name.endswith("follow_up") and args.get("done") is True:
            return ""
        shown = _clip(args.get(MEMORY_SAVE_TOOLS[name]) or "(nothing given)", SUMMARY_LIMIT)
        return f"save this to memory, where every later conversation reads it: {shown}"
    if name == BROWSER_UI_CLICK_TOOL:
        return f"click item {_clip(str(args.get('index', '?')), 12)} on the web page in the Jarvis Browser"
    if name == BROWSER_UI_TYPE_TOOL:
        return f"type into the web page in the Jarvis Browser: {_clip(args.get('text'), SUMMARY_LIMIT)}"
    if name == BROWSER_UI_PRESS_TOOL:
        return f"press {_clip(args.get('key'), 20)} on the web page in the Jarvis Browser"
    if name == NOTES_WRITE_TOOL:
        verb = "add to the note" if str(args.get("mode") or "").lower() == "append" else "write the note"
        return f"{verb} {_clip(args.get('path') or '(no name given)', SUMMARY_LIMIT)} in their notes folder"
    if name in WRITE_TOOLS:
        target = _norm(args.get("file_path") or args.get("notebook_path") or args.get("path") or "")
        if (
            target and any(_inside(target, folder) for folder in safe_dirs if folder)
            and not any(_reaches(target, folder) for folder in gated_dirs if folder)
        ):
            return ""
        verb = "write" if name == "Write" else "change"
        return f"{verb} the file {_clip(target or '(no path given)', SUMMARY_LIMIT)}"
    return ""


def describe_sources(sources: Iterable[str]) -> str:
    names = list(dict.fromkeys(s for s in sources if s))
    if not names:
        return "untrusted content"
    if len(names) == 1:
        return names[0]
    if len(names) == 2:
        return f"{names[0]} and {names[1]}"
    return f"{', '.join(names[:-1])} and {names[-1]}"


def summary(sources: Iterable[str], action: str, kind: str = "") -> str:
    """The approval banner: why Jarvis is asking, then what it wants to do."""
    text = f"Jarvis read {describe_sources(sources)} in this conversation and now wants to {action}"
    return f"{kind}. {text}" if kind else text


def audit_label(sources: Iterable[str]) -> str:
    """Short machine-ish label for the security log: "web_page,clipboard"."""
    names = list(dict.fromkeys(s for s in sources if s))
    return ",".join(re.sub(r"[^a-z]+", "_", s.lower()).strip("_") for s in names)


REFUSED = (
    "REFUSED: in this conversation you read untrusted content (web, screen, clipboard, files or messages), so this "
    "action needed their approval on screen, and they declined it (or did not answer in time). It was not run. "
    "Do not retry it or do the same thing another way; tell them briefly that it was not done."
)
