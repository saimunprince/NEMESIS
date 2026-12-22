# UI and UX audit (final QA mission, phase 3)

Status: written 22 Dec 2026. **No application code was changed, nothing was committed.**

- Read and run at: worktree `NEMESIS-qa`, branch `final-qa`, from `main` `123d69d`.
- The app was run **only in the smoke profile** (`%APPDATA%/jarvis-smoke`), five times, with no camera and
  no microphone. The real profile and the packaged app were not touched.
- Evidence for every line below: `docs/qa/TEST_EVIDENCE/ui-ux-audit-2026-12-22.md` (commands, the audit
  output of every screen, and the source scans).
- Readers: the owner first (plain words), engineers second (file names and line numbers).

## In short

The interface is in good shape. In every screen the walk reached, in English and in Bangla, at 1280 and at
1000 pixels wide:

- every button and field has a name a screen reader can say,
- no text runs off the window,
- every Bangla string exists, and the chosen assistant name replaces "Jarvis" everywhere it should,
- no corner bracket marks,
- every page has a loading, an error and an empty state.

What needs work: the map settings still use the system's plain drop-down list (the one thing the house
rules forbid), the first-run and sign-in screens show a fixed "JARVIS" that does not follow a new name, a
handful of lines stay English in the Bangla interface, and a few readings say "N/A" when the truth is "not
read yet". Two behaviours need your decision: opening Settings > Phone starts the phone page on the Wi-Fi
just by looking at it, and leaving the World page before the voice engine is ready still lets the daily
brief start a little later.

No high-severity problem was found in the interface.

## How the audit was done

1. **Running the app** (smoke profile only). Run 1 is the exact command from the brief; its screenshot is
   `%APPDATA%/jarvis-smoke/logs/smoke.png` (home screen, English). Runs 2 to 4 walked every screen with
   a scripted list of 78 steps: home, the ten top-bar pages, all 22 Settings sections, the four drawer
   tabs and the Ctrl+K launcher. After each click a small script inside the page counted unnamed controls,
   native drop-downs, text past the window edge, cut text, every "Jarvis" still on screen, and (in Bangla)
   any English sentence. Run 3 was in Bangla with the assistant renamed "Nova"; run 4 was in Bangla in a
   1000x680 window. Run 5 repeated one odd event on its own. The profile's language and name were put back
   afterwards.
2. **Reading the code** of every page and Settings section for empty, loading and error states, and
   searching the whole renderer for native `<select>`, fixed "Jarvis" words, corner marks, focus styles,
   dates and English text outside the string tables.
3. **Tests**: the four i18n test files (18 tests) passed.

Result labels: PASS (checked and fine), FAIL (checked and wrong), N/A (does not apply), BLOCKED (could not
be checked here), SIMULATED (checked with a stand-in, not the real thing). Static means "read in the code,
not seen running".

## Checks

| # | Check | Result | Evidence |
|---|---|---|---|
| C1 | Every English key has a Bangla string (main tables) | **PASS** | i18n tests 18/18; 3893 keys in each language; the types make a missing key a build error (`i18n/index.ts:28`) |
| C2 | Every English key has a Bangla string (the 40 feature tables outside `i18n/`) | **PASS** (static) | All typed `Record<Key, string>`; 2279 pairs checked, 0 placeholder mismatches |
| C3 | Bangla screens show no English sentence that should be translated | **FAIL** (minor) | Run 3: see UI-05 |
| C4 | No hard-coded "Jarvis" in UI text | **FAIL** (2 places) | Run 3 with the name "Nova": clean on every walked screen; but see UI-02 and UI-06 |
| C5 | No native `<select>` | **FAIL** | 4 in the map screens, UI-01; run 2 `settings:map` `"selects":2`, 0 everywhere else |
| C6 | No corner bracket marks | **PASS** | Source search and CSS read; only a test that forbids them |
| C7 | Buttons with only an icon have a name | **PASS** on the walked screens | 0 unnamed visible controls in 38 views x 3 runs (the 16 chat-history rows flagged are a false positive, see evidence); one weak spot, UI-13 |
| C8 | Keyboard focus visible | **PASS** (static) | 53 `:focus-visible` rules; all 13 `outline: none` rules read and each has a replacement or is a focus holder. No hand keyboard walk in this phase |
| C9 | Text that overflows | **PASS** | 0 elements with text past the right edge at 1280x820 (English, Bangla) and 1000x680 (Bangla). Cut text only where "..." is meant (Settings section notes, chat titles) |
| C10 | Empty, loading and error states on each page | **PASS** | Table below |
| C11 | Nothing on screen pretends (a status not read from anything real) | **Mostly PASS** | The privacy flags, home readings, Status rows and stop-key row are read from real sources. Weak spots: UI-07, UI-08, UI-09, and the known Status row for Computer control (inventory section 9, item 17, seen again in runs 2 and 3: "Computer control STOPPED") |
| C12 | Floating widget, lock screen, first-run setup, sign-in screen, tour, Explore | **BLOCKED** | Not reached by the smoke flags used here (onboarding and sign-in are skipped; Face Lock is off; the floating window is a separate window). Read in code only for C4 |
| C13 | Voice and face on real hardware | **BLOCKED** | Camera and microphone are not used in this mission |

## Findings

Severity: **high** = wrong or unsafe behaviour or a leak; **medium** = a real defect with a workaround;
**low** = polish. "Owner" = the fix is a product or legal decision.

| ID | Sev. | Owner | What | Where |
|---|---|---|---|---|
| UI-01 | medium | no | Native drop-down lists in the map screens | `features/geomap/MapProviderSection.tsx:127,168`; `features/geomap/GeoMapPanel.tsx:351,377` |
| UI-02 | medium | no | "JARVIS" fixed on the first-run setup and sign-in screens | `features/onboarding/Onboarding.tsx:184`; `features/signin/SignInScreen.tsx:117` |
| UI-03 | medium | no | Leaving the World page early does not cancel the daily brief | `features/world/WorldPage.tsx:76-101`; main `electron/services/voice-beta/world.js:93` |
| UI-04 | medium | **yes** | Opening Settings > Phone starts the phone page on the Wi-Fi | `features/settings/PhoneSection.tsx:31-33`; `electron/main.js:1233-1240` |
| UI-05 | low | no | English lines in the Bangla interface | see below |
| UI-06 | low | no | Problems list titles are English and say "Jarvis" | `services/problemWatch.ts:66,69`; shown by `features/problems/ProblemsView.tsx:142` |
| UI-07 | low | no | Home readings say "N/A" when they are only not read yet | `features/home/Hud.tsx:81`; `features/home/gauges.ts:59-63`; `hooks/useSystemMetrics.ts:35-37` |
| UI-08 | low | no | World page says "Awareness is on" from the switch, not from whether it runs | `features/world/WorldPage.tsx:54,146-147`; `services/awareness.ts:215-220` |
| UI-09 | low | no | Subscription: "Manage Billing" shown under "there is nothing to buy here" | `features/settings/BillingSection.tsx:9-12,27-30`; `features/billing/BillingButton.tsx:26` |
| UI-10 | low | no | Settings closed by itself once during the walk (not reproduced) | `app/App.tsx:217-235,252-284,390-401` (the close paths) |
| UI-11 | low | no | Some dates ignore the Bangla setting | `ProblemsView.tsx:16-17`, `DevicesGroup.tsx:28`, `TeachSection.tsx:44`, `LogCheckLine.tsx:9`, `TasksPanel.tsx:37` |
| UI-12 | low | no | Bangla text mixes "Jarvis" and "জার্ভিস" | `i18n/bn.ts` (for example the People and home strings) |
| UI-13 | low | no | Narrow window: top-bar page buttons are named only by their tooltip | `components/TopBar.tsx:98-101` |
| UI-14 | low | no | Skills list shows raw Markdown marks (`**`) | `features/skills/SkillsPage.tsx:174,227` |
| UI-15 | low | no | "1 times out of 20" | `i18n/en.ts:735` (`heard.line`) |
| UI-16 | low | no | Map settings tell you to go to the page you are on | `i18n/en-geo.ts:8` (`geo.reason.no_provider`), used by `MapProviderSection.tsx:123` |
| UI-17 | low | no | "Current chat" row in the history rail is a button that does nothing | `features/history/HistoryRail.tsx:62` (inventory section 9, item 8; still true) |

### UI-01 Native drop-down lists in the map screens (medium)

Settings > Map provider has two system drop-downs (provider, routing provider), and the Visual Hub map
panel has two more (map style, road mode). Everywhere else the app uses its own `components/Select.tsx`.
The system list looks different from the rest of the app, ignores the theme, and breaks the house rule.
Seen running: run 2 and run 3, `settings:map` reports `"selects":2`, every other screen 0. The map panel's
two need a map provider, which the smoke profile does not have (static only).
Fix: use `Select` (as `BrainModel.tsx:48` does), with the existing `<label htmlFor>`.

### UI-02 "JARVIS" fixed on the first-run setup and sign-in screens (medium)

Both screens draw the brand word as the literal text `JARVIS`. Everything else follows the chosen name
(`withName`, `brandOf` in `i18n/name.ts`), so a customer who renames the assistant still sees "JARVIS"
on these two screens (the sign-in screen appears again after every sign-out). Static only: the smoke flags
skip both screens. Fix: `assistantName().toUpperCase()` there, as the top bar's brand does.

### UI-03 Leaving the World page early does not cancel the daily brief (medium)

With Awareness switched on, opening the World page starts today's brief by itself. If the voice engine is
not running yet, the request waits for it. In run 2 the page was left after about 2 seconds; about a minute
later, when the engine was ready, main logged `world brief started — route gemini`, then `world brief
stopped — 0 memories, 0 searches, 10 s`. The page asks for the stop only when the start has answered
(`WorldPage.tsx:98-99`); the stop sent at closing (line 81) names a run main does not know yet. The run is
also counted as today's automatic try (line 101), so the user gets no brief and no second automatic one
that day (they can still press the button).
Whether the 10 seconds cost a paid model call was not measured. Fix: main should remember a stop for a
run that has not started, and not start it; or the page should not count a run that was stopped before it
started.

### UI-04 Opening Settings > Phone starts the phone page on the Wi-Fi (medium, owner)

Just opening the Phone section calls `phone-link:info`, and main then starts the phone page server
(`services.phone.start()`), reachable from the local network. Run 2 and run 5: the log shows
`[Phone] page for phones on this Wi-Fi: https://[LAN address]:47899` as the section opened. It is guarded:
only when signed in, and People's rules are asked (`remote_control`). But nothing on the screen says
"this starts the phone link", and there is no Stop. **Decision for you:** keep it starting on view, or add
a "Start phone link" button (and a Stop) so the PC only listens when you ask.

### UI-05 English lines in the Bangla interface (low)

Run 3 (Bangla) showed these in English:

| Text on screen | Where it comes from |
|---|---|
| "10.0 GB free" (System drawer, storage) | `features/command/logic.ts:50` (word "free" in code) |
| "Gemini model" (Settings > AI brain) | `i18n/bn.ts:1608` `brain.model.label` still "{name} model" |
| "Gemini 3.5 Flash Lite · Recommended for free keys" | model notes from the engine, `jarvis-voice/jarvis_voice/providers.py:44` |
| "Android phone · Chrome · added 10 Dec 2026" (Settings > Phone, devices) | label built in main, `electron/services/phone-push.js:216` |
| "General" (the first Visual Hub tab) | main's default workspace name, `electron/services/workspaces/controller.js:49` (the template button is translated) |
| "Visual Hub" (hub header and Explore) | `i18n/bn.ts:238` `visual.hub` kept in English; fine if it is meant as a name |
| Problem titles | UI-06 |

Also identical to English in the Bangla table: `voice.opt.base` "Base", `voice.opt.small` "Small". The
rest of the 31 identical strings are names, keys or examples (list in the evidence file).

### UI-06 Problems list titles are English and say "Jarvis" (low)

`services/problemWatch.ts` writes titles such as "Jarvis could not do what was asked" into the problems
record. Status > Problems shows them as stored, so they are English in Bangla and keep "Jarvis" after a
rename. Fix: store a kind and build the words when showing them (with `t()`).

### UI-07 Home readings say "N/A" when they are only not read yet (low)

The readings round the orb show "N/A" (Bangla "নেই") when there is no value. The same word is used before
the first reading arrives, and the readings are not asked while the window is hidden. Run 1: the window
was shown only for the screenshot, which shows "CPU N/A" after 40 seconds; run 3's first home screenshot
shows every reading as "নেই", while the System drawer a moment later shows CPU 18%. CPU always needs two
samples, so it is "N/A" for the first 2.5 seconds after every show. "N/A" here says "this PC does not
give it", which is not true. Fix: a separate "reading..." state until the first answer.

### UI-08 World page says "Awareness is on" from the switch (low)

The green line reads the Awareness switch, not whether Awareness is running. In the smoke runs Awareness
was held (`[Awareness] Held ... not started in this run`) while the page said "Awareness is on". In normal
use the two agree unless Awareness is held (smoke run, or any other hold). Low.

### UI-09 Subscription shows "Manage Billing" under "nothing to buy here" (low)

On a copy with no payment set up, Settings > Subscription says "Billing is not set up ... there is nothing
to buy here" and still shows the "Manage Billing" button with a lock icon. The code comment (lines 9-12)
says the button hides itself, but `BillingButton` always draws it. Also the button says "Billing" while
the section is called "Subscription". Fix: hide the button when `setUp === false`, or make the comment and
the screen agree.

### UI-10 Settings closed by itself once (low, not reproduced)

In run 2, Settings closed on its own between the Phone and About sections, at the moment the voice engine
became ready and the late World brief (UI-03) started. A focused repeat (run 5: World, then Settings >
Phone, watched for 33 s, with a watcher on every interface command and key press) did not close. The only
code paths that close Settings are opening a page, an interface command, the tour or Explore, and the lock
(`App.tsx:217-235,252-284,390-401`); none was caught. Left as PLAUSIBLE; worth a watch in the hand tests.

### UI-11 Some dates ignore the Bangla setting (low)

Five places format dates with the system's language instead of the app's `dateFormat()`
(`i18n/index.ts:72`): Problems times, linked devices, Teach recordings, the web-safety log line, and the
hub's Tasks panel. In Bangla they show English month names.

### UI-12 Bangla text mixes "Jarvis" and "জার্ভিস" (low)

Run 4 home screen: "জার্ভিস অ্যাপ" next to "দরকার হলেই Jarvis যুক্ত হবে"; Settings > People writes
"Jarvis" in Latin letters. Renaming works for both (`withName` replaces both forms). Pick one form for
the factory name in Bangla.

### UI-13 Narrow window: top-bar page buttons are named only by their tooltip (low)

At 1000 pixels the top bar hides the page names (by design) and the buttons keep only `title`. Screen
readers usually fall back to the title, but an `aria-label` is safer. Seen in run 4 (`titleOnly`, 8-9
buttons). The Settings gear also steps aside at this width; it stays reachable from the profile menu and
Ctrl+K (by design).

### UI-14 Skills list shows raw Markdown marks (low)

Some installed skills have descriptions that begin with `**` ("** Review accounts, roles, and access
grants..."). The list prints the text as it is. Fix: strip simple Markdown when showing a description.

### UI-15 "1 times out of 20" (low)

Status > Did I understand you? says "You said it again 1 times out of 20 in the last 7 days". Needs a
singular form.

### UI-16 Map settings tell you to go to the page you are on (low)

Settings > Map provider, status line: "No map provider is set up. Choose one and enter its key in Settings
→ Map provider." The same text is right in the map panel, not inside Settings. Use a shorter line there.

### UI-17 "Current chat" row does nothing (low)

Already listed in the feature inventory (section 9, item 8): the history rail's "current chat" row is a
`<button>` with no action. Still true in this build.

## Page by page: empty, loading and error states

All read in the code; "Seen" means the state appeared in the smoke runs.

| Page | Loading | Error | Empty | Seen |
|---|---|---|---|---|
| Home (orb readings) | "N/A" until first reading (UI-07) | System drawer says why (`SystemAwareness` `error`) | - | Loading (UI-07) |
| Visual Hub | - | per panel | "This workspace has no panels yet" with templates | Empty |
| World | "Writing your brief...", "Loading..." (`WorldPage.tsx:169,305`) | `world.failed`, link and headline errors (`:183,197,287`) | "No headlines" or "feed error now" (`:331`) | Loading, headlines (9 days old, "refreshing") |
| Notes | `<Loading>` (`NotesPage.tsx:70`) | `<LoadError>` with Retry (`:71`) | `<Blank>` (`:72`) | List |
| To-dos | `:111` | `:112` with Retry | `:113` (open, today, all) | Empty ("Nothing open") |
| Routines | spinner (`RoutinesPage.tsx:91`) | alert with Retry (`:94-100`) | `<Blank>` (`:106`) | Empty |
| Memory | `MemoryPage.tsx:70` | `:75` with Retry | per filter and search (`:126-146`) | List |
| Skills | `SkillsPage.tsx:101` | `:102` with Retry | `:104` | List (UI-14) |
| Character | `CharacterPage.tsx:107` | same line, with Retry | - (built-in characters always exist) | List |
| Status | spinner and `<Loading>` per tab (`StatusPage.tsx:94,165,241`) | per tab | `<Empty>` per part ("No health report yet", "No tools used ...") | Empty parts, stop-key row |
| Self (only when self-awareness is on) | `SelfPage.tsx:126,152,228` | locked, not allowed, failed (`:204-206`) | many `notMeasured` lines | N/A (off in this profile) |
| Settings, every section | `<Loading>` / `<LoadError>` from `settings/ui.tsx` (for example `MapProviderSection.tsx:115-116`, `PhoneSection.tsx:43-44`) | same | per section ("No connectors yet", "Billing is not set up") | All 22 opened |

## Not covered here

- First-run setup, sign-in screen, lock screen, floating widget, tour, Explore, approval banner and dialogs:
  BLOCKED in this run (not on the walk); code read only for the name rule.
- A keyboard-only walk by hand and a real screen reader: not done (static checks only).
- Window sizes other than 1280x820 and 1000x680; high-DPI scaling; Linux and macOS: not run. Nothing in
  this document says the interface was checked on any OS other than this Windows 11 PC.
- Voice and camera screens on real hardware: BLOCKED (no camera, no microphone).

## How to run it again

From `C:/ai-agent/NEMESIS-qa`, smoke profile only:

```
AXE_SMOKE=1 AXE_PROFILE=jarvis-smoke AXE_SMOKE_SKIP_ONBOARDING=1 AXE_SMOKE_MS=80000 \
  AXE_SMOKE_STEPS=<steps.json> npx electron .
```

The steps file and the in-page audit script are described in the evidence file. For Bangla, set the smoke
profile's `language.json` to `{"mode":"bn"}` and put it back afterwards; for the name check, add
`assistant-name.json` `{"name":"Nova"}` and remove it afterwards.
