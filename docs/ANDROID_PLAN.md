# Android plan: Jarvis for Android (companion first)

Status: PLAN, nothing built. Written 14 December 2026.
Inspiration: a static study of "Claude Duet" (reports kept on the owner's PC, outside this repository). Used for structure and behaviour ideas only.

## 1. Decision

Jarvis on Android is a **companion to the PC Jarvis**, not a standalone clone and not a new cloud product.

Why:
- The engine (voice, brain, computer control, memory) lives on the PC and is local-first. A phone cannot run it.
- The phone side already exists as a PWA (`phone/`): sign-in with the same account, call Jarvis, photo during a call, switch character, to-dos and notes, Web Push, "from anywhere" over WebRTC + TURN (`docs/PARITY.md` section 5, `docs/ARCHITECTURE_MAP.md`).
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
