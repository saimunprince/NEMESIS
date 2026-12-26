# Functional completion, part A (production readiness, mission 5)

Written 26 Dec 2026 on a worktree branch from `production-readiness-final` at `7ea39b6`. It covers 12 features.
Each one was traced from the UI through the renderer service, preload and IPC, the main handler and the engine
(where one is used) to where its data is stored. Each trace checked error, empty and loading states, permission
prompts, platform gating and fake data. Companion documents: [BASELINE_AUDIT.md](BASELINE_AUDIT.md),
[ARCHITECTURE_AUDIT.md](ARCHITECTURE_AUDIT.md), [SECURITY_FINAL_AUDIT.md](SECURITY_FINAL_AUDIT.md).

**Rules for this document.** "Works" means a code path plus an automated test shows it. It does not mean anyone
saw it on real hardware: no microphone, camera, real profile or packaged build was used. "Needs hand test" means
the code and tests are in place but a person must try it on a real device. Line numbers are as of this branch.

Status words: **works**, **partial**, **broken**, **missing**, **needs hardware / hand test**.

## Summary

| # | Feature | Status | Fixed in this mission |
|---|---|---|---|
| 1 | Onboarding | works | none |
| 2 | Auth / sign-in | works (Google: needs hand test) | local notes uploaded again on every sign-in |
| 3 | Dashboard / home | works | none |
| 4 | Chat | works (was partial) | rename undone by the next turn; a deleted chat came back |
| 5 | Voice conversation | works in code; needs hardware | Cloud-mode start failures gave the wrong message |
| 6 | Wake word | works in code; needs hardware | a paused listener showed as "starting"; give-up notice used a fixed name |
| 7 | Push-to-talk | works in code; whole-PC key needs hand test | none |
| 8 | Computer control | works in code; needs hand test | **emergency-stop key missing after switching screen control on**; switch now says where it cannot work |
| 9 | Screen awareness | works in code; needs hand test | picture re-check missed a private window, this app or a lock that came up meanwhile |
| 10 | Browser (Jarvis Browser + Chrome control) | works in code; needs hand test | People rules did not cover adding a site or pairing |
| 11 | Memory | works | none |
| 12 | Visual memory | works; face recognition needs a camera | none |

Ten fixes, one commit each (plus one commit that fixes a test). Each fix has a test that failed before it.

## Fixes

| Commit | Feature | Defect | Fix | Test |
|---|---|---|---|---|
| `0cb3668` | Computer control (safety) | Main read "engine has screen hands" once at start (`main.js:1805`). Screen control is off by default, so a user who switched it on in Settings got screen hands with **no Ctrl+Alt+Esc stop key** until the next restart. | `saveConfig` calls `onScreenSwitched` whenever `screen` changes (`voice-beta/config.js:156`). Main hooks it to `emergencyStop.setHeld('engine-screen', on)` (`main.js:1810`). | `screen-control-default.test.js`: "switching screen control tells main…" and "main.js keeps the emergency-stop key in step…" |
| `f2c43b3` | Chrome control (safety tightening) | With People rules on, a guest could not remove a site or switch Chrome control off, but could add a site (widening what the assistant may drive) and pair or unpair the extension. | `chrome:add-site`, `chrome:pair` and `chrome:unpair` now need `personal_accounts`, like `chrome:set` (`identity/channel-rules.js:39`). Status and stop stay open. | `identity-channel-rules.test.js`: "every Chrome control change asks personal_accounts…" |
| `5b25ee0` | Screen awareness (privacy tightening) | The check after the picture (`_stillAllowed`) only looked at "switched off" and Face Lock. The look sign can hold the picture back first, so a private window, this app coming to the front, or the PC locking during that wait still let the picture through. | One refusal check, `_lookRefusal()` (`awareness-manager.js:577`), used before and after the picture. | `cleanroom-sa-awareness-manager.test.js`: "checked again after the picture…" |
| `cb205bc` | Voice conversation | In Cloud mode, main answers a failed start with `cloud_signin`, `cloud_no_plan`, `cloud_not_live`, `cloud_limit` or `cloud_unavailable`. The page knew none of them and said "The voice engine could not start", with the raw code as the detail. | Each code has its own en + bn line. The daily limit also says when it resets (`services/errors.ts:31-44`). | `services/errors.test.ts` (new, 3 tests) |
| `5f1812c` | Chat | A title given in Earlier was wiped by the chat's next turn: every `chats:upsert` carries the automatic title (`chatPersist.ts:22`), and the store merged it over the saved one. | Rename sets `titleSet: true` (`pastChats.ts:103`). Upsert then keeps that title (`chat-store.js:293`). | `chat-store.test.js`: "upsert keeps a title the user set…"; `manage.test.tsx` updated |
| `d6f678b` | Chat | Deleting an earlier chat removed it from the file and the Earlier list only. After a reload the same chat is also in this session's list, and its next save put the whole chat back in the file. | New `forgetChat(id)` on `useJarvis` (`useJarvis.ts:337`), called from the delete handler (`App.tsx:622`). It drops the chat from the session list. If the chat was open, a new empty chat takes its place without saving the old one. | `features/history/forget.test.tsx` (new, 2 tests) |
| `4d9806b` | Wake word | When main did not start the listener (Local-only with no offline model, no offline speech pack, no wake runtime), Self-check said "Starting." for ever. | Main records why (`wake.paused`), and `wakeStatus` passes it on. The doctor answers `wake_paused` with the reason (`doctor.js:147-153`). New en + bn lines. | `doctor.test.js`: "the wake word row says paused…", "main.js records why…"; `features/status/doctor.test.ts`: "wake word paused" |
| `ec74b65`, `5efb4c0` | Wake word | The wake word give-up notice said "Jarvis" even when the user had renamed the assistant. | The notice body goes through `named()` (`main.js:981`). The second commit only fixes how the test finds that notice. | `doctor.test.js`: "the wake word give-up notice uses the chosen assistant name" |
| `51617a6` | Auth / sign-in (privacy) | "Local notes and to-dos go up to an account once per PC" was tracked on the session object, which every sign-in, sign-out and refresh replaces. So every sign-in uploaded them again, and rows deleted in the account came back. | The record is kept in its own key-store file beside the session, `account-uploaded.json` (`cloud-account.js:60`). | `cloud-account.test.js`: "uploadLocal: once per account per PC…" |
| `5b6360f` | Computer control (honesty) | The Screen control switch looked the same everywhere, including where the screen hands are not built (macOS, wlroots) or need xdotool (X11). | The group reads `platform:capabilities` and shows a note when `screen.hands` is Pending, Unsupported or needs a program (`ScreenControlGroup.tsx:24`). New en + bn lines. | `screen-control.test.tsx`: "Screen control switch where screen hands do not work" (3 tests) |

## Per feature

### 1. Onboarding: works

- **Path:** `features/onboarding/Onboarding.tsx` → `logic.ts`.
  - `finishOnboarding` saves, in this order: the profile (`load-user-profile` / `save-user-profile`, `main.js:1103`), the character (`voice-beta:save-config`), the memory switch (`memory:set-paused`), and last the language (`language:set`), because a language change reloads the window.
  - "Done" is set even when one part fails, and the screen says which part failed (`logic.ts:96-129`).
- **Microphone check:** `MicCheck.tsx:35-88` opens the mic only when Start is pressed. It maps denied, missing and busy to en + bn messages, frees the mic on stop or unmount, and stops by itself after 20 s.
- **Brain step:** shows ready, missing keys, or unknown (`logic.ts:84-89`). It never pretends a brain is ready.
- **Tests:** `onboarding.test.tsx`, `brandWord.test.tsx`.
- **Minor, left as is:**
  - A failed `memory:status` read shows "memory is off for the whole app" (`Onboarding.tsx:87-88`).
  - The first async read can overwrite a name typed before it answers (`Onboarding.tsx:84-86`).

### 2. Auth / sign-in: works (Google sign-in needs a hand test)

- **Page:**
  - `features/signin/AccountGate.tsx` + `logic.ts` fail closed. A status that cannot be read, with no earlier good answer, shows a retry screen, never the app (`logic.ts:51-58`, fixed in mission 3 by `ef7ed40`).
  - "Continue on this PC only" exists only when the build has no account server (`configured: false`).
- **Main:** `electron/services/cloud-account.js`.
  - The session is encrypted in the key store, and a failed write is reported back (`:100-118`).
  - Google sign-in uses PKCE, a one-time 127.0.0.1 callback and a 5-minute timeout.
  - A refresh answer that arrives after a sign-out cannot bring the session back.
  - The smoke skip works in development builds only (`signin-gate.js:12-22`).
  - Sign-out stops the phone link, devices, Chrome control, running work and answer cards (`main.js` `cloud-account:sign-out`).
- **Fixed:** `51617a6` (upload once per account per PC).
- **Tests:** `signin.test.tsx`, `cloud-account.test.js`, `signin-gate.test.js`.
- **Open:**
  - The local notes and to-dos are uploaded automatically right after sign-in, with no question. The owner's 9 Dec note says "approval for data upload". This needs an owner decision, so it was not changed here.
  - A second account signing in on the same PC also receives this PC's signed-out notes. That matches the "once per account" design, but it is worth the owner's view.
  - The Google sign-in app is still in Testing mode (INS-02).

### 3. Dashboard / home: works

- **Orb ring:** gauges show only real readings; one the PC does not give shows "N/A" (`features/home/gauges.ts:1-4,55-80`).
- **Token use:** hidden unless main says to show it (`useTokenUse.ts:34`).
- **Status:** lists only the voice engine; the old computer-sidecar row is gone (`features/status/logic.ts:118`).
- **Errors:** the home has its own error boundaries for TopBar, Stage, each drawer pane and setup (A7, `5a2109e`).
- **Name:** no hard-coded name: every string goes through `t()` → `withName` (`i18n/index.ts:121`).
- **Tests:** `home.test.ts`, `orbPace.test.ts`, `hudPlace.test.ts`, `miniOrb.test.tsx`, `homeBoundary.test.tsx`.
- **Minor:** `clamp()` lets NaN through when a disk or memory total reads 0 (`gauges.ts:59-60`). This cannot happen on a real PC.

### 4. Chat: works (was partial)

- **Save:** Composer → `useJarvis.ts` `writeSave` → `persistChat` → `chats:upsert` (`chatPersist.ts:40`) → `main.js:1121` → `chat-store.js` `upsert` (debounced, temp file then rename, cap and archive).
- **Earlier list:** `load-chats`.
- **Delete and rename:** `save-chats`, after reading the file again (`history/pastChats.ts:65-113`).
- **Fixed:** `5f1812c` (rename kept), `d6f678b` (delete stays deleted).
- **Tests:** `chat-store.test.js`, `cleanroom-sb-chat-store.test.js`, `chatPersist.test.ts`, `manage.test.tsx`, `forget.test.tsx`, `ChatPanel.test.tsx`, `MessageList.test.tsx`.
- **Open:**
  - **BL-07 is still open.** Delete and rename read the whole list and then write the whole list back. A live upsert that lands between the read and the write is lost. Found by reading the code, not reproduced. The clean fix is main-side `chats:delete` / `chats:rename` channels: new IPC, preload allowlist, types, and People coverage like `save-chats`. Left for a later round.
  - Typed PINs are not masked in chat history (HS-11, owner item).

### 5. Voice conversation: works in code; needs hardware

- **Path:** `services/voiceSession.ts` `connect()` → `voice-beta:start` (`main/ipc/voice-beta-handlers.js`) → `voice-beta-manager.js` start: engine spawn, token, Cloud gateway in Cloud mode → WebRTC offer to the loopback engine (`server.py`) → bot audio onto one long-lived `<audio>` (`voiceSession.ts:636-645`).
- **Errors:**
  - A failed start, a refused or timed-out offer, and the mic each have their own message (`services/errors.ts`).
  - If the engine stops, the call is dropped (`voiceSession.ts:187`).
  - If the engine dies, pending approvals are declined (`voice-beta-manager.js` `_engineGone`).
- **Fixed:** `cb205bc` (Cloud start messages).
- **BL-09** (a window listener per media element) is bounded in practice: there is one long-lived audio element, and a WeakSet stops a second listener (`audioDevices.ts:83-90`).
- **Tests:** `voiceSession.test.ts`, `errors.test.ts`, `cleanroom-sb-voice-beta-manager.test.js`, `engine-auth.test.js`.
- **Needs hardware:** a real microphone conversation, cloud and offline (open since 2 Dec).
- **Minor:** a hang-up between a successful `voice-beta:start` and the call client being made does not send a hang-up. The engine stops itself when idle.

### 6. Wake word: works in code; needs hardware

- **Path:** Settings toggle (`VoiceSection.tsx`) → `set-wake-word-enabled` (`main.js`) → `startWakeWord` → `wake_word_bg.py`.
  - The listener always runs offline (`--mode offline`).
  - Local-only gate: `services/wake-local-only.js`.
  - Stop is a tree kill (`services/wake-stop.js`, BL-03 fixed).
  - Restarts back off and give up after repeated quick failures, with a notice.
  - A real "heard" flash reaches the home screen (`hooks/useCoreState.ts:53`).
- **Fixed:** `4d9806b` (paused vs starting), `ec74b65` (name in the notice).
- **Tests:** `wake-local-only.test.js`, `doctor.test.js`, `doctor.test.ts`.
- **Needs hardware:** a real microphone.
- **Open:** main's desktop notices are English only (a pattern across main, not only here).

### 7. Push-to-talk: works in code; the whole-PC key needs a hand test

- **Path:** `electron/services/push-to-talk.js` (`ptt:get-state` / `ptt:set-prefs`, helper started only where the platform layer allows it) → `ptt:event` → `hooks/usePttKey.ts` → `jarvis.talk(holding)`.
- **While locked:** only a release goes through, in main and in the page.
- **Saved in:** `push-to-talk.json`.
- **Settings:** shows loading and error states (`VoiceSection.tsx:178-198`).
- **Inventory item 29** ("the key goes nowhere") is fixed: `usePttKey.ts:36` listens.
- **Tests:** `usePttKey.test.tsx`, push-to-talk node tests.
- **Needs hand test:** the whole-PC key on a real keyboard and microphone (QA-INV-03).

### 8. Computer control (screen hands, mouse and keyboard): works in code; needs hand test

- **Switch:** `ScreenControlGroup.tsx` → `voice-beta:save-config {screen}` → `_aim` (`voice-beta/config.js`). Off by default (`screen-control-default.test.js`).
- **Platform gating:** `electron/platform/capabilities.js` `screen.hands`: Windows SendInput; Wayland portal; X11 with xdotool; none on macOS or wlroots.
- **Safety checks traced** (none weakened):
  - User took the mouse: the hands stop (`jv/hands.py`, `jv/screen.py`).
  - Password boxes: typing into them is refused (`jv/action_checks.py`).
  - Emergency stop (Ctrl+Alt+Esc): retried until the engine confirms the hands are latched; Chrome control is a target (BL-04, `07eeff5`).
  - The deny list, taint gate, upload question and approvals are unchanged.
- **Fixed:** `0cb3668` (stop key follows the switch), `5b6360f` (honest switch).
- **Tests:** `screen-control-default.test.js`, `emergency-stop.test.js`, `screen-control.test.tsx`, engine `test_stop_all.py`, `test_release_gates.py`.
- **Needs hand test:** real desktop use on Windows and on a Wayland portal desktop; the stop key after switching on at run time.

### 9. Screen awareness: works in code; needs hand test

- **Path:** `features/awareness/AwarenessMenu.tsx` → `services/awareness.ts` → `awareness:*` → `electron/services/awareness-manager.js` (focus watcher, ledger, diary, screen picture).
- **Before a picture**, it is refused when:
  - Awareness is off;
  - a private window or this app is in front;
  - the PC is locked;
  - Face Lock is closed;
  - the OS permission is missing (`permissionGate`).
- **After the picture:** the same check runs again (fixed in `5b25ee0`). Then the "looked" sign flashes.
- `fakeIpc.ts` is used by tests only. The page shows "Not available" when main does not answer.
- **Tests:** `cleanroom-sa-awareness-manager.test.js`, `cleanroom-ipc-awareness-handlers.test.js`, `screens-look-sign.test.js`, `awarenessMenu.test.tsx`, `brain.test.ts`.
- **Needs hand test:** a real screen and a real lock or unlock.

### 10. Browser: works in code; needs hand test

- **Jarvis Browser:**
  - Every `browser:*` channel checks its arguments and answers only the main window.
  - When locked (Face Lock or signed out), the view is hidden and requests are refused (`main/ipc/browser-handlers.js`).
  - The browser has its own session partition and navigation guards.
  - Settings are validated (`browser/settings.js`).
  - The panel shows error, crash and no-tab states (`BrowserPanel.tsx`).
  - It is an emergency-stop target.
- **Chrome control:**
  - Off by default, loopback only, with a pairing secret and a per-site allowlist.
  - Risky clicks go to the approval banner; password fields are refused (`chrome-control.js`).
  - When locked, everything except stop is refused (`chrome-control-handlers.js`).
- **Fixed:** `f2c43b3` (People coverage).
- **Tests:** `jarvis-browser.test.js`, `BrowserPanel.test.tsx`, `BrowserSettingsGroup.test.tsx`, `SitePermissionsGroup.test.tsx`, `chrome-control.test.js`, `chrome-control-handlers.test.js`, `chrome.test.tsx`, `identity-channel-rules.test.js`.
- **Open:**
  - The engine reads the download folders that count as outside content (`JARVIS_DOWNLOAD_FOLDERS`) only when it starts (`voice-beta-manager.js` → `download-folders.js`). A downloads folder changed in browser settings counts as outside content only after the engine restarts.
  - The save dialog lets one download go to any folder.
  - A fix needs either an engine update route or a restart on change. That is a design choice, so it is left for the security owner.
  - The Chrome extension is loaded by hand (developer mode).

### 11. Memory: works

- **Main:** `main/ipc/memory-handlers.js`.
  - The service is looked up per request (People can swap it), and errors are caught.
  - Changes reach every window as `memory:event`.
  - Export and import go through native dialogs only.
- **Engine:** uses the same database through stdout round trips (`app_memory.py`).
- **Page:** `features/memory/useMemory.ts` has loading, off, error and ready states, guards against late answers, and searches word by word while memory is paused.
- **Database:** migrations, quick check, damaged-file recovery with a banner, and backups (`memory/db.js`).
- **Tests:** the many `cleanroom-memory-*` / `memory-*` node tests, `cleanroom-ipc-memory-handlers.test.js`, `memory.test.tsx`, `review.test.tsx`, `options.test.tsx`, `shelves.test.tsx`.
- **Open (known):**
  - The tests run on a `node:sqlite` stand-in, not the real better-sqlite3 inside Electron.
  - The v3→v4 upgrade has never run on a real long-used file.
  - The backup mirror is not switched on (A10).
  - 26 memory handlers pass raw payloads (validation debt).
  - An import runs while memory is paused; it is a user action, so this may be by design.

### 12. Visual memory: works (face recognition needs a camera)

- **Main:**
  - Face teach, rename and forget answer the main window only (`main/ipc/visual-memory-handlers.js`).
  - Picture paths must be absolute JPG or PNG, not inside the faces folder, and under the size cap (`visual-memory/service.js:140-154`).
  - Album paths are checked (`photos.js` `checkRel`).
  - Faces are sealed at rest (`faces.js`).
- **Page:** `MemoryPhotos.tsx` shows signed-out, error and ready states; `MemoryFace.tsx` shows the face list.
- **Tests:** `cleanroom-ipc-visual-memory-handlers.test.js`, `ipc-visual-memory.test.js`, `cleanroom-stores-visual-service.test.js`, `face.test.tsx`.
- **Needs hardware:** face teaching and recognition with a camera.
- **Open (low):**
  - Main's own messages are shown as they are, in English only. Examples: `visual-memory/service.js:16-30` and the stored album caption at `:258-259`.
  - The caption stores the word "Jarvis" in the user's album text rather than the chosen name.
  - Moving these to codes the page translates is a separate i18n pass, the same as for other main-side messages.

## Test results (this branch, after the fixes)

| Check | Command | Result |
|---|---|---|
| Node | `node --test --test-reporter=dot "tests/node/*.test.js"` | 4,311 top-level results, 4,310 pass, **1 fail**: `cleanroom-vb-screen.test.js` "emergencyStop with an engine" (expects no `attempts` field). This failure was already there: it fails the same way at the base commit `7ea39b6`, it comes from the BL-04 retry (`07eeff5`), and `origin/production-readiness-final` has since fixed it (`9fdc9b5`, test only). Not caused by this mission. |
| Renderer | `npx vitest run --config src/renderer/vite.config.mts` (then `git checkout` of `surface.test.ts.snap`) | 206 files, 2,249 tests, all pass |
| Types | `npx tsc -p src/renderer/tsconfig.json` | exit 0 |
| IPC contract | `node tools/check-ipc.js` | `allowlist 437 · handled 437 · owed 0 · unreachable 0` (no channel added) |
| Python | none touched | not run |
| App smoke run | not run | no UI was changed in a way that a 30 s home smoke run would show, so the app was not launched |

## Open items for the owner or a later round

1. Automatic upload of local notes and to-dos after sign-in, with no question (owner rule "approval for data upload").
2. BL-07: chat delete and rename can lose a concurrent live save. Fix with main-side channels.
3. The download-folder taint list is refreshed only when the engine restarts.
4. Main-side messages (notices, visual memory, the account, Chrome refusals) are English only; a code-to-string pass is needed.
5. Hand tests: microphone conversation, wake word, the whole-PC push-to-talk key, screen hands (including the stop key after switching on at run time), awareness pictures, Google sign-in, face teaching.
