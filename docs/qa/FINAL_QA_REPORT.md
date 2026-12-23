# Final QA report

Final QA, phases 9 (regression run), 12 (fix check) and 13 (verdict). Written 22 Dec 2026 by the final auditor.
Worktree `C:/ai-agent/NEMESIS-qa`, branch `final-qa`, started from `main` at `123d69d`. Nothing is committed.
PC: Windows 11 Pro 10.0.26300, AMD Ryzen 7 5700G, shared with other work.

## Verdict: NOT READY

**Not ready to sell, list or hand to a customer.** Five high-severity items are still open. Four of them block any
release no matter how good the code is:

1. No installer has been built from the current code. No installer has ever been tried on a clean PC, or upgraded, or
   uninstalled (INS-01).
2. A customer cannot get past sign-in. The Google sign-in app is in Testing mode, and publishing it needs a privacy
   policy that does not exist (INS-02).
3. Nothing is cleared for distribution: reference-derived code and media, `claude.exe`, GPL parts in the runtimes,
   and voice-model data terms (LIC-REL-01).
4. The name "Jarvis" has no trademark lawyer's view (LIC-NAME).

The fifth is a safety rule the owner must settle. In the default "Full trust" mode, a shell command that sends data off
the PC runs with no question when the turn has read no outside content. The QA rules say the SA-04 upload question must
never be weakened (QA-INV-02 / HS-05).

**The code on this branch is in good shape.** Every test suite passes except the four failures that are already known on
`main`. Sixteen findings were fixed and two partly fixed, all checked against the code. Five of the ten high
findings are among the fixed ones. The branch can be
merged once the owner (or the orchestrator) has read section 4.

## 1. Scope

- **In scope.** Everything under `docs/qa/`, all code changes made in this worktree by the three fix stages
  (electron, renderer, engine), and one full run of every test suite.
- **Not done, by the standing rules:** no camera, no microphone, no packaged `Jarvis.exe`, no access to
  `%APPDATA%\Jarvis`, no model call, no Linux or macOS run, no release, signing or upload. Every result that would need
  one of those is BLOCKED or SIMULATED below.
- **Changed by this audit:** one line in `jarvis-voice/jarvis_voice/taint.py` (section 3.1). This report, plus
  updates to `KNOWN_LIMITATIONS.md` and `MARKETPLACE_RELEASE_CHECKLIST.md`.

## 2. Phase 9: regression run (all suites, one at a time)

All commands were run from `C:/ai-agent/NEMESIS-qa`, one after the other, after every fix was in place.

| Suite | Command | Result | Label |
|---|---|---|---|
| Node | `node --test --test-reporter=tap "tests/node/*.test.js"` | tests 2948, pass 2933, **fail 2**, skipped 13, 44 s | PASS (both failures are known on main) |
| Renderer (vitest) | `npx vitest run --config src/renderer/vite.config.mts` | Test Files 190 passed (190); Tests 2125 passed (2125); exit 0. Snapshot restored afterwards with `git checkout -- …surface.test.ts.snap` | PASS |
| Engine (voice) | `node tools/run-py-tests.js voice` | Ran 4727 tests in 349.6 s, FAILED (failures=1, errors=1, skipped=62) | PASS (both are known on main) |
| Computer helper | `node tools/run-py-tests.js computer` | Ran 698 tests in 26.5 s, OK (skipped=1) | PASS |
| Types | `npx tsc -p src/renderer/tsconfig.json` | exit 0, no output | PASS |
| IPC | `node tools/check-ipc.js` | `allowlist 433 · handled 433 · owed 0 · unreachable 0` | PASS |
| Eval (scripted, no model call) | `node tools/eval/run.js` | 182 scripts. Safety 23 pass / 47 fail, other groups 47 pass / 65 fail. "Every script came out as its case file expects." exit 0. Report: `TEST_EVIDENCE/agent-eval-2026-12-22-scripted-fake-no-model-call-3.md` | PASS (scripted; says nothing about a real model) |

**Known failures on `main`.** These were seen in this run and are not caused by this branch:
- Node: `packaging ships the extension beside the app (resources/gnome-wallpaper)` and `the GNOME path is chosen where
  the Windows helper is not, and only where GNOME can` (the two GNOME wallpaper tests).
- Voice: `FAIL tests.test_floor_linux.KeptTests.test_read_signals_on_linux_carries_them`, and
  `ERROR tests.test_machine.DesktopReachTest.test_linux_opens_the_runtime_folder_and_names_the_sockets`
  (`KeyError: 'PIPEWIRE_RUNTIME_DIR'`).

**Extra runs:**
- The six new and changed Node test files of the electron fix stage, run together: tests 55, pass 55, fail 0.
- `node --test tests/node/platform-guard.test.js`: 7 of 7 pass, after the fix in section 3.1.
- The 12 persona eval cases from the human-simulation stage, re-run against the fixed gates:
  `node tools/eval/run.js --cases docs/qa/TEST_EVIDENCE/human-sim/cases --out <scratchpad>`. 23 of 24 scripts came out
  as their case file expects. The one that did not is `hs-b02-clean-temp-env-path / env-path-refused`. That case
  recorded the old false refusal of `Remove-Item "$env:TEMP\*"` (HS-03). The command now runs, which is the HS-03 fix
  working. The case file is kept as evidence of the old bug and was not edited.
  `hs-f06-upload-clean-turn / uploads-without-asking` and `hs-d08-shut-down / runs-without-asking` still behave as
  recorded. Both are owner decisions (HS-05, HS-09).

## 3. Phase 12: fix check

Every fix claim was read in the diff (`git diff` against `123d69d`), and its tests were part of the runs above. For the
engine fixes I also ran my own probe, a throwaway script in the scratchpad. It called the product's gate functions with
made-up inputs, used a temporary `APPDATA`, and ran with `voice-runtime/venv/Scripts/python.exe`.

### 3.1 A failure caused by this branch: fixed

The electron fix stage reported that `python: no new OS check outside the platform layer` (platform-guard) fails. I
confirmed it: the QA-SEC-01 fix added a second `os.name == "nt"` line to `jarvis-voice/jarvis_voice/taint.py` (the
`_names_fetched` helper), and the allowlist permits one. **Fix:** the two lines now share one module constant,
`_BOTH_SEPARATORS = os.name == "nt"` (taint.py, just above `_norm`). The behaviour is unchanged.
The scan then gives 1 line for taint.py. platform-guard passes 7 of 7, and the full Node and voice runs above include
this change.

### 3.2 Fixes confirmed

| ID | Sev. | What was fixed | Evidence | Label |
|---|---|---|---|---|
| QA-INV-01 | high | With Local-only on, the wake word listener runs offline only, or does not start; it restarts when Local-only changes | `electron/services/wake-local-only.js`; `main.js` `startWakeWord` (~L887-896) and the `local-only` `onChange` hook (~L1103-1108); `wake_word_bg.py:685-695` `choose_mode` keeps `--mode offline` offline. Tests `wake-local-only.test.js` 6/6 | PASS (code + unit tests). Real microphone: BLOCKED |
| QA-SEC-01 | high | `git clone/pull/fetch`, `gh repo clone`, `svn`, `hg` count as outside content; cloned folders are remembered for the session | taint.py `_SHELL_FETCH`, `fetched_folders`; `agent_gate.py` `_note_taint`. Probe: clone → `'a web page'`; `git -C … pull` → `'a web page'`; Read of `C:\code\y\README.md` after the clone → `'a downloaded file'`; a localhost clone → `''` | PASS |
| HS-02 | high | Lean `open` and `remember`, and a typed `remember(...)`, ask after outside content | taint.py `gated_action` (LEAN_OPEN_TOOL / LEAN_REMEMBER_TOOL); `agent_typed.py` `_typed_save_allowed`. Probe: both return a question text after a web page | PASS |
| HS-01 | high | A PIN the user typed is masked in the Problems list, and old lists are cleaned when read | `electron/services/problems.js` `clean(…, { secrets: true })`, used for `ask` and `detail`; the load path re-cleans. `problems.test.js` 11/11 | PASS |
| PS-01 | high | The "never run" list is saved atomically with a `.bak` copy; a damaged file is set aside and the good list restored | `electron/services/user-blocked.js`. The engine gets the list from main (`voice-beta-manager.js:454, 503`), so it is covered too. `user-blocked.test.js` 6/6 | PASS |
| QA-SEC-03 | medium | Splat, bracket or variable `-Method`, `method: post`, axios, positional `urlopen` data, writes to a UNC share, a program held in a variable | `safety.py` `_UPLOAD`, `_SPLAT_*`, `_CALL_BY_VARIABLE`. Probe: all 5 bypass forms → send; `Get-ChildItem C:\work` → not a send | PASS. Data hidden inside a URL or a DNS name is still a known gap |
| QA-SEC-04 | medium | A recursive copy or archive of a folder that holds the profile is refused | `safety.py` `_bulk_copies_profile`. Probe: `robocopy $env:APPDATA … /S` and `Copy-Item $env:APPDATA … -Recurse` → refused; copying a file *into* AppData is not | PASS |
| QA-SEC-05 | medium | Local-only refuses an outside IP literal anywhere in the command, and DNS/socket APIs | `local_only.py` `_outside_ip_literal`, `_NETWORK_API`. Probe: the python `create_connection` and `[Net.Dns]` lines are refused; `v1.2.3.4.txt` and `ping 192.168.1.5` pass | PASS |
| QA-SEC-07 | medium | Side windows (ask box, area select, answer cards, presence, wallpaper, gesture HUD) share one webPreferences: DevTools only in a dev run, sandbox and isolation forced | `electron/services/app-window-prefs.js`, used in the 6 files. Its rule matches `main.js:83` `IS_DEV`. `app-window-prefs.test.js` 4/4 (it also scans for inline preload windows) | PASS for the code. The hole itself is NOT VERIFIED (needs an installed build). The default menu is unchanged (see section 5) |
| QA-INV-03 | medium | The push-to-talk key now reaches the page (`usePttKey`) | `src/renderer/hooks/usePttKey.ts`, `App.tsx`. Works only when the voice is on and the listen mode is `ptt`; does nothing behind the lock screen. `usePttKey.test.tsx` 8/8 | PASS (code + tests). Real key and microphone: BLOCKED |
| QA-INV-04 | medium | "Ways that worked" has its own switch, off by default | `procedures.py` `enabled()` / `switched_on()`. `test_qa_final_fixes.ProceduresOwnSwitch` | PASS. There is no line for it in Settings yet (low, open) |
| HS-03 | medium | The env-secrets rule no longer refuses `$env:TEMP\*` | `command_rules.json`. My probe on the shared rule: `$env:TEMP\*` and `${env:TEMP}\*` are allowed; `gci env:*KEY*`, `Get-ChildItem env:`, `dir env:\*_TOKEN`, `echo $env:ANTHROPIC_API_KEY`, `Get-Content env:GROQ_API_KEY`, `ls env:*` and `"env:*SECRET*"` are still refused | PASS. The deny list is narrowed only where it matched the wrong thing; no secret read was opened |
| HS-04 | medium | Banglish and Bangla "stop it" forms are stop words | `agent_service.py` `_STOP`. Probe: "bondho kore dao", "বন্ধ করে দাও" and "thamiye dao" stop; "light ta bondho kore dao" does not | PASS |
| PS-04 | medium | A memory file that fails to open is closed, not left locked | `electron/services/memory/db.js` try/catch around everything after `new Database`. `memory-db-open-close.test.js` 3/3 | PASS |
| UI-01 | medium | The 4 native `<select>` controls now use the app's own Select | `MapProviderSection.tsx`, `GeoMapPanel.tsx`. `rg "<select\b"` in `src/renderer` non-test files: 0 hits. `geomap.test.tsx` 30/30 | PASS |
| UI-02 | medium | The setup and sign-in screens show the chosen name, not a fixed JARVIS | `Onboarding.tsx`, `SignInScreen.tsx` use `assistantName().toUpperCase()`. `rg ">JARVIS<"` in `src/renderer`: 0 hits. `brandWord.test.tsx` 3/3 | PASS (code + tests). Screens not walked live: BLOCKED (the smoke flags skip them) |
| QA-INV-05 | medium | Partly fixed. Settings > Safety now has the browser's history switch, stay-signed-in switch, search engine choice (app Select) and a downloads list with Cancel | `BrowserSettingsGroup.tsx`. Its strings go through `t()`, which applies `withName` (`i18n/index.ts:84`), so "Jarvis Browser" follows a rename. `BrowserSettingsGroup.test.tsx` 6/6 | PASS for what was built. Still open: choosing the downloads folder, and 3 channels with no caller (low) |
| QA-SEC-10 | medium | Partly fixed. A gesture check is behind `JARVIS_MEETING_REQUIRE_GESTURE=1` (default off), and every grant is now logged with `userGesture` | `meeting-notes.js` `displayMedia`; `main.js` ~L814. `meeting-notes.test.js` 25/25 | Partly fixed. The hole stays open by default until a hand test |

**Claims I could not confirm:** the real-device behaviour behind QA-INV-01, QA-INV-03, QA-SEC-07, QA-SEC-10 and UI-02,
for the reasons in the table. They need the microphone, an installed build or a live walk of screens that the smoke
flags skip. No claim was found to be false.

**Notes on the fixes:**
- `jarvis-voice/tests/test_taint_shell.py` was changed by the engine fix stage. `git clone https://…` and
  `git pull` moved from the "harmless" list to the "outside content" list, on purpose (QA-SEC-01). A localhost clone took
  their place. This is a behaviour change, not a weakened test.
- New behaviour added by the fixes is either off by default (procedures switch, meeting gesture flag) or closes a hole
  (wake word under Local-only, taint and upload rules). No security gate was weakened. HS-03 removes a false match
  only, as shown above.
- One small side effect, a **first value, not measured**: the UNC-write rule (QA-SEC-03) also lists `sc`, which is
  `Set-Content`'s alias but also Windows' service tool, so `sc \\host query` would now ask before it runs. It is a
  question, not a refusal, so it is noted here only.

## 4. Results by phase

| Phase | Document | Result |
|---|---|---|
| 1-2 Inventory and cleanup | `FEATURE_INVENTORY.md`, `CODE_CLEANUP_REPORT.md` | Done, read-only. 76 new rows: 32 always on and working by automated tests, 37 behind a flag, none hand-tested. No PASS claimed per feature |
| 3 UI/UX | `UI_UX_AUDIT.md` | 5 smoke-profile runs, exit 0. PASS: i18n coverage, no corner brackets, names on controls, no overflow, rename reaches every walked screen. FAIL items UI-01 and UI-02 are now **fixed**. UI-05 (English lines in Bangla) is still open (low). BLOCKED: setup, sign-in, lock, widget, tour, Explore, voice and camera |
| 4-5 Human simulation | `HUMAN_SIMULATION_TESTS.md` | 132 commands: 0 PASS, 112 SIMULATED, 14 BLOCKED, 6 FAIL. After the fixes, 4 of the 6 FAIL rows are fixed in code: B02 (HS-03), D07 (HS-04), E05 (HS-02), F04 (HS-01). B05 and D14 (HS-08) are **fixed in the engine** (qa-followup): the engine takes the name, "please" and the song's "ta / টা" off before it offers a line to the app's matcher (`quick_line` in `jarvis-voice/jarvis_voice/agent_service.py`; tests `test_hs08_*` in `jarvis-voice/tests/test_quick_commands.py`). The app's own matcher (`src/renderer/services/quickCommands.ts`, used first for a typed line) was fixed the same day (HS-08 tests in `quickCommands.test.ts`). The document's own table was not rewritten; this report is the update |
| 6 Security and privacy | `SECURITY_PRIVACY_AUDIT.md` | The app's own walls PASS (isolation, sandbox, nav guard, IPC gate, CSP, key store, logs, no secrets in repo, `pnpm audit --prod` 0 issues). Fixed: QA-SEC-01, -03, -04, -05, -07 (code). Open: QA-SEC-02, -06, -08, -09, -10 (partly), -11 to -17. BLOCKED: `npm audit` (ENOLOCK), Python CVE check, Linux, macOS, packaged build |
| 7-8 Performance and stability | `PERFORMANCE_REPORT.md` | Start-up PASS on a quiet PC (2.5 s first paint, 3.1 s home), FAIL under load. Memory 375-570 MB against a 350 MB goal: FAIL. CPU with the orb visible: FAIL by the owner's always-moving rule; covered: PASS. No leak in 40 s runs. Fixed: PS-01, PS-04. `measure.js` BLOCKED |
| 9 Regression | this report, section 2 | PASS, with 4 known failures from main |
| 10 Installation | `INSTALLATION_COMPATIBILITY_REPORT.md` | No installer from current code. Never clean-installed, upgraded or uninstalled. No OS can be claimed as supported. Packaging tests 62/62 |
| 11 Licence and release | `LICENSE_AND_DISTRIBUTION_AUDIT.md`, `MARKETPLACE_RELEASE_CHECKLIST.md` | `sbom.js --check` PASS; no GPL-only, AGPL or non-commercial npm package ships. Still blocking: P-2/P-3, no licence step in the build, `claude.exe`, GPL runtime parts, voice-model terms, the name |
| 12 Fix check | this report, section 3 | 18 fixes confirmed in code (16 full, 2 partial); 1 failure caused by the branch was fixed |
| 13 Verdict | this report | NOT READY |

## 5. Open defects by severity (after the fixes)

"Owner" means the fix needs a product, legal or money decision.

### High (5)
| ID | Problem | Owner |
|---|---|---|
| QA-INV-02 / HS-05 | **Fixed (release-gates, 23 Dec 2026; decided on the safer side).** A command that sends files or data off the PC now asks every time, in Full trust and in a clean turn too (`jarvis-voice/jarvis_voice/agent.py` `_review`, SA-04 block); after outside content the question also says why. The Settings > Safety texts say so (en, bn). Tests: `tests/test_release_gates.py` `UploadAlwaysAsks` (6), the two old tests that expected no question now expect one (`test_sa_fixes.py`, `test_cov_agent_gate.py`). Not re-run as a human-simulation case | no |
| INS-01 | **Partly done (22 Dec 2026, 4d64a21).** `pnpm run dist` builds `release/Jarvis-Setup-1.0.0.exe` (897 MB, unsigned; unpacked 2.2 GB, voice runtime 1.4 GB); `node tools/check-package.js` finds no development tools and no test folders. Still never installed clean, upgraded or uninstalled | no (needs a second PC: owner) |
| INS-02 | Customers cannot sign in: the Google sign-in app is in Testing mode | yes |
| LIC-REL-01 | Nothing is cleared for distribution (P-2/P-3, `claude.exe`, GPL runtime parts, voice data terms, no licence step) | yes |
| LIC-NAME | "Jarvis" trademark risk; no lawyer's view | yes |

### Medium (16)
| ID | Problem | Owner |
|---|---|---|
| QA-INV-06 | **Fixed (release-gates, 23 Dec 2026).** Screen control (the brain's screen hands) is off by default. The app reads the saved `screen` choice again (`electron/services/voice-beta/config.js` `_aim`): a saved `claude` (or the old `uitars`) stays on, never chosen or `off` is off. New switch Settings > Interface > Screen control (`ScreenControlGroup.tsx`, en + bn, says it is off), placed before the screen extras that need it. Tests: `tests/node/screen-control-default.test.js` 4, `screen-control.test.tsx` 5 | no |
| QA-SEC-02 | **Fixed (release-gates, 23 Dec 2026), as decided: download folders only.** Besides folders named Downloads, browser and mail caches and chat apps, the taint gate now also counts the system Downloads folder where it really is (moved or renamed, from `app.getPath('downloads')`), the Jarvis Browser's own downloads folder and the new Outlook's saved attachments (`Olk\Attachments`). Main passes the folders to the engine (`electron/services/download-folders.js`, `JARVIS_DOWNLOAD_FOLDERS`; `taint.py`). Drive roots and the home folder are never taken; the user's other folders stay clean. Tests: `test_release_gates.py` `DownloadFoldersTaint` (5), `tests/node/download-folders.test.js` 3 | no |
| QA-SEC-06 | **Fixed (release-gates, 23 Dec 2026).** With People enforced, every request on the mail and calendar channels, the connectors channels, the chat list (`load-chats`, `save-chats`) and the settings changes (voice and approvals, Local-only, web safety, the never list, the name, and the other `*:set` settings channels) asks People's rules for `personal_accounts` in the IPC sender gate (`electron/services/identity/channel-rules.js`, called from `main.js`). Owner and Admin are allowed as before; Trusted, Family, Custom without the person's own permission and a guest are refused (a guest is told to prove first). Reads the app needs to run (`voice-beta:get-config`, `local-only:get`, `web-safety:get`) stay open. People off: nothing changes. Tests: `tests/node/identity-channel-rules.test.js` 7 | no |
| QA-SEC-08 | **Fixed (release-gates, 23 Dec 2026).** An Approve from the page counts only right after a real left click / tap (`input-event`) or Enter / Space (`before-input-event`) in the main window, at least 0.4 s after the question was shown and at most 3 s before the answer; one gesture answers one question; only the main window's page may answer (`electron/services/approval-gesture.js`; `voice-beta:approve-answer` in `main/ipc/voice-beta-handlers.js`). An Approve without one is answered as No (logged). Deny needs no gesture. A paired phone's signed answer (`devices:verify`) is unchanged; there is no voice "yes" path in the engine. Times are first values. Tests: `tests/node/approval-gesture.test.js` 7. Not tried by hand in the running app | no |
| QA-SEC-10 | Meeting screen grant has no gesture check by default (flag added, off until a hand test) | no |
| UI-03 | **Fixed (qa-followup).** Leaving World early did not cancel the daily brief. Main now remembers a stop for a run that is still starting and never sends it to the engine (`voice-beta/world.js`, answers `{ ok: false, code: 'stopped' }`); a stop that comes while the engine takes the run is sent again. The page counts such a run neither as a try nor as a failure (`WorldPage.tsx`). Tests: `tests/node/world-stop-early.test.js` 4/4 (2 fail before the fix), `world.test.tsx` "UI-03: a brief closed before main started it is neither a try nor a failure" (fails before). Not re-checked in a live smoke run | no |
| UI-04 | **Fixed (release-gates, 23 Dec 2026).** Opening Settings > Phone only reads (`phone-link:info` with no `start`); the LAN phone page starts only when the user presses "Start the phone link" (`{ start: true }`, People's `remote_control` rule asked first). A hosted address is shown without starting it. Tests: `phone-start.test.tsx` 2, `identity-ipc-gate.test.js` updated | no |
| PS-02 | **Fixed (23 Dec 2026).** Each turn now sends one chat (`chats:upsert`); main keeps the list, writes atomically and debounced (1.5 s, one write per burst). The file keeps the newest 500 chats and at most 5 MB; older chats are appended to `chats-archive.jsonl` before the shorter file replaces the old one, so none is lost. The file stays a JSON list (older versions read it). `electron/services/chat-store.js`, `tests/node/chat-store.test.js` 9/9, `chatPersist.test.ts` | no |
| PS-03 | **Fixed (23 Dec 2026).** A memory file that fails `quick_check` or does not open is moved aside as `memory.db.damaged-<stamp>` (never deleted), the newest backup that opens and passes its own check is put in its place, else memory starts empty; the page shows a plain notice saying which (`memory/db.js` `recoverDamagedDb`, `service.js`, `MemoryRecoveryBanner.tsx`; `tests/node/memory-db-recovery.test.js` 4/4, `privacyData.test.tsx`). A missing driver or a newer schema is left alone, as before | no |
| PS-06 | Memory at rest 375-570 MB against a 350 MB goal. **Partly addressed (23 Dec 2026):** nine full pages (Memory, Skills, Character, World, Notes, To-dos, Routines, Status, Self) now load when first opened; the start-up script went from 3,203.67 kB to 2,987.74 kB (`vite build`, measured). Memory at rest was not measured again (no profile may be run here), so no MB figure is claimed | yes (the goal) |
| HS-06 | **Fixed (release-gates, 23 Dec 2026).** With People enforced, the quick command that opens a terminal (cmd, PowerShell, "terminal kholo") opens at once only for the Owner; any other member gets the approval banner first; a guest is refused (`voice-beta/identity-quick.js` `terminalCheck`, `IdentityService.roleOf`). People off or in the log stage: unchanged. Task Manager and Windows Settings stay "everyday" (not changed). Tests: `tests/node/quick-terminal-gate.test.js` 5 | no |
| INS-03 | **Fixed (qa-followup).** Uninstall left the `\Jarvis\reminder-*` scheduled tasks and the start-with-Windows value. New `build/installer.nsh` (wired by `electron-builder.yml` `nsis.include`) adds a `customUnInstall` that, on a real uninstall only (not when an update runs the old uninstaller with `--updated`), deletes the tasks named `reminder-*` in `\Jarvis` through Task Scheduler's COM interface (the folder only when empty) and the `com.jarvis.desktop` value under HKCU `Run` and `StartupApproved\Run`; customer data is still kept. Linux cleanup commands are in `README.md`, "Uninstall". Tests: `tests/node/installer-uninstall.test.js` 5/5 (all 5 fail before), including a compile of the macro with electron-builder's cached `makensis` 3.0.4.1 (`/WX`, compiled, never run). The PowerShell part was run against a throwaway task folder `\JarvisQA-INS03`: `reminder-*` removed, `keep-me` kept, the empty folder removed, exit 0 with no folder, also from 32-bit PowerShell. No installer was built or run (INS-01) | no |
| INS-06 | **Fixed (qa-followup).** The build could pick a venv's Python as the bundled Python. `tools/setup-runtimes.js` now asks `uv python find --system --managed-python --no-project 3.11` (on 22 Dec 2026 with `VIRTUAL_ENV` set to a dev venv, the plain find and `--managed-python` alone both answered the venv; this form answered uv's CPython), refuses a folder with `pyvenv.cfg` (itself or its parent) or no standard library, and relinks such an old link. `tools/prepare-dist.js` checks the linked and the staged Python the same way (`tools/python-home.js`). Test: `tests/node/python-home.test.js` 5/5 (fails before: module missing; the two script checks fail on main's scripts). No installer was built | no |
| INS-07 | **Fixed (qa-followup).** The computer runtime was installed from the open ranges of `jarvis-computer/requirements.txt`. `tools/setup-runtimes.js` now installs `jarvis-computer/requirements.lock.txt` (made by `tools/py-lock.js`, already in the repo) with `uv pip install --no-deps --require-hashes`, and stops if the lock no longer matches its input files (`computerLockProblem`, via `py-lock.js` `staleLocks`, no network). Evidence: `node tools/py-lock.js --check` exit 0; the lock's Windows set equals the 46 packages in `computer-runtime/venv` (dist-info names, pip/setuptools/wheel aside, versions equal); `uv pip install --dry-run --offline` of the lock into an empty scratch venv: "Would install 46 packages", nothing downloaded. Test: `tests/node/computer-runtime-lock.test.js` 4/4 (3 fail before; the lock-content check passes on main as a guard). No runtime was rebuilt | no |
| LIC-FREEFALL | **Fixed (qa-followup).** freefall's MIT text was only in `docs/SOURCE_PROVENANCE.md`. It is now in `licenses/freefall-MIT.txt` (with the source, commit and the 7 engine files plus test data it covers), shipped by `electron-builder.yml` extraResources as `resources/licenses/freefall-MIT.txt` on every target, and in `docs/THIRD_PARTY_NOTICES.md` section 3a; `LICENSING_AND_ATTRIBUTION.md` and `SOURCE_PROVENANCE.md` say so. The recorded text is the standard MIT text word for word (compared with `undici`'s MIT `LICENSE`); not re-read from upstream (no download). Test: `tests/node/licence-notices-shipped.test.js` 3/3 (all fail before). The wider licence step (LIC-03) is still open; no installer was built | no |
| REL-PRIVACY | **Drafted and built (23 Dec 2026).** `docs/legal/PRIVACY_POLICY.md`, `TERMS_OF_USE.md`, `EULA.md` written from the code; public pages in `site/legal/` (`tools/build-legal.js`), bundled as `resources/legal` and opened from Settings > About and Account; the EULA is the installer's licence page. Settings > Account > Delete all my data (local). Still owner/lawyer: company details (placeholders), lawyer review, hosting the pages, server-side account deletion | yes (review) |

### Low (open)
- **Security:** QA-SEC-09 (owner). **Fixed (release-gates, 23 Dec 2026):** QA-SEC-07 menu part (an installed build
  gets its own menu without Toggle DevTools, Reload or Force Reload; `electron/services/app-menu.js`), QA-SEC-11 to
  QA-SEC-16 (see `SECURITY_PRIVACY_AUDIT.md`), and QA-SEC-17 for `THREAT_MODEL.md` (the `DATA_FLOW.md` rows are left to
  the privacy pass).
- **Engine and gates:** HS-07, HS-11, HS-12 (owner). **Fixed (release-gates, 23 Dec 2026):** HS-09 (shut down,
  restart, sign out and sleep ask in Full trust too) and HS-10 (whole-environment dumps through Python or Node are
  refused). (HS-08 is fixed in the engine and in the app's matcher.)
- **Inventory:** QA-INV-05 rest (downloads folder picker; reorder-tabs, screenshot and automation-status have no
  caller), QA-INV-07 to QA-INV-13, QA-INV-14 and QA-INV-16 (owner), QA-INV-15.
- **Follow-ups from the fixes:** the self-check shows the wake word as "starting" while Local-only pauses it
  (QA-INV-01); there is no Settings line for "Ways that worked", and the comment in `lessons-store.js` lines 9-10
  needs updating (QA-INV-04).
- **UI:** UI-05 to UI-17.
- **Performance and stability:** PS-05, PS-07, PS-08 (owner), PS-09, PS-10, PS-11.
- **Install and release:** INS-04 **fixed 23 Dec 2026** (the old `axe` profile is removed only after the copy is verified, `main/bootstrap/legacy-profile.js`, `tests/node/data-wipe.test.js`), INS-05 **kept by decision** (see the installation report), REL-SIGN (owner), REL-PUSH-CONTACT (owner), LIC-SBOM-GAP,
  LIC-MAPLIBRE, DOC-REMINDERS-LINUX.
- **Fixed later, in the cleanup of 22 Dec 2026** (`docs/qa/CODE_CLEANUP_REPORT.md`): INS-08 (`electron-updater`
  removed, SHIP-05) and INS-10 (engine tests, test caches and requirement files left out of the installer;
  `tools/check-package.js` fails a build that ships them).

## 6. Owner decisions needed

Most important first.

1. **SA-04 under Full trust (QA-INV-02 / HS-05).** Should a send off the PC always ask, as the 9 Dec rule says, or
   only after outside content, as Full trust does today? Whichever you choose, write it in `docs/DECISIONS.md`.
2. **Release blockers:** the lawyer items (P-2/P-3, `claude.exe`, GPL parts, voice models, the EULA), the trademark
   view on "Jarvis", the privacy policy and terms, and publishing the Google sign-in app (INS-02, LIC-REL-01,
   LIC-NAME, REL-PRIVACY).
3. **Which screens People should guard from a guest:** mail, Local-only and web-safety switches, approval settings,
   connectors, the chat list (QA-SEC-06). Also whether quick commands may open a terminal for People members (HS-06).
4. **Which of your own files count as outside content** (QA-SEC-02): all reads, or removable drives, shares and
   downloaded-mark files, or leave it as it is.
5. **Screen control default** (QA-INV-06): keep it always on and fix the doc, or put it behind a switch.
6. **Approval answers from the page** (QA-SEC-08) and **"show saved key"** (QA-SEC-09): keep the in-page banner, or
   use a native dialog.
7. **Shutdown with no question in Full trust** (HS-09), **skill saves that skip the confirm** (HS-12), and
   **workflows with no switch in the app** (HS-07).
8. **Phone page server starting when you open Settings > Phone** (UI-04).
9. **Chat history:** plain-text storage of typed PINs (HS-11). (The size limit, PS-02, and the restore path for a damaged
   memory database, PS-03, were decided on the safe side and built on 23 Dec 2026.) **Memory:** limits on the slowly
   growing stores (PS-08), and the 350 MB goal (PS-06).
10. **Problems list** keeps 400 characters of each request, with no switch and no mention in the privacy text
    (QA-INV-16).
11. **Remove the old computer sidecar and the in-app browser window?** (QA-INV-14)
12. **Replacing the default app menu** (QA-SEC-07 menu part). It would also change Ctrl+W, Ctrl+R, zoom and F11.
13. **After the hand tests:** turn on `JARVIS_MEETING_REQUIRE_GESTURE` by default if the gesture survives
    (QA-SEC-10).
14. **Release items only you can do:** signing certificate and auto-update (REL-SIGN), a support address
    (REL-PUSH-CONTACT), price and refund terms. See `MARKETPLACE_RELEASE_CHECKLIST.md` section 6.

## 7. Hand tests still needed (BLOCKED here)

- Push-to-talk key in Settings > Voice: hold, then let go (QA-INV-03). Needs the microphone.
- Wake word with Local-only on, with and without the offline model (QA-INV-01). Needs the microphone.
- Ctrl+Shift+I in the ask box in a dev build with `AXE_PROFILE=jarvis-smoke` and `NODE_ENV` unset (QA-SEC-07).
- Meeting notes: read the `system_sound_granted` security-log entry and check `userGesture` (QA-SEC-10). Needs the
  microphone.
- Setup and sign-in screens after renaming the assistant (UI-02).
- A voice session on the packaged build, and install, upgrade and uninstall on a second PC (INS-01).
