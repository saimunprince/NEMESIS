"""AgentBrain's fixed words: MCP server names and tool prefixes, the lines it hands the model
(SPEAK_FIRST, CUT_IN …) and the user-facing messages. Split out of agent.py; agent.py imports
them back, so `agent.X` still works."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from jarvis_voice import app_memory, boards, browser, chrome, documents, images

MCP_SERVER = "jarvis"


MCP_PREFIX = f"mcp__{MCP_SERVER}__"


# Naam khud chunne wale kirdar (life.py, Soulmate) ka apna tool: chuna hua naam mehfooz karna.
LIFE_SERVER = "life"


LIFE_PREFIX = f"mcp__{LIFE_SERVER}__"


# "Hear from Jarvis": a notification to the user's phone. The app (phone-push.js) sends it.
PHONE_SERVER = "phone"


PHONE_PREFIX = f"mcp__{PHONE_SERVER}__"


# W7: `what_can_you_do` — the brain's own view of what this session can do (capabilities.py).
SELF_SERVER = "self"


SELF_PREFIX = f"mcp__{SELF_SERVER}__"


# Undo for the brain's file changes (undo.py, roadmap W5).
UNDO_SERVER = "undo"


UNDO_PREFIX = f"mcp__{UNDO_SERVER}__"


# Deep research with verified citations (research.py, W3).
RESEARCH_SERVER = "research"


RESEARCH_PREFIX = f"mcp__{RESEARCH_SERVER}__"


# Controlled browser in the app (browser.py / electron/services/web-agent.js).
BROWSER_SERVER = browser.SERVER


BROWSER_PREFIX = browser.PREFIX


# SA-03: how much of the current typed line is kept for the check, and the keys that end a line.
TYPED_LINE_CHARS = 2000


_SUBMIT_KEY = re.compile(r"(?:^|\+)(?:enter|return|kp_enter)$", re.I)


# Tabs of the user's own signed-in Chrome they handed over (chrome.py / electron/services/chrome-control.js).
CHROME_SERVER = chrome.SERVER


CHROME_PREFIX = chrome.PREFIX


# Boards on USB the user set up (boards.py / the app's serial service, docs/ARDUINO_SENSORS_PLAN.md A3).
BOARDS_SERVER = boards.SERVER


BOARDS_PREFIX = boards.PREFIX


# Word / Excel / PowerPoint files in Documents\Jarvis (documents.py, B5).
DOCS_SERVER = documents.SERVER


DOCS_PREFIX = documents.PREFIX


# Pictures on the user's own Gemini key, saved in Documents\Jarvis\Images (images.py, B6).
IMAGES_SERVER = images.SERVER


IMAGES_PREFIX = images.PREFIX


# The app's memory for the Classic work desk (app_memory.py): memory_remember / recall / forget.
APP_MEMORY_SERVER = app_memory.SERVER


APP_MEMORY_PREFIX = app_memory.PREFIX


# Background tasks (tasks/tools.py): start_task, task_status, stop_task, steer_task.
TASKS_SERVER = "tasks"


TASKS_PREFIX = f"mcp__{TASKS_SERVER}__"


# Itna bol kar (poora jawab) yaadash mein note likha → us ke baad ka text nahi bola jata
# (`_hush_after`). Chhoti line ("Noted, Sir…", ~40 huroof) ke baad asal jawab bola jata hai.
MEMORY_HUSH_CHARS = 80


# Lamba kaam chup-chaap (4 Nov 2026): kai qadam wale kaam mein Jarvis har qadam
# par bolti thi ("ye kar rahi hoon… ye nahi ho pa raha…") — har likha lafz awaaz banta
# hai. Ab: shuru ki ek line (SPEAK_FIRST), phir user ke aakhri paigham ke baad itne kaam
# ke qadam ho jayen to har paigham ka text roka jata hai. Us ke baad tool aaye = beech ki
# commentary (bola nahi jata, sirf chat mein "soch" ki tarah); paigham bina tool ke khatam =
# nateeja ya sawal (bola jata hai). User beech mein bole to ginti phir zero — jawab foran.
QUIET_AFTER_STEPS = 2


# App ke purane yaadash tools (nayi yaadash band ho to): ye baat ka hissa hain, kaam ke qadam nahi.
# Tasveer / chehre wali yaadash (remember_photo, remember_face) bhi baat ka hissa hai.
_APP_MEMORY_TOOLS = frozenset({"memory", "recall", "remember", "follow_up", "remember_photo", "remember_face"})


# File tools jo yaadash ke folder par chalein to yaadash ka kaam hain (SDK ki auto memory).
_MEMORY_FILE_TOOLS = frozenset({"Read", "Write", "Edit", "Glob", "Grep"})


# SDK ek paigham (CLI ki ek JSON line) itne bytes tak hi parhta hai; zyada par
# poora dimagh toot jata hai (CLIJSONDecodeError). SDK ka default 1 MB hai —
# Read se PDF/tasveer ka natija base64 mein us line mein DO dafa aata hai (model
# ka tool_result + `tool_use_result`), is liye ~0.4 MB ki PDF hi had paar kar
# deti thi (31 Oct 2026: 556 KB PDF → har dafa "Jarvis Voice could not start").
# Claude Code ka Read khud PDF 20 MB tak inline bhejta hai: 20 MB → base64 ~27 MB,
# do dafa ~54 MB. Ye had sirf chhat hai — memory utni hi lagti hai jitna paigham.
MAX_MESSAGE_BYTES = 96 * 1024 * 1024


# Plain words for the user (chat line + the error card's detail).
UNREACHABLE_MESSAGE = "Your local model server at {host} isn't answering. Check it's on, or switch the brain in Settings."


NO_ANSWER_MESSAGE = "The brain gave no answer in {secs} seconds, so I stopped waiting. Try again, or switch the brain in Settings."

# The brain went quiet in the middle of a turn (agent.STALL_SECS): `brain_no_answer` too.
STALLED_MESSAGE = "The brain stopped answering for {secs} seconds, so I stopped waiting. Try again, or switch the brain in Settings."


# No brain process could be started (every fallback rung failed to start): `brain_start_failed`.
START_FAILED_MESSAGE = "The brain couldn't start, so I can't answer right now. Try again, or switch the brain in Settings."

# The same, when the Claude Code program is not installed: the installer does not carry it
# (licence), Settings > Brain downloads it from Anthropic's npm package after the user agrees.
CLI_MISSING_MESSAGE = "The brain isn't set up yet: its program still needs to be downloaded. Open Settings, Brain, and choose Set up, or switch the brain."


# "Pehle bolo, phir karo" — pehra, sirf hidayat nahi.
#
# Naapa hua (13 Oct 2026, Haiku 5.5, 8 hukm ek hi baat-cheet mein): prompt ki
# hidayat par model pehle do hukmon par tool se pehle bola, phir paanch dafa
# chup-chaap tool chalata raha — user ne 4+ second khamoshi suni. Har jumle ke
# saath yaad-dihani bhejne se bhi farq nahi para (2/8).
#
# Is liye ye code mein pakka hai: user ke jumle ke baad model ne abhi kuch bola
# na ho aur wo seedha tool bulaye, to wo call EK dafa lauta di jati hai is
# jawab ke saath. Model line bolta hai aur wohi call dobara karta hai. Qeemat:
# us ek dafa ~1 second; faida: user ko kabhi lambi khamoshi nahi milti, aur
# model usi baat-cheet mein ye aadat pakar leta hai.
#
# 3 Dec 2026 (new UI testing): weaker brains (gemini-3.1-flash-lite, Ollama
# hunter-fast) read the hand-back as "done", answered in words ("Noted!") and
# never called the tool again — "Remember that my favourite colour is teal"
# silently saved nothing. Three fixes:
#   1. Quick tools (QUICK_APP_TOOLS, memory-folder files, reminders) run at once:
#      the reply follows in about a second, so there is no long silence to cover.
#   2. The hand-back says plainly that nothing happened yet and that the SAME call
#      must come in the SAME reply, right after the spoken line.
#   3. If the turn still ends without that call, the engine asks once more
#      (SPEAK_FIRST_RETRY) — by then the line was spoken, so the call runs.
SPEAK_FIRST = (
    "NOT RUN YET — nothing has happened, the request is not done. They are listening and have heard nothing "
    "since they spoke: say one short line out loud about what you are doing, then, in this same reply, call "
    "this tool again with exactly the same input. Do not end your reply before that call."
)


# The turn ended with a speak-first hand-back never retried: one engine nudge (never more).
SPEAK_FIRST_RETRY = (
    "[Engine note, not their words: your {tool} call was handed back (NOT RUN YET) and you did not call it again, "
    "so it has not happened. Call it now with the same input as before: {args}. Do not repeat what you already said; "
    "after it runs, confirm in one short line.]"
)


# Live check (3 Dec 2026, gemini-3.1-flash-lite): with the hand-back gone the brain
# still answered "জি স্যার, মনে রাখলাম" and called nothing — a save it never made.
# When their line plainly asks to remember something and no memory save ran in the
# whole reply, the engine asks once (same single nudge per turn as above).
REMEMBER_ASK = re.compile(
    # English only as an order ("Remember that…", "Jarvis, remember…", "please remember…"), never a question.
    r"(?:^|[.!,;:]\s*|\bplease\s+|\bjarvis\W*\s*)remember\b(?!\s+(?:when|where|what|how|if|who|why|whether)\b)|"
    r"\bdon'?t forget\b|\byaad (rakh|rakho|rakhna|rahe|kar lo)|"
    r"\bmone (rakh|rekh)|মনে (রাখ|রেখ)|ইয়াদ রাখ|याद (रख|रहे)",
    re.I,
)


# Lean: the model typed `[recall](query="…")` as text and said nothing else (probe 8 Dec). The
# engine looked it up; the result goes back once so the answer is from memory, not a guess.
TYPED_RECALL_NOTE = (
    "[Engine note, not their words: you wrote recall({query!r}) as text, so nothing ran. The engine looked it up for you:\n"
    "{found}\nAnswer their question now from this. Do not write tool calls as text.]"
)


REMEMBER_RETRY = (
    "[Engine note, not their words: they asked you to remember something, but nothing was saved — no memory tool ran. "
    "Save it now, the way your memory instructions say. Do not repeat what you already said.]"
)


# App tools that write to memory (a recall / lookup is not a save).
_MEMORY_SAVE_TOOLS = frozenset({"memory", "remember", "follow_up"})


# App tools that finish in about a second and change nothing outside Jarvis's own
# notes: they run without the spoken line first (speak-first is for longer work).
QUICK_APP_TOOLS = frozenset({
    "memory", "recall", "remember", "follow_up", "query_recent_chat",
    "manage_notes", "manage_tasks", "send_notification", "media_control",
    "clipboard_read", "clipboard_write",
    # Recolouring the interface (change_look): done in a moment, and they see it happen.
    "change_look",
    # Another saved character: done in a moment, and the new one greets them right after.
    "switch_character",
})


# Screen ke kaam ke beech user bol para (agent_service.py `_on_context`): kaam wahin
# roka gaya aur us ka jumla naye jawab ke taur par diya gaya. Ye line dimagh ko
# batati hai ke wo kahan khara hai.
#
# Pehle ye jumla SDK ki "qatar" se jata tha (chalte jawab ke agle tool par).
# Naapa (13 Oct 2026, Haiku 5.5, screen ka kaam): user ne pehli tasveer par kaha
# "nahi, naam ye rakho" — dimagh ne purana naam hi likha aur Apply bhi daba diya
# ("as you first asked"), aur naye jumle ka zikr sirf aakhir mein kiya. Wajah do:
# qatar wala jumla "pehle chalta kaam poora karo" ke saath pohnchta hai, aur ek
# jawab ke saare kaam (click, type, Apply) us se pehle chal chuke hote hain.
CUT_IN = (
    "[They said this while you were in the middle of the job, so the job is paused right where it was. Follow what they say now: "
    "if they changed what they want, carry on from where things stand with the new instruction; if they only asked something, "
    "answer in a sentence and pick the job back up. Look at the screen again before your next action.]"
)

# Roamies plan R4: the same cut-in while a "Show me how" walkthrough watches a step. The walkthrough
# is NOT over (only "stop", Esc or the emergency stop end it): its ring stays on the current step.
CUT_IN_GUIDE = (
    "[They said this while you were waiting for them to do a step of the walkthrough. The walkthrough is still on and "
    "the ring stays on the same step. Answer them in a sentence or two (if they cannot find it, describe where it is), then "
    "call guide_walkthrough with action \"continue\" to keep watching. Only if they asked to stop, call action \"stop\".]"
)


# "Ruk jao" ne screen ka kaam roka. Naapa: 1040 harf ki tehreer 72 par ruki, aur
# dimagh ne kaha "kuch nahi likha gaya" — use roke gaye kaam ka natija milta hi
# nahi. Ye line use sach batane deti hai.
STOPPED_MID = "[The job stopped at that moment. The action that was running may be partly done — for example, some of the text may already be typed.]"


# Shor (khansi, kursi, "hmm") ne Jarvis ka jawab beech mein kaata aur us mein koi
# lafz nahi tha (agent_service.py `_answer_unheard`): user ki baat ka jawab us
# tak pohncha hi nahi. Naya jumla nahi — dimagh ke paas wo baat pehle se hai.
# Asal log (21 Oct 2026): "Hello" ke baad dimagh soch raha tha, shor aaya, jawab
# kata — aur Jarvis tab tak chup raha jab tak user ne dobara nahi poochha.
UNHEARD_RETRY = "[A short noise cut in before your reply reached them — no new words. They are still waiting: reply to their last message now.]"


# Peeche chalta command khatam (SDK ke `TERMINAL_TASK_STATUSES`).
_JOB_OVER = frozenset({"completed", "failed", "stopped", "killed"})


# "Ruk jao" aaya aur peeche kaam chal rahe hain: faisla dimagh ka ke user ka
# matlab wo bhi hain ya sirf saamne wala kaam.
JOBS_RUNNING = "[Still running in the background: {jobs}. If they mean one of these, stop it with TaskStop; otherwise leave it running.]"


# Notebook (SDK ka session) ki file disk par na mile to SDK yehi kehta hai —
# process band hota hai (naapa, 14 Oct 2026, CLI 2.1.294). Is liye resume se
# pehle file dekhi jati hai (`saved_session`), aur phir bhi aaye to nayi notebook.
RESUME_MISSING = "No conversation found with session ID"


def saved_session(home: str, session_id: str) -> bool:
    """Is chat ki notebook disk par hai? (`CLAUDE_CONFIG_DIR/projects/<folder>/<id>.jsonl`)

    Folder ka naam SDK kaam ke folder (cwd) se banata hai; har folder dekh liya
    jata hai, taake us ke naam ke qaide par hum na tikein. Khali file = nahi.
    """
    if not home or not session_id:
        return False
    projects = Path(home) / "projects"
    try:
        return any(path.is_file() and path.stat().st_size > 0 for path in projects.glob(f"*/{session_id}.jsonl"))
    except OSError:
        return False


# Baat-cheet ka ehsaas (floor.py): dimagh ne tay kiya ke suni hui baat us se nahi
# thi (`<quiet:aside>`). Us jawab mein koi tool nahi chalta — kamre mein kisi ka
# "ye files delete kar do yaar" Jarvis ka hukm nahi. Kaam ke beech aisi baat aaye
# to kaam jari rehta hai (`mid_job`); ye pehra sirf naye, khali turn par hai.
QUIET_TOOLS = "NOT RUN: you decided these words were not meant for you, so nothing runs. End your turn now without saying anything."


# Khamoshi ka moqa (floor.py `due`): sirf bolne ya chup rehne ka faisla, kaam nahi.
CUE_TOOLS = "NOT RUN: this moment is only for a short spoken line or <quiet:rest>. Nothing runs until they speak to you."


def _clip(text: Any, limit: int = 90) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"
