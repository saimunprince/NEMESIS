"""AgentBrain's in-process tools: name, phone, capabilities, undo, open, remember / recall /
forget, research. Split out of agent.py as a mixin; AgentBrain inherits it."""

from __future__ import annotations

import asyncio
from typing import Any, TYPE_CHECKING

from loguru import logger

from jarvis_voice import honesty, host, hostos, lean, research
from jarvis_voice.agent_sdk import tool
from jarvis_voice.agent_words import _clip

if TYPE_CHECKING:
    from jarvis_voice.agent_sdk import ClaudeSDKClient


class AppToolsMixin:
    """In-process app tools (part of AgentBrain)."""

    def _name_tool(self) -> Any:
        """`choose_my_name`: us ka khud chuna hua naam (ya user ka diya hua) — hamesha ke liye us ka."""
        life = self._config.life

        async def handler(args: dict[str, Any]) -> dict[str, Any]:
            name = life.set_name((args or {}).get("name"))
            if not name:
                return {
                    "content": [{"type": "text", "text": "That name did not save — use a real first name of 2 to 24 letters. Choose again."}],
                    "is_error": True,
                }
            await self._emit("life", {"character": life.character_id, "name": name})
            # Wo naam bol chuki hoti hai (pehle bolo, phir tool): baat dohrana awaaz mein ajeeb lagta hai.
            # Pehle kuch na bola ho (tool pehle chala) to jawab khula rehta hai.
            self._hush_rest = self._spoke
            return {"content": [{"type": "text", "text": (
                f"Saved: your name is {name} now, and it stays yours. They already heard what you said, so end your turn here — "
                "no need to repeat yourself or mention the saving."
            )}]}

        return tool(
            "choose_my_name",
            "Keep the name you chose for yourself — or the one they gave you — so it stays yours from now on. Call it quietly in the "
            "same reply where you say the name, without waiting for their reaction. It is not a task, so it needs no announcement.",
            {"type": "object", "properties": {"name": {"type": "string", "description": 'Only the name, e.g. "Zoya".'}}, "required": ["name"]},
        )(handler)

    def _phone_tool(self) -> Any:
        """`message_phone`: a short notification on the user's phone (the app sends it)."""

        async def handler(args: dict[str, Any]) -> dict[str, Any]:
            text = " ".join(str((args or {}).get("text") or "").split())[:300]
            if not text:
                return {"content": [{"type": "text", "text": "Nothing was sent: write the message in `text`."}], "is_error": True}
            host.emit("phone", text=text)
            return {"content": [{"type": "text", "text": (
                "Sent to their phone. It arrives as a notification if they turned on notifications in the Jarvis phone app."
            )}]}

        return tool(
            "message_phone",
            "Send a short notification to their phone (the Jarvis phone app). Use it when they ask you to send something to their "
            "phone, and when a reminder or something important comes up while they are away from this computer (no answer from "
            "them, or the moment note says they stepped away). One or two plain sentences, in the language you are speaking.",
            {"type": "object", "properties": {"text": {"type": "string", "description": "The message, at most 300 characters."}}, "required": ["text"]},
        )(handler)

    def _capabilities_tool(self) -> Any:
        """`what_can_you_do`: the full capability list of this session, the off items with their reasons."""
        from jarvis_voice.capabilities import full_text

        from jarvis_voice import self_state

        caps = list(self._config.capabilities)

        async def handler(args: dict[str, Any]) -> dict[str, Any]:
            detail = (args or {}).get("detail") is True
            # Self-awareness on (self_state.py): the app's capability registry answers, with a reason and an
            # alternative for what is off. Off, or no list from the app: the engine's own list, as before.
            channel = getattr(self, "_speaker_channel", None)
            text = await self_state.registry_capabilities(channel() if callable(channel) else "voice", caps, detail) if self_state.active() else None
            return {"content": [{"type": "text", "text": text or full_text(caps, detail=detail)}]}

        return tool(
            "what_can_you_do",
            "The full list of what you can do in this conversation, including what is turned off and why. Use it when they ask "
            "what you can do, or why something is not working. Set `detail` to true to also get the tool and skill names.",
            {"type": "object", "properties": {"detail": {"type": "boolean", "description": "Also list tool and skill names (default false)."}}},
        )(handler)

    def _undo_tools(self) -> list[Any]:
        """`undo_last_change` and `list_recent_changes` (undo.py)."""
        store = self._undo
        assert store is not None

        def reply(text: str) -> dict[str, Any]:
            return {"content": [{"type": "text", "text": text}]}

        async def undo_handler(args: dict[str, Any]) -> dict[str, Any]:
            args = args or {}
            try:
                count = int(args.get("count") or 1)
            except (TypeError, ValueError):
                count = 1
            force = args.get("force") is True or str(args.get("force")).lower() == "true"
            try:
                return reply(await asyncio.to_thread(store.undo, count, force))
            except Exception as error:  # noqa: BLE001
                return {"content": [{"type": "text", "text": f"Undo did not work: {error}"}], "is_error": True}

        async def list_handler(_args: dict[str, Any]) -> dict[str, Any]:
            try:
                return reply(await asyncio.to_thread(store.list_recent))
            except Exception as error:  # noqa: BLE001
                return {"content": [{"type": "text", "text": f"Could not read recent changes: {error}"}], "is_error": True}

        return [
            tool(
                "undo_last_change",
                "Undo your own most recent file change(s) on this PC: a file you wrote or edited goes back to its previous content, "
                "a file you created is deleted, a file you deleted / moved / renamed with one simple " + ("PowerShell " if hostos.IS_WINDOWS else "") + "command comes back. "
                "Use it when they say \"undo that\" or \"put it back\". It refuses when the file was changed since; use force=true "
                "only after they confirm. Your memory folder is not covered.",
                {"type": "object", "properties": {
                    "count": {"type": "integer", "description": "How many recent changes to undo, newest first (default 1, at most 10)."},
                    "force": {"type": "boolean", "description": "Undo even if the file changed since (loses the newer changes). Default false."},
                }},
            )(undo_handler),
            tool(
                "list_recent_changes",
                "List your recent file changes that can be undone (newest first, at most 10).",
                {"type": "object", "properties": {}},
            )(list_handler),
        ]

    async def _file_made(self, made: Any) -> None:
        """documents.py made or changed a file: the app's chat shows it as a card (agent_service "document")."""
        await self._emit("document", made.event())

    def _open_tool(self) -> Any:
        """Lean mode's `open`: an app by its Start menu name, or an http(s) page (lean.open_target)."""

        @tool(lean.OPEN_TOOL, lean.OPEN_DESCRIPTION, lean.OPEN_SCHEMA)
        async def handler(args: dict[str, Any]) -> dict[str, Any]:
            try:
                ok, text = await asyncio.to_thread(lean.open_target, args.get("target"))
            except Exception as error:  # noqa: BLE001 — the brain gets a plain answer, never a crash
                ok, text = False, f"It could not be opened ({type(error).__name__})."
            logger.info(f"Agent: open — {'ok' if ok else 'not run'}")
            return {"content": [{"type": "text", "text": text}], **({} if ok else {"is_error": True})}

        return handler

    def _remember_tool(self) -> Any:
        """Lean mode's `remember`: one fact in, a note + its MEMORY.md line in the memory folder (lean.save_memory)."""
        memory_dir = self._config.memory_dir

        @tool(lean.REMEMBER_TOOL, lean.REMEMBER_DESCRIPTION, lean.REMEMBER_SCHEMA)
        async def handler(args: dict[str, Any]) -> dict[str, Any]:
            closed = self._memory_closed()  # People: memory is closed for this person
            if closed:
                return {"content": [{"type": "text", "text": closed}], "is_error": True}
            try:
                ok, text = await asyncio.to_thread(lean.save_memory, memory_dir, self._their_fact((args or {}).get("fact")))
            except Exception as error:  # noqa: BLE001 — the brain gets a plain answer, never a crash
                ok, text = False, f"Nothing was saved ({type(error).__name__})."
            logger.info(f"Agent: remember — {'saved' if ok else 'not saved'}")
            self._memory_changed(text)
            return {"content": [{"type": "text", "text": text}], **({} if ok else {"is_error": True})}

        return handler

    def _recall_tool(self) -> Any:
        """Lean mode's `recall`: the memory folder's notes that match a few words (lean.recall_memory)."""
        memory_dir = self._config.memory_dir

        @tool(lean.RECALL_TOOL, lean.RECALL_DESCRIPTION, lean.RECALL_SCHEMA)
        async def handler(args: dict[str, Any]) -> dict[str, Any]:
            closed = self._memory_closed()  # People: memory is closed for this person
            if closed:
                return {"content": [{"type": "text", "text": closed}], "is_error": True}
            try:
                ok, text = await asyncio.to_thread(lean.recall_memory, memory_dir, (args or {}).get("query"))
            except Exception as error:  # noqa: BLE001 — the brain gets a plain answer, never a crash
                ok, text = False, f"Memory could not be read ({type(error).__name__})."
            logger.info(f"Agent: recall — {'ok' if ok else 'failed'}")
            return {"content": [{"type": "text", "text": text}], **({} if ok else {"is_error": True})}

        return handler

    def _forget_tool(self) -> Any:
        """Lean mode's `forget`: deletes the one matching note and its MEMORY.md line (lean.forget_memory)."""
        memory_dir = self._config.memory_dir

        @tool(lean.FORGET_TOOL, lean.FORGET_DESCRIPTION, lean.FORGET_SCHEMA)
        async def handler(args: dict[str, Any]) -> dict[str, Any]:
            closed = self._memory_closed()  # People: memory is closed for this person
            if closed:
                return {"content": [{"type": "text", "text": closed}], "is_error": True}
            self._lean_forget_ran = True
            try:
                ok, text = await asyncio.to_thread(lean.forget_memory, memory_dir, (args or {}).get("query"))
            except Exception as error:  # noqa: BLE001 — the brain gets a plain answer, never a crash
                ok, text = False, f"Nothing was deleted ({type(error).__name__})."
            logger.info(f"Agent: forget — {_clip(text, 120) if ok else 'failed'}")
            self._memory_changed(text)
            if ok and text.startswith(lean.FORGET_DONE):
                # Only a real deletion makes a "deleted" claim true (several / no matches delete nothing).
                await self._claims_made_true(frozenset({honesty.FORGOT}))
            return {"content": [{"type": "text", "text": text}], **({} if ok else {"is_error": True})}

        return handler

    def _research_tool(self) -> Any:
        """`deep_research`: plan → search → fetch → cited report, quotes checked in code (research.py)."""
        config = self._config
        tool_names = {spec.name for spec in config.app_tools}
        search = research.app_search(self._call_app) if self._call_app is not None and "web_search" in tool_names else research.plain_search

        async def handler(args: dict[str, Any]) -> dict[str, Any]:
            question = str((args or {}).get("question") or "").strip()
            if not question:
                return {"content": [{"type": "text", "text": "Nothing was researched: write the question in `question`."}], "is_error": True}
            depth = str((args or {}).get("depth") or "normal").lower()
            sources = (args or {}).get("sources")
            try:
                outcome = await research.run(
                    question, ask=research.sdk_ask(config.model, dict(config.env), thinking=config.thinking), search=search, depth=depth,
                    sources=[str(item) for item in sources][:6] if isinstance(sources, list) else None,
                )
            except Exception as error:  # noqa: BLE001
                logger.warning(f"Agent: deep_research failed — {type(error).__name__}: {error}")
                return {"content": [{"type": "text", "text": f"Research failed: {error}. Progress is saved; running it again continues."}], "is_error": True}
            return {"content": [{"type": "text", "text": research.tool_text(outcome)}], "is_error": not outcome.ok}

        return tool(
            "deep_research",
            "Research a question properly on the web: plans sub-questions, reads several pages, and saves a Markdown report with "
            "numbered sources and quotes checked against the pages (Documents/Jarvis Data/research). Takes a few minutes. Use it when "
            "they ask you to research, investigate or compare something in depth — not for a quick fact (use web search for that). "
            "Running the same question again continues an unfinished run.",
            {"type": "object", "properties": {
                "question": {"type": "string", "description": "The research question, in English, self-contained."},
                "depth": {"type": "string", "enum": ["quick", "normal", "deep"], "description": "quick ≈5 pages, normal ≈8, deep ≈12."},
                "sources": {"type": "array", "items": {"type": "string"}, "description":
                    "Optional: links, or local .txt/.md/.html/.pdf files from Documents, Desktop or Downloads, to read first (at most 6)."},
            }, "required": ["question"]},
        )(handler)

    def _past_research_tool(self) -> Any:
        """`past_research`: list / search reports saved by earlier deep_research runs (research_history.py)."""
        from jarvis_voice import research_history

        async def handler(args: dict[str, Any]) -> dict[str, Any]:
            text, is_error = await asyncio.to_thread(research_history.tool_text, args or {})
            return {"content": [{"type": "text", "text": text}], "is_error": is_error}

        return tool(research_history.TOOL_NAME, research_history.TOOL_DESCRIPTION, research_history.TOOL_SCHEMA)(handler)

    @staticmethod
    async def _disconnect(client: ClaudeSDKClient) -> None:
        try:
            await asyncio.wait_for(client.disconnect(), timeout=5)
        except Exception as error:  # noqa: BLE001
            logger.debug(f"While stopping the agent process: {error}")
