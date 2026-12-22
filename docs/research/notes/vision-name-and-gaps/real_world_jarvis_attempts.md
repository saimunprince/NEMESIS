# Real-world attempts to build a "JARVIS"-like personal AI assistant (status as of 14 December 2026)

Method notes for the report writer:
- GitHub numbers (stars, forks, licence, created/last-push dates, open issues) were read from the public GitHub REST API on 2026-12-14. They are cited to the repository URL. A licence shown as "NOASSERTION" means GitHub could not match the licence file to a standard licence; the actual terms were not read and must be checked before any code reuse.
- Several late-2026 status checks came back empty (see each Gaps list). Where the newest source is from early or mid 2026, that is stated.
- Items marked "background knowledge, not verified this session" are in Gaps on purpose: no source was fetched for them.

## 1. Mark Zuckerberg's 2016 home "Jarvis": what it did, what he said was hard

### Takeaway
A single engineer with roughly 100 to 150 hours built a working home assistant in 2016, and his own write-up says the hard parts were device integration, context and open-ended requests, not speech recognition. He also found he typed to it more than he spoke, and wanted the phone, not a home device, as the main interface.

### Cited Findings
- Zuckerberg announced the personal challenge in January 2016 and published results in December 2016; press coverage puts the effort at roughly 100 to 150 hours. — [TechCrunch, Jan 2016](https://techcrunch.com/2016/01/03/iron-zuck), [Fast Company](https://www.fastcompany.com/3066478/mark-zuckerberg-jarvis)
- Shipped behaviour (in his own home only): recognised whether a visitor at the door was expected and let them in via a camera setup; played music when his child woke up; controlled Sonos speakers, a Samsung TV and a Nest camera. — [TIME via Fortune, 19 Dec 2016](https://fortune.com/2016/12/19/mark-zuckerberg-artificial-intelligence/)
- Hard part 1, integration: "we need more devices to be connected and the industry needs to develop common APIs and standards." — [Fortune](https://fortune.com/2016/12/19/mark-zuckerberg-artificial-intelligence/)
- Hard part 2, context: household members used different names for the same room ("living room" vs "family room"), so the system had to learn synonyms; more context was needed for open-ended requests. — [Fast Company](https://www.fastcompany.com/3066478/mark-zuckerberg-jarvis)
- Hard part 3, generalisation: "we still do not know how to take an idea from one domain and apply it to something completely different." — [Fortune](https://fortune.com/2016/12/19/mark-zuckerberg-artificial-intelligence/)
- Voice vs text: "when I have the choice of either speaking or texting, I text much more than I would have expected"; press summaries give the reason as not wanting to disturb others in the house. — [Fortune](https://fortune.com/2016/12/19/mark-zuckerberg-artificial-intelligence/), [CBS News](https://www.cbsnews.com/news/zuckerberg-shows-off-jarvis-his-smart-home-ai)
- Interface: "having the phone be the primary interface rather than a home device seems critical", because it works away from home. — [Fortune](https://fortune.com/2016/12/19/mark-zuckerberg-artificial-intelligence/)
- Outcome: never released. He said the code was too tied to his own home and personal information to open-source, while saying it "could be a great foundation to build a new product." — [Fortune](https://fortune.com/2016/12/19/mark-zuckerberg-artificial-intelligence/)

### Inferences
- The 2016 list of hard problems (integrations, context, cross-domain generalisation) is the same list that sank later products; LLMs solved language understanding but not integration or reliability.
- A voice-first product should still ship a first-class text path: the best-known "Jarvis" builder preferred text in shared spaces.
- "Too tied to my home to release" is the standard fate of personal Jarvis builds: a demo for one user is a different thing from a product.

### Gaps
- The original Facebook note "Building Jarvis" was not fetched; all quotes are via TIME/Fortune and other press.
- Background knowledge, not verified this session: the stack was Python, PHP and Objective-C with a Messenger bot and an iOS voice app, Crestron for lights/thermostat, and Morgan Freeman recorded the voice.

## 2. Corporate projects using the name or the idea: stated goals versus delivered results

### Takeaway
By 2026 the big companies' standalone "agent that drives a computer for you" products were mostly shut down or folded into other products (Mariner, Operator), while what survived were agents working inside the user's real browser or a user-approved folder, and coding-style agents. Voice assistants at scale (Alexa+, Gemini for Home, Siri) all shipped late and drew complaints about latency and regressions on basic commands.

### Cited Findings

Google (Project Jarvis / Project Mariner / Gemini agent)
- Project Mariner was unveiled 11 Dec 2024 as an agent that uses the web for the user, and was rolled out more widely in May 2025. — [TechCrunch, Dec 2024](https://techcrunch.com/2024/12/11/google-unveils-project-mariner-ai-Agents-to-use-the-web-for-you), [TechCrunch, May 2025](https://techcrunch.com/2025/05/20/google-rolls-out-project-mariner-its-web-browsing-ai-agent/)
- Mariner was shut down on 4 May 2026; its page says the technology "voyaged to other Google products" (Gemini Agent, Chrome auto browse, computer use in the Gemini API). — [TechSpot](https://www.techspot.com/news/112334-project-mariner-dead-but-google-browser-controlling-ai.html?rand=98523), [WebProNews](https://www.webpronews.com/google-shuts-down-project-mariner-as-browser-agents-give-way-to-smarter-ai-workflows/)
- Wired reported in March 2026 that Google reassigned Mariner staff to build an "OpenClaw-like" agent. — [Wired](https://www.wired.com/story/google-shakes-up-project-mariner-team-web-browsing-agents/), also [Winbuzzer, 21 Mar 2026](https://winbuzzer.com/2026/03/21/google-dismantles-browser-ai-team-coding-tools-surge-xcxwbn/)
- Replacement: Chrome auto browse launched 28 Jan 2026 for AI Pro ($19.99/month) and Ultra ($249.99/month) subscribers, running in the user's real browser. — [Google blog](https://blog.google/products-and-platforms/products/chrome/gemini-3-auto-browse/) (as summarised by [yage.ai commentary](https://yage.ai/share/google-project-mariner-shutdown-en-20260511.html))

Google Assistant to Gemini
- Google set 2 August 2027 as the date Gemini for Home fully replaces Google Assistant on speakers and displays; an earlier December 2025 report had expected 2026. — [Android Authority](https://androidauthority.com/google-assistant-to-gemini-upgrade-3741873), [9to5Google, 19 Dec 2025](https://9to5google.com/2025/12/19/google-assistant-gemini-2026/)
- Reported problems: multi-part commands work about half the time; readers suspect Assistant was allowed to degrade; Google Home Premium (from $10/month) is needed for Gemini Live and AI automations. — [Android Authority](https://androidauthority.com/gemini-for-home-opinion-shift-3738432), [Android Authority, impressions](https://www.androidauthority.com/gemini-for-google-home-impressions-3633043)

Microsoft (JARVIS/HuggingGPT, Copilot)
- microsoft/JARVIS (HuggingGPT, paper arXiv 2303.17580, NeurIPS 2023) used an LLM as a controller to plan tasks and call Hugging Face expert models. It is a research artefact: 25,907 stars, MIT, created 30 Mar 2023, last push 29 Jul 2025, 4,397 open issues. — [GitHub](https://github.com/microsoft/JARVIS), [paper](https://arxiv.org/pdf/2303.17580.pdf)
- One how-to article says the hosted Hugging Face demo was taken down; not confirmed against Microsoft or Hugging Face. — [Beebom](https://beebom.com/how-use-microsoft-jarvis-hugginggpt/amp/)
- 16 Oct 2025: Microsoft announced "Making every Windows 11 PC an AI PC": opt-in "Hey Copilot" wake word (wake-word spotting on device, English only), Copilot Vision (sees the screen with permission) and an experimental preview of Copilot Actions acting on local files, first for Insiders in Copilot Labs. — [Windows blog](https://blogs.windows.com/windowsexperience/2025/10/16/making-every-windows-11-pc-an-ai-pc/), [Microsoft support](https://support.microsoft.com/en-us/Microsoft-Copilot/copilot-wake-word-hey-copilot)
- Engadget framed this as a "gamble" and said the voice and vision features are cloud-based (the wake word itself is local per Microsoft). — [Engadget](https://www.engadget.com/computing/microsofts-next-windows-11-ai-gamble-just-say-hey-copilot-130000875.html)
- Early 2026: after user backlash Microsoft reportedly pulled back Copilot placements in Windows 11 (notifications, Settings, new in-app Copilot buttons paused) and put Recall under review; reports rest on unnamed sources via Windows Central. — [gHacks, 31 Jan 2026](https://www.ghacks.net/2026/01/31/microsoft-starts-dialing-back-windows-11-ai-features-after-user-backlash/), [Tom's Guide](https://www.tomsguide.com/computing/windows-operating-systems/microsoft-is-reportedly-pulling-back-on-stuffing-windows-11-with-ai-and-i-couldnt-be-happier)
- Windows Central's reading: "Microsoft's real AI problem on Windows 11 isn't the tech, it's trust." — [Windows Central](https://www.windowscentral.com/microsoft/windows-11/user-reactions-show-microsofts-ai-problem-on-windows-11-isnt-technical-its-trust)
- Recall history: launch delayed over privacy and security concerns, then made opt-in with Windows Hello required. — [Computerworld](https://www.computerworld.com/article/2147736/microsoft-delays-recall-launch-amid-privacy-and-security-concerns.html), [SecurityWeek](https://www.securityweek.com/microsoft-bows-to-public-pressure-disables-controversial-windows-recall-by-default/amp/)

NVIDIA (G-Assist)
- Project G-Assist is an on-device assistant in the NVIDIA app for RTX PCs: tunes system and game settings, controls peripherals, and takes plug-ins. An August 2025 update moved to a smaller model using 40% less VRAM and extended support to RTX GPUs with 6 GB or more. — [NVIDIA blog](https://blogs.nvidia.com/blog/rtx-ai-garage-gamescom-g-assist-rtx-remix), [Notebookcheck](https://www.notebookcheck.net/Nvidia-expands-Project-G-Assist-with-plug-in-hub-leaner-model-and-wider-RTX-support.1089322.0.html)
- Later versions: v0.2 added Reasoning and Flash modes and in-app plug-in download with no restart; v0.2.2 added an Elgato Stream Deck plug-in via MCP and a plug-in builder; community plug-ins (Discord, Twitch, Spotify, IFTTT, Corsair, Logitech and others) are distributed through mod.io. — [NVIDIA G-Assist page](https://www.nvidia.com/en-us/software/nvidia-app/g-assist/), [TweakTown](https://www.tweaktown.com/news/107134/nvidias-g-assist-can-now-download-and-install-its-own-plugins-all-you-need-to-do-is-ask/index.html)

Amazon (Alexa, Alexa+)
- Axios (Nov 2022): voice assistants became a fixture in millions of homes but did not hit revenue targets; most use is simple tasks such as weather or calls; deep cuts followed. — [Axios](https://www.axios.com/2022/11/29/voice-assistant-siri-alexa-apple-amazon)
- Alexa+ opened to all US users on 4 Feb 2026 after nearly a year of limited early access; included with Prime, $19.99/month otherwise; Amazon said 97% of devices it ever shipped can run it. — [TechCrunch](https://techcrunch.com/2026/02/04/alexa-amazons-ai-assistant-is-now-available-to-everyone-in-the-u-s/)
- Complaints: Prime members auto-upgraded without opting in; 4 to 5 second responses for basic commands such as turning on lights; previously working commands became unstable. — [TechRepublic](https://www.techrepublic.com/article/news-amazon-auto-enables-alexa-plus-prime-members/), [TechRadar](https://www.techradar.com/ai-platforms-assistants/were-definitely-beta-testing-this-technology-is-alexa-really-bad-or-are-our-expectations-for-free-services-too-high), [9to5Mac, Aug 2025](https://9to5mac.com/2025/08/09/alexa-plus-launch-bugs-delays-siri-comparison/)
- Late-2026 pieces still list slow responses, instability of old commands and forced switching as the main US complaints. — [SmartScope, 31 Oct 2026](https://smartscope.blog/en/blog/alexa-weaknesses-us-complaints-it-still-cannot-2026/) (low-authority blog), [CO/AI, Dec 2026](https://getcoai.com/news/amazons-100b-ai-bet-stumbles-as-alexa-plus-disappoints-users) (newsletter)

Apple (Siri)
- Apple officially acknowledged delaying the personalised Siri features first promised for iOS 18. — [GSMArena](https://www.gsmarena.com/apple_officially_acknowledges_delaying_siris_new_ai_features-news-66860.php)
- January 2026: Apple licensed a custom Google Gemini model for Siri. February 2026: Bloomberg-sourced reports said the features slipped past iOS 26.4 because internal builds were sluggish. — [9to5Mac, 11 Feb 2026](https://9to5mac.com/2026/02/11/apple-reportedly-pushing-back-gemini-powered-siri-features-beyond-ios-26-4/), [Macworld](https://www.macworld.com/article/3058849/apple-just-cant-get-siri-working-right.html)
- 8 June 2026 (WWDC): Apple announced "Siri AI" for iOS 27: Gemini-based, a standalone app, visual intelligence and cross-app actions; English first; not available in the EU or China at launch; developer beta the same day. — [The Next Web](https://thenextweb.com/news/apple-wwdc-2026-siri-ai-gemini-ios-27), [9to5Mac](https://9to5mac.com/2026/06/08/new-siri-whats-new/), [Quartz](https://qz.com/apple-siri-ai-google-gemini-wwdc-2026-060826)

OpenAI (Operator, ChatGPT agent, Atlas, Codex)
- OpenAI's Computer-Using Agent scored 38.1% on OSWorld and 58.1% on WebArena, against 72.4% for humans on OSWorld. — [OpenAI](https://openai.com/index/computer-using-agent/) (as summarised by [yage.ai](https://yage.ai/share/google-project-mariner-shutdown-en-20260511.html))
- Commentary sources say Operator launched January 2025 and was shut down as a standalone product in August 2025, with unreliable purchase flows and anti-bot blocking given as reasons; Instant Checkout was also shut down (CNBC, 20 Mar 2026, cited there). — [yage.ai commentary, 11 May 2026](https://yage.ai/share/google-project-mariner-shutdown-en-20260511.html) (secondary; not checked against OpenAI)
- Search summaries also reported: ChatGPT agent fell below 1 million weekly users; the Atlas browser was due to stop working on 9 Aug 2026 with agent features moving into the ChatGPT app and a Chrome extension; Codex positioned as the general agent engine, including a macOS "computer use" plug-in. — [Zenken landscape piece](https://ai.zenken.co.jp/en/post/ai-agent-landscape-2026/), [OpenAI Codex docs](https://developers.openai.com/codex/app/computer-use) (first two claims are secondary and unverified)
- OpenAI hired OpenClaw's creator Peter Steinberger (announced 14 to 15 Feb 2026) to lead personal-agent work; OpenClaw moved to an independent foundation that OpenAI supports. — [The Register](https://www.theregister.com/2026/02/16/open_ai_grabs_openclaw), [Fortune](https://fortune.com/2026/02/15/openai-openclaw-ai-agent-developer-peter-steinberg-moltbot-clawdbot-moltbook/)

Anthropic (computer use, Claude for Chrome, Cowork)
- Computer use was announced in October 2024 as a beta. — [Anthropic](https://www.anthropic.com/news/3-5-models-and-computer-use)
- Cowork launched 12 Jan 2026 as a research preview in the Claude Desktop macOS app ("Claude Code for the rest of your work"), first for Max subscribers, extended to $20/month Pro on 16 Jan 2026. It works in a folder the user grants: read, edit and create files there; web tasks go through the Claude Chrome extension; third-party apps through Connectors. — [Fortune, 13 Jan 2026](https://fortune.com/2026/01/13/anthropic-claude-cowork-ai-agent-file-managing-threaten-startups), [VentureBeat](https://venturebeat.com/technology/anthropic-launches-cowork-a-claude-desktop-agent-that-works-in-your-files-no), [Engadget](https://www.engadget.com/ai/anthropic-made-a-version-of-its-coding-ai-for-regular-people-193000363.html)
- Anthropic's own announcement spent considerable space on risks; Simon Willison flagged prompt injection (hidden instructions that damage the computer or steal data). — [Simon Willison, 12 Jan 2026](https://simonwillison.net/2026/jan/12/claude-cowork)
- Commentary: the standalone computer-use VM path did not become a product, while Claude for Chrome (in the user's real browser, Quick Mode added March 2026) is alive. — [yage.ai commentary](https://yage.ai/share/google-project-mariner-shutdown-en-20260511.html), [Anthropic blog](https://claude.com/blog/claude-for-chrome)
- Source conflict: the yage.ai piece gives Cowork's launch as March 2026 "per Wired"; Fortune, VentureBeat, Engadget and Simon Willison all date it 12 Jan 2026. The January date is the better-sourced one.
- Perplexity's Comet shopping agent was blocked on Amazon by a preliminary injunction in March 2026 ("user permission but not Amazon authorization"). — [GeekWire](https://www.geekwire.com/2026/judge-blocks-perplexitys-ai-bot-from-shopping-on-amazon-in-early-test-of-agentic-commerce/)

### Inferences
- Pattern in shipped behaviour: agents that start a fresh cloud browser fail (no cookies, anti-bot systems, wrong purchases); agents that act inside the user's own signed-in browser or a user-granted folder survive. A desktop assistant already sits on the user's machine with the user's sessions, which is the surviving position.
- Scope narrowing is how the large vendors made agents safe enough to ship: Cowork's folder grant, Copilot Actions in a Labs preview, Recall made opt-in. Explicit, visible permission is now the expected baseline.
- Every mass-market voice upgrade (Alexa+, Gemini for Home, Siri) was criticised first for being slower and less dependable on the old basic commands. Putting an LLM in the path of "turn on the light" is a regression unless simple commands keep a fast path.
- Microsoft's Windows retreat shows that an assistant pushed into every surface without being asked produces a trust backlash even when the technology works. Opt-in and quiet by default is safer.
- G-Assist shows a narrow, local, hardware-specific assistant with plug-ins can keep shipping updates; there is no evidence here of wide adoption.

### Gaps
- No source found for whether iOS 27 "Siri AI" shipped in autumn 2026 or how it was reviewed; newest evidence is the June 2026 announcement and beta.
- No usage numbers found for Alexa+, Copilot voice/Vision/Actions, G-Assist or Gemini Agent. Whether Copilot Actions left preview by December 2026 was not confirmed.
- Operator's shutdown date, ChatGPT agent's weekly users and the Atlas end date come from secondary commentary only; OpenAI primary pages were not fetched.
- ChatGPT Voice on desktop: nothing specific was retrieved this session.
- Background knowledge, not verified this session: Google's agent was first leaked under the codename "Project Jarvis" (The Information, Oct 2024) before being announced as Project Mariner; NVIDIA's conversational-AI SDK launched as "Jarvis" and was renamed "Riva" in 2021 (the search run found no confirmation either way).

## 3. AI hardware assistants: what failed, what worked, reasons given

### Takeaway
The dedicated AI gadgets of 2024 to 2025 failed commercially: Humane was shut down and sold for parts, Rabbit survives in a weak state, Limitless was bought and its pendant withdrawn, Friend became a symbol of anti-AI backlash, and OpenAI's own device slipped to 2027. Reviews consistently blamed slow, unreliable answers, a required subscription and doing less than a phone; the one form factor with broadly positive reviews (Meta's display glasses) reduced its reliance on voice.

### Cited Findings

Humane AI Pin
- Humane raised about $230 million; HP bought most assets (CosmOS, staff, 300+ patents) for $116 million on 18 Feb 2025; the Pin business was excluded and devices stopped working on 28 Feb 2025 (no calls, messages, AI queries or cloud). — [TechCrunch](https://techcrunch.com/2025/02/18/humanes-ai-pin-is-dead-as-hp-buys-startups-assets-for-116m), [Tom's Hardware](https://www.tomshardware.com/peripherals/hp-buys-humane-ai-start-up-for-us-usd116-million-halts-sales-discontinues-ai-pin-support-offers-refunds)
- Humane had sought $750 million to $1 billion in a sale in May 2024 (Bloomberg). — [Fortune](https://fortune.com/2025/02/19/hp-humane-deal-ai-pin-shutting-down/)
- Reasons reported: poor reviews from launch (Marques Brownlee called it the worst product he had reviewed); returns outpacing sales by late summer 2024; a mandatory $24/month subscription; a charging-case battery fire warning. — [heise](https://heise.de/-10287393), [Tom's Guide](https://www.tomsguide.com/ai/the-humane-ai-pin-is-officially-dead-and-hp-is-picking-up-humanes-leftovers)

Rabbit R1
- August 2024: Rabbit improved chats and timers but the promised app-operating "large action model" was still missing. — [TechCrunch, 8 Aug 2024](https://techcrunch.com/2024/08/08/rabbits-r1-refines-chats-and-timers-but-its-app-using-action-model-is-still-mia)
- Still operating in 2026: firmware continues (rabbitOS 2.3 adds Hermes Agent support; OS3 generally available); OpenClaw integration added as an alpha in January 2026, with the user supplying their own gateway. — [Rabbit updates page](https://www.rabbit.tech/updates), [Yanko Design](https://www.yankodesign.com/?p=615622)
- Tom's Guide reported employees saying they had not been paid for months while the company teased next-generation hardware. — [Tom's Guide](https://www.tomsguide.com/ai/whats-next-for-rabbit-employees-say-they-havent-been-paid-for-months-while-company-teases-new-ai-hardware)
- A review updated 5 Aug 2026 says the device still ships and gets updates but app coverage remains narrow. — [Layer3Labs](https://www.layer3labs.io/gear/reviews/rabbit-r1) (review site, not a primary source)

Friend pendant
- $129 always-listening pendant that texts comments to the phone; founder Avi Schiffmann (22) raised about $7 million and spent over $1 million on a New York subway campaign (11,000 car cards, 1,000 platform posters, 130 panels) in autumn 2025. — [Fortune, 1 Oct 2025](https://fortune.com/2025/10/01/who-is-avi-schiffmann-friend-ai-pendant-necklace/)
- The ads were widely defaced ("AI is not your friend"); Schiffmann said the backlash was "all according to plan"; he also admitted the pendant has "plenty of issues" and that he does not yet know how to make the business profitable. — [Fast Company Q&A](https://www.fastcompany.com/91413814/friend-ai-ad-campaign-founder-qa), [Futurism](https://futurism.com/future-society/ai-friend-startup-overwhelmed-hatred)
- Reviews: uncomfortable to wear around people who had not consented to being recorded; struggled to perform in hands-on tests. — [Fortune review, 3 Oct 2025](https://fortune.com/2025/10/03/friend-ai-necklace-review-avi-schiffmann/)
- Sacra estimated about $348K in sales as of September 2025 and described Friend as pivoting towards software. — [Sacra](https://sacra.com/research/why-meta-bought-limitless/)
- A later headline claims the necklace "now has 200K users"; the article body was not read, so the definition of "user" is unknown. — [AOL syndication](https://www.aol.com/articles/controversial-ai-necklace-now-200k-193600772.html)

Limitless (formerly Rewind)
- Meta acquired Limitless on 5 Dec 2025 (terms undisclosed). Pendant sales to new customers ended; existing customers supported for at least a year and moved to the Unlimited plan free; the Rewind desktop app was sunset with screen and audio capture disabled from 19 Dec 2025; service ended on that date in the EU, UK, Brazil, China, Israel, South Korea and Turkey. — [Engadget](https://www.engadget.com/ai/metas-latest-acquisition-suggests-hardware-plans-beyond-glasses-and-headsets-212930339.html), [Neowin](https://www.neowin.net/news/meta-acquires-ai-startup-limitless-ending-sales-of-its-popular-pendant-wearable)
- Sacra's reading: pendant-style experiences will end up inside glasses. — [Sacra](https://sacra.com/research/why-meta-bought-limitless/)

Meta Ray-Ban Display
- Reviews were broadly positive with caveats: Engadget praised the Neural Band as "very accurate" and noted it "reduces reliance on voice commands", but called the frames chunky; Gizmodo said impressive hardware "limited by its lack of apps"; Tom's Guide found the display readable. — [Engadget](https://www.engadget.com/wearables/meta-ray-ban-display-review-chunky-frames-with-impressive-abilities-193127070), [Gizmodo](https://gizmodo.com/meta-ray-ban-display-smart-glasses-review-is-this-the-future-we-really-want-2000679520), [Tom's Guide](https://www.tomsguide.com/computing/smart-glasses/meta-ray-ban-display-review)
- Sold only with an in-store demo in selected cities at first. — [Best Buy listing/seller response](https://www.bestbuy.com/product/meta-ray-ban-display-neural-band--ai-glasses-with-in-lens-display-shiny-frame-large-band-size-2-black/J3LHRV8TWH/sku/6642480/reviews)

OpenAI / Jony Ive device
- Original goal: ship before the end of 2026. A February 2026 court filing said the first device will not ship to customers before the end of February 2027, and the "io" name will not be used. — [MacRumors, 10 Feb 2026](https://www.macrumors.com/2026/02/10/openais-jony-ive-designed-device-delayed-to-2027/), [9to5Mac](https://9to5mac.com/2026/02/10/jony-ives-ai-hardware-is-delayed-to-2027-and-wont-be-called-io/)
- Reported unresolved problems (via the Financial Times): the device's "personality", privacy handling for an always-on device, and compute capacity. — [Windows Central](https://www.windowscentral.com/artificial-intelligence/openais-jony-ive-ai-device-delayed-beyond-2026-over-privacy-compute-and-personality-issues)

### Inferences
- The failed devices shared four traits: slower and less reliable than taking out a phone; cloud-dependent so the product dies with the company (Humane bricked in ten days, Rewind capture disabled in two weeks); a subscription on top of hardware; and marketing far ahead of shipped behaviour (Rabbit's action model).
- A desktop app avoids the hardware trap (no new device, the mic/screen/keyboard already exist) but inherits the other three risks. Local-first operation is a direct answer to "it stopped working when the company did".
- Always-listening is socially costly. Friend's backlash and Limitless's exit from the EU/UK on acquisition suggest ambient recording of other people is both a reputational and a regulatory liability.
- Even OpenAI with Jony Ive is stuck on "personality" and privacy for an always-on assistant, which suggests these are real product problems and not merely startup execution failures.
- The best-reviewed wearable succeeded by adding a silent input (wrist gestures) and a display. That matches Zuckerberg's 2016 text-over-voice finding.

### Gaps
- No sales or active-user figures found for Meta Ray-Ban Display, Rabbit R1 in 2026 or Friend (beyond the Sacra estimate and an unread "200K users" headline).
- No report found of a failed Meta Ray-Ban Display stage demo in this session's results (the September 2025 Connect keynote is often cited for one; not verified here).
- Rabbit's response to the unpaid-staff report was not found. Whether a second Rabbit device shipped in 2026 is unknown.
- No post-February-2026 update found on the OpenAI device.

## 4. Earlier assistant failures and lessons: Cortana, Google Assistant, Viv, Magic Leap, Clippy

### Takeaway
The older failures were about distribution, interruption and economics more than raw capability: Cortana lost its platform, Clippy interrupted people, assistants in general never earned their cost, and Magic Leap spent billions before proving a daily use.

### Cited Findings
- Cortana: analysts tie its end to the death of Windows Phone ("a PC-based voice assistant just isn't a strong enough proposition") and to weak third-party support for its speaker push. — [Tom's Guide](https://tomsguide.com/us/cortana-is-dead,news-29308.html), [BetaNews, 2018](https://betanews.com/2018/11/18/microsoft-cortana-failure-echo-dot)
- Voice assistants broadly: by late 2022 they faced deep cuts because they had not delivered revenue; use stayed on simple tasks such as weather and calls. — [Axios, 29 Nov 2022](https://www.axios.com/2022/11/29/voice-assistant-siri-alexa-apple-amazon)
- Reliability: a Computerworld column cites a test in which assistants from the major firms failed to answer shopping-related queries properly 65% of the time. — [Computerworld](https://www.computerworld.com/article/3403332/downfall-virtual-assistant.html)
- Google Assistant: being retired in favour of Gemini, with a final date of 2 Aug 2027 on home devices; Google expressed regret for the substandard Assistant experience during the transition. — [Android Authority](https://androidauthority.com/google-assistant-to-gemini-upgrade-3741873), [9to5Google, Apr 2026](https://9to5google.com/2026/04/16/what-is-happening-with-the-google-assistant-video/)
- Viv / Bixby: Samsung bought Viv (founded 2014 by Siri's principal inventors) to strengthen its assistant, yet reviewers in 2018 still found Bixby's speech recognition "a big step behind" Google Assistant and Siri. — [TechCrunch, 8 Mar 2018](https://techcrunch.com/2018/03/08/samsungs-galaxy-s9-deserves-better-than-bixby/?ncid=rss), [Tom's Guide](https://www.tomsguide.com/us/whats-wrong-with-samsung-bixby,news-25502.html)
- Clippy: lessons drawn by commentators are that it was intrusive with often unnecessary suggestions, and was tuned for the first encounter instead of repeated use ("Optimize for repeated use, not just first time use"). — [Medium, "5 Lessons from Microsoft's Clippy"](https://medium.com/twentybn/5-lessons-from-clippys-failure-efc69297eac1), [YourStory](https://yourstory.com/2023/08/microsoft-product-failures-lessons)
- Magic Leap: investors put in around two billion dollars before there was a product to show; it left the consumer market in 2020 for enterprise. — [BGR](https://www.bgr.com/2268221/overhyped-gadgets-flopped/), [Fast Company](https://www.fastcompany.com/90831790/lessons-from-8-worst-tech-product-failures-all-time)

### Inferences
- An assistant that speaks up unasked must be right and well-timed almost every time; Clippy's lesson applies directly to proactive features (briefings, suggestions, interjections).
- Novelty carries a first session, not a habit. Design and measure for the hundredth use.
- Free assistants trained users to expect weather, timers and music control; a paid assistant has to do work those never did, and do it reliably, because the simple tier is already free everywhere.
- Viv shows that a strong team and architecture do not rescue an assistant bolted onto a platform whose owner has other priorities.

### Gaps
- No single authoritative post-mortem for Cortana or Google Assistant was retrieved; the findings are analyst and press opinion.
- Background knowledge, not verified this session: Viv was demoed publicly in May 2016 and bought by Samsung in October 2016 for a reported ~$215 million; Cortana's standalone Windows app was retired in 2023; Clippy shipped in Office 97 and was off by default from Office XP.

## 5. Stanford OpenJarvis and the most-starred open-source Jarvis-style projects

### Takeaway
OpenJarvis is a Stanford research framework for running personal agents on local models with energy and cost as measured constraints; it is CLI and framework first, with spoken output only in its morning digest, and its README describes no general voice conversation or PC control. The open-source projects that actually won mass adoption in 2026 were general "do things" agents (OpenClaw, Hermes Agent), while repositories literally named "Jarvis" stay small and their most-discussed issues are install and audio failures.

### Cited Findings

OpenJarvis (github.com/open-jarvis/OpenJarvis)
- What it is: "Personal AI, On Personal Devices"; a framework to build agents that "run locally by default, calling the cloud only when truly necessary"; positioned as both research platform and production foundation "in the spirit of PyTorch". — [README](https://raw.githubusercontent.com/open-jarvis/OpenJarvis/main/README.md)
- Who: Hazy Research and the Scaling Intelligence Lab at Stanford SAIL, part of the Intelligence Per Watt initiative. Authors include Jon Saad-Falcon, Avanika Narayan, Christopher Ré and Azalia Mirhoseini. Sponsors listed: Laude Institute, Stanford Marlowe, Google Cloud, Lambda Labs, Ollama, IBM Research, Stanford HAI. Paper: arXiv 2605.17172. — [README](https://raw.githubusercontent.com/open-jarvis/OpenJarvis/main/README.md), [Stanford publication page](https://scalingintelligence.stanford.edu/pubs/openjarvis/)
- Architecture: five primitives (Intelligence, Engine, Agents, Tools & Memory, Learning); evaluation that treats energy, FLOPs, latency and dollar cost as first-class alongside accuracy; a learning loop that improves from local trace data. — [Stanford publication page](https://scalingintelligence.stanford.edu/pubs/openjarvis/), [Hazy Research retrospective, 15 May 2026](https://hazyresearch.stanford.edu/blog/2026-05-15-minions-to-openjarvis-retrospective)
- Features per README: `jarvis` CLI chat; browser GUI (`jarvis gui`); desktop installers (.exe, .dmg, .deb, .rpm, .AppImage); `jarvis serve` exposing an OpenAI-compatible local API; 8 built-in agents (morning_digest, deep_research, orchestrator, native_react, native_openhands, simple, monitor_operative, operative); one OAuth flow for Gmail/Calendar/Tasks via `jarvis connect gdrive`; skills installable from Hermes Agent (~150) and OpenClaw (~13,700 community skills) using the agentskills.io format; skill optimisation from the user's own traces. Installer sets up uv, a Python venv, Ollama and a starter model. — [README](https://raw.githubusercontent.com/open-jarvis/OpenJarvis/main/README.md), [Ollama blog](https://ollama.com/blog/openjarvis)
- Voice and PC control: the README describes spoken audio only for the morning digest and does not mention general voice chat, computer control or messaging channels. — [README](https://raw.githubusercontent.com/open-jarvis/OpenJarvis/main/README.md)
- Licence: Apache 2.0. — [GitHub](https://github.com/open-jarvis/OpenJarvis)
- Adoption (GitHub API, 2026-12-14): 21,759 stars, 5,377 forks, 128 open issues, repo created 15 Feb 2026, pushed the same day as the check; latest release tag `desktop-v1.0.5` published 11 Nov 2026. v1.0 was released with the 15 May 2026 retrospective. — [GitHub](https://github.com/open-jarvis/OpenJarvis), [retrospective](https://hazyresearch.stanford.edu/blog/2026-05-15-minions-to-openjarvis-retrospective)
- The team's own findings: local models handle 88.7% of single-turn chat and reasoning queries; a hybrid local-cloud router cuts energy, compute and cost by 60 to 80% against a cloud baseline; local still trails cloud per query by 1.4 to 7.4x; chat and simple retrieval are "nearly saturated locally" while browser-based agentic tasks and coding still favour the cloud; "local and cloud compute are complements, not substitutes." — [README](https://raw.githubusercontent.com/open-jarvis/OpenJarvis/main/README.md), [retrospective](https://hazyresearch.stanford.edu/blog/2026-05-15-minions-to-openjarvis-retrospective)
- Most-commented issues are setup problems: desktop app cannot reach the memory service, cannot configure, git not detected, site SSL. — [GitHub issues](https://github.com/open-jarvis/OpenJarvis/issues)

Other open-source projects (GitHub API, 2026-12-14)

| Project | Stars | Licence | Created / last push | What it is | Weakness visible in sources |
|---|---|---|---|---|---|
| [openclaw/openclaw](https://github.com/openclaw/openclaw) | 396,142 | MIT | Nov 2025 / 14 Dec 2026 | "The AI that really does things. Any OS." General personal agent reached through chat channels | 10,616 open issues; a January 2026 audit reported 512 vulnerabilities, 8 critical |
| [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) | 271,976 | NOASSERTION | Jul 2025 / 14 Dec 2026 | "The agent that grows with you" | 56,032 open issues; licence not identified by GitHub |
| [openinterpreter/openinterpreter](https://github.com/openinterpreter/openinterpreter) | 69,070 | Apache-2.0 | Jul 2023 / 14 Dec 2026 | Now "a coding agent for open models"; README says it is a fork of OpenAI's Codex | No longer a general computer-control assistant; it pivoted to coding |
| [Fosowl/agenticSeek](https://github.com/Fosowl/agenticSeek) | 27,747 | GPL-3.0 | Feb 2025 / 9 Dec 2026 | "100% local alternative to Manus": browses, codes, plans; voice listed as "In progress" | README: "zero roadmap and zero funding"; GPL limits reuse in a closed product |
| [microsoft/JARVIS](https://github.com/microsoft/JARVIS) | 25,907 | MIT | Mar 2023 / 29 Jul 2025 | HuggingGPT research code | 4,397 open issues, no pushes since July 2025 |
| [open-jarvis/OpenJarvis](https://github.com/open-jarvis/OpenJarvis) | 21,759 | Apache-2.0 | Feb 2026 / 14 Dec 2026 | Local-first agent framework | No general voice or PC control in README |
| [leon-ai/leon](https://github.com/leon-ai/leon) | 17,779 | MIT | Feb 2019 / 14 Dec 2026 | Personal assistant started 2017, open-sourced 2019 | README: 2.0 alpha with desktop app "is not released yet"; docs describe the old version |
| [dnhkng/GLaDOS](https://github.com/dnhkng/GLaDOS) | 5,794 | MIT | Mar 2023 / Oct 2026 | Low-latency voice persona project | Persona demo, not a task assistant |
| [sukeesh/Jarvis](https://github.com/sukeesh/Jarvis) | 3,860 | MIT | Mar 2017 / Dec 2025 | Command-style assistant for Linux and macOS | Pre-LLM design; inactive for a year |
| [Priler/jarvis](https://github.com/Priler/jarvis) | 3,036 | NOASSERTION | Dec 2022 / Feb 2026 | Offline voice assistant in Rust + Tauri (Vosk STT, Rustpotter/Porcupine wake word) | README says it is outdated, "WIP", Russian only, NLU "Nothing yet" |
| [FatihMakes/Mark-LVIII](https://github.com/FatihMakes/Mark-LVIII) | 2,611 | NOASSERTION | Mar 2026 / 5 Dec 2026 | Voice assistant on the Gemini Live API that "can hear, see, speak, and control your computer" on Windows/macOS/Linux, with an Arc-reactor HUD; tied to a YouTube channel and a paid "Academy" plug-in store on Whop | Cloud-dependent (Gemini Live); 174 open issues, top ones are missing modules, "not speaking", "stuck on thinking" |
| [isair/jarvis](https://github.com/isair/jarvis) | 2,495 | NOASSERTION | Aug 2025 / 19 Nov 2026 | "Voice-first, local AI, personal memory, no subscription"; listens to a rolling transcript and joins when addressed by name; MCP tools; packaged for Windows/macOS/Linux | 207 open issues; top issues are crashes on model load, "can't hear", freezes after recognition, macOS unsigned-app block |
| [ethanplusai/jarvis](https://github.com/ethanplusai/jarvis) | 1,074 | NOASSERTION | Mar 2026 / Sep 2026 | Voice front end for Claude Code on macOS | Mac only; depends on Claude Code |
| [kishanrajput23/Jarvis-Desktop-Voice-Assistant](https://github.com/kishanrajput23/Jarvis-Desktop-Voice-Assistant) | 1,118 | MIT | Aug 2021 / Oct 2026 | Python desktop voice assistant for system commands | 2,810 forks vs 1,118 stars suggests tutorial/coursework use |

- OpenClaw security: a late-January 2026 audit (when it was Clawdbot) reported 512 vulnerabilities, eight critical; Cisco Talos called it a security nightmare; patches and further CVE fixes followed (v2026.1.30). — [Kaspersky](https://www.kaspersky.com/blog/openclaw-vulnerabilities-exposed/55263/), [SecurityWeek](https://www.securityweek.com/openclaw-security-issues-continue-as-secureclaw-open-source-tool-debuts/amp/), [Fortune, 12 Feb 2026](https://fortune.com/2026/02/12/openclaw-ai-agents-security-risks-beware/?rand=8593)
- OpenClaw naming: Clawdbot, then Moltbot, then OpenClaw, after a trademark dispute with Anthropic. — [Android Authority](https://www.androidauthority.com/openclaw-peter-steinberger-openai-3641150)
- Mark LVIII's README reports a tool-selection benchmark: 110 real requests in seven languages against the live model, raising correct tool choice from 90% to 99-100%; examples of earlier misfires include "thanks, that's all" shutting the app down and a greeting saved as a fact about the user. — [GitHub README](https://github.com/FatihMakes/Mark-LVIII)

How OpenJarvis differs from a voice-first desktop assistant with PC control
- OpenJarvis is a framework and research platform measured on efficiency (intelligence per watt), driven mainly from a CLI and presets; a voice-first desktop assistant is an end-user product measured on conversation latency and task completion. — [README](https://raw.githubusercontent.com/open-jarvis/OpenJarvis/main/README.md)
- OpenJarvis's README covers digest, research, code and monitoring agents plus Google connectors; it does not describe wake word, continuous speech conversation, screen understanding or mouse/keyboard/window control. — [README](https://raw.githubusercontent.com/open-jarvis/OpenJarvis/main/README.md)
- Its authors state that agentic browser tasks and coding still favour cloud models, i.e. the PC-control workload is exactly where its local-first default is weakest. — [retrospective](https://hazyresearch.stanford.edu/blog/2026-05-15-minions-to-openjarvis-retrospective)

### Inferences
- Name collision risk: "OpenJarvis" (Stanford, 21.8k stars), microsoft/JARVIS (25.9k) and dozens of small "jarvis" repos already occupy the name on GitHub and in search. "Jarvis" is also a Marvel/Disney character name. A paid product called Jarvis would be hard to find and hard to protect; OpenClaw's forced double rename over a trademark shows how disruptive that is.
- The mass-adopted projects (OpenClaw, Hermes Agent) won on "it does things" through channels and skills, not on voice or an Iron Man interface. Voice-first desktop Jarvis projects top out in the low thousands of stars.
- There is an open gap: no widely adopted open-source project combines dependable real-time voice, PC control and local operation. AgenticSeek's voice is "in progress", OpenJarvis has none, isair/jarvis has voice but no visible PC-control claim in the README excerpt read, Mark LVIII has both but depends on a cloud live-audio API.
- The issue lists of voice projects are dominated by first-run failures (audio devices, model downloads, missing modules, OS code-signing blocks). First-run reliability on real user machines is the practical differentiator for a paid product.
- OpenJarvis's routing result (simple queries local, hard agentic work in the cloud, 60 to 80% cost reduction) is a usable design rule for a paid assistant's unit economics.
- OpenJarvis is Apache 2.0 and its skill format interoperates with Hermes and OpenClaw skills; compatibility with that skill ecosystem is cheaper than building a separate one.

### Gaps
- OpenJarvis's documentation site was not read; voice or computer-use features may exist in docs or later releases that the README does not mention. No download or active-user figures were found; star history could not be retrieved (OSSInsight shut down on 4 Dec 2026).
- Actual licence terms for the five "NOASSERTION" repos were not read.
- isair/jarvis and Leon feature lists come from the first part of each README only.
- Open Interpreter's earlier "01" voice device and its computer-control mode were not researched; only its current README (coding agent, Codex fork) was read.

## 6. Popular YouTube/GitHub "I built JARVIS" projects: what went viral, what drew attention, what people ask for

### Takeaway
Web search could not retrieve YouTube view counts or comment threads, so virality is only partly evidenced. What the available evidence shows is that attention goes to an Iron Man HUD, natural voice, gesture/hologram control and "it controls my PC", while what users then ask for in issue trackers is that it installs, hears them and speaks.

### Cited Findings
- FatihMakes runs a YouTube channel with a numbered "Mark" series; the Mark LVIII repo (2,611 stars, created March 2026) links the setup video and sells plug-ins through a paid "Academy". Features it leads with: real-time voice on Gemini Live, screen vision, window control by app name ("put Chrome on the second monitor"), a customisable Arc Core HUD, and Face Lock. — [GitHub](https://github.com/FatihMakes/Mark-LVIII)
- A Portuguese-language fork of an earlier Mark version reached about 1,009 stars, indicating demand for local-language versions. — [GitHub](https://github.com/jgm-source/jarvis-opensource)
- Requests in the Mark LVIII tracker include a mobile version, multi-monitor viewing, plug-in source code and licence questions for reuse; the most-commented issues are missing Python modules, "Jarvis online not speaking", "stuck on thinking" and "can't close chrome". — [GitHub issues](https://github.com/FatihMakes/Mark-LVIII/issues)
- Gesture and hologram builds draw attention: ishaan1013/jarvis is a gesture-controlled 3D hologram (OpenCV, MediaPipe, Three.js, Pepper's Ghost display). — [GitHub](https://github.com/ishaan1013/jarvis)
- A YouTube video titled "I created the AI assistant we all dreamed of (Iron Man Jarvis)" attributed to Naz Louis appeared via a third-party summary page; view count unknown. — [OpenTools summary](https://opentools.ai/youtube-summary/i-created-the-ai-assistant-we-all-dreamed-of-iron-man-jarvis)
- 2026 pattern: Jarvis builds as voice shells over coding agents, e.g. ethanplusai/jarvis ("Talk to your Mac and he brainstorms a project with you, builds it, and tells you out loud when" it is done; 1,074 stars) and adewaskar/jarvis ("automating your daily tasks using Claude Code"; 1,105 stars). — [ethanplusai/jarvis](https://github.com/ethanplusai/jarvis), [adewaskar/jarvis](https://github.com/adewaskar/jarvis)
- Self-hosted home-lab variants combine Proxmox, Home Assistant, Hermes Agent and an old Echo Show. — [Hack Club project](https://stardance.hackclub.com/projects/25726)
- Huw Prosser's "Building Jarvis in real life" blog documents an individual build. — [blog](https://huwprosser.github.io/blog/building-jarvis-in-real-life) (title seen in results; content not read)

### Inferences
- The look (HUD, orb, arc reactor) and the voice sell the video; the working install and tool reliability decide whether anyone keeps using it. Mark LVIII's author found it worth publishing a tool-choice benchmark, which suggests wrong-tool errors were the main complaint from real users.
- A creator monetising through a plug-in store and a membership, with the core app free, is a working individual-scale business model in this niche.
- Requests for mobile, multi-monitor and non-English versions recur; these are cheap signals of where a paid product could differentiate.
- Viral builds depend on one vendor's live-audio API (Gemini Live), so their latency and cost are borrowed; a product with its own local speech pipeline has a durability advantage but a harder first-run.

### Gaps
- No YouTube view counts, channel sizes or comment analysis could be obtained: YouTube pages were not indexed by the search tool. Which specific videos "went viral" and what commenters ask for is therefore not established by a source. Issue trackers were used as a proxy for comments.
- Concept Bytes, Chris Rudi and other creators searched by name returned nothing.

## 7. Common failure patterns, and the patterns among the few that kept users

### Takeaway
The same six failures repeat from 2016 to 2026: slow responses, unreliable actions, no clear daily use, privacy and trust damage, costs that outrun revenue, and promises ahead of shipped behaviour. The survivors narrowed scope, worked inside the user's existing environment with explicit permission, kept simple things fast, and offered a silent input alongside voice.

### Cited Findings
- Latency: Alexa+ users reported 4 to 5 seconds for basic commands; Apple delayed Siri because internal builds were sluggish. — [TechRadar](https://www.techradar.com/ai-platforms-assistants/were-definitely-beta-testing-this-technology-is-alexa-really-bad-or-are-our-expectations-for-free-services-too-high), [9to5Mac](https://9to5mac.com/2026/02/11/apple-reportedly-pushing-back-gemini-powered-siri-features-beyond-ios-26-4/)
- Reliability: Gemini for Home multi-part commands succeed about half the time; best computer-use agents scored 38.1% on OSWorld against 72.4% for humans; assistants failed 65% of shopping queries in an earlier test. — [Android Authority](https://androidauthority.com/gemini-for-home-opinion-shift-3738432), [OpenAI](https://openai.com/index/computer-using-agent/), [Computerworld](https://www.computerworld.com/article/3403332/downfall-virtual-assistant.html)
- Unclear daily use: assistants stayed on weather and calls; Rabbit's app coverage remained narrow two years on. — [Axios](https://www.axios.com/2022/11/29/voice-assistant-siri-alexa-apple-amazon), [Layer3Labs](https://www.layer3labs.io/gear/reviews/rabbit-r1)
- Privacy and trust: Recall delayed then made opt-in; Windows Copilot pulled back after backlash; Friend ads defaced; OpenClaw's 512 audited vulnerabilities; prompt-injection warnings on Cowork. — [SecurityWeek](https://www.securityweek.com/microsoft-bows-to-public-pressure-disables-controversial-windows-recall-by-default/amp/), [gHacks](https://www.ghacks.net/2026/01/31/microsoft-starts-dialing-back-windows-11-ai-features-after-user-backlash/), [Fast Company](https://www.fastcompany.com/91413814/friend-ai-ad-campaign-founder-qa), [Kaspersky](https://www.kaspersky.com/blog/openclaw-vulnerabilities-exposed/55263/), [Simon Willison](https://simonwillison.net/2026/jan/12/claude-cowork)
- Cost: Humane needed $24/month on top of hardware and sold for $116M after raising about $230M; assistants missed revenue targets; OpenAI's device is partly held up by compute. — [TechCrunch](https://techcrunch.com/2025/02/18/humanes-ai-pin-is-dead-as-hp-buys-startups-assets-for-116m), [Axios](https://www.axios.com/2022/11/29/voice-assistant-siri-alexa-apple-amazon), [Windows Central](https://www.windowscentral.com/artificial-intelligence/openais-jony-ive-ai-device-delayed-beyond-2026-over-privacy-compute-and-personality-issues)
- Over-promising: Rabbit's action model missing months after launch; Magic Leap raised about $2B before showing a product; Apple announced Siri features it then had to delay. — [TechCrunch](https://techcrunch.com/2024/08/08/rabbits-r1-refines-chats-and-timers-but-its-app-using-action-model-is-still-mia), [BGR](https://www.bgr.com/2268221/overhyped-gadgets-flopped/), [GSMArena](https://www.gsmarena.com/apple_officially_acknowledges_delaying_siris_new_ai_features-news-66860.php)
- Cloud dependence kills products outright: AI Pin stopped working ten days after the sale; Rewind capture was disabled two weeks after Meta's purchase. — [Tom's Hardware](https://www.tomshardware.com/peripherals/hp-buys-humane-ai-start-up-for-us-usd116-million-halts-sales-discontinues-ai-pin-support-offers-refunds), [Neowin](https://www.neowin.net/news/meta-acquires-ai-startup-limitless-ending-sales-of-its-popular-pendant-wearable)
- What survived: agents in the user's real browser (Chrome auto browse, Claude for Chrome); folder-scoped desktop agents (Cowork); open "does things" agents with skill ecosystems (OpenClaw 396k stars, Hermes Agent 272k); narrow local assistants with plug-ins (G-Assist); wearables with a non-voice input (Ray-Ban Display's Neural Band). — [yage.ai commentary](https://yage.ai/share/google-project-mariner-shutdown-en-20260511.html), [Fortune](https://fortune.com/2026/01/13/anthropic-claude-cowork-ai-agent-file-managing-threaten-startups), [openclaw](https://github.com/openclaw/openclaw), [hermes-agent](https://github.com/NousResearch/hermes-agent), [NVIDIA](https://www.nvidia.com/en-us/software/nvidia-app/g-assist/), [Engadget](https://www.engadget.com/wearables/meta-ray-ban-display-review-chunky-frames-with-impressive-abilities-193127070)
- Local vs cloud: Stanford's data says simple chat is nearly saturated locally while agentic work still needs cloud models, and that routing between them saves 60 to 80%. — [Hazy Research retrospective](https://hazyresearch.stanford.edu/blog/2026-05-15-minions-to-openjarvis-retrospective)

### Inferences (lessons for an independent team building a paid voice-first desktop assistant)
- Keep a fast path. Simple commands (open, close, volume, timers, window moves) should not wait on a large model; reserve the LLM round trip for requests that need it. Every incumbent that removed the fast path was criticised for it.
- Measure tool-choice and task-completion rates on a fixed request set and publish them internally per release; a hobby project (Mark LVIII) already does this, and the best lab agents still fail most OS tasks, so honest claims need numbers.
- Sell a few dependable daily jobs, not "does anything". The products that died promised generality; the ones that live are scoped (a folder, a browser, a GPU's settings).
- Voice-first, never voice-only. Zuckerberg typed more than he spoke; the best-reviewed wearable added silent input. Text and hotkey input must be equal citizens.
- Act inside the user's own signed-in apps and sessions, with visible, per-scope permission and confirmation before irreversible or outward-facing actions. That is both what works technically (no anti-bot wall) and what users now expect after Recall and OpenClaw.
- Treat content the assistant reads (web pages, emails, files) as untrusted; prompt injection is the documented attack on every desktop agent.
- Proactive features need a high bar and an off switch (Clippy; Windows Copilot backlash; Alexa+ auto-upgrade).
- Do not record other people by default (Friend, Limitless regional shutdown).
- Make the product keep working if the vendor's cloud is unavailable or the company changes hands; local speech and local core functions are a selling point the dead hardware products could not offer.
- Price against real cost using local/cloud routing; subscription plus unreliable equals returns (Humane).
- Under-promise in marketing; the most damaging stories (Rabbit, Siri, Magic Leap) are about the gap between demo and delivery.
- Invest in first-run success on ordinary machines (audio devices, model downloads, code signing); that is where open-source voice assistants lose users.
- Reconsider the "Jarvis" name for a paid product: it is crowded, tied to a Disney/Marvel character, and a trademark-forced rename has already hit the largest project in this space.

### Gaps
- No retention or churn data was found for any assistant, so "kept users" rests on continued operation, star counts and review tone, not on usage numbers.
- No source was found giving a paid, independent, voice-first desktop assistant's revenue or user numbers; the closest evidence is hobby projects with paid plug-in communities.
- Legal status of using the name "Jarvis" commercially was not researched.
