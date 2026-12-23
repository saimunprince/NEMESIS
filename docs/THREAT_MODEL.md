# Threat Model

What Jarvis has to protect, who might attack it, what stops them today, and what does not. Written 3 Dec 2026 from the code, not from intentions; corrected 14 Dec 2026 for the removal of the classic interface and of the main-process handlers only it called (commits `6d56822`, `bf2a054`). The ratings were not re-assessed. Boundary numbers refer to [SYSTEM_BOUNDARIES.md](SYSTEM_BOUNDARIES.md); data items to [DATA_FLOW.md](DATA_FLOW.md).

Ratings: **High** = a realistic attacker action leads to code execution, key theft or loss of user files with no user confirmation. **Medium** = needs a second condition (a non-default setting, local access, a specific user action) or the damage is bounded. **Low** = hard to reach or small impact.

## The shape of the problem

Jarvis is an assistant that is *supposed* to run shell commands, edit files, click on the screen and browse the web for its user, by voice, without asking first (owner decision, 3 Nov 2026). The model that decides those actions also reads web pages, search results, screens, clipboard text and messages written by other people. So the central question is not "can an attacker reach a dangerous function" — the product reaches them by design — but **"what stands between untrusted text and a tool call?"**

The honest answer today:

| Layer | Always on? | Nature |
|---|---|---|
| Hard-deny list for shell and file tools (`jarvis_voice/safety.py`, mirrored in `electron/services/command-policy.js`) | yes | **deny list** over normalised command text |
| "Outside content is data" rule in prompts; random delimiters around search, clipboard, browser and research text | yes | **instruction to the model**, not enforcement |
| Confirmation for buy / pay / sign-up / send clicks in the controlled browser | yes | **wording heuristic** |
| Skill permissions | only for skills that declare them | allow-list |
| On-screen approval for irreversible actions | **off by default** | classifier heuristic |
| Taint gate (approval after untrusted content in the same turn) | **only when approval is on** | structural within a turn |

Everything else in this document is ordinary application security and is in much better shape.

## Assets

| # | Asset | Why it matters |
|---|---|---|
| A1 | The user's PC: files, shell, input devices, installed apps | The brain acts with the user's full rights |
| A2 | Provider API keys (Gemini, Anthropic, OpenRouter, Groq, OpenAI) | Theft is billed to the user |
| A3 | Supabase session and account | Notes, to-dos, phone link, remote voice access |
| A4 | Conversations, memories, notes, research, task output | Private life in plain text |
| A5 | Microphone, camera, screen | Live surveillance if misused |
| A6 | Biometrics: Face Lock templates, face-recognition templates and photo | Cannot be rotated |
| A7 | Integrity of persistent prompt content: `SOUL.md`, `MEMORY.md`, memory notes, skills, agent definitions, scheduled prompts | A change persists into every later session |
| A8 | Integrity of the app and its engines on disk | Code that runs with A1–A6 |
| A9 | The user's money and identity on websites | The controlled browser can click and type |

## Actors

| # | Actor | Starting position | Wants |
|---|---|---|---|
| T1 | **Malicious content** (web page, search result, email or chat on screen, PDF, clipboard text, a shared file, audio near the microphone) | Text or sound the brain will read or hear | Prompt injection → A1, A2, A4, A7, A9 |
| T2 | **Malicious local process** running as the same Windows user | Can read the user's files, call DPAPI, open loopback ports | A2–A6, A8 |
| T3 | **Network attacker on the LAN / path** | Same Wi-Fi; can see and tamper with plain HTTP | A3, A5; content injection (→ T1) |
| T4 | **Compromised or malicious provider** (model API, Supabase, push service, esm.sh, Cloudflare Pages, a user-chosen Ollama host) | Controls responses the app trusts | A1 (tool calls), A3, A4 |
| T5 | **Stolen or borrowed device** (logged-in Windows session, or the disk) | Physical access | A2–A6 |
| T6 | **Malicious skill** (a `SKILL.md` the user installs or a model writes) | Persistent prompt text | A1, A7 |
| T7 | **Stolen account credentials / stolen phone** | Supabase sign-in | A3, A5, then A1 through remote voice |

Out of scope: an attacker with administrator rights on the PC; the Windows kernel; the model providers' own data handling.

## STRIDE by boundary

Mitigations cite `file: function`. "Residual" is what remains after them.

### B1. Renderer ↔ main

| STRIDE | Threat | Existing mitigation | Residual | Rating |
|---|---|---|---|---|
| S | A foreign page or frame sends IPC | Sender gate: top frame of the exact app origin only (`main.js` top block; `url-guard.js: isAppUrl`); navigation and redirect guards; `window.open` denied | `about:blank` top frames pass; every app window has the full channel set | Low |
| T | Injected HTML / script in the app page calls privileged channels (T1 via model output rendered by the page) | Sandbox, context isolation; CSP without `eval` or remote scripts (`main.js: setupSession`); per-handler policies (`fs-policy.js`, argument checks). Since 14 Dec 2026 the direct shell, mouse, keyboard, process-kill, file-write and fetch channels no longer exist | `'unsafe-inline'` is allowed; the page now has source (`src/renderer`), but its rendering has not been reviewed; one executing script can start brain jobs that reach the shell through the engine (`voice-beta:work-task`, behind `safety.py` only) and the screen-control sidecar (`computer:run`), and gets screenshots, file reads and the Supabase JWT (the engine token is no longer in the page: main adds it to engine requests, `services/engine-auth.js`) | **High** impact, likelihood unknown |
| R | A page action cannot be attributed | `security.log` records refused IPC and blocked navigation (`security-log.js: record`) | Allowed IPC calls are not logged; sign-ins, key saves and skill saves are not recorded | Medium |
| I | Page reads provider keys | Placeholders + header swap (`key-proxy.js`) | Page can still *use* the keys (the swap stays installed although the page's own code stopped calling providers on 14 Dec 2026); since 9 Dec 2026 `keys:show-saved` returns a saved key to a page call with `confirmed: true` (`key-reveal.js`); `connect-src *` lets a script send data anywhere; `on()` exposes clipboard-offer and approval events | Medium |
| D | Oversized IPC payloads, parser bombs | Caps in `validate.js`, 25 MB file cap, literal search with limits | `save-*` JSON writers have no cap; document parsers run in main | Low |
| E | Page approves its own dangerous action | Approval ids are single-use and only issued by the engine (`approval-requests.js`) | The answer channel and the banner are reachable from page script (`system-exec-command`, which had no approval at all, was removed on 14 Dec 2026) | Medium (only matters once T is achieved) |

### B2. Main ↔ voice engine

| STRIDE | Threat | Existing mitigation | Residual | Rating |
|---|---|---|---|---|
| S | Another local process calls the engine | Loopback bind, 256-bit per-launch token, constant-time check (`server.py: require_token`); token removed from the environment | Token stays in main: the page gets a placeholder and main adds the real token in `onBeforeSendHeaders`, only on the engine's port and only for the app page's origin (a Visual Hub page with `Origin: null` gets nothing). A same-user process can still read process memory | Medium (T2) |
| S | A fake engine feeds main events | Main only reads stdout of the child it spawned | Replacing files in `resources/` gives a fake engine (see B9) | Medium (T2) |
| T | Forged engine events trigger actions in main | Event names allow-listed, ids pattern-checked, security kinds limited (`voice-beta-manager.js: _spawn`) | A prompt-injected brain legitimately produces `browser`, `phone`, `approve` events | Low |
| I | Keys leak through logs or child environments | `diagnose=False`, `repr=False`, env scrub (`server.py`, `agent.py: base_env`) | CLI process holds the key; two env-carrying dataclasses still print in reprs | Low |
| D | Engine crash loop or hang | Supervisor backoff and give-up (`supervisor.js`); body caps (`server.py: BodySizeLimit`); parent watch | A hung (not crashed) engine is only caught by request timeouts | Low |
| E | Brain's shell reaches engine routes to turn approval off | Token not in any child environment; verified with the real CLI | — | Low |

### B3. Engine ↔ model providers

| STRIDE | Threat | Existing mitigation | Residual | Rating |
|---|---|---|---|---|
| S / T | A compromised provider or a tampered response issues tool calls (T4) | HTTPS; every tool call reviewed (`agent.py: _review`); fallback stays inside the user's chosen providers (`brain_ladder.py`, `model_catalog.py`) | The provider is effectively a remote operator behind a deny list; a plain-HTTP LAN Ollama can be tampered with by T3 | **High** impact, low likelihood (cloud); Medium for LAN Ollama |
| I | Private data sent to the provider | By design; secret files refused to read tools (`safety.py: review_file`); memory redaction (`memory/secrets.js`); usage log without text | Everything the brain reads is disclosed; no data-loss control on outbound context | Medium (accepted) |
| I | Wake word audio to Google | Offline keyword spotter when the model is installed (`wake_word_bg.py`) | Online fallback uploads every phrase | Low (offline) / Medium (online) |
| D | Provider outage or quota | Circuit breaker, fallback ladder | — | Low |

### B4. Engine brain ↔ tools

| STRIDE | Threat | Existing mitigation | Residual | Rating |
|---|---|---|---|---|
| T / E | **Prompt injection → shell command** (T1) | Deny list on normalised commands (`safety.py: review_powershell`); untrusted wrappers (`agent.py: wrap_untrusted`, `browser.py`, `research.py`); prompt rule; taint gate + approval **when turned on** (`taint.py`, `approval.py`) | Default configuration: any command not on the deny list runs immediately. Deny lists are incomplete by nature | **High** |
| T / E | Injection → screen typing into a terminal or Run box | Taint gate when approval is on | `safety.py` is not applied to `mcp__computer__*` at all | **High** |
| T | Injection → persistent prompt content (memory note, `SOUL.md`, skill, scheduled prompt) (A7) | `skills-save` dialog in main; writes to protected folders denied; `CronCreate` gated by taint when on | Memory-folder writes are exempt from the taint gate; `~/.claude/scheduled_tasks.json` is unprotected; durable prompts live 7 days | **High** (persistence multiplies every other injection) |
| I | Injection → read secrets and send them out | Secret-path list shared by file tools and shell; env dumps and credential stores denied; tool shells have no provider keys | Name-based detection; whole-folder Grep; any non-secret private file is readable and can be uploaded. Checked with `review_tool` on the first review: `Get-Content …\jarvis\chats.json`, `Read …\logs\axe-main.log` and `Invoke-RestMethod -Method Post … -InFile <document>` all returned `allow`. Since then (QA-SEC-17, 23 Dec 2026): the brain's shell and file tools are refused inside `<userData>` (SA-04's data-folder rule), and every send off the PC asks on screen, in Full trust too (QA-INV-02 / HS-05) | **High** |
| T | Destructive command from a misheard request | Core-folder delete rules, protected write roots, undo for simple cases | Deletes with run-time targets are not judged; undo covers 10 changes and dies with the engine | Medium |
| E | Malicious skill (T6) | Bundled skills and skill shell blocks disabled (`agent.py: SKILL_SETTINGS`); declared permissions enforced (`skill_perms.py`); save dialog names new permissions | A skill that declares **no** permissions is unrestricted; enforcement ends with the turn; the dialog shows permissions, not the skill text | Medium |
| E | Background agent escapes its box | No shell / Write / sub-agents; `realpath` confinement; DNS-checked WebFetch; caps (`tasks/guard.py`) | Task results flow back to the shell brain as text (tainted only when the gate is on) | Low |
| R | No trace of what the brain did | Denials and approvals in `security.log`; full SDK transcripts on disk | Allowed commands are only in transcripts, which the brain can read and delete (`Remove-Item …\voice-beta-agent\projects -Recurse` returns `allow`) | Medium |
| D | Runaway loops | Round / tool / time caps for tasks; long commands forced to background | — | Low |

### B5. Main ↔ web-agent session

| STRIDE | Threat | Existing mitigation | Residual | Rating |
|---|---|---|---|---|
| I | Page reaches LAN / loopback (SSRF, router pages) | DNS-resolved public-only check on every navigation and request; session closed on a private response (`web-agent.js: _prepareSession`) | — | Low |
| I | Page steals cookies or logins | Own in-memory session, no preload | — | Low |
| T / E | Hostile page text steers the brain | Wrapped as untrusted, taints the turn, skill permission `web` | Same as B4 row 1 | **High** (inherits B4) |
| E | Unwanted purchase, sign-up or message (A9) | Always-ask rule on commit wording and checkout URLs (`browser.py: confirm_needed`); password / payment / OTP fields refused (`web-agent.js: _type`) | Heuristic on labels; image-only or oddly worded buttons; ordinary form fields can carry data out | Medium |
| D | Session abuse | 60 actions, 20 s per action, idle close | — | Low |

### B6. App ↔ phone

| STRIDE | Threat | Existing mitigation | Residual | Rating |
|---|---|---|---|---|
| S | Someone else joins the user's channel | Supabase auth + RLS on `remote-<uid>` (`supabase/schema.sql`) | Password-only account; no device pairing or PC-side confirmation | **High** impact with T7 (remote voice → B4) |
| S | Fake phone page on the LAN (T3) | HTTPS, private-LAN bind (`phone-server.js: pickBindAddress`) | Self-signed certificate: the user is asked to accept a warning, which is exactly what a man-in-the-middle presents | Medium |
| T | Supply chain of the phone page (T4) | `no-store`, `nosniff` headers (`tools/pack-phone.js`) | `esm.sh` import with no integrity hash; Cloudflare Pages account | Medium |
| I | Push text and task goals visible to third parties | Web Push encryption; RLS | Task goals broadcast through Supabase realtime; VAPID private key readable by any account session | Low |
| R | A phone that should be removed stays | Device list (`phone-push.js: devices`) | `phone:revoke` is broken at the IPC handler; revoking a push row would not end a signed-in session anyway | Medium |
| D | Push spam / realtime abuse | Cooldown and quiet hours (`notify-center.js`); 300-char cap | — | Low |

Update 14 Dec 2026: the PC side of the phone voice session was part of the classic interface. No code that joins the realtime topic or answers `earbud-*` was found in `src/renderer` or `electron/`, so by code reading remote voice (row S, and risk 6 below) cannot connect in this build. Not checked on a device. The rows stay: they apply again when a PC peer is written.

### B7. App ↔ OS

| STRIDE | Threat | Existing mitigation | Residual | Rating |
|---|---|---|---|---|
| I | Same-user malware reads keys and data (T2) | safeStorage; fail-closed store (`key-store.js`) | DPAPI is per user, not per app; conversations, memory, transcripts, face-recognition templates and the phone TLS key are plain files | **High** impact, requires prior compromise (accepted platform limit) |
| I | Stolen disk (T5) | safeStorage for secrets | Plain-text private data unless the disk is encrypted (BitLocker is the user's job) | Medium |
| S / E | Borrowed unlocked session (T5) | Face Lock: state in main, locks on Windows lock / sleep (`facelock-manager.js`) | Off by default; deleting `face_lock.json` removes it; it does not cover files, engine or phone | Medium |
| T | Planted reminder or `.env` (T2) | Reminder ids validated; only ids reach Task Scheduler (`os-reminders.js`) | `~/.claude/scheduled_tasks.json` and a working-folder `.env` are trusted inputs | Medium |
| E | Model-issued command creates persistence | Run / Winlogon / IFEO keys, Startup folder and PowerShell profile are denied in both policies; `schtasks /create`, `Register-ScheduledTask`, `sc create`, `New-Service` are denied **only** in `command-policy.js` (then the policy of `system-exec-command`; that channel was removed on 14 Dec 2026 and the file now checks only a local MCP connector's command line) | **The engine's `safety.py` allows `schtasks /create` and `Register-ScheduledTask`** (checked by calling `review_tool`: both return `allow`). The two policies have drifted | **High** (with B4 row 1) |
| T | Tampered app code (A8) | Fuses + embedded ASAR integrity (`electron-builder.yml`) | Python engines and venvs in `resources/` are unverified and user-writable; no code signing; no update channel (so no fast fix either) | Medium |

### B8. Computer sidecar ↔ desktop

Retired on 22 Dec 2026: the Agent S3 sidecar (`jarvis-computer/runner.py` and its guards) is gone, so this boundary no longer exists. Screen control is the engine's own hands (`screen.py`, checked by `action_checks.py`); `jarvis-computer/` keeps only the screen HUD (`overlay_hud.py`, `esc_guard.py`) and the Linux portal and window helpers.

## Top 10 residual risks

Ordered by likelihood × impact for a normal user on default settings.

| # | Risk | Actor | Why it ranks here | Cheapest next step |
|---|---|---|---|---|
| 1 | **Prompt injection reaches the shell.** First review: with approval off (the default) the only enforcement between a hostile page / search result / document and PowerShell was a deny list. Since 9 Dec 2026 the taint gate runs in every tainted turn whatever the approval setting (SA-02); since 23 Dec 2026 files from the download folders count as outside content (QA-SEC-02) and every send off the PC asks (QA-INV-02). The residual is content the gate does not see as outside (the user's own folders, data hidden in a URL) | T1 | Core use case, no user action needed beyond asking Jarvis to read something | Keep the outside-content list current; data in a URL or DNS name is still a known gap |
| 2 | **Injection through the screen.** `mcp__computer__type` / `key` skip `safety.py`; a Run box or terminal turns typing into execution. | T1 | Same trigger as #1, bypasses even the deny list | Run typed text through `review_powershell` when the focused window is a shell or Run dialog; include screen tools in a default-on taint gate |
| 3 | **Persistent injection.** Memory notes, `SOUL.md`, scheduled prompts and unrestricted skills carry an injected instruction into every later session; the engine brain may also create a Windows scheduled task (`safety.py` has no rule for `schtasks` / `Register-ScheduledTask`, unlike `command-policy.js`). | T1, T6 | Turns a one-time success into a standing compromise; hard for the user to notice | Port the `scheduled-task` rule from `command-policy.js` to `safety.py` (and add a test that keeps the two lists in step); protect `~/.claude/scheduled_tasks.json` and bootstrap files from tainted turns; show scheduled prompt text; require declared permissions for model-written skills |
| 4 | **Data exfiltration by the brain.** It may read any non-secret file (chats, transcripts, documents) and has outbound network through allowed commands and web tools. | T1 | Needs no dangerous-looking command | Add an outbound rule for tainted turns (uploads, POSTs with file content); deny brain reads of `<userData>` except its own folders |
| 5 | **Script execution in the app page = full control.** `'unsafe-inline'` + one allowlist for all windows + brain-task / sidecar / screenshot channels + Supabase JWT in the page (the engine token moved to main on 4 Dec 2026, but a script in the app page can still call the engine through the header injection). The direct shell and input channels were removed on 14 Dec 2026; a script still reaches the shell by starting a brain job. | T1 (via rendered model or web output) | Impact is total; likelihood was not estimated: until 14 Dec 2026 the page had no source, and the `src/renderer` page that replaced it has not been reviewed for this | Split the preload per window; move approval answers behind a main-process dialog; drop the handlers that have no caller left (listed in ARCHITECTURE_MAP.md, data stores, and DATA_FLOW.md); nonce-based CSP for the main document |
| 6 | **Account takeover → remote voice control.** A Supabase password (or a stolen signed-in phone) gives a microphone into an assistant with a shell. | T7 | One credential, no pairing, no PC-side prompt; "Remove phone" is broken | Fix `phone:revoke`; add device pairing confirmed on the PC; show a visible indicator and a kill switch for remote sessions |
| 7 | **Same-user malware reads everything.** Keys via DPAPI, plain-text conversations and memory, face-recognition templates, the engine and page tokens in memory. | T2 | Requires a prior compromise, but then nothing resists | Accept and document; reduce blast radius (encrypt face-recognition templates and the phone TLS key; shorter-lived tokens) |
| 8 | **Unverified engine code on disk.** Python sources and venvs outside the asar, user-writable, unsigned installer, no update channel. | T2, T5 | Persistence for any local attacker; slow to patch users | Hash-check the engine files at start against a manifest inside the asar; sign the installer |
| 9 | **A compromised or spoofed provider drives the tools.** Includes a plain-HTTP Ollama on the LAN and the phone page's `esm.sh` import. | T4, T3 | Low likelihood for the big clouds; realistic for LAN Ollama and unpinned CDN code | Warn on non-loopback `http://` Ollama; pin the phone page's Supabase client (bundle it or use SRI) |
| 10 | **Money and identity actions in the controlled browser.** Commit detection is by wording. | T1 | Bounded by "no password / payment typing", but orders on saved-card sites or messages through forms remain possible | Ask on every form submit in a tainted turn; ask on navigation to known checkout paths before the click |

## What is solid

So the list above is read in proportion:

- Renderer isolation basics: sandbox, context isolation, no node, navigation and redirect guards, exact-origin IPC gate, placeholder keys.
- The engine's HTTP surface: loopback, strong per-launch token kept out of every child environment, body caps, fail-closed tool hook.
- Fetch paths: `safe_fetch.py`, `safe-fetch.js` and `web-agent.js` all resolve DNS, require public addresses, pin or re-check, and cap sizes.
- File access from the page: `fs-policy.js` handles UNC, device paths, ADS, 8.3 names, symlinks and secret files, with tests.
- Key storage: fail-closed, no clobber, atomic.
- Background agents and the research / visual brains have no dangerous tools at all.
- The computer sidecar no longer evaluates model output.
- Electron 45 with fuses and ASAR integrity.

## Assumptions to re-check when things change

| If this changes… | …re-open |
|---|---|
| The approval default, or the taint gate becomes unconditional | Risks 1–4 |
| An auto-update feed is wired | New boundary: update manifest must be signed |
| A hosted "Jarvis Cloud" gateway returns (`cloud.py`) | New provider trust, new credentials in the page |
| The renderer bundle is replaced or its source appears | B1 can finally be reviewed; revisit `'unsafe-inline'`. **This happened on 14 Dec 2026** (the bundle was removed; the page is built from `src/renderer`). The review of B1 and of `'unsafe-inline'` is still to do |
| macOS / Linux builds | `safety.py` and `fs-policy.js` rules are Windows-first |
