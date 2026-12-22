# Jarvis next-level plan

Written 14 December 2026. Plan only: no code was changed in the session that produced it.

## 1. What this plan rests on

| Source | How it was read | Trust |
|---|---|---|
| Jarvis code (this repo) | Four read-only scans: memory and prompt, skills and tools, security and process model, voice path | File and line references come from those scans. Re-open each file before editing; lines may have moved. |
| Hermes Agent (Nous Research, MIT) | Full shallow clone, read statically, nothing executed | Mechanisms confirmed in code |
| OpenClaw (OpenClaw Foundation, MIT) | Full shallow clone, read statically, nothing executed | Mostly code; a few items rest on its docs |
| Market research | Seven web research passes, notes in `docs/research/notes/market-and-competitors/`, report `docs/research/market-and-competitors.md` | Mixed. Many figures are vendor surveys or search summaries. Treat numbers as estimates. |
| Vision, name and gaps research | Ten further passes (fictional JARVIS, trademark, real-world attempts, UX, demand, go-to-market, technology limits, GitHub and GitLab, Wikipedia, AI platforms), notes in `docs/research/notes/vision-name-and-gaps/`, report `docs/research/vision-name-and-gaps.md` | Mixed. The trademark facts were read in the US registry. Four passes were still running when this section was written; see section 15. |

Licence: both outside projects are MIT. Ideas may be re-implemented freely. If any code, prompt text or pattern list is copied verbatim, keep the MIT notice in `docs/THIRD_PARTY_NOTICES.md`. Two Hermes approval files derive from OpenAI Codex (Apache-2.0) and would need that notice too. The plan below assumes re-implementation, not copying.

## 2. Ground rules, so nothing existing breaks

1. **Additive and flagged.** Every new behaviour sits behind a setting that defaults to off. With the flag off, the code path is the one that runs today.
2. **Measure first.** No speed change ships without a before and after number from the same test set.
3. **One change, one commit, one rollback.** Rollback is "turn the flag off"; if that is not enough, revert the single commit.
4. **Tests gate each step.** Every existing suite must pass (counts are kept in `docs/history/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state"), plus one new test per change that fails without it.
4a. **This file sets order and reasons only.** Progress on each item is recorded in the existing trackers (`history/IMPLEMENTATION_STATUS.md`, `SECURITY_AUDIT.md`, `history/CUSTOMER_AUDIT.md`, `PERFORMANCE_BASELINE.md`, `VOICE_BENCHMARK.md`, `LICENSING_AND_ATTRIBUTION.md`), per the owner's rule of 9 December: no new tracker. Section 16 maps every open item in those trackers to an item here.
4b. **Nothing is called verified without evidence.** Hardware features need a real device.
4c. **Other sessions commit to `main`.** Pull with rebase before every push, and re-read a file before editing it.
5. **Log-only before enforce.** New guards (injection scan, deny rules) first record what they would block. They enforce only after a week of clean logs.
6. **Data is backed up before any migration.** Memory database, `routines.json`, skills folder, settings.
7. **The feature freeze stands.** Phases 0 and 1 are measurement, bug fixes and security, which fit the consolidation plan of 9 December. New features start at Phase 2 and need the owner's go-ahead.
8. **Never run the packaged app on the dev PC**; test packaged builds on the test machine.

## 3. Where Jarvis already leads

These are selling points today and must not regress.

| Area | Jarvis | Hermes / OpenClaw |
|---|---|---|
| Approval timeout | Timeout, send failure or missing window all mean deny (`approval.py:58-91`) | Hermes allows by default in unattended contexts |
| No bypass mode | No yolo mode exists | Both have one |
| Honesty guard | Replaces a claimed action that has no tool call (`honesty.py`) | Top Hermes complaint: "it always thinks it did a good job" |
| Taint gate | After outside content is read, risky tools need approval (`taint.py`) | OpenClaw policy is by tool name only |
| Audit log | Hash-chained, tamper-evident (`security-log.js`) | Not found in either |
| Voice | Sentence-streamed speech, barge-in, small wake-word spotter | OpenClaw waits for the whole reply; neither is voice-first |
| Recall | SQLite FTS5 over chats, no model call | Hermes has the same idea; Jarvis already has it |
| Background tasks | Checkpoint, resume, budgets (`tasks/runner.py`) | Comparable |

## 4. Positioning

Evidence: AI apps keep 21% of annual subscribers against 31% for other apps (RevenueCat 2026); the commonest complaint is an action that produces nothing; 78% of small-business owners do not trust AI unsupervised (Bluevine, vendor survey); OpenClaw's top complaint is updates that break setups; ChatGPT Voice on desktop is metered, paid-only and has no Linux build; no established Bangla desktop voice assistant was found.

Position: **the assistant you can trust on your own PC.** Fast voice in Bangla and English, shows what it will do before doing it, never says "done" when it is not, keeps working after updates, and the data stays on the machine.

The plan is ordered to make each of those five claims true and provable.

## 4a. Product vision: the whole digital life

Owner's direction, 14 December 2026: Jarvis controls a person's whole digital life, not only the PC.

| Surface | Today | Needed |
|---|---|---|
| PC (screen, apps, files, shell) | Present | Speed and reliability (Phases 2, 3) |
| Mail and calendar | Present | Preview and undo on bulk actions (D2) |
| Web | Present (web agent, Chrome control) | Safe work on signed-in sites |
| Phone | Task feed; the PC side of phone voice was written on 14 December (commit `4faa0f5`, CA-19) and is not yet tried with a real phone; it lives in the page, so it needs the window open. No per-device pairing | Real-phone test, pairing (A1), phone as a device node (A7), Android app (`docs/ANDROID_PLAN.md`) |
| Messaging (WhatsApp, Telegram and others) | Absent | Connectors (A5). This is OpenClaw's main strength |
| Home | Home Assistant present | Home Assistant's MCP server (A6); "Hey Jarvis" is already a supported wake word there |
| Money and purchases | Absent | Last, if ever: 9% of consumers accept autonomous purchasing (Accenture 2026) |
| Works while the window is closed | No: app tools need the window | Background service (A3). This is the foundation for everything above |

What can be promised, from current benchmarks:

- **Short tasks** (about 30 steps): the best agents complete 83-90% (OSWorld-Verified, aggregator figures). Safe to promise with a check after each action.
- **Long tasks** (about 318 steps): the best complete 44-49% fully (OSWorld 2.0). Do not promise unattended long work. Use checkpoints, spoken progress and a human review step.
- **Prompt injection** succeeds about 0.1% per attempt and 5-6% after 100 adaptive attempts (Anthropic's own figure). So every new surface keeps the rule: sending, spending and deleting need approval enforced in code, and results are verified.

Three lessons from the fiction and from people who tried to build it:

1. In the confirmed canon, JARVIS never asks before a risky action. The approval rule comes from real products, not from the films.
2. Film designers call the film-style display "distracting and confusing" in real use, and one analyst calls the HUD a "placebo interface". The value is in the voice and the work done, not in the visuals.
3. An NVIDIA paper (July 2026) names the missing piece as an always-on spoken mediator for long-running agents; its prototype raised task completion by about 11.6 points. Jarvis already has voice plus background tasks; joining them is D10.

### 4b. What earlier attempts teach

| Attempt | What happened | Lesson for this product |
|---|---|---|
| Zuckerberg's home Jarvis (2016) | About 100-150 hours; never released. Hard parts: device integration, context and synonyms. He typed more than he spoke and wanted the phone as the main interface | Voice-first, never voice-only (D7). Phone matters (A7) |
| Humane AI Pin, Rabbit R1, Limitless, Rewind | Pin dead February 2025; Limitless bought by Meta and the Rewind app switched off | Over-promising kills; customers have seen products vanish in an acquisition. Local data and a perpetual licence answer that fear |
| Google Project Mariner, OpenAI Operator | Mariner shut 4 May 2026; Operator reportedly ended as a standalone product. Survivors act inside the user's own browser or a folder the user granted | Act in the user's own sessions, with explicit permission |
| Alexa+ | Rolled out to all US users February 2026 with complaints of 4-5 s latency | Speed is not optional (Phase 2) |
| Moltbook (social network for agents) | 1.5M agent keys and 35,000 emails exposed; bot-to-bot prompt injection | Do not connect the assistant to agent networks |
| ClawHub skill marketplace | 341 malicious skills of 2,857, later 1,184 with about 247,000 installs; scanners evaded through May 2026 | No open skill marketplace. Ship a curated pack (D9); any outside skill goes through review and the save dialog |
| OpenJarvis (Stanford, Apache 2.0, 21.8k stars) | A local-first agent framework with desktop installers. Its README shows speech only in a morning digest and no PC control | Not a voice-first desktop assistant, but the closest by name. Its own data: simple chat works locally, agent tasks still favour cloud, routing between them saves 60-80% of cost |
| Small voice-first "Jarvis" repos (2-3k stars) | Top issues are install, audio and "not speaking" failures | First-run success is the product (D8, R2) |
| Free bundled voice assistants (Cortana, Google Assistant, classic Alexa) | Cortana ended mid-2024; Google Assistant left Android phones 28 September 2026; Alexa reportedly lost about $10 billion in 2022 (anonymous-source estimate) | A free assistant did not pay for itself. Charge for the product, and let the customer carry model cost |
| Voice recordings and privacy | Apple paid $95 million over Siri recordings (2024); Google proposed $68 million over false activations (2026); Amazon $25 million over children's recordings (2023) | Audio stays on the machine unless the user sends it; no human review without opt-in; measure false wake-word activations (add to M1) and show when the microphone is live |
| Agents acting unasked | One OpenClaw agent created a dating profile for its owner without being asked | Unprompted actions are a separate opt-in (D11) |

Reach: Bengali has about 242 million native speakers and 43 million second-language speakers (Ethnologue 2025, as cited by Wikipedia).

Offline Bangla speech candidates with licences that allow a paid product (Hugging Face, read 14 December 2026): text-to-speech `ai4bharat/indic-parler-tts` (Apache-2.0) and IndicF5 (MIT); speech-to-text `ai4bharat/indic-conformer-600m` (MIT) and ARTPARK SraVaani (MIT). OmniVoice has no licence tag and needs a manual check. None has been tested here for speed or quality.

### 4c. Open-source parts: what may be reused and what may not

Read from GitHub on 14 December 2026. GitLab has nothing relevant. No open project leads on a voice loop plus PC control on Windows, and none ships a Bangla-capable local voice assistant.

| Use | Permissive, usable in a paid product | Traps |
|---|---|---|
| Wake word, VAD, turn detection | sherpa-onnx (Apache-2.0), Silero VAD (MIT), Pipecat Smart Turn (BSD-2) | openWakeWord's code is Apache-2.0 but its shipped models, including "hey jarvis", are CC BY-NC-SA (non-commercial). LiveKit's turn detector has its own model licence |
| Speech-to-text | faster-whisper, whisper.cpp, Moonshine streaming models (MIT) | Moonshine's older non-English models are non-commercial |
| Text-to-speech | Kokoro (Apache-2.0), kokoro-onnx, pocket-tts (MIT), KittenTTS (Apache-2.0) | The original Piper (MIT) is archived; its successor is GPL-3.0 and each voice has its own licence. Check Kokoro's espeak-ng fallback |
| PC control | pywinauto (BSD-3), Python-UIAutomation-for-Windows (Apache-2.0), Windows-MCP (MIT), computer-use-linux (MIT) | Cua is MIT with some AGPL and FSL parts |
| Connectors | MCP reference servers, google_workspace_mcp (MIT), thunderbird-mcp (MIT), Playwright MCP (Apache-2.0) | |
| Skills format | agentskills spec (Apache-2.0); Jarvis already uses this format | |
| Whole assistants | OpenJarvis (Apache-2.0), Leon (MIT) | AgenticSeek, openhuman and kalliope are GPL-3.0; Screenpipe is source-available commercial; Cherry Studio and others are AGPL-3.0 |

Design ideas worth re-implementing: API first and GUI second with batched actions (Microsoft UFO reports 51% fewer model calls); a judge step after browser tasks and secret redaction (browser-use); a visible countdown before a consented action (Windows-MCP).

Trend: full GUI-agent apps are being archived (UI-TARS Desktop on 9 November 2026) while small drivers that read the accessibility tree first are growing. Jarvis's accessibility-first screen control is on the right side of that.

**Action F11 (Phase 1):** audit the licence of every model and voice Jarvis ships: the wake-word model, the offline voices (sherpa-onnx VITS voices from Piper and mimic3 carry per-voice licences), and any bundled speech model. Replace anything non-commercial before the first sale. `docs/LICENSING_AND_ATTRIBUTION.md` is the place to record the result.

## 5. Phase 0: measure (no behaviour change)

| ID | What | Where | Output |
|---|---|---|---|
| M1 | Log each stage of a voice turn: endpoint wait, STT final, model first token, TTS first audio, playback start | `pipeline.py:1018` (`UserBotLatencyObserver` already logs the total) | A distribution (p50, p90) in `docs/PERFORMANCE_BASELINE.md`, which today says "not measured". **Logging done 2026-12-15** (`speed.py`, Status › AI brain › Voice speed); the numbers need ~30 real spoken turns by the owner |
| M2 | Count tool-schema tokens and log cache-read tokens per turn | `agent.py:3366` already prints cache reads | Real schema size (estimate from the scan: 20-25k tokens, not measured) **Done 2026-12-15:** the brain logs its prompt and tool-schema size at start; measured on the test profile: about 23.8k input tokens a turn, 85 % read from cache in the next session (`PERFORMANCE_BASELINE.md`). |
| M3 | Record a fixed test set: about 50 Bangla, English and mixed utterances, short commands and long sentences | New folder under `jarvis-voice/tests/` | Repeatable STT accuracy and turn-end numbers. No public benchmark exists for mixed Bangla-English speech. |
| M4 | Golden-file test of the system prompt and tool list | New test in `jarvis-voice/tests/` | Any accidental prompt change fails CI (Hermes does this in `tests/ci/test_prompt_surface.py`) **Done 2026-12-15:** `jarvis-voice/tests/test_prompt_surface.py` (fixture `tests/fixtures/prompt_surface_nt.txt`, re-approve with `UPDATE_PROMPT_SURFACE=1`) and `src/renderer/services/tools/surface.test.ts` (snapshot of every offered tool, re-approve with `vitest -u`). The offered page tools are about 40 KB of JSON. |

M1 settles one open conflict: code comments put Gemini TTS first audio at 0.6-0.75 s (`settings.toml:54-55`), while a Google forum thread reports 2.1-2.7 s and Google staff called about 2 s expected. Phase 2 depends on which is true here.

## 6. Phase 1: fix what the scans found (inside the freeze)

Small, each independently shippable.

| ID | Problem found | Fix | Risk and guard |
|---|---|---|---|
| F1 | `memory:set-busy` is never sent, so the digest and the embeddings indexer can run during a live voice turn (`service.js:1009`, `memory-handlers.js:62`) | Send busy on session start and idle on end | Done 14 Dec: the voice manager holds the memory jobs while a conversation is open and lets go on hang-up, leave or engine stop, or after 30 minutes (`voice-beta-manager.js` `_memoryBusy`, `tests/node/voice-beta-memory-busy.test.js`) |
| F2 | Phone "Remove" drops its argument (`phone:revoke`), so a device is not removed | Pass the id through; add a test | Already wired at 358ee9b: the page passes the device id and `main.js` checks it (`phoneId`) before `phonePush.revoke`; covered in `tests/node/phone-devices.test.js`. Not tried on a phone |
| F3 | Two deny lists have drifted: `safety.py` and `command-policy.js` | One shared rule file loaded by both, with a test that they match | `os-reminders.js` may use Task Scheduler. Check before adding `schtasks` rules, and make new rules "ask", not "deny", until logs are clean **Done 2026-12-15:** one rule file `jarvis-voice/jarvis_voice/command_rules.json` read by both; shared cases in `jarvis-voice/tests/command_rule_cases.json` run on both sides. The engine gained the app's firewall-off and whole-registry-hive rules (deny, as the app already did). Connector command lines now also go through the engine's own check (`engine-policy.js`, stricter verdict wins), since the engine reads commands better than the app's port. |
| F4 | No injection scan on memory writes; `MEMORY.md` loads under a "must follow" preamble (`official.js:218`) | Scan `remember`, `MEMORY.md` and skill writes for instruction-override phrases, exfiltration phrases and invisible Unicode; scan again at load | Log-only first. False positives on Bangla text: test with M3 transcripts. **Log-only done 2026-12-15** (`injection-scan.js`): note and skill writes, and memory loaded into each conversation; ZWJ/ZWNJ allowed for Bangla; no Bangla rules yet |
| F5 | Skills written by the brain use plain file tools and skip validation and the save dialog (`config.py:1371-1384`) | Route brain-written skills through `library.js` validation and the same confirm dialog | Behind a flag; old path stays until the new one is proven **Built 2026-12-15, flag off:** `JARVIS_SKILLS_VIA_APP=1` gives the brain a `save_skill` tool (the app's `skills-save`: library checks and the same Save dialog; no permissions from the brain), and file tools / shell commands may not write into the skills folder. Unit-tested only; not yet tried in the app with the flag on. |
| F6 | The engine token is handed to the renderer, so one script injection in the page controls the engine, including turning approval off | Give the page a restricted token; keep config and approval routes on a main-only token | Touches every renderer call to the engine. Do it route by route with tests. Largest item in this phase **Done 2026-12-15:** the page never held the real token (`engine-auth.js`); now main adds it only on the six routes the page uses (`PAGE_ROUTES`). From the page in the app: `/beta/config` and `/beta/status` 401, `/beta/cue` reached |
| F7 | MCP error text is only partly redacted (`connectors.js:330-337`) | Pass `err.message` through `log-redact.js` too | None expected. **Done 2026-12-15** (`connectorErrorText`, tested) |
| F8 | Silent trimming of memory (40k) and awareness (8k) (`voice-beta-manager.js:888-894`) | Keep the trim; log it and show a notice | No behaviour change. **Done 2026-12-15**: logged with sizes, the start result names it, the chat shows a notice |
| F9 | No protection against a retried turn running twice (`/beta/turn`, `start_task`, reminders, routines) | Optional client turn id; a small SQLite receipts table; a repeat with the same id returns the first result | Additive: a request without an id behaves as today. OpenClaw keeps most receipts in memory only; keep all of ours on disk **Done 2026-12-15:** `jarvis_voice/receipts.py` (SQLite in the agent's home, a week, 5000 rows) on `/work/task` and `/beta/turn` with an optional `turn_id`; the app sends the work task id as the turn id and resends once when the answer is lost. Tested across a restart in unit and route tests. Brain-side `start_task`, reminders and routines are not covered (their retries come from the brain, not a client). |
| F10 | Dead channels in preload (`memory:context`, `recall-pack`, `recall-finish`) | Decide per channel: wire or delete | Done 14 Dec: 131 channels with no caller removed (bf2a054, c82827e); `check-ipc` 249 / 249, unreachable 0 |

## 7. Phase 2: speed

Target: about 1 s from end of speech to first sound (industry budget), and 0.5 s for local commands (already the stated goal in `PERFORMANCE_BASELINE.md:29`). Today: 2.3-2.6 s median, from code comments.

Savings below are estimates from the scans and outside sources, not measured on Jarvis. Order is by expected saving; M1 may reorder it.

| ID | Change | Expected saving | Guard |
|---|---|---|---|
| S1 | **Local fast path** for about ten intents: open app or site, time and date, volume, mute, media keys, stop. Match the final transcript in Bangla and English (same style as `is_stop_request`, `agent_service.py:93-109`), act directly, then tell the brain what happened | 1.5-3 s on those turns | Flag `fastPath`. No match means the normal path. Confirmation is spoken only after the action is verified, so the honesty rule holds. **Done 15 Dec 2026 (2e21fbf):** the engine asks the page's `quick_command` for each short line (up to 8 words, 2 s); volume, mute, media keys, open app or site, time and date in Bangla and English are done by the app with no model call, and the reply is spoken from the result. A switch in Settings › Interface (on by default). Not yet measured on spoken turns |
| S2 | **Turn-end wait.** When the transcript ends in sentence punctuation (including the danda), finish after about 0.4 s instead of 1.2 s; cap the Smart Turn fallback at 1.5 s instead of 3.0 s (`settings.toml:41,45`) | 0.3-2.8 s on affected turns (5 of 14 short Bangla turns in the logged sample) | Settings only, per language. Risk is cutting users off mid-sentence: check on M3 before and after |
| S3 | **First sound.** Depends on M1. If TTS first audio is near 2 s: pre-synthesise and cache short acknowledgements per voice and language, keep the connection warm, and evaluate the Gemini Live voice or a streaming TTS for the first sentence | 0.4-2 s | Bangla quality must not drop: Gemini TTS ranked first for Indic languages in one study, and faster vendors have no Bangla evidence. A/B listen test before any switch |
| S4 | **Start earlier.** Spawn the brain process on push-to-talk key-down or wake, not after connect; keep VAD and Smart Turn models loaded across sessions (`pipeline.py:958`) | 0.5-1.5 s on the first turn | Process started and unused must be reaped after a timeout **Checked 15 Dec 2026, not built:** VAD and Smart Turn are already loaded at engine start and the agent SDK imported there (`server.py _warm`); the brain process is ready about 0.8 s after a session starts, so the gain for voice is small. |
| S5 | **Wake word carries the command.** Today wake only shows the window (`main.js:804`). Start a listening session on wake so "Jarvis, ..." is one utterance | One whole extra step removed | Flag. False wakes must not start a paid model call: require speech after the trigger **Built 15 Dec 2026 behind a switch, off by default** (Settings > Voice, shown when the wake word is on): the command said with the name is sent once the session starts; fewer than 2 words after the name makes no model call. Only the online listener reports the command. Not yet tried with a microphone. |
| S6 | **Offer only tools that can work.** Add an availability check per app tool (mail not connected means mail tools are not offered). `registry.ts:94-98` already supports `offered` | Smaller prompt, lower cost; speed gain unproven | Take the snapshot once per session so the tool list stays stable. Keep a tool for 60 s after its check last passed, so a flapping check does not remove it mid-session **Done 2026-12-15:** `electron/services/tool-availability.js`, decided in main when a conversation starts: no mail account → mail tools out; also no calendar file → calendar tools out; no Home Assistant → smart-home tools out. Test profile: 39 → 26 tools. |
| S7 | **Stable prompt prefix.** Move the minute-level timestamp, "talk number N" and awareness below the stable text or into the first user message (`config.py:1560-1588`) | Cost, not speed: caching cut cost 85% in Anthropic's test but did not change first-token time at this prompt size | M4 golden test protects the order **Built 2026-12-15:** the shared-time block (clock, talk number) moved below the floor rules and the compact rule; awareness, memory and history were already last. A test keeps the order. The cache gain is not measured yet (needs M2). |
| S8 | Push-to-talk release: use a real key-up event instead of the repeat-gap guess (`push-to-talk-gesture.js:49`) | About 0.1 s | Keep the gap method as fallback. **Linux done 15 Dec 2026:** the portal helper sends a real key-up (`Deactivated`) and the gesture ends at once; not tried on a Linux desktop. **Windows not done on purpose:** a real key-up there means watching the keyboard (GetAsyncKeyState or a hook), which antivirus treats as a keylogger; the repeat gap stays |
| S9 | Later, flagged: a faster model route for voice turns, and letting the model script several tool calls in one turn | Large on multi-step tasks | Scripted tool calls need real isolation; Hermes's version is a policy envelope, not a sandbox. Do not ship without one |

## 8. Phase 3: reliability and cheap lifetime support

Evidence: OpenClaw's most-upvoted complaint is breaking updates; non-technical users fail on terminals, keys and services that stop.

| ID | What | Notes |
|---|---|---|
| R1 | **Diagnostics bundle.** One button makes a zip: versions, settings shape, redacted logs, crash records, health checks. No chat text, prompts, keys or host names | Lets support work without seeing private data. `diagnostics.js` and `log-redact.js` are the starting point. **2026-12-15:** export now carries crash records and self-check codes; the account name is removed where it appears alone (a memory folder leaked it) **Done 2026-12-15:** Status › Diagnostics export holds versions, settings shape, redacted logs, crash records, the self-check and update state; one text file, not a zip. |
| R2 | **Self-check ("doctor").** Start with ten checks with fixed ids: key present and valid, microphone, engine starts, database opens, disk space, skills folder valid, connectors reachable, phone server certificate, clock, last crash. Auto-fix only safe mechanical things | Shown in the app, no terminal. **Done 2026-12-15:** Status › Self-check, ten fixed ids, both languages (`services/doctor.js`); no auto-fix yet; a phone certificate that is unreadable or ending is remade |
| R3 | **Safe updates.** Back up data before migrating; start the new version on trial; commit only when the engine reports ready; otherwise roll back automatically | The current update mechanism was not scanned. Read it first. **Data half done 15 Dec 2026:** there is no updater (`publish: null`, auto-update shelved, CA-06), so a new version arrives by installer. `update-guard.js` now copies the settings files, memory, engine data and awareness to `<userData>/backups/before-<version>-<time>/` before any service opens them, runs the new version on trial, and ends the trial after two minutes with no crash in that run (newest 2 copies kept; status in the diagnostics export). Tried on the test profile. **Not done:** downloading updates, and putting the old program back, which need the updater and signing (CA-02, CA-06); restoring a copy is by hand for now |
| R4 | **Crash records and loop breaker.** Record unclean exits; after three crashes in five minutes keep the window up and stop side services so the user can see what happened | Extends `supervisor.js`, which already restarts with backoff. **Done 2026-12-15:** records (`services/crash-records.js`) and safe mode: after 3 crashes in 5 minutes the window opens with a notice, optional services stay off, "Start normally" restarts |
| R5 | **Reminders that always fire.** Voice reminders fire only while the engine runs (`schedules.py:12-20`) and expire after seven days. Store durable reminders in the app scheduler, which already survives restart and catches missed runs (`routines.js`) | Keep the old path until the new one is proven. Speak routine results, not only notify **Built 2026-12-15:** one-shot and repeating reminders already fired with the engine off (`reminder-watch.js`). New: the watch keeps a copy of every repeating reminder and carries it on as a notification after the harness ends it at 7 days, until the user removes it in Settings › Reminders (`reminders:kept`, `reminders:forget`). One deleted before its 7 days is dropped. Tested with a fake clock; not yet seen over a real week. Not spoken: shown as a notification. |
| R6 | **Cost meter and cap.** Record real token use per call (`llm-direct.js` returns none today, so the $1 digest cap is a guess). Show spend; allow a monthly limit | Needed before any vendor-paid plan. **Done for the memory digest 15 Dec 2026:** `llm-direct.js` reads token counts from Gemini, Claude and OpenRouter (OpenRouter sends its own cost); prices in `memory/config.js` (Claude Haiku list price; Gemini an upper estimate on purpose). The Memory page shows this month's spend and a monthly limit (Off to $5). The voice brain's own spend is already logged per turn (M2); a limit for it is not built |
| R7 | Keep provider cooldowns across restarts (`brain_ladder.py:34-35`) | Small. **Done 2026-12-15 for Gemini day limits** (`gemini_relay.py`, until midnight Pacific); `brain_ladder` cooldowns still in memory. **Closed 15 Dec 2026 without code:** those cooldowns are 30 s to 5 min, about as long as an app restart, so keeping them on disk would change almost nothing; the long one (the Gemini day limit) is kept |
| R8 | Conversation summarising for non-Claude brains, which today resend the last 40 turns whole | Lower priority **Built 2026-12-15, without a model call:** for brains other than Claude, the earlier-talk block keeps the latest 12 lines whole and cuts older ones to 160 characters (`history_prompt`). Claude resumes its own notebook and gets every line. |
| R9 | **Assistant name as one setting.** Factory value "Jarvis"; the customer can change it. One source feeds the prompt, the wake word, the UI text, both languages, the phone page and the installer strings | Needed for the owner's naming decision, and it makes a forced rename a one-line change. Wake word: the spotter must accept a custom word, or fall back to push-to-talk when the chosen name has no model. Grep for hard-coded "Jarvis" first; expect many places **Phase 1 built (2026-12-15):** the setting (Settings › Interface › Assistant name, stored in `assistant-name.json`), every interface string in both languages through `withName`, the window title, and the built-in characters' spoken name. Checked on the test profile: renamed to Nova, no "Jarvis" left on the home screen, title "Nova"; reset back. **Phase 2 built (2026-12-15):** the engine gets the name (`character.app_name`) and its prompt templates use it (`app_named`, folder names kept); main's notices, dialogs, tray and phone pushes (`named()`); the phone page shows the name the PC sends in its presence and remembers it; the wake listener hears the chosen name (it already took a custom name) as well as "Jarvis"; the tool descriptions; the installer names come from `productName` (one line, plus the Linux maintainer). A guard test (`tests/node/assistant-name-coverage.test.js`) fails when a string table, a component, a main notice or the phone page bypasses the name. **Left:** the brain's answer under a new name was not seen on the test profile (the Gemini key was at its limit; the prompt is covered by `test_app_name.py`); tool result texts ("Jarvis is locked") stay as written, since they also carry the user's own data; the "Hey Jarvis" model still wakes it after a rename |

## 9. Phase 4: daily value

Evidence: owners report saving about 5 hours a week on admin; the jobs with demand are email, calendar, meeting notes, follow-ups and research; meeting notes is the only job with retention evidence; users accept AI that acts with them watching (74-85%) far more than full autonomy (9%).

| ID | What | Guard |
|---|---|---|
| D1 | **Morning brief** as a first-class routine: mail, calendar, tasks, follow-ups; spoken, and sent to the phone | Uses existing routines and mail tools **Built 15 Dec 2026:** a routine can read the user's calendar (next 24 h), inbox (last 24 h), reminders and waiting replies, ticked on the Routines page only (a routine the brain makes cannot), handed to the brain as data, never instructions; a "Fill in a morning brief" button; delivery to desktop, chat and, if chosen, the phone. Not spoken aloud yet. The older no-AI daily brief stays. |
| D2 | **Inbox help** with a preview of every bulk action and an undo | A real incident: an agent bulk-trashed a user's inbox after its "confirm first" instruction was lost in summarising. Bulk mail actions must be enforced in code, never by prompt |
| D3 | **Meeting notes** polish and follow-up extraction | Existing feature; tighten rather than add **Built (2026-12-15):** the summary now lists action items as "[owner] task (due: date)", with a date only when the meeting said one (worked out from the meeting's local date and weekday). Main reads them into a structured list (task, owner, due; a bad date is dropped) and the end card shows each with a one-click "Remind me" that adds it to the user's follow-ups through the existing follow-up path (the follow_up tool's channel; nothing leaves the PC; a past date is saved with no date and said so; Memory off is said plainly). Fixes: a double Stop or double finish no longer asks the brain twice or saves two notes; a transcript of a few words gets no summary instead of an invented one; the summary call has its own time limit (5 min) on top of the engine's; an empty answer, a timeout or a missing key now read as their own plain sentence instead of "could not start"; a line in the transcript can no longer close the transcript's frame early; a very long transcript is cut at a line. Same model path and settings as before (the user's own brain); tests mock every model call. Not yet tried in a real meeting. **Built (2026-12-15, later):** a follow-up with a time ("Remind me" here, or the brain's `follow_up`) now also raises a desktop notification when it falls due, through the reminder watch and the notification centre (`reminder-watch.js`, memory `dueTimedFollowUps`): urgent like a reminder (quiet hours do not hold it), to the phone only when phone alerts are on, as for reminders. Once per follow-up: one the brain already raised is skipped, and a shown one is marked raised in memory. It waits through a live voice conversation and behind Face Lock or sign-in; one missed while the PC slept is shown once as "Missed follow-up" with its time. Tested with a real memory store and a fake notifier; not yet seen in the running app. **Built (2026-12-15, last pass):** looked at every way a follow-up reaches the brain: the memory card that lists due follow-ups (`contextBlock`, `dueIntentions`) is built by nothing in main or the page, `recall` does not search follow-ups, and the engine's memory relay has only remember / recall / forget. So the one place the brain is handed a due follow-up today is its own `follow_up` tool: when it saves a follow-up that is already open, timed and due, the answer now says "it is due now" and memory marks it raised, so the desktop notification is skipped for it. Nothing else is marked: not one that is not due yet, not an event follow-up, not the meeting card's "Remind me" (the user's click). If the card is ever sent to the brain, the code that sends it must mark what it sent (`dueIntentions({surface:true})` does). The follow-ups.js comment that said the brain sees event follow-ups in its card is corrected. Node tests with a real memory store; not tried in the running app. |
| D4 | **Learns from use.** After a multi-step task, a cheap model reviews the session in the background and proposes a skill or memory note as a draft the user approves. Keep the previous version on every skill change, with undo. Cancel the review the moment the user speaks. Default answer is "nothing to save" | Reuses the digest queue and its cost cap. Hermes's "be active" prompt causes skill hoarding and its review runs on the main model by default; copy neither. **Half built (2026-12-15):** every skill save keeps the previous version in `Documents\Jarvis Data\skills\history\<skill>\` (outside the folder the brain reads; newest 10 kept), and the Skills editor has "Undo last change", confirmed in Jarvis's own window like a save; what an undo replaces is kept too. Only saves through the app keep a version: a skill the brain writes straight to disk does not (that path goes through the app with F5's flag on). The background review that drafts a skill or memory note: **Built (2026-12-15), default off:** the look back after a task (`electron/services/memory/review.js`). A finished run the user asked for with 3 or more tool calls queues one review job in the digest's queue (`service.noteRun`, from main's run record); it waits the digest's 15 quiet minutes, shares its daily call cap and monthly limit, and its tokens go into the same cost record. It uses the digest's cheap model through `llm-direct.js`, never the main model. The prompt defaults to `{"kind":"none"}`, fences the conversation as data, and asks for one strict JSON object (memory or skill); anything else, a quote not in the user's own words, or a draft the injection scan flags (dropped and logged) gives nothing. The model call is aborted the moment the user talks or types (`setBusy`, a conversation start, the first keystroke, a Classic task, new turns) and retried once after quiet. Drafts wait on the Memory page: a memory note is saved only on Approve; a skill opens in the Skills editor and is stored only by its normal Save with the native confirmation. The switch is "Suggest notes and skills after a long task" on the Memory page (en + bn). Tested with a fake model only; not yet tried in the running app with a real key. **Built (2026-12-15, later):** a memory draft has an Edit button on the Memory page; Approve then saves the edited text (`memory:review-approve` with `text`), an emptied edit is refused, Cancel goes back to the draft, and the outside-content warning stays shown while editing. UI tests only. **Built (2026-12-15, last pass):** the review is tied to the right chat when several are open. The engine's run record carries no conversation id, but the page now names the open chat when it opens a voice conversation (a chat switch hangs up first); main keeps it (never sent to the engine, not in telemetry) and adds it to that conversation's New-lane runs until hang-up. `noteRun` binds a run with a chat to that chat's memory conversation (`voice:<chat id>`, as the chat feed saves it), or waits for that chat's own turns within the 10 minutes (another chat saved first does not take it). Without a chat (Classic work desk runs, a run after hang-up) it falls back to the old guess. Node and UI tests; not tried in the running app. **App check (2026-12-15, test profile):** the Memory page shows "Suggest notes and skills after a long task" switched off by default. |
| D5 | Skill `requires` for programs and keys, so a skill that cannot work is not offered (`library.js:210-239` checks only app version and OS) | Additive field. **Done 15 Dec 2026:** `requires.programs` (looked up on PATH, remembered a minute) and `requires.keys` (set in the environment); a missing one makes the skill not usable with a plain reason, so the brain is not offered it; kept when saved from Skills |
| D6 | **"What did we talk about" tool** that returns past chats grouped by conversation, on the existing FTS5 index | No model call. **Done 15 Dec 2026:** `past_conversations` page tool (today, yesterday, this week, this month, any; optional topic) over a new `memory:conversations` channel; the brain called it in the app on the test profile. |
| D7 | **Typing as good as voice.** 20% of knowledge workers tried voice and stopped (noise, privacy, accuracy) | Every voice feature must work typed **Built/checked (2026-12-15):** a typed line goes into the same engine conversation as a spoken one (`sendText`), so most of it is one path. Checked, result: quick commands (volume, media, time, date, sites, apps): same matcher and `quick:run`, same. Stop, cancel, থামো, বাদ দাও: the engine checks every line, typed too, plus Stop and Escape, same ("never mind" is not a stop phrase either way). Reminders, routines, skills, remember / forget, quiet mode, steering a background task: brain tools, same, and pages or buttons too. Approvals: Approve / Deny on screen only (no spoken yes / no yet, A2), same. Awareness and background-task news (D10): reach a typed conversation too. Character switch: no voice command exists; Character page. Wake word, clap, push-to-talk, S5 command: voice ways in; typed, the chat box. Screen commands ("open memory"): typed is done at once, spoken goes through the brain's `show_screen`; both work. **Fixed:** typed "stop translating" went to the brain, which does not listen while the interpreter is on; now it switches the interpreter off at once, same words as the engine. **Fixed:** the chosen name in front of a quick command ("Nova, volume up", also "জার্ভিস, মিউট করো") sent the line to the brain; now it is dropped (spoken lines in a conversation use the same matcher, so they gain too). Tests: `typedParity.test.ts`; not tried in the running app. **Gaps left (owner call):** no global key to bring Jarvis up for typing from another app (the wake word and push-to-talk work from anywhere); the phone page talks to Jarvis by call only, a typed message needs a reply path back to the phone (A7). Small difference: while Jarvis works on the screen a spoken short line steers that work, a typed one is still done as a quick command. **Built/checked (2026-12-15, later):** that difference is gone. While Jarvis works on the screen (a turn is running and its latest step was a screen tool: the engine's own `on_screen` test), a typed line is no longer done here as a quick or screen command; it goes to the engine, which stops the hands and gives it to the brain at once, the same way as a spoken line (the brain can still open a screen with `show_screen`). With no screen work, or during other work such as a web search, quick commands run here as before, and typed "stop translating" still ends the interpreter at once. Tests: `typedParity.test.ts`, `ChatPanel.test.tsx`; not tried in the running app. **App check (2026-12-15, test profile):** typing "no, I meant open memory" in the chat opened Memory with no model call. |
| D8 | **Setup without a terminal:** key wizard, test buttons, starter routines | Feeds R2. A failure-free first week is associated with about 3x retention (vendor analytics) |
| D9 | **A curated skill pack shipped with the app** for the common jobs (brief, inbox, meeting notes, file search, research) | SkillsBench: curated skills raise pass rate by 16.2 points; skills the agent writes itself give no average benefit and make 16 of 84 tasks worse. So D4 stays draft-and-approve only, never auto-save **Built 15 Dec 2026:** five starter skills (morning-brief, inbox-help, meeting-notes, find-file, research), each with only the permissions it needs, offered on the Skills page. Nothing installs by itself: Add opens one in the editor and the normal Save (with its permission dialog) keeps it. Each was saved through the real skills library in a test folder and came out usable. |
| D10 | **Spoken progress on long tasks:** Jarvis reports and takes steering by voice while a background task runs | Joins existing voice and `tasks/runner.py`. Speak at natural breaks, not mid-sentence **Built 15 Dec 2026:** when a background task finishes, fails, stops or needs an answer during a voice conversation, Jarvis says so in one short line at the next moment the brain is free (the Awareness cue: no tool in that turn; busy = retry every 4 s, given up after 10 min). The result is passed as information, never instructions. Steering was already there (steer_task). Not yet heard in a real conversation. |
| D11 | **Proactive nudges that respect the user:** speak up at task breaks, with levels the user sets, quiet hours, and unprompted actions as a separate opt-in | Proactive agents raise efficiency but disrupt work (CHI 2025, 18 people). Alexa and Gemini both make autonomous action a separate opt-in **Checked 15 Dec 2026, already there:** quiet hours and timed quiet (notify-center), kinds of suggestion turned down three times silenced for 14 days (nudge-learning), Awareness off by default; Jarvis takes no action on its own without the user. |
| D12 | **Memory the user controls:** say when something is remembered; view, edit and forget | What users ask for in interviews (18 people). Much of this exists; check the gaps. **Gaps closed 15 Dec 2026:** view, edit, forget, pause, export and import were already on the Memory page, and a `remember` by the brain shows "Saved: ..." in the chat; the one silent path, the background digest, now raises a quiet notice ("Jarvis remembered something new", cooldown and quiet hours apply, never to the phone) |
| D13 | **Predictable commands.** Users ask for "more features but less LLM" (Hacker News). Common commands run the same way every time through the fast path (S1) | Same flag as S1. **Done with S1 (2e21fbf):** typed and spoken lines use the same matcher |
| D14 | **Accessibility as a buyer group:** people who cannot use a mouse or keyboard comfortably | About 0.5 million UK workers have work-related musculoskeletal disorders (HSE). Error correction by voice is the deciding feature **Built/checked (2026-12-15):** checked in tests (not yet with a real screen reader or switch device) home/chat, Settings (every section but Phone), Memory, Skills, Routines, Character and Status: every control already had a name a screen reader can say, focus rings were there (global `:focus-visible`), each page is a named dialog that takes the focus, gives it back and closes on Escape, and the chat is a polite live log. Fixed: Tab could leave a page for the app behind it (Shift+Tab after a press on an empty part of the page, a closed History list, a radio group or a skipped control at the end), now one shared rule for Settings and every page; an in-place "Are you sure?" (Delete on Routines, Character, Memory and the other pages) lost the focus to nowhere, now the focus goes to Yes, and Cancel or Escape give it back to the button without closing the page; the Routines delete question now has a name. Voice correction: both voice prompts now say a correction right after a turn ("no, I meant…", "not that…") replaces the request, and "undo that" is done only through a tool with the usual approvals, or said plainly to be impossible; a corrected screen or quick command ("no, I meant open skills", "না, আওয়াজ কমাও") runs the same way every time with no AI. Not yet heard in a real conversation. **Built/checked (2026-12-15, later):** the rest checked the same way, in tests only (still no real screen reader or switch device): Notes, To-dos, Your world, a past chat, Thoughts, the Visual Hub, Settings → Phone signed in with a link, Mail & calendar with an account connected, Smart home connected, first setup, sign-in, lock screen, launcher, tour, What's new, Feedback, logs, the info panel and browser windows, the floating window, meeting notes and the home menus. Every control already had a name and each page was a named dialog. Fixed: when the control holding the focus went away (Delete closing an editor, a step or card changing), the focus fell out of the page, where Escape and Tab no longer reached it; now it goes to the page itself (one shared rule for every page, Settings and the small windows; tested with Delete on Notes). First setup: Tab could leave it for the app behind, now it stays inside; run again from Settings, Escape closes it and the focus goes back (the first run is still left only with Skip). Meeting notes: Take notes, Start and Stop replace the card under the keyboard and the focus was lost, now it moves to the new card (an offer that comes by itself does not take it); Escape closes the offer, the start panel and the finished card (not a card whose button would throw the notes away); the recording clock is no longer read out every second (not heard with a screen reader). Visual Hub: Escape closes it and the focus goes back to what opened it. Desktop and Awareness menus and the "Used N memories" list: Escape (or ×) from inside hands the focus back to their button. Phone: "Copied" is now said to a screen reader. Tests: `accessibility.test.tsx`, `awarenessMenu.test.tsx`. Not audited here beyond their own tests: Explore, Billing, the Face Lock enrol window, the clipboard offer and the approval banner. **Built/checked (2026-12-15, last pass):** the remaining surfaces, in tests only (still no real screen reader or switch device, and not run in the app): Explore, Billing, the Face Lock set-up window (its first step; the camera steps were not drawn), the clipboard offer, the approval cards, the living wallpaper and the gesture HUD. Every control already had a name; Explore, Billing and Face Lock set-up were already named dialogs that take the focus, close on Escape and keep Tab inside; the wallpaper and the gesture HUD have nothing to press or reach by Tab (the gesture ring is hidden from screen readers, the wallpaper orb is a named picture). Fixed: the approval cards are alert dialogs that take the focus (read out at once); now Escape answers Deny (the same as the time running out), and when a card is answered the focus goes to the next card or back to what had it before, instead of to nothing; over a page or setting, Tab goes from the page's last control to the question and from the question back into the page (before, Tab out of the question reached the app behind, and once Tab left it the page never came back to it); during the tour and Explore, Escape on the question denies it instead of closing the tour. A small window opened from inside Settings (Billing) lost Tab to Settings behind it; now Tab stays in the small window (one shared rule). Explore: Back turning off on the first stop and Pause going away on the last no longer drop the focus out of the tour. Billing: "Copied" is now said to a screen reader (it was inside a named button, where it is not read). Clipboard offer: Summarise and the other actions replaced the buttons under the keyboard and the focus fell out of the card; now it stays in the card and moves to the answer, so it is read out and Escape still closes it (an offer that comes by itself still never takes the focus). Approval countdown: the seconds left are now words a screen reader reads. Visual Hub: Escape from a section in the Explain list now hands the focus back to the Explain button. Tests: `accessibility.test.tsx` (each fix fails without it). Not done: the clipboard offer is not in a page's Tab ring (with a page open it is reached by mouse or after closing the page); not checked with a real screen reader, a switch device or in the running app. **App check (2026-12-15, test profile):** Routines, Status, Notes, World, Character and Memory each opened from the top bar as a named dialog with the focus inside; Escape closed each and the focus went back to the top-bar button. |
| D15 | **Persona without flattery.** Keep the character; never agree just to please | Heavy use correlates with emotional dependence (OpenAI/MIT trial, about 1,000 people); agreeable answers win short-term ratings and lose trust. No evidence was found that humour or a name improves retention **Built 15 Dec 2026:** one rule in both voice prompts (full and lean): stay in character, never agree just to please; say kindly when they are wrong, with the reason; praise only what earns it. Not yet measured in real talk. |

## 10. Phase 5: architecture (after the freeze, owner decision)

With the whole-digital-life vision (section 4a) this phase is core, not optional. A3 is the foundation: without it Jarvis only works while its window is open.

| ID | What | Why | Size |
|---|---|---|---|
| A5 | **Messaging connectors** (start with one: Telegram or WhatsApp), incoming text treated as untrusted | Reach outside the PC | Medium each |
| A6 | **Home through Home Assistant's MCP server**, read-only by default, device control as a separate approval level | Home Assistant has 763,544 opted-in installations and estimates that is under a quarter of its users | Small |
| A7 | **Phone as a device node:** declares what it can do (microphone, camera, location, notifications); each command must be declared by the phone, approved for that phone, and allowed by policy | Phone apps cannot stay awake: iOS throttles silent pushes; Android caps some background services at 6 hours a day. The PC service is the hub; the phone is a peripheral | Large |
| A1 | **Phone pairing.** One-time 8-character code valid 10 minutes with an attempt counter; confirm on the PC; a token per device stored hashed; revoke ends the live session | Today the account password alone connects a phone; there is no per-device token, lockout or PC confirmation | Medium |
| A2 | **Approvals on any attached device**, each bound to its ask id; optional exact-phrase spoken approval | Hands-free use. Never a model decision | Medium |
| A3 | **Engine as a per-user background service**, with app tools moved out of the page into the main process or engine, and one authenticated socket protocol | Today no app tool runs without a window, and approvals auto-decline without one. Phone voice (CA-19) now has a PC side inside the page; the service would let it work with the window closed, which the Android plan's call service assumes | Large. Do after A1 |
| A4 | User-editable deny list checked before any approval prompt; tool allowlist per persona; a `model` key for background agents | Control and cost | Small each **Deny list built 15 Dec 2026:** Settings > Safety, at most 50 phrases; both the app and the engine refuse a command that contains one. **Rest built the same day:** an own character can be limited to chosen kinds of tools (Character editor, "What it may do"; off = no limit, nothing ticked = it only talks), enforced in the engine next to the skill limits; a background agent file can name `model:` to try one of the user's configured brains first (never a new provider or key). |

Do not copy from OpenClaw: silent auto-approval of local connections, in-memory-only receipts, and the hundreds of configuration keys. Each compatibility switch becomes permanent support cost.

## 11. Phase 6: selling it

| Point | Recommendation | Evidence |
|---|---|---|
| Model cost | Customer's own key by default | Lifetime deals survive only where the seller carries no per-use cost. Named failures: Straico, ChatPlayground (secondary sources) |
| Licence | Perpetual licence with 12 months of updates and support; renewal at a discount; a separate, dearer "all future updates" tier | The norm among indie desktop apps (BoltAI $99 / $399, Msty $349, Superwhisper $250) |
| Hosted voice, if offered | Monthly credits with a hard cap | Estimated $2.70-4.75 per user per month at 10 minutes a day, $16-28 for heavy users (own arithmetic, not a sourced figure) |
| Trial | 7-day trial | Correlates with higher retention in RevenueCat's data |
| Region | 30-50% lower price for South Asia; local payment for Bangladesh | Stripe does not support Bangladesh; Paddle and Polar appear to. Unconfirmed for an individual seller |
| The word "lifetime" | Define it in writing: which updates, which support, for how long | No legal definition found; the risk is contractual and reputational |
| Market reality | Desktop Bangla is a niche: 9.1% of Bangladeshi households own a computer; about 500k active freelancers | English and Linux users are the larger desktop market; Android matters for reach |

### 11a. Gates before the first sale

Each of these can stop sales on its own. None needs code in the engine.

| Gate | Finding | Action |
|---|---|---|
| **Name** | Marvel holds US Reg. No. 4737881 for JARVIS, live, renewed 2025, incontestable since 2021, covering "software for use as a voice controlled personal digital assistant" (read in the USPTO registry). Jasper AI was named Jarvis and renamed in January 2022 after a cease-and-desist, with 350,000+ users. BlackBerry had to narrow its JARVIS mark to cybersecurity. Google's "Project Jarvis" shipped as Mariner. App stores and payment processors can suspend on a complaint without a court | **Owner's decision, 14 December 2026:** "Jarvis" stays as the factory name and the customer can rename the assistant. Build the rename now (R9 below) so the name is one setting, not text spread through the app. Residual risk the owner has been told about: a paid voice assistant that ships named "Jarvis" is still use of the mark on the goods Marvel registered, and the rename option does not remove that. The lower-risk variant is a different product brand and factory name, with "Jarvis" as something the customer may type in. Keep Iron Man imagery out of marketing either way, and get a trademark lawyer's view before the first sale. Registries outside the US were not searched |
| **Windows signing** | Microsoft's low-cost signing service accepts individual developers only in the US and Canada. EV certificates no longer clear SmartScreen warnings at once | Buy an OV certificate and build reputation, or use the Microsoft Store (the Store route is unverified) |
| **Antivirus** | Apps that control mouse and keyboard and record audio get flagged; Defender flagged OpenAI's own computer-use helper. Clearing a false positive can take over a week | Submit each release to vendors before launch; document the fix for users; expect support tickets |
| **Gmail access** | Gmail read and modify scopes are restricted. If mail data touches a server, a yearly security assessment applies (about $540-1,800, about 6 weeks). A local-first design may avoid it; sending mail text to a third-party model is a grey case | Confirm with Google before selling the mail feature |
| **Outlook access** | Publisher verification is free but needs a verified partner account and an owned domain | Start the verification early |
| **Payments** | Two research passes disagree on which merchant of record pays out to Bangladesh (Paddle and Polar in one; Lemon Squeezy in the other, and Lemon Squeezy closes 31 March 2027) | Verify directly with each provider |
| **Licence keys** | Keygen offers offline licences, free up to 100 active users | Pick one; offline activation matters for a local-first product |
| **Linux packaging** | Developers who wrote about it chose one format to limit upkeep | Ship one format first |

Local pricing evidence for Bangladesh: ChatGPT Plus costs Tk 2,400-2,500 officially and about Tk 400 through resellers paid by bKash or Nagad, one of whom serves 30-50 customers a day (The Business Standard, June 2026). People there pay for AI at about Tk 400 a month, through mobile wallets. Wispr Flow cut its India price from $12 to Rs 300 and reports its best conversion anywhere (company figure).

Honest marketing is part of the product: Humane's returns outran its sales, and Devin completed 3 of 20 tasks in independent testing. Demos must show what a customer will actually get.

### 11b. What not to do

From the second research report; each line has a documented failure behind it.

- Do not advertise "controls your whole digital life", days of unattended work, or an assistant that improves itself. Build toward the vision in section 4a and claim each surface only once it is proven on a fixed test set.
- Do not publish a demo that an ordinary PC cannot reproduce.
- Do not record other people, or keep audio after a false wake.
- Do not interrupt the user uninvited; proactivity follows D11.
- Do not make the product depend on a server whose loss would stop it working.
- Do not install skills from open registries by default.
- Do not quote vendor benchmark scores as the product's own.
- Do not copy GPL or AGPL code into the app.
- Do not ship a pre-trained "hey jarvis" model, Iron Man imagery or a film-like voice.
- Do not sell a lifetime deal that carries open-ended model or support cost.

## 12. Order of work

1. Phase 0 (M1-M4). A few days. Changes nothing for users.
2. Phase 1 (F1-F10). F6 is the large one; the rest are small.
3. Phase 2, S1 and S2 first: the largest speed gains for the least code.
4. Phase 3, R1-R4, before selling to anyone.
5. Phase 4, D1 and D4.
6. Phase 5, A1 then A3, then the other surfaces one at a time. Android follows `docs/ANDROID_PLAN.md` after A1.
7. Section 11a gates and gates G1-G4 (section 16) run in parallel with all of the above. Licensing (CA-01) is the first blocker to any sale and needs the owner and a lawyer; no engineering removes it.

What only the owner can do, in the order it unblocks work:

1. Record the Bangla, English and Banglish test sentences (M3). Phase 2 cannot be judged without them.
2. Hand tests at the PC: microphone, camera, Face Lock, gestures (G3).
3. A real phone for G2, and a second PC for G1.
4. Licensing and lawyer: vendor-derived code, bundled models and voices, the name (CA-01, F11, 11a).
5. Code-signing certificate (CA-02) and the payment provider application.
6. Rotate the Gemini key in the smoke profile.
7. The decisions in section 13.

## 13. Decisions needed from the owner

0. **The product name.** Decided 14 December 2026: factory name "Jarvis", customer can rename. Still open: a trademark lawyer's view before the first sale, and whether the product brand on the website and installer should differ from the assistant's factory name (section 11a).
1. Approval default for customers. It is off by default today by the decision of 3 November. For a product sold on trust, should irreversible actions ask by default?
2. After M1: keep Gemini TTS for Bangla quality, or trade some quality for speed.
3. Whether Phase 5 A3 (background service) goes ahead before Android.
3a. Android: start with the wrapped page (A0) or native (A1); app id and name; store or sideload.
3b. Lift or keep the shelf on auto-update, payment, the support contact and a hosted option (standing constraint 5, Open Questions 1-3, CA-04, CA-06). Selling needs at least updates and payment.
3c. Local price: the reseller market points to about Tk 150-450 a month by mobile wallet.
4. Pricing shape in Phase 6, including the wording of "lifetime support": the market norm is lifetime use with time-boxed, renewable support.
5. The product name. Stanford's OpenJarvis (21.7k stars) sits in the same position under almost the same name.
6. How "local-first" is described for Bangla. Bangla speech depends on cloud services today. Whether the offline engine (sherpa-onnx VITS) can speak Bangla acceptably has not been tested; Piper lists a Bangla voice, Kokoro has none.

## 14. What is not known

- No end-to-end voice latency distribution has been measured on Jarvis.
- The tool-schema size is an estimate.
- No accuracy data exists anywhere for mixed Bangla-English speech.
- No evidence was found that customers want voice PC control specifically; the gaps in section 4 are on the supply side.
- The update mechanism and packaging were not scanned.
- OpenJarvis was read only through its README; its docs site was not.
- Most market figures are vendor surveys or search summaries.
- Whether Marvel holds the JARVIS mark outside the US.
- Whether Microsoft's Copilot Actions was withdrawn (one third-party article says so).
- No independent reliability test of any big vendor's voice PC control on Windows was found.
- No study of Bangla or mixed Bangla-English voice users exists.
- No evidence that daily briefings, humour or a persona raise retention.
- No verified revenue story for an independent desktop AI app; no data on piracy in South Asia.
- Offline Bangla speech on an ordinary PC is untested here. One small Bangla voice (tiny-swara) claims 45.9x real time on two CPU threads; one paper puts Wav2Vec-BERT at 14.4% word error against 29-33% for fine-tuned Whisper.

## 15. Research status

All seventeen research passes are folded in as of 14 December 2026. Full notes: `docs/research/notes/market-and-competitors/` (7 files) and `docs/research/notes/vision-name-and-gaps/` (10 files). Reports: `docs/research/`.

Not reachable by the tools used: Reddit, the Marvel fan wiki, YouTube view counts and comments, trademark registries outside the US, and most vendor pricing pages (prices came from secondary sites). The dark web was not searched and holds nothing this plan needs.

## 16. Every open item in the existing trackers, mapped

Read from the trackers on 14 December 2026 at commit `4faa0f5`. "Here" is the item in this plan that covers it; "own" means it stays where it is and this plan only orders it.

| Tracker item | What is open | Here | Needs |
|---|---|---|---|
| CA-01, Milestone A, `DECISIONS.md` 0004/0005 | The product cannot legally be sold: no licence chosen, ported vendor material, bundled `claude.exe`, research-only voice data, GPL speech data, the name | 11a, F11, R9 | **Owner and a lawyer. This is the first blocker to any sale** |
| CA-02, signing | No certificate; Windows warns on install | 11a | Owner buys a certificate |
| CA-03, CA-15, Open Question 5, T-004 | No clean-machine install; installer older than the code; uninstall untested | G1 below | A second PC |
| CA-04 | A buyer must paste an AI key before the first answer | D8 | Owner: hosted option or guided key step |
| CA-05 | First answer 7.0 s warm, slower cold | S4, M1 | Measurement on other PCs |
| CA-06 | No updates reach the customer (auto-update shelved) | R3 | Owner lifts the shelf; needs CA-02 first |
| CA-07, CA-19 | Phone never tried on a real phone; LAN notifications fail on the self-made certificate | G2 below, A1 | A phone |
| CA-08 | Voice, microphone, camera, Face Lock, gestures not hand-tested | G3 below | Owner at the PC |
| CA-09, SA-22, SA-27 | Secret reads the rules cannot see (SA-22 mostly fixed 14–15 Dec: script files and run-time paths remain; SA-23, SA-24, SA-25 fixed); smaller items (SA-27 fixed 15 Dec except a cost note) | Own (`SECURITY_AUDIT.md`); F3 and F4 reduce it | |
| CA-10 | Memory about 540 MB against a 350 MB goal; orb CPU | Own (`PERFORMANCE_BASELINE.md`); orb stays moving by the owner's choice | **2026-12-15:** network service moved into the main process. Running the GPU there too gave ~390 MB but left the owner's window blank grey, so it was taken back the same day (opt-in `JARVIS_IN_PROCESS_GPU=1` only). Still above the goal; open. **2026-12-15, later:** two more changes, measured on the test profile (`PERFORMANCE_BASELINE.md`, "Idle memory, CA-10"): Chromium's audio service runs inside the main process (it started with the first UI sound and stayed as a 95 MB working-set process; now about +5 MB in main), and V8 keeps its heaps small (`--optimize-for-size`: window process about 15 MB less private memory, no CPU change). Home screen with the window in view: about 440 to 500 MB working set, and it no longer jumps to about 525 to 615 MB after the first sound. The rest is the GPU process (about 170 to 215 MB working set, 215 to 240 MB private) and main (about 130 MB); hidden windows: none at idle; splitting pages out of the page bundle and other V8 settings gave nothing measurable. The 350 MB goal is not met without the GPU change; open. |
| CA-11, cross-platform plan | Linux hand checks open; platform layer step 4 unfinished; macOS and Arch unproven; keys on a Linux desktop with no keyring | Own (`CROSS_PLATFORM_TESTING.md`) | Office Ubuntu PC; owner decision on keys |
| CA-14 | Bangla interface mixes two spellings of the name | R9 | Owner picks the spelling |
| T-003, constraint 4 | Approval default for irreversible actions | Decision 1 in section 13 | Owner |
| T-005, Open Question 4 | One real CI run on GitHub not checked | G4 below | |
| T-010 | Command policy for typed text when a terminal has focus; screen tools inside the taint gate | F3 | |
| T-011, consolidation point 6 | Commands without a model, at most 500 ms | S1, D13 | |
| T-012, consolidation point 7 | Processing modes: automatic, local only, cloud only; local-only proven to make no cloud call | L1 below | |
| T-013 | Cost from token counts; per-task token limit | R6 | |
| T-015 | Dependency advisories (`unzipper`, uuid, glob) | Own | **Done 2026-12-15:** unused `exceljs` removed; `pnpm audit --prod` finds nothing. |
| T-016 | Wake word gives up after repeated failures and says why | R4 | **Done 2026-12-15:** after 6 quick failures in a row the listener stops, logs and notifies the reason (microphone / model / runtime), and Self-check shows it; switching it off and on tries again. A run over 5 minutes resets the count. The give-up path is unit-tested, not forced in the app. |
| T-017 | Split `agent.py` and `main.js` with no behaviour change | Own; do before A3, which moves the same code | |
| T-020 | One OpenAI-compatible provider adapter | Own | |
| T-022 | Triggers beyond time: folder watch, app start, thresholds | After R5 | |
| T-023 | Encrypted memory backup, expiry, project memory | D12 | |
| T-024 | Dry-run mode for computer control | D2 (preview before acting) | |
| T-026 | One screen-control stack; one source for command and address rules | F3 | |
| T-027, consolidation point 11 | Typed IPC contract; unified permissions | F6, A3 | |
| T-028 | Engine file manifest check; encrypted face templates and phone key; phone pairing | A1; the rest own | |
| T-029 | Region capture, change detection, visible indicator while the screen is captured | D12, 4b privacy row | |
| T-032 to T-040 | Interface live checks; the classic interface is gone (14 Dec), gesture control was rewritten for the new interface and never tried with a real hand | G3 below | Owner at the PC |
| Consolidation point 8 | Bangla and Banglish benchmark on real human recordings | M3 | **Owner's own recordings** |
| Consolidation point 9 | Three.js performance and leak benchmark | Own | |
| Consolidation point 10 | Adaptive UI that shows only relevant workspaces | S6 applies the same idea to tools; the UI part is own | |
| Open Questions 1-3 | Accounts and payment: built or shelved; README wording; whether `history/PARITY.md` is live | Decision 4 in section 13 | Owner |
| Open Question 9 | Memory migration v3 to v4 on the owner's real file | G1 below (with a backup first) | Owner |
| Screen-control benchmark | `calc_moved` not run; 3-run pass not done | M5 below | |
| Android plan A0-A6 and its four code checks | Nothing built. Check 1 (does the PC relay approvals to the phone): no, `phone-push.js` carries only the task feed. Check 2 and 3: see A1 and the certificate note above | A1, A2, A7, then `ANDROID_PLAN.md` | Owner: A0 or A1 first, a phone, app id, store or sideload |
| Engine coverage | Audio modules 24-55% | Own; M1 adds stage timing to the same modules | |
| Smoke profile | Holds a Gemini key pasted in chat | | **Owner rotates the key** |

Items this adds to the phases above:

| ID | Phase | What | Done when |
|---|---|---|---|
| M5 | 0 | A fixed request set of about 40 real tasks (open, find, mail, calendar, file, web, multi-step) scored for right tool chosen and task completed, on Windows and Ubuntu; includes the open screen-control scenarios | A dated table in `history/COMPUTER_BENCHMARK.md`. This number, not a vendor's, is what marketing may quote |
| L1 | 2 | Processing mode as one setting read by `brain_ladder.route()`: automatic, local only, cloud only | A test with a fake server proves "local only" makes no outside call. Local-only for Bangla waits on an offline Bangla voice and recogniser that pass M3 and F11 |
| G1 | Gate | Fresh install on a second PC from a new installer: first run, key step, a voice turn, update over an older build, uninstall and data removal | A written record in `history/PRODUCTION_READINESS.md` |
| G2 | Gate | Real phone: sign in, find the PC, call both ways, photo, task card, revoke | Record in `history/PRODUCTION_READINESS.md` |
| G3 | Gate | Owner's hand tests: microphone (cloud and offline), camera, Face Lock, gestures, interface live checks | Record in `TESTING_STRATEGY.md` |
| G4 | Gate | One green CI run on GitHub linked in the status file | Link recorded |

## 17. Done-when for the first three phases

So that each item can be closed with evidence.

| ID | Done when |
|---|---|
| M1 | `PERFORMANCE_BASELINE.md` has p50 and p90 for each stage over at least 30 turns from M3, on this PC, with the date and commit; false wake activations per hour recorded |
| M2 | Tool-schema tokens and cache-read tokens per turn recorded for a full session |
| M3 | The owner's recordings are in the test set; word error and turn-end accuracy recorded per language in `VOICE_BENCHMARK.md` |
| M4 | Changing one character of the prompt or tool list fails the test until the fixture is re-approved |
| F1 | A test shows no digest or indexing call starts while a session is active, and that a stuck busy flag clears after 30 minutes |
| F2 | A removed device disappears from the list in a test; real phone in G2 |
| F3 | One rule file; a test fails if the engine and the app disagree on any command |
| F4 | A test set of injection phrases is blocked and a set of ordinary Bangla and English notes passes; one week of log-only data reviewed before enforcing |
| F5 | A skill the brain writes shows the same dialog as one saved from the interface; an invalid one is refused |
| F6 | A test proves the page's token cannot change engine settings or answer an approval |
| F7 | A key-shaped string in a connector error never reaches the brain or the log |
| F8 | A trim writes a log line and shows a notice |
| F9 | The same turn id sent twice runs once, including across an engine restart |
| F10 | `check-ipc` shows every channel with a caller, or the channel is gone |
| F11 | Every bundled model and voice has a row in `LICENSING_AND_ATTRIBUTION.md` with its licence read from the source **Done 2026-12-15:** nine rows (section "Update, 15 Dec 2026"); Smart Turn and the Bangla voice read upstream. Lessac (R3) and GigaSpeech (R9) still block a paid build |
| S1 | A table-driven test of phrases in Bangla, English and Banglish; each command measured at or under 500 ms; an unclear phrase still reaches the brain; a spoken confirmation only follows a verified action |
| S2 | Turn-end wait on M3 falls with no rise in cut-off sentences |
| S3 | First sound measured before and after on M3; a listening test confirms Bangla quality did not drop |
| S4 | First-turn time after wake or key-down measured before and after; an unused brain process is reaped |
| S5 | "Name, command" in one breath runs the command; a false wake makes no model call |
| S6 | With mail not connected, no mail tool is offered; the tool list does not change inside a session |
| S7 | Cache-read tokens on the second session of a day rise against M2 |
| S8 | Release-to-listening time measured before and after |
| R1 | A bundle from the smoke profile contains no chat text, prompt, key or host name (checked by a test that plants each) |
| R2 | Each of the ten checks has a fixed id, a test, and a plain-language line in both languages |
| R3 | An older build updates itself in a test; a build that fails to start rolls back with data intact |
| R4 | Three forced crashes in five minutes leave the window up with a readable reason |
| R5 | A reminder set by voice fires after the engine was restarted, and one missed during sleep fires once on wake |
| R6 | Spend shown matches token counts for a fake provider; a task stops at its limit |
| R9 | No user-visible "Jarvis" string remains outside the one setting (a test greps the bundles); renaming changes the prompt, interface, phone page and wake behaviour |
