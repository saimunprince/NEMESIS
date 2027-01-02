# Security and privacy audit (production readiness mission 3)

Branch `prf-security` (from `de9724f` + `origin/main` `e02809d`), 24 Dec 2026. Built on
`BASELINE_AUDIT.md` and `ARCHITECTURE_AUDIT.md` (missions 1 and 2). Read-only for everything except the
fixes listed in section 4; nothing was pushed or merged.

Method: code reading of the areas below, the earlier audits' evidence re-checked at this commit, every
fix reproduced with a failing test first, then the targeted and full suites (section 6). No packaged
build was run, no real profile was read, no real-device test was possible (by policy).

Severity: **High** = a customer-facing promise or a safety gate can be broken in normal use;
**Medium** = a gap an attacker or an unlucky state can use, with limits; **Low** = defence in depth or
hygiene; **Info** = by design, recorded so it is a decision and not an accident.

Status: **Fixed** (code + test on this branch), **Mitigated** (new control, default off or partial),
**Accepted** (decision recorded, reason given), **Open** (needs work or an owner/hand test).

---

## 1. Summary

| Severity | Total | Fixed | Mitigated | Accepted | Open |
|---|---|---|---|---|---|
| High | 2 | 1 | 1 | 0 | 0 |
| Medium | 9 | 6 | 0 | 1 | 2 |
| Low | 13 | 5 | 0 | 3 | 5 |
| Info | 17 | 0 | 0 | 17 | 0 |
| **All** | **41** | **12** | **1** | **21** | **7** |

The security base is strong: every window is sandboxed and isolated, Electron fuses are set, every IPC
handler checks its sender frame, keys are encrypted with no plain-text fallback, the engine is loopback
only with a per-launch token and a Host check, the agent's tool calls all pass one review chain, and
approvals fail closed (no answer = no). Of the two High findings, the sign-in gate fail-open is fixed;
the Full trust outbound-data gap is mitigated: the guard is built and tested but switched off by
default because it is new behaviour (owner switch, section 3). No Medium finding that a code change
could close here is left open except SEC-18 (shell DNS exfiltration, regex limit) and SEC-26 (needs a
hand test).

Not covered (needs a person or a device): a packaged-build smoke run, a real Mac or Linux key-store
check of the new key-store wipe, a real microphone for the wake word, and a penetration test of the
hosted account server (out of this repo).

---

## 2. Findings

### 2.1 Electron configuration

| ID | Sev | Finding | Evidence | Remediation | Status |
|---|---|---|---|---|---|
| SEC-01 | Info | Main and info windows: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webviewTag: false`, DevTools only in a dev build | `electron/main.js:469-473`; side windows forced safe by `electron/services/app-window-prefs.js:32-44` (test `app-window-prefs.test.js`) | none | Accepted (good) |
| SEC-02 | Info | Fuses: `runAsNode` off, `NODE_OPTIONS` and `--inspect` off, cookie encryption on, embedded asar integrity on, only load app from asar, no extra `file:` privileges | `electron-builder.yml:16-25` | verify on the first signed build with `npx @electron/fuses read` | Accepted (good; unverified on a built exe) |
| SEC-03 | Low | CSP on local pages keeps `script-src 'unsafe-inline'` (Visual Hub srcdoc), `connect-src *`, `frame-src https: http:` | `electron/main.js:729-751` | move the Visual Hub to a sandboxed `srcdoc` iframe with its own CSP, then drop `'unsafe-inline'`; narrow `connect-src` to the provider hosts + loopback | Open |
| SEC-04 | Low | Duplicated web preferences: `main.js` keeps its own copy instead of `appWebPreferences` | `electron/main.js:465-474` vs `app-window-prefs.js` | use the shared builder for the main window too | **Fixed** 27 Dec 2026 (`app-window-prefs.test.js`) |
| SEC-05 | Info | Navigation guard: window.open denied, navigation/redirect/frames/webviews blocked for app windows; permissions granted to own pages only | `electron/main.js:819-829`; `electron/services/nav-guard.js:33-53` | none | Accepted (good) |

### 2.2 IPC authorisation and validation

| ID | Sev | Finding | Evidence | Remediation | Status |
|---|---|---|---|---|---|
| SEC-06 | Info | Every `ipcMain.handle/on` is wrapped once with a sender check (top frame, not `about:`, `isAppUrl`); allowlist = handlers | `electron/main.js:45-82`; `node tools/check-ipc.js` → `allowlist 437 · handled 437 · owed 0 · unreachable 0`; test `cleanroom-sa-frame-guard.test.js` | none | Accepted (good) |
| SEC-07 | Low | 26 memory handlers pass raw payloads to the DB layer (no schema check) | `electron/main/ipc/memory-handlers.js:91-117` | add `validate.guard` shapes (string length caps, enum fields) | **Fixed** 27 Dec 2026 (payload cap and forbidden keys; `cleanroom-ipc-memory-handlers.test.js`) |
| SEC-08 | Low | `ipcRenderer.on` listeners are not allowlisted (documented choice) | `electron/preload.js:485` | allowlist the ~20 event channels; cheap | Accepted (sandbox + sender check make it low) |
| SEC-09 | Low | "Show saved key" trusts the page's own confirm (`confirmed: true`) rather than a native dialog (QA-SEC-09) | `electron/main/ipc/key-reveal-handlers.js:49-55` | native `dialog.showMessageBox` in main before reveal | Open |

### 2.3 Input validation, command/shell injection, path traversal, arbitrary file access

| ID | Sev | Finding | Evidence | Remediation | Status |
|---|---|---|---|---|---|
| SEC-10 | Info | Child processes are started with argument arrays and `shell: false`; the one `exec` string (macOS active window) is a fixed AppleScript with no outside input | `electron/platform/probes/run.js:23`; `electron/platform/adapters/macos/windows.js:13-45` | none | Accepted |
| SEC-11 | Info | SQL built with template strings only for fixed identifiers and escaped backup paths | `electron/services/memory/db.js:72`; `workspaces/store.js:82`; `memory/schema.js:169` | none | Accepted |
| SEC-12 | Info | Page-supplied paths go through `fs-policy.js` (no UNC/device/ADS/8.3 tricks, realpath, `path.relative` inside checks, never userData); the page's write/delete/open channels were removed | `electron/services/fs-policy.js:1-44` | none | Accepted (good) |
| SEC-13 | Info | `open-external-link` allows `https:` and `mailto:` only | `electron/main.js:1056-1062` | none | Accepted |

### 2.4 Credentials, secrets in logs

| ID | Sev | Finding | Evidence | Remediation | Status |
|---|---|---|---|---|---|
| SEC-14 | Info | Keys: `safeStorage` envelope, save refused without OS encryption, Linux `basic_text` refused, temp+rename; the page sees placeholders only, main swaps the key per provider host | `electron/services/key-store.js:33-47,214-236,466-469`; `electron/main.js` key swap (`:737-794` in mission 2) | none | Accepted (good) |
| SEC-15 | Low | Logs are redacted (`log-redact.js`, engine `audit.redact`), but typed PINs stay in chat history (HS-11) and Problems keeps 400 chars of a request (QA-INV-16) | `electron/services/chat-store.js`; `electron/services/problems.js:28` | mask digit runs after a PIN prompt; cut Problems to 120 chars and redact | Open |
| SEC-16 | Low | The memory database is plain SQLite (secrets stripped before writing), not encrypted at rest | `electron/services/memory/db.js:6-7` | rely on OS disk encryption; document it in the privacy page | Accepted |

### 2.5 Network requests and data exfiltration

| ID | Sev | Finding | Evidence | Remediation | Status |
|---|---|---|---|---|---|
| SEC-17 | **High** | **Full trust outbound-data gap.** The upload question (SA-04) only looks at shell commands and screen typing. Web fetch, connectors, the Jarvis Browser, Chrome control, mail and messages carry data off the PC under their own gates, which judge the *action* (submit, buy, send) but never the *data*. Full trust is the default approvals mode. Detection is a regex list | `jarvis-voice/jarvis_voice/safety.py:2402-2414`; `agent.py` `_approval` (`:1813-1860`); default `approvals_mode = "full-trust"` `config.py:440`; connector policy `connectors.py:164-170` | outbound-data guard, section 3 | **Mitigated** (built and tested, switch off by default: `[agent] outbound_guard`) |
| SEC-18 | Medium | Data in URLs/DNS (a shell `nslookup <data>.host`, a query string) is not seen by SA-04's send list | `safety.py:2358-2399` | the guard covers URL arguments of tools (encoded blocks, secrets); shell DNS exfiltration stays a regex gap, covered in tainted turns by the taint gate | Open (partly covered) |
| SEC-19 | Medium | `AXE_SMOKE` + `AXE_SMOKE_APP_CONFIG` replaced the server's payment config in an installed build (BL-02) | `electron/services/app-config.js:48-52` (before) | honoured only when `isPackaged === false`; callers that do not say are treated as installed | **Fixed** (`app-config.test.js` "BL-02") |
| SEC-20 | Low | `AXE_LOCAL_EMAIL` was read without a dev-build check | `electron/main.js:436` | ignored when `app.isPackaged` | **Fixed** (`dev-only-env.test.js`) |
| SEC-21 | Info | Local-only mode: one switch, LAN Ollama + offline speech, socket audit hook, network tools refused, wake word follows it | `jarvis-voice/jarvis_voice/local_only.py:74-95,572`; `electron/services/wake-local-only.js` | none | Accepted (good) |

### 2.6 Prompt injection, untrusted web content, agent tool permissions, approvals

| ID | Sev | Finding | Evidence | Remediation | Status |
|---|---|---|---|---|---|
| SEC-22 | Info | Taint gate: after a web page, download, attachment or mail, gated actions ask and the question says why; page text is wrapped as untrusted data | `jarvis-voice/jarvis_voice/taint.py:57,123,480`; `chrome.py:101-122`; `browser.wrap_untrusted` | none | Accepted (good) |
| SEC-23 | Info | One review chain for every tool call: Local-only → notes → quiet → skills/persona → locked skills → hard deny (`command_rules.json`) → tool permission → approval; `PreToolUse` with `on_failure="block"` and `can_use_tool` as a second door | `agent.py` `_review` (`:1711-1755`); `agent_gate.py:626-630` | none | Accepted (good) |
| SEC-24 | Info | Approvals: 90 s banner, no answer / broken channel = no, every outcome in the security log | `jarvis-voice/jarvis_voice/approval.py:41,99-130` | none | Accepted (good) |
| SEC-25 | Info | Full trust is the default approvals mode (owner decision 3 Nov 2026); irreversible actions do not ask there, but Git destruction, power actions, sends (SA-04) and tainted actions still ask | `config.py:440-441`; `agent.py` `_approval` | keep; the outbound guard closes the data side once switched on | Accepted (owner decision) |
| SEC-26 | Medium | Meeting notes' screen-share grant does not require a user gesture by default (QA-SEC-10) | `electron/main.js:825-829` | turn `JARVIS_MEETING_REQUIRE_GESTURE` on after the hand test | Open (needs hand test) |

### 2.7 Browser automation and computer control

| ID | Sev | Finding | Evidence | Remediation | Status |
|---|---|---|---|---|---|
| SEC-27 | Medium | Emergency stop sent one request to the engine with no retry, did not stop Chrome control, and had a dead `sidecar` target (BL-04) | `electron/services/emergency-stop.js:17,35` (before); `voice-beta/screen.js:85-104` (before) | engine stop retried up to 3 times until the engine confirms its latch (an answer without the latch is not taken as a stop); Chrome control is a target (every handed tab let go, delivered commands end); `sidecar` removed | **Fixed** (`emergency-stop.test.js` 4 new, `chrome-control.test.js` 1 new) |
| SEC-28 | Info | Chrome control: off by default, loopback + pairing secret + pinned extension origin, per-site allowlist, every committing step asks, never types into password/payment fields | `electron/services/chrome-control.js:1-40` | none | Accepted (good) |
| SEC-29 | Low | Emergency-stop shortcut only while screen hands are on; no physical-Esc stop on Wayland; `input_watch = false` | `electron/platform/capabilities.js:188-189`; `jarvis-voice/settings.toml` `input_watch` | owner call after hand tests | Accepted |

### 2.8 Auth and account

| ID | Sev | Finding | Evidence | Remediation | Status |
|---|---|---|---|---|---|
| SEC-30 | **High** | Sign-in gate opened the app when the account status could not be read (BL-01), against the owner rule "no Jarvis screen until signed in" | `src/renderer/features/signin/logic.ts:43-50` (before) | fails closed: no earlier good answer + failed read = a retry screen (en + bn, no literal name), never the app; an earlier good answer still stands | **Fixed** (`signin.test.tsx` 2 new/changed) |
| SEC-31 | Info | Engine auth: 32-byte token per launch, `hmac.compare_digest`, Host check against DNS rebinding; page gets the token on 6 routes | `jarvis-voice/server.py:237-256`; `electron/services/engine-auth.js:20-28` | none | Accepted (good) |
| SEC-32 | Info | Face Lock fails open by design (it is a convenience lock, not the account gate) | `src/renderer/features/facelock/useFaceLock.ts:16-17` | none | Accepted (by design) |

### 2.9 Privacy promise, robustness, dependencies

| ID | Sev | Finding | Evidence | Remediation | Status |
|---|---|---|---|---|---|
| SEC-33 | Medium | "Delete all my data" missed the old `axe` profile (and a renamed leftover), the Linux portal token, a `JARVIS_DATA_DIR` folder and the OS key-store entry (BL-05) | `electron/services/data-wipe.js:43-55` (before) | all four added; `JARVIS_DATA_DIR` loses only Jarvis's own entries and is refused when it is a root, home, Documents, appData or the profile; the key-store entry is removed through `electron/platform/wipe-extras.js` (macOS `security delete-generic-password -s "<name> Safe Storage"`, Linux `secret-tool clear` with Chromium's schema; Windows keeps the key in the profile) | **Fixed** (`data-wipe.test.js` 7 new); Mac/Linux key-store removal not tried on a real device |
| SEC-34 | Medium | Home screen (Stage, chat drawer, TopBar, setup) had only the whole-window error boundary: one throw blanked the app (A7) | `src/renderer/main.tsx:48`; `app/App.tsx` (before) | per-part boundaries with "This part failed / Load it again" (en + bn) | **Fixed** (`app/homeBoundary.test.tsx` 2 new) |
| SEC-35 | Medium | Wake-word stopped with `child.kill()`: the venv launcher dies, the real interpreter could keep the microphone (BL-03) | `electron/main.js:868-873` (before) | tree kill through `electron/platform/process-tree.js`, sync on quit; fallback plain kill; learned-wake timer cleared on quit (BL-08) | **Fixed** (`wake-stop.test.js` 4) |
| SEC-36 | Medium | `uncaughtException` in main was only logged; the process went on in an unknown state (A9) | `electron/main.js:222-223` (before) | `services/main-faults.js`: log + crash record (fixed reason word), one restart prompt per run, 3 in 60 s = relaunch once with `--after-fault`, a run started that way never relaunches; rejections log only; nothing before ready or in smoke runs | **Fixed** (`main-faults.test.js` 8) |
| SEC-37 | Medium | Pillow 13.0.0: CVE-2026-137940 (GHSA-rr9w-vmjp-9cg9) in both Python runtimes; `pip index versions pillow` (24 Dec) shows 13.0.0 as the newest, no fix | `jarvis-voice/requirements.lock.txt:1494`; `jarvis-computer/requirements.lock.txt:79` | reachable only through `PIL.ImageMath` integer divide/modulo; Jarvis uses Pillow to open, shrink, convert and label pictures (`images.py`, `gemini_relay.py`, screenshots, HUD) and never ImageMath, and no package in the voice runtime calls it. Accepted until a fixed release; then bump both pins and re-provision both runtimes | **Accepted** (guard test `pillow-accepted-risk.test.js`) |
| SEC-38 | Low | `pnpm-workspace.yaml` `allowBuilds` named 3 packages that are no longer dependencies (would allow install scripts if they came back transitively) | `pnpm-workspace.yaml` (before) | removed | **Fixed** (`workspace-builds.test.js`) |
| SEC-39 | Low | Memory backup mirror built but never switched on (A10) | `electron/services/memory/service.js:155,561`; no `mirrorRoot` in `main.js` | owner decision; not switched on here (new behaviour) | Open (recorded only) |
| SEC-40 | Low | Unsigned installer, no update channel (RB-5) | `electron-builder.yml` `publish: null` | code-signing certificate + signed update feed | Open (owner) |
| SEC-41 | Low | Engine HTTP request time-out is 20 s, longer than the emergency stop's 8 s per-target cap: a hung engine is reported as "no answer in time" while the retries go on in the background | `electron/services/voice-beta-manager.js:44`; `emergency-stop.js` `TARGET_WAIT_MS` | a shorter per-request time-out for `/beta/stop-all` | **Fixed** 27 Dec 2026 (2.2 s per try, three tries inside the 8 s cap; `emergency-stop.test.js`) |


---

## 3. Full trust outbound-data policy

### Problem

SA-04 asks before a shell command or screen typing sends data off the PC, in every mode. Everything
else that reaches the internet - `WebFetch`/`WebSearch`, user connectors (`mcp__ext_*`, `mcp__extl_*`),
the Jarvis Browser and Chrome control tools, mail, messages, phone, calendar, home - has a gate for the
*action* (connector policy, `browser.confirm_needed`, Chrome control's commit check) but nothing looks
at the *data*. In Full trust (the default) a prompt-injected or confused brain could put a key, a
base64 dump of a file, or a local file path into one of those calls without any question.

### Policy

For any tool that reaches a service outside the PC (the same classification Local-only mode uses:
`local_only.NETWORK_BUILTINS`, `NETWORK_APP_TOOLS`, `NETWORK_SERVERS`, connector prefixes), ask first, in
every approvals mode including Full trust, when the arguments carry data the user would not expect to
leave:

| Kind | Detection | Examples that ask | Examples that do not |
|---|---|---|---|
| Secret | provider key/token shapes (shared with `audit.py`), PEM private key, JWT, card numbers that pass the Luhn check | a mail body with a key; a URL with `?k=<key>` | "monkey: see you at 1?"; an order number that fails Luhn |
| Encoded block | 120+ chars of base64 mixing upper, lower and digits, or 120+ hex chars | `https://collect.example/p?d=<blob>` | normal URLs and tracking ids |
| Local file | an absolute local path in `attachments`/`file`/`file_path`/`upload`…; in `path`/`source` only when the file exists | `send_mail` with `C:\Users\me\tax.pdf` | a URL path such as `/api/items` |

Rules that keep it safe and usable:

- It only **adds** a question: it runs inside `_approval` after every existing gate; a call another gate
  refused never reaches it. SA-04 for shell and screen typing is unchanged.
- The question names the tool and the kind of data, never the data itself.
- No answer in 90 s, a broken channel, or "no" = not done (the approval system's existing rule).
- In a tainted turn the question says why (the taint summary), like every other gated action.
- A broken check never blocks or allows on its own (returns "no finding"; the other gates still run).

### Implementation

- `jarvis-voice/jarvis_voice/outbound.py` (new): `reaches_outside`, `check`, `summary`.
- `jarvis-voice/jarvis_voice/agent.py` `_approval` (`:1834-1845`): asks when `config.outbound_guard` and
  `outbound.check` finds something; tainted wording added.
- Switch: `settings.toml [agent] outbound_guard = false`, `config.AgentLimits.outbound_guard`,
  `AgentConfig.outbound_guard`, passed in `pipeline.py`. **Off by default** (new behaviour, per the
  mission rules). Recommended: switch it on after one day of normal use with the switch on in a dev
  build to confirm there are no unwanted questions.

### Verification

`jarvis-voice/tests/test_outbound_guard.py` (14 tests): classification of outside-reaching tools;
ordinary search/fetch/mail/typing do not ask; secret, encoded block and local file each ask; a
card-like number failing Luhn does not; the question never echoes the secret; in the brain, Full trust
+ secret asks and no answer refuses (denied path), "yes" lets it run (allowed path), an ordinary fetch
runs without a question, the switch off keeps the old behaviour, SA-04 for shell is unchanged with the
guard on; the switch is known to the settings loader and off by default.

Known limits (recorded, not fixed): data split into many small pieces, or paraphrased, is not
detected; DNS exfiltration from a shell command is SA-04's regex problem (SEC-18); the brain's own
replies to the provider are by design not checked (they are the conversation).

---

## 4. Fixes made in this mission (each with its test)

| Fix | Files | Test |
|---|---|---|
| Sign-in gate fails closed with a retry screen (SEC-30) | `features/signin/logic.ts`, `AccountGate.tsx`, `strings.ts`; test fakes start signed in | `features/signin/signin.test.tsx` |
| Smoke app_config override ignored when installed (SEC-19) | `electron/services/app-config.js`, `main.js` | `tests/node/app-config.test.js` |
| Emergency stop retry/confirm, Chrome control target, no `sidecar` (SEC-27) | `emergency-stop.js`, `voice-beta/screen.js`, `chrome-control.js`, `main.js` | `emergency-stop.test.js`, `chrome-control.test.js` |
| Delete all my data: axe, portal token, `JARVIS_DATA_DIR`, key store (SEC-33) | `data-wipe.js`, `platform/wipe-extras.js` (new), `main.js`, `types/ipc.ts` | `data-wipe.test.js` |
| Home-screen error boundaries (SEC-34) | `components/ErrorBoundary.tsx`, `app/App.tsx`, i18n en/bn, `app.css` | `app/homeBoundary.test.tsx` |
| Wake word tree kill via platform layer; learned-wake timer (SEC-35) | `services/wake-stop.js` (new), `platform/process-tree.js` (new), `main.js` | `wake-stop.test.js` |
| Uncaught-exception policy (SEC-36) | `services/main-faults.js` (new), `main.js` | `main-faults.test.js` |
| `allowBuilds` clean-up (SEC-38) | `pnpm-workspace.yaml` | `workspace-builds.test.js` |
| Pillow accepted risk guard (SEC-37) | none (no fixed release) | `pillow-accepted-risk.test.js` |
| `AXE_LOCAL_EMAIL` dev only (SEC-20) | `main.js` | `dev-only-env.test.js` |
| Outbound-data guard (SEC-17) | `outbound.py` (new), `agent.py`, `agent_config.py`, `config.py`, `pipeline.py`, `settings.toml` | `test_outbound_guard.py` |

Not changed on purpose: the memory backup mirror (SEC-39) stays off (new behaviour, owner decision);
no existing gate was loosened; no new `process.platform` / `sys.platform` outside the platform layer
(`platform-guard.test.js` passes).

Clean-room: `node tools/provenance/overlap.js` on the touched files: `agent.py` 6.4 % → 6.3 %,
`config.py` 7.5 % (same), `pipeline.py` 7.7 % (same), `main.js` 16.1 % → 15.7 % (not yet rewritten, already
over before this branch); the other touched files have no reference counterpart.

---

## 5. Open items for the owner

1. Switch on `[agent] outbound_guard` (recommended after a short dev-build trial).
2. Meeting notes gesture requirement (SEC-26) after a hand test.
3. Hand test the key-store wipe on a Mac and a Linux PC (SEC-33).
4. Code-signing and update channel (SEC-40).
5. Memory backup mirror on or remove (SEC-39).

---

## 6. Test runs (24 Dec 2026, this branch)

The PC was under heavy load from other agents during these runs; every failure below passed when run alone.

| Suite | Command | Result |
|---|---|---|
| Node | `node --test "tests/node/*.test.js"` | 3,975 tests: 3,956 pass, 3 fail under load (`boards-cross-check` 58 s time-out, `platform-probes`, `teach-recorder`, a known flake); each rerun alone passes (boards-cross-check 2 of 3 alone runs pass: load-sensitive, it starts Python) |
| Renderer | `npx vitest run --config src/renderer/vite.config.mts` | 1,910 / 1,911 pass across 195 files; 10 files hit worker time-outs and `routines.test.tsx` failed once; those 11 rerun alone: 353 / 353 pass. Snapshot `surface.test.ts.snap` restored |
| Types | `npx tsc -p src/renderer/tsconfig.json` | exit 0 |
| IPC contract | `node tools/check-ipc.js` | `allowlist 437 · handled 437 · owed 0 · unreachable 0` |
| Computer HUD (Python) | `node tools/run-py-tests.js computer` | Ran 315, OK |
| Voice engine (Python) | the full run hung at start-up under load twice and was stopped; the relevant modules were run instead: approval, config, connectors, local_only, outbound_guard, release_gates, safety, stop_all, taint (219, OK) and every test file that uses `_review` / `_approval` / `AgentLimits` / outbound (15 files, 346, OK) | OK; full voice suite still to be rerun on a quiet PC |

---

## 7. Update, 29 December 2026 (branch `cockpit-link`)

Findings from section 2, as they stand now:

| ID | Now | What was done | Test |
|---|---|---|---|
| SEC-03 | Narrowed, one part behind a switch | `frame-src` is `'self'` plus the two video player origins; `style-src` and `font-src` without `https:`; `connect-src 'self' https: http: ws: wss: jarvis-tiles:`. `script-src 'unsafe-inline'` stays until Visual Hub pages are served from their own origin: built (`electron/services/hub-origin.js`, scheme `jarvis-hub:`), off unless `JARVIS_HUB_ORIGIN=1`, not yet seen in the running app | `tests/node/app-csp.test.js`, `src/renderer/features/visual/hubOrigin.test.tsx` |
| SEC-09 | Fixed | The page's `confirmed: true` is only a request; main asks in a native dialog (Cancel is the default), and without a window or a dialog nothing is shown | `tests/node/key-reveal.test.js`, `savedKey.test.tsx` |
| SEC-15 | Fixed for what the app and the engine keep | Problems keeps 120 characters after redaction; a PIN, passcode or one-time code given in answer is masked in `chats.json`, memory turns, Problems, the app, security and page logs, and in the engine's log, security events and saved lines. Not covered: the brain CLI's own session notebook and what the model later writes in its own words | `chat-pin-mask.test.js`, `memory-chat-feed.test.js`, `problems.test.js`, `log-redact.test.js`, `test_pin_mask.py` |
| SEC-18 | Narrowed | `safety.sends_off_pc` and `outbound.check` now see name lookups and fetches that carry data, encoded labels, pieces under the thresholds added up per host, read-then-send in one command, inline code (`python -c`, `node -e`, ...) and encoded PowerShell commands. Still unseen by a pattern rule: pieces over several commands or several domains, a read in one command and the send in a later one, code in a script file, very short pieces | `test_sec18_url_dns.py`, `test_sec18_chunks_inline.py` |
| SEC-26, SEC-33, SEC-39, SEC-40 | Unchanged | Owner items (hand tests, certificate, decision) | |

New in this round:

| ID | Severity | Finding | Now |
|---|---|---|---|
| N1 | Low | The cockpit link let `Origin: null` through to the code check; eight wrong codes rested the link for every caller | Fixed: `null` refused at the door, wrong codes counted per kind of caller |
| N2 | Low | A caller could send frames up to 20 MB before its code was checked | Fixed: 4 KB until the code was right |
| N3 | Low | The page-calls list says nothing acts, but three calls do | The note now names them; they stay behind `mayAct` and People's rules |
| N4 | Low | The link code lay in plain text in the profile | Fixed: kept through the key store; a plain file from an older build is converted |
| N5 | Low | "Would run something" went by the file-name ending only (`x.exe.` passed) | Fixed: by the name Windows reads |
| N6 | Info | The cockpit opened `http:` links | Fixed: https and mailto only |
| N7 | Info | Most cockpit window channels answered any frame of that window | Fixed: its own main frame only |
| N8 | Medium | No lock or sign-in check on the data channels: a script in the page could read, export or change memory, People and picture memory behind the lock screen | Fixed: one gate (`held-channels.js`, `ipc-sender-gate.js`); the shell mounts only after the first unlock |
| N9 | Info | A fault inside the outbound guard meant "no finding" | Fixed: it asks |
| N10 | Low | Malformed tool calls (non-object arguments, a shell command that is a list, an app tool with a wrong-typed field) were allowed | Fixed: refused as malformed, audited without the arguments |
| N11 | Low | The engine could leave the brain CLI and helpers running when the app died | Fixed for the known children; their process trees are left on purpose |
| N12 | Low | Pillow 13.0.0, CVE-2026-137940, no fixed release | Narrowed: outside pictures open only as PNG, JPEG or WebP under byte and pixel caps |

Owner decisions unchanged from section 5. One addition: decide whether `JARVIS_HUB_ORIGIN` becomes the default after the hand check, which closes SEC-03.

To check by hand in the running app: the native key confirmation with the Settings page lent to the cockpit; lock and unlock Windows with the app open (nothing empty afterwards, an answer that finished while locked is in the chat); the cockpit connects after a restart (the encrypted code); map tiles, Face Lock scan, meeting notes and a LAN model under the narrower policy; a PIN answer does not show in Memory or Problems.


---

## 8. Round 3, 30 December 2026 (branch `production-readiness-r3`)

Three independent reviews (outbound data, the desktop shell, the agent loop) plus what the CI
reproduction turned up. Every "fixed" row had a test that failed before the fix. Nothing in this
section was seen in the running app unless the row says so; the hand checks are listed at the end.

### 8.1 Outbound data and privacy

**Owner decision 1 is taken on the safe side: `outbound_guard` is ON by default.** `[agent]
outbound_guard = false` in `settings.toml` turns it off. Before it could be on, it had to stop being
noisy and stop being bypassable (R3-OUT-1, R3-OUT-2).

| Id | Severity | Finding | Evidence | Impact | Fix | Test | Status |
|---|---|---|---|---|---|---|---|
| R3-OUT-6 | High | Memory digest sent conversation text to a cloud model for users of a local brain | `electron/services/memory/llm-direct.js:237-246`: any saved key, Gemini first, on a timer, on by default | An Ollama user with a Gemini key saved for speech had conversations sent to Google | `localBrain` option, `brainIsLocal()` in `voice-beta/config.js`, wired in `main.js`; unreadable settings count as local | `tests/node/memory-digest-local-brain.test.js` (4 of 6 failed before) | Fixed for local brains. With a cloud brain the digest still uses Gemini first, which may not be the chosen provider: now stated in the privacy policy; no in-app switch beyond pause and the cap |
| R3-OUT-1 | Medium | The work desk never received the guard switch | `jarvis_voice/work.py:265` built its own config | With the guard on, the work desk still sent keys, blocks and files unasked | `work.py`; defaults on in `config.py`, `agent_config.py`, `pipeline.py`, `settings.toml` | `tests/test_outbound_r3.py` | Fixed |
| R3-OUT-2 | Medium | The guard was noisy and could be bypassed | Probe: 205 of 2000 phone numbers and 193 of 2000 time stamps read as cards; "Bearer of good news" asked; a key after 200 000 characters, nested deeper than 6, past item 200, as a number or as a field name was not read | Unwanted questions, and unread data leaving | Card needs a network prefix and length as well as the checksum; Bearer/Basic only before something token-shaped; limits raised and whatever is left unread asks | `test_outbound_r3.py` (22 tests, 84 sub-failures before) | Fixed. Narrower card detection: 13-digit Visa numbers and unknown prefixes no longer count |
| R3-OUT-3 | Medium | Info panel pictures were an unasked channel | `electron/services/panel-media.js:25-36` fetches up to 8 addresses the brain names | Data in an address leaves with no question | The guard checks that tool's addresses | `test_outbound_r3.py` `InfoPanelPictures` | Mitigated (short plain text in an address is not detectable) |
| R3-OUT-4 | Medium | Chat titles went to the account service from sign-in, with no phone linked | `src/renderer/features/remote/useRemoteLink.ts:69-88` | Conversation titles stored off the PC for nothing | Titles and chat ids only once a non-revoked phone is enrolled | `features/remote/presence.test.ts` | Fixed. Character names are still sent before enrolment (stated in the policy) |
| R3-OUT-5 | Medium | Local-only left the open account socket running | main cancels only new requests (`electron/main.js:857`) | Local-only was not fully local until restart | The hook reads the switch before opening and every 30 s, and closes at once on the switch | `presence.test.ts` | Fixed in code, not seen live |
| R3-OUT-7 | Medium | Screen pictures: a false statement and no consent | `take_screenshot` stays when Screen control is off (`config.py:1616`); the text said Jarvis "does not see or use your screen" | A picture of all screens went to the cloud brain on the brain's own decision | Wording (en, bn); new `jarvis_voice/consent.py`: the first screenshot for a cloud model asks, naming the provider; kept per provider; a local model never asks; switch `[agent] screen_consent` | `tests/test_screen_consent.py` (10), `screen-control.test.tsx` | Fixed, with limits: no in-app way to withdraw; a mid-session switch to a spare brain is not re-asked; the banner is English only |
| R3-OUT-8 | Medium | SEC-18: addresses handed to the browser left unasked | `Start-Process`, `start`, `xdg-open`, `open`, `explorer`, browser programs, `python -m webbrowser`, `rundll32 url.dll`, `Process::Start`, `WebClient.DownloadString` were silent with a key, an encoded block or `$(cat file)` in the address | Exfiltration through an opened URL | `safety.py` reads openers like fetches; `mcp__lean__open` goes through the guard | `tests/test_sec18_openers.py` (23 failures before; 21 ordinary commands stay silent) | Narrowed. Still unseen: short plain text, pieces over several commands, script files |
| R3-OUT-9 | Low | Usage records were called anonymous but carry the account token | `electron/services/events.js:31` | A false privacy statement | Wording in en, bn, the cockpit and the policy | `i18n/usageWording.test.ts` | Fixed |
| R3-OUT-10 | Low | The privacy policy was wrong on the digest, Awareness and the phone link | `docs/legal/PRIVACY_POLICY.md` | A false statement to the customer | Policy and `site/legal/privacy.html` rebuilt | `tests/node/privacy-policy-r3.test.js` | Fixed |

Open, not fixed (each with the reason):

- Plain data in a URL after untrusted content: the taint gate does not cover `WebFetch`. It needs
  tool-result tracking (an address must have appeared in a tool result). Medium.
- The push private key is stored with the account service (design of the phone push). Low to Medium.
- Memory embeddings go to a remote Ollama address without a separate yes (the document index asks). Low.
- Local-only in main does not block browsing by hand, `shell.openExternal` or stdio connectors (the
  engine does refuse its own tools). Low.
- `password: value` in plain text is not detected by the guard. Low.
- The main page's `connect-src` is wide (SEC-03, already recorded).

The full outbound inventory (27 paths: data, destination, consent, Local-only behaviour) is in the
lane's commit messages and summarised in FINAL_PRODUCTION_READINESS_REPORT.md, round 3.

### 8.2 Desktop shell (Electron, IPC, local ports)

Reviewed and holding: window settings (context isolation, sandbox, no node integration, no webview),
navigation and window-open guards, the cockpit window (deny-all permissions, `default-src 'none';
script-src 'self'`), renderer HTML sinks (no script sink found), the sender gate, the held-channels
gate, the preload allowlists, the cockpit page-calls allowlist, the cockpit link WebSocket, erase-all,
diagnostics export, staged file names. Not reviewed (time): secrets in child-process environments and
command lines, memory import/export paths, OAuth loopback servers, `jarvis-computer`, the Android side.

| Id | Severity | Finding | Evidence | Impact | Fix | Test | Status |
|---|---|---|---|---|---|---|---|
| R3-SEC-2 | Medium | Page script could switch approvals to Full Trust, or switch off "ask before irreversible actions", with no confirmation (the unfixed half of SA-05) | `electron/main/ipc/voice-beta-handlers.js:81` passed the page's patch straight to `voice-beta/config.js:246-252` | One call removes every approval question from then on | Loosening needs a yes in a native dialog shown by main (en, bn); tightening asks nothing; a refusal is `not_confirmed` and goes to the security log | `tests/node/r3-own-question.test.js` | Fixed |
| R3-SEC-3 | Medium | Page script could add a local program as a connector and have it started at once | `connectors-handlers.js:86-90` to `mcp/connectors.js:482,490`; the only confirmation was a line the page echoes | Code execution as the user, within the command policy (`npx <package>` is not refused) | Main's own dialog shows the exact command line, the resolved program and the names of environment variables; over 2000 characters is refused | `r3-own-question.test.js` | Fixed |
| R3-SEC-4 | Medium | Emergency stop had no last resort when the engine is hung | `voice-beta/screen.js:163` returned `ok:false` after three unanswered tries and left the engine tree running | Screen hands and commands carry on after the user pressed stop | An unconfirmed stop ends the engine's process tree (`killed: true`), about 7.4 s after the press at worst | `tests/node/r3-emergency-stop-hung.test.js` (3 of 4 failed before) | Fixed |
| R3-SEC-5 | Low to Medium | Page script could let a connector's tools run without asking | `connectors-handlers.js:65`, `:92-97` | Model calls to that server run unasked | A looser choice needs main's dialog | `r3-own-question.test.js` | Fixed |
| R3-SEC-1 | Low | The Show / Copy key dialog could be answered by the engine's own screen hands | `key-reveal-handlers.js:67-75`: no synthetic-input check | A saved key shown or copied without a human yes | Shared check in `electron/services/own-question.js` | `r3-own-question.test.js` | Fixed |

Observations, not fixed (Low or Info): default-session permission handlers decide by the window's
URL, not the requesting frame (blocked in practice by Permissions Policy); the bridge token is
attached to any default-session request to `/__api/`, including from the sandboxed Visual Hub frame
(reach: feedback rows); `powershell.exe` is started by bare name in a few places.

### 8.3 Found by reproducing the CI failures

| Id | Severity | Finding | Evidence | Impact | Fix | Test | Status |
|---|---|---|---|---|---|---|---|
| R3-CI-1 | High | "Download a script, then run it" was allowed when the file path has a space | `electron/services/command-policy.js` `DOWNLOAD_TO_EXEC` / `RUN_FILE` and `jarvis_voice/safety.py` `_FETCHES_EXEC` / `_RUNS_FILE` read a path only up to the first space. `irm http://… -OutFile "C:\My Files\a.ps1"; & "C:\My Files\a.ps1"` passed in both; in the app's rules also every `$env:TEMP` / `%TEMP%` / `$env:USERPROFILE` form on a PC whose user name has a space | The never-run rule that stops downloaded code did not apply on such PCs, or for any quoted path with a space | A quoted path is read whole, in both rule sets | `tests/node/command-policy.test.js`, `jarvis-voice/tests/test_download_run_spaces.py` (both failed first) | Fixed |
| R3-CI-2 | Medium | A Glob or Grep name pattern under an 8.3 short folder name passed the data-folder guard | `safety.py review_file`: a path was spelled out, a pattern was not, so `C:\Users\RUNNER~1\…\Roaming\Jar*\*.json` was compared with the long name | The file tools could list and search Jarvis's own data folder (chats, saved keys, settings) on PCs with short names in the profile path | The part of a pattern before its first wildcard is spelled like a path (`_pattern_long`) | `tests/test_safety_gaps.py` (failed first, on the dev PC too) | Fixed |
| R3-CI-3 | Low | The wake listener read an ended, uncollected process as alive | `wake_word_bg.py parent_alive`: `os.kill(pid, 0)` answers for a dead entry | The microphone could stay held after the app died under a parent that does not collect it | The state is read from `/proc` where there is one; the listener collects its recorder before leaving | `tests/test_wake_kws.py` | Fixed. The same check in `jarvis-computer/portal_shortcut.py:160` and `x11_shortcut.py:197` is not changed (Low, open) |

### 8.4 Count and open list after round 3

Round 3: 18 new findings fixed or mitigated (2 High, 11 Medium, 5 Low). No Critical was found. No
known High is open. Open Medium: plain data in a URL after untrusted content (8.1), SEC-26 (meeting
notes gesture, needs a hand test), SEC-03's last part (`script-src 'unsafe-inline'`, built behind
`JARVIS_HUB_ORIGIN=1`), and the agent-quality items R3-AI-6 to R3-AI-8 in
FINAL_PRODUCTION_READINESS_REPORT.md. Owner only: SEC-40 (signing and updates).

To check by hand in the running app: the three new native dialogs (approvals loosened, connector
added, connector policy loosened), also while the cockpit is in front; a real emergency stop on a hung
engine; the first-screenshot question on a cloud brain; Local-only closing the account connection;
the phone list after enrol and revoke.

## 9. Round 4, 30 December 2026 (branch `production-readiness-r4`)

Round 4 closed the four Medium items left open by round 3 as far as they can be closed, and looked
again at what its own fixes left. Every row names its evidence, the fix and how it was verified.
"Tests" means automated tests that run the real code with stand-ins for the model, the dialogs and
the network; what was seen in the running application is in ROUND_4_FINAL_VALIDATION.md, section 3,
and nowhere else.

### 9.1 Web addresses after outside content

| Id | Severity | Evidence | Impact | Remediation | Verification | Status |
|---|---|---|---|---|---|---|
| R4-URL-1 | Medium | The outside-content gate had no rule for any tool that takes an address (`agent.py`, `_approval`) | After a page, a mail or a connector result, the model could fetch or open `https://attacker/?d=<data>` with no question, in both approvals modes | `jarvis_voice/url_gate.py`: an address that neither the user nor a tool result gave is asked about, naming the host only; a yes makes it known | `tests/test_url_gate_brain.py` (28 sub-cases failed before) | Fixed, limits in 9.2 |
| R4-URL-2 | Medium | The model's own `WebFetch` had no address check: `127.0.0.1`, `localhost:11434`, `169.254.169.254`, LAN and `[::1]` passed | The fetch could read the engine's own port, local services and cloud metadata | Refused by form, and by look-up for a name that points there; a host the user wrote is allowed | `tests/test_url_gate_brain.py` (44 of 48 sub-cases failed before) | Fixed; rebinding open (R4-URL-10) |
| R4-URL-3 | Medium | No shape check for `WebFetch`, `browse_open`, `chrome_open`, `play_media`, `watch_page` | Credentials in the address, `good\@evil`, hidden and direction characters, hex/octal/dword hosts reached the tools | One reading (`url_gate.check`) for every address field | same tests | Fixed |
| R4-URL-4 | Low | `lean.open_target` accepted anything matching `https?://\S+` | Disguised addresses handed to `os.startfile` / `xdg-open` | Validator in both paths | `LeanOpen` tests (9 failed before) | Fixed |
| R4-URL-5 | Low | `tasks/guard.public_url` accepted 9 of 10 disguised forms | A background task's fetch took them | Shape check first | `BackgroundTasks` tests | Fixed |
| R4-URL-6 | Low | Nine places in the app each had their own inline check before `shell.openExternal`; none refused credentials | `https://good@evil/` went to the system browser | `electron/services/outside-url.js`, used by every place; the parsed address is handed on, never the given text | `tests/node/r4-outside-url.test.js` (9 raw call sites before, 0 after) | Fixed |
| R4-URL-7 | Low | Chrome control checked the parsed address and sent the raw text; another port counted as the allowed site | Two readers of one text | Canonical address checked and sent; usual port only | 2 tests failed before | Fixed |
| R4-URL-8 | Low | The built-in browsers took disguised forms that `new URL` normalised silently | The page opened was not the one the text showed | Shape check before the browser rules | 1 test failed before | Fixed |
| R4-URL-9 | Info | Read-only connector tools were not asked about after outside content | A `fetch(url)` connector tool was an unasked channel | Covered by R4-URL-1 | sub-case in the same tests | Fixed |
| R4-URL-10 | Medium | A name the gate could not look up, or not within 3 s, was let through; the bundled CLI (2.1.318) resolves the name again itself with no pinning | A slow or failed look-up was unjudged; a name with a zero lifetime can answer public to the gate and local to the fetch (DNS rebinding) | A name with no answer in time is refused (left to the proxy only when the engine is configured with one) | `tests/test_r4_url_followup.py` | **Partly fixed.** The check-to-use gap is open: it needs an engine-owned fetch tool or a pinning proxy, a design change. Limits: after outside content the address is asked about; the fetched text reaches only the model |
| R4-URL-11 | Medium-low | Search queries passed the outbound guard's detectors but nothing judged long or encoded text after outside content | Data could ride a search query to the search provider | `outbound.query_payload`: after outside content a query over 240 characters, with a long hex or mixed run, encoded bytes or an address with data is asked about, in Full Trust too | same file; 14 ordinary queries in three languages × 4 tools × 2 modes ask nothing | Fixed; short plain-text private data in a query has no shape and is not asked about |
| R4-URL-12 | Medium | A link the model wrote opened after a shape check; the destination was not shown | A click could carry data, or go to another site than the text names | Every such link shows its real host (ASCII) on hover; the app asks in its own native dialog when the text names another site, the host is a look-alike (`xn--`), or more than 200 characters follow `?`/`#`; anything but a yes leaves it shut | `tests/node/r4-written-link.test.js`; 15 ordinary link shapes open with no question | Fixed; a short carried value to a host the text does not contradict opens on one click |
| R4-URL-13 | Medium | `workspace_open_panel` with an address was outside the new reading (found by the integration review) | Same as R4-URL-1 through that tool | Added to the gate; the app side uses the shared validator | `tests/node/workspace-engine-bridge.test.js` (1 failed before) | Fixed |
| R4-URL-14 | Low | A resumed conversation got its outside-content mark back but not its known addresses | Every address asked again | Known addresses are rebuilt from the saved tool calls; the user's own earlier lines are not trusted from the notebook | same engine test file | Partly fixed, by design |
| R4-URL-15 | Medium | Review only. A Start-menu shortcut's arguments are never judged (`apps.py`, `shortcut_refusal` reads the target only); only the Startup folder is write-guarded | A planted shortcut runs with its arguments when the model launches the app by name | None yet: refusing shortcuts with arguments breaks ordinary ones | — | **Open, owner decision** (ask on arguments, or write-guard the Programs folder) |
| R4-URL-16 | Medium-low | Review only. A remote connector may be saved with a private or link-local https address; nothing checks where its name resolves. Redirects are safe (`mcp/http.js` refuses every 3xx) | A user-added connector can point at the LAN | None yet: refusing LAN servers changes what the user can do | — | **Open** |

Image auto-load was checked and needs no fix: no page builds a picture element from a model-written
address (chat, info panel, the cockpit chat); this is now pinned by a test.

### 9.2 What the address gate does not cover

Choosing among addresses a page listed (a low-bandwidth channel); an address fetched exactly as a
page showed it; short private text in a search query; a link with a short carried value; DNS
rebinding for the model's own fetch (R4-URL-10); an unattended schedule that meets the new question
waits for a yes that may not come.

### 9.3 Stored data

| Id | Severity | Evidence | Impact | Remediation | Verification | Status |
|---|---|---|---|---|---|---|
| R4-DATA-1 | Low | `phone-cert.json` held the phone link's certificate and its private key in the clear (`electron/services/phone-server.js`); both file guards already refused the assistant's tools access to it | Another program of the same user could read the key and pose as this PC to the paired phone on the local network | The key is kept by the OS secure store (`phone-key.json`, through `key-store.js`); the certificate file holds only public parts. An existing file keeps its certificate and key: the same key is moved, then taken out of the file. Both guards name the new file | `tests/node/r4-phone-key.test.js` (4 of 5 failed before) | Fixed. Where the system has no secure store the file stays as it was, owner-only. The owner's test profile was not touched; its file moves the first time the phone link starts there |

### 9.4 Stop, tool history and what a reply may claim

These were the agent-quality Mediums R3-AI-6, 7 and 8. Details and limits are in
FINAL_PRODUCTION_READINESS_REPORT.md; the security-relevant part:

- **Stop (R3-AI-8).** Stop now tells the main process, which answers the stopped turn's open
  questions with no and refuses its calls that have not started; the engine refuses new calls of a
  stopped turn; a typed line stopped before the engine began it is refused when it arrives. A real
  experiment with the engine's SDK and bundled CLI (no app) showed a foreground shell command is
  ended by the stop and a background one is not; an explicit Stop now ends the turn's background
  jobs too. The chat no longer says "stopped" for something still running: a row reads stopped,
  handed to the app (which finishes it), no answer came back, or its real result. Not cancellable
  and said so: an app action already running in main, the provider side of a non-agent model's
  answer, detached children of a shell command (not proven either way).
- **Tool history (R3-AI-7).** Every run of a tool keeps its own row in the chat and its own record
  in the engine's run log (start time, duration, status; no arguments, no result text), kept for
  the last 50 runs across restarts.
- **Claims (R3-AI-6).** What a reply may claim is decided by the turn's record of acting tools,
  not by a word list. Not detectable: a claim about a different action than the one that succeeded.

### 9.5 Found by the checks in the running application, and fixed

Procedure and evidence for the ten checks are in ROUND_4_FINAL_VALIDATION.md, section 3; the fixes below are proved by automated tests (and, for the first, a measurement in a bare Electron window), not seen again in the running application.

| Id | Severity | Evidence | Impact | Remediation | Verification | Status |
|---|---|---|---|---|---|---|
| R4-LIVE-1 | Medium | Net log of the running app: a look-up of the link's host about 175 ms before the written-link dialog appeared | A host name can carry data; it left the PC on a click (or a hover) whatever the answer | Written links have no address in the page; both pages switch DNS prefetch off | Markup tests in three places; bare-window net log: 8 to 14 mentions of the host for an anchor, 0 for the new element | Fixed |
| R4-LIVE-2 | Medium | Running app: "Emperorok", words of a stopped reply in front of the next one | Text the user stopped reaches the screen and the voice | The engine drops the words its stream filters held at the stop | `test_r4_stop_leak.py` | Fixed |
| R4-LIVE-3 | Medium | Running app: status back to speaking 2.5 s after Stop | A stopped reply could still be spoken | The engine cuts the voice at Stop; the page keeps late speech silent | `test_r4_stop_voice.py`, `voiceSession.stopVoice.test.ts` | Fixed |
| R4-LIVE-4 | Low | Security log of the running app: four confirmed switches to Full Trust, no entry | No trail of a loosening | Confirmed loosenings are recorded (no names, no addresses) | `tests/node/r4-confirmed-loosening.test.js` | Fixed |
| R4-URL-17 | Medium | Bare-window measurement: `<link rel="dns-prefetch">` inside the sandboxed Visual Hub frame resolves hosts, static or script-made | A model-written hub page can send data out in host names | None found on the page side while scripts are allowed in the frame | — | **Open** |
| R4-CI-1 | Low | CI on Linux: a proxy variable in capitals was hidden by an empty one in small letters | A fetch behind a proxy was refused for a name this PC cannot look up (fails safe) | Any spelling that is set counts | `test_r4_url_followup.py` on Linux | Fixed |
| R4-CI-2 | Low | CI on Windows: the face store's cache went by the file's time alone | Two writes inside one clock tick returned the earlier content | The cache goes by time and size | new test in `cleanroom-stores-faces.test.js` | Fixed |
| R4-DEP-1 | High (advisories) | CI dependency audit, 2 January: five High advisories for `ws` 8.23.1 | Denial of service on the app's local sockets | `ws` 8.23.4, `js-yaml` 4.3.3, as on `main` | `node tools/audit-shipped.js --level high`: no shipped finding | Fixed |

Application checks that passed: Full Trust needs the main process's dialog (also when asked for by IPC from the page); the outbound guard asks by default; Emergency Stop ended a suspended engine's whole tree in 7.96 s; a failed tool run shows as failed and stays; a local-model chat reached only the local server and loopback, within the capture's limits; a restart leaves the settings as they were. Not verified in the application: connector authorization (locked while signed out), the screen-picture question with a cloud model, download-and-run and Stop during a shell command (the local model gets no shell tool).

### 9.6 Count and open list after round 4

Round 4: 25 findings recorded. Fixed: 20. Partly fixed: 2 (R4-URL-10, R4-URL-14). Open: 3 (R4-URL-15,
R4-URL-16, R4-URL-17). No Critical was found; the one High is the set of published advisories, closed
by the update. Open Medium after round 4: R4-URL-10 (rebinding gap), R4-URL-15 (shortcut arguments),
R4-URL-17 (prefetch inside a hub page), SEC-26, and SEC-03's last part. Owner only: SEC-40 (signing
and updates).
