# Multi-user identity plan

Written 15 Dec 2026 at commit 8b3c6e8. **Plan only: nothing here is built.** The owner asked for the plan to be kept for later.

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
| Speaker models runtime | sherpa-onnx 1.13.8 is installed and exposes `SpeakerEmbeddingExtractor`, `SpeakerEmbeddingManager` and `OfflineSpeakerDiarization`. **No speaker model is downloaded yet** | `voice-runtime/venv`, `tools/fetch-offline-models.js` | Yes. No PyTorch, no SpeechBrain |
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

Each profile has its own random data key, wrapped by the OS secret store through `key-store.js`. Deleting the wrapped key makes that profile's templates unreadable even in a backup copy. Where the OS store is not real encryption (Linux without a keyring), enrolment is refused, as Face Lock does today. The model name and version are stored with each template, so a model change forces re-enrolment instead of silent mismatches.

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
- A proof lasts a short, configurable window and ends on speaker change, lock, sleep or sign-out.

### 5.9 Interface

- A "People" page: list, profile editor, enrolment dialogs with quality meters, consent screens, per-person permissions, memory controls, delete.
- An identity chip on the home screen: active profile, speaker, face and voice state, proof state, permission level, unknown-speaker and conflict warnings. It is driven only by events from the identity service. The existing privacy strip keeps showing camera and microphone use.
- It follows the current design choices: no corner brackets, the app's own Select, grouped Settings sidebar.

### 5.10 Privacy and security

Local inference only; no template, print or recording leaves the PC; no raw audio or picture is kept (the profile picture is a separate, chosen file); camera and microphone never open without the visible indicator; every enrol, match decision that changes state, proof, denial and deletion is written to `security.log` (new kinds, no template data). The threat model gets a new boundary for the identity service: spoofed evidence from a compromised page, replay, template theft from disk, a model asking for another person's data, a guest using the owner's open session.

Before the first sale a lawyer must review biometric data law (consent wording, children, the EU and Illinois rules). This joins the existing lawyer gate.

## 6. Files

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
- Docs: `THREAT_MODEL.md`, `LICENSING_AND_ATTRIBUTION.md`, `THIRD_PARTY_NOTICES.md`, `IPC_CHANNELS.md`, `PERFORMANCE_BASELINE.md`, `CROSS_PLATFORM_TESTING.md`, `IMPLEMENTATION_STATUS.md`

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
