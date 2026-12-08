# IPC Channels

Every channel the renderer may call, taken from the code on 3 Dec 2026.

- **Source of truth:** the allowlist in `electron/preload.js` (`INVOKE_CHANNELS`, between the `@generated-ipc-allowlist` markers). `node tools/check-ipc.js` compares it with the registered handlers; the result of the last run is in `docs/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state".
- **How this file was made:** a script mapped each allowlisted channel to the file and line that registers its handler (`ipcMain.handle`, `ipcMain.on`, main.js `handle()` and `jsonPair()`); purpose, validation and sensitivity were then filled in by reading each handler. Line numbers are those of 3 Dec 2026 and will drift.
- Related: [SYSTEM_BOUNDARIES.md](SYSTEM_BOUNDARIES.md) (boundary 1), [THREAT_MODEL.md](THREAT_MODEL.md).

## How a call is checked

| Step | Where | What it does |
|---|---|---|
| 1. Allowlist | `electron/preload.js` `isAllowed()` | `electronAPI.invoke(channel)` and `electronAPI.send(channel)` reject any channel that is not in the one shared set of 291 names. **One set serves both invoke and send.** |
| 2. Sender gate | `electron/main.js` lines 36-69 (wraps `ipcMain.handle` and `ipcMain.on` before any handler registers) | The message is served only if it comes from the **top frame** of a page whose origin is exactly the local page server (`services/url-guard.js` `isAppUrl`). Otherwise the handler throws `Not allowed from this page.` and `ipc_refused` goes to `security.log`. |
| 3. Per-handler checks | each handler | Argument validation (table below). Some handlers add a window check: Face Lock and face enrol / rename / forget accept only the main window; presence and gesture `send` channels accept only their own overlay / HUD / main window. |

Things the allowlist does **not** do:

- `electronAPI.on(channel, cb)` (main → renderer events) is **not filtered**: any channel name can be listened to. Listening grants no power, but any page script can read every event main sends to that window (for example `clipboard-actions:offer` carries clipboard text, `voice-beta:approve` carries the approval id).
- `app-config:sync` is called by the preload itself with `ipcRenderer.sendSync`, and `install-update` / `check-for-updates` have direct preload wrappers. All three are also in the allowlist.
- The allowlist is the same for every window. Info panels, the in-app browser window, the presence overlay and the gesture HUD load the same preload and can call every channel (the sender gate passes them because they are app pages).

## Totals

| | Count |
|---|---|
| Allowlisted channels (`check-ipc.js`, 8 Dec 2026) | 295 |
| `invoke` handler registrations (`ipcMain.handle`) | 284 |
| `send` listener registrations (`ipcMain.on`) | 12 (`startup:used` has both) |
| Validation: yes | 247 |
| Validation: partial | 48 (incl. `memory:entities` / `memory:entity`, not yet in the table below) |
| Validation: no | 0 |

Column meanings:

- **Validation** — `yes`: every argument is type / size / shape checked before use (or there are no arguments). `partial`: some checks, or the checks live deeper in a service and were not all traced, or there is no size cap. `no`: the payload is used as it arrives (often destructured, so a missing payload throws).
- **Sensitivity** — what the handler can touch. CAPITALS mark the channels with the largest blast radius if a script ever runs in an app page.

## Highest-risk channels (read these first)

| Channel | Why |
|---|---|
| `system-exec-command` | Runs a shell command. Only a deny list (`services/command-policy.js`) stands between the renderer and the shell; there is no dialog. No caller in the current bundle, but the channel is live. |
| `voice-beta:work-task`, `voice-beta:start` | Hand a prompt to the engine brain, which has PowerShell and file tools. `start` returns the engine URL and a placeholder token; main adds the real per-launch token to engine requests from the app page (`services/engine-auth.js`). |
| `voice-beta:approve-answer` | The answer to "Ask before irreversible actions" comes from the page. A script in the page can approve (it can also read the id from the `voice-beta:approve` event). |
| `computer:run`, `desktop-mouse-*`, `keyboard-type`, `keyboard-press`, `gesture:hud` | Mouse and keyboard control of the whole desktop. |
| `desktop-screenshot`, `awareness:screenshot` | Full-screen capture returned to the page. |
| `system-fs-op`, `read-file-content`, `search-files-content` | File access inside the fs-policy roots (user folders and local drives for reading; six user folders for writing). |
| `skills-save`, `write-bootstrap-file`, `file-memory:*`, `memory:remember` | Persistent text that later becomes part of a model prompt. Only `skills-save` asks the user. |
| `jarvis-cloud-token` | Returns the Supabase session JWT to the page. |
| `save-imported-folders` | JSON that later widens what `fs-policy.js` lets the page read. Since the argument checks (below) only absolute local paths are stored, and `fs-policy.js` still drops drive roots and system folders when it reads the file. |

## Argument checks added on 3 Dec 2026

The 22 channels that took their payload unchecked, and the riskiest `partial` ones (anything that writes files, runs commands, opens URLs, takes paths or sends network requests), now check their argument with `electron/main/ipc/channel-checks.js` (built on `validate.js`) before any service runs. Caps were set from what the vendor bundle (`dist-src/*.deob.js`) and `src/renderer/` really send, so valid calls are unchanged. A refused call answers in the channel's usual shape (`{ success: false, error: 'invalid_input', field, code }`, `{ ok: false, code: 'bad_request' }` for voice-beta, `{ error }` for the system channels) and never reaches the shell, disk, robotjs or the network.

| Where | Channels |
|---|---|
| `main.js` (`checked()` wrapper) | the eleven `jsonPair` `save-*` stores, `auth-save`, `phone:revoke`, the six `save-*-token` / `register-vertex-token` channels, `save-voice-assistant-mode`, `save-voice-provider`, `set-wake-word-name`, `write-bootstrap-file`, `open-info-panel`, `open-neural-browser`, `fetch-dashboard-data` |
| `main/ipc/system-handlers.js` | `system-exec-command`, `system-cancel-command`, `web-search`, `clipboard-write`, `save-image`, `send-notification`, `visual-hub-capture`, `visual-hub-capture-page`, `window-control` |
| `services/desktop-manager.js` | `desktop-mouse-move`, `desktop-mouse-click`, `desktop-mouse-drag`, `desktop-mouse-toggle`, `desktop-scroll` |
| `main/ipc/voice-beta-handlers.js` | every `voice-beta:*` channel (plain object, no prototype keys); type and size caps on `start`, `work-task`, `web-search`, `check-provider`, `ollama-models`, `stage-files`, `forget-session`, `visual-run`, `visual-warm`, `world-run`, `soul-think` |

Tests: `tests/node/ipc-channel-checks.test.js` (each check, with the payloads the renderer sends) and `tests/node/ipc-checked-handlers.test.js` (the wired handlers refuse without touching the service).

The two argument-order defects listed here before (`phone:revoke` read the id from the event, `security:recent` read the count from the event) were already fixed in `main.js`: both handlers now take the renderer's argument first.

Still `partial`: the `memory:*` channels (checked inside the memory service), the Supabase event channels (`save-lead`, `onboarding:step`, `found-us:save`, `report-character`: size cap in `events.js`), `cloud-account:sign-in` / `sign-up` (checked in `cloud-account.js`), `payment-claim-submit`, `clipboard-actions:run`, `media:*`, `desktop-screenshot`, `gesture:hud`, `presence:snapshot`, `ptt:set-prefs`, `save-chats`.

## All channels

### Account, licence, cloud (39)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `access-check` | invoke | main.js:986 | Licence / access envelope from billing.js (local "lifetime BYOK" base) | yes (no args) | network (Supabase licence read) |
| `access-get-envelope` | invoke | main.js:987 | Same envelope as access-check | yes (no args) | network (Supabase licence read) |
| `app-config:get` | invoke | main.js:1065 | Owner config for the page (payment / support flags) | yes (no args) | UI only |
| `app-config:sync` | send | main.js:1067 | Sync send used by preload at load: page config + language rule | yes (no args) | UI only |
| `auth-delete` | invoke | main.js:975 | Delete the local account file auth.json | yes (no args) | writes files (userData) |
| `auth-get-profile` | invoke | main.js:976 | Signed-in profile (email, name, avatar) or the Windows user | yes (no args) | user data (email) |
| `auth-get-stored` | invoke | main.js:972 | Local account view with a placeholder token ("local") | yes (no args) | user data (email) |
| `auth-logout-device` | invoke | main.js:984 | Release this device from the licence | yes (no args) | network (Supabase) |
| `auth-save` | invoke | main.js:974 | Merge a patch into auth.json (token fields dropped) | yes (channel-checks.js authPatch: plain object, no prototype keys, 20 KB cap; token fields dropped) | writes files (userData) |
| `auth-start-callback-server` | invoke | main.js:982 | Stub: sign-in callback server is not in this build | yes (no args) | UI only |
| `auth-stop-callback-server` | invoke | main.js:983 | Stub | yes (no args) | UI only |
| `cloud-account:google` | invoke | main.js:1035 | Google sign-in (PKCE, loopback callback, system browser) | yes (no args) | secrets (session written), network |
| `cloud-account:sign-in` | invoke | main.js:1024 | Email + password sign-in to Supabase; uploads local notes/to-dos | partial (checked in cloud-account.js) | secrets (password in transit, session written), network |
| `cloud-account:sign-out` | invoke | main.js:1034 | Sign out, stop the phone server, release the device, reload page | yes (no args) | secrets (session removed) |
| `cloud-account:sign-up` | invoke | main.js:1033 | Create a Supabase account | partial (checked in cloud-account.js) | secrets (password in transit), network |
| `cloud-account:status` | invoke | main.js:998 | Signed-in state, email, hosted phone URL | yes (no args) | user data (email) |
| `found-us:config` | invoke | main.js:1060 | Stub: no server list | yes (no args) | UI only |
| `found-us:save` | invoke | main.js:1061 | "How did you find us" answer -> Supabase events | partial (size cap) | network (Supabase) |
| `get-stored-user` | invoke | main.js:973 | Email of the local account | yes (no args) | user data (email) |
| `jarvis-cloud-device-key-clear` | invoke | main.js:1046 | Stub (no device key in this build) | yes (no args) | UI only |
| `jarvis-cloud-device-key-get` | invoke | main.js:1044 | Stub: returns null key + machine id | yes (no args) | user data (machine id) |
| `jarvis-cloud-device-key-save` | invoke | main.js:1045 | Stub | yes (args ignored) | UI only |
| `jarvis-cloud-supabase-config` | invoke | main.js:997 | Supabase URL + publishable key, or the local-data server address | yes (no args) | secrets (local-data per-launch key when signed out) |
| `jarvis-cloud-token` | invoke | main.js:992 | Supabase access token (signed in) or the local-data token | yes (no args) | reads secrets (session JWT) |
| `language:get` | invoke | main.js:1070 | Language mode auto / en / bn | yes (no args) | UI only |
| `language:set` | invoke | main.js:1073 | Set the language; hangs up voice and reloads the page | yes (enum) | settings |
| `license-passed` | invoke | main.js:858 | Renderer says the access gate passed; records an app_open event | yes (only a flag is read) | network (Supabase events) |
| `onboarding:step` | invoke | main.js:1058 | Onboarding step -> Supabase events | partial (size cap) | network (Supabase) |
| `payment-claim-status` | invoke | main.js:1053 | Status of a manual payment claim | yes (no args) | network (Supabase) |
| `payment-claim-submit` | invoke | main.js:1054 | Submit a payment claim (proof upload) | partial (checked in billing.js) | network (Supabase) |
| `phone-link:info` | invoke | main.js:1009 | Start the LAN phone server; return phone URLs + QR image | yes (no args) | starts a LAN listener |
| `phone:devices` | invoke | main.js:1001 | Phones that receive push notifications | yes (no args) | network (Supabase), user data |
| `phone:revoke` | invoke | main.js:1002 | Remove one phone's push subscription | yes (channel-checks.js phoneId: id string, 200 chars, safe characters) | network (Supabase) |
| `plan-menu` | invoke | main.js:1050 | Plan list from app_config | yes (no args) | UI only |
| `polar-checkout` | invoke | main.js:1051 | Stub: checkout unavailable | yes (no args) | UI only |
| `report-character` | invoke | main.js:1062 | Chosen character -> Supabase events | partial (size cap) | network (Supabase) |
| `save-lead` | invoke | main.js:1057 | Onboarding contact form -> Supabase events | partial (size cap 4000 chars in events.js) | network (Supabase), user data |
| `subscription-portal` | invoke | main.js:1052 | Stub: not configured | yes (no args) | UI only |
| `support-contact` | invoke | main.js:1064 | Support email / WhatsApp from app_config | yes (no args) | UI only |

### Provider keys (10)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `get-gemini-token` | invoke | main.js:961 | Placeholder Gemini key (real key swapped in by main on the way out) | yes (no args) | uses secrets (never returns the real key) |
| `get-gemini-token-backup` | invoke | main.js:962 | Placeholder backup Gemini key | yes (no args) | uses secrets (placeholder only) |
| `get-openrouter-models` | invoke | main/ipc/system-handlers.js:128 | Model list from OpenRouter using the stored key | yes (no args) | uses secrets, network (OpenRouter) |
| `get-openrouter-token` | invoke | main.js:967 | Placeholder OpenRouter key | yes (no args) | uses secrets (placeholder only) |
| `register-vertex-token` | invoke | main.js:969 | Hold a Vertex bearer token in memory for the Gemini sockets | yes (channel-checks.js keyText) | writes secrets (memory only) |
| `save-gemini-token` | invoke | main.js:963 | Save the Gemini key (a placeholder echo is ignored) | yes (channel-checks.js keyText: string or { key }, 4096 chars, no line breaks; placeholder echo ignored) | writes secrets (secret_key.json) |
| `save-gemini-token-backup` | invoke | main.js:964 | Save the backup Gemini key | yes (channel-checks.js keyText) | writes secrets |
| `save-groq-token` | invoke | main.js:965 | Save the Groq key | yes (channel-checks.js keyText) | writes secrets (groq_key.json) |
| `save-openai-token` | invoke | main.js:966 | Save the OpenAI key | yes (channel-checks.js keyText) | writes secrets (openai_key.json) |
| `save-openrouter-token` | invoke | main.js:968 | Save the OpenRouter key | yes (channel-checks.js keyText; placeholder echo ignored) | writes secrets (openrouter_key.json) |

### Voice engine (voice-beta) (28)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `voice-beta:approve-answer` | invoke | main/ipc/voice-beta-handlers.js:56 | The user's Allow / Decline for an approval banner | yes (id must be one main is holding; single use) | AUTHORISES A COMMAND (see boundaries doc) |
| `voice-beta:check-provider` | invoke | main/ipc/voice-beta-handlers.js:41 | Test a provider key / Ollama URL by listing models | yes (channel-checks.js VOICE_BETA: strings capped; provider enum, key cleaned and Ollama URL cleaned in the manager) | uses secrets, network (provider or LAN Ollama) |
| `voice-beta:forget-session` | invoke | main/ipc/voice-beta-handlers.js:53 | Delete a saved engine session transcript | yes (channel-checks.js VOICE_BETA: id string; id pattern in the manager) | deletes user data |
| `voice-beta:get-config` | invoke | main/ipc/voice-beta-handlers.js:38 | Engine settings with key hints only (set + last 4) | yes (no args) | uses secrets (hints only) |
| `voice-beta:hangup` | invoke | main/ipc/voice-beta-handlers.js:50 | End the voice session | yes (no args) | UI only |
| `voice-beta:leave` | invoke | main/ipc/voice-beta-handlers.js:51 | Leave the session, keep the engine warm | yes (no args) | UI only |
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
| `voice-beta:visual-warm` | invoke | main/ipc/voice-beta-handlers.js:76 | Warm the visual brain | yes (channel-checks.js VOICE_BETA: strings capped) | starts a process |
| `voice-beta:web-search` | invoke | main/ipc/voice-beta-handlers.js:46 | Web search on the session's provider | yes (channel-checks.js VOICE_BETA: query string 4000 chars; cleaned in the manager) | uses secrets, network |
| `voice-beta:work-close` | invoke | main/ipc/voice-beta-handlers.js:65 | Close a desk | partial (desk id) | UI only |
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
| `fetch-dashboard-data` | invoke | main.js:1112 | News + weather through Gemini with the stored key | yes (channel-checks.js dashboardTopics: up to 50 topics of 100 chars, or one 2000-char string) | uses secrets, network (Google) |
| `get-detailed-system-info` | invoke | main/ipc/system-handlers.js:676 | CPU, memory, GPU, OS, network, battery (systeminformation) | yes (no args) | user data (machine facts) |
| `get-processes` | invoke | main/ipc/system-handlers.js:721 | Top processes by CPU | yes (no args) | user data (process list) |
| `http-fetch` | invoke | main/ipc/system-handlers.js:671 | Fetch a public https URL (GET / HEAD) through safe-fetch.js | yes (public addresses only, header allowlist, 5 MB, redirects re-checked) | network |
| `kill-process` | invoke | main/ipc/system-handlers.js:735 | End a process by PID | yes (process-policy.js: own, system and security processes refused) | runs commands (process kill) |
| `pick-and-read-files` | invoke | main/ipc/system-handlers.js:582 | Native file picker, returns the chosen files' contents | yes (user picks) | reads files |
| `read-file-content` | invoke | main/ipc/system-handlers.js:481 | Read a file as text (PDF / DOCX / XLSX parsed in main) | yes (fs-policy, 25 MB cap) | reads files |
| `save-image` | invoke | main/ipc/system-handlers.js:416 | Save a base64 image to Downloads | yes (channel-checks.js imageArgs: base64 that decodes to a real PNG / JPEG / GIF / WebP, 30 MB cap; saved with that extension) | writes files (Downloads) |
| `search-files-content` | invoke | main/ipc/system-handlers.js:397 | Literal text search in files under the read policy | yes (literal query <= 200 chars, caps, fs-policy) | reads files |
| `send-notification` | invoke | main/ipc/system-handlers.js:643 | Desktop notification | yes (channel-checks.js notificationArgs: strings, title cut to 256 and body to 4000; icon path checked by fs-policy) | UI only |
| `system-cancel-command` | invoke | main/ipc/system-handlers.js:316 | Cancel a running command by id | yes (channel-checks.js cancelArgs: command id pattern) | runs commands (cancel) |
| `system-exec-command` | invoke | main/ipc/system-handlers.js:228 | Run a PowerShell / shell command (Classic lane os_exec) | partial (channel-checks.js execArgs: command string 32000 chars, id pattern, timeout number; then the command-policy.js deny list and the working-folder check; no approval dialog) | RUNS COMMANDS |
| `system-fs-op` | invoke | main/ipc/system-handlers.js:153 | Read / write / list / rename / delete files under fs-policy.js | yes (operation set + fs-policy read and write roots, size caps) | writes files, reads files |
| `system-open` | invoke | main/ipc/system-handlers.js:212 | Open an https URL or an existing non-executable file / folder | yes (checkOpenTarget + fs-policy) | opens external app |
| `visual-hub-capture` | invoke | main/ipc/system-handlers.js:434 | Screenshot a rectangle of the calling window | yes (channel-checks.js captureRect: four finite numbers in range) | screen capture (own window) |
| `visual-hub-capture-page` | invoke | main/ipc/system-handlers.js:463 | Render model-written HTML offscreen (no network) and save a PNG | yes (channel-checks.js capturePageArgs: html 1.5 MB, numbers, title; isolated partition; sizes clamped in the service) | writes files |
| `web-search` | invoke | main/ipc/system-handlers.js:333 | Gemini google-search grounded answer with the stored Gemini key | yes (channel-checks.js webSearchArgs: query 1-2000 chars) | uses secrets, network (Google) |

### Desktop and input control (25)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `computer:configure` | invoke | main/ipc/computer-handlers.js:60 | Set the sidecar route (BYOK, or base URL + key) | yes (validate.js: URL, key cap, no CR/LF) | writes secrets (memory only) |
| `computer:result` | invoke | main/ipc/computer-handlers.js:64 | Result of a screen task | yes (validate.js) | UI only |
| `computer:run` | invoke | main/ipc/computer-handlers.js:62 | Start a screen-control task | yes (validate.js: task <= 16 000 chars, numbers, booleans) | INPUT CONTROL (autonomous), screenshots leave the PC |
| `computer:status` | invoke | main/ipc/computer-handlers.js:61 | Sidecar status | yes (no args) | UI only |
| `computer:stop` | invoke | main/ipc/computer-handlers.js:63 | Stop the running screen task | yes (validate.js) | input control (stop) |
| `desktop-get-active-window` | invoke | services/desktop-manager.js:501 | Title / process of the active window | yes (no args) | user data (window titles) |
| `desktop-get-screen-size` | invoke | services/desktop-manager.js:487 | Screen size | yes (no args) | UI only |
| `desktop-list-windows` | invoke | services/desktop-manager.js:571 | List open windows | yes (no args) | user data (window titles) |
| `desktop-mouse-click` | invoke | services/desktop-manager.js:370 | Click at a position | yes (channel-checks.js desktop.click: coordinates in range, x and y together, button enum, boolean) | input control |
| `desktop-mouse-drag` | invoke | services/desktop-manager.js:405 | Drag between two points | yes (channel-checks.js desktop.drag: four coordinates in range, button enum) | input control |
| `desktop-mouse-move` | invoke | services/desktop-manager.js:341 | Move the mouse | yes (channel-checks.js desktop.move: coordinates in range, boolean) | input control |
| `desktop-mouse-toggle` | invoke | services/desktop-manager.js:439 | Mouse button down / up | yes (channel-checks.js desktop.toggle: boolean, button enum) | input control |
| `desktop-open-application` | invoke | services/desktop-manager.js:619 | Open an app by name (fixed map, .exe / Start Menu lookup, no shell) | yes (checkAppName: metacharacters and UNC refused) | starts a process |
| `desktop-screenshot` | invoke | services/desktop-manager.js:256 | Full-screen screenshot returned to the renderer | partial (options object, defaults applied) | SCREEN CAPTURE |
| `desktop-scroll` | invoke | services/desktop-manager.js:455 | Scroll | yes (channel-checks.js desktop.scroll: direction up / down, amount 1-100, optional point) | input control |
| `gesture:get-state` | invoke | services/gesture-control.js:362 | Hand-gesture control state | yes (no args) | UI only |
| `gesture:hud` | send | services/gesture-control.js:377 | HUD sends pointer / click gestures (HUD only) | partial (sender check; message handled in _onHud) | INPUT CONTROL |
| `gesture:hud-init` | invoke | services/gesture-control.js:372 | HUD window asks for its setup (HUD only) | yes (sender check) | UI only |
| `gesture:set-prefs` | invoke | services/gesture-control.js:365 | Gesture preferences | yes (sanitizePrefs) | settings |
| `gesture:start` | invoke | services/gesture-control.js:363 | Start gesture control (camera HUD window) | yes (no args) | input control (camera-driven mouse) |
| `gesture:stop` | invoke | services/gesture-control.js:364 | Stop gesture control | yes (no args) | UI only |
| `keyboard-press` | invoke | main/ipc/whatsapp-handlers.js:122 | Press a key or shortcut | yes (parseKeyCombo allowlist) | input control |
| `keyboard-type` | invoke | main/ipc/whatsapp-handlers.js:169 | Type text into the focused window | yes (validate.js: string cap, boolean) | input control |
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
| `memory:append-turns` | invoke | main/ipc/memory-handlers.js:51 | Store conversation turns (secrets redacted by memory/secrets.js) | partial (normalised in the service) | writes user data (memory.db) |
| `memory:backup` | invoke | main/ipc/memory-handlers.js:85 | Make a database backup now | yes (no args) | writes files (userData) |
| `memory:character-event` | invoke | main/ipc/memory-handlers.js:108 | Record a character event | partial (in service) | writes user data |
| `memory:character-events` | invoke | main/ipc/memory-handlers.js:109 | List character events | partial (in service) | reads user data |
| `memory:context` | invoke | main/ipc/memory-handlers.js:69 | Memory block for the system prompt | partial (in service) | reads user data |
| `memory:detail` | invoke | main/ipc/memory-handlers.js:74 | One memory with evidence | partial (id coerced to number) | reads user data |
| `memory:entities` | invoke | main/ipc/memory-handlers.js | People, projects, places and things memories are linked to, with counts (`{kind?, limit?}`) | partial | reads user data |
| `memory:entity` | invoke | main/ipc/memory-handlers.js | Memories linked to one entity (`{id? \| name?, includePast?, limit?}`) | partial | reads user data |
| `memory:due` | invoke | main/ipc/memory-handlers.js:70 | Intentions that are due | partial (in service) | reads user data |
| `memory:embed-model` | invoke | main/ipc/memory-handlers.js:62 | Choose the Ollama embedding model | partial (in service) | settings |
| `memory:embed-reindex` | invoke | main/ipc/memory-handlers.js:63 | Re-embed all memories | yes (no args) | memory text goes to the user's Ollama |
| `memory:export` | invoke | main/ipc/memory-handlers.js:86 | Export memory to a JSON file the user picks (save dialog in main) | yes (path from a native dialog) | writes files (user-chosen) |
| `memory:follow-up` | invoke | main/ipc/memory-handlers.js:59 | Add a follow-up intention | partial (in service) | writes user data |
| `memory:forget` | invoke | main/ipc/memory-handlers.js:77 | Forget one memory (soft or hard) | yes (number + boolean) | deletes user data |
| `memory:forget-query` | invoke | main/ipc/memory-handlers.js:58 | Forget memories matching a query | partial (in service) | deletes user data |
| `memory:import` | invoke | main/ipc/memory-handlers.js:97 | Import memory from a JSON file the user picks | yes (path from a native dialog; versioned format) | reads files, writes user data |
| `memory:intention-add` | invoke | main/ipc/memory-handlers.js:79 | Add an intention | partial (in service) | writes user data |
| `memory:intention-resolve` | invoke | main/ipc/memory-handlers.js:80 | Resolve an intention | partial (id coerced; status checked in service) | writes user data |
| `memory:intentions` | invoke | main/ipc/memory-handlers.js:78 | List intentions | partial (in service) | reads user data |
| `memory:list` | invoke | main/ipc/memory-handlers.js:73 | List memories | partial (in service) | reads user data |
| `memory:llm-ready` | invoke | main/ipc/memory-handlers.js:112 | Renderer offers its model for memory jobs (consolidation) | yes (boolean) | memory text goes to the renderer's model provider |
| `memory:llm-reply` | invoke | main/ipc/memory-handlers.js:121 | Renderer's answer to a memory:llm-request | partial (id matched by LlmRelay) | writes user data (derived memories) |
| `memory:pin` | invoke | main/ipc/memory-handlers.js:76 | Pin / unpin a memory | yes (number + boolean) | writes user data |
| `memory:recall` | invoke | main/ipc/memory-handlers.js:61 | Hybrid recall (FTS5 + optional embeddings) | partial (in service) | reads user data; query text goes to the user's Ollama |
| `memory:recall-finish` | invoke | main/ipc/memory-handlers.js:67 | Mark a recall as used | partial (in service) | writes user data |
| `memory:recall-pack` | invoke | main/ipc/memory-handlers.js:66 | Build a recall pack for the model | partial (in service) | reads user data |
| `memory:recall-usage` | invoke | main/ipc/memory-handlers.js:68 | Recall statistics | partial (in service) | reads user data |
| `memory:remember` | invoke | main/ipc/memory-handlers.js:57 | Save one memory with provenance | partial (in service) | writes user data |
| `memory:session-ended` | invoke | main/ipc/memory-handlers.js:52 | Close a session; queue consolidation | partial (in service) | writes user data |
| `memory:session-turns` | invoke | main/ipc/memory-handlers.js:82 | Turns of one session (verbatim conversation) | partial (key coerced to string) | reads user data (conversation) |
| `memory:sessions` | invoke | main/ipc/memory-handlers.js:81 | List sessions | partial (in service) | reads user data |
| `memory:set-busy` | invoke | main/ipc/memory-handlers.js:54 | Pause background jobs while voice is live | yes (boolean) | UI only |
| `memory:set-digest` | invoke | main/ipc/memory-handlers.js:84 | Turn the digest on / off | yes (boolean) | settings |
| `memory:set-paused` | invoke | main/ipc/memory-handlers.js:83 | Pause memory | yes (boolean) | settings |
| `memory:status` | invoke | main/ipc/memory-handlers.js:48 | Memory store status | yes (no args) | UI only |
| `memory:update` | invoke | main/ipc/memory-handlers.js:75 | Edit a memory | partial (id coerced; patch checked in service) | writes user data |

### File memory (Markdown notes) (10)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `file-memory:agent` | invoke | main/ipc/file-memory-handlers.js:75 | Memory folder + prompt section for the engine brain | yes | reads user data (path) |
| `file-memory:card` | invoke | main/ipc/file-memory-handlers.js:70 | Memory index card for the prompt | yes | reads user data |
| `file-memory:delete` | invoke | main/ipc/file-memory-handlers.js:107 | Delete one note | yes | deletes user data |
| `file-memory:grep` | invoke | main/ipc/file-memory-handlers.js:92 | Search the memory folder | yes (pattern cap + catastrophic-regex check) | reads user data |
| `file-memory:list` | invoke | main/ipc/file-memory-handlers.js:104 | List memory notes | yes | reads user data |
| `file-memory:open-folder` | invoke | main/ipc/file-memory-handlers.js:108 | Open the memory folder in Explorer | yes (no args) | opens external app |
| `file-memory:read` | invoke | main/ipc/file-memory-handlers.js:105 | Read one note | yes (path cap, store confinement) | reads user data |
| `file-memory:save` | invoke | main/ipc/file-memory-handlers.js:106 | Save one note (<= 64 KB) | yes | writes files (memory folder) |
| `file-memory:status` | invoke | main/ipc/file-memory-handlers.js:66 | File memory status | yes (validate.js objectArg) | UI only |
| `file-memory:tool` | invoke | main/ipc/file-memory-handlers.js:78 | Anthropic memory-tool commands (view / create / str_replace / insert / delete / rename) | yes (caps; paths confined by file-memory/store.js: virtual root, realpath) | writes files (memory folder) |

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
| `visual-memory:status` | invoke | main/ipc/visual-memory-handlers.js:89 | Photo memory status | yes | UI only |
| `visual-memory:thumb` | invoke | main/ipc/visual-memory-handlers.js:93 | Thumbnail of one photo | yes (path cap, side clamp) | reads user data (images) |
| `visual-memory:update` | invoke | main/ipc/visual-memory-handlers.js:103 | Edit a photo memory's text | yes (caps) | writes user data |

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
| `clear-history` | invoke | main.js:896 | Delete history.json | yes (no args) | writes files (userData) |
| `get-auto-update-enabled` | invoke | main.js:913 | Read the auto-update switch (updates are stubbed) | yes (no args) | UI only |
| `get-custom-models` | invoke | main.js:902 | Read custom_models.json | yes (no args) | UI only |
| `get-prefer-direct-gemini` | invoke | main.js:906 | Read a boolean preference | yes (no args) | UI only |
| `get-sub-agent-config` | invoke | main.js:903 | Read sub_agent_config.json | yes (no args) | UI only |
| `get-voice-assistant-mode` | invoke | main.js:908 | Read the voice mode | yes (no args) | UI only |
| `get-voice-provider` | invoke | main.js:911 | Read the voice provider preference | yes (no args) | UI only |
| `get-wake-word-enabled` | invoke | main.js:915 | Read the wake word switch | yes (no args) | UI only |
| `load-chats` | invoke | main.js:904 | Read chats.json (chat-store.js) | yes (no args) | user data (conversations) |
| `load-contacts` | invoke | main.js:898 | Read contacts.json | yes (no args) | user data (contacts) |
| `load-dashboard-settings` | invoke | main.js:894 | Read dashboard_settings.json | yes (no args) | UI only |
| `load-history` | invoke | main.js:895 | Read history.json (Classic chat history) | yes (no args) | user data (conversation) |
| `load-history-settings` | invoke | main.js:897 | Read history_settings.json | yes (no args) | UI only |
| `load-imported-folders` | invoke | main.js:901 | Read imported_folders.json | yes (no args) | user data (paths) |
| `load-memories` | invoke | main.js:892 | Read legacy memories.json | yes (no args) | user data |
| `load-notes` | invoke | main.js:899 | Read legacy notes.json | yes (no args) | user data |
| `load-tasks` | invoke | main.js:900 | Read legacy tasks.json | yes (no args) | user data |
| `load-user-profile` | invoke | main.js:893 | Read user_profile.json | yes (no args) | user data |
| `notify:get-settings` | invoke | main.js:1283 | Quiet hours and alert settings | yes (no args) | UI only |
| `notify:recent` | invoke | main.js:1003 | Recent notifications | yes (no args) | user data |
| `notify:set-settings` | invoke | main.js:1284 | Change quiet hours and alert settings | yes (validatePartial in notify-center.js) | settings |
| `save-auto-update-enabled` | invoke | main.js:914 | Write the auto-update switch | yes (coerced to boolean) | settings |
| `save-chats` | invoke | main.js:905 | Write chats.json | partial (must be an array) | writes files (userData) |
| `save-contacts` | invoke | main.js:898 | Write contacts.json | yes (channel-checks.js JSON_STORES: array, 20000 items, 5 MB, no prototype keys) | writes files (userData) |
| `save-custom-models` | invoke | main.js:902 | Write custom_models.json | yes (channel-checks.js JSON_STORES: object, 1 MB, no prototype keys) | writes files (userData) |
| `save-dashboard-settings` | invoke | main.js:894 | Write dashboard_settings.json | yes (channel-checks.js JSON_STORES: object, 200 KB, no prototype keys) | writes files (userData) |
| `save-history` | invoke | main.js:895 | Write history.json | yes (channel-checks.js JSON_STORES: array, 10000 items, 25 MB, no prototype keys) | writes files (userData) |
| `save-history-settings` | invoke | main.js:897 | Write history_settings.json | yes (channel-checks.js JSON_STORES: object, 50 KB, no prototype keys) | writes files (userData) |
| `save-imported-folders` | invoke | main.js:901 | Write imported_folders.json; entries become READ / OPEN roots for fs-policy | yes (channel-checks.js JSON_STORES: up to 200 absolute local paths or { path, name }; fs-policy still drops drive roots and system folders on read) | writes files; widens file-read scope |
| `save-memories` | invoke | main.js:892 | Write legacy memories.json | yes (channel-checks.js JSON_STORES: array, 50000 items, 10 MB, no prototype keys) | writes files (userData) |
| `save-notes` | invoke | main.js:899 | Write legacy notes.json | yes (channel-checks.js JSON_STORES: array, 50000 items, 20 MB, no prototype keys) | writes files (userData) |
| `save-prefer-direct-gemini` | invoke | main.js:907 | Write a boolean preference | yes (coerced to boolean) | settings |
| `save-sub-agent-config` | invoke | main.js:903 | Write sub_agent_config.json | yes (channel-checks.js JSON_STORES: object, 20 KB, no prototype keys) | writes files (userData) |
| `save-tasks` | invoke | main.js:900 | Write legacy tasks.json | yes (channel-checks.js JSON_STORES: array, 50000 items, 10 MB, no prototype keys) | writes files (userData) |
| `save-user-profile` | invoke | main.js:893 | Write user_profile.json | yes (channel-checks.js JSON_STORES: object, 500 KB, no prototype keys) | writes files (userData) |
| `save-voice-assistant-mode` | invoke | main.js:910 | Write the voice mode | yes (channel-checks.js settingWord: 40-char word) | settings |
| `save-voice-provider` | invoke | main.js:912 | Write the voice provider preference | yes (channel-checks.js settingWord: 40-char word) | settings |
| `security:recent` | invoke | main.js:1008 | Last entries of security.log | yes (count clamped to 1-500) | user data (security log) |
| `set-wake-word-enabled` | invoke | main.js:916 | Turn the wake word on / off (starts or stops wake_word_bg.py) | yes (coerced to boolean) | starts a process (microphone listener) |
| `set-wake-word-name` | invoke | main.js:923 | Set the extra wake name; restarts the listener | yes (channel-checks.js wakeName: 200 chars, no control characters; letters-only filter at spawn) | starts a process |
| `sidecars:status` | invoke | main.js:1004 | Supervisor status of the voice engine and computer sidecar | yes (no args) | UI only |
| `system:metrics` | invoke | main.js (`services/system-metrics.js`) | Command centre telemetry: CPU, memory, home-drive space, battery, online or not, the Jarvis app's own CPU and memory, the focused app's name (never a title; nothing for a private window). GPU load is always null (no source) | yes (no args) | UI only |

### Paths, vault, bootstrap files (8)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `get-documents-path` | invoke | main.js:931 | Documents folder path | yes (no args) | user data (path) |
| `get-jarvis-data-path` | invoke | main.js:933 | Documents/Jarvis Data path | yes (no args) | user data (path) |
| `get-notes-path` | invoke | main.js:932 | Documents/Jarvis Data path | yes (no args) | user data (path) |
| `initialize-vault` | invoke | main.js:934 | Create the Jarvis Data folders | yes (no args) | writes files (Documents) |
| `open-vault-folder` | invoke | main.js:935 | Open Jarvis Data in Explorer | yes (no args) | opens external app |
| `pick-folder` | invoke | main.js:936 | Native folder picker | yes (user picks) | user data (path) |
| `read-bootstrap-files` | invoke | main.js:942 | Read SOUL.md, MEMORY.md, USER.md | yes (no args) | user data (persona, memory) |
| `write-bootstrap-file` | invoke | main.js:946 | Write SOUL.md / MEMORY.md / USER.md | yes (channel-checks.js bootstrapFile: strings, 2 MB content cap; basename + 3-name allowlist) | writes files (Documents); persistent prompt content |

### App, windows, updates, feeds (29)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `check-for-updates` | invoke | main.js:1128 | Stub: no update feed | yes (no args) | UI only |
| `close-info-panel` | invoke | main.js:876 | Close one or all info panels | yes (id lookup) | UI only |
| `close-window` | invoke | main.js:856 | Close the calling window | yes (no args) | UI only |
| `download-update` | invoke | main.js:1129 | Stub: no update feed | yes (no args) | UI only |
| `get-app-version` | invoke | main.js:845 | App version | yes (no args) | UI only |
| `get-info-panel-data` | invoke | main.js:872 | Data of one info panel | yes (id lookup) | UI only |
| `install-update` | invoke | main.js:1130 | Stub: no update feed | yes (no args) | UI only |
| `mcp-add` | invoke | main.js:1109 | Stub: MCP unavailable | yes (args ignored) | UI only |
| `mcp-list` | invoke | main.js:1108 | Stub: MCP unavailable | yes (no args) | UI only |
| `mcp-remove` | invoke | main.js:1110 | Stub: MCP unavailable | yes (args ignored) | UI only |
| `mcp-test` | invoke | main.js:1111 | Stub: MCP unavailable | yes (args ignored) | UI only |
| `minimize-window` | invoke | main.js:857 | Minimize the calling window | yes (no args) | UI only |
| `onboarding:machine-scan` | invoke | main/ipc/onboarding-handlers.js:52 | Host name, user name, OS, CPU, RAM, displays for onboarding | yes (no args) | user data (machine facts) |
| `open-external-link` | invoke | main.js:846 | Open an https: / mailto: link in the system browser | yes (URL parse, scheme allowlist) | opens external app |
| `open-info-panel` | invoke | main.js:865 | Open / update an info panel window with Markdown data | yes (channel-checks.js infoPanelArgs: panelId required, 200 chars; whole object 2 MB, no prototype keys) | UI only |
| `open-neural-browser` | invoke | main.js:864 | Open the in-app browser window (app page with #url=...) | yes (channel-checks.js browserUrl: http(s) URL without credentials, or nothing) | UI only |
| `play-youtube-video` | invoke | main.js:882 | Play a YouTube video by id | yes (11-char id regex) | opens external app |
| `startup:get-launch` | invoke | main.js:887 | Whether this was a quiet (login) launch | yes (no args) | UI only |
| `startup:get-state` | invoke | services/launch-at-login.js:129 | "Start with Windows" state | yes (no args) | UI only |
| `startup:set-enabled` | invoke | services/launch-at-login.js:130 | Turn "Start with Windows" on or off | yes (boolean only) | OS setting (login item / Run key) |
| `startup:used` | send + invoke | main.js:889, main.js:888 | Mark the quiet launch as used (handle + on) | yes (no args) | UI only |
| `tutorial-video:info` | invoke | main/ipc/tutorial-handlers.js:37 | Whether a bundled tutorial video exists | yes (id from a fixed map) | UI only |
| `tutorial-video:open-external` | invoke | main/ipc/tutorial-handlers.js:48 | Open a bundled tutorial video in the system player | yes (id from a fixed map) | opens external app |
| `ui:get` | invoke | main.js:1085 | Which interface is in use (classic / next) and whether the new one is built | yes (no args) | UI only |
| `ui:set` | invoke | main.js:1086 | Switch between the classic and the new interface; saved, then the main window reloads | yes (enum classic / next) | settings (reloads the page) |
| `weather:get` | invoke | main/ipc/weather-handlers.js:40 | Weather from MET Norway for a lat / lon | yes (validate.js ranges) | network (api.met.no; location leaves the PC) |
| `window-control` | invoke | main/ipc/system-handlers.js:692 | Minimize / maximize / close / fullscreen the focused window | yes (channel-checks.js windowAction: action enum) | UI only |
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
| `memory:event`, `memory:llm-request` | `main/ipc/memory-handlers.js` | Memory changed; a memory job asking the renderer's model (carries memory text) |
| `file-memory:changed`, `visual-memory:face-changed` | their handler files | Change notices |
| `awareness:event`, `facelock:event`, `ptt:event`, `ptt:state` | their services | Activity, lock and push-to-talk state |
| `presence:*` (`state`, `snapshot`, `frame`, `command`, `ghost`, `host-config`, `visible`, `wallpaper-*`), `gesture:to-hud` | `services/desktop-presence.js`, `services/gesture-control.js` | Overlay / HUD state |
| `info-panel-updated`, `main-window-close`, `startup:launch`, `wake-word-detected`, `update-status` | `main.js` | Window and launch notices; wake word text |
