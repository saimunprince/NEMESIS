"""AgentBrain's gate around every tool call: PreToolUse / PostToolUse hooks, can_use_tool, memory
and quick-tool rules, taint, skill folders, the app-tool bridge. The safety review itself
(_review, _skill_gate, _persona_gate) stays in agent.py. Split out of agent.py as a mixin."""

from __future__ import annotations

import asyncio
import os
import re
import time
from typing import Any, TYPE_CHECKING

from loguru import logger

from jarvis_voice import app_memory, approval, boards, connectors, honesty, lean, safety, schedules, skill_perms, taint, verify_done
from jarvis_voice.agent_config import in_memory_dir, SKILL_TOOL
from jarvis_voice.agent_labels import _FILE_VERBS, describe_tool, tool_args, UNTRUSTED_APP_TOOLS, wrap_untrusted
from jarvis_voice.agent_sdk import PermissionResultAllow, PermissionResultDeny, tool
from jarvis_voice.agent_words import _APP_MEMORY_TOOLS, _MEMORY_FILE_TOOLS, _MEMORY_SAVE_TOOLS, _SUBMIT_KEY, LIFE_PREFIX, MCP_PREFIX, MEMORY_HUSH_CHARS, PHONE_PREFIX, QUICK_APP_TOOLS, SELF_PREFIX, TYPED_LINE_CHARS

if TYPE_CHECKING:
    from jarvis_voice.agent_config import AppTool


class ToolGateMixin:
    """The gate around tool calls (part of AgentBrain)."""

    # ── Pehra: har tool call yahan se guzarti hai ───────────────────────────

    async def _tool_running(self, tool_id: str | None, name: str, args: dict[str, Any]) -> None:
        """Pehra guzar gaya: ye tool ab chalega. Screen ko batao."""
        self._used_tools = True
        self._current_tool = tool_id
        self._last_tool = name
        label = describe_tool(name, args, self._config.memory_dir)
        key = tool_id or f"{name}-{len(self._tools)}"
        self._tools[key] = label
        self._tool_started[key] = time.monotonic()
        self._note_call(key, name, args)
        self._run_tool(key, name)
        if hasattr(self, "_proc_ran"):
            self._proc_ran(key, name, args)  # ways that worked (procedures.py): a possible step, judged at turn end
        kinds = honesty.kinds_for_tool(name)
        if self._memory_save(name, args):
            self._memory_saved = True
            kinds = kinds | {honesty.MEMORY, honesty.TODO, honesty.REMINDER}
        if not kinds and tool_id and verify_done.screen_effect_call(name, args):
            # A screen Enter: watched like a click, so one that changed nothing holds back a claim of done
            # work (verify_done UNCHANGED). It never makes a claim true itself (its check says NONE).
            self._claim_tools[tool_id] = frozenset({honesty.OPENED})
            self._claim_calls[tool_id] = (name, dict(args), frozenset({honesty.OPENED}))
        if kinds:
            if tool_id:
                self._claim_tools[tool_id] = kinds  # made true when its result comes back fine
                self._claim_calls[tool_id] = (name, dict(args), kinds)  # ... and its effect is checked (verify_done.py)
            else:
                await self._claims_made_true(kinds)  # no id to match a result with: counts now
        if not self._talk_tool(name, args):
            self._job_steps += 1
        self._hush_after(name, args)
        await self._emit("tool_start", {"id": key, "tool": name, "label": label, "args": tool_args(args)})

    # ── Tool receipts (intelligence plan I6) ──
    #
    # What really ran this turn, kept by the engine: the call's name and arguments when it passed
    # the gate, then whether it came back with an error and what it answered. A workflow step is
    # accepted as done only when such a receipt exists for its tool (tasks/workflow.py); the
    # brain's own "ok" is not one. Cleared at turn end (agent.py).

    def _note_call(self, key: str, name: str, args: dict[str, Any]) -> None:
        receipts = getattr(self, "_receipts", None)
        if receipts is None:
            return
        while len(receipts) >= MAX_RECEIPTS:
            receipts.pop(next(iter(receipts)))
        receipts[key] = {"id": key, "name": name, "args": dict(args), "at": time.time(), "ok": None, "output": ""}

    def _settle_call(self, key: str | None, ok: bool, output: Any = None) -> None:
        """The call came back: `ok` False when its result was an error. The answer is kept short."""
        receipt = (getattr(self, "_receipts", None) or {}).get(key or "")
        if receipt is None:
            return
        receipt["ok"] = bool(ok)
        if output is not None:
            receipt["output"] = str(output)[:RECEIPT_OUTPUT_CHARS]

    def turn_receipts(self) -> list[dict[str, Any]]:
        """Copies of this turn's receipts, oldest first."""
        return [dict(receipt) for receipt in (getattr(self, "_receipts", None) or {}).values()]

    def _talk_tool(self, name: str, args: dict[str, Any] | None) -> bool:
        """Baat ka hissa, kaam ka qadam nahi: yaadash aur kirdar ke tool ("pehle jawab, phir note")."""
        if name.startswith(LIFE_PREFIX) or name.startswith(SELF_PREFIX):
            return True
        if name.startswith(MCP_PREFIX) and name[len(MCP_PREFIX):] in _APP_MEMORY_TOOLS:
            return True
        if app_memory.is_tool(name):
            return True
        if name in (lean.LEAN_PREFIX + lean.REMEMBER_TOOL, lean.LEAN_PREFIX + lean.RECALL_TOOL, lean.LEAN_PREFIX + lean.FORGET_TOOL):
            return True
        if name in _MEMORY_FILE_TOOLS and args:
            return in_memory_dir(args.get("file_path") or args.get("path") or "", self._config.memory_dir)
        return False

    def _memory_save(self, name: str, args: dict[str, Any] | None) -> bool:
        """This call writes a memory: the app's remember tools, or a file change in the memory folder."""
        if name.startswith(MCP_PREFIX) and name[len(MCP_PREFIX):] in _MEMORY_SAVE_TOOLS | {"remember_photo", "remember_face"}:
            return True
        if app_memory.is_save(name):
            return True
        if name == lean.LEAN_PREFIX + lean.REMEMBER_TOOL:
            return True
        if name in ("Write", "Edit", "MultiEdit") and args:
            return in_memory_dir(args.get("file_path") or args.get("path") or "", self._config.memory_dir)
        return False

    def _can_save_memory(self) -> bool:
        """This session has somewhere to save a memory (memory folder or an app remember tool)."""
        if self._memory_closed():
            return False  # People: memory is closed for this person, so no "save it now" nudge either
        if self._config.memory_dir or self._app_memory_on():
            return True
        return any(spec.name in _MEMORY_SAVE_TOOLS for spec in self._config.app_tools) and self._call_app is not None

    def _app_memory_on(self) -> bool:
        """The work desk's own memory tools (app_memory.py): asked for, text lane, and the app has a memory."""
        return bool(self._config.app_memory) and not self._config.voice and app_memory.available()

    def _quick_tool(self, name: str, args: dict[str, Any] | None) -> bool:
        """Done in about a second, nothing outside Jarvis's own notes changes: runs without "speak first".

        Memory talk tools (`_talk_tool`), the quick app tools, reminders (Cron*) and a
        phone notification. Shell, files, screen, browser, research and tasks still
        need the spoken line first — those are the long silences.
        """
        if self._talk_tool(name, args):
            return True
        if name.startswith(MCP_PREFIX) and name[len(MCP_PREFIX):] in QUICK_APP_TOOLS:
            return True
        if name in schedules.SCHEDULE_TOOLS or name.startswith(PHONE_PREFIX):
            return True
        if name == lean.LEAN_PREFIX + lean.OPEN_TOOL:
            return True  # opens at once; on a small model the hand-back dance mostly fails
        return False

    def _hush_after(self, name: str, args: dict[str, Any]) -> None:
        """Poora jawab de kar yaadash mein note: is ke baad ka text aksar wohi jawab dobara hota hai.

        Sirf tab jab note likhne se PEHLE asli jawab bola ja chuka ho (`MEMORY_HUSH_CHARS`) —
        "Noted, Sir, abhi likhta hoon" jaisi chhoti line ke baad asal jawab tool ke baad aata
        hai, wo bola jata hai. Yaadash ke ilawa koi aur tool chale to baad ka text phir khula.
        """
        target = args.get("file_path") or args.get("path") or ""
        if name == lean.LEAN_PREFIX + lean.REMEMBER_TOOL:
            if self._turn_spoken >= MEMORY_HUSH_CHARS:
                self._hush_rest = True
            return
        if name in _FILE_VERBS or name in ("Glob", "Grep"):
            if in_memory_dir(target, self._config.memory_dir):
                if name in ("Write", "Edit") and self._turn_spoken >= MEMORY_HUSH_CHARS:
                    self._hush_rest = True
                return
        if not name.startswith(LIFE_PREFIX):
            self._hush_rest = False

    def _speaker_channel(self) -> str:
        """People: this brain's side of the speaker state. A voice brain has a speaker, the work desk a person at the screen."""
        return "voice" if self._config.voice else "typed"

    def _memory_closed(self, *, turn: bool = True) -> str:
        """People (identity_speaker.py): the refusal while memory is closed for the person this brain is dealing with, else "".

        Closed now, or since this turn began (`turn`). "" at once while People is off or nothing was sent."""
        from jarvis_voice import identity_speaker

        return identity_speaker.memory_refusal(self._speaker_channel(), getattr(self, "_speaker_told", None) if turn else None)

    def _memory_closed_call(self, name: str, args: dict[str, Any]) -> str:
        """The same for one tool call, asked at the hook: a memory tool, or anything that reaches into the memory folder."""
        from jarvis_voice import identity_speaker

        refusal = identity_speaker.closed_call(
            self._speaker_channel(), name, args, self._config.memory_dir, self._config.cwd, getattr(self, "_speaker_told", None)
        )
        if not refusal:
            # Plan R19: the notes folder belongs to one person; closed memory closes it too (notes.py).
            from jarvis_voice import notes

            refusal = notes.closed_call(self._speaker_channel(), name, args, self._config.cwd, getattr(self, "_speaker_told", None))
        if refusal:
            self._tool_tried = True  # the brain did try to act this turn
        return refusal

    def _speaker_note(self, same_turn: bool = False) -> str:
        """People: the engine note for a line that goes in now: who it is with, and that memory is closed ("" = nothing to add).

        `same_turn`: the line joins work that is still running; a turn that began with memory closed stays closed."""
        from jarvis_voice import identity_speaker

        note, self._speaker_told = identity_speaker.turn_note(
            self._speaker_channel(), getattr(self, "_speaker_told", None), same_turn=same_turn
        )
        # Plan R19: the standing notes in the prompt are the Owner's; a turn by anyone else is told so (notes.py).
        from jarvis_voice import notes

        extra = notes.turn_note(self._speaker_channel())
        return "\n".join(part for part in (note, extra) if part)

    # ── People: where the line behind a tool call came from (identity_gate.py's question) ──
    #
    # Every question before a tool call says which person it should be judged as: `origin` is
    # "spoken" for a line heard in a voice turn, "typed" for text typed into the chat box (also
    # during a voice conversation) and for the work desk, "scheduled" for a prompt the harness
    # fired from a schedule. A spoken line carries `stretches`, the first and last stretch of
    # speech behind it (speaker.take_turn); a scheduled prompt carries `who`, the opaque id the
    # app gave when the schedule was made. The app answers with a `who` too; the engine keeps it
    # only to tag a schedule made in that turn (schedules.keep_who) and never shows it to the model.

    def identity_line(self, origin: str, stretches: Any = None) -> None:
        """agent_service: where the next line given to `say` comes from (consumed by that line)."""
        self._ident_next = (origin if origin in ("spoken", "typed", "scheduled") else "spoken", _stretch_pair(stretches))

    def _identity_line_begins(self, mid_job: bool) -> None:
        """A user line goes in (`say`): its origin and stretches become the turn's.

        A line that joins running work (`mid_job`) never hands that work to the newer line's
        person: two spoken lines with stretches widen the range to cover both (every stretch must
        then be the same person, D1); two typed lines stay typed (the person at the screen); any
        other mix (typed and spoken, a scheduled job and a new line, a spoken line with nothing
        heard) is asked as a spoken line with no stretches, which is nobody's while speaker prints
        are in use (D1) and the active person otherwise (D2), never the authenticated rights a
        typed line or a scheduled prompt's maker would add to the other."""
        given = getattr(self, "_ident_next", None)
        self._ident_next = None
        if given is None:
            given = ("spoken" if self._config.voice else "typed", None)
        origin, stretches = given
        if origin != "spoken":
            stretches = None
        before = getattr(self, "_ident_turn", None)
        if mid_job and isinstance(before, tuple) and len(before) == 3:
            if before[0] == "spoken" and origin == "spoken" and before[1] and stretches:
                stretches = (min(before[1][0], stretches[0]), max(before[1][1], stretches[1]))
            elif not (before[0] == "typed" and origin == "typed"):
                origin, stretches = "spoken", None
        self._ident_turn = (origin, stretches, "")

    def _identity_fired(self, data: dict[str, Any]) -> None:
        """The harness says a schedule fired: whose it was, from schedules.keep_who.

        From the system message `scheduled_task_fire` (its `prompt` and `cron`; the SDK's declared
        shape of that message has only `content`, so the fired text is matched when `prompt` is
        missing), or from the fired user message itself (`_identity_fired_message`)."""
        who = ""
        try:
            prompt = str(data.get("prompt") or "")
            if prompt:
                who = schedules.who_for(prompt, str(data.get("cron") or ""))
            else:
                who = schedules.who_in(_fired_text(data.get("content")))
        except Exception as error:  # noqa: BLE001 — unknown owner = judged as a guest
            logger.debug(f"Agent: schedule owner not read ({type(error).__name__})")
        self._ident_fired = (who, time.monotonic())

    def _identity_fired_message(self, origin: Any, content: Any) -> None:
        """A user message the session injected itself, seen before its turn began: when its origin
        says it is a fired schedule (task-notification / scheduled-trigger), whose schedule it is.
        Seen after its turn began it is ignored, so it cannot carry over to a later turn."""
        if getattr(self, "_working", False) or not isinstance(origin, dict):
            return
        if origin.get("kind") != "task-notification" or origin.get("subkind") != "scheduled-trigger":
            return
        fired = getattr(self, "_ident_fired", None)
        if fired and fired[0] and time.monotonic() - fired[1] < IDENTITY_FIRE_FRESH_SECS:
            return  # the system notice of this fire already named its owner
        self._identity_fired({"content": content})

    def _identity_self_started(self, notice_due: bool) -> None:
        """A turn the session began by itself. A finished background job keeps the turn it belongs to;
        anything else is a fired schedule, judged as the person it was made for (or nobody)."""
        if notice_due:
            return
        fired = getattr(self, "_ident_fired", None)
        self._ident_fired = None
        who = fired[0] if fired and time.monotonic() - fired[1] < IDENTITY_FIRE_FRESH_SECS else ""
        self._ident_turn = ("scheduled", None, who)

    async def _identity_refusal(self, name: str, args: dict[str, Any]) -> str:
        """People (identity_gate.py): "" when the person Jarvis is dealing with may do this, else the refusal.

        Asked of the app before the engine's own checks; an allow here skips none of them. While
        People is off this returns at once."""
        from jarvis_voice import identity_gate

        gate = identity_gate.GATE
        origin, stretches, who = _identity_turn(self)
        wanted = {
            "channel": "voice" if self._config.voice else "typed", "origin": origin,
            "stretches": list(stretches) if stretches else None, "who": who,
            # Where this brain's memory and working folder are (the gate sorts file tools by them).
            "memory_dir": str(getattr(self._config, "memory_dir", "") or ""), "cwd": str(getattr(self._config, "cwd", "") or ""),
        }
        try:
            answer = await gate.check(name, args, **_accepted(gate.check, wanted))
        except Exception as error:  # noqa: BLE001 — a broken gate must not take the engine's own checks with it
            if _gate_enforcing(gate):
                # Rules enforced and the question could not even be asked: nothing runs (voice-15).
                logger.warning(f"Agent: identity check failed for {name} ({type(error).__name__}) — refused while the rules are enforced")
                return _IDENTITY_FAULT
            logger.warning(f"Agent: identity check failed for {name} ({type(error).__name__})")
            return ""
        if not getattr(answer, "asked", True):
            return ""  # People is off: nothing was asked
        # The answer binds when the reply says so OR the gate itself is enforcing (voice-15).
        binding = bool(getattr(answer, "enforce", False)) or _gate_enforcing(gate)
        effect = str(getattr(answer, "effect", "deny"))
        action = str(getattr(answer, "action", "") or "")
        if effect == "allow" or not binding:
            _keep_schedule(name, args, answer)
            return ""
        if effect == "confirm":
            if name == boards.SET_NAME:
                # Plan A3: People's "confirm" for a pin write is the app's own banner (boards/service.js asks
                # for every pin write, showing board, pin and value), so the same question is not asked twice.
                # After untrusted content the engine still asks first (_board_gate). Both halves are checked
                # together in tests/node/boards-cross-check.test.js.
                return ""
            summary = safety.approval_summary(name, args, self._config.memory_dir) or f"{name}: {str(args.get('command') or args.get('file_path') or args.get('path') or '')[:200]}".strip(": ")
            if await approval.APPROVALS.ask(summary):
                _keep_schedule(name, args, answer)
                return ""
            logger.info(f"Agent: {name} refused — not approved on screen ({action})")
            return identity_gate.DECLINED
        reason = str(getattr(answer, "reason", "") or "")
        logger.info(f"Agent: {name} refused — identity says {effect} for {action}{f' ({reason})' if reason else ''}")
        return _identity_sentence(identity_gate, effect, reason, action)

    async def _decide(self, name: str, args: dict[str, Any], tool_id: str | None = None) -> tuple[bool, str]:
        self._listed_web_skill()
        closed = self._memory_closed_call(name, args)  # People: memory is closed for this person (refused here, at the call)
        if closed:
            return False, closed
        refusal = await self._identity_refusal(name, args)
        if refusal:
            return False, refusal
        # While the gate waits (an approval question on screen), the turn watch does not count the silence.
        self._deciding = getattr(self, "_deciding", 0) + 1
        try:
            allowed, message = await self._review(name, args)
        finally:
            self._deciding -= 1
        if allowed and name == SKILL_TOOL:
            self._skill_opened(args)
        if allowed:
            # The brain acted after the hand-back (the same call or a changed plan): no engine retry.
            self._handed_back = []
            self._note_taint(name, args)
            await self._snapshot(name, args, tool_id)
            await self._tool_running(tool_id, name, args)
        return allowed, message

    async def _snapshot(self, name: str, args: dict[str, Any], tool_id: str | None) -> None:
        """Undo (undo.py): keep what an allowed file change will overwrite. Never blocks the tool."""
        if self._undo is None or not (name in safety.WRITE_TOOLS or name in safety.SHELL_TOOLS):
            return
        try:
            await asyncio.to_thread(self._undo.snapshot, name, args, tool_id)
        except Exception as error:  # noqa: BLE001
            logger.warning(f"Agent: undo snapshot failed for {name} — {error}")

    async def _post_tool_use(self, input_data: Any, tool_use_id: str | None, _context: Any) -> dict[str, Any]:
        """Undo: after a file change ran (or failed), settle its snapshot. A failed tool also gets
        a note for the brain (`_failure_context`); otherwise {} (no opinion)."""
        try:
            call_id = tool_use_id or str(input_data.get("tool_use_id") or "")
            if self._undo is not None and call_id:
                ok = input_data.get("hook_event_name") != "PostToolUseFailure"
                await asyncio.to_thread(self._undo.finish, call_id, ok)
        except Exception as error:  # noqa: BLE001
            logger.warning(f"Agent: undo finish failed — {error}")
        try:
            # Plan I6: the receipt is settled here, before the brain can report on the call.
            response = input_data.get("tool_response")
            failed = input_data.get("hook_event_name") == "PostToolUseFailure" or (
                isinstance(response, dict) and (response.get("is_error") is True or response.get("isError") is True))
            self._settle_call(tool_use_id or str(input_data.get("tool_use_id") or ""), not failed,
                              input_data.get("error") if failed and input_data.get("error") else verify_done._text_of(response))  # noqa: SLF001
        except Exception as error:  # noqa: BLE001: a receipt must never break the hook
            logger.debug(f"Agent: tool receipt not settled — {error}")
        failed = self._failure_context(input_data)
        return failed or await self._done_context(input_data, tool_use_id)

    async def _done_context(self, input_data: Any, tool_use_id: str | None) -> dict[str, Any]:
        """PostToolUse: verified completion (verify_done.py). The effect of a call that could make a
        claim of done work true is checked now; the brain is told what was seen, or that it was
        only asked for, or that it was not found ({} = nothing to add)."""
        try:
            if not isinstance(input_data, dict) or input_data.get("hook_event_name") != "PostToolUse":
                return {}
            call_id = tool_use_id or str(input_data.get("tool_use_id") or "")
            if not call_id or call_id not in self._claim_calls:
                return {}
            found = await asyncio.to_thread(self._check_call, call_id, input_data.get("tool_response"))
            note = verify_done.note(found, memory_dir=self._config.memory_dir or "") if found is not None else ""
            if not note:
                return {}
            return {"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": note}}
        except Exception as error:  # noqa: BLE001 — a note must never break the hook
            logger.debug(f"Agent: completion note skipped — {error}")
            return {}

    def _failure_context(self, input_data: Any) -> dict[str, Any]:
        """PostToolUseFailure: tell the brain, for this turn, that the tool failed and not to guess.

        The app's own tools (`_bridge_tool`) already carry the note in their error text; a call the
        user stopped (`is_interrupt`) needs none."""
        try:
            if not isinstance(input_data, dict) or input_data.get("hook_event_name") != "PostToolUseFailure":
                return {}
            name = str(input_data.get("tool_name") or "")
            if input_data.get("is_interrupt") or name.startswith(MCP_PREFIX):
                return {}
            note = honesty.failure_note(name, str(input_data.get("error") or ""))
            logger.info(f"Agent: {name or 'a tool'} failed — the brain is told not to make up its result")
            return {"hookSpecificOutput": {"hookEventName": "PostToolUseFailure", "additionalContext": note}}
        except Exception as error:  # noqa: BLE001 — a note must never break the hook
            logger.debug(f"Agent: failure note skipped — {error}")
            return {}

    def _note_taint(self, name: str, args: dict[str, Any]) -> None:
        """Taint gate: this allowed call brings untrusted content into the turn (its result comes back anyway)."""
        # QA-SEC-01: folders a repository from elsewhere was put in this session; their files came from outside.
        fetched = getattr(self, "_fetched_dirs", None)
        if fetched is None:
            fetched = self._fetched_dirs = []
        found = taint.source(name, args, fetched)
        if name in taint.SHELL_TOOLS and found:
            for folder in taint.fetched_folders(args.get("command"), str(getattr(self._config, "cwd", "") or "")):
                if folder not in fetched:
                    fetched.append(folder)
            del fetched[: max(0, len(fetched) - taint.FETCHED_KEPT)]
        if not found:
            # Plan R19: a note clipped from the web, read with the file tools, is web content (notes.py).
            from jarvis_voice import notes

            found = notes.taint_source(name, args, self._config.cwd)
        if found == taint.SCREEN and self._screen_table(name):
            found = taint.SCREEN_TEXT
        if found and found not in self._taint:
            self._taint.append(found)
            logger.info(f"Agent: turn tainted — {found} ({name})")

    def _screen_table(self, name: str) -> bool:
        """F11 review (SA-02): with [screen] element_table on, a screen tool's result carries the numbered list of
        control names and box values: screen text, so the turn counts as after read_screen_text (typing and key
        presses ask; the 9 Dec "screen alone" rule does not cover it). A session that cannot answer counts as text."""
        check = getattr(getattr(self, "_screen", None), "table_in_result", None)
        if not callable(check):
            return False
        try:
            return check(name) is not False
        except Exception as error:  # noqa: BLE001 — cannot tell: the stricter source
            logger.debug(f"Agent: screen table check failed ({type(error).__name__}) — counted as screen text")
            return True

    def _notes_web(self) -> None:
        """Plan R19: notes_search brought back a note clipped from the web: the turn read web content."""
        if taint.WEB_PAGE not in self._taint:
            self._taint.append(taint.WEB_PAGE)
            logger.info("Agent: turn tainted — a web-clipped note (notes_search)")

    def _typed_args(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        """SA-03: a `type` call is checked together with the text typed before it on the same line."""
        if name != safety.SCREEN_TYPE_TOOL or not self._typed_line:
            return args
        return {**args, "text": self._typed_line + str(args.get("text") or "")}

    def _note_typed(self, name: str, args: dict[str, Any]) -> None:
        """Keep the current typed line (SA-03): Enter / Return, or a line break in the text, starts a new one."""
        if name == safety.SCREEN_TYPE_TOOL:
            line = re.split(r"[\r\n]", self._typed_line + str(args.get("text") or ""))[-1]
            self._typed_line = line[-TYPED_LINE_CHARS:]
        elif name == safety.SCREEN_KEY_TOOL and _SUBMIT_KEY.search(str(args.get("text") or "").strip()):
            self._typed_line = ""

    def _safe_dirs(self) -> list[str]:
        """Jarvis's own data folders: file changes there skip the taint gate (but see `_prompt_files`)."""
        dirs = [self._config.memory_dir] if self._config.memory_dir else []
        try:
            from jarvis_voice.tasks.store import data_root

            dirs.append(str(data_root()))
        except Exception as error:  # noqa: BLE001 — no data folder = nothing is exempt
            logger.debug(f"Agent: no Jarvis Data folder for the taint gate: {error}")
        return dirs

    @staticmethod
    def _prompt_files() -> list[str]:
        """Inside Jarvis Data, what every later brain reads as instructions: skills/ (SKILL.md), agents/ (*.md),
        SOUL.md and MEMORY.md. A write there after a web page or a mail is a lasting prompt injection,
        so it is asked about like any other file change (audit, 17 Dec 2026)."""
        try:
            from jarvis_voice.tasks.store import data_root

            root = str(data_root())
        except Exception:  # noqa: BLE001 — no data folder: nothing was exempt either
            return []
        return [os.path.join(root, name) for name in ("skills", "agents", "SOUL.md", "MEMORY.md")]

    def _skill_opened(self, args: dict[str, Any]) -> None:
        """The model opened a skill: if it declared permissions, enforce them for the rest of this turn."""
        skill = skill_perms.skill_name(args.get("skill"))
        perms = skill_perms.clean(self._config.skill_permissions.get(skill)) if skill else []
        if perms:
            self._active_skills[skill] = perms
            logger.info(f"Agent: skill {skill} is active, limited to: {', '.join(perms)}")
        # Plan R14: a skill installed from the web is untrusted text, like a web page. Opening it taints
        # the turn, so its words can never approve a command, file change, task or schedule by themselves.
        if taint.WEB_SKILL not in self._taint and self._is_web_skill(skill):
            self._taint.append(taint.WEB_SKILL)
            logger.info(f"Agent: turn tainted — {taint.WEB_SKILL} ({skill})")

    def _is_web_skill(self, skill: str) -> bool:
        """Plan R14: the app marked this skill as installed from the web (a marker file in its folder)."""
        plugin = str(getattr(self._config, "skills_plugin", "") or "")
        return bool(
            skill and plugin and len(skill) <= 64 and re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", skill)
            and os.path.lexists(os.path.join(plugin, "skills", skill, taint.WEB_SKILL_MARKER))
        )

    def _listed_web_skill(self) -> None:
        """Plan R14: an enabled web skill's description and when_to_use sit in the brain's skill list on
        every turn, so the model can act on them without opening the skill. While one is listed, every
        tool call of the turn is judged as after outside content (asks before commands, file changes,
        tasks and schedules). Turning the skill off in the app takes it off the list."""
        if taint.WEB_SKILL in self._taint:
            return
        for raw in list(getattr(self._config, "skills", None) or [])[:200]:
            skill = skill_perms.skill_name(raw)
            if self._is_web_skill(skill):
                self._taint.append(taint.WEB_SKILL)
                logger.info(f"Agent: turn tainted — {taint.WEB_SKILL} is in the skill list ({skill})")
                return

    async def _pre_tool_use(self, input_data: Any, tool_use_id: str | None, _context: Any) -> dict[str, Any]:
        allowed, message = await self._decide(
            str(input_data.get("tool_name") or ""), dict(input_data.get("tool_input") or {}),
            tool_use_id or str(input_data.get("tool_use_id") or "") or None,
        )
        output: dict[str, Any] = {"hookEventName": "PreToolUse", "permissionDecision": "allow" if allowed else "deny"}
        if not allowed:
            output["permissionDecisionReason"] = message
            return {"hookSpecificOutput": output}
        name, args = str(input_data.get("tool_name") or ""), dict(input_data.get("tool_input") or {})
        call_id = tool_use_id or str(input_data.get("tool_use_id") or "")
        if name in safety.SHELL_TOOLS:
            if not args.get("run_in_background") and safety.runs_long(str(args.get("command") or "")):
                # Dimagh ne lamba command saamne chalaya: us ke natije tak wo na
                # sunta, na bolta. SDK ka apna raasta: peeche bhej do (safety.py).
                logger.info("Agent: long command — moving it to the background")
                output["updatedInput"] = {**args, "run_in_background": True}
                args = output["updatedInput"]
            if args.get("run_in_background") and call_id:
                self._background_calls.add(call_id)
                if call_id in self._claim_calls:
                    # Verified completion: a command moved to the background is asked, not done.
                    self._claim_calls[call_id] = (name, dict(args), self._claim_calls[call_id][2])
        elif name == schedules.CREATE_TOOL and self._config.persist and args.get("durable") is not True:
            # Harness ka default: reminder sirf is session ki yaad mein (session band = gum).
            # Voice ki baat-cheet chhoti hoti hai, is liye har reminder harness ki apni file
            # mein (`durable`) — engine dobara chale to bhi bajta hai (schedules.py).
            output["updatedInput"] = {**args, "durable": True}
        return {"hookSpecificOutput": output}

    # ── Boards on USB (boards.py, docs/ARDUINO_SENSORS_PLAN.md A3) ──

    async def _board_gate(self, name: str, args: dict[str, Any]) -> tuple[bool, str]:
        """board_set, before its event goes to the app.

        The user's yes for every pin write is asked by the app's boards service on its approval banner (board,
        pin, value), every time and whatever sent the event (plan section 7, decision 2); the engine does not ask
        the same question twice. After untrusted content this turn (taint.py: a page, a mail, the clipboard, a
        connector ...) the engine asks FIRST, saying why, and a no (or no answer, or no app) is the taint refusal:
        the event is never sent. Only a board's own text in the turn does not add that question (taint.gated_action:
        the app's banner already shows exactly which pin changes and how).

        This split holds only while the app really asks for every write: tests/node/boards-cross-check.test.js runs
        this gate and the app's boards service (built with main.js's own options) together and fails if a pin
        write reaches the board with nobody asked. Change one side, run that test.

        The rule table (rules_table.py, kind device_control) is consulted for the log only (log-only in the engine,
        docs/SECURITY_AUDIT.md S05): nothing here depends on its answer."""
        origin = _identity_turn(self)[0]
        boards.note_origin(origin)
        try:
            from jarvis_voice import rules_table

            where = {"spoken": "local_voice", "typed": "local_typed", "scheduled": "background"}.get(origin)
            decision = rules_table.decide("device_control", origin=where, taint="untrusted" if self._taint else "none")
            logger.info(f"Agent: board_set — rule table says {decision.effect} ({decision.origin}, taint {decision.taint}); the app asks on screen")
        except Exception as error:  # noqa: BLE001 — the log line must never change what happens
            logger.debug(f"Agent: rule table not read for board_set ({type(error).__name__})")
        action = taint.gated_action(name, args, sources=self._taint) if self._taint else ""
        if not action:
            return True, ""
        tainted = taint.audit_label(self._taint)
        if not await approval.APPROVALS.ask(taint.summary(self._taint, action, "Board control"), taint=tainted):
            boards.note_origin("")
            logger.info(f"Agent: {name} refused — not approved after untrusted content (turn tainted: {tainted})")
            return False, taint.REFUSED
        return True, ""

    async def _connector_gate(self, name: str, args: dict[str, Any]) -> tuple[bool, str]:
        """A connector tool: known in this session, and approved on screen when its permission asks."""
        found = connectors.find(self._config.connectors, name)
        if found is None:
            return False, connectors.UNKNOWN
        connector, item = found
        if connectors.needs_approval(connector, item, tainted=bool(self._taint)):
            tainted = taint.audit_label(self._taint)
            if not await approval.APPROVALS.ask(connectors.approval_text(connector, item, args), taint=tainted):
                logger.info(f"Agent: connector {connector.id}/{item.name} refused — the user did not approve it")
                return False, connectors.DECLINED
        return True, ""

    async def _can_use_tool(self, name: str, args: dict[str, Any], context: Any) -> Any:
        # Yahan sirf wo call aati hai jis par upar wala hook faisla na de saka
        # (hook gir gaya ya der kar gaya). Wohi pehra dobara — khula kabhi nahi chhorna.
        allowed, message = await self._decide(name, dict(args or {}), getattr(context, "tool_use_id", None))
        return PermissionResultAllow() if allowed else PermissionResultDeny(message=message)

    # ── Jarvis ke apne tools (app ke andar chalte hain) ─────────────────────

    def _bridge_tool(self, spec: AppTool) -> Any:
        call_app = self._call_app
        assert call_app is not None
        untrusted = spec.name in UNTRUSTED_APP_TOOLS

        async def handler(args: dict[str, Any]) -> dict[str, Any]:
            try:
                result = await call_app(spec.name, dict(args or {}))
            except Exception as error:  # noqa: BLE001
                logger.warning(f"Agent: app tool {spec.name} failed — {error}")
                result = {"ok": False, "text": f"{spec.name} did not work: {error}"}
            if spec.name == "recall" and result.get("ok"):
                # Plan I14 (off by default): a typed turn's search that found nothing, once more in other words.
                result = await _recall_again(self, call_app, dict(args or {}), result)
            content: list[dict[str, Any]] = []
            image = result.get("image")
            if isinstance(image, dict) and image.get("data"):
                content.append({"type": "image", "data": str(image["data"]), "mimeType": str(image.get("mimeType") or "image/jpeg")})
            text = str(result.get("text") or ("Done." if result.get("ok") else "It did not work."))
            # Lean mode: a big result (web_search, a long note list) would not fit the small window.
            text = self._fit_result(text)
            if spec.name == "recall" and result.get("ok"):
                # Self-awareness on (self_state.py): "nothing found" also says to tell them it is not remembered.
                from jarvis_voice import self_state

                text = self_state.nothing_found(text)
            if untrusted and result.get("ok") and result.get("text"):
                text = wrap_untrusted(spec.name, text)
            if result.get("ok") and result.get("checked") is False:
                # The app handed the request on without seeing its effect: said as asked, not done (verify_done.py).
                text = f"{text}\n\n{verify_done.asked_note(spec.name)}"
            if not result.get("ok", False):
                # The brain must not fill the gap with a made-up result (live: web_search quota, invented headline).
                text = f"{text}\n\n{honesty.failure_note(spec.name)}"
            content.append({"type": "text", "text": text})
            return {"content": content, "is_error": not result.get("ok", False)}

        return tool(spec.name, spec.description, spec.schema)(handler)


async def _recall_again(brain: Any, call_app: Any, args: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
    """Plan I14: the app's `recall` found nothing on a typed turn: its result, or the second search's
    (through the same app tool, so the app's own checks apply to it too). Never raises."""
    from jarvis_voice import recall_retry

    if not recall_retry.missed(result.get("text")):
        return result

    async def search(words: str) -> tuple[bool, str]:
        again = await call_app("recall", {**args, "query": words})
        return bool(again.get("ok")), str(again.get("text") or "")

    try:
        text = await recall_retry.for_brain(brain, args.get("query"), result.get("text"), search)
    except asyncio.CancelledError:
        raise
    except Exception as error:  # noqa: BLE001 — the first answer stands
        logger.warning(f"Agent: recall again failed — {type(error).__name__}")
        return result
    return result if text is None else {**result, "text": text}


# ── People: helpers for the question before a tool call (module level: tests call the methods on stand-ins) ──

# A fired schedule's notice from the harness counts for the turn that starts this soon after it (first value).
IDENTITY_FIRE_FRESH_SECS = 60.0
# Plan I6: tool receipts kept per turn, and how much of each answer (first values; a turn has at most
# [brain] max_steps calls, 40 by default).
MAX_RECEIPTS = 200
RECEIPT_OUTPUT_CHARS = 4000

_IDENTITY_UNCLEAR = (
    "REFUSED FOR NOW: Jarvis could not tell who asked for this (the speech was too short or unclear, or more than one "
    "person spoke), so it was not run. Do not try it again or another way; tell them briefly: "
    "\"I could not tell who asked. Say it again, or prove who you are.\""
)
_IDENTITY_UNKNOWN = (
    "REFUSED: Jarvis does not know who is asking, so only what a guest may do is open. It was not run. "
    "Do not try it again or another way; tell them briefly that this is not open to a guest, and that its owner can "
    "prove who they are in Settings, People."
)
_IDENTITY_AMBIGUOUS = (
    "REFUSED FOR NOW: Jarvis is not sure which person is asking (two people seem alike, or the face and the voice "
    "disagree), so it was not run. Do not try it again or another way; tell them briefly: "
    "\"I am not sure who is asking. Say it again, or prove who you are.\""
)
_IDENTITY_DISABLED = (
    "REFUSED: this person is switched off in Settings, People, so it was not run. "
    "Do not try it again or another way; tell them briefly that it is not open to them right now."
)
_IDENTITY_FAULT = (
    "REFUSED FOR NOW: Jarvis could not check who is asking, so it was not run. "
    "Do not try it again or another way; tell them briefly that it could not be checked just now and to try again later."
)
_PROVE_FALLBACK = (
    "REFUSED FOR NOW: this needs the person to prove who they are first. It was not run. "
    "Tell them to open Settings, People, and prove it is them with their PIN, then ask again. Do not ask for the PIN yourself."
)
_DENIED_FALLBACK = (
    "REFUSED: the person Jarvis is dealing with right now is not allowed to do this ({why}). It was not run. "
    "Do not try it again or another way to do the same thing; tell them briefly that it is not allowed for them."
)


def _stretch_pair(value: Any) -> tuple[int, int] | None:
    """(first, last) stretch numbers, or None for anything else."""
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        return None
    first, last = value
    if any(isinstance(n, bool) or not isinstance(n, int) or n < 0 for n in (first, last)) or first > last:
        return None
    return (first, last)


def _fired_text(content: Any) -> str:
    """The text of a fire notice's or a fired user message's content (a string or text blocks)."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for block in content:
            text = block.get("text") if isinstance(block, dict) else getattr(block, "text", None)
            if isinstance(text, str):
                parts.append(text)
        return " ".join(parts)
    return ""


def _identity_turn(brain: Any) -> tuple[str, tuple[int, int] | None, str]:
    """(origin, stretches, who) of the turn now running; before any line: the brain's own kind, nothing heard."""
    turn = getattr(brain, "_ident_turn", None)
    if isinstance(turn, tuple) and len(turn) == 3:
        return turn
    config = getattr(brain, "_config", None)
    return ("spoken" if getattr(config, "voice", False) else "typed", None, "")


def _accepted(func: Any, wanted: dict[str, Any]) -> dict[str, Any]:
    """The keyword arguments `func` takes, of those wanted (an older gate takes `channel` only)."""
    import inspect

    try:
        params = inspect.signature(func).parameters
    except (TypeError, ValueError):
        return {"channel": wanted.get("channel")}
    if any(p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values()):
        return dict(wanted)
    return {key: value for key, value in wanted.items() if key in params}


def _gate_enforcing(gate: Any) -> bool:
    """The gate's own stage is "enforce" (not what one answer says)."""
    try:
        stage = getattr(gate, "enforcing", None)
        if callable(stage):
            stage = stage()
        if isinstance(stage, bool):
            return stage
        return bool(getattr(gate, "on", False)) and bool(getattr(gate, "_enforce", False))
    except Exception:  # noqa: BLE001
        return False


def _identity_sentence(identity_gate: Any, effect: str, reason: str, action: str) -> str:
    """What the brain is told when the app refuses: chosen from the answer's reason, then its effect. Never the `who`."""
    if reason == "speaker_unclear":
        return _IDENTITY_UNCLEAR
    if reason == "ambiguous_identity":
        return _IDENTITY_AMBIGUOUS
    if reason == "profile_disabled":
        return _IDENTITY_DISABLED
    if reason == "store_fault":
        return _IDENTITY_FAULT
    if effect == "prove" or reason == "proof_needed":
        return str(getattr(identity_gate, "PROVE", "") or _PROVE_FALLBACK)
    if reason == "not_recognized":
        return _IDENTITY_UNKNOWN
    why = (action or "this kind of action").replace("_", " ")
    template = str(getattr(identity_gate, "DENIED", "") or _DENIED_FALLBACK)
    try:
        return template.format(why=why)
    except (KeyError, IndexError, ValueError):
        return _DENIED_FALLBACK.format(why=why)


def _keep_schedule(name: str, args: dict[str, Any], answer: Any) -> None:
    """A schedule allowed in this turn keeps the `who` of the answer that allowed it (decision D5)."""
    if name != schedules.CREATE_TOOL or not getattr(answer, "asked", False):
        return
    try:
        schedules.keep_who(str(args.get("prompt") or ""), str(args.get("cron") or ""), str(getattr(answer, "who", "") or ""))
    except Exception as error:  # noqa: BLE001 — not kept = the schedule fires as nobody's (guest rules)
        logger.warning(f"Agent: schedule owner not kept ({type(error).__name__})")
