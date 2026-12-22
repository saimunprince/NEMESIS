# Parts adapted from freefall (https://github.com/walidboulanouar/freefall, commit 67d3757), MIT License, Copyright (c) 2026 Freefall contributors
# (safety/gate.py: the always-confirm key tables CONFIRM_COMBOS, WINDOWS_CONFIRM_COMBOS, WINDOWS_CLOSE_COMBOS,
# WINDOWS_SEND_COMBOS, WINDOWS_SYSTEM_COMBOS, the subset rule of SafetyGate._combo, and the idea of
# return_may_send / search_or_address_field; see docs/SOURCE_PROVENANCE.md).
"""Key presses that always ask first (FREEFALL_AUDIT.md, item F4).

The brain's screen keys (screen.py `key`, and `type`, where a new line presses Enter) can do what a
tool with its own question does without the question: Alt+F4 closes a window that close_window
would have asked about, Ctrl+Enter sends a mail, Win+R opens a box that runs commands. So, in both
approvals modes (approval.py) and before the taint gate, agent.py asks the user on the approval banner
before any of these is pressed. No answer within the approval timeout is a no.

  close    Alt+F4, Ctrl+F4, Ctrl+W, Ctrl+Q (Ctrl+Shift+W and the like contain Ctrl+W)
  send     Ctrl+Enter (and Ctrl+Shift+Enter), Alt+S (Outlook's Send)
  delete   Shift+Delete (deletes without the Recycle Bin); in a file manager, Delete or Ctrl+D on
           the selected files (not while a text box there has the cursor), and F8 in Total Commander
  system   Win+R (the Run box), Win+L (locks the PC), Ctrl+Shift+Esc (Task Manager), Win+X (the menu that
           shuts down, restarts or signs out with one or two more keys: Win+X U U)
  menu     Alt+Space (the window menu, where C closes the window); asked when the menu opens, because the
           key that picks Close may come in the next call
  enter    Enter (or a typed line break) while the box with the cursor is a text box in a chat or
           mail app, a web mail or chat page, or a box named like a message or reply box

A chord asks when it holds one of these sets, whatever else is held (freefall's subset rule), so
Ctrl+Alt+W asks like Ctrl+W. Left and right modifiers count as the same key.

Held modifiers across calls: freefall's planner can hold a key on one line and press another on the
next ("hold cmd", "press delete"). Jarvis's key tool cannot: every chord of a call is pressed and
released before the next (hands.Hands.press), and the click tools may hold only modifiers during the
click (hands.modifier_keys). So a chord is always one call's own `a+b`, and that is what is checked.

What decides: the keys come from the brain's call; the app is the program of the window in front
(its file name, which no web page or message can change). Window titles and control names are
screen text: they can only ADD a question (a page named like a mail page asks), never take one away,
except two exact names a browser gives its own address bar and a few exact search-box names, which
are compared whole (a channel named "search" makes "Message #search", which still asks).

Nothing on the screen can answer the question: it is the approval banner's own button (approval.py).
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from loguru import logger

SCREEN_KEY_TOOL = "mcp__computer__key"
SCREEN_TYPE_TOOL = "mcp__computer__type"
TOOLS = frozenset({SCREEN_KEY_TOOL, SCREEN_TYPE_TOOL})

# Canonical key names, from the virtual key codes hands.parse_keys gives (Windows codes; linux_hands
# maps the same codes), so "option", "alt_l" and "menu"-style aliases all count as one key.
_CANON: dict[int, str] = {
    0x11: "ctrl", 0xA2: "ctrl", 0xA3: "ctrl",
    0x10: "shift", 0xA0: "shift", 0xA1: "shift",
    0x12: "alt", 0xA4: "alt", 0xA5: "alt",
    0x5B: "win", 0x5C: "win",
    0x0D: "enter", 0x2E: "delete", 0x1B: "escape", 0x09: "tab", 0x08: "backspace",
    0x73: "f4", 0x75: "f6", 0x77: "f8", 0x20: "space",
}

# The tables (freefall's, as Windows names them). Each set asks when a chord holds all of it.
CLOSE_COMBOS = (frozenset({"alt", "f4"}), frozenset({"ctrl", "f4"}), frozenset({"ctrl", "w"}), frozenset({"ctrl", "q"}))
SEND_COMBOS = (frozenset({"ctrl", "enter"}), frozenset({"alt", "s"}))
DELETE_COMBOS = (frozenset({"shift", "delete"}),)
RUN_COMBOS = (frozenset({"win", "r"}),)
LOCK_COMBOS = (frozenset({"win", "l"}),)
TASKS_COMBOS = (frozenset({"ctrl", "shift", "escape"}),)
# Keys-gate review: two routes that need no key from the tables above. Alt+Space opens the window menu (then C
# closes); Win+X opens the power user menu (then U U shuts down, U R restarts, U I signs out).
WINDOW_MENU_COMBOS = (frozenset({"alt", "space"}),)
POWER_MENU_COMBOS = (frozenset({"win", "x"}),)
# In a file manager only: Delete (alone or with Ctrl) and Ctrl+D delete the selected files.
FILE_DELETE_COMBOS = (frozenset({"delete"}), frozenset({"ctrl", "d"}))
# A file manager's own extra delete keys, by program: Total Commander deletes with F8.
APP_DELETE_COMBOS: dict[str, tuple[frozenset[str], ...]] = {
    "totalcmd": (frozenset({"f8"}),), "totalcmd64": (frozenset({"f8"}),),
}
_ANY_APP_DELETE = tuple(combo for combos in APP_DELETE_COMBOS.values() for combo in combos)

# Keys that may move the keyboard focus before a later Enter in the same call: what had the cursor
# when the call was checked is then not known for that Enter.
_MOVES_FOCUS = frozenset({"tab", "f6", "escape"})
_SHORTCUT_MODS = frozenset({"ctrl", "alt", "win"})

# Programs, by file name without ".exe", lowercase (Windows and the app names Linux's AT-SPI gives).
CHAT_APPS: dict[str, str] = {
    "ms-teams": "Teams", "teams": "Teams", "teams-for-linux": "Teams", "slack": "Slack", "discord": "Discord",
    "whatsapp": "WhatsApp", "whatsapp.root": "WhatsApp", "whatsapp-for-linux": "WhatsApp",
    "telegram": "Telegram", "telegram-desktop": "Telegram", "telegramdesktop": "Telegram",
    "signal": "Signal", "signal-desktop": "Signal", "skype": "Skype", "skypeforlinux": "Skype", "lync": "Skype for Business",
    "zoom": "Zoom", "element": "Element", "viber": "Viber", "messenger": "Messenger", "wechat": "WeChat", "weixin": "WeChat",
    "line": "LINE", "mattermost": "Mattermost", "mattermost-desktop": "Mattermost", "rocket.chat": "Rocket.Chat", "zalo": "Zalo",
}
MAIL_APPS: dict[str, str] = {
    "outlook": "Outlook", "olk": "Outlook", "hxoutlook": "Mail", "thunderbird": "Thunderbird", "betterbird": "Betterbird",
    "mailspring": "Mailspring", "mailclient": "eM Client", "postbox": "Postbox", "evolution": "Evolution", "geary": "Geary",
    "kmail": "KMail",
}
BROWSERS: dict[str, str] = {
    "chrome": "Chrome", "google-chrome": "Chrome", "chromium": "Chromium", "msedge": "Edge", "microsoft-edge": "Edge",
    "firefox": "Firefox", "brave": "Brave", "brave-browser": "Brave", "opera": "Opera", "vivaldi": "Vivaldi", "arc": "Arc",
    "librewolf": "LibreWolf", "waterfox": "Waterfox", "iexplore": "Internet Explorer",
}
FILE_MANAGERS: dict[str, str] = {
    "explorer": "File Explorer", "nautilus": "Files", "org.gnome.nautilus": "Files", "dolphin": "Dolphin", "nemo": "Nemo",
    "thunar": "Thunar", "pcmanfm": "PCManFM", "pcmanfm-qt": "PCManFM", "caja": "Caja", "files": "Files",
    "totalcmd": "Total Commander", "totalcmd64": "Total Commander", "dopus": "Directory Opus",
}

# Text boxes, by the role names desk.Focused carries (UI Automation's words; linux_screen_helper maps AT-SPI to them).
TEXT_ROLES = frozenset({"Edit", "Document"})
# A web page or message names a box like this: it only ever ADDS a question.
_MESSAGE_BOX = re.compile(
    r"(?i)\b(?:messages?|reply|replies|comment|compose|chat|write|post|send|direct)\b"
    r"|বার্তা|মেসেজ|উত্তর|মন্তব্য|লিখুন|লিখু|পাঠান"
)
# A browser tab of a web mail or chat service, by its window title (screen text: only adds a question).
_WEB_MAIL_OR_CHAT = re.compile(
    r"(?i)\b(?:gmail|outlook|hotmail|yahoo mail|proton ?mail|inbox|mail|whatsapp|messenger|slack|discord|teams|telegram"
    r"|signal|skype|linkedin|messages|chat|instagram|facebook|twitter|reddit)\b"
    r"|মেইল|ইনবক্স|বার্তা|চ্যাট"
)
# Exact names (whole, lowercase): a browser's own address bar (Chromium browsers, Firefox) and a few
# search boxes. Enter there loads or searches, it does not send.
NO_SEND_NAMES = frozenset({
    "address and search bar", "search or enter address", "search with google or enter address",
    "search", "search mail", "search box", "find", "search or start a new chat", "search or start new chat",
})


@dataclass(frozen=True)
class Place:
    """What a key would land on: the program in front (`app`, its file name), its title (screen text)
    and the focused control (`role`, `name`; `focus_known` False = could not tell)."""

    app: str = ""
    title: str = ""
    role: str = ""
    name: str = ""
    focus_known: bool = False


NOWHERE = Place()


def _stem(exe: Any) -> str:
    base = str(exe or "").replace("\\", "/").rsplit("/", 1)[-1].strip().lower()
    return base[:-4] if base.endswith(".exe") else base


def chords_of(text: Any) -> list[frozenset[str]]:
    """The key tool's text -> each chord's canonical key names. [] when the text is not keys
    (the tool itself then refuses it)."""
    from jarvis_voice.hands import HandsError, parse_keys

    try:
        parsed = parse_keys(str(text or ""))
    except HandsError:
        return []
    out = []
    for chord in parsed:
        out.append(frozenset(_CANON.get(code) or (chr(code).lower() if 0x30 <= code <= 0x5A else f"vk{code:02x}") for code in chord))
    return out


def _holds(chord: frozenset[str], table: tuple[frozenset[str], ...]) -> bool:
    return any(combo <= chord for combo in table)


def _plain_enter(chord: frozenset[str]) -> bool:
    """Enter alone (Shift+Enter is a new line in chat boxes; Ctrl+Enter is the send table's)."""
    return chord == frozenset({"enter"})


# ── Questions (English and Bangla) ───────────────────────────────────────────

_TEXT = {
    "en": {
        "close": "Press {keys} in {app}? It closes the window, tab or program, and unsaved work there may be lost.",
        "send": "Press {keys} in {app}? It may send the message or email that is open there.",
        "delete": "Press {keys} in {app}? It deletes what is selected for good, without the Recycle Bin.",
        "files": "Press {keys} in {app}? It deletes the selected files or folders.",
        "run": "Press {keys}? It opens the Run box, which starts any command typed into it.",
        "lock": "Press {keys}? It locks this PC.",
        "tasks": "Press {keys}? It opens Task Manager, where programs can be ended.",
        "menu": "Press {keys} in {app}? It opens the window menu, where one more key closes the window.",
        "power": "Press {keys}? It opens the menu that can shut down, restart or sign out of this PC with one or two more keys.",
        "enter": "Press Enter in {app}? The box with the cursor looks like a chat or mail box, so Enter may send what is written in it.",
        "typed": "Type text with a line break in {app}? The line break presses Enter, and the box with the cursor looks like a chat or mail box, so it may send what is written.",
        "here": "the window in front",
    },
    "bn": {
        "close": "{app}-এ {keys} চাপব? এতে উইন্ডো, ট্যাব বা প্রোগ্রাম বন্ধ হয়ে যায়, আর সেভ না করা কাজ হারাতে পারে।",
        "send": "{app}-এ {keys} চাপব? এতে খোলা মেসেজ বা ইমেইল পাঠিয়ে দেওয়া হতে পারে।",
        "delete": "{app}-এ {keys} চাপব? এতে বেছে রাখা জিনিস রিসাইকেল বিনে না গিয়ে একেবারে মুছে যায়।",
        "files": "{app}-এ {keys} চাপব? এতে বেছে রাখা ফাইল বা ফোল্ডার মুছে যায়।",
        "run": "{keys} চাপব? এতে Run বক্স খোলে, সেখানে লেখা যেকোনো কমান্ড চালু হয়ে যায়।",
        "lock": "{keys} চাপব? এতে এই পিসি লক হয়ে যায়।",
        "tasks": "{keys} চাপব? এতে Task Manager খোলে, সেখান থেকে প্রোগ্রাম বন্ধ করা যায়।",
        "menu": "{app}-এ {keys} চাপব? এতে উইন্ডোর মেনু খোলে, সেখানে আর একটা কী চাপলেই উইন্ডো বন্ধ হয়ে যায়।",
        "power": "{keys} চাপব? এতে এমন মেনু খোলে যেখান থেকে আর এক-দুটো কী চাপলেই এই পিসি বন্ধ, রিস্টার্ট বা সাইন আউট হয়ে যায়।",
        "enter": "{app}-এ Enter চাপব? কার্সর যে বক্সে আছে সেটা চ্যাট বা মেইলের বক্স মনে হচ্ছে, তাই Enter চাপলে লেখাটা পাঠিয়ে দেওয়া হতে পারে।",
        "typed": "{app}-এ লাইন ভাঙা লেখা টাইপ করব? লাইন ভাঙলে Enter চাপা হয়, আর কার্সর যে বক্সে আছে সেটা চ্যাট বা মেইলের বক্স মনে হচ্ছে, তাই লেখাটা পাঠিয়ে দেওয়া হতে পারে।",
        "here": "সামনের উইন্ডো",
    },
}

# What the brain is told after a no (or no answer in time).
DECLINED = (
    "REFUSED: they did not approve this key press on screen (or did not answer in time), so it was not pressed. "
    "Do not press it again or do the same another way; tell them briefly that it was not done."
)


def app_label(app: str, language: str = "en") -> str:
    stem = _stem(app)
    for table in (CHAT_APPS, MAIL_APPS, BROWSERS, FILE_MANAGERS):
        if stem in table:
            return table[stem]
    return stem or _TEXT["bn" if language == "bn" else "en"]["here"]


def _say(kind: str, keys: str, place: Place, language: str) -> str:
    text = _TEXT["bn" if language == "bn" else "en"]
    return text[kind].format(keys=keys, app=app_label(place.app, language))


def _key_words(chord: frozenset[str]) -> str:
    order = ("ctrl", "alt", "shift", "win")
    mods = [m for m in order if m in chord]
    rest = sorted(k for k in chord if k not in order)
    names = {"ctrl": "Ctrl", "alt": "Alt", "shift": "Shift", "win": "Win", "enter": "Enter", "delete": "Delete",
             "escape": "Esc", "f4": "F4", "f8": "F8", "space": "Space"}
    return "+".join(names.get(k, k.upper() if len(k) == 1 else k) for k in [*mods, *rest])


# ── The rules ────────────────────────────────────────────────────────────────


def combo_kind(chord: frozenset[str]) -> str:
    """The always-ask kind of one chord, wherever it is pressed; "" = none."""
    if _holds(chord, CLOSE_COMBOS):
        return "close"
    if _holds(chord, SEND_COMBOS):
        return "send"
    if _holds(chord, DELETE_COMBOS):
        return "delete"
    if _holds(chord, RUN_COMBOS):
        return "run"
    if _holds(chord, LOCK_COMBOS):
        return "lock"
    if _holds(chord, TASKS_COMBOS):
        return "tasks"
    if _holds(chord, POWER_MENU_COMBOS):
        return "power"
    if _holds(chord, WINDOW_MENU_COMBOS):
        return "menu"
    return ""


def _text_box(place: Place) -> bool:
    return place.role in TEXT_ROLES


def may_send(place: Place) -> bool:
    """Would Enter in the box with the cursor send what is in it? Unknown focus counts by the program only."""
    app = _stem(place.app)
    name = " ".join(str(place.name or "").split()).lower()
    if place.focus_known:
        if not _text_box(place) or name in NO_SEND_NAMES:
            return False
        if app in CHAT_APPS:
            return True
        if app in MAIL_APPS:
            # A mail's body is a document: Enter there starts a new line (sending is Ctrl+Enter or Alt+S, asked above).
            return place.role != "Document"
        if app in BROWSERS and _WEB_MAIL_OR_CHAT.search(str(place.title or "")):
            return True
        return bool(_MESSAGE_BOX.search(str(place.name or "")))
    # The cursor's box is not known (could not read it, or a key earlier in the call may have moved it).
    if app in CHAT_APPS or app in MAIL_APPS:
        return True
    return app in BROWSERS and bool(_WEB_MAIL_OR_CHAT.search(str(place.title or "")))


def _file_delete(chord: frozenset[str], place: Place) -> bool:
    app = _stem(place.app)
    if app not in FILE_MANAGERS or not _holds(chord, FILE_DELETE_COMBOS + APP_DELETE_COMBOS.get(app, ())):
        return False
    # While the cursor is in a text box (renaming, the address or search box), Delete only edits text.
    return not (place.focus_known and (_text_box(place) or place.role == "ComboBox"))


def needs_place(name: str, args: dict[str, Any] | None) -> bool:
    """Does the decision for this call depend on what is in front (a reading of the desk)?"""
    args = args or {}
    if name == SCREEN_TYPE_TOOL:
        return bool(re.search(r"[\r\n]", str(args.get("text") or "")))
    if name != SCREEN_KEY_TOOL:
        return False
    return any(_plain_enter(c) or _holds(c, FILE_DELETE_COMBOS + _ANY_APP_DELETE) for c in chords_of(args.get("text")))


def question_for(name: str, args: dict[str, Any] | None, place: Place = NOWHERE, language: str = "en") -> str:
    """The question to ask before this call, or "" when it may run. Pure: `place` is read by the caller."""
    args = args or {}
    if name == SCREEN_TYPE_TOOL:
        text = str(args.get("text") or "")
        cut = re.search(r"[\r\n]", text)
        if not cut:
            return ""
        # A Tab typed before the line break may move the cursor to another box first.
        at_enter = place if "\t" not in text[: cut.start()] else Place(app=place.app, title=place.title)
        return _say("typed", "", at_enter, language) if may_send(at_enter) else ""
    if name != SCREEN_KEY_TOOL:
        return ""
    moved = False
    for chord in chords_of(args.get("text")):
        kind = combo_kind(chord)
        if kind:
            return _say(kind, _key_words(chord), place, language)
        here = place if not moved else Place(app=place.app, title=place.title)
        if _file_delete(chord, here):
            return _say("files", _key_words(chord), here, language)
        if _plain_enter(chord) and may_send(here):
            return _say("enter", "Enter", here, language)
        if chord & _MOVES_FOCUS or chord & _SHORTCUT_MODS:
            moved = True
    return ""


# ── Reading the desk (the platform layer, desk.py) ───────────────────────────

FOCUS_TIMEOUT_S = 0.5  # first value: the same limit as the desk's own focus read


def read_place(reads: Any = None) -> Place:
    """The window in front and the focused control, from `reads` (the screen hands' desk; this machine's
    desk when None). Never raises; unknown = blank. Run off the event loop (a UI Automation read can take
    up to FOCUS_TIMEOUT_S)."""
    try:
        if reads is None:
            from jarvis_voice import desk

            reads = desk.current()
        front = reads.front_window()
        focused = reads.focused(FOCUS_TIMEOUT_S)
    except Exception as error:  # noqa: BLE001 — an unreadable desk is "unknown", never an error
        logger.debug(f"Key gate: the desk could not be read — {type(error).__name__}")
        return NOWHERE
    return Place(
        app=str(getattr(front, "exe", "") or ""),
        title=str(getattr(front, "title", "") or ""),
        role=str(getattr(focused, "role", "") or ""),
        name=str(getattr(focused, "name", "") or ""),
        focus_known=focused is not None,
    )


async def question(name: str, args: dict[str, Any] | None, language: str = "en",
                   read: Callable[[], Place] | None = None) -> str:
    """agent.py's entry: the question before this screen key / type call, or "". The desk is read only
    when the answer depends on it (Enter, a line break, Delete or Ctrl+D)."""
    if name not in TOOLS:
        return ""
    place = NOWHERE
    if needs_place(name, args):
        try:
            place = await asyncio.to_thread(read or read_place)
        except Exception:  # noqa: BLE001 — unknown place: the program-only rules still apply (none known)
            place = NOWHERE
    return question_for(name, args, place, language)
