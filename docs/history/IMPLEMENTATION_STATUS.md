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
| T-003 | P0 | Taint gate on by default | Implemented 9 Dec 2026 (owner decision, SA-02); engine tests pass; this row said "Blocked" until 19 Dec 2026 |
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
| T-041 | P0 | Desktop agent Phase 0: fresh baseline on `edb84bb`, stale docs fixed (`DESKTOP_AGENT_PLAN.md` 2.4) | Implemented (baseline and wave-1 regression run done) |
| T-042 | P1 | One screen-control stack: the sidecar's own safety checks (fresh-screen check before input, stop after actions that changed nothing, re-find before acting, password-field refusal, focus check) moved into the engine's live path (T-026, first part) | Tested (fakes; not verified on a real desktop). Wave 2: the seven review findings fixed, and the `fresh` and `effect` checks are now on by default (`[screen] strict_checks = true`; `false` turns only these two off) |
| T-043 | P1 | Window tools (list, focus, move, minimise) and an app-launch tool with an allowlist, in the engine | Tested (fakes; not verified on a real desktop) |
| T-044 | P1 | Live vision: frame buffer with local change detection, window and region capture, a capture indicator while frames are kept (T-029) | Tested (fakes; not verified on a real desktop) |
| T-045 | P1 | Local OCR in the engine (Windows OCR first) and a target resolver: UI Automation, then OCR text; cloud UI-TARS aim stays optional and off | Tested with fakes: OCR and the target resolver (`find_on_screen`, `click_text`; UI Automation first, then local OCR text), both behind `[screen] live_vision`, default off. Not run on a real desktop (wave 2) |
| T-046 | P1 | One emergency stop that reaches the engine's screen work and the overlay | Tested (fakes; spoken stop and physical Esc not in it yet) |
| T-047 | P1 | Desktop agent next wave: one rule table in main (log-only first) and the dry-run gate (T-024), on by default for medium and high risk workflows | Implemented, log-only, tested with fakes (wave 2): the rule table in main (People's ipc-gate, the engine's tool question, phone requests, the screen check events marked high risk), its engine reader, and the dry-run gate in workflows (behind `[agent] workflows`, default off). `enforce` never run; not verified |
| T-048 | P1 | People: several people, one Jarvis (who is present, who is speaking, what they may do, whose memory) | Implemented, off by default; automatic tests pass; one smoke run without camera or microphone. Requires manual testing: nothing tried with a real camera, microphone or person. Rules ship in the "log" stage |
| W2-WF | P1 | Workflows (desktop plan Phase 5): a job of several steps handed out and checked one at a time, dry-run for medium and high risk, checkpoint and restart, emergency stop, never screen steps from a schedule | Implemented, off by default (`[agent] workflows`). Tested with fakes; not run with a real model, approval banner or desktop |
| W2-OV | P2 | Overlay target box, click ripple and refusal marker from the engine's own events; each step's result in the HUD timeline and the step view; real-event core states | Implemented (display only, no flag). Tested with fakes; not seen on a real desktop |
| A-01 | P1 | Native Android companion (Kotlin, Compose) on device protocol v1: setup, sign-in, linking, PC chooser, talk, tasks, approvals, photo, device page, stop | Implemented; 63 unit tests pass, debug APK builds. Not run on a phone or against the live account server. Typed chat off and approvals never arrive until the PC side exists (`ANDROID_PLAN.md` section 9) |
| RO-01 (Roamies ideas) | P2 | Ideas seen in Roamies (README only): R1 to R3, R5, R7 to R18, each behind its own switch, off by default (`ROAMIES_IDEAS_PLAN.md`) | Implemented, merged to main (`74fc6ac`). Automatic tests pass; Requires manual testing (no item tried by hand). R4 and R6 not started (wait for desktop agent wave 2); R19 implemented (`86f78d6`, off by default, not tried by hand); R20 waits for a release |
| T-010 to T-018 (others) | P1 | see `IMPROVEMENT_ROADMAP.md` | Pending |
| T-020 to T-029 | P2 | see `IMPROVEMENT_ROADMAP.md` | Pending |
| S02 (remediation) | P0 | Key saves answer "saved" only once the file is on disk; coded errors; earlier key kept. Every caller that tells the user "saved" waits for the disk (Settings keys, Face Lock, account session, voice settings, Chrome pairing, smart home, mail, calendar links, connectors), except the People vault (another stream). The sync `writeKeys` / `writeObject` still answer "accepted" in async mode | Implemented and tested (45 key-store tests pass, repaired after an independent check on 19 Dec); hand check in the app open. Record: `SECURITY_AUDIT.md`, "Remediation S02 and S01" |
| S01 (remediation) | P0 | No secret written through a weak Linux store (`basic_text`, unknown, empty, or a fixed-password `v10` blob under a named keyring); session-only keys; weak files re-encrypted; a save that adds or changes no key (clearing a key, a setting that is not secret) still works on a file already written that way | Implemented and tested with fakes; Requires manual testing on the office Ubuntu PC. Record: `SECURITY_AUDIT.md`, "Remediation S02 and S01" |
| S01, S02 leftovers (remediation, wave 2) | P0 | Connectors, smart home, mail, calendar links and Chrome unpair wait for the disk and answer a code; the account card says when this run's session was not saved; Settings > AI keys names files written without a keyring and keys kept only until the app closes (`keys:store-status`); capability text corrected; computer lock test checks the version ranges | Implemented and tested with fake key stores; not run in the app or on a real Linux keyring. Record: `SECURITY_AUDIT.md`, "Remediation S02 and S01 leftovers" |
| P1 performance (remediation, wave 2) | P1 | Interface measured again (start-up, idle CPU and memory, GPU process, quality levels, ten minutes idle); the orb's glyphs drawn in one call per group | Measured on this PC (`PERFORMANCE_BASELINE.md`, "Interface measurements (plan P1 performance), 19 December 2026"); glyph change kept (draw calls per cinematic frame 1,353-1,372 to 455-475, same look in screenshots). Voice delay not measured |
| S03, S04 (remediation) | P0 | Trusted devices: enrolment with a 6-digit code confirmed on the PC, signed requests checked first (device, signature, counter, 60 s, 12 h session, permission), per-device permissions (new: talk and progress), Revoke ends the call, Stop notifications apart, old phones must link again | Implemented and tested (53 Node and 26 new renderer tests pass); not verified on a real phone (owner). Protocol: `DEVICE_PROTOCOL.md`. Record: `SECURITY_AUDIT.md`, "Remediation S03, S04 and D01" |
| D01 (remediation) | P1 | Phone page's Supabase client pinned (2.120.1) and kept with the page instead of esm.sh | Implemented and tested; `tools/pack-phone.js` packs `phone/vendor/` (fixed after the independent check, test added); hosted page not redeployed yet. Record: `SECURITY_AUDIT.md`, `LICENSING_AND_ATTRIBUTION.md` |
| L01 (remediation) | P1 | Local-only mode: one switch, off by default (Settings > Safety). On: brain only the user's Ollama on this PC or LAN, speech only the installed offline models, embeddings only a local server, web tools and connectors refused with a sentence, the engine's sockets and main's own requests refused for non-local hosts (sign-in, sync, update checks blocked, said in Settings); a missing local part is named, never a cloud fallback | Implemented and tested (engine 27 new tests, Node 8, renderer 4; no-outside-call tests patch sockets / fetch); not run in the app. Record: `SECURITY_AUDIT.md`, "Remediation L01" |
| XP-01 to XP-08 (remediation) | P1 | Cross-platform: backend probes (portals, GI, accessibility bus, audio, keyring, input, shortcuts, capture), `pnpm diag:linux` with an Arch section, one package source per Python runtime with macOS lists, Arch pacman target and PKGBUILD, macOS dmg/zip targets with signing from environment variables, macOS permission checks, platform-layer step 4 in part | Implemented, not verified on Linux or macOS (39 new Node tests with fakes pass; wheel resolution checked with uv dry runs). After an independent check, 6 findings repaired on 19 Dec 2026 (dist:mac one CPU per Mac, one Arch package, macOS 14 minimum, a portal timeout no longer reads as "install the portal", wording, a real redaction test): 6 more tests. Record: `CROSS_PLATFORM_TESTING.md` sections 10 and 10.7 |
| IN-01 to IN-03 (remediation) | P1 | Intelligence: commands without a model gain "lock the screen" (the existing quick-command path, no second matcher); verified completion (a claim of done work needs the effect seen or the tool's own receipt; accepted-only work is said as asked); `route()` with privacy (local-only) and availability (ladder rests) | Implemented and tested (engine, Node and renderer tests pass); Requires manual testing in a live session and the lock on a real desktop. Record: "IN-01 to IN-03" below |
| S06 (remediation) | P1 | Provenance comparison re-run on `edb84bb` (the reference trees are not on this PC, so a stand-in built from the 3 Dec audit's own file table and the reference-derived files in git history; calibrated on `e64eab8`: 603 of 604 files classed as the 3 Dec audit did) and every release blocker listed | Done (documents). 363 of 1,645 files still reference-derived (19 identical, 344 modified, 206 of them narration); 23 new derived files, 18 of them from the `agent.py` and `voice-beta-manager.js` splits (PROV-08); 161 unused reference media files still ship (PROV-09); 17 release blockers. Not checked: against the real reference trees, the repository's GitHub visibility, a built installer. The comparison script is now in the repository, `tools/provenance/stand-in.js` (after the independent check: it had lived only in a session scratchpad and, once this wave's Appendix A is committed, would have read that table back in as reference input; it now reads only Appendix B); re-run on 19 Dec, its outputs for `edb84bb` (document from `HEAD` and from the edited working tree) and `e64eab8` are byte-identical to the runs behind the figures. Record: `SOURCE_PROVENANCE.md` section 0, `LICENSING_AND_ATTRIBUTION.md` section "Update, 19 Dec 2026: release blockers at edb84bb (remediation S06)" |
| DOC01 (remediation) | P1 | IPC count 367 to 266 to 296 explained; every channel removed since 9 Dec traced to where its function lives now | Done (documents; counted per commit with the `check-ipc.js` patterns; "now" read in the code, not run). 13 high-risk handlers (SA-01), 2 memory relays, 118 classic-page channels; 5 small functions not carried over, listed for the owner. `node tools/check-ipc.js`: 296 / 296 at `edb84bb`, 305 / 305 on this wave's working tree. Fixed after the independent check (19 Dec): the `computer:*` row wrongly said main starts the sidecar; in fact nothing calls `ComputerManager.runTask()` at `edb84bb`, so the Agent S3 sidecar never runs a task (on Linux no computer-control path is reachable by code reading; the desktop-agent wave works there); `ARCHITECTURE_MAP.md` corrected for the channels removed in `c82827e`; `IPC_CHANNELS.md` given a dated note (it stops at 249; the 47 channels added since have no row or validation rating: open). Record: `MASTER_IMPLEMENTATION_STATUS.md`, "IPC count" |
| DOC02 (remediation) | P1 | README billing line agrees with the source; stale classic-interface statements corrected in README, `ARCHITECTURE.md`, `PRODUCTION_READINESS.md`, `MASTER_IMPLEMENTATION_STATUS.md` | Done (documents). README now describes the lifetime licence with manual payment through the methods the owner lists (`billing.js`, `supabase/billing.sql`); billing and feedback no longer listed as shelved; licence gate added to the release gates. Fixed after the independent check (19 Dec): README said sign-in is optional (it is required when the build has an account server, `signin-gate.js`) and that Linux has no installer (`pnpm dist:linux` exists; `dist:arch` and `dist:mac` added in this wave, not run on Arch or a Mac); pointers to the release-blocker list now name its exact heading instead of "last section" |
| T01, P2 tests / CI / dependencies (remediation) | P2 | `test:all` also runs the interface typecheck and tests (T01). CI: Arch container and macOS jobs (build and unit tests), Linux computer tests blocking, an unpacked Linux package build with `tools/check-package.js`, an Electron smoke run under xvfb (`tools/ci-smoke.js`), SBOM freshness check. Hashed Python locks (`tools/py-lock.js`), CycloneDX 1.6 SBOMs for Node and the three Python runtimes (`tools/sbom.js`, `docs/sbom/`), fresh npm and pip-audit scans, coverage with audio and security gaps named | Implemented and tested (`tests/node/ci-config.test.js` 21/21; locks installed with `--require-hashes` match the shipped venvs; SBOMs valid against the CycloneDX 1.6 schema). Not run on GitHub; package check not run on a real build. Record: `PRODUCTION_READINESS.md` and `TESTING_STRATEGY.md`, "Remediation wave, 19 Dec 2026" |
| SA-01 (self-awareness) | P2 | Self-awareness engine, SW-01 to SW-12: answers about itself from records, decision records and reflections by fixed rules, proposals a person accepts or dismisses, a snapshot, and a "Self" page beside Status | Implemented, off by default, not committed (worktree `NEMESIS-self`). Automatic tests pass. Not tried by hand: the app was not started with it. Not Verified |

## Next

1. ~~The owner's answer on T-003.~~ Answered 9 Dec 2026 (taint gate on in every tainted turn); see T-003.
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
Files changed: docs/history/REPOSITORY_AUDIT.md, docs/ARCHITECTURE.md, docs/SECURITY_AUDIT.md, docs/PERFORMANCE_BASELINE.md, docs/history/IMPROVEMENT_ROADMAP.md, docs/history/IMPLEMENTATION_STATUS.md (all new)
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
Files changed: jarvis-voice/tests/test_ollama_provider.py, docs/TESTING_STRATEGY.md, docs/history/OPEN_QUESTIONS.md, docs/history/MASTER_IMPLEMENTATION_STATUS.md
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
Current status: Implemented (9 Dec 2026, owner decision (a); SECURITY_AUDIT.md SA-02). Engine tests pass. A live tainted turn with the banner was not run for this entry. This entry said "Blocked" until 19 Dec 2026: it was not updated when SA-02 landed (found by the desktop-agent audit, DESKTOP_AGENT_PLAN.md 2.4).
Problem identified (8 Dec 2026): the taint gate (taint.py) asks for approval before a shell command, a write outside Jarvis Data, a background task or a schedule in a turn where the brain read outside content. It ran only when "Ask before irreversible actions" was ON, and that is OFF by default (owner decision of 3 Nov 2026: clear commands run without asking). THREAT_MODEL.md ranked this as the top residual risk.
Implementation (9 Dec 2026, re-read in the code at edb84bb on 19 Dec 2026): agent.py _review runs taint.gated_action whenever the turn is tainted, whatever approve_irreversible says (≈1166-1180); the setting only adds the irreversible-kind questions. Gated in a tainted turn: every PowerShell / Bash command, background task start and note to a running task, CronCreate, file changes outside the memory folder and Jarvis Data (and inside Jarvis Data: skills/, agents/, SOUL.md, MEMORY.md), screen type / key. When the screen is the only source, screen type / key do not ask (owner, 9 Dec 2026); everything else still does. No answer or no banner = refused. Untainted turns get no new question. Clicks are not gated. Background task agents (jarvis_voice/tasks/) do not use taint.py. Full list: SECURITY_AUDIT.md, "Taint gate state, checked 19 Dec 2026".
Files changed (9 Dec 2026): jarvis-voice/jarvis_voice/agent.py, taint.py; tests below.
Tests added: tests/test_sa_fixes.py BrainGates.test_sa02_* (9); tests/test_taint.py test_setting_off_tainted_turn_still_asks, test_setting_off_clean_turn_has_no_new_prompts, test_screen_only_taint_gates_shell_and_files_only, test_screenshot_then_typing_does_not_ask, test_screen_typing_asked_with_setting_off_after_web_taint.
Test results: 9 Dec 2026: engine Ran 1280 tests OK (skipped=13). 19 Dec 2026 baseline at edb84bb: see TESTING_STRATEGY.md, "Desktop-agent baseline".
Security impact: closes S-1 / threat-model risk 1 for the conversation brain.
Performance impact: none in untainted turns; one question in a tainted turn before a gated action.
Known limitations: a fetch or read inside a script file is not seen as tainting (SA-25 limit); the screen-only exception lets screen typing through without a question after a screenshot (the deny list still applies); the focus check for typing into a shell (SA-03 residual 4) is not built.
Next steps: none for the gate itself. The desktop-agent wave (T-041 onwards) must keep it: OCR and screen text it adds are untrusted and taint the turn (DESKTOP_AGENT_PLAN.md decision 3).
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

### Desktop agent, wave 1 (T-041 to T-046), started 19 Dec 2026

Plan: `docs/DESKTOP_AGENT_PLAN.md`. Branch `desktop-agent` (worktree `NEMESIS-desktop`, from origin/main `edb84bb`). Owner decisions given with the go-ahead (19 Dec 2026): one screen-control stack, the engine's live path; the sidecar's original safety modules move into the engine, and the sidecar itself is not deleted in this wave; grounding by UI Automation and local OCR, the existing cloud UI-TARS aim stays optional and off by default; all new code is original (no copying from vendor-derived files; `SOURCE_PROVENANCE.md` REFERENCE_* files may be edited where they are, not copied); no release; dry-run on by default for medium and high risk workflows (next wave, T-047); scheduled background jobs never touch the screen. Every new feature is behind a default-off engine flag, except checks that only refuse more (verify-before is on by default and must never make a correct action fail). Not touched in this wave: the People / identity files (another branch; a merge follows). No commit or push without the owner's word.

Filled in at the end of wave 1 (19 Dec 2026) from the engineers' reports and the integration run. Nothing here was run on a real desktop: the app was not started; the only real Win32 use was read-only window listing and one hidden test window. Every threshold and time is a first value. Summary and wave 2: `DESKTOP_AGENT_PLAN.md` section 10.

### T-041

```text
Task ID: T-041
Priority: P0
Feature: Desktop agent Phase 0: baseline and stale docs
Current status: Implemented (baseline run and stale docs done 19 Dec 2026; the wave-1 regression run is in Runs below)
Problem identified: the plan's section 2 had test counts from a grep, not a run; three documents still said things the code no longer does (taint gate "off", no capture indicator).
Implementation: full baseline run on edb84bb before the wave's changes (TESTING_STRATEGY.md, "Desktop-agent baseline, 19 Dec 2026"; DESKTOP_AGENT_PLAN.md section 2). Stale statements corrected after reading the code: SECURITY_AUDIT.md (controls table, open table, E-15, new section "Taint gate state, checked 19 Dec 2026"), IMPLEMENTATION_STATUS.md T-003, REPOSITORY_AUDIT.md (Vision row: look-sign.js and the privacy strip; S-1, S-2, Security gateway rows).
Files changed: docs/DESKTOP_AGENT_PLAN.md (section 2 baseline only), docs/TESTING_STRATEGY.md, docs/SECURITY_AUDIT.md, docs/history/IMPLEMENTATION_STATUS.md, docs/history/REPOSITORY_AUDIT.md, docs/CHANGELOG.md
Tests added: none (documents)
Test results: see TESTING_STRATEGY.md, "Desktop-agent baseline, 19 Dec 2026".
Security impact: none (documents). The docs now match the gates that are really on.
Performance impact: none.
Known limitations: package.json test:all still skips the UI suite and the typecheck (REMEDIATION_PLAN T01; package.json not changed here). Run them separately.
Next steps: none for T-041. Left open for wave 2: SECURITY_AUDIT SA-08 still says "with approval on"; the memory folder's MEMORY.md is not a gated prompt file (agent_gate._prompt_files covers Jarvis Data only).
```

### T-042

```text
Task ID: T-042
Priority: P1
Feature: One screen-control stack: the sidecar's safety in the engine's live path (T-026 first part; DESKTOP_AGENT_PLAN Phase 1)
Current status: Tested (fakes and generated images; not verified on a real desktop)
Implementation: new jarvis_voice/action_checks.py (original; the idea of the sidecar's original action_safety.py, no code copied), wired into screen.py and hands.py (REFERENCE_MODIFIED, edited in place). Before every click, drag, scroll, type and key: a grey fingerprint of the screen (12x12 px cells) is compared with the picture the brain last got (around the target always with that picture, also after the hands' own earlier action in the same reply); content that keeps moving and the visible parts of Jarvis's own windows are left out; a refusal sends a fresh picture back. Type and key: the window in front must be the one at the last look; a shell, terminal or Run box in front is flagged risk "high" (flag only; the gate is wave 2); with no look this turn and such a window in front, a look is required. Typing, and key presses that write characters, into a focused password box (UI Automation IsPassword, 1 s limit) are refused. click_element finds the control again right before the click (window, presence, position within 8 px, enabled). After: "No visible change on the screen." note; 3 in a row stop screen work until the next turn; 3 refusals in a row for a screen that never settles stop it too. Between two actions in one reply the hands now wait until the screen is still (at most settle_ms 600 ms; at least the old 120 ms).
Files changed: jarvis-voice/jarvis_voice/action_checks.py (new), screen.py, hands.py; hostos.py on_windows() (integration, platform guard)
Tests added: jarvis-voice/tests/test_action_checks.py (36, 1 skipped on Windows: the non-Windows answers), test_screen_checks.py (54)
Test results: both files OK alone; whole engine suite OK (Runs below).
Interfaces: screen event phase "check" {step, tool, check: fresh|focus|password|refind|effect|stuck, ok: true|false|null, reason, extra fields}; ScreenTools.last_checks; ScreenTools(checks=action_checks.CheckLimits). No new tool, IPC channel or settings key.
Security impact: refuses more, never less; no gate changed. A reading that fails skips its check (ok null), never the action.
Performance impact: fingerprint 1.49 ms at 1920x1080, 10.91 ms at 3840x2160 on generated images (20-run means, from the test); compare 0.09-0.14 ms. Screen-grab time not measured.
Known limitations: thresholds are first values; CheckLimits is not in settings.toml; the Run box is recognised by its English title only; Electron ignores the "check" events today.
Next steps: real desktop run; CheckLimits in config; the wave-2 rule table reads last_checks.
```

### T-043

```text
Task ID: T-043
Priority: P1
Feature: Window tools and an app-launch tool in the engine (DESKTOP_AGENT_PLAN Phase 1)
Current status: Tested (fakes; not verified on a real desktop beyond read-only listing)
Implementation: new jarvis_voice/windows_tools.py on the existing "computer" MCP server (same pre-tool review, People rules, "screen" permission, deny list and taint): list_windows, focus_window (checks the foreground really changed), minimise_window, maximise_window, restore_window, move_window (screen, layout or region; checks the result), close_window (first call only asks for confirmation; then the on-screen approval; WM_CLOSE, never a process kill), launch_app (Start menu shortcuts, Store apps under Program Files\WindowsApps, .exe inside Program Files; never arguments; command shells, script hosts, terminals, uninstallers, Downloads/Temp programs refused and logged as tool_denied; in a turn tainted by anything other than the screen alone it asks first). Private windows are never named or acted on. Every action re-finds the window and refuses while the user has the mouse, while screen work is stopped or while the emergency-stop latch holds; a failed window action stops the rest of that reply's screen actions.
Files changed: jarvis-voice/jarvis_voice/windows_tools.py (new), agent.py (tool list of the computer server), config.py (ScreenLimits.window_tools)
Tests added: jarvis-voice/tests/test_windows_tools.py (90)
Test results: OK alone; whole engine suite OK.
Interfaces: mcp__computer__list_windows, focus_window, minimise_window, maximise_window, restore_window, move_window, close_window, launch_app. Config [screen] window_tools (default true; the tools exist only where screen control is on, screen.aim, off by default).
Security impact: launch_app replaces PowerShell for starting apps; close_window always asks. The approval for both is inside the tool today; it moves to the rule table in wave 2.
Known limitations: SetForegroundWindow under Windows' focus rules, elevated (UIPI) windows, mixed-DPI moves and Store app launch not tried on a real desktop. The system prompt does not name the new tools (their descriptions do). A click followed by a window tool in one reply returns no picture after the click.
```

### T-044

```text
Task ID: T-044
Priority: P1
Feature: Live vision (T-029; DESKTOP_AGENT_PLAN Phase 2)
Current status: Tested (fakes; not verified on a real desktop)
Implementation: new jarvis_voice/vision/ (frames.py: 16x9 grid fingerprints, bounded buffer, change boxes, adaptive pace 0.2-2 s; regions.py: window or rectangle capture through the hands' own capture, private windows blacked out; tools.py). Tool wait_for_screen_change (timeout 0.5-60 s): reports where the screen changed; flicker that goes back is not a change; changes under 200 desktop pixels are ignored (first value). Nothing is written to disk and no picture leaves the engine. It shares the screen HUD run (start / step events), so the HUD glow and the privacy-strip screen flag apply. A watch ends on Stop, "ruk jao", the hands' cancel and the emergency stop (stop_all.py calls vision.stop_all(), added in integration).
Files changed: jarvis-voice/jarvis_voice/vision/ (new), agent.py (tool list), config.py (ScreenLimits.live_vision)
Tests added: test_vision_frames.py (20), test_vision_regions.py (13), test_vision_tools.py (35)
Test results: OK alone; whole engine suite OK.
Interfaces: mcp__computer__wait_for_screen_change; config [screen] live_vision (default false).
Known limitations: capture time and CPU during a watch not measured; the HUD glow during a watch not seen on a real desktop; the HUD's cold-start gap (no glow before its process is up) is unchanged.
```

### T-045

```text
Task ID: T-045
Priority: P1
Feature: Local OCR and the target resolver (DESKTOP_AGENT_PLAN Phases 2 and 3)
Current status: Tested with fakes (OCR in wave 1; the resolver in wave 2). Not run on a real desktop. Not verified.
Implementation: vision/ocr.py: Windows OCR (Windows.Media.Ocr) through combase.dll by ctypes, no new package; Tesseract only if its program is already installed (stdin/stdout); otherwise "not available" with the reason. Tool read_screen_text (window, rect or the latest screenshot's area; language): lines with boxes, marked UNTRUSTED in the text; limits 150 lines, 300 characters a line, 12,000 in all (first values). Its result taints the turn as taint.SCREEN_TEXT ("text read off the screen"), so screen typing and key presses ask after it (unlike a screenshot alone). The cloud UI-TARS aim (aim.py) is unchanged and off by default.
Files changed: jarvis-voice/jarvis_voice/vision/ocr.py, vision/tools.py, taint.py (SCREEN_TEXT and the tool's entry)
Tests added: test_vision_ocr.py (15); taint and tool tests in test_vision_tools.py
Interfaces: mcp__computer__read_screen_text (flag [screen] live_vision, default false).
Known limitations: OCR quality on real apps and at high DPI not measured; no Bangla OCR (would need Tesseract with ben data: owner decision).
Wave 2, the target resolver (vision/resolve.py, new): finds a control by its name or the words on it. UI Automation of the window in front first; local OCR only when no control scores 0.75 or more; the cloud UI-TARS aim is never used. Candidates {source uia|ocr, name, role, rect, confidence, window}, best first, at most 8; two within 0.1 = ambiguous, the brain is told to ask. Tools find_on_screen (a look) and click_text (clicks only when exactly one candidate scores 0.75 or more, finds it again right before the click, and clicks through ScreenTools.call, so every action check, the user-took-the-mouse stop, the emergency stop and the broken-step rule apply). Both are taint.SCREEN_TEXT. OCR leaves out Jarvis's own windows; a role given means UI Automation only. Every threshold is a first value.
Wave 2 files: jarvis-voice/jarvis_voice/vision/resolve.py (new), vision/tools.py, taint.py (two entries), agent.py (tool list). Tests: jarvis-voice/tests/test_vision_resolve.py (55 test methods, after the independent check's repairs). Details: DESKTOP_AGENT_PLAN.md, "Target resolver".
Wave 2 open: identity_gate.TOOL_KINDS has no entry for find_on_screen and click_text (nor read_screen_text, wait_for_screen_change), so People and the rule table judge them as run_command, the strictest default; config.SCREEN_TOOL_NAMES (the system prompt's list of the hands) does not name them (each tool carries its own description).
```

### T-046

```text
Task ID: T-046
Priority: P1
Feature: One emergency stop (DESKTOP_AGENT_PLAN Phase 1, decision 6)
Current status: Tested (fakes). In it: Ctrl+Alt+Esc, the HUD's Esc and Stop, the floating window's Stop, a stop started in the engine. Not yet: the spoken stop through stop_all (agent_service.py; a spoken stop still interrupts the brain and the hands as before) and the physical Esc hook during an action.
Implementation: electron/services/emergency-stop.js stopAll(reason) reaches each target once, in parallel, 8 s limit each (first value); presses within 800 ms are one stop. Targets: the engine (voice-beta/screen.js -> POST /beta/stop-all -> jarvis_voice/stop_all.py: hands latched, live-vision watches ended, approval questions answered no, tasks with screen: true stopped, conversation work and every work desk stopped), the sidecar (ComputerManager.stop when a task runs; the sidecar now holds the shared Ctrl+Alt+Esc instead of registering its own) and the app's open questions. One security-log entry (risky_action, area emergency_stop); page event emergency-stop:event. Before this, the HUD's Stop called only the sidecar and did not reach engine screen work. The hands' latch refuses every new click, key, typing, drag, scroll and wait until the user's next turn (also for hands made after the stop); looking still works; the unheard-answer retry does not run while it holds.
Files changed: electron/services/emergency-stop.js (new), electron/main.js, computer-manager.js, computer-overlay.js, voice-beta/screen.js, src/renderer/types/ipc.ts (event type; sidecars:status emergencyStop type added in integration); jarvis-voice/jarvis_voice/stop_all.py (new), hands.py, screen.py (user_spoke releases the latch), agent.py (retry), tasks/runner.py (stop_screen_work), server.py (/beta/stop-all)
Tests added: tests/node/emergency-stop.test.js (16); jarvis-voice/tests/test_stop_all.py (19)
Test results: OK; whole Node and engine suites OK; IPC owed 0, unreachable 0.
Interfaces: POST /beta/stop-all {reason?}; event emergency-stop:event {phase, reason, at, failed?, results?}; sidecars:status.emergencyStop {shortcut, lastStop}; engine event screen phase stop_all.
Known limitations: Ctrl+Alt+Esc is held from start-up when the screen setting is on and the platform has the HUD; it is not re-read when the setting changes, and it is held even when the brain is Ollama (no screen hands). The page does not show the event yet. New sidecar tasks are not refused while the stop holds (the sidecar is unreachable today).
```

### T-047

```text
Task ID: T-047
Priority: P1
Feature: One rule table in main (log-only first) and the dry-run gate (T-024)
Current status: Implemented, log-only. Tested with fakes. Not verified: the rule table's 'enforce' mode was never run, and no phone, People session or real model was used.
Owner decision (19 Dec 2026): dry-run on by default for medium and high risk workflows.
Implementation (wave 2): electron/services/safety/ (rules.js: the 18 People kinds x origin local_voice | local_typed | remote_phone | background | screen_only x taint, giving allow | confirm | prove | deny, a risk and dryRun; audit.js: the log-only observer; index.js: the consult points and the mode). Consulted beside People's ipc-gate (log-only), the engine's identity_ask (log-only, People's answer goes back untouched), phone requests in devices:verify ('enforce' refuses more with code rules_refused), and, added at integration, the engine's screen check events marked risk 'high' (a window that runs commands in front of typing or keys; observeScreenCheck, wired in voice-beta/screen.js, log-only in every mode). Mode <userData>/safety-rules.json {"rules_mode": "log" | "enforce"}, default log, no 'off'; the smoke run printed "[Safety] rule table mode: log (safety-rules.json: missing)". The engine reads the same table (jarvis_voice/rules_table.py over rules_table.json, written by tools/gen-rules-table.js); workflows use it for each step's risk and dry-run (tasks/plan.py), its effect only recorded.
Dry-run gate: in workflows (W2-WF, behind [agent] workflows, default off): a plan with a medium or high step goes to the approval banner before anything runs; a high step is asked again right before it is handed out.
Tests: tests/node/safety-rules.test.js, safety-audit.test.js, safety-export.test.js (30), safety-screen-check.test.js (4, integration); jarvis-voice/tests/test_rules_table.py (6; 1,087 decide and 60 decideAll answers compared).
Not done: close_window's approval and launch_app's taint question still live inside windows_tools.py, not in the table; the engine's own gates do not consult the table; main does not know a turn's taint. Record: SECURITY_AUDIT.md, "Remediation S05 and desktop T-047".
```

### T-048

```text
Task ID: T-048 (People; numbered T-041 in the people-fixes branch, renumbered at the merge because the desktop-agent wave took T-041 to T-047)
Priority: P1
Feature: People (several people, one Jarvis). Plan, decisions D1 to D10 and per-phase status: docs/MULTI_USER_IDENTITY_PLAN.md, section "Status, 19 Dec 2026". Hand tests: docs/PEOPLE_HAND_TESTS.md.
Current status: Implemented, off by default. Automatic tests pass. Requires manual testing (nothing with a real camera, microphone or person). Not Verified.
History: commits 8fcc584, c9ba0c6, a244a1a, aa8c450, bd76e98 ("Identity 1" to "Identity 5"); review fixes of 19 Dec 2026 in the worktree people-fixes, uncommitted when this entry was written.

Parts and their status:
- Profiles, roles, consent, People page, audit kinds: Implemented. Tested (identity.test.js, identity-people-rules.test.js, ipc-identity.test.js, people.test.tsx). Seen in the jarvis-smoke profile on 19 Dec 2026: switch on, add and delete a person, switch off. Not verified by hand on the real profile.
- Sealed face and voice prints and PIN records (per-person key, secure_delete, key rotation after a removal, lost keys and identity:reset): Implemented. Tested. After the smoke run a byte scan of the identity files found a deleted person's name 0 times. Not verified by hand.
- Face enrolment and the camera watch: Implemented. Tested with made-up prints (identity-evidence.test.js, watch.test.tsx). Not verified by hand: no real camera, no photo or video attempt.
- Voice enrolment and speaker prints (CAM++, fetched with --speaker, not in the installer): Implemented. Tested (test_speaker.py, voice.test.tsx, voice-beta-identity.test.js). Not verified by hand: no real microphone, no Bangla or English speaker, no played-back recording.
- Judging requests (D1 to D5: spoken by their stretches, typed as the person at the screen, scheduled as their maker; session after a proof): Implemented. Tested (identity-evidence.test.js, identity-acceptance.test.js, test_identity_wiring.py). Not verified by hand.
- Rules (roles.js, policy.js; D6 to D8, D10): asked by the engine before every tool call (identity_gate.py), by main's key, payment and phone-link channels (ipc-gate.js) and by quick commands (identity-quick.js). Implemented. Tested (identity-rules-mode.test.js, identity-ipc-gate.test.js, test_identity_gate.py). "Log" stage is the default; "enforce" was never run with a live model session.
- Each person's own memory (memory-scope.js, Owner switch, off by default): Implemented. Tested (identity-memory.test.js). Not verified by hand. A chat list per person: not built (owner decision).
- Meeting notes naming speakers (diarize.py, meeting-speakers.js): Implemented. Tested (identity-meeting.test.js, test_diarize.py). Diarization error rate not measured.
- Proof by the system's own prompt (auth.osPrompt; Windows Hello, Touch ID): Implemented, off by default. Tested with a fake prompt (identity-os-proof.test.js, osproof.test.tsx). Not verified by hand: the Windows Hello prompt has never been shown; macOS never run, and People cannot be switched on on macOS yet. Linux: not offered.
- Not built: passkeys, an anti-spoof model, the speech-to-text replay check of voice enrolment, Face Lock reading the Owner profile, moving the old face store (owner decision 4), the threat model update, any accuracy measurement (tools/identity-bench exists, no recordings were run through it).

Test results (integration run, 19 Dec 2026, worktree people-fixes): Node 1675 tests, 1664 pass, 0 fail, 11 skipped; engine Python 3069 OK, 34 skipped; computer Python 616 OK, 1 skipped; renderer 146 files, 1640 pass; typecheck clean; check-ipc "allowlist 298 · handled 298 · owed 0 · unreachable 0"; renderer build OK.
Security impact: new sensitive data (biometric prints, PIN records), sealed per person and kept in main only. New gates in front of existing ones; none of the existing gates (deny list, taint gate, upload approval, approvals, Face Lock) was weakened. With People off nothing changes. Data and who sees what: docs/DATA_FLOW.md, section (j). Channels: docs/IPC_CHANNELS.md.
Performance impact: not measured. Speaker prints run in the engine per stretch of speech only while somebody has voice samples; the camera watch looks for about 2 s every 10 to 20 s only when switched on and the window is visible.
Known limitations: every threshold and time is a first value, not measured (listed in the plan's Status). Face and voice are conveniences, never proof. A recognised person's shown name, language and speaking style go to the model provider in the brain's turn note.
Next steps: the owner's hand tests (docs/PEOPLE_HAND_TESTS.md); the open owner decisions in the plan's Status (model shipping, old face store, guest and admin rules, whether the system prompt may replace the Owner's PIN, per-person chat lists, quick-command refusal wording, when to enforce); commit the people-fixes work.
```

### Wave 2 workflows (desktop plan Phase 5)

```text
Feature: Workflows: a job of several steps the brain proposes, handed out and checked one step at a time, on top of the background task store
Current status: Implemented, off by default ([agent] workflows). Tested with fakes. Not run with a real model, a real approval banner or a real desktop. Not verified.
Owner decisions applied (19 Dec 2026): dry-run on by default for medium and high risk workflows; scheduled background jobs never touch the screen.
Implementation: jarvis_voice/tasks/workflow.py (new: start / next / report, approvals through approval.APPROVALS, checkpoint in task.json, verify_done.check on the approved arguments, turn_origin), jarvis_voice/tasks/plan.py (new: step checks, kinds and first-value risks, rule table via rules_table.decide_all over identity_gate.kinds; the table's effect is log-only). The brain runs every step with its own tools, so every existing gate still applies.
Files changed: tasks/runner.py (workflow path only: kick skips workflows, recover pauses them, pause between steps is immediate, stop_screen_work stops every open workflow and keeps its checkpoint, no spoken task news for workflows), tasks/guard.py (workflow_screen_ok), tasks/tools.py (LABELS; brain_tools adds the three tools when the flag is on, new `brain` argument), agent.py (passes brain=self to brain_tools), config.py (AgentLimits.workflows = False)
Tests added: jarvis-voice/tests/test_workflow_engine.py (47)
Test results: test_workflow_engine 47 OK; test_tasks*.py 73 OK; test_stop_all 19 OK; test_identity_gate 49 OK; whole engine suite 3548 OK, 36 skipped (shared worktree with other wave-2 changes in it, 19 Dec 2026); platform-guard.test.js 7 pass.
Interfaces: brain tools mcp__tasks__start_workflow {goal, steps[{say, kind, tool, args?, risk?}], dry_run?}, mcp__tasks__workflow_next {id}, mcp__tasks__workflow_report {id, step, ok, error?, output?}; task fields workflow {version, origin, dry_run, approved, approved_at, checkpoint}, screen, plan step fields kind / risk / tool / args / screen / retry_safe / attempts / check / seen / error / table; settings.toml [agent] workflows. No new event or IPC channel.
Known limitations: the engine does not compare the brain's actual tool call with the handed-out step yet; only file writes and edits are checked after the fact; window tools and the three workflow tools have no People kind and count as run_command (high) in the rule table; every kind, risk and the 2 tries are first values. Details: docs/DESKTOP_AGENT_PLAN.md, "Wave 2: workflows (Phase 5)".
Review repairs (19 Dec 2026, after an independent check; all five findings reproduced, fixed with tests): taint (SA-02) now travels with a workflow planned after untrusted content (the plan is always asked with the taint label; every later turn that gets a step is tainted first, or nothing is handed out); operate_app / take_screenshot / the engine's browser count as the screen (People's control_screen kind; unreadable kinds count as the screen); the tool sets a risk floor and an explicit list decides repeats (a click, key press or send labelled "look" or "read" stays medium / high and is never repeated); the plan banner shows each step's tool and target, in 400-character pages, each needing a yes; Resume and a restart during the plan question say truthfully what happens next. Workflow record gains `workflow.taint`. Tests added: jarvis-voice/tests/test_workflow_review_fixes.py (20). Results: test_workflow_*.py 67 OK; whole engine suite 3597 OK, 36 skipped (shared worktree, 19 Dec 2026). Not changed: taint.py (another owner's file) still does not list start_workflow / workflow_next itself.
```

### Wave 2 overlay marks and real-event core states (desktop plan Phase 6 first part, remediation P2 interface)

```text
Feature: Target box before an engine screen input, click ripple once it ran, refusal marker with the check's reason, each step's result in the HUD's action timeline and in the step view; core states fed by the engine's real events where they exist
Current status: Implemented, no flag (it only draws what the engine reports; nothing is refused or allowed differently). Tested with fakes. Not run on a real desktop. Not verified.
Implementation: electron/services/overlay-marks.js (new, pure), jarvis-computer/overlay_marks.py (new, pure), overlay_hud.py class Marks + {"cmd":"marks"} + result line in the details panel (the comet's guessed ripple is off while real marks come), computer-overlay.js (marks state, history results), voice-beta/screen.js (one branch: target / acted / check handed on), screen.py (two one-line emitters: phase target in _guard, phase acted after the input), features/command/screenRefusals.ts (new) + ActionTrail.tsx, state/coreState.ts (liveKinds from the call's screen flag, window-only tools are plain tools, source table)
Tests added: jarvis-voice/tests/test_screen_marks.py (6), jarvis-computer/tests/test_overlay_marks.py (18, 8 of them Windows only), tests/node/overlay-marks.test.js (15), src/renderer/state/coreState.events.test.ts (11), ActionTrail.test.tsx (+3)
Test results (shared worktree with other wave-2 changes, 19 Dec 2026): whole engine 3560 OK, 36 skipped; computer 634 OK, 1 skipped; Node 1948 tests, 1936 pass, 1 fail (devices-phone-page D01, the vendored phone client's sha256, not touched here), 11 skipped; renderer 1705 tests, 1704 pass, 1 fail (presence/wallpaper.test.tsx, a waitFor timeout under load; 13/13 pass alone); tsc clean; check-ipc owed 0 · unreachable 0.
Interfaces: engine screen event phases target {step, tool, points[[x,y]]} and acted {step, tool}; overlay event screen_mark {id, phase, step, tool, points? check? ok? reason?}; HUD command {"cmd":"marks","marks":{seq, active, target{tool,points}|null, ripple{id,x,y}|null, refused{id,check,reason,x,y}|null}}; history row fields result (running | ran | refused | no_change) and reason; page event voice-beta:screen {phase:'check', step, tool, check, ok:false, reason, at}; i18n trail.refused. No new invoke channel, no config key.
Known limitations: sizes and times are first values; a refusal with no place (typing, a key press) has a timeline line, no marker; "thinking" and "completed" stay stand-ins (no model-request event, no verify_done status on step_done); a screen action counts as a look (no event says whether a picture followed). Details: docs/DESKTOP_AGENT_PLAN.md, "Wave 2: overlay marks, action timeline and real-event core states".
Repairs after the independent check (19 Dec 2026): timeline results gained partly (a type / key call stopped after its first part; check field part kept, voice-beta:screen part?, i18n trail.partly) and stopped; stuck / effect give no_change only after the step ran; a row left "running" is settled at the next step, stop and end; a target after stopping is dropped. Tests: overlay-marks.test.js 24 pass (replays of the engine's recorded orders), test_screen_marks.py 8 OK, test_overlay_marks.py 19 OK, ActionTrail.test.tsx 6 pass.
```

### Wave 2 Android companion (remediation P1 mobile)

```text
Feature: native Android companion screens and wiring on top of the existing protocol core (android/, Kotlin, Jetpack Compose)
Current status: Implemented. Unit tests pass. Not run on a phone or against the owner's live account server. Not verified.
Implementation: setup by QR (Google Play services scanner, no camera permission) or typed page address, reading its config.json; sign-in against the account server with the server's host shown and confirmed first; Keystore ECDSA P-256 device key and 6-digit linking code; PC chooser from presence; talk over WebRTC with the jarvis-photo data channel; tasks; approvals with deadlines checked again before signing; photo picker (no storage permission); device page; a Stop on every tab that drops waiting requests and stays stopped until Reconnect. Links belong to one account.
Tests: 63 unit tests (./gradlew.bat testDebugUnitTest, 0 failing; integration rerun with ANDROID_HOME set). lintDebug 0 errors, 8 warnings (android engineer's run).
Known limitations: protocol v1 has no typed chat (BuildConfig.TYPED_CHAT=false), the PC never sends its questions to a phone (device-approval-asked is only proposed), and a phone cannot stop the PC's work (no stop request). New dependencies play-services-code-scanner 16.1.0 (Google Play services terms) and androidx.fragment 1.9.2 are not yet in LICENSING_AND_ATTRIBUTION.md. Details: docs/ANDROID_PLAN.md section 9.
```

### Wave 2 integration (19 Dec 2026, worktree NEMESIS-desktop, branch wave2 from a97ed09, uncommitted)

```text
What was checked: the rule table's {kind, risk, dryRun} contract against tasks/plan.py (decide_all with workflow=True; background origin denies control_screen, the same as guard.workflow_screen_ok); the screen check / target / acted events against overlay-marks.js cleanScreenMark (part kept, window title and program name dropped); the resolver tools registered once (computer server), tainted as SCREEN_TEXT, stopped by the hands' latch, mapped in plan.py's step kinds; workflows stopped by stop_screen_work; i18n keys in en and bn; ipc.ts and preload (keys:store-status) agree; check-ipc owed 0, unreachable 0.
Fixes made at integration:
- devices-phone-page D01 failed in this checkout: core.autocrlf turned phone/vendor/supabase-js-2.120.1.umd.js into CRLF, so its sha256 no longer matched the pinned one (the committed blob is LF and matches). New .gitattributes keeps phone/vendor/** byte for byte (-text); the two vendored files in this working copy were set back to the committed bytes (git diff shows no change).
- T-047's "read the check events": the engine's check events marked risk 'high' now reach the rule table (safety/index.js observeScreenCheck, voice-beta/screen.js), log-only in every mode; tests/node/safety-screen-check.test.js (4).
- coreState.ts: find_on_screen counts as a look also under its short name (it reads control names and screen text); test lines added in coreState.events.test.ts.
- Mail and smart home pages: text in English and Bangla for the new codes secure_storage_unprotected and write_failed (before, the main process's English message showed in Bangla too).
No test expectation was changed at integration.
Follow-ups (not built): People kinds (identity_gate.TOOL_KINDS) for the window tools, the resolver tools and the three workflow tools (today run_command, the strictest default); a log-only comparison of the brain's real tool call with the handed-out workflow step; step view showing each workflow step's risk and check; verify_done status on step_done and a 'look' screen event for the core states; device-approval-asked, a phone 'stop' and typed 'say' on the PC side; licensing entries for the two Android dependencies; owner decision before 'enforce' (a phone's yes and a phone's character change would be refused).
### RO-01 (Roamies ideas, 19 Dec 2026)

```text
Task ID: RO-01 (a letter code, not a T number, so it cannot collide with the desktop-agent wave running at the same time)
Priority: P2
Feature: Ideas seen in Roamies (README only, AGPL-3.0 source never opened): R1 own floating window out of screen pictures, R2 ask about an area, R3 commitments, R5 answer cards, R7 floating orb placement, R8 ask beside the mouse, R9 Lite mode, R10 "can see images" and typed model ID, R11 retired model, R12 replies under the orb, R13 commands from a second start, R14 install a skill from a GitHub link, R15 routine controls, R16 token use on Home, R17 reduced motion, R18 signed-update check.
Current status: Implemented, not committed (worktree NEMESIS-roamies, branch roamies on 801ed97). Automatic tests pass. Requires manual testing: no item has been tried by hand. Not Verified. R4 and R6 not started (they wait for the desktop agent's wave 2 and its real-desktop check); R19 and R20 not started.
Plan and per-item status: docs/ROAMIES_IDEAS_PLAN.md, build notes and "Status (integration, 19 Dec 2026)". Provenance: docs/SOURCE_PROVENANCE.md, one row per built item.
Settings (all off by default unless noted): area-select.json, cursor-ask.json, commitments.json, answer-cards.json, cli-commands.json, skills-install.json; desktop-presence.json hideFromCapture, showReplies, keepReplies, placement (default top, as before); voice config lite, liteSuggestB (8), localVision.ollama (default unset, as before), replaceRetired, tokensOnHome; localStorage reduce-motion (off) and motion-follow-system (on, as before).
Hotkeys: Ctrl+Shift+A (R2; Ctrl+Option+A on macOS), Ctrl+Shift+Space (R8); each held only while its switch is on; no clash with the emergency stop, gesture stop or push-to-talk.
Integration fixes: R2's floating-orb button built; R9's size button renamed "Save size" (the profile panel had two "Save" buttons); R3 nudge wired to unlock and shutdown; phone/vendor kept byte-exact (.gitattributes), which fixed devices-phone-page D01; CRLF restored in four tracked files.
Test results (integration run, 19 Dec 2026): Node 2073 tests, 2062 pass, 0 fail, 11 skipped; engine Python 3472 OK, 35 skipped; computer Python 616 OK, 1 skipped; renderer 157 files, 1797 pass; typecheck clean; check-ipc allowlist 332, handled 332, owed 0, unreachable 0; smoke run in jarvis-smoke: renderer loaded, Home seen (every new switch off).
Security impact: no gate weakened. New refusals only: an unknown screen-area id, a text-only model getting pictures, web skills tainting the turn while turned on, update files that fail the signature check. R2's crop goes through the screenshot tool's lock, private-window and engine screen rules.
Performance impact: not measured.
Known limitations: R1 covers the floating window only (cards and the ask box are not protected; a pinned card shows in Jarvis's own screen pictures); with R8 and R12 both on, an answer shows twice; "stop suggesting that" by voice does not know the commitment nudge; "Learn skills" shares the memory look-back switch; Linux and macOS text and behaviour not verified; every threshold and time is a first value.
Next steps: the hand tests listed in the plan's Status table; owner decisions: R17 follow-system default, R10 "not set" behaviour, Lite suggestion size (8), release key for R18.
```
```text
Task ID: SA-01 (a letter code, as RO-01)
Priority: P2
Feature: Self-awareness engine (docs/SELF_AWARENESS_PLAN.md): SW-01 storage, SW-02 identity, SW-03 memory report, SW-04 environment, SW-05 capability registry, SW-06 decision records, SW-07 reflection, SW-08 behaviour, SW-09 goals, SW-10 proposals, SW-11 snapshot and loop, SW-12 the Self page.
Current status: Implemented, not committed (worktree NEMESIS-self, branch self-awareness on f1f7e9e; wave A, SW-01 to SW-05, SW-08 and SW-09, is commit 43bdfbd). Off by default. Automatic tests pass. Requires manual testing: nothing has been tried by hand, the Electron app was not started, no real conversation was held. Not Verified.
Plan and per-item status: docs/SELF_AWARENESS_PLAN.md section 8 (what differs from the design, what is not verified, known gaps).
Settings: <userData>/self-awareness.json. "self.enabled" is the master switch (Settings > AI brain), off unless exactly true. Each part has its own switch (identity, environment, capabilities, memoryReport, behaviour, goals, storage, decisions, reflection, proposals, snapshot); a part's switch that was never set counts as on once the master is on. With the master off: no self_* table, no row, no timer, no prompt text, no tool, no Self button.
Storage: six self_* tables in the memory database, made by electron/services/self/tables.js on the first write while on; the memory schema version is unchanged. Kept: snapshots 30 days, decisions and reflections 180 days, daily numbers 1 year, proposals until cleared. Every text passes self/redact.js before it is stored or shown.
Engine: two read-only tools, self_state (identity, environment, capabilities, memory, behaviour, goals, all, decisions, reflections, proposals, snapshot) and my_work, and a prompt block, all only while the switch is on. No tool, action or argument writes a record, accepts or dismisses a proposal, or takes a snapshot.
IPC: self:get-state, self:set-enabled, self:read, self:clear, self:records, self:proposal-decide, self:snapshot-now, and the push self:event (docs/IPC_CHANNELS.md).
UI: Settings > AI brain > Self-awareness (the switch, Clear records); the Self page beside Status, shown only while on and to the Owner or an Admin (src/renderer/features/self). English and Bangla.
Test results (this step, 20 Dec 2026, one PC, other work running on it): Node 2626 tests, 2615 pass, 0 fail, 11 skipped (an earlier run of the same tree: 2614 pass, 1 fail in teach-recorder.test.js, a time-limit assertion; that file alone 18/18 three times). Engine Python 3856 tests, 1 failure, 38 skipped: test_diarize RealModels (a real-model test) timed out in the full run and passed alone (59 tests OK, 1 skipped). Renderer 167 files, 1902 tests: the first full run 1902 pass; two later full runs each had 2 tests time out at 5 s (MessageList and VisualHub; then connectors and osproof), all four pass alone. Typecheck clean. check-ipc allowlist 360, handled 360, owed 0, unreachable 0.
New tests in this step: tests/node/self-questions.test.js (22), tests/node/self-handlers.test.js (4 added, 22 in all), jarvis-voice/tests/test_self_questions.py (17), src/renderer/features/self/SelfPage.test.tsx (20).
Review fixes (22 Dec 2026, same worktree, not committed): approval questions kept as the kind of step only; a failure's reason as a class name only; self_state "decisions" and "reflections" are a taint source (taint.py SELF_RECORDS); more redaction shapes; People: a task's words kept only with the Owner or an Admin here; reason "engine_stopped" is not an end; an unchecked effect is not a mistake; a refusal lists only the gate the event names; open proposals carry stillFound / checkedAt / seenNow; self:event is sent for the loop's own records; the kept snapshot has no character description; a prune when the switch is turned off; three Self page display fixes.
Test results after the review fixes (22 Dec 2026, run one suite at a time): Node 2649 tests, 2638 pass, 0 fail, 11 skipped. Engine Python (voice) 3861 tests, OK, 37 skipped. Renderer 167 files, 1906 tests, all pass. tsc exit 0. check-ipc: allowlist 360, handled 360, owed 0, unreachable 0. No IPC channel was added.
Security impact: no gate weakened; the taint gate now also covers the self records read back. The feature cannot change code, a permission, a key, a rule, a setting or a skill; accepting a proposal changes the proposal's state and nothing else. People: the Owner and Admins only, asked on the channel the question came from. Nothing runs while locked; the writers and the loop rest 15 minutes after the emergency stop.
Performance impact: not measured. The snapshot loop reads the six parts at most once in 15 minutes and only after a task or run event.
Known limitations: see the plan's section 8. In short: decision records and reflections belong to the device, not a person; no brain tool for decisions (assumptions always empty); no model summary; a proposal applies nothing and has no Undo or before / after check; the capability pre-flight check is not called before a task starts; the page reads the six live parts on open and Refresh, not from events; record sentences are English in the Bangla interface; the page cannot be opened by voice.
Next steps: hand tests by the owner (switch on, ask the twelve questions by voice and by typing, look at the Self page in English and Bangla at the three window sizes, accept and dismiss a proposal, lock, emergency stop, People on with a non-admin); then the agent evaluation set (docs/AGENT_EVAL_PLAN.md).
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
| 19 Dec 2026 | `edb84bb` (desktop-agent baseline, T-041, before any code change of the wave) | Node · IPC · engine · jarvis-computer · typecheck · own UI | 1570 tests: 1559 pass, 11 skipped, 0 fail · 296 / 296, owed 0, unreachable 0 · 2948 OK, 35 skipped · 616 OK, 1 skipped · clean · 1586 pass (145 files). Times and details in `TESTING_STRATEGY.md`, "Desktop-agent baseline, 19 Dec 2026". App not started |
| 19 Dec 2026 | working tree on `edb84bb` + desktop-agent wave 1 (T-042 to T-046, not committed) | Node · IPC · engine · jarvis-computer · typecheck · own UI | 1586 tests: 1575 pass, 11 skipped, 0 fail · 296 / 296, owed 0, unreachable 0 · 3230 OK, 35 skipped (36 in another run of the same tree; the extra one is environment-dependent) · 616 OK, 1 skipped · clean · 1586 pass (145 files). Against the baseline: +16 Node tests (emergency-stop.test.js), +282 engine tests (8 new files), 1 new engine skip (test_action_checks: the non-Windows answers); no failure. App not started |
| 19 Dec 2026 | `edb84bb` + worktree `people-fixes` (T-041 review fixes, uncommitted) | Node · engine Python · computer Python · own UI · typecheck · IPC · build · smoke run (`jarvis-smoke`, People on / add and delete a person / off) | 1664 pass, 11 skipped (1675) · 3069 OK, 34 skipped · 616 OK, 1 skipped · 1640 pass (146 files) · clean · 298 / 298, owed 0 · OK · People switched on and off, a deleted name found 0 times in the identity files. No camera or microphone used |
| 19 Dec 2026 | `a97ed09` + worktree `NEMESIS-desktop` branch `wave2` (all eight wave-2 areas and the integration fixes, uncommitted) | Node · IPC · engine Python · computer Python · typecheck · own UI · Android unit · build · smoke run (`jarvis-smoke`) | 1961 tests: 1950 pass, 11 skipped, 0 fail · 308 / 308, owed 0, unreachable 0 · 3600 OK, 36 skipped (run before the integration fixes; no Python changed after it) · 635 OK, 1 skipped · clean · 1707 pass (152 files) · 63 pass, 0 fail · OK · "[Main] Renderer loaded" and "[Smoke] screenshot" printed twice, the home and the Status page seen in the screenshots. First Node run of the session: 1957 tests, 1 fail (D01, fixed above). No camera or microphone used |
| 19 Dec 2026 | `801ed97` + worktree `roamies` (Roamies ideas R1 to R3, R5, R7 to R18, integration pass, uncommitted) | Node · engine Python · computer Python · own UI · typecheck · IPC · build · smoke run (`jarvis-smoke`) | 2062 pass, 11 skipped, 0 fail (2073) · 3472 OK, 35 skipped · 616 OK, 1 skipped · 1797 pass (157 files) · clean · 332 / 332, owed 0, unreachable 0 · OK · renderer loaded, Home seen; new switches all off |
| 20 Dec 2026 | `f1f7e9e` + worktree `NEMESIS-self` (self-awareness SW-06, SW-07, SW-10 to SW-12 and the wiring, uncommitted) | Node · engine Python · own UI · typecheck · IPC | 2615 pass, 11 skipped, 0 fail (2626) · 3856 tests, 1 failure (a real-model diarize test timed out under load; alone 59 OK, 1 skipped), 38 skipped · 167 files, 1902 pass in the first full run; 2 time-outs in each of two later runs, in files this work did not touch, passing alone · clean · 360 / 360, owed 0, unreachable 0. Computer Python suite and build not run; the app was not started |
