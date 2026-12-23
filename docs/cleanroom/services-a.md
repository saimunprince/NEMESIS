# Clean-room group "services-a": behaviour specifications (stage 1)

Status: stage 1 (specification) for the PROV-01 group "services-a". See `docs/SOURCE_PROVENANCE.md`
and the format set by `docs/cleanroom/pilot.md`.

This document describes what fourteen main-process services do, so that an engineer who has
never seen the current files can write new ones. It states the public API, who calls it and what
they rely on, the observable behaviour, the formats on disk, over IPC and between processes, and
the security rules. It does not describe how the current code is built. Do not read the current
files while implementing. Read this document and the test files listed for each module.

Modules in this group (all in `electron/services/`):

1. `facelock-core.js`: Face Lock rules and arithmetic (no Electron)
2. `facelock-manager.js`: Face Lock state, attempts, tickets and events
3. `frame-guard.js`: blocks a Visual Hub page from navigating its frame
4. `login-result-page.js`: the browser page shown after a loopback sign-in
5. `machine-id.js`: the stable id of this computer (a server-side device slot)
6. `visual-page-capture.js`: a full-length PNG of a Visual Hub page
7. `voice-reminders.js`: reads the engine's scheduled reminders (read only)
8. `awareness-timeline.js`: the Awareness diary and day ledger (no Electron)
9. `awareness-focus-watch.js`: the Windows focus-watch script (a string)
10. `awareness-manager.js`: Awareness signals: idle, lock, sleep, focus, calls, screen pictures
11. `gesture-motor.js`: turns HUD commands into real pointer and key input (no Electron)
12. `gesture-control.js`: Gesture Control on/off, HUD window and IPC
13. `push-to-talk-gesture.js`: press / hold / tap / release from hotkey repeats (no Electron)
14. `push-to-talk.js`: push-to-talk preferences and the system-wide shortcut helper

Shared rules for all fourteen:

- CommonJS modules for the Electron main process. Modules marked "no Electron" above must load and
  run under plain Node with no `electron` import at all. The others import `electron` at load time;
  the tests replace it with a fake through `require.cache`, so every Electron object must be read
  from the `electron` module export (not from globals) and only the members named in this document
  may be used.
- Which operating system this is comes from the platform layer (`electron/platform`:
  `current().os` is `'windows' | 'linux' | 'macos' | 'unknown'`, `osName(platform)` maps a Node
  platform string). Code outside `electron/platform` must not read `process.platform`
  (`tests/node/platform-guard.test.js`). Three files of this group are on the allowlist
  `tests/node/platform-guard-allowlist.json` today: `gesture-control.js` (2 lines),
  `gesture-motor.js` (1 line), `push-to-talk.js` (2 lines). A rewrite may read the OS on the same
  number of lines or fewer, never more. If it reads on fewer, lower or remove the entry in the
  allowlist in the same change (the guard also fails on a stale entry).
- Generated helper scripts that are JavaScript template strings (sections 9 and 14) must contain
  no backslash, no backtick and no `${`.
- No telemetry and no network calls in any of these modules (`visual-page-capture.js` actively
  refuses all network traffic). Nothing here sends user or machine data off the computer, except
  that the value from `machine-id.js` is used by its callers as a device id.

Acceptance: each module passes its listed tests unchanged, and the whole suite
(`node --test "tests/node/*.test.js"`) stays green.

A note on "test-visible members": some existing tests (written before this clean-room work)
reach members whose names begin with `_` or plain fields. Those names are listed per module under
"Test-visible members". They are part of the contract only because those tests must pass
unchanged; give them the stated meaning.

---

## 1. facelock-core (`electron/services/facelock-core.js`)

### Purpose

The pure rules of Face Lock: comparing face prints, preparing enrolment templates, PIN rules and
hashing, the failed-attempt counter and lockout schedule, cleaning the saved state, and making
management tickets. No Electron, no files, no clock of its own (every time is passed in).

Face Lock has three parts. The renderer finds the face and checks liveness (a blink), and turns
each face into a face print of 128 numbers (SFace model). Only the third part, deciding whether
prints match, lives in the main process and uses this module. Stored templates never go back to
the renderer.

### Public API (module exports)

| Export | Kind | Value / meaning |
|---|---|---|
| `EMBEDDING_DIM` | number | `128` |
| `MIN_TEMPLATES` / `MAX_TEMPLATES` | number | `3` / `12` (enrolment prints) |
| `MIN_PROBES` / `MAX_PROBES` | number | `3` / `8` (prints in one unlock attempt) |
| `MATCH_THRESHOLD` | number | `0.5` (cosine similarity) |
| `PROBE_COHERENCE_MIN` | number | `0.45` |
| `TEMPLATE_COHERENCE_MIN` | number | `0.3` |
| `PIN_LENGTH` | number | `6` |
| `MAX_FREE_ATTEMPTS` | number | `5` |
| `LOCKOUT_STEPS_MS` | number[] | `[30000, 60000, 300000, 900000]` |
| `TICKET_TTL_MS` | number | `120000` |
| `CLEAN_ATTEMPTS` | frozen object | `{ failCount: 0, lockoutUntil: 0 }` |
| `normalizeEmbedding(raw)` | function | unit-length array of 128 numbers, or `null` |
| `cosine(a, b)` | function | dot product of two unit vectors |
| `matchProbes(rawProbes, templates, threshold = MATCH_THRESHOLD)` | function | `{ ok, score, reason }` |
| `prepareTemplates(raw)` | function | `{ ok:true, templates }` or `{ ok:false, reason }` |
| `isValidPin(pin)` | function | boolean |
| `hashPin(pin, saltHex?)` | function | `{ salt, hash }` (hex strings) |
| `verifyPin(pin, record)` | function | boolean |
| `lockoutRemaining(state, now)` | function | ms still to wait, `0` = may try |
| `attemptsLeft(state)` | function | free attempts left |
| `registerFailure(state, now)` | function | new `{ failCount, lockoutUntil }` |
| `sanitizeState(raw)` | function | clean saved state or `null` |
| `newTicket(now)` | function | `{ value, expiresAt }` |

### Callers

- `facelock-manager.js` (section 2): everything above.
- `electron/main/ipc/facelock-handlers.js`: its outer shape limits mirror these numbers (at most 8
  probes, at most 12 templates).
- `electron/services/identity/match.js`, `identity/service.js`: reuse the face-print rules for
  People (`normalizeEmbedding`, `cosine`, the dimension and thresholds).
- `tests/node/identity-bench.test.js` asserts that the bench repeats these rules; changing a
  constant breaks it.
- `src/renderer/features/people/PeopleSection.tsx` names the module in text only.

### `normalizeEmbedding(raw)`

- `raw` must have a numeric `length` of exactly 128 (an array or a typed array). Otherwise `null`.
- Each element is converted with numeric conversion (numeric strings are accepted). Any element
  that is not finite after conversion gives `null`.
- If the Euclidean length is not greater than `1e-6` (all zeros), return `null`.
- Otherwise return a plain array of the 128 values divided by the length.

### `cosine(a, b)`

Sum of the 128 pairwise products. Inputs are assumed already unit length.

### `matchProbes(rawProbes, templates, threshold)`

1. Normalise the probe list: it must be an array of 3 to 8 items, each a valid print (as
   `normalizeEmbedding`). If not: `{ ok:false, score:0, reason:'bad_input' }`.
2. If `templates` is not a non-empty array: `{ ok:false, score:0, reason:'not_enrolled' }`.
   Templates are assumed already unit length.
3. For each probe, its score is the highest cosine against any template. The attempt score is the
   median of the probe scores (for an even count, the mean of the two middle values).
4. If the smallest pairwise cosine between any two probes is below `0.45`:
   `{ ok:false, score, reason:'incoherent' }` (the prints of one attempt must be one face; this
   check wins even when the score would match).
5. Else if `score < threshold`: `{ ok:false, score, reason:'no_match' }`.
6. Else `{ ok:true, score, reason:'match' }`.

### `prepareTemplates(raw)`

- Normalise: an array of 3 to 12 valid prints, else `{ ok:false, reason:'bad_input' }`.
- The first print is the straight-on face. Every other print must have cosine `>= 0.3` with the
  first, else `{ ok:false, reason:'incoherent' }`.
- Success: `{ ok:true, templates }` where every value is rounded to 6 decimals
  (`round(v × 1e6) / 1e6`).

### PIN rules

`isValidPin(pin)` is true only for a string of exactly 6 ASCII digits that is not one digit
repeated (`000000`, `111111`, ...) and not one of `123456`, `654321`, `123123`, `112233`, `121212`.

`hashPin(pin, saltHex?)` (stored-data contract; existing `face_lock.json` files depend on it):

- Salt: the given hex string decoded, or 16 fresh random bytes.
- Hash: scrypt of `String(pin)` with that salt, key length 32 bytes, `N = 16384`, `r = 8`,
  `p = 1`.
- Returns `{ salt: <salt hex>, hash: <key hex> }` (32 and 64 hex characters for a fresh salt).

`verifyPin(pin, record)`:

- `false` unless `record.salt` and `record.hash` are strings and `pin` is a string of length 6.
- Hashes `pin` with `record.salt` and compares with `record.hash` in constant time (lengths must
  match). Any thrown error gives `false`.

### Attempts and lockout

- `attemptsLeft(state)` = `max(0, 5 − failCount)` (`failCount` read with numeric conversion,
  missing = 0; `state` may be null).
- `registerFailure(state, now)`: `failCount` + 1. While the new count is below 5,
  `lockoutUntil = 0`. From 5 on, `lockoutUntil = now + LOCKOUT_STEPS_MS[min(count − 5, 3)]`. So the
  5th failure waits 30 s, the 6th 1 min, the 7th 5 min, the 8th and every later one 15 min.
- `lockoutRemaining(state, now)`: `0` when `lockoutUntil <= now` (or missing). Otherwise
  `lockoutUntil − now`, capped at 15 min (so a clock set back cannot make the wait longer than the
  longest step).

### `sanitizeState(raw)`

Cleans what was read from `face_lock.json`. Anything incomplete or damaged gives `null`, which
means "Face Lock is not set up" (deliberate: a half-written file must never lock the owner out of
their own app; deleting the file also removes the lock).

- `null` unless `raw` is an object with `enabled === true` (strictly).
- `templates` must normalise as 3 to 12 valid prints (they are re-normalised), else `null`.
- `pin` must be an object with string `salt` and `hash`, else `null`.
- Result has exactly these keys: `version: 1`, `enabled: true`, `templates` (normalised),
  `pin: { salt, hash }`, `createdAt` and `updatedAt` (numeric conversion, else 0),
  `failCount` (non-negative integer, floored, else 0), `lockoutUntil` (non-negative number, else 0).

### `newTicket(now)`

`{ value: <24 random bytes as 48 hex characters>, expiresAt: now + 120000 }`.

### Security

- Threshold choices: the SFace equal-error point is about 0.363; Face Lock uses 0.5 because a false
  accept costs more than a false reject. A normal webcam has no depth sensor; this is a home and
  office lock, not a bank lock. Keep the numbers exactly as stated.
- The median rule means one good or bad frame cannot decide an attempt alone.

### Tests

- `tests/node/cleanroom-sa-facelock-core.test.js` (12 tests, all behaviour above).
- Indirect: `tests/node/identity-bench.test.js` (face lines and print shape),
  `tests/node/key-store-durable.test.js` (uses `EMBEDDING_DIM`).

---

## 2. facelock-manager (`electron/services/facelock-manager.js`)

### Purpose

The user's optional app lock (Settings > Profile). When it is off, it does nothing at all: no
camera, no model, no overlay. When it is on:

- the app starts locked (the locked flag lives here in the main process, so a reload, a relaunch
  or a new window cannot open it);
- it locks again when the system locks the screen or goes to sleep;
- it opens only on a successful face or PIN check made here.

Face templates and the PIN hash are stored in `face_lock.json` in the profile folder, encrypted by
the key store (Windows DPAPI, or a real Linux keyring). No picture is ever saved and nothing leaves
the computer. Limit, stated to users and support: the lock protects the app, not the files; anyone
with access to the account's files can delete `face_lock.json` and so remove the lock. That is also
the "forgot my PIN" route.

### Public API (module exports)

`module.exports = { FaceLockManager, FILE_NAME }` with `FILE_NAME = 'face_lock.json'`.

```
new FaceLockManager({ userDataDir, store?, now?, platform? })
```

| Option | Meaning |
|---|---|
| `userDataDir` | the profile folder; the file is `<userDataDir>/face_lock.json` |
| `store` | a key-store-like object (default: `electron/services/key-store.js`). Members used: `readObject(file)`, `writeObject(file, value)`, optional `writeObjectDurable(file, value)` (async), `encryptionAvailable()`, optional `storageBackend()` |
| `now` | returns epoch ms (default system clock) |
| `platform` | a Node platform string, for tests; mapped with the platform layer's `osName`. Without it, the OS is `current().os` |

Instance methods:

| Method | Returns |
|---|---|
| `setWindow(win)` / `getWindow()` | stores / returns the main window (or `null`) |
| `onChange(listener)` | subscribes; returns an unsubscribe function |
| `isSupported()` | boolean |
| `isEnabled()` | boolean: a valid saved state exists |
| `isLocked()` | boolean: enabled and locked |
| `status()` | the status object (below) |
| `verifyFace({ embeddings, purpose })` | reply object, synchronous |
| `verifyPin({ pin, purpose })` | reply object, synchronous |
| `enroll({ templates, pin, ticket })` | Promise of a reply |
| `changePin({ pin, ticket })` | Promise of a reply |
| `disable({ ticket })` | Promise of a reply |
| `lock(reason = 'manual')` | boolean: locked now |
| `attachPowerMonitor(powerMonitor)` | nothing |

Test-visible members: `state` (the current clean state or `null`; `state.pin` is read by
`tests/node/key-store-durable.test.js`).

### Callers

- `electron/main.js`:
  - creates one `new FaceLockManager({ userDataDir })`, registers it with
    `electron/main/ipc/index.js` (`setFaceLockManager`), and calls
    `attachPowerMonitor(powerMonitor)`;
  - passes the main window with `setWindow(win)` (through `attachWindowToServices`);
  - `isLocked()` in many places (window activity, local server, usage sharing, `isLocked` given to
    other services), `isSupported()` (identity protection), `isEnabled()` and
    `verifyPin({ pin, purpose:'manage' })` (identity install proof: it reads `ok`), `status()`
    (doctor and the support bundle);
  - `onChange(listener)`: on `type === 'locked'` it resets identity, stops teaching/recording,
    closes side windows, stops presence and gesture control, interrupts voice work, clears
    overlays and other features; on `locked` or `unlocked` it refreshes the engine's notes; on
    `unlocked` it notifies routines, context reminders, proactive and commitments.
- `electron/services/answer-cards.js` `watchLock({ faceLock })`: closes all cards on `locked`.
- `electron/services/area-select.js`: receives the manager.
- `electron/services/awareness-manager.js`: reads `getFaceLockManager()?.isLocked?.()` through
  `electron/main/ipc/index.js`.
- `electron/main/ipc/facelock-handlers.js` (IPC; it validates shapes first, see below). Every
  channel except `facelock:status` refuses any sender other than `getWindow().webContents` with
  `{ ok:false, reason:'forbidden' }`. Channels: `facelock:status` → `status()` (or
  `{ supported:false, enabled:false, locked:false }` without a manager), `facelock:verify-face`,
  `facelock:verify-pin`, `facelock:enroll`, `facelock:change-pin`, `facelock:disable`,
  `facelock:lock-now` → `{ ok: lock('manual'), status: status() }`. It replies
  `{ ok:false, reason:'bad_input', status }` to malformed input and `{ ok:false, reason:'error',
  status }` if the manager throws.
- `electron/platform/capabilities.js` `RULES.faceLock` is the one support rule (see
  `isSupported`), shared with what the app reports as its capabilities.
- Renderer: `src/renderer/types/ipc.ts` (`FaceLockStatusRaw`, `FaceLockReply`,
  `'facelock:event'`), `src/renderer/features/facelock/logic.ts` and its UI. It reads `reason`
  strings and the status fields listed below.

### Status object (`status()`)

Never contains templates or the PIN hash.

```
{ supported, enabled, locked, templateCount, enrolledAt,
  attemptsLeft, maxAttempts, lockoutMs, threshold, pinLength }
```

- `templateCount`: number of saved templates, else 0. `enrolledAt`: `createdAt`, else 0.
- `attemptsLeft`: `attemptsLeft(state)` (5 when not enabled). `maxAttempts`: 5.
- `lockoutMs`: remaining lockout (0 when not enabled). `threshold`: 0.5. `pinLength`: 6.

### `isSupported()`

True only where face numbers can be written encrypted. It builds the secrets status with the
platform probe `secretsStatus({ os, encryptionAvailable, storageBackend })`
(`electron/platform/probes/secrets.js`, calling the store's members) and asks
`RULES.faceLock({ desc: { os }, secrets })` (`electron/platform/capabilities.js`). Supported means
that rule's status is exactly `'Implemented but not manually verified'`. Any thrown error means
`false`. In practice: Windows when encryption is available; Linux only with a real keyring (a
backend of `basic_text`, `unknown` or empty does not count); macOS and others never.

### Start

- The saved state is read once in the constructor: only when `isSupported()`; it is
  `sanitizeState(store.readObject(file))`; any error means no state.
- `locked` starts `true` when a valid state exists.

### Replies

Every verify reply has `status: status()` added after the other fields, unless stated otherwise.

Gate before any verify (`verifyFace` and `verifyPin`):

- No state: `{ ok:false, reason:'not_enabled', status }`.
- Lockout running: `{ ok:false, reason:'lockout', status }`. This does not count as an attempt.

`verifyFace({ embeddings, purpose })`:

- Runs `matchProbes(embeddings, templates)`.
- `bad_input` returns `{ ok:false, reason:'bad_input', status }` and does NOT count as an attempt
  (a page error, not a person).
- Otherwise settles (below) with extra fields `score` (rounded to 3 decimals) and `reason`
  (`'match' | 'no_match' | 'incoherent'`).

`verifyPin({ pin, purpose })`:

- Checks `String(pin ?? '')` with `verifyPin`. Settles with `reason: 'match'` or `'wrong_pin'`.

Settling:

- Failure: register a failure (save the new `failCount` / `lockoutUntil` with the plain write; the
  in-memory state changes even if the write throws, so the count holds for this session). Reply
  `{ ok:false, ...extra, status }`.
- Success: if the counter or lockout was not clean, save clean attempts the same way.
  - `purpose === 'manage'`: make a new ticket (it replaces any earlier one) and reply
    `{ ok:true, ...extra, ticket: <value>, status }`. The lock state does not change.
  - any other purpose: unlock; if it was locked, emit `unlocked` with reason `'verified'`. Reply
    `{ ok:true, ...extra, status }`.

Tickets: one at a time, used once. Using a ticket always clears the held ticket, whether it
matched or not. A ticket is valid only when the given value is a string equal to the held value
and `expiresAt > now`.

`enroll({ templates, pin, ticket })` (async):

1. Not supported: `{ ok:false, reason:'unsupported' }`.
2. Already enabled and the ticket is not valid: `{ ok:false, reason:'verify_first' }` (first-time
   enrolment needs no ticket; otherwise anyone at the open app could add their own face).
3. `prepareTemplates` fails: `{ ok:false, reason:'bad_input' | 'incoherent' }`.
4. Weak PIN: `{ ok:false, reason:'weak_pin' }`.
5. New state `{ version:1, enabled:true, templates, pin: hashPin(pin), createdAt:now,
   updatedAt:now, failCount:0, lockoutUntil:0 }` is written durably (below). On failure:
   `{ ok:false, reason:'save_failed' }` and nothing in memory changes.
6. State becomes the sanitised new state; the app is left unlocked (the owner just set it up);
   emit `changed` with reason `'enrolled'`; reply `{ ok:true, status }`.

`changePin({ pin, ticket })` (async): not enabled → `not_enabled`; invalid ticket →
`verify_first`; weak PIN → `weak_pin`; else write the state with a new PIN hash and
`updatedAt = now` durably (`save_failed` on failure, state unchanged); emit `changed` with reason
`'pin'`; reply `{ ok:true, status }`.

`disable({ ticket })` (async):

- Not enabled: `{ ok:true, status }`.
- Invalid ticket: `{ ok:false, reason:'verify_first' }`.
- First wait for any pending background write of this file in the real key store
  (`require('./key-store').flush(file)`, errors ignored), so a just-cleared attempt counter cannot
  recreate the file after the delete.
- Delete the file if it exists. If deleting throws: `{ ok:false, reason:'save_failed' }`.
- State `null`, unlocked, emit `changed` with reason `'disabled'`, reply `{ ok:true, status }`.

Durable write: when the store has `writeObjectDurable`, await it; otherwise call `writeObject`.
`true` only when that resolves or returns without throwing. Errors are logged
(`[FaceLock] Could not save state:` and the error code or message).

`lock(reason = 'manual')`: not enabled → `false`. Already locked → `true` (no event). Otherwise
lock, drop the held ticket, emit `locked` with the reason, return `true`.

`attachPowerMonitor(pm)`: if `pm.on` exists, `lock-screen` → `lock('system-lock')`, `suspend` →
`lock('system-sleep')`. Anything else is ignored.

### Events

Each emit builds `{ type, reason, status: status() }` with `type` one of `'locked'`, `'unlocked'`,
`'changed'`. It calls every `onChange` listener (a throwing listener is logged with
`[FaceLock] listener failed:` and does not stop the others), then sends it to the window on IPC
channel `facelock:event` if the window exists and is not destroyed (errors ignored).

Reason strings: `locked`: `'manual'`, `'system-lock'`, `'system-sleep'` (or what a caller of
`lock` passed); `unlocked`: `'verified'`; `changed`: `'enrolled'`, `'pin'`, `'disabled'`.

### On-disk format (`<userDataDir>/face_lock.json`, written through the key store, so encrypted)

```
{ version: 1, enabled: true, templates: number[3..12][128], pin: { salt: hex, hash: hex },
  createdAt: ms, updatedAt: ms, failCount: int, lockoutUntil: ms }
```

Existing files must keep reading: same keys, same PIN hash rule (section 1).

### Security

- The unlock decision and the locked flag exist only in the main process.
- Templates and the PIN hash never leave this process (not in `status()`, not in events).
- A failed face or PIN attempt is counted and saved; a malformed print is not counted; a lockout
  refusal is not counted.
- Management actions (re-enrol, change PIN, disable) need a fresh single-use ticket from a check
  with `purpose:'manage'`, valid 2 minutes, dropped when the app locks.
- Never write templates unencrypted (`isSupported` gates both reading and enrolling).

### Tests

- `tests/node/cleanroom-sa-facelock-manager.test.js` (10 tests).
- `tests/node/key-store-durable.test.js` ("Face Lock enrol and PIN change report save_failed ...").
- `tests/node/linux-session-lock.test.js` ("Face Lock support: Windows with encryption, Linux only
  with a real keyring").
- Indirect: `tests/node/ipc-facelock.test.js` (the IPC handlers with a fake manager),
  `src/renderer/features/facelock/facelock.test.tsx`, `faceui.test.tsx`.

---

## 3. frame-guard (`electron/services/frame-guard.js`)

### Purpose

The Visual Hub shows a model-written HTML page in a sandboxed `srcdoc` iframe
(`sandbox="allow-scripts"`, see `src/renderer/features/visual/VisualFrame.tsx`). The sandbox and
the page's CSP block everything except one thing: the page sending its own frame to another URL.
This module decides, for Electron's `will-frame-navigate` event, whether to block that.

A hub page frame is recognised by its opaque origin (`'null'`), not by its URL (Electron gives a
`srcdoc` frame an empty URL).

Exception: the app's own iframes (for example the Jarvis Player's YouTube or TikTok frame) show
an opaque origin until their first navigation. Such a navigation is started by the app's top
window (the iframe's `src`). The hub's sandbox cannot touch the top window, so a navigation whose
initiator is the app's top frame is always the app's own.

### Public API

| Export | Meaning |
|---|---|
| `isHubPageFrame(frame)` | true when `frame.origin === 'null'` and, walking up through parents, every ancestor below the top is also `'null'` and the walk reaches the top frame (a frame with no parent). A top frame itself is never a hub frame. Missing frame or any thrown property access: `false` |
| `isAppTopFrame(frame)` | true when the frame exists, has no parent and its origin is not `'null'`. Errors: `false` |
| `shouldBlockFrameNavigation(event)` | true = block (see below) |

Frames are Electron `WebFrameMain`-like objects; only `origin` and `parent` are read.

### `shouldBlockFrameNavigation(event)`

In order:

1. No event, or `event.isMainFrame` truthy: `false`.
2. `String(event.url || '')` starts with `about:`: `false`.
3. `event.initiator` is the app's top frame: `false`.
4. Otherwise `true` when `event.frame` or `event.initiator` is a hub page frame, else `false`.

### Callers

- `electron/main.js` passes `shouldBlockFrameNavigation` to
  `electron/main/nav-guard.js` `installAppNavigationGuard`, which calls it on every
  `will-frame-navigate` of an app window (inside a try; an exception never breaks navigation) and,
  when it returns true, calls `event.preventDefault()` and logs
  `[Main][nav] blocked a Visual Hub page navigating to <url without query, 120 chars>`.

### Security

- Must never return true for the main frame, for `about:` URLs (`about:srcdoc`, `about:blank`), or
  for a navigation initiated by the app's real top frame.
- Must return true for a hub frame navigating itself, a frame inside the hub navigating, and any
  frame navigated by a hub frame.

### Tests

- `tests/node/cleanroom-sa-frame-guard.test.js` (5 tests).

---

## 4. login-result-page (`electron/services/login-result-page.js`)

### Purpose

Builds the HTML page that the user's browser shows on the localhost callback after a Google
sign-in (Jarvis Cloud account and mail/calendar). One message, styled like the app's onboarding
(dark blue, Barlow fonts), with no automatic action: the app does not jump to the front and the
tab does not close by itself.

### Public API

| Export | Meaning |
|---|---|
| `loginResultPage({ kind, message = '', email = '', nonce = '' })` | returns a complete HTML document string |
| `escapeHtml(s)` | `String(s)` with `& < > " '` replaced by `&amp; &lt; &gt; &quot; &#39;` |

### Callers

- `electron/main.js` (account sign-in): `services.account.signInWithGoogle({ ..., resultPage:
  (o) => loginResultPage(o) })`; `electron/services/cloud-account.js` calls it with
  `{ kind:'ok', email }` or `{ kind:'fail', message }`.
- `electron/main/ipc/mail-calendar-handlers.js` (default `resultPage`), used by
  `electron/services/mail-calendar/oauth.js` with `{ kind:'ok', email }` or
  `{ kind:'fail', message }`. If the function throws, that caller falls back to its own page.
- No caller passes `nonce` today, so the button is not shown in practice. Keep the nonce path.

### Content (exact strings)

| kind | `<title>` | `<h1>` | sub-line |
|---|---|---|---|
| `'ok'` | `Signed in · Jarvis` | `You're signed in` | a check badge and the escaped email, or `Your account is connected.` when no email |
| `'fail'` | `Sign-in failed · Jarvis` | `Sign-in didn't work` | a warning badge and the escaped message, or `Something went wrong.` |
| anything else (`'done'` = page reopened after the sign-in finished) | `Jarvis` | `This page is finished` | `Go back to the Jarvis app to continue.` |

Note line, element `<p class="note" id="note">`:

- Without a nonce: `Go back to the Jarvis app. ` followed by the kind's note.
- With a nonce: just the kind's note, after the button.
- The kind's note is `You can close this tab after that.` for `ok` and `fail`, and
  `You can close this tab.` otherwise.

With a nonce:

- A button `<button type="button" id="back" class="btn">` with the text `Back to Jarvis app` and an
  arrow icon.
- An inline script: on click it disables the button and sends
  `fetch('/return?n=' + <JSON string of encodeURIComponent(nonce)>, { method: 'POST' })` (relative
  to the callback server). On a 2xx it sets the note to `Jarvis is open. You can close this tab
  now.` and adds class `is-done`; on failure it sets `Please open the Jarvis app from your taskbar
  or Dock.`; it re-enables the button 1.5 s later either way.
- Without a nonce there is no script at all.

Document: starts with `<!doctype html>`, `lang="en"`, UTF-8, a responsive viewport. Every
user-provided value (email, message) is HTML-escaped.

### Assets

- Fonts and logo are embedded as `data:` URLs so the page needs no network: `OB Condensed`
  (weights 500, 600) from `onboarding/fonts/barlow-condensed-latin-500-normal.woff2` and
  `-600-normal.woff2`, `OB Sans` (400, 500) from `onboarding/fonts/barlow-latin-400-normal.woff2`
  and `-500-normal.woff2`, and the logo `logo_withoutbackground.png` (used as favicon and as the
  image above the heading, `alt="Jarvis"`).
- Each file is looked up first under `<repo>/public/` (development) then `<repo>/dist/` (packaged
  build), relative to the module's folder (`../../public`, `../../dist`). A missing file is
  simply left out (no `@font-face`, no logo). Assets are read once and kept for the process.
- Look: very dark background (`#02060a`) with a faint cyan glow, cyan accent (rgb 95 225 255),
  green tone for success and red tone (rgb 255 107 116) for failure, a filled cyan uppercase
  button; respects `prefers-reduced-motion`. Exact CSS is free.

### Security

- No external URL in the page (`src`/`href`/`url()` never point to `http(s):`).
- All interpolated user text is escaped. The nonce enters the script only as a JSON string of its
  URL-encoded form.

### Tests

- `tests/node/cleanroom-sa-login-result-page.test.js` (6 tests).

---

## 5. machine-id (`electron/services/machine-id.js`)

### Purpose

One stable answer to "which computer is this", the same on every launch. The value is the device
slot name on the server (`machine_registrations.device_uuid`), the Jarvis Cloud device key is bound
to it, and usage events use it as the device id. If it changes on one PC, the server sees a new
machine, and a Basic (one device) customer is stopped by "This device needs a free slot".
Therefore: **ids already issued to existing installs must not change.** The derivation below is a
contract and must be reproduced exactly.

### Public API

| Export | Meaning |
|---|---|
| `getMachineId({ userDataDir, si })` | Promise of a 32-character lowercase hex id. Never rejects in normal use |
| `pickDisk(disks)` | the disk record used for the id, or `null` |
| `hardwareId({ cpu, disks })` | `{ id, reliable }` |
| `FILE` | `'machine-id.json'` |

`si` is a `systeminformation`-like object with async `cpu()` (fields `brand`, `manufacturer`) and
`diskLayout()` (records with `device`, `serialNum`, `interfaceType`).

### Derivation (contract)

Let `H(text)` = the first 32 hex characters of the SHA-256 of the UTF-8 text, lowercase.

`pickDisk(disks)`:

1. Drop falsy entries. Empty or not an array: `null`.
2. Order a copy by drive number: the last run of digits at the end of `device` (after optional
   trailing whitespace), e.g. `\\.\PHYSICALDRIVE0` → 0, `disk2` → 2, `/dev/nvme0n1` → 1. A device
   with no trailing number sorts after all numbered ones. The sort is stable (equal numbers keep
   list order).
3. Removable means `interfaceType` upper-cased contains `USB`, or equals `1394`, `SD` or `MMC`.
   A usable serial is a `serialNum` whose trimmed length is at least 4.
4. First choice: the first ordered disk that is not removable and has a usable serial.
5. Else: the first ordered disk with a usable serial.
6. Else: the first disk in the original list order.

`hardwareId({ cpu, disks })`:

- `serial` = the picked disk's `serialNum` as given (untrimmed) if truthy, else the text `nodisk`.
- `id = H(cpu.brand + '-' + cpu.manufacturer + '-' + serial)`.
- `reliable = true` only when a disk was picked and its `serialNum` is truthy.

Fallback id (hardware cannot be read): `H(os.hostname() + model)` where `model` is the `model` of
the first entry of `os.cpus()` (if there is no first entry, the literal JavaScript string
conversion of `undefined` is appended, i.e. the text `undefined`).

### `getMachineId({ userDataDir, si })`

1. If `userDataDir` is given, read `<userDataDir>/machine-id.json`. If it parses and its `id` is a
   string of exactly 32 characters `[0-9a-f]`, return it without touching the hardware.
2. Otherwise call `si.cpu()` and `si.diskLayout()` (together). If anything throws or rejects
   (including `si` not having those functions), return the fallback id. It is NOT cached.
3. Compute `hardwareId`. If it is reliable and `userDataDir` is given, write
   `machine-id.json` (create the folder if needed) as `{ "id": <id>, "createdAt": <ISO time> }`.
   A write error is ignored. Unreliable ids (`nodisk`) are never cached.
4. Return the id.

### Callers and what existing installs actually have

- `electron/main.js` (once at start, not awaited): `getMachineId({ userDataDir: USER_DATA,
  si: () => require('systeminformation') })`. The id is kept as `machineId` and used as
  `device.id` for the Jarvis Cloud gateway and account (`deviceLabel`), and as `deviceId` for
  usage events (`createEvents`).
- **Important:** that call passes `si` as a function returning the module, not the module. So
  `si.cpu` is not a function, step 2 fails, and every launch since 1.0.0 returns the hostname
  fallback `H(os.hostname() + os.cpus()[0].model)`, uncached (unless a valid `machine-id.json`
  already exists in the profile). That fallback is therefore the id existing installs have on the
  server. A rewrite must keep `getMachineId` behaving exactly as stated for this input (a function
  as `si` gives the fallback, nothing written). Do not "fix" the caller or make the module accept
  a function: doing so would issue a new id to every existing install. Any change to this is an
  owner decision with a server-side migration, outside this clean-room work.
- `tests/node/cleanroom-sa-machine-id.test.js` pins both the hardware derivation and this caller
  behaviour.

### Security / privacy

- Only the 32-hex hash leaves the module; raw serials, hostnames and CPU names are never returned
  or stored.
- Stability is the rule: cache only ids that came from a real disk serial.

### Tests

- `tests/node/cleanroom-sa-machine-id.test.js` (10 tests).

---

## 6. visual-page-capture (`electron/services/visual-page-capture.js`)

### Purpose

Saves a Visual Hub page as one PNG from top to bottom. The visible-area capture of the hub cuts
long pages off, and a sandboxed iframe in its own process only paints what is inside the screen,
so "capture beyond viewport" gives black. Instead: load the page again in a hidden offscreen
window, measure its full height, make that window's emulated screen that tall through the
DevTools protocol, then take the picture.

The page is model-written and runs again here, so the same three protections as the hub apply:
the page runs inside a `sandbox="allow-scripts"` iframe of an empty shell (never directly in the
window), it keeps its own CSP (from `src/lib/visual/frame.ts`), and the window uses its own session
on which every network request is refused. Only one number (the height) is read from the page,
and it is clamped.

### Public API

| Export | Meaning |
|---|---|
| `captureVisualPage({ html, width, height })` | Promise of `{ png: Buffer, width, height, scale }`; rejects with an `Error` whose message is a code |
| `freezeViewportUnits(html, viewHeight)` | returns the HTML with viewport-height units turned into pixels |

Electron members used: `BrowserWindow`, `session.fromPartition`.

### Callers

- `electron/main/ipc/system-handlers.js`, IPC `visual-hub-capture-page` with
  `{ html, width?, height?, title? }` (validated first by `channel-checks.js capturePageArgs`:
  html 1..1 500 000 characters, width and height 0..100 000, numeric strings allowed). It writes
  `shot.png` to `<Downloads>/jarvis_visual_<slug>_<epoch ms>.png` (slug from the title, or no slug
  part) and replies `{ success:true, path, width, height }`, or `{ success:false, error: message }`
  on any rejection.
- Renderer: `src/renderer/features/visual/tools.ts` (`VisualCaptureAnswer`).

### `freezeViewportUnits(html, viewHeight)`

The iframe is stretched to the page height, which would make `100vh` heroes as tall as the whole
page. So every number followed by `vh`, `dvh`, `svh` or `lvh` (case-insensitive, whole unit: the
unit must end at a word boundary) is replaced by `(n × viewHeight / 100)` written with exactly 2
decimals and `px`. Numbers may be like `100`, `12.5` or `.5`. This applies only inside
`<style ...>...</style>` blocks and inside `style="..."` / `style='...'` attributes (preceded by
whitespace). Text and other attributes are untouched. Example: at 800, `height:100vh` →
`height:800.00px`, `top:.5svh` → `top:4.00px`; `10vw` and `3vhx` stay.

### `captureVisualPage({ html, width, height })`: behaviour

1. `html` must be a string that is not blank, else reject `empty_page` (before any window).
2. Create a hidden window: `show:false`, 800×600, frameless, no taskbar button, not focusable,
   `webPreferences: { offscreen:true, session:<capture session>, sandbox:true,
   contextIsolation:true, nodeIntegration:false, backgroundThrottling:false,
   disableDialogs:true }`.
3. Capture session: `session.fromPartition('visual-hub-capture')`. The first time in the process,
   install on it a request filter that cancels every request whose URL does not start with
   `data:`, `blob:`, `about:` or `devtools:` (case-insensitive), and a permission handler that
   denies every permission.
4. Sizes: view width = `round(Number(width) || 1280)` clamped to 480..2400; view height =
   `round(Number(height) || 800)` clamped to 320..2000.
5. Shell document (exact form; `PAGE` is `freezeViewportUnits(html, viewHeight)` with `&` →
   `&amp;` and `"` → `&quot;`):
   `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000}iframe{display:block;width:100%;border:0}</style></head><body><iframe sandbox="allow-scripts" style="height:<viewHeight>px" srcdoc="PAGE"></iframe></body></html>`.
   If the shell is longer than 1 200 000 characters, reject `page_too_large` (a `data:` URL limit
   is about 2 MB).
6. On the window's contents: mute audio; deny every `window.open`; prevent every `will-navigate`;
   on `will-frame-navigate`, prevent it when it is not the main frame and the URL does not start
   with `about:` (so a page trying `location = ...` does not leave an error page in the picture).
7. Load `about:blank` first, then attach the debugger with protocol version `'1.3'` (sending
   `Emulation.*` before any page has loaded crashed Electron 34).
8. `Emulation.setDeviceMetricsOverride` with `{ width: viewWidth, height: viewHeight,
   deviceScaleFactor: 1, mobile: false }`.
9. Load `data:text/html;charset=utf-8;base64,<base64 of the shell>`.
10. The page frame is the first child frame of the main frame; none: reject
    `page_frame_missing`. Wait 1300 ms (entrance animations and scripts settle).
11. Measure in the page frame: `ceil(max(documentElement.scrollHeight, body ? body.scrollHeight :
    0))`; a non-number or 0 counts as the view height; clamp to view height..16000.
12. Set the iframe's style height to that many px (in the shell), wait 450 ms, measure again. If the
    new value is more than 2 px taller, use it, set the iframe again and wait 200 ms (once only).
13. Sharp (2x) only when `viewWidth × 2 <= 16000`, `fullHeight × 2 <= 16000` and
    `viewWidth × fullHeight × 4 <= 48 000 000`; else scale 1.
14. `Emulation.setDeviceMetricsOverride` with `{ width: viewWidth, height: fullHeight,
    deviceScaleFactor: 2 or 1, mobile: false }`; wait 500 ms.
15. `Page.captureScreenshot` with `{ format:'png', clip: { x:0, y:0, width: viewWidth,
    height: fullHeight, scale: 1 } }`. No `data` in the answer: reject `empty_capture`.
16. Resolve `{ png: <decoded data>, width: viewWidth, height: fullHeight, scale: 2 | 1 }`.

The whole capture (steps 5 to 16) races a 25 s timer; if the timer wins, reject
`capture_timeout`. Always, at the end: clear the timer, detach the debugger if attached, and
destroy the window if not destroyed (all errors ignored).

Error codes (exact `Error.message` values): `empty_page`, `page_too_large`, `page_frame_missing`,
`empty_capture`, `capture_timeout`; other Electron errors pass through.

### Tests

- `tests/node/cleanroom-sa-visual-page-capture.test.js` (6 tests, fake Electron; two of them wait
  the real settle delays, about 2.3 s each).

---

## 7. voice-reminders (`electron/services/voice-reminders.js`)

### Purpose

Lists the reminders and scheduled tasks that the voice engine's brain has set, for Settings and
other readers. Read only. The engine's brain is a Claude Code harness; its own tools (CronCreate /
CronList / CronDelete, see `jarvis-voice/jarvis_voice/schedules.py`) store them in
`<home>/.claude/scheduled_tasks.json` (the brain's working folder is the user's home) and run them.
The file's shape belongs to the harness; this module never writes it.

### Public API

| Export | Meaning |
|---|---|
| `remindersFile(home = os.homedir())` | `path.join(home, '.claude', 'scheduled_tasks.json')` |
| `parseReminders(raw)` | array of items from the file's text |
| `readReminders(home?)` | Promise of `{ ok: true, items }`; never rejects |

### `parseReminders(raw)`

- Text that is not JSON, or JSON without an array `tasks` on an object: `[]`.
- For each task in order (stop after 100 items):
  - skip if not an object, or if `id`, `cron` or `prompt` is not a string;
  - skip if `id` is empty or longer than 64, `cron` is blank, or `cron` is longer than 80;
  - item: `{ id, cron: <trimmed, inner whitespace runs → one space>, prompt: <clipped>,
    recurring: task.recurring === true, createdAt: <finite number > 0, else 0> }`.
- Clipping (prompt, limit 600): fold every whitespace run to one space and trim. If it fits, keep
  it; else take the first 599 characters, trim the end, and add `…` (so at most 600).

### `readReminders(home)`

- The file is `remindersFile(home)`. If it is missing, not a regular file, larger than 1 MiB
  (1 048 576 bytes; the harness itself reads no larger file), or anything fails:
  `{ ok:true, items: [] }`.
- Else `{ ok:true, items: parseReminders(<utf-8 text>) }`.

### Callers

- `electron/main/ipc/voice-beta-handlers.js`: IPC `voice-beta:reminders` → `readReminders()`.
  Renderer type `Reminder` in `src/renderer/types/ipc.ts` (`id, cron, prompt, recurring,
  createdAt`).
- `electron/main.js`: `readReminders()` passed to `brief-context.js`, `os-reminders.js` and
  `reminder-watch.js` (they read `items[*]` fields); `remindersFile()` as the watched file of the
  reminder watch; doctor's `reminders` check counts `parseReminders(JSON.stringify(data))`.
- `electron/services/self/goals.js` mentions it.

### Tests

- `tests/node/voice-reminders.test.js` (6 tests, covers all behaviour above). No clean-room test
  added: coverage is complete.
- Indirect: `tests/node/reminder-watch.test.js`, `tests/node/os-reminders.test.js`,
  `tests/node/reminder-kept.test.js`.

---

## 8. awareness-timeline (`electron/services/awareness-timeline.js`)

### Purpose

The data half of Awareness (no Electron): a diary of what happened at the computer over the last
18 hours, folded into a few readable lines for the model ("09:02–10:40 (1h 38m) Code — main.js"),
and a day ledger that remembers the last 8 days in four facts each (first and last time seen,
active time, apps by time; no titles). A "day" runs from 05:00 to 05:00 local time, so working
until 03:00 still counts as the night before.

All clock times are local time, formatted `HH:MM` with two digits each.

### Public API

| Export | Meaning |
|---|---|
| `Timeline` | class (diary) |
| `DayLedger` | class (days) |
| `dayKey(t)` | `'YYYY-MM-DD'` of the local date of `t − 5 h` |
| `sanitizeFocus(rawApp, rawTitle)` | `{ app, title, private }` |
| `humanMinutes(ms)` | `'<1m'`, `'7m'`, `'1h'`, `'1h 35m'` |
| `PRIVATE_TITLE` | regular expression |
| `PRIVATE_APPS` | `Set` of lowercase app names |
| `MIN_SEGMENT_MS` | `45000` |
| `TITLE_SETTLE_MS` | `15000` |
| `KEEP_MS` | `64 800 000` (18 h) |
| `DAY_CUT_HOURS` | `5` |

### Callers

- `awareness-manager.js` (section 10): `Timeline`, `DayLedger`, `sanitizeFocus`, `KEEP_MS`.
- `electron/services/screen-shots.js`: `PRIVATE_TITLE`, `PRIVATE_APPS` (the same privacy rule for
  screenshot tools).

### Privacy rule

- `PRIVATE_TITLE` matches, case-insensitively and as whole words, `inprivate`, `incognito`,
  `private browsing` or `private window`.
- `PRIVATE_APPS`: `keepass`, `keepassxc`, `1password`, `bitwarden`, `lastpass`, `dashlane`,
  `nordpass`, `enpass`.

`sanitizeFocus(rawApp, rawTitle)`:

- `app` = text of `rawApp` (empty when missing) with a trailing `.exe` removed
  (case-insensitive), trimmed, cut to 60 characters. Empty becomes `'unknown'`.
- `title` = text of `rawTitle` with whitespace runs folded to one space, trimmed.
- Private when the title matches `PRIVATE_TITLE` or the lowercased app is in `PRIVATE_APPS`:
  return `{ app, title: '(private)', private: true }`.
- Else, a title longer than 110 is cut to 110, end-trimmed, plus `…`. Return
  `{ app, title, private: false }`.

`humanMinutes(ms)`: `m = round(ms / 60000)`. `m < 1` → `'<1m'`; `m < 60` → `'<m>m'`; else
`'<h>h'` or `'<h>h <r>m'`.

### Diary entries

Each entry is `{ t, kind, ... }`: `app` `{ app, title, private }`; `away`; `back` `{ mins }`;
`lock`; `unlock`; `sleep`; `wake` `{ mins }`; `start`. The array is the saved form.

### `Timeline`

- `entries` start empty. `toJSON()` returns the entry array.
- `load(list, now = Date.now())`: keep entries that are objects with a finite `t`, a string `kind`,
  `now − t < 18 h` and `t <= now`; sort by `t`; keep the last 600.
- `add(entry)`: ignore unless `entry.t` is finite; insert after every entry with `t <= entry.t`
  (time order, stable); if more than 600, drop the oldest.
- `noteFocus(focus, t = Date.now())` returns whether the diary changed:
  - if the last entry is an `app` entry of the same app: same title → `false`; different title
    and `t − last.t < 15 s` → replace the last entry's `title` and `private`, return `true`;
  - otherwise add `{ t, kind:'app', app, title, private }` and return `true`.
- `prune(now = Date.now())`: drop entries with `now − t >= 18 h`; return whether any were dropped.
- `digest(now = Date.now(), { maxLines = 14, sinceMs = 12 h } = {})` returns lines:
  - Consider entries with `t >= now − sinceMs`, in order.
  - Consecutive `app` entries of the same app form one segment from its first entry's time. For
    each entry with a non-empty title, add to that title's time the gap until the next considered
    entry (or until `now` for the last).
  - A segment ends at the time of the next entry of another app or of any non-app entry. A closed
    segment shorter than 45 s is dropped. The segment still open at the end is always kept and
    ends at `now` (marked current).
  - Segment line: `<HH:MM>–<HH:MM> (<humanMinutes(end − start)>) <app>` (the end is `now` for the
    current one), then, when it has titles, ` — ` and the two titles with the most time, each in
    double quotes, joined by `; `. The dash between times is an en dash (U+2013); the separator
    before titles is an em dash (U+2014).
  - Other entries, one line each: `away` → `<HH:MM> stepped away from the computer`; `back` →
    `<HH:MM> came back` plus ` after <humanMinutes(mins min)>` when `mins` is truthy; `lock` →
    `<HH:MM> locked the computer`; `unlock` → `<HH:MM> unlocked the computer`; `sleep` →
    `<HH:MM> computer went to sleep`; `wake` → `<HH:MM> computer woke up` plus the same `after`
    part; `start` → `<HH:MM> Jarvis was opened`; unknown kinds give no line.
  - If there are more than `maxLines` lines, drop the oldest `n = count − (maxLines − 1)` and put
    first `(earlier today: <n> more entries, not shown)`.

### `DayLedger`

Saved form: `{ "<YYYY-MM-DD>": { first, last, activeMs, apps: { <name>: ms } } }`.

- `toJSON()` returns that object.
- `load(raw, now = Date.now())`: start empty; for each key matching `^\d{4}-\d{2}-\d{2}$` whose
  value is an object with finite `first`, `last`, `activeMs` and `first <= now`: keep
  `{ first, last: min(last, now), activeMs: max(0, activeMs), apps }` where `apps` keeps only
  finite positive values, names cut to 60 characters. Then prune.
- `note(t, app, deltaMs)`: ignore unless `t` is finite and `deltaMs > 0`. The day is `dayKey(t)`.
  A new day starts as `{ first: t − deltaMs, last: t, activeMs: 0, apps: {} }` (and prunes).
  Then `last = max(last, t)`, `activeMs += deltaMs`, and when `app` is non-empty its time grows by
  `deltaMs`; if a day then has more than 16 apps, remove the one with the least time.
- `prune()`: keep only the 8 latest day keys (by key order).
- `today(now)`: the day of `now`, or `null`; else `{ activeMinutes: round(activeMs / 60000),
  firstSeenAt: first }`.
- `topApps(now, max = 3)`: today's apps except an empty name and `'Jarvis'`, with at least 5 min,
  most time first, at most `max`, as `{ name, minutes: round(ms / 60000) }`. `[]` without a day.
- `lines(now, { max = 3 } = {})`: earlier days only (key below today's), with at least 5 active
  minutes, newest first, at most `max`. Each line:
  `<label>: at the computer <HH:MM first>–<HH:MM last>, about <humanMinutes(activeMs)> of it
  active` plus ` — mostly <top 3 apps by time joined by ', '>` when there are apps, then `.`.
  The label is `Yesterday (<Wkd>)` for `dayKey(now − 24 h)`, else `<Wkd> <day> <Mon>` (day without
  leading zero), where `<Wkd>` is `Sun..Sat` and `<Mon>` is `Jan..Dec` of that calendar date.

### Tests

- `tests/node/cleanroom-sa-awareness-timeline.test.js` (13 tests).
- Indirect: `tests/node/screens-shots.test.js` ("privacy: private browsing and password managers
  by title").

---

## 9. awareness-focus-watch (`electron/services/awareness-focus-watch.js`)

### Purpose

The Windows focus watcher used by Awareness: one long-running PowerShell process that compiles a
small C# loop once (running the loop in PowerShell cmdlets cost about 5.5% of a CPU core). It
reports, only when something changes, the foreground window, which apps use the microphone right
now (call detection) and whether some app keeps the display awake (video, call, presentation).

### Public API

`module.exports = { FOCUS_WATCH_PS1 }`: a string, the full PowerShell script.

### Script contract

- Starts with `param([int]$ParentPid = 0, [int]$IntervalMs = 2000)`.
- Contains no backslash, no backtick and no `${` (it is a JavaScript template string; build quote
  and backslash characters in C# from character codes, and registry paths by joining parts).
- Writes UTF-8 without BOM, one JSON object per line, flushed, only when the combination of
  foreground process id, process name, window title, microphone list and display flag changed
  since the last line:

```
{"app":"<process name>","title":"<window title>","pid":<number>,"mic":"<a|b|c>","display":true|false}
```

  Strings escape `"` and `\` with a backslash and replace control characters (< 32) with a space.
  `app` is the process name without extension (empty when unknown). Titles are read up to 512
  characters.
- Every `IntervalMs`: read the foreground window, its title and process. The microphone list and
  display flag are refreshed every 3rd loop.
- Microphone users: under `HKCU\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\
  ConsentStore\microphone`, each sub-key (and each sub-key of its `NonPackaged` key) whose
  `LastUsedTimeStop` value is `0` is in use. Packaged apps are named by their key name;
  non-packaged ones by the part after the last `#` of the key name (the executable). Joined with
  `|`. Unreadable entries are skipped; an unreadable store gives an empty list.
- Display kept awake: the system execution state (power information level 16) has the
  display-required bit (2). Any failure: `false`.
- Parent watch: when `ParentPid > 0`, every 4th loop, exit if that process is gone (so a crashed
  Electron leaves no orphan).

### Callers

- `awareness-manager.js` writes the string to `<userData>/awareness/focus-watch.ps1` and runs it
  (section 10).
- Mentioned (text only) by `electron/platform/busy-signals.js`, `electron/platform/adapters/linux/
  busy-signals.js`, `electron/platform/capabilities.js` (call signals on Windows come from this
  watcher) and `electron/services/desktop-presence-native.js`.

### Tests

- `tests/node/cleanroom-sa-awareness-focus-watch.test.js` (3 tests, static checks on the string).
  The script's runtime behaviour is only exercised on Windows in the running app.

---

## 10. awareness-manager (`electron/services/awareness-manager.js`)

### Purpose

The "eyes" of Proactive Presence. It gathers signals on this machine only (no model, no network)
and keeps the diary (section 8). The "brain" is in the renderer
(`src/renderer/features/awareness/brain.ts`): it takes the diary and asks the user's model
whether to speak; the voice is the Jarvis Voice session. Signals:

- idle, lock, sleep, battery: Electron `powerMonitor`;
- foreground window, microphone users, display kept awake: Windows focus watcher (section 9);
  macOS active-window read every 8 s; Linux a helper process plus the platform's busy signals;
- a screen picture only when the brain asks, never on its own.

If the watcher cannot run, Awareness carries on without window names (time, idle and lock still
work). Default off: when switched off nothing runs (no watcher, no poll, no diary), and an old
diary is removed.

"Watching": the system counts the user idle when there is no input, even while they watch a film.
When an app keeps the display awake, idle is treated as watching (not away) for up to 3 hours.

### Public API

`module.exports = { AwarenessManager }`.

```
new AwarenessManager({ userDataDir?, held?: () => string } = {})
```

- Folder: `<userDataDir or app.getPath('userData')>/awareness`; diary file `diary.json` in it.
- `held()`: a non-empty string means Awareness may not start in this process (smoke runs); the
  string is the reason.

| Method | Returns |
|---|---|
| `setWindow(win)` | stores the window that receives events |
| `configure({ enabled })` | status object, see below |
| `status()` | `{ ok:true, running, focusWatcher }` (`focusWatcher` true while a watcher process or the macOS timer exists) |
| `start()` / `stop()` | nothing; idempotent |
| `killWatcherSync()` | stops the watcher process now (synchronous, for every quit path) |
| `currentFocus()` | `{ app, title, private, own, since }` or `null` (cheap, no digest) |
| `micInCall()` | the call app using the microphone (e.g. `'Teams'`), or `null`; always `null` while not running |
| `snapshot()` | snapshot object, see below |
| `captureScreen()` | Promise of a picture reply, see below |
| `writeLog({ type, message, details })` | `{ ok:true }` or `{ ok:false, error }` |

Test-visible members: `running` (boolean, may be set by tests), `start`, `stop` and
`_dropStaleDiary` (replaced by `tests/node/smoke-awareness.test.js` to observe `configure`: it
must call exactly `start()` when switched on, and exactly `stop()` then `_dropStaleDiary()` when
switched off), `_focus` (set to `{ private:true }` or `null` by
`tests/node/screens-linux-portal.test.js`; `captureScreen` must read the current focus from it).

### Callers

- `electron/main.js`: `new AwarenessManager({ userDataDir, held })` where `held` returns
  `'smoke run; AXE_SMOKE_AWARENESS=1 starts it'` during smoke runs; registered with
  `electron/main/ipc/index.js` (`setAwarenessManager`); `setWindow(win)`; `status()` (doctor);
  `stop()` on quit; `currentFocus()` (desktop features, ask-about-screen).
- `electron/main/ipc/awareness-handlers.js`: `awareness:configure` → `configure({ enabled:
  args.enabled === true })`; `awareness:snapshot` → `snapshot()`; `awareness:screenshot` →
  `captureScreen()`; `awareness:log` → `writeLog(cleaned)` (it already limits type to
  `^[a-z0-9_.:-]{1,32}$` else `'info'`, message 300 characters, details 4000 characters as one
  line). Without a manager: `{ ok:false, error:'Awareness manager not initialised' }`.
- `electron/services/context-reminders.js` (`getAwareness()`): `currentFocus()` and `micInCall()`.
- `electron/services/area-select.js`, `electron/services/desktop-manager.js`: `currentFocus()`.
- Renderer: `src/renderer/services/awareness.ts` reads the snapshot fields, the picture reply
  (`dataUrl`, `bytes`, `error`) and `awareness:event` payloads; the brain
  (`features/awareness/brain.ts`) reacts to event types.

### `configure({ enabled })`

- If `enabled` and `held()` returns a non-empty string: do not start. Log once per instance
  `[Awareness] Held (<reason>): not started in this run.` Return `{ ...status(), held: <reason> }`.
- `enabled`: `start()`. Not enabled: `stop()`, then drop a stale diary: if `diary.json` exists and
  its modification time is 18 h or more ago, delete it (asynchronously; errors ignored). Return
  `status()`.

### `start()` (no effect when running)

1. Create the folder. Read `diary.json` (`{ entries, days }`) into the timeline and ledger
   (`load(…, now)`); a missing or broken file starts empty.
2. Once per process, add `{ t: <construction time>, kind:'start' }`.
3. Reset: active-since = now, not away, last poll = now, idle counters 0. Mark dirty.
4. Listen on `powerMonitor` for `lock-screen`, `unlock-screen`, `suspend`, `resume`.
5. Poll every 5 s, tick every 10 s, start the focus watcher (below). Log `[Awareness] Started.`

### `stop()` (no effect when not running)

Remove the power listeners; clear every timer; stop the watcher (`killWatcherSync`); clear focus,
call app and display flag; save the diary now; log `[Awareness] Stopped.`

### Saving

- Any change marks the diary dirty; a save happens 30 s later (one pending save at a time; none is
  scheduled while not running). `stop()` and `suspend` save at once.
- Saved atomically: write `<diary>.<pid>.tmp`, then rename over `diary.json`. Content:
  `{ "savedAt": <ms>, "entries": <timeline array>, "days": <ledger object> }`. A failure logs
  `[Awareness] Diary was not saved:` and the message.
- The ledger changes on every poll but only marks dirty at most every 2 minutes.

### Poll (every 5 s while running)

- `idle = powerMonitor.getSystemIdleTime()` (seconds); if it throws, skip this poll.
- `delta` = time since the last poll, clamped to 0..15 s (so sleep or a stuck clock cannot add
  hours).
- While `idle >= 180`: count idle polls, and among them the polls with the display kept awake.
  When `idle < 180` and not away: reset both counts.
- `watching` (for this poll) = display kept awake and `idle < 3 h`.
- Not away, `idle >= 180` and not watching → away. The away time is now if the display was kept
  awake in at least 60% of the idle polls (the video just stopped), else `now − idle s`. Add
  `{ t: awayTime, kind:'away' }`.
- Away, `idle < 10` and not locked → come back (`back`).
- Not locked, not away and (`idle < 180` or watching) → ledger `note(now, app, delta)` where app is
  `'Jarvis'` when the app's own window is focused, the focused app name otherwise, or `''`.
- Prune the timeline.

Coming back (type `back` or `unlock`): minutes away = round((now − away time) / 60 000);
`watched` = the 60% rule above; clear away state and counts; add `{ t:now, kind:'back', mins }`;
if away 5 min or more, active-since = now; emit `{ type, awayMinutes, watched }`.

### Power events

- `lock-screen`: locked; add `lock`.
- `unlock-screen`: not locked; add `unlock`; if away, come back with type `'unlock'`, else emit
  `{ type:'unlock', awayMinutes: 0 }`.
- `suspend`: remember the time; add `sleep`; save now.
- `resume`: minutes asleep = round(slept / 60 000); add `{ kind:'wake', mins }`; if asleep 5 min or
  more, active-since = now; clear away state and counts; last poll = now; emit
  `{ type:'wake', awayMinutes: mins }`.

### Tick (every 10 s while running)

Emit `{ type:'tick', idleSeconds, away, locked, watching, micInCallBy, screenAwake,
stretchMinutes }` where `watching` = display kept awake and 120 s <= idle < 3 h, and
`stretchMinutes` = round((now − active-since) / 60 000), at least 0. (The renderer's timers are
slowed when its window is hidden; IPC is not, so the brain's heartbeat comes from here.)

### Events (`awareness:event`)

Sent with `win.webContents.send('awareness:event', { ...payload, at: Date.now() })` when the window
and its contents exist and are not destroyed (errors ignored). Types: `tick`, `back`, `unlock`,
`wake`, `focus`. A `focus` payload is exactly `{ type:'focus', own, appChanged, at }` (never the
title; the brain reads titles from the snapshot).

### Focus watcher

Started by `start()`. First the busy signals, then by OS:

- Busy signals (`electron/platform/busy-signals.js` `createBusySignals()`): if it is not
  `supported`, log once (except on Windows) `[Awareness] call signals` and the reason, and do not
  start. Otherwise read it now and every 4 s (one read at a time, ignored once stopped): set the
  microphone list from `r.mic.join('|')` and the display flag from `r.display`.
- **Windows**: write `FOCUS_WATCH_PS1` to `<folder>/focus-watch.ps1` (failure: log, no watcher)
  and spawn `powershell.exe` with exactly
  `['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', <script>,
  '-ParentPid', String(process.pid), '-IntervalMs', '2000']` and
  `{ windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }`. Read stdout as UTF-8 lines (CR LF
  or LF; partial lines are kept for the next chunk); strip a leading BOM; skip blank lines and
  lines that are not JSON; pass each object to the focus handler. On exit: forget the watcher,
  clear the display flag and the call app; if still running, restart after 5 s × restart count
  (5, 10, 15, 20 s). After 4 restarts, give up: log `[Awareness] Focus watcher keeps stopping —
  carrying on without the window name.` and clear the focus. If the watcher had run more than 10
  minutes, the restart count resets to 0 first.
- **macOS**: `macGetActiveWindow()` from `electron/platform/adapters/macos/windows.js`, now and
  every 8 s; each answer `{ processName, title, pid }` goes to the focus handler as
  `{ app, title, pid }`. After 3 failures in a row (no Accessibility permission), stop asking.
- **Linux**: `electron/services/linux-desktop.js`: script `helperScript('linux_windows.py')`, run
  only when the script is found and `SYSTEM_PYTHON` (`/usr/bin/python3`) exists. Spawn
  `SYSTEM_PYTHON` with `['-I', <script>, '--watch', '2']`, the environment without `PYTHONHOME`,
  `PYTHONPATH`, `VIRTUAL_ENV`, `__PYVENV_LAUNCHER__`, and `stdio: ['pipe', 'pipe', 'ignore']` (it
  ends itself when its stdin closes). Lines as on Windows; a line `{ ok:false, error }` is logged
  `[Awareness] focus watcher:` instead. Restarts as on Windows (message
  `[Awareness] focus watcher keeps stopping; running without window names.`).

Focus handler (each watcher message, only while running):

1. Microphone list (`raw.mic`, a `|`-separated string; anything else is ignored): drop names equal
   (case-insensitively) to the app's own executable file name or containing `jarvis`; the first
   remaining name matching (case-insensitively)
   `zoom|teams|webex|skype|slack|discord|whatsapp|telegram|signal|viber|facetime|chrome|msedge|firefox|brave|opera|vivaldi|comet`
   is the call app, with a trailing `.exe` and a trailing `_` + 10 or more letters/digits (a
   packaged-app suffix) removed. None: `null`. (Recorders such as OBS are deliberately not calls.)
2. `raw.display` when boolean sets the display flag.
3. If the app's own window is focused (`BrowserWindow.getFocusedWindow()` is truthy), the focus is
   `{ app:'Jarvis (this app)', title:'', private:false }`; else `sanitizeFocus(raw.app,
   raw.title)`.
4. Current focus becomes `{ ...focus, own, since }` (`since` kept while the app is the same, else
   now). The timeline's `noteFocus` runs (dirty when it changed).
5. When the app or title changed, emit `{ type:'focus', own, appChanged }`.

### `snapshot()`

```
{ ok:true, running, now, idleSeconds, away, locked, watching, onBattery, active, micInCallBy,
  focusWatcher, activeStretchMinutes, appOpenMinutes, digest, today, todayApps, recentDays }
```

`idleSeconds` and `onBattery` from `powerMonitor` (errors → 0 / false); `watching` as in the tick;
`active` = current focus or `null`; `activeStretchMinutes` as the tick's stretch;
`appOpenMinutes` = minutes since construction. While running: `digest` = `timeline.digest(now)`,
`today` = `ledger.today(now)`, `todayApps` = `ledger.topApps(now)`, `recentDays` =
`ledger.lines(now)`. While not running: `[]`, `null`, `[]`, `[]`.

### `captureScreen()`

Refusals, in order, each `{ ok:false, error }` with nothing pictured:

1. not running → `'awareness_off'`;
2. current focus is private → `'private_window'` (a title not given to the model must not be
   pictured either);
3. current focus is the app's own window → `'jarvis_window'` (it would comment on its own logs);
4. the system screen is locked → `'locked'`;
5. Jarvis's own Face Lock is locked (`require('../main/ipc/index').getFaceLockManager()?.isLocked?.()`,
   errors = not locked) → `'app_locked'`;
6. `require('../platform/permissions').permissionGate('screen', 'An Awareness screen picture')`
   returns a refusal → `{ ok:false, error:'permission_denied', message: <its errorMessage> }`
   (macOS without Screen Recording would picture only the wallpaper).

The "Jarvis is looking" sign: `getLookSign()` from `electron/services/look-sign.js`. Call
`await sign.beforeCapture()` just before the picture (a sign still showing is taken down) and
`sign.flash(<display ids>)` just after, so the sign is never in the picture.

- **Linux** (the desktop portal takes the picture quietly; `desktopCapturer` would ask every time on
  Wayland): `beforeCapture`, then `nativeImage.createFromBuffer(await linux-desktop.screenshotPng())`;
  empty → `'no_screen_source'`; scale down to fit 1280×800 (never up, quality `'good'`); if no
  longer running → `'awareness_off'`; JPEG quality 62; flash on every display id from
  `screen.getAllDisplays()` (errors ignored); reply
  `{ ok:true, dataUrl:'data:image/jpeg;base64,…', bytes }`.
- **Other systems**: the display nearest the cursor; `beforeCapture`; `desktopCapturer.getSources({
  types:['screen'], thumbnailSize:{ width:1280, height:800 } })`; the source whose `display_id`
  (as text) equals that display's id, or the only source when there is exactly one (never guess
  among several); none or an empty thumbnail → `'no_screen_source'`; then check again: not running
  → `'awareness_off'`, Face Lock locked → `'app_locked'`; JPEG quality 62; `sign.flash([display.id])`;
  reply `{ ok:true, dataUrl, bytes, screen: display.id }`.
- Any thrown error: `{ ok:false, error: err.message }`.

### `writeLog({ type, message, details } = {})`

- File `<folder>/awareness.log` (folder created). If it is larger than 1 MiB, rename it to
  `awareness.log.old` first (replacing any old one).
- Appends one line: `<ISO time> [<type or 'info'>] <message text, first 300 characters>` plus, when
  `details` is not null/undefined, ` | ` and the details (a string as is, else JSON) with
  whitespace runs folded to one space, first 600 characters; then a newline.
- `{ ok:true }`, or `{ ok:false, error: message }` on failure.

### Security / privacy

- Nothing runs until switched on; switching off stops everything and removes a diary older than
  18 h.
- Window titles of private windows and password managers never enter the diary or the snapshot,
  and those windows are never pictured. No picture of the app itself, of a locked PC, or while Face
  Lock is locked (checked before and again after the capture).
- No window title in `focus` events. Pictures only on request, and the user sees the sign after
  each one.
- All data stays in the profile folder.

### Tests

- `tests/node/cleanroom-sa-awareness-manager.test.js` (10 tests: Windows path with fake Electron,
  fake child process and mock timers).
- `tests/node/smoke-awareness.test.js` (held / not held `configure`).
- `tests/node/screens-look-sign.test.js` ("awareness look: the screen under the pointer ...").
- `tests/node/screens-linux-portal.test.js` ("awareness look on Linux ...").
- Indirect: `src/renderer/features/awareness/brain.test.ts` (event consumer).

---

## 11. gesture-motor (`electron/services/gesture-motor.js`)

### Purpose

The motor of Gesture Control (no Electron): turns HUD commands into real pointer and key input
through a robotjs-like library. It glides the pointer smoothly to the target about 60 times a
second (the camera gives 10 to 30 frames), hands control back as soon as the real mouse moves,
never leaves a button held, and only presses keys from a fixed list.

### Public API

`module.exports = { GestureMotor, KEYS, YIELD_DIP, BUTTON_WATCHDOG_MS }` with `YIELD_DIP = 10`,
`BUTTON_WATCHDOG_MS = 1500`.

```
new GestureMotor({ robot, platform?, toPhysical?, getCursor, onMove?, onYield?, now?, setTimer?, clearTimer? })
```

- `robot`: members used `moveMouse(x, y)`, `dragMouse(x, y, button)`, `mouseToggle('down'|'up',
  button)`, `scrollMouse(dx, dy)`, `keyTap(key)` / `keyTap(key, modifiers)`. Every call is wrapped:
  a throw never escapes.
- `platform`: `'win32' | 'darwin' | 'linux'` (default the Node platform; unknown values use the
  Windows tables).
- `toPhysical(p)`: DIP point → robot pixels (default identity).
- `getCursor()`: current pointer in DIP. If it throws or gives non-finite numbers, the centre of
  the display is used.
- `onMove(p)`: after each placement (the HUD window follows). `onYield()`: the real mouse moved.
- `now`, `setTimer(fn, ms)`, `clearTimer(handle)`: clock and interval functions (tests).

Methods: `setDisplay(bounds)`, `touch()`, `toDip(nx, ny)`, `engage(on)`, `target(nx, ny)`,
`down(button, nx?, ny?)`, `up(button)`, `releaseAll()`, `scroll(dx, dy)`, `action(id)` → boolean,
`dispose()`, `tick()`.

Test-visible members: `display` (`{ x, y, width, height }`, default `{ 0, 0, 1920, 1080 }`),
`engaged` (boolean), `robot`.

### Behaviour

- `setDisplay(bounds)`: accept only when `width > 0` and `height > 0`; store `{ x, y, width,
  height }`.
- `touch()`: the HUD is alive now.
- `toDip(nx, ny)`: clamp both to 0..1; `{ x: d.x + nx × (d.width − 1), y: d.y + ny × (d.height −
  1) }` (0,0 is the first pixel, 1,1 the last).
- `engage(true)`: engaged; start position = current cursor; no target. `engage(false)`: release all
  buttons, no target, stop the timer.
- `target(nx, ny)`: only when engaged and both are finite numbers. Set the target from `toDip`,
  remember the time, start the 16 ms timer.
- `down(button, nx, ny)`: only when engaged and button is `'left'` or `'right'`. With finite
  coordinates, place the pointer exactly there first (no glide). Then press; if the press throws,
  stop. Remember the button as held and start the timer.
- `up(button)`: only for a held button: forget it and release.
- `releaseAll()`: `up` for every held button.
- `scroll(dx, dy)`: only when engaged and both finite. Notches: positive y = up, positive x = right.
  Each is clamped to −40..40 and multiplied by the notch unit (Windows 120, macOS 24, Linux 1);
  fractions accumulate; the integer parts (truncated toward zero) are sent with
  `scrollMouse(ix, iy)` when either is non-zero.
- `action(id)`: look up `KEYS[platform]` (own properties only); unknown id → `false`. Press with
  `keyTap(key, mods)` when there are modifiers, else `keyTap(key)`; `true`, or `false` if it threw.
- `dispose()` = `engage(false)`.

`KEYS` (robotjs key names; `'command'` = Windows key / Cmd / Super):

| id | win32 | darwin | linux |
|---|---|---|---|
| `taskview` | `tab` + `command` | `up` + `control` | `command` |
| `desktop` | `d` + `command` | `f11` | `d` + `command` |
| `screenshot` | `s` + `command`, `shift` | `5` + `command`, `shift` | `printscreen` |
| `back` | `left` + `alt` | `[` + `command` | `left` + `alt` |
| `forward` | `right` + `alt` | `]` + `command` | `right` + `alt` |
| `playpause` | `audio_play` | `audio_play` | `audio_play` |
| `vol_up` | `audio_vol_up` | same | same |
| `vol_down` | `audio_vol_down` | same | same |

Each entry is `[key, modifiers[]]`, modifiers in the order shown.

Tick (every 16 ms while the timer runs):

1. `dt` = time since the last tick, at most 100 ms (16 for the first tick after the timer starts).
2. A button is held and the HUD has been silent for more than 1.5 s: release all.
3. Not engaged, no target or no position: stop the timer unless a button is held; return.
4. If the pointer was placed before and the real cursor is now more than 10 DIP (Euclidean) from
   that placement: `engage(false)`, `onYield()`, return.
5. Move the position toward the target by the fraction `1 − e^(−dt / 34)` on each axis; when both
   axes are within 0.4 of the target, snap to it.
6. Round; if different from the last placement (rounded), place there.
7. Settled at the target, more than 250 ms since the last target, and no button held: stop the
   timer.

Placing: convert with `toPhysical` and round; on macOS with a button held use `dragMouse(x, y,
<first held button>)` (apps need drag events), else `moveMouse(x, y)`; remember the DIP point;
call `onMove(p)`.

### Callers

- `gesture-control.js` (section 12).
- `tests/node/monitors-gesture.test.js` (per-screen conversion and screens on the left).

### Tests

- `tests/node/cleanroom-sa-gesture-motor.test.js` (10 tests).
- `tests/node/monitors-gesture.test.js` ("pointer positions are converted per screen" and the
  multi-screen tests via gesture-control).

---

## 12. gesture-control (`electron/services/gesture-control.js`)

### Purpose

The main-process part of Gesture Control. Switching it on in the panel creates a small
transparent, click-through, always-on-top window (the HUD, page `?mode=gesture`) that runs the
camera, hand tracking and the gesture machine and draws a ring around the pointer. The HUD only
sends commands; the real pointer and keys are driven here by the motor. Switching off destroys the
window (camera off, no CPU).

Safety: the camera light is on only while it is on; app quit, Face Lock, system lock and sleep turn
it off at once; it never starts by itself at launch. `Ctrl + Alt + G` (`Cmd + Option + G` on macOS)
turns it off from anywhere. HUD messages are accepted only from the HUD window, and every number
and id is checked. A held mouse button is never left down.

### Public API

`module.exports = { GestureControl, sanitizePrefs, sanitizeTelemetry, STOP_HOTKEY }` with
`STOP_HOTKEY = 'CommandOrControl+Alt+G'`.

```
new GestureControl({ userDataDir, loadPage, isLocked?, onSummon?, permissionGate? })
```

- `loadPage(win, query, label)`: loads the app page into a window (called with
  `'?mode=gesture'`, `'gesture hud'`).
- `isLocked()`: Face Lock state (default never locked).
- `onSummon()`: bring the main window forward (the "jarvis" gesture).
- `permissionGate(id, what)`: default `electron/platform/permissions.js permissionGate`; a refusal
  is `{ errorMessage }`.

Methods: `setWindow(win)` (the main window), `getState()`, `start()`, `stop(error = '')`,
`handleLock()`, `shutdown()`, `registerIpc()`.

Electron members used: `BrowserWindow`, `ipcMain`, `screen` (`getCursorScreenPoint`,
`getDisplayNearestPoint`, `dipToScreenPoint`, events), `globalShortcut`, `powerMonitor`. The mouse
library comes from `electron/services/wayland-robot.js` `loadRobot()` (loaded lazily, once).

Test-visible members (used by `tests/node/monitors-gesture.test.js` and
`tests/node/platform-permissions.test.js`): `startTimer` (the start timeout handle; tests clear
it), `motor` (the `GestureMotor` while on), `hud` (the HUD window; `hud.opts` is the options object
given to the window constructor in the fake), `_pickDisplay()` (returns `{ aspect, cursor: { x, y },
dip }`, see below), `_broadcast` (replaced by a test with a no-op; state broadcasts must go through
it).

### State

`getState()` = `{ phase, prefs: { reach, naturalScroll }, error, delegate }` (prefs copied).

- `phase`: `'off' | 'starting' | 'running'`.
- `error`: text for the user (empty when none).
- `delegate`: `'GPU' | 'CPU' | ''` (what the HUD's tracker runs on).
- Broadcast: `gesture:state` with `getState()` to the main window (when it exists and is not
  destroyed; errors ignored).

Preferences: file `<userDataDir>/gesture-control.json`, pretty JSON `{ "reach": ..., "naturalScroll":
... }`. Defaults `{ reach:'medium', naturalScroll:true }`. Read at construction (missing or broken →
defaults). `sanitizePrefs(raw, base)` returns a copy of `base` where `reach` is replaced only by
`'small' | 'medium' | 'large'` and `naturalScroll` only by a boolean. A save error logs
`[Gesture] settings were not saved:`.

### `start()`

1. Not off: return the state.
2. `isLocked()`: error `Unlock Jarvis first.`, broadcast, return the state.
3. `permissionGate('accessibility', 'Gesture control')` refuses: error = its `errorMessage`,
   broadcast, return (macOS: pointer and keys do nothing without Accessibility).
4. The mouse library fails to load: error `Mouse control is not available on this PC.`, log,
   broadcast, return.
5. Clear error and delegate; phase `'starting'`; create the motor with: the robot; the platform;
   `toPhysical` = `screen.dipToScreenPoint` on Windows, identity elsewhere; `getCursor` =
   `screen.getCursorScreenPoint`; `onMove` = move the HUD; `onYield` = send `{ t:'yield' }` to the
   HUD.
6. Ask the robot to re-measure the desktop (`updateScreenMetrics` if it has it; errors ignored).
7. Pick the display under the pointer (below).
8. Create the HUD (below), register the stop hotkey, hook power and display events (once per
   instance).
9. Start a 30 s timer: if still `'starting'`, `stop('Gesture control took too long to start.
   Check the camera and try again.')`.
10. Broadcast; return the state.

### `stop(error = '')`

Clear the start timer; dispose the motor (releases buttons); destroy the HUD if alive; unregister
the hotkey. If the phase was not off or the error changed, broadcast after setting phase `'off'`,
delegate `''`, error = the argument. Always send `gesture:telemetry` with `null` to the main window.
Return the state.

`handleLock()`: stop when not off (called by main on Face Lock). `shutdown()`: `stop()`.

### HUD window

- 320 × 320, centred on the pointer (`x = round(cursor.x − 160)`, same for y), `show:false`,
  frameless, transparent, background `#00000000`, not resizable/minimizable/maximizable/
  fullscreenable, no taskbar button, always on top, no shadow, not focusable, title
  `Jarvis Gesture`.
- `webPreferences` from `electron/services/app-window-prefs.js` `appWebPreferences({ preload:
  <electron/preload.js>, backgroundThrottling:false, spellcheck:false })` (the shared safety
  settings; checked by `tests/node/app-window-prefs.test.js`).
- If creating the window throws: log and `stop('Gesture control could not start.')`.
- After creation: always on top at level `'screen-saver'`; ignore mouse events (click-through);
  deny `window.open`; prevent `will-navigate`; on the first `did-finish-load`, `showInactive()`
  (a hidden window gets no animation frames); on `render-process-gone` (for the current HUD), log
  and `stop('Gesture control stopped unexpectedly. Start it again.')`; on `closed` (current HUD),
  `stop()`. Then `loadPage(win, '?mode=gesture', 'gesture hud')`.
- Moving the HUD: `setPosition(round(p.x − 160), round(p.y − 160))`.

Picking the display: cursor `c`, display nearest to it, bounds `b`; give `b` to the motor; return
`{ aspect: b.width / b.height, cursor: { x: (c.x − b.x) / max(1, b.width − 1),
y: (c.y − b.y) / max(1, b.height − 1) }, dip: c }`.

### IPC (`registerIpc()`)

| Channel | Kind | Behaviour |
|---|---|---|
| `gesture:get-state` | handle | `getState()` |
| `gesture:start` | handle | `start()` |
| `gesture:stop` | handle | `stop()` |
| `gesture:set-prefs` | handle | prefs = `sanitizePrefs(patch, prefs)`; save; send `{ t:'prefs', prefs }` to the HUD; broadcast; return the state |
| `gesture:hud-init` | handle | only from the HUD's webContents (else `null`): pick the display; return `{ prefs, aspect, cursor }` |
| `gesture:hud` | on | only from the HUD's webContents; handled as a HUD message |

Messages to the HUD go on `gesture:to-hud`: `{ t:'cursor', x, y, aspect }`, `{ t:'prefs', prefs }`,
`{ t:'yield' }` (renderer type `GestureHudMessage`).

HUD messages (`msg` must be an object; every message first calls the motor's `touch()`):

- `{ t:'ready', delegate }`: only while starting: clear the start timer, phase `'running'`,
  delegate `'GPU'` when `delegate === 'GPU'` else `'CPU'`, broadcast.
- `{ t:'error', message }`: `stop(<message text, first 300 characters, or 'Gesture control
  stopped.'>)`.
- `{ t:'cmds', list }`: `list` must be an array; run at most the first 40 commands.
- `{ t:'telemetry', data }`: at most one every 80 ms; send `gesture:telemetry` with
  `sanitizeTelemetry(data)` to the main window.

Commands (ignored without a motor or when not an object):

- `{ t:'arm' }`: pick the display, move the HUD to the pointer, send
  `{ t:'cursor', x, y, aspect }` to the HUD.
- `{ t:'engage', on }`: `engage(on === true)`.
- `{ t:'target', x, y }`: `target(unit(x), unit(y))`.
- `{ t:'down', button, x, y }` / `{ t:'up', button }`: only `'left'` / `'right'`.
- `{ t:'scroll', dx, dy }`: `scroll(num(dx), num(dy))`.
- `{ t:'action', id }`: `'jarvis'` → `onSummon()` unless locked; one of `taskview, forward,
  desktop, screenshot, back, playpause, vol_up, vol_down` → the motor's `action(id)`; anything
  else ignored.

`num(v)` = `v` if it is a finite number else `NaN`; `unit(v)` = `num(v)` clamped to 0..1 (NaN stays
NaN).

`sanitizeTelemetry(d)`: `null` unless an object; else exactly
`{ mode, points, box, pinch, fps, inferMs, action, actionAt }`:
`mode` one of `none, arming, hover, press, right, scroll, wheel, volume` else `'none'`;
`points` the array when it has exactly 42 finite numbers else `null`; `box` `{ x, y, w, h }` when all
four are finite numbers else `null`; `pinch` = `unit(pinch)` or 0; `fps` = round(num) clamped
0..120 (non-number 0); `inferMs` = num clamped 0..10000 (non-number 0); `action` = string cut to 40
else `''`; `actionAt` = num or 0. Read by `src/renderer/features/visual/HandPanel.tsx`.

### Stop hotkey, power, displays

- Register `STOP_HOTKEY` with `globalShortcut.register(STOP_HOTKEY, () => stop())` once while on.
  If it returns false, log `[Gesture] Ctrl+Alt+G is taken by another app — turn it off from the
  panel.`; a throw is logged. Unregister on stop.
- `powerMonitor` `lock-screen` and `suspend` → stop when not off (hooked once per instance).
- `screen` `display-added`, `display-removed`, `display-metrics-changed` (hooked once per instance):
  while on with a motor: `engage(false)` (the old target is on the old layout), re-measure the
  desktop, pick the display under the pointer, move the HUD there, send `{ t:'yield' }` then
  `{ t:'cursor', x, y, aspect }` to the HUD. Off: nothing.

### Callers

- `electron/main.js`: `new GestureControl({ userDataDir, loadPage, isLocked, onSummon:
  revealMain })`, `registerIpc()`, `setWindow(win)`, `handleLock()` on Face Lock, `stop()` (window
  close path), `shutdown()` on quit, `getState()` (support bundle). Another feature lists
  `'CommandOrControl+Alt+G'` as a taken shortcut.
- Renderer: `src/renderer/types/ipc.ts` (`GestureState`, `GestureHudInit`, `GestureHudMessage`),
  `features/gesture/GestureHud.tsx`, `machine.ts`, `features/settings/GestureSection.tsx`,
  `features/visual/HandPanel.tsx`, `gesture.ts`, `GestureGuide.tsx`.
- `electron/services/static-server.js`, `electron/platform/capabilities.js` mention it.

### Tests

- `tests/node/cleanroom-sa-gesture-control.test.js` (9 tests).
- `tests/node/monitors-gesture.test.js` (3 tests: the screen under the pointer, re-measure on
  display changes).
- `tests/node/platform-permissions.test.js` ("EL-06: gesture control does not start without
  Accessibility, and says why"; the error text comes from the permission layer).
- `tests/node/app-window-prefs.test.js` (the HUD uses the shared window settings).

---

## 13. push-to-talk-gesture (`electron/services/push-to-talk-gesture.js`)

### Purpose

Turns a stream of hotkey notifications into press / hold / tap / release (no Electron). The
keyboard is never watched continuously (that looks like a keylogger to antivirus). Windows'
`RegisterHotKey` without `MOD_NOREPEAT` sends one notification when the key goes down and then
auto-repeats (first repeat after the keyboard delay, 250 to 1000 ms, then about every 33 ms). So:
first notification = press; a repeat after the delay = hold; repeats stop = release; no repeat at
all = tap. Some helpers (Linux portal) also send a real key-up.

### Public API

`module.exports = { PttGesture, FIRST_REPEAT_MARGIN_MS }` with `FIRST_REPEAT_MARGIN_MS = 220`.

`class PttGesture extends EventEmitter`, `new PttGesture({ setTimer = setTimeout, clearTimer =
clearTimeout } = {})`. Events (no arguments): `'press'`, `'hold'`, `'release'`, `'tap'`.

| Member | Meaning |
|---|---|
| `delayMs` | default 500 |
| `intervalMs` | default 33 |
| `state` | `'idle' | 'pressed' | 'held'` |
| `setTiming(delayMs, intervalMs)` | each converted with numeric conversion; delay accepted only within 100..2000, interval only within 10..500; otherwise that value stays |
| `releaseGapMs` (getter) | `max(120, min(600, round(intervalMs × 2.5 + 60)))` (143 by default) |
| `hotkey()` | one notification |
| `keyUp()` | a real key-up |
| `reset()` | forget everything |

### Behaviour

- `hotkey()` in `idle`: state `pressed`, emit `press`, clear timers, start the no-repeat timer
  (`delayMs + 220` ms). Nothing else.
- `hotkey()` in `pressed`: state `held`, cancel the no-repeat timer, emit `hold`, then (re)start the
  release timer.
- `hotkey()` in `held`: (re)start the release timer only.
- Release timer (`releaseGapMs`): if still `held`, state `idle` and emit `release`.
- No-repeat timer: if still `pressed`, state `idle` and emit `tap`.
- `keyUp()`: in `idle`, nothing. Otherwise clear timers, state `idle`, emit `release` if it was
  `held`, else `tap`.
- `reset()`: clear timers, state `idle`; emit `release` if it was `pressed` or `held` (a key down
  at the moment of reset counts as released).

At most one no-repeat timer and one release timer exist at any time; after any release, tap or
reset no timer is left.

### Callers

- `push-to-talk.js` (section 14): `setTiming(msg.delay, msg.interval)` on the helper's ready,
  `hotkey()` on `hk`, `keyUp()` on `up`, `reset()` when the helper stops or the shortcut changes.

### Tests

- `tests/node/push-to-talk-keyup.test.js` (3 tests: key-up paths).
- `tests/node/cleanroom-sa-push-to-talk-gesture.test.js` (5 tests: timing, repeats, reset).

---

## 14. push-to-talk (`electron/services/push-to-talk.js`)

### Purpose

Settings > AI Engine > "How Jarvis listens": `conversation` (default: press Talk, then it listens
until End) or `ptt` (only while the shortcut, or the floating bar's mic, is held). This module
keeps that preference and, on Windows and Linux, runs a helper process that binds a system-wide
shortcut and reports it. Microphone and voice handling are in the renderer (`src/lib/ptt`).

- Windows: a small PowerShell + C# helper uses `RegisterHotKey` (the same API as Electron's
  global shortcuts). The shortcut is swallowed by Windows, so it types nothing in other apps.
- Linux: `jarvis-computer/x11_shortcut.py` (X key grab, real press and release) or
  `jarvis-computer/portal_shortcut.py` (the desktop's GlobalShortcuts portal); both speak the same
  line protocol.
- macOS: no shortcut (hold the floating mic).

The helper runs only while the mode is `ptt` and the main window exists.

### Public API

`module.exports = { PushToTalk, PTT_HELPER_PS1, supportedPlatform, linuxHelperCommand,
linuxBackends, LINUX_HELPERS }`.

| Export | Meaning |
|---|---|
| `PushToTalk` | class, below |
| `PTT_HELPER_PS1` | the Windows helper script (string) |
| `supportedPlatform(platform = <Node platform>)` | `true` for `'win32'` and `'linux'` |
| `LINUX_HELPERS` | `{ x11: 'x11_shortcut.py', portal: 'portal_shortcut.py' }` |
| `linuxBackends(desc = <platform layer current()>)` | `['x11', 'portal']` when `desc.sessionType === 'x11'`, else `['portal']` |
| `linuxHelperCommand(shortcut, { pid = process.pid, backend = 'portal', script = <found script> } = {})` | `{ command: '/usr/bin/python3', args: ['-I', script, ...(trigger ? ['--trigger', trigger] : []), '--parent-pid', String(pid)] }` where `trigger` is `push-to-talk-keys.js xdgTrigger(shortcut)` (no shell) |

Script lookup for a backend (unknown backend = portal): `<repo>/jarvis-computer/<name>` when it
exists, else `<process.resourcesPath or ''>/jarvis-computer/<name>`.

Shortcut objects come from `electron/services/push-to-talk-keys.js` (`validateShortcut`):
`{ code, mods, vk, scan, modBits, label }`. Defaults there: `DEFAULT_SHORTCUT` (`Backquote`, the
key below Esc, label `` ` ``), `FALLBACK_SHORTCUT` (`Ctrl + Space`), `LEGACY_DEFAULT_SHORTCUT`
(`Ctrl + Alt + Space`).

```
new PushToTalk({ userDataDir, isLocked? })
```

Methods: `setWindow(win)`, `mode()`, `registerIpc()`, `shutdown()`.

Members relied on outside the class:

- `status` (a field `{ state, error }`) is read by `electron/main.js` for the support bundle.
- `_state()` is called by `electron/main.js` (`services.ptt?._state?.().shortcut`, the shortcut
  list given to another feature). Keep this method name and its return shape.
- Test-visible (`tests/node/linux-computer-control.test.js` builds an object from the prototype
  and calls `_onHelper(msg)`; it sets and reads `backendIndex`, `readyTimer`, `status`, `gesture`
  and replaces `_stopHelper(keepStatus)`, `_sync()` and `_setStatus(state, error)`): `_onHelper`
  must handle a helper message through these members with the meanings below.

### Preferences file (`<userDataDir>/push-to-talk.json`)

Written (pretty JSON, folder created) as:

```
{ "v": 2, "mode": "conversation" | "ptt", "shortcut": { "code": "...", "mods": [...] } | null }
```

`shortcut` is written only when the user chose one; `null` = the default. A save error logs
`[PTT] preference was not saved:`.

Reading (constructor):

- `mode`: the saved value when it is `'conversation'` or `'ptt'`, else `'conversation'`.
- Custom shortcut: when the file is not version 2 and its `shortcut` is the legacy default
  (`sameShortcut` with `Ctrl + Alt + Space`), it counts as not chosen (version 1 wrote the default
  every time). Otherwise a saved shortcut that passes `validateShortcut` is the custom one; an
  invalid one is dropped.
- A missing or broken file gives `{ mode:'conversation', custom: none }`.

Active shortcut: the custom one, else the default for this PC: `FALLBACK_SHORTCUT` when the default
key was found to type a letter on this keyboard in this run, else `DEFAULT_SHORTCUT`. (Checked
again on every app start.)

### State (`_state()`, IPC `ptt:get-state`, broadcast `ptt:state`)

```
{ mode, shortcut: { code, mods, label }, defaultLabel, defaultBlockedBy, supported: { shortcut },
  status: { state, error } }
```

- `defaultLabel`: label of this PC's default. `defaultBlockedBy`: the letter the default key types
  here (string) or `null`. `supported.shortcut`: `supportedPlatform()`. `status` is a copy.
- Status states: `'off'`, `'starting'`, `'ready'`, `'error'`; errors: `null`, `'helper'`,
  `'taken'`, `'register'`, `'letter'`.
- Broadcast: `ptt:state` with the state to every window from `BrowserWindow.getAllWindows()` that
  is not destroyed (errors ignored), whenever the status changes and after preference changes.

### IPC (`registerIpc()`, once per instance)

- `ptt:get-state` → `_state()`.
- `ptt:set-prefs` with a patch `{ mode?, shortcut? }`:
  - not an object → `{ ok:false, code:'bad_request', state }`;
  - `mode` given and not one of the two → `{ ok:false, code:'bad_mode', state }` (nothing saved);
  - `shortcut === 'default'` clears the custom shortcut; another value is validated; invalid →
    `{ ok:false, code, message, state }` with `validateShortcut`'s code and message;
  - otherwise save, and if the active shortcut's label changed, reset the restart count and stop
    the helper; then start or stop the helper as wanted; broadcast; return `{ ok:true, state }`.

Renderer types: `ptt:get-state` → `PttFullState`, `ptt:set-prefs` (`src/renderer/types/ipc.ts`),
`src/renderer/hooks/usePttKey.ts`.

### Window and events

- `setWindow(win)`: keep it when it exists and is not destroyed (else none); on its `closed`, forget
  it and re-sync; then re-sync (start or stop the helper).
- Wanted = `supportedPlatform()` and mode `ptt` and a window.
- Gesture events `press`, `hold`, `release`, `tap` are sent to the window on `ptt:event` as
  `{ type, at: Date.now() }`. While `isLocked()` is true, only `release` is sent (someone else may
  be in front of a locked app). No window or a destroyed one: nothing.
- `mode()` returns the current mode (asked by the voice engine when a conversation starts:
  `services.voiceBeta.setListenMode(() => services.ptt.mode())` in `electron/main.js`).
- `shutdown()`: stop the helper (main calls it on quit).

### Helper process

Start (only when none runs):

- Windows: write `PTT_HELPER_PS1` to `<userDataDir>/ptt/ptt-helper.ps1` (folder created; failure:
  log `[PTT] helper was not written:` and status `error` / `helper`). Spawn `powershell.exe` with
  exactly `['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', <script>,
  '-ParentPid', String(process.pid), '-Mods', String(modBits), '-Vk', String(vk), '-Scan',
  String(scan || 0)]` and `{ windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }`.
- Linux: `linuxHelperCommand(<active shortcut>, { backend: <current backend> })`, spawned with
  `stdio: ['pipe', 'pipe', 'pipe']` and the environment without `PYTHONHOME`, `PYTHONPATH`,
  `VIRTUAL_ENV`. The current backend is `linuxBackends()[min(backendIndex, last)]`; `backendIndex`
  starts at 0.
- A spawn error: log `[PTT] helper did not start:`, status `error` / `helper`.
- Then status `starting` and a ready timer: 20 s on Windows, 130 s on Linux (the desktop may ask
  the user first). If it fires while that child is still current and the status is still
  `starting`: log, status `error` / `helper`, stop the helper keeping that status.
- stdout: UTF-8 lines (CR LF or LF, partial lines kept), a leading BOM stripped, blank and non-JSON
  lines skipped; each message is handled only if the child is still the current one. stderr: keep
  the last 1500 characters (logged on an unexpected exit).

Helper line protocol (one JSON object per line, from every helper):

| Message | Meaning |
|---|---|
| `{"ev":"ready","ok":1,"error":0,"delay":<ms>,"interval":<ms>}` | bound; keyboard repeat timing |
| `{"ev":"ready","ok":0,"error":<code>,...}` | not bound; Windows error code (`1409` = taken by another app) |
| `{"ev":"ready","ok":0,"error":-2,"ch":"<letter>"}` | a single key that types this letter on one of the user's keyboard layouts (refused, it would stop that letter system-wide) |
| `{"ev":"ready","ok":0,"fallback":1,"why":"..."}` | this helper cannot run here (Linux X11 helper without python-xlib); try the next |
| `{"ev":"hk"}` | one hotkey notification |
| `{"ev":"up"}` | a real key-up (Linux) |

Handling a message:

- `ready`: clear the ready timer. Then:
  - `ok` is 1 (numeric conversion): `gesture.setTiming(delay, interval)`, restart count 0, status
    `ready`;
  - else `fallback` is 1 and another backend exists after the current one: log the `why` (200
    characters), advance `backendIndex`, stop the helper keeping the status, then re-sync;
  - else `error` is −2: the letter case (below);
  - else: log the `why` if any, status `error` with `'taken'` when `error` is 1409, else
    `'register'`.
- `hk` → `gesture.hotkey()`; `up` → `gesture.keyUp()`.

Letter case: when no custom shortcut is set and the default is not already blocked, remember the
letter (or `'?'`) as `defaultBlockedBy`, log, reset the restart count, stop the helper, re-sync
(the helper starts again with `Ctrl + Space`) and broadcast. Otherwise status `error` /
`'letter'`.

Exit of the current child (an exit of an older child is ignored): clear the ready timer; forget the
child; `gesture.reset()`. If it was stopped on purpose, nothing more. If the status is `error`,
nothing more (retrying would not help). Otherwise log stderr's last 3 lines and
`[PTT] helper stopped (<code>)`; if no longer wanted, status `off`; after 3 restarts, status
`error` / `helper`; else count a restart, status `starting`, and start again after 1.5 s × restart
count if still wanted and none runs (timer unref'd).

Stop (`keepStatus = false`): forget the child at once, clear the ready timer, `gesture.reset()`; if
there was a child, mark it as stopped on purpose, write `quit\n` to its stdin (errors ignored) and
kill it 600 ms later (timer unref'd). Unless `keepStatus`, status becomes `starting` when still
wanted, else `off`.

Status changes broadcast only when `state` or `error` actually changes.

### Windows helper script (`PTT_HELPER_PS1`)

- Starts with `param([int]$ParentPid = 0, [int]$Mods = 0, [int]$Vk = 0, [int]$Scan = 0)`; no
  backslash, backtick or `${`.
- Exits when stdin closes or a line `quit` arrives, and when the parent process is gone (checked
  every 2 s).
- Reads the keyboard repeat delay (0..3 → 250..1000 ms, default 1 → 500) and speed (0..31,
  default 31) and reports `delay = (d + 1) × 250` and `interval = round(1000 / (2.5 + s × 27.5 /
  31))` ms.
- When `Scan > 0`, the virtual key is taken from that scan code on the current layout (the key's
  position, e.g. below Esc).
- With no modifiers, if the key types a letter or digit on any installed keyboard layout (without
  changing keyboard state), it reports the `-2` ready line with that character and exits.
- Registers the hotkey without `MOD_NOREPEAT` (repeats are how hold and release are seen),
  reports the ready line (`ok` 1 or 0 with the Windows error), exits after a failure, and
  otherwise writes `{"ev":"hk"}` for each hotkey message until the message loop ends.
- Output: UTF-8 without BOM, one object per line, flushed.

### Security

- No keyboard hook or polling: only the system hotkey API (Windows) or the desktop portal / X grab
  (Linux), so antivirus does not flag the app.
- A single key that types a letter on the user's keyboard is never bound.
- Nothing but `release` reaches the voice while Face Lock is locked.
- The Linux helper runs on the system Python with `-I`, no shell, and without inherited Python
  environment variables.

### Callers

- `electron/main.js`: `new PushToTalk({ userDataDir, isLocked })`, `registerIpc()`,
  `setWindow(win)`, `mode()`, `shutdown()`, `status`, `_state()` (see above).
- `electron/services/cursor-ask.js` mentions it (another shortcut owner).
- Renderer: `ptt:event`, `ptt:state`, `ptt:get-state`, `ptt:set-prefs`.

### Tests

- `tests/node/cleanroom-sa-push-to-talk.test.js` (9 tests, Windows path with fake Electron and a
  fake helper process).
- `tests/node/push-to-talk-linux.test.js` (Linux command line; the helper protocol on a Linux
  machine).
- `tests/node/linux-computer-control.test.js` ("push-to-talk: X11 tries the X key grab first, then
  the portal; Wayland only the portal", "push-to-talk: a helper that cannot run here hands over to
  the next one").
- Indirect: `src/renderer/hooks/usePttKey.test.tsx`.

---

## Summary of test coverage

| Module | Existing tests before this group | Clean-room tests added | Count |
|---|---|---|---|
| facelock-core | indirect (`identity-bench`, `key-store-durable`) | `tests/node/cleanroom-sa-facelock-core.test.js` | 12 |
| facelock-manager | `key-store-durable` (1), `linux-session-lock` (1); IPC in `ipc-facelock` | `tests/node/cleanroom-sa-facelock-manager.test.js` | 10 |
| frame-guard | none | `tests/node/cleanroom-sa-frame-guard.test.js` | 5 |
| login-result-page | none | `tests/node/cleanroom-sa-login-result-page.test.js` | 6 |
| machine-id | none | `tests/node/cleanroom-sa-machine-id.test.js` | 10 |
| visual-page-capture | none | `tests/node/cleanroom-sa-visual-page-capture.test.js` | 6 |
| voice-reminders | `tests/node/voice-reminders.test.js` (6) | none needed | 0 |
| awareness-timeline | indirect (`screens-shots`) | `tests/node/cleanroom-sa-awareness-timeline.test.js` | 13 |
| awareness-focus-watch | none | `tests/node/cleanroom-sa-awareness-focus-watch.test.js` | 3 |
| awareness-manager | `smoke-awareness` (3), `screens-look-sign` (1), `screens-linux-portal` (1) | `tests/node/cleanroom-sa-awareness-manager.test.js` | 10 |
| gesture-motor | `monitors-gesture` (1) | `tests/node/cleanroom-sa-gesture-motor.test.js` | 10 |
| gesture-control | `monitors-gesture` (2), `platform-permissions` (1), `app-window-prefs` | `tests/node/cleanroom-sa-gesture-control.test.js` | 9 |
| push-to-talk-gesture | `push-to-talk-keyup` (3) | `tests/node/cleanroom-sa-push-to-talk-gesture.test.js` | 5 |
| push-to-talk | `push-to-talk-linux` (3), `linux-computer-control` (2) | `tests/node/cleanroom-sa-push-to-talk.test.js` | 9 |

All added tests use only the public API (plus the test-visible members named above, where
existing tests already rely on them), fake Electron objects, fake child processes and temp
folders. They pass against the current code and are the acceptance tests for the stage-2
rewrite.

## Findings for the owner (no change made)

1. **Machine id in practice is the hostname fallback.** `electron/main.js` passes `si` as a
   function, so the hardware derivation never runs and every install's id is
   `sha256(hostname + first CPU model)[0..32]`, recomputed each launch and never cached. A renamed
   computer therefore gets a new device slot. Changing this would move every existing install to a
   new id; it needs an owner decision and a server-side plan (section 5).
2. **The "Back to Jarvis app" button is never shown**: no caller passes a `nonce` to
   `login-result-page.js`, and no `/return` route exists in the callback servers (section 4).
3. `electron/main.js` calls the push-to-talk method `_state()` (a private-looking name) for its
   shortcut list; the rewrite keeps it as a contract (section 14).
