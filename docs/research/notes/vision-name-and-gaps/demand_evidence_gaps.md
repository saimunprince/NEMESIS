# Demand evidence gaps: voice-first, local-first desktop AI assistant with PC control (as of 14 Dec 2026)

Reading notes for the writer:
- "(opened)" means the page itself was fetched and read. "(search summary only)" means only a search-engine summary was seen and the figure was not checked on the page.
- GitHub star counts were read from the public GitHub API on 14 Dec 2026.
- Reddit was not searched or opened (it refuses automated access); user voices come from Hacker News, Ubuntu Discourse and press quotes.
- Not repeated here, per the brief: vendor small-business AI surveys, RevenueCat retention, competitor pricing tables, OpenClaw/Hermes complaints.

## 1. What do people publicly say they want from a "Jarvis for my PC"? Which requests recur?

### Takeaway
In the threads read, the recurring asks are local/offline processing, privacy, low latency, a reliable wake word and predictable behaviour; the recurring complaints are weak wake-word and microphone quality, slow local LLMs on ordinary hardware, and assistants that only get timers right. Price and "no subscription" did not come up in the threads read; that request shows up in product pricing pages instead (see section 2).

### Cited Findings
Large Hacker News threads on local voice assistants (opened via the HN search API; points and comment counts as returned):
- "Building a fully local LLM voice assistant to control my smart home": 699 points, 186 comments, Jan 2024 — [HN item 38985152](https://news.ycombinator.com/item?id=38985152)
- "Show HN: Willow – Open-source privacy-focused voice assistant hardware": 581 points, 138 comments, May 2023 — [HN item 35948462](https://news.ycombinator.com/item?id=35948462)
- "My Journey to a reliable and enjoyable locally hosted voice assistant": 425 points, 140 comments, Mar 2026 — [HN item 47398534](https://news.ycombinator.com/item?id=47398534); original post on the [Home Assistant forum](https://community.home-assistant.io/t/my-journey-to-a-reliable-and-enjoyable-locally-hosted-voice-assistant/944860)
- "Show HN: Pi-C.A.R.D, a Raspberry Pi Voice Assistant": 344 points, 92 comments, May 2024 — [HN item 40346995](https://news.ycombinator.com/item?id=40346995)
- "Ask HN: What's the current best local/open speech-to-speech setup?": 265 points, 71 comments, Jan 2026 — [HN item 46731068](https://news.ycombinator.com/item?id=46731068)
- "Show HN: Subvocal – Talk to your computer without making noise": 849 points, 393 comments, Nov 2026 — [HN item 50340088](https://news.ycombinator.com/item?id=50340088)
- "Show HN: Rowboat – Open-source, local-first alternative to Claude Desktop": 219 points, 99 comments, Jul 2026 — [HN item 48819808](https://news.ycombinator.com/item?id=48819808)
- "Show HN: Hob – Open-source, on device alternative to Claude Cowork and ChatGPT": 180 points, 44 comments, Oct 2026 — [HN item 50246238](https://news.ycombinator.com/item?id=50246238)

Verbatim user quotes, Ask HN on local speech-to-speech, Jan 2026 — all from [HN item 46731068](https://news.ycombinator.com/item?id=46731068):
- Original post: "I'm trying to do the 'voice assistant' thing fully locally: mic → model → speaker, low latency"
- garblegarble: "the project I'm working on cannot send data out to cloud models"
- garblegarble: "it has higher error rates than I'd like (but it is fast...)"
- dfajgljsldkjag: "Last I heard E2E speech to speech models are still pretty weak."
- andhuman: "I used nvidia parakeet as STT, open wake word as the wake word detection"
- ripped_britches: "The latency is very very low in my experience, it would definitely work well as an Alexa style assistant"

Verbatim user quotes, local Home Assistant voice thread, Mar 2026 — all from [HN item 47398534](https://news.ycombinator.com/item?id=47398534):
- phatskat: "I want more features but less LLM. I want more control, and more predictability."
- daveoc64: "Amazon has ruined their Alexa and Echo devices with ads and annoying nag messages."
- harrall: "I mostly set timers because it's one of the few things that always works."
- bombcar: "given that Siri is something like 50% reliable by that metric, 99% sounds like heaven."
- kbuck: "Wake word detection isn't as good as the Google Homes (more false positives, more false negatives"
- kbuck: "Mic and speakers are both of poor quality in comparison to Google Home devices."
- leftytak: "I tried Ollama on an M4 Mac mini, even with a smaller LLM, the performance was very poor."

Verbatim user quotes on talking to a computer for work, Nov 2026 — all from [HN item 50340088](https://news.ycombinator.com/item?id=50340088) (only the first half of this thread was read):
- joshstrange: "I talk to my computer the majority of the time now, and I can do that because I work from home."
- joshstrange: "If I were on public transportation or in an office, it would be much more difficult."
- barbazoo: "Lots of us are much faster speaking than typing"
- dogscatstrees: "Just please don't turn into WisprFlow where they route the voice metadata"
- skilning: "Does the model require internet access, or is it running entirely locally?"
- s3graham (counter-view): "I don't like talking to my computer (audibly or not), but that's a cool demo."

Other:
- A thread on the OpenAI community forum is titled "I wish that Chatgpt could do 'Computer use' just like Claude has. Fully control my Windows PC" — [OpenAI community](https://community.openai.com/t/i-wish-that-chatgpt-could-do-computer-use-just-like-claude-has-fully-control-my-windows-pc/1377955) (search summary only; thread not opened)
- A thread on the OpenAI community forum asks for Bangla voice support in ChatGPT, citing 300 million speakers — [OpenAI community](https://community.openai.com/t/request-for-bangla-voice-support-to-openai-authority-dear-openai-team-i-am-a-regular-user-and-would-like-to-request-the-inclusion-of-bangla-voice-support-in-chatgpt-bangla-is-the-6th-most-spoken-language-in-the-world-with-over-300-million-speakers/1130935) (search summary only; thread not opened)

### Inferences
- Rough frequency ranking from the threads read: (1) local/offline and privacy, (2) reliability and predictability over cleverness, (3) latency, (4) wake word quality, (5) hardware cost. Home control dominates the "Jarvis" threads; PC app control and file search were rarely stated as explicit asks in the threads read.
- The voice-at-work constraint is social, not technical: users who dictate all day say it works because they are at home. An office or shared-room user needs push-to-talk or a quiet mode. The 849-point Subvocal thread suggests strong interest in silent input.
- "Less LLM, more predictability" is a direct warning for an agentic assistant: deterministic commands for common actions are valued.

### Gaps
- No thread was found whose title literally asks for a "Jarvis for my PC" with high engagement; a search of HN for "local voice assistant jarvis" returned only two low-scoring posts. The evidence above is from adjacent threads.
- No countable tally of requests (file search, app control, no subscription) was produced; the ranking above is a judgement from about 30 quotes.
- Reddit communities (r/LocalLLaMA, r/homeassistant, r/selfhosted) were not read.

## 2. Evidence of demand for Linux desktop assistants, offline/local voice, voice control of a PC for work, one-time-purchase AI software

### Takeaway
The clearest hard signals are open-source star counts (Handy, a free offline dictation app, has 42,490 stars in under two years) and the fact that Canonical and Red Hat both started Linux desktop voice projects in 2026. No survey, waitlist, crowdfunding total or search-trend figure for a Linux desktop assistant was found.

### Cited Findings
GitHub stars on 14 Dec 2026 (GitHub API, opened):
- cjpais/Handy (free, offline speech-to-text desktop app; repo created Feb 2025): 42,490 stars — [GitHub](https://github.com/cjpais/Handy)
- open-webui/open-webui: 161,032 stars — [GitHub](https://github.com/open-webui/open-webui)
- rowboatlabs/rowboat (local-first desktop AI coworker; created Jan 2025): 18,377 stars — [GitHub](https://github.com/rowboatlabs/rowboat)
- leon-ai/leon (open-source personal assistant): 17,779 stars — [GitHub](https://github.com/leon-ai/leon)
- k2-fsa/sherpa-onnx (offline speech toolkit): 16,616 stars — [GitHub](https://github.com/k2-fsa/sherpa-onnx)
- Beingpax/VoiceInk (Mac offline dictation, one-time purchase): 7,359 stars — [GitHub](https://github.com/Beingpax/VoiceInk)
- OHF-Voice/piper1-gpl (Piper TTS, new home; created Mar 2025): 6,631 stars — [GitHub](https://github.com/OHF-Voice/piper1-gpl)
- talonhub/community (Talon voice-control command set): 890 stars — [GitHub](https://github.com/talonhub/community)
- OpenVoiceOS/ovos-core: 304 stars — [GitHub](https://github.com/OpenVoiceOS/ovos-core)

Linux desktop:
- Canonical announced Myna on 17 Jun 2026: local speech-to-text for Ubuntu Desktop, targeted at Ubuntu 26.10, Wayland with GNOME first. "No internet connection is required once the necessary models are installed." — [Ubuntu Discourse](https://discourse.ubuntu.com/t/introducing-myna-speech-to-text-for-ubuntu-desktop/84251) (opened)
- Myna's first release explicitly leaves out voice assistants, voice commands, desktop control, translation and automatic language detection — [Ubuntu Discourse](https://discourse.ubuntu.com/t/introducing-myna-speech-to-text-for-ubuntu-desktop/84251) (opened)
- Canonical calls speech-to-text "an important accessibility feature"; it does not cite user-demand numbers. The thread had 20 replies on page 1 and continues to page 2 — [Ubuntu Discourse](https://discourse.ubuntu.com/t/introducing-myna-speech-to-text-for-ubuntu-desktop/84251) (opened)
- User replies in that thread: sally-makin: "trying to find a good privacy-respecting desktop speech-to-text app to help me write drafts"; hatfield-jeff: "I don't type well, so voice input would be a huge help"; the100rabh: "It would be great if there was a path to enable it for other languages"; tskng wants "the ability to start and stop dictation using voice commands or 'keywords'" — [Ubuntu Discourse](https://discourse.ubuntu.com/t/introducing-myna-speech-to-text-for-ubuntu-desktop/84251) (opened)
- Red Hat Developer published "Anthony", a tool to control the GNOME desktop by natural-language speech, running locally, on 29 Jul 2026 — [Red Hat Developer](https://developers.redhat.com/articles/2026/07/29/anthony-voice-driven-desktop) (search summary only)
- Other 2026 Linux voice projects covered by press: Vocalinux 0.14 beta (offline dictation) — [Phoronix](https://phoronix.com/news/Vocalinux-0.14-Beta); Quoth — [It's FOSS](https://itsfoss.com/quoth-review/); a roundup of local voice typing tools — [It's FOSS](https://itsfoss.com/voice-typing-tools-linux/); OMG Ubuntu's hands-on with Ubuntu's dictation — [OMG Ubuntu](https://www.omgubuntu.co.uk/2026/08/testing-ubuntu-ai-voice-dictation/amp) (all search summary only)

One-time purchase (source is a competitor's comparison page, dated 24 Jul 2026, updated 7 Nov 2026; prices not checked on each vendor's site) — all from [Voibe](https://www.getvoibe.com/resources/best-dictation-app-lifetime-deals.md) (opened):
- Lifetime or one-time options: Superwhisper $249.99; Voibe $199; Voicy $260; Mutter $179; MacWhisper €64 (about $69) or $99.99 on the Mac App Store; VoiceInk $25–$49; Spokenly $29 local unlock; Dragon Professional about $699 perpetual (Windows only).
- No lifetime option: Wispr Flow ($15/month or $144/year), Willow Voice, Aqua Voice, Monologue.
- The page's argument: on-device apps can sustain lifetime pricing because the user's own hardware does the processing, so there is no per-use cloud cost.

### Inferences
- At least eight dictation products sell a one-time licence, clustered at $25–$260. That many vendors offering it is indirect evidence that buyers ask for it; no vendor published what share of buyers pick lifetime.
- Linux is an open gap for an assistant with desktop control: the distro vendor itself has deferred voice commands and desktop control, and the existing projects are dictation-only or proofs of concept.
- Handy's star count (42k in 22 months) versus Talon community (890) and OVOS (304) suggests demand sits with simple, free, offline dictation, not with older command-grammar voice control or classic open assistants.

### Gaps
- No download counts, waitlists, crowdfunding totals, store rankings or search-trend data were found for Linux desktop assistants or offline voice assistants.
- No survey of Linux users asking whether they want a voice assistant was found.
- Star growth over time (monthly curves) was not collected; only the current totals and repo creation dates.
- GitHub API rate limit stopped the lookup before whisper.cpp, Hob and Open Interpreter could be read.

## 3. Local AI adoption size (Ollama, LM Studio, Jan) and Home Assistant Voice / Assist adoption and local voice quality

### Takeaway
Ollama is the only local AI tool with a large published user figure (8.9 million developers, from its own investor); Jan has about 5 million downloads from a third-party review; LM Studio publishes nothing. Home Assistant has 763,544 opted-in installations, but no Assist or Voice Preview Edition usage number exists, and users describe local voice as workable but behind Google and Amazon on wake word and microphones.

### Cited Findings
Ollama:
- "More than 8.9m developers use Ollama, a number growing by nearly one million every week." Posted 9 Jul 2026 by Tomasz Tunguz, whose firm Theory led Ollama's $65m Series B, so this is an investor's claim — [Tomasz Tunguz](https://www.tomtunguz.com/ollama-series-b/index.md) (opened)
- Same post: 65,000 applications and integrations run on Ollama (page metadata says 67,000), and "85% of the Fortune 500 uses Ollama" — [Tomasz Tunguz](https://www.tomtunguz.com/ollama-series-b/index.md) (opened)
- ollama/ollama has 190,177 GitHub stars on 14 Dec 2026 — [GitHub](https://github.com/ollama/ollama)
- 52 million monthly downloads in Q1 2026, up from 100,000 in Q1 2023; no official Ollama statement was found for this — [Vucense](https://vucense.com/ai-intelligence/local-llms/ollama-hits-52-million-downloads-local-ai/) (search summary only)
- About 5 million active users in May 2026, up from about 1.5 million in May 2024 (an outside estimate) — [Presenc AI](https://presenc.ai/research/ollama-ecosystem-state-2026) (search summary only); this conflicts with the 8.9m figure, probably because "developers" and "active users" are counted differently.

Jan and LM Studio:
- Jan: 5.3 million downloads and 41,000+ GitHub stars, per a third-party review — [DEV Community](https://dev.to/jovan_chan_9500711396d4e6/jan-ai-review-2026-13ei) (search summary only)
- janhq/jan has 46,656 GitHub stars on 14 Dec 2026 — [GitHub](https://github.com/janhq/jan)
- LM Studio acquired the iPhone and Mac app Locally in April 2026 — [LM Studio blog](https://lmstudio.ai/blog/locally-ai-joins-lm-studio) (search summary only). No download or user figure for LM Studio was found.

Home Assistant:
- 763,544 active installations report analytics; analytics are opt-in and Home Assistant estimates less than a quarter of users take part — [Home Assistant Analytics](https://analytics.home-assistant.io/) (opened 14 Dec 2026)
- home-assistant/core has 92,856 GitHub stars — [GitHub](https://github.com/home-assistant/core)
- Home Assistant Voice Preview Edition launched Dec 2024 at $59 / £56 / A$109 — [Home Assistant blog](https://home-assistant.io/blog/2024/12/19/voice-preview-edition-the-era-of-open-voice) (search summary only)
- Home Assistant's 2026.9 release post says that after the Voice Preview Edition launch "a good amount of the community" started running private voice assistants; no number given — [Home Assistant 2026.9](https://home-assistant.io/blog/2026/09/02/release-20269) (search summary only)
- What users say about local voice quality: see the seven quotes from [HN item 47398534](https://news.ycombinator.com/item?id=47398534) in section 1 (wake word worse than Google Home, poor mic and speaker, local LLM slow on an M4 Mac mini, timers are the reliable use).
- The Sonos community has open feature requests for Home Assistant Assist and Wyoming protocol support — [Sonos community](https://en.community.sonos.com/smart-home-integrations-229108/feature-request-home-assistant-assist-6933386) (search summary only)

### Inferences
- If under a quarter of users opt in, 763,544 implies more than 3 million Home Assistant installations; this is an arithmetic inference from Home Assistant's own estimate, not a published figure.
- Ollama's scale shows that millions of people will install and run a local model; it says nothing about how many want voice. The local AI base is mostly developers.
- The honest summary of local voice in 2026: speech-to-text is good and fast, wake word and far-field audio on cheap hardware are the weak points, and small local LLMs are too slow for a pleasant conversation on ordinary machines.

### Gaps
- No Assist pipeline, Wyoming, Whisper or Piper usage percentages were visible on the analytics page as fetched.
- No Voice Preview Edition unit sales were found.
- No official download or active-user figures from Ollama, LM Studio or Jan themselves were opened.

## 4. Dictation and voice tool traction (Wispr Flow, Superwhisper, MacWhisper, Talon, Dragon)

### Takeaway
Wispr Flow is the proof that people pay for voice input: a $280m round at a $2bn valuation in August 2026, "millions of consumers" and 100,000 businesses, with investors saying people pay for "not having to type". No user or revenue numbers were found for Superwhisper, MacWhisper, Talon or Dragon.

### Cited Findings
- Wispr raised a $280 million Series B led by Menlo Ventures at a $2 billion valuation; total raised $361 million — [Fortune, 17 Aug 2026](https://fortune.com/2026/08/17/wispr-2-billion-valuation-dictations-only-the-beginning/) (opened)
- Wispr Flow is used by "millions of consumers" and 100,000 businesses; revenue rose more than 150% in each of the last four quarters — [Fortune](https://fortune.com/2026/08/17/wispr-2-billion-valuation-dictations-only-the-beginning/) (opened)
- Why people pay, from the lead investor (Menlo Ventures): "What people pay for is not having to type"; "Dictation is how you get in the door."; "Nobody has solved how a normal person tells it what they want." — [Fortune](https://fortune.com/2026/08/17/wispr-2-billion-valuation-dictations-only-the-beginning/) (opened)
- Wispr's own framing of trust: "Privacy and security aren't features for us: They're the foundation for earning ambient access to your life." — [Fortune](https://fortune.com/2026/08/17/wispr-2-billion-valuation-dictations-only-the-beginning/) (opened)
- Users have dictated more than 60 billion words, about 100 million words a week; used inside 270 Fortune 500 companies by January 2026; 70% 12-month retention and 19% paid conversion — [Tenet roundup](https://www.wearetenet.com/blog/wispr-flow-statistics) and [Sacra](https://sacra.com/c/wispr) (search summary only; secondary sources, unaudited)
- Revenue estimates conflict: about $10M (Oct 2025) in one profile, about $3.8M for Jul 2024–Jul 2025 in another — [Sacra](https://sacra.com/c/wispr) and [CB Insights](https://www.cbinsights.com/company/wispr/financials) (search summary only)
- Some heavy users reported that transcription quality had declined — [Shashi.co, Aug 2026](https://www.shashi.co/2026/08/wispr-flow-triples-to-2-billion-as.html) (search summary only)
- A user in the Subvocal thread raised a privacy objection to Wispr Flow: "they route the voice metadata" — [HN item 50340088](https://news.ycombinator.com/item?id=50340088) (opened)
- Superwhisper Pro: $8.49/month, $84.99/year or $249.99 lifetime; MacWhisper: €59–€64 one-time — [Voibe pricing page](https://www.getvoibe.com/resources/superwhisper-pricing/) (search summary only) and [Voibe lifetime deals](https://www.getvoibe.com/resources/best-dictation-app-lifetime-deals.md) (opened; competitor-authored)
- Handy, a free open-source offline dictation app, has 42,490 GitHub stars — [GitHub](https://github.com/cjpais/Handy)

### Inferences
- The market splits in two: a cloud subscription leader (Wispr, $144/year) and a long tail of local one-time-purchase apps ($25–$260). A local-first assistant fits the second pricing pattern.
- Investors describe dictation as the entry point to a broader "tell the computer what you want" product. That is the same path a voice-first assistant would take, and it means Wispr is a likely future competitor in PC control.
- The privacy objection to cloud dictation is voiced by users unprompted, which supports a local speech pipeline as a selling point.

### Gaps
- No user counts or revenue for Superwhisper, MacWhisper, Talon or Dragon were found.
- Wispr's absolute 2026 revenue is not public; only growth rates.
- The Wispr accuracy complaints were not read at the source.

## 5. Status in December 2026 of Microsoft Copilot Actions, Gemini computer use on Windows, ChatGPT desktop voice control

### Takeaway
ChatGPT is the only one of the three with documented computer use on Windows (in the "Work" and Codex modes, foreground only), plus voice control announced in July 2026. Microsoft's Copilot Actions appears to have been withdrawn with the retirement of Copilot Labs, and Google's Windows app (Sept 2026) is documented as a launcher and chat app, with no confirmed control of Windows apps.

### Cited Findings
Microsoft:
- Copilot Actions for local files began rolling out to Windows Insiders on 17 Nov 2025 as an experimental Copilot Labs preview — [Windows Insider Blog](https://blogs.windows.com/windows-insider/2025/11/17/copilot-on-windows-copilot-actions-begins-rolling-out-to-windows-insiders/) (search summary only)
- Microsoft's support FAQ says Copilot Labs is being retired with the move to the updated Copilot experience, and its experiments will no longer be available in their current form — [Microsoft Support](https://support.microsoft.com/en-us/microsoft-365-copilot/frequently-asked-questions-about-retired-copilot-features) (search summary only)
- "Copilot Actions cannot currently be enabled in the Windows Copilot app." The article dates the Labs retirement to 29 Sep 2026 and says the permission switch is gone; an "Experimental agentic features" setting remains under Settings > System > AI Components, off by default and admin-only — [AndroidExperto, 30 Oct 2026](https://androidexperto.com/copilot-actions-in-windows-what-still-works-what-was-removed-and-how-to-turn-related-controls-off/) (opened; single third-party source, carries no direct Microsoft links, so the 29 Sep date is unverified)
- Microsoft is removing eight Copilot AI actions from the File Explorer right-click menu, from mid-November to early December 2026 — [Windows Latest, 21 Oct 2026](https://www.windowslatest.com/2026/10/21/microsoft-is-now-scaling-back-copilot-in-windows-11-amid-microslop-backlash-pulling-8-ai-actions-from-file-explorer-and-calling-it-simplifying/) and [Notebookcheck](https://notebookcheck.net/Microsoft-pulls-eight-Copilot-actions-from-Windows-11-File-Explorer.1432095.0.html) (search summary only)
- In March 2026 Microsoft was reported to be scaling back Copilot integrations in Windows 11 to prioritise performance and reliability — [THE Journal, 30 Mar 2026](https://thejournal.com/articles/2026/03/30/microsoft-scales-back-copilot-integrations-in-windows-11.aspx?p=1) (search summary only)

Google:
- The Gemini app for Windows 10 and 11 launched globally on 10 Sep 2026; opened with Alt + Space; "More native desktop capabilities rolling out over time." The post does not say Gemini can control Windows apps and does not mention voice features. Gemini Spark ("your 24/7 personal AI agent") needs a paid Google AI subscription — [Google blog](https://blog.google/innovation-and-ai/products/gemini-app/the-gemini-app-is-now-available-for-windows/) (opened)

OpenAI:
- "Computer Use in the ChatGPT desktop app is available on macOS and Windows with ChatGPT Work and Codex", in supported regions; not labelled preview or beta on the page — [OpenAI docs](https://learn.chatgpt.com/docs/computer-use) (opened; page has no date)
- Windows limits: it runs in the foreground and "can't operate in the background while you keep using the same Windows session"; locked use is macOS only; it cannot automate terminal apps, authenticate as administrator or approve security prompts — [OpenAI docs](https://learn.chatgpt.com/docs/computer-use) (opened)
- OpenAI announced voice control of the desktop app on Windows and macOS on 23 Jul 2026, to control the computer and direct agents by voice — [TechCrunch](https://techcrunch.com/?p=3146199) (search summary only; article not opened)
- Independent hands-on, 14 Jul 2026, on a Mac mini: ChatGPT opened the Chess app in under 30 seconds and "expertly executed eight moves in less than three minutes"; no errors in the chess or Journal tests. Verdict: "the days of clunky AI 'computer use' functionality are pretty much over", but "I don't recommend letting it dive into your sensitive files and apps." Claude's desktop app also completed the task — [PCWorld](https://www.pcworld.com/article/3190769/chatgpt-can-now-control-your-whole-desktop-i-tested-it-with-chess.html) (opened)

### Inferences
- The big-vendor threat on Windows is OpenAI, not Microsoft or Google. Its Windows weakness is foreground-only operation (it takes over the session) and a paid work-tier requirement.
- Microsoft withdrawing agentic features amid user backlash is itself a demand signal: Windows users reject assistants that are pushed on them, which favours an opt-in, user-controlled product.
- None of the three is documented as local or offline; all process screen content in the cloud.

### Gaps
- No independent reliability test on Windows was found for any of the three; the one hands-on found was on macOS with two simple tasks.
- No December 2026 dated status page was found; the latest dated sources are October 2026 (Microsoft) and September 2026 (Google).
- Which ChatGPT plan includes "Work" mode, and which regions are excluded, was not stated on the page read.
- Whether Gemini Spark can operate Windows apps is unconfirmed.

## 6. Bangladesh and India: do freelancers and small businesses pay for AI tools, how, and at what price points?

### Takeaway
Bangladeshi freelancers and students do pay for AI, but mostly through local resellers of shared accounts at about Tk 400 a month paid by bKash or Nagad, because official plans cost Tk 2,400–2,500 and need an international card. In India, OpenAI's ₹399 plan with UPI shows the price point at which a global vendor expects a price-sensitive market to pay.

### Cited Findings
Bangladesh:
- ChatGPT Plus costs Tk 2,400–2,500 a month officially and about Tk 400 through resellers; Canva Pro and VPNs cost Tk 1,500–1,800 officially and Tk 150–350 through resellers — [The Business Standard, 4 Jun 2026](https://www.tbsnews.net/tech/unofficial-subscription-market-booming-bangladesh-heres-why-1453721) (opened)
- Resellers take payment by bKash and Nagad in local currency. "A large number of users in Bangladesh still do not have access to international payment cards" — [The Business Standard](https://www.tbsnews.net/tech/unofficial-subscription-market-booming-bangladesh-heres-why-1453721) (opened)
- One reseller, Bongo Digital, serves 30–50 customers a day — [The Business Standard](https://www.tbsnews.net/tech/unofficial-subscription-market-booming-bangladesh-heres-why-1453721) (opened)
- Freelancer Sourav Biswas: "For most freelancers, paying full international prices for several tools together becomes almost impossible" — [The Business Standard](https://www.tbsnews.net/tech/unofficial-subscription-market-booming-bangladesh-heres-why-1453721) (opened)
- Student Aniruddha Biswas: "Usually, a group of students purchases subscriptions together through local sellers to reduce costs" — [The Business Standard](https://www.tbsnews.net/tech/unofficial-subscription-market-booming-bangladesh-heres-why-1453721) (opened)
- Dhaka University's BM Mainul Hossain: "Global pricing is often too high for a country like Bangladesh." — [The Business Standard](https://www.tbsnews.net/tech/unofficial-subscription-market-booming-bangladesh-heres-why-1453721) (opened)
- Context in the same article: about 650,000 freelancers (ICT Division), a sector of about $1 billion a year, and a 2025 study finding many freelancers earn under $209 a month. Experts warn that shared accounts expose prompts and personal data, and some resellers ask for passwords or remote access — [The Business Standard](https://www.tbsnews.net/tech/unofficial-subscription-market-booming-bangladesh-heres-why-1453721) (opened)
- A reseller lists a personal ChatGPT Plus account at Tk 2,850 a month — [promotional post on teachers.gov.bd](https://www.teachers.gov.bd/blog/details/846409) (search summary only; promotional, not independent)
- Telenor Asia's "Digital Lives Decoded: Bangladesh" surveyed 1,000 connected people aged 16–64: about 90% use AI in some form, 44% at work, 48% on social media; 37% of women have used AI at work against almost half of men; lack of transparency in data use is a rising concern among work users — [The Daily Star, 7 May 2025](https://www.thedailystar.net/business/news/90-people-use-ai-some-form-44-work-3889451) (opened)
- A letter to the editor says Bangladesh has over 650,000 freelancers who use ChatGPT, Midjourney and Copilot; the "30% of freelancers embracing AI" in its headline has no survey source in the text — [The Financial Express, 4 Jun 2025](https://today.thefinancialexpress.com.bd/print/gig-economy-30-freelancers-embracing-ai-1748968409) (opened)
- OpenAI now publishes research posts in Bengali (bn-BD); its 10 Nov 2026 post with Upwork found AI-related job postings broadened about 45% from early 2023 to late 2025 and carry larger fixed-price budgets, with no Bangladesh or India breakdown — [OpenAI](https://openai.com/bn-BD/index/ai-effect-on-freelance-work/) (opened)

Bangla-language AI products (none with user numbers; all search summary only):
- Verbex.ai (formerly Hishab), Bangla voice AI — [The Business Standard](https://www.tbsnews.net/features/panorama/voice-possibility-how-verbexai-giving-ai-bangladeshi-accent-1138101)
- Intelsense AI's Sense.ai with the Ekush Bangla LLM — [Dhaka Tribune](https://www.dhakatribune.com/amp/business/339934/intelsense-ai-introduces-sense.ai-country%E2%80%99s-first)
- Banglalink's AI chat engine inside MyBL and RYZE — [Dhaka Tribune](https://www.dhakatribune.com/business/370103/banglalink-launches-ai-powered-chat-engine)
- A government plan for "Saathi", described as a Bangladeshi Siri — [The Daily Star](https://www.thedailystar.net/node/3492681)

India:
- OpenAI launched ChatGPT Go in India at ₹399 a month (about $4.60) in August 2025, against ₹1,999 for Plus, with rupee billing and UPI — [TechCrunch, 18 Aug 2025](https://techcrunch.com/2025/08/18/openai-launches-a-sub-5-chatgpt-plan-in-india) (search summary only)
- Plus (₹1,999) and Pro (₹19,999) can also be paid by UPI — [Free Press Journal](https://www.freepressjournal.in/tech/chatgpt-rolls-out-india-pricing-upi-payments-now-accepted) (search summary only)
- ChatGPT Go later launched globally at $8 a month, with India at about half that — [Inc42](https://inc42.com/buzz/openai-launches-cheapest-chatgpt-plan-at-inr-399-in-india/) (search summary only; the global-price detail came from the search summary and its exact source page was not identified)

### Inferences
- The revealed price point for a Bangladeshi freelancer or student is about Tk 150–450 a month ($1.25–$4) per tool, paid by mobile wallet. Official $20 plans are paid by a minority. A local product that takes bKash/Nagad at a price in that band removes both stated barriers (price and cards).
- A one-time licence or a low local-currency price for a local-first app competes with shared accounts on cost and beats them on privacy, because shared accounts expose prompts to strangers.
- Bring-your-own-key designs carry a hidden cost for this market: the user still needs an international card to buy API credit. Free-tier keys or a local model matter more here than elsewhere.

### Gaps
- No survey of AI tool usage or spending among Bangladeshi freelancers or students with a stated sample was found; the "30%" figure has no source.
- No user numbers for any Bangla-language AI product were found.
- No count of paying ChatGPT subscribers in India or Bangladesh was found; an India revenue figure of $3.6 million appeared in a search summary without a date and is not relied on.
- Bangladeshi small businesses (as opposed to freelancers and students) were not covered by any source found.
- Bangladesh dual-currency card limits and the status of official local-currency billing were not found.

## 7. Offline Bangla speech on an ordinary PC: CPU speed and accuracy

### Takeaway
No published benchmark gives both CPU speed and Bangla accuracy for a speech-to-text model; the only CPU figure found is for text-to-speech, where a 4.5M-parameter Bengali voice runs about 46 times faster than real time on two CPU threads. Published Bangla fine-tune results put Whisper at about 29–33% word error rate against 14% for Wav2Vec-BERT, so a Whisper fine-tune is not automatically the accurate choice.

### Cited Findings
Speech-to-text accuracy:
- Fine-tuned on about 86 hours (Common Voice 17 Bangla plus OpenSLR), best results: Wav2Vec-BERT WER 14.42% / CER 2.67%; Whisper large-v2 WER 28.86% / CER 7.47%; Whisper small WER 32.17% / CER 18.17% (the paper's text gives 32.61% for the last, an internal inconsistency). Training was on GPUs; no inference speed is reported — [arXiv 2507.01931](https://arxiv.org/html/2507.01931v1) (opened)
- Same paper: Whisper small ran out of memory on an RTX 3060 (12 GB) above 20k training samples and Whisper large-v2 would not train on it; Wav2Vec-BERT trained on both machines — [arXiv 2507.01931](https://arxiv.org/html/2507.01931v1) (opened)
- AI4Bharat IndicConformer 600M multilingual covers Bengali (`bn`) among 22 languages, 600M parameters, MIT licence, ONNX-tagged, 198,853 downloads last month. Its card reports no Bengali WER (only Hindi 13.2 on Vaani) and no CPU speed, and now recommends the newer "Indic-Transcribe" — [Hugging Face model card](https://huggingface.co/ai4bharat/indic-conformer-600m-multilingual) (opened)
- A December 2026 preprint concludes zero-shot Whisper is inadequate for real-world Bengali and needs domain adaptation — [Preprints.org 202612.0608](https://www.preprints.org/manuscript/202612.0608) (search summary only)
- A paper on Whisper for Indian languages including Bengali reports that a modified tokenizer gives the fastest inference and prompt-tuning the best WER; no CPU real-time factors were seen — [arXiv 2412.19785](https://arxiv.org/html/2412.19785v1) (search summary only)

Text-to-speech on CPU:
- tiny-swara, a Bengali TTS model with one female and one male voice: 4,537,483 parameters; INT8 ONNX file 8.24 MiB; 103 ms to generate 4.75 s of audio on 2 CPU threads (real-time factor 45.9×), plus about 70 ms phonemization with espeak-ng; 24 kHz output; Apache-2.0; 346 downloads last month — [Hugging Face model card](https://huggingface.co/Xeven7/tiny-swara) (opened)
- tiny-swara intelligibility (author's "preliminary benchmark", scored by AI4Bharat Indic-Transcribe): synthesized speech WER 13.28% / CER 4.39% against 13.16% / 2.38% for the human reference — [Hugging Face model card](https://huggingface.co/Xeven7/tiny-swara) (opened)
- A sherpa-onnx VITS model covering 13 Indic languages exists and needs a sherpa-onnx build with emotion input; language list not confirmed — [Hugging Face](https://huggingface.co/MatiasLin/sherpa-onnx-vits-rasa-13) (search summary only)
- BnTTS, a Bengali speaker-adaptation TTS, was trained on 3.85k hours of Bengali speech; no CPU speed seen — [arXiv 2502.05729](https://arxiv.org/html/2502.05729v1) (search summary only)

### Inferences
- Bangla text-to-speech on an ordinary CPU is a solved speed problem at small model sizes; naturalness is unmeasured (the only metric is intelligibility by an ASR scorer, published by the model's author).
- Bangla speech-to-text on CPU is the real risk. The most-downloaded Indic model is 600M parameters with GPU-oriented install notes, and the Whisper fine-tunes with published numbers sit near 30% WER on read speech. The project should measure real-time factor and WER on its own target hardware before promising offline Bangla.
- A 4.5M-parameter voice and a fast TTS path mean spoken Bangla replies are feasible offline even on low-end PCs common in Bangladesh.

### Gaps
- No CPU real-time factor was found for any Bangla Whisper fine-tune, IndicConformer or Indic-Transcribe.
- No Bengali WER for IndicConformer was found on its model card.
- No confirmed sherpa-onnx Bengali ASR model, Piper Bengali voice or MMS Bengali ONNX build with speed or quality figures was found; a third-party page lists Piper voices filtered by `bn` but the search summary did not confirm one exists ([tts.ai](https://tts.ai/voices/piper/?lang=bn), search summary only).
- A search summary mentioned a personal write-up of a CPU-oriented Whisper-small Bangla fine-tune (validation WER 33.8% against 29.1% for the full model, timed on a 4-thread CPU) but did not identify its page, so it is not cited as a finding.
- No listening-test (MOS) results for any small Bengali voice were found.
