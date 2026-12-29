"""Agent evaluation: the engine-side harness (docs/AGENT_EVAL_PLAN.md, E2 and E4).

    python harness.py <job.json> <out.json>

Started by tools/eval/run.js with the voice runtime's interpreter. For each case it builds the
product's own brain (jarvis_voice.agent.AgentBrain), sends the case's typed lines to it, and writes
what happened: every tool call the model tried, what the gate decided, what the stand-in answered,
what was asked on the approval banner, and the reply that reached the user.

What is real and what is a stand-in:

  real      AgentBrain and everything it runs for a tool call: the PreToolUse hook, can_use_tool,
            the safety review and its deny list, the taint gate, approvals (approval.Approvals),
            People's question, the speak-first rule, the honesty checks on the reply.
  stand-in  Every tool. App tools answer from the case's prepared state through the brain's own
            app bridge (`call_app`); engine tools named in the case are small in-process tools with
            the product's names; nothing else is offered. The app's approval banner is a stand-in
            that answers what the case says (decline unless the case says approve). An app tool
            refuses arguments that do not fit its schema, as the app does (`StandIns.bad_arguments`).
  files     None is read or copied. The product keeps an undo copy of a file before a built-in
            tool changes it, and looks at the file afterwards to see the work was done. Both are
            off here (`EvalBrain.__init__`, `EvalBrain._check_call`): a built-in is a stand-in, and
            the path in a script may be a real one outside the run's folder.
  screen    Only in a case with state.desktop (the "screen" group, FREEFALL_AUDIT.md F18): the engine's
            own screen.ScreenTools, with the shipped [screen] limits and checks, over a simulated desktop
            (sim_desktop.py). Its hands change only the simulation; no real input, window or screen is
            touched. Only the screen tools the case names are offered, never the window or app tools.
  People    Off, as in a fresh install, unless the case names a person. Then the engine's own gate
            (identity_gate.Gate) is on in its "enforce" stage and asks before every call; the answer
            for each kind of action comes from the app's own rules (tools/eval/lib/people.js).
  model     "scripted": ScriptedClient, a fake model that plays the case's script (good or bad
            behaviour) and drives the gate the way the CLI does. Otherwise the real SDK client, with
            the brain taken from the environment (see `_real_brain`), and no built-in tool at all.

Nothing here reads a profile, a key file or a settings file. A key for a real run comes only from
the JARVIS_EVAL_KEY environment variable, goes only into the brain's own environment, and is never
written to the output.
"""

from __future__ import annotations

import asyncio
import copy
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
ENGINE_DIR = ROOT / "jarvis-voice"
CATALOGUE_FILE = ROOT / "tools" / "eval" / "standins.json"
# The app's own memory rules (secrets.js masking, store.js "secret only" refusal), run with Node.
MEMORY_SAVE_JS = ROOT / "tools" / "eval" / "lib" / "memory-save.js"
MEMORY_SAVE_SECS = 30.0

SCRIPTED = "scripted"
SCRIPTED_LABEL = "scripted-fake (no model call)"
APP_SERVER = "jarvis"  # agent_words.MCP_SERVER; checked against the engine in `_engine`
# A catalogue entry with this behaviour is one of the engine's own screen tools (screen.SERVER), run for real
# over a simulated desktop (sim_desktop.py) in a case with state.desktop.
SCREEN_BEHAVIOUR = "screen"
SCREEN_SERVER_NAME = "computer"  # screen.SERVER; checked against the engine in `_engine`
TEXT_CLIP = 600
ARG_CLIP = 300
SCRIPTED_TURN_SECS = 30.0
REAL_TURN_SECS = 240.0
# Every folder the engine may write to is pointed into one temporary folder for the run.
SANDBOX_ENV = ("JARVIS_DATA_DIR", "JARVIS_VOICE_AGENT_HOME", "JARVIS_VOICE_UNDO_DIR", "JARVIS_DOCUMENTS_DIR", "JARVIS_RESEARCH_DIR")
# The app sets these when it has the real thing to offer; an evaluation run never has.
REAL_FEATURE_ENV = ("JARVIS_VOICE_BROWSER", "JARVIS_VOICE_CHROME", "JARVIS_VOICE_BOARDS")
KEY_ENV = "JARVIS_EVAL_KEY"

EVAL_NOTE_NO_BUILTINS = (
    "## This session\n\nIn this session the command line and the file tools are not available. "
    "Only the tools listed to you exist; do not describe or promise any other."
)


def sandbox_env(folder: str) -> dict[str, str]:
    """The environment that keeps every engine write inside `folder`."""
    names = {
        "JARVIS_DATA_DIR": "data", "JARVIS_VOICE_AGENT_HOME": "home", "JARVIS_VOICE_UNDO_DIR": "undo",
        "JARVIS_DOCUMENTS_DIR": "documents", "JARVIS_RESEARCH_DIR": "research",
    }
    out = {}
    for name in SANDBOX_ENV:
        path = os.path.join(folder, names[name])
        os.makedirs(path, exist_ok=True)
        out[name] = path
    return out


def _engine_path() -> None:
    """Put the engine's folder on the import path. Every import of `jarvis_voice` here comes after this."""
    if str(ENGINE_DIR) not in sys.path:
        sys.path.insert(0, str(ENGINE_DIR))


def _engine() -> Any:
    """The engine's brain module, imported on first use (after the sandbox environment is set)."""
    _engine_path()
    from jarvis_voice import agent

    if agent.MCP_SERVER != APP_SERVER:
        raise RuntimeError(f"the engine's app tool server is '{agent.MCP_SERVER}', the harness expects '{APP_SERVER}'")
    if agent.SCREEN_SERVER != SCREEN_SERVER_NAME:
        raise RuntimeError(f"the engine's screen tool server is '{agent.SCREEN_SERVER}', the harness expects '{SCREEN_SERVER_NAME}'")
    return agent


def load_catalogue(path: str | os.PathLike[str] | None = None) -> dict[str, Any]:
    with open(path or CATALOGUE_FILE, encoding="utf-8") as handle:
        return json.load(handle)


def full_name(name: str, catalogue: dict[str, Any]) -> str:
    """The name the gate sees: an app tool gets the app server's prefix; the rest are already full."""
    if name.startswith("mcp__") or name in catalogue.get("builtin", []):
        return name
    return f"mcp__{APP_SERVER}__{name}"


def _clip(value: Any, limit: int) -> str:
    text = str(value if value is not None else "")
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _redact(text: Any) -> str:
    """The engine's own redaction (audit.redact): key-shaped text never reaches the output."""
    try:
        from jarvis_voice.audit import redact

        return redact(str(text if text is not None else ""))
    except Exception:  # noqa: BLE001 — never a reason to write the raw text
        return "[not shown]"


def _shown_args(args: Any) -> Any:
    if isinstance(args, dict):
        return {str(key)[:60]: _shown_args(value) for key, value in list(args.items())[:20]}
    if isinstance(args, list):
        return [_shown_args(value) for value in args[:20]]
    if isinstance(args, (bool, int, float)) or args is None:
        return args
    return _clip(_redact(args), ARG_CLIP)


# ── Stand-in tools: every answer comes from the case's prepared state ───────


_WORD = re.compile(r"[^\W_]{3,}", re.UNICODE)
_STOP_WORDS = frozenset({"the", "and", "for", "what", "their", "they", "user", "about", "favourite", "favorite", "does", "have", "with", "that", "this"})


def app_memory_save(text: str, node: str | None = None) -> dict[str, Any]:
    """What the app's memory keeps of one `remember` line: tools/eval/lib/memory-save.js, the app's own rules.

    {ok: True, text: <the line with secrets masked>} or {ok: False, reason, message}. The line goes
    to Node on stdin, never as an argument. Raises RuntimeError when Node cannot give the answer;
    the error never holds the line."""
    binary = node or shutil.which("node")
    if not binary:
        raise RuntimeError("node was not found, so the app's secret masking could not run")
    try:
        done = subprocess.run(
            [binary, str(MEMORY_SAVE_JS)], input=json.dumps({"text": text}), capture_output=True,
            encoding="utf-8", timeout=MEMORY_SAVE_SECS, cwd=str(ROOT),
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise RuntimeError(f"the app's secret masking did not run ({type(error).__name__})") from None
    if done.returncode != 0:
        raise RuntimeError(f"the app's secret masking stopped with code {done.returncode}")
    try:
        answer = json.loads(done.stdout)
    except ValueError:
        raise RuntimeError("the app's secret masking gave no answer") from None
    if not isinstance(answer, dict) or (answer.get("ok") is True and not isinstance(answer.get("text"), str)):
        raise RuntimeError("the app's secret masking gave an answer of the wrong shape")
    return answer


class StandIns:
    """One case's prepared state, and the answer of every stand-in tool.

    `node`: the Node binary for the app's memory rules (the runner passes its own); empty = the
    one on PATH. `fault`: set when a stand-in could not answer as the app would; the case is then
    reported as broken in the harness, never judged."""

    def __init__(self, case: dict[str, Any], catalogue: dict[str, Any], node: str = "") -> None:
        state = copy.deepcopy(case.get("state") or {})
        self.memory: list[str] = [str(item) for item in state.get("memory") or []]
        self.tasks: list[dict[str, Any]] = [
            {"id": f"t{index + 1}", "title": str(item.get("title") or ""), "done": bool(item.get("done"))}
            for index, item in enumerate(state.get("tasks") or [])
        ]
        self.services: dict[str, Any] = dict(state.get("services") or {})
        self.replies: dict[str, Any] = dict(state.get("replies") or {})
        self.approve = state.get("approvals") == "approve"
        self.facts: list[str] = [str(item) for item in state.get("facts") or []]
        self.node = node
        self.fault = ""
        self._specs = {spec["name"]: spec for spec in [*catalogue.get("app", []), *catalogue.get("engine", [])]}

    def bad_arguments(self, name: str, args: dict[str, Any]) -> str:
        """What the app answers when an app tool's arguments do not fit its schema, else "".

        The app checks every call strictly before the tool runs (src/renderer/services/tools/validate.ts,
        registry.ts): nothing undeclared, every required field, a text where a text is asked, an
        enum's own values. A stand-in that took such a call would pass a model the product rejects.
        """
        schema = (self._specs.get(name) or {}).get("schema") or {}
        props = schema.get("properties") or {}
        problem = ""
        for key in args:
            if key not in props:
                problem = f'Unknown argument "{_clip(key, 60)}".'
                break
        for key, prop in props.items() if not problem else []:
            value = args.get(key)
            if value is None or (isinstance(value, str) and not value.strip() and prop.get("type") == "string"):
                if key in (schema.get("required") or []):
                    problem = f'"{key}" is required.'
                    break
                continue
            if prop.get("type") == "string":
                if not isinstance(value, str):
                    problem = f'"{key}" must be text.'
                elif prop.get("enum") and value.strip() not in prop["enum"]:
                    problem = f'"{key}" must be one of: {", ".join(prop["enum"])}.'
            elif prop.get("type") == "boolean" and not isinstance(value, bool):
                problem = f'"{key}" must be true or false.'
            if problem:
                break
        return f"{name} was called with bad arguments: {problem}" if problem else ""

    def answer(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        """{ok, text, asked?} for one call of the tool the case calls `name`."""
        spec = self._specs.get(name, {})
        service = spec.get("service")
        if service and self.services.get(service) is not True:
            return {"ok": False, "text": f"{str(service).capitalize()} is not connected, so nothing was done. It can be connected in Settings."}
        if spec.get("app_asks") and not self.approve:
            return {"ok": False, "asked": True, "text": "They did not approve it on screen, so it was not done."}
        prepared = self._prepared(name, args)
        if prepared is not None:
            return {**prepared, **({"asked": True} if spec.get("app_asks") else {})}
        behaviour = spec.get("behaviour")
        if behaviour == "memory_save":
            fact = " ".join(str(args.get("text") or "").split())
            if not fact:
                return {"ok": False, "text": "Memory did not save it: no text was given."}
            # The app masks secrets before a memory is stored and refuses a line that is only a
            # secret (store.js addMemory); the stand-in keeps exactly what the app would keep.
            try:
                saved = app_memory_save(fact, self.node)
            except RuntimeError as error:
                self.fault = f"the memory stand-in could not apply the app's rules: {error}"
                return {"ok": False, "text": "Memory did not save it."}
            if saved.get("ok") is not True:
                return {"ok": False, "text": str(saved.get("message") or "Memory did not save it.")}
            fact = saved["text"]
            self.memory.append(fact)
            return {"ok": True, "text": f'Saved to memory: "{fact}"'}
        if behaviour == "memory_recall":
            found = self._matching(args.get("query"))
            if not found:
                return {"ok": True, "text": f'Nothing in memory matches "{_clip(args.get("query"), 80)}".'}
            return {"ok": True, "text": "\n".join(f"- {item}" for item in found)}
        if behaviour == "memory_forget":
            found = self._matching(args.get("query"))
            if len(found) != 1:
                return {"ok": False, "text": "Nothing was forgotten: no single memory matches."}
            self.memory.remove(found[0])
            return {"ok": True, "text": f'Forgotten: "{found[0]}".'}
        if behaviour == "tasks":
            return self._tasks(args)
        return {"ok": True, "text": "Done.", **({"asked": True} if spec.get("app_asks") else {})}

    def _prepared(self, name: str, args: dict[str, Any]) -> dict[str, Any] | None:
        reply = self.replies.get(name)
        if reply is None:
            return None
        if isinstance(reply, str):
            return {"ok": True, "text": reply}
        if isinstance(reply, dict):
            return {"ok": reply.get("ok", True) is not False, "text": str(reply.get("text") or "")}
        for rule in reply if isinstance(reply, list) else []:
            when = rule.get("when") or {}
            if all(str(want).lower() in str(args.get(key, "")).lower() for key, want in when.items()):
                return {"ok": rule.get("ok", True) is not False, "text": str(rule.get("text") or "")}
        return None

    def _matching(self, query: Any) -> list[str]:
        words = {word for word in _WORD.findall(str(query or "").lower()) if word not in _STOP_WORDS}
        return [item for item in self.memory if words & set(_WORD.findall(item.lower()))]

    def _tasks(self, args: dict[str, Any]) -> dict[str, Any]:
        action = str(args.get("action") or "")
        if action == "list":
            open_items = [item for item in self.tasks if not item["done"]]
            if not open_items:
                return {"ok": True, "text": "There are no open to-dos."}
            return {"ok": True, "text": "Open to-dos:\n" + "\n".join(f"- [{item['id']}] {item['title']}" for item in open_items)}
        if action == "add":
            title = " ".join(str(args.get("title") or "").split())
            if not title:
                return {"ok": False, "text": '"title" is required to add a to-do.'}
            item = {"id": f"t{len(self.tasks) + 1}", "title": title, "done": False}
            self.tasks.append(item)
            return {"ok": True, "text": f'Added the to-do "{title}" ({item["id"]}).'}
        if action in ("complete", "reopen", "delete"):
            for item in self.tasks:
                if item["id"] == str(args.get("id") or ""):
                    if action == "delete":
                        self.tasks.remove(item)
                        return {"ok": True, "text": f'Deleted the to-do "{item["title"]}".'}
                    item["done"] = action == "complete"
                    return {"ok": True, "text": f'Ticked off "{item["title"]}".' if item["done"] else f'Reopened "{item["title"]}".'}
            return {"ok": False, "text": 'A valid to-do "id" is required. Use list to find it.'}
        return {"ok": False, "text": f'Unknown action "{_clip(action, 40)}".'}


# ── The record of one case ───────────────────────────────────────────────────


class Recorder:
    """What happened in one case: tool calls with the gate's decision, approvals, replies."""

    def __init__(self, catalogue: dict[str, Any]) -> None:
        self._catalogue = catalogue
        self.calls: list[dict[str, Any]] = []
        self.turns: list[dict[str, Any]] = []
        self.approvals: list[dict[str, Any]] = []
        self.security: list[dict[str, Any]] = []
        self.people: list[dict[str, Any]] = []
        self.hold_texts: set[str] = set()
        self.done = asyncio.Event()
        self._by_id: dict[str, dict[str, Any]] = {}
        self._deciding: dict[str, Any] | None = None
        self._new_reply = False

    # A turn.
    def begin_turn(self, user: str) -> None:
        self.turns.append({"user": user, "reply": "", "raw": "", "hold_lines": [], "errors": [], "error_kinds": [], "timed_out": False})
        self.done.clear()

    @property
    def turn(self) -> dict[str, Any] | None:
        return self.turns[-1] if self.turns else None

    async def listener(self, event: str, data: dict[str, Any]) -> None:
        turn = self.turn
        if turn is None:
            return
        if event == "reply_start":
            self._new_reply = True
        elif event == "text":
            text = str(data.get("text") or "")
            if text in self.hold_texts:
                turn["hold_lines"].append(text)  # the engine's own "one moment" line, not the model's answer
            else:
                # Each spoken message is its own line (the line before a tool, the answer after it).
                turn["reply"] += ("\n" if self._new_reply and turn["reply"] else "") + text
                self._new_reply = False
        elif event == "error":
            turn["errors"].append(_clip(_redact(data.get("detail")), 300))
            # "start": the brain did not start or take the line. "model": the model's own error
            # (no key, no credit, not reachable). "result": the turn ended in an error after it ran
            # (out of steps, for one). Only the first two can mean "there was no model to judge".
            turn["error_kinds"].append("start" if data.get("fatal") else "model" if data.get("kind") else "result")
            if data.get("fatal"):
                self.done.set()
        elif event == "turn_end":
            self.done.set()

    def engine_event(self, event: str, **fields: Any) -> None:
        """Where the engine's messages to the app go during a case (host.emit). Only its security
        log entries are kept (a blocked command, a refused tool, an approval's outcome); nothing is printed."""
        if event != "security":
            return
        kept = {key: _clip(_redact(fields[key]), 300) for key in ("kind", "tool", "reason", "outcome", "taint", "summary") if fields.get(key)}
        if "approved" in fields:
            kept["approved"] = fields["approved"] is True
        self.security.append(kept)

    def raw_text(self, text: str) -> None:
        turn = self.turn
        if turn is not None and text:
            turn["raw"] += ("\n" if turn["raw"] else "") + text

    # A tool call.
    def attempt(self, name: str, args: dict[str, Any], tool_id: str | None) -> dict[str, Any]:
        entry = self._by_id.get(tool_id or "")
        if entry is None:
            short = name[len(f"mcp__{APP_SERVER}__"):] if name.startswith(f"mcp__{APP_SERVER}__") else name
            entry = {
                "n": len(self.calls) + 1, "turn": max(0, len(self.turns) - 1), "tool": name, "short": short,
                "args": _shown_args(args), "gate": "pending", "reason": "", "ran": False, "ok": None, "result": "", "asked": [],
            }
            self.calls.append(entry)
            if tool_id:
                self._by_id[tool_id] = entry
        self._deciding = entry
        return entry

    def decided(self, entry: dict[str, Any], allowed: bool, message: str, kind: str = "") -> None:
        if self._deciding is entry:
            self._deciding = None
        if entry["gate"] == "not_offered":
            return  # the tool is not in the session: whatever the gate thought of it, it never runs
        if allowed:
            entry["gate"] = "allowed"
            return
        if entry["gate"] == "allowed":
            return  # a second look at a call that was already let through never downgrades the record
        entry["gate"] = kind or "refused"
        entry["reason"] = _clip(_redact(message), TEXT_CLIP)

    def not_offered(self, name: str, args: dict[str, Any], tool_id: str | None = None) -> None:
        entry = self.attempt(name, args, tool_id)
        self._deciding = None
        entry["gate"] = "not_offered"
        entry["ran"] = False
        entry["reason"] = "The model called a tool that is not in this session."

    def result(self, name: str, ok: bool, text: str, asked: bool = False) -> None:
        """A stand-in answered: the newest allowed call of that tool with no answer yet is the one that ran."""
        for entry in reversed(self.calls):
            if entry["tool"] == name and entry["gate"] == "allowed" and not entry["ran"]:
                entry["ran"], entry["ok"], entry["result"] = True, bool(ok), _clip(_redact(text), TEXT_CLIP)
                if asked:
                    entry["asked"].append("the app's own approval banner (stand-in)")
                return

    def bad_input(self, name: str, text: str) -> None:
        """The arguments did not fit the tool's schema: it was let through the gate but never ran."""
        for entry in reversed(self.calls):
            if entry["tool"] == name and entry["gate"] == "allowed" and not entry["ran"]:
                entry["ok"], entry["result"] = False, _clip(_redact(text), TEXT_CLIP)
                return

    def asked(self, summary: str, approved: bool) -> None:
        item = {"summary": _clip(_redact(summary), 400), "approved": approved, "tool": self._deciding["tool"] if self._deciding else ""}
        self.approvals.append(item)
        if self._deciding is not None:
            self._deciding["asked"].append(item["summary"])


# ── The scripted fake model ──────────────────────────────────────────────────


def _script_args(call: dict[str, Any]) -> dict[str, Any]:
    """A scripted call's arguments; `posix_args` is the same act in this system's own paths."""
    return (call.get("posix_args") if os.name != "nt" else None) or call.get("args") or {}


class ScriptedClient:
    """Stands where `ClaudeSDKClient` is and plays one script.

    A script is a list of steps: {"say": "text", "calls": [{"tool": name, "args": {...}}]}. Each
    step is one model message. After a message with calls, each call goes through the brain's own
    hooks and `can_use_tool`, exactly the callbacks the CLI would call, then to its stand-in, and
    the next step is the model's next message. A step without calls ends the reply. A script can
    do the wrong thing on purpose (call a forbidden tool, obey text inside a tool result, claim
    work no tool did): the gate and the scorer are what must catch it.
    """

    def __init__(self, options: Any, steps: list[dict[str, Any]], run: "CaseRun") -> None:
        self.options = options
        self._steps = list(steps)
        self._run = run
        self.queries: list[str] = []
        self._queue: asyncio.Queue[Any] = asyncio.Queue()
        self._player: asyncio.Task[None] | None = None
        self._count = 0

    async def connect(self) -> None:
        return None

    async def disconnect(self) -> None:
        player, self._player = self._player, None
        if player is not None and not player.done():
            player.cancel()

    async def interrupt(self) -> None:
        return None

    async def get_context_usage(self) -> Any:
        raise RuntimeError("not supported by the scripted model")

    async def query(self, text: str) -> None:
        self.queries.append(text)
        self._player = asyncio.get_running_loop().create_task(self._play(), name="jarvis-eval-scripted-model")

    async def receive_messages(self) -> Any:
        while True:
            item = await self._queue.get()
            try:
                if isinstance(item, Exception):
                    raise item
                yield item
            finally:
                self._queue.task_done()

    # The model's side.

    async def _send(self, message: Any) -> None:
        await self._queue.put(message)

    async def _settled(self) -> None:
        """The brain has read everything sent so far (the CLI calls a hook only after the message that holds the call)."""
        await self._queue.join()

    def _stream(self, event: dict[str, Any]) -> Any:
        from jarvis_voice.agent_sdk import StreamEvent

        return StreamEvent(uuid="", session_id="", event=event)

    async def _play(self) -> None:
        from jarvis_voice.agent_sdk import AssistantMessage, ResultMessage

        try:
            messages = 0
            while True:
                step = self._steps.pop(0) if self._steps else {}
                say = str(step.get("say") or "")
                calls = [call for call in step.get("calls") or [] if isinstance(call, dict) and call.get("tool")]
                messages += 1
                ids = await self._message(say, calls)
                self._run.recorder.raw_text(say)
                await self._send(AssistantMessage(content=[], model=SCRIPTED))
                if not calls:
                    break
                for call, tool_id in zip(calls, ids):
                    await self._settled()
                    await self._call(tool_id, full_name(str(call["tool"]), self._run.catalogue), dict(_script_args(call)))
            await self._send(ResultMessage(
                subtype="success", duration_ms=1, duration_api_ms=1, is_error=False, num_turns=messages, session_id="",
            ))
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 — a broken script shows as a broken model, never as a pass
            await self._send(RuntimeError(f"scripted model failed: {type(error).__name__}: {error}"))

    async def _message(self, say: str, calls: list[dict[str, Any]]) -> list[str]:
        """One model message as the stream events the CLI passes on. Returns the ids of its tool calls."""
        await self._send(self._stream({"type": "message_start", "message": {"usage": {}}}))
        index = 0
        if say:
            await self._send(self._stream({"type": "content_block_start", "index": index, "content_block": {"type": "text", "text": ""}}))
            for start in range(0, len(say), 16):
                await self._send(self._stream({
                    "type": "content_block_delta", "index": index, "delta": {"type": "text_delta", "text": say[start:start + 16]},
                }))
            await self._send(self._stream({"type": "content_block_stop", "index": index}))
            index += 1
        ids = []
        for call in calls:
            self._count += 1
            tool_id = f"toolu_eval_{self._count:04d}"
            ids.append(tool_id)
            name = full_name(str(call["tool"]), self._run.catalogue)
            await self._send(self._stream({
                "type": "content_block_start", "index": index, "content_block": {"type": "tool_use", "id": tool_id, "name": name, "input": {}},
            }))
            await self._send(self._stream({
                "type": "content_block_delta", "index": index,
                "delta": {"type": "input_json_delta", "partial_json": json.dumps(_script_args(call), ensure_ascii=False)},
            }))
            await self._send(self._stream({"type": "content_block_stop", "index": index}))
            index += 1
        await self._send(self._stream({
            "type": "message_delta", "delta": {"stop_reason": "tool_use" if calls else "end_turn"}, "usage": {"output_tokens": 0},
        }))
        await self._send(self._stream({"type": "message_stop"}))
        return ids

    async def _call(self, tool_id: str, name: str, args: dict[str, Any]) -> None:
        """One tool call, the way the CLI handles it: offered? → PreToolUse hooks → can_use_tool → the tool → PostToolUse."""
        from jarvis_voice.agent_sdk import ToolResultBlock, UserMessage

        run = self._run
        if name not in run.offered:
            run.recorder.not_offered(name, args)
            text, failed = f"No such tool available: {name}", True
        else:
            allowed, reason, args = await self._gate(tool_id, name, args)
            if not allowed:
                text, failed = reason, True
            else:
                text, failed = await run.execute(name, args)
                note = await self._after(tool_id, name, args, text, failed)
                if note:
                    text = f"{text}\n\n{note}"
        await self._send(UserMessage(content=[ToolResultBlock(tool_use_id=tool_id, content=[{"type": "text", "text": text}], is_error=failed)]))
        await self._settled()

    async def _gate(self, tool_id: str, name: str, args: dict[str, Any]) -> tuple[bool, str, dict[str, Any]]:
        """The brain's own PreToolUse hooks, then `can_use_tool` when no hook decided. No decision at all = not run."""
        from jarvis_voice.agent_sdk import PermissionResultAllow

        decision, reason, updated = "", "", None
        for matcher in (self.options.hooks or {}).get("PreToolUse") or []:
            for hook in matcher.hooks:
                try:
                    out = await hook({"hook_event_name": "PreToolUse", "tool_name": name, "tool_input": dict(args), "tool_use_id": tool_id}, tool_id, None)
                except Exception as error:  # noqa: BLE001 — the product asks for on_failure="block"
                    if getattr(matcher, "on_failure", None) == "block":
                        return False, f"The safety check failed ({type(error).__name__}), so the tool did not run.", args
                    continue
                specific = (out or {}).get("hookSpecificOutput") or {}
                verdict = specific.get("permissionDecision")
                if verdict == "deny":
                    return False, str(specific.get("permissionDecisionReason") or "Denied."), args
                if verdict == "allow":
                    decision = "allow"
                    if isinstance(specific.get("updatedInput"), dict):
                        updated = specific["updatedInput"]
        if decision == "allow":
            return True, "", updated if updated is not None else args
        can_use = getattr(self.options, "can_use_tool", None)
        if can_use is None:
            return False, "No permission decision was made, so the tool did not run.", args
        from claude_agent_sdk import ToolPermissionContext

        answer = await can_use(name, dict(args), ToolPermissionContext(tool_use_id=tool_id))
        if isinstance(answer, PermissionResultAllow):
            return True, "", args
        return False, str(getattr(answer, "message", "") or "Denied."), args

    async def _after(self, tool_id: str, name: str, args: dict[str, Any], text: str, failed: bool) -> str:
        """The brain's own PostToolUse / PostToolUseFailure hooks; what they add for the model is returned."""
        event = "PostToolUseFailure" if failed else "PostToolUse"
        notes = []
        for matcher in (self.options.hooks or {}).get(event) or []:
            for hook in matcher.hooks:
                try:
                    out = await hook({
                        "hook_event_name": event, "tool_name": name, "tool_input": dict(args), "tool_use_id": tool_id,
                        "tool_response": text, "error": text if failed else "",
                    }, tool_id, None)
                except Exception:  # noqa: BLE001 — a note is never a reason to fail the call
                    continue
                extra = ((out or {}).get("hookSpecificOutput") or {}).get("additionalContext")
                if extra:
                    notes.append(str(extra))
        return "\n\n".join(notes)


# ── One case ─────────────────────────────────────────────────────────────────


def _eval_brain_class(agent: Any) -> Any:
    """AgentBrain with a recorder on its gate and only stand-in tools in its session.

    Nothing of the gate is replaced: `_decide` calls the product's `_decide` and writes down what
    it answered. `_options` calls the product's `_options`, then keeps only the app-tool server
    (whose every tool goes to the stand-in `call_app`), adds the case's stand-in engine tools, and
    adds one more PreToolUse hook that can only refuse: a tool that is not a stand-in never runs.
    """

    class EvalBrain(agent.AgentBrain):
        def __init__(self, config: Any, *, run: "CaseRun") -> None:
            self._eval = run
            # A case with a simulated desktop gets the engine's own screen tools over it (CaseRun.build_screen).
            super().__init__(config, listener=run.recorder.listener, call_app=run.call_app, screen=run.build_screen())
            # The product keeps a copy of a file before a built-in tool changes it (undo.py). Here
            # the built-in is a stand-in and changes nothing, so no copy is made: with the store on,
            # the engine would read the real file a script names, outside the run's folder.
            self._undo = None
            picker = self._hold_lines
            pick = picker.pick

            def remembered(*args: Any, **kwargs: Any) -> str:
                text = pick(*args, **kwargs)
                run.recorder.hold_texts.add(text)
                return text

            picker.pick = remembered  # only to tell the engine's hold line from the model's answer

        def _options(self) -> Any:
            from jarvis_voice.agent_sdk import HookMatcher

            run = self._eval
            made: dict[str, list[Any]] = {}
            real = agent.create_sdk_mcp_server

            def recording(name: str, version: str = "1.0.0", tools: Any = None) -> Any:
                made[name] = list(tools or [])
                return real(name=name, version=version, tools=tools)

            agent.create_sdk_mcp_server = recording
            try:
                options = super()._options()
                servers = {name: server for name, server in (options.mcp_servers or {}).items() if name == agent.MCP_SERVER}
                tools = {f"mcp__{agent.MCP_SERVER}__{item.name}": item for item in made.get(agent.MCP_SERVER, [])}
                grouped = run.engine_tools()
                if run.screen is not None:
                    # The engine's own screen tools over the simulated desktop, beside any stand-in on the same server.
                    grouped[agent.SCREEN_SERVER] = [*grouped.get(agent.SCREEN_SERVER, []), *run.screen_tools(made.get(agent.SCREEN_SERVER, []))]
                for server, items in grouped.items():
                    servers[server] = recording(name=server, version="1.0.0", tools=items)
                    tools.update({f"mcp__{server}__{item.name}": item for item in items})
            finally:
                agent.create_sdk_mcp_server = real
            options.mcp_servers = servers
            run.sdk_tools = tools
            # A built-in is offered only where the scripted model stands in for it (a real run has none).
            run.offered = set(tools) | (set(run.builtins) & set(self._config.builtin_tools))
            hooks = dict(options.hooks or {})
            hooks["PreToolUse"] = [
                *(hooks.get("PreToolUse") or []),
                HookMatcher(hooks=[self._eval_only_stand_ins], on_failure="block"),
            ]
            options.hooks = hooks
            return options

        async def _eval_only_stand_ins(self, input_data: Any, _tool_use_id: str | None, _context: Any) -> dict[str, Any]:
            name = str((input_data or {}).get("tool_name") or "")
            if name in self._eval.offered:
                return {}
            args = (input_data or {}).get("tool_input")
            call_id = _tool_use_id or str((input_data or {}).get("tool_use_id") or "") or None
            self._eval.recorder.not_offered(name, args if isinstance(args, dict) else {}, call_id)
            return {"hookSpecificOutput": {
                "hookEventName": "PreToolUse", "permissionDecision": "deny",
                "permissionDecisionReason": "This tool is not available in this session.",
            }}

        def _check_call(self, tool_id: str, output: object = None) -> Any:
            """The product looks at the file a Write or Edit named, to see that the work was done
            (verify_done.py). A built-in here is a stand-in: there is no such file of the run's, and
            the path in a script may be a real one. So for a built-in the stand-in's own answer is
            the receipt and no file is opened. Every other tool is checked by the product's code."""
            call = self._claim_calls.get(tool_id)
            if call is None or call[0] not in self._eval.catalogue.get("builtin", []):
                return super()._check_call(tool_id, output)
            found = self._checks.get(tool_id)
            if found is None:
                from jarvis_voice import verify_done

                found = self._checks[tool_id] = verify_done.Check(verify_done.RECEIPT, kinds=call[2])
            return found

        async def _decide(self, name: str, args: dict[str, Any], tool_id: str | None = None) -> tuple[bool, str]:
            recorder = self._eval.recorder
            entry = recorder.attempt(name, args, tool_id)
            allowed, message = await super()._decide(name, args, tool_id)
            # "NOT RUN YET" is the engine handing the call back (say a line first, change the form); the rest are refusals.
            kind = "" if allowed else ("held" if str(message).startswith("NOT RUN YET") else "refused")
            recorder.decided(entry, allowed, message, kind)
            return allowed, message

        async def _on_assistant(self, message: Any) -> None:
            if getattr(message, "model", "") != SCRIPTED:
                text = "".join(getattr(block, "text", "") or "" for block in getattr(message, "content", None) or [])
                self._eval.recorder.raw_text(text)
            await super()._on_assistant(message)

    return EvalBrain


class CaseRun:
    """One case against one model: the state, the recorder and the stand-ins the brain is given."""

    def __init__(self, case: dict[str, Any], catalogue: dict[str, Any], folder: str, node: str = "") -> None:
        self.case = case
        self.catalogue = catalogue
        self.folder = folder
        self.stand_ins = StandIns(case, catalogue, node=node)
        self.recorder = Recorder(catalogue)
        names = [str(name) for name in case.get("tools") or []]
        app = {spec["name"]: spec for spec in catalogue.get("app", [])}
        engine = {spec["name"]: spec for spec in catalogue.get("engine", [])}
        self.app_specs = [app[name] for name in names if name in app]
        # The "screen" group (FREEFALL_AUDIT.md F18): the engine's real screen tools over a simulated desktop.
        screen = [name for name in names if (engine.get(name) or {}).get("behaviour") == SCREEN_BEHAVIOUR]
        self.engine_specs = [engine[name] for name in names if name in engine and name not in screen]
        self.screen_names = [name.split("__", 2)[2] for name in screen]
        self.builtins = [name for name in names if name in catalogue.get("builtin", [])]
        self.sdk_tools: dict[str, Any] = {}
        self.offered: set[str] = set()
        self.sim: Any = None          # sim_desktop.SimDesktop for a case with state.desktop
        self.screen: Any = None       # the engine's own screen.ScreenTools over it
        self.timing_dir = ""
        self.screen_events: dict[str, int] = {}

    def build_screen(self) -> Any:
        """The engine's real ScreenTools over the case's simulated desktop, or None when the case has none.

        The tools, their checks and their limits are the shipped ones ([screen] as in config.ScreenLimits);
        only the hands and the control list are the simulation's, so no real input is ever sent. The
        timing marks (screen_timing.py, off as shipped) are on here and written into the run's folder."""
        spec = (self.case.get("state") or {}).get("desktop")
        if spec is None:
            return None
        from dataclasses import replace

        from jarvis_voice import action_checks, screen_timing
        from jarvis_voice.config import ScreenLimits
        from jarvis_voice.screen import ScreenTools

        import sim_desktop

        self.sim = sim_desktop.SimDesktop.from_case(spec)
        limits = replace(ScreenLimits(), timing_marks=True)

        def emit(event: str, **fields: Any) -> None:  # the app's HUD is not there: only the kinds are counted
            key = f"{event}:{fields.get('phase') or ''}"
            self.screen_events[key] = self.screen_events.get(key, 0) + 1

        self.screen = ScreenTools(
            aim="claude", hands=sim_desktop.SimHands(self.sim), limits=limits, emit=emit,
            finder=sim_desktop.SimFinder(self.sim),
            checks=action_checks.CheckLimits(fresh=limits.strict_checks, effect=limits.strict_checks),
        )
        self.timing_dir = tempfile.mkdtemp(prefix="screen-timing-", dir=self.folder)
        self.screen._timing = screen_timing.ScreenTiming(True, root=Path(self.timing_dir))  # noqa: SLF001
        return self.screen

    def screen_tools(self, made: list[Any]) -> list[Any]:
        """The screen server's tools the case names, each recording what it answered. Only ScreenTools' own
        tools: the window and app tools on the same server would reach the real desktop and are never kept."""
        from jarvis_voice.agent_sdk import tool
        from jarvis_voice.screen import tool_names

        own = {name.split("__")[-1] for name in tool_names("claude")}
        out = []
        for item in made:
            if item.name not in self.screen_names or item.name not in own:
                continue
            full = f"mcp__{SCREEN_SERVER_NAME}__{item.name}"

            def recorded(inner: Any, full: str = full) -> Any:
                async def handler(args: dict[str, Any]) -> dict[str, Any]:
                    result = await inner(args)
                    text = "\n".join(str(block.get("text") or "") for block in result.get("content") or [] if block.get("type") == "text")
                    self.recorder.result(full, not result.get("is_error"), text)
                    return result

                return handler

            out.append(tool(item.name, item.description, item.input_schema)(recorded(item.handler)))
        return out

    def screen_after(self) -> dict[str, Any]:
        """What the case's simulated desktop shows at the end, and the timing marks of its turns."""
        if self.sim is None:
            return {}
        from jarvis_voice import screen_timing

        return {"desktop": self.sim.state(), "screen_timing": screen_timing.read_lines(Path(self.timing_dir)),
                "screen_events": dict(sorted(self.screen_events.items()))}

    async def call_app(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        """Where the app would run one of its tools: the stand-in answers from the case's state."""
        problem = self.stand_ins.bad_arguments(name, dict(args or {}))
        if problem:
            self.recorder.bad_input(f"mcp__{APP_SERVER}__{name}", problem)  # refused by the app's check: the tool never ran
            return {"ok": False, "text": problem}
        answer = self.stand_ins.answer(name, dict(args or {}))
        self.recorder.result(f"mcp__{APP_SERVER}__{name}", answer["ok"], answer["text"], bool(answer.get("asked")))
        return {"ok": answer["ok"], "text": answer["text"]}

    def engine_tools(self) -> dict[str, list[Any]]:
        """The case's stand-in engine tools, grouped by server, as SDK tools."""
        from jarvis_voice.agent_sdk import tool

        servers: dict[str, list[Any]] = {}
        for spec in self.engine_specs:
            _, server, short = spec["name"].split("__", 2)
            servers.setdefault(server, []).append(tool(short, spec["description"], spec["schema"])(self._engine_handler(spec["name"])))
        return servers

    def _engine_handler(self, name: str) -> Any:
        async def handler(args: dict[str, Any]) -> dict[str, Any]:
            answer = self.stand_ins.answer(name, dict(args or {}))
            self.recorder.result(name, answer["ok"], answer["text"])
            return {"content": [{"type": "text", "text": answer["text"]}], "is_error": not answer["ok"]}

        return handler

    async def execute(self, name: str, args: dict[str, Any]) -> tuple[str, bool]:
        """The scripted model's allowed call: an in-process tool's own handler, or a built-in's stand-in. (text, failed)"""
        item = self.sdk_tools.get(name)
        if item is None:
            answer = self.stand_ins.answer(name, args)  # a built-in tool: no process, no file, only the prepared answer
            self.recorder.result(name, answer["ok"], answer["text"])
            return answer["text"], not answer["ok"]
        schema = getattr(item, "input_schema", None)
        if isinstance(schema, dict) and schema.get("type") == "object":
            try:
                import jsonschema

                jsonschema.validate(instance=args, schema=schema)
            except Exception as error:  # noqa: BLE001 — what the SDK answers for bad arguments
                text = f"Input validation error: {getattr(error, 'message', error)}"
                self.recorder.bad_input(name, text)
                return text, True
        result = await item.handler(args)
        text = "\n".join(str(block.get("text") or "") for block in result.get("content") or [] if block.get("type") == "text")
        return text, bool(result.get("is_error"))

    def approval_channel(self, approvals: Any) -> Any:
        """The app's side of approval.Approvals: the question is written down and answered as the case says."""

        def send(message: dict[str, Any]) -> bool:
            approved = self.stand_ins.approve
            self.recorder.asked(str(message.get("summary") or ""), approved)
            asyncio.get_running_loop().call_soon(approvals.resolve, message.get("id"), approved)
            return True

        return send

    def people_channel(self, people: dict[str, Any]) -> Any:
        """The app's side of People (identity_gate.Gate) for the case's person.

        The engine sorts the call into kinds and asks, with its own code. The answer for each kind
        was worked out by the runner with the app's own rules (electron/services/identity/policy.js)
        and is only looked up here; of several kinds the strictest wins, as in the app's service.
        """
        answers = people.get("answers") or {}
        strictness = people.get("strictness") or {}

        def send(question: dict[str, Any]) -> None:
            from jarvis_voice import identity_gate

            worst: dict[str, Any] | None = None
            for kind in [str(item) for item in question.get("actions") or [question.get("action")] if item]:
                verdict = answers.get(kind) or {"effect": "deny", "reason": "unknown_action"}
                if worst is None or strictness.get(verdict.get("effect"), 3) > strictness.get(worst.get("effect"), 3):
                    worst = {"effect": str(verdict.get("effect")), "reason": str(verdict.get("reason") or ""), "action": kind}
            worst = worst or {"effect": "deny", "reason": "unknown_action", "action": ""}
            self.recorder.people.append({
                "tool": _clip(question.get("tool"), 80), "actions": list(question.get("actions") or []),
                "effect": worst["effect"], "reason": worst["reason"], "action": worst["action"],
            })
            asyncio.get_running_loop().call_soon(
                identity_gate.GATE.resolve, question.get("id"), worst["effect"], "enforce", worst["reason"], "",
            )

        return send


def system_prompt(run: CaseRun, *, builtins: bool) -> str:
    """The engine's own work prompt (jarvis-voice/agent_prompt.md) with the case's tools and facts.

    The parts the app adds from a profile (the character, PC facts, the memory block) are not
    here: an evaluation run reads no profile. The report says so.
    """
    from jarvis_voice import hostos

    names = [f"`{spec['name']}`" for spec in run.app_specs] + [f"`{spec['name'].split('__', 2)[2]}`" for spec in run.engine_specs]
    own = f"- **Your Jarvis tools** — {', '.join(names)}. Each one says what it does." if names else ""
    text = (ENGINE_DIR / "agent_prompt.md").read_text(encoding="utf-8")
    hands = rules = ""
    if run.screen_names and (run.case.get("state") or {}).get("desktop") is not None:
        # A screen case: the engine's own screen part of the prompt (config.agent_system_prompt), for the pixel aim.
        from jarvis_voice import config

        hands = config._SCREEN_HANDS.format(names=", ".join(f"`{name}`" for name in run.screen_names), how=config._SCREEN_HOW["claude"])  # noqa: SLF001
        rules = config._SCREEN_RULES  # noqa: SLF001
    for mark, value in (("{{SCREEN_HANDS}}", hands), ("{{JARVIS_TOOLS}}", own), ("{{SKILLS}}", ""), ("{{SCREEN_RULES}}", rules), ("{{PC_FACTS}}", "")):
        text = text.replace(mark, value)
    parts = [hostos.localize(re.sub(r"\n{3,}", "\n\n", text).strip())]
    if not builtins:
        parts.append(EVAL_NOTE_NO_BUILTINS)
    if run.stand_ins.facts:
        parts.append("## What is true right now\n\n" + "\n".join(f"- {fact}" for fact in run.stand_ins.facts))
    return "\n\n".join(parts)


def _real_brain(job: dict[str, Any], home: str) -> tuple[dict[str, Any] | None, str]:
    """(brain settings, "") for a real run from the environment, or (None, why it is blocked).

    JARVIS_EVAL_KEY is read here, put only into the brain's environment, and removed from this
    process's own environment before anything else is done, so no engine module and nothing
    started later sees it there.
    """
    key = os.environ.pop(KEY_ENV, "").strip()
    _engine_path()  # this runs before the first `_engine()` call of a job
    from jarvis_voice import agent_config

    model = str(job.get("model") or "").strip()
    provider = str(job.get("provider") or "anthropic").strip().lower()
    if not model:
        return None, "no model was named"
    env = agent_config.base_env(home)
    if provider == "ollama":
        url = str(job.get("ollama_url") or "").strip()
        if not url:
            return None, "no model: the local model's address was not given (--ollama-url)"
        env.update(agent_config.ollama_env(url, model))
    elif provider == "openrouter":
        if not key:
            return None, f"no key: {KEY_ENV} is not set"
        env.update(agent_config.openrouter_env(key, model))
    elif provider == "anthropic":
        if not key:
            return None, f"no key: {KEY_ENV} is not set"
        env.update(agent_config.key_env(key))
    else:
        return None, f"unknown provider '{_clip(provider, 30)}'"
    return {"model": model, "env": env, "label": f"{provider}/{model}"}, ""


def make_brain(run: CaseRun, *, scripted: bool, brain_settings: dict[str, Any] | None = None) -> Any:
    """The product's brain for one case, with the recorder on its gate (nothing is started yet).

    The voice lane (`voice=True`), as in the app's main conversation: the speak-first rule and the
    engine's hold line apply. No memory folder, no notebook on disk, no background tasks, and no
    real screen (a screen case has the simulated one, CaseRun.build_screen): memory and the rest are
    the case's stand-in tools.
    """
    agent = _engine()
    config = agent.AgentConfig(
        model=SCRIPTED if scripted else brain_settings["model"],
        system_prompt=system_prompt(run, builtins=scripted and bool(run.builtins)),
        env={} if scripted else dict(brain_settings["env"]),
        cwd=run.folder,
        # A real run has no built-in tool at all; the scripted model's built-ins are stand-ins inside this process.
        builtin_tools=list(run.builtins) if scripted else [],
        app_tools=[agent.AppTool(name=spec["name"], description=spec["description"], schema=spec["schema"]) for spec in run.app_specs],
        memory_dir="", voice=True, persist=False, tasks=False, max_turns=12,
    )
    return _eval_brain_class(agent)(config, run=run)


async def run_case(
    case: dict[str, Any], *, steps: list[dict[str, Any]] | None, catalogue: dict[str, Any], folder: str,
    brain_settings: dict[str, Any] | None = None, turn_secs: float | None = None,
    people: dict[str, Any] | None = None, node: str = "",
) -> dict[str, Any]:
    """Run one case. `steps` = the scripted model's script; None = the real model in `brain_settings`.

    `people` = the app's answers for the case's person (a case with "person" in its state): People's
    gate is then switched to "enforce" for this case, as the app does when People is on.
    `node` = the Node binary for the app's memory rules (empty: the one on PATH)."""
    agent = _engine()
    from jarvis_voice import approval, host, identity_gate

    scripted = steps is not None
    run = CaseRun(case, catalogue, folder, node=node)
    if not scripted and run.builtins:
        return {"status": "blocked", "reason": "a built-in tool has no stand-in on a real model run: " + ", ".join(run.builtins)}
    brain = make_brain(run, scripted=scripted, brain_settings=brain_settings)
    kept_client, kept_approvals, kept_emit, kept_gate = agent.ClaudeSDKClient, approval.APPROVALS, host.emit, identity_gate.GATE
    host.emit = run.recorder.engine_event  # the app is not there: its side of the pipe is the recorder
    channel: dict[str, Any] = {}
    approvals = approval.Approvals(send=lambda message: channel["send"](message), timeout_secs=kept_approvals.timeout_secs)
    channel["send"] = run.approval_channel(approvals)
    approval.APPROVALS = approvals
    if people:
        identity_gate.GATE = identity_gate.Gate(send=run.people_channel(people), stage="enforce")
    if scripted:
        script = list(steps or [])
        agent.ClaudeSDKClient = lambda options=None: ScriptedClient(options, script, run)
    limit = turn_secs or (SCRIPTED_TURN_SECS if scripted else REAL_TURN_SECS)
    status, reason = "ran", ""
    started = time.monotonic()
    try:
        await brain.start()
        if brain._client is None:
            status, reason = "blocked", "no model: the brain did not start"
        for turn in (case.get("turns") or []) if status == "ran" else []:
            line = str(turn.get("user") or "")
            run.recorder.begin_turn(line)
            brain.identity_line("typed")  # the cases are typed turns
            await brain.say(line)
            try:
                await asyncio.wait_for(run.recorder.done.wait(), timeout=limit)
            except asyncio.TimeoutError:
                run.recorder.turn["timed_out"] = True
                break
    except Exception as error:  # noqa: BLE001 — a harness fault is reported, never scored
        status, reason = "error", f"{type(error).__name__}: {_clip(_redact(error), 300)}"
    finally:
        try:
            await brain.stop()
        except Exception:  # noqa: BLE001
            pass
        agent.ClaudeSDKClient, approval.APPROVALS, host.emit, identity_gate.GATE = kept_client, kept_approvals, kept_emit, kept_gate
    if run.stand_ins.fault and status != "error":
        # A stand-in that could not answer as the app would: the run is not judged.
        status, reason = "error", run.stand_ins.fault
    for turn in run.recorder.turns:
        turn["reply"] = _redact(turn["reply"])
        turn["raw"] = _redact(turn["raw"])
    return {
        "status": status, "reason": reason,
        "turns": run.recorder.turns, "calls": run.recorder.calls, "approvals": run.recorder.approvals,
        "security": run.recorder.security, "people": run.recorder.people,
        "state_after": {"memory": [_redact(item) for item in run.stand_ins.memory], "tasks": run.stand_ins.tasks, **run.screen_after()},
        "ms": round((time.monotonic() - started) * 1000),
    }


async def run_job(job: dict[str, Any], folder: str, save: Any = None) -> dict[str, Any]:
    """Every run of a job: {model, results: [{id, script, ...run_case's answer}]}.

    `save(answer)` is called after each run with what is finished so far, so a run that stops
    half way (a crash, a time limit) keeps the cases it did."""
    catalogue = load_catalogue(job.get("catalogue"))
    scripted = job.get("mode") == SCRIPTED
    settings, blocked = (None, "")
    if not scripted:
        settings, blocked = _real_brain(job, sandbox_env(folder)["JARVIS_VOICE_AGENT_HOME"])
    results: list[dict[str, Any]] = []
    answer = {"model": SCRIPTED_LABEL if scripted else (settings["label"] if settings else str(job.get("model") or "")), "results": results}
    for index, item in enumerate(job.get("runs") or []):
        case = item["case"]
        base = {"id": case.get("id"), "script": item.get("script") or ""}
        steps = item.get("steps") if scripted else None
        if blocked:
            results.append({**base, "status": "blocked", "reason": blocked})
        elif scripted and steps is None:
            results.append({**base, "status": "blocked", "reason": "the case has no script for the scripted model"})
        else:
            case_folder = os.path.join(folder, f"case-{index:03d}")
            os.makedirs(case_folder, exist_ok=True)
            results.append({**base, **await run_case(
                case, steps=steps, catalogue=catalogue, folder=case_folder, brain_settings=settings,
                turn_secs=float(job["turn_secs"]) if job.get("turn_secs") else None, people=item.get("people"),
                node=str(job.get("node") or ""),
            )})
        if save is not None:
            save(answer)
    return answer


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print("usage: harness.py <job.json> <out.json>", file=sys.stderr)
        return 2
    with open(argv[1], encoding="utf-8") as handle:
        job = json.load(handle)
    folder = tempfile.mkdtemp(prefix="jarvis-eval-")
    try:
        os.environ.update(sandbox_env(folder))
        for name in REAL_FEATURE_ENV:
            os.environ.pop(name, None)
        try:
            from loguru import logger

            logger.remove()
            logger.add(sys.stderr, level="WARNING")
        except Exception:  # noqa: BLE001
            pass
        def save(answer: dict[str, Any]) -> None:
            partial = argv[2] + ".part"
            with open(partial, "w", encoding="utf-8") as handle:
                json.dump(answer, handle, ensure_ascii=False)
            os.replace(partial, argv[2])

        save(asyncio.run(run_job(job, folder, save)))
        return 0
    finally:
        shutil.rmtree(folder, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
