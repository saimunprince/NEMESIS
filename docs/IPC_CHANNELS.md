# IPC Channels

Every channel the renderer may call, taken from the code on 3 Dec 2026.

- **Source of truth:** the allowlist in `electron/preload.js` (`INVOKE_CHANNELS`, between the `@generated-ipc-allowlist` markers). `node tools/check-ipc.js` compares it with the registered handlers; the result of the last run is in `docs/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state".
- **How this file was made:** a script mapped each allowlisted channel to the file and line that registers its handler (`ipcMain.handle`, `ipcMain.on`, main.js `handle()` and `jsonPair()`); purpose, validation and sensitivity were then filled in by reading each handler. Line numbers are those of 3 Dec 2026 and will drift.
- Related: [SYSTEM_BOUNDARIES.md](SYSTEM_BOUNDARIES.md) (boundary 1), [THREAT_MODEL.md](THREAT_MODEL.md).

## How a call is checked

| Step | Where | What it does |
|---|---|---|
| 1. Allowlist | `electron/preload.js` `isAllowed()` | `electronAPI.invoke(channel)` and `electronAPI.send(channel)` reject any channel that is not in the one shared set of 249 names. **One set serves both invoke and send.** |
| 2. Sender gate | `electron/main.js` lines 36-69 (wraps `ipcMain.handle` and `ipcMain.on` before any handler registers) | The message is served only if it comes from the **top frame** of a page whose origin is exactly the local page server (`services/url-guard.js` `isAppUrl`). Otherwise the handler throws `Not allowed from this page.` and `ipc_refused` goes to `security.log`. |
| 3. Per-handler checks | each handler | Argument validation (table below). Some handlers add a window check: Face Lock and face enrol / rename / forget accept only the main window; presence and gesture `send` channels accept only their own overlay / HUD / main window. |

Things the allowlist does **not** do:

- `electronAPI.on(channel, cb)` (main → renderer events) is **not filtered**: any channel name can be listened to. Listening grants no power, but any page script can read every event main sends to that window (for example `clipboard-actions:offer` carries clipboard text, `voice-beta:approve` carries the approval id).
- `app-config:sync` is called by the preload itself with `ipcRenderer.sendSync`. It is also in the allowlist.
- The allowlist is the same for every window. Info panels, the in-app browser window, the presence overlay and the gesture HUD load the same preload and can call every channel (the sender gate passes them because they are app pages).

## Totals

| | Count |
|---|---|
| Allowlisted channels (`check-ipc.js`, 14 Dec 2026) | 249 (296 at `edb84bb`, 19 Dec 2026: see the note below) |
| `invoke` handler registrations (`ipcMain.handle`) | 284 |
| `send` listener registrations (`ipcMain.on`) | 12 (`startup:used` has both) |
| Validation: yes | 247 |
| Validation: partial | 48 (incl. `memory:entities` / `memory:entity`, not yet in the table below) |
| Validation: no | 0 |

**Note, 19 Dec 2026 (remediation DOC01): this register is behind the code.** `node tools/check-ipc.js` at `edb84bb` (head of `main`): allowlist 296, handled 296, owed 0, unreachable 0. The 47 channels added since `c82827e` have no row below and have not been rated for validation or sensitivity: `assistant-name:get`, `assistant-name:set`, `doctor:run`, `heard:summary`, 27 `identity:*` channels (People / identity, owned by another team in the remediation wave), `memory:conversations`, `memory:review-approve`, `memory:review-dismiss`, `memory:review-drafts`, `memory:set-digest-cap`, `memory:set-review`, `notify:learned-quiet`, `quick:run`, `reminders:forget`, `reminders:kept`, `safe-mode:leave`, `safe-mode:status`, `skills-undo`, `tool-stats:summary`, `user-blocked:get`, `user-blocked:set`. The remediation wave's uncommitted working tree adds 9 more (`devices:*` for trusted devices, `local-only:get` / `local-only:set`; 305 / 305 on 19 Dec). The totals in this table, the "one shared set of 249 names" in step 1 above and the validation counts are those of 14 Dec. How the count moved from 367 to 266 to 296 is in `MASTER_IMPLEMENTATION_STATUS.md`, section "IPC count: 367 to 266 to 296 (DOC01, 19 Dec 2026)". Rating the new channels needs a reading of each handler; it is listed there as open.

Column meanings:

- **Validation** — `yes`: every argument is type / size / shape checked before use (or there are no arguments). `partial`: some checks, or the checks live deeper in a service and were not all traced, or there is no size cap. `no`: the payload is used as it arrives (often destructured, so a missing payload throws).
- **Sensitivity** — what the handler can touch. CAPITALS mark the channels with the largest blast radius if a script ever runs in an app page.

## Highest-risk channels (read these first)

| Channel | Why |
|---|---|
| `voice-beta:work-task`, `voice-beta:start` | Hand a prompt to the engine brain, which has PowerShell and file tools. `start` returns the engine URL and a placeholder token; main adds the real per-launch token to engine requests from the app page (`services/engine-auth.js`). |
| `voice-beta:approve-answer` | The answer to "Ask before irreversible actions" comes from the page. A script in the page can approve (it can also read the id from the `voice-beta:approve` event). |
| `gesture:hud` | Mouse and keyboard control of the whole desktop. |
| `desktop-screenshot`, `awareness:screenshot` | Full-screen capture returned to the page. |
| `skills-save`, `file-memory:*`, `memory:remember` | Persistent text that later becomes part of a model prompt. Only `skills-save` asks the user. |
| `jarvis-cloud-token` | Returns the Supabase session JWT to the page. |

## Argument checks added on 3 Dec 2026

The 22 channels that took their payload unchecked, and the riskiest `partial` ones (anything that writes files, runs commands, opens URLs, takes paths or sends network requests), now check their argument with `electron/main/ipc/channel-checks.js` (built on `validate.js`) before any service runs. Caps were set from what the vendor bundle (`dist-src/*.deob.js`) and `src/renderer/` really send, so valid calls are unchanged. A refused call answers in the channel's usual shape (`{ success: false, error: 'invalid_input', field, code }`, `{ ok: false, code: 'bad_request' }` for voice-beta, `{ error }` for the system channels) and never reaches the shell, disk, robotjs or the network.

| Where | Channels |
|---|---|
| `main.js` (`checked()` wrapper) | the `jsonPair` `save-user-profile` store, `phone:revoke`, the two `save-*-token` channels, `set-wake-word-name`, `open-info-panel`, `open-neural-browser` |
| `main/ipc/system-handlers.js` | `clipboard-write`, `send-notification`, `visual-hub-capture`, `visual-hub-capture-page` |
| `main/ipc/voice-beta-handlers.js` | every `voice-beta:*` channel (plain object, no prototype keys); type and size caps on `start`, `work-task`, `web-search`, `check-provider`, `ollama-models`, `stage-files`, `visual-run`, `world-run`, `soul-think` |

Tests: `tests/node/ipc-channel-checks.test.js` (each check, with the payloads the renderer sends) and `tests/node/ipc-checked-handlers.test.js` (the wired handlers refuse without touching the service).

The two argument-order defects listed here before (`phone:revoke` read the id from the event, `security:recent` read the count from the event) were already fixed in `main.js`: both handlers now take the renderer's argument first.

Still `partial`: the `memory:*` channels (checked inside the memory service), `cloud-account:sign-in` / `sign-up` (checked in `cloud-account.js`), `payment-claim-submit`, `clipboard-actions:run`, `media:*`, `desktop-screenshot`, `gesture:hud`, `presence:snapshot`, `ptt:set-prefs`, `save-chats`.

## All channels

### Account, licence, cloud (39)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `access-check` | invoke | main.js:986 | Licence / access envelope from billing.js (local "lifetime BYOK" base) | yes (no args) | network (Supabase licence read) |
| `app-config:get` | invoke | main.js:1065 | Owner config for the page (payment / support flags) | yes (no args) | UI only |
| `app-config:sync` | send | main.js:1067 | Sync send used by preload at load: page config + language rule | yes (no args) | UI only |
| `auth-get-profile` | invoke | main.js:976 | Signed-in profile (email, name, avatar) or the Windows user | yes (no args) | user data (email) |
| `auth-get-stored` | invoke | main.js:972 | Local account view with a placeholder token ("local") | yes (no args) | user data (email) |
| `cloud-account:google` | invoke | main.js:1035 | Google sign-in (PKCE, loopback callback, system browser) | yes (no args) | secrets (session written), network |
| `cloud-account:sign-in` | invoke | main.js:1024 | Email + password sign-in to Supabase; uploads local notes/to-dos | partial (checked in cloud-account.js) | secrets (password in transit, session written), network |
| `cloud-account:sign-out` | invoke | main.js:1034 | Sign out, stop the phone server, release the device, reload page | yes (no args) | secrets (session removed) |
| `cloud-account:sign-up` | invoke | main.js:1033 | Create a Supabase account | partial (checked in cloud-account.js) | secrets (password in transit), network |
| `cloud-account:status` | invoke | main.js:998 | Signed-in state, email, hosted phone URL | yes (no args) | user data (email) |
| `jarvis-cloud-supabase-config` | invoke | main.js:997 | Supabase URL + publishable key, or the local-data server address | yes (no args) | secrets (local-data per-launch key when signed out) |
| `jarvis-cloud-token` | invoke | main.js:992 | Supabase access token (signed in) or the local-data token | yes (no args) | reads secrets (session JWT) |
| `language:get` | invoke | main.js:1070 | Language mode auto / en / bn | yes (no args) | UI only |
| `language:set` | invoke | main.js:1073 | Set the language; hangs up voice and reloads the page | yes (enum) | settings |
| `payment-claim-status` | invoke | main.js:1053 | Status of a manual payment claim | yes (no args) | network (Supabase) |
| `payment-claim-submit` | invoke | main.js:1054 | Submit a payment claim (proof upload) | partial (checked in billing.js) | network (Supabase) |
| `phone-link:info` | invoke | main.js:1009 | Start the LAN phone server; return phone URLs + QR image | yes (no args) | starts a LAN listener |
| `phone:devices` | invoke | main.js:1001 | Phones that receive push notifications | yes (no args) | network (Supabase), user data |
| `phone:revoke` | invoke | main.js:1002 | Remove one phone's push subscription | yes (channel-checks.js phoneId: id string, 200 chars, safe characters) | network (Supabase) |

### Provider keys (10)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `get-gemini-token` | invoke | main.js:961 | Placeholder Gemini key (real key swapped in by main on the way out) | yes (no args) | uses secrets (never returns the real key) |
| `get-openrouter-token` | invoke | main.js:967 | Placeholder OpenRouter key | yes (no args) | uses secrets (placeholder only) |
| `save-gemini-token` | invoke | main.js:963 | Save the Gemini key (a placeholder echo is ignored) | yes (channel-checks.js keyText: string or { key }, 4096 chars, no line breaks; placeholder echo ignored) | writes secrets (secret_key.json) |
| `save-openrouter-token` | invoke | main.js:968 | Save the OpenRouter key | yes (channel-checks.js keyText; placeholder echo ignored) | writes secrets (openrouter_key.json) |

### Voice engine (voice-beta) (28)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `voice-beta:approve-answer` | invoke | main/ipc/voice-beta-handlers.js:56 | The user's Allow / Decline for an approval banner | yes (id must be one main is holding; single use) | AUTHORISES A COMMAND (see boundaries doc) |
| `voice-beta:check-provider` | invoke | main/ipc/voice-beta-handlers.js:41 | Test a provider key / Ollama URL by listing models | yes (channel-checks.js VOICE_BETA: strings capped; provider enum, key cleaned and Ollama URL cleaned in the manager) | uses secrets, network (provider or LAN Ollama) |
| `voice-beta:get-config` | invoke | main/ipc/voice-beta-handlers.js:38 | Engine settings with key hints only (set + last 4) | yes (no args) | uses secrets (hints only) |
| `voice-beta:hangup` | invoke | main/ipc/voice-beta-handlers.js:50 | End the voice session | yes (no args) | UI only |
| `voice-beta:ollama-models` | invoke | main/ipc/voice-beta-handlers.js:43 | List models of an Ollama server | yes (channel-checks.js VOICE_BETA: url string; cleanOllamaUrl in the manager) | network (user-chosen host, LAN allowed) |
| `voice-beta:reminders` | invoke | main/ipc/voice-beta-handlers.js:90 | List reminders from ~/.claude/scheduled_tasks.json | yes (no args; file size cap) | reads user data (reminder prompts) |
| `voice-beta:save-config` | invoke | main/ipc/voice-beta-handlers.js:40 | Save engine settings and provider keys (voice_beta.json) | yes (enums, key cleaning, URL cleaning in the manager) | writes secrets |
| `voice-beta:soul-stop` | invoke | main/ipc/voice-beta-handlers.js:86 | Stop a soul run | partial (run id) | UI only |
| `voice-beta:soul-think` | invoke | main/ipc/voice-beta-handlers.js:85 | Run the soul (reflection) brain | yes (channel-checks.js VOICE_BETA: strings and image list capped; prompts clipped and memory folder pinned in the manager) | uses secrets, network, writes memory notes |
| `voice-beta:stage-files` | invoke | main/ipc/voice-beta-handlers.js:48 | Copy chat attachments into a temp folder for the brain | yes (channel-checks.js VOICE_BETA: at most 5 files of string data; safeFileName and 50 MB cap in the manager) | writes files (userData attachments) |
| `voice-beta:start` | invoke | main/ipc/voice-beta-handlers.js:44 | Start / reuse the engine, push config, return the engine URL + a placeholder token (the real token is added by main in `onBeforeSendHeaders`, engine port + app origin only) | yes (channel-checks.js VOICE_BETA: character / agent must be objects, 4 MB total, no prototype keys; prompts clipped in the manager) | STARTS A PROCESS; keys sent to the engine (the engine token stays in main) |
| `voice-beta:status` | invoke | main/ipc/voice-beta-handlers.js:39 | Engine state | yes (no args) | UI only |
| `voice-beta:tasks` | invoke | main/ipc/voice-beta-handlers.js:68 | Background tasks: list / cancel / pause / resume / steer / priority / answer | yes (action set, id regex, note <= 2000) | controls background agents |
| `voice-beta:usage` | invoke | main/ipc/voice-beta-handlers.js:69 | Usage totals from the engine | partial (days number) | reads user data (usage) |
| `voice-beta:visual-run` | invoke | main/ipc/voice-beta-handlers.js:73 | Run the Visual Hub brain (model writes an HTML page) | yes (channel-checks.js VOICE_BETA: strings capped; prompts clipped in the manager) | uses secrets, network (model provider) |
| `voice-beta:visual-stop` | invoke | main/ipc/voice-beta-handlers.js:74 | Stop a visual run | partial (run id) | UI only |
| `voice-beta:web-search` | invoke | main/ipc/voice-beta-handlers.js:46 | Web search on the session's provider | yes (channel-checks.js VOICE_BETA: query string 4000 chars; cleaned in the manager) | uses secrets, network |
| `voice-beta:work-idle` | invoke | main/ipc/voice-beta-handlers.js:63 | Let the engine cool down | yes (no args) | UI only |
| `voice-beta:work-status` | invoke | main/ipc/voice-beta-handlers.js:66 | Status / report of a desk | partial (desk id) | reads user data (task output) |
| `voice-beta:work-stop` | invoke | main/ipc/voice-beta-handlers.js:64 | Stop the current work on a desk | partial (desk id) | UI only |
| `voice-beta:work-task` | invoke | main/ipc/voice-beta-handlers.js:60 | Give the engine brain a PC task (Classic lane agent_task) | yes (channel-checks.js VOICE_BETA: strings capped; ids by regex and text clipped in the manager) | RUNS COMMANDS (brain with shell) |
| `voice-beta:work-warm` | invoke | main/ipc/voice-beta-handlers.js:62 | Warm the engine for work | yes (no args) | starts a process |
| `voice-beta:world-run` | invoke | main/ipc/voice-beta-handlers.js:80 | Run the "Your world" brief brain | yes (channel-checks.js VOICE_BETA: strings capped; prompts clipped, memory folder pinned by main) | uses secrets, network, reads memory |
| `voice-beta:world-stop` | invoke | main/ipc/voice-beta-handlers.js:81 | Stop a world run | partial (run id) | UI only |

### System: files, shell, network, clipboard (23)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `diagnostics:export` | invoke | main/ipc/diagnostics-handlers.js | Save a diagnostics bundle (versions, settings, last log lines, engine health, service status) to a file the user picks in a save dialog | yes (no args; the path comes from the dialog, never the page) | reads settings and logs, writes one file; every secret, email, phone number and home path is redacted (`services/diagnostics.js`) |
| `clipboard-actions:copy` | invoke | main.js:814 | Copy the panel's answer to the clipboard | yes (string, <= 50 000 chars) | writes clipboard |
| `clipboard-actions:get` | invoke | main.js:798 | Clipboard quick-actions setting + action list | yes (no args) | UI only |
| `clipboard-actions:run` | invoke | main.js:806 | Summarise / translate / explain / fix clipboard text with the user's model | partial (action enum and text cap in clipboard-actions.js) | uses secrets, network (model provider), clipboard text leaves the PC |
| `clipboard-actions:set` | invoke | main.js:799 | Turn clipboard quick actions on / off (starts the 800 ms poll) | yes (boolean only) | settings (clipboard watcher) |
| `clipboard-read` | invoke | main/ipc/system-handlers.js:608 | Read clipboard text, HTML and image | yes (no args) | reads clipboard |
| `clipboard-write` | invoke | main/ipc/system-handlers.js:620 | Write text / HTML / image to the clipboard | yes (channel-checks.js clipboardArgs: strings, 10 MB caps, image must be a data:image URL) | writes clipboard |
| `pick-and-read-files` | invoke | main/ipc/system-handlers.js:582 | Native file picker, returns the chosen files' contents | yes (user picks) | reads files |
| `send-notification` | invoke | main/ipc/system-handlers.js:643 | Desktop notification | yes (channel-checks.js notificationArgs: strings, title cut to 256 and body to 4000; icon path checked by fs-policy) | UI only |
| `visual-hub-capture` | invoke | main/ipc/system-handlers.js:434 | Screenshot a rectangle of the calling window | yes (channel-checks.js captureRect: four finite numbers in range) | screen capture (own window) |
| `visual-hub-capture-page` | invoke | main/ipc/system-handlers.js:463 | Render model-written HTML offscreen (no network) and save a PNG | yes (channel-checks.js capturePageArgs: html 1.5 MB, numbers, title; isolated partition; sizes clamped in the service) | writes files |

### Desktop and input control (25)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `desktop-screenshot` | invoke | services/desktop-manager.js:256 | Full-screen screenshot returned to the renderer | partial (options object, defaults applied) | SCREEN CAPTURE |
| `gesture:get-state` | invoke | services/gesture-control.js:362 | Hand-gesture control state | yes (no args) | UI only |
| `gesture:hud` | send | services/gesture-control.js:377 | HUD sends pointer / click gestures (HUD only) | partial (sender check; message handled in _onHud) | INPUT CONTROL |
| `gesture:hud-init` | invoke | services/gesture-control.js:372 | HUD window asks for its setup (HUD only) | yes (sender check) | UI only |
| `gesture:set-prefs` | invoke | services/gesture-control.js:365 | Gesture preferences | yes (sanitizePrefs) | settings |
| `gesture:start` | invoke | services/gesture-control.js:363 | Start gesture control (camera HUD window) | yes (no args) | input control (camera-driven mouse) |
| `gesture:stop` | invoke | services/gesture-control.js:364 | Stop gesture control | yes (no args) | UI only |
| `media:control` | invoke | services/media-browser.js:268 | Pause / resume / next / pick for that playback | partial (action switch) | input control (media keys via PowerShell) |
| `media:play` | invoke | services/media-browser.js:267 | Find and play a song / video in the user's browser | partial (strings coerced; Face Lock respected) | opens external app, network |

### Awareness (4)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `awareness:configure` | invoke | main/ipc/awareness-handlers.js:41 | Turn proactive awareness on / off | yes (validate.js) | settings (focus watcher process) |
| `awareness:log` | invoke | main/ipc/awareness-handlers.js:50 | Write one line to the awareness log | yes (validate.js: type regex, caps) | writes files (log) |
| `awareness:screenshot` | invoke | main/ipc/awareness-handlers.js:46 | Screenshot of the display under the cursor (refused for private windows / when locked) | yes (no args) | SCREEN CAPTURE |
| `awareness:snapshot` | invoke | main/ipc/awareness-handlers.js:45 | Current activity digest (focused app, away / back timeline) | yes (no args) | user data (activity) |

### Memory Core (SQLite) (34)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `memory:backup` | invoke | main/ipc/memory-handlers.js:85 | Make a database backup now | yes (no args) | writes files (userData) |
| `memory:detail` | invoke | main/ipc/memory-handlers.js:74 | One memory with evidence | partial (id coerced to number) | reads user data |
| `memory:entities` | invoke | main/ipc/memory-handlers.js | People, projects, places and things memories are linked to, with counts (`{kind?, limit?}`) | partial | reads user data |
| `memory:entity` | invoke | main/ipc/memory-handlers.js | Memories linked to one entity (`{id? \| name?, includePast?, limit?}`) | partial | reads user data |
| `memory:embed-model` | invoke | main/ipc/memory-handlers.js:62 | Choose the Ollama embedding model | partial (in service) | settings |
| `memory:embed-reindex` | invoke | main/ipc/memory-handlers.js:63 | Re-embed all memories | yes (no args) | memory text goes to the user's Ollama |
| `memory:export` | invoke | main/ipc/memory-handlers.js:86 | Export memory to a JSON file the user picks (save dialog in main) | yes (path from a native dialog) | writes files (user-chosen) |
| `memory:follow-up` | invoke | main/ipc/memory-handlers.js:59 | Add a follow-up intention | partial (in service) | writes user data |
| `memory:forget` | invoke | main/ipc/memory-handlers.js:77 | Forget one memory (soft or hard) | yes (number + boolean) | deletes user data |
| `memory:forget-query` | invoke | main/ipc/memory-handlers.js:58 | Forget memories matching a query | partial (in service) | deletes user data |
| `memory:import` | invoke | main/ipc/memory-handlers.js:97 | Import memory from a JSON file the user picks | yes (path from a native dialog; versioned format) | reads files, writes user data |
| `memory:intention-resolve` | invoke | main/ipc/memory-handlers.js:80 | Resolve an intention | partial (id coerced; status checked in service) | writes user data |
| `memory:intentions` | invoke | main/ipc/memory-handlers.js:78 | List intentions | partial (in service) | reads user data |
| `memory:list` | invoke | main/ipc/memory-handlers.js:73 | List memories | partial (in service) | reads user data |
| `memory:pin` | invoke | main/ipc/memory-handlers.js:76 | Pin / unpin a memory | yes (number + boolean) | writes user data |
| `memory:recall` | invoke | main/ipc/memory-handlers.js:61 | Hybrid recall (FTS5 + optional embeddings) | partial (in service) | reads user data; query text goes to the user's Ollama |
| `memory:remember` | invoke | main/ipc/memory-handlers.js:57 | Save one memory with provenance | partial (in service) | writes user data |
| `memory:set-paused` | invoke | main/ipc/memory-handlers.js:83 | Pause memory | yes (boolean) | settings |
| `memory:status` | invoke | main/ipc/memory-handlers.js:48 | Memory store status | yes (no args) | UI only |
| `memory:update` | invoke | main/ipc/memory-handlers.js:75 | Edit a memory | partial (id coerced; patch checked in service) | writes user data |

### File memory (Markdown notes) (10)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `file-memory:delete` | invoke | main/ipc/file-memory-handlers.js:107 | Delete one note | yes | deletes user data |
| `file-memory:list` | invoke | main/ipc/file-memory-handlers.js:104 | List memory notes | yes | reads user data |
| `file-memory:open-folder` | invoke | main/ipc/file-memory-handlers.js:108 | Open the memory folder in Explorer | yes (no args) | opens external app |
| `file-memory:read` | invoke | main/ipc/file-memory-handlers.js:105 | Read one note | yes (path cap, store confinement) | reads user data |
| `file-memory:save` | invoke | main/ipc/file-memory-handlers.js:106 | Save one note (<= 64 KB) | yes | writes files (memory folder) |

### Visual memory and face recognition (13)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `visual-memory:face-enroll` | invoke | main/ipc/visual-memory-handlers.js:113 | Learn the user's face (main window only) | yes (vectors, caps, main-window check) | WRITES BIOMETRICS (plain file) |
| `visual-memory:face-forget` | invoke | main/ipc/visual-memory-handlers.js:123 | Delete the enrolled face (main window only) | yes | deletes biometrics |
| `visual-memory:face-identify` | invoke | main/ipc/visual-memory-handlers.js:111 | Match camera face embeddings against the enrolled face | yes (<= 4 frames x 4 faces, 128-number vectors) | reads biometrics (face templates) |
| `visual-memory:face-photo` | invoke | main/ipc/visual-memory-handlers.js:112 | The enrolled face photo | yes (side clamp) | reads biometrics (photo) |
| `visual-memory:face-rename` | invoke | main/ipc/visual-memory-handlers.js:122 | Rename the enrolled face (main window only) | yes | writes biometrics metadata |
| `visual-memory:face-status` | invoke | main/ipc/visual-memory-handlers.js:110 | Whether a face is enrolled for recognition | yes | UI only |
| `visual-memory:forget` | invoke | main/ipc/visual-memory-handlers.js:107 | Delete a photo memory | yes | deletes user data |
| `visual-memory:open` | invoke | main/ipc/visual-memory-handlers.js:94 | Open one photo | yes | reads user data (images) |
| `visual-memory:photos` | invoke | main/ipc/visual-memory-handlers.js:92 | List photo memories | yes | reads user data |
| `visual-memory:save` | invoke | main/ipc/visual-memory-handlers.js:95 | Save a photo memory (clipboard, local path or data) | yes (validate.js localPathArg, 56 MB cap, string caps) | writes files (memory folder), reads files / clipboard |
| `visual-memory:thumb` | invoke | main/ipc/visual-memory-handlers.js:93 | Thumbnail of one photo | yes (path cap, side clamp) | reads user data (images) |

### Face Lock (7)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `facelock:change-pin` | invoke | main/ipc/facelock-handlers.js:86 | Change the PIN (needs a manage ticket) | yes | writes secrets (PIN hash) |
| `facelock:disable` | invoke | main/ipc/facelock-handlers.js:87 | Turn Face Lock off (needs a manage ticket) | yes | settings (security) |
| `facelock:enroll` | invoke | main/ipc/facelock-handlers.js:85 | Enroll face templates + PIN | yes (vectors, PIN, ticket) | writes biometrics + PIN hash (encrypted file) |
| `facelock:lock-now` | invoke | main/ipc/facelock-handlers.js:88 | Lock now | yes (no args) | UI only |
| `facelock:status` | invoke | main/ipc/facelock-handlers.js:78 | Lock state | yes (no args) | UI only |
| `facelock:verify-face` | invoke | main/ipc/facelock-handlers.js:83 | Unlock by face embeddings (main window only) | yes (validate.js vectors, enum) | reads biometrics (compare) |
| `facelock:verify-pin` | invoke | main/ipc/facelock-handlers.js:84 | Unlock by PIN (scrypt compare; main window only) | yes (PIN <= 32 chars) | reads secrets (PIN hash compare) |

### Skills (6)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `skills-delete` | invoke | main/ipc/skills-handlers.js:243 | Delete a skill | yes (name rules) | deletes files (skills) |
| `skills-get-all` | invoke | main/ipc/skills-handlers.js:197 | List the user's skills | yes (no args) | reads user data |
| `skills-load-content` | invoke | main/ipc/skills-handlers.js:207 | Read one SKILL.md | yes (name checked by the library) | reads user data |
| `skills-open-folder` | invoke | main/ipc/skills-handlers.js:262 | Open the skills folder in Explorer | yes (name rules) | opens external app |
| `skills-save` | invoke | main/ipc/skills-handlers.js:241 | Create / change a skill (native confirm dialog; new permissions named) | yes (manifest check + name rules + dialog in main) | writes files (Jarvis Data/skills); PERSISTENT PROMPT CONTENT |
| `skills-toggle` | invoke | main/ipc/skills-handlers.js:252 | Enable / disable a skill | yes (name rules, boolean) | settings |

### Presence and push-to-talk (14)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `presence:command` | send | services/desktop-presence.js:298 | Overlay command: lane / ptt / mute ... (overlay only) | yes (sender check, command and lane sets) | UI only |
| `presence:frame` | send | services/desktop-presence.js:273 | Audio-level frame for the orb (main window only) | yes (sender check, numbers clamped) | UI only |
| `presence:get-state` | invoke | services/desktop-presence.js:236 | Desktop presence (floating orb) state | yes (no args) | UI only |
| `presence:go-desktop` | invoke | services/desktop-presence.js:238 | Minimize to the floating presence | yes (no args) | UI only |
| `presence:hit` | send | services/desktop-presence.js:294 | Overlay mouse hit-test toggle (overlay only) | yes (sender check, boolean) | UI only |
| `presence:host-ready` | send | services/desktop-presence.js:246 | Main page says it can host the presence (main window only) | yes (sender check + boolean) | UI only |
| `presence:open-main` | send | services/desktop-presence.js:312 | Overlay asks to show the main window (overlay only) | yes (sender check) | UI only |
| `presence:overlay-ready` | send | services/desktop-presence.js:286 | Overlay window loaded (overlay only) | yes (sender check) | UI only |
| `presence:set-prefs` | invoke | services/desktop-presence.js:237 | Presence preferences | yes (typed fields only) | settings |
| `presence:snapshot` | send | services/desktop-presence.js:266 | Main page pushes the presence snapshot (main window only) | partial (sender check; object forwarded as is) | UI only |
| `presence:wallpaper-ready` | send | services/desktop-presence.js:318 | Wallpaper window loaded (wallpaper only) | yes (sender check) | UI only |
| `ptt:get-state` | invoke | services/push-to-talk.js:238 | Push-to-talk state | yes (no args) | UI only |
| `ptt:recording` | send | services/push-to-talk.js:241 | Settings is recording a new shortcut: pause the key helper | yes (boolean) | UI only |
| `ptt:set-prefs` | invoke | services/push-to-talk.js:239 | Push-to-talk mode and shortcut | partial (checked in _setPrefs) | settings (global key hook) |

### Local settings and data files (41)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `get-wake-word-enabled` | invoke | main.js:915 | Read the wake word switch | yes (no args) | UI only |
| `load-chats` | invoke | main.js:904 | Read chats.json (chat-store.js) | yes (no args) | user data (conversations) |
| `load-user-profile` | invoke | main.js:893 | Read user_profile.json | yes (no args) | user data |
| `notify:get-settings` | invoke | main.js:1283 | Quiet hours and alert settings | yes (no args) | UI only |
| `notify:recent` | invoke | main.js:1003 | Recent notifications | yes (no args) | user data |
| `notify:set-settings` | invoke | main.js:1284 | Change quiet hours and alert settings | yes (validatePartial in notify-center.js) | settings |
| `save-chats` | invoke | main.js:905 | Write chats.json | partial (must be an array) | writes files (userData) |
| `save-user-profile` | invoke | main.js:893 | Write user_profile.json | yes (channel-checks.js JSON_STORES: object, 500 KB, no prototype keys) | writes files (userData) |
| `security:recent` | invoke | main.js:1008 | Last entries of security.log | yes (count clamped to 1-500) | user data (security log) |
| `set-wake-word-enabled` | invoke | main.js:916 | Turn the wake word on / off (starts or stops wake_word_bg.py) | yes (coerced to boolean) | starts a process (microphone listener) |
| `set-wake-word-name` | invoke | main.js:923 | Set the extra wake name; restarts the listener | yes (channel-checks.js wakeName: 200 chars, no control characters; letters-only filter at spawn) | starts a process |
| `sidecars:status` | invoke | main.js:1004 | Supervisor status of the voice engine and computer sidecar | yes (no args) | UI only |
| `system:metrics` | invoke | main.js (`services/system-metrics.js`) | Command centre telemetry: CPU, memory, home-drive space, battery, online or not, the Jarvis app's own CPU and memory, the focused app's name (never a title; nothing for a private window). GPU load is always null (no source) | yes (no args) | UI only |

### App, windows, updates, feeds (29)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `close-info-panel` | invoke | main.js:876 | Close one or all info panels | yes (id lookup) | UI only |
| `close-window` | invoke | main.js:856 | Close the calling window | yes (no args) | UI only |
| `get-app-version` | invoke | main.js:845 | App version | yes (no args) | UI only |
| `get-info-panel-data` | invoke | main.js:872 | Data of one info panel | yes (id lookup) | UI only |
| `minimize-window` | invoke | main.js:857 | Minimize the calling window | yes (no args) | UI only |
| `open-external-link` | invoke | main.js:846 | Open an https: / mailto: link in the system browser | yes (URL parse, scheme allowlist) | opens external app |
| `open-info-panel` | invoke | main.js:865 | Open / update an info panel window with Markdown data | yes (channel-checks.js infoPanelArgs: panelId required, 200 chars; whole object 2 MB, no prototype keys) | UI only |
| `open-neural-browser` | invoke | main.js:864 | Open the in-app browser window (app page with #url=...) | yes (channel-checks.js browserUrl: http(s) URL without credentials, or nothing) | UI only |
| `startup:get-state` | invoke | services/launch-at-login.js:129 | "Start with Windows" state | yes (no args) | UI only |
| `startup:set-enabled` | invoke | services/launch-at-login.js:130 | Turn "Start with Windows" on or off | yes (boolean only) | OS setting (login item / Run key) |
| `weather:get` | invoke | main/ipc/weather-handlers.js:40 | Weather from MET Norway for a lat / lon | yes (validate.js ranges) | network (api.met.no; location leaves the PC) |
| `world-feed:get` | invoke | main/ipc/world-feed-handlers.js:106 | News feed (GDELT), cached in main | yes (validate.js) | network (gdeltproject.org) |
| `world-feed:open` | invoke | main/ipc/world-feed-handlers.js:118 | Open a feed link (must be https and in the current feed) | yes (validate.js urlArg + feed membership) | opens external app |

## Main → renderer events

Sent with `webContents.send`; not allowlisted in the preload (see above). Found by searching for literal channel names, so a channel built at run time would be missing here.

| Event | Sender | Carries |
|---|---|---|
| `voice-beta:state`, `voice-beta:work`, `voice-beta:visual`, `voice-beta:world`, `voice-beta:soul`, `voice-beta:task`, `voice-beta:brain-health`, `voice-beta:model-resolved` | `services/voice-beta-manager.js` | Engine state, work steps and reports, model output, task summaries |
| `voice-beta:approve`, `voice-beta:approve-closed` | `services/voice-beta-manager.js` | Approval question with its one-time id; close notice |
| `computer:event` | `services/computer-manager.js` | Screen-task progress |
| `clipboard-actions:offer` | `main.js` `registerClipboardActions` | **Clipboard text** (only while the feature is on and the window is visible) |
| `memory:event` | `main/ipc/memory-handlers.js` | Memory changed |
| `file-memory:changed`, `visual-memory:face-changed` | their handler files | Change notices |
| `awareness:event`, `facelock:event`, `ptt:event`, `ptt:state` | their services | Activity, lock and push-to-talk state |
| `presence:*` (`state`, `snapshot`, `frame`, `command`, `ghost`, `host-config`, `visible`, `wallpaper-*`), `gesture:to-hud` | `services/desktop-presence.js`, `services/gesture-control.js` | Overlay / HUD state |
| `info-panel-updated`, `main-window-close`, `startup:launch`, `wake-word-detected`, `update-status` | `main.js` | Window and launch notices; wake word text |
