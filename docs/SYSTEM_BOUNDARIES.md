# System Boundaries

Where trust changes hands in Jarvis, what crosses each line, what is checked, where the check lives, and what is **not** checked. Written 3 Dec 2026 from the code; corrected 14 Dec 2026 for the removal of the classic interface and of the main-process handlers only it called (commits `6d56822`, `bf2a054`); section 5 extended 21 Dec 2026 for the workspace plan's Phase H (map tiles, workspaces store, engine bridge, browser limits). Citations are `file: function`.

Read [ARCHITECTURE_MAP.md](ARCHITECTURE_MAP.md) first for the processes. Risks are rated in [THREAT_MODEL.md](THREAT_MODEL.md).

## Summary

| # | Boundary | Main control | Kind of control | Biggest known gap |
|---|---|---|---|---|
| 1 | Renderer ↔ main | IPC sender gate + channel allowlist + CSP | structural | A script in an app page gets every allowlisted channel; `'unsafe-inline'` is allowed |
| 2 | Main ↔ voice engine | loopback + per-launch token + stdout events | structural | The token is also handed to the renderer |
| 3 | Engine ↔ model providers | keys in memory / child env, env scrub for tool shells | structural + best effort | The provider sees everything the brain reads; the CLI process holds the key |
| 4 | Engine brain ↔ shell, files, screen | `safety.py` deny list, optional approval, optional taint gate, skill permissions | **deny list / heuristic** | Approval and taint gate are OFF by default; screen typing bypasses the deny list |
| 5 | Main ↔ web-agent session | separate in-memory session, public-address checks, no credentials typing | structural | Page text reaches the brain; purchase detection is by button wording |
| 6 | App ↔ phone | Supabase auth + RLS on a private realtime topic; WebRTC | structural (server-side) | Account password = remote microphone to an assistant with a shell |
| 7 | App ↔ OS | safeStorage, Task Scheduler with id-only arguments, Face Lock | structural | Any process running as the user can read everything |
| 8 | Computer sidecar ↔ desktop | AST action allow-list, stale-screen check, Esc stop | structural + heuristic | No rule on *what* is clicked or typed |
| 9 | Build / install | fuses, ASAR integrity, pinned model hashes | structural | Python code and venvs outside the asar are unverified; no code signing |

---

## 1. Renderer ↔ main

**What crosses:** IPC calls on every allowlisted channel (list and totals in [IPC_CHANNELS.md](IPC_CHANNELS.md)), events from main, HTTP to the page server and bridge, requests to the engine and to model providers that pass through the session's `webRequest` hooks. Since 14 Dec 2026 the page's own code (`src/renderer`) sends no request to a model provider; the hooks for them are still installed.

| Control | What is checked | Where |
|---|---|---|
| Process isolation | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webviewTag: false`, DevTools only in dev (F12 and Ctrl+Shift+I swallowed) | `main.js: baseWebPreferences`, `createMainWindow` |
| IPC sender gate | Every `ipcMain.handle` / `ipcMain.on` registration is wrapped once: the sender must be a **top frame** whose origin equals the local page server | `main.js` top block (`trusted`, `refuse`); `services/url-guard.js: isAppUrl` |
| Channel allowlist | `invoke` / `send` refuse names outside the generated set | `preload.js: isAllowed` |
| Navigation | `will-navigate` and main-frame `will-redirect` to anything but the app origin are cancelled (https / mailto open outside); `window.open` denied; `<webview>` attach prevented. Exempt: the web agent's page and the Jarvis Browser's tabs (no preload, own session), which follow their own guards instead (section 5) | `main/nav-guard.js: installAppNavigationGuard` (from `main.js: app.on('web-contents-created')`), `openOutside`; exemption `services/browser/guards.js: isGuarded` |
| Visual Hub frames | A sandboxed srcdoc page may not navigate itself or a child frame | `services/frame-guard.js: shouldBlockFrameNavigation` |
| CSP (app pages only) | `default-src 'self'`; `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:`; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'` | `main.js: setupSession` |
| Permissions | media, camera, microphone, clipboard, notifications only for app pages; `getDisplayMedia` returns nothing | `main.js: setupSession` |
| Keys | The page receives placeholders; main swaps in the real key in `x-goog-api-key` / `Authorization: Bearer` only when the request's `Origin` is the app page and the host is exactly the provider's | `services/key-proxy.js: placeholderFor, rewriteHeaders`; `main.js: setupSession` (`onBeforeSendHeaders`) |
| Page server | Loopback only; path must stay inside `dist/` | `services/static-server.js`, `services/path-guard.js: isInside` |
| Bridge (`/__api/*`) | `Host` must be the socket's own, `Origin` the page server's; `Origin: null` needs the per-launch `X-Jarvis-Bridge` token that main adds to in-app requests | `services/api-bridge.js: checkCaller`; `main.js: setupSession` |
| Per-handler rules | File paths: `services/fs-policy.js` (`createFsPolicy`, `checkOpenTarget`); argument shape: `main/ipc/validate.js`, `main/ipc/channel-checks.js`. The command, process-kill and fetch rules guarded channels that were removed on 14 Dec 2026 (`system-exec-command`, `kill-process`, `http-fetch`): `process-policy.js` is gone; `command-policy.js: checkCommand` now checks only a local MCP connector's command line (`services/mcp/connectors.js`); `safe-fetch.js: safeFetch` serves `page-watch.js` and `mail-calendar/ics-sources.js` | per handler |
| Window-bound channels | Face Lock and face enrol / rename / forget only from the main window; presence / gesture `send` channels only from their own window | `main/ipc/facelock-handlers.js: withManager`; `main/ipc/visual-memory-handlers.js: call({mainOnly})`; `services/desktop-presence.js: _fromMain, _fromOverlay`; `services/gesture-control.js: _fromHud` |
| Skill save | Native dialog in main naming new permissions | `main/ipc/skills-handlers.js: saveSkill` |

**Not checked (known gaps)**

- **The allowlist is not a privilege boundary.** It contains every handled channel, and it is the same for every window. Any script that runs in an app-origin top frame can take screenshots, read files under the read policy, and start brain tasks: a work-desk job (`voice-beta:work-task`) reaches PowerShell, files and the screen through the engine brain, behind boundary 4 only, and `computer:run` starts the screen-control sidecar (boundary 8). The direct channels for shell commands, mouse, keyboard, process kill and file writes (`system-exec-command`, `desktop-mouse-*`, `desktop-scroll`, `keyboard-*`, `kill-process`, `system-fs-op`, `http-fetch`, `desktop-open-application`) were removed on 14 Dec 2026. The robotjs mouse and keyboard calls left in main are in gesture control only (`gesture:*`, `services/gesture-motor.js`, driven by the camera). Channels added after this document was written (`chrome:*`, `connectors:*`, `routines:*`, `mail-calendar:*`, `meeting:*`) are on the same allowlist and are not assessed here.
- **`'unsafe-inline'` scripts are allowed** (kept for Visual Hub pages). An HTML injection into the main document (for example model output rendered without escaping by the page) would execute. Until 14 Dec 2026 the page was a bundle with no readable source. It is now built from `src/renderer` (React), so its output escaping can be read; a search on that day found no `dangerouslySetInnerHTML` and no `innerHTML` outside tests. A full review of the page's rendering has not been done.
- `connect-src *`, `img-src *`, `media-src *`, `frame-src https: http:`: a script in the page can send data anywhere.
- `electronAPI.on()` is unfiltered: page script can read every main → renderer event, including `clipboard-actions:offer` (clipboard text) and `voice-beta:approve` (approval id).
- **Approval answers come from the page** (`voice-beta:approve-answer`). The banner is drawn by the page itself (`src/renderer/features/approval/ApprovalBanner.tsx`); page script can click it or call the channel directly. It protects against a prompt-injected *model*, not against a compromised *page*.
- A top frame at `about:blank` counts as an app page (`isAppUrl`).
- `system-exec-command` (no dialog, no rate limit) was removed on 14 Dec 2026. `command-policy.js`, a deny list with the same limits as boundary 4, remains as the check on a local MCP connector's command line.
- When this was written, 22 channels validated nothing and 75 only partly. Since `50e081b` every channel checks its argument; some are still rated `partial` (current totals in IPC_CHANNELS.md). The `save-*` JSON writers accept any size. `save-imported-folders` is unvalidated and its content becomes read / open roots for `fs-policy.js` (drive roots, system folders and UNC entries are ignored).
- `jarvis-cloud-token` returns the Supabase session JWT to the page; `voice-beta:start` returns the engine token.
- The key proxy stops the page from *reading* provider keys, not from *using* them: page script can call Gemini and OpenRouter at the user's cost. This holds after 14 Dec 2026 although the page's own code no longer calls either: `get-gemini-token` / `get-openrouter-token` still hand out placeholders and `main.js: setupSession` still swaps them. Also, since 9 Dec 2026 `keys:show-saved` returns a saved key to the page for a call with `confirmed: true` (`services/key-reveal.js`; refused while locked or signed out).
- PDF, DOCX and XLSX parsers run in the main process (`read-file-content`), capped at 25 MB but not sandboxed.
- `.env` in the working folder is loaded in packaged builds too, and `main.js: readKeyValue` falls back to environment keys when no key file exists.

---

## 2. Main ↔ voice engine

**What crosses:** main → engine: HTTP requests with settings, provider keys (`POST /beta/config` body), prompts, tool results, approval answers, browser results. Engine → main: JSON lines on stdout. Renderer → engine: WebRTC audio, `POST /api/offer`, `POST /beta/tool-result`, `POST /beta/turn`.

| Control | What is checked | Where |
|---|---|---|
| Bind | `127.0.0.1`, kernel-chosen port; the listening socket is handed to uvicorn | `jarvis-voice/server.py: __main__` |
| Token | 32 random bytes per launch, passed in the environment, **popped from `os.environ` at import** so no child inherits it; constant-time compare on every route | `voice-beta-manager.js: _spawn, engineLaunch`; `server.py: TOKEN, require_token` |
| Relay ticket | `/relay/gemini/*` skips the engine token but needs its own ticket (constant-time), checked before the body is read | `gemini_relay.py: route_for` |
| Body size | 2 MB default, 8 MB for `/beta/tool-result`, 64 MB for the relay; streamed bodies counted | `server.py: BodySizeLimit, body_cap` |
| Parent watch | Engine exits when the app's PID is gone | `server.py: _watch_parent` |
| Clean environment | `ANTHROPIC_*`, `CLAUDE_*`, `PYTHONHOME`, `PYTHONPATH` removed before spawn; the SDK gets its own home (`<userData>/voice-beta-agent`) | `voice-beta-manager.js: engineLaunch`; `agent.py: base_env` |
| Events from the engine | Only known event names are handled; ids are pattern-checked; `security` events limited to `tool_denied`, `command_blocked`, `approval`; strings clipped | `voice-beta-manager.js: _spawn` (readline handler), `_onBrowser`, `_onApprove` |
| Approval ids | 32-hex, single use, expire; an answer is forwarded only for an id main is holding | `services/approval-requests.js: createApprovalRequests, answerBody`; `voice-beta-manager.js: answerApproval`; `approval.py: Approvals.resolve` |
| Memory folder | The folder the engine may use as auto-memory must equal the one `FileMemoryService` is running | `voice-beta-manager.js: _memoryDir`; `soul.py: _memory_dir` |
| Supervision | Restart with backoff, crash-loop limit, no restart after `fatal` | `services/supervisor.js: createSupervisor` |

**Not checked (known gaps)**

- **The renderer holds the engine token** (returned by `voice-beta:start` so the page can open WebRTC and post tool results). With it, page script can call every engine route directly, including `/beta/config` (swap brain or keys, turn approval off) and `/work/task`. Boundary 2 is therefore only as strong as boundary 1.
- CORS allows any `localhost` / `127.0.0.1` port and `Host` is not checked (`server.py`). Not exploitable without the token.
- Results of app tools come from the renderer (`/beta/tool-result`); the engine treats them as tool output. Only `web_search` and `clipboard_read` are wrapped as untrusted (`agent.py: UNTRUSTED_APP_TOOLS, wrap_untrusted`).
- `world.py: _memory_dir` accepts any existing absolute folder from the request (main pins it; the engine does not).
- Any local process that can read the engine's memory or the app's (same user) can take the token. See boundary 7.

---

## 3. Engine ↔ model providers

**What crosses:** outbound: system prompts (persona, memory notes, skills), conversation text, tool results (file contents, command output, web pages, screenshots, camera photos), microphone audio (cloud speech). Inbound: model text and **tool calls**.

| Control | What is checked | Where |
|---|---|---|
| Keys reach the engine only in memory | `POST /beta/config`; only keys for the chosen brain and its fallback rungs are sent | `voice-beta-manager.js: _enginePayload, _fallbackPayload` |
| Keys hidden from tool shells | `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` makes the CLI strip its credentials from commands its tools start | `agent.py: base_env` |
| Gemini key never reaches the CLI | The CLI talks to a local relay with a ticket; the engine adds the real key in a header | `gemini_relay.py` |
| Keys out of logs | loguru `diagnose=False, backtrace=False`; key fields `repr=False`; redaction | `server.py` (logger sinks), `config.py`, `audit.py: redact`, `logcid.py` |
| User's own Claude settings kept out | `setting_sources=[]`, separate `CLAUDE_CONFIG_DIR`, bundled skills and skill shell execution disabled | `agent.py: _options, base_env, SKILL_SETTINGS` |
| Model output is never trusted to authorise | Every tool call goes through the review hook (boundary 4) | `agent.py: _pre_tool_use, _can_use_tool` |
| Retired models | Swapped only inside the same provider, family and tier | `model_catalog.py: resolve_model` |
| Provider failure | Circuit breaker and ordered fallback | `brain_ladder.py`, `provider_health.py` |
| Usage log has no prompt text | Counts, model, cost only | `usage.py: record` |

**Not checked (known gaps)**

- The provider receives everything the brain reads in a session. There is no content filter on the way out except: secret files are refused to the read tools (boundary 4), and Memory Core redacts passwords / card numbers before they are stored (`memory/secrets.js`), which only helps for text recalled later.
- The CLI process itself holds the Anthropic / OpenRouter key in its environment (`tasks.runner.Route.env` and the fallback rung env are not `repr=False`). Moving all providers behind the local relay is open.
- A provider (or anything that can alter its responses) fully controls the brain's tool calls. Only boundary 4 stands behind it.
- An Ollama URL may be any `http(s)` host the user typed, including LAN hosts, with no authentication and usually no TLS.
- The offline speech models and the engine's Python dependencies are trusted as installed (boundary 9).

---

## 4. Engine brain ↔ tools (shell, files, screen, tasks, schedules)

This is the boundary that matters most: the brain has PowerShell, Write / Edit, screen control, background agents and scheduled prompts, and by the owner's decision (3 Nov 2026) **clear commands run without asking**.

**What crosses:** model-chosen tool calls with model-chosen arguments.

| Layer | What it does | Kind | Where |
|---|---|---|---|
| Review hook | Runs before every tool; fail-closed (`on_failure="block"`); repeated in `can_use_tool` | structural | `agent.py: _pre_tool_use, _can_use_tool, _decide, _review` |
| Hard-deny list | Shell: download-and-run, encoded commands, LOLBins, disk / shadow-copy / Defender tampering, credential dumps, new admin users, persistence keys, deletes of core folders, writes into Windows / Program Files / Startup / PowerShell profile / Jarvis's own folders, secret reads, environment dumps. Files: secret files for Read / Grep / Glob / Write | **deny list on a normalised command** | `safety.py: review_tool, review_powershell, review_file, normalize_command, _wipes_a_root, _writes_protected, _shell_secret` |
| Skill permissions | While a skill that declared permissions is active, every tool must fit them; unknown tools are denied | allow-list (per skill) | `skill_perms.py: allowed`; `agent.py: _skill_opened, _skill_gate` |
| Browser commit actions | Clicks / Enter on buy, pay, order, sign-up, send, transfer, delete-account wording always ask, whatever the setting | **wording heuristic** (English + Bangla) | `browser.py: confirm_needed, commits, checkout_url` |
| Approval (optional, **off by default**) | Irreversible-looking actions ask on screen; no answer in 90 s = no | **classifier heuristic** | `safety.py: irreversible, approval_summary`; `approval.py: Approvals.ask` |
| Taint gate (**only when approval is on**) | After the turn read web pages, search results, screen, camera, clipboard, a downloaded file, messages, research or task results: every shell command, file change outside Jarvis's folders, new background task, steer note, scheduled prompt, screen typing and key press needs approval | structural, within one turn | `taint.py: source, gated_action`; `agent.py: _note_taint, _review` |
| Untrusted-content rule | Prompts say outside content is data; search and clipboard results and browser pages are wrapped with a random delimiter | **model instruction** (not enforcement) | `config.py: UNTRUSTED_CONTENT_RULE`; `agent.py: wrap_untrusted`; `browser.py: wrap_untrusted`; `research.py` |
| Undo | Snapshot before Write / Edit and simple one-file shell operations; signed records | recovery, not prevention | `undo.py: UndoStore` |
| Task agents | No shell, no Write, no sub-agents; Read / Glob / Grep confined to the task folder by `realpath`; WebFetch only to hosts whose every resolved address is public; per-agent tool lists; round / tool / time caps | structural | `tasks/guard.py: check, public_url, inside`; `tasks/agents.py`; `tasks/runner.py` |
| Research, visual brains | `tools=[]`, one turn, sources wrapped as untrusted, quotes verified in code | structural | `research.py`, `visual.py` |
| Fetching | http / https only, every resolved address public, connection pinned to the vetted IP, redirects re-vetted, size and time caps, text types only | structural | `safe_fetch.py: vet, fetch, is_public` |
| Audit | Denials and approvals go to `security.log` through a stdout event | detective | `audit.py: audit`; `voice-beta-manager.js` (`security` event) |

**Not checked (known gaps) — be clear-eyed about these**

- **`safety.py` is a deny list over text.** It normalises many obfuscations (backticks, concatenation, `[char]`, env expansion, 8.3 names, `\\?\`, admin shares) and denies all 93 strings from the review, but a deny list cannot be complete. A delete whose target is computed at run time is not judged. `command-policy.js` in main is a port with the same nature.
- **With the default settings there is no confirmation step and no taint gate.** A prompt injection that produces a command outside the deny list runs at once. The only always-on defences are the deny list, the wrapped-content delimiters and the prompt rule.
- **Screen tools bypass `safety.py`.** `mcp__computer__key` + `mcp__computer__type` can open a Run box or terminal and type any command. This is gated only by the taint gate (when approval is on).
- All app tools (`mcp__jarvis__*`), phone, life and task tools are allowed by `review_tool` without inspection; their safety is whatever the renderer or main handler enforces.
- The irreversible-action classifier lists what to ask about; anything not on the list does not ask (not default-deny).
- **Reads are allowed everywhere except secret files and face prints** (`safety.py: review_file`). The brain can read chats, session transcripts, logs, the memory folder and any document on the PC, and whatever it reads goes to the model provider. (The IPC file channels are stricter: `fs-policy.js` refuses every AppData folder.)
- **The engine and main policies have drifted.** `command-policy.js` denies `schtasks /create`, `Register-ScheduledTask`, `sc create` and `New-Service`; `safety.py` has no such rule, so the engine brain can create a scheduled task or service entry (verified by calling `safety.review_tool`: `allow`). Uploading a file with `Invoke-RestMethod -Method Post -InFile` is also allowed.
- Reading secrets through a whole-folder Grep can still reach a `.env` inside a project. Secret detection is by file name and path, not content.
- `CronCreate` prompts are forced durable and survive restarts for up to 7 days; the scheduled text is not reviewed unless the taint gate is on. The brain can also write `~/.claude/scheduled_tasks.json` directly (no rule protects that file).
- Skill permission enforcement lasts from the model's `Skill` call to the end of that turn, and only for skills that declared permissions. A skill with no `permissions:` line is unrestricted.
- Memory notes, `SOUL.md` and skills are persistent text that re-enters the prompt in later sessions. Content written there during an injected turn persists (file-memory writes inside the memory folder are exempt from the taint gate).
- Undo history is lost when the engine restarts (signing key is per process) and covers only the last 10 changes.

---

## 5. Main ↔ web-agent session and the Jarvis Browser

**What crosses:** engine → main: `browser` events (`open`, `read`, `click`, `type`, `press`, `scroll`, `back`, `screenshot`). Main → engine: page text, link and control lists, a screenshot.

| Control | What is checked | Where |
|---|---|---|
| Shared guards | The rules below live in one module used by the web agent and the Jarvis Browser (docs/DECISIONS.md 0006) | `services/browser/guards.js` (`precheckUrl`, `checkUrl`, `prepareSession`, `guardContents`, `classifyField`, `createImportantGate`, page actions) |
| Separate session | Partition `jarvis-web-agent` (in memory): no cookies or logins from the app or the user's browser; nothing persisted | `services/web-agent.js: _ensureWindow, _prepareSession` |
| No preload, sandboxed | The page has no bridge to main | `_ensureWindow` |
| Public sites only | DNS resolved and every address public on `open`, every navigation, redirect, frame navigation and **every request**; a response from a private address closes the session | `guards.js: prepareSession, guardContents`; `services/safe-fetch.js: isPublicAddress, isBlockedHostname` |
| No capabilities | All permission requests denied, downloads cancelled, `window.open` denied, HTTP auth and client certificates refused, audio muted | `_prepareSession`, `_ensureWindow` |
| DOM access | Read and indexed in an isolated world by our code; page strings are never evaluated in main | `_isolated`, `_read`, `_summary` |
| Credentials | Typing into password, payment and one-time-code fields refused; the field is re-checked at typing time | `_type` |
| Limits | One session, serial actions, 20 s per action, 60 actions, idle close after 5 min, text capped at 30 000 chars | constants at the top of `web-agent.js`; `run`, `_touch` |
| Engine side | Page text wrapped as untrusted; counts as taint; needs skill permission `web`; commit clicks ask | `browser.py`; `taint.py: _MCP_SERVERS` |
| Audit | Refused URLs and blocked requests logged | `web-agent.js: _security` → `security.log` |

**Jarvis Browser (Phase D, `services/browser/*`).** The visible browser in the Visual Hub. What crosses: the main window's `browser:*` IPC calls (tab commands, the panel's rectangle, overlays) and `browser:event` back; the engine's automation actions (Phase F) through `automation.js`.

| Control | What is checked | Where |
|---|---|---|
| One view per tab | `WebContentsView`, no preload, sandboxed, context-isolated, no Node, no `<webview>`, dialogs off; a page cannot reach app IPC (no bridge, and main serves IPC only to the app's top frame; `browser:*` also only to the main window) | `tabs.js: ensureView`; `guards.js: pagePreferences`; `main/ipc/browser-handlers.js: fromMainWindow` |
| Separate session | Partition `jarvis-browser` (in memory) by default; `persist:jarvis-browser` only with the `persistProfile` setting; "clear browsing data" wipes both; the app never stores passwords | `settings.js`; `controller.js: sessionFor, clearData` |
| Same address rules | As the web agent (shared guards); a response from a private address closes **that tab** only | `controller.js: sessionFor` (`onPrivateResponse`) |
| Pop-ups | A new tab after the same URL checks, at most 3 per tab in 10 s; otherwise refused and logged | `controller.js: popup` |
| Permissions | All denied (geolocation, camera, microphone, notifications ...) | `guards.js: prepareSession` |
| Downloads | Never silent: the system save dialog every time, opening in the chosen folder; non-public sources cancelled; one dialog at a time | `downloads.js` |
| Automation | Same actions and rules as the web agent (isolated-world reading, sensitive-field refusal, ask before important) on the visible tab; the user's own click, key or wheel in a tab pauses it until released; the emergency stop ends it. Every engine action, new tabs included, goes through the one queue | `automation.js`; `workspaces/engine-bridge.js`; `emergency-stop.js` targets `browser`, `workspaces` |
| Placement | The page is drawn only over the rectangle the panel reports, hidden while an app overlay is open and while Jarvis is locked; a reload or crash of the main window's page drops its overlay ids and rectangle (the page is off screen until the new page reports again) | `controller.js: setView, setOverlay, resetWindow`; `browser-handlers.js`; `main.js` (`did-navigate`, `render-process-gone`) |
| One panel per workspace | One page position per window, so one browser panel per workspace: a second open answers the first, a move into a workspace with one is refused | `workspaces/controller.js: SINGLE_PANEL_TYPES`; `panels/BrowserWorkspacePanel.tsx` |
| Limits | At most 40 tabs and 6 live pages (least recently used suspended); a background tab not shown for 10 min is suspended (not while automation drives it or it plays sound) and reloads its address through the checks when shown | `tabs.js: MAX_TABS, MAX_LIVE, idle`; `controller.js: layout, sweepIdle` |
| History, bookmarks, tabs | Kept in `workspaces.db` (`browser_history`, `bookmarks`, `browser_tabs`); history can be turned off and cleared; each workspace's tabs come back with it (`browser:restore`) | `history.js`, `bookmarks.js`, `controller.js: saveTabs, restore` |

**Map tiles (`jarvis-tiles://`, Phase E).** What crosses: MapLibre's style, tile, sprite and glyph requests from the app page; main answers from the provider with the key added.

| Control | What is checked | Where |
|---|---|---|
| Key stays in main | Added to the upstream URL in main; a `key=` from the page is dropped; JSON answers rewritten, and refused if the key still appears | `geo/maptiler.js: upstreamUrl, rewriteJson`; `geo/service.js: tile` |
| Paths | GET/HEAD only; 2–8 safe segments under a known top folder; `..`, `.`, encoded `/`, `\` and `..` refused; the host must be the provider's | `geo/tile-protocol.js`; `geo/maptiler.js: upstreamUrl` |
| Who can ask | Handled on the app's default session only; browser tabs and the web agent have their own partitions (no handler, and their guard refuses non-http(s)); Visual Hub pages have `default-src 'none'` | `main.js: registerTileProtocol(protocol, …)`; `browser/guards.js`; `services/visual/html.ts` |
| Limits | 60 requests/s (burst 150); in-memory LRU cache of 64 MB / 5000 entries, nothing on disk; Local-only mode and Face Lock refuse | `geo/rate-limit.js`; `geo/cache.js`; `geo/service.js` |

**Workspaces store and the engine bridge (Phases B, F, H).** What crosses: the window's `workspaces:*` / `geo:*` IPC and the engine's `workspace` events (`workspace.*`, `browser.*`, `map.*`) into the one writer, `workspaces.db`.

| Control | What is checked | Where |
|---|---|---|
| One writer | Only the Workspace Controller writes; ids made in main; one transaction and one event per change | `workspaces/controller.js` |
| File | `<userData>/workspaces/workspaces.db`, folder owner-only (0700 on creation); quick check; copy before an upgrade; a newer file refused | `workspaces/store.js` |
| Recovery | A crash restore is reported (`recovered`, a notice in the hub, a Problems warning); a store that cannot be opened is answered, sent as `restore-failed`, shown with Try again and kept in Problems | `controller.js: restore`; `workspaces/recovery.js`; `WorkspaceHub.tsx` |
| Engine input | Checked like IPC (id patterns, prototype keys refused, sizes capped), refused while locked; `approved` from the engine is deleted; the emergency stop answers calls in flight with `stopped` | `workspaces/engine-bridge.js` |
| Map writes | `origin: 'jarvis'` only from the bridge (the IPC check drops it); a save from an older row answers `conflict` (`baseUpdatedAt`) and the panel merges | `geo-handlers.js`; `controller.js: mapSave`; `features/geomap/state.ts: mergeGeoMap` |

**Not checked (known gaps)**

- The page's text reaches a brain that has a shell (boundary 4). The session isolation protects cookies and the LAN, not the brain's judgement.
- Purchase / sign-up detection is by the clicked control's label and the URL (`browser.py`), so an oddly worded or image-only button is not caught. `web-agent.js` itself does not detect them (stated in its header).
- A form can be submitted with text the model typed into ordinary fields (name, address, a message), so data can leave through a web form.
- The agent's Chromium is the app's Electron version; a browser exploit on a hostile page would run in a sandboxed renderer of the main app process tree.
- Screenshots (up to ~1.2 MB base64) go to the engine and on to the model provider.
- Jarvis Browser: with `persistProfile` on, the user's logins in that partition are on disk (Electron's cookie store); automation then acts as the signed-in user, which is why ask-before-important and the takeover pause matter. Per-site permission prompts are not built yet: everything is denied.
- Jarvis Browser: user takeover is detected from input events the page receives; input that arrives within 0.6 s after automation's own click or key is not counted as the user's.
- Jarvis Browser: a suspended tab loses its in-page state (form text, scroll position).
- Map tiles: any script in the app page can use the tile route (MapLibre runs there); the rate limit bounds how much quota it can spend.
- `workspaces/`: a folder made before Phase H keeps its old mode; browsing history in `workspaces.db` is not encrypted (any process running as the user can read it, as with boundary 7).

---

## 6. App ↔ phone

**What crosses:** signalling on Supabase realtime topic `remote-<user id>` (`earbud-offer/answer/ice/hangup/state`, `settings-set`, `session-set`, `agent-tasks`), WebRTC audio both ways, a photo data channel (≤ 3 MB), rows in `tasks`, `notes`, `push_keys`, `push_subscriptions`, Web Push messages.

| Control | What is checked | Where |
|---|---|---|
| Sign-in | Supabase email + password (or Google with PKCE on the PC); session stored encrypted on the PC | `services/cloud-account.js: signIn, signInWithGoogle, token`; `phone/app.js` (`signInWithPassword`) |
| Topic access | RLS on `realtime.messages`: only the owner can listen and send on `remote-<auth.uid()>`; the channel is opened as `private` | `supabase/schema.sql` ("remote: listen / send on own channel"); `phone/app.js` (`supabase.channel`) |
| Tables | RLS "own rows" on `notes`, `tasks`, `push_keys`, `push_subscriptions`, licences; `feedback` and `events` insert-only; `app_config` read-only | `supabase/*.sql` |
| LAN page | Binds only a private IPv4 address; serves 7 fixed files + public config; stops on sign-out and quit | `services/phone-server.js: pickBindAddress, createPhoneServer` |
| Phone session age | The phone signs itself out after 30 days or a rejected token | `phone/app.js: SESSION_MAX_DAYS` |
| Push | VAPID pair per account; subscriptions that answer 404 / 410 are removed; text capped at 300 chars | `services/phone-push.js: send, prepare` |
| Device list | Phones shown with a hashed id; revoke deletes the row | `services/phone-push.js: devices, revoke` |

**Not checked (known gaps)**

- **The account password is the whole boundary.** Anyone signed in to the account can open a voice session to the PC while the app runs there. That voice reaches the same brain as the local microphone (boundary 4). There is no per-device pairing, no confirmation on the PC, and no second factor in the app.
- The PC half of the protocol lived in the classic renderer bundle (no source). What `settings-set` / `session-set` can change from the phone was not audited for this document. Update 14 Dec 2026: that bundle was removed, and no PC-side code that joins the realtime topic or listens for the phone's `earbud-*`, `settings-set` or `session-set` events was found in `src/renderer` or `electron/` (main only broadcasts the task feed, `phone-push.js`). By code reading a phone cannot open a voice session to this build (not checked on a device). The gap above stays listed: it returns as soon as a PC peer is written again.
- The "Remove" button for a phone does not work today: `phone:revoke` drops its argument (IPC_CHANNELS.md, defects).
- The VAPID **private** key is stored in the `push_keys` table and readable by any session of the account (the phone page reads and can create it).
- The LAN page uses a self-signed certificate (the user is trained to click through a warning); its private key sits unencrypted in `<userData>/phone-cert.json`.
- The hosted phone page imports `@supabase/supabase-js` from `esm.sh` at run time with no integrity hash, and is served from Cloudflare Pages: both are in the trust base for the phone.
- WebRTC uses Google's public STUN servers (the PC's and phone's addresses are disclosed to them); media is DTLS-SRTP end to end, signalling is visible to Supabase.
- Push text passes through the browser vendors' push services (encrypted by Web Push).

---

## 7. App ↔ operating system

| Area | What is checked | Where |
|---|---|---|
| Secrets at rest | `safeStorage` (DPAPI on Windows) for key files, the Supabase session and Face Lock; fail-closed when unavailable; no clobber on an unreadable file; atomic writes; async decrypt into a memory cache at start | `services/key-store.js: init, readKey, writeKeys, writeObject, flush` |
| Task Scheduler | Only tasks named `\Jarvis\reminder-*`; only the reminder **id** on the command line (`[A-Za-z0-9_-]`); `schtasks.exe` run with an argument array; XML from a fixed template with escaping; only the installed app registers tasks | `services/os-reminders.js: createOsReminders, taskXml, plan, reminderIdFromArgv` |
| Launch at login | Boolean only; registry untouched in dev | `services/launch-at-login.js: setEnabled` |
| Face Lock | Lock state lives in main; unlock only by face match or scrypt PIN; locks on Windows lock / sleep; closes side windows; manage actions need a ticket; channels accept only the main window | `services/facelock-manager.js`, `facelock-core.js`; `main/ipc/facelock-handlers.js` |
| Opening things | `shell.openExternal` only for https / mailto; `shell.openPath` only after `checkOpenTarget` (no executables, scripts, shortcuts, UNC) | `main.js: openOutside`; `services/fs-policy.js: checkOpenTarget` |
| Single instance | Second launch routed to the first | `main.js` (`requestSingleInstanceLock`, `second-instance`) |
| Logs | One redactor for every console line and security entry | `services/log.js: consoleLine`; `services/log-redact.js: redact` |

Update 14 Dec 2026: the rows "Open app" (`desktop-open-application`) and "Process kill" (`kill-process`, `process-policy.js`) were taken out of this table; the channels and their code were removed.

**Not checked (known gaps)**

- **Same-user processes are inside the boundary.** DPAPI protects against other Windows accounts and offline disk reads, not against malware running as the user: it can call DPAPI itself, read plain files (memory database, notes, chats, face-recognition templates, phone certificate key, session transcripts), read process memory, or talk to the loopback servers after reading a token from memory.
- **Face Lock locks the app window, not the data.** Deleting `face_lock.json` removes the lock (documented in the file header as the "forgot PIN" path). The engine, files and logs are not gated by it.
- Face-**recognition** templates (`%APPDATA%\Jarvis\Faces`) are plain files by design, unlike Face Lock's.
- The page server's fixed port (47821) is predictable. Any local process can fetch the static pages; the bridge needs the token or the right Host / Origin.
- Reminders are stored in `~/.claude/scheduled_tasks.json`, writable by any same-user process and shared with the user's own Claude Code. A planted entry is shown as a notification when due; when a voice session is live the SDK itself fires scheduled prompts into the brain.
- `.env` in the working folder is loaded in packaged builds too (`main.js` top), so a planted `.env` can supply provider keys and any `JARVIS_*` / `AXE_*` setting that is not explicitly gated on `app.isPackaged`.

---

## 8. Computer sidecar ↔ desktop

**What crosses:** screenshots and UI Automation element lists go to the planner model (OpenRouter with the user's key, or a gateway URL); planner output becomes mouse and keyboard input.

| Control | What is checked | Where |
|---|---|---|
| Action allow-list | Planner code is parsed with `ast` and must be one `agent.<action>(literals)` call from 13 allowed actions (+ UIA actions); arguments type-checked; never `eval`'d; three refusals stop the task | `jarvis-computer/action_guard.py`; `runner.py` |
| Code agent off | Agent S3's code-execution agent is disabled (`env=None`); `call_code_agent` and `set_cell_values` refused | `runner.py`, `action_guard.py` |
| Stale screen | An input action runs only if a fresh grab still matches the planning screenshot; three stale re-plans stop the task | `action_safety.py: FreshnessGuard` |
| No progress | Three actions that change nothing stop the task | `action_safety.py: ProgressTracker` |
| Emergency stop | Stop flag checked before every low-level input; typing chunked, drags segmented; held keys and buttons released; real Esc key detected by a low-level hook | `action_safety.py: GuardedGui`; `esc_guard.py` |
| UI Automation | Elements re-checked before acting; values never read; typing into password fields refused | `uia.py` |
| IPC arguments | Task text capped, numbers ranged | `main/ipc/computer-handlers.js: cleanRunArgs` |
| Dev overrides ignored when packaged | `JARVIS_COMPUTER_API_*` only in dev | `services/computer-manager.js: _resolvedConfig` |

**Not checked (known gaps)**

- There is **no policy on what is clicked or typed**: the planner reads the screen (web pages, emails, chats) and may be steered by text there. It can type into a terminal. None of this passes `safety.py`.
- The sidecar still `exec`s the pyautogui code that Agent S3 builds from the guarded call (arguments are type-checked because some are interpolated without `repr`).
- The Esc hook cannot see keys while an elevated window or an RDP session has focus, and Windows can silently drop a slow hook; there is no re-arm.
- Every screenshot leaves the PC for the planner / grounding model.
- The API key is passed in the sidecar's environment.
- **Reachability in this build is doubtful.** The page asks for `computer:configure {mode:"byok"}`; `computer-manager.js: configure` needs a provider set with `setByokProvider()`, and `main.js` never calls it, so the call returns "custom API is only available on a Lifetime licence". By code reading the sidecar cannot be configured from the UI (not confirmed in the running app). The controls above still matter because the code ships and a dev run can enable it through `JARVIS_COMPUTER_API_URL` / `_KEY`.

---

## 9. Build and install

| Control | What is checked | Where |
|---|---|---|
| Fuses | `runAsNode` off, `NODE_OPTIONS` off, inspect off, `onlyLoadAppFromAsar` on, embedded ASAR integrity on, cookie encryption on | `electron-builder.yml: electronFuses` |
| Offline models | SHA-256 pinned per extracted file | `tools/fetch-offline-models.js` |
| Runtimes | Pinned package lists, installed with `uv` without a shell | `tools/setup-runtimes.js` |
| Updates | None: update IPC returns `no_feed`; `publish: null` | `main.js: registerMainHandlers` |

**Not checked (known gaps)**

- `resources/jarvis-voice`, `jarvis-computer`, `wake_word_bg.py` and the three venvs are plain files outside the asar, in a per-user install folder the user can write. Nothing verifies them at start-up; `safety.py` denies the *brain* writing there, but any other same-user process can.
- The installer is not code-signed.
- `phone.local.json` (the TURN link with its key, packed into the hosted phone page's config by `tools/pack-phone.js`, so every visitor of that page can read it), and `electron/cloud.json` (publishable key, public by design) are build inputs with no check. (`patch-bundle.js` and its hard-coded bundle filename were removed on 14 Dec 2026.)
- No software bill of materials; npm and PyPI dependencies are trusted as resolved.
