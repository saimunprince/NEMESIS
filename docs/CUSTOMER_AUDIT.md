# Customer Audit

A look at Jarvis as a paying customer would see it, 14 December 2026, commit `9014137`, Windows 11 development PC.

This file does not replace the technical audits. It points at them by their own ids: `SECURITY_AUDIT.md` (SA-…), `PRODUCTION_READINESS.md`, `CROSS_PLATFORM_AUDIT.md` (EL-…), `PERFORMANCE_BASELINE.md`, `MASTER_IMPLEMENTATION_STATUS.md` (Milestone A), `LICENSING_AND_ATTRIBUTION.md`.

## 1. What was actually done

Everything below marked "seen" was run on a development build of the new interface with a separate test profile (never the owner's real profile, microphone or camera). Each measurement is one run unless it says otherwise.

| Area | How | Result |
|---|---|---|
| Automated suites | all five | UI 1054 pass · Node 1214 pass, 0 fail, 6 skipped · engine 1612 OK (18 skipped) · sidecar 605 OK (1 skipped) · type check clean |
| Every screen | 9 pages and 17 Settings sections opened in turn, English, Bangla and the smallest window (1100×640) | no error, no broken image, no text key, no layout overflow |
| First run | a brand-new empty profile | the sign-in screen is the first thing shown; nothing else is reachable before an account |
| To-dos | add, empty title, invalid date, tick, tabs, reopen | all correct; the invalid date is refused with a reason |
| Notes | save, search (also Bangla), delete | correct; delete asks first; HTML and script typed into a note are shown as text and do not run |
| Memory | remember a fact | saved and counted |
| Menus and keys | each top-bar menu opened with a real click and closed with a real Escape | all close |
| Typed commands | "open notes", "close", "open settings" | work |
| No AI key | a message with no key saved | a clear line: no Gemini key, where to add one, Retry |
| First question (Jarvis Voice lane, typed) | "What is 17 times 23?" then "what did I just ask?" | correct both times; first answer 37.6 s after sending (33 s of it "Starting"), second 3.7 s |
| First PC job (work desk) | "how many files are in the Windows Fonts folder, change nothing" | answered 336 (a plain directory listing that includes hidden entries gives 338); 33 s after sending on a cold engine |

Not done here, so not judged from evidence: voice in and out, the microphone, the camera, Face Lock, gestures, the phone, mail and calendar with a real account, smart home, payment, a long session, the installer, an update, an uninstall, macOS, and anything on Linux beyond what `CROSS_PLATFORM_TESTING.md` records.

## 2. Fixed during this audit

| What a customer would have seen | Fix | Proof |
|---|---|---|
| After a click on an empty part of a page or of Settings, Escape no longer closed it | both shells can hold the focus (`PageShell.tsx`, `SettingsView.tsx`) | reproduced and re-run with real mouse and key input; unit test |
| Settings, Notifications showed an English sentence in a Bangla interface | the page builds the sentence itself (`proactive/strings.ts`) | unit test; seen in the app in Bangla |
| While a PC job ran, the home said "Standby" and Tools "Idle" | a running job shows "Working" (`Stage.tsx`) | seen in the app: Starting, Working, Standby in order |
| The first PC job after launch took 33 s | the engine starts on the first typed letters in the classic lane | 5.8 s from send, engine started while typing |
| Dangerous command shapes and the app's own data folder (SA-17 to SA-21) | see `SECURITY_AUDIT.md` | tests there |

## 3. The journey, as a first-time customer

1. **Finding and downloading.** No public download, site or price exists. The installer on disk is from 3 December, 893 MB, unsigned: Windows will warn before it runs. Not installed on a clean PC.
2. **First launch.** A sign-in card. Clear wording about where the password goes. A customer who only wants to try the product must create an account first.
3. **Setup.** After sign-in the customer must bring an AI key of their own (Gemini is the default). The key screen explains the key, links to the provider and checks the key. For a non-technical buyer this is the hardest step in the whole product.
4. **First question.** Correct answer, polite persona, context kept. The wait before the first answer is long and only says "Starting".
5. **First job.** Handed to the work desk, progress line under the orb, a stop button, a "PC job running" flag, then the answer in the chat. This is the part that a plain chat assistant cannot do.
6. **Daily use.** Notes, to-dos, routines, memory, a daily brief, weather and headlines are there and behaved in the walk. Routines could not be created in the test profile (the button is locked there), so they are not judged.
7. **When something fails.** The no-key message is good. A task whose every step failed is now reported as failed (commit `dc9643c`).
8. **Updates.** None: auto-update is shelved. A customer stays on the version they installed.
9. **Leaving.** Uninstall and data removal were not tried.

## 4. Why would someone pay

What Jarvis does that a chat assistant in a browser does not, from what was seen or is covered by tests:

- It acts on the PC (files, commands, apps, the browser) with a rule set that refuses dangerous actions and asks before irreversible ones.
- It keeps memory, notes, to-dos and routines on the PC, not on a server.
- It has one home for voice, typed jobs and their progress, with visible privacy flags (microphone, screen, cloud).
- It works in Bangla as well as English.

What the alternatives do better today: nothing to install or configure, no key to buy separately, signed and updated software, phone apps that exist in the stores, and years of reliability data.

The honest selling line is "an assistant that does the work on your own PC and keeps your data there". It holds only if setup becomes easy and the PC work is dependable; neither is proven yet.

## 5. Scorecard

0 to 10. A score with "unverified" rests on tests and code only, not on use.

| Area | Score | Evidence |
|---|---|---|
| Real-world usefulness | 6 | PC job, notes, to-dos, memory worked; mail, calendar, routines, voice not exercised |
| Ease of use | 4 | account and own AI key before the first answer; unsigned installer |
| AI intelligence | 6 (unverified beyond three prompts) | three prompts answered correctly, context kept |
| Task execution accuracy | 5 (unverified) | one read-only job, answer off by two against a listing that counts hidden entries |
| UI/UX quality | 7 | 27 screens clean in two languages and at the smallest size; states are shown; two defects fixed |
| Performance | 5 | 450 to 640 MB of memory seen, goal 350; about 18% of a thread while the orb is on screen (owner's choice); 37.6 s first answer |
| Reliability | 6 (unverified over time) | suites green; one UI test failed once in a full run and never again; no long session |
| Security | 6 | strong rule set and tests; SA-22 to SA-27 and older SA items still open |
| Privacy | 7 | local data, visible flags, the app's own data folder closed to the brain; cloud speech and brain by default |
| Cross-platform | 4 | Windows tested; Ubuntu partly tested by hand; macOS and Arch not tested |
| Mobile integration | 2 (unverified) | never tried on a phone |
| Accessibility | 5 | keyboard paths and labels present, focus defect fixed; no screen-reader or contrast pass |
| Competitive advantage | 5 | local PC work and local data are real; setup cost cancels much of it |
| Customer satisfaction | not scored | no customer has used it |
| Value for money | 3 | no price; the customer also pays the AI provider |
| Production readiness | 3 | licensing blocked, unsigned, no updates, no clean-machine install |

## 6. Issues

P0 blocks any sale. P1 is a major customer problem. P2 is important. P3 is optional.

| Id | P | Issue and customer impact | Root cause / where | Proposed fix | Acceptance and test | State |
|---|---|---|---|---|---|---|
| CA-01 | P0 | The product cannot legally be sold as it is | no licence chosen; ported vendor material; bundled `claude.exe`; research-only voice data; GPL speech data; the name (Milestone A0.2) | owner and legal decision, then replace or remove each item | every row in `LICENSING_AND_ATTRIBUTION.md` closed | Blocked on the owner |
| CA-02 | P0 | Windows warns that the installer is unsafe | no code-signing certificate | buy one, sign the installer and the app | install on a clean PC shows the publisher | Blocked on the owner |
| CA-03 | P0 | No clean-machine install has ever been done; the installer is 11 days older than the code | `PRODUCTION_READINESS.md` | rebuild, install on a second PC, walk section 3 there | written record of that walk | Open; cannot be done on the development PC |
| CA-04 | P1 | A buyer must obtain and paste an AI key before the first answer | the product brings no AI of its own (Jarvis Cloud is shelved) | either a hosted option, or a guided key step with a free-tier path and a working check | a non-technical tester reaches a first answer unaided in under five minutes | Open; needs an owner decision |
| CA-05 | P1 | The first answer in the Jarvis Voice lane is slow: 37.6 s on a cold engine | the engine started on the first message (about 22 s), then the line opens (about 13 s), then the answer (about 4 s) | done: the engine now starts on the first typed letters and rests again after 10 minutes if nothing is sent. The 13 s was found on 14 Dec: before its first WebRTC connection Chromium waits for the graphics card's video encoders (`new RTCPeerConnection` 6.0 s, each `addTransceiver` 3.0 s, the page frozen meanwhile; the same in an empty Electron window, so not this app's code). Hardware video encoding is now off (`disable-accelerated-video-encode`; the page encodes no video): 4 ms and 1 ms | first answer under 10 s on this PC, measured three times | Fixed on this PC for a warm engine: 19.0 s before, 7.0 s after (one run each; about 3 s is the connection, about 3.5 s the model). A cold engine still adds its start-up when nothing was typed first. Not measured on other graphics cards |
| CA-06 | P1 | No updates reach the customer | auto-update shelved | signed update channel after CA-02 | an older build updates itself in a test | Shelved by the owner |
| CA-07 | P1 | The phone side has never been tried | `PRODUCTION_READINESS.md` "Phone features" | pair a phone, run the task card, revoke | written record | Open; needs a phone |
| CA-08 | P1 | Voice, microphone, camera and Face Lock were not exercised on this Electron version | hardware tests outstanding | one scripted hand test per feature | record in `TESTING_STRATEGY.md` | Open; needs the owner at the PC |
| CA-09 | P1 | Secrets can still be read, and data sent off the PC, in shapes the rules miss | SA-23, SA-24, SA-25 fixed 14 Dec; SA-22 partly (what a rule on the command text can see) | as recorded there | tests there | Mostly fixed |
| CA-10 | P2 | Memory use is above the goal and the visible orb costs CPU | `PERFORMANCE_BASELINE.md` | profile the renderer; the orb cost is the owner's choice | under 350 MB idle | Open |
| CA-11 | P2 | Linux is only partly proven; macOS and Arch not at all | `CROSS_PLATFORM_TESTING.md` | finish the hand checks; do not list a system as supported before that | the matrix filled in | Open |
| CA-12 | P2 | Dates stay in the system language in a Bangla interface | 18 formatters pass no language | one shared formatter that follows the interface (`i18n/index.ts` `dateFormat`, 15 files) | unit test; seen in the app: the Memory page shows the date in Bangla | Fixed 14 Dec |
| CA-13 | P2 | At the smallest window the lane label touches the orb's lower ring | home layout at 640 px height: the small line above the state word sat under the ring | on windows up to 720 px high the small line is not shown (the line under the state word says the same) | screenshots at 1100×640 (clear) and 1280×760 (small line shown, clear of the ring) | Fixed 14 Dec |
| CA-14 | P2 | The Bangla interface mixes "Jarvis" and "জার্ভিস" | two spellings in the tables | pick one | a test over the Bangla table | Open; owner's choice of spelling |
| CA-15 | P2 | Uninstall and data removal are unknown | never tried | try on the second PC with CA-03 | written record | Open |
| CA-16 | P3 | Development logs mix English with Hindi/Urdu lines | old log text in the engine manager | English log lines | grep | Fixed 14 Dec |
| CA-17 | P3 | One UI test failed once and passed in every later run | the test read the real time of day: in the last 5 seconds of a minute the clock's next tick looked like a short timer | the test pins the time | fails every run with the clock pinned to :57, passes pinned to :20 | Fixed 14 Dec |
| CA-18 | P1 | Jarvis does not learn from conversations by itself in the background: the memory store's digest never runs | found 14 Dec by reading the code after the classic page was removed, and seen in the test profile: after two conversations the store reports `turns: 0` and `digest.hasModel: false`. Only the classic page handed conversation turns to the store (`memory:append-turns`) and answered its model requests (`memory:llm-request`); the interface built from `src/renderer` does neither. This was already so before the removal for anyone using the new interface. What still works: "remember …" by word or by the brain's own tool, the Memory page, recall | owner decision first: the digest sends conversation text to the user's model in the background and spends their key. If wanted: main hands finished turns to the store and asks the engine for the digest answer | a conversation, then `turns` above 0 and a digest that ends without error | Fixed 14 Dec (the owner asked for everything to work). Every chat the interface saves is handed to the store as turns (`services/memory/chat-feed.js`), and the digest's model call is made by the main process with the user's own Gemini or OpenRouter key (`services/memory/llm-direct.js`); the digest's own limits stay (15 quiet minutes, 60 calls a day, 1 USD a month, nothing while memory is paused). Seen in the test profile: a two-question conversation gave `turns` 9, then a digest with 1 model call (0.002 USD) that kept "On Friday, 18 Dec 2026 at 3 PM, the user is meeting Karim about the Dhaka office lease" and one follow-up. The Claude key is used when there is no Gemini or OpenRouter key (added later the same day; covered by tests with a made-up endpoint, not tried with a real Claude key) |
| CA-19 | P2 | The phone's remote microphone has no counterpart on the PC | found 14 Dec by reading the code: the `earbud-*` messages and the `remote-<uid>` topic exist only in `phone/app.js`; nothing in `electron/` or `src/renderer` answers them. Not tried on a phone | decide whether phone voice is part of the product; if so build the PC side, if not take the control off the phone page | the phone page shows no control that cannot work | PC side written 14 Dec, not yet tried with a phone. While signed in, the main window joins the account's private channel as this PC (`src/renderer/services/remote/realtime.ts`), answers a call from the phone page, gives the phone's microphone to the voice session and sends Jarvis's voice back (`remoteLink.ts`, `features/remote/useRemoteLink.ts`); refused while Jarvis is locked. Covered by 24 tests with a made-up socket and peer connection. Seen by the owner on 14 Dec: the phone finds this PC and a call connects; Google sign-in on the phone works (after the phone page's address was added to the account server's redirect list). Not verified: the call's sound quality after the changes, the photo. The phone page's notifications cannot work on the local `https://<LAN address>` link: the certificate is self-made and every browser refuses a service worker there. Since 14 Dec the page says so in plain words and links to the hosted page, where they do work, instead of showing the browser's error (not yet seen on a phone) |

## 7. Roadmap

1. **Sellable at all (owner).** CA-01, CA-02, then CA-03 and CA-15 on a second PC.
2. **First five minutes.** CA-04 and CA-05: the two things that would make a trial customer give up.
3. **Trust.** CA-09 with the older open SA items; CA-08 hardware checks.
4. **Reach.** CA-07 phone, CA-11 other systems, CA-06 updates.
5. **Polish.** CA-10, CA-12, CA-13, CA-14, CA-16, CA-17.

The feature freeze of 9 December stays right: nothing in this list is a new feature.

## 8. Verdict

**Do not buy today.** Not because of what the product does, but because it cannot yet be bought safely: no licence to sell it, an unsigned installer never tried on a clean PC, no updates, and a first run that asks a buyer for an account and a separately paid AI key before anything happens.

It becomes **buy with conditions** when CA-01 to CA-05 are closed, and the condition is then the customer's own: someone who wants an assistant that works on their PC and keeps data there would pay; someone who only wants answers would stay with a chat assistant.

What would make a customer ask for a refund today: the setup, the first long wait, and any PC job that reports success without having done the work. The last one is the claim the whole product rests on and has been checked here with a single job only.
