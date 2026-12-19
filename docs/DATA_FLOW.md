# Data Flow

Which data moves where in Jarvis, where it rests, which third parties receive it, and how long it is kept. Written 3 Dec 2026 from the code; corrected 14 Dec 2026 for the removal of the classic interface and of the main-process handlers only it called (commits `6d56822`, `bf2a054`). `<userData>` = `%APPDATA%\jarvis`.

Related: [ARCHITECTURE_MAP.md](ARCHITECTURE_MAP.md) (stores and services), [SYSTEM_BOUNDARIES.md](SYSTEM_BOUNDARIES.md) (checks at each hop).

**Retention in one line:** almost nothing expires on its own. Logs rotate by size, attachments are swept after 14 days, the activity timeline keeps 18 hours, undo keeps 10 changes, memory backups are thinned (7 daily / 4 weekly / 12 monthly). Conversations, memories, notes, research, task folders, usage logs and session transcripts stay until the user deletes them. Uninstalling keeps `<userData>` (`deleteAppDataOnUninstall: false`).

## Sensitive data inventory

| Item | Where it lives | Protected at rest | Who can read it | Leaves the PC to |
|---|---|---|---|---|
| Provider API keys (the app's key store: Gemini with a backup, OpenRouter) | `<userData>/secret_key.json`, `openrouter_key.json`; decrypted cache in main's memory. `groq_key.json` and `openai_key.json` belonged to the removed classic UI: their save handlers remain, nothing in the page calls them and nothing reads the files | safeStorage (DPAPI) | main process; same-user processes via DPAPI; the page gets placeholders from `get-*-token`, and one saved key after a confirm through Settings › AI keys › "Show saved key" (`keys:show-saved`) | the provider, in request headers |
| Provider API keys (engine: Anthropic, Gemini, Groq, OpenRouter) | `<userData>/voice_beta.json`; engine memory; Claude Code CLI child environment | safeStorage | main, engine, CLI process; tool shells see them scrubbed | the provider |
| Vertex bearer token | main memory only (`register-vertex-token`). The handler and the header hook are still in the code; since 14 Dec 2026 nothing in the page calls the channel | — | main; the page supplied it | Google (`wss://*.aiplatform.googleapis.com`) |
| Engine token (per launch) | main memory, engine memory, **renderer memory** | — | those three; removed from the engine's environment | nowhere |
| Bridge token, local-data key (per launch) | main memory (local-data key also given to the page) | — | main, page | nowhere |
| Gemini relay ticket | engine memory, CLI child environment | — | engine, CLI | nowhere (loopback) |
| Supabase session (access + refresh token) | `<userData>/account.json`; the access token is also given to the page (`jarvis-cloud-token`); the phone keeps its own in browser storage | safeStorage on the PC | main, page, phone | Supabase |
| Account password | typed in the page's sign-in screen or on the phone; never stored | — | — | Supabase, once, over HTTPS |
| VAPID key pair (push) | Supabase table `push_keys` (public **and private** key) | Supabase RLS (own row) | any session of the account, including the phone page | — |
| Phone page TLS key | `<userData>/phone-cert.json` | **none** | same-user processes | — |
| TURN link with its key | `phone.local.json` (build machine) → the hosted phone page's `config.json` | none | anyone who loads the hosted phone page | — |
| Microphone audio (New lane) | not stored; streamed renderer → engine over loopback WebRTC | — | engine | Google (Gemini transcription) in cloud speech mode; nobody in offline mode |
| Microphone audio (wake word) | not stored | — | wake process | nobody (offline spotter); **Google Web Speech, every phrase heard**, in online mode |
| Microphone audio (phone) | not stored | — | phone, renderer | peer-to-peer WebRTC; relayed through TURN when needed. The PC peer was in the classic UI: on 14 Dec 2026 none was found in `src/renderer` or `electron/` (see flow g) |
| Conversation text | `<userData>/memory/<account>/memory.db` (verbatim turns, secrets redacted), `chats.json` (written by the page through `save-chats`), `history.json` (the classic UI's history; the file and its handlers remain, nothing in the page writes it now), `<userData>/voice-beta-agent/projects/*/<session>.jsonl` (SDK transcripts incl. tool calls and results) | none | same-user processes; the page through IPC; **the engine brain's file tools** (`safety.py` refuses only secret files and face prints, not the rest of `<userData>`) | the model provider (as context) |
| Memories and notes | `memory.db`; `%APPDATA%\Jarvis\Memory\<account>\*.md`; `Documents\Jarvis Data\MEMORY.md`, `SOUL.md`, `USER.md` | none | same-user processes; the brain (by design) | the model provider (in prompts); the user's Ollama (embeddings); Supabase for synced notes / to-dos |
| Screenshots (brain's screen tools, awareness, `desktop-screenshot`, sidecar) | memory only; smoke runs write PNGs to `<userData>/logs` | — | engine / renderer / sidecar | the model provider that plans or answers (Anthropic, OpenRouter, Google) |
| Camera photos | memory; kept only when the user says so → memory folder (photo memory) | none | same-user processes | the model provider when the brain "looks" |
| Face Lock templates + PIN hash | `<userData>/face_lock.json` (128-number vectors, scrypt hash) | safeStorage | main | never |
| Face-recognition templates + enrol photo | `%APPDATA%\Jarvis\Faces\<account>.json`, `-<id>.jpg` | **none (by design, so a Windows reinstall does not lose them)** | same-user processes; denied to the brain's tools by `safety.py` | never (the brain gets one line: "the user is at the camera") |
| People: face and voice prints, PIN records (only after People was switched on) | `<userData>/identity/<account>/identity.db`, keys in `identity_keys.json` beside it | AES-256-GCM per person, key wrapped by safeStorage | main only; never the page, the engine or the brain | never (section j) |
| People: names, roles, rules, consent records | the same `identity.db` | **none** (plain columns, by design) | main; the page gets names and roles | a recognised person's shown name, language and speaking style reach the model provider in the brain's turn note (section j) |
| Clipboard | read on demand (`clipboard-read`, brain tool `clipboard_read`); polled every 800 ms only when quick actions are on and the window is visible; only a SHA-256 fingerprint is kept in memory | — | main, page | the user's model provider when an action is clicked or the brain reads it |
| Files the user shares or the brain reads | where they are; chat attachments copied to `<userData>/voice-beta-attachments/` | none | — | the model provider (content in context) |
| Activity timeline (focused app names, away / back) | `<userData>/awareness/diary.json` | none | same-user processes; page via `awareness:snapshot` | the model provider when the digest is put in a prompt |
| Reminder prompts | `~/.claude/scheduled_tasks.json`; ids only in Task Scheduler | none | same-user processes | the model provider when a reminder fires in a live session |
| Research reports and source pages | `Documents\Jarvis Data\research\<date>-<slug>\` | none | user | the model provider |
| Background task folders | `Documents\Jarvis Data\tasks\<id>\` (state, transcript, files, result) | none | user | the model provider |
| Usage log | `Documents\Jarvis Data\usage\usage-YYYY-MM.jsonl` (provider, model, counts, cost; no prompt text) | none | user | never |
| Machine id, host name | `<userData>/machine-id.json` | none | — | Supabase (`events.device_id`, licence device) |
| Email address | `auth.json`, `account.json`, memory folder names | partly | — | Supabase |
| Location (lat / lon) | renderer | — | — | MET Norway (`weather:get`) |
| Logs | `<userData>/logs/axe-main.log`, `voice-beta.log`, `security.log` | none (redacted on write) | same-user processes; readable by the engine brain's file tools (not on the secret list); refused to the page by `fs-policy.js` | only if the brain reads them into a prompt |

---

## (a) A voice turn

### New lane, cloud speech (default)

| Step | Hop | Data | Stored? |
|---|---|---|---|
| 1 | Renderer → main: `voice-beta:start` | character prompt, agent tool list | no |
| 2 | Main → engine: `POST /beta/config` (loopback, token) | provider keys, brain choice, persona, skills, language, flags | engine memory only |
| 3 | Main → renderer | engine URL + token | renderer memory |
| 4 | Renderer → engine: `POST /api/offer`, then WebRTC on loopback | microphone audio | no |
| 5 | Engine → **Google** (`ears.py`, Gemini live transcription) | audio | per Google's terms |
| 6 | Engine: turn detection (`turns.py`, Silero VAD + Smart Turn, local) | audio | no |
| 7 | Engine → Claude Code CLI → **brain provider** (Anthropic / OpenRouter / Gemini via the local relay / Groq / user's Ollama) | system prompt (persona, memory index, skills, capability list), conversation, tool results | SDK transcript `<userData>/voice-beta-agent/projects/*/<id>.jsonl`, until "forget session" |
| 8 | Brain tool calls | see flows (b), (d), (f) | — |
| 9 | Engine → **Google** (Gemini TTS, `tts_gemini.py`) | reply text | no |
| 10 | Engine → renderer (WebRTC) → speakers; captions over the data channel | audio, text | the renderer stores the chat (`chats.json`); it no longer appends turns to Memory Core (flow d, Write 1) |
| 11 | Engine → main: stdout `run` event → `events` table (when a Supabase project is configured) | counts, route, tool **names**, duration; never text | Supabase `events` |
| 12 | Engine: `usage.py` | provider, model, token counts | `Jarvis Data/usage/*.jsonl`, kept |

### New lane, offline speech ("Voice without internet": Offline, or Auto when the brain is Ollama / no Gemini key / Google unreachable)

Steps 5 and 9 are replaced by local sherpa-onnx models (`offline_voice.py`: Whisper base or small for listening, Piper English / Mimic3 Bangla for speaking, from `voice-runtime/models/offline`). **Audio never leaves the PC.** The brain is still whatever provider is configured: only with Ollama is the whole turn local. `choose_speech()` decides once per session.

### Classic voice (removed 14 Dec 2026)

The classic page spoke to Google itself: Gemini Live over `wss://generativelanguage.googleapis.com`, with main swapping a placeholder key for the real one. That page is gone, and with it this path: the page's own code (`src/renderer`) opens no connection to Google or another model provider. For talking to the assistant, microphone audio now takes only the New lane path above (page → engine on loopback → Google in cloud speech mode, nobody in offline mode).

Still in the code, with no request from the page found: the key swap in `main.js: setupSession` (`key-proxy.js`, including the Gemini Live slot logic `liveSlotFromUrl`) and the Vertex token hook. A script in the page that held a placeholder could still use them (see SYSTEM_BOUNDARIES.md, boundary 1).

### Wake word

`wake_word_bg.py` holds the microphone while enabled. Offline mode (keyword model installed): a local spotter; nothing is transcribed or sent. Online mode: each phrase (up to 10 s) goes to Google's free speech endpoint and the text is checked for the wake name. On a hit, main shows the window and sends `wake-word-detected` to the page. In offline mode the words after the wake word are not captured.

## (b) A typed chat / work task

| Step | Hop | Data | Stored? |
|---|---|---|---|
| 1a | Typed chat (New lane): renderer → engine over the WebRTC data channel on loopback (`voiceSession.ts: sendText`), then flow (a) from step 7 | text, attachments | the page saves the chat to `chats.json` (`save-chats`) |
| 1b | Typed job on the work desk (the classic lane): renderer → `voice-beta:work-task` (`workDesk.ts`) | desk id, task id, task text, user name | the open job's state in the page's `sessionStorage` |
| 2 | Main → engine `POST /work/task` → `work.py` `Desk` → `AgentBrain(voice=False)` | task text | no session persistence for desks |
| 3 | Brain → provider; tools (PowerShell, Read, Write, Edit, Grep, Glob, WebFetch, app tools, screen) reviewed by `agent.py: _review` | commands, file contents, outputs | undo snapshots (last 10 changes) in `<userData>/voice-beta-agent/undo` |
| 4 | Engine → main stdout `work` events → `voice-beta:work` → renderer | steps and the final report, shown in the page | — |

Attachments: `voice-beta:stage-files` copies up to 5 files (≤ 50 MB each) into `<userData>/voice-beta-attachments/<stamp>/`; folders older than 14 days are swept on the next staging.

Update 14 Dec 2026: the classic page's Gemini chat (typed text sent from the page to Google, and the report handed back to Gemini) is gone. So is the older direct path Gemini tool → `system-exec-command` → `shell-runner.js` (PowerShell): the channel and the module were removed. No IPC channel hands command text from the page to a shell now; the brain's shell commands run in the engine, behind `safety.py`. (A local MCP connector still starts a program from a command line the user confirmed, checked by `command-policy.js`: `services/mcp/connectors.js`.)

## (c) A background task

| Step | Hop | Data | Stored? |
|---|---|---|---|
| 1 | Brain calls `mcp__tasks__start_task` (`tasks/tools.py`) | goal, agent name, workspace, priority, deadline | `Documents\Jarvis Data\tasks\<id>\task.json` |
| 2 | `tasks/runner.py` picks a brain with `brain_ladder.route()` (user's brain first, Ollama as fallback) and runs a restricted agent: no shell, no Write, no sub-agents; reads confined to the task folder; WebFetch to public hosts only (`tasks/guard.py`) | prompts, pages | `transcript.jsonl` (one line per round), `files/`, `result.md` |
| 3 | Engine → main stdout `task` → `voice-beta:task` → Task panel; → `phone-push.js: createPhoneTaskFeed` → Supabase broadcast `agent-tasks` on `remote-<uid>` | id, status, agent, goal, short detail, progress | not stored by Supabase (broadcast) |
| 4 | User commands (`voice-beta:tasks` → `/tasks/command`): list, cancel, pause, resume, steer, priority, answer | note ≤ 2000 chars | task.json |
| 5 | Crash recovery | tasks left "running" go back to the queue; a step marked started is verified, not re-run | — |

Third parties: the brain provider; any public site the task fetches; Supabase and the phone see the task goal text when signed in.
Retention: task folders are kept until deleted by the user.

## (d) Memory write and recall

Two stores run side by side.

**Memory Core (SQLite, `<userData>/memory/<account>/memory.db`)**

| Step | Hop | Data |
|---|---|---|
| Write 1 | Renderer → `memory:remember` (Memory page, the brain's `remember` app tool); the work desk's memory tools → main (`voice-beta-manager.js`) → the same store. `memory:append-turns` (conversation turns) is still handled, but since 14 Dec 2026 nothing in the page calls it | explicit memories (verbatim conversation turns have no writer at present) |
| Write 2 | `memory/secrets.js` replaces passwords, OTPs, card numbers, keys with `[redacted <kind>]` **before** the row is written | — |
| Write 3 | `memory/store.js`: provenance (`source`, confidence; guesses shown as "(maybe)"), near-duplicate and contradiction handling (nothing is deleted) | — |
| Write 4 | Consolidation jobs ask a model through the renderer: main → `memory:llm-request` → renderer → **its provider** → `memory:llm-reply`. Since 14 Dec 2026 main still sends the request, but no listener was found in `src/renderer`, so by code reading no memory text leaves this way and the request times out (not checked in the running app) | memory text |
| Write 5 | Background indexer → the user's **Ollama** `POST {url}/api/embed` (default model `nomic-embed-text`) → `memory_vectors` | memory text, 16 per batch |
| Recall 1 | Renderer → `memory:recall` (`memory:context` and `memory:recall-pack` are still handled; no caller in the page since 14 Dec 2026) | query text |
| Recall 2 | FTS5 word search (`memory/search.js`) + cosine over stored vectors; the query vector waits at most 700 ms on Ollama, then words only | query text → Ollama |
| Recall 3 | Result → renderer → into the model prompt | memories → provider |

**File memory (Markdown, `%APPDATA%\Jarvis\Memory\<account>\`)**

- The page: `file-memory:list` / `read` / `save` / `delete` → `file-memory/store.js` (virtual root, `realpath` confinement). The classic UI's `memory` tool channel `file-memory:tool` is still handled; nothing in the page calls it now.
- New lane: the engine gives this folder to the Claude Code CLI as its auto-memory directory (`agent.py: memory_options`); the brain reads and writes notes with its file tools. Main only passes the folder that `FileMemoryService` is actually running (`voice-beta-manager.js: _memoryDir`).
- Soul / world brains write notes there with append-only rules and a backup before each write.

Third parties: the brain provider (memory text in prompts), the user's Ollama (embeddings; may be a LAN host). Nothing goes to Supabase.
Retention: forever. Forgetting is soft unless `hard`; backups: 7 daily, 4 weekly, 12 monthly, plus a `.bak-v<n>` before each schema migration. Export / import go through a native file dialog (`memory:export`, `memory:import`).

## (e) API keys, from entry to use

```
App key store (Gemini, OpenRouter)                       Engine keys
Settings page ── save-*-token ──►  main                  profile menu / AI brain card ── voice-beta:save-config ──► main
                                   key-store.writeKeys                                    key-store (voice_beta.json)
                                   <userData>/*_key.json  (safeStorage)                   (safeStorage)
                                        │ decrypted once at start into a cache                 │
        ┌───────────────────────────────┼──────────────────────────┐                           │ POST /beta/config (loopback + token)
        ▼                               ▼                          ▼                           ▼
 page asks get-*-token            main's own calls           engine fallback             engine memory (config.Keys, repr=False)
 → gets a PLACEHOLDER             web-search,                getAppGeminiKey /            ├─ Pipecat services (speech, non-agent brains): header
 page calls provider              fetch-dashboard-data,      getAppOpenRouterKey          ├─ Claude Code CLI child: ANTHROPIC_API_KEY / AUTH_TOKEN in its env
 main swaps the real key          clipboard actions,                                      │    └─ tool shells: scrubbed (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1)
 in the header (key-proxy.js)     get-openrouter-models                                   └─ Gemini brain: CLI gets a ticket; relay adds the key in a header
```

Update 14 Dec 2026, left column of the diagram: the page's own code no longer calls a provider. It still asks `get-gemini-token` / `get-openrouter-token` (Settings, to know a key is saved) and gets the placeholder; the header swap in main is still installed, but no request from the page that carries a placeholder was found. In the third column the app's Gemini and OpenRouter keys are not only a fallback: `voice-beta-manager.js: _geminiKey, _openRouterKey` use them first and a copy in `voice_beta.json` second.

| Point | Rule | Code |
|---|---|---|
| Entry | Keys are typed into the page, so page script sees them at that moment | `src/renderer/features/settings` (AI keys) |
| Save | Refused when secure storage is unavailable; never overwrites an unreadable file; atomic | `key-store.js: writeKeys` |
| Read-back | The page never gets a real key: placeholders (`get-*-token`) or hints "set + last 4" (`voice-beta:get-config`). Exception since 9 Dec 2026: "Show saved key" in Settings returns one saved key to the page for a call with `confirmed: true` (refused while locked or signed out; logged as `key_viewed`) | `key-proxy.js: placeholderFor`; `voice-beta-manager.js: getConfig`; `services/key-reveal.js` |
| Use from the page | Real key inserted only for the provider's exact host and only when `Origin` is the app page; a sandboxed frame keeps the placeholder | `main.js: setupSession` |
| To the engine | Only keys for the chosen brain and fallback rungs; in the HTTP body, never on disk or the command line | `voice-beta-manager.js: _enginePayload` |
| To the sidecar | `JARVIS_COMPUTER_API_KEY` in the child environment | `computer-manager.js: _spawn` |
| Environment fallback | When no key file was ever saved, `main.js: readKeyValue` uses `GEMINI_API_KEY`, `OPENROUTER_API_KEY` … from the environment or `.env` | `main.js` |
| Logs | One redactor for all main log lines and the security log; engine sinks without variable dumps | `log-redact.js`, `server.py` |

Third parties: each key goes only to its own provider. Retention: until the user clears the field (an empty save is remembered as "cleared", so the environment fallback does not bring it back).

## (f) Research and the browser tool

**`deep_research`** (`research.py`)

| Step | Hop | Data |
|---|---|---|
| 1 | Brain's model splits the question into 3–6 sub-questions | question → provider |
| 2 | Search: the app's `web_search` (Gemini grounding or the session's provider); fallback **DuckDuckGo HTML** | sub-questions |
| 3 | Fetch each link with `safe_fetch.py` (public addresses only, pinned IP, caps); the user's own links and local `.txt/.md/.html/.pdf` from Documents / Desktop / Downloads | URLs → the sites |
| 4 | Draft by a model with **no tools**; every page wrapped as untrusted; quotes verified in code | page text → provider |
| 5 | Saved to `Documents\Jarvis Data\research\<date>-<slug>\` (`state.json`, `sources/NN.txt`, `report.md`); history for `past_research` | kept until deleted |

**`browse_*`** (`browser.py` ↔ `web-agent.js`)

| Step | Hop | Data |
|---|---|---|
| 1 | Brain tool → engine stdout `browser` event → main `_onBrowser` → `WebAgent.run` | action + arguments |
| 2 | Hidden window, in-memory session, public sites only | the site sees a normal Chromium visit from the user's IP; no cookies from elsewhere |
| 3 | Main → engine `POST /browser/result` | page text (≤ 30 000 chars), links, controls, optional screenshot |
| 4 | Engine wraps the text as untrusted, marks the turn tainted, returns it to the brain | page text → provider |

Nothing is stored (session in memory, closed after 5 idle minutes). Refused URLs go to `security.log`.

## (g) Phone session and push

| Step | Hop | Data |
|---|---|---|
| 1 | PC: `cloud-account:sign-in` / `:google` → **Supabase Auth** | email + password, or OAuth with PKCE |
| 2 | PC: `phone-link:info` starts the LAN HTTPS page and draws a QR code locally | URL |
| 3 | Phone loads the page (LAN or Cloudflare Pages), imports the Supabase client from **esm.sh**, signs in | email + password → Supabase |
| 4 | Both join realtime topic `remote-<uid>` (private; RLS) with presence keys `desktop` / `phone` | presence |
| 5 | Signalling: `earbud-offer / answer / ice` over the topic; ICE through **Google STUN** (and TURN when configured) | SDP, candidates (IP addresses) → Supabase, STUN |
| 6 | WebRTC audio phone ↔ renderer (DTLS-SRTP, peer to peer); photos over a data channel (≤ 3 MB) | audio, photos |
| 7 | The renderer feeds that audio to the assistant → flow (a). This half was inside the classic bundle, which was removed on 14 Dec 2026. No PC-side code for steps 4–7 (joining the topic, `earbud-*` signalling, the audio peer) was found in `src/renderer` or `electron/`; `phone/app.js` still has the phone side, and main still broadcasts the task feed (step 10). By code reading a phone voice session cannot connect now (not checked on a device) | — |
| 8 | Push setup: phone reads / creates `push_keys`, subscribes, upserts `push_subscriptions` (endpoint, keys, user agent, last seen) | → Supabase |
| 9 | Push send: brain tool `message_phone` → stdout `phone` → `phone-push.js: send` → **browser push services** (FCM / Mozilla / Apple) | text ≤ 300 chars, encrypted by Web Push |
| 10 | Task card: `broadcastTasks` on the topic (event `agent-tasks`) | up to 6 running / waiting tasks: goal, status, progress |
| 11 | Phone to-dos and notes: direct table access under RLS | rows |

Stored: Supabase holds the account, notes, to-dos, push keys and subscriptions. The phone keeps its session in browser storage and signs itself out after 30 days. Sign-out on the PC stops the LAN page and clears the task feed.

## (h) Reminders, including the OS scheduler

| Step | Hop | Data |
|---|---|---|
| 1 | User asks → brain calls `CronCreate`; the hook forces `durable: true` (`agent.py: _pre_tool_use`) | prompt text, schedule |
| 2 | Claude Code CLI writes `~/.claude/scheduled_tasks.json` | prompt text, cron expression |
| 3a | Voice session live: the harness injects the prompt into the session when due | → provider |
| 3b | App open, no session: `reminder-watch.js` (reads the file through `voice-reminders.js`) → `notify-center.js` → desktop notification, optional phone push; handled slots remembered in `<userData>/reminder-watch.json` | reminder text → push service when the phone option is on |
| 3c | App closed (installed build on Windows): `os-reminders.js` mirrors reminders due within 7 days into Task Scheduler `\Jarvis\reminder-<id>`; Windows runs `Jarvis.exe --reminder=<id>`; the app starts quietly and `reminderWatch.fireNow(id)` shows it | **only the id** reaches Windows |
| 4 | Quiet hours hold non-urgent alerts (max 20), per-key cooldown 30 min | — |

Retention: one-shot reminders go when fired; recurring ones end after 7 days (harness rule). Tasks whose reminder is gone are deleted at the next sync and at quit.

## (i) Logs and the security log

| Log | Writer | Content | Redaction | Rotation |
|---|---|---|---|---|
| `<userData>/logs/axe-main.log` | every `console.*` in main, plus renderer warnings / errors (first 600 chars) | one line format: time, level, `[component]`, message, `cid=` | `log-redact.js` on every line (Google, Anthropic, OpenAI, OpenRouter, Groq keys, JWTs, Bearer / Basic, Supabase secrets, `key=` pairs) | at 3 MB → `axe-main.old.log` (one generation) |
| `<userData>/logs/voice-beta.log` | engine (loguru) | engine events with correlation ids (`logcid.py`); no variable dumps | `diagnose=False`, key fields `repr=False`, `audit.py: redact` | 5 MB, 3 files |
| `<userData>/logs/security.log` | `security-log.js` | JSON lines: `ipc_refused`, `nav_blocked`, `command_blocked`, `tool_denied`, `approval`, `web_agent_blocked`, `web_agent_refused`, `key_proxy_refused` (stored as an unknown kind) | every value redacted and capped at 500 chars | 2 MB, 3 old files |
| Engine stderr | kept in memory (tail) by `voice-beta-manager.js` for error messages | — | — | — |
| Smoke screenshots | `<userData>/logs/smoke.png`, `step-*.png` (smoke runs only) | window pictures | none | overwritten |

What is deliberately not logged: clipboard text, command text on a policy block in main (rule name only), voice task text shown on the HUD.

Who reads them: the status panel shows the last 50 security entries (`security:recent`). The page cannot read `<userData>` through `read-file-content` (`fs-policy.js` refuses every AppData folder; `system-fs-op` was removed on 14 Dec 2026). The engine brain can: `safety.py: review_file` refuses secret files and face prints only, so logs, `chats.json` and session transcripts are readable by its Read / Grep tools and by shell commands. Nothing uploads logs. `events` telemetry to Supabase is separate (flow a, step 11) and carries no text.

Gap: the security log does not record sign-ins, sign-outs, key saves or skill saves although the kinds exist.

---

## (j) People (several people, one Jarvis)

Written 19 Dec 2026 from the worktree `people-fixes`. Plan and decisions: [MULTI_USER_IDENTITY_PLAN.md](MULTI_USER_IDENTITY_PLAN.md). Channels: [IPC_CHANNELS.md](IPC_CHANNELS.md), "People and identity".

People is off by default. Until it is switched on for the first time **nothing below exists on disk**: the service only looks for the database file. Switching People off keeps everything stored; only deleting people, withdrawing consent or `identity:reset` removes data.

### What exists and where

There is one People set per local account of this installation (D9), in `<userData>/identity/<account>/`. `<account>` is the local account's email address or `local`, cleaned to safe file-name characters.

| Data | Where | Sealed with | Notes |
|---|---|---|---|
| Profiles: name, nickname, relationship, role, language, speaking style, enabled, the "memory with others around" choice, times | `identity.db`, table `profiles` | **not sealed** | plain text by design: the store seals only prints and PIN records. A smoke run found the Owner's name once in the file |
| Per-person rule overrides | `identity.db`, `permissions` | not sealed | action and effect only |
| Consent records | `identity.db`, `consents` | not sealed | per kind (face, voice, memory): yes or no, the wording's version, time, `recorded_by` (the proven person's id or `unproven`) |
| Face prints | `identity.db`, `templates` (modality `face`) | AES-256-GCM under the person's key, bound to the person and the kind | SFace, 128 numbers per sample, 3 to 12 samples; model name and version stored beside them. No picture is kept |
| Voice prints | `identity.db`, `templates` (modality `voice`) | as face prints | CAM++ speaker prints, 4 to 10 per person; model name and version stored. No recording is kept |
| PIN records | `identity.db`, `credentials` | as face prints | Face Lock's scrypt hash, with the failed-try count and the wait |
| Settings | `identity.db`, `meta` | not sealed | on / off, rules stage, recognition on / off, person memory, the system-prompt switch, the camera watch and its period |
| Person keys | `identity_keys.json` | safeStorage (DPAPI on Windows, the keyring on Linux), through `key-store.js` | one random 256-bit key per person. Without it that person's rows cannot be opened, in a backup copy too |
| Stage marker | `identity_state.json` | not sealed | `{ on, mode }` only, so a store that cannot be opened is not taken for "People off" |
| Each person's own memory (only with "each person has their own memory" on, and that person's memory consent) | `<userData>/identity/<account>/people/<profile id>/memory/`: a memory database and a notes folder of their own | **not sealed** (the same as the Owner's memory) | The Owner's memory stays the app's existing memory, where it always was |
| Who made a scheduled prompt | `<userData>/voice-beta-agent/identity_schedules.json` | not sealed | the profile id and the first 120 characters of the prompt, up to 200 entries, kept up to 400 days. Written only while People is on |
| Audit entries | `<userData>/logs/security.log` | hash-chained, redacted, as every entry there | kinds `identity_change`, `identity_auth`, `identity_state`, `identity_policy`, plus `key_viewed`. Profile ids, roles, actions, effects, reasons, tool names; never a print, a PIN, a score or a person's name |

Held in main's memory only, never written: opened prints (a cache while People and recognition are on), the prints of a voice enrolment in progress (dropped on finish, cancel, or after 10 minutes), the verdict of each stretch of speech (5 minutes) and who was heard (10 minutes), the faces of the last looks, proofs and sessions. Proof and session do not survive a restart.

### How it moves

- **Face.** The page opens the camera for about two seconds per look (only with "Use the camera to see who is here" on, a usable face scan, and Jarvis unlocked and visible), turns each face into a print in the page, and sends the prints to main (`identity:observe-faces`). Main compares and keeps only the verdict. No picture leaves the page or is kept.
- **Voice enrolment.** The page records one sentence and sends it to main as 16-bit PCM (`identity:voice-sample`). Main hands it to the local engine over loopback, which returns one print. The recording is not kept anywhere; the print stays in main.
- **Live speech.** While speaker prints are in use, the engine makes one print per finished stretch of speech from the audio it already has and writes it to main on stdout. Main matches it and keeps only the verdict. The engine keeps no print.
- **Rules.** Before every tool call the engine asks main (`identity_ask` on stdout); main answers with effect, stage, reason and the profile id the request was judged as. The engine keeps that id only to tag a schedule made in the same turn; the model never sees it.
- **Who the brain is talking to.** Main tells the engine, per channel, whether a known person is there, their shown name, language and speaking style, and whether their memory may be used (`POST /beta/identity/speaker`). The engine puts the name, language and style into a note on that person's line. **That note goes to the model provider with the turn** (Gemini, Anthropic, OpenRouter, or nobody with a local Ollama brain). No id, print or role is sent.
- **Memory.** With person memory on, a person's own memories and notes are read and written only while they are recognised and their memory is open, and they go to the model provider in prompts exactly as the Owner's memory does today.

### What never leaves the PC

Face prints, voice prints, PIN records, keys, match scores, recordings and camera pictures. They never go to Supabase, the phone, the model provider or any log. The speaker model runs on the PC.

### What is deleted, and when

| Event | What goes |
|---|---|
| Consent for face or voice withdrawn | that kind's prints at once; the person gets a new key and the rows that stay are sealed again under it, then the old key goes. A live PIN proof stays |
| "Remove samples" (`identity:biometric-clear`) | that kind's prints, as above; consent stays |
| Memory consent withdrawn | nothing is read or written for that person any more; what was kept stays until it is deleted (next rows) |
| "Delete memory" (`identity:memory-delete`) | the person's own memory folder. The Owner's memory is not deleted from here |
| A person deleted | their profile, prints, PIN, overrides, consent records, key and own memory folder |
| Keys lost for good, then `identity:reset` | every person, print, PIN, rule, consent record and key, and each person's memory folder. The Owner's (account's) memory stays |
| People switched off | nothing; matching stops and every proof ends |

Removed rows are overwritten in the file (`secure_delete`), and the database uses a rollback journal, not a write-ahead log, so no copy of a removed row stays beside it. A copy of the database made earlier (a backup) still holds sealed rows, but without the deleted key they cannot be opened. The names in such a copy are plain text.

### Who can see what

| Who | Sees |
|---|---|
| Anyone at the app, People off | that People is off; no list of people |
| Anyone at the app, People on, not proven | the shown name of whoever is recognised now (the chip), and a short row per person: id, shown name, role, enabled, whether they have a PIN |
| A proven person who does not manage people | their own whole profile (consent, sample counts, rules); short rows for the others |
| A proven Owner or Admin (or anyone the Owner let manage people) | every profile, with consent, sample counts and rules. Never a print, a PIN or a score |
| Memory counts | the person themself, or a recognised Owner or Admin: counts and the paused state only, never a word |
| Memory content | the person themself (through Jarvis while recognised, or an export after a proof). An Admin cannot read another person's memory; the Owner can delete it but not read it |
| The engine brain | the turn note above; never the People files. Its shell commands and file tools are refused inside the app's data folder (`safety.py`, best effort, SA-04), which holds `identity/` |
| Other programs of the same Windows user | the database file and its plain columns (names, roles, rules); the prints and PIN records only with the user's DPAPI key, like every safeStorage secret |

Not verified: none of this has been checked with real people, a real camera or a real microphone. The byte scan after the 19 Dec smoke run is the only check on disk: a deleted person's name was found 0 times in the identity files, and no `-wal` or `-journal` file was left.
