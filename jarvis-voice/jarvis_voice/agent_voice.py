"""Written from docs/cleanroom/agent-parts.md (clean-room, 24 Dec 2026).

`VoiceMixin`: the way from the model's text to the user's ears and the chat. The text passes the
filters (speak tags, wrong script, typed memory, pseudo calls, lean echoes), then the claim guard:
a sentence that says work is done is held until a tool that does that work has come back fine
(honesty guard), and a screen action that changed nothing turns the claim into an honest line. Long
jobs keep their running commentary as thinking instead of speech, and the floor gate decides
whether a reply is spoken at all.
"""

from __future__ import annotations

import asyncio
import time

from loguru import logger

from jarvis_voice import brain_ladder, honesty, pin_mask, verify_done
from jarvis_voice.agent_labels import _ERROR_HINTS, run_kind
from jarvis_voice.agent_words import _clip

_TAIL_CHARS = 600
# verify_done's verdict on a call that came back fine, as an outcome on the turn's record of actions.
_OUTCOMES = {verify_done.ASKED: honesty.ASKED, verify_done.MISSING: honesty.MISSING, verify_done.UNCHANGED: honesty.UNCHANGED}


class VoiceMixin:
    """What is said aloud (part of AgentBrain)."""

    async def _speak(self, text):
        text = self._tags.feed(text)
        text = self._scripts.feed(text, getattr(self, "_turn_line", ""))
        if self._typed_on():
            text = self._typed.feed(text)
            if self._typed.facts:
                await self._save_typed()   # a typed remember(...) is saved at once
        text = self._pseudo.feed(text)
        echo = self._echo_filter()
        if echo is not None:
            text = echo.feed(text)
        await self._say(text)

    async def _say(self, text):
        if not text or self._hush_rest:
            return  # empty: the speak-first gate stays open
        self._spoke = True
        passed = self._claims.feed(text)
        if passed:
            await self._pass_on(passed)

    def _echo_filter(self):
        """Lean mode: a guard per text block against the model reading its own setup back."""
        plan = self._config.lean
        if plan is None:
            return None
        if self._echo is None:
            from jarvis_voice import echo_guard, lean

            cached = self._echo_cache
            if cached is None or cached[0] is not plan:
                base = str(getattr(plan, "base_prompt", "") or "")
                sources = [base, *(lean.history_section(["…"], kind) for kind in ("chat", "work"))]
                examples = echo_guard.quoted_examples(echo_guard.character_section(base))
                cached = self._echo_cache = (plan, echo_guard.EchoIndex(sources, examples))
            self._echo = echo_guard.EchoGuard(cached[1])
        return self._echo

    async def _flush_echo(self):
        guard, self._echo = self._echo, None
        if guard is None:
            return
        tail = guard.finish()
        if guard.dropped:
            logger.info(f"brain: setup text read back by the model was cut — {_clip(' | '.join(guard.dropped), 200)}")
        await self._say(tail)

    async def _pass_on(self, text):
        if self._hush_rest:
            return
        if isinstance(self._held_words, list):
            self._held_words.append(text)
            return
        await self._voice(text)

    # ── The claim guard ──────────────────────────────────────────────────────

    async def _claims_made_true(self, kinds, *, screen=False):
        released = self._claims.tool_ran(kinds, screen=screen)
        if released:
            await self._pass_on(released)

    def _screen_effect(self, tool_id):
        reader = getattr(self._screen, "effect_of", None)
        return reader(tool_id) if callable(reader) else None

    def _check_call(self, tool_id, output=None):
        """verify_done's look at one finished call (cached per call); None when it claims nothing."""
        found = self._checks.get(tool_id)
        if found is not None:
            return found
        call = self._claim_calls.get(tool_id)
        if call is None:
            return None
        name, args, kinds = call
        try:
            effect = self._screen_effect(tool_id) if verify_done.screen_effect_call(name, args) else None
            found = verify_done.check(name, args, output, kinds=kinds, screen_changed=effect)
        except Exception as exc:  # a broken check falls back to the tool's own receipt
            logger.debug(f"brain: completion check failed for {name} — {type(exc).__name__}: {exc}")
            found = verify_done.Check(verify_done.RECEIPT, kinds=kinds)
        self._checks[tool_id] = found
        return found

    async def _claims_checked(self, tool_id, kinds, output):
        """A call came back fine: what the check saw decides which claims it makes true. Returns what
        became of the call (honesty.OK, ASKED, MISSING or UNCHANGED), also kept on the turn's record."""
        found = await asyncio.to_thread(self._check_call, tool_id, output)
        call = self._claim_calls.pop(tool_id, None)
        self._checks.pop(tool_id, None)
        if found is not None:
            self._run_check(found.status)
        outcome = _OUTCOMES.get(found.status if found is not None else "", honesty.OK)
        self._claims.action_ended(tool_id, outcome)
        if call is not None and not honesty.acts(call[0]):
            self._claims.tool_looked()
        await self._claims_judged(found, call, kinds)
        return outcome

    async def _claims_judged(self, found, call, kinds):
        if found is not None and found.status == verify_done.UNCHANGED:
            self._claims.screen_unchanged(found.kinds or kinds)
            return
        screen = call is not None and verify_done.screen_effect_call(call[0], call[1])
        if screen:
            released = self._claims.screen_changed()
            if released:
                await self._pass_on(released)
        if found is None or found.makes_true:
            await self._claims_made_true(kinds, screen=screen)
        elif found.status == verify_done.NONE and honesty.ACTED in kinds:
            # A key press ending in Enter backs no claim of its own kinds, but it is something done.
            await self._claims_made_true(frozenset({honesty.ACTED}), screen=screen)
        elif found.status == verify_done.ASKED:
            # The general kind follows the call: only asked, unless the same call makes it true (also_true).
            general = frozenset({honesty.ACTED}) & frozenset(kinds) - found.also_true
            self._claims.tool_asked(found.kinds | general)
            if found.also_true:
                await self._claims_made_true(found.also_true)
        elif found.status == verify_done.MISSING:
            if self._proc_log is not None:
                self._proc_log.missing = True
            self._claims.tool_missing(found.kinds or kinds)

    async def _settle_claims(self, *, silent):
        """Turn end: a claim no tool made true is not said as done, and a step that did not go through
        is said when the reply left it out (the turn's record of actions, honesty.py)."""
        run = self._run
        if run is not None:
            run.unfinished = self._claims.unfinished()
        held = self._claims.settle()
        self._claims = honesty.ClaimGuard()
        self._claim_tools = {}
        self._claim_calls = {}
        self._checks = {}
        self._nothing_heard.turn_over()
        if held is None:
            return
        if silent:
            logger.info(f"brain: a claim of done work was dropped with the stopped turn — {_clip(held.text, 120)}")
            return
        if held.note:
            await self._say_the_record(held)
            return
        if held.unchanged:
            line = honesty.unchanged_line(held.text)
        elif held.asked:
            line = honesty.asked_line(honesty.first_kind(held), held.text)
        else:
            self._run_claim_held()
            line = honesty.settle_line(held, held.text)
        logger.info(f"brain: held a claim no tool made true — {_clip(held.text, 120)}")
        await self._voice(line)

    async def _say_the_record(self, held):
        """The reply went out as written but left out what the record shows: one plain line follows it."""
        if self._quiet_turn or self._cue_turn or self._gate == "quiet":
            return  # a moment in which nothing is said
        reply = self._spoken_tail[-self._turn_spoken:] if self._turn_spoken else ""
        line = honesty.settle_line(held, reply or getattr(self, "_turn_line", "") or "")
        self._run_claim_held()
        steps = ", ".join(f"{step.name}: {step.outcome}" for step in held.problems) or "nothing ran"
        logger.info(f"brain: the reply left out what the turn's record shows ({_clip(steps, 160)})")
        await self._voice((" " if reply and not reply[-1].isspace() else "") + line)

    async def _settle_held(self, *, spoken):
        """Words held back during a long job: voiced when this message turns out to be talk, otherwise
        moved to the thinking pane."""
        held = self._held_words
        if not held:
            return
        self._held_words = []
        joined = "".join(held)
        if spoken:
            await self._voice(joined)
            return
        joined = joined.strip()  # the chat copy loses the gap left for a next sentence
        if joined:
            gap = "\n\n" if self._message_thought else ""
            await self._emit("thinking", {"text": gap + joined})
            self._message_thought = True

    async def _voice(self, text):
        """Words that reach the user: speech in a voice session, the report on the work desk."""
        # Kept for later checks: how much was said, the recent tail, and when.
        self._spoken_tail = (self._spoken_tail + text)[-_TAIL_CHARS:]
        self._turn_spoken += len(text)
        pin_mask.reply_said(self._spoken_tail[-self._turn_spoken:])  # SEC-15: is a PIN answer expected next?
        self._last_said = time.monotonic()
        if self._lean_track:
            self._lean_reply.append(text)
        interrupted = self._cut or self._user_speaking
        if interrupted:
            self._unheard = True     # said over the user: they may not have heard it
            return
        if not self._reply_open:
            self._reply_open = True
            await self._emit("reply_start", {})
        await self._emit("text", {"text": text})

    # ── The floor ────────────────────────────────────────────────────────────

    async def _settle_gate(self, *, at_end):
        """The text ended (or a tool began) while the gate still waited: decide now."""
        if self._gate == "pending":
            from jarvis_voice import floor

            decision, reason, rest = floor.settle_reply(self._gate_buf, at_end=at_end)
            await self._floor_decided(decision, reason)
            if rest and decision == "speak":
                await self._speak(rest)

    def _hand_screen_the_line(self):
        """Speaking goes ahead: the screen reader hears the user's line and may start its prefetch."""
        line = self._held
        if not line or self._screen is None:
            return
        self._screen.user_spoke(line)
        prefetch = self._held_prefetch
        if prefetch is not None:
            mid_job, retry = prefetch
            self._prefetch_screen(line, mid_job=mid_job, retry=retry)

    async def _floor_decided(self, kind, why=""):
        staying_quiet = kind == "quiet"
        self._gate = "quiet" if staying_quiet else "open"
        if staying_quiet:
            self._spoke = True          # silence is an answer too
        if not self._awaiting:
            return
        self._awaiting = False
        if not staying_quiet:
            self._hand_screen_the_line()
        elif not self._may_continue:
            self._quiet_turn = True
        await self._emit("floor", {"decision": kind, "why": why, "cue": self._cue_turn})

    # ── Errors the SDK reports inside a message ──────────────────────────────

    async def _on_assistant(self, message):
        failure = getattr(message, "error", None)
        if not failure:
            return
        blocks = message.content or []
        words = " ".join(str(getattr(b, "text", "") or "") for b in blocks).strip()
        if not self._compact_failed:
            # Another brain on the ladder may take the line instead.
            switched = await self._fall_back(brain_ladder.classify(failure, None, words), words)
            if switched:
                return
        run = self._run
        if run is not None:
            run.error_kind = run_kind(failure)
        await self._close_reply()
        self._error_told = True
        if self._compact_failed:
            logger.warning(f"brain: summary failed ({failure}); a spoken line replaces the error card")
            await self._compact_notice("failed")
            return
        hint = _ERROR_HINTS.get(failure, failure)
        await self._emit("error", {"kind": failure, "detail": f"{hint} — {_clip(words, 300)}"})
