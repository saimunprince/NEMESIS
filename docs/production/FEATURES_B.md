# Functional completion, part B (production readiness, mission 5)

Written 26 Dec 2026 on a worktree branch from `production-readiness-final` (base `7ea39b6`, later merged with
`d929270`, which carries part A). Companion to [BASELINE_AUDIT.md](BASELINE_AUDIT.md),
[ARCHITECTURE_AUDIT.md](ARCHITECTURE_AUDIT.md) and [FEATURES_A.md](FEATURES_A.md).

Twelve features were traced from the screen to where the data is stored: UI, then renderer service, then preload
allowlist and IPC, then main handler, then service, then engine (where it is used), then storage. Each defect fixed
here first got a test that failed, then the smallest fix. Nothing new was built except one approved safety
tightening, the upload question in section 9. There was no redesign, and no security gate was weakened.

**Status words.** **Works**: there is a code path and a test for it. **Partial**: works, with gaps listed. **Broken**:
a defect is still open. **Missing**: not built. **Hand test**: needs real hardware, a real OS session or a real account
to confirm. "Works" means tested in code, not seen on a customer PC.

**True for all twelve features:**
- Every channel the renderer calls is on the preload allowlist. `node tools/check-ipc.js` gives `allowlist 439 · handled 439 · owed 0 · unreachable 0`.
- No feature shows demo or sample data as if it were real. `features/awareness/fakeIpc.ts` is used by tests only, and the skill starters have their own heading.
- No new `process.platform` outside `electron/platform`.

---

## Summary

| # | Feature | Status | Fixed here (commits) |
|---|---|---|---|
| 1 | Files (memory files, My documents, chat file cards) | Works / Partial | `1ea05b0`, `240749b` |
| 2 | Skills | Works | `be3d016` |
| 3 | Notes (Notes page, notes folder) | Works / Partial | `c6d41ae`; upload-once now from part A (`51617a6`) |
| 4 | Tasks (to-dos, engine tasks, commitments) | Works / Partial | `c6d41ae` |
| 5 | Reminders (time, situation, routines, OS scheduler) | Works / Hand test | `2715feb`, `123167f` |
| 6 | Maps (MapTiler / geo) | Partial ("My location" broken) | `4dddbfe`, `b95373a` |
| 7 | System awareness | Works / Partial | `2605ed2` |
| 8 | Settings | Works | none |
| 9 | Account (sign-in, profile, billing, feedback) | Works / Partial / Hand test | `c3c409f` (upload question), `3dc3f8e`, `001b7fd` |
| 10 | Mobile companion | Partial / Hand test | `30b8466` |
| 11 | Notifications | Works / Partial | `dcd494c` |
| 12 | App lifecycle (start, tray, quit, update, crash recovery) | Partial (auto-update missing) | `ddaf501`, `39b34f0`, `907646f` |

---

## 1. Files

**Status: Works / Partial**

Trace:
- **Memory files:** `features/memory/MemoryFiles.tsx` → `file-memory:list|read|save|delete|open-folder` → `electron/main/ipc/file-memory-handlers.js` → `services/file-memory/service.js` → `store.js` (temp file then rename).
- **My documents:** `features/mydocs/MyDocumentsGroup.tsx` → `services/docIndex.ts` → `docindex:*` → `doc-index-handlers.js` → `services/doc-index.js`. Settings are saved temp file then rename; the index is SQLite. Folders come only from the main-process picker.
- **Chat file card:** `features/docs/FileCard.tsx` → `docs:*` → `docs-handlers.js` → `doc-files.js`. Blocked while Face Lock is on.

Fixed:
- **`1ea05b0`: long memory files were cut without warning.** `file-memory:save` cut any text over 64K characters and still answered ok, so the end of the file was lost while the page said "saved".
  - It now answers `too_long`, and the page shows `mfiles.tooLong` (en + bn). The editor has `maxLength` 65536.
  - Also, a crash or bad-input answer to `file-memory:list` used to show "not available". It now shows the list error with Retry.
  - Tests: `cleanroom-ipc-file-memory-handlers.test.js` "a text over the limit is refused…"; `features/memory/memoryFiles.test.tsx` (3 cases).
- **`240749b`: closing the folder picker in My documents showed the error "No folder was chosen".** It is now silent, as in the notes folder section. Test: `mydocs.test.tsx` "closing the folder picker without a choice is not an error".

Open (low):
- While a memory file is being read, the editor is an empty box that can be typed in.
- Sending `enabled` and `allowRemote` together to `docindex:set` reports only the last result (`doc-index-handlers.js:86-89`).
- `notes:set` applies changes one at a time. If a later step fails, the earlier ones stay saved.
- A settings file that can't be parsed falls back to defaults without a warning (`notes-folder.js:226`, `doc-index.js:148`).

Tests: `doc-index.test.js`, `docs-files.test.js`, `doc-files-images.test.js`, `mydocs.test.tsx`, `docs.test.tsx`, `jarvis-voice/tests/test_documents.py`.

## 2. Skills

**Status: Works**

Trace:
- `features/skills/SkillsPage.tsx` → `skills-*` → `skills-handlers.js` → `services/skills/library.js`.
- Saving goes through a native confirm the page can't click. Saves, undo, install and delete are refused while locked or signed out.
- `SKILL.md` is written temp file then rename.

Fixed:
- **`be3d016`: a skill the user turned off could switch itself back on.** The on/off file `.state.json` was written in place, and the clean-room spec reads a torn file as "on". It is now written temp file then rename. Test: `cleanroom-stores-library.test.js` "setEnabled: the state file is written beside and renamed over…".

Open:
- HS-12: engine skill saves skip the app's confirm unless `JARVIS_SKILLS_VIA_APP=1` (BASELINE row 28; an owner switch).

Tests: `cleanroom-ipc-skills-handlers.test.js`, `skills-save-confirm.test.js`, `skill-install.test.js`, `skill-history.test.js`, `features/skills/*.test.tsx`, `jarvis-voice/tests/test_skill_perms.py`, `test_skills_via_app.py`.

## 3. Notes

**Status: Works / Partial**

Trace:
- **Notes page:** `features/notes/NotesPage.tsx` → `services/personalData.ts` → `services/tools/dataStore.ts` → PostgREST-style HTTP.
  - Signed out, that is the local store, `electron/services/local-data.js` (temp file then rename, flushed on stop).
  - Signed in, it is the account's Supabase.
  - Only the address and key travel over IPC.
- **Notes folder:** `features/notesfolder/NotesFolderSection.tsx` → `notes:*` → `notes-handlers.js` → `notes-folder.js` (temp file then rename).

Fixed:
- **Local notes and to-dos came back after each sign-in.** They are meant to go up once per account per PC.
  - Part A fixed this in `51617a6`, with the record in `account-uploaded.json`.
  - This branch had made the same fix (`8e1f896`). At the merge, part A's version was kept, and its test covers it.
  - The upload now also waits for the user's Yes: see section 9.
- **`c6d41ae`:** the local store's ordering; see Tasks.

Open (low):
- Error text from `personalData.ts` and `dataStore.ts` is English in the Bangla UI.
- Deleting a note reports success even when no row was deleted.

Tests: `notes-folder.test.js`, `local-data.test.js`, `notesTodos.test.tsx`, `notesFolder.test.tsx`, `jarvis-voice/tests/test_notes.py`.

## 4. Tasks

**Status: Works / Partial**

Trace:
- **To-dos:** `features/todos/TodosPage.tsx` → `personalData.ts` → `tasks` table (the same store as notes). The left rail uses `services/todos.ts`.
- **Engine tasks:** `workspaces/panels/TasksPanel.tsx` → `voice-beta:tasks`, `workspaces:tasks`.
- **Commitments:** `memory/MemoryCommitments.tsx` → `commitments:*` → `commitments-handlers.js`.

Fixed:
- **`c6d41ae`: the Done list put undated to-dos first.** It asks for `completed_at.desc.nullslast`, which the local store ignored. Ordering now follows PostgREST's null rules. Test: `local-data.test.js` "order: nullsfirst / nullslast are honoured…".

Open (low):
- If `commitments:state` cannot be read, the group is hidden on purpose (`MemoryCommitments.tsx:88`).
- Adding a to-do from the Done tab does not refresh the left rail.
- The workspace Tasks panel lists all engine tasks, not only this workspace's.

Tests: `workspace-tasks.test.js`, `memory-commitments*.test.js`, `features/tasks/tasks.test.tsx`, `todos/*.test.tsx`, `jarvis-voice/tests/test_tasks*.py`.

## 5. Reminders

**Status: Works / Hand test (OS scheduler on a real PC)**

Trace:
- **Time reminders:** `settings/RemindersGroup.tsx` → `voice-beta:reminders`, `reminders:kept`, `reminders:forget`.
  - `voice-reminders.js` reads the engine harness's `~/.claude/scheduled_tasks.json` (read only).
  - `reminder-watch.js` shows due reminders and keeps repeating ones after the harness's 7 days (`reminder-watch.json`, temp file then rename).
  - `os-reminders.js` registers wake-ups for when the app is closed: Windows `schtasks` with XML and no shell, or Linux systemd user timers.
- **Situation reminders:** `assist/ContextRemindersGroup.tsx` → `context-reminders:*` → `context-reminders.js`.
- **Routines:** `routines-handlers.js` → `routines.js`.

Fixed:
- **`2715feb`: one bad read of the reminders file wiped reminder state.** The harness writes `scheduled_tasks.json`; a copy that was present but unreadable or half-written read as "no reminders". Then:
  - the watch dropped the kept repeating reminders and cleared the Settings removals, so a removed reminder could come back;
  - the OS sync deleted every scheduled task;
  - Settings showed "no reminders" instead of an error.

  Now `readReminders` answers `{ok:false, code:'unreadable'}`. The watch and the OS sync skip that round, and `voice-beta:reminders` passes the failure on, so Settings shows its error with Retry. A missing file is still an empty list.
  Tests: new "failed read" cases in `voice-reminders.test.js`, `reminder-kept.test.js` and `os-reminders.test.js`.
- **`123167f`: a routine tick could run after stop.** `routines.stop()` left the first-pass timer armed, so one tick could run after stop (for example during Delete all my data). Test: `routines-service.test.js` "stop() also cancels the first pass…".

Open:
- Repeating reminders kept after the harness's 7 days do not fire while the app is closed. `os-reminders` plans only from the harness file.
- `context-reminders:list`, `voice-beta:reminders` and `reminders:kept` have no Face Lock check. The page is behind the lock screen anyway, so this is defence in depth only.
- Notification texts are English in the Bangla UI.
- Hand test: a Windows scheduled task firing with the app closed, and the uninstall cleanup.

## 6. Maps (MapTiler / geo)

**Status: Partial**

Trace:
- `geomap/GeoMapPanel.tsx`, `settings/MapProviderSection.tsx` → `services/geo.ts` → 17 `geo:*` channels → `geo-handlers.js` → `geo/service.js`.
- **Key handling:**
  - The key is kept in the encrypted `geo.json`.
  - Tiles go through `jarvis-tiles://`, and main adds the key.
  - The page never gets the key: `status()` gives only `hasKey`, and JSON answers are scrubbed.
- **Without a key:** the panel shows "not configured". **Offline:** `code:'network'`, and tiles get a 502.
- No key value was read, printed or copied in this work.

Fixed:
- **`4dddbfe`: a failed map save was silent.** Any `ok:false` other than a conflict gave no message. It now shows `geo.saveFailed` (en + bn). Test: `geomap.test.tsx` "a save that fails (not a conflict) says so…".
- **`b95373a`: an open map panel stayed on "Unlock" after unlocking.** This happened to a panel opened while locked. Face Lock on or off now sends `changed`, and the panel reads its status again. Test: `geo.test.js` "Face Lock turning on or off is told to open map panels…".

Broken (owner decision):
- **"My location" always fails.** `geolocation` is not an allowed permission (`main.js:821-825`), so `locate()` always shows `geo.locationFailed`.
- The message is honest, not fake data. Making it work means a new permission for the app's own page and the OS location service. That is a privacy call, so it was not changed.

Open (low):
- A key with the right shape that the provider rejects is saved untested. Tiles then fail with the generic `geo.mapError`.
- A failed `geo:map-get` looks like an empty map.

Hand test: a real key (the owner's, real profile only), offline, satellite.

Tests: `geo.test.js`, `geo-routing.test.js`, `geomap.test.tsx`.

## 7. System awareness

**Status: Works / Partial**

Trace:
- **Metrics:** `system:metrics` → `system-metrics.js`, polled by `hooks/useSystemMetrics.ts` every 2.5 s while the page is visible.
  - Shown in `command/SystemAwareness.tsx` and `workspaces/panels/MonitoringPanel.tsx`.
  - A value that could not be measured shows as "not measured", never 0.
- **Awareness:** `awareness:*` → `awareness-manager.js`.
- **Hardware alerts:** `hardware-monitor.js` → notification centre.

Fixed:
- **`2605ed2`: the Monitoring panel spun forever on a metrics error.** The error never reached the workspace panels. It now goes App → Stage → WorkspaceHub → panel context, and the panel shows `ws.mon.failed` (en + bn). Test: `features/workspaces/panels/monitoring.test.tsx`.

Open (low):
- The CPU baseline is shared between the home poll and self-awareness, so the CPU % can jump.
- A hardware probe that times out keeps running.
- Hardware alerts are English only.

Tests: `system-metrics.test.js`, `hardware-monitor.test.js`, `cleanroom-sa-awareness-*.test.js`, `features/awareness/*`, `features/status/*`.

## 8. Settings

**Status: Works**

Trace: `useVoiceConfig.ts` → `voice-beta:get-config` / `save-config` → `voice-beta/config.js` → `key-store.writeObject` (encrypted, atomic). A failed write is reported as `save_failed`. Other settings are traced under their own features.

Fixed: no defect fixed.

Open (low):
- Some error messages from main reach the page in English (`settings/logic.ts:346`).
- BL-06: a TOML syntax error is reported as a JSON error (engine side).

Tests: `cleanroom-vb-config.test.js`, `app-config.test.js`, 24 files under `features/settings/`.

## 9. Account (sign-in, profile, billing, feedback)

**Status: Works / Partial / Hand test**

Trace:
- **Sign-in, billing, payment:** `SignInScreen`, `BillingPanel` → `services/billing.ts` → `cloud-account:*`, `access-check`, `payment-claim-*` → `cloud-account.js`, `billing.js` → Supabase.
- **Session:** kept in `account.json`, encrypted.
- **Feedback:** `FeedbackDialog` → `services/feedback.ts` → HTTP to `/__api/submit-feedback` (`api-bridge.js`).
- **No fake data:**
  - Billing shows only server answers, and an unknown licence counts as "free".
  - Feedback says "sent" only on `success:true`.
- **Sign-in gate:** fails closed (`ef7ed40`).

Fixed:
- **`c3c409f`: ask before local notes and to-dos go up to an account (owner rule: approval before data upload).** This was an extra task, approved by the owner. Before, they went up right after sign-in with no question.
  - **How it asks:** the page asks once per account with `UploadConsent` (en + bn, using the assistant's own name). The text says how many notes and to-dos would be copied.
  - **A Yes needs a real user action:** it counts only after a real click or key in the main window (`approval-gesture`), the same rule as approvals. A Yes sent by a script is refused (`no_gesture`) and logged as a risk.
  - **No:** remembered per account, in `account-upload-consent.json` (encrypted, in the profile). Delete all my data removes it.
  - **No answer:** closing the question uploads nothing and asks again at the next start.
  - **Nothing goes early:** `uploadLocal` sends nothing until the answer is yes. The sign-in handlers still call it, so a Yes whose upload failed is tried again at the next sign-in.
  - This is a safety tightening, so there is no flag.
  - New channels: `cloud-account:upload-ask`, `cloud-account:upload-answer` (`electron/main/ipc/upload-consent-handlers.js`).
  - Tests: `cloud-account.test.js` "uploadLocal: nothing goes up until the user said yes…"; `upload-consent-handlers.test.js` (5); `features/signin/uploadConsent.test.tsx` (5).
- **`3dc3f8e`: the feedback dialog could hang on "sending".** The feedback row had no time limit, so a stalled server left the dialog locked. It now has the 20 s limit. Test: `feedback-voice.test.js` "the feedback row is sent with a time limit…".
- **`001b7fd`: the Google sign-in check could hang.** The "is Google on" check had no time limit; it now has 20 s. Test: `cloud-account.test.js` "signInWithGoogle: the 'is Google on' check has a time limit".

Open:
- Error sentences from main are English in the Bangla UI.
- `billing.js:164-166` (replacing a claim) and `:92-97` (device slot) do not check their server write.
- A user who answered No has no setting to change that answer later.
- INS-02: the Google app is in Testing mode (an external setting).

Hand test: real sign-up, sign-in, Google sign-in, the upload question after a real first sign-in, payment claim, feedback.

Tests: `cloud-account.test.js`, `billing.test.js`, `api-bridge.test.js`, `feedback-voice.test.js`, `signin-gate.test.js`, `upload-consent-handlers.test.js`, `features/{signin,billing,feedback,profile}/*.test.tsx`.

## 10. Mobile companion

**Status: Partial / Hand test**

Trace:
- `settings/PhoneSection.tsx`, `DevicesGroup.tsx` → `phone-link:info`, `phone:devices`, `phone:revoke`, `devices:*`.
- **Phone page:** `phone-server.js` serves it over HTTPS on the private LAN address only, with a self-signed certificate. It starts only when the user presses the button, and People's rules are asked first.
- **Push:** `phone-push.js`, using Supabase push tables.
- **Linked devices:** `devices/*`, saved in `trusted-devices.json` (encrypted). A phone is enrolled with a code the user compares.
- **Android:** `android/` holds a Kotlin companion app with unit tests.

Fixed:
- **`30b8466`: failed reads left the device lists blank.** When `devices:list` or `phone:devices` failed, nothing was shown. They now show `dev.loadFailed` / `dev.notifyFailed` with Retry (en + bn). Signed out stays quiet. Test: `settings/devices.test.tsx` "a list that cannot be read says so with a retry…".

Open:
- Why a LAN start failed is not shown; the page shows only `phone.noAddress`.
- A failure to make the certificate shows only as a generic load error.
- `phone-push.js` reports a failed subscription read as `no_phone`.
- Device requests of kind `computer` are always `not_supported` (v1 design).

Hand test: a real phone on the same Wi-Fi (certificate, QR, enrolment code, call), push, the Android app.

Tests: `phone-server-bind.test.js`, `phone-push.test.js`, `phone-devices.test.js`, `devices-*.test.js`, `settings/devices.test.tsx`, `settings/phone-start.test.tsx`; Android `RemoteLinkTest`, `WireTest`, `DeviceProtocolTest`.

## 11. Notifications

**Status: Works / Partial**

Trace:
- **Showing alerts:** `notify-center.js` (quiet hours, cooldown, phone hand-off; `notify.json`) → `showNotification` (`main.js` `buildNotifyServices`).
- **"What did I miss":** `notif-reader:*` → `notification-reader.js`. On Windows it reads `wpndatabase.db` read-only; on Linux it uses `busctl monitor`.

Fixed:
- **`dcd494c`: reminders were marked fired when nothing was shown.** With `Notification.isSupported()` false, an alert counted as "delivered", so a due reminder was marked fired. Now the sink answers false when nothing was shown on the desktop or in the window. Notify-center then answers `not_delivered`, and the reminder is tried again. Test: `notify-center.test.js` "a desktop that cannot show notifications…".

Open:
- Alerts held during quiet hours are lost on quit.
- If `createNotifyCenter` throws, the `notify:*` handlers are never registered.
- On Linux, `busctl` is not restarted when it exits.
- Notifications have no click action, and main's notification text is English.

Hand test: a Windows toast, a Linux notification daemon, quiet hours across midnight.

Tests: `notify-center.test.js`, `notification-reader.test.js`, `linux-notification-watch.test.js`, `notifreader.test.tsx`.

## 12. App lifecycle (start, tray, quit, update, crash recovery)

**Status: Partial** (auto-update missing by owner decision; the rest works in code and needs hand tests)

Trace:
- **Single instance:** `main.js:252-260`.
- **Start order:** crash records and safe mode → update guard → session → IPC → services → window → tray.
- **Tray:** Linux and macOS only.
- **Quit:** `before-quit` → `shutdownServices` (about 40 steps, each at most 2.5 s) → `cleanExit`.
- **Crash recovery:** `crash-records.js`. 3 crashes in 5 minutes puts the next start in safe mode (`SafeModeBanner`). A main-process fault is handled by `main-faults.js` (`85d7dc5`).
- **Update:**
  - `update-guard.js` copies data first, and a new version runs on a 2-minute trial.
  - `update-signature.js` has an empty `RELEASE_KEYS`, there is no updater, and `publish` is null.
  - No UI claims that an update exists.

Fixed:
- **`ddaf501`: a faulting new version could pass its update trial.** The trial count dropped every `app` record, including this run's `uncaught_exception`, so such a version still passed. Now only the previous run's `unclean_exit` is left out (`crash-records.js` `crashesThisRun`). Test: `crash-records-trial.test.js` (new; `crash-records.js` had no direct test).
- **`39b34f0`: the safe-mode "Start normally" button could stay disabled.** `ipc.invoke` never throws, so after `ok:false` the button stayed disabled for good. Test: `SafeModeBanner.test.tsx` "a refused normal start frees the button again".
- **`907646f`: Windows shutdown or sign-out skipped the flushes.** Electron ends the app on `session-end` without `before-quit`, so the chat and local-store flushes were skipped. The next start then counted an unclean exit.
  - Now the window handles `session-end`. It flushes problems, the local store, chats and tool stats synchronously, then marks the exit clean.
  - The async key flush cannot run in that window.
  - Test: `main-session-end.test.js`.

Open:
- **Auto-update is missing:** no signing certificate, no channel, no keys (RB-5).
- A tray "Show" during shutdown can create a new window.
- The keys step is last of about 40 shutdown steps, and the fault relaunch force-exits after 10 s (plausible, not shown).

Hand test: Windows sign-out with the app open, then check that the next start is not in safe mode; the Linux tray; installer upgrade and uninstall (INS-01).

Tests: `main-faults.test.js`, `main-lifecycle.test.js`, `main-session-end.test.js`, `crash-records-trial.test.js`, `update-guard.test.js`, `update-signature.test.js`, `cleanroom-sb-launch-at-login.test.js`, `SafeModeBanner.test.tsx`.

---

## Test runs (26 Dec, on this branch after the merge)

| Suite | Command | Result |
|---|---|---|
| Node | `node --test "tests/node/*.test.js"` | all pass, 0 failures |
| Renderer | `npx vitest run --config src/renderer/vite.config.mts` | 211 files, 2,272 tests, all pass (snapshot restored) |
| TypeScript | `npx tsc -p src/renderer/tsconfig.json` | clean |
| IPC | `node tools/check-ipc.js` | `allowlist 439 · handled 439 · owed 0 · unreachable 0` |
| Python | none run | no Python file was changed |

A smoke start in the test profile (`AXE_PROFILE=jarvis-smoke`) was tried, but it stopped at the single-instance
lock: another process held it ("Another instance owns the lock"). That process was not started by this work, so it
was left running, and the smoke run is still owed.
