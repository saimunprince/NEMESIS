# Post-audit remediation plan

Written 15 Dec 2026 against commit cb252b0 (the audit snapshot, and the head of `main` on that day). **Plan only: nothing here is built.** Work starts when the owner says go ahead.

This plan sets the order of work. It is not a tracker: status of each item goes into the existing documents (`SECURITY_AUDIT.md`, `history/IMPLEMENTATION_STATUS.md`, `CROSS_PLATFORM_TESTING.md`, `VOICE_BENCHMARK.md`, `PERFORMANCE_BASELINE.md`, `LICENSING_AND_ATTRIBUTION.md`). Where an item is already in `NEXT_LEVEL_PLAN.md` or `ANDROID_PLAN.md`, that plan's detail stands and this one only places it in the order.

Statuses used: Pending, In progress, Implemented, Tested, Verified, Blocked. Implemented is not Verified. For every item the record holds: ID, priority, root cause, files, change, tests added, real test output, hand checks needed, limits left, effect on security and speed.

## 1. What was checked on 15 Dec

Each audit finding was read against the working tree before being planned.

| ID | Finding | Result | Evidence |
|---|---|---|---|
| S01 | Keys can be saved through an unprotected Linux store | **Confirmed** | `key-store.js` `encryptionAvailable()` only asks Electron if encryption is available. With no keyring Electron answers yes and uses `basic_text` (a fixed password). `writeKeys` and `writeObject` then save. `platform/probes/secrets.js` knows `basic_text` is unprotected but the key store never asks it. Face Lock does ask, so the check exists and is simply not used here |
| S02 | `writeKeys` says saved before the file is written | **Confirmed** | `persist()` runs the encryption in the background and its `.catch` only logs. `writeObject` returns at once and `writeKeys` returns `true`. A failed encryption leaves no file and no error for the caller |
| S03 | Phone "revoke" removes notifications only | **Confirmed** | `phone-push.js` `revoke(id)` deletes one `push_subscriptions` row. Nothing else changes |
| S04 | Remote access is by account, not by device | **Confirmed** | `remoteLink.ts`: any page signed in to the same account on the private channel may call; refused only while Jarvis is locked. No device identity, no per-device permission, no expiry |
| S05 | Approval rules are spread out | Confirmed in part | Taint gate, upload approval, deny list, "ask before irreversible" exist as separate checks in the engine and main. No single rule table; a remote caller is not treated differently |
| S06 | Provenance record is old | **Confirmed** | `SOURCE_PROVENANCE.md` audits commit e64eab8 (3 Dec, 604 files). The classic interface was deleted on 14 Dec and the figures were not recomputed |
| T01 | `test:all` skips the interface tests | **Confirmed** | `package.json`: `test:all` runs Node, IPC and Python only. CI does run `ui:test` |
| D01 | Phone page loads a library from a floating web address | **Confirmed** | `phone/app.js` line 8: `https://esm.sh/@supabase/supabase-js@2` |
| DOC01 | IPC count 367 in the status document, 266 in the tree | **Confirmed** | `node tools/check-ipc.js`: allowlist 266, handled 266. `history/MASTER_IMPLEMENTATION_STATUS.md` line 20 says 367 |
| DOC02 | README says no billing; source has billing | **Confirmed** | `README.md` line 68; `electron/services/billing.js` and the billing panel exist. The owner un-shelved billing on 8 Dec, so the README is the stale side |
| L01 | No real local-only mode | Not found by search | No setting or guard of that name in the engine, main or the page. To be confirmed by reading the provider code at the start of that work |
| M01 | macOS runtime setup carries Linux assumptions | Not checked | `jarvis-computer/requirements.txt` already has a Darwin-only `pyobjc` line; the rest needs reading, and a Mac to prove it |

## 2. Order of work

P0 first, one item at a time, each with its tests, before anything in P1. Inside P1 the streams run side by side (section 6).

### P0: security and correctness

**S02 — saved means written.** First, because S01's fix builds on it.
- Change: `persist()` returns its promise; add `writeKeysDurable` / `writeObjectDurable` that resolve only after the file is on disk and reject with a coded error. Callers that tell the user "saved" (key IPC handlers, Face Lock, account session) await them. On failure the earlier file is untouched (the write is already atomic) and the in-memory copy is rolled back to the earlier value. The page shows the error from the existing save flow.
- Tests: encryption rejects, disk write fails, two saves in a row with the first failing, quit during a write (`flush`), earlier key still readable after a failed save.
- Done when: no path returns success before the file exists; the audit's mock reproduction now fails the save.

**S01 — no secret through a weak store.**
- Change: one function `protectedStorage()` in the key store that combines Electron's answer with `secretsStatus()` from the platform probe. `writeKeys`, `writeObject` (for objects holding a secret) and `persist` refuse when it says no, with code `secure_storage_unprotected`. Reading a file once written under `basic_text` still works so nobody is locked out, and the user is told to set up a keyring and save again; the file is re-encrypted on the next good save.
- Owner decision first (open since 13 Dec): on a Linux desktop with no keyring, refuse to save keys (session-only keys), or offer a passphrase-protected file. Refusing is the default in this plan.
- Tests: no keyring, `basic_text`, unknown backend, empty backend, store that disappears after start, file written under a weak store then read under a good one.

**S03 and S04 — trusted devices.** One design, two steps.
- Device identity: on first link the phone makes a key pair that never leaves it and shows a short code; the PC user confirms the code on the PC. The PC stores the device's public key, name, permissions and dates in an encrypted local file. Enrolment only from an unlocked, signed-in PC.
- Sessions: every remote request carries a signature over the request, a counter and a time. The PC refuses unknown devices, bad signatures, repeated counters, old times and expired sessions before anything else happens.
- Permissions per device: talk, see task progress, send a photo, approve actions, change settings, request computer actions. A new device starts with talk and progress only.
- Revoke: removes the device's key, ends its live call, and refuses its next request. "Stop notifications" becomes its own button and keeps its current behaviour.
- The Supabase private channel and the WebRTC call stay as the transport. Being signed in to the account is no longer enough by itself.
- Tests: unknown device, revoked device mid-call, replayed message, expired session, permission missing for the action, enrolment while locked.
- Hand check: a real phone, by the owner.

**S05 — one approval rule table.**
- Change: a small table mapping (action class, source, taint) to allow / ask / ask with proof / refuse, read by both the engine's pre-tool hook and main. Source is local voice, local typed, remote device, background routine. The existing gates (deny list, SA-02 taint, SA-04 upload, browser confirmation) become rows and keep their behaviour; the stricter answer still wins. Remote and background sources ask for irreversible and sensitive classes whatever the local setting says. Harmless local commands keep the no-question path.
- First shipped log-only, then enforced, per the ground rules.
- An approval that waited past its time is refused and never run after a reconnect.
- This table is the same one the identity plan (`MULTI_USER_IDENTITY_PLAN.md` 5.7) needs; build it once.

**S06 — licensing.**
- Change: re-run the provenance comparison on the current commit and replace the figures in `SOURCE_PROVENANCE.md`; list what still blocks giving the installer to anyone (reference-derived files, GPL espeak-ng inside sherpa-onnx, model data terms, missing licence texts in the installer).
- This is a record and a list of choices. Replacing or licensing components is the owner's and a lawyer's decision. No build is published.

### P1: cross-platform

- Extend `electron/platform/` (contract, capabilities, probes). No second abstraction.
- Real probes, each checking the backend and not the system name: desktop portals, GI modules, accessibility bus, audio server, protected secret store, native input, global shortcuts, screen capture.
- Wayland: only through portals and other user-approved routes; never around the compositor, never root.
- Desktops: GNOME and KDE first, then Hyprland and Sway, each added to the compatibility matrix only after a real run.
- **Conflict to settle:** the audit says Arch first. The owner's instruction of 13 Dec says Ubuntu-based first (office Ubuntu PC is the test machine; home PC is Pop!_OS). This plan keeps Ubuntu first for verification and adds the Arch package and diagnostics after, unless the owner says otherwise.
- macOS: separate dependency lists for Linux and Mac, permission onboarding, capture and accessibility checks, arm64 and x64 build targets, signing and notarisation settings. All "Implemented, not verified" until run on a Mac.
- Finish platform-layer step 4 (31 Node and 22 Python files still on the guard allowlist) as part of this stream.

### P1: intelligence

- Simple commands without a model: a fixed table of supported system commands matched before the model is called (already point 6 of the consolidation plan).
- Model routing by task: complexity, privacy, speed, model abilities, hardware, availability, cost; the user's chosen provider and fallback order are kept.
- Local-only mode: one switch covering the brain, speech in, speech out, memory embeddings, connectors, web tools and outgoing network. With it on, a missing local part fails with a clear message; nothing falls back to a cloud service. A test fails if any network call leaves the PC in this mode.
- Verified completion: a tool call that was accepted is not reported as done; the result is checked (file exists, window opened, message sent) and the answer says what was actually seen.

### P1: voice

- A repeatable test set of human recordings in Bengali, Banglish and English: commands, mixed-language sentences, noise, different microphones. Recordings are the owner's job.
- Compare other multilingual speech models with the current offline one on that set: word error rate, command accuracy, mixed language, delay, noise, wake word.
- Bengali pronunciation and voice quality: evaluate alternatives to the current Bengali voice (which also has an unsettled licence).
- Hand checks: streaming speech, switching microphone, echo cancelling, interrupting, Bluetooth.
- Nothing is said about offline Bengali quality until these numbers exist.

### P1: mobile

- Follows `ANDROID_PLAN.md`; the trusted-device work in P0 is its foundation and comes first.
- Native Android app in Kotlin with the existing look: voice and text, device enrolment, choosing the PC, task progress, approvals, file exchange, supported phone actions, device status, screen sharing with the user's consent, disconnect and emergency stop.
- Both directions: the PC may ask an enrolled phone for supported actions; the phone may ask the PC for permitted ones.
- Inside Android's permission rules and Play policy; no hidden control, no acting inside other apps without the user.
- The phone page stops loading its library from a floating address (D01): bundled with a pinned version.
- iOS later, through Swift and App Intents.
- The owner said on 14 Dec that the Android app is for "some day later"; this stream waits for a separate go.

### P1: performance

- Measure the current interface again: start-up, idle CPU and memory, GPU use, frame rate, voice delay, a long run. Numbers go to `PERFORMANCE_BASELINE.md`.
- Frame budget by state, bounded particles, disposal of unused resources, hardware detection; Cinematic, Balanced and Lightweight stay.
- The owner's rule stands: the orb keeps moving while visible. Savings come from elsewhere.
- Look into the GPU process's memory.

### P2: structure

Split, a piece at a time and with tests first, `agent.py` (3,864 lines), `voice-beta-manager.js` (3,173), `main.js` (1,950), `safety.py` (1,889), `config.py` (1,842), `app.css` (6,809). One shape for platform results, typed IPC, task events and permission checks. No new services or second state stores.

### P2: interface

Keep the React interface and the thirteen core states. Replace guessed states with real events for: model working, microphone capturing, memory lookup, screen capture, tools running, background work, waiting approval, verified completion.

### P2: tests and CI

- `test:all` runs the interface tests too (T01).
- A regression test for each confirmed defect in section 1.
- A fresh baseline of every suite on one exact commit.
- CI jobs for Arch (container) and macOS; package build check; an Electron smoke run.
- Mocked, integration and real-device tests kept apart; a failing Linux computer test must fail the job.
- Coverage recorded, with audio handling and security failure paths first.

### P2: dependencies and packaging

One dependency source per runtime with a reproducible lock; fresh Node and Python vulnerability scans; a software bill of materials; packages per system; checks of clean install, upgrade, rollback and shutdown; development tools kept out of installers.

### P2: documents

Explain the 367 to 266 IPC change (handlers removed with the classic interface, and later consolidation) and confirm no feature was lost; remove old classic-interface references; bring README, architecture map, compatibility matrix, release gates and status into line; correct the billing line in the README once the owner confirms the policy.

## 3. What can be done on this PC, and what cannot

| Can be done and tested here (Windows) | Needs the owner or another machine |
|---|---|
| S01, S02 (with fakes for the Linux store), S05, the PC side of S03/S04, T01, D01, DOC01, DOC02, deterministic commands, routing, local-only guards, structure splits, performance on Windows | Real Linux keyring behaviour (office Ubuntu PC), every Wayland desktop, any Mac work, a real phone, human voice recordings, Bluetooth and microphone hand checks, legal answers, signing certificates |

## 4. Decisions needed from the owner

1. Linux with no keyring: refuse to save keys, or a passphrase-protected file.
2. Arch first (audit) or Ubuntu first (instruction of 13 Dec).
3. Whether the Android stream starts with this work or stays "later".
4. Billing policy, so the README and the source agree.
5. Licensing: seek permission, replace components, or keep the project private.
6. Heavy downloads for local-only mode (local models) and for voice comparisons.

## 5. Risks

- S01 can stop key saving on a Linux desktop that works today without a keyring. That is the intended effect, and it needs a clear message.
- Trusted devices change the phone link; phones linked today must enrol again.
- Splitting the large files is where regressions are most likely; it is P2 for that reason.

## 6. Work streams

| Stream | Owns | Shared files it must agree on first |
|---|---|---|
| 1 Security and device trust | key store, device registry, approval table | `main.js`, `preload.js`, `types/ipc.ts`, `agent.py` pre-tool hook |
| 2 Cross-platform | `electron/platform/`, runtime setup, packaging per system | `tools/setup-runtimes.js`, `electron-builder.yml` |
| 3 Intelligence | `brain_ladder.py`, `providers.py`, `provider_health.py`, `lean.py` | `agent.py`, `config.py` |
| 4 Voice | speech in and out, benchmarks | `pipeline.py`, `config.py` |
| 5 Mobile | `phone/`, Android app | the device protocol from stream 1 |
| 6 Interface and performance | `src/renderer/` | `types/ipc.ts` |
| 7 Tests, dependencies, packaging | CI, locks, scans | `package.json`, CI file |

Streams work in separate worktrees. `main.js`, `preload.js`, `types/ipc.ts`, `agent.py` and `config.py` have one owner at a time. The device protocol and the approval table are agreed in writing before streams 1, 3 and 5 touch them. Each merge is followed by the full test run. The structure splits (P2) wait until the P0 and P1 changes to those files have landed.

## 7. First steps on "go ahead"

1. S02, then S01, each as its own commit with tests.
2. T01 and D01 (small, and they protect the rest).
3. The device protocol and approval table written down, then S03/S04 and S05.
4. S06 provenance re-run.
5. Then the P1 streams, in the order the owner chooses in section 4.

## 8. Status per item (19 Dec 2026, after wave 2)

Statuses as in the header. Implemented is not Verified. Details and test output: `history/IMPLEMENTATION_STATUS.md` (Summary and Runs) and the records named there.

| Item | Status | Where |
|---|---|---|
| S02 saved means written | Implemented and tested; wave 2 brought the remaining callers (connectors, smart home, mail, calendar links, Chrome unpair, People vault writes) to the durable write with coded errors. Hand check in the app open | `SECURITY_AUDIT.md`, "Remediation S02 and S01" and "leftovers" |
| S01 no secret through a weak store | Implemented and tested with fakes (owner decision applied: Linux without a keyring refuses secrets; session-only keys). Wave 2: Settings > AI keys names weak and session-only files; account card says when the session was not saved. Requires manual testing on the office Ubuntu PC | same |
| S03, S04 trusted devices | Implemented and tested; not verified with a real phone | `DEVICE_PROTOCOL.md`, `SECURITY_AUDIT.md` |
| S05 one approval rule table | Implemented, log-only, tested (wave 2, with T-047). Not read by the engine's own gates yet; `enforce` never run | `SECURITY_AUDIT.md`, "Remediation S05 and desktop T-047" |
| S06 licensing | Done (documents); the release blockers stand (no release: owner decision) | `SOURCE_PROVENANCE.md` |
| P1 cross-platform (XP-01 to XP-08) | Implemented, not verified on Linux or macOS | `CROSS_PLATFORM_TESTING.md` |
| P1 intelligence (IN-01 to IN-03, L01) | Implemented and tested; live session checks open | `history/IMPLEMENTATION_STATUS.md` |
| P1 voice | Pending (needs the owner's recordings; no model download over 300 MB) | |
| P1 mobile | D01 implemented (pinned phone client; a `.gitattributes` rule added in wave 2 keeps it byte for byte on Windows checkouts). Android companion screens implemented, 63 unit tests pass, not run on a phone; typed chat, approvals to the phone and a phone stop need PC-side protocol work first | `ANDROID_PLAN.md` section 9 |
| P1 performance | Measured on this PC (wave 2); the orb's glyph draw calls cut by about two thirds; voice delay not measured | `PERFORMANCE_BASELINE.md`, 19 December 2026 |
| P2 structure | Pending | |
| P2 interface (real events) | In progress: screen actions, window tools and screen-text reads now come from the engine's real events (wave 2); "thinking", "completed" and "a picture went to the brain" are still stand-ins | `DESKTOP_AGENT_PLAN.md`, wave 2 overlay section |
| P2 tests and CI (T01) | Implemented and tested; not run on GitHub | `TESTING_STRATEGY.md` |
| P2 dependencies and packaging | Implemented in part (hashed Python locks, SBOM, package check); clean install, upgrade and rollback not checked | `history/PRODUCTION_READINESS.md` |
| P2 documents (DOC01, DOC02) | Done | `history/IMPLEMENTATION_STATUS.md` |
