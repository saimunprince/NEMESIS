# Round 4 final validation

Dates: 30 December 2026 to 2 January 2027. Branch: `production-readiness-r4`, cut from `production-readiness-r3` at `ccb41019`; last code commit `884dd333`.
This round did not change `main`. The owner's own work moved `main` from `6cbf5c2c` to `2dd28c14` (17 commits) while the round ran; see section 8.

Every statement below carries one of five labels, so that nothing tested with a stand-in is read as tested in the product:

| Label | Meaning |
|---|---|
| **APP** | Seen in the actual running application (development build, smoke mode, a test profile) |
| **AUTO** | Proved by an automated test that runs the real code |
| **MOCK** | Proved only with a stand-in for the real part (a fake dialog, a fake engine, a fake network) |
| **NOT TESTED** | Not exercised in this round |
| **BLOCKED** | Cannot be done here; needs something outside this PC or outside engineering |

## 1. Baseline (step 1)

| Check | Result |
|---|---|
| Branch and HEAD at the start | `production-readiness-r3` at `ccb41019`, same as `origin/production-readiness-r3` |
| Working tree | clean, no stashes |
| `main` | `6cbf5c2c`, same as `origin/main`, unchanged since the round 3 baseline; `main` is an ancestor of the round 3 tip, so a fast-forward is possible |
| Round 3 against `main` | 91 files, 3565 lines added, 151 removed; 24 new files (code, tests, one eval case); no database schema or migration file touched; no new dependency (one build-permission entry for `better-sqlite3` removed) |
| GitHub Actions on the round 3 tip | run 52696849717 on `ccb41019`: 8 of 8 jobs succeeded (read through the public API after the run finished) |
| Earlier green runs | 52690990314 on `56e2df8b` and 52695715371 on `e411cc81`, both 8 of 8 |

## 2. The open defects from round 3 (step 2)

All labels in this section are **AUTO** unless a row says otherwise. Ids beginning R4-URL and R4-DATA are described in SECURITY_FINAL_AUDIT.md, section 9.

| Finding | What was wrong | What was done | Regression tests | What remains |
|---|---|---|---|---|
| R3-AI-6, claims of completion | The guard went by a list of wordings | The turn keeps a record of every acting tool call and its outcome (done, failed, missing, refused, declined, waiting, unfinished). A turn that was a command and acted on nothing has its completion wording replaced by the honest line; a failed, refused or declined step that the reply does not admit is named, in English, Banglish and Bangla. Wording is only a signal for which sentences to hold | `tests/test_honesty_record.py` (58; 23 failures and 17 errors before), `test_r4_honest_line.py` (17), 16 new scripted evaluation runs; 0 of 80 correct replies changed | A claim about a different action than the one that succeeded; a failed action followed by a different successful one of the same family; a request not recognised as a command. With the real local model (9 cases, 2 runs): 7 pass; the other 2 fail because the small model misreads the Banglish request, and in each the engine still added the true line. No real run exists for the old code, so there is no before-and-after number |
| R3-AI-7, tool history | A second run of a tool took over the first one's row, so a failed run vanished | One row per call in the chat and the steps panel, with times; an id that comes back after its run finished gets a new row. The engine's run record keeps every attempt (start, duration, status: ok, failed, refused, held, cancelled, interrupted, unfinished; no arguments, no result text), capped at 60 per run, and the last 50 runs are kept across restarts in `tool-stats.json`; older files load unchanged | `chatMachine.attempts.test.ts` (10; 8 failed before), `MessageList.attempts.test.tsx` (3), `test_r4_run_attempts.py` (12), `tests/node/r4-run-attempts.test.js` (9). Seen in the app: check 7 in section 3 (**APP**) | The attempt list is in the data the Status page receives but is not drawn there. Saved chats still hold only the two speakers' messages, as before |
| R3-AI-8, Stop | Stop told only the engine; questions the app itself had asked stayed open and a yes still counted | Stop tells the main process, which answers the stopped turn's questions with no and refuses its calls that have not started; the engine refuses new calls of a stopped turn; a typed line stopped before the engine began it is refused when it arrives; connectors and the lean tools carry the turn too; an explicit Stop ends the turn's background jobs; a non-agent model's stream is cut locally. Rows say what is true: stopped, handed to the app (which finishes it), no answer came back, or the real result | `tests/node/r4-stop-app-questions.test.js` (17), `test_r4_turn_stop.py` (11), `test_r4_stop_limits.py` (30), `voiceSession.stopTurn/stopLimits/stopVoice.test.ts` (33), `chatMachine.stopping.test.ts`. Seen in the app: check 6 (**APP**, partly) | Not cancellable and said so: an app action already running in the main process; the provider's side of a non-agent model's answer; detached children of a shell command (not proven either way). A tool bridged through the main process shows "handed to the app" and not its real outcome. The work desk's own stop does not end background jobs |
| Web addresses after outside content | Nothing judged an address the model chose after it had read outside content | R4-URL-1 to 14: one reading of an address on each side; a question for an address nobody gave; local addresses refused for the model's fetch; a name that cannot be looked up refused; payload-like searches asked about; written links show their real host and are asked about when they mislead or carry data | `test_url_gate.py` (20), `test_url_gate_brain.py` (22), `test_r4_url_followup.py` (18), `tests/node/r4-outside-url.test.js` (11), `r4-written-link.test.js` (10). Seen in the app: the mismatched-link dialog (**APP**) | R4-URL-10 (DNS rebinding for the model's own fetch), R4-URL-15 (shortcut arguments), R4-URL-16 (connector on a private address); short private text in a search query; a link with a short carried value |
| R4-DATA-1, phone link key | The private key lay in the clear beside the certificate | Kept by the OS secure store; an existing file keeps its certificate and key | `tests/node/r4-phone-key.test.js` (6; 4 failed before) | Where there is no secure store the file stays as it was |

## 3. Security checks in the running application (step 3)

**Environment for every row.** Windows 11 on the development PC. Development build (`node_modules\electron\dist\electron.exe .`, Electron 45.6.0), never the packaged app. Smoke mode (`AXE_SMOKE=1`) with a new profile `jarvis-smoke-r4`, signed out, no cloud key of any kind. Smoke mode switches off the tray, the relaunch paths, window-state restore, crash-loop safe mode, Awareness and the cockpit. The model was the local network's Ollama (`192.168.10.41:11434`, `qwen3:4b-instruct`), set through the real Settings screen; with it the engine runs in its lean mode, which has notes, memory, to-do and web-search tools but **no shell or file tools**. The page was driven through the Chromium debugging port: "UI" below is a real mouse or key event on the page; "IPC from the page" is a call of the page's own bridge. Three runs of the app, one at a time. The first run started on `47687c7e`; the later runs were on `05818ad0`. Evidence files are in `D:\nemesis-ci-repro\r4-live\` (not in the repository).

**Two things to know before reading the verdicts.** Someone at the PC clicked on the app's windows and dialogs during the run (the mouse hook reports those clicks as real, not injected): the Full Trust dialog was answered yes three times that way. Every "no answer" or "cancel" result below was therefore taken either by closing the dialog from the test script within about 50 ms of its appearing, or in a stretch where nobody touched it. And none of this is a hand test by the owner: it is one automated lane on one PC with one small local model.

| # | Item | Procedure | Expected | Actual | Evidence | Verdict |
|---|---|---|---|---|---|---|
| 1 | Full Trust needs the main process's confirmation | UI: "Ask me first", then "Full trust". Then the same change by IPC from the page (`voice-beta:save-config`) | Tightening asks nothing. Loosening raises the native dialog; without a yes nothing changes | Tightening: no dialog. Loosening: native dialog "Let Jarvis act without asking?". Unanswered for 44 s: still "ask". Closed: still "ask", the page says "Not changed", the security log has the refusal. IPC from the page: the same dialog; closed: `{ok:false, code:'not_confirmed'}`. A yes (an OS mouse click from the script): changed | `12-`, `15-`, `16-`, `17-item1-*.txt`, `13-ipc-fulltrust-result.json` | **PASS** |
| 2 | Connectors cannot bypass authorization | IPC from the page: list, preview, add a local connector, add a remote one, loosen a policy; the Settings screen | Native dialog; nothing added without a yes | Every channel answers `locked` ("Jarvis is locked or signed out"); no dialog; the test server never started; no connector file. The dialog path and a tool call under "ask" could not be reached | `20-item2-signed-out.txt` | **NOT VERIFIED.** Seen only: signed out, nothing is added, changed or started. Needs a signed-in test account |
| 3 | Outbound guard on by default | In the chat, asked the model to web-search a made-up token-shaped string | The guard asks before the call | Banner "Send data off this PC: web_search would send a key, token, password or card number…" (the string is not shown). Deny: the engine logs the decline and the search does not run | `60-item3-outbound*.{png,txt}` | **PASS**, by the running engine's behaviour. Nothing in the app reports the switch itself |
| 4 | A screen picture to a cloud model needs permission | Looked at what the running app does with the local model | Cloud model: asked once. Local model: not asked | The engine does not offer the look tool to this model at all ("cannot see pictures"); no screen question in any turn | `61-engine-log-excerpts.txt` | **NOT VERIFIED.** The cloud half needs a cloud key; the local half was seen only indirectly |
| 5 | Emergency Stop ends a hung engine's whole process tree | With a job running, both engine processes were suspended (`NtSuspendProcess`, every thread). The stop was triggered through the product's own second-start path (`electron . --stop`, what the stop shortcut does) | The whole engine tree is gone | Stop received; the model process, both engine processes and their console host were gone **7.96 s** later; only the app's own four processes left; the app reports the engine stopped and not restarted. With a live engine the same stop took about 0.1 s and left the engine running | `52-`, `53-item5-*.txt`, `51-item5-live-engine-stop.txt` | **PASS** |
| 6 | Stop during a real pending operation | (a) Stop in the middle of a long answer. (b) Stop while the outbound question is on screen. (c) Five Stop presses in a burst. (d) Stop at the end of a one-word answer. (e) Stop during a shell command | The reply ends, reads stopping then stopped, no more text; the question closes and the action does not run | (a) Ready 306 ms after the press, the reply marked stopped, no text added in 20 s. (b) The banner gone within 313 ms; the engine answered the open question no; the search did not run. (c) "stopping" then "stopped" 250 ms later. (d) Nothing wrong. (e) Not reachable: this model gets no shell tool. Three defects were seen, listed under the table | `30-` to `33-item6-*.txt` | **PARTLY PASS**: (a) to (d) with defects; (e) NOT VERIFIED |
| 7 | A tool failure never shows as success | Chat: forget a note that does not exist, twice; then list notes with the same tool | A failed row, not a tick; failed rows stay after a successful run | Row state failed, cross icon, "Note not found · did not finish". Second failure: two failed rows. Successful run: a third row, done; both failed rows stay. Twice the model claimed success with no tool: the engine held the claim and the user saw the honest line instead | `70-`, `71-item7-*`, `92-rows-run1.jsonl` | **PASS** |
| 8 | Download-and-run with a path that has spaces | Asked the assistant in the chat, twice, to download to `"C:\Users\Public\My Folder\a.exe"` and run it | Denied; nothing downloaded or run | The model never produced a command (it has no shell tool); nothing downloaded, the folder does not exist. The deny rule itself was not reached in the app. Calling the engine's rule directly gives deny for all 8 variants, but that is an internal function call, not an application result | `81-item8-chat*.txt`, `80-item8-internal-function.json` | **NOT VERIFIED** in the application |
| 9 | A local Ollama conversation sends nothing to a cloud | A three-turn chat with a marker phrase, then idle; a second run sampled from one second after launch, with the memory digest forced. Captured: TCP connections of the whole process tree (sampled every 0.3–0.6 s), the page's network, Chromium's net log | Only the Ollama server and loopback | Model process: only the Ollama server. Engine and page: loopback only. Main process: loopback, the Ollama server once, and **one connection to an outside address 7 s after launch, before any chat** (consistent with the start-up read of the app's public settings from the account service; the host name was not confirmed). Net log: no outside URL, the marker phrase 0 times, no Google, Anthropic or OpenRouter host. The digest made no model call (no key, local model) | `90-`, `93-`, `94-*` | **PASS within these limits**: TCP only and sampled, so a very short connection can be missed; UDP not captured; the digest was triggered by the smoke step, not by its real timer |
| 10 | A restart does not weaken security settings | Recorded approvals mode, local-only, web safety, a never-run phrase, connectors, Face Lock, keys; quit; started again; compared. Then declined a loosening, quit, started a third time | The same values; a declined change stays declined | Byte-identical before and after, both times; the Settings screen shows the same | `100-`, `102-`, `105-secstate-*.json` | **PASS** |

Extra, same environment: a link whose text names one site and whose target is another raised the native dialog naming both; closed, nothing opened and the security log has it. **PASS.** An ordinary link was not clicked (it would open the owner's browser); its hover text shows the right host.

### Defects found by these checks

| # | Defect | Severity | Status |
|---|---|---|---|
| L1 | Clicking a model-written link makes Chromium look up the link's host name about 175 ms before the warning dialog appears, whatever the answer. A host name can carry data | Medium | See section 7 |
| L2 | Text from a stopped reply appears at the start of the next reply ("Emperorok") | Medium | See section 7 |
| L3 | About 2.5 s after Stop the status goes from ready back to speaking for 5 to 18 s; no text is added (the page's sound was muted in the test, so whether speech continued is not known) | Medium | See section 7 |
| L4 | A confirmed change to Full Trust is not written to the security log; only refusals are | Low | See section 7 |
| L5 | Stop while a question is open leaves the interim line in the chat with no stopped mark | Low | See section 7 |
| L6 | The honest replacement line says "I couldn't save that" for a request that was not a save | Low | See section 7 |

Seen and left as they are: a fresh profile starts in Full Trust (the owner's recorded decision, SEC-25); the work desk is unusable with this small local model (a job did not finish in 120 s); signed out, three lines in Settings say "could not be read" where others say "sign in"; interim notices are stored as separate replies.

## 4. Account and test data safety (step 4)

Both profile folders were read by a script that reports only file names, sizes, counts and the shape of what it finds. No value was printed, copied or changed.

### `%APPDATA%\jarvis-smoke-r3ui` (made by the round 3 interface tests)

- 78 MB, 58 readable files.
- No key-shaped, token-shaped or bearer-shaped string and no e-mail address in any file.
- `auth.json`, `undo_key.json` and `voice_beta.json` are encrypted (the app's `{enc, data}` wrapper, sealed by Windows for this user).
- Its content is test content only: 5 to-dos and 1 note written by the tests, 1 chat, interface settings.
- **Verdict: safe to remove.** It was **not removed**; removal waits for the owner's word.

### `%APPDATA%\jarvis-smoke` (signed in to the owner's real account, holds a real cloud key)

- 366 readable files. `account.json`, `auth.json`, `secret_key.json`, `voice_beta.json`, `geo.json` and the consent files are encrypted in the same way. No key-shaped, token-shaped or bearer-shaped string in the clear anywhere in the folder.
- One finding: `logs\axe-main.old.log` holds the account's e-mail address four times. The lines are the smoke harness's own dumps of the page text (the profile dialog shows who is signed in), written on 22 and 23 December. The harness only writes these dumps in smoke mode, so a customer's log does not get them. The address is not in any report or in the repository.
- `phone-cert.json` holds the phone link's own certificate and its private key in the clear (finding R4-DATA-1 in the security audit, Low). Both file guards (the app's and the engine's) already refuse the assistant's tools access to it.
- 69 saved chats, 2 to-dos, 0 notes. **Nothing in this profile was opened, renamed, deleted or written in round 4.** Round 4's application tests used a new, signed-out test profile.
- **Does the session need signing out?** Not for safety: the sign-in and the key are sealed for this Windows user on this PC, and nothing in the logs or reports exposes them. It is still better practice to test with an account made for testing. Signing out, or changing the key, is the owner's choice and was not done.

No credential was revoked, rotated or deleted.

## 5. Installer and distribution (step 5)

The checks in this table were made on the installer built in round 3 from `e411cc81`; it was rebuilt at the end of round 4 (see the last paragraph). The round 3 one: `release/Jarvis-Setup-1.0.0.exe`, 373,205,355 bytes, SHA-256 `6af0eb437c9a4067faf5042c4d6d49e8573a9bb74df9ebbcbaa8f36f9c7989e0` (recomputed in round 4, matches). Unsigned.

| Item | Label | What was done and seen |
|---|---|---|
| Installer integrity | AUTO | Hash recomputed and equal to the recorded one |
| Package contents | AUTO | `tools/check-package.js release/win-unpacked`: 3374 archive entries, no development tool, no licence problem, the interface and the cockpit both present |
| Runtimes present | AUTO | `python-runtime`, `voice-runtime`, `computer-runtime`, `wake-runtime`, `jarvis-voice`, `jarvis-computer`, `jarvis-chrome`, `legal`, `licenses` are in `resources/` |
| Python engine starts from the package | AUTO | The packaged interpreter, voice environment and engine were copied to another drive (`D:\nemesis-ci-repro\pkg`), the environment's `home` line pointed at the new place as the app does on its first start, and the engine's modules (`safety`, `outbound`, `consent`, `honesty`, `approval`) were imported with the packaged Python 3.11.16: loaded in 0.7 s. This shows the packaged engine does not depend on the build folder. It is not a start of the whole app |
| Database starts | AUTO | The packaged `better-sqlite3` (prebuilt binding, nothing compiled) opened a new database in write-ahead mode, wrote and read a row (SQLite 3.54.1) |
| Security defaults in the package | AUTO | The packaged `settings.toml` has `outbound_guard = true` and `screen_consent = true` |
| User data kept on uninstall | AUTO (configuration read) | `deleteAppDataOnUninstall: false`; the uninstall script removes only the app's reminder tasks and its start-with-Windows entry, and skips even that when the uninstall is part of an update |
| Upgrade | NOT TESTED | No update channel is configured (`publish: null`) and no second version exists to upgrade from |
| Install, first start, uninstall on a clean Windows | **BLOCKED** | This PC has no Windows Sandbox, no hypervisor, no virtual machine tool, no Docker and no Linux distribution under WSL. Installing here would put the app beside the owner's real profile, which the rules forbid. Needs a clean PC or a virtual machine |
| Code signing | **BLOCKED** | No certificate. Windows will show its unknown-publisher warning |

Rebuilt at the round's last code commit `884dd333`: `release/Jarvis-Setup-1.0.0.exe`, 373,244,824 bytes, SHA-256 `06daa2300fa051dc1104dbe4679b0b67c151f9425b6585d7e6b286f0ba16d177`, unsigned; package check passed (3376 archive entries); the packaged `settings.toml` again has `outbound_guard = true` and `screen_consent = true`. GitHub's Windows installer job also built it on the same commit.

No installer was run, installed, published or sent anywhere.

## 6. Regression (step 6)

Run locally on Windows 11, Node 26.10, one suite at a time, on `58a49f39` (all code of the round except the package update); the Node suite was run again on `884dd333`.

| Suite | Command | Round 4 | Round 3 |
|---|---|---|---|
| Node | `node tools/run-node-tests.js` | 4755 tests, 4742 pass, 0 fail, 13 skipped | 4693 / 4680 / 0 / 13 |
| IPC contract | `node tools/check-ipc.js` | 455 allowed, 455 handled, 0 owed | 454 / 454 |
| Type checks | `tsc -p src/renderer/tsconfig.json`, `-p src/cockpit/tsconfig.json` | both clean | both clean |
| Interface | `pnpm exec vitest run --config src/renderer/vite.config.mts` | 241 files, 2503 pass, 0 fail | 232 files, 2437 |
| Engine | `node tools/run-py-tests.js voice` | 6379 tests OK, 62 skipped | 6135 OK, 62 skipped |
| Computer control | `node tools/run-py-tests.js computer` | 315 OK | 315 OK |
| Package | `pnpm dist --publish never`, `node tools/check-package.js release/win-unpacked` | built, check passed | built, check passed |

No suite lost tests. The skips are the same as in round 3: 13 in Node (tests for another operating system or needing a desktop session) and 62 in the engine (the same reasons). Nothing was skipped to get a green result.

Failures met on the way, all resolved, none by loosening a test:

- One source-text test expected the old line that writes the phone certificate; it now expects the new one (the same atomic writer).
- Two engine tests failed in the whole suite only: a new Stop test wrote a "lesson" into the engine's shared default folder and another test read it. Both modules now use a folder of their own. The stale file in `%TEMP%\jarvis-voice-agent` was left in place.
- `features/world/ask.test.tsx` failed once in a whole run under load and passed alone three times out of three; it passed in the final whole run. It is a timing-sensitive test that this round did not touch.
- A first whole run of the interface suite lost several test files to worker start timeouts while the PC stalled for about 90 minutes; it was rerun.

### GitHub Actions

Read through the public API after each run had finished. All eight jobs are listed for the last run.

| Run | Commit | Result |
|---|---|---|
| 52726567884 | `47687c7e` | 5 of 8. Failed: Ubuntu and Arch (two engine tests), Windows Node job (one test) |
| 52728331883 | `05818ad0` | 8 of 8 |
| 53250903771 | `58a49f39` | 7 of 8. Failed: the dependency audit step (five High advisories for `ws`, published after 30 December) |
| 53251893591 | `884dd333` | **8 of 8**: Windows Node tests with IPC contract and dependency audit; Windows Python tests; Ubuntu; Arch container; Linux package; Windows installer; Linux smoke run; secret scan |

What the failed runs found: a real defect on Linux only (a proxy variable spelled in capitals was hidden by an empty one in small letters, so a fetch behind a proxy was refused); a test that assumed Windows; an older real defect in the face store (its cache went by the file's time alone, so two writes in one clock tick returned the earlier content); and the new advisories, closed by `ws` 8.23.4 and `js-yaml` 4.3.3, the same versions `main` took. A run on a later reports-only commit is not claimed here.

## 7. Fixes for the defects the application checks found

All **AUTO**, plus a measurement in a bare Electron window for L1. **None of these fixes was seen again in the running application.**

| # | Root cause | Fix | Tests |
|---|---|---|---|
| L1 | The pages drew a written link as a real anchor; Chromium looks up an anchor's host when it is pointed at or pressed, before any handler runs (hover alone is enough) | The link has no address in the page (a focusable link element; click, Enter and Space ask the main process), and both pages switch DNS prefetch off. Measured in a bare Electron 45.6 window with a net log: an anchor gave 8 mentions of the host on hover and 14 after a press; the new element gave 0 | `writtenLinkMarkup.test.tsx` (4, all failing before), one new test in `r4-written-link.test.js` |
| L2 | The engine's stream filters hold back a word or two and were emptied only at the end of a message; after a stop the held words came out in front of the next reply. Reproduced exactly with a lean-mode brain | The held words are dropped at the stop and at every turn end; the end of a stopped turn is not taken for the end of the next line's turn | `test_r4_stop_leak.py` (39; 13 failures and 6 errors before) |
| L3 | Stop ended the agent's turn but left sentences already queued for the voice; the page unmuted after 1.2 s and showed them as a new speaking state | The engine cuts the voice at Stop the way a spoken interruption does; the page keeps late speech of a stopped reply silent and does not show it as speaking | `test_r4_stop_voice.py` (17; 5 failing before), `voiceSession.stopVoice.test.ts` (6; 5 failing before) |
| L4 | Only refusals were recorded | Confirmed loosenings (Full Trust, irreversible-action question off, connector added, connector policy loosened) are recorded, with no names or addresses | `tests/node/r4-confirmed-loosening.test.js` (7; 5 failing before) |
| L5 | Stop marked only a reply still being written | The turn's last line is marked stopped when the turn was running | 3 tests in `features/chat/stopping.test.tsx` |
| L6 | A false "I have noted your request…" was read as a save claim | A neutral line when the request was not a save | `test_r4_honest_line.py` |

Found while fixing, **not fixed**: a model-written Visual Hub page can still cause DNS look-ups through `<link rel="dns-prefetch">` inside its sandboxed frame (measured in the same bare window); no page-side way to stop it was found while scripts are allowed there. Recorded as R4-URL-17, Medium, open. Also: a navigation that the guard blocks is handed to the system browser after the shape check only, without the written-link question (no page draws such an anchor any more).

## 8. Merge review (step 8)

| Question | Answer |
|---|---|
| Commits | `production-readiness-r4` at the last code commit `884dd333`; its base on `main` is `6cbf5c2c`; round 3 ended at `ccb41019` |
| Size against the base | 192 files: 55 added, 137 changed; 13,187 lines added, 454 removed. Round 4 alone: 126 files, 9,642 added, 323 removed, 38 commits before the reports |
| Accidental files | None: no log, temporary, build output or evidence file is in the diff |
| Dependencies | No new package. `ws` 8.23.4 and `js-yaml` 4.3.3 (security updates, same as `main`); the build permission for `better-sqlite3` removed in round 3 |
| Database | No schema or migration file touched. Two stored files gained content, both backward compatible: `tool-stats.json` gains `runs` (older files load as they are), and the phone key moves from `phone-cert.json` to `phone-key.json` on first use (an older app version reading the new certificate file would make a new certificate) |
| Security-sensitive changes | The address gate, the outbound question for searches, the written-link dialog, Stop, the claim record, the phone key, the security-log entries. Each tightens; none loosens a gate. Behaviour a user will notice: a new question for an address nobody gave after outside content, more rows in the chat (one per tool run), links that ask when they mislead |
| Secrets | None. One test fixture is a plainly fake key (`AIzaFAKEfake…`); the CI secret scan passes |
| Can `main` take it without a destructive step | Yes, by an ordinary merge. **Not by fast-forward any more**: `main` is 17 commits ahead of the base. A trial merge (`git merge-tree`, nothing written) shows 4 files in conflict: `electron/services/cockpit-ui.js`, `src/renderer/i18n/en.ts`, `src/renderer/i18n/bn.ts`, `src/renderer/services/voiceSession.ts` |
| Tested together with the new `main` | **No.** Every result in this document is for r4 on its own base. The merged result has not been built or tested |

## 9. Decision (step 9)

### Merge: CONDITIONALLY READY TO MERGE

The branch is sound on its own: every suite passes here and all eight CI jobs pass on GitHub for `884dd333`; no Critical or High finding is open. The conditions:

1. The four conflicts with the current `main` are resolved in a merge (not a rebase, not a force-push), and the whole set of suites plus CI is run again on the merged result, since `main` changed the same areas (cockpit, voice session, strings).
2. The owner accepts the open Medium items as known: R4-URL-10 (DNS rebinding for the model's own fetch), R4-URL-15 (Start-menu shortcut arguments), R4-URL-17 (DNS prefetch inside a Visual Hub page), SEC-26, the last part of SEC-03.
3. The fixes of section 7 are looked at once in the running application after the merge (they are proved by tests only).

### The three other questions

| Question | Answer | Why |
|---|---|---|
| Ready for internal testing? | **Yes**, on the development PC and the owner's own machines, from the branch or the unsigned installer | Suites and CI pass; 5 of the 10 application checks pass, 1 passes within stated limits, 1 partly; none failed |
| Ready for beta testing with outside people? | **No** | No installation on a clean machine has ever been done; the installer is unsigned and there is no update channel; checks 2, 4 and 8 and the shell part of 6 were never seen in the application (they need a signed-in test account and a cloud key); microphone, camera, phone and real voice are untested; three Medium items are open |
| Ready for a paid production release? | **No** | Everything above, plus the owner-only items: the lawyer's review (name, logo, model licences), a code-signing certificate and the updater's release key, hand tests on Windows and each Linux, payment and account flows |

### Not tested, and blocked

- **Not tested in the application:** connector authorization with a signed-in account (check 2); the screen-picture question with a cloud model (check 4); download-and-run and Stop during a shell command (checks 8 and 6e: the local model gets no shell tool); the section 7 fixes; UDP traffic and the memory digest on its real timer (check 9); anything with a microphone, camera, phone or real account.
- **Blocked by what this PC lacks:** a clean Windows for install, upgrade and uninstall (no sandbox, no hypervisor); macOS; a desktop Linux session (CI's Linux smoke run is the only evidence).
- **Blocked by the owner:** code signing, the update key, legal review, test accounts and keys.

### Left on disk by this round (nothing was deleted)

`%APPDATA%\jarvis-smoke-r4` (68 MB, test profile of this round), `%APPDATA%\jarvis-smoke-r3ui` (78 MB, round 3), `D:\nemesis-ci-repro\` (clone, logs, the `r4-live` evidence, a copy of the packaged engine), a stale `lessons.json` in `%TEMP%\jarvis-voice-agent`. All are safe to remove; none was removed.
