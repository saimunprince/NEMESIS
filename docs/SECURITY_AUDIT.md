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
| Prompt injection defences | untrusted-content wrapping and prompt rules always; taint gate only when approval is ON (S-1) |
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
| S-1 | P0 | Content the brain reads can steer it to the shell while approval and the taint gate are off | **Owner decision needed:** turn the taint gate on by default (asks only in turns that read outside content; plain commands stay instant) |
| S-2 | P1 | Typing and key presses from the brain's screen tools skip the command policy | review typed text when the focused window is a shell or Run box; include screen tools in the taint gate |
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
