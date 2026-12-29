"""Written from docs/cleanroom/agent-parts.md (clean-room, 24 Dec 2026).

The brain's fixed vocabulary: the names of the engine's in-process MCP servers and their tool
prefixes, a few small limits, the tool-name sets the gate looks at, the notes handed to the model
(inside tool answers or as follow-up turns) and the brain's own user-facing error messages.

Every module-level name here is also reachable as `agent.<name>`.
"""

from __future__ import annotations

import os
import re

from jarvis_voice import app_memory, boards, browser, chrome, documents, images

# ── Server names and the tool-name prefix the CLI gives each server's tools ──


def _prefix(server):
    return f"mcp__{server}__"


MCP_SERVER = "jarvis"            # the app's own tools (bridged through call_app)
MCP_PREFIX = _prefix(MCP_SERVER)
LIFE_SERVER = "life"
LIFE_PREFIX = _prefix(LIFE_SERVER)
PHONE_SERVER = "phone"
PHONE_PREFIX = _prefix(PHONE_SERVER)
SELF_SERVER = "self"
SELF_PREFIX = _prefix(SELF_SERVER)
UNDO_SERVER = "undo"
UNDO_PREFIX = _prefix(UNDO_SERVER)
RESEARCH_SERVER = "research"
RESEARCH_PREFIX = _prefix(RESEARCH_SERVER)
TASKS_SERVER = "tasks"
TASKS_PREFIX = _prefix(TASKS_SERVER)

# Servers owned by other modules: the same values as theirs.
BROWSER_SERVER, BROWSER_PREFIX = browser.SERVER, browser.PREFIX
CHROME_SERVER, CHROME_PREFIX = chrome.SERVER, chrome.PREFIX
BOARDS_SERVER, BOARDS_PREFIX = boards.SERVER, boards.PREFIX
DOCS_SERVER, DOCS_PREFIX = documents.SERVER, documents.PREFIX
IMAGES_SERVER, IMAGES_PREFIX = images.SERVER, images.PREFIX
APP_MEMORY_SERVER, APP_MEMORY_PREFIX = app_memory.SERVER, app_memory.PREFIX

# ── Limits ───────────────────────────────────────────────────────────────────

TYPED_LINE_CHARS = 2000          # tail of the current typed screen line kept for the deny check (SA-03)
# A key press that sends the line: enter / return / kp_enter, alone or as the last part of a combo.
_SUBMIT_KEY = re.compile(r"(?:^|\+)\s*(?:kp_enter|enter|return)\s*$", re.IGNORECASE)
MEMORY_HUSH_CHARS = 80           # spoken before a memory note: after this, the rest of the reply is not said
QUIET_AFTER_STEPS = 2            # work steps since their last line after which message text is held
MAX_MESSAGE_BYTES = 96 * 1024 * 1024  # SDK read limit per message (an inline PDF arrives base64 twice)

# The app's memory tools (their calls are memory work, not real work).
_APP_MEMORY_TOOLS = frozenset({"remember_face", "remember_photo", "follow_up", "remember", "recall", "memory"})
# Built-in file tools that count as memory work when they point into the memory folder.
_MEMORY_FILE_TOOLS = frozenset({"Grep", "Glob", "Edit", "Write", "Read"})
_MEMORY_SAVE_TOOLS = frozenset({"memory", "remember", "follow_up"})
QUICK_APP_TOOLS = frozenset({
    "memory", "recall", "remember", "follow_up", "query_recent_chat", "manage_notes", "manage_tasks",
    "send_notification", "media_control", "clipboard_read", "clipboard_write", "change_look", "switch_character",
})
_JOB_OVER = frozenset({"completed", "failed", "stopped", "killed"})

# The SDK's own error text when the notebook to resume is not on disk.
RESUME_MISSING = "No conversation found with session ID"

# ── "Remember this" in the languages the user speaks ──────────────────────────

_QUESTION_WORDS = r"when|where|what|how|if|who|why|whether"
_ENGLISH_ORDER = (
    r"(?:^|[.!,;:]\s*|\bplease\s+|\bjarvis\W*)"      # where an order can start
    r"remember\b(?!\s+(?:" + _QUESTION_WORDS + r")\b)"
)
REMEMBER_ASK = re.compile(
    "|".join((
        _ENGLISH_ORDER,
        r"\bdo\s*n[o']?t\s+forget\b",                 # don't forget / dont forget
        r"\byaad\s+(?:rakhna|rakho|rakh|rahe|kar\s+lo)\b",
        r"\bmone\s+r[ae]kh",
        r"মনে\s*রাখ", r"মনে\s*রেখ", r"ইয়াদ\s*রাখ",
        r"याद\s*रख", r"याद\s*रहे",
    )),
    re.IGNORECASE,
)

# ── Notes for the model ──────────────────────────────────────────────────────

_NOTE = "[Engine note, not their words: "

SPEAK_FIRST = (
    "NOT RUN YET - nothing has happened so far. Say one short line out loud first, then make this exact "
    "tool call again with the same input, in this same reply. Do not finish the reply before you "
    "have made that call."
)
SPEAK_FIRST_RETRY = (
    _NOTE + "{tool} was given back to you and you never called it again, so it has not been done. "
    "Make the call now with this same input: {args}. Do not say again what you already said; once it "
    "has run, confirm it in one short line.]"
)
REMEMBER_RETRY = (
    _NOTE + "they asked you to remember something and nothing has been saved yet. Save it now, the way "
    "your memory instructions describe. Do not say again what you already said.]"
)
TYPED_RECALL_NOTE = (
    _NOTE + "you wrote recall({query!r}) as plain text, so no tool ran. The engine searched your memory "
    "for you and found: {found}. Answer from that. Never type tool calls out as text.]"
)
CUT_IN = (
    "[They spoke up in the middle of the job, which is paused right where it was. Go by what they say "
    "now: if they changed the request, carry on from where things stand; if it is only a question, "
    "answer it briefly and then resume. Look at the screen again before your next action.]"
)
CUT_IN_GUIDE = (
    "[They spoke during the \"Show me how\" walkthrough. It is still running and the ring stays on the "
    "same step. Answer in a sentence or two (if they cannot find the thing, say where it is), then call "
    "guide_walkthrough with action \"continue\". Use action \"stop\" only if they asked to stop.]"
)
STOPPED_MID = (
    "[The job was stopped at this moment. The action that was running may be half done, for example "
    "part of the text may already be typed.]"
)
UNHEARD_RETRY = (
    "[A short noise cut you off before any of your reply reached them; they said nothing new and are "
    "still waiting. Reply to their last message now.]"
)
JOBS_RUNNING = (
    "[These are still running in the background: {jobs}. If they meant one of them, stop it with "
    "TaskStop; if not, leave it alone.]"
)
QUIET_TOOLS = (
    "NOT RUN. You judged these words were not meant for you, so no tool runs. End the turn and say "
    "nothing."
)
CUE_TOOLS = (
    "NOT RUN. This moment is only for one short spoken line or <quiet:rest>. No tool runs until they "
    "speak to you."
)

# ── Messages the user sees ───────────────────────────────────────────────────

UNREACHABLE_MESSAGE = (
    "Your local model server at {host} isn't answering. Check it's on, or switch the brain in Settings."
)
NO_ANSWER_MESSAGE = (
    "No answer came from the brain within {secs} seconds, so I stopped waiting. Please try again, or "
    "pick another brain in Settings."
)
STALLED_MESSAGE = (
    "The brain stopped answering for {secs} seconds in the middle of this, so I stopped waiting. "
    "Please try again, or pick another brain."
)
EMPTY_REPLY_MESSAGE = (
    "The brain answered with nothing at all, so there is no reply. Please ask again, or pick another "
    "brain in Settings."
)
START_FAILED_MESSAGE = (
    "The brain couldn't start, so there is no answer right now. Please try again, or pick another "
    "brain in Settings."
)
CLI_MISSING_MESSAGE = (
    "The brain isn't set up yet: its program still has to be downloaded. Open Settings, then Brain, "
    "and choose Set up, or pick another brain."
)

# ── Small helpers ────────────────────────────────────────────────────────────


def saved_session(home, session_id):
    """A non-empty notebook `<home>/projects/<folder>/<session_id>.jsonl` exists (any folder: the
    SDK names it after the working directory)."""
    if not home or not session_id:
        return False
    projects = os.path.join(home, "projects")
    try:
        folders = os.listdir(projects)
    except OSError:
        return False
    leaf = f"{session_id}.jsonl"
    for folder in folders:
        try:
            if os.path.getsize(os.path.join(projects, folder, leaf)) > 0:
                return True
        except OSError:
            continue
    return False


_SPACES = re.compile(r"\s+")


def _clip(text, limit=90):
    """One line of at most `limit` characters, cut with an ellipsis."""
    if text is None:
        return ""
    flat = _SPACES.sub(" ", text if isinstance(text, str) else str(text)).strip()
    if len(flat) <= limit:
        return flat
    return flat[: max(limit - 1, 0)].rstrip() + "…"
