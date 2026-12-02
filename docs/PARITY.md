# Jarvis — what the original had on its servers, and where each piece stands

The owner wants every server-backed feature of the original app back, on his own Supabase project
(`electron/cloud.json`). This is the checklist. State as of 2026-12-01.

Legend: **DONE** works on the owner's backend · **LOCAL** works without a server · **STUB** the
handler answers a fixed value · **HIDDEN** the control exists but is hidden · **MISSING** not built.

## 1. Account
| Feature | State | To finish |
|---|---|---|
| Email + password account (new; the original had Google only) | DONE — `electron/services/cloud-account.js`, card in the profile menu | — |
| Google sign-in (browser, returns to the app) | DONE — tested end to end (owner's Gmail). Google client "Jarvis Supabase" in Google Cloud project "Gemini Project 4"; app is in Testing mode (test user: the owner's Gmail). Supabase: Google provider on, redirect `http://127.0.0.1:*/callback` allowed | to let anyone sign in: add a home page + privacy policy on the Branding page, then Publish app |
| Profile name / avatar from the account | DONE — `auth-get-profile` reads name and picture from the signed-in token (`cloud-account.profile()`) | — |
| Sign out of this device / free the device slot | DONE — `auth-logout-device` and sign-out delete this PC's row in `licence_devices` | — |
| One identity in the app (the page still shows `<user>@local`) | LOCAL | make the page's account view follow the signed-in account |

## 2. Licence, plans, billing, limits
| Feature | State | To finish |
|---|---|---|
| Access check (approved, licence) | DONE — `electron/services/billing.js` reads `licences`; free for everyone unless `app_config.licence_required` is true. Each PC takes a slot in `licence_devices` (up to `licences.devices`, default 3); a 4th PC is locked only when a licence is required | — |
| Plan catalogue (`plans.json`) | DONE — `plan-menu` returns `app_config` key `plans` (original plans.json shape); none set → built-in wording | owner adds `plans` if wanted |
| Card checkout | not used (owner chose manual bKash/Nagad) | — |
| Billing button, Subscription tab, "Billing history" labels | DONE — shown once payment is set up | — |
| Manual payment (bKash / Nagad / Rocket / Upay screenshot, checked by the owner) | DONE — `supabase/billing.sql` (claims, licences, private bucket); the original payment screen, sign-in on it, approve in the dashboard → unlocks | owner: price + numbers in `app_config.payment` |
| Account tab: balance, usage, period end, extra usage | HIDDEN (`settings-tab-subscription`) | gateway `/balance`, `/extra-usage` |
| Usage limits (no balance, session limit, plan limit) | MISSING | gateway metering |

## 3. Hosted AI ("Jarvis Cloud") — all MISSING
The page needs `jarvis-cloud-token` to return a `gateway` address; without it every Cloud route
fails by design. Routes the gateway must offer (all with the account's token):
`POST /v1/voice-beta/session` · Gemini Live relay (WebSocket) · `/v1/voice-beta/listen` (WebSocket) ·
`POST /v1/voice-beta/speech` · `POST /v1/voice-beta/transcribe` · `POST /v1/chat/completions` ·
`POST /v1/messages` · `POST /v1/search` · `/v1/computer` · `POST /v1/device-keys` · `GET /balance` ·
`POST /extra-usage` · `GET /health` · `GET /v1/push/status` · `POST /v1/push/notify`.
Needs: where it runs (Supabase Edge Functions cover the HTTP routes; the WebSocket relays need a
long-lived server), the provider keys that pay for usage, and metering. The "Choose what runs
Jarvis" card is HIDDEN until then.

## 4. Notes and to-dos
DONE on the owner's Supabase (`public.notes`, `public.tasks`; the bundle is patched from its `app`
schema to `public`). Signed out: LOCAL. Local rows go up on first sign-in.

## 5. Phone
| Feature | State | To finish |
|---|---|---|
| Linking PC and phone (same account) | DONE | — |
| Call Jarvis, photo during a call, switch character, pick a conversation | DONE on the same Wi-Fi (`phone/`, served by `electron/services/phone-server.js`) | — |
| To-do and notes on the phone | DONE | — |
| From anywhere (mobile data) | DONE (needs a real-phone test) — Metered TURN (trial, 500MB/month) via `turnUrl` in the page's config.json, from `phone.local.json` (not in git) | — |
| "Hear from Jarvis" (the PC messages the phone when you are away) | DONE (needs a real-phone test) — the brain's `message_phone` tool (signed in) → engine event "phone" → `electron/services/phone-push.js` (Web Push, VAPID pair per account in `push_keys`) → phones in `push_subscriptions`; the phone page has "Hear from Jarvis · Turn on" and `sw.js`. SQL: `supabase/push.sql` (applied). iPhone: only from the Home Screen app | — |
| Tour stop "Jarvis Remote" | DONE (back in the tour; "Support & feedback" too, shown once a support contact is set) | — |

## 5b. Hosting
Phone page: DONE — Cloudflare Pages `https://jarvis-phone-da0.pages.dev` (upload `release/phone-site.zip` from `node tools/pack-phone.js`). Calls over mobile data go through Metered TURN (`phone.local.json` → config.json `turnUrl`).

## 6. Updates and downloads
STUB (`check-for-updates` → `no_feed`). Needs a file host for the update feed, the updater wired,
the swap helper shipped, real changelog / download addresses, and a signing certificate.

## 7. Support, feedback, growth
| Feature | State | To finish |
|---|---|---|
| Support contact | DONE — read from the `app_config` table (key `support`); the Support tab shows once a contact is set | owner fills in `support` |
| In-app feedback (stars + text) | DONE — `feedback` table, button back (`electron/services/api-bridge.js`) | — |
| User interview (text / voice) | text answers go to `feedback` (category `interview`); voice mode needs the gateway | gateway |
| Onboarding: "how did you find us", character statistics, contact form, onboarding steps | DONE — `events` table (`electron/services/events.js`); the found-us step is back. The contact step (email/WhatsApp, starts on +880) is back too | — |
| Channel card (community link) | HIDDEN; `app_config` key `channel_url` is read but not yet wired to the card | owner's link + un-hide |
| Telemetry: app opens, onboarding steps, finished agent work | DONE (`events`) | — |

## 8. Not server-backed, still missing
Visual Hub frame-navigation guard: DONE (`will-frame-navigate` → `electron/services/frame-guard.js`).

Tutorial video file (tab hidden). DONE: single-instance lock retry, hang guard ("not
responding": wait / reload / quit), load retry, closing overlay.

## Decisions only the owner can make
Payment provider and prices · which keys pay for Jarvis Cloud · domain / hosting · whether email
confirmation stays on · code-signing certificate.
