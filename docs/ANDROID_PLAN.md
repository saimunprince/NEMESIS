# Android plan: Jarvis for Android (companion first)

Status: written 14 December 2026 as a plan. Since 19 December 2026 the native app is partly built (protocol core, screens, call): see section 9. Implemented but not verified on a real phone.
Inspiration: a static study of "Claude Duet" (reports kept on the owner's PC, outside this repository). Used for structure and behaviour ideas only.

## 1. Decision

Jarvis on Android is a **companion to the PC Jarvis**, not a standalone clone and not a new cloud product.

Why:
- The engine (voice, brain, computer control, memory) lives on the PC and is local-first. A phone cannot run it.
- The phone side already exists as a PWA (`phone/`): sign-in with the same account, call Jarvis, photo during a call, switch character, to-dos and notes, Web Push, "from anywhere" over WebRTC + TURN (`docs/history/PARITY.md` section 5, `docs/ARCHITECTURE_MAP.md`).
- So the Android app reuses what is there: Supabase (auth, realtime `remote-<uid>`, tables, push keys), the WebRTC path to the PC, and `phone-server.js` / `phone-push.js`. **No new backend.** (Duet's plan needed one, 21 weeks for two people; that part is dropped.)

## 2. What we take from Duet (ideas, not code)

| Duet idea | Jarvis Android version |
|---|---|
| Voice call as a foreground service with mute/end on the notification, audio focus, Bluetooth routing | Same, for the Jarvis call (WebRTC to the PC). This is the main thing a PWA cannot do: stay alive with the screen off. |
| Approval cards, and push with inline actions | Jarvis already asks before risky tools (`approval.py`). Show the question on the phone as a notification with Approve / Deny, bound to the same request id. |
| Tasks list with states (running, blocked, done) | Mirror the existing `tasks` table and task feed. Read-only first. |
| Morning brief | Existing brief on the PC, delivered as a push, opened in the app. |
| Share target | "Share to Jarvis" sends text, link or photo to the PC as a note or a request. |
| Home-screen widget, Quick Settings tile, default-assistant role | Later. Tile = start a call. Widget = last task / to-do. Assistant role = long-press home. |
| Typed pending-route restore, deep links | One entry activity, a typed route, restored after process death. |
| Trusted-device signing of sensitive requests | Phone key in Android Keystore, enrolled by scanning a code on the PC. Sensitive actions (approve, computer control) need it. |
| Offline outbox | Queue to-dos, notes and approvals when offline; send on reconnect. |

## 3. What we leave out

Standalone accounts and billing in the app, connectors/MCP directory, remote computers, code sessions, multi-user rooms, a Claude-API backend, Play Billing. Billing stays on the existing manual-payment/licence flow.

## 4. Rules

- Own name, icon, colours and sounds. No Anthropic branding, assets, strings or prompts, and no copying of the decompiled source.
- Sign-in required before any Jarvis screen (`login-required`).
- Anything that sends data off the phone or PC follows the existing "ask first" rules (`security-decisions`).
- No fake success: an approval shows "sent" only after the PC confirmed it.
- Android is "supported" only after a run on a real phone. Until then: "Implemented but not verified".
- The reverse-engineering `data/` folder holds unredacted keys: keep it out of git.

## 5. Milestones (rough, one developer, guesses)

| # | Milestone | What you get | Time |
|---|---|---|---|
| A0 | Wrap the PWA (Trusted Web Activity or Capacitor) | An APK in days that behaves like the PWA. Proves pairing, mic and push on a real phone. Also finds the PWA's real gaps. | 3-5 days |
| A1 | Native shell (Kotlin, Compose, Koin, typed routes) | Sign-in with the same Supabase account, bottom nav, to-dos and notes, own design system | 2 wk |
| A2 | Call service | Native WebRTC to the PC, foreground service, notification mute/end, audio focus, Bluetooth, reconnect, screen-off | 3 wk (highest risk) |
| A3 | Approvals and push | FCM, inline Approve/Deny, task feed, morning brief, quiet hours from `notify-center.js` | 2 wk |
| A4 | Device trust | Keystore key, enrolment by code from the PC, signed approvals, revoke from the PC | 1.5 wk |
| A5 | Surfaces | Share target, Quick Settings tile, widget, then assistant role | 2 wk |
| A6 | Test and release | Real devices (2 phones + Bluetooth), TalkBack, battery, MASVS L1 checklist, Play data-safety and microphone declarations, closed test | 2 wk |

Total: about 12-14 weeks for one person, or A0 alone in a week. A0 is the right first step because it tells us what the PWA cannot do before we spend weeks on native code.

## 6. To check in the code before A1

1. Does the PC side already relay `approve` events to the phone? The engine emits `approve` to main; whether `phone-push.js` carries it is not confirmed.
2. Is the PC reachable only through Supabase signalling + TURN (500 MB/month trial), or also directly on the LAN? TURN cost decides whether call audio can go over mobile data.
3. Which `phone-server.js` endpoints are LAN-only (self-signed cert): a native app must pin or avoid that cert.
4. Where Jarvis keeps the task feed the phone reads (`tasks` table vs engine `tasks/store`).

## 7. Open decisions for the owner

1. Start with A0 (wrapped PWA) or go straight to native A1?
2. Real Android phone available for testing, and is the Android SDK to be installed on this PC or on the office PC?
3. App id and name (suggestion: own id, not `com.anthropic.*`).
4. Play Store release, or sideload APK only for now?

## 9. Status: the native app (19 Dec 2026, wave 2)

Built in `android/` (Kotlin, Jetpack Compose, minSdk 26). **Implemented but not verified on a real phone**: no phone was available. Everything below compiles into a debug APK and the logic runs in JVM unit tests; nothing has run on a device or against the owner's live account server.

### What is built

| Part | Where | State |
|---|---|---|
| Protocol v1 core (canonical JSON, code, signed envelopes, counter, sessions, links, approvals) | `protocol/` | Unit-tested against the PC's fixed vectors. A cross-check with the PC's own verifier (`electron/services/devices/protocol.js`) on envelopes signed by this code: shape ok, signature valid, tampered body refused, enrolment message accepted. |
| Controller: channel, linking, sessions, signed requests in order, call signalling, photos, approvals, tasks, disconnect, emergency stop | `core/RemoteLink.kt` | Unit-tested with a fake channel, a fake call and a fake clock (37 tests). A request the PC refuses with `no_session` / `session_expired` (the PC restarted) is sent once more in a new session, still only while in time. |
| Account channel: Supabase Realtime (Phoenix frames), private `remote-<user id>`, broadcast, presence `phone` | `core/Phoenix.kt`, `net/RealtimeChannel.kt` | Frames unit-tested; the socket code only compiles. |
| Sign-in: email and password against the account server's auth API, refresh, 30-day limit, sign-out | `net/AccountApi.kt`, `AppModel.kt` | Replies unit-tested; the calls only compile. The refresh token is encrypted with an AES-GCM key in the Android Keystore (`device/SecretBox.kt`). |
| Device key: ECDSA P-256 made in the Android Keystore, never leaves it | `device/KeystoreIdentity.kt` | Compiles. The Device tab shows where the Keystore says the key is (StrongBox, secure hardware, software). |
| Call: WebRTC audio both ways + `jarvis-photo` data channel, same voice settings as the page | `device/WebRtcCall.kt` | Compiles. Audio routing (loudspeaker), echo cancelling and a call to a real PC need a phone. |
| Typing by voice: Android SpeechRecognizer, one phrase per tap | `device/Dictation.kt` | Compiles. Only reachable when `TYPED_CHAT` is on (it is off, see below). |
| Screens: setup (scan or type the PC's phone link), sign-in, Talk, Tasks, Approvals, Files, Device, top bar with PC chooser and Stop | `ui/`, `MainActivity.kt` | Compiles. Not looked at on a screen yet. |

Screens, and what each does with protocol v1:

- **Setup**: the user scans the QR code the PC shows (Google Play services' own scanner screen: the app gets the text only and has no camera permission) or types the phone page's address. The app reads `config.json` next to that page, as the page does. Or the user types the account server's address and publishable key. Nothing is built into the app.
- **Sign-in**: always shows the account server's host (where the password goes) and the page host it was read from (or "Typed in by you"). A server read from a scanned or typed page must be confirmed ("Yes, this is my account server") before the email and password fields show; a server that is neither `*.supabase.co` nor on the page's own host gets a warning. The page host is the one the app read from, never a value inside `config.json`.
- **Linking** (Talk tab, when the chosen PC is not linked): key made in the Keystore on first use, `device-enrol` sent, the 6-digit code shown as `123 456`, "I confirmed it on the PC" asks for a session to find out whether the PC linked it.
- **Talk**: the orb is the call button (microphone asked at that moment); phase, what Jarvis heard and its activity come from the PC's `earbud-state`; mute, hang up; conversation (new or open) and character choosers fed by the PC's presence, sent as signed `chat` / `character`.
- **Tasks**: the PC's `agent-tasks` list; hidden when it is older than 90 s, as on the page. Progress bars only when the PC gave step counts.
- **Approvals**: listens for `device-approval-asked` (proposed, below); each question shows its seconds left; Approve / Deny go out as signed `approve` only while in time, checked again right before signing; "done" only after `device-approve-result`. An answer that missed its time is shown expired and is never sent after a reconnect (unit-tested, including a session that arrives after the deadline).
- **Files**: the system photo picker (images only, no storage permission); the photo is scaled to at most 1600 px JPEG and sent on the live call's `jarvis-photo` line in 16 KB chunks; "Jarvis has the photo" only on the PC's ack.
- **Device**: account, account server host, the page it was set up from, device id, key location, protocol version, channel state, every PC with online / linked / permissions / session end, "Forget on this phone", Disconnect, Sign out.
- **Stop** (top bar, every tab): ends the call (the PC is told first), drops a photo being sent and every request still waiting (none is sent later), calls off linking, forgets the requests already sent (a late `no_session` for one of them does not send it again after Reconnect), leaves the channel. It stays stopped until the user taps Reconnect, even when the sign-in is refreshed meanwhile.

### Rules kept

- No accessibility service, no foreground service, no control of other apps. The microphone is asked for only when the user taps Call or Speak, and leaving the screen ends the call and the dictation (one exception: the app's own photo picker, which covers the screen; the call then ends if the user is not back within 120 s, a first value). No background microphone.
- Backup and device transfer are off for all app data.
- Permissions in the merged manifest: INTERNET, RECORD_AUDIO, MODIFY_AUDIO_SETTINGS, plus ACCESS_NETWORK_STATE from Play services. No camera, no storage.
- New behaviour stays off: `BuildConfig.TYPED_CHAT = false`. `SCREEN_SHARE` exists as a flag only; nothing is built behind it.

### What protocol v1 does not cover (the app is honest about each)

| Wanted | In v1 | What the app does now | Proposed for the PC (not built there) |
|---|---|---|---|
| Typed chat | No kind for text; the PC has no text reply to a phone | Message box hidden (`TYPED_CHAT` off); the Talk tab says to use a call | Kind `say` `{ target, id, text }` (permission `talk`), answer `device-say-result` `{ deviceId, target, id, ok, code }`. The app can send it when the flag is on; a v1 PC refuses it (`bad_request`, checked with `protocol.js`). Text replies would need a further message. |
| Approvals on the phone | The PC answers `approve`, but does not tell phones its questions | Approvals tab explains this; tasks that wait for an answer show under Tasks | Event `device-approval-asked` `{ target, approvalId, question, expiresAt }` to phones with `approve` and a live session. PC to phone messages are not signed in v1, so the question text could be forged by another session on the account; the answer is still checked by the PC. |
| Emergency stop of the PC's work | No stop kind | Stop ends everything on the phone and says that the PC is stopped with Ctrl+Alt+Esc or its Stop button | Kind `stop` `{ target }` (any linked device, or a new permission) calling the PC's one emergency stop (`emergency-stop.js`). |
| Files other than photos | Photos only, on the call | Files tab says so | A file kind with size limits and the upload approval rules (SA-04). |

### What the owner must provide

- Nothing in the app's source. On the phone: the PC's phone page address (hosted, with a normal certificate) or the account server's https address and its publishable key (the same values the PC's phone page serves in `config.json`).
- The PC's Wi-Fi page uses a certificate the PC made itself; the app refuses it (accepting it would accept anyone's). Use the hosted page's address, or type the server.
- Calls on mobile data need the owner's TURN link (`turnUrl` in the page's config), as for the page.
- Google sign-in: not in the app. It needs an app return address registered in the owner's account project first.

### Needs a real phone (not done)

Linking with a real PC (code on both screens), a call both ways (audio, loudspeaker, echo, Bluetooth), a photo arriving on the PC, the Play services scanner, the Keystore key's location on that phone, the Realtime socket against the live server (join, presence, token refresh, reconnect), SpeechRecognizer, TalkBack, battery. Also not done: a Bengali string table for the app, Play data-safety and microphone declarations (no release is planned).

### Tests and build (19 Dec 2026, this PC)

`cd android && ./gradlew.bat assembleDebug testDebugUnitTest`: build successful, debug APK 51 to 52 MB depending on the build (51,599,943 bytes after the repair below; WebRTC native libraries for three ABIs). Unit tests after the repair: 63 pass, 0 fail (`DeviceProtocolTest` 16, `RemoteLinkTest` 37, `WireTest` 10). `./gradlew.bat lintDebug` (before and after the repair): 0 errors, 8 warnings (style and "target API not the newest"). `testDebugUnitTest` also writes `app/build/interop/android-envelope.json`, `android-enrol.json` and `android-say.json` for the cross-check with the PC's verifier.

Dependencies added in this wave: `com.google.android.gms:play-services-code-scanner:16.1.0` (Google Play services terms, not open source; the scanner runs in Play services) and `androidx.fragment:fragment:1.9.2` (Apache-2.0; replaces the old one the scanner brings). Already declared before: OkHttp 5.5.1 (Apache-2.0), `io.github.webrtc-sdk:android` 150.7871.10 (BSD-3-Clause), AndroidX / Compose (Apache-2.0).

### Repair after the independent check (19 Dec 2026)

An independent check found five problems; each was confirmed by reading the code, and the three logic ones also by a probe.

| Problem | Fix | Test |
|---|---|---|
| The sign-in screen did not show where the password goes. A look-alike page could name its own account server in `config.json`, and the app took it without showing the host. | Sign-in and the Device tab show the account server's host and the page host. A server read from a page must be confirmed before the password fields show (`AccountView.serverConfirmed`, pref `server.confirmed`; a server typed by hand counts as confirmed). Warning when the server is neither `*.supabase.co` nor on the page's host (`LinkConfig.serverLooksOdd`, a rule of thumb). `AppModel.signIn` refuses an unconfirmed server. | `WireTest`: page host never taken from the file, kept in the saved copy, warning rule. Limit: a look-alike page that names its own `*.supabase.co` project gets no warning; the shown host and the confirmation are the defence. The screens were not looked at on a phone. |
| A request sent before Stop could go out again after Reconnect (a late `no_session` refusal re-sent it). | `stop()` and `start()` clear the in-flight list. | `RemoteLinkTest`: late refusal after Stop and Reconnect (channel that reports its close and one that does not), late refusal on a new channel without Stop. |
| The Stop tests passed even when Stop stopped dropping waiting requests (the fake hid it). | `FakeChannel` records every attempted send, including refused ones, and can report or not report its close (the real channel reports it). | The PC's late session answer for a pre-Stop request, delivered on the new channel: nothing is attempted. With the three fixes reverted in a scratch copy, 5 of the new tests fail. |
| Sign-out kept the previous account's linked PCs. | Links belong to one account: `RemoteLink.useAccount(userId)` (called before the channel starts) forgets links, sessions and the chosen PC when another account signs in; pref `device.linked.account`. The same account signing in again keeps its links. Switching accounts back means linking again (the PC accepts a re-enrolment). | `RemoteLinkTest`: same account keeps, other account forgets, links of an unknown account dropped at first sign-in. |
| Inaccuracies: a comment named `PhoenixTest`; APK size; number of tests the deadline recheck protects. | Comment says `WireTest`; size given as a range with the measured bytes. The check found that removing the deadline recheck makes 2 tests fail (`approval_neverSentAfterItsTimeEvenWhenTheSessionComesBack`, `approval_retriedAfterALostSessionOnlyWhileInTime`), not 1 (not rerun in this repair). | - |
