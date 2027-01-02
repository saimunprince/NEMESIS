# Security

What stands between a request and an action in Jarvis, as the code has it today, and the findings that are still open. Each gate names the file that holds it. "The brain" is the AI model; "the engine" is the Python voice engine; "main" is the Electron main process.

The starting assumption everywhere: the interface and the brain can both be steered by text they read (a web page, a mail, a file, the screen). So nothing they send is trusted. It is checked by main or by the engine before anything happens.

## Gates

### Hard rules for tool calls (engine)

`jarvis-voice/jarvis_voice/safety.py` is the final check in front of every tool call the brain makes on the PC. `review_tool` answers allow, ask, redo or deny. Deny is never relaxed by a yes from the user: formatting or wiping disks, deleting backups, deleting a core folder, reading saved secrets, downloaded or hidden code, Claude Code's own settings, Jarvis's own data, face prints and the engine's own control routes. A tool the file has no rule for is asked about every time; where nobody can be asked it does not run.

The rules are split by subject into `safety_words.py`, `safety_text.py`, `safety_paths.py`, `safety_shell.py`, `safety_tools.py` and `safety_asks.py`; other code uses them through `jarvis_voice.safety`. The shell patterns are data in `jarvis_voice/command_rules.json` (Windows and Linux rules).

### Command policy (main)

`electron/services/command-policy.js` is main's hard-deny list for shell command text. Its caller today is `electron/services/mcp/connectors.js`: a local connector whose command line the policy refuses is not started.

### Approvals

`jarvis_voice/approval.py` shows the "may I?" banner in the interface. Two modes, chosen in Settings, Safety:

- **Full trust** (the default, also for a new profile): ordinary commands, file changes and app launches run without a question. What still applies: the hard rules above, the taint gate, and a question every time files or data are sent off the PC.
- **Ask**: sends off the PC and closing a window always ask, and "Ask before irreversible actions" can be turned on.

In both modes a question with no answer inside the time limit is a no. Key presses that can close, send, delete or run something (Alt+F4, Ctrl+Enter, Shift+Delete, Win+R and the like) ask first in both modes (`key_gate.py`). Three things the page can ask for are confirmed by main in a native dialog the page cannot press, and only a person's own yes counts: switching the questions off (Full trust), showing a saved key, and adding a program on this PC as a connector (`electron/services/own-question.js`).

### Taint gate

`jarvis_voice/taint.py`: once a conversation has read outside content (a web page, search results, the screen, the camera, the clipboard, a downloaded file, messages), a later shell command, file change outside Jarvis's own folders, task start, scheduled prompt or screen input needs a yes on the banner, in both approval modes. The mark stays for the rest of the conversation. Tool results from outside are handed to the brain wrapped as data, not as instructions.

### Safety rule table

`electron/services/safety/rules.js` is one table: for each kind of action, a risk level and an effect (allow, confirm, prove, deny) per origin (voice at the PC, typed at the PC, an enrolled phone, a background job, a step of screen work). The engine reads an exported copy (`jarvis_voice/rules_table.json`, `rules_table.py`); tests fail when the two disagree.

The mode is `enforce` by default (`electron/services/safety/index.js`). What that means today:

- **Requests from a phone are decided by the table.** Under it, saving or deleting a note and changing the character from a phone are refused, and the phone page says "Your PC's safety rules do not allow this from a phone. Do it on the PC."
- **Elsewhere the table records.** In the other places main consults it, a disagreement between the table and the gate that actually decided is written to the security log, and the existing gate's answer stands.

A developer can set the mode back to recording only by putting exactly `{ "rules_mode": "log" }` in `<profile>/safety-rules.json`; any other content means `enforce`. No value turns a gate off.

### Outbound-data guard

`jarvis_voice/outbound.py`, on by default (`outbound_guard` in `jarvis_voice/config.py`) and in every approval mode. For every tool that reaches a service outside the PC it looks at what is being sent and asks first when the arguments carry a secret (key, token, password, private key or card number, by shape), a long encoded block, or a file from this PC. An address whose host name or percent-encoding hides such data counts too.

The first time a picture of the screen would go to a cloud model, the user is asked, per provider, and a yes is kept in the engine's folder (`consent.py`). Notes and to-dos ask once before their first upload to an account.

### Web addresses

- Engine: `jarvis_voice/url_gate.py` is the one place an address is read before it is fetched, opened or navigated to. Only plain `http` and `https` (and `mailto` where the caller allows it); every other scheme, network shares, backslashes, `user:password@`, invisible characters, numeric hosts in unusual forms and addresses starting with `-` are refused. An address that points at this PC, the local network or a cloud metadata address is refused. An address that neither the user gave nor a tool result showed is asked about.
- Main, links handed to the system browser: `electron/services/outside-url.js` reads the address once and hands on what it read, never the text it was given.
- Main, its own fetches: `electron/services/safe-fetch.js` (https only unless the caller allows http, no credentials, every resolved address must be public, the connection is pinned to the checked address, redirects re-checked, size and time caps).
- Pages the app drives (the hidden web agent and the Jarvis Browser): `electron/services/browser/guards.js`, public addresses only, checked on every navigation and every request, in their own in-memory session with no preload.
- The app's own windows: `electron/main/nav-guard.js` cancels navigation away from the app's pages, denies pop-ups and never attaches a `<webview>`; `electron/services/url-guard.js` decides what counts as the app's own page by exact origin; `electron/services/frame-guard.js` stops a Visual Hub page from pointing its frame elsewhere.

### IPC

- `electron/preload.js` exposes a fixed allowlist; `node tools/check-ipc.js` keeps the allowlist and the handlers identical.
- `electron/services/ipc-sender-gate.js` wraps every handler: served only for the top frame of one of the app's own pages, only when the held gate allows the channel (`electron/services/held-channels.js`: while Face Lock is closed or nobody is signed in, only a short list of channels answers), and only when People's rules do (`electron/services/identity/channel-rules.js`).
- Arguments are checked for type, size and shape before a service sees them (`electron/main/ipc/validate.js`, `channel-checks.js`). Paths that come from the page go through `electron/services/fs-policy.js`.

### Page hardening

`electron/main/session-setup.js` sets the content security policy for the app's own pages: scripts only from the app, no remote script, no `eval`. Inline script is still allowed there (see SEC-03 under open findings). Model-written Visual Hub pages run in a sandboxed frame. The cockpit page carries its own stricter policy with no inline script (`src/cockpit/page/index.html`).

### Keys and tokens

- Provider keys are stored encrypted through the system's secure store (`electron/services/key-store.js`: Electron safeStorage, DPAPI on Windows, the keyring on Linux).
- The interface never receives a real provider key or the engine's token: it holds placeholders and main swaps the real value in on the way out, only for the provider's own host or the engine's own port (`electron/services/key-proxy.js`, `engine-auth.js`).
- The engine listens on `127.0.0.1` only and refuses any request without the launch's token (`jarvis-voice/server.py`).
- Log lines and the security log pass through redaction first (`electron/services/log-redact.js`, `security-log.js`).

### Face Lock, sign-in and People

- **Face Lock** (`electron/services/facelock-core.js`, `facelock-manager.js`): face prints and the 6-digit PIN's hash are kept through the secure store; failures count up a waiting ladder; management actions need a short-lived ticket. While it is closed the IPC held gate answers only its short list.
- **Sign-in** (`electron/services/signin-gate.js`): when the build has an account server the interface opens only for a signed-in account.
- **People** (`electron/services/identity/`, engine `identity_gate.py`): off by default. When on, before every tool call the engine names the kinds of action and main answers whether the person it is dealing with may do them; the brain cannot pass a name. Its Settings section is hidden unless the speaker model file is present or People is already on.

### Skills, Local-only and Stop

- The brain saves a skill only with the `save_skill` tool: main checks the skill and the person confirms it in a dialog the brain cannot answer, and the engine refuses the brain's own writes into the skills folders (`electron/services/voice-beta/config.js` `saveViaApp`, `jarvis_voice/config.py` `Skills.via_app`).
- A skill that declares permissions is held to them while it runs; a tool the map does not know is denied (`jarvis_voice/skill_perms.py`).
- **Local-only mode** (off by default; Settings, Safety): the engine keeps the brain, speech and tools on this PC and the local network (`jarvis_voice/local_only.py`) and main refuses its own requests to any other host (`electron/services/local-only.js`).
- **Emergency stop** (`electron/services/emergency-stop.js`, engine `stop_all.py`): Ctrl+Alt+Esc, the HUD's stop, the floating window's Stop and a spoken stop end screen work, answer open questions with no and stop running jobs. It only stops and refuses; it approves nothing.

### Done-claims

`jarvis_voice/honesty.py` and `verify_done.py`: a sentence that claims finished work is held until the turn's record shows a matching tool succeeded; where the effect can be looked at (a file written, text edited) it is looked at; a request that was only handed on is reported as asked, not as done.

### Updates

There is no updater. `electron/services/update-signature.js` is the check any future update must pass (an Ed25519 signature against a key built into the app, then the installer's size and SHA-512). The key list is empty, so every update is refused. `electron/services/update-guard.js` copies the user's data before a newly installed version first touches it.

### Smoke and test profiles

Smoke switches (`AXE_SMOKE` and the rest) work only in a development build; an installed copy ignores them. A smoke run keeps its data folder inside its own profile. `tools/ci-smoke.js` always uses the profile `jarvis-ci-smoke` and refuses to run outside CI without `--allow-local`. Never point a test at the profile `jarvis-smoke` or the real profile, and never run a packaged build on a development PC: it uses the real profile.

## Open findings

Carried over from the security audits of December 2026 and January 2027. "Re-checked" means the code on this branch was read again for this file and still shows it. "Not re-checked" means the finding is carried over as last recorded. Nothing Critical or High was open when the audits closed.

### Medium

| Id | Finding | What would close it | State |
|---|---|---|---|
| R4-URL-10 | The brain's own web fetch checks an address and then connects by name, so a DNS answer that changes in between (rebinding) could reach a private address | An engine-owned fetch that pins the connection to the checked address, as main's `safe-fetch.js` does | not re-checked |
| R4-URL-15 | `launch_app` judges a Start-menu shortcut's target but not its arguments (`jarvis_voice/apps.py`, `shortcut_refusal`) | Judge the arguments too, or the owner accepts it | not re-checked |
| R4-URL-17 | A model-written Visual Hub page can carry `<link rel="dns-prefetch">`, which leaks a host name lookup from inside the sandboxed frame | Strip the tag or serve Hub pages with a policy that forbids it | not re-checked |
| SEC-26 | A meeting recording's screen-audio request is granted without the person's own press unless `JARVIS_MEETING_REQUIRE_GESTURE=1` | Hand-test the switch, then make it the default | re-checked, open |
| SEC-03 (last part) | The app page's policy still allows inline script (`'unsafe-inline'` in `session-setup.js`) because Hub pages inherit it | Hand-test `JARVIS_HUB_ORIGIN=1` (Hub pages from their own origin), make it the default, drop `'unsafe-inline'` | re-checked, open |
| SEC-18 / R3-OUT-8 | The outbound guard does not see short plain text, or data split into pieces over several commands | No complete fix known; narrowed by the per-send question | not re-checked |
| R3-OUT-3 | Short plain text placed in a web address is not detectable as private data | Same as above | not re-checked |
| SEC-37 / N12 | Pillow 13.0.0 has an advisory with no fixed release; narrowed by accepting outside pictures only as PNG, JPEG or WebP under size caps | Upgrade when a fixed release exists | re-checked: still pinned at 13.0.0 |

### Medium to low

| Id | Finding | What would close it | State |
|---|---|---|---|
| R4-URL-16 | A remote connector can be saved with a private or link-local https address | Refuse such addresses when the connector is saved | not re-checked |
| R4-URL-11, R4-URL-12 | Short private text in a search query, or a link carrying a short value, passes the address gate | No complete fix known | not re-checked |
| (no id) | The phone push private key is stored with the account service | Keep it on the PC only | not re-checked |

### Low

| Id | Finding | What would close it | State |
|---|---|---|---|
| SEC-40 | Unsigned installer, no update channel | A code-signing certificate and a release key (owner) | re-checked, open |
| R4-URL-14 | A resumed conversation's known addresses are partly rebuilt | Persist the known set with the conversation | not re-checked |
| R4-DATA-1 | With no secure store on the system, the phone key file stays as it was | Refuse to keep it unencrypted, or warn | not re-checked |
| R3-OUT-6 | With a cloud brain the memory digest still uses Gemini | Route the digest through the chosen brain | not re-checked |
| R3-OUT-4 | Character names are sent to the speech service before enrolment | Send after the first consent only | not re-checked |
| R3-OUT-7 | No switch in the app to withdraw the screen-picture consent (deleting `consent.json` in the engine's folder does) | A switch in Settings | not re-checked |
| R3-CI-3 | The parent-alive check fixed elsewhere is still in `jarvis-computer/portal_shortcut.py` | Apply the same fix | re-checked: the check is still there |
| SEC-33 | Removing keys from the Linux keyring on "Delete all my data" was never tried by hand | A hand test on Ubuntu | not re-checked |
| QA-SEC-06 | People guards a limited set of areas | Widen the guarded kinds | not re-checked |
| HS-09 | In Full trust a shutdown runs with no question | An always-ask for power actions, or the owner accepts it | not re-checked |
| (no id) | Memory embeddings go to a remote Ollama address without a separate yes | Ask once per remote address | not re-checked |
| (no id) | Local-only in main does not stop browsing by hand, links handed to the system browser, or local (stdio) connectors | Document or block | not re-checked |
| (no id) | `password: value` in plain text is not detected by the outbound guard | Add the shape | not re-checked |
| (no id) | Permission handlers of the default session decide by the window's address | Decide by frame | not re-checked |
| (no id) | The bridge token is attached to any default-session `/__api/` request, including from the sandboxed Hub frame | Attach for the top frame only | not re-checked |
| (no id) | `powershell.exe` is started by bare name in a few places | Use the full system path | re-checked: still so |

### Fixed by tests only, not seen again in the running app

Six defects found during the ten checks in the running app (recorded as L1 to L6; three were Medium) were fixed and have tests, but the fixes were never looked at in the running app afterwards. Three of those ten checks could not be run at all without a signed-in account or a cloud key: connector authorisation, the screen-picture consent question, and download-and-run.

### Known limits of gates (by design or not yet solved)

- **Stop** cannot cancel: an app action already running in main, the provider's side of a non-agent model's answer, and detached children of a shell command. The work desk's own stop does not end background jobs. Stop reports what it could not end; it never claims it did.
- **Done-claims**: a claim about a different action than the one that ran, and a command the checker does not recognise, can still pass.
- **Address gate**: choosing among addresses a page listed, and an address fetched exactly as shown, are allowed; an unattended schedule that meets the new question waits.
- **Rule table**: acts on phone requests only; elsewhere it records.
- **Injection scan** of memory notes and skills (`electron/services/injection-scan.js`) only logs.

## Not claimed

No penetration test by an outside party, no code-signing, no legal review and no install on a clean machine have taken place. Microphone, camera, phone and real-account flows were not verified; see `docs/KNOWN_LIMITATIONS.md` and `HAND_TEST.md`.
