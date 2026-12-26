"""Written from docs/cleanroom/agent-parts.md (clean-room, 24 Dec 2026).

`AppToolsMixin`: the tools the brain runs inside the engine itself, with no round trip to the app
(the phone message is only an engine stdout event): the character choosing its own name, a note to
the phone, the list of what Jarvis can do, undo of its own file changes, lean mode's
open / remember / recall / forget, and deep research.

tests/node/eval-runner.test.js reads this file as text: every tool name of the eval catalogue that
lives here must be written as a double-quoted literal ("choose_my_name", "message_phone",
"what_can_you_do", "undo_last_change", "list_recent_changes", "deep_research").

No handler raises for a store, lean or research failure: the model gets an error text instead.
"""

from __future__ import annotations

import asyncio
import re
from typing import Any

from loguru import logger

from jarvis_voice import hostos
from jarvis_voice.agent_words import _clip

PHONE_TEXT_CHARS = 300
RESEARCH_SOURCES_MAX = 6
_DEPTHS = ["quick", "normal", "deep"]
_DISCONNECT_SECS = 5.0
_WHITESPACE = re.compile(r"\s+")


def _answer(text: str, error: bool = False) -> dict[str, Any]:
    out: dict[str, Any] = {"content": [{"type": "text", "text": text}]}
    if error:
        out["is_error"] = True
    return out


def tool(name: str, description: str, schema: dict) -> Any:
    """`agent_sdk.tool`, looked up when called (tests patch the SDK module). Kept as a plain `tool(
    "<name>", ...)` call so the eval probe finds each tool name in this file."""
    from jarvis_voice import agent_sdk

    return agent_sdk.tool(name, description, schema)


def _yes(value: Any) -> bool:
    return value is True or str(value).strip().lower() == "true"


class AppToolsMixin:
    """The brain's in-process tools (part of AgentBrain)."""

    # ── The character's own name ─────────────────────────────────────────────

    def _name_tool(self) -> Any:
        description = (
            "Pick the name you will go by from now on, once you have settled on one together with them. "
            "It must be a real first name of 2 to 24 letters."
        )
        schema = {"type": "object", "properties": {
            "name": {"type": "string", "description": "The first name you chose (2 to 24 letters)."},
        }, "required": ["name"]}

        async def handler(args: Any) -> dict[str, Any]:
            life = self._config.life
            wanted = str((args or {}).get("name") or "")
            saved = life.set_name(wanted) if life is not None else ""
            if not saved:
                return _answer("That name was not kept: use one real first name of 2 to 24 letters.", error=True)
            await self._emit("life", {"character": life.character_id, "name": saved})
            self._hush_rest = self._spoke  # they already heard it: the rest of the reply is not spoken
            return _answer(
                f"Saved: you are {saved} now, and the name stays yours. They have already heard it, so end "
                "this turn without saying it again or mentioning that it was saved."
            )

        return tool("choose_my_name", description, schema)(handler)

    # ── A note to their phone ────────────────────────────────────────────────

    def _phone_tool(self) -> Any:
        description = (
            "Send a short message to their phone through the Jarvis phone app, for something they should "
            f"see when they are away from the computer. Plain text, at most {PHONE_TEXT_CHARS} characters."
        )
        schema = {"type": "object", "properties": {
            "text": {"type": "string", "description": f"The message, at most {PHONE_TEXT_CHARS} characters."},
        }, "required": ["text"]}

        async def handler(args: Any) -> dict[str, Any]:
            from jarvis_voice import host

            text = _WHITESPACE.sub(" ", str((args or {}).get("text") or "")).strip()[:PHONE_TEXT_CHARS]
            if not text:
                return _answer("Nothing was sent: the message was empty.", error=True)
            host.emit("phone", text=text)
            return _answer("Sent to their phone. It shows up there if notifications are switched on in the "
                           "Jarvis phone app.")

        return tool("message_phone", description, schema)(handler)

    # ── What Jarvis can do ───────────────────────────────────────────────────

    def _capabilities_tool(self) -> Any:
        caps = list(self._config.capabilities or [])
        description = (
            "List what you can and cannot do in this session, and why some things are switched off. Use it "
            "when they ask what you can do, or before you say that something is impossible."
        )
        schema = {"type": "object", "properties": {
            "detail": {"type": "boolean", "description": "true for the longer list with every item."},
        }}

        async def handler(args: Any) -> dict[str, Any]:
            from jarvis_voice import capabilities, self_state

            detail = (args or {}).get("detail") is True
            text = None
            if self_state.active():
                channel_of = getattr(self, "_speaker_channel", None)
                channel = channel_of() if callable(channel_of) else "voice"
                text = await self_state.registry_capabilities(channel, caps, detail)
            if not text:
                text = capabilities.full_text(caps, detail=detail)
            return _answer(text)

        return tool("what_can_you_do", description, schema)(handler)

    # ── Undo of its own file changes ─────────────────────────────────────────

    def _undo_tools(self) -> list[Any]:
        from jarvis_voice import undo

        store = self._undo
        limit = getattr(store, "max_changes", None) or undo.MAX_CHANGES
        shell = "PowerShell command" if hostos.IS_WINDOWS else "command"
        undo_description = (
            f"Put back the files you changed or deleted yourself, with Write, Edit or a {shell}. Use it "
            f"when they want your change reversed. Only your own last {limit} changes are kept. A file "
            "someone changed after you is left alone unless force is true, and force is only for after "
            "they confirmed it."
        )
        undo_schema = {"type": "object", "properties": {
            "count": {"type": "integer", "description": f"How many of your latest changes to put back (at most {limit})."},
            "whole_request": {"type": "boolean",
                              "description": "true puts back every change made for their last request together."},
            "force": {"type": "boolean",
                      "description": "true also overwrites later edits; only after they said yes to that."},
        }}
        list_description = (
            f"Show your recent file changes that can still be put back (the newest {limit} are kept), "
            "grouped by the request they were made for."
        )

        async def undo_handler(args: Any) -> dict[str, Any]:
            args = args or {}
            try:
                count = int(args.get("count") or 1)
            except (TypeError, ValueError):
                count = 1
            force = _yes(args.get("force"))
            try:
                if args.get("whole_request") is True:
                    text = await asyncio.to_thread(store.undo_turn, force)
                else:
                    text = await asyncio.to_thread(store.undo, count, force)
            except Exception as exc:
                return _answer(f"Undo did not work: {type(exc).__name__}: {exc}", error=True)
            return _answer(str(text))

        async def list_handler(args: Any) -> dict[str, Any]:
            try:
                text = await asyncio.to_thread(store.list_recent)
            except Exception as exc:
                return _answer(f"The list of changes could not be read: {type(exc).__name__}: {exc}", error=True)
            return _answer(str(text))

        return [
            tool("undo_last_change", undo_description, undo_schema)(undo_handler),
            tool("list_recent_changes", list_description, {"type": "object", "properties": {}})(list_handler),
        ]

    # ── Lean mode ────────────────────────────────────────────────────────────

    def _open_tool(self) -> Any:
        from jarvis_voice import lean

        async def handler(args: Any) -> dict[str, Any]:
            try:
                ok, text = await asyncio.to_thread(lean.open_target, (args or {}).get("target"))
            except Exception as exc:
                ok, text = False, f"Could not open it ({type(exc).__name__})."
            return _answer(text, error=not ok)

        return tool(lean.OPEN_TOOL, lean.OPEN_DESCRIPTION, lean.OPEN_SCHEMA)(handler)

    def _remember_tool(self) -> Any:
        from jarvis_voice import lean

        async def handler(args: Any) -> dict[str, Any]:
            closed = self._memory_closed()
            if closed:
                return _answer(closed, error=True)
            fact = self._their_fact((args or {}).get("fact"))
            try:
                ok, text = await asyncio.to_thread(lean.save_memory, self._config.memory_dir, fact)
            except Exception as exc:
                ok, text = False, f"Not saved ({type(exc).__name__})."
            self._memory_changed(text)
            return _answer(text, error=not ok)

        return tool(lean.REMEMBER_TOOL, lean.REMEMBER_DESCRIPTION, lean.REMEMBER_SCHEMA)(handler)

    def _recall_tool(self) -> Any:
        from jarvis_voice import lean

        async def handler(args: Any) -> dict[str, Any]:
            closed = self._memory_closed()
            if closed:
                return _answer(closed, error=True)
            query = (args or {}).get("query")
            folder = self._config.memory_dir
            try:
                ok, text = await asyncio.to_thread(lean.recall_memory, folder, query)
            except Exception as exc:
                ok, text = False, f"Memory could not be read ({type(exc).__name__})."
            if ok:
                text = await self._lean_recall_again(query, text, folder)
            return _answer(text, error=not ok)

        return tool(lean.RECALL_TOOL, lean.RECALL_DESCRIPTION, lean.RECALL_SCHEMA)(handler)

    async def _lean_recall_again(self, query: Any, text: str, folder: str) -> str:
        """Plan I14: nothing matched, so look once more with other words (recall_retry decides)."""
        from jarvis_voice import lean, recall_retry

        async def search(words: str) -> tuple[bool, str]:
            return await asyncio.to_thread(lean.recall_memory, folder, words)

        try:
            better = await recall_retry.for_brain(self, query, text, search)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.debug(f"brain: second lean memory search failed — {type(exc).__name__}: {exc}")
            return text
        return better or text

    def _forget_tool(self) -> Any:
        from jarvis_voice import honesty, lean

        async def handler(args: Any) -> dict[str, Any]:
            closed = self._memory_closed()
            if closed:
                return _answer(closed, error=True)
            self._lean_forget_ran = True
            try:
                ok, text = await asyncio.to_thread(lean.forget_memory, self._config.memory_dir, (args or {}).get("query"))
            except Exception as exc:
                ok, text = False, f"Nothing was deleted ({type(exc).__name__})."
            self._memory_changed(text)
            if ok and str(text).startswith(lean.FORGET_DONE):
                await self._claims_made_true(frozenset({honesty.FORGOT}))
            return _answer(text, error=not ok)

        return tool(lean.FORGET_TOOL, lean.FORGET_DESCRIPTION, lean.FORGET_SCHEMA)(handler)

    # ── Research ─────────────────────────────────────────────────────────────

    def _research_tool(self) -> Any:
        description = (
            "Research a question properly: search the web, read the best pages and write a short report "
            "with its sources. It takes a while, so tell them first that you are on it. depth quick reads "
            "about 3 pages, normal about 6, deep about 12. sources: up to "
            f"{RESEARCH_SOURCES_MAX} links or local files they named (web pages, PDF, Word, text or Markdown files)."
        )
        schema = {"type": "object", "properties": {
            "question": {"type": "string", "description": "What to find out, in full."},
            "depth": {"type": "string", "enum": list(_DEPTHS), "description": "quick, normal (the usual) or deep."},
            "sources": {"type": "array", "items": {"type": "string"},
                        "description": f"Links or file paths they gave, at most {RESEARCH_SOURCES_MAX}."},
        }, "required": ["question"]}

        async def handler(args: Any) -> dict[str, Any]:
            from jarvis_voice import research

            args = args or {}
            question = str(args.get("question") or "").strip()
            if not question:
                return _answer("Nothing to research: the question was empty.", error=True)
            depth = str(args.get("depth") or "normal").strip().lower() or "normal"
            raw = args.get("sources")
            sources = [str(item) for item in raw[:RESEARCH_SOURCES_MAX]] if isinstance(raw, list) else None
            names = {getattr(spec, "name", "") for spec in (self._config.app_tools or [])}
            if self._call_app is not None and "web_search" in names:
                search = research.app_search(self._call_app)
            else:
                search = research.plain_search
            try:
                outcome = await research.run(question, ask=self._research_ask(), search=search, depth=depth,
                                             sources=sources)
            except Exception as exc:
                logger.warning(f"brain: research stopped — {type(exc).__name__}: {exc}")
                return _answer(f"The research failed this time ({_clip(str(exc) or type(exc).__name__, 200)}). "
                               "What it found so far is kept, so running it again carries on from there.",
                               error=True)
            return _answer(research.tool_text(outcome), error=not outcome.ok)

        return tool("deep_research", description, schema)(handler)

    def _past_research_tool(self) -> Any:
        from jarvis_voice import research_history

        async def handler(args: Any) -> dict[str, Any]:
            text, failed = await asyncio.to_thread(research_history.tool_text, args or {})
            answer = _answer(text)
            answer["is_error"] = bool(failed)  # always present: "nothing saved" is an answer, not an error
            return answer

        return tool(research_history.TOOL_NAME, research_history.TOOL_DESCRIPTION,
                    research_history.TOOL_SCHEMA)(handler)

    # ── Other ────────────────────────────────────────────────────────────────

    async def _file_made(self, made: Any) -> None:
        await self._emit("document", made.event())

    def _research_route(self) -> tuple[str, dict, Any, str]:
        """(model, env, thinking, provider) for research's writing calls."""
        from jarvis_voice import brain_ladder

        config = self._config
        ladder = list(config.ladder or [])
        label = ladder[config.rung].label if ladder and 0 <= config.rung < len(ladder) else config.brain_label
        own = (config.model, dict(config.env), config.thinking, brain_ladder.provider_of(label))
        try:
            from jarvis_voice.tasks import runner as runner_mod

            runner = runner_mod.get_runner()
            if not getattr(runner.settings, "strong_brain", None):
                return own
            routes = runner.routes("research")
            if not routes:
                return own
            strong = routes[0]
            env = dict(strong.env)
            if env.get("CLAUDE_CODE_MAX_RETRIES") == brain_ladder.FAST_FAIL_RETRIES:
                env.pop("CLAUDE_CODE_MAX_RETRIES")  # research waits for its own brain, it does not fail over fast
            return strong.model, env, strong.thinking, brain_ladder.provider_of(strong.label)
        except Exception as exc:
            logger.debug(f"brain: research uses the brain's own route — {type(exc).__name__}: {exc}")
            return own

    def _research_ask(self) -> Any:
        """The ask function research writes with; a failing strong brain hands over to the brain's own."""
        from jarvis_voice import brain_ladder, research

        config = self._config
        model, env, thinking, provider = self._research_route()
        chosen = research.sdk_ask(model, env, thinking=thinking, provider=provider)
        ladder = list(config.ladder or [])
        label = ladder[config.rung].label if ladder and 0 <= config.rung < len(ladder) else config.brain_label
        own_provider = brain_ladder.provider_of(label)
        if model == config.model and provider == own_provider:
            return chosen
        state = {"own": None}

        async def ask(prompt: str) -> str:
            if state["own"] is None:
                try:
                    return await chosen(prompt)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    logger.warning(f"brain: the strong brain failed on research ({_clip(str(exc), 120)}) — "
                                   "the brain's own route takes over")
                    state["own"] = research.sdk_ask(config.model, dict(config.env), thinking=config.thinking,
                                                    provider=own_provider)
            return await state["own"](prompt)

        return ask

    @staticmethod
    async def _disconnect(client: Any) -> None:
        try:
            await asyncio.wait_for(client.disconnect(), _DISCONNECT_SECS)
        except Exception as exc:  # closing is best effort
            logger.debug(f"brain: disconnect — {type(exc).__name__}: {exc}")
