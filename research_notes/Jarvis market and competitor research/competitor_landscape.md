# Competitive landscape: voice-first desktop AI assistants that control the PC (as of 14 December 2026)

Reading notes for the report writer:

- Most findings come from web-search result summaries, not from pages I opened in full. Only one article (digitalapplied.com on ChatGPT Voice) was fetched and read. Treat every price as "reported by the cited source on the stated date", not as verified on the vendor's own pricing page.
- Where sources disagree I list both figures. Where I found nothing, it is in Gaps.
- GitHub star counts were read from the public GitHub API on 2026-12-14.
- "Shipped" means generally available to ordinary users. "Preview" means Insider/Labs/early access/beta. "Announced" or "leak" means not available.

## Microsoft "Hey Copilot", Copilot Vision and Copilot Actions on Windows 11: what they can do, availability, price, limits, user reception

### Takeaway
"Hey Copilot" (wake word) and Copilot Vision shipped to all Windows 11 PCs with Copilot from October 2025 and are free, but the part that actually controls the PC, Copilot Actions, was still reported as an off-by-default experimental/Insider feature as late as September 2026, and I found no source confirming general availability. The main documented weakness is security (prompt injection against an agent with local file access), not price.

### Cited Findings
- Shipped: Microsoft announced "Hey Copilot", Copilot Vision and Copilot Actions together on 16 October 2025 under the heading "making every Windows 11 PC an AI PC" — [Windows Experience Blog](https://blogs.windows.com/windowsexperience/2025/10/16/making-every-windows-11-pc-an-ai-pc/)
- Shipped: "Hey Copilot" is an opt-in wake word, enabled in the Copilot app settings; it and Copilot Vision were reported as available on all Windows 11 PCs that have Copilot, not only Copilot+ PCs — [Windows Central](https://www.windowscentral.com/microsoft/windows-11/microsoft-dubs-windows-11-pcs-the-computer-you-can-talk-to-as-it-launches-new-agentic-ai-voice-input-mode-that-lets-your-pc-do-things-for-you); [PCWorld](https://www.pcworld.com/article/2941121/copilot-lands-on-windows-11s-taskbar-with-hey-copilot-voice-control.html)
- Microsoft's support FAQ says the "Hey Copilot" voice feature is only available on Windows desktop and is off by default — [Microsoft Support](https://support.microsoft.com/en-us/microsoft-365-copilot/frequently-asked-questions-about-voice-features-in-microsoft-365-copilot)
- Preview: Copilot Actions (the agent that acts on local files and apps) was announced as a Copilot Labs preview for Windows Insiders, rolling out "gradually"; at announcement it was "not available right now" — [Engadget](https://www.engadget.com/computing/microsofts-next-windows-11-ai-gamble-just-say-hey-copilot-130000875.html); [Neowin](https://www.neowin.net/news/copilot-on-windows-can-now-work-with-your-local-files-while-you-do-something-else/)
- Preview: Copilot Actions is disabled by default and only enabled when the user turns on an experimental setting; it runs apps in an "agent workspace" under a separate agent account rather than the signed-in user's account; Microsoft's own documentation warns of "novel security risks" including cross-prompt injection (XPIA) — [Microsoft Learn, agentic security](https://learn.microsoft.com/en-au/windows/security/book/operating-system-agentic-security)
- One community source states Copilot Actions remained Insider-only as of September 2026 (not a primary source) — [WindowsForum thread](https://windowsforum.com/threads/windows-11-agentic-ai-security-risks-and-safeguards-for-copilot-actions.391859/)
- Announced: Microsoft said it plans to keep expanding Copilot Actions and rolling out more automated workflows through 2026 — [Yahoo Tech](https://tech.yahoo.com/ai/copilot/articles/microsoft-turns-windows-11-ai-203952392.html)
- Criticism: security researcher Kevin Beaumont compared Copilot Actions to Office macros and called it unfit for serious use (reported via Ars Technica, as relayed by commentary threads); critics also cite consent fatigue and an isolation boundary that is not documented to audit standard — [WindowsForum, XPIA explained](https://windowsforum.com/threads/copilot-actions-on-windows-11-security-risks-and-xpia-explained.390858/); [Scrabbl](https://www.scrabbl.com/copilot-actions-on-windows-11-sparks-debate-as-experts-question-microsoft-s-security-boundaries)
- Reception: Engadget's writer, previously sceptical, said he could see himself using "Hey Copilot" if it works as advertised; a later individual hands-on called "Hey Copilot" ready for daily use but said Copilot Actions should be kept "on the shortest leash" (single opinions, not survey data) — [Engadget](https://www.engadget.com/computing/microsofts-next-windows-11-ai-gamble-just-say-hey-copilot-130000875.html); [Medium hands-on](https://medium.com/@Ella456/i-gave-windows-11s-new-ai-agent-the-keys-to-my-pc-4cb55596366b)
- Price: the consumer paid tier is Microsoft 365 Premium at $19.99/month (launched 1 October 2025), which replaced the standalone Copilot Pro subscription at the same price; Personal and Family plans include AI credits with lower limits — [Microsoft blog](https://www.microsoft.com/en-us/copilot/blog/2025/10/01/meet-microsoft-365-premium-your-ai-and-productivity-powerhouse/); [PCWorld](https://www.pcworld.com/article/2925962/microsoft-adds-microsoft-365-premium-cuts-copilot-pro.html); [Thurrott](https://www.thurrott.com/cloud/microsoft-365/327639/microsoft-365-premium)
- Related memory feature: Windows Recall is limited to Copilot+ PCs; a 2026 GeekWire piece says it "still raises security red flags" a year after launch and that its fate became murkier after a January 2026 Windows Central report that Microsoft was pulling back on Copilot and Recall plans — [GeekWire](https://www.geekwire.com/2026/one-year-after-its-rocky-launch-microsofts-windows-recall-still-raises-security-red-flags/)
- Windows' built-in non-AI "Voice access" controls the PC by voice but acts on one exact command at a time — [Filect comparison (vendor blog)](https://filect.io/blog/ai-voice-assistant-windows/)

### Inferences
- Microsoft's free bundled voice and vision set the price floor at zero for "talk to your PC" on Windows; a paid independent product cannot compete on conversation alone and must win on reliable action, privacy or platforms Microsoft does not serve.
- More than a year after announcement, real PC control from Microsoft appears to still be gated behind an experimental toggle. This suggests reliable, safe desktop action is hard even for the OS vendor, and that the window for an independent product is still open.
- Microsoft's design (separate agent account, per-action consent, off by default) is the reference security model reviewers will compare any third-party PC-control agent against.
- Copilot is Windows-only and cloud-dependent, so Linux and offline use are structurally uncovered by Microsoft.

### Gaps
- Current (December 2026) status of Copilot Actions: I found no dated source after September 2026 saying whether it left preview. Check the Windows Insider blog directly.
- No source gave voice-minute or usage caps for free Copilot versus Microsoft 365 Premium.
- No usage or satisfaction survey data for "Hey Copilot"; reception evidence is individual reviewers only.
- Language coverage of "Hey Copilot" and Copilot Vision was not found.
- Recall's current rollout status is conflicting across sources and unconfirmed.

## ChatGPT desktop Voice / agent features, Google Gemini (Gemini Live, agentic features), Apple Siri/Apple Intelligence status, Amazon Alexa+: desktop capabilities, pricing, limits

### Takeaway
OpenAI is the most direct threat: ChatGPT Voice on desktop (shipped 23 July 2026, macOS and Windows, paid plans only) is marketed as "control your computer ... using just your voice", though metered in minutes and aimed at work/coding agents. Google has a Windows app but its desktop computer control was not confirmed as shipped on Windows; Apple's new Siri is English-only beta, Apple-only and blocked in the EU; Alexa+ is a US-centred home/web assistant with no PC control.

### Cited Findings

OpenAI ChatGPT
- Shipped: ChatGPT Voice arrived in the desktop app for macOS and Windows on 23 July 2026 (build 26.715), global rollout to Plus, Pro, Business, Edu and Enterprise; not on Free or Go; no Linux mentioned; not available through API keys — [Digital Applied (fetched, dated 25 July 2026)](https://www.digitalapplied.com/blog/chatgpt-voice-desktop-codex-hands-free-agentic-coding); [OpenAI community announcement](https://community.openai.com/t/chatgpt-voice-is-now-in-the-desktop-app/1388031); [Android Authority](https://www.androidauthority.com/openai-chatgpt-voice-desktop-rollout-3691031/)
- OpenAI's launch wording: "Control your computer and direct multiple agents running in ChatGPT Work or Codex, using just your voice"; voice layer is the full-duplex GPT-Live model, with GPT-5.6 Terra coordinating tasks — [Digital Applied quoting OpenAI](https://www.digitalapplied.com/blog/chatgpt-voice-desktop-codex-hands-free-agentic-coding)
- Limits reported from OpenAI pricing docs (retrieved 25 July 2026): rolling five-hour window; Plus about 15 to 30 voice minutes per window; Pro 5x ($100/month) about 1 to 2.5 hours; Pro 20x ($200/month) unlimited voice minutes; Business/Enterprise/Edu about 45 minutes; credit-billed workspaces about 6 credits per minute. Voice minutes and the agent task budget are metered separately ("double-metered") — [Digital Applied](https://www.digitalapplied.com/blog/chatgpt-voice-desktop-codex-hands-free-agentic-coding)
- Conflicting pricing: a different secondary source says OpenAI's Codex pricing page lists desktop Voice at $0.05 per minute and 1.25 credits per minute for credit-based workspaces — [AI Catchup](https://aicatchup.com/news/openai-chatgpt-voice-desktop-pricing-update); contradicted by [Digital Applied](https://www.digitalapplied.com/blog/chatgpt-voice-desktop-codex-hands-free-agentic-coding)
- Platform gap inside the product: "Appshots" (voice can see the frontmost window) is Mac-only and opt-in, unavailable on Windows at launch; Android remote pairing "coming soon" — [Digital Applied](https://www.digitalapplied.com/blog/chatgpt-voice-desktop-codex-hands-free-agentic-coding)
- The same article says OpenAI gives no detail on which apps or computer actions voice control covers — [Digital Applied](https://www.digitalapplied.com/blog/chatgpt-voice-desktop-codex-hands-free-agentic-coding)
- The agent tier that formerly needed the $100 Pro plan was extended to Plus subscribers — [Digital Trends](https://www.digitaltrends.com/computing/chatgpt-plus-just-got-the-ai-agent-that-used-to-need-a-100-pro-plan/?cat=ai&int=ai)

Google Gemini
- Shipped: native Gemini desktop app for Windows 10 and 11 launched 10 to 11 September 2026; Alt+Space summons it over other apps — [Google blog](https://blog.google/innovation-and-ai/products/gemini-app/the-gemini-app-is-now-available-for-windows/); [Workspace Updates](https://workspaceupdates.googleblog.com/2026/09/the-gemini-desktop-app-is-now-available-for-Windows.html); [9to5Google](https://9to5google.com/2026/09/10/gemini-windows-app)
- Hands-on weakness: PCWorld's reviewer titled the piece "I tried the Gemini app for Windows. It wasted my time", reporting the app could not take actions on the desktop and that Spark was not visible in it — [PCWorld](https://www.pcworld.com/article/3232453/i-tried-the-gemini-app-for-windows-it-wasted-my-time.html)
- Leak, not shipped: on 24 September 2026 Android Authority reported Google testing a "Tasks" mode in the desktop app, with Computer Use settings for allowed and disallowed apps — [Android Authority](https://androidauthority.com/gemini-tasks-mode-desktop-leak-3715259)
- Headline only: Thurrott's computer-use tag page (19 November 2026) reports Google brought computer use to the Gemini app on Mac — [Thurrott](https://www.thurrott.com/tag/computer-use)
- Developer side, shipped: computer use is built into Gemini 3.5 Flash via the Gemini API for browser, mobile and desktop agents — [Google blog](https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-computer-use-gemini-3-5-flash/)
- Gemini Spark (Google's 24/7 cloud agent) launched at I/O 2026 on AI Ultra, US only; AI Ultra now starts at $100/month with a $200 top tier (cut from $250) — [Google blog](https://blog.google/products-and-platforms/products/google-one/google-ai-subscriptions); [Engadget](https://www.engadget.com/2176060/); [PCWorld](https://www.pcworld.com/article/3143445/googles-new-spark-ai-agent-will-run-your-digital-life-for-100-month.html)
- Spark later expanded to the $20/month AI Pro tier in the US (July 2026 report; timing and scope differ between sources) — [Android Headlines](https://www.androidheadlines.com/2026/07/google-gemini-spark-expands-to-ai-pro-subscribers.html); [Chrome Unboxed](https://chromeunboxed.com/googles-agentic-ai-gemini-spark-is-now-available-on-the-20-pro-tier-in-the-us/)

Apple Siri / Apple Intelligence
- Shipped as beta: the rebuilt "Siri AI" arrived with iOS 27 / macOS 27 (September 2026 reviews); it launches as a beta and is English-only — [MacRumors guide](https://macrumors.com/guide/ios-27-siri); [MacStories review](https://www.macstories.net/stories/ios-and-ipados-27-review/5/)
- Apple says the Digital Markets Act prevents shipping Siri AI in the EU with iOS 27 and iPadOS 27 — [MacRumors guide](https://macrumors.com/guide/ios-27-siri)
- Daily usage limits apply unless the user pays for iCloud+ — [TechSpot](https://www.techspot.com/community/topics/apple-ios-27-brings-long-awaited-siri-ai-overhaul-with-daily-usage-limits-unless-you-pay-for-icloud.297742/)
- Reception is mixed-positive: 9to5Mac says it "delivers in every single way I'd hoped for"; Engadget calls it "practical but plain"; Macworld's headline is "Siri may know a lot more, but it's still not smart"; MacStories says the new Siri app "feels instantly outdated" — [9to5Mac](https://9to5mac.com/2026/07/23/ios-27s-new-siri-delivers-in-every-single-way-id-hoped-for/); [Engadget](https://www.engadget.com/2215572/apple-ios-27-preview/); [Macworld](https://www.macworld.com/article/3246839/siri-may-know-a-lot-more-but-its-still-not-smart.html); [MacStories](https://www.macstories.net/stories/ios-and-ipados-27-review/7/)

Amazon Alexa+
- Shipped: Alexa+ became available to everyone in the US on 4 February 2026; free for Prime members, $19.99/month for non-Prime, plus a usage-limited free chat tier — [TechCrunch](https://techcrunch.com/2026/02/04/alexa-amazons-ai-assistant-is-now-available-to-everyone-in-the-u-s/); [About Amazon](https://www.aboutamazon.com/md/news/devices/alexa-plus-available-free-prime-members-us); [PCWorld](https://www.pcworld.com/article/3052258/amazons-new-ai-alexa-isnt-free-anymore.html)
- Desktop presence is a website (Alexa.com), announced at CES in January 2026 as early access; early reports said the web version did not support voice interaction or music playback — [Engadget](https://www.engadget.com/ai/amazon-is-rolling-out-alexa-for-the-web-so-you-can-use-its-assistant-without-a-dedicated-device-150053826.html); [BetaNews](https://betanews.com/2026/01/05/amazon-rolls-out-its-alexa-ai-assistant-to-the-web/)
- An aggregator dated 18 August 2026 lists the US and Canada as generally available and Brazil, UK, Mexico, Italy, Spain, Germany, Austria and France as early access (unconfirmed against Amazon) — [iTechGuides](https://www.itechguides.com/the-alexa-plus-website-is-now-available-to-everyone-in-early-access-but-only-in-some-markets/)

Anthropic Claude (adjacent, not in the original list)
- Claude Cowork launched on Windows on 10 February 2026 and became generally available on all paid plans for macOS and Windows in April 2026; computer use is described as a research preview that asks permission per application — [eWeek](https://www.eweek.com/de/news/claude-cowork-general-availability-enterprise-controls/); [Claude Cowork product page](https://claude.com/product/cowork)

### Inferences
- OpenAI now sells almost exactly the headline Jarvis promise (voice plus computer control on Windows) inside a $20/month plan, but with roughly 15 to 30 voice minutes per five-hour window on Plus. An always-listening assistant with local speech has a concrete advantage: no per-minute meter.
- None of the four big assistants was found to ship a Linux desktop client; ChatGPT Voice and Gemini are macOS/Windows, Siri is Apple-only, Alexa+ is web/Echo.
- All four are cloud-only and account-bound; none offers an offline mode in any source found.
- Google and OpenAI both favour the Mac for the deepest desktop features (Appshots; computer use in the Gemini Mac app first), which leaves Windows users relatively under-served by them and leaves Microsoft as the main Windows rival.
- Siri's English-only beta and EU exclusion, and Alexa+ and Spark being US-first, show that non-English and non-US users wait longest for big-vendor assistants.

### Gaps
- I could not open OpenAI's own pricing page; the two secondary sources disagree on how desktop Voice is priced. Verify before quoting.
- Whether ChatGPT Voice's "control your computer" on Windows reliably drives arbitrary GUI apps is not documented in the sources found; no independent hands-on review of its reliability was retrieved.
- Gemini Live on desktop specifically (voice conversation in the Windows app) was not covered by any result; nor was whether computer use has shipped in the Gemini Windows app by December 2026.
- No reliable source found on Siri AI's ability to control third-party Mac apps or its exact daily limits.
- Claude Cowork voice support and current plan prices were unclear across snapshots.
- Languages supported by ChatGPT desktop Voice were not stated.

## Paid AI assistant startups: Lindy, Martin, Motion, Superhuman, Raycast AI, Sana/Dex, Rewind/Limitless-style memory products, Perplexity assistant/Comet, and any voice-first desktop agents: prices, features, what users dislike

### Takeaway
The paid startups cluster at $20 to $50 per month for cloud assistants that work through mail, calendar and messaging integrations rather than controlling the PC, and the recurring complaints are cost, opaque credit burn and gated "proactive" features. The memory category has consolidated: Rewind/Limitless was bought by Meta and shut down, Sana was bought by Workday, and Screenpipe has moved from MIT plus lifetime licence towards a commercial licence and subscription.

### Cited Findings

Lindy (cloud AI assistant / agent builder)
- Lindy's own docs list Plus, Pro, Max and Enterprise plans, credit-metered at $0.01 per credit on base plans, with one shared credit pool per workspace — [Lindy docs](https://www.lindy.ai/docs/pricing)
- Reported prices conflict: Plus $29.99 / Pro $99.99 / Max $199.99 per user per month with 3k / 15k / 35k credits in one source, versus Plus $49.99 / Pro $99.99 / Max $199.99 after an early-2026 relaunch in another — [eesel.ai](https://www.eesel.ai/blog/lindy-ai-pricing); contradicted by [Zapier](https://zapier.com/blog/lindy-pricing/)
- Dislikes: Trustpilot rating 1.7 out of 5 from 39 reviews; reviewers report credits running out faster than expected (one cites nearly 4,000 credits consumed by four basic recurring tasks) and alleged overcharging — [Trustpilot](https://dk.trustpilot.com/review/lindy.ai)
- A review roundup counts "expensive" as the most common complaint (42 mentions) — [Prospeo](https://prospeo.io/s/lindy-pricing-reviews-pros-and-cons)

Martin (multichannel personal assistant, phone-first)
- Basic $35/month ($21/month billed yearly), Pro $49/month ($30/month billed yearly), 7-day trial; pages checked July to November 2026 — [eesel.ai review](https://www.eesel.ai/blog/martin-ai-review); [Klyvoo](https://klyvoo.com/agents/martin/)
- Dislikes: Basic is limited to basic models, limited proactive actions and two concurrent tasks, so a reviewer says Basic buys "a command-driven assistant, not the always-on one in the demos"; an App Store reviewer paying $50/month complains of 48-hour support response — [eesel.ai review](https://www.eesel.ai/blog/martin-ai-review); [App Store listing](https://apps.apple.com/us/app/martin-personal-assistant/id6453473083)

Motion (AI calendar / tasks / "AI employees")
- Reported at $19 per user per month (Pro AI) and $29 (Business AI) in one comparison, and $29 to $446 per user per month in another from the same site; figures are inconsistent — [Costbench Motion vs Raycast](https://costbench.com/compare/motion-vs-raycast/); contradicted by [Costbench Motion vs Superhuman](https://costbench.com/compare/motion-vs-superhuman/)

Superhuman (now the umbrella brand for Grammarly, Mail, Coda)
- Grammarly rebranded as Superhuman in October 2025 — [9to5Mac](https://9to5mac.com/2025/10/29/grammarly-is-becoming-superhuman-as-it-gains-new-powers-at-no-extra-cost-for-now/)
- Superhuman Suite reported at Pro $12 per member per month billed yearly ($15 monthly) and Business $33 ($40 monthly); standalone Mail is priced separately — [Carly blog](https://www.usecarly.com/blog/superhuman-pricing/); [Superhuman help centre](https://help.superhuman.com/article/531-pricing-plans)
- Conflict: another source implies Pro at $30/month when billed monthly — [eesel.ai](https://www.eesel.ai/blog/en/grammarly-pricing.md)

Raycast (launcher with AI; closest "desktop-native" startup)
- Free core; Pro $10/month or $96/year with 500 monthly AI credits; Pro+ $20/month; Max $50/month; one subscription covers macOS, Windows and iOS — [Raycast billing manual](https://manual.raycast.com/billing)
- Windows version reported generally available (v2.3.1.0) as of September 2026 — [Oflight guide](https://www.oflight.co.jp/en/columns/raycast-2-3-ai-agent-credits-windows-guide-2026)
- Dislike/limit: with Raycast 2.0, using your own API keys or local models requires a paid Pro plan; AI is a paid, credit-metered layer — [Magica](https://magica.com/news/raycast-v2-byok-local-models-pro-only); [Raycast billing manual](https://manual.raycast.com/billing)

Sana
- Workday signed to acquire Sana on 16 September 2025 and completed on 4 November 2025; Sana is positioned as enterprise knowledge, agents and learning — [Workday newsroom](https://newsroom.workday.com/2025-11-04-Workday-Completes-Acquisition-of-Sana)

Rewind / Limitless and memory products
- Meta acquired Limitless (formerly Rewind) on 5 December 2025; pendant sales stopped the same day; existing owners get at least a year of support and a free Unlimited plan — [TechCrunch](https://www.techcrunch.com/2025/12/05/meta-acquires-ai-device-startup-limitless/); [Limitless](https://limitless.ai/)
- The Rewind desktop app was shut down: screen and audio capture disabled from 19 December 2025 — [9to5Mac](https://9to5mac.com/2025/12/05/rewind-limitless-meta-acquisition/)
- Screenpipe (local screen/audio recorder, YC S26; 22,775 GitHub stars on 2026-12-14) — [GitHub](https://github.com/screenpipe/screenpipe)
- Screenpipe pricing is disputed: several sources list a one-time $400 lifetime licence ($600 with a year of Pro); others say new lifetime purchases are no longer sold and list subscriptions from $21 to $25/month (Toolradar checked 20 November 2026) — [Toolradar](https://toolradar.com/tools/screenpipe/pricing); [MakerStack review](https://makerstack.co/reviews/screenpipe-review/)
- Screenpipe replaced its MIT licence with a "Screenpipe Commercial License"; commercial use needs a paid licence — [MakerStack review](https://makerstack.co/reviews/screenpipe-review/)

Perplexity Comet
- Comet browser and its basic assistant became free worldwide on 2 October 2025; Max subscribers get a background assistant — [TechCrunch](https://techcrunch.com/2025/10/02/perplexitys-comet-ai-browser-now-free-max-users-get-new-background-assistant/)
- 2026 guide: free assistant usage is capped at an unpublished limit; Pro $20/month ($17/month annual); Max $200/month adds hands-free background assistants — [eesel.ai](https://www.eesel.ai/blog/perplexity-comet-pricing)

Voice-first desktop agents (small vendors; all claims are vendor marketing)
- Filect: "voice first AI assistant for Windows and Mac" to control the whole computer by voice — [Filect](https://filect.io/blog/ai-voice-assistant-windows/)
- NovaVoice: system-wide dictation, spoken assistant and an Agent Mode on Mac, Windows and Linux, acting mainly through integrations such as Gmail and Spotify — [NovaVoice](https://novavoice.app/ai-voice-agent-desktop)
- Dexibi: Windows voice agent that reads apps via Windows UI Automation first and screenshots only when needed — [Dexibi](https://dexibi.com/learn/ai-agents-that-control-your-computer/)
- Ultron AI: voice-first desktop assistant for Windows, macOS and Linux — [AI Jumble listing](https://aijumble.com/software-listings/ultron-ai)

### Inferences
- The price anchor for a consumer AI assistant is $20/month (ChatGPT Plus, Perplexity Pro, Microsoft 365 Premium, Alexa+ non-Prime, Raycast Pro+), with "does more on its own" tiers at $50 to $200. A Jarvis price above $20/month would need a clear reason.
- Credit metering is the most consistently disliked pricing mechanic (Lindy, Raycast, ChatGPT voice minutes). Flat or bring-your-own-key pricing is a visible differentiator; Raycast putting BYOK behind a paywall shows the demand exists.
- Lindy, Martin, Motion and Superhuman never touch the local PC; they are mail/calendar/chat automation. Jarvis overlaps them only on mail, calendar and routines, and beats them on PC control and local data.
- The memory niche has a vacancy: Rewind is gone, Limitless is inside Meta, Recall is Copilot+-only and distrusted, and Screenpipe is drifting from open/lifetime towards commercial/subscription. Users who bought "local memory, pay once" have fewer options than a year ago.
- Several tiny voice-first desktop agents exist (Filect, NovaVoice, Dexibi, Ultron), so the idea is not unique; none surfaced in major press or review coverage in my searches, which suggests no startup has yet won the category.

### Gaps
- Dex (assistant) was not found at all; I have no data on it.
- Motion: no reliable current price and no user-complaint evidence retrieved; the two Costbench figures conflict.
- No Reddit or Hacker News threads were retrieved directly; "what users dislike" rests on Trustpilot, App Store and review-blog summaries.
- Prices, user numbers and independent reviews for Filect, NovaVoice, Dexibi and Ultron were not found.
- Wispr Flow, Highlight AI and Simular's consumer product were searched but returned nothing usable.
- Lindy, Superhuman and Screenpipe prices each have two conflicting figures; vendor pages were not opened.

## Open-source "Jarvis" style projects and desktop agents (other than Hermes Agent and OpenClaw): which have traction, and their limits

### Takeaway
Traction in open source sits with agent infrastructure (browser-use, UI-TARS Desktop, Cua, AgenticSeek) and with OpenJarvis and Leon as assistants; the projects literally named "Jarvis" that do voice plus desktop control are small (under about 3,000 stars). None combines polished voice, reliable PC control, memory, mail/calendar and a phone companion in one installable product.

### Cited Findings
Star counts are from the GitHub API on 2026-12-14.

- browser-use: 123,437 stars, MIT; browser automation infrastructure for agents (browser only, not the desktop) — [GitHub](https://github.com/browser-use/browser-use)
- UI-TARS Desktop (ByteDance): 39,593 stars, Apache-2.0; last push 9 October 2026; "open-source multimodal AI agent stack" — [GitHub](https://github.com/bytedance/UI-TARS-desktop)
- Limit: the strongest UI-TARS models (full UI-TARS-1.5, UI-TARS-2) are not open — [Simular comparison (vendor)](https://platform.simular.ai/compare/open-source-computer-use-agents)
- Cua (trycua): 35,697 stars, MIT; drivers, cross-OS sandboxes and benchmarks for computer-use agents (developer infrastructure, not an end-user assistant) — [GitHub](https://github.com/trycua/cua)
- AgenticSeek: 27,747 stars, GPL-3.0; "Fully Local Manus AI. No APIs, No $200 monthly bills"; autonomous browsing and coding agent — [GitHub](https://github.com/Fosowl/agenticSeek)
- OpenJarvis (Stanford Scaling Intelligence Lab): 21,756 stars, Apache-2.0; "Personal AI, On Personal Devices"; actively pushed on 2026-12-14 — [GitHub](https://github.com/open-jarvis/OpenJarvis); [Stanford blog](https://scalingintelligence.stanford.edu/blogs/openjarvis)
- Leon: 17,779 stars, MIT; "your open-source personal assistant"; actively pushed on 2026-12-14 — [GitHub](https://github.com/leon-ai/leon)
- Agent S (Simular): 13,176 stars, Apache-2.0; computer-use agent framework — [GitHub](https://github.com/simular-ai/Agent-S)
- Limit: Agent S's `--enable_local_env` runs arbitrary Python and Bash on the machine; the comparison advises a VM — [Simular comparison (vendor)](https://platform.simular.ai/compare/open-source-computer-use-agents)
- Microsoft UFO: 10,287 stars, MIT; Windows-focused agent framework; last push 30 October 2026 — [GitHub](https://github.com/microsoft/UFO)
- Priler/jarvis: 3,036 stars; "Offline voice assistant that respects your privacy. Forged in Rust. WIP."; last push 18 February 2026 — [GitHub](https://github.com/Priler/jarvis)
- isair/jarvis: 2,495 stars; "100% private and local AI assistant for your desktop", MCP tools; speech recognition, LLM and speech synthesis run locally — [GitHub](https://github.com/isair/jarvis)
- vierisid/jarvis: 681 stars; desktop control through a Go sidecar on Win32, X11 and macOS, multi-agent delegation — [GitHub](https://github.com/vierisid/jarvis)
- PersonalJarvis: MIT voice agent that takes mouse and keyboard on Linux, macOS and Windows and routes requests to Claude Code or Codex CLI — [GitHub](https://github.com/PersonalJarvis/PersonalJarvis); [PyPI](https://pypi.org/project/personal-jarvis/)
- Open Interpreter is listed as open source under AGPL-3.0 — [Simular comparison (vendor)](https://platform.simular.ai/compare/open-source-computer-use-agents)
- Research limit: computer-use success rates drop sharply on long-horizon workflows because errors cascade — [OSExpert paper, arXiv](https://arxiv.org/pdf/2603.07978)
- Research limit: running agents directly on a live desktop without isolation lets concurrent runs interfere with each other — [Scaling Agents for Computer Use, arXiv](https://arxiv.org/pdf/2510.02250)

### Inferences
- The high-star projects are building blocks for developers. The gap between them and a non-technical user is packaging: installer, voice, onboarding, safety prompts and support. That packaging is what a paid Jarvis would be selling.
- "Jarvis"-named voice projects have low traction (hundreds to about 3,000 stars) and at least one is stalled (Priler, no push since February 2026), so the name space is crowded but no open-source project owns it.
- OpenJarvis (21.7k stars, Stanford-backed, local-first positioning) is the closest open-source rival in positioning and the one most likely to be confused with a product called "Jarvis".
- Long-horizon unreliability is a property of the whole field, not of one product; a competitor claiming "reliable PC control" should expect to be tested on multi-step tasks.

### Gaps
- Star counts for Open Interpreter and PersonalJarvis were not retrieved (the API returned a redirect).
- I did not read any of these repos' READMEs or issue trackers, so whether OpenJarvis, Leon or AgenticSeek include voice, desktop GUI control or Linux support is not confirmed; descriptions above are the repos' own one-line summaries.
- No user-complaint evidence (issues, Reddit, HN) was collected for these projects.
- Licences for isair/jarvis, vierisid/jarvis, Priler/jarvis and Screenpipe showed as non-standard in the API and were not inspected.

## Where are the gaps none of them cover well (offline/local-first, privacy, non-English voice, real PC control reliability, Linux, lifetime licence)?

### Takeaway
The evidence supports four gaps: Linux (no big-vendor desktop assistant found), offline/local-first with unmetered voice (every major rival is cloud-only and metered), trustworthy PC control (Microsoft's is still experimental and criticised; no rival's reliability is independently documented), and pay-once licensing (the last notable lifetime offer, Screenpipe's, is reported withdrawn). Non-English voice looks like a gap but I found little direct evidence beyond Siri.

### Cited Findings
- Linux: ChatGPT desktop Voice is macOS and Windows only, with no Linux mention — [Digital Applied](https://www.digitalapplied.com/blog/chatgpt-voice-desktop-codex-hands-free-agentic-coding)
- Linux: Gemini's desktop app launched for Windows 10 and 11 (and Mac) — [Google blog](https://blog.google/innovation-and-ai/products/gemini-app/the-gemini-app-is-now-available-for-windows/)
- Linux: "Hey Copilot" voice is Windows-desktop only — [Microsoft Support](https://support.microsoft.com/en-us/microsoft-365-copilot/frequently-asked-questions-about-voice-features-in-microsoft-365-copilot)
- Linux: Raycast covers macOS, Windows and iOS — [Raycast billing manual](https://manual.raycast.com/billing)
- Linux is served only by small or open-source players: NovaVoice and Ultron AI claim Linux; vierisid/jarvis supports X11; PersonalJarvis supports Linux — [NovaVoice](https://novavoice.app/ai-voice-agent-desktop); [AI Jumble listing](https://aijumble.com/software-listings/ultron-ai); [GitHub vierisid](https://github.com/vierisid/jarvis); [GitHub PersonalJarvis](https://github.com/PersonalJarvis/PersonalJarvis)
- Metered voice: ChatGPT Plus desktop Voice is limited to roughly 15 to 30 minutes per five-hour window — [Digital Applied](https://www.digitalapplied.com/blog/chatgpt-voice-desktop-codex-hands-free-agentic-coding)
- Metered/paywalled assistants: Siri AI has daily limits unless the user pays for iCloud+; Comet's free assistant has an unpublished cap; Lindy and Raycast meter by credits — [TechSpot](https://www.techspot.com/community/topics/apple-ios-27-brings-long-awaited-siri-ai-overhaul-with-daily-usage-limits-unless-you-pay-for-icloud.297742/); [eesel.ai](https://www.eesel.ai/blog/perplexity-comet-pricing); [Lindy docs](https://www.lindy.ai/docs/pricing); [Raycast billing manual](https://manual.raycast.com/billing)
- Local/offline exists only in small open-source projects: isair/jarvis runs speech recognition, LLM and speech synthesis locally; Priler/jarvis is an offline voice assistant; AgenticSeek is "fully local" — [GitHub isair](https://github.com/isair/jarvis); [GitHub Priler](https://github.com/Priler/jarvis); [GitHub AgenticSeek](https://github.com/Fosowl/agenticSeek)
- Privacy: Microsoft itself documents "novel security risks" for agentic features; Recall "still raises security red flags" in 2026 — [Microsoft Learn](https://learn.microsoft.com/en-au/windows/security/book/operating-system-agentic-security); [GeekWire](https://www.geekwire.com/2026/one-year-after-its-rocky-launch-microsofts-windows-recall-still-raises-security-red-flags/)
- Privacy/continuity: Rewind's local-recording app was shut down after Meta bought the company; captures stopped 19 December 2025 — [9to5Mac](https://9to5mac.com/2025/12/05/rewind-limitless-meta-acquisition/)
- Non-English and region: Siri AI is English-only beta and blocked in the EU; Gemini Spark and Alexa+ launched US-first — [MacRumors guide](https://macrumors.com/guide/ios-27-siri); [Google blog](https://blog.google/products-and-platforms/products/google-one/google-ai-subscriptions); [TechCrunch](https://techcrunch.com/2026/02/04/alexa-amazons-ai-assistant-is-now-available-to-everyone-in-the-u-s/)
- PC control reliability: Copilot Actions is off by default and experimental; a reviewer advises "the shortest leash"; PCWorld found the Gemini Windows app could not act on the desktop; research shows long-horizon success rates fall sharply — [Microsoft Learn](https://learn.microsoft.com/en-au/windows/security/book/operating-system-agentic-security); [Medium hands-on](https://medium.com/@Ella456/i-gave-windows-11s-new-ai-agent-the-keys-to-my-pc-4cb55596366b); [PCWorld](https://www.pcworld.com/article/3232453/i-tried-the-gemini-app-for-windows-it-wasted-my-time.html); [arXiv](https://arxiv.org/pdf/2603.07978)
- Lifetime licence: Screenpipe's $400 one-time licence is reported as no longer sold to new buyers, with subscriptions from about $21/month instead — [MakerStack review](https://makerstack.co/reviews/screenpipe-review/); contradicted by [Toolradar](https://toolradar.com/tools/screenpipe/pricing), which still lists lifetime pricing alongside a $21/month plan
- No other product in this research was found offering a lifetime licence; all listed prices are monthly or annual subscriptions — [Raycast billing manual](https://manual.raycast.com/billing); [eesel.ai Martin review](https://www.eesel.ai/blog/martin-ai-review); [Lindy docs](https://www.lindy.ai/docs/pricing)

### Inferences
- The strongest defensible position for Jarvis is the combination, not any single feature: Windows plus Linux, local speech with no minute meter, local memory the user owns, and PC control with visible consent. Each single feature has at least one small rival; the bundle has none in the sources found.
- Linux is the clearest uncontested platform: every funded competitor skips it, and the open-source options there are developer tools.
- A lifetime or pay-once licence would be distinctive (nobody funded offers one), but Screenpipe's reported retreat from it is a warning that it may not sustain ongoing cloud-model costs. It fits best with bring-your-own-key or local models, where the vendor carries no per-use cost.
- Product continuity is itself a selling point: Rewind users lost their product to an acquisition, and Sana and Limitless were absorbed. "Your data stays on your disk and the app keeps working" answers a harm users have already experienced.
- The biggest threat to the "real PC control" gap is time: OpenAI ships it on Windows today in a paid plan, Microsoft and Google have it in preview or testing. The gap is in reliability and trust, not in existence, and it may narrow during 2027.
- Non-English voice (for example Bengali) is plausibly under-served, since even Apple launched English-only, but this is an inference from limited evidence.

### Gaps
- No direct evidence on which languages ChatGPT Voice, Gemini Live, Copilot voice or Alexa+ support, or how well they handle Bengali/Banglish or other non-English speech. This needs a dedicated check.
- No market-size or demand data for Linux desktop assistants, offline assistants or lifetime licences; the gaps above are supply-side observations only.
- No independent benchmark comparing PC-control success rates of Copilot Actions, ChatGPT desktop, Gemini and Claude on Windows was found.
- No user-voice evidence (Reddit/HN) was retrieved that people are asking for these gaps to be filled; this should be checked before treating them as demand.
- Phone-companion offerings of competitors were only touched on (ChatGPT iOS remote pairing; Android "coming soon") and not researched.
