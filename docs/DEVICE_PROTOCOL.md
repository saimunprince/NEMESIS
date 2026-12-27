# Trusted-device protocol (v1)

Written 19 Dec 2026 for remediation items S03 and S04 (`docs/REMEDIATION_PLAN.md`). This is the contract between the PC (`electron/services/devices/`, `src/renderer/features/remote/useRemoteLink.ts`) and every phone client: the phone page (`phone/app.js`) and the native Android app. A client that follows this page talks to the PC; anything else is refused.

Status: **Implemented on the PC and the phone page, not verified on a real phone.** Values marked *first value* are starting points chosen on 19 Dec, not measured; change them here and in `electron/services/devices/protocol.js` together.

## 1. What changes

Before v1 anyone signed in to the same account could call the PC over the account's private channel. From v1:

- Each phone is **enrolled** once per PC, from that PC, while the PC is signed in and unlocked. The user compares a 6-digit code shown on both screens and confirms it on the PC.
- Every request from the phone is **signed** with a key that never leaves the phone, and checked by the PC **before anything else happens**.
- Each enrolled phone has its own **permissions**. A new phone gets `talk` and `progress` only.
- **Revoke** removes the phone's key, ends its live call and refuses its next request. **Stop notifications** is a separate action and keeps today's behaviour (it deletes the phone's Web Push subscription row and nothing else).
- Phones linked before v1 have no key on the PC and **must enrol again**. The PC answers their unsigned call offers with a hang-up whose reason is `not_enrolled`.

Transport does not change: the Supabase private realtime channel `remote-<user id>` (broadcast and presence) and the WebRTC call. Signed in alone is no longer enough.

## 2. Keys and identifiers

| Item | Form |
|---|---|
| Device key | ECDSA P-256 (secp256r1, `prime256v1`). Made on the phone; the private half never leaves it. Phone page: WebCrypto, `extractable: false`, kept in IndexedDB. Android: Android Keystore. |
| `publicKey` | The public key as **SPKI DER**, standard base64 (with `+ /` and `=` padding). |
| `deviceId` | 16 random bytes (128 bits), **base64url without padding** (22 characters, `[A-Za-z0-9_-]`). Made once per phone install, together with the key. |
| `nonce` | 16 random bytes, base64url without padding (22 characters). |
| `sessionId` | 16 random bytes, base64url without padding (22 characters). Proposed by the phone in a `session` request. |
| `target` | The PC's id as it appears in the PC's presence entry (`presence.desktop[].deviceId`, for example `pc-6f1c…`). Pattern `[A-Za-z0-9_-]{8,80}`. |

## 3. Enrolment

Only from a PC that is **signed in** and **not locked** (Face Lock), and only where the PC has **protected storage** for secrets (Windows DPAPI, macOS Keychain, a real Linux keyring; never Linux `basic_text`). Otherwise the PC refuses with `signed_out`, `locked` or `secure_storage_unprotected`.

1. Phone → PC, broadcast event **`device-enrol`**:

   ```json
   { "type": "enrol", "v": 1, "deviceId": "…22…", "name": "Android phone · Chrome", "platform": "web",
     "publicKey": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE…", "nonce": "…22…", "target": "pc-…" }
   ```

   `name`: 1 to 60 characters, shown on the PC. `platform`: 1 to 20 characters of `[a-z0-9_-]` (`web`, `android`, `ios`). `target` is a v1 refinement: an account can have several PCs on the channel, and only the named PC answers.

2. PC → phone, event **`device-enrol-reply`**: `{ "deviceId", "target", "nonce": "<PC nonce>" }`.

3. Both sides compute the **code**:

   ```
   digest = SHA-256( SPKI-DER bytes of publicKey || 16 bytes of phone nonce || 16 bytes of PC nonce )
   code   = (digest[0..3] read as an unsigned 32-bit big-endian integer) mod 1 000 000, as 6 digits with leading zeros
   ```

   Shown as `123 456`. The phone shows it with "Check that your PC shows the same code, then confirm on the PC". The PC shows it in Settings > Jarvis Remote > Linked devices with **Codes match: link** and **Not mine: refuse**, and raises a desktop notification that points there.

4. On confirm the PC stores the device and sends **`device-enrolled`**: `{ "deviceId", "target", "permissions": ["talk", "progress"] }`. On refusal, expiry or any failure: **`device-enrol-refused`**: `{ "deviceId", "target", "code" }` with `code` one of `rejected`, `expired`, `locked`, `signed_out`, `secure_storage_unprotected`, `registry_unreadable`, `write_failed`, `bad_request`.

Rules:
- One enrolment waits at a time per PC; a newer one replaces it. A waiting enrolment expires after **5 minutes** (*first value*), and is dropped when the PC locks or signs out.
- Confirming checks again that the PC is signed in, unlocked and has protected storage.
- Enrolling a `deviceId` that is already known replaces its key, name and platform; its permissions start again from `talk` and `progress`. The user still has to confirm the code.
- If the phone misses `device-enrolled`, it may simply send a signed `session` request (section 5): a success means it is enrolled.

## 4. The PC's record

Stored in `<userData>/trusted-devices.json`, encrypted through the key store (`electron/services/key-store.js`). Written only when the key store reports protected storage; never as plain text.

```json
{ "v": 1, "devices": [
  { "deviceId": "…", "name": "…", "platform": "web", "publicKey": "…", "permissions": ["talk", "progress"],
    "createdAt": 1766140000000, "lastSeen": 1766140000000, "revoked": false, "revokedAt": null, "counter": 1766140000123,
    "accountId": "<user id of the account the PC was signed in to>" }
] }
```

- A device belongs to the account the PC was signed in to when it was enrolled. Signed in to another account, the PC does not know it (`unknown_device`) and Settings does not list it.
- A re-enrolled device keeps its last counter: its next request must still count up from there (the suggested `max(last + 1, Date.now())` does).
- `counter` and `lastSeen` of ordinary requests are written within 10 s (*first value*); every session start is written before the session is used.

A revoked device keeps a record with `revoked: true`, `revokedAt` and an empty `publicKey` (its key is removed), so its next request is refused as `revoked`. The PC keeps the newest 50 revoked records (first value), counted apart from the 50 linked devices; an older revoked device is then refused as `unknown_device` instead.

## 5. Signed requests

Phone → PC, broadcast event **`device-request`**, payload:

```json
{ "v": 1, "deviceId": "…", "sessionId": "…", "counter": 1766140000123, "ts": 1766140000123,
  "kind": "offer", "body": { "target": "pc-…", "callId": "…", "sdp": "…", "iceServers": [] }, "sig": "…" }
```

| Field | Rule |
|---|---|
| `v` | `1` |
| `counter` | Integer, 1 to 2^53 − 1. **Strictly greater** than the last counter the PC saw from this device. The phone keeps one counter for all PCs. Suggested: `max(last + 1, Date.now())`, so a cleared counter still moves forward. |
| `ts` | Milliseconds since 1970 (UTC), integer. Refused when `|PC now − ts| > 60 000` (*first value*). |
| `kind` | One of the kinds in section 6. |
| `body` | A JSON object. **Always holds `target`**, the PC the request is for; a PC ignores requests for another PC without answering. |
| `sig` | ECDSA P-256 with SHA-256 over the UTF-8 bytes of the **canonical JSON** of the whole payload **without `sig`**. Encoded base64url without padding. Preferred form: the 64-byte IEEE P1363 `r‖s` (what WebCrypto makes). DER (what Android Keystore's `Signature.sign()` makes) is accepted too. |

### Canonical JSON

The exact text that is signed:

- Objects: keys sorted by UTF-16 code unit (JavaScript's default `sort()`, Kotlin's `String.compareTo`), written `{"a":1,"b":2}`: no spaces, no newlines. Keys whose value is `undefined` (JavaScript) are left out; `null` is written `null`.
- Arrays: in their order, `[1,2]`.
- Strings: as JavaScript's `JSON.stringify` writes them: `"` and `\` escaped as `\"` and `\\`; U+0008, U+0009, U+000A, U+000C, U+000D as `\b \t \n \f \r`; every other character below U+0020 as `\u00XX` with **lowercase** hex; a lone surrogate as `\udXXX` (lowercase); every other character as itself (UTF-8, not escaped; `/` is not escaped).
- Numbers: **integers only**, in plain decimal (`-12`, `0`, `1766140000123`). A request holding a fractional number, `NaN` or an infinity is refused as `bad_request`.
- `true`, `false`, `null` as such.

Example: `{"body":{"callId":"c1","target":"pc-1"},"counter":5,"deviceId":"AAAAAAAAAAAAAAAAAAAAAA","kind":"hangup","sessionId":"BBBBBBBBBBBBBBBBBBBBBB","ts":1766140000000,"v":1}`.

### What the PC checks, in this order, before anything else

| # | Check | Refusal `code` |
|---|---|---|
| 1 | Shape: fields, types, sizes (whole payload at most 300 000 characters of JSON) | `bad_request` |
| 2 | `body.target` is this PC | none: ignored without an answer |
| 3 | The device is known | `unknown_device` |
| 4 | The device is not revoked | `revoked` |
| 5 | The signature is good for the stored public key | `bad_signature` |
| 6 | `counter` is greater than the last seen (the counter is then remembered) | `replayed` |
| 7 | `|now − ts|` at most 60 s | `stale` |
| 8 | Kind `session`: a new session starts (below). Any other kind: the device has a live session with this `sessionId` | `no_session`, `session_expired` |
| 9 | The device's permissions include the kind's permission | `not_permitted` |

Refusals go back as **`device-refused`**: `{ "deviceId", "target", "code", "kind", "counter" }`. A refused request has no effect.

### Sessions

- Kind `session`, body `{ "target" }`, with the new session's id in the envelope's `sessionId`. The PC answers **`device-session`**: `{ "deviceId", "target", "sessionId", "expiresAt", "permissions" }`.
- A session lasts **12 hours** (*first value*). One live session per device per PC; a new `session` request replaces it.
- Sessions live only in the PC's memory: they end when the PC app restarts, signs out, or the device is revoked. The phone answers `no_session` or `session_expired` with a new `session` request.
- The phone should start a new session a minute before `expiresAt`.

## 6. Kinds and permissions

| Permission | Kinds and what they allow | New device |
|---|---|---|
| `talk` | `offer`, `ice`, `hangup`: the WebRTC call (voice both ways). `chat`: start a new conversation or open one. `todo`, `note`: change the account's to-dos and notes (the PC makes the change) | yes |
| `progress` | The PC's running and waiting background tasks (event `agent-tasks`, PC → phone). The PC sends the list only while at least one device with `progress` has a live session | yes |
| `send_photo` | A photo over the call's `jarvis-photo` data channel | no |
| `approve` | `approve`: answer one of Jarvis's "ask before" questions | no |
| `settings` | `character`: change the active character | no |
| `computer` | `computer`: reserved; refused as `not_supported` in v1 after the checks | no |
| (none) | `session` | any enrolled device |

Bodies (each also holds `target`):

| Kind | Body |
|---|---|
| `session` | `{ target }` |
| `offer` | `{ target, callId, sdp, iceServers }`: as the earlier `earbud-offer` |
| `ice` | `{ target, callId, from: "phone", candidates: [{ candidate, sdpMid, sdpMLineIndex }] }` |
| `hangup` | `{ target, callId, from: "phone" }` |
| `chat` | `{ target, action: "new" }` or `{ target, action: "open", sessionId: "<conversation id>" }` (this `sessionId` names a conversation, not a protocol session) |
| `character` | `{ target, characterId }` |
| `approve` | `{ target, approvalId, approved }`: `approvalId` is the 32-hex id of the question, `approved` a boolean |
| `computer` | `{ target, … }`: reserved |
| `todo` | `{ target, reqId, op: "add", title }` or `{ target, reqId, op: "done", id, done }`: `title` at most 500 characters |
| `note` | `{ target, reqId, op: "save", id?, title, body }` or `{ target, reqId, op: "delete", id }`: `title` at most 200, `body` at most 20 000 characters |

`todo` and `note` (27 Dec 2026): the phone page reads to-dos and notes from the account but no longer writes them itself. It asks the PC with a signed request; the PC checks it like any other (section 5), makes exactly the one change the request names, and answers **`device-data-result`**: `{ deviceId, target, reqId, ok, code }`. A phone that is not linked, or whose PC is not online, cannot change them. Limit: the account service itself still accepts a write from any session signed in to the account (closing that needs a change to the tables' rules, not made here).

PC → phone messages keep their earlier names and bodies: `earbud-answer`, `earbud-ice`, `earbud-state`, `earbud-hangup`, `agent-tasks`. Added: `device-enrol-reply`, `device-enrolled`, `device-enrol-refused`, `device-session`, `device-refused`, `device-revoked` (`{ deviceId, target }`), `device-permissions` (`{ deviceId, target, permissions }`), `device-approve-result` (`{ deviceId, target, approvalId, ok, code }`), `device-data-result`. Each carries the PC's signature (section 9).

## 7. Revoke, permissions, stop notifications

- **Revoke** (Settings > Jarvis Remote > Linked devices): the PC removes the key, ends the device's session, ends its live call at once (hang-up reason `revoked`), sends `device-revoked`, and refuses every later request as `revoked`. The device must enrol again to come back. Revoke takes effect in memory at once even if saving the record fails; the failure is shown.
- **Permission switches**: take effect on the next request. Turning `talk` off ends that device's live call. The PC sends `device-permissions`.
- **Stop notifications** (same page, and Status > Phones): deletes the phone browser's Web Push subscription. It does not unlink the device, and Revoke does not stop notifications.

## 8. Approvals from a phone

An `approve` request is accepted only for a question the engine is still waiting on: the question's own time limit applies (90 s by default, at most 300 s, `approval-requests.js`), each answer is used once, and the request itself must be within the 60 s window. A question that waited past its time is refused (`unknown_approval`) and is **never run after a reconnect**. `approve` is refused while the PC is locked (`locked`). The PC answers `device-approve-result`.

## 9. What v1 does not cover (known limits)

- **PC → phone messages are signed with the PC's own key (27 Dec 2026).** The PC keeps an ECDSA P-256 pair in `<userData>/trusted-devices-pc-key.json` (encrypted through the key store, protected storage only). Every message to a phone gets `pcSig: { v: 1, pc, n, ts, sig }`: `pc` is the PC's id on the channel, `n` a number that only goes up, `ts` the time in ms, `sig` the 64-byte `r‖s` signature (base64url) over the canonical JSON of `{ v, event, pc, n, ts, payload }`, where `payload` is the message without `pcSig`. `device-enrolled` and `device-session` also carry `pcKey` (SPKI DER, base64), inside the signed payload.
  - The phone page keeps the `pcKey` it gets in the answer to its own link or session request, and from then on acts only on messages from that PC with a good signature, a `ts` within 60 s and an `n` it has not seen. A new link replaces the key. A wrong signature brings the "link again" card back.
  - **Limits.** The first key is taken on trust (it is not part of the 6-digit code): another session signed in to the same account that answers a phone's first link or session request before the PC does could give its own key. A PC whose key the phone does not hold (an app from before signing) cannot be checked; its unsigned messages are still taken while `REQUIRE_PC_SIGNATURE` in `phone/app.js` is `false`. The Android app does not check `pcSig` yet.
- **Presence and the task list are readable by every session on the account channel**, as before: the PC's name, character names, conversation titles and running-task summaries. `progress` decides whether the PC sends the task list, not who can read it.
- One phone page open in two tabs shares one counter in `localStorage`; requests can cross and be refused as `replayed`. The page recovers on the next request.
- Clocks more than 60 s apart refuse every request (`stale`); the phone says so.
- The phone page's private key is as safe as the browser's storage for the site. Clearing site data removes the key: the phone must enrol again.

## 10. Test list (PC side)

`tests/node/devices-protocol.test.js`, `tests/node/devices-registry.test.js`, `tests/node/devices-enrolment.test.js`, `tests/node/devices-phone-page.test.js`, `tests/node/devices-pc-key.test.js`, `src/renderer/services/remote/remote.test.ts`, `src/renderer/services/remote/signedSend.test.ts`, `src/renderer/features/settings/devices.test.tsx`: unknown device, revoked mid-call, replayed message, old timestamp, expired session, missing permission, enrolment while locked, enrolment while signed out, tampered body, wrong key, canonical JSON vectors, code derivation vectors, DER and P1363 signatures.

### Vectors for other clients

`tests/node/devices-protocol.test.js` holds fixed vectors (a canonical-JSON input and output, and a code from fixed key and nonces) that the Android app's unit tests should reproduce.
