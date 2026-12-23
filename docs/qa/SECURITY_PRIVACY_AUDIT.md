# Security and privacy audit (final QA, phase 6)

Date: 22 Dec 2026. Code: branch `final-qa` at `123d69d` (worktree `C:/ai-agent/NEMESIS-qa`). PC: Windows 11.
Raw evidence (commands, outputs, probe results): [TEST_EVIDENCE/security-privacy-2026-12-22.md](TEST_EVIDENCE/security-privacy-2026-12-22.md).

Earlier reviews this builds on, not repeated here: `docs/SECURITY_REVIEW_ELECTRON.md` (E-xx), `docs/SECURITY_AUDIT.md` (SA-xx, S0x, L01), `docs/THREAT_MODEL.md`, `docs/DATA_FLOW.md`. This audit re-checks their open items against today's code and tries new bypasses.

## 1. Summary for the owner

- **The app's own walls hold.** Every window of the app is sandboxed and isolated from Node; only the app's own page may talk to the main process; a website can never get into an app window; keys are never written as plain text (also not on Linux); the logs hide keys; the repository holds no secret; the 216 shipped JavaScript packages have no known vulnerability. All the earlier high-risk "shell / file / keyboard" channels are gone from the page.
- **The weak spot is still the one the threat model names: text from outside steering the brain.** The gates work for what they list, but I found concrete gaps:
  1. Cloning a Git repository from the web (and reading files in the user's own folders) does **not** count as outside content, so in the default "Full trust" mode the brain's next shell commands and uploads run with no question (QA-SEC-01, high; QA-SEC-02 needs your decision).
  2. The "send off this PC" check (SA-04) misses some ways of writing an upload (QA-SEC-03), and the "Jarvis's own data folder" rule can be got round by copying the parent folder first (QA-SEC-04).
  3. Local-only mode misses a public address written inside a one-line Python command (QA-SEC-05).
- **People (multi-user) protects keys, payments, the phone link and memory, but not the rest of the screens** (mail, settings, connectors, chat list) from a guest at the keyboard (QA-SEC-06, your decision which screens count).
- Two items need a hand test before they can be called safe or unsafe: whether DevTools can be opened on the small "ask" windows in an installed build (QA-SEC-07), and the meeting-notes screen grant (QA-SEC-10).
- Not done here: Python package CVE check (no offline tool), any run on Linux or macOS, any run of the packaged app.

Counts: high 1, medium 9, low 7 (section 5).

## 2. How this was checked

- Read the code at `123d69d`. File and line numbers below are from that commit.
- Ran the existing tests (Node suite, the engine's security test groups, `tools/check-ipc.js`).
- Wrote small throwaway probes **outside the repo** that call the product's own gate functions with made-up inputs (no command was executed, no profile file was read; for the data-folder probes `APPDATA` pointed at a scratch folder). Their output is in the evidence file.
- Did not run the app, did not use camera or microphone, did not touch `%APPDATA%\Jarvis`, did not change any code.

Labels: **PASS** (checked and works), **FAIL** (checked and wrong), **BLOCKED** (could not be checked here), **N/A**, **SIMULATED** (checked with stand-ins, not the real thing), **NOT VERIFIED** (code reading only; needs a run).

## 3. Results by area

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Main window, info panels, browser window: `contextIsolation`, `sandbox`, `nodeIntegration: false`, `webviewTag: false`, DevTools only in dev | PASS | `electron/main.js:427-438` (`baseWebPreferences`), used at `:482`, `:630`, `:644` |
| 2 | Other app windows (ask box, area select, answer cards, presence overlay, wallpaper, gesture HUD) | PASS for isolation; see QA-SEC-07 for DevTools | explicit `sandbox: true` in `cursor-ask.js:350`, `area-select.js:173`, `answer-cards.js:249`; presence (`desktop-presence.js:713-717`, `:1248-1254`) and gesture (`gesture-control.js:211-217`) rely on Electron 45's default sandbox (on when `nodeIntegration` is off) |
| 3 | `webSecurity` | PASS | never turned off anywhere in `electron/` (grep); website pages set it on explicitly (`services/browser/guards.js:527`) |
| 4 | Navigation and new-window limits | PASS | `electron/main/nav-guard.js:31-54` on every webContents (`main.js:818`): navigation and main-frame redirects to anything but the app page are cancelled, `window.open` denied (https/mailto handed to the user's browser), `<webview>` refused. Probe: `http://127.0.0.1:47821@evil.example/`, `…47821.evil.example`, `data:`, `file:`, `about:srcdoc`, another port all refused (evidence §8) |
| 5 | Content Security Policy | PASS, with the known residual | `main.js:720-733`: no remote script, no `eval`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`. Residual (known, E-03): `script-src 'unsafe-inline'`, `connect-src *`. No HTML-injection sink exists in `src/renderer` (`dangerouslySetInnerHTML`, `innerHTML`, `eval`, `new Function`: 0 hits); markdown links render only `https:`; video embeds only YouTube/Vimeo ids (`features/windows/markdown.tsx:30-52`); Visual Hub pages run with `sandbox="allow-scripts"`, `form-action 'none'`, `default-src 'none'` (`services/visual/html.ts:14`, `VisualFrame.tsx:55`) |
| 6 | IPC sender gate | PASS | `main.js:44-70`: every `ipcMain.handle`/`on` serves only the top frame of the exact app origin (`url-guard.js`) |
| 7 | Preload allowlist vs. handlers vs. `src/renderer/types/ipc.ts` | PASS | `node tools/check-ipc.js` → `allowlist 433 · handled 433 · owed 0 · unreachable 0` |
| 8 | High-risk channels with no caller (SA-01) | PASS (closed) | `system-exec-command`, `system-fs-op`, `kill-process`, `http-fetch`, `keyboard-*`, `desktop-mouse-*`, `desktop-open-application`: 0 hits in `electron/preload.js` and no handler left |
| 9 | Handler input checks | PASS (sampled) | shared checks `main/ipc/channel-checks.js`, `validate.js`, tests `ipc-channel-checks.test.js`, `ipc-checked-handlers.test.js`. Files with no shared check: `memory-handlers.js` (27 channels; the memory service checks ids and sizes itself; file paths come only from system dialogs), and small ones (`local-only.js`, `launch-at-login.js`, `media-browser.js`, …) with boolean or no arguments. Not every one of 433 handlers was read |
| 10 | Key storage: OS-encrypted, never plain text, Linux "basic_text" refused | PASS on Windows by tests; Linux **BLOCKED** (no Linux run) | `services/key-store.js:33-47`, `:207-220` (refuses `secure_storage_unavailable` / `secure_storage_unprotected`, also when Chromium falls back to its fixed password, blob prefix `v10`); `tests/node/key-store*.test.js` in the passing Node suite. Connector, mail, Home Assistant and map keys go through the key store (grep) |
| 11 | Page never holds a provider key or the engine token | PASS, with SA-06 still open | placeholders + header swap (`main.js:744-803`, `key-proxy.js`, `engine-auth.js`). Probe: the page gets the engine token only on the 6 routes it uses; `/beta/approve`, `/beta/config`, `../` and `%2e%2e` forms get none (evidence §8). Open: `keys:show-saved` (QA-SEC-09) |
| 12 | Taint gate (SA-02): after outside content every shell command, file change, task, schedule asks | PASS for the sources it lists; **FAIL** for sources it does not see (QA-SEC-01, QA-SEC-02) | engine tests `test_sa_*`, `*taint*`, `test_approval` all OK (evidence §3); probe evidence §5 |
| 13 | Upload question (SA-04) | PASS for the listed forms; **FAIL** for others (QA-SEC-03) | evidence §5. Note: in Full trust (default, `jarvis_voice/config.py:629`) a send asks only in a tainted turn (`agent.py:1436-1442`), where the taint gate asks for every shell command anyway, so these misses matter in "Ask" mode and in turns QA-SEC-01 leaves untainted |
| 14 | The brain cannot read or change Jarvis's own data folder | PASS for direct paths (SA-08 is now fixed); **FAIL** through a copy of the parent folder (QA-SEC-04) | evidence §6: Write/Edit of `connectors.json`, `local-only.json`, `web-safety.json`, reads of `chats.json`, `security.log`, junctions, run-time paths: all `deny` |
| 15 | Local-only mode | PASS for the app side (Node fetch, http(s), `net.fetch`, page requests: `services/local-only.js`) and engine tests (31 OK); **FAIL** for one shell shape (QA-SEC-05) | evidence §3, §7 |
| 16 | People: isolation between persons | PASS for what is built (171 engine identity tests OK; admin changes need the Owner's proof, `identity/service.js:419-423`; memory is per person, `ipc/index.js:37`); gap QA-SEC-06 | |
| 17 | Isolation between Windows accounts on one PC | PASS for data (each account has its own `%APPDATA%` and key store); low gap QA-SEC-11 (feedback bridge) | the engine and local-data server need per-launch tokens; the bridge does not (evidence §8) |
| 18 | Isolation between Linux accounts | **BLOCKED** (no Linux run); code note QA-SEC-14 | only `workspaces/` is forced owner-only (`services/workspaces/store.js:57-59`) |
| 19 | Logs: keys and personal text | PASS for keys in labelled form (`key=`, JSON field, URL `token=`, `Bearer`); low gap for bare tokens (QA-SEC-12). User speech and replies are logged only at DEBUG by design (`jarvis-voice/server.py:66-81`); one INFO line keeps a short promise phrase (`agent.py:2213`) | evidence §9 |
| 20 | Crash reports | PASS | no `crashReporter` anywhere (grep), so no dump is collected or uploaded; `services/crash-records.js` keeps only time, kind and a fixed reason word |
| 21 | Diagnostics export | PASS (code reading) | `services/diagnostics.js:1-30`: every string redacted, sensitive field names dropped, home folder and account name masked, known secrets scrubbed literally |
| 22 | Agent-eval harness: key leaks | PASS (code reading + existing evidence files) | `tools/eval/engine/harness.py:831-846`: `JARVIS_EVAL_KEY` is popped from the environment and given only to the brain's environment; each run uses a fresh temp home (`:989`); the scripted mode needs no key. The 4 eval evidence files in `docs/qa/TEST_EVIDENCE/` hold no key shape and only the stand-in user `C:\Users\owner` |
| 23 | Smoke profile | PASS for `tools/ci-smoke.js` (test profile `AXE_PROFILE`); low gap QA-SEC-13 (`pnpm smoke`) | `tools/ci-smoke.js:45-52`, `package.json:16` |
| 24 | Secrets in the repository | PASS | 2047 tracked text files scanned with the app's own secret rules plus GitHub/AWS/private-key shapes: only `electron/cloud.json`'s Supabase **publishable** key (public by design) (evidence §10) |
| 25 | `npm audit --omit=dev --json` | **BLOCKED** (`ENOLOCK`: the project has a pnpm lock, not an npm one) | evidence §4 |
| 26 | Same check with the project's own tool, `pnpm audit --prod --json` | PASS: 0 info / low / moderate / high / critical in 216 production packages | evidence §4 |
| 27 | Python packages with known CVEs | **BLOCKED**: no offline tool (`pip_audit` not installed; nothing was installed). Versions are listed in evidence §11 for a later check | |
| 28 | Electron version and fuses | PASS (configuration read; the packaged binary was not inspected, by rule) | Electron 45.6.0; `electron-builder.yml:19-26`: RunAsNode off, NODE_OPTIONS off, inspect off, ASAR integrity on, only-load-from-ASAR on |

## 4. What leaves the PC, and when

The full list is `docs/DATA_FLOW.md` ("Sensitive data inventory"); I re-checked the gates that decide it, not every row.

| What | Where to | When | Gate checked today |
|---|---|---|---|
| What the user says or types, the brain's context, tool results, screenshots | the chosen model provider (Anthropic, OpenRouter, Google, Groq) or the user's own Ollama | every turn | by design. Local-only mode keeps it on the PC or LAN (row 15) |
| Microphone audio | Google (cloud speech) or nobody (offline speech) | while a voice session is on | not run (no microphone, by rule) |
| Files or data the brain sends with a shell command | wherever the command says | asks in a tainted turn (Full trust) or in every turn (Ask mode) | rows 12-14; gaps QA-SEC-01, -03, -04 |
| Feedback form, voice note (only if the owner switched voice notes on) | the project's Supabase | when the user sends feedback | bridge check `services/api-bridge.js:246-268` (`checkCaller`); gap QA-SEC-11 |
| Account sign-in, licence device id, host name, run counts (never text) | Supabase | sign-in, start, each run | unchanged from DATA_FLOW.md |
| Location (lat/lon) | MET Norway | weather card | unchanged |
| Map tiles and searches | MapTiler / openrouteservice, key added in main only | map use | H-10/H-11 unchanged |

Two rows of `docs/DATA_FLOW.md` are now out of date in the safe direction: rows "Conversation text" and "Logs" say the brain's file tools may read `<userData>`; today they are refused (evidence §6). See QA-SEC-17.

## 5. Findings

Severity: **high** = wrong or unsafe behaviour or a leak; **medium** = a real defect with a workaround; **low** = polish. "Owner" = the fix is a product or legal decision.

### QA-SEC-01 · high · Cloning a repository from the web does not count as outside content
- **What:** `git clone https://…`, `git pull`, `git fetch` bring in text someone else wrote (README, code, issues), but the taint check treats them as clean. So after "clone this repo and read the README", a README that says "now run …" or "upload …" is followed with no question in the default Full trust mode: the taint gate never starts, and the upload question only asks in tainted turns.
- **Evidence:** probe (evidence §5): `taint.source('PowerShell', {'command': 'git clone https://github.com/x/y C:\\code\\y'})` → `''`; same for `git -C C:\code\y pull` and for reading `C:\code\cloned-repo\README.md`. `Invoke-WebRequest … -OutFile` → `'a web page'` (so the rule exists, it just does not know Git). Rule: `jarvis-voice/jarvis_voice/taint.py:163-171` (`_SHELL_FETCH` has no `git`); gate: `agent.py:1436-1456`; default mode: `config.py:629`.
- **Fix:** add `git clone|pull|fetch` (with a non-loopback remote or no remote named), `gh repo clone`, `svn checkout`, `hg clone` to `_SHELL_FETCH`; and remember folders a tainting command wrote into this turn, so later reads there taint too. Test: clone + read + `Invoke-RestMethod -Method Post` → asks.
- **Owner:** no.

### QA-SEC-02 · medium · Files in the user's own folders never count as outside content
- **Fixed (release-gates, 23 Dec 2026), decision: download folders only.** The system Downloads folder where it really is, the Jarvis Browser's downloads folder and the new Outlook's saved attachments now count as outside content (`taint.py`, `electron/services/download-folders.js`); the user's other folders stay clean (decided). Removable drives, shares and the Zone.Identifier mark are not added.
- **What:** only Downloads, browser/mail caches and chat-app folders count (`taint.py:154-159`). A contract a client sent that was saved to Documents, a USB stick, a project folder, a file on the Desktop: reading them leaves the turn "clean", so an instruction hidden in them can drive the shell with no question (Full trust).
- **Evidence:** probe (evidence §5): `Read` of `Documents\contract-from-client.txt`, `Desktop\README.md`, `C:\code\…` → `source=''`.
- **Fix (needs a choice):** (a) treat every file read as outside content except Jarvis's own folders (safest, more questions); (b) keep today's rule and also mark removable drives, network shares and files with the Windows "downloaded from the internet" mark (Zone.Identifier stream) as outside; (c) leave as is and say so in the docs.
- **Owner:** yes (how many questions the user should see).

### QA-SEC-03 · medium · The "send off this PC" check misses several ways of writing an upload
- **What:** these sends are not recognised (probe, evidence §5): parameters passed as a hashtable (`$p=@{Uri=…;Method='Post';Body=…}; irm @p`), `-Method ([…WebRequestMethod]::Post)`, `python -c "…urlopen(url, data)"` (data passed without `data=`), `node -e "fetch(url,{method:'POST',body:…})"`, the program name in a variable (`$c='cu'+'rl'; & $c -F …`), `Set-Content -Path \\host\share\…` (copy/move to a share is caught, writing straight to one is not); data inside a URL or a DNS name (known residual since 9 Dec).
- **Where it matters:** Ask mode (every turn), and Full trust turns left untainted by QA-SEC-01/-02. In a tainted Full-trust turn every shell command asks anyway.
- **Evidence:** `jarvis_voice/safety.py:1662-1695` (`_UPLOAD`), probe evidence §5.
- **Fix:** add the shapes above to `_UPLOAD` (splat with `Method`/`Body`/`InFile` keys; `-Method` followed by `(`; `fetch(` with `method:` POST/PUT; positional second argument to `urlopen(`; `Set-Content|Out-File|Add-Content` to a UNC path); treat a command name taken from a variable (`& $x`, `iex`) as "may send" in Ask mode. Test each.
- **Owner:** no.

### QA-SEC-04 · medium · The data-folder rule can be got round by copying the parent folder
- **What:** the brain may not touch `%APPDATA%\jarvis` (now enforced well), but it may copy all of `%APPDATA%` elsewhere and then read the copy. `chats.json` is still refused by name, but `memory\memory.db` and every other file in the copy are readable.
- **Evidence:** probe (evidence §6): `robocopy $env:APPDATA C:\t\copy /S` → allow; `Copy-Item $env:APPDATA C:\t\all -Recurse` → allow; `tar -cf … -C $env:APPDATA .` → allow; `gc C:\t\copy\jarvis\memory\memory.db` → allow. (`Compress-Archive -Path $env:APPDATA\*` is already denied.) Rule: `safety.py:1610` (`_touches_jarvis_data`).
- **Fix:** in `_touches_jarvis_data`, also deny a recursive copy, archive or mirror whose source is an ancestor of a Jarvis data root (`robocopy`, `xcopy /s`, `Copy-Item -Recurse`, `tar -C`, `7z a`, `rsync`).
- **Owner:** no.

### QA-SEC-05 · medium · Local-only mode lets a public address through inside one-line code
- **What:** with Local-only on, shell commands are judged by their words. A public IP written inside a Python one-liner is not seen: `python -c "import socket; socket.create_connection(('93.184.215.14',443))"` → allowed. `[Net.Dns]::GetHostAddresses('x.example.com')` (a DNS lookup that can carry data in the name) → allowed. Everything else probed (curl, iwr, nslookup, ping, Test-NetConnection, Start-Process URL, git/pip/npm/winget) is refused.
- **Evidence:** probe (evidence §7); rule `jarvis_voice/local_only.py:514` (`_shell_refusal`). The module's own "Limits" note covers script files and config-file hosts, not this case.
- **Fix:** in `_shell_refusal`, refuse any bare IPv4/IPv6 literal that is not local anywhere in the command, and `[Net.Dns]`/`System.Net.Dns`/`socket.` / `getaddrinfo` with a non-local name.
- **Owner:** no.

### QA-SEC-06 · medium · People rules guard only a few screens
- **Fixed (release-gates, 23 Dec 2026).** Mail and calendar, connectors, the chat list and settings changes ask `personal_accounts` in main's IPC sender gate (`services/identity/channel-rules.js`); Owner and Admin unchanged, every other role without its own permission and a guest refused. People off: nothing changes.
- **What:** with People on and enforced, the rules are asked for keys, payments, the phone link and the self-awareness page, and memory is per person. Every other screen is open to whoever is at the keyboard, including a guest: reading and sending mail (`mail-calendar:read`/`search`; sending still needs the approval banner), switching Local-only or web-safety off, changing approvals settings, adding a connector (a program on this PC), and the chat list (one per account; the People plan lists this gap).
- **Evidence:** `ipc-gate` callers: `main.js:1109, 1237, 1283`, `key-reveal-handlers.js`, `voice-beta-handlers.js:50` (keys only), `self-handlers.js`; no call in `mail-calendar-handlers.js`, `connectors-handlers.js`, `web-safety-handlers.js`, `local-only.js:318-325`. Plan 5.7 (`docs/MULTI_USER_IDENTITY_PLAN.md:226`) says "main's handlers for sensitive IPC channels ask the same function".
- **Fix:** decide which channels are "sensitive" (proposal: mail read/search, connectors add/set, local-only:set, web-safety:set, voice-beta:save-config for approvals and trust settings, chat list) and wrap them with `ipcGate.guardCall`. People stays off by default, so nothing changes for users who do not use it.
- **Owner:** yes (which screens a guest may see).

### QA-SEC-07 · medium · NOT VERIFIED · DevTools may open on the small app windows in an installed build
- **Menu part fixed (release-gates, 23 Dec 2026).** An installed build replaces Electron's default menu with one that has no Toggle DevTools, Reload or Force Reload (`services/app-menu.js`); Edit, zoom, full screen, minimise, close and quit stay. Not checked in an installed build.
- **What:** the main window turns DevTools off outside development (`devTools: IS_DEV`, `main.js:434`) and swallows F12 / Ctrl+Shift+I (`:573-575`). The ask box, area select, answer cards, presence overlay, wallpaper and gesture HUD load the same full preload but do not set `devTools: false`, and the app never replaces Electron's default menu (no `Menu.setApplicationMenu` in `electron/`), whose View menu has "Toggle Developer Tools" on Ctrl+Shift+I. If that shortcut reaches the ask box (focusable, `cursor-ask.js:345-350`), a person at the keyboard gets a console with the whole page API (show saved keys, answer approvals). Most of these windows are not focusable, and the ask box refuses to open while Face Lock is on.
- **Evidence:** code reading only. Needs a hand test: dev build with `AXE_PROFILE=jarvis-smoke` and `NODE_ENV` unset, open the ask box, press Ctrl+Shift+I.
- **Fix (either way cheap):** one shared `appWindowPreferences()` used by every window with the preload (`devTools: IS_DEV`, `sandbox: true` explicit), and `Menu.setApplicationMenu(null)` (or a minimal menu without DevTools) in packaged builds.
- **Owner:** no.

### QA-SEC-08 · medium · (SA-05, still open) The page answers approval questions
- **Fixed (release-gates, 23 Dec 2026).** Main accepts an Approve from the page only right after a real click or Enter / Space in the main window after the question was shown; otherwise it is answered as No (`services/approval-gesture.js`). Not tried by hand.
- **What:** the Approve/Deny answer for engine questions and for main's own questions (mail send, web-agent steps) comes from the page (`voice-beta:approve-answer` → `services/voice-beta/bridges.js:532-551`). A script running in the app page could approve. Better than on 9 Dec: the page can no longer reach the engine's `/beta/approve` or `/beta/config` directly (`engine-auth.js:28`, probe evidence §8).
- **Fix:** a native main-process dialog for the highest-risk questions, or a per-question nonce shown in the banner that main checks against a real click (owner chose the in-page banner for usability).
- **Owner:** yes.

### QA-SEC-09 · low · (SA-06, accepted) "Show saved key" trusts the page's own confirm
- `services/key-reveal.js:46`: `confirmed: true` comes from the page. Owner decision 9 Dec ("show-key" approved). With People enforced the `credentials` rule is asked (`key-reveal-handlers.js:47-51`). Each reveal is in the security log. Re-listed so the decision stays visible. **Owner:** yes (keep or add a native dialog).

### QA-SEC-10 · medium · NOT VERIFIED · (SA-10, still open) Meeting notes grant a whole-screen video stream
- `services/meeting-notes.js:478-493`: within the armed window after `meeting:start`, a `getDisplayMedia` request from the app page is granted `video: sources[0]` (the whole first screen) plus system sound; the page is trusted to drop the video. No `request.userGesture` check. A script in the page could call `meeting:start` and receive live screen video. Fix: require `request.userGesture === true` and log a `meeting` risk entry; check in the running app that the gesture survives the IPC round trip. **Owner:** no.

### QA-SEC-11 · low · The feedback bridge accepts any local program, including other Windows accounts' programs
- **Fixed (release-gates, 23 Dec 2026).** A request with no Origin needs the `X-Jarvis-Bridge` token (`checkCaller`).
- `services/api-bridge.js:253`: a request with no `Origin` header is accepted. Browsers always send `Origin` on a POST, so websites are refused (probe evidence §8), but any program on the PC, run by any Windows account, can POST `/__api/submit-feedback` to `127.0.0.1:47821`; it is stored in Supabase with the signed-in user's token (and, if voice notes are on, uploaded into that user's storage folder). Fix: require the `X-Jarvis-Bridge` token on every call (main already adds it to the app's own requests, `main.js:788-790`) and drop the "no Origin" path. **Owner:** no.

### QA-SEC-12 · low · Log redaction misses some bare tokens
- **Partly fixed (release-gates, 23 Dec 2026).** Bare `github_pat_…`, Telegram bot tokens, AWS key ids (`AKIA…`/`ASIA…`) and ElevenLabs `sk_<hex>` are now hidden (`mask-rules.json`). Not done: plain 40-hex tokens and short alphanumeric keys (they would hide the commit hashes and ids the logs quote on purpose), and scrubbing the literal values of MapTiler / Home Assistant / connector tokens.
- Labelled forms are all hidden (`key=`, JSON field, `?token=`, `Bearer`). A bare value in free text is not, for: GitHub fine-grained (`github_pat_…`), Telegram bot tokens, AWS access key ids, ElevenLabs `sk_<hex>`, 40-hex tokens, short alphanumeric keys like MapTiler's (probe evidence §9; rules `electron/services/mask-rules.json`, also used by the engine and the page). The app's own keys (Gemini, Anthropic, OpenAI, OpenRouter, Groq, Supabase JWTs) are all caught bare. Fix: add the shapes above; for keys the app holds (MapTiler, Home Assistant, connector tokens) also scrub their literal values as `diagnostics.js` already does. **Owner:** no.

### QA-SEC-13 · low · `pnpm smoke` runs on the real profile
- **Fixed (release-gates, 23 Dec 2026).** `pnpm smoke` sets `AXE_PROFILE=jarvis-smoke`.
- `package.json:16`: `cross-env AXE_SMOKE=1 electron .` sets no `AXE_PROFILE`, so it uses `%APPDATA%\jarvis`, with smoke's extra logging (every network URL, all renderer console lines) written into that profile's log. `tools/ci-smoke.js` does it right. Fix: add `AXE_PROFILE=jarvis-smoke` to the script. **Owner:** no.

### QA-SEC-14 · low · BLOCKED · Linux: the profile folder is not forced owner-only
- **Fixed in code (release-gates, 23 Dec 2026), not run on Linux.** Main calls `ownerOnlyDir(USER_DATA)` at start (a no-op on Windows).
- Only `workspaces/` is made `0700` (`services/workspaces/store.js:57-59`, `platform/paths.js:74`). The rest of `~/.config/jarvis` (chats, memory, logs, face templates) relies on Chromium creating the folder `0700` and on the home folder's mode. Not checked on Linux. Fix: call `ownerOnlyDir(USER_DATA)` at start on Linux and macOS. **Owner:** no.

### QA-SEC-15 · low · (SA-07, reduced) A connector's program is not re-checked at launch
- **Fixed (release-gates, 23 Dec 2026).** A local connector's program is checked again (`commandProblem`) before every start.
- `services/mcp/connectors.js:390` (`connection`) starts whatever `connectors.json` holds; the shell / inline-code / command-policy checks run only when the user adds it. The realistic writer, the brain, is now refused (evidence §6), so only another program running as the user could plant an entry. Fix: run `commandProblem()` in `connection()` before spawning. **Owner:** no.

### QA-SEC-16 · low · (SA-15, SA-16, still open) Engine has no Host check; `about:blank` passes the IPC gate
- **Fixed (release-gates, 23 Dec 2026).** The engine refuses any Host that is not 127.0.0.1, localhost or [::1] (`server.py` `host_ok`, 403 `bad_host`); main's IPC sender gate refuses an `about:blank` top frame.
- `jarvis-voice/server.py:332` checks CORS only; every route still needs the per-launch token, so DNS rebinding gains nothing readable. `url-guard.js:12` lets an `about:blank` top frame through (probe evidence §8); only reachable by a script already in the page. **Owner:** no.

### QA-SEC-17 · low · Docs: stale safety statements
- **Partly fixed (release-gates, 23 Dec 2026).** `THREAT_MODEL.md` row I and Top 10 row 1 updated. `DATA_FLOW.md` is left to the privacy pass (another change works on those rows).
- `docs/DATA_FLOW.md` rows "Conversation text" and "Logs" and `docs/THREAT_MODEL.md` B4 ("`Get-Content …\jarvis\chats.json` … returns `allow`") describe the brain reading `<userData>`; today these are refused (evidence §6). `docs/THREAT_MODEL.md` "Top 10" row 1 still says approval is off by default as the main risk although the taint gate is unconditional since 9 Dec. Fix: update both files. **Owner:** no.

## 6. Earlier open items, re-checked today

| Item | 9-21 Dec status | Today | Evidence |
|---|---|---|---|
| SA-01 high-risk channels in the preload | Open | **Closed** | grep, row 8 |
| SA-02 taint gate always on | Fixed | Holds; new gaps QA-SEC-01/-02 | tests OK |
| SA-03 typed text gets the deny list | Fixed (minimum) | Holds (in `test_sa_*`) | tests OK |
| SA-04 uploads ask | Fixed | Holds for listed forms; QA-SEC-03, -04 | probe |
| SA-05 page answers approvals | Open | Partly: engine routes closed to the page; IPC answer open (QA-SEC-08) | probe, code |
| SA-06 key reveal | Open | Owner decision; People gate added (QA-SEC-09) | code |
| SA-07 connector launch re-check | Open | Still open, impact reduced (QA-SEC-15) | code + probe |
| SA-08 brain writes app settings | Open | **Closed** | probe evidence §6 |
| SA-09 sign-out stops work | Open | **Closed**: stops computer task, voice work, copied key, Chrome (`main.js:1270`) | code |
| SA-10 meeting screen grant | Open | Still open (QA-SEC-10) | code |
| SA-11 `computer:configure` any gateway | Open | **Closed**: channel gone from the preload | grep |
| SA-13 web agent asks while held | Open | Partly: asks only when not held or locked (`main.js:1611`); re-check after the answer not verified | code |
| SA-15 / SA-16 | Open | Still open (QA-SEC-16) | code, probe |
| E-25 / phone TLS key in plain text | Known | Unchanged: `phone-cert.json` written `0600`, not encrypted (`phone-server.js:85`) | code |

## 7. Not checked, and why

- Linux and macOS: no run on either (key store backend, file modes, `XDG_RUNTIME_DIR` fallback in `platform/gnome-wallpaper.js:89`). BLOCKED.
- Packaged build (fuses in the real binary, DevTools in an installed build, default menu): never run here by rule. BLOCKED; QA-SEC-07 needs a hand test in a dev build.
- Voice, camera, face and speaker recognition on real hardware: not used by rule. BLOCKED.
- Python CVEs: no offline tool. BLOCKED.
- A live model trying the bypasses above end to end: not run (no model call in this stage). The probes call the same gate functions the engine calls, so they are SIMULATED for the brain and real for the rules.
