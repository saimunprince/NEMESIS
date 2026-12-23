"""What AgentBrain says out loud: speaking a reply, the echo filter, claims checked before they are
said, and the floor (when a reply may be spoken). Split out of agent.py as a mixin."""

from __future__ import annotations

import asyncio
import time
from typing import TYPE_CHECKING

from loguru import logger

from jarvis_voice import brain_ladder, echo_guard, honesty, lean, verify_done
from jarvis_voice.agent_labels import _ERROR_HINTS, run_kind
from jarvis_voice.agent_words import _clip
from jarvis_voice.floor import settle_reply

if TYPE_CHECKING:
    from jarvis_voice.agent_sdk import AssistantMessage


class VoiceMixin:
    """Speaking and the floor (part of AgentBrain)."""

    async def _speak(self, text: str) -> None:
        text = self._tags.feed(text)
        # Letters in a script nobody here speaks are not said or shown (script_guard.py).
        text = self._scripts.feed(text, getattr(self, "_turn_line", ""))
        if self._typed_on():
            text = self._typed.feed(text)
            if self._typed.facts:
                await self._save_typed()
        text = self._pseudo.feed(text)
        echo = self._echo_filter()
        if echo is not None:
            text = echo.feed(text)
        await self._say(text)

    async def _say(self, text: str) -> None:
        """Text past the tag, typed-call, pseudo-call and echo filters: on to the claim guard."""
        if not text:
            return  # sirf `<for-me>` aaya, lafz abhi nahi — "pehle bolo" ka pehra abhi bhi khula
        if self._hush_rest:
            return  # naam bol chuki / jawab de kar note likh chuki — baqi (dohraya hua) hissa nahi
        self._spoke = True
        # Sentence by sentence: a claim of done work no tool did is held (honesty.py).
        text = self._claims.feed(text)
        if text:
            await self._pass_on(text)

    def _echo_filter(self) -> echo_guard.EchoGuard | None:
        """Lean mode only: this text block's echo guard, its index built once per lean plan."""
        plan = self._config.lean
        if plan is None:
            return None
        if self._echo is None:
            cached = self._echo_cache
            if cached is None or cached[0] is not plan:
                # The setup without the earlier chat lines: a reply may repeat what was said before.
                prompt = str(getattr(plan, "base_prompt", "") or "")
                sources = [prompt, *(lean.history_section(["…"], kind) for kind in ("chat", "work"))]
                examples = echo_guard.quoted_examples(echo_guard.character_section(prompt))
                cached = self._echo_cache = (plan, echo_guard.EchoIndex(sources, examples))
            self._echo = echo_guard.EchoGuard(cached[1])
        return self._echo

    async def _flush_echo(self) -> None:
        """End of a text block: the echo guard's held words, and a log line for what it cut."""
        echo, self._echo = self._echo, None
        if echo is None:
            return
        tail = echo.finish()
        if echo.dropped:
            logger.warning(f"Agent: lean — setup text read back in the reply was cut — {_clip(' | '.join(echo.dropped), 200)}")
        await self._say(tail)

    async def _pass_on(self, text: str) -> None:
        """Text that passed every filter: to the voice, or held while a long job runs."""
        if self._hush_rest:
            return
        if self._held_words is not None:
            self._held_words.append(text)  # lamba kaam: faisla tool / paigham ke khatam hone par
            return
        await self._voice(text)

    async def _claims_made_true(self, kinds: frozenset[str], *, screen: bool = False) -> None:
        """A tool succeeded: held claims it makes true are said now (`screen`: a screen click or Enter)."""
        released = self._claims.tool_ran(kinds, screen=screen)
        if released:
            logger.debug(f"Agent: a held claim came true — {_clip(released)}")
            await self._voice(released)

    def _screen_effect(self, tool_id: str) -> bool | None:
        """The screen hands' own effect check of this call (screen.ScreenTools.effect_of): False = no
        visible change; None = not known, no screen hands, or [screen] unchanged_claims off."""
        effect_of = getattr(getattr(self, "_screen", None), "effect_of", None)
        return effect_of(tool_id) if callable(effect_of) else None

    def _check_call(self, tool_id: str, output: object = None) -> verify_done.Check | None:
        """Verified completion: the check of one finished call that could make a claim true (cached per call).

        The PostToolUse hook asks first (its note goes to the brain); the result in the stream
        asks again and gets the same answer. None = not a call that claims an effect."""
        found = self._checks.get(tool_id)
        if found is not None:
            return found
        call = self._claim_calls.get(tool_id)
        if call is None:
            return None
        name, args, kinds = call
        try:
            changed = self._screen_effect(tool_id) if verify_done.screen_effect_call(name, args) else None
            found = verify_done.check(name, args, output, kinds=kinds, screen_changed=changed)
        except Exception as error:  # noqa: BLE001 — a broken check never blocks the answer: the old rule (the tool's word)
            logger.debug(f"Agent: completion check skipped for {name} — {type(error).__name__}: {error}")
            found = verify_done.Check(verify_done.RECEIPT, kinds=kinds)
        self._checks[tool_id] = found
        return found

    async def _claims_checked(self, tool_id: str, kinds: frozenset[str], output: str) -> None:
        """A tool that could make a claim true came back without an error: what was checked decides."""
        call = self._claim_calls.get(tool_id)
        found = await asyncio.to_thread(self._check_call, tool_id, output) if call is not None else None
        self._claim_calls.pop(tool_id, None)
        self._checks.pop(tool_id, None)
        if found is not None:
            self._run_check(found.status)
        # A screen click or Enter: the turn's latest one decides (verify_done UNCHANGED, FREEFALL_AUDIT.md F7).
        screen = call is not None and verify_done.screen_effect_call(call[0], call[1])
        if found is not None and found.status == verify_done.UNCHANGED:
            logger.info(f"Agent: {found.seen} — a claim of done work will not be said as done")
            self._claims.screen_unchanged(found.kinds or kinds)
            return
        if screen:
            released = self._claims.screen_changed()
            if released:
                await self._voice(released)
        if found is None or found.makes_true:
            await self._claims_made_true(kinds, screen=screen)
            return
        if found.status == verify_done.ASKED:
            # Only the kinds the call could be doing are asked (a build in the background backs no
            # "I've sent it"); what the same call's receipt still covers is made true as before.
            if found.kinds:
                logger.info(f"Agent: accepted, not checked — a claim of {sorted(found.kinds)} will be said as asked ({found.seen})")
            else:
                logger.info(f"Agent: accepted, not checked — it backs no claim of done work ({found.seen})")
            self._claims.tool_asked(found.kinds)
            if found.also_true:
                await self._claims_made_true(found.also_true)
            return
        if found.status == verify_done.MISSING:
            if getattr(self, "_proc_log", None) is not None:
                self._proc_log.missing = True  # nothing is learned from a turn whose effect was not found
            logger.warning(f"Agent: the tool said it worked but the check did not find it — {found.seen}")
            self._claims.tool_missing(found.kinds or kinds)

    async def _settle_claims(self, *, silent: bool) -> None:
        """Turn end: a claim no matching tool made true is not said; an honest line is said instead."""
        held = self._claims.settle()
        self._claims = honesty.ClaimGuard()
        self._claim_tools.clear()
        self._claim_calls.clear()
        self._checks.clear()
        # After a line with no clear speech, actions stay held a few seconds more (unheard.py).
        self._nothing_heard.turn_over()
        if held is None or not held.text.strip():
            return
        if silent:
            logger.info(f"Agent: held claim dropped (turn stopped or failed) — {_clip(held.text, 200)}")
            return
        if held.unchanged:
            line = honesty.unchanged_line(held.text)
            logger.info(f"Agent: a claim of done work after a screen action that changed nothing — {_clip(held.text, 200)} → {line}")
            await self._voice(line)
            return
        if held.asked:
            line = honesty.asked_line(honesty.first_kind(held), held.text)
            logger.info(f"Agent: a claim of done work said as asked (accepted, not checked) — {_clip(held.text, 200)} → {line}")
            await self._voice(line)
            return
        self._run_claim_held()
        line = honesty.honest_line(honesty.first_kind(held), held.text)
        logger.warning(
            f"Agent: false claim held back — the reply said {sorted(held.kinds)} was done but no matching tool ran "
            f"this turn: {_clip(held.text, 200)} → said instead: {line}"
        )
        await self._voice(line)

    async def _settle_held(self, *, spoken: bool) -> None:
        """Lamba kaam: is paigham ka roka hua text. `spoken` = nateeja / sawal (bolo); warna beech ki commentary."""
        held = self._held_words
        if not held:
            return
        self._held_words = []
        text = "".join(held)
        if spoken:
            await self._voice(text)
        elif text.strip():
            logger.info(f"Agent: mid-work line kept quiet — {_clip(text)}")
            # Chat mein dikhti hai (soch ki tarah), awaaz tak nahi jati.
            await self._emit("thinking", {"text": ("\n\n" if self._message_thought else "") + text.strip()})
            self._message_thought = True

    async def _voice(self, text: str) -> None:
        """Text awaaz ko (aur app ki chat mein jawab ki tarah)."""
        self._turn_spoken += len(text)
        self._spoken_tail = (self._spoken_tail + text)[-600:]
        self._last_said = time.monotonic()  # the turn watch (agent.PROGRESS_SECS) counts silence from here
        if self._lean_track:
            self._lean_reply.append(text)
        if self._cut or self._user_speaking:
            self._unheard = True
            return
        if not self._reply_open:
            self._reply_open = True
            await self._emit("reply_start")
        await self._emit("text", {"text": text})

    # ── Baat-cheet ka ehsaas: dimagh ka faisla (floor.py) ───────────────────

    async def _settle_gate(self, *, at_end: bool) -> None:
        """Paigham ka text khatam (tool shuru hua ya paigham band) aur faisla abhi baqi."""
        if self._gate != "pending":
            return
        buffered, self._gate_buf = self._gate_buf, ""
        # Na koi lafz na koi kaam = chup; kata hua `<quiet` = chup; adhoora tag kabhi bola nahi jata.
        verdict, why, text = settle_reply(buffered, at_end=at_end)
        await self._floor_decided(verdict, why)
        if verdict == "speak":
            await self._speak(text)

    async def _floor_decided(self, kind: str, why: str = "") -> None:
        """`kind` "speak" ya "quiet". Intezar wale jumle / moqe ka faisla app tak (agent_service → floor.py)."""
        self._gate = "quiet" if kind == "quiet" else "open"
        awaiting, self._awaiting = self._awaiting, False
        prefetch_for, self._held_prefetch = getattr(self, "_held_prefetch", None), None
        if not awaiting:
            if kind == "quiet":
                self._spoke = True
            return
        held, self._held = self._held, None
        cue = self._cue_turn
        if kind == "quiet":
            # Soch samajh kar chup — "pehle bolo" ka pehra is par nahi lagta.
            self._spoke = True
            if not self._may_continue:
                self._quiet_turn = True
            logger.info(f"Agent: quiet — {'cue dropped' if cue else 'the words were not for Jarvis'} ({why})")
        elif held is not None and self._screen is not None:
            # Baat Jarvis se thi: ab ye user ki apni baat hai — screen ka taala (user ke
            # bolne tak) wahin se khulta hai.
            self._screen.user_spoke(held)
            if prefetch_for is not None:
                # F14 prefetch ([screen] prefetch, off by default): only now, with the screen lock open.
                self._prefetch_screen(held, mid_job=prefetch_for[0], retry=prefetch_for[1])
        await self._emit("floor", {"decision": kind, "why": why, "cue": cue})

    async def _on_assistant(self, message: AssistantMessage) -> None:
        if message.error:
            text = " ".join(getattr(block, "text", "") for block in message.content if getattr(block, "text", ""))
            if not self._compact_failed and await self._fall_back(brain_ladder.classify(message.error, None, text), text):
                return
            if self._run is not None:
                self._run.error_kind = run_kind(message.error)
            await self._close_reply()
            self._error_told = True
            if self._compact_failed:
                # Compact nahi bana aur chat had ke upar thi: CLI ne paigham roka ("Prompt is
                # too long · automatic compaction failed"). Ghalti ka pop-up nahi — app ki chat
                # mein line (compact_failed) aur Jarvis ki apni zubaan mein "dobara boliye";
                # agla paigham CLI phir compact karta hai.
                logger.warning(f"Agent: compact was not made — message held: {_clip(text, 200)}")
                await self._compact_notice("failed")
                return
            await self._emit("error", {"detail": f"{_ERROR_HINTS.get(message.error, message.error)} — {_clip(text, 300)}", "kind": message.error})
            return
