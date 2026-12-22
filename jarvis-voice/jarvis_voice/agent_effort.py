"""Plan I15 in the conversation brain: raise the effort for the next attempt after a failed turn.

The rule, the counts log and the switches are in retry_effort.py. This mixin only:
  - hands each finished turn's run record to the tracker (`_effort_turn_over`, from agent_runs._run_end);
  - judges their next line (`_effort_before_line`, from `say`): when it is the next attempt at a failed
    request, one counts line is written (switch `measure`), and with the switch `raise_on` this one
    turn starts on the strong brain or at one effort step higher;
  - puts the usual brain back before any later turn (`_effort_restore`, from `say`, `cue`, `retry`:
    an unheard-answer retry of the raised line is a turn of its own and runs on the usual brain).

Effort, thinking and the brain are settings of the Claude Code process, so a raise restarts it on the
same notebook (resumed from disk, as the fallback ladder does): never while background work runs in
it (it would be cut), never when the notebook is not kept on disk (it would be lost). Nothing of
theirs is sent twice: the line that triggered the raise is sent once, through every usual gate.

Limit: when the raised turn started a background job (run_in_background), putting the usual brain
back would cut that job, so lines spoken while it still runs stay on the raised setting. The usual
brain is put back at the first moment nothing runs (`_effort_settle`: the job's end with no turn
running and no notice of it due, or the end of the turn that was running then), without waiting
for their next line. No new raise happens while it is held (`busy`).
"""

from __future__ import annotations

import asyncio
from typing import Any

from loguru import logger

from jarvis_voice import brain_ladder, retry_effort


class EffortMixin:
    """Plan I15 (part of AgentBrain)."""

    def _effort_tracker(self) -> retry_effort.Tracker | None:
        tracker = getattr(self, "_effort", None)
        if tracker is None:
            settings = getattr(self._config, "retry_effort", None)
            if not isinstance(settings, retry_effort.EffortSettings) or not settings.on:
                return None
            tracker = self._effort = retry_effort.Tracker(settings=settings)
        return tracker

    def _effort_turn_over(self, run: Any, status: str) -> None:
        """A turn ended (agent_runs._run_end): remember whether it failed, and on which line."""
        raised = getattr(self, "_effort_saved", None) is not None  # this turn ran on the raised setting
        if getattr(self, "_effort_held", False):
            self._effort_settle()  # a put-back held for background work: maybe nothing runs now
        tracker = self._effort_tracker()
        if tracker is None or run is None or getattr(run, "trigger", "") != "user":
            return
        try:
            tracker.turn_over(
                retry_effort.failure_reasons(run, status), line=getattr(self, "_turn_line", ""), raised=raised,
            )
        except Exception as error:  # noqa: BLE001 — bookkeeping never breaks a turn end
            logger.debug(f"Agent: effort tracker skipped — {type(error).__name__}: {error}")

    async def _effort_before_line(self, client: Any, line: str, *, mid_job: bool) -> Any:
        """Their line is about to go to the brain. Returns the client to send it on (a new one after a restart)."""
        client = await self._effort_restore(client)
        tracker = self._effort_tracker()
        if tracker is None or mid_job:
            return client
        decision = tracker.next_line(line)
        if not decision.reasons:
            return client
        how, skipped = "", decision.skipped
        if decision.raise_now:
            client, how, skipped = await self._effort_raise(client)
        logger.info(
            f"Agent: next attempt after a failed turn ({', '.join(decision.reasons)}) — "
            + (f"this turn is raised ({how})" if how else f"not raised ({skipped})")
        )
        if tracker.settings.measure:
            await asyncio.to_thread(retry_effort.record, decision.reasons, acted=bool(how), how=how, skipped=skipped)
        return client

    def _effort_busy(self) -> bool:
        """A restart now would cut a turn or background work running in the process (or a compact)."""
        return bool(getattr(self, "_working", False) or getattr(self, "_jobs", None) or getattr(self, "_compacting", False) or getattr(self, "_giving_up", False))

    def _effort_strong(self) -> int | None:
        """The strong brain's rung, when it is usable right now and not the brain in use."""
        from jarvis_voice import local_only

        config = self._config
        index = getattr(config, "strong_rung", None)
        ladder = config.ladder
        if index is None or not 0 <= index < len(ladder) or index == config.rung or index in config.lean_rungs:
            return None
        rung = ladder[index]
        provider = brain_ladder.provider_of(rung.label)
        if local_only.active() and provider not in brain_ladder.LOCAL_PROVIDERS:
            return None  # privacy: never a cloud brain in local-only mode
        if brain_ladder.cooling(rung.label) or not brain_ladder._is_healthy(brain_ladder.provider_health.HEALTH, provider):  # noqa: SLF001
            return None
        return index

    async def _effort_raise(self, client: Any) -> tuple[Any, str, str]:
        """Start this turn on the strong brain or one effort step higher. (client, how, skipped)."""
        from jarvis_voice.config import agent_thinking

        config = self._config
        if client is None or self._effort_busy():
            return client, "", "busy"
        if not (config.persist and config.session_id) or config.lean is not None:
            return client, "", "no_session"
        strong = self._effort_strong()
        up = "" if strong is not None else retry_effort.next_effort(config.effort)
        if strong is None and not up:
            return client, "", "top"
        saved = (config.rung, config.model, dict(config.env), config.thinking, config.effort)
        if strong is not None:
            self._use_rung(strong)
            how = "strong_brain"
        else:
            config.effort, config.thinking = up, agent_thinking(config.model, up)
            how = "effort"
        new = await self._effort_restart(f"raised brain ({how})")
        if new is None:
            self._effort_put_back(saved)
            new = await self._effort_restart("usual brain after a raise that did not start")
            return new, "", "start_failed"
        self._effort_saved = saved
        return new, how, ""

    def _effort_put_back(self, saved: tuple[Any, ...]) -> None:
        config = self._config
        rung, model, env, thinking, effort = saved
        if rung != config.rung and config.ladder:
            self._use_rung(rung)
        config.model, config.env, config.thinking, config.effort = model, env, thinking, effort

    async def _effort_restore(self, client: Any, *, wait: bool = True) -> Any:
        """A raised turn is over: the usual brain and effort again, before anything else is sent.

        `wait`: a put-back already under way (`_effort_settle`) is waited for first, and its new
        process is the one to send on (`client` is then stale)."""
        if wait:
            await self._ready.wait()
            if client is not None and client is not self._client:
                client = self._client
        saved = getattr(self, "_effort_saved", None)
        if saved is None:
            return client
        if self._effort_busy():
            # Background work still runs in the raised process: put back at the first moment nothing runs.
            if not getattr(self, "_effort_held", False):
                logger.info("Agent: raised setting kept while background work runs in its process — put back when it ends")
            self._effort_held = True
            return client
        self._effort_saved = None
        self._effort_held = False
        self._effort_put_back(saved)
        return await self._effort_restart("usual brain after a raised turn")

    def _effort_settle(self) -> None:
        """A put-back was held for background work (`_effort_held`): do it now when nothing runs any more
        (no turn, no job, no compact) and no notice of a finished job is still to come from the process.
        Off the caller's path (a task, as the lean rotation does); `say` and `cue` wait for it (`_ready`)."""
        if getattr(self, "_effort_saved", None) is None or not getattr(self, "_effort_held", False):
            return
        if self._effort_busy() or getattr(self, "_notice_due", False) or self._closed or self._client is None:
            return
        if getattr(self, "_rotating", None) is not None or getattr(self, "_effort_settling", None) is not None:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return  # no loop: their next line puts it back (`say`)
        self._ready.clear()  # `say` / `cue` wait for the usual process instead of the one being stopped
        self._effort_settling = loop.create_task(self._effort_settle_now(), name="jarvis-agent-effort-back")

    async def _effort_settle_now(self) -> None:
        try:
            await self._effort_restore(self._client, wait=False)
        except Exception as error:  # noqa: BLE001 — the next line tries again (_revive)
            logger.warning(f"Agent: usual brain after a raised turn did not start — {type(error).__name__}: {error}")
        finally:
            self._effort_settling = None
            self._ready.set()

    async def _effort_restart(self, what: str) -> Any:
        """The Claude Code process again on the current settings, same notebook. None = it did not start."""
        old, self._client = self._client, None
        if old is not None:
            await self._disconnect(old)
        new = await self._connect_brain(what)
        if new is None:
            self._lost = f"{what} did not start"  # the next line tries again (_revive)
            return None
        if self._closed:
            await self._disconnect(new)
            return None
        self._client = new
        self._lost = ""
        self._reader = asyncio.create_task(self._read(new), name="jarvis-agent-reader")
        return new
