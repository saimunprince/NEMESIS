# Data Flow

Which data moves where in Jarvis, where it rests, which third parties receive it, and how long it is kept. Written 3 Dec 2026 from the code. `<userData>` = `%APPDATA%\jarvis`.

Related: [ARCHITECTURE_MAP.md](ARCHITECTURE_MAP.md) (stores and services), [SYSTEM_BOUNDARIES.md](SYSTEM_BOUNDARIES.md) (checks at each hop).

**Retention in one line:** almost nothing expires on its own. Logs rotate by size, attachments are swept after 14 days, the activity timeline keeps 18 hours, undo keeps 10 changes, memory backups are thinned (7 daily / 4 weekly / 12 monthly). Conversations, memories, notes, research, task folders, usage logs and session transcripts stay until the user deletes them. Uninstalling keeps `<userData>` (`deleteAppDataOnUninstall: false`).

## Sensitive data inventory

| Item | Where it lives | Protected at rest | Who can read it | Leaves the PC to |
|---|---|---|---|---|
| Provider API keys (Classic: Gemini, Groq, OpenAI, OpenRouter) | `<userData>/secret_key.json`, `groq_key.json`, `openai_key.json`, `openrouter_key.json`; decrypted cache in main's memory | safeStorage (DPAPI) | main process; same-user processes via DPAPI; **not** the page (placeholders only) | the provider, in request headers |
| Provider API keys (engine: Anthropic, Gemini, Groq, OpenRouter) | `<userData>/voice_beta.json`; engine memory; Claude Code CLI child environment | safeStorage | main, engine, CLI process; tool shells see them scrubbed | the provider |
| Vertex bearer token | main memory only (`register-vertex-token`) | — | main; the page supplied it | Google (`wss://*.aiplatform.googleapis.com`) |
| Engine token (per launch) | main memory, engine memory, **renderer memory** | — | those three; removed from the engine's environment | nowhere |
| Bridge token, local-data key (per launch) | main memory (local-data key also given to the page) | — | main, page | nowhere |
| Gemini relay ticket | engine memory, CLI child environment | — | engine, CLI | nowhere (loopback) |
| Supabase session (access + refresh token) | `<userData>/account.json`; the access token is also given to the page (`jarvis-cloud-token`); the phone keeps its own in browser storage | safeStorage on the PC | main, page, phone | Supabase |
| Account password | typed in the preload card or on the phone; never stored | — | — | Supabase, once, over HTTPS |
| VAPID key pair (push) | Supabase table `push_keys` (public **and private** key) | Supabase RLS (own row) | any session of the account, including the phone page | — |
| Phone page TLS key | `<userData>/phone-cert.json` | **none** | same-user processes | — |
| TURN link with its key | `phone.local.json` (build machine) → the hosted phone page's `config.json` | none | anyone who loads the hosted phone page | — |
| Microphone audio (New lane) | not stored; streamed renderer → engine over loopback WebRTC | — | engine | Google (Gemini transcription) in cloud speech mode; nobody in offline mode |
| Microphone audio (Classic lane) | not stored | — | renderer | Google (Gemini Live) |
| Microphone audio (wake word) | not stored | — | wake process | nobody (offline spotter); **Google Web Speech, every phrase heard**, in online mode |
| Microphone audio (phone) | not stored | — | phone, renderer | peer-to-peer WebRTC; relayed through TURN when needed |
| Conversation text | `<userData>/memory/<account>/memory.db` (verbatim turns, secrets redacted), `chats.json`, `history.json`, `<userData>/voice-beta-agent/projects/*/<session>.jsonl` (SDK transcripts incl. tool calls and results) | none | same-user processes; the page through IPC; **the engine brain's file tools** (`safety.py` refuses only secret files and face prints, not the rest of `<userData>`) | the model provider (as context) |
| Memories and notes | `memory.db`; `%APPDATA%\Jarvis\Memory\<account>\*.md`; `Documents\Jarvis Data\MEMORY.md`, `SOUL.md`, `USER.md` | none | same-user processes; the brain (by design) | the model provider (in prompts); the user's Ollama (embeddings); Supabase for synced notes / to-dos |
| Screenshots (brain's screen tools, awareness, `desktop-screenshot`, sidecar) | memory only; smoke runs write PNGs to `<userData>/logs` | — | engine / renderer / sidecar | the model provider that plans or answers (Anthropic, OpenRouter, Google) |
| Camera photos | memory; kept only when the user says so → memory folder (photo memory) | none | same-user processes | the model provider when the brain "looks" |
| Face Lock templates + PIN hash | `<userData>/face_lock.json` (128-number vectors, scrypt hash) | safeStorage | main | never |
| Face-recognition templates + enrol photo | `%APPDATA%\Jarvis\Faces\<account>.json`, `-<id>.jpg` | **none (by design, so a Windows reinstall does not lose them)** | same-user processes; denied to the brain's tools by `safety.py` | never (the brain gets one line: "the user is at the camera") |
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
| 10 | Engine → renderer (WebRTC) → speakers; captions over the data channel | audio, text | renderer may store the chat (`chats.json`) and append turns to memory (flow d) |
| 11 | Engine → main: stdout `run` event → `events` table (when a Supabase project is configured) | counts, route, tool **names**, duration; never text | Supabase `events` |
| 12 | Engine: `usage.py` | provider, model, token counts | `Jarvis Data/usage/*.jsonl`, kept |

### New lane, offline speech ("Voice without internet": Offline, or Auto when the brain is Ollama / no Gemini key / Google unreachable)

Steps 5 and 9 are replaced by local sherpa-onnx models (`offline_voice.py`: Whisper base or small for listening, Piper English / Mimic3 Bangla for speaking, from `voice-runtime/models/offline`). **Audio never leaves the PC.** The brain is still whatever provider is configured: only with Ollama is the whole turn local. `choose_speech()` decides once per session.

### Classic lane

| Step | Hop | Data |
|---|---|---|
| 1 | Renderer ↔ **Google** `wss://generativelanguage.googleapis.com` (Gemini Live) | microphone audio, system prompt, tool declarations, tool results; main swaps the placeholder key for the real one (`key-proxy.js`) |
| 2 | Gemini tool calls → renderer → IPC | `system-*`, `desktop-*`, `memory:*`, `file-memory:*`, `voice-beta:work-task` … |
| 3 | PC work → flow (b) | |

### Wake word

`wake_word_bg.py` holds the microphone while enabled. Offline mode (keyword model installed): a local spotter; nothing is transcribed or sent. Online mode: each phrase (up to 10 s) goes to Google's free speech endpoint and the text is checked for the wake name. On a hit, main shows the window and sends `wake-word-detected` to the page. In offline mode the words after the wake word are not captured.

## (b) A typed chat / work task

| Step | Hop | Data | Stored? |
|---|---|---|---|
| 1 | User types in the Classic chat → renderer → **Google** (Gemini) | text, attachments | `chats.json` / `history.json` |
| 2 | Gemini decides on `agent_task` → renderer → `voice-beta:work-task` | desk id, task id, task text, user name | — |
| 3 | Main → engine `POST /work/task` → `work.py` `Desk` → `AgentBrain(voice=False)` | task text | no session persistence for desks |
| 4 | Brain → provider; tools (PowerShell, Read, Write, Edit, Grep, Glob, WebFetch, app tools, screen) reviewed by `agent.py: _review` | commands, file contents, outputs | undo snapshots (last 10 changes) in `<userData>/voice-beta-agent/undo` |
| 5 | Engine → main stdout `work` events → `voice-beta:work` → renderer | steps and the final report | — |
| 6 | Renderer → Gemini | the report, to be spoken or shown | chat history |

Attachments: `voice-beta:stage-files` copies up to 5 files (≤ 50 MB each) into `<userData>/voice-beta-attachments/<stamp>/`; folders older than 14 days are swept on the next staging.

The older direct path still exists: Gemini tool → `system-exec-command` → `shell-runner.js` (PowerShell), checked only by `command-policy.js`.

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
| Write 1 | Renderer → `memory:append-turns` / `memory:remember` | conversation turns, explicit memories |
| Write 2 | `memory/secrets.js` replaces passwords, OTPs, card numbers, keys with `[redacted <kind>]` **before** the row is written | — |
| Write 3 | `memory/store.js`: provenance (`source`, confidence; guesses shown as "(maybe)"), near-duplicate and contradiction handling (nothing is deleted) | — |
| Write 4 | Consolidation jobs ask a model through the renderer: main → `memory:llm-request` → renderer → **its provider** → `memory:llm-reply` | memory text |
| Write 5 | Background indexer → the user's **Ollama** `POST {url}/api/embed` (default model `nomic-embed-text`) → `memory_vectors` | memory text, 16 per batch |
| Recall 1 | Renderer → `memory:recall` / `memory:context` / `memory:recall-pack` | query text |
| Recall 2 | FTS5 word search (`memory/search.js`) + cosine over stored vectors; the query vector waits at most 700 ms on Ollama, then words only | query text → Ollama |
| Recall 3 | Result → renderer → into the model prompt | memories → provider |

**File memory (Markdown, `%APPDATA%\Jarvis\Memory\<account>\`)**

- Classic: the `memory` tool → `file-memory:tool` → `file-memory/store.js` (virtual root, `realpath` confinement).
- New lane: the engine gives this folder to the Claude Code CLI as its auto-memory directory (`agent.py: memory_options`); the brain reads and writes notes with its file tools. Main only passes the folder that `FileMemoryService` is actually running (`voice-beta-manager.js: _memoryDir`).
- Soul / world brains write notes there with append-only rules and a backup before each write.

Third parties: the brain provider (memory text in prompts), the user's Ollama (embeddings; may be a LAN host). Nothing goes to Supabase.
Retention: forever. Forgetting is soft unless `hard`; backups: 7 daily, 4 weekly, 12 monthly, plus a `.bak-v<n>` before each schema migration. Export / import go through a native file dialog (`memory:export`, `memory:import`).

## (e) API keys, from entry to use

```
Classic keys                                             Engine keys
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

| Point | Rule | Code |
|---|---|---|
| Entry | Keys are typed into the page, so page script sees them at that moment | bundle Settings; preload brain card |
| Save | Refused when secure storage is unavailable; never overwrites an unreadable file; atomic | `key-store.js: writeKeys` |
| Read-back | The page never gets a real key: placeholders (`get-*-token`) or hints "set + last 4" (`voice-beta:get-config`) | `key-proxy.js: placeholderFor`; `voice-beta-manager.js: getConfig` |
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
| 7 | The renderer feeds that audio to the assistant → flow (a). This half is inside the bundle and was not traced line by line | — |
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

What is deliberately not logged: typed text (`keyboard-type` logs a count), clipboard text, command text on a policy block in main (rule name only), voice task text shown on the HUD.

Who reads them: the status panel shows the last 50 security entries (`security:recent`). The page cannot read `<userData>` through `system-fs-op` / `read-file-content` (`fs-policy.js` refuses every AppData folder). The engine brain can: `safety.py: review_file` refuses secret files and face prints only, so logs, `chats.json` and session transcripts are readable by its Read / Grep tools and by shell commands. Nothing uploads logs. `events` telemetry to Supabase is separate (flow a, step 11) and carries no text.

Gap: the security log does not record sign-ins, sign-outs, key saves or skill saves although the kinds exist.
