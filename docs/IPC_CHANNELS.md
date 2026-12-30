# IPC Channels

Every channel the renderer may call, taken from the code on 3 Dec 2026.

- **Source of truth:** the allowlist in `electron/preload.js` (`CALLABLE`, between the `@generated-ipc-allowlist` markers). `node tools/check-ipc.js` compares it with the registered handlers; the count at the last recount is under "Totals" below.
- **How this file was made:** a script mapped each allowlisted channel to the file and line that registers its handler (`ipcMain.handle`, `ipcMain.on`, main.js `handle()` and `jsonPair()`); purpose, validation and sensitivity were then filled in by reading each handler. Line numbers are those of 3 Dec 2026 and will drift.
- Related: [SYSTEM_BOUNDARIES.md](SYSTEM_BOUNDARIES.md) (boundary 1), [THREAT_MODEL.md](THREAT_MODEL.md).

## How a call is checked

| Step | Where | What it does |
|---|---|---|
| 1. Allowlist | `electron/preload.js` `isAllowed()` | `electronAPI.invoke(channel)` and `electronAPI.send(channel)` reject any channel that is not in the one shared set of 422 names (22 Dec 2026). **One set serves both invoke and send.** |
| 2. Sender gate | `electron/main.js` lines 36-69 (wraps `ipcMain.handle` and `ipcMain.on` before any handler registers) | The message is served only if it comes from the **top frame** of a page whose origin is exactly the local page server (`services/url-guard.js` `isAppUrl`). Otherwise the handler throws `Not allowed from this page.` and `ipc_refused` goes to `security.log`. |
| 3. Per-handler checks | each handler | Argument validation (table below). Some handlers add a window check: Face Lock and face enrol / rename / forget accept only the main window; presence and gesture `send` channels accept only their own overlay / HUD / main window. |

Things the allowlist does **not** do:

- `electronAPI.on(channel, cb)` (main → renderer events) is filtered by a second list in `electron/preload.js` (`EVENTS`, written in double quotes so the text parsers do not count it as callable channels): only the event channels the renderer subscribes to (the `EventMap` in `src/renderer/types/ipc.ts` plus a few locally typed listeners). Any other name is refused (logged, no-op unsubscribe). A new main → renderer event needs its name added to `EVENTS`; `tests/node/cleanroom-preload-bridge.test.js` checks every `EventMap` key is on it. Page scripts can still read every listed event main sends to that window (for example `clipboard-actions:offer` carries clipboard text, `voice-beta:approve` carries the approval id).
- `app-config:sync` is called by the preload itself with `ipcRenderer.sendSync`. It is also in the allowlist.
- The allowlist is the same for every window. Info panels, the presence overlay and the gesture HUD load the same preload and can call every channel (the sender gate passes them because they are app pages).

## Totals

| | Count |
|---|---|
| Allowlisted channels (`check-ipc.js`, 22 Dec 2026, production cleanup, worktree `NEMESIS-clean`: "allowlist 422 · handled 422 · owed 0 · unreachable 0"; 433 before the cleanup removed the channels with no caller) | 422 |
| Allowlisted channels with a row in the tables below (22 Dec 2026) | 186 distinct channels in "All channels" (counted 22 Dec 2026 by matching the first cell of each row against the preload allowlist; every row names a live channel). The other 236 (connectors, docindex, mail-calendar, meeting, routines, proactive, home, chrome, browser, workspaces, geo and others added after 3 Dec) have a handler but no row yet |
| `invoke` handler registrations (`ipcMain.handle`) | 284 (counted 3 Dec 2026; not recounted since) |
| `send` listener registrations (`ipcMain.on`) | 12 (`startup:used` has both) |
| Validation: yes / partial / no | not recounted since 14 Dec 2026 (then 247 / 46 / 0); "no" is still 0 in every row |

**Note, 19 Dec 2026 (remediation DOC01): this register is behind the code.** `node tools/check-ipc.js` at `edb84bb` (head of `main`): allowlist 296, handled 296, owed 0, unreachable 0. The 47 channels added since `c82827e` have no row below and have not been rated for validation or sensitivity: `assistant-name:get`, `assistant-name:set`, `doctor:run`, `heard:summary`, 27 `identity:*` channels (People / identity, owned by another team in the remediation wave), `memory:conversations`, `memory:review-approve`, `memory:review-dismiss`, `memory:review-drafts`, `memory:set-digest-cap`, `memory:set-review`, `notify:learned-quiet`, `quick:run`, `reminders:forget`, `reminders:kept`, `safe-mode:leave`, `safe-mode:status`, `skills-undo`, `tool-stats:summary`, `user-blocked:get`, `user-blocked:set`. The remediation wave's uncommitted working tree adds 9 more (`devices:*` for trusted devices, `local-only:get` / `local-only:set`; 305 / 305 on 19 Dec). When this note was written, the totals in this table, the shared set in step 1 above and the validation counts were those of 14 Dec. The allowlist count in step 1 and the counts in the first two rows of the totals were redone on 22 Dec 2026 (422 channels); the validation counts are still those of 14 Dec. How the count moved from 367 to 266 to 296 is in `history/MASTER_IMPLEMENTATION_STATUS.md`, section "IPC count: 367 to 266 to 296 (DOC01, 19 Dec 2026)". Rating the new channels needs a reading of each handler; it is listed there as open.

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
| `keys:show-saved`, `keys:copy-saved` | Return a saved provider key to the page, or put it on the clipboard, after the page's own confirm dialog. While People's rules are enforced they also ask the rules (action `credentials`). |
| `identity:set-enabled`, `identity:set-policy-mode` | Switch People on or off and move its rules from "log" to "enforce". Both are the Owner's alone (D8); a script in the page cannot pass them without the Owner's PIN or a live Owner proof. |

## Argument checks added on 3 Dec 2026

The 22 channels that took their payload unchecked, and the riskiest `partial` ones (anything that writes files, runs commands, opens URLs, takes paths or sends network requests), now check their argument with `electron/main/ipc/channel-checks.js` (built on `validate.js`) before any service runs. Caps were set from what the vendor bundle (`dist-src/*.deob.js`) and `src/renderer/` really send, so valid calls are unchanged. A refused call answers in the channel's usual shape (`{ success: false, error: 'invalid_input', field, code }`, `{ ok: false, code: 'bad_request' }` for voice-beta, `{ error }` for the system channels) and never reaches the shell, disk, robotjs or the network.

| Where | Channels |
|---|---|
| `main.js` (`checked()` wrapper) | the `jsonPair` `save-user-profile` store, `phone:revoke`, the two `save-*-token` channels, `set-wake-word-name`, `open-info-panel` |
| `main/ipc/system-handlers.js` | `clipboard-write`, `send-notification`, `visual-hub-capture`, `visual-hub-capture-page` |
| `main/ipc/voice-beta-handlers.js` | every `voice-beta:*` channel (plain object, no prototype keys); type and size caps on `start`, `work-task`, `web-search`, `check-provider`, `ollama-models`, `stage-files`, `visual-run`, `world-run`, `soul-think` |

Tests: `tests/node/ipc-channel-checks.test.js` (each check, with the payloads the renderer sends) and `tests/node/ipc-checked-handlers.test.js` (the wired handlers refuse without touching the service).

The two argument-order defects listed here before (`phone:revoke` read the id from the event, `security:recent` read the count from the event) were already fixed in `main.js`: both handlers now take the renderer's argument first.

Still `partial`: the `memory:*` channels (checked inside the memory service), `cloud-account:sign-in` / `sign-up` (checked in `cloud-account.js`), `payment-claim-submit`, `clipboard-actions:run`, `media:*`, `desktop-screenshot`, `gesture:hud`, `presence:snapshot`, `ptt:set-prefs`, `save-chats`.

## All channels

### Account, licence, cloud (40)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `access-check` | invoke | main.js:986 | Licence / access envelope from billing.js (local "lifetime BYOK" base) | yes (no args) | network (Supabase licence read) |
| `app-config:get` | invoke | main.js:1065 | Owner config for the page (payment / support flags) | yes (no args) | UI only |
| `app-config:sync` | send | main.js:1067 | Sync send used by preload at load: page config + language rule | yes (no args) | UI only |
| `auth-get-profile` | invoke | main.js:976 | Signed-in profile (email, name, avatar) or the Windows user | yes (no args) | user data (email) |
| `cloud-account:google` | invoke | main.js:1035 | Google sign-in (PKCE, loopback callback, system browser) | yes (no args) | secrets (session written), network |
| `cloud-account:google-cancel` | invoke | main.js (beside `cloud-account:google`) | Stop a Google sign-in that waits for the browser: closes the loopback callback server, the pending `cloud-account:google` answers `cancelled` | yes (no args) | none (ends a sign-in, starts nothing) |
| `cloud-account:sign-in` | invoke | main.js:1024 | Email + password sign-in to Supabase; uploads local notes/to-dos | partial (checked in cloud-account.js) | secrets (password in transit, session written), network |
| `cloud-account:sign-out` | invoke | main.js:1034 | Sign out, stop the phone server, release the device, reload page | yes (no args) | secrets (session removed) |
| `cloud-account:sign-up` | invoke | main.js:1033 | Create a Supabase account | partial (checked in cloud-account.js) | secrets (password in transit), network |
| `cloud-account:status` | invoke | main.js:998 | Signed-in state, email, hosted phone URL | yes (no args) | user data (email) |
| `legal:open` | invoke | main/ipc/privacy-handlers.js | Open the bundled privacy policy, terms or EULA in the default browser | yes (only `privacy`, `terms`, `eula`) | opens a local file |
| `data:erase-info` | invoke | main/ipc/privacy-handlers.js | What "Delete all my data" removes, the confirm word, the last erase | yes (no args) | reads paths |
| `usage-sharing:get` | invoke | services/usage-sharing.js | The "Share anonymous usage statistics" switch: `{ ok, on, chosen }`; off unless the user turned it on | yes (no args) | settings |
| `usage-sharing:set` | invoke | services/usage-sharing.js | Turn usage statistics on or off; turning on is refused while Face Lock is locked | yes (`on` boolean) | settings (with it on, `agent_run` counts go to the vendor's `events` table) |
| `data:erase-all` | invoke | main/ipc/privacy-handlers.js | Delete all my data: typed word + native confirm, Face Lock and People (`manage_people`) checked; erases at the next start | yes (confirm token) | deletes user data, restarts |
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
| `save-gemini-token` | invoke | main.js:963 | Save the Gemini key (a placeholder echo is ignored) | yes (channel-checks.js keyText: string or { key }, 4096 chars, no line breaks; placeholder echo ignored) | writes secrets (secret_key.json) |
| `save-openrouter-token` | invoke | main.js:968 | Save the OpenRouter key | yes (channel-checks.js keyText; placeholder echo ignored) | writes secrets (openrouter_key.json) |

### Voice engine (voice-beta) (29)

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `voice-beta:approve-answer` | invoke | main/ipc/voice-beta-handlers.js:56 | The user's Allow / Decline for an approval banner | yes (id must be one main is holding; single use) | AUTHORISES A COMMAND (see boundaries doc) |
| `voice-beta:check-provider` | invoke | main/ipc/voice-beta-handlers.js:41 | Test a provider key / Ollama URL by listing models | yes (channel-checks.js VOICE_BETA: strings capped; provider enum, key cleaned and Ollama URL cleaned in the manager) | uses secrets, network (provider or LAN Ollama) |
| `voice-beta:get-config` | invoke | main/ipc/voice-beta-handlers.js:38 | Engine settings with key hints only (set + last 4) | yes (no args) | uses secrets (hints only) |
| `voice-beta:hangup` | invoke | main/ipc/voice-beta-handlers.js:50 | End the voice session | yes (no args) | UI only |
| `voice-beta:live` | invoke | main/ipc/voice-beta-handlers.js:64 | Freefall F16: Live mode on / off for the running conversation (voice-beta/live.js setLive) | yes (channel-checks.js VOICE_BETA: `on` boolean; the manager refuses on without the saved switch + consent, in Local-only, or with no conversation; the engine checks again) | sends the microphone and screen video to Google while on (user's own key) |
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
| `voice-beta:turn-stop` | invoke | main/ipc/voice-beta-handlers.js | An ordinary Stop: the open questions asked for the tools the page runs are answered no (`phase` stop), until the stopped calls came back (`phase` settled) | yes (phase is one of two words) | Can only turn a question into a no; never answers yes, never starts anything |
| `voice-beta:work-task` | invoke | main/ipc/voice-beta-handlers.js:60 | Give the engine brain a PC task typed in the classic lane (work desk) | yes (channel-checks.js VOICE_BETA: strings capped; ids by regex and text clipped in the manager) | RUNS COMMANDS (brain with shell) |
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
| `pick-and-read-files` | invoke | main/ipc/system-handlers.js:582 | Native file picker (chat box): the chosen files' paths, and the bytes of pictures only (`more: true`, plan I11: also csv, tsv, xlsx, pptx, m4a, ogg) | yes (user picks) | reads files |
| `send-notification` | invoke | main/ipc/system-handlers.js:643 | Desktop notification | yes (channel-checks.js notificationArgs: strings, title cut to 256 and body to 4000; icon path checked by fs-policy) | UI only |
| `visual-hub-capture` | invoke | main/ipc/system-handlers.js:434 | Screenshot a rectangle of the calling window | yes (channel-checks.js captureRect: four finite numbers in range) | screen capture (own window) |
| `visual-hub:page` | invoke | services/hub-origin.js | SEC-03 step 3, off unless `JARVIS_HUB_ORIGIN=1` (answers `code: 'off'`): keeps a Visual Hub page in memory and answers `jarvis-hub://page/<id>` for a sandboxed frame of its own origin | yes (string, 1.5 MB; refused while locked or signed out) | memory only |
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
| `memory:set-option` | invoke | main/ipc/memory-handlers.js | Intelligence plan I1 / I2: turn one of two memory options on or off, `{name: 'stateCard' \| 'corrections', enabled}`; both are off by default | yes (name from a fixed pair, boolean) | settings |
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

### People and identity (29)

Written 19 Dec 2026 from the worktree `people-fixes` (uncommitted work on top of `edb84bb`). Handlers: `electron/main/ipc/identity-handlers.js`; the decisions are made in `electron/services/identity/service.js` (and `memory-scope.js`, `os-proof.js`). Types: `src/renderer/types/ipc.ts`. The plan and the decisions D1 to D10 are in [MULTI_USER_IDENTITY_PLAN.md](MULTI_USER_IDENTITY_PLAN.md).

Rules for every channel in this table:

- All are `invoke`. All but `identity:status` answer only the **main window**; any other window gets `{ ok: false, reason: 'forbidden' }`.
- Every payload is checked in `identity-handlers.js` (`validate.js`) before the service runs. A malformed payload gets `{ ok: false, reason: 'bad_input' }` and never counts as a PIN try. A service that throws gets `{ ok: false, reason: 'error' }`. No service at all: `{ ok: false, reason: 'unavailable' }`. Profile ids are 8 to 32 hex characters.
- Replies carry names, counts, dates, states and words. Never a face or voice print, a PIN record or a match score.
- Refusal words that many channels share: `disabled` (People is off), `prove_first` (a proof would open it), `not_allowed` (this person may not, proven or not; never said as `prove_first` to someone already proven), `owner_only` (the Owner's alone), `not_found`, `unavailable` (the store cannot be opened).
- "Manager" below means a proven person whose role, with overrides, allows `manage_people` (Owner and Admin by default). An Admin manages Family, Trusted, Custom and Guest people only (D8).

| Channel | Payload | Reply | Refusal reasons (besides the shared ones) | Who may | Sensitivity |
|---|---|---|---|---|---|
| `identity:status` | none | `{ supported, available, reason, enabled, hasOwner, biometrics, policyMode, personMemory, consentTextVersion, pinLength, osProof: { supported, available, on, reason }, state, heard: { state, name, conflict, basis }, faceReady, voiceReady, watch: { camera, everySec }, fault: '' \| 'cannot_open', keysLost }`. `state` is the typed side (the person at the screen), `heard` the spoken side. On any failure: `{ supported: false, available: false, enabled: false, hasOwner: false }` | none | any app window | the shown name of whoever is recognised now |
| `identity:profiles` | none | `{ ok, profiles, roles, actions, effects, sensitive }`. People off: `profiles: []`. Not proven: short rows `{ id, name, role, enabled, hasPin, reduced: true }`. Proven, not a manager: own full row, short rows for the others. Manager: full rows (`consent`, `consentOutdated` per kind, `faceSamples`, `voiceSamples`, `hasPin`, `overrides`, `permissions`, `needsProof` per action) | `unavailable` (with `profiles: []`) | anyone; the detail depends on proof | people's names, roles and rules |
| `identity:set-enabled` | `{ enabled: boolean, ownerName?: string <= 80, pin?: string <= 32, lockPin?: string <= 32 }` | `{ ok, status, ownerProof?: 'facelock' \| 'none' }`. The first switch-on makes the Owner with a PIN and proves them; it may answer only after the key file reached the disk (a promise). Off keeps everything stored | on: `unsupported`, `busy`, `keys_lost`, `name_needed`, `weak_pin`, `pin_needed` (with `proof: 'facelock'`: Face Lock is set up and its PIN was not given), `wrong_pin` / `locked_out` (with `attemptsLeft`, `lockoutMs`), `no_pin`, `store_fault`, `not_saved`, `interrupted`. off: `owner_only`, `prove_first` | first switch-on: whoever is at the window (plus the Face Lock PIN when Face Lock is set up). Later on: the Owner's PIN. Off: the proven Owner | WRITES SECRETS (sealed PIN record, key file) |
| `identity:set-policy-mode` | `{ mode: 'log' \| 'enforce' }` | `{ ok, status }` | `owner_only` | the proven Owner (D8) | CHANGES WHAT IS BLOCKED |
| `identity:set-biometrics` | `{ on: boolean }` | `{ ok, status }`. Off stops face and voice matching at once; profiles and rules stay | on: `prove_first`, `not_allowed` | off: anyone. On: a manager | settings (recognition) |
| `identity:profile-save` | `{ id?, name: string <= 80, nickname? <= 60, relationship? <= 60, role?: owner\|admin\|trusted\|family\|custom\|guest, language? <= 24, style? <= 300, enabled?: boolean, pin? <= 32, privateWithOthers?: boolean }` (the service then cuts name to 60, nickname and relationship to 40, language to 16, style to 200) | `{ ok, profile }`; with a new PIN it may answer only after the key file write | `name_needed`, `bad_role`, `one_owner`, `owner_only` (making or changing an Admin, changing the Owner), `not_allowed` (gives more than the giver has, or changes one's own role), `weak_pin`, `too_many` (24 people), `unsupported`, `not_saved`, `interrupted` | a manager | user data (people) |
| `identity:profile-delete` | `{ id }` | `{ ok }`. Removes the person's samples, PIN, overrides, consent records and key, and their own memory folder | `owner_stays`, `owner_only` (an Admin) | a manager | DELETES BIOMETRICS AND MEMORY |
| `identity:permission-set` | `{ profileId, action: /^[a-z_]{2,40}$/, effect: allow\|confirm\|prove\|deny\|'' }` (`''` clears the override) | `{ ok, profile }` | `bad_action`, `bad_effect`, `owner_only` (on an Owner or Admin, or any sensitive kind), `owner_keeps` (`change_permissions` or `manage_people` on the Owner), `not_allowed` (looser than the giver's own) | a proven person allowed `change_permissions` | CHANGES WHAT A PERSON MAY DO |
| `identity:consent-set` | `{ profileId, modality: face\|voice\|memory, granted: boolean, textVersion?: string <= 24 }` | `{ ok, profile }`. A no deletes that kind's samples at once and replaces the person's key in the background | `bad_modality`, `old_consent_text` (a yes to a wording that is not the current one), `not_allowed`, `owner_only` | yes: for an Owner or Admin the Owner or that person proven; for anyone else a manager. No: that person proven, a manager, or anyone when the person has no PIN | writes user data; deletes biometrics |
| `identity:face-enroll` | `{ profileId, templates: <= 12 vectors (the 128-number face prints from the page's guided scan), condition?: string <= 40 }` | `{ ok, profile }` | `disabled` (People or recognition off), `unsupported` (no protected secret store), `consent_needed`, `bad_input`, `incoherent` (the samples are not one face), `already_enrolled` (the face matches someone else), `not_allowed`, `owner_only`, `not_saved` | for an Owner or Admin the Owner or that person proven; else a manager who does not give the person more than they have | WRITES BIOMETRICS (sealed) |
| `identity:biometric-clear` | `{ profileId, modality: face\|voice }` | `{ ok, profile }`. Consent stays; a live PIN proof and the session stay | `bad_modality`, `not_allowed`, `owner_only` | the person proven (their own); else as `face-enroll` | deletes biometrics |
| `identity:pin-set` | `{ profileId, pin: string <= 32, currentPin?: string <= 32 }` | `{ ok, profile }` | `weak_pin`, `pin_needed` (one's own PIN without `currentPin`), `wrong_pin`, `locked_out`, `no_pin`, `keys_lost`, `store_fault`, `not_saved`, `interrupted`, `not_allowed`, `owner_only` | one's own: proven, with the current PIN. Someone else's: a manager, within D8 | WRITES SECRETS (sealed PIN record) |
| `identity:authenticate` | `{ profileId, pin }` (`currentPin` is not read) | `{ ok, status }` | `profile_disabled`, `no_pin` (`lost: true` when only this person's key is gone), `wrong_pin` (`attemptsLeft`, `lockoutMs`), `locked_out` (`lockoutMs`), `keys_lost`, `store_fault`. Five free tries, then a growing wait (Face Lock's counting) | anyone at the main window | reads secrets (PIN compare) |
| `identity:end-proof` | none | `{ ok, status }`. Ends the proof and the session | none | anyone | UI only |
| `identity:observe-faces` | `{ faces: <= 8 faces, each <= 8 face prints }` | `{ ok, state }` | `disabled` (with `state`), `too_often` (looks closer than 2 s, or during a 60 s pause after 6 looks in a row that recognised nobody, or after 40 unknown faces in 60 s; first values, not measured) | anyone at the main window | reads biometrics (compare in main) |
| `identity:camera-off` | none | `{ ok: true }`. Face evidence is dropped at once (D3) | none | anyone | UI only |
| `identity:set-watch` | `{ camera?: boolean, everySec?: 10 \| 15 \| 20 }` | `{ ok, status }`. Kept per local account in the People store | `bad_input`, `prove_first`, `not_allowed` | switching the camera on: what `manage_people` needs. Off, or a different period: anyone | settings (camera use) |
| `identity:reset` | `{ confirm: true }` | `{ ok, removed, status }`. Removes every person, sample, PIN, rule, consent and key, and each person's own memory folder; People is off afterwards. The account's (Owner's) memory stays | `not_allowed` (the keys are not lost), `unavailable` | anyone, but only while `status().keysLost` is true | DELETES BIOMETRICS AND MEMORY |
| `identity:voice-sample` | `{ profileId, pcm: base64 16-bit mono PCM, 1000 to 1 400 000 characters (about 30 s at 16 kHz), sampleRate: 16000 \| 24000 \| 48000 }` | `{ ok, samples, needed: 4, quality: { secs, speechSecs, levelDb, clipped } }`. The engine makes one print; the recording is not kept; the print waits in main's memory until finish, cancel or 10 minutes | `disabled`, `unsupported`, `consent_needed`, `engine_off`, `conversation_live` (a voice conversation is running), `too_short`, `too_quiet`, `too_loud`, `no_print`, `no_model`, `incoherent`, `enough_samples` (10), `not_allowed`, `owner_only` | as `face-enroll` | microphone audio passes main to the local engine |
| `identity:voice-finish` | `{ profileId }` | `{ ok, profile }` | `no_samples`, `more_samples` (`samples`, `needed`), and the `face-enroll` refusals (`already_enrolled`, `incoherent`, `not_saved`, ...) | as `face-enroll` | WRITES BIOMETRICS (sealed) |
| `identity:voice-cancel` | `{ profileId }` | `{ ok: true }`. The waiting prints are dropped | none | anyone at the main window | UI only |
| `identity:set-person-memory` | `{ on: boolean }` | `{ ok, status }` | `bad_input`, `owner_only` | the proven Owner (D8) | settings (whose memory is used) |
| `identity:memory-info` | `{ profileId }` | `{ ok, info: { profileId, ownStore, consent, kept, paused, memories, conversations, turns, notes } }`. Counts only, never a word of the memory | `not_yours` | the person themself (recognised), or a recognised Owner or Admin | counts of user data |
| `identity:memory-export` | `{ profileId }` | `{ ok, file, notes }`. The file is picked in a save dialog opened by main; nothing from the page is a path | `not_yours`, `prove_first`, `nothing_kept`, `cancelled`, `bad_file`, `not_saved` | the person themself, proven | writes files (a copy of one person's memory) |
| `identity:memory-pause` | `{ profileId, paused: boolean }` | `{ ok, paused }` | `not_yours` | the person themself (recognised) | settings |
| `identity:memory-delete` | `{ profileId }` | `{ ok, removed }` | `owner_memory` (the Owner's memory is the app's own and is not deleted here), `not_yours`, `prove_first`, `not_deleted` | the person themself, proven, or the proven Owner | DELETES USER DATA |
| `identity:os-proof-status` | none | `{ ok, osProof: { supported, available, on, reason } }`. Asks the system whether its prompt can be used (answer kept for a while); shows nothing. While People is off nothing is started | none | anyone at the main window | starts a short PowerShell process on Windows |
| `identity:set-os-proof` | `{ on: boolean }` | `{ ok, status }` | `bad_input`, `prove_first`, `owner_only`, `pin_needed` (the Owner is proven, but not by PIN), `not_offered` | the Owner, proven by PIN | settings (what can prove the Owner) |
| `identity:prove-os` | none | `{ ok, status }`. Shows Windows Hello or Touch ID; on the system's own yes the Owner is proven. The page cannot say who is proven | `os_proof_off`, `not_offered`, `other_person` (someone else is recognised at the screen), `busy`, `interrupted`, `cancelled`, `timeout`, `unavailable`, `not_proved` | anyone at the main window; it can only ever prove the Owner | AUTHENTICATES THE OWNER |

### Saved keys (2)

Handler: `electron/main/ipc/key-reveal-handlers.js`; service: `electron/services/key-reveal.js`. Slots: `gemini`, `geminiBackup`, `anthropic`, `groq`, `openrouter`.

| Channel | Payload | Reply | Refusal codes | Sensitivity |
|---|---|---|---|---|
| `keys:show-saved` | `{ slot, confirmed: true }` | `{ ok: true, key }` (the page shows it for 20 s at most) | `bad_request`, `not_confirmed`, `locked` (Face Lock on, or signed out), `not_set`, `unavailable`, `failed`; and only while People's rules are enforced: `prove_first`, `not_allowed`, `store_fault` | RETURNS A SECRET |
| `keys:copy-saved` | `{ slot, confirmed: true }` | `{ ok: true, clearsInMs }` (main writes the clipboard and empties it 30 s later if it still holds that key) | as `keys:show-saved` | writes a secret to the clipboard |

Refusals have the shape `{ ok: false, code, message }`. Every show and copy writes `key_viewed` to the security log (slot and action, never the key).

### People's rules on channels outside People

Some main-process channels ask People's rules before they act (`electron/services/identity/ipc-gate.js`, `mayRun` / `guardCall`). They ask as the person at the screen (channel and origin `typed`), so the answer is the same one the engine's tool calls get and the same `identity_policy` audit entry is written.

- People off, or the rules in the "log" stage: the channel answers exactly as before. In "log" the rules' answer is only written down.
- Rules enforced: `allow` runs. `confirm` runs only on a channel that asks for its own yes (the key reveal's confirm dialog); elsewhere it is refused with `confirm_needed`. `prove` is refused with `prove_first`. `deny` is refused with `not_allowed`, or `prove_first` when the asker is nobody in particular (`not_recognized`, `ambiguous_identity`, `speaker_unclear`) and a proven person of some role could do it, or `store_fault`.
- If asking the rules fails, the stage is read again: enforced gives `store_fault`, anything else lets the call through.

| Channel | Action asked | When | Refusal shape |
|---|---|---|---|
| `keys:show-saved`, `keys:copy-saved` | `credentials` | every call; the page's confirm dialog counts as the yes | `{ ok: false, code, message }` |
| `save-gemini-token`, `save-openrouter-token` | `credentials` | a real save or removal (an echoed placeholder is not asked) | `{ success: false, code, error }` |
| `voice-beta:save-config` | `credentials` | only when the patch saves or removes a provider key | `{ ok: false, code, message }` |
| `phone-link:info` | `remote_control` | when signed in, before the phone server starts | `{ ok: false, code, message }` |
| `payment-claim-submit` | `payments` | every call | `{ success: false, code, error }` |
| `quick:run` | `everyday`; `personal_accounts` for sites that open a signed-in account (gmail, facebook, whatsapp, github, chatgpt, netflix, linkedin, x, instagram) | asked on every call while People is on, refused only while enforced (`services/voice-beta/identity-quick.js`); a spoken quick command is judged by the stretches of speech behind it, anything else as typed | `{ ok: false, code }` with `prove_first`, `not_allowed`, `speaker_unclear`, `confirm_needed` or `store_fault`, besides its older `not_ready` |

Known difference (open for the owner): for an unrecognised person `quick:run` maps a `deny` with reason `not_recognized` to `not_allowed`, while `ipc-gate.js` gives `prove_first` for the same case. The two can word the same refusal differently.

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
| `chats:upsert` | invoke | main.js (after save-chats) | PS-02: one chat in (replaced by id or added first); debounced atomic write, size limit with `chats-archive.jsonl` | partial (must be an object with an id) | writes files (userData) |
| `save-user-profile` | invoke | main.js:893 | Write user_profile.json | yes (channel-checks.js JSON_STORES: object, 500 KB, no prototype keys) | writes files (userData) |
| `security:recent` | invoke | main.js:1008 | Last entries of security.log | yes (count clamped to 1-500) | user data (security log) |
| `set-wake-word-enabled` | invoke | main.js:916 | Turn the wake word on / off (starts or stops wake_word_bg.py) | yes (coerced to boolean) | starts a process (microphone listener) |
| `set-wake-word-name` | invoke | main.js:923 | Set the extra wake name; restarts the listener | yes (channel-checks.js wakeName: 200 chars, no control characters; letters-only filter at spawn) | starts a process |
| `sidecars:status` | invoke | main.js:1171 | Supervisor status of the voice engine, and the emergency stop key status | yes (no args) | UI only |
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
| `startup:get-state` | invoke | services/launch-at-login.js:129 | "Start with Windows" state | yes (no args) | UI only |
| `startup:set-enabled` | invoke | services/launch-at-login.js:130 | Turn "Start with Windows" on or off | yes (boolean only) | OS setting (login item / Run key) |
| `weather:get` | invoke | main/ipc/weather-handlers.js:40 | Weather from MET Norway for a lat / lon | yes (validate.js ranges) | network (api.met.no; location leaves the PC) |
| `world-feed:get` | invoke | main/ipc/world-feed-handlers.js:106 | News feed (GDELT), cached in main | yes (validate.js) | network (gdeltproject.org) |
| `world-feed:open` | invoke | main/ipc/world-feed-handlers.js:118 | Open a feed link (must be https and in the current feed) | yes (validate.js urlArg + feed membership) | opens external app |

### Add-ons the installer does not carry (4, 23 Dec 2026)

The brain's program (Claude Code CLI) and the offline speech packs are fetched from their publisher on first use (`services/addons`, `docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md`). Event `addons:changed` carries one add-on's state and install progress.

| Channel | Kind | Handler | Purpose | Validation | Sensitivity |
|---|---|---|---|---|---|
| `addons:list` | invoke | main/ipc/addons-handlers.js | State of each add-on (ready / present / missing / installing / unsupported), size, source, licence terms | yes (no args) | UI only |
| `addons:install` | invoke | main/ipc/addons-handlers.js | Download and install one add-on. Refused without `consent: true`, while locked, in Local-only mode, or twice at once. Fixed URLs and hosts only (registry.npmjs.org; pypi.org via pip `--require-hashes`; github.com k2-fsa releases); every file checked against a pinned SHA-512 / SHA-256 | yes (validate.js enumArg id, boolArg consent) | network + writes program files into the data folder |
| `addons:cancel` | invoke | main/ipc/addons-handlers.js | Stop a running install | yes (enumArg id) | UI only |
| `addons:remove` | invoke | main/ipc/addons-handlers.js | Delete a downloaded add-on. Refused while locked | yes (enumArg id) | deletes files in the data folder |

## Main → renderer events

Sent with `webContents.send`; not allowlisted in the preload (see above). Found by searching for literal channel names, so a channel built at run time would be missing here.

| Event | Sender | Carries |
|---|---|---|
| `voice-beta:state`, `voice-beta:work`, `voice-beta:visual`, `voice-beta:world`, `voice-beta:soul`, `voice-beta:task`, `voice-beta:brain-health`, `voice-beta:model-resolved`, `voice-beta:live-state` | `services/voice-beta-manager.js` | Engine state, work steps and reports, model output, task summaries |
| `voice-beta:approve`, `voice-beta:approve-closed` | `services/voice-beta-manager.js` | Approval question with its one-time id; close notice |
| `clipboard-actions:offer` | `main.js` `registerClipboardActions` | **Clipboard text** (only while the feature is on and the window is visible) |
| `memory:event` | `main/ipc/memory-handlers.js` | Memory changed |
| `awareness:event`, `facelock:event`, `ptt:event`, `ptt:state` | their services | Activity, lock and push-to-talk state |
| `identity:event` | `main.js` (People service `send`, main window only) | `{ type: 'state' \| 'changed', status }`: the same status `identity:status` gives. `changed` follows a change of people or switches; `state` a change of who is recognised or proven |
| `presence:*` (`state`, `snapshot`, `frame`, `command`, `ghost`, `host-config`, `visible`, `wallpaper-*`), `gesture:to-hud` | `services/desktop-presence.js`, `services/gesture-control.js` | Overlay / HUD state |
| `info-panel-updated`, `wake-word-detected` | `main.js` | Info panel content; wake word text |
| `wake-word:state` | `main.js` (`announceWake`) | `{ enabled, running, paused }` after the wake listener started or stopped without its switch being touched (offline speech pack installed or removed, Local-only switched), so the Settings line follows |

### Roamies R14: install a skill from the web (19 Dec 2026, branch `roamies`)

All four are handled in `main/ipc/skills-handlers.js` (`registerSkillInstallHandlers`) and answer `{ ok: true, ... }` or `{ ok: false, code, message? }`. The switch is off by default; with it off, preview and install answer `code: 'off'`; in local-only mode, preview answers `code: 'local_only'` before any download.

| Channel | Kind | Args | Validation | Sensitivity |
| --- | --- | --- | --- | --- |
| `skills-install-status` | invoke | none | none needed | settings (switch, local-only state, known names) |
| `skills-install-enable` | invoke | `{ enabled: boolean }` | boolean only | settings (`<userData>/skills-install.json` `webInstall`) |
| `skills-install-preview` | invoke | `{ source: string }` (at most 2000 characters) | string and length here; link rules, HTTPS, GitHub host, size and time limits in `services/skills/install.js` | network (one HTTPS GET through `safe-fetch.js`); returns the skill's text preview, never writes |
| `skills-install` | invoke | `{ token: string, name?: string }` | token at most 64 characters; name at most 80; nothing else is passed on (the page cannot send skill text) | writes a skill after a native confirmation dialog in main |

Repair after the independent check (19 Dec 2026): the preview's `whenToUse` is shown on the page and in the dialog; a preview whose description or when_to_use is flagged by injection-scan carries the refusal `listing_flagged` and cannot be installed. In the engine, while an installed web skill is in the brain's skill list (turned on), every turn counts as holding outside content (`agent_gate.py` `_listed_web_skill`), because that list text is read on every turn.

### Roamies R2 and R8: ask about an area, ask beside the mouse (19 Dec 2026, branch `roamies`)

Handled in `services/area-select.js` (`registerAreaIpc`) and `services/cursor-ask.js` (`registerAskIpc`). Both switches are off by default; with a switch off its hotkey is not held and `ask-area:open` answers `code: 'off'`. Behind Jarvis's lock, or while signed out, nothing opens and the switches cannot be changed. `desktop-screenshot` with any `area` that is not a kept id answers `NO_AREA`, never a whole-screen picture.

| Channel | Kind | Args | Validation | Sensitivity |
| --- | --- | --- | --- | --- |
| `ask-area:get` | invoke | none | none needed | settings (switch, window open, shortcut state) |
| `ask-area:set` | invoke | `{ on: boolean }` | boolean only; refused while locked | settings (`<userData>/area-select.json`) |
| `ask-area:open` | invoke | none | switch and lock checked in main | opens the selection window (the floating orb's button, shown only while the switch is on; R13 `--area` calls the same path) |
| `ask-cursor:get` | invoke | none | none needed | settings |
| `ask-cursor:set` | invoke | `{ on: boolean }` | boolean only; refused while locked | settings (`<userData>/cursor-ask.json`) |
| `ask-overlay:page` | invoke | `{ type: 'ready' \| 'cancel' \| 'select' \| 'close' \| 'size' \| 'ask', ... }` | answered only for the selection window's or the answer box's own `webContents`; question at most 2000 characters; box mapped and clipped in main | screen picture (only to the selection window that shows it); the question |
| `ask-relay:answer` | invoke | `{ id, text, done, error? }` | only from the main window, only for the question waiting; text at most 20000 characters | the answer text, shown in the box |
| `ask-relay:submit` | main → main window | `{ id, kind: 'cursor' \| 'area', text, areaId?, voice }` | the page sends it as a typed message (not while locked) | the question |
| `ask-area:state` | main → main window | `{ open: boolean }` | none | lights the privacy strip's screen flag |
| `ask-overlay:update` | main → answer box | the box's state (question, answer, status, error) | none | the answer text |

`desktop-screenshot` also takes `{ area: string }` (an id main gave the selected box): it answers with that cut-out only, after the same lock check, and refuses an unknown or expired id (5 minutes, first value).

### Roamies R9, R10, R11, R16: model settings and token use (19 Dec 2026, branch `roamies`)

| Channel | Kind | Args | Validation | Sensitivity |
| --- | --- | --- | --- | --- |
| `voice-beta:save-config` (new fields) | invoke | `lite`, `replaceRetired`, `tokensOnHome` (boolean); `liteSuggestB` (number 1 to 200); `localVision` (`{ ollama: 'unset' \| 'yes' \| 'no' }`) | exact types in `voice-beta/config.js` `saveConfig`; anything else answers `bad_<field>` | settings (`voice-beta` config file); all off / `unset` by default |
| `voice-beta:token-use` | invoke | none | none needed | reads `<Documents>/Jarvis Data/usage/usage-YYYY-MM.jsonl` (counts and cost only, never text); answers `{ ok, show: false, reason }` while the setting is off, for a local brain and in local-only mode |
| `voice-beta:model-replaced` | main -> main window | `{ provider, from, to }` | sent only after a replacement was saved | model names |
| engine event `model_missing` | engine stdout -> main | `{ provider, model, using, kind }` | main saves only with the switch on, not in local-only mode, same provider, same kind, `using` on Jarvis's own list, and only while `model` is still the saved one | model names |

`voice-beta:ollama-models` now also answers `sizes` (`{ model: billions }`, only where the server reported a size).

### Roamies R3, R5, R13: commitments, answer cards, commands from a second start (19 Dec 2026, branch `roamies`, added in the integration pass)

Written from each area's report and `src/renderer/types/ipc.ts`. R3's handlers are in `main/ipc/commitments-handlers.js`, R5's in `services/answer-cards.js`, R13's in `services/cli-commands.js`. All three switches are off by default.

| Channel | Kind | Args | Validation | Sensitivity |
| --- | --- | --- | --- | --- |
| `commitments:state` | invoke | none | none needed | settings (switch, why a nudge is held) |
| `commitments:set` | invoke | `{ enabled: boolean }` | boolean only; refused under Face Lock or signed out (`locked`) | settings (`<userData>/commitments.json`) |
| `commitments:list` | invoke | `{ limit?: number }` | through the memory scope (`memory()`), so each person reaches only their own; `off` while the switch is off, `locked` under Face Lock or signed out | memory (the user's own words) |
| `commitments:done`, `commitments:forget` | invoke | `{ id: number, uid: string }` | `uid` must match `/^i_[A-Za-z0-9]{4,64}$/` and the row's own key (`not_found` otherwise); `off` / `locked` as above | memory; Forget removes the row for good |
| `commitments:time` | invoke | `{ id: number, uid: string, dueTs: number }` | as above, and `dueTs` in the future, at most 2 years ahead (`bad_time`) | memory |
| `cards:show` | invoke | a card `{ kind, title, data, note? }` | main window only; the same strict schema as the renderer (types, lengths, counts, no unknown fields, no control or direction characters, at most 8000 characters as JSON); `off`, `locked`, `invalid` | the brain's answer data, shown only on this PC |
| `cards:get`, `cards:action` | invoke | `{ id }`, `{ id, action }` (`pin`, `unpin`, `enlarge`, `shrink`, `close`, `copy-text`, `copy-csv`, `hover`, `leave`) | only from that card's own window | copy writes to the clipboard (CSV made safe against formulas) |
| `cards:get-settings`, `cards:set-settings` | invoke | none, `{ enabled: boolean }` | set from the main window only | settings (`<userData>/answer-cards.json`) |
| `cli-commands:get-state` | invoke | none | none needed | settings (switch, the five commands, the program's path when packaged) |
| `cli-commands:set-enabled` | invoke | `boolean` | boolean only | settings (`<userData>/cli-commands.json`); the commands themselves arrive through the single-instance lock, not over IPC |

### Arduino A2, A5, A6: boards on USB (20 Dec 2026, branch `arduino`)

Handled in `main/ipc/boards-handlers.js`; the service is `services/boards/service.js` (`docs/ARDUINO_SENSORS_PLAN.md`). Off by default (`<userData>/boards.json` `enabled: false`); the Home Assistant source (A6) has its own switch, also off. Every change is refused while locked or signed out (`locked`). No channel writes a pin: only the engine's `board` event can, after the user's yes on the engine's approval banner, and only for a pin the user allowed here.

| Channel | Kind | Args | Validation | Sensitivity |
| --- | --- | --- | --- | --- |
| `boards:status` | invoke | none | none needed | settings; live values (none while locked) |
| `boards:ports` | invoke | none | none needed; `locked` while locked | the operating system's serial port list (names, maker, USB ids; serial numbers are not passed on). Nothing is opened |
| `boards:set-enabled` | invoke | `{ enabled: boolean }` | boolean only | settings; on opens only the ports the user added, off closes them |
| `boards:set-home` | invoke | `{ enabled: boolean }` | boolean only | settings (A6: Home Assistant sensors through `home-assistant.js` and its own allowlist) |
| `boards:add` | invoke | `{ port: string, name?: string }` | port at most 200 characters, name at most 60; the service accepts only a port in the system's list at that moment, never a path outside `/dev/` or a `COMn` name, at most 4 boards | opens that one port at 115200 baud |
| `boards:update` | invoke | `{ id, name?, writable?: string[] }` | id `b` + 8 hex; at most 16 pins, each `D0`–`D59` / `A0`–`A59` | settings: which pins may be written (all read-only by default) |
| `boards:forget` | invoke | `{ id }` | as above | closes the port, removes the board |
| `boards:read-now` | invoke | `{ id }` | as above | sends `{"read":1}` to that board |
| `boards:event` | main → main window | `{ type: 'changed' }` or `{ type: 'reading', id, readings, at }` | at most one reading per board per second; none while locked | sensor values |
| engine event `board` | engine stdout → main | `{ id, action: 'list' \| 'read' \| 'set', args }` | id `[A-Za-z0-9_-]{1,64}`; answered with POST `/board/result` `{ id, result }` (`voice-beta/bridges.js` `_onBoard`) | values; a pin write (pin declared by the board and allowed here, 0 or 1, at most 6 a minute per board) |

### Self-awareness (20 Dec 2026, branch `self-awareness`)

Handlers in `main/ipc/self-handlers.js`; the service is `services/self/index.js` (`docs/SELF_AWARENESS_PLAN.md`). The master switch is off by default and lives in `<userData>/self-awareness.json`. `node tools/check-ipc.js` on this branch: allowlist 360, handled 360, owed 0, unreachable 0 (20 Dec 2026, with the three record channels below).

| Channel | Kind | Args | Validation | Sensitivity |
| --- | --- | --- | --- | --- |
| `self:get-state` | invoke | none | none needed; `locked` under Face Lock or signed out; while People is on only the Owner or an Admin at the screen gets an answer (`not_allowed`) | settings (the master switch, each part's switch, when the daily roll-up last ran in this app run; `null` when it has not) |
| `self:set-enabled` | invoke | `{ enabled: boolean }` | boolean only (`bad_request`); `locked`; People's rules are asked for `system_settings` (the switch in Settings is the person's own yes), then only the Owner or an Admin may change it (`not_allowed`) | settings (`<userData>/self-awareness.json`); writes nothing else. Turning it on or off is written to `self_events` |
| `self:read` | invoke | `{ part }`, one of `identity`, `environment`, `capabilities`, `memory`, `behaviour`, `goals` | fixed list (`bad_request`); `locked`; while the feature is on People's rules are asked for `own_memory`, and the service answers only the Owner and Admins | read-only. Answers `{ ok, part, data }`; a part that was not read is `{ at, ok: false, reason }` in `data` (`off`, `not_allowed`, `not_measured`, `error`, `timeout`, `local_only`), never an empty value or a zero. Texts pass the log redaction. `memory` can carry the words of stale and conflicting memories (not of sensitive ones, none while memory is paused); `goals` carries task and to-do titles |
| `self:clear` | invoke | `{ table? }`, one of the six `self_*` tables or `all` (default) | fixed list (`bad_request`); `locked`; People's rules are asked for `system_settings` (pressing Clear is the person's own yes), then only the Owner or an Admin (`not_allowed`); `not_ready` when the memory database is not open | deletes the rows of the `self_*` tables only, never a memory. Works while the feature is off (it then creates no table and writes no audit row). Answers `{ ok, table, deleted, total, recorded }` |
| `self:records` | invoke | `{ kind }`, one of `decisions`, `reflections`, `proposals`, `snapshot` | fixed list (`bad_request`); `locked`; while the feature is on People's rules are asked for `own_memory`, and the service answers only the Owner and Admins | read-only. Answers `{ ok, kind, data }`; not read is `{ at, ok: false, reason }` in `data` (`off`, `locked`, `not_allowed`, `no_database`, `error`). `decisions` and `reflections` carry a task's goal and plan steps, redacted and cut (200 and 120 characters), and only when, with People on, the person at the screen and the person last heard were both the Owner or an Admin (otherwise a fixed sentence and "step 1", "step 2"). Never a tool's arguments or output, for a refused tool and for an approval alike: an approval is kept as the kind of step only ("Ask before a shell command"), without the command, the typed text, the goal or the prompt of its question. A failure's reason is kept as a class name, not as words; `proposals` carries tool names, counts and ids, and for each open one whether the last review still found it (`stillFound`, `checkedAt`, `seenNow`); `snapshot` carries when the last one was kept and which parts it could not read, not the parts |
| `self:proposal-decide` | invoke | `{ id, decision }`, decision `accepted` or `dismissed` | whole number and fixed list (`bad_request`); `locked`; People's rules are asked for `system_settings` (pressing the button is the person's own yes), then only the Owner or an Admin (`not_allowed`); `not_found`, `already_decided`, `off` | changes the state of one `self_proposals` row and writes one `self_events` row. It changes no setting, permission, key, rule, skill or code: the answer's `applied` is always `false`. The engine has no way to this channel |
| `self:snapshot-now` | invoke | none | none needed; `locked`; People's rules are asked for `own_memory`, then only the Owner or an Admin; `off`, `stopped` (resting after the emergency stop), `busy` | reads the six parts and keeps one `self_snapshots` row (without the words of memories, the titles of tasks or the character's description). Answers `{ ok, stored, unread }`; `stored` is `{ ok: false, reason: 'too_soon' }` when this person's last one is younger than 15 minutes |
| `self:event` | main → main window | `{ type: 'changed', what }`, what one of the four record kinds | sent only while not locked | none: the kind only. The Self page reads again. Sent for a record a person asked for and for one the loop wrote by itself (a snapshot that was kept, proposals added or checked again); not for a snapshot that was not kept |

The six `self_*` tables are in the memory database but are not a memory migration: `services/self/store.js` creates them by name the first time it is used while the switch is on (`services/self/tables.js`). With the switch off the memory database is not touched and its version does not change.

No channel here can write a record, run a command, or change a permission, a key, a rule or code.

Engine side (not renderer channels): the engine event `self` (`{ id, action: 'state' | 'work', args }`, `jarvis_voice/self_state.py`) is answered by `voice-beta/bridges.js` `_onSelf` with `POST /self/result`; the switch is pushed to a running engine with `POST /self/config`.

### Intelligence upgrade I4 and I10: usage figures and routing settings (20 Dec 2026, branch `intelligence`)

No new channel. Two existing ones carry more:

| Channel | Kind | Change | Validation | Sensitivity |
| --- | --- | --- | --- | --- |
| `voice-beta:save-config` (new fields) | invoke | `strongBrain` (string: one of the saved spare brains, or `''` for none); `summaryLocal` (boolean) | `voice-beta/config.js` `saveConfig`: a name that is not on the saved ladder answers `bad_strong_brain`; a non-boolean answers `bad_summaryLocal`. A strong brain that leaves the ladder is cleared | settings (`voice-beta` config file); both off by default. Sent to the engine as `strong_brain` / `summary_local` only while set |
| `voice-beta:usage` (answer) | invoke | `usage` also has `cache_read_tokens`, `est_cost_usd`, `unpriced_calls`, `by_model`, `by_kind`, `last_turn` (`{ ts, provider, model, kind, ok, rung }`) and `prices_as_of` | built by the engine (`jarvis_voice/usage.py` `totals`) from whitelisted numbers and two short ids | reads the usage log (counts, cost, model ids; never text). `est_cost_usd` is an estimate from the dated list prices in `jarvis_voice/usage_prices.py`, kept apart from `cost_usd`; both are null, never 0, while unknown |

The memory digest's own model calls (main process, `services/memory/llm-direct.js`) are appended to the same usage log by `services/usage-log.js` `record` (kind `memory_digest`): numbers and the model id only.

### Workspaces (21 Dec 2026, docs/JARVIS_WORKSPACE_PLAN.md Phase B)

The handlers are in `main/ipc/workspaces-handlers.js`. Every channel goes to the Workspace
Controller (`services/workspaces/controller.js`), which is the only writer of
`<userData>/workspaces/workspaces.db`.

Checks that apply to every channel:
- The argument is a plain object with no prototype keys (at most 6 levels deep).
- Ids must match `^w_[0-9a-f]{16}$` (workspaces) or `^p_[0-9a-f]{16}$` (panels).
- The controller checks everything again, then checks the domain: the item exists, it is open,
  and the limits are respected.
- Every channel is refused with `locked` under Face Lock or while signed out.
- Each committed change sends one `workspaces:event` (main → window) carrying a `revision`.
  Nothing else does.

| Channel | Kind | Argument | Validation | Data |
|---|---|---|---|---|
| `workspaces:list`, `workspaces:restore` | invoke | none | none needed. `restore` also repairs a dangling active id, makes "General" when no workspace is open, and reports `recovered` after an unclean end | workspace titles, panel state |
| `workspaces:get` | invoke | `{ id }` | id pattern | as above |
| `workspaces:create` | invoke | `{ title?, template?, pinned?, activate? }` | title up to 120 characters with no control characters; template is one of general, research, coding, map or monitoring; booleans; at most 50 open | settings-like |
| `workspaces:rename`, `workspaces:close`, `workspaces:reopen`, `workspaces:duplicate`, `workspaces:switch`, `workspaces:pin` | invoke | `{ id, title? / pinned? }` | id pattern; title as above; `pinned` must be a boolean | settings-like |
| `workspaces:reorder` | invoke | `{ ids: string[] }` | at most 50 ids; must name every open workspace exactly once | settings-like |
| `workspaces:open-panel` | invoke | `{ workspaceId, type, title?, state?, position? }` | type matches `^[a-z][a-z0-9-]{0,31}$`; state is JSON of at most 200,000 characters; position is an integer from 0; at most 24 panels | panel state (may hold model-written HTML, which is shown only in the sandboxed frame) |
| `workspaces:close-panel`, `workspaces:move-panel` | invoke | `{ panelId, workspaceId?, position? }` | id patterns; integer position | as above |
| `workspaces:save` | invoke | `{ workspaceId, layout?, activePanelId?, panels?: [{ id, title?, state? }] }` | layout is JSON of at most 100,000 characters; at most 24 panels; each panel must belong to that workspace | as above |

## Cockpit link

Handled in `main/ipc/cockpit-link-handlers.js`; the service is `services/cockpit-link`. Off by default. When on, a WebSocket server listens on 127.0.0.1 only and a separate interface on this PC may connect with a 64-character code. The page never receives the code: `copy` puts it on the clipboard from main and clears it after a minute. A connected cockpit can only reach the fixed list in `services/cockpit-link/page-calls.js`, through the same checks and People rules as the page. It can decline an approval but never give one: Yes stays in Jarvis's own window.

| Channel | Kind | Argument | Validation | Data |
|---|---|---|---|---|
| `cockpit-link:get` | invoke | none | none needed | on, running, number connected, port |
| `cockpit-link:set` | invoke | `{ on: boolean }` | boolean only; refused while locked or signed out | settings (`<userData>/cockpit-link.json`) |
| `cockpit-link:copy` | invoke | none | refused while locked or off | writes the address and code to the clipboard for one minute |
| `cockpit-link:renew` | invoke | none | refused while locked | makes a new code; every connected cockpit is dropped |
| `cockpit-ui:get` | invoke | none | none needed | whether the cockpit is the chosen interface, is built in and can be shown in this run (`reason`: `wayland` in a Linux Wayland client; `needsRestart`: chosen there, it opens once the app has started again), is on the screen, and whether the desktop is COSMIC |
| `cockpit-ui:set` | invoke | `{ on: boolean }` | boolean only; refused while locked or signed out, and with code `unsupported` where the session cannot show it | the choice (`<userData>/cockpit-ui.json`); opens or closes the cockpit window. In a Linux Wayland client the choice is kept, nothing opens, and the answer carries `restart: true` |
| `cockpit-ui:restart` | invoke | none | answers `not_needed` unless the cockpit is chosen and waits for a restart, and the window is open to its owner | the app starts again (Linux on Wayland: as an X11 client); never in a smoke run |
| `cockpit-ui:home` | invoke | the home screen's words, gauges, flags, colour and open to-dos, or `null` | cut to size; reaches only this app's own cockpit window | none; answers whether a cockpit is open |
| `cockpit-ui:said` | invoke | `{ text }` | text at most 200 characters | shown in the cockpit |
| `cockpit:watch` | main → main window | `{ on }` | none | the home screen is told to the cockpit only while one is open |
| `cockpit:todo` | main → main window | `{ what, id?, title?, at?, allDay? }` | nothing while locked | a to-do added, done or deleted, or the lane changed, from the cockpit |
| `cockpit-ui:page-closed` | invoke | none | does nothing unless a page stands in the cockpit | the main window goes back to its own place |
| `cockpit:page` | main → main window | `{ page, section? }`, `{ page: null }` | an unknown page or section is ignored | shows one page without the top strip while the window stands in the cockpit |
