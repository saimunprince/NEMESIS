"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

Work desks for the classic lane. Every desk on the page has a Claude Code brain of its own
(``agent.AgentBrain`` built with ``voice=False``). The user types a task, the brain carries it out
with the voice brain's tools and safety rules, and what it writes is shown as a short report.

The brain stays between tasks, so "now rename it too" reaches the brain that did the last task. A
line typed while a task runs is added to that task. Three checks stop a request from running
twice: a repeat (or a bare "continue") during a task is dropped, a stop that arrives while the
brain is still starting cancels the task before it begins, and the very same request sent again
just after a stop is turned down for a short time.
"""

from __future__ import annotations

import re
import time
import asyncio
import secrets

from loguru import logger

from jarvis_voice.config import ConfigError, work_settings, work_missing, brain_access
from jarvis_voice import logcid, host, self_state
from jarvis_voice.world import _need_object

# A desk with nothing to do closes its brain after this many seconds.
IDLE_CLOSE_SECS = 900
# Size limits: the report, the typed task, and a step's label.
MAX_REPORT_CHARS = 6000
MAX_TASK_CHARS = 8000
MAX_LABEL_CHARS = 160
# How long a stopped task gets to wind down before a new one replaces its brain.
STOP_SETTLE_SECS = 10.0
# A line typed during a task that the brain picks up after it finished opens a follow-up this long.
FOLLOWUP_SECS = 30.0
# The report of a task stopped before its brain was ready.
STOPPED_BEFORE_START = "Stopped before it started — nothing was done on the PC."
# The same request right after a stop is refused for this long.
RESTART_GUARD_SECS = 30.0
# Accepted values of "intent" (anything else counts as a task).
WORK_INTENTS = {"update", "task"}

_DESK_CLOSED = "The work stopped because the desk closed."
# The idle check runs once a minute.
_IDLE_LOOK_SECS = 60
_LONGEST_ID = 64

# Words for the repeat check: lower-case letters, digits and apostrophes.
_WORD = re.compile(r"[a-z0-9']+")
# A word that changes the request: the line is never a repeat.
_CHANGE_WORDS = frozenset((
    "actually another but cancel different don't dont except instead never no not only other "
    "rather stop undo without "
).split())

# Filler and urging words that add no new content.
_NUDGE_WORDS = frozenset((
    "a again ahead an and carry complete continue continuing do doing fast faster finish "
    "finishing for go going hurry in it job just keep keeping make now of ok okay on please "
    "pls proceed quickly resume same still sure task that the this to up with work yeah yes "
).split())

# At least one of these makes a line a "carry on" nudge.
_CONTINUE_WORDS = frozenset((
    "carry continue continuing finish go keep proceed resume "
).split())


def _words(text):
    return _WORD.findall(str(text or "").lower())


def _stem(word):
    """Strip one of -ing, -ed, -s when enough of the word is left."""
    for tail in ("ing", "ed", "s"):
        if len(word) > len(tail) + 2 and word.endswith(tail):
            return word[: len(word) - len(tail)]
    return word


def adds_nothing(text, err_text):
    """True when ``text`` says nothing new next to the earlier lines in ``said`` (a repeat or
    a nudge). When unsure it says False, so the line still reaches the brain."""
    words_now = _words(text)
    if len(words_now) == 0:
        return True
    old_lines = [_words(line) for line in err_text]
    if words_now in old_lines:
        return True
    if not _CHANGE_WORDS.isdisjoint(words_now):
        return False
    content_stems = [_stem(w) for w in words_now if w not in _NUDGE_WORDS]
    if len(content_stems) == 0:
        return True
    if _CONTINUE_WORDS.isdisjoint(words_now):
        return False
    known_stems = {_stem(w) for line in old_lines for w in line}
    return set(content_stems) <= known_stems


# ── Small helpers ────────────────────────────────────────────────────────────


def _clip(text, limit):
    """Trimmed text, cut with an ellipsis when longer than ``limit``."""
    clipped = str(text or "").strip()
    if len(clipped) > limit:
        clipped = clipped[: limit - 1].rstrip() + "…"
    return clipped


def _desk_name(raw):
    desk_name = str(raw or "").strip()
    ok_name = desk_name != "" and len(desk_name) <= _LONGEST_ID and all(c.isalnum() or c in "-_" for c in desk_name)
    if not ok_name:
        raise ConfigError("bad_request", "desk: a short name is required (letters, digits, - _)")
    return desk_name


def _route_key(cfg):
    """All that decides which brain a desk needs; when it changes (between tasks) the brain is rebuilt."""
    cloud_cfg, skills_cfg, brain_cfg = cfg.cloud, cfg.skills, cfg.brain
    return (
        brain_access(brain_cfg, cfg.keys),
        cfg.mode,
        (brain_cfg.provider, brain_cfg.model, brain_cfg.thinking),
        tuple(getattr(cloud_cfg, attr, "") for attr in ("url", "token", "brain_model")),
        getattr(cfg, "screen_aim", ""),
        getattr(skills_cfg, "version", ""),
        tuple(skills_cfg.qualified) if skills_cfg.on else (),
        getattr(cfg, "approvals_mode", "full-trust"),
        getattr(cfg, "approve_irreversible", False),
    )


def _swallow(done):
    # Reading the outcome keeps asyncio from logging "exception was never retrieved".
    if not done.cancelled():
        done.exception()


def _quiet_task(coro, desk_name):
    tk = asyncio.get_running_loop().create_task(coro, name=desk_name)
    tk.add_done_callback(_swallow)
    return tk


class Desk:
    """One desk on the page: its brain and the task in hand."""

    def __init__(self, desk_id):
        self.id = desk_id
        self.brain = None
        self._route = None
        # The free Gemini bridge reports a cost that means nothing.
        self._free = False
        self._lock = asyncio.Lock()
        # Background commands the brain has running, by id: their labels.
        self._jobs = {}
        self._senders = set()
        self._watcher = None
        self._ended = None
        self._last_active = time.monotonic()
        # What the user said in the task they stopped, and when.
        self._stopped_said, self._stopped_at = [], float("-inf")
        # Lines that arrived too late for a completed task, and when it completed.
        self._followup, self._followup_at = [], float("-inf")
        self._clear()

    def _clear(self):
        """Forget the task in hand."""
        self._task = self._origin = self._cid = ""
        self._steps = self._good = self._bad = self._aside = 0
        self._last_failure = self._tool = ""
        self._error = self._error_kind = ""
        self._before = ""
        self._texts = []
        self._said = []
        self._added = []
        self._stopping = False
        self._stop_asked = False

    @property
    def busy(self):
        return self._task != ""

    def _open(self):
        if self.brain is None:
            return False
        return not getattr(self.brain, "closed", False)

    def public(self):
        busy_now = self.brain is not None and bool(getattr(self.brain, "working", False))
        state_view = _blank_status(self.id)
        state_view.update(
            stopping=self._stop_asked or self._stopping,
            starting=self.busy and not self._stop_asked and not busy_now,
            jobs=list(self._jobs.values()),
            task=self._task,
            steps=self._steps,
            open=self._open(),
            busy=self.busy,
        )
        return state_view

    def _emit(self, kind, **extra):
        host.emit("work", desk=self.id, kind=kind, cid=self._cid, **extra)

    def _begin(self, tid, origin, text=""):
        self._clear()
        self._task, self._origin = tid, origin
        self._cid = logcid.current() or logcid.new_cid("w")
        self._ended = asyncio.Event()
        self._last_active = time.monotonic()
        self._emit("started", task=tid, origin=origin, text=_clip(text, 300))

    def _done_event(self, status, cost, fallback):
        report_src = "".join(self._texts).strip() or self._before.strip() or fallback
        done_fields = {"status": status, "report": _clip(report_src, MAX_REPORT_CHARS)}
        done_fields.update(jobs=list(self._jobs.values()), steps=self._steps, origin=self._origin, task=self._task)
        if self._error:
            done_fields.update(error=self._error, error_kind=self._error_kind)
        if cost is not None and not self._free:
            done_fields["cost_usd"] = cost
        return done_fields

    def _finish(self, status, *, cost=None, fallback=""):
        if not self._task:
            return
        self._emit("done", **self._done_event(status, cost, fallback))
        logger.info(f"Work[{self.id}] task {self._task} ended {status} ({self._steps} steps)")
        t_now = time.monotonic()
        if status == "stopped":
            self._stopped_said = list(self._said)
            self._stopped_at = t_now
        # Lines added at or after the last step were never acted on.
        unheard = [line for line, step in self._added if step >= self._steps]
        self._followup = unheard if status == "completed" else []
        if status == "completed":
            self._followup_at = t_now
        ended_evt = self._ended
        self._clear()
        self._last_active = t_now
        if ended_evt is not None:
            ended_evt.set()

    def _new_brain(self, cfg):
        """Build (not start) a brain for these settings."""
        from jarvis_voice.config import work_system_prompt, agent_workspace, agent_thinking, agent_home
        from jarvis_voice import pipeline, lite, lean, hostos, brain_ladder, agent

        brain_cfg = cfg.brain
        lim = cfg.agent_limits
        text = work_system_prompt(cfg)
        builtin = list(lim.tools)
        lean_plan = lean.work_plan_for(cfg, screen=cfg.uses_screen, shell=hostos.SHELL_TOOL,
                                  builtin_tools=builtin, full_prompt=text)
        if lean_plan is not None:
            logger.info(f"Work[{self.id}] runs lean: {lean_plan.summary()}")
            text, builtin = lean_plan.prompt, list(lean_plan.builtin_tools)
        full_mode = lean_plan is None
        skills_cfg = cfg.skills
        with_skills = full_mode and skills_cfg.on
        agent_cfg = agent.AgentConfig(
            voice=False,
            persist=False,
            app_memory=True,
            lean=lean_plan,
            model=brain_cfg.model,
            effort=brain_cfg.thinking,
            thinking=agent_thinking(brain_cfg.model, brain_cfg.thinking),
            brain_label=brain_ladder.rung_label(brain_cfg.provider, brain_cfg.model),
            system_prompt=text,
            builtin_tools=builtin,
            max_turns=lim.max_steps,
            cwd=agent_workspace(),
            env=pipeline.agent_env(cfg, agent_home()),
            memory_card=cfg.agent.memory_card,
            persona_tools=list(cfg.character.tools),
            skills=list(skills_cfg.qualified) if with_skills else [],
            skills_plugin=skills_cfg.plugin if with_skills else "",
            skill_permissions=dict(skills_cfg.permissions) if with_skills else {},
            skills_locked_dirs=list(skills_cfg.locked_dirs) if full_mode else [],
            connectors=list(getattr(cfg, "connectors", []) or []) if full_mode else [],
            approvals_mode=getattr(cfg, "approvals_mode", "full-trust"),
            approve_irreversible=getattr(cfg, "approve_irreversible", False),
            outbound_guard=getattr(lim, "outbound_guard", True) is not False,
            screen_consent=getattr(lim, "screen_consent", True) is not False,
        )
        lite.prepare(agent_cfg, brain_cfg)
        hands = full_mode and not (agent_cfg.lite or agent_cfg.blind)
        screen_ctl = pipeline.build_screen(cfg) if hands else None
        new_brain = None

        async def listener(done_fields, data):
            # A brain this desk let go of may still speak while it shuts down; it is not heard.
            if new_brain is not None and new_brain is self.brain:
                await self._on_event(done_fields, data or {})

        new_brain = agent.AgentBrain(agent_cfg, screen=screen_ctl, listener=listener)
        return new_brain

    async def _drop_brain(self, *, wait):
        """Let go of the brain: a running task ends stopped and its jobs are forgotten."""
        prev_brain = self.brain
        if self._task:
            self._finish("stopped", fallback=_DESK_CLOSED)
        self._jobs.clear()
        self.brain, self._route = None, None
        for send_job in list(self._senders):
            send_job.cancel()
        if prev_brain is None:
            return
        if not wait:
            _quiet_task(prev_brain.stop(), f"jarvis-work-close-{self.id}")
            return
        try:
            await prev_brain.stop()
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"Work[{self.id}]: stopping the old brain went wrong: {exc!r}")

    async def submit(self, cfg, text, tid, intent="task"):
        async with self._lock:
            return await self._submit(cfg, text, tid, intent)

    async def _settle_stopped(self):
        """Wait for a task the user stopped to end; a brain that will not end is replaced."""
        if not (self._task and self._stopping and self._ended is not None):
            return
        try:
            await asyncio.wait_for(self._ended.wait(), timeout=STOP_SETTLE_SECS)
        except asyncio.TimeoutError:
            logger.warning(f"Work[{self.id}]: stopped task still running; replacing the brain")
            await self._drop_brain(wait=True)

    def _stale(self, route):
        if self.brain is None:
            return False
        if getattr(self.brain, "closed", False):
            return True
        return not self._task and route != self._route

    def _stopped_lines(self):
        """The lines of the task the user just stopped, if the restart guard applies; else None."""
        if self._task and self._stop_asked:
            return self._said
        if time.monotonic() - self._stopped_at <= RESTART_GUARD_SECS:
            return self._stopped_said
        return None

    async def _join(self, text):
        cur_task = self._task
        if adds_nothing(text, self._said):
            return {"ok": True, "task": cur_task, "joined": True, "duplicate": True}
        self._said.append(text)
        self._added.append((text, self._steps))
        await self.brain.say(text, mid_job=True)
        return {"ok": True, "task": cur_task, "joined": True}

    async def _ensure_brain(self, cfg, route):
        if self.brain is not None:
            return
        from jarvis_voice import lean

        await asyncio.to_thread(lean.prepare, cfg)
        self.brain = self._new_brain(cfg)
        self._route = route
        self._free = cfg.brain.provider == "gemini" and not cfg.is_cloud
        _quiet_task(self.brain.start(), f"jarvis-work-start-{self.id}")

    async def _submit(self, cfg, text, tid, intent):
        await self._settle_stopped()
        route = _route_key(cfg)
        if self._stale(route):
            await self._drop_brain(wait=True)
        if self._task and not self._stop_asked:
            return await self._join(text)
        stopped_lines = self._stopped_lines()
        if stopped_lines is not None and adds_nothing(text, stopped_lines):
            return {"ok": False, "code": "stopped_by_user"}
        if self._task and self._stop_asked:
            self._finish("stopped", fallback=STOPPED_BEFORE_START)
        await self._ensure_brain(cfg, route)
        self._begin(tid, "task", text)
        self._said = [text]
        logger.info(f"Work[{self.id}] took task {tid} [{intent}]")
        hand_job = self._hand_over(self.brain, tid, text)
        send_job = asyncio.get_running_loop().create_task(hand_job, name=f"jarvis-work-{self.id}")
        send_job.add_done_callback(self._senders.discard)
        self._senders.add(send_job)
        self._watch_idle()
        return {"ok": True, "task": tid, "joined": False}

    async def _hand_over(self, brain_cfg, tid, text):
        """Give the task to the brain once it is ready, unless it was stopped or replaced first."""
        try:
            await brain_cfg.wait_ready()
            still_current = self._task == tid and self.brain is brain_cfg
            if not still_current:
                return
            if self._stop_asked:
                self._finish("stopped", fallback=STOPPED_BEFORE_START)
            else:
                await brain_cfg.say(text)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - a brain that cannot take the task fails it
            if self._task == tid and self.brain is brain_cfg:
                err_text = f"{type(exc).__name__}: {exc}"
                await self._on_event("error", {"fatal": True, "detail": err_text})

    def _open_by_itself(self):
        """The brain got going on its own: a late line (a follow-up) or a finished background command."""
        recent = time.monotonic() - self._followup_at <= FOLLOWUP_SECS
        suffix = secrets.token_hex(5)
        if recent and self._followup:
            late_lines = list(self._followup)
            self._begin("followup-" + suffix, "followup", " / ".join(late_lines))
            self._said = late_lines
        else:
            self._begin("notice-" + suffix, "notice")
        self._followup = []
        self._watch_idle()

    async def _on_tool_start(self, data):
        if self._texts:
            self._before = "".join(self._texts)
            self._texts = []
        self._steps += 1
        self._tool = str(data.get("tool") or "")
        lbl = _clip(data.get("label"), MAX_LABEL_CHARS)
        self._emit("step", task=self._task, step=self._steps, tool=str(data.get("tool") or ""), label=lbl)
        if self._stopping and self.brain is not None:
            await self.brain.interrupt()

    async def _on_tool_end(self, data):
        if data.get("ok") is not False:
            self._good += 1
            return
        self._bad += 1
        self._aside += self_state.is_tool(self._tool)
        self._last_failure = str(data.get("output") or "")
        self._emit("step_failed", task=self._task, step=self._steps, output=_clip(self._last_failure, 400))

    async def _on_text(self, data):
        self._texts.append(str(data.get("text") or ""))

    async def _on_job(self, data, is_start):
        job_id = str(data.get("id") or "")
        lbl = str(data.get("label") or "")
        if is_start:
            self._jobs[job_id] = lbl
            job_state = "started"
        else:
            self._jobs.pop(job_id, None)
            job_state = str(data.get("status") or "completed")
        self._emit("job", task=self._task, status=job_state, running=len(self._jobs), label=_clip(lbl, MAX_LABEL_CHARS))

    async def _on_error(self, data):
        self._error = _clip(data.get("detail"), 600)
        self._error_kind = str(data.get("kind") or data.get("subtype") or "")
        if data.get("fatal"):
            self._finish("failed")
            await self._drop_brain(wait=False)

    async def _on_turn_end(self, data):
        was_aborted = bool(data.get("aborted"))
        # A look at its own records that was not open is no failed job when an answer followed.
        only_aside = self._bad == self._aside and bool(self._texts)
        nothing_worked = self._bad and not self._good and not only_aside
        if nothing_worked and not was_aborted and not self._error:
            last_reason = self._last_failure.strip() or "no reason given"
            self._error = f"None of the {self._bad} steps worked. The last one said: {last_reason}"
            self._error_kind = "tools_failed"
        if was_aborted:
            end_state = "stopped"
        else:
            end_state = "failed" if self._error else "completed"
        self._finish(end_state, cost=data.get("cost_usd"))

    async def _on_event(self, done_fields, data):
        self._last_active = time.monotonic()
        if not self._task and done_fields in ("tool_start", "text", "reply_start"):
            self._open_by_itself()
        if done_fields == "job_start" or done_fields == "job_end":
            await self._on_job(data, done_fields == "job_start")
        elif done_fields == "run":
            host.emit("run", **data, origin=self._origin or "notice")
        else:
            on = {
                "tool_start": self._on_tool_start,
                "tool_end": self._on_tool_end,
                "text": self._on_text,
                "error": self._on_error,
                "turn_end": self._on_turn_end,
            }.get(done_fields)
            if on is not None:
                await on(data)

    async def stop(self):
        if not self._open():
            return False
        if not getattr(self.brain, "working", False):
            # Still starting: the task is stopped before it begins.
            if self._task:
                self._stop_asked = True
            return bool(self._task)
        if self._task:
            self._stopping = True
        await self.brain.interrupt()
        return True

    async def close(self):
        watch_job = self._watcher
        self._watcher = None
        if watch_job is not None and watch_job is not asyncio.current_task():
            watch_job.cancel()
        await self._drop_brain(wait=True)

    def _watch_idle(self):
        if self._watcher is not None and not self._watcher.done():
            return
        ev_loop = asyncio.get_running_loop()
        self._watcher = ev_loop.create_task(self._idle_loop(), name=f"jarvis-work-idle-{self.id}")

    async def _idle_loop(self):
        while self.brain is not None:
            await asyncio.sleep(_IDLE_LOOK_SECS)
            if self.brain is None:
                return
            quiet_secs = time.monotonic() - self._last_active
            if self._task or self._jobs or quiet_secs < IDLE_CLOSE_SECS:
                continue
            logger.info(f"Work[{self.id}] has been idle; its brain closes")
            await self._drop_brain(wait=True)
            return


_desks = {}


def _blank_status(desk_name):
    """What a desk with no brain and no task looks like to the page."""
    state_view = {"desk": desk_name, "task": "", "jobs": [], "steps": 0}
    for f_ in ("open", "busy", "starting", "stopping"):
        state_view[f_] = False
    return state_view


async def submit(payload):
    """POST /work/task."""
    _need_object(payload)
    desk_name = _desk_name(payload.get("desk"))
    text = _clip(payload.get("text"), MAX_TASK_CHARS)
    if text == "":
        raise ConfigError("bad_request", "text is required")
    asked_id = str(payload.get("task") or "").strip()[:_LONGEST_ID]
    tid = asked_id or "task-" + secrets.token_hex(5)
    cfg = work_settings(payload.get("config"))
    missing_code = work_missing(cfg)
    if missing_code:
        return {"ok": False, "code": missing_code}
    intent = payload.get("intent") if payload.get("intent") in WORK_INTENTS else "task"
    d = _desks.get(desk_name)
    if d is None:
        d = Desk(desk_name)
        _desks[desk_name] = d
    return await d.submit(cfg, text, tid, intent)


async def stop(desk_id):
    """POST /work/stop."""
    d = _desks.get(_desk_name(desk_id))
    if d is None:
        return False
    return await d.stop()


async def close(desk_id):
    d = _desks.pop(_desk_name(desk_id), None)
    if d is not None:
        await d.close()
    return d is not None


def status(desk_id):
    """POST /work/status."""
    desk_name = _desk_name(desk_id)
    d = _desks.get(desk_name)
    return _blank_status(desk_name) if d is None else d.public()


async def close_all():
    """At shutdown: close every desk."""
    for desk_name in list(_desks):
        d = _desks.pop(desk_name, None)
        if d is None:
            continue
        try:
            await d.close()
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"Work[{desk_name}]: closing at shutdown went wrong: {exc!r}")
