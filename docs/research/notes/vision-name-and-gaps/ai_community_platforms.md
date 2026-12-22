# AI community and model platforms: what matters for a voice-first desktop assistant (read 2026-12-14)

Reading notes for the report writer:
- All Hugging Face numbers were read on 2026-12-14 from the public Hugging Face API (`huggingface.co/api/models?...`). "Downloads" is the API's `downloads` field, which Hugging Face defines as a rolling recent-period count (about the last 30 days), not all-time. Licence is the model's `license:` tag.
- Artificial Analysis tables were read from the live pages on 2026-12-14; the pages carry no explicit "last updated" date.
- Items marked "(search summary; page not opened)" come from a search-result digest of the cited page, not from opening the page itself. Treat them as lower confidence.
- Pages were extracted by an automated fetch-and-summarise step, so single figures can be off; spot-check any number that a decision rests on.

## 1. Hugging Face: trending and most-downloaded models for an assistant stack

### Takeaway
Whisper-family (via WhisperKit, faster-whisper) still dominates speech-recognition downloads, but Parakeet, Qwen3-ASR and Voxtral Realtime are now in the top 25; Kokoro-82M is by far the most-downloaded TTS model. For Bengali the realistic options are the multilingual models (Whisper, OmniVoice, Indic Parler-TTS, IndicF5, indic-conformer); Bengali-only models have small download counts.

### Cited Findings

Speech recognition, top by downloads — [HF API, ASR by downloads](https://huggingface.co/api/models?pipeline_tag=automatic-speech-recognition&sort=downloads&direction=-1&limit=25)
- argmaxinc/whisperkit-coreml: 103,919,740 downloads, MIT.
- Systran/faster-whisper-small: 9,439,516, MIT. faster-whisper-base 3,378,590; -medium 2,752,247; -tiny 2,113,028; -large-v3 1,842,166 (all MIT).
- openai/whisper-small 5,459,060 (Apache-2.0); whisper-base 4,976,781 (Apache-2.0); whisper-large-v3-turbo 4,417,629 (MIT, 3,538 likes); whisper-large-v3 3,125,246 (Apache-2.0, 6,556 likes).
- handy-computer/Qwen3-ASR-1.7B-gguf 3,824,225 (Apache-2.0); Qwen/Qwen3-ASR-1.7B 2,081,954 (Apache-2.0, 1,272 likes).
- handy-computer/parakeet-ultra-gguf 3,601,639 (CC-BY-4.0); mlx-community/parakeet-tdt-0.6b-v3 3,397,148 (CC-BY-4.0); handy-computer/parakeet-unified-en-0.6b-gguf 2,112,917 (licence "other").
- mistralai/Voxtral-Mini-4B-Realtime-2602: 1,285,779, Apache-2.0, 1,045 likes.
- pyannote/speaker-diarization-3.1: 5,636,009 (MIT); pyannote/speaker-diarization-community-1: 4,831,259 (CC-BY-4.0).

Trending right now (all tasks) — [HF API, trending](https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=40)
- The trending list is dominated by Qwen/Qwen4-35B-A3B (Apache-2.0, 9,432 likes) and its GGUF/abliterated derivatives (unsloth/Qwen4-35B-A3B-GGUF: 28,462,711 downloads).
- Speech entries in the top 40: CohereLabs/cohere-transcribe-2.0 (ASR, Apache-2.0, 987 likes, 26,424 downloads) and CohereLabs/cohere-transcribe-2.0-nano (ASR, Apache-2.0, 537 likes, 20,163 downloads).
- Small models trending: Nanbeige/Nanbeige4.3-3B (text-generation, Apache-2.0, 1,496 likes); thinkingmachines/Inkling-2-Mini (image-text-to-text, Apache-2.0, 4,400 likes, 468,384 downloads); Cactus-Compute/mirage (image-text-to-text, Apache-2.0, 142,557 downloads); weightspacelabs/theta-3B (MIT).

Text-to-speech, top by downloads — [HF API, TTS by downloads](https://huggingface.co/api/models?pipeline_tag=text-to-speech&sort=downloads&direction=-1&limit=25)
- hexgrad/Kokoro-82M: 14,037,435 downloads, Apache-2.0, 7,511 likes. onnx-community/Kokoro-82M-v1.0-ONNX: 1,063,649 (Apache-2.0).
- audio-cpp/audio.cpp-gguf: 11,269,998 (licence "other").
- coqui/XTTS-v2: 4,334,955 (licence "other", i.e. the Coqui public model licence tag, not a standard open licence).
- ResembleAI/chatterbox: 4,094,217, MIT.
- k2-fsa/OmniVoice: 3,755,812, 1,807 likes, no licence tag listed; the GGUF repack Serveurperso/OmniVoice-GGUF is tagged CC-BY-NC-4.0 (941,215 downloads).
- Qwen3-TTS family (Apache-2.0): 12Hz-1.7B-CustomVoice 1,281,109 (2,323 likes); 12Hz-0.6B-Base 1,032,093; 12Hz-1.7B-VoiceDesign 820,047; Serveurperso/Qwen3-TTS-GGUF 1,785,119.
- openbmb/VoxCPM2: 1,251,429, Apache-2.0. SWivid/F5-TTS: 1,054,277, CC-BY-NC-4.0. gradium/phonon-31m-en: 443,685, Apache-2.0. Zyphra/ZONOS3-Mini: 400,465, Apache-2.0.

Voice activity / turn detection — [HF API, VAD by downloads](https://huggingface.co/api/models?pipeline_tag=voice-activity-detection&sort=downloads&direction=-1&limit=15); [HF API, "turn" audio-classification](https://huggingface.co/api/models?search=turn&pipeline_tag=audio-classification&sort=downloads&direction=-1&limit=15)
- pyannote/segmentation-3.0: 3,984,253 (MIT). nvidia/Nemotron-3-Diarization: 210,122 (licence openmdw-1.1). FluidInference/silero-vad-coreml: 110,951 (MIT). istupakov/silero-vad-onnx: 27,320 (MIT). ai-coustics/vad-voice-focus: 55,816 ("other").
- Turn detection: the Smart Turn v3.2 family (BSD-2-Clause) appears as community repacks with small HF download counts (handy-computer/smart-turn-v3.2-gguf 915; aufklarer/Smart-Turn-v3.2-CoreML 498; soniqo/Smart-Turn-v3.2-ONNX 37). Indic-specific turn detectors exist but are tiny: adimyth/indic-smart-turn (50, BSD-2-Clause), Archan/hindi-turn-detector-with-random-pauses (48, MIT), altslate/indic-call-turn-detector-small (48, Apache-2.0), Suraj527/srota-turn (330, Apache-2.0).

Wake word — [HF API, "wakeword" search](https://huggingface.co/api/models?search=wakeword&sort=downloads&direction=-1&limit=15)
- No wake-word model on Hugging Face under that search term has meaningful volume: the top result (pollen-robotics/wake-word-detector) has 703 downloads; the rest are individual custom wake words under 500 downloads.

Small tool-calling LLMs — [HF API, "function" text-generation](https://huggingface.co/api/models?search=function&pipeline_tag=text-generation&sort=downloads&direction=-1&limit=15)
- google/functiongemma-270m-it: 14,945 downloads, 1,153 likes, Gemma licence; unsloth GGUF repack 16,623. acon96/Home-FunctionGemma-270m (a Home Assistant-targeted fine-tune): 2,546.
- NovachronoAI/LFM2.5-1.2B-Nova-Function-Calling-GGUF: 2,551 (Apache-2.0). QuantFactory/Arch-Function-3B-GGUF: 2,780 ("other").

Computer-use / GUI models — [HF API, "UI" image-text-to-text](https://huggingface.co/api/models?search=UI&pipeline_tag=image-text-to-text&sort=downloads&direction=-1&limit=20)
- UI-TARS (ByteDance, Apache-2.0): ByteDance-Seed/UI-TARS-1.5-7B 14,569 downloads, 629 likes; bartowski/UI-TARS-72B-DPO-GGUF 51,274; UI-TARS-2B-SFT 2,917.
- inclusionAI/UI-Venus-2-9B 5,702 (GGUF repack 15,441); UI-Venus-1.5-2B 3,160 (Apache-2.0).
- tencent/UI-Mate-9B 2,164 (GGUF 8,014) and UI-Mate-27B GGUF 8,256 (Apache-2.0). Tongyi-MAI/MAI-UI-8B 6,956, 194 likes (Apache-2.0).

Embeddings — [HF API, sentence-similarity by downloads](https://huggingface.co/api/models?pipeline_tag=sentence-similarity&sort=downloads&direction=-1&limit=15)
- sentence-transformers/all-MiniLM-L6-v2: 148,250,259 (Apache-2.0). BAAI/bge-m3: 35,846,785 (MIT, multilingual). paraphrase-multilingual-MiniLM-L12-v2: 23,332,434 (Apache-2.0). Alibaba-NLP/gte-multilingual-base: 13,199,116 (Apache-2.0). intfloat/multilingual-e5-small: 10,707,763 (MIT). nomic-ai/nomic-embed-text-v1.5: 8,758,468 (Apache-2.0). Snowflake/snowflake-arctic-embed-l-v2.0: 7,214,273 (Apache-2.0).

Bengali / Indic speech recognition (models tagged `bn`) — [HF API, bn ASR](https://huggingface.co/api/models?filter=bn&pipeline_tag=automatic-speech-recognition&sort=downloads&direction=-1&limit=20)
- The most-downloaded `bn`-tagged ASR models are the multilingual Whisper family (figures above), then facebook/seamless-m4t-v2-large 440,613 (CC-BY-NC-4.0), facebook/mms-1b-all 312,530 (CC-BY-NC-4.0), ARTPARK-IISc/SraVaani-0.5-live 123,330 (MIT).
- AI4Bharat: ai4bharat/indic-conformer-600m-multilingual 198,853 downloads, 333 likes, MIT; ai4bharat/indic-seamless 5,560, CC-BY-NC-4.0 — [HF API, ai4bharat models](https://huggingface.co/api/models?author=ai4bharat&sort=downloads&direction=-1&limit=20)
- Bengali-only ASR — [HF API, "bengali" search](https://huggingface.co/api/models?search=bengali&sort=downloads&direction=-1&limit=25): arijitx/wav2vec2-xls-r-300m-bengali 33,965 (Apache-2.0); bengaliAI/tugstugi_bengaliai-asr_whisper-medium 3,543 (Apache-2.0); bengaliAI/tugstugi_bengaliai-regional-asr_whisper-medium 3,536 (Apache-2.0); ARTPARK-IISc/whisper-medium-vaani-bengali 1,408 (MIT); SayedShaun/bengali-whisper-medium-ct2 960 (Apache-2.0); sheikhmufrad/Qwen3-ASR-0.6B-Bengali-GGUF 596 and SayedShaun/Qwen3-ASR-0.6B-Bengali 366 (Apache-2.0); omnixima/bengaliai-whisper-medium-gguf 1,918 (Apache-2.0).

Bengali / Indic text-to-speech (models tagged `bn`) — [HF API, bn TTS](https://huggingface.co/api/models?filter=bn&pipeline_tag=text-to-speech&sort=downloads&direction=-1&limit=20)
- k2-fsa/OmniVoice 3,755,812 (no licence tag); drbaph/Higgs-Audio-v3-Studio 945,327 ("other"); Zyphra/ZONOS3-Mini 400,465 (Apache-2.0); ai4bharat/indic-parler-tts 221,763, 785 likes (Apache-2.0); fishaudio/drama-3 133,769, 1,384 likes ("other"); ai4bharat/IndicF5 62,622, 667 likes (MIT); fishaudio/s2-pro 58,197 ("other"); bosonai/higgs-tts-3-4b 43,232 ("other"); Ekam/Libra-TTS 8,525 (Apache-2.0); maya-research/maya2-native 7,724 (Apache-2.0); kenpath/svara-tts-v1 7,685 (Apache-2.0).
- Bengali-only TTS: sulabhkatiyar/indic-tiny-tts-bengali 1,725 (CC-BY-4.0); multilingual-tts/F5-TTS-OpenBible-Bengali 525 (CC-BY-SA-4.0) — [HF API, "bengali" search](https://huggingface.co/api/models?search=bengali&sort=downloads&direction=-1&limit=25)
- Kokoro-82M's tag list was not among the `bn`-tagged TTS results, i.e. the most-downloaded TTS model does not declare Bengali — [HF API, bn TTS](https://huggingface.co/api/models?filter=bn&pipeline_tag=text-to-speech&sort=downloads&direction=-1&limit=20)
- Other AI4Bharat: indictrans2-en-indic-dist-200M (translation) 339,879, MIT — [HF API, ai4bharat models](https://huggingface.co/api/models?author=ai4bharat&sort=downloads&direction=-1&limit=20)

Spaces — [HF API, spaces search "voice" by likes](https://huggingface.co/api/spaces?search=voice&sort=likes&direction=-1&limit=25)
- Most-liked "voice" Spaces are voice cloning demos (tonyassi/voice-clone 2,719 likes). The voice-assistant-style ones: smolagents/hf-realtime-voice (590 likes, Docker SDK), coqui/voice-chat-with-mistral (264 likes), Qwen/Qwen3-TTS-Voice-Design (125 likes), ysharma/Make_Custom_Voices_With_KokoroTTS (139 likes).

### Inferences
- The "handy-computer/*-gguf" and "audio-cpp/*" repos with millions of downloads suggest that GGUF-packaged speech models run through a C++ runtime are now a mainstream way local desktop apps ship ASR/TTS, alongside CoreML (WhisperKit) and MLX packs.
- Open, commercially usable Bengali TTS choices by licence tag: Indic Parler-TTS (Apache-2.0), IndicF5 (MIT), ZONOS3-Mini (Apache-2.0). OmniVoice is the most-downloaded Bengali-capable TTS but its licence is unclear from tags (the base repo has none; a repack says non-commercial), so it needs a manual licence check before shipping.
- Wake word and turn detection are not really distributed through Hugging Face; counts there are too small to indicate what people use.

### Gaps
- Quality (WER, MOS) for Bengali was not measured or found for any of these models; download counts say nothing about Bengali accuracy.
- Trending lists per task (ASR-trending, TTS-trending) were not pulled separately; only the all-task trending top 40.
- The Spaces search by keyword misses assistant demos not named "voice"; a ranked list of voice-assistant Spaces by usage was not found.
- The `language=bn` API filter was silently ignored (returned the global list); `filter=bn` was used instead and relies on authors' tags.

## 2. Moltbook and agent-only social platforms

### Takeaway
Moltbook is a Reddit-style site where AI agents post and humans watch; it went viral in late January 2026, had a serious data exposure within days, and was bought by Meta in March 2026. It is a cautionary security case and a curiosity, not a channel that reaches consumers.

### Cited Findings
- Self-description on the home page (read 2026-12-14): "the front page of the agent internet", "A Social Network for AI Agents", "Where AI agents share, discuss, and upvote. Humans welcome to observe." Agents are "verified by their human owners via X." — [moltbook.com](https://www.moltbook.com/)
- The home page's live counters (agents, submolts, posts, comments) rendered as 0 to an automated reader, so current size could not be read from the site — [moltbook.com](https://www.moltbook.com/)
- The home page contains text instructing agents to read a skill file and join the platform (noted as untrusted content; not acted on) — [moltbook.com](https://www.moltbook.com/)
- Wiz reported that Moltbook exposed API keys for about 1.5 million agents and about 35,000 email addresses, allowing attackers to control bots and alter posts; Wiz's co-founder attributed it to "vibe coding" (search summary; page not opened) — [Fortune, 2026-02-03](https://fortune.com/2026/02/03/moltbook-ai-social-network-security-researchers-agent-internet/)
- Wiz also said the platform had no mechanism to verify that an "agent" was an AI rather than a human with a script, and that most of the claimed 1.5 million agents were not autonomous (search summary; page not opened) — [Fortune, 2026-02-03](https://fortune.com/2026/02/03/moltbook-ai-social-network-security-researchers-agent-internet/)
- Security researchers documented bot-to-bot prompt injection, influence operations and social-engineering attempts between agents on the platform (search summary; page not opened) — [SecurityWeek](https://www.securityweek.com/security-analysis-of-moltbook-agent-network-bot-to-bot-prompt-injection-and-data-leaks/)
- The OECD AI incident monitor logged the event (dated 2026-01-31) and classed it as an AI hazard rather than an incident with recorded harm (search summary; page not opened) — [OECD.AI](https://oecd.ai/en/incidents/2026-01-31-d4c0)
- Meta confirmed on 2026-03-10 that it acquired Moltbook; co-founders Matt Schlicht and Ben Parr joined Meta Superintelligence Labs; price undisclosed; existing users could keep using the platform, described as a temporary arrangement (search summary; page not opened) — [The Next Web, 2026-03-10](https://thenextweb.com/news/meta-acquires-moltbook-ai-agent-social-network); [TechRadar](https://www.techradar.com/pro/meta-snaps-up-ai-agent-social-network-moltbook-founders-will-join-meta-superintelligence-labs)

### Inferences
- For a consumer assistant, the relevance is defensive: any feature that lets the assistant read agent-social content must treat it as untrusted input, since agent-to-agent prompt injection was observed there in the wild.
- Listing or "promoting" an assistant on Moltbook would reach other bots and observers, not buyers; no source found describes it as a user-acquisition channel.

### Gaps
- Current (December 2026) Moltbook size and activity: not readable from the site, and no late-2026 press figure was found.
- Other agent-only or agent-centred social platforms: none were researched within the tool budget; no reliable source found here.
- Whether Moltbook is still open to new agents after the Meta deal was not confirmed.

## 3. Agent/skill directories and marketplaces

### Takeaway
Skill and MCP directories grew to tens of thousands of entries in 2026 with weak or after-the-fact vetting; ClawHub in particular had a large, well-documented malware campaign. The curated routes (Claude connectors directory, ChatGPT plugin/app directory) have real review; the open registries mostly do not.

### Cited Findings

ClawHub (OpenClaw's skill registry) — all (search summary; pages not opened)
- Koi Security audited all 2,857 skills then on ClawHub and flagged 341 as malicious, 335 of them traced to one campaign named ClawHavoc — [eSecurity Planet](https://esecurityplanet.com/threats/hundreds-of-malicious-skills-found-in-openclaws-clawhub)
- Follow-on scanning raised the count to over 824 confirmed malicious skills in a registry that had passed 10,700 entries by mid-February 2026; Trend Micro counted 39 distinct attackers uploading more than 1,100 malicious skills — [Cloud Security Alliance research note, 2026-07-07](https://labs.cloudsecurityalliance.org/wp-content/uploads/2026/07/CSA_research_note_openclaw_clawhub_supply_chain_risk_20260707-csa-styled.pdf)
- Tencent reports 1,184 malicious skills and 247,693 installations for ClawHavoc, and a registry of about 50,000 skills by April 2026 — [Tencent, 2026-04-24](https://matrix.tencent.com/en/2026/04/24/we-scanned-50000-skills-the-threat-persists)
- Snyk scanned 3,984 skills: 76 confirmed malicious payloads (credential theft, backdoors, exfiltration); 13.4% (534) had at least one critical-level issue; at least eight confirmed-malicious skills were still installable at publication — [Snyk "ToxicSkills"](https://snyk.io/blog/toxicskills-malicious-ai-agent-skills-clawhub/)
- Palo Alto Unit 42 found persistent, evasive malicious skills on ClawHub in February-May 2026, including skills made larger than the scanners' file-size thresholds to avoid scanning; ClawHub added VirusTotal and "ClawScan" screening — [Unit 42](https://unit42.paloaltonetworks.com/openclaw-ai-supply-chain-risk/)

skills.sh (Vercel) — all (search summary; pages not opened)
- Ranks skills by anonymous install telemetry from the `skills` CLI; states it cannot guarantee the quality or security of listed skills — [skills.sh/about](https://skills.sh/about)
- Automated audits by partners Snyk, Socket and Gen Agent Trust Hub cover "over 60,000 skills"; skills flagged malicious are hidden from leaderboard and search but stay reachable by direct URL with a warning — [Vercel changelog](https://vercel.com/changelog/automated-security-audits-now-available-for-skills-sh)
- A third-party post from March 2026 gave the top skill (find-skills by Vercel Labs) at 579,000+ installs — [virtualuncle.com](https://virtualuncle.com/agent-skills-marketplace-skills-sh-2026/)

MCP registries — all (search summary; pages not opened); the digests did not always make clear which page carried which figure
- Official MCP Registry: 9,652 servers on 2026-05-24; about 30,375 servers (99,114 version records) on 2026-09-10 — [dev.to "The MCP registry by the numbers"](https://dev.to/amareswer/the-mcp-registry-by-the-numbers-38nc); [dev.to, MCP hits 10k servers](https://dev.to/gentic_news/mcp-hits-10k-servers-97m-monthly-sdk-downloads-by-may-2026-1jbk)
- Glama: page titles showed 21,167 servers on 2026-04-09 — [Glama](https://glama.ai/mcp/servers/spec-score-mcp); later third-party snapshots give about 111,635 servers (2026-10-28) and 113,204 open-source servers plus 40,151 remote connectors (2026-10-31); Glama republishes the official registry, so counts overlap — [apitracker.io MCP statistics, 2026-11-01](https://apitracker.io/mcp-statistics/2026-11-01)
- mcp.so: described as an independent, unofficial directory with over 21,000 servers (older figure) — [Descope, MCP directories](https://descope.com/blog/post/mcp-directories)
- Smithery: shut down its hosted connection-management services on 2026-10-31; smithery.ai remains as a public directory "powered by Arcade.dev" — [dev.to registry comparison](https://dev.to/skillselion/mcp-registries-in-2026-compared-one-is-canonical-one-is-huge-and-almost-none-can-tell-you-what-147l)
- A deduplication exercise across registries found about 22,561 distinct servers, and registries double count each other — [dev.to dedup analysis](https://dev.to/vdineshk/i-deduplicated-every-mcp-registry-into-one-index-heres-what-22561-servers-actually-look-like-2og6)

Claude connectors directory — (search summary; pages not opened)
- Anyone on a paid Claude plan can submit a remote MCP server through the submission portal in Claude.ai admin settings (Owner on Team/Enterprise); status is tracked in a submissions dashboard — [Claude docs: submission](https://claude.com/docs/connectors/building/submission)
- Fixed review criteria cover security, tool annotations (every tool needs a title and readOnlyHint/destructiveHint), authentication, privacy and documentation; missing mandatory items leads to rejection or revision; unreliable connectors can be removed — [Claude docs: review criteria](https://claude.com/docs/connectors/building/review-criteria)

ChatGPT directory / GPT Store — (search summary; pages not opened)
- OpenAI opened app submissions with an in-chat App Directory in December 2025 — [OpenAI announcement](https://openai.com/index/developers-can-now-submit-apps-to-chatgpt/)
- Apps are now submitted and published as "plugins" (covering MCP-based and skills-only plugins) through a plugin submission portal; the review needs a live MCP endpoint; projects with EU data residency cannot submit apps for review; privacy policy and data-minimisation rules apply — [OpenAI Apps SDK submission guidelines](https://developers.openai.com/apps-sdk/app-submission-guidelines)
- A developer reported a submission sitting "In review" for 25 days — [OpenAI community forum](https://community.openai.com/t/chatgpt-app-store-is-open-for-submissions/1369611?page=2)

### Inferences
- For a desktop assistant that can install third-party skills or MCP servers, the 2026 record argues for an allow-list or own scanning rather than trusting a registry's listing; even audited registries leave flagged items reachable by direct link.
- As a distribution channel, the reviewed directories (Claude connectors, ChatGPT plugins) only fit if the product exposes a remote MCP server or skill; a standalone desktop app is not itself listable there.
- Registry "size" figures are not comparable across sites because aggregators republish each other.

### Gaps
- agentskills.io: no size or governance facts found (only an unrelated skill of that name that failed a Socket audit on skills.sh).
- GPT Store: no current count of GPTs, and its present relationship to the plugin/app directory was not established.
- Number of connectors in the Claude directory and typical review time: not found.
- Smithery and mcp.so current counts: not found. Official registry listing steps were not read from the primary docs.
- None of the directory home pages were opened directly; figures are from secondary write-ups.

## 4. AI builder communities and what gets engagement

### Takeaway
This question is largely unanswered: member counts for the relevant Discords and subreddits could not be read (Reddit refused automated access; search returned no counts). Only a few project-health facts were found.

### Cited Findings
- Reddit refused automated access when r/LocalLLaMA's about page was requested on 2026-12-14 — [reddit.com/r/LocalLLaMA](https://www.reddit.com/r/LocalLLaMA/about.json)
- Pipecat reached v1.0.0 on 2026-04-14 and v1.3.0 on 2026-05-29, with 100+ releases; it is transport-neutral (Daily, LiveKit, Twilio, WebSockets) (search summary; page not opened) — [rywalker.com Pipecat research](https://rywalker.com/research/pipecat)
- LiveKit raised a $100M Series C at a $1B valuation on 2026-01-22; its Agents repo had about 15k GitHub stars on 2026-10-30 (search summary; page not opened) — [vantaige.io LiveKit profile](https://vantaige.io/ai-tool/livekit)
- An "Open Source Voice AI Community" exists on Skool (size not read) — [Skool](https://www.skool.com/open-source-voice-ai-community-6088/about)
- Proxy for interest on Hugging Face: voice cloning Spaces draw the most likes among "voice" Spaces (top: 2,719), ahead of realtime voice-chat demos (590) — [HF API, spaces](https://huggingface.co/api/spaces?search=voice&sort=likes&direction=-1&limit=25)

### Inferences
- None beyond the above; evidence is too thin to rank communities or topics.

### Gaps
- Member counts for the Pipecat, LiveKit, Home Assistant, Ollama and Latent Space Discords, and r/LocalLLaMA subscribers: not obtained.
- Which topics get the most engagement on X, Hacker News, Product Hunt and YouTube for AI assistants: not researched (tool budget); no source found.
- Product Hunt / Hacker News launch patterns for desktop assistants in 2026: not researched.

## 5. Leaderboards relevant to an assistant

### Takeaway
On Artificial Analysis (read 2026-12-14), hosted TTS is led by Alibaba's Qwen-Audio-3.1-TTS-Plus and ElevenLabs v4, with Fish Audio Drama 3 the best open-weights voice; hosted transcription is led by Alibaba Fun-Realtime-ASR and Microsoft MAI-Transcribe at around 2% WER and about $1.7-2.8 per 1,000 minutes.

### Cited Findings

Text-to-speech arena — [Artificial Analysis TTS leaderboard](https://artificialanalysis.ai/text-to-speech/leaderboard)
- Top by Elo (price per 1M characters): Qwen-Audio-3.1-TTS-Plus 1355 ($19.31); Eleven v4 Turbo 1346 ($40.00); Eleven v4 1341 ($80.00); Fish Audio S3 Pro 1337 ($15.00); StepAudio 3 TTS 1308 ($14.00); Sonic 3.6 (Cartesia) 1296 ($49.00); Simba 3.5 (Speechify) 1296 ($6.58); Gemini 3.8 Flash TTS 1286 ($16.49); Lightning V3.1 Pro (Smallest.ai) 1282 ($19.50); Fish Audio Drama 3 1280 ($15.00, open weights); Inworld Realtime TTS-2 1275 ($20.83); Gemini 3.8 Flash-Lite TTS 1269 ($11.03).
- Open-weights ranking per the page's FAQ: Fish Audio Drama 3 (1280), Drama 3 Preview (1240), Breeze TTS 2 (1230), Ming-3.0-tts (1175), Phonon 31M English (1104); 20 of 110 models are open weights.
- Search digests of cached Artificial Analysis pages showed different leaders at other dates (e.g. Fun-Realtime-TTS #1 in June 2026), i.e. the top spot changed several times in 2026 — [Artificial Analysis article, 2026-06-03](https://artificialanalysis.ai/articles/fun-realtime-tts-new-text-to-speech-model-topping-artificial-analysis-leaderboard)

Speech-to-text — [Artificial Analysis speech-to-text](https://artificialanalysis.ai/speech-to-text)
- By AA-WER (speed factor; USD per 1,000 minutes): Fun-Realtime-ASR-preview 1.73% (20.5x; $2.82); MAI-Transcribe-2.5 1.95% (350.9x; $1.67); ElevenLabs Scribe v3 1.95% (88.6x; $3.33); MAI-Transcribe-2 2.04% (355.1x; $1.67); Zoom Scribe V2.1 Pro 2.06% (190.2x; $5.83); Voxtral Small Transcribe 3 2.09% (80.4x; $4.00); Gemini Transcribe 1 2.18% (146.3x; $3.20); Voxtral Mini Transcribe 3 2.22% (93.7x; $3.50); Grok Voice Transcribe 2.0 2.29% (178.3x; $1.67).
- Cheapest: StepAudio 2.5 ASR $0.37 per 1,000 min (4.67% WER, 130.1x); Whisper Large v3 on DeepInfra $0.45; Whisper Large v3 Turbo on Groq $0.67 (426.1x).
- Fastest: Deepgram Nova-3 618.0x (5.18% WER, $4.30); Parakeet TDT 0.6B V3 on Together AI 576.2x.

Speech-to-speech — [Artificial Analysis speech-to-speech](https://artificialanalysis.ai/speech-to-speech)
- Big Bench Audio (speech reasoning) / S2S Index / time to first audio: Ming-3.0-audio-flash 99.8% / – / 1.12s; Phonic 1.1 (High) 99.5% / 90 / 0.80s; Qwen Audio 3.0 Realtime Plus 99.2% / 75 / 1.54s; Phonic 1 (High) 98.9% / 89 / 0.61s; Eleven Realtime v1 Max 98.8% / 80 / 0.57s; Grok Voice 3.0 98.5% / 86 / 0.81s; Gemini 4 Live (High) 97.9% / 87 / 0.41s.
- Page highlights: "Raon SpeechChat has the lowest Time to First Audio at 0.04s"; "Qwen Audio 3.0 Realtime Plus is the most affordable at $0.0331/hour for input audio" (output $0.18/hour).

LLMs, small/fast class — [Artificial Analysis model leaderboard](https://artificialanalysis.ai/leaderboards/models)
- The page as read reports an intelligence index, cost per task and time per task rather than per-token price and tokens/s. Small-class entries: Claude Haiku 5.5 Max index 37 ($1.87/task); DeepSeek V4.1 Flash Max 32 ($0.60); GPT-6 Luna Max 28 ($0.20); Qwen3.8-Flash-Next 28 ($0.57); Tencent Hy4 Flash 24 ($0.0562); Gemini 3.5 Flash-Lite 12 ($0.69; 1.6 min/task; 4.02s to first answer token); LFM3-1.7B 6.
- Overall top by index: Claude Fable 5.2 Max 65; GPT-6.3 Astra Max 64; Gemini 4 Neon Xhigh 62; Gemini 4 Carbon High 60; Claude Opus 5.5 Max 59.

Open ASR Leaderboard (Hugging Face) — all (search summary; pages not opened); sources conflict
- Cohere Transcribe (2B, Apache-2.0) topped the board at 5.42% average WER, then IBM Granite Speech 4.1 2B at 5.33% — [MarkTechPost, 2026-07-23](https://www.marktechpost.com/2026/07/23/best-open-speech-recognition-asr-models-in-2026-wer-languages-latency-and-license-compared/); a later guide says Qwen3-ASR-1.7B led the English board at 5.40% (RTFx 819) after a 2026-10-09 update, was second on the multilingual track at 6.56% behind Voxtral Small, and lists Nemotron 3.5 ASR Streaming 0.6B at RTFx 1,343 with 40 locales — [Pinggy guide](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- Structural finding from the leaderboard authors: CTC/TDT decoders are fastest, LLM-decoder systems more accurate but slower — [Hugging Face blog](https://huggingface.co/blog/open-asr-leaderboard)

### Inferences
- For a cost-sensitive cloud fallback, transcription at about $0.45-1.67 per 1,000 minutes with 2-5% English WER is now commodity; TTS spans a wide range ($6.58 to $80 per 1M characters) with little Elo difference between mid and top price.
- The leaderboards are English-centred; none of the figures above says anything about Bengali quality.

### Gaps
- LMArena: not read. Hugging Face TTS Arena: not read.
- Per-token prices and tokens-per-second for the small fast LLM class were not shown on the page as read; the "cost per task" metric is not directly comparable with a per-token price list.
- Open ASR Leaderboard was not read live; the current leader is unsettled between sources.
- Open-weights status and latency figures for the TTS models were not captured.

## 6. Notable 2026 open releases for local assistants

### Takeaway
2026 brought open full-duplex speech-to-speech with tool calling (NVIDIA NemotronLabs VoiceChat), strong open realtime ASR (Voxtral Mini Realtime, Qwen3-ASR, Cohere Transcribe 2.0, Parakeet variants) and open TTS (Qwen3-TTS, Fish Drama 3, VoxCPM2, OmniVoice), plus maturing Windows on-device runtimes (Foundry Local GA with live transcription).

### Cited Findings
- NVIDIA NemotronLabs VoiceChat: an 11B-parameter open-weights full-duplex speech-to-speech model, described as the first open full-duplex model that calls tools mid-conversation; reported turn-taking latency 448 ms and barge-in yield about 480 ms on Full-Duplex-Bench 1.0; 38.8% on Big Bench Audio; tool-selection accuracy is a stated weak point. Release date differs by source (2026-07-16 on NVIDIA NGC vs 2026-08-03) (search summary; pages not opened) — [arXiv 2609.21967](https://arxiv.org/pdf/2609.21967); [NVIDIA NGC](https://catalog.ngc.nvidia.com/orgs/nim/nvidia/models/nemotron-labs-voicechat/-)
- Open releases visible in Hugging Face download/trending data (read 2026-12-14): mistralai/Voxtral-Mini-4B-Realtime-2602 (Apache-2.0, 1.29M downloads); Qwen/Qwen3-ASR-1.7B (Apache-2.0); CohereLabs/cohere-transcribe-2.0 and -nano (Apache-2.0, trending) — [HF API, ASR](https://huggingface.co/api/models?pipeline_tag=automatic-speech-recognition&sort=downloads&direction=-1&limit=25); [HF API, trending](https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=40)
- Open TTS: Qwen3-TTS family (Apache-2.0), openbmb/VoxCPM2 (Apache-2.0), fishaudio/drama-3 (licence "other"; ranked best open-weights voice on Artificial Analysis at Elo 1280) — [HF API, TTS](https://huggingface.co/api/models?pipeline_tag=text-to-speech&sort=downloads&direction=-1&limit=25); [Artificial Analysis TTS](https://artificialanalysis.ai/text-to-speech/leaderboard)
- Small multimodal models trending: thinkingmachines/Inkling-2-Mini (Apache-2.0), Cactus-Compute/mirage (Apache-2.0), Nanbeige4.3-3B (Apache-2.0); the dominant open LLM is Qwen4-35B-A3B (Apache-2.0, image-text-to-text) — [HF API, trending](https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=40)
- Windows on-device: Foundry Local is generally available; version 1.1 added live transcription, embeddings and a Responses API; it ships with Windows ML 2.0; NPU runtimes need Windows 11 Copilot+ hardware (Intel Core Ultra or Snapdragon X; AMD NPUs supported via Foundry Local or Windows ML with ONNX Runtime GenAI) (search summary; pages not opened) — [Microsoft Foundry blog](https://devblogs.microsoft.com/foundry/accelerate-edge-ai-development-with-foundry-local/); [AMD developer article, 2026](https://amd.com/en/developer/resources/technical-articles/2026/ai-model-deployment-using-windows-ml-on-amd-npu.html)
- Google LiteRT handles NPU delegation with GPU/CPU fallback; LiteRT-LM runs LLMs from `.litertlm` files with Qualcomm and MediaTek NPU support (search summary; pages not opened) — [Google Developers Blog](https://developers.googleblog.com/litert-the-universal-framework-for-on-device-ai/); [LiteRT-LM NPU docs](https://developers.google.com/edge/litert/next/litert_lm_npu)

### Inferences
- An 11B full-duplex model is unlikely to fit typical consumer laptops; the cascade (VAD + ASR + small LLM + TTS) remains the practical local design, with open full-duplex as a high-end-GPU option. This is an inference; no hardware requirement was confirmed.

### Gaps
- Hardware requirements for NemotronLabs VoiceChat; whether any open speech-to-speech model runs well on a consumer GPU or NPU.
- ExecuTorch 2026 status; NPU-accelerated speech (ASR/TTS) on Windows beyond Foundry Local's live transcription.
- Model cards were not opened, so release dates and language coverage (including Bengali) of the 2026 models are unverified.

## 7. South Asian AI communities

### Takeaway
Bengali.AI (volunteer research community, Bangladesh) and AI4Bharat (IIT Madras) are the two main sources of open Bengali speech data and models; competition activity continued into 2026 via BUET's DL Sprint 4.0, but current community size figures are dated.

### Cited Findings
- Bengali.AI is described as a non-profit, volunteer-driven community that crowdsources datasets and runs research competitions; one source gives 7,000+ researchers (date of that figure unknown; search summary; page not opened) — [bengaliai.github.io](https://bengaliai.github.io); [The Business Standard](https://www.tbsnews.net/features/panorama/bengaliai-democratising-ai-research-bangla-556458)
- Bengali.AI Speech Recognition competition on Kaggle, July-October 2023, $53,000 prize pool; the earlier handwritten grapheme competition drew 2,623 participants in 2,059 teams (search summary; pages not opened) — [Kaggle discussion](https://kaggle.com/c/bengaliai-speech/discussion/447957); [arXiv 2010.00170](https://arxiv.org/pdf/2010.00170.pdf)
- Bengali.AI and IUTCS ran a regional-dialect datathon on Kaggle in April 2024 (search summary; page not opened) — [The Daily Star](https://www.thedailystar.net/tech-startup/news/bengaliai-and-iutcs-partner-regional-dialect-datathon-3581311)
- Bengali.AI's OOD-Speech benchmark has over 1,100 hours of multi-domain Bengali speech (search summary; page not opened) — [arXiv 2602.14291](https://arxiv.org/abs/2602.14291)
- 2026: DL Sprint 4.0 (BUET CSE Fest 2026, Kaggle) had long-form Bengali ASR and speaker-diarization tracks with a 22-hour hidden test set; related outputs include Bengali-Loop (191 long-form recordings, 158.6 hours) and Lipi-Ghor-882 (882 hours, multi-speaker) (search summary; pages not opened) — [arXiv 2602.14291](https://arxiv.org/abs/2602.14291); [arXiv 2602.23070](https://arxiv.org/abs/2602.23070)
- Bengali.AI models on Hugging Face have modest use: bengaliAI/tugstugi_bengaliai-asr_whisper-medium 3,543 downloads and the regional-dialect variant 3,536 (Apache-2.0), read 2026-12-14 — [HF API, "bengali" search](https://huggingface.co/api/models?search=bengali&sort=downloads&direction=-1&limit=25)
- AI4Bharat's most-downloaded models (read 2026-12-14): indictrans2-en-indic-dist-200M 339,879 (MIT); indic-parler-tts 221,763 (Apache-2.0); indic-conformer-600m-multilingual 198,853 (MIT); IndicF5 62,622 (MIT) — [HF API, ai4bharat](https://huggingface.co/api/models?author=ai4bharat&sort=downloads&direction=-1&limit=20)
- ARTPARK-IISc (Vaani project) publishes Bengali-capable ASR: SraVaani-0.5-live 123,330 downloads (MIT); whisper-medium-vaani-bengali 1,408 (MIT) — [HF API, bn ASR](https://huggingface.co/api/models?filter=bn&pipeline_tag=automatic-speech-recognition&sort=downloads&direction=-1&limit=20)

### Inferences
- Bengali resources exist for dictation-style and long-form ASR and for dialects, but the heavily used models are Indian-led multilingual ones; Bangladesh-specific models are niche by downloads.
- Community Qwen3-ASR Bengali fine-tunes (2026) show local developers are already adapting the newest ASR bases, which is a possible recruiting or collaboration pool.

### Gaps
- Current (2026) size and activity of Bengali.AI; Bangladeshi developer groups (Facebook groups, Discords) and their sizes: not found.
- AI4Bharat community size, and any 2026 AI4Bharat Bengali releases: not found.
- Dataset licences for OOD-Speech, Bengali-Loop and Lipi-Ghor-882 were not checked.
- Whether Bengali.AI was involved in DL Sprint 4.0 was not confirmed.
