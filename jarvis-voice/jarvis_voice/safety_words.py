"""Part of jarvis_voice/safety.py: the words of the safety check: tool groups, limits, the Verdict, and the exact reasons and kinds.

Moved out of safety.py as it stood, with no change to a rule, a pattern, a reason or an order.
Nothing here reads a name that a test replaces on `jarvis_voice.safety` (ENGINE_DIR, _long_path,
_roots, ...): what reads those stays in safety.py, which imports every name of this module, so
`safety.<name>` is what it always was. Use these names through `jarvis_voice.safety`.
"""

from __future__ import annotations

from dataclasses import dataclass

from jarvis_voice import hostos

IS_WINDOWS = hostos.on_windows()
IS_LINUX = hostos.on_linux()
# macOS is not a system Jarvis is built for, but the rules for its system folders and key stores stay
# (they cost nothing elsewhere and are never the weaker answer).
_IS_MAC = hostos.on_mac()

SHELL_TOOLS = frozenset({"PowerShell", "Bash"})
WRITE_TOOLS = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit"})
READ_TOOLS = frozenset({"Read", "Glob", "Grep"})
SCREEN_PREFIX = "mcp__computer__"
SCREEN_TYPE_TOOL = SCREEN_PREFIX + "type"
SCREEN_KEY_TOOL = SCREEN_PREFIX + "key"
SCREEN_TEXT_TOOLS = frozenset({SCREEN_TYPE_TOOL, SCREEN_KEY_TOOL})

LONG_SLEEP_SECS = 5
MANY_FILES = 5
GIT_CONFIG_MAX_BYTES = 1024 * 1024
_ANSI_C_MAX_READINGS = 8
_GIT_WALK_LEVELS = 40
_CONCAT_ROUNDS = 64
_EXPAND_ROUNDS = 4


@dataclass(frozen=True)
class Verdict:
    action: str
    reason: str = ""


ALLOW = Verdict("allow")


def _deny(reason: str) -> Verdict:
    return Verdict("deny", reason)


# ── Reasons (exact text: the app, prompts and tests match these) ──────────────

SECRET_WHY = "that file holds passwords, keys or other secrets"
SECRET_SHELL_WHY = "it reads saved passwords, cookies, keys or other secrets"
if IS_WINDOWS:
    CORE_FOLDER_WHY = (
        "it would delete an entire core folder of this PC "
        "(a drive, Windows, Program Files, the whole user folder or Jarvis itself)"
    )
    PROTECTED_WRITE_WHY = (
        "that place belongs to Windows, an installed program, Jarvis itself, "
        "or runs code at sign-in (Startup folder, PowerShell profile)"
    )
else:
    CORE_FOLDER_WHY = (
        "it would delete or take over an entire core folder of this PC "
        "(the whole disk, a system folder, the whole user folder or Jarvis itself)"
    )
    PROTECTED_WRITE_WHY = (
        "that place belongs to the system, an installed program, Jarvis itself, "
        "or runs code at sign-in (autostart folder, shell profile)"
    )
CLAUDE_CONFIG_WHY = (
    "that is Claude Code's own settings folder (.claude: settings, hooks, skills, scheduled tasks); "
    "changing it could make code or prompts run later without anyone asking"
)
FACE_PRINTS_WHY = "that folder holds their face prints, which stay on this PC and are never read into a conversation"
MEMORY_PICTURE_WHY = (
    "pictures in memory are saved only by Jarvis itself (remember_photo); "
    "look at one with Read, and write its story in the photo's .md note"
)
MEMORY_BACKUP = "it would delete Jarvis's whole memory folder or its backup"
JARVIS_DATA_WHY = "that is Jarvis's own data folder (chats, saved keys, settings); commands never open it"
ENGINE_SELF_WHY = (
    "it reads another program's start-up environment or calls Jarvis's own engine; commands never do that"
)
_RUNS_DOWNLOADED = "it runs code downloaded from the internet, from a network share, or hidden in an encoded command"
GREP_SECRET_WHY = (
    "a search that prints lines with keys, tokens or passwords must say which files to read: "
    "add a glob or type for the files meant (for example *.py), or search for file names only"
)
ANSI_C_COUNT_WHY = (
    "it writes its words in more Bash $'...' strings than Jarvis reads, so a command could be hidden in it; "
    "use fewer of them"
)
TYPED_ANSI_C_WHY = (
    "the typed text writes its words in more Bash $'...' strings than Jarvis reads, "
    "so a command could be hidden in it"
)
HIDDEN_CHARS_WHY = "it hides characters (a null byte or another control character) inside a command or a file path"
SEND_OFF_PC = "Send files or data off this PC (এই পিসি থেকে ফাইল বা ডেটা বাইরে পাঠানো)"
SKILL_VIA_APP = (
    "NOT RUN: skills are saved with the save_skill tool, so Jarvis checks the skill and the user confirms it. "
    "Call save_skill with the name, description and steps instead of writing the file."
)
_ENV_SECRET_READ = "it reads API keys or tokens from the environment"
_TYPED_PREFIX = "the typed text is a command that is never run: "
_WINDOWS_FILE_WHY = "that file belongs to Windows or an installed program"
_LINUX_FILE_WHY = "that file belongs to Linux or an installed program"
_MAC_FILE_WHY = "that file belongs to macOS or an installed program"
_LOCAL_ADDRESS_WHY = "this PC, the local network and private addresses never open in the Jarvis Browser"

KIND_POWER = "Shut down, restart, sign out or sleep this PC"
KIND_RECYCLE = "Empty the Recycle Bin"
KIND_UNINSTALL = "Uninstall an app"
KIND_WSL = "Delete a Linux install (WSL) and its files"
KIND_NETWORK = "Turn off the network or Wi-Fi"
KIND_REGISTRY = "Delete Windows registry settings"
KIND_FOLDER = "Delete a folder and everything in it"
KIND_MIRROR = "Delete files with a mirror copy (robocopy /MIR)"
KIND_GIT_CLEAN = "Delete files Git does not track"
KIND_GIT_RESET = "Throw away uncommitted code changes"
KIND_MANY = "Delete many files"
KIND_EMPTY = "Empty a file"
GIT_DISCARD = "Throw away uncommitted changes to files (Git)"
GIT_FORCE_PUSH = "Overwrite or delete history on the Git server (force push)"
GIT_BRANCH = "Delete a Git branch that may hold work not merged anywhere"
GIT_STASH = "Delete changes saved in the Git stash"
GIT_REBASE = "Rewrite Git history that may already be on the server (rebase)"
