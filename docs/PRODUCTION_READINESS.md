# Production Readiness

Release gates from the master brief (phase 19), with the evidence for each one. Anything not proven is marked BLOCKED or NOT_VERIFIED.

The gate evidence below was recorded on 2 December 2026 unless a row says otherwise; the test row and the notes marked "8 Dec" were updated on 8 December 2026. Test counts are kept in one place only: `docs/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state".

| Gate | Status | Evidence |
|---|---|---|
| Unit tests green | TESTED (8 Dec 2026) | all five suites pass (Node, Python engine, computer sidecar, new UI, IPC contract). Counts, date and commit: `docs/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state" |
| `pnpm dist` builds | VERIFIED on 2 Dec 2026; not rebuilt for the current code | `release/Jarvis-Setup-1.0.0.exe` built locally (491 MB on 2 Dec); `publish: null`, nothing uploaded. 8 Dec: the file on disk is dated 3 Dec 2026 and is 893 MB, so it was rebuilt once after this row was written; no build has been made from the code after 3 Dec |
| Packaged app starts | VERIFIED on 2 Dec 2026 (that build) | `release/win-unpacked/Jarvis.exe` smoke run: engine ready, memory open on the new schema, status panel and usage answer, screenshot taken |
| Installer on a clean machine | NOT_VERIFIED | not run on a second PC or a fresh Windows user |
| Code signing | BLOCKED | no certificate; Windows SmartScreen will warn on install |
| Electron supported version + fuses (E-09/E-28) | VERIFIED | Electron 45.6.0 (supported). better-sqlite3 13.2.0 (N-API prebuilt, no compiler needed). Fuses on the packed exe: RunAsNode, NODE_OPTIONS and --inspect off, app only from asar, cookie encryption on (checked with `getCurrentFuseWire`; `ELECTRON_RUN_AS_NODE=1` no longer gives a Node shell). Dev and packaged smoke runs clean; a real Ollama turn completed. Key store uses async `safeStorage`; embedded ASAR integrity on (electron-builder 26) |
| Memory migration + backup | VERIFIED for v2 (dev profile); later steps TESTED | schema v2 migration ran on the smoke profile; a backup file is written before migrating; refusal of a newer file tested. 8 Dec: the schema is now v4; the v3 and v4 migrations have unit tests, and v3 to v4 on the owner's real memory file is NOT_VERIFIED |
| Permission / security tests | VERIFIED | navigation bypass blocked, IPC from foreign frames refused, CSP blocks eval and remote script, traversal 403, command deny list (186 cases), brain shell policy (93 bypass cases); blocked navigation appears in the security log |
| Task recovery | TESTED | interrupted tasks are re-queued; irreversible steps become "needs verify" instead of re-running. A real SDK task after a crash is NOT_VERIFIED |
| Model fallback | TESTED + partly VERIFIED | fake 429/unreachable servers switch brains (tests); real work turns on the owner's Ollama recorded in the usage log |
| No secrets in logs | TESTED | one redactor for app logs and the security log; engine token and provider keys scrubbed from tool shells (checked against the real CLI) |
| Phone features | NOT_VERIFIED | device list/revoke and the phone task card need a signed-in phone; migration applied and page redeployed; not yet tried on a phone |
| Hardware (mic, camera, Face Lock, gestures) | NOT_VERIFIED by these changes | not touched beyond permission checks; needs device testing |

## Before a public release

1. Rebuild the installer from the current code (the one on disk is from 3 Dec 2026), smoke-test the packaged app, then a clean-machine install test.
2. A code-signing certificate.
3. A voice session on a real microphone on Electron 45 (key store already on the async `safeStorage` API).
4. Test device revoke and the task card on a phone (SQL applied and page redeployed on 2 Dec 2026).
5. Licensing and the release blockers listed under Milestone A in `docs/MASTER_IMPLEMENTATION_STATUS.md`. (The earlier item "rebuild so the runtime includes pypdf" is done: `release/win-unpacked/resources/voice-runtime` contains pypdf.)
