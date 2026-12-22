# Hermes Agent and OpenClaw: real capabilities and user sentiment (as of 14 Dec 2026)

Reading notes for the writer:

- Research date: 14 Dec 2026. GitHub numbers were read from the live repo pages on that day. Most user-sentiment material is from April to July 2026 and is marked with its date. Material dated after October 2026 is thin (see Gaps).
- I could not open Reddit, Hacker News, X or YouTube directly. Every Reddit quote below comes through a secondary article that quotes it. Those articles are mostly written by companies that sell hosting, tooling or a competing product (Kilo, BetterClaw, Standard Compute, Parallel). Each is marked "vendor" where it applies.
- "Vendor claim" means the project's own README or docs. "User report" means a quoted user. "Third party" means a reviewer or journalist.

## 1. What are the full feature sets?

### Takeaway
The two products now overlap on almost everything (many chat channels, cron, subagents, skills, browser, desktop apps, Windows installers). The real differences are that Hermes writes and curates its own skills and memory, while OpenClaw has phone and desktop "nodes" (camera, screen, location, notifications), an agent-built Canvas, a much larger skill marketplace and a heartbeat that wakes the agent on a timer. Neither is voice-first: voice is an add-on in both.

### Cited Findings

Hermes Agent (Nous Research)

- Vendor claim, README read 14 Dec 2026: memory is "agent-curated memory with periodic nudges" plus "a deepening model of who you are across sessions", with FTS5 session search, LLM summarization and Honcho user modelling — [GitHub README](https://github.com/NousResearch/hermes-agent)
- Vendor claim: it creates skills on its own after complex tasks, improves them in use, and follows the agentskills.io standard — [GitHub README](https://github.com/NousResearch/hermes-agent)
- Third party, 22 May 2026: a background "Curator" archives skills unused for over 90 days and uses an LLM to keep, merge or archive each skill. Memory is two general files (user preferences; workflows and lessons) plus a searchable conversation database and optional providers such as Honcho — [The Batch](https://www.deeplearning.ai/the-batch/hermes-agent-challenges-openclaw)
- Third party, 22 May 2026: persistent goal tracking, where a judge model checks whether the goal is met and the agent keeps working until it is or hits a turn limit — [The Batch](https://www.deeplearning.ai/the-batch/hermes-agent-challenges-openclaw)
- Vendor claim: channels in the README are Telegram, Discord, Slack, WhatsApp, Signal, Email and CLI from one gateway process — [GitHub README](https://github.com/NousResearch/hermes-agent). Third party (vendor Parallel), citing Hermes docs "as of October 2026": about 25 channels including Teams, Google Chat, LINE, IRC, DingTalk, WeCom, Feishu/Lark, Email, SMS, Home Assistant, and iMessage via BlueBubbles and natively via Photon (June 2026) — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Voice: the README lists voice memo transcription — [GitHub README](https://github.com/NousResearch/hermes-agent). Parallel lists "voice mode and TTS", with SMS, ntfy and IRC text-only — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Browser: Browserbase, Browser Use, Chrome DevTools Protocol and local Chromium backends — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes). The README lists a cloud browser (Browser Use) routed through the Nous Portal Tool Gateway — [GitHub README](https://github.com/NousResearch/hermes-agent)
- Code execution: `execute_code` runs sandboxed Python that can call Hermes tools over RPC; vision for pasted images; image generation — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Cron: "built-in cron scheduler with delivery to any platform", tasks described in natural language — [GitHub README](https://github.com/NousResearch/hermes-agent)
- Subagents: `delegate_task`, 3 concurrent by default (configurable), nested orchestration is opt-in, leaf subagents cannot delegate, use memory or message the user — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Terminal backends: local, Docker, SSH, Modal, Daytona, Vercel Sandbox, plus plugin backends such as Singularity — [GitHub README](https://github.com/NousResearch/hermes-agent)
- Desktop app: Hermes Desktop for macOS, Windows and Linux entered public preview in June 2026 — [Hermes Desktop](https://hermes-agent.nousresearch.com/desktop); it also has a local web dashboard and a terminal UI — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Windows: the README now says "Native Windows is fully supported" with a PowerShell installer — [GitHub README](https://github.com/NousResearch/hermes-agent). This contradicts a 31 May 2026 review that listed only Linux, macOS and WSL2 — [Pillitteri](https://pasqualepillitteri.it/en/news/3864/hermes-agent-review-community-opinions). The README is newer, so native Windows support was added after mid-2026.
- Phone: an Android/Termux install via a signed APT repository — [GitHub README](https://github.com/NousResearch/hermes-agent). Parallel found no mobile nodes — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Other: IDE integration through ACP (VS Code, Zed, JetBrains); Mixture of Agents 2.0 (June 2026); v0.19.0 (July 2026) cut time to first token from about 4.3 s to 0.9 s and added a delivery ledger so answers survive gateway crashes — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Migration import from OpenClaw, Claude Code, Codex CLI and Cursor — [GitHub README](https://github.com/NousResearch/hermes-agent)
- Version at research time: v0.23.x (v0.23.6 is named as a fix release in a page updated 4 Dec 2026) — [BetterClaw, vendor](https://www.betterclaw.io/blog/hermes-agent-bugs-fixes)

OpenClaw

- Vendor claim, README read 14 Dec 2026: channels are Discord, iMessage, Slack, Teams, Telegram, WhatsApp "plus 20+ more"; native apps for macOS, iOS, Android, Windows and Linux; Canvas, camera, screen and device-local actions on supported platforms; plugins shared through ClawHub; PowerShell installer for Windows and WSL2 also supported; npm install needs Node 24.16.0+ or 26.1.0+ — [GitHub README](https://github.com/openclaw/openclaw)
- Third party (vendor Parallel): 26 channels as of v2026.6 including Teams, Google Chat, IRC, LINE, Nostr, Twitch; iMessage via BlueBubbles — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Memory: human-editable markdown workspace files (USER.md, SOUL.md and others) and JSONL session logs — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Skills: written by the user, not generated by the agent; bundled, managed and workspace paths; ClawHub registry — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Browser: a first-class tool with a dedicated Chrome/Chromium profile, described as brittle on complex flows — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Cron and heartbeat: cron jobs plus timed "wakeups" through the heartbeat; heartbeat checks "can add significant token spend with expensive models" — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Subagents: `sessions_*` tools (list, history, send, spawn) — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes). User report: each agent can have its own channel, bot identity and persona, and people run 5 to 10 agents across Telegram, Slack and Discord — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- Nodes: camera, screen recording, location and notifications on phones and desktops — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Canvas (A2UI): a visual workspace the agent builds; Hermes has no equivalent — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Triggers: webhooks and Gmail Pub/Sub — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Governance: a non-profit foundation has held the project since February 2026, when creator Peter Steinberger joined OpenAI; OpenAI sponsors it; MIT licence — [Parallel](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Security defaults: sandboxing is off by default, and both projects run plugins in-process and unsandboxed — [OpenClaw docs comparison page](https://docs.openclaw.ai/start/why-openclaw/openclaw-and-hermes-agent)
- Memory governance (OpenClaw's own docs site, reviewed against Hermes source on 27 to 28 Aug 2026): OpenClaw tracks which session a memory came from, gates by trust and keeps purge records; Hermes memory entries have no source-session lineage or deletion tombstones, and autonomous memory writes are on by default — [OpenClaw docs comparison page](https://docs.openclaw.ai/start/why-openclaw/openclaw-and-hermes-agent)

### Inferences
- Neither product leads with voice. Hermes has voice mode in its desktop preview and voice-note transcription; OpenClaw has voice through its companion apps. A voice-first desktop assistant is not what either is built around.
- Phone and device presence is OpenClaw's lead (nodes, native iOS and Android apps). Hermes reaches the phone mainly through chat apps.
- Self-written skills and curated memory are Hermes's lead, and also the source of its most specific complaints (section 3).
- No source describes either product controlling a desktop by mouse and keyboard as a headline feature. OpenClaw nodes expose screen and camera; Hermes has browser backends and code execution.

### Gaps
- I did not find a hands-on test of Hermes Desktop voice mode. The one review I found says it is based on official materials, not testing, and that "reliability, speed, and recognition quality are not established" — [Macaron](https://macaron.im/en/blog/personal-ai/hermes-desktop-personal-ai-review).
- The OpenClaw README fetch did not surface text on talk mode, heartbeat, cron or browser, so those OpenClaw features rest on third-party descriptions here, not on the official docs. The final 6,788 characters of the README were not read.
- Latest OpenClaw version number in December 2026 not found (latest seen: v2026.6, and v2026.5.16 in a user report).

## 2. What do users praise most?

### Takeaway
Hermes is praised for easy setup, memory that works by default and "getting stuff done instead of debugging". OpenClaw is praised for breadth: integrations, multi-agent setups with separate bot identities, deterministic cron, the skill ecosystem, and how much people learn from running it.

### Cited Findings

Hermes (all Reddit quotes via Kilo's April 2026 analysis of 25 threads and 1,300+ comments on r/openclaw; Kilo is a vendor)

- "Even from the beginning, the setup is so much more streamlined." (u/jpirog, +38) — [Kilo](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- "I am actually getting stuff done instead of debugging." (u/nanosec, +9) — [Kilo](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- "Hermes is way easier to get up and running and probably more secure out the box." (u/Cat5edope, +7) — [Kilo](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- "OpenClaw has more integrations, Hermes has a subjectively better memory system." (u/mxroute) — [Kilo](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- Users who migrated named ready-to-use memory as the main reason, and value checkpoints and rollback as a safety net before file changes — [Pillitteri, 31 May 2026](https://pasqualepillitteri.it/en/news/3864/hermes-agent-review-community-opinions)
- One long-term reviewer reports using it daily for about three months as a daily driver; the reviewer's site runs on Hermes, so it is not neutral — [Tony Reviews Things](https://tonyreviewsthings.com/hermes-agent-by-nous-research-review/) (seen in search summary only, page not opened)

OpenClaw

- "OpenClaw is easy to use, hard to master. The other claws are hard to use, impossible to master." (u/selipso, +12) — [Kilo](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- "Messing with openclaw has taught me more about LLMs and vibecoding than anything else." (u/mike8111, +112) — [Kilo](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- Its cron system is described as deterministic and reliable and its skill ecosystem as unmatched — [Pillitteri](https://pasqualepillitteri.it/en/news/3864/hermes-agent-review-community-opinions)
- A success report from r/openclaw (article dated 21 May, 2026 implied): after about 4 weeks, "memory is superb, full access to all systems", running on a local Qwen 3.6 27B model — [Winstand, vendor](https://dev.to/lars_winstand/i-read-the-ropenclaw-thread-asking-if-anyone-has-a-fully-working-setup-and-the-answer-is-weirdly-25aa)
- The setups that work have defined workflows, pinned versions, tested models and hourly memory and file backups — [Winstand, vendor](https://dev.to/lars_winstand/i-read-the-ropenclaw-thread-asking-if-anyone-has-a-fully-working-setup-and-the-answer-is-weirdly-25aa)
- Running both: "I spent 3 weeks trying to replace Open-Claw. The better setup was Open-Claw + Hermes." (u/damn_brotha) — [Kilo](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)

### Inferences
- The praise for Hermes is mostly relative to OpenClaw ("more streamlined", "instead of debugging"). It tells us the bar set by OpenClaw is low, not that Hermes is easy in absolute terms.
- OpenClaw's happiest users treat it as a hobby system they tune and back up. That is a developer pleasure, not a consumer one.

### Gaps
- No direct Hacker News, X or YouTube sentiment was retrieved. One HN thread found concerns a dispute between Nous Research and the EvoMap Evolver project, not product quality — [HN mirror](https://hn.svelte.dev/item/48586005) (search summary only).
- Product Hunt had only one community review for Hermes at search time — [Product Hunt](https://www.producthunt.com/products/hermes-agent-3/reviews) (search summary only).

## 3. What are the most frequent complaints and failure modes?

### Takeaway
OpenClaw's top complaints are updates that break working setups, token burn (heartbeat and per-request overhead), agents that loop on long tasks, hard setup and a poor security record. Hermes's top complaints are that it always rates its own work as good, that self-learning overwrites manual edits, a long list of install, gateway and Windows Desktop bugs, and suspected astroturfing.

### Cited Findings

OpenClaw: broken updates and reliability

- Most-upvoted complaint in Kilo's sample: "Every single update ships more bugs and more problems than before..." (u/Working_Stranger_788, +305) — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- "Every new update has a ~25% chance of breaking response delivery for heartbeat messages, cron jobs, and web hooks." (u/Loubonez) — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- "Gave up because it just never ran as it was expected to." (u/BackgroundFocus5885, +6) — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- Release pace as of 8 May 2026: OpenClaw 137 releases against Hermes 11 — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- User report: v2026.5.16 worked, v.12 had problems with longer prompts sent to OpenRouter, and an older v.4 broke chat for both Slack and Discord — [Winstand, vendor](https://dev.to/lars_winstand/i-read-the-ropenclaw-thread-asking-if-anyone-has-a-fully-working-setup-and-the-answer-is-weirdly-25aa)
- A user who quit after 3.5 months (about 1,300 hours, nearly 5 billion tokens, $700): "it works okay for light and shorter tasks", but on larger ones the agent was "running in circles repairing same thing over and over" — [Winstand, vendor, 15 May](https://dev.to/lars_winstand/i-read-the-49-comment-openclaw-meltdown-and-the-real-problem-isnt-just-openclaw-5ap6)
- Same thread: users kept a second cloud instance and paid for extra backups, and avoided config changes because recovery was hard; MCP credentials can be lost unless saved as a skill — [Winstand, vendor](https://dev.to/lars_winstand/i-read-the-49-comment-openclaw-meltdown-and-the-real-problem-isnt-just-openclaw-5ap6)
- Memory: "Main reason is the memory issue." (u/spinsilo, +42), given as a reason for leaving — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- Browser automation is brittle on complex flows — [Parallel, vendor](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)

OpenClaw: token burn and heartbeat

- The default heartbeat checks every 30 minutes whether tasks are pending, and each check sent the full context window, about 120,000 tokens. At about $0.75 per check on Claude Opus, one user's overnight idle checks cost roughly $18.75; projected about $250 a week for idle checks alone. Article first published 4 Feb 2026, so this describes early-2026 defaults — [Notebookcheck](https://www.notebookcheck.net/18-75-overnight-to-ask-Is-it-daytime-yet-The-absurd-economics-of-OpenClaw-s-token-use.1219925.0.html)
- Reported per-request overhead of roughly 8k to 18k input tokens before the task starts, from AGENTS.md, memory files, project notes and tool schemas; retries and tool calls multiply it — [Winstand, vendor](https://dev.to/lars_winstand/i-read-the-49-comment-openclaw-meltdown-and-the-real-problem-isnt-just-openclaw-5ap6)

OpenClaw: security

- 6 CVEs, 341+ malicious skills in the community repository and 135,000+ exposed instances found via Shodan, per an r/selfhosted thread cited by Kilo (April 2026) — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- Later figures: 512 vulnerabilities in total (8 critical), nine CVEs in four days in March 2026 (one CVSS 9.9), 341 malicious skills out of 2,857 on ClawHub (11.9%, per Koi Security), and about 245,000 compromised or exposed instances attributed mostly to services listening on all interfaces — [Pillitteri, updated 15 Jul 2026](https://pasqualepillitteri.it/en/news/3864/hermes-agent-review-community-opinions)
- Default mode gives full host access, which WIRED called "incredibly risky"; sandboxing is opt-in; WIRED called self-hosted setup "a headache" — [Parallel, vendor, quoting WIRED](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)

Hermes: self-evaluation and self-modification

- "It always thinks it did a good job. ALWAYS." (u/CustomMerkins4u, +107) — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- "The overwriting your manual edits part is a total dealbreaker." (u/cocoagent, +25) — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- Some users fear the self-improvement loop could "reduce a working setup to a tangled mess" — [Pillitteri](https://pasqualepillitteri.it/en/news/3864/hermes-agent-review-community-opinions)
- Self-improvement depends on skill curation and bad skills can spread — [Parallel, vendor](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- One reviewer notes the compounding benefit builds within a domain, not across domains — [DEV, George Larson](https://dev.to/george_larson_3cc4a57b08b/hermes-agent-honest-review-1557) (search summary only)

Hermes: bugs open as of 4 Dec 2026 (list compiled by BetterClaw, a vendor selling hosted agents; issue numbers are checkable on GitHub)

- #96134: gateway does not inject USER.md / MEMORY.md into the prompt, so memory silently goes missing on chat channels — [BetterClaw](https://www.betterclaw.io/blog/hermes-agent-bugs-fixes)
- #149590: Windows Desktop keeps routing to a deleted profile and retries forever; #150136: Windows profile paths with unusual characters break the scheduled-task lookup — [BetterClaw](https://www.betterclaw.io/blog/hermes-agent-bugs-fixes)
- #161692: Desktop cold boot stuck on "Gateway starting (deadline)", about a 75-second limit; #139502: a stalled provider looks like a frozen Desktop window — [BetterClaw](https://www.betterclaw.io/blog/hermes-agent-bugs-fixes)
- #159590: Docker on v0.23.3 restarts about every 65 seconds; #95189: WSL2 restart loop — [BetterClaw](https://www.betterclaw.io/blog/hermes-agent-bugs-fixes)
- #153258: "INSTALL DIDN'T FINISH" with HTTP 400; #95882: `hermes update` does not restart web UI services; #123557: `doctor --fix` leaves old configs unrepaired — [BetterClaw](https://www.betterclaw.io/blog/hermes-agent-bugs-fixes)
- #161494: crash on voice notes under Python 3.14; #25629: Ollama hangs on streamed requests that include tools — [BetterClaw](https://www.betterclaw.io/blog/hermes-agent-bugs-fixes)
- #154335: the Windows Store (MSIX) gateway did not auto-start after reboot; closed 4 Dec 2026 on main, not yet released — [BetterClaw](https://www.betterclaw.io/blog/hermes-agent-bugs-fixes)
- Gateway memory leak (#25315) and an updater failure (#32384) are cited by OpenClaw's docs site; that page also says Hermes's updater fast-forwards `main` by default and Docker `:latest` follows `main` — [OpenClaw docs comparison page](https://docs.openclaw.ai/start/why-openclaw/openclaw-and-hermes-agent)
- A native Windows test on v0.14.0 found the terminal tool passing backslash paths into Git Bash, which made commands fail; Windows cp1252 against assumed UTF-8 is tied to issue #16201 — [DEV, Windows SRE test](https://dev.to/bharath_nelapatla_trainer/what-happens-when-you-ask-an-open-source-agent-to-do-real-sre-work-on-windows-a-trajectory-worth-53k), [GitHub issue #16201](https://github.com/NousResearch/hermes-agent/issues/16201) (both from search summary only; v0.14.0 is old)

Hermes: tokens, security, trust

- Some users say Hermes is less token-efficient than OpenClaw — [The Batch, 22 May 2026](https://www.deeplearning.ai/the-batch/hermes-agent-challenges-openclaw)
- A user quoted in a Chinese-language analysis says any channel beyond the CLI becomes very costly in tokens — [Juejin](https://juejin.cn/post/7637337535950012468) (search summary only)
- Hermes requires a model with at least a 64K-token context; Ollama's default is 2,048, a common cause of local-model failures — [BetterClaw, vendor](https://www.betterclaw.io/blog/hermes-agent-bugs-fixes)
- CVE-2026-7113 (CVSS 5.6, v0.8.0 only, missing webhook authentication) — [Pillitteri](https://pasqualepillitteri.it/en/news/3864/hermes-agent-review-community-opinions). OpenClaw's docs site also cites CVE-2026-14625 with recorded vendor non-response and an audit (#7826) whose reporter classed four findings critical and nine high; these are unverified classifications from a competitor's page — [OpenClaw docs comparison page](https://docs.openclaw.ai/start/why-openclaw/openclaw-and-hermes-agent)
- Astroturfing suspicion: "All these accounts who are promoting Hermes are literally a few days old..." (u/rakeshkanna91, +30); about 15% of commenters in Kilo's sample distrust Hermes for this reason — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- Hermes Desktop multi-window users report lag and bugs, from a small sample of X posts — [Digg summary](https://digg.com/tech/jzr8an4z) (search summary only)

### Inferences
- The shared failure is trust in unattended work: OpenClaw loops and breaks on update; Hermes reports success when it failed. A competitor that verifies its own results and says plainly when something did not work addresses the most upvoted complaint against each.
- Both let the user's configuration drift without consent (OpenClaw through updates, Hermes through self-edits). Stable, user-owned settings with visible change history are an opening.
- Hermes's Windows and Desktop bugs in December 2026 are start-up and service-management bugs (gateway not starting, retry loops, frozen-looking window). The desktop app is still a shell over a gateway service, and that seam is where it fails.
- "Skill hoarding" as a named complaint did not appear in my sources. The nearest evidence is Hermes's Curator existing to archive unused skills and the warning that bad skills can spread.

### Gaps
- I did not read the GitHub issue trackers directly. Both repos show "5k+" open issues, but I have no ranking of top issues by reactions. Issue numbers above come from third-party pages.
- Whether OpenClaw's heartbeat still resends full context by default in late 2026 is not confirmed. Search summaries mention an isolated heartbeat session option that cuts each check to 2 to 5K tokens, but I did not open that source.
- No late-2026 measurement of how often OpenClaw updates break setups; the "~25%" figure is one user's estimate from spring 2026.

## 4. What does it really cost per user per month, and which models do people run?

### Takeaway
Reported spend spans three orders of magnitude: roughly $10 to $40 a month on budget models or flat plans, $30 to $90 a month ($1 to $3 a day) for typical budget-model use, and $100+ a day for heavy Claude Opus use. There is no reliable median. Model choice, heartbeat settings and task length drive the bill.

### Cited Findings
- Kilo's reading of r/openclaw (April to May 2026): roughly $1 to $3 a day on budget models and up to $131 a day on Claude Opus for heavy use — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- "I've spent almost $5k at an average of $131/day, viewing myself as a pretty decent customer." (u/figuringoutasigo) — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- Flat or cheap options users name: MiniMax at $10 to $20 a month, Ollama Pro Cloud at $20 a month, GLM-5.1 at $30 to $36 a year — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- One OpenClaw user: $700 over 3.5 months (about $200 a month) for nearly 5 billion tokens — [Winstand, vendor](https://dev.to/lars_winstand/i-read-the-49-comment-openclaw-meltdown-and-the-real-problem-isnt-just-openclaw-5ap6)
- Early 2026 extremes: over $100 in a single day in c't magazine's test; about $20 a day extra for conversations and complex tasks (Benjamin De Kraker) — [Notebookcheck, Feb 2026](https://www.notebookcheck.net/18-75-overnight-to-ask-Is-it-daytime-yet-The-absurd-economics-of-OpenClaw-s-token-use.1219925.0.html)
- Hermes on a $20 a month ChatGPT plan, used daily for about a month on one workload with no limits hit; single anecdote — [UC Strategies, 8 Apr 2026](https://ucstrategies.com/news/anthropic-just-killed-openclaw-heres-why-hermes-is-the-natural-successor/)
- Nous Portal tiers run $20 to $200 a month, per TechCrunch as cited on OpenClaw's docs site — [OpenClaw docs comparison page](https://docs.openclaw.ai/start/why-openclaw/openclaw-and-hermes-agent)
- Managed OpenClaw hosting: about $12 a month (Hostinger) to roughly $49 a month, April 2026 survey, tokens extra — [Parallel, vendor](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Hermes is advertised as able to run on a $5 VPS; local models via Ollama remove inference cost but need GPU hardware — [Pillitteri](https://pasqualepillitteri.it/en/news/3864/hermes-agent-review-community-opinions)
- Local hardware example: RTX 3090 cards at $550 each and 128 GB DDR5 for $500 — [Winstand, vendor](https://dev.to/lars_winstand/i-read-the-ropenclaw-thread-asking-if-anyone-has-a-fully-working-setup-and-the-answer-is-weirdly-25aa)
- Models people run (spring 2026): quality tier Claude Opus 4.6 / 4.7, with Anthropic account bans noted; daily tier GPT 5.4 at medium thinking or higher and MiniMax M2.7; budget tier Qwen 3.5/3.6, GLM-5.1, Kimi K2.5. Disliked: GPT 5.4 Mini ("terrible at tool calling") and MiniMax 2.5 — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- Also in use: Gemini 3 Flash Preview and local Ollama models; some users route tasks across providers by hand — [Winstand, vendor](https://dev.to/lars_winstand/i-read-the-49-comment-openclaw-meltdown-and-the-real-problem-isnt-just-openclaw-5ap6)
- ClawBench V2 snapshot of 20 May 2026: claude-opus-4-7 top but expensive, gpt-5.5 lower and cheaper, deepseek-v4-pro competitive, deepseek-v4-flash:free weak for agent work — [Winstand, vendor](https://dev.to/lars_winstand/i-read-the-ropenclaw-thread-asking-if-anyone-has-a-fully-working-setup-and-the-answer-is-weirdly-25aa)
- Unverified, from search summaries only (pages not opened, so I cannot tie each figure to a page): heartbeat alone at about $151 a month per channel on a premium model at the default 30-minute interval, $50 to $150 a month "typical", near $1.68 a month total on a low-cost model; one firm's bill falling from close to $400 a month to about $40 after switching models; one tester spending about $22 in a week. Candidate sources: [Mr Prompts](https://mrprompts.substack.com/p/openclaw-heartbeat-explained-costs), [Kilo cost guide](https://kilo.ai/articles/how-much-does-openclaw-cost), [preuve.ai](https://preuve.ai/blog/openclaw-review.md), [DEV, $47 week test](https://dev.to/likhit/i-spent-47-testing-openclaw-for-a-week-heres-whats-actually-happening-4j2b)

### Inferences
- A sensible planning range for a typical always-on user on a mid-priced model is tens of dollars a month, with a long tail into hundreds for Opus-class models or default heartbeat settings. Treat this as my reading of scattered anecdotes, not a measured figure.
- Users cannot predict their bill before they start, and cost complaints are about surprise more than level. A fixed or capped monthly price, or a visible daily budget, would be a selling point.
- Cheap models fail at tool calling, so "use a cheaper model" trades cost complaints for reliability complaints.

### Gaps
- No survey or telemetry gives a median monthly cost per user for either product.
- No Hermes-specific monthly spend reports beyond the single $20 plan anecdote. Whether Hermes is more or less token-hungry than OpenClaw is contested (The Batch reports user claims that it is less efficient) and unmeasured.
- The details of Anthropic's restrictions on using Claude subscriptions with third-party agents were not found. Kilo mentions "Anthropic account bans" without specifics, and the UC Strategies article whose URL says "Anthropic just killed OpenClaw" never explains the change in its body.
- All model names and prices above are from April to July 2026. Which models dominate in December 2026 was not found.

## 5. Who uses them, and how big are the user bases?

### Takeaway
Both are very large by open-source measures (OpenClaw 396k GitHub stars, Hermes 272k on 14 Dec 2026) and Hermes passed OpenClaw in daily OpenRouter token volume around May 2026. Real user counts are not published. The visible user base is developers and technical hobbyists who self-host.

### Cited Findings
- OpenClaw on 14 Dec 2026: 396.1k stars, 83.9k forks, 5k+ open issues, 4.4k open pull requests, 142,367 commits, MIT — [GitHub](https://github.com/openclaw/openclaw)
- Hermes Agent on 14 Dec 2026: 272.0k stars, 62.5k forks, 5k+ open issues, 5k+ pull requests, 88,435 commits, MIT — [GitHub](https://github.com/NousResearch/hermes-agent)
- Hermes star growth: 173,993 on 31 May 2026 and 215,033 on 15 Jul 2026; OpenClaw was at 375,739 at that time — [Pillitteri](https://pasqualepillitteri.it/en/news/3864/hermes-agent-review-community-opinions)
- OpenRouter daily ranking on 10 May 2026: Hermes 224 billion tokens a day against OpenClaw 186 billion; cumulative, OpenClaw 9.17 trillion against Hermes 6.35 trillion — [Pillitteri](https://pasqualepillitteri.it/en/news/3864/hermes-agent-review-community-opinions)
- The Batch confirms Hermes "recently" passed OpenClaw on OpenRouter's daily agent token leaderboard (22 May 2026) — [The Batch](https://www.deeplearning.ai/the-batch/hermes-agent-challenges-openclaw)
- r/openclaw had 103,000 members in April 2026 — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- Community split in Kilo's sample: about 35% stay on OpenClaw, 30% switched to Hermes, 20% use both, 15% distrust Hermes. This is the author's reading of comments, not a survey — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says)
- Hermes launched 25 Feb 2026 (search summary gives the date); The Batch gives February 2026 and describes Nous Research as a New York-based lab — [The Batch](https://www.deeplearning.ai/the-batch/hermes-agent-challenges-openclaw)
- Nous Research was reported on 13 Jul 2026 to be in talks at a $1.5 billion valuation — [Pillitteri](https://pasqualepillitteri.it/en/news/3864/hermes-agent-review-community-opinions)
- Audience: a DEV post states OpenClaw's target audience is technical users comfortable with the command line — [DEV, Ben Greenberg](https://dev.to/bengreenberg/openclaw-is-incredible-setting-it-up-shouldnt-require-a-cs-degree-36nk) (search summary only)
- Typical uses that show up in reports: multi-agent chat bots across Telegram, Slack and Discord; coding on large codebases with delegation; a trading bot; routine automation — [Kilo, vendor](https://kilo.ai/articles/openclaw-vs-hermes-what-reddit-says), [UC Strategies](https://ucstrategies.com/news/anthropic-just-killed-openclaw-heres-why-hermes-is-the-natural-successor/)

### Inferences
- Stars and token volume measure attention and heavy users, not head count. Token share in particular is inflated by a small number of very heavy spenders (one user alone reported $131 a day).
- The existence of a whole industry of hosted wrappers (EasyClaw, TapnClaw, BetterClaw, KiloClaw, Hostinger templates) signals real non-technical demand that the core products do not serve directly.

### Gaps
- No published active-user, install or download counts for either product.
- No demographic data on the developer versus non-technical split.
- OpenRouter rankings for December 2026 were not retrieved.

## 6. What do non-technical users find impossible or frustrating?

### Takeaway
The barrier is setup and upkeep, not the chat itself: terminals, API keys and billing, bot tokens and QR codes for chat channels, background services that stop, and updates that break things. Both projects shipped desktop apps and one-line installers in 2026, but the reports I found still describe a product a person must configure and supervise.

### Cited Findings
- A Product Hunt commenter says OpenClaw setup is painful even for tech-savvy people, let alone non-technical ones — [Product Hunt activity](https://www.producthunt.com/@mulugeta_ayalew_tamiru/activity) (search summary only)
- Named friction points: servers, API keys, environment variables, daemon processes; messaging setup with QR codes, bot tokens and gateway disconnects; on Windows a choice between PowerShell and WSL2 — [DEV, non-technical founders](https://dev.to/helen_mireille_47b02db70c/openclaw-for-non-technical-founders-you-do-not-need-to-be-a-developer-to-have-an-ai-agent-329p), [DEV, EasyClaw](https://dev.to/easyclaw/we-made-openclaw-actually-usable-no-more-painful-setup-4833) (search summaries only; both promote hosted products)
- A hosted-product post claims the earlier experience was 1 to 3 hours of setup "if it worked at all" and that most people gave up; this is advocacy, not measurement — [DEV, EasyClaw](https://dev.to/easyclaw/we-made-openclaw-actually-usable-no-more-painful-setup-4833) (search summary only)
- Counterpoint: other posts say the one-line installer and onboarding wizard get a basic agent running in about 15 minutes — [DEV, beginner guide](https://dev.to/yanko_aleksandrov/how-to-set-up-openclaw-a-step-by-step-beginners-guide-3946) (search summary only)
- WIRED called OpenClaw's self-hosted setup "a headache" — [Parallel, vendor, quoting WIRED](https://parallel.ai/articles/openclaw-vs-nousresearch-hermes)
- Hermes: everyday use needs no programming once running, but building skills, configuring backends or running local models needs technical skill; prerequisites listed in May 2026 were Python 3.11, Node.js, ripgrep and ffmpeg — [Pillitteri](https://pasqualepillitteri.it/en/news/3864/hermes-agent-review-community-opinions)
- Hermes barriers named by a reviewer: the 64,000-token context requirement and paying for your own inference — [Dupple](https://dupple.com/tools/hermes-agent) (search summary only)
- Hermes Desktop verdict from one review: promising "if you want an agent you can configure and supervise, not an effortless consumer companion" — [Macaron](https://macaron.im/en/blog/personal-ai/hermes-desktop-personal-ai-review) (search summary only; review not based on hands-on testing)
- Hermes failure messages a non-technical user would hit in December 2026: "INSTALL DIDN'T FINISH" with HTTP 400, "Chat unavailable: 1" (usually missing Node.js), "Gateway starting (deadline)" on cold boot, a generic "Something went wrong" reply, and a provider stall that looks like a frozen window — [BetterClaw, vendor](https://www.betterclaw.io/blog/hermes-agent-bugs-fixes)
- Reliability is the user's own problem with OpenClaw: no SLA, no support team, no automatic failover — [bmdpat review](https://bmdpat.com/blog/openclaw-ai-agent-review-2026) (search summary only)
- Working OpenClaw setups depend on habits non-technical users will not have: pinned versions, hourly backups, tested model choices — [Winstand, vendor](https://dev.to/lars_winstand/i-read-the-ropenclaw-thread-asking-if-anyone-has-a-fully-working-setup-and-the-answer-is-weirdly-25aa)

### Inferences
- What a non-technical user cannot do today: choose a model and understand its cost, obtain and paste API keys, connect a chat channel, recover after a bad update, or tell a stalled provider from a crashed app. Each is a design target for a competing desktop assistant.
- Unpredictable bills are a blocker for this group in a way they are not for developers. So is granting full access to the computer with sandboxing off by default.
- A single installer that needs no terminal, no separate gateway service and no key setup would remove most of the documented friction. Both incumbents still run a gateway process behind their desktop apps, and that is where the December 2026 start-up bugs sit.

### Gaps
- I found no first-hand account from a non-technical user. Everything in this section is developers or vendors describing non-technical users.
- No data on setup abandonment rates.
- No hands-on review of the OpenClaw native Windows, iOS or Android apps, so I cannot say how far they close the gap.
