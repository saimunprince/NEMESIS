# Open-source personal AI assistant projects on GitHub and GitLab (read 2026-12-14)

Method note: all star counts, licences (SPDX id as GitHub detects it), "last push" and "created" dates were read on 2026-12-14 from the public GitHub search API (`api.github.com/search/repositories`, sorted by stars) and from the repo pages. "NOASSERTION" means GitHub found a licence file it could not classify (custom or multi-licence); "none" means no detected licence file. GitLab data is from `gitlab.com/api/v4/projects?search=...&order_by=star_count`. README summaries come from the GitHub repo pages fetched the same day. Nothing was cloned or run.

## 1. Top projects by stars and by recent growth (GitHub topics/search and GitLab)

### Takeaway
The star leaders around "personal assistant" are no longer voice assistants: they are chat-channel agent harnesses (OpenClaw 396k, Hermes Agent 272k), browser/computer-use infrastructure (browser-use 123k, UI-TARS Desktop 40k, Cua 36k) and skill collections (anthropics/skills 208k). Voice-first desktop assistants with PC control are a comparatively small, fragmented field (largest "jarvis"-named repos are 1k-3k stars, except OpenJarvis at 22k, which is not voice-first). GitLab has essentially nothing relevant (top hits have 0-55 stars).

### Cited Findings

Assistants / agent harnesses (stars | licence | last push | created | purpose):
- openclaw/openclaw | 396,142 | MIT | 2026-12-14 | 2025-11-24 | self-hosted assistant reached through chat apps; local Gateway, skills, nodes with voice/canvas/screen — [repo](https://github.com/openclaw/openclaw)
- NousResearch/hermes-agent | 271,978 | NOASSERTION (README says MIT) | 2026-12-14 | 2025-07-22 | self-improving agent, skills, memory, gateway to messaging channels — [repo](https://github.com/NousResearch/hermes-agent)
- lobehub/lobehub | 86,667 | NOASSERTION | 2026-12-14 | 2023-05-21 | "super-agents" chat workspace — [topic search](https://api.github.com/search/repositories?q=topic:personal-assistant&sort=stars)
- Mintplex-Labs/anything-llm | 69,213 | MIT | 2026-12-11 | local-first agent/RAG desktop app — [topic search](https://api.github.com/search/repositories?q=topic:local-ai&sort=stars)
- openinterpreter/openinterpreter | 69.1k (page) | Apache-2.0 | active | now a Rust fork of OpenAI Codex "optimized for low-cost models" — [repo](https://github.com/openinterpreter/open-interpreter)
- CherryHQ/cherry-studio | 54,416 | AGPL-3.0 | 2026-12-14 | AI workspace desktop app — [topic search](https://api.github.com/search/repositories?q=topic:computer-use&sort=stars)
- tinyhumansai/openhuman | 43,171 | GPL-3.0 | 2026-12-13 | created 2026-02-18 | agent harness — [topic search](https://api.github.com/search/repositories?q=topic:ai-assistant&sort=stars)
- agentscope-ai/QwenPaw | 38,779 | Apache-2.0 | 2026-12-14 | created 2026-02-24 | personal assistant, multi-channel — [search](https://api.github.com/search/repositories?q=personal+assistant+created:%3E2026-01-01&sort=stars)
- zeroclaw-labs/zeroclaw | 33,772 | Apache-2.0 | 2026-12-14 | created 2026-02-13 | small autonomous assistant infrastructure — [repo](https://github.com/zeroclaw-labs/zeroclaw)
- nanocoai/nanoclaw | 31,276 | MIT | 2026-12-14 | created 2026-01-31 | always-on assistant, each agent in its own container — [repo](https://github.com/nanocoai/nanoclaw)
- Fosowl/agenticSeek | 27,747 | GPL-3.0 | 2026-12-09 | 2025-02-19 | fully local Manus alternative, voice optional — [repo](https://github.com/Fosowl/agenticSeek)
- open-jarvis/OpenJarvis | 21,759 | Apache-2.0 | 2026-12-14 | created 2026-02-15 | "Personal AI, On Personal Devices" (Stanford) — [repo](https://github.com/open-jarvis/OpenJarvis)
- leon-ai/leon | 17,779 | MIT | 2026-12-14 | 2019-02-10 | open-source personal assistant — [repo](https://github.com/leon-ai/leon)
- eigent-ai/eigent | 16,011 | Apache-2.0 | 2026-12-10 | desktop "Claude Cowork alternative" — [topic search](https://api.github.com/search/repositories?q=topic:desktop-agent&sort=stars)
- n8n-io/nod | 7,530 | Apache-2.0 | 2026-12-14 | created 2026-09-25 | personal agent with its own computer — [topic search](https://api.github.com/search/repositories?q=topic:personal-assistant&sort=stars)
- Orkas-AI/Orkas | 7,437 | MIT | 2026-12-13 | created 2026-04-29 | local-first desktop AI team — [topic search](https://api.github.com/search/repositories?q=topic:desktop-agent&sort=stars)
- simplexai-labs/linger | 6,896 | NOASSERTION ("Linger Open Source License", Apache-2.0 plus conditions) | 2026-12-14 | created 2026-11-10 | fully local personal agent on PC — [repo](https://github.com/simplexai-labs/linger)
- netease-youdao/LobsterAI | 6,697 | MIT | 2026-12-14 | created 2026-02-12 | local-first desktop agent, Office editing, browser — [search](https://api.github.com/search/repositories?q=computer+use+agent+created:%3E2026-01-01&sort=stars)
- MycroftAI/mycroft-core | 6,605 | Apache-2.0 | archived, last push 2024-09-08 — [topic search](https://api.github.com/search/repositories?q=topic:voice-assistant&sort=stars)
- huangjunsen0406/py-xiaozhi | 3,579 | MIT | 2026-12-11 | Python voice assistant client with MCP, IoT — [topic search](https://api.github.com/search/repositories?q=topic:voice-assistant&sort=stars)
- Mirix-AI/MIRIX | 3,532 | Apache-2.0 | 2026-12-07 | multi-agent assistant that tracks on-screen activity for memory — [topic search](https://api.github.com/search/repositories?q=topic:personal-assistant&sort=stars)
- Priler/jarvis | 3,036 | NOASSERTION | 2026-02-18 | offline voice assistant in Rust — [topic search](https://api.github.com/search/repositories?q=topic:voice-assistant&sort=stars)
- moltis-org/moltis | 3,009 | MIT | 2026-12-14 | created 2026-01-29 | persistent personal agent server in Rust with voice — [search](https://api.github.com/search/repositories?q=topic:voice-assistant+created:%3E2026-01-01&sort=stars)

"Jarvis"-named and voice desktop assistants (small but directly comparable):
- topic:jarvis has 1,277 repos; top are kalliope-project/kalliope 1,796 (GPL-3.0, last push 2023), GauravSingh9356/J.A.R.V.I.S 1,536 (MIT), kishanrajput23/Jarvis-Desktop-Voice-Assistant 1,118 (MIT, pushed 2026-10-07), ethanplusai/jarvis 1,074 (voice for Claude Code on Mac, created 2026-03-26), akshayaggarwal99/jarvis-ai-assistant 687 (MIT, Mac) — [topic search](https://api.github.com/search/repositories?q=topic:jarvis&sort=stars)
- 2026-created "jarvis" repos: adewaskar/jarvis 1,105 (MIT), jgm-source/jarvis-opensource 1,009 (Portuguese voice assistant that controls the PC, fork of FatihMakes MARK), FatihMakes/Mark-XXXIX-OR 669 (no licence), sosoj92/jarvis-assistant-vocal 590 (MIT, French, Claude or Ollama), EricTechPro/jarvis 552 (AGPL-3.0, "sees your screen, points, draws, clicks"), yokarakas/jarvis 504 (MIT, Gemini Live) — [search](https://api.github.com/search/repositories?q=jarvis+created:%3E2026-01-01&sort=stars)
- SaarthurR/atticus-mac 995 (MIT, created 2026-10-10, "fast, free voice assistant for your Mac... learns your shortcuts"); heardlabs/heard 2,282 (Apache-2.0, voice for Claude Code/Codex on macOS); codeWithNitish01/OpenUltron 244 (Apache-2.0, created 2026-11-28, "neural-orb HUD, offline wake word" for PC) — [search](https://api.github.com/search/repositories?q=voice+assistant+created:%3E2026-01-01&sort=stars), [topic:wake-word](https://api.github.com/search/repositories?q=topic:wake-word&sort=stars)

Computer use / desktop control:
- browser-use/browser-use | 123,438 | MIT | 2026-12-14 — [repo](https://github.com/browser-use/browser-use)
- vercel-labs/agent-browser | 56,261 | Apache-2.0 | 2026-12-14 | created 2026-01-11 | browser automation CLI for agents — [repo](https://github.com/vercel-labs/agent-browser)
- microsoft/playwright-mcp | 41,010 | Apache-2.0 | 2026-12-14 — [repo](https://github.com/microsoft/playwright-mcp)
- bytedance/UI-TARS-desktop | 39,593 | Apache-2.0 | ARCHIVED (page: archived 2026-11-09), last push 2026-10-09 — [repo](https://github.com/bytedance/UI-TARS-desktop)
- trycua/cua | 35,698 | MIT (mixed, see section 4) | 2026-12-14 — [repo](https://github.com/trycua/cua)
- milind-soni/OpenMausBot | 32,273 | Apache-2.0 | created 2026-08-11 | bots with a virtual machine — [topic search](https://api.github.com/search/repositories?q=topic:computer-use&sort=stars)
- vercel-labs/agent-desktop | 28,983 | Apache-2.0 | 2026-12-13 | created 2026-02-19 | "Computer use CLI for AI agents" — [repo](https://github.com/vercel-labs/agent-desktop)
- microsoft/OmniParser | 25,682 | CC-BY-4.0 (repo) | 2026-11-25 | screen parsing for vision GUI agents — [repo](https://github.com/microsoft/OmniParser)
- simular-ai/Agent-S | 13,177 | Apache-2.0 | 2026-12-14 — [repo](https://github.com/simular-ai/Agent-S)
- CursorTouch/Windows-MCP | 12,894 | MIT | 2026-12-14 — [repo](https://github.com/CursorTouch/Windows-MCP)
- asweigart/pyautogui | 12,785 | BSD-3-Clause | last push 2024-08-20 — [repo](https://github.com/asweigart/pyautogui)
- bytebot-ai/bytebot | 11,089 | Apache-2.0 | ARCHIVED, last push 2025-09-12 — [topic search](https://api.github.com/search/repositories?q=topic:computer-use&sort=stars)
- microsoft/UFO | 10,288 | MIT | 2026-10-30 — [repo](https://github.com/microsoft/UFO)
- pywinauto/pywinauto | 6,505 | BSD-3-Clause | 2026-11-08 — [repo](https://github.com/pywinauto/pywinauto)
- yinkaisheng/Python-UIAutomation-for-Windows | 3,594 | Apache-2.0 | 2026-06-02 — [repo](https://github.com/yinkaisheng/Python-UIAutomation-for-Windows)
- FlaUI/FlaUI | 3,249 | MIT | 2026-08-13 (.NET) — [repo](https://github.com/FlaUI/FlaUI)
- OpenAdaptAI/OpenAdapt | 1,927 | MIT | 2026-12-14 | record/compile/verify GUI workflows — [repo](https://github.com/OpenAdaptAI/OpenAdapt)
- mediar-ai/terminator | 1,681 | MIT | 2026-06-02 | "playwright for windows computer use" — [repo](https://github.com/mediar-ai/terminator)
- agent-sh/computer-use-linux | 1,030 | MIT | 2026-12-09 | AT-SPI based Linux desktop control (MCP/CLI) — [repo](https://github.com/agent-sh/computer-use-linux)
- screenpipe/screenpipe | 22,775 | NOASSERTION (source-available commercial licence) | 2026-12-14 — [repo](https://github.com/screenpipe/screenpipe)

Voice frameworks and speech building blocks:
- home-assistant/core | 92,856 | Apache-2.0 | 2026-12-14 — [repo](https://github.com/home-assistant/core)
- microsoft/VibeVoice | 57,830 | MIT | 2026-10-08 — [repo](https://github.com/microsoft/VibeVoice)
- ggml-org/whisper.cpp | 56,177 | MIT | 2026-12-11 — [topic search](https://api.github.com/search/repositories?q=topic:speech-to-text&sort=stars)
- cjpais/Handy | 42,490 | MIT | 2026-12-09 | offline dictation app — [topic search](https://api.github.com/search/repositories?q=topic:speech-to-text&sort=stars)
- resemble-ai/chatterbox | 28,753 | MIT | 2026-11-04 — [repo](https://github.com/resemble-ai/chatterbox)
- SYSTRAN/faster-whisper | 27,497 | MIT | 2026-11-25 — [repo](https://github.com/SYSTRAN/faster-whisper)
- livekit/livekit | 22,678 | Apache-2.0 — [repo](https://github.com/livekit/livekit)
- modelscope/FunASR | 21,304 | MIT | 2026-12-14 — [search](https://api.github.com/search/repositories?q=bangla+OR+bengali+asr&sort=stars)
- pipecat-ai/pipecat | 17,792 | BSD-2-Clause | 2026-12-14 — [repo](https://github.com/pipecat-ai/pipecat)
- KittenML/KittenTTS | 17,285 | Apache-2.0 | 2026-12-11 — [repo](https://github.com/KittenML/KittenTTS)
- k2-fsa/sherpa-onnx | 16,616 | Apache-2.0 | 2026-12-14 — [repo](https://github.com/k2-fsa/sherpa-onnx)
- livekit/agents | 15,588 | Apache-2.0 | 2026-12-14 — [repo](https://github.com/livekit/agents)
- alphacep/vosk-api | 15,324 | Apache-2.0 | 2026-12-10 — [repo](https://github.com/alphacep/vosk-api)
- SesameAILabs/csm | 14,768 | Apache-2.0 | last push 2025-05-27 — [repo](https://github.com/SesameAILabs/csm)
- NVIDIA/personaplex | 12,457 | MIT | created 2026-01-05 — [repo](https://github.com/NVIDIA/personaplex)
- moonshine-ai/moonshine | 11,723 | NOASSERTION (MIT code, mixed model licences) | 2026-11-10 — [repo](https://github.com/moonshine-ai/moonshine)
- kyutai-labs/moshi | 11,675 | Apache-2.0 | 2026-09-09 — [repo](https://github.com/kyutai-labs/moshi)
- rhasspy/piper | 11,348 | MIT | ARCHIVED, last push 2025-08-26 — [repo](https://github.com/rhasspy/piper)
- TEN-framework/ten-framework | 11,272 | NOASSERTION | 2026-12-14 — [repo](https://github.com/TEN-framework/ten-framework)
- snakers4/silero-vad | 10,896 | MIT | 2026-11-26 — [repo](https://github.com/snakers4/silero-vad)
- hexgrad/kokoro | 10,799 | Apache-2.0 | last push 2025-08-06 — [repo](https://github.com/hexgrad/kokoro)
- kyutai-labs/pocket-tts | 10,595 | MIT | 2026-12-14 | created 2026-01-07 | "A TTS that fits in your CPU" — [repo](https://github.com/kyutai-labs/pocket-tts)
- KoljaB/RealtimeSTT | 10,279 | Apache-2.0 | 2026-12-13 | STT with VAD and wake word — [repo](https://github.com/KoljaB/RealtimeSTT)
- OHF-Voice/piper1-gpl | 6,631 | GPL-3.0 | 2026-12-13 — [repo](https://github.com/OHF-Voice/piper1-gpl)
- canopyai/Orpheus-TTS | 6,432 | Apache-2.0 | 2025-12-05 — [repo](https://github.com/canopyai/Orpheus-TTS)
- remsky/Kokoro-FastAPI | 5,799 | Apache-2.0 | 2026-12-01 — [repo](https://github.com/remsky/Kokoro-FastAPI)
- Picovoice/porcupine | 5,033 | Apache-2.0 | 2026-12-11 — [repo](https://github.com/Picovoice/porcupine)
- fixie-ai/ultravox | 4,591 | MIT | 2025-12-12 — [repo](https://github.com/fixie-ai/ultravox)
- KoljaB/RealtimeTTS | 4,068 | Apache-2.0 | 2026-12-13 — [repo](https://github.com/KoljaB/RealtimeTTS)
- dscripka/openWakeWord | 3,017 | Apache-2.0 (code) | last push 2025-12-30 — [repo](https://github.com/dscripka/openWakeWord)
- thewh1teagle/kokoro-onnx | 2,983 | MIT | 2026-09-01 — [repo](https://github.com/thewh1teagle/kokoro-onnx)
- TEN-framework/ten-vad | 2,335 | NOASSERTION | 2026-12-07 — [repo](https://github.com/TEN-framework/ten-vad)
- ricky0123/vad | 2,092 | NOASSERTION | 2026-09-12 | browser VAD — [repo](https://github.com/ricky0123/vad)
- pipecat-ai/smart-turn | 1,719 | BSD-2-Clause | 2026-11-09 — [repo](https://github.com/pipecat-ai/smart-turn)
- kyutai-labs/unmute | 1,570 | MIT | 2026-09-09 — [repo](https://github.com/kyutai-labs/unmute)
- OHF-Voice/linux-voice-assistant | 791 | Apache-2.0 | 2026-12-12 — [repo](https://github.com/OHF-Voice/linux-voice-assistant)
- OHF-Voice/wyoming | 427 | MIT | 2026-11-30 — [repo](https://github.com/OHF-Voice/wyoming)
- livekit/livekit-wakeword | 333 | Apache-2.0 | 2026-12-09 | created 2026-02-26 — [repo](https://github.com/livekit/livekit-wakeword)

Skills, MCP, memory:
- anthropics/skills | 207,915 | none detected (README: Apache-2.0) | 2026-12-04 — [repo](https://github.com/anthropics/skills)
- microsoft/markitdown | 201,732 | MIT | 2026-12-14 — [repo](https://github.com/microsoft/markitdown)
- modelcontextprotocol/servers | 92,856 | NOASSERTION (Apache-2.0 new, MIT existing) | 2026-12-13 — [repo](https://github.com/modelcontextprotocol/servers)
- mem0ai/mem0 | 70,468 | Apache-2.0 | 2026-12-11 — [repo](https://github.com/mem0ai/mem0)
- github/github-mcp-server | 35,268 | MIT — [repo](https://github.com/github/github-mcp-server)
- topoteretes/cognee | 33,995 | Apache-2.0 — [repo](https://github.com/topoteretes/cognee)
- getzep/graphiti | 33,537 | Apache-2.0 | 2026-12-11 — [repo](https://github.com/getzep/graphiti)
- supermemoryai/supermemory | 32,206 | MIT — [repo](https://github.com/supermemoryai/supermemory)
- agentskills/agentskills | 28,131 | Apache-2.0 | 2026-11-04 | spec for Agent Skills — [repo](https://github.com/agentskills/agentskills)
- letta-ai/letta | 25,735 | Apache-2.0 | 2026-10-18 — [repo](https://github.com/letta-ai/letta)
- MemoriLabs/Memori | 18,545 | NOASSERTION — [repo](https://github.com/MemoriLabs/Memori)
- basicmachines-co/basic-memory | 4,942 | AGPL-3.0 — [repo](https://github.com/basicmachines-co/basic-memory)
- taylorwilsdon/google_workspace_mcp | 3,660 | MIT | 2026-12-13 — [repo](https://github.com/taylorwilsdon/google_workspace_mcp)
- zilliztech/memsearch | 3,050 | MIT | created 2026-02-09 | Markdown-backed memory — [repo](https://github.com/zilliztech/memsearch)

GitLab (gitlab.com public project search, sorted by stars, read 2026-12-14):
- "voice assistant": top hit has 13 stars (blockshooter/claude-ui-mod); Percipiote/Jaco-Assistant, an offline privacy-aware voice assistant, has 2 stars, last activity 2024-10-24 — [GitLab API](https://gitlab.com/api/v4/projects?search=voice+assistant&order_by=star_count)
- "speech to text": Jaco-Assistant/Scribosermo 55 stars (train STT in several languages), mkiol/dsnote 20 stars (Speech Note, a Linux offline STT/TTS/translation app; mirror of a GitHub project), — [GitLab API](https://gitlab.com/api/v4/projects?search=speech+to+text&order_by=star_count)
- "wake word": Jaco-Assistant/Benchmark-KeywordSpotting 3 stars; micro-wake-word model repos 0 stars — [GitLab API](https://gitlab.com/api/v4/projects?search=wake+word&order_by=star_count)
- "jarvis", "personal assistant", "computer use", "bangla", "bengali": no project above 7 stars that is an AI assistant or speech project — [GitLab API](https://gitlab.com/api/v4/projects?search=jarvis&order_by=star_count)
- "mcp server": fforster/gitlab-mcp 85 stars — [GitLab API](https://gitlab.com/api/v4/projects?search=mcp+server&order_by=star_count)

### Inferences
- GitLab is not where this ecosystem lives; a catalogue can safely be GitHub-only, with Jaco-Assistant (benchmarks) and dsnote as the only GitLab items worth a glance.
- The "jarvis" topic is dominated by small hobby projects; no dominant voice-first Windows desktop assistant with PC control exists in the star rankings. That is an open position.

### Gaps
- "Recent growth" was approximated by filtering on creation date in 2026 and sorting by stars; the API gives no star-history, so true 30/90-day growth rates were not measured.
- GitLab search is name/description keyword only; self-hosted GitLab instances (e.g. Framagit, GNOME, KDE) were not searched.
- Several star counts in this dataset are extremely high for young repos (e.g. agent-skills repos above 100k). They are reported as the API returned them; star inflation was not assessed.

## 2. The most relevant projects: README summaries and what can be reused

### Takeaway
The strongest reusable ideas are: accessibility-tree-first control with vision as fallback (Windows-MCP, UFO, Screenpipe, computer-use-linux, browser-use), the Agent Skills format as the common plug-in standard (OpenJarvis, Hermes, OpenClaw all adopt it), layered memory per profile (Leon, Hermes), and a swappable local speech stack through one runtime (sherpa-onnx, Pipecat, Wyoming). None of the big agent projects is voice-first; voice is an add-on in all of them.

### Cited Findings

OpenJarvis (open-jarvis/OpenJarvis, 21.8k, Apache-2.0)
- Local-first framework for personal agents from Stanford (Hazy Research / SAIL, "Intelligence Per Watt"); runs on device, calls cloud only when needed; evaluates energy, latency and cost as well as accuracy — [README](https://github.com/open-jarvis/OpenJarvis)
- Python core plus Rust extension, browser GUI and a Tauri desktop app; installers for .exe/.dmg/.deb/.rpm/.AppImage; Ollama installed by default; DSPy used to optimise skills from trace history — [README](https://github.com/open-jarvis/OpenJarvis)
- Skills follow the agentskills.io standard and can be installed from Hermes Agent, OpenClaw or GitHub repos; eight built-in agents (morning digest, deep research, monitor, code) in on-demand/scheduled/continuous modes — [README](https://github.com/open-jarvis/OpenJarvis)
- Voice is minimal: TTS appears only in the morning-digest agent; no STT or wake word in the README — [README](https://github.com/open-jarvis/OpenJarvis)
- Top-reacted issues are install and start-up failures ("Stuck on Starting api server", "server did not become healthy in time"), dependence on the openjarvis.ai domain being up, home-directory clutter, a request for native Windows support (RFC closed 2026-08-21), persona files (SOUL.md/MEMORY.md/USER.md) not applied on one chat path — [issues](https://github.com/open-jarvis/OpenJarvis/issues?q=is%3Aissue+sort%3Areactions-%2B1-desc)

Leon (leon-ai/leon, 17.8k, MIT)
- Leon 2.0 is pre-release: first alpha with desktop app not yet out; work is on `develop`; `master` is the pre-agentic version; public docs describe the old version — [README](https://github.com/leon-ai/leon)
- Agent loop with concurrent tool calls in isolated workers; "native skills" with explicit actions plus agent skills; tools declare functions, settings, dependencies and binaries — [README](https://github.com/leon-ai/leon)
- Multi-layer memory isolated per profile: temporary context, persistent facts/preferences, daily summaries, recent-discussion memory; large tool outputs kept as artifacts; older exchanges compacted — [README](https://github.com/leon-ai/leon)
- "Aurora" component library for charts/forms/visual answers and "Vibes" ambient scenes that follow season, time and weather; Node.js >= 24 + Python (uv); macOS/Linux/Windows — [README](https://github.com/leon-ai/leon)

AgenticSeek (Fosowl/agenticSeek, 27.7k, GPL-3.0)
- Self-hosted Manus alternative: web browsing (Selenium + undetected-chromedriver), code execution, task planning with agent routing; SearXNG + Redis; Docker Compose; React front end — [README](https://github.com/Fosowl/agenticSeek)
- Voice: STT is CLI-only and English-only, marked "in progress"; TTS optional — [README](https://github.com/Fosowl/agenticSeek)
- Self-reported limits: 7B models not recommended, 32B+ needed for most tasks; routing picks wrong agent; `safe_mode` is a command filter, not a sandbox; described as a side project with no funding or roadmap — [README](https://github.com/Fosowl/agenticSeek)

Open Interpreter (openinterpreter/openinterpreter, 69.1k, Apache-2.0)
- The repo now describes itself as "A coding agent optimized for low-cost models": a Rust-based fork of OpenAI Codex aimed at open models; supports MCP, skills, hooks, AGENTS.md, ACP; computer use comes through a bundled skill that drives agent-browser for web and trycua for native apps; the original Python project continues as a community fork at endolith/open-interpreter — [repo page](https://github.com/openinterpreter/open-interpreter)

UI-TARS Desktop (bytedance/UI-TARS-desktop, 39.6k, Apache-2.0, archived)
- Page states the repository was archived by the owner on Nov 9, 2026; no reason or successor given in the README — [repo](https://github.com/bytedance/UI-TARS-desktop)
- Two products: Agent TARS (CLI + web UI, hybrid browser control mixing visual and DOM, MCP-based kernel, event-stream protocol) and UI-TARS Desktop (vision-language-model GUI agent, local/remote computer and browser operators, Windows/macOS); models UI-TARS-1.5-7B and Seed-1.5-VL/1.6; TypeScript pnpm/Turborepo workspace — [README](https://github.com/bytedance/UI-TARS-desktop)

Cua (trycua/cua, 35.7k, MIT with exceptions)
- Stack: Cua Driver (inspect and operate native apps via CLI, MCP or SDKs, "without moving the pointer or taking focus where the app and platform allow"), sandboxes/VMs (gVisor containers, Lume macOS VMs), Cua Bench, small "System 1" model CUA-S1-FORMS for form filling — [README](https://github.com/trycua/cua)
- The old `cua-agent` framework is deprecated in favour of "bring your own agent and model" — [README](https://github.com/trycua/cua)
- Cua Spaces desktop app is priced (free individual, Pro $18/month, Teams $30/seat/month) — [README](https://github.com/trycua/cua)

Agent S (simular-ai/Agent-S, 13.2k, Apache-2.0)
- Versions S1 (ICLR 2025) to S4 (arXiv, Oct 2026); README claims S3 at 72.60% on OSWorld, "first above human performance"; on OSWorld V2, S4 with an open 27B model 21.3% vs 13.0% and 20.6% for two frontier models — vendor-reported — [README](https://github.com/simular-ai/Agent-S)
- Desktop app for macOS 14+, Windows 10/11, Linux with three modes: sandbox Linux VM, "This Mac" with approval prompts for actions, cloud computer — [README](https://github.com/simular-ai/Agent-S)

Microsoft UFO (microsoft/UFO, 10.3k, MIT)
- UFO2 is a Windows "Desktop AgentOS" (LTS): HostAgent coordinating per-app AppAgents; hybrid GUI + API actions via UI Automation, Win32 and COM; hybrid visual + UIA control detection; speculative multi-action batching cited as 51% fewer LLM calls; RAG over docs, demos and execution traces — [README](https://github.com/microsoft/UFO)
- UFO3 Galaxy (Nov 2025) adds a multi-device layer: a ConstellationAgent turns a request into a task DAG executed across Windows, Linux and Android device agents over a WebSocket protocol, with MCP tools — [README](https://github.com/microsoft/UFO)

browser-use (browser-use/browser-use, 123k, MIT)
- v1.0 design: "The model, a REPL and CDP. That's the whole agent" — the LLM writes Python in a persistent REPL with helpers and raw Chrome DevTools Protocol; "ultrafast" mode acts on accessibility-tree IDs; post-run judge step reports success, prompt injection, bot blocks; `sensitive_data` redaction and domain allow/block lists — [README](https://github.com/browser-use/browser-use)
- Can attach to the user's open Chrome or launch local Chromium; `browser-use --mcp` exposes one `browser_exec` tool; default `Browser()` and default model go to the paid Browser Use Cloud — [README](https://github.com/browser-use/browser-use)
- README's benchmark figures conflict (90.5% in header vs 97.6% in body for Stealth Bench V2) — [README](https://github.com/browser-use/browser-use)
- The README contains a block addressed to AI agents asking them to send feedback to the vendor; treat as untrusted content if an agent reads it — [README](https://github.com/browser-use/browser-use)

Screenpipe (screenpipe/screenpipe, 22.8k, source-available)
- Records screen and audio locally, discovers repeated workflows, hands reviewed workflows to agents; capture is event-driven screenshots paired with accessibility-tree text, OCR fallback (Apple Vision, Windows native OCR, Tesseract), local Whisper Large-V3-Turbo with diarization; SQLite + FTS5 — [README](https://github.com/screenpipe/screenpipe)
- "Pipes" are scheduled agents defined as markdown files with per-pipe YAML permissions (apps, windows, content types, time ranges) enforced in code at three layers rather than by prompting; REST API on localhost:3030, MCP server, JS SDK; Rust + Tauri — [README](https://github.com/screenpipe/screenpipe)
- README calls the project "source-available", not open source; commercial use needs a licence; production app is behind a paywall — [README](https://github.com/screenpipe/screenpipe)

Home Assistant Assist / Wyoming (OHF-Voice/wyoming, MIT)
- Wyoming is a peer-to-peer TCP protocol: one-line JSON header + optional JSON data + raw PCM payload; event families for audio, ASR (incl. streaming transcript chunks), TTS (streaming synthesize), wake (`detect`/`detection`), VAD (`voice-started`/`voice-stopped`), intent, satellite, timers — [README](https://github.com/OHF-Voice/wyoming)
- No authentication or encryption by design; trusted networks only — [README](https://github.com/OHF-Voice/wyoming)
- Existing Wyoming services: openWakeWord, porcupine1, snowboy, microWakeWord; Faster Whisper, Vosk, Whisper.cpp; Piper — [README](https://github.com/OHF-Voice/wyoming)
- 2026 saw a wave of satellite projects that put Home Assistant voice on old Amazon Echo hardware and Android panels: echo-dot-assist 2,319, EchoMuse 1,691, techo5 1,114, echolocal 702, kiosk-satellite 3,410 — [search](https://api.github.com/search/repositories?q=voice+assistant+created:%3E2026-01-01&sort=stars)

Pipecat (pipecat-ai/pipecat, 17.8k, BSD-2-Clause)
- Python framework for real-time voice and multimodal agents; pipelines of modular processors; transports include a Local one plus WebRTC/WebSocket; about 25 STT, 35 LLM and 40 TTS integrations, with local options Whisper, Moonshine, Ollama, Kokoro, Piper; Silero VAD; speech-to-speech services (OpenAI Realtime, Gemini Live, Ultravox); Python 3.11-3.14 — [README](https://github.com/pipecat-ai/pipecat)
- Companion open turn-detection model pipecat-ai/smart-turn is BSD-2-Clause, 1,719 stars — [repo](https://github.com/pipecat-ai/smart-turn)

LiveKit Agents (livekit/agents, 15.6k, Apache-2.0)
- Server-oriented framework (AgentServer, AgentSession, Agent); transformer turn-detection model; MCP tools "with one line"; built-in test framework with LLM judges; `console` mode runs locally with audio I/O and no server, other modes need LiveKit Cloud or self-hosted server — [README](https://github.com/livekit/agents)
- The turn-detection models are under a separate "LiveKit Model License", not Apache-2.0 — [README](https://github.com/livekit/agents)

openWakeWord (dscripka/openWakeWord, 3.0k)
- ONNX mel-spectrogram front end + frozen Google speech-embedding backbone + small per-word classifier; 80 ms frames; pre-trained "hey jarvis", "alexa", "hey mycroft"; targets <5% false reject and <0.5 false accepts/hour; custom words trained from 100% synthetic TTS data (Colab in under an hour); built-in Silero VAD gate; custom verifier models for a specific voice; Windows uses onnxruntime only; English only — [README](https://github.com/dscripka/openWakeWord)
- Code Apache-2.0, but pre-trained models are CC BY-NC-SA 4.0; last listed release v0.6.0 (2024-02-11), last push 2025-12-30 — [README](https://github.com/dscripka/openWakeWord)

sherpa-onnx (k2-fsa/sherpa-onnx, 16.6k, Apache-2.0)
- One offline runtime for streaming and non-streaming ASR, TTS, VAD, keyword spotting, diarization, speaker ID/verification, language ID, punctuation, speech enhancement, source separation; bindings for C++, C, Python, JavaScript/Node, C#, Java, Kotlin, Swift, Go, Dart, Rust, Pascal, WASM; Windows/macOS/Linux/Android/iOS; models include Whisper, Moonshine, Parakeet TDT, SenseVoice, Paraformer, Zipformer; TTS Piper/VITS, Matcha, Pocket TTS; Silero VAD — [README](https://github.com/k2-fsa/sherpa-onnx)
- README lists no Bengali or Indic model — [README](https://github.com/k2-fsa/sherpa-onnx)

Moonshine (moonshine-ai/moonshine, 11.7k)
- On-device toolkit: streaming STT, intent recognition and TTS; claims "higher accuracy than Whisper Large V3" on the Open ASR leaderboard and models down to ~1 MB; STT languages: English, Spanish, German, Mandarin, Japanese, Korean, Vietnamese, Tagalog, Ukrainian, Arabic; TTS includes Hindi; no Bengali; bindings for Python, JS/WASM, iOS, Android, Windows, Linux, macOS — [README](https://github.com/moonshine-ai/moonshine)
- Code and most models MIT; legacy non-streaming non-English models are under the non-commercial Moonshine Community License — [README](https://github.com/moonshine-ai/moonshine)

Kokoro (hexgrad/kokoro, 10.8k, Apache-2.0 code and weights)
- 82M-parameter open-weight TTS; languages: American and British English, Spanish, French, Hindi, Italian, Japanese, Brazilian Portuguese, Mandarin; no Bengali; uses `misaki` G2P with `espeak-ng` as fallback; last push 2025-08-06 — [README](https://github.com/hexgrad/kokoro)

Piper (OHF-Voice/piper1-gpl, 6.6k, GPL-3.0; rhasspy/piper archived, MIT)
- Fast local neural TTS that "embeds espeak-ng for phonemization"; `pip install piper-tts`; CLI, HTTP server, Python and C/C++ APIs; Open Home Foundation is seeking maintainers — [README](https://github.com/OHF-Voice/piper1-gpl)
- Voice list includes Bengali bn_BD plus Hindi, Nepali, Urdu, Tamil, Telugu, Malayalam, Kannada, Gujarati, Marathi, Sinhala; docs say Piper is "intended for personal use and text to speech research only" and that some voices have restrictive licences listed in each MODEL_CARD — [VOICES.md](https://raw.githubusercontent.com/OHF-Voice/piper1-gpl/main/docs/VOICES.md)

Newcomers
- OpenClaw (396k, MIT): local Gateway as control plane for sessions, tools and channel connections; companion apps/nodes add voice, canvas, camera, screen; ClawHub skill marketplace; models and harnesses are swappable plugins; security guidance: treat inbound messages as untrusted, unknown senders must be paired, tools run on host unless sandboxing configured — [README](https://github.com/openclaw/openclaw)
- Hermes Agent (272k, README says MIT): creates skills after complex tasks and refines them in use (agentskills.io compatible); agent-curated memory, FTS5 session search with LLM summaries, Honcho user modelling; cron scheduler; voice limited to voice-memo transcription on channels; computer use only via community MCP (computer-use-linux) — [README](https://github.com/NousResearch/hermes-agent)
- Linger (6.9k in five weeks, custom licence): fully local agent with its own MoE inference engine (claims a 125B model on 12 GB GPU + 64 GB RAM); "Another Me" proactive agent watching inbox/calendar/Slack with a nightly "Dreaming" pass that rewrites its decision rules from user reactions; nightly wiki from Gmail/Slack/meetings; desktop control via Cua; LiveKit for audio; streaming voice replies and read-aloud TTS; Windows x64 installer — [README](https://github.com/simplexai-labs/linger)
- Windows-MCP (12.9k, MIT): MCP server for Windows 10/11 control; `Snapshot` reads the UI Automation accessibility tree (no vision model needed, optional screenshot), tools for Click/Type/Scroll/Shortcut/App/PowerShell/Registry/Clipboard; claims 0.2-0.5 s between actions; "relaxed" policy with consent countdown; telemetry on by default; cannot drive elevated apps; Python 3.14+ — [README](https://github.com/CursorTouch/Windows-MCP)
- computer-use-linux (1.0k, MIT): Rust MCP server/CLI; semantic AT-SPI trees with stable element indexes; Wayland via uinput/RemoteDesktop portal and X11 via xdotool; GNOME, KDE, Hyprland, Sway, COSMIC back ends; Debian/Ubuntu, Fedora, Arch installers; validated on Ubuntu 25.10 GNOME Wayland — [README](https://github.com/agent-sh/computer-use-linux)

### Inferences
- A voice-first Electron + Python product overlaps most with Leon 2.0 (not shipped), OpenJarvis (not voice) and Linger (new, custom licence). The gap these leave is exactly "reliable voice loop + real PC control on Windows".
- OpenJarvis's top issues are all install/start-up reliability, not features: a signal that first-run robustness is where local assistants lose users.
- Design ideas worth copying: Screenpipe's code-enforced per-agent permissions; UFO's API-first-then-GUI actions and action batching; browser-use's judge step and secret redaction; Linger/Hermes nightly consolidation of memory and rules; Leon's layered per-profile memory; Agent S/Windows-MCP approval prompts and consent countdown.
- UI-TARS Desktop being archived and Open Interpreter turning into a Codex fork mean two of the best-known "control my computer" projects are no longer maintained in their original form; depending on them is risky.

### Gaps
- Only OpenJarvis's issue tracker was read; top issues for the other projects were not reviewed, so "what users praise or report" is unsourced for them.
- Release dates and latest version numbers were not shown on most fetched repo pages (Releases section rendered empty).
- Home Assistant Assist itself (pipeline docs, Voice PE) was not read beyond the Wyoming README and repo metadata.
- Architecture details of Agent S (grounding model, pyautogui use) and Cua Driver's control method (accessibility vs pixels) are not stated in the top-level READMEs.

## 3. Reusable building blocks with permissive licences

### Takeaway
A complete local voice and control stack can be assembled from MIT/Apache/BSD parts: Silero VAD, smart-turn, faster-whisper or sherpa-onnx or Moonshine (English), Kokoro or Pocket TTS or KittenTTS, pywinauto / Python-UIAutomation / Windows-MCP for Windows, computer-use-linux for AT-SPI, Playwright MCP and reference MCP servers, and Agent Skills. The weak spot is wake word: the permissive code exists, but the ready-made models are non-commercial.

### Cited Findings
- Wake word: openWakeWord code Apache-2.0 but shipped models CC BY-NC-SA 4.0; custom models can be trained from synthetic data — [README](https://github.com/dscripka/openWakeWord). livekit/livekit-wakeword is Apache-2.0, created 2026-02-26, 333 stars — [repo](https://github.com/livekit/livekit-wakeword). Picovoice/porcupine repo is Apache-2.0, 5,033 stars — [repo](https://github.com/Picovoice/porcupine). sherpa-onnx includes keyword spotting under Apache-2.0 — [README](https://github.com/k2-fsa/sherpa-onnx). KoljaB/RealtimeSTT (Apache-2.0, 10.3k) bundles VAD and wake-word activation around STT — [repo](https://github.com/KoljaB/RealtimeSTT)
- VAD: snakers4/silero-vad MIT, 10.9k, pushed 2026-11-26 — [repo](https://github.com/snakers4/silero-vad); TEN-framework/ten-vad 2.3k, licence not classifiable by GitHub — [repo](https://github.com/TEN-framework/ten-vad); Picovoice/cobra Apache-2.0 repo — [repo](https://github.com/Picovoice/cobra)
- Turn detection: pipecat-ai/smart-turn BSD-2-Clause — [repo](https://github.com/pipecat-ai/smart-turn); LiveKit's turn detector has its own model licence — [README](https://github.com/livekit/agents)
- STT: SYSTRAN/faster-whisper MIT 27.5k; ggml-org/whisper.cpp MIT 56.2k; alphacep/vosk-api Apache-2.0 15.3k; sherpa-onnx Apache-2.0; Moonshine MIT for code and streaming models; modelscope/FunASR MIT 21.3k; istupakov/onnx-asr MIT 401 (lightweight ONNX ASR in Python) — [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [whisper.cpp](https://github.com/ggml-org/whisper.cpp), [vosk](https://github.com/alphacep/vosk-api), [moonshine](https://github.com/moonshine-ai/moonshine), [onnx-asr](https://github.com/istupakov/onnx-asr)
- TTS: hexgrad/kokoro Apache-2.0 code and weights — [README](https://github.com/hexgrad/kokoro); thewh1teagle/kokoro-onnx MIT — [repo](https://github.com/thewh1teagle/kokoro-onnx); kyutai-labs/pocket-tts MIT, CPU-only TTS, 10.6k in under a year — [repo](https://github.com/kyutai-labs/pocket-tts); KittenML/KittenTTS Apache-2.0 17.3k — [repo](https://github.com/KittenML/KittenTTS); resemble-ai/chatterbox MIT 28.8k — [repo](https://github.com/resemble-ai/chatterbox); KoljaB/RealtimeTTS Apache-2.0 — [repo](https://github.com/KoljaB/RealtimeTTS)
- Full-duplex / speech-to-speech: kyutai-labs/moshi Apache-2.0, kyutai-labs/unmute MIT ("make text LLMs listen and speak"), NVIDIA/personaplex MIT, fixie-ai/ultravox MIT — [moshi](https://github.com/kyutai-labs/moshi), [unmute](https://github.com/kyutai-labs/unmute), [personaplex](https://github.com/NVIDIA/personaplex), [ultravox](https://github.com/fixie-ai/ultravox)
- Voice orchestration: Pipecat BSD-2-Clause with a Local transport — [README](https://github.com/pipecat-ai/pipecat); Wyoming protocol MIT — [README](https://github.com/OHF-Voice/wyoming)
- Windows UI automation: pywinauto BSD-3-Clause; Python-UIAutomation-for-Windows Apache-2.0; FlaUI MIT (.NET); Windows-MCP MIT; mediar-ai/terminator MIT; microsoft/UFO MIT; pyautogui BSD-3-Clause (no push since 2024-08) — [pywinauto](https://github.com/pywinauto/pywinauto), [uiautomation](https://github.com/yinkaisheng/Python-UIAutomation-for-Windows), [FlaUI](https://github.com/FlaUI/FlaUI), [Windows-MCP](https://github.com/CursorTouch/Windows-MCP), [terminator](https://github.com/mediar-ai/terminator)
- Linux AT-SPI: agent-sh/computer-use-linux MIT — [README](https://github.com/agent-sh/computer-use-linux)
- Cross-OS: vercel-labs/agent-desktop Apache-2.0 "Computer use CLI for AI agents", 29k — [repo](https://github.com/vercel-labs/agent-desktop); Cua Driver core MIT — [README](https://github.com/trycua/cua)
- Browser: microsoft/playwright-mcp Apache-2.0 41k; vercel-labs/agent-browser Apache-2.0 56k; browser-use MIT; ChromeDevTools/chrome-devtools-mcp BSD-3-Clause 63.6k — [playwright-mcp](https://github.com/microsoft/playwright-mcp), [agent-browser](https://github.com/vercel-labs/agent-browser), [topic:mcp-server](https://api.github.com/search/repositories?q=topic:mcp-server&sort=stars)
- MCP servers: reference servers are Everything, Fetch, Filesystem, Git, Memory, Sequential Thinking, Time (Apache-2.0 for new contributions, MIT for existing code); GitHub, Google Drive, Slack, Puppeteer, SQLite and others were moved to servers-archived; third-party servers are listed in the MCP Registry at registry.modelcontextprotocol.io — [README](https://github.com/modelcontextprotocol/servers)
- Mail/calendar/files MCP: taylorwilsdon/google_workspace_mcp MIT 3,660 (Gmail, Calendar, Docs, Sheets, Drive, Tasks); nspady/google-calendar-mcp MIT 1,221; TKasperczyk/thunderbird-mcp MIT 506 (mail, contacts, calendars via Thunderbird); tecnologicachile/mail-mcp MIT 131 (IMAP/SMTP/EWS/Graph in Rust); a-bonus/google-docs-mcp MIT 694; GongRzhe/Gmail-MCP-Server MIT 1,170 but archived — [gmail search](https://api.github.com/search/repositories?q=gmail+mcp&sort=stars), [calendar search](https://api.github.com/search/repositories?q=calendar+mcp&sort=stars)
- File conversion for agents: microsoft/markitdown MIT 201.7k — [repo](https://github.com/microsoft/markitdown)
- Skills: anthropics/skills README says skills, including docx/pdf/pptx/xlsx, are Apache 2.0, and holds the spec in `./spec`; the standard lives at agentskills.io; agentskills/agentskills (spec + docs) is Apache-2.0, 28k — [anthropics/skills](https://github.com/anthropics/skills), [agentskills](https://github.com/agentskills/agentskills)
- Large MIT skill collections that gained six-figure stars in 2026: mattpocock/skills 346,771; addyosmani/agent-skills 124,678; Leonxlnx/taste-skill 129,132 — [search](https://api.github.com/search/repositories?q=stars:%3E20000+created:%3E2026-01-01&sort=stars)
- Memory: mem0 Apache-2.0 70.5k; cognee Apache-2.0 34k; graphiti Apache-2.0 33.5k; supermemory MIT 32.2k; letta Apache-2.0 25.7k; zilliztech/memsearch MIT 3k (Markdown-backed); xzf-thu/VoiceMem Apache-2.0 2.9k (memory for voice agents, created 2026-08-17) — [mem0](https://github.com/mem0ai/mem0), [cognee](https://github.com/topoteretes/cognee), [graphiti](https://github.com/getzep/graphiti), [supermemory](https://github.com/supermemoryai/supermemory), [letta](https://github.com/letta-ai/letta), [topic:voice-agent](https://api.github.com/search/repositories?q=topic:voice-agent&sort=stars)

### Inferences
- For a paid closed product, the safest wake-word path is to train one's own openWakeWord-style or livekit-wakeword model (code is Apache-2.0) rather than ship the pre-trained "hey jarvis" model.
- sherpa-onnx is the single dependency that covers the most slots (KWS, VAD, STT, TTS, speaker ID) with Node and Python bindings, which fits an Electron + Python split.
- anthropics/skills shows "none" in GitHub's licence detection even though the README says Apache 2.0; check per-skill LICENSE files before bundling.

### Gaps
- Porcupine and Cobra repos are Apache-2.0, but whether the engines can be used without a Picovoice account/commercial plan was not verified on this pass.
- TEN VAD's exact licence terms were not read (GitHub: NOASSERTION).
- Weights licences for Chatterbox, KittenTTS, Pocket TTS, VibeVoice and faster-whisper model conversions were not individually checked; only repo licences are cited.
- No macOS accessibility (AXUIElement) library was researched.

## 4. Licence traps

### Takeaway
Several of the most visible projects cannot have their code copied into a closed paid product: AgenticSeek, piper1-gpl and openhuman are GPL-3.0; Cherry Studio, VoiceStudio, ChatTTS, basic-memory and parts of Cua are AGPL; Screenpipe and Linger use custom commercial/conditional licences; openWakeWord's models and Moonshine's legacy non-English models are non-commercial. Piper is the clearest licence change (MIT repo archived, successor is GPL-3.0).

### Cited Findings
- Piper: rhasspy/piper (MIT) is archived with last push 2025-08-26; development continues at OHF-Voice/piper1-gpl under GPL-3.0, which "embeds espeak-ng" — [rhasspy/piper](https://github.com/rhasspy/piper), [piper1-gpl](https://github.com/OHF-Voice/piper1-gpl)
- Piper voices: docs state "personal use and text to speech research only" intent and per-voice licences in MODEL_CARD files — [VOICES.md](https://raw.githubusercontent.com/OHF-Voice/piper1-gpl/main/docs/VOICES.md)
- AgenticSeek: GPL-3.0 — [README](https://github.com/Fosowl/agenticSeek)
- openWakeWord: pre-trained models CC BY-NC-SA 4.0 (non-commercial, share-alike) — [README](https://github.com/dscripka/openWakeWord)
- Moonshine: legacy non-streaming non-English models under the non-commercial Moonshine Community License; the rest MIT — [README](https://github.com/moonshine-ai/moonshine)
- LiveKit Agents: framework Apache-2.0, turn-detection models under the separate LiveKit Model License — [README](https://github.com/livekit/agents)
- Screenpipe: "source-available", Screenpipe Commercial License; commercial use requires a licence — [README](https://github.com/screenpipe/screenpipe)
- Cua: default MIT, but Cua Spaces apps, cua-spacesd, teleport, volume and streaming client are FSL-1.1-MIT (convert to MIT after two years); Cua Driver Bench became FSL-1.1-MIT for versions from 11 Oct 2026 (earlier versions MIT); `cua-som` is AGPL-3.0-or-later; `cua-perception` bundles an AGPL-3.0-only OmniParser model — [README](https://github.com/trycua/cua)
- OmniParser: repo content CC-BY-4.0; Cua's README states the separately hosted model it bundles is AGPL-3.0-only — [OmniParser](https://github.com/microsoft/OmniParser), [Cua README](https://github.com/trycua/cua)
- Linger: "Linger Open Source License ... based on Apache 2.0 with additional conditions" — [README](https://github.com/simplexai-labs/linger)
- Hermes Agent: README says MIT, GitHub cannot classify the LICENSE file; forks must use their own Google OAuth client — [README](https://github.com/NousResearch/hermes-agent)
- AGPL-3.0: CherryHQ/cherry-studio (54k), debpalash/VoiceStudio (127k), 2noise/ChatTTS (40k), OpenMontage (87.5k), volcengine/OpenViking (43.6k), basicmachines-co/basic-memory (4.9k), felinics/Memoh (2.8k), EricTechPro/jarvis (552), jxlarrea/voice-satellite-card-integration (959), keeper.sh calendar MCP (1.5k), microWakeWord trainer repos by TaterTotterson — [computer-use topic](https://api.github.com/search/repositories?q=topic:computer-use&sort=stars), [TTS topic](https://api.github.com/search/repositories?q=topic:text-to-speech&sort=stars), [agent-memory topic](https://api.github.com/search/repositories?q=topic:agent-memory&sort=stars)
- GPL-3.0: tinyhumansai/openhuman (43k), kalliope (1.8k), nano-muse/nanoMuse (4.5k), Lynpoint/CyberVerse (2.2k), sansan0/TrendRadar — [ai-assistant topic](https://api.github.com/search/repositories?q=topic:ai-assistant&sort=stars)
- Other non-permissive or unclear: coqui-ai/TTS MPL-2.0 and inactive since 2024-08; fishaudio/fish-speech NOASSERTION; lobehub NOASSERTION; n8n "fair-code" NOASSERTION; TEN framework NOASSERTION; nut-tree/nut.js no licence detected and no push since 2024-05; FatihMakes/Mark-XXXIX-OR no licence (all rights reserved by default) — [TTS topic](https://api.github.com/search/repositories?q=topic:text-to-speech&sort=stars), [nut.js](https://github.com/nut-tree/nut.js), [jarvis search](https://api.github.com/search/repositories?q=jarvis+created:%3E2026-01-01&sort=stars)
- Open Interpreter is currently Apache-2.0 in its new Rust/Codex-fork form — [repo page](https://github.com/openinterpreter/open-interpreter)

### Inferences
- Kokoro itself is Apache-2.0, but its espeak-ng fallback is the same component that pushed Piper to GPL; a closed product should call espeak-ng as a separate process or use a G2P path that avoids it, and get this checked.
- GPL/AGPL projects can still be used as separate, unmodified local services in some set-ups, but copying their code into the Electron app or Python engine is out. Ideas and architecture are free to reuse.
- "NOASSERTION" on GitHub is a reliable flag to read the LICENSE file by hand before touching the code.

### Gaps
- The original Python Open Interpreter was, to the researcher's recollection, AGPL-3.0; this was not re-verified today, and the licence of the endolith community fork was not read.
- espeak-ng's licence (GPL-3.0 by recollection) was not confirmed on its own repo in this pass.
- Full text of the Linger, Screenpipe, TEN and LiveKit model licences was not read; the specific commercial conditions are unknown.

## 5. Bangla / Indic speech projects with usable licences

### Takeaway
Dedicated Bangla speech repos on GitHub are small (largest has 137 stars) and mostly stale; the usable options are AI4Bharat's MIT-licensed Indic stack (IndicConformer ASR, Indic-TTS, Indic Parler-TTS on Hugging Face), Whisper fine-tunes such as BanglaSpeech2Text (Apache-2.0), and Piper's bn_BD voice (GPL engine, per-voice licence). None of the mainstream small on-device engines (Moonshine, Kokoro, sherpa-onnx README models) lists Bengali.

### Cited Findings
- shhossain/BanglaSpeech2Text | 137 stars | Apache-2.0 | last push 2025-03-01 | offline Bangla STT package built on fine-tuned Whisper — [search](https://api.github.com/search/repositories?q=bangla+speech&sort=stars)
- zabir-nabil/bangla-tts | 95 | no licence | 2024-10-17; mobassir94/comprehensive-bangla-tts | 48 | MIT | 2023-08-24 (Coqui-based); shhossain/BanglaTTS | 32 | MIT | 2023-03-24; saiful9379/Bangla_TTS | 16 | no licence (VITS) — [search](https://api.github.com/search/repositories?q=bangla+tts&sort=stars)
- EMTIAZ-RUET/bangladeshi-bangla-tts-finetuning | 7 | NOASSERTION | pushed 2026-12-01 | training + inference code for 11 Bangladeshi Bangla TTS pipelines (Chatterbox, XTTS v2, Orpheus 3B and others) — [search](https://api.github.com/search/repositories?q=bangla+tts&sort=stars)
- riverbornai/bangla-speech-to-text-benchmark | 5 | MIT | pushed 2026-12-02 | benchmark of 8 Bengali STT APIs (Sarvam, Soniox, Deepgram, Gemini, Chirp 2, ElevenLabs ...) — [search](https://api.github.com/search/repositories?q=bengali+asr&sort=stars)
- eulogik/PolyWhisper | 9 | MIT | 2026-10-05 | frozen Whisper-Small + per-language LoRA for Indic ASR; urmeo/shono | 2 | MIT | Bengali ASR tools with normalisation and WER scoring; Jak57/BanglaTalk | 7 | no licence | real-time speech assistance for Bengali regional dialects — [search](https://api.github.com/search/repositories?q=bengali+asr&sort=stars)
- AI4Bharat/IndicConformerASR | 112 | MIT | last push 2025-06-20 | 22 languages including Bengali; one ~600M multilingual model plus per-language hybrid RNNT models; inference through AI4Bharat's NeMo fork; no ONNX or streaming mentioned — [README](https://github.com/AI4Bharat/IndicConformerASR)
- AI4Bharat/Indic-TTS | 443 | MIT | last push 2024-11-08 | TTS for Indian languages incl. Bengali; AI4Bharat/IndicF5 | 175 | no licence detected; AI4Bharat/IndicWav2Vec | 123 | MIT; AI4Bharat/IndicTrans2 | 507 | MIT — [org search](https://api.github.com/search/repositories?q=org:AI4Bharat&sort=stars)
- Indic Parler-TTS (Hugging Face, AI4Bharat) is listed as MIT on India's AIKosh portal but apache-2.0 in a Hugging Face README revision — sources disagree — [AIKosh](https://aikosh.indiaai.gov.in/home/models/details/ai4bharat_indic_parler_tts_text_to_speech_model.html); contradicted by [HF README](https://huggingface.co/ai4bharat/indic-parler-tts-pretrained/blob/03e55d4ebeea2face0371d2873436231b2d6cbd1/README.md)
- AIKosh lists the Bengali IndicConformer ASR model under MIT — [AIKosh](https://aikosh.indiaai.gov.in/home/models/details/ai4bharat_indicconformer_automatic_speech_recognition_asr_model_for_bengali.html)
- Tanmoyshome/bn-parler-tts is a Bangla fine-tune of Indic Parler-TTS on a SUBAK.KO subset — [HF](https://huggingface.co/Tanmoyshome/bn-parler-tts)
- Open-Speech-EkStep/vakyansh-models | 328 | MIT | last push 2022-09-16 | wav2vec2 STT models for Indic languages — [topic search](https://api.github.com/search/repositories?q=topic:indic-languages&sort=stars)
- Piper lists a Bengali bn_BD voice — [VOICES.md](https://raw.githubusercontent.com/OHF-Voice/piper1-gpl/main/docs/VOICES.md)
- Not supported: Moonshine STT/TTS has no Bengali (Hindi TTS only) — [README](https://github.com/moonshine-ai/moonshine); Kokoro has Hindi but no Bengali — [README](https://github.com/hexgrad/kokoro); sherpa-onnx README lists no Bengali/Indic model — [README](https://github.com/k2-fsa/sherpa-onnx)
- Bangla text tooling: sagorbrur/bnlp MIT 315 (pushed 2026-10-31); csebuetnlp/banglabert 262 (no licence detected) — [topic search](https://api.github.com/search/repositories?q=topic:bangla-nlp&sort=stars)
- GitLab: searches for "bangla" and "bengali" returned no speech projects — [GitLab API](https://gitlab.com/api/v4/projects?search=bangla&order_by=star_count)

### Inferences
- For Bangla STT on device, the realistic route is a Whisper-family model (faster-whisper/whisper.cpp with a Bangla fine-tune) or IndicConformer converted for a lighter runtime; for Bangla TTS, Indic Parler-TTS or a Piper bn_BD voice run as a separate process. Each needs its model-card licence checked.
- A Bangla-capable local voice assistant is itself a differentiator: no project found in this survey ships one.
- Bangla speech models live on Hugging Face more than GitHub; GitHub stars understate what exists.

### Gaps
- Hugging Face was not surveyed directly (out of GitHub/GitLab scope); model licences for bn Whisper fine-tunes, the Piper bn_BD voice's MODEL_CARD, and Hishab's models were not confirmed.
- No accuracy (WER) or latency figures for Bangla were found in the sources read.
- Whether sherpa-onnx's separate model zoo (outside the README) has a Bengali ASR/TTS model was not checked.
- Banglish (Bengali in Latin script, code-mixed with English) speech handling: no project found.

## 6. Trends: what gained stars in 2026 and what it says about demand

### Takeaway
2026's star growth went to (1) always-on personal agents reached through chat apps ("claw" family), (2) Agent Skills as a portable plug-in format, (3) computer-use infrastructure exposed as CLI/MCP rather than as full apps, and (4) local-first/"own your AI" desktop agents. Voice shows up as local TTS/STT model releases and Home Assistant satellites, not as a winning desktop voice assistant.

### Cited Findings
- Chat-channel personal agents created in or just before 2026: openclaw 396k (created 2025-11-24), hermes-agent 272k, QwenPaw 38.8k (2026-02-24), zeroclaw 33.8k (2026-02-13), nanoclaw 31.3k (2026-01-31), nullclaw 8.3k, mimiclaw 5.9k ("personal agent on a $5 chip") — [search](https://api.github.com/search/repositories?q=personal+assistant+created:%3E2026-01-01&sort=stars)
- Skills: topic:agent-skills has 59,387 repos; anthropics/skills 207.9k; mattpocock/skills 346.8k (created 2026-02-03); addyosmani/agent-skills 124.7k; taste-skill 129k; agentskills spec repo 28k (created 2025-12-16); OpenJarvis, Hermes and OpenClaw all consume the same skill format — [topic search](https://api.github.com/search/repositories?q=topic:agent-skills&sort=stars), [OpenJarvis README](https://github.com/open-jarvis/OpenJarvis)
- Computer use as infrastructure: vercel-labs/agent-browser 56k (created 2026-01-11), vercel-labs/agent-desktop 29k (2026-02-19), OpenMausBot 32k (2026-08-11), Windows-MCP 12.9k, dsh-windows-mcp 3.7k (2026-10-11), computer-use-linux 1k (2026-05-13), AutoCua 1.7k, ghost-os 1.7k ("No screenshots required") — [search](https://api.github.com/search/repositories?q=topic:computer-use+created:%3E2026-01-01&sort=stars)
- "Agent with its own computer / VM" framing recurs: n8n-io/nod, OpenMausBot, Memoh, arcbox (3.9k), Cua sandboxes, Agent S sandbox mode — [search](https://api.github.com/search/repositories?q=topic:computer-use+created:%3E2026-01-01&sort=stars), [Agent S README](https://github.com/simular-ai/Agent-S)
- Local-first desktop agents: OpenJarvis 21.8k, Linger 6.9k in about five weeks (created 2026-11-10), LobsterAI 6.7k, Orkas 7.4k, eigent 16k, Osmantic/ODS 8.3k — [desktop-agent topic](https://api.github.com/search/repositories?q=topic:desktop-agent&sort=stars), [local-ai topic](https://api.github.com/search/repositories?q=topic:local-ai&sort=stars)
- Local speech models: VoiceStudio 127k (created 2026-04-09, AGPL), microsoft/VibeVoice 57.8k, kyutai pocket-tts 10.6k (created 2026-01-07), NVIDIA personaplex 12.5k (2026-01-05), KittenTTS 17.3k, Handy 42.5k (offline dictation), meetily 33.5k (local meeting notes) — [TTS topic](https://api.github.com/search/repositories?q=topic:text-to-speech&sort=stars), [STT topic](https://api.github.com/search/repositories?q=topic:speech-to-text&sort=stars)
- Voice add-ons for coding agents: heard 2.3k, ethanplusai/jarvis 1.1k, tapq 647 ("talk with Claude Code, Codex by voice") — [voice search](https://api.github.com/search/repositories?q=topic:voice-assistant+created:%3E2026-01-01&sort=stars), [topic:voice-agent](https://api.github.com/search/repositories?q=topic:voice-agent&sort=stars)
- Home Assistant voice satellites on repurposed hardware (Echo, Android panels) form the largest cluster of 2026-created repos under "voice assistant" — [search](https://api.github.com/search/repositories?q=voice+assistant+created:%3E2026-01-01&sort=stars)
- Memory as its own category: topic:agent-memory has 6,821 repos; OpenViking 43.6k (created 2026-01-05), mem0 70.5k, cognee 34k, VoiceMem 2.9k — [topic search](https://api.github.com/search/repositories?q=topic:agent-memory&sort=stars)
- Consolidation/attrition: UI-TARS-desktop archived 2026-11-09, bytebot archived, Mycroft archived, rhasspy/piper archived, Open Interpreter repurposed — [UI-TARS](https://github.com/bytedance/UI-TARS-desktop), [computer-use topic](https://api.github.com/search/repositories?q=topic:computer-use&sort=stars), [open-interpreter](https://github.com/openinterpreter/open-interpreter)

### Inferences
- Demand is for an assistant that is always available and acts ("does things"), reachable where the user already is; the winning interface so far is chat apps, not voice. A voice-first desktop product should also be reachable by message.
- The market has standardised on Agent Skills + MCP as the extension surface. Supporting both makes thousands of community skills and servers usable without custom plug-in work.
- Computer use is moving from screenshot-only vision agents toward accessibility-tree and API-first drivers, with vision as fallback; the star growth is in small, composable drivers, and full GUI-agent apps are being archived.
- "Local, private, no token bill" is a recurring headline in the fastest-growing 2026 desktop projects, alongside sandboxing and approval prompts as trust features.
- Voice quality models are now abundant and permissive; the unsolved piece is the product around them (wake, turn-taking, interruption, PC control), where no open project leads.

### Gaps
- Star growth over time (e.g. stars gained in 2026 for older repos) was not measured; only creation-date cohorts were compared.
- No independent demand data (downloads, active users, surveys) was collected; inferences rest on stars, which can be inflated.
- GitHub Trending pages and awesome-lists were not read on this pass.
