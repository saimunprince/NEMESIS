"""AgentBrain reading the SDK: the message loop, stream events, system messages (jobs, compact,
context use) and pseudo tool calls. Split out of agent.py as a mixin."""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any, TYPE_CHECKING

from loguru import logger

from jarvis_voice import honesty, lean, logcid, pseudo_calls, usage
from jarvis_voice.agent_compact import COMPACT_INSTRUCTIONS, compact_line, COMPACT_POINT_WAIT_SECS, COMPACT_SUMMARY_START, context_tokens, summary_ok
from jarvis_voice.agent_labels import tool_output
from jarvis_voice.agent_sdk import AssistantMessage, ResultMessage, StreamEvent, SystemMessage, TaskNotificationMessage, TaskStartedMessage, TaskUpdatedMessage, ToolResultBlock, UserMessage
from jarvis_voice.agent_words import _clip, _JOB_OVER, _MEMORY_FILE_TOOLS, QUIET_AFTER_STEPS
from jarvis_voice.floor import open_reply

if TYPE_CHECKING:
    from jarvis_voice.agent_sdk import ClaudeSDKClient


class StreamMixin:
    """Reading the SDK's messages (part of AgentBrain)."""

    # ── SDK se aane wale paigham ────────────────────────────────────────────

    async def _emit(self, event: str, data: dict[str, Any] | None = None) -> None:
        try:
            # The listener (pipeline / work desk) logs and emits under this turn's id (B5).
            with logcid.bind(self._cid):
                await self._listener(event, data or {})
        except Exception as error:  # noqa: BLE001 — sunne wale ki ghalti dimagh ko na roke
            logger.warning(f"Agent message '{event}' was not delivered: {error}")

    async def _close_reply(self) -> None:
        if self._reply_open:
            self._reply_open = False
            await self._emit("reply_end")

    def _dropping(self) -> bool:
        if not self._drop_until:
            return False
        if time.monotonic() > self._drop_until:
            self._drop_until = 0.0
            return False
        return True

    async def _read(self, client: ClaudeSDKClient) -> None:
        try:
            async for message in client.receive_messages():
                if client is not self._client:
                    return  # notebook badal chuki (_start_fresh): is process ki baat ab nahi suni jati
                # The reader task outlives turns: bind the current turn's id per message (B5).
                with logcid.bind(self._cid):
                    await self._handle(message)
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001
            if client is not self._client:
                return  # purani notebook ka process (nayi se badla ja chuka) — us ki ghalti ab kisi ki nahi
            if self._resume_lost(str(error)) and await self._start_fresh(str(error)):
                return
            if not self._closed:
                logger.error(f"Agent process broke: {type(error).__name__}: {error}")
                if self._working:
                    await self._run_end("failed", "agent_exited")
                self._working = False
                await self._close_reply()
                await self._emit("error", {"detail": f"agent_exited: {type(error).__name__}: {error}", "fatal": True})

    async def _handle(self, message: Any) -> None:
        if not (isinstance(message, SystemMessage) and message.subtype in ("init", "api_retry")):
            self._saw_output()
        if isinstance(message, ResultMessage):
            await self._on_result(message)
            return
        if isinstance(message, TaskStartedMessage):
            await self._on_job_started(message)
            return
        if isinstance(message, (TaskNotificationMessage, TaskUpdatedMessage)):
            await self._on_job_update(message)
            return
        if isinstance(message, SystemMessage):
            await self._on_system(message)
            return
        if getattr(message, "parent_tool_use_id", None):
            return  # kisi andar ke kaam ka paigham — bola nahi jata
        if isinstance(message, StreamEvent):
            await self._on_stream(message.event)
        elif isinstance(message, AssistantMessage):
            await self._on_assistant(message)
        elif isinstance(message, UserMessage):
            # Compact ki summary ka echo: auto par blocks, manual (/compact) par saada text (naapa).
            content = message.content
            # People: a fired schedule's own prompt says whose it is when the fire notice did not (agent_gate.py).
            self._identity_fired_message(getattr(message, "origin", None), content)
            texts = [content] if isinstance(content, str) else [getattr(block, "text", None) for block in content] if isinstance(content, list) else []
            for text in texts:
                if isinstance(text, str) and text.startswith(COMPACT_SUMMARY_START) and not summary_ok(text):
                    # Summary ki jagah kuch aur bana (jaise kirdar ka jawab): purani baat kho gayi.
                    logger.warning(f"Agent: 🔴 the compact summary did not come out in the right form — {_clip(text.split('</system-reminder>', 1)[-1], 200)}")
            if not isinstance(content, list):
                return
            for block in content:
                if not isinstance(block, ToolResultBlock):
                    continue
                ran = block.tool_use_id in self._tools
                self._run_result(block, ran)
                if not ran:
                    continue  # pehre ne lautaya (chala hi nahi): chat mein koi qadam nahi
                self._settle_call(block.tool_use_id, not block.is_error, tool_output(block.content))  # plan I6
                kinds = self._claim_tools.pop(block.tool_use_id, None)
                if hasattr(self, "_proc_result"):
                    self._proc_result(block.tool_use_id, not block.is_error, block.content)
                if block.is_error:
                    logger.info(f"Agent: tool failed this turn — {_clip(tool_output(block.content), 200)}")
                elif kinds:
                    # Verified completion (verify_done.py): only an effect seen, or the tool's own
                    # receipt, makes a claim of done work true; an accepted action is said as asked.
                    await self._claims_checked(block.tool_use_id, kinds, tool_output(block.content))
                self._tools.pop(block.tool_use_id, None)
                started = self._tool_started.pop(block.tool_use_id, None)
                ms = round((time.monotonic() - started) * 1000) if started is not None else None
                self._run_time(block.tool_use_id, ms)
                await self._emit("tool_end", {
                    "id": block.tool_use_id,
                    "ok": not block.is_error,
                    "output": tool_output(block.content),
                    "ms": ms,
                })

    # ── Peeche chalte command ───────────────────────────────────────────────
    #
    # SDK lambe saamne wale command ko bhi "task" ginta hai; yahan sirf wo gine
    # jate hain jo waqai peeche gaye (`_background_calls`).

    async def _on_job_started(self, message: TaskStartedMessage) -> None:
        call_id = message.tool_use_id or ""
        if call_id not in self._background_calls:
            return
        self._background_calls.discard(call_id)
        self._jobs[message.task_id] = _clip(message.description or "A command", 80)
        logger.info(f"Agent: background job started ({len(self._jobs)} running)")
        await self._emit("job_start", {"id": message.task_id, "label": self._jobs[message.task_id], "running": len(self._jobs)})

    async def _on_job_update(self, message: TaskNotificationMessage | TaskUpdatedMessage) -> None:
        if isinstance(message, TaskNotificationMessage):
            status = str(message.status or "")
        else:
            status = str((message.patch or {}).get("status") or message.status or "")
        if status not in _JOB_OVER or message.task_id not in self._jobs:
            return
        label = self._jobs.pop(message.task_id)
        # Khatam (ya nakaam) hone par session khud ek jawab shuru karta hai:
        # dimagh user ko bataata hai. Roke gaye kaam par nahi.
        self._notice_due = status in ("completed", "failed")
        logger.info(f"Agent: background job {status} ({len(self._jobs)} left)")
        await self._emit("job_end", {"id": message.task_id, "label": label, "status": status, "running": len(self._jobs)})
        if getattr(self, "_effort_held", False):
            self._effort_settle()  # plan I15: the usual brain back once no background work runs (agent_effort.py)

    # ── Baat-cheet ki lambai (app ka ring) aur compact ──────────────────────

    async def _learn_compact_point(self, client: ClaudeSDKClient) -> None:
        """CLI se us ki apni compact ki had (model + mahaul ke hisaab se) — ek dafa, peeche.

        `get_context_usage` lambai gin-ne ke liye `count_tokens` bhi bulata hai; Jarvis
        Cloud ka gateway us par 404 deta hai — had phir bhi milti hai (naapa, ~0.1 s).
        """
        try:
            usage = await asyncio.wait_for(client.get_context_usage(), timeout=COMPACT_POINT_WAIT_SECS)
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 — na mile to naapa hua andaza hi sahi
            logger.debug(f"Agent: compact limit not available from the CLI ({type(error).__name__}: {error}) — estimate {self._ctx_limit}")
            return
        try:
            limit = int(usage.get("autoCompactThreshold") or 0)
            window = int(usage.get("rawMaxTokens") or 0)
        except (TypeError, ValueError, AttributeError):
            return
        if limit <= 0 or window <= 0 or client is not self._client:
            return
        logger.info(f"Agent: compact limit {limit} tokens (window {window}, the CLI's own)")
        if (window, limit) == (self._ctx_window, self._ctx_limit):
            return
        self._ctx_window, self._ctx_limit = window, limit
        if self._ctx_used or self._summarized:
            await self._tell_context()

    async def _tell_context(self, *, compacted: bool = False, failed: bool = False) -> None:
        """App ko: chat kitni lambi hai aur compact kahan hota hai (CLI ki apni had).

        `compacted` = abhi compact hua; `failed` = compact CLI ki apni koshishon ke baad
        bhi nakaam (agle paigham par CLI khud phir karega).
        """
        payload: dict[str, Any] = {
            "used": self._ctx_used,
            "limit": self._ctx_limit,
            "window": self._ctx_window,
            "compacting": self._compacting,
            "summarized": self._summarized,
        }
        if compacted:
            payload["compacted"] = True
        if failed:
            payload["compact_failed"] = True
        await self._emit("context", payload)

    async def _pre_compact(self, data: Any, tool_use_id: str | None, context: Any) -> dict[str, Any]:
        """Claude Code compact shuru kar raha hai (official PreCompact hook): summary ko hamari hidayat."""
        try:
            trigger = str((data or {}).get("trigger") or "?")
        except AttributeError:
            trigger = "?"
        logger.info(f"Agent: compact started ({trigger}) — the summary was told to keep personal details")
        return {"systemMessage": COMPACT_INSTRUCTIONS}

    async def _compact_notice(self, kind: str) -> None:
        """Jarvis ki apni line: purani baat samet rahi hai ("start"), ya na samet saki ("failed").

        Sirf New ki awaaz mein, aur sirf us turn par jo user ki baat se shuru hua (moqa,
        reminder ya peeche ke kaam ki khabar par koi intezar mein nahi baitha). Dimagh
        ki notebook mein nahi jati — wo us waqt summary likh raha hai.
        """
        if not self._config.voice or self._cue_turn or self._user_speaking:
            return
        if kind == "start" and not self._user_pending:
            return
        line = compact_line(kind, self._spoken_tail, self._config.voice_gender, self._config.voice_script)
        await self._close_reply()
        self._reply_open = True
        await self._emit("reply_start")
        await self._emit("text", {"text": line})
        await self._close_reply()

    async def _release_stop(self) -> None:
        """Compact ke dauran "roko" aaya tha: compact khatam — ab roko."""
        if not self._stop_after_compact:
            return
        self._stop_after_compact = False
        logger.info("Agent: compact finished — applying the held 'stop' now")
        await self.interrupt()

    def _note_usage(self, kind: str, event: dict[str, Any]) -> None:
        """Har model call ki token ginti (stream ke shuru aur aakhir mein) — muft, koi izafi call nahi."""
        if kind == "message_start":
            self._ctx_call = context_tokens((event.get("message") or {}).get("usage"), with_output=False)
            if self._ctx_call:
                self._ctx_used = self._ctx_call
            return
        try:
            out = max(0, int((event.get("usage") or {}).get("output_tokens") or 0))
        except (TypeError, ValueError):
            out = 0
        if self._ctx_call:
            self._ctx_used = self._ctx_call + out

    async def _on_system(self, message: SystemMessage) -> None:
        """CLI ke haal ke paigham: sirf compact wale kaam ke hain (baqi chup chaap chhor diye jate hain)."""
        data = message.data or {}
        if message.subtype == "scheduled_task_fire":
            self._identity_fired(data)  # People: whose schedule fired (agent_gate.py)
            return
        if message.subtype == "api_retry":
            await self._on_api_retry(data)
            return
        if message.subtype == "status":
            # CLI ki shakal (naapa, 18 Nov 2026, CLI 2.1.318): shuru `status: "compacting"`;
            # khatam `status: None` + `compact_result: "success"` (phir `compact_boundary`)
            # ya `"failed"` + `compact_error` ("aborted" = interrupt ne kaata). Nakaami par
            # CLI pehle khud dobara koshish karta hai; phir bhi na bane to had ke upar wala
            # paigham "Prompt is too long · automatic compaction failed" par rukta hai.
            compacting = data.get("status") == "compacting"
            result = data.get("compact_result")
            if compacting:
                if self._compacting:
                    return
                self._compacting = True
                self._compact_since = time.monotonic()
                self._compact_failed = False
                logger.info(f"Agent: the conversation got long (~{self._ctx_used} tokens) — summarising the older part")
                await self._tell_context()
                await self._compact_notice("start")
                return
            if not self._compacting and result is None:
                return
            self._compacting = False
            if result == "success":
                return  # `compact_boundary` foran aata hai — wahin app ko khabar
            error = str(data.get("compact_error") or "")
            failed = result == "failed" and error != "aborted"
            if failed:
                self._compact_failed = True
                logger.warning(f"Agent: compact failed (after the CLI's retries) — {error[:200]}")
            elif result == "failed":
                logger.warning("Agent: compact was interrupted (aborted) — the CLI will do it again on the next message")
            await self._tell_context(failed=failed)
            await self._release_stop()
        elif message.subtype == "compact_boundary":
            meta = data.get("compact_metadata") or {}
            logger.info(
                f"Agent: conversation compacted ({meta.get('trigger', '?')}) — {meta.get('pre_tokens', '?')} → "
                f"{meta.get('post_tokens', '?')} tokens, {meta.get('duration_ms', '?')} ms"
            )
            self._compacting = False
            self._summarized = True
            self._ctx_call = self._ctx_used = 0  # nayi lambai agle jawab ke saath aati hai
            await self._tell_context(compacted=True)
            await self._release_stop()

    async def _on_stream(self, event: dict[str, Any]) -> None:
        kind = event.get("type")
        if kind in ("message_start", "message_delta"):
            self._note_usage(kind, event)
        if kind == "message_start":
            # Turn bina hamari bheji baat ke shuru hua: peeche ke kaam ki khabar, ya waqt
            # aane par harness ka chalaya hua reminder (schedules.py) = "notice"; qatar mein
            # khara user ka jumla = "user". Chalte turn mein ye kuch nahi badalta.
            self_started = not self._working and (self._notice_due or not self._user_pending)
            self._run_begin("notice" if self_started else "user")
            if self_started:
                # Ye jawab user ke jumle ka nahi: session ne khud shuru kiya. Koi intezar
                # mein nahi baitha, is liye "pehle bolo" ka pehra yahan nahi lagta — aur
                # khabar / reminder foran bola jata hai.
                self._identity_self_started(self._notice_due)  # People: a fired schedule is judged as its maker (agent_gate.py)
                self._notice_due = False
                self._spoke = True
                self._job_steps = 0
                self._claims = honesty.ClaimGuard()
            self._user_pending = False
            self._working = True
            self._cut = False
            # Compact nakaam hua tha magar model ki call phir bhi chali (chat had ke andar thi):
            # is turn ki aage ki koi ghalti compact ki nahi.
            self._compact_failed = False
            self._message_seq += 1
            self._message_tools = []
            self._message_done = False
            # Baat-cheet ka ehsaas: har paigham ka shuru dekha jata hai (`<quiet…` = chup).
            # Is turn ka faisla pehle hi "chup" ho chuka ho to baqi paigham bhi chup.
            # "Stay quiet" band ho tab bhi shuru dekha jata hai: purani chat (jab ye chalu
            # tha) ki notebook mein `<for-me>` / `<quiet:…>` ki aadat hoti hai — tag kabhi
            # awaaz tak na jaye. Bina tag ka jawab pehle harf par hi khul jata hai (koi der nahi).
            self._gate = "quiet" if self._quiet_turn else "pending"
            self._gate_buf = ""
            self._tags.flush()
            # Kaam chal raha hai (QUIET_AFTER_STEPS): is paigham ka text pehle roka jata hai.
            self._held_words = [] if self._config.voice and self._job_steps >= QUIET_AFTER_STEPS else None
            self._message_thought = False
            self._stop_reason = ""
            self._pending_block = None
            return
        if kind == "content_block_start":
            block = event.get("content_block") or {}
            if block.get("type") == "tool_use":
                self._message_tools.append((str(block.get("id") or ""), str(block.get("name") or "")))
        elif kind == "message_delta":
            self._stop_reason = str((event.get("delta") or {}).get("stop_reason") or "")
        elif kind == "message_stop":
            self._message_done = True
        if self._dropping():
            return
        if kind == "content_block_delta":
            delta = event.get("delta") or {}
            if delta.get("type") == "input_json_delta":
                pending = self._pending_block
                if pending is not None and pending[0] == event.get("index"):
                    pending[2].append(str(delta.get("partial_json") or ""))
                return
            if delta.get("type") == "thinking_delta" and delta.get("thinking"):
                # Model ki soch: boli nahi jati, sirf app ki chat mein dikhti hai.
                self._message_thought = True
                await self._emit("thinking", {"text": delta["thinking"]})
                return
            if delta.get("type") != "text_delta" or not delta.get("text"):
                return
            text = delta["text"]
            if self._gate == "quiet":
                return  # dimagh ne "chup" kaha: is paigham ka koi lafz bola nahi jata
            if self._gate == "pending":
                # Jawab ka shuru dimagh ka faisla hai (`<for-me>` / `<quiet:…>`) — wo
                # tag band hone tak roka jata hai, phir hata diya jata hai. Bina tag
                # ke jawab ka pehla harf hi bata deta hai — koi der nahi.
                self._gate_buf += text
                verdict, why, text = open_reply(self._gate_buf)
                if verdict == "wait":
                    return
                self._gate_buf = ""
                if verdict == "quiet":
                    await self._floor_decided("quiet", why)
                    return
                await self._floor_decided("speak")
            await self._speak(text)
        elif kind == "content_block_start":
            # Tool ka block shuru = bolne wali line poori ho gayi: awaaz ko abhi de do,
            # taake wo tool ke chalne ke dauran sunai de.
            block = event.get("content_block") or {}
            if block.get("type") == "tool_use":
                await self._flush_pseudo()
                await self._settle_gate(at_end=False)
                self._tags.flush()
                name = str(block.get("name") or "")
                if self._held_words and name in _MEMORY_FILE_TOOLS and self._config.memory_dir:
                    # Lamba kaam, aur ye file tool yaadash ka ho sakta hai: faisla raasta aane par
                    # (content_block_stop) — yaadash ka note jawab ke BAAD aata hai, us se pehle ka text jawab hai.
                    self._pending_block = (event.get("index"), name, [])
                else:
                    # Lamba kaam: tool se pehle ka roka hua text beech ki commentary hai — bola nahi jata.
                    await self._settle_held(spoken=self._talk_tool(name, None))
                await self._close_reply()
        elif kind == "content_block_stop":
            pending = self._pending_block
            if pending is not None and pending[0] == event.get("index"):
                self._pending_block = None
                try:
                    args = json.loads("".join(pending[2]) or "{}")
                except ValueError:
                    args = {}
                await self._settle_held(spoken=self._talk_tool(pending[1], args if isinstance(args, dict) else {}))
                await self._close_reply()
        elif kind == "message_stop":
            await self._flush_pseudo()
            await self._settle_gate(at_end=True)
            self._tags.flush()  # aakhir ka adhoora `</for-me` kabhi nahi bola jata
            # Lamba kaam: paigham bina naye tool ke khatam = nateeja ya sawal, ab bolo.
            await self._settle_held(spoken=self._stop_reason != "tool_use")
            await self._close_reply()

    async def _flush_pseudo(self) -> None:
        """End of a text block: let through any held text that turned out not to be a pseudo call."""
        typed_rest = self._typed.finish()
        await self._save_typed()
        await self._forget_typed()
        await self._recall_typed()
        self._lean_claimed = getattr(self, "_lean_claimed", False) or self._typed.claimed
        self._typed = lean.TypedRemember(forget=True)
        passed = self._pseudo.feed(typed_rest) if typed_rest else ""
        rest, fake = self._pseudo.finish()
        rest = passed + rest
        actions = self._pseudo.actions
        self._pseudo = pseudo_calls.PseudoCalls()
        if fake:
            logger.info(f"Agent: tool call(s) written as text taken out of the reply (nothing ran) — {_clip(', '.join(c.name or '?' for c in fake), 200)}")
        if actions:
            logger.info(f"Agent: 'Action:' line(s) taken out of the reply (nothing ran) — {_clip(' | '.join(actions), 200)}")
        if rest:
            await self._speak(rest)
        await self._flush_echo()
        # The end of a text block also ends its last sentence: a claim in it is judged now.
        tail = self._claims.end_block()
        if tail:
            await self._pass_on(tail)
