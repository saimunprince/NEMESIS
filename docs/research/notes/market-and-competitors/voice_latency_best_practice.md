# Low-latency voice AI assistants: technical best practice (as of December 2026)

Scope: cascaded desktop pipeline (wake word / push-to-talk, VAD + endpointing, STT, LLM agent with tools, TTS, playback). Reference product: Pipecat + Smart Turn + cloud Gemini STT/TTS + Claude Haiku-class agent, about 2.3-2.6 s median per answer, two model calls for simple commands.

Reading notes for the report writer:
- Facts marked "(snippet)" come from a search-result summary; the page itself was not opened. Everything else was read on the cited page.
- Most numbers are vendor- or benchmark-specific and measured on different hardware, regions and clocks. Do not compare across rows from different sources without saying so.
- Model names such as "Gemini 3.8 Live", "GPT-Live-1", "gpt-realtime-2", "Haiku 5.5", "Opus 5.5" are quoted exactly as the sources name them.

## 1. Latency targets and what users perceive as fast or slow

### Takeaway
The published consensus target for a cascaded voice agent is about 1 second from end of user speech to first audible agent audio, with 1.4 s as a common upper limit; the reference product's 2.3-2.6 s median is roughly double that. Sources recommend budgeting to first audible audio and reporting p90/p95, not only the median.

### Cited Findings
- Twilio's cascaded budget (Nov 2025, medians): STT 350 ms (upper limit 500), LLM time-to-first-token 375 ms (750), TTS time-to-first-byte 100 ms (250); platform turn gap 885 ms (1,100); mouth-to-ear turn gap 1,115 ms (1,400). Twilio calls these starting benchmarks, not best in class. — [Twilio](https://www.twilio.com/en-us/blog/developers/best-practices/guide-core-latency-ai-voice-agents)
- Twilio's own ConversationRelay reports p50 491 ms and p95 713 ms in internal benchmarks. — [Twilio](https://www.twilio.com/en-us/blog/developers/best-practices/guide-core-latency-ai-voice-agents)
- A measured open-stack example (LiveKit Agents, Deepgram Nova 3, Ministral 3B on Ollama, Pocket TTS; 36 turns, March 2026): perceived latency 1,392 ms p50 and 3,384 ms p95 on simple turns, made of end-of-utterance delay 554 ms, LLM TTFT 566 ms, TTS TTFB 243 ms (p50). Formula used: perceived latency = EOU delay + LLM TTFT + TTS TTFB. — [Hugging Face, Voice Agent Latency Playbook](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook)
- Same source, tool-call turns: first silence about 1.7 s p50 before the acknowledgement, second silence about 1.4 s p50 after the tool ran; LLM TTFT to decide on a tool 913 ms p50 and 4,428 ms p95; tool execution 208 ms p50 and 2,359 ms p95. — [Hugging Face](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook)
- NVIDIA advises under 1 second from end of user speech to first synthesized audio, and reports about 0.79 s for its Voice Agent Blueprint (snippet). — [NVIDIA](https://perspectives.nvidia.com/nemotron-speech/task/faq/what-end-to-end-latency-should-i-target-for-a-conversational-voice-agent-to-feel/)
- AssemblyAI: a well-tuned cascaded pipeline targets roughly one second from end of user speech to first agent audio (snippet). — [AssemblyAI](https://assemblyai.com/blog/time-to-first-token-voice-agents)
- Deepgram says callers judge delay against a conversational norm of under a quarter second, and recommends budgeting to first audio and reporting p90 rather than median (snippet). — [Deepgram](https://deepgram.com/learn/voice-ai-latency-why-pauses-read-as-hesitation)
- ElevenLabs treats time-to-first-audio as a whole-pipeline number; LLM TTFT and endpointing are typically the two largest items; its p95 example budget is about 1,560 ms (snippet). — [ElevenLabs](https://elevenlabs.io/blog/voice-agent-latency-optimization)
- Speech-to-speech models measured on simulated phone calls (30-day averages to 4 Nov 2026) land between 813 ms and 1,755 ms voice-to-voice, so even native audio models are near 1 s, not 300 ms. — [Coval](https://www.coval.ai/blog/gpt-realtime-vs-gemini-live)

### Inferences
- A realistic target for the reference product is about 1.0-1.2 s median to first audible audio on no-tool turns, and under about 1.5 s to a first acknowledgement on tool turns. That needs roughly 1.2-1.5 s removed from today's 2.3-2.6 s.
- With an LLM whose TTFT is 0.5-1.0 s (see section 4), a 1 s total is only reachable if endpointing plus STT stay near 300-500 ms and TTS first audio near 100-300 ms; there is no slack for a 2 s TTS (see section 5).
- The product should log the three terms separately (EOU delay, LLM TTFT, TTS time to first audible sample) and track p95, since the tails in the measured example are 2.4x the median.

### Gaps
- No primary user-study source was opened that gives a perception threshold in milliseconds; the "quarter second" figure is a vendor statement from a snippet.
- No published target specific to desktop assistants (as opposed to phone agents) was found.

## 2. Endpointing and turn detection

### Takeaway
Smart Turn v3 runs in 12-95 ms on CPU and does cover Bengali, but Bengali is its second-weakest language (84.1% accuracy), and none of the turn detectors document code-mixed speech. Pipecat's recommended setup is a 0.2 s VAD stop with Smart Turn on top; the cost of a wrong "incomplete" verdict is a fallback wait of up to 3 s.

### Cited Findings
- Smart Turn v3 (Sept 2025): 8 MB, about 8M parameters, Whisper Tiny base, audio-only input of up to 8 s of the current turn; 23 languages including Bengali and Hindi. — [Daily](https://www.daily.co/blog/announcing-smart-turn-v3-with-cpu-inference-in-just-12ms/)
- Smart Turn v3 inference including preprocessing: 12.6 ms on AWS c7a.2xlarge CPU, 17.7 ms on a 6-core Modal CPU, 33.8 ms on t3.2xlarge, 94.8 ms on t3.medium; 3.3 ms on an NVIDIA L40S, 6.6 ms on a T4. v2 took 410-900 ms on the same CPUs. — [Daily](https://www.daily.co/blog/announcing-smart-turn-v3-with-cpu-inference-in-just-12ms/)
- Smart Turn v3 test accuracy by language: English 94.31%, Hindi 93.44%, Bengali 84.10%, Vietnamese 81.27% (lowest), Turkish 97.10% (highest). Code-switching is not addressed. — [Daily](https://www.daily.co/blog/announcing-smart-turn-v3-with-cpu-inference-in-just-12ms/)
- Pipecat docs: Smart Turn v3 (`LocalSmartTurnAnalyzerV3`) is the default user-turn stop strategy since Pipecat v0.0.102; recommended VAD `stop_secs` is 0.2 s; `SmartTurnParams` defaults are `stop_secs` 3.0 (silence fallback when the turn is judged incomplete), `pre_speech_ms` 500, `max_duration_secs` 8.0; inference under 100 ms on low-cost cloud CPUs. — [Pipecat docs](https://docs.pipecat.ai/server/utilities/turn-detection/smart-turn-overview)
- Later Smart Turn releases (v3.1, v3.2) focus on accuracy improvements across languages (snippet). — [Daily](https://www.daily.co/blog/improved-accuracy-in-smart-turn-v3-1/)
- LiveKit turn detector: multimodal `v1` (hosted) and `v1-mini` (local CPU, about 310-340 MB RAM per copy) support 14 languages including Hindi; Bengali is not listed. The older text model (Qwen2.5-0.5B based, 396 MB, 50-160 ms per turn on CPU) is deprecated. — [LiveKit docs](https://docs.livekit.io/agents/logic/turns/turn-detector.md)
- LiveKit default endpointing delays: 0.5 s min / 3.0 s max standard; 0.3 s min / 2.5 s max with the multimodal detector. Text model true-negative rate ranges from 85.1% (Italian) to 96.3% (Hindi); English 87.0%. — [LiveKit docs](https://docs.livekit.io/agents/logic/turns/turn-detector.md)
- An externally measured Pipecat / LiveKit / GPT-Live comparison (Spanish phone calls, arXiv 2611.19118) found the end-of-turn detector waited its 2.5 s maximum in 31.2% of responses, against a usual 578 ms (snippet; PDF body could not be read). — [arXiv](https://arxiv.org/pdf/2611.19118)
- Measured EOU delay with LiveKit defaults: 554 ms p50, 858 ms p95. — [Hugging Face](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook)
- Twilio: the common fixed end-of-turn silence default is about 500 ms; smart end-of-turn tightens timing but watch for tail-latency jumps near the silence timeout; "graceful aborts" (clear audio buffers, abort the LLM stream, cancel tool calls, clean history) are what make aggressive endpointing safe. — [Twilio](https://www.twilio.com/en-us/blog/developers/best-practices/guide-core-latency-ai-voice-agents)
- AssemblyAI notes that a latency test run with built-in turn detection on is timing the end-of-turn wait, not transcription (snippet). — [AssemblyAI](https://www.assemblyai.com/blog/streaming-stt-latency-vs-turn-detection)
- Deepgram frames end-of-turn latency, not transcription latency, as the critical metric for voice agents (snippet). — [Deepgram](https://developers.deepgram.com/docs/measuring-streaming-latency.mdx)

### Inferences
- For a Bengali/Banglish speaker, Smart Turn's "incomplete" errors are roughly 1 in 6 turns at 84.1% accuracy (if errors are evenly split, fewer are false-incomplete); each false-incomplete costs up to the 3.0 s fallback. Lowering `SmartTurnParams.stop_secs` from 3.0 to about 1.0-1.5 s caps that tail at low risk.
- Smart Turn is audio-only (prosody), so code-mixed text should hurt it less than a text-based detector, but there is no published evidence either way.
- Push-to-talk release is a perfect end-of-turn signal: in PTT mode both VAD stop and Smart Turn can be bypassed, saving the 200 ms VAD stop plus inference.
- The model inference itself (12-95 ms) is not the bottleneck; the VAD stop window and the fallback timeout are.

### Gaps
- No source measured any turn detector on code-mixed (Bengali-English) speech.
- Exact per-language accuracy of Smart Turn v3.1/v3.2 was not read.
- The arXiv comparison's full numbers (median/p95 by framework) could not be extracted.

## 3. Speech-to-text: streaming vs clip, cloud vs local

### Takeaway
The fastest cloud streaming STT services finalize a transcript about 250-310 ms after speech stops; Google's Gemini live transcription models are slower at 425-461 ms, and clip-style APIs are 750 ms and up. Local Parakeet runs 20-80x real time on a desktop CPU, so a short command transcribes in well under 200 ms, but multilingual and Bengali coverage is the constraint.

### Cited Findings
- Pipecat STT benchmark (measured 23-26 Nov 2026; 1,000 English utterances; one AWS us-west-2 instance; local Silero VAD; metric TTFS = time from user stopping speech to the final transcript segment). Median / p95 TTFS: Smallest AI Pulse 252 / 732 ms; Rime 257 / 294; Cartesia ink-2 264 / 285; ElevenLabs scribe_v2_realtime 275 / 292; Deepgram nova-3 284 / 350; Soniox stt-rt-v6 287 / 350; AssemblyAI realtime-agent 289 / 412; Speechmatics 345 / 386; Google "Gemini Transcribe Live 1" 425 / 506; Google gemini-3.5-transcribe-live 461 / 533; AWS 736 / 1,062; OpenAI gpt-realtime-whisper 759 / 934; OpenAI gpt-4o-transcribe 782 / 1,058; Google latest-long 798 / 946; Azure 945 / 1,134 (cross-country). — [pipecat-ai/stt-benchmark](https://github.com/pipecat-ai/stt-benchmark)
- Same benchmark, semantic WER (mean): Google Gemini Transcribe Live 1 0.51% (best), AssemblyAI realtime-agent 0.63%, Cartesia ink-2 0.74%, Soniox v6 0.78%, Deepgram nova-3 1.27%, gemini-3.5-transcribe-live 1.26%. Differences under about 0.25 points WER or 15 ms are treated as noise. English only. — [pipecat-ai/stt-benchmark](https://github.com/pipecat-ai/stt-benchmark)
- Twilio's STT budget: 350 ms target, 500 ms upper limit. — [Twilio](https://www.twilio.com/en-us/blog/developers/best-practices/guide-core-latency-ai-voice-agents)
- parakeet.cpp on a 20-core x86 CPU with 8 threads (LibriSpeech test-clean, batch 1, June 2026): tdt-0.6b-v2 at 32.4x real time (2.5 GB RSS), tdt_ctc-110m at 81.1x (563 MB), streaming rt-eou-120m-v1 at 70.6x (621 MB); 1.1-1.7x faster than NeMo on PyTorch CPU; about 27x faster than whisper.cpp turbo on CPU and about 12x on GPU at the same 1.6% WER on one clip. — [LocalAI](https://localai.io/blog/parakeet-cpp-asr-on-cpu/)
- Moonshine streaming models do most of the work while the user is still speaking; latency is defined as time from detected end of speech to final transcript, with a stated goal of under 200 ms. Medium Streaming measured 56-83 ms on a MacBook Pro and 383-432 ms on a Pixel phone. Whisper via faster-whisper must transcribe the whole phrase after VAD closes it. — [Moonshine docs](https://moonshine-voice.readthedocs.io/en/latest/using/benchmarks/)
- Moonshine Tiny Streaming is reported at 34 ms on a MacBook Pro (snippet). — [Moonshine docs](https://moonshine-voice.readthedocs.io/en/latest/using/benchmarks/)
- NVIDIA Nemotron Speech Streaming quantized to int4 runs faster than real time on CPU with 0.56 s algorithmic latency (snippet). — [arXiv 2604.14493](https://arxiv.org/html/2604.14493v1)
- faster-whisper large-v3 on a modern CPU without GPU: about 3-5x real time, no methodology given (snippet). — [Local AI Master](https://localaimaster.com/blog/best-local-speech-to-text-models)
- Open ASR Leaderboard-style throughput (hardware unspecified, GPU-leaning): Parakeet TDT 0.6B v3 about 3,333x real time, Moonshine tiny about 753x, Whisper large-v3 about 145x (snippet). — [arXiv 2510.06961](https://arxiv.org/html/2510.06961v4)

### Inferences
- If the reference product sends a recorded clip to Gemini after the turn ends, that step alone is likely 0.5-1.0 s; streaming STT that transcribes during speech reduces the post-speech wait to about 250-450 ms.
- At 30-80x real time on CPU, a 3-second command on local Parakeet takes roughly 40-100 ms on a comparable desktop CPU, with no network round trip. This is arithmetic from the LocalAI figures, not a measured end-to-end number.
- A two-path design is plausible: a local English model for short commands and a cloud multilingual model when Bengali is detected, but language identification for Banglish adds its own risk.

### Gaps
- No benchmark was found for Bengali or code-mixed Bengali-English accuracy or latency for any of these STT systems; the Pipecat benchmark is English only.
- No head-to-head CPU and small-GPU table covering faster-whisper, Parakeet, Moonshine and sherpa-onnx on the same hardware was found. sherpa-onnx numbers were not found at all.
- Moonshine's full latency/WER table and its language list were not on the page read.
- Whether Parakeet v3 or Nemotron streaming multilingual models support Bengali was not confirmed.

## 4. LLM: TTFT, caching, tool schemas, speculative generation, routers, fillers, collapsing tool chains

### Takeaway
Small-model TTFT is about 0.4-1.0 s, so the LLM is usually the largest single term; the biggest structural wins are removing a round trip (prefetch, deterministic fast path, programmatic tool calling) and speaking an acknowledgement before tools run. Prompt caching cuts cost sharply but only cuts latency materially on long prompts.

### Cited Findings
- Claude Haiku 4.5 TTFT (non-reasoning, p50 over 72 h): Google Vertex 0.66-0.68 s, Anthropic API 1.00-1.16 s, Amazon 1.00-1.10 s; reasoning mode 15-22 s to first answer token (snippet). — [Artificial Analysis](https://artificialanalysis.ai/models/claude-4-5-haiku/providers)
- Anthropic cookbook, prompt length without caching: growing the prompt from 17K to 200K tokens adds about 0.5 s to a one-token reply (about 0.25 s per 100K tokens); Haiku 5.5 0.50 s to 1.02 s. — [Claude Cookbook, latency optimization](https://platform.claude.com/cookbook/latency-optimization-latency-optimization)
- Prompt caching in the cookbook's eval (moderate prompt, Opus 5.5): cost down 85% ($0.2512 to $0.0377 per task) but p90 TTFT 0.70 s to 0.69 s, within noise. On a 146K-token prompt with Haiku 5.5: turn 2 dropped 1.7 s to 0.5 s. Pre-warming the cache saved 0.2 s on turn 1 (1.0 s to 0.8 s). — [Claude Cookbook](https://platform.claude.com/cookbook/latency-optimization-latency-optimization)
- Prefetching data to remove one round trip: p50 6.2 s to 5.3 s (x0.87), calls per task 3.5 to 2.4. — [Claude Cookbook](https://platform.claude.com/cookbook/latency-optimization-latency-optimization)
- Programmatic tool calling in the cookbook: 46.8 s to 36.0 s and output tokens 5,262 to 816 on a multi-tool task. — [Claude Cookbook](https://platform.claude.com/cookbook/latency-optimization-latency-optimization)
- Programmatic tool calling lets Claude write one script that calls several tools inside the code-execution sandbox instead of one model round trip per tool; intermediate results stay out of context. Public beta; needs the code execution tool version `code_execution_20260120` or later; a new container is created per request unless reused (snippet). — [Claude docs](https://platform.claude.com/docs/agents-and-tools/tool-use/programmatic-tool-calling)
- Parallel Haiku subagents for lookups: total 9.5 s to 5.7 s; lookup phase 6.8 s to 1.5 s. — [Claude Cookbook](https://platform.claude.com/cookbook/latency-optimization-latency-optimization)
- Model and thinking trade-offs: output speed Opus 153, Sonnet 236, Haiku 581 tokens/s; Haiku with thinking off cut p50 4.9 s to 3.7 s and p90 15.7 s to 8.9 s but accuracy fell 97.5% to 73.5% on that eval. Prompting for two-line answers cut one task from 46.4 s to 4.9 s. Fast mode on Opus: p50 about x0.45 at double cost. — [Claude Cookbook](https://platform.claude.com/cookbook/latency-optimization-latency-optimization)
- Tool definitions: the cookbook gives only a guideline that tool search "tends to pay off once tool definitions run past about 10,000 tokens"; no measured latency effect of schema size. — [Claude Cookbook](https://platform.claude.com/cookbook/latency-optimization-latency-optimization)
- Cache ordering: tool definitions come first, then system prompt, then messages; changing tool definitions invalidates the cache (snippet). — [Claude docs, prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching.md)
- Anthropic's 2024 caching launch figures: TTFT for a 100K-token prompt 11.5 s to 2.4 s; many-shot prompt 1.6 s to 1.1 s (older models; snippet). — [Anthropic](https://claude.com/blog/prompt-caching)
- LiveKit: `preemptive_generation` is on by default and starts LLM work when a final transcript arrives, before the turn is confirmed; preemptive TTS is off by default (more saving, more wasted compute); utterances over 10 s are skipped; retry cap 3 per turn; the saving is exposed as a `preemptive_lead_time` attribute. No published saving figure (snippet). — [LiveKit docs](https://docs.livekit.io/agents/logic/turns/tuning.md)
- Community report: preemptive generation may not trigger with some STT models that lack preflight transcript events (snippet). — [LiveKit community](https://community.livekit.io/t/livekit-preemptive-generation-not-triggering-with-current-stt-model-missing-preflight-transcript-events/1582)
- Fillers: pre-rendered audio removes about 240 ms of TTS TTFB on the turns it applies to; a spoken acknowledgement or background audio leaves latency unchanged but removes silence. In the measured tool turns the acknowledgement played after about 1.7 s and the answer after a further 1.4 s. — [Hugging Face](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook)
- Deterministic-first routing: practitioners route by regex/keyword and call an LLM only for ambiguous requests; when the fallback fires, routing latency becomes "network + model" (snippet; blog-level evidence). — [HackerNoon](https://hackernoon.com/lite/i-fixed-voice-latency-by-routing-before-reasoning)
- Home Assistant community: with about 1k entities and 400 automations the default LLM path is slow and token-heavy; a tiny local LLM router gave about 2.5-3 s round trip (Whisper, router, action) in an early experiment (snippet). — [Home Assistant community](https://community.home-assistant.io/t/experiment-using-a-tiny-local-llm-as-a-home-assistant-command-router-without-intents/995434)
- Twilio: streaming is non-negotiable; benchmark TTFT on your real provider; avoid managed conversation-history layers in voice; keep HTTP connections alive. — [Twilio](https://www.twilio.com/en-us/blog/developers/best-practices/guide-core-latency-ai-voice-agents)
- Deep multi-turn conversations produced TTFT outliers of 2.4 s and 6.8 s; context limiting (sliding window, summarization) is recommended. — [Hugging Face](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook)

### Inferences
- "Open Chrome" costing two model calls means two TTFTs (about 1-2 s) plus a tool run. Three ways to collapse it, in descending certainty: (a) a local pattern/intent fast path that executes the command with no model call and plays a cached confirmation; (b) let the first call emit the tool call plus a short spoken line and skip the second call for tools whose result needs no narration ("fire and confirm"); (c) programmatic tool calling for genuine multi-step chains, noting container start-up may make it unsuitable for single-tool commands.
- Prompt caching is worth enabling for cost and for long system prompts, but with a short prompt it will not move TTFT; the cookbook measured no change at moderate size. Keep the tool list stable so the cache is not invalidated.
- Thinking should stay off or minimal for the voice path, but the cookbook's accuracy drop shows this needs an eval on the product's own tool tasks.
- Starting the LLM on the final transcript before Smart Turn confirms (LiveKit-style preemptive generation) can hide most of the endpointing wait; it requires cancel-safe tool calls, so speculative runs must not execute side-effecting tools until the turn is confirmed.
- A lower-latency endpoint for the same model matters: the Vertex figure for Haiku 4.5 is about 0.35 s faster than the first-party API in the Artificial Analysis snapshot.

### Gaps
- No measured data on how tool-schema size alone changes TTFT.
- No published number for the latency saved by preemptive/speculative generation.
- No source measured Agent SDK overhead (process start, session resume) versus direct Messages API calls for voice.
- TTFT for the current Haiku via Anthropic's API was not read directly; the cookbook's 0.50 s figure is for a one-token reply on a 17K prompt, and Artificial Analysis figures are snippet-level and for Haiku 4.5.
- Intent-router evidence is anecdotal; no vendor documentation or controlled benchmark was found.

## 5. Text-to-speech: first audio, streaming, caching, warm-up

### Takeaway
Purpose-built streaming TTS reaches first audible sound in about 60-320 ms from us-east-1; Gemini Flash TTS is reported at about 2.1-2.7 s to first chunk, which Google staff confirmed as expected. If the reference product uses Gemini TTS, that is probably the largest single contributor to its 2.3-2.6 s.

### Cited Findings
- Gemini 3.8 Flash-Lite TTS: first audio chunk after 2.1-2.4 s; Flash TTS 2.2-2.7 s; short sentences, streaming on, free-tier key, from a Cloudflare Worker (5 Nov 2026). Google staff reply (11 Nov 2026): paid tiers raise rate limits, not speed, so about 2 s is expected on standard requests; `service_tier="priority"` exists but has no sub-500 ms guarantee; for real-time agents use the WebSocket Live API with gemini-3.8-live; for TTS pipelines stream short turns on flash-lite-tts in raw PCM. — [Google AI Developers Forum](https://discuss.ai.google.dev/t/gemini-3-8-flash-lite-tts-time-to-first-audio-for-live-phone-agents/198477)
- Gemini 3.1 Flash TTS preview: developers reported 10-20 s to first chunk on their own key versus under 2 s on the AI Studio key, with one long silent wait then a burst of chunks; OpenRouter lists 5.01 s p50 latency (snippet). — [Google AI Developers Forum](https://discuss.ai.google.dev/t/3-1-flash-tts-preview-streaming-latency/176050)
- Coval TTS benchmark (us-east-1 workers, connection setup excluded, about 800 requests per model, 30 days ending 4 Dec 2026; TTFA = request sent to first audible sample, leading silence counted). 30-day average TTFA: Inworld TTS Flash 2 60 ms; Rime Coda 82 ms; Inworld TTS 2 177 ms; Deepgram Flux TTS 206 ms; Deepgram Aura 2 274 ms; Cartesia Sonic 3.6 288 ms (p95 363); ElevenLabs Flash v2.5 314 ms (median 226); Rime Mist v3 348 ms; Google Chirp 3 HD 556 ms (p95 811). — [Coval](https://www.coval.ai/blog/tts-latency-benchmark-2026/)
- First byte is not first sound: Cartesia Sonic 3.6 first byte 170 ms plus 137 ms leading silence; Deepgram Aura 2 first byte 116 ms plus 159 ms silence; Google Chirp 3 HD first byte 134 ms plus 443 ms silence (77% of the wait). ElevenLabs advertises about 100 ms and Inworld 20 ms server-side, excluding network. — [Coval](https://www.coval.ai/blog/tts-latency-benchmark-2026/)
- Coval's methodology change on 3 June 2026 (counting leading silence) moved one vendor from 171.9 ms to 429.6 ms (snippet). — [Gradium](https://gradium.ai/blog/coval-perceived-ttfa-benchmark)
- Twilio's TTS budget: 100 ms TTFB target, 250 ms upper limit; match audio formats to avoid resampling; expressive voices can feel faster than lower-latency flat ones. — [Twilio](https://www.twilio.com/en-us/blog/developers/best-practices/guide-core-latency-ai-voice-agents)
- Local TTS, Mac test: Piper on CPU about 208 ms warm time-to-first-audio at 32x real time; Kokoro about 749 ms warm on CPU and about 489 ms on MPS (snippet; methodology unverified). — [tts-bench](https://5uck1ess.github.io/tts-bench/mac-default/speed.html)
- Kokoro on GPU: about 28 ms first audio on an RTX 5090 at real-time factor 0.03, per a GPU-hosting vendor (snippet). — [GigaGPU](https://gigagpu.com/tts-latency-benchmarks)
- Picovoice (vendor) on-device, first-token-to-speech including an upstream LLM: Piper about 1,720 ms, Kokoro about 3,658 ms on CPU (snippet). — [Picovoice](https://picovoice.ai/docs/benchmark/tts/)
- Pocket TTS (local, CPU) measured 243 ms p50 and 296 ms p95 TTFB inside a real agent. — [Hugging Face](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook)
- Pre-rendered audio for static phrases removes about 240 ms per applicable turn. — [Hugging Face](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook)
- Deepgram warns that TTS latency grows with response length and that a single short phrase at concurrency 1 measures only the vendor's best case (snippet). — [Deepgram](https://deepgram.com/learn/why-tts-latency-grows-with-response-length)

### Inferences
- Replacing a roughly 2 s Gemini TTS first chunk with a 100-300 ms streaming TTS (cloud) or a local Piper/Kokoro voice would by itself bring the reference product close to the 1 s class. This is the highest-value single change if the product's own traces confirm the TTS term.
- Sentence streaming (send the first sentence to TTS as soon as the LLM emits it) only helps if the TTS itself starts fast; with a 2 s TTS it yields little.
- Coval excludes connection setup, so a persistent WebSocket or a warm-up request at session start is needed to see those figures in practice; Twilio's keep-alive advice points the same way.
- Short confirmations ("Opening Chrome", "Done", "One moment") can be synthesized once and cached on disk for zero TTS latency, in each supported voice and language.
- Trimming leading silence from returned audio is a cheap client-side win (137-443 ms in Coval's data).

### Gaps
- No independent benchmark of Gemini TTS first-audio time on a paid or priority tier; the 2.1-2.7 s figure is one free-tier user report plus a staff statement that it is expected.
- No single-source Kokoro vs Piper comparison on a Windows desktop CPU or a small NVIDIA GPU; available numbers are from Mac, a GPU vendor and a competing vendor.
- Bengali voice quality and availability for the fast TTS models was not checked.
- OpenAI TTS and Gemini TTS are absent from the Coval table.

## 6. Speech-to-speech models and hybrid designs

### Takeaway
Native audio models measure 0.8-1.8 s voice-to-voice in an independent phone benchmark, with Gemini 3.8 Live fastest and cheapest in clean conditions; the newest designs from both Google and OpenAI are hybrids that keep a fast voice front end and hand tools to an asynchronous or backend agent. No independent tool-calling reliability figures exist.

### Cited Findings
- Coval, 30-day average voice-to-voice latency (simulated phone calls, to 4 Nov 2026), clean audio: Gemini 3.8 Live 912 ms; Gemini 3.1 Flash Live 1,012 ms; GPT Realtime 2 1,523 ms; GPT-Live-1 1,755 ms. Office noise: 813 / 950 / 1,629 / 1,393 ms. Far speakerphone: 1,653 / 1,375 / 1,573 / 1,279 ms. GPT-Live-1 p95 2,390 ms (3 Nov 2026). — [Coval](https://www.coval.ai/blog/gpt-realtime-vs-gemini-live)
- Instruction adherence, clean / far speakerphone: GPT Realtime 2 92% / 62%; GPT-Live-1 93% / 92%; Gemini 3.1 Flash Live 95% / 93%; Gemini 3.8 Live 85% / 84%. Gemini 3.8 Live followed fewer instructions than 3.1 in all five conditions. — [Coval](https://www.coval.ai/blog/gpt-realtime-vs-gemini-live)
- Cost: Gemini Live about $0.005/min input and $0.018/min output ($3 and $12 per 1M audio tokens); GPT-Live-1 $0.05/min plus backend model and tool usage; GPT Realtime 2 $32 input and $64 output per 1M audio tokens. — [Coval](https://www.coval.ai/blog/gpt-realtime-vs-gemini-live)
- Architecture: Gemini 3.8 Live runs tool calls asynchronously by default (3.1 Flash Live ran them synchronously); GPT-Live-1 hands tool calls and lookups to a backend model. Gemini 3.1 Flash Live preview was scheduled to shut down 17 Nov 2026. Tool-calling success rates are not reported. — [Coval](https://www.coval.ai/blog/gpt-realtime-vs-gemini-live)
- Google staff recommend the WebSocket Live API with gemini-3.8-live for real-time agents over the TTS models. — [Google AI Developers Forum](https://discuss.ai.google.dev/t/gemini-3-8-flash-lite-tts-time-to-first-audio-for-live-phone-agents/198477)
- A research paper notes the most capable tool-using real-time voice agents (GPT-Realtime, Gemini Live, Grok) are proprietary and have not been assessed under reproducible conditions (snippet). — [arXiv 2604.04847](https://arxiv.org/html/2604.04847v1)
- One comparison site says OpenAI Realtime is more robust for chained function calls and Gemini's is simpler to integrate; unverified, methodology not given (snippet). — [justthink.ai](https://justthink.ai/compare/openai-realtime-vs-gemini-live-api)

### Inferences
- A hybrid for the reference product would use Gemini Live as the "mouth and ears" (about 0.8-1.0 s to first audio, native barge-in, about $0.02/min) with a single tool that delegates real work to the existing Claude agent asynchronously, while the voice model says what it is doing. This matches the direction both vendors have taken.
- The trade-off is control: persona and instruction adherence drop on Gemini 3.8 Live (85%), and two models now share one conversation state. A cascaded pipeline with a fast TTS can reach a similar 1 s with one brain.
- Speech-to-speech does not get to 300 ms; it mainly removes the separate endpointing, STT and TTS hops and their tuning.

### Gaps
- No independent tool-calling accuracy or latency-under-tools data for either realtime API.
- No measurement of these models from a desktop app on a home connection in South Asia; Coval's numbers are US phone-call simulations.
- Bengali and code-mixed performance of Gemini Live and OpenAI Realtime was not found.

## 7. Barge-in and echo cancellation on desktop

### Takeaway
Echo cancellation belongs on the client where both the microphone and the playback reference are available; platform or WebRTC AEC is enough for headphones and most laptop speakers, and transcript matching or a short guard window covers the residue at some cost to barge-in.

### Cited Findings
- Browser AEC is enough for headphones and most laptop-speaker setups at moderate volume, but struggles with Bluetooth speakers, loud volume, untreated rooms and speakerphone setups (snippet). — [Future AGI](https://futureagi.com/blog/voice-agent-echo-self-interruption/)
- In LiveKit and Pipecat, echo cancellation sits mostly in the client, outside the agent; a Pipecat contributor is quoted as saying echo cancellation should be part of the client implementation (snippet; the source notes this is disputed). — [Future AGI](https://futureagi.com/blog/voice-agent-echo-self-interruption/)
- Reference-based AEC needs the speaker signal, so it only works when the same component handles both input and output (snippet). — [Strands Agents docs](https://strandsagents.com/docs/api/python/strands.experimental.bidi.audio/)
- In a Pipecat pipeline, if the AEC reference collector sits after the transport output it never sees outgoing frames and echo is not cancelled (snippet). — [voiceclean Pipecat guide](https://voiceclean.readthedocs.io/en/latest/pipecat-guide/)
- Aggressive AEC suppression makes barge-in harder because it can suppress the user's voice with the echo; most browsers and communication apps enable adaptive AEC by default (snippet). — [Deepgram](https://developers.deepgram.com/docs/voice-agent-echo-cancellation)
- Lightweight software fallback: discard transcripts that match what the agent just said (snippet). — [Deepgram](https://developers.deepgram.com/guides/deep-dives/audio-preprocessing-barge-in)
- An echo-guard window that drops mic audio briefly after the bot stops loses real-time barge-in (snippet). — [protoVoice](https://protolabsai.github.io/protoVoice/guides/audio-handling.html)
- On barge-in, clear audio buffers, abort the LLM stream, cancel tool calls and clean the history. — [Twilio](https://www.twilio.com/en-us/blog/developers/best-practices/guide-core-latency-ai-voice-agents)
- Far-field echoey audio is where voice models degrade most (GPT Realtime 2 adherence 92% clean to 62% far speakerphone; Gemini 3.8 Live latency 912 ms to 1,653 ms). — [Coval](https://www.coval.ai/blog/gpt-realtime-vs-gemini-live)

### Inferences
- In an Electron app, capturing the microphone through Chromium's `getUserMedia` with echo cancellation on gives WebRTC AEC for free, provided the assistant's audio is played by the same Chromium process; capturing in a separate Python process with raw device audio gives no AEC.
- Requiring a minimum amount of confirmed speech (words or duration) before interrupting, plus the transcript-match filter, reduces self-interruption without disabling barge-in.

### Gaps
- No measured data (false-interrupt rates, added latency) for AEC options on Windows desktop; all findings here are snippet-level guidance.
- Pipecat's current official documentation on local-audio AEC and interruption strategies was not read.
- No source covered wake-word detection during playback.

## 8. Published guidance from Pipecat, LiveKit, Daily, Deepgram, Cartesia, Twilio, Anthropic and OpenAI

### Takeaway
The frameworks agree on the same short list: stream every stage, measure EOU delay, LLM TTFT and TTS first audio separately, use a semantic turn detector over a short VAD stop, start the LLM early, keep connections warm, colocate services, and cover tool time with speech. Anthropic's own guidance adds fewer round trips, caching with stable prefixes, and short outputs.

### Cited Findings
- Pipecat: Smart Turn v3 is the default stop strategy; keep VAD `stop_secs` at 0.2 s; fallback silence 3.0 s; runs locally on CPU in under 100 ms. — [Pipecat docs](https://docs.pipecat.ai/server/utilities/turn-detection/smart-turn-overview)
- Pipecat maintains an open STT benchmark using time-to-final-segment after speech ends as the latency metric. — [pipecat-ai/stt-benchmark](https://github.com/pipecat-ai/stt-benchmark)
- Daily: Smart Turn should be paired with a VAD such as Silero and given as much of the current turn's audio as possible (up to 8 s). — [Daily](https://www.daily.co/blog/announcing-smart-turn-v3-with-cpu-inference-in-just-12ms/)
- LiveKit: turn detector model recommended for most agents; VAD-only for minimal latency or unsupported languages; preemptive generation on by default; multimodal endpointing 0.3-2.5 s (partly snippet). — [LiveKit docs](https://docs.livekit.io/agents/logic/turns/turn-detector.md)
- Twilio: colocate STT, TTS and orchestration; persistent connections; match audio formats (STT 16 kHz, TTS 24/48 kHz, mono); graceful aborts; streaming LLM mandatory. — [Twilio](https://www.twilio.com/en-us/blog/developers/best-practices/guide-core-latency-ai-voice-agents)
- Anthropic cookbook levers with measured effect: prefetch to cut a round trip (x0.87 p50), programmatic tool calling, parallel subagents (x0.60), cache pre-warming (0.2 s), short-answer prompting, lower effort on routine turns (17.3 s to 13.0 s per conversation), smaller model, tool search once tool definitions pass about 10K tokens. — [Claude Cookbook](https://platform.claude.com/cookbook/latency-optimization-latency-optimization)
- Deepgram: measure end-of-turn latency rather than transcription latency; report p90; TTS latency grows with response length (snippets). — [Deepgram](https://developers.deepgram.com/docs/measuring-streaming-latency.mdx)
- Coval: measure time to first audible sample, not first byte. — [Coval](https://www.coval.ai/blog/tts-latency-benchmark-2026/)

### Inferences
- Ranked by likely saving for the reference product (to be confirmed against its own traces): (1) replace or bypass Gemini TTS for first audio, about 1.5-2 s; (2) remove the second model call on simple commands via a local fast path or fire-and-confirm, about 0.5-1 s on those turns; (3) streaming STT instead of clip upload, about 0.2-0.6 s; (4) preemptive LLM start and a capped Smart Turn fallback, about 0.2-0.5 s median and much more at p95; (5) cached confirmations, warm connections, silence trimming, about 0.1-0.4 s.

### Gaps
- Cartesia's and OpenAI's own latency guidance pages were not read; OpenAI appears here only through third-party benchmarks.
- The last 28K characters of the Anthropic cookbook (limits and UX/streaming sections) were not read.
- Pipecat's own latency-tuning guide, if one exists beyond the turn-detection page, was not found.
