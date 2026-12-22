# Pricing and business models for a paid desktop AI assistant (solo developer, lifetime-support promise)

Research date: 2026-12-14. All prices in USD unless stated. "Fetched" means the page was read on 2026-12-14; "secondary" means a blog, aggregator, or competitor page that was not confirmed against the vendor's own page. Vendor pages were read through an automated summariser, except Anthropic's pricing page and Stripe's eligibility page, which were read in full.

## 1. Lifetime licence vs subscription vs credits vs BYOK: how each works for AI desktop apps

### Takeaway
The lifetime licences that survive are the ones where the seller carries no per-use model cost: the buyer brings an API key or runs local models, and "lifetime" covers the app only. Where the seller pays for inference, surviving products use a subscription with metered credits, and AppSumo itself now steers AI deals to capped credits, annual refreshes, or BYOK.

### Cited Findings
- AppSumo (4 Sep 2025, by its Senior Subscription Manager) says AI lifetime deals now use "credit bundles, annual refreshes, or bring-your-own-API-key (BYOK) options", described as "prepaid minutes vs. an all-you-can-eat buffet". It names three healthy shapes: (1) lifetime plus capped credits with paid refills, (2) annual plan with credits that reset yearly, (3) hybrid: lifetime access to app features with AI usage on metered credits or the buyer's own key. — [AppSumo blog](https://appsumo.com/blog/lifetime-deals-in-ai-era)
- Same article: credits usually reset monthly and do not roll over; some offers lock credits to the models available at launch, and a move to a pricier model can raise the burn rate or require top-ups. It states "unlimited" lifetime AI leads to slow tools, unclear limits and partners who cannot sustain the product. The article contains no real usage or cost statistics, only hypotheticals. — [AppSumo blog](https://appsumo.com/blog/lifetime-deals-in-ai-era)
- BYOK + one-time licence (TypingMind): Standard $39, Extended $79, Premium $99 (shown as 50% off $198), all one-time; "Prices exclude API costs". The buyer supplies their own provider keys and pays the provider directly. Only Premium is stated to include all updates forever; for other tiers the page says update coverage "depends on the license key you buy". Ongoing development is said to be funded partly by a separate Teams subscription. 14-day refund. — [TypingMind buy page](https://www.typingmind.com/buy) (fetched)
- BYOK/local + one-time licence with an update window (BoltAI): Pro $99 (2 desktops + 1 mobile, 1 year of updates), Pro+ $199 (3 desktops, 1 year of updates), Lifetime $399 regular / $239 on sale (5 desktops, all future updates). After the year the buyer keeps the last version; renewal is optional at 40% off, priced on what the buyer originally paid. Without renewal, new features, technical support, Cloud Sync and mobile access stop. 30-day refund. No AI credits are included. — [BoltAI pricing](https://boltai.com/pricing) (fetched)
- Subscription with metered credits (Raycast): Free has no AI; Pro $10/mo ($96/yr) with 500 monthly AI credits and fast models only; Plus $20/mo with 3,000 credits and top-tier models; Max $50/mo with 7,500 credits. Each model burns credits at its own rate. Credits roll over one cycle and expire 60 days after grant; top-up credits expire after 12 months and need an active subscription. BYOK is included on Pro. — [Raycast pricing](https://www.raycast.com/pricing) (fetched)
- Annual subscription plus a high-priced lifetime option, no inference cost carried (Msty Studio): Free $0; Aurum $149/user/year; Aurum Lifetime $349 one-time with "lifetime access to Aurum features today and tomorrow". Works with local and online models; the page does not describe any included model usage. — [Msty pricing](https://msty.ai/pricing) (fetched)
- Subscription only, vendor pays for cloud inference (Wispr Flow): $15/mo or $144/yr, no one-time option; free tier reported as 2,000 words/week. — [Superwhisper comparison page](https://superwhisper.com/vs/wispr-flow/pricing) (competitor page), [Voibe pricing guide](https://www.getvoibe.com/resources/wispr-flow-pricing/) (secondary)
- Subscription plus lifetime where the product can run fully offline (Superwhisper): $8.49/mo, $84.99/yr, $249.99 lifetime. — [Superwhisper pricing comparison](https://superwhisper.com/vs/wispr-flow/pricing) (fetched; vendor marketing page)

### Inferences
- The lifetime price points that persist cluster at two levels: $39 to $99 for an app-only licence with BYOK, and $239 to $399 when "lifetime" also includes all future updates. No surviving example found sells unlimited vendor-paid cloud inference for a one-time fee.
- A hybrid is the pattern that fits a lifetime-support promise: one-time (or one-time plus update window) for the desktop app with local models and BYOK, and a separate, optional, metered subscription or credit pack for any vendor-hosted inference.
- Raycast's credit expiry rules (60 days, top-ups 12 months) show how subscription vendors keep credit liabilities from accumulating.

### Gaps
- No published revenue split (lifetime vs subscription) found for any of these vendors.
- Whether Superwhisper's lifetime licence includes its cloud models, and with what cap, was not stated on the page read.
- Alter (Mac AI app): no pricing found in this pass.

## 2. Documented failures: lifetime deals revoked or bankrupt, "unlimited" throttled, API-cost blowups

### Takeaway
The repeated failure is a one-time payment set against per-use AI cost: vendors revoke, re-tier, strip features, or shut down, and marketplace refund guarantees usually do not cover it. "Unlimited" plans fail the same way through quiet caps, and the backlash comes from the unclear wording more than from the price.

### Cited Findings
- ChatPlayground AI (2025): reported to have revoked all lifetime deals citing AI API costs and asked buyers to repurchase at $875. — [DEV Community post](https://dev.to/productimpossible/lifetime-subscriptions-dont-mean-what-you-think-they-mean-1hg7) (secondary); buyer complaints at [AppSumo review 1](https://appsumo.com/products/chatplayground-ai/reviews/lifetime-deal-means-nothing-less-than-fo-358462), [AppSumo review 2](https://appsumo.com/products/chatplayground-ai/reviews/lifetime-deal-issue-for-chatplayground-394331/)
- Straico (multi-model AI app; AppSumo lifetime tiers 1 to 5 sold Aug 2023 to Black Friday 2024): reported shut down on 22 July 2026; all lifetime licences stopped working that day; neither Straico nor AppSumo refunded lifetime buyers (AppSumo offered a coupon to buyers who wrote in by 31 July 2026); monthly and annual subscribers got prorated refunds; unused coins were lost. — [Zemith](https://www.zemith.com/en/learn/straico-pricing) (secondary, and Zemith is a competitor; it cites Straico's shutdown notice without a link. Treat as unverified against a primary source.)
- Qolaba: a buyer reports the API access included in the Tier 4 lifetime deal is being ended, with LTD API credits usable only on Gemini until 20 Dec 2026. — [AppSumo review](https://appsumo.com/products/qolaba/reviews/qolaba-scraps-the-included-api-access-mo-402358/) (user review)
- Logically.app: a reviewer says API access was removed months after purchase without compensation; the vendor reply frames AI reasoning models as a separate paid add-on to cover their cost. — [AppSumo review](https://appsumo.com/products/logically/reviews/returning-red-flag-367235/) (user review)
- Clodura AI: a buyer reports permanent shutdown on 31 July 2026 without clear refund information. — [AppSumo review](https://appsumo.com/products/cloduraai/reviews/regarding-clodura-ai-shutdown-and-lack-o-389772/) (user review)
- Non-AI precedents listed by one author: LeadCart shut down Jan 2022 with no refunds after selling $300 to $1,000 lifetime deals; Supermetrics revoked 2017 lifetime deals by 2020 after raising VC money; iBrave Hosting shut 1 Nov 2024 while a "lifetime" deal was still on sale under 20 days earlier; Ivacy VPN redefined "lifetime" as 5 years. — [DEV Community post](https://dev.to/productimpossible/lifetime-subscriptions-dont-mean-what-you-think-they-mean-1hg7) (secondary; individual cases not re-verified)
- VPNSecure (April 2025): new owners cancelled all lifetime plans, saying they had not known about them and had bought the technology, domain and customer database but not the liabilities; buyers were offered a discounted annual plan. — [TechSpot](https://techspot.com/news/107896-vpn-service-cancels-lifetime-subscriptions-after-takeover-new.html), [PC Gamer](https://www.pcgamer.com/hardware/vpn-cancels-lifetime-subscriptions-having-previously-been-unaware-it-was-selling-them)
- AppSumo itself: Noah Kagan disclosed on 7 Feb 2026 that revenue fell 50% over two years. The same report quotes a former AppSumo employee calling the lifetime model financially unsustainable, a critic saying lifetime pricing attracts vendors in cash-flow trouble (adverse selection), one buyer who lost access to 100+ of about 1,000 purchases, and a buyer refused a refund for a product that closed days after the warranty ended. — [PPC Land](https://ppc.land/appsumos-revenue-crashes-50-as-lifetime-deal-model-faces-existential-crisis/) (secondary, quoting X posts)
- "Unlimited" throttling (Cursor): on 16 June 2025 Cursor moved its $20 Pro plan from request limits to compute limits and added a $200 Ultra plan; users felt misled by "unlimited", which applied mainly to Auto mode. Cursor apologised on 4 July 2025, refunded unexpected charges incurred between 16 June and 4 July, and added usage alerts and spend limits. — [TechCrunch](https://techcrunch.com/2025/07/07/cursor-apologizes-for-unclear-pricing-changes-that-upset-users/), [Simon Willison](https://simonwillison.net/2025/Jul/5/cursor-clarifying-our-pricing), [Cursor forum](https://forum.cursor.com/t/clarifying-cursor-pro-pricing/113803)

### Inferences
- What went wrong, in order of frequency in these cases: (a) a fixed one-time price against an open-ended variable cost; (b) no written cap, so the cap was imposed later and read as a broken promise; (c) the seller's company was sold or closed and the lifetime obligation did not transfer; (d) the marketplace guarantee window (60 days at AppSumo) was far shorter than the promise.
- A solo developer is exposed to (c) by default: "lifetime" depends on one person continuing. A stated fallback (app keeps working offline or with the user's own key if the service ends) removes most of the harm these cases describe.
- Announcing limits in numbers at the point of sale is cheaper than adding them later: Cursor's refund and apology followed a wording problem.

### Gaps
- No primary Straico shutdown notice or first-party ChatPlayground statement was retrieved; both rest on secondary sources and buyer reviews.
- No audited figure for the API cost of a lifetime user at any failed vendor. A "$59 lifetime user consumed hundreds of dollars a year" claim appeared in a search summary but was not on the page when read, so it is not included as a finding.
- TechDirt's VPNSecure analysis returned HTTP 403 and was not read.

## 3. What indie desktop AI apps charge and how they handle model costs

### Takeaway
Almost every indie desktop AI app pushes model cost onto the user (local models or BYOK) and charges for the app; the few that pay for inference are subscription-only or credit-metered.

### Cited Findings
| App | Price (date fetched 2026-12-14 unless noted) | Model-cost handling | Source |
|---|---|---|---|
| Raycast | Free; Pro $10/mo; Plus $20/mo; Max $50/mo | Vendor-paid AI behind monthly credits (500 / 3,000 / 7,500); BYOK on Pro | [Raycast](https://www.raycast.com/pricing) |
| Msty Studio | Free; Aurum $149/yr; Aurum Lifetime $349 | Local and online models; no included usage described | [Msty](https://msty.ai/pricing) |
| Jan | Free, open source (Apache 2.0 per a comparison article) | Local models; also a front-end for cloud APIs with the user's keys | [Dupple](https://dupple.com/learn/best-free-local-llm-tools) (secondary) |
| LM Studio | Free, including at work since July 2025 (commercial-licence requirement removed); proprietary | Local models, user's hardware | [LM Studio blog](https://www.lmstudio.ai/blog/free-for-work), [Simon Willison](https://simonwillison.net/2025/Jul/8/lm-studio-is-free-for-use-at-work/) |
| TypingMind | $39 / $79 / $99 one-time; Teams on subscription | BYOK only; API costs excluded | [TypingMind](https://www.typingmind.com/buy) |
| BoltAI | $99 / $199 with 1 year of updates; Lifetime $399 ($239 sale) | User's provider keys or local models; no credits | [BoltAI](https://boltai.com/pricing) |
| MacWhisper | Pro reported at EUR 64 one-time on the official site, EUR 59 on Gumroad; App Store edition from $89.99 (sources disagree) | On-device Whisper models | [Voicy](https://usevoicy.com/blog/macwhisper-pricing/), [Spokenly](https://spokenly.app/blog/wispr-flow-vs-superwhisper-vs-macwhisper) (both secondary) |
| Superwhisper | $8.49/mo; $84.99/yr; $249.99 lifetime | Can run fully offline | [Superwhisper](https://superwhisper.com/vs/wispr-flow/pricing) |
| Wispr Flow | $15/mo or $144/yr; free tier 2,000 words/week; no lifetime | Vendor-paid cloud processing | [Superwhisper comparison](https://superwhisper.com/vs/wispr-flow/pricing), [Voibe](https://www.getvoibe.com/resources/wispr-flow-pricing/) (secondary) |

- A three-year cost comparison puts Wispr Flow Pro (annual billing) at $432 and says Superwhisper's lifetime licence is $182.01 cheaper over that period. — [Dupple](https://dupple.com/learn/wispr-flow-vs-superwhisper) (secondary)

### Inferences
- Lifetime options exist only where marginal cost is near zero (MacWhisper, Superwhisper offline, BoltAI, TypingMind, Msty). The cloud-dependent product in the set (Wispr Flow) has no lifetime tier.
- Lifetime is priced at roughly 2.3 to 3 years of the annual plan (Superwhisper $249.99 vs $84.99/yr = 2.9x; Msty $349 vs $149/yr = 2.3x). That multiple is a usable anchor.
- Free local tools (Jan, LM Studio) set the floor: a paid desktop assistant cannot charge for "chat with a local model" alone.

### Gaps
- Alter: no pricing data retrieved.
- MacWhisper's current official price was not confirmed on the vendor or Gumroad page.
- Wispr Flow's own pricing page was not read directly.

## 4. Current API prices for cheap fast models, STT/TTS, and cost per active user per month

### Takeaway
At December 2026 list prices the text model is the smallest line for a voice assistant; hosted TTS is the largest. A moderate user (about 10 minutes of voice a day) costs roughly $3 to $5 a month on an all-cloud budget stack and well under $1 if STT and TTS run locally. Prices move both ways: Google has announced a doubling of Gemini 3.8/3.6 Flash prices from 1 January 2027.

### Cited Findings
Text models, per 1M tokens (input / output):
- Claude Haiku 5.5: $0.10 / $0.50 for prompts up to 100,000 tokens; $0.50 / $2.50 for prompts over 100,000 tokens. Cache read $0.01. Batch is 50% off. — [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing) (fetched in full)
- Claude Haiku 4.5: $1 / $5; cache read $0.10. — [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- Claude 4.7 and later models use a tokenizer that produces about 30% more tokens for the same text. The Claude API has no free tier; minimum credit purchase is $5. — [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- Gemini 3.8 Flash and 3.6 Flash: $0.75 / $3.75 through 31 Dec 2026, then $1.50 / $7.50 from 1 Jan 2027. — [Google AI Studio pricing](https://aistudio.google.com/docs/pricing) (fetched; first 100,000 of 116,870 characters read)
- Gemini 3.5 Flash-Lite: $0.30 / $2.50. Gemini 3.1 Flash-Lite: $0.25 / $1.50 (audio input $0.50). Gemini 2.5 Flash-Lite: $0.10 / $0.40 (audio input $0.30). Free tier: free input and output tokens for the Flash and Flash-Lite text models listed. — [Google AI Studio pricing](https://aistudio.google.com/docs/pricing)
- OpenAI gpt-5.4-mini: $0.75 / $4.50 (cached input $0.075). gpt-5.4-nano: $0.20 / $1.25. gpt-4.1-mini: $0.40 / $1.60. gpt-4o-mini: $0.15 / $0.60. — [OpenAI pricing](https://developers.openai.com/api/docs/pricing) (fetched)

Speech-to-text:
- OpenAI: gpt-4o-mini-transcribe $0.003/min; gpt-transcribe $0.0045/min; gpt-4o-transcribe and Whisper $0.006/min; realtime transcription $0.017/min. — [OpenAI pricing](https://developers.openai.com/api/docs/pricing)
- Deepgram Nova-3: streaming $0.0077/min regular ($0.0048 promotional); pre-recorded $0.0043/min; multilingual streaming $0.0092/min. — [Deepgram pricing](https://deepgram.com/pricing.md) via search summary (not read directly; treat as unverified)

Text-to-speech:
- OpenAI: tts-1 $15 per 1M characters; tts-1-hd $30 per 1M characters; gpt-4o-mini-tts $0.60 per 1M text tokens plus $12 per 1M audio output tokens. — [OpenAI pricing](https://developers.openai.com/api/docs/pricing)
- Gemini 3.8 Flash-Lite TTS: $0.50 text in, $6 audio out per 1M tokens through 2026, then $1.00 / $12 from 2027. Gemini 3.8 Flash TTS: $9 audio out through 2026, $18 from 2027. — [Google AI Studio pricing](https://aistudio.google.com/docs/pricing)
- Deepgram Aura-2 $0.030 per 1,000 characters; ElevenLabs Flash/Turbo about $0.04 per 1,000 characters and its higher-quality models $0.08. — [AssemblyAI TTS pricing roundup](https://www.assemblyai.com/blog/tts-api-pricing) and search summary (secondary; unverified against elevenlabs.io)

Speech-to-speech:
- Gemini 3.8 Live: audio in $0.005/min, audio out $0.018/min. — [Google AI Studio pricing](https://aistudio.google.com/docs/pricing)
- OpenAI gpt-live-1.1: $0.05/min active, $0.02/min standby. gpt-realtime-2.1-mini: audio $10 in / $20 out per 1M tokens. — [OpenAI pricing](https://developers.openai.com/api/docs/pricing)

Industry per-minute benchmarks (telephony-style voice agents):
- Typical all-in range $0.05 to $0.30 per minute across STT, LLM and TTS; another estimate gives $0.12 to $0.33 including carrier minutes. — [The Next Web](https://thenextweb.com/news/the-economics-of-a-voice-agent-what-a-minute-of-conversation-actually-costs), [RaftLabs calculator](https://www.raftlabs.com/voice-ai-calculator/) (vendor calculators; rough)

### Inferences
Own arithmetic from the list prices above; the usage profile is an assumption, not a measurement.

Assumed moderate user: 10 minutes of voice a day = 300 min/month, half user speech and half assistant speech; 600 turns/month at 3,000 input and 150 output tokens each (1.8M input, 90k output, no caching); 150 minutes of speech taken as about 135,000 characters.

| Line | Option | Monthly cost |
|---|---|---|
| LLM | Claude Haiku 5.5 | $0.23 |
| LLM | Gemini 2.5 Flash-Lite | $0.22 |
| LLM | gpt-5.4-nano | $0.47 |
| LLM | Gemini 3.5 Flash-Lite | $0.77 |
| LLM | gpt-5.4-mini | $1.76 |
| LLM | Claude Haiku 4.5 | $2.25 |
| STT (150 min) | gpt-4o-mini-transcribe | $0.45 |
| STT (150 min) | Deepgram Nova-3 streaming (regular rate) | $1.16 |
| STT | local Whisper-class model | $0 |
| TTS (135k chars) | OpenAI tts-1 | $2.03 |
| TTS (135k chars) | Deepgram Aura-2 | $4.05 |
| TTS (135k chars) | ElevenLabs Flash | $5.40 |
| TTS | local model (for example Kokoro) | $0 |
| Speech-to-speech (150 in / 150 out) | Gemini 3.8 Live | $3.45 |
| Speech-to-speech (300 active min) | OpenAI gpt-live | $15.00 |

- All-cloud budget stack (cheap LLM + gpt-4o-mini-transcribe + tts-1): about $2.70 to $4.75 per moderate user per month. With local STT and TTS: about $0.25 to $2.25, i.e. the LLM line alone.
- A heavy user at 60 minutes a day is 6x: roughly $16 to $28 a month all-cloud. A flat $10 to $15 subscription loses money on that user unless usage is capped.
- Lifetime arithmetic: a $99 one-time sale nets about $93.55 after a 5% + $0.50 merchant-of-record fee. At $3 a month of vendor-paid inference it is exhausted in about 31 months, before any support or tax cost; at $16 a month, in under 6 months.
- Agentic use (tool definitions, screenshots, long histories) inflates input tokens well beyond the 3,000 per turn assumed; Anthropic's page lists about 4,500 extra input tokens for a computer-use toolset and about 6,600 for a browser toolset per request, and Haiku 5.5 costs 5x more above 100,000 prompt tokens.
- Price risk is real in both directions: Haiku 5.5 is 10x cheaper than Haiku 4.5, while Gemini 3.8 Flash doubles on 1 Jan 2027. A lifetime promise should not be costed on a single provider's current price.

### Gaps
- No published per-user cost figures from any indie voice-assistant vendor were found; the table is modelled.
- Gemini TTS and OpenAI realtime-mini are billed per audio token; tokens per second of audio were not confirmed, so they are not converted to per-minute costs here.
- The last 16,870 characters of Google's pricing page were not read.
- ElevenLabs and Deepgram prices were not confirmed on the vendors' own pages.
- Third-party comparison sites disagree on some model prices; only the vendors' pages are used above.

## 5. Support cost realities for lifetime buyers: update-policy patterns

### Takeaway
The standard pattern among established desktop apps is a perpetual licence for the version bought plus a fixed window of updates (usually 12 months), with discounted renewals; "all future updates forever" is sold as a separate tier at 2.4x to 4x the base price. Support is commonly tied to the update window.

### Cited Findings
- Sketch Mac-only licence: perpetual, includes one year of updates, no auto-renewal. — [Sketch support](https://sketch.com/support/mac-only-licenses/billing/auto-renewals)
- DevUtils: after one year the buyer keeps the last version indefinitely; renewal $24, 40% below the purchase price. — [DevUtils perpetual licence](https://devutils.com/perpetual_license/)
- Tinkerwell defines a "perpetual fallback licence" as the right to use a specific version forever without renewing. — [Tinkerwell](https://tinkerwell.app/perpetual-license)
- Nova (Panic): each renewal gives the current version plus one further year of updates. — [Nova FAQ](https://help.nova.app/faqs/purchasing/)
- BusyMac: 18 months of free updates from purchase. — [BusyMac licensing](https://busymac.com/help/licensing.html)
- Sublime Text: $99 personal licence reported to include 3 years of updates. — [Gaurav Tiwari](https://gauravtiwari.org/best-one-time-purchase-mac-apps/) (secondary; not confirmed on Sublime's site)
- BoltAI ties technical support, Cloud Sync and mobile access to the active update period, prices renewal at 40% off the price originally paid, and sells "Lifetime" (all future updates) at $399 against $99 for the one-year tier. — [BoltAI pricing](https://boltai.com/pricing)
- TypingMind states only its top tier ($99) gets all updates forever and that continued updates are funded in part by its Teams subscription. — [TypingMind](https://www.typingmind.com/buy)
- A reviewer of Mac app models calls perpetual use with an update window the fair and most common model among serious Mac apps, and says it should not be labelled "lifetime updates". — [Gaurav Tiwari](https://gauravtiwari.org/best-one-time-purchase-mac-apps/) (opinion)
- Lifetime deals give vendors upfront cash but require indefinite support with no recurring revenue; this is cited as a driver of AppSumo vendor shutdowns. — [PPC Land](https://ppc.land/appsumos-revenue-crashes-50-as-lifetime-deal-model-faces-existential-crisis/)

### Inferences
- "Lifetime support" is the most expensive word in the promise for a solo developer, because support hours scale with the installed base while lifetime revenue does not. The vendors above avoid it by promising lifetime use, time-boxed updates and support, and an optional renewal.
- If a true lifetime tier is offered, the market precedent is to price it at 2.4x to 4x the base licence (BoltAI $239 to $399 vs $99; Msty $349 vs $149/yr) and to keep a recurring product (Teams, cloud sync, hosted inference) that funds ongoing work.
- For an AI assistant, updates are not optional in practice: provider APIs and model IDs are deprecated regularly (Anthropic's pricing page lists several retired models), so a frozen "last version" can stop working with cloud providers. Local-model and BYOK paths are what make a perpetual fallback honest.

### Gaps
- No quantified support cost per lifetime customer (tickets per user per year, hours) was found for desktop software.
- JetBrains' fallback-licence terms were not retrieved.

## 6. Payment and licensing options usable from Bangladesh/South Asia, and regional pricing

### Takeaway
For a Bangladesh-based seller in December 2026, Paddle is the main merchant of record that is open (Bangladesh is not on its unsupported list; payouts by wire or Payoneer), and Polar lists Bangladesh as a payout country. Lemon Squeezy has closed sign-ups and shuts down on 31 March 2027, and Stripe Managed Payments does not accept Bangladesh-based businesses. Local gateways such as SSLCommerz only serve domestic BDT sales.

### Cited Findings
- Paddle: works with software businesses anywhere except a published unsupported list; Bangladesh is not on that list (Afghanistan, Myanmar, Iran, Russia and others are). The list is subject to change and Paddle may request more information before releasing payments. — [Paddle help: supported countries](https://www.paddle.com/help/start/intro-to-paddle/which-countries-are-supported-by-paddle) (fetched)
- Paddle payouts: by wire transfer or Payoneer (Payoneer in USD only); PayPal payouts in USD, EUR or GBP; monthly schedule, no on-demand withdrawal; a minimum threshold applies and balances below it carry over; for certain countries a $15 SWIFT fee may apply. — [Paddle help: when and how do I get paid](https://www.paddle.com/help/manage/get-paid/when-and-how-do-i-get-paid), [Paddle help: payout fees](https://www.paddle.com/help/manage/get-paid/is-there-a-fee-taken-for-payouts) (via search summary)
- Fees reported: Paddle and Lemon Squeezy 5% + $0.50 per transaction; Gumroad 10% + $0.50 (30% for sales through Gumroad Discover). — [Dodo Payments comparison](https://dodopayments.com/blogs/best-platform-sell-digital-products) (secondary)
- Lemon Squeezy: its supported-countries page states it is "no longer accepting new sign-ups and will shut down on March 31, 2027", and points to Stripe Managed Payments. Bangladesh and Pakistan were on its bank-payout list. — [Lemon Squeezy docs](https://docs.lemonsqueezy.com/help/getting-started/supported-countries) (fetched)
- Stripe Managed Payments (merchant of record): supported business locations are US, Canada, 31 European countries, Australia, Hong Kong, Japan and Singapore. Bangladesh, India and Pakistan are not listed. It supports software and has tax codes for hybrid AI services with a downloaded desktop client and for optional software maintenance agreements. — [Stripe docs: Managed Payments eligibility](https://docs.stripe.com/payments/managed-payments/eligibility) (fetched in full)
- Polar (merchant of record): lists Bangladesh as a supported payout country; payouts go through Stripe Connect Express. — [Polar docs](https://polar.sh/docs/merchant-of-record/supported-countries.md) (fetched)
- Gumroad: pays only by direct bank deposit or PayPal; it does not offer Payoneer, Wise, cheques or wire; a seller in a country with neither option cannot be paid out; 7-day minimum holding period. — [Gumroad help: getting paid](https://gumroad.com/help/article/13-getting-paid) (via search summary; country table not readable)
- SSLCommerz requires a Bangladesh-incorporated entity and settles in BDT to a local bank; it is a domestic gateway. — [TransFi](https://www.transfi.com/blog/sslcommerz-alternatives-for-cross-border-payments) (vendor blog)
- Payoneer has a partnership with bKash that lets eligible users move Payoneer funds to bKash; bKash lists Payoneer as a remittance option with daily and monthly BDT limits. — [Payoneer](https://www.payoneer.com/resources/business/weve-partnered-with-bkash-to-streamline-bangladeshi-cross-border-payments/), [bKash](https://www.bkash.com/en/products-services/payoneer)
- Regional pricing: Paddle supports country-specific price overrides set by purchasing power, using geolocation to pick the buyer's country. — [Paddle developer docs](https://developer.paddle.com/build/products/offer-localized-pricing/)
- Paddle's help article uses the Big Mac index to illustrate buying power in India at roughly 46% below the US. — [Paddle help: local currencies and buying power](https://www.paddle.com/help/grow/localisation/local-currencies-and-buying-power-between-countries)
- A PPP guide places India, Pakistan, Bangladesh and Sri Lanka in a 40% to 50% discount tier (citing IMF PPP data) and elsewhere advises starting at 30% and measuring. — [Fungies](https://fungies.io/ppp-pricing-saas-boost-global-revenue-2026.md) (vendor blog)

### Inferences
- Practical route today: Paddle with Payoneer or wire payout, then Payoneer to local bank or bKash. Polar is the alternative to test. Anything built on Lemon Squeezy has under four months of life.
- Selling to Bangladeshi buyers is a separate problem from being paid as a Bangladeshi seller: international MoRs charge in USD on international cards, which many local buyers lack, so a domestic BDT channel (SSLCommerz or direct bKash) with manual licence-key issue may be needed alongside the MoR.
- A 30% to 50% regional discount for South Asia is in line with published practice; with BYOK or local models the discount does not create a loss, but with vendor-paid inference the API cost is in USD and does not fall with the price.

### Gaps
- Whether Paddle approves an individual (non-incorporated) Bangladesh seller, and its exact minimum payout, was not confirmed; approval is case by case.
- Gumroad's Bangladesh payout status is unconfirmed.
- Claims that Stripe added Bangladesh bank accounts to Global Payouts on 27 May 2026, and that Bangladesh Bank eased freelancer forex rules in July 2026, come from secondary blogs ([GlobalSolo](https://www.globalsolo.global/blog/us-bank-account-bangladeshi-founder-getting-paid-2026.md), TransFi) and were not verified.
- Polar's fees and its policy on AI products and desktop licence keys were not on the page read.
- Bangladesh tax treatment of software export income (BASIS registration, exemptions) was not researched.

## 7. Legal and consumer-expectation risks of the word "lifetime"

### Takeaway
No regulator or court ruling was found that defines "lifetime" for software, so the risk is contractual and reputational: undefined "lifetime" has produced class actions, one reported $96 million settlement, and lasting public backlash when sellers later narrowed it.

### Cited Findings
- SiriusXM argued "lifetime" meant the lifetime of the device, ending subscriptions when the radio failed; a class action was reported settled for $96 million in 2021. — [DEV Community post](https://dev.to/productimpossible/lifetime-subscriptions-dont-mean-what-you-think-they-mean-1hg7) (secondary); see also [Subscription Insider](https://www.subscriptioninsider.com/monetization/auto-renew-subscription/legal-insider-proposed-settlement-for-class-action-lawsuit-against-sirius-xm-for-its-lifetime-subscriptions)
- Wondershare Filmora ($59.99 "lifetime" licence): the company said the licence covered only the purchased version when version 14 arrived; a class action was reported filed in February 2024; no outcome stated. — [DEV Community post](https://dev.to/productimpossible/lifetime-subscriptions-dont-mean-what-you-think-they-mean-1hg7) (secondary), [No Film School](https://nofilmschool.com/lifetime-licenses-need-to-knows)
- VPNSecure's buyers of the business declined to honour lifetime plans on the basis that they acquired assets and not liabilities. — [TechSpot](https://techspot.com/news/107896-vpn-service-cancels-lifetime-subscriptions-after-takeover-new.html)
- Ivacy VPN's terms redefined "lifetime" as 5 years. — [DEV Community post](https://dev.to/productimpossible/lifetime-subscriptions-dont-mean-what-you-think-they-mean-1hg7) (secondary)
- FTC activity found concerns recurring-charge and cancellation practices under the FTC Act and ROSCA (including a June 2026 suit), not the meaning of "lifetime". — [FTC press release, June 2026](https://ftc.gov/news-events/news/press-releases/2026/06/ftc-sues-stop-sprawling-enterprise-operating-unlawful-subscription-schemes), [Kelley Drye](https://www.kelleydrye.com/viewpoints/blogs/ad-law-access/ftc-files-lawsuit-to-stop-subscription-schemes)
- Stripe as merchant of record applies regional consumer-protection rules such as cooling-off periods and can issue refunds within 60 days of purchase. — [Stripe docs](https://docs.stripe.com/payments/managed-payments/eligibility)
- AppSumo's buyer protection is a 60-day money-back guarantee (one-year warranty for Plus members); buyers report it did not cover later shutdowns. — [PPC Land](https://ppc.land/appsumos-revenue-crashes-50-as-lifetime-deal-model-faces-existential-crisis/)

### Inferences
- The disputes all turn on an undefined term. The sellers that avoid them say exactly what is lifetime (the right to use the version bought, or named features), what is time-boxed (updates, support, cloud services), and what is excluded (API costs).
- "Lifetime support" from a solo developer is a promise a buyer will read as the buyer's lifetime; plainer wording such as "lifetime licence, 12 months of updates and support, renewable" matches the patterns in section 5 and removes the ambiguity.
- A written end-of-life clause (what still works if the developer stops: offline mode, local models, BYOK, no licence-server dependency) addresses the acquisition and shutdown cases above.

### Gaps
- No court decision defining "lifetime" for software licences was found; the Filmora case outcome is unknown.
- EU, UK and Bangladesh consumer-law treatment of "lifetime" claims was not researched; this needs legal advice before the term is used in marketing.
- The SiriusXM settlement figure comes from a secondary post and was not checked against court records.
