"""Typed memory lines ("remember …", "forget …", "what do you know about …") handled without
the model, and the save / forget fallbacks from the user's own line. Split out of agent.py."""

from __future__ import annotations

import asyncio
from typing import Any

from loguru import logger

from jarvis_voice import honesty, lean
from jarvis_voice.agent_words import _clip


class TypedMemoryMixin:
    """Typed memory lines (part of AgentBrain)."""

    def _their_fact(self, fact: Any) -> Any:
        """Lean: the fact a remember call (tool or typed) saves. When their line asked to remember
        and was Banglish / Bangla, their own words go with it, or replace a lossy English one
        (lean.fact_with_their_words: "Their favourite food is phol aam." was saved for "amar priyo phol aam")."""
        claims = getattr(self, "_claims", None)
        if self._config.lean is None or not getattr(claims, "asked_to_remember", False):
            return fact
        return lean.fact_with_their_words(fact, self._line_to_keep()) or fact

    def _line_to_keep(self) -> str:
        """Their line as it may be stored: a PIN or one-time code given in answer is masked (pin_mask.py)."""
        kept = getattr(self, "_kept_line", None)
        return kept if isinstance(kept, str) else self._turn_line

    def _memory_changed(self, text: Any) -> None:
        """Lean: a save / delete went through — their next line tells the brain (lean.memory_news_note)."""
        change = lean.memory_change(text)
        if change is not None and self._config.lean is not None:
            news = getattr(self, "_lean_news", None)
            if news is None:
                news = self._lean_news = []
            news.append(change)

    def _typed_on(self) -> bool:
        """Lean chat with a memory folder: a typed `remember(...)` is run by the engine."""
        return self._config.lean is not None and bool(self._config.memory_dir)

    async def _save_typed(self) -> None:
        """Run the saves a model typed as text (`remember(fact="…")`), as the `remember` tool would."""
        if self._typed.facts and self._memory_closed():
            # People: memory is closed for this person. Nothing is saved; a "saved" claim stays held (honesty.py).
            logger.info(f"Agent: remember typed as text — not saved, memory is closed for this person ({len(self._typed.facts)})")
            self._typed.facts = []
            return
        facts, self._typed.facts = list(self._typed.facts), []
        for fact in facts:
            if not await self._typed_save_allowed(fact):
                continue
            try:
                ok, text = await asyncio.to_thread(lean.save_memory, self._config.memory_dir, self._their_fact(fact))
            except Exception as error:  # noqa: BLE001 — a failed save is logged; the retry may still save it
                ok, text = False, ""
                logger.warning(f"Agent: typed remember failed — {type(error).__name__}: {error}")
            logger.info(f"Agent: remember typed as text — {'saved by the engine' if ok else 'not saved'}")
            self._memory_changed(text)
            if ok:
                self._memory_saved = True
                await self._claims_made_true(honesty.kinds_for_tool(lean.LEAN_PREFIX + lean.REMEMBER_TOOL))

    async def _typed_save_allowed(self, fact: Any) -> bool:
        """HS-02: a `remember(...)` typed as text after outside content this turn asks first, like the
        `remember` tool does (taint.gated_action): the line would be read by every later conversation."""
        sources = list(getattr(self, "_taint", None) or [])
        if not sources:
            return True
        from jarvis_voice import approval, taint

        action = taint.gated_action(taint.LEAN_REMEMBER_TOOL, {"fact": fact}, sources=sources)
        label = taint.audit_label(sources)
        with approval.asking_as(id(self)):
            approved = await approval.APPROVALS.ask(taint.summary(sources, action), taint=label)
        if approved:
            return True
        logger.info(f"Agent: remember typed as text — not saved, not approved (turn tainted: {label})")
        return False

    async def _forget_typed(self) -> None:
        """Run a `forget(...)` the model typed as text, at the end of its text block. Two or more in
        one block (it guessed several) run none: deleting is not undone."""
        if self._typed.forgets and self._memory_closed():
            # People: memory is closed for this person. Nothing is deleted.
            logger.info("Agent: forget typed as text — not run, memory is closed for this person")
            self._typed.forgets = []
            return
        queries, self._typed.forgets = list(self._typed.forgets), []
        if queries:
            self._lean_forget_ran = True  # the model did try: the engine's own forget stays out of it
        if len(queries) != 1:
            if queries:
                logger.warning(f"Agent: {len(queries)} forget(...) typed in one reply — none run")
            return
        try:
            ok, text = await asyncio.to_thread(lean.forget_memory, self._config.memory_dir, queries[0])
        except Exception as error:  # noqa: BLE001 — logged; nothing else depends on it
            ok, text = False, f"{type(error).__name__}: {error}"
        logger.info(f"Agent: forget typed as text — {_clip(text, 160)}")
        self._memory_changed(text)
        if ok and text.startswith(lean.FORGET_DONE):
            await self._claims_made_true(frozenset({honesty.FORGOT}))

    async def _recall_typed(self) -> None:
        """Look up a `recall(...)` / `[recall](…)` the model typed as text. The result is kept for the
        turn's end (_retry_handed_back): handed back only when the reply said nothing else."""
        if self._typed.recalls and self._memory_closed():
            # People: memory is closed for this person. Nothing is looked up or handed back.
            logger.info("Agent: recall typed as text — not looked up, memory is closed for this person")
            self._typed.recalls = []
            return
        queries, self._typed.recalls = list(self._typed.recalls), []
        if not queries:
            return
        try:
            ok, text = await asyncio.to_thread(lean.recall_memory, self._config.memory_dir, queries[0])
        except Exception as error:  # noqa: BLE001 — logged; the reply stands as it is
            logger.warning(f"Agent: typed recall failed — {type(error).__name__}: {error}")
            return
        logger.info(f"Agent: recall typed as text — looked up {queries[0]!r}")
        if ok and getattr(self, "_typed_recall", None) is None:
            self._typed_recall = (queries[0], text)

    async def _forget_from_line(self) -> bool:
        """Lean: their line plainly asked to forget something and no forget ran in the whole turn
        (hunter-fast never took "bhule jao" as forget, 0/4). The engine forgets from THEIR line
        (lean.forget_from_line): one clear note is deleted, an unclear match deletes nothing — then
        a "deleted" claim in the reply stays held and the honest line is said instead."""
        if self._memory_closed():
            return False  # People: memory is closed for this person, so the engine forgets nothing for them
        if not self._typed_on() or getattr(self, "_lean_forget_ran", False) or not lean.asks_to_forget(self._turn_line):
            return False
        self._lean_forget_ran = True
        try:
            deleted, text = await asyncio.to_thread(lean.forget_from_line, self._config.memory_dir, self._turn_line)
        except Exception as error:  # noqa: BLE001 — logged; nothing was deleted
            logger.warning(f"Agent: forget from their line failed — {type(error).__name__}: {error}")
            return False
        logger.info(f"Agent: they asked to forget and no forget ran — from their line: {'deleted' if deleted else 'nothing deleted'} — {_clip(text, 200)}")
        if deleted:
            self._memory_changed(text[text.find(lean.FORGET_DONE):])
        if deleted:
            await self._claims_made_true(frozenset({honesty.FORGOT}))
        return deleted

    async def _save_from_line(self) -> bool:
        """Lean: their line asked to remember something, the reply said it saved, and no save ran.
        The engine saves the fact from THEIR line (lean.fact_from_line), never from the reply."""
        if self._memory_closed():
            return False  # People: memory is closed for this person, so the engine saves nothing for them
        if not self._typed_on() or not (getattr(self, "_lean_claimed", False) or self._typed.claimed or self._claims.holding):
            return False
        fact = lean.fact_from_line(self._line_to_keep())
        if not fact:
            return False
        try:
            ok, text = await asyncio.to_thread(lean.save_memory, self._config.memory_dir, fact)
        except Exception as error:  # noqa: BLE001 — the retry below still runs
            logger.warning(f"Agent: save from their line failed — {type(error).__name__}: {error}")
            return False
        logger.info(f"Agent: the reply claimed a save and none ran — saved from their line: {'yes' if ok else 'no'}")
        self._memory_changed(text)
        if ok:
            self._memory_saved = True
            await self._claims_made_true(honesty.kinds_for_tool(lean.LEAN_PREFIX + lean.REMEMBER_TOOL))
        return ok
