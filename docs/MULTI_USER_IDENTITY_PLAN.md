# Multi-user identity plan

Written 15 Dec 2026 at commit 8b3c6e8 as a plan only. Since then most of it was built: five commits on `main` ("Identity 1" `8fcc584` to "Identity 5" `bd76e98`) and the review fixes of 19 Dec 2026 in the worktree `people-fixes` (not committed when this was written). The section "Status, 19 Dec 2026" below says what is built, tested and not tried by hand. Sections 1 to 12 are the plan as written, with short notes where the build or a later decision changed it.

## Status, 19 Dec 2026

People is **off by default**. With it off the app behaves as before: nothing is matched, the rules answer "allow", the engine's gate is off, and no People file is made on disk. Switching it on puts the rules in the **"log" stage**: what they would block is written to `security.log` and nothing is blocked. Only the Owner can move them to "enforce".

Nobody has tried any of this with a real camera, a real microphone or real people. Every result below comes from automatic tests with made-up prints and from one smoke run in the test profile (`jarvis-smoke`, 19 Dec 2026: switch on, add and delete a person, switch off, then a byte scan of the People files: the deleted name was found 0 times). The hand tests are in [PEOPLE_HAND_TESTS.md](PEOPLE_HAND_TESTS.md).

### Per phase

"Tested" means automatic tests (Node, engine Python, renderer). "Not verified by hand" lists what no person has tried.

| Phase | Built | Tested | Not built | Not verified by hand |
|---|---|---|---|---|
| 1. Database, profiles, roles, consent, People page, audit | `electron/services/identity/` (`store.js`, `schema.js`, `vault.js`, `roles.js`, `policy.js`, `service.js`); People section in Settings; consent per kind (face, voice, memory) with the wording's version; audit kinds `identity_change`, `identity_auth`, `identity_state`, `identity_policy` | `identity.test.js`, `identity-people-rules.test.js`, `ipc-identity.test.js`, `people.test.tsx`; smoke run above | the `custom_roles` table of 5.2 (a Custom person is shaped by per-person overrides instead); a profile picture | the page used by the owner on the real profile |
| 2. Face | Face enrolment per person with the guided scan of Face Lock (SFace prints, sealed); duplicate check against everyone with samples; the camera watch ("Use the camera to see who is here", off by default, a short look every 10, 15 or 20 s while the window is visible) | `identity.test.js`, `identity-evidence.test.js`, `watch.test.tsx` | Face Lock still keeps its own Owner face and does not read the Owner profile; the old face store (`visual-memory/faces.js`) is not moved (decision 4) | everything with a real camera: a scan, two people told apart, a stranger as Unknown, a photo, a video |
| 3. Voice | Speaker prints in the engine (`speaker.py`), model 3D-Speaker CAM++ through sherpa-onnx, fetched only with `node tools/fetch-offline-models.js --speaker` and **not in the installer**; voice enrolment of 4 to 10 recordings read from sentences in Bangla and English; one speaker event per finished stretch of speech, with `seq` and a "mixed" check at its end | `test_speaker.py`, `voice.test.tsx`, `voice-beta-identity.test.js`, `identity-bench.test.js` | the model was not chosen by a benchmark: `tools/identity-bench/` exists but no recordings of people were run through it, so `VOICE_BENCHMARK.md` has no speaker numbers; the speech-to-text replay check of 5.4 | a real microphone, Bangla and English speakers, a played-back recording |
| 4. States, several speakers, chip | `fusion.js` (states, D1 judging by stretches, D3, D4 session); the identity chip in the top bar with the typed side, the spoken side and a conflict warning; meeting notes name speakers through offline diarization (`diarize.py`, `meeting-speakers.js`; the segmentation model is fetched only with `--diarize` and is not in the installer) | `identity-evidence.test.js`, `identity-meeting.test.js`, `test_diarize.py`, `test_meeting.py` | live overlap detection inside a stretch beyond the "mixed" end check | every state reached from live events; the diarization error rate |
| 5. Rules, memory | The rules are asked before every engine tool call (`identity_gate.py`, `identity_ask`), by the main-process channels for keys, payments and the phone link (`ipc-gate.js`), and by quick commands (`identity-quick.js`); "log" first, "enforce" by the Owner. Each person's own memory (`memory-scope.js`) behind an Owner switch, off by default | `identity-rules-mode.test.js`, `identity-ipc-gate.test.js`, `identity-memory.test.js`, `identity-acceptance.test.js`, `test_identity_gate.py` (49), `test_identity_wiring.py`, `test_identity_speaker.py` | a chat list per person (`chats.json` is still one list per account) | the "enforce" stage with a live model session; a person's memory kept apart in real use |
| 6. Proof | A PIN per person (Face Lock's scrypt and lockout counting); the system's own prompt as a second way to prove the Owner (Windows Hello, Touch ID), off by default; keys lost → `identity:reset` | `identity-os-proof.test.js`, `osproof.test.tsx`, `identity.test.js` | passkey spike; an anti-spoof model (only the blink of the scan exists); the threat model update | the Windows Hello prompt has never been shown; Touch ID has never run |
| 7. Other systems | People asks Face Lock's support rule (`capabilities.js` `faceLock`): Windows with DPAPI, Linux with a keyring that really protects. On Linux the system prompt is not offered (see PLATFORM_COMPATIBILITY_MATRIX.md). macOS: the Touch ID adapter exists, but that rule answers "Pending" on macOS, so People cannot be switched on there yet (`unsupported`) and the adapter cannot be reached | platform contract tests | low-power tuning for the home PC; People on macOS | Ubuntu, Pop!_OS, any Mac |
| 8. Acceptance | — | — | the whole section 9 table | everything: **no accuracy figure exists for People** |

Test totals at the end of the 19 Dec work (whole project, from the integration run): Node 1675 tests, 1664 pass, 0 fail, 11 skipped; engine Python 3069 OK, 34 skipped; computer Python 616 OK, 1 skipped; renderer 146 files, 1640 tests pass; typecheck clean; `check-ipc.js` "allowlist 298 · handled 298 · owed 0 · unreachable 0".

### Decisions D1 to D10 as they stand

These were taken on 19 Dec 2026 and the code follows them. Where they differ from sections 3.1 and 5.8, they win.

- **D1. Spoken requests are judged by their own speech.** While speaker prints are in use (People and recognition on, and some enabled, consenting person has stored voice samples), a spoken request belongs to person P only when every stretch of speech behind it was printed, not mixed, and recognised as P with the same model name and version as P's samples. Anything else is nobody's: guest rules, reason `speaker_unclear`. A stretch main has not heard of yet is waited for about 1.5 s, then counts as nobody's. A stretch over Jarvis's own voice names nobody unless it is clearly an enrolled person, and does not keep the earlier speaker. A proof counts for a spoken request only when the request is the proven person's. Evidence from an earlier engine run is never used. A voice never ends a proof.
- **D2. Without speaker prints**, a spoken request is the active person's: a live proof (authenticated), else the session of D4 (recognised), else unknown.
- **D3. Typed requests** are the person at the screen: a live proof, then the one recognised face, then the session. A look that shows at least one face ends proof and session when the proven person is not among the recognised faces (if that person has usable face samples; if not, only one single recognised other person ends it). A look that shows nobody ends nothing. Switching the camera off drops face evidence at once.
- **D4. Session.** When a proof runs out by time (5 minutes), the person stays recognised (never proven) for at most 4 hours. It ends with anything that ends a proof: lock, sleep, sign-out, account change, People or recognition off, the person disabled or removed, "end proof", the face rule of D3. Withdrawing face or voice consent or removing samples drops only that evidence: a PIN proof and the session stay.
- **D5. Scheduled prompts** are judged as the person who made them: recognised, never proven, if that profile exists and is enabled; else guest.
- **D6. Sensitive kinds** (`files_confidential`, `delete_files`, `system_settings`, `install_software`, `privileged_command`, `change_permissions`, `manage_people`, `credentials`, `remote_control`, `payments`) always need a proof, whatever the role or an override says. `other_user_data` is deny for everyone. New kinds: Owner and Admin `run_command` confirm, `change_files`, `control_screen`, `personal_accounts` allow; Trusted `run_command`, `change_files`, `control_screen` confirm, `personal_accounts` deny; Family, Custom, Guest all four deny. A kind main does not know is denied.
- **D7. One memory while "each person has their own memory" is off:** `own_memory` is denied to everyone but the Owner.
- **D8. Master switches are the Owner's alone:** the rules stage, People off, person memory, the system-prompt switch. An Admin manages Family, Trusted, Custom and Guest people, nothing of the Owner or another Admin. Nobody gives a person more than they may do themselves. Only the Owner sets overrides on sensitive kinds. Nobody can take `change_permissions` or `manage_people` from the Owner (`owner_keeps`).
- **D9. One People set per local account of this installation**, as every store of the app: `<userData>/identity/<account>/`.
- **D10. Refusal words:** `prove_first` (a proof would open it), `not_allowed` (this person may not, proven or not; never `prove_first` to someone already proven), `owner_only`.

### Thresholds and times: first values, none measured

Match lines (`match.js`): face accept 0.5, candidate 0.363, margin 0.08; voice accept 0.6, candidate 0.45, margin 0.1. Proof 5 minutes; session 4 hours; a face counts for 2.5 watch periods (between 20 and 60 s); a voice for 30 s; a spoken request waits 1.5 s for its speech; looks at least 2 s apart, a 60 s pause after 6 looks in a row that recognise nobody or 40 unknown faces in a minute; a half-done voice enrolment is forgotten after 10 minutes; the key file counts as lost for good after 2 failed reads at least 60 s apart. None of these comes from a measurement. Section 9 is where they would come from.

### Open owner decisions

1. **Shipping the models** (decisions 2 and 6). The speaker-print model (CAM++, about 28 MB) and the meeting segmentation model (about 6 MB) are not in the installer; two filter entries in `electron-builder.yml` keep them out (LIC-21). Before they ship: the training-data question of LIC-16 and LIC-18 (the meeting model's data sets include research-only terms), the licence records of LIC-17 and LIC-19, DIHARD III terms (LIC-20) and the two other speaker files the engine accepts (LIC-22). See `LICENSING_AND_ATTRIBUTION.md`.
2. **The old face store** (decision 4): `visual-memory/faces.js` still keeps plain face prints and a photo. Import into People once, with consent, or delete.
3. **Guest and Admin rules** (decision 5). Today, as defaults chosen under D6: a Guest may only talk; an Admin may not use saved keys or payments at all; a Trusted person may not use personal accounts. Whether a person's memory is used while others are present is that person's own switch, off by default.
4. **May the system's own prompt replace the Owner's PIN?** Today Windows Hello or Touch ID can prove the Owner for actions, but switching People back on, switching the system prompt itself on or off, and changing one's own PIN still need the PIN.
5. **A chat list per person.** With "each person has their own memory" on, a person's turns go to their own memory, but the chat list on screen is still the account's one list.
6. **Quick-command refusal wording:** for an unrecognised person a quick command says `not_allowed`, while the key and payment channels say `prove_first` for the same case.
7. **When to switch the rules to "enforce"**, after the hand tests.
8. The lawyer check on biometric law before the first sale (5.10) stays open.

This is a new feature, so it falls outside the freeze of 9 Dec. It starts only when the owner says go. The ground rules of `NEXT_LEVEL_PLAN.md` section 2 apply: every new behaviour behind a default-off flag, log-only before enforcing, one change per commit, measure before and after. Progress is recorded in the existing trackers, not in a new one.

## 1. Goal

Jarvis knows who is present, who is speaking, whether that person is enrolled, what they may do, and which memory is theirs. It never guesses: weak evidence gives "Unknown".

Two ideas stay separate through the whole design:

- **Recognition** answers "who is this probably". It comes from face and voice. It picks the profile, the language and the memory.
- **Authentication** answers "is this person proven". It comes from a PIN, the operating system's sign-in prompt or a passkey. Only this unlocks sensitive actions. A face or voice score is never an authorization.

## 2. What exists today (audit)

| Area | What is there | Where | Reuse |
|---|---|---|---|
| Face print model | SFace (128 numbers) on ONNX Runtime Web, MediaPipe Face Landmarker for landmarks, alignment and blink | `src/renderer/services/face/engine.ts`, `geometry.ts`, `mesh.ts`; models in `dist/facelock/` | Yes, as is. No second face model is needed |
| Face matching | Cosine match in the main process, thresholds, probe coherence, lockout, 6-digit PIN with scrypt, 2-minute tickets | `electron/services/facelock-core.js` | Yes. The match and PIN code become shared |
| Face Lock | One owner, encrypted file `face_lock.json`, locks the app | `electron/services/facelock-manager.js`, `electron/main/ipc/facelock-handlers.js`, `src/renderer/features/facelock/` | Becomes the Owner profile's lock |
| Guided face scan | Search, acquire, blink, capture; enrol dialog with head angles | `src/renderer/features/facelock/scan.ts`, `EnrolDialog.tsx`, `FaceScan.tsx` | Yes, for every profile |
| "Who is on camera" | A second face store, already shaped for several people (`people[]` with name and relation). **Not encrypted, and it keeps the photo** | `electron/services/visual-memory/faces.js` | Replaced by the new store; see 5.3 |
| Camera | One camera service with named uses and a visible control | `src/renderer/services/camera.ts`, `features/awareness/CameraControl.tsx`, `features/command/PrivacyStrip.tsx` | Yes |
| Microphone and speech | Pipecat pipeline over WebRTC on loopback, Silero VAD, smart turn, echo guard, background gate | `jarvis-voice/jarvis_voice/pipeline.py`, `ears.py`, `echo_guard.py`, `bg_gate.py`, `turns.py` | Yes. Speaker recognition taps the same audio |
| Speaker models runtime | sherpa-onnx 1.13.8 is installed and exposes `SpeakerEmbeddingExtractor`, `SpeakerEmbeddingManager` and `OfflineSpeakerDiarization`. No speaker model was downloaded on 15 Dec. Since then (19 Dec): the speaker-print model (3D-Speaker CAM++) and the segmentation model are fetched with `tools/fetch-offline-models.js --speaker` / `--diarize`, hash-checked, and kept out of the installer | `voice-runtime/venv`, `tools/fetch-offline-models.js` | Yes. No PyTorch, no SpeechBrain |
| Wake word | Separate process, offline keyword spotter | `wake_word_bg.py` | Unchanged |
| Account | Supabase sign-in is required to open the app | `electron/services/cloud-account.js`, `signin-gate.js` | The signed-in account owns the installation |
| Memory | One SQLite database per account (`sessions`, `turns`, `episodes`, `memories`, `entities`, `intentions`, ...) | `electron/services/memory/` | Per-profile database; see 5.6 |
| Chats | One `chats.json` | `electron/services/chat-store.js` | Split per profile |
| Tool permission checks | Engine: `agent.py` pre-tool hook, `safety.py`, `approval.py`, `taint.py`, `skill_perms.py`. Main: `channel-checks.js`, `tool-availability.js`, `fs-policy.js`, `command-policy.js`, `engine-policy.js`. Renderer runs the app tools | several | Kept. The new policy engine is added in front; the stricter answer wins |
| Approval banner | Engine asks, main shows, user answers | `approval.py`, `electron/services/approval-requests.js`, `src/renderer/features/approval/` | Yes, extended with "prove it is you" |
| Audit log | Hash-chained `security.log` with redaction | `electron/services/security-log.js` | Yes, with new kinds |
| Secret storage | Encrypted objects through the OS store; no plain-text fallback on Linux | `electron/services/key-store.js`, `electron/platform/probes/secrets.js` | Yes |
| Platform layer | Contract, capabilities, guard test | `electron/platform/` | New adapters go here |
| Phone | Page served over HTTPS, account channel | `electron/services/phone-server.js`, `phone/` | Later phase only |
| Tests | About 135 Node test files, about 120 engine test files, renderer tests beside each feature, `tools/voice-bench/` | `tests/node/`, `jarvis-voice/tests/` | Same pattern |

Gaps found: no notion of a person other than the account owner; memory and chats are per account, not per person; no speaker recognition; the policy checks never ask "who"; two face stores with different protection.

## 3. Architecture

One new service in the main process, `electron/services/identity/`. It is the only place that holds templates and the only place that says who someone is or what they may do. The page and the engine send it evidence and questions; it never hands templates back.

```
camera ─> renderer: landmarks, blink, SFace print ──────────┐
                                                             ├─> main: identity service
mic ─> engine: VAD segment ─> speaker embedding ────────────┘     ├ store (encrypted templates, profiles, consent)
                                                                   ├ matcher (face, voice)
                                                                   ├ fusion (state per session)
                                                                   ├ policy (allow / confirm / prove / deny)
                                                                   └ audit (security.log)
engine pre-tool hook ──"may <actor> do <action>?"──> policy ──> answer
main IPC handlers for sensitive channels ──────────> policy
memory service ──"which namespace for this turn?"──> fusion
renderer ──subscribes──> identity state events (for the indicators)
```

### 3.1 Identity states

| State | Meaning | What it allows |
|---|---|---|
| Unknown | No enrolled person matches, or evidence is too weak | Guest abilities only; nothing personal |
| Candidate | One modality suggests a profile, below the accept line or too short | Greeting by nothing; guest abilities |
| Ambiguous | Two profiles are close, or face and voice disagree | Guest abilities; Jarvis asks who is speaking |
| Recognized | Evidence passes the calibrated line for one profile | That profile's language, preferences and memory; everyday actions |
| Authentication Required | A sensitive action was asked and proof is missing or expired | The action waits |
| Authenticated | PIN, OS prompt or passkey passed within the session window | Sensitive actions the role allows, until the window ends or the speaker changes |

Rules: face says who is present, voice says who is speaking, and the two are joined only when both agree. A visible face never names the speaker by itself. A speaker change, a lock, sleep, or a new unknown voice ends "Authenticated". When they conflict, the state is Ambiguous and Jarvis asks.

Changed by D1, D3 and D4 (see Status): a voice no longer ends a proof. Instead each spoken request is judged by its own stretches of speech, and a proof counts for it only when it is the proven person's. A lock, sleep, sign-out or the face rule of D3 still ends the proof. A proof that runs out by time leaves a "session" (recognised, never proven) of up to 4 hours. "Authentication Required" is not a state the service holds; the answer `prove` stands for it.

### 3.2 Operating modes

Camera only, microphone only, both, or biometrics off. With biometrics off the app behaves exactly as today: one owner, signed in. Camera-only can recognise presence but cannot attribute speech, so speech stays with the active profile only after a PIN.

## 4. Models and licences

Nothing is asserted here from the model files; licences below are as upstream labels them and must be read again and recorded in `LICENSING_AND_ATTRIBUTION.md` before a model is added.

| Need | Choice | Why | Open points |
|---|---|---|---|
| Face detection and landmarks | MediaPipe Face Landmarker (already shipped) | Already gives alignment and blink; supports several faces | YuNet is not needed |
| Face embedding | SFace (already shipped, Apache-2.0 in OpenCV Zoo) | Already tuned in `facelock-core.js` | File not hash-matched to upstream (LIC-14) |
| Face anti-spoof | Evaluate a small passive RGB model (for example MiniFASNet) on top of blink | Blink alone does not stop video replay | Licence and accuracy to be checked; may be rejected |
| Speaker embedding | A sherpa-onnx speaker model: compare 3D-Speaker ERes2Net / CAM++, WeSpeaker ResNet34, NeMo TitaNet-small | Runs on the runtime already installed, CPU only | Licences and training-data terms (VoxCeleb and others) need the same legal question as R9; Bengali accuracy unknown |
| Diarization | sherpa-onnx offline diarization (pyannote segmentation 3.0 + the same embedding model) | Same runtime | Offline only; see 5.5 |
| SpeechBrain ECAPA-TDNN | Not chosen | Needs PyTorch, about 1 GB more in the runtime | Kept as the comparison baseline in the benchmark if the owner wants it |

Thresholds are not taken from the model authors. They are set from recordings and scans of consenting people (section 9), with the false-accept and false-reject numbers written down.

## 5. Design by part

### 5.1 People and consent

- A profile: name, nickname, relationship, picture (optional), language, speaking style, role, enabled or disabled.
- Roles: Owner (one, bound to the signed-in account), Admin, Trusted, Family, Custom, Guest. A role is a set of permissions; a profile can add or remove single permissions.
- Consent is recorded per profile and per modality (face, voice, memory): time, text version shown, who was signed in. Enrolment needs an authenticated Owner or Admin and the person in front of the camera or microphone. Nobody is ever enrolled automatically.
- Withdrawing consent deletes that modality's templates at once. Deleting a profile deletes templates, memory, chats and the picture, and writes an audit entry.
- One switch turns all biometrics off immediately and stops both engines.

### 5.2 Storage

A new database `identity.db` in the user data folder (better-sqlite3, already a dependency), with a version row and step-by-step migrations like `memory/schema.js`.

```sql
create table meta (key text primary key, value text not null);
create table profiles (
  id text primary key, name text not null, nickname text, relationship text,
  role text not null, language text, style text, picture_path text,
  enabled integer not null default 1, created_at integer not null, updated_at integer not null
);
create table permissions (            -- overrides on top of the role
  profile_id text not null references profiles(id) on delete cascade,
  action text not null, effect text not null check (effect in ('allow','confirm','prove','deny')),
  primary key (profile_id, action)
);
create table custom_roles (id text primary key, name text not null, rules_json text not null);
create table consents (
  id integer primary key, profile_id text not null references profiles(id) on delete cascade,
  modality text not null, granted integer not null, text_version text not null,
  recorded_by text not null, at integer not null
);
create table templates (              -- one row per enrolled sample
  id text primary key, profile_id text not null references profiles(id) on delete cascade,
  modality text not null check (modality in ('face','voice')),
  model text not null, model_version text not null,
  sealed blob not null,               -- AES-256-GCM, key below
  quality real, condition text, created_at integer not null
);
create table credentials (            -- PIN hash (scrypt) or passkey public key
  profile_id text not null references profiles(id) on delete cascade,
  kind text not null, sealed blob not null, created_at integer not null,
  primary key (profile_id, kind)
);
```

Each profile has its own random data key, wrapped by the OS secret store through `key-store.js`. Deleting the wrapped key makes that profile's templates unreadable even in a backup copy. (As built: the schema has no `custom_roles` table, profiles gained `account` and `private_with_others`, and the file lives at `<userData>/identity/<account>/identity.db` with the keys in `identity_keys.json` beside it; see DATA_FLOW.md, section "People".) Where the OS store is not real encryption (Linux without a keyring), enrolment is refused, as Face Lock does today. The model name and version are stored with each template, so a model change forces re-enrolment instead of silent mismatches.

### 5.3 Face

- Enrolment reuses the guided scan: front, left, right, up, down, and a second pass in different light. Each sample is checked for size, sharpness, pose and brightness. The new prints must agree with each other and must not match another enrolled profile (duplicate check).
- Recognition is event-driven: at session start, on wake, on a speaker change, before a "prove" step. No continuous scanning by default; an optional presence mode samples at a configurable slow rate while a conversation is open.
- The second store (`visual-memory/faces.js`) is moved into the new one. Its unencrypted prints and kept photos are offered for import once, with the owner's consent, then deleted. Its reason for plain files (a Windows reinstall loses encrypted data) is accepted as a cost: the person enrols again.
- Stated limit: an ordinary webcam has no depth sensor. Blink and a passive check raise the cost of a photo or a video; they do not make face a proof.

### 5.4 Voice

- Enrolment: several short random phrases in Bengali and English, read from the screen, plus free speech. Each sample is checked for level, clipping, noise and speech length. Speech-to-text confirms the phrase was the one shown (a replay check); the speaker model does not depend on it otherwise.
- Recognition runs in the engine on the audio the VAD already cuts. One embedding per turn, in parallel with transcription, sent to main for matching. Turns with too little speech give Candidate at most.
- Jarvis's own voice is removed by the existing echo guard. A television or a call on speaker is an unknown speaker.
- Stated limit: a good voice clone or a replay through a good speaker can pass a speaker model. This is why voice never authenticates.

### 5.5 Several speakers

- Live: per-turn speaker identification, plus a windowed check inside long turns to catch a change of speaker. Overlapping speech is marked Ambiguous and is not written to anyone's memory.
- True live diarization with overlap is not promised. The offline diarizer is used for meeting notes (`meeting.py`), where the diarization error rate is measured.
- A turn is stored in a profile's memory only when its speaker was Recognized as that profile. Other turns stay in the session and are dropped when it ends.

### 5.6 Memory isolation

- One memory database and one chat file per profile, in separate folders. The owner's current database stays where it is and becomes the Owner profile's, so nothing existing is migrated or put at risk.
- The context builder reads only the active speaker's database. There is no cross-profile query in the code path, which is stronger than a filter column.
- When another person is present or an unknown voice was heard in the session, private recall is not spoken aloud unless the profile allows it ("private when others are present").
- Each person can review, export, pause and delete their own memory. An Admin cannot read another person's memory; the Owner can delete it but not read it.

### 5.7 Policy engine

- One function in main: `decide(actor, action, resource)` gives allow, confirm, prove or deny. `actor` is the fusion state, never a name passed by the model.
- Action classes: confidential file access, another person's data, deleting files, system settings, installing software, privileged commands, changing permissions, credentials, remote device control, payments, plus the everyday classes.
- Enforced at execution: the engine's pre-tool hook asks main before every tool call; main's handlers for sensitive IPC channels ask the same function; the renderer's app tools go through an IPC check. The prompt only explains the rules.
- If main cannot be reached, sensitive classes are refused. Existing gates (deny list, SA-02 taint gate, SA-04 upload approval) stay and the stricter answer wins.
- First release runs log-only: decisions are recorded but nothing is blocked, to find false blocks before enforcing.

### 5.8 Authentication

- Default: a per-profile PIN, using the scrypt, lockout and ticket code that Face Lock already has.
- OS prompt through the platform layer where it exists (Windows Hello, Touch ID, polkit). Each adapter needs a spike; none is assumed to work in Electron until tried.
- Passkeys: a spike decides whether WebAuthn works in this Electron build on each system.
- A proof lasts a short, configurable window and ends on speaker change, lock, sleep or sign-out. (As built: 5 minutes, not configurable on the page; a speaker change no longer ends it, see D1 and D4 in Status. The system prompt exists for Windows and macOS and proves only the Owner; Linux is not offered. No passkey spike was made.)

### 5.9 Interface

- A "People" page: list, profile editor, enrolment dialogs with quality meters, consent screens, per-person permissions, memory controls, delete.
- An identity chip on the home screen: active profile, speaker, face and voice state, proof state, permission level, unknown-speaker and conflict warnings. It is driven only by events from the identity service. The existing privacy strip keeps showing camera and microphone use.
- It follows the current design choices: no corner brackets, the app's own Select, grouped Settings sidebar.

### 5.10 Privacy and security

Local inference only; no template, print or recording leaves the PC; no raw audio or picture is kept (the profile picture is a separate, chosen file); camera and microphone never open without the visible indicator; every enrol, match decision that changes state, proof, denial and deletion is written to `security.log` (new kinds, no template data). The threat model gets a new boundary for the identity service: spoofed evidence from a compromised page, replay, template theft from disk, a model asking for another person's data, a guest using the owner's open session.

Before the first sale a lawyer must review biometric data law (consent wording, children, the EU and Illinois rules). This joins the existing lawyer gate.

## 6. Files

As built the files differ from this list: the identity service is `store.js`, `schema.js`, `vault.js`, `match.js`, `fusion.js`, `policy.js`, `roles.js`, `memory-scope.js`, `meeting-speakers.js`, `os-proof.js`, `ipc-gate.js`, `service.js`; the engine side is `speaker.py`, `identity_gate.py`, `identity_speaker.py`, `diarize.py`; main's engine glue is `services/voice-beta/identity.js` and `identity-quick.js`; the page is `src/renderer/features/people/` and `services/identityWatch.ts`. The list below is the plan.

New:

- `electron/services/identity/` : `db.js`, `schema.js`, `store.js`, `crypto.js`, `consent.js`, `match-face.js`, `match-voice.js`, `fusion.js`, `policy.js`, `roles.js`, `auth.js`, `audit.js`, `service.js`
- `electron/main/ipc/identity-handlers.js` and entries in `channel-checks.js`, `preload.js`, `src/renderer/types/ipc.ts`
- `electron/platform/adapters/*/os-auth.js` and a contract entry
- `jarvis-voice/jarvis_voice/speaker.py` (embedding per turn), `speaker_enroll.py`, `identity_client.py` (asks main), tests beside them
- `src/renderer/features/people/` (page, editor, enrolment, consent, permissions), `src/renderer/features/identity/` (chip, state hook)
- `tools/identity-bench/` (face and voice evaluation, like `tools/voice-bench/`)

Changed:

- `facelock-core.js` (match and PIN code shared), `facelock-manager.js` (reads the Owner profile)
- `visual-memory/faces.js` (moved onto the new store)
- `memory/config.js`, `service.js`, `context.js`, `chat-feed.js`, `chat-store.js` (profile folder)
- `jarvis_voice/pipeline.py` (audio tap), `agent.py` (policy question in the pre-tool hook), `turns.py` (speaker on each turn), `meeting.py` (offline diarization)
- `tools/fetch-offline-models.js` (speaker and segmentation models with hashes)
- `security-log.js` (new kinds), `tool-availability.js`
- Docs: `THREAT_MODEL.md`, `LICENSING_AND_ATTRIBUTION.md`, `THIRD_PARTY_NOTICES.md`, `IPC_CHANNELS.md`, `PERFORMANCE_BASELINE.md`, `CROSS_PLATFORM_TESTING.md`, `history/IMPLEMENTATION_STATUS.md`

## 7. Phases

Each phase ends with the full test run (`pnpm test:all`, `pnpm ui:test`) and a check that the app with the flag off is unchanged.

| Phase | Work | Done when |
|---|---|---|
| 1 | Identity database, profiles, roles, consent, People page, audit kinds. No biometrics | Profiles can be made, edited, disabled, deleted; consent is recorded; flag off changes nothing |
| 2 | Face enrolment and recognition for every profile on the new store; Face Lock reads the Owner profile; old face store moved | Two enrolled people are told apart and a third is Unknown, in the owner's hand test |
| 3 | Speaker model chosen by benchmark; voice enrolment; per-turn speaker identification | Benchmark numbers for Bengali and English are in `VOICE_BENCHMARK.md`; thresholds set from them |
| 4 | Fusion states, speaker-change handling, offline diarization for meetings, identity chip | Every state is reachable from real events and covered by a test with recorded evidence |
| 5 | Policy engine log-only, then enforcing; per-profile memory and chats | No cross-profile read is possible in tests; an unauthorized tool call is refused at the hook |
| 6 | PIN per profile, OS prompt adapters, passkey spike, anti-spoof evaluation, threat model update | Photo, video and recorded-voice attempts are measured and the result written down |
| 7 | Linux and macOS adapters, low-power tuning for the home PC, interface polish | Hand checks pass on Windows and the office Ubuntu PC; macOS marked untested until run |
| 8 | Full acceptance run, numbers, limits, readiness verdict | Section 9 table filled with measured values |

## 8. Performance

Targets are set after a baseline is measured, not before. To measure: start-up time with the flag on and off, time from end of speech to speaker label, time for a face check, memory and CPU while idle and while talking, battery on a laptop. The home PC (2 cores, 8 GB) is the low mark: models load only on first use, one embedding per turn, no continuous camera work.

## 9. Acceptance tests

With consenting people only. Each row is a recorded run with numbers.

| Case | Measure |
|---|---|
| One enrolled person; several enrolled people; similar voices | False reject rate, false accept rate |
| Unknown speaker, unknown face | Unknown-rejection rate |
| Light, microphones, background noise, Bengali and English | The same rates per condition |
| Recorded voice played back; printed photo; video on a phone | Attack acceptance rate |
| Face and voice of different people | Reaches Ambiguous, never a guess |
| Camera off; microphone off; offline | Restricted mode works, no error |
| Disabled user; deleted profile | No match; no data left on disk |
| Unauthorized action; another person's memory | Refused at execution; audit entry written |
| Meeting recording | Diarization error rate |
| Windows, Ubuntu, macOS | Hand-check list per system |

No accuracy figure is stated anywhere until it comes from this table.

## 10. Owner decisions needed before starting

1. Go-ahead to leave the freeze for this feature, and where it sits against the other "later" phases.
2. Download size: speaker and segmentation models added to the offline model set.
3. Accept that encrypted templates are lost on a Windows reinstall (people enrol again).
4. Import or discard the existing unencrypted face store and its photos.
5. What a Guest may do, and whether private recall is muted when others are present by default.
6. Legal review of the speaker models' training data and of biometric consent, before any sale.

## 11. What only the owner can do

Scan and record real, consenting people (Claude must not use the camera); hand tests with a photo, a video and a recording; tests on the office Ubuntu PC and on a Mac; the lawyer.

## 12. Known limits, stated now

- Webcam face recognition and voice recognition are conveniences, not proof. Proof is the PIN, the OS prompt or a passkey.
- Live diarization of people talking over each other is not delivered; such turns are marked Ambiguous.
- Bengali speaker accuracy is unknown until measured.
- macOS stays "not verified" until someone runs it on a Mac.
- Phone pairing with identity is a later phase and depends on the Android plan.
