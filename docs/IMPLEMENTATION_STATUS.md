# Implementation Status

Tracker for the "Master Engineering Upgrade" brief (started 8 December 2026). At the start of a session: read this file and `IMPROVEMENT_ROADMAP.md`, check `git status` and `git log`, re-run the suites, then continue from "Next".

Status values: Pending · In progress · Implemented · Verified · Blocked · Requires manual testing. A task is Verified only with evidence named in its entry.

The work done before this brief (waves A to G, rounds 1 to 11) is recorded in `MASTER_IMPLEMENTATION_STATUS.md` and is not repeated here. Test counts for the whole project are kept there too, in "Current state".

## Summary

| Task | Priority | Feature | Status |
|---|---|---|---|
| T-000 | P0 | Repository audit and audit documents | Verified |
| T-001 | P0 | Wake word listener ends when the app is gone | Implemented (unit and process tests pass; live microphone check open) |
| T-002 | P0 | Tests never call a fixed LAN server | Verified |
| T-003 | P0 | Taint gate on by default | Blocked (owner decision) |
| T-004 | P0 | Fresh install, installer rebuild, install docs | Pending |
| T-005 | P0 | CI run checked on GitHub | Blocked (needs a push) |
| T-014 | P1 | Memory and idle cost: per-process numbers; own UI core animation frame rate | In progress (measurement done; frame-rate change Requires manual testing; fonts and memory work pending) |
| T-030 | P1 | Own UI as a command centre: core state machine, real telemetry wings, privacy flags, quality modes | Implemented (tests pass; launched and seen at one window size; voice states not seen live) |
| T-031 | P1 | Start-up sequence from real readiness | Verified (own UI; launched and seen) |
| T-032 | P1 | Interface commands: typed lines and the brain's `show_screen` tool | Implemented (typed path verified in the running app; the tool path needs a live model session) |
| T-033 | P2 | Screen-control step view; words heard so far in the command layer | Implemented (tests pass; Requires manual testing with a live session that uses the screen tools) |
| T-034 | P2 | Memory map (own UI) | Verified for the map (launched with test memories in the smoke profile, then erased). Agent network view: not built, see the entry |
| T-035 | P2 | GPU line in the left wing; network throughput | Implemented for the GPU name (seen in the app); GPU load Requires manual testing on an NVIDIA PC; network throughput not added (too costly, see the entry) |
| T-036 | P3 | Interface sounds, command launcher; floating and ambient modes | Sounds and launcher: Implemented (launcher run in the app; the tones were not heard, see the entry). Floating and ambient modes: Pending (owner decision) |
| T-037 | P1 | Own UI home rebuilt to the owner's design: 3D orb, readings round it, one bar, drawer | Implemented (tests pass; launched and seen offline at one window size; voice, thinking and tool states not seen live) |
| T-038 | P1 | Home fixes from the owner's screenshots; start-up as the orb gathering from points | Implemented (seen offline at two window sizes; glow with a live microphone needs the owner's check) |
| T-039 | P2 | The floating window in the new interface | Implemented (resting notch seen on the desktop; pointer, menu and commands need a manual check) |
| T-040 | P1 | Everything the classic interface had, in the new interface (owner, 8 Dec 2026) | Ended 14 Dec 2026 with the removal of the classic interface (rounds 1 to 12 below). What the classic channels did and where it lives now, with five small functions not carried over: `MASTER_IMPLEMENTATION_STATUS.md`, "IPC count" (DOC01, 19 Dec). Round 1 implemented: thinking level, stay quiet, wake word, microphone and speaker choice, reminders list, profile, Jarvis Remote, version and diagnostics (seen in the app; device switching during a call, the speaker tone and a signed-in Jarvis Remote not checked) |
| T-010 to T-018 (others) | P1 | see `IMPROVEMENT_ROADMAP.md` | Pending |
| T-020 to T-029 | P2 | see `IMPROVEMENT_ROADMAP.md` | Pending |
| S02 (remediation) | P0 | Key saves answer "saved" only once the file is on disk; coded errors; earlier key kept. Every caller that tells the user "saved" waits for the disk (Settings keys, Face Lock, account session, voice settings, Chrome pairing, smart home, mail, calendar links, connectors), except the People vault (another stream). The sync `writeKeys` / `writeObject` still answer "accepted" in async mode | Implemented and tested (45 key-store tests pass, repaired after an independent check on 19 Dec); hand check in the app open. Record: `SECURITY_AUDIT.md`, "Remediation S02 and S01" |
| S01 (remediation) | P0 | No secret written through a weak Linux store (`basic_text`, unknown, empty, or a fixed-password `v10` blob under a named keyring); session-only keys; weak files re-encrypted; a save that adds or changes no key (clearing a key, a setting that is not secret) still works on a file already written that way | Implemented and tested with fakes; Requires manual testing on the office Ubuntu PC. Record: `SECURITY_AUDIT.md`, "Remediation S02 and S01" |
| S03, S04 (remediation) | P0 | Trusted devices: enrolment with a 6-digit code confirmed on the PC, signed requests checked first (device, signature, counter, 60 s, 12 h session, permission), per-device permissions (new: talk and progress), Revoke ends the call, Stop notifications apart, old phones must link again | Implemented and tested (53 Node and 26 new renderer tests pass); not verified on a real phone (owner). Protocol: `DEVICE_PROTOCOL.md`. Record: `SECURITY_AUDIT.md`, "Remediation S03, S04 and D01" |
| D01 (remediation) | P1 | Phone page's Supabase client pinned (2.120.1) and kept with the page instead of esm.sh | Implemented and tested; `tools/pack-phone.js` packs `phone/vendor/` (fixed after the independent check, test added); hosted page not redeployed yet. Record: `SECURITY_AUDIT.md`, `LICENSING_AND_ATTRIBUTION.md` |
| L01 (remediation) | P1 | Local-only mode: one switch, off by default (Settings > Safety). On: brain only the user's Ollama on this PC or LAN, speech only the installed offline models, embeddings only a local server, web tools and connectors refused with a sentence, the engine's sockets and main's own requests refused for non-local hosts (sign-in, sync, update checks blocked, said in Settings); a missing local part is named, never a cloud fallback | Implemented and tested (engine 27 new tests, Node 8, renderer 4; no-outside-call tests patch sockets / fetch); not run in the app. Record: `SECURITY_AUDIT.md`, "Remediation L01" |
| XP-01 to XP-08 (remediation) | P1 | Cross-platform: backend probes (portals, GI, accessibility bus, audio, keyring, input, shortcuts, capture), `pnpm diag:linux` with an Arch section, one package source per Python runtime with macOS lists, Arch pacman target and PKGBUILD, macOS dmg/zip targets with signing from environment variables, macOS permission checks, platform-layer step 4 in part | Implemented, not verified on Linux or macOS (39 new Node tests with fakes pass; wheel resolution checked with uv dry runs). After an independent check, 6 findings repaired on 19 Dec 2026 (dist:mac one CPU per Mac, one Arch package, macOS 14 minimum, a portal timeout no longer reads as "install the portal", wording, a real redaction test): 6 more tests. Record: `CROSS_PLATFORM_TESTING.md` sections 10 and 10.7 |
| IN-01 to IN-03 (remediation) | P1 | Intelligence: commands without a model gain "lock the screen" (the existing quick-command path, no second matcher); verified completion (a claim of done work needs the effect seen or the tool's own receipt; accepted-only work is said as asked); `route()` with privacy (local-only) and availability (ladder rests) | Implemented and tested (engine, Node and renderer tests pass); Requires manual testing in a live session and the lock on a real desktop. Record: "IN-01 to IN-03" below |
| S06 (remediation) | P1 | Provenance comparison re-run on `edb84bb` (the reference trees are not on this PC, so a stand-in built from the 3 Dec audit's own file table and the reference-derived files in git history; calibrated on `e64eab8`: 603 of 604 files classed as the 3 Dec audit did) and every release blocker listed | Done (documents). 363 of 1,645 files still reference-derived (19 identical, 344 modified, 206 of them narration); 23 new derived files, 18 of them from the `agent.py` and `voice-beta-manager.js` splits (PROV-08); 161 unused reference media files still ship (PROV-09); 17 release blockers. Not checked: against the real reference trees, the repository's GitHub visibility, a built installer. The comparison script is now in the repository, `tools/provenance/stand-in.js` (after the independent check: it had lived only in a session scratchpad and, once this wave's Appendix A is committed, would have read that table back in as reference input; it now reads only Appendix B); re-run on 19 Dec, its outputs for `edb84bb` (document from `HEAD` and from the edited working tree) and `e64eab8` are byte-identical to the runs behind the figures. Record: `SOURCE_PROVENANCE.md` section 0, `LICENSING_AND_ATTRIBUTION.md` section "Update, 19 Dec 2026: release blockers at edb84bb (remediation S06)" |
| DOC01 (remediation) | P1 | IPC count 367 to 266 to 296 explained; every channel removed since 9 Dec traced to where its function lives now | Done (documents; counted per commit with the `check-ipc.js` patterns; "now" read in the code, not run). 13 high-risk handlers (SA-01), 2 memory relays, 118 classic-page channels; 5 small functions not carried over, listed for the owner. `node tools/check-ipc.js`: 296 / 296 at `edb84bb`, 305 / 305 on this wave's working tree. Fixed after the independent check (19 Dec): the `computer:*` row wrongly said main starts the sidecar; in fact nothing calls `ComputerManager.runTask()` at `edb84bb`, so the Agent S3 sidecar never runs a task (on Linux no computer-control path is reachable by code reading; the desktop-agent wave works there); `ARCHITECTURE_MAP.md` corrected for the channels removed in `c82827e`; `IPC_CHANNELS.md` given a dated note (it stops at 249; the 47 channels added since have no row or validation rating: open). Record: `MASTER_IMPLEMENTATION_STATUS.md`, "IPC count" |
| DOC02 (remediation) | P1 | README billing line agrees with the source; stale classic-interface statements corrected in README, `ARCHITECTURE.md`, `PRODUCTION_READINESS.md`, `MASTER_IMPLEMENTATION_STATUS.md` | Done (documents). README now describes the lifetime licence with manual payment through the methods the owner lists (`billing.js`, `supabase/billing.sql`); billing and feedback no longer listed as shelved; licence gate added to the release gates. Fixed after the independent check (19 Dec): README said sign-in is optional (it is required when the build has an account server, `signin-gate.js`) and that Linux has no installer (`pnpm dist:linux` exists; `dist:arch` and `dist:mac` added in this wave, not run on Arch or a Mac); pointers to the release-blocker list now name its exact heading instead of "last section" |
| T01, P2 tests / CI / dependencies (remediation) | P2 | `test:all` also runs the interface typecheck and tests (T01). CI: Arch container and macOS jobs (build and unit tests), Linux computer tests blocking, an unpacked Linux package build with `tools/check-package.js`, an Electron smoke run under xvfb (`tools/ci-smoke.js`), SBOM freshness check. Hashed Python locks (`tools/py-lock.js`), CycloneDX 1.6 SBOMs for Node and the three Python runtimes (`tools/sbom.js`, `docs/sbom/`), fresh npm and pip-audit scans, coverage with audio and security gaps named | Implemented and tested (`tests/node/ci-config.test.js` 21/21; locks installed with `--require-hashes` match the shipped venvs; SBOMs valid against the CycloneDX 1.6 schema). Not run on GitHub; package check not run on a real build. Record: `PRODUCTION_READINESS.md` and `TESTING_STRATEGY.md`, "Remediation wave, 19 Dec 2026" |

## Next

1. The owner's answer on T-003.
2. T-011 (commands without a model) and T-012 (processing modes): the two largest gaps against the brief that need no outside decision. Note for T-012: "local only" must also cover speech (offline ears and voice) and web tools, or it promises a privacy it does not give; it is not just a filter on the brain list.
3. T-030 and T-032: a live voice session to see each core state and the brain using show_screen. Then T-033 (computer-use view, live transcription).
4. T-014: the live look at the core animation change (see its entry).
5. T-014 (fonts, memory), T-015 (dependency override), T-004 (installer).

## Tasks

### T-000

```text
Task ID: T-000
Priority: P0
Feature: Repository audit
Current status: Verified
Problem identified: The brief asks for an audit with every feature classified and findings ranked.
Implementation: Read the existing audits and status documents, checked their claims against the code where it mattered, ran every suite, started the app once in the smoke profile and measured it.
Files changed: docs/REPOSITORY_AUDIT.md, docs/ARCHITECTURE.md, docs/SECURITY_AUDIT.md, docs/PERFORMANCE_BASELINE.md, docs/IMPROVEMENT_ROADMAP.md, docs/IMPLEMENTATION_STATUS.md (all new)
Tests added: none
Test results: baseline before any change: Node 673 pass / 2 skipped, Python engine 917 OK / 13 skipped, computer sidecar 118 OK, own UI 233 pass, typecheck clean, IPC 294 / 294.
Security impact: none (documents). Ranked list of open risks in SECURITY_AUDIT.md.
Performance impact: none. First measured baseline in PERFORMANCE_BASELINE.md.
Known limitations: the classic bundle was not read (no source). Python dependencies were not audited. Performance is one run on one PC.
Next steps: keep the audit current when a finding closes.
```

### T-001

```text
Task ID: T-001
Priority: P0
Feature: Process lifecycle: no orphaned wake word listener
Current status: Implemented
Problem identified: wake_word_bg.py holds the microphone open and is stopped only by the app's own quit path. The engine and the sidecar already end when the app dies; the wake word listener did not. After a crash or a Task Manager kill it stayed behind, still listening.
Implementation: the app passes its process id (--parent-pid). The listener opens a handle to that process once (Windows) or polls the pid (Linux) every 2 s from a daemon thread; when the parent is gone it stops its recorder child (Linux recorder pipe) and exits. No pid given means no watch, so the script still runs by hand.
Files changed: wake_word_bg.py, electron/main.js (one argument), jarvis-voice/tests/test_wake_kws.py
Tests added: ParentWatch (3 tests): argument parsing and "no pid, no watch"; a killed parent is seen as gone; a real listener process exits with code 0 and its recorder child is gone after its parent is killed.
Test results: test_wake_kws.py 17 tests OK (1 skipped, model-dependent). Smoke boot clean after the change.
Security impact: closes a privacy gap (a hidden process with an open microphone after the app is gone).
Performance impact: one sleeping thread, a check every 2 s.
Known limitations: not checked with the real microphone: turn the wake word on, end Jarvis in Task Manager, confirm the Python process disappears within a few seconds. On Linux a recycled pid could delay the exit (the Windows handle cannot be fooled this way).
Next steps: the live check above; T-016 (give up and tell the user after repeated failures).
```

### T-002

```text
Task ID: T-002
Priority: P0
Feature: Tests make no outside network call by default
Current status: Verified
Problem identified: jarvis-voice/tests/test_ollama_provider.py used the owner's LAN server (192.168.10.249) when JARVIS_OLLAMA_URL was not set, so the suite contacted that address on any PC and in CI, and ran a real model turn when it answered. This was open question 7.
Implementation: the live tests run only when JARVIS_OLLAMA_URL is set and the server answers; with the variable unset they are skipped without any connection attempt.
Files changed: jarvis-voice/tests/test_ollama_provider.py, docs/TESTING_STRATEGY.md, docs/OPEN_QUESTIONS.md, docs/MASTER_IMPLEMENTATION_STATUS.md
Tests added: none (a test-only change)
Test results: with the variable unset: test_ollama_provider.py 19 tests OK, 2 skipped (the live ones). Full Python engine suite with the variable unset: 920 tests OK, 13 skipped.
Security impact: no unintended traffic to a private address from a developer's or CI machine.
Performance impact: the suite no longer waits up to 3 s for an unreachable address at import.
Known limitations: the same address still appears as a plain string in test fixtures and one docstring (no network call).
Next steps: none.
```

### T-003

```text
Task ID: T-003
Priority: P0
Feature: Prompt injection must not reach the shell on default settings
Current status: Blocked
Problem identified: the taint gate (taint.py) asks for approval before a shell command, a write outside Jarvis Data, a background task or a schedule in a turn where the brain read outside content. It runs only when "Ask before irreversible actions" is ON, and that is OFF by default (owner decision of 3 Nov 2026: clear commands run without asking). THREAT_MODEL.md ranks this as the top residual risk.
Implementation: none yet.
Files changed: none
Tests added: none
Test results: n/a
Security impact: the largest open risk in the product.
Performance impact: none expected.
Known limitations: n/a
Next steps: the owner chooses: (a) taint gate on by default, approval for everything else stays off; (b) keep today's behaviour. Option (a) asks only in turns that read a web page, file, screen, clipboard or message, so "open Calculator" stays instant.
```

### T-014

```text
Task ID: T-014
Priority: P1
Feature: Memory and idle cost
Current status: In progress. Part 1 (per-process measurement): Verified. Part 2 (core animation frame rate, own UI): Requires manual testing. Part 3 (bundle fonts locally, memory reductions): Pending.
Problem identified: at rest the app uses 870 to 950 MB (classic UI) against a 350 MB goal. Per process: the own UI uses about 320 MB less than the classic one; the classic UI starts Chromium's video capture and audio services on the home screen. In one run the own UI kept the GPU process at about 30 % of a thread with nothing happening, because Core.tsx redrew its canvas on every display frame in every state.
Implementation: Core.tsx: frameInterval(presence, focused) sets the least time between drawn frames: calm states (ready, offline, error) 30 fps; window not in front 12 fps (calm) or 30 fps (active); active states in a focused window unchanged. Reduced-motion path unchanged.
Files changed: src/renderer/components/Core.tsx, src/renderer/components/Core.test.ts (new), docs/PERFORMANCE_BASELINE.md
Tests added: Core.test.ts (3 tests on frameInterval).
Test results: own UI 236 tests pass (25 files), typecheck clean, build OK. Smoke boots of the own UI with the change: clean.
Security impact: none.
Performance impact: NOT PROVEN. One before / after pair with the window on screen shows GPU 27-33 % to 4-10 % and renderer 12-13 % to 2-5 % of a thread; three further runs had the window covered by other windows, where both builds cost about 0-2 %. All five runs are in PERFORMANCE_BASELINE.md.
Known limitations: the calm core now moves at 30 fps instead of the display rate; nobody has looked at it to judge the look. The classic UI (the default) is not changed by this. No memory was saved yet.
Next steps: the owner (or a session with the app in front on a quiet desktop) compares Task Manager's GPU and renderer rows with and without the change and looks at the idle core; revert the change if there is no gain. Then: find why the classic home screen starts the video capture and audio services; bundle the fonts.
```

### T-030

```text
Task ID: T-030
Priority: P1
Feature: Own UI (src/renderer) as a command centre, first round (interface brief, phases A to C in part)
Current status: Implemented. Launched and looked at in a 1280 x 820 window (offline and starting states). Requires manual testing for: listening, speaking, tool, approval and completed states with a real voice session; the wide three-column layout; the Balanced and Lightweight looks.
Problem identified: the stage showed a core with six presence values taken from the chat state alone, four static readouts, no machine telemetry, no always-visible privacy state, and one visual quality level.
Implementation:
- state/coreState.ts: one pure function gives the core state out of 13 (offline, starting, idle, listening, transcribing, thinking, memory, vision, tool, speaking, approval, completed, error) from the chat state, the running tools and the open approvals. Nothing is timed or invented except the 1.8 s "completed" pulse after a real turn ends.
- components/Core.tsx: canvas core redrawn per state in the brief's palette; reacts to the real microphone and voice levels only; stops when the window is hidden.
- New channel system:metrics (electron/services/system-metrics.js): CPU, memory, disk, battery, network state, the app's own CPU and memory, the app in front (name only, never a title, nothing for private windows). A value the machine cannot give is null and is shown as "Unavailable" (GPU load always; battery on a desktop).
- features/command/: left wing (this PC), right wing (engine, line, model, where processing happens, request, tool, memory, screen reading, tasks, approvals, wake word), a waveform drawn from the live audio levels, privacy flags in the top bar (microphone, screen reading, local or cloud) with a mute button while the microphone is live.
- "Stop all" in the command layer (the existing interrupt), shown while a turn runs.
- Three quality modes (Cinematic, Balanced, Lightweight) in Settings > Interface; default follows the machine's cores and memory; reduced motion still wins.
- The wake word now also starts voice in the own UI.
Files changed: electron/services/system-metrics.js (new), electron/main.js, electron/preload.js, electron/services/awareness-manager.js, docs/IPC_CHANNELS.md, src/renderer: state/coreState.ts, services/quality.ts, hooks/useCoreState.ts, hooks/useSystemMetrics.ts, features/command/* (new), components/Core.tsx, components/TopBar.tsx, features/stage/Stage.tsx, features/approval/ApprovalBanner.tsx, features/settings/InterfaceSection.tsx, app/App.tsx, main.tsx, types/ipc.ts, i18n/en.ts, i18n/bn.ts, styles/app.css
Tests added: tests/node/system-metrics.test.js (7), state/coreState.test.ts (11), features/command/command.test.ts, Core.test.ts rewritten. Panels.test.tsx updated for the wing that replaced the readouts.
Test results: Node 682 tests, 680 pass, 2 skipped. Own UI 256 pass (27 files). Typecheck clean. IPC 295 / 295. Build OK. Python suites not re-run (no Python changed).
Security impact: one new read-only channel on the allowlist, no arguments. It returns no window titles, file names or user content. The privacy flags and the approval state are always on screen.
Performance impact: not a controlled comparison. Two 70 s runs of the own UI, window visible but not in front: renderer 6.5 to 8.6 % of a thread, GPU process 1.6 to 16 %, app total 476 to 663 MB by the app's own metric (earlier own-UI figure: about 550 MB). The metrics poll runs every 2.5 s and stops while the window is hidden.
Known limitations: Canvas 2D, not WebGL (a 3D library is a new heavy dependency and needs the owner). No GPU load, no network throughput. "Transcribing" appears only when the engine reports it. At widths under about 1500 px the wings sit under the core, and the long right wing leaves the core small. The classic UI (still the default) is unchanged.
Next steps: T-031 to T-036; a live voice session to look at every state; a look at the wide layout.
```

### T-031

```text
Task ID: T-031
Priority: P1
Feature: Start-up sequence (own UI)
Current status: Verified. Tests pass; launched and seen in screenshots (rows turning from "Checking" to their answers, then the shell).
Problem identified: the page opened straight onto the shell while its first questions were still out; the brief asks for a start-up sequence that reports real readiness.
Implementation: features/boot/. Seven rows, each bound to an answer the page already asks for: interface, model (voice-beta:get-config), this PC (system:metrics), to-dos, background work, wake word, voice engine (asleep until needed is its normal state). Closes when every row has answered and 1.2 s have passed, on any key or click, or at 6 s (rows still out say "Checking"). Not shown with reduced motion, during first-time setup, or when switched off in Settings > Interface. It sits under the top bar, so the privacy flags stay readable.
Files changed: src/renderer/features/boot/* (new), app/App.tsx, features/settings/InterfaceSection.tsx, i18n/en.ts, i18n/bn.ts, styles/app.css, test/setup.ts
Tests added: features/boot/boot.test.tsx (6).
Test results: own UI 266 pass (29 files, with T-032), typecheck clean, build OK.
Security impact: none. No new channel.
Performance impact: one extra system:metrics call at start. The shell is usable at most 1.2 s later than before when everything answers at once; a key skips it.
Known limitations: the 1.2 s minimum is a reading time, not a measurement. Memory and speech are not rows because the page asks nothing about them at start.
Next steps: none.
```

### T-032

```text
Task ID: T-032
Priority: P1
Feature: Interface commands (own UI)
Current status: Implemented. Typed path: Verified in the running app ("open memory" opened Memory with no message sent and the engine still asleep; "go back" closed it). Tool path (the brain calls show_screen after a spoken or free-form request): Requires manual testing with a live model session.
Problem identified: screens could only be opened by clicking. The brief asks for navigation by voice and by command.
Implementation: services/uiCommands.ts: one typed command ({screen, part}) and a small bus the app shell listens on. Two senders: (1) parseUiCommand: a typed line that is nothing but a command, in English, Banglish or Bangla, runs locally with no model and no network; any other sentence goes to Jarvis as before. (2) A new app tool show_screen, offered to the brain with the other app tools, so spoken requests work through the model. The engine classes it as harmless UI (skill_perms.APP_HARMLESS) and labels it.
Files changed: src/renderer/services/uiCommands.ts (new), services/tools/screen.ts (new), services/tools/registry.ts, services/tools/labels.ts, features/chat/ChatPanel.tsx, app/App.tsx, jarvis-voice/jarvis_voice/skill_perms.py, jarvis-voice/jarvis_voice/agent.py, tests
Tests added: services/uiCommands.test.ts (4); registry and skill-permission tests extended.
Test results: own UI 266 pass (29 files); Python engine 920 OK, 13 skipped; typecheck clean.
Security impact: the tool only changes which of the app's own screens is shown; it reads and changes no data. It is allowed inside skills that declare no permissions, like the other UI-only tools.
Performance impact: none measured; the typed path saves a model call.
Known limitations: spoken commands need the model (speech reaches this page only after the engine has heard it). The typed parser knows a fixed list of words. Context panels that open and close by themselves on events are not built (the approval banner and the Visual Hub already do this for their events).
Next steps: a live session to confirm the brain picks show_screen for "show my memory".
```

### T-033

```text
Task ID: T-033
Priority: P2
Feature: Screen-control view and live transcription (own UI)
Current status: Implemented. Requires manual testing: no live turn with the screen tools or the browser was run in this session (it needs a model call on the owner's key), and whether the speech engine sends words before a sentence is final was not observed.
Problem identified: the engine already sends every tool call with its arguments, result time and outcome, and sends heard words before they are final; the own UI dropped the arguments and timings, merged repeated calls of one tool into one chat line, and ignored non-final transcripts.
Implementation: state/turnSteps.ts keeps every tool call of the running turn (id, tool, the engine's label, where it acts, outcome, time). While a turn uses the screen hands or the browser, the right wing shows these steps (newest seven, numbered from the real count). The target line is read from the call's arguments: a described element or a position, keys pressed, scroll direction, zoom region. Typed text is never shown, only its length; a web address is cut to its host. The command layer shows the words heard so far under the waveform, when the engine sends them.
Files changed: src/renderer/state/turnSteps.ts (new), state/chatMachine.ts, services/voiceSession.ts, types/engine.ts, features/command/ActionTrail.tsx (new), features/stage/Stage.tsx, i18n/en.ts, i18n/bn.ts, styles/app.css
Tests added: state/turnSteps.test.ts (6), features/command/ActionTrail.test.tsx (1).
Test results: own UI 273 pass (31 files), typecheck clean, build OK, smoke boot clean.
Security impact: shows less than the engine sends: no typed text, no full addresses. Nothing new leaves the page.
Performance impact: none measured; at most 80 steps are kept per turn.
Known limitations: the view is for the engine's own screen and browser tools. The separate computer-use sidecar (computer:event, started only by the classic interface's tool) is not shown. No picture of the screen or pointer position is drawn: the engine sends none to the page.
Next steps: one live session with a screen task to look at the panel and the transcript line.
```

### T-034

```text
Task ID: T-034
Priority: P2
Feature: Memory map (own UI)
Current status: Verified for the map: tests pass; opened in the running app with five test memories written to the smoke profile (one pinned), a node clicked, its details shown, the test memories erased afterwards. The replacement arrow was not seen live (covered by tests only).
Problem identified: the Memory page was a list only; the brief asks for a graph of what is remembered.
Implementation: Memory page > View > Map. One group per stored type, a line from each memory to its type, an arrow from a replaced memory to its replacement when both are in the list. Size follows how sure the memory is; pinned, maybe and replaced have their own marks, with a key. The layout is a fixed function of the list. A click or Enter opens the memory beside the map. At most 240 memories are drawn; the page says how many are in the list only.
Files changed: src/renderer/features/memory/map.ts (new), MemoryMap.tsx (new), MemoryPage.tsx, i18n/en.ts, i18n/bn.ts, styles/app.css
Tests added: features/memory/map.test.tsx (3).
Test results: own UI 276 pass (32 files), typecheck clean, build OK.
Security impact: none. Same data and channel as the list.
Performance impact: none measured; one SVG of at most 240 nodes, drawn only while the map is open.
Known limitations: no links by meaning or topic: the store keeps no relation between memories other than type and replacement, and none is invented. Agent network view: not built. The only stored data is the flat list of background tasks (agent, goal, status), which the Background work panel and the right wing already show; a network picture of it would add lines that stand for nothing.
Next steps: if the memory store gains real relations (people, projects, linked evidence), draw those.
```

### T-035

```text
Task ID: T-035
Priority: P2
Feature: GPU and network throughput in the left wing
Current status: GPU name: Verified in the running app ("AMD Radeon(TM) Graphics", with the note that its driver reports no load). GPU load: Implemented, Requires manual testing on a PC whose driver reports it (NVIDIA); covered by unit tests with fakes only. Network throughput: not added.
Problem identified: the wing showed "Unavailable" for the GPU and had no network speed.
Measurements on the development PC (AMD integrated graphics, Windows 11): systeminformation graphics() takes 0.8 to 1.2 s and returns no load for this adapter; networkStats() takes 1.4 to 3.8 s per reading, each one a helper process.
Implementation: system-metrics.js reads the adapter once in the background (a sample never waits for it). The line shows the load where the driver reports one, else the adapter's name. Only a PC that did report a load is asked again, every 15 s. Network throughput was left out: a helper process of 1.4 s or more per reading is too much for a number shown at rest, against the idle-cost goal of T-014.
Files changed: electron/services/system-metrics.js, electron/main.js, src/renderer/types/ipc.ts, features/command/SystemAwareness.tsx, i18n/en.ts, i18n/bn.ts, tests/node/system-metrics.test.js, tools/skill-dev/perms-map.js
Tests added: one test in tests/node/system-metrics.test.js (name, load, no second probe, refresh after the TTL, failing probe).
Test results: Node 683 tests, 681 pass, 2 skipped. Own UI 276 pass. IPC 295 / 295. Typecheck clean. Build OK.
Regression found and fixed here: commit 085b440 (T-032) added show_screen to skill_perms.py but not to its JavaScript copy (tools/skill-dev/perms-map.js), so the Node test "perms-map matches skill_perms.py" failed from that commit until this one. The Node suite had not been re-run for T-032 or T-033.
Security impact: none. The adapter's name is the only new value.
Performance impact: one graphics() call per app start on PCs without a load reading; one every 15 s while the page is visible on PCs with one.
Known limitations: no load on AMD and Intel adapters; no network speed.
Next steps: a cheap throughput source (a native counter read without a helper process) would lift the network limit.
```

### T-037

```text
Task ID: T-037
Priority: P1
Feature: the own UI's home screen rebuilt to the owner's own design (his file J.A.R.V.I.S.html)
Current status: Implemented. Launched and seen at 1280 x 820 with the app offline: orb drawn by WebGL, eight readings round it, the bar, the drawer (Chat, System, Work) and the Visual Hub over the orb. Not seen live: listening, thinking, tool, speaking, approval and error states of the orb, the tool labels beside the satellites, the reply line filling during a turn (they need a model call and a microphone session). The flat fallback without WebGL is covered by the unit tests' environment only (jsdom has no WebGL), not seen in the app.
Problem identified: the owner rejected the command-centre look of T-030 (too crowded, colours and glow, layout, core animation) and supplied his own design.
Implementation: the home is one full-window layer. features/home/orbScene.ts is a TypeScript port of the design's three.js orb, loaded only when WebGL is there (its own bundle chunk); the canvas core of T-030 is the fallback. The orb's colour and speed follow the 13 real core states, its nucleus follows the real audio level, its satellites are the tool calls in flight, its constellation is sized by the stored memory count. Eight gauges curve round it: storage, memory, CPU, power, the app's own use, stored memories, running tools, turns in this conversation; a value this PC does not give is "N/A" with an empty arc. Under the orb: the state word, the user's last words (or the words being heard), the newest reply (three lines), the activity line, and suggestion chips while the conversation is empty. One bar holds the microphone, the text box, send, hang up and "Stop all". The conversation, the system readouts and the work lists moved to a drawer on the right, closed until asked for; its state is kept. The Visual Hub opens over the orb. The privacy flags stay in the top bar at all times.
Left out of the design on purpose: its invented orb labels ("pwr 98%", "200 OK" and similar) are replaced by plain hex and binary glyphs; "Link Mb/s", "Latency", "JS heap" and "Render fps" gauges are replaced by readings the app really has; fonts are not fetched from the network (Orbitron is shipped with the app from @fontsource/orbitron, owner approved 8 Dec 2026); the Full / Focus / Ambient modes are not built; sounds and the command launcher came after, see T-036.
New dependency (owner approved 8 Dec 2026): three 0.170.0 and @types/three, dev dependencies, bundled by Vite. Licence notes in THIRD_PARTY_NOTICES.md section 2a.
Files changed: src/renderer/features/home/ (orbScene.ts, OrbLayer.tsx, Hud.tsx, gauges.ts, home.test.ts), features/stage/Stage.tsx, app/App.tsx, components/Core.tsx, components/TopBar.tsx, features/chat/ChatPanel.tsx, features/command/SystemAwareness.tsx, features/visual/VisualHub.tsx, services/quality.ts, styles/app.css, i18n/en.ts, i18n/bn.ts, test/setup.ts, package.json, pnpm-lock.yaml
Tests added: home.test.ts (6 tests: gauges with and without readings, arc layout, the words of the turn).
Test results: Node 683 tests, 681 pass, 2 skipped. Own UI 282 pass (33 files). IPC 295 / 295. Typecheck clean. Build OK.
Security impact: none. No new IPC channel; the home reads system:metrics and memory:status, as before.
Performance impact: not measured. The orb chunk is 543 kB (138 kB gzip) and is fetched from disk only when WebGL is there. GPU and CPU cost of the orb at rest against the T-030 canvas core has not been measured; the quality levels (Settings > Interface) lower pixel ratio, bloom and particle counts.
Known limitations: seen at one window size only; the drawer covers 400 px and the home narrows beside it; no keyboard shortcut opens the drawer; the Ultron orb's own licence text is not in this repository (see the notices file).
Next steps: measure the orb's idle cost; a live session to see the other states; owner's answer on sounds and modes (T-036).
```

### T-036 (sounds and launcher)

```text
Task ID: T-036
Priority: P3
Feature: interface sounds and the command launcher of the owner's design (asked for by the owner on 8 Dec 2026)
Current status: Implemented. Launcher: opened with Ctrl + K in the running app, 23 commands listed, "sounds" typed, the first row run, launcher closed and the setting stored. Sounds: the code path ran in the app without error, but the smoke run has nobody listening, so the tones themselves were NOT heard. Requires manual testing by ear.
Implementation: services/sfx.ts makes short tones in the page with Web Audio (no sound files; the notes are the design's own). Off by default; switched on in Settings > Interface or from the launcher; kept in local storage. Tones mark real events only: microphone opening, a tool call starting, a finished turn, a question waiting for approval, an error. features/launcher/Launcher.tsx is a dialog with a filter box and a list: home, the eight pages, Settings, the three drawer tabs, start or stop voice, speak replies on or off, Stop all, sounds on or off, the four visual-quality choices, new conversation, classic interface. Ctrl + K or the search button in the top bar opens it; arrows, Enter and Esc work.
Left out: the design's timer tone (the app has no timers in this UI), "Reset orb view", and the Full / Focus / Ambient modes.
Files changed: src/renderer/services/sfx.ts, features/launcher/Launcher.tsx, features/launcher/launcher.test.tsx, app/App.tsx, features/settings/InterfaceSection.tsx, styles/app.css, i18n/en.ts, i18n/bn.ts
Tests added: launcher.test.tsx (5 tests: filter, keyboard run, no match and Escape, sounds off by default, which state changes have a tone).
Test results: Own UI 287 pass (34 files). Typecheck clean. Build OK. Node, IPC and Python suites not re-run (only renderer code changed).
Security impact: none. Every launcher command calls a control the interface already had.
Performance impact: none at rest; an audio context is made on the first tone only.
Known limitations: one fixed volume; no per-event choice.
```

### T-038

```text
Task ID: T-038
Priority: P1
Feature: home screen fixes from the owner's screenshots, and a new start-up picture (owner's idea, 8 Dec 2026)
Current status: Implemented. Seen in the running app offline at 1280 x 820 and 1872 x 1080: the start-up from scattered points to the whole orb, the top bar inside its space, the orb's glow in the starting and thinking states. Not seen: the orb with a live microphone level (the washed-out case in the owner's screenshot); the change there is by calculation only. Requires manual testing with voice on.
Problems found in the owner's screenshots: (1) with the microphone open the orb was washed out to white; (2) at 1872 px the top bar ran under the window buttons and "To-dos" wrapped; (3) the reply line began in the middle of a word and showed a voice direction the model wrote ("[composed]"); (4) "1 turns"; (5) the interrupt and Stop-all buttons looked the same; (6) a square focus box inside the round bar; (7) the start-up list read as generic.
Implementation: (1) the audio level now rises smoothly into the nucleus and is capped at 0.6 (was 1.4), the glow is lower, and the listening shades stay under white. (2) nothing in the bar wraps or shrinks; page names show above 1800 px, the date above 2100 px, the Preview tag and the "Classic interface" words above 1560 px. (3) the reply line drops bracketed voice directions and a cut reply starts at a word; the conversation in the drawer is unchanged. (4) singular. (5) Stop all is an octagon. (6) the bar's border shows focus. (7) the start-up is the orb itself: its points lie scattered across the window and gather onto the orb's lines as the real checks answer (the share answered drives it, then it completes), and the lines come up over them. The overlay keeps one thin bar as full as that share, names any check that got no answer, and holds the full list for screen readers. With reduced motion, or the start-up switched off, the orb is simply whole.
Asked for and taken back by the owner in the same session: blue as the default colour. The colours are as before.
Files changed: src/renderer/features/home/orbScene.ts, OrbLayer.tsx, home.test.ts, features/stage/Stage.tsx, features/boot/BootSequence.tsx, app/App.tsx, styles/app.css, i18n/en.ts, i18n/bn.ts
Tests added: one in home.test.ts (voice directions left out, cut at a word).
Test results: Own UI 288 pass (34 files). Typecheck clean. Build OK. Node, IPC and Python suites not re-run (only renderer code changed).
Security impact: none.
Performance impact: not measured. The swarm is one draw call (2,000 to 9,000 points by quality level) and is hidden once the orb is whole.
Known limitations: the start-up takes about 2.4 s on a PC whose checks answer at once; the washed-out case still needs the owner's eye with a live microphone.
```

### T-039

```text
Task ID: T-039
Priority: P2
Feature: the floating window in the new interface (asked for by the owner, 8 Dec 2026)
Current status: Implemented. Seen: the resting notch in the real floating window on the desktop (smoke profile, floating switched on, main window minimised, then switched off again); the open notch, the menu, and the listening and thinking looks in a browser render of the built page with a stand-in for the main process. NOT seen in the real window: opening under the pointer, the menu, clicks passing through the empty part, and every command (microphone, stop, push-to-talk, listen mode, wallpaper switch, turn off). Requires manual testing.
Problem identified: with the new interface in use, the floating window still loaded the classic page, and the new interface never told the main process it was ready, so the floating window could not appear on minimise and its buttons reached nothing.
Implementation: the floating window's page is now chosen like the info and browser windows (main.js loadPage: the new interface's page when that interface is in use). src/renderer/features/presence holds the page (a notch at the top of the screen: a slim tab with the state at rest; under the pointer or while Jarvis is busy it opens to the core, the state, microphone, stop, "open Jarvis" and a menu with Conversation / Push-to-talk, Living wallpaper, Voice settings, Turn off floating) and the main window's side (ready signal, a snapshot of the real state on every change, real audio levels while wanted, and the commands). One new command, 'listen' (conversation or push-to-talk), is checked in desktop-presence.js. Settings > Interface has a "Float on the desktop when minimised" switch.
Left out: the classic window's "New | Classic" voice switch (the new interface has one voice engine) and its "Listen" mode.
Files changed: electron/main.js, electron/services/desktop-presence.js, src/renderer/features/presence/ (protocol.ts, usePresenceHost.ts, PresenceOverlay.tsx, presence.test.tsx), features/windows/route.ts, main.tsx, app/App.tsx, features/settings/InterfaceSection.tsx, types/ipc.ts, styles/app.css, i18n/en.ts, i18n/bn.ts
Tests added: presence.test.tsx (6 tests: route, state and commands, pointer reporting, menu, push-to-talk, the snapshot).
Test results: Own UI 294 pass (35 files). Node 683 tests, 681 pass, 2 skipped. IPC 295 / 295. Typecheck clean. Build OK.
Security impact: no new channel. The new command carries one of two fixed words and is checked in the main process; it comes only from the floating window and goes only to the main window.
Performance impact: audio levels are sent 20 times a second only while the main process asks for them (floating on screen).
Known limitations: the living wallpaper window is still the classic page and now receives the new interface's snapshot, whose fields differ; how it behaves with the new interface as host was not tested. With the main window minimised the levels may arrive slowly (timers of a minimised window run slower). Switching the interface while the floating window exists keeps its old page until it is made again.
```

### T-040

```text
Task ID: T-040
Priority: P1
Feature: everything the classic interface had, in the new interface (asked for by the owner, 8 Dec 2026)
Current status: In progress. Round 1 is implemented.
How the gap was found: the classic interface was run in the smoke profile and the text and controls of each of its nine Settings tabs were read from the page; the channels in the preload allowlist that the new interface never calls were listed (197 of 295, most of them used by the classic voice engine inside the page, not by a control).
Round 1 (done): Settings > AI brain: thinking level (low / medium / high). Settings > Voice: wake word switch, stay quiet switch, microphone and speaker choice with a test each (kept in the page; an unplugged device falls back to the system default; a change during a conversation swaps the microphone track and the speaker), the reminders the engine holds (read only, as in classic). New sections: Profile (full name, location, profession; other keys of the profile file are kept), Jarvis Remote (code to scan, address, what the phone can do; needs the account), About (version, export diagnostics).
Round 2 (done): Settings > Gesture control: start and stop, live state from the main process, the reason when it cannot start, reach and scroll direction (2 tests; own UI then 311 pass). Seen in the app in its off state; not started with a camera from this screen.
Round 3 (done): Settings > About: feedback (stars and words) through the app's own /__api/submit-feedback route (2 tests; own UI then 313 pass). In the app the route answered the new page (an empty form was refused by the main process, so nothing was sent); a real send was not made.
Round 4 (done, 8 Dec 2026): Memory page: Files (the memory notes kept as files: read, change, delete after asking, open the folder) and Photos (the picture album: add a JPG or PNG with a title and story, look at one, forget one after asking). Typed messages: attach files with the plus button or paste a picture; pictures are copied to the app's attachments folder, other files keep their path, and the message carries the block the engine reads. Double clap (Settings > Voice, off by default): two sharp sounds 160 to 650 ms apart start a voice conversation; the microphone is open only while it is on and no conversation runs, and the privacy strip reads "Mic: claps only". Guided tour (Settings > About and the launcher): seven stops, each pointing at a real control. Own UI then 330 pass (41 files).

Date and time fields (done, 8 Dec 2026): the To-dos due date and time, and the quiet hours in Settings > Notifications, no longer open the system's own pickers. They are a typed field (YYYY-MM-DD, HH:MM) with a calendar or an hour and minute list drawn by the app, in the app's colours, with keyboard use (arrows, Page Up/Down, Escape). Seen in the app: the calendar and the time list on the To-dos page. Not looked at in the app: keyboard use, and the quiet-hours fields.

Start-up animation (done, 8 Dec 2026): the orb now follows the share of answered checks like a damped spring (no steps), each point eases in and out of its flight and glints on the way, the orb settles a touch past its size, and one ring goes out with a brief glow when it closes. Below it: the words "Starting Jarvis", one mark per check lit by that check's own answer, a bar, and the count of answers. The sequence fades out instead of vanishing and the home's readings, words and bar rise in one after the other. Seen in the app: the scattered points with the marks and bar, and the finished home. Not judged: how smooth it feels in motion (only still frames were looked at).
Seen in the app (smoke profile, offline): Files and Photos empty, the attach button on the home bar, the tour's stops. Not verified: a real picture added and opened; a file attached and read by the brain in a live conversation; double clap with real claps (the detector is tested on made-up levels only, so its thresholds may need tuning by hand); the privacy flag while clap listening.
Still missing, and why (owner's decision needed): Awareness (in the classic interface the page itself decides when to speak, with its own prompts; the new interface has no such loop, and building one means choosing what it watches and when it may talk); camera choice and test (nothing in the new interface uses a camera: the engine has no camera tool, and the camera served the classic voice lane and face recognition inside the classic page); "remember my face" (needs the classic page's face model code); the classic voice lane (the older voice engine that runs inside the classic page); theme switch (what the classic button changes was not established); "What's new" (no release notes exist for the new interface).
Not to be started without the owner (shelved earlier): automatic updates, Subscription / billing / Jarvis Cloud, Support contact, tutorial video, community channel.
Files changed: src/renderer/services/audioDevices.ts (new), services/micManager.ts, services/voiceSession.ts, hooks/useCoreState.ts, features/onboarding/MicCheck.tsx, features/settings/ (AudioGroup.tsx, RemindersGroup.tsx, ProfileSection.tsx, PhoneSection.tsx, AboutSection.tsx new; BrainSection.tsx, VoiceSection.tsx, SettingsView.tsx, settings.test.tsx), types/ipc.ts, i18n/en.ts, i18n/bn.ts, styles/app.css.
Tests added: features/settings/parity.test.tsx (13 tests: each new control calls its real channel, refusals are shown, profile keeps unknown keys, device choice and the unplugged fallback).
Test results: Own UI 307 pass (36 files). Typecheck clean. Build OK. Node, Python and IPC suites not re-run (no main-process or engine code changed; no new channel).
Verified in the app (smoke profile, offline): the Voice section with both device lists filled from this PC, the wake word and stay quiet switches, the empty reminders list, Jarvis Remote signed out.
Not verified: changing the microphone or speaker during a live conversation; the speaker test tone by ear; Jarvis Remote signed in (code and address); a real diagnostics export from this screen; the wake word switch starting the listener.
Design pass (owner, 8 Dec 2026, from a To-dos screenshot): empty places on Notes, Skills, Memory and To-dos now show a mark and one line (components/Blank.tsx); To-dos and Status sit in one centred column; the add form is larger and has Today / Tomorrow buttons (features/todos/quick.test.tsx, 2 tests; own UI then 309 pass, 37 files). Seen in the app at 1872 x 1080.
Security impact: no new channel; every call was already in the allowlist. The device ids stay in the page's local storage.
Known limitations: the wake word's extra name cannot be edited here (the main process has no channel to read it back).
```

### IN-01 to IN-03 (remediation plan, P1 intelligence, 19 Dec 2026)

```text
Task ID: IN-01 (commands without a model), IN-02 (verified completion), IN-03 (task-aware routing)
Priority: P1
Current status: Implemented and tested. Not verified live (no model session, no real lock).

IN-01 — simple commands without a model
Root cause: the plan asked for a fixed table matched before any model call. That path already
existed (plan S1 / D13): src/renderer/services/quickCommands.ts matches a whole line (English,
Banglish, Bangla; exact patterns only), electron/services/quick-actions.js does it from fixed
lists, and the engine offers every short spoken line to it first (agent_service.py `_quick`,
tools/quick.ts). Volume, media keys, a known site or app, time and date were covered; locking the
screen was not. No second (Python) matcher was written: it would duplicate this one.
Change: "lock the screen / my pc / computer / laptop", "screen lock koro", "laptop ta lock kore
dao", "স্ক্রিন লক করো", "কম্পিউটার লক করে দাও" → action `lock`. Windows runs
rundll32.exe user32.dll,LockWorkStation; Linux runs loginctl lock-session, then xdg-screensaver
lock; macOS answers `unsupported` (said plainly). The helper must exit cleanly (its own receipt);
the reply says "Locking the screen." (asked), not "locked". "lock" alone, "lock jarvis", "unlock
the screen", "how do I lock the screen" go to Jarvis as before. Nothing runs while Jarvis is locked.
A site is now answered "Opening YouTube in your browser." (handed to the browser, not seen loaded);
an app still "Opened Notepad." (the OS started the process).
Files: src/renderer/services/quickCommands.ts, quickReply.ts, quickCommands.test.ts,
electron/services/quick-actions.js, tests/node/quick-actions.test.js, src/renderer/types/ipc.ts
(one action added to `quick:run`), src/renderer/i18n/en.ts and bn.ts (4 keys each).

IN-02 — verified completion
Root cause: honesty.py held back a claim of done work ("I've saved it", "opened", "sent") until a
matching tool ran, but any matching tool that came back without an error made the claim true:
a Write the CLI reported as done, a command moved to the background (only started), an app tool
that only handed a link to the browser.
Change: jarvis_voice/verify_done.py checks the call when its result comes back. Write: the file
is there and holds what was written (line endings, BOM, UTF-16, curly quotes and spacing are no
difference; files over 2 MB by existence and size). Edit / MultiEdit: the new text is in the file
(a replace_all removal: the old text is gone). NotebookEdit: the file exists. A shell command moved
to the background (for the kinds its text could be doing), a command that launches a program, file
or link ("opened" only), and an app tool whose result has `checked: false`, are "asked". Everything else
keeps the tool's own receipt (as before). Seen or receipt → the claim is said; missing → the claim
stays held and the existing honest line is said ("I couldn't save that just now"); asked → the
claim is replaced at turn end by honesty.asked_line ("I've asked for it to open, but I can't
confirm yet that it did"), in the claim's script (English, Banglish, Bangla). The brain also gets
a short engine note through the PostToolUse hook: what was seen (files outside the memory folder),
that it was only asked, or that it was not found. The PostToolUse hook is now always registered
(before: only with undo on).
Files: jarvis_voice/verify_done.py (new), honesty.py (asked state and lines), agent_voice.py
(`_check_call`, `_claims_checked`, asked line at turn end), agent_stream.py (one call), agent_gate.py
(call kept per tool id, background move noted, `_done_context`, `checked: false` from app tools),
agent.py (two dicts, the hook always on, one import). Tests: tests/test_verify_done.py (20 new),
test_honesty.py (the save test now writes the file it claims), test_cov_agent_gate.py and
test_cov2_agent_tools.py (the hook now answers with what it saw instead of {}).

IN-03 — task-aware routing
Root cause: brain_ladder.route() ordered the user's brains by kind of work and provider health
only; no privacy, and the ladder's own rests were ignored.
Change: route(kind, settings, health, *, local_only=None, now=None). Local-only (the argument, else
Settings.local_only from local_only.py): only local brains (`is_local` = local_only.brain_problem
says nothing: the user's Ollama on this PC or its LAN), in the user's order; none when there is
none — never a cloud brain as a last resort, and Jarvis Cloud gives none. Availability: a rung resting after a quota
or reach failure is skipped like an open circuit (read without changing state). The user's choice
and fallback order are kept; everything else as before.
Files: jarvis_voice/brain_ladder.py (`is_local`, `route`). Tests: tests/test_route.py (5 new).

Tests run (this PC, Windows 11, 19 Dec 2026):
  engine  test_verify_done 20 OK · test_route 18 OK · test_honesty 21 OK · test_cov*agent* 334
          (4 undo-hook expectations updated, then OK) · lean, tasks, undo, quick commands, speak
          first, hardening, SA fixes, promises: all OK. Whole engine (node tools/run-py-tests.js
          voice) before the 4 updates: 2973 run, 6 failures = those 4 + test_diarize real-model
          timeout + test_offline_voice round trip; the round trip passes alone (load), the diarize
          real-model test also fails alone (timeout; diarize.py not touched here).
  node    tests/node/quick-actions.test.js 8 pass
  ui      quickCommands, tools/quick, i18n: 77 pass · pnpm ui:test 1622 of 1623 (a Notes and a
          People test timed out at 5 s under load; both pass alone, 47 of 47) · tsc clean
  ipc     node tools/check-ipc.js: allowlist 305 · handled 305 · owed 0 · unreachable 0
Hand checks needed: "lock the screen" typed and spoken on Windows, Ubuntu (GNOME) and KDE; a
live model turn that writes a file (the note and the said line), a background command claimed as
done (said as asked), local-only routing with the owner's LAN Ollama.
Repair after the independent check (19 Dec 2026, same day; 7 findings, 6 in this area, all reproduced):
  1 (high) `checked: false` never reached the engine: the renderer posted {id, ok, text, image}
    only and bridge.ToolBridge.resolve rebuilt {ok, text, image}. Fixed end to end: ToolResult
    gains `checked?: boolean` (src/renderer/services/tools/types.ts), engine.toolResult sends
    `checked: false` (nothing added otherwise), voiceSession.runTool passes result.checked, and
    resolve keeps an explicit false only. play_media now sets it (media:play hands the link to
    shell.openExternal and cannot see the page) and its text says "Handed X to their browser to
    open." Tests: the engine test now goes through a real ToolBridge; a resolve test (only an
    explicit false is kept); ipc.test.ts (the field sent only when false); registry.test.ts
    (play_media result).
  2 (medium) a background command in the same turn turned a failed check ("I couldn't save
    that") into "I've started saving that". Fixed: ClaimGuard.tool_missing records kinds a check
    did not find; a held claim with any missing kind is never said as asked.
  3 (medium) Start-Process / start <url> / xdg-open / Invoke-Item / explorer / gio open / open /
    cmd /c start were said as "opened" on the exit code. Fixed: such a command is ASKED for the
    "opened" kind only (no window check exists yet); its other kinds keep the receipt
    (Check.also_true). "npm start" and other commands are unchanged.
  4 (low) an unrelated background command (npm run build) made any claim "asked". Fixed: a
    background command is asked only for the kinds its own text could be doing
    (verify_done.shell_kinds: a launcher → opened; Send-MailMessage, sendmail, curl POST → sent;
    schtasks, crontab → reminder; a redirect or file cmdlet → memory/to-do/reminder; Remove-Item,
    rm → forgot). Any other claim gets the honest line. Loose first values.
  5 (low) a Git Bash path (/c/Users/...) was read as C:\c\Users\... and reported missing. Fixed:
    the path in the tool's own answer (`filePath`) is preferred; on Windows /x/... maps to X:/...;
    a path with no drive (or relative) keeps the tool's word (receipt), never "missing".
  6 (low) the asked mark counted anywhere in any tool's output. Fixed: only on Jarvis's app tools
    (mcp__jarvis__) and only as the engine's closing note at the very end of the result.
  7 (outside this area) tools/perf/measure.js fails tests/node/platform-guard.test.js: not a file
    of this area; left for the perf / baseline owner (noted here so it is seen before merge).
  Files: verify_done.py, honesty.py, agent_voice.py, bridge.py, tests/test_verify_done.py (31
  tests now), src/renderer/services/tools/types.ts, tools/media.ts, engine.ts, voiceSession.ts
  (one argument), ipc.test.ts, tools/registry.test.ts.
  Tests after the repair (this PC, Windows 11, 19 Dec 2026): test_verify_done 31 OK ·
  test_honesty 21 OK · test_route 18 OK · test_cov*agent* 334 OK · undo 65 OK (2 skipped) · lean
  164 OK (3 skipped) · promises, guards_agent, quick_commands, speak_first, bridge: OK · whole
  engine (node tools/run-py-tests.js voice): Ran 3034 tests, OK (skipped=34) · vitest ipc.test,
  tools/*: 9 files, 68 pass · pnpm ui:test 1623 of 1624 (signin.test.tsx "first-run setup comes
  next" failed in the full run; passes alone, 19 of 19) · tsc clean · check-ipc: owed 0 ·
  unreachable 0.
Limits: a foreground command's success is still taken on its word (exit status), except that a
command that launches something is "asked" for "opened"; a window opened by a command is not
looked for (window tools are another team's work, this wave); play_media is the only app tool
that sets `checked: false` so far (other hand-on tools can set it the same way); a background
command's kinds are judged from its text (heuristic); an asked line replaces the whole held
message, as the honest line already does. Background tasks
(tasks/runner.py) fall back to the main brain's route when route() returns nothing; today
local_only.apply already refuses a config whose main brain is not local, so that fallback stays
local, but runner.py does not check it itself (not changed here). Speed: one more hook call per tool (in-process); the file check reads at most 2 MB once;
not measured.
Security: no gate changed; nothing more is allowed. The check reads only the file the tool just
wrote, on this PC; the note names the file and its size, never its content.
```

## Runs

| Date | Commit | Suite | Result |
|---|---|---|---|
| 8 Dec 2026 | `f1226bc` (before changes) | Node · Python engine · computer · own UI · typecheck · IPC | 673 pass, 2 skipped · 917 OK, 13 skipped · 118 OK · 233 pass · clean · 294 / 294 |
| 8 Dec 2026 | `f1226bc` + T-001, T-002 | smoke boot (`jarvis-smoke` profile) | clean; all service probes answered |
| 8 Dec 2026 | `f1226bc` + T-001, T-002 | Python engine (no variable set) · Node · IPC | 920 OK, 13 skipped · 673 pass, 2 skipped · 294 / 294. Computer sidecar and own UI not re-run (their code did not change) |
| 8 Dec 2026 | `941cb0e` + T-014 | own UI · typecheck · build | 236 pass (25 files) · clean · OK |
| 8 Dec 2026 | `2c0b7cf` + T-030 | Node · own UI · typecheck · IPC · build · smoke boot (own UI) | 680 pass, 2 skipped · 256 pass (27 files) · clean · 295 / 295 · OK · booted, `system:metrics` answered with real values, screenshots taken. Python suites not re-run |
| 8 Dec 2026 | `e01cb30` + T-031, T-032 | own UI · typecheck · Python engine · build · smoke boots (own UI) | 266 pass (29 files) · clean · 920 OK, 13 skipped · OK · start-up rows and typed commands seen working. Node suite not re-run (no Node code changed) |
| 8 Dec 2026 | `085b440` + T-033 | own UI · typecheck · build · smoke boot (own UI) | 273 pass (31 files) · clean · OK · clean |
| 8 Dec 2026 | `e13af82` + T-034 | own UI · typecheck · build · smoke boot (own UI, memory map) | 276 pass (32 files) · clean · OK · map seen with 5 test memories |
| 8 Dec 2026 | `485b75b` + T-035 | Node · own UI · typecheck · IPC · build · smoke boot (own UI) | 681 pass, 2 skipped · 276 pass (32 files) · clean · 295 / 295 · OK · GPU name shown. At `085b440` to `485b75b` one Node test failed (perms-map copy), fixed here |
| 8 Dec 2026 | `08d9426` + T-037 | Node · own UI · typecheck · IPC · build · smoke boot (own UI) | 681 pass, 2 skipped · 282 pass (33 files) · clean · 295 / 295 · OK · home, drawer and Visual Hub seen offline at 1280 x 820. Python suites not re-run (no Python changed) |
| 8 Dec 2026 | `da1c908` + T-036 (sounds, launcher) | own UI · typecheck · build · smoke boot (own UI) | 287 pass (34 files) · clean · OK · launcher opened by Ctrl + K and a command run; tones not heard |
| 8 Dec 2026 | `f1b3258` + T-038 | own UI · typecheck · build · smoke boots (own UI, 1280 x 820 and 1872 x 1080) | 288 pass (34 files) · clean · OK · start-up gathering, top bar and glow seen |
| 8 Dec 2026 | `d8f4df1` + T-039 | Node · own UI · typecheck · IPC · build · smoke boot (own UI, floating on) | 681 pass, 2 skipped · 294 pass (35 files) · clean · 295 / 295 · OK · floating window loaded the new page and its resting notch was seen |
| 8 Dec 2026 | `4b52649` + T-040 round 1 | own UI · typecheck · build · smoke boot (own UI) | 307 pass (36 files) · clean · OK · the new Settings sections seen. Node, Python and IPC suites not re-run (no main-process or engine code changed) |
| 8 Dec 2026 | `594d601` + T-040 design pass | own UI · typecheck · build · smoke boot (own UI, 1872 x 1080) | 309 pass (37 files) · clean · OK · To-dos, Notes seen |
| 8 Dec 2026 | `3123be0` + T-040 round 2 | own UI · typecheck · build · smoke boot (own UI) | 311 pass (37 files) · clean · OK · Gesture control section seen (off) |
| 8 Dec 2026 | `bb8ef46` + T-040 round 3 | own UI · typecheck · build · smoke boot (own UI) | 313 pass (37 files) · clean · OK · About with the feedback form seen; the route refused an empty form |
| 8 Dec 2026 | `4b8b74f` + T-040 round 4 | own UI · typecheck · build · IPC · smoke boots (own UI) | 330 pass (41 files) · clean · OK · 295 / 295 · Memory Files and Photos, attach button and the tour seen. Node and Python suites not re-run (no main-process or engine code changed) |
| 8 Dec 2026 | `bb32d35` + date and time fields | own UI · typecheck · build · smoke boots (own UI) | 335 pass (42 files) · clean · OK · calendar and time list seen on To-dos |
| 8 Dec 2026 | `fd5c1c9` + start-up animation | own UI · typecheck · build · smoke boots (own UI) | 336 pass (42 files) · clean · OK · start-up frames seen |
| 8 Dec 2026 | `8a1189c` audit fixes | Node · engine · own UI · typecheck · IPC · build | 697 pass, 2 skipped · 933 OK, 13 skipped · 360 pass (44 files) · clean · 295 / 295 · OK. Not looked at in the running app |
| 8 Dec 2026 | `fb411ac` T-040 round 5 (themes, profile panel, Awareness, Explore, gesture switch, living wallpaper) | own UI · typecheck · build · smoke boots (own UI) | 445 pass, 1 skipped (52 files) · clean · OK · theme menu and Cyberpunk, profile panel, Awareness pop-up, Explore card and the top bar at 1280 seen. Wallpaper behind the icons, gesture with a camera, narration audio and the Thoughts page not seen |
| 8 Dec 2026 | `9ed0260` T-040 round 6 (feedback, billing, characters, key checks, model picker, chat and Visual Hub tools, faces) | Node · own UI · typecheck · IPC · build · smoke boots (own UI) | 697 pass, 2 skipped · 657 pass (71 files) · clean · 295 / 295 · OK · billing and feedback dialogs, character page, Logs tab, AI keys, AI brain, Voice and World seen. Real keys, real model lists, a real camera and a sent feedback not tried |
| 9 Dec 2026 | T-040 round 7 (Face Lock switched on with `@mediapipe/tasks-vision` 0.10.35, new / classic voice switch, feedback voice notes behind an owner flag, top bar that measures itself, orb framed above the words) | Node · own UI · typecheck · IPC · build · smoke boots (own UI at 1872 x 1080, 1600 x 900, 1280 x 820, 1100 x 700) | 711 pass, 2 skipped · 720 pass (76 files) · clean · 295 / 295 · OK · at all four sizes the top bar ends before the window buttons with no overlap, and the ring, the words and the command bar do not cross. Face mesh and SFace ran headless on a drawn pattern; a real camera and face, a real work-desk job and a stored voice note (needs `supabase/feedback-voice.sql` run by the owner) not tried. Engine suite not re-run (no engine code changed since `8a1189c`) |
| 9 Dec 2026 | T-040 round 8 (design audit of every page at 1872 x 1080, 1280 x 820, 1100 x 700 in three themes and Bangla; multi-monitor: window place kept per screen, side windows on Jarvis's screen, wallpaper with mixed scale, gesture after a display change; computer control and the screenshot tool on every monitor with a sign on each screen being read, private windows blacked out or refused, stop corners that really catch the pointer, lock stops a running job) | Node · own UI · typecheck · IPC · build · engine · jarvis-computer · smoke boots (own UI at 1872 x 1080 and 1100 x 700) | 768 pass, 2 skipped · 734 pass (78 files) · clean · 295 / 295 · OK · 957 OK, 13 skipped · 129 OK · no overlap, top bar inside its limit at both sizes | Not run live: the on-screen sign, computer control on the second monitor, mixed-scale monitors, Face Lock lock screen. |
| 9 Dec 2026 | T-040 round 9 (design by eye at 1872 x 1032 plus 1280 x 820 and 1100 x 700, four themes and Bangla, with a cross-page role table; sign-out shown in the profile header; new: routines, page watch, daily brief, situation reminders, memories-used chip, Bangla-English interpreter, one-photo camera look, show-me-how pointer, click by control name) | Node · own UI · typecheck · IPC · build · engine · jarvis-computer · smoke boots (own UI at 1872 x 1032) | 816 pass, 2 skipped · 793 pass (81 files) · clean · 304 / 304 · OK · 999 OK, 13 skipped · 136 OK · Routines page and home seen | Not run live: a routine on a real brain, notifications and phone push, page fetch, reminders firing, interpreter speech, camera photo, pointer overlay, UIA clicks. |
| 9 Dec 2026 | T-040 round 10 (owner approved B2 and B5; sign-in required before the new UI opens; ports from the owner's own repos zoya, ERIX, ai-os and red-hawk: misheard-speech guard, unkept-promise and garbled-speech guards, spare Gemini key, web-agent ask-before-submit and page redaction, hash-chained security log, follow-ups after events, learning from dismissed suggestions, timed quiet, routine circuit breaker, reminder loop safety; Word / Excel / PowerPoint files; Gmail / Google Calendar and Outlook / Microsoft 365 with the user's own OAuth client; fixes from the owner's two-monitor screenshot: stuck Done state, wallpaper edges, notch light) | Node · own UI · typecheck · IPC · build · engine · jarvis-computer | 946 pass, 2 skipped · 876 pass (88 files) · clean · 325 / 325 · OK · 1127 OK, 13 skipped · 136 OK | Not run live: real Google / Microsoft sign-in and mail, real account sign-in screen round trip, Office files made by a real brain, web-agent approval banner on a real site, follow-up notifications, the wallpaper edge fix on the owner's desktop. |
| 9 Dec 2026 | T-040 round 11 (mail extras: free time across calendars in local time, meeting prep, reply follow-ups, mail snooze, VIP sender alerts off by default; My documents meaning search over folders the user picks, local index, remote embedder only with an explicit yes; lessons from failures; one view switch on every page; Bangla taglines for built-in characters; fixed character name hint, Erase completely wrap, dialog close alignment, sign-in button sizes; background jobs wait while signed out) | Node · own UI · typecheck · IPC · build · engine · jarvis-computer | 995 pass, 2 skipped · 919 pass (92 files) · clean · 339 / 339 · OK · 1152 OK, 13 skipped · 136 OK | Not run live: Gmail / Graph queries for follow-ups and VIP mail, real notifications, the folder picker and indexing with a real Ollama, lessons changing a real brain's choices. |
| 9 Dec 2026 | T-040 round 12, the last feature round before the consolidation plan (owner approved the whole B list: B1 user-added MCP connectors with per-connector ask / reads / all; B3 read-only .ics calendar links and files; B4 Home Assistant on the user's network, risky kinds always ask; B6 image making with the user's Gemini key, AI-generated label, no photoreal real people; B7 meeting notes with consent card, mic plus system sound, stops on lock; B8 nine more online speech languages; B9 the user's own signed-in Chrome through a paired local extension, tabs handed over by the user, allowlisted sites, buy / send / sign-in always ask; B10 Windows notification reader, off by default, nothing stored; Show saved key with confirm, 20 s and clipboard clear; voice-note Supabase SQL with own-folder policy; no daily cap on Write my brief) | Node · own UI · typecheck · IPC · build · engine · jarvis-computer | 1142 pass, 2 skipped · 1010 pass (99 files) · clean · 382 / 382 · OK · 1249 OK, 13 skipped · 136 OK | Not run live: any real MCP server, Home Assistant, Chrome extension, Supabase SQL, image model, meeting capture or system sound, notification database on a later Windows build, added languages in a live session. |
