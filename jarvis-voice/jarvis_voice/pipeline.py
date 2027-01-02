"""Written from docs/cleanroom/engine-b.md (clean-room, 24 Dec 2026).

Puts a voice conversation together and keeps it running.

A session chains these Pipecat processors: what the app's WebRTC microphone sends, a speaker-print
tap when one is installed, the Live-mode gate, speech to text, the interpreter gate, the user-turn
aggregator, the brain, text to speech, the speaker, and the assistant-turn aggregator.

Other modules reuse three things from here: the environment a Claude Code process needs for a
given brain (`agent_env`, `brain_env`), the ordered list of spare brains (`agent_ladder`) and the
screen hands (`build_screen`). The HTTP server reaches running sessions through the helpers at the
end. Privacy: no audio or transcript is ever written to disk, and `public()` holds numbers only.
"""

from __future__ import annotations

import asyncio
import itertools
import os
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Optional

from loguru import logger
from pipecat.audio.turn.smart_turn import base_smart_turn, local_smart_turn_v3
from pipecat.audio.vad import silero, vad_analyzer
from pipecat.frames import frames as pc_frames
from pipecat.observers import base_observer, user_bot_latency_observer
from pipecat.pipeline import pipeline as pc_pipeline, runner as pc_runner, worker as pc_worker
from pipecat.processors.aggregators import llm_context, llm_response_universal
from pipecat.processors.frameworks.rtvi import observer as rtvi_observer
from pipecat.services import llm_service
from pipecat.services.google import tts as google_tts
from pipecat.transports import base_transport
from pipecat.transports.smallwebrtc import transport as webrtc
from pipecat.turns import empty_user_turn, user_turn_strategies
from pipecat.turns.user_start import (
    external_user_turn_start_strategy as start_external,
    transcription_user_turn_start_strategy as start_transcript,
    vad_user_turn_start_strategy as start_vad,
)
from pipecat.turns.user_stop import speech_timeout_user_turn_stop_strategy as stop_timeout

from jarvis_voice import action_checks, bridge as app_bridge, brain_ladder, clip_ears, cloud as jarvis_cloud
from jarvis_voice import config, ears, gemini_relay, hostos, live_keys, schedules, tts_gemini, turns
from jarvis_voice.floor import Floor

# Library and engine names this module uses, bound here so tests can replace them on `pipeline`.
SileroVADAnalyzer = silero.SileroVADAnalyzer
VADParams = vad_analyzer.VADParams
LocalSmartTurnAnalyzerV3 = local_smart_turn_v3.LocalSmartTurnAnalyzerV3
SmartTurnParams = base_smart_turn.SmartTurnParams
ExternalUserTurnStartStrategy = start_external.ExternalUserTurnStartStrategy
VADUserTurnStartStrategy = start_vad.VADUserTurnStartStrategy
TranscriptionUserTurnStartStrategy = start_transcript.TranscriptionUserTurnStartStrategy
SpeechTimeoutUserTurnStopStrategy = stop_timeout.SpeechTimeoutUserTurnStopStrategy
UserTurnStrategies = user_turn_strategies.UserTurnStrategies
EmptyUserTurnConfig = empty_user_turn.EmptyUserTurnConfig
JarvisTurnStopStrategy = turns.JarvisTurnStopStrategy
PushToTalkStopStrategy = turns.PushToTalkStopStrategy
EMPTY_TURN_CUE = turns.EMPTY_TURN_CUE

BotStartedSpeakingFrame = pc_frames.BotStartedSpeakingFrame
BotStoppedSpeakingFrame = pc_frames.BotStoppedSpeakingFrame
InterruptionWorkerFrame = pc_frames.InterruptionWorkerFrame
LLMFullResponseStartFrame = pc_frames.LLMFullResponseStartFrame
LLMFullResponseEndFrame = pc_frames.LLMFullResponseEndFrame
ErrorFrame = pc_frames.ErrorFrame
InputAudioRawFrame = pc_frames.InputAudioRawFrame
LLMRunFrame = pc_frames.LLMRunFrame
LLMMessagesAppendFrame = pc_frames.LLMMessagesAppendFrame
ProposedUserStartedSpeakingFrame = pc_frames.ProposedUserStartedSpeakingFrame
ProposedUserStoppedSpeakingFrame = pc_frames.ProposedUserStoppedSpeakingFrame

LLMService = llm_service.LLMService
LLMContext = llm_context.LLMContext
LLMContextAggregatorPair = llm_response_universal.LLMContextAggregatorPair
LLMUserAggregatorParams = llm_response_universal.LLMUserAggregatorParams
Pipeline = pc_pipeline.Pipeline
PipelineWorker = pc_worker.PipelineWorker
PipelineParams = pc_worker.PipelineParams
PipelineRunner = pc_runner.PipelineRunner
UserBotLatencyObserver = user_bot_latency_observer.UserBotLatencyObserver
RTVIObserverParams = rtvi_observer.RTVIObserverParams
SmallWebRTCTransport = webrtc.SmallWebRTCTransport
TransportParams = base_transport.TransportParams

AppChannel = app_bridge.AppChannel
ToolBridge = app_bridge.ToolBridge
allow_plain_gateway = jarvis_cloud.allow_plain_gateway
ConfigError = config.ConfigError
AUDIO_IN_SAMPLE_RATE = config.AUDIO_IN_SAMPLE_RATE
load_settings = config.load_settings
missing_keys = config.missing_keys
conversation_prompt = config.conversation_prompt
opening_cue = config.opening_cue

# How long Pipecat waits for the first audio of a spoken line (its `stop_frame_timeout_s`).
FIRST_AUDIO_PATIENCE_SECS = 8.0
# The missed-"connected" guard: the link must look up this long, and is watched this long at most.
CONNECT_WATCH_SECS = 30.0
CONNECT_GRACE_SECS = 2.0
# Push-to-talk audio kept per press: about twenty seconds of 16-bit mono (server.py sizes its base64 cap on it).
MAX_BUFFERED_AUDIO_BYTES = 20 * 2 * AUDIO_IN_SAMPLE_RATE
# A local (Ollama) brain keeps only these CLI tools: the shell, plain file work and stopping a task.
LOCAL_BUILTIN_TOOLS = (hostos.SHELL_TOOL, "Read", "Write", "Edit", "TaskStop")

_CONNECT_LOOK_SECS = 0.25
_FRAME_SECS = 0.02


# ── the brain's environment ──────────────────────────────────────────────────


def _agent_mod() -> Any:
    """agent.py, imported late: it is heavy, and it imports this module's neighbours."""
    from jarvis_voice import agent

    return agent


def brain_env(settings: config.Settings, brain: config.Brain) -> dict[str, str]:
    """Variables that point the CLI at one brain. A Gemini key stays in this process; the CLI only
    gets a relay ticket for it."""
    builders = _agent_mod()
    keys = settings.keys
    kind = brain.provider
    if kind == "gemini":
        relay_ticket = gemini_relay.ticket_for(keys.gemini, brain.model, brain.thinking)
        return builders.gemini_env(gemini_relay.base_url(), relay_ticket, brain.model)
    if kind == "ollama":
        return builders.ollama_env(brain.url, brain.model)   # a LAN box: no key at all
    if kind == "openrouter":
        return builders.openrouter_env(keys.openrouter, brain.model)
    return builders.key_env(keys.anthropic)


def agent_env(settings: config.Settings, home: str) -> dict[str, str]:
    """The full environment of the session's Claude Code process: the shared base variables plus
    the route to the main brain, or to the Jarvis Cloud gateway when the user signed in to it."""
    builders = _agent_mod()
    if not settings.is_cloud:
        reach = brain_env(settings, settings.brain)
    else:
        gateway = settings.cloud
        reach = builders.cloud_env(gateway.url, gateway.token, gateway.purpose)
    merged = dict(builders.base_env(home))
    merged.update(reach)
    return merged


def agent_ladder(settings: config.Settings, home: str) -> list[brain_ladder.Rung]:
    """Every brain the user configured, main first then the spares in order, each with its own
    environment, ready for brain_ladder. An empty list on Jarvis Cloud or when there is no spare."""
    spares = list(getattr(settings, "fallback", None) or [])
    if not spares or settings.is_cloud:
        return []
    builders = _agent_mod()
    order = [settings.brain] + spares
    last = len(order) - 1
    out = []
    for place, brain in enumerate(order):
        variables = dict(builders.base_env(home))
        variables.update(brain_env(settings, brain))
        if place != last:
            # Fail fast so the next brain gets its chance; the last one keeps the CLI's own retries.
            variables["CLAUDE_CODE_MAX_RETRIES"] = brain_ladder.FAST_FAIL_RETRIES
        out.append(brain_ladder.Rung(
            thinking=config.agent_thinking(brain.model, brain.thinking),
            env=variables,
            model=brain.model,
            label=brain_ladder.rung_label(brain.provider, brain.model),
        ))
    return out


def parent_pid() -> int:
    """Process id of the desktop app, handed down in an environment variable; 0 when absent or bad."""
    raw = os.environ.get("JARVIS_VOICE_PARENT_PID", "").strip()
    try:
        return int(raw)
    except ValueError:
        return 0


# ── screen hands ─────────────────────────────────────────────────────────────


def build_screen(settings: config.Settings) -> object:
    """The brain's mouse, keyboard and eyes, or None when this session has no screen control."""
    if not settings.uses_screen:
        return None
    from jarvis_voice import aim, hands, screen

    rules = settings.screen_limits
    helper = None
    if settings.screen_aim == "uitars":
        # Built even without an OpenRouter key, so the brain is told why aiming does not work.
        helper = aim.Aimer(model=rules.aim_model, timeout_secs=rules.aim_timeout_secs,
                           key=settings.keys.openrouter, url=rules.aim_url)
    # [screen] strict_checks only covers the fresh-screen and effect checks; focus, password and refind stay on.
    checks = action_checks.CheckLimits(effect=rules.strict_checks, fresh=rules.strict_checks)
    return screen.ScreenTools(
        checks=checks,
        hands=hands.shared_hands(),
        aimer=helper,
        aim=settings.screen_pointing,
        limits=rules,
        max_steps=settings.agent_limits.max_steps,
    )


def _images(settings: config.Settings) -> Any:
    """Picture-tool settings for the brain. A failure here only switches the picture tools off."""
    from jarvis_voice import images

    try:
        return images.settings_for(settings)
    except Exception as error:  # noqa: BLE001 — only the picture tools are lost
        logger.warning(f"Agent: picture tools off ({type(error).__name__}: {error})")
        return None


# ── the agent brain ──────────────────────────────────────────────────────────


def _builtin_tools(settings: config.Settings) -> list[str]:
    """Claude Code's own tools for this brain. A local model gets a short safe subset; the
    scheduling tools are always added so reminders keep working."""
    names = list(settings.agent_limits.tools)
    if settings.brain.provider == "ollama":
        names = [name for name in names if name in LOCAL_BUILTIN_TOOLS]
    # Reminders and schedules always come along (Claude Code's own cron tools).
    return names + [extra for extra in schedules.SCHEDULE_TOOLS if extra not in names]


def _lean_plans(settings: config.Settings, ladder: list, full_prompt: str, tools: list[str]) -> tuple[Any, dict]:
    """Lean mode (lean.py) for small-context brains: (plan without a ladder, {ladder index: plan})."""
    from jarvis_voice import lean

    def plan(brain: Any = None) -> Any:
        if brain is None:
            return lean.plan_for(settings, full_prompt=full_prompt, builtin_tools=tools)
        return lean.plan_for(settings, full_prompt=full_prompt, builtin_tools=tools, brain=brain)

    if not ladder:
        return plan(), {}
    found = {index: plan(brain) for index, brain in enumerate([settings.brain, *settings.fallback])}
    return None, {index: item for index, item in found.items() if item is not None}


def build_agent_llm(settings: config.Settings, channel: app_bridge.AppChannel,
                    bridge: Optional[app_bridge.ToolBridge]) -> LLMService:
    """Assemble the agent brain for a voice session: pick the brain that is ready, build its prompt
    once, apply lean mode for small brains, collect every AgentConfig field and wrap it all in the
    Pipecat service. A missing agent package becomes a ConfigError the app can show."""
    try:
        from jarvis_voice.agent import AgentConfig, saved_session
        from jarvis_voice.agent_service import ClaudeAgentLLMService
    except ImportError as error:
        raise ConfigError("runtime_missing", f"The agent engine is not in this build: {error}") from error
    from jarvis_voice import capabilities, lite, retry_effort
    from jarvis_voice.tasks import runner as task_runner
    from jarvis_voice.vision import text_lane

    home = config.agent_home()
    notebook = settings.agent.session
    resume = bool(notebook) and saved_session(home, notebook)

    ladder = agent_ladder(settings, home)
    rung = brain_ladder.first_ready(ladder) if ladder else 0
    chosen = ([settings.brain, *settings.fallback] if ladder else [settings.brain])[rung]
    if rung > 0:
        logger.warning(f"Agent: {ladder[0].label} is resting after a failure, so the session opens on "
                       f"{ladder[rung].label}")

    sdk_tools = _builtin_tools(settings)
    # The full prompt is built once; a resumed notebook starts from the version without the history.
    whole = config.agent_system_prompt(settings, with_history=True)
    opening = config.agent_system_prompt(settings, with_history=False) if resume else whole
    main_plan, rung_plans = _lean_plans(settings, ladder, whole, sdk_tools)
    plan = rung_plans.get(rung) if ladder else main_plan
    own_tools = config.agent_tools(settings)
    if plan is not None:
        opening = plan.prompt
        sdk_tools = list(plan.builtin_tools)
        own_tools = list(plan.app_tools)
        resume = False
    roomy = plan is None          # lean mode drops the extras below
    skills = settings.skills
    use_skills = roomy and skills.on
    steps = settings.agent_limits
    character = settings.character

    # Which brain, and how it reaches its provider.
    brain_part = {
        "ladder": ladder, "rung": rung, "strong_rung": retry_effort.strong_rung(settings, ladder),
        "model": chosen.model, "effort": chosen.thinking,
        "thinking": config.agent_thinking(chosen.model, chosen.thinking),
        "brain_label": brain_ladder.rung_label(chosen.provider, chosen.model),
        "env": ladder[rung].env if ladder else agent_env(settings, home),
    }
    # What it is told and what it may use.
    reach_part = {
        "system_prompt": opening, "fresh_system_prompt": whole if resume else None,
        "lean": plan, "lean_rungs": rung_plans,
        "builtin_tools": sdk_tools, "app_tools": own_tools,
        "connectors": list(getattr(settings, "connectors", None) or []) if roomy else [],
        "capabilities": capabilities.describe(settings, {"builtin_tools": sdk_tools}) if roomy else [],
        "images": _images(settings),
        "skills": skills.qualified if use_skills else [],
        "skills_plugin": skills.plugin if use_skills else "",
        "skill_permissions": skills.permissions if use_skills else {},
        "skills_locked_dirs": skills.locked_dirs,
        "persona_tools": list(character.tools),
    }
    # Session, memory and the turn loop.
    session_part = {
        "cwd": config.agent_workspace(), "session_id": notebook, "resume": resume,
        "persist": roomy, "tasks": roomy, "floor": roomy and settings.uses_floor,
        "max_turns": steps.max_steps, "recall_retry": steps.recall_retry is True,
        "outbound_guard": getattr(steps, "outbound_guard", True) is not False,
        "screen_consent": getattr(steps, "screen_consent", True) is not False,
        "retry_effort": retry_effort.EffortSettings(
            measure=getattr(steps, "retry_effort_measure", True),
            raise_on=getattr(steps, "retry_effort_raise", False),
        ),
        "memory_card": settings.agent.memory_card, "memory_dir": settings.agent.memory_dir,
    }
    # Voice, language and the user's safety choices.
    person_part = {
        "voice_script": settings.voice.script, "voice_gender": character.gender,
        "language": getattr(settings, "language", "auto"),
        "approve_irreversible": getattr(settings, "approve_irreversible", False),
        "approvals_mode": getattr(settings, "approvals_mode", "full-trust"),
        "guards": settings.guards, "phone": settings.phone,
        "windows": getattr(settings, "screen_windows", False) is True, "life": settings.life,
    }
    setup = AgentConfig(**brain_part, **reach_part, **session_part, **person_part)
    task_runner.get_runner().set_settings(settings)
    floor = Floor(settings.floor_limits) if roomy and settings.uses_floor else None
    lite.prepare(setup, settings.brain, settings.fallback)
    wants_hands = text_lane.wanted(settings) or (roomy and not setup.lite and not setup.blind)
    return ClaudeAgentLLMService(
        config=setup, channel=channel, bridge=bridge, floor=floor,
        screen=build_screen(settings) if wants_hands else None, parent_pid=parent_pid(),
    )


_ADAPTER_MODULE = "pipecat.adapters.services.open_ai_adapter"
_AGENT_MODULES = tuple(f"jarvis_voice.{name}" for name in ("agent", "agent_service", "aim", "screen"))


def preload_agent() -> bool:
    """Warm the imports of the agent engine (server.py does it on a thread). False when it is not here. Never raises."""
    try:
        __import__(_ADAPTER_MODULE)
    except Exception as error:  # noqa: BLE001 — only a slower first session
        logger.warning(f"The Pipecat adapter was not preloaded ({type(error).__name__}: {error})")
    for name in _AGENT_MODULES:
        try:
            __import__(name)
        except ImportError as error:
            logger.debug(f"Agent engine not preloaded: {error}")
            return False
        except Exception as error:  # noqa: BLE001
            logger.warning(f"Agent engine not preloaded ({type(error).__name__}: {error})")
            return False
    return True


# ── talk-only brains ─────────────────────────────────────────────────────────


def _talk_service(module: str, name: str) -> Any:
    """A Pipecat LLM service class, imported only when its brain is used."""
    import importlib

    return getattr(importlib.import_module(f"pipecat.services.{module}.llm"), name)


def _anthropic_talk(settings: config.Settings, prompt: str) -> tuple[Any, Any]:
    """Service class and settings for Claude as a talk-only brain, with its thinking budget."""
    cls = _talk_service("anthropic", "AnthropicLLMService")
    model, level, caps = settings.brain.model, settings.brain.thinking, settings.limits
    budget = config.claude_thinking(model, level)
    extras = {} if budget is None else {"thinking": cls.ThinkingConfig(**budget)}
    return cls, cls.Settings(system_instruction=prompt, extra=config.claude_extra(model, level),
                             enable_prompt_caching=caps.prompt_caching, model=model,
                             max_tokens=caps.max_tokens, **extras)


def _gemini_talk(settings: config.Settings, prompt: str) -> tuple[Any, Any]:
    """Service class and settings for Gemini as a talk-only brain."""
    cls = _talk_service("google", "GoogleLLMService")
    model = settings.brain.model
    budget = config.gemini_thinking(model, settings.brain.thinking)
    extras = {} if budget is None else {"thinking": cls.ThinkingConfig(**budget)}
    return cls, cls.Settings(system_instruction=prompt, max_tokens=settings.limits.max_tokens, model=model, **extras)


def _openrouter_talk(settings: config.Settings, prompt: str) -> tuple[Any, Any]:
    """Service class and settings for an OpenRouter model, with its reasoning switch."""
    cls = _talk_service("openrouter", "OpenRouterLLMService")
    how = config.openrouter_reasoning(settings.brain.thinking)
    return cls, cls.Settings(extra={"extra_body": {"reasoning": how}}, system_instruction=prompt,
                             model=settings.brain.model)


def _groq_talk(settings: config.Settings, prompt: str) -> tuple[Any, Any]:
    """Service class and settings for Groq, the default for any other provider."""
    cls = _talk_service("groq", "GroqLLMService")
    effort = config.groq_reasoning(settings.brain.model, settings.brain.thinking)
    extras = {} if effort is None else {"reasoning_effort": effort}
    return cls, cls.Settings(system_instruction=prompt, model=settings.brain.model, **extras)


# Talk-only brains by provider; anything not listed here goes through Groq.
_TALKERS: dict[str, Callable[[config.Settings, str], tuple[Any, Any]]] = {
    "anthropic": _anthropic_talk,
    "gemini": _gemini_talk,
    "openrouter": _openrouter_talk,
}


def build_llm(settings: config.Settings, channel: Optional[app_bridge.AppChannel] = None,
              bridge: Optional[app_bridge.ToolBridge] = None) -> LLMService:
    """The conversation brain: the agent when it is on, otherwise a plain talking model."""
    if settings.uses_agent:
        return build_agent_llm(settings, channel or AppChannel(), bridge)
    prompt = conversation_prompt(settings)
    if settings.is_cloud:
        gw = settings.cloud
        cls = _talk_service("openai", "OpenAILLMService")
        extra: dict[str, Any] = {"extra_body": {"jarvis_purpose": gw.purpose}}
        if gw.reasoning:
            extra["reasoning_effort"] = gw.reasoning
        return cls(api_key=gw.token, base_url=gw.url + "/v1",
                   settings=cls.Settings(extra=extra, system_instruction=prompt, model=gw.brain_model))
    provider = settings.brain.provider
    if provider == "ollama":
        raise ConfigError("agent_off", "The Ollama brain only runs with the agent ([agent] enabled)")
    cls, chosen = _TALKERS.get(provider, _groq_talk)(settings, prompt)
    return cls(api_key=settings.keys.for_brain(provider), settings=chosen)


# ── ears, voice, turns ───────────────────────────────────────────────────────


def build_stt(settings: config.Settings) -> ears.SeamlessGeminiSTTService:
    """Streaming speech to text through Gemini, behind the noise gate; on Jarvis Cloud the gateway
    holds the key, otherwise the user's own key and the spare key pool are used."""
    heard = settings.ears
    door = ears.GateSettings(
        preroll_secs=heard.gate_preroll_secs, hangover_secs=heard.gate_hangover_secs, start_secs=heard.gate_start_secs,
        min_volume=heard.gate_min_volume, confidence=heard.gate_confidence, enabled=heard.gate,
    )
    service = ears.SeamlessGeminiSTTService
    listen = service.Settings(adaptation_phrases=config.hint_phrases(settings) or None,
                              languages=list(heard.languages), model=heard.model)
    if settings.is_cloud:
        gateway = settings.cloud.url
        made = service(cloud=True, gate=door, settings=listen, api_key=settings.cloud.token,
                       http_options=jarvis_cloud.listen_http_options(gateway))
        allow_plain_gateway(made, gateway)
        return made
    return service(cloud=False, gate=door, settings=listen, api_key=settings.keys.gemini,
                   keys=live_keys.pool_for(settings))


def build_clip_stt(settings: config.Settings, *, turn_listener: object = None,
                   notify: Optional[Callable[[dict], Awaitable[object]]] = None) -> clip_ears.ClipSTTService:
    """Clip ears: each finished turn is sent as one recording and transcribed in one go."""
    heard = settings.ears
    limit = heard.clip_timeout_secs
    if settings.is_cloud:
        writer = clip_ears.CloudClipTranscriber(token=settings.cloud.token, url=settings.cloud.url, timeout_secs=limit)
    else:
        writer = clip_ears.DirectClipTranscriber(languages=list(heard.clip_languages), model=heard.clip_model,
                                                 api_key=settings.keys.gemini, timeout_secs=limit)
    return clip_ears.ClipSTTService(transcriber=writer, notify=notify, turn_listener=turn_listener,
                                    vocabulary=config.hint_phrases(settings), timeout_secs=limit)


def ptt_stop_strategy(user_params: Any) -> Any:
    """The push-to-talk stop strategy in these turn rules, if there is one."""
    found = getattr(getattr(user_params, "user_turn_strategies", None), "stop", None) or []
    return next((item for item in found if isinstance(item, PushToTalkStopStrategy)), None)


def build_speaker(settings: config.Settings, notify: Optional[Callable[[dict], Awaitable[object]]] = None) -> object:
    """The voice that turns text into audio: the cloud voice, the plain live voice, or the
    expressive voice that falls back to the live one."""
    who = settings.voice_name
    if settings.is_cloud:
        return jarvis_cloud.CloudSpeech(voice=who, token=settings.cloud.token, url=settings.cloud.url)
    keys = settings.keys
    spares = live_keys.pool_for(settings)

    def standard() -> Any:
        idle = getattr(settings.voice, "live_idle_close_secs", tts_gemini.LIVE_IDLE_CLOSE_SECS)
        return tts_gemini.LiveSpeech(voice=who, model=settings.voice.live_model, api_key=keys.gemini, keys=spares,
                                     idle_close_secs=idle)

    if settings.voice_engine == "live":
        return standard()
    lanes = tts_gemini.SpeechLanes(models=[settings.voice.model],
                                   keys=[("key", keys.gemini), ("backup", keys.gemini_backup)])
    keyed = tts_gemini.KeySpeech(voice=who, lanes=lanes)
    return tts_gemini.ExpressiveSpeech(notify=notify, make_standard=standard, key=keyed)


_CHUNK_FIELDS = ("chunk_min_chars", "chunk_next_min_chars", "chunk_max_hold_secs")


def _mouth_options(settings: config.Settings) -> dict:
    """What every voice service shares: text chunking, the first-audio wait and the garbled-text filter."""
    shared = {name: getattr(settings.voice, name) for name in _CHUNK_FIELDS}
    shared["garbled_filter"] = settings.guards.garbled_filter
    shared["stop_frame_timeout_s"] = FIRST_AUDIO_PATIENCE_SECS
    return shared


def build_tts(settings: config.Settings, notify: Optional[Callable[[dict], Awaitable[object]]] = None) -> tts_gemini.GeminiDirectedTTSService:
    """The Pipecat text-to-speech stage around the chosen speaker."""
    voice_choice = google_tts.GeminiTTSService.Settings(voice=settings.voice_name, model=settings.voice_model)
    return tts_gemini.GeminiDirectedTTSService(speaker=build_speaker(settings, notify), settings=voice_choice,
                                               style=settings.voice.style, **_mouth_options(settings))


def choose_speech(settings: config.Settings) -> str:
    """'cloud' or 'offline'. Local-only mode never speaks through the cloud."""
    if getattr(settings, "local_only", False) is not True and settings.speech == "cloud":
        return "cloud"
    from jarvis_voice import offline_voice

    return offline_voice.choose_speech(settings)


def preload_offline(language: str) -> None:
    """Load the offline speech models for a language ahead of time."""
    from jarvis_voice import offline_voice

    offline_voice.preload(language)


def build_offline_stt(settings: config.Settings) -> Any:
    """Speech to text that never leaves the PC."""
    from jarvis_voice import offline_voice

    return offline_voice.OfflineSTTService(language=settings.language)


def build_offline_tts(settings: config.Settings) -> Any:
    """Text to speech that never leaves the PC, with the same chunking as the cloud voice."""
    from jarvis_voice import offline_voice

    return offline_voice.OfflineTTSService(**_mouth_options(settings))


def build_user_params(settings: config.Settings) -> llm_response_universal.LLMUserAggregatorParams:
    """How a user turn starts and ends: the push-to-talk key, or voice activity plus a turn
    detector (smart turn or a plain speech timeout), and what to do with an empty turn."""
    rules = settings.turn
    detector = SileroVADAnalyzer(params=VADParams(
        stop_secs=rules.vad_stop_secs, start_secs=rules.vad_start_secs, confidence=rules.vad_confidence,
    ))
    if settings.push_to_talk:
        # The key decides both ends of the turn.
        openers: list = [ExternalUserTurnStartStrategy(enable_interruptions=True)]
        closers: list = [PushToTalkStopStrategy()]
    else:
        if not rules.smart_turn:
            closers = [SpeechTimeoutUserTurnStopStrategy(user_speech_timeout=rules.speech_timeout_secs)]
        else:
            smart = LocalSmartTurnAnalyzerV3(params=SmartTurnParams(stop_secs=rules.smart_turn_max_wait_secs))
            closers = [JarvisTurnStopStrategy(finished_wait_secs=rules.finished_wait_secs, turn_analyzer=smart)]
        # A final transcript may open a turn; an interim one never does.
        openers = [VADUserTurnStartStrategy(), TranscriptionUserTurnStartStrategy(use_interim=False)]
    blank = (EmptyUserTurnConfig(max_consecutive_recoveries=2, interrupted_prompt=EMPTY_TURN_CUE)
             if settings.uses_agent else EmptyUserTurnConfig())
    return LLMUserAggregatorParams(
        empty_user_turn=blank,
        user_turn_strategies=UserTurnStrategies(stop=closers, start=openers),
        vad_analyzer=detector,
    )


# ── sessions ─────────────────────────────────────────────────────────────────


@dataclass
class SessionState:
    """One voice session's live state. `public()` is what status pages may show: never the conversation."""

    id: int
    settings: config.Settings
    # pipeline pieces, filled in while the session is built
    worker: Any = None
    connection: Any = None
    bridge: Any = None
    llm: Any = None
    live: Any = None
    interpreter: Any = None
    # numbers for the status page
    turns: int = 0
    last_latency_ms: Optional[int] = None
    last_error: Optional[dict] = None
    # timing (wall clock for "seconds", monotonic for the start-up log line)
    started_at: float = field(default_factory=time.time)
    started_mono: float = field(default_factory=time.monotonic)
    config_mono: Optional[float] = None
    connected_at: Optional[float] = None
    ended: bool = False
    # A reply is being written or spoken right now (`_ReplyWatch`); read by the Stop of a plain brain.
    writing: bool = False
    speaking: bool = False

    def public(self) -> dict:
        """Numbers about this session for the app's status page; never what was said."""
        view = {"id": self.id, "turns": self.turns, "seconds": round(time.time() - self.started_at)}
        view["last_latency_ms"] = self.last_latency_ms
        view["last_error"] = self.last_error
        view.update(self.settings.public())
        return view


_sessions: dict[int, SessionState] = {}
_numbers = itertools.count(1)
_config_at: Optional[float] = None


def config_received() -> None:
    """The app sent its config (start-up timing in the logs only)."""
    global _config_at
    _config_at = time.monotonic()


def active_sessions() -> list[SessionState]:
    """Sessions that are being built or are running, oldest first."""
    return list(_sessions.values())


def _mind(session: Any) -> Any:
    """The agent brain behind a session's LLM service, if it has one."""
    return getattr(getattr(session, "llm", None), "brain", None)


def resolve_tool(call_id: str, payload: dict) -> bool:
    """An app tool answered: hand it to whichever session's bridge is waiting for that call."""
    return any(
        session.bridge.resolve(call_id, payload)
        for session in active_sessions()
        if getattr(session, "bridge", None) is not None
    )


async def _cut_plain_reply(session: Any) -> bool:
    """Stop for a brain that is not the agent brain: end the reply that is being written or spoken.

    The same thing that happens when they talk over Jarvis: an interruption goes into the pipeline, which
    cancels the request to the AI provider in the middle of its answer (the stream is closed, no more of it
    is asked for or paid for), empties what was waiting to be spoken and stops the voice. True = a reply was
    under way and the interruption was handed to the pipeline. Nothing is sent while no reply is under way.
    """
    worker = getattr(session, "worker", None)
    if worker is None or getattr(session, "llm", None) is None:
        return False
    if not (getattr(session, "writing", False) or getattr(session, "speaking", False)):
        return False
    try:
        await worker.queue_frame(InterruptionWorkerFrame())
    except Exception as error:  # noqa: BLE001 - the reply then runs to its end, and the app is told nothing stopped
        logger.warning(f"Stop: the reply could not be cut ({type(error).__name__})")
        return False
    return True


async def _cut_voice(session: Any) -> bool:
    """Their Stop ended the agent brain's turn: what it had already written is not spoken after it.

    The brain's words go down the pipeline as it writes them and wait there for the voice, which is
    sentences behind. Stopping the brain alone left them there: the voice went on for 5 to 18 s after Stop
    (live check of round 4), beginning a moment after the status had gone back to ready. The interruption
    empties what waits and stops the voice, as when they talk over Jarvis. It is sent whether or not a
    sound has been made yet: the first sentence may still be on its way to the voice. Never raises."""
    worker = getattr(session, "worker", None)
    if worker is None:
        return False
    try:
        await worker.queue_frame(InterruptionWorkerFrame())
    except Exception as error:  # noqa: BLE001 - the brain is stopped all the same
        logger.warning(f"Stop: the voice could not be cut ({type(error).__name__})")
        return False
    return True


def _stop_waiting_lines(session: Any, pending_line: Any) -> bool:
    """Lines that have not been handed to the brain yet do not start (agent_service `stop_lines`)."""
    stop_lines = getattr(getattr(session, "llm", None), "stop_lines", None)
    if not callable(stop_lines):
        return False
    try:
        return bool(stop_lines(pending_line))
    except Exception as error:  # noqa: BLE001
        logger.warning(f"Stop: waiting lines were not dropped ({type(error).__name__})")
        return False


async def interrupt_work(pending_line: Any = None) -> bool:
    """The emergency stop, the Stop button, Face Lock and sign-out: halt Live mode, the interpreter and every busy brain.

    `pending_line`: the page's Stop names the typed line it has seen nothing of yet. A line that is still
    on its way here is refused when it arrives, so a Stop pressed before the turn began still stops it."""
    from jarvis_voice import live_eye

    stopped_any = False
    try:
        stopped_any = bool(await live_eye.stop_current("stopped"))
    except Exception as error:  # noqa: BLE001
        logger.debug(f"Live mode stop failed: {error}")
    for one in active_sessions():
        gate = getattr(one, "interpreter", None)
        translating = getattr(gate, "mode", None)
        if translating is not None and getattr(translating, "active", False):
            await translating.turn_off("stopped")
            stopped_any = True
        brain = _mind(one)
        if _stop_waiting_lines(one, pending_line):
            stopped_any = True
        if getattr(brain, "working", False):
            # Their own Stop also ends the background jobs the stopped turn started (agent.py `stop_turn`).
            stop_turn = getattr(type(brain), "stop_turn", None)
            stopping = asyncio.ensure_future(brain.stop_turn() if callable(stop_turn) else brain.interrupt())
            # The brain's stop runs up to its first wait (it has marked the turn stopped by then), and the
            # voice is cut without waiting for the brain's process to answer.
            await asyncio.sleep(0)
            try:
                await _cut_voice(one)
            finally:
                await stopping
            stopped_any = True
        elif await _cut_plain_reply(one):
            # No turn is running: a plain brain's reply, or an agent brain's last reply still being spoken.
            stopped_any = True
    return stopped_any


async def compact_now() -> bool:
    """The user's "Compact now": the first session whose brain can do it."""
    for session in active_sessions():
        compact = getattr(_mind(session), "compact_now", None)
        if callable(compact):
            return bool(await compact())
    return False


def memory_note(text: str) -> bool:
    """The app's memory card changed: tell the first brain that listens."""
    for session in active_sessions():
        tell = getattr(_mind(session), "memory_changed", None)
        if callable(tell):
            return bool(tell(text))
    return False


async def set_interpreter(on: bool) -> dict:
    """Switch the interpreter (live translation) of the first session that has one on or off."""
    with_gate = [session for session in active_sessions() if getattr(session, "interpreter", None) is not None]
    if not with_gate:
        return {"ok": False, "on": False, "code": "no_session"} if on else {"ok": True, "on": False}
    session = with_gate[0]
    mode = session.interpreter.mode
    if not on:
        return await mode.turn_off("user")
    if getattr(session.settings, "push_to_talk", False):
        return {"ok": False, "on": False, "code": "ptt"}   # translation needs the open microphone
    return await mode.turn_on()


async def awareness_cue(text: str) -> bool:
    """Awareness wants Jarvis to speak first: through the agent service, else straight into the context."""
    for session in active_sessions():
        service = getattr(session, "llm", None)
        if isinstance(service, LLMService) and hasattr(service, "awareness_cue"):
            return bool(await service.awareness_cue(text))
        if getattr(session, "worker", None) is not None:
            nudge = LLMMessagesAppendFrame([{"role": "user", "content": text}], run_llm=True)
            await session.worker.queue_frames([nudge])
            return True
    return False


def _even(blob: bytes) -> bytes:
    """Drop a trailing odd byte so 16-bit samples stay whole."""
    return blob[: len(blob) & ~1]


def buffered_audio_frames(audio: bytes, sample_rate: int) -> list:
    """A push-to-talk recording as mono 20 ms frames; capped at MAX_BUFFERED_AUDIO_BYTES, odd tails dropped."""
    if sample_rate <= 0 or not audio:
        return []
    pcm = _even(audio[:MAX_BUFFERED_AUDIO_BYTES])
    size = max(2, 2 * int(sample_rate * _FRAME_SECS))
    pieces = (_even(pcm[offset: offset + size]) for offset in range(0, len(pcm), size))
    return [InputAudioRawFrame(num_channels=1, sample_rate=sample_rate, audio=piece) for piece in pieces if piece]


async def manual_turn(state: str, audio: bytes = b"", sample_rate: int = AUDIO_IN_SAMPLE_RATE) -> bool:
    """The app's push-to-talk key ("start" with the recorded audio, or "end"). With an open mic VAD owns the turn."""
    if state not in ("start", "end"):
        return False
    delivered = False
    for one in active_sessions():
        worker = getattr(one, "worker", None)
        if worker is None:
            continue
        ptt = bool(getattr(one.settings, "push_to_talk", False))
        frames: list = []
        if ptt:
            frames.append(ProposedUserStartedSpeakingFrame() if state == "start" else ProposedUserStoppedSpeakingFrame())
        if state == "start":
            frames.extend(buffered_audio_frames(audio, sample_rate))
        if frames:
            await worker.queue_frames(frames)
            delivered = True
    return delivered


async def _drop_connection(connection: Any) -> None:
    """Close a WebRTC connection, ignoring errors from one that is already gone."""
    if connection is None:
        return
    try:
        await connection.disconnect()
    except Exception as error:  # noqa: BLE001 — it may be gone already
        logger.debug(f"Closing the WebRTC connection: {error}")


async def end_all_sessions(reason: str) -> None:
    """A new offer (or shutdown): cancel running sessions; one still being built is marked and cut off."""
    for one in active_sessions():
        if one.worker is not None:
            try:
                await one.worker.cancel(reason=reason)
            except Exception as error:  # noqa: BLE001
                logger.debug(f"Session {one.id}: cancel failed: {error}")
        elif not one.ended:
            one.ended = True
            await _drop_connection(one.connection)


class _StartTimeline(base_observer.BaseObserver):
    """Start-up timing: one log line when Jarvis's first audio of the session goes out."""

    def __init__(self, state: SessionState) -> None:
        super().__init__()
        self._state = state
        self._done = False

    async def on_push_frame(self, data: Any) -> None:
        """Watch frames until the first sign that the assistant started talking."""
        if self._done or not isinstance(getattr(data, "frame", None), BotStartedSpeakingFrame):
            return
        self._done = True
        now = time.monotonic()
        held = self._state
        after_config = "?" if held.config_mono is None else f"{now - held.config_mono:.1f} s"
        logger.info(f"Session {held.id}: first audio after {now - held.started_mono:.1f} s, "
                    f"{after_config} after the config")


class _ReplyWatch(base_observer.BaseObserver):
    """Keeps on the session whether a reply is being written or spoken, for `_cut_plain_reply`."""

    def __init__(self, state: SessionState) -> None:
        super().__init__()
        self._state = state

    async def on_push_frame(self, data: Any) -> None:
        frame = getattr(data, "frame", None)
        state = self._state
        if isinstance(frame, LLMFullResponseStartFrame):
            state.writing = True
        elif isinstance(frame, LLMFullResponseEndFrame):
            state.writing = False
        elif isinstance(frame, BotStartedSpeakingFrame):
            state.speaking = True
        elif isinstance(frame, BotStoppedSpeakingFrame):
            state.speaking = False
        elif isinstance(frame, pc_frames.InterruptionFrame):
            state.writing = False     # the request was cancelled: its end frame may never come


async def _reconnect_if_missed(connection: Any, state: SessionState) -> None:
    """Works around a Pipecat race that can swallow the "connected" event: when the link has been up for
    CONNECT_GRACE_SECS and the event still has not come, connect once more (watched for CONNECT_WATCH_SECS)."""
    if state.connected_at is not None:
        return
    clock = asyncio.get_running_loop().time
    give_up = clock() + CONNECT_WATCH_SECS
    first_up: Optional[float] = None
    while clock() < give_up and state.connected_at is None:
        try:
            linked = bool(connection.is_connected())
        except Exception:  # noqa: BLE001
            linked = False
        if linked:
            if first_up is None:
                first_up = clock()
            if clock() - first_up >= CONNECT_GRACE_SECS:
                logger.warning(f"Session {state.id}: the link is up but no connected event arrived "
                               "(Pipecat race); connecting again")
                await connection.connect()
                return
        else:
            first_up = None
        await asyncio.sleep(_CONNECT_LOOK_SECS)


def _prepare_off_loop(settings: config.Settings) -> tuple[Any, str]:
    """The slow, blocking part of a start (models, imports, probes); run on a worker thread."""
    from jarvis_voice import lean, offline_voice

    if settings.uses_agent:
        preload_agent()
    turn_rules = build_user_params(settings)
    settings.speech_now = way = choose_speech(settings)
    if way == "offline":
        offline_voice.set_ears(settings.offline_ears or "base")
        preload_offline(settings.language)
    lean.prepare(settings)
    return turn_rules, way


async def _refuse(connection: Any, why: str) -> None:
    """Log why a session cannot start and hang up the connection."""
    logger.error(f"Voice session could not start: {why}")
    await _drop_connection(connection)


async def run_session(connection: Any) -> None:
    """One WebRTC offer from the app, from settings to the end of the conversation (server.py runs it as a task)."""
    from jarvis_voice import errors, interpreter, live_eye, speaker, speed

    try:
        settings = load_settings()
    except ConfigError as error:
        await _refuse(connection, str(error))
        return
    lacking = missing_keys(settings)
    if lacking:
        await _refuse(connection, "no key for " + ", ".join(lacking))   # names only, never values
        return

    # From here on the session is visible to the HTTP helpers above (stop, compact, interpreter),
    # and the `finally` below is the one place that tears it down again.
    state = SessionState(id=next(_numbers), settings=settings, connection=connection, config_mono=_config_at)
    _sessions[state.id] = state
    bridge: Any = None
    llm: Any = None
    watch: Optional[asyncio.Task] = None
    try:
        audio_both_ways = TransportParams(audio_out_enabled=True, audio_in_enabled=True)
        transport = SmallWebRTCTransport(params=audio_both_ways, webrtc_connection=connection)
        channel = AppChannel()
        if settings.uses_agent and settings.agent.tools:
            bridge = ToolBridge(channel, timeout_secs=settings.agent_limits.tool_timeout_secs)
        state.bridge = bridge
        turn_rules, way = await asyncio.to_thread(_prepare_off_loop, settings)
        if state.ended:
            return  # a newer offer arrived while this one was being prepared

        # Ears and mouth: on-device models when speech must stay offline, otherwise Gemini; with clip
        # ears each finished turn is transcribed as one recording instead of a live stream.
        state.llm = llm = build_llm(settings, channel, bridge)
        if way == "offline":
            ears_part, mouth_part = build_offline_stt(settings), build_offline_tts(settings)
        elif not settings.clip_ears:
            ears_part, mouth_part = build_stt(settings), build_tts(settings, notify=channel.send)
        else:
            key_strategy = ptt_stop_strategy(turn_rules)
            ears_part = build_clip_stt(settings, notify=channel.send, turn_listener=key_strategy)
            mouth_part = build_tts(settings, notify=channel.send)

        context = LLMContext()
        pair = LLMContextAggregatorPair(context, user_params=turn_rules)
        if hasattr(llm, "watch_context"):
            llm.watch_context(context)
        translator_gate = interpreter.build_gate(
            sample_rate=AUDIO_IN_SAMPLE_RATE,
            make_translator=lambda: interpreter.sdk_translator(settings),
            notify=channel.send,
        )
        live_gate = live_eye.build_gate(sample_rate=AUDIO_IN_SAMPLE_RATE)
        state.interpreter = translator_gate
        state.live = live_gate
        # Audio comes in, is heard, may be translated, reaches the brain, is spoken, goes out.
        hearing_side = [transport.input(), speaker.build_tap(AUDIO_IN_SAMPLE_RATE),  # tap: None without a voice-print model
                        live_gate, ears_part, translator_gate]
        speaking_side = [pair.user(), llm, mouth_part, transport.output(), pair.assistant()]
        chain = [p for p in hearing_side + speaking_side if p is not None]
        latency = UserBotLatencyObserver()
        quiet_limit = None if settings.clip_ears else (settings.session.idle_timeout_secs or None)
        knobs = PipelineParams(enable_usage_metrics=True, enable_metrics=True,
                               audio_out_sample_rate=config.AUDIO_OUT_SAMPLE_RATE,
                               audio_in_sample_rate=AUDIO_IN_SAMPLE_RATE)
        worker = PipelineWorker(
            Pipeline(chain),
            cancel_on_idle_timeout=False,
            idle_timeout_secs=quiet_limit,
            observers=[latency, _StartTimeline(state), _ReplyWatch(state)],
            rtvi_observer_params=RTVIObserverParams(llm_raw_text_enabled=True),
            params=knobs,
        )
        channel.attach(worker)
        state.worker = worker

        async def timed_parts(_source: Any, breakdown: Any) -> None:
            """Per-stage timings of one turn, logged and sent to the app."""
            row = speed.record(breakdown)
            if not row:
                return
            logger.info(speed.line(row))
            await channel.send({"type": "jarvis-speed", **row})

        async def timed_turn(_source: Any, seconds: float) -> None:
            """The user-to-assistant delay of one turn."""
            state.turns += 1
            state.last_latency_ms = int(round(seconds * 1000))
            await channel.send({"type": "jarvis-latency", "ms": state.last_latency_ms})

        async def broke(_source: Any, frame: Any) -> None:
            """A pipeline error, described for the user and kept for the status page."""
            told = errors.describe(frame, settings)
            state.last_error = dict(told, at=int(time.time()))
            await channel.send(told)

        async def went_quiet(_source: Any) -> None:
            """Long silence ends the call, unless background work or a reminder still needs the line."""
            mind = getattr(llm, "brain", None)
            if mind is not None and (getattr(mind, "jobs", None) or getattr(mind, "reminder_soon", False)):
                logger.info(f"Session {state.id}: silence, but a job or a reminder is still due; the line stays open")
                return
            await channel.send({"type": "jarvis-idle"})
            await worker.cancel(reason="idle timeout")

        async def app_joined(_source: Any, _client: Any) -> None:
            """The app connected: start the brain and, when wanted, let it greet the user first."""
            if state.connected_at is None:
                state.connected_at = time.monotonic()
            begin = getattr(llm, "start_brain", None)
            if begin is not None:
                begin()   # the Claude process starts only once the connection is up
            if not (settings.session.greeting and settings.agent.greet):
                return
            resumed = bool(getattr(getattr(llm, "brain", None), "resuming", False))
            context.add_message({"content": opening_cue(settings, resumed=resumed), "role": "user"})
            await worker.queue_frames([LLMRunFrame()])

        async def app_left(_source: Any, _client: Any) -> None:
            """The app hung up: stop the pipeline."""
            await worker.cancel()

        # Pipecat calls these back by event name. Latency numbers feed the status page and the
        # speed panel; errors become a message the app can show; idle and hang-up end the worker.
        for source, event, handler in (
            (latency, "on_latency_breakdown", timed_parts),
            (latency, "on_latency_measured", timed_turn),
            (worker, "on_pipeline_error", broke),
            (worker, "on_idle_timeout", went_quiet),
            (transport, "on_client_connected", app_joined),
            (transport, "on_client_disconnected", app_left),
        ):
            source.event_handler(event)(handler)

        watch = asyncio.create_task(_reconnect_if_missed(connection, state))
        await PipelineRunner(handle_sigint=False).run(worker)
    except ConfigError as error:
        logger.error(f"Voice session could not start: {error}")
        await _drop_connection(connection)
    except Exception as error:  # noqa: BLE001
        logger.error(f"Voice session failed ({type(error).__name__}: {error})")
        await _drop_connection(connection)
    finally:
        if watch is not None:
            watch.cancel()
        if bridge is not None:
            bridge.close()
        discard = getattr(llm, "discard", None)
        if discard is not None:
            try:
                await discard()
            except Exception as error:  # noqa: BLE001
                logger.debug(f"While stopping the brain: {error}")
        _sessions.pop(state.id, None)
        logger.info(f"Session {state.id} ended: {state.turns} turns, {round(time.monotonic() - state.started_mono)} s")
