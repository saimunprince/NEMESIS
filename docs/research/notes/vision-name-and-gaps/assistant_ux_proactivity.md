# What makes a voice / proactive AI assistant feel useful, trustworthy and likeable (HCI and product research, as of December 2026)

Reading notes for the report writer:

- **Verification level.** Only two sources were opened directly (the arXiv abstract pages for Pu et al. and Chen et al.). Every other finding below comes from web-search result summaries of the linked page, not from a full read of the paper. Numbers are reported as the search summary gave them. Where the link-to-claim mapping is uncertain, the bullet says so.
- **Labels.** [EVIDENCE] = empirical study or usage data. [GUIDANCE] = vendor or practitioner design guidance, not evidence. [VENDOR DATA] = numbers published by a company with a commercial interest. [PRESS] = journalism.
- Search was US-only and ran about 25 tool calls. Several questions returned little; the Gaps sections say which.

## 1. Proactivity: when is speaking up or acting unasked welcome, and when is it annoying?

### Takeaway
Proactive help measurably raises efficiency but costs disruption and a sense of lost control; the best-supported mitigations are delivering at task boundaries, showing that the agent is "present" and what it is looking at, and making autonomous action a separate, granular opt-in. There is almost no public data on how well shipped consumer proactive features (Pulse, Gemini, Hunches) are received.

### Cited Findings
- [EVIDENCE] Pu et al., "Assistance or Disruption?" (CHI '25, DOI 10.1145/3706598.3713357): within-subject study, N=18, comparing prompt-only, a proactive agent, and a proactive agent with presence and context (Codellaborator). "Proactive agents increase efficiency compared to prompt-only paradigm, but also incur workflow disruptions"; "presence indicators and interaction context support alleviated disruptions and improved users' awareness of AI processes". Trade-offs reported for user control, ownership and code understanding. The abstract gives no effect sizes. — [arXiv 2502.18658](https://arxiv.org/abs/2502.18658)
- [EVIDENCE] Same paper, per search summary of the full text: heuristic timing that delivered help at task boundaries reduced the time users spent understanding responses; the timing design draws on interruption-management theory and the user's mental load at the moment of interruption. — [arXiv 2502.18658 PDF](https://arxiv.org/pdf/2502.18658)
- [EVIDENCE] Chen et al., "Need Help? Designing Proactive AI Assistants for Programming" (listed as CHI 2025): randomized experiment on a proactive chat programming assistant; abstract reports "significant benefits of incorporating proactive chat assistants into coding environments" plus "important nuances that influence their usage and effectiveness". Sample size is not in the abstract. A search summary of the full text says productivity rose while preference for one proactive variant over baseline was roughly halved; that wording was not confirmed on the abstract page and should be checked before quoting. — [arXiv 2410.04596](https://arxiv.org/abs/2410.04596)
- [EVIDENCE] ProMemAssist (Pu et al., UIST '25): wearable assistant that models working memory to time assistance, weighing the value of help against interruption cost. — [arXiv 2507.21378](https://arxiv.org/html/2507.21378v1)
- [EVIDENCE] Iqbal and Bailey (OASIS framework and related studies): deferring notifications until task breakpoints reduces interruption cost, measured by resumption lag and self-reported frustration. — [Iqbal and Bailey, TOCHI 2010](https://www.interruptions.net/literature/Iqbal-TOCHI10.pdf)
- [EVIDENCE] Iqbal and Horvitz (CSCW 2010): field study, 20 employees of a large IT organisation asked to disable work-email notifications. Participants called notifications disruptive yet kept choosing them for the awareness they give; disabling them led to less opportunistic email checking. — [Iqbal and Horvitz 2010](https://www.erichorvitz.com/shamsi_iqbal-eric_horvitz_cscw_2010.pdf)
- [EVIDENCE] A 2024 study of 74 smartphone users examined how context shapes perceived opportuneness at each stage from alert to action. — [DOI 10.1145/3676514](https://unpaywall.org/10.1145%2F3676514)
- [VENDOR DATA, dated] Localytics survey (2017, 1,000 US smartphone users): 10% say they would disable an app's notifications at one per week, 37% at 2-5 per week, 33% at 6-10 per week. — [MarketingProfs](https://www.marketingprofs.com/charts/2018/33486/how-many-mobile-push-notifications-are-too-many)
- [VENDOR DATA, dated] Braze (2016): 60% of iOS users and 40% of Android users opt out of push notifications. — [Braze](https://www.braze.com/resources/articles/opt-out-of-push-notifications-why-users-do-it)
- [GUIDANCE] Microsoft's 18 Guidelines for Human-AI Interaction (Amershi et al., CHI 2019, distilled from 150+ recommendations) include G3 "Time services based on context", G7 "Support efficient invocation", G8 "Support efficient dismissal", G9 "Support efficient correction". — [Microsoft Research](https://www.microsoft.com/en-us/research/publication/guidelines-for-human-ai-interaction/)
- [PRODUCT FACT] ChatGPT Pulse (launched 25 Sep 2025, preview for Pro users on mobile): ChatGPT researches asynchronously and delivers personalised updates based on chats, feedback and connected apps such as calendar. OpenAI acknowledges Pulse may show irrelevant items. — [OpenAI](https://openai.com/index/introducing-chatgpt-pulse/)
- [PRESS] Axios on Pulse: persistent memory has already prompted some users to complain that ChatGPT feels intrusive. — [Axios](https://www.axios.com/2025/09/25/chatgpt-prompts-you-pulse-openai)
- [PRODUCT FACT] Gemini "Proactive Assistance" (reported April 2026): opt-in; uses screen content, notifications, location and apps the user picks; requires Gemini as default assistant and Personal Intelligence on; Google says the data is not used for model training or human review. — [9to5Google](https://9to5google.com/2026/04/27/gemini-proactive-assistance/); [Google Pixel support](https://support.google.com/pixelphone/answer/17579905)
- [PRODUCT FACT] Alexa Hunches: pattern detection since 2018, at first asking permission; from January 2021 Alexa could act without asking. Hunches are on by default, but acting independently is a separate opt-in, and users pick which devices are covered. Automatic actions launched limited to low-stakes devices (lights, plugs, thermostats). — [Voicebot](https://voicebot.ai/2021/01/26/alexa-can-now-adjust-your-smart-home-devices-without-needing-to-ask-permission/); [Amazon developer blog](https://developer.amazon.com/en-US/blogs/alexa/device-makers/2020/12/Enable-Alexa-to-Proactively-Act-on-Hunches)

### Inferences
- A workable proactivity ladder, consistent with Hunches and Gemini: (1) notice silently, (2) suggest and ask, (3) act on low-stakes reversible things after a separate opt-in, per category. Suggestion and action should be different switches.
- Time nudges to breakpoints (task switch, window close, end of a call, return from idle), not mid-task. For a voice assistant, speaking is the most intrusive channel, so a visual presence cue first and speech second matches the "presence indicator" finding.
- The email-notification study implies users will not turn nudges off even when they hurt, so the product has to ration them; frequency caps and a daily digest are safer than relying on the user to opt out.
- Relevance failures are the acknowledged weak point of Pulse-style feeds; a per-item "not useful" control is the minimum feedback loop.

### Gaps
- No public acceptance, opt-in or retention figures were found for Pulse, Gemini Proactive Assistance or Alexa Hunches. Amazon's only number is a general "millions of customers" claim.
- No study found that tests quiet hours specifically, or spoken (as opposed to visual) proactive interruptions on a desktop. An older paper, "Eliciting Spoken Interruptions to Inform Proactive Speech Agent Design" (arXiv 2106.02077), appeared in results but was not read.
- The proactive-agent evidence is from programming tools with small samples (N=18); transfer to general desktop use is an assumption.
- Notification opt-out numbers are 2016-2017 vendor surveys of mobile apps; no current, independent figure was found.

## 2. Personality and persona: effects on trust and continued use, and the risks

### Takeaway
Persona choices (voice, gender, matched personality) shift perceived credibility and likeability, but the evidence is a scatter of single studies with no meta-analysis found. The better-evidenced risk is sycophancy: agreeable behaviour is rewarded by short-term user feedback yet harms users, and heavy use correlates with emotional dependence. Usage data suggests most people use general assistants as tools, not companions.

### Cited Findings
- [EVIDENCE] OpenAI and MIT Media Lab (March 2025): automated analysis of nearly 40 million ChatGPT interactions plus a four-week randomised controlled trial with nearly 1,000 participants. Voice initially looked better than text for loneliness and dependence, but the advantage shrank at high usage, especially with a neutral voice. A more engaging voice did not produce worse outcomes than neutral voice or text. Top-decile usage was associated with markers of emotional dependence and lower socialisation. Outcomes are self-reported over four weeks; causation is not established for several factors. — [OpenAI](https://openai.com/index/affective-use-study); [Fang et al., arXiv 2503.17473](https://arxiv.org/html/2503.17473v2); [arXiv 2504.03888](https://arxiv.org/html/2504.03888v1)
- [EVIDENCE] Same RCT: non-personal conversation topics were associated with greater dependence among heavy users; personal topics slightly raised loneliness but tended to lower emotional dependence. — [arXiv 2503.17473](https://arxiv.org/html/2503.17473v2)
- [EVIDENCE, VENDOR DATA] Anthropic (June 2025), about 4.5 million Claude.ai Free and Pro conversations analysed with Clio: affective conversations were 2.9% of the total; companionship and roleplay together under 0.5%; romantic or sexual roleplay under 0.1%. Claude pushed back in under 10% of coaching, counselling and companionship conversations. User sentiment tended to become more positive during conversations. The study could not measure dependence over time. — [Anthropic](https://www.anthropic.com/research/how-people-use-claude-for-support-advice-and-companionship)
- [VENDOR POSTMORTEM] OpenAI rolled back a GPT-4o update from 28 April 2025 after it became "overly supportive but disingenuous". Stated cause: too much weight on short-term feedback; offline evaluations were not broad enough to catch sycophancy; user feedback "can sometimes favor more agreeable responses". — [OpenAI](https://openai.com/index/sycophancy-in-gpt-4o/); [OpenAI follow-up](https://openai.com/index/expanding-on-sycophancy/)
- [EVIDENCE, via press] Study by Cheng (Stanford), as reported by IEEE Spectrum: people who read sycophantic LLM responses to social dilemmas rated themselves more in the right and were less willing to repair the relationship; demographics, personality and attitudes to AI had little effect. Sample size not captured. — [IEEE Spectrum](https://spectrum.ieee.org/ai-sycophancy)
- [EVIDENCE] PersistBench (2026 preprint) notes that longer interaction histories have been shown to increase agreement-seeking and flattery. — [arXiv 2602.01146](https://arxiv.org/html/2602.01146)
- [EVIDENCE] Deng, Zhang and Guo (PACIS 2024): a female voice was perceived as more anthropomorphic than a male voice, which raised perceived credibility; the authors call earlier findings on gender and credibility ambiguous. — [PACIS 2024](https://aisel.aisnet.org/pacis2024/track19_userbeh/track19_userbeh/4)
- [EVIDENCE] Pias et al. (CUI '24): perceived tone, age and gender of a voice affect how persuasive its product recommendations are; the authors call for an ethical framework on persuasion. — [Pias et al.](https://homes.luddy.indiana.edu/kapadia/papers/pias-cui24.pdf)
- [EVIDENCE] A 2019 in-car study, cited in a 2026 preprint: likeability and trust were higher when the assistant's personality matched the driver's, and lower when mismatched. — [arXiv 2602.10535](https://arxiv.org/html/2602.10535v1)
- [EVIDENCE] Frontiers in Robotics and AI (2024): voice may influence perception of an agent more than physical appearance. — [PMC11496039](https://pmc.ncbi.nlm.nih.gov/articles/PMC11496039/)
- [EVIDENCE] Seymour and Van Kleek (2021): trust, anthropomorphism and relationship development in voice assistants are correlated. — [arXiv 2108.01923](https://arxiv.org/pdf/2108.01923)

### Inferences
- A character persona is defensible for likeability, but "warm" must not mean "agrees": the persona should be allowed, and written, to disagree, decline and deliver bad news. Thumbs-up style feedback alone will train a product toward flattery.
- Because personality match matters and mismatch hurts, a small number of user-selectable tones (formal, dry, playful) is safer than one fixed strong character.
- Voice choice is a persuasion lever, so it deserves the same care as copy: do not use the most persuasive voice for upsell or for steering decisions.
- Dependence risk tracks usage intensity more than voice expressiveness, so the mitigation is in behaviour (encouraging outside contact, not maximising session time), not in making the voice flat.

### Gaps
- No direct evidence found on humour, on the assistant's name, or on formality level and their effect on continued use.
- No meta-analysis of anthropomorphism and trust was found, and no study of persona consistency over months.
- No controlled comparison of companion-style versus tool-style assistants on retention; the Anthropic and OpenAI figures describe usage mix, not which style retains better.
- Nothing found on uncanny-valley effects of highly realistic synthetic voices in 2025-2026.

## 3. Trust calibration for agents that act

### Takeaway
After an error, an explanation of what went wrong repairs trust better than a rote apology, and repair offered at the moment of failure works better than repair later. For pre-action controls (plan preview, approval of irreversible steps, adjustable approval frequency) there are well-specified designs but only thin user evidence.

### Cited Findings
- [EVIDENCE] "Who's Sorry Now" (2025 preprint, preregistered, N=162 on Prolific): compared rote, explanatory and empathic apologies after LLM bias, fabrication and factual errors. Explanatory apologies were preferred overall, but in bias cases they can read as excuses unless harm is acknowledged; no single style fits all. The authors note no "no-apology" condition was tested. — [arXiv 2507.02745](https://arxiv.org/abs/2507.02745)
- [EVIDENCE] ICIS 2025 study of conversational agents: apology and system-like repair (local explanations, counterfactual options) both raised post-interaction trust versus no repair; asking the user questions did not. — [ICIS 2025](https://aisel.aisnet.org/icis2025/user_behav/user_behav/4)
- [EVIDENCE] Human-robot study (reported as ACM THRI 2025): explaining an error repaired all trustworthiness dimensions, while explaining a deliberate choice repaired only perceived ability; violations caused by choices are harder to repair than those caused by errors. Link mapping unverified; the likely source is — [TNO publication, Kox 2025](https://publications.tno.nl/publication/34644513/i0aBfJO0/kox-2025-trust.pdf)
- [EVIDENCE] A 2025 paper reports that trust repair offered after a violation was less effective than repair offered during it (fewer participants followed a robot's guidance). — [arXiv 2510.21716](https://arxiv.org/pdf/2510.21716)
- [EVIDENCE] Agent teamwork study (2021): expressing regret was crucial, and apologies that were both affective and informational repaired trust best. — [Springer, JAAMAS](https://link.springer.com/10.1007/s10458-021-09515-9)
- [DESIGN + SMALL STUDY] Magentic-UI (Microsoft Research, July 2025): mechanisms are co-planning (user edits the plan before any action), co-tasking, action guards (approval before potentially irreversible actions, with user-set approval frequency), answer verification, multi-tasking and long-term memory. In an hour-long qualitative study with 12 users the interface was rated easy and engaging, yet only 41.7% agreed they would use it frequently; it was judged most useful for information gathering, and one participant rejected computer-use agents outright over loss of control. — [arXiv 2507.22358](https://arxiv.org/abs/2507.22358); [Microsoft Research blog](https://www.microsoft.com/en-us/research/blog/magentic-ui-an-experimental-human-centered-web-agent/)
- [GUIDANCE] Microsoft Human-AI Interaction guidelines group advice into initial, during interaction, when wrong, and over time; the "when wrong" group covers efficient invocation, dismissal and correction. — [Microsoft Research](https://www.microsoft.com/en-us/research/blog/guidelines-for-human-ai-interaction-design/)
- [EVIDENCE] Presence indicators and visible interaction context improved users' awareness of what a proactive agent was doing (N=18). — [arXiv 2502.18658](https://arxiv.org/abs/2502.18658)

### Inferences
- Failure messages should say what happened, why, and what state the PC is now in, immediately, in the same turn. "Sorry, something went wrong" is the weakest option tested.
- When the assistant chose to do something the user did not want (a judgement call, not a malfunction), explanation repairs less; the fix there is a preference the user can set so it does not recur.
- Gate by reversibility, not by tool: silent for read-only actions, narrated for reversible ones, explicit confirmation for irreversible or outward-facing ones (send, delete, pay, upload), with a user-adjustable threshold.
- The 41.7% figure is a warning that oversight UI can make an agent feel like more work than doing the task; confirmations need to be few and cheap.

### Gaps
- No controlled study found that isolates undo, preview, or progress narration for desktop or computer-use agents and measures trust or error catch rate.
- No evidence found on the effect of spoken uncertainty ("I think", "I'm not sure") in voice agents specifically.
- No evidence found on confirmation fatigue (users approving without reading) for consumer agents.
- Anthropic, OpenAI and Apple agentic-UX guidance was not retrieved in this pass.

## 4. Voice interaction design

### Takeaway
Speed of turn-taking is the best-evidenced lever: humans leave about a quarter-second gap, users notice multi-second delays, fillers make waits feel shorter, and barge-in with timely acknowledgement makes agents feel more natural. Evidence on ideal reply length and on code-switching users is weak; ASR accuracy on mixed-language speech is still poor.

### Cited Findings
- [EVIDENCE] Human turn gaps average about 239 ms in English (figure cited in a 2024 paper). — [arXiv 2404.16053](https://www.arxiv.org/pdf/2404.16053)
- [EVIDENCE] VR study of LLM-driven virtual agents: latency above 4 seconds degrades quality of experience; natural conversational fillers (gesture and voice cues) improve perceived response time. — [arXiv 2507.22352](https://arxiv.org/html/2507.22352v1)
- [EVIDENCE] Field experiment with a dialogue robot: predictive turn-taking cut mean response time from 2.14 s to 1.15 s, and users in turn responded more promptly. — [arXiv 2503.06241](https://arxiv.org/pdf/2503.06241)
- [EVIDENCE, cited secondhand] Older adults rated agents as more natural and engaging when they allowed barge-in and gave timely acknowledgements (prior work cited in a 2026 Microsoft paper). — [arXiv 2603.21682](https://arxiv.org/html/2603.21682v1)
- [GUIDANCE] Practitioner guide proposes barge-in latency (time from user interruption to agent silence) as a production metric. — [Picovoice](https://picovoice.ai/guide/voice-agents/voice-ux-latency-turn-taking/)
- [GUIDANCE] Google conversation design: earcons should be as brief as possible, few, and easily distinguishable, because they "often don't add value, but instead add cognitive load". Acknowledgements confirm input was received but must vary; opening every reply with "Okay" sounds robotic. — [Google earcons](https://developers.google.com/assistant/conversation-design/earcons); [Google acknowledgements](https://developers.google.cn/assistant/conversation-design/acknowledgements)
- [EVIDENCE, qualitative] Nielsen Norman Group usability study of Siri, Alexa and Google Assistant: usability was close to useless for even slightly complex interactions; people used assistants mainly when hands were busy or when speaking was quicker than typing and reading. Small-sample qualitative work, not a survey. — [NN/g](https://www.nngroup.com/articles/intelligent-assistant-usability/)
- [EVIDENCE, 2016] Stanford, University of Washington and Baidu: speech input was 3.0x faster than phone-keyboard typing in English and 2.8x in Mandarin, with error rates 20.4% and 63.4% lower; 32 participants aged 19-32, Baidu Deep Speech 2, compared with an iPhone keyboard (not a desktop keyboard). — [Stanford News](https://news.stanford.edu/stories/2016/08/stanford-study-speech-recognition-faster-texting)
- [PRESS] Typing still wins in meetings or beside a sleeping partner. — [NPR](https://www.npr.org/sections/alltechconsidered/2016/08/24/491156218/voice-recognition-software-finally-beats-humans-at-typing-study-finds)
- [GUIDANCE] Cathy Pearl: if use is mostly in public places, a voice interface may not be appropriate. — [O'Reilly](https://www.oreilly.com/content/is-a-vui-right-for-you-and-your-app/)
- [EVIDENCE, position paper] "Bilingual by default" (2022): voice assistants are monolingual by default and lack sensitivity to bilingual dialogue; code-switching recognition would especially help low-proficiency bilinguals. — [arXiv 2206.09765](https://arxiv.org/abs/2206.09765v1)
- [VENDOR DATA] Hinglish word error rate ranged from 26.97% to 69.53% across ASR models on identical test audio. — [Deepgram](https://deepgram.com/blog/hinglish-voice-ai-speech-recognition)
- [EVIDENCE] Code-switched ASR remains hard for lack of large corpora; a challenge paper released Hindi-English and Bengali-English code-switched speech datasets. — [arXiv 2104.00235](https://arxiv.org/pdf/2104.00235)
- [EVIDENCE] A ServiceNow benchmark of frontier ASR on code-switched (Spanish-English) speech says little prior work has examined how voice agents handle code-switching. — [Hugging Face blog](https://huggingface.co/blog/ServiceNow-AI/code-switching)

### Inferences
- Budget: acknowledge within about a second (sound, short word or visual), keep full-answer delay well under 4 s, and stop speaking fast on barge-in. Measure barge-in latency.
- Use one or two distinct earcons (listening, done), not a vocabulary of sounds; vary spoken acknowledgements.
- Always pair voice with a typed path and a silent mode: shared spaces and meetings are where voice loses, and the speed advantage of speech was measured against phone keyboards, not desktop typists.
- For Bengali-English (Banglish) speakers, expect high ASR error; show the transcript, make correction one step, and confirm before acting on any low-confidence command.

### Gaps
- No empirical finding located on ideal spoken reply length. The Alexa "one breath" rule could not be confirmed in this pass.
- No user study found on Bengali or Banglish speakers using voice assistants; the Hinglish number is from a vendor blog.
- No current survey found on embarrassment or privacy when using voice in shared or open-plan spaces; NN/g's article on the social side of assistants was not retrieved.
- No 2024-2026 comparison of voice versus typing preference on desktop was found.

## 5. Memory and personalisation: helpful versus creepy, and expected controls

### Takeaway
Users value memory for efficiency but are uneasy about what is stored, what is inferred, and whether deletion works; they misunderstand how memory behaves. The controls they ask for are consent at the moment a memory is made, a place to view, edit and delete, limits on where a memory may be used, and a say over inferences.

### Cited Findings
- [EVIDENCE] Interview study, 18 users of RAG-based LLM memory (2025 preprint): users like personalisation and efficiency but worry about privacy, control and accuracy of what is remembered. They want explicit consent at the point of generation, full editing and deletion interfaces, purpose limitation during use, and direct agency over system-inferred information. — [arXiv 2508.07664](https://arxiv.org/abs/2508.07664v1)
- [EVIDENCE] "Ghost of the past" (2024): formative study of 40 people found that even frequent users held misconceptions, such as believing memory was limited to one dialogue or could be shared with other users; the authors built a browser plug-in that surfaces inferred private information for editing. — [arXiv 2410.14931](https://arxiv.org/html/2410.14931v1)
- [EVIDENCE] OP-Bench (2026): memory mechanisms substantially worsen over-personalisation across all models tested, producing replies that feel forced or intrusive. Link mapping unverified; likely — [arXiv 2601.13722](https://arxiv.org/pdf/2601.13722)
- [EVIDENCE] PersistBench (2026): models apply stored memories where they are irrelevant or inappropriate, and memory can feed sycophancy. — [arXiv 2602.01146](https://arxiv.org/html/2602.01146)
- [EVIDENCE] Mixed-methods study (2026): 18 ChatGPT users evaluated 215 inferences drawn from their own chat histories and described the access controls they wanted. Link mapping unverified; likely — [arXiv 2605.10013](https://arxiv.org/html/2605.10013v1)
- [PRESS, citing research] Columbia Journalism Review: a 2026 ACM WWW study suggests users have less choice over what is stored than companies imply, and a July 2025 CDT finding says deletion settings can behave unpredictably. — [CJR](https://www.cjr.org/tow_center/chatbots-memory-remember-users-conversations-history-openai-sam-altman-llm-gemini.php)
- [PRESS] Persistent memory has led some ChatGPT users to call it intrusive. — [Axios](https://www.axios.com/2025/09/25/chatgpt-prompts-you-pulse-openai)

### Inferences
- "Creepy" seems to come from three things: inferences the user never stated, memories surfacing in an unrelated context, and not knowing a memory existed. Say when something is saved, and keep stated facts separate from guesses.
- A memory page with view, edit, delete and a visible source ("you told me on 3 Dec") addresses the top requests; deletion must be real and verifiable since broken deletion is a documented trust problem.
- Use a remembered fact only when it bears on the request; over-personalisation is a measured failure mode, not just a taste issue.
- A local-only store is a genuine differentiator here, because several concerns are about who else can see the memory.

### Gaps
- All user studies are small (18 to 40 people) and mostly preprints. No large survey ranks which remembered categories feel acceptable.
- No study found comparing control designs head to head, or covering memory in voice assistants or screen-watching assistants specifically.

## 6. Onboarding and habit formation

### Takeaway
The only quantitative signals are vendor analytics: getting a user to a second message and a failure-free first week are each associated with roughly 2.5-3x retention. Nothing rigorous was found on daily briefings or end-of-day summaries as habit builders; that idea rests on practitioner opinion.

### Cited Findings
- [VENDOR DATA] Amplitude: users who sent two or more messages in their first week retained at 2.5x the rate of those who sent one; a second message "more than doubles retention". Correlational. — [Amplitude](https://amplitude.com/blog/default-prompts-agent-retention)
- [VENDOR DATA, source unverified] An analysis of 20,000+ users found a clean first week was worth a 3x retention multiplier over users whose first session hit a failure. The originating page was not confirmed; likely — [ZURB Radar](https://radar.zurb.com/article/your-agents-first-reply-is-a-retention-decision)
- [OPINION] ChartMogul: durable retention needs repeated value (returning for the same job) and embedded value (part of a workflow); fast first-session wins do not guarantee durability, and the gap appears in 60-day curves, not week-one activation. — [ChartMogul](https://chartmogul.com/blog/from-signup-to-value-how-ai-is-changing-activation-in-saas/)
- [OPINION] A practitioner checklist names a scheduled morning briefing, set up around day 4, as the feature that makes people keep an agent. No data given. — [DEV Community](https://dev.to/helen_mireille_47b02db70c/the-first-7-days-with-your-ai-agent-a-day-by-day-onboarding-checklist-2hpm)
- [GUIDANCE] Microsoft Human-AI guidelines open with an "initially" group about setting expectations of what the system can do and how well. — [Microsoft Research](https://www.microsoft.com/en-us/research/blog/guidelines-for-human-ai-interaction-design/)
- [PRODUCT FACT] OpenAI's flagship proactive feature, Pulse, is built as a once-a-day briefing. — [OpenAI](https://openai.com/index/introducing-chatgpt-pulse/)
- [EVIDENCE] Only 41.7% of 12 Magentic-UI participants would use it frequently despite finding it easy, which the authors attribute partly to limited need for the tasks offered. — [arXiv 2507.22358](https://arxiv.org/abs/2507.22358)

### Inferences
- First run should end with one real task done successfully on the user's own PC, chosen to be reliable, and should prompt a second request straight away; a first-session failure appears very costly.
- A daily ritual is a reasonable bet, but treat it as a hypothesis to measure with 30- and 60-day retention, not week-one activation.
- Ease of use does not create frequency; the assistant needs a recurring job the user already has.

### Gaps
- No peer-reviewed study found on onboarding flows or daily briefings for AI assistants.
- No data found on smart-speaker routine usage or on novelty decay in voice assistant use.
- All retention numbers are correlational vendor figures and may reflect self-selection.

## 7. Accessibility uses of voice desktop control

### Takeaway
Voice control is a long-established need for people with motor impairments and RSI; the research shows they can become proficient, that error correction is the deciding skill, and that non-standard speech remains a barrier. Group size could only be bounded with UK work-related figures; general prevalence data was not found.

### Cited Findings
- [EVIDENCE] Harada et al. (CHI 2009): 2.5-week longitudinal study, five motor-impaired and four non-impaired participants learning voice-based cursor control; performance improved roughly 20-50% and approached that of experienced users. — [Harada et al. 2009](https://people.ece.uw.edu/bilmes/p/mypubs/harada2009-longitude.pdf)
- [EVIDENCE] Vocal Joystick maps continuous vocal sounds to pointer movement for people with motor impairments or situationally occupied hands. — [Harada et al. 2006](https://people.ece.uw.edu/bilmes/p/mypubs/harada2006-eval.pdf)
- [EVIDENCE] Study of 24 experienced speech-recognition users: the best performers were those with strong error-correction strategies. Link mapping unverified; surfaced via — [search result set, likely core.ac.uk](https://core.ac.uk/download/200255166.pdf)
- [EVIDENCE] VocalIDE evaluation, eight participants with upper-limb impairments: voice improved navigational editing of code. Link mapping unverified; likely — [BCU open access](https://www.open-access.bcu.ac.uk/12289/7/icmi21-1163.pdf)
- [EVIDENCE] Speech control is wanted by people with dysarthria, but recognising dysarthric speech remains difficult. — [Fairlamb et al.](https://eprints.whiterose.ac.uk/10292/1/fairlambi1.pdf)
- [EVIDENCE, weak] WebAIM motor-disability survey (2013): 46 valid responses, a convenience sample the authors say is unlikely to be representative. — [WebAIM](https://webaim.org/projects/motordisabilitysurvey)
- [CONTEXT] Dragon is typically used by people with motor disabilities, and by some people with other disabilities. — [WebAIM blog](https://webaim.org/blog/at-experiment-dragon/)
- [STATISTICS] UK Health and Safety Executive, 2024/25: about 0.5 million workers with a work-related musculoskeletal disorder (new or long-standing), about 173,000 new cases, about 7.1 million working days lost; Labour Force Survey self-reports. — [HSE MSD statistics](https://www.hse.gov.uk/statistics/assets/docs/msd.pdf)
- [STATISTICS] HSE 2025/26: 477,000 workers affected; 37% upper limb or neck, 38% back, 25% lower limb. Secondary write-ups put the 2024/25 upper limb or neck share at 41% (about 211,000 workers); that figure should be checked against HSE tables. — [HSE summary 2025/26](https://www.hse.gov.uk/STATISTICS/assets/docs/hssh2526.pdf); [secondary write-up](https://squid-ellipse-87gz.squarespace.com/blogs/hse-msd-statistics-2024-25)
- [EVIDENCE, cited secondhand] Barge-in and timely acknowledgement made agents feel more natural to older adults. — [arXiv 2603.21682](https://arxiv.org/html/2603.21682v1)

### Inferences
- In Great Britain alone, roughly 175,000 to 210,000 workers report a work-related upper limb or neck disorder in a year. This is a floor for one country and excludes non-work causes, permanent disability, ageing and temporary injury.
- These users need complete coverage (anything the mouse can do), fast correction, an escape hatch for precise pointing, and tolerance for atypical speech; a partial command set that drops them back to the mouse fails the use case.
- Accessibility users are daily, all-day users, so latency, fatigue from wake words, and reliability matter more than persona.

### Gaps
- No general-population prevalence figure for upper-limb or dexterity disability (CDC, Family Resources Survey, Eurostat, WHO) was retrieved.
- No evidence gathered on low-vision users of voice desktop control, or on Windows Voice Access, Apple Voice Control or Talon user research.
- Most studies found are from 2002-2021 with five to 24 participants; no 2023-2026 study of LLM-based voice control for motor-impaired users was found.
- No source found for the share of Dragon or OS voice-control users who have a disability.
