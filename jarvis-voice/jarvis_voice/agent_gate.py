"""Written from docs/cleanroom/agent-parts.md (clean-room, 24 Dec 2026).

`ToolGateMixin`: everything around one tool call.

- The SDK's hooks (`PreToolUse`, `PostToolUse` / `PostToolUseFailure`) and its `can_use_tool`
  fallback both go through one decision (`_decide`), and a failure to decide is never an allow.
- Before the engine's own safety review (`_review`, agent.py) come People's memory closure and
  identity check; an allow from People skips none of the engine's checks.
- A call that passed becomes a chat step, a receipt (plan I6) and claim bookkeeping for the honesty
  guard; its source of outside content taints the turn (later gated actions are asked about).
- Also here: the typed-line deny check (SA-03), skill permissions and web-skill taint, the board and
  connector questions, and the bridge that turns an app tool into an SDK tool (third-party text is
  wrapped as untrusted data, a failure carries the "do not make up the result" note).

The `who` People gives back is never shown to the model.
"""

from __future__ import annotations

import asyncio
import inspect
import os
import re
import time
from typing import Any

from loguru import logger

from jarvis_voice import honesty, safety, schedules, taint, verify_done
from jarvis_voice.agent_config import SKILL_TOOL, in_memory_dir
from jarvis_voice.agent_labels import UNTRUSTED_APP_TOOLS, describe_tool, tool_args, wrap_untrusted
from jarvis_voice.agent_words import (
    _APP_MEMORY_TOOLS, _MEMORY_FILE_TOOLS, _MEMORY_SAVE_TOOLS, _SUBMIT_KEY, LIFE_PREFIX, MCP_PREFIX, MEMORY_HUSH_CHARS,
    PHONE_PREFIX, QUICK_APP_TOOLS, SELF_PREFIX, TYPED_LINE_CHARS,
)

IDENTITY_FIRE_FRESH_SECS = 60.0
MAX_RECEIPTS = 200
RECEIPT_OUTPUT_CHARS = 4000

# People's refusals. "REFUSED FOR NOW:" = it may work once they say it again or prove who they are.
_IDENTITY_UNCLEAR = (
    "REFUSED FOR NOW: Jarvis could not tell who asked (the speech was too short or unclear, or more than "
    "one person spoke), so it was not run. Do not retry it or look for another way. Tell them briefly to "
    "say it again, or to prove who they are."
)
_IDENTITY_UNKNOWN = (
    "REFUSED: Jarvis does not know who is asking, so only guest actions are open, and this was not run. "
    "Tell them it is not open to a guest; the owner can prove who they are in Settings, People."
)
_IDENTITY_AMBIGUOUS = (
    "REFUSED FOR NOW: Jarvis is not sure which person this is (two people seem alike, or the face and "
    "the voice disagree), so it was not run. Ask them to say it again or to prove who they are."
)
_IDENTITY_DISABLED = (
    "REFUSED: this person is switched off in Settings, People, so this is not open to them right now."
)
_IDENTITY_FAULT = (
    "REFUSED FOR NOW: Jarvis could not check who is asking, so it was not run. Tell them to try again "
    "a little later."
)
_PROVE_FALLBACK = (
    "REFUSED FOR NOW: the person has to prove who they are before this can run. Tell them to open "
    "Settings, People, prove who they are with their PIN, and then ask again. Never ask for the PIN yourself."
)
_DENIED_FALLBACK = (
    "REFUSED: the person asking is not allowed to do this ({why}), so it was not run. Do not look for "
    "another way to do it."
)

_ORIGINS = ("spoken", "typed", "scheduled")
_TABLE_ORIGINS = {"spoken": "local_voice", "typed": "local_typed", "scheduled": "background"}
_BOARD_KIND = "Board control"
_SKILL_NAME = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_MAX_LISTED_SKILLS = 200
_LINE_BREAK = re.compile(r"[\r\n]")
_STOPPED = (
    "REFUSED: they pressed Stop, so this was not run. Do not try it again or another way; "
    "wait for what they say next."
)
_DECIDE_FAILED = (
    "REFUSED: the safety check for this call could not be finished, so it was not run. Tell them briefly."
)
# How long the look-up of a fetched name may take. A name not looked up in that time is refused
# (R4-URL-10): the look-up goes on in its thread, so the same call made again finds the answer.
URL_LOOKUP_SECS = 3.0
_PROXY_NAMES = ("https_proxy", "http_proxy", "all_proxy")
_MALFORMED = (
    "REFUSED: this tool call was malformed ({why}), so nothing was run. Make the call again through the "
    "tool interface with proper arguments, or tell them briefly that it could not be done."
)
# The one text a built-in tool cannot work without (any one of the names). A call where it is missing,
# empty or not a text is refused here: the safety review reads these fields as text, and a list or a
# number in their place must never be reviewed as one thing and run as another.
_NEEDED_TEXT = {
    **{name: ("command",) for name in safety.SHELL_TOOLS},
    **{name: ("file_path", "path", "notebook_path") for name in safety.WRITE_TOOLS},
    "Read": ("file_path", "path"),
    "WebFetch": ("url",),
}

# ── Module helpers ───────────────────────────────────────────────────────────


_NUMBER_TEXT = re.compile(r"^\s*-?\d+(?:\.\d+)?\s*$")


def _fits(value: Any, kind: str) -> bool:
    """Is the value of this basic JSON Schema type? A number or a yes/no written as text is taken, as
    the app's handlers take it; a text field takes only a text (the checks read it as one)."""
    if kind == "string":
        return isinstance(value, str)
    if kind == "boolean":
        return isinstance(value, bool) or (isinstance(value, str) and value.strip().lower() in ("true", "false"))
    if kind in ("number", "integer"):
        if isinstance(value, bool):
            return False
        if isinstance(value, str):
            return bool(_NUMBER_TEXT.match(value)) and (kind == "number" or float(value).is_integer())
        if isinstance(value, float):
            return value == value and abs(value) != float("inf") and (kind == "number" or value.is_integer())
        return isinstance(value, int)
    if kind == "array":
        return isinstance(value, list)
    if kind == "object":
        return isinstance(value, dict)
    if kind == "null":
        return value is None
    return True  # a type this check does not know is left to the tool


def _schema_fault(schema: dict, given: dict) -> str:
    """The first required field that is missing, or field of the wrong basic type, of an app tool call."""
    properties = schema.get("properties")
    properties = properties if isinstance(properties, dict) else {}
    required = schema.get("required")
    for field in required if isinstance(required, list) else ():
        if isinstance(field, str) and given.get(field) is None:
            return f'"{field[:40]}" is missing'
    for field, rule in properties.items():
        value = given.get(field)
        if value is None or not isinstance(rule, dict):
            continue
        kinds = rule.get("type")
        kinds = [kinds] if isinstance(kinds, str) else [k for k in kinds if isinstance(k, str)] if isinstance(kinds, list) else []
        if kinds and not any(_fits(value, kind.lower()) for kind in kinds):
            word = "text" if kinds == ["string"] else " or ".join(kinds)[:40]
            return f'"{str(field)[:40]}" has to be a {word}'
    return ""


def malformed_call(name: Any, args: Any, schemas: Any = None) -> str:
    """Why a tool call cannot be judged as it stands, or "" when its shape is fine.

    No tool name, arguments that are not an object, a built-in tool without its main text field, or
    an app tool (`mcp__jarvis__*`, schemas by bare name in `schemas`) with a required field missing
    or a field of the wrong basic type. `None` arguments count as none given (a tool that takes nothing)."""
    if not isinstance(name, str) or not name.strip():
        return "no tool was named"
    if args is not None and not isinstance(args, dict):
        return "its arguments are not an object"
    needed = _NEEDED_TEXT.get(name)
    if needed:
        given = args or {}
        if not any(isinstance(given.get(key), str) and given.get(key).strip() for key in needed):
            return f'"{needed[0]}" has to be a text'
        wrong = next((key for key in needed if given.get(key) is not None and not isinstance(given.get(key), str)), "")
        if wrong:
            return f'"{wrong}" has to be a text'
    if schemas and name.startswith(MCP_PREFIX):
        schema = schemas.get(name[len(MCP_PREFIX):])
        if isinstance(schema, dict):
            return _schema_fault(schema, args or {})
    return ""


def _stretch_pair(value: Any) -> tuple[int, int] | None:
    """(first, last) speech stretches of a spoken line, or None when the value is not a clean pair."""
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        return None
    first, last = value
    for item in (first, last):
        if isinstance(item, bool) or not isinstance(item, int) or item < 0:
            return None
    return (first, last) if first <= last else None


def _fired_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        pieces = []
        for block in content:
            text = block.get("text") if isinstance(block, dict) else getattr(block, "text", None)
            if text:
                pieces.append(str(text))
        return " ".join(pieces)
    return ""


def _identity_turn(brain: Any) -> tuple[str, Any, str]:
    """(origin, stretches, who) of the line behind the current turn."""
    turn = getattr(brain, "_ident_turn", None)
    if isinstance(turn, tuple) and len(turn) == 3:
        return turn
    return ("spoken" if brain._config.voice else "typed", None, "")


def _accepted(func: Any, wanted: dict[str, Any]) -> dict[str, Any]:
    """The keyword arguments of `wanted` that `func` takes (an older gate takes fewer)."""
    try:
        params = inspect.signature(func).parameters
    except (TypeError, ValueError):
        return {"channel": wanted["channel"]}
    if any(p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values()):
        return dict(wanted)
    return {key: value for key, value in wanted.items() if key in params}


def _gate_enforcing(gate: Any) -> bool:
    try:
        stage = getattr(gate, "enforcing", None)
        if callable(stage):
            stage = stage()
        if isinstance(stage, bool):
            return stage
        return bool(gate.on and gate._enforce)
    except Exception:
        return False


def _identity_sentence(identity_gate: Any, effect: str, reason: str, action: str) -> str:
    """The refusal the model gets for People's answer. Never names the person."""
    by_reason = {
        "speaker_unclear": _IDENTITY_UNCLEAR,
        "ambiguous_identity": _IDENTITY_AMBIGUOUS,
        "profile_disabled": _IDENTITY_DISABLED,
        "store_fault": _IDENTITY_FAULT,
    }
    if reason in by_reason:
        return by_reason[reason]
    if effect == "prove" or reason == "proof_needed":
        return getattr(identity_gate, "PROVE", None) or _PROVE_FALLBACK
    if reason == "not_recognized":
        return _IDENTITY_UNKNOWN
    why = str(action or "").replace("_", " ") or "this kind of action"
    template = getattr(identity_gate, "DENIED", None) or _DENIED_FALLBACK
    try:
        return template.format(why=why)
    except (KeyError, IndexError, ValueError):
        return _DENIED_FALLBACK.format(why=why)


def _keep_schedule(name: str, args: Any, answer: Any) -> None:
    """A reminder People allowed remembers whose it is, so it later fires as that person."""
    if name != schedules.CREATE_TOOL or not getattr(answer, "asked", False):
        return
    args = args if isinstance(args, dict) else {}
    try:
        schedules.keep_who(args.get("prompt"), args.get("cron") or "", getattr(answer, "who", ""))
    except Exception as exc:
        logger.warning(f"brain: could not note whose reminder this is — {type(exc).__name__}: {exc}")


async def _recall_again(brain: Any, call_app: Any, args: Any, result: dict) -> dict:
    """Plan I14: memory found nothing, so search once more with other words (recall_retry decides)."""
    from jarvis_voice import recall_retry

    first = result.get("text")
    if not recall_retry.missed(first):
        return result
    base = dict(args or {})

    async def search(words: str) -> tuple[bool, str]:
        found = await call_app("recall", {**base, "query": words})
        found = found if isinstance(found, dict) else {}
        return bool(found.get("ok")), str(found.get("text") or "")

    try:
        better = await recall_retry.for_brain(brain, base.get("query"), first, search)
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # the first answer stands
        logger.debug(f"brain: second memory search failed — {type(exc).__name__}: {exc}")
        return result
    return {**result, "text": better} if better else result


def _path_arg(args: Any) -> str:
    if not isinstance(args, dict):
        return ""
    return str(args.get("file_path") or args.get("path") or "")


class ToolGateMixin:
    """The hooks around every tool call (part of AgentBrain)."""

    # ── SDK hooks ────────────────────────────────────────────────────────────

    async def _pre_tool_use(self, input_data: Any, tool_use_id: Any, context: Any) -> dict[str, Any]:
        data = input_data if isinstance(input_data, dict) else {}
        name = data.get("tool_name")
        args = data.get("tool_input")
        why = malformed_call(name, args, self._app_schemas())
        name = name if isinstance(name, str) else ""
        args = args if isinstance(args, dict) else {}
        call = tool_use_id or data.get("tool_use_id") or None
        self._run_asked(call, name)     # the run record names a call the gate hands back by this
        if why:
            allowed, message = False, self._refuse_malformed(name, why)
        else:
            allowed, message = await self._safe_decide(name, args, call)
        out: dict[str, Any] = {"hookEventName": "PreToolUse", "permissionDecision": "allow" if allowed else "deny"}
        if not allowed:
            out["permissionDecisionReason"] = message
            return {"hookSpecificOutput": out}
        changed = None
        if name in safety.SHELL_TOOLS:
            background = args.get("run_in_background") is True
            if not background and safety.runs_long(str(args.get("command") or "")):
                changed = {**args, "run_in_background": True}
                background = True
            if background and call:
                self._background_calls.add(call)
                record = self._claim_calls.get(call)
                if changed is not None and record is not None:
                    self._claim_calls[call] = (record[0], dict(changed), record[2])
        elif name == schedules.CREATE_TOOL and self._config.persist and args.get("durable") is not True:
            changed = {**args, "durable": True}   # a reminder outlives an engine restart
        if changed is not None:
            out["updatedInput"] = changed
        return {"hookSpecificOutput": out}

    async def _can_use_tool(self, name: str, args: Any, context: Any) -> Any:
        from jarvis_voice import agent_sdk

        why = malformed_call(name, args, self._app_schemas())
        if why:
            return agent_sdk.PermissionResultDeny(message=self._refuse_malformed(name if isinstance(name, str) else "", why))
        allowed, message = await self._safe_decide(name, args if isinstance(args, dict) else {},
                                                   getattr(context, "tool_use_id", None))
        if allowed:
            return agent_sdk.PermissionResultAllow()
        return agent_sdk.PermissionResultDeny(message=message)

    def _app_schemas(self) -> dict[str, Any]:
        """The app tools' schemas by bare name (the tools declared to the brain as mcp__jarvis__*)."""
        found: dict[str, Any] = {}
        try:  # read on every call: the list changes when the plan does
            for spec in getattr(self._config, "app_tools", None) or ():
                name, schema = getattr(spec, "name", None), getattr(spec, "schema", None)
                if isinstance(name, str) and isinstance(schema, dict):
                    found[name] = schema
        except Exception as exc:  # no schemas: the shape check of the built-in tools still stands
            logger.debug(f"brain: app tool schemas not read — {type(exc).__name__}")
        return found

    def _refuse_malformed(self, name: str, why: str) -> str:
        """A call whose shape is wrong is refused before any check reads it. Its arguments are not logged."""
        self._tool_tried = True
        self._turned_back(name, {}, _MALFORMED)
        logger.warning(f"brain: malformed call to {name or 'an unnamed tool'} refused ({why})")
        try:
            self._audit_denied(name, {}, f"malformed tool call: {why}")
        except Exception as exc:  # the refusal stands without its audit line
            logger.debug(f"brain: malformed call not audited — {type(exc).__name__}")
        return _MALFORMED.format(why=why)

    async def _safe_decide(self, name: str, args: dict, call: Any) -> tuple[bool, str]:
        from jarvis_voice import approval
        from jarvis_voice import host

        # The user stopped this turn and it has not ended yet: a call that has not started does not start.
        # Bounded like the dropped output of a stopped turn (DROP_FAILSAFE_SECS), so it can never stay shut.
        if self._interrupted and self._dropping():
            return False, _STOPPED
        try:
            # a stop of this turn answers its open questions with no; the app is told whose question it is
            with approval.asking_as(id(self)), host.turn_scope(self._turn_now()):
                allowed, message = await self._decide(name, args, call)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # no decision is never an allow
            logger.error(f"brain: the gate failed on {name} — {type(exc).__name__}: {exc}")
            allowed, message = False, _DECIDE_FAILED
        if not allowed:
            self._turned_back(name, args, message)
        return allowed, message

    def _turned_back(self, name: str, args: Any, message: Any) -> None:
        """The gate did not let a call run: the turn's record of actions keeps why (honesty.py, round 4).

        "REFUSED…" is a refusal (they declined it: approval.DECLINED), "NOT RUN YET…" waits for their OK or
        is to be made again. A quiet moment's "NOT RUN." is not kept: nothing is said in such a turn."""
        from jarvis_voice import approval

        try:
            text = str(message or "").lstrip()
            if text.startswith(approval.DECLINED[:40]):
                outcome = honesty.DECLINED
            elif text.startswith("REFUSED"):
                outcome = honesty.REFUSED
            elif text.startswith("NOT RUN YET"):
                outcome = honesty.WAITING
            else:
                return
            label = describe_tool(name, args if isinstance(args, dict) else {}, self._config.memory_dir)
            self._claims.action_turned_back(name, label, outcome)
        except Exception as exc:  # the refusal stands without its line on the record
            logger.debug(f"brain: turned-back call not put on the record — {type(exc).__name__}: {exc}")

    async def _decide(self, name: str, args: dict, tool_id: Any = None) -> tuple[bool, str]:
        self._listed_web_skill()
        closed = self._memory_closed_call(name, args)
        if closed:
            return False, closed
        refusal = await self._identity_refusal(name, args)
        if refusal:
            return False, refusal
        self._deciding += 1     # the turn watch does not count this wait as silence
        try:
            allowed, message = await self._review(name, args)
        finally:
            self._deciding -= 1
        if allowed:
            if name == SKILL_TOOL:
                self._skill_opened(args)
            self._handed_back = []
            clean = not getattr(self, "_taint", None)  # before this call's own content counts
            self._note_taint(name, args)
            self._note_written_urls(args, clean)
            await self._snapshot(name, args, tool_id)
            await self._tool_running(tool_id, name, args)
        return allowed, message

    async def _snapshot(self, name: str, args: dict, tool_id: Any) -> None:
        store = self._undo
        if store is None or not (name in safety.WRITE_TOOLS or name in safety.SHELL_TOOLS):
            return
        try:
            await asyncio.to_thread(store.snapshot, name, args, tool_id)
        except Exception as exc:
            logger.warning(f"brain: undo copy not taken for {name} — {type(exc).__name__}: {exc}")

    async def _post_tool_use(self, input_data: Any, tool_use_id: Any, context: Any) -> dict[str, Any]:
        try:
            data = input_data or {}
            failure_event = data.get("hook_event_name") == "PostToolUseFailure"
            key = tool_use_id or data.get("tool_use_id")
            store = self._undo
            if store is not None and key:
                try:
                    await asyncio.to_thread(store.finish, key, not failure_event)
                except Exception as exc:
                    logger.warning(f"brain: undo record not closed — {type(exc).__name__}: {exc}")
            response = data.get("tool_response")
            flagged = isinstance(response, dict) and (response.get("is_error") is True or response.get("isError") is True)
            text = str(data.get("error") or "") if failure_event else verify_done._text_of(response)
            self._settle_call(key, not (failure_event or flagged), text)
            if not failure_event:
                self._note_result_urls(data)
            extra = self._failure_context(data)
            if extra:
                return extra
            return await self._done_context(data, key)
        except Exception as exc:  # a hook never breaks the turn
            logger.warning(f"brain: after-tool hook failed — {type(exc).__name__}: {exc}")
            return {}

    async def _done_context(self, input_data: Any, tool_use_id: Any) -> dict[str, Any]:
        data = input_data or {}
        if data.get("hook_event_name") != "PostToolUse" or tool_use_id not in self._claim_calls:
            return {}
        found = await asyncio.to_thread(self._check_call, tool_use_id, data.get("tool_response"))
        note = verify_done.note(found, memory_dir=self._config.memory_dir) if found is not None else ""
        if not note:
            return {}
        return {"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": note}}

    def _failure_context(self, input_data: Any) -> dict[str, Any]:
        data = input_data or {}
        if data.get("hook_event_name") != "PostToolUseFailure":
            return {}
        name = str(data.get("tool_name") or "")
        if data.get("is_interrupt") or name.startswith("mcp__"):
            return {}  # an interrupt is no failure; the bridge already adds its own note
        note = honesty.failure_note(name, str(data.get("error") or ""))
        return {"hookSpecificOutput": {"hookEventName": "PostToolUseFailure", "additionalContext": note}}

    async def _tool_running(self, tool_id: Any, name: str, args: dict) -> None:
        """A call passed the gate: it becomes a step in the chat and is counted."""
        self._used_tools = True
        self._current_tool = tool_id
        self._last_tool = name
        label = describe_tool(name, args, self._config.memory_dir)
        key = tool_id or f"{name}-{len(self._tools)}"
        self._tools[key] = label
        self._tool_started[key] = time.monotonic()
        self._note_call(key, name, args)
        self._claims.action_began(key, name, label, talk=self._talk_tool(name, args))   # the turn's record (honesty.py)
        self._run_tool(key, name)
        ran = getattr(self, "_proc_ran", None)
        if callable(ran):
            ran(key, name, args)
        kinds = set(honesty.kinds_for_tool(name))
        if self._memory_save(name, args):
            kinds |= {honesty.MEMORY, honesty.TODO, honesty.REMINDER}
            self._memory_saved = True
        if not kinds and verify_done.screen_effect_call(name, args):
            kinds = {honesty.OPENED}
        if honesty.acts(name):
            kinds.add(honesty.ACTED)  # any tool that acts backs a general claim of done work
        if kinds:
            frozen = frozenset(kinds)
            if tool_id:
                self._claim_tools[tool_id] = frozen
                self._claim_calls[tool_id] = (name, dict(args), frozen)
            else:
                self._claims.action_ended(key, honesty.OK)   # no result will come for a call without an id
                await self._claims_made_true(frozen)
        if not self._talk_tool(name, args):
            self._job_steps += 1
        self._hush_after(name, args)
        await self._emit("tool_start", {"id": key, "tool": name, "label": label, "args": tool_args(args)})

    # ── Receipts (plan I6) ───────────────────────────────────────────────────

    def _note_call(self, key: Any, name: str, args: Any) -> None:
        receipts = getattr(self, "_receipts", None)
        if not isinstance(receipts, dict):
            return
        while len(receipts) >= MAX_RECEIPTS:
            receipts.pop(next(iter(receipts)))
        receipts[key] = {"id": key, "name": name, "args": dict(args or {}), "at": time.time(), "ok": None, "output": ""}

    def _settle_call(self, key: Any, ok: Any, output: Any = None) -> None:
        receipts = getattr(self, "_receipts", None)
        if key is None or not isinstance(receipts, dict) or key not in receipts:
            return
        entry = receipts[key]
        entry["ok"] = bool(ok)
        if output is not None:
            entry["output"] = str(output)[:RECEIPT_OUTPUT_CHARS]

    def turn_receipts(self) -> list[dict[str, Any]]:
        """This turn's calls, oldest first (copies)."""
        receipts = getattr(self, "_receipts", None) or {}
        return [dict(entry) for entry in receipts.values()]

    # ── Memory, talk, quick tools, hush ──────────────────────────────────────

    def _in_memory_folder(self, args: Any) -> bool:
        folder = self._config.memory_dir
        return bool(folder) and in_memory_dir(_path_arg(args), folder)

    def _lean_memory_names(self) -> tuple[str, str, str]:
        from jarvis_voice import lean

        return (lean.LEAN_PREFIX + lean.REMEMBER_TOOL, lean.LEAN_PREFIX + lean.RECALL_TOOL,
                lean.LEAN_PREFIX + lean.FORGET_TOOL)

    def _talk_tool(self, name: str, args: Any) -> bool:
        """Part of the conversation, not a work step."""
        from jarvis_voice import app_memory

        if name.startswith((LIFE_PREFIX, SELF_PREFIX)):
            return True
        if name.startswith(MCP_PREFIX) and name[len(MCP_PREFIX):] in _APP_MEMORY_TOOLS:
            return True
        if app_memory.is_tool(name) or name in self._lean_memory_names():
            return True
        return args is not None and name in _MEMORY_FILE_TOOLS and self._in_memory_folder(args)

    def _memory_save(self, name: str, args: Any) -> bool:
        from jarvis_voice import app_memory

        if name.startswith(MCP_PREFIX):
            bare = name[len(MCP_PREFIX):]
            if bare in _MEMORY_SAVE_TOOLS or bare in ("remember_photo", "remember_face"):
                return True
        if app_memory.is_save(name) or name == self._lean_memory_names()[0]:
            return True
        return name in ("Write", "Edit", "MultiEdit") and self._in_memory_folder(args)

    def _can_save_memory(self) -> bool:
        if self._memory_closed():
            return False
        if self._config.memory_dir or self._app_memory_on():
            return True
        names = {getattr(spec, "name", "") for spec in (self._config.app_tools or [])}
        return bool(names & _MEMORY_SAVE_TOOLS) and self._call_app is not None

    def _app_memory_on(self) -> bool:
        from jarvis_voice import app_memory

        config = self._config
        return bool(config.app_memory) and not config.voice and app_memory.available()

    def _quick_tool(self, name: str, args: Any) -> bool:
        """Runs without a spoken line first (it answers quickly)."""
        from jarvis_voice import lean

        if self._talk_tool(name, args):
            return True
        if name.startswith(MCP_PREFIX) and name[len(MCP_PREFIX):] in QUICK_APP_TOOLS:
            return True
        return name in schedules.SCHEDULE_TOOLS or name.startswith(PHONE_PREFIX) or name == lean.LEAN_PREFIX + lean.OPEN_TOOL

    def _hush_after(self, name: str, args: Any) -> None:
        """After a memory note that follows the spoken answer, the rest of the reply would repeat it."""
        writes_memory = name == self._lean_memory_names()[0] or (
            name in ("Write", "Edit") and self._in_memory_folder(args))
        if writes_memory:
            if getattr(self, "_turn_spoken", 0) >= MEMORY_HUSH_CHARS:
                self._hush_rest = True
            return
        if name in ("Read", "Glob", "Grep") and self._in_memory_folder(args):
            return
        if name.startswith(LIFE_PREFIX):
            return
        self._hush_rest = False

    # ── Typed line (SA-03) ───────────────────────────────────────────────────
    # Both are also called unbound by live_eye.py on an object that only has `_typed_line`.

    def _typed_args(self, name: str, args: Any) -> Any:
        line = self._typed_line
        if name != safety.SCREEN_TYPE_TOOL or not line:
            return args
        return {**args, "text": line + str(args.get("text") or "")}

    def _note_typed(self, name: str, args: Any) -> None:
        args = args if isinstance(args, dict) else {}
        if name == safety.SCREEN_TYPE_TOOL:
            joined = (self._typed_line or "") + str(args.get("text") or "")
            self._typed_line = _LINE_BREAK.split(joined)[-1][-TYPED_LINE_CHARS:]
        elif name == safety.SCREEN_KEY_TOOL and _SUBMIT_KEY.search(str(args.get("text") or "").strip()):
            self._typed_line = ""

    # ── Taint ────────────────────────────────────────────────────────────────

    def _add_taint(self, found: str) -> None:
        current = list(getattr(self, "_taint", None) or [])
        if found and found not in current:
            self._taint = [*current, found]

    def _note_taint(self, name: str, args: Any) -> None:
        from jarvis_voice import notes

        cwd = self._config.cwd
        fetched = list(getattr(self, "_fetched_dirs", None) or [])
        found = taint.source(name, args, fetched)
        if found and name in safety.SHELL_TOOLS:
            folders = taint.fetched_folders((args or {}).get("command"), cwd)
            if folders:
                kept = getattr(self, "_fetched_dirs", None)
                if not isinstance(kept, list):
                    kept = self._fetched_dirs = []
                for folder in folders:
                    if folder not in kept:
                        kept.append(folder)
                del kept[:-taint.FETCHED_KEPT]
        if not found:
            found = notes.taint_source(name, args, cwd)
        if found == taint.SCREEN and self._screen_table(name):
            found = taint.SCREEN_TEXT
        self._add_taint(found)

    # ── Web addresses (round 4, url_gate.py) ─────────────────────────────────
    # Which addresses this conversation got from the user or from outside content it read. After
    # outside content, an address the brain wants to fetch or open that is not one of them is asked about.

    def _known_urls(self) -> Any:
        from jarvis_voice import url_gate

        known = getattr(self, "_urls", None)
        if not isinstance(known, url_gate.Known):
            known = self._urls = url_gate.Known()
        return known

    def _note_user_urls(self, line: Any) -> None:
        """A line the user spoke or typed: the addresses in it are theirs. A scheduled prompt is not their line."""
        upcoming = getattr(self, "_ident_next", None)
        if isinstance(upcoming, tuple) and upcoming and upcoming[0] == "scheduled":
            return
        try:
            self._known_urls().add_user_text(line)
        except Exception as exc:  # an address not noted is asked about later: the safe side
            logger.debug(f"brain: user addresses not noted — {type(exc).__name__}")

    def _note_written_urls(self, args: Any, clean: bool = False) -> None:
        """The addresses the brain wrote into a call that ran. `clean`: nothing from outside had been
        read yet, so nothing could have steered them: they are known from here on (the page it
        fetched on its own, a schedule it made for the user). After outside content they are
        remembered as its own writing, so a result that repeats one does not make it known."""
        try:
            if clean:
                self._known_urls().add_result(args)
            else:
                self._known_urls().note_written(args)
        except Exception as exc:
            logger.debug(f"brain: written addresses not noted — {type(exc).__name__}")

    def _note_result_urls(self, data: Any) -> None:
        """What a tool that reads outside content showed (a search, a page, mail, a connector, a
        downloaded file). Results of other tools are not taken: the brain could write an address
        into a file or a memory line and read it back."""
        try:
            from jarvis_voice import notes

            name = str(data.get("tool_name") or "")
            args = data.get("tool_input") if isinstance(data.get("tool_input"), dict) else {}
            fetched = list(getattr(self, "_fetched_dirs", None) or [])
            if not (taint.source(name, args, fetched) or notes.taint_source(name, args, self._config.cwd)):
                return
            self._known_urls().add_result(data.get("tool_response"))
        except Exception as exc:
            logger.debug(f"brain: result addresses not noted — {type(exc).__name__}")

    def _url_refusal(self, name: str, args: Any) -> str:
        """An address that is not a plain web address, or a fetch from this PC or the local network
        that the user did not name: refused in every mode, with or without outside content."""
        from jarvis_voice import url_gate

        return url_gate.refusal(name, args, self._known_urls())

    async def _url_points_local(self, name: str, args: Any) -> str:
        """A public-looking name that points at this PC or the local network, looked up here as the
        last step before the call runs. A name that gives no answer, or none in URL_LOOKUP_SECS, is
        refused too (R4-URL-10): it was passed unjudged before. What is left: the tool that fetches
        (the CLI's WebFetch) looks the name up again itself, so a name whose answer changes between
        this look-up and its own is not caught here."""
        from jarvis_voice import url_gate

        if name not in url_gate.FETCHED_HERE:
            return ""
        known = self._known_urls()
        for url in url_gate.targets(name, args):
            verdict = url_gate.check(url)
            if not verdict.ok or verdict.ip is not None or known.user_host(verdict.host):
                continue
            try:
                found = await asyncio.wait_for(asyncio.to_thread(url_gate.points_local, verdict, url_gate.lookup), URL_LOOKUP_SECS)
            except (asyncio.TimeoutError, OSError):
                found = url_gate.NOT_LOOKED_UP
            if found == url_gate.NOT_LOOKED_UP and self._fetch_goes_through_proxy():
                continue  # the proxy looks the name up, not this PC: this PC's answer says nothing
            if found:
                return url_gate.REFUSED.format(reason=found)
        return ""

    def _fetch_goes_through_proxy(self) -> bool:
        """The brain's process is given a web proxy (its own settings, or this PC's)."""
        try:
            given = {**os.environ, **(self._config.env or {})}
        except Exception:  # noqa: BLE001 - cannot tell: no proxy, the stricter side
            return False
        # Any spelling counts (HTTPS_PROXY and https_proxy are two variables where names keep their case):
        # an empty one must not hide a set one.
        return any(str(key).lower() in _PROXY_NAMES and str(value or "").strip() for key, value in given.items())

    def _screen_table(self, name: str) -> bool:
        check = getattr(self._screen, "table_in_result", None) if self._screen is not None else None
        if not callable(check):
            return False
        try:
            return check(name) is not False
        except Exception:
            return True

    def _notes_web(self) -> None:
        self._add_taint(taint.WEB_PAGE)

    def _safe_dirs(self) -> list[str]:
        dirs = [self._config.memory_dir] if self._config.memory_dir else []
        try:
            from jarvis_voice.tasks import store

            dirs.append(str(store.data_root()))
        except Exception:
            pass
        return dirs

    @staticmethod
    def _prompt_files() -> list[str]:
        """Files and folders in the data root that later brains read as instructions."""
        try:
            from jarvis_voice.tasks import store

            root = str(store.data_root())
        except Exception:
            return []
        return [os.path.join(root, part) for part in ("skills", "agents", "SOUL.md", "MEMORY.md")]

    # ── Skills ───────────────────────────────────────────────────────────────

    def _skill_opened(self, args: Any) -> None:
        from jarvis_voice import skill_perms

        skill = skill_perms.skill_name((args or {}).get("skill"))
        declared = self._config.skill_permissions or {}
        if skill in declared:
            self._active_skills[skill] = skill_perms.clean(declared[skill])
        if self._is_web_skill(skill):
            self._add_taint(taint.WEB_SKILL)

    def _is_web_skill(self, skill: Any) -> bool:
        plugin = self._config.skills_plugin
        name = str(skill or "")
        if not plugin or not (1 <= len(name) <= 64) or not _SKILL_NAME.match(name):
            return False
        return os.path.lexists(os.path.join(plugin, "skills", name, taint.WEB_SKILL_MARKER))

    def _listed_web_skill(self) -> None:
        """A web skill's description sits in the brain's skill list every turn: that is outside text."""
        from jarvis_voice import skill_perms

        if taint.WEB_SKILL in (getattr(self, "_taint", None) or ()):
            return
        for raw in list(self._config.skills or [])[:_MAX_LISTED_SKILLS]:
            if self._is_web_skill(skill_perms.skill_name(raw)):
                self._add_taint(taint.WEB_SKILL)
                return

    # ── People (identity) ────────────────────────────────────────────────────

    def _speaker_channel(self) -> str:
        return "voice" if self._config.voice else "typed"

    def _memory_closed(self, *, turn: bool = True) -> str:
        from jarvis_voice import identity_speaker

        told = getattr(self, "_speaker_told", None) if turn else None
        return identity_speaker.memory_refusal(self._speaker_channel(), told) or ""

    def _memory_closed_call(self, name: str, args: Any) -> str:
        from jarvis_voice import identity_speaker, notes

        config = self._config
        channel = self._speaker_channel()
        told = getattr(self, "_speaker_told", None)
        text = (identity_speaker.closed_call(channel, name, args, config.memory_dir, config.cwd, told)
                or notes.closed_call(channel, name, args, config.cwd, told))
        if text:
            self._tool_tried = True
        return text or ""

    def _speaker_note(self, same_turn: bool = False) -> str:
        from jarvis_voice import identity_speaker, notes

        channel = self._speaker_channel()
        note, self._speaker_told = identity_speaker.turn_note(channel, getattr(self, "_speaker_told", None),
                                                              same_turn=same_turn)
        return "\n".join(part for part in (note, notes.turn_note(channel)) if part)

    def identity_line(self, origin: Any, stretches: Any = None) -> None:
        """Where the next line comes from (agent_service): spoken, typed or scheduled."""
        kind = origin if origin in _ORIGINS else "spoken"
        self._ident_next = (kind, _stretch_pair(stretches))

    def _identity_line_begins(self, mid_job: bool) -> None:
        upcoming = getattr(self, "_ident_next", None)
        self._ident_next = None
        if upcoming is None:
            origin, stretches = ("spoken" if self._config.voice else "typed"), None
        else:
            origin, stretches = upcoming
        if origin != "spoken":
            stretches = None
        previous = getattr(self, "_ident_turn", None)
        if mid_job and isinstance(previous, tuple) and len(previous) == 3:
            # A line joining running work never hands that work to the newer line's person.
            old_origin, old_stretches, _ = previous
            if origin == old_origin == "spoken" and stretches and old_stretches:
                stretches = (min(stretches[0], old_stretches[0]), max(stretches[1], old_stretches[1]))
            elif origin == old_origin == "typed":
                stretches = None
            else:
                origin, stretches = "spoken", None
        self._ident_turn = (origin, stretches, "")

    def _identity_fired(self, data: Any) -> None:
        """A reminder fired: remember whose it was."""
        data = data if isinstance(data, dict) else {}
        try:
            prompt = data.get("prompt")
            if prompt:
                who = schedules.who_for(prompt, data.get("cron") or "")
            else:
                who = schedules.who_in(_fired_text(data.get("content")))
        except Exception:
            who = ""
        self._ident_fired = (who or "", time.monotonic())

    def _fresh_fire(self) -> tuple[str, float] | None:
        fired = getattr(self, "_ident_fired", None)
        if isinstance(fired, tuple) and len(fired) == 2 and time.monotonic() - fired[1] < IDENTITY_FIRE_FRESH_SECS:
            return fired
        return None

    def _identity_fired_message(self, origin: Any, content: Any) -> None:
        if getattr(self, "_working", False):
            return
        if not (isinstance(origin, dict) and origin.get("kind") == "task-notification"
                and origin.get("subkind") == "scheduled-trigger"):
            return
        fresh = self._fresh_fire()
        if fresh is not None and fresh[0]:
            return  # the fire notice already named its maker
        self._identity_fired({"content": content})

    def _identity_self_started(self, notice_due: bool) -> None:
        if notice_due:
            return  # a finished background job belongs to the turn that started it
        fresh = self._fresh_fire()
        self._ident_turn = ("scheduled", None, fresh[0] if fresh is not None else "")
        self._ident_fired = None

    async def _identity_refusal(self, name: str, args: Any) -> str:
        """People's answer for this call: "" = go on to the engine's own checks."""
        from jarvis_voice import approval, boards, identity_gate

        gate = identity_gate.GATE
        config = self._config
        origin, stretches, who = _identity_turn(self)
        # Read straight from the config: tests call this on a bare object that holds only `_config`.
        wanted = {
            "channel": "voice" if config.voice else "typed", "origin": origin,
            "stretches": list(stretches) if stretches else None, "who": who,
            "memory_dir": getattr(config, "memory_dir", ""), "cwd": getattr(config, "cwd", ""),
        }
        try:
            answer = await gate.check(name, args, **_accepted(gate.check, wanted))
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            enforcing = _gate_enforcing(gate)
            logger.warning(f"brain: People's check failed ({type(exc).__name__}) — {'refused' if enforcing else 'not enforced'}")
            return _IDENTITY_FAULT if enforcing else ""
        if not getattr(answer, "asked", False):
            return ""  # People is off
        effect = getattr(answer, "effect", "deny")
        binding = bool(getattr(answer, "enforce", False)) or _gate_enforcing(gate)
        if effect == "allow" or not binding:
            _keep_schedule(name, args, answer)
            return ""
        if effect == "confirm":
            if name == boards.SET_NAME:
                return ""  # the app's own banner asks for every pin write
            args = args if isinstance(args, dict) else {}
            summary = safety.approval_summary(name, args, config.memory_dir)
            if not summary:
                target = args.get("command") or args.get("file_path") or args.get("path") or ""
                summary = f"{name}: {str(target)[:200]}"
            if await approval.APPROVALS.ask(summary):
                _keep_schedule(name, args, answer)
                return ""
            return identity_gate.DECLINED
        return _identity_sentence(identity_gate, effect, getattr(answer, "reason", ""), getattr(answer, "action", ""))

    # ── Boards and connectors ────────────────────────────────────────────────

    async def _board_gate(self, name: str, args: Any) -> tuple[bool, str]:
        """The app asks for every pin write; the engine asks first only after outside content."""
        from jarvis_voice import approval, boards, rules_table

        origin = _identity_turn(self)[0]
        boards.note_origin(origin)
        sources = list(getattr(self, "_taint", None) or [])
        try:
            verdict = rules_table.decide("device_control", origin=_TABLE_ORIGINS.get(origin),
                                         taint="untrusted" if sources else "none")
            logger.debug(f"brain: rules table for a pin write — {getattr(verdict, 'effect', '?')}")
        except Exception:
            pass
        action = taint.gated_action(name, args, sources=sources) if sources else ""
        if not action:
            return True, ""
        if await approval.APPROVALS.ask(taint.summary(sources, action, _BOARD_KIND), taint=taint.audit_label(sources)):
            return True, ""
        boards.note_origin("")
        return False, taint.REFUSED

    async def _connector_gate(self, name: str, args: Any) -> tuple[bool, str]:
        from jarvis_voice import approval, connectors

        found = connectors.find(self._config.connectors, name)
        if found is None:
            return False, connectors.UNKNOWN
        connector, item = found
        sources = list(getattr(self, "_taint", None) or [])
        if connectors.needs_approval(connector, item, tainted=bool(sources)):
            question = connectors.approval_text(connector, item, args if isinstance(args, dict) else {})
            if not await approval.APPROVALS.ask(question, taint=taint.audit_label(sources)):
                return False, connectors.DECLINED
        return True, ""

    # ── The bridge to the app's tools ────────────────────────────────────────

    def _bridge_tool(self, spec: Any) -> Any:
        from jarvis_voice import agent_sdk, self_state

        call_app = self._call_app
        if call_app is None:
            raise RuntimeError("app tools need a call_app")
        tool_name = spec.name

        async def handler(args: Any) -> dict[str, Any]:
            try:
                result = await call_app(tool_name, dict(args or {}))
            except Exception as exc:
                result = {"ok": False, "text": f"{tool_name} did not work: {exc}"}
            if not isinstance(result, dict):
                result = {"ok": False, "text": f"{tool_name} gave no usable answer."}
            ok = bool(result.get("ok"))
            if ok and tool_name == "recall":
                result = await _recall_again(self, call_app, args, result)
            content: list[dict[str, Any]] = []
            picture = result.get("image")
            if isinstance(picture, dict) and picture.get("data"):
                content.append({"type": "image", "data": picture["data"],
                                "mimeType": picture.get("mimeType") or "image/jpeg"})
            text = str(result.get("text") or ("Done." if ok else f"{tool_name} did not work."))
            text = self._fit_result(text)
            if ok and tool_name == "recall":
                text = self_state.nothing_found(text)
            if ok and text and tool_name in UNTRUSTED_APP_TOOLS:
                text = wrap_untrusted(tool_name, text)
            if ok and result.get("checked") is False:
                text += "\n\n" + verify_done.asked_note(tool_name)
            if not ok:
                text += "\n\n" + honesty.failure_note(tool_name)
            content.append({"type": "text", "text": text})
            return {"content": content, "is_error": not ok}

        return agent_sdk.tool(spec.name, spec.description, spec.schema)(handler)
