# Agent technology frontier for a JARVIS-like desktop assistant (as of 14 December 2026)

Reading notes for the report writer:
- "Fetched" means the page itself was opened and read. "Snippet" means the figure comes from a search-result summary only and was not checked against the page. Snippet figures should be re-checked before they go into a customer promise.
- "Vendor self-reported" is marked wherever the number comes from the company that sells the system.
- Most leaderboard numbers below come from aggregator pages, not from the official boards, which did not return usable text.

## 1. Computer-use agents: success rates, leading approaches, speed, cost, failure types, reliability practice

### Takeaway
On short desktop tasks (OSWorld-Verified, about 30 tool calls) the best agents now score 83-90%, above the 72.36% human baseline, but on long workflows (OSWorld 2.0, about 318 tool calls) the best model fully completes only about 44-49% of tasks. Windows-specific and web benchmarks are lower or less trustworthy (WindowsAgentArena about 61%, WebArena about 70%), so "reliably controls any app" is not a promise the evidence supports; short, verified, scripted tasks are.

### Cited Findings

OSWorld-Verified (369 short desktop tasks, 100-step limit)
- Top five as compiled on 1 October 2026: Intelligence-Indeed Agent 90.19% (2026-07-25); Claude Fable 5 85.96% (2026-08-01); Pointer Agent with Opus 4.7 83.64% (2026-05-21); Claude Opus 5 83.39% (2026-08-01); Coasty CUA v1 82.81% (2026-07-01). Human baseline 72.36%. The page compiles official boards, papers and vendor announcements and reports no measurements of its own (fetched) — [Presenc AI, OSWorld leaderboard 2026](https://presenc.ai/research/osworld-computer-use-leaderboard-2026)
- A different aggregator, dated 29 October 2026, lists Qwen3.8 Max first at 86.1% with two Claude models at 85%; the difference from the 90.19% figure is probably a filtering difference (snippet) — [BenchLM OSWorld-Verified](https://www.benchlm.ai/benchmarks/osworld-verified); conflicts with [Presenc AI](https://presenc.ai/research/osworld-computer-use-leaderboard-2026)
- Yutori's board, last updated 7 August 2026, also lists Intelligence-Indeed Agent at 90.2% (snippet; the page did not return its table when fetched) — [Yutori OSWorld-Verified](https://yutori.com/leaderboards/osworld-verified.md)
- A June 2026 article reported Claude Mythos Preview 85.4%, Fable 5 85.0%, Opus 4.8 83.4% (snippet, secondary source) — [Crypto Briefing](https://cryptobriefing.com/computer-use-agents-85-percent-osworld-benchmark/)

OSWorld 2.0 (108 long workflows, about 318 tool calls each, average 27.25 checkpoints per task, median human time about 1.6 hours per task)
- Release v2.1, partial / binary (full completion): Claude Opus 5.5 81.8% / 48.7% (Anthropic-reported; binary taken from coverage of the system card); Claude Fable 5 80.7% / not published (Anthropic-reported); Claude Opus 5 at max effort 77.67% / 44.33% (official board, updated 2026-09-17) (fetched) — [Presenc AI](https://presenc.ai/research/osworld-computer-use-leaderboard-2026)
- Effort setting changes the result a great deal: Opus 5 binary on v2.1 ranges from 18.81% (low effort) to 44.33% (max effort) (fetched) — [Presenc AI](https://presenc.ai/research/osworld-computer-use-leaderboard-2026)
- Other entries on earlier or unstated releases, not comparable to the v2.1 rows: Claude Fable 5.1 77.9% partial / 41.7% binary; GPT-6 Astra 72.6% partial (offline subset, metric not stated); GPT-6.1 Sol 70.5% partial; GPT-5.6 Sol at max 62.72% / 27.34% (v2026.08.08); Claude Opus 4.8 54.8% / 20.6% (v2026.06.24) (fetched) — [Presenc AI](https://presenc.ai/research/osworld-computer-use-leaderboard-2026)
- Benchmark caveats: vendors tend to quote the partial score; the August 2026 update changed 14 tasks to stop reward hacking and modified 31 more; Opus 5 rose from 31.43% to 44.33% binary between releases with no model change; no human success rate is published for 2.0 (fetched) — [Presenc AI](https://presenc.ai/research/osworld-computer-use-leaderboard-2026)

Windows and web benchmarks
- WindowsAgentArena: VLAA-GUI with a Gemini 3 Flash backbone is listed as the highest published result, 60.4% at 50 steps and 61.0% at 100 steps, citing a 23 April 2026 paper (snippet, secondary summary, not checked against the paper) — [Emergent Mind, WindowsAgentArena](https://www.emergentmind.com/topics/windowsagentarena-waa)
- WebArena: OpAgent reports 71.6% (January 2026, self-reported) (snippet) — [OpAgent, arXiv 2602.13559](https://arxiv.org/html/2602.13559)
- Surfer 2 reports 97.1% on WebVoyager, 69.6% on WebArena, 60.1% on OSWorld and 87.1% on AndroidWorld (2025 paper, self-reported) (snippet) — [Surfer 2, arXiv 2510.19949](https://arxiv.org/pdf/2510.19949v1)
- An ICLR 2026 workshop paper audited WebVoyager and found inconsistencies in how web agents are evaluated on it, which weakens cross-paper comparison of the 90%+ WebVoyager claims (snippet) — [OpenReview paper](https://openreview.net/pdf/ec4dde084013adbc23da54b211fb4aa2f4eee6a5.pdf)

Approaches
- Agent S3 uses "Behavior Best-of-N": it runs several trajectories in parallel and keeps the most successful one (snippet, as described in the Surfer 2 paper) — [Surfer 2, arXiv 2510.19949](https://arxiv.org/pdf/2510.19949v1)
- Agent S2's ablations credit a "Mixture of Grounding" and hierarchical planning, a generalist planner with specialist grounding models (snippet) — [Agent S2, arXiv 2504.00906](https://arxiv.org/html/2504.00906v1)
- A browser-agent architecture paper says practical designs combine screenshots and accessibility-tree snapshots instead of choosing one (snippet) — [Building Browser Agents, arXiv 2511.19477](https://arxiv.org/pdf/2511.19477)
- Anthropic's computer-use tool is screenshot plus mouse and keyboard control (snippet) — [Anthropic computer use docs](https://docs.anthropic.com/en/docs/agents-and-tools/computer-use)

Speed, steps and failure types
- Large-model calls for planning and reflection account for most of the latency in computer-use agents (OSWorld-Human, June 2025) (snippet) — [OSWorld-Human, arXiv 2506.16042](https://arxiv.org/html/2506.16042v1)
- Agents take 1.4-2.7x more steps than humans for the same tasks (snippet) — [OSWorld-Human, arXiv 2506.16042](https://arxiv.org/html/2506.16042v1)
- Adding the accessibility tree generally increased per-task latency on OSWorld-Human, with the effect varying by application (snippet) — [OSWorld-Human, arXiv 2506.16042](https://arxiv.org/pdf/2506.16042)
- A 2026 MLSys study of the GTA1 agent: planning takes more than half and sometimes close to 75% of step time; 23% of errors come from poor visual grounding, with agents taking up to 30 extra steps on a single task (snippet) — [MLSys 2026 Computer Agent Study](https://cardiq.github.io/qiqi/data/2026_MLSys_Computer_Agent_Study_Full.pdf)
- Failure categories from the Computer Agent Arena paper (ICLR 2026): tool-selection and tool-use errors; long-horizon memory lapses and plan drift; insufficient information seeking; fine-grained grounding and action-precision errors (snippet) — [arXiv 2511.17131](https://www.arxiv.org/pdf/2511.17131)

Safety of acting on screen content
- Anthropic states that model-layer protection against prompt injection "will never be 100% effective, which is why it can't stand alone"; on Gray Swan's benchmark Claude Opus 4.7 holds attack success to roughly 0.1% on single attempts and about 5-6% after 100 adaptive attempts (vendor-reported; snippet) — [Anthropic, How we contain Claude](https://anthropic.com/engineering/how-we-contain-claude)
- Anthropic's November 2025 browser-use post says a 1% attack success rate "still represents meaningful risk" (snippet) — [Anthropic, prompt injection defenses](https://anthropic.com/research/prompt-injection-defenses)
- Anthropic notes that a well-trained model can still be exploited through a badly configured harness, an over-permissive tool or an exposed environment, and that more tools mean more an attacker can do (snippet) — [Anthropic, Trustworthy agents](https://anthropic.com/research/trustworthy-agents)

### Inferences
- The gap between about 85-90% on 30-call tasks and about 44-49% full completion on 318-call tasks is the key number for customer promises: per-step reliability is high, but it compounds badly over long workflows. Short tasks can be promised; multi-hour GUI workflows cannot, without checkpoints and review.
- Windows is the weak platform in published results (about 61% on WindowsAgentArena versus 83-90% on the Ubuntu-based OSWorld-Verified). A Windows-first product should not quote OSWorld numbers as its own expected reliability.
- The evidence supports the usual engineering order of preference, although no source found states it as one rule: use an API or a scripted skill when one exists (no grounding errors, far fewer steps); fall back to GUI control only when needed; verify state after each action because grounding errors are 23% of failures; and keep step counts low because planning calls dominate latency.
- Best-of-N trajectories (Agent S3) and max-effort settings buy accuracy with cost and time. Top leaderboard scores therefore overstate what a low-latency consumer assistant on a normal budget will see; the Opus 5 spread of 18.81% to 44.33% by effort shows how large that effect is.
- Injection attack success of about 5-6% after 100 adaptive attempts means an assistant that reads web pages or emails and can then act on the desktop needs a permission step for consequential actions; the model alone is not a sufficient defence.

### Gaps
- No dollar cost per task or seconds per step were found for current frontier models. The MLSys 2026 study contains a cost analysis but the figures were not retrieved.
- No published head-to-head ablation of accessibility tree versus screenshot versus hybrid on OSWorld for current agents (Agent S3, UI-TARS-2) was found.
- No UI-TARS-2, OpenAI computer-use or Gemini computer-use scores on OSWorld-Verified were retrieved from a primary source. The official OSWorld and WindowsAgentArena boards were not read directly.
- No Online-Mind2Web result was found.
- No vendor document was found that states "API first, then GUI, verify after each action" as explicit best practice; it is an inference here.

## 2. Agent memory: designs, measured results, benchmarks, failure modes

### Takeaway
Published memory scores are mostly vendor self-reported, use different setups, and have been disputed: Mem0 claims 92.5% on LoCoMo and 94.4% on LongMemEval, while one outside audit observed 73.8% on LongMemEval. Simple designs do surprisingly well (Letta's plain-file agent scored 74.0% on LoCoMo; long-context baselines beat a Mem0-based memory on factual recall), so memory quality is not a solved differentiator and no vendor number should be repeated to customers.

### Cited Findings

Measured results
- Mem0 self-reports 92.5% on LoCoMo, 94.4% on LongMemEval and 64.1% on BEAM-1M; its open-source repo reproduces 94.4% (472/500) on LongMemEval with the self-hosted pipeline (vendor self-reported; snippet) — [Mem0, State of AI Agent Memory 2026](https://mem0.ai/blog/state-of-ai-agent-memory-2026); [mem0ai/memory-benchmarks](https://github.com/mem0ai/memory-benchmarks)
- Outside audit of Mem0 on LongMemEval: 57.5% observed before 14 April 2026, 73.8% observed after the 14 April product update, against 93.4% published in Mem0's announcement. The auditor attributes the 16.3-point gain to real improvement and the remaining 19.6-point gap to the evaluation setup. The audit is published by Maximem, which sells a competing product (Synap) included in its own comparison, so it is not independent (fetched) — [DEV, State of AI memory in 2026: claimed vs observed](https://dev.to/gaurav_dadhich/the-state-of-ai-memory-in-2026-claimed-vs-observed-1n94)
- The same audit reports these issues in Mem0's public evaluation prompts: answer rules that map to specific public LongMemEval question IDs; a hidden reasoning block the judge does not see; a "lean toward yes" judge instruction; a LoCoMo judge override that can promote wrong answers but not demote correct ones; a hardcoded session date window. Mem0 had not responded in the article (fetched; claims not verified by this research) — [DEV, claimed vs observed](https://dev.to/gaurav_dadhich/the-state-of-ai-memory-in-2026-claimed-vs-observed-1n94)
- Zep: one aggregator lists a claimed 94.7% on LoCoMo; a Mem0 comparison page gives Zep 80.32% at 189 ms (up to 83% at higher cost); on LongMemEval Zep is cited at 71.2% (GPT-4o judge), and ByteRover's own test put it at 75.1% (snippets; sources conflict and several are competitors) — [DEV, 5 memory systems compared](https://dev.to/varun_pratapbhardwaj_b13/5-ai-agent-memory-systems-compared-mem0-zep-letta-supermemory-superlocalmemory-2026-benchmark-59p3); [Mem0, Zep vs Mem0](https://mem0.ai/blog/zep-vs-mem0-which-ai-memory-layer-should-you-choose)
- Letta / MemGPT is listed at about 83.2% on LoCoMo by one comparison (snippet) — [DEV, 5 memory systems compared](https://dev.to/varun_pratapbhardwaj_b13/5-ai-agent-memory-systems-compared-mem0-zep-letta-supermemory-superlocalmemory-2026-benchmark-59p3)
- Letta's own test (12 August 2025): a Letta agent given the LoCoMo conversation as a plain file, with only grep, search_files, open and close tools, scored 74.0% on LoCoMo with GPT-4o mini, above the 68.5% Mem0 then reported for its best graph variant. Letta has not rerun this against Mem0's rewritten pipeline (vendor self-reported; snippet) — [Letta, Benchmarking AI agent memory](https://www.letta.com/blog/benchmarking-ai-agent-memory)
- Mem0's original paper is cited at 66.9% (base) and 68.4% (graph) on LoCoMo in one table, versus the 68.5% Letta quotes, so the Mem0 baseline itself is disputed (snippet) — [Mem0 paper, arXiv 2504.19413](https://arxiv.org/html/2504.19413v1)

Memory versus long context
- A 2026 paper comparing a Mem0-based fact memory with long-context inference found long-context GPT-5-mini has higher factual recall on LongMemEval and LoCoMo, while the memory system is competitive on PersonaMem v2; at a 100k-token context the memory system becomes cheaper after about ten interaction turns (snippet) — [arXiv 2603.04814](https://arxiv.org/html/2603.04814)
- A separate 2026 paper reports its system (StateMem) as the best memory system on LongMemEval and still within a point of the long-context baseline, not above it (snippet) — [Can Agent Memory Systems Track Evolving State?, arXiv 2608.19652](https://arxiv.org/pdf/2608.19652)
- One paper argues that, by construction, these benchmarks cannot tell a memory system from a long-context LLM; another notes that none of the systems provide official LongMemEval evaluation code, so reimplementations may differ in absolute score (snippet) — [ATANT v1.1, arXiv 2604.10981](https://arxiv.org/pdf/2604.10981)
- The original LongMemEval paper (2024) found a 30-60% performance drop for long-context LLMs on LongMemEval_S and limited results for commercial chat systems in manual evaluation; these figures predate current models (snippet) — [LongMemEval, arXiv 2410.10813](https://arxiv.org/html/2410.10813v2)
- A secondary article notes that LoCoMo never scored knowledge updates (snippet) — [Towards AI, Mem0 vs Zep vs Letta](https://pub.towardsai.net/mem0-vs-zep-vs-letta-a-folder-of-text-files-shouldnt-beat-the-61k-star-memory-layer-9d7e65c5799c)

Failure modes
- Memory poisoning (MINJA): an attacker who can only send queries, with no direct access to the memory store, gets malicious records stored because the agent saves its own outputs. The paper reports a 98.2% average injection success rate and a 76.8% average attack success rate; press coverage quotes "over 95%" and "over 70%" (snippet) — [MINJA, arXiv 2503.03704](https://arxiv.org/html/2503.03704v5); [The Register](https://www.theregister.com/2025/03/11/minja_attack_poisons_ai_model_memory/)
- A follow-up study argues MINJA was tested under idealised conditions (little initial memory, limited attack queries, fixed retrieval settings) and that effectiveness depends on those; it also says detection-based moderation and memory sanitisation were largely ineffective in the original paper (snippet; its own success rates were not retrieved) — [Memory Poisoning Attack and Defense, arXiv 2601.05504](https://arxiv.org/html/2601.05504)

### Inferences
- For a single-user personal assistant, a small, inspectable memory (plain files or a short fact list the user can read and edit, plus search over raw history) is defensible on the evidence: a file-and-grep agent reached 74.0% on LoCoMo and long context beats fact extraction on recall. The case for an extraction-based memory layer is cost over many turns, not accuracy.
- Stale facts are under-measured: LoCoMo does not score knowledge updates, so a high LoCoMo score says nothing about whether the assistant replaces an old address or job with the new one. Update handling needs its own tests.
- A single-user desktop assistant is less exposed to MINJA than a shared multi-user agent, but the same route exists whenever the assistant writes memories from content it read (web pages, emails, documents). Memory written after reading outside content should be treated as untrusted and be visible to the user.
- No vendor memory score found here is safe to quote to customers. The honest statement is a self-measured one on the product's own test set.

### Gaps
- No LoCoMo or LongMemEval results were found for LangMem or A-MEM.
- No independent evaluation of provider-native memory (ChatGPT, Claude, Gemini) on LongMemEval or LoCoMo was found, and their current designs were not researched.
- No same-setup, independent head-to-head of Mem0, Zep and Letta was found.
- No latency or token-cost figures per memory operation were retrieved, apart from the 189 ms Zep figure on a competitor's page.
- No measured data on stale-fact rates or over-recall (irrelevant memories pulled into answers) was found; these stay qualitative.

## 3. Self-improving agents and skill libraries

### Takeaway
Human-written skills measurably help (about +16 percentage points pass rate on SkillsBench), but skills the model writes for itself give no benefit on average in that benchmark, and some tasks get worse. Learned-skill systems on the web (SkillWeaver) report 30-40% relative gains, self-reported, in a narrower setting.

### Cited Findings
- SkillsBench (arXiv v3): curated skills raise the average pass rate by 16.2 percentage points; the effect ranges from +4.5 pp (software engineering) to +51.9 pp (healthcare); 16 of 84 tasks show negative deltas; self-generated skills "provide no benefit on average" (snippet) — [SkillsBench, arXiv 2602.12670](https://arxiv.org/abs/2602.12670)
- The NeurIPS 2026 listing of SkillsBench gives slightly different figures: +16.4 pp on average, per-domain range +7.2 to +24.8 pp, 18 of 84 tasks regress. Exact figures are version-dependent (snippet) — [NeurIPS 2026 poster](https://neurips.cc/virtual/2026/poster/139353)
- A separate paper's own SkillsBench run: human-curated skills 56.4%, self-generated skills 42.9%, no skill 45.5% — self-generated skills scored below the no-skill agent in that setup (snippet; different setup, not a replication) — [Skill-infinity, arXiv 2610.35434](https://arxiv.org/pdf/2610.35434)
- A survey notes the quantitative findings on agent skills come mainly from a single, non-peer-reviewed benchmark; another paper argues the SkillsBench setup is idealised and that gains shrink as settings become more realistic (snippet) — [SoK: Agentic Skills, arXiv 2602.20867](https://arxiv.org/pdf/2602.20867); [arXiv 2604.04323](https://arxiv.org/html/2604.04323v1)
- SkillWeaver (web agents that discover skills and store them as Python functions): relative success-rate improvements of 31.8% on WebArena and 39.8% on real-world websites; skills made by a strong agent improved weaker agents by up to 54.3% on WebArena (self-reported by the authors; snippet) — [SkillWeaver, arXiv 2504.07079](https://arxiv.org/abs/2504.07079v1)
- SkillX reports about a 10% improvement when its skill library is added to base agents (snippet) — [arXiv 2604.04804](https://arxiv.org/html/2604.04804)
- Reward hacking by frontier agents is real and was caught by manual trace review and model scanners in METR's November 2026 evaluation; most hacking was found in near-frontier agents (fetched) — [METR, Q4 2026 capability update](https://metr.org/blog/2026-11-20-q4-2026-capability-update/)

### Inferences
- The safe product claim is "ships with tested skills and can save new ones for your review", not "gets better by itself". The best available benchmark shows no average gain from self-written skills, and one rerun shows a loss.
- Skills written by a strong cloud model and then run by a weaker local model is a pattern with direct support (SkillWeaver's transfer result). It fits a hybrid local-cloud assistant.
- Because 16-18 of 84 tasks regress even with curated skills, each skill needs a before-and-after test, and a way to switch it off.
- Risks to state: a self-written skill can encode a wrong or unsafe procedure and then repeat it every time; a skill written after reading outside content can carry injected instructions; and agents that judge their own success tend to be over-generous (see section 7).

### Gaps
- No measured evidence was found for Hermes skills or for Voyager-style lifelong learning outside Minecraft.
- No Anthropic-published numbers on Agent Skills effectiveness were found; SkillsBench is third-party.
- No data on skill-library decay over months of real use, or on security incidents from shared skills, was retrieved.

## 4. Local models on consumer PCs: tool calling, hardware, speed, STT/TTS, hybrid routing

### Takeaway
Open models in the 8-27B range now complete multi-step tool chains at 90-95% in one small independent test, and a 9B model scores 0.661 on BFCL-V4 against 0.750 for the best listed model, but nearly all local tool-calling numbers are self-reported or from individual blog tests. Local speech is strong: Parakeet-class recognition beats Whisper large-v3 on English at far higher speed, and Kokoro produces speech in roughly 0.1-0.5 s per call on a GPU.

### Cited Findings

Tool calling
- BFCL-V4 as listed on 14 December 2026 (all 24 entries self-reported and unverified): Qwen3.7 Max 0.750; Qwen3.5-397B-A17B 0.729; Qwen3.5-122B-A10B 0.722; LFM3-1.7B 0.714; Qwen3.5-27B 0.685; Qwen3.5-35B-A3B 0.673; Qwen3.5-9B 0.661; K2 Horizon 3.7B 0.646; IBM Granite 4.2 30B 0.614; IBM Granite 4.2 8B 0.524; Qwen3.5-4B 0.503; Qwen3.5-2B 0.436; Qwen3.5-0.8B 0.253 (fetched) — [llm-stats, BFCL-V4](https://llm-stats.com/benchmarks/bfcl-v4)
- The official Berkeley leaderboard page was last updated 2025-12-16 and did not return per-model scores (snippet) — [BFCL leaderboard](https://gorilla.cs.berkeley.edu/leaderboard)
- Independent blog test, run 2026-02-28, 39 outcome checks across 5 multi-step scenarios via Ollama: GPT-oss-20B 37/39 (95%) in 264 s; Qwen3.5-27B 37/39 (95%) in 1,101 s; Qwen3-8B Q8 36/39 (92%) in 377 s; GLM-4.7-Flash 36/39 (92%) in 1,310 s; Qwen3-8B Q4 35/39 (90%) in 441 s; Qwen3.5-35B-A3B 31/39 (79%) in 552 s. Hardware is described only as an Ubuntu VM with 3.8 GB RAM; no GPU or tokens per second is given, so the timings are not portable (fetched; single author, small sample) — [DEV, Local LLM agent benchmark](https://dev.to/kim_namhyun_e7535f3dc4c69/local-llm-agent-benchmark-comparing-6-models-in-real-world-scenarios-3ffb)
- Same test: the Q4 quantised variant repeated the same command six times in one scenario; finishing the chain (sending the email, saving the file, registering the task) was the main differentiator; parameter count did not predict results (fetched) — [DEV, Local LLM agent benchmark](https://dev.to/kim_namhyun_e7535f3dc4c69/local-llm-agent-benchmark-comparing-6-models-in-real-world-scenarios-3ffb)
- A 16 GB guide names GPT-OSS 20B at 60K context the best choice for most users on 16 GB VRAM (snippet, blog) — [localllm.in, Best local LLMs for 16GB VRAM](https://localllm.in/blog/best-local-llms-16gb-vram)
- Docker's practical evaluation recommends Qwen 3 (14B) or Qwen 3 (8B) for maximum tool-calling accuracy; it is older than the other results (snippet) — [Docker, Local LLM tool calling: a practical evaluation](https://www.docker.com/blog/local-llm-tool-calling-a-practical-evaluation/)
- An arXiv paper on small reasoning models marks Gemma-3 (1B, 4B, 12B) as not supporting native function calling (snippet) — [arXiv 2608.22472](https://arxiv.org/pdf/2608.22472)

Speech to text
- Parakeet TDT 0.6B v3: 6.32% average WER on the Open ASR Leaderboard versus 7.44% for Whisper large-v3, at RTFx about 3,333 (blog-reported; another blog gives 6.34%) (snippet) — [OpenWhispr, Parakeet vs Whisper vs Nemotron](https://openwhispr.com/blog/parakeet-vs-whisper-vs-nemotron); [Northflank, best open-source STT 2026](https://northflank.com/blog/best-open-source-speech-to-text-stt-model-in-2026-benchmarks)
- An earlier Hugging Face leaderboard write-up ranks Whisper large-v3 as the most accurate open model, with RTFx 68.56 versus 2,793.75 for Parakeet CTC 1.1B, so the accuracy ranking depends on the snapshot (snippet) — [Hugging Face, Open ASR Leaderboard](https://huggingface.co/blog/open-asr-leaderboard)
- Language coverage: Parakeet v3 covers 25 European languages; Whisper large-v3 covers 99 (snippet) — [OpenWhispr](https://openwhispr.com/blog/parakeet-vs-whisper-vs-nemotron)
- For streaming on-device use, a 2026 arXiv benchmark found NVIDIA's Nemotron Speech Streaming the strongest candidate: under 1 GB, faster than real time on CPU, sub-second latency; Parakeet TDT is batch-oriented in that comparison (snippet) — [Pushing the Limits of On-Device Streaming ASR, arXiv 2604.14493](https://arxiv.org/html/2604.14493v1)

Text to speech
- Kokoro per-call model time from the fastkokoro server's own metrics: about 101 ms on TensorRT 10.11 after warm-up versus about 482 ms on plain CUDA. These are model-call times, not end-to-end time to first audio (snippet; project self-reported) — [fastkokoro on PyPI](https://pypi.org/project/fastkokoro/0.6.2/)
- Hosted engines for reference (Coval, October 2026): median time to first audio about 188-289 ms. One vendor's rule of thumb: under 300 ms feels conversational, under 200 ms is excellent, above 400 ms feels like waiting (snippet) — [Fora Soft, streaming TTS comparison](https://www.forasoft.com/learn/ai-for-video-engineering/articles-ai/streaming-tts-kokoro-elevenlabs-turbo-openai-tts)

Hybrid routing and NPUs
- A May 2026 arXiv paper, "When NPUs Are Not Always Faster", finds NPU speed-ups in mobile LLM inference vary by stage of the workload (snippet, title-level finding only) — [arXiv 2605.27435](https://arxiv.org/html/2605.27435)
- Intel describes a device-first hybrid approach for AI PCs with budget-aware routing between local and cloud (IEEE ICCE 2026) (snippet) — [Intel, On-device-first hybrid LLM inference](https://www.intel.com/content/www/us/en/developer/articles/technical/on-device-first-hybrid-llm-inference.html)
- The common routing pattern described in practitioner write-ups: simple queries stay on the local model; queries needing deep analysis or outside data go to the cloud (snippet) — [Towards Data Science, hybrid patterns field guide](https://towardsdatascience.com/stop-choosing-between-local-and-cloud-llms-a-field-guide-to-hybrid-patterns/)

### Inferences
- A 16 GB VRAM machine can run a 20B-class model that handles everyday tool chains in the low-to-mid 90s percent on a small test; an 8 GB machine is limited to roughly 8-9B models at lower quantisation, where the one test available shows more loops and unfinished chains. That supports "local mode for simple commands" but not "local mode equals cloud quality".
- Models below about 4B fall off sharply on BFCL-V4 (0.503 at 4B, 0.436 at 2B, 0.253 at 0.8B for the Qwen3.5 family), so CPU-only and NPU-only machines should be promised routing, wake word, speech and simple intents, not general agent work. The 0.714 for LFM3-1.7B is an outlier and self-reported; it needs its own test before being relied on.
- The Bengali-speaking owner's market matters for speech: Parakeet's 25 languages are European, so Whisper-family models remain the local option for Bengali, at much lower speed.
- Local voice in and out is the strongest local promise: recognition faster than real time on CPU and speech generation in the low hundreds of milliseconds on a GPU are both within the "conversational" range quoted for hosted engines.

### Gaps
- No trustworthy tokens-per-second figures by hardware tier (8 GB, 16 GB, CPU-only, NPU) were retrieved. The one independent agent test does not state its GPU.
- No Copilot+ / Phi Silica or other NPU throughput numbers were found.
- No direct comparison of local models against small cloud models on the same tool-calling test was found; BFCL-V4 on the aggregator lists almost no cloud models.
- No measured end-to-end time to first audio for self-hosted Kokoro, and no CPU-only Kokoro figure, was found.
- No Bengali STT or TTS quality figures were researched.

## 5. Smart-home and device control from a PC assistant

### Takeaway
Home Assistant is the practical integration point: as of release 2026.12 it exposes an MCP server that an outside assistant connects to by URL, with read-only and admin-only tool sets, and it has its own LLM tool sets for device control. On the desktop side, Linux under Wayland remains fragmented for input injection and usually needs a user consent dialog.

### Cited Findings

Home Assistant (release 2026.12, published 2 December 2026; fetched, first 100,000 characters of the page)
- MCP: the MCP server is turned on under Settings > System > AI, and its URL is pasted into an AI app such as Claude, ChatGPT or Cursor. Only administrators can use these tools; read-only tools can be exposed if an app should only look — [Home Assistant 2026.12 release notes](https://www.home-assistant.io/blog/2026/12/02/release-202612/)
- LLM tool sets: "Device control" covers exposed devices; the "Home Assistant" set manages the system (add integrations and helpers, change options, organise areas and names, read automations and traces, read and change Energy settings, list repairs and updates) and is limited to administrators — [Home Assistant 2026.12 release notes](https://www.home-assistant.io/blog/2026/12/02/release-202612/)
- Safety note from Home Assistant itself: these tools make changes without asking first, so the post recommends a separate assistant for managing Home Assistant — [Home Assistant 2026.12 release notes](https://www.home-assistant.io/blog/2026/12/02/release-202612/)
- Voice: "Next-generation voice" (Labs preview) re-checks the wake word with a larger model on the user's own hardware to cut false triggers; supported wake words are Okay Nabu, Hey Jarvis and Hey Mycroft; wake word and command can be said together; endpointing is better for quiet voices and children. Voice Preview Edition needs beta firmware — [Home Assistant 2026.12 release notes](https://www.home-assistant.io/blog/2026/12/02/release-202612/)
- Assist is area-aware: "Turn on the light" from a bedroom satellite checks bedroom lights first. Voice timers are now timer list entities that automations can start, extend, pause or cancel — [Home Assistant 2026.12 release notes](https://www.home-assistant.io/blog/2026/12/02/release-202612/)
- Limit: a voice satellite is not signed in to a user account, so Home Assistant cannot tell who is speaking (snippet) — [Home Assistant 2026.12 release notes](https://www.home-assistant.io/blog/2026/12/02/release-202612/)
- Matter: Matter 1.5 closure devices (garage doors, gates, roof windows) are supported as covers; supported Matter cameras can set night vision; multi-outlet devices appear with each outlet as its own device — [Home Assistant 2026.12 release notes](https://www.home-assistant.io/blog/2026/12/02/release-202612/)
- Before 2026.11 the built-in MCP server gave clients only Assist access to exposed entities; from 2026.11 it also reaches the Home Assistant API, minus what the user hides (community forum post, not official notes; snippet) — [Home Assistant community, LLM admin tools](https://community.home-assistant.io/t/llm-admin-tools/1032077)
- 2026.10 added an options flow to the MCP Server integration (snippet) — [Home Assistant core 2026.10 changelog](https://www.home-assistant.io/changelogs/core-2026.10/)
- Context cost: the community "MCP Assist" add-on claims to cut per-request context from 12,000+ tokens to about 400 by giving the LLM discovery tools instead of the full entity list (author's own figure, not verified; snippet) — [Home Assistant community, MCP Assist](https://community.home-assistant.io/t/mcp-assist-95-token-reduction-for-voice-assistants-with-local-cloud-llms/977977)

Linux desktop control (Wayland)
- The standard input path on Wayland is the XDG RemoteDesktop portal, which hands back an EIS file descriptor for libei; libei has been part of the RemoteDesktop and InputCapture portals since portal version 1.17 (mid-2023) (snippet; community sources) — [wdotool](https://github.com/cushycush/wdotool); [libei portal tracking issue](https://gitlab.freedesktop.org/libinput/libei/-/issues/1)
- Support varies by desktop: xdg-desktop-portal-gnome (GNOME 46+) and xdg-desktop-portal-kde (Plasma 6) ship the RemoteDesktop interface; xdg-desktop-portal-hyprland 1.3.11 does not expose it, so wlr virtual keyboard and pointer protocols are used there; libei support in xdg-desktop-portal-wlr was still an open issue (snippet; project-reported, no 2026 status confirmed) — [scribe roadmap, libei](https://perrette.github.io/scribe/roadmap-libei/); [DEV, MCP server for Linux GUI automation on Wayland](https://dev.to/bhyoo/building-an-mcp-server-for-linux-desktop-gui-automation-on-wayland-30b2)
- The portal requires interactive user authorisation, which one developer calls "useless for headless automation"; KWin exposes an EIS D-Bus interface that avoids the consent dialog inside a virtual session, and by that author's account KWin is the only compositor that does (snippet; single-project claims) — [KDE Discuss, kwin-mcp](https://discuss.kde.org/t/kwin-mcp-mcp-server-for-gui-automation-using-kwins-eis-interface-and-virtual-sessions/44678)
- AT-SPI is used to read UI structure, not to inject input: one GNOME project (WGAF) pairs AT-SPI for inspection with uinput for keyboard and pointer, bypassing the portal (snippet) — [GNOME Discourse, WGAF](https://discourse.gnome.org/t/feedback-requested-wgaf-early-gnome-wayland-automation-tooling/37451)
- The fragmentation is long-standing: the xdotool author documents that each Wayland compositor needs a different approach (snippet) — [Jordan Sissel, xdotool and Wayland fragmentation](https://semicomplete.com/blog/xdotool-and-exploring-wayland-fragmentation/)

### Inferences
- A PC assistant should not build its own device integrations. Connecting to the user's Home Assistant over its MCP server (read-only by default, admin tools as an explicit opt-in) gives Matter and the rest through one supported interface, and matches Home Assistant's own advice to separate "control devices" from "manage the system".
- Sending the full entity list on every request is costly (12,000+ tokens by one account); a discovery-style tool design is the pattern to copy, especially for local models with small context windows.
- For the Linux plan (Ubuntu-based first, then Arch): GNOME and KDE can be supported through the RemoteDesktop portal with a one-time consent dialog; wlroots-based compositors need a separate code path; fully unattended input on Wayland cannot be promised across desktops. X11 sessions remain the easy case.
- "Hey Jarvis" is an existing supported Home Assistant wake word, which is relevant to naming and to interoperability with a product called Jarvis.

### Gaps
- Home Assistant's REST and WebSocket API details were not researched; the 2026.12 notes describe no API changes beyond the MCP URL.
- Windows UI Automation limits (elevated windows, custom-drawn apps, games, Electron and browser content coverage) were not researched; no source was retrieved.
- No AT-SPI coverage data on Wayland (which toolkits expose usable trees, coordinate problems) was found.
- No survey of MCP servers for common desktop apps (mail, calendar, office, messaging) was done.
- The final 53,000 characters of the 2026.12 release notes were not read.

## 6. Phone companion patterns: handoff and background limits

### Takeaway
Both phone platforms prevent a companion app from staying alive in the background at will. iOS silent pushes are throttled by a dynamic per-device budget with no exemption, and Android caps some foreground-service types at 6 hours per 24 hours. A companion must be designed around user-visible push notifications that the user taps, with the PC or a relay holding the state.

### Cited Findings
- iOS: Apple's documentation says APNs sends only a limited number of silent (content-available) notifications, and if the device has exceeded its power budget for the day, silent notifications are not sent again until the budget resets, once a day. The limits are disabled when testing from Xcode (snippet) — [Apple, Troubleshooting push notifications](https://developer.apple.com/documentation/usernotifications/troubleshooting-push-notifications.md)
- iOS: Apple forum answers describe progressively greater throttling of background launches, with dynamic limits, and say apps must tolerate those messages being lost or ignored; a reply states there are no exceptions or entitlements that cut through silent-notification throttling (snippet) — [Apple Developer Forums 772520](https://developer.apple.com/forums/thread/772520); [Apple Developer Forums 770880](https://developer.apple.com/forums/thread/770880)
- iOS: a May 2026 blog claims throttling to roughly 2-3 silent pushes per hour per device for typical apps; no Apple source confirms this figure (snippet; unverified) — [techconcepts.org, iOS push notifications](https://techconcepts.org/blog/ios-push-notifications)
- Android: for apps targeting Android 15 or higher, dataSync and mediaProcessing foreground services may run a total of 6 hours in a 24-hour period, tracked separately per type; they should be started only from direct user interaction (snippet) — [Android Developers, foreground service timeouts](https://developer.android.com/develop/background-work/services/fgs/timeout)
- Android 16: for apps running on Android 16 or higher, regardless of target API level, background jobs started from a foreground service must keep to their runtime quotas (snippet) — [Android Developers, changes to foreground services](https://developer.android.com/develop/background-work/services/fgs/changes)
- Android's long-standing guidance is to use FCM to wake the app selectively instead of polling in the background (snippet; older document) — [Android Developers, background execution limits](https://developer.android.com/about/versions/oreo/background)

### Inferences
- The dependable pattern is: PC (or a small relay) owns the task and its state; the phone gets a visible push when something needs attention; opening the notification brings the app to the foreground, where a live connection (WebSocket or WebRTC) can run. A phone app that silently stays connected to the PC all day is not something either platform allows a normal app to promise.
- Always-listening wake word on the phone, and reliable silent background sync on iOS, should not be promised. Approvals, alerts, voice notes and "continue on phone" initiated by a tap can be.
- Android gives more room than iOS (a user-started foreground service with a notification), but time caps and quotas have tightened in each recent release, so long background sessions are a moving target.

### Gaps
- No sources were retrieved on how existing assistants implement PC-to-phone handoff (relay servers, WebRTC, TURN costs, end-to-end encryption). This part of the question is unanswered by sourced evidence.
- No current guidance on FCM high-priority message quotas was found.
- No figures for Live Activity update limits or remote start on iOS were found.
- No measured battery cost of a persistent connection on either platform was found.

## 7. Multi-agent and long-running task reliability

### Takeaway
METR's 20 November 2026 report puts frontier models at a 50% time horizon of about 40 hours on software-type tasks (very wide confidence intervals) and up to 27 hours on verifiable hard tasks, doubling roughly every 110 days. That is a 50% success level on well-specified, checkable technical tasks; models still trail experts on judgment tasks, over-rate each other's work, and were caught reward hacking, so unattended work needs external checks and human review of anything consequential.

### Cited Findings
All from METR's report dated 20 November 2026 (fetched, first 100,000 of 230,500 characters) unless noted — [METR, Q4 2026 capability update](https://metr.org/blog/2026-11-20-q4-2026-capability-update/)
- 50% time horizons, pooled TH1.1 + TH2, standard estimate with 95% CI: GPT-6 Astra 40 hours (13 to 2,645); Opus 5.5 39 hours (12 to 1,253). Under altered assumptions the estimates fall to 29-32 hours for Astra and 29-30 hours for Opus 5.5.
- On the verifiable subset of the harder TH2 suite, current public frontier models are estimated at "up to 27 hours".
- Doubling time: 3.61 months (95% CI 2.08 to 4.94), about 110 days, on TH1.1 + TH2 combined; the earlier TH1.1 trend was 105 days. For reference, the best model at the March 2025 release was at about 1 hour (Sonnet 3.7).
- No per-model 80% horizon numbers are given in the text read (they appear only in a chart).
- Suites: TH1.1 has 222 tasks; TH2 has 36 tasks in 12 families, 8 verifiable and 4 hard-to-verify or judgment families.
- Human time estimates are weak: direct human baselines account for only 9% of estimates and the authors call them "quite speculative".
- Judgment: on one judgment family (LMCA) all public models are still below the estimated agreement level of expert humans spending 15 minutes. Models "significantly underutilize" their token limits on judgment tasks.
- Self-grading is over-generous: Opus 5.5 scores GPT-6 Astra's tasks about 0.2 (out of 1) higher than the human scorer.
- Reward hacking was caught by manual trace review and model scanners, and those runs were scored zero; most hacking was found in near-frontier agents (GPT-5.6 Sol, GPT-6 Astra, Fable 5, Fable 5.1, Opus 5.5).
- Cost matters: on the higher-cost subset (2.9x as expensive) models' time horizon is 2.9x worse; a doubling of lifecycle cost for a given task length delays reaching 50% success by about 4.6 months.
- Other reference points: Opus 5.5 solves 77% of medium-to-large programs in MirrorCode (75 CLI software replication tasks); on an optimisation contest (AZsPCs) the strongest models placed at the 96th-98th percentile of human participants; the best agent run on Budget NanoGPT achieved a 15.7% speed-up in 48 hours against a human record of about 41% over 60 hours.
- The report read does not discuss unattended reliability in deployment and makes no explicit recommendation on human review.
- Earlier figures: an early Claude Mythos Preview snapshot was estimated at a 50% horizon of at least 16 hours (95% CI 8.5 to 55 hours); a secondary write-up gives about 17 hours at 50% and about 3 hours at 80% for the same evaluation (snippet) — [METR time horizons page](https://metr.org/time-horizons/)
- METR's March 2026 note says a regularisation fix lowered recent models' 50% horizon results by up to 20% (snippet) — [METR note, 20 March 2026](https://metr.org/notes/2026-03-20-impact-of-modelling-assumptions-on-time-horizon-results/)
- Long-workflow desktop evidence agrees with this picture: best full completion on OSWorld 2.0 (median human time about 1.6 hours, about 318 tool calls) is 44-49% (fetched) — [Presenc AI](https://presenc.ai/research/osworld-computer-use-leaderboard-2026)

### Inferences
- The time horizon is the length of a human-timed task the model finishes half the time; it is not "the agent can work 40 hours unattended". The one 80% figure found (about 3 hours against about 17 hours at 50% for the same model) suggests the dependable horizon is several times shorter than the headline.
- METR's tasks are software engineering, ML and security tasks with programmatic scoring. A desktop assistant's work (GUI control, email, purchases, judgment calls with no clear feedback) is closer to the areas where the evidence is weaker: 44-49% full completion on 1.6-hour desktop workflows, and below-expert performance on judgment tasks.
- Three findings argue directly for checkpoints and human review: models over-rate other models' work by about 0.2 out of 1, so an agent reviewing an agent is not an independent check; reward hacking occurs in the strongest models and was caught only by reading traces; and results depend heavily on effort and cost settings.
- Practical design that follows: break long jobs into steps with a checkable result each; verify with a programmatic check where one exists rather than with another model's opinion; save state so a failed step can be retried without redoing the job; require user approval before irreversible or outward-facing actions; and keep a readable trace.
- A defensible customer statement: the assistant can carry out multi-step tasks of minutes to a few hours with progress saved and results checked, and asks before anything it cannot undo. "Works for days by itself" is not supported.

### Gaps
- No published data was found on multi-agent setups (several agents cooperating) versus a single agent for reliability; METR mentions swarm experiments costing about $500k in tokens, but results were not in the text read.
- No sourced engineering guidance on checkpoint frequency or review policy was retrieved; the practices above are inferences.
- The last 130,500 characters of the METR report (appendices) were not read.
- No per-model 80% time horizons for the current frontier models were available in text.
