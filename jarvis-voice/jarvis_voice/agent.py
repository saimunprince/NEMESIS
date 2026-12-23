"""Jarvis ka kaam karne wala dimagh — Claude Agent SDK (official Claude Code harness) par.

Dono voice assistants isi ek engine par chalte hain (5 Nov 2026):

    New      Pipecat ki awaaz wali pipeline ka dimagh (agent_service.py): jo awaaz
             baat kar rahi hai wohi PowerShell chala rahi hai.
    Classic  page ka likha hua kaam (workDesk.ts -> POST /work/task) isi dimagh
             ko jata hai (work.py) — text mein, `voice=False`.

Dimagh Claude Code wala hi engine hai (Anthropic ki `claude-agent-sdk`, andar
bundled Claude Code CLI): wohi loop jo sochta hai, tool chalata hai, natija
dekhta hai, aur phir aage barhta hai. Hum loop, tools, context / compaction,
sessions ya permissions ka koi apna badal nahi banate — sirf SDK ke official
raaste (options, hooks, can_use_tool, in-process MCP tools, stream events) se
jorte hain.

    user ka jumla ──> AgentBrain.say() ──> Claude (SDK ka apna process)
                                             │  lafz ba lafz jawab ──> awaaz
                                             │  tool call ──> pehra (safety.py) ──> chalta hai
                                             └─ natija ──> agla qadam … ──> "ho gaya"

AgentBrain (SDK ke saath baat, Pipecat se azaad — akele test hota hai) is file mein hai: start / say /
stop, the safety review (_review), brain fallback, the no-output watchdog and lean turns. Its other
parts are mixins in their own files (19 Dec 2026, split from one 4,000-line file):

    agent_app_tools.py   in-process tools (name, phone, undo, remember / recall / forget, research)
    agent_gate.py        the gate around every tool call (hooks, can_use_tool, memory rules, taint)
    agent_stream.py      reading the SDK's messages and stream events
    agent_typed.py       typed memory lines handled without the model
    agent_voice.py       speaking a reply, the echo filter, claims, the floor
    agent_runs.py        the per-turn run record

and its module-level pieces: agent_words.py (server names, lines for the model, messages),
agent_compact.py, agent_config.py (AgentConfig, each brain's environment), agent_labels.py and
agent_sdk.py (the SDK, imported after the environment is cleaned). All of them are imported back
here, so `agent.X` still works. ClaudeAgentLLMService (the Pipecat side) is in agent_service.py.

Teen baatein jo naap kar tay huin (12 Oct 2026, Haiku 5.5):

  - Pehla lafz ~0.9 s mein aata hai, aur tool se PEHLE model khud ek line bolta
    hai ("Checking the clock now") — wo line tool ke chalne ke dauran sunai deti hai.
  - Kaam ke dauran user kuch poochhe to wo jumla SDK ko usi waqt de diya jata
    hai; model usay agle qadam par dekhta hai, jawab deta hai, aur kaam jari
    rakhta hai. Is ke liye kaam rokna nahi parta.
  - Sirf baat (koi tool nahi) ke beech user bol pare to jawab wahin kaat diya
    jata hai (`interrupt`) — warna purana jawab poora likha jata aur naya der se aata.

Tools teen tarah ke hain:

    SDK ke apne      PowerShell, Read, Write, Edit, Glob, Grep — isi process mein chalte hain
    Jarvis ke apne   recall / remember / web_search … — app ke andar chalte hain
                     (wohi code jo asal voice assistant ka hai); yahan se sirf
                     hukm jata hai (bridge.py) aur natija wapas aata hai
    Screen ke haath  screenshot, left_click, type, key … — yahin chalte hain
                     (screen.py): dimagh khud screen dekhta aur mouse / keyboard
                     chalata hai. User ne Settings mein band kiye hon to nahi milte.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
import threading
import time
import uuid
from collections.abc import Awaitable, Callable
from pathlib import Path
from dataclasses import dataclass, field
from typing import Any

from loguru import logger

from jarvis_voice import app_memory, approval, bg_gate, brain_ladder, browser, documents, echo_guard, honesty, lean, pseudo_calls, research, safety, schedules, skill_perms, taint, undo, usage
from jarvis_voice import hostos, logcid
from jarvis_voice import clock_note, promises, script_guard, unheard
from jarvis_voice import lessons
from jarvis_voice import procedures
from jarvis_voice import attached  # plan I11: files from the chat box that Read cannot open
from jarvis_voice import images
from jarvis_voice import connectors
from jarvis_voice import hold_line
from jarvis_voice import boards
from jarvis_voice import chrome
from jarvis_voice import key_gate
from jarvis_voice import verify_done
from jarvis_voice import notes
from jarvis_voice import self_state
from jarvis_voice.audit import audit
from jarvis_voice.config import is_opening_cue
from jarvis_voice.floor import SpeakTagScrubber, open_reply, settle_reply
from jarvis_voice.screen import PREFIX as SCREEN_PREFIX
from jarvis_voice.screen import SERVER as SCREEN_SERVER
from jarvis_voice.screen import ScreenTools, label_for

# The SDK is imported through agent_sdk.py, which first clears the user's own Claude Code settings
# from the environment (see there).
from jarvis_voice.agent_sdk import (  # noqa: E402
    AssistantMessage,
    ClaudeAgentOptions,
    ClaudeSDKClient,
    HookMatcher,
    PermissionResultAllow,
    PermissionResultDeny,
    ResultMessage,
    StreamEvent,
    SystemMessage,
    TaskNotificationMessage,
    TaskStartedMessage,
    TaskUpdatedMessage,
    ToolResultBlock,
    UserMessage,
    create_sdk_mcp_server,
    tool,
)

from jarvis_voice import host  # noqa: E402

from jarvis_voice.agent_words import (  # noqa: E402,F401  (moved; still reachable as agent.<name>)
    APP_MEMORY_PREFIX,
    APP_MEMORY_SERVER,
    BOARDS_PREFIX,
    BOARDS_SERVER,
    BROWSER_PREFIX,
    BROWSER_SERVER,
    CHROME_PREFIX,
    CHROME_SERVER,
    CUE_TOOLS,
    CUT_IN,
    CUT_IN_GUIDE,
    DOCS_PREFIX,
    DOCS_SERVER,
    IMAGES_PREFIX,
    IMAGES_SERVER,
    JOBS_RUNNING,
    LIFE_PREFIX,
    LIFE_SERVER,
    MAX_MESSAGE_BYTES,
    MCP_PREFIX,
    MCP_SERVER,
    MEMORY_HUSH_CHARS,
    NO_ANSWER_MESSAGE,
    PHONE_PREFIX,
    PHONE_SERVER,
    QUICK_APP_TOOLS,
    QUIET_AFTER_STEPS,
    QUIET_TOOLS,
    REMEMBER_ASK,
    REMEMBER_RETRY,
    RESEARCH_PREFIX,
    RESEARCH_SERVER,
    RESUME_MISSING,
    SELF_PREFIX,
    SELF_SERVER,
    SPEAK_FIRST,
    SPEAK_FIRST_RETRY,
    STALLED_MESSAGE,
    CLI_MISSING_MESSAGE,
    START_FAILED_MESSAGE,
    STOPPED_MID,
    TASKS_PREFIX,
    TASKS_SERVER,
    TYPED_LINE_CHARS,
    TYPED_RECALL_NOTE,
    UNDO_PREFIX,
    UNDO_SERVER,
    UNHEARD_RETRY,
    UNREACHABLE_MESSAGE,
    _APP_MEMORY_TOOLS,
    _JOB_OVER,
    _MEMORY_FILE_TOOLS,
    _MEMORY_SAVE_TOOLS,
    _SUBMIT_KEY,
    _clip,
    saved_session,
)
from jarvis_voice.agent_compact import (  # noqa: E402,F401  (moved; still reachable as agent.<name>)
    COMPACT_INSTRUCTIONS,
    COMPACT_LINES,
    COMPACT_POINT_WAIT_SECS,
    COMPACT_RESERVE_TOKENS,
    COMPACT_SUMMARY_START,
    NOTEBOOK_TAIL_BYTES,
    _BANGLA_WORDS,
    _BENGALI,
    _COMPACT_MARK,
    compact_line,
    compact_point,
    context_tokens,
    notebook_context,
    notebook_last_words,
    notebook_summarized,
    speaks_bangla,
    summary_ok,
)
from jarvis_voice.agent_config import (  # noqa: E402,F401  (moved; still reachable as agent.<name>)
    AgentConfig,
    AppCall,
    AppTool,
    Listener,
    OPENROUTER_ANTHROPIC_URL,
    SKILL_SETTINGS,
    SKILL_TOOL,
    _SHELL_ENV,
    base_env,
    cloud_env,
    gemini_env,
    in_memory_dir,
    key_env,
    memory_options,
    ollama_base,
    ollama_env,
    openrouter_env,
    prompt_surface,
    skill_label,
    skill_options,
)
from jarvis_voice.agent_labels import (  # noqa: E402,F401  (moved; still reachable as agent.<name>)
    RUN_MAX_TOOLS,
    TOOL_ARG_CHARS,
    TOOL_OUTPUT_CHARS,
    UNTRUSTED_APP_TOOLS,
    _ARG_DEPTH,
    _ARG_ITEMS,
    _ASKED_OK,
    _BUILTIN_LABELS,
    _ERROR_HINTS,
    _FILE_VERBS,
    _GUARD_HOOK,
    _GUARD_TAGS,
    _LABELS,
    _MCP_NAME,
    _RUN_KIND,
    _RUN_TOOL,
    _Run,
    describe_tool,
    guard_kind,
    run_kind,
    run_tool_name,
    tool_args,
    tool_output,
    wrap_untrusted,
)
from jarvis_voice.agent_app_tools import AppToolsMixin  # noqa: E402
from jarvis_voice.agent_gate import ToolGateMixin  # noqa: E402
from jarvis_voice.agent_stream import StreamMixin  # noqa: E402
from jarvis_voice.agent_typed import TypedMemoryMixin  # noqa: E402
from jarvis_voice.agent_voice import VoiceMixin  # noqa: E402
from jarvis_voice.agent_runs import RunsMixin  # noqa: E402
from jarvis_voice.agent_effort import EffortMixin  # noqa: E402

# These timings stay in this file: tests shorten them with mock.patch.object(agent, ...), and only
# code in this file reads them.

# Compact ke dauran "roko" (Stop button, "ruk jao", ya user ka bol parna) compact ko
# nahi kaat-ta. Naapa (18 Nov 2026, CLI 2.1.318): compact ke beech `interrupt()` =
# `compact_result: failed, compact_error: aborted` — summary zaya, aur agla paigham
# phir shuru se compact karta hai; awaaz mein user baar baar "hello?" bole to chat
# hamesha 100% par atki rehti. Compact ke dauran user ki baat CLI khud qatar mein
# rakhta hai aur compact ke baad us ka jawab deta hai (naapa). Stop compact poora
# hone par lagta hai. Compact itni der se zyada chale to Stop foran (atka hua
# compact user ko qaid na rakhe).
COMPACT_HOLD_MAX_SECS = 300.0

# Interrupt ke baad us turn ke baqi paigham nazar-andaz hote hain jab tak us ka
# "khatam" na aaye. Wo kisi wajah se na aaye to itni der baad pehra khud hat
# jata hai — warna agla jawab bhi nigal liya jata.
DROP_FAILSAFE_SECS = 12.0
# "Roko" ka hukm CLI tak: itni der mein jawab na aaye to intezar chhor do.
INTERRUPT_WAIT_SECS = 5.0

# A turn whose brain sends nothing at all (no stream event, no reply, no tool) is given up after
# this long — nothing may say "Thinking…" forever (7 Dec 2026: an Ollama host that was off made
# the CLI wait and retry for minutes, silently). A big local model's cold load stays well under it.
NO_OUTPUT_SECS = 90.0
# After giving up: how long the CLI gets to stop (interrupt) before its process is replaced.
GIVE_UP_WAIT_SECS = 8.0
# F9 (`_reread_once`): with the line asked again after the Ollama server could not read the reply.
REREAD_NOTE = (
    "(Engine note: the model server could not read your last reply, so nothing of it reached them. Answer this "
    "again. Call tools only through the tool interface, never by writing tool-call markup or XML as text.)"
)
# Plan R19: the user's own notes folder (notes.py).
NOTES_SERVER = notes.SERVER
# Moqa (Floor / Awareness) aaya aur dimagh abhi uth raha hai: itni der intezar.
CUE_READY_WAIT_SECS = 15.0
# Nothing said this long after the user's line (a thinking model still thinking): one short hold
# line ("One moment.", hold_line.py). Not again within HOLD_LINE_GAP_SECS, so a slow brain does
# not open every answer the same way.
HOLD_LINE_SECS = 4.0
HOLD_LINE_GAP_SECS = 25.0
# A turn that sits silent (21 Dec 2026, live: hold line at 12:58:04, the brain's first tool call at
# 12:59:31, then nothing at all). Voice: after PROGRESS_SECS with nothing said and no tool running,
# one short progress line ("Still working on it."), at most PROGRESS_MAX per turn, PROGRESS_SECS
# apart. Any mode: after STALL_SECS with no sign of life from the brain (no message, no tool running,
# no question on screen), the turn is given up with a plain "it took too long" — never silence.
# The no-output watchdog (NO_OUTPUT_SECS) still covers a brain that never showed any output.
PROGRESS_SECS = 20.0
PROGRESS_MAX = 2
STALL_SECS = 120.0
TURN_TICK_SECS = 1.0


class AgentBrain(AppToolsMixin, ToolGateMixin, StreamMixin, TypedMemoryMixin, VoiceMixin, RunsMixin, EffortMixin):
    """Ek baat-cheet ka dimagh. `start()` → `say()` jitni dafa chaho → `stop()`."""

    # Inert class defaults (a brain built without __init__ in tests); __init__ sets the real ones.
    _nothing_heard = unheard.UnheardGuard(enabled=False)
    _scripts = script_guard.ScriptGuard(enabled=False)
    _promise_nudge = False
    _tool_tried = False
    _proc_log: procedures.TurnLog | None = None
    _engine_spoke = False
    _last_said = 0.0
    _last_sign = 0.0
    _deciding = 0
    _turn_watch = None

    def __init__(self, config: AgentConfig, *, listener: Listener, call_app: AppCall | None = None, screen: ScreenTools | None = None) -> None:
        self._config = config
        self._listener = listener
        self._call_app = call_app
        # Screen ke haath (screen.py). None = is baat-cheet mein nahi (user ne band kiye, ya Windows nahi).
        self._screen = screen
        if screen is not None:
            screen.bind(self)
        # Undo for file changes (undo.py): only when the brain can change files at all.
        changes_files = any(name in safety.WRITE_TOOLS or name in safety.SHELL_TOOLS for name in config.builtin_tools)
        # Lean mode: file tools reach only the memory folder, and the undo tools would not fit.
        changes_files = changes_files and config.lean is None
        self._undo: undo.UndoStore | None = undo.UndoStore(undo.default_root(), config.memory_dir) if changes_files else None
        self._client: ClaudeSDKClient | None = None
        self._reader: asyncio.Task[None] | None = None
        self._ready = asyncio.Event()
        self._closed = False
        self._started_at = 0.0
        # Notebook: koi jawab poora hua (ab resume ki nakaami ka sawal nahi), aur aakhri paigham.
        self._settled = False
        self._last_query = ""

        # Turn ka haal.
        self._working = False      # model kuch kar raha hai (jawab likh raha hai ya tool chala raha hai)
        self._used_tools = False   # is turn mein koi tool chala (yani "kaam", sirf baat nahi)
        self._reply_open = False   # awaaz ke liye ek jawab khula hai
        self._cut = False          # user ne is paigham ko kaat diya: us ka baqi text nahi bola jayega
        self._user_speaking = False
        self._unheard = False      # model ne kuch likha jo user ne suna nahi
        self._drop_until = 0.0     # interrupt ke baad: is waqt tak (ya "khatam" tak) sab nazar-andaz
        self._error_told = False   # is turn ki ghalti bata di gayi (ek hi dafa batani hai)
        # "Pehle bolo, phir karo" (SPEAK_FIRST).
        self._spoke = False        # user ke aakhri jumle ke baad model ne kuch bola
        self._message_seq = 0      # model ke paighamon ki ginti
        self._nudged_seq = -1      # jis paigham ke tools "pehle bolo" keh kar lautaye gaye
        # Calls handed back with SPEAK_FIRST and not called again yet: (name, args).
        self._handed_back: list[tuple[str, dict[str, Any]]] = []
        self._speak_retried = False  # this user turn already got its one engine retry note
        self._reread = False         # F9: this line was already asked again after Ollama could not read the reply
        self._turn_line = ""       # the user's own words for this turn (REMEMBER_ASK)
        self._memory_saved = False   # a memory save ran in this turn
        self._typed_recall: tuple[str, str] | None = None  # lean: a recall typed as text, looked up (query, result)
        self._lean_claimed = False   # lean: the reply said it saved (lean.SAVE_CLAIM) — _save_from_line
        self._lean_forget_ran = False  # lean: a forget (tool or typed) ran this turn — _forget_from_line
        self._tools: dict[str, str] = {}
        self._tool_started: dict[str, float] = {}   # tool id -> kab chala (app ki chat mein waqt)
        # Chalte paigham ke tools, tarteeb se (screen.py: "ye is jawab ka aakhri kaam hai?").
        self._message_tools: list[tuple[str, str]] = []
        self._message_done = False
        self._current_tool: str | None = None
        self._last_tool = ""       # is jawab mein aakhri chala hua tool (naam)
        # Peeche chalte command (SDK ka `run_in_background`).
        self._background_calls: set[str] = set()   # wo tool calls jo peeche gaye
        self._jobs: dict[str, str] = {}            # task id -> ek line ka bayan
        self._notice_due = False   # ek kaam khatam hua: session ab KHUD ek jawab shuru karega
        # User ka jumla dimagh ko bheja ja chuka, us ka jawab abhi shuru nahi hua. Ye na
        # ho aur turn phir bhi shuru ho = session ne khud shuru kiya (reminder — schedules.py).
        self._user_pending = False
        # Baat-cheet ki lambai (app ka ring): Claude ki apni token ginti, har model call ke saath.
        self._ctx_call = 0         # chalte paigham ka input (prompt + pichli baat)
        self._ctx_used = 0         # aakhri call ka poora context (input + jawab); 0 = pata nahi
        self._compacting = False   # CLI is waqt purani baat ki summary bana raha hai
        self._summarized = False   # is chat mein kabhi compact hua (ring phir hamesha dikhta hai)
        self._compact_since = 0.0  # compact kab shuru hua (time.monotonic) — COMPACT_HOLD_MAX_SECS
        self._stop_after_compact = False  # compact ke dauran "roko" aaya: compact poora hone par roko
        self._compact_failed = False  # is turn mein compact nakaam (CLI ki apni koshishon ke baad)
        self._spoken_tail = ""     # Jarvis ke aakhri bole hue lafz — compact ki line isi zubaan mein
        # CLI ki apni had (shuru mein poochhi jati hai); tab tak naapa hua andaza.
        self._ctx_window, self._ctx_limit = compact_point(config.model)
        self._point_task: asyncio.Task[None] | None = None
        # Baat-cheet ka ehsaas (floor.py) — "ye baat mujh se hai?" Har paigham ka
        # shuru parh kar: `<quiet…` = kuch nahi bola jata.
        self._gate = "open"        # "pending" (shuru dekh rahe hain) | "open" (bolo) | "quiet" (sab nigal lo)
        self._gate_buf = ""
        # Jawab ke beech / aakhir mein bhatka `<for-me>` / `</for-me>` — na chat mein, na awaaz mein.
        self._tags = SpeakTagScrubber()
        # Tool calls a model wrote as text (`<default_api:Read .../>`, `print(...)`) never reach chat or voice.
        self._pseudo = pseudo_calls.PseudoCalls()
        # Lean mode: `remember(fact="…")` typed as text is taken out and saved by the engine (lean.TypedRemember).
        self._typed = lean.TypedRemember(forget=True)
        # Lean mode: setup text a small model reads back into its reply is cut (echo_guard.py).
        self._echo: echo_guard.EchoGuard | None = None
        self._echo_cache: tuple[Any, echo_guard.EchoIndex] | None = None  # (lean plan, its index)
        # Claims of done work no tool did ("I've noted it in MEMORY.md") are held back (honesty.py).
        self._claims = honesty.ClaimGuard()
        self._claim_tools: dict[str, frozenset[str]] = {}  # tool id -> kinds its success makes true
        # Verified completion (verify_done.py): tool id -> (name, args, kinds), and the check once made.
        self._claim_calls: dict[str, tuple[str, dict[str, Any], frozenset[str]]] = {}
        self._checks: dict[str, verify_done.Check] = {}
        # Plan I6: every tool call that passed the gate this turn, and how it came back (agent_gate.py
        # `_note_call` / `_settle_call`); a workflow step counts as done only with one. Cleared at turn end.
        self._receipts: dict[str, dict[str, Any]] = {}
        # A line with no clear speech (noise, ".", a language they do not speak) never becomes an
        # action (unheard.py); "let me check" with no tool behind it gets one nudge (promises.py).
        guards = config.guards
        self._nothing_heard = unheard.UnheardGuard(
            enabled=getattr(guards, "unheard", True),
            languages=getattr(guards, "languages", ("bn-BD", "en-US")),
            window_secs=getattr(guards, "unheard_window_secs", unheard.WINDOW_SECS),
        )
        self._promise_nudge = bool(getattr(guards, "promise_nudge", True))
        # A reply slipping into a script nobody here speaks: those letters are left out (script_guard.py).
        self._scripts = script_guard.ScriptGuard(
            getattr(guards, "languages", ("bn-BD", "en-US")), enabled=bool(getattr(guards, "script_filter", True)),
        )
        # Lessons from failed tool steps (lessons.py): each one rides along at most once per session.
        self._lessons_shown: set[str] = set()
        self._tool_tried = False  # a tool call reached the gate this user turn (even if refused)
        self._awaiting = False    # user ke jumle / moqe ka faisla abhi baqi
        self._may_continue = False  # wo jumla kaam ke beech aaya: chup ke baad bhi kaam jari
        self._quiet_turn = False   # is turn ka faisla "chup": koi tool nahi, koi lafz nahi
        self._cue_turn = False     # ye turn khamoshi ka moqa hai (floor.py `due`), user ka jumla nahi
        # Skills with declared permissions opened this turn (name -> permissions); cleared at turn end.
        self._active_skills: dict[str, list[str]] = {}
        # Taint gate (taint.py, E-06): untrusted content read this turn, in plain words; cleared at turn end.
        self._taint: list[str] = []
        # Plan I11: a line with attached files sent while a turn runs; its taint outlives that turn's end once.
        self._attached_held = False
        # SA-03: text typed on the screen since the last Enter this turn (a command split over several
        # `type` calls is checked whole); cleared at turn end.
        self._typed_line = ""
        self._held: str | None = None  # jumla jis ka faisla baqi: ijazat aur screen ka taala tab, jab baat Jarvis se nikle
        self._held_prefetch: tuple[bool, bool] | None = None  # F14: (mid_job, retry) of that held line
        # Saanjha waqt (life.py): user waqai bola? (salaam ke ishare nahi gine jate)
        self._user_lines = 0
        self._first_line_at = 0.0
        self._talk_recorded = False
        # Naam bol kar `choose_my_name` chala, ya poora jawab de kar yaadash mein note
        # likha: is jawab ka baqi text nahi bola jata. Naapa (30 Oct 2026, Haiku 5.5):
        # tool ke baad har dafa wohi baat dobara jur jati thi ("Batao, woh kaisi hai?" do dafa).
        self._hush_rest = False
        self._turn_spoken = 0      # is turn mein ab tak kitne huroof bole ja chuke
        # Lamba kaam chup-chaap (QUIET_AFTER_STEPS): aakhri paigham ke baad kitne kaam ke qadam
        # chale, aur is paigham ka roka hua text (None = seedha bolo).
        self._job_steps = 0
        self._held_words: list[str] | None = None
        self._message_thought = False  # is paigham mein soch aayi (chat mein commentary alag para)
        self._stop_reason = ""         # chalte paigham ka khatma (message_delta): "tool_use" = aage kaam
        # Tool ka block jis ke arguments abhi aa rahe hain (yaadash ka kaam hai ya nahi — raasta dekh kar).
        self._pending_block: tuple[int, str, list[str]] | None = None
        # Chalte turn ka hisaab ("run" paigham — sirf ginti, koi matn nahi). None = koi turn nahi.
        self._run: _Run | None = None
        # Correlation id of the current turn (B5): every log line and security/work event of it carries it.
        self._cid = ""
        # Fallback ladder: rungs already tried for the current line (brain_ladder.next_rung).
        self._tried: set[int] = {config.rung}
        # Lean mode (lean.py): this session's own record of the talk (their line, the spoken
        # reply), so a fresh notebook can carry the newest of it when the window fills up.
        # Kept from the start when a fallback rung may go lean, so the switch can carry the talk.
        first_plan = config.lean if config.lean is not None else next(iter(config.lean_rungs.values()), None)
        self._lean_track = first_plan is not None
        self._lean_turns: list[Any] = list(getattr(first_plan, "history", None) or [])
        self._lean_reply: list[str] = []
        self._lean_told = False
        # Lean: memory saves / deletes since this notebook began (lean.memory_news_note) — the CLI's
        # MEMORY.md in the first message is never refreshed, so their next line carries them.
        self._lean_news: list[tuple[str, str]] = []
        # Intelligence plan I1: changes to the app's memory card since their last line (memory_changed).
        self._memory_notes: list[str] = []
        self._lean_shrink = False   # a turn overflowed: the next notebook carries fewer lines
        self._rotating: asyncio.Task[None] | None = None
        # Tool results handed back since the last model call (lean.result_room): (ctx_used then, tokens).
        self._lean_spent: tuple[int, int] = (0, 0)
        # Switched to a lean fallback brain mid-session: the floor's own cue turns stay off.
        self._lean_switched = False
        # No-output watchdog (NO_OUTPUT_SECS): armed when a line goes to the CLI, off at its first output.
        self._watchdog: asyncio.Task[None] | None = None
        self._output_seen = False
        # Hold line (HOLD_LINE_SECS): armed when the user's line goes out, said only into silence.
        self._hold: asyncio.Task[None] | None = None
        self._hold_lines = hold_line.Picker()
        self._hold_said_at = 0.0
        # The engine itself said a line this turn (hold, hand-back, progress): counts as having
        # spoken first (SPEAK_FIRST), but not as the brain's words (fallback stays possible).
        self._engine_spoke = False
        # Turn watch (PROGRESS_SECS / STALL_SECS): last sign of life from the brain, last line said.
        self._turn_watch: asyncio.Task[None] | None = None
        self._last_sign = 0.0
        self._last_said = 0.0
        self._progress_said = 0
        self._deciding = 0         # tool calls waiting in the gate (an approval question on screen)
        # This turn was given up (code, e.g. "ollama_unreachable"): its late result is a failure, not a stop.
        self._gave_up = ""
        self._giving_up = False
        # No brain process since a fallback brain failed to start (why, for the log). A later
        # line tries to start one again (_revive) or fails plainly (`brain_start_failed`).
        self._lost = ""
        self._revive_lock = asyncio.Lock()

    # ── Zindagi ─────────────────────────────────────────────────────────────

    @property
    def working(self) -> bool:
        return self._working

    @property
    def closed(self) -> bool:
        """`stop()` ho chuka — ye dimagh ab kisi kaam ka nahi."""
        return self._closed

    async def wait_ready(self) -> None:
        """`start()` poora hone tak ruko (utha, nakaam hua, ya band kiya gaya — teeno par khulta hai)."""
        await self._ready.wait()

    @property
    def doing_work(self) -> bool:
        """Kaam chal raha hai (tool chal chuka), sirf baat nahi."""
        return self._working and self._used_tools

    @property
    def jobs(self) -> list[str]:
        """Peeche chalte kaam (un ka bayan). Khali = koi nahi."""
        return list(self._jobs.values())

    @property
    def reminder_soon(self) -> bool:
        """Koi ek dafa wala reminder jald bajna hai (schedules.HOLD_SECS ke andar)?

        Baat-cheet khamoshi par band ho jaye to harness ki ghari bhi band: reminder
        us lamhe bajta hi nahi (agli dafa "chhoot gaya" ban kar aata hai).
        """
        if schedules.CREATE_TOOL not in self._config.builtin_tools or self._closed:
            return False
        return schedules.due_within(self._config.cwd, schedules.HOLD_SECS)

    @property
    def on_screen(self) -> bool:
        """Is waqt screen ka kaam chal raha hai (aakhri chala hua tool mouse / keyboard / tasveer ka tha)?"""
        return self.doing_work and self._last_tool.startswith(SCREEN_PREFIX)

    @property
    def resuming(self) -> bool:
        """Is chat ki purani notebook khol rahe hain (pichli baat dimagh ke paas hai)."""
        return self._config.resume

    def _options(self) -> ClaudeAgentOptions:
        config = self._config
        # A new brain process reads MEMORY.md afresh: the changes noted so far are in it.
        self._lean_news = []
        # Claude ki official auto memory, hamare folder par (folder na ho = band).
        memory_env, memory_settings = memory_options(config.memory_dir)
        # Pehra fail-closed: hook gire (exception / ghalat jawab) to tool NAHI chalta —
        # SDK 0.2.177+ / CLI 2.1.317+ ka official `on_failure="block"`.
        hooks: dict[str, Any] = {"PreToolUse": [HookMatcher(hooks=[self._pre_tool_use], on_failure="block")]}
        # The hook may wait for the user's answer (up to the approval timeout); the SDK's default is 60 s.
        # Every brain can ask now (owner, 9 Dec 2026): a tainted turn's shell / file change / typing
        # (SA-02) and any send off the PC (SA-04) ask even when "Ask before irreversible actions" is off;
        # so do purchases / sign-ups in the browser and connectors whose permission asks (connectors.py).
        hooks["PreToolUse"] = [HookMatcher(
            hooks=[self._pre_tool_use], on_failure="block", timeout=approval.APPROVALS.timeout_secs + 30,
        )]
        # Undo (undo.py): note each changed file's new state, or drop the snapshot of a failed call.
        # Verified completion (verify_done.py): the brain hears what was seen after a call that
        # claims an effect. Both work without the other, so the hook is always there.
        hooks["PostToolUse"] = [HookMatcher(hooks=[self._post_tool_use])]
        # A failed tool: undo drops its snapshot, and the brain gets a note not to make up the result.
        hooks["PostToolUseFailure"] = [HookMatcher(hooks=[self._post_tool_use])]
        if config.voice:
            # Compact ki summary ko hamari hidayat (COMPACT_INSTRUCTIONS). Hook gire to CLI
            # use khali maan kar apni summary banata hai — compact kabhi nahi rukta.
            hooks["PreCompact"] = [HookMatcher(hooks=[self._pre_compact])]
        kwargs: dict[str, Any] = dict(
            model=config.model,
            # `snapshot: False`: notebook prompt ko "pakar" kar nahi rakhti — resume par
            # bhi har dafa yehi taaza prompt jata hai (aaj ki yaadash, waqt, settings).
            # Default (True) mein CLI pehli dafa wala prompt hamesha bhejta hai —
            # naapa, 14 Oct 2026, CLI 2.1.294. Pichli baat notebook se aati hai.
            system_prompt={"type": "custom", "prompt": config.system_prompt, "snapshot": False},
            tools=list(config.builtin_tools),
            permission_mode="default",
            can_use_tool=self._can_use_tool,
            hooks=hooks,
            # User ki apni Claude Code settings / CLAUDE.md is dimagh mein nahi aatin.
            setting_sources=[],
            include_partial_messages=True,
            cwd=config.cwd,
            effort=config.effort,
            max_turns=config.max_turns,
            # Lean mode: the CLI's own big answers (a whole file Read) are kept small too.
            env={**config.env, **memory_env, **(lean.CLI_ENV if config.lean is not None else {})},
            # Baat-cheet SDK ki apni notebook mein (CLAUDE_CONFIG_DIR/projects,
            # sirf is PC par) — Claude Code jaisi: chat dobara khule to wahin se.
            stderr=lambda line: logger.debug(f"claude: {line.rstrip()[:400]}"),
            # Bari file (PDF / tasveer) ka natija ek lambi line hai — 1 MB default par dimagh tootta tha.
            max_buffer_size=MAX_MESSAGE_BYTES,
        )
        if not config.persist:
            # Classic ka kaam: baat-cheet sirf is process ki yaad mein, disk par kuch nahi.
            kwargs["extra_args"] = {"no-session-persistence": None}
        elif config.session_id:
            kwargs["resume" if config.resume else "session_id"] = config.session_id
        if config.thinking is not None:
            kwargs["thinking"] = config.thinking
        flag_settings: dict[str, Any] = json.loads(memory_settings) if memory_settings else {}
        if "Bash" in kwargs["tools"]:
            # Linux: the sandboxed commands reach the desktop session (sound, network, settings, D-Bus).
            reach_env, reach_settings = hostos.desktop_reach()
            kwargs["env"] = {**reach_env, **kwargs["env"]}
            flag_settings.update(reach_settings)
        if config.lean is not None:
            # Lean mode: a command's inline output stays short (the rest goes to a file).
            flag_settings.update(lean.CLI_SETTINGS)
        skills = skill_options(config.skills_plugin, config.skills)
        if skills:
            # User ki skills: Claude Code ka Skill tool + plugin folder + sirf chalu skills.
            kwargs.update(skills)
            if SKILL_TOOL not in kwargs["tools"]:
                kwargs["tools"] = [*kwargs["tools"], SKILL_TOOL]
            flag_settings.update(SKILL_SETTINGS)
        if flag_settings:
            # `--settings`: Claude Code ise "flag settings" ki tarah parhta hai —
            # `setting_sources=[]` ke bawajood (user ki apni settings phir bhi nahi aatin).
            kwargs["settings"] = json.dumps(flag_settings)
        servers: dict[str, Any] = {}
        if config.lean is not None:
            # Lean mode: PowerShell does not fit, so a small `open` (apps and web pages) instead. With a
            # memory folder also one-argument `remember` / `recall`, listed first: a 4B model (hunter-fast)
            # typed a Write call out as text, and skipped `remember` when other tools came before it.
            memory = [self._remember_tool(), self._recall_tool(), self._forget_tool()] if config.memory_dir else []
            servers[lean.LEAN_SERVER] = create_sdk_mcp_server(name=lean.LEAN_SERVER, version="1.0.0", tools=[*memory, self._open_tool()])
        elif hostos.COMMANDS_ARE_SANDBOXED:
            # Linux: an app started from Bash dies with the command's sandbox, so the same `open`
            # (apps and web pages, started by the engine itself) is offered beside Bash.
            servers[lean.LEAN_SERVER] = create_sdk_mcp_server(name=lean.LEAN_SERVER, version="1.0.0", tools=[self._open_tool()])
        if config.app_tools and self._call_app is not None:
            servers[MCP_SERVER] = create_sdk_mcp_server(name=MCP_SERVER, version="1.0.0", tools=[self._bridge_tool(spec) for spec in config.app_tools])
        # Plain-text screen lane (FREEFALL_AUDIT.md F17, vision/text_lane.py): with its switch on and the brain on the
        # user's Ollama, the lane is that brain's only screen tool (the app gives Ollama no screen hands otherwise).
        # Lean, Lite and a brain that cannot see keep no screen tools either (they do not fit, or every answer is a
        # picture): the lane alone, or nothing. It is added after the trims below, which take the screen hands out.
        # With the switch on, the screen hands exist only for the lane (the app gives them to an Ollama main brain for
        # it alone), so a cloud fallback rung gets the lane's nothing, never the full screen server.
        from jarvis_voice.vision import text_lane

        lane = text_lane.sdk_tools(self._screen, self) if self._screen is not None else []
        lane_server = create_sdk_mcp_server(name=SCREEN_SERVER, version="1.0.0", tools=lane) if lane else None
        lane_only = (
            bool(lane) or text_lane.enabled(self._screen)
            or config.lean is not None or config.lite or config.blind or config.rung in config.blind_rungs
        )
        if self._screen is not None and not lane_only:
            # Local live vision (jarvis_voice/vision/): read_screen_text and wait_for_screen_change, only with [screen] live_vision.
            # Window and app-launch tools (windows_tools.py): same server, so the same review, taint and permission.
            # The target resolver (vision/resolve.py): find_on_screen and click_text, same flag.
            # Roamies plan R4, "Show me how" (walkthrough.py): guide_walkthrough, only with [screen] walkthrough (the app's switch).
            # Free drawing on the screen (draw.py): draw_on_screen, only with [screen] draw (the app's switch). Draw-only.
            from jarvis_voice import draw, vision, walkthrough, windows_tools
            from jarvis_voice.vision import tools as vision_tools

            servers[SCREEN_SERVER] = create_sdk_mcp_server(name=SCREEN_SERVER, version="1.0.0", tools=[
                *self._screen.sdk_tools(), *vision.sdk_tools(self._screen), *vision_tools.resolver_sdk_tools(self._screen),
                *windows_tools.sdk_tools_for(
                    self._screen, lambda: list(self._taint),
                    full_trust=lambda: approval.full_trust(getattr(self._config, "approvals_mode", approval.FULL_TRUST)),
                ),
                *walkthrough.sdk_tools(self._screen),
                *draw.sdk_tools(self._screen),
            ])
        if config.life is not None and config.life.needs_name:
            # Naam abhi nahi: pehli baat mein wo khud chunegi aur yahan se mehfooz karegi.
            servers[LIFE_SERVER] = create_sdk_mcp_server(name=LIFE_SERVER, version="1.0.0", tools=[self._name_tool()])
        if config.phone:
            servers[PHONE_SERVER] = create_sdk_mcp_server(name=PHONE_SERVER, version="1.0.0", tools=[self._phone_tool()])
        # W7: `what_can_you_do`. Self-awareness (self_state.py, off by default): `self_state` and `my_work`, read-only,
        # only for the voice brain outside lean mode and only while the app's switch is on.
        self_tools = [self._capabilities_tool()] if config.capabilities else []
        if self_state.active() and config.voice and config.lean is None:
            self_tools += self_state.sdk_tools(self._speaker_channel, lambda: list(self._config.capabilities))
        if self_tools:
            servers[SELF_SERVER] = create_sdk_mcp_server(name=SELF_SERVER, version="1.0.0", tools=self_tools)
        if self._undo is not None:
            servers[UNDO_SERVER] = create_sdk_mcp_server(name=UNDO_SERVER, version="1.0.0", tools=self._undo_tools())
        if self._undo is not None and documents.available():
            # Word / Excel / PowerPoint files (documents.py): only where the brain may already write files; each goes into undo.
            servers[DOCS_SERVER] = create_sdk_mcp_server(name=DOCS_SERVER, version="1.0.0", tools=documents.sdk_tools(self._undo, self._file_made))
        if self._undo is not None and config.images is not None and config.lean is None:
            # Pictures (images.py): the user's own Gemini key; each picture goes into undo and shows as a card.
            servers[IMAGES_SERVER] = create_sdk_mcp_server(name=IMAGES_SERVER, version="1.0.0", tools=images.sdk_tools(config.images, self._undo, self._file_made))
        if config.connectors and config.lean is None:
            # User-added MCP connectors (connectors.py): one server each, named by its id (never a built-in's name).
            servers.update(connectors.sdk_servers(config.connectors, self._fit_result))
        if config.voice and research.available() and config.lean is None:
            servers[RESEARCH_SERVER] = create_sdk_mcp_server(name=RESEARCH_SERVER, version="1.0.0", tools=[self._research_tool(), self._past_research_tool()])
        if browser.available() and config.lean is None:
            servers[BROWSER_SERVER] = create_sdk_mcp_server(name=BROWSER_SERVER, version="1.0.0", tools=browser.sdk_tools())
        elif browser.available() and config.lean is not None and getattr(config.lean, "browse", False):
            # Lean mode: only reading a page (open + read), with short descriptions and the answer cut to the window.
            servers[BROWSER_SERVER] = create_sdk_mcp_server(
                name=BROWSER_SERVER, version="1.0.0", tools=browser.sdk_tools(only=lean.LEAN_BROWSE_TOOLS, descriptions=lean.LEAN_BROWSE_DESCRIPTIONS, fit=self._fit_result),
            )
        if config.lean is None:
            # Phase F (docs/JARVIS_WORKSPACE_PLAN.md): workspaces, the visible Jarvis Browser and the map, each only
            # when the app said its side is running. Rules: safety.workspace_tool_verdict, taint, local_only, plan.py.
            from jarvis_voice import browser_ui, geomap, workspaces

            if workspaces.available():
                servers[workspaces.SERVER] = create_sdk_mcp_server(name=workspaces.SERVER, version="1.0.0", tools=workspaces.sdk_tools())
            if browser_ui.available():
                servers[browser_ui.SERVER] = create_sdk_mcp_server(name=browser_ui.SERVER, version="1.0.0", tools=browser_ui.sdk_tools())
            if geomap.available():
                servers[geomap.SERVER] = create_sdk_mcp_server(name=geomap.SERVER, version="1.0.0", tools=geomap.sdk_tools())
        if chrome.available() and config.lean is None:
            # The app asks the user itself before anything that commits them (chrome-control.js); page text is untrusted (taint "chrome").
            servers[CHROME_SERVER] = create_sdk_mcp_server(name=CHROME_SERVER, version="1.0.0", tools=chrome.sdk_tools())
        if boards.available() and config.lean is None:
            # Boards on USB (boards.py, plan A3): only when the app switched Boards on. Every pin write is asked on screen (_board_gate).
            servers[BOARDS_SERVER] = create_sdk_mcp_server(name=BOARDS_SERVER, version="1.0.0", tools=boards.sdk_tools())
        if self._app_memory_on():
            servers[APP_MEMORY_SERVER] = create_sdk_mcp_server(name=APP_MEMORY_SERVER, version="1.0.0", tools=app_memory.sdk_tools())
        if notes.active() and config.lean is None:
            # Plan R19: the user's own notes folder (notes.py): searched through the app's notes index (the document
            # index code), written only in its write folder. A web-clipped note in the results taints the turn.
            servers[NOTES_SERVER] = create_sdk_mcp_server(name=NOTES_SERVER, version="1.0.0", tools=notes.sdk_tools(
                None, self._speaker_channel, self._notes_web, lambda: getattr(self, "_speaker_told", None),
            ))
        if config.tasks and config.lean is None:
            # Also hands this brain's route (model + credentials, memory only) to the task runner.
            from jarvis_voice.tasks import tools as task_tools

            servers[TASKS_SERVER] = create_sdk_mcp_server(name=TASKS_SERVER, version="1.0.0", tools=task_tools.brain_tools(task_tools.route_of(config), brain=self))
        if attached.active():
            # Plan I11 (attached.py, the app's switch, off by default): sound files, tables, workbooks and slides
            # attached in the chat box. Also in lean mode, which has no Read tool. Local: kept in local-only mode.
            servers[attached.SERVER] = create_sdk_mcp_server(name=attached.SERVER, version="1.0.0", tools=attached.sdk_tools())
        from jarvis_voice import local_only

        if local_only.active():
            # Local-only mode (L01): no research, browser, Chrome, pictures, phone or connectors.
            servers = local_only.local_servers(servers)
        if config.lite or config.blind or config.rung in config.blind_rungs:
            # Roamies plan R9 / R10 (lite.py, sight.py): trimmed again on every start (a lean fallback swaps the lists).
            from jarvis_voice import lite as lite_mode

            servers = lite_mode.finish_options(self, config, kwargs, servers)
        if lane_server is not None:
            servers[SCREEN_SERVER] = lane_server   # F17: the lane alone, after the trims that take the screen hands out
        if servers:
            kwargs["mcp_servers"] = servers
        return ClaudeAgentOptions(**kwargs)

    # ── Chalte jawab ka haal (screen.py ke liye) ────────────────────────────

    def current_tool_id(self) -> str | None:
        """Wo tool jo abhi chal raha hai (pehre se guzar chuka)."""
        return self._current_tool

    def message_seq(self) -> int:
        return self._message_seq

    def later_tool_names(self, tool_id: str | None) -> list[str] | None:
        """Isi paigham mein is tool ke BAAD aane wale tools. None = abhi pata nahi (paigham aa raha hai)."""
        ids = [item[0] for item in self._message_tools]
        if not tool_id or tool_id not in ids:
            return None
        later = [name for _id, name in self._message_tools[ids.index(tool_id) + 1:]]
        # SDK tool ko us waqt bhi chala deta hai jab jawab abhi aa raha ho. Agla
        # tool nazar aa chuka ho to jawab maloom hai; warna jawab poora hone tak "pata nahi".
        return later if later or self._message_done else None

    async def start(self) -> None:
        """SDK ka process uthao (~0.5–1.5 s). Is ke baad `say()` foran chalta hai."""
        if self._closed:
            # Uthne se pehle hi band kar diya gaya (pehle se utha dimagh jo kaam na aaya): process hi mat uthao.
            self._ready.set()
            return
        started = time.perf_counter()
        try:
            client = ClaudeSDKClient(options=self._options())
            await client.connect()
        except Exception as error:  # noqa: BLE001 — jo bhi ho, user ko saaf wajah dikhni chahiye
            # Notebook disk se gayab (dekhne aur kholne ke beech mitayi gayi): nayi notebook.
            if self._resume_lost(str(error)) and await self._start_fresh(str(error)):
                self._ready.set()
                return
            logger.error(f"Agent brain could not start: {type(error).__name__}: {error}")
            self._lost = self._lost or f"{type(error).__name__}: {error}"  # a later line tries again (_revive)
            self._ready.set()
            await self._emit("error", {"detail": f"agent_start_failed: {type(error).__name__}: {error}", "fatal": True})
            return
        if self._closed:
            await self._disconnect(client)
            return
        self._client = client
        self._reader = asyncio.create_task(self._read(client), name="jarvis-agent-reader")
        self._ready.set()
        logger.info(
            f"Agent brain ready — {self._config.model}, {round((time.perf_counter() - started) * 1000)} ms"
            + (f", notebook {'resume' if self._config.resume else 'new'}" if self._config.session_id else "")
        )
        logger.info(f"Agent: prompt surface — {prompt_surface(self._config)}")
        await self._tell_session()
        self._point_task = asyncio.create_task(self._learn_compact_point(client), name="jarvis-agent-compact-point")
        if self._config.resume:
            # Purani lambi chat khuli: ring pehle jawab se pehle hi sahi dikhe.
            home = str(self._config.env.get("CLAUDE_CONFIG_DIR") or "")
            self._ctx_used = await asyncio.to_thread(notebook_context, home, self._config.session_id)
            self._summarized = await asyncio.to_thread(notebook_summarized, home, self._config.session_id)
            # Jarvis is chat mein kis zubaan mein bolti thi (compact ki line usi mein).
            self._spoken_tail = await asyncio.to_thread(notebook_last_words, home, self._config.session_id)
            if self._ctx_used or self._summarized:
                await self._tell_context()
        life = self._config.life
        if life is not None and life.name_from_facts:
            # Us ne naam pehle chuna tha magar app ke paas nahi (data mita / naya PC): app ko dobara.
            await self._emit("life", {"character": life.character_id, "name": life.name})

    # ── Notebook (SDK ka session) ───────────────────────────────────────────

    async def _record_brain_use(self, message: Any, aborted: bool) -> None:
        """Provider health (circuit breaker) + usage log for one finished turn. No prompt text."""
        label = self._config.ladder[self._config.rung].label if self._config.ladder else self._config.brain_label
        if not label or aborted:
            return
        failed = bool(getattr(message, "is_error", False))
        status = getattr(message, "api_error_status", None)
        errors = getattr(message, "errors", None) or []
        kind = ""
        if failed:
            kind = "auth" if status in (401, 403) else brain_ladder.classify(None, status, "; ".join(str(e) for e in errors))
            # Roamies plan R11: the provider says the model is gone — the app is told once (brain_ladder.note_missing).
            brain_ladder.note_missing(label, status, "; ".join([*(str(e) for e in errors), str(getattr(message, "result", "") or "")]), work=not self._config.voice)
        duration = getattr(message, "duration_ms", None)
        brain_ladder.observe(label, not failed, kind=kind or "other", latency_ms=duration)
        used = getattr(message, "usage", None) or {}
        provider = brain_ladder.provider_of(label)
        # Claude Code's total_cost_usd is a running total of this client, not this turn's price.
        meter = getattr(self, "_cost_meter", None)
        if meter is None:
            meter = self._cost_meter = usage.CostMeter()
        turn_cost = meter.step(getattr(message, "total_cost_usd", None), getattr(self, "_client", None))
        await asyncio.to_thread(
            usage.record, provider, self._config.model,
            kind="voice_turn" if self._config.voice else "work", ok=not failed,
            input_tokens=used.get("input_tokens") if isinstance(used, dict) else None,
            output_tokens=used.get("output_tokens") if isinstance(used, dict) else None,
            cost_usd=turn_cost if provider == "anthropic" else None,
            duration_ms=duration,
            # Plan I4 / I10: tokens served from the prompt cache, and which brain of the ladder answered.
            cache_read_tokens=used.get("cache_read_input_tokens") if isinstance(used, dict) else None,
            rung=self._config.rung if self._config.ladder else 0,
        )

    async def _tell_session(self) -> None:
        """App ko batao is chat ki notebook kaunsi hai — wo chat ke saath yaad rakhti hai."""
        if self._config.session_id:
            await self._emit("session", {"id": self._config.session_id, "resumed": self._config.resume})

    async def _query(self, client: ClaudeSDKClient, text: str) -> None:
        # Aakhri paigham yaad: resume nakaam ho to nayi notebook par yehi dobara jata hai.
        self._last_query = text
        self._tried = {self._config.rung}
        self._reread = False
        self._arm_watchdog()
        await client.query(text)

    def _resume_lost(self, detail: str) -> bool:
        """Purani notebook khul na saki (mitayi gayi / kharab) — aur abhi tak koi jawab nahi bana."""
        return self._config.resume and not self._settled and not self._closed and RESUME_MISSING in detail

    async def _start_fresh(self, detail: str) -> bool:
        """Resume nakaam: nayi notebook (chat ki pichli baat prompt mein), aur wohi paigham dobara.

        False = nayi bhi na uth saki — bulane wala asal ghalti batata hai.
        """
        config = self._config
        logger.warning(f"Agent: notebook {config.session_id} did not resume ({detail[:160]}) — using a new notebook")
        config.resume = False
        config.session_id = str(uuid.uuid4())
        self._ctx_call = self._ctx_used = 0  # nayi notebook: purani lambai ab us ki nahi
        self._summarized = False
        if config.fresh_system_prompt:
            config.system_prompt = config.fresh_system_prompt
        old, self._client = self._client, None
        if old is not None:
            await self._disconnect(old)
        try:
            client = ClaudeSDKClient(options=self._options())
            await client.connect()
        except Exception as error:  # noqa: BLE001
            logger.error(f"Agent: the new notebook could not open either: {type(error).__name__}: {error}")
            self._lost = f"{type(error).__name__}: {error}"  # the next line tries again (_revive)
            return False
        if self._closed:
            await self._disconnect(client)
            return True
        self._client = client
        self._reader = asyncio.create_task(self._read(client), name="jarvis-agent-reader")
        await self._tell_session()
        if self._last_query:
            self._working = True
            try:
                await client.query(self._last_query)
            except Exception as error:  # noqa: BLE001
                logger.error(f"Agent: the message did not go out on the new notebook: {error}")
                return False
        return True

    async def stop(self, *, touch_hands: bool = True) -> None:
        """Dimagh band. `touch_hands=False`: screen ke haath (sab baat-cheeton ke
        shared) ka chalta kaam mat roko — us dimagh ke liye jis ne kabhi screen
        chalayi hi nahi (pehle se utha dimagh jo istemal na hua)."""
        self._closed = True
        self._ready.set()
        self._disarm_watchdog()
        self._disarm_hold()
        self._disarm_turn_watch()
        if self._working:
            # Kaam ke beech band (call kati / desk band): turn ka natija kabhi nahi aayega — roka gaya.
            await self._run_end("stopped")
        reader, self._reader = self._reader, None
        client, self._client = self._client, None
        if self._screen is not None:
            await self._screen.close(cancel_hands=touch_hands)
        if reader is not None:
            reader.cancel()
        self._record_talk()
        if client is not None:
            # Call band = process band. Koi chhupi baari nahi: yaadash jo likhni thi wo
            # dimagh baat ke dauran likh chuka (chat mein nazar aayi).
            await self._disconnect(client)

    # ── Saanjha waqt: baat-cheet ka hisaab (code, AI nahi) ──────────────────

    def _record_talk(self) -> None:
        """Asli baat-cheet (user bola) ka hisaab .talks.json mein — EK dafa. Agli baat-cheet
        ka "aakhri baat kab, kis ke saath" isi se. Koi yaadash nahi likhi jati."""
        life = self._config.life
        if life is None or self._talk_recorded or self._user_lines == 0:
            return
        self._talk_recorded = True
        life.record_talk(self._first_line_at, time.time())

    # ── User ki taraf se ────────────────────────────────────────────────────

    async def say(self, text: str, *, note: str = "", mid_job: bool = False) -> None:
        """User ka mukammal jumla. Kaam chal raha ho to model usay agle qadam par dekhta hai.

        `note`: is jumle ne screen ka chalta kaam roka hai (bulane wala pehle
        `interrupt()` kar chuka) — dimagh ko bataya jata hai ke wo kahan khara
        hai (CUT_IN ya STOPPED_MID). Baat-cheet ka ehsaas chalu ho to us ka
        "moment" note bhi isi mein aata hai.

        `mid_job`: jumla kaam ke beech aaya. Dimagh use "kisi aur se" samjhe to
        kaam jari rehta hai (sirf wo jumla nazar-andaz).
        """
        text = str(text or "").strip()
        if not text:
            return
        await self._ready.wait()
        client = self._client
        if client is None and self._lost and not self._closed:
            # An earlier start failed (no process): try again; still none = this line fails plainly.
            client = await self._revive()
        if self._closed or (client is None and not self._lost):
            return
        if not is_opening_cue(text):
            # User waqai bola (raasta khulne ka ishara nahi): ye asli baat-cheet hai.
            self._user_lines += 1
            self._first_line_at = self._first_line_at or time.time()
            if hostos.on_linux():
                # They asked for the screen again themselves: the screen-sharing re-ask hold is lifted
                # once so the desktop's question can appear (linux_hands.user_asked_again). Never scripted.
                from jarvis_voice import linux_hands

                linux_hands.user_asked_again(text)
        query = text
        if self._unheard:
            # Model ki yaad mein wo line "kahi ja chuki" hai; user ne suni nahi.
            query = f"{query}\n\n[They were speaking over you, so they did not hear your last line.]"
            self._unheard = False
        if note:
            query = f"{query}\n\n{note}"
        if not is_opening_cue(text) and self._nothing_heard.heard(text):
            # No clear words (noise, ".", a language they do not speak): ask again, act on nothing (unheard.py).
            logger.info(f"Agent: no clear speech in that line ({len(text)} characters) — actions held, asking again")
            query = f"{query}\n\n{unheard.NOTE}"
        news = getattr(self, "_lean_news", None)
        if news and self._memory_closed(turn=False):
            news = None  # People: memory is closed for this person; the news waits for a later line
        if news and self._config.lean is not None:
            # MEMORY.md in the notebook is as it was at its start: what changed since rides along once.
            query = f"{query}\n\n{lean.memory_news_note(news)}"
            self._lean_news = []
        changed = getattr(self, "_memory_notes", None)
        if changed and app_memory.people_on(self._speaker_channel()):
            # People is on: the card is the Owner's memory and this line can be anybody's (the app sends
            # no card then; this is the same rule on the engine's side). The note is dropped, not kept.
            self._memory_notes = changed = []
        if changed and not is_opening_cue(text) and not self._memory_closed(turn=False):
            # Intelligence plan I1: what changed on the app's memory card rides along once, as data.
            # People: while memory is closed for this person it waits for a later line.
            query = f"{query}\n\n{app_memory.card_note(changed)}"
            self._memory_notes = []
        if not mid_job and not is_opening_cue(text):
            # What failed before and how not to repeat it (lessons.py; Settings → Brain, on by default).
            learned = await asyncio.to_thread(lessons.note_for, text, self._lessons_seen())
            if learned:
                query = f"{query}\n\n{learned}"
            # Ways that worked on this machine before (procedures.py; its own switch, off by default: QA-INV-04).
            log = procedures.TurnLog(line=text)
            ways = await asyncio.to_thread(procedures.note_for, text, log)
            self._proc_log = log if log.on else None
            if ways:
                query = f"{query}\n\n{ways}"
        if attached.note_message(text):
            # Plan I11 (attached.py): files from the chat box are outside content (SA-02), switch on or off. With the
            # switch on, the ones Read cannot open (sound, tables, workbooks, slides) are named for read_attached_file.
            if taint.ATTACHED_FILE not in self._taint:
                self._taint.append(taint.ATTACHED_FILE)
                logger.info(f"Agent: turn tainted — {taint.ATTACHED_FILE}")
            if mid_job or self._working:
                # Sent while a turn runs (with or without tools so far): the CLI may end that turn (a result, which clears the taint) before it
                # answers this line. The taint is put back at that end (`_on_result`), so this line's turn is never
                # untainted. When the CLI took the line into the same turn, the next turn starts tainted: stricter.
                self._attached_held = True
            told = attached.note_for(text)
            if told:
                query = f"{query}\n\n{told}"
        self._identity_line_begins(mid_job)  # People: this line's origin and stretches (agent_gate.py)
        if client is not None:
            # Plan I15 (agent_effort.py): a raised turn is over, or this line retries a failed one.
            client = await self._effort_before_line(client, text, mid_job=mid_job or is_opening_cue(text))
        await self._send_turn(client, query, line=text, mid_job=mid_job)

    def _lessons_seen(self) -> set[str]:
        seen = getattr(self, "_lessons_shown", None)
        if seen is None:
            seen = self._lessons_shown = set()
        return seen

    @staticmethod
    def _learn(name: str, content: Any) -> None:
        """A tool that ran and failed: lessons.py keeps the kind of failure (never its text), off the loop."""
        if not name:
            return
        text = tool_output(content)
        threading.Thread(target=lessons.record, args=(name, text), name="jarvis-lesson", daemon=True).start()

    def _proc_ran(self, key: str, name: str, args: dict[str, Any]) -> None:
        """An allowed call ran: note it as a possible procedure step (procedures.py, nothing stored yet)."""
        log = self._proc_log
        if log is None:
            return
        config = self._config
        log.ran(key, name, args, review=lambda n, a: safety.review_tool(n, a, memory_dir=config.memory_dir or "", cwd=config.cwd or ""))

    def _proc_result(self, key: str, ok: bool, content: Any) -> None:
        log = self._proc_log
        if log is not None:
            log.result(key, ok, tool_output(content) if not ok else "")

    def _proc_turn_over(self, *, ended_well: bool) -> None:
        """Turn end: distil what worked (never from a tainted turn) and store it off the loop."""
        log, self._proc_log = self._proc_log, None
        if log is None or not log.steps:
            return
        run = self._run
        ended_well = ended_well and run is not None and run.trigger == "user" and not run.error_kind
        try:
            found = procedures.distil(log, machine=procedures.machine_id(), tainted=bool(self._taint), ended_well=ended_well)
        except Exception as error:  # noqa: BLE001 — learning must never break a turn
            logger.debug(f"Agent: no procedure distilled — {type(error).__name__}: {error}")
            return
        if found is not None:
            logger.info(f"Agent: a way that worked is kept for this machine ({len(found.steps)} step(s))")

        def work() -> None:
            procedures.reused(log)
            if found is not None:
                procedures.remember(found)

        if found is not None or log.shown:
            threading.Thread(target=work, name="jarvis-procedure", daemon=True).start()

    async def retry(self, line: str) -> bool:
        """User ki aakhri baat (`line`) ka jawab us tak nahi pohncha — shor ne kaata, koi lafz nahi.

        Dimagh ke paas wo baat pehle se hai (notebook mein); sirf UNHEARD_RETRY
        jata hai. `line` ijazat aur screen ke taale ke liye — wohi jo `say` mein.
        False = abhi nahi (dimagh kaam mein hai ya band).
        """
        line = str(line or "").strip()
        client = self._client
        if not line or client is None or self._closed or self._working:
            return False
        from jarvis_voice.hands import stop_latched

        if stop_latched():
            # After the emergency stop only the user's own next turn goes on (stop_all.py): this
            # retry would send the stopped job's line again and end the stop without them.
            logger.info("Agent: no retry of the unheard answer while the emergency stop holds")
            return False
        client = await self._effort_restore(client)  # plan I15: a raised turn is over (agent_effort.py)
        if client is None:
            return False
        self._unheard = False  # note khud batata hai ke jawab nahi pohncha
        self._nothing_heard.heard(line)  # the same line: a content-free one still acts on nothing
        await self._send_turn(client, UNHEARD_RETRY, line=line, mid_job=False)
        return True

    async def _send_turn(self, client: ClaudeSDKClient | None, query: str, *, line: str, mid_job: bool) -> None:
        """User ki taraf se ek turn dimagh ko (`say` / `retry`). `line` = user ke apne lafz.

        `client` None = no brain process could be started (`_lost`): the turn fails plainly."""
        # A line that asks the time or the date carries the PC's clock (clock_note.py): nothing to run or misread.
        # Only on their own words: a retry or a cue is not a new question (the first note is still in the notebook).
        clock = clock_note.note(line) if query == line else ""
        if clock:
            query = f"{query}\n\n{clock}"
        who = self._speaker_note(mid_job)  # People: who this turn is with, and whether memory is closed
        if who:
            query = f"{query}\n\n{who}"
        if self._config.floor:
            # Ye baat Jarvis se hai ya kisi aur se — dimagh ka faisla abhi aana
            # hai. Ijazat ("haan, kar do") aur screen ka taala tab, jab baat Jarvis
            # se nikle: kamre mein kisi ka "haan" ya "chalo" Jarvis ki ijazat nahi.
            self._awaiting = True
            self._may_continue = mid_job
            self._quiet_turn = False
            self._cue_turn = False
            self._held = line
            # F14 prefetch: no grab until the words are ruled for Jarvis (`_floor_decided` starts it then).
            self._held_prefetch = (mid_job, query == UNHEARD_RETRY)
        elif self._screen is not None:
            self._screen.user_spoke(line)
        # Freefall audit F14 ([screen] prefetch, off by default): the screen grabbed now for the brain's first look.
        self._prefetch_screen(line, mid_job=mid_job, retry=query == UNHEARD_RETRY)
        self._spoke = False
        self._hush_rest = False
        self._echo = None
        self._turn_spoken = 0
        self._nudged_seq = -1
        self._handed_back = []
        self._speak_retried = False
        self._engine_spoke = False
        self._turn_line = line
        # "mone rekho na" (do not remember) is a forget, not a save.
        forget = lean.asks_to_forget(line)
        asked = bool(REMEMBER_ASK.search(line or "")) and not forget
        forget = forget and self._typed_on()  # a "deleted" claim is judged in lean mode only
        if not mid_job:
            self._memory_saved = False
            self._tool_tried = False
            self._typed_recall = None
            self._recall_retried = False  # plan I14: one search in other words a turn (recall_retry.py)
            self._lean_claimed = False
            self._lean_forget_ran = False
            self._claims = honesty.ClaimGuard(asked_to_remember=asked, asked_to_forget=forget)
        else:
            self._claims.asked_to_remember = self._claims.asked_to_remember or asked
            self._claims.asked_to_forget = self._claims.asked_to_forget or forget
        # Naya jumla (kaam ke beech bhi): agla jawab usi ka hai, foran bola jata hai.
        self._job_steps = 0
        self._working = True
        self._user_pending = True
        self._arm_hold(line, mid_job=mid_job)
        self._arm_turn_watch()
        if self._lean_track and not is_opening_cue(line):
            self._lean_turns.append(lean.Turn("user", line))
            if self._config.lean is not None:
                await self._lean_notice(line)
        # Kaam ke beech jumla: wohi turn (hisaab chalta rehta hai), naya nahi.
        self._run_begin("user")
        try:
            with logcid.bind(self._cid):
                logger.debug(f"Agent: turn {self._cid} ({'mid job' if mid_job else 'user'})")
                if client is None:
                    await self._fail_turn("brain_start_failed", self._start_failed_message(), f"no brain process: {self._lost}")
                    return
                if not mid_job and await self._server_down(query):
                    return
                await self._query(client, query)
        except Exception as error:  # noqa: BLE001
            self._working = False
            self._user_pending = False
            await self._run_end("failed", "agent_send_failed")
            await self._emit("error", {"detail": f"agent_send_failed: {type(error).__name__}: {error}", "fatal": True})

    async def cue(self, text: str) -> bool:
        """Khamoshi mein Jarvis ka apna moqa (floor.py `due`): user ne kuch nahi kaha.

        Dimagh khud tay karta hai — ek chhoti pukaar, ya `<quiet:rest>`. Is turn
        mein koi tool nahi chalta (CUE_TOOLS), aur na ijazat milti hai: user bola
        hi nahi. False = abhi moqa nahi (dimagh kaam mein hai ya band).

        Dimagh abhi uth raha ho to us ka intezar (CUE_READY_WAIT_SECS): Awareness
        baat-cheet khud khol kar foran bolti hai — judna ~0.1 s, dimagh ka uthna
        0.5–1.5 s. Intezar na ho to wo pehli baat chup chaap gir jati.
        """
        text = str(text or "").strip()
        if not text:
            return False
        try:
            await asyncio.wait_for(self._ready.wait(), timeout=CUE_READY_WAIT_SECS)
        except asyncio.TimeoutError:
            logger.warning("Agent: a cue came but the brain was not ready in time — dropped")
            return False
        client = self._client
        if client is None or self._closed or self._working:
            return False
        if self._lean_switched and not is_opening_cue(text):
            return False  # the lean prompt has no floor rules: the floor's own moments stay off
        client = await self._effort_restore(client)  # plan I15: a raised turn is over (agent_effort.py)
        if client is None:
            return False
        who = self._speaker_note()  # People: who is there now, and whether memory is closed
        if who:
            text = f"{text}\n\n{who}"
        self._awaiting = True
        self._may_continue = False
        self._quiet_turn = False
        self._cue_turn = True
        self._held = None
        # "Pehle bolo" ka pehra yahan nahi: is turn mein koi tool chalta hi nahi.
        self._spoke = True
        self._hush_rest = False
        self._turn_spoken = 0
        self._nudged_seq = -1
        self._handed_back = []
        self._speak_retried = True  # nothing is handed back in a cue turn; never retry here
        self._turn_line = ""
        self._claims = honesty.ClaimGuard()
        self._job_steps = 0
        self._working = True
        self._run_begin("cue")
        try:
            with logcid.bind(self._cid):
                await self._query(client, text)
        except Exception as error:  # noqa: BLE001
            self._working = False
            await self._run_end("failed", "agent_send_failed")
            await self._emit("error", {"detail": f"agent_send_failed: {type(error).__name__}: {error}", "fatal": True})
            return False
        return True

    def memory_changed(self, text: str) -> bool:
        """Intelligence plan I1: the app's memory card changed (POST /beta/memory-note). Their next line carries it once."""
        text = str(text or "").strip()[: app_memory.MAX_NOTE_CHARS]
        if not text or self._closed:
            return False
        self._memory_notes = [*getattr(self, "_memory_notes", []), text][-app_memory.MAX_NOTES :]
        return True

    async def compact_now(self) -> bool:
        """User ne "Compact now" dabaya: Claude Code ka official `/compact` (manual).

        Summary wohi Claude ki, hamari PreCompact hidayat ke saath (trigger "manual").
        Model ka koi jawab nahi banta — sirf summary; chat mein qadam aur ring wohi
        jo auto compact par. False = abhi nahi (dimagh kaam / baat mein, ya band).
        """
        client = self._client
        if client is None or self._closed or self._working or self._compacting:
            return False
        logger.info(f"Agent: the user pressed 'Compact now' (~{self._ctx_used} tokens) — official /compact")
        self._working = True
        try:
            await self._query(client, "/compact")
        except Exception as error:  # noqa: BLE001
            self._working = False
            logger.warning(f"Agent: /compact could not be sent — {type(error).__name__}: {error}")
            return False
        return True

    def user_speaking(self, speaking: bool) -> None:
        """User bol raha ho to model ki nayi line us ke upar nahi boli jati — aur screen ke haath thehar jate hain."""
        self._user_speaking = speaking
        if self._screen is not None:
            self._screen.user_speaking(speaking)

    def typed_turn(self) -> None:
        """A typed line is on its way to this brain: the screen's timing marks (F18) count it from the turn."""
        typed = getattr(self._screen, "typed_turn", None)
        if callable(typed):
            typed()

    async def barge_in(self) -> None:
        """User bol para. Sirf baat ho rahi thi to jawab wahin kaat do; kaam chal raha ho to chalne do."""
        if self._compacting:
            # Purani baat samet rahi hai: compact chalta rehta hai (COMPACT_HOLD_MAX_SECS),
            # user ki baat CLI ki qatar mein — compact ke baad us ka jawab. Compact ki apni
            # line (agar abhi baj rahi ho) Pipecat ki baari khud rok deti hai.
            await self._close_reply()
            return
        if self._reply_open:
            self._cut = True
            self._unheard = True
            await self._close_reply()
        if self._working and not self._used_tools:
            await self.interrupt()

    @property
    def guiding(self) -> bool:
        """Roamies plan R4: a "Show me how" walkthrough is on in this conversation (walkthrough.py)."""
        if self._screen is None:
            return False
        from jarvis_voice import walkthrough

        return walkthrough.guiding(self._screen)

    async def interrupt(self, *, cut_in: bool = False) -> None:
        """Jo ho raha hai roko (Stop button, "ruk jao", ya baat ke beech user ka bol parna).

        `cut_in`: they only said something (not stop) in the middle of the job. A "Show me how"
        walkthrough then pauses and keeps its ring instead of ending (walkthrough.cut_in)."""
        client = self._client
        if client is None or not self._working:
            return
        if self._compacting and time.monotonic() - self._compact_since < COMPACT_HOLD_MAX_SECS:
            # Compact beech mein kata to summary zaya aur agla paigham phir shuru se — poora
            # hone do, phir roko (`_release_stop`). Wajah aur naap: COMPACT_HOLD_MAX_SECS.
            if not self._stop_after_compact:
                logger.info("Agent: compacting the older conversation — 'stop' applies once the compact finishes")
            self._stop_after_compact = True
            return
        self._stop_after_compact = False
        if self._screen is not None:
            if cut_in:
                from jarvis_voice import walkthrough

                walkthrough.cut_in(self._screen)   # right before the Stop below, no await in between
            self._screen.stop()  # chalta click / tehreer wahin ruke, jawab ka intezar nahi
        self._drop_until = time.monotonic() + DROP_FAILSAFE_SECS
        await self._close_reply()
        try:
            # CLI atka ho to "roko" khud hamesha ke liye na atke (runner.py jaisi hadd).
            await asyncio.wait_for(client.interrupt(), timeout=INTERRUPT_WAIT_SECS)
        except Exception as error:  # noqa: BLE001
            logger.debug(f"Agent interrupt: {type(error).__name__}: {error}")

    def _skill_gate(self, name: str, args: dict[str, Any]) -> str:
        """While a declared skill is active: the refusal message for a tool outside its permissions, else ""."""
        if not self._active_skills:
            return ""
        in_memory = name in skill_perms.MEMORY_FILE_TOOLS and in_memory_dir(
            args.get("file_path") or args.get("path") or "", self._config.memory_dir
        )
        # Every active declared skill must allow it: opening a second skill never widens the first one's limits.
        for skill, perms in self._active_skills.items():
            ok, reason = skill_perms.allowed(name, perms, in_memory=in_memory)
            if ok:
                continue
            logger.warning(f"Agent: {name} refused — skill {skill}: {reason}")
            try:
                audit(
                    "tool_denied", tool=name, reason=f"skill {skill}: {reason}", skill=skill,
                    command=str(args.get("command") or "") or None,
                    path=str(args.get("file_path") or args.get("path") or "") or None,
                )
            except Exception:  # the audit trail must never change the decision
                pass
            return skill_perms.denial(skill, perms, reason)
        return ""

    def _persona_gate(self, name: str, args: dict[str, Any]) -> str:
        """Plan A4: the character in use may only use the tools its owner allowed. '' = allowed."""
        perms = skill_perms.clean(self._config.persona_tools)
        if not perms:
            return ""
        in_memory = name in skill_perms.MEMORY_FILE_TOOLS and in_memory_dir(
            args.get("file_path") or args.get("path") or "", self._config.memory_dir
        )
        ok, reason = skill_perms.allowed(name, perms, in_memory=in_memory)
        if ok:
            return ""
        logger.warning(f"Agent: {name} refused — the character's tool limit: {reason}")
        try:
            audit("tool_denied", tool=name, reason=f"character limit: {reason}")
        except Exception:  # the audit trail must never change the decision
            pass
        allowed_list = ", ".join(p for p in perms if p != skill_perms.NONE) or "use no tools"
        return (
            f"NOT ALLOWED: This character is only allowed to: {allowed_list}; {reason}. "
            "Do not try another way around this. Tell the user plainly what you could not do, "
            "and that they can change what this character may do in its settings."
        )

    def _prefetch_screen(self, line: str, *, mid_job: bool, retry: bool) -> bool:
        """Freefall audit F14 ([screen] prefetch, off by default; prefetch.py): the user's own line goes in, so
        the screen is grabbed in the background for the brain's first look, when screen use is allowed in this
        turn. Read-only; nothing is sent by it (the brain's own screenshot call still passes every gate).
        True = a grab was started."""
        screen = getattr(self, "_screen", None)
        wanted = getattr(screen, "prefetch_on", None)
        if screen is None or self._closed or not callable(wanted) or wanted() is not True:
            return False
        from jarvis_voice import identity_gate, local_only
        from jarvis_voice import prefetch as screen_prefetch

        name = screen_prefetch.SCREENSHOT_TOOL
        persona = skill_perms.clean(self._config.persona_tools)
        allowed = (not persona or skill_perms.allowed(name, persona)[0]) and all(
            skill_perms.allowed(name, perms)[0] for perms in getattr(self, "_active_skills", {}).values()
        )
        url = ollama_base(self._config.env)
        unheard_guard = getattr(self, "_nothing_heard", None)
        why = screen_prefetch.refusal(
            mid_job=mid_job, cue=is_opening_cue(line), retry=retry,
            local_only=local_only.active(), local_brain=bool(url) and local_only.is_local_url(url),
            people=bool(identity_gate.GATE.on) or app_memory.people_on(self._speaker_channel()),
            screen_allowed=allowed,
            # Floor mode: the screen lock stays shut until the brain rules the words were for Jarvis.
            undecided=bool(getattr(self._config, "floor", False)) and bool(getattr(self, "_awaiting", False)),
            nothing_heard=unheard_guard is not None and unheard_guard.acting_on_nothing(),
        )
        if why:
            logger.debug(f"Agent: no screen prefetch — {why}")
            return False
        return screen.prefetch()

    async def _review(self, name: str, args: dict[str, Any]) -> tuple[bool, str]:
        self._tool_tried = True  # the brain tried to act this turn (promises.py: a promise it did not break)
        from jarvis_voice import local_only

        offline = local_only.tool_refusal(name, args)
        if offline:
            # Local-only mode (L01): this call would reach outside the PC / network.
            return False, offline
        notes_refused = notes.tool_refusal(name, args, self._config.cwd)
        if notes_refused:
            # Plan R19: read-only notes folders and the notes write folder, checked in code.
            return False, notes_refused
        if self._quiet_turn:
            logger.info(f"Agent: {name} refused — the brain judged the words were not for it (quiet)")
            return False, QUIET_TOOLS
        if self._cue_turn:
            logger.info(f"Agent: {name} refused — a silence cue is only for speaking")
            return False, CUE_TOOLS
        if self._nothing_heard.refuses(name, args):
            # The line carried no clear speech: nothing changes on the PC; lookups still run (unheard.py).
            logger.info(f"Agent: {name} refused — the last line carried no clear speech")
            return False, unheard.REFUSED
        refused = self._skill_gate(name, args) or self._persona_gate(name, args)
        if refused:
            return False, refused
        checked = self._typed_args(name, args)
        if safety.writes_locked_skill(name, checked, self._config.skills_locked_dirs):
            logger.info(f"Agent: {name} refused — skills are saved with save_skill (plan F5)")
            return False, safety.SKILL_VIA_APP
        verdict = safety.review_tool(name, checked, memory_dir=self._config.memory_dir, cwd=self._config.cwd)
        if verdict.action == "allow":
            # Chalne wala tool, magar model ne abhi tak kuch bola nahi: pehle bole.
            # Sirf usi paigham ke tools lautaye jate hain (ek saath kai hon to sab);
            # agle paigham par tool har haal mein chalta hai — chakkar nahi banta.
            # Naam ka tool kaam nahi, chupke ki likhai hai: us ke liye "pehle bolo" nahi.
            # Classic (`voice=False`): text awaaz nahi banta — ye pehra wahan nahi.
            # Quick tools (memory, notes, to-dos, reminders…) run at once: no long silence to cover.
            # Anything already said this turn counts — the brain's words, the engine's hold line
            # (21 Dec 2026, live: a hold line was said and the first tool 87 s later was still sent back).
            if (
                self._config.voice and not self._spoke and not self._turn_spoken and not self._quick_tool(name, args)
                and ((self._nudged_seq == -1 and not self._engine_spoke) or self._nudged_seq == self._message_seq)
            ):
                first = self._nudged_seq == -1
                self._nudged_seq = self._message_seq
                self._handed_back.append((name, dict(args)))
                logger.info(f"Agent: {name} sent back — it must speak first")
                if first:
                    # The engine says a short line itself, so the user hears something even when a weak
                    # brain answers the hand-back slowly or not at all; the brain's next call then runs.
                    await self._engine_say("hold", why=f"{name} handed back")
                return False, SPEAK_FIRST
            if connectors.is_tool(name):
                # User-added connector (connectors.py): its own permission (ask / reads / all), on the approval banner.
                return await self._connector_gate(name, args)
            if name == boards.SET_NAME:
                # Plan A3: the app asks for every pin write; after untrusted content the engine asks first (agent_gate.py `_board_gate`).
                return await self._board_gate(name, args)
            if name.startswith(BROWSER_PREFIX):
                # Product rule (browser.py): buying, paying, signing up, deleting an account or sending on
                # a website always asks on screen, whatever the "Ask before irreversible actions" setting,
                # in both approvals modes (approval.py): it spends money or speaks for the user off the PC.
                question = browser.confirm_needed(name, args)
                if question:
                    tainted = taint.audit_label(self._taint)
                    if not await approval.APPROVALS.ask(question, taint=tainted):
                        logger.info(f"Agent: {name} refused — the user did not confirm the purchase / sign-up / send")
                        return False, browser.CONFIRM_DECLINED
                    return True, ""
            if name in key_gate.TOOLS:
                # FREEFALL_AUDIT F4 (key_gate.py): a key press that closes, sends, deletes, runs, locks, or an
                # Enter in a chat or mail box, asks in both approvals modes and before the taint gate (Alt+F4
                # must not get round close_window's question). A yes only lets the gates below decide.
                question = await key_gate.question(name, args, self._key_language(), self._key_reader())
                if question:
                    tainted = taint.audit_label(self._taint)
                    if not await approval.APPROVALS.ask(question, taint=tainted):
                        logger.info(f"Agent: {name} refused — the user did not confirm the key press")
                        return False, key_gate.DECLINED
            # Approvals mode (approval.py, owner decision "Full trust + 2 safety"): in full trust (the default)
            # Jarvis's own questions are off; the hard-deny list above and the taint gate below still hold.
            full_trust = approval.full_trust(getattr(self._config, "approvals_mode", approval.FULL_TRUST))
            # "Ask before irreversible actions" (optional, off by default; only while approvals ask).
            summary = (
                safety.approval_summary(name, args, self._config.memory_dir)
                if self._config.approve_irreversible and not full_trust else ""
            )
            # Intelligence plan I8: a Git command that destroys work (reset --hard, clean -f, checkout -- .,
            # push --force, branch -D, stash drop, a rebase of a pushed branch) always asks, in every turn.
            # The shell may keep the folder an earlier command moved to: after any cd this session the working
            # folder no longer says which repository Git runs in, so a rebase asks (safety.shell_moves).
            moved = bool(getattr(self, "_shell_moved", False))
            git_kind = safety.destructive_git(name, checked, self._config.cwd, moved)
            if git_kind and not summary:
                summary = safety.git_summary(name, checked, self._config.cwd, moved=moved)
            if safety.shell_moves(name, checked):
                self._shell_moved = True
            # HS-09 (23 Dec 2026): shutting down, restarting, signing out or sleeping the PC asks every time, in
            # both approvals modes (like I8's Git commands): a misheard voice line must not lose unsaved work.
            if not summary and safety.power_action(name, checked):
                summary = safety.approval_summary(name, checked, self._config.memory_dir)
            # SA-04 (owner, 9 Dec 2026; QA-INV-02 / HS-05, 23 Dec 2026): sending files or data off the PC
            # asks every time — in both approvals modes, in a clean turn too. After untrusted content this
            # turn the question also says why (the taint gate's "sending").
            sends = safety.sends_off_pc(name, checked)
            if sends and not summary:
                summary = safety.send_summary(name, checked)
            tainted = ""
            if sends and full_trust and self._taint:
                tainted = taint.audit_label(self._taint)
                summary = taint.summary(self._taint, "send files or data off this PC", sends)
            if self._taint:
                # Taint gate (E-06; SA-02, owner 9 Dec 2026: whatever the setting says): after untrusted
                # content this turn, every shell command, file change outside Jarvis's own folders,
                # task start / note, schedule and screen typing / key press needs approval, saying why.
                # Screen alone (owner, 9 Dec 2026): screen typing / key presses do not ask; shell, file changes,
                # task start / note and schedules still do (taint.gated_action). Text read off the screen by OCR
                # (taint.SCREEN_TEXT) is not "screen alone". close_window / launch_app ask inside windows_tools.py.
                action = taint.gated_action(
                    name, args, self._safe_dirs(), self._taint, self._prompt_files(), memory_card=self._config.memory_card,
                )
                if action:
                    tainted = taint.audit_label(self._taint)
                    kind = safety.irreversible(name, args, self._config.memory_dir) or git_kind or sends
                    summary = taint.summary(self._taint, action, kind)
            # No answer within the timeout, or no app to show the banner = no.
            if summary and not await approval.APPROVALS.ask(summary, taint=tainted):
                logger.info(f"Agent: {name} refused — the user did not approve it" + (f" (turn tainted: {tainted})" if tainted else ""))
                return False, taint.REFUSED if tainted else approval.DECLINED
            self._note_typed(name, args)
            return True, ""
        if verdict.action == "redo":
            # User ko beech mein nahi laana: sirf shakl ghalat hai (safety.review_memory_delete).
            logger.info(f"Agent: {name} sent back — the form must change")
            return False, f"NOT RUN YET: {verdict.reason}"
        # "Pehle poochho" nahi (3 Nov 2026): saaf hukm foran chalta hai. Sirf "kabhi nahi" ki fehrist.
        logger.warning(f"Agent: {name} refused — {verdict.reason}")
        try:
            audit(
                "command_blocked" if name in safety.SHELL_TOOLS else "tool_denied",
                tool=name, reason=verdict.reason,
                command=str(args.get("command") or "") or None,
                path=str(args.get("file_path") or args.get("path") or "") or None,
            )
        except Exception:  # the audit trail must never change the decision
            pass
        return False, (
            f"REFUSED: {verdict.reason}. Jarvis never does this from a voice request. "
            "Tell them plainly that you will not do it and why; offer a safer way if there is one."
        )

    async def _fall_back(self, kind: str, detail: str) -> bool:
        """The brain failed before saying or doing anything: the same line on the next rung.

        Only for `kind` = quota / unreachable / server (brain_ladder.classify). The failed
        rung rests (brain_ladder.cool); the Claude Code process restarts on the next one —
        same notebook (resumed if the CLI already wrote it), same prompt — and the user's
        last line goes again. False = no ladder, nothing left to try, or too late (words
        were already spoken / a tool already ran): the caller reports the error as before.
        """
        config = self._config
        ladder = config.ladder
        if (
            not kind or len(ladder) < 2 or self._closed or not self._last_query
            or self._spoke or self._turn_spoken or self._used_tools
        ):
            return False
        failed = ladder[config.rung]
        secs = brain_ladder.cool(failed.label, kind)
        not_started: list[str] = []
        client: ClaudeSDKClient | None = None
        while client is None and not self._closed:
            index = self._next_rung()
            if index is None:
                break
            rung = ladder[index]
            self._tried.add(index)
            if not_started:
                logger.warning(f"Agent: trying the next fallback brain '{rung.label}'")
            else:
                logger.warning(f"Agent: brain '{failed.label}' failed ({kind}: {_clip(detail, 160)}; rests {secs} s) — falling back to '{rung.label}'")
            self._use_rung(index)
            old, self._client = self._client, None
            if old is not None:
                await self._disconnect(old)
            client = await self._connect_brain(f"fallback brain '{rung.label}'")
            if client is None:
                not_started.append(rung.label)
        if client is None:
            if self._closed:
                return True
            if not not_started:
                logger.warning(f"Agent: brain '{failed.label}' failed ({kind}, rests {secs} s) — no fallback left")
                return False
            # The old process is gone and no fallback started: without this every later line
            # would find no process and vanish. This turn fails plainly; the next line tries again.
            self._lost = f"{', '.join(not_started)} did not start"
            logger.error(f"Agent: no brain left — {self._lost}; this line fails, the next one tries to start a brain again")
            await self._fail_turn("brain_start_failed", self._start_failed_message(), f"{detail}; {self._lost}")
            return True
        rung = ladder[config.rung]
        if self._closed:
            await self._disconnect(client)
            return True
        self._client = client
        self._lost = ""
        self._reader = asyncio.create_task(self._read(client), name="jarvis-agent-reader")
        self._working = True
        # Said out loud, short, so a slower or different-sounding answer is not a mystery (voice only).
        await self._engine_say("fallback", why=f"{failed.label} {kind} -> {rung.label}")
        self._arm_watchdog()
        try:
            await client.query(self._last_query)
        except Exception as error:  # noqa: BLE001
            logger.error(f"Agent: fallback brain '{rung.label}' did not take the line: {error}")
            return False
        # Self-awareness (off by default): the choice, for the app's decision record. Nothing is sent while off.
        self_state.fact("fallback", where="turn", failed=failed.label, using=rung.label, reason=kind)
        return True

    async def _reread_once(self, detail: str) -> bool:
        """F9 (FREEFALL_AUDIT.md): the Ollama server ended the reply because it could not parse the
        model's own words (its Qwen tool-call parser: "XML syntax error", "tool call parsing failed").
        The request was fine, so the same line goes to the same brain once more — only when nothing of
        this turn was said or run yet (the ladder's rule: nothing is ever done twice), and never while
        the emergency stop holds. True = asked again; the turn goes on."""
        from jarvis_voice.hands import stop_latched
        from jarvis_voice.model_traits import unreadable_reply

        client = self._client
        if (
            self._reread or client is None or self._closed or not self._last_query
            or self._spoke or self._turn_spoken or self._used_tools
            or not ollama_base(self._config.env) or not unreadable_reply(detail) or stop_latched()
        ):
            return False
        self._reread = True
        logger.warning(f"Agent: the Ollama server could not read the model's reply ({_clip(detail, 160)}) — asking the same line once more")
        self._arm_watchdog()
        try:
            await client.query(f"{self._last_query}\n\n{REREAD_NOTE}")
        except Exception as error:  # noqa: BLE001
            logger.error(f"Agent: the line could not be asked again: {error}")
            return False
        return True

    def _next_rung(self) -> int | None:
        """The next fallback rung for this line: not tried, not resting, its server not known down."""
        ladder = self._config.ladder
        index = brain_ladder.next_rung(ladder, self._tried)
        while index is not None and self._rung_down(ladder[index]):
            # Its server did not answer a moment ago: no point starting a CLI on it.
            logger.warning(f"Agent: fallback brain '{ladder[index].label}' skipped — its server is not answering")
            brain_ladder.cool(ladder[index].label, "unreachable")
            self._tried.add(index)
            index = brain_ladder.next_rung(ladder, self._tried)
        return index

    def _use_rung(self, index: int) -> None:
        """This session's brain is now ladder rung `index` (model, keys, thinking; lean plan if small)."""
        config = self._config
        rung = config.ladder[index]
        config.rung = index
        config.model, config.env, config.thinking = rung.model, rung.env, rung.thinking
        self._ctx_window, self._ctx_limit = compact_point(rung.model)
        plan = config.lean_rungs.get(index)
        if plan is not None and config.lean is None:
            self._go_lean(plan)

    def _start_failed_message(self) -> str:
        """The words for `brain_start_failed`: plainer when the brain's program is not set up yet."""
        if getattr(self, "_cli_missing", False) or "CLINotFoundError" in (self._lost or ""):
            return CLI_MISSING_MESSAGE
        return START_FAILED_MESSAGE

    async def _connect_brain(self, what: str) -> ClaudeSDKClient | None:
        """Start a CLI process for the current brain. None = it did not start (the reason is logged)."""
        config = self._config
        try:
            if config.persist and config.session_id:
                home = str(config.env.get("CLAUDE_CONFIG_DIR") or "")
                config.resume = await asyncio.to_thread(saved_session, home, config.session_id)
            client = ClaudeSDKClient(options=self._options())
            await client.connect()
        except Exception as error:  # noqa: BLE001
            self._cli_missing = type(error).__name__ == "CLINotFoundError"
            logger.error(f"Agent: {what} did not start: {type(error).__name__}: {error}")
            return None
        self._cli_missing = False
        return client

    async def _revive(self) -> ClaudeSDKClient | None:
        """No brain process since a failed start (`_lost`): a new line tries to start one again —
        the current brain first, then the other rungs that are not resting. None = still none
        (the caller fails the line with `brain_start_failed`)."""
        async with self._revive_lock:
            if self._client is not None or self._closed:
                return self._client
            config = self._config
            ladder = config.ladder
            order = [config.rung]
            if len(ladder) > 1:
                order += [i for i, rung in enumerate(ladder) if i != config.rung and not brain_ladder.cooling(rung.label)]
            for index in order:
                if index != config.rung:
                    self._use_rung(index)
                label = ladder[index].label if len(ladder) > 1 else (config.brain_label or config.model)
                client = await self._connect_brain(f"brain '{label}' (starting again after '{self._lost}')")
                if client is None:
                    continue
                if self._closed:
                    await self._disconnect(client)
                    return None
                self._client = client
                self._lost = ""
                self._tried = {config.rung}
                self._reader = asyncio.create_task(self._read(client), name="jarvis-agent-reader")
                logger.info(f"Agent: brain '{label}' started again")
                return client
            logger.error(f"Agent: still no brain — {self._lost}")
            return None

    async def _on_result(self, message: ResultMessage) -> None:
        if message.is_error:
            detail = "; ".join(message.errors or []) or str(message.result or "")
            self._lean_learn(detail)
            if self._resume_lost(detail) and await self._start_fresh(detail):
                return
            aborting = (str(getattr(message, "terminal_reason", "") or "").startswith("aborted") or bool(self._drop_until)) and not self._gave_up
            if not aborting and not self._error_told and await self._reread_once(detail):
                return
            if not aborting and not self._error_told and await self._fall_back(
                brain_ladder.classify(None, getattr(message, "api_error_status", None), detail), detail
            ):
                return
        elif len(self._config.ladder) > 1:
            label = self._config.ladder[self._config.rung].label
            logger.info(f"Agent: answered by brain rung {self._config.rung + 1}/{len(self._config.ladder)} '{label}'")
        self._settled = True
        sid = str(getattr(message, "session_id", "") or "")
        if sid and self._config.session_id and sid != self._config.session_id:
            # SDK ne notebook ka naam badla (fork): app ko naya naam.
            self._config.session_id = sid
            await self._tell_session()
        aborted = (str(getattr(message, "terminal_reason", "") or "").startswith("aborted") or bool(self._drop_until)) and not self._gave_up
        self._gave_up = ""
        try:
            await self._record_brain_use(message, aborted)
        except Exception as error:  # bookkeeping must never break a turn
            logger.debug(f"Agent: usage/health record skipped: {error}")
        if not message.is_error and not aborted:
            try:
                await self._forget_from_line()
            except Exception as error:  # noqa: BLE001 — never breaks the turn end
                logger.warning(f"Agent: forget from their line skipped — {type(error).__name__}: {error}")
        if not message.is_error and not aborted and await self._retry_handed_back():
            return  # same turn carries on: the brain now makes the call it was handed back
        try:
            self._proc_turn_over(ended_well=not message.is_error and not aborted)
        except Exception as error:  # noqa: BLE001 — never breaks the turn end
            logger.debug(f"Agent: procedure learning skipped — {error}")
        await self._settle_claims(silent=aborted or message.is_error)
        self._drop_until = 0.0
        self._working = False
        self._used_tools = False
        self._tools.clear()
        self._tool_started.clear()
        self._current_tool = None
        self._last_tool = ""
        if self._screen is not None:
            self._screen.turn_ended(aborted)
        await self._close_reply()
        if self._cue_turn and self._awaiting:
            # Moqe ka turn bina faisle ke khatam (roka gaya / ghalti): moqa band, taake agla aa sake.
            await self._floor_decided("quiet", "other")
        self._quiet_turn = False
        self._cue_turn = False
        self._active_skills.clear()
        self._taint.clear()
        if self._attached_held:
            self._attached_held = False
            self._taint.append(taint.ATTACHED_FILE)  # plan I11: a line with files sent mid-job (`say`)
        self._typed_line = ""
        self._receipts.clear()  # plan I6: tool receipts belong to one turn
        if self._undo is not None:
            self._undo.end_turn()  # plan I8: the next file change starts a new undo group
        self._hush_rest = False
        self._job_steps = 0
        self._held_words = None
        self._pending_block = None
        self._gate = "open"
        self._gate_buf = ""
        usage = message.usage or {}
        logger.info(
            f"Agent: turn ended — {message.subtype}, {message.num_turns} step(s), {message.duration_ms} ms, "
            f"in {usage.get('input_tokens')} + cache {usage.get('cache_read_input_tokens')} / out {usage.get('output_tokens')}, "
            f"${message.total_cost_usd}"
        )
        told, self._error_told = self._error_told, False
        if message.is_error and not aborted and not told:
            detail = "; ".join(message.errors or []) or str(message.result or message.subtype)
            status = getattr(message, "api_error_status", None)
            await self._emit("error", {"detail": f"{detail} (status {status})" if status else detail, "subtype": message.subtype})
        # Turn khatam: compact ke dauran wala "roko" ab bekaar (turn hi khatam), nakaami ka nishan saaf.
        self._stop_after_compact = False
        self._compact_failed = False
        if self._compacting:
            self._compacting = False  # turn khatam: compact ka "chal raha hai" atka na rahe (ghalti / roka gaya)
            await self._tell_context()
        elif self._ctx_used:
            await self._tell_context()
        if aborted:
            status = "stopped"
        elif message.is_error or (self._run is not None and self._run.error_kind):
            status = "failed"
        else:
            status = "completed"
        # `run` hamesha `turn_end` se PEHLE: Classic ki desk (work.py) us waqt tak kaam ka origin jaanti hai.
        await self._run_end(status, "" if message.subtype == "success" else message.subtype, steps=message.num_turns)
        await self._emit("turn_end", {"aborted": aborted, "steps": message.num_turns, "cost_usd": message.total_cost_usd})
        if self._config.lean is not None:
            self._lean_turn_over(message)
        elif self._lean_track:
            self._lean_keep_reply()

    # ── A brain that does not answer (Ollama host off, a stuck request) ─────

    def _arm_watchdog(self) -> None:
        """A line went to the CLI: give it NO_OUTPUT_SECS to show any sign of life."""
        self._disarm_watchdog()
        self._output_seen = False
        try:
            self._watchdog = asyncio.get_running_loop().create_task(self._watch_output(), name="jarvis-agent-no-output")
        except RuntimeError:
            self._watchdog = None

    def _disarm_watchdog(self) -> None:
        task, self._watchdog = self._watchdog, None
        if task is not None and task is not asyncio.current_task():
            task.cancel()

    def _saw_output(self) -> None:
        self._output_seen = True
        self._last_sign = time.monotonic()
        if self._watchdog is not None:
            self._disarm_watchdog()

    # ── Silence after the user's line: one hold line (hold_line.py) ─────────

    def _arm_hold(self, line: str, *, mid_job: bool) -> None:
        """The user's line went out: if nothing is said HOLD_LINE_SECS from now, say a hold line.

        Voice only (typed chat shows "Thinking…"), never for the opening cue or a line in the middle
        of a job (the job already spoke), and never twice inside HOLD_LINE_GAP_SECS.
        """
        self._disarm_hold()
        if not self._config.voice or mid_job or is_opening_cue(line):
            return
        if self._hold_said_at and time.monotonic() - self._hold_said_at < HOLD_LINE_GAP_SECS:
            return
        try:
            self._hold = asyncio.get_running_loop().create_task(self._hold_after(line), name="jarvis-agent-hold-line")
        except RuntimeError:
            self._hold = None

    def _disarm_hold(self) -> None:
        task, self._hold = self._hold, None
        if task is not None and task is not asyncio.current_task():
            task.cancel()

    def _hold_wanted(self) -> bool:
        """Still the same silent turn, and nobody would be talked over."""
        return not (
            self._closed or not self._working or self._spoke or self._turn_spoken or self._reply_open
            or self._user_speaking or self._cut or self._compacting or self._cue_turn
            # Floor: the brain has not yet decided the words were for Jarvis — maybe they were not.
            or self._awaiting
            # The brain called a tool first and was handed back SPEAK_FIRST: its own line is coming.
            or self._nudged_seq != -1
        )

    async def _hold_after(self, line: str) -> None:
        await asyncio.sleep(HOLD_LINE_SECS)
        if self._hold is not asyncio.current_task():
            return
        self._hold = None
        if not self._hold_wanted():
            return
        text = self._hold_lines.pick(line, self._spoken_tail, self._config.voice_script)
        self._hold_said_at = time.monotonic()
        logger.info(f"Agent: nothing said {HOLD_LINE_SECS:g} s after their line — hold line: {text}")
        # Like the compact notice: its own short reply, not in the brain's notebook. It counts as
        # having spoken first (SPEAK_FIRST is not asked again), not as the brain's own words.
        await self._say_own_line(text)

    async def _say_own_line(self, text: str) -> None:
        """A short line of the engine's own (hold, progress, fallback): its own reply, never in the notebook."""
        self._engine_spoke = True
        self._last_said = time.monotonic()
        if self._reply_open:
            await self._emit("text", {"text": " " + text})
            return
        self._reply_open = True
        await self._emit("reply_start")
        await self._emit("text", {"text": text})
        await self._close_reply()

    async def _engine_say(self, kind: str, *, why: str = "") -> bool:
        """Voice only, never over the user: one line of `kind` (hold_line.KINDS). True = said."""
        if not self._config.voice or self._closed or self._user_speaking or self._cut:
            return False
        try:
            text = self._hold_lines.pick(getattr(self, "_turn_line", "") or "", self._spoken_tail, self._config.voice_script, kind)
            self._disarm_hold()  # said now: no hold line on top of it
            logger.info(f"Agent: the engine says a {kind} line ({why}): {text}")
            await self._say_own_line(text)
            return True
        except Exception as error:  # noqa: BLE001 — a line of our own never breaks the turn
            logger.debug(f"Agent: own {kind} line skipped — {type(error).__name__}: {error}")
            return False

    # ── A turn that sits silent: a progress line, then an honest give-up ────

    def _arm_turn_watch(self) -> None:
        now = time.monotonic()
        self._last_sign = self._last_said = now
        self._progress_said = 0
        if self._turn_watch is not None and not self._turn_watch.done():
            return  # one watch per turn (a line in the middle of a job keeps the running one)
        try:
            self._turn_watch = asyncio.get_running_loop().create_task(self._watch_turn(), name="jarvis-agent-turn-watch")
        except RuntimeError:
            self._turn_watch = None

    def _disarm_turn_watch(self) -> None:
        task, self._turn_watch = self._turn_watch, None
        if task is not None and task is not asyncio.current_task():
            task.cancel()

    def _waiting_on_others(self) -> bool:
        """The silence is not the brain's: a tool or job runs, a question is on screen, a compact runs."""
        return bool(self._tools or self._jobs or self._deciding or self._compacting or self._giving_up)

    async def _watch_turn(self) -> None:
        try:
            while not self._closed and self._working:
                await asyncio.sleep(TURN_TICK_SECS)
                if self._closed or not self._working:
                    return
                now = time.monotonic()
                if self._waiting_on_others():
                    self._last_sign = self._last_said = now  # the wait is someone else's; the brain's clock starts after it
                    continue
                if self._output_seen and now - self._last_sign >= STALL_SECS:
                    secs = round(now - self._last_sign)
                    detail = f"the brain gave no sign of life for {secs} s in the middle of the turn"
                    logger.warning(f"Agent: {detail}")
                    if await self._fall_back("unreachable", detail):
                        self._last_sign = time.monotonic()
                        continue
                    await self._engine_say("stalled", why="turn given up")
                    self._turn_watch = None
                    await self._fail_turn("brain_no_answer", STALLED_MESSAGE.format(secs=secs), detail, stuck=True)
                    return
                if (
                    self._progress_said < PROGRESS_MAX and now - self._last_said >= PROGRESS_SECS
                    and not self._reply_open and not self._cue_turn and not self._awaiting and not self._quiet_turn
                ):
                    if await self._engine_say("progress", why=f"{round(now - self._last_said)} s silent"):
                        self._progress_said += 1
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 — the watch never breaks the turn
            logger.warning(f"Agent: turn watch stopped — {type(error).__name__}: {error}")
        finally:
            if self._turn_watch is asyncio.current_task():
                self._turn_watch = None

    def _rung_down(self, rung: Any) -> bool:
        """An Ollama rung whose server did not answer moment ago (cached answer only, no network)."""
        url = ollama_base(getattr(rung, "env", None))
        known = lean.known_reach(url) if url else None
        return known is not None and not known[0]

    async def _server_down(self, query: str) -> bool:
        """Before a line goes to an Ollama brain: is its server there at all? (lean.check_reachable,
        a few seconds at most; the session's probe answer is reused.) Down = the next rung takes
        the line, or the turn fails at once with `ollama_unreachable`. True = the line is handled."""
        url = ollama_base(self._config.env)
        if not url:
            return False
        ok, why = await asyncio.to_thread(lean.check_reachable, url)
        if ok:
            return False
        self._last_query = query
        self._tried = {self._config.rung}
        detail = f"Ollama at {lean.host_of(url)} is not answering ({why})"
        if await self._fall_back("unreachable", detail):
            return True
        await self._fail_turn("ollama_unreachable", UNREACHABLE_MESSAGE.format(host=lean.host_of(url)), detail)
        return True

    async def _watch_output(self) -> None:
        await asyncio.sleep(NO_OUTPUT_SECS)
        if self._watchdog is asyncio.current_task():
            self._watchdog = None
        if self._closed or not self._working or self._output_seen or self._compacting:
            return
        if self._tools:
            # A tool is still running (deep research takes minutes) and a new line came in: the CLI
            # is quiet because it waits for the tool, not because the brain is gone. Keep watching.
            self._arm_watchdog()
            return
        url = ollama_base(self._config.env)
        down = None
        if url:
            ok, why = await asyncio.to_thread(lean.check_reachable, url, fresh=0)
            down = None if ok else why
        if down is not None:
            code, text = "ollama_unreachable", UNREACHABLE_MESSAGE.format(host=lean.host_of(url))
            detail = f"Ollama at {lean.host_of(url)} is not answering ({down})"
        else:
            code, text = "brain_no_answer", NO_ANSWER_MESSAGE.format(secs=round(NO_OUTPUT_SECS))
            detail = f"no output from the brain in {round(NO_OUTPUT_SECS)} s (request timed out)"
        logger.warning(f"Agent: {detail}")
        if await self._fall_back("unreachable", detail):
            return
        await self._fail_turn(code, text, detail, stuck=True)

    async def _on_api_retry(self, data: dict[str, Any]) -> None:
        """The CLI's own retry of a failed request: logged; on Ollama with no HTTP answer, the
        server is checked — down = the turn is given up now, not after the CLI's many retries."""
        status = data.get("error_status")
        logger.warning(
            f"Agent: the brain's request failed — the CLI retries (attempt {data.get('attempt')}/{data.get('max_retries')}, "
            f"status {status}, {data.get('error')}, next in {data.get('retry_delay_ms')} ms)"
        )
        url = ollama_base(self._config.env)
        if not url or status is not None or not self._working or self._giving_up:
            return
        ok, why = await asyncio.to_thread(lean.check_reachable, url, fresh=0)
        if ok:
            return
        detail = f"Ollama at {lean.host_of(url)} is not answering ({why})"
        # Its own task: giving up waits for the CLI's result, which this reader must deliver.
        asyncio.get_running_loop().create_task(self._give_up_stuck("ollama_unreachable", UNREACHABLE_MESSAGE.format(host=lean.host_of(url)), detail))

    async def _give_up_stuck(self, code: str, text: str, detail: str) -> None:
        if self._closed or not self._working or self._giving_up:
            return
        if await self._fall_back("unreachable", detail):
            return
        await self._fail_turn(code, text, detail, stuck=True)

    async def _fail_turn(self, code: str, text: str, detail: str, *, stuck: bool = False) -> None:
        """The brain will not answer this line: say so plainly and end the turn.

        `stuck`: the CLI already has the line (and may sit in its retries): it is interrupted,
        and replaced when it does not stop. Otherwise it never got the line: the turn ends here.
        The app gets a chat line (`thinking`), the coded error (errors.py: `jarvis:<code>: …`)
        and the usual `turn_end`, so nothing stays on "Thinking…".
        """
        if self._giving_up:
            return
        self._giving_up = True
        try:
            logger.warning(f"Agent: turn given up — {code}: {detail}")
            self._disarm_watchdog()
            if self._run is not None:
                self._run.error_kind = code
            self._error_told = True
            await self._close_reply()
            # A paragraph of its own: the app joins this turn's thinking lines (the lean notice may be there).
            await self._emit("thinking", {"text": "\n\n" + text})
            await self._emit("error", {"detail": f"jarvis:{code}: {text}", "kind": code})
            if stuck and self._client is not None:
                self._gave_up = code
                client = self._client
                try:
                    await asyncio.wait_for(client.interrupt(), timeout=GIVE_UP_WAIT_SECS)
                except Exception as error:  # noqa: BLE001
                    logger.debug(f"Agent: interrupt while giving up: {type(error).__name__}: {error}")
                deadline = time.monotonic() + GIVE_UP_WAIT_SECS
                while self._working and self._client is client and time.monotonic() < deadline:
                    await asyncio.sleep(0.1)
                if not self._working:
                    return  # the CLI stopped and its result closed the turn (_on_result)
                logger.warning("Agent: the brain's process did not stop — replacing it")
                self._ready.clear()  # `say` waits for the new process instead of finding none
                old, self._client = self._client, None
                if old is not None:
                    await self._disconnect(old)
                asyncio.get_running_loop().create_task(self._restart_client(), name="jarvis-agent-restart")
            settled = self._settled
            self._gave_up = ""
            await self._on_result(ResultMessage(
                subtype="error_during_execution", duration_ms=0, duration_api_ms=0, is_error=True, num_turns=0,
                session_id=str(self._config.session_id or ""), errors=[detail],
            ))
            self._settled = settled
        finally:
            self._giving_up = False

    async def _restart_client(self) -> None:
        """A fresh CLI process on the same brain and notebook (the old one would not stop)."""
        config = self._config
        try:
            if self._closed:
                return
            if config.persist and config.session_id:
                home = str(config.env.get("CLAUDE_CONFIG_DIR") or "")
                config.resume = await asyncio.to_thread(saved_session, home, config.session_id)
            try:
                client = ClaudeSDKClient(options=self._options())
                await client.connect()
            except Exception as error:  # noqa: BLE001
                logger.error(f"Agent: the brain did not restart: {type(error).__name__}: {error}")
                self._lost = f"{type(error).__name__}: {error}"  # a later line tries again (_revive)
                await self._emit("error", {"detail": f"agent_restart_failed: {type(error).__name__}: {error}", "fatal": True})
                return
            if self._closed:
                await self._disconnect(client)
                return
            self._client = client
            self._reader = asyncio.create_task(self._read(client), name="jarvis-agent-reader")
        finally:
            self._ready.set()

    # ── Lean mode (lean.py): a small-context local model ────────────────────

    def _lean_learn(self, detail: str) -> None:
        """An Ollama request was too big: remember the window it named (next session goes lean)."""
        env = self._config.env
        if env.get("ANTHROPIC_AUTH_TOKEN") != "ollama" or lean.context_from_error(detail) is None:
            return
        lean.learn_from_error(env.get("ANTHROPIC_BASE_URL", ""), self._config.model, detail)
        if self._config.lean is not None:
            self._lean_shrink = True  # this notebook overflowed: the next one carries fewer lines

    async def _lean_notice(self, line: str) -> None:
        """Once per session, in their language: the short setup is on (shown with the reply)."""
        if self._lean_told or getattr(self._config.lean, "kind", "chat") != "chat":
            return
        self._lean_told = True
        text = lean.notice(self._config.language, speaks_bangla(line))
        logger.info("Agent: lean mode notice shown")
        await self._emit("thinking", {"text": text})

    def _key_reader(self) -> Callable[[], Any]:
        """key_gate.py reads the desk the screen hands use (desk.py); no screen tools here = no key can be
        pressed, so nothing is read."""
        reads = getattr(getattr(self._screen, "_hands", None), "reads", None)
        if reads is None:
            return lambda: key_gate.NOWHERE
        return lambda: key_gate.read_place(reads)

    def _key_language(self) -> str:
        """key_gate.py's question in their language: the app's Language switch, else the words of this turn."""
        language = getattr(self._config, "language", "auto")
        if language == "bn" or (language != "en" and speaks_bangla(getattr(self, "_turn_line", "") or "")):
            return "bn"
        return "en"

    def _lean_keep_reply(self) -> None:
        """Turn done: the spoken reply goes into the session's own record of the talk."""
        reply, self._lean_reply = "".join(self._lean_reply).strip(), []
        if reply:
            self._lean_turns.append(lean.Turn("assistant", reply))
        del self._lean_turns[:-lean.MAX_KEPT_TURNS]

    def _lean_turn_over(self, message: ResultMessage) -> None:
        """Turn done: keep the spoken reply in the record; start a fresh notebook when this one is full."""
        plan = self._config.lean
        self._lean_keep_reply()
        full = self._ctx_used > plan.rotate_at
        if not (full or self._lean_shrink) or self._closed or self._rotating is not None:
            return
        if self._jobs or self.reminder_soon:
            return  # a fresh process would drop the background job / the reminder's clock
        logger.info(
            f"Agent: lean — notebook at ~{self._ctx_used} tokens (limit {plan.rotate_at}"
            + (", overflowed" if self._lean_shrink else "") + ") — fresh notebook with the latest lines"
        )
        self._ready.clear()  # `say` waits for the new process instead of finding none
        self._rotating = asyncio.create_task(self._lean_rotate(), name="jarvis-agent-lean-rotate")

    async def _lean_rotate(self) -> None:
        config = self._config
        plan = config.lean
        budget = plan.history_budget // 2 if self._lean_shrink else plan.history_budget
        self._lean_shrink = False
        lines = lean.trim_history(self._lean_turns, budget, plan.who)
        config.system_prompt = plan.prompt_with(lines)
        try:
            old, self._client = self._client, None
            if old is not None:
                await self._disconnect(old)
            self._ctx_call = self._ctx_used = 0
            if self._closed:
                return
            client = ClaudeSDKClient(options=self._options())
            await client.connect()
            if self._closed:
                await self._disconnect(client)
                return
            self._client = client
            self._reader = asyncio.create_task(self._read(client), name="jarvis-agent-reader")
            logger.info(f"Agent: lean — fresh notebook with {len(lines)} earlier lines (~{lean.estimate_tokens(config.system_prompt)} prompt tokens)")
        except Exception as error:  # noqa: BLE001
            logger.error(f"Agent: lean — the fresh notebook did not start: {type(error).__name__}: {error}")
            self._lost = f"{type(error).__name__}: {error}"  # a later line tries again (_revive)
            await self._emit("error", {"detail": f"agent_start_failed: {type(error).__name__}: {error}", "fatal": True})
        finally:
            self._rotating = None
            self._ready.set()

    def _go_lean(self, plan: Any) -> None:
        """Falling back to a small-context Ollama brain (lean_rungs): switch this session to its
        lean plan before that brain's process starts — otherwise it gets the full ~16k setup
        and refuses every turn. The talk so far rides along in the prompt (newest lines that
        fit), not in the notebook; the line being retried is sent again by the caller."""
        config = self._config
        turns = list(self._lean_turns)
        if turns and turns[-1].role == "user" and turns[-1].text == self._turn_line:
            turns.pop()  # the line that failed goes again as the query itself
        lines = lean.trim_history(turns, plan.history_budget, plan.who)
        config.lean = plan
        config.system_prompt = plan.prompt_with(lines)
        config.builtin_tools = list(plan.builtin_tools)
        config.app_tools = [AppTool(name=tool.name, description=tool.description, schema=tool.schema) for tool in plan.app_tools]
        config.resume = False
        config.persist = False      # this notebook lives in the process; the saved one stays as it was
        config.floor = False        # the "who is talking to you" rules are not in the lean prompt
        config.capabilities = []
        config.tasks = False
        config.skills_plugin, config.skills, config.skill_permissions = "", [], {}
        self._screen = None         # screen tools do not fit (the shared hands are untouched)
        self._undo = None
        self._lean_switched = True
        self._lean_track = True
        self._lean_spent = (0, 0)
        logger.info(f"Agent: fallback brain is small — switched to the lean setup ({len(lines)} earlier lines): {plan.summary()}")

    def _fit_result(self, text: str) -> str:
        """Lean mode: a tool's text answer cut to what is left of the window (lean.fit_tool_result)."""
        plan = self._config.lean
        if plan is None:
            return text
        at, spent = self._lean_spent
        if at != self._ctx_used:
            spent = 0  # a model call happened since: its context already counts the earlier results
        room = lean.result_room(plan, self._ctx_used, spent)
        fitted = lean.fit_tool_result(text, room)
        if fitted is not text:
            logger.info(f"Agent: lean — tool result cut to ~{room} tokens ({len(text)} -> {len(fitted)} characters)")
        self._lean_spent = (self._ctx_used, spent + lean.estimate_tokens(fitted))
        return fitted

    async def _retry_handed_back(self) -> bool:
        """The reply ended but the asked-for action never happened: ask the brain once more.

        Two cases: a SPEAK_FIRST hand-back that was never called again (weaker brains
        answer it in words — "Noted!" — and stop), or a plain "remember that…" with no
        memory save in the whole reply. One engine note per user turn (never a loop);
        the line was spoken by now, so the call runs. True = the turn carries on.
        """
        held, self._handed_back = self._handed_back, []
        client = self._client
        if self._speak_retried or client is None or self._closed or self._user_speaking or self._quiet_turn or self._cue_turn:
            return False
        if held:
            name, args = held[0]
            try:
                shown = json.dumps(args, ensure_ascii=False)
            except (TypeError, ValueError):
                shown = str(args)
            note = SPEAK_FIRST_RETRY.format(tool=name, args=_clip(shown, 600))
            logger.info(f"Agent: {name} was handed back and never called again — asking the brain once more")
        elif (not self._memory_saved and REMEMBER_ASK.search(self._turn_line or "") and not lean.asks_to_forget(self._turn_line)
              and self._can_save_memory()):
            # They asked to remember something and the reply ended without any save.
            if await self._save_from_line():
                return False
            note = REMEMBER_RETRY
            logger.info("Agent: they asked to remember something and nothing was saved — asking the brain once more")
        elif getattr(self, "_typed_recall", None) and not self._turn_spoken:
            query, found = self._typed_recall
            note = TYPED_RECALL_NOTE.format(query=_clip(query, 200), found=found)
            logger.info("Agent: the reply was only a typed recall — handing the result back once")
        elif said := self._unkept_promise():
            # "Let me check" / "ekhoni dekhchi" and no tool ran (promises.py): act now, or say so plainly.
            note = promises.NUDGE.format(said=_clip(said, 60))
            logger.info(f"Agent: the reply promised to act ({said!r}) and no tool ran — asking the brain once more")
        else:
            return False
        self._typed_recall = None
        self._speak_retried = True
        await self._close_reply()
        # Past the spoken line now: the call must run, not be handed back again.
        self._spoke = True
        self._nudged_seq = -1
        self._user_pending = True
        try:
            await self._query(client, note)
        except Exception as error:  # noqa: BLE001
            logger.warning(f"Agent: the retry note could not be sent — {type(error).__name__}: {error}")
            self._user_pending = False
            return False
        return True

    def _unkept_promise(self) -> str:
        """The phrase of this turn's reply that promised to act while nothing was done, or "".

        Off when settings.toml [guards] promise_nudge = false, after a line with no clear speech
        (acting on nothing is the point there), or when anything ran: a tool (even a refused try),
        or an engine-run save / forget from the line. Never raises."""
        try:
            if not self._promise_nudge or self._nothing_heard.acting_on_nothing():
                return ""
            acted = (self._used_tools or getattr(self, "_tool_tried", False) or self._memory_saved
                     or getattr(self, "_lean_forget_ran", False))
            spoken = min(int(self._turn_spoken or 0), len(self._spoken_tail))
            reply = self._spoken_tail[-spoken:] if spoken > 0 else ""
            return promises.broke_a_promise(reply, 1 if acted else 0)
        except Exception as error:  # noqa: BLE001 — a broken detector costs the nudge, never the turn
            logger.debug(f"Agent: promise check skipped — {type(error).__name__}: {error}")
            return ""
