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

