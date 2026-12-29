# Final production readiness report (missions 13 and 14)

Branch `production-readiness-final` (pushed, not merged into main), 26 Dec 2026.

## Verdict: NOT READY

The code is in good shape: every automated check passes, the derived code is rewritten, and the security fixes are in. But several things that must be true before a paid release are not: legal clearance, code signing, a real auto-update path, installs on real machines, and hand tests of the hardware features. None of these can be closed from the code alone.

## Gate

| Area | Status | Evidence |
|---|---|---|
| Automated tests | GREEN | FINAL_TEST_REPORT.md: Node 4315/0 fail, vitest 2274, Python computer 315, voice 5906 (1 load flake, passes alone), tsc, IPC 439/439 |
| Security fixes | GREEN | SECURITY_FINAL_AUDIT.md: 41 findings; 9 fixed, 1 mitigated, 21 accepted, 10 open (2 Medium, 8 Low); no High open |
| Outbound-data policy | YELLOW | `outbound_guard` built and tested, off by default until the owner turns it on |
| Source independence | YELLOW | Every shipped code and prompt file under 8 % overlap; git history still holds the removed code; residual CSS and boilerplate overlaps need a lawyer's view |
| Licensing | BLOCKED | LICENSING_AND_PROVENANCE_FINAL.md: "Jarvis" trademark, logo authorship, Claude CLI download terms, research-only models (Lessac, GigaSpeech), GPL encoders in Linux/macOS PyAV wheels |
| Core features | YELLOW | FEATURES_A.md and FEATURES_B.md: 24 features traced, 28 defects fixed; most hardware features work in code but need a hand test; "My location" on the map is off on purpose; auto-update missing |
| Performance | GREEN | PERFORMANCE_AND_RELIABILITY.md: window under 1 s and home ready in about 2.6 s warm, 511 MB idle across 4 processes, no growth over 6 minutes, no orphans, shutdown under 1 s |
| UI | GREEN | UI_UX_FINAL.md: 33 views in English and Bangla, no cut text, no fake numbers, no stray "Jarvis" |
| Windows installer | YELLOW | Builds and passes the package check; unsigned; never installed on a clean machine |
| Linux and macOS | RED | Not run on real machines; macOS CI never run; Linux CI unit tests failing on main since 19 Dec |
| CI | RED | CI_CD_FINAL_REPORT.md: main red since 19 Dec; lock fix pushed; remaining Linux/Arch unit-test failure not diagnosed (logs need sign-in) |
| Code signing and updates | BLOCKED | No certificate; `RELEASE_KEYS` empty, so every update is refused; no updater wired |
| Auth production config | BLOCKED | Google sign-in publishing and real sign-in/payment not tested |

### Update, 27 December 2026 (Linux PC)

- Every suite passes on Linux for the first time since 19 Dec: Node 4360, Python computer 315, all 271 voice test files, tsc, IPC 440/440. The Linux failures were tests that used Windows paths, an approved prompt file that lagged a rewrite, an old local runtime, and one real bug: the delete check looped for ever on `/*`. CI itself has not been seen green yet (its logs need a sign-in).
- SEC-04, SEC-07 and SEC-41 are fixed: 7 findings stay open (2 Medium, 5 Low).
- The verdict stays **NOT READY**: signing, legal clearance, clean installs and the hand tests below are still to do.

### Update, 29 December 2026 (round 2, branch `cockpit-link`)

Branch `cockpit-link` is main plus the cockpit (the second interface, off by default) plus this round. Nothing here is on main. Windows 11 dev PC; no Linux or macOS machine was used.

**Verdict: NOT READY for a paid release, for the same owner-only reasons as before** (legal clearance, code signing and the update path, installs on clean machines, hand tests of microphone, camera and the real accounts). What code and tests can settle is settled: every automated check passes and no known code-level finding of Medium or higher is left open without a fix.

What changed, in eleven work lanes (each lane: a test that failed first, the fix, the lane's tests; then merged and re-tested here):

| Lane | Result |
|---|---|
| Security | SEC-09 fixed (a native confirmation before a saved key is shown or copied). SEC-15 fixed on the Node side and in the engine's records (Problems cut to 120 characters; a PIN or one-time code given in answer is masked in chat history, memory turns, Problems, every log line and the engine's log, security events and saved lines). SEC-03 narrowed (`frame-src` two video origins, `style-src`/`font-src` without `https:`, `connect-src` by scheme; the last part, `script-src 'unsafe-inline'`, is built behind `JARVIS_HUB_ORIGIN=1` and off until it has been seen in the running app). SEC-18 narrowed twice (lookups and fetches that carry data, pieces under the thresholds, read-then-send, inline code and encoded commands); what a pattern rule cannot see is listed in SECURITY_FINAL_AUDIT.md. |
| Lock and sign-in | New: while Face Lock is closed or nobody is signed in, only the lock screen's and the sign-in screen's own channels answer (`electron/services/held-channels.js`, one gate for every handler). Before, a script in the page could read memory, People and picture memory behind the lock screen. |
| Cockpit link | The link code is kept encrypted; `Origin: null` is refused; a large frame is refused before the code is right; wrong codes are counted per kind of caller; every cockpit window channel answers its own main frame only; links open over https and mailto only; a file that would run is told by the name Windows reads. |
| Data | BL-07 fixed (chat delete and rename happen in main). People store integrity check on open. Settings files written atomically; damaged files kept aside instead of replaced (reminders, voice settings, connectors, faces, boards, profile, consent, Face Lock by copy). Memory migration retries failed notes; memory restore never mixes an old WAL with a restored database. "Delete all my data" no longer gets its reminder tasks back on quit, removes systemd and launchd reminder units and the temp copy, and runs only in the start that holds the single-instance lock. The old-profile move lands in one step. Shutdown has an overall cap of 8 s with the stores closed in every case. A smoke run can never use the real profile or the real Documents folder. |
| Features | 13 defects fixed in the present interface (memory search stuck, upload question claiming success offline, browser clear/history/bookmark not checking the answer, wake word saying "Saved" when it could not listen, setup re-run replacing a character, payment claim replaced before the new one was stored, never-run lines dropped silently, double submits). Then: delete tells "already gone" from "refused", Google sign-in has a real cancel, onboarding shows failed parts after a language reload, main-side notices and dialogs in English and Bangla, reasons on disabled buttons. |
| Engine | Quick matcher (HS-08), download folder changes picked up while running (browser setting and the OS folder), provider error codes, an empty reply is told to the user, malformed tool calls refused (also app tools by schema), the engine ends its children before it exits, the outbound guard fails closed, Pillow opens outside pictures only as PNG, JPEG or WebP under byte and pixel caps (CVE-2026-137940 has no fixed release). |
| CI and packaging | Every action pinned to a commit; a Windows installer job; the dependency audit blocks; the package check fails without the cockpit. Installer rebuilt from this branch (`Jarvis-Setup-1.0.0.exe`, 373 MB, unsigned, 3373 asar entries, package check passes; never run). |
| Linux | The cockpit per session type. On X11: an input shape, the work area. On Wayland the app starts once more as an X11 client when the cockpit is chosen (the switch must be on the command line; a switch appended in main.js is too late), with COSMIC's own "above" and keys. Written and simulated only: docs/LINUX_SUPPORT.md has the hand test (11 steps). |

Gate changes against the table above:

| Area | Now | Evidence |
|---|---|---|
| Automated tests | GREEN | FINAL_TEST_REPORT.md, "Update, 29 December" |
| Security fixes | GREEN | SECURITY_FINAL_AUDIT.md section 7: SEC-09 and SEC-15 closed, SEC-03 and SEC-18 narrowed, nine new findings of which seven are fixed |
| Windows installer | YELLOW | Rebuilt with the cockpit inside, package check passes; unsigned; never installed on a clean machine |
| Linux and macOS | RED | Nothing was run on either; the Linux cockpit work is simulated |
| CI | UNKNOWN | Workflows repaired and pinned; the run on GitHub after this push has not been read (no `gh` here) |
| Everything marked BLOCKED | unchanged | owner only |

Left open on purpose, with the reason:

- `script-src 'unsafe-inline'`: the replacement is built and tested but switched off; it needs one look in the running app (Visual Hub page draws, streams and saves) before it becomes the default.
- SEC-18: a pattern rule cannot see data split over several commands, a read in one command and a send in a later one, or code in a script file. `outbound_guard` is the second net and is still off by default (owner decision 1 in the security audit).
- Face Lock reads an unreadable file as "off" by design (a half-written file must not shut the owner out); the file is now copied aside before it is written over.
- Windows `\Jarvis\reminder-*` scheduled tasks after "Delete all my data" still depend on the app's own removal succeeding.
- Language `auto` means English in main and in the page alike; following the OS language would have to change in both.
- Still English only: the failure line on the Google result page, messages from the background shown in the Chrome popup, two folder-picker titles, two clipboard messages. Tray labels change language after a restart.
- The engine does not end the whole process tree of its children on purpose (apps the user had it open must stay open).
- Page-open hitch in the cockpit: about 70 ms on the first frame of a page (measured before this round, not improved).

Hand checks this round asks for (none could be done here): the native key confirmation, lock and unlock with the app open, Google cancel, a second start during "Delete all my data", the wake-word line after the speech pack installs, Bangla notices and dialogs, `JARVIS_HUB_ORIGIN=1`, and the Linux list.

Run and build:

```
pnpm install
pnpm ui:build && pnpm start          # development run
pnpm run test:all                    # Node, IPC, both type checks, renderer
pnpm test:py && pnpm test:computer   # Python suites (need the runtimes)
pnpm dist && pnpm package:check      # Windows installer into release/
pnpm dist:linux                      # on a Linux PC
```

The cockpit: Settings, Interface, Interface style, "Use the cockpit"; back with "Classic interface".


## What was done in this mission

1. Baseline and architecture audits (missions 1 and 2).
2. Security audit and fixes (mission 3): sign-in fails closed, smoke overrides ignored in installed builds, emergency stop retried and covers Chrome control, "Delete all my data" covers every store, home error boundaries, wake-word tree kill, crash-loop guard, outbound-data guard.
3. Clean-room rewrite finished: all groups rewritten and on main; the last 8 shipped files reworded under 8 %.
4. 24 features traced end to end with 28 defects fixed, including a consent question before notes and to-dos first upload to an account.
5. Performance measured and UI walked in both languages; the smoke screenshot failure fixed.
6. CI lock fix (on main) and full provenance check in CI; installer rebuilt from this branch.

## Owner actions (only the owner can close these)

- Lawyer: the "Jarvis" name, logo authorship, Claude CLI download terms, research-only speech models, residual overlap and git history.
- Buy a code-signing certificate; create release keys; then wire the updater.
- Install on a clean Windows 11 PC, Ubuntu, Pop!_OS, Arch and a Mac.
- Hand tests: microphone conversation, wake word, whole-PC push-to-talk, screen hands and the stop key, awareness pictures, Google sign-in, face teaching, phone link, payment, reminders with the app closed.
- Decide: turn on `outbound_guard`; meeting-notes screen share needing a click; memory backup mirror on or removed.
- Change the PIN shared in chat.
- Read the Linux CI logs (signed in) or install `gh`, so the failing Unit tests step can be fixed.

## Handover

- **Repository:** `main` holds the clean-room rewrite and CI lock fix (df6902f). `production-readiness-final` holds main plus the security work, feature fixes and these reports; merge it into main when the owner agrees.
- **Engineering notes:** new main-to-page events must be added to the preload event allowlist; new outbound tools are covered by `outbound.py` only when listed in the local-only tool lists; `tools/provenance/sweep.js` remeasures the whole tree.
- **Testing:** commands in FINAL_TEST_REPORT.md; known load-sensitive tests listed there.
- **Outstanding work:** the open items at the end of each mission report, the 10 open security findings, and the owner actions above.
