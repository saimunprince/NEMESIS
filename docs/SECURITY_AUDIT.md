# Security Audit

Summary of the security state on 8 December 2026. The findings themselves, with code references and fixes, are in `SECURITY_REVIEW_ELECTRON.md` (31 findings), `SECURITY_REVIEW_ENGINE.md` (24 findings) and `THREAT_MODEL.md` (actors, STRIDE tables, top 10 residual risks). This file says what is closed, what is open and in what order to close it. Finding ids (S-1 …) match `REPOSITORY_AUDIT.md`.

## Checked for this summary

| Check | Result |
|---|---|
| Node and Python security tests (URL and path guards, command policy with 186 cases, brain shell policy with 93 bypass strings, key store, IPC argument checks, log redaction) | pass (part of the suites in `REPOSITORY_AUDIT.md`) |
| IPC contract | 294 channels, all handled, all with argument checks |
| `pnpm audit --prod` | 1 high, 2 moderate, all under `exceljs` (S-3) |
| Secrets in the repository | `.gitleaks.toml` and a CI job exist; no scan was run locally for this summary |
| Hardcoded keys or tokens in code | none found by search; one private LAN address remains in test fixtures and a docstring (no network call) |
| Python dependency audit | NOT RUN (no `pip-audit` in the runtimes) |

## Controls in place

| Control in the brief | State |
|---|---|
| Context isolation, renderer sandbox, no Node in the page | in place |
| Content Security Policy | in place; `'unsafe-inline'` remains for Visual Hub pages |
| IPC schema validation | every channel checks its arguments (`channel-checks.js`, `validate.js`); some are marked "partial" there (counts in `IPC_CHANNELS.md`) |
| Secure key storage | OS key store through `safeStorage`, fail-closed, no plain-text fallback |
| Command validation | `safety.py` (engine) and `command-policy.js` (main): one normaliser, hard-deny list, secret-file rules |
| Path traversal protection | `fs-policy.js`, `path-guard.js` |
| Prompt injection defences | untrusted-content wrapping and prompt rules always; taint gate ON in every turn that read untrusted content, whatever "Ask before irreversible actions" says (SA-02, fixed 9 Dec 2026; corrected here 19 Dec 2026, see "Taint gate state, checked 19 Dec 2026" below) |
| Capability permissions | skills declare permissions and the engine enforces them; background agents have fixed tool lists |
| Redaction, audit log | one redactor for logs; `security.log` records refusals, approvals, sign-ins, key saves |
| Emergency stop | Esc hook and Stop during screen control, checked between every input |
| Electron fuses, ASAR integrity | on in the packaged app |
| Face Lock | optional, PIN fallback, data local |
| Dependency scanning | `pnpm audit` in CI, not blocking; no Python audit |
| Update verification | no update feed exists |
| Risk classes with confirmation for high risk | built as an optional setting, OFF by default (owner decision of 3 Nov 2026) |
| Temporary permission grants, dry run, plugin isolation | not built |

## Open, in order

| ID | Pri | Risk | Next step |
|---|---|---|---|
| S-1 | P0 | ~~Content the brain reads can steer it to the shell while approval and the taint gate are off~~ | **Closed 9 Dec 2026** (owner decision; SA-02): the taint gate runs in every tainted turn. This row was stale until 19 Dec 2026 |
| S-2 | P1 | Typing and key presses from the brain's screen tools skip the command policy | **Minimum fixed 9 Dec 2026** (SA-03: typed text gets the deny list; screen `type` / `key` are in the taint gate unless the screen is the turn's only source). Still open: the focus check (shell or Run box in front) and the clipboard paste |
| — | P1 | Persistent injection through memory notes, `SOUL.md`, scheduled prompts (risk 3) | protect those files in tainted turns; show scheduled prompt text |
| — | P1 | Data leaving through allowed commands and web tools (risk 4) | outbound rule for tainted turns |
| — | P2 | A script in the app page has every channel (risk 5) | split the preload per window; nonce-based CSP |
| S-6 | P2 | Phone remote needs only the account password | pairing confirmed on the PC, visible indicator, kill switch |
| S-3 | P2 | `unzipper` advisory under `exceljs` (not reachable today) | pnpm override to ≥ 0.12.4, then read a real `.xlsx` |
| S-5 | P2 | Face-recognition templates and the phone TLS key unencrypted | store through the key store |
| S-4 | P2 | Engine files not verified at start; installer unsigned | hash manifest inside the asar; signing needs a certificate |
| — | P2 | No Python dependency audit | add `pip-audit` to CI |

## Closed in this session

- R-1: the wake word listener, which holds the microphone, now ends itself when the app's process is gone (`wake_word_bg.py`, tests in `jarvis-voice/tests/test_wake_kws.py`). Before, a crash or a Task Manager kill left it listening.
- R-2: the test suite no longer contacts a fixed LAN address by default.

## Consolidation audit, 9 Dec 2026, commit acd6f94

Scope: points 1 and 11 of the owner's plan (critical security problems; authorization of every high-risk operation). Method: code reading at `acd6f94` (`git rev-parse HEAD` = `acd6f94…`), plus the probes listed below. The app was not launched and nothing was exploited. No product code was changed in this pass (see "Fixes").

### Evidence produced for this section

| Check | Command | Result |
|---|---|---|
| Preload allowlist vs handlers | `node tools/check-ipc.js` | `allowlist 382 · handled 382 · owed 0 · unreachable 0` |
| Engine command policy today | `safety.review_tool(...)` called with `voice-runtime/venv` Python (probe script kept outside the repo) | `schtasks /create …` **deny**; `Register-ScheduledTask …` **deny**; `Invoke-RestMethod -Method Post … -InFile <document>` **allow**; `Get-Content $env:APPDATA\jarvis\chats.json` **allow**; `Remove-Item …\voice-beta-agent\projects -Recurse` **allow**; `mcp__computer__type {"text":"powershell -ec AAAA"}` **allow**; `Write ~\.claude\scheduled_tasks.json` **deny**; `Read %APPDATA%\jarvis\voice_beta.json` **deny**; `Write %APPDATA%\jarvis\{connectors,routines,web-safety,chrome-control}.json` **allow**; `Set-Content -Path $env:APPDATA\jarvis\connectors.json …` **allow**; `Remove-Item <log dir>\security.log` **allow** |
| Callers of high-risk channels | `grep` of `src/renderer` (new UI), the classic bundle (`dist/assets/index-jctDx1f9.js`, `dist-src/index-jctDx1f9.deob.js`) and `jarvis-voice` | no caller anywhere for `system-exec-command`, `system-cancel-command`, `system-fs-op`, `kill-process`, `http-fetch`, `keyboard-press`, `keyboard-type`, `desktop-mouse-move/click/drag/toggle`, `desktop-scroll`, `desktop-open-application`; none is typed in `src/renderer/types/ipc.ts` |
| HTML injection sinks in the new UI | `grep -rn "dangerouslySetInnerHTML\|innerHTML =" src/renderer` | none; Visual Hub frame is `sandbox="allow-scripts"` only (`src/renderer/features/visual/VisualFrame.tsx:55`) |
| Electron version and fuses | `package.json:72`, `electron-builder.yml:15-22` | Electron 45.6.0; RunAsNode, NODE_OPTIONS, inspect off; ASAR integrity and OnlyLoadAppFromAsar on |
| `pnpm audit`, Python dependency audit | not run | **Not verified**: needs network |

### Electron hardening (`electron/main.js`)

| Control | Where | State |
|---|---|---|
| contextIsolation, sandbox, no node, no webview, devtools only in dev | `main.js:321-332` (`baseWebPreferences`) | in place for every window |
| IPC sender gate (top frame, exact app origin) | `main.js:39-71`, `services/url-guard.js:9-24` | in place for every `ipcMain.handle`/`on`; refusals logged. `about:blank` top frames pass (`url-guard.js:12`, SA-16) |
| CSP | `main.js:618-645` | scripts `'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:`; `connect-src *`; `frame-src 'self' https: http: blob: data:`; `object-src 'none'` |
| Navigation guards | `main.js:722-741` | `setWindowOpenHandler` deny; `will-navigate` and main-frame `will-redirect` limited to the app origin; Visual Hub frames cannot navigate; webviews refused |
| Permissions | `main.js:709-713` | media, camera, microphone, clipboard, notifications for the app page only, no prompt |
| getDisplayMedia | `main.js:715-719` → `services/meeting-notes.js:357-370` | only while a meeting is recording, within 20 s of `meeting:start` (`meeting-notes.js:28`), once, app page only (SA-10) |
| Preload | `electron/preload.js:24-352, 423-435` | one hand-kept allowlist for every window (no generator script remains; `package.json:17` has only `ipc:check`); `on()` unrestricted (listen only) |

### Local listeners

| Listener | Bind | Auth | Host / Origin check | Notes |
|---|---|---|---|---|
| Engine `jarvis-voice/server.py` (routes `server.py:341-820`) | `127.0.0.1`, kernel port (`server.py:869`) | per-launch token, constant time, every route (`server.py:228-238`); `/relay/gemini/*` has its own ticket | CORS regex: any loopback port (`server.py:326-331`); **no Host check** (E-22) | main adds the token to the app page's engine requests (`services/engine-auth.js:62-80`), so the page can call every route, including `/beta/config` and `/beta/approve` (SA-05) |
| Chrome bridge `services/chrome-control.js` | `127.0.0.1`, only while switched on | Bearer pairing secret, hashed, `timingSafeEqual` (`chrome-control.js:374-379`) | loopback peer, exact `Host`, `Origin` = `chrome-extension://<id>` pinned at first pairing, JSON only (`chrome-control.js:382-396`) | solid |
| Static page server + `/__api` bridge | `127.0.0.1:47821+` (`main.js:569-600`) | bridge: token header added by main, `Host`/`Origin` checked (E-16) | page server: **no Host check** (SA-15) | serves `dist/` and media only (`static-server.js:41`) |
| Local data (Supabase stand-in) | `127.0.0.1`, random port (`local-data.js:282`) | per-launch API key, HTTP and WS (`local-data.js:197, 277`) | `Access-Control-Allow-Origin: *` (`local-data.js:174`), harmless without the key | — |
| Mail OAuth loopback | `127.0.0.1`, random port (`mail-calendar/oauth.js:90`) | `state` (`oauth.js:57`) + PKCE | — | account sign-in loopback (`cloud-account.js:193`) relies on PKCE only (Info) |
| Phone page | private LAN address, self-signed HTTPS (`phone-server.js`) | Supabase sign-in | — | S-6 |

### High-risk operation inventory

Lock = Face Lock plus the sign-out hold (`heldOrLocked`, `main.js:1215-1222`); "/ yes" = checked again after the awaits. Main cannot tell a click from a script on any IPC channel, so every renderer-reachable row is "yes, if a script runs in the app page"; the last column says what else limits it.

| Operation | IPC channel → handler | Lock / re-check | User approval (bypass) | Security log | Argument checks | Page without a gesture |
|---|---|---|---|---|---|---|
| Shell (Classic `os_exec`) | `system-exec-command` → `main/ipc/system-handlers.js:234-300` | none | none; deny list only (`command-policy.js`) | none for allowed commands | `checks.execArgs`, cwd (`:236-258`) | yes; **no caller in either UI** (SA-01) |
| Cancel command | `system-cancel-command` → `system-handlers.js:322-337` | none | none | none | `checks.cancelArgs` | yes; no caller |
| Shell by the voice brain | engine, no IPC: `agent.py:2290-2343` | engine interrupted on Face Lock (`main.js:1372`), not on sign-out (SA-09) | irreversible kinds only when "Ask before irreversible" is on (default off); taint gate and sends off the PC always (SA-02, SA-04, fixed 9 Dec 2026); answer comes from the page (SA-05) | denials and approvals | `safety.review_tool` deny list | n/a |
| Local MCP connector (program launch) | `connectors:add` → `main/ipc/connectors-handlers.js:73-78` → `services/mcp/connectors.js:366-378`; launch `connectors.js:268-276` | yes / yes (`connectors.js:496-513`) | `confirmLine` echoed by the page, no main dialog; engine asks per policy | `recordRisk('connector')` | `draftArg`; shells, inline code, command policy (`connectors.js:228-235`) **at add time only** (SA-07) | yes |
| Remote MCP connector (data leaves the PC) | engine event `connector` → `connectors.call` (`connectors.js:496`) | yes / yes | engine policy ask / reads / all, on the banner | `recordRisk('connector')` | tool must be known; result ≤ 20 000 chars | n/a |
| Open app by name | `desktop-open-application` → `services/desktop-manager.js:716` | none | none | none | fixed map / resolved exe, metacharacters refused (E-06) | yes; no caller (SA-01) |
| Open file or URL | `system-open` → `system-handlers.js:218-232` | none | none | none | https or allowed file; no executables, no UNC (E-05) | yes (classic caller) |
| End a process | `kill-process` → `system-handlers.js:755` | none | none | none | `process-policy.js` (E-24) | yes; no caller (SA-01) |
| File write / rename / delete | `system-fs-op` → `system-handlers.js:159-212` | none | none | none | `fs-policy.js`, user folders, 10 MB (E-04) | yes; no caller (SA-01) |
| Persistent prompt files | `skills-save` → `main/ipc/skills-handlers.js:241` (native dialog `:153`); `write-bootstrap-file` → `main.js:1005` | none | skills: **main-process dialog**; bootstrap: none | none | name allowlists | yes (bootstrap) |
| Files Jarvis made | `docs:open/reveal/stat/preview/copy-image` → `main/ipc/docs-handlers.js:57-61` | Face Lock only (`main.js:1408-1414`) | none | none | Office / `.png` inside Documents\Jarvis, realpath (`doc-files.js:41-57`) | yes |
| Clipboard read | `clipboard-read` → `system-handlers.js:629-641` | none | none | none | — | yes (clipboard tool, Keys page) |
| Clipboard write | `clipboard-write` → `system-handlers.js:643` | none | none | none | `checks.clipboardArgs` | yes |
| Keyboard | `keyboard-press`, `keyboard-type` → `main/ipc/whatsapp-handlers.js:122, 169` | none | none | none | validated; only the length is logged (E-23) | yes; no caller (SA-01) |
| Mouse | `desktop-mouse-move/click/drag/toggle`, `desktop-scroll` → `desktop-manager.js:415-559` | none | none | none | numbers checked | yes; no caller (SA-01) |
| Computer agent (Agent-S3 sidecar) | `computer:run` → `main/ipc/computer-handlers.js:62` → `computer-manager.js:384-418`; `computer:configure` → `:60` | **none** (task stopped on Face Lock, `main.js:1372`; not on sign-out) | none | `recordRisk('computer')` start / finish (`computer-manager.js:418, 792`) | task ≤ 16 000 chars; `configure` takes any http(s) gateway + key (SA-11) | yes (classic caller) |
| Screen control by the voice brain (`mcp__computer__*`) | engine, no IPC (`screen.py`, `hands.py`) | interrupted on Face Lock | taint gate covers `type` / `key` in tainted turns, setting on or off (SA-02, fixed 9 Dec 2026) | none | typed text gets the shell deny list (SA-03, fixed 9 Dec 2026; residuals open) | n/a |
| Screenshot | `desktop-screenshot` → `desktop-manager.js:284` | Face Lock only (`:288`) | none | none | screen index | yes (screenshot tool) |
| Visual Hub capture | `visual-hub-capture`, `visual-hub-capture-page` → `system-handlers.js:440, 469` | none | none | none | rectangle only; main takes the picture | yes |
| Camera / microphone | permission handler `main.js:709-713` | page-side | none (no prompt) | none | app origin only | yes |
| Meeting notes (system sound + screen) | `meeting:start` → `main/ipc/meeting-handlers.js:56` → `meeting-notes.js:203-240`; `getDisplayMedia` → `main.js:715` → `meeting-notes.js:357-370` | yes; polled every 2 s while recording (`meeting-notes.js:237`) | none (Start in the page) | `recordRisk('meeting')` (`meeting-notes.js:107, 239`) | 20 s window, one capture, app URL | yes: `meeting:start` arms it; the page gets a full-screen **video** track and is trusted to stop it (SA-10) |
| Send mail | `mail-calendar:send` → `main/ipc/mail-calendar-handlers.js:162` → `mail-calendar/index.js:558-587` | yes / yes (`:559, :577`) | **askUser, main-side**, whole message shown (`:569-574`); page can answer (SA-05) | `recordRisk('mail_send')` asked + sent | `checkMail`, body cap | yes, banner still required |
| Draft mail | `mail-calendar:draft` → `index.js:536-551` | yes / yes | none (draft only) | none | `checkMail` | yes |
| Add calendar event | `mail-calendar:add-event` → `mail-calendar-handlers.js:141` → `index.js:589-622` | yes / yes | askUser | `recordRisk('calendar_add')` | title, times, max span | yes, banner required |
| Home Assistant action | `home:action` → `main/ipc/home-handlers.js:92` → `home-assistant.js:606-661` | yes / yes, plus connection generation and allowlist again (`:630-650`) | askUser for "approve" domains; "allow" domains run at once | `recordRisk('home_action')` for "approve" domains only | entity pattern, fixed service table, allowlist | yes |
| Chrome control (user's own Chrome) | engine event `chrome` → `chrome-control.js:598-713`; settings `chrome:*` → `main/ipc/chrome-control-handlers.js:62-82` | yes / yes after every reply (`after()`, `:621-631`) | askUser on every commit click / Enter / checkout address, whatever the settings (`:693-703, 718-731`) | `recordRisk('chrome')` every action | action schema, allowlisted https sites, no password / payment / OTP fields, no secret-looking text | settings only |
| Web agent submit (controlled browser) | engine event `browser` → `services/web-agent.js:531-574` | **Face Lock only** (`main.js:1296`); no re-check after the answer (SA-13) | askUser when `askBeforeImportant` (default on); engine-approved steps skip it (`approved` set only by the engine, `browser.py:463-466`) | `risky_action` area `web` | `riskOf`; password / payment fields refused | n/a |
| Show / copy a saved key | `keys:show-saved`, `keys:copy-saved` → `main/ipc/key-reveal-handlers.js:39-40` → `services/key-reveal.js:44-55` | yes / yes (copy) | **page sends `confirmed: true`**, no main dialog (SA-06) | `key_viewed` (slot, action) | slot allowlist | yes |
| Approval answer | `voice-beta:approve-answer` → `main/ipc/voice-beta-handlers.js:56` → `voice-beta-manager.js:2621-2637` | — | this is the approval; any page script can send it (SA-05) | engine records approvals | 32-hex id, single use, `approved === true` | yes |
| Push to phone | `sendToPhone` (`main.js:1325, 1507`), routines | routines held while locked or signed out | a brain-made routine that sends to the phone asks first (`routines.js` header) | routine runs recorded | 300-char cap | n/a |
| Notification reader | `notif-reader:*` → `main/ipc/notification-reader-handlers.js:37-47` | yes | off until switched on | none | — | yes |
| Fetch through main | `http-fetch` → `system-handlers.js:691` | none | none | none | https GET/HEAD, public addresses, 5 MB (E-07) | yes; no caller (SA-01) |

### Earlier findings, re-checked at acd6f94

Electron review (`SECURITY_REVIEW_ELECTRON.md`):

| ID | Status | Evidence |
|---|---|---|
| E-01 | Fixed | `url-guard.js:9-24` compares parsed origins, refuses userinfo |
| E-02 | Fixed (gate); residual open | `main.js:39-71`; one allowlist for all windows, 13 high-risk channels with no caller (SA-01) |
| E-03 | Fixed with residual | `main.js:618-633`: no remote script or eval; `'unsafe-inline'`, `connect-src *` remain |
| E-04, E-05, E-07, E-13, E-14, E-15, E-24 | Fixed | `system-handlers.js:159-232, 691, 755`; `fs-policy.js`. Residuals as written (parsers in main; symlink to UNC) |
| E-06, E-11, E-12, E-16, E-22, E-23, E-26, E-27 | Fixed | as in the 2-3 Dec notes |
| E-08 | Fixed as designed (deny list in main); residual open | `system-handlers.js:242-252`: no dialog, no log of allowed commands, no caller (SA-01) |
| E-09, E-28 | Fixed | Electron 45.6.0; fuses `electron-builder.yml:15-22` |
| E-10 | Fixed, then **partly undone** | placeholders + header swap in place (`main.js:647-706`); `keys:show-saved` returns the real key to the page on a page-supplied flag (SA-06) |
| E-17 | **Open** | `voice-beta-manager.js:2621-2637`, `approval-requests.js:68-70` (SA-05) |
| E-18 | Fixed | `skills-handlers.js:153` native dialog |
| E-19, E-20 | Fixed | `static-server.js:41`, `main.js:608` use `isInside` |
| E-21 | Fixed with residual | only `about:blank` remains (`url-guard.js:12`, SA-16) |
| E-25 | Fixed (bind, stop); key part open | phone TLS key is a plain file (`phone-server.js:77`, S-5) |
| E-29, E-30 | Info, unchanged | no update feed (`main.js:1204-1206`); billing not re-checked |
| E-31 | Open (Info) | `system-handlers.js:629-641`, no lock check |

Engine review (`SECURITY_REVIEW_ENGINE.md`):

| ID | Status | Evidence |
|---|---|---|
| E-01, E-02, E-04, E-05, E-08, E-09, E-10, E-11, E-14, E-16, E-17, E-18, E-20 | Fixed | fix notes in that file; probes above (secret file read denied, scheduled-task creation denied) |
| E-03 | Fixed with residual (provider key or ticket still in the CLI process) | unchanged |
| E-06 | Fixed (9 Dec 2026): the taint gate runs in every tainted turn | SA-02 |
| E-07 | Minimum fixed (9 Dec 2026): typed text gets the deny list; focus check and clipboard paste **Open** | SA-03 |
| E-12 | Fixed | `tasks/guard.py:75-114`: DNS resolved, `safe_fetch.is_public` |
| E-13 | Partly fixed (unchanged) | default-deny when approval is on not built |
| E-15 | Partly fixed | `~\.claude` writes denied (probe); `CronCreate` gated in every tainted turn since SA-02 (9 Dec 2026; this cell said "with approval on" until 19 Dec 2026) |
| E-19 | Partly fixed | offline keyword spotter when installed; online fallback unchanged |
| E-21 | Fixed (soul and world) | `world.py:94-106` |
| E-22 | Open (Info) | `server.py:326-331`, no Host check (SA-15) |
| E-23 | Info | Electron handlers reviewed in the inventory above |
| E-24 | Not verified | not re-checked in this pass |

Summary ids and threat-model risks:

| ID | Status | Evidence |
|---|---|---|
| S-1 / risk 1 | Fixed 9 Dec 2026 (owner decision) | SA-02 |
| S-2 / risk 2 | Minimum fixed 9 Dec 2026; residuals **Open** | SA-03 |
| Risk 3 (persistent injection) | Partly fixed | scheduled-task commands and `~\.claude` writes denied (probe); memory writes exempt from the taint gate (`agent.py:2243-2252`); app settings under `%APPDATA%\jarvis` writable (SA-08) |
| Risk 4 (exfiltration) | Shell uploads ask, data folder denied (9 Dec 2026); residuals **Open** | SA-04 |
| Risk 5 (script in the app page) | **Open**, wider than on 3 Dec | SA-01, SA-05, SA-06, SA-10, SA-11 |
| S-3 | Not verified | no `unzipper` override in `package.json`; `pnpm audit` not run |
| S-4 | Open | no engine file manifest found |
| S-5 | Open | `visual-memory/faces.js:14` (plain files by decision), `phone-server.js:77` |
| S-6 / risk 6 | Partly fixed | `phone:revoke` works (`main.js:1061`, `channel-checks.js:156`); no PC-side pairing. Remote voice exists only in the classic bundle (8 `remote-` strings in `dist-src/index-jctDx1f9.deob.js`); the new UI has none |
| R-1, R-2 | Fixed (8 Dec) | unchanged |

### Findings

Format: ID · file · lines · severity · root cause · user impact · proposed fix · acceptance criteria · verification.

**SA-01 · `electron/preload.js` · 72-78, 144, 147-148, 151, 350-352 (handlers `system-handlers.js:159, 234, 322, 691, 755`; `whatsapp-handlers.js:122, 169`; `desktop-manager.js:415-559, 716`) · High**
- Root cause: 13 of the most dangerous channels (shell, file write / delete, kill process, keyboard, mouse, open app, server-side fetch) stay in the page's allowlist although neither UI nor the engine calls them (grep evidence above).
- User impact: one script running in the app page (inline script is still allowed by the CSP) gets PowerShell, file deletion and keyboard / mouse control with no dialog.
- Proposed fix (LEAD, `electron/preload.js` only): delete these 13 lines from `INVOKE_CHANNELS`: `'desktop-mouse-click'`, `'desktop-mouse-drag'`, `'desktop-mouse-move'`, `'desktop-mouse-toggle'`, `'desktop-open-application'`, `'desktop-scroll'`, `'http-fetch'`, `'keyboard-press'`, `'keyboard-type'`, `'kill-process'`, `'system-cancel-command'`, `'system-exec-command'`, `'system-fs-op'`. No handler change is needed: `tools/check-ipc.js` fails only on "owed" channels, so it stays green and lists these as "unreachable". Remove the handlers and their tests later. Regression test to add with the change, `tests/node/preload-high-risk.test.js`:
  ```js
  'use strict';
  const test = require('node:test');
  const assert = require('node:assert');
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'preload.js'), 'utf8');
  const allowed = new Set([...src.matchAll(/^\s+'([a-zA-Z0-9:_-]+)',$/gm)].map((m) => m[1]));
  const NEVER = ['system-exec-command', 'system-cancel-command', 'system-fs-op', 'kill-process', 'http-fetch', 'keyboard-press', 'keyboard-type', 'desktop-mouse-move', 'desktop-mouse-click', 'desktop-mouse-drag', 'desktop-mouse-toggle', 'desktop-scroll', 'desktop-open-application'];
  test('high-risk channels with no caller are not exposed to the page', () => {
    assert.deepStrictEqual(NEVER.filter((ch) => allowed.has(ch)), []);
  });
  ```
  Checked with `node --test` (copy outside the repo): against `acd6f94`'s `preload.js` it fails and lists all 13 channels; against a copy of `preload.js` with exactly these 13 lines removed it passes, and that copy passes `node --check`.
- Acceptance: the test passes; `node tools/check-ipc.js` exits 0; both UIs start and their tools work.
- Verification: **Open** (LEAD file).

**SA-02 (= S-1, risk 1) · `jarvis-voice/jarvis_voice/agent.py` · 2331-2343 · High**
- Root cause: the taint gate sits inside `if self._config.approve_irreversible:`; that setting is off by default (`config.py:497, 545`).
- User impact: a web page, search result, document or e-mail the brain reads can steer it into any PowerShell command that is not on the deny list, without a question.
- Proposed fix: run `taint.gated_action` whenever `self._taint` is non-empty, whatever `approve_irreversible` says; untainted turns still run at once. **Owner decision 9 Dec 2026: do it.**
- Acceptance: engine test: tainted turn + `PowerShell`, approval off → `APPROVALS.ask` called; untainted turn → not called.
- Fix (9 Dec 2026): `agent.py` `_review` (allow branch, from the line `# "Ask before irreversible actions" (optional` ≈2351-2374): the taint gate runs whenever the turn is tainted; the setting now only adds the irreversible-kind questions. `_options` (≈1315-1322): the PreToolUse hook always gets the approval timeout + 30 s (it was the SDK's 60 s with the setting off, shorter than the 90 s banner). `taint.py` docstring updated. No answer in time, or no app to show the banner (`approval.py` `sent is False`), = refused.
- Tests: `tests/test_sa_fixes.py` `BrainGates.test_sa02_each_outside_source_gates_the_shell` (web page, mail, notifications, Chrome tab, controlled browser), `test_sa02_connector_result_gates_file_writes`, `test_sa02_web_page_then_delete_asks_and_approval_runs_it`, `test_sa02_hook_waits_for_the_banner_with_setting_off`; plain-turn guards `test_sa02_plain_turn_gets_no_new_questions`, `test_sa02_jarvis_data_folder_writes_stay_unasked`; `tests/test_taint.py` `test_setting_off_tainted_turn_still_asks`, `test_setting_off_clean_turn_has_no_new_prompts`, `test_screen_typing_asked_with_setting_off_after_web_taint` (these replace `test_setting_off_means_no_new_prompts` and `test_screen_typing_not_asked_with_setting_off`, which asserted the old behaviour); `tests/test_approval.py` `test_off_runs_without_asking` now expects the long hook timeout.
  Evidence (9 Dec 2026, working tree on top of `acd6f94`, not committed): `voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice` → `Ran 1277 tests … OK (skipped=13)`; `node --test "tests/node/*.test.js"` → `tests 1146, pass 1144, fail 0, skipped 2`. The same new tests run against an untouched copy of `acd6f94`'s `jarvis_voice/` (`git archive acd6f94 jarvis-voice`, new test files copied in) → `Ran 81 tests … FAILED (failures=28, errors=28)` for `tests.test_sa_fixes tests.test_taint tests.test_approval`, including every test named here except the plain-turn guards, which pass on both.
- Screen taint (owner decision 9 Dec 2026, second part): every `mcp__computer__*` tool taints the turn with "the screen" (it hands back a screenshot). When the screen is the only source, screen `type` / `key` do not ask, so screen control stays usable; shell commands, file changes, background task start / note and scheduled prompts still ask (lead: a background task has its own shell and a schedule persists, so they stay gated). `taint.gated_action(..., sources)` (new `sources` argument) applies this; `agent.py` passes `self._taint`. Typed text still gets the SA-03 deny list. Any other source in the same turn (web, mail, notifications, Chrome, browser, connector) still gates `type` / `key`. Tests: `tests/test_sa_fixes.py` `BrainGates.test_sa02_screen_taint_then_type_or_key_gives_no_banner`, `test_sa02_screen_taint_then_shell_or_file_write_asks`, `test_sa02_other_sources_still_gate_typing_after_the_screen`; `tests/test_taint.py` `Gate.test_screen_only_taint_gates_shell_and_files_only`, `BrainFlow.test_screenshot_then_typing_does_not_ask` (replaces `test_screenshot_then_typing_asks`), `test_screen_typing_asked_with_setting_off_after_web_taint`. After this change: engine `Ran 1280 tests … OK (skipped=13)`; node `tests 1146, pass 1144, fail 0, skipped 2`.
- Verification: **Verified fixed** (engine tests above).

**SA-03 (= S-2, E-07) · `jarvis-voice/jarvis_voice/safety.py` · 1405-1421 · High**
- Root cause: `review_tool` returns `ALLOW` for every `mcp__computer__*` tool.
- User impact: with approval off, `win+r` plus typed text runs commands the PowerShell review denies.
- Proposed fix: review typed text when a shell or the Run box has focus (E-07), or make SA-02's default-on taint gate cover `type` / `key` (already listed, `taint.py:178-183`).
- Acceptance: `review_tool('mcp__computer__type', {"text": "powershell -ec …"})` with a shell focused → `deny`.
- Fix (9 Dec 2026, minimum the owner asked for, plus more): `safety.py` `review_typed` + `review_tool` (≈1543-1575): the text of `mcp__computer__type` and `mcp__computer__key` goes through `review_powershell` (the whole deny list, secrets, protected writes and the new Jarvis-data rule); only a deny counts. The focused window is not known to the engine, so the check runs on every typed text. `agent.py` `_typed_args` / `_note_typed` (≈2249-2261, used at ≈2321 and ≈2373): a `type` call is checked together with the text typed before it on the same line (until Enter / Return or a line break; 2000 characters kept; cleared at turn end), so `format` + ` c:` is denied. Typed upload commands ask like shell ones (SA-04).
- Tests: `tests/test_sa_fixes.py` `TypedText.test_deny_list_applies_to_typed_text`, `test_ordinary_typing_and_keys_pass`; `BrainGates.test_sa03_typed_command_is_denied`, `test_sa03_command_split_over_calls_is_denied`, `test_sa03_enter_starts_a_new_line`, `test_sa03_typed_upload_asks`, `test_sa03_typed_line_clears_at_turn_end`; `SendsOffPc.test_typed_upload_command_counts`. Probe: `review_tool('mcp__computer__type', {'text': 'powershell -ec AAAA'})` → `deny` (was `allow`).
  Evidence (9 Dec 2026, working tree on top of `acd6f94`, not committed): `voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice` → `Ran 1277 tests … OK (skipped=13)`; `node --test "tests/node/*.test.js"` → `tests 1146, pass 1144, fail 0, skipped 2`. The same new tests run against an untouched copy of `acd6f94`'s `jarvis_voice/` (`git archive acd6f94 jarvis-voice`, new test files copied in) → `Ran 81 tests … FAILED (failures=28, errors=28)` for `tests.test_sa_fixes tests.test_taint tests.test_approval`, including every test named here except the plain-turn guards, which pass on both.
- Still open (residual, Medium): (1) `ctrl+v` pastes the clipboard into a shell unseen (the clipboard text is not checked); (2) text typed into a non-shell window that only looks like a command is also denied (false positive, accepted: deny-list commands are rare in prose); (3) a command spread over typing, clicks and pasted text, or typed after Enter in pieces that are harmless alone, is not joined; (4) the focus check (shell / Run box / PowerShell window) is not built: it needs the foreground window from `hands.py` / `uia`, which the review does not get.
- Verification: **Verified fixed** for the minimum (deny list on typed text, also split over calls); residuals above **Open**.

**SA-04 (risk 4) · `jarvis-voice/jarvis_voice/safety.py` · shell review (`review_powershell`) · High**
- Root cause: no outbound rule; the app's private data under `%APPDATA%\jarvis` is not a secret path.
- User impact: an injected brain can read chats, memory and transcripts and upload them or any document (`Invoke-RestMethod -Method Post -InFile …` → `allow`).
- Proposed fix: in tainted turns refuse uploads (`-InFile`, `-Body (Get-Content …)`, `curl -F/-T/--data-binary @`); deny brain reads of `<userData>` except its own folders. Untainted turns: owner decision.
- Acceptance: the probes above return `deny` in a tainted turn; existing safety tests stay green.
- Owner decision 9 Dec 2026: any shell command that sends files or data off the PC asks on the banner, in every turn; shell access to Jarvis's own data folder is denied outright; no answer = no; no banner = not done.
- Fix (9 Dec 2026): `safety.py` `sends_off_pc` / `send_summary` (≈1180-1245): PowerShell web cmdlets (and the `curl` / `wget` aliases) with `-InFile`, `-Body`, `-Form` or `-Method Post/Put/Patch`; `curl` `-T` / `-F` / `-d` / `-X POST` (case-sensitive, on the original text) and `--upload-file` / `--form` / `--data*` / `--json`; `wget --post-*` / `--body-*`; `scp`, `pscp`, `sftp`, `ftp`, `tftp`, `nc`; `rsync host:`; `Start-BitsTransfer -TransferType Upload`, `bitsadmin /upload`; `Send-MailMessage`, `SmtpClient`, `-ToSession`; .NET `Upload*` / `PostAsync`; `requests.post` / `httpx.post`; `git push`; copy / move to a `\\server\share` path. `agent.py` `_review` (≈2355-2358): such a call asks in every turn with the banner text "Send files or data off this PC (এই পিসি থেকে ফাইল বা ডেটা বাইরে পাঠানো): <command>"; refused on no / timeout / unreachable app. Data folder: `safety.py` `jarvis_data_roots` / `_reaches` / `_touches_jarvis_data` (≈1111-1178), called from `review_powershell` (≈1103): any path into `%APPDATA%\Jarvis`, the old `%APPDATA%\axe`, or the parent of `JARVIS_VOICE_AGENT_HOME` (dev profiles), wildcards that name it (`$env:APPDATA\jar*`), and Jarvis-only file names (`chats.json`, `connectors-secrets.json`, `chrome-control-secret.json`, `mail-calendar.json`, `home-assistant.json`, `voice-beta.log`, `axe-main.log`) → `deny`. Exception: the brain's own memory folder (`memory_dir`), whose notes it manages (`review_memory_delete`).
- Tests: `tests/test_sa_fixes.py` `SendsOffPc.test_uploads_are_recognised` (15 commands), `test_ordinary_commands_are_not`, `test_banner_is_english_and_bangla`; `JarvisDataFolder.test_reads_copies_and_deletes_are_denied` (9 commands), `test_reason_names_the_folder`, `test_dev_profile_from_engine_home_is_covered`, `test_own_memory_folder_and_other_folders_stay_open`; `BrainGates.test_sa04_upload_asks_in_a_plain_turn_and_timeout_refuses`, `test_sa04_upload_runs_when_approved`, `test_sa04_upload_declined_or_no_banner_is_not_done`, `test_sa04_upload_after_taint_says_both`, `test_sa04_data_folder_is_denied_without_asking`. Probes: `Invoke-RestMethod -Method Post … -InFile …` → asks (was `allow` with no question); `Get-Content $env:APPDATA\jarvis\chats.json` → `deny` (was `allow`).
  Evidence (9 Dec 2026, working tree on top of `acd6f94`, not committed): `voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice` → `Ran 1277 tests … OK (skipped=13)`; `node --test "tests/node/*.test.js"` → `tests 1146, pass 1144, fail 0, skipped 2`. The same new tests run against an untouched copy of `acd6f94`'s `jarvis_voice/` (`git archive acd6f94 jarvis-voice`, new test files copied in) → `Ran 81 tests … FAILED (failures=28, errors=28)` for `tests.test_sa_fixes tests.test_taint tests.test_approval`, including every test named here except the plain-turn guards, which pass on both.
- Still open (residual): (1) data sent inside a URL / query string, DNS, or by a script file the brain wrote first (`python up.py`) is not seen; (2) `Get-ChildItem $env:APPDATA -Recurse` or a path built at run time still reaches the data folder; (3) the file tools (`Read` / `Write`) into `%APPDATA%\Jarvis` are unchanged (the decision covered the shell; writes there are SA-08); (4) `git push` now asks every time, which a developer may find noisy.
- Verification: **Verified fixed** (engine tests above); residuals **Open**.

**SA-05 (= E-17, risk 5) · `electron/services/voice-beta-manager.js` · 2598-2637; `electron/services/engine-auth.js` · 62-80 · Medium**
- Root cause: the Approve answer for engine questions and for main's own `askUser` comes from the page (`voice-beta:approve-answer`); main also adds the engine token to the page's engine requests, so the page can call `/beta/config` and `/beta/approve`.
- User impact: once a script runs in the app page, it can approve every banner (mail send, Home Assistant, Chrome, web submits, shell approvals) and switch approval off.
- Proposed fix: main shows a native `dialog.showMessageBox` for its own `askUser` and for engine approvals and posts the answer itself; keep `/beta/approve` and `/beta/config` out of the routes the page may reach.
- Acceptance: test: `answerApproval({ id, approved: true })` for a local ask does not resolve `true` without the dialog.
- Verification: **Open**.

**SA-06 · `electron/services/key-reveal.js` · 44-55; `electron/main/ipc/key-reveal-handlers.js` · 39-40 · Medium**
- Root cause: `keys:show-saved` trusts `confirmed: true` from the page and returns the real key.
- User impact: undoes E-10's "the page never holds a provider key": a page script can read every saved key (each read is logged as `key_viewed`).
- Proposed fix: confirm in main with a native dialog naming the slot before `show` / `copy`.
- Acceptance: unit test with a fake dialog: cancel → `not_confirmed`, no key returned.
- Verification: **Open**.

**SA-07 · `electron/services/mcp/connectors.js` · 268-276 (launch), 228-235 (checks) · Medium**
- Root cause: the shell / inline-code / command-policy checks and the user's confirm run only in `add`; `transportFor` launches whatever `connectors.json` holds.
- User impact: an entry written straight into `%APPDATA%\jarvis\connectors.json` (by the brain, see SA-08, or another program) runs any program, `cmd.exe` included, when the connector is tested or called, never shown to the user.
- Proposed fix: run `commandProblem(c.command, c.args)` (and the remote URL rules) in `connection()` before launch; better, keep an HMAC of the confirmed command line keyed from the key store and refuse entries without it.
- Acceptance: test: write a `cmd` connector into the file, `test(id)` → refused, nothing spawned.
- Verification: **Open** (code read).

**SA-08 · `jarvis-voice/jarvis_voice/safety.py` · `review_file` 1169-1199 · Medium**
- Root cause: protected writes cover `~\.claude`, the engine and the app folders, not the app's settings files in `%APPDATA%\jarvis`.
- User impact: the brain can rewrite `connectors.json`, `routines.json`, `web-safety.json` (`askBeforeImportant`), `chrome-control.json` (probes `allow`), so it can extend or switch off the app's own safeguards. With approval on, such writes are gated in tainted turns only.
- Proposed fix: deny Write / Edit and shell writes to `<userData>\*.json` and the security log, except the folders the brain must write (memory, Jarvis Data).
- Acceptance: the probes return `deny`; memory and Jarvis Data writes still `allow`.
- Verification: **Open** (probe).

**SA-09 · `electron/main.js` · 1110 · Medium**
- Root cause: sign-out stops the phone server and the task feed only.
- User impact: a running computer task, voice work and a copied key outlive sign-out, against the "login required" rule of 9 Dec (Chrome tabs are let go by the 1 s lock poll).
- Proposed fix (LEAD): in the `cloud-account:sign-out` handler, after `try { services.phoneTasks?.clear(); } catch { /* ignore */ }` add `try { if (services.computer?.current) services.computer.stop(); } catch { /* */ } try { void services.voiceBeta?.interruptWork?.(); } catch { /* */ } try { void services.keyReveal?.clearNow(); } catch { /* */ } try { services.chromeControl?.onLocked(); } catch { /* */ }`.
- Acceptance: smoke: start a computer task, sign out → it stops; a copied key is cleared.
- Verification: **Open** (LEAD file).

**SA-10 · `electron/services/meeting-notes.js` · 357-370 · Medium**
- Root cause: `displayMedia` grants `video: sources[0]` (a whole screen) plus loopback audio; it is armed by the `meeting:start` IPC, not by a user gesture; the page is trusted to drop the video.
- User impact: a page script can call `meeting:start`, then `getDisplayMedia`, and receive live screen video.
- Proposed fix: also require `request.userGesture === true`; write a `meeting` risk entry for each grant.
- Acceptance: unit test: a request with `userGesture: false` → `callback({})`.
- Verification: **Open**. Whether `userGesture` survives the awaited IPC must be checked in the running app first.

**SA-11 · `electron/main/ipc/computer-handlers.js` · 13-25 · Medium**
- Root cause: `computer:configure` accepts any `http(s)` gateway and key from the page; this build has no cloud gateway.
- User impact: a page script can send every computer-task screenshot to its own server, even over plain HTTP.
- Proposed fix: accept only `{ mode: 'byok' }` in this build, or https plus a fixed host list.
- Acceptance: `cleanConfigureArgs({ baseUrl: 'http://x' })` throws.
- Verification: **Open**.

**SA-12 · `jarvis-voice/jarvis_voice/screen.py`, `hands.py` · Medium**
- Root cause: nothing stops a screen-control agent (voice brain or the Agent-S3 sidecar) from clicking Approve on Jarvis's own banner; the window stays on screen during screen work (`voice-beta-manager.js:1401-1402`). Deny has the focus (`ApprovalBanner.tsx:75`), so Enter alone does not approve.
- User impact: one agent steered by on-screen text could approve another agent's question.
- Proposed fix: refuse screen clicks and key presses while an approval or `askUser` is open (main tells the engine and pauses the sidecar).
- Acceptance: engine test: pending approval → `mcp__computer__click` refused.
- Verification: **Not verified**: not reproduced; one agent's tool calls run one at a time, so the realistic case is two agents at once.

**SA-13 · `electron/main.js` · 1296; `electron/services/web-agent.js` · 531-574 · Low**
- Root cause: the web agent's `askUser` checks Face Lock only (not the sign-out hold), and `_gate` does not check the lock again after the answer.
- Proposed fix (LEAD): `main.js:1296` use `heldOrLocked()` instead of `isLocked()`; in `web-agent.js` take an `isLocked` option and re-check it after `_askUser`.
- Acceptance: unit test: lock during the question → the step is not done.
- Verification: **Open**.

**SA-14 · `electron/main/ipc/system-handlers.js`; `electron/services/home-assistant.js` · 661 · Low**
- Root cause: no security-log entry for allowed shell commands, clipboard reads, screenshots or Home Assistant "allow"-mode actions; the brain may delete `security.log` (probe `allow`; the hash chain only shows a cut while the app runs).
- Proposed fix: `recordRisk` for these (kinds and counts only); protect the log (SA-08).
- Verification: **Open**.

**SA-15 · `electron/main.js` · 582-600; `jarvis-voice/server.py` · 326-331 · Low**
- Root cause: neither the static page server nor the engine checks `Host`.
- User impact: DNS rebinding can read the public app files only; engine routes need the token.
- Proposed fix: refuse `Host` other than `127.0.0.1:<port>` / `localhost:<port>` in both.
- Verification: **Open**.

**SA-16 · `electron/services/url-guard.js` · 12 · Info**
- `about:blank` top frames pass the IPC gate; only reachable by a script already in the page. Proposed fix: drop it unless a window needs it. **Open**.

### Fixes

None in product code. Each Critical / High item is an owner decision (SA-02, SA-04), in a LEAD-kept file (SA-01, exact text and regression test above), or not small (SA-03). The SA-01 test was not added now because it would fail until the preload change lands.

### Counts (this section)

Critical 0 · High 4 (SA-01 … SA-04) · Medium 8 (SA-05 … SA-12) · Low 3 (SA-13 … SA-15) · Info 1 (SA-16).

## Safety-rule review, 13 Dec 2026, commit 8839ef3

A review of the engine's command and file rules (`jarvis-voice/jarvis_voice/safety.py`, `tasks/guard.py`) and the sidecar's screen grab. Rules were tested only by passing command strings to the review functions; nothing was run on a machine.

### Fixed

**SA-17 · `safety.py` (`_expand`, `_rooted`, `_moved_to`, `_wild_core`, `_delete_forms`) · High · Fixed**
- Root cause: the core-folder delete rule matched literal `C:\Windows`-style paths only.
- Got through before: `Remove-Item $env:SystemDrive\Windows -Recurse`, `cmd /c rd /s /q %SystemDrive%\Windows`, `Remove-Item \Windows -Recurse`, `cd C:\; Remove-Item Windows -Recurse`, `Push-Location C:\Windows; Remove-Item * -Recurse -Force`, `Remove-Item C:\Win* -Recurse`, `& 'Remove-Item' …`, `. Remove-Item …`, a backtick-escaped space in the path, `cmd /c r^d …`.
- Verification: `tests/test_safety_gaps.py` (44 tests; 165 failures against the previous `safety.py`/`guard.py`, reported by the fix run). Each string above probed before and after: allow → deny. The same file holds 72 PowerShell, 12 Bash and 7 file-tool everyday calls that must stay allowed.

**SA-18 · `safety.py` (`_REDIRECT_EXPR`, `_deletes_claude_config`, `_NEVER`) · Medium · Fixed**
- A redirect to a bracketed path (`'x' > ('C:\Windows\x.txt')`), deleting `~\.claude\settings.json`, `net stop WinDefend`, `Get-Service WinDefend | Stop-Service` and `net user administrator <password>` were allowed. All now refused. Verified the same way.

**SA-19 · `safety.py` (`_jarvis_data_file`, `_PROFILE_READABLE`) · High · Fixed**
- Root cause: the shell rule kept commands out of the app's data folder, the file tools did not: Read / Write / Edit / Grep / Glob could open `connectors-secrets.json`, `chats.json`, `settings.json` there.
- Fix: the file tools get the same rule. Read-only exceptions, by design: the SDK's overflow files (`voice-beta-agent\projects\<project>\<session>\tool-results`), the user's skills (`skills-plugin\skills`) and chat-box attachments (`voice-beta-attachments\<id>\<file>`). The memory folder passed to the review stays open. Wildcards and `..` do not pass the exceptions.
- Behaviour change: a Write to `skills-plugin\.claude-plugin\plugin.json` is now refused (`test_claude_config_and_world.py` updated).

**SA-20 · `tasks/guard.py` (`SECRET_NAMES`, `secret_file`, `_secret_glob`) · Medium · Fixed**
- `.git-credentials` and `id_dsa` added; an alternate data stream suffix (`file:stream`) no longer hides a secret name; globs that can only match a secret file are refused.

**SA-21 · `jarvis-computer/desktop_layout.py` (`grab_desktop`) · Medium · Fixed in 4883f72**
- The fallback screen grab returned the picture without blacking out private windows. It now blanks them like the main path; regression test in `jarvis-computer/tests/test_desktop_privacy.py` (fails on the old code).

### Open

Found by the same review. Unless marked "probed", these were reported by the review run and not each reproduced again.

**SA-22 · secret reads the rules miss · Medium · Mostly fixed 14–15 Dec 2026 (rule limits remain)**
- Was: a secret read through an interpreter (`python -c "print(open('.env').read())"`) or an environment key read without `$` (`(Get-Item env:OPENAI_API_KEY).Value`) was allowed.
- Fix: `safety.py` counts `open(`, `read_text`, `readFileSync`, `createReadStream`, `file_get_contents`, `dotenv_values` and the like as readers, so the secret-file names are refused inside a one-liner too; and refuses a key-like environment name read as `env:NAME`, `os.environ[...]`, `os.getenv(...)`, `process.env.NAME`, `process.env[...]`, `ENV[...]`.
- Verification: `tests/test_safety_gaps.py` `GroupKSecretsThroughAnInterpreter`: 18 reads refused in both shells, 14 everyday one-liners still allowed.
- Still open after 14 Dec: relative browser-store paths, leading wildcards, a workspace-wide Grep with no glob, key files with non-default names, and anything read by a script file.
- Fix, 15 Dec 2026 (`safety.py`):
  - The brain's working folder (its `cwd`, the home folder) is passed to the rules (`review_tool(..., cwd=)`, `agent.py`). A file tool's relative path is read there. In a command, a name after `cd` / `Set-Location` / `Push-Location` is read in the folder moved to: `cd …\Chrome\User Data\Default; Copy-Item 'Login Data' x` and `cd ~/.ssh && cat github_deploy` are refused, and so is `*` read or copied in a key folder or browser profile.
  - Key files with other names: any file in `.ssh` except `known_hosts`, `config`, `authorized_keys` and `*.pub`; `*.key`, `*.jks`, `*.keystore`, `*.p8` (the engine's task guard already counted `.key`).
  - Leading wildcards: `*ookies`, `*_rsa`, `?ogin Data`, `*.env` count when the letters written are more than half of the secret name. `*`, `*.txt`, `*.json`, `*log*` and `*data*` do not.
  - Grep: a search of a key folder (`.ssh`, `.aws`, `.gnupg`, `.azure`, a browser profile) is refused. A search that prints lines (`output_mode: content`) for key-like words (key, token, password, `sk-`, `AIza`, `-----BEGIN` …) with no file filter, a match-all filter or one naming secret files is sent back (`redo`) to name the file types. The default file-names-only search is not changed.
- Verification: `tests/test_safety_sa22_sa27.py` (24 tests, about 140 cases). The same file fails on the old `safety.py` / `agent.py` (25 failures and 181 errors; most errors are the new `cwd` argument). Everyday lists: the `test_safety_gaps.py` everyday commands still pass with the working folder set, plus about 50 more ordinary commands, file-tool calls and searches.
- Still open: anything read by a script file or a path built at run time (`$p = Get-ChildItem … | Select -First 1; gc $p`). A rule on the command text cannot see those; the control for them is the question after outside content (SA-02, SA-25).

**SA-23 · download-then-run shapes · Medium · Fixed 14 Dec 2026 (for the shapes probed)**
- Probe of 24 shapes, 14 Dec: 20 were already refused. Two were allowed: a download with no output name followed by a run (`wget https://…/a.sh; chmod +x a.sh; ./a.sh`, `Start-BitsTransfer https://…/a.msi a.msi; msiexec /i a.msi`).
- Fix: `_DOWNLOAD_EXEC_URL` in `safety.py`: a fetch of an address whose path ends in a program or script name, with something run after it in the same command.
- Verification: `GroupLDownloadThenRun`: 15 shapes refused, 10 downloads with no run still allowed.
- Not changed, by choice: `pip install <url>` and `npx <url>` (installing a package always runs its code; that is what the command is for).

**SA-24 · "sends data off this PC" not asked · Medium · Fixed 14 Dec 2026**
- A probe of 32 sending commands found 20 that `sends_off_pc` did not recognise: PowerShell parameter abbreviations (`-Me POST -Bo`, `-InF`, `-For`), anything fed into `ssh`, `aws s3 cp|mv|sync` to a bucket, `gsutil` / `gcloud storage` to a bucket, `rclone` to a remote, `az storage … upload`, `gh gist create` / `gh release upload`, `urlopen(…, data=…)`, `net use` and `New-PSDrive` on a network share.
- Fix: `_UPLOAD` in `safety.py` recognises each, by direction where the tool has one (a download from a bucket or a remote is not asked).
- Verification: `tests/test_safety_gaps.py` `GroupJSendsOffThisPc`: 32 sends recognised, 20 everyday reads and downloads still unasked; engine suite OK.
- Still open: a send written inside a script file or built from variables cannot be seen by a rule on the command text.

**SA-25 · shell commands never taint a turn · Medium · Fixed 14 Dec 2026**
- Was: a command that prints outside text (`curl`, `Get-Content` of a download) did not mark the turn as having read outside content, so the next command was not asked.
- Fix: `taint.shell_source`: a web fetch in PowerShell or Bash (`curl`, `wget`, `iwr`, `irm`, `DownloadString`, `urlopen`, `requests.get`, `fetch`, `gh api`, `gh issue|pr view` and the like) marks the turn "a web page"; a reader (`Get-Content`, `cat`, `Select-String`, `python`, `Expand-Archive` and the like) on a file under Downloads, a browser or mail cache, or a chat app's folder marks it "a downloaded file". A fetch from this PC itself (localhost) does not.
- Verification: `tests/test_taint_shell.py`: 18 fetches and 14 reads mark the turn; 24 everyday commands (git, npm, listing or moving files in Downloads, opening a link) do not.
- Limit: judged from the command's words; a fetch inside a script file is not seen.

**SA-26 · POSIX roots through Bash on Windows · Low · Not reproduced 14 Dec 2026**
- Probe on Windows: 11 commands with `/c/…`, `/mnt/c/…` and `/cygdrive/c/…` spellings of the Windows core folders and of secret files were all refused. No change was needed; `GroupMWindowsFoldersThroughBash` keeps them as tests.

**SA-27 · smaller items · Low · Fixed 15 Dec 2026**
- Was: a relative delete with no `cd` before it is judged against no folder; Bash / cmd line continuation splits a command across lines; the optional "irreversible" approval misses some forms; dead code at `jarvis-computer/action_safety.py:239`.
- Fix:
  - Relative deletes are read in the brain's working folder (the home folder): `rm -rf *`, `Remove-Item . -Recurse`, `Remove-Item Documents -Recurse`, `rd /s /q Downloads` there are refused as a core-folder delete. `Remove-Item notes.txt`, `rm -rf node_modules` and deletes after `cd C:\proj` still run.
  - A command with lines continued by `\` (Bash) or `^` (cmd) is also checked with the lines joined; a refusal of either form counts, so nothing that was refused before is allowed now.
  - "Ask before irreversible actions" now also names `rm --recursive`, `rm -vrf` / `-dRf`, `shutil.rmtree`, `fs.rmSync(…, {recursive: true})`, `rimraf`, `find … -delete` / `-exec rm`, `Clear-Content`, `truncate -s 0`, `: > file`, `reg delete`, `Remove-Item` / `Remove-ItemProperty` on the registry, and `wsl --unregister`.
  - The dead `_RELEASE` branch in `GuardedGui.__getattr__` is removed. keyUp / mouseUp go through their `_SPECIAL` handlers, which never check the stop flag. `jarvis-computer/tests/test_action_safety_more.py` `Releases` covers this.
- Verification: `tests/test_safety_sa22_sa27.py` (`WorkingFolderDeletes`, `ContinuedLines`, `IrreversibleForms`, `AgentPassesItsWorkingFolder`).
- Cost, first pass (measured 15 Dec on the dev PC, one run each): a typical review about 0.8 ms. An `rm` with 3 000 arguments first took about 2.5 s with the working folder set. Repeated names were then checked once (3 000 times the same name: about 0.16 s), but 3 000 different names still took about 1.9 s, against about 0.26 s without the working folder: every name worked out the core folders again (about 0.5 ms a name).
- Cost, fixed 15 Dec: the core folders are worked out once per review and each name is judged once (`safety._CoreFolders`, nothing kept between reviews), and the statement splitter looks for `;` `&&` `||` `|` only where one can start. Nothing refused before is allowed: all safety tests pass unchanged, and the old and new code gave the same verdict on all 20 192 checks (every command string in the safety tests, PowerShell and Bash, four working folders). Measured on the dev PC, `review_tool`, median of 5 runs (200 for the typical one), before → after: 3 000 different names with the working folder 1.76 s → 0.29 s, without it 0.42 s → 0.25 s; 3 000 times the same name 0.35 s → 0.22 s; Bash `rm -rf` with 3 000 different names 1.75 s → 0.30 s; a typical review (`Remove-Item notes.txt`) 0.79 ms → 0.43 ms. The working folder now adds about 0.01 ms a name; what is left is the ordinary review of a very long command. `tests/test_safety_sa27_cost.py` checks that a core folder anywhere in a 400-name list is still refused and that the core folders are worked out a few times per review (before: 3 200 times for 400 names).

### Counts (this section)

Fixed 9 (SA-17 … SA-21, SA-23, SA-24, SA-25, SA-27) · Mostly fixed 1 (SA-22: script files and run-time paths stay with the outside-content question) · Not reproduced 1 (SA-26).

## Taint gate state, checked 19 Dec 2026 (commit edb84bb)

Why: the desktop-agent audit (`DESKTOP_AGENT_PLAN.md` 2.4) found the "Controls in place" and "Open, in order" tables above still saying the taint gate runs only with approval on. That was true on 8 Dec and stopped being true with SA-02 on 9 Dec. The tables are corrected above; this is what the code does today, read from `edb84bb` (no code changed).

- **On by default, whatever the setting.** `agent.py` `_review` (allow branch, ≈1166-1180): when `self._taint` is non-empty, `taint.gated_action(...)` runs; "Ask before irreversible actions" (`approve_irreversible`, default `False` in `config.py`) only adds the irreversible-kind questions. A turn that read nothing untrusted gets no extra question. The PreToolUse hook always waits the approval timeout + 30 s (`agent.py` ≈502-509) and fails closed (`on_failure="block"`). No answer, a "no", or no app to show the banner = refused with `taint.REFUSED`. The deny list (`safety.py`) runs first and an approval never relaxes it. The per-turn state is cleared at turn end (`agent.py` ≈1386).
- **What taints a turn** (`taint.source`): `WebFetch`, `WebSearch`; a shell command that fetches from the web (not localhost) or reads a file under Downloads, a browser or mail cache or a chat app's folder (SA-25); `Read` / `Grep` / `NotebookRead` of a file in those folders; the app tools `web_search`, `clipboard_read`, `take_screenshot`, `look_at_camera`, `agent_task_status`, `search_mail`, `read_mail`, `read_calendar`, `search_my_documents`, `what_did_i_miss`, `meeting_prep`, `snooze_mail`, `mail_reminders` and any app tool that reads messages; `mcp__research__deep_research` / `past_research`, `mcp__tasks__task_status`; every tool of the `computer` (screen), `browser` and `chrome` servers; every user-added connector (`ext_*`, `extl_*`); messaging servers and tools.
- **What is gated in a tainted turn** (`taint.gated_action`): every `PowerShell` / `Bash` command; `mcp__tasks__start_task` and `mcp__tasks__steer_task`; `CronCreate`; `Write` / `Edit` / `MultiEdit` / `NotebookEdit` unless the target is inside the memory folder or Jarvis Data and not one of the prompt files there (`skills/`, `agents/`, `SOUL.md`, `MEMORY.md`, `agent_gate.py` `_prompt_files`); a file change with no path asks; screen `mcp__computer__type` and `mcp__computer__key`.
- **Exception (owner, 9 Dec 2026):** when the screen is the turn's only source, screen `type` / `key` do not ask; shell, file changes, task start / note and schedules still do. Typed text still gets the SA-03 deny list.
- **Not gated by it:** clicks, scrolls, drags and the other screen tools (screen control could not read the screen otherwise); the controlled browser has its own always-ask rule for buy / pay / sign up / send (`browser.confirm_needed`), and the user's Chrome is asked about in the app itself (`chrome-control.js`, per the comment at `agent.py` ≈604); user-added connectors have their own permission, which is told whether the turn is tainted (`agent_gate.py` `_connector_gate`).
- **Scope:** this gate lives in the conversation brain (`agent.py` / `agent_gate.py`). Background task agents (`jarvis_voice/tasks/`) do not use `taint.py` (no match in that folder); they rely on their fixed tool lists and `tasks/guard.py`, and cannot touch the screen.
- **Tests that hold it:** `tests/test_sa_fixes.py` `BrainGates.test_sa02_*` (9 tests, including `test_sa02_screen_taint_then_type_or_key_gives_no_banner` and `test_sa02_other_sources_still_gate_typing_after_the_screen`); `tests/test_taint.py` `test_setting_off_tainted_turn_still_asks`, `test_screen_only_taint_gates_shell_and_files_only`, `test_screenshot_then_typing_does_not_ask`, `test_screen_typing_asked_with_setting_off_after_web_taint`. All present at `edb84bb` and part of the 19 Dec engine run (`TESTING_STRATEGY.md`, "Desktop-agent baseline").
- **Small code-comment note (not fixed here, docs-only pass):** the comment at `agent.py` ≈1171 says that with the screen alone "only shell and file changes ask"; the code also asks for task start / note and schedules (as SA-02 above says).
